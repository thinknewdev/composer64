"""Tests for server.py: security, songs folder, versions, locks, MIDI import, export, and sending to a (fake) C64.
Run:  python3 tests/window_server_test.py      (COMPOSER64_HELPER=path tests a finished build instead of server.py)
Nothing here touches the real C64 or the real ~/Music folder: a fake C64 listens on localhost."""
import http.server, json, os, shutil, signal, struct, subprocess, sys, tempfile, threading, time, unittest, urllib.error, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HELPER = os.environ.get('COMPOSER64_HELPER')
CMD = [HELPER] if HELPER else [sys.executable, os.path.join(ROOT, 'server.py')]
WIN = os.name == 'nt'


def read_info(p, f):
    for _ in range(600):
        if os.path.exists(f):
            with open(f) as h: d = json.load(h)
            os.remove(f); return d
        if p.poll() is not None: raise RuntimeError('the helper stopped at once')
        time.sleep(.05)
    raise RuntimeError('the helper did not start')


procs = []
with open(os.path.join(ROOT, 'tests', 'fixtures', 'song.json'), encoding='utf-8') as _f: SONG = json.load(_f)


class Srv:
    def __init__(self, tmp, env=None, extra=()):
        self.tmp = tmp
        e = dict(os.environ, COMPOSER64_NO_OPEN='1', COMPOSER64_NO_GAMES='1', COMPOSER64_TEST_INFO=os.path.join(tmp, f'info-{time.time_ns()}.json'), **(env or {}))
        self.p = subprocess.Popen([*CMD, '--songs-dir', os.path.join(tmp, 'Songs'), '--data-dir', os.path.join(tmp, 'Data'), *extra],
                                  stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=e, text=True)
        procs.append(self.p)
        info = read_info(self.p, e['COMPOSER64_TEST_INFO'])
        self.port, self.token, self.url = info['port'], info['token'], info['url']
        self.songs = os.path.join(tmp, 'Songs'); self.data = os.path.join(tmp, 'Data')

    def call(self, path, body=None, method=None, raw=None, token=True, host=None, headers=None):
        h = dict(headers or {})
        if token is True: h['X-Token'] = self.token
        elif token: h['X-Token'] = token
        data = None
        if raw is not None: data = raw; h['Content-Type'] = 'application/octet-stream'
        elif body is not None: data = json.dumps(body).encode(); h['Content-Type'] = 'application/json'
        req = urllib.request.Request(f'http://127.0.0.1:{self.port}{path}', data=data, method=method or ('POST' if data is not None else 'GET'), headers=h)
        if host: req.add_unredirected_header('Host', host)
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.status, json.loads(r.read() or b'{}')
        except urllib.error.HTTPError as e:
            b = e.read()
            try: return e.code, json.loads(b)
            except ValueError: return e.code, {'raw': b[:100]}

    def stop(self):
        self.p.terminate()
        try: self.p.wait(5)
        except subprocess.TimeoutExpired: self.p.kill()


def proj(title='T', bars=4, n=2):
    return {'format': 'tng-composer64/1', 'title': title, 'bpm': 120, 'rows_per_beat': 4, 'beats_per_bar': 4, 'bars': bars, 'chip': '6581', 'region': 'pal',
            'tracks': [{'name': 'Bass', 'notes': [{'row': i * 4, 'len': 4, 'note': 45, 'inst': 'bass', 'chord': None} for i in range(n)]}, {'name': 'Chords', 'notes': []}, {'name': 'Melody', 'notes': []}],
            'drums': {'track': 0, 'hits': [{'row': 0, 'kind': 'kick'}]}, 'instruments': {}, 'filter': None, 'sfx_voice_free': False}


class FakeC64(http.server.BaseHTTPRequestHandler):
    mode = 'ok'; got = []
    def log_message(self, *a): pass
    def do_GET(self):
        b = json.dumps({'version': '3.12 fake', 'errors': []}).encode(); self.send_response(200); self.send_header('Content-Length', str(len(b))); self.end_headers(); self.wfile.write(b)
    def do_POST(self):
        n = int(self.headers.get('Content-Length') or 0); body = self.rfile.read(n)
        FakeC64.got.append({'path': self.path, 'pw': self.headers.get('X-Password'), 'len': len(body), 'head': body[:2]})
        if FakeC64.mode == 'password' or (FakeC64.mode == 'ok' and self.headers.get('X-Password') != 'secret'): code, out = 403, b'{"errors":["forbidden"]}'
        elif FakeC64.mode == 'refuse': code, out = 200, json.dumps({'errors': ['PRG file not valid']}).encode()
        elif FakeC64.mode == 'http500': code, out = 500, b'{"errors":["internal"]}'
        else: code, out = 200, b'{"errors":[]}'
        self.send_response(code); self.send_header('Content-Length', str(len(out))); self.end_headers(); self.wfile.write(out)


