"""用临时目录验证磁盘空间管理脚本的真实入口与护栏。

所有操作都发生在临时沙箱内，不触碰真实数据；回收站清理通过模拟目录参数覆盖。
"""

import csv
import ctypes
import hashlib
import os
import re
import shutil
import stat
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path


SKILL_DIR = Path(__file__).resolve().parents[1]
SCRIPTS = SKILL_DIR / "scripts"
POWERSHELL = "powershell.exe"
UTF8_BOM = b"\xef\xbb\xbf"
needs_powershell = unittest.skipUnless(
    sys.platform == "win32" and shutil.which(POWERSHELL), "需要 Windows PowerShell"
)


def remove_read_only_then_retry(function, path, exception):
    # 清理沙箱时遇到只读文件：去掉只读位再删一次。其余错误原样抛出，不吞掉。
    if not isinstance(exception, PermissionError):
        raise exception
    os.chmod(path, stat.S_IWRITE)
    function(path)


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
    MEGABYTE = 1024 * 1024

    def setUp(self):
        self.root = Path(tempfile.mkdtemp(prefix="disk-space-manager-test-"))
        self.addCleanup(self.remove_sandbox, self.root)

    @staticmethod
    def remove_sandbox(root):
        # git 建出来的松散对象是只读文件：不处理只读位，rmtree 删不掉，整个沙箱就留在临时目录里
        # （实测每跑一次漏下三十来个目录）。别的清理已经把它删掉时（超长路径的用例带前缀删过一遍）
        # 不必再删。
        if not os.path.lexists(root):
            return
        shutil.rmtree(root, onexc=remove_read_only_then_retry)

    def run_powershell(self, *args, code=0):
        # 用 powershell -File 运行一个脚本文件并转交其余参数；返回码与预期不符时把输出附在断言上。
        result = subprocess.run(
            [
                POWERSHELL,
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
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

    def run_tool(self, script, *args, code=0):
        return self.run_powershell(SCRIPTS / script, *args, code=code)

    @staticmethod
    def write_powershell(path, lines):
        # 临时脚本一律写成纯 ASCII：不带 BOM 的 .ps1 会被 Windows PowerShell 5.1 按系统代码页读取。
        return DiskSpaceManagerTest.write(
            path, ("\n".join(lines) + "\n").encode("ascii")
        )

    @staticmethod
    def write(path, data):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return path

    @staticmethod
    def make_writable(paths):
        for path in paths:
            if path.exists():
                os.chmod(path, stat.S_IWRITE)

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

    def make_repo(self, at=None):
        if not shutil.which("git"):
            self.skipTest("需要 git")
        repo = self.root / "repo" if at is None else at
        repo.mkdir(parents=True, exist_ok=True)
        self.git(repo, "init", "-q")
        self.write(repo / "src" / "a.txt", b"tracked")
        self.git(repo, "add", "src")
        self.git(repo, "commit", "-q", "-m", "init")
        return repo

    @staticmethod
    def current_sid():
        # 回收站里每个用户一个以 SID 命名的目录，脚本只直接处理当前用户的；模拟目录也按这个规矩建。
        result = subprocess.run(
            ["whoami", "/user", "/fo", "csv", "/nh"],
            capture_output=True,
            check=False,
        )
        match = re.search(rb"S-1-[0-9-]+", result.stdout)
        if result.returncode != 0 or match is None:
            raise unittest.SkipTest("取不到当前用户的 SID")
        return match.group(0).decode("ascii")

    def map_temp_drive(self, target=None):
        # 用 subst 把沙箱目录临时映射成一个盘符，得到一个可以放心操作的「盘根」。
        if not shutil.which("subst"):
            self.skipTest("需要 subst")
        letter = next(
            (
                name
                for name in "ZYXWVUTSRQPONMLKJIHGF"
                if not os.path.exists(name + ":\\")
            ),
            None,
        )
        if letter is None:
            self.skipTest("没有空闲盘符")
        subprocess.run(["subst", letter + ":", "/D"], capture_output=True, check=False)
        created = subprocess.run(
            ["subst", letter + ":", str(target or self.root)],
            capture_output=True,
            check=False,
        )
        if created.returncode != 0:
            self.skipTest(f"映射临时盘符失败：{created.stdout + created.stderr!r}")
        # 清理按后登记先执行：先解除映射，再删沙箱目录。
        self.addCleanup(
            subprocess.run,
            ["subst", letter + ":", "/D"],
            capture_output=True,
            check=False,
        )
        return letter

    def lock_exclusively(self, path):
        # 以「不共享」方式独占打开一个文件：别的句柄连读都打不开，模拟它正被别的程序占用。
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.CreateFileW.restype = ctypes.c_void_p
        kernel32.CreateFileW.argtypes = [
            ctypes.c_wchar_p,
            ctypes.c_uint32,
            ctypes.c_uint32,
            ctypes.c_void_p,
            ctypes.c_uint32,
            ctypes.c_uint32,
            ctypes.c_void_p,
        ]
        generic_read, open_existing = 0x80000000, 3
        handle = kernel32.CreateFileW(
            str(path), generic_read, 0, None, open_existing, 0, None
        )
        self.assertNotEqual(ctypes.c_void_p(-1).value, handle)
        self.addCleanup(kernel32.CloseHandle, ctypes.c_void_p(handle))

    @staticmethod
    def make_sparse_file(path, size):
        # 建一个指定大小的 NTFS 稀疏文件，返回是否成功。只有先打上稀疏标记（FSCTL_SET_SPARSE），
        # 跳跃写入的中间才是空洞；不打标记，seek 到 3 GB 处写一个字节就是实打实占 3 GB（实测），
        # 系统盘剩余空间不足时测试会失败，异常中止还会把占用留在临时目录里。
        # 建完核对实际占用：磁盘上占用的字节数远小于文件大小才算成功。
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.CreateFileW.restype = ctypes.c_void_p
        kernel32.CreateFileW.argtypes = [
            ctypes.c_wchar_p,
            ctypes.c_uint32,
            ctypes.c_uint32,
            ctypes.c_void_p,
            ctypes.c_uint32,
            ctypes.c_uint32,
            ctypes.c_void_p,
        ]
        kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
        kernel32.CloseHandle.restype = ctypes.c_int
        kernel32.DeviceIoControl.argtypes = [
            ctypes.c_void_p,
            ctypes.c_uint32,
            ctypes.c_void_p,
            ctypes.c_uint32,
            ctypes.c_void_p,
            ctypes.c_uint32,
            ctypes.POINTER(ctypes.c_uint32),
            ctypes.c_void_p,
        ]
        kernel32.DeviceIoControl.restype = ctypes.c_int
        kernel32.GetCompressedFileSizeW.argtypes = [
            ctypes.c_wchar_p,
            ctypes.POINTER(ctypes.c_uint32),
        ]
        kernel32.GetCompressedFileSizeW.restype = ctypes.c_uint32
        generic_write, open_existing, fsctl_set_sparse = 0x40000000, 3, 0x000900C4
        path.write_bytes(b"")
        handle = kernel32.CreateFileW(
            str(path), generic_write, 0, None, open_existing, 0, None
        )
        if handle == ctypes.c_void_p(-1).value:
            return False
        try:
            returned = ctypes.c_uint32(0)
            if not kernel32.DeviceIoControl(
                handle, fsctl_set_sparse, None, 0, None, 0, ctypes.byref(returned), None
            ):
                return False
        finally:
            kernel32.CloseHandle(handle)
        with path.open("r+b") as stream:
            stream.seek(size - 1)
            stream.write(b"\0")
        high = ctypes.c_uint32(0)
        low = kernel32.GetCompressedFileSizeW(str(path), ctypes.byref(high))
        return ((high.value << 32) + low) < size // 1024

    def purge_bin(self, bin_root, code=0):
        return self.run_tool(
            "recycle-bin.ps1",
            "-Drive",
            "C",
            "-BinRoot",
            bin_root,
            "-Purge",
            "-MinOrphanBytes",
            self.MEGABYTE,
            code=code,
        )

    def move(self, listing, report, *extra, code=0):
        return self.run_tool(
            "transfer.ps1",
            "-Action",
            "move",
            "-ListFile",
            listing,
            "-ReportCsv",
            report,
            *extra,
            code=code,
        )

    # ---------- 只读盘点 ----------

    def test_盘点目录体积只读并按阈值列出子项(self):
        self.write(self.root / "big" / "data.bin", b"x" * (2 * self.MEGABYTE))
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
            "Get-RelativePathBelow 'Z:\\alpha.txt' 'Z:\\'",
            "Get-RelativePathBelow 'Z:\\x\\beta.txt' 'Z:\\x'",
            "Split-PathList 'C:\\,D:' | ForEach-Object { 'item<' + $_ + '>' }",
            "Split-PathList 'C:\\a\\b,old' | ForEach-Object { 'item<' + $_ + '>' }",
        ]
        probe = self.write(
            self.root / "probe.ps1", ("\n".join(lines) + "\n").encode("ascii")
        )
        result = subprocess.run(
            [
                POWERSHELL,
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
                str(probe),
            ],
            capture_output=True,
            encoding="utf-8",
            errors="replace",
            timeout=60,
            check=False,
        )
        self.assertEqual(0, result.returncode, result.stdout + result.stderr)
        self.assertEqual(
            [
                "D:\\",
                "D:\\",
                "D:\\x",
                "D:\\x",
                "D:\\",
                "D:\\x\\",
                "True",
                "True",
                "False",
                "True",
                "alpha.txt",
                "beta.txt",
                "item<C:\\>",
                "item<D:>",
                "item<C:\\a\\b,old>",
            ],
            [line.strip() for line in result.stdout.splitlines() if line.strip()],
            result.stdout + result.stderr,
        )

    def test_目录的实际位置对超过一千字符的路径也取得到(self):
        # 最终路径超过 1024 个字符时缓冲区一次放不下，要按需要的长度再取一次，否则很深的目录
        # 会被直接拒绝（实测 1101 个字符的目录被拒绝）。
        deep = self.root
        # 没开长路径支持的机器上，不带前缀删不掉这么深的目录：带前缀删一遍，先于整个沙箱的清理执行。
        self.addCleanup(self.remove_sandbox, "\\\\?\\" + str(self.root))
        try:
            while len(str(deep)) < 1100:
                deep = deep / ("d" * 64)
                os.mkdir("\\\\?\\" + str(deep))
        except OSError as error:
            self.skipTest(f"当前环境建不了这么深的目录：{error}")
        common = str(SCRIPTS / "common.ps1").replace("'", "''")
        # 临时目录本身可能写成 8.3 短名，而实际位置是长名：期望值取 realpath，不直接拿传入的路径比。
        lines = [
            "param([string]$Target, [string]$Expected)",
            f". '{common}'",
            "Enable-DotNetLongPath",
            "try { $physical = Get-PhysicalPath $Target; 'ok same=' + ($physical -ieq $Expected) }",
            "catch { 'refused: ' + $_.Exception.Message }",
        ]
        probe = self.write(
            self.root / "probe.ps1", ("\n".join(lines) + "\n").encode("ascii")
        )
        output = self.run_powershell(
            probe, "-Target", str(deep), "-Expected", os.path.realpath(deep)
        )
        self.assertIn("ok same=True", output)

    def test_盘点盘根时扫描整个盘而不是当前目录(self):
        letter = self.map_temp_drive()
        self.write(self.root / "big" / "data.bin", b"x" * (2 * self.MEGABYTE))
        self.write(self.root / "small.txt", b"s")
        self.make_junction(self.root / "outside-link", self.root / "big")
        self.assertTrue(os.path.exists(letter + ":\\big\\data.bin"))
        output = self.run_tool("inventory.ps1", "-Paths", letter + ":\\", "-MinMb", "1")
        self.assertIn(f"## {letter}:\\  合计 2.0 MB / 2 个文件", output)
        self.assertIn("big", output)
        self.assertIn("1 个链接未计入", output)
        # 对账行的说明文字里也有「读不到」三个字，所以只认「读不到 N 项」这个错误标注。
        self.assertIsNone(re.search(r"读不到 \d+ 项", output), output)

    def test_盘点阈值换算后超过32位整数时照常列出(self):
        # -MinMb 2048 换算成字节后超出 32 位整数：阈值按 32 位承接会溢出，
        # 结果是整段盘点没有任何输出，退出码却是 0。
        big = self.root / "big.bin"
        # 阈值必须超过 2048 MB，文件只能有这么大：用稀疏文件，逻辑大小 3 GB，磁盘上几乎不占空间。
        if not self.make_sparse_file(big, 3 * 1024**3):
            self.skipTest("当前环境的临时目录建不了稀疏文件")
        self.write(self.root / "small.txt", b"s")
        output = self.run_tool("inventory.ps1", "-Paths", self.root, "-MinMb", 2048)
        self.assertIn("## " + str(self.root), output)
        self.assertIn("big.bin", output)
        self.assertIn("3.00 GB", output)
        self.assertIn("其余 1 项不足 2048 MB 未列出", output)
        self.assertNotIn("small.txt", output)

    def test_盘点被Top截断时区分达到阈值与不足阈值(self):
        for name, size in (("a", 3), ("b", 2), ("c", 1)):
            self.write(self.root / name / "data.bin", b"x" * (size * self.MEGABYTE))
        self.write(self.root / "small.txt", b"s")
        output = self.run_tool(
            "inventory.ps1", "-Paths", self.root, "-MinMb", 1, "-Top", 1
        )
        listed = re.findall(r"\d 个文件  (\S+)  最新", output)
        self.assertEqual(["a"], listed, output)
        self.assertIn("另有 2 项达到阈值，超出 -Top 1 未列出", output)
        self.assertIn("其余 1 项不足 1 MB 未列出", output)
        # 达到阈值而被截掉的不能混进「不足阈值」，否则会被读成「大项已经列全」。
        self.assertNotIn("其余 3 项不足 1 MB 未列出", output)

    def test_盘点链接区分树内树外与悬空(self):
        self.write(self.root / "victim" / "keep.txt", b"victim")
        cache = self.root / "cache"
        self.write(cache / "real" / "a.txt", b"hello")
        self.make_symlink_or_skip(cache / "link_in", "real")
        self.make_junction(cache / "link_out", self.root / "victim")
        self.make_junction(cache / "link_dangling", self.root / "nowhere")
        output = self.run_tool("inventory.ps1", "-LinkRoot", cache)
        self.assertIn(
            "链接共 3 个：指向树内 1 个，指向树外 2 个（其中目标已不存在的 1 个）",
            output,
        )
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
        self.assertIn("分支 2 个", output)
        self.assertIn("未推送分支：feature/x", output)
        self.assertIn("未提交/未跟踪条目：1", output)
        self.assertNotIn("git 检查失败", output)

    def test_盘点仓库损坏时写明没查到而不是没问题(self):
        # .git 是个空目录时每条 git 命令都失败。把报错当成输出，会报出「分支 0 个、没有未提交改动」。
        broken = self.root / "broken"
        (broken / ".git").mkdir(parents=True)
        output = self.run_tool("inventory.ps1", "-Repo", broken, code=1)
        self.assertIn("git 检查失败", output)
        self.assertIn("分支 未查到", output)
        self.assertIn("HEAD 未查到", output)
        self.assertIn("未提交/未跟踪条目：未查到", output)
        self.assertNotIn("尚无提交", output)

    def test_盘点尚无提交的仓库不算检查失败(self):
        fresh = self.root / "fresh"
        fresh.mkdir()
        if not shutil.which("git"):
            self.skipTest("需要 git")
        self.git(fresh, "init", "-q")
        output = self.run_tool("inventory.ps1", "-Repo", fresh)
        self.assertIn("（尚无提交）", output)
        self.assertIn("未提交/未跟踪条目：0", output)
        self.assertNotIn("git 检查失败", output)
        # 已有别的分支、当前停在还没提交的 orphan 分支上，同样是正常状态。
        self.write(fresh / "tracked.txt", b"t")
        self.git(fresh, "add", "tracked.txt")
        self.git(fresh, "commit", "-q", "-m", "c")
        self.git(fresh, "checkout", "-q", "--orphan", "unborn")
        output = self.run_tool("inventory.ps1", "-Repo", fresh)
        self.assertIn("（尚无提交）", output)
        self.assertNotIn("git 检查失败", output)

    def test_盘点把裸仓库认作仓库而不是普通目录(self):
        projects = self.root / "projects"
        bare = projects / "mybare.git"
        bare.mkdir(parents=True)
        self.git(bare, "init", "-q", "--bare", ".")
        self.write(projects / "plain" / "a.txt", b"a")
        output = self.run_tool("inventory.ps1", "-Repo", projects, "-RepoTree")
        self.assertIn("裸仓库：mybare.git", output)
        self.assertNotIn("普通目录（不是仓库，没有可回退的历史）  mybare.git", output)
        self.assertIn("普通目录（不是仓库，没有可回退的历史）  plain", output)
        self.assertNotIn("git 检查失败", output)
        output = self.run_tool("inventory.ps1", "-Repo", bare)
        self.assertIn("裸仓库：", output)
        self.assertIn("未提交/未跟踪条目：不适用", output)
        # HEAD 损坏、git 已经认不出的裸仓库同样要按内容认出来：报成「普通目录，没有可回退的历史」，
        # 会让人放心地把它删掉。
        broken = projects / "bad_bare.git"
        broken.mkdir()
        for name in ("objects", "refs"):
            (broken / name).mkdir()
        (broken / "HEAD").write_bytes(b"garbage")
        output = self.run_tool("inventory.ps1", "-Repo", projects, "-RepoTree", code=1)
        self.assertIn("仓库：bad_bare.git", output)
        self.assertNotIn("普通目录（不是仓库，没有可回退的历史）  bad_bare.git", output)
        self.assertIn("git 检查失败", output)

    def test_盘点回收站目录里只有一个条目时也要列出(self):
        # 按「条目数不超过 1 就是空的」判断，会把只含一个孤儿、又没有 desktop.ini 的用户目录整个漏掉。
        letter = self.map_temp_drive()
        bin_root = Path(letter + ":\\") / "$Recycle.Bin"
        self.write(bin_root / "S-1-5-21-solo" / "zero.bin", b"")
        original = "C:\\原来的位置\\文件.txt"
        # 版本 1 的记录是固定 544 字节：头部 24 字节（版本、原始大小、删除时间各 8 字节），
        # 之后是 520 字节的固定缓冲区。原路径以空字符结尾，后面是填充，旧系统上还会残留旧数据。
        record = struct.pack("<qqq", 1, 5, 132000000000000000)
        path_bytes = (original + "\0GARBAGE_RESIDUE").encode("utf-16-le")
        self.write(
            bin_root / "S-1-5-21-test" / "$IAAA.txt",
            record + path_bytes + b"\0" * (520 - len(path_bytes)),
        )
        self.write(bin_root / "S-1-5-21-test" / "$RAAA.txt", b"data!")
        # 孤儿条目本身是链接时不跟进：体积不按它指向的别处算，行尾标出来。
        # 外面放一个 16 MB 的文件：跟进去了这一行会显示 0.02 GB，没跟进才是 0.00 GB。
        # 不要靠 seek 到 2 GB 处再写一个字节来造「稀疏文件」：不设稀疏标记，NTFS 会实打实占掉 2 GB。
        external = self.root / "external-big"
        big = external / "big.bin"
        self.write(big, b"\0" * (16 * self.MEGABYTE))
        self.make_junction(bin_root / "S-1-5-21-test" / "odd-link", external)
        output = self.run_tool("inventory.ps1", "-BinDrive", letter)
        self.assertIn("（所有者 S-1-5-21-solo）", output)
        self.assertIn("zero.bin", output)
        self.assertIn("孤儿文件（无登记记录）", output)
        odd_line = next(
            (line for line in output.splitlines() if "odd-link" in line), ""
        )
        self.assertIn("0.00 GB", odd_line)
        self.assertNotIn("0.02 GB", odd_line)
        self.assertTrue(odd_line.endswith("odd-link  [链接，未跟进]"), odd_line)
        self.assertIn("原路径: " + original, output)
        self.assertNotIn("\x00", output)
        self.assertNotIn("GARBAGE_RESIDUE", output)
        self.assertNotIn("记录解析失败", output)

    def test_盘点回收站不跟进目录本身的链接(self):
        # 只给条目查链接不够：回收站目录或用户目录本身是联接时，跟进去列目录、算体积、读文件头，
        # 会把别处的东西当成回收站内容报出来，后面的清理决策就跟着错。
        external = self.root / "external"
        self.write(external / "secret.txt", b"SECRET_HEADER_1234")
        self.write(external / "secret_dir" / "big.bin", b"x")
        first = self.map_temp_drive()
        self.make_junction(
            Path(first + ":\\") / "$Recycle.Bin" / "S-1-5-21-link", external
        )
        output = self.run_tool("inventory.ps1", "-BinDrive", first)
        self.assertIn("所有者 S-1-5-21-link 的目录是链接，未跟进", output)
        for leaked in ("secret.txt", "secret_dir", "SECRET"):
            self.assertNotIn(leaked, output)
        # 回收站目录本身是联接时同理：这个盘的回收站整个不列。
        mounted = self.root / "mounted"
        mounted.mkdir()
        second = self.map_temp_drive(mounted)
        self.make_junction(Path(second + ":\\") / "$Recycle.Bin", external)
        output = self.run_tool("inventory.ps1", "-BinDrive", second)
        self.assertIn("回收站目录本身或其上级是链接，未跟进", output)
        for leaked in ("secret.txt", "secret_dir", "SECRET"):
            self.assertNotIn(leaked, output)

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

        output = self.run_tool(
            "prune.ps1", "-AllowRoot", repo, "-Paths", cache, "-Apply"
        )
        self.assertFalse(os.path.lexists(cache))
        self.assertTrue(victim.is_file())
        self.assertIn(
            "树外目标 2 个均完好（其中 1 个在删除前就不存在，原本悬空）", output
        )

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

    def test_删除拒绝目标自己是仓库或含子仓库与工作树(self):
        # 只在父目录里查 git 查不出什么：允许根目录下直接放着仓库时，目标自己就是仓库。
        allow = self.root / "allow"
        own = self.make_repo(allow / "own")
        nested = allow / "nested"
        self.write(nested / "keep.txt", b"keep")
        self.make_repo(nested / "sub")
        worktree = allow / "worktree"
        self.git(own, "worktree", "add", "-q", str(worktree), "-b", "side")
        # 裸仓库和 .git 目录里没有名为 .git 的条目，只能按内容认：HEAD、objects、refs 齐全。
        container = allow / "container"
        bare = container / "bare.git"
        bare.mkdir(parents=True)
        self.git(bare, "init", "-q", "--bare", ".")
        metadata = (own / ".git", own / ".git" / "objects")
        listed = ",".join(
            str(path) for path in (own, nested, worktree, container, *metadata)
        )
        output = self.run_tool(
            "prune.ps1", "-AllowRoot", allow, "-Paths", listed, "-Apply"
        )
        marks = "拒绝：目标自己是仓库（含裸仓库），或里面有仓库、子仓库、工作树"
        self.assertEqual(5, output.count(marks), output)
        self.assertIn(str(own / ".git"), output)
        self.assertIn("拒绝：目标是裸仓库，或仓库元数据的一部分", output)
        self.assertTrue((own / "src" / "a.txt").is_file())
        self.assertTrue((nested / "sub" / ".git").is_dir())
        self.assertTrue((worktree / ".git").is_file())
        self.assertTrue((bare / "HEAD").is_file())
        self.assertTrue((own / ".git" / "HEAD").is_file())
        self.assertTrue((own / ".git" / "objects").is_dir())
        self.assertIn("删除 0 个目录", output)

    def test_删除拒绝盘符映射盘上的裸仓库(self):
        # 经盘符映射访问时，git 打印的是真实路径，拿路径与目标比对会漏掉裸仓库。
        mounted = self.root / "mounted"
        bare = mounted / "aliased.git"
        bare.mkdir(parents=True)
        self.git(bare, "init", "-q", "--bare", ".")
        letter = self.map_temp_drive(mounted)
        drive = letter + ":\\"
        output = self.run_tool(
            "prune.ps1", "-AllowRoot", drive, "-Paths", drive + "aliased.git", "-Apply"
        )
        self.assertIn("拒绝：目标自己是仓库（含裸仓库）", output)
        self.assertTrue((bare / "HEAD").is_file())
        self.assertIn("删除 0 个目录", output)

    def test_删除拒绝git目录是链接的仓库及其上级目录(self):
        # 经联接把 .git 放在别处的仓库：直接删它时 git 会拦住，删它的上级目录时却只看树里有没有
        # 仓库标记。链接型的 .git 不算标记的话，整个工作副本（含没提交的改动）就被删掉了。
        allow = self.root / "allow"
        linked = self.make_repo(allow / "container" / "linked_repo")
        self.write(linked / "uncommitted.txt", b"wip")
        metadata = self.root / "elsewhere" / "git"
        metadata.parent.mkdir()
        shutil.move(str(linked / ".git"), str(metadata))
        self.make_junction(linked / ".git", metadata)
        output = self.run_tool(
            "prune.ps1",
            "-AllowRoot",
            allow,
            "-Paths",
            f"{allow / 'container'},{linked}",
            "-Apply",
        )
        self.assertEqual(2, output.count("拒绝：目标自己是仓库（含裸仓库）"), output)
        self.assertIn(str(linked / ".git"), output)
        self.assertTrue((linked / "uncommitted.txt").is_file(), "没提交的改动被删了")
        self.assertTrue((metadata / "HEAD").is_file())
        self.assertIn("删除 0 个目录", output)

    def test_删除演练与执行给出同样的拒绝(self):
        # 演练就是给执行做预核对的：执行时会拒绝的，演练也要拒绝，不能打印成「未删除」了事。
        repo = self.make_repo()
        percent = self.write(self.root / "100%" / "x.txt", b"x").parent
        cache = self.write(repo / "cache" / "a.txt", b"a").parent
        listed = f"{repo / 'src'},{percent},{repo},{cache}"
        output = self.run_tool("prune.ps1", "-AllowRoot", self.root, "-Paths", listed)
        self.assertIn("拒绝：含有被 git 跟踪的文件", output)
        self.assertIn("拒绝：路径带 % 或双引号", output)
        self.assertIn("拒绝：目标自己是仓库（含裸仓库）", output)
        self.assertIn("（演练，未删除）", output)
        self.assertIn("拒绝 3 个", output)
        self.assertTrue((repo / "src" / "a.txt").is_file())
        self.assertTrue((percent / "x.txt").is_file())
        self.assertTrue((repo / ".git").is_dir())
        self.assertTrue(cache.is_dir())

    def test_删除特殊字符目录名时只删目标不伤同级目录(self):
        # 路径不加引号交给 cmd 时，& ; = 空格会被当成连接符或分隔符：foo;bar 让 rd 删掉了同级的 foo。
        targets = ["foo;bar", "R&D", "a b", "p!q", "foo=bar", "foo(1)bar"]
        neighbours = ["foo", "R", "a", "p", "100%"]
        allow = self.root / "allow"
        for name in targets + neighbours:
            self.write(allow / name / "keep.txt", b"keep")
        listed = ",".join(str(allow / name) for name in targets + ["100%"])
        output = self.run_tool(
            "prune.ps1", "-AllowRoot", allow, "-Paths", listed, "-Apply"
        )
        for name in targets:
            self.assertFalse(os.path.lexists(allow / name), name)
        for name in neighbours:
            self.assertTrue((allow / name / "keep.txt").is_file(), f"误删了 {name}")
        self.assertIn("删除 6 个目录", output)
        # 引号之内 cmd 仍会展开 %变量%，带 % 的路径不删、原样保留。
        self.assertIn("拒绝：路径带 % 或双引号", output)

    def test_删除带逗号的目录名时不拆成两个路径(self):
        allow = self.root / "allow"
        for name in ("myapp,old", "myapp", "old", "other"):
            self.write(allow / name / "keep.txt", b"keep")
        # 只在「逗号后面是另一条完整路径的开头」处拆开，目录名里的逗号留在路径里。
        # 见逗号就拆的话，被删的是同级的 myapp，清单里点名的「myapp,old」反而留着。
        listed = f"{allow / 'myapp,old'},{allow / 'other'}"
        output = self.run_tool(
            "prune.ps1", "-AllowRoot", allow, "-Paths", listed, "-Apply"
        )
        self.assertFalse(os.path.lexists(allow / "myapp,old"))
        self.assertFalse((allow / "other").exists())
        self.assertTrue((allow / "myapp" / "keep.txt").is_file(), "误删了 myapp")
        self.assertTrue((allow / "old" / "keep.txt").is_file(), "误删了 old")
        self.assertIn("删除 2 个目录", output)

    def test_安全删除拒绝写成子目录加点点的盘根(self):
        # Z:\sub\.. 写法上不是盘根，实际就是整个盘：不先规范化，盘根保护形同虚设。
        letter = self.map_temp_drive()
        drive = Path(letter + ":\\")
        victim = self.write(drive / "victim_root.txt", b"keep")
        self.write(drive / "sub" / "nested.txt", b"keep")
        common = str(SCRIPTS / "common.ps1").replace("'", "''")
        lines = [
            f". '{common}'",
            "try { Remove-TreeWithRd '"
            + letter
            + ":\\sub\\..' | Out-Null; 'deleted' }",
            "catch { 'refused: ' + $_.Exception.Message }",
            "try { Remove-TreeWithRd '" + letter + ":\\' | Out-Null; 'deleted' }",
            "catch { 'refused: ' + $_.Exception.Message }",
        ]
        output = self.run_powershell(
            self.write_powershell(self.root / "probe.ps1", lines)
        )
        self.assertNotIn("deleted", output, output)
        self.assertEqual(2, output.count("refused: "), output)
        self.assertEqual(b"keep", victim.read_bytes(), "盘根下的文件被清掉了")
        self.assertTrue((drive / "sub" / "nested.txt").is_file())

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
        # newline="" 让内容里的 \r\n 原样写入：文本模式再换一次会变成 \r\r\n，表头最后一列就带上回车符。
        plan.write_text(
            f"TempPath,RefPath,Size,SHA256\r\n{self.root / 'dup' / 'a.txt'},{outside},5,abc\r\n",
            encoding="utf-8",
            newline="",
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
        self.run_tool(
            "dedup.ps1", "plan", "-DupRoot", dup, "-RefRoots", keep, "-PlanCsv", plan
        )
        self.write(keep / "change.txt", b"new")
        moved = self.root / "moved"
        (dup / "moved").rename(moved)
        self.make_junction(dup / "moved", moved)
        output = self.run_tool(
            "dedup.ps1",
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

    def test_去重保留侧读不了的候选只报一次错(self):
        # 保留侧的候选全都算不出哈希时，这个文件没法比对：只记失败，不能再算一份「内容不同」。
        keep, dup = self.root / "keep", self.root / "dup"
        for name, content in (
            ("a.txt", b"hello"),
            ("b.txt", b"world"),
            ("c.txt", b"same"),
        ):
            self.write(keep / name, content)
        self.write(dup / "a.txt", b"hello")
        self.write(dup / "again" / "a.txt", b"hello")
        self.write(dup / "b.txt", b"other")
        self.write(dup / "c.txt", b"same")
        # 独占打开保留侧的 a.txt：别的句柄连读都打不开，模拟它正被占用。
        self.lock_exclusively(keep / "a.txt")
        output = self.run_tool(
            "dedup.ps1",
            "-Action",
            "plan",
            "-DupRoot",
            dup,
            "-RefRoots",
            keep,
            "-PlanCsv",
            self.root / "plan.csv",
        )
        # 独占中的文件在读身份时就被挡住，报错里带上路径。候选的身份按路径缓存：同一个读不出来的候选
        # 被两个待删文件遇到，只报一次；每个待删文件各记一次失败，分类不受影响。
        self.assertIn("读取文件身份失败（保留侧", output)
        self.assertEqual(1, output.count("不影响保留"), output)
        self.assertIn("重复（可删除）      = 1 个文件", output)
        self.assertIn("同名同大小但内容不同（保留）= 1 个文件", output)
        self.assertIn("哈希/读取失败（保留）= 2", output)

    def test_去重执行按实际位置拒绝落在两棵目录里的结果日志(self):
        # 重复目录或保留目录经盘符映射传入、日志写在它们的真实路径下时，字符串比对认不出日志落在目录里面
        # （实测日志被写进了重复目录）。按实际位置比对；日志确实在外面时照常执行，不能变成一律拒绝。
        keep, dup = self.root / "keep", self.root / "dup"
        self.write(keep / "a.txt", b"hello")
        self.write(dup / "a.txt", b"hello")
        mapped = self.map_temp_drive(self.root) + ":\\"
        plan = self.root / "plan.csv"
        refused = "结果日志必须放在去重目录和保留目录之外"
        for dup_root, ref_roots, log in (
            (str(Path(mapped) / "dup"), keep, dup / "result.log"),
            (dup, str(Path(mapped) / "keep"), keep / "result.log"),
        ):
            self.dedup("plan", dup_root, ref_roots, "-PlanCsv", plan)
            with self.subTest(log=log):
                output = self.dedup(
                    "apply",
                    dup_root,
                    ref_roots,
                    "-PlanCsv",
                    plan,
                    "-ResultLog",
                    log,
                    code=1,
                )
                self.assertIn(refused, output)
                self.assertFalse(log.exists(), "被拒绝时不该留下日志文件")
            self.assertEqual(
                b"hello", (dup / "a.txt").read_bytes(), "被拒绝时不得删文件"
            )
        # 日志在两棵目录之外时照常执行（计划是上面最后一次生成的，沿用同样的盘符写法）。
        log = self.root / "result.log"
        output = self.dedup(
            "apply",
            dup,
            str(Path(mapped) / "keep"),
            "-PlanCsv",
            plan,
            "-ResultLog",
            log,
        )
        self.assertIn("删除 1 条", output)
        self.assertFalse((dup / "a.txt").exists())
        self.assertEqual(b"hello", (keep / "a.txt").read_bytes())
        self.assertTrue(log.is_file())

    def test_去重在盘根下按同相对路径挑选保留侧(self):
        # 盘根已经带分隔符，再按「长度 + 1」截相对路径会多吃一个字符，同相对路径的候选就排不到前面。
        # 重复目录就是盘根；保留目录要放在这个盘之外，否则两者重叠会被拒绝。
        mounted = self.root / "drive"
        mounted.mkdir()
        letter = self.map_temp_drive(mounted)
        drive = Path(letter + ":\\")
        keep = self.root / "keep"
        for base in (keep, drive):
            self.write(base / "a.txt", b"hello")
            self.write(base / "sub" / "a.txt", b"hello")
        plan = self.root / "plan.csv"
        output = self.run_tool(
            "dedup.ps1",
            "-Action",
            "plan",
            "-DupRoot",
            drive,
            "-RefRoots",
            keep,
            "-PlanCsv",
            plan,
        )
        self.assertIn("重复（可删除）      = 2 个文件", output)
        rows = csv.DictReader(plan.read_text(encoding="utf-8-sig").splitlines())
        kept = {row["TempPath"][len(str(drive)) :]: row["RefPath"] for row in rows}
        self.assertEqual(
            {
                "a.txt": str(keep / "a.txt"),
                "sub\\a.txt": str(keep / "sub" / "a.txt"),
            },
            kept,
        )

    def dedup(self, action, dup_root, ref_roots, *args, code=0):
        return self.run_tool(
            "dedup.ps1",
            "-Action",
            action,
            "-DupRoot",
            dup_root,
            "-RefRoots",
            ref_roots,
            *args,
            code=code,
        )

    def test_去重拒绝重复目录与保留目录是同一个地方的不同写法(self):
        # 重复目录和保留目录是同一个地方、只是写法不同（盘符映射）：路径字符串比对认不出来，
        # 而同一个文件的哈希当然相同。保留侧另有同名同内容的副本时更隐蔽：只认第一个哈希相同的候选，
        # 会把它当成「保留侧」，删掉的却是保留目录里的文件（实测）。所以这种情况在入口就整个拒绝，
        # 计划都不生成；被映射的是重复目录还是保留目录、映射的是整个目录还是它的子目录，都一样。
        keep = self.root / "keep"
        relatives = ("a.txt", "one/b.txt", "two/b.txt")
        for relative in relatives:
            self.write(keep / relative, b"hello")
        whole = self.map_temp_drive(keep) + ":\\"
        inside = self.map_temp_drive(keep / "one") + ":\\"
        parent = self.map_temp_drive(self.root) + ":\\"
        elsewhere = self.write(self.root / "other" / "c.txt", b"hello").parent
        refused = "拒绝：保留目录与重复目录按实际位置重叠"
        digest = hashlib.sha256(b"hello").hexdigest()
        for action in ("plan", "apply"):
            plan = self.root / f"plan-{action}.csv"
            log = self.root / f"result-{action}.log"
            extra = ()
            if action == "apply":
                # 手写一份内容合法的计划：拦住执行的只能是入口的拒绝，而不是「计划文件不存在」。
                original = keep / "a.txt"
                plan.write_text(
                    f"TempPath,RefPath,Size,SHA256\r\n{original},{original},5,{digest}\r\n",
                    encoding="utf-8",
                    newline="",
                )
                extra = ("-ResultLog", log)
            for case, dup_root, ref_roots in (
                ("整个保留目录被映射", whole, keep),
                ("两个保留目录之一被映射", whole, f"{elsewhere},{keep}"),
                ("保留目录的子目录被映射", inside, keep),
                ("保留目录一侧写成映射盘符", keep, whole),
                ("重复目录是保留目录上级的映射", parent, keep),
                ("两个映射盘互相包含", parent, whole),
            ):
                with self.subTest(action=action, case=case):
                    output = self.dedup(
                        action, dup_root, ref_roots, "-PlanCsv", plan, *extra, code=1
                    )
                    self.assertIn(refused, output)
                    if action == "apply":
                        self.assertFalse(log.exists(), "被拒绝时不该留下结果日志")
            if action == "plan":
                self.assertFalse(plan.exists(), "被拒绝时不该留下计划文件")
            for relative in relatives:
                self.assertEqual(b"hello", (keep / relative).read_bytes(), relative)

    def test_去重把硬链接当成同一个文件不删(self):
        # 两侧互为硬链接：是同一个文件的两个名字。删掉一个不丢数据，却腾不出空间，不算重复。
        keep, dup = self.root / "keep", self.root / "dup"
        dup.mkdir()
        original = self.write(keep / "zzz" / "a.txt", b"hello")
        os.link(original, dup / "a.txt")
        plan = self.root / "plan.csv"
        output = self.dedup("plan", dup, keep, "-PlanCsv", plan)
        self.assertIn("重复（可删除）      = 0 个文件", output)
        self.assertIn("两侧是同一个文件（保留）= 1 个文件", output)
        # 保留侧另有一份内容相同的独立副本、而且排在硬链接前面时，硬链接仍是同一个文件，不能被
        # 当成「另有保留侧」的重复文件。
        self.write(keep / "aaa" / "a.txt", b"hello")
        output = self.dedup("plan", dup, keep, "-PlanCsv", plan)
        self.assertIn("重复（可删除）      = 0 个文件", output)
        self.assertIn("两侧是同一个文件（保留）= 1 个文件", output)
        # 两个目录并不重叠、但计划里的一对其实是同一个文件：执行阶段对计划行再核一次身份。
        digest = hashlib.sha256(b"hello").hexdigest()
        plan.write_text(
            f"TempPath,RefPath,Size,SHA256\r\n{dup / 'a.txt'},{original},5,{digest}\r\n",
            encoding="utf-8",
            newline="",
        )
        log = self.root / "result.log"
        output = self.dedup("apply", dup, keep, "-PlanCsv", plan, "-ResultLog", log)
        self.assertIn("跳过 1 条", output)
        self.assertIn("同一个文件", log.read_text(encoding="utf-8-sig"))
        self.assertTrue((dup / "a.txt").is_file(), "硬链接这个名字被删了")
        self.assertEqual(b"hello", original.read_bytes())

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
        output = self.move(listing, report, "-Apply")
        self.assertIn("已转移=2", output)
        self.assertIn("跳过=2", output)
        self.assertIn("目标已存在", output)
        self.assertEqual(b"alpha", (destination / "a.txt").read_bytes())
        self.assertEqual(
            b"beta" * 1000, (destination / "资料" / "sub" / "b.bin").read_bytes()
        )
        self.assertEqual(b"existing", (destination / "exists.txt").read_bytes())
        self.assertFalse((source / "a.txt").exists())
        self.assertFalse((source / "资料").exists())
        self.assertTrue((source / "a2.txt").is_file(), "目标已存在时源必须原样保留")
        self.assertIn("已转移", report.read_text(encoding="utf-8-sig"))

    def test_转移默认只演练加Apply才改动(self):
        source = self.root / "source"
        destination = self.root / "destination"
        self.write(source / "a.txt", b"alpha")
        self.write(source / "dir" / "b.txt", b"beta")
        listing = self.root / "list.tsv"
        listing.write_text(
            f"{source / 'a.txt'}\t{destination / 'a.txt'}\n"
            f"{source / 'dir'}\t{destination / 'dir'}\n",
            encoding="utf-8",
        )
        # 记录目录还不存在：照常建出来，报告落在里面。
        report = self.root / "records" / "report.csv"
        output = self.move(listing, report)
        self.assertIn("演练：可转移：", output)
        self.assertIn("可转移=2", output)
        self.assertEqual(
            ["可转移", "可转移"],
            [
                row["Status"]
                for row in csv.DictReader(
                    report.read_text(encoding="utf-8-sig").splitlines()
                )
            ],
        )
        self.assertTrue((source / "a.txt").is_file(), "演练不得移动文件")
        self.assertTrue((source / "dir" / "b.txt").is_file(), "演练不得移动目录")
        self.assertFalse(destination.exists())

        output = self.move(listing, report, "-Apply")
        self.assertIn("已转移=2", output)
        self.assertNotIn("演练：", output)
        self.assertEqual(b"alpha", (destination / "a.txt").read_bytes())
        self.assertEqual(b"beta", (destination / "dir" / "b.txt").read_bytes())
        # 搬空的上级目录留着，由调用方确认后再清。
        self.assertEqual([], list(source.iterdir()))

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
        output = self.move(listing, self.root / "report.csv", "-Apply")
        self.assertIn("拒绝（源树含链接或读不全）", output)
        self.assertIn("拒绝=1", output)
        self.assertTrue((source / "linked" / "a.txt").is_file())
        self.assertTrue(victim.is_file())
        self.assertFalse((self.root / "destination" / "linked").exists())

    def test_转移拒绝目标落在源内与位于联接之下的源(self):
        # 目录往自己的子目录里复制，校验照样通过；随后删源，连刚复制出来的那份一起删掉。
        source = self.root / "source"
        self.write(source / "a.txt", b"a")
        real = self.write(self.root / "real" / "data.txt", b"data").parent
        repo = self.root / "repo"
        repo.mkdir()
        self.make_junction(repo / "link", real)
        moved = self.root / "moved"
        listing = self.root / "list.tsv"
        listing.write_text(
            "\n".join(
                [
                    f"{source}\t{source / 'inside'}",
                    f"{repo / 'link' / 'data.txt'}\t{moved / 'data.txt'}",
                    f"{repo / 'link'}\t{moved / 'link'}",
                ]
            )
            + "\n",
            encoding="utf-8",
        )
        output = self.move(listing, self.root / "report.csv", "-Apply")
        self.assertIn("拒绝（源与目标互相包含）", output)
        self.assertIn("拒绝（源或其上级是链接）", output)
        self.assertIn("拒绝（源本身是链接）", output)
        self.assertIn("拒绝=3", output)
        self.assertEqual(b"a", (source / "a.txt").read_bytes())
        self.assertFalse((source / "inside").exists())
        self.assertEqual(b"data", (real / "data.txt").read_bytes())
        self.assertFalse(moved.exists())
        self.assertTrue(os.path.lexists(repo / "link"))

    def test_转移拒绝盘根与带百分号的源(self):
        letter = self.map_temp_drive()
        drive = Path(letter + ":\\")
        self.write(drive / "percent100%" / "a.txt", b"a")
        destination = self.root / "destination"
        listing = self.root / "list.tsv"
        listing.write_text(
            f"{drive}\t{destination}\n{drive / 'percent100%'}\t{destination / 'percent100%'}\n",
            encoding="utf-8",
        )
        output = self.move(listing, self.root / "report.csv", "-Apply")
        self.assertIn("拒绝（源是盘根或共享根）", output)
        self.assertIn("拒绝（路径带 % 或双引号", output)
        self.assertIn("拒绝=2", output)
        self.assertEqual(b"a", (drive / "percent100%" / "a.txt").read_bytes())
        self.assertFalse(destination.exists(), "被拒绝的项不该留下半份副本")

    def test_转移清单里的点点写法折算成盘根后被拒绝(self):
        # Z:\sub\.. 与 Z:\. 写法上不是盘根，实际就是整个盘：清单解析时先规范化，预检才认得出来。
        letter = self.map_temp_drive()
        drive = Path(letter + ":\\")
        victim = self.write(drive / "victim.txt", b"keep")
        self.write(drive / "sub" / "nested.txt", b"keep")
        destination = self.root / "destination"
        listing = self.root / "list.tsv"
        listing.write_text(
            f"{drive / 'sub' / '..'}\t{destination}\n{drive / '.'}\t{destination / 'again'}\n",
            encoding="utf-8",
        )
        output = self.move(listing, self.root / "report.csv", "-Apply")
        self.assertEqual(2, output.count("拒绝（源是盘根或共享根）"), output)
        self.assertIn("拒绝=2", output)
        self.assertEqual(b"keep", victim.read_bytes(), "盘根下的文件被搬走或删掉了")
        self.assertTrue((drive / "sub" / "nested.txt").is_file())
        self.assertFalse(destination.exists())

    def test_转移拒绝共享根作为源(self):
        # UNC 共享根和盘根一样不能当源。预检只认盘根时，演练报「可转移」，执行会先把整个共享
        # 复制一遍，到删源那一步才被拒绝。共享根下的路径不在此列。
        # 共享不用真实存在：这项判断在触碰文件系统之前就完成，所以也不会碰任何真实的共享。
        share = r"\\127.0.0.1\no-such-share"
        destination = self.root / "destination"
        listing = self.root / "list.tsv"
        listing.write_text(
            f"{share}\t{destination}\n{share}\\sub\t{destination / 'sub'}\n",
            encoding="utf-8",
        )
        output = self.move(listing, self.root / "report.csv")
        self.assertIn("演练：拒绝（源是盘根或共享根）：" + share, output)
        self.assertIn("演练：跳过（源不存在）：" + share + "\\sub", output)
        self.assertIn("拒绝=1", output)
        output = self.move(listing, self.root / "report.csv", "-Apply")
        self.assertIn("拒绝（源是盘根或共享根）：" + share, output)
        self.assertFalse(destination.exists(), "被拒绝的项不该留下半份副本")

    def test_转移目标已有的上级是文件时演练就拒绝(self):
        # 目标写在一个普通文件下面：预检以前放行，演练报「可转移」，到执行阶段建目录才报错。
        source = self.write(self.root / "source.txt", b"alpha")
        blocker = self.write(self.root / "blocker.txt", b"not a directory")
        listing = self.root / "list.tsv"
        listing.write_text(f"{source}\t{blocker / 'sub' / 'a.txt'}\n", encoding="utf-8")
        output = self.move(listing, self.root / "report.csv")
        self.assertIn("演练：拒绝（目标已有的上级是文件，不是目录）", output)
        output = self.move(listing, self.root / "report.csv", "-Apply")
        self.assertIn("拒绝=1", output)
        self.assertNotIn("错误", output)
        self.assertEqual(b"alpha", source.read_bytes())
        self.assertEqual(b"not a directory", blocker.read_bytes())

    def test_转移目标与报告直接放在盘根下时可用(self):
        # PowerShell 5.1 的 New-Item -Force 遇到已是盘根的上级目录会报「路径的形式不合法」。
        mounted = self.root / "mounted"
        mounted.mkdir()
        letter = self.map_temp_drive(mounted)
        drive = Path(letter + ":\\")
        source = self.write(self.root / "source" / "a.txt", b"alpha")
        listing = self.root / "list.tsv"
        listing.write_text(f"{source}\t{drive / 'a.txt'}\n", encoding="utf-8")
        report = drive / "report.csv"
        output = self.move(listing, report, "-Apply")
        self.assertIn("已转移=1", output)
        self.assertEqual(b"alpha", (drive / "a.txt").read_bytes())
        self.assertFalse(source.exists())
        self.assertTrue(report.is_file())

    def test_转移拒绝经点点或联接指回源内的目标(self):
        # 目标写法上在别处，实际落在源目录里面：复制会把源目录灌进它自己。
        src = self.root / "src"
        self.write(src / "a.txt", b"a")
        src2 = self.root / "src2"
        self.write(src2 / "b.txt", b"b")
        self.make_junction(self.root / "link_to_src2", src2)
        other = self.root / "other"
        other.mkdir()
        missing = next(
            name for name in "ZYXWVUTSRQPONMLKJIHGF" if not os.path.exists(name + ":\\")
        )
        listing = self.root / "list.tsv"
        listing.write_text(
            f"{src}\t{other / '..' / 'src' / 'inside'}\n"
            f"{src2}\t{self.root / 'link_to_src2' / 'inside'}\n"
            f"{src / 'a.txt'}\t{missing}:\\x\\a.txt\n",
            encoding="utf-8",
        )
        output = self.move(listing, self.root / "report.csv", "-Apply")
        self.assertIn("拒绝（源与目标互相包含）", output)
        self.assertEqual(
            2, output.count("目标所在的盘不存在，或目标及其上级是链接"), output
        )
        self.assertIn("拒绝=3", output)
        self.assertFalse((src / "inside").exists(), "副本被写进了源目录")
        self.assertFalse((src2 / "inside").exists(), "副本经联接被写进了源目录")
        self.assertEqual(b"a", (src / "a.txt").read_bytes())
        self.assertEqual(b"b", (src2 / "b.txt").read_bytes())
        self.assertTrue(os.path.lexists(self.root / "link_to_src2"))

    def test_转移清单里有无效路径时整批不动(self):
        good = self.write(self.root / "source" / "a.txt", b"alpha")
        listing = self.root / "list.tsv"
        listing.write_text(
            f"{good}\t{self.root / 'destination' / 'a.txt'}\n"
            f"relative\\b.txt\t{self.root / 'destination' / 'b.txt'}\n"
            f"{self.root / 'bad|name'}\t{self.root / 'destination' / 'c.txt'}\n",
            encoding="utf-8",
        )
        report = self.root / "report.csv"
        output = self.move(listing, report, "-Apply", code=1)
        self.assertIn("清单里的路径无效", output)
        self.assertTrue(good.is_file(), "清单有问题时不该先搬走排在前面的项")
        self.assertFalse((self.root / "destination").exists())
        self.assertFalse(report.exists())

    def test_转移期间源目录有新文件时不删源(self):
        # 复制与校验要花时间：期间写进源目录的文件不在校验名单里，跟着源一起删掉就没了。
        source = self.root / "source"
        for index in range(3000):
            self.write(source / f"f{index:04d}.bin", b"x" * 4096)
        destination = self.root / "destination"
        listing = self.root / "list.tsv"
        listing.write_text(f"{source}\t{destination}\n", encoding="utf-8")
        late = source / "late"
        stop = threading.Event()
        written, failures = [], []

        def keep_writing():
            try:
                deadline = time.monotonic() + 120
                while not stop.is_set() and time.monotonic() < deadline:
                    # 目标目录一出现说明复制已经开始，这时往源里写才落在「快照之后、删源之前」。
                    if destination.exists():
                        late.mkdir(exist_ok=True)
                        (late / f"n{len(written)}.bin").write_bytes(b"late")
                        written.append(late / f"n{len(written)}.bin")
                    time.sleep(0.01)
            except OSError as error:
                failures.append(error)

        worker = threading.Thread(target=keep_writing)
        worker.start()
        try:
            output = self.move(listing, self.root / "report.csv", "-Apply", code=1)
        finally:
            stop.set()
            worker.join()
        self.assertEqual([], failures)
        self.assertTrue(written, "写入线程应当在复制期间写进过文件")
        self.assertIn("已复制未删源=1", output)
        self.assertIn("复制期间源目录有变化", output)
        for index in range(3000):
            self.assertTrue(
                (source / f"f{index:04d}.bin").is_file(), f"f{index:04d}.bin 丢了"
            )
        for path in written:
            self.assertTrue(path.is_file(), f"复制期间新写的 {path.name} 丢了")
        self.assertTrue(
            (destination / "f0000.bin").is_file(), "已复制的部分应留在目标里"
        )

    def test_转移某一项执行出错时不覆写前一项的结果(self):
        # 第二项的源文件被别的程序独占，预检发现不了，到执行阶段才出错。错误只记在它自己那一行，
        # 前一项已经完成的结果不能被改写，退出码也要如实。
        first = self.write(self.root / "first.txt", b"alpha")
        locked = self.write(self.root / "locked.txt", b"locked")
        destination = self.root / "destination"
        listing = self.root / "list.tsv"
        listing.write_text(
            f"{first}\t{destination / 'first.txt'}\n"
            f"{locked}\t{destination / 'locked.txt'}\n",
            encoding="utf-8",
        )
        self.lock_exclusively(locked)
        report = self.root / "report.csv"
        output = self.move(listing, report, "-Apply", code=1)
        self.assertIn("已转移=1", output)
        self.assertIn("错误=1", output)
        # 出错的那一项只打印一行，不另起一行重复报错。
        self.assertEqual(
            1,
            len([line for line in output.splitlines() if line.startswith("错误：")]),
            output,
        )
        rows = list(csv.DictReader(report.read_text(encoding="utf-8-sig").splitlines()))
        self.assertEqual(["已转移", "错误"], [row["Status"] for row in rows], output)
        self.assertEqual(b"alpha", (destination / "first.txt").read_bytes())
        self.assertFalse(first.exists())
        # 独占中的文件打不开，只能看它还在、大小没变。
        self.assertTrue(locked.is_file())
        self.assertEqual(len(b"locked"), locked.stat().st_size)

    def test_转移只读文件后副本保持只读且源删除(self):
        single = self.write(self.root / "source" / "a.txt", b"alpha")
        inner = self.write(self.root / "source-dir" / "b.txt", b"beta")
        for path in (single, inner):
            os.chmod(path, stat.S_IREAD)
        destination = self.root / "destination"
        listing = self.root / "list.tsv"
        listing.write_text(
            f"{single}\t{destination / 'a.txt'}\n{self.root / 'source-dir'}\t{destination / 'dir'}\n",
            encoding="utf-8",
        )
        copies = [destination / "a.txt", destination / "dir" / "b.txt"]
        self.addCleanup(self.make_writable, [*copies, single, inner])
        output = self.move(listing, self.root / "report.csv", "-Apply")
        self.assertIn("已转移=2", output)
        for path, content in zip(copies, (b"alpha", b"beta")):
            self.assertEqual(content, path.read_bytes())
            self.assertTrue(
                os.stat(path).st_file_attributes & stat.FILE_ATTRIBUTE_READONLY
            )
        self.assertFalse(single.exists())
        self.assertFalse((self.root / "source-dir").exists())

    def test_转移特殊字符目录名时只删源不伤同级目录(self):
        names = ["foo;bar", "R&D", "a b"]
        neighbours = ["foo", "R", "a"]
        for name in names + neighbours:
            self.write(self.root / name / "x.txt", b"x")
        destination = self.root / "destination"
        listing = self.root / "list.tsv"
        listing.write_text(
            "".join(f"{self.root / name}\t{destination / name}\n" for name in names),
            encoding="utf-8",
        )
        output = self.move(listing, self.root / "report.csv", "-Apply")
        self.assertIn("已转移=3", output)
        for name in names:
            self.assertFalse((self.root / name).exists(), name)
            self.assertEqual(b"x", (destination / name / "x.txt").read_bytes())
        for name in neighbours:
            self.assertEqual(
                b"x", (self.root / name / "x.txt").read_bytes(), f"误删了 {name}"
            )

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
            "-Apply",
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
            "-Apply",
        )
        self.assertIn("已移除联接", output)
        self.assertIn("拒绝（不是联接，是真实目录）", output)
        self.assertFalse(os.path.lexists(repo / "target"))
        self.assertTrue((real / "target").is_dir(), "撤销只摘链接，数据保留")
        self.assertEqual(b"keep", (repo / "target-v2" / "existing.txt").read_bytes())

    def test_目录联接默认只演练加Apply才改动(self):
        repo = self.root / "repo"
        repo.mkdir()
        real = self.root / "real-data"
        output = self.run_tool(
            "transfer.ps1",
            "-Action",
            "junction",
            "-Repo",
            repo,
            "-DataRoot",
            real,
            "-Names",
            "target",
        )
        self.assertIn("演练：将创建联接", output)
        self.assertIn("共创建 0 个联接", output)
        self.assertFalse(os.path.lexists(repo / "target"), "演练不得建联接")
        self.assertFalse(real.exists(), "演练不得建实际存放目录")

        self.run_tool(
            "transfer.ps1",
            "-Action",
            "junction",
            "-Repo",
            repo,
            "-DataRoot",
            real,
            "-Names",
            "target",
            "-Apply",
        )
        self.assertTrue(os.path.isjunction(repo / "target"))
        output = self.run_tool(
            "transfer.ps1",
            "-Action",
            "unjunction",
            "-Repo",
            repo,
            "-DataRoot",
            real,
            "-Names",
            "target",
        )
        self.assertIn("演练：将移除联接", output)
        self.assertTrue(os.path.isjunction(repo / "target"), "演练不得摘联接")
        self.run_tool(
            "transfer.ps1",
            "-Action",
            "unjunction",
            "-Repo",
            repo,
            "-DataRoot",
            real,
            "-Names",
            "target",
            "-Apply",
        )
        self.assertFalse(os.path.lexists(repo / "target"))
        self.assertTrue((real / "target").is_dir())

    def test_目录联接拒绝点号与分隔符的目录名(self):
        real = self.write(self.root / "real" / "keep.txt", b"keep").parent
        repo = self.root / "repo"
        # 仓库目录自己就是联接时，「.」指向它本身：不拦的话 unjunction 会把仓库这个入口整个摘掉。
        self.make_junction(repo, real)
        for name in (".", ".."):
            output = self.run_tool(
                "transfer.ps1",
                "-Action",
                "unjunction",
                "-Repo",
                repo,
                "-Names",
                name,
                code=1,
            )
            self.assertIn("目录名只能是单独一段", output)
            self.assertTrue(
                os.path.isjunction(repo), f"unjunction 的目录名「{name}」摘掉了仓库联接"
            )
        # 以点结尾、含通配符或分隔符的名字，交给系统时会被改写成另一个名字或另一个位置。
        for name in (".", "..", r"..\escape", "target.", "a*b"):
            output = self.run_tool(
                "transfer.ps1",
                "-Action",
                "junction",
                "-Repo",
                repo,
                "-DataRoot",
                self.root / "real-data",
                "-Names",
                name,
                code=1,
            )
            self.assertIn("目录名只能是单独一段", output)
            self.assertFalse(os.path.lexists(self.root / "escape"))
        # 全是逗号或空白、一个名字都没给出：不能悄悄报「共创建 0 个联接」后正常退出。
        for action in ("junction", "unjunction"):
            output = self.run_tool(
                "transfer.ps1",
                "-Action",
                action,
                "-Repo",
                repo,
                "-DataRoot",
                self.root / "real-data",
                "-Names",
                " , , ",
                code=1,
            )
            self.assertIn("没有给出任何目录名", output)
        self.assertTrue(os.path.isjunction(repo), "仓库目录自己的联接必须还在")
        self.assertEqual(b"keep", (real / "keep.txt").read_bytes())

    # ---------- 回收站 ----------

    def test_回收站只读列出真实回收站(self):
        system_drive = os.environ.get("SystemDrive", "C:").rstrip(":") or "C"
        output = self.run_tool("recycle-bin.ps1", "-Drive", system_drive)
        self.assertIn("回收站当前", output)
        self.assertNotIn("跳过", output)

    def test_回收站清理只动孤儿与悬空记录(self):
        sid = self.root / "bin" / self.current_sid()
        self.write(sid / "desktop.ini", b"[.ShellClassInfo]")
        self.write(sid / "$IAAA.txt", b"record-without-data")
        self.write(sid / "$RBBB.txt", b"x" * (2 * self.MEGABYTE))
        self.write(sid / "$ICCC.txt", b"record")
        self.write(sid / "$RCCC.txt", b"data-with-record")
        self.write(sid / "odd.bin", b"tiny")
        output = self.purge_bin(self.root / "bin")
        self.assertIn("已删除（悬空登记记录）：$IAAA.txt", output)
        self.assertIn("已删除（孤儿数据文件）：$RBBB.txt", output)
        self.assertFalse((sid / "$IAAA.txt").exists())
        self.assertFalse((sid / "$RBBB.txt").exists())
        self.assertTrue((sid / "$ICCC.txt").is_file(), "成对的记录与数据要保留")
        self.assertTrue((sid / "$RCCC.txt").is_file())
        self.assertTrue((sid / "desktop.ini").is_file())
        self.assertTrue((sid / "odd.bin").is_file(), "不足阈值的孤儿保留")
        self.assertIn("保留：odd.bin", output)

    def test_回收站系统接口清不完时重试并把残留计为失败(self):
        # 不带 -BinRoot 才会走系统接口。用替身函数顶替 Clear-RecycleBin：既不碰真实回收站，
        # 又能控制它「清不完」。回收站目录放在映射盘上，脚本按真实规则拼出路径，落点仍是沙箱。
        letter = self.map_temp_drive()
        sid = Path(letter + ":\\") / "$Recycle.Bin" / self.current_sid()
        self.write(sid / "$IAAA.txt", b"record-without-data")
        self.write(sid / "$ICCC.txt", b"record")
        self.write(sid / "$RCCC.txt", b"data-with-record")
        script = str(SCRIPTS / "recycle-bin.ps1").replace("'", "''")
        lines = [
            "function Clear-RecycleBin {",
            "    [CmdletBinding()] param([string]$DriveLetter, [switch]$Force)",
            "    throw 'simulated: system api incomplete'",
            "}",
            # 放进子作用域里点源调用：脚本里的 exit 只结束这个作用域，退出码由包装脚本转交出去。
            "& {",
            f". '{script}' -Drive {letter} -Purge -MinOrphanBytes {self.MEGABYTE}",
            "}",
            "exit $LASTEXITCODE",
        ]
        # 系统接口两次都没完成：孤儿照常直接删掉，剩下的成对条目计为失败，退出码非 0。
        output = self.run_powershell(
            self.write_powershell(self.root / "wrapper.ps1", lines), code=1
        )
        self.assertIn("系统接口未完成：simulated", output)
        self.assertIn("系统接口仍未完成：simulated", output)
        self.assertIn("已删除（悬空登记记录）：$IAAA.txt", output)
        self.assertIn("仍有 2 项未能清空", output)
        self.assertFalse((sid / "$IAAA.txt").exists())
        self.assertTrue((sid / "$ICCC.txt").is_file())
        self.assertTrue((sid / "$RCCC.txt").is_file())

    def test_回收站清理跳过其他用户的目录(self):
        own = self.root / "bin" / self.current_sid()
        other = self.root / "bin" / "S-1-5-21-other"
        self.write(own / "$RAAA.txt", b"x" * (2 * self.MEGABYTE))
        self.write(other / "$RBBB.txt", b"x" * (2 * self.MEGABYTE))
        output = self.purge_bin(self.root / "bin")
        self.assertIn(
            "跳过（不是当前用户的回收站目录，未处理）：S-1-5-21-other", output
        )
        self.assertFalse((own / "$RAAA.txt").exists())
        self.assertTrue((other / "$RBBB.txt").is_file(), "别的用户的目录不归这里处理")

    def test_回收站零字节孤儿与空目录不算空的(self):
        bin_root = self.root / "bin"
        sid = bin_root / self.current_sid()
        self.write(sid / "zero.bin", b"")
        (sid / "$RBBB.txt").mkdir()
        output = self.purge_bin(bin_root)
        # 只看体积会把它当成空的：0 字节的孤儿和被删空的目录体积都是 0，条目却还在。
        self.assertNotIn("是空的", output)
        for name in ("zero.bin", "$RBBB.txt"):
            self.assertTrue((sid / name).exists(), f"{name} 不该被动")
            self.assertIn(f"保留：{name}", output)

    def test_回收站当前用户目录是链接时不跟进(self):
        # 只给条目查链接不够：当前用户的目录本身被换成指向别处的联接时，列目录和删除都会
        # 跟进过去（实测删掉了别处的文件）。
        external = self.root / "external"
        self.write(external / "$RDATA.bin", b"x" * (2 * self.MEGABYTE))
        self.write(external / "normal_big.bin", b"y" * (2 * self.MEGABYTE))
        bin_root = self.root / "bin"
        self.make_junction(bin_root / self.current_sid(), external)
        output = self.purge_bin(bin_root, code=1)
        self.assertIn("跳过（当前用户的回收站目录是链接，未处理）", output)
        self.assertNotIn("已删除", output)
        self.assertNotIn("是空的", output)
        self.assertIn("失败 1 项", output)
        self.assertTrue((external / "$RDATA.bin").is_file(), "经联接删掉了别处的文件")
        self.assertTrue((external / "normal_big.bin").is_file())

    def test_回收站当前用户目录是链接时不调用系统接口(self):
        # 系统接口同样会经联接去删。用替身函数顶替 Clear-RecycleBin 并留下标记，确认它没被调用。
        # 回收站目录放在映射盘上，脚本按真实规则拼出路径，落点仍是沙箱。
        letter = self.map_temp_drive()
        external = self.root / "external"
        self.write(external / "normal_big.bin", b"y" * (2 * self.MEGABYTE))
        self.make_junction(
            Path(letter + ":\\") / "$Recycle.Bin" / self.current_sid(), external
        )
        marker = self.root / "system-api-called.txt"
        script = str(SCRIPTS / "recycle-bin.ps1").replace("'", "''")
        lines = [
            "function Clear-RecycleBin {",
            "    [CmdletBinding()] param([string]$DriveLetter, [switch]$Force)",
            "    Set-Content -LiteralPath '"
            + str(marker).replace("'", "''")
            + "' -Value 'called'",
            "}",
            "& {",
            f". '{script}' -Drive {letter} -Purge -MinOrphanBytes {self.MEGABYTE}",
            "}",
            "exit $LASTEXITCODE",
        ]
        output = self.run_powershell(
            self.write_powershell(self.root / "wrapper.ps1", lines), code=1
        )
        self.assertIn("跳过（当前用户的回收站目录是链接，未处理）", output)
        self.assertFalse(marker.exists(), "当前用户的目录是链接时调用了系统接口")
        self.assertTrue((external / "normal_big.bin").is_file())

    def test_回收站目录本身是链接时不处理(self):
        real_bin = self.root / "real-bin"
        self.write(
            real_bin / self.current_sid() / "$RDATA.bin", b"x" * (2 * self.MEGABYTE)
        )
        self.make_junction(self.root / "bin-link", real_bin)
        output = self.purge_bin(self.root / "bin-link", code=1)
        self.assertIn("回收站目录本身或其上级是链接，未跟进、未处理", output)
        self.assertNotIn("已删除", output)
        self.assertTrue((real_bin / self.current_sid() / "$RDATA.bin").is_file())
        # 只列出时同样不跟进。
        output = self.run_tool(
            "recycle-bin.ps1",
            "-Drive",
            "C",
            "-BinRoot",
            self.root / "bin-link",
            code=1,
        )
        self.assertIn("回收站目录本身或其上级是链接", output)

    def test_回收站当前用户目录是悬空联接时不算空的(self):
        bin_root = self.root / "bin"
        bin_root.mkdir()
        # 悬空的联接也是链接：不跟进，更不能因为列不出条目就报成「是空的」。
        self.make_junction(bin_root / self.current_sid(), self.root / "nowhere")
        output = self.purge_bin(bin_root, code=1)
        self.assertNotIn("是空的", output)
        self.assertIn("跳过（当前用户的回收站目录是链接，未处理）", output)
        self.assertIn("失败 1 项", output)

    def test_回收站里本身是链接的孤儿目录不按目标的体积删除(self):
        external = self.root / "external"
        self.write(external / "big.bin", b"x" * (2 * self.MEGABYTE))
        sid = self.root / "bin" / self.current_sid()
        self.make_junction(sid / "$RLINK", external)
        output = self.purge_bin(self.root / "bin")
        self.assertIn("保留（链接）：$RLINK", output)
        self.assertNotIn("已删除", output)
        self.assertTrue(os.path.lexists(sid / "$RLINK"))
        self.assertTrue((external / "big.bin").is_file())

    def test_回收站有条目删不掉时记失败并返回非零(self):
        sid = self.root / "bin" / self.current_sid()
        self.write(sid / "$IAAA.txt", b"record-without-data")
        locked = self.write(sid / "$RBBB.txt", b"x" * (2 * self.MEGABYTE))
        self.lock_exclusively(locked)
        output = self.purge_bin(self.root / "bin", code=1)
        # 删不掉的记失败，其余条目照常处理；退出码非 0，调用方不会当成已经清完。
        self.assertIn("已删除（悬空登记记录）：$IAAA.txt", output)
        self.assertIn("删除失败（孤儿数据文件）：$RBBB.txt", output)
        self.assertIn("失败 1 项", output)
        self.assertFalse((sid / "$IAAA.txt").exists())
        self.assertTrue(locked.is_file())

    def test_回收站删除带特殊字符的孤儿目录时不伤同级目录(self):
        sid = self.root / "bin" / self.current_sid()
        # 路径被 & 劈开后，rd 删掉的是同级的 $R。
        self.write(sid / "$R" / "keep.txt", b"keep")
        self.write(sid / "$R&Y" / "data.bin", b"x" * (2 * self.MEGABYTE))
        self.write(sid / "$IAAA.txt", b"record")
        self.write(sid / "$RAAA.txt", b"pair")
        output = self.purge_bin(self.root / "bin")
        self.assertIn("已删除（孤儿数据目录）：$R&Y", output)
        self.assertFalse((sid / "$R&Y").exists())
        self.assertEqual(b"keep", (sid / "$R" / "keep.txt").read_bytes())
        self.assertTrue((sid / "$RAAA.txt").is_file())
        self.assertTrue((sid / "$IAAA.txt").is_file())

    def test_回收站带百分号的孤儿目录不删除并返回非零(self):
        sid = self.root / "bin" / self.current_sid()
        self.write(sid / "$R100%evil" / "data.bin", b"x" * (2 * self.MEGABYTE))
        output = self.purge_bin(self.root / "bin", code=1)
        self.assertIn("删除失败（孤儿数据目录）：$R100%evil", output)
        self.assertTrue((sid / "$R100%evil" / "data.bin").is_file())

    def test_回收站盘符无效时返回非零(self):
        # 只是跳过的话，调用方会以为这个盘的回收站已经处理过。
        output = self.run_tool("recycle-bin.ps1", "-Drive", "1", code=1)
        self.assertIn("无效盘符：1", output)


if __name__ == "__main__":
    unittest.main(verbosity=2)
