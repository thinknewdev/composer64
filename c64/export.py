#!/usr/bin/env python3
"""Composer 64 export: song (tng-sidsong/1, made by web/engine/compile.js) -> .sid .prg .asm .bin

    export(song, out_dir, name, kinds, chip='6581', region='pal') -> {kind: path}
      kinds: any of 'sid', 'prg', 'asm', 'bin'
    command line:  export.py SONG_OR_PROJECT.json --out DIR [--name N] [--kinds sid,prg,asm,bin] [--chip 6581] [--region pal]

The packer is a port of shared/tools/sidmus/export.py (copied here so this folder stands alone) with one
extension: when the song says "joined", a note may run past the end of its bar. web/engine/pack.js is
the same packer in JavaScript (tests/sound_pack.mjs checks both make the same bytes).
Only the standard library. 64tass comes with the app (COMPOSER64_TASS says where), or from the PATH.
"""
import argparse
import json
import math
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
TASS_PATHS = ['/opt/homebrew/bin/64tass', '/usr/local/bin/64tass']
NODE_PATHS = ['/opt/homebrew/bin/node', '/usr/local/bin/node']
WAVES = {'tri': 0x10, 'triangle': 0x10, 'saw': 0x20, 'pulse': 0x40, 'square': 0x40, 'noise': 0x80, 'sync': 0x02, 'ring': 0x04}
FMODE = {'lp': 0x10, 'bp': 0x20, 'hp': 0x40, 'lp+hp': 0x50, 'notch': 0x50, 'lp+bp': 0x30}
NOTE_BASE = 12
MAX_DUR = 64
COLS = ['ad', 'sr', 'wave', 'pwlo', 'pwhi', 'pws', 'vdel', 'vdep', 'vspd', 'flags', 'tfr', 'twv', 'tfq', 'tsl']


class ExportError(Exception):
    pass


def tass():
    for p in [os.environ.get('COMPOSER64_TASS'), shutil.which('64tass')] + TASS_PATHS:
        if p and os.path.exists(p):
            return p
    raise ExportError('64tass was not found. Install it from https://tass64.sourceforge.net and try again.')


def wave_byte(w):
    if isinstance(w, int):
        return w & 0xfe
    v = 0
    for part in str(w).split('+'):
        k = part.strip()
        if k not in WAVES:
            raise ExportError(f'unknown waveform "{k}"')
        v |= WAVES[k]
    return v


def inst_bytes(i):
    a, d, s, r = i.get('adsr', [0, 9, 8, 6])
    pw = max(16, min(4080, round(i.get('pw', .5) * 4095)))
    sweep = int(i.get('pw_sweep', 0))
    vib = i.get('vibrato') or [0, 0, 1]
    tr = i.get('transient') or {}
    flags = (1 if i.get('hard_restart', True) else 0) | (2 if i.get('drum') else 0) | (4 if i.get('legato') else 0)
    return {
        'ad': (a << 4) | d, 'sr': (s << 4) | r, 'wave': wave_byte(i.get('wave', 'pulse')),
        'pwlo': pw & 255, 'pwhi': pw >> 8, 'pws': sweep & 0xff, 'vdel': int(vib[0]),
        'vdep': max(0, min(8, int(vib[1]) - 7)) if vib[1] else 0, 'vspd': max(1, int(vib[2])),
        'flags': flags, 'tfr': int(tr.get('frames', 0)), 'twv': wave_byte(tr.get('wave', 'noise')) if tr else 0,
        'tfq': int(tr.get('freq', 0)) & 0xff, 'tsl': int(tr.get('slide', 0)) & 0xff,
    }


def speeds(song):
    rps = song['bpm'] * song['rows_per_beat'] / 60.0
    s50 = round(65536 * rps / 50)
    s60 = round(65536 * rps / 60)
    if s60 < 1:
        raise ExportError('The tempo is too slow for the C64 music player.')
    if s50 >= 32768:
        raise ExportError('The tempo is too fast for the C64 music player (more than 25 steps per second).')
    return s50, s60


