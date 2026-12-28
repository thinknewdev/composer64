#!/usr/bin/env python3
"""Writes the four example songs for Composer 64 (original tunes).   make_songs.py OUT_DIR
Melodies are written bar by bar as "note:length" in 16ths, "-" is a rest. C4 = 60."""
import json, os, pathlib, re, subprocess, sys
HERE = os.path.dirname(os.path.abspath(__file__))
NODE = 'node'
PRE = json.loads(subprocess.run([NODE, '--input-type=module', '-e',
    f"import {{presets}} from '{pathlib.Path(HERE).as_uri()}/../web/engine/compile.js'; console.log(JSON.stringify(presets()))"], capture_output=True, text=True, check=True).stdout)
PRE['chord_soft'] = dict(PRE['chord'], name='Soft chord notes', adsr=[1, 9, 6, 7], pw=0.35, pw_sweep=4, hard_restart=True, legato=False)
STEP = {'C': 0, 'D': 2, 'E': 4, 'F': 5, 'G': 7, 'A': 9, 'B': 11}


def midi(n):
    m = re.fullmatch(r'([A-G])([#b]?)(-?\d)', n)
    return STEP[m[1]] + {'#': 1, 'b': -1, '': 0}[m[2]] + 12 * (int(m[3]) + 1)


def line(bars, inst, bar, start=0):
    """list of bar strings -> notes; every bar must be exactly full"""
    out = []
    for i, s in enumerate(bars):
        r = 0
        for t in s.split():
            n, ln = t.split(':'); ln = int(ln)
            if n != '-':
                out.append({'row': (start + i) * bar + r, 'len': ln, 'note': midi(n), 'inst': inst, 'chord': None})
            r += ln
        assert r == bar, f'bar {i + 1} has {r} rows, not {bar}: {s}'
    return out


def hits(pattern, bar_no, bar):
    """'k...s...' one character per 16th: k kick, s snare, h hat"""
    kinds = {'k': 'kick', 's': 'snare', 'h': 'hat'}
    assert len(pattern) == bar, pattern
    return [{'row': bar_no * bar + i, 'kind': kinds[c]} for i, c in enumerate(pattern) if c in kinds]


def project(title, bpm, beats, bars, tracks, drums, insts, filt=None, key=None):
    p = {'format': 'tng-composer64/1', 'title': title, 'author': 'Think New Games', 'bpm': bpm, 'rows_per_beat': 4, 'beats_per_bar': beats,
         'bars': bars, 'chip': '6581', 'region': 'ntsc',
         'tracks': [{'name': n, 'notes': sorted(notes, key=lambda x: x['row']), 'inst': inst, 'chord': ch} for n, notes, inst, ch in tracks],
         'drums': {'track': 0, 'hits': sorted(drums, key=lambda h: h['row'])},
         'instruments': {i: PRE[i] for i in dict.fromkeys(insts + ['kick', 'snare', 'hat'])}, 'filter': filt, 'sfx_voice_free': False}
    if key: p['key'] = key
    return p


# chord name -> (lowest note, offsets), voiced close together so the chords move smoothly
CH = {'Am': ('A3', [0, 3, 7]), 'C': ('G3', [0, 5, 9]), 'F': ('A3', [0, 3, 8]), 'G': ('G3', [0, 4, 7]), 'E': ('G#3', [0, 3, 8]),
      'Em': ('G3', [0, 4, 9]), 'D': ('A3', [0, 5, 9]), 'B': ('F#3', [0, 5, 9]), 'A': ('A3', [0, 4, 7]), 'Bb': ('Bb3', [0, 4, 7])}


def broken(name, row, steps, each, inst, gap=0):
    """a chord played one note after another (no fast C64 chord warble): steps = which chord note, 3 = the lowest an octave up"""
    n, off = CH[name]
    tones = off + [12]
    return [{'row': row + i * each, 'len': each - gap, 'note': midi(n) + tones[k], 'inst': inst, 'chord': None} for i, k in enumerate(steps)]


