// Project model: pure helpers that edit a project object (format tng-composer64/1).
export const MIN_NOTE = 12, MAX_NOTE = 107;       // player range
export const MAX_BARS = 253;
export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const BLACK = new Set([1, 3, 6, 8, 10]);

export const noteName = n => NOTE_NAMES[((n % 12) + 12) % 12] + (Math.floor(n / 12) - 1);
export const rowsPerBar = p => p.rows_per_beat * p.beats_per_bar;
export const totalRows = p => p.bars * rowsPerBar(p);

export const CHORDS = [
  { id: 'single', name: 'Single note', short: '', offs: null },
  { id: 'major', name: 'Major', short: '', offs: [0, 4, 7] },
  { id: 'minor', name: 'Minor', short: 'm', offs: [0, 3, 7] },
  { id: 'seventh', name: 'Seventh', short: '7', offs: [0, 4, 7, 10] },
  { id: 'min7', name: 'Minor seventh', short: 'm7', offs: [0, 3, 7, 10] },
  { id: 'maj7', name: 'Major seventh', short: 'maj7', offs: [0, 4, 7, 11] },
  { id: 'sus4', name: 'Suspended 4th', short: 'sus4', offs: [0, 5, 7] },
  { id: 'sus2', name: 'Suspended 2nd', short: 'sus2', offs: [0, 2, 7] },
  { id: 'dim', name: 'Diminished', short: 'dim', offs: [0, 3, 6] },
  { id: 'power', name: 'Power chord (root and fifth)', short: '5', offs: [0, 7] },
  { id: 'octave', name: 'Octave', short: '8', offs: [0, 12] },
];
export function chordId(offs) {
  if (!offs || !offs.length) return 'single';
  const k = offs.join(',');
  const c = CHORDS.find(c => c.offs && c.offs.join(',') === k);
  return c ? c.id : 'custom';
}
export function chordLabel(n) {
  const root = NOTE_NAMES[n.note % 12];
  const id = chordId(n.chord);
  if (id === 'single') return '';
  if (id === 'custom') return root + ' chord';
  return root + CHORDS.find(c => c.id === id).short;
}

export const SCALES = {
  major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10],
  pentatonic: [0, 2, 4, 7, 9], blues: [0, 3, 5, 6, 7, 10],
};

export const clone = o => JSON.parse(JSON.stringify(o));

export function normalize(p) {
  p.format = 'tng-composer64/1';
  p.title = p.title || 'My song'; p.author = p.author ?? '';
  p.bpm = p.bpm || 120; p.rows_per_beat = p.rows_per_beat || 4; p.beats_per_bar = p.beats_per_bar || 4;
  p.bars = Math.max(1, Math.min(MAX_BARS, p.bars || 16));
  p.chip = p.chip || '6581'; p.region = p.region || 'pal';
  p.tracks = p.tracks || [];
  while (p.tracks.length < 3) p.tracks.push({ name: ['Bass', 'Chords', 'Melody'][p.tracks.length], notes: [] });
  p.tracks.length = 3;
  p.tracks.forEach(t => { t.notes = (t.notes || []).filter(n => n.row >= 0); t.notes.sort((a, b) => a.row - b.row); });
  p.drums = p.drums || { track: 0, hits: [] };
  p.drums.hits = p.drums.hits || [];
  p.instruments = p.instruments || {};
  p.filter = p.filter || null;
  p.sfx_voice_free = !!p.sfx_voice_free;
  return p;
}

// Put a note into a track. Anything underneath is trimmed or removed (one note at a time per track).
export function placeNote(p, ti, n, ignore) {
  const t = p.tracks[ti], end = n.row + n.len;
  const keep = [];
  for (const o of t.notes) {
    if (o === n || (ignore && ignore.has(o))) { keep.push(o); continue; }
    const oe = o.row + o.len;
    if (oe <= n.row || o.row >= end) { keep.push(o); continue; }
    if (o.row < n.row) { o.len = n.row - o.row; keep.push(o); }       // trim the one before
    else if (oe > end) { o.len = oe - end; o.row = end; keep.push(o); } // trim the start of the one after
    // else fully covered: removed
  }
  if (!keep.includes(n)) keep.push(n);
  keep.sort((a, b) => a.row - b.row);
  t.notes = keep;
}
// longest length a note starting at row may have in a track without touching the next note
export function roomAfter(p, ti, row, skip) {
  let lim = totalRows(p);
  for (const o of p.tracks[ti].notes) if (!(skip && skip.has(o)) && o.row > row && o.row < lim) lim = o.row;
  return lim - row;
}
export function noteAt(p, ti, row, pitch) {
  return p.tracks[ti].notes.find(n => n.row <= row && row < n.row + n.len && (pitch == null || n.note === pitch));
}
export const hasDrum = (p, row, kind) => p.drums.hits.findIndex(h => h.row === row && h.kind === kind);

