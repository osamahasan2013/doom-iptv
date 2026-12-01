import numpy as np, subprocess, sys
W, H, FPS, L = 1920, 540, 30, 4.0   # 1080p-class size: every TV's video chip plays it (2560 wide may fall back to slow software decoding)
BG = np.array([14, 12, 14], np.float32) / 255
xs = (np.arange(W, dtype=np.float32) + .5) / H          # x in "height" units (aspect kept)
ys = 1 - (np.arange(H, dtype=np.float32) + .5) / H      # y up, 0 at the bottom
X, Y = np.meshgrid(xs, ys)
def hh(px, py): return np.modf(np.sin(px * 127.1 + py * 311.7) * 43758.5453)[0] % 1.0
def nz(px, py):
    ix, iy = np.floor(px), np.floor(py); fx, fy = px - ix, py - iy
    fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy)
    a = hh(ix, iy); b = hh(ix + 1, iy); c = hh(ix, iy + 1); d = hh(ix + 1, iy + 1)
    return (a + (b - a) * fx) + ((c + (d - c) * fx) - (a + (b - a) * fx)) * fy
def fb(px, py):
    v = 0; a = .5
    for i in range(4):
        v = v + a * nz(px, py); px = px * 2.07 + 1.7; py = py * 2.07 + 9.2; a *= .5
    return v
def flame(T):
    tall = .42 + .58 * fb(X * 1.6 + T * .22, np.full_like(X, T * .35))
    sway = (fb(X * .8, Y * 1.5 - T * .7) - .5) * .35 * Y
    qx, qy = (X + sway) * 3.2, Y * 2.6 - T * 2.2
    n = fb(qx, qy + fb(qx * 1.7, qy * 1.7 - T * 1.3) * 1.6)
    h = Y / tall
    f = (1 - h) * 1.35 + (n - .5) * 1.35
    f = np.clip(f * np.clip((Y + .02) / .06, 0, 1), 0, 1)
    return f
def ss(a, b, x): t = np.clip((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t)
def color(f):
    c = np.zeros(f.shape + (3,), np.float32) + np.array([.35, .03, .01], np.float32)
    for (a, b), col in [((.12, .45), (.95, .22, .02)), ((.4, .7), (1, .55, .08)), ((.68, .9), (1, .82, .35)), ((.94, 1), (1, .93, .7))]:
        k = ss(a, b, f)[..., None]; c = c + (np.array(col, np.float32) - c) * k
    al = (ss(.05, .42, f) * ss(1.0, .7, Y))[..., None]   # fades out near the top edge (no mask needed in the page)
    return c * al + BG * (1 - al)
N = int(L * FPS)
enc = subprocess.Popen(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{W}x{H}', '-r', str(FPS), '-i', '-',
  '-c:v', 'libx264', '-preset', 'slow', '-crf', '21', '-pix_fmt', 'yuv420p', '-profile:v', 'main', '-level', '4.0', '-movflags', '+faststart', '-an', sys.argv[1] if len(sys.argv) > 1 else 'fire.mp4'], stdin=subprocess.PIPE)
for i in range(N):
    t = i / FPS; w = t / L
    f = flame(t + 10) * (1 - w) + flame(t + 10 - L) * w      # seamless loop: the end blends back into the start
    rgb = (np.clip(color(f), 0, 1) * 255 + .5).astype(np.uint8)
    enc.stdin.write(rgb.tobytes())
    if i % 20 == 0: print(i, flush=True)
enc.stdin.close(); enc.wait()
