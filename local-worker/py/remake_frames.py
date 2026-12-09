"""Best-frame finder for Remake (any video: imported or a BlockViral render). numpy + Pillow + FFmpeg.

  remake_frames.py analyze <video> <outdir> [samples] [seed]
      -> outdir/analysis.json + outdir/cand-<ms>.jpg (top candidates, full resolution, real frames of the video)
  remake_frames.py grab <video> <seconds> <out.jpg>
      -> one exact frame at that time (for timeline scrubbing / manual choice)

Every candidate is decoded from the source video; nothing is drawn or generated. Scoring (documented in analysis.json):
  rejected: near-black / blown-out frames, flat or empty frames, blurry frames (bottom of the video's own sharpness
  range), frames within 0.25 s of a scene cut (transitions / cross-fades), frames whose detail sits at the very edge
  (subject cut off);
  score (0-100): clarity 25 (sharpness vs this video), contrast 15, colour 10, subject 25 (detail concentrated in the
  centre band, where a character stands), composition 15 (detail centre near the frame centre / thirds),
  shot importance 10 (settled shot: 0.6-3 s after a cut, so the action is established, not mid-transition).
"""
import json, os, subprocess, sys
import numpy as np
from PIL import Image

AW = 320  # analysis width (height keeps the aspect)


def probe(video):
    r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,r_frame_rate:format=duration", "-of", "json", video], capture_output=True, text=True)
    if r.returncode != 0:
        raise SystemExit("not a readable video: " + r.stderr[:200])
    j = json.loads(r.stdout)
    s = j["streams"][0]
    num, den = (s.get("r_frame_rate") or "30/1").split("/")
    return int(s["width"]), int(s["height"]), float(num) / max(1.0, float(den)), float(j["format"]["duration"])


def scene_cuts(video):
    r = subprocess.run(["ffmpeg", "-v", "info", "-i", video, "-vf", "scale=160:-2,select='gt(scene,0.32)',showinfo", "-an", "-f", "null", "-"], capture_output=True, text=True)
    cuts = []
    for line in r.stderr.splitlines():
        if "showinfo" in line and "pts_time:" in line:
            try:
                cuts.append(float(line.split("pts_time:")[1].split()[0]))
            except ValueError:
                pass
    return cuts


