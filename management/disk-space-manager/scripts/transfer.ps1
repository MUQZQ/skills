# 转移：把文件或目录搬到别的位置，或者用目录联接把某个目录的实际存放位置指到别的盘。
#
# 默认只演练：三个动作都只核对并打印将要做什么，加 -Apply 才真正改动。
#
#   move       复制 -> 逐文件校验大小与 SHA256 -> 复核源树在复制期间没有变化 -> 全部通过才删除源。
#              目标已存在一律跳过（从不覆盖）。下面几种情况一律拒绝：源本身或其上级是链接，
#              目标已有的上级是链接或普通文件，源与目标互相包含，源是盘根或共享根，路径带 %，
#              源树里含链接。
#              输入是 UTF-8 清单文件，每行「源<TAB>目标」，两条都必须是完整的盘符路径或共享路径，
#              # 开头为注释行。
#   junction   在 -Repo 下为指定目录名创建目录联接，指向 -DataRoot 下的真实目录：仓库里的路径
#              不变，字节落在另一个卷上。已存在的真实目录不会被替换。创建后用探针文件验证
#              写入确实落到了目标卷。
#   unjunction 只移除联接本身，另一侧的数据原样保留；联接指向的不是 -DataRoot 时拒绝。
#
# 有项目没有完成（复制失败、校验不一致、源删不掉、联接建立或校验失败）时退出码为 1。
#
# 用法：
#   transfer.ps1 -Action move -ListFile <清单.tsv> -ReportCsv <报告.csv> [-Apply]
#   transfer.ps1 -Action junction -Repo <目录> -DataRoot <实际存放目录> -Names <目录名>[,...] [-Apply]
#   transfer.ps1 -Action unjunction -Repo <目录> -DataRoot <实际存放目录> -Names <目录名>[,...] [-Apply]
param(
    [Parameter(Mandatory = $true, Position = 0)][ValidateSet('move', 'junction', 'unjunction')][string]$Action,
    [string]$ListFile,
    [string]$ReportCsv,
    [string]$Repo,
    [string]$DataRoot,
    [string]$Names,
    [switch]$Apply
)

. (Join-Path $PSScriptRoot 'common.ps1')
Set-Utf8Output
Enable-DotNetLongPath

# 函数只负责打印；有没有没完成的事记在这一个变量里，最后统一决定退出码。
$script:incomplete = $false

function New-MoveDecision([pscustomobject]$Pair) {
    # 一项转移的记录。先建好并登记，之后的核对或执行出任何异常都记在它上面，不会改写到别的项。
    return [pscustomobject]@{
        Source = $Pair.Source; Destination = $Pair.Destination; Files = 0; Bytes = 0L
        Status = ''; Detail = ''; Sha256Prefix = ''
    }
}

function Get-ExistingAncestor([string]$Path) {
    # 从路径本身往上级找，第一个存在的祖先。目标通常还不存在，能检查的只有它已有的上级。
    for ($current = $Path; $current; $current = [System.IO.Path]::GetDirectoryName($current)) {
        if (Test-Path -LiteralPath $current) { return $current }
    }
    return ''
}

