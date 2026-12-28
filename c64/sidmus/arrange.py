"""Arranger: note events -> a SID song (3 voices, or 2 with voice 3 left for sound effects).

It works the way C64 composers fitted full arrangements into three voices:
  * bass on its own voice; kick and snare share that voice: a drum on a bass note becomes a short
    noise/pitch-drop "transient" at the start of the note (bass+kick), a drum between bass notes
    steals the voice for a moment (the bass comes back on the next note);
  * chords become one voice of fast arpeggio (the chord's notes cycled every frame);
  * melody gets its own voice; lower-priority lines (counter melody, broken-chord arps, echoes)
    fill that voice only where the melody rests;
  * in 2-voice mode bass+drums take voice 1 and melody > counter > chord arpeggio > arp share voice 2.
Every musical decision can be changed per track with an override file (see SIDMUSIC.md).

Song JSON ("tng-sidsong/1"):
  {"title", "bpm", "rows_per_beat", "beats_per_bar", "length_rows", "loop_row", "voices": 2|3,
   "filter": {...} | null, "instruments": {name: {...}},
   "patterns": {name: [[row, len, note|null, inst, [chord offsets]|null], ...]},
   "order": [[pattern names for voice 1], [voice 2], [voice 3]]}
"""
import copy

# ------------------------------------------------------------------ instruments
# adsr: attack, decay, sustain, release (0-15 each). pw: pulse width 0-1. pw_sweep: added to the
# 12-bit pulse width every frame (bounces between 1/8 and 7/8). vibrato: [delay frames, depth
# (a shift: 7 = strong, 9 = subtle), half-period frames]. transient: the first frames of a note
# play another waveform at a fixed, sliding pitch (drums). drum: gate off after the transient.
# legato: a new note on this instrument while the gate is still on only changes the pitch.
INSTRUMENTS = {
    'bass':    {'wave': 'pulse', 'adsr': [0, 9, 7, 5], 'pw': .40, 'pw_sweep': 6, 'hard_restart': True},
    'chord':   {'wave': 'pulse', 'adsr': [1, 8, 9, 7], 'pw': .25, 'pw_sweep': 12, 'hard_restart': False,
                'legato': True},
    'arp':     {'wave': 'pulse', 'adsr': [0, 6, 4, 5], 'pw': .20, 'pw_sweep': 5, 'hard_restart': True},
    'lead':    {'wave': 'pulse', 'adsr': [0, 10, 7, 8], 'pw': .50, 'pw_sweep': 3,
                'vibrato': [12, 8, 4], 'hard_restart': True},
    'counter': {'wave': 'pulse', 'adsr': [0, 5, 6, 4], 'pw': .50, 'pw_sweep': 0, 'hard_restart': True},
    'echo':    {'wave': 'pulse', 'adsr': [0, 8, 3, 6], 'pw': .50, 'pw_sweep': 3, 'hard_restart': True},
    'kick':    {'wave': 'pulse', 'adsr': [0, 0, 15, 4], 'pw': .50, 'hard_restart': True, 'drum': True,
                'transient': {'frames': 4, 'wave': 'pulse', 'freq': 15, 'slide': -3}},
    'snare':   {'wave': 'noise', 'adsr': [0, 0, 15, 5], 'pw': .50, 'hard_restart': True, 'drum': True,
                'transient': {'frames': 3, 'wave': 'noise', 'freq': 64, 'slide': -6}},
    'hat':     {'wave': 'noise', 'adsr': [0, 0, 12, 2], 'pw': .50, 'hard_restart': True, 'drum': True,
                'transient': {'frames': 1, 'wave': 'noise', 'freq': 192, 'slide': 0}},
}
# the transient a drum leaves on a bass note it lands on
DRUM_ON_NOTE = {
    'kick':  {'frames': 2, 'wave': 'pulse', 'freq': 16, 'slide': -5},
    'snare': {'frames': 2, 'wave': 'noise', 'freq': 64, 'slide': -6},
    'hat':   {'frames': 1, 'wave': 'noise', 'freq': 192, 'slide': 0},
}
DRUM_NOTE = {'kick': 24, 'snare': 84, 'hat': 100}
ROLE_INST = {'bass': 'bass', 'chord': 'chord', 'arp': 'arp', 'melody': 'lead', 'counter': 'counter',
             'echo': 'echo'}
NOTE_MIN, NOTE_MAX = 12, 106          # player note range (C-0 .. A#7)

DEFAULT_VOICES = {
    3: [['bass'], ['chord'], ['melody', 'counter', 'arp', 'echo']],
    2: [['bass'], ['melody', 'counter', 'chord', 'arp']],
}