def loop_frames(song, rate=50, extra_rows=0):
    s = speeds(song)[0 if rate == 50 else 1]
    acc, ticks, f = (-s) & 0xffff, 0, 0
    while True:
        f += 1
        acc += s
        if acc >= 65536:
            acc -= 65536
            ticks += 1
            if ticks == song['length_rows'] + extra_rows + 1:
                return f


def encode_pattern(evs, bar_len, inst_ix, chord_ix, state=None, start=0, clamp_to=None):
    """One bar -> (pattern bytes, state at the end, rows used past the bar)."""
    out = []
    st = state or (None, None, None)
    cur = {'i': st[0], 'd': st[1], 'c': st[2]}
    pos = start

    def dur(n):
        if cur['d'] != n:
            out.append(0x80 + n - 1)
            cur['d'] = n

    def rest(n):
        while n > 0:
            k = min(n, MAX_DUR)
            dur(k)
            out.append(0x61)
            n -= k
    for row, ln, note, inst, chord in sorted(evs, key=lambda e: e[0]):
        if row < pos:
            continue
        rest(row - pos)
        ln = min(ln, bar_len - row) if clamp_to is None else min(ln, clamp_to - row)
        if ln <= 0:
            continue
        if note is None:
            rest(ln)
            pos = row + ln
            continue
        ii = inst_ix[inst]
        if cur['i'] != ii:
            out.append(0xc0 + ii)
            cur['i'] = ii
        ci = chord_ix[tuple(chord)] if chord else 0
        if cur['c'] != ci:
            out.append(0xe0 + ci)
            cur['c'] = ci
        k = min(ln, MAX_DUR)
        dur(k)
        idx = max(0, min(94, note - NOTE_BASE))
        out.append(idx + 1)
        rest(ln - k)
        pos = row + ln
    rest(bar_len - pos)
    out.append(0)
    if len(out) > 255:
        raise ExportError('One bar has too many notes for the C64 player to store.')
    return bytes(out), (cur['i'], cur['d'], cur['c']), max(0, pos - bar_len)


