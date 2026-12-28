// The side panel: Sound (pick + shape), Chords, Song settings.
import { S, edit, commit, emit, on, setKey } from './store.js';
import * as M from './model.js';
import { el, $ } from './ui.js';
import { VOICE } from './grid.js';

const ATTACK_MS = [2, 8, 16, 24, 38, 56, 68, 80, 100, 250, 500, 800, 1000, 3000, 5000, 8000];
const WORD = v => v <= 2 ? 'instant' : v <= 6 ? 'quick' : v <= 10 ? 'medium' : 'slow';
const WAVES = [
  { id: 'tri', name: 'Soft', chip: 'triangle' }, { id: 'saw', name: 'Buzzy', chip: 'sawtooth' },
  { id: 'pulse', name: 'Hollow', chip: 'pulse' }, { id: 'noise', name: 'Noise', chip: 'noise' },
];
const MORE_WAVES = [['saw+tri', 'Buzzy + soft (saw+tri)'], ['pulse+tri', 'Hollow + soft (pulse+tri)'], ['pulse+saw', 'Hollow + buzzy (pulse+saw)'],
  ['pulse+sync', 'Pulse, hard sync'], ['saw+sync', 'Saw, hard sync'], ['tri+sync', 'Triangle, hard sync'], ['tri+ring', 'Triangle, ring (bell-like)']];

let H = null;           // hooks from main.js
let selfEdit = false, shownPanel = null;
export function initPanels(hooks) {
  H = hooks;
  document.querySelectorAll('#sideTabs .tab').forEach(b => b.addEventListener('click', () => { S.panel = b.dataset.panel; render(); }));
  on('load', render); on('sel', render);
  on('change', d => { if (!selfEdit) render(); });
  on('track', render);
  render();
}
export function render() {
  if (!S.project) return;
  document.querySelectorAll('#sideTabs .tab').forEach(b => { b.classList.toggle('on', b.dataset.panel === S.panel); b.setAttribute('aria-selected', b.dataset.panel === S.panel); });
  const box = $('#sidePanel'), top = shownPanel === S.panel ? box.scrollTop : 0;   // a tab you just opened starts at its top
  shownPanel = S.panel;
  box.replaceChildren(S.panel === 'sound' ? soundPanel() : S.panel === 'chords' ? chordsPanel() : songPanel());
  box.scrollTop = top;
}
// run fn as a live change (no undo step yet); commitLabel on release
function live(fn, label, sound) {
  fn(S.project); H.touch();
  if (label) commit(label);
  if (sound) H.previewSound();
}
function qc(label) { selfEdit = true; commit(label); selfEdit = false; }
const track = () => S.project.tracks[S.track];
const selNotes = () => [...S.sel];
export function currentInstId() {
  const n = selNotes()[0];
  return (n && n.inst) || track().inst || Object.keys(S.project.instruments)[0];
}
export function ensureInstrument(p, id) {
  if (!p.instruments[id]) { const pr = H.presets()[id]; if (pr) p.instruments[id] = M.clone(pr); }
  return p.instruments[id];
}
function usage(id) { let c = 0; for (const t of S.project.tracks) for (const n of t.notes) if ((n.inst || t.inst) === id) c++; return c; }

