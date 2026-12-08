# Project version of roblox-reels scripts/tts.py (Kokoro, local): same pipeline and normalisation, but the longer
# pauses go after the lines the project names (--long-gaps) instead of hat-town's fixed lines 10 and 16, and the
# script is read as UTF-8 (Windows default encodings break curly quotes).
#   python tts_project.py <voice> <speed> <out.wav> [--long-gaps 10,16] [--lang a]
import sys, argparse, numpy as np, soundfile as sf
from kokoro import KPipeline
ap = argparse.ArgumentParser()
ap.add_argument('voice'); ap.add_argument('speed', type=float); ap.add_argument('out')
ap.add_argument('--long-gaps', default=''); ap.add_argument('--lang', default='a'); ap.add_argument('--script', default='story/script.txt')
a = ap.parse_args()
long_gaps = {int(x) for x in a.long_gaps.split(',') if x.strip().isdigit()}
lines = [l.strip() for l in open(a.script, encoding='utf-8') if l.strip()]
p = KPipeline(lang_code=a.lang)
sr = 24000; chunks = []
for i, l in enumerate(lines):
    for _, _, au in p(l, voice=a.voice, speed=a.speed):
        chunks.append(np.asarray(au))
    chunks.append(np.zeros(int(sr * (0.4 if i in long_gaps else 0.12))))
y = np.concatenate([np.zeros(int(sr * 0.05))] + chunks)
y = y / max(1e-6, np.abs(y).max()) * 0.89
sf.write(a.out, y, sr)
print(a.out, len(y) / sr)