def build_data(songs):
    insts, inst_ix = [], {}
    chords, chord_ix = [(0,)], {(0,): 0}
    pats, pat_ix = [], {}
    meta = []
    for song in songs:
        bar_len = song['rows_per_beat'] * song['beats_per_bar']
        joined = song.get('joined') is True
        local_inst = {}
        for name, i in song['instruments'].items():
            b = inst_bytes(i)
            key = json.dumps(b, sort_keys=True)
            if key not in inst_ix:
                inst_ix[key] = len(insts)
                insts.append((f'{song["title"]}:{name}', b))
            local_inst[name] = inst_ix[key]
        for p in song['patterns'].values():
            for e in p:
                if e[4]:
                    t = tuple(e[4])
                    if t not in chord_ix:
                        chord_ix[t] = len(chords)
                        chords.append(t)
        orders, ends = [], []
        for vi in range(3):
            if vi >= len(song['order']):
                orders.append(None)
                continue
            seq, total, state, carry = [], 0, (0, 1, 0), 0
            for k, pname in enumerate(song['order'][vi]):
                evs = song['patterns'][pname]
                blen = min(bar_len, song['length_rows'] - total)
                b, state, carry = encode_pattern(evs, blen, local_inst, chord_ix, None if k == 0 else state, carry,
                                                 song['length_rows'] - total if joined else None)
                total += blen
                if b not in pat_ix:
                    pat_ix[b] = len(pats)
                    pats.append(b)
                seq.append(pat_ix[b])
            ends.append(state)
            if total != song['length_rows']:
                raise ExportError(f'voice {vi + 1} has {total} steps, expected {song["length_rows"]}')
            if len(seq) > 253:
                raise ExportError('A song can be at most 253 bars long for the C64 player.')
            orders.append(seq)
        b0 = min(bar_len, song['length_rows'])
        loops, extras = [], {}
        for vi in range(3):
            if orders[vi] is None:
                continue
            evs = song['patterns'][song['order'][vi][0]]
            lb, _, over = encode_pattern(evs, b0, local_inst, chord_ix, ends[len(loops)], 0,
                                         song['length_rows'] if joined else None)
            loops.append((vi, lb))
            extras[vi] = b0 + over
        trick = any(lb != pats[orders[vi][0]] for vi, lb in loops)
        loop_pos = 0
        if trick:
            loop_pos = 1
            for vi, lb in loops:
                if lb not in pat_ix:
                    pat_ix[lb] = len(pats)
                    pats.append(lb)
                orders[vi].append(pat_ix[lb])
        s50, s60 = speeds(song)
        f = song.get('filter') or {}
        route = 0
        for v in f.get('route', []):
            route |= 1 << v
        first = next(vi for vi in range(3) if orders[vi] is not None)
        ex = extras[first] if trick else 0
        meta.append({'title': song['title'], 's50': s50, 's60': s60, 'orders': orders,
                     'vmask': sum(1 << v for v in range(3) if orders[v] is not None),
                     'fcut': int(f.get('cutoff', 0)) & 0xff, 'fres': ((int(f.get('res', 0)) & 15) << 4) | route,
                     'fmode': FMODE.get(f.get('mode', 'lp'), 0x10) if route else 0,
                     'fswp': int(f.get('sweep', 0)), 'fdep': int(f.get('depth', 0)),
                     'loop_frames': loop_frames(song, 50, ex), 'loop_pos': loop_pos,
                     'length_rows': song['length_rows'], 'song_frames': loop_frames(song) - 1})
    if len(insts) > 32:
        raise ExportError(f'This song uses {len(insts)} different sounds (counting drum variations) and the C64 player holds 32.')
    if len(chords) > 16:
        raise ExportError(f'This song uses {len(chords) - 1} different kinds of chord and the C64 player holds 15.')
    if len(pats) > 255:
        raise ExportError(f'This song has {len(pats)} different bars of notes and the C64 player holds 255.')
    size = 64 + len(insts) * 20 + sum(len(c) + 2 for c in chords) + sum(len(p) + 2 for p in pats) + sum(len(o) + 2 for m in meta for o in m['orders'] if o is not None)
    if size > DATA_LIMIT:
        raise ExportError(f'This song is too big for the C64 player: it needs about {size // 1000} KB and there is room for about {DATA_LIMIT // 1000} KB.')
    return {'songs': meta, 'insts': insts, 'chords': chords, 'patterns': pats}


DATA_LIMIT = 34000      # the player and its data sit at $1000 and must end below $9f00 (under that is the BASIC ROM)


def _bytes(vals, per=16):
    vals = list(vals)
    if not vals:
        return '        .byte 0\n'
    return ''.join('        .byte ' + ', '.join(f'${v:02x}' for v in vals[i:i + per]) + '\n' for i in range(0, len(vals), per))


