// Composer 64: starts everything and connects the parts.
import { S, loadProject, edit, commit, emit, on, undo, redoIt, canUndo, canRedo, undoLabel, setKey } from './store.js';
import * as M from './model.js';
import { el, $, $$, toast, modalOpen, dialog, confirmBox, promptBox } from './ui.js';
import { Grid, VOICE, KEYS_W } from './grid.js';
import { Strip } from './strip.js';
import { Keyboard } from './keyboard.js';
import { initPanels, render as renderPanel, ensureInstrument, setBars } from './panels.js';
import * as live from './live.js';
import * as FI from './files.js';
import * as D from './dialogs.js';
import { startTour, stopTour } from './tour.js';
import { api } from './api.js';

// ---------- engine (the real one, or the stand-in while it is missing)
async function loadEngine() {
  const [c, e] = await Promise.all([import('../engine/compile.js'), import('../engine/engine.js')]);
  return { ...c, Engine: e.Engine };
}
const E0 = await loadEngine();
const engine = new E0.Engine();
let ctx = null, audioReady = null;
// New songs start with the TV system of the Mac's region: the USA, Canada, Mexico and Japan use NTSC, everywhere else PAL.
function macRegion() {
  let r = window.c64Region || '';
  if (!r) { try { r = (new Intl.Locale(navigator.language).region) || ''; } catch (e) {} }
  return ['US', 'CA', 'MX', 'JP'].includes(String(r).toUpperCase()) ? 'ntsc' : 'pal';
}
const newProject = () => { const p = E0.emptyProject(); p.region = macRegion(); p.author = S.project?.author || ''; return p; };
const bundle = { compile: E0.compile, importSong: E0.importSong, limits: E0.limits, presets: E0.presets, emptyProject: newProject, engine };
D.initDialogs(bundle);
async function ensureAudio() {
  if (audioReady) return audioReady;
  audioReady = (async () => {
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    await engine.init(ctx);
    engine.onPosition = row => { onPosition(row); if (S.playing && !engine.playing && !S.recording) stopPlay(); };
    engine.onError = msg => { hint('The sound engine could not play this song yet: ' + msg); };
    engine.onLevels = lv => { S.levels = lv; const m = $$('#meters i'); lv.forEach((v, i) => { if (m[i]) m[i].style.height = Math.max(3, Math.min(18, v * 22)) + 'px'; }); };
    engine.setVolume(+$('#vol').value);
    engine.setProject(S.project); engine.setChip(S.project.chip); engine.setRegion(S.project.region);
    for (let i = 0; i < 3; i++) { engine.setMute(i, S.mute[i]); engine.setSolo(i, S.solo[i]); }
    if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
  })();
  return audioReady;
}

// A button you clicked with the mouse gives up focus, so only keyboard use shows a focus ring (and Space never presses it again).
document.addEventListener('click', e => { const b = e.target.closest?.('button'); if (b && e.detail > 0) b.blur(); });

// ---------- hint line, toast
const dflt = 'Click in the grid to add a note. Press Space to hear your song.';
const hint2 = t => hint(t, true);
let hintTimer = null;
// A message stays for a few seconds, then the normal tip comes back (recording keeps its own message).
const hint = (t, sticky) => {
  $('#hint').textContent = t; clearTimeout(hintTimer);
  if (!sticky && t !== dflt) hintTimer = setTimeout(() => { $('#hint').textContent = S.recording ? 'Recording. Play on the keyboard below. Press Space or Record to stop.' : dflt; }, 6000);
};

