#!/usr/bin/env python3
"""Composer 64 helper: a small local web server for the window.

Serves web/ and the /api used by the page: songs folder, autosave and versions, MIDI import, the 30 game songs,
export (through c64/export.py) and sending a song to a C64 Ultimate. It listens on 127.0.0.1 only, on a random
port, and every request needs the random token. It stops when the app that started it is gone.

    python3 server.py --app                # its own window, through Edge, Chrome or Chromium (Windows and Linux)
    python3 server.py --browser            # a tab in the default browser
    python3 server.py --parent-pid 1234    # started by the Mac app (prints one JSON line with port and token)
"""
import argparse, atexit, hmac, http.server, io, json, os, re, secrets, shutil, signal, socket, ssl, subprocess, sys, tempfile, threading, time
import urllib.error, urllib.request, concurrent.futures, webbrowser
from urllib.parse import urlparse, parse_qs

FROZEN = getattr(sys, 'frozen', False)          # True in the downloadable builds (made with PyInstaller)
ROOT = getattr(sys, '_MEIPASS', None) or os.path.dirname(os.path.abspath(__file__))
WINDOWS, MAC = os.name == 'nt', sys.platform == 'darwin'
NO_WINDOW = getattr(subprocess, 'CREATE_NO_WINDOW', 0)
TASS = os.path.join(ROOT, 'bin', '64tass.exe' if WINDOWS else '64tass')
EXAMPLES = os.path.join(ROOT, 'examples')
# Optional, for people who also make games: game_songs.local.json lists a folder with a game's songs, shown next to your own.
GAME_MUSIC, GAME_NAMES, GAME_TWO = '', {}, []
if not FROZEN and not os.environ.get('COMPOSER64_NO_GAMES') and os.path.exists(os.path.join(ROOT, 'game_songs.local.json')):
    with open(os.path.join(ROOT, 'game_songs.local.json'), encoding='utf-8') as _f: _g = json.load(_f)
    GAME_MUSIC, GAME_NAMES, GAME_TWO = os.path.normpath(os.path.join(ROOT, _g['folder'])), _g.get('names', {}), _g.get('two_voices', [])
EXT = '.c64song'
MAX_BODY = 64 * 1024 * 1024
KEEP_VERSIONS = 10
ADDR_RE = re.compile(r'^[A-Za-z0-9._-]{1,100}(:\d{1,5})?$')


