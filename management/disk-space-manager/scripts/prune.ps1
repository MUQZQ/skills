# 带护栏地删除「可再生」目录（构建产物、包管理器缓存等删了会自动重建的东西）。
# 默认只演练，加 -Apply 才真正删除。
#
# 四道护栏：
#   1. 路径必须位于 -AllowRoot 之内，且目标本身不能是链接
#   2. 目录里不能有被 git 跟踪的文件（在父目录里用 git ls-files 判断）
#   3. 删除前登记树内全部链接，并记下每个「树外目标」在删除前是否存在
#   4. 删除只用 cmd 的 rd /s /q：它删除链接本身而不跟进（实测绝对目录联接、相对符号链接、
#      嵌套联接三种情况下，被指向的目录都完好）。PowerShell 5.1 的 Remove-Item -Recurse
#      对链接的处理不可靠，不要拿它删可能含链接的树。
# 删除后逐个核对树外目标：删除前就不存在的是「原本悬空」，删除后才不见的才是事故。
#
# 用法：
#   prune.ps1 -AllowRoot <允许根目录> -Paths <目录>[,...]           只演练
#   prune.ps1 -AllowRoot <允许根目录> -Paths <目录>[,...] -Apply    执行
param(
    [Parameter(Mandatory = $true)][string]$AllowRoot,
    [Parameter(Mandatory = $true)][string]$Paths,
    [switch]$Apply
)

. (Join-Path $PSScriptRoot 'common.ps1')
Set-Utf8Output
Enable-DotNetLongPath

$root = Resolve-FullDiskPath $AllowRoot
if (-not (Test-Path -LiteralPath $root -PathType Container) -or -not (Test-PlainDiskPath $root)) {
    "拒绝：允许根目录不存在或经过重解析点：$root"
    exit 1
}
$removedBytes = 0L
$removedCount = 0
$refusedCount = 0
$failedCount = 0
$newlyMissingCount = 0
$danglingBeforeCount = 0

foreach ($rawPath in (Split-PathList $Paths)) {
    try {
        $path = Resolve-FullDiskPath $rawPath
    } catch {
        "拒绝：$($_.Exception.Message)"
        $refusedCount++
        continue
    }
    ''
    "目标：$path"
    if (-not (Test-PathStartsWith $path $root)) { '  拒绝：不在允许根目录之内'; $refusedCount++; continue }
    if (-not (Test-Path -LiteralPath $path -PathType Container)) { '  不存在（已删除？）'; continue }
    if (-not (Test-PlainDiskPath $path)) {
        '  拒绝：目标或其上级是重解析点。需要处理实际目录时，请直接对实际路径操作'
        $refusedCount++
        continue
    }

    $stats = Get-TreeStats $path
    $links = Get-TreeLinksClassified $path
    $outside = @($links.Links | Where-Object { -not $_.IsInside })
    '  体积 {0} GB / {1} 个文件；链接 {2} 个（指向树外 {3} 个）；读不到 {4} 项' -f (Format-Gb $stats.Bytes), $stats.Files, $links.Links.Count, $outside.Count, $stats.Errors

    # git 核查只在位于仓库之内时才有意义；不在仓库里的目录是否可再生，由调用方判断。
    $parent = Split-Path $path -Parent
    $leaf = Split-Path $path -Leaf
    $tracked = @()
    $inRepo = $false
    $ignored = $false
    & git -C $parent rev-parse --is-inside-work-tree 2>$null | Out-Null
    if ($LASTEXITCODE -eq 0) {
        $inRepo = $true
        $tracked = @(& git -C $parent ls-files -- $leaf 2>&1 | ForEach-Object { [string]$_ } | Where-Object { $_ })
        & git -C $parent check-ignore -q -- $leaf 2>$null
        if ($LASTEXITCODE -eq 0) { $ignored = $true }
    }
    "  git：位于仓库内=$inRepo，被跟踪文件 $($tracked.Count) 个，被忽略=$ignored"

    if (-not $Apply) { '  （演练，未删除）'; continue }
    if ($tracked.Count -gt 0) { '  拒绝：含有被 git 跟踪的文件'; $refusedCount++; continue }

    if ($stats.Errors -gt 0 -or $links.Errors -gt 0 -or @($links.Links | Where-Object { -not $_.Target }).Count -gt 0) {
        '  拒绝：目录或链接目标未能完整读取'
        $refusedCount++
        continue
    }
    if ($path -match '[&|<>^%()!\r\n]') {
        '  拒绝：路径含 cmd 控制字符'
        $refusedCount++
        continue
    }
    # Windows PowerShell 5.1 的 .NET 递归删除遇到悬空联接可能报参数错误。
    # rd 会摘掉联接，遇到删不掉的残留直接报告。
    $missingBefore = @($outside | Where-Object { -not $_.Exists })
    & cmd.exe /d /v:off /c rd /s /q $path
    $deleteExit = $LASTEXITCODE
    $newlyMissing = @($outside | Where-Object { $_.Exists -and -not (Test-Path -LiteralPath $_.Target) })
    $danglingBeforeCount += $missingBefore.Count
    if ($newlyMissing.Count -gt 0) {
        $newlyMissingCount += $newlyMissing.Count
        "  警告：$($newlyMissing.Count) 个树外目标在删除后不见了（删除前存在）"
        $newlyMissing | Select-Object -First 5 | ForEach-Object { "    $($_.Link)  ->  $($_.Target)" }
        break
    }
    if ($deleteExit -ne 0 -or (Test-Path -LiteralPath $path)) {
        "  失败：删除未完成，rd 退出码 $deleteExit"
        $failedCount++
        continue
    }
    $removedBytes += $stats.Bytes
    $removedCount++
    "  已删除（$(Format-Gb $stats.Bytes) GB）"
    if ($outside.Count -gt 0) {
        $note = ''
        if ($missingBefore.Count -gt 0) { $note = "（其中 $($missingBefore.Count) 个在删除前就不存在，原本悬空）" }
        "  树外目标 $($outside.Count) 个均完好$note"
    }
}

''
'汇总：删除 {0} 个目录共 {1} GB；拒绝 {2} 个；失败 {3} 个；树外目标新增丢失 {4} 处' -f $removedCount, (Format-Gb $removedBytes), $refusedCount, $failedCount, $newlyMissingCount
if ($newlyMissingCount -gt 0 -or $failedCount -gt 0) { exit 1 }
exit 0
