"""用临时目录验证磁盘空间管理脚本的真实入口与护栏。

所有操作都发生在临时沙箱内，不触碰真实数据；回收站清理通过模拟目录参数覆盖。
"""

import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


SKILL_DIR = Path(__file__).resolve().parents[1]
SCRIPTS = SKILL_DIR / "scripts"
POWERSHELL = "powershell.exe"
UTF8_BOM = b"\xef\xbb\xbf"
needs_powershell = unittest.skipUnless(
    sys.platform == "win32" and shutil.which(POWERSHELL), "需要 Windows PowerShell"
)


class EncodingContractTest(unittest.TestCase):
    """Windows PowerShell 5.1 按 ANSI 读取无 BOM 脚本，中文会被误读甚至吞掉引号。"""

    def test_脚本保存为带BOM的UTF8(self):
        scripts = sorted(SCRIPTS.glob("*.ps1"))
        self.assertTrue(scripts, "scripts 目录下没有脚本")
        for script in scripts:
            with self.subTest(script=script.name):
                self.assertTrue(
                    script.read_bytes().startswith(UTF8_BOM), "缺少 UTF-8 BOM"
                )

    def test_文本文件统一CRLF行尾(self):
        files = [
            SKILL_DIR / "SKILL.md",
            *sorted(SCRIPTS.glob("*.ps1")),
            *sorted((SKILL_DIR / "references").glob("*.md")),
        ]
        for path in files:
            if not path.is_file():
                continue
            with self.subTest(file=path.name):
                data = path.read_bytes()
                self.assertNotIn(b"\n", data.replace(b"\r\n", b""), "存在裸 LF 行尾")


