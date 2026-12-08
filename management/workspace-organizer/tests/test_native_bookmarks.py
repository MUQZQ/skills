"""在独立 Chrome 和 Edge 配置中验证书签操作及撤销。"""

import importlib.util
import io
import json
import os
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "bookmarks_native.js"


@unittest.skipUnless(
    sys.platform == "win32" and importlib.util.find_spec("playwright"),
    "需要 Windows 和可用的 Playwright 检查工具",
)
class NativeBookmarkTest(unittest.TestCase):
    def test_两款浏览器的书签原地整理和往返顺序(self):
        from playwright.sync_api import sync_playwright

        browsers = (
            (
                Path(os.environ["LOCALAPPDATA"])
                / "Google/Chrome/Application/chrome.exe",
                "chrome://bookmarks/",
            ),
            (
                Path(os.environ["PROGRAMFILES(X86)"])
                / "Microsoft/Edge/Application/msedge.exe",
                "edge://favorites/",
            ),
        )
        adapter = SCRIPT.read_text(encoding="utf-8")
        for executable, url in browsers:
            with self.subTest(browser=executable.name):
                if not executable.is_file():
                    self.skipTest(f"缺少测试宿主：{executable.name}")
                with tempfile.TemporaryDirectory(
                    prefix="ccs-native-bookmarks-"
                ) as profile:
                    with sync_playwright() as playwright:
                        apply_args = self.check_browser(
                            playwright, executable, url, profile, adapter
                        )
                    browser = "chrome" if executable.name == "chrome.exe" else "edge"
                    self.check_file_batch(browser, profile, apply_args)

    def check_browser(self, playwright, executable, url, profile, adapter):
        context = playwright.chromium.launch_persistent_context(
            profile,
            executable_path=str(executable),
            headless=True,
            timeout=10000,
        )
        try:
            page = context.pages[0]
            page.goto(url, timeout=10000)
            fixture = page.evaluate(
                """async () => {
                  const api = chrome.bookmarks;
                  const bar = (await api.getTree())[0].children[0];
                  const existing = await api.create({parentId: bar.id, title: "业务"});
                  const a = await api.create({
                    parentId: bar.id, title: "甲", url: "https://example.com/a",
                  });
                  await api.create({
                    parentId: bar.id, title: "乙", url: "https://example.com/b",
                  });
                  return {bar: bar.id, id: a.id, existing: existing.id};
                }"""
            )
            before = page.evaluate(adapter, {"action": "inspect"})
            apply_args = {
                "action": "apply",
                "snapshot": before,
                "folders": [
                    {"key": "group", "parent": fixture["bar"], "title": "0002新分类"}
                ],
                "renames": [
                    {"id": fixture["existing"], "before": "业务", "title": "0001业务"}
                ],
                "moves": [{"id": fixture["id"], "parent": "group"}],
            }
            conflict = {
                **apply_args,
                "folders": [
                    {"key": "group", "parent": fixture["bar"], "title": "0001业务"}
                ],
            }
            with self.assertRaisesRegex(Exception, "同名"):
                page.evaluate(adapter, conflict)
            self.assertEqual(before, page.evaluate(adapter, {"action": "inspect"}))
            result = page.evaluate(adapter, apply_args)
            self.assertNotIn("error", result)
            group = next(
                node for node in result["snapshot"] if node["title"] == "0002新分类"
            )
            existing = next(
                node for node in result["snapshot"] if node["id"] == fixture["existing"]
            )
            self.assertEqual("0001业务", existing["title"])
            first = next(
                node for node in result["snapshot"] if node["id"] == fixture["id"]
            )
            self.assertEqual(group["id"], first["parentId"])
            with self.assertRaisesRegex(Exception, "快照不一致"):
                page.evaluate(adapter, apply_args)
            final = page.evaluate(
                adapter,
                {
                    "action": "undo",
                    "snapshot": result["snapshot"],
                    "undo": result["undo"],
                },
            )
            self.assertEqual({"snapshot": before, "undo": []}, final)
        finally:
            context.close()

        return apply_args

    def check_file_batch(self, browser, profile, apply_args):
        import importlib

        sys.path.insert(0, str(SCRIPT.parent))
        try:
            scripts = importlib.import_module("bookmarks_profile")
        finally:
            sys.path.pop(0)

        # 只在测试浏览器自己的临时配置读写，与当前正在运行的用户配置隔离。
        target = Path(profile) / "Default" / "Bookmarks"
        original = target.read_bytes()

        def run(*args, running=False, reject=None):
            stdout = io.StringIO()
            stderr = io.StringIO()
            argv = ["bookmarks_profile.py", *map(str, args)]
            with (
                patch.object(sys, "argv", argv),
                patch.object(scripts, "profile_bookmarks", return_value=target),
                patch.object(scripts, "browser_running", return_value=running),
                redirect_stdout(stdout),
                redirect_stderr(stderr),
            ):
                if reject:
                    with self.assertRaises(SystemExit) as failure:
                        scripts.main()
                    self.assertEqual(1, failure.exception.code)
                    self.assertIn(reject, stderr.getvalue())
                    return None
                scripts.main()
            return json.loads(stdout.getvalue())

        with tempfile.TemporaryDirectory(
            prefix="workspace-bookmarks-record-"
        ) as directory:
            record = Path(directory) / "测试批次.json"
            preview = run("snapshot", browser, "Default", record)
            plan = {key: apply_args[key] for key in ("renames", "folders", "moves")}
            plan_file = Path(directory) / "方案.json"
            plan_file.write_text(
                json.dumps({**plan, "source_sha256": "错误摘要"}), encoding="utf-8"
            )
            run("prepare", record, plan_file, reject="源摘要与预览不符")
            plan_file.write_text(
                json.dumps({**plan, "source_sha256": preview["source_sha256"]}),
                encoding="utf-8",
            )
            self.assertEqual("prepared", run("prepare", record, plan_file)["状态"])
            run("apply", record, running=True, reject="退出")
            self.assertEqual(original, target.read_bytes())

            self.assertEqual("applied", run("apply", record)["状态"])
            candidate = target.read_bytes()
            self.assertNotEqual(original, candidate)
            target.write_bytes(candidate + b" ")
            run("undo", record, reject="快照不一致")
            self.assertEqual(candidate + b" ", target.read_bytes())
            target.write_bytes(candidate)
            self.assertEqual("undone", run("undo", record)["状态"])
            self.assertEqual(original, target.read_bytes())


if __name__ == "__main__":
    unittest.main()