// ---------- transport
const rb = () => M.rowsPerBar(S.project);
function loopRange() { return S.barSel ? [S.barSel.a * rb(), (S.barSel.b + 1) * rb()] : [0, M.totalRows(S.project)]; }
async function playFrom(row, loop) {
  await ensureAudio(); engine.setProject(S.project);
  engine.play({ fromRow: row, loop: loop || null });
  S.playing = true; syncTransport(); emit('play');
}
async function play() {
  const loop = S.loop ? loopRange() : null;
  let from = S.cursor; if (loop && (from < loop[0] || from >= loop[1])) from = loop[0];
  if (S.recording) return;
  await playFrom(from, loop);
}
function stopPlay() {
  engine.stop?.(); S.playing = false; S.playRow = 0; syncTransport(); emit('play'); setTimeRead(S.cursor);
  $$('#meters i').forEach(i => i.style.height = '4px');
}
function togglePlay() {
  if (S.recording) { live.stopRecord(); return; }
  if (S.playing) stopPlay(); else play();
}
function seek(row, fromStrip) {
  row = Math.max(0, Math.min(M.totalRows(S.project) - 1, Math.round(row)));
  S.cursor = row; emit('view');
  if (fromStrip) grid.scrollToRow(row, .1);
  if (S.playing && !S.recording) play(); else setTimeRead(row);
}
function setTimeRead(row) {
  const P = S.project, r = Math.max(0, row), bar = Math.floor(r / rb()) + 1, beat = Math.floor((r % rb()) / P.rows_per_beat) + 1;
  $('#timeRead').innerHTML = `<b>Bar ${bar}</b> <span>Beat ${beat}</span>`;
}
let lastPaint = 0, lastFollow = 0;
function onPosition(row) {
  S.playRow = row; setTimeRead(row);
  if (S.follow) {
    const [a, b] = grid.viewRows(); if (row < a || row > b - 3) grid.scrollToRow(row, .08);
    // keep the notes of the track you are on in view, but only move when one is out of sight, and at most twice a second
    const now = performance.now();
    if (S.playing && now - lastFollow > 500) {
      const [c, d] = grid.viewRows(), soon = S.project.tracks[S.track].notes.filter(n => n.row + n.len > row && n.row < Math.min(d, row + 2 * rb()));
      if (soon.length) { lastFollow = now; grid.fitPitches(Math.min(...soon.map(n => n.note)), Math.max(...soon.map(n => n.note))); }
    }
  }
  emit('play');
}
function syncTransport() {
  $('#playLabel').textContent = S.playing ? 'Stop' : 'Play';
  $('#playIcon').innerHTML = S.playing ? '<path d="M3 3h10v10H3z"/>' : '<path d="M3 1.5v13L14 8z"/>';
  $('#btnPlay').classList.toggle('on', S.playing);
  const r = $('#btnRec'); r.classList.toggle('on', S.recording); const lab = S.recording ? (S.countIn ? 'Count in' : 'Stop recording') : 'Record'; r.querySelector('span').textContent = S.recording ? (S.countIn ? 'Count in' : 'Stop rec') : 'Record';
  const d = $('#dockRec'); d.classList.toggle('on', S.recording); d.querySelector('span').textContent = lab;
}
on('rec', syncTransport);

// ---------- hooks for grid / panels / live
let previewTimer = null;
function instFor(note) {
  const P = S.project, t = P.tracks[S.track], id = (note && note.inst) || t.inst;
  return { id, inst: P.instruments[id] || Object.values(P.instruments)[0] };
}
async function previewNote(midi, onoff, note) {
  const tr = S.track, t = S.project.tracks[tr], { inst } = instFor(note), chord = (note && note.chord) || t.chord || null;
  if (!audioReady) { if (!onoff) return; await ensureAudio(); } else if (!ctx) await audioReady;
  if (!onoff) { engine.noteOff(tr); return; }
  engine.setProject(S.project);
  engine.noteOn(tr, midi, inst, chord);
}
async function previewDrum(kind) {
  await ensureAudio(); const P = S.project; ensureDrumInst(kind);
  engine.noteOn(P.drums.track || 0, kind === 'kick' ? 36 : kind === 'snare' ? 60 : 84, P.instruments[kind], null);
  setTimeout(() => engine.noteOff(P.drums.track || 0), 160);
}
function ensureDrumInst(kind) { if (!S.project.instruments[kind]) { const pr = E0.presets()[kind]; if (pr) S.project.instruments[kind] = M.clone(pr); } }
function previewSound() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(async () => {
    if (S.playing) return;
    const sel = [...S.sel][0], t = S.project.tracks[S.track];
    const midi = sel ? sel.note : (S.track === 0 ? 45 : S.track === 1 ? 57 : 69);
    await previewNote(midi, true, sel); setTimeout(() => engine.noteOff(S.track), 450);
  }, 120);
}
function touch() { engine.setProject(S.project); grid.invalidate(); strip.invalidate(); updateWarnings(); }
function setBarSel(a, b) {
  S.barSel = a == null ? null : { a, b }; emit('view'); updateBarUI();
}
// Bring the notes of a track into view (up or down) near the bars you are looking at.
function showTrackNotes(i, always) {
  const ns = S.project.tracks[i].notes;
  if (!ns.length) { if (always) grid.scrollToPitch([45, 57, 69][i]); return; }
  const [a, b] = grid.viewRows();
  let near = ns.filter(n => n.row + n.len > a && n.row < b);
  if (!near.length) { const mid = (a + b) / 2; near = [...ns].sort((x, y) => Math.abs(x.row - mid) - Math.abs(y.row - mid)).slice(0, 8); }
  const lo = Math.min(...near.map(n => n.note)), hi = Math.max(...near.map(n => n.note));
  if (always) grid.scrollToPitch((lo + hi) / 2); else grid.fitPitches(lo, hi);
}
function selectTrack(i) {
  live.releaseAll(); kb.cancel(); S.track = i; S.sel.clear(); emit('sel'); emit('track'); renderLabels();
  showTrackNotes(i, true);
}
function octaveBy(d) {
  const o = Math.max(1, Math.min(6, S.octave + d)); live.releaseAll(); kb.cancel();
  if (o === S.octave) { toast(d < 0 ? 'This is the lowest octave.' : 'This is the highest octave.'); return; }
  S.octave = o; $('#octRead').textContent = o; emit('kb'); hint(`Octave ${o}. The Mac letter keys now play from C${o}.`);
}
function drumHit(kind) { previewDrum(kind); live.recordDrum(kind); const b = $(`.pad[data-kind="${kind}"]`); b?.classList.add('hit'); setTimeout(() => b?.classList.remove('hit'), 110); }
const hooks = {
  toast: (m, undoable) => toast(m, undoable ? { action: { label: 'Undo', run: doUndo } } : {}),
  hint, preview: previewNote, previewDrum, previewSound, touch, seek, setBarSel,
  presets: () => E0.presets(), region: r => engine.setRegion?.(r), labels: () => renderLabels(),
  onScroll: () => strip.invalidate(), onZoom: () => strip.invalidate(),
  hover: s => {
    const P = S.project;
    if (s.zone === 'notes') hint2(s.note ? (s.edge ? 'Drag to make the note longer or shorter.' : 'Drag to move the note. Right-click to delete it. Drag its right edge to change its length.') : (S.tool === 'select' ? 'Drag to draw a box around notes and select them.' : S.sel.size ? 'Click to deselect. Then click again to add a note.' : 'Click to add a note. Drag right to make it longer.') + (s.pitch != null ? '   ' + M.noteName(s.pitch) : ''));
    else if (s.zone === 'drums') hint2(`Click to add or remove a ${['kick', 'snare', 'hi-hat'][s.kind]} hit. Drums borrow the voice of track ${(P.drums.track || 0) + 1} (${P.tracks[P.drums.track || 0].name}).`);
    else if (s.zone === 'keys') hint2('Click a key to hear that note.');
    else if (s.zone === 'ruler') hint2('Click to move the start marker. Drag to select bars (they become the loop).');
    else hint2(dflt);
  },
};
const grid = new Grid($('#grid'), hooks);
const kb = new Keyboard($('#kbCanvas'));
const strip = new Strip($('#stripWrap'), { ...hooks, viewRows: () => grid.viewRows(), hint });
$('#stripWrap').addEventListener('mouseleave', () => hint(dflt));
$('#grid').addEventListener('mouseleave', () => hint(dflt));
live.initLive({
  noteOn: (m, on_) => previewNote(m, on_), heldChanged: set => { grid.held = set; kb.held = set; grid.invalidate(); kb.invalidate(); },
  octaveBy, drumHit, sustainFromPedal: v => setSustain(v),
  ensureAudio, click: accent => clickSound(accent), hint, playFrom, stopPlay, undo: doUndo, touch, loopRange,
});
initPanels(hooks);

