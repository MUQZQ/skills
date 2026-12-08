# 转移：把文件或目录搬到别的位置，或者用目录联接把某个目录的实际存放位置指到别的盘。
#
#   move       复制 -> 逐文件校验大小与 SHA256 -> 全部通过才删除源。目标已存在一律跳过（从不覆盖）；
#              源树里含链接时拒绝（链接无法原样跨卷复制）。输入是 UTF-8 清单文件，每行
#              「源<TAB>目标」，# 开头为注释行。
#   junction   在 -Repo 下为指定目录名创建目录联接，指向 -DataRoot 下的真实目录：仓库里的路径
#              不变，字节落在另一个卷上。已存在的真实目录不会被替换。创建后用探针文件验证
#              写入确实落到了目标卷。
#   unjunction 只移除联接本身，另一侧的数据原样保留；联接指向的不是 -DataRoot 时拒绝。
#
# 用法：
#   transfer.ps1 -Action move -ListFile <清单.tsv> -ReportCsv <报告.csv>
#   transfer.ps1 -Action junction -Repo <目录> -DataRoot <实际存放目录> -Names <目录名>[,...]
#   transfer.ps1 -Action unjunction -Repo <目录> -DataRoot <实际存放目录> -Names <目录名>[,...]
param(
    [Parameter(Mandatory = $true, Position = 0)][ValidateSet('move', 'junction', 'unjunction')][string]$Action,
    [string]$ListFile,
    [string]$ReportCsv,
    [string]$Repo,
    [string]$DataRoot,
    [string]$Names
)

. (Join-Path $PSScriptRoot 'common.ps1')
Set-Utf8Output
Enable-DotNetLongPath

