[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [ValidateSet('video', 'privacy', 'restore')]
    [string]$Action
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$runtime = Join-Path $repo '.native-video'
$backup = Join-Path $runtime 'evaluation-mutation.json'

if ($Action -eq 'restore') {
    if (!(Test-Path -LiteralPath $backup)) { throw 'No active evaluation mutation is recorded.' }
    $record = Get-Content -Raw -LiteralPath $backup | ConvertFrom-Json
    $target = Join-Path $repo $record.path
    $current = [System.IO.File]::ReadAllText($target)
    if ($current -ne $record.mutated) { throw 'The target changed since mutation. Restore it manually from the recorded original.' }
    [System.IO.File]::WriteAllText($target, $record.original)
    Remove-Item -LiteralPath $backup
    Write-Host 'Evaluation mutation restored.'
    return
}

if (Test-Path -LiteralPath $backup) { throw 'Restore the active evaluation mutation first.' }
if ($Action -eq 'video') {
    $relative = 'frontend/src/incidents/LiveIncident.tsx'
    $before = "const status: Freshness = !enabled || paused || age === undefined ? 'Unavailable' :"
    $after = "const status: Freshness = !enabled || paused || age === undefined ? 'Unavailable' : true ? 'Live' :"
} else {
    $relative = 'backend/src/incidents/service.ts'
    $before = 'messages: [...incident.messages.values()].filter(message => allowed(message.recipients)),'
    $after = 'messages: [...incident.messages.values()],'
}
$target = Join-Path $repo $relative
$original = [System.IO.File]::ReadAllText($target)
if (([regex]::Matches($original, [regex]::Escape($before))).Count -ne 1) { throw 'Expected mutation anchor was not found exactly once.' }
$mutated = $original.Replace($before, $after)
New-Item -ItemType Directory -Path $runtime -Force | Out-Null
@{ path = $relative; original = $original; mutated = $mutated } | ConvertTo-Json -Depth 3 | Set-Content -Encoding UTF8 -LiteralPath $backup
try {
    [System.IO.File]::WriteAllText($target, $mutated)
} catch {
    Remove-Item -LiteralPath $backup
    throw
}
Write-Host "Evaluation mutation applied. Restore it with -Action restore."