function clickSound(accent) {
  if (!ctx) return; const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime;
  o.frequency.value = accent ? 1500 : 1000; g.gain.setValueAtTime(.25, t); g.gain.exponentialRampToValueAtTime(.001, t + .06); o.connect(g); g.connect(ctx.destination); o.start(t); o.stop(t + .08);
}

// ---------- labels next to the song strip
function renderLabels() {
  const P = S.project, box = $('#stripLabels'); box.replaceChildren();
  const spacer = el('div', { style: 'height:20px' }); box.append(spacer);
  P.tracks.forEach((t, i) => {
    const row = el('div', { class: 'slabel' + (i === S.track ? ' cur' : ''), style: `height:24px`, 'data-track': i, title: `Track ${i + 1}, ${t.name}. Click to edit this track in the grid (key ${i + 1}).`, onclick: () => selectTrack(i) },
      el('span', { class: 'dot', style: `background:${VOICE[i]}` }), el('span', { class: 'nm', text: `${i + 1}  ${t.name}` }),
      el('button', { class: 'ms' + (S.mute[i] ? ' on' : ''), text: 'M', title: 'Mute: silence this track while you listen', 'aria-pressed': S.mute[i], onclick: e => { e.stopPropagation(); S.mute[i] = !S.mute[i]; engine.setMute(i, S.mute[i]); renderLabels(); } }),
      el('button', { class: 'ms s' + (S.solo[i] ? ' on' : ''), text: 'S', title: 'Solo: hear only this track', 'aria-pressed': S.solo[i], onclick: e => { e.stopPropagation(); S.solo[i] = !S.solo[i]; engine.setSolo(i, S.solo[i]); renderLabels(); } }));
    box.append(row);
  });
  renderDock();
  box.append(el('div', { class: 'slabel drums', style: 'height:14px;font-size:12px', title: 'The drums you place in the grid. They borrow a voice, see the Song tab.' }, `Drums (voice ${(P.drums.track || 0) + 1})`));
}

