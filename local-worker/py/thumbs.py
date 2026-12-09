"""BloxStash thumbnail pixels (run with the engine venv: numpy + Pillow; FFmpeg on PATH).

  thumbs.py scan <video> <fps> <frames.json>     -> JSON metrics for each frame number (decoded from the real video)
  thumbs.py grab <video> <fps> <frame> <out.png> -> exact full-resolution frame as PNG
  thumbs.py compose <master.png> <outdir> <opts.json>
        -> best.jpg, best-text.png/.jpg (optional text), and the 1080x1920 / 1080x1080 / 1280x720 variants, cropped
           (never stretched) around the frame's main subject

Only frames of the rendered video are used; nothing is drawn except the optional title text.
"""
import json, subprocess, sys, os
import numpy as np
from PIL import Image, ImageDraw, ImageFont

SW, SH = 270, 480  # analysis size (quarter of 1080x1920, same aspect)


def gray(a):
    return a[..., 0] * 0.299 + a[..., 1] * 0.587 + a[..., 2] * 0.114


def grad(g):
    gx = np.abs(np.diff(g, axis=1))[:-1, :]
    gy = np.abs(np.diff(g, axis=0))[:, :-1]
    return gx + gy


def metrics(rgb):
    a = rgb.astype(np.float32)
    g = gray(a)
    lap = (-4 * g[1:-1, 1:-1] + g[:-2, 1:-1] + g[2:, 1:-1] + g[1:-1, :-2] + g[1:-1, 2:])
    rg = a[..., 0] - a[..., 1]
    yb = 0.5 * (a[..., 0] + a[..., 1]) - a[..., 2]
    colorful = float(np.sqrt(rg.std() ** 2 + yb.std() ** 2) + 0.3 * np.sqrt(rg.mean() ** 2 + yb.mean() ** 2))
    gr = grad(g)
    h, w = gr.shape
    center = gr[int(h * .18):int(h * .72), int(w * .2):int(w * .8)].mean()
    top = gr[:int(h * .3), :].mean()
    whole = gr.mean() + 1e-6
    rows = gr[:, int(w * .2):int(w * .8)].mean(axis=1)
    cy = float((rows * np.arange(len(rows))).sum() / (rows.sum() + 1e-6) / len(rows))  # detail centre (0 top, 1 bottom)
    cols = gr.mean(axis=0)
    cx = float((cols * np.arange(len(cols))).sum() / (cols.sum() + 1e-6) / len(cols))
    return {
        "mean": round(float(g.mean()), 2), "std": round(float(g.std()), 2), "sharp": round(float(lap.var()), 2),
        "colorful": round(colorful, 2), "centerDetail": round(float(center / whole), 3), "topDetail": round(float(top / whole), 3),
        "detail": round(float(whole), 3), "cx": round(cx, 3), "cy": round(cy, 3),
    }


