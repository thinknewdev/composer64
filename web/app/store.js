// The one place that holds the open song, selection, undo history and what the window is doing.
import { clone, normalize } from './model.js';

export const bus = new EventTarget();
export const emit = (name, detail) => bus.dispatchEvent(new CustomEvent(name, { detail }));
export const on = (name, fn) => bus.addEventListener(name, e => fn(e.detail));

export const S = {
  project: null,
  file: { name: null, savedAt: null, dirty: false, status: 'new', locked: false },
  track: 0,                  // track being edited
  sel: new Set(),            // selected note objects in the edited track
  barSel: null,              // {a, b} selected bars
  cursor: 0,                 // edit cursor row (play starts here, paste goes here)
  playRow: 0, playing: false, recording: false, countIn: false,
  loop: false, follow: true,
  tool: 'pencil',            // pencil | select
  snap: 2,                   // grid size in rows (1 = 1/16, 2 = 1/8, 4 = 1/4)
  key: { root: 0, scale: 'off' },
  levels: [0, 0, 0],
  mute: [false, false, false], solo: [false, false, false],
  keyboardPiano: false, octave: 4, drumLane: true, showKeys: true, sustain: false,
  zoom: 22,                  // pixels per row
  panel: 'sound',
  clip: null, barClip: null,
  lastBeat: '',
};

let snaps = [], redo = [], cur = '';
export function loadProject(p, name) {
  S.project = normalize(p);
  S.sel.clear(); S.barSel = null; S.cursor = 0; S.playRow = 0;
  snaps = []; redo = []; cur = JSON.stringify(S.project);
  if (S.project.key) S.key = { ...S.project.key };
  emit('load'); emit('change', { reason: 'load' });
}
// Run fn(project) as one undoable edit.
export function edit(label, fn) {
  fn(S.project);
  return commit(label);
}
export function commit(label) {
  const now = JSON.stringify(S.project);
  if (now === cur) return false;
  snaps.push({ s: cur, label }); if (snaps.length > 300) snaps.shift();
  redo = []; cur = now; S.file.dirty = true;
  emit('change', { reason: 'edit', label });
  return true;
}
export const canUndo = () => snaps.length > 0;
export const canRedo = () => redo.length > 0;
export const undoLabel = () => snaps.length ? snaps[snaps.length - 1].label : '';
function restore(s) {
  S.project = JSON.parse(s); cur = s; S.file.dirty = true; S.sel.clear();
  emit('change', { reason: 'undo' });
}
export function undo() {
  if (!snaps.length) return null;
  const t = snaps.pop(); redo.push({ s: cur, label: t.label }); restore(t.s); return t.label;
}
export function redoIt() {
  if (!redo.length) return null;
  const t = redo.pop(); snaps.push({ s: cur, label: t.label }); restore(t.s); return t.label;
}
export function setKey(k) {
  S.key = k; S.project.key = { ...k }; cur = JSON.stringify(S.project); S.file.dirty = true;
  emit('key'); emit('change', { reason: 'meta' });
}