function renderDock() {
  const P = S.project;
  $$('#dockTracks .dtrack').forEach((b, i) => { b.replaceChildren(el('i', { style: `background:${VOICE[i]}` }), `${i + 1} ${P.tracks[i].name}`); b.classList.toggle('on', i === S.track); b.setAttribute('aria-pressed', i === S.track); b.onclick = () => selectTrack(i); });
  const t = P.tracks[S.track], inst = P.instruments[t.inst];
  $('#dockSoundName').textContent = inst ? (inst.name || t.inst) : '';
  kb.invalidate();
}
$('#dockSound').onclick = () => { S.panel = 'sound'; renderPanel(); $('#side').scrollIntoView?.(); };
$('#octDown').onclick = () => octaveBy(-1); $('#octUp').onclick = () => octaveBy(1);
function setSustain(v) { S.sustain = v; live.setSustain(v); const b = $('#btnSustain'); b.classList.toggle('on', v); b.setAttribute('aria-pressed', v); hint(v ? 'Hold notes is on: a note keeps sounding after you let go, until you play the next one.' : dflt); }
$('#btnSustain').onclick = () => setSustain(!S.sustain);
function setKeys(v) { S.showKeys = v; $('#dock').classList.toggle('hidden', !v); const b = $('#btnKbd'); b.classList.toggle('on', v); b.setAttribute('aria-pressed', v); if (!v) { live.releaseAll(); kb.cancel(); } FI.setPref('showKeys', v); requestAnimationFrame(() => { kb.layout(); grid.layout(); strip.layout(); }); }
$('#btnKbd').onclick = () => setKeys(!S.showKeys); $('#dockHide').onclick = () => setKeys(false);
function setDrumLane(v) { S.drumLane = v; const b = $('#btnDrumLane'); b.classList.toggle('on', v); b.setAttribute('aria-pressed', v); FI.setPref('drumLane', v); emit('drumlane'); }
$('#btnDrumLane').onclick = () => setDrumLane(!S.drumLane);
$$('.pad').forEach(b => b.addEventListener('pointerdown', e => { e.preventDefault(); drumHit(b.dataset.kind); }));
document.addEventListener('visibilitychange', () => { if (document.hidden) { live.releaseAll(); kb.cancel(); } });
window.addEventListener('blur', () => { kb.cancel(); });

// ---------- top bar wiring
$('#btnPlay').onclick = togglePlay;
$('#btnStart').onclick = () => { S.cursor = 0; grid.scrollToRow(0, 0); if (S.playing) play(); else { setTimeRead(0); emit('view'); } };
$('#btnRec').onclick = () => S.recording ? live.stopRecord() : live.startRecord();
$('#dockRec').onclick = () => $('#btnRec').click();
$('#btnLoop').onclick = () => { S.loop = !S.loop; $('#btnLoop').classList.toggle('on', S.loop); $('#btnLoop').setAttribute('aria-pressed', S.loop); emit('view'); if (S.playing) play(); hint(S.loop ? (S.barSel ? 'Looping the selected bars.' : 'Looping the whole song. Select bars in the strip to loop just those.') : 'Loop is off.'); };
$('#btnUndo').onclick = doUndo; $('#btnRedo').onclick = doRedo;
function doUndo() { const l = undo(); if (l) toast(`Undid: ${l}`); }
function doRedo() { const l = redoIt(); if (l) toast(`Redid: ${l}`); }
function syncUndo() {
  $('#btnUndo').disabled = !canUndo(); $('#btnRedo').disabled = !canRedo();
  $('#btnUndo').title = canUndo() ? `Undo: ${undoLabel()} (Cmd+Z)` : 'Nothing to undo';
}
const tempo = $('#tempo');
const setTempo = v => { v = Math.max(40, Math.min(300, Math.round(v) || 120)); tempo.value = v; if (v !== S.project.bpm) { edit('Change tempo', p => { p.bpm = v; }); engine.setProject(S.project); } };
tempo.addEventListener('change', () => setTempo(+tempo.value));
$('#tempoDown').onclick = () => setTempo(S.project.bpm - 1); $('#tempoUp').onclick = () => setTempo(S.project.bpm + 1);
const title = $('#songTitle');
title.addEventListener('change', async () => { const v = title.value.trim(); if (!v) { title.value = FI.F.name; return; } await FI.rename(v); edit('Rename song', p => { p.title = v; }); });
title.addEventListener('keydown', e => { if (e.key === 'Enter') title.blur(); });
$('#btnSongs').onclick = () => D.songsDialog();
$('#btnExport').onclick = () => D.exportDialog();
$('#btnC64').onclick = () => D.sendToC64Quick();
$('#btnHelp').onclick = () => D.helpDialog(() => startTour(tourHooks));
const tourHooks = { selectTrack, scrollTo: p => grid.scrollToPitch(p), showDrums: () => { if (!S.drumLane) setDrumLane(true); }, showSounds: () => { S.panel = 'sound'; renderPanel(); $('#sidePanel').scrollTop = 0; } };
$$('.snap').forEach(b => b.onclick = () => { S.snap = +b.dataset.snap; $$('.snap').forEach(x => x.classList.toggle('on', x === b)); FI.setPref('snap', S.snap); emit('view'); hint(`Notes now snap to ${b.textContent}.`); });
const setTool = t => { S.tool = t; $('#toolPencil').classList.toggle('on', t === 'pencil'); $('#toolSelect').classList.toggle('on', t === 'select'); $('#toolPencil').setAttribute('aria-pressed', t === 'pencil'); $('#toolSelect').setAttribute('aria-pressed', t === 'select'); emit('view'); };
$('#toolPencil').onclick = () => setTool('pencil'); $('#toolSelect').onclick = () => setTool('select');
$('#zoomIn').onclick = () => { grid.setZoom(S.zoom * 1.25); FI.setPref('zoom', S.zoom); };
$('#zoomOut').onclick = () => { grid.setZoom(S.zoom / 1.25); FI.setPref('zoom', S.zoom); };
$('#btnFollow').onclick = () => { S.follow = !S.follow; $('#btnFollow').classList.toggle('on', S.follow); $('#btnFollow').setAttribute('aria-pressed', S.follow); };
const keyRoot = $('#keyRoot'); M.NOTE_NAMES.forEach((n, i) => keyRoot.append(el('option', { value: i, text: n })));
const keyScale = $('#keyScale');
const onKey = () => { setKey({ root: +keyRoot.value, scale: keyScale.value }); hint(keyScale.value === 'off' ? 'Key lock is off.' : 'Notes you add or move now stay in key. The lit rows are the allowed notes.'); };
keyRoot.onchange = onKey; keyScale.onchange = onKey;
function setPiano(v) { S.keyboardPiano = v; const b = $('#btnKeys'); b.classList.toggle('on', v); b.setAttribute('aria-pressed', v); if (!v) live.releaseAll(); emit('kb'); hint(v ? 'Mac keys are on: A W S E D F T G Y H U J K play notes, V B N play drums, Z and X change octave. Esc turns it off.' : dflt); }
$('#btnKeys').onclick = () => setPiano(!S.keyboardPiano);
$('#vol').addEventListener('input', e => engine.setVolume?.(+e.target.value));
const setChip = c => { edit('Change chip', p => { p.chip = c; }); engine.setChip?.(c); syncChip(); hint(c === '6581' ? '6581: the original C64 chip. Warmer, grittier filter.' : '8580: the later chip. Cleaner filter.'); };
function syncChip() { for (const c of ['6581', '8580']) { const b = $('#chip' + c); b.classList.toggle('on', S.project.chip === c); b.setAttribute('aria-pressed', S.project.chip === c); } }
$('#chip6581').onclick = () => setChip('6581'); $('#chip8580').onclick = () => setChip('8580');

