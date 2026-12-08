# 带护栏地删除「可再生」目录（构建产物、包管理器缓存等删了会自动重建的东西）。
# 默认只演练，加 -Apply 才真正删除。
#
# 四道护栏：
#   1. 路径必须位于 -AllowRoot 之内，且目标本身不能是链接
#   2. 目标自己不能是仓库（含裸仓库）或仓库元数据，里面不能有仓库、子仓库或工作树；
#      位于仓库内时不能有被 git 跟踪的文件；git 报错、状态没法确认时同样拒绝
#   3. 删除前登记树内全部链接，并记下每个「树外目标」在删除前是否存在
#   4. 删除只用 cmd 的 rd /s /q：它删除链接本身而不跟进（实测绝对目录联接、相对符号链接、
#      嵌套联接三种情况下，被指向的目录都完好）。PowerShell 5.1 的 Remove-Item -Recurse
#      对链接的处理不可靠，不要拿它删可能含链接的树。路径经 Remove-TreeWithRd 加引号后传入，
#      目录名里的 & ; = , 不会再被 cmd 当成连接符或分隔符。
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

    # git 核查：目标自己是仓库（含裸仓库）、里面有仓库或子仓库、工作树，或者位于仓库内且含有
    # 被跟踪的文件，都不能当「可再生」删掉。不在仓库里、也没有仓库标记的目录是否可再生，由调用方判断。
    # 两步：先看树里有没有仓库标记（.git 条目，以及 HEAD、objects、refs 齐全的目录），
    # 再从目标目录里问 git——只在父目录里查不够：允许根目录下直接放着一个个仓库时，目标自己就是仓库；
    # 裸仓库和 .git 目录里没有名为 .git 的条目，只能靠内容和 git 认出来。
    $gitErrors = 0L
    # 不要再套 @()：公共函数已经把列表作为单个对象返回，套上去会变成「只含一个列表的数组」，
    # 空列表也会被数成 1 处。
    $gitMarks = Get-TreeGitMarks $path ([ref]$gitErrors)
    $tracked = @()
    $gitState = '不在仓库内'
    $ignored = $false
    $refusal = ''
    if ($gitErrors -gt 0) {
        $refusal = '目录未能完整读取，确认不了里面有没有仓库'
    } elseif ($gitMarks.Count -gt 0) {
        $refusal = '目标自己是仓库（含裸仓库），或里面有仓库、子仓库、工作树'
    } elseif (-not (Get-Command git -ErrorAction SilentlyContinue)) {
        $refusal = '找不到 git，没法核查目标是不是仓库'
    } else {
        # 只用 git 的「是不是」问答，不拿它打印的路径与目标比对：经盘符映射（subst）访问时，
        # 它打印的是真实路径，与目标路径对不上，裸仓库就会被漏过去。
        $inside = & git -C $path rev-parse --is-inside-work-tree 2>$null
        if ($LASTEXITCODE -ne 0) {
            # 报的不是「不是仓库」而是别的错（例如目录归属不符）时，状态没法确认，同样拒绝。
            $detail = (& git -C $path rev-parse --is-inside-work-tree 2>&1 | ForEach-Object { [string]$_ }) -join ' '
            if ($detail -notmatch 'not a git repository') { $refusal = "git 状态无法确认：$detail" }
        } elseif ("$inside".Trim() -eq 'true') {
            $gitState = '位于仓库内'
            $tracked = @(& git -C $path ls-files -- . 2>$null | ForEach-Object { [string]$_ } | Where-Object { $_ })
            if ($LASTEXITCODE -ne 0) { $refusal = 'git 状态无法确认：读取被跟踪的文件失败' }
            & git -C $path check-ignore -q -- . 2>$null
            if ($LASTEXITCODE -eq 0) { $ignored = $true }
        } else {
            # git 认得这个目录，它却不在任何工作树里：它是裸仓库，或是某个仓库元数据的一部分。
            $refusal = '目标是裸仓库，或仓库元数据的一部分'
        }
    }
    '  git：目标内的仓库标记 {0} 处；{1}，被跟踪文件 {2} 个，被忽略={3}' -f $gitMarks.Count, $gitState, $tracked.Count, $ignored
    if ($gitMarks.Count -gt 0) { $gitMarks | Select-Object -First 5 | ForEach-Object { "    $_" } }
    if ($refusal) { "  拒绝：$refusal"; $refusedCount++; continue }
    if ($tracked.Count -gt 0) { '  拒绝：含有被 git 跟踪的文件'; $refusedCount++; continue }
    if ($stats.Errors -gt 0 -or $links.Errors -gt 0 -or @($links.Links | Where-Object { -not $_.Target }).Count -gt 0) {
        '  拒绝：目录或链接目标未能完整读取'
        $refusedCount++
        continue
    }
    if ($path -match '[%"]') { '  拒绝：路径带 % 或双引号，不能安全地交给 rd'; $refusedCount++; continue }
    # 以上检查都只读，演练与执行给出同样的结论；从这里开始才分演练与执行。
    if (-not $Apply) { '  （演练，未删除）'; continue }

    # rd 会摘掉联接而不跟进，遇到删不掉的残留直接报告。
    $missingBefore = @($outside | Where-Object { -not $_.Exists })
    try {
        $deleteExit = Remove-TreeWithRd $path
    } catch {
        "  拒绝：$($_.Exception.Message)"
        $refusedCount++
        continue
    }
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