class State:
    def __init__(self, songs_dir, data_dir, token, port):
        self.songs = os.path.realpath(songs_dir)
        self.data = os.path.realpath(data_dir)
        self.exports = os.path.join(self.songs, 'Exports')
        self.versions = os.path.join(self.songs, '.versions')
        self.locks = os.path.join(self.songs, '.locks')
        self.token, self.port = token, port
        self.mine = set()                 # song names this server holds a lock on
        self.lock = threading.RLock()
        for d in (self.songs, self.data, self.exports, self.versions, self.locks):
            os.makedirs(d, exist_ok=True)

    # ---- names and paths
    @staticmethod
    def clean(name):
        s = re.sub(r'[\x00-\x1f/\\:*?"<>|]', '-', str(name or '')).strip().strip('.').strip()
        s = re.sub(r'\s+', ' ', s)[:80].strip()
        if re.fullmatch(r'(con|prn|aux|nul|com\d|lpt\d)(\..*)?', s, re.I): s = '_' + s     # names Windows keeps for itself
        return s or 'Untitled'

    def path(self, name):
        p = os.path.realpath(os.path.join(self.songs, self.clean(name) + EXT))
        if os.path.dirname(p) != self.songs:
            raise Fail(400, 'That name cannot be used. Use letters, numbers and spaces.')
        return p

    def unique(self, name):
        base = self.clean(name); n, k = base, 2
        while os.path.exists(self.path(n)):
            n = f'{base} {k}'; k += 1
        return n

    # ---- files
    @staticmethod
    def write_atomic(path, data):
        tmp = path + '.tmp-' + secrets.token_hex(4)
        with open(tmp, 'wb') as f:
            f.write(data); f.flush(); os.fsync(f.fileno())
        os.replace(tmp, path)

    # ---- locks: two copies of the app must not fight over one song
    def lock_path(self, name): return os.path.join(self.locks, self.clean(name) + '.lock')

    @staticmethod
    def alive(pid):
        if WINDOWS:   # os.kill(pid, 0) would END the process on Windows
            import ctypes
            k = ctypes.windll.kernel32; k.OpenProcess.restype = ctypes.c_void_p
            h = k.OpenProcess(0x1000, False, int(pid))
            if not h: return False
            code = ctypes.c_ulong(); k.GetExitCodeProcess(ctypes.c_void_p(h), ctypes.byref(code)); k.CloseHandle(ctypes.c_void_p(h))
            return code.value == 259
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return False
        except PermissionError:
            return True
        try:   # a zombie is not alive
            out = subprocess.run(['ps', '-o', 'stat=', '-p', str(pid)], capture_output=True, text=True, timeout=3).stdout.strip()
            return bool(out) and not out.startswith('Z')
        except Exception:
            return True

    def holder(self, name):
        try:
            with open(self.lock_path(name)) as f:
                d = json.load(f)
            if d.get('pid') != os.getpid() and self.alive(int(d.get('pid', 0))):
                return d
        except (OSError, ValueError):
            pass
        return None

    def acquire(self, name):
        with self.lock:
            h = self.holder(name)
            if h:
                raise Fail(423, f'"{name}" is open in another Composer 64 window. Close it there first, or save this one under another name.', holder=h)
            self.write_atomic(self.lock_path(name), json.dumps({'pid': os.getpid(), 'since': time.time()}).encode())
            self.mine.add(self.clean(name))

    def release(self, name):
        with self.lock:
            name = self.clean(name)
            if name in self.mine:
                self.mine.discard(name)
                try:
                    os.remove(self.lock_path(name))
                except OSError:
                    pass

    def release_all(self):
        for n in list(self.mine): self.release(n)

    def need_lock(self, name):
        if self.clean(name) not in self.mine:
            self.acquire(name)

    # ---- versions
    def vdir(self, name): return os.path.join(self.versions, self.clean(name))

    def version_list(self, name):
        d = self.vdir(name)
        if not os.path.isdir(d): return []
        items = []
        for f in os.listdir(d):
            if f.endswith(EXT):
                p = os.path.join(d, f)
                try:
                    items.append((os.path.getmtime(p), f, p))
                except OSError:
                    pass
        return sorted(items, reverse=True)

    def checkpoint(self, name, data, min_age=0):
        d = self.vdir(name); os.makedirs(d, exist_ok=True)
        vs = self.version_list(name)
        if vs:
            try:
                with open(vs[0][2], 'rb') as f:
                    if f.read() == data: return False
            except OSError:
                pass
            if min_age and time.time() - vs[0][0] < min_age: return False
        fn = f'{int(time.time())}-{secrets.token_hex(2)}{EXT}'
        self.write_atomic(os.path.join(d, fn), data)
        for _, _, p in self.version_list(name)[KEEP_VERSIONS:]:
            try: os.remove(p)
            except OSError: pass
        return True

    def read_song(self, name):
        p = self.path(name)
        try:
            with open(p, 'rb') as f:
                raw = f.read()
            proj = json.loads(raw)
            if not isinstance(proj, dict) or 'tracks' not in proj: raise ValueError('not a song')
            return proj, False
        except FileNotFoundError:
            raise Fail(404, f'There is no song called "{name}". It may have been moved or renamed.')
        except (ValueError, OSError):
            for _, _, vp in self.version_list(name):   # repair from the newest good version
                try:
                    with open(vp, 'rb') as f: proj = json.loads(f.read())
                    if isinstance(proj, dict) and 'tracks' in proj:
                        bad = p + '.damaged-' + str(int(time.time()))
                        try: os.replace(p, bad)
                        except OSError: pass
                        self.write_atomic(p, json.dumps(proj, indent=1).encode())
                        return proj, True
                except (OSError, ValueError):
                    continue
            raise Fail(500, f'The song file "{name}" is damaged and no earlier version could be found. The file was left as it is.')


class Fail(Exception):
    def __init__(self, status, msg, **extra):
        super().__init__(msg); self.status, self.msg, self.extra = status, msg, extra


def valid_project(p):
    if not isinstance(p, dict) or not isinstance(p.get('tracks'), list):
        raise Fail(400, 'That does not look like a Composer 64 song.')
    return p


def dumps(p): return (json.dumps(p, indent=1, ensure_ascii=False) + '\n').encode('utf-8')


# ---------------------------------------------------------------- helpers: subprocesses
def run_worker(kind, req, timeout=60, extra_path=None):
    """Runs export or MIDI import in a second process, so a problem there can never stop the helper."""
    env = dict(os.environ); env['PYTHONDONTWRITEBYTECODE'] = '1'
    if os.path.exists(TASS): env.setdefault('COMPOSER64_TASS', TASS)
    with tempfile.TemporaryDirectory() as td:
        fi, fo = os.path.join(td, 'in.json'), os.path.join(td, 'out.json')
        with open(fi, 'w', encoding='utf-8') as f: json.dump({'path': extra_path or [], 'req': req}, f)
        cmd = [sys.executable] + ([] if FROZEN else [os.path.abspath(__file__)]) + ['--worker', kind, fi, fo]
        try:
            subprocess.run(cmd, stdin=subprocess.DEVNULL, capture_output=True, timeout=timeout, env=env, cwd=td, creationflags=NO_WINDOW)
        except subprocess.TimeoutExpired:
            raise Fail(504, 'That took too long and was stopped. Try a shorter song.')
        try:
            with open(fo, encoding='utf-8') as f: d = json.load(f)
        except (OSError, ValueError):
            raise Fail(500, 'The converter gave an answer that could not be read.')
    if 'error' in d: raise Fail(500, 'The converter reported a problem: ' + d['error'][:300])
    return d['ok']