function Set-MoveDecision($Decision) {
    # 只读核对一项转移：能不能做、为什么不做。演练与执行共用这一段判断，两边才不会各说各话。
    $source = $Decision.Source
    $destination = $Decision.Destination
    # 盘根或共享根不能当源。折算后的路径直接判断，不触碰文件系统：演练与执行在这里就得到同样的结论。
    # 不在这里拒绝的话，执行时会先把整个盘或共享复制一遍，到删源那一步才被拒绝。
    if (Test-RootPath $source) { $Decision.Status = '拒绝'; $Decision.Detail = '源是盘根或共享根'; return }
    if (-not (Test-Path -LiteralPath $source)) { $Decision.Status = '跳过'; $Decision.Detail = '源不存在'; return }
    $sourceItem = Get-Item -LiteralPath $source -Force
    if (($sourceItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
        $Decision.Status = '拒绝'; $Decision.Detail = '源本身是链接'; return
    }
    # 上级目录是联接或符号链接时，数据的实际位置不在清单写的路径上，删掉的是链接另一头的真实文件。
    if (-not (Test-PlainDiskPath $source)) {
        $Decision.Status = '拒绝'; $Decision.Detail = '源或其上级是链接'; return
    }
    # 删源要经过 cmd 的 rd，带 % 的路径在它手里会被当成变量展开。在复制之前就拒绝，免得白复制一遍。
    if ($source -match '[%"]') { $Decision.Status = '拒绝'; $Decision.Detail = '路径带 % 或双引号'; return }
    if (Test-Path -LiteralPath $destination) {
        $Decision.Status = '跳过'; $Decision.Detail = '目标已存在，不覆盖'; return
    }
    # 目标已有的上级是链接时，数据实际落到的位置不是清单写的路径，可能就在源目录里面；
    # 已有的上级是普通文件时建不出目录，放到执行阶段才报错，演练就看不出来。
    $ancestor = Get-ExistingAncestor $destination
    if (-not $ancestor -or -not (Test-PlainDiskPath $ancestor)) {
        $Decision.Status = '拒绝'; $Decision.Detail = '目标或其上级是链接'; return
    }
    if (-not (Get-Item -LiteralPath $ancestor -Force).PSIsContainer) {
        $Decision.Status = '拒绝'; $Decision.Detail = '目标已有的上级不是目录'; return
    }
    # 目标落在源目录里面时，复制出来的东西会随源一起被删，一份数据都剩不下。
    if ((Test-PathWithin $destination $source) -or (Test-PathWithin $source $destination)) {
        $Decision.Status = '拒绝'; $Decision.Detail = '源与目标互相包含'; return
    }
    if (-not $sourceItem.PSIsContainer) {
        $Decision.Files = 1
        $Decision.Bytes = $sourceItem.Length
        $Decision.Status = '可转移'
        return
    }
    $errors = 0L
    $linkErrors = 0L
    $files = Get-TreeFiles $source ([ref]$errors)
    $links = Get-TreeLinks $source ([ref]$linkErrors)
    $Decision.Files = $files.Count
    foreach ($pair in $files) { $Decision.Bytes += $pair.Value }
    if ($links.Count -gt 0 -or $errors -gt 0 -or $linkErrors -gt 0) {
        $Decision.Status = '拒绝'
        $Decision.Detail = "源树含 $($links.Count) 个链接、读不到 $($errors + $linkErrors) 项"
    } else {
        $Decision.Status = '可转移'
    }
}

function Write-MoveLine($Decision, [bool]$DryRun) {
    # 每一项一行结论。演练时带「演练」前缀，一眼看得出什么都没动。
    # 前缀后面紧跟中文时必须写成 ${prefix}：中文也算变量名字符，直接写会被整体当成另一个变量。
    $prefix = ''
    if ($DryRun) { $prefix = '演练：' }
    switch ($Decision.Detail) {
        '源不存在' { "${prefix}跳过（源不存在）：$($Decision.Source)"; break }
        '源本身是链接' { "${prefix}拒绝（源本身是链接）：$($Decision.Source)"; break }
        '源或其上级是链接' { "${prefix}拒绝（源或其上级是链接）：$($Decision.Source)"; break }
        '源是盘根或共享根' { "${prefix}拒绝（源是盘根或共享根）：$($Decision.Source)"; break }
        '路径带 % 或双引号' { "${prefix}拒绝（路径带 % 或双引号，无法安全删除源）：$($Decision.Source)"; break }
        '目标已存在，不覆盖' { "${prefix}跳过（目标已存在，从不覆盖）：$($Decision.Destination)"; break }
        '目标或其上级是链接' { "${prefix}拒绝（目标所在的盘不存在，或目标及其上级是链接）：$($Decision.Source)  ->  $($Decision.Destination)"; break }
        '目标已有的上级不是目录' { "${prefix}拒绝（目标已有的上级是文件，不是目录）：$($Decision.Source)  ->  $($Decision.Destination)"; break }
        '源与目标互相包含' { "${prefix}拒绝（源与目标互相包含）：$($Decision.Source)  ->  $($Decision.Destination)"; break }
        default {
            if ($Decision.Status -eq '拒绝') {
                "${prefix}拒绝（源树含链接或读不全）：$($Decision.Source)  （$($Decision.Detail)）"
                break
            }
            $note = ''
            if ($Decision.Detail) { $note = "  $($Decision.Detail)" }
            '{0}{1}：{2}  ->  {3}  （{4} 个文件，{5} GB）{6}' -f $prefix, $Decision.Status, $Decision.Source, $Decision.Destination, $Decision.Files, (Format-Gb $Decision.Bytes), $note
        }
    }
}

function Invoke-MoveItem($Decision) {
    $source = $Decision.Source
    $destination = $Decision.Destination
    $sourceItem = Get-Item -LiteralPath $source -Force
    # 建上级目录。PowerShell 5.1 的 New-Item -Force 遇到已是盘根的路径会报「路径的形式不合法」，
    # .NET 的这个调用对已存在的目录（含盘根）不做任何事。
    [void][System.IO.Directory]::CreateDirectory([System.IO.Path]::GetDirectoryName($destination))
    if (-not $sourceItem.PSIsContainer) {
        Copy-Item -LiteralPath $source -Destination $destination -ErrorAction Stop
        $sourceHash = Get-Sha256 $source
        if ($sourceHash -ne (Get-Sha256 $destination) -or (Get-Item -LiteralPath $destination -Force).Length -ne $sourceItem.Length) {
            $Decision.Status = '源已保留'
            $Decision.Detail = '校验不一致'
            return
        }
        # 复制之后源文件又被改写过的话，长度或最后写入时间就对不上，不能删。
        $nowItem = Get-Item -LiteralPath $source -Force
        if ($nowItem.Length -ne $sourceItem.Length -or $nowItem.LastWriteTimeUtc -ne $sourceItem.LastWriteTimeUtc) {
            $Decision.Status = '已复制未删源'
            $Decision.Detail = '复制期间源文件有变化'
            return
        }
        $Decision.Sha256Prefix = $sourceHash.Substring(0, 16)
        $Decision.Status = '已转移'
        $deleteError = ''
        try {
            # 只读属性会挡住删除。副本已经带着同样的属性过去，删源之前把源文件的只读位清掉。
            $writable = [int]$sourceItem.Attributes -band (-bnot [int][System.IO.FileAttributes]::ReadOnly)
            [System.IO.File]::SetAttributes($source, [System.IO.FileAttributes]$writable)
            [System.IO.File]::Delete($source)
        } catch { $deleteError = $_.Exception.Message }
        if (Test-Path -LiteralPath $source) {
            $Decision.Status = '已复制未删源'
            $Decision.Detail = "源删不掉：$deleteError"
        }
        return
    }

    $beforeErrors = 0L
    # 复制前的快照既是校验清单，也是删源前的比对基准：两处用同一份名单，
    # 删源时源树里的每个文件就都是校验过的。
    $before = Get-TreeFileStamps $source ([ref]$beforeErrors)
    if ($beforeErrors -gt 0) { $Decision.Status = '错误'; $Decision.Detail = "复制前读源树有 $beforeErrors 项读不到"; return }
    & robocopy.exe $source $destination /E /R:2 /W:2 /NFL /NDL /NJH /NJS /NP /XJ | Out-Null
    if ($LASTEXITCODE -ge 8) { $Decision.Status = '复制失败'; $Decision.Detail = "robocopy 退出码 $LASTEXITCODE"; return }
    $mismatchCount = 0
    $bytes = 0L
    foreach ($stamp in $before) {
        $bytes += $stamp.Length
        $target = Join-Path $destination (Get-RelativePathBelow $stamp.Path $source)
        if (-not (Test-Path -LiteralPath $target -PathType Leaf)) { $mismatchCount++; continue }
        if ((Get-Item -LiteralPath $target -Force).Length -ne $stamp.Length) { $mismatchCount++; continue }
        if ((Get-Sha256 $stamp.Path) -ne (Get-Sha256 $target)) { $mismatchCount++ }
    }
    $Decision.Bytes = $bytes
    $Decision.Files = $before.Count
    if ($mismatchCount -gt 0) { $Decision.Status = '源已保留'; $Decision.Detail = "$mismatchCount 个文件校验不一致"; return }
    if ($before.Count -gt 0) {
        $Decision.Sha256Prefix = (Get-Sha256 (Join-Path $destination (Get-RelativePathBelow $before[0].Path $source))).Substring(0, 16)
    }
    # 删源之前复核源树：复制与校验要花时间，期间新增、改写或删除了文件，源就不能删。
    $afterErrors = 0L
    $after = Get-TreeFileStamps $source ([ref]$afterErrors)
    if ($afterErrors -gt 0 -or -not (Test-SameTree $before $after)) {
        $Decision.Status = '已复制未删源'
        $Decision.Detail = '复制期间源目录有变化'
        return
    }
    $Decision.Status = '已转移'
    $deleteExit = Remove-TreeWithRd $source
    if ($deleteExit -ne 0 -or (Test-Path -LiteralPath $source)) {
        $Decision.Status = '已复制未删源'
        $Decision.Detail = "源删不掉（rd 退出码 $deleteExit）"
    }
}

function Invoke-Move([string]$List, [string]$Report, [bool]$Execute) {
    if (-not (Test-Path -LiteralPath $List)) { "清单文件不存在：$List"; $script:incomplete = $true; return }
    $pairs = New-Object System.Collections.Generic.List[object]
    # 先把整份清单读完再动手：任何一行无效都整批不做，不会搬了一半才发现清单有问题。
    foreach ($line in (Get-Content -LiteralPath $List -Encoding UTF8)) {
        $text = $line.Trim()
        if (-not $text -or $text.StartsWith('#')) { continue }
        $parts = $text -split "`t", 2
        if ($parts.Count -ne 2) { "清单行格式不对（需要「源<TAB>目标」）：$text"; $script:incomplete = $true; return }
        try {
            # 规范成绝对路径：. 与 .. 在这里折叠掉，非法字符与相对路径在这里报出来。
            # 不折叠的话，Z:\sub\.. 与 Z:\. 写法上不是盘根，实际就是整个盘。
            $pairs.Add([pscustomobject]@{ Source = (Resolve-FullDiskPath $parts[0]); Destination = (Resolve-FullDiskPath $parts[1]) })
        } catch {
            "清单里的路径无效（两条都要是完整的盘符路径或共享路径）：$text  $($_.Exception.Message)"
            $script:incomplete = $true
            return
        }
    }
    # 只给文件名时报告落在当前目录。先解析成完整路径再取所在目录：裸文件名取出来是空串。
    # 记录目录（如 E:\归档\_清理记录）不存在时照常建出来。
    $reportPath = [System.IO.Path]::GetFullPath($Report)
    try {
        [void][System.IO.Directory]::CreateDirectory([System.IO.Path]::GetDirectoryName($reportPath))
    } catch {
        "报告目录无法创建：$($_.Exception.Message)"
        $script:incomplete = $true
        return
    }
    "待转移：$($pairs.Count) 项"
    $results = New-Object System.Collections.Generic.List[object]
    $stopwatch = [System.Diagnostics.Stopwatch]::StartNew()
    foreach ($pair in $pairs) {
        # 先登记再核对：核对或执行中出的任何异常都记在这一行上，不会改写到前一项已经完成的结果。
        $decision = New-MoveDecision $pair
        $results.Add($decision)
        try {
            Set-MoveDecision $decision
            if ($Execute -and $decision.Status -eq '可转移') { Invoke-MoveItem $decision }
        } catch {
            # 原因记在这一行上，由 Write-MoveLine 打印一次；这里不再另打一行，免得同一项报两遍。
            $decision.Status = '错误'
            $decision.Detail = $_.Exception.Message
        }
        Write-MoveLine $decision (-not $Execute)
    }
    if ($results.Count -gt 0) { $results | Export-Csv -LiteralPath $reportPath -NoTypeInformation -Encoding UTF8 }
    $movedBytes = 0L
    foreach ($row in ($results | Where-Object { $_.Status -eq '已转移' })) { $movedBytes += $row.Bytes }
    ''
    '汇总：' + (($results | Group-Object Status | ForEach-Object { "$($_.Name)=$($_.Count)" }) -join '，')
    '共转移 {0} GB，耗时 {1:N0} 秒' -f (Format-Gb $movedBytes), $stopwatch.Elapsed.TotalSeconds
    "报告：$reportPath"
    if (@($results | Where-Object { $_.Status -in '错误', '复制失败', '源已保留', '已复制未删源' }).Count -gt 0) { $script:incomplete = $true }
}

function Invoke-Junction([string]$RepoDirectory, [string]$RealRoot, [string[]]$Names, [bool]$Execute) {
    try { $realRootPath = Resolve-FullDiskPath $RealRoot } catch { "实际存放目录无效：$($_.Exception.Message)"; $script:incomplete = $true; return }
    $created = 0
    $failed = 0
    foreach ($name in $Names) {
        $link = Join-Path $RepoDirectory $name
        $real = Join-Path $realRootPath $name
        if (Test-Path -LiteralPath $link) {
            $item = Get-Item -LiteralPath $link -Force
            $target = (Get-LinkTarget $link)
            if ($item.LinkType -eq 'Junction' -and $target -ieq $real) { "已是联接：$link"; continue }
            "跳过（$link 已存在，是真实内容；不替换已有目录）"
            continue
        }
        if (-not $Execute) { "演练：将创建联接 $link  ->  $real"; continue }
        try {
            [void][System.IO.Directory]::CreateDirectory($real)
            New-Item -ItemType Junction -Path $link -Target $real -ErrorAction Stop | Out-Null
        } catch {
            "创建失败：$link  $($_.Exception.Message)"
            $failed++
            continue
        }
        try {
            # 往返探针：经联接写入的文件必须出现在真实目录里，才说明数据确实落在了目标卷。
            $probeName = '.junction-probe-' + [Guid]::NewGuid().ToString('N')
            $probe = Join-Path $link $probeName
            Set-Content -LiteralPath $probe -Value 'probe' -ErrorAction Stop
            $landed = Test-Path -LiteralPath (Join-Path $real $probeName)
            Remove-Item -LiteralPath $probe -Force -ErrorAction Stop
        } catch {
            "校验失败：探针无法经联接写入：$link  $($_.Exception.Message)"
            $failed++
            continue
        }
        if (-not $landed) {
            "校验失败：经联接写入的探针没有出现在 $real：$link"
            $failed++
            continue
        }
        $created++
        '已创建联接：{0}  ->  {1}   探针落在目标卷：{2}' -f $link, $real, $landed
    }
    "共创建 $created 个联接"
    if ($failed -gt 0) { $script:incomplete = $true }
}

function Invoke-Unjunction([string]$RepoDirectory, [string]$RealRoot, [string[]]$Names, [bool]$Execute) {
    # 只摘链接，不动数据。联接指向别处时拒绝：那不是本脚本建的，归属不明。
    $realRootPath = ''
    if ($RealRoot) {
        try { $realRootPath = Resolve-FullDiskPath $RealRoot } catch { "实际存放目录无效：$($_.Exception.Message)"; $script:incomplete = $true; return }
    }
    $removed = 0
    $failed = 0
    foreach ($name in $Names) {
        $link = Join-Path $RepoDirectory $name
        if (-not (Test-Path -LiteralPath $link)) { "不存在（无需处理）：$link"; continue }
        $item = Get-Item -LiteralPath $link -Force
        if ($item.LinkType -ne 'Junction') { "拒绝（不是联接，是真实目录）：$link"; continue }
        $target = Get-LinkTarget $link
        if ($realRootPath -and -not (Test-PathStartsWith $target $realRootPath)) { "拒绝（联接不指向 $realRootPath）：$link  ->  $target"; continue }
        if (-not $Execute) { "演练：将移除联接（数据保留在 $target）：$link"; continue }
        try {
            # 非递归删除：只移除重解析点本身，目标目录里的内容不受影响。
            [System.IO.Directory]::Delete($link)
            $removed++
            "已移除联接（数据保留在 $target）：$link"
        } catch {
            "移除失败：$link  $($_.Exception.Message)"
            $failed++
        }
    }
    "共移除 $removed 个联接"
    if ($failed -gt 0) { $script:incomplete = $true }
}

function Assert-PlainNames([string[]]$NameList) {
    # 目录名只能是像样的一段：带分隔符或非法字符、首尾带空格、以点结尾的名字会让联接落到别的位置。
    # 「..」与「.」分别指向上一级和目录本身——仓库目录自己就是联接时，「.」会把仓库联接整个摘掉。
    # 全是逗号或空白、一个名字都没给出时，不能悄悄做成「创建 0 个联接」后正常退出。
    if ($NameList.Count -eq 0) { "拒绝：没有给出任何目录名"; exit 1 }
    foreach ($name in $NameList) {
        # 目录名已经在拆分时去过首尾空白，这里只需拦住以点结尾和含非法字符的名字。
        $invalid = [string]::IsNullOrWhiteSpace($name) -or $name -in '.', '..' -or $name.EndsWith('.')
        if ($invalid -or $name.IndexOfAny([System.IO.Path]::GetInvalidFileNameChars()) -ge 0) {
            "拒绝：目录名只能是单独一段，收到「$name」"
            exit 1
        }
    }
}

switch ($Action) {
    'move' {
        if (-not $ListFile -or -not $ReportCsv) { 'move 需要 -ListFile 与 -ReportCsv'; exit 1 }
        Invoke-Move $ListFile $ReportCsv $Apply.IsPresent
    }
    'junction' {
        if (-not $Repo -or -not $DataRoot -or -not $Names) { 'junction 需要 -Repo、-DataRoot 与 -Names'; exit 1 }
        Assert-PlainNames @(Split-CommaList $Names)
        try { $repoPath = Resolve-FullDiskPath $Repo } catch { "仓库目录无效：$($_.Exception.Message)"; exit 1 }
        if (-not (Test-Path -LiteralPath $repoPath -PathType Container)) { "仓库目录不存在：$repoPath"; exit 1 }
        Invoke-Junction $repoPath $DataRoot @(Split-CommaList $Names) $Apply.IsPresent
    }
    'unjunction' {
        if (-not $Repo -or -not $Names) { 'unjunction 需要 -Repo 与 -Names'; exit 1 }
        Assert-PlainNames @(Split-CommaList $Names)
        try { $repoPath = Resolve-FullDiskPath $Repo } catch { "仓库目录无效：$($_.Exception.Message)"; exit 1 }
        Invoke-Unjunction $repoPath $DataRoot @(Split-CommaList $Names) $Apply.IsPresent
    }
}
if ($script:incomplete) { exit 1 }
exit 0
