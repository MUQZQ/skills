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

function Split-PathList([string]$List) {
    # powershell.exe -File 把每个参数原样作为一个字符串传入，数组没法直接传，
    # 所以多个路径放在一个参数里、用逗号分隔，在这里拆开。
    if ([string]::IsNullOrEmpty($List)) { return @() }
    return @($List -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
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
using System.Security.Cryptography;
using System.Text;

namespace DiskSpaceManager {
    public class TreeStats {
        public long Bytes;
        public long Files;
        public long Dirs;
        // 读不到的目录/文件数量。永远不让它静默：调用方要把它打印出来。
        public long Errors;
        public DateTime Newest = DateTime.MinValue;
        public DateTime Oldest = DateTime.MaxValue;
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

        // 深度优先遍历。遇到重解析点（目录联接、符号链接）只上报、不进入：
        // 既防止成环，也避免把链接目标的体积重复计入，更是删除时不误伤别处数据的前提。
        // visit 的参数：路径、长度（链接为 0）、是否为链接。
        static void Walk(string root, TreeStats acc, Action<string, long, bool> visit) {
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
                            if (visit != null) visit(PlainPath(e), 0, true);
                            continue;
                        }
                        if ((a & FileAttributes.Directory) != 0) {
                            acc.Dirs++;
                            stack.Push(PlainPath(e));
                        } else {
                            FileInfo fi = new FileInfo(e);
                            acc.Bytes += fi.Length;
                            acc.Files++;
                            DateTime t = fi.LastWriteTime;
                            if (t > acc.Newest) acc.Newest = t;
                            if (t < acc.Oldest) acc.Oldest = t;
                            if (visit != null) visit(PlainPath(e), fi.Length, false);
                        }
                    } catch {
                        acc.Errors++;
                    }
                }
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
            Walk(root, acc, delegate(string p, long len, bool isLink) { if (!isLink) files.Add(new KeyValuePair<string, long>(p, len)); });
            errors = acc.Errors;
            return files;
        }

        public static List<string> Links(string root, out long errors) {
            TreeStats acc = new TreeStats();
            List<string> links = new List<string>();
            Walk(root, acc, delegate(string p, long len, bool isLink) { if (isLink) links.Add(p); });
            errors = acc.Errors;
            return links;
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
