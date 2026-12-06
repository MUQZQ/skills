param(
    [Parameter(Mandatory)][ValidateSet('windows','bind','preview','start','status','stop')][string]$Action,
    [Parameter(Mandatory)][string]$ControlDirectory,
    [string]$Window
)

$ErrorActionPreference = 'Stop'
$directory = (Resolve-Path -LiteralPath $ControlDirectory).Path
if (-not (Test-Path -LiteralPath (Join-Path $directory 'obs-control.lua') -PathType Leaf)) {
    throw '请使用本次独立录制实例的控制目录'
}
if ($Action -eq 'bind' -and [string]::IsNullOrWhiteSpace($Window)) {
    throw '绑定时必须提供 windows 返回的唯一完整值'
}

$id = [guid]::NewGuid().ToString('N')
$request = Join-Path $directory 'request.json'
$response = Join-Path $directory 'response.json'
$temporary = Join-Path $directory "$id.tmp"
$lock = [IO.File]::Open((Join-Path $directory 'request.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
try {
    $payload = @{ id = $id; action = $Action.ToLowerInvariant(); window = $Window } | ConvertTo-Json -Compress
    [IO.File]::WriteAllText($temporary, $payload)
    [IO.File]::Move($temporary, $request, $true)
    $clock = [Diagnostics.Stopwatch]::StartNew()
    while ($clock.Elapsed.TotalSeconds -lt 25) {
        if (Test-Path -LiteralPath $response) {
            try {
                $result = [IO.File]::ReadAllText($response) | ConvertFrom-Json
            } catch [IO.IOException], [System.Management.Automation.RuntimeException] {
                Start-Sleep -Milliseconds 200
                continue
            }
            if ($result.id -eq $id) {
                if ($result.status -ne 'ok') { throw $result.detail }
                if ($Action -in @('stop','preview')) {
                    if (-not $result.detail -or -not (Test-Path -LiteralPath $result.detail -PathType Leaf)) {
                        throw 'OBS 回报完成，但输出文件不可读'
                    }
                    $file = Get-Item -LiteralPath $result.detail
                    if ($file.Length -le 0) { throw 'OBS 输出文件为空' }
                    $file
                } else {
                    $result.detail
                }
                return
            }
        }
        Start-Sleep -Milliseconds 200
    }
    throw "OBS 未在 25 秒内确认 $Action，请查看本次独立实例的日志与状态"
} finally {
    $lock.Dispose()
    if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary }
}

