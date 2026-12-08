# 只读盘点与核查。不修改任何文件，可以随时运行；破坏性操作在 prune.ps1 / recycle-bin.ps1 /
# dedup.ps1 / transfer.ps1 里，且都默认只演练。
#
# 用法（用 powershell -File 调用；多个值放在同一个参数里、以逗号分隔）：
#   inventory.ps1 -Drives                                      各盘容量、介质类型与可用空间
#   inventory.ps1 -Paths 'C:\','D:\' [-MinMb 100] [-Top 40]    逐个路径列出直接子项的体积与写入时间
#   inventory.ps1 -LinkRoot <目录> [-Sample 6]                 目录树内全部链接及其去向（树内 / 树外）
#   inventory.ps1 -SearchRoot <目录> -TargetPrefix <目录>      反向链接：哪些链接指向了目标目录
#   inventory.ps1 -BinDrive C                                  回收站内容（原路径、大小、删除时间）
#   inventory.ps1 -Repo <目录> [-RepoTree]                     仓库核查：跟踪文件、未推送分支、未提交改动、贮藏
#   inventory.ps1 -ProcessPrefixes <前缀>[,...]                程序文件或已加载模块位于这些前缀下的进程
#   inventory.ps1 -System                                      逐目录扫描看不到的占用：页面文件、休眠文件、
#                                                               提交限制、卷影副本存储（最后一项需要管理员权限）
[CmdletBinding(DefaultParameterSetName = 'Drives')]
param(
    [Parameter(ParameterSetName = 'Drives')][switch]$Drives,
    [Parameter(Mandatory = $true, ParameterSetName = 'Tree')][string]$Paths,
    [Parameter(ParameterSetName = 'Tree')][int]$MinMb = 100,
    [Parameter(ParameterSetName = 'Tree')][int]$Top = 40,
    [Parameter(Mandatory = $true, ParameterSetName = 'Links')][string]$LinkRoot,
    [Parameter(ParameterSetName = 'Links')][int]$Sample = 6,
    [Parameter(Mandatory = $true, ParameterSetName = 'Inbound')][string]$SearchRoot,
    [Parameter(Mandatory = $true, ParameterSetName = 'Inbound')][string]$TargetPrefix,
    [Parameter(Mandatory = $true, ParameterSetName = 'RecycleBin')][string]$BinDrive,
    [Parameter(Mandatory = $true, ParameterSetName = 'Repo')][string]$Repo,
    [Parameter(ParameterSetName = 'Repo')][switch]$RepoTree,
    [Parameter(Mandatory = $true, ParameterSetName = 'Processes')][string]$ProcessPrefixes,
    [Parameter(ParameterSetName = 'System')][switch]$System
)

. (Join-Path $PSScriptRoot 'common.ps1')
Set-Utf8Output
Enable-DotNetLongPath

