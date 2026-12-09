# Stops only what start-bloxstash started: the worker is stopped cleanly first (a running render is saved as
# interrupted and can be resumed), then the BloxStash window's process tree. The recorded process is checked first:
# it must be the BloxStash window (powershell running tools\run-app-window.ps1); anything else is never touched.
$Root = $PSScriptRoot
$PidFile = Join-Path $Root 'video-engine\.launcher.pid'
if (-not (Test-Path $PidFile)) { Write-Host 'BloxStash was not started by start-bloxstash (no launcher record): nothing stopped.'; exit 0 }
$raw = (Get-Content $PidFile -Raw).Trim()
$id = 0
if (-not [int]::TryParse($raw, [ref]$id) -or $id -le 4) { Write-Host "The launcher record is invalid ('$raw'): nothing stopped. Close the BloxStash window yourself."; Remove-Item $PidFile; exit 1 }
$win = Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction SilentlyContinue
if (-not $win -or $win.Name -ne 'powershell.exe' -or $win.CommandLine -notmatch 'run-app-window\.ps1') {
  Write-Host "Process $id is not the BloxStash window (already closed, or the number now belongs to another program): nothing stopped."
  Remove-Item $PidFile; exit 0
}
try { Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:5177/__bx/worker/stop' -Headers @{ 'X-BloxStash' = '1' } -TimeoutSec 20 | Out-Null; Write-Host 'Video worker stopped cleanly.' } catch { Write-Host "Worker stop request failed ($($_.Exception.Message)); stopping the BloxStash window's processes." }
taskkill /PID $id /T /F | Out-Null
Remove-Item $PidFile
Write-Host 'BloxStash stopped.'