def rooftop_run():
    B = 16
    prog = 'Am Am F G  Am C F G Am C F E  Am C F G Am C F/G Am  F G Am C F G E E  Am F G E'.split()
    low = {'Am': 'A1', 'C': 'C2', 'F': 'F1', 'G': 'G1', 'E': 'E1'}
    bass, ch, dr = [], [], []
    for b, c in enumerate(prog):
        halves = c.split('/') * (1 if '/' in c else 2)
        for i, up in enumerate([0, 0, 12, 0, 0, 12, 0, 12]):
            bass.append({'row': b * B + i * 2, 'len': 2, 'note': midi(low[halves[i // 4]]) + up, 'inst': 'bass', 'chord': None})
        if '/' in c:
            ch += broken(halves[0], b * B, [0, 1, 2, 1], 2, 'chord_soft') + broken(halves[1], b * B + 8, [0, 1, 2, 3], 2, 'chord_soft')
        elif 20 <= b < 28:      # the high part: the chord climbs instead of rocking
            ch += broken(c, b * B, [0, 1, 2, 3, 0, 1, 2, 3], 2, 'chord_soft')
        elif b < 4 or b >= 28:  # start and end: long calm notes
            ch += broken(c, b * B, [0, 2], 8, 'chord_soft')
        else:
            ch += broken(c, b * B, [0, 1, 2, 1, 3, 2, 1, 2], 2, 'chord_soft')
        dr += hits('k.h.s.h.k.h.s.s.' if b % 8 == 3 else 'k.h.s.h.k.k.s.h.' if b >= 4 else 'k.h.k.h.k.h.k.h.', b, B)
    a = ['E5:3 D5:3 C5:2 D5:2 E5:4 A4:2', 'G5:3 E5:3 C5:2 D5:2 E5:4 -:2', 'A5:3 G5:3 F5:2 E5:2 F5:4 C5:2', 'D5:3 E5:3 D5:2 B4:6 -:2']
    mel = line(['-:16', '-:16', '-:16', '-:8 A4:2 B4:2 C5:2 D5:2'] + a
               + [a[0], 'G5:3 E5:3 C5:2 E5:2 G5:4 -:2', 'A5:3 C6:3 A5:2 G5:2 F5:4 E5:2', 'E5:3 F5:3 E5:2 D5:2 B4:4 G#4:2']
               + a + [a[0], 'G5:3 E5:3 C5:2 E5:2 G5:4 -:2', 'A5:3 G5:3 F5:2 G5:3 A5:3 B5:2', 'A5:10 -:2 E5:2 G5:2']
               + ['A5:6 G5:2 F5:4 C5:4', 'B5:6 A5:2 G5:4 D5:4', 'C6:6 B5:2 A5:4 E5:4', 'G5:8 E5:4 G5:4',
                  'A5:6 G5:2 F5:4 A5:4', 'B5:6 C6:2 D6:4 B5:4', 'E5:4 G#5:4 B5:4 E6:4', 'D6:2 C6:2 B5:2 A5:2 G#5:6 -:2'], 'lead', B)
    mel += line(['A4:2 C5:2 E5:2 A5:2 E5:2 C5:2 A4:2 C5:2', 'A4:2 C5:2 F5:2 A5:2 F5:2 C5:2 A4:2 C5:2',
                 'B4:2 D5:2 G5:2 B5:2 G5:2 D5:2 B4:2 D5:2', 'B4:2 E5:2 G#5:2 B5:2 G#5:2 E5:2 B4:4'], 'arp', B, 28)
    return project('Rooftop Run', 150, 4, 32, [('Bass', bass, 'bass', None), ('Chords', ch, 'chord_soft', None), ('Melody', mel, 'lead', None)],
                   dr, ['bass', 'chord_soft', 'arp', 'lead'], {'route': [1], 'cutoff': 104, 'res': 5, 'mode': 'lp', 'sweep': 3, 'depth': 64}), prog


def harbor():
    B = 12
    sec_a, sec_b = 'G D Em C G Am D G'.split(), 'C D Bm Em Am D G D'.split()
    prog = sec_a + sec_a + sec_b + sec_a
    arps = {'G': 'G3 B3 D4 G4 D4 B3', 'D': 'F#3 A3 D4 F#4 D4 A3', 'Em': 'E3 G3 B3 E4 B3 G3', 'C': 'E3 G3 C4 E4 C4 G3', 'Am': 'E3 A3 C4 E4 C4 A3', 'Bm': 'F#3 B3 D4 F#4 D4 B3'}
    roots = {'G': ('G2', 'D2'), 'D': ('D2', 'A2'), 'Em': ('E2', 'B2'), 'C': ('C2', 'G2'), 'Am': ('A2', 'E2'), 'Bm': ('B2', 'F#2')}
    bass, ch, dr = [], [], []
    for b, c in enumerate(prog):
        r, f = (midi(x) for x in roots[c])
        if b < 8:
            bass.append({'row': b * B, 'len': 11, 'note': r, 'inst': 'bass_sub', 'chord': None})
        else:
            bass += [{'row': b * B + i * 4, 'len': 3, 'note': n, 'inst': 'bass_sub', 'chord': None} for i, n in enumerate((r, f, f))]
            dr += hits('k...h...h...', b, B)
        ch += [{'row': b * B + i * 2, 'len': 2, 'note': midi(n), 'inst': 'bell', 'chord': None} for i, n in enumerate(arps[c].split())]
    a = ['B4:4 D5:4 G5:4', 'F#5:8 E5:2 D5:2', 'E5:4 G5:4 B5:4', 'A5:4 G5:8', 'B4:4 D5:4 G5:4', 'E5:8 D5:2 C5:2', 'D5:4 F#5:4 A5:4']
    mel = line(a + ['G5:10 -:2'] + a + ['G5:6 -:2 G5:2 A5:2']
               + ['C6:6 B5:2 G5:4', 'A5:6 B5:2 A5:2 F#5:2', 'D5:4 F#5:4 B5:4', 'G5:10 -:2', 'C6:6 B5:2 A5:4', 'A5:6 G5:2 F#5:4', 'G5:4 B5:4 D6:4', 'C6:4 A5:4 F#5:4']
               + a + ['G5:12'], 'lead_soft', B)
    return project('Harbor at Dusk', 96, 3, 32, [('Bass', bass, 'bass_sub', None), ('Chimes', ch, 'bell', None), ('Melody', mel, 'lead_soft', None)],
                   dr, ['bass_sub', 'bell', 'lead_soft']), prog


def boss():
    B = 16
    a = 'Em Em F Em G A Bb B'.split()
    prog = 'Em Em Em Em'.split() + a + 'C D Em Em Am D B B'.split() + a + 'Em Em Em B'.split()
    low = {'Em': 'E1', 'F': 'F1', 'G': 'G1', 'A': 'A1', 'Bb': 'Bb1', 'B': 'B1', 'C': 'C2', 'D': 'D2', 'Am': 'A1'}
    riff = [(0, 2, 0), (2, 1, 0), (3, 1, 0), (4, 2, 12), (6, 1, 0), (7, 1, 0), (8, 2, 3), (10, 1, 0), (11, 1, 0), (12, 2, 6), (14, 2, 5)]
    drive = [(0, 2, 0), (2, 1, 0), (3, 1, 0), (4, 2, 12), (6, 1, 0), (7, 1, 0), (8, 2, 0), (10, 1, 0), (11, 1, 0), (12, 2, 12), (14, 2, 7)]
    bass, ch, dr = [], [], []
    for b, c in enumerate(prog):
        r = midi(low[c])
        bass += [{'row': b * B + o, 'len': n, 'note': r + up, 'inst': 'bass_saw', 'chord': None} for o, n, up in (riff if c == 'Em' and not 12 <= b < 20 else drive)]
        if 12 <= b < 20:
            ch += broken(c, b * B, [0, 1, 2, 3, 2, 1, 2, 1], 2, 'chord_soft')
        elif 2 <= b < 28 or b == 31:   # root, fifth and octave struck one at a time; the break plays over the bass alone
            root = r + 24 if r + 24 < 60 else r + 12
            ch += [{'row': b * B + o, 'len': n, 'note': root + up, 'inst': 'arp', 'chord': None} for o, n, up in ((0, 3, 0), (4, 3, 7), (8, 3, 0), (12, 2, 12), (14, 2, 7))]
        dr += hits('s.s.s.s.s.sss.ss' if b in (3, 31) else 'k.hks.h.k.k.s.h.', b, B)
    mel_a = ['E5:4 -:2 E5:2 G5:4 F5:2 E5:2', 'B4:6 -:2 D5:4 E5:4', 'F5:4 -:2 F5:2 A5:4 G5:2 F5:2', 'E5:10 -:2 B4:2 D5:2',
             'G5:3 D5:3 G5:2 B5:4 A5:2 G5:2', 'A5:3 E5:3 A5:2 C#6:4 B5:2 A5:2', 'Bb5:3 F5:3 Bb5:2 D6:4 C6:2 Bb5:2', 'B5:4 F#5:4 D#6:4 B5:4']
    mel = line(['-:16'] * 4 + mel_a + ['E6:6 D6:2 C6:4 G5:4', 'F#5:6 A5:2 D6:8', 'B5:6 C6:2 B5:4 G5:4', 'E5:12 -:4', 'C6:6 B5:2 A5:4 E5:4', 'A5:6 B5:2 C6:4 D6:4',
               'D#6:6 C6:2 B5:4 A5:4', 'F#5:4 A5:4 B5:4 D#6:4'] + mel_a, 'lead_saw', B)
    mel += line(['E5:2 G5:2 Bb5:2 G5:2 C#6:2 Bb5:2 G5:2 Bb5:2', 'F5:2 G#5:2 B5:2 G#5:2 D6:2 B5:2 G#5:2 B5:2', 'F#5:2 A5:2 C6:2 A5:2 Eb6:2 C6:2 A5:2 C6:2', 'B4:4 D#5:4 F#5:4 A5:4'], 'lead_saw', B, 28)
    p = project('Boss at the Gate', 164, 4, 32, [('Bass', bass, 'bass_saw', None), ('Chords', ch, 'arp', None), ('Melody', mel, 'lead_saw', None)],
                dr, ['bass_saw', 'arp', 'chord_soft', 'lead_saw'])
    p['instruments']['lead_saw']['adsr'] = [0, 8, 13, 6]     # louder than the ready-made sound, so it stays above the bass
    return p, prog


def your_turn():
    B = 16
    prog = 'Am F C G Am F C G F G Am C F G Am Am'.split()
    low = {'Am': 'A1', 'F': 'F1', 'C': 'C2', 'G': 'G1'}
    bass, ch, dr = [], [], []
    for b, c in enumerate(prog):
        r = midi(low[c])
        bass += [{'row': b * B + o, 'len': n, 'note': r + up, 'inst': 'bass', 'chord': None} for o, n, up in ((0, 2, 0), (4, 2, 12), (6, 2, 0), (8, 2, 0), (10, 2, 0), (12, 2, 7), (14, 2, 12))]
        ch += broken(c, b * B, [0, 1, 2, 1], 4, 'chord_soft')
        dr += hits('k.h.s.h.k.k.s.ss' if b == 15 else 'k.h.s.h.k.k.s.h.', b, B)
    return project('Your Turn (play along)', 104, 4, 16, [('Bass', bass, 'bass', None), ('Chords', ch, 'chord_soft', None), ('You', [], 'lead', None)],
                   dr, ['bass', 'chord_soft', 'lead'], {'route': [1], 'cutoff': 100, 'res': 4, 'mode': 'lp', 'sweep': 4, 'depth': 56}, {'root': 0, 'scale': 'major'}), prog


SONGS = [rooftop_run, harbor, boss, your_turn]
if __name__ == '__main__':
    out = sys.argv[1]
    os.makedirs(out, exist_ok=True)
    for f in SONGS:
        p, prog = f()
        assert len(prog) == p['bars'], (p['title'], len(prog), p['bars'])
        path = os.path.join(out, p['title'] + '.c64song')
        if os.path.exists(path): print('kept, already there:', path); continue
        json.dump(p, open(path, 'w'), indent=1)
        print('wrote', os.path.basename(path), p['bpm'], 'BPM', p['bars'], 'bars', [len(t['notes']) for t in p['tracks']], 'notes', len(p['drums']['hits']), 'drum hits')
