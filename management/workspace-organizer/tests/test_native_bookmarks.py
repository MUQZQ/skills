"""在独立 Chrome 和 Edge 配置中验证书签操作及撤销。"""

import importlib.util
import os
import sys
import tempfile
import unittest
from pathlib import Path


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
        with sync_playwright() as playwright:
            for executable, url in browsers:
                with self.subTest(browser=executable.name):
                    if not executable.is_file():
                        self.skipTest(f"缺少测试宿主：{executable.name}")
                    with tempfile.TemporaryDirectory(
                        prefix="ccs-native-bookmarks-"
                    ) as profile:
                        self.check_browser(
                            playwright, executable, url, profile, adapter
                        )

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
                  const a = await api.create({
                    parentId: bar.id, title: "甲", url: "https://example.com/a",
                  });
                  await api.create({
                    parentId: bar.id, title: "乙", url: "https://example.com/b",
                  });
                  return {bar: bar.id, id: a.id};
                }"""
            )
            before = page.evaluate(adapter, {"action": "inspect"})
            apply_args = {
                "action": "apply",
                "snapshot": before,
                "folders": [
                    {"key": "group", "parent": fixture["bar"], "title": "新分类"}
                ],
                "moves": [{"id": fixture["id"], "parent": "group"}],
            }
            result = page.evaluate(adapter, apply_args)
            self.assertNotIn("error", result)
            group = next(
                node for node in result["snapshot"] if node["title"] == "新分类"
            )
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


if __name__ == "__main__":
    unittest.main()