// ---- bar operations (all three tracks and the drums together) ----
export function sliceBars(p, a, b) {   // copy bars a..b inclusive as relative data
  const rb = rowsPerBar(p), r0 = a * rb, r1 = (b + 1) * rb;
  const tracks = p.tracks.map(t => t.notes.filter(n => n.row < r1 && n.row + n.len > r0).map(n => {
    const s = Math.max(n.row, r0), e = Math.min(n.row + n.len, r1);
    return { ...clone(n), row: s - r0, len: e - s };
  }));
  const hits = p.drums.hits.filter(h => h.row >= r0 && h.row < r1).map(h => ({ ...h, row: h.row - r0 }));
  return { bars: b - a + 1, tracks, hits };
}
export function clearRows(p, r0, r1) {  // empty [r0, r1)
  for (const t of p.tracks) {
    const out = [];
    for (const n of t.notes) {
      const e = n.row + n.len;
      if (e <= r0 || n.row >= r1) { out.push(n); continue; }
      if (n.row < r0) { const h = clone(n); h.len = r0 - n.row; out.push(h); }
      if (e > r1) { const h = clone(n); h.row = r1; h.len = e - r1; out.push(h); }
    }
    t.notes = out;
  }
  p.drums.hits = p.drums.hits.filter(h => h.row < r0 || h.row >= r1);
}
export function shiftRows(p, from, by) { // move everything at/after row `from` by `by` rows (notes crossing `from` are split)
  for (const t of p.tracks) {
    const out = [];
    for (const n of t.notes) {
      if (n.row >= from) { n.row += by; out.push(n); }
      else if (n.row + n.len > from) { // crosses the cut: keep the head only
        n.len = from - n.row; out.push(n);
      } else out.push(n);
    }
    t.notes = out;
  }
  for (const h of p.drums.hits) if (h.row >= from) h.row += by;
}
export function pasteBars(p, data, at) {
  const rb = rowsPerBar(p), r0 = at * rb;
  const need = Math.min(MAX_BARS, Math.max(p.bars, at + data.bars));
  p.bars = need;
  const rEnd = Math.min(r0 + data.bars * rb, totalRows(p));
  clearRows(p, r0, rEnd);
  data.tracks.forEach((ns, i) => ns.forEach(n => {
    if (r0 + n.row >= rEnd) return;
    const c = clone(n); c.row += r0; c.len = Math.min(c.len, rEnd - c.row); p.tracks[i].notes.push(c);
  }));
  data.hits.forEach(h => { if (r0 + h.row < rEnd) p.drums.hits.push({ ...h, row: h.row + r0 }); });
  p.tracks.forEach(t => t.notes.sort((a, b) => a.row - b.row));
}
export function insertBars(p, at, count, data) {
  const rb = rowsPerBar(p);
  count = Math.min(count, MAX_BARS - p.bars);
  if (count <= 0) return 0;
  shiftRows(p, at * rb, count * rb);
  p.bars += count;
  if (data) pasteBars(p, { ...data, bars: count }, at);
  return count;
}
export function deleteBars(p, a, b) {
  const rb = rowsPerBar(p), count = b - a + 1;
  if (count >= p.bars) return 0;
  clearRows(p, a * rb, (b + 1) * rb);
  shiftRows(p, (b + 1) * rb, -count * rb);
  p.bars -= count;
  return count;
}
export function trimToLength(p) {
  const tr = totalRows(p);
  for (const t of p.tracks) { t.notes = t.notes.filter(n => n.row < tr); t.notes.forEach(n => { if (n.row + n.len > tr) n.len = tr - n.row; }); }
  p.drums.hits = p.drums.hits.filter(h => h.row < tr);
}
export const countNotes = p => p.tracks.reduce((s, t) => s + t.notes.length, 0) + p.drums.hits.length;