def midi_bytes():
    def vlq(n):
        b = [n & 0x7f]; n >>= 7
        while n: b.append((n & 0x7f) | 0x80); n >>= 7
        return bytes(reversed(b))
    ev = b''
    t = 0
    for i, note in enumerate([48, 52, 55, 60, 64, 67, 72, 76]):
        ev += vlq(0 if i == 0 else 0) + bytes([0x90, note, 90]) + vlq(240) + bytes([0x80, note, 0])
    ev += vlq(0) + b'\xff\x2f\x00'
    trk = b'MTrk' + struct.pack('>I', len(ev)) + ev
    return b'MThd' + struct.pack('>IHHH', 6, 0, 1, 480) + trk


class T(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix='c64srv-'); cls.s = Srv(cls.tmp)

    @classmethod
    def tearDownClass(cls):
        cls.s.stop(); shutil.rmtree(cls.tmp, ignore_errors=True)

    # ---- security
    def test_01_token_and_host(self):
        s = self.s
        self.assertEqual(s.call('/api/info', token=False)[0], 403)
        self.assertEqual(s.call('/api/info', token='wrong')[0], 403)
        self.assertEqual(s.call('/api/info')[0], 200)
        self.assertEqual(s.call('/api/info', host='evil.example.com')[0], 403)
        self.assertEqual(s.call('/api/info', host=f'127.0.0.1:{s.port + 1}')[0], 403)
        self.assertEqual(s.call('/api/info', headers={'Origin': 'http://evil.example.com'})[0], 403)

    def test_02_static_needs_cookie_and_stays_in_web(self):
        s = self.s
        try: urllib.request.urlopen(f'http://127.0.0.1:{s.port}/', timeout=5); self.fail('index served without token')
        except urllib.error.HTTPError as e: self.assertEqual(e.code, 403)
        r = urllib.request.urlopen(s.url, timeout=5); html = r.read().decode()
        self.assertIn(s.token, html); self.assertIn('HttpOnly', r.headers['Set-Cookie']); self.assertIn('SameSite=Strict', r.headers['Set-Cookie'])
        cookie = r.headers['Set-Cookie'].split(';')[0]
        for bad in ('/../server.py', '/%2e%2e/server.py', '/app/../../server.py', '/..%2fPLAN.md'):
            req = urllib.request.Request(f'http://127.0.0.1:{s.port}{bad}', headers={'Cookie': cookie})
            try: body = urllib.request.urlopen(req, timeout=5).read(); self.assertNotIn(b'argparse', body, bad); self.assertNotIn(b'Composer 64: a Mac app', body, bad)
            except urllib.error.HTTPError as e: self.assertIn(e.code, (403, 404), bad)
        req = urllib.request.Request(f'http://127.0.0.1:{s.port}/app/main.js', headers={'Cookie': cookie}); self.assertEqual(urllib.request.urlopen(req, timeout=5).status, 200)

    @unittest.skipIf(WIN or not shutil.which('lsof'), 'needs lsof')
    def test_03_listens_on_loopback_only(self):
        out = subprocess.run([shutil.which('lsof'), '-a', '-nP', '-p', str(self.s.p.pid), '-iTCP', '-sTCP:LISTEN'], capture_output=True, text=True).stdout
        self.assertIn(f'127.0.0.1:{self.s.port}', out); self.assertNotIn('*:', out)

    # ---- songs
    def test_10_names_are_cleaned_and_nothing_escapes(self):
        s = self.s
        for bad in ('../../evil', '/etc/passwd', 'a/b\\c', '..', '...', ''):
            st, d = s.call('/api/song/new', {'name': bad, 'project': proj()})
            self.assertEqual(st, 200, bad)
            real = os.path.realpath(os.path.join(s.songs, d['name'] + '.c64song'))
            self.assertEqual(os.path.dirname(real), os.path.realpath(s.songs), bad)
            self.assertNotIn('/', d['name'])
        self.assertFalse(os.path.exists(os.path.join(self.tmp, 'evil.c64song')))
        # nothing outside the songs and data folders is written
        top = sorted(os.listdir(self.tmp)); self.assertEqual(top, ['Data', 'Songs'])

    def test_11_new_never_overwrites(self):
        s = self.s
        _, a = s.call('/api/song/new', {'name': 'Same', 'project': proj('A')}); _, b = s.call('/api/song/new', {'name': 'Same', 'project': proj('B')})
        self.assertNotEqual(a['name'], b['name'])
        self.assertEqual(s.call('/api/song/open', {'name': a['name']})[1]['project']['title'], 'A')

    def test_12_save_open_roundtrip_and_versions_keep_10(self):
        s = self.s
        _, a = s.call('/api/song/new', {'name': 'Round', 'project': proj('R')}); name = a['name']
        for i in range(14):
            st, _ = s.call('/api/song/save', {'name': name, 'project': proj('R%d' % i, n=i + 1), 'snapshot': True}); self.assertEqual(st, 200)
            time.sleep(0.01)
        st, d = s.call('/api/song/open', {'name': name}); self.assertEqual(d['project']['title'], 'R13'); self.assertEqual(len(d['project']['tracks'][0]['notes']), 14)
        st, v = s.call('/api/versions?name=' + name); self.assertEqual(len(v), 10)
        # restore an old one; current state is kept as a version first
        old = v[-1]['id']; st, r = s.call('/api/song/restore', {'name': name, 'id': old}); self.assertEqual(st, 200)
        self.assertEqual(s.call('/api/song/open', {'name': name})[1]['project']['title'], r['project']['title'])
        st, v2 = s.call('/api/versions?name=' + name); self.assertLessEqual(len(v2), 10)

    def test_13_saveas_asks_before_replacing(self):
        s = self.s
        _, a = s.call('/api/song/new', {'name': 'Orig', 'project': proj('O')}); s.call('/api/song/new', {'name': 'Target', 'project': proj('TG')})
        st, d = s.call('/api/song/saveas', {'name': 'Target', 'project': proj('NEW'), 'from': a['name']})
        self.assertEqual(st, 409); self.assertTrue(d['exists']); self.assertIn('suggestion', d)
        self.assertEqual(s.call('/api/song/open', {'name': 'Target'})[1]['project']['title'], 'TG')
        st, d = s.call('/api/song/saveas', {'name': 'Target', 'project': proj('NEW'), 'from': a['name'], 'overwrite': True}); self.assertEqual(st, 200)
        self.assertEqual(s.call('/api/song/open', {'name': 'Target'})[1]['project']['title'], 'NEW')
        self.assertTrue(len(s.call('/api/versions?name=Target')[1]) >= 2)   # the replaced one is kept

    def test_14_damaged_file_is_repaired_from_a_version(self):
        s = self.s
        _, a = s.call('/api/song/new', {'name': 'Dmg', 'project': proj('GOOD')})
        s.call('/api/song/close', {'name': 'Dmg'})
        with open(os.path.join(s.songs, 'Dmg.c64song'), 'w') as f: f.write('{ this is not json')
        st, d = s.call('/api/song/open', {'name': 'Dmg'}); self.assertEqual(st, 200); self.assertTrue(d['repaired']); self.assertEqual(d['project']['title'], 'GOOD')
        self.assertTrue(any(f.startswith('Dmg.c64song.damaged-') for f in os.listdir(s.songs)))   # the bad file is kept, not deleted

    def test_15_rename(self):
        s = self.s
        _, a = s.call('/api/song/new', {'name': 'Before', 'project': proj('x')}); st, d = s.call('/api/song/rename', {'name': 'Before', 'newName': 'After'})
        self.assertEqual(d['name'], 'After'); self.assertFalse(os.path.exists(os.path.join(s.songs, 'Before.c64song')))
        s.call('/api/song/new', {'name': 'Busy', 'project': proj('x')}); self.assertEqual(s.call('/api/song/rename', {'name': 'After', 'newName': 'Busy'})[0], 409)

    def test_16_list_songs(self):
        s = self.s; st, d = s.call('/api/songs'); self.assertEqual(st, 200); self.assertTrue(len(d) >= 3); self.assertTrue(all('name' in x and 'modified' in x for x in d))

    def test_17_bad_project_is_refused(self):
        self.assertEqual(self.s.call('/api/song/new', {'name': 'x', 'project': {'nope': 1}})[0], 400)
        self.assertEqual(self.s.call('/api/song/save', {'name': 'x', 'project': 'str'})[0], 400)

    # ---- two copies of the app must not fight over one song
    def test_20_lock_between_two_helpers(self):
        s = self.s; _, a = s.call('/api/song/new', {'name': 'Shared', 'project': proj('S1')})
        s.call('/api/song/save', {'name': a['name'], 'project': proj('S1')})
        # a second helper (a second copy of the app) on the same songs folder
        s2 = Srv.__new__(Srv); s2.tmp = self.tmp
        e = dict(os.environ, COMPOSER64_NO_OPEN='1', COMPOSER64_NO_GAMES='1', COMPOSER64_TEST_INFO=os.path.join(self.tmp, 'Data', 'info2.json'))
        s2.p = subprocess.Popen([*CMD, '--songs-dir', s.songs, '--data-dir', os.path.join(self.tmp, 'Data2')], stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=e, text=True)
        procs.append(s2.p); info = read_info(s2.p, e['COMPOSER64_TEST_INFO']); s2.port, s2.token = info['port'], info['token']; s2.songs = s.songs
        try:
            st, d = s2.call('/api/song/open', {'name': a['name']}); self.assertEqual(st, 423); self.assertIn('another Composer 64 window', d['error'])
            st, d = s2.call('/api/song/save', {'name': a['name'], 'project': proj('INTRUDER')}); self.assertEqual(st, 423)
            self.assertEqual(s.call('/api/song/open', {'name': a['name']})[1]['project']['title'], 'S1')   # the owner's file was not touched
            s.call('/api/song/close', {'name': a['name']})
            self.assertEqual(s2.call('/api/song/open', {'name': a['name']})[0], 200)   # free after the first lets go
            self.assertEqual(s.call('/api/song/save', {'name': a['name'], 'project': proj('X')})[0], 423)
        finally:
            s2.p.terminate(); s2.p.wait(5)
        # lock of a dead helper does not block
        lockf = os.path.join(s.songs, '.locks', a['name'] + '.lock')
        self.assertEqual(s.call('/api/song/open', {'name': a['name']})[0], 200)

    # ---- game songs, MIDI
    def test_30_example_songs(self):
        s = self.s; st, d = s.call('/api/gamesongs'); self.assertEqual(st, 200); self.assertGreaterEqual(len(d), 4, len(d))
        st, g = s.call('/api/gamesong', {'key': d[0]['key']}); self.assertEqual(st, 200); self.assertIn((g.get('project') or g.get('song'))['format'], ('tng-composer64/1', 'tng-sidsong/1'))
        self.assertEqual(s.call('/api/gamesong', {'key': '../../PLAN.md'})[0], 404)

    def test_31_midi_import(self):
        s = self.s; st, d = s.call('/api/midi?name=scale.mid', raw=midi_bytes()); self.assertEqual(st, 200, d)
        self.assertEqual(d['song']['format'], 'tng-sidsong/1'); self.assertEqual(d['song']['title'], 'scale')
        st, d = s.call('/api/midi?name=bad.mid', raw=b'not midi at all'); self.assertEqual(st, 400); self.assertIn('MIDI', d['error'])

    # ---- export
    def test_40_export_files(self):
        s = self.s; song = SONG
        st, d = s.call('/api/export', {'song': song, 'name': 'My Export', 'kinds': ['sid', 'prg', 'asm', 'bin'], 'chip': '6581', 'region': 'pal'})
        self.assertEqual(st, 200, d); kinds = {f['kind'] for f in d['files']}; self.assertEqual(kinds, {'sid', 'prg', 'asm', 'bin'})
        for f in d['files']:
            self.assertTrue(f['path'].startswith(os.path.join(os.path.realpath(s.songs), 'Exports', 'My Export') + os.sep)); self.assertGreater(f['size'], 20)
        sid = [f for f in d['files'] if f['kind'] == 'sid'][0]['path']; self.assertEqual(open(sid, 'rb').read(4), b'PSID')
        prg = [f for f in d['files'] if f['kind'] == 'prg'][0]['path']; self.assertEqual(open(prg, 'rb').read(2), b'\x01\x08')
        self.assertEqual(s.call('/api/export', {'song': song, 'name': 'x', 'kinds': ['exe']})[0], 400)

    def test_41_audio_export_and_reveal_guard(self):
        s = self.s; wav = b'RIFF' + struct.pack('<I', 36) + b'WAVEfmt ' + b'\0' * 28
        st, d = s.call('/api/export/audio?name=Tune&format=wav', raw=wav); self.assertEqual(st, 200); self.assertTrue(os.path.isfile(d['files'][0]['path']))
        self.assertEqual(s.call('/api/export/audio?name=Tune&format=exe', raw=wav)[0], 400)
        self.assertEqual(s.call('/api/reveal', {'path': '/etc/hosts'})[0], 400)
        self.assertEqual(s.call('/api/reveal', {'path': d['files'][0]['path']})[0], 200)

    # ---- the C64 (fake, on localhost)
    def test_50_c64_send(self):
        s = self.s; song = SONG
        fake = http.server.ThreadingHTTPServer(('127.0.0.1', 0), FakeC64); threading.Thread(target=fake.serve_forever, daemon=True).start(); addr = f'127.0.0.1:{fake.server_address[1]}'
        body = {'song': song, 'address': addr, 'chip': '6581', 'region': 'pal', 'confirm': True}
        try:
            FakeC64.mode = 'ok'; FakeC64.got.clear()
            st, d = s.call('/api/c64/send', dict(body, password='secret')); self.assertEqual(st, 200, d)
            self.assertEqual(FakeC64.got[0]['path'], '/v1/runners:run_prg'); self.assertEqual(FakeC64.got[0]['pw'], 'secret'); self.assertEqual(FakeC64.got[0]['head'], b'\x01\x08'); self.assertGreater(FakeC64.got[0]['len'], 100)
            # password saved in a 0600 file and never returned
            cf = os.path.join(s.data, 'c64.json'); self.assertTrue(os.path.isfile(cf))
            if not WIN: self.assertEqual(oct(os.stat(cf).st_mode & 0o777), '0o600')
            st, c = s.call('/api/c64/settings'); self.assertTrue(c['hasPassword']); self.assertNotIn('secret', json.dumps(c)); self.assertEqual(c['address'], addr)
            st, d = s.call('/api/c64/send', body); self.assertEqual(st, 200, d)   # uses the saved password
            FakeC64.got.clear(); FakeC64.mode = 'password'
            st, d = s.call('/api/c64/send', dict(body, password='nope')); self.assertEqual(st, 401); self.assertIn('password is wrong', d['error'])
            FakeC64.mode = 'refuse'; st, d = s.call('/api/c64/send', body); self.assertEqual(st, 502); self.assertIn('refused the file', d['error']); self.assertIn('PRG file not valid', d['error'])
            FakeC64.mode = 'http500'; st, d = s.call('/api/c64/send', body); self.assertEqual(st, 502); self.assertIn('refused', d['error'])
        finally:
            fake.shutdown()
        st, d = s.call('/api/c64/send', dict(body, address=addr)); self.assertEqual(st, 504); self.assertIn('No C64 answered', d['error']); self.assertIn('Find my C64', d['error'])
        self.assertEqual(s.call('/api/c64/send', dict(body, address='http://evil/x'))[0], 400)
        self.assertEqual(s.call('/api/c64/send', dict(body, address='a b;rm'))[0], 400)
        # the password never appears in anything the helper prints
        s.stop(); time.sleep(.2); err = s.p.stderr.read(); out = s.p.stdout.read(); self.assertNotIn('secret', err + out)
        type(self).s = Srv(self.tmp)

    def test_51_find_uses_candidates_only_in_test(self):
        fake = http.server.ThreadingHTTPServer(('127.0.0.1', 0), FakeC64); threading.Thread(target=fake.serve_forever, daemon=True).start(); addr = f'127.0.0.1:{fake.server_address[1]}'
        s = Srv(self.tmp, env={'COMPOSER64_C64_FIND': addr + ',127.0.0.1:1'})
        try:
            st, d = s.call('/api/c64/find', {}); self.assertTrue(d['found']); self.assertEqual(d['address'], addr)
            s.stop(); s = Srv(self.tmp, env={'COMPOSER64_C64_FIND': '127.0.0.1:1'}); st, d = s.call('/api/c64/find', {}); self.assertFalse(d['found'])
        finally:
            fake.shutdown(); s.stop()

    # ---- the helper must stop with the app
    def test_60_stops_when_parent_dies(self):
        parent = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)']); procs.append(parent)
        s = Srv(self.tmp, extra=('--parent-pid', str(parent.pid)))
        self.assertEqual(s.call('/api/info')[0], 200)
        parent.kill(); parent.wait()
        for _ in range(40):
            if s.p.poll() is not None: break
            time.sleep(0.2)
        self.assertIsNotNone(s.p.poll(), 'helper kept running after its parent died')
        self.assertFalse(os.path.exists(os.path.join(s.songs, '.locks', 'zzz')))

    @unittest.skipIf(WIN, 'Windows has no SIGTERM; a leftover lock of a stopped copy is ignored there (test 20)')
    def test_61_lock_released_on_sigterm(self):
        s = Srv(self.tmp); _, a = s.call('/api/song/new', {'name': 'Lk', 'project': proj()}); lf = os.path.join(s.songs, '.locks', a['name'] + '.lock')
        self.assertTrue(os.path.exists(lf)); s.p.send_signal(signal.SIGTERM); s.p.wait(5); self.assertFalse(os.path.exists(lf))


def cleanup():
    for p in procs:
        if p.poll() is None:
            p.kill()

if __name__ == '__main__':
    try: unittest.main(verbosity=2)
    finally: cleanup()
