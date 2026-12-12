# Undo of install-render-pc-startup.ps1: removes the Startup shortcut and stops the background launcher, the app and
# the render agent that it started (only processes of this BloxStash folder; running renders are interrupted and can be resumed).
$Root = Split-Path -Parent $PSScriptRoot
$Link = Join-Path ([Environment]::GetFolderPath('Startup')) 'BloxStash Render PC.lnk'
if (Test-Path $Link) { Remove-Item $Link; Write-Host 'Startup shortcut removed.' } else { Write-Host 'No startup shortcut found.' }
Get-CimInstance Win32_Process | Where-Object {
  ($_.Name -eq 'powershell.exe' -and $_.CommandLine -match 'run-render-pc-background') -or
  ($_.Name -eq 'node.exe' -and $_.CommandLine -match 'render-pc\.js|local-worker[\\/]agent\.js|local-worker[\\/]server\.js') -or
  ($_.Name -eq 'node.exe' -and $_.CommandLine -match 'vite[\\/]bin[\\/]vite\.js' -and $_.CommandLine -match '5177')
} | ForEach-Object { taskkill /PID $_.ProcessId /T /F | Out-Null; Write-Host "Stopped process $($_.ProcessId)" }