def deep_update(a, b):
    for k, v in b.items():
        if isinstance(v, dict) and isinstance(a.get(k), dict):
            deep_update(a[k], v)
        else:
            a[k] = copy.deepcopy(v)
    return a


# ------------------------------------------------------------------ helpers
def _mono(notes, keep='high'):
    """One note at a time: same start -> keep the highest (or lowest), overlaps are cut."""
    notes = sorted(notes, key=lambda n: (n['row'], -n['note'] if keep == 'high' else n['note']))
    out = []
    for n in notes:
        if out and out[-1]['row'] == n['row']:
            continue
        if out and out[-1]['row'] + out[-1]['len'] > n['row']:
            out[-1]['len'] = n['row'] - out[-1]['row']
        out.append(dict(n))
    return [n for n in out if n['len'] > 0]


def _chords(notes, max_tones=4):
    """chord-role notes -> one event per start row: root = lowest note, chord = offsets."""
    by = {}
    for n in notes:
        by.setdefault(n['row'], []).append(n)
    out = []
    for row, ns in sorted(by.items()):
        pitches = sorted({n['note'] for n in ns})
        root = pitches[0]
        offs = [p - root for p in pitches]
        if len(offs) > max_tones:           # keep the root and the most distinct tones
            pcs, keep = set(), [0]
            for o in offs[1:]:
                if o % 12 not in pcs and o % 12 != 0:
                    keep.append(o)
                    pcs.add(o % 12)
            offs = keep[:max_tones]
        while offs and root + offs[-1] > NOTE_MAX:
            offs.pop()
        out.append({'row': row, 'len': max(n['len'] for n in ns), 'note': root, 'role': 'chord',
                    'chord': offs if len(offs) > 1 else None})
    return _mono(out, 'low')


def _merge(roles_notes, priority, resume, length):
    """Place notes of several roles on one voice: higher priority wins; lower-priority notes are
    cut where a higher one starts and (for roles in resume) come back in the gaps."""
    owner = [None] * length
    placed = []
    for role in priority:
        for n in roles_notes.get(role, []):
            s, e = n['row'], min(length, n['row'] + n['len'])
            r = s
            first = True
            while r < e:
                if owner[r] is not None:
                    r += 1
                    first = False
                    continue
                q = r
                while q < e and owner[q] is None:
                    q += 1
                if first or (role in resume and q - r >= 2):
                    m = dict(n, row=r, len=q - r)
                    placed.append(m)
                    for i in range(r, q):
                        owner[i] = role
                first = False
                r = q
    placed.sort(key=lambda n: n['row'])
    return placed


def _add_drums(voice, hits, length, drum_ok, retrigger_min=2):
    """Put drum hits on a voice: on a note start -> transient variant; inside a note -> the drum
    steals the voice, the note resumes after it; in a gap -> a plain drum note."""
    starts = {n['row']: n for n in voice}
    for row, kind in sorted(hits):
        if kind not in drum_ok:
            continue
        if row in starts:
            n = starts[row]
            if n.get('drum_on') in (None, 'hat') or kind == 'kick':
                n['drum_on'] = kind
            continue
        if kind == 'hat':                         # hats only fill gaps
            if any(n['row'] < row < n['row'] + n['len'] for n in voice):
                continue
        nxt = min([n['row'] for n in voice if n['row'] > row] + [length])
        for n in list(voice):
            if n['row'] < row < n['row'] + n['len']:
                end = n['row'] + n['len']
                n['len'] = row - n['row']
                rest = end - (row + 1)
                if rest >= retrigger_min and n.get('role') not in ('drum',):
                    m = dict(n, row=row + 1, len=rest)
                    m.pop('drum_on', None)
                    voice.append(m)
                    starts[row + 1] = m
                    nxt = row + 1
                break
        d = {'row': row, 'len': max(1, min(nxt - row, 4)), 'note': DRUM_NOTE[kind], 'role': 'drum',
             'drum': kind, 'chord': None}
        voice.append(d)
        starts[row] = d
    voice.sort(key=lambda n: n['row'])
    return voice


