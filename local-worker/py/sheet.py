# Windows-friendly version of roblox-reels scripts/sheet.sh: stills on one sheet, 4 per row, ~1400 px wide,
# the file name (frame number) burned in. python sheet.py out.jpg stills/a_*.jpg
import sys, os, glob
from PIL import Image, ImageDraw, ImageFont
out, files = sys.argv[1], sorted(f for a in sys.argv[2:] for f in glob.glob(a))
cols, w = 4, 340
tiles = [Image.open(f).convert('RGB') for f in files]
h = int(w * tiles[0].height / tiles[0].width) if tiles else 605
S = Image.new('RGB', (cols * w, ((len(tiles) + cols - 1) // cols) * h), 'black')
d = ImageDraw.Draw(S)
try: font = ImageFont.truetype('C:/Windows/Fonts/arialbd.ttf', 20)
except OSError: font = ImageFont.load_default()
for i, (f, im) in enumerate(zip(files, tiles)):
    x, y = (i % cols) * w, (i // cols) * h
    S.paste(im.resize((w, h)), (x, y))
    label = os.path.splitext(os.path.basename(f))[0]
    d.rectangle([x, y, x + 12 + d.textlength(label, font=font), y + 28], fill=(0, 0, 0))
    d.text((x + 6, y + 4), label, fill='white', font=font)
S.save(out, quality=85)
print(out, len(files))
