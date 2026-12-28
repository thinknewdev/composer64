"""Wraps the app icon's PNG pictures into a Windows .ico.   make_ico.py OUT.ico"""
import os, struct, subprocess, sys, tempfile
here = os.path.dirname(os.path.abspath(__file__))
with tempfile.TemporaryDirectory() as t:
    d = os.path.join(t, 'i.iconset'); subprocess.run([sys.executable, os.path.join(here, '..', 'mac', 'make_icon.py'), d], check=True)
    pics = [(n, open(os.path.join(d, f'icon_{n}x{n}.png'), 'rb').read()) for n in (16, 32, 128, 256)]
head, body, off = struct.pack('<HHH', 0, 1, len(pics)), b'', 6 + 16 * len(pics)
for n, b in pics: head += struct.pack('<BBBBHHII', n % 256, n % 256, 0, 0, 1, 32, len(b), off + len(body)); body += b
open(sys.argv[1], 'wb').write(head + body)
