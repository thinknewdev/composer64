// pack.js - song (tng-sidsong/1) -> the bytes the 6502 player of shared/lib/music.asm reads.
// A port of sidmus/export.py (inst_bytes, encode_pattern, build_data) with one extension: when the
// song says "joined": true, a note may run past the end of its bar. The bar after it then simply
// has no event at its first row; the player keeps counting the note's rows. Nothing else changes,
// so a song that has no overhanging notes packs to exactly the bytes sidmus/export.py makes.

export const WAVES = { tri: 0x10, triangle: 0x10, saw: 0x20, pulse: 0x40, square: 0x40, noise: 0x80, sync: 0x02, ring: 0x04 };
export const FMODE = { lp: 0x10, bp: 0x20, hp: 0x40, 'lp+hp': 0x50, notch: 0x50, 'lp+bp': 0x30 };
export const NOTE_BASE = 12;
export const MAX_DUR = 64;
export const COLS = ['ad', 'sr', 'wave', 'pwlo', 'pwhi', 'pws', 'vdel', 'vdep', 'vspd', 'flags', 'tfr', 'twv', 'tfq', 'tsl'];

// Python's round() goes to the even neighbour on exact halves; keep that so bytes match.
export function pyRound(x) {
  const f = Math.floor(x), d = x - f;
  if (d < 0.5) return f;
  if (d > 0.5) return f + 1;
  return f % 2 === 0 ? f : f + 1;
}

export class PackError extends Error {
  constructor(code, message, info) { super(message); this.code = code; this.info = info || {}; }
}

export function waveByte(w) {
  if (typeof w === 'number') return w & 0xfe;
  let v = 0;
  for (const part of String(w).split('+')) {
    const k = part.trim();
    if (!(k in WAVES)) throw new PackError('wave', `unknown waveform "${k}"`, { wave: k });
    v |= WAVES[k];
  }
  return v;
}

export function instBytes(i) {
  const [a, d, s, r] = i.adsr || [0, 9, 8, 6];
  const pw = Math.max(16, Math.min(4080, pyRound((i.pw === undefined ? 0.5 : i.pw) * 4095)));
  const sweep = Math.trunc(i.pw_sweep || 0);
  const vib = i.vibrato || [0, 0, 1];
  const tr = i.transient || {};
  const hasTr = i.transient && Object.keys(i.transient).length > 0;
  const hr = i.hard_restart === undefined ? true : !!i.hard_restart;
  const flags = (hr ? 1 : 0) | (i.drum ? 2 : 0) | (i.legato ? 4 : 0);
  return {
    ad: ((a << 4) | d) & 255, sr: ((s << 4) | r) & 255, wave: waveByte(i.wave === undefined ? 'pulse' : i.wave),
    pwlo: pw & 255, pwhi: pw >> 8, pws: sweep & 0xff, vdel: Math.trunc(vib[0]),
    vdep: vib[1] ? Math.max(0, Math.min(8, Math.trunc(vib[1]) - 7)) : 0, vspd: Math.max(1, Math.trunc(vib[2])),
    flags, tfr: Math.trunc(tr.frames || 0), twv: hasTr ? waveByte(tr.wave === undefined ? 'noise' : tr.wave) : 0,
    tfq: Math.trunc(tr.freq || 0) & 0xff, tsl: Math.trunc(tr.slide || 0) & 0xff,
  };
}

export function speeds(song) {
  const rps = song.bpm * song.rows_per_beat / 60.0;
  const s50 = pyRound(65536 * rps / 50), s60 = pyRound(65536 * rps / 60);
  if (!(s60 >= 1) || !Number.isFinite(s50)) throw new PackError('tempo', `${song.title}: tempo too slow for the player`, { rps });
  if (s50 >= 32768) throw new PackError('tempo', `${song.title}: tempo too fast for the player (more than 25 rows/s)`, { rps });
  return [s50, s60];
}

