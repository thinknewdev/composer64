// Dialogs: songs, export, play on my C64, warnings, help.
import { S, loadProject } from './store.js';
import { api, ApiError } from './api.js';
import { el, dialog, toast, confirmBox, promptBox, md, $ } from './ui.js';
import * as FI from './files.js';
import * as M from './model.js';

let E = null;   // engine bundle {compile, importSong, limits, presets, emptyProject, engine}
export function initDialogs(bundle) { E = bundle; }
const when = t => { const d = new Date(t * 1000), now = new Date(); return (d.toDateString() === now.toDateString() ? 'Today' : d.toLocaleDateString([], { month: 'short', day: 'numeric' })) + ', ' + d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); };
const bytes = n => n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : n >= 1024 ? Math.round(n / 1024) + ' KB' : n + ' bytes';
const SEP = () => String(FI.F.info.exportsDir || '').includes('\\') ? '\\' : '/';
const tilde = p => String(p).replace(/^\/Users\/[^/]+(?=\/|$)/, '~');

// ---------------- Songs
export function songsDialog(startTab = 'mine') {
  let tab = startTab, sel = null, d;
  const list = el('div', { class: 'list', id: 'songList' });
  const tabs = el('div', { class: 'dtabs' });
  const info = el('p', { class: 'dim' });
  const openSel = async () => {
    if (!sel) return;
    if (tab === 'mine') { d.close(); await FI.openSong(sel.name); }
    else if (tab === 'game') {
      d.close();
      try {
        const r = await api.post('/api/gamesong', { key: sel.key });
        if (r.project) { const name = await FI.newSong(r.project); toast(`Opened a copy named "${name}". The example itself is not changed.`); return; }
        const proj = E.importSong(r.song); proj.title = sel.game.replace(/ \(.*\)$/, '') + ' - ' + sel.title; delete proj.key;
        const name = await FI.newSong(proj);
        toast(`Opened a copy named "${name}". The game's own song file is not changed.`);
      } catch (e) { toast('Could not open that song: ' + e.message, { bad: true }); }
    } else if (tab === 'versions') {
      if (await confirmBox('Go back to an earlier version?', `Your song goes back to how it was on ${when(sel.time)}. The way it is now is kept in the version list, so nothing is lost.`, 'Go back', 'Cancel')) { d.close(); await FI.restoreVersion(sel.id); toast('Restored the earlier version.'); }
    }
  };
  let asked = 0;
  const fill = async () => {
    const mine = ++asked, t = tab; let note = '';      // a slow answer for a tab you have already left is dropped
    list.replaceChildren(el('div', { class: 'item dim', text: 'Loading...' })); sel = null;
    tabs.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.t === tab));
    let items = [];
    try {
      if (t === 'mine') { items = (await FI.listSongs()).map(s => ({ ...s, label: s.name, sub: `${s.bars || '?'} bars, ${s.modified ? when(s.modified) : ''}${s.locked ? ', open in another window' : ''}` })); note = 'Your songs are saved in ' + (tilde(FI.F.info.songsDir || '') || 'the Composer 64 folder') + '. They save themselves as you work.'; }
      else if (t === 'game') { items = (await FI.listGameSongs()).map(s => ({ ...s, label: s.title, sub: s.game })); note = items.some(i => i.example) ? 'Example songs to play, take apart and change. Opening one makes your own copy.' : `These are the ${items.length} songs from our games. Opening one makes your own copy, so the original is never changed.`; }
      else { items = (await FI.listVersions(FI.F.name)).map(v => ({ ...v, label: when(v.time), sub: `${bytes(v.size)}${v.bars ? ', ' + v.bars + ' bars' : ''}` })); note = 'Earlier versions of "' + FI.F.name + '". Each time you save, open or leave a song for a while, a version is kept. The newest 10 stay.'; }
    } catch (e) { if (mine === asked) list.replaceChildren(el('div', { class: 'item', text: 'Could not load the list: ' + e.message })); return; }
    if (mine !== asked) return;
    info.textContent = note;
    list.replaceChildren();
    if (!items.length) list.append(el('div', { class: 'item dim', text: tab === 'versions' ? 'No earlier versions yet. They appear as you work.' : 'Nothing here yet.' }));
    let lastGame = null;
    for (const it of items) {
      if (tab === 'game' && it.game !== lastGame) { lastGame = it.game; list.append(el('div', { class: 'item dim', style: 'cursor:default;font-weight:600;background:#1a1a28', text: it.game })); }
      const row = el('div', { class: 'item', tabindex: 0, 'data-name': it.key || it.name || it.id, role: 'option' }, el('span', { class: 'nm', text: it.label }), tab === 'game' ? null : el('small', { text: it.sub }));
      row.addEventListener('click', () => { list.querySelectorAll('.item.on').forEach(x => x.classList.remove('on')); row.classList.add('on'); sel = it; $('#songOpen')?.removeAttribute('disabled'); });
      row.addEventListener('dblclick', () => { sel = it; openSel(); });
      row.addEventListener('keydown', e => { if (e.key === 'Enter') { sel = it; openSel(); } });
      list.append(row);
    }
  };
  for (const [t, n] of [['mine', 'My songs'], ['game', FI.F.info.examples ? 'Example songs' : 'Our game songs'], ['versions', 'Earlier versions']]) tabs.append(el('button', { class: 'btn toggle', 'data-t': t, text: n, onclick: () => { tab = t; $('#songOpen').textContent = t === 'mine' ? 'Open' : t === 'game' ? 'Open a copy' : 'Go back to this version'; fill(); } }));
  d = dialog({ title: 'Songs', wide: true, body: [tabs, list, info], buttons: [
    { label: 'New song', title: 'Start an empty song', run: async () => { try { await FI.newSong(E.emptyProject()); toast('New song. Click in the grid to add notes.'); } catch (e) { toast(e.message, { bad: true }); } } },
    { label: 'Import MIDI file...', title: 'Turn a MIDI file into a song for the three C64 voices', run: () => { importMidi(); } },
    { label: 'Save a copy as...', title: 'Save the song under another name', run: async () => { const n = await promptBox('Save a copy as', 'New name', FI.F.name + ' copy', 'Save'); if (n) await FI.saveAs(n); } },
    { label: 'Open', id: 'songOpen', primary: true, run: async () => { await openSel(); return false; } },
  ] });
  $('#songOpen').setAttribute('disabled', '');
  fill(); return d;
}
export function importMidi() {
  const inp = el('input', { type: 'file', accept: '.mid,.midi', style: 'display:none' });
  document.body.append(inp);
  inp.addEventListener('change', async () => {
    const f = inp.files[0]; inp.remove(); if (!f) return;
    try {
      const buf = await f.arrayBuffer();
      const r = await api.raw('/api/midi?name=' + encodeURIComponent(f.name), buf);
      const proj = E.importSong(r.song); proj.title = f.name.replace(/\.midi?$/i, '');
      const name = await FI.newSong(proj);
      toast(`Imported "${f.name}" as "${name}". It was fitted onto the three voices: bass, chords and melody. Check it and fix what you like.`, { ms: 8000 });
    } catch (e) { toast('That MIDI file could not be imported: ' + e.message + ' Try another MIDI file (format 0 or 1).', { bad: true, ms: 9000 }); }
  });
  inp.click();
}

