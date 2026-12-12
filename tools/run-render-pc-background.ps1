# Keeps the BloxStash app (http://127.0.0.1:5177), the video worker and the render agent running in the background,
# with no windows. Safe to run again at any time: anything already running is left alone (no second copy).
# Started at Windows sign-in by the "BloxStash Render PC" Startup shortcut (tools\install-render-pc-startup.ps1).
# Logs: video-engine\logs\background-app.log and background-agent.log. Stop it with stop-render-pc-background.bat.
$ErrorActionPreference = 'Continue'
$Root = Split-Path -Parent $PSScriptRoot
$Logs = Join-Path $Root 'video-engine\logs'
New-Item -ItemType Directory -Force -Path $Logs | Out-Null
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { exit 1 }

function Test-Up($url) { try { (Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 3).StatusCode -eq 200 } catch { $false } }
function Running($pattern) { [bool](Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match $pattern }) }
function Start-Hidden($args0, $log) {
  $p = Start-Process -FilePath $node -ArgumentList $args0 -WorkingDirectory $Root -WindowStyle Hidden -PassThru `
    -RedirectStandardOutput (Join-Path $Logs "$log.log") -RedirectStandardError (Join-Path $Logs "$log.err.log")
  $p.Id
}

# one loop: if the app or the agent ever stops (crash, sleep, update), it is started again
while ($true) {
  if (-not (Test-Up 'http://127.0.0.1:5177/') -and -not (Running 'vite[\\/]bin[\\/]vite\.js')) {
    Start-Hidden @('node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '5177') 'background-app' | Out-Null
  }
  if (-not (Running 'local-worker[\\/]render-pc\.js')) {
    Start-Hidden @('local-worker/render-pc.js') 'background-agent' | Out-Null
  }
  Start-Sleep -Seconds 30
}
