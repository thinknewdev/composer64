// compile.js - project (tng-composer64/1) <-> song (tng-sidsong/1), limits in plain words, presets.
// Pure functions: runs in the browser, in the audio worklet's host page and in Node.
import { presets as presetList, allKnownInstruments, DRUM_ON_NOTE, DRUM_NOTE, GROUPS } from './presets.js';
import { buildData, instBytes, speeds, COLS, PackError } from './pack.js';

export { GROUPS };
export const PROJECT_FORMAT = 'tng-composer64/1';
export const SONG_FORMAT = 'tng-sidsong/1';
export const NOTE_MIN = 12, NOTE_MAX = 106;       // C-0 .. A#7, what the player can play
export const MAX_NOTE_ROWS = 64;                  // longest single event; longer notes are joined (see compile)
export const MAX_BARS = 253;
const DRUM_KINDS = ['kick', 'snare', 'hat'];

export function presets() { return presetList(); }

export function limits_() {
  return { notes: [NOTE_MIN, NOTE_MAX], instruments: 32, chordShapes: 15, patterns: 255, bars: MAX_BARS,
    chordTones: 4, tracks: 3, noteRows: MAX_NOTE_ROWS, rowsPerSecond: 25 };
}

export function emptyProject() {
  const p = presetList();
  return {
    format: PROJECT_FORMAT, title: 'My song', author: '',
    bpm: 120, rows_per_beat: 4, beats_per_bar: 4, bars: 16, chip: '6581', region: 'pal',
    tracks: [{ name: 'Bass', notes: [] }, { name: 'Chords', notes: [] }, { name: 'Melody', notes: [] }],
    drums: { track: 0, hits: [] },
    instruments: { bass: p.bass, chord: p.chord, lead: p.lead, kick: p.kick, snare: p.snare, hat: p.hat },
    filter: null, sfx_voice_free: false,
  };
}

const clone = (x) => JSON.parse(JSON.stringify(x));
const noteName = (m) => ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'][((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);

function barLen(p) { return Math.max(1, Math.round(p.rows_per_beat * p.beats_per_bar)); }
function lengthRows(p) { return barLen(p) * Math.max(1, Math.round(p.bars)); }

function normChord(c) {
  if (!c || !Array.isArray(c)) return null;
  const u = [...new Set(c.map(x => Math.round(x)).filter(x => x >= 0 && x <= 36))].sort((a, b) => a - b);
  if (u.length < 2) return null;
  if (u[0] !== 0) { const b = u[0]; for (let i = 0; i < u.length; i++) u[i] -= b; }
  return u.slice(0, 4);
}

function instLibrary(p) {
  const lib = allKnownInstruments();
  for (const [k, v] of Object.entries(p.instruments || {})) lib[k] = v;
  return lib;
}
function instFor(lib, id, fallback) {
  if (lib[id]) return id;
  return fallback;
}

// the notes of one track as a clean one-voice list: sorted, no overlaps, inside the song
function trackEvents(track, length, lib, fallbackInst) {
  const notes = (track && track.notes || []).filter(n => n && Number.isFinite(n.row) && Number.isFinite(n.note) && n.row >= 0 && n.row < length)
    .map(n => ({ row: Math.round(n.row), len: Math.max(1, Math.round(n.len || 1)), note: Math.round(n.note),
      inst: instFor(lib, n.inst, fallbackInst), chord: normChord(n.chord), role: 'note' }));
  notes.sort((a, b) => a.row - b.row);
  const out = [];
  for (const n of notes) {
    while (n.note < NOTE_MIN) n.note += 12;
    while (n.note > NOTE_MAX) n.note -= 12;
    if (n.chord) { while (n.chord.length > 1 && n.note + n.chord[n.chord.length - 1] > NOTE_MAX + 1) n.chord.pop(); if (n.chord.length < 2) n.chord = null; }
    if (out.length && out[out.length - 1].row === n.row) { out[out.length - 1] = n; continue; }
    if (out.length && out[out.length - 1].row + out[out.length - 1].len > n.row) out[out.length - 1].len = n.row - out[out.length - 1].row;
    n.len = Math.min(n.len, length - n.row);
    out.push(n);
  }
  return out;
}

