"""用临时目录与合成书签验证整理命令的真实入口。"""

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"


class OrganizerTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.workspace = Path(temporary.name)
        self.root = self.workspace / "资料"
        self.root.mkdir()
        self.record = self.workspace / "批次.json"

    def run_tool(self, script, *args, code=0):
        result = subprocess.run(
            [sys.executable, "-B", str(SCRIPTS / script), *map(str, args)],
            capture_output=True,
            encoding="utf-8",
            timeout=15,
            check=False,
        )
        self.assertEqual(code, result.returncode, result.stderr)
        return json.loads(result.stdout) if result.stdout else result.stderr

    @unittest.skipUnless(sys.platform == "win32", "Windows 文件操作")
    def test_分类预览只读且改名移动均可撤销(self):
        docs = self.root / "0001文档"
        docs.mkdir()
        (docs / "重名.pdf").write_bytes(b"old")
        (self.root / "重名.pdf").write_bytes(b"new")
        group = self.root / "测试数据"
        group.mkdir()
        (group / "原有.csv").write_bytes(b"old_csv")
        source = self.root / "输入.csv"
        source.write_bytes(b"new_csv")

        plan = self.run_tool(
            "folders.py",
            "plan",
            self.root,
            self.record,
            "--group",
            source.name,
            group.name,
        )
        self.assertEqual(["rename", "move"], [op["kind"] for op in plan["operations"]])
        self.assertIn(["重名.pdf", "目标已有同名对象"], plan["skipped"])
        self.assertTrue(source.is_file())
        self.assertTrue(group.is_dir())

        result = self.run_tool("folders.py", "apply", self.record)
        self.assertEqual(["done", "done"], [op["state"] for op in result["operations"]])
        moved = self.root / "0002测试数据" / "输入.csv"
        self.assertEqual(b"new_csv", moved.read_bytes())
        self.assertEqual(b"old", (docs / "重名.pdf").read_bytes())

        result = self.run_tool("folders.py", "undo", self.record)
        self.assertEqual(
            ["undone", "undone"], [op["state"] for op in result["operations"]]
        )
        self.assertEqual(b"new_csv", source.read_bytes())
        self.assertEqual(b"old_csv", (group / "原有.csv").read_bytes())

    @unittest.skipUnless(sys.platform == "win32", "Windows 文件操作")
    def test_撤销遇到原路径冲突时保留依赖目录(self):
        original = self.root / "测试数据"
        original.mkdir()
        source = self.root / "数据.csv"
        source.write_bytes(b"data")
        self.run_tool(
            "folders.py",
            "plan",
            self.root,
            self.record,
            "--group",
            source.name,
            original.name,
        )
        self.run_tool("folders.py", "apply", self.record)
        source.write_bytes(b"another")
        self.run_tool("folders.py", "undo", self.record, code=2)
        self.assertEqual(
            b"data", (self.root / "0001测试数据" / source.name).read_bytes()
        )
        self.assertEqual(b"another", source.read_bytes())
        source.unlink()
        self.run_tool("folders.py", "undo", self.record)
        self.assertEqual(b"data", source.read_bytes())
        self.assertTrue(original.is_dir())

    @unittest.skipUnless(sys.platform == "win32", "Windows 文件操作")
    def test_源变化与编号用尽分别在执行和预览拦截(self):
        source = self.root / "图.png"
        source.write_bytes(b"old")
        old = self.root / "9999已有"
        old.mkdir()
        plan = self.run_tool("folders.py", "plan", self.root, self.record)
        self.assertEqual([], plan["operations"])
        self.assertIn([source.name, "分类目录待确认"], plan["skipped"])
        old.rmdir()
        self.record.unlink()
        self.run_tool("folders.py", "plan", self.root, self.record)
        source.write_bytes(b"new version")
        result = self.run_tool("folders.py", "apply", self.record, code=2)
        self.assertEqual(
            ["done", "failed"], [op["state"] for op in result["operations"]]
        )
        self.assertEqual(b"new version", source.read_bytes())
        self.run_tool("folders.py", "undo", self.record, code=2)
        self.assertFalse((self.root / "0001图片").exists())

    def test_离线导出保留未移书签并拒绝覆盖源文件(self):
        source = self.root / "浏览器导出.html"
        sample = (
            "<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<DL><p>\n"
            "<DT><H3>工作</H3>\n<DL><p>\n"
            '<DT><A HREF="https://example.com/?a=1&amp;b=2">文档 &amp; 更新</A>\n'
            '</DL><p>\n<DT><A HREF="https://example.org/">待阅</A>\n</DL><p>\n'
        )
        source.write_text(sample, encoding="utf-8")
        preview = self.run_tool("bookmarks_html.py", "inspect", source)
        plan = self.workspace / "书签方案.json"
        plan.write_text(
            json.dumps(
                {
                    "source_sha256": preview["source_sha256"],
                    "moves": {"1": ["参考", "文档"]},
                }
            ),
            encoding="utf-8",
        )
        output = self.workspace / "整理版.html"
        self.run_tool("bookmarks_html.py", "export", source, output, "--plan", plan)
        items = self.run_tool("bookmarks_html.py", "inspect", output)["items"]
        by_title = {item["title"]: item for item in items}
        self.assertEqual(["参考", "文档"], by_title["文档 & 更新"]["path"])
        self.assertEqual("https://example.com/?a=1&b=2", by_title["文档 & 更新"]["url"])
        self.assertEqual([], by_title["待阅"]["path"])
        self.run_tool("bookmarks_html.py", "export", source, source, code=1)
        self.assertEqual(sample, source.read_text(encoding="utf-8"))

    def test_预览后源书签顺序变化时拒绝导出(self):
        source = self.root / "来源.html"
        original = '<DT><A HREF="https://example.com/a">甲</A>'
        other = '<DT><A HREF="https://example.com/b">乙</A>'
        source.write_text(f"<DL>{original}{other}</DL>", encoding="utf-8")
        preview = self.run_tool("bookmarks_html.py", "inspect", source)
        plan = self.workspace / "方案.json"
        payload = {
            "source_sha256": preview["source_sha256"],
            "moves": {"1": ["已确认分类"]},
        }
        plan.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        source.write_text(f"<DL>{other}{original}</DL>", encoding="utf-8")
        output = self.workspace / "整理版.html"

        error = self.run_tool(
            "bookmarks_html.py", "export", source, output, "--plan", plan, code=1
        )
        self.assertIn("源书签文件已变化", error)
        self.assertFalse(output.exists())

    @unittest.skipUnless(sys.platform == "win32", "Windows 文件操作")
    def test_指定改名的目录不存在时只提示(self):
        missing = "已移走"
        (self.root / "同名文件").write_bytes(b"keep")

        plan = self.run_tool(
            "folders.py",
            "plan",
            self.root,
            self.record,
            "--directory",
            missing,
            "--directory",
            "同名文件",
        )

        self.assertEqual([], plan["operations"])
        self.assertIn([missing, "指定的分类目录不存在或不可整理"], plan["skipped"])
        self.assertIn(["同名文件", "指定的分类目录不存在或不可整理"], plan["skipped"])

    @unittest.skipUnless(sys.platform == "win32", "Windows 文件操作")
    def test_改名目录出现外部新增文件时撤销保留位置(self):
        initial = self.root / "测试数据"
        initial.mkdir()
        plan = self.run_tool(
            "folders.py", "plan", self.root, self.record, "--directory", initial.name
        )
        updated = self.root / plan["operations"][0]["target"][0]
        self.run_tool("folders.py", "apply", self.record)
        added = updated / "新增.txt"
        added.write_text("外部新增", encoding="utf-8")

        result = self.run_tool("folders.py", "undo", self.record, code=2)
        self.assertEqual("分类目录内容已变化", result["operations"][0]["reason"])
        self.assertFalse(initial.exists())
        self.assertEqual("外部新增", added.read_text(encoding="utf-8"))

        added.unlink()
        self.run_tool("folders.py", "undo", self.record)
        self.assertTrue(initial.is_dir())


if __name__ == "__main__":
    unittest.main()