// ---------------- Sound
function soundPanel() {
  const P = S.project, wrap = el('div', { class: 'sounds' });
  const sel = selNotes(), t = track();
  const id = currentInstId(), inst = P.instruments[id];
  wrap.append(el('div', { class: 'sec' },
    el('div', { class: 'applies' }, sel.length
      ? `Sound for the ${sel.length} selected note${sel.length > 1 ? 's' : ''}`
      : `Sound for new notes on track ${S.track + 1}, ${t.name}`),
    el('p', { text: sel.length ? 'Pick a sound below to change just these notes.' : 'Pick a sound below. You will hear it right away. Select notes first to change only those.' })));
  const presets = H.presets(), groups = [];
  for (const [pid, pr] of Object.entries(presets)) {
    const g = pr.group || 'Sounds'; let G = groups.find(x => x.g === g);
    if (!G) groups.push(G = { g, items: [] }); G.items.push([pid, pr]);
  }
  const list = el('div', { class: 'sec' });
  for (const G of groups) {
    list.append(el('div', { class: 'grp', text: G.g }));
    for (const [pid, pr] of G.items) {
      const on_ = pid === id;
      list.append(el('button', { class: 'sbtn' + (on_ ? ' on' : ''), title: pr.blurb || `${pr.name}: a ${WAVES.find(w => w.id === String(pr.wave).split('+')[0])?.name?.toLowerCase() || ''} sound`, 'data-preset': pid, onclick: () => pickSound(pid) },
        el('span', { text: pr.name }), el('small', { text: String(pr.wave).replace('+', ' + ') })));
    }
  }
  wrap.append(list);
  if (inst) wrap.append(shapePanel(id, inst));
  wrap.append(filterPanel());
  return wrap;
}
function pickSound(pid) {
  const sel = selNotes();
  edit(sel.length ? 'Change sound' : 'Change track sound', p => {
    ensureInstrument(p, pid);
    if (sel.length) for (const n of sel) n.inst = pid; else p.tracks[S.track].inst = pid;
  });
  H.touch(); H.previewSound();
}
function shapePanel(id, inst) {
  const d = el('div', { class: 'sec', id: 'shape' });
  const base = H.presets()[id];
  d.append(el('h3', { text: 'Shape this sound' }));
  const uses = usage(id);
  d.append(el('p', { text: `"${inst.name || id}" is used by ${uses} note${uses === 1 ? '' : 's'}. Changes here affect all of them and you hear each change at once.` }));
  const set = (fn, label, sound = true) => live(p => fn(p.instruments[id]), label, sound);
  // volume curve
  d.append(el('h3', { text: 'Loudness of one note over time' }));
  const cv = el('canvas', { id: 'envCanvas', width: 640, height: 260, title: 'Drag the three round handles: how fast the note comes in, how fast it falls, how loud it holds, and how long it fades out.' });
  const read = el('div', { class: 'envread' });
  d.append(cv, read);
  envEditor(cv, read, id, set);
  // wave
  d.append(el('h3', { text: 'Wave shape' }));
  const wg = el('div', { class: 'wavegrid' });
  const w0 = String(inst.wave);
  for (const w of WAVES) {
    const c = el('canvas', { width: 108, height: 52 }); drawWave(c, w.id);
    wg.append(el('button', { class: 'wbtn' + (w0 === w.id ? ' on' : ''), title: `${w.name}: the ${w.chip} wave`, 'data-wave': w.id, onclick: () => set(i => { i.wave = w.id; }, 'Change wave') }, c, el('span', { text: w.name }), el('small', { text: w.chip })));
  }
  d.append(wg);
  const more = el('select', { 'aria-label': 'More waves', title: 'Mixed waves and special effects' }, el('option', { value: '', text: 'More waves...' }), MORE_WAVES.map(([v, n]) => el('option', { value: v, text: n, selected: w0 === v })));
  more.addEventListener('change', () => more.value && set(i => { i.wave = more.value; }, 'Change wave'));
  d.append(el('div', { class: 'row' }, more));
  if (w0.includes('pulse')) {
    d.append(slider('Width', 'How thin or hollow the sound is (the pulse width)', .05, .95, .01, inst.pw ?? .5, v => v.toFixed(2), v => set(i => { i.pw = v; }, null), () => qc('Change width')));
    d.append(slider('Width moves', 'The width slowly sweeps back and forth, which makes the sound shimmer', 0, 24, 1, inst.pw_sweep || 0, v => v ? v : 'still', v => set(i => { i.pw_sweep = v; }, null), () => qc('Change width movement')));
  }
  // vibrato
  const vib = inst.vibrato && inst.vibrato[1] ? inst.vibrato : null;
  d.append(el('div', { class: 'row check' }, el('label', {}, el('input', { type: 'checkbox', checked: !!vib, id: 'vibOn', onchange: e => set(i => { i.vibrato = e.target.checked ? [12, 9, 4] : null; }, 'Vibrato') }), 'Vibrato (wobble the pitch)')));
  if (vib) {
    d.append(slider('Amount', 'How much the pitch wobbles', 1, 4, 1, 12 - vib[1], v => ['', 'tiny', 'light', 'medium', 'strong'][v], v => set(i => { i.vibrato[1] = 12 - v; }, null), () => qc('Vibrato amount')));
    d.append(slider('Starts after', 'How long the note plays before the wobble starts', 0, 40, 1, vib[0], v => (v / 50).toFixed(2) + ' s', v => set(i => { i.vibrato[0] = v; }, null), () => qc('Vibrato delay')));
    d.append(slider('Speed', 'How fast the wobble goes', 1, 12, 1, 13 - vib[2], v => v, v => set(i => { i.vibrato[2] = 13 - v; }, null), () => qc('Vibrato speed')));
  }
  d.append(el('div', { class: 'row check' }, el('label', { title: 'Each new note gets a clean, sharp start (the C64 hard restart trick).' }, el('input', { type: 'checkbox', checked: inst.hard_restart !== false, onchange: e => set(i => { i.hard_restart = e.target.checked; }, 'Crisp starts') }), 'Crisp starts (a clean, sharp beginning)')));
  d.append(el('div', { class: 'row check' }, el('label', { title: 'When a note follows another, the pitch slides instead of restarting. Good for pads.' }, el('input', { type: 'checkbox', checked: !!inst.legato, onchange: e => set(i => { i.legato = e.target.checked; }, 'Glide') }), 'Glide between notes (no restart)')));
  const tr = inst.transient;
  const det = el('details', { open: !!tr }, el('summary', { text: 'Drum hit at the start of each note' }));
  det.append(el('div', { class: 'row check' }, el('label', {}, el('input', { type: 'checkbox', checked: !!tr, onchange: e => set(i => { i.transient = e.target.checked ? { frames: 2, wave: 'noise', freq: 64, slide: -6 } : null; }, 'Start hit') }), 'Add a short click or thump first')));
  if (tr) {
    det.append(el('div', { class: 'row' }, el('label', { text: 'Sound of the hit' }), el('select', { 'aria-label': 'Hit wave', onchange: e => set(i => { i.transient.wave = e.target.value; }, 'Start hit') }, ['noise', 'pulse', 'saw', 'tri'].map(w => el('option', { value: w, text: { noise: 'Noise (snare, hat)', pulse: 'Pulse (kick)', saw: 'Saw', tri: 'Soft' }[w], selected: tr.wave === w })))));
    det.append(slider('Length', 'How long the hit lasts, in 50ths of a second', 1, 8, 1, tr.frames, v => v, v => set(i => { i.transient.frames = v; }, null), () => qc('Start hit')));
    det.append(slider('Pitch', 'High numbers are high pitched', 1, 255, 1, tr.freq, v => v, v => set(i => { i.transient.freq = v; }, null), () => qc('Start hit')));
    det.append(slider('Falls by', 'How fast the pitch drops (negative) or rises', -16, 16, 1, tr.slide || 0, v => v, v => set(i => { i.transient.slide = v; }, null), () => qc('Start hit')));
  }
  d.append(det);
  const acts = el('div', { class: 'row' });
  acts.append(el('button', { class: 'btn small', title: 'Keep this sound and make a second copy to change on its own', onclick: () => copySound(id) }, 'Make my own copy'));
  if (base && JSON.stringify(base) !== JSON.stringify(inst)) acts.append(el('button', { class: 'btn small', title: 'Put this sound back to how it came', onclick: () => edit('Reset sound', p => { p.instruments[id] = M.clone(base); }) }, 'Reset to original'));
  d.append(acts);
  return d;
}
function copySound(id) {
  let k = 2, nid; do { nid = `mine${k++}`; } while (S.project.instruments[nid]);
  const sel = selNotes();
  edit('Copy sound', p => {
    const c = M.clone(p.instruments[id]); c.name = (c.name || id) + ' (mine)'; p.instruments[nid] = c;
    if (sel.length) for (const n of sel) n.inst = nid; else p.tracks[S.track].inst = nid;
  });
  H.toast(`Made "${S.project.instruments[nid].name}". Changes now affect only this copy.`);
}
function slider(label, tip, min, max, step, val, fmt, oninput, onchange) {
  const out = el('span', { class: 'val', text: fmt(val) });
  const inp = el('input', { type: 'range', min, max, step, value: val, 'aria-label': label, title: tip });
  inp.addEventListener('input', () => { const v = +inp.value; out.textContent = fmt(v); oninput(v); });
  inp.addEventListener('change', () => onchange && onchange());
  return el('div', { class: 'row' }, el('label', { text: label, title: tip }), inp, out);
}
function drawWave(c, w) {
  const g = c.getContext('2d'), W = c.width, Hh = c.height; g.strokeStyle = '#dcdcf0'; g.lineWidth = 3; g.lineJoin = 'round'; g.beginPath();
  const pad = 6, T = Hh - pad, B = pad;
  if (w === 'tri') { g.moveTo(pad, Hh / 2); g.lineTo(W * .25, B); g.lineTo(W * .75, T); g.lineTo(W - pad, Hh / 2); }
  else if (w === 'saw') { g.moveTo(pad, T); g.lineTo(W / 2, B); g.lineTo(W / 2, T); g.lineTo(W - pad, B); }
  else if (w === 'pulse') { g.moveTo(pad, T); g.lineTo(pad, B); g.lineTo(W * .3, B); g.lineTo(W * .3, T); g.lineTo(W * .65, T); g.lineTo(W * .65, B); g.lineTo(W - pad, B); }
  else { g.moveTo(pad, Hh / 2); let s = 7; for (let x = pad; x < W - pad; x += 6) { s = (s * 1103515245 + 12345) & 0x7fffffff; g.lineTo(x, B + (s % (T - B))); } }
  g.stroke();
}
// the draggable loudness curve
function envEditor(cv, read, id, set) {
  const inst = () => S.project.instruments[id];
  const W = cv.width, Hh = cv.height, pad = 18, top = 26, bot = Hh - 26;
  const f = v => 28 + v * 14, finv = px => Math.max(0, Math.min(15, Math.round((px - 28) / 14)));
  const geom = () => {
    const [a, d, s, r] = inst().adsr;
    const x0 = pad, xa = x0 + f(a), xd = xa + f(d), xs = xd + 90, xr = xs + f(r);
    const ys = bot - (bot - top) * s / 15;
    return { x0, xa, xd, xs, xr, ys, a, d, s, r };
  };
  const paint = () => {
    const g = cv.getContext('2d'), q = geom(); g.clearRect(0, 0, W, Hh);
    g.strokeStyle = 'rgba(255,255,255,.1)'; g.lineWidth = 1; for (const y of [top, (top + bot) / 2, bot]) { g.beginPath(); g.moveTo(pad, y); g.lineTo(W - pad, y); g.stroke(); }
    g.fillStyle = 'rgba(143,152,255,.2)'; g.beginPath(); g.moveTo(q.x0, bot); g.lineTo(q.xa, top); g.lineTo(q.xd, q.ys); g.lineTo(q.xs, q.ys); g.lineTo(q.xr, bot); g.closePath(); g.fill();
    g.strokeStyle = VOICE[0]; g.lineWidth = 3; g.lineJoin = 'round'; g.stroke();
    g.fillStyle = '#c9c9dc'; g.font = '20px ' + getComputedStyle(document.body).fontFamily;
    g.fillText('loud', pad, top - 6); g.fillText('quiet', pad, bot + 20);
    g.fillStyle = '#fff';
    for (const [x, y] of [[q.xa, top], [q.xd, q.ys], [q.xr, bot]]) { g.beginPath(); g.arc(x, y, 11, 0, 7); g.fill(); g.strokeStyle = VOICE[0]; g.lineWidth = 3; g.stroke(); }
    const a = inst().adsr;
    read.replaceChildren(el('span', { text: `Comes in: ${WORD(a[0])}` }), el('span', { text: `Falls: ${WORD(a[1])}` }), el('span', { text: `Holds at ${Math.round(a[2] / 15 * 100)}%` }), el('span', { text: `Fades out: ${WORD(a[3])}` }));
  };
  paint();
  let drag = null;
  const pt = e => { const r = cv.getBoundingClientRect(); return { x: (e.clientX - r.left) * W / r.width, y: (e.clientY - r.top) * Hh / r.height }; };
  cv.addEventListener('pointerdown', e => {
    const p = pt(e), q = geom();
    const hs = [['a', q.xa, top], ['d', q.xd, q.ys], ['r', q.xr, bot]];
    let best = null, bd = 1e9; for (const h of hs) { const dd = Math.hypot(h[1] - p.x, h[2] - p.y); if (dd < bd) { bd = dd; best = h[0]; } }
    if (bd < 40) { drag = best; cv.setPointerCapture(e.pointerId); }
  });
  cv.addEventListener('pointermove', e => {
    const p = pt(e), q = geom(); if (!drag) return;
    set(i => {
      if (drag === 'a') i.adsr[0] = finv(p.x - q.x0);
      if (drag === 'd') { i.adsr[1] = finv(p.x - q.xa); i.adsr[2] = Math.max(0, Math.min(15, Math.round((bot - p.y) / (bot - top) * 15))); }
      if (drag === 'r') i.adsr[3] = finv(p.x - q.xs);
    }, null, false); paint();
  });
  cv.addEventListener('pointerup', () => { if (drag) { drag = null; commit('Change loudness curve'); H.previewSound(); } });
}
// ---------------- Filter (whole song)
function filterPanel() {
  const P = S.project, f = P.filter, d = el('details', { open: !!f }, el('summary', { text: 'Filter for the whole song' }));
  const setf = (fn, label) => live(p => fn(p.filter), label, true);
  d.append(el('p', { text: 'The filter darkens or thins the sound of the tracks you choose, like a tone control. It is one setting for the whole song.' }));
  d.append(el('div', { class: 'row check' }, el('label', {}, el('input', { type: 'checkbox', id: 'filterOn', checked: !!f, onchange: e => { edit('Filter', p => { p.filter = e.target.checked ? { route: [1], cutoff: 112, res: 6, mode: 'lp', sweep: 3, depth: 72 } : null; }); H.previewSound(); } }), 'Use the filter')));
  if (f) {
    d.append(el('div', { class: 'stack' }, el('div', { class: 'cap', text: 'Applies to' }), ...[0, 1, 2].map(i => el('label', { class: 'chk' }, el('input', { type: 'checkbox', checked: f.route.includes(i), onchange: e => setf(fl => { fl.route = e.target.checked ? [...new Set([...fl.route, i])].sort() : fl.route.filter(x => x !== i); }, 'Filter tracks') }), `Track ${i + 1}, ${P.tracks[i].name}`))));
    d.append(el('div', { class: 'row' }, el('label', { text: 'Style' }), el('select', { 'aria-label': 'Filter style', onchange: e => setf(fl => { fl.mode = e.target.value; }, 'Filter style') },
      [['lp', 'Dark and soft (low pass)'], ['bp', 'Nasal (band pass)'], ['hp', 'Thin and airy (high pass)']].map(([v, n]) => el('option', { value: v, text: n, selected: f.mode === v })))));
    d.append(slider('Brightness', 'The cutoff: low is dark, high is bright', 0, 255, 1, f.cutoff, v => v, v => setf(fl => { fl.cutoff = v; }, null), () => qc('Filter brightness')));
    d.append(slider('Edge', 'The resonance: a whistling edge at the cutoff. Keep it moderate.', 0, 15, 1, f.res, v => v, v => setf(fl => { fl.res = v; }, null), () => qc('Filter edge')));
    d.append(slider('Sweep speed', 'The cutoff slowly goes up and down. 0 means it stays still.', 0, 15, 1, f.sweep || 0, v => v || 'still', v => setf(fl => { fl.sweep = v; }, null), () => qc('Filter sweep')));
    d.append(slider('Sweep range', 'How far the sweep travels', 0, 120, 1, f.depth || 0, v => v, v => setf(fl => { fl.depth = v; }, null), () => qc('Filter range')));
  }
  return d;
}
// ---------------- Chords
function chordsPanel() {
  const t = track(), sel = selNotes(), wrap = el('div');
  wrap.append(el('div', { class: 'sec' },
    el('div', { class: 'applies' }, sel.length ? `Chord for the ${sel.length} selected note${sel.length > 1 ? 's' : ''}` : `Chord for new notes on track ${S.track + 1}, ${t.name}`),
    el('p', { text: 'A chord is one block in the grid. The C64 has only three voices, so a chord plays as a very fast run through its notes, the classic C64 sound.' })));
  const cur = sel.length ? (sel.every(n => M.chordId(n.chord) === M.chordId(sel[0].chord)) ? M.chordId(sel[0].chord) : '') : M.chordId(t.chord);
  const g = el('div', { class: 'chordgrid' });
  for (const c of M.CHORDS) {
    const eg = c.offs ? ' (' + c.offs.map(o => M.NOTE_NAMES[(0 + o) % 12].replace('#', '#')).join(' ') + ')' : '';
    g.append(el('button', { class: 'btn' + (cur === c.id ? ' on' : ''), 'data-chord': c.id, title: c.offs ? `${c.name}: the root note plus ${c.offs.slice(1).map(o => o + ' half-steps up').join(', ')}` : 'One note at a time', onclick: () => {
      edit('Change chord', p => { if (sel.length) for (const n of sel) n.chord = c.offs ? [...c.offs] : null; else p.tracks[S.track].chord = c.offs ? [...c.offs] : null; });
      H.touch(); H.previewSound();
    } }, c.name));
  }
  wrap.append(g);
  wrap.append(el('div', { class: 'tip', style: 'margin-top:14px', text: 'Tip: use the "Warm chords" sound on a chord track, and try the Chord track with long notes: one block per bar sounds great.' }));
  return wrap;
}
// ---------------- Song
function songPanel() {
  const P = S.project, wrap = el('div');
  const mk = (label, input, tip) => el('div', { class: 'field' }, el('label', { text: label, title: tip }), input);
  const txt = (key, label, tip) => { const i = el('input', { type: 'text', value: P[key] || '', 'aria-label': label, title: tip, spellcheck: 'false' }); i.addEventListener('change', () => { edit('Change ' + label.toLowerCase(), p => { p[key] = i.value; }); if (key === 'title') emit('title'); }); return mk(label, i, tip); };
  wrap.append(el('div', { class: 'sec' }, el('h3', { text: 'About this song' }), txt('title', 'Title', 'Shown on the C64 screen and in the .sid file'), txt('author', 'Author', 'Shown on the C64 screen and in the .sid file')));
  const bars = el('input', { type: 'number', min: 1, max: M.MAX_BARS, value: P.bars, 'aria-label': 'Length in bars', title: 'How many bars long the song is before it loops' });
  bars.addEventListener('change', () => { const v = Math.max(1, Math.min(M.MAX_BARS, Math.round(+bars.value || 1))); setBars(v); });
  const bpb = el('select', { 'aria-label': 'Beats per bar', title: 'Beats in each bar' }, [3, 4].map(n => el('option', { value: n, text: n === 4 ? '4 (most songs)' : '3 (waltz)', selected: P.beats_per_bar === n })));
  bpb.addEventListener('change', () => edit('Change bar length', p => { const old = M.rowsPerBar(p); p.beats_per_bar = +bpb.value; const nb = M.rowsPerBar(p); if (nb !== old) { for (const t of p.tracks) for (const n of t.notes) { n.row = Math.round(n.row / old * nb); } for (const h of p.drums.hits) h.row = Math.round(h.row / old * nb); } }));
  wrap.append(el('div', { class: 'sec' }, el('h3', { text: 'Length' }), mk('Length in bars', bars), mk('Beats per bar', bpb), el('p', { text: 'The song loops after its last bar. Maximum ' + M.MAX_BARS + ' bars.' })));
  const region = el('select', { 'aria-label': 'TV system', title: 'PAL is what Europe used, NTSC is the US. The song plays at the right speed for the chosen one.' },
    [['pal', 'PAL (Europe, 50 Hz)'], ['ntsc', 'NTSC (USA, 60 Hz)']].map(([v, n]) => el('option', { value: v, text: n, selected: P.region === v })));
  region.addEventListener('change', () => { edit('Change TV system', p => { p.region = region.value; }); H.region(region.value); });
  wrap.append(el('div', { class: 'sec' }, el('h3', { text: 'Your C64' }), mk('TV system', region), el('p', { text: 'Choose the one that matches your C64 and your TV or capture box.' })));
  const free = el('input', { type: 'checkbox', checked: P.sfx_voice_free, id: 'sfxFree' });
  free.addEventListener('change', () => edit('Free voice for sound effects', p => { p.sfx_voice_free = free.checked; }));
  wrap.append(el('div', { class: 'sec' }, el('h3', { text: 'For games' }), el('div', { class: 'row check' }, el('label', {}, free, `Keep track 3 (${P.tracks[2].name}) empty so a game can use it for sound effects`)),
    el('p', { text: 'A game can play your song on two voices and keep the third for jumps, hits and pings.' })));
  const names = el('div', { class: 'sec' }, el('h3', { text: 'Track names' }));
  P.tracks.forEach((t, i) => { const inp = el('input', { type: 'text', value: t.name, 'aria-label': `Name of track ${i + 1}`, spellcheck: 'false' }); inp.addEventListener('change', () => { edit('Rename track', p => { p.tracks[i].name = inp.value || 'Track ' + (i + 1); }); H.labels(); }); names.append(mk('Track ' + (i + 1), inp)); });
  const dsel = el('select', { 'aria-label': 'Drums voice', title: 'On the C64 a drum hit uses one of the three voices for a moment. Bass is the usual choice.' }, P.tracks.map((t, i) => el('option', { value: i, text: `Track ${i + 1}, ${t.name}`, selected: P.drums.track === i })));
  dsel.addEventListener('change', () => edit('Change drum voice', p => { p.drums.track = +dsel.value; }));
  names.append(mk('Drums borrow', dsel), el('p', { text: 'The C64 has only three voices, so drums borrow one: while a drum hits, that track goes quiet for a moment.' }));
  wrap.append(names);
  return wrap;
}
export function setBars(v) {
  const P = S.project, old = P.bars;
  if (v === old) return;
  const hasStuff = v < old && P.tracks.some(t => t.notes.some(n => n.row >= v * M.rowsPerBar(P))) ;
  edit('Change length', p => { p.bars = v; M.trimToLength(p); });
  if (hasStuff) H.toast(`Song shortened to ${v} bars. Notes after that were removed. Undo brings them back.`);
  if (S.barSel && S.barSel.b >= v) S.barSel = null;
}
