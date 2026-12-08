# 列出或清空指定盘的回收站。默认只列出占用，加 -Purge 才清空。
#
# 清空分两步。先走系统接口 Clear-RecycleBin；它不认识「孤儿文件」（只有数据、没有 $I 登记记录，
# 回收站界面里也看不到），遇到时会报「找不到文件」并半途中止。随后对本技能自己列出的剩余项
# 直接删除：孤儿数据（体积达到 -MinOrphanBytes 的）和悬空的登记记录。孤儿清掉之后再请系统接口
# 收尾一次；仍有残留就计入失败，退出码非 0。
# desktop.ini 永不触碰，范围限定在指定盘的回收站目录内当前用户的目录下；别的用户的目录只列出、不处理。
# 回收站目录或当前用户的目录本身是链接时，这个盘整个不处理：列目录、算体积、删除都会落到链接另一头。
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

function Test-BinDirectoryPresent([string]$SidDirectory) {
    # 目录条目还在就算存在，哪怕它是悬空的联接：那种情况列不出条目，应当算读不到，不能算没有。
    # 系统接口清空后把用户目录一并删掉的情况才是真没有。
    return $null -ne (Get-Item -LiteralPath $SidDirectory -Force -ErrorAction SilentlyContinue)
}

function Get-BinEntries([string]$SidDirectory) {
    # 回收站的条目都直接放在用户目录下，数直接子项就知道是不是空的——不能只看体积：
    # 0 字节的孤儿文件和被删空的目录占着条目，体积却是 0。
    # 列不出条目等于没检查：错误数一起交回去，不能让列不出的目录被当成「空的」。
    if (-not (Test-BinDirectoryPresent $SidDirectory)) { return @{ Count = 0; Errors = 0 } }
    $listErrors = @()
    $items = @(Get-ChildItem -LiteralPath $SidDirectory -Force -ErrorVariable listErrors -ErrorAction SilentlyContinue | Where-Object { $_.Name -ne 'desktop.ini' })
    return @{ Count = $items.Count; Errors = $listErrors.Count }
}

