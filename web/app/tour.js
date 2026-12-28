// First-run walkthrough: ends with the person having made a loop.
import { S, on } from './store.js';
import { el, $, clearToasts } from './ui.js';
import { setPref } from './files.js';

let H, step = 0, steps = [], timer = null, startInst = null;
const root = () => $('#tour');

function gridRect(part) {
  const r = $('#grid').getBoundingClientRect();
  if (part === 'drums') return { left: r.left, top: r.bottom - 80, width: r.width, height: 80 };
  return { left: r.left + 68, top: r.top + 30, width: r.width - 68, height: r.height - 110 };
}
const defs = () => { const n0 = S.project.tracks[S.track].notes.length; return [
  { sel: '#dockBody', place: 'above', title: 'Welcome to Composer 64', text: 'This is a piano. Click a key to hear it, hold it to keep it sounding, and drag across keys to slide. It sounds like the real C64 chip. Try a few keys.',
    done: () => S.playedLive, hint: 'Click the keys.' },
  { sel: '#dockRec', place: 'above', title: 'Record a tune', text: 'Press Record. You get one bar of clicks, then play four or more notes on the keyboard. Press Record again when you are done. Your notes snap to the grid.',
    done: () => !S.recording && S.project.tracks[S.track].notes.length >= Math.max(3, n0 + 3), hint: 'Press Record, then play.' },
  { sel: '#btnPlay', place: 'below', title: 'Hear it back', text: 'That is your tune. Press Play, or tap Space on your Mac keyboard. Press it again to stop.', done: () => S.playing, hint: 'Press Play or Space.' },
  { rect: () => gridRect('notes'), place: 'right', title: 'Fix notes in the grid', text: 'Every note you played is a block here. Click empty space to add a note, drag a block to move it, drag its right edge to change its length. Right-click a block to delete it.',
    done: () => !!S.gridEdited, hint: 'Add or move a note in the grid.' },
  { rect: () => gridRect('drums'), place: 'above', title: 'Add drums', text: 'The three rows at the bottom are drums: kick, snare and hi-hat. Click in them to add a hit, click a hit again to remove it. Add two or more.',
    done: () => S.project.drums.hits.length >= 2, hint: 'Click in the drum rows.', before: () => H.showDrums() },
  { sel: '#side', place: 'left', title: 'Choose a sound', text: 'Each track has a sound. Pick one on the right, for example "Bell" or "Bright lead". You hear it at once.',
    done: () => S.project.tracks[S.track].inst !== startInst, hint: 'Click a sound in the list.', before: () => H.showSounds() },
  { sel: '#btnLoop', place: 'below', title: 'Make it a loop', text: 'Turn on Loop. The song now repeats, and you can keep adding notes while it plays and hear each change right away.', done: () => S.loop, hint: 'Press Loop.' },
  { rect: () => ({ left: innerWidth / 2 - 4, top: 90, width: 8, height: 8 }), place: 'center', title: 'You made a loop', text: 'That is all of it. Your song saves itself. When you like it, press Play on my C64 to hear it on the real machine, or Export to make a .sid, .prg or .mp3. The ? button has help and shortcuts any time.',
    done: null, last: true },
]; };
export function startTour(hooks) {
  H = hooks || H; clearToasts(); step = 0; steps = defs(); startInst = S.project.tracks[S.track].inst;
  if (S.track !== 2 && S.project.tracks[2]) H.selectTrack(2);
  H.scrollTo(72); S.playedLive = false; S.gridEdited = false;
  const r = root(); r.hidden = false; r.replaceChildren();
  show(); clearInterval(timer); timer = setInterval(check, 250);
}
export function stopTour(done = true) { clearInterval(timer); const r = root(); r.hidden = true; r.replaceChildren(); if (done) setPref('tourDone', true); }
function check() {
  const s = steps[step]; if (!s) return;
  const ok = s.done && s.done();
  const card = $('#tour .card'); if (!card) return;
  const next = card.querySelector('.nextbtn'), msg = card.querySelector('.done');
  if (ok && msg && !msg.textContent) { msg.textContent = 'Nice. That worked.'; setTimeout(() => { if (steps[step] === s) { step++; show(); } }, 900); }
  positionHole(s);
}
function positionHole(s) {
  const hole = $('#tour .hole'); if (!hole) return;
  const r = s.rect ? s.rect() : document.querySelector(s.sel).getBoundingClientRect();
  Object.assign(hole.style, { left: r.left - 6 + 'px', top: r.top - 6 + 'px', width: r.width + 12 + 'px', height: r.height + 12 + 'px', display: s.last ? 'none' : 'block' });
}
function show() {
  const s = steps[step], r = root(); r.replaceChildren();
  if (!s) { stopTour(); return; }
  s.before?.(); clearToasts();
  const hole = el('div', { class: 'hole' }), card = el('div', { class: 'card', role: 'dialog', 'aria-label': 'Walkthrough' });
  card.append(el('h3', { text: s.title }), el('p', { text: s.text }), el('div', { class: 'done', text: '' }),
    el('div', { class: 'acts' }, el('span', { class: 'steps', text: `Step ${step + 1} of ${steps.length}` + (s.hint ? '  -  ' + s.hint : '') }),
      el('button', { class: 'btn small', text: s.last ? '' : 'Skip walkthrough', style: s.last ? 'display:none' : '', onclick: () => stopTour(true) }),
      el('button', { class: 'btn small primary nextbtn', text: s.last ? 'Start writing' : 'Next', onclick: () => { if (s.last) stopTour(true); else { step++; show(); } } })));
  r.append(hole, card); positionHole(s);
  const rc = s.rect ? s.rect() : document.querySelector(s.sel).getBoundingClientRect();
  let x, y; const cw = 360, ch = 190;
  if (s.place === 'below') { x = rc.left + rc.width / 2 - cw / 2; y = rc.bottom + 14; }
  else if (s.place === 'above') { x = rc.left + rc.width / 2 - cw / 2; y = rc.top - ch - 14; }
  else if (s.place === 'right') { x = rc.left + rc.width - cw - 16; y = rc.top + 16; }
  else if (s.place === 'left') { x = Math.max(12, rc.left + 24); y = rc.top + 24; if (s.sel === '#side') { x = rc.left - cw - 14; y = rc.top + 60; } }
  else { x = innerWidth / 2 - cw / 2; y = innerHeight / 2 - ch / 2; }
  x = Math.max(12, Math.min(innerWidth - cw - 12, x)); y = Math.max(12, Math.min(innerHeight - ch - 12, y));
  Object.assign(card.style, { left: x + 'px', top: y + 'px' });
}