@needs_powershell
class DiskSpaceManagerTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp(prefix="disk-space-manager-test-"))
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)

    def run_tool(self, script, *args, code=0):
        result = subprocess.run(
            [
                POWERSHELL,
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
                str(SCRIPTS / script),
                *map(str, args),
            ],
            capture_output=True,
            encoding="utf-8",
            errors="replace",
            timeout=180,
            check=False,
        )
        output = result.stdout + result.stderr
        self.assertEqual(code, result.returncode, output)
        return output

    @staticmethod
    def write(path, data):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return path

    def make_junction(self, link, target):
        # mklink /J 不校验目标是否存在，悬空联接也能构造出来。
        link.parent.mkdir(parents=True, exist_ok=True)
        result = subprocess.run(
            ["cmd", "/c", "mklink", "/J", str(link), str(target)],
            capture_output=True,
            check=False,
        )
        self.assertEqual(0, result.returncode, result.stdout + result.stderr)

    def make_symlink_or_skip(self, link, target):
        try:
            os.symlink(target, link, target_is_directory=True)
        except (OSError, NotImplementedError) as error:
            self.skipTest(f"当前环境不能创建符号链接：{error}")

    def git(self, repo, *args):
        subprocess.run(
            [
                "git",
                "-C",
                str(repo),
                "-c",
                "user.name=test",
                "-c",
                "user.email=test@example.invalid",
                *args,
            ],
            capture_output=True,
            check=True,
        )

    def make_repo(self):
        if not shutil.which("git"):
            self.skipTest("需要 git")
        repo = self.root / "repo"
        repo.mkdir()
        self.git(repo, "init", "-q")
        self.write(repo / "src" / "a.txt", b"tracked")
        self.git(repo, "add", "src")
        self.git(repo, "commit", "-q", "-m", "init")
        return repo

    # ---------- 只读盘点 ----------

    def test_盘点目录体积只读并按阈值列出子项(self):
        self.write(self.root / "big" / "data.bin", b"x" * (2 * 1024 * 1024))
        self.write(self.root / "small.txt", b"s")
        self.make_junction(self.root / "outside-link", self.root / "big")
        output = self.run_tool("inventory.ps1", "-Paths", self.root, "-MinMb", 1)
        self.assertIn("big", output)
        self.assertIn("2.0 MB", output)
        self.assertIn("1 个链接未计入", output)
        self.assertIn("其余 1 项不足 1 MB 未列出", output)
        self.assertNotIn("small.txt", output)
        self.assertTrue((self.root / "big" / "data.bin").is_file())
        self.assertTrue(os.path.lexists(self.root / "outside-link"))

    def test_路径规范化保留盘根且前缀比对不重复加分隔符(self):
        # 裸盘符表示「该盘的当前目录」：把盘根规范成裸盘符，整盘扫描会悄悄缩成当前目录，而且不报错
        # （在真实盘根上实测过：报出「合计 0.00 GB」）。这组用例只验证函数，不碰任何真实的盘。
        common = str(SCRIPTS / "common.ps1").replace("'", "''")
        lines = [
            f". '{common}'",
            "foreach ($p in 'D:', 'D:\\', 'D:\\x\\', 'D:/x/') { ConvertTo-NormalPath $p }",
            "foreach ($p in 'D:\\', 'D:\\x') { ConvertTo-PrefixPath $p }",
            "Test-PathStartsWith 'D:\\x' 'D:\\'",
            "Test-PathStartsWith 'D:\\x' 'D:'",
            "Test-PathStartsWith 'D:\\xy' 'D:\\x'",
            "Test-PathWithin 'D:\\x' 'D:\\x'",
        ]
        probe = self.write(self.root / "probe.ps1", ("\n".join(lines) + "\n").encode("ascii"))
        result = subprocess.run(
            [POWERSHELL, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(probe)],
            capture_output=True,
            encoding="utf-8",
            errors="replace",
            timeout=60,
            check=False,
        )
        self.assertEqual(0, result.returncode, result.stdout + result.stderr)
        self.assertEqual(
            ["D:\\", "D:\\", "D:\\x", "D:\\x", "D:\\", "D:\\x\\", "True", "True", "False", "True"],
            [line.strip() for line in result.stdout.splitlines() if line.strip()],
            result.stdout + result.stderr,
        )

    def test_盘点盘根时扫描整个盘而不是当前目录(self):
        # 用 subst 把沙箱目录临时映射成一个盘符，得到一个可以放心扫描的「盘根」。
        if not shutil.which("subst"):
            self.skipTest("需要 subst")
        letter = next(
            (name for name in "ZYXWVUTSRQPONMLKJIHGF" if not os.path.exists(name + ":\\")),
            None,
        )
        if letter is None:
            self.skipTest("没有空闲盘符")
        self.write(self.root / "big" / "data.bin", b"x" * (2 * 1024 * 1024))
        self.write(self.root / "small.txt", b"s")
        self.make_junction(self.root / "outside-link", self.root / "big")
        subprocess.run(["subst", letter + ":", "/D"], capture_output=True, check=False)
        created = subprocess.run(
            ["subst", letter + ":", str(self.root)], capture_output=True, check=False
        )
        if created.returncode != 0:
            self.skipTest(f"映射临时盘符失败：{created.stdout + created.stderr!r}")
        self.addCleanup(
            subprocess.run, ["subst", letter + ":", "/D"], capture_output=True, check=False
        )
        self.assertTrue(os.path.exists(letter + ":\\big\\data.bin"))
        output = self.run_tool(
            "inventory.ps1", "-Paths", letter + ":\\", "-MinMb", "1"
        )
        self.assertIn(f"## {letter}:\\  合计 2.0 MB / 2 个文件", output)
        self.assertIn("big", output)
        self.assertIn("1 个链接未计入", output)
        # 对账行的说明文字里也有「读不到」三个字，所以只认「读不到 N 项」这个错误标注。
        self.assertIsNone(re.search(r"读不到 \d+ 项", output), output)

    def test_盘点链接区分树内树外与悬空(self):
        self.write(self.root / "victim" / "keep.txt", b"victim")
        cache = self.root / "cache"
        self.write(cache / "real" / "a.txt", b"hello")
        self.make_symlink_or_skip(cache / "link_in", "real")
        self.make_junction(cache / "link_out", self.root / "victim")
        self.make_junction(cache / "link_dangling", self.root / "nowhere")
        output = self.run_tool("inventory.ps1", "-LinkRoot", cache)
        self.assertIn("链接共 3 个：指向树内 1 个，指向树外 2 个（其中目标已不存在的 1 个）", output)
        self.assertIn("[目标已不存在]", output)

    def test_盘点反向链接找出指向目标目录的链接(self):
        victim = self.root / "victim"
        victim.mkdir()
        self.make_junction(self.root / "other" / "j", victim)
        output = self.run_tool(
            "inventory.ps1", "-SearchRoot", self.root, "-TargetPrefix", victim
        )
        self.assertIn("指向目标目录的反向链接 1 个", output)

    def test_盘点仓库报告未推送分支与未提交改动(self):
        repo = self.make_repo()
        self.git(repo, "checkout", "-q", "-b", "feature/x")
        self.write(repo / "wip.txt", b"wip")
        output = self.run_tool("inventory.ps1", "-Repo", repo)
        self.assertIn("未推送分支：feature/x", output)
        self.assertIn("未提交/未跟踪条目：1", output)

    def test_盘点指定前缀下的进程不报错(self):
        output = self.run_tool("inventory.ps1", "-ProcessPrefixes", self.root)
        self.assertIn("程序文件位于前缀下的进程 0 个", output)

    def test_盘点系统级占用打印页面文件与提交限制(self):
        # 页面文件与提交限制来自系统接口，没法在沙箱里伪造；这里只验证入口可用、关键读数都打印出来。
        output = self.run_tool("inventory.ps1", "-System")
        self.assertIn("页面文件自动管理：", output)
        self.assertIn("物理内存", output)
        self.assertIn("提交限制", output)
        self.assertIn("当前还可提交", output)

    # ---------- 带护栏删除 ----------

    def test_删除默认演练且执行后树外目标完好(self):
        repo = self.make_repo()
        victim = self.write(self.root / "victim" / "keep.txt", b"victim")
        cache = repo / "cache"
        self.write(cache / "real" / "a.txt", b"hello")
        self.make_symlink_or_skip(cache / "link_in", "real")
        self.make_junction(cache / "link_out", self.root / "victim")
        self.make_junction(cache / "link_dangling", self.root / "nowhere")
        dry_run = self.run_tool("prune.ps1", "-AllowRoot", repo, "-Paths", cache)
        self.assertIn("（演练，未删除）", dry_run)
        self.assertIn("被跟踪文件 0 个", dry_run)
        self.assertTrue(cache.is_dir())

        output = self.run_tool("prune.ps1", "-AllowRoot", repo, "-Paths", cache, "-Apply")
        self.assertFalse(os.path.lexists(cache))
        self.assertTrue(victim.is_file())
        self.assertIn("树外目标 2 个均完好（其中 1 个在删除前就不存在，原本悬空）", output)

    def test_删除拒绝含跟踪文件的目录与允许根之外的路径(self):
        repo = self.make_repo()
        outside = self.write(self.root / "outside" / "cache" / "x.txt", b"x").parents[1]
        self.make_junction(repo / "linked", outside)
        escaped = repo / ".." / "outside" / "cache"
        output = self.run_tool(
            "prune.ps1",
            "-AllowRoot",
            repo,
            "-Paths",
            f"{repo / 'src'},{escaped},{repo / 'linked' / 'cache'}",
            "-Apply",
        )
        self.assertIn("拒绝：含有被 git 跟踪的文件", output)
        self.assertIn("拒绝：不在允许根目录之内", output)
        self.assertIn("拒绝：目标或其上级是重解析点", output)
        self.assertTrue((repo / "src" / "a.txt").is_file())
        self.assertTrue((outside / "cache" / "x.txt").is_file())
        self.assertIn("删除 0 个目录", output)

    # ---------- 去重 ----------

    def build_dedup_sandbox(self):
        keep = self.root / "keep"
        dup = self.root / "dup"
        self.write(keep / "x" / "a.txt", b"hello")
        self.write(keep / "b.txt", b"hello")
        self.write(keep / "c.bin", b"abcdeg")
        self.write(dup / "sub" / "a.txt", b"hello")
        self.write(dup / "only" / "a.txt", b"hello")
        self.write(dup / "sub" / "b.txt", b"world")
        self.write(dup / "sub" / "c.bin", b"abcdef")
        self.write(dup / "sub" / "d.txt", b"zzz")
        return dup, keep

    def test_去重计划只认同名同大小同内容(self):
        dup, keep = self.build_dedup_sandbox()
        plan = self.root / "plan.csv"
        summary = self.root / "summary.txt"
        output = self.run_tool(
            "dedup.ps1",
            "-Action",
            "plan",
            "-DupRoot",
            dup,
            "-RefRoots",
            keep,
            "-PlanCsv",
            plan,
            "-SummaryTxt",
            summary,
        )
        self.assertIn("重复（可删除）      = 2 个文件", output)
        self.assertIn("同名同大小但内容不同（保留）= 2 个文件", output)
        self.assertIn("保留目录里没有对应项（保留）= 1 个文件", output)
        self.assertIn(str(keep / "x" / "a.txt"), plan.read_text(encoding="utf-8-sig"))
        self.assertEqual(5, len(list(dup.rglob("*.*"))), "plan 不得删除任何文件")

    def test_去重执行只删计划内文件并清理空目录(self):
        dup, keep = self.build_dedup_sandbox()
        plan = self.root / "plan.csv"
        log = self.root / "result.log"
        self.run_tool(
            "dedup.ps1",
            "-Action",
            "plan",
            "-DupRoot",
            dup,
            "-RefRoots",
            keep,
            "-PlanCsv",
            plan,
        )
        output = self.run_tool(
            "dedup.ps1",
            "-Action",
            "apply",
            "-DupRoot",
            dup,
            "-RefRoots",
            keep,
            "-PlanCsv",
            plan,
            "-ResultLog",
            log,
        )
        self.assertIn("删除 2 条", output)
        self.assertFalse((dup / "sub" / "a.txt").exists())
        self.assertFalse((dup / "only").exists(), "只剩空目录的子目录应被清掉")
        self.assertTrue((dup / "sub" / "b.txt").is_file())
        self.assertTrue((dup / "sub" / "c.bin").is_file())
        self.assertTrue((dup / "sub" / "d.txt").is_file())
        self.assertEqual(
            ["a.txt", "b.txt", "c.bin"],
            sorted(path.name for path in keep.rglob("*.*")),
            "保留目录不得少任何文件",
        )
        self.assertIn("已删除", log.read_text(encoding="utf-8-sig"))

    def test_去重执行跳过保留侧越界的计划行(self):
        self.write(self.root / "dup" / "a.txt", b"hello")
        self.write(self.root / "keep" / "placeholder.txt", b"p")
        outside = self.write(self.root / "elsewhere" / "a.txt", b"hello")
        plan = self.root / "plan.csv"
        plan.write_text(
            f"TempPath,RefPath,Size,SHA256\r\n{self.root / 'dup' / 'a.txt'},{outside},5,abc\r\n",
            encoding="utf-8",
        )
        log = self.root / "result.log"
        output = self.run_tool(
            "dedup.ps1",
            "-Action",
            "apply",
            "-DupRoot",
            self.root / "dup",
            "-RefRoots",
            self.root / "keep",
            "-PlanCsv",
            plan,
            "-ResultLog",
            log,
        )
        self.assertIn("跳过 1 条", output)
        self.assertTrue((self.root / "dup" / "a.txt").is_file())
        self.assertTrue(outside.is_file())

    def test_去重执行复核等长修改和计划生成后加入的联接(self):
        keep = self.root / "keep"
        dup = self.root / "dup"
        plan = self.root / "plan.csv"
        log = self.root / "result.log"
        unrelated = dup / "原来就空的目录"
        unrelated.mkdir(parents=True)
        for folder in (keep, dup):
            for relative in ("change.txt", "moved/change.txt", "remove/ok.txt"):
                self.write(folder / relative, b"old")
        self.run_tool("dedup.ps1", "plan", "-DupRoot", dup, "-RefRoots", keep, "-PlanCsv", plan)
        self.write(keep / "change.txt", b"new")
        moved = self.root / "moved"
        (dup / "moved").rename(moved)
        self.make_junction(dup / "moved", moved)
        output = self.run_tool("dedup.ps1", "apply", "-DupRoot", dup, "-RefRoots", keep, "-PlanCsv", plan, "-ResultLog", log)
        self.assertIn("删除 1 条", output)
        self.assertIn("跳过 2 条", output)
        self.assertEqual(b"old", (dup / "change.txt").read_bytes())
        self.assertEqual(b"old", (moved / "change.txt").read_bytes())
        self.assertTrue(unrelated.is_dir())
        self.assertFalse((dup / "remove").exists())
        evidence = log.read_text(encoding="utf-8-sig")
        self.assertIn("SHA256 已变", evidence)
        self.assertIn("重解析点", evidence)

    def test_去重拒绝重复目录位于保留目录之内(self):
        self.write(self.root / "keep" / "dup" / "a.txt", b"hello")
        self.run_tool(
            "dedup.ps1",
            "-Action",
            "plan",
            "-DupRoot",
            self.root / "keep" / "dup",
            "-RefRoots",
            self.root / "keep",
            "-PlanCsv",
            self.root / "plan.csv",
            code=1,
        )

    # ---------- 转移与目录联接 ----------

    def test_转移先复制校验后删源且从不覆盖已有目标(self):
        source = self.root / "source"
        destination = self.root / "destination"
        self.write(source / "a.txt", b"alpha")
        self.write(source / "a2.txt", b"second")
        self.write(source / "资料" / "sub" / "b.bin", b"beta" * 1000)
        self.write(destination / "exists.txt", b"existing")
        listing = self.root / "list.tsv"
        listing.write_text(
            "\n".join(
                [
                    "# 注释行",
                    f"{source / 'a.txt'}\t{destination / 'a.txt'}",
                    f"{source / '资料'}\t{destination / '资料'}",
                    f"{source / 'missing.txt'}\t{destination / 'missing.txt'}",
                    f"{source / 'a2.txt'}\t{destination / 'exists.txt'}",
                ]
            )
            + "\n",
            encoding="utf-8",
        )
        report = self.root / "report.csv"
        output = self.run_tool(
            "transfer.ps1", "-Action", "move", "-ListFile", listing, "-ReportCsv", report
        )
        self.assertIn("已转移=2", output)
        self.assertIn("跳过=2", output)
        self.assertIn("目标已存在", output)
        self.assertEqual(b"alpha", (destination / "a.txt").read_bytes())
        self.assertEqual(b"beta" * 1000, (destination / "资料" / "sub" / "b.bin").read_bytes())
        self.assertEqual(b"existing", (destination / "exists.txt").read_bytes())
        self.assertFalse((source / "a.txt").exists())
        self.assertFalse((source / "资料").exists())
        self.assertTrue((source / "a2.txt").is_file(), "目标已存在时源必须原样保留")
        self.assertIn("已转移", report.read_text(encoding="utf-8-sig"))

    def test_转移拒绝含链接的源树(self):
        victim = self.write(self.root / "victim" / "keep.txt", b"victim")
        source = self.root / "source"
        self.write(source / "linked" / "a.txt", b"a")
        self.make_junction(source / "linked" / "j", self.root / "victim")
        listing = self.root / "list.tsv"
        listing.write_text(
            f"{source / 'linked'}\t{self.root / 'destination' / 'linked'}\n",
            encoding="utf-8",
        )
        output = self.run_tool(
            "transfer.ps1",
            "-Action",
            "move",
            "-ListFile",
            listing,
            "-ReportCsv",
            self.root / "report.csv",
        )
        self.assertIn("拒绝（源树含链接或读不全）", output)
        self.assertTrue((source / "linked" / "a.txt").is_file())
        self.assertTrue(victim.is_file())
        self.assertFalse((self.root / "destination" / "linked").exists())

    def test_目录联接创建探测撤销且不替换真实目录(self):
        repo = self.root / "repo"
        real = self.root / "real-data"
        self.write(repo / "target-v2" / "existing.txt", b"keep")
        output = self.run_tool(
            "transfer.ps1",
            "-Action",
            "junction",
            "-Repo",
            repo,
            "-DataRoot",
            real,
            "-Names",
            "target,target-v2",
        )
        self.assertIn("探针落在目标卷：True", output)
        self.assertIn("不替换已有目录", output)
        self.assertEqual([], list(real.rglob("*.junction-probe-*")), "探针文件必须清掉")
        self.assertTrue(os.path.isjunction(repo / "target"))
        self.assertEqual(b"keep", (repo / "target-v2" / "existing.txt").read_bytes())

        output = self.run_tool(
            "transfer.ps1",
            "-Action",
            "unjunction",
            "-Repo",
            repo,
            "-DataRoot",
            real,
            "-Names",
            "target,target-v2",
        )
        self.assertIn("已移除联接", output)
        self.assertIn("拒绝（不是联接，是真实目录）", output)
        self.assertFalse(os.path.lexists(repo / "target"))
        self.assertTrue((real / "target").is_dir(), "撤销只摘链接，数据保留")
        self.assertEqual(b"keep", (repo / "target-v2" / "existing.txt").read_bytes())

    def test_目录联接拒绝带分隔符的目录名(self):
        output = self.run_tool(
            "transfer.ps1",
            "-Action",
            "junction",
            "-Repo",
            self.root,
            "-DataRoot",
            self.root / "real",
            "-Names",
            r"..\escape",
            code=1,
        )
        self.assertIn("目录名只能是单独一段", output)
        self.assertFalse(os.path.lexists(self.root / "escape"))

    # ---------- 回收站 ----------

    def test_回收站只读列出真实回收站(self):
        system_drive = os.environ.get("SystemDrive", "C:").rstrip(":") or "C"
        output = self.run_tool("recycle-bin.ps1", "-Drive", system_drive)
        self.assertIn("回收站当前", output)

    def test_回收站清理只动孤儿与悬空记录(self):
        sid = self.root / "bin" / "S-1-5-21-test"
        self.write(sid / "desktop.ini", b"[.ShellClassInfo]")
        self.write(sid / "$IAAA.txt", b"record-without-data")
        self.write(sid / "$RBBB.txt", b"x" * (2 * 1024 * 1024))
        self.write(sid / "$ICCC.txt", b"record")
        self.write(sid / "$RCCC.txt", b"data-with-record")
        self.write(sid / "odd.bin", b"tiny")
        output = self.run_tool(
            "recycle-bin.ps1",
            "-Drive",
            "C",
            "-BinRoot",
            self.root / "bin",
            "-Purge",
            "-MinOrphanBytes",
            1048576,
        )
        self.assertIn("已删除（悬空登记记录）：$IAAA.txt", output)
        self.assertIn("已删除（孤儿数据文件）：$RBBB.txt", output)
        self.assertFalse((sid / "$IAAA.txt").exists())
        self.assertFalse((sid / "$RBBB.txt").exists())
        self.assertTrue((sid / "$ICCC.txt").is_file(), "成对的记录与数据要保留")
        self.assertTrue((sid / "$RCCC.txt").is_file())
        self.assertTrue((sid / "desktop.ini").is_file())
        self.assertTrue((sid / "odd.bin").is_file(), "不足阈值的孤儿保留")
        self.assertIn("保留：odd.bin", output)


if __name__ == "__main__":
    unittest.main(verbosity=2)
