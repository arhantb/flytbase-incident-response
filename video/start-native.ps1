[CmdletBinding()]
param(
    [string]$MediaMtx,
    [string]$FFmpeg,
    [string]$IncidentData
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$runtime = Join-Path $repo '.native-video'
$statePath = Join-Path $runtime 'processes.json'

function Resolve-Executable($explicitPath, $name, $bundledDirectory) {
    if ($explicitPath) {
        return (Resolve-Path -LiteralPath $explicitPath).Path
    }
    $command = Get-Command $name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($command) {
        return $command.Source
    }
    $localCopy = Get-ChildItem -LiteralPath (Join-Path $runtime $bundledDirectory) -Filter $name -File -Recurse -ErrorAction SilentlyContinue |
        Select-Object -First 1
    if ($localCopy) {
        return $localCopy.FullName
    }
    throw "Cannot find $name. See video/README.md for setup."
}

function Wait-ForStartup($process, $description, [scriptblock]$ready) {
    $deadline = (Get-Date).AddSeconds(45)
    do {
        $process.Refresh()
        if ($process.HasExited) {
            throw "$description exited during startup. See $runtime for logs."
        }
        if (& $ready) {
            return
        }
        Start-Sleep -Milliseconds 500
    } while ((Get-Date) -lt $deadline)
    throw "Timed out waiting for $description. See $runtime for logs."
}

function Read-LocalApi($url) {
    try {
        Invoke-RestMethod -Uri $url -TimeoutSec 2
    } catch {
        return $null
    }
}

function Start-ManagedProcess($name, $file, $arguments, $directory) {
    $process = Start-Process -FilePath $file -ArgumentList $arguments -WorkingDirectory $directory -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput (Join-Path $runtime "$name.log") -RedirectStandardError (Join-Path $runtime "$name.err.log")
    $script:processes += [pscustomobject]@{
        id = $process.Id
        started = $process.StartTime.ToUniversalTime().Ticks
        name = $process.ProcessName
    }
    @{ processes = $script:processes } | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath $statePath
    return $process
}

if (Test-Path -LiteralPath $statePath) {
    throw 'A native startup record exists. Run video/stop-native.ps1 before starting again.'
}
if (!(Test-Path -LiteralPath (Join-Path $repo 'node_modules/.bin/vite.cmd'))) {
    throw 'Run npm.cmd ci from the repository root first.'
}
foreach ($port in 4000, 4100, 8189, 8554, 8889, 9997) {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $client.Connect('127.0.0.1', $port)
    } catch [System.Net.Sockets.SocketException] {
        continue
    } finally {
        $client.Dispose()
    }
    throw "Port $port is occupied. Free it before starting native video."
}

$mediaExe = Resolve-Executable $MediaMtx 'mediamtx.exe' 'mediamtx'
$ffmpegExe = Resolve-Executable $FFmpeg 'ffmpeg.exe' 'ffmpeg'
$clips = foreach ($index in 1..4) {
    $clip = "samples/sample-$index.mp4"
    if (!(Test-Path -LiteralPath (Join-Path $PSScriptRoot $clip) -PathType Leaf)) {
        throw "Missing bundled clip $clip."
    }
    $clip
}

New-Item -ItemType Directory -Force -Path $runtime | Out-Null
$keyPath = Join-Path $runtime 'incident-owner.key'
if (!(Test-Path -LiteralPath $keyPath)) {
    $random = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $bytes = New-Object byte[] 32
        $random.GetBytes($bytes)
        [Convert]::ToBase64String($bytes) | Set-Content -LiteralPath $keyPath
    } finally {
        $random.Dispose()
    }
}
if (!$IncidentData) { $IncidentData = Join-Path $runtime 'incidents.jsonl' }

$settings = @{
    Path = "$(Split-Path -Parent $ffmpegExe);$env:Path"
    MTX_APIADDRESS = '127.0.0.1:9997'
    MTX_RTSPADDRESS = '127.0.0.1:8554'
    MTX_WEBRTCADDRESS = '127.0.0.1:8889'
    MTX_WEBRTCLOCALUDPADDRESS = '127.0.0.1:8189'
    MTX_WEBRTCLOCALTCPADDRESS = '127.0.0.1:8189'
    MTX_MOQ = 'false'
    VIDEO_API_URL = 'http://127.0.0.1:9997'
    VIDEO_RTSP_INTERNAL = 'rtsp://127.0.0.1:8554'
    VIDEO_WHEP_PUBLIC_URL = 'http://127.0.0.1:8889'
    VIDEO_SAMPLE_FILES = ($clips -join ',')
    VIDEO_AUTOSTART = 'true'
    BACKEND_HOST = '127.0.0.1'
    BACKEND_URL = 'http://127.0.0.1:4000'
    INCIDENT_DATA = [System.IO.Path]::GetFullPath($IncidentData)
    INCIDENT_OWNER_KEY = (Get-Content -LiteralPath $keyPath -Raw).Trim()
}

$processes = @()
$previousSettings = @{}
try {
    foreach ($key in $settings.Keys) {
        $previousSettings[$key] = [Environment]::GetEnvironmentVariable($key, 'Process')
        [Environment]::SetEnvironmentVariable($key, $settings[$key], 'Process')
    }
    $media = Start-ManagedProcess 'mediamtx' $mediaExe 'mediamtx.yml' $PSScriptRoot
    Wait-ForStartup $media 'MediaMTX API' {
        $null -ne (Read-LocalApi 'http://127.0.0.1:9997/v3/paths/list')
    }

    $app = Start-ManagedProcess 'app' $env:ComSpec '/d /c npm.cmd run dev' $repo
    $appLog = Join-Path $runtime 'app.log'
    Wait-ForStartup $app 'FlytBase and its video publishers' {
        $health = Read-LocalApi 'http://127.0.0.1:4000/api/health'
        if ($health.simulator -ne 'connected' -or $health.video -ne 'up') {
            return $false
        }
        $paths = Read-LocalApi 'http://127.0.0.1:9997/v3/paths/list'
        $devices = Read-LocalApi 'http://127.0.0.1:4000/api/devices'
        $droneIds = @($devices.devices | Where-Object { $_.type -eq 'drone' } | ForEach-Object { $_.id })
        $ready = @($paths.items | Where-Object { $_.ready -and $_.name -in $droneIds })
        $droneIds.Count -gt 0 -and $ready.Count -eq $droneIds.Count -and (Select-String -LiteralPath $appLog -Pattern 'http://localhost:\d+/' -Quiet)
    }
    $vite = Select-String -LiteralPath $appLog -Pattern '\bLocal:.*(http://localhost:\d+/)' | Select-Object -Last 1
    if ($vite) { Write-Host "Cockpit $($vite.Matches[0].Groups[1].Value)" }
    Write-Host 'Control panel http://localhost:4000/dashboard'
    Write-Host "Logs $runtime"
} catch {
    if (Test-Path -LiteralPath $statePath) {
        & (Join-Path $PSScriptRoot 'stop-native.ps1')
    }
    throw
} finally {
    foreach ($key in $previousSettings.Keys) {
        [Environment]::SetEnvironmentVariable($key, $previousSettings[$key], 'Process')
    }
}
