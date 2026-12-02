# DOOM IPTV — draws the smoke puff used by the start-up intro (www/intro/smoke.webp)
# usage: python3 scripts/intro-smoke.py www/intro/smoke.webp
import sys, numpy as np
from PIL import Image
N = 320
rng = np.random.default_rng(7)
from PIL import ImageFilter
def noise(res):   # smooth random field: a small random picture blown up and softened
    small = Image.fromarray((rng.random((res, res)) * 255).astype(np.uint8), 'L')
    big = small.resize((N, N), Image.BICUBIC).filter(ImageFilter.GaussianBlur(N / res * .45))
    return np.asarray(big, dtype=float) / 255
f = sum(noise(r) / (i + 1) ** 1.1 for i, r in enumerate([3, 5, 9, 16, 28, 48])); f = (f - f.min()) / (f.max() - f.min())
y, x = (np.mgrid[0:N, 0:N] - N / 2) / (N / 2)
# warp the round edge with the noise so the puff has wisps, not a circle
r = np.sqrt(x * x + y * y) + (f - .5) * .9
fall = np.clip(1 - r, 0, 1) ** 1.2
w = np.clip((f - .3) / .4, 0, 1); w = w * w * (3 - 2 * w)   # wisps: thick where the noise is high
a = np.clip(fall * w * 1.9, 0, 1)
light = .38 + f * .42
rgb = np.stack([215 * light + 34, 180 * light + 20, 160 * light + 16], -1)   # warm grey, lit by the fire
img = np.dstack([np.clip(rgb, 0, 255), a * 255]).astype(np.uint8)
Image.fromarray(img, 'RGBA').save(sys.argv[1], quality=80, method=6, alpha_quality=80)