function Move-ItemVerified([pscustomobject]$Pair, $Results) {
    # 返回给调用方的结果一律先于「删除源」写好：删除之后如果还有可能抛异常的语句，
    # 一次已经成功的转移就会被记成错误，让报告失去可信度。
    $source = $Pair.Source
    $destination = $Pair.Destination
    $row = [pscustomobject]@{
        Source = $source; Destination = $destination; Files = 0; Bytes = 0L
        Status = ''; Detail = ''; Sha256Prefix = ''
    }
    $Results.Add($row)
    if (-not (Test-Path -LiteralPath $source)) { $row.Status = '跳过'; $row.Detail = '源不存在'; return "跳过（源不存在）：$source" }
    $sourceItem = Get-Item -LiteralPath $source -Force
    if (($sourceItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { $row.Status = '拒绝'; $row.Detail = '源本身是链接'; return "拒绝（源本身是链接）：$source" }
    if (Test-Path -LiteralPath $destination) { $row.Status = '跳过'; $row.Detail = '目标已存在，不覆盖'; return "跳过（目标已存在，从不覆盖）：$destination" }

    $isDirectory = $sourceItem.PSIsContainer
    if ($isDirectory) {
        $errors = 0L
        $linkErrors = 0L
        $files = Get-TreeFiles $source ([ref]$errors)
        $links = Get-TreeLinks $source ([ref]$linkErrors)
        if ($links.Count -gt 0 -or $errors -gt 0 -or $linkErrors -gt 0) {
            $row.Status = '拒绝'
            $row.Detail = "源树含 $($links.Count) 个链接、读不到 $($errors + $linkErrors) 项"
            return "拒绝（源树含链接或读不全）：$source"
        }
        New-Item -ItemType Directory -Force -Path (Split-Path $destination -Parent) -ErrorAction Stop | Out-Null
        & robocopy.exe $source $destination /E /R:2 /W:2 /NFL /NDL /NJH /NJS /NP /XJ | Out-Null
        if ($LASTEXITCODE -ge 8) { $row.Status = '复制失败'; $row.Detail = "robocopy 退出码 $LASTEXITCODE"; return "复制失败：$source" }
        $mismatchCount = 0
        $bytes = 0L
        foreach ($pair in $files) {
            $target = Join-Path $destination $pair.Key.Substring($source.Length + 1)
            $bytes += $pair.Value
            if (-not (Test-Path -LiteralPath $target -PathType Leaf)) { $mismatchCount++; continue }
            if ((Get-Item -LiteralPath $target -Force).Length -ne $pair.Value) { $mismatchCount++; continue }
            if ((Get-Sha256 $pair.Key) -ne (Get-Sha256 $target)) { $mismatchCount++ }
        }
        $row.Files = $files.Count
        $row.Bytes = $bytes
        if ($mismatchCount -gt 0) { $row.Status = '源已保留'; $row.Detail = "$mismatchCount 个文件校验不一致"; return "校验未通过，源已保留：$source" }
        if ($files.Count -gt 0) {
            $row.Sha256Prefix = (Get-Sha256 (Join-Path $destination $files[0].Key.Substring($source.Length + 1))).Substring(0, 16)
        }
        $row.Status = '已转移'
        & cmd.exe /c rd /s /q $source
        if (Test-Path -LiteralPath $source) { $row.Status = '已复制未删源'; $row.Detail = '源无法删除'; return "已复制并校验，但源无法删除：$source" }
        return '已转移目录：{0}（{1} 个文件，{2} GB）  ->  {3}' -f $source, $files.Count, (Format-Gb $bytes), $destination
    }

    New-Item -ItemType Directory -Force -Path (Split-Path $destination -Parent) -ErrorAction Stop | Out-Null
    Copy-Item -LiteralPath $source -Destination $destination -ErrorAction Stop
    $length = $sourceItem.Length
    $sourceHash = Get-Sha256 $source
    $destinationHash = Get-Sha256 $destination
    $row.Files = 1
    $row.Bytes = $length
    if ($sourceHash -ne $destinationHash -or (Get-Item -LiteralPath $destination -Force).Length -ne $length) {
        $row.Status = '源已保留'
        $row.Detail = '校验不一致'
        return "校验未通过，源已保留：$source"
    }
    $row.Sha256Prefix = $sourceHash.Substring(0, 16)
    $row.Status = '已转移'
    [System.IO.File]::Delete($source)
    if (Test-Path -LiteralPath $source) { $row.Status = '已复制未删源'; $row.Detail = '源无法删除'; return "已复制并校验，但源无法删除：$source" }
    return '已转移文件：{0}（{1} GB）  ->  {2}' -f $source, (Format-Gb $length), $destination
}

function Invoke-Move([string]$List, [string]$Report) {
    if (-not (Test-Path -LiteralPath $List)) { "清单文件不存在：$List"; exit 1 }
    $pairs = New-Object System.Collections.Generic.List[object]
    foreach ($line in (Get-Content -LiteralPath $List -Encoding UTF8)) {
        $text = $line.Trim()
        if (-not $text -or $text.StartsWith('#')) { continue }
        $parts = $text -split "`t", 2
        if ($parts.Count -ne 2) { "清单行格式不对（需要「源<TAB>目标」）：$text"; exit 1 }
        $pairs.Add([pscustomobject]@{ Source = (ConvertTo-NormalPath $parts[0]); Destination = (ConvertTo-NormalPath $parts[1]) })
    }
    "待转移：$($pairs.Count) 项"
    $results = New-Object System.Collections.Generic.List[object]
    $stopwatch = [System.Diagnostics.Stopwatch]::StartNew()
    foreach ($pair in $pairs) {
        try {
            Move-ItemVerified $pair $results
        } catch {
            if ($results.Count -gt 0) {
                $results[$results.Count - 1].Status = '错误'
                $results[$results.Count - 1].Detail = $_.Exception.Message
            }
            "错误：$($pair.Source)  $($_.Exception.Message)"
        }
    }
    New-Item -ItemType Directory -Force -Path (Split-Path $Report -Parent) | Out-Null
    $results | Export-Csv -LiteralPath $Report -NoTypeInformation -Encoding UTF8
    $movedBytes = 0L
    foreach ($row in ($results | Where-Object { $_.Status -eq '已转移' })) { $movedBytes += $row.Bytes }
    ''
    '汇总：' + (($results | Group-Object Status | ForEach-Object { "$($_.Name)=$($_.Count)" }) -join '，')
    '共转移 {0} GB，耗时 {1:N0} 秒' -f (Format-Gb $movedBytes), $stopwatch.Elapsed.TotalSeconds
    "报告：$Report"
    if (@($results | Where-Object { $_.Status -in '错误', '复制失败', '源已保留' }).Count -gt 0) { exit 1 }
}

function Invoke-Junction([string]$RepoDirectory, [string]$RealRoot, [string[]]$Names) {
    $realRootPath = ConvertTo-NormalPath $RealRoot
    $created = 0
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
        try {
            New-Item -ItemType Directory -Force -Path $real -ErrorAction Stop | Out-Null
            New-Item -ItemType Junction -Path $link -Target $real -ErrorAction Stop | Out-Null
        } catch {
            "创建失败：$link  $($_.Exception.Message)"
            continue
        }
        # 往返探针：经联接写入的文件必须出现在真实目录里，才说明数据确实落在了目标卷。
        $probeName = '.junction-probe-' + [Guid]::NewGuid().ToString('N')
        $probe = Join-Path $link $probeName
        Set-Content -LiteralPath $probe -Value 'probe'
        $landed = Test-Path -LiteralPath (Join-Path $real $probeName)
        Remove-Item -LiteralPath $probe -Force
        $created++
        '已创建联接：{0}  ->  {1}   探针落在目标卷：{2}' -f $link, $real, $landed
    }
    "共创建 $created 个联接"
}

function Invoke-Unjunction([string]$RepoDirectory, [string]$RealRoot, [string[]]$Names) {
    # 只摘链接，不动数据。联接指向别处时拒绝：那不是本脚本建的，归属不明。
    $realRootPath = ConvertTo-NormalPath $RealRoot
    $removed = 0
    foreach ($name in $Names) {
        $link = Join-Path $RepoDirectory $name
        if (-not (Test-Path -LiteralPath $link)) { "不存在（无需处理）：$link"; continue }
        $item = Get-Item -LiteralPath $link -Force
        if ($item.LinkType -ne 'Junction') { "拒绝（不是联接，是真实目录）：$link"; continue }
        $target = Get-LinkTarget $link
        if ($realRootPath -and -not (Test-PathStartsWith $target $realRootPath)) { "拒绝（联接不指向 $realRootPath）：$link  ->  $target"; continue }
        try {
            # 非递归删除：只移除重解析点本身，目标目录里的内容不受影响。
            [System.IO.Directory]::Delete($link)
            $removed++
            "已移除联接（数据保留在 $target）：$link"
        } catch {
            "移除失败：$link  $($_.Exception.Message)"
        }
    }
    "共移除 $removed 个联接"
}

function Assert-PlainNames([string[]]$NameList) {
    # 目录名只能是单独一段：带分隔符或「..」的名字会让联接落到仓库之外。
    foreach ($name in $NameList) {
        if ($name -eq '..' -or $name -match '[\\/:]') { "拒绝：目录名只能是单独一段，收到「$name」"; exit 1 }
    }
}

switch ($Action) {
    'move' {
        if (-not $ListFile -or -not $ReportCsv) { 'move 需要 -ListFile 与 -ReportCsv'; exit 1 }
        Invoke-Move $ListFile $ReportCsv
    }
    'junction' {
        if (-not $Repo -or -not $DataRoot -or -not $Names) { 'junction 需要 -Repo、-DataRoot 与 -Names'; exit 1 }
        Assert-PlainNames @(Split-PathList $Names)
        Invoke-Junction (ConvertTo-NormalPath $Repo) $DataRoot @(Split-PathList $Names)
    }
    'unjunction' {
        if (-not $Repo -or -not $Names) { 'unjunction 需要 -Repo 与 -Names'; exit 1 }
        Assert-PlainNames @(Split-PathList $Names)
        Invoke-Unjunction (ConvertTo-NormalPath $Repo) $DataRoot @(Split-PathList $Names)
    }
}
exit 0
