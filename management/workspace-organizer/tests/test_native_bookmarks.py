"""在隔离的 Chrome 和 Edge 配置中验证书签操作及撤销，并检验收藏夹批次脚本的护栏。"""

import importlib
import importlib.util
import io
import json
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from types import ModuleType, SimpleNamespace
from unittest.mock import patch


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "bookmarks_native.js"
PROFILE_SCRIPT = SCRIPT.with_name("bookmarks_profile.py")


def load_profile_scripts():
    sys.path.insert(0, str(SCRIPT.parent))
    try:
        return importlib.import_module("bookmarks_profile")
    finally:
        sys.path.pop(0)


def bookmarks_file(bar_name="书签栏", child_name="甲", **extra):
    """一份最小的收藏夹文件：书签栏下一个书签，另有一个空的「其他收藏夹」。"""
    document = {
        "roots": {
            "bookmark_bar": {
                "children": [
                    {
                        "guid": "g1",
                        "id": "5",
                        "name": child_name,
                        "type": "url",
                        "url": "https://example.com/a",
                    }
                ],
                "guid": "g0",
                "id": "1",
                "name": bar_name,
                "type": "folder",
            },
            "other": {
                "children": [],
                "guid": "g2",
                "id": "2",
                "name": "其他收藏夹",
                "type": "folder",
            },
        },
        "version": 1,
    }
    document.update(extra)
    return json.dumps(document, ensure_ascii=False).encode("utf-8")


def run_batch(scripts, target, args, running=False):
    """跑一次收藏夹批次命令行入口，返回（输出、错误输出、退出码）。

    只在替身路径 target 上读写，与当前正在运行的用户配置隔离。
    """
    stdout, stderr = io.StringIO(), io.StringIO()
    code = 0
    with (
        patch.object(sys, "argv", ["bookmarks_profile.py", *map(str, args)]),
        patch.object(scripts, "profile_bookmarks", return_value=target),
        patch.object(scripts, "browser_running", return_value=running),
        redirect_stdout(stdout),
        redirect_stderr(stderr),
    ):
        try:
            scripts.main()
        except SystemExit as failure:
            code = failure.code
    output = json.loads(stdout.getvalue()) if code == 0 else None
    return output, stderr.getvalue(), code


class BatchCase(unittest.TestCase):
    def assert_rejected(self, scripts, target, args, reason, running=False):
        output, stderr, code = run_batch(scripts, target, args, running)
        self.assertEqual((None, 1), (output, code), stderr)
        self.assertIn(reason, stderr)


class StubBrowserError(Exception):
    """替身里 Playwright Error 的角色。"""


class StubPlaywright:
    """playwright.sync_api 的替身。不启动浏览器：apply 时调用 on_apply 改写隔离配置里的收藏夹文件。"""

    def __init__(self, on_apply=None, launch_error=None):
        self.on_apply = on_apply
        self.launch_error = launch_error

    def sync_playwright(self):
        return self

    def __enter__(self):
        return self

    def __exit__(self, *exception):
        return False

    @property
    def chromium(self):
        return self

    def launch_persistent_context(self, profile, **options):
        self.profile = Path(profile)
        if self.launch_error:
            raise StubBrowserError(self.launch_error)
        return SimpleNamespace(
            pages=[SimpleNamespace(goto=lambda *a, **k: None, evaluate=self.evaluate)],
            close=lambda: None,
        )

    def evaluate(self, source, argument):
        if argument.get("action") == "apply" and self.on_apply:
            error = self.on_apply(self.profile)
            if isinstance(error, str):
                return {"error": error}
        return [{"id": "1"}]


def install_stub(stub):
    module = ModuleType("playwright.sync_api")
    module.Error = StubBrowserError
    module.sync_playwright = stub.sync_playwright
    package = ModuleType("playwright")
    package.sync_api = module
    return patch.dict(
        sys.modules, {"playwright": package, "playwright.sync_api": module}
    )