// Port of arrange._add_drums: drum hits go onto one voice. On a note start the note gets a short
// drum "transient"; inside a note the drum steals the voice for a moment; in a gap it is a drum note.
function addDrums(voice, hits, length, drumOk) {
  const starts = new Map(voice.map(n => [n.row, n]));
  const sorted = hits.slice().sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  for (const [row, kind] of sorted) {
    if (!drumOk.includes(kind)) continue;
    if (starts.has(row)) {
      const n = starts.get(row);
      if (n.drum_on === undefined || n.drum_on === 'hat' || kind === 'kick') n.drum_on = kind;
      continue;
    }
    if (kind === 'hat' && voice.some(n => n.row < row && row < n.row + n.len)) continue;
    let nxt = length;
    for (const n of voice) if (n.row > row && n.row < nxt) nxt = n.row;
    for (const n of voice.slice()) {
      if (n.row < row && row < n.row + n.len) {
        const end = n.row + n.len;
        n.len = row - n.row;
        const rest = end - (row + 1);
        if (rest >= 2 && n.role !== 'drum') {
          const m = Object.assign({}, n, { row: row + 1, len: rest });
          delete m.drum_on;
          voice.push(m);
          starts.set(row + 1, m);
          nxt = row + 1;
        }
        break;
      }
    }
    const d = { row, len: Math.max(1, Math.min(nxt - row, 4)), note: DRUM_NOTE[kind], role: 'drum', drum: kind, chord: null, inst: kind };
    voice.push(d);
    starts.set(row, d);
  }
  voice.sort((a, b) => a.row - b.row);
  return voice;
}

export function compile(project) {
  const p = project;
  const rpb = Math.round(p.rows_per_beat) || 4, bpb = Math.round(p.beats_per_bar) || 4;
  const bar = rpb * bpb, length = lengthRows(p);
  const lib = instLibrary(p);
  const nVoices = p.sfx_voice_free ? 2 : 3;
  const fallback = ['bass', 'chord', 'lead'];
  const dr = p.drums || {};
  const hits = (dr.hits || []).filter(h => h && h.row >= 0 && h.row < length && DRUM_KINDS.includes(h.kind)).map(h => [Math.round(h.row), h.kind]);
  const dtrack = Number.isInteger(dr.track) ? dr.track : 0;
  const insts = {};
  const useInst = (name, base) => { if (!(name in insts)) insts[name] = clone(base); return name; };
  const voices = [];
  for (let v = 0; v < nVoices; v++) {
    let ev = trackEvents(p.tracks[v], length, lib, fallback[v] in lib ? fallback[v] : 'lead');
    if (v === dtrack && hits.length) ev = addDrums(ev, hits.map(h => h.slice()), length, DRUM_KINDS);
    voices.push(ev);
  }
  // instruments of each event; drum-on-note variants; long notes are cut into <= 64 row pieces
  const final = voices.map((ev) => {
    const out = [];
    let lastEnd = -1, lastAlt = 0;
    for (const n of ev) {
      let name;
      let base = lib[n.inst] || lib.lead || presetList().lead;
      if (n.role === 'drum') {
        name = useInst(n.drum, lib[n.drum] || presetList()[n.drum]);
      } else {
        name = useInst(n.inst, base);
        if (n.drum_on) {
          const vn = `${n.inst}+${n.drum_on}`;
          const d = clone(base);
          d.transient = clone(DRUM_ON_NOTE[n.drum_on]);
          name = useInst(vn, d);
        }
      }
      if (n.len <= MAX_NOTE_ROWS) { out.push([n.row, n.len, n.note, name, n.chord]); lastEnd = n.row + n.len; lastAlt = 0; continue; }
      // a long note: the same note again on a "legato" copy of the sound, which only continues
      // the pitch while the gate is on, so nothing is struck again and nothing is audible
      const alt = (lastEnd === n.row && lastAlt === 1) ? 2 : 1;
      const lname = name + '~'.repeat(alt);
      const li = clone(insts[name]); li.legato = true; li.hard_restart = false; delete li.transient;
      if (insts[name].transient && n.drum_on) li.transient = clone(insts[name].transient);
      useInst(lname, li);
      let r = n.row, left = n.len;
      while (left > 0) {
        const k = Math.min(left, MAX_NOTE_ROWS);
        out.push([r, k, n.note, lname, n.chord]);
        r += k; left -= k;
      }
      lastEnd = n.row + n.len; lastAlt = alt;
    }
    return out;
  });
  // bars: events grouped by the bar they start in (a note may run on into the next bar)
  const nBars = Math.ceil(length / bar);
  const patterns = {}, order = [];
  const names = new Map();
  final.forEach((evs, vi) => {
    const bars = Array.from({ length: nBars }, () => []);
    for (const e of evs) {
      const b = Math.floor(e[0] / bar);
      bars[b].push([e[0] - b * bar, e[1], e[2], e[3], e[4]]);
    }
    const seq = [];
    bars.forEach((list, bi) => {
      const key = JSON.stringify(list);
      let name = names.get(key);
      if (!name) { name = `v${vi}b${bi}`; names.set(key, name); patterns[name] = list; }
      seq.push(name);
    });
    order.push(seq);
  });
  const f = p.filter ? clone(p.filter) : null;
  return {
    format: SONG_FORMAT, title: p.title || 'song', author: p.author || '', bpm: p.bpm, rows_per_beat: rpb, beats_per_bar: bpb,
    length_rows: length, loop_row: 0, voices: nVoices, filter: f, instruments: insts, patterns, order, joined: true,
  };
}