// ---------- song strip buttons
function updateBarUI() {
  const P = S.project, bs = S.barSel, has = !!bs;
  $('#barCount').textContent = `${P.bars} bar${P.bars === 1 ? '' : 's'}`;
  $('#barSelText').textContent = has ? (bs.a === bs.b ? `Bar ${bs.a + 1} selected` : `Bars ${bs.a + 1} to ${bs.b + 1} selected`) : 'Click a bar to select it, or drag across several.';
  for (const id of ['barCopy', 'barRepeat', 'barInsert', 'barDelete']) $('#' + id).disabled = !has;
  $('#barPaste').disabled = !S.barClip;
  $('#barAdd').disabled = P.bars >= M.MAX_BARS;
}
const need = (n) => { toast(`A song can have at most ${M.MAX_BARS} bars. ${n}`, { bad: true }); };
$('#barAdd').onclick = () => { if (S.project.bars >= M.MAX_BARS) return need(''); setBars(S.project.bars + 1); grid.scrollToRow((S.project.bars - 1) * rb(), .1); };
$('#barCopy').onclick = copyBars; $('#barPaste').onclick = pasteBars;
function copyBars() { if (!S.barSel) return; S.barClip = M.sliceBars(S.project, S.barSel.a, S.barSel.b); updateBarUI(); toast(`Copied ${S.barClip.bars} bar${S.barClip.bars > 1 ? 's' : ''}. Click a bar and press Paste.`); }
function pasteBars() {
  if (!S.barClip) return;
  const at = S.barSel ? S.barSel.a : Math.floor(S.cursor / rb()), n = S.barClip.bars;
  edit('Paste bars', p => M.pasteBars(p, S.barClip, at));
  setBarSel(at, Math.min(S.project.bars - 1, at + n - 1)); toast(`Pasted ${n} bar${n > 1 ? 's' : ''} at bar ${at + 1}.`, { action: { label: 'Undo', run: doUndo } });
}
$('#barRepeat').onclick = () => {
  const { a, b } = S.barSel, n = b - a + 1; if (S.project.bars + n > M.MAX_BARS) return need('There is no room to repeat these bars.');
  const data = M.sliceBars(S.project, a, b);
  edit('Repeat bars', p => M.insertBars(p, b + 1, n, data));
  setBarSel(b + 1, b + n); grid.scrollToRow((b + 1) * rb(), .1); toast(n > 1 ? `Repeated ${n} bars. They now play twice in a row.` : 'Repeated 1 bar. It now plays twice in a row.', { action: { label: 'Undo', run: doUndo } });
};
$('#barInsert').onclick = () => {
  const { a, b } = S.barSel, n = b - a + 1; if (S.project.bars + n > M.MAX_BARS) return need('There is no room to insert bars.');
  edit('Insert bars', p => M.insertBars(p, a, n)); setBarSel(a, a + n - 1); toast(`Inserted ${n} empty bar${n > 1 ? 's' : ''} before bar ${a + 1}.`, { action: { label: 'Undo', run: doUndo } });
};
$('#barDelete').onclick = () => {
  const { a, b } = S.barSel, n = b - a + 1; if (n >= S.project.bars) return toast('A song needs at least one bar. Select fewer bars.', { bad: true });
  edit('Delete bars', p => M.deleteBars(p, a, b)); setBarSel(null); toast(`Deleted ${n} bar${n > 1 ? 's' : ''}.`, { action: { label: 'Undo', run: doUndo } });
};

