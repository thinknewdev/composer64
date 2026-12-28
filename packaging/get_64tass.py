#!/usr/bin/env python3
"""Downloads the 64tass source (GPL), checks it, and builds it into bin/. The source archive is kept in dist/, to go with each release."""
import hashlib, os, platform, shutil, subprocess, sys, tempfile, urllib.request, zipfile
VERSION = '1.60.3243'
SHA256 = os.environ.get('TASS_SHA256') or '9d83be3d23a2c55e085b7c7a7856c2f96080447ea120a6a8c21a217ed76427f0'
URLS = [f'https://downloads.sourceforge.net/project/tass64/source/64tass-{VERSION}-src.zip']
R = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
os.makedirs(os.path.join(R, 'bin'), exist_ok=True); os.makedirs(os.path.join(R, 'dist'), exist_ok=True)
src = os.path.join(R, 'dist', f'64tass-{VERSION}-src.zip')
if not os.path.exists(src):
    for u in URLS:
        with urllib.request.urlopen(urllib.request.Request(u, headers={'User-Agent': 'curl/8'}), timeout=60) as r, open(src, 'wb') as f: shutil.copyfileobj(r, f)
got = hashlib.sha256(open(src, 'rb').read()).hexdigest()
if got != SHA256: os.remove(src); sys.exit('64tass source: wrong checksum ' + got)
with tempfile.TemporaryDirectory() as t:
    zipfile.ZipFile(src).extractall(t)
    d = os.path.join(t, os.listdir(t)[0]); exe = '64tass.exe' if os.name == 'nt' else '64tass'
    flags = ['CC=gcc'] if os.name == 'nt' else []
    if sys.platform == 'darwin': flags = ['CC=clang -arch arm64 -arch x86_64 -mmacosx-version-min=12.0']
    if os.name == 'nt': flags += ['LDFLAGS=-static']
    subprocess.run(['mingw32-make' if os.name == 'nt' else 'make', '64tass', *flags], cwd=d, check=True)
    shutil.copy(next(os.path.join(d, n) for n in (exe, '64tass') if os.path.exists(os.path.join(d, n))), os.path.join(R, 'bin', exe))
    os.makedirs(os.path.join(R, 'packaging', 'licenses'), exist_ok=True)
subprocess.run([os.path.join(R, 'bin', exe), '--version'], check=True)