def worker(kind, fi, fo):
    with open(fi, encoding='utf-8') as f: d = json.load(f)
    req = d['req']
    for p in d['path']: sys.path.insert(0, p)
    try:
        if kind == 'export':
            import export
            res = export.export(req['song'], req['out'], req['name'], req['kinds'], req['chip'], req['region'])
            out = {'ok': {k: str(v) for k, v in res.items()}}
        else:
            from sidmus import events, arrange
            song = arrange.arrange(events.read_midi(req['path'], title=req['title']), voices=3)
            song['title'] = req['title']; out = {'ok': song}
    except (Exception, SystemExit) as e:
        lines = [l for l in str(e).strip().splitlines() if l.strip()][-1:] or ['unknown error']
        out = {'error': f'{type(e).__name__}: {lines[0]}'}
    with open(fo, 'w', encoding='utf-8') as f: json.dump(out, f)


def exporter_dir():
    return os.environ.get('COMPOSER64_EXPORT_DIR') or os.path.join(ROOT, 'c64')   # the override is for tests only


def build_files(st, song, name, kinds, chip, region, out_dir):
    cdir = exporter_dir()
    if not os.path.exists(os.path.join(cdir, 'export.py')):
        raise Fail(501, 'The exporter (c64/export.py) is not installed yet, so .sid and .prg files cannot be made.')
    os.makedirs(out_dir, exist_ok=True)
    res = run_worker('export', {'song': song, 'out': out_dir, 'name': name, 'kinds': kinds, 'chip': chip, 'region': region},
                 timeout=120, extra_path=[cdir])
    return res


# ---------------------------------------------------------------- C64 Ultimate
def probe_c64(addr, timeout=0.6):
    try:
        with urllib.request.urlopen(f'http://{addr}/v1/version', timeout=timeout) as r:
            d = json.loads(r.read(4096) or b'{}')
            return d.get('version') or d.get('errors') is not None and 'C64 Ultimate' or 'C64 Ultimate'
    except Exception:
        return None


def local_prefix():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.connect(('192.0.2.1', 9)); ip = s.getsockname()[0]; s.close()
        return '.'.join(ip.split('.')[:3]) + '.'
    except Exception:
        return None


def send_prg(addr, prg, password):
    if not ADDR_RE.match(addr or ''):
        raise Fail(400, 'The C64 address looks wrong. Type it like 192.168.1.64, or press Find my C64.')
    req = urllib.request.Request(f'http://{addr}/v1/runners:run_prg', data=prg, method='POST')
    req.add_header('Content-Type', 'application/octet-stream')
    if password: req.add_header('X-Password', password)
    try:
        with urllib.request.urlopen(req, timeout=12) as r:
            body = r.read(2048).decode('utf-8', 'replace')
            try:
                d = json.loads(body or '{}')
                errs = d.get('errors') or []
                if errs: raise Fail(502, 'The C64 refused the file: ' + '; '.join(map(str, errs))[:200] + '. Make sure the C64 is not busy with a menu or a disk, then try again.')
            except ValueError:
                pass
            return True
    except urllib.error.HTTPError as e:
        if e.code in (401, 403):
            raise Fail(401, 'The C64 says the password is wrong. Type the password you set in the C64 Ultimate network settings, or leave it empty if there is none.')
        detail = ''
        try: detail = e.read(300).decode('utf-8', 'replace')
        except Exception: pass
        raise Fail(502, f'The C64 refused the file (error {e.code}). {detail[:160]} Check that the C64 Ultimate has its network service on and is not busy, then try again.')
    except (urllib.error.URLError, socket.timeout, TimeoutError, ConnectionError, OSError) as e:
        raise Fail(504, f'No C64 answered at {addr}. Check that it is switched on and on the same network as this computer, then press Find my C64 to look for its new address.')


# ---------------------------------------------------------------- game songs
def game_songs():
    out = []
    if not os.path.isdir(GAME_MUSIC):
        names = sorted(f for f in os.listdir(EXAMPLES) if f.endswith(EXT)) if os.path.isdir(EXAMPLES) else []
        return [{'key': 'examples/' + f, 'game': 'Example songs', 'name': f[:-len(EXT)], 'title': f[:-len(EXT)], 'example': True} for f in names]
    for game in sorted(os.listdir(GAME_MUSIC)):
        sd = os.path.join(GAME_MUSIC, game, 'songs')
        if not os.path.isdir(sd): continue
        for f in sorted(os.listdir(sd)):
            if not f.endswith('.json'): continue
            stem = f[:-5]; nice = stem.replace('_3voice', ' (3 voices)').replace('_', ' ')
            if game in GAME_TWO and not stem.endswith('3voice'): nice += ' (2 voices)'
            out.append({'key': f'{game}/{f}', 'game': GAME_NAMES.get(game, game), 'name': stem, 'title': nice[:1].upper() + nice[1:]})
    return out


