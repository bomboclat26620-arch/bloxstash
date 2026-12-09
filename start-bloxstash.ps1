# BloxStash launcher (Windows). Double-click start-bloxstash.bat, or run: npm start
# Starts the app (http://127.0.0.1:5177) in its own window; the app starts and watches the video worker itself.
# Nothing is exposed outside this PC (everything listens on 127.0.0.1 only).
# -NoBrowser: start (or restart) without opening a browser tab.
param([switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }
$Root = $PSScriptRoot
$PidFile = Join-Path $Root 'video-engine\.launcher.pid'
$App = 'http://127.0.0.1:5177/'
function Say($t, $c = 'Gray') { Write-Host $t -ForegroundColor $c }
function Get-Json($url, $timeout = 5) { try { Invoke-RestMethod -Uri $url -TimeoutSec $timeout } catch { $null } }
function Test-Up($url) { try { (Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 3).StatusCode -eq 200 } catch { $false } }

Say 'BloxStash launcher' 'Cyan'

# 1. Node.js
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) { Say 'Node.js is not installed. Install Node.js 22.5 or newer from https://nodejs.org, then run this again.' 'Red'; Read-Host 'Press Enter to close'; exit 1 }
$v = (& node -p "process.versions.node").Trim(); $maj, $min = $v.Split('.')[0..1] | % { [int]$_ }
if ($maj -lt 22 -or ($maj -eq 22 -and $min -lt 5)) { Say "Node.js $v is too old: BloxStash needs 22.5 or newer." 'Red'; Read-Host 'Press Enter to close'; exit 1 }
Say "Node.js $v ok"

# 2. Already running? Then do not start a second copy: just open it.
if (Test-Up $App) { Say 'BloxStash is already running.' 'Green'; if (-not $NoBrowser) { Start-Process $App }; exit 0 }

# 3. Dependencies
if (-not (Test-Path (Join-Path $Root 'node_modules\vite'))) {
  Say 'App packages are missing: running npm install (one time)...' 'Yellow'
  Push-Location $Root; npm install; $ok = $LASTEXITCODE -eq 0; Pop-Location
  if (-not $ok) { Say 'npm install failed: see the messages above.' 'Red'; Read-Host 'Press Enter to close'; exit 1 }
}
$warn = @()
if (-not (Test-Path (Join-Path $Root 'video-engine\node_modules\remotion'))) { $warn += 'Video engine packages missing (video-engine\node_modules): rendering will report this on the Settings page.' }
if (-not (Test-Path (Join-Path $Root 'video-engine\.venv\Scripts\python.exe'))) { $warn += 'Python voice environment missing (video-engine\.venv): voice and captions cannot run.' }
if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) { $warn += 'FFmpeg is not on PATH: videos cannot be encoded.' }
# 4. Environment: nothing is required to start; optional keys are only reported
if (-not (Test-Path (Join-Path $Root '.env.local'))) { Say 'No .env.local (optional): AI keys can be added in the app under Connect AI.' }
$warn | % { Say "Warning: $_" 'Yellow' }

# 5. Start the app in its own window (logs stay visible there); the app starts the worker.
$p = Start-Process powershell -ArgumentList '-NoExit', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path (Join-Path $Root 'tools') 'run-app-window.ps1') -WorkingDirectory $Root -PassThru
Start-Sleep 2
# the window's own process (Start-Process can hand back a short-lived launcher process on some systems)
$win = Get-CimInstance Win32_Process | ? { $_.Name -eq 'powershell.exe' -and $_.CommandLine -match 'run-app-window' } | Sort-Object CreationDate | Select-Object -Last 1
Set-Content -Path $PidFile -Value $(if ($win) { $win.ProcessId } else { $p.Id })
Say "Started BloxStash window (process $($p.Id)). Waiting for the app..."

# 6. Wait for the frontend, then for the worker health check
$t0 = Get-Date
while (-not (Test-Up $App)) {
  if (((Get-Date) - $t0).TotalSeconds -gt 90) { Say 'The app did not answer within 90 s: check the BloxStash window for errors.' 'Red'; Read-Host 'Press Enter to close'; exit 1 }
  Start-Sleep -Milliseconds 700
}
Say "App ready: $App" 'Green'
$w = $null
for ($i = 0; $i -lt 60; $i++) {
  $s = Get-Json "${App}__bx/services" 30
  if ($s -and $s.worker.health -and $s.worker.health.status -in 'online', 'degraded') { $w = $s.worker; break }
  if ($s -and $s.worker.gaveUp) { $w = $s.worker; break }
  Start-Sleep 1
}
if ($w -and $w.health) {
  Say ("Video worker {0} (version {1}, pid {2})" -f $w.health.status.ToUpper(), $w.health.version, $w.health.pid) ($(if ($w.health.status -eq 'online') { 'Green' } else { 'Yellow' }))
  $w.health.checks.PSObject.Properties | % { Say ("  {0,-9} {1}  {2}" -f $_.Name, $(if ($_.Value.ok) { 'ok ' } else { 'BAD' }), $_.Value.detail) }
} else { Say ("Video worker is NOT online: {0}. The app still opens; Auto Post shows the reason and Start/Restart buttons." -f $(if ($w) { $w.error } else { 'no answer yet' })) 'Yellow' }

# 7. Open the app only now that it is ready
if (-not $NoBrowser) { Start-Process $App }
Say 'BloxStash is running. You can close this window; the BloxStash window keeps running.' 'Cyan'
