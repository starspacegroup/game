# /// script
# dependencies = ["pillow", "numpy"]
# ///
"""Animated webp from a folder of pictures: uv run webp.py FRAMES_DIR OUT FPS WIDTH QUALITY

ffmpeg's encoder compares a picture with the one before it, so a slow fade is
never "different" and stays behind as grey blocks. This compares each 16-pixel
block with the picture that block was last drawn from, and redraws it when the
two have drifted apart.
"""
import io
import struct
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
from PIL import Image

folder, out, fps, width, quality = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4]), int(sys.argv[5])
B = 16  # the codec's own block size, so a redrawn block does not smear its neighbour
PEAK, MEAN = 12, 1.5  # colour steps of 255 that count as different

def u24(n): return struct.pack("<I", n)[:3]
def chunk(tag, data): return tag + struct.pack("<I", len(data)) + data + b"\0" * (len(data) % 2)

def load(path):
    im = Image.open(path).convert("RGB")
    height = round(width * im.height / im.width / B) * B
    if 0 <= width - im.width <= 2 and im.height == height:
        # Filmed at this size: fill the odd pixel, and leave the rest untouched.
        return np.pad(np.asarray(im), ((0, 0), (0, width - im.width), (0, 0)), "edge")
    return np.asarray(im.resize((width, height), Image.LANCZOS))

def encode(job):
    x, y, pixels, mask = job
    if mask.all():
        im = Image.fromarray(pixels)
    else:
        big = mask.repeat(B, 0).repeat(B, 1)
        # The codec smooths across block edges, so the hidden neighbours keep the
        # true picture. Black there would show as lines.
        wide = np.pad(mask, 1)
        near = mask | wide[:-2, 1:-1] | wide[2:, 1:-1] | wide[1:-1, :-2] | wide[1:-1, 2:]
        shown = near.repeat(B, 0).repeat(B, 1)[..., None]
        im = Image.fromarray(np.dstack([pixels * shown, big * np.uint8(255)]).astype(np.uint8), "RGBA")
    buf = io.BytesIO()
    im.save(buf, "WEBP", quality=quality, method=4, exact=True)
    data, at, body = buf.getvalue(), 12, b""
    while at < len(data):
        size = struct.unpack("<I", data[at + 4:at + 8])[0]
        size += size % 2
        if data[at:at + 4] in (b"ALPH", b"VP8 ", b"VP8L"):
            body += data[at:at + 8 + size]
        at += 8 + size
    return x, y, im.width, im.height, body

def jobs(paths):
    drawn = None
    for path in paths:
        now = load(path)
        h, w, _ = now.shape
        if drawn is None:
            mask = np.ones((h // B, w // B), bool)
            drawn = now.copy()
        else:
            gap = np.abs(now.astype(np.int16) - drawn).reshape(h // B, B, w // B, B, 3)
            mask = (gap.max((1, 3, 4)) > PEAK) | (gap.mean((1, 3, 4)) > MEAN)
            if not mask.any():
                mask[0, 0] = True
            if mask.mean() > 0.8:
                mask[:] = True
            big = mask.repeat(B, 0).repeat(B, 1)
            drawn[big] = now[big]
        rows, cols = np.flatnonzero(mask.any(1)), np.flatnonzero(mask.any(0))
        t, b, l, r = rows[0], rows[-1] + 1, cols[0], cols[-1] + 1
        yield l * B, t * B, now[t * B:b * B, l * B:r * B], mask[t:b, l:r]

paths = sorted(Path(folder).glob("*.jpg"))
assert 1000 % fps == 0
with ThreadPoolExecutor(4) as pool:
    frames = list(pool.map(encode, jobs(paths)))
w, h = frames[0][2:4]
body = chunk(b"VP8X", bytes([0x12, 0, 0, 0]) + u24(w - 1) + u24(h - 1)) + chunk(b"ANIM", bytes([0, 0, 0, 255]) + struct.pack("<H", 0))
for x, y, fw, fh, data in frames:
    body += chunk(b"ANMF", u24(x // 2) + u24(y // 2) + u24(fw - 1) + u24(fh - 1) + u24(1000 // fps) + b"\0" + data)
Path(out).write_bytes(b"RIFF" + struct.pack("<I", len(body) + 4) + b"WEBP" + body)
