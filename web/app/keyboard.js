// The on-screen piano. It only turns mouse input into noteOn/noteOff on the shared input path (live.js) and shows what sounds.
import { S, on } from './store.js';
import * as M from './model.js';
import * as live from './live.js';
import { VOICE } from './grid.js';

const WHITE = [0, 2, 4, 5, 7, 9, 11], css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const LETTERS = Object.fromEntries(Object.entries(live.KEYMAP).map(([c, v]) => [v, c.replace('Key', '')]));

export class Keyboard {
  constructor(canvas) {
    this.cv = canvas; this.c = canvas.getContext('2d'); this.held = new Set(); this.down = null; this.layout0 = null;
    canvas.addEventListener('pointerdown', e => this.pdown(e));
    canvas.addEventListener('pointermove', e => this.pmove(e));
    canvas.addEventListener('pointerup', e => this.pup(e));
    canvas.addEventListener('pointercancel', e => this.pup(e));
    canvas.addEventListener('lostpointercapture', e => this.pup(e));
    window.addEventListener('pointerup', e => this.pup(e), true);
    canvas.addEventListener('contextmenu', e => e.preventDefault());
    new ResizeObserver(() => this.layout()).observe(canvas.parentElement);
    for (const n of ['play', 'view', 'sel', 'load', 'change', 'track', 'rec', 'kb']) on(n, () => this.invalidate());
  }
  // range: the leftmost C is one octave below the octave the Mac letter keys play
  geometry() {
    const W = this.w, minW = 29;
    let N = Math.max(3, Math.floor((W / minW - 1) / 7));
    let lo = Math.max(1, S.octave - 1);              // octave number of the leftmost C
    while (lo + N > 7) lo--;                          // keep the top C inside the player's range (C7 is the highest C it can play)
    if ((lo + 1) * 12 < M.MIN_NOTE) lo = 0;
    const left = (lo + 1) * 12, whites = 7 * N + 1;
    return { N, left, whites, ww: W / whites };
  }
  layout() {
    const r = this.cv.parentElement.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    this.w = Math.max(300, Math.floor(r.width)); this.h = Math.max(70, Math.floor(r.height));
    this.cv.width = this.w * dpr; this.cv.height = this.h * dpr; this.cv.style.width = this.w + 'px'; this.cv.style.height = this.h + 'px'; this.dpr = dpr;
    this.invalidate();
  }
  invalidate() { if (this.pend) return; this.pend = true; const run = () => { if (!this.pend) return; this.pend = false; this.draw(); }; requestAnimationFrame(run); setTimeout(run, 60); }
  keyList() {   // [{midi, black, x, w}]
    const g = this.geometry(), out = []; let wi = 0;
    for (let m = g.left; m <= g.left + g.N * 12; m++) {
      const pc = m % 12;
      if (M.BLACK.has(pc)) { const bw = g.ww * .62; out.push({ midi: m, black: true, x: wi * g.ww - bw / 2, w: bw }); }
      else { out.push({ midi: m, black: false, x: wi * g.ww, w: g.ww }); wi++; }
    }
    return out;
  }
  at(x, y) {
    const ks = this.keyList(), bh = this.h * .62;
    if (y < bh) for (const k of ks) if (k.black && x >= k.x && x < k.x + k.w) return k.midi;
    for (const k of ks) if (!k.black && x >= k.x && x < k.x + k.w) return k.midi;
    return null;
  }
  pos(e) { const r = this.cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
  pdown(e) {
    if (e.button !== 0) return; e.preventDefault();
    const m = this.at(...this.pos(e)); if (m == null) return;
    try { this.cv.setPointerCapture(e.pointerId); } catch (x) {}
    this.down = { id: e.pointerId, midi: m }; live.noteOn(m, 'mouse');
  }
  pmove(e) {
    const d = this.down; if (!d || e.pointerId !== d.id) return;
    const m = this.at(...this.pos(e));
    if (m != null && m !== d.midi) { live.noteOff(d.midi, 'mouse'); d.midi = m; live.noteOn(m, 'mouse'); }
  }
  pup(e) {
    const d = this.down; if (!d) return;
    if (e.pointerId !== undefined && e.pointerId !== d.id && e.type !== 'lostpointercapture') return;
    this.down = null; live.noteOff(d.midi, 'mouse');
  }
  cancel() { if (this.down) { const m = this.down.midi; this.down = null; live.noteOff(m, 'mouse'); } }
  // every note that should be lit, with its colour
  lit() {
    const out = new Map(), P = S.project; if (!P) return out;
    const tcol = VOICE[S.track], chord = P.tracks[S.track].chord;
    for (const m of this.held) { out.set(m, tcol); if (chord) for (const o of chord) if (o && !out.has(m + o)) out.set(m + o, tcol + '88'); }
    if (S.playing) {
      for (let ti = 0; ti < 3; ti++) {
        if (P.tracks[ti].mute) continue;
        const n = P.tracks[ti].notes.find(n => n.row <= S.playRow && S.playRow < n.row + n.len); if (!n) continue;
        if (!out.has(n.note)) out.set(n.note, VOICE[ti]);
        if (n.chord) for (const o of n.chord) if (o && !out.has(n.note + o)) out.set(n.note + o, VOICE[ti] + '88');
      }
    }
    return out;
  }
  draw() {
    if (!this.dpr || !S.project) return;
    const c = this.c, W = this.w, H = this.h; c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.fillStyle = '#0d0d15'; c.fillRect(0, 0, W, H);
    const ks = this.keyList(), lit = this.lit(), bh = H * .62, g = this.geometry();
    const baseM = live.base(), macOn = S.keyboardPiano;
    c.font = '600 12px ' + css('--font'); c.textAlign = 'center'; c.textBaseline = 'alphabetic';
    for (const k of ks) {
      if (k.black) continue;
      c.fillStyle = lit.get(k.midi) || '#e9e9f2'; c.fillRect(k.x + .5, 0, k.w - 1, H - 1);
      c.fillStyle = 'rgba(0,0,0,.25)'; c.fillRect(k.x + k.w - 1, 0, 1, H);
      const ltr = LETTERS[k.midi - baseM];
      if (k.midi % 12 === 0) { c.fillStyle = '#26263a'; c.fillText(M.noteName(k.midi), k.x + k.w / 2, H - 28); }
      if (ltr && k.midi >= baseM) { c.fillStyle = macOn ? '#2d3a9c' : 'rgba(40,40,70,.55)'; c.font = '700 13px ' + css('--mono'); c.fillText(ltr, k.x + k.w / 2, H - 9); c.font = '600 12px ' + css('--font'); }
    }
    for (const k of ks) {
      if (!k.black) continue;
      c.fillStyle = lit.get(k.midi) || '#2a2a3a'; c.fillRect(k.x, 0, k.w, bh);
      c.strokeStyle = '#000'; c.lineWidth = 1; c.strokeRect(k.x + .5, .5, k.w - 1, bh - 1);
      const ltr = LETTERS[k.midi - baseM];
      if (ltr && k.midi >= baseM) { c.fillStyle = lit.has(k.midi) ? '#12121c' : (macOn ? '#c9ceff' : 'rgba(200,205,255,.55)'); c.font = '700 12px ' + css('--mono'); c.fillText(ltr, k.x + k.w / 2, bh - 8); c.font = '600 12px ' + css('--font'); }
    }
    // the group of keys the Mac letters play
    const x0 = ks.find(k => !k.black && k.midi >= baseM)?.x;
    if (x0 != null) { c.strokeStyle = macOn ? 'rgba(143,152,255,.9)' : 'rgba(143,152,255,.35)'; c.lineWidth = 2; const last = ks.filter(k => !k.black && k.midi <= baseM + 14).pop(); c.strokeRect(x0 + 1, 1, last.x + last.w - x0 - 2, H - 3); }
  }
}
