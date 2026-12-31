[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$statePath = Join-Path (Split-Path -Parent $PSScriptRoot) '.native-video/processes.json'
if (!(Test-Path -LiteralPath $statePath)) {
    Write-Host 'No managed native FlytBase instance is recorded.'
    return
}

$state = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
$processes = @($state.processes)
[array]::Reverse($processes)
foreach ($entry in $processes) {
    $process = Get-Process -Id $entry.id -ErrorAction SilentlyContinue
    if (!$process -or $process.ProcessName -ne $entry.name -or
        $process.StartTime.ToUniversalTime().Ticks -ne $entry.started) {
        continue
    }
    # Terminate the managed trees, including npm's dev servers and MediaMTX's FFmpeg publishers.
    taskkill.exe /PID $process.Id /T /F
    if ($LASTEXITCODE -ne 0 -and (Get-Process -Id $entry.id -ErrorAction SilentlyContinue)) {
        throw "Could not stop $($entry.name) (PID $($entry.id))."
    }
}
Remove-Item -LiteralPath $statePath