// ---------------- Warnings
export function warningsDialog(items, goto) {
  const body = el('div', {});
  if (!items.length) body.append(el('p', { text: 'No problems found. This song should sound on the C64 the way it does here.' }));
  else body.append(el('p', { text: 'These are things the C64 cannot do exactly, or that may sound different. Click one to go there.' }), el('div', { class: 'list' }, items.map(w => el('div', { class: 'item', onclick: () => { goto(w); d.close(); } }, el('span', { class: 'nm', text: (w.level === 'error' ? 'Problem: ' : 'Note: ') + w.message }), w.track != null ? el('small', { text: `Track ${w.track + 1}${w.row != null ? ', bar ' + (Math.floor(w.row / M.rowsPerBar(S.project)) + 1) : ''}` }) : null))));
  const d = dialog({ title: 'Things to check', body, buttons: [{ label: 'Close', primary: true }] });
}

// ---------------- Export
export async function exportDialog() {
  const canMp3 = await api.get('/api/info').then(i => i.mp3 !== false, () => true);       // asked each time: ffmpeg may have been installed since
  const P = S.project;
  const errs = E.limits(P).filter(w => w.level === 'error');
  const name = el('input', { type: 'text', value: FI.F.name || P.title, id: 'exName', spellcheck: 'false', 'aria-label': 'File name' });
  const kinds = [['sid', '.sid', 'Plays in SID players and on a C64 with a SID player, and in tools like VICE', true], ['prg', '.prg', 'A C64 program: it shows the song title and plays it. Type LOAD and RUN.', true],
    ['asm', '.asm', 'Source code of the music data, to put into your own C64 game', false], ['bin', '.bin', 'The raw music player and data, for a game', false],
    ['mp3', '.mp3', canMp3 ? 'Normal audio, as the C64 would sound' : 'Needs the free program ffmpeg, which is not on this computer. Use .wav instead.', canMp3], ['wav', '.wav', 'Normal audio, full quality', !canMp3]];
  const checks = kinds.map(([k, ext, tip, on_]) => el('label', { title: tip }, el('input', { type: 'checkbox', value: k, checked: on_, disabled: k === 'mp3' && !canMp3 }), el('b', { text: ext }), el('span', { class: 'dim', text: '  ' + tip })));
  const region = el('select', { 'aria-label': 'TV system' }, [['pal', 'PAL (Europe)'], ['ntsc', 'NTSC (USA)']].map(([v, n]) => el('option', { value: v, text: n, selected: P.region === v })));
  const chip = el('select', { 'aria-label': 'Chip' }, [['6581', 'Warm (6581)'], ['8580', 'Clear (8580)']].map(([v, n]) => el('option', { value: v, text: n, selected: P.chip === v })));
  const loops = el('input', { type: 'number', min: 1, max: 8, value: 2, style: 'width:70px', 'aria-label': 'Times through' });
  const result = el('div', { id: 'exResult' });
  const body = [
    errs.length ? el('div', { class: 'err' }, 'This song has problems that stop it being exported: ' + errs.map(e => e.message).join(' ') + ' Fix them and try again.') : null,
    el('div', { class: 'field' }, el('label', { text: 'File name' }), name),
    el('p', { class: 'dim', text: 'Files go to ' + (tilde(FI.F.info.exportsDir || '') || 'the Exports folder') + SEP() + (name.value || 'song') }),
    el('div', { class: 'checks' }, checks),
    el('div', { class: 'field' }, el('label', { text: 'TV system' }), region, el('label', { text: 'Chip', style: 'width:auto;margin-left:10px' }), chip),
    el('div', { class: 'field' }, el('label', { text: 'Audio: times through' }), loops, el('span', { class: 'dim', text: 'then a short fade out' })),
    result,
  ];
  const go = async dlg => {
    const picked = checks.map(l => l.querySelector('input')).filter(i => i.checked).map(i => i.value);
    if (!picked.length) { result.replaceChildren(el('div', { class: 'err', text: 'Tick at least one file type.' })); return false; }
    if (errs.length) return false;
    const nm = name.value.trim() || 'song', c64 = picked.filter(k => ['sid', 'prg', 'asm', 'bin'].includes(k)), audio = picked.filter(k => k === 'mp3' || k === 'wav');
    result.replaceChildren(el('div', { class: 'okmsg', text: 'Working... audio can take a few seconds.' }));
    const files = [];
    try {
      const proj = M.clone(P); proj.region = region.value; proj.chip = chip.value;
      if (c64.length) { const r = await api.post('/api/export', { project: proj, song: E.compile(proj), name: nm, kinds: c64, chip: chip.value, region: region.value }); files.push(...r.files); }
      if (audio.length) {
        const wav = await E.engine.renderWav(proj, { loops: Math.max(1, +loops.value || 1), fade: 3 });
        for (const f of audio) { const r = await api.raw(`/api/export/audio?name=${encodeURIComponent(nm)}&format=${f}`, wav); files.push(...r.files); }
      }
    } catch (e) { result.replaceChildren(el('div', { class: 'err', text: 'Export did not finish: ' + e.message })); return false; }
    result.replaceChildren(el('div', { class: 'okmsg' }, el('b', { text: 'Done. ' }), `${files.length} file${files.length > 1 ? 's' : ''} saved:`,
      ...files.map(f => el('div', {}, el('span', { text: f.path.split(/[\\/]/).slice(-2).join(SEP()) + '  (' + bytes(f.size) + ')  ' }), el('button', { class: 'btn small', text: 'Show in Finder', onclick: () => api.post('/api/reveal', { path: f.path }).catch(x => toast(x.message, { bad: true })) })))));
    return false;
  };
  dialog({ title: 'Export', wide: true, body, buttons: [{ label: 'Close' }, { label: 'Export', primary: true, id: 'exGo', run: go }] });
}

