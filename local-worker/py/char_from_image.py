"""Character appearance from one image (procedural fallback for "Create Character from Image"). numpy + Pillow + scipy.

  char_from_image.py <image> <out.json> [debug.png]

Reads a front-facing character (a Roblox-style avatar, a drawing or a render) and measures, from the real pixels:
background (border colour) -> the character mask (largest connected region) -> its bounding box -> body bands
(hair / face / torso / sleeves / legs / shoes, by Roblox proportions refined with the mask's width profile) -> the
dominant colour of each band (median of the band's clustered pixels, dark facial features excluded) -> hairstyle
(hair coverage above and beside the face), sleeve length (arm colour vs skin vs shirt), build (shoulder vs hip width),
stripes (periodic rows in the torso). Hidden sides are not invented: the back and sides reuse the front colours and
every value is marked with how it was measured, so the user can correct it.
"""
import json, sys
import numpy as np
from PIL import Image
from scipy import ndimage


def hexc(c):
    return "#%02x%02x%02x" % tuple(int(max(0, min(255, v))) for v in c)


def dist(a, b):
    return float(np.sqrt(((np.asarray(a, float) - np.asarray(b, float)) ** 2).sum()))


def dominant(px, k=3, drop_dark=False):
    """median colour of the largest cluster (tiny k-means, deterministic)"""
    px = px.reshape(-1, 3).astype(float)
    if drop_dark:
        lum = px @ [0.299, 0.587, 0.114]
        keep = px[lum > np.percentile(lum, 25)]
        if len(keep) > 20:
            px = keep
    if len(px) < 4:
        return px.mean(0) if len(px) else np.array([128, 128, 128.0]), 0.0
    if len(px) > 4000:
        px = px[np.linspace(0, len(px) - 1, 4000).astype(int)]
    cent = px[np.linspace(0, len(px) - 1, k).astype(int)].copy()
    for _ in range(12):
        lab = ((px[:, None, :] - cent[None]) ** 2).sum(-1).argmin(1)
        for j in range(k):
            if (lab == j).any():
                cent[j] = px[lab == j].mean(0)
    counts = np.bincount(lab, minlength=k)
    j = counts.argmax()
    return np.median(px[lab == j], 0), float(counts[j] / len(px))


