# BloxStash: check the engine's Python from a normal terminal (prints what the video worker would see).
$root = Split-Path -Parent $PSScriptRoot
$venvPy = Join-Path $root 'video-engine\.venv\Scripts\python.exe'
Write-Host "venv python: $venvPy  exists=$(Test-Path $venvPy)"
& $venvPy -c "import sys,platform; print('venv ->', sys.version.split()[0], platform.architecture()[0], sys.base_prefix)"
Write-Host "exit code: $LASTEXITCODE"
$cfg = Get-Content (Join-Path $root 'video-engine\.venv\pyvenv.cfg') | Select-String '^home'
Write-Host "pyvenv.cfg $cfg"
$home312 = ($cfg -split '=', 2)[1].Trim()
Write-Host "base python exists: $(Test-Path (Join-Path $home312 'python.exe'))"
Get-ChildItem env: | Where-Object { $_.Name -match '^(PY|VIRTUAL|CONDA|UV_|__PYVENV)' } | ForEach-Object { Write-Host "env $($_.Name)=$($_.Value)" }
Write-Host "APPDATA=$env:APPDATA"
& $venvPy -c "import importlib, json; mods=['kokoro','faster_whisper','soundfile','numpy','scipy','PIL','misaki','torch']; out={}
for m in mods:
    try: importlib.import_module(m); out[m]='ok'
    except Exception as e: out[m]='FAIL '+type(e).__name__+': '+str(e)[:80]
print('packages', json.dumps(out))"
