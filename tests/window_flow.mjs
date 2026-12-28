// The whole flow a person goes through: walkthrough, save, reopen, versions, example songs, MIDI, export, Play on my C64, two windows.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { startServer, launch, open, sleep, check, summary, ROOT } from './window_lib.mjs';

const SS = process.env.SHOTS || tmpdir();
const dir = mkdtempSync(path.join(tmpdir(), 'c64flow-'));
// ---- a fake C64 on localhost: the real one is never contacted
const fake = { mode: 'ok', got: [] };
const c64 = http.createServer((req, res) => {
  if (req.method === 'GET') { res.end(JSON.stringify({ version: '3.12 fake', errors: [] })); return; }
  const chunks = []; req.on('data', c => chunks.push(c)); req.on('end', () => {
    const body = Buffer.concat(chunks); fake.got.push({ url: req.url, pw: req.headers['x-password'], len: body.length, head: [...body.slice(0, 2)] });
    if (fake.mode === 'password' || (fake.mode === 'ok' && req.headers['x-password'] !== 'hunter2')) { res.statusCode = 403; res.end('{"errors":["forbidden"]}'); }
    else if (fake.mode === 'refuse') res.end('{"errors":["PRG file not valid"]}');
    else res.end('{"errors":[]}');
  });
});
await new Promise(r => c64.listen(0, '127.0.0.1', r)); const c64addr = '127.0.0.1:' + c64.address().port;
const dead = net.createServer(); await new Promise(r => dead.listen(0, '127.0.0.1', r)); const deadAddr = '127.0.0.1:' + dead.address().port; await new Promise(r => dead.close(r));