// ---------------- Play on my C64
export async function c64Dialog(opts = {}) {
  let st = {}; try { st = await api.get('/api/c64/settings'); } catch (e) {}
  const addr = el('input', { type: 'text', value: st.address || '', placeholder: 'like 192.168.1.64', id: 'c64Addr', spellcheck: 'false', 'aria-label': 'C64 address', title: 'The network address of your C64 Ultimate. It can change, so use Find my C64 if it stops working.' });
  const pw = el('input', { type: 'password', id: 'c64Pw', placeholder: st.hasPassword ? 'A password is saved' : 'Leave empty if there is none', 'aria-label': 'Password' });
  const ask = el('input', { type: 'checkbox', id: 'c64Ask', checked: st.confirm !== false });
  const msg = el('div', { id: 'c64Msg' });
  if (opts.error) msg.append(el('div', { class: 'err', text: opts.error }));
  const find = async btn => {
    msg.replaceChildren(el('div', { class: 'okmsg', text: 'Looking for your C64 on the network... this takes a few seconds.' }));
    try {
      const r = await api.post('/api/c64/find', {});
      if (r.found) { addr.value = r.address; msg.replaceChildren(el('div', { class: 'okmsg', text: `Found your C64 at ${r.address}${r.version ? ' (' + r.version + ')' : ''}.` })); }
      else msg.replaceChildren(el('div', { class: 'err', text: 'No C64 answered. Check that it is switched on, joined to the same Wi-Fi or network as this Mac, and that its network service is on. You can also type its address.' }));
    } catch (e) { msg.replaceChildren(el('div', { class: 'err', text: e.message })); }
  };
  const send = async () => {
    const errs = E.limits(S.project).filter(w => w.level === 'error');
    if (errs.length) { msg.replaceChildren(el('div', { class: 'err', text: 'This song has a problem: ' + errs[0].message })); return false; }
    msg.replaceChildren(el('div', { class: 'okmsg', text: 'Sending to the C64...' }));
    try {
      const r = await api.post('/api/c64/send', { project: S.project, song: E.compile(S.project), address: addr.value.trim(), password: pw.value || undefined, confirm: ask.checked, region: S.project.region, chip: S.project.chip, name: FI.F.name });
      msg.replaceChildren(el('div', { class: 'okmsg', text: 'Sent. Your C64 restarted and is playing the song now.' }));
      toast('Playing on your C64.'); setTimeout(() => dlg.close(), 900); return false;
    } catch (e) { msg.replaceChildren(el('div', { class: 'err', text: e.message })); return false; }
  };
  const dlg = dialog({ title: 'Play on my C64', body: [
    el('p', { class: 'big', text: 'This restarts the C64 and stops what is running.' }),
    el('p', { class: 'dim', text: 'Composer 64 sends your song over the network to a C64 Ultimate and starts it right away.' }),
    el('div', { class: 'field' }, el('label', { text: 'C64 address' }), addr, el('button', { class: 'btn', id: 'c64Find', text: 'Find my C64', title: 'Ask the local network which device is a C64 Ultimate', onclick: find })),
    el('div', { class: 'field' }, el('label', { text: 'Password' }), pw),
    el('div', { class: 'checks' }, el('label', {}, ask, 'Ask me before restarting my C64 every time')),
    msg ], buttons: [{ label: 'Cancel' }, { label: 'Send and play', primary: true, id: 'c64Send', run: send }] });
}
export async function sendToC64Quick() {
  let st = {}; try { st = await api.get('/api/c64/settings'); } catch (e) {}
  if (st.confirm !== false) return c64Dialog();
  try {
    await api.post('/api/c64/send', { project: S.project, song: E.compile(S.project), address: st.address, confirm: false, region: S.project.region, chip: S.project.chip, name: FI.F.name });
    toast('Sent to your C64. It restarted and is playing the song.');
  } catch (e) { c64Dialog({ error: e.message }); }
}

// ---------------- Help
export async function helpDialog(startTour) {
  let text = ''; try { text = await (await fetch('/help.md')).text(); } catch (e) { text = '# Help\nThe help text could not be loaded.'; }
  dialog({ title: 'Help', wide: true, body: md(text), buttons: [{ label: 'Show the walkthrough again', run: () => { startTour(); } }, { label: 'Close', primary: true }] });
}
