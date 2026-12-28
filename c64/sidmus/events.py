"""Note-event JSON: the common input every source is turned into before arranging.

    {"format": "tng-sidevents/1", "title": "Title", "bpm": 96, "beats_per_bar": 4,
     "length_beats": 128,
     "events": [
        {"t": 0.0, "dur": 4.0, "note": 57, "role": "chord", "vel": 0.5},
        {"t": 0.0, "dur": 0.7, "note": 45, "role": "bass"},
        {"t": 1.0, "role": "drum", "drum": "snare", "vel": 0.8}, ...]}

t and dur are in beats (quarter notes), note is a MIDI number (60 = middle C), vel 0-1 (optional).
Roles: bass, chord (notes starting together form one chord), arp (a monophonic broken-chord
line), melody, counter (second melody/harmony line), echo, drum (drum = kick | snare | hat).
Unknown roles are kept and can be placed with an override ("voices").
"""
import json
import struct

ROLES = ('bass', 'chord', 'arp', 'melody', 'counter', 'echo', 'drum')
DRUMS = ('kick', 'snare', 'hat')


def _readb(path):
    with open(path, 'rb') as f:
        return f.read()


def new(title, bpm, length_beats, beats_per_bar=4, **extra):
    d = {'format': 'tng-sidevents/1', 'title': title, 'bpm': float(bpm), 'beats_per_bar': beats_per_bar,
         'length_beats': float(length_beats), 'events': []}
    d.update(extra)
    return d