let srv = await startServer({ dir, env: { COMPOSER64_C64_FIND: c64addr } });
let { browser, page, errors } = await launch(1280, 800);
const st = () => page.evaluate(() => ({ notes: window.__c64.S.project.tracks.map(t => t.notes.length), hits: window.__c64.S.project.drums.hits.length, name: window.__c64.FI.F.name, title: window.__c64.S.project.title, inst: window.__c64.S.project.tracks.map(t => t.inst), loop: window.__c64.S.loop, playing: window.__c64.S.playing }));
const kbKey = midi => page.evaluate(m => { const k = window.__c64.kb, r = k.cv.getBoundingClientRect(), key = k.keyList().find(x => x.midi === m); return { x: r.left + key.x + key.w / 2, y: r.top + (key.black ? k.h * .3 : k.h * .85) }; }, midi);
const shot = async name => { if (process.env.SHOTS) await page.screenshot({ path: path.join(SS, name + '.png') }); };
try {
  await open(page, srv); await sleep(800);

  console.log('walkthrough (real clicks, to the end)');
  const title = () => page.textContent('#tour .card h3');
  check('step 1 asks you to play the keyboard', (await title()).includes('Welcome'));
  for (const m of [60, 64, 67]) { const k = await kbKey(m); await page.mouse.click(k.x, k.y); }
  await page.waitForFunction(() => document.querySelector('#tour .card h3')?.textContent === 'Record a tune', null, { timeout: 4000 });
  check('playing keys moves the walkthrough to Record', true); await shot('tour-record');
  await page.fill('#tempo', '240'); await page.keyboard.press('Tab');
  await page.click('#dockRec'); await page.waitForFunction(() => window.__c64.S.recording && !window.__c64.S.countIn, null, { timeout: 5000 });
  for (const m of [60, 62, 64, 67]) { const k = await kbKey(m); await page.mouse.move(k.x, k.y); await page.mouse.down(); await sleep(400); await page.mouse.up(); await sleep(300); }
  await page.keyboard.press('Space'); await sleep(300);
  await page.waitForFunction(() => document.querySelector('#tour .card h3')?.textContent === 'Hear it back', null, { timeout: 4000 }).catch(async e => { console.log('   state', JSON.stringify(await st()), await page.textContent('#tour .card h3'), await page.evaluate(() => [window.__c64.S.recording, window.__c64.S.playing, window.__c64.S.project.bpm])); throw e; });
  check('recording four notes moves on to Hear it back', (await st()).notes[2] >= 3, JSON.stringify(await st()));
  await page.keyboard.press('Space'); await page.waitForFunction(() => document.querySelector('#tour .card h3')?.textContent === 'Fix notes in the grid', null, { timeout: 4000 });
  await sleep(200); await page.keyboard.press('Space'); await sleep(200);
  check('Play moves on to the grid step', true); await shot('tour-grid');
  const gp = await page.evaluate(() => { const g = window.__c64.grid, r = g.sc.getBoundingClientRect(); return { x: r.left + g.X(60) + 8, y: r.top + g.Y(72) + 8, ok: g.Y(72) > 40 && g.Y(72) < g.notesBottom - 20 }; });
  if (!gp.ok) await page.evaluate(() => window.__c64.grid.scrollToPitch(72));
  const gp2 = await page.evaluate(() => { const g = window.__c64.grid, r = g.sc.getBoundingClientRect(); g.scrollToRow(54, .1); return new Promise(res => requestAnimationFrame(() => res({ x: r.left + g.X(60) + 8, y: r.top + g.Y(72) + 8 }))); });
  await page.mouse.click(gp2.x, gp2.y); await sleep(300);
  await page.waitForFunction(() => document.querySelector('#tour .card h3')?.textContent === 'Add drums', null, { timeout: 4000 });
  check('adding a note in the grid moves on to drums', true); await shot('tour-drums');
  for (const [row, k] of [[0, 0], [4, 1]]) { const q = await page.evaluate(([row, k]) => { const g = window.__c64.grid, r = g.sc.getBoundingClientRect(); g.scrollToRow(0, 0); return new Promise(res => requestAnimationFrame(() => res({ x: r.left + g.X(row) + 6, y: r.top + g.notesBottom + 3 + k * 24 + 12 }))); }, [row, k]); await page.mouse.click(q.x, q.y); }
  await page.waitForFunction(() => document.querySelector('#tour .card h3')?.textContent === 'Choose a sound', null, { timeout: 4000 });
  check('two drum hits move on to sounds', (await st()).hits === 2); await shot('tour-sound');
  await page.click('[data-preset="bell"]');
  await page.waitForFunction(() => document.querySelector('#tour .card h3')?.textContent === 'Make it a loop', null, { timeout: 4000 });
  check('choosing a sound moves on to Loop', (await st()).inst[2] === 'bell');
  await page.click('#btnLoop'); await page.waitForFunction(() => document.querySelector('#tour .card h3')?.textContent === 'You made a loop', null, { timeout: 4000 });
  check('Loop finishes the walkthrough: the user has made a loop', (await st()).loop === true); await shot('tour-end');
  await page.click('text=Start writing'); await sleep(200);
  check('walkthrough closes', !(await page.isVisible('#tour .card')));
  await page.click('#btnLoop');   // loop off again
  await page.keyboard.press('Space'); await sleep(100); if ((await st()).playing) await page.keyboard.press('Space');

  console.log('saving, reopening');
  const before = await st(); const nameBefore = before.name;
  await page.fill('#songTitle', 'Flow Test'); await page.keyboard.press('Enter'); await sleep(500);
  check('renaming the song renames its file', fs.existsSync(path.join(dir, 'Songs', 'Flow Test.c64song')), fs.readdirSync(path.join(dir, 'Songs')).join(','));
  await sleep(2200);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'Songs', 'Flow Test.c64song'), 'utf8'));
  check('autosave wrote the notes to the file', saved.tracks[2].notes.length === before.notes[2] && saved.drums.hits.length === 2, JSON.stringify(saved.tracks[2].notes.length));
  check('the status line says it was saved', /Saved/.test(await page.textContent('#saveState')));
  await page.keyboard.press('Meta+s'); await sleep(400);
  check('Cmd+S keeps a version', fs.existsSync(path.join(dir, 'Songs', '.versions', 'Flow Test')) && fs.readdirSync(path.join(dir, 'Songs', '.versions', 'Flow Test')).length >= 1);
  // reopen: a brand new page (as after quitting and starting the app) on the same folders
  await page.close(); srv.stop(); await sleep(500);
  srv = await startServer({ dir, env: { COMPOSER64_C64_FIND: c64addr } }); page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  await open(page, srv); await sleep(600);
  const re = await st(); check('the app reopens the last song with the same notes', re.name === 'Flow Test' && re.notes[2] === before.notes[2] && re.hits === 2 && re.inst[2] === 'bell', JSON.stringify(re));
  check('the walkthrough does not come back after it was finished', !(await page.isVisible('#tour .card')));
  await page.evaluate(() => { window.__c64.grid.zoomPx = 0; });

  console.log('songs dialog: versions, example songs, new song');
  await page.click('#btnSongs'); await sleep(300); await shot('dlg-songs');
  check('My songs lists the song', (await page.locator('#songList .item').count()) >= 1 && (await page.textContent('#songList')).includes('Flow Test'));
  await page.click('.dtabs [data-t="versions"]'); await sleep(400); check('Earlier versions lists versions', (await page.locator('#songList .item[data-name]').count()) >= 1); await shot('dlg-versions');
  await page.click('.dtabs [data-t="game"]'); await sleep(500); await shot('dlg-games');
  const nGame = await page.locator('#songList .item[data-name]').count(); check('Example songs lists every example', nGame === 4, 'n=' + nGame);
  const gamePath = path.join(ROOT, 'examples', 'Rooftop Run.c64song'); const gameHash = crypto.createHash('md5').update(fs.readFileSync(gamePath)).digest('hex');
  await page.click('#songList .item[data-name="examples/Rooftop Run.c64song"]'); await page.click('#songOpen'); await page.waitForFunction(() => window.__c64.FI.F.name !== 'Flow Test', null, { timeout: 8000 });
  const gs = await st(); check('opening an example makes a copy with notes', gs.name !== 'Flow Test' && gs.notes.reduce((a, b) => a + b, 0) > 20, JSON.stringify(gs));
  check('the example file itself is unchanged', crypto.createHash('md5').update(fs.readFileSync(gamePath)).digest('hex') === gameHash);
  check('the copy is in the songs folder under its own name', fs.existsSync(path.join(dir, 'Songs', gs.name + '.c64song')));
  await shot('game-song');
  await sleep(300); await page.click('#btnSongs'); await page.click('.dtabs [data-t="mine"]'); await sleep(300);
  await page.click('#songList .item[data-name="Flow Test"]'); await page.click('#songOpen'); await page.waitForFunction(() => window.__c64.FI.F.name === 'Flow Test', null, { timeout: 5000 });
  check('opening one of my songs works', true);

  // a slow answer for a tab you already left must not replace the list you are looking at
  await page.route('**/api/songs', async r => { await sleep(700); await r.continue().catch(() => {}); });
  await page.click('#btnSongs'); await page.click('.dtabs [data-t="game"]'); await sleep(1300);
  check('switching tabs quickly shows the right list', (await page.locator('#songList .item[data-name^="examples/"]').count()) === 4);
  await page.unroute('**/api/songs'); await page.keyboard.press('Escape'); await sleep(200);
  console.log('every example song opens and plays');
  const all = await page.evaluate(async () => {
    const { FI, E, S, engine, M } = window.__c64; const list = await (await fetch('/api/gamesongs', { headers: { 'X-Token': document.querySelector('meta[name=c64-token]').content } })).json();
    const bad = []; let good = 0;
    for (const g of list) {
      try {
        const r = await (await fetch('/api/gamesong', { method: 'POST', headers: { 'X-Token': document.querySelector('meta[name=c64-token]').content, 'Content-Type': 'application/json' }, body: JSON.stringify({ key: g.key }) })).json();
        const p = r.project || E.importSong(r.song); const n = p.tracks.reduce((a, t) => a + t.notes.length, 0);
        M.normalize(p); const lim = E.limits(p).filter(w => w.level === 'error'); const c = E.compile(p);
        if (!n) bad.push(g.key + ' has no notes'); else if (lim.length) bad.push(g.key + ' ' + lim[0].message); else if (!c || !c.order) bad.push(g.key + ' did not compile'); else good++;
      } catch (e) { bad.push(g.key + ' ' + e.message); }
    }
    return { good, bad, total: list.length };
  });
  check(`all ${all.total} example songs import, compile and have notes`, all.good === all.total, JSON.stringify(all.bad));
  // play three of them for real through the window
  const keys = await page.evaluate(async () => (await (await fetch('/api/gamesongs', { headers: { 'X-Token': document.querySelector('meta[name=c64-token]').content } })).json()).map(g => g.key));
  for (const key of keys.slice(0, 3)) {
    await page.click('#btnSongs'); await page.click('.dtabs [data-t="game"]'); await sleep(300); await page.click(`#songList .item[data-name="${key}"]`); await page.click('#songOpen');
    await sleep(900); await page.keyboard.press('Space'); await sleep(700);
    const pos = await page.evaluate(() => ({ playing: window.__c64.S.playing, row: window.__c64.S.playRow, err: window.__c64.engine.error }));
    await page.keyboard.press('Space'); await sleep(150);
    check(`${key} plays (position moves, no engine error)`, pos.playing && pos.row > 0 && !pos.err, JSON.stringify(pos));
  }
  await page.click('#btnSongs'); await page.click('.dtabs [data-t="mine"]'); await sleep(300); await page.click('#songList .item[data-name="Flow Test"]'); await page.click('#songOpen'); await page.waitForFunction(() => window.__c64.FI.F.name === 'Flow Test', null, { timeout: 5000 });

  console.log('MIDI import');
  const mid = path.join(dir, 'tune.mid');
  const vlq = n => { const b = [n & 127]; n >>= 7; while (n) { b.push((n & 127) | 128); n >>= 7; } return Buffer.from(b.reverse()); };
  let ev = Buffer.alloc(0); for (const note of [48, 52, 55, 60, 64, 67, 72, 76]) ev = Buffer.concat([ev, vlq(0), Buffer.from([0x90, note, 90]), vlq(240), Buffer.from([0x80, note, 0])]);
  ev = Buffer.concat([ev, vlq(0), Buffer.from([0xff, 0x2f, 0])]); const hdr = Buffer.alloc(14); hdr.write('MThd', 0); hdr.writeUInt32BE(6, 4); hdr.writeUInt16BE(0, 8); hdr.writeUInt16BE(1, 10); hdr.writeUInt16BE(480, 12);
  const trk = Buffer.alloc(8); trk.write('MTrk', 0); trk.writeUInt32BE(ev.length, 4); fs.writeFileSync(mid, Buffer.concat([hdr, trk, ev]));
  await page.click('#btnSongs'); const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('text=Import MIDI file...')]); await fc.setFiles(mid);
  await page.waitForFunction(() => window.__c64.FI.F.name !== 'Flow Test', null, { timeout: 10000 });
  const mi = await st(); check('a MIDI file becomes a new song with notes', mi.notes.reduce((a, b) => a + b, 0) >= 4, JSON.stringify(mi)); await shot('midi-import');
  const bad = path.join(dir, 'bad.mid'); fs.writeFileSync(bad, 'this is not midi'); await page.click('#btnSongs'); const [fc2] = await Promise.all([page.waitForEvent('filechooser'), page.click('text=Import MIDI file...')]); await fc2.setFiles(bad); await sleep(800);
  check('a bad MIDI file says what to do next', /not be imported.*Try another MIDI file/.test(await page.textContent('#toasts')), await page.textContent('#toasts'));

  console.log('export');
  await page.click('#btnSongs'); await page.click('.dtabs [data-t="mine"]'); await sleep(300); await page.click('#songList .item[data-name="Flow Test"]'); await page.click('#songOpen'); await page.waitForFunction(() => window.__c64.FI.F.name === 'Flow Test', null, { timeout: 5000 });
  await page.click('#btnExport'); await page.waitForSelector('#exGo'); await sleep(200); await shot('dlg-export');
  const mp3 = await page.isEnabled('.dlg input[value="mp3"]'), hasFfmpeg = await page.evaluate(() => fetch('/api/info', { headers: { 'X-Token': document.querySelector('meta[name=c64-token]').content } }).then(r => r.json()).then(i => i.mp3));
  check('.mp3 is offered only when ffmpeg is there, and otherwise .wav is ticked', mp3 === hasFfmpeg && (await page.isChecked('.dlg input[value="wav"]')) === !hasFfmpeg, `mp3 ${mp3} ffmpeg ${hasFfmpeg}`);
  for (const k of ['asm', 'bin', 'wav']) await page.check(`.dlg input[value="${k}"]`);
  await page.click('#exGo'); await page.waitForSelector('#exResult .okmsg b, #exResult .err', { timeout: 60000 }); await shot('dlg-export-done');
  const ex = path.join(dir, 'Songs', 'Exports', 'Flow Test'); const files = fs.existsSync(ex) ? fs.readdirSync(ex) : [];
  check('export wrote every kind that was ticked', ['sid', 'prg', 'asm', 'bin', 'wav', ...(hasFfmpeg ? ['mp3'] : [])].every(e => files.some(f => f.endsWith('.' + e))), files.join(','));
  if (files.find(f => f.endsWith('.sid'))) check('the .sid is a PSID file', fs.readFileSync(path.join(ex, files.find(f => f.endsWith('.sid')))).slice(0, 4).toString() === 'PSID');
  if (files.find(f => f.endsWith('.wav'))) check('the .wav has audio in it', fs.statSync(path.join(ex, files.find(f => f.endsWith('.wav')))).size > 100000, '' + fs.statSync(path.join(ex, files.find(f => f.endsWith('.wav')))).size);
  await page.keyboard.press('Escape');

  console.log('Play on my C64 (fake C64 on localhost)');
  await page.click('#btnC64'); await sleep(300); await shot('dlg-c64');
  check('it says plainly that the C64 restarts', (await page.textContent('.dlg')).includes('restarts the C64 and stops what is running'));
  check('the address starts empty', (await page.inputValue('#c64Addr')) === '');
  await page.fill('#c64Addr', deadAddr); await page.click('#c64Send'); await page.waitForSelector('#c64Msg .err', { timeout: 20000 });
  check('no answer: says to check power and network and to use Find my C64', /No C64 answered.*switched on.*Find my C64/.test(await page.textContent('#c64Msg')), await page.textContent('#c64Msg')); await shot('dlg-c64-error');
  await page.click('#c64Find'); await page.waitForFunction(addr => document.querySelector('#c64Addr').value === addr, c64addr, { timeout: 8000 });
  check('Find my C64 fills in the address it found', true);
  fake.mode = 'ok'; fake.got.length = 0; await page.fill('#c64Pw', 'wrong'); await page.click('#c64Send'); await page.waitForSelector('#c64Msg .err', { timeout: 20000 });
  check('wrong password: says the password is wrong and what to do', /password is wrong.*leave it empty/.test(await page.textContent('#c64Msg')), await page.textContent('#c64Msg'));
  await page.fill('#c64Pw', 'hunter2'); await page.click('#c64Send'); await page.waitForFunction(() => document.querySelector('#c64Msg .okmsg')?.textContent.startsWith('Sent'), null, { timeout: 30000 });
  const last = fake.got[fake.got.length - 1];
  check('success: the .prg went to /v1/runners:run_prg with the password header', last.url === '/v1/runners:run_prg' && last.pw === 'hunter2' && last.head[0] === 1 && last.head[1] === 8 && last.len > 200, JSON.stringify(last));
  await sleep(1200);
  fake.mode = 'refuse'; await page.click('#btnC64'); await page.waitForSelector('#c64Send'); await page.click('#c64Send'); await page.waitForSelector('#c64Msg .err', { timeout: 20000 });
  check('refused file: shows the C64\'s reason', /refused the file.*PRG file not valid/.test(await page.textContent('#c64Msg')));
  check('the password is not shown anywhere on the page', !(await page.content()).includes('hunter2'));
  check('the password is kept in a 0600 file', (fs.statSync(path.join(dir, 'Data', 'c64.json')).mode & 0o777) === 0o600);
  await page.keyboard.press('Escape');

  console.log('two windows, one song');
  const srv2 = await startServer({ dir: dir + '-b' }); // different data dir...
  srv2.stop();
  const dir2 = mkdtempSync(path.join(tmpdir(), 'c64flow2-')); fs.mkdirSync(path.join(dir2, 'Data'));
  const proc2 = (await import('node:child_process')).spawn('/Library/Frameworks/Python.framework/Versions/3.12/bin/python3', [path.join(ROOT, 'server.py'), '--songs-dir', path.join(dir, 'Songs'), '--data-dir', path.join(dir2, 'Data')], { env: { ...process.env, COMPOSER64_NO_OPEN: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  const info2 = await new Promise(res => proc2.stdout.once('data', d => res(JSON.parse(d.toString().split('\n')[0]))));
  const page2 = await browser.newPage({ viewport: { width: 1280, height: 800 } }); await page2.goto(info2.url); await page2.waitForFunction(() => window.c64 && window.c64.ready, null, { timeout: 15000 }); await sleep(700); await page2.click('text=Skip walkthrough');
  const s2 = await page2.evaluate(() => window.__c64.FI.F.name);
  await page2.click('#btnSongs'); await page2.click('.dtabs [data-t="mine"]'); await sleep(400); await page2.click('#songList .item[data-name="Flow Test"]'); await page2.click('#songOpen'); await sleep(600);
  check('a second copy of the app refuses a song the first one has open, and says why', /open in another Composer 64 window/.test(await page2.textContent('#toasts')), await page2.textContent('#toasts'));
  await shot('two-windows');
  check('the second copy stays on its own song', (await page2.evaluate(() => window.__c64.FI.F.name)) === s2);
  const beforeFile = fs.readFileSync(path.join(dir, 'Songs', 'Flow Test.c64song'), 'utf8');
  await page2.evaluate(() => { window.__c64.S.project.title = 'INTRUDER'; });
  const eff = await page2.evaluate(async () => { const t = document.querySelector('meta[name=c64-token]').content; const r = await fetch('/api/song/save', { method: 'POST', headers: { 'X-Token': t, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Flow Test', project: window.__c64.S.project }) }); return r.status; });
  check('and cannot write over it', eff === 423 && fs.readFileSync(path.join(dir, 'Songs', 'Flow Test.c64song'), 'utf8') === beforeFile);
  proc2.kill('SIGTERM'); await page2.close(); rmSync(dir2, { recursive: true, force: true });

  console.log('errors:', errors); check('no page errors', errors.length === 0, errors.join(' | '));
} catch (e) { console.log('TEST CRASH', e.stack || e.message); check('test run completed', false, e.message); await page.screenshot({ path: path.join(SS, 'crash-flow.png') }).catch(() => {}); }
finally { await browser.close(); srv.stop(); c64.close(); await sleep(400); rmSync(dir, { recursive: true, force: true }); rmSync(dir + '-b', { recursive: true, force: true }); }
process.exit(summary() ? 1 : 0);
