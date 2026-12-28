// Playing live. ONE note-input path: the on-screen keyboard (mouse), the Mac letter keys and MIDI keyboards all call
// noteOn(midi, source) / noteOff(midi, source). Recording, sustain, chords and key lighting work from here.
import { S, commit, emit } from './store.js';
import * as M from './model.js';
import { toast } from './ui.js';

export const KEYMAP = { KeyA: 0, KeyW: 1, KeyS: 2, KeyE: 3, KeyD: 4, KeyF: 5, KeyT: 6, KeyG: 7, KeyY: 8, KeyH: 9, KeyU: 10, KeyJ: 11, KeyK: 12, KeyO: 13, KeyL: 14 };
export const DRUMKEYS = { KeyV: 'kick', KeyB: 'snare', KeyN: 'hat' };
let H = null;
const held = new Map();        // midi -> {srcs:Set, row}
const stack = [];              // order notes went down, for last-note priority
const keys = new Map();        // computer key code -> midi it started
let ringing = null;            // a note kept sounding by the sustain switch
export const L = { rec: null, midiNames: [], sustain: false };

export function initLive(hooks) { H = hooks; }
export const base = () => (S.octave + 1) * 12;
export const isPlayKey = e => e.code in KEYMAP && !e.ctrlKey && !e.metaKey && !e.altKey;
export const heldSet = () => { const s = new Set(held.keys()); if (ringing) s.add(ringing.midi); return s; };
const changed = () => H.heldChanged(heldSet());

export function noteOn(midi, src = 'mac') {
  midi = Math.max(M.MIN_NOTE, Math.min(M.MAX_NOTE, midi));
  if (ringing) finish(ringing, true);
  let e = held.get(midi);
  if (e) { e.srcs.add(src); return; }
  held.set(midi, e = { midi, srcs: new Set([src]), row: L.rec && L.rec.t0 != null ? exactRow() : null });
  stack.push(midi); S.playedLive = true; H.noteOn(midi, true); changed();
}
export function noteOff(midi, src = 'mac') {
  midi = Math.max(M.MIN_NOTE, Math.min(M.MAX_NOTE, midi));
  const e = held.get(midi); if (!e) return;
  e.srcs.delete(src); if (e.srcs.size) return;
  held.delete(midi); const i = stack.lastIndexOf(midi); if (i >= 0) stack.splice(i, 1);
  if (L.sustain) { ringing = e; changed(); return; }
  finish(e, false);
}
function finish(e, replaced) {
  if (ringing === e) ringing = null;
  if (L.rec && e.row != null) recordNote(e.midi, e.row, exactRow());
  if (!replaced) { if (stack.length) H.noteOn(stack[stack.length - 1], true); else H.noteOn(e.midi, false); }
  changed();
}
export function setSustain(v) { L.sustain = v; if (!v && ringing) finish(ringing, false); }
// end every sounding note: mouse let go elsewhere, window switched, keyboard hidden, octave or track changed
export function releaseAll() {
  keys.clear();
  for (const e of [...held.values()]) { held.delete(e.midi); finish(e, false); }
  stack.length = 0;
  if (ringing) finish(ringing, false);
  H.noteOn(0, false); changed();
}

export function keyDown(e) {
  if (e.code === 'KeyZ' && !e.ctrlKey && !e.metaKey) { H.octaveBy(-1); return true; }
  if (e.code === 'KeyX' && !e.ctrlKey && !e.metaKey) { H.octaveBy(1); return true; }
  if (e.code in DRUMKEYS && !e.repeat) { H.drumHit(DRUMKEYS[e.code]); return true; }
  if (isPlayKey(e)) { if (!e.repeat) { const m = base() + KEYMAP[e.code]; keys.set(e.code, m); noteOn(m, 'mac'); } return true; }
  return false;
}
export function keyUp(e) {
  if (e.code in KEYMAP) { const m = keys.get(e.code); keys.delete(e.code); if (m != null) noteOff(m, 'mac'); return true; }
  return false;
}
export function midiMessage(st, d1, d2) {
  const cmd = st & 0xf0;
  if (cmd === 0x90 && d2 > 0) noteOn(d1, 'midi');
  else if (cmd === 0x80 || (cmd === 0x90 && d2 === 0)) noteOff(d1, 'midi');
  else if (cmd === 0xb0 && d1 === 64) H.sustainFromPedal(d2 >= 64);
}

