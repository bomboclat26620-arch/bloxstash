# Project version of roblox-reels scripts/words.py (faster-whisper word times aligned to the script's own spelling):
# same alignment algorithm; the recogniser hint is the project's own names (--prompt) instead of hat-town's, the
# script and words.json are UTF-8, and the input/output paths are arguments.
#   python words_project.py [--audio story/voice/voice_t.wav] [--prompt "Milo, Nova, town hall."] [--model small.en]
import json, re, difflib, argparse
from faster_whisper import WhisperModel
ap = argparse.ArgumentParser()
ap.add_argument('--audio', default='story/voice/voice_t.wav'); ap.add_argument('--script', default='story/script.txt')
ap.add_argument('--out', default='story/voice/words.json'); ap.add_argument('--prompt', default=''); ap.add_argument('--model', default='small.en')
a = ap.parse_args()
m = WhisperModel(a.model, device='cpu', compute_type='int8')
# Decode with ffmpeg and pass samples: faster-whisper's own decoder breaks with some PyAV versions
# (roblox-in-this-town references/pipeline.md section 7).
import subprocess, numpy as np
pcm = subprocess.run(['ffmpeg', '-v', 'error', '-i', a.audio, '-f', 's16le', '-ac', '1', '-ar', '16000', '-'], capture_output=True, check=True).stdout
audio = np.frombuffer(pcm, np.int16).astype(np.float32) / 32768.0
segs, _ = m.transcribe(audio, word_timestamps=True, initial_prompt=a.prompt or None)
hw = [w for s in segs for w in s.words]
lines = [l.strip() for l in open(a.script, encoding='utf-8') if l.strip()]
sw = []
for li, l in enumerate(lines):
    for t in l.split():
        sw.append((t, li))
norm = lambda s: re.sub(r"[^a-z0-9']", "", s.lower())
A = [norm(w) for w, _ in sw]; B = [norm(w.word) for w in hw]
sm = difflib.SequenceMatcher(a=A, b=B, autojunk=False)
times = [None] * len(A)
for tag, i1, i2, j1, j2 in sm.get_opcodes():
    if tag == 'equal' or (tag == 'replace' and i2 - i1 == j2 - j1):
        for k in range(i2 - i1):
            times[i1 + k] = (hw[j1 + k].start, hw[j1 + k].end)
    elif tag == 'replace':
        s, e = hw[j1].start, hw[j2 - 1].end
        n = i2 - i1
        for k in range(n):
            times[i1 + k] = (s + (e - s) * k / n, s + (e - s) * (k + 1) / n)
matched = sum(1 for t in times if t is not None)
for i, t in enumerate(times):
    if t is None:
        p = next((times[j][1] for j in range(i - 1, -1, -1) if times[j]), 0.0)
        q = next((times[j][0] for j in range(i + 1, len(times)) if times[j]), p + 0.3)
        times[i] = (p, min(q, p + 0.3))
out = [{"w": w, "line": li, "s": round(t[0], 3), "e": round(t[1], 3)} for (w, li), t in zip(sw, times)]
json.dump(out, open(a.out, 'w', encoding='utf-8'), indent=0)
print(json.dumps({"words": len(out), "matched": matched, "match": round(matched / max(1, len(out)), 3),
                  "lines": [{"i": li, "s": [o for o in out if o['line'] == li][0]['s'], "e": [o for o in out if o['line'] == li][-1]['e']} for li in range(len(lines))],
                  "whisper": " ".join(w.word.strip() for w in hw)}))
# Leave without the interpreter teardown: on Windows CTranslate2 can crash (0xC0000005) while unloading the
# model after the work is done, which made a finished step look failed.
import os as _os, sys as _sys
_sys.stdout.flush(); _sys.stderr.flush()
_os._exit(0)
