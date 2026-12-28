// Songs on disk, through the helper: open, new, autosave, versions, game songs.
import { api, ApiError } from './api.js';
import { S, loadProject, on, emit } from './store.js';
import { toast, confirmBox, promptBox } from './ui.js';

export const F = { name: null, prefs: {}, info: {}, saving: false, pending: false, timer: null, lastError: null };

export async function loadPrefs() { try { F.prefs = await api.get('/api/prefs'); } catch (e) { F.prefs = {}; } return F.prefs; }
let prefTimer;
export function setPref(k, v) {
  F.prefs[k] = v; clearTimeout(prefTimer);
  prefTimer = setTimeout(() => api.post('/api/prefs', { [k]: v }).catch(() => {}), 300);
}

function status(text, cls) { const s = document.getElementById('saveState'); if (s) { s.textContent = text; s.className = cls || 'dim'; } }
const clock = t => new Date(t * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

export function scheduleSave() {
  if (!F.name) return;
  status('Saving...', 'dim'); S.file.dirty = true;
  clearTimeout(F.timer); F.timer = setTimeout(() => saveNow(false), 1200);
}
export async function saveNow(snapshot) {
  if (!F.name) return false;
  clearTimeout(F.timer);
  if (F.saving) { F.pending = true; return false; }
  F.saving = true;
  try {
    const r = await api.post('/api/song/save', { name: F.name, project: S.project, snapshot: !!snapshot });
    S.file.dirty = false; S.file.savedAt = r.savedAt; F.lastError = null;
    status('Saved ' + clock(r.savedAt), 'dim');
    if (snapshot) toast('Saved. An earlier version is kept too.');
    return true;
  } catch (e) {
    F.lastError = e; status('Not saved', 'warn');
    toast(e.status === 423 ? e.message : 'Could not save: ' + e.message + ' Your song is still open here. Try Save again, or Save As with another name.', { bad: true });
    return false;
  } finally { F.saving = false; if (F.pending) { F.pending = false; scheduleSave(); } }
}
export async function flush() { if (S.file.dirty || F.timer) { clearTimeout(F.timer); await saveNow(false); } }

async function adopt(r, name) {
  F.name = name; S.file.name = name; S.file.dirty = false;
  loadProject(r.project || r, name);
  document.getElementById('songTitle').value = name;
  status(r.savedAt ? 'Saved ' + clock(r.savedAt) : 'Saved', 'dim');
  setPref('last', name);
  emit('opened', { name });
}
export async function newSong(project) {
  await flush();
  const r = await api.post('/api/song/new', { project, name: project.title || 'My song' });
  const old = F.name; await adopt({ project, savedAt: r.savedAt }, r.name);
  if (old && old !== r.name) api.post('/api/song/close', { name: old }).catch(() => {});
  return r.name;
}
export async function openSong(name) {
  if (name === F.name) return true;
  await flush();
  try {
    const r = await api.post('/api/song/open', { name });
    const old = F.name; await adopt(r, r.name);
    if (old) api.post('/api/song/close', { name: old }).catch(() => {});
    if (r.repaired) toast('This song file had a problem, so the last good version was opened instead.');
    return true;
  } catch (e) {
    toast(e.status === 423 ? e.message : 'Could not open "' + name + '": ' + e.message, { bad: true, ms: 9000 });
    return false;
  }
}
export async function saveAs(newName) {
  await flush();
  let name = newName, overwrite = false;
  for (;;) {
    try {
      const r = await api.post('/api/song/saveas', { name, project: S.project, overwrite, from: F.name });
      await adopt({ project: S.project, savedAt: r.savedAt }, r.name); toast(`Saved as "${r.name}".`); return r.name;
    } catch (e) {
      if (e.status === 409) {
        const rep = await confirmBox('A song with that name exists', `"${name}" is already in your songs. Replacing it keeps its old version in the version list. Replace it?`, 'Replace it', 'Choose another name');
        if (rep) { overwrite = true; continue; }
        const n = await promptBox('Save as', 'New name', e.data.suggestion || name + ' 2', 'Save'); if (!n) return null; name = n; continue;
      }
      toast('Could not save: ' + e.message, { bad: true }); return null;
    }
  }
}
export async function rename(newName) {
  if (!newName || newName === F.name) return;
  await flush();
  try { const r = await api.post('/api/song/rename', { name: F.name, newName }); F.name = r.name; S.file.name = r.name; document.getElementById('songTitle').value = r.name; setPref('last', r.name); }
  catch (e) { toast('Could not rename: ' + e.message, { bad: true }); document.getElementById('songTitle').value = F.name; }
}
export const listSongs = () => api.get('/api/songs');
export const listGameSongs = () => api.get('/api/gamesongs');
export const listVersions = name => api.get('/api/versions?name=' + encodeURIComponent(name));
export async function restoreVersion(id) {
  await flush();
  const r = await api.post('/api/song/restore', { name: F.name, id });
  loadProject(r.project, F.name); S.file.dirty = false; status('Restored', 'dim'); emit('opened', { name: F.name });
}
export async function boot(emptyProject) {
  F.info = await api.get('/api/info').catch(() => ({}));
  await loadPrefs();
  if (F.prefs.last) { if (await openSong(F.prefs.last)) return F.name; }
  return newSong(emptyProject());
}
on('change', d => { if (d && d.reason !== 'load') scheduleSave(); });
window.addEventListener('beforeunload', () => { if (F.name) navigator.sendBeacon?.('/api/song/close?name=' + encodeURIComponent(F.name) + '&t=' + encodeURIComponent(document.querySelector('meta[name="c64-token"]').content)); });
