// On-screen keyboard, Mac keys and MIDI: one input path. Real mouse and key events; MIDI is simulated through the page hook.
import { tmpdir } from 'node:os';
import { startServer, launch, open, sleep, check, summary } from './window_lib.mjs';
const srv = await startServer();
const { browser, page, errors } = await launch(1280, 800);
const kbKey = midi => page.evaluate(m => { const k = window.__c64.kb, r = k.cv.getBoundingClientRect(), key = k.keyList().find(x => x.midi === m); return { x: r.left + key.x + key.w / 2, y: r.top + (key.black ? k.h * .3 : k.h * .85) }; }, midi);
const held = () => page.evaluate(() => [...window.__c64.live.heldSet()].sort((a, b) => a - b));
const lit = () => page.evaluate(() => [...window.__c64.kb.lit().keys()].sort((a, b) => a - b));
const notes = t => page.evaluate(t => window.__c64.S.project.tracks[t].notes.map(n => ({ row: n.row, len: n.len, note: n.note, chord: n.chord })), t);
const stuck = () => page.evaluate(() => { const l = window.__log, last = {}; for (const e of l) last[e[1]] = e[0]; return Object.entries(last).filter(([, v]) => v === 'on').map(([k]) => +k); });
const ev = fn => page.evaluate(fn);
async function record(play) {
  await page.click('#dockRec');
  await page.waitForFunction(() => window.__c64.S.recording && !window.__c64.S.countIn, null, { timeout: 5000 });
  await play(); await page.keyboard.press('Space'); await sleep(200);
}
try {
  await open(page, srv); await sleep(600); await page.click('text=Skip walkthrough');
  await ev(() => { window.__log = []; const e = window.__c64.engine, on = e.noteOn.bind(e), off = e.noteOff.bind(e); e.noteOn = (t, m, i, c) => { window.__log.push(['on', t, m, c]); return on(t, m, i, c); }; e.noteOff = t => { window.__log.push(['off', t]); return off(t); }; });
  await page.fill('#tempo', '240'); await page.keyboard.press('Tab');
  check('keyboard is shown by default at 1280x800', await page.isVisible('#kbCanvas'));
  const geo = await ev(() => { const g = window.__c64.kb.geometry(); return g; });
  check('at least 3 octaves at 1280 wide', geo.N >= 3, 'octaves=' + geo.N);

  console.log('mouse on the keyboard');
  let k = await kbKey(60); await page.mouse.move(k.x, k.y); await page.mouse.down();
  check('mouse down plays the note', JSON.stringify(await held()) === '[60]');
  check('the held key lights in the track colour', (await lit()).includes(60));
  await sleep(400);
  check('holding keeps it sounding', JSON.stringify(await held()) === '[60]' && (await stuck()).length === 1);
  await page.mouse.up();
  check('letting go ends the note', (await held()).length === 0 && (await stuck()).length === 0);
  k = await kbKey(60); const k2 = await kbKey(64), k3 = await kbKey(66);
  await page.mouse.move(k.x, k.y); await page.mouse.down(); await page.mouse.move(k2.x, k2.y, { steps: 6 });
  const h1 = await held(); check('dragging across keys slides from note to note', h1.length === 1 && h1[0] >= 62 && h1[0] <= 64, JSON.stringify(h1));
  await page.mouse.move(k3.x, k3.y, { steps: 4 }); check('...and keeps going', JSON.stringify(await held()) === '[66]');
  await page.mouse.up(); check('only one note sounds at the end of a slide', (await stuck()).length === 0);
  // black key hit
  const bk = await kbKey(61); await page.mouse.click(bk.x, bk.y); check('black keys are playable', (await ev(() => window.__log.some(e => e[0] === 'on' && e[2] === 61))));

  console.log('stuck-note cases');
  k = await kbKey(62); await page.mouse.move(k.x, k.y); await page.mouse.down(); await page.mouse.move(600, 3, { steps: 5 }); await page.mouse.up();
  check('mouse released outside the keyboard ends the note', (await held()).length === 0 && (await stuck()).length === 0, JSON.stringify(await held()));
  k = await kbKey(62); await page.mouse.move(k.x, k.y); await page.mouse.down(); await ev(() => window.dispatchEvent(new Event('blur'))); await sleep(50);
  check('switching windows (blur) ends held notes', (await held()).length === 0 && (await stuck()).length === 0, JSON.stringify(await held()));
  await page.mouse.up(); await sleep(50);
  await page.click('#btnKeys');
  await page.keyboard.down('KeyA'); await sleep(50); check('a Mac key plays a note when Mac keys is on', JSON.stringify(await held()) === '[60]', JSON.stringify(await held()));
  await page.keyboard.down('KeyX'); await sleep(50);
  check('changing octave while holding a key ends the note', (await held()).length === 0 && (await stuck()).length === 0);
  await page.keyboard.up('KeyX'); await page.keyboard.up('KeyA');
  await page.keyboard.press('KeyZ'); // back to 4
  await page.keyboard.down('KeyD'); await page.keyboard.press('Digit2'); await sleep(50);
  check('changing track while holding a key ends the note', (await held()).length === 0 && (await stuck()).length === 0, JSON.stringify(await held()) + JSON.stringify(await stuck()));
  await page.keyboard.up('KeyD'); await page.keyboard.press('Digit3');
  await page.keyboard.down('KeyG'); await page.click('#dockHide'); await sleep(50);
  check('hiding the keyboard while holding a key ends the note', (await held()).length === 0 && (await stuck()).length === 0 && !(await page.isVisible('#kbCanvas')));
  await page.keyboard.up('KeyG'); await page.click('#btnKbd'); await sleep(100);
  check('Piano button brings the keyboard back', await page.isVisible('#kbCanvas'));
  await page.keyboard.press('Escape');
  check('Esc turns Mac keys off', !(await ev(() => window.__c64.S.keyboardPiano)));
  await page.keyboard.press('KeyA'); check('letter keys do nothing when Mac keys is off', (await held()).length === 0);
  await page.click('#btnKeys');
  await ev(() => document.getElementById('songTitle').focus()); await page.keyboard.down('KeyA'); check('letters type into a text field instead of playing', (await held()).length === 0); await page.keyboard.up('KeyA');
  await ev(() => document.getElementById('songTitle').blur());
  check('Space plays and stops', await (async () => { await page.keyboard.press('Space'); await sleep(250); const a = await ev(() => window.__c64.S.playing); await page.keyboard.press('Space'); await sleep(150); const b = await ev(() => window.__c64.S.playing); return a && !b; })());
  await page.click('#btnKeys');   // off again

  console.log('recording a phrase from the on-screen keyboard (240 BPM = 16 rows per second)');
  await ev(() => { window.__c64.S.snap = 2; });
  const phrase = async (press, release, times = null) => {
    // C4 for 0.5 s, rest, E4 for 0.25 s, rest, G4 for 0.5 s
    await press(60); await sleep(500); await release(60); await sleep(250);
    await press(64); await sleep(250); await release(64); await sleep(250);
    await press(67); await sleep(500); await release(67); await sleep(100);
  };
  const mousePress = async m => { const q = await kbKey(m); await page.mouse.move(q.x, q.y); await page.mouse.down(); };
  const mouseRelease = async () => { await page.mouse.up(); };
  await record(() => phrase(mousePress, mouseRelease));
  const viaMouse = await notes(2);
  console.log('   mouse notes', JSON.stringify(viaMouse.map(n => [n.row, n.len, n.note])));
  const exp = [[60, 8], [64, 4], [67, 8]];
  check('recorded 3 notes with the right pitches', viaMouse.length === 3 && viaMouse.every((n, i) => n.note === exp[i][0]));
  check('recorded lengths match what was held (+-2 rows)', viaMouse.length === 3 && viaMouse.every((n, i) => Math.abs(n.len - exp[i][1]) <= 2), JSON.stringify(viaMouse));
  check('recorded notes snap to the grid (even rows at 1/8)', viaMouse.every(n => n.row % 2 === 0 && n.len % 2 === 0));
  check('recorded starts follow the timing (0, 12, 20 rows, +-5, real-time clock)', viaMouse.length === 3 && [0, 12, 20].every((r, i) => Math.abs(viaMouse[i].row - r) <= 5), JSON.stringify(viaMouse));
  check('no note is stuck after recording', (await stuck()).length === 0 && (await held()).length === 0);
  check('recording is one undo step', (await ev(() => window.__c64.undoLabel())) === 'Record notes');
  await page.keyboard.press('Meta+z'); check('undo removes the whole recording', (await notes(2)).length === 0);

  console.log('the same phrase from MIDI');
  const midiOn = n => ev(`window.c64MidiIn(0x90, ${n}, 100)`), midiOff = n => ev(`window.c64MidiIn(0x80, ${n}, 0)`);
  await record(() => phrase(midiOn, midiOff));
  const viaMidi = await notes(2);
  console.log('   midi notes ', JSON.stringify(viaMidi.map(n => [n.row, n.len, n.note])));
  check('MIDI gives the same pitches as the mouse', JSON.stringify(viaMidi.map(n => n.note)) === JSON.stringify(viaMouse.map(n => n.note)));
  check('MIDI gives the same lengths and starts as the mouse (+-2 rows)', viaMidi.length === 3 && viaMidi.every((n, i) => Math.abs(n.len - viaMouse[i].len) <= 2 && Math.abs(n.row - viaMouse[i].row) <= 2));
  await ev('window.c64MidiIn(0x90, 62, 90)'); check('MIDI note lights the key', (await lit()).includes(62)); await ev('window.c64MidiIn(0x80, 62, 0)');
  check('MIDI note off ends the note', (await held()).length === 0 && (await stuck()).length === 0);
  await page.keyboard.press('Meta+z');

  console.log('Mac keys record too, and drum pads');
  await page.click('#btnKeys');
  await record(async () => { await page.keyboard.down('KeyA'); await sleep(500); await page.keyboard.up('KeyA'); await sleep(250); await page.keyboard.down('KeyD'); await sleep(250); await page.keyboard.up('KeyD'); await sleep(200);
    const pad = await page.$('.pad[data-kind="kick"]'); const bb = await pad.boundingBox(); await page.mouse.click(bb.x + 20, bb.y + 20); await sleep(200); await page.keyboard.press('KeyB'); await sleep(200); });
  const viaKeys = await notes(2);
  check('Mac keys record the same way', viaKeys.length === 2 && viaKeys[0].note === 60 && viaKeys[1].note === 64 && Math.abs(viaKeys[0].len - 8) <= 2, JSON.stringify(viaKeys));
  const hits = await ev(() => window.__c64.S.project.drums.hits.map(h => h.kind));
  check('drum pads and drum keys record hits while recording', hits.includes('kick') && hits.includes('snare'), JSON.stringify(hits));
  await page.keyboard.press('Meta+z');

  console.log('chords, hold, lighting');
  await page.click('.slabel[data-track="1"]'); await page.click('#sideTabs [data-panel="chords"]'); await page.click('[data-chord="minor"]');
  k = await kbKey(60); await page.mouse.move(k.x, k.y); await page.mouse.down();
  check('on the chord track one key plays the whole chord', await ev(() => { const l = window.__log.filter(e => e[0] === 'on'); const e = l[l.length - 1]; return e[1] === 1 && e[2] === 60 && JSON.stringify(e[3]) === '[0,3,7]'; }));
  check('the chord tones light up too', JSON.stringify(await lit()) === '[60,63,67]', JSON.stringify(await lit()));
  await page.mouse.up();
  await page.click('.slabel[data-track="2"]');
  await page.click('#btnSustain');
  k = await kbKey(60); await page.mouse.click(k.x, k.y); await sleep(80);
  check('Hold notes keeps a note sounding after you let go', JSON.stringify(await held()) === '[60]' && (await stuck()).length === 1);
  const k5 = await kbKey(65); await page.mouse.click(k5.x, k5.y); await sleep(80);
  check('the next note replaces the held one', JSON.stringify(await held()) === '[65]');
  await page.click('#btnSustain'); await sleep(80);
  check('turning Hold notes off ends it', (await held()).length === 0 && (await stuck()).length === 0);
  // playback lighting
  await ev(() => { const P = window.__c64.S.project; P.tracks[2].notes = [{ row: 0, len: 16, note: 72, inst: 'lead', chord: null }]; window.__c64.S.playRow = 4; window.__c64.S.playing = true; });
  check('keys light for what the song is playing, in the track colour', (await lit()).includes(72));
  await ev(() => { window.__c64.S.playing = false; window.__c64.S.project.tracks[2].notes = []; });

  console.log('errors:', errors); check('no page errors', errors.length === 0, errors.join(' | '));
  await page.screenshot({ path: tmpdir() + '/keys.png' });
} catch (e) { console.log('TEST CRASH', e.message); check('test run completed', false, e.message); await page.screenshot({ path: tmpdir() + '/crash.png' }); }
finally { await browser.close(); srv.stop(); }
process.exit(summary() ? 1 : 0);
