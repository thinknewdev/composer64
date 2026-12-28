// The note grid (piano roll): one canvas, one scroller on top. The ruler, piano keys and drum lane stay pinned.
import { S, edit, commit, emit, on } from './store.js';
import * as M from './model.js';

export const VOICE = ['#8f98ff', '#e8e47c', '#8fe58f'];
export const KEYS_W = 68, RULER_H = 30, CH = 16, DRUM_ROW = 24, DRUM_H = DRUM_ROW * 3 + 6;
const PMAX = M.MAX_NOTE, PMIN = M.MIN_NOTE;
const KINDS = ['kick', 'snare', 'hat'], KIND_NAMES = ['Kick', 'Snare', 'Hi-hat'];
const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

export class Grid {
  constructor(el, hooks) {
    this.el = el; this.h = hooks; this.drag = null; this.hover = null; this.held = new Set(); this.pressedKey = null;
    el.innerHTML = '<canvas class="grid-canvas"></canvas><div class="grid-scroll" tabindex="-1"><div class="grid-spacer"></div></div>';
    this.cv = el.querySelector('canvas'); this.sc = el.querySelector('.grid-scroll'); this.sp = el.querySelector('.grid-spacer');
    this.ctx = this.cv.getContext('2d');
    this.sc.addEventListener('scroll', () => { this.invalidate(); this.h.onScroll?.(); });
    this.sc.addEventListener('mousedown', e => this.down(e));
    window.addEventListener('mousemove', e => this.move(e));
    window.addEventListener('mouseup', e => this.up(e));
    this.sc.addEventListener('contextmenu', e => e.preventDefault());
    this.sc.addEventListener('mouseleave', () => { this.hover = null; this.invalidate(); });
    this.sc.addEventListener('wheel', e => this.wheel(e), { passive: false });
    new ResizeObserver(() => this.layout()).observe(el);
    for (const n of ['change', 'load', 'key', 'sel', 'play', 'view', 'drumlane']) on(n, () => this.invalidate());
    on('drumlane', () => this.layout());
    on('load', () => this.layout());
    on('change', d => { if (d && d.reason !== 'meta') this.layout(); });
    this.layout();
  }
  get P() { return S.project; }
  get snap() { return S.snap; }
  // ---------- geometry
  layout() {
    const r = this.el.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    this.w = Math.max(100, Math.round(r.width)); this.hh = Math.max(100, Math.round(r.height));
    this.cv.width = this.w * dpr; this.cv.height = this.hh * dpr; this.cv.style.width = this.w + 'px'; this.cv.style.height = this.hh + 'px';
    this.dpr = dpr;
    if (!this.P) return;
    this.sp.style.width = (KEYS_W + M.totalRows(this.P) * S.zoom + 40) + 'px';
    this.sp.style.height = (RULER_H + (PMAX - PMIN + 1) * CH + this.dh) + 'px';
    this.invalidate();
  }
  invalidate() { if (this.pending) return; this.pending = true; const run = () => { if (!this.pending) return; this.pending = false; this.draw(); }; requestAnimationFrame(run); setTimeout(run, 60); }
  get sl() { return this.sc.scrollLeft; } get st() { return this.sc.scrollTop; }
  X(row) { return KEYS_W + row * S.zoom - this.sl; }
  Y(p) { return RULER_H + (PMAX - p) * CH - this.st; }
  get dh() { return S.drumLane ? DRUM_H : 0; }
  get notesBottom() { return this.hh - this.dh; }
  rowAtX(x) { return (x - KEYS_W + this.sl) / S.zoom; }
  pitchAtY(y) { return PMAX - Math.floor((y - RULER_H + this.st) / CH); }
  viewRows() { return [this.sl / S.zoom, (this.sl + this.w - KEYS_W) / S.zoom]; }
  setZoom(z, anchorX) {
    z = Math.max(6, Math.min(64, z));
    const ax = anchorX ?? (KEYS_W + (this.w - KEYS_W) / 2), row = this.rowAtX(ax);
    S.zoom = z; this.layout(); this.sc.scrollLeft = row * z - (ax - KEYS_W); emit('view'); this.invalidate();
  }
  scrollToRow(row, frac = .15) { this.sc.scrollLeft = Math.max(0, row * S.zoom - (this.w - KEYS_W) * frac); }
  scrollToPitch(p) { this.sc.scrollTop = Math.max(0, (PMAX - p) * CH - (this.notesBottom - RULER_H) / 2); }
  // lowest and highest pitch you can see right now
  viewPitches() { return [Math.ceil(PMAX - (this.st + this.notesBottom - RULER_H) / CH), Math.floor(PMAX - this.st / CH)]; }
  // scroll up or down only if pitches lo..hi are not all in view; true if it scrolled
  fitPitches(lo, hi, margin = 1) {
    const [a, b] = this.viewPitches();
    if (lo >= a + margin && hi <= b - margin) return false;
    this.scrollToPitch((lo + hi) / 2); return true;
  }
  ensureVisibleRow(row) {
    const [a, b] = this.viewRows();
    if (row < a || row > b - 2) this.scrollToRow(row, .1);
  }
  snapPitch(p) {
    p = Math.max(PMIN, Math.min(PMAX, p));
    const k = S.key; if (!k || k.scale === 'off') return p;
    const sc = new Set(M.SCALES[k.scale].map(x => (x + k.root) % 12));
    for (let d = 0; d < 7; d++) { if (sc.has((p + d) % 12) && p + d <= PMAX) return p + d; if (sc.has(((p - d) % 12 + 12) % 12) && p - d >= PMIN) return p - d; }
    return p;
  }
  // ---------- drawing
  draw() {
    const P = this.P; if (!P) return;
    const c = this.ctx, dpr = this.dpr, W = this.w, H = this.hh;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.fillStyle = css('--bg-grid'); c.fillRect(0, 0, W, H);
    const nb = this.notesBottom, rb = M.rowsPerBar(P), rpb = P.rows_per_beat, total = M.totalRows(P);
    const color = VOICE[S.track];
    // pitch rows
    c.save(); c.beginPath(); c.rect(KEYS_W, RULER_H, W - KEYS_W, nb - RULER_H); c.clip();
    const scaleSet = S.key.scale !== 'off' ? new Set(M.SCALES[S.key.scale].map(x => (x + S.key.root) % 12)) : null;
    const pTop = Math.min(PMAX, this.pitchAtY(RULER_H) + 1), pBot = Math.max(PMIN, this.pitchAtY(nb) - 1);
    for (let p = pTop; p >= pBot; p--) {
      const y = this.Y(p), pc = p % 12;
      c.fillStyle = M.BLACK.has(pc) ? css('--row-black') : css('--row-white');
      c.fillRect(KEYS_W, y, W - KEYS_W, CH);
      if (scaleSet && scaleSet.has(pc)) { c.fillStyle = pc === S.key.root ? 'rgba(143,152,255,.22)' : 'rgba(143,152,255,.10)'; c.fillRect(KEYS_W, y, W - KEYS_W, CH); }
      c.fillStyle = pc === 0 ? 'rgba(255,255,255,.14)' : 'rgba(255,255,255,.04)'; c.fillRect(KEYS_W, y + CH - 1, W - KEYS_W, 1);
    }
    // bar selection tint
    if (S.barSel) { const x0 = this.X(S.barSel.a * rb), x1 = this.X((S.barSel.b + 1) * rb); c.fillStyle = 'rgba(255,255,255,.05)'; c.fillRect(x0, RULER_H, x1 - x0, nb - RULER_H); }
    // vertical lines
    const r0 = Math.max(0, Math.floor(this.rowAtX(KEYS_W))), r1 = Math.min(total, Math.ceil(this.rowAtX(W)));
    for (let r = r0; r <= r1; r++) {
      const x = Math.round(this.X(r)) + .5;
      let a = 0;
      if (r % rb === 0) a = .34; else if (r % rpb === 0) a = .14; else if (S.zoom >= 12) a = .05;
      if (!a) continue;
      c.fillStyle = `rgba(255,255,255,${a})`; c.fillRect(x - .5, RULER_H, 1, nb - RULER_H);
    }
    // end of song shading
    const xe = this.X(total); if (xe < W) { c.fillStyle = 'rgba(0,0,0,.45)'; c.fillRect(xe, RULER_H, W - xe, nb - RULER_H); }
    // other tracks, faint
    for (let ti = 0; ti < 3; ti++) {
      if (ti === S.track) continue;
      c.globalAlpha = .28; c.fillStyle = VOICE[ti];
      for (const n of P.tracks[ti].notes) {
        if (n.row + n.len < r0 || n.row > r1) continue;
        c.fillRect(this.X(n.row), this.Y(n.note) + 2, Math.max(2, n.len * S.zoom - 1), CH - 4);
      }
    }
    c.globalAlpha = 1;
    // edited track
    c.font = '12px ' + css('--font'); c.textBaseline = 'middle';
    const d = this.drag, moving = d && d.type === 'move' && d.moved, resizing = d && d.type === 'resize';
    for (const n of P.tracks[S.track].notes) {
      let row = n.row, note = n.note, len = n.len;
      if (moving && S.sel.has(n)) { row += d.dRow; note += d.dPitch; }
      if (resizing && d.lens.has(n)) len = d.lens.get(n);
      if (row + len < r0 || row > r1) continue;
      this.drawNote(c, n, this.X(row), this.Y(note), len * S.zoom - 1, color, S.sel.has(n), moving && S.sel.has(n));
    }
    // box selection
    if (d && d.type === 'box' && d.moved) {
      const x = Math.min(d.x0, d.x1), y = Math.min(d.y0, d.y1), w = Math.abs(d.x1 - d.x0), h = Math.abs(d.y1 - d.y0);
      c.fillStyle = 'rgba(255,255,255,.08)'; c.fillRect(x, y, w, h); c.strokeStyle = 'rgba(255,255,255,.7)'; c.lineWidth = 1; c.strokeRect(x + .5, y + .5, w, h);
    }
    // hover ghost for the pencil
    if (this.hover && this.hover.zone === 'notes' && !this.drag && !this.hover.note && S.tool === 'pencil' && !S.sel.size) {
      const g = this.newNoteSpot(this.hover.row, this.hover.pitch);
      if (g) { c.globalAlpha = .28; c.fillStyle = color; c.fillRect(this.X(g.row), this.Y(g.note) + 1, g.len * S.zoom - 1, CH - 2); c.globalAlpha = 1; }
    }
    // edit cursor and playhead
    this.vline(c, this.X(S.cursor), RULER_H, nb, 'rgba(120,220,255,.85)', true);
    if (S.playing || S.playRow > 0) this.vline(c, this.X(S.playRow), RULER_H, nb, '#ffffff', false);
    c.restore();
    this.drawRuler(c); this.drawKeys(c); if (this.dh) this.drawDrums(c);
    // corners
    c.fillStyle = css('--panel'); c.fillRect(0, 0, KEYS_W, RULER_H);
    c.fillStyle = css('--text-dim'); c.font = '11px ' + css('--font'); c.textAlign = 'center'; c.fillText('Bars', KEYS_W / 2, RULER_H / 2); c.textAlign = 'left';
    c.fillStyle = 'rgba(255,255,255,.2)'; if (this.dh) c.fillRect(0, nb, W, 1); c.fillRect(KEYS_W - 1, 0, 1, H);
  }
  vline(c, x, y0, y1, col, dashed) {
    c.strokeStyle = col; c.lineWidth = 2; if (dashed) c.setLineDash([4, 4]);
    c.beginPath(); c.moveTo(Math.round(x), y0); c.lineTo(Math.round(x), y1); c.stroke(); c.setLineDash([]);
  }
  drawNote(c, n, x, y, w, color, sel, ghost) {
    const chordId = M.chordId(n.chord);
    if (n.chord && n.chord.length > 1) {   // other chord tones, thin lines
      c.fillStyle = color; c.globalAlpha = .45;
      for (const o of n.chord) if (o) c.fillRect(x, y - (o) * CH + 5, w, CH - 10);
      c.globalAlpha = 1;
    }
    c.fillStyle = color; c.globalAlpha = ghost ? .75 : 1;
    c.beginPath(); c.roundRect(x, y + 1, Math.max(3, w), CH - 2, 3); c.fill(); c.globalAlpha = 1;
    if (sel) { c.strokeStyle = '#fff'; c.lineWidth = 2; c.beginPath(); c.roundRect(x + 1, y + 2, Math.max(1, w - 2), CH - 4, 2); c.stroke(); }
    if (w > 26) {
      c.fillStyle = '#12121c'; c.font = '600 11px ' + css('--font');
      const lab = chordId !== 'single' && chordId ? M.chordLabel(n) : M.noteName(n.note);
      c.save(); c.beginPath(); c.rect(x, y, w, CH); c.clip(); c.fillText(lab, x + 5, y + CH / 2 + 1); c.restore();
    }
  }
  drawRuler(c) {
    const P = this.P, W = this.w, rb = M.rowsPerBar(P), rpb = P.rows_per_beat;
    c.fillStyle = css('--panel'); c.fillRect(KEYS_W, 0, W - KEYS_W, RULER_H);
    if (S.barSel) {
      const x0 = this.X(S.barSel.a * rb), x1 = this.X((S.barSel.b + 1) * rb);
      c.fillStyle = S.loop ? 'rgba(232,228,124,.28)' : 'rgba(255,255,255,.14)'; c.fillRect(x0, 0, x1 - x0, RULER_H);
    }
    c.save(); c.beginPath(); c.rect(KEYS_W, 0, W - KEYS_W, RULER_H); c.clip();
    c.font = '12px ' + css('--font'); c.textBaseline = 'middle';
    const r0 = Math.max(0, Math.floor(this.rowAtX(KEYS_W))), r1 = Math.min(M.totalRows(P), Math.ceil(this.rowAtX(W)));
    for (let r = r0 - (r0 % rpb); r <= r1; r += rpb) {
      const x = Math.round(this.X(r)) + .5, bar = r % rb === 0;
      c.fillStyle = bar ? 'rgba(255,255,255,.6)' : 'rgba(255,255,255,.22)';
      c.fillRect(x - .5, bar ? 4 : RULER_H - 9, 1, bar ? RULER_H - 4 : 9);
      if (bar) { c.fillStyle = css('--text'); c.fillText(String(r / rb + 1), x + 5, 11); }
      else if (S.zoom * rpb >= 40) { c.fillStyle = css('--text-dim'); c.fillText((r % rb) / rpb + 1 + '', x + 4, RULER_H - 9); }
    }
    // marker for the edit cursor
    const cx = this.X(S.cursor); c.fillStyle = 'rgb(120,220,255)';
    c.beginPath(); c.moveTo(cx - 6, RULER_H - 11); c.lineTo(cx + 6, RULER_H - 11); c.lineTo(cx, RULER_H - 2); c.fill();
    if (S.playing) { const px = this.X(S.playRow); c.fillStyle = '#fff'; c.fillRect(px - 1, 0, 2, RULER_H); }
    c.restore();
    c.fillStyle = 'rgba(255,255,255,.2)'; c.fillRect(KEYS_W, RULER_H - 1, W - KEYS_W, 1);
  }
  drawKeys(c) {
    const nb = this.notesBottom;
    c.save(); c.beginPath(); c.rect(0, RULER_H, KEYS_W, nb - RULER_H); c.clip();
    const pTop = Math.min(PMAX, this.pitchAtY(RULER_H) + 1), pBot = Math.max(PMIN, this.pitchAtY(nb) - 1);
    c.font = '11px ' + css('--font'); c.textBaseline = 'middle';
    for (let p = pTop; p >= pBot; p--) {
      const y = this.Y(p), pc = p % 12, black = M.BLACK.has(pc);
      const held = this.held.has(p) || this.pressedKey === p;
      c.fillStyle = held ? VOICE[S.track] : (black ? '#2a2a38' : '#dcdce6');
      c.fillRect(0, y, black ? KEYS_W * .62 : KEYS_W - 1, CH - 1);
      if (black) { c.fillStyle = held ? VOICE[S.track] : '#c6c6d4'; c.fillRect(KEYS_W * .62, y, KEYS_W * .38 - 1, CH - 1); }
      if (!black) { c.fillStyle = 'rgba(0,0,0,.18)'; c.fillRect(0, y + CH - 1, KEYS_W - 1, 1); }
      if (pc === 0 || held) { c.fillStyle = '#12121c'; c.fillText(M.noteName(p), KEYS_W - 28, y + CH / 2 + 1); }
    }
    c.restore();
  }
  drawDrums(c) {
    const P = this.P, W = this.w, y0 = this.notesBottom, rb = M.rowsPerBar(P), rpb = P.rows_per_beat, total = M.totalRows(P);
    c.fillStyle = css('--panel-2'); c.fillRect(0, y0, W, DRUM_H);
    c.save(); c.beginPath(); c.rect(KEYS_W, y0, W - KEYS_W, DRUM_H); c.clip();
    const r0 = Math.max(0, Math.floor(this.rowAtX(KEYS_W))), r1 = Math.min(total, Math.ceil(this.rowAtX(W)));
    for (let k = 0; k < 3; k++) {
      const y = y0 + 3 + k * DRUM_ROW;
      c.fillStyle = k % 2 ? 'rgba(255,255,255,.02)' : 'rgba(255,255,255,.05)'; c.fillRect(KEYS_W, y, W - KEYS_W, DRUM_ROW);
      for (let r = r0; r <= r1; r++) {
        let a = 0; if (r % rb === 0) a = .3; else if (r % rpb === 0) a = .14; else if (S.zoom >= 12) a = .05;
        if (a) { c.fillStyle = `rgba(255,255,255,${a})`; c.fillRect(Math.round(this.X(r)), y, 1, DRUM_ROW); }
      }
    }
    const col = VOICE[P.drums.track || 0];
    const hov = this.hover && this.hover.zone === 'drums' && !this.drag ? this.hover : null;
    if (hov) { const x = this.X(hov.cell), y = y0 + 3 + hov.kind * DRUM_ROW; c.fillStyle = 'rgba(255,255,255,.14)'; c.fillRect(x, y + 1, this.snap * S.zoom - 1, DRUM_ROW - 2); }
    for (const h of P.drums.hits) {
      if (h.row < r0 - 4 || h.row > r1) continue;
      const k = KINDS.indexOf(h.kind); if (k < 0) continue;
      const w = Math.max(5, Math.min(this.snap, 2) * S.zoom - 2);
      c.fillStyle = col; c.beginPath(); c.roundRect(this.X(h.row) + 1, y0 + 3 + k * DRUM_ROW + 3, w, DRUM_ROW - 6, 3); c.fill();
    }
    if (S.playing || S.playRow > 0) this.vline(c, this.X(S.playRow), y0, y0 + DRUM_H, '#fff', false);
    c.restore();
    c.font = '12px ' + css('--font'); c.textBaseline = 'middle';
    for (let k = 0; k < 3; k++) { c.fillStyle = css('--text'); c.fillText(KIND_NAMES[k], 8, y0 + 3 + k * DRUM_ROW + DRUM_ROW / 2); }
  }
  // ---------- hit testing
  zoneAt(x, y) {
    const nb = this.notesBottom;
    if (y < RULER_H) return x < KEYS_W ? 'corner' : 'ruler';
    if (y >= nb && this.dh) return x < KEYS_W ? 'drumlabel' : 'drums';
    return x < KEYS_W ? 'keys' : 'notes';
  }
  noteGeom(n) { return { x: this.X(n.row), y: this.Y(n.note), w: n.len * S.zoom - 1 }; }
  noteHit(x, y) {
    const notes = this.P.tracks[S.track].notes;
    for (let i = notes.length - 1; i >= 0; i--) {
      const n = notes[i], g = this.noteGeom(n);
      if (x >= g.x && x <= g.x + Math.max(3, g.w) && y >= g.y && y < g.y + CH) {
        const edge = Math.min(9, Math.max(4, g.w * .3));
        return { note: n, edge: x >= g.x + g.w - edge };
      }
    }
    return null;
  }
  pos(e) { const r = this.sc.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
  inScrollbar(e) { const r = this.sc.getBoundingClientRect(); return e.clientX - r.left > this.sc.clientWidth || e.clientY - r.top > this.sc.clientHeight; }
  spot(x, y) {
    const zone = this.zoneAt(x, y), row = Math.floor(this.rowAtX(x)), o = { zone, row, x, y };
    if (zone === 'notes' || zone === 'keys') o.pitch = this.pitchAtY(y);
    if (zone === 'notes') { const h = this.noteHit(x, y); if (h) { o.note = h.note; o.edge = h.edge; } }
    if (zone === 'drums') { o.kind = Math.max(0, Math.min(2, Math.floor((y - this.notesBottom - 3) / DRUM_ROW))); o.cell = Math.floor(row / this.snap) * this.snap; }
    return o;
  }
  // where a new note would go if you clicked at row/pitch: never on top of another note
  newNoteSpot(row, pitch) {
    const P = this.P, ti = S.track, total = M.totalRows(P);
    let start = Math.floor(row / this.snap) * this.snap;
    for (const n of P.tracks[ti].notes) if (n.row <= row && row < n.row + n.len) return null;
    for (const n of P.tracks[ti].notes) if (n.row <= start && start < n.row + n.len) start = n.row + n.len;
    if (start >= total || start > row) { if (start > row) return null; }
    const len = Math.min(this.snap, M.roomAfter(P, ti, start), total - start);
    if (len < 1) return null;
    return { row: start, len, note: this.snapPitch(pitch) };
  }
  // ---------- mouse
  down(e) {
    if (this.inScrollbar(e)) return;
    const { x, y } = this.pos(e), s = this.spot(x, y);
    this.sc.focus({ preventScroll: true });
    if (e.button === 2) { // right click deletes
      if (s.note) {
        const set = S.sel.has(s.note) ? new Set(S.sel) : new Set([s.note]);
        edit(set.size > 1 ? 'Delete notes' : 'Delete note', p => { p.tracks[S.track].notes = p.tracks[S.track].notes.filter(n => !set.has(n)); });
        for (const n of set) S.sel.delete(n);
        emit('sel'); this.h.toast?.(set.size > 1 ? `Deleted ${set.size} notes.` : 'Note deleted.', true);
      }
      return;
    }
    if (e.button !== 0) return;
    e.preventDefault();
    switch (s.zone) {
      case 'keys': this.pressedKey = s.pitch; this.drag = { type: 'key', pitch: s.pitch }; this.h.preview(s.pitch, true); this.invalidate(); break;
      case 'drumlabel': { const k = Math.max(0, Math.min(2, Math.floor((y - this.notesBottom - 3) / DRUM_ROW))); this.h.previewDrum(KINDS[k]); break; }
      case 'corner': break;
      case 'ruler': this.drag = { type: 'ruler', x0: x, moved: false, row: Math.max(0, Math.min(M.totalRows(this.P) - 1, s.row)) }; break;
      case 'drums': this.downDrums(s); break;
      case 'notes': this.downNotes(e, s); break;
    }
  }
  downDrums(s) {
    const P = this.P, kind = KINDS[s.kind], cell = s.cell, snap = this.snap;
    if (cell >= M.totalRows(P)) return;
    const exists = P.drums.hits.some(h => h.kind === kind && h.row >= cell && h.row < cell + snap);
    this.drag = { type: 'drum', mode: exists ? 'remove' : 'add', kind, seen: new Set(), before: JSON.stringify(P.drums.hits) };
    this.applyDrum(cell);
    if (!exists) this.h.previewDrum(kind);
  }
  applyDrum(cell) {
    const d = this.drag, P = this.P, key = d.kind + cell; if (d.seen.has(key)) return; d.seen.add(key);
    const snap = this.snap;
    if (cell < 0 || cell >= M.totalRows(P)) return;
    if (d.mode === 'remove') P.drums.hits = P.drums.hits.filter(h => !(h.kind === d.kind && h.row >= cell && h.row < cell + snap));
    else if (!P.drums.hits.some(h => h.kind === d.kind && h.row >= cell && h.row < cell + snap)) P.drums.hits.push({ row: cell, kind: d.kind });
    this.invalidate();
  }
  downNotes(e, s) {
    const P = this.P, add = e.shiftKey || e.metaKey || e.ctrlKey;
    if (s.note) {
      const n = s.note;
      if (add) { if (S.sel.has(n)) S.sel.delete(n); else S.sel.add(n); emit('sel'); if (!S.sel.has(n)) return; }
      else if (!S.sel.has(n)) { S.sel.clear(); S.sel.add(n); emit('sel'); }
      this.h.preview(n.note, true, n);
      if (s.edge) {
        const notes = [...S.sel], lens = new Map(notes.map(m => [m, m.len]));
        this.drag = { type: 'resize', x0: s.x, anchor: n, notes, lens, moved: false, orig: new Map(lens) };
      } else {
        this.drag = { type: 'move', x0: s.x, y0: s.y, anchor: n, moved: false, dRow: 0, dPitch: 0, collapse: !add && S.sel.size > 1, previewed: n.note };
      }
      return;
    }
    if (add || S.tool === 'select') { this.drag = { type: 'box', x0: s.x, y0: s.y, x1: s.x, y1: s.y, moved: false, add }; return; }
    // pencil on empty space
    if (S.sel.size) { S.sel.clear(); emit('sel'); this.h.hint?.('Selection cleared. Click again to add a note.'); return; }
    const g = this.newNoteSpot(s.row, s.pitch);
    if (!g) { this.h.toast?.('A track plays one note at a time, and another note already sounds here. Shorten it first, or use another track.'); return; }
    const t = P.tracks[S.track];
    const note = { row: g.row, len: g.len, note: g.note, inst: t.inst || Object.keys(P.instruments)[0] || null, chord: t.chord ? [...t.chord] : null };
    if (!note.inst) delete note.inst;
    P.tracks[S.track].notes.push(note); P.tracks[S.track].notes.sort((a, b) => a.row - b.row);
    this.drag = { type: 'draw', n: note, x0: s.x, startRow: g.row, moved: false };
    this.h.preview(note.note, true, note); this.invalidate();
  }
  move(e) {
    const { x, y } = this.pos(e);
    const d = this.drag;
    if (!d) {
      if (!this.sc.matches(':hover') && !this.hover) return;
      if (e.target !== this.sc && !this.sc.contains(e.target)) { if (this.hover) { this.hover = null; this.invalidate(); } return; }
      const s = this.spot(x, y); this.hover = s;
      this.sc.style.cursor = s.zone === 'notes' ? (s.note ? (s.edge ? 'ew-resize' : 'grab') : (S.tool === 'select' ? 'crosshair' : 'cell')) : (s.zone === 'ruler' ? 'pointer' : s.zone === 'keys' || s.zone === 'drums' ? 'pointer' : 'default');
      this.h.hover?.(s); this.invalidate(); return;
    }
    const P = this.P, total = M.totalRows(P);
    if (d.type === 'move') {
      if (!d.moved && Math.hypot(x - d.x0, y - d.y0) < 4) return;
      d.moved = true;
      const sel = [...S.sel], snap = this.snap;
      let dRow = Math.round((x - d.x0) / S.zoom / snap) * snap;
      dRow = Math.max(dRow, -Math.min(...sel.map(n => n.row)));
      dRow = Math.min(dRow, total - Math.max(...sel.map(n => n.row + n.len)));
      let np = this.snapPitch(d.anchor.note + Math.round(-(y - d.y0) / CH));
      let dPitch = np - d.anchor.note;
      dPitch = Math.max(dPitch, PMIN - Math.min(...sel.map(n => n.note)));
      dPitch = Math.min(dPitch, PMAX - Math.max(...sel.map(n => n.note)));
      d.dRow = dRow; d.dPitch = dPitch;
      if (d.anchor.note + dPitch !== d.previewed) { d.previewed = d.anchor.note + dPitch; this.h.preview(d.previewed, true, d.anchor); }
      this.sc.style.cursor = 'grabbing'; this.invalidate();
    } else if (d.type === 'resize') {
      if (!d.moved && Math.abs(x - d.x0) < 3) return; d.moved = true;
      const snap = this.snap, a = d.anchor, aend = a.row + d.orig.get(a);
      const newEnd = Math.round((aend + (x - d.x0) / S.zoom) / snap) * snap;
      const delta = newEnd - aend;
      for (const n of d.notes) {
        const room = M.roomAfter(P, S.track, n.row, new Set(d.notes));
        d.lens.set(n, Math.max(1, Math.min(room, d.orig.get(n) + delta)));
      }
      this.invalidate();
    } else if (d.type === 'draw') {
      if (Math.abs(x - d.x0) > 3) d.moved = true;
      if (d.moved) {
        const snap = this.snap, endRow = Math.ceil((this.rowAtX(x)) / snap) * snap;
        const room = M.roomAfter(P, S.track, d.n.row, new Set([d.n]));
        d.n.len = Math.max(1, Math.min(room, endRow - d.n.row, total - d.n.row)); this.invalidate();
      }
    } else if (d.type === 'box') {
      d.x1 = x; d.y1 = y; if (Math.hypot(x - d.x0, y - d.y0) > 3) d.moved = true; this.invalidate();
    } else if (d.type === 'drum') {
      const s = this.spot(x, y); if (s.zone === 'drums' || true) { const cell = Math.floor(Math.floor(this.rowAtX(x)) / this.snap) * this.snap; this.applyDrum(cell); }
    } else if (d.type === 'ruler') {
      if (!d.moved && Math.abs(x - d.x0) > 5) d.moved = true;
      if (d.moved) { const rb = M.rowsPerBar(P), b0 = Math.floor(d.row / rb), b1 = Math.max(0, Math.min(P.bars - 1, Math.floor(this.rowAtX(x) / rb))); this.h.setBarSel(Math.min(b0, b1), Math.max(b0, b1)); }
    } else if (d.type === 'key') {
      const p = this.pitchAtY(y); if (p !== d.pitch && p >= PMIN && p <= PMAX) { this.h.preview(d.pitch, false); d.pitch = p; this.pressedKey = p; this.h.preview(p, true); this.invalidate(); }
    }
  }
  up(e) {
    const d = this.drag; if (!d) return;
    this.drag = null; const P = this.P;
    if (d.type === 'key') { this.pressedKey = null; this.h.preview(d.pitch, false); this.invalidate(); return; }
    if (d.type === 'move') {
      this.h.preview(d.previewed, false);
      if (d.moved && (d.dRow || d.dPitch)) {
        const moved = new Set(S.sel);
        edit(moved.size > 1 ? 'Move notes' : 'Move note', p => {
          for (const n of moved) { n.row += d.dRow; n.note += d.dPitch; }
          for (const n of moved) M.placeNote(p, S.track, n, moved);
        });
      }
      // handled below by the safer path
      if (!d.moved && d.collapse) { S.sel.clear(); S.sel.add(d.anchor); emit('sel'); }
      this.invalidate();
      return;
    }
    if (d.type === 'resize') {
      this.h.preview(d.anchor.note, false);
      if (d.moved) edit('Change length', p => { for (const n of d.notes) n.len = d.lens.get(n); });
      this.invalidate(); return;
    }
    if (d.type === 'draw') {
      this.h.preview(d.n.note, false);
      commit('Add note'); emit('sel'); return;
    }
    if (d.type === 'box') {
      if (!d.moved) { if (!d.add) { S.sel.clear(); emit('sel'); } this.invalidate(); return; }
      const x0 = Math.min(d.x0, d.x1), x1 = Math.max(d.x0, d.x1), y0 = Math.min(d.y0, d.y1), y1 = Math.max(d.y0, d.y1);
      if (!d.add) S.sel.clear();
      for (const n of P.tracks[S.track].notes) { const g = this.noteGeom(n); if (g.x <= x1 && g.x + g.w >= x0 && g.y <= y1 && g.y + CH >= y0) S.sel.add(n); }
      emit('sel'); this.h.hint?.(S.sel.size + ' note' + (S.sel.size === 1 ? '' : 's') + ' selected. Press Delete to remove, or drag to move.'); return;
    }
    if (d.type === 'drum') {
      const now = JSON.stringify(P.drums.hits);
      if (now !== d.before) { const after = P.drums.hits; P.drums.hits = JSON.parse(d.before); edit(d.mode === 'add' ? 'Add drum hit' : 'Remove drum hit', p => { p.drums.hits = after; }); }
      this.invalidate(); return;
    }
    if (d.type === 'ruler') {
      if (!d.moved) this.h.seek(d.row);
      return;
    }
  }
  wheel(e) {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault(); const { x } = this.pos(e);
      this.setZoom(S.zoom * Math.exp(-e.deltaY * .01), x); this.h.onZoom?.();
    }
  }
}
