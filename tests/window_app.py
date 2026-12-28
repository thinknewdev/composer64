"""Starts Composer 64 the way a person does on Windows and Linux: its own window opens (hidden here), and closing it stops the helper.
COMPOSER64_HELPER=path python3 tests/window_app.py"""
import json, os, subprocess, sys, tempfile, time
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
h = os.environ.get('COMPOSER64_HELPER'); cmd = [h] if h else [sys.executable, os.path.join(ROOT, 'server.py'), '--app']
t = tempfile.mkdtemp(prefix='c64app-'); songs, data = os.path.join(t, 'Songs'), os.path.join(t, 'Data'); info = os.path.join(t, 'info.json')
env = dict(os.environ, COMPOSER64_TEST_INFO=info, COMPOSER64_NO_GAMES='1', COMPOSER64_BROWSER_ARGS=os.environ.get('COMPOSER64_BROWSER_ARGS', '--headless=new --mute-audio --remote-debugging-port=0'))
env.pop('COMPOSER64_NO_OPEN', None)
p = subprocess.Popen(cmd + ['--songs-dir', songs, '--data-dir', data], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def until(f, s):
    end = time.time() + s
    while time.time() < end:
        if f(): return True
        time.sleep(.3)
    return False


def close_window():
    """Asks the browser to close through its own control port, like clicking the X."""
    import urllib.request, base64, socket
    port, path = open(os.path.join(data, 'window-1', 'DevToolsActivePort')).read().split('\n')[:2]
    s = socket.create_connection(('127.0.0.1', int(port)), 5)
    s.sendall(f'GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {base64.b64encode(os.urandom(16)).decode()}\r\nSec-WebSocket-Version: 13\r\n\r\n'.encode())
    s.recv(4096); m = b'{"id":1,"method":"Browser.close"}'; s.sendall(bytes([0x81, 0x80 | len(m), 0, 0, 0, 0]) + m); time.sleep(.5); s.close()


ok = True
def check(name, good):
    global ok; ok = ok and good; print('  ok  ' if good else '  FAIL', name, flush=True)
try:
    check('the program starts', until(lambda: os.path.exists(info), 40))
    check('its window opens and starts a new song', until(lambda: os.path.isdir(songs) and any(f.endswith('.c64song') for f in os.listdir(songs)), 60))
    time.sleep(3); check('it keeps running while the window is open', p.poll() is None)
    close_window()
    check('closing the window stops it', until(lambda: p.poll() is not None, 40))
finally:
    if p.poll() is None: p.kill()
sys.exit(0 if ok else 1)
