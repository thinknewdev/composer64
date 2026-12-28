// The song strip: every bar, all three tracks and the drums, small. Click to jump, drag to select bars.
import { S, on } from './store.js';
import * as M from './model.js';
import { VOICE } from './grid.js';

export const STRIP_RULER = 20, STRIP_TRACK = 24, STRIP_DRUM = 14;
export const STRIP_H = STRIP_RULER + STRIP_TRACK * 3 + STRIP_DRUM;
const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

export class Strip {
  constructor(wrap, hooks) {
    this.wrap = wrap; this.h = hooks; this.drag = null;
    this.cv = document.createElement('canvas'); wrap.appendChild(this.cv); this.ctx = this.cv.getContext('2d');
    this.cv.addEventListener('mousedown', e => this.down(e));
    window.addEventListener('mousemove', e => this.move(e));
    window.addEventListener('mouseup', e => this.up(e));
    this.cv.addEventListener('mousemove', e => { if (!this.drag) this.h.hint?.('Click a bar to jump there. Drag across bars to select them, then copy, repeat or delete them.'); });
    new ResizeObserver(() => this.layout()).observe(wrap);
    for (const n of ['change', 'load', 'sel', 'play', 'view']) on(n, () => this.invalidate());
    on('load', () => this.layout()); on('change', () => this.layout());
  }
  get P() { return S.project; }
  layout() {
    if (!this.P) return;
    const avail = this.wrap.clientWidth, dpr = window.devicePixelRatio || 1;
    this.barW = Math.max(18, Math.min(120, avail / this.P.bars));
    this.w = Math.max(avail, Math.round(this.barW * this.P.bars));
    this.cv.width = this.w * dpr; this.cv.height = STRIP_H * dpr; this.cv.style.width = this.w + 'px'; this.cv.style.height = STRIP_H + 'px';
    this.dpr = dpr; this.invalidate();
  }
  invalidate() { if (this.pend) return; this.pend = true; const run = () => { if (!this.pend) return; this.pend = false; this.draw(); }; requestAnimationFrame(run); setTimeout(run, 60); }
  barAt(e) { const r = this.cv.getBoundingClientRect(); return Math.max(0, Math.min(this.P.bars - 1, Math.floor((e.clientX - r.left) / this.barW))); }
  down(e) {
    if (e.button !== 0) return; e.preventDefault();
    const b = this.barAt(e);
    this.drag = { b0: e.shiftKey && S.barSel ? S.barSel.a : b, moved: false, shift: e.shiftKey, x0: e.clientX, b };
    if (e.shiftKey && S.barSel) this.h.setBarSel(Math.min(S.barSel.a, b), Math.max(S.barSel.b, b));
  }
  move(e) {
    const d = this.drag; if (!d) return;
    const b = this.barAt(e);
    if (!d.moved && Math.abs(e.clientX - d.x0) > 4) d.moved = true;
    if (d.moved && !d.shift) this.h.setBarSel(Math.min(d.b0, b), Math.max(d.b0, b));
  }
  up(e) {
    const d = this.drag; if (!d) return; this.drag = null;
    if (!d.moved && !d.shift) {
      const same = S.barSel && S.barSel.a === d.b && S.barSel.b === d.b;
      this.h.setBarSel(same ? null : d.b, same ? null : d.b);
      this.h.seek(d.b * M.rowsPerBar(this.P), true);
    }
  }
  draw() {
    const P = this.P; if (!P || !this.dpr) return;
    const c = this.ctx; c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const bw = this.barW, rb = M.rowsPerBar(P), W = this.w;
    c.fillStyle = css('--bg-grid'); c.fillRect(0, 0, W, STRIP_H);
    // bar numbers
    const every = bw >= 40 ? 1 : bw >= 24 ? 2 : 4;
    c.font = '12px ' + css('--font'); c.textBaseline = 'middle';
    for (let b = 0; b < P.bars; b++) {
      const x = b * bw;
      c.fillStyle = b % 2 ? 'rgba(255,255,255,.015)' : 'rgba(255,255,255,.04)'; c.fillRect(x, STRIP_RULER, bw, STRIP_H - STRIP_RULER);
      if (b % every === 0) { c.fillStyle = css('--text-dim'); c.fillText(String(b + 1), x + 4, STRIP_RULER / 2); }
    }
    if (S.barSel) {
      const x0 = S.barSel.a * bw, x1 = (S.barSel.b + 1) * bw;
      c.fillStyle = S.loop ? 'rgba(232,228,124,.22)' : 'rgba(255,255,255,.16)'; c.fillRect(x0, 0, x1 - x0, STRIP_H);
      c.strokeStyle = S.loop ? '#e8e47c' : 'rgba(255,255,255,.7)'; c.lineWidth = 2; c.strokeRect(x0 + 1, 1, x1 - x0 - 2, STRIP_H - 2);
    }
    for (let ti = 0; ti < 3; ti++) {
      const y0 = STRIP_RULER + ti * STRIP_TRACK, ns = P.tracks[ti].notes;
      let lo = 127, hi = 0; for (const n of ns) { lo = Math.min(lo, n.note); hi = Math.max(hi, n.note); }
      if (hi - lo < 12) { const mid = (hi + lo) / 2 || 48; lo = mid - 6; hi = mid + 6; }
      c.fillStyle = VOICE[ti]; c.globalAlpha = ti === S.track ? 1 : .8;
      for (const n of ns) {
        const x = n.row / rb * bw, w = Math.max(1, n.len / rb * bw - .5);
        const y = y0 + 3 + (1 - (n.note - lo) / (hi - lo + 1)) * (STRIP_TRACK - 8);
        c.fillRect(x, y, w, 3);
      }
      c.globalAlpha = 1;
      c.fillStyle = 'rgba(255,255,255,.08)'; c.fillRect(0, y0 + STRIP_TRACK - 1, W, 1);
    }
    const yd = STRIP_RULER + STRIP_TRACK * 3; c.fillStyle = VOICE[P.drums.track || 0];
    for (const h of P.drums.hits) c.fillRect(h.row / rb * bw, yd + 3 + ['kick', 'snare', 'hat'].indexOf(h.kind) * 3, Math.max(1.5, bw / rb), 2);
    for (let b = 0; b <= P.bars; b++) { c.fillStyle = 'rgba(255,255,255,.12)'; c.fillRect(b * bw, STRIP_RULER, 1, STRIP_H - STRIP_RULER); }
    // the part shown in the grid
    if (this.h.viewRows) {
      const [a, b] = this.h.viewRows(); const x0 = a / rb * bw, x1 = Math.min(W, b / rb * bw);
      c.strokeStyle = 'rgba(120,220,255,.9)'; c.lineWidth = 1.5; c.strokeRect(x0 + .5, STRIP_RULER + .5, Math.max(4, x1 - x0) - 1, STRIP_H - STRIP_RULER - 1);
    }
    const cx = S.cursor / rb * bw; c.fillStyle = 'rgb(120,220,255)'; c.fillRect(cx - 1, 0, 2, STRIP_RULER);
    if (S.playing || S.playRow > 0) { c.fillStyle = '#fff'; c.fillRect(S.playRow / rb * bw - 1, 0, 2, STRIP_H); }
  }
}