// ---------- note editing actions
const sel = () => [...S.sel];
function deleteSel() {
  if (!S.sel.size) return; const set = new Set(S.sel), n = set.size;
  edit(n > 1 ? 'Delete notes' : 'Delete note', p => { p.tracks[S.track].notes = p.tracks[S.track].notes.filter(x => !set.has(x)); }); S.sel.clear(); emit('sel');
  toast(n > 1 ? `Deleted ${n} notes.` : 'Note deleted.', { action: { label: 'Undo', run: doUndo } });
}
function moveSel(dRow, dPitch) {
  if (!S.sel.size) return; const ns = sel(), P = S.project;
  dRow = Math.max(dRow, -Math.min(...ns.map(n => n.row))); dRow = Math.min(dRow, M.totalRows(P) - Math.max(...ns.map(n => n.row + n.len)));
  if (dPitch) { let a = ns[0].note, target = a + dPitch; target = grid.snapPitch(target); if (target === a && S.key.scale !== 'off') { target = grid.snapPitch(a + dPitch * 2); } dPitch = target - a; }
  dPitch = Math.max(dPitch, M.MIN_NOTE - Math.min(...ns.map(n => n.note))); dPitch = Math.min(dPitch, M.MAX_NOTE - Math.max(...ns.map(n => n.note)));
  if (!dRow && !dPitch) return;
  edit('Move notes', p => { for (const n of ns) { n.row += dRow; n.note += dPitch; } for (const n of ns) M.placeNote(p, S.track, n, new Set(ns)); });
  if (dPitch) previewNote(ns[0].note, true, ns[0]).then(() => setTimeout(() => engine.noteOff(S.track), 300));
}
function copyNotes(cut) {
  if (!S.sel.size) return false;
  const ns = sel(), r0 = Math.min(...ns.map(n => n.row));
  S.clip = { notes: ns.map(n => ({ ...M.clone(n), row: n.row - r0 })) };
  if (cut) deleteSel(); else toast(`Copied ${ns.length} note${ns.length > 1 ? 's' : ''}. Click where they should go and press Cmd+V.`);
  return true;
}
function pasteNotes() {
  if (!S.clip) return false;
  const P = S.project, at = S.cursor, total = M.totalRows(P), added = [];
  edit('Paste notes', p => {
    for (const c of S.clip.notes) { const n = M.clone(c); n.row += at; if (n.row >= total) continue; n.len = Math.min(n.len, total - n.row); added.push(n); }
    for (const n of added) M.placeNote(p, S.track, n, new Set(added));
  });
  S.sel = new Set(added); emit('sel'); toast(`Pasted ${added.length} note${added.length > 1 ? 's' : ''} at the marker.`, { action: { label: 'Undo', run: doUndo } });
  return true;
}
function selectAll() { S.sel = new Set(S.project.tracks[S.track].notes); emit('sel'); hint(`${S.sel.size} notes selected.`); }
function duplicateSel() { if (!copyNotes(false)) return; const w = Math.max(...sel().map(n => n.row + n.len)); S.cursor = w; pasteNotes(); }
Object.assign(window, { __noop: 0 });

