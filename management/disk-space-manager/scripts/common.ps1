# 共享函数库：由本 Skill 的各脚本通过 `. (Join-Path $PSScriptRoot 'common.ps1')` 加载，不单独运行。
#
# 编码约束：Windows PowerShell 5.1 把不带 BOM 的脚本按系统 ANSI 代码页解析，中文一旦被误读，
# 可能吞掉引号或括号，导致整段语法错误（实测过）。所以本目录下所有 .ps1 必须保存为
# 「带 BOM 的 UTF-8」；tests/test_disk_space_manager.py 会逐个检查这一点。
#
# 输出编码：把控制台输出切到 UTF-8，采集输出的代理才能读到正确的中文。在 GBK 代码页的
# 传统控制台里需要先执行 chcp 65001，否则中文会显示成乱码（不影响脚本逻辑）。

Set-StrictMode -Version 2.0

function Set-Utf8Output {
    # 失败时保持原编码并给出警告，而不是让整个脚本中断。
    try {
        [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
    } catch {
        Write-Warning "无法把控制台输出切换为 UTF-8：$($_.Exception.Message)"
    }
}

function Enable-DotNetLongPath {
    # .NET Framework 默认按旧规则拒绝超过 MAX_PATH 的路径，而机械盘上的深目录经常超过这个长度。
    # PowerShell 7（.NET Core）没有这两个开关，SetSwitch 不会抛错，所以不必区分版本。
    try {
        [AppContext]::SetSwitch('Switch.System.IO.UseLegacyPathHandling', $false)
        [AppContext]::SetSwitch('Switch.System.IO.BlockLongPaths', $false)
    } catch {
        Write-Warning "未能启用 .NET 长路径支持，超长路径的文件会被跳过：$($_.Exception.Message)"
    }
}

function ConvertTo-NormalPath([string]$Path) {
    # 统一成「反斜杠、无末尾分隔符」的 Windows 形态，盘根例外。
    # 盘根必须保留反斜杠：裸盘符在 Windows 上表示「该盘的当前目录」，
    # 直接交给 .NET 会把扫描范围悄悄缩小到当前目录，而且不报错
    # （实测把 'D:\' 规范成 'D:' 后，整盘扫描扫成了当前仓库，读到的全是相对路径）。
    if ([string]::IsNullOrEmpty($Path)) { return $Path }
    $normalized = $Path.Replace('/', '\')
    if ($normalized -match '^[A-Za-z]:$') { return $normalized + '\' }
    if ($normalized -match '^[A-Za-z]:\\$') { return $normalized }
    return $normalized.TrimEnd('\')
}

function ConvertTo-PrefixPath([string]$Path) {
    # 「前缀形态」：以分隔符结尾，用于「位于其内」的比对。盘根已经带分隔符，不能再加一个。
    $normalized = ConvertTo-NormalPath $Path
    if ($normalized.EndsWith('\')) { return $normalized }
    return $normalized + '\'
}

function Split-CommaList([string]$List) {
    # 按逗号拆开、去掉首尾空白。用于目录名、盘符这类不含逗号的短值。
    if ([string]::IsNullOrEmpty($List)) { return @() }
    return @($List -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
}

function Split-PathList([string]$List) {
    # powershell.exe -File 把每个参数原样作为一个字符串传入，数组没法直接传，
    # 所以多个路径放在一个参数里、用逗号分隔，在这里拆开。
    # 目录名里也可以有逗号。不能见逗号就拆：「myapp,old」会被拆成 myapp 与 old，
    # 前半截指向另一个真实目录，删的是它（实测）。清单里的每一项都必须是完整路径
    # （盘符或共享开头），所以只在「逗号后面是另一条完整路径的开头」处拆开，其余逗号留在路径里；
    # 只传一条带逗号的路径时，后面那截不是路径的开头，自然接回原处。
    # 「完整路径的开头」也包括单独成段的裸盘符（'C:\,D:' 里的 D:）：冒号不能出现在目录名里，
    # 所以它只可能是另一条路径。不拆的话它会被并进前一条，清单看起来是「不存在」，后一个盘就被漏扫。
    if ([string]::IsNullOrEmpty($List)) { return @() }
    $items = New-Object System.Collections.Generic.List[string]
    foreach ($fragment in ($List -split ',')) {
        $startsPath = $fragment -match '^\s*(?:[A-Za-z]:[\\/]|\\\\|[A-Za-z]:\s*$)'
        if ($items.Count -gt 0 -and -not $startsPath) { $items[$items.Count - 1] = $items[$items.Count - 1] + ',' + $fragment }
        else { $items.Add($fragment.Trim()) }
    }
    return @($items | Where-Object { $_ })
}

function Test-PathStartsWith([string]$Path, [string]$Prefix) {
    # 「Path 严格位于 Prefix 目录之内」的判断：前缀必须带上分隔符，
    # 否则 C:\a\b 会被误判成位于 C:\a\bc 之内。
    $normalized = ConvertTo-NormalPath $Path
    $prefixPath = ConvertTo-NormalPath $Prefix
    return $normalized -ine $prefixPath -and $normalized.StartsWith((ConvertTo-PrefixPath $prefixPath), [System.StringComparison]::OrdinalIgnoreCase)
}

function Test-PathWithin([string]$Path, [string]$Prefix) {
    # 「Path 等于 Prefix 或位于其内」。链接完全可以指向目标目录本身，
    # 只认「之内」会把这种最直接的反向链接漏掉。
    $prefixPath = ConvertTo-NormalPath $Prefix
    $pathValue = ConvertTo-NormalPath $Path
    return $pathValue -ieq $prefixPath -or (Test-PathStartsWith $pathValue $prefixPath)
}

function Test-RootPath([string]$FullPath) {
    # 盘根或共享根。输入必须是折算过的完整路径（Resolve-FullDiskPath 的结果）：
    # 末尾的反斜杠已经去掉，Z:\sub\.. 这类写法也已经折成盘根。
    # 删除与转移共用这一处判断，两边对「什么算根」才不会各说各话。
    return ($FullPath -match '^[A-Za-z]:\\$') -or ($FullPath -match '^\\\\[^\\]+\\[^\\]+$')
}

function Resolve-FullDiskPath([string]$Path) {
    $normalized = ConvertTo-NormalPath $Path
    if ($normalized -notmatch '^(?:[A-Za-z]:\\|\\\\[^\\.][^\\]*\\[^\\]+(?:\\|$))' -or $normalized -match '^\\\\[?.]\\') {
        throw "需要完整的盘符路径或共享路径：$Path"
    }
    return ConvertTo-NormalPath ([System.IO.Path]::GetFullPath($normalized))
}

function Test-PlainDiskPath([string]$Path) {
    # 目标本身和每级父目录都要检查，防止普通文件经由上级联接越出选定目录。
    for ($current = $Path; $current; $current = [System.IO.Path]::GetDirectoryName($current)) {
        if (([System.IO.File]::GetAttributes($current) -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { return $false }
    }
    return $true
}

function Resolve-LinkTarget([string]$LinkPath, [string]$Target) {
    # 相对目标（pnpm 写的 .pnpm\x\node_modules\x 之类）只有相对于「链接所在目录」才有意义。
    # 若按进程当前目录去解析，树内链接会被误判成树外链接，随后被报成「目标丢失」。
    if ([string]::IsNullOrEmpty($Target)) { return $Target }
    if ([System.IO.Path]::IsPathRooted($Target)) { return $Target }
    try {
        return [System.IO.Path]::GetFullPath((Join-Path (Split-Path $LinkPath -Parent) $Target))
    } catch {
        return $Target
    }
}

function ConvertFrom-NtPath([string]$Target) {
    # cmd mklink /J 写入的联接目标是 NT 路径形态：\??\C:\x 或 \??\UNC\主机\共享\x。
    # 不还原成普通路径，后面的前缀比对和 Test-Path 都会失败，这类联接就会被漏判
    # （PowerShell 的 New-Item -ItemType Junction 写的是普通路径，所以两种都得认）。
    if ([string]::IsNullOrEmpty($Target)) { return $Target }
    if (-not $Target.StartsWith('\??\')) { return $Target }
    $rest = $Target.Substring(4)
    if ($rest.StartsWith('UNC\')) { return '\\' + $rest.Substring(4) }
    return $rest
}

function Get-LinkTarget([string]$LinkPath) {
    # PowerShell 5.1 通过 ScriptProperty 暴露重解析点目标，.NET Framework 没有等价 API。
    try {
        $raw = ((Get-Item -LiteralPath $LinkPath -Force -ErrorAction Stop).Target) -join ';'
        return ConvertFrom-NtPath $raw
    } catch {
        return ''
    }
}

function Format-Gb([long]$Bytes) { return ('{0:N2}' -f ($Bytes / 1GB)) }

function Format-Size([long]$Bytes) {
    # 单项体积自适应单位：小于 1 GB 的东西按 GB 保留两位小数会全部显示成 0.00。
    if ($Bytes -ge 1GB) { return ('{0:N2} GB' -f ($Bytes / 1GB)) }
    if ($Bytes -ge 1MB) { return ('{0:N1} MB' -f ($Bytes / 1MB)) }
    return ('{0:N0} KB' -f [math]::Max(1, [math]::Ceiling($Bytes / 1KB)))
}

if (-not ('DiskSpaceManager.Native' -as [type])) {
    # 目录遍历与哈希放在 C# 里：PowerShell 循环处理百万级文件要几分钟，C# 只要几秒。
    # Add-Type 在 Windows PowerShell 5.1 下用的是 C# 5 编译器，不能用 C# 6 语法。
    Add-Type -ErrorAction Stop -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace DiskSpaceManager {
    public class TreeStats {
        public long Bytes;
        public long Files;
        public long Dirs;
        // 读不到的目录/文件数量。永远不让它静默：调用方要把它打印出来。
        public long Errors;
        public DateTime Newest = DateTime.MinValue;
        public DateTime Oldest = DateTime.MaxValue;
        // 遍历时发现的仓库元数据目录（HEAD、objects、refs 齐全的目录）。
        public List<string> GitDirectories = new List<string>();
    }

    public class FileStamp {
        // 文件的路径、长度与最后写入时间。转移脚本删源前用它核对源树在复制期间没有变化。
        public string Path;
        public long Length;
        public long WriteTicks;
    }

    public static class Native {
        // 加上 \\?\ 前缀后 .NET 不再规范化斜杠，所以先把斜杠统一成反斜杠。
        static string LongPath(string p) {
            p = p.Replace('/', '\\');
            if (p.StartsWith(@"\\?\")) return p;
            if (p.StartsWith(@"\\")) return @"\\?\UNC\" + p.Substring(2);
            return @"\\?\" + p;
        }

        // 把 \\?\ 形态还原成普通路径，输出给调用方时才不会带着前缀。
        static string PlainPath(string e) {
            return e.StartsWith(@"\\?\UNC\") ? @"\\" + e.Substring(8) : e.Substring(4);
        }

        // 枚举失败时返回 null，由调用方计入 Errors；这是「目录读不了」与「目录是空的」的唯一区别。
        static List<string> ListEntries(string dir) {
            List<string> entries = new List<string>();
            try {
                foreach (var e in Directory.EnumerateFileSystemEntries(LongPath(dir))) entries.Add(e);
            } catch {
                return null;
            }
            return entries;
        }

        // 同时有 HEAD、objects、refs 的目录就是仓库的元数据目录：.git 是这样，裸仓库也是这样，
        // 而裸仓库的名字可以任意（未必以 .git 结尾），只能按内容认；HEAD 损坏、git 已经认不出的
        // 仓库还是这样。条目本身是不是链接不影响判断。
        static bool HasGitEntries(List<string> entries) {
            bool hasHead = false, hasObjects = false, hasRefs = false;
            foreach (string e in entries) {
                string leaf = Path.GetFileName(e);
                if (string.Equals(leaf, "HEAD", StringComparison.OrdinalIgnoreCase)) hasHead = true;
                if (string.Equals(leaf, "objects", StringComparison.OrdinalIgnoreCase)) hasObjects = true;
                if (string.Equals(leaf, "refs", StringComparison.OrdinalIgnoreCase)) hasRefs = true;
            }
            return hasHead && hasObjects && hasRefs;
        }

        // 目标自己是不是仓库元数据目录。读不出来（null）按「不是」处理，由调用方另行报告。
        public static bool IsGitDirectory(string dir) {
            List<string> entries = ListEntries(dir);
            return entries != null && HasGitEntries(entries);
        }

        // 深度优先遍历。遇到重解析点（目录联接、符号链接）只上报、不进入：
        // 既防止成环，也避免把链接目标的体积重复计入，更是删除时不误伤别处数据的前提。
        // visit 的参数：路径、长度（链接与目录为 0）、是否为链接、是否为目录。
        // 目录也要上报：树里的 .git 多数是目录，不上报目录就查不出仓库。
        static void Walk(string root, TreeStats acc, Action<string, long, bool, bool> visit) {
            Stack<string> stack = new Stack<string>();
            stack.Push(root);
            while (stack.Count > 0) {
                string d = stack.Pop();
                List<string> entries = ListEntries(d);
                if (entries == null) { acc.Errors++; continue; }
                foreach (string e in entries) {
                    try {
                        FileAttributes a = File.GetAttributes(e);
                        if ((a & FileAttributes.ReparsePoint) != 0) {
                            if (visit != null) visit(PlainPath(e), 0, true, false);
                            continue;
                        }
                        if ((a & FileAttributes.Directory) != 0) {
                            acc.Dirs++;
                            if (visit != null) visit(PlainPath(e), 0, false, true);
                            stack.Push(PlainPath(e));
                        } else {
                            FileInfo fi = new FileInfo(e);
                            acc.Bytes += fi.Length;
                            acc.Files++;
                            DateTime t = fi.LastWriteTime;
                            if (t > acc.Newest) acc.Newest = t;
                            if (t < acc.Oldest) acc.Oldest = t;
                            if (visit != null) visit(PlainPath(e), fi.Length, false, false);
                        }
                    } catch {
                        acc.Errors++;
                    }
                }
                if (HasGitEntries(entries)) acc.GitDirectories.Add(d);
            }
        }

        public static TreeStats Stats(string root) {
            TreeStats acc = new TreeStats();
            Walk(root, acc, null);
            return acc;
        }

        public static List<KeyValuePair<string, long>> Files(string root, out long errors) {
            TreeStats acc = new TreeStats();
            List<KeyValuePair<string, long>> files = new List<KeyValuePair<string, long>>();
            Walk(root, acc, delegate(string p, long len, bool isLink, bool isDir) { if (!isLink && !isDir) files.Add(new KeyValuePair<string, long>(p, len)); });
            errors = acc.Errors;
            return files;
        }

        public static List<string> Links(string root, out long errors) {
            TreeStats acc = new TreeStats();
            List<string> links = new List<string>();
            Walk(root, acc, delegate(string p, long len, bool isLink, bool isDir) { if (isLink) links.Add(p); });
            errors = acc.Errors;
            return links;
        }

        public static List<FileStamp> Stamps(string root, out long errors) {
            TreeStats acc = new TreeStats();
            List<FileStamp> stamps = new List<FileStamp>();
            Walk(root, acc, delegate(string p, long len, bool isLink, bool isDir) {
                if (isLink || isDir) return;
                try {
                    FileStamp stamp = new FileStamp();
                    stamp.Path = p;
                    stamp.Length = len;
                    stamp.WriteTicks = File.GetLastWriteTimeUtc(LongPath(p)).Ticks;
                    stamps.Add(stamp);
                } catch {
                    acc.Errors++;
                }
            });
            errors = acc.Errors;
            return stamps;
        }

        public static List<string> DotGitEntries(string root, out long errors) {
            // 树里的仓库标记，每一处都意味着这里有一个仓库、子仓库或工作树：
            //   1. 名为 .git 的条目——目录，工作树、子模块里那个指向元数据的文件，以及链接。
            //      链接也算：经联接把 .git 放在别处的仓库，删掉的是它的工作副本（含没提交的改动）；
            //   2. 本身就是仓库元数据目录的目录（HEAD、objects、refs 齐全），目标自己也可以是其中之一。
            // 遍历不进入链接，但「不进入」不等于「不算」。
            TreeStats acc = new TreeStats();
            List<string> found = new List<string>();
            Walk(root, acc, delegate(string p, long len, bool isLink, bool isDir) {
                if (string.Equals(Path.GetFileName(p), ".git", StringComparison.OrdinalIgnoreCase)) found.Add(p);
            });
            foreach (string gitDirectory in acc.GitDirectories) {
                // 名字叫 .git 的目录已经按名字记过一次，不再重复计。
                if (!found.Contains(gitDirectory)) found.Add(gitDirectory);
            }
            errors = acc.Errors;
            return found;
        }

        public static string Sha256(string path) {
            // FileShare 带 ReadWrite：正在被别的程序读写的文件（如播放中的视频）也能参与校验。
            using (SHA256 sha = SHA256.Create())
            using (FileStream fs = new FileStream(LongPath(path), FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete, 1 << 20, FileOptions.SequentialScan)) {
                byte[] hash = sha.ComputeHash(fs);
                StringBuilder sb = new StringBuilder(64);
                foreach (byte b in hash) sb.Append(b.ToString("x2"));
                return sb.ToString();
            }
        }

        [StructLayout(LayoutKind.Sequential)]
        struct FileInformation {
            public uint Attributes;
            public System.Runtime.InteropServices.ComTypes.FILETIME CreationTime;
            public System.Runtime.InteropServices.ComTypes.FILETIME LastAccessTime;
            public System.Runtime.InteropServices.ComTypes.FILETIME LastWriteTime;
            public uint VolumeSerialNumber;
            public uint FileSizeHigh;
            public uint FileSizeLow;
            public uint NumberOfLinks;
            public uint FileIndexHigh;
            public uint FileIndexLow;
        }

        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool GetFileInformationByHandle(SafeFileHandle handle, out FileInformation information);

        // 文件的身份：卷序列号加文件索引。同一个文件经不同写法访问（盘符映射、短文件名）时
        // 路径字符串不同，身份相同；按路径比对认不出来。映射的网络驱动器上是否一致没有验证过。
        // 只对普通文件调用。
        public static string FileId(string path) {
            using (FileStream fs = new FileStream(LongPath(path), FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete)) {
                FileInformation information;
                if (!GetFileInformationByHandle(fs.SafeFileHandle, out information)) {
                    throw new IOException("GetFileInformationByHandle 失败，Win32 错误码 " + Marshal.GetLastWin32Error());
                }
                return information.VolumeSerialNumber.ToString("x8") + ":" + information.FileIndexHigh.ToString("x8") + ":" + information.FileIndexLow.ToString("x8");
            }
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr securityAttributes, uint creationDisposition, uint flags, IntPtr templateFile);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern uint GetFinalPathNameByHandleW(SafeFileHandle handle, StringBuilder path, uint length, uint flags);

        // 目录的实际位置：盘符映射、目录联接、短文件名都还原之后的真实完整路径。两条写法不同的
        // 路径指向同一个目录时，这个结果相同（本机实测）。打开目录句柄必须带 FILE_FLAG_BACKUP_SEMANTICS
        // （0x02000000）；不申请任何访问权限（0），只取最终路径。共享方式 7 = 读 | 写 | 删除，3 = OPEN_EXISTING。
        public static string DirectoryFinalPath(string dir) {
            using (SafeFileHandle handle = CreateFileW(LongPath(dir), 0, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero)) {
                if (handle.IsInvalid) throw new IOException("打开目录句柄失败，Win32 错误码 " + Marshal.GetLastWin32Error());
                // 成功时的返回值是字符串长度，不含结尾的空字符；缓冲区放不下时返回需要的长度（含空字符），
                // 照着它重新分配一次再取。目录很深时最终路径会超过 1024 个字符。
                StringBuilder buffer = new StringBuilder(1024);
                uint needed = GetFinalPathNameByHandleW(handle, buffer, 1024, 0);
                if (needed >= 1024) {
                    buffer = new StringBuilder((int)needed);
                    needed = GetFinalPathNameByHandleW(handle, buffer, needed, 0);
                }
                if (needed == 0 || needed >= buffer.Capacity) throw new IOException("取目录的实际位置失败，Win32 错误码 " + Marshal.GetLastWin32Error() + "，需要 " + needed + " 个字符");
                // 返回的是 \\?\C:\... 或 \\?\UNC\服务器\共享\...，去掉前缀再交给调用方。
                string final = buffer.ToString();
                if (final.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase)) return @"\\" + final.Substring(8);
                return final.Substring(4);
            }
        }
    }
}
'@
}

function Get-TreeStats([string]$Path) {
    return [DiskSpaceManager.Native]::Stats((ConvertTo-NormalPath $Path))
}

function Get-TreeFiles([string]$Path, [ref]$Errors) {
    $count = 0L
    $files = [DiskSpaceManager.Native]::Files((ConvertTo-NormalPath $Path), [ref]$count)
    $Errors.Value = $count
    # 一元逗号：把列表作为单个对象返回。否则 PowerShell 会把它展开成逐个元素，
    # 列表为空时调用方拿到的是空值，取 .Count 直接报错（严格模式下）。
    return ,$files
}

function Get-TreeLinks([string]$Path, [ref]$Errors) {
    $count = 0L
    $links = [DiskSpaceManager.Native]::Links((ConvertTo-NormalPath $Path), [ref]$count)
    $Errors.Value = $count
    # 一元逗号：把列表作为单个对象返回。否则 PowerShell 会把它展开成逐个元素，
    # 列表为空时调用方拿到的是空值，取 .Count 直接报错（严格模式下）。
    return ,$links
}

function Get-Sha256([string]$Path) {
    return [DiskSpaceManager.Native]::Sha256($Path)
}

function Get-TreeLinksClassified([string]$Path) {
    # 返回树内全部重解析点，并把目标分成「树内」「树外」两类。删除前用它看清链接指向哪里：
    # 树外的目标才是删除时需要保护的东西。
    $errors = 0L
    $result = New-Object System.Collections.Generic.List[object]
    $root = ConvertTo-NormalPath $Path
    foreach ($link in (Get-TreeLinks $root ([ref]$errors))) {
        $raw = Get-LinkTarget $link
        $resolved = Resolve-LinkTarget $link $raw
        $isInside = -not [string]::IsNullOrEmpty($resolved) -and (Test-PathWithin $resolved $root)
        $result.Add([pscustomobject]@{
            Link = $link
            Target = $resolved
            IsInside = $isInside
            Exists = (-not [string]::IsNullOrEmpty($resolved)) -and (Test-Path -LiteralPath $resolved)
        })
    }
    return [pscustomobject]@{ Root = $root; Links = $result; Errors = $errors }
}

function Get-RelativePathBelow([string]$Path, [string]$Root) {
    # 「Root 之下的相对路径」。盘根已经带分隔符，不能再按「长度 + 1」去截，
    # 否则 Z:\alpha.txt 会被截成 lpha.txt。
    $prefix = ConvertTo-PrefixPath $Root
    if (-not $Path.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "路径不在指定目录之内：$Path（根：$Root）"
    }
    return $Path.Substring($prefix.Length)
}

function Remove-TreeWithRd([string]$Path) {
    # 用 cmd 的 rd /s /q 递归删除一棵树：它只摘掉链接本身、不跟进（见 pitfalls.md「删除含链接的树」）。
    # 路径不能直接作为参数交给 cmd.exe：PowerShell 只在参数含空白时加引号，目录名里的
    # & ; = , 会被 cmd 当成命令连接符或参数分隔符，轻则删错目录，重则执行任意命令
    # （实测目录名 foo;bar 让 rd 删掉了同级的 foo）。这里自己拼命令行并强制加引号。
    # 引号之内 cmd 仍会展开 %变量%，所以带 % 的路径直接拒绝，不删。
    # 路径先规范化再判断：Z:\sub\.. 这样的路径写法上不是盘根，实际就是整个盘（实测会清空整盘）。
    $full = Resolve-FullDiskPath $Path
    if (Test-RootPath $full) { throw "拒绝删除盘根或共享根目录：$full" }
    if (-not (Test-Path -LiteralPath $full -PathType Container)) { throw "不是存在的目录：$full" }
    if ($full -match '[%"\r\n]') { throw "路径带 % 或双引号，不能安全地交给 rd：$full" }
    $startInfo = New-Object System.Diagnostics.ProcessStartInfo
    $startInfo.FileName = $(if ($env:ComSpec) { $env:ComSpec } else { 'cmd.exe' })
    $startInfo.Arguments = '/d /v:off /c rd /s /q "' + $full + '"'
    $startInfo.UseShellExecute = $false
    $startInfo.CreateNoWindow = $true
    $process = [System.Diagnostics.Process]::Start($startInfo)
    $process.WaitForExit()
    return $process.ExitCode
}

function Get-TreeGitMarks([string]$Path, [ref]$Errors) {
    # 树里的仓库标记：名为 .git 的条目（目录、文件或链接），以及 HEAD、objects、refs 齐全的目录。
    $count = 0L
    $marks = [DiskSpaceManager.Native]::DotGitEntries((ConvertTo-NormalPath $Path), [ref]$count)
    $Errors.Value = $count
    return ,$marks
}

function Test-GitDirectory([string]$Path) {
    # 目录自己是不是仓库元数据目录（HEAD、objects、refs 齐全）。读不出来按「不是」处理。
    return [DiskSpaceManager.Native]::IsGitDirectory((ConvertTo-NormalPath $Path))
}

function Get-FileId([string]$Path) {
    # 普通文件的身份（卷序列号加文件索引）。同一个文件的不同路径写法，身份相同。
    return [DiskSpaceManager.Native]::FileId((ConvertTo-NormalPath $Path))
}

function Get-PhysicalPath([string]$Path) {
    # 目录的实际位置：盘符映射、目录联接、短文件名都还原之后的真实完整路径。目录读不到时抛异常。
    return [DiskSpaceManager.Native]::DirectoryFinalPath((ConvertTo-NormalPath $Path))
}

function Get-TreeFileStamps([string]$Path, [ref]$Errors) {
    $count = 0L
    $stamps = [DiskSpaceManager.Native]::Stamps((ConvertTo-NormalPath $Path), [ref]$count)
    $Errors.Value = $count
    return ,$stamps
}

function Test-SameTree($Before, $After) {
    # 两份文件快照是否完全一致：路径集合、长度、最后写入时间都相同才算。
    $seen = @{}
    foreach ($stamp in $Before) { $seen[$stamp.Path] = "$($stamp.Length):$($stamp.WriteTicks)" }
    foreach ($stamp in $After) {
        if (-not $seen.ContainsKey($stamp.Path)) { return $false }
        if ($seen[$stamp.Path] -ne "$($stamp.Length):$($stamp.WriteTicks)") { return $false }
    }
    return $seen.Count -eq $After.Count
}

function Write-StatsLine([string]$Name, $Stats, [string]$Suffix = '') {
    # 子项汇总行：体积、文件数、最新/最旧写入时间；读不出某些条目时在行尾标出。
    $newest = '-'
    if ($Stats.Newest -ne [DateTime]::MinValue) { $newest = $Stats.Newest.ToString('yyyy-MM-dd') }
    $oldest = '-'
    if ($Stats.Oldest -ne [DateTime]::MaxValue) { $oldest = $Stats.Oldest.ToString('yyyy-MM-dd') }
    $errorNote = ''
    if ($Stats.Errors -gt 0) { $errorNote = "  [读不到 $($Stats.Errors) 项]" }
    return ('{0,12}  {1,9} 个文件  {2}  最新 {3}  最旧 {4}{5}{6}' -f (Format-Size $Stats.Bytes), $Stats.Files, $Name, $newest, $oldest, $Suffix, $errorNote)
}