function Show-Drives {
    # 介质类型来自物理磁盘，经分区表映射到盘符；读不到时明确写「未知」，不猜测。
    $mediaByDisk = @{}
    $diskByLetter = @{}
    try {
        foreach ($disk in (Get-PhysicalDisk -ErrorAction Stop)) { $mediaByDisk[[int]$disk.DeviceId] = [string]$disk.MediaType }
        foreach ($partition in (Get-Partition -ErrorAction Stop)) {
            if ($partition.DriveLetter -and $partition.DriveLetter -ne [char]0) {
                $diskByLetter[[string]$partition.DriveLetter] = [int]$partition.DiskNumber
            }
        }
    } catch {
        Write-Warning "读取磁盘介质类型失败，介质一列将显示为未知：$($_.Exception.Message)"
    }
    $rows = foreach ($drive in ([System.IO.DriveInfo]::GetDrives() | Where-Object { $_.IsReady } | Sort-Object Name)) {
        $letter = $drive.Name.Substring(0, 1)
        $media = '未知'
        if ($diskByLetter.ContainsKey($letter)) {
            $diskNumber = $diskByLetter[$letter]
            if ($mediaByDisk.ContainsKey($diskNumber)) { $media = $mediaByDisk[$diskNumber] }
        }
        $used = $drive.TotalSize - $drive.AvailableFreeSpace
        [pscustomobject]@{
            盘符 = $drive.Name.TrimEnd('\')
            标签 = $drive.VolumeLabel
            文件系统 = $drive.DriveFormat
            类型 = [string]$drive.DriveType
            介质 = $media
            '容量(GB)' = [math]::Round($drive.TotalSize / 1GB, 1)
            '已用(GB)' = [math]::Round($used / 1GB, 1)
            '可用(GB)' = [math]::Round($drive.AvailableFreeSpace / 1GB, 1)
            '可用占比(%)' = [math]::Round($drive.AvailableFreeSpace / $drive.TotalSize * 100, 1)
        }
    }
    $rows | Format-Table -AutoSize | Out-String -Width 200
}

function Get-VolumeUsedBytes([string]$DriveRoot) {
    # 盘上已用字节；读不到时返回 -1，由调用方决定跳过。
    try {
        $volume = New-Object System.IO.DriveInfo($DriveRoot)
        if ($volume.IsReady) { return [long]($volume.TotalSize - $volume.TotalFreeSpace) }
    } catch {
        Write-Warning "读取卷使用情况失败：$($_.Exception.Message)"
    }
    return -1L
}

function Write-VolumeGapLine([string]$DriveRoot, [long]$ListedBytes, [long]$UsedBefore) {
    # 盘上「已用」与「根目录各项合计」的差额，就是逐目录统计看不到的占用。扫完整盘却找不到
    # 空间去了哪里时，先看这一行，再去查页面文件、系统还原和读不到的目录。
    $used = Get-VolumeUsedBytes $DriveRoot
    if ($used -lt 0) { return }
    ''
    '盘上已用 {0}；根目录各项合计 {1}；差额 {2}（页面文件、系统还原、文件系统元数据、读不到的目录；-System 可看其中一部分）' -f (Format-Size $used), (Format-Size $ListedBytes), (Format-Size ($used - $ListedBytes))
    if ($UsedBefore -ge 0 -and [math]::Abs($used - $UsedBefore) -ge 100MB) {
        # 两个数字不是同一时刻的：扫描期间别的程序往这个盘写了东西或删了东西，差额不能直接当结论。
        '  扫描期间盘上占用变化了 {0}（有别的程序在读写这个盘），差额不能直接当结论' -f (Format-Size ([math]::Abs($used - $UsedBefore)))
    }
    if ($used -lt $ListedBytes) {
        '  差额为负：逐目录统计比实际占用大，常见原因是硬链接或压缩（同一份数据在多个路径下各算了一次）'
    }
}

function Show-SystemUsage {
    # 页面文件、休眠文件是盘根下的隐藏系统文件，按目录扫盘时既不显眼也没有体积可加，而它们可以有几十 GB。
    $operatingSystem = $null
    try { $operatingSystem = Get-CimInstance Win32_OperatingSystem -ErrorAction Stop } catch { Write-Warning "读取内存与提交信息失败：$($_.Exception.Message)" }
    foreach ($drive in ([System.IO.DriveInfo]::GetDrives() | Where-Object { $_.IsReady -and $_.DriveType -eq 'Fixed' } | Sort-Object Name)) {
        '== {0}  已用 {1} GB' -f $drive.Name, (Format-Gb ($drive.TotalSize - $drive.TotalFreeSpace))
        foreach ($name in 'pagefile.sys', 'swapfile.sys', 'hiberfil.sys') {
            # 只读文件属性、不打开文件：这些文件被系统独占，打开会失败。
            try {
                $info = New-Object System.IO.FileInfo((Join-Path $drive.Name $name))
                if ($info.Exists) { '   {0,-13} {1}' -f $name, (Format-Size $info.Length) }
            } catch {
                "   $name  读取失败：$($_.Exception.Message)"
            }
        }
    }
    try {
        $computer = Get-CimInstance Win32_ComputerSystem -ErrorAction Stop
        ''
        '页面文件自动管理：{0}' -f $(if ($computer.AutomaticManagedPagefile) { '是' } else { '否（大小由手动设置决定）' })
        foreach ($setting in @(Get-CimInstance Win32_PageFileSetting -ErrorAction SilentlyContinue)) {
            '  设置：{0}  初始 {1} MB  最大 {2} MB' -f $setting.Name, $setting.InitialSize, $setting.MaximumSize
        }
        foreach ($usage in @(Get-CimInstance Win32_PageFileUsage -ErrorAction Stop)) {
            '  当前：{0}  已分配 {1} MB  正在使用 {2} MB  峰值 {3} MB' -f $usage.Name, $usage.AllocatedBaseSize, $usage.CurrentUsage, $usage.PeakUsage
        }
    } catch {
        "页面文件配置读取失败：$($_.Exception.Message)"
    }
    if ($operatingSystem) {
        # 提交限制 = 物理内存 + 全部页面文件。运行大内存虚拟机要靠页面文件把它撑大，
        # 所以页面文件很大可能是有意为之，不要当成可回收的空间。
        ''
        '物理内存 {0} GB；提交限制 {1} GB；当前还可提交 {2} GB' -f (Format-Gb ($operatingSystem.TotalVisibleMemorySize * 1KB)), (Format-Gb ($operatingSystem.TotalVirtualMemorySize * 1KB)), (Format-Gb ($operatingSystem.FreeVirtualMemory * 1KB))
    }
    ''
    # 卷影副本（系统还原、「以前的版本」）的占用记在「系统卷信息」下，逐目录扫描读不到。
    # vssadmin 按系统 OEM 代码页输出（简体中文是 GBK），而本脚本已把控制台切到 UTF-8，
    # 直接读会得到乱码，所以调用期间临时切回 OEM 代码页。
    $script:ConsoleEncoding = [Console]::OutputEncoding
    $shadowLines = @()
    $shadowExit = -1
    try {
        [Console]::OutputEncoding = [System.Text.Encoding]::GetEncoding([System.Globalization.CultureInfo]::CurrentCulture.TextInfo.OEMCodePage)
        $shadowLines = @(& vssadmin.exe list shadowstorage 2>&1 | ForEach-Object { [string]$_ })
        $shadowExit = $LASTEXITCODE
    } catch {
        $shadowExit = -1
    } finally {
        [Console]::OutputEncoding = $script:ConsoleEncoding
    }
    if ($shadowExit -eq 0) {
        $shadowLines | Where-Object { $_.Trim() }
    } else {
        '卷影副本存储占用：未读取（vssadmin 需要管理员权限；在管理员终端运行 vssadmin list shadowstorage）'
    }
}

function Show-Tree([string[]]$PathList, [int]$MinimumBytes, [int]$TopN) {
    foreach ($rawPath in $PathList) {
        $path = ConvertTo-NormalPath $rawPath
        if (-not (Test-Path -LiteralPath $path)) { "## $path：不存在"; continue }
        $item = Get-Item -LiteralPath $path -Force
        if (-not $item.PSIsContainer) {
            "## $path  单个文件  $(Format-Size $item.Length)"
            continue
        }
        # 只统计直接子项：目录做完整统计，文件只取自身，链接不跟进也不计入体积。
        $children = New-Object System.Collections.Generic.List[object]
        $total = New-Object DiskSpaceManager.TreeStats
        $listErrors = 0L
        $linkCount = 0L
        # 盘根要和「盘上已用」对账，而扫描期间别的程序可能改写这个盘：扫描前先记一次已用量。
        $usedBefore = -1L
        if ($path -match '^[A-Za-z]:\\$') { $usedBefore = Get-VolumeUsedBytes $path }
        try { $entries = [System.IO.Directory]::GetFileSystemEntries($path) } catch { $listErrors++; $entries = @() }
        foreach ($entry in $entries) {
            try {
                $attributes = [System.IO.File]::GetAttributes($entry)
                if (($attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { $linkCount++; continue }
                if (($attributes -band [System.IO.FileAttributes]::Directory) -ne 0) {
                    $stats = Get-TreeStats $entry
                } else {
                    $fileInfo = New-Object System.IO.FileInfo($entry)
                    $stats = New-Object DiskSpaceManager.TreeStats
                    $stats.Bytes = $fileInfo.Length
                    $stats.Files = 1
                    $stats.Newest = $fileInfo.LastWriteTime
                    $stats.Oldest = $fileInfo.LastWriteTime
                }
                $total.Bytes += $stats.Bytes
                $total.Files += $stats.Files
                $total.Errors += $stats.Errors
                $children.Add([pscustomobject]@{ Name = [System.IO.Path]::GetFileName($entry); Stats = $stats; IsDirectory = (($attributes -band [System.IO.FileAttributes]::Directory) -ne 0) })
            } catch {
                $listErrors++
            }
        }
        ''
        "## $path  合计 $(Format-Size $total.Bytes) / $($total.Files) 个文件"
        if ($usedBefore -ge 0) { Write-VolumeGapLine $path $total.Bytes $usedBefore }
        $shown = 0
        foreach ($child in ($children | Sort-Object { $_.Stats.Bytes } -Descending)) {
            if ($child.Stats.Bytes -lt $MinimumBytes) { break }
            if ($shown -ge $TopN) { break }
            $shown++
            $suffix = ''
            if (-not $child.IsDirectory) { $suffix = '  [文件]' }
            Write-StatsLine $child.Name $child.Stats $suffix
        }
        $notes = @()
        if ($linkCount -gt 0) { $notes += "$linkCount 个链接未计入" }
        if ($total.Errors -gt 0 -or $listErrors -gt 0) { $notes += "读不到 $($total.Errors + $listErrors) 项" }
        $rest = $children.Count - $shown
        if ($rest -gt 0) { $notes += "其余 $rest 项不足 $([math]::Round($MinimumBytes / 1MB)) MB 未列出" }
        if ($notes.Count -gt 0) { "（$($notes -join '；')）" }
    }
}

function Show-Links([string]$Root, [int]$SampleN) {
    $info = Get-TreeLinksClassified $Root
    $inside = @($info.Links | Where-Object { $_.IsInside })
    $outside = @($info.Links | Where-Object { -not $_.IsInside })
    $dangling = @($outside | Where-Object { -not $_.Exists })
    "目录：$($info.Root)"
    "链接共 $($info.Links.Count) 个：指向树内 $($inside.Count) 个，指向树外 $($outside.Count) 个（其中目标已不存在的 $($dangling.Count) 个）；遍历读不到 $($info.Errors) 项"
    # 输出时去掉根前缀：盘根已带分隔符，直接按「长度 + 1」截会多吃一个字符。
    $displayRoot = ConvertTo-PrefixPath $info.Root
    if ($outside.Count -gt 0) {
        # 按目标的前几级路径归类，一眼看出树外链接都指向了哪里。
        ''
        '树外目标分布（前 10 组）：'
        $outside |
            Group-Object { ($_.Target.Split('\') | Select-Object -First 8) -join '\' } |
            Sort-Object Count -Descending |
            Select-Object -First 10 |
            ForEach-Object { '  {0,6}  {1}' -f $_.Count, $_.Name }
    }
    foreach ($group in @(@{ Label = '树内'; Items = $inside }, @{ Label = '树外'; Items = $outside })) {
        if ($group.Items.Count -eq 0) { continue }
        ''
        "$($group.Label)样例："
        $group.Items | Select-Object -First $SampleN | ForEach-Object {
            $note = ''
            if (-not $_.Exists) { $note = '  [目标已不存在]' }
            '  {0}  ->  {1}{2}' -f $_.Link.Substring($displayRoot.Length), $_.Target, $note
        }
    }
}

function Show-InboundLinks([string]$SearchRoot, [string]$TargetPrefix) {
    # 查找「谁链接进了目标目录」：这些链接在目标被删除后会悬空，让正在使用它们的地方失效。
    $search = ConvertTo-NormalPath $SearchRoot
    $prefix = ConvertTo-PrefixPath $TargetPrefix
    if (-not (Test-Path -LiteralPath $search)) { "搜索目录不存在：$search"; return }
    $errors = 0L
    $links = Get-TreeLinks $search ([ref]$errors)
    $inbound = New-Object System.Collections.Generic.List[object]
    foreach ($link in $links) {
        if ($link.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) { continue }
        $resolved = Resolve-LinkTarget $link (Get-LinkTarget $link)
        if ([string]::IsNullOrEmpty($resolved)) { continue }
        # 判断「等于或在之内」：链接指向目标目录本身时，带末尾分隔符的前缀比对会漏掉它。
        if (Test-PathWithin $resolved $prefix) {
            $inbound.Add([pscustomobject]@{ Link = $link; Target = $resolved })
        }
    }
    "搜索目录：$search"
    "目标前缀：$prefix"
    "检查了 $($links.Count) 个链接（遍历读不到 $errors 项）；指向目标目录的反向链接 $($inbound.Count) 个"
    $inbound | Select-Object -First 10 | ForEach-Object { '  {0}  ->  {1}' -f $_.Link, $_.Target }
}

function Show-RecycleBin([string]$DriveLetter) {
    # 回收站里每个条目由「$I 记录 + $R 数据」组成。只有 $R 没有 $I 的是孤儿文件：
    # 回收站界面里看不到它，系统接口也清不掉，只能直接删除。
    $root = ConvertTo-NormalPath ('{0}:\$Recycle.Bin' -f $DriveLetter)
    if (-not (Test-Path -LiteralPath $root)) { "盘 $DriveLetter 上没有回收站目录"; return }
    foreach ($sidDir in (Get-ChildItem -LiteralPath $root -Force -Directory -ErrorAction SilentlyContinue)) {
        $items = @(Get-ChildItem -LiteralPath $sidDir.FullName -Force -ErrorAction SilentlyContinue)
        if ($items.Count -le 1) { continue }
        "=== 盘 $DriveLetter 的回收站（所有者 $($sidDir.Name)）==="
        $dataNames = @{}
        $recordNames = @{}
        foreach ($item in $items) {
            # 数据可能是文件也可能是目录（被删的文件夹），两者都要登记。
            if ($item.Name.StartsWith('$R')) { $dataNames[$item.Name] = $true }
            if (-not $item.PSIsContainer -and $item.Name.StartsWith('$I')) { $recordNames[$item.Name] = $true }
        }
        foreach ($item in ($items | Sort-Object LastWriteTime)) {
            if ($item.Name -eq 'desktop.ini') { continue }
            if (-not $item.PSIsContainer -and $item.Name.StartsWith('$I')) {
                $size = 0L
                try {
                    $bytes = [System.IO.File]::ReadAllBytes($item.FullName)
                    $size = [BitConverter]::ToInt64($bytes, 8)
                    $deleted = [DateTime]::FromFileTime([BitConverter]::ToInt64($bytes, 16))
                    $version = [BitConverter]::ToInt64($bytes, 0)
                    if ($version -eq 2) {
                        $length = [BitConverter]::ToInt32($bytes, 24)
                        $original = [System.Text.Encoding]::Unicode.GetString($bytes, 28, ($length - 1) * 2)
                    } else {
                        $original = [System.Text.Encoding]::Unicode.GetString($bytes, 24, ($bytes.Length - 24 - 2))
                    }
                    $state = ''
                    if (-not $dataNames.ContainsKey('$R' + $item.Name.Substring(2))) { $state = '  [数据文件已不存在]' }
                    '{0,9:N2} GB  删除于 {1}  原路径: {2}{3}' -f ($size / 1GB), $deleted.ToString('yyyy-MM-dd HH:mm'), $original, $state
                } catch {
                    "记录解析失败：$($item.FullName)  $($_.Exception.Message)"
                }
            } elseif ($item.Name.StartsWith('$R')) {
                if (-not $recordNames.ContainsKey('$I' + $item.Name.Substring(2))) { "数据文件没有登记记录：$($item.Name)" }
            } else {
                # 孤儿条目：读开头几十个字节帮助辨认它原来是什么。
                $header = ''
                $bytes = 0L
                if ($item.PSIsContainer) {
                    $bytes = (Get-TreeStats $item.FullName).Bytes
                } else {
                    $bytes = $item.Length
                    if ($bytes -gt 0) {
                        try {
                            $stream = [System.IO.File]::Open($item.FullName, 'Open', 'Read', 'ReadWrite')
                            try {
                                $buffer = New-Object byte[] 32
                                $read = $stream.Read($buffer, 0, $buffer.Length)
                                $header = '  开头: ' + (($buffer[0..($read - 1)] | ForEach-Object { $_.ToString('x2') }) -join ' ')
                            } finally {
                                $stream.Close()
                            }
                        } catch {
                            $header = "  开头读取失败：$($_.Exception.Message)"
                        }
                    }
                }
                $kind = '文件'
                if ($item.PSIsContainer) { $kind = '目录' }
                '{0,9:N2} GB  孤儿{1}（无登记记录）  {2}  {3}{4}' -f ($bytes / 1GB), $kind, $item.LastWriteTime.ToString('yyyy-MM-dd HH:mm'), $item.Name, $header
            }
        }
    }
}

function Get-RepoReport([string]$RepoPath) {
    # 返回哈希表而不是直接打印，便于调用方决定输出形式。
    $report = @{ Remotes = @(); Unpushed = @(); BranchCount = 0; Head = ''; LastCommit = ''; DirtyCount = 0; DirtySample = @(); StashCount = 0 }
    try {
        $report.Remotes = @(& git -C $RepoPath remote -v 2>&1 | ForEach-Object { [string]$_ })
        $heads = @(& git -C $RepoPath for-each-ref --format='%(objectname) %(refname:short)' refs/heads 2>&1 | ForEach-Object { [string]$_ } | Where-Object { $_ })
        $report.BranchCount = $heads.Count
        foreach ($head in $heads) {
            $parts = $head.Split(' ', 2)
            if ($parts.Count -ne 2) { continue }
            # 分支提交不在任何远端跟踪引用里 = 本机独有的未推送工作，删掉就没了。
            $contained = @(& git -C $RepoPath for-each-ref --contains $parts[0] --format='%(refname)' refs/remotes 2>&1 | ForEach-Object { [string]$_ } | Where-Object { $_ })
            if ($contained.Count -eq 0) { $report.Unpushed += ('{0} ({1})' -f $parts[1], $parts[0].Substring(0, [math]::Min(10, $parts[0].Length))) }
        }
        $report.Head = (& git -C $RepoPath rev-parse --short HEAD 2>&1 | ForEach-Object { [string]$_ }) -join ''
        $report.LastCommit = (& git -C $RepoPath log -1 --format='%ad %s' --date=short 2>&1 | ForEach-Object { [string]$_ }) -join ''
        $status = @(& git -C $RepoPath -c core.fsmonitor=false status --porcelain --untracked-files=normal 2>&1 | ForEach-Object { [string]$_ } | Where-Object { $_ })
        $report.DirtyCount = $status.Count
        $report.DirtySample = @($status | Select-Object -First 12)
        $report.StashCount = @(& git -C $RepoPath stash list 2>&1 | ForEach-Object { [string]$_ } | Where-Object { $_ }).Count
    } catch {
        Write-Warning "仓库检查失败：$RepoPath  $($_.Exception.Message)"
    }
    return $report
}

function Write-RepoReport([string]$Name, $Report) {
    "  仓库：$Name  分支 $($Report.BranchCount) 个，HEAD $($Report.Head)，最近提交 $($Report.LastCommit)"
    foreach ($line in $Report.Remotes) { "    $line" }
    foreach ($line in $Report.Unpushed) { "    未推送分支：$line" }
    "  未提交/未跟踪条目：$($Report.DirtyCount)   贮藏：$($Report.StashCount)"
    foreach ($line in $Report.DirtySample) { "    $line" }
}

function Show-Repo([string]$RepoPath, [switch]$RecurseChildren) {
    $path = ConvertTo-NormalPath $RepoPath
    if (-not (Test-Path -LiteralPath $path)) { "目录不存在：$path"; return }
    if (-not $RecurseChildren) {
        if (-not (Test-Path -LiteralPath (Join-Path $path '.git'))) { "不是 git 仓库：$path"; return }
        Write-RepoReport $path (Get-RepoReport $path)
        return
    }
    # 被删的往往是一个装了多个项目的工作目录：逐个子目录看，区分仓库与普通目录。
    foreach ($child in (Get-ChildItem -LiteralPath $path -Force | Sort-Object Name)) {
        if (-not $child.PSIsContainer) { "  文件  {0}  {1:N1} MB  {2}" -f $child.Name, ($child.Length / 1MB), $child.LastWriteTime.ToString('yyyy-MM-dd'); continue }
        if (Test-Path -LiteralPath (Join-Path $child.FullName '.git')) {
            Write-RepoReport $child.Name (Get-RepoReport $child.FullName)
        } else {
            $stats = Get-TreeStats $child.FullName
            $newest = '-'
            if ($stats.Newest -ne [DateTime]::MinValue) { $newest = $stats.Newest.ToString('yyyy-MM-dd') }
            "  普通目录（不是仓库，没有可回退的历史）  {0}  {1} GB / {2} 个文件  最新 {3}" -f $child.Name, (Format-Gb $stats.Bytes), $stats.Files, $newest
        }
    }
}

function Show-Processes([string]$Prefixes) {
    # 两层检查：程序文件本身位于这些前缀下（进程正在从那里运行），
    # 以及进程加载的模块位于这些前缀下（即使程序在别处，也在使用这些目录里的 DLL / PYD）。
    $prefixList = @(Split-PathList $Prefixes | ForEach-Object { ConvertTo-NormalPath $_ })
    if ($prefixList.Count -eq 0) { '没有给出任何前缀'; return }
    $hits = @{}
    foreach ($process in (Get-CimInstance Win32_Process -ErrorAction SilentlyContinue)) {
        $exe = [string]$process.ExecutablePath
        if ([string]::IsNullOrEmpty($exe)) { continue }
        foreach ($prefix in $prefixList) {
            if ((ConvertTo-NormalPath $exe).StartsWith((ConvertTo-PrefixPath $prefix), [System.StringComparison]::OrdinalIgnoreCase)) {
                $hits[[int]$process.ProcessId] = [pscustomobject]@{ Name = $process.Name; Id = $process.ProcessId; Where = $exe }
                break
            }
        }
    }
    $moduleHits = 0
    $unreadable = 0
    foreach ($process in (Get-Process)) {
        try {
            foreach ($module in ($process.Modules)) {
                $file = [string]$module.FileName
                if ([string]::IsNullOrEmpty($file)) { continue }
                foreach ($prefix in $prefixList) {
                    if ((ConvertTo-NormalPath $file).StartsWith((ConvertTo-PrefixPath $prefix), [System.StringComparison]::OrdinalIgnoreCase)) {
                        $moduleHits++
                        if (-not $hits.ContainsKey($process.Id)) {
                            $hits[$process.Id] = [pscustomobject]@{ Name = $process.ProcessName; Id = $process.Id; Where = '模块 ' + $file }
                        }
                        break
                    }
                }
            }
        } catch {
            $unreadable++
        }
    }
    $exeHits = @($hits.Values | Where-Object { $_.Where -notlike '模块 *' }).Count
    "前缀：$($prefixList -join ' | ')"
    "程序文件位于前缀下的进程 $exeHits 个；加载了前缀下模块的命中 $moduleHits 处；无法读取模块列表的进程 $unreadable 个（系统进程或已退出，属正常）"
    $hits.Values | Sort-Object Name | ForEach-Object { '  {0}({1})  {2}' -f $_.Name, $_.Id, $_.Where }
}

switch ($PSCmdlet.ParameterSetName) {
    'Drives' { Show-Drives }
    'Tree' { Show-Tree (Split-PathList $Paths) ([long]$MinMb * 1MB) $Top }
    'Links' { Show-Links (ConvertTo-NormalPath $LinkRoot) $Sample }
    'Inbound' { Show-InboundLinks $SearchRoot $TargetPrefix }
    'RecycleBin' { Show-RecycleBin $BinDrive.TrimEnd(':') }
    'Repo' { Show-Repo $Repo -RecurseChildren:$RepoTree }
    'Processes' { Show-Processes $ProcessPrefixes }
    'System' { Show-SystemUsage }
}