// ---------------------------------------------------------------------------------------------
// Existing game songs -> project (a copy; the game song is never written back)
export function importSong(song) {
  const rpb = song.rows_per_beat || 4, bpb = song.beats_per_bar || 4, bar = rpb * bpb;
  const length = song.length_rows;
  const bars = Math.ceil(length / bar);
  const lib = presetList();
  const insts = {};
  const hits = [];
  let drumVoice = null;
  const tracks = [];
  const nv = song.order.length;
  const trackNames = nv === 2 ? ['Bass', 'Melody'] : ['Bass', 'Chords', 'Melody'];
  for (let v = 0; v < 3; v++) {
    const notes = [];
    if (v < nv) {
      song.order[v].forEach((pname, bi) => {
        for (const e of song.patterns[pname]) {
          const [row, len, note, inst, chord] = e;
          if (note === null || note === undefined) continue;
          const src = song.instruments[inst] || {};
          const abs = bi * bar + row;
          let id = inst, kind = null;
          if (src.drum || DRUM_KINDS.includes(inst)) {
            // a drum in a gap of this voice: it becomes a drum row hit
            hits.push({ row: abs, kind: DRUM_KINDS.includes(inst) ? inst : 'snare' });
            drumVoice = drumVoice === null ? v : drumVoice;
            if (!insts[inst] && DRUM_KINDS.includes(inst)) insts[inst] = clone(src);
            continue;
          }
          const m = /^(.*)\+(kick|snare|hat)$/.exec(inst);
          if (m) {
            id = m[1]; kind = m[2];
            hits.push({ row: abs, kind });
            drumVoice = drumVoice === null ? v : drumVoice;
            if (!insts[id]) { const b = clone(song.instruments[id] || src); if (!song.instruments[id]) delete b.transient; insts[id] = b; }
          } else if (!insts[id]) insts[id] = clone(src);
          const n = { row: abs, len, note, inst: id, chord: chord && chord.length > 1 ? chord.slice() : null };
          const prev = notes[notes.length - 1];
          notes.push(n);
        }
      });
    }
    tracks.push({ name: trackNames[v] || 'Track ' + (v + 1), notes });
  }
  // the arranger cut a note short where a drum took the voice: put the two halves back together
  // only when they are the same note with a one row gap (it re-splits the same way on compile)
  for (const k of DRUM_KINDS) if (!insts[k]) insts[k] = clone(song.instruments[k] || presetList()[k]);
  delete insts[''];
  for (const [id, ins] of Object.entries(insts)) { if (!ins.name) ins.name = id; }
  return {
    format: PROJECT_FORMAT, title: song.title || 'song', author: song.author || '', bpm: song.bpm,
    rows_per_beat: rpb, beats_per_bar: bpb, bars, chip: '6581', region: 'pal', tracks,
    drums: { track: drumVoice === null ? 0 : drumVoice, hits: hits.sort((a, b) => a.row - b.row) },
    instruments: insts, filter: song.filter ? clone(song.filter) : null, sfx_voice_free: nv === 2,
  };
}