def scan(video, fps, frames):
    frames = sorted(set(int(f) for f in frames))
    expr = "+".join(f"eq(n\\,{f})" for f in frames)
    cmd = ["ffmpeg", "-v", "error", "-i", video, "-vf", f"select='{expr}',scale={SW}:{SH}:flags=area", "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    out, n = {}, SW * SH * 3
    for f in frames:
        b = p.stdout.read(n)
        if len(b) < n:
            break
        out[str(f)] = metrics(np.frombuffer(b, np.uint8).reshape(SH, SW, 3))
    err = p.stderr.read().decode("utf8", "replace").strip()
    p.wait()
    if p.returncode != 0:
        raise SystemExit("ffmpeg failed while scanning: " + err[:300])
    print(json.dumps({"frames": out, "decoded": len(out), "asked": len(frames)}))


def grab(video, fps, frame, dst):
    # exact frame by index (select on n), not an approximate seek
    cmd = ["ffmpeg", "-v", "error", "-y", "-i", video, "-vf", f"select='eq(n\\,{int(frame)})'", "-fps_mode", "passthrough", "-frames:v", "1", dst]
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0 or not os.path.exists(dst):
        raise SystemExit("frame extraction failed: " + (r.stderr or "")[:300])
    print(json.dumps({"ok": True, "file": dst, "size": list(Image.open(dst).size)}))


def font(size):
    for f in ["impact.ttf", "ariblk.ttf", "arialbd.ttf"]:
        p = os.path.join(os.environ.get("WINDIR", "C:/Windows"), "Fonts", f)
        if os.path.exists(p):
            return ImageFont.truetype(p, size)
    for p in ["/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"]:
        if os.path.exists(p):
            return ImageFont.truetype(p, size)
    return ImageFont.load_default()


def crop_box(img, aspect, zoom, fx, fy):
    """Largest window of the given aspect inside the image (divided by zoom), centred on (fx, fy) and kept inside."""
    W, H = img.size
    if W / H > aspect:
        h = H / zoom; w = h * aspect
    else:
        w = W / zoom; h = w / aspect
    x = min(max(fx * W - w / 2, 0), W - w)
    y = min(max(fy * H - h / 2, 0), H - h)
    return (int(round(x)), int(round(y)), int(round(x + w)), int(round(y + h)))


def subject_centre(img):
    """Where the detail is (the characters): row/column profile of gradient energy over the middle of the frame."""
    a = np.asarray(img.convert("RGB").resize((SW, SH)), dtype=np.float32)
    m = metrics(a.astype(np.uint8))
    return m["cx"], m["cy"]


def draw_text(img, text, pos, band=None, col=(0.0, 1.0)):
    """White uppercase text, black outline and hard shadow, centred, fitted inside a band (y0, y1 as 0..1) so it does
    not cover the face. pos 'top'/'bottom' picks the default band when none is given."""
    img = img.copy()
    W, H = img.size
    d = ImageDraw.Draw(img)
    if band is None:
        band = (0.04, 0.36) if pos == "top" else (0.64, 0.96)
    by0, by1 = band[0] * H, band[1] * H
    cx0, cx1 = col[0] * W, col[1] * W
    CW = cx1 - cx0
    words = text.split()
    size = int(min(W * 0.15, H * 0.16))
    while True:
        f = font(size)
        lines, cur = [], ""
        for wd in words:  # wrap to the width
            t = (cur + " " + wd).strip()
            if d.textlength(t, font=f) <= CW * 0.92 or not cur:
                cur = t
            else:
                lines.append(cur); cur = wd
        lines.append(cur)
        lh = int(size * 1.08)
        if size <= 28 or (len(lines) <= 4 and lh * len(lines) <= (by1 - by0) and all(d.textlength(l, font=f) <= CW * 0.94 for l in lines)):
            break
        size -= 4
    block = lh * len(lines)
    y0 = by0 + ((by1 - by0) - block) * {"top": 0.15, "bottom": 0.85}.get(pos, 0.5)
    stroke = max(3, size // 11)
    for i, l in enumerate(lines):
        tw = d.textlength(l, font=f)
        x, y = cx0 + (CW - tw) / 2, y0 + i * lh
        d.text((x + stroke, y + stroke * 1.2), l, font=f, fill=(0, 0, 0))  # hard drop shadow
        d.text((x, y), l, font=f, fill=(255, 255, 255), stroke_width=stroke, stroke_fill=(0, 0, 0))
    return img


def text_place(top, bot, hx, hw, forced=None):
    """Where the text goes in a crop (0..1 coordinates), never over the face: the larger free band above or below the
    head; when both are too thin (a tight landscape close-up), a column beside the head on its wider side."""
    above, below = (0.03, max(0.05, top - 0.02)), (min(0.95, bot + 0.02), 0.97)
    if forced in ("top", "bottom"):
        return forced, (above if forced == "top" else below), (0.0, 1.0)
    side = "top" if above[1] - above[0] > below[1] - below[0] else "bottom"
    band = above if side == "top" else below
    if band[1] - band[0] >= 0.22:
        return side, band, (0.0, 1.0)
    left, right = (0.02, max(0.04, hx - hw / 2 - 0.02)), (min(0.96, hx + hw / 2 + 0.02), 0.98)
    col = left if left[1] - left[0] >= right[1] - right[0] else right
    return "middle", (0.08, 0.92), col


def compose(master, outdir, opts):
    img = Image.open(master).convert("RGB")
    os.makedirs(outdir, exist_ok=True)
    zoom = max(1.0, min(2.5, float(opts.get("zoom", 1))))
    # subject: the head position projected from the shot plan when known, else the detail centre of the pixels
    hx, hy = opts.get("hx"), opts.get("hy")
    if hx is None or hy is None:
        hx, hy = subject_centre(img)
    hx, hy = float(hx), float(hy)
    text = (opts.get("text") or "").strip().upper()
    htop = float(opts.get("htop", hy - 0.08)); hbot = float(opts.get("hbot", hy + 0.08))
    forced = opts.get("textPos")
    made = {}
    img.save(os.path.join(outdir, "best.jpg"), quality=93)
    made["jpg"] = "best.jpg"
    for name, (tw, th) in {"vertical": (1080, 1920), "square": (1080, 1080), "landscape": (1280, 720)}.items():
        # head at about 38 % from the top of the crop (body and background visible below/around it)
        W, H = img.size
        x0, y0, x1, y1 = crop_box(img, tw / th, zoom, 0.5, 0.5)
        ch = (y1 - y0) / H
        fx = float(opts["cx"]) if "cx" in opts else hx
        if "cy" in opts:
            fy = float(opts["cy"])
        else:
            # headroom above the hair (8 % of the crop); if the whole head cannot fit that way, centre on the head
            y_top = htop - 0.08 * ch
            fy = y_top + ch / 2
            if hbot > y_top + ch * 0.97:
                fy = (htop + hbot) / 2
        box = crop_box(img, tw / th, zoom, fx, fy)
        v = img.crop(box)
        bh = box[3] - box[1]
        rtop, rbot = (htop * H - box[1]) / bh, (hbot * H - box[1]) / bh  # head extent inside this crop
        v = v.resize((tw, th), Image.LANCZOS)  # same aspect as the box: scaled, never stretched
        v.save(os.path.join(outdir, f"{name}.png"))
        made[name] = {"file": f"{name}.png", "crop": box}
        if text:
            bw = box[2] - box[0]
            rhx, rhw = (hx * W - box[0]) / bw, (hbot - htop) * H / bw
            side, band, col = text_place(rtop, rbot, rhx, rhw, forced)
            draw_text(v, text, side, band, col).save(os.path.join(outdir, f"{name}-text.png"))
            made[name]["text"] = f"{name}-text.png"
    if text:
        side, band, col = text_place(htop, hbot, hx, (hbot - htop) * img.size[1] / img.size[0], forced)
        t = draw_text(img, text, side, band, col)
        t.save(os.path.join(outdir, "best-text.png")); t.save(os.path.join(outdir, "best-text.jpg"), quality=93)
        made["text"] = {"png": "best-text.png", "jpg": "best-text.jpg", "position": side}
    print(json.dumps({"ok": True, "subject": [round(hx, 3), round(hy, 3)], "zoom": zoom, "made": made}))


if __name__ == "__main__":
    c = sys.argv[1]
    if c == "scan":
        scan(sys.argv[2], float(sys.argv[3]), json.load(open(sys.argv[4])))
    elif c == "grab":
        grab(sys.argv[2], float(sys.argv[3]), int(sys.argv[4]), sys.argv[5])
    elif c == "compose":
        compose(sys.argv[2], sys.argv[3], json.load(open(sys.argv[4], encoding="utf8")))