export function loopFrames(song, rate = 50, extraRows = 0) {
  const s = speeds(song)[rate === 50 ? 0 : 1];
  let acc = (-s) & 0xffff, ticks = 0, f = 0;
  for (;;) {
    f++;
    acc += s;
    if (acc >= 65536) {
      acc -= 65536;
      ticks++;
      if (ticks === song.length_rows + extraRows + 1) return f;
    }
  }
}

// One bar -> pattern bytes. barLen = rows of the bar, start = rows of it already used by a note
// that began in an earlier bar (joined songs). Returns [bytes, state at the end, rows used past the bar].
export function encodePattern(evs, barLen, instIx, chordIx, state, start = 0, clampTo = null) {
  const out = [];
  const st = state || [null, null, null];
  const cur = { i: st[0], d: st[1], c: st[2] };
  let pos = start;
  const dur = (n) => { if (cur.d !== n) { out.push(0x80 + n - 1); cur.d = n; } };
  const rest = (n) => {
    while (n > 0) { const k = Math.min(n, MAX_DUR); dur(k); out.push(0x61); n -= k; }
  };
  const sorted = evs.map((e, k) => [e, k]).sort((a, b) => a[0][0] - b[0][0] || a[1] - b[1]).map(x => x[0]);
  for (const [row, len, note, inst, chord] of sorted) {
    if (row < pos) continue;
    rest(row - pos);
    let ln = clampTo === null ? Math.min(len, barLen - row) : Math.min(len, clampTo - row);
    if (ln <= 0) continue;
    if (note === null || note === undefined) { rest(ln); pos = row + ln; continue; }
    const ii = instIx[inst];
    if (ii === undefined) throw new PackError('inst', `unknown instrument ${inst}`, { inst });
    if (cur.i !== ii) { out.push(0xc0 + ii); cur.i = ii; }
    const ci = chord ? chordIx[chord.join(',')] : 0;
    if (cur.c !== ci) { out.push(0xe0 + ci); cur.c = ci; }
    const k = Math.min(ln, MAX_DUR);
    dur(k);
    const idx = Math.max(0, Math.min(94, note - NOTE_BASE));
    out.push(idx + 1);
    rest(ln - k);
    pos = row + ln;
  }
  rest(barLen - pos);
  out.push(0);
  if (out.length > 255) throw new PackError('patternbytes', 'a pattern is longer than 255 bytes (too many notes in one bar)', {});
  return [out, [cur.i, cur.d, cur.c], Math.max(0, pos - barLen)];
}

