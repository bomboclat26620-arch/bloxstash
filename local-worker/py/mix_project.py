# Project version of roblox-reels scripts/mix.py: the same synthesized SFX (pop, ding, thump, boing) and the same
# voice-activity ducking, driven by the plan's events (stickers, kicks, flash, quiet) instead of hat-town's fixed cue
# list, with the exact video length from the plan. Music is optional and only a file the user supplies (the bundled
# repository tracks have no license statement). Writes audio/mix_raw.wav and audio/cues.md; loudness is mastered to
# -14 LUFS afterwards by the pipeline (ffmpeg loudnorm, as build.sh does).
#   python mix_project.py --plan src/bx/plan.json [--music path.wav] [--voice-gain 1.0 --music-gain 0.55 --sfx-gain 0.5]
import json, argparse, numpy as np, soundfile as sf
from scipy.ndimage import maximum_filter1d, uniform_filter1d
ap = argparse.ArgumentParser()
ap.add_argument('--plan', default='src/bx/plan.json'); ap.add_argument('--voice', default='story/voice/voice_t.wav')
ap.add_argument('--music', default=''); ap.add_argument('--voice-gain', type=float, default=1.0)
ap.add_argument('--music-gain', type=float, default=0.55); ap.add_argument('--sfx-gain', type=float, default=0.5)
ap.add_argument('--fade', type=float, default=1.3)
a = ap.parse_args()
plan = json.load(open(a.plan, encoding='utf-8'))
SR, FPS, TOTAL = 48000, plan['fps'], plan['totalFrames']
N = int(TOTAL / FPS * SR)
fr = lambda f: int(f / FPS * SR)
def ld(p):
    y, sr = sf.read(p, always_2d=True)
    if sr != SR: raise SystemExit(f'{p}: expected {SR} Hz, got {sr}')
    return y
voice = ld(a.voice)[:, 0]
v = np.zeros(N); v[:min(N, len(voice))] = voice[:N]
t = lambda d: np.arange(int(d * SR)) / SR
def env(n, at=0.004, d=0.12):
    x = np.arange(n) / SR; return np.minimum(1, x / at) * np.exp(-x / d)
def pop():
    x = t(0.16); f = 900 * np.exp(-x * 9) + 380
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * env(len(x), 0.002, 0.05)
def ding(p=1320):
    x = t(0.6); return (np.sin(2*np.pi*p*x) + 0.4*np.sin(2*np.pi*p*2.01*x)) * env(len(x), 0.002, 0.18) * 0.6
def thump(p=70):
    x = t(0.45); f = p * (1 + 2 * np.exp(-x * 30)); return np.sin(2*np.pi*np.cumsum(f)/SR) * env(len(x), 0.002, 0.14) * 1.2
def boing():
    x = t(0.5); f = 220 + 160 * np.sin(2*np.pi*9*x) * np.exp(-x*5); return np.sin(2*np.pi*np.cumsum(f)/SR) * env(len(x), 0.003, 0.2) * 0.6
sfx = np.zeros((N, 2)); cues = []
def cue(name, f, sig, g=1.0):
    s = fr(f)
    if s >= N: return
    sig = np.stack([sig, sig], 1) if sig.ndim == 1 else sig
    e = min(N, s + len(sig)); sfx[s:e] += sig[:e - s] * g
    cues.append(f"{f:5d}  {f/FPS:6.2f}s  {name}")
for st in plan.get('stickers', []):
    txt = st['text']
    if txt == '???': cue('boing ???', st['at'], boing(), 0.6)
    elif txt == '!!!': cue('ding !!!', st['at'], ding(660), 0.5)
    elif txt.isdigit(): cue(f'ding {txt}', st['at'], ding(1320 if int(txt) < 10 else 990), 0.5)
    else: cue(f'pop {txt}', st['at'], pop(), 0.8)
for k in plan.get('kicks', []): cue('thump impact', k, thump(55), 0.9)
if plan.get('flash') is not None: cue('impact reveal', plan['flash'], thump(45), 1.0)
mix = np.stack([v, v], 1) * a.voice_gain + sfx * a.sfx_gain
if a.music:
    music = ld(a.music)
    m = np.zeros((N, 2)); reps = int(np.ceil(N / len(music)))
    m[:] = np.tile(music, (reps, 1))[:N, :2] if music.shape[1] >= 2 else np.tile(np.repeat(music, 2, 1), (reps, 1))[:N]
    vin = np.abs(v); k = int(0.25 * SR)
    act = uniform_filter1d(maximum_filter1d((vin > 0.02).astype(float), k), int(0.1 * SR))
    gain = 10 ** ((-7 - 6 * act) / 20)
    if plan.get('quiet'):
        q0, q1 = fr(plan['quiet'][0]), fr(plan['quiet'][1])
        ramp = np.ones(N); ramp[q0:q1] = 0
        ramp[max(0, q0 - fr(6)):q0] = np.linspace(1, 0, q0 - max(0, q0 - fr(6)))
        ramp[q1:min(N, q1 + fr(10))] = np.linspace(0, 1, min(N, q1 + fr(10)) - q1)
        gain *= ramp
    fade = np.ones(N); nf = int(a.fade * SR); fade[-nf:] = np.linspace(1, 0, nf)
    mix += m * (gain * fade)[:, None] * a.music_gain
    cues.append(f"music: {a.music} (ducked under the voice)")
sf.write('audio/mix_raw.wav', mix, SR)
open('audio/cues.md', 'w', encoding='utf-8').write("frame  time    event\n" + "\n".join(cues) + "\n")
print(json.dumps({"seconds": N / SR, "cues": len(cues)}))
