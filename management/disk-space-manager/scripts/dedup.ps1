# 目录去重：删掉「重复目录」里与「保留目录」内容完全相同的文件。分两步，默认必须显式选 -Action。
#
# 判定标准：文件名相同、大小相同、SHA256 相同，三者同时满足才算重复。按内容而不是按路径匹配，
# 所以换了子目录存放的副本也能找到；同名同大小但内容不同的文件一律保留——移动硬盘上的旧资料
# 可能有静默损坏，宁可多留，不可错删。
#
#   plan   只读：计算哈希并写出计划文件（每一行都记着保留侧的路径，可以逐条复核）
#   apply  按计划复核实际路径、大小和两侧 SHA256，再逐条删除并写结果日志。
# 两步分开是为了让计划先被复核；机械盘上全量哈希很慢，plan 可以放心放后台跑。
#
# 用法：
#   dedup.ps1 -Action plan  -DupRoot <重复目录> -RefRoots <保留目录>[,...] -PlanCsv <计划.csv> [-SummaryTxt <摘要.txt>]
#   dedup.ps1 -Action apply -DupRoot <重复目录> -RefRoots <保留目录>[,...] -PlanCsv <计划.csv> -ResultLog <结果.log>
[CmdletBinding(DefaultParameterSetName = 'Plan')]
param(
    [Parameter(Mandatory = $true, Position = 0)][ValidateSet('plan', 'apply')][string]$Action,
    [Parameter(Mandatory = $true)][string]$DupRoot,
    [Parameter(Mandatory = $true)][string]$RefRoots,
    [Parameter(Mandatory = $true)][string]$PlanCsv,
    [Parameter(ParameterSetName = 'Plan')][string]$SummaryTxt,
    [Parameter(ParameterSetName = 'Apply', Mandatory = $true)][string]$ResultLog
)

. (Join-Path $PSScriptRoot 'common.ps1')
Set-Utf8Output
Enable-DotNetLongPath

function New-SizeIndex {
    # 大小 -> 文件名（小写） -> 路径列表。先用大小和文件名筛，绝大多数文件一次哈希都不用算。
    return New-Object 'System.Collections.Generic.Dictionary[long,System.Collections.Generic.Dictionary[string,System.Collections.Generic.List[string]]]'
}

function Add-SizeIndex($Index, [string]$FilePath, [long]$Length) {
    $leaf = [System.IO.Path]::GetFileName($FilePath).ToLowerInvariant()
    $byName = $null
    if (-not $Index.TryGetValue($Length, [ref]$byName)) {
        $byName = New-Object 'System.Collections.Generic.Dictionary[string,System.Collections.Generic.List[string]]' ([System.StringComparer]::OrdinalIgnoreCase)
        $Index.Add($Length, $byName)
    }
    $paths = $null
    if (-not $byName.TryGetValue($leaf, [ref]$paths)) {
        $paths = New-Object 'System.Collections.Generic.List[string]'
        $byName.Add($leaf, $paths)
    }
    $paths.Add($FilePath)
}

function Get-OrderedCandidates($Paths, [string]$RelativePath) {
    # 同相对路径的副本优先当作「保留侧」：对应关系稳定，报告里容易解释。
    $suffix = '\' + $RelativePath
    $same = New-Object 'System.Collections.Generic.List[string]'
    $other = New-Object 'System.Collections.Generic.List[string]'
    foreach ($candidate in $Paths) {
        if ($candidate.EndsWith($suffix, [System.StringComparison]::OrdinalIgnoreCase)) { $same.Add($candidate) } else { $other.Add($candidate) }
    }
    $same.Sort([System.StringComparer]::OrdinalIgnoreCase)
    $other.Sort([System.StringComparer]::OrdinalIgnoreCase)
    $same.AddRange($other)
    return $same
}