def write_asm(data, path, comment=''):
    S = data['songs']
    o = [f'; {os.path.basename(path)} - SID music data for music.asm (made by Composer 64)\n']
    if comment:
        o.append(f'; {comment}\n')
    for i, s in enumerate(S):
        o.append(f';   song {i}: {s["title"]}\n')
    o.append(f'md_nsongs .byte {len(S)}\n')
    for name, key in [('spd50_lo', lambda s: s['s50'] & 255), ('spd50_hi', lambda s: s['s50'] >> 8),
                      ('spd60_lo', lambda s: s['s60'] & 255), ('spd60_hi', lambda s: s['s60'] >> 8),
                      ('vmask', lambda s: s['vmask']), ('fcut', lambda s: s['fcut']), ('fres', lambda s: s['fres']),
                      ('fmode', lambda s: s['fmode']), ('fswp', lambda s: s['fswp']), ('fdep', lambda s: s['fdep'])]:
        o.append(f'md_{name}\n' + _bytes(key(s) for s in S))
    for v in range(3):
        o.append(f'md_ord{v}_lo .byte ' + ', '.join(f'<md_o{i}_{v}' if s['orders'][v] is not None else '<md_onone' for i, s in enumerate(S)) + '\n')
        o.append(f'md_ord{v}_hi .byte ' + ', '.join(f'>md_o{i}_{v}' if s['orders'][v] is not None else '>md_onone' for i, s in enumerate(S)) + '\n')
    o.append('; instruments (columns): ' + ', '.join(re.sub(r'[^ -~]', '?', n) for n, _ in data['insts']) + '\n')
    for c in COLS:
        o.append(f'md_i_{c}\n' + _bytes(b[c] for _, b in data['insts']))
    o.append('md_ch_len\n' + _bytes(len(c) for c in data['chords']))
    o.append('md_ch_off\n' + _bytes(v for c in data['chords'] for v in (list(c) + [0, 0, 0, 0])[:4]))
    n = len(data['patterns'])
    o.append('md_pat_lo .byte ' + ', '.join(f'<md_p{i}' for i in range(n)) + '\n')
    o.append('md_pat_hi .byte ' + ', '.join(f'>md_p{i}' for i in range(n)) + '\n')
    o.append('md_onone .byte $ff, 0\n')
    for i, s in enumerate(S):
        for v in range(3):
            if s['orders'][v] is not None:
                o.append(f'md_o{i}_{v}\n' + _bytes(s['orders'][v] + [0xff, s['loop_pos']]))
    for i, p in enumerate(data['patterns']):
        o.append(f'md_p{i}\n' + _bytes(p))
    o.append('md_end\n')
    with open(path, 'w', encoding='utf-8', newline='\n') as f:
        f.write(''.join(o))


BIN_WRAPPER = """; music binary: init $1000 (A = song), play $1003. Made by Composer 64.
mus_zp = $fb
MUS_SFXLOCK = 0
sys_hook = $c3c5        ; only used by mus_install (not called here)
        * = $1000
        jmp minit
        jmp mus_tick
minit   pha
        lda $02a6       ; PAL -> called at 50 Hz, NTSC -> 60 Hz
        and #1
        eor #1
        jsr mus_init
        pla
        jmp mus_play
        .include "music.asm"
        .include "data.asm"
mbin_end
"""


