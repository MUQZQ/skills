# 列出或清空指定盘的回收站。默认只列出占用，加 -Purge 才清空。
#
# 清空分两步。先走系统接口 Clear-RecycleBin；它不认识「孤儿文件」（只有数据、没有 $I 登记记录，
# 回收站界面里也看不到），遇到时会报「找不到文件」并半途中止。随后对本技能自己列出的剩余项
# 直接删除：孤儿数据（体积达到 -MinOrphanBytes 的）和悬空的登记记录。
# desktop.ini 永不触碰，范围限定在指定盘的回收站目录内。
#
# 清空前先用 inventory.ps1 -BinDrive 看清原路径：被删的目录里可能藏着未推送的分支。
#
# 用法：
#   recycle-bin.ps1 -Drive C              列出各回收站目录的占用
#   recycle-bin.ps1 -Drive 'C,D' -Purge   清空
#   仅供测试：-BinRoot <目录> 指向一个模拟的回收站目录。指定后不走系统接口，只执行孤儿条目清理，
#   这样清理逻辑可以在临时目录里被自动测试，而不必动真实回收站。
param(
    [Parameter(Mandatory = $true)][string]$Drive,
    [switch]$Purge,
    [int64]$MinOrphanBytes = 1GB,
    [string]$BinRoot
)

. (Join-Path $PSScriptRoot 'common.ps1')
Set-Utf8Output
Enable-DotNetLongPath

function Get-BinSize([string]$BinRoot) {
    $errors = 0L
    $bytes = 0L
    $files = 0L
    if (Test-Path -LiteralPath $BinRoot) {
        foreach ($pair in (Get-TreeFiles $BinRoot ([ref]$errors))) { $bytes += $pair.Value; $files++ }
    }
    return @{ Bytes = $bytes; Files = $files; Errors = $errors }
}

function Remove-BinLeftovers([string]$SidDir, [int64]$MinimumBytes) {
    # 只处理三类：没有对应数据的 $I 记录、没有对应记录的 $R 数据、名字不符合任何规则的孤儿条目。
    # 小于阈值的孤儿保留并列出，避免为了几 KB 去动来历不明的东西。
    # 过程提示一律走 Write-Host：输出流里只能有最后的返回值，否则调用方拿到的是
    # 「提示文字 + 哈希表」拼成的数组，取 .Bytes 会失败。
    $removedBytes = 0L
    $removedCount = 0
    $failedCount = 0
    $keptCount = 0
    $items = @(Get-ChildItem -LiteralPath $SidDir -Force -ErrorAction SilentlyContinue)
    $dataNames = @{}
    $recordNames = @{}
    foreach ($item in $items) {
        # 数据可能是文件也可能是目录（被删的文件夹），两者都要登记，否则对应记录会被误判为悬空。
        if ($item.Name.StartsWith('$R')) { $dataNames[$item.Name] = $true }
        if (-not $item.PSIsContainer -and $item.Name.StartsWith('$I')) { $recordNames[$item.Name] = $true }
    }
    foreach ($item in $items) {
        if ($item.Name -eq 'desktop.ini') { continue }
        $kind = ''
        $bytes = 0L
        $isDirectory = $item.PSIsContainer
        if ($isDirectory) {
            # 被删的文件夹在回收站里是一个 $R 目录；没有对应记录的同样是孤儿。
            if ($item.Name.StartsWith('$R') -and -not $recordNames.ContainsKey('$I' + $item.Name.Substring(2))) {
                $bytes = (Get-TreeStats $item.FullName).Bytes
                if ($bytes -ge $MinimumBytes) { $kind = '孤儿数据目录' }
            }
        } elseif ($item.Name.StartsWith('$I')) {
            if (-not $dataNames.ContainsKey('$R' + $item.Name.Substring(2))) { $kind = '悬空登记记录' }
        } elseif ($item.Name.StartsWith('$R')) {
            if (-not $recordNames.ContainsKey('$I' + $item.Name.Substring(2)) -and $item.Length -ge $MinimumBytes) { $kind = '孤儿数据文件'; $bytes = $item.Length }
        } elseif ($item.Length -ge $MinimumBytes) {
            $kind = '孤儿文件'
            $bytes = $item.Length
        }
        if (-not $kind) {
            # 系统接口清空后还留着的，多半是被占用或来历不明，原样保留并报告。
            $keptCount++
            Write-Host "  保留：$($item.Name)"
            continue
        }
        try {
            if ($isDirectory) {
                # 被删目录里可能带链接，用 rd 删除：只删链接本身，不跟进。
                & cmd.exe /c rd /s /q $item.FullName
                if (Test-Path -LiteralPath $item.FullName) { throw '目录仍然存在（可能有文件被占用）' }
            } else {
                Remove-Item -LiteralPath $item.FullName -Force -ErrorAction Stop
            }
            $removedCount++
            $removedBytes += $bytes
            Write-Host ('  已删除（{0}）：{1}  {2:N2} GB' -f $kind, $item.Name, ($bytes / 1GB))
        } catch {
            $failedCount++
            Write-Host ("  删除失败（{0}）：{1}  {2}" -f $kind, $item.Name, $_.Exception.Message)
        }
    }
    return @{ Bytes = $removedBytes; Removed = $removedCount; Failed = $failedCount; Kept = $keptCount }
}

$totalRemoved = 0L
$totalFailed = 0
foreach ($rawLetter in (Split-PathList $Drive)) {
    $letter = $rawLetter.TrimEnd(':').ToUpperInvariant()
    if ($letter -notmatch '^[A-Z]$') { "忽略无效盘符：$rawLetter"; continue }
    # 单引号：$Recycle 必须保持字面量。局部变量不能叫 $BinRoot：PowerShell 变量名不区分
    # 大小写，那会与同名参数变成同一个变量，参数在这里被覆盖后 -BinRoot 就形同虚设，
    # 脚本会去清真实回收站。
    $binDirectory = $letter + ':\$Recycle.Bin'
    if ($BinRoot) { $binDirectory = ConvertTo-NormalPath $BinRoot }
    $before = Get-BinSize $binDirectory
    '盘 {0}：回收站当前 {1} GB / {2} 个文件{3}' -f $letter, (Format-Gb $before.Bytes), $before.Files, $(if ($before.Errors -gt 0) { "（读不到 $($before.Errors) 项）" } else { '' })
    if (-not $Purge) { continue }
    if ($before.Bytes -eq 0) { '  是空的，无需处理'; continue }
    if (-not (Test-Path -LiteralPath $binDirectory)) { continue }

    if (-not $BinRoot) {
        try {
            Clear-RecycleBin -DriveLetter $letter -Force -ErrorAction Stop
            '  系统接口：已清空'
        } catch {
            # 多半是因为存在孤儿条目；剩余项由下面的直接删除接手，所以这里不算失败。
            "  系统接口未完成：$($_.Exception.Message)（存在孤儿条目时常见，下面直接处理剩余项）"
        }
    }
    foreach ($sidDir in (Get-ChildItem -LiteralPath $binDirectory -Force -Directory -ErrorAction SilentlyContinue)) {
        $result = Remove-BinLeftovers $sidDir.FullName $MinOrphanBytes
        $totalRemoved += $result.Bytes
        $totalFailed += $result.Failed
    }
    $after = Get-BinSize $binDirectory
    '  清空后：{0} GB / {1} 个文件' -f (Format-Gb $after.Bytes), $after.Files
}

if ($Purge) {
    "直接删除的孤儿条目共 $(Format-Gb $totalRemoved) GB；失败 $totalFailed 项"
    if ($totalFailed -gt 0) { exit 1 }
}
exit 0