function Invoke-Plan([string]$DupDirectory, [string[]]$KeepRoots, [string]$PlanFile, [string]$SummaryFile) {
    $stopwatch = [System.Diagnostics.Stopwatch]::StartNew()
    $index = New-SizeIndex
    $indexErrors = 0L
    $indexCount = 0L
    foreach ($keepRoot in $KeepRoots) {
        $errors = 0L
        $files = Get-TreeFiles $keepRoot ([ref]$errors)
        $indexErrors += $errors
        foreach ($pair in $files) { Add-SizeIndex $index $pair.Key $pair.Value; $indexCount++ }
    }
    '保留目录索引完成：{0} 个文件，{1} 种大小，读不到 {2} 项，耗时 {3:N0} 秒' -f $indexCount, $index.Count, $indexErrors, $stopwatch.Elapsed.TotalSeconds

    $dupErrors = 0L
    $candidates = Get-TreeFiles $DupDirectory ([ref]$dupErrors)
    '重复目录：{0} 个文件，读不到 {1} 项' -f $candidates.Count, $dupErrors

    $plan = New-Object System.Collections.Generic.List[object]
    $hashCache = New-Object 'System.Collections.Generic.Dictionary[string,string]' ([System.StringComparer]::OrdinalIgnoreCase)
    $duplicateCount = 0; $duplicateBytes = 0L
    $differCount = 0; $differBytes = 0L
    $noCandidateCount = 0; $noCandidateBytes = 0L
    $errorCount = 0
    $processedBytes = 0L
    $nextReport = 4GB
    $processed = 0
    foreach ($pair in $candidates) {
        $processed++
        $path = $pair.Key
        $length = $pair.Value
        $leaf = [System.IO.Path]::GetFileName($path).ToLowerInvariant()
        $byName = $null
        if (-not $index.TryGetValue($length, [ref]$byName) -or -not $byName.ContainsKey($leaf)) {
            $noCandidateCount++
            $noCandidateBytes += $length
            continue
        }
        $relative = Get-RelativePathBelow $path $DupDirectory
        $ordered = Get-OrderedCandidates $byName[$leaf] $relative
        $hash = ''
        try { $hash = Get-Sha256 $path } catch { $errorCount++; "哈希失败（保留）：$path  $($_.Exception.Message)"; continue }
        $keptPath = $null
        # 保留侧算不出哈希的候选数。有候选没法比对时，这个文件既不能算重复，也不能算「内容不同」。
        $unhashed = 0
        foreach ($candidate in $ordered) {
            $candidateHash = $null
            if (-not $hashCache.TryGetValue($candidate, [ref]$candidateHash)) {
                try { $candidateHash = Get-Sha256 $candidate } catch { "哈希失败（保留侧，不影响保留）：$candidate  $($_.Exception.Message)" }
                if ($null -ne $candidateHash) { $hashCache.Add($candidate, $candidateHash) } else { $unhashed++ }
            }
            if ($candidateHash -eq $hash) { $keptPath = $candidate; break }
        }
        if ($null -ne $keptPath) {
            $duplicateCount++
            $duplicateBytes += $length
            $plan.Add([pscustomobject]@{ TempPath = $path; RefPath = $keptPath; Size = $length; SHA256 = $hash })
        } elseif ($unhashed -gt 0) {
            # 每个文件只记一次失败，并且不与「内容不同」重复计入：四类相加才等于重复目录的文件总数。
            $errorCount++
        } else {
            $differCount++
            $differBytes += $length
        }
        $processedBytes += $length
        if ($processedBytes -ge $nextReport) {
            '进度：{0}/{1} 个文件，已确认重复 {2} GB，耗时 {3:N0} 秒' -f $processed, $candidates.Count, (Format-Gb $duplicateBytes), $stopwatch.Elapsed.TotalSeconds
            $nextReport += 4GB
        }
    }
    $plan | Export-Csv -LiteralPath $PlanFile -NoTypeInformation -Encoding UTF8

    $totalBytes = 0L
    foreach ($pair in $candidates) { $totalBytes += $pair.Value }
    # 每一行都加括号：-f 的优先级低于逗号，不括起来一个格式化表达式会把后面几行当成自己的参数。
    $summary = @(
        ('重复目录            = ' + $DupDirectory),
        ('保留目录            = ' + ($KeepRoots -join ' | ')),
        ('重复目录合计        = {0} 个文件，{1} GB' -f $candidates.Count, (Format-Gb $totalBytes)),
        ('重复（可删除）      = {0} 个文件，{1} GB' -f $duplicateCount, (Format-Gb $duplicateBytes)),
        ('同名同大小但内容不同（保留）= {0} 个文件，{1} GB' -f $differCount, (Format-Gb $differBytes)),
        ('保留目录里没有对应项（保留）= {0} 个文件，{1} GB' -f $noCandidateCount, (Format-Gb $noCandidateBytes)),
        ('哈希/读取失败（保留）= {0}' -f $errorCount),
        ('计划文件            = ' + $PlanFile),
        ('耗时                = {0:N0} 秒' -f $stopwatch.Elapsed.TotalSeconds)
    )
    if ($SummaryFile) { $summary | Set-Content -LiteralPath $SummaryFile -Encoding UTF8 }
    $summary
}