export function buildData(songs) {
  const insts = [], instIx = {};
  const chords = [[0]], chordIx = { '0': 0 };
  const pats = [], patIx = {};
  const meta = [];
  songs.forEach((song) => {
    const barLen = song.rows_per_beat * song.beats_per_bar;
    const joined = song.joined === true;
    const localInst = {};
    for (const [name, i] of Object.entries(song.instruments)) {
      const b = instBytes(i);
      const key = COLS.map(c => b[c]).join(',');
      if (!(key in instIx)) { instIx[key] = insts.length; insts.push([`${song.title}:${name}`, b]); }
      localInst[name] = instIx[key];
    }
    for (const p of Object.values(song.patterns)) {
      for (const e of p) {
        if (e[4]) {
          const k = e[4].join(',');
          if (!(k in chordIx)) { chordIx[k] = chords.length; chords.push(e[4].slice()); }
        }
      }
    }
    const orders = [], ends = [];
    for (let vi = 0; vi < 3; vi++) {
      if (vi >= song.order.length) { orders.push(null); continue; }
      const seq = [];
      let total = 0, state = [0, 1, 0], carry = 0;
      song.order[vi].forEach((pname, k) => {
        const evs = song.patterns[pname];
        const blen = Math.min(barLen, song.length_rows - total);
        total += blen;
        const [b, st, over] = encodePattern(evs, blen, localInst, chordIx, k === 0 ? null : state, carry,
          joined ? song.length_rows - (total - blen) : null);
        state = st; carry = over;
        const key = b.join(',');
        if (!(key in patIx)) { patIx[key] = pats.length; pats.push(b); }
        seq.push(patIx[key]);
      });
      ends.push(state);
      if (total !== song.length_rows) throw new PackError('rows', `${song.title} voice ${vi + 1}: ${total} rows, expected ${song.length_rows}`, {});
      if (seq.length > 253) throw new PackError('bars', `${song.title}: more than 253 bars in one song`, { bars: seq.length });
      orders.push(seq);
    }
    // loop copy of bar 1, encoded with the state the song ends in
    const b0 = Math.min(barLen, song.length_rows);
    const loops = [];
    const extras = [];
    for (let vi = 0; vi < 3; vi++) {
      if (orders[vi] === null) continue;
      const evs = song.patterns[song.order[vi][0]];
      const [lb, , over] = encodePattern(evs, b0, localInst, chordIx, ends[loops.length], 0, joined ? song.length_rows : null);
      loops.push([vi, lb, over]);
      extras[vi] = b0 + over;
    }
    const trick = loops.some(([vi, lb]) => lb.join(',') !== pats[orders[vi][0]].join(','));
    let loopPos = 0, extra = 0;
    if (trick) {
      loopPos = 1; extra = b0;
      for (const [vi, lb] of loops) {
        const key = lb.join(',');
        if (!(key in patIx)) { patIx[key] = pats.length; pats.push(lb); }
        orders[vi].push(patIx[key]);
      }
    }
    const [s50, s60] = speeds(song);
    const f = song.filter || {};
    let route = 0;
    for (const v of (f.route || [])) route |= 1 << v;
    const lf = [];
    for (let vi = 0; vi < 3; vi++) {
      if (orders[vi] === null) { lf.push(null); continue; }
      const ex = trick ? extras[vi] : 0;
      lf.push([loopFrames(song, 50, ex), loopFrames(song, 60, ex)]);
    }
    const first = lf.find(x => x) || [loopFrames(song, 50, extra), loopFrames(song, 60, extra)];
    let vmask = 0;
    for (let v = 0; v < 3; v++) if (orders[v] !== null) vmask |= 1 << v;
    meta.push({
      title: song.title, s50, s60, orders, vmask,
      fcut: Math.trunc(f.cutoff || 0) & 0xff, fres: ((Math.trunc(f.res || 0) & 15) << 4) | route,
      fmode: route ? (FMODE[f.mode || 'lp'] !== undefined ? FMODE[f.mode || 'lp'] : 0x10) : 0,
      fswp: Math.trunc(f.sweep || 0), fdep: Math.trunc(f.depth || 0),
      loop_frames: first[0], loop_frames60: first[1], loop_frames_voice: lf, loop_pos: loopPos,
      length_rows: song.length_rows, song_frames: loopFrames(song) - 1,
    });
  });
  if (insts.length > 32) throw new PackError('instruments', `${insts.length} instruments: the player has room for 32`, { n: insts.length });
  if (chords.length > 16) throw new PackError('chords', `${chords.length} chord shapes: the player has room for 15`, { n: chords.length - 1 });
  if (pats.length > 255) throw new PackError('patterns', `${pats.length} patterns: the player has room for 255`, { n: pats.length });
  // the player and its data sit at $1000 and must end below $9f00 (under that is the BASIC ROM): 34000 bytes of data
  const size = dataSize(meta, insts, chords, pats);
  if (size > DATA_LIMIT) throw new PackError('memory', `the song needs ${size} bytes and the C64 player has room for ${DATA_LIMIT}`, { size, limit: DATA_LIMIT });
  return { songs: meta, insts, chords, patterns: pats };
}

export const DATA_LIMIT = 34000;
export function dataSize(meta, insts, chords, pats) {
  let n = 64 + insts.length * 20 + chords.reduce((a, c) => a + c.length + 2, 0) + pats.reduce((a, p) => a + p.length + 2, 0);
  for (const m of meta) for (const o of m.orders) if (o) n += o.length + 2;
  return n;
}
