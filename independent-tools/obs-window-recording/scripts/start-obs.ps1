param(
    [Parameter(Mandatory)][string]$ObsExe,
    [Parameter(Mandatory)][string]$WorkDirectory,
    [Parameter(Mandatory)][string]$OriginalDirectory
)

$ErrorActionPreference = 'Stop'
$installedExe = Get-Item -LiteralPath $ObsExe
if ($installedExe.Name -ine 'obs64.exe' -or $installedExe.PSIsContainer) {
    throw '请指定 OBS Studio 的 obs64.exe'
}
$installedRoot = $installedExe.Directory.Parent.Parent.FullName
$portableRoot = [IO.Path]::GetFullPath($WorkDirectory)
if (Test-Path -LiteralPath $portableRoot) {
    throw '请为本次录制指定尚不存在的独立 OBS 目录'
}
New-Item -ItemType Directory -Path $portableRoot | Out-Null
foreach ($folder in @('bin', 'data', 'obs-plugins', 'core')) {
    if ($folder -eq 'core' -and -not (Test-Path -LiteralPath (Join-Path $installedRoot $folder))) { continue }
    & robocopy (Join-Path $installedRoot $folder) (Join-Path $portableRoot $folder) /E /R:1 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "复制 OBS $folder 失败，退出码 $LASTEXITCODE" }
}

$config = Join-Path $portableRoot 'config/obs-studio'
$control = Join-Path $portableRoot 'control'
$sceneDirectory = Join-Path $config 'basic/scenes'
$networkConfig = Join-Path $config 'plugin_config/obs-websocket'
$profile = Join-Path $config 'basic/profiles/ccs-window-recording'
$originals = [IO.Path]::GetFullPath($OriginalDirectory)
New-Item -ItemType Directory -Path $control, $sceneDirectory, $networkConfig, $profile, $originals -Force | Out-Null
$script = Join-Path $control 'obs-control.lua'
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'obs-control.lua') -Destination $script
[IO.File]::WriteAllText((Join-Path $networkConfig 'config.json'), '{"first_load":false,"server_enabled":false}')

$sceneName = 'CCS Window Recording'
$scene = @{
    name = $sceneName
    current_scene = $sceneName
    current_program_scene = $sceneName
    sources = @(@{ id = 'scene'; versioned_id = 'scene'; name = $sceneName; settings = @{ items = @() } })
    scene_order = @(@{ name = $sceneName })
    modules = @{ 'scripts-tool' = @(@{ path = $script.Replace('\','/'); settings = @{} }) }
}
[IO.File]::WriteAllText((Join-Path $sceneDirectory 'ccs-window-recording.json'), ($scene | ConvertTo-Json -Depth 8))

$userSettings = @"
[General]
FirstRun=true
[Basic]
Profile=ccs-window-recording
ProfileDir=ccs-window-recording
SceneCollection=CCS Window Recording
SceneCollectionFile=ccs-window-recording.json
"@
$profileSettings = @"
[General]
Name=ccs-window-recording
[Output]
Mode=Simple
[SimpleOutput]
FilePath=$($originals.Replace('\','/'))
RecFormat2=mkv
RecQuality=Small
RecEncoder=x264
[Video]
BaseCX=1920
BaseCY=1080
OutputCX=1920
OutputCY=1080
FPSType=0
FPSCommon=30
"@
[IO.File]::WriteAllText((Join-Path $config 'user.ini'), $userSettings + [Environment]::NewLine)
[IO.File]::WriteAllText((Join-Path $profile 'basic.ini'), $profileSettings + [Environment]::NewLine)

$exe = Join-Path $portableRoot 'bin/64bit/obs64.exe'
$process = Start-Process -FilePath $exe -WorkingDirectory (Split-Path -Parent $exe) `
    -ArgumentList '--portable', '--multi', '--disable-updater', '--minimize-to-tray', '--disable-missing-files-check' `
    -WindowStyle Hidden -PassThru
[pscustomobject]@{ ControlDirectory = $control; ProcessId = $process.Id; LogDirectory = (Join-Path $config 'logs') } | ConvertTo-Json