// ---------------------------------------------------------------------------------------------
// limits: what the C64 cannot do, said in plain words. Errors stop an export, warnings are changes.
export function limits(project) {
  const p = project;
  const out = [];
  const add = (level, message, track = null, row = null) => out.push({ level, message, track, row });
  const rpb = Math.round(p.rows_per_beat) || 4, bpb = Math.round(p.beats_per_bar) || 4;
  const bar = rpb * bpb, length = lengthRows(p);
  const tn = (t) => (p.tracks[t] && p.tracks[t].name) || `Track ${t + 1}`;
  const barOf = (row) => Math.floor(row / bar) + 1;
  const where = (row) => `bar ${barOf(row)}, beat ${Math.floor((row % bar) / rpb) + 1}`;

  const rps = p.bpm * rpb / 60;
  if (!(p.bpm > 0)) add('error', 'The tempo has to be more than zero.');
  else if (rps * 65536 / 50 >= 32768) {
    const max = Math.floor(24.9 * 60 / rpb);
    add('error', `The C64 music player cannot keep up with this tempo. Slow it down to ${max} beats per minute or less.`);
  } else if (rps * 65536 / 60 < 1) add('error', 'This tempo is too slow for the C64 music player. Speed it up.');
  if (p.bars > MAX_BARS) add('error', `A song can be at most ${MAX_BARS} bars long for the C64 player. This one has ${p.bars}. Delete some bars.`);
  if (!(p.bars >= 1)) add('error', 'The song needs at least one bar.');
  if (p.tracks.length !== 3) add('error', 'A song has exactly three tracks, because the C64 chip has three voices.');
  const lib = instLibrary(p);
  const nVoices = p.sfx_voice_free ? 2 : 3;
  if (p.sfx_voice_free && p.tracks[2] && p.tracks[2].notes.length) {
    add('warning', `The third track is kept free for game sound effects, so the ${p.tracks[2].notes.length === 1 ? 'note' : p.tracks[2].notes.length + ' notes'} on it will not be played or exported. Turn that setting off to use it.`, 2);
  }
  const dtrack = p.drums && Number.isInteger(p.drums.track) ? p.drums.track : 0;
  for (let t = 0; t < 3; t++) {
    const seen = new Map();
    const list = (p.tracks[t] && p.tracks[t].notes || []).slice().sort((a, b) => a.row - b.row);
    list.forEach((n, i) => {
      if (n.row >= length) { add('warning', `A note in "${tn(t)}" is after the end of the song (${where(n.row)}) and will not be played.`, t, n.row); return; }
      if (n.note < NOTE_MIN || n.note > NOTE_MAX) {
        add('warning', `The note ${noteName(n.note)} on "${tn(t)}" (${where(n.row)}) is outside what the C64 player can play (${noteName(NOTE_MIN)} to ${noteName(NOTE_MAX)}). It will be moved by whole octaves.`, t, n.row);
      }
      if (seen.has(n.row)) add('warning', `Two notes start together on "${tn(t)}" (${where(n.row)}). One voice plays one note at a time, so only the last one is kept. Use a chord for several notes.`, t, n.row);
      seen.set(n.row, true);
      const next = list[i + 1];
      if (next && next.row > n.row && n.row + n.len > next.row) {
        add('warning', `A note on "${tn(t)}" (${where(n.row)}) runs into the next one. It will be cut short where the next note starts.`, t, n.row);
      }
      if (n.row + n.len > length) add('warning', `A note on "${tn(t)}" (${where(n.row)}) runs past the end of the song and will be cut where the song loops.`, t, n.row);
      if (n.chord && n.chord.length > 4) add('warning', `A chord on "${tn(t)}" (${where(n.row)}) has ${n.chord.length} notes. The C64 plays at most 4 notes in a chord, so the highest are left out.`, t, n.row);
      if (n.chord && n.chord.length > 1 && n.note + Math.max(...n.chord) > NOTE_MAX + 1) add('warning', `A chord on "${tn(t)}" (${where(n.row)}) goes higher than the C64 player can reach. Its top notes will be left out.`, t, n.row);
      if (n.inst && !lib[n.inst]) add('warning', `A note on "${tn(t)}" (${where(n.row)}) uses a sound that is no longer in this song. It will use a plain lead sound.`, t, n.row);
    });
  }
  if (p.drums && p.drums.hits && p.drums.hits.length && dtrack >= nVoices) {
    add('warning', 'The drums are set to play on the track that is kept free for sound effects, so they will not be played.', dtrack);
  }
  // exact memory limits need the real packing
  try {
    const song = compile(p);
    for (const [name, inst] of Object.entries(song.instruments)) {
      try { instBytes(inst); } catch (e) { add('error', `The sound "${(lib[name] && lib[name].name) || name}" has a setting the C64 does not know: ${e.message}.`); }
    }
    const data = buildData([song]);
    if (data.insts.length > 26) add('warning', `This song uses ${data.insts.length} different sounds. The C64 player has room for 32, so you are getting close.`);
    if (data.patterns.length > 230) add('warning', `This song has ${data.patterns.length} different bars of notes. The C64 player has room for 255, so you are getting close.`);
  } catch (e) {
    if (e instanceof PackError) {
      if (e.code === 'instruments') add('error', `This song uses ${e.info.n} different sounds (counting drum variations), and the C64 player holds 32. Use fewer different sounds, or make some of them the same.`);
      else if (e.code === 'chords') add('error', `This song uses ${e.info.n} different kinds of chord, and the C64 player holds 15. Use fewer different chord types.`);
      else if (e.code === 'patterns') add('error', `This song has ${e.info.n} different bars of notes, and the C64 player holds 255. Repeat more bars exactly, or make the song shorter.`);
      else if (e.code === 'patternbytes') add('error', 'One bar has too many notes for the C64 player to store. Take some notes out of the busiest bar, or use longer notes.');
      else if (e.code === 'memory') add('error', `This song is too big for the C64 player (it needs about ${Math.round(e.info.size / 1000)} KB and there is room for about ${Math.round(e.info.limit / 1000)} KB). Repeat more bars exactly, use fewer different bars, or make the song shorter.`);
      else if (e.code === 'bars') add('error', `A song can be at most ${MAX_BARS} bars long for the C64 player.`);
      else if (e.code === 'tempo') { /* already said above */ }
      else add('error', 'The C64 player cannot store this song: ' + e.message);
    } else throw e;
  }
  // filter
  const f = p.filter;
  if (f) {
    if ((f.res || 0) > 11) add('warning', 'The filter resonance is very high. It can whistle or sound different on different C64 chips. Try a lower setting.');
    if (!f.route || !f.route.length) add('warning', 'The filter is on but no track is sent through it, so you will not hear it.');
  }
  return out;
}

export function songStats(song) { return { bars: Math.ceil(song.length_rows / (song.rows_per_beat * song.beats_per_bar)), COLS: COLS.length, speeds: speeds(song) }; }