def load(path):
    with open(path, encoding='utf-8') as f:
        d = json.load(f)
    if 'events' not in d:
        raise SystemExit(f'{path}: not a note-event JSON')
    d.setdefault('beats_per_bar', 4)
    if 'length_beats' not in d:
        end = max((e['t'] + e.get('dur', 0.25) for e in d['events']), default=4)
        bpb = d['beats_per_bar']
        d['length_beats'] = float(-(-end // bpb) * bpb)
    for e in d['events']:
        e.setdefault('vel', 0.8)
        e.setdefault('dur', 0.25)
        if e.get('role') == 'drum':
            e.setdefault('drum', 'snare')
    return d


def save(d, path):
    import os
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    d = dict(d)
    d['events'] = sorted(d['events'], key=lambda e: (e['t'], e.get('role', ''), e.get('note', 0)))
    with open(path, 'w', encoding='utf-8') as f:
        f.write('{\n')
        keys = [k for k in d if k != 'events']
        for k in keys:
            f.write(f'  {json.dumps(k)}: {json.dumps(d[k])},\n')
        f.write('  "events": [\n')
        rows = []
        for e in d['events']:
            e = {k: (round(v, 4) if isinstance(v, float) else v) for k, v in e.items()}
            rows.append('    ' + json.dumps(e))
        f.write(',\n'.join(rows) + '\n  ]\n}\n')


# ------------------------------------------------------------------ MIDI (format 0/1), pure Python
GM_DRUMS = {35: 'kick', 36: 'kick', 37: 'snare', 38: 'snare', 39: 'snare', 40: 'snare',
            42: 'hat', 44: 'hat', 46: 'hat', 49: 'hat', 51: 'hat', 57: 'hat', 59: 'hat'}


def _vlq(b, i):
    v = 0
    while True:
        c = b[i]
        i += 1
        v = (v << 7) | (c & 0x7f)
        if not c & 0x80:
            return v, i


def read_midi(path, roles=None, title=None):
    """MIDI file -> note events. roles maps track or channel to a role, e.g. {"ch10": "drum",
    "t1": "melody", "t2": "bass"}. Without it: channel 10 = drums, the lowest-pitched track =
    bass, the highest = melody, tracks playing 3+ notes at once = chord, the rest = counter."""
    b = _readb(path)
    if b[:4] != b'MThd':
        raise SystemExit(f'{path}: not a MIDI file')
    hl = struct.unpack('>I', b[4:8])[0]
    fmt, ntrk, div = struct.unpack('>HHH', b[8:14])
    if div & 0x8000:
        raise SystemExit('SMPTE-timed MIDI files are not supported')
    i = 8 + hl
    tempo = None
    notes = []          # (tick, dur_ticks, note, vel, track, channel)
    for tn in range(ntrk):
        if b[i:i + 4] != b'MTrk':
            break
        ln = struct.unpack('>I', b[i + 4:i + 8])[0]
        j, end = i + 8, i + 8 + ln
        tick, status, on = 0, 0, {}
        while j < end:
            dt, j = _vlq(b, j)
            tick += dt
            c = b[j]
            if c & 0x80:
                status = c
                j += 1
            if status == 0xff:
                typ = b[j]
                l, j = _vlq(b, j + 1)
                if typ == 0x51 and tempo is None:
                    tempo = (b[j] << 16) | (b[j + 1] << 8) | b[j + 2]
                j += l
                continue
            if status in (0xf0, 0xf7):
                l, j = _vlq(b, j)
                j += l
                continue
            hi, ch = status & 0xf0, status & 0x0f
            if hi in (0xc0, 0xd0):
                j += 1
                continue
            d1, d2 = b[j], b[j + 1]
            j += 2
            if hi == 0x90 and d2:
                on.setdefault((ch, d1), []).append((tick, d2))
            elif hi in (0x80, 0x90):
                st = on.get((ch, d1))
                if st:
                    t0, v = st.pop(0)
                    notes.append((t0, tick - t0, d1, v, tn, ch))
        i = end
    bpm = 60_000_000 / tempo if tempo else 120.0
    groups = {}
    for n in notes:
        key = 'ch10' if n[5] == 9 else f't{n[4]}'
        groups.setdefault(key, []).append(n)
    roles = dict(roles or {})
    melodic = [k for k in groups if k != 'ch10' and k not in roles]
    if melodic:
        avg = {k: sum(n[2] for n in groups[k]) / len(groups[k]) for k in melodic}
        poly = {}
        for k in melodic:
            ons = {}
            for n in groups[k]:
                ons[n[0]] = ons.get(n[0], 0) + 1
            poly[k] = sum(1 for v in ons.values() if v >= 3) / max(1, len(ons))
        for k in melodic:
            if poly[k] > 0.3:
                roles[k] = 'chord'
        rest = sorted([k for k in melodic if k not in roles], key=lambda k: avg[k])
        if rest:
            roles.setdefault(rest[0], 'bass')
        if len(rest) > 1:
            roles.setdefault(rest[-1], 'melody')
        for k in rest[1:-1]:
            roles.setdefault(k, 'counter')
    roles.setdefault('ch10', 'drum')
    d = new(title or path.rsplit('/', 1)[-1].rsplit('.', 1)[0], round(bpm, 3), 4)
    for key, ns in groups.items():
        role = roles.get(key, 'counter')
        for t0, dt, n, v, tn, ch in ns:
            e = {'t': t0 / div, 'dur': max(dt, 1) / div, 'vel': v / 127}
            if role == 'drum':
                dr = GM_DRUMS.get(n)
                if not dr:
                    continue
                e.update(role='drum', drum=dr)
            else:
                e.update(role=role, note=n)
            d['events'].append(e)
    end = max((e['t'] + e['dur'] for e in d['events']), default=4)
    d['length_beats'] = float(-(-end // 4) * 4)
    return d


def write_midi(d, path):
    """Note events -> a format 1 MIDI file (for tests and for opening in a DAW)."""
    div = 96
    tracks = {}
    for e in d['events']:
        key = e.get('role', 'counter')
        tracks.setdefault(key, []).append(e)

    def vlq(v):
        out = [v & 0x7f]
        v >>= 7
        while v:
            out.insert(0, (v & 0x7f) | 0x80)
            v >>= 7
        return bytes(out)
    chunks = []
    tempo = round(60_000_000 / d['bpm'])
    chunks.append(b'\x00\xff\x51\x03' + tempo.to_bytes(3, 'big') + b'\x00\xff\x2f\x00')
    inv = {v: k for k, v in GM_DRUMS.items() if k in (36, 38, 42)}
    for ti, (role, evs) in enumerate(tracks.items()):
        ch = 9 if role == 'drum' else ti % 9
        msgs = []
        for e in evs:
            n = inv[e['drum']] if role == 'drum' else e['note']
            v = max(1, min(127, round(e.get('vel', .8) * 127)))
            t0 = round(e['t'] * div)
            t1 = t0 + max(1, round(e.get('dur', .25) * div))
            msgs.append((t0, 1, bytes([0x90 | ch, n, v])))
            msgs.append((t1, 0, bytes([0x80 | ch, n, 0])))
        msgs.sort(key=lambda m: (m[0], m[1]))
        out, last = b'', 0
        for t, _, m in msgs:
            out += vlq(t - last) + m
            last = t
        chunks.append(out + b'\x00\xff\x2f\x00')
    body = b''.join(b'MTrk' + struct.pack('>I', len(c)) + c for c in chunks)
    with open(path, 'wb') as f:
        f.write(b'MThd' + struct.pack('>IHHH', 6, 1, len(chunks), div) + body)