def _run_tass(main_src, data, extra_files, out, labels=None):
    with tempfile.TemporaryDirectory() as t:
        write_asm(data, os.path.join(t, 'data.asm'))
        shutil.copy(os.path.join(HERE, 'music.asm'), os.path.join(t, 'music.asm'))
        for k, v in (extra_files or {}).items():
            with open(os.path.join(t, k), 'w', encoding='utf-8', newline='\n') as f:
                f.write(v)
        with open(os.path.join(t, 'main.asm'), 'w', encoding='utf-8', newline='\n') as f:
            f.write(main_src)
        o = os.path.join(t, 'out.bin')
        cmd = [tass(), '-C', '-B', '--nostart', '-I', t, '-o', o, os.path.join(t, 'main.asm')]
        if labels:
            cmd[1:1] = ['-l', labels]
        r = subprocess.run(cmd, capture_output=True, text=True, errors='replace', creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        if r.returncode:
            raise ExportError('64tass failed:\n' + r.stdout + r.stderr)
        with open(o, 'rb') as f:
            b = f.read()
    return b


def psid(body, path, title, author='', released='', load=0x1000, init=0x1000, play=0x1003, songs=1, ntsc=False, model='6581'):
    def s32(t):
        return t.encode('latin1', 'replace')[:31].ljust(32, b'\0')
    flags = ((2 << 2) if ntsc else (1 << 2)) | ((1 if model == '6581' else 2) << 4)
    hdr = struct.pack('>4sHHHHHHHI', b'PSID', 2, 0x7c, 0, init, play, songs, 1, 0)
    hdr += s32(title) + s32(author) + s32(released)
    hdr += struct.pack('>HBBBB', flags, 0, 0, 0, 0)
    assert len(hdr) == 0x7c
    with open(path, 'wb') as f:
        f.write(hdr + struct.pack('<H', load) + body)


# ---------------------------------------------------------------- the .prg player screen
def screen_code(ch):
    o = ord(ch)
    if 'a' <= ch <= 'z':
        return o - 96          # letters: screen codes 1-26 (upper case set)
    if 'A' <= ch <= 'Z':
        return o - 64
    if ch == '@':
        return 0
    if 32 <= o <= 63:
        return o
    return 63                  # '?'


def put(buf, row, col, text):
    for i, ch in enumerate(text):
        if 0 <= col + i < 40:
            buf[row * 40 + col + i] = screen_code(ch)


def centre(text, width=40):
    text = text[:width]
    return (width - len(text)) // 2


def player_screen(song, chip, region):
    rows = [32] * 1000
    cols = [15] * 25
    put(rows, 1, centre('COMPOSER 64'), 'COMPOSER 64')
    cols[1] = 15
    for c in range(40):
        rows[3 * 40 + c] = 64        # horizontal line
    cols[3] = 11
    title = (song.get('title') or 'UNTITLED')[:38]
    put(rows, 5, centre(title), title)
    cols[5] = 1
    author = ('BY ' + song['author'])[:38] if song.get('author') else ''
    if author:
        put(rows, 7, centre(author), author)
    cols[7] = 15
    bar_len = song['rows_per_beat'] * song['beats_per_bar']
    nbars = -(-song['length_rows'] // bar_len)
    line = f'BAR 001 OF {nbars:03d}'
    put(rows, 9, centre(line), line)
    cols[9] = 15
    names = ['VOICE 1', 'VOICE 2', 'VOICE 3']
    free = len(song['order']) < 3
    for v in range(3):
        r = 12 + v * 2
        put(rows, r, 4, names[v])
        cols[r] = (14, 7, 13)[v]
        if v == 2 and free:
            put(rows, r, 12, 'FREE FOR GAME SOUNDS')
    info = f'{int(song["bpm"]) if float(song["bpm"]).is_integer() else song["bpm"]} BPM    {"NTSC" if region == "ntsc" else "PAL"}    {chip}'
    put(rows, 19, centre(info), info)
    cols[19] = 11
    put(rows, 23, centre('SPACE = PAUSE / PLAY'), 'SPACE = PAUSE / PLAY')
    cols[23] = 11
    return rows, cols, bar_len, nbars


def build_prg(song, data, chip='6581', region='pal'):
    rows, cols, bar_len, nbars = player_screen(song, chip, region)
    s = data['songs'][0]
    screen = '        .byte ' + '\n        .byte '.join(', '.join(str(b) for b in rows[i:i + 40]) for i in range(0, 1000, 40)) + '\n'
    colors = '        .byte ' + ', '.join(str(c) for c in cols) + '\n'
    v3free = 1 if len(song['order']) < 3 else 0
    line = f'BAR 001 OF {nbars:03d}'
    bardig = 0x0400 + 9 * 40 + centre(line) + 4
    pausetxt = 0x0400 + 21 * 40 + 17
    src = SHOW.replace('{barlen}', str(bar_len)).replace('{nbars}', str(nbars)).replace('{length}', str(song['length_rows'])) \
        .replace('{v3free}', str(v3free)).replace('{bardig}', str(bardig)).replace('{pausetxt}', str(pausetxt)) \
        .replace('{screen}', screen.rstrip('\n')).replace('{colors}', colors.rstrip('\n'))
    b = _run_tass(src, data, {}, None, labels=os.environ.get('COMPOSER64_LABELS'))
    return b


def export(song, out_dir, name, kinds=('sid', 'prg', 'asm', 'bin'), chip='6581', region='pal'):
    """Write the song as the requested kinds. Returns {kind: path}."""
    os.makedirs(out_dir, exist_ok=True)
    safe = re.sub(r'[^A-Za-z0-9._ -]', '_', name).strip() or 'song'
    data = build_data([song])
    out = {}
    ntsc = region == 'ntsc'
    title = song.get('title') or safe
    author = song.get('author') or ''
    if 'asm' in kinds:
        p = os.path.join(out_dir, safe + '.asm')
        write_asm(data, p, f'{title}')
        out['asm'] = p
    need_bin = 'bin' in kinds or 'sid' in kinds
    if need_bin:
        body = _run_tass(BIN_WRAPPER, data, {}, None)
    if 'bin' in kinds:
        p = os.path.join(out_dir, safe + '.bin')
        with open(p, 'wb') as f:
            f.write(struct.pack('<H', 0x1000) + body)
        out['bin'] = p
    if 'sid' in kinds:
        p = os.path.join(out_dir, safe + '.sid')
        psid(body, p, title, author, (str(time.localtime().tm_year) + ' ' + author).strip(), ntsc=ntsc, model=chip)
        out['sid'] = p
    if 'prg' in kinds:
        p = os.path.join(out_dir, safe + '.prg')
        body = build_prg(song, data, chip, region)
        with open(p, 'wb') as f:
            f.write(struct.pack('<H', 0x0801) + body)
        out['prg'] = p
    return out


def compile_project(path):
    """A project file needs the one compiler, web/engine/compile.js, so run it with node."""
    node = next((p for p in [shutil.which('node')] + NODE_PATHS if p and os.path.exists(p)), None)
    if not node:
        raise ExportError('node was not found, so a project file cannot be compiled here. Export from the window, which sends the compiled song.')
    cli = os.path.join(HERE, '..', 'web', 'engine', 'cli.mjs')
    r = subprocess.run([node, cli, 'compile', path], capture_output=True, text=True)
    if r.returncode:
        raise ExportError('compile failed: ' + r.stderr)
    return json.loads(r.stdout)


def main(argv=None):
    ap = argparse.ArgumentParser(description='Composer 64 export')
    ap.add_argument('song', help='a song (tng-sidsong/1) or a project (.c64song) as JSON')
    ap.add_argument('--out', required=True)
    ap.add_argument('--name')
    ap.add_argument('--kinds', default='sid,prg,asm,bin')
    ap.add_argument('--chip', default=None)
    ap.add_argument('--region', default=None)
    a = ap.parse_args(argv)
    with open(a.song, encoding='utf-8') as f:
        obj = json.load(f)
    chip, region = a.chip, a.region
    if obj.get('format') == 'tng-composer64/1':
        chip = chip or obj.get('chip')
        region = region or obj.get('region')
        song = compile_project(a.song)
    else:
        song = obj
    name = a.name or os.path.splitext(os.path.basename(a.song))[0]
    try:
        res = export(song, a.out, name, a.kinds.split(','), chip or '6581', region or 'pal')
    except ExportError as e:
        print('Export failed: ' + str(e), file=sys.stderr)
        return 1
    for k, v in res.items():
        print(k, v)
    return 0


SHOW = open(os.environ.get('COMPOSER64_SHOW') or os.path.join(HERE, 'show.asm'), encoding='utf-8').read() if os.path.exists(os.environ.get('COMPOSER64_SHOW') or os.path.join(HERE, 'show.asm')) else ''   # COMPOSER64_SHOW: a different template, for the tests

if __name__ == '__main__':
    sys.exit(main())