function Remove-EmptyDirectories([string]$Root, [System.Collections.Generic.HashSet[string]]$Directories) {
    # 只核对本批删过文件的目录及其上级。原本就空的旁支不在去重范围内。
    $removed = 0
    foreach ($directory in ($Directories | Sort-Object Length -Descending)) {
        try {
            if ((Test-PathStartsWith $directory $Root) -and (Test-Path -LiteralPath $directory -PathType Container) -and (Test-PlainDiskPath $directory) -and
                [System.IO.Directory]::GetFileSystemEntries($directory).Length -eq 0) {
                [System.IO.Directory]::Delete($directory)
                $removed++
            }
        } catch {
            Write-Warning "空目录无法删除：$directory  $($_.Exception.Message)"
        }
    }
    return $removed
}

function Get-ApplySkipReason($Row, [string]$TempPath, [string]$RefPath, [long]$Size, [string]$DupDirectory, [string[]]$KeepRoots) {
    if (-not (Test-PathStartsWith $TempPath $DupDirectory)) { return '待删路径不在重复目录内' }
    if (@($KeepRoots | Where-Object { Test-PathStartsWith $RefPath $_ }).Count -eq 0) { return '保留侧路径不在保留目录内' }
    if ($Row.SHA256 -notmatch '^[0-9a-fA-F]{64}$' -or $Size -lt 0 -or
        [System.IO.Path]::GetFileName($TempPath) -ine [System.IO.Path]::GetFileName($RefPath)) { return '计划内的大小、哈希或文件名无效' }
    if (-not (Test-Path -LiteralPath $TempPath -PathType Leaf) -or -not (Test-Path -LiteralPath $RefPath -PathType Leaf)) { return '待删侧或保留侧文件已不存在' }
    if (-not (Test-PlainDiskPath $TempPath) -or -not (Test-PlainDiskPath $RefPath)) { return '文件或其上级是重解析点' }
    if ((Get-Item -LiteralPath $TempPath -Force -ErrorAction Stop).Length -ne $Size -or
        (Get-Item -LiteralPath $RefPath -Force -ErrorAction Stop).Length -ne $Size) { return '待删侧或保留侧大小已变' }
    if ((Get-Sha256 $TempPath) -ne $Row.SHA256 -or (Get-Sha256 $RefPath) -ne $Row.SHA256) { return '待删侧或保留侧的 SHA256 已变' }
    return ''
}

function Invoke-Apply([string]$DupDirectory, [string[]]$KeepRoots, [string]$PlanFile, [string]$LogFile) {
    $ErrorActionPreference = 'Stop'
    if (-not (Test-Path -LiteralPath $PlanFile)) { "计划文件不存在：$PlanFile"; exit 1 }
    $rows = @(Import-Csv -LiteralPath $PlanFile -Encoding UTF8)
    $logPath = Resolve-FullDiskPath $LogFile
    $logDirectory = [System.IO.Path]::GetDirectoryName($logPath)
    if (-not (Test-PlainDiskPath $logDirectory)) { throw "结果日志的目录经过重解析点：$logDirectory" }
    if (@((@($DupDirectory) + $KeepRoots) | Where-Object { Test-PathWithin $logPath $_ }).Count -gt 0) {
        '结果日志必须放在去重目录和保留目录之外'
        exit 1
    }
    $logStream = [System.IO.File]::Open($logPath, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::Read)
    $log = [System.IO.StreamWriter]::new($logStream, [System.Text.UTF8Encoding]::new($true))
    $log.AutoFlush = $true
    try {
        Invoke-ApplyRows $DupDirectory $KeepRoots $PlanFile $rows $log
    } finally {
        $log.Dispose()
    }
    "日志：$logPath"
}

