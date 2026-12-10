# BloxStash: real voice + word-timing test with the engine's Python (writes to video-engine\voice-test, nothing else).
$root = Split-Path -Parent $PSScriptRoot
$py = Join-Path $root 'video-engine\.venv\Scripts\python.exe'
$dir = Join-Path $root 'video-engine\voice-test'
New-Item -ItemType Directory -Force (Join-Path $dir 'story\voice') | Out-Null
Set-Content -Encoding utf8 (Join-Path $dir 'story\script.txt') "In this town, everyone gets one block of land.`nMilo wants to build a tower, and his sister wants a garden."
$env:PYTHONIOENCODING = 'utf-8'; $env:PYTHONUTF8 = '1'
Push-Location $dir
& $py (Join-Path $root 'local-worker\py\tts_project.py') am_puck 1.3 'story\voice\voice.wav' --script 'story\script.txt'
Write-Host "tts exit: $LASTEXITCODE"
Get-ChildItem 'story\voice' | ForEach-Object { Write-Host "file $($_.Name) $($_.Length) bytes" }
& $py -c "import soundfile as sf; i=sf.info('story/voice/voice.wav'); print('voice.wav', round(i.duration,2), 's', i.samplerate, 'Hz', i.channels, 'ch')"
$t = if (Test-Path 'story\voice\voice_t.wav') { 'story\voice\voice_t.wav' } else { 'story\voice\voice.wav' }
& $py (Join-Path $root 'local-worker\py\words_project.py') --audio $t --script 'story\script.txt' --out 'story\voice\words.json' --prompt 'Milo'
Write-Host "words exit: $LASTEXITCODE"
& $py -c "import json; w=json.load(open('story/voice/words.json')); print('words', len(w), 'first', w[0], 'last', w[-1])"
Pop-Location
Write-Host 'VOICE TEST DONE'