function Remove-BinLeftovers([string]$SidDir, [int64]$MinimumBytes) {
    # 只处理三类：没有对应数据的 $I 记录、没有对应记录的 $R 数据、名字不符合任何规则的孤儿条目。
    # 小于阈值的孤儿保留并列出，避免为了几 KB 去动来历不明的东西。
    # 过程提示一律走 Write-Host：输出流里只能有最后的返回值，否则调用方拿到的是
    # 「提示文字 + 哈希表」拼成的数组，取 .Bytes 会失败。
    $removedBytes = 0L
    $removedCount = 0
    $keptCount = 0
    if (-not (Test-BinDirectoryPresent $SidDir)) { return @{ Bytes = $removedBytes; Removed = 0; Failed = 0; Kept = 0 } }
    $listErrors = @()
    $items = @(Get-ChildItem -LiteralPath $SidDir -Force -ErrorVariable listErrors -ErrorAction SilentlyContinue)
    # 列不出的条目等于没检查：计入失败，退出码才会非 0。
    $failedCount = $listErrors.Count
    if ($failedCount -gt 0) { Write-Host "  有 $failedCount 项读不到，未处理" }
    $dataNames = @{}
    $recordNames = @{}
    foreach ($item in $items) {
        # 数据可能是文件也可能是目录（被删的文件夹），两者都要登记，否则对应记录会被误判为悬空。
        if ($item.Name.StartsWith('$R')) { $dataNames[$item.Name] = $true }
        if (-not $item.PSIsContainer -and $item.Name.StartsWith('$I')) { $recordNames[$item.Name] = $true }
    }
    foreach ($item in $items) {
        if ($item.Name -eq 'desktop.ini') { continue }
        # 条目本身是链接时不按体积判断：跟进它的目标去统计，会凭别处的体积把它判成该删的大目录。
        if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
            $keptCount++
            Write-Host "  保留（链接）：$($item.Name)"
            continue
        }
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
                # 被删目录里可能带链接，用 rd 删除：只删链接本身，不跟进。路径由公共函数加引号后传入。
                $deleteExit = Remove-TreeWithRd $item.FullName
                if ($deleteExit -ne 0 -or (Test-Path -LiteralPath $item.FullName)) { throw "目录仍然存在（rd 退出码 $deleteExit，可能有文件被占用）" }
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
$invalidDrive = $false
# 回收站里每个用户一个以 SID 命名的目录。直接删除只对当前用户的目录做：别的用户的目录
# （包括已删除账户留下的）不归当前调用方，系统接口也不会碰它们。
$currentSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
foreach ($rawLetter in (Split-CommaList $Drive)) {
    $letter = $rawLetter.TrimEnd(':').ToUpperInvariant()
    # 盘符写错不能只是跳过：调用方会以为这个盘已经处理过。
    if ($letter -notmatch '^[A-Z]$') { "无效盘符：$rawLetter"; $invalidDrive = $true; continue }
    # 单引号：$Recycle 必须保持字面量。局部变量不能叫 $BinRoot：PowerShell 变量名不区分
    # 大小写，那会与同名参数变成同一个变量，参数在这里被覆盖后 -BinRoot 就形同虚设，
    # 脚本会去清真实回收站。
    $binDirectory = $letter + ':\$Recycle.Bin'
    if ($BinRoot) { $binDirectory = Resolve-FullDiskPath $BinRoot }
    # 回收站目录本身（或 -BinRoot 指定的目录及其上级）是链接时，里面的东西都在别处：
    # 统计、列目录、删除、系统接口一概不碰，这个盘记为没处理。
    if ((Test-BinDirectoryPresent $binDirectory) -and -not (Test-PlainDiskPath $binDirectory)) {
        "  回收站目录本身或其上级是链接，未跟进、未处理：$binDirectory"
        $totalFailed++
        continue
    }
    $before = Get-BinSize $binDirectory
    '盘 {0}：回收站当前 {1} GB / {2} 个文件{3}' -f $letter, (Format-Gb $before.Bytes), $before.Files, $(if ($before.Errors -gt 0) { "（读不到 $($before.Errors) 项）" } else { '' })
    if (-not $Purge) { continue }
    if (-not (Test-Path -LiteralPath $binDirectory)) { '  没有回收站目录，无需处理'; continue }
    $listErrors = @()
    $sidDirectories = @(Get-ChildItem -LiteralPath $binDirectory -Force -Directory -ErrorVariable listErrors -ErrorAction SilentlyContinue)
    if ($listErrors.Count -gt 0) { "  有 $($listErrors.Count) 项读不到，未处理"; $totalFailed += $listErrors.Count }
    $ownDirectories = New-Object System.Collections.Generic.List[string]
    $entryCount = 0L
    $unreadable = 0L
    $ownIsLink = $false
    foreach ($sidDirectory in $sidDirectories) {
        if ($sidDirectory.Name -ne $currentSid) { "  跳过（不是当前用户的回收站目录，未处理）：$($sidDirectory.Name)"; continue }
        # 只给条目查链接不够：当前用户的目录本身是联接时，列目录和删除都会跟进到它指向的地方
        # （实测删掉了别处的文件）。系统接口同样会经联接去删，所以这个盘整个不处理。
        if (($sidDirectory.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
            "  跳过（当前用户的回收站目录是链接，未处理）：$($sidDirectory.Name)"
            $totalFailed++
            $ownIsLink = $true
            continue
        }
        $ownDirectories.Add($sidDirectory.FullName)
        $entries = Get-BinEntries $sidDirectory.FullName
        $entryCount += $entries.Count
        $unreadable += $entries.Errors
    }
    if ($ownIsLink) { continue }
    # 空不空看条目数，不看体积。有读不到的条目时不能当成空的：照常往下走，
    # 下面的直接删除会再把读不到的项计成失败。
    if ($entryCount -eq 0 -and $unreadable -eq 0) { '  是空的，无需处理'; continue }

    if (-not $BinRoot) {
        try {
            Clear-RecycleBin -DriveLetter $letter -Force -ErrorAction Stop
            '  系统接口：已清空'
        } catch {
            # 多半是因为存在孤儿条目；剩余项由下面的直接删除接手，这里先不算失败。
            "  系统接口未完成：$($_.Exception.Message)（存在孤儿条目时常见，下面直接处理剩余项）"
        }
    }
    foreach ($sidDirectory in $ownDirectories) {
        $result = Remove-BinLeftovers $sidDirectory $MinOrphanBytes
        $totalRemoved += $result.Bytes
        $totalFailed += $result.Failed
    }
    if (-not $BinRoot) {
        # 系统接口遇到孤儿条目会半途中止，正常的成对条目也被留了下来。孤儿清掉之后再请它收尾一次；
        # 仍有残留就是真清不掉，计入失败。
        $remaining = 0L
        foreach ($sidDirectory in $ownDirectories) { $remaining += (Get-BinEntries $sidDirectory).Count }
        if ($remaining -gt 0) {
            try {
                Clear-RecycleBin -DriveLetter $letter -Force -ErrorAction Stop
                '  系统接口：剩余条目已清空'
            } catch {
                "  系统接口仍未完成：$($_.Exception.Message)"
            }
            $remaining = 0L
            foreach ($sidDirectory in $ownDirectories) { $remaining += (Get-BinEntries $sidDirectory).Count }
        }
        if ($remaining -gt 0) { "  仍有 $remaining 项未能清空"; $totalFailed++ }
    }
    $after = Get-BinSize $binDirectory
    '  清空后：{0} GB / {1} 个文件' -f (Format-Gb $after.Bytes), $after.Files
}

if ($Purge) {
    "直接删除的孤儿条目共 $(Format-Gb $totalRemoved) GB；失败 $totalFailed 项"
}
if ($invalidDrive -or $totalFailed -gt 0) { exit 1 }
exit 0