class ProfileBatchTest(BatchCase):
    """批次脚本的护栏。不依赖已安装的浏览器，隔离浏览器用替身代替。"""

    def setUp(self):
        self.scripts = load_profile_scripts()

    def prepare(self, original, plan, **stub_options):
        """用替身浏览器跑一次准备阶段，返回交回的字节。"""
        with (
            install_stub(StubPlaywright(**stub_options)),
            patch.object(
                self.scripts, "browser_executable", return_value=Path("chrome.exe")
            ),
        ):
            return self.scripts.prepare_candidate("chrome", original, plan)

    def test_带账号同步元数据的收藏夹拒绝处理(self):
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "User Data" / "Default" / "Bookmarks"
            target.parent.mkdir(parents=True)
            record = Path(directory) / "批次.json"
            # 隔离浏览器写回时会丢掉同步元数据，真正的配置随后会被当成从没同步过的数据。
            target.write_bytes(bookmarks_file(sync_metadata="c3luYw=="))
            self.assert_rejected(
                self.scripts,
                target,
                ["snapshot", "chrome", "Default", record],
                "账号同步",
            )
            self.assertFalse(record.exists(), "被拒绝时不留下批次文件")
            # 空的 sync_metadata 表示没开同步，照常处理
            target.write_bytes(bookmarks_file(sync_metadata=""))
            preview, stderr, code = run_batch(
                self.scripts, target, ["snapshot", "chrome", "Default", record]
            )
            self.assertEqual(64, len(preview["source_sha256"]))

    def test_收藏夹文件结构异常时报出原因(self):
        bad_children = {"id": "1", "name": "根", "children": "不是列表"}
        # 子节点不是字典时，报的也必须是「结构不受支持」，不能是取 id 时的原始 TypeError
        bad_child = {"id": "1", "name": "根", "children": ["不是字典"]}
        for broken in (
            [],
            {"roots": ["x"]},
            {"roots": {"bookmark_bar": "x"}},
            {"roots": {"bookmark_bar": bad_children}},
            {"roots": {"bookmark_bar": bad_child}},
        ):
            with self.subTest(broken=broken):
                with self.assertRaisesRegex(ValueError, "不受支持"):
                    self.scripts.bookmark_tree(json.dumps(broken).encode("utf-8"))

    def test_根目录名称不同不算预览范围外的变化(self):
        # 根名由浏览器按界面语言生成，隔离浏览器写出的可以与真正的浏览器不同。
        original = bookmarks_file(bar_name="书签栏")
        self.scripts.confirm_result(
            original, bookmarks_file(bar_name="Bookmarks bar"), {}
        )
        with self.assertRaisesRegex(ValueError, "预览范围外"):
            self.scripts.confirm_result(original, bookmarks_file(child_name="乙"), {})

    def test_隔离浏览器失败时带上原始原因(self):
        original = bookmarks_file()
        with self.assertRaisesRegex(ValueError, "Executable doesn't exist"):
            self.prepare(original, {}, launch_error="Executable doesn't exist")
        with self.assertRaisesRegex(ValueError, "目标存在同名收藏夹"):
            self.prepare(
                original,
                {"folders": [{"key": "k", "parent": "1", "title": "0002新分类"}]},
                on_apply=lambda profile: "目标存在同名收藏夹或重复编号",
            )

    def test_方案没有带来变化时交回原文件(self):
        original = bookmarks_file(bar_name="书签栏")

        def rename_root(profile):
            # 隔离浏览器按自己的界面语言写出根名，书签本身没动
            (profile / "Default" / "Bookmarks").write_bytes(
                bookmarks_file(bar_name="Bookmarks bar")
            )

        def rename_child(profile):
            (profile / "Default" / "Bookmarks").write_bytes(
                bookmarks_file(child_name="乙")
            )

        self.assertEqual(original, self.prepare(original, {}, on_apply=rename_root))
        plan = {"renames": [{"id": "5", "before": "甲", "title": "乙"}]}
        self.assertEqual(
            bookmarks_file(child_name="乙"),
            self.prepare(original, plan, on_apply=rename_child),
        )

    def test_写入收藏夹之前的检查(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            target = root / "User Data" / "Default" / "Bookmarks"
            target.parent.mkdir(parents=True)
            original = bookmarks_file()
            target.write_bytes(original)
            # 批次记录不能放进浏览器配置目录
            self.assert_rejected(
                self.scripts,
                target,
                ["snapshot", "chrome", "Default", root / "User Data" / "批次.json"],
                "浏览器配置目录之外",
            )
            record = root / "批次.json"
            preview, stderr, code = run_batch(
                self.scripts, target, ["snapshot", "chrome", "Default", record]
            )
            # 还没准备、没应用过的批次不能撤销
            self.assert_rejected(self.scripts, target, ["undo", record], "尚未完成准备")
            plan = {
                "renames": [{"id": "5", "before": "甲", "title": "乙"}],
                "folders": [],
                "moves": [],
                "source_sha256": preview["source_sha256"],
            }
            plan_file = root / "方案.json"
            plan_file.write_text(json.dumps(plan, ensure_ascii=False), encoding="utf-8")
            renamed = bookmarks_file(child_name="乙")

            def rename_child(profile):
                (profile / "Default" / "Bookmarks").write_bytes(renamed)

            stub = StubPlaywright(on_apply=rename_child)
            with (
                install_stub(stub),
                patch.object(
                    self.scripts, "browser_executable", return_value=Path("chrome.exe")
                ),
            ):
                prepared, stderr, code = run_batch(
                    self.scripts, target, ["prepare", record, plan_file]
                )
            self.assertEqual("prepared", prepared["状态"])
            # 预览之后收藏夹被改过：保留现状
            target.write_bytes(original + b" ")
            self.assert_rejected(self.scripts, target, ["apply", record], "快照不一致")
            self.assertEqual(original + b" ", target.read_bytes())
            target.write_bytes(original)
            # 浏览器还在运行：不写
            self.assert_rejected(
                self.scripts, target, ["apply", record], "退出", running=True
            )
            self.assertEqual(original, target.read_bytes())
            self.assertEqual(
                "applied", run_batch(self.scripts, target, ["apply", record])[0]["状态"]
            )
            self.assertEqual(renamed, target.read_bytes())
            self.assert_rejected(
                self.scripts, target, ["undo", record], "退出", running=True
            )
            self.assertEqual(renamed, target.read_bytes())
            self.assertEqual(
                "undone", run_batch(self.scripts, target, ["undo", record])[0]["状态"]
            )
            self.assertEqual(original, target.read_bytes())

    def test_命令行入口能启动(self):
        result = subprocess.run(
            [sys.executable, str(PROFILE_SCRIPT), "--help"],
            capture_output=True,
            encoding="utf-8",
            timeout=60,
            check=False,
        )
        self.assertEqual(0, result.returncode, result.stderr)
        self.assertIn("prepare", result.stdout)


@unittest.skipUnless(
    sys.platform == "win32" and importlib.util.find_spec("playwright"),
    "需要 Windows 和可用的 Playwright 检查工具",
)
class NativeBookmarkTest(BatchCase):
    def test_两款浏览器的书签原地整理和往返顺序(self):
        from playwright.sync_api import sync_playwright

        scripts = load_profile_scripts()
        adapter = SCRIPT.read_text(encoding="utf-8")
        for browser, url in (
            ("chrome", "chrome://bookmarks/"),
            ("edge", "edge://favorites/"),
        ):
            with self.subTest(browser=browser):
                # 按脚本自己的规则找可执行文件：它不只看一个安装位置
                try:
                    executable = scripts.browser_executable(browser)
                except ValueError as error:
                    self.skipTest(str(error))
                with tempfile.TemporaryDirectory(
                    prefix="ccs-native-bookmarks-"
                ) as profile:
                    with sync_playwright() as playwright:
                        apply_args = self.check_browser(
                            playwright, executable, url, profile, adapter
                        )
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
        scripts = load_profile_scripts()

        # 只在测试浏览器自己的临时配置读写，与当前正在运行的用户配置隔离。
        target = Path(profile) / "Default" / "Bookmarks"
        original = target.read_bytes()

        def run(*args, running=False):
            return run_batch(scripts, target, args, running)

        with tempfile.TemporaryDirectory(
            prefix="workspace-bookmarks-record-"
        ) as directory:
            record = Path(directory) / "测试批次.json"
            self.assert_rejected(
                scripts,
                target,
                ["snapshot", browser, "Default", Path(profile) / "批次.json"],
                "浏览器配置目录之外",
            )
            preview = run("snapshot", browser, "Default", record)[0]
            plan = {key: apply_args[key] for key in ("renames", "folders", "moves")}
            plan_file = Path(directory) / "方案.json"
            plan_file.write_text(
                json.dumps({**plan, "source_sha256": "错误摘要"}), encoding="utf-8"
            )
            self.assert_rejected(
                scripts, target, ["prepare", record, plan_file], "源摘要与预览不符"
            )
            plan_file.write_text(
                json.dumps({**plan, "source_sha256": preview["source_sha256"]}),
                encoding="utf-8",
            )
            self.assertEqual("prepared", run("prepare", record, plan_file)[0]["状态"])
            # 预览之后收藏夹被改过：保留现状
            target.write_bytes(original + b" ")
            self.assert_rejected(scripts, target, ["apply", record], "快照不一致")
            self.assertEqual(original + b" ", target.read_bytes())
            target.write_bytes(original)
            self.assert_rejected(
                scripts, target, ["apply", record], "退出", running=True
            )
            self.assertEqual(original, target.read_bytes())

            self.assertEqual("applied", run("apply", record)[0]["状态"])
            candidate = target.read_bytes()
            self.assertNotEqual(original, candidate)
            self.assert_rejected(
                scripts, target, ["undo", record], "退出", running=True
            )
            self.assertEqual(candidate, target.read_bytes())
            target.write_bytes(candidate + b" ")
            self.assert_rejected(scripts, target, ["undo", record], "快照不一致")
            self.assertEqual(candidate + b" ", target.read_bytes())
            target.write_bytes(candidate)
            self.assertEqual("undone", run("undo", record)[0]["状态"])
            self.assertEqual(original, target.read_bytes())


if __name__ == "__main__":
    unittest.main()