# The window's texts are written for the Mac. Elsewhere the same files are served with these words swapped.
WORDS = [(b'Cmd+', b'Ctrl+'), (b'Mac letter keys', b'letter keys'), (b'Mac keys', b'Letter keys'), (b'Mac keyboard', b'keyboard'), (b"your Mac's region", b"your computer's region"),
         (b'on your Mac', b'on your computer'), (b'as this Mac', b'as this computer'), (b'Show in Finder', b'Show in folder')]


def wording(data):
    if not MAC:
        for a, b in WORDS: data = data.replace(a, b)
    return data


def reveal(p):
    if MAC: subprocess.Popen(['/usr/bin/open', '-R', p])
    elif WINDOWS: subprocess.Popen('explorer /select,"%s"' % p)
    else: subprocess.Popen(['xdg-open', os.path.dirname(p)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=system_env())


def system_env():
    """The environment for programs that are not ours: a frozen app must not hand them its own libraries."""
    e = dict(os.environ)
    if FROZEN and not WINDOWS:
        if e.get('LD_LIBRARY_PATH_ORIG'): e['LD_LIBRARY_PATH'] = e['LD_LIBRARY_PATH_ORIG']
        else: e.pop('LD_LIBRARY_PATH', None)
    return e


def find_ffmpeg():
    if os.environ.get('COMPOSER64_NO_FFMPEG'): return None      # for the tests
    return next((p for p in [shutil.which('ffmpeg'), '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'] if p and os.path.exists(p)), None)


# ---------------------------------------------------------------- the window on Windows and Linux: a browser in app mode
WATCH = {'on': False, 'open': 0, 'seen': False, 'last': 0.0}


def browsers():
    if WINDOWS:
        roots = [os.environ.get(k) for k in ('ProgramFiles(x86)', 'ProgramFiles', 'LOCALAPPDATA')]
        rel = [r'Google\Chrome\Application\chrome.exe', r'Microsoft\Edge\Application\msedge.exe', r'BraveSoftware\Brave-Browser\Application\brave.exe']
        c = [os.path.join(r, x) for x in rel for r in roots if r]
    elif MAC:
        c = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
    else:
        c = [shutil.which(n) for n in ('google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'microsoft-edge-stable', 'brave-browser', 'vivaldi')]
    return [p for p in c if p and os.path.exists(p)]


def window_profile(st):
    """A browser profile of our own, so the window closes and opens apart from the person's normal browser. One per running copy."""
    base = st.data
    if os.path.isdir(os.path.expanduser('~/snap/chromium')) and not WINDOWS: base = os.path.expanduser('~/snap/chromium/common/composer64')   # a snap browser may only write there
    for n in range(1, 9):
        d = os.path.join(base, f'window-{n}'); f = os.path.join(d, 'composer64.pid')
        try:
            with open(f) as fh: used = State.alive(int(fh.read() or 0))
        except (OSError, ValueError): used = False
        if not used: break
    os.makedirs(d, exist_ok=True)
    with open(f, 'w') as fh: fh.write(str(os.getpid()))
    return d


def open_window(st, url, bye):
    """Opens the app window, falls back to a normal browser tab, and stops the helper once the window has been closed."""
    def run():
        for exe in browsers():
            args = [exe, '--app=' + url, '--user-data-dir=' + window_profile(st), '--no-first-run', '--no-default-browser-check', '--window-size=1400,900',
                    '--autoplay-policy=no-user-gesture-required'] + (os.environ.get('COMPOSER64_BROWSER_ARGS') or '').split()
            try: subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=system_env())
            except OSError: continue
            for _ in range(60):
                if WATCH['seen']: break
                time.sleep(.5)
            if WATCH['seen']: break
        else:
            webbrowser.open(url)
        while not WATCH['seen']: time.sleep(1)
        while WATCH['open'] or time.time() - WATCH['last'] < 6: time.sleep(.5)      # a reload is not a close
        bye()
    threading.Thread(target=run, daemon=True).start()


# ---------------------------------------------------------------- HTTP
class Handler(http.server.BaseHTTPRequestHandler):
    server_version = 'Composer64'
    protocol_version = 'HTTP/1.1'
    st = None

    def log_message(self, *a): pass

    # -- responses
    def send_json(self, obj, status=200, headers=None):
        body = json.dumps(obj).encode()
        self.send_response(status); self.send_header('Content-Type', 'application/json'); self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        for k, v in (headers or {}).items(): self.send_header(k, v)
        self.end_headers(); self.wfile.write(body)

    def fail(self, e):
        self.send_json(dict(error=e.msg, **e.extra), e.status)

    # -- security
    def host_ok(self):
        h = (self.headers.get('Host') or '').lower()
        return h in (f'127.0.0.1:{self.st.port}', f'localhost:{self.st.port}')

    def token_from_cookie(self):
        for part in (self.headers.get('Cookie') or '').split(';'):
            k, _, v = part.strip().partition('=')
            if k == 'c64t': return v
        return ''

    def good(self, tok): return bool(tok) and hmac.compare_digest(tok, self.st.token)

    def body(self):
        if self._raw is None:
            n = int(self.headers.get('Content-Length') or 0)
            if n > MAX_BODY:
                self.close_connection = True
                raise Fail(413, 'That file is too big.')
            self._raw = self.rfile.read(n) if n else b''
        return self._raw

    def jbody(self):
        try:
            d = json.loads(self.body() or b'{}')
        except ValueError:
            raise Fail(400, 'The request was not understood.')
        if not isinstance(d, dict): raise Fail(400, 'The request was not understood.')
        return d

    # -- routing
    def do_GET(self): self.route('GET')
    def do_POST(self): self.route('POST')

    _raw = None

    def route(self, method):
        self._raw = None
        try:
            if method == 'POST':
                try: self.body()          # always read the body, so a keep-alive connection stays in step
                except Fail: raise
            if not self.host_ok():
                self.close_connection = True
                return self.send_json({'error': 'Wrong host.'}, 403)
            u = urlparse(self.path); q = parse_qs(u.query)
            org = self.headers.get('Origin')
            if org and org not in (f'http://127.0.0.1:{self.st.port}', f'http://localhost:{self.st.port}'):
                return self.send_json({'error': 'Wrong origin.'}, 403)
            if u.path.startswith('/api/'):
                tok = self.headers.get('X-Token') or (q.get('t') or [''])[0]
                if not self.good(tok): return self.send_json({'error': 'Not allowed. Open Composer 64 from the app.'}, 403)
                return self.api(method, u.path, q)
            if method != 'GET': return self.send_json({'error': 'Not found.'}, 404)
            return self.static(u.path, q)
        except Fail as e:
            self.fail(e)
        except BrokenPipeError:
            pass
        except Exception as e:  # never leak a traceback to the page, never crash the helper
            try: self.send_json({'error': 'Something went wrong inside the helper: ' + type(e).__name__ + '. Try again.'}, 500)
            except Exception: pass

    def static(self, path, q):
        tok = (q.get('t') or [''])[0]
        cookie_set = {}
        if path in ('/', '/index.html'):
            if not (self.good(tok) or self.good(self.token_from_cookie())):
                return self.send_json({'error': 'Open Composer 64 from the app, or run: python3 server.py --browser'}, 403)
            with open(os.path.join(ROOT, 'web', 'index.html'), 'rb') as f:
                html = wording(f.read()).replace(b'__TOKEN__', self.st.token.encode()).replace(b'__WATCH__', b'1' if WATCH['on'] else b'0')
            return self.send_bytes(html, 'text/html; charset=utf-8', {'Set-Cookie': f'c64t={self.st.token}; Path=/; HttpOnly; SameSite=Strict'})
        if not self.good(self.token_from_cookie()):
            return self.send_json({'error': 'Not allowed.'}, 403)
        if path == '/help.md':
            return self.send_file(os.path.join(ROOT, 'docs', 'HELP.md'), 'text/markdown; charset=utf-8')
        rel = os.path.normpath(path.lstrip('/'))
        full = os.path.realpath(os.path.join(ROOT, 'web', rel))
        webroot = os.path.realpath(os.path.join(ROOT, 'web'))
        if not full.startswith(webroot + os.sep) or not os.path.isfile(full):
            return self.send_json({'error': 'Not found.'}, 404)
        ctype = {'.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.wasm': 'application/wasm', '.png': 'image/png', '.svg': 'image/svg+xml'}.get(os.path.splitext(full)[1], 'application/octet-stream')
        self.send_file(full, ctype)

    def send_file(self, p, ctype):
        try:
            with open(p, 'rb') as f: data = f.read()
        except OSError:
            return self.send_json({'error': 'Not found.'}, 404)
        self.send_bytes(wording(data) if ctype.startswith('text/') else data, ctype)

    def send_bytes(self, data, ctype, headers=None):
        self.send_response(200); self.send_header('Content-Type', ctype); self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        for k, v in (headers or {}).items(): self.send_header(k, v)
        self.end_headers(); self.wfile.write(data)

    # -- the API
    def api(self, method, path, q):
        st = self.st
        P = path[5:]
        if P == 'alive':
            with st.lock: WATCH['open'] += 1; WATCH['seen'] = True
            self.close_connection = True
            try:
                self.send_response(200); self.send_header('Content-Type', 'text/event-stream'); self.send_header('Cache-Control', 'no-store'); self.send_header('Connection', 'close'); self.end_headers()
                while True: self.wfile.write(b': here\n\n'); self.wfile.flush(); time.sleep(1)
            except OSError: return
            finally:
                with st.lock: WATCH['open'] -= 1; WATCH['last'] = time.time()
        if P == 'info':
            return self.send_json({'version': 1, 'mp3': bool(find_ffmpeg()), 'examples': not os.path.isdir(GAME_MUSIC), 'songsDir': st.songs, 'exportsDir': st.exports, 'dataDir': st.data, 'pid': os.getpid(),
                                   'exporter': os.path.exists(os.path.join(exporter_dir(), 'export.py'))})
        if P == 'prefs':
            f = os.path.join(st.data, 'prefs.json')
            if method == 'POST':
                d = self.jbody()
                for k in ('c64password',): d.pop(k, None)
                cur = read_json(f); cur.update(d); st.write_atomic(f, json.dumps(cur).encode())
                return self.send_json({'ok': True})
            return self.send_json(read_json(f))
        if P == 'songs':
            out = []
            for fn in sorted(os.listdir(st.songs)):
                if not fn.endswith(EXT): continue
                name = fn[:-len(EXT)]; p = os.path.join(st.songs, fn)
                try:
                    d = read_json(p)
                    out.append({'name': name, 'title': d.get('title', name), 'bars': d.get('bars'), 'bpm': d.get('bpm'), 'modified': os.path.getmtime(p), 'locked': bool(st.holder(name))})
                except OSError:
                    pass
            out.sort(key=lambda s: -s['modified'])
            return self.send_json(out)
        if P == 'song/new':
            d = self.jbody(); proj = valid_project(d.get('project'))
            with st.lock:
                name = st.unique(d.get('name') or proj.get('title'))
                st.acquire(name); st.write_atomic(st.path(name), dumps(proj)); st.checkpoint(name, dumps(proj))
            return self.send_json({'name': name, 'savedAt': time.time()})
        if P == 'song/open':
            name = st.clean(self.jbody().get('name'))
            with st.lock:
                if not os.path.exists(st.path(name)): raise Fail(404, f'There is no song called "{name}". It may have been moved or renamed.')
                st.acquire(name)
                try:
                    proj, repaired = st.read_song(name)
                    st.checkpoint(name, dumps(proj))
                except Fail:
                    st.release(name); raise
            return self.send_json({'name': name, 'project': proj, 'repaired': repaired, 'savedAt': os.path.getmtime(st.path(name))})
        if P == 'song/save':
            d = self.jbody(); name = st.clean(d.get('name')); proj = valid_project(d.get('project'))
            with st.lock:
                st.need_lock(name); data = dumps(proj)
                st.write_atomic(st.path(name), data)
                st.checkpoint(name, data, 0 if d.get('snapshot') else 180)
            return self.send_json({'savedAt': time.time()})
        if P == 'song/saveas':
            d = self.jbody(); name = st.clean(d.get('name')); proj = valid_project(d.get('project')); old = d.get('from')
            with st.lock:
                if os.path.exists(st.path(name)) and not d.get('overwrite') and st.clean(old) != name:
                    raise Fail(409, f'"{name}" already exists.', exists=True, suggestion=st.unique(name))
                if st.clean(name) not in st.mine: st.acquire(name)
                if os.path.exists(st.path(name)):
                    try:
                        with open(st.path(name), 'rb') as f: st.checkpoint(name, f.read())
                    except OSError: pass
                data = dumps(proj); st.write_atomic(st.path(name), data); st.checkpoint(name, data)
                if old and st.clean(old) != name: st.release(old)
            return self.send_json({'name': name, 'savedAt': time.time()})
        if P == 'song/rename':
            d = self.jbody(); old = st.clean(d.get('name')); new = st.clean(d.get('newName'))
            with st.lock:
                if new == old: return self.send_json({'name': old})
                if os.path.exists(st.path(new)): raise Fail(409, f'A song called "{new}" already exists. Pick another name.')
                st.need_lock(old); st.acquire(new)
                os.replace(st.path(old), st.path(new))
                vd = st.vdir(old)
                if os.path.isdir(vd) and not os.path.exists(st.vdir(new)): os.replace(vd, st.vdir(new))
                st.release(old)
            return self.send_json({'name': new})
        if P == 'song/close':
            name = (self.jbody().get('name') if method == 'POST' and not q.get('name') else q.get('name', [''])[0])
            if name: st.release(name)
            return self.send_json({'ok': True})
        if P == 'versions':
            name = (q.get('name') or [''])[0]
            out = []
            for t, f, p in st.version_list(name):
                try: bars = read_json(p).get('bars')
                except OSError: bars = None
                out.append({'id': f, 'time': t, 'size': os.path.getsize(p), 'bars': bars})
            return self.send_json(out)
        if P == 'song/restore':
            d = self.jbody(); name = st.clean(d.get('name')); vid = os.path.basename(str(d.get('id')))
            with st.lock:
                st.need_lock(name)
                vp = os.path.join(st.vdir(name), vid)
                if not os.path.isfile(vp): raise Fail(404, 'That version is gone.')
                with open(vp, 'rb') as f: raw = f.read()
                proj = valid_project(json.loads(raw))
                try:
                    with open(st.path(name), 'rb') as f: st.checkpoint(name, f.read())
                except OSError: pass
                st.write_atomic(st.path(name), raw)
            return self.send_json({'project': proj})
        if P == 'gamesongs': return self.send_json(game_songs())
        if P == 'gamesong':
            key = self.jbody().get('key')
            if key not in {g['key'] for g in game_songs()}: raise Fail(404, 'That game song was not found.')
            if key.startswith('examples/'): return self.send_json({'project': read_json(os.path.join(EXAMPLES, key.split('/')[1]))})
            return self.send_json({'song': read_json(os.path.join(GAME_MUSIC, key.split('/')[0], 'songs', key.split('/')[1]))})
        if P == 'midi':
            data = self.body(); name = (q.get('name') or ['song.mid'])[0]
            if data[:4] != b'MThd': raise Fail(400, 'That is not a MIDI file.')
            title = re.sub(r'\.midi?$', '', os.path.basename(name), flags=re.I)[:60] or 'Imported song'
            with tempfile.TemporaryDirectory() as td:
                mp = os.path.join(td, 'in.mid'); 
                with open(mp, 'wb') as f: f.write(data)
                song = run_worker('midi', {'path': mp, 'title': title}, timeout=60, extra_path=[os.path.join(ROOT, 'c64')])
            return self.send_json({'song': song})
        if P == 'export':
            d = self.jbody(); name = st.clean(d.get('name')); kinds = [k for k in d.get('kinds', []) if k in ('sid', 'prg', 'asm', 'bin')]
            if not kinds: raise Fail(400, 'Nothing to export.')
            chip = d.get('chip') if d.get('chip') in ('6581', '8580') else '6581'; region = d.get('region') if d.get('region') in ('pal', 'ntsc') else 'pal'
            out_dir = os.path.join(st.exports, name)
            res = build_files(st, d.get('song'), name, kinds, chip, region, out_dir)
            files = []
            for k, pth in res.items():
                rp = os.path.realpath(pth)
                if rp.startswith(os.path.realpath(st.exports) + os.sep) and os.path.isfile(rp): files.append({'kind': k, 'path': rp, 'size': os.path.getsize(rp)})
            return self.send_json({'files': files})
        if P == 'export/audio':
            name = st.clean((q.get('name') or ['song'])[0]); fmt = (q.get('format') or ['wav'])[0]
            if fmt not in ('wav', 'mp3'): raise Fail(400, 'Unknown audio type.')
            data = self.body()
            if data[:4] != b'RIFF' and len(data) > 4: raise Fail(400, 'The audio was not a WAV file.')
            out_dir = os.path.join(st.exports, name); os.makedirs(out_dir, exist_ok=True)
            wav = os.path.join(out_dir, name + '.wav')
            st.write_atomic(wav, data)
            if fmt == 'wav': files = [wav]
            else:
                FFMPEG = find_ffmpeg()
                if not FFMPEG: raise Fail(501, 'Making an .mp3 needs the free program ffmpeg, which was not found on this computer. Export .wav instead, or install ffmpeg and try again.')
                mp3 = os.path.join(out_dir, name + '.mp3')
                r = subprocess.run([FFMPEG, '-y', '-loglevel', 'error', '-i', wav, '-codec:a', 'libmp3lame', '-q:a', '2', mp3], capture_output=True, timeout=120, creationflags=NO_WINDOW, env=system_env())
                if r.returncode: raise Fail(500, 'The .mp3 could not be made: ' + r.stderr.decode('utf-8', 'replace')[-200:])
                files = [mp3]
                if not (q.get('keepwav') or [''])[0]: os.remove(wav)
            return self.send_json({'files': [{'kind': fmt, 'path': f, 'size': os.path.getsize(f)} for f in files]})
        if P == 'reveal':
            p = os.path.realpath(str(self.jbody().get('path')))
            if not p.startswith(os.path.realpath(st.exports) + os.sep) or not os.path.exists(p): raise Fail(400, 'That file is not in the Exports folder.')
            if not os.environ.get('COMPOSER64_NO_OPEN'): reveal(p)
            return self.send_json({'ok': True})
        if P == 'c64/settings':
            c = read_json(os.path.join(st.data, 'c64.json'))
            return self.send_json({'address': c.get('address', ''), 'confirm': c.get('confirm', True), 'hasPassword': bool(c.get('password'))})
        if P == 'c64/find':
            c = read_json(os.path.join(st.data, 'c64.json'))
            env = os.environ.get('COMPOSER64_C64_FIND')
            if env: cands = [x for x in env.split(',') if x]
            else:
                cands = [c['address']] if c.get('address') else []
                pre = local_prefix()
                if pre: cands += [pre + str(i) for i in range(1, 255)]
            seen = []; [seen.append(x) for x in cands if x not in seen]
            found = None
            with concurrent.futures.ThreadPoolExecutor(32) as ex:
                for addr, ver in zip(seen, ex.map(lambda a: probe_c64(a, 0.8 if env else 0.5), seen)):
                    if ver: found = (addr, ver); break
            if found:
                c['address'] = found[0]; st.write_atomic(os.path.join(st.data, 'c64.json'), json.dumps(c).encode()); os.chmod(os.path.join(st.data, 'c64.json'), 0o600)
                return self.send_json({'found': True, 'address': found[0], 'version': str(found[1])})
            return self.send_json({'found': False})
        if P == 'c64/send':
            d = self.jbody(); cf = os.path.join(st.data, 'c64.json'); c = read_json(cf)
            addr = (d.get('address') or c.get('address') or '').strip()
            pw = d.get('password') if d.get('password') else c.get('password')
            with tempfile.TemporaryDirectory() as td:
                res = build_files(st, d.get('song'), 'play', ['prg'], d.get('chip') or '6581', d.get('region') or 'pal', td)
                prg = res.get('prg')
                if not prg or not os.path.isfile(prg): raise Fail(500, 'The C64 program could not be built.')
                with open(prg, 'rb') as f: data = f.read()
            send_prg(addr, data, pw)
            c['address'] = addr; c['confirm'] = bool(d.get('confirm', c.get('confirm', True)))
            if d.get('password'): c['password'] = d['password']
            fd = os.open(cf, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600); os.write(fd, json.dumps(c).encode()); os.close(fd); os.chmod(cf, 0o600)
            return self.send_json({'ok': True})
        raise Fail(404, 'Unknown request.')


def read_json(p):
    try:
        with open(p, encoding='utf-8') as f: return json.load(f)
    except (OSError, ValueError):
        return {}


class Server(http.server.ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = False


def default_dirs():
    home = os.path.expanduser('~')
    songs = os.path.join(home, 'Music', 'Composer 64')
    if MAC: return songs, os.path.join(home, 'Library', 'Application Support', 'Composer 64')
    if WINDOWS: return songs, os.path.join(os.environ.get('LOCALAPPDATA') or home, 'Composer 64')
    return songs, os.path.join(os.environ.get('XDG_DATA_HOME') or os.path.join(home, '.local', 'share'), 'composer64')


def main():
    if len(sys.argv) == 5 and sys.argv[1] == '--worker': return worker(*sys.argv[2:])
    for n in ('stdout', 'stderr'):                    # a Windows app without a console has neither
        if getattr(sys, n) is None: setattr(sys, n, open(os.devnull, 'w'))
    songs_dir, data_dir = default_dirs()
    ap = argparse.ArgumentParser(description='Composer 64 helper')
    ap.add_argument('--songs-dir', default=songs_dir)
    ap.add_argument('--data-dir', default=data_dir)
    ap.add_argument('--port', type=int, default=0)
    ap.add_argument('--parent-pid', type=int, default=0, help='stop when this process is gone')
    ap.add_argument('--browser', action='store_true', help='open the window in the default browser')
    ap.add_argument('--app', action='store_true', help='open the window as an app of its own (Edge, Chrome or Chromium)')
    a = ap.parse_args()
    if FROZEN and not a.parent_pid and not a.browser and not os.environ.get('COMPOSER64_NO_OPEN'): a.app = True
    token = secrets.token_urlsafe(24)
    httpd = Server(('127.0.0.1', a.port), Handler)
    port = httpd.server_address[1]
    st = State(a.songs_dir, a.data_dir, token, port); Handler.st = st
    atexit.register(st.release_all)
    def bye(*_):
        st.release_all(); os._exit(0)
    signal.signal(signal.SIGTERM, bye); signal.signal(signal.SIGINT, bye)
    if hasattr(signal, 'SIGHUP'): signal.signal(signal.SIGHUP, bye)
    if a.parent_pid:
        def watch():
            while True:
                time.sleep(1)
                if not State.alive(a.parent_pid): bye()
        threading.Thread(target=watch, daemon=True).start()
    url = f'http://127.0.0.1:{port}/?t={token}'
    print(json.dumps({'port': port, 'token': token, 'url': url}), flush=True)
    spam = int(os.environ.get('COMPOSER64_TEST_SPAM') or 0)       # test only: write this many bytes to stderr and stdout, to prove the app drains both pipes
    if spam:
        def _spam():
            chunk = ('x' * 1023 + '\n')
            for _ in range(max(1, spam // 1024)):
                sys.stderr.write(chunk); sys.stderr.flush(); sys.stdout.write(chunk); sys.stdout.flush()
        threading.Thread(target=_spam, daemon=True).start()
    WATCH['on'] = a.app
    if os.environ.get('COMPOSER64_TEST_INFO'):      # for the tests: a Windows app has no output to read
        State.write_atomic(os.environ['COMPOSER64_TEST_INFO'], json.dumps({'port': port, 'token': token, 'url': url}).encode())
    if a.app:
        open_window(st, url, bye)
    elif a.browser and not os.environ.get('COMPOSER64_NO_OPEN'): webbrowser.open(url)
    try:
        httpd.serve_forever()
    finally:
        st.release_all()


if __name__ == '__main__':
    main()
