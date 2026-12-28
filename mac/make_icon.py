"""Draws the app icon (a pixel-art music note on a dark C64-blue tile) with the standard library only."""
import os, struct, sys, zlib
def png(path, size, px):
    raw = b''.join(b'\x00' + b''.join(bytes(px(x, y)) for x in range(size)) for y in range(size))
    def chunk(t, d): c = struct.pack('>I', len(d)) + t + d; return c + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    open(path, 'wb').write(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b''))
# 16x16 pixel design: a beamed pair of notes
ART = ["................", "................", "....##########..", "....##########..", "....##......##..", "....##......##..", "....##......##..", "....##......##..", "....##......##..", "....##......##..", "..####....####..", ".#####...#####..", ".#####...#####..", "..###.....###...", "................", "................"]
def make(size):
    n = 16; pad = size * 0.14; cell = (size - 2 * pad) / n; r = size * 0.22
    def px(x, y):
        cx, cy = min(x, size - 1 - x), min(y, size - 1 - y)
        if cx < r and cy < r and (r - cx) ** 2 + (r - cy) ** 2 > r * r: return (0, 0, 0, 0)
        gx, gy = int((x - pad) / cell), int((y - pad) / cell)
        if 0 <= gx < n and 0 <= gy < n and ART[gy][gx] == '#': return (143, 152, 255, 255) if gy < 10 else (232, 228, 124, 255)
        return (22, 22, 40, 255)
    return px
out = sys.argv[1]; os.makedirs(out, exist_ok=True)
for base in (16, 32, 128, 256, 512):
    png(f'{out}/icon_{base}x{base}.png', base, make(base)); png(f'{out}/icon_{base}x{base}@2x.png', base * 2, make(base * 2))