# ------------------------------------------------------------------ main
def arrange(ev, voices=3, override=None):
    ov = copy.deepcopy(override or {})
    voices = ov.get('voices_mode', voices)
    rpb = ov.get('rows_per_beat', 4)
    bpb = ev.get('beats_per_bar', 4)
    bpm = ov.get('bpm', ev['bpm'])
    length = round(ev['length_beats'] * rpb)
    bar = bpb * rpb
    transpose = ov.get('transpose', {})
    drop = set(ov.get('drop_roles', []))
    drums_cfg = {'voice': 0, 'kinds': ['kick', 'snare', 'hat'], 'hat_voice': None}
    drums_cfg.update(ov.get('drums', {}))

    # quantise to the row grid
    by_role, hits = {}, []
    for e in ev['events']:
        role = e.get('role', 'counter')
        if role in drop:
            continue
        row = round(e['t'] * rpb)
        if row >= length or row < 0:
            continue
        if role == 'drum':
            if e.get('drum') not in drop:
                hits.append((row, e.get('drum', 'snare')))
            continue
        n = e['note'] + transpose.get(role, 0) + ov.get('transpose_all', 0)
        while n < NOTE_MIN:
            n += 12
        while n > NOTE_MAX:
            n -= 12
        ln = max(1, round(e.get('dur', .25) * rpb))
        by_role.setdefault(role, []).append({'row': row, 'len': min(ln, length - row), 'note': n,
                                             'role': role, 'vel': e.get('vel', .8)})
    hits = sorted(set(hits))
    notes = {}
    for role, ns in by_role.items():
        if role == 'chord':
            notes[role] = _chords(ns, ov.get('chord_tones', 4))
        else:
            notes[role] = _mono(ns, 'low' if role == 'bass' else 'high')

    # voice plan
    plan = copy.deepcopy(ov.get('voices', DEFAULT_VOICES[voices]))
    used = {r for v in plan for r in v}
    if voices == 3 and 'voices' not in ov and not notes.get('chord'):
        plan[1] = [r for r in ('arp', 'counter') if notes.get(r)] or plan[1]
        plan[2] = [r for r in plan[2] if r not in plan[1]]
    for r in notes:                     # roles nobody asked for go to the last voice, lowest priority
        if r not in used and r not in drop:
            plan[-1].append(r)
    resume = set(ov.get('resume', ['chord', 'arp']))
    out_voices = []
    for vi, roles in enumerate(plan):
        v = _merge(notes, roles, resume, length)
        for n in v:
            n['chord'] = n.get('chord') if n['role'] == 'chord' else None
        if vi == drums_cfg['voice']:
            kinds = [k for k in drums_cfg['kinds'] if k != 'hat' or drums_cfg['hat_voice'] in (None, vi)]
            v = _add_drums(v, hits, length, kinds)
        elif drums_cfg['hat_voice'] == vi:
            v = _add_drums(v, hits, length, ['hat'])
        out_voices.append(v)

    # instruments
    insts = copy.deepcopy(INSTRUMENTS)
    deep_update(insts, ov.get('instruments', {}))
    role_inst = dict(ROLE_INST)
    role_inst.update(ov.get('role_instruments', {}))
    used_insts = {}

    def inst_for(n):
        if n['role'] == 'drum':
            name = n['drum']
        else:
            name = role_inst.get(n['role'], 'counter')
            if name not in insts:
                insts[name] = copy.deepcopy(insts['counter'])
            if n.get('drum_on'):
                base, d = name, n['drum_on']
                name = f'{base}+{d}'
                if name not in insts:
                    insts[name] = copy.deepcopy(insts[base])
                    insts[name]['transient'] = copy.deepcopy(
                        ov.get('drum_on_note', {}).get(d, DRUM_ON_NOTE[d]))
        used_insts[name] = insts[name]
        return name

    # split into bar patterns
    patterns, order = {}, []
    for vi, v in enumerate(out_voices):
        seq = []
        bars = [[] for _ in range(-(-length // bar))]
        for n in v:
            inst = inst_for(n)
            r, ln = n['row'], n['len']
            first = True
            while ln > 0:
                b = r // bar
                room = min((b + 1) * bar, length) - r
                take = min(ln, room)
                if first or n['role'] == 'chord' or take >= 4:
                    bars[b].append([r - b * bar, take, n['note'], inst, n.get('chord')])
                first = False
                r += take
                ln -= take
        for bi, evs in enumerate(bars):
            key = repr(evs)
            name = next((k for k, p in patterns.items() if repr(p) == key), None)
            if name is None:
                name = f'v{vi}b{bi}'
                patterns[name] = evs
            seq.append(name)
        order.append(seq)

    song = {'format': 'tng-sidsong/1', 'title': ov.get('title', ev.get('title', 'song')), 'bpm': bpm,
            'rows_per_beat': rpb, 'beats_per_bar': bpb, 'length_rows': length, 'loop_row': 0,
            'voices': voices, 'filter': ov.get('filter'), 'instruments': used_insts,
            'patterns': patterns, 'order': order,
            'source': ev.get('source'), 'key': ev.get('key')}
    if voices == 2:
        song['order'] = order[:2]
    return song


def song_stats(song):
    """Voices used and notes per voice (for reports)."""
    out = []
    for seq in song['order']:
        notes = sum(sum(1 for e in song['patterns'][p] if e[2] is not None) for p in seq)
        out.append(notes)
    return out