function Invoke-ApplyRows([string]$DupDirectory, [string[]]$KeepRoots, [string]$PlanFile, [object[]]$Rows, [System.IO.StreamWriter]$Log) {
    $Log.WriteLine("去重执行记录  $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')")
    $Log.WriteLine("重复目录：$DupDirectory")
    $Log.WriteLine("保留目录：$($KeepRoots -join ' | ')")
    $Log.WriteLine("计划文件：$PlanFile")
    $deletedCount = 0; $deletedBytes = 0L
    $skippedCount = 0
    $failedCount = 0
    $touched = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    foreach ($row in $rows) {
        $tempPath = [string]$row.TempPath
        try {
            $tempPath = Resolve-FullDiskPath $tempPath
            $refPath = Resolve-FullDiskPath ([string]$row.RefPath)
            $size = -1L
            if (-not [long]::TryParse([string]$row.Size, [ref]$size)) { $size = -1L }
            $skipReason = Get-ApplySkipReason $row $tempPath $refPath $size $DupDirectory $KeepRoots
            if ($skipReason) {
                $skippedCount++
                $Log.WriteLine("跳过`t$skipReason`t$tempPath")
                continue
            }
            [System.IO.File]::Delete($tempPath)
        } catch {
            $failedCount++
            $Log.WriteLine("失败`t$tempPath`t$($_.Exception.Message)")
            continue
        }
        $deletedCount++
        $deletedBytes += $size
        $Log.WriteLine("已删除`t$tempPath`t保留于 $refPath`tSHA256 $($row.SHA256)")
        for ($directory = [System.IO.Path]::GetDirectoryName($tempPath); (Test-PathStartsWith $directory $DupDirectory); $directory = [System.IO.Path]::GetDirectoryName($directory)) {
            [void]$touched.Add($directory)
        }
    }
    $removedDirs = Remove-EmptyDirectories $DupDirectory $touched
    $summary = "共 $($Rows.Count) 条；删除 $deletedCount 条（$(Format-Gb $deletedBytes) GB）；跳过 $skippedCount 条；失败 $failedCount 条；清掉的空目录 $removedDirs 个"
    $Log.WriteLine($summary)
    $summary
    if ($failedCount -gt 0) { exit 1 }
}

try {
    $dupDirectory = Resolve-FullDiskPath $DupRoot
    $keepRootList = @(Split-PathList $RefRoots | ForEach-Object { Resolve-FullDiskPath $_ })
    if ($keepRootList.Count -eq 0) { throw '至少需要一个保留目录' }
    if (-not (Test-Path -LiteralPath $dupDirectory -PathType Container) -or -not (Test-PlainDiskPath $dupDirectory)) { throw "重复目录不存在或经过重解析点：$dupDirectory" }
    foreach ($keepRoot in $keepRootList) {
        if (-not (Test-Path -LiteralPath $keepRoot -PathType Container) -or -not (Test-PlainDiskPath $keepRoot)) { throw "保留目录不存在或经过重解析点：$keepRoot" }
        if ((Test-PathWithin $dupDirectory $keepRoot) -or (Test-PathWithin $keepRoot $dupDirectory)) { throw "保留目录与重复目录重叠：$keepRoot" }
    }
} catch {
    "拒绝：$($_.Exception.Message)"
    exit 1
}

if ($Action -eq 'plan') {
    Invoke-Plan $dupDirectory $keepRootList $PlanCsv $SummaryTxt
} else {
    Invoke-Apply $dupDirectory $keepRootList $PlanCsv $ResultLog
}
exit 0
