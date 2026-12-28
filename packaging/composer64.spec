# PyInstaller recipe: one folder with the helper, the window files, the exporter and 64tass.
import os, sys
R = os.path.dirname(SPECPATH)
data = [(os.path.join(R, 'web'), 'web'), (os.path.join(R, 'docs', 'HELP.md'), 'docs'), (os.path.join(R, 'LICENSE'), '.'), (os.path.join(R, 'packaging', 'licenses'), 'licenses')]
data += [(os.path.join(R, 'c64', f), 'c64') for f in ('export.py', 'music.asm', 'show.asm')]
data += [(os.path.join(R, 'c64', 'sidmus', f), 'c64/sidmus') for f in ('__init__.py', 'events.py', 'arrange.py')]
data += [(os.path.join(R, 'examples', f), 'examples') for f in os.listdir(os.path.join(R, 'examples')) if f.endswith('.c64song')]
tass = os.path.join(R, 'bin', '64tass.exe' if os.name == 'nt' else '64tass')
assert os.path.exists(tass), 'build 64tass first: packaging/get_64tass.py'
a = Analysis([os.path.join(R, 'server.py')], binaries=[(tass, 'bin')], datas=data,
             hiddenimports=['argparse', 'copy', 'json', 'math', 're', 'shutil', 'struct', 'subprocess', 'tempfile', 'time', 'ctypes'],   # used by c64/export.py and c64/sidmus
             excludes=['tkinter', 'unittest', 'pydoc', 'numpy', 'PIL'])
exe = EXE(PYZ(a.pure), a.scripts, [], exclude_binaries=True, name='Composer 64' if os.name == 'nt' else 'composer64', console=os.name != 'nt',
          icon=os.environ.get('C64_ICON') or None, target_arch=os.environ.get('C64_ARCH') or None, codesign_identity=None, upx=False)
COLLECT(exe, a.binaries, a.datas, name='composer64', upx=False)