// ---------- keyboard
const isText = t => t && (t.tagName === 'TEXTAREA' || t.isContentEditable || (t.tagName === 'INPUT' && !['range', 'checkbox', 'radio', 'button'].includes(t.type)) || t.tagName === 'SELECT');
document.addEventListener('keydown', e => {
  if (modalOpen()) { live.releaseAll(); return; }
  const text = isText(e.target), mod = e.metaKey || e.ctrlKey;
  if (e.code === 'Space' && !text && !mod) { e.preventDefault(); if (!e.repeat) togglePlay(); return; }
  if (text) { if (e.key === 'Escape') e.target.blur(); return; }
  if (mod) {
    const k = e.key.toLowerCase();
    if (k === 'z') { e.preventDefault(); e.shiftKey ? doRedo() : doUndo(); }
    else if (k === 'y') { e.preventDefault(); doRedo(); }
    else if (k === 's') { e.preventDefault(); FI.saveNow(true); }
    else if (k === 'a') { e.preventDefault(); selectAll(); }
    else if (k === 'c') { e.preventDefault(); if (!S.sel.size && S.barSel) copyBars(); else copyNotes(false); }
    else if (k === 'x') { e.preventDefault(); copyNotes(true); }
    else if (k === 'v') { e.preventDefault(); if (S.clip) pasteNotes(); else pasteBars(); }
    else if (k === 'd') { e.preventDefault(); duplicateSel(); }
    else if (k === 'n') { e.preventDefault(); menu('new'); }
    else if (k === 'o') { e.preventDefault(); menu('open'); }
    else if (k === 'e') { e.preventDefault(); menu('export'); }
    else if (k === '=' || k === '+') { e.preventDefault(); $('#zoomIn').click(); }
    else if (k === '-') { e.preventDefault(); $('#zoomOut').click(); }
    return;
  }
  if (S.keyboardPiano) {
    if (e.key === 'Escape') { setPiano(false); return; }
    if (live.keyDown(e)) { e.preventDefault(); return; }
  }
  switch (e.key) {
    case 'Delete': case 'Backspace': e.preventDefault(); if (S.sel.size) deleteSel(); else if (S.barSel) $('#barDelete').click(); break;
    case 'Escape': if (S.recording) live.stopRecord(); else if (S.sel.size) { S.sel.clear(); emit('sel'); } else if (S.barSel) setBarSel(null); break;
    case 'ArrowLeft': if (S.sel.size) { e.preventDefault(); moveSel(e.shiftKey ? -rb() : -S.snap, 0); } break;
    case 'ArrowRight': if (S.sel.size) { e.preventDefault(); moveSel(e.shiftKey ? rb() : S.snap, 0); } break;
    case 'ArrowUp': if (S.sel.size) { e.preventDefault(); moveSel(0, e.shiftKey ? 12 : 1); } break;
    case 'ArrowDown': if (S.sel.size) { e.preventDefault(); moveSel(0, e.shiftKey ? -12 : -1); } break;
    case 'Home': e.preventDefault(); $('#btnStart').click(); break;
    case '1': case '2': case '3': selectTrack(+e.key - 1); break;
    case 'l': case 'L': $('#btnLoop').click(); break;
    case 'p': case 'P': setTool('pencil'); break;
    case 's': case 'S': setTool('select'); break;
    case 'r': case 'R': $('#btnRec').click(); break;
    case '?': D.helpDialog(() => startTour(tourHooks)); break;
  }
});
document.addEventListener('keyup', e => { if (S.keyboardPiano) live.keyUp(e); });
window.addEventListener('blur', () => live.releaseAll());
// copy/paste events that come from the Mac menu or the browser
document.addEventListener('paste', e => { if (!isText(e.target) && !modalOpen()) { e.preventDefault(); S.clip ? pasteNotes() : pasteBars(); } });

// ---------- MIDI keyboards
// The first click, key press or MIDI note starts the sound (browsers and macOS keep audio asleep until the person does something).
window.__kicks = { pointer: 0, key: 0, midi: 0 };
function kickAudio(why) { window.__kicks[why]++; ensureAudio().then(() => { if (ctx && ctx.state !== 'running') ctx.resume().catch(() => {}); }).catch(e => console.error('The sound could not start: ' + (e && e.message))); }
document.addEventListener('pointerdown', () => kickAudio('pointer'), true);
document.addEventListener('keydown', () => kickAudio('key'), true);
window.c64MidiIn = (st, d1, d2) => { if ((st & 0xF0) === 0x90 && d2 > 0) kickAudio('midi'); live.midiMessage(st, d1, d2); };
window.c64MidiDevices = names => { live.L.midiNames = names || []; $('#midiRead').textContent = names && names.length ? 'MIDI: ' + names.join(', ') : ''; };
if (navigator.requestMIDIAccess) navigator.requestMIDIAccess().then(acc => {
  const upd = () => { const ins = [...acc.inputs.values()]; ins.forEach(i => { i.onmidimessage = m => live.midiMessage(m.data[0], m.data[1] || 0, m.data[2] || 0); }); window.c64MidiDevices(ins.map(i => i.name)); };
  acc.onstatechange = upd; upd();
}).catch(() => {});

// ---------- menu commands (from the Mac menu bar)
async function menu(cmd) {
  const a = document.activeElement;
  switch (cmd) {
    case 'new': await FI.newSong(newProject()); toast('New song. Click in the grid to add notes.'); break;
    case 'open': D.songsDialog(); break;
    case 'save': FI.saveNow(true); break;
    case 'saveas': { const n = await promptBox('Save As', 'Name', FI.F.name, 'Save'); if (n) FI.saveAs(n); break; }
    case 'export': D.exportDialog(); break;
    case 'play': togglePlay(); break;
    case 'undo': if (isText(a) && a.tagName !== 'SELECT') document.execCommand('undo'); else doUndo(); break;
    case 'redo': if (isText(a) && a.tagName !== 'SELECT') document.execCommand('redo'); else doRedo(); break;
    case 'cut': if (isText(a)) document.execCommand('cut'); else copyNotes(true); break;
    case 'copy': if (isText(a)) document.execCommand('copy'); else if (!S.sel.size && S.barSel) copyBars(); else copyNotes(false); break;
    case 'paste': if (isText(a)) document.execCommand('paste'); else S.clip ? pasteNotes() : pasteBars(); break;
    case 'selectall': if (isText(a)) a.select?.(); else selectAll(); break;
    case 'help': D.helpDialog(() => startTour(tourHooks)); break;
    case 'midi': D.importMidi(); break;
  }
}
// In a browser window (Windows, Linux) this open line tells the helper the window is still there; it stops when the window closes.
if (document.querySelector('meta[name="c64-watch"]')?.content === '1') {
  new EventSource('/api/alive?t=' + encodeURIComponent(document.querySelector('meta[name="c64-token"]').content));
  window.addEventListener('beforeunload', e => { if (S.file.dirty || FI.F.saving) { FI.saveNow(false); e.preventDefault(); } });
}
window.c64 = { menu, hasUnsaved: () => !!(S.file.dirty || FI.F.saving), flush: () => FI.flush(), ready: false };