def frames_at(video, times, w, h):
    ah = int(round(AW * h / w / 2) * 2)
    out = []
    for t in times:
        r = subprocess.run(["ffmpeg", "-v", "error", "-ss", f"{t:.3f}", "-i", video, "-frames:v", "1", "-vf", f"scale={AW}:{ah}:flags=area", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True)
        b = r.stdout
        if len(b) >= AW * ah * 3:
            out.append((t, np.frombuffer(b[:AW * ah * 3], np.uint8).reshape(ah, AW, 3)))
    return out


def metrics(rgb):
    a = rgb.astype(np.float32)
    g = a[..., 0] * 0.299 + a[..., 1] * 0.587 + a[..., 2] * 0.114
    lap = (-4 * g[1:-1, 1:-1] + g[:-2, 1:-1] + g[2:, 1:-1] + g[1:-1, :-2] + g[1:-1, 2:])
    rg = a[..., 0] - a[..., 1]
    yb = 0.5 * (a[..., 0] + a[..., 1]) - a[..., 2]
    colour = float(np.sqrt(rg.std() ** 2 + yb.std() ** 2) + 0.3 * np.sqrt(rg.mean() ** 2 + yb.mean() ** 2))
    gx = np.abs(np.diff(g, axis=1))[:-1, :]
    gy = np.abs(np.diff(g, axis=0))[:, :-1]
    gr = gx + gy
    H, W = gr.shape
    whole = gr.mean() + 1e-6
    centre = gr[int(H * .15):int(H * .85), int(W * .2):int(W * .8)].mean() / whole
    edge = max(gr[:, :int(W * .06)].mean(), gr[:, int(W * .94):].mean()) / whole
    cols, rows = gr.mean(axis=0), gr.mean(axis=1)
    cx = float((cols * np.arange(W)).sum() / (cols.sum() + 1e-6) / W)
    cy = float((rows * np.arange(H)).sum() / (rows.sum() + 1e-6) / H)
    return {"mean": float(g.mean()), "std": float(g.std()), "sharp": float(lap.var()), "colour": colour, "centre": float(centre), "edge": float(edge), "detail": float(whole), "cx": cx, "cy": cy}


def analyze(video, outdir, samples=48, seed=0):
    os.makedirs(outdir, exist_ok=True)
    w, h, fps, dur = probe(video)
    if dur < 1:
        raise SystemExit("video shorter than one second")
    cuts = scene_cuts(video)
    n = max(12, min(120, int(samples)))
    lo, hi = dur * 0.03, dur * 0.97
    off = (seed % 7) / 7.0
    times = [lo + (hi - lo) * ((i + 0.5 + off * 0.9) / n) for i in range(n)]
    got = frames_at(video, times, w, h)
    if not got:
        raise SystemExit("no frames could be decoded")
    ms = [(t, metrics(f)) for t, f in got]
    sharp = sorted(m["sharp"] for _, m in ms)
    s_lo, s_hi = sharp[int(len(sharp) * 0.2)], sharp[-1] + 1e-6
    rows = []
    for t, m in ms:
        why = []
        if m["mean"] < 28: why.append("too dark (near-black)")
        if m["mean"] > 238: why.append("blown out")
        if m["std"] < 14 or m["detail"] < 2.0: why.append("flat / empty frame")
        if m["sharp"] < s_lo * 0.6: why.append("blurry or motion-blurred")
        near = [c for c in cuts if abs(c - t) < 0.25]
        if near: why.append("transition (scene cut at %.2f s)" % near[0])
        if m["edge"] > 1.9 and m["centre"] < 1.0: why.append("subject at the frame edge (cut off)")
        since = min([t - c for c in cuts if c <= t] or [t])
        clarity = 25 * min(1, (m["sharp"] - s_lo * 0.6) / max(1e-6, s_hi - s_lo * 0.6)) if m["sharp"] > s_lo * 0.6 else 0
        contrast = 15 * min(1, m["std"] / 60)
        colour = 10 * min(1, m["colour"] / 70)
        subject = 25 * max(0, min(1, (m["centre"] - 0.8) / 0.7))
        comp = 15 * max(0, 1 - (abs(m["cx"] - 0.5) * 2.2 + abs(m["cy"] - 0.48) * 1.6))
        shot = 10 if 0.6 <= since <= 3.0 else 6 if since > 3.0 else 2
        score = round(clarity + contrast + colour + subject + comp + shot, 1)
        rows.append({"t": round(t, 3), "score": score if not why else 0, "raw": score, "rejected": why, "parts": {"clarity": round(clarity, 1), "contrast": round(contrast, 1), "colour": round(colour, 1), "subject": round(subject, 1), "composition": round(comp, 1), "shot": shot}, "m": {k: round(v, 3) for k, v in m.items()}})
    ok = sorted([r for r in rows if not r["rejected"]], key=lambda r: -r["score"])
    picks = []
    for r in ok:  # diverse: at least 1.5 s (or 4 % of the video) apart
        if all(abs(r["t"] - p["t"]) >= max(1.5, dur * 0.04) for p in picks):
            picks.append(r)
        if len(picks) >= 8:
            break
    for p in picks:
        f = os.path.join(outdir, "cand-%d.jpg" % int(p["t"] * 1000))
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{p['t']:.3f}", "-i", video, "-frames:v", "1", "-q:v", "2", f], capture_output=True)
        p["file"] = os.path.basename(f) if os.path.exists(f) else None
    res = {"video": {"width": w, "height": h, "fps": round(fps, 3), "seconds": round(dur, 3)}, "sceneCuts": [round(c, 3) for c in cuts], "sampled": len(rows),
           "rejected": sum(1 for r in rows if r["rejected"]), "candidates": [p for p in picks if p.get("file")], "frames": rows, "seed": seed,
           "method": __doc__.split("Every candidate")[1].strip()}
    with open(os.path.join(outdir, "analysis.json"), "w", encoding="utf8") as fh:
        json.dump(res, fh)
    print(json.dumps({"ok": True, "candidates": len(res["candidates"]), "sampled": len(rows), "rejected": res["rejected"], "cuts": len(cuts)}))


def grab(video, t, dst):
    r = subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{float(t):.3f}", "-i", video, "-frames:v", "1", "-q:v", "2", dst], capture_output=True, text=True)
    if r.returncode != 0 or not os.path.exists(dst):
        raise SystemExit("frame extraction failed: " + (r.stderr or "")[:200])
    print(json.dumps({"ok": True, "file": dst, "size": list(Image.open(dst).size)}))


def hook(video, outjson, seconds=15):
    """the spoken opening: first `seconds` of the audio transcribed locally (faster-whisper small.en, already cached
    for word timing). No audio or no speech -> an honest empty result."""
    # decode with ffmpeg and pass samples (faster-whisper's own decoder breaks with some PyAV versions; same as
    # words_project.py). No audio stream or silence -> an honest empty result.
    import numpy as np_
    r = subprocess.run(["ffmpeg", "-v", "error", "-i", video, "-t", str(seconds), "-vn", "-f", "s16le", "-ac", "1", "-ar", "16000", "-"], capture_output=True)
    res = {"seconds": seconds, "segments": [], "text": "", "note": ""}
    if r.returncode != 0 or len(r.stdout) < 16000:
        res["note"] = "This video has no audio track to read a spoken hook from."
    else:
        from faster_whisper import WhisperModel
        audio = np_.frombuffer(r.stdout, np_.int16).astype(np_.float32) / 32768.0
        m = WhisperModel("small.en", device="cpu", compute_type="int8")
        segs, info = m.transcribe(audio, vad_filter=True)
        res["segments"] = [{"start": round(x.start, 2), "end": round(x.end, 2), "text": x.text.strip()} for x in segs]
        res["text"] = " ".join(x["text"] for x in res["segments"]).strip()
        if not res["text"]:
            res["note"] = "No speech in the first %d seconds (music or silence)." % seconds
    with open(outjson, "w", encoding="utf8") as fh:
        json.dump(res, fh)
    print(json.dumps({"ok": True, "chars": len(res["text"])}))
    sys.stdout.flush()
    os._exit(0)  # skip the interpreter teardown (CTranslate2 can crash while unloading on Windows)


if __name__ == "__main__":
    a = sys.argv[1:]
    if a and a[0] == "analyze":
        analyze(a[1], a[2], int(a[3]) if len(a) > 3 else 48, int(a[4]) if len(a) > 4 else 0)
    elif a and a[0] == "hook":
        hook(a[1], a[2])
    elif a and a[0] == "grab":
        grab(a[1], a[2], a[3])
    else:
        raise SystemExit(__doc__)
