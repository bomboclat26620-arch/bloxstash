# Makes the render PC start by itself every time you sign in to Windows (and starts it now).
# Adds ONE shortcut, "BloxStash Render PC", to your Startup folder. Remove it with: tools\remove-render-pc-startup.ps1
$Root = Split-Path -Parent $PSScriptRoot
$Startup = [Environment]::GetFolderPath('Startup')
$Link = Join-Path $Startup 'BloxStash Render PC.lnk'
$Script = Join-Path $PSScriptRoot 'run-render-pc-background.ps1'
$sh = New-Object -ComObject WScript.Shell
$s = $sh.CreateShortcut($Link)
$s.TargetPath = (Get-Command powershell.exe).Source
$s.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$Script`""
$s.WorkingDirectory = $Root
$s.WindowStyle = 7
$s.Description = 'Keeps the BloxStash app, video worker and render agent running in the background'
$s.Save()
Write-Host "Startup shortcut created: $Link"
# start it now unless a copy of the background launcher is already running
if (-not (Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'powershell.exe' -and $_.CommandLine -match 'run-render-pc-background' })) {
  Start-Process -FilePath (Get-Command powershell.exe).Source -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', $Script -WorkingDirectory $Root -WindowStyle Hidden
  Write-Host 'Render PC started in the background.'
} else { Write-Host 'Render PC background launcher is already running.' }