def analyze(path, out, debug=None):
    im = Image.open(path).convert("RGBA")
    im.thumbnail((640, 640))
    a = np.asarray(im).astype(float)
    rgb, alpha = a[..., :3], a[..., 3]
    H, W = alpha.shape
    if (alpha < 250).mean() > 0.05:  # transparent PNG: alpha is the mask
        mask = alpha > 128
        bg = None
    else:
        border = np.concatenate([rgb[0], rgb[-1], rgb[:, 0], rgb[:, -1]])
        bg = np.median(border, 0)
        spread = np.percentile(np.sqrt(((border - bg) ** 2).sum(1)), 90)
        mask = np.sqrt(((rgb - bg) ** 2).sum(-1)) > max(38, spread * 1.6)
        mask = ndimage.binary_opening(mask, iterations=1)
        mask = ndimage.binary_fill_holes(mask)
    lab, n = ndimage.label(mask)
    if n == 0:
        raise SystemExit("no character found: the image looks empty or the background could not be separated")
    sizes = ndimage.sum(mask, lab, range(1, n + 1))
    main = lab == (int(sizes.argmax()) + 1)
    # a head, hat or hand drawn with a small gap above/beside the body is a separate region: merge every sizeable
    # region (at least 1 % of the body) that lies within the body's columns and close to it vertically
    objs = ndimage.find_objects(lab)
    my, mx = np.nonzero(main)
    by0, by1, bx0, bx1 = my.min(), my.max(), mx.min(), mx.max()
    for _pass in range(2):  # twice: a hand next to an arm that is itself next to the body
     my, mx = np.nonzero(main)
     by0, by1, bx0, bx1 = my.min(), my.max(), mx.min(), mx.max()
     for i, sl in enumerate(objs):
        if sl is None or sizes[i] < main.sum() * 0.01:
            continue
        ry0, ry1, rx0, rx1 = sl[0].start, sl[0].stop - 1, sl[1].start, sl[1].stop - 1
        cx_ = (rx0 + rx1) / 2
        near = ry1 >= by0 - H * 0.08 and ry0 <= by1 + H * 0.08
        side_gap = max(0, max(bx0 - rx1, rx0 - bx1))  # horizontal distance to the body (0 = overlapping columns)
        overlap_rows = min(ry1, by1) - max(ry0, by0) > 0
        if near and ((bx0 - (bx1 - bx0) * 0.1 <= cx_ <= bx1 + (bx1 - bx0) * 0.1) or (overlap_rows and side_gap <= W * 0.03)):
            main |= lab == (i + 1)
    if main.mean() < 0.02:
        raise SystemExit("the character is too small in this image (less than 2 % of it)")
    ys, xs = np.nonzero(main)
    y0, y1, x0, x1 = ys.min(), ys.max(), xs.min(), xs.max()
    h, w = y1 - y0 + 1, x1 - x0 + 1
    notes = []
    if h < w * 0.9:
        notes.append("The figure is wider than tall: probably not a full-body front view; proportions are less reliable.")
    widths = main[y0:y1 + 1].sum(1).astype(float)
    # body bands from the mask's shape (falls back to Roblox proportions: head ~24 %, torso to ~62 %, shoes last 6 %):
    #   neck/shoulders = first row (below the top 8 %) much wider than the head -> arms and torso start there;
    #   torso end = where the arms stop (width falls back near the torso width) or the legs separate (a gap at the centre)
    head_w = float(np.median(widths[int(h * 0.04):max(int(h * 0.04) + 2, int(h * 0.12))]))
    neck = next((i for i in range(int(h * 0.08), int(h * 0.45)) if widths[i] > head_w * 1.45), int(h * 0.24))
    cxm = int((x0 + x1) / 2)
    gap = next((i for i in range(neck + int(h * 0.12), int(h * 0.9)) if not main[y0 + i, cxm - 2:cxm + 3].any() and main[y0 + i, x0:cxm].any() and main[y0 + i, cxm:x1 + 1].any()), None)
    shoulder_w = float(np.median(widths[neck:neck + max(3, int(h * 0.05))]))
    narrow = next((i for i in range(neck + int(h * 0.12), int(h * 0.9)) if widths[i] < shoulder_w * 0.72), None)
    torso_end = min([v for v in (gap, narrow) if v] or [int(h * 0.62)])
    if not (neck + h * 0.12 <= torso_end <= h * 0.85):
        torso_end = int(h * 0.62)
    legs_end = int(h * 0.94)
    head_rows = (0, neck)
    hh = neck
    # the head's own columns (wider figures: the bbox includes arms, the head does not)
    hcols = np.nonzero(main[y0 + int(hh * 0.5):y0 + max(int(hh * 0.5) + 1, int(hh * 0.8)), :].any(0))[0]
    hx0, hx1 = (int(hcols.min()), int(hcols.max())) if len(hcols) else (x0, x1)
    def band(r0, r1, c0=0.0, c1=1.0, cols=None):
        r0, r1 = y0 + max(0, int(r0)), y0 + min(h, int(r1))
        a0, a1 = cols if cols else (x0, x1)
        ww = a1 - a0 + 1
        sl = slice(a0 + int(ww * c0), a0 + max(int(ww * c0) + 1, int(ww * c1)))
        sub, m = rgb[r0:r1, sl], main[r0:r1, sl]
        return sub[m]
    hair_px = band(0, max(2, hh * 0.14), 0.3, 0.7, (hx0, hx1))
    skin_px = band(hh * 0.5, hh * 0.9, 0.3, 0.7, (hx0, hx1))
    tb = torso_end - neck
    shirt_px = band(neck + tb * 0.15, torso_end - tb * 0.1, 0.38, 0.62)
    arm_px = np.concatenate([band(neck + tb * 0.55, torso_end - 2, 0.0, 0.1), band(neck + tb * 0.55, torso_end - 2, 0.9, 1.0)])
    pants_px = band(torso_end + (legs_end - torso_end) * 0.15, legs_end - (legs_end - torso_end) * 0.1, 0.2, 0.8)
    shoe_px = band(legs_end, h, 0.15, 0.85)
    skin, sk_share = dominant(skin_px, drop_dark=True)
    hair, hr_share = dominant(hair_px)
    shirt, sh_share = dominant(shirt_px)
    pants, pa_share = dominant(pants_px)
    shoes, _ = dominant(shoe_px) if len(shoe_px) > 20 else (pants * 0.6, 0)
    arm, _ = dominant(arm_px) if len(arm_px) > 20 else (shirt, 0)
    # hairstyle: hair-coloured pixels above / beside the face
    head_rgb = rgb[y0:y0 + hh, hx0:hx1 + 1]
    head_m = main[y0:y0 + hh, hx0:hx1 + 1]
    w_head = hx1 - hx0 + 1
    is_hair = (np.sqrt(((head_rgb - hair) ** 2).sum(-1)) < 40) & head_m
    side_cov = float(is_hair[int(hh * 0.45):, :max(1, int(w_head * 0.15))].mean() + is_hair[int(hh * 0.45):, -max(1, int(w_head * 0.15)):].mean()) / 2
    top_cov = float(is_hair[:max(1, int(hh * 0.25)), :].mean())
    below = band(neck, neck + (torso_end - neck) * 0.4, 0.12, 0.3, (hx0 - int((hx1 - hx0) * 0.3), hx1 + int((hx1 - hx0) * 0.3)))
    hair_below = float((np.sqrt(((below - hair) ** 2).sum(-1)) < 40).mean()) if len(below) else 0.0
    bald = dist(hair, skin) < 35
    if bald:
        style, why = "bald", "the top of the head has the skin colour"
    elif hair_below > 0.35:
        style, why = "long", "hair-coloured pixels continue below the head beside the torso"
    elif side_cov > 0.3:
        style, why = "bob", "hair covers the sides of the face"
    elif widths[:max(1, int(hh * 0.3))].mean() > widths[int(hh * 0.4):hh].mean() * 1.15:
        style, why = "afro" if top_cov > 0.6 else "spiky", "the hair is wider than the face at the top"
    else:
        style, why = "short", "hair only on top of the head"
    # sleeves: arm colour like skin = short sleeves (t-shirt), like the shirt = long sleeves
    sleeve = "tshirt" if dist(arm, skin) < dist(arm, shirt) * 0.8 else "shirt"
    # stripes: strong periodic brightness change across torso rows
    tr = rgb[y0 + neck:y0 + torso_end, x0 + int(w * 0.35):x0 + int(w * 0.65)]
    pattern = "none"
    if tr.size:
        rows = tr.mean(1) @ [0.299, 0.587, 0.114]
        if len(rows) > 12:
            d = np.abs(np.diff(rows))
            if (d > 25).sum() >= 4 and rows.std() > 18:
                pattern = "stripes"
    def run_at(r):  # width of the continuous body run through the centre column (torso without the arms)
        row = main[y0 + min(h - 1, max(0, int(r)))]
        if not row[cxm]:
            return float(widths[min(len(widths) - 1, int(r))])
        l = cxm
        while l > x0 and row[l - 1]: l -= 1
        rr = cxm
        while rr < x1 and row[rr + 1]: rr += 1
        return float(rr - l + 1)
    torso_w = run_at(neck + (torso_end - neck) * 0.45)
    hip = float(widths[min(len(widths) - 1, torso_end + 3)])
    ratio = torso_w / max(1.0, hip)
    build = "broad" if ratio > 1.25 else "slim" if ratio < 0.85 else "classic"
    bottom = "shorts" if dominant(band(torso_end + (legs_end - torso_end) * 0.6, legs_end, 0.2, 0.8))[0] is not None and dist(dominant(band(torso_end + (legs_end - torso_end) * 0.6, legs_end, 0.2, 0.8))[0], skin) < 40 else "pants"
    look = {"archetype": "story", "head": "classic", "top": sleeve, "bottom": bottom, "pattern": pattern, "hairStyle": style,
            "skin": hexc(skin), "hair": hexc(hair if not bald else skin), "shirt": hexc(shirt), "pants": hexc(pants), "shoes": hexc(shoes), "hat": "#888888", "build": build, "styleVersion": 1}
    if pattern == "stripes":
        look["accent"] = hexc(shirt * 0.7)
    res = {"look": look, "method": "procedural (pixel measurement)", "bbox": [int(x0), int(y0), int(w), int(h)], "image": [W, H], "background": hexc(bg) if bg is not None else "transparent",
           "measured": {
               "skin": {"value": hexc(skin), "how": "face band, dark features excluded", "share": round(sk_share, 2)},
               "hair": {"value": hexc(hair), "how": "top of the head", "share": round(hr_share, 2)},
               "shirt": {"value": hexc(shirt), "how": "torso centre", "share": round(sh_share, 2)},
               "sleeves": {"value": sleeve, "how": f"arm colour {hexc(arm)} vs skin and shirt"},
               "pants": {"value": hexc(pants), "how": "legs band", "share": round(pa_share, 2)},
               "shoes": {"value": hexc(shoes), "how": "bottom 6 %"},
               "hairStyle": {"value": style, "how": why},
               "build": {"value": build, "how": f"torso/hip width ratio {ratio:.2f} (arms excluded)"},
               "pattern": {"value": pattern, "how": "torso row brightness"}},
           "notInferred": ["facial expression (set to smile)", "accessories (none detected automatically)", "back and side details (front colours reused)"],
           "bands": {"neck": int(neck), "torsoEnd": int(torso_end), "legsEnd": int(legs_end)}, "notes": notes}
    with open(out, "w", encoding="utf8") as fh:
        json.dump(res, fh)
    if debug:
        dbg = Image.fromarray(np.uint8(rgb)).convert("RGB")
        from PIL import ImageDraw
        d = ImageDraw.Draw(dbg)
        d.rectangle([x0, y0, x1, y1], outline=(255, 0, 255), width=2)
        for yy, col in [(neck, (0, 255, 0)), (torso_end, (0, 200, 255)), (legs_end, (255, 200, 0))]:
            d.line([x0, y0 + yy, x1, y0 + yy], fill=col, width=2)
        dbg.save(debug)
    print(json.dumps({"ok": True, "hairStyle": style, "top": sleeve}))


if __name__ == "__main__":
    if len(sys.argv) < 3:
        raise SystemExit(__doc__)
    analyze(sys.argv[1], sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else None)