// ---------- recording
function rate() { const p = S.project; return p.bpm * p.rows_per_beat / 60; }   // rows per second
export function exactRow() {
  const r = L.rec; if (!r || r.t0 == null) return 0;
  let row = r.from + (performance.now() - r.t0) / 1000 * rate();
  if (r.loop) { const len = r.loop[1] - r.loop[0]; row = r.loop[0] + (((row - r.loop[0]) % len) + len) % len; }
  else row = row % M.totalRows(S.project);
  return row;
}
function recordNote(midi, r0, r1) {
  const P = S.project, snap = S.snap, total = M.totalRows(P);
  let a = Math.round(r0 / snap) * snap; if (a >= total) a = 0;
  let b = Math.round(r1 / snap) * snap; if (b <= a) b = a + snap;
  if (r1 < r0) b = Math.min(total, a + snap);                  // the song looped while the key was down
  b = Math.min(b, total, a + 64);
  const t = P.tracks[S.track], len = b - a;
  const n = { row: a, len, note: midi, inst: t.inst, chord: t.chord ? [...t.chord] : null };
  if (!n.inst) delete n.inst;
  M.placeNote(P, S.track, n); L.rec.count++; L.rec.notes.push(n);
  H.touch();
}
export function recordDrum(kind) {
  if (!L.rec || L.rec.t0 == null) return;
  const P = S.project, snap = Math.max(1, S.snap), total = M.totalRows(P);
  let a = Math.round(exactRow() / snap) * snap; if (a >= total) a = 0;
  if (!P.drums.hits.some(h => h.row === a && h.kind === kind)) { P.drums.hits.push({ row: a, kind }); L.rec.drums++; H.touch(); }
}
export async function startRecord() {
  if (L.rec) return;
  await H.ensureAudio();
  const P = S.project, beat = 60 / P.bpm, beats = P.beats_per_bar;
  const loop = S.loop ? H.loopRange() : null;
  const from = loop && (S.cursor < loop[0] || S.cursor >= loop[1]) ? loop[0] : S.cursor;
  L.rec = { from, loop, t0: null, count: 0, drums: 0, notes: [] };
  S.recording = true; S.countIn = true; emit('rec');
  for (let i = 0; i < beats; i++) setTimeout(() => { if (L.rec && L.rec.t0 == null) { H.click(i === 0); H.hint(`Count in: ${beats - i}`); } }, i * beat * 1000);
  L.rec.timer = setTimeout(() => {
    if (!L.rec) return;
    S.countIn = false; L.rec.t0 = performance.now(); emit('rec');
    H.hint('Recording. Play on the keyboard below. Press Space or Record to stop.');
    H.playFrom(from, loop);
  }, beats * beat * 1000);
}
export function stopRecord() {
  const r = L.rec; if (!r) return;
  clearTimeout(r.timer);
  if (r.t0 != null) {
    for (const e of [...held.values()]) if (e.row != null) { recordNote(e.midi, e.row, exactRow()); e.row = null; }
    if (ringing && ringing.row != null) { recordNote(ringing.midi, ringing.row, exactRow()); ringing.row = null; }
  }
  L.rec = null; S.recording = false; S.countIn = false;
  H.hint('Recording stopped. Press Space to hear it.');
  H.stopPlay();
  const n = r.count + r.drums;
  if (n) { commit('Record notes'); toast(`Recorded ${[r.count && `${r.count} note${r.count === 1 ? '' : 's'}`, r.drums && `${r.drums} drum hit${r.drums === 1 ? '' : 's'}`].filter(Boolean).join(' and ')}. Undo takes ${n === 1 ? 'it' : 'them'} away.`, { action: { label: 'Undo', run: H.undo } }); }
  else toast('No notes were recorded. Play the keyboard after the count-in.');
  emit('rec');
}