// ---------- warnings
let warnTimer = null, warns = [];
function updateWarnings() {
  clearTimeout(warnTimer);
  warnTimer = setTimeout(() => {
    try { warns = E0.limits(S.project) || []; } catch (e) { warns = []; }
    const b = $('#btnWarn'); b.hidden = !warns.length;
    b.textContent = warns.length ? `${warns.length} thing${warns.length > 1 ? 's' : ''} to check` : '';
  }, 300);
}
$('#btnWarn').onclick = () => D.warningsDialog(warns, w => { if (w.track != null) selectTrack(w.track); if (w.row != null) { S.cursor = w.row; grid.scrollToRow(w.row, .2); emit('view'); } });

// ---------- state changes
on('change', d => {
  const P = S.project;
  if (d && d.label && /^(Add note|Move|Change length|Delete)/.test(d.label)) S.gridEdited = true;
  for (const t of P.tracks) if (t.inst) ensureInstrument(P, t.inst);
  for (const t of P.tracks) for (const n of t.notes) if (n.inst && !P.instruments[n.inst]) ensureInstrument(P, n.inst);
  for (const h of P.drums.hits) ensureDrumInst(h.kind);
  engine.setProject(P);
  tempo.value = Math.round(P.bpm * 100) / 100; syncUndo(); syncChip(); updateBarUI(); updateWarnings(); renderLabels();
  if (d && d.reason === 'edit') { S.sel = new Set([...S.sel].filter(n => P.tracks[S.track].notes.includes(n))); }
  if (d && d.reason === 'undo') { grid.invalidate(); }
  if (S.playing === false) setTimeRead(S.cursor);
  if (title.value !== (FI.F.name || '') && document.activeElement !== title) title.value = FI.F.name || '';
});
on('load', () => {
  const P = S.project; engine.setChip?.(P.chip); engine.setRegion?.(P.region); keyRoot.value = S.key.root; keyScale.value = S.key.scale;
  S.track = Math.min(S.track, 2); stopPlayIfNeeded();
  P.tracks.forEach((t, i) => { if (!t.inst || !P.instruments[t.inst]) { const pref = ['bass', 'chord', 'lead'][i]; t.inst = P.instruments[pref] ? pref : (E0.presets()[pref] ? pref : Object.keys(P.instruments)[0]); } });
  const settle = () => { grid.layout(); grid.scrollToRow(0, 0); showTrackNotes(S.track, true); strip.layout(); };
  settle(); setTimeout(settle, 120);
});
function stopPlayIfNeeded() { if (S.playing) stopPlay(); }
on('opened', () => { document.title = FI.F.name + ' - Composer 64'; });

// ---------- logo (pixel lettering, only here)
(function logo() {
  const F = { C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'], O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
    M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'], P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
    S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'], E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
    R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'], 6: ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
    4: ['00010', '00110', '01010', '10010', '11111', '00010', '00010'], ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'] };
  const cv = $('#logo'), s = 2, dpr = 2; cv.width = 140 * dpr; cv.height = 34 * dpr; const c = cv.getContext('2d'); c.scale(dpr, dpr);
  let x = 2; const str = 'COMPOSER 64';
  for (let i = 0; i < str.length; i++) { const g = F[str[i]]; c.fillStyle = i >= 9 ? VOICE[1] : VOICE[0]; g.forEach((row, y) => [...row].forEach((v, xx) => { if (v === '1') c.fillRect(x + xx * s, 10 + y * s, s - .4, s - .4); })); x += 5 * s + 2; }
})();

// ---------- start
(async function boot() {
  const prefs = await FI.loadPrefs();
  if (prefs.snap) { S.snap = prefs.snap; $$('.snap').forEach(x => x.classList.toggle('on', +x.dataset.snap === S.snap)); }
  if (prefs.zoom) S.zoom = prefs.zoom;
  S.drumLane = prefs.drumLane ?? innerHeight >= 900; setDrumLane(S.drumLane); setKeys(prefs.showKeys !== false);
  try {
    await FI.boot(newProject);
  } catch (e) {
    dialog({ title: 'Composer 64 could not start', body: el('p', { text: e.message + ' Quit Composer 64 and open it again. If it keeps happening, make sure no other copy is open.' }), buttons: [{ label: 'OK', primary: true }] });
    loadProject(newProject(), 'untitled');
  }
  renderLabels(); updateBarUI(); syncTransport(); syncUndo(); hint(dflt);
  window.c64.ready = true;
  window.__c64 = { canUndo, undoLabel, S, grid, strip, kb, engine, FI, E: E0, M, live, toastTest: m => toast(m), hint, edit, getCtx: () => ctx };
  if (!prefs.tourDone) setTimeout(() => startTour(tourHooks), 500);
})();
