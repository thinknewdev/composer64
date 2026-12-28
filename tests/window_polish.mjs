// Behaviour checks: notes come into view, toggles and focus, messages, names, wording, TV system by region.
import { startServer, launch, open, check, summary, sleep, chromium } from './window_lib.mjs';

const srv = await startServer();
const { browser, page, errors } = await launch(1280, 800);
const A = f => page.evaluate(f);
const keyPos = m => page.evaluate(m => { const k = window.__c64.kb, r = k.cv.getBoundingClientRect(), key = k.keyList().find(x => x.midi === m); return { x: r.left + key.x + key.w / 2, y: r.top + k.h * .85 }; }, m);
try {
  await open(page, srv); await sleep(500); await page.click('text=Skip walkthrough'); await sleep(200);
  // --- example song copy name, then notes in view
  await page.click('#btnSongs'); await page.click('.dtabs [data-t="game"]'); await sleep(400);
  const heads = await page.$$eval('#songList .item.dim', e => e.map(x => x.textContent));
  check('the example songs are listed', heads.includes('Example songs'), heads.join(' | '));
  await page.click('#songList .item[data-name="examples/Rooftop Run.c64song"]'); await page.click('#songOpen');
  await page.waitForFunction(() => window.__c64.S.project.tracks[0].notes.length > 5, null, { timeout: 8000 }); await sleep(500);
  check('a copy of an example keeps its name', await A(() => window.__c64.FI.F.name) === 'Rooftop Run', await A(() => window.__c64.FI.F.name));
  const inView = (t) => page.evaluate(t => {
    const g = window.__c64.grid, S = window.__c64.S, [a, b] = g.viewRows(), [lo, hi] = g.viewPitches();
    const near = S.project.tracks[t].notes.filter(n => n.row + n.len > a && n.row < b);
    return { n: near.length, seen: near.filter(n => n.note >= lo && n.note <= hi).length, lo, hi };
  }, t);
  for (const t of [0, 1, 2, 0, 2]) {
    await page.click(`.dtrack[data-t="${t}"]`); await sleep(250);
    const v = await inView(t);
    check(`track ${t + 1}: its notes near this bar are in view`, v.n === 0 || v.seen === v.n, JSON.stringify(v));
  }
  // --- follow while playing: notes of the track stay visible, scrolling is calm
  await page.click('.dtrack[data-t="0"]'); await page.evaluate(() => window.__c64.grid.scrollToRow(0, 0));
  await page.keyboard.press('Space'); await sleep(300);
  let jumps = 0, last = await A(() => window.__c64.grid.sc.scrollTop), unseen = 0, samples = 0;
  for (let i = 0; i < 24; i++) {
    await sleep(250);
    const st = await A(() => window.__c64.grid.sc.scrollTop); if (Math.abs(st - last) > 1) jumps++; last = st;
    const r = await A(() => { const g = window.__c64.grid, S = window.__c64.S, row = S.playRow, [lo, hi] = g.viewPitches(); const n = S.project.tracks[S.track].notes.find(n => row >= n.row && row < n.row + n.len); return n ? n.note >= lo && n.note <= hi : null; });
    if (r !== null) { samples++; if (!r) unseen++; }
  }
  await page.keyboard.press('Space'); await sleep(200);
  check('while playing, the notes sounding on this track stay in view', samples > 3 && unseen <= 1, `samples ${samples} unseen ${unseen}`);
  check('the grid does not jump on every note', jumps <= 8, `vertical moves ${jumps} in 6 s`);
  // --- toggles and focus rings
  const style = id => page.evaluate(id => { const b = document.querySelector(id), c = getComputedStyle(b); return { bg: c.backgroundColor, color: c.color, ring: c.outlineStyle !== 'none' && c.outlineWidth !== '0px', focus: document.activeElement === b }; }, id);
  const off = await style('#btnLoop');
  await page.click('#btnLoop'); await sleep(150);
  const on = await style('#btnLoop');
  check('Loop on looks clearly different from off', on.bg !== off.bg && on.color !== off.color, JSON.stringify({ off, on }));
  check('after a mouse click the button keeps no focus ring', !on.ring && !on.focus, JSON.stringify(on));
  await page.keyboard.press('Space'); await sleep(200);
  check('Space after a click plays and does not press the old button again', await A(() => window.__c64.S.loop === true && window.__c64.S.playing === true));
  await page.keyboard.press('Space'); await sleep(200); await page.click('#btnLoop'); await sleep(100);
  check('Loop off again', await A(() => window.__c64.S.loop === false));
  await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); await sleep(100);
  check('keyboard focus still shows a ring', await page.evaluate(() => { const e = document.activeElement; if (!e || e === document.body) return false; const c = getComputedStyle(e); return c.outlineStyle !== 'none' && c.outlineWidth !== '0px'; }));
  await page.evaluate(() => document.activeElement.blur());
  for (const id of ['#btnFollow', '#btnKbd', '#btnDrumLane', '#toolSelect', '#btnSustain', '#btnKeys', '#chip8580']) {
    const a = await style(id); await page.click(id); await sleep(80); const b = await style(id);
    check(`${id}: on and off are clearly different`, a.bg !== b.bg, JSON.stringify([a.bg, b.bg]));
    await page.click(id); await sleep(50);
  }
  // --- status line returns to the normal tip
  await page.evaluate(() => window.__c64.hint('Hold notes is on: a note keeps sounding.')); await sleep(500);
  check('a message shows', await A(() => /Hold notes/.test(document.querySelector('#hint').textContent)));
  await sleep(6500);
  check('the normal tip comes back after a few seconds', await A(() => /Click in the grid to add a note/.test(document.querySelector('#hint').textContent)), await A(() => document.querySelector('#hint').textContent));
  // --- singular wording
  await page.click('#btnSongs'); await page.click('text=New song'); await sleep(600);
  await page.click('.dtrack[data-t="2"]');
  await page.evaluate(() => { window.__c64.S.project.bpm = 240; });
  await page.click('#dockRec'); await page.waitForFunction(() => window.__c64.S.recording && !window.__c64.S.countIn, null, { timeout: 6000 });
  let k = await keyPos(60); await page.mouse.move(k.x, k.y); await page.mouse.down(); await sleep(300); await page.mouse.up(); await sleep(100); await page.keyboard.press('Space'); await sleep(300);
  const rec = await A(() => document.querySelector('.toast')?.textContent);
  check('one recorded note: singular wording', /Recorded 1 note\. Undo takes it away\./.test(rec), rec);
  await page.evaluate(() => { const g = window.__c64.strip; });
  const bar = await page.evaluate(() => { const s = window.__c64.strip, r = s.cv.getBoundingClientRect(); return { x: r.left + 10, y: r.top + 20 }; });
  await page.mouse.click(bar.x, bar.y); await sleep(100); await page.click('#barRepeat'); await sleep(200);
  const rep = await A(() => document.querySelector('.toast')?.textContent);
  check('one repeated bar: singular wording', /Repeated 1 bar\. It now plays twice in a row\./.test(rep), rep);
  // --- export wording: MB for big files, ~ for the home folder
  await page.evaluate(() => { window.__c64.FI.F.info = { ...window.__c64.FI.F.info, exportsDir: '/Users/someone/Music/Composer 64/Exports' }; });
  await page.click('#btnExport'); await sleep(300);
  check('the export path is short, with ~', await A(() => /Files go to ~\/Music\/Composer 64\/Exports\//.test(document.querySelector('.dlg').textContent)), await A(() => document.querySelector('.dlg p')?.textContent));
  await page.keyboard.press('Escape');
  // --- region: new songs follow the Mac's region, opened songs stay as they are
  for (const [loc, want] of [['en-US', 'ntsc'], ['en-CA', 'ntsc'], ['es-MX', 'ntsc'], ['ja-JP', 'ntsc'], ['en-GB', 'pal'], ['de-DE', 'pal'], ['fr-FR', 'pal'], ['en-AU', 'pal']]) {
    const ctx = await browser.newContext({ locale: loc, viewport: { width: 1280, height: 800 } }); const p2 = await ctx.newPage();
    const s2 = await startServer(); await open(p2, s2);
    const got = await p2.evaluate(() => window.__c64.S.project.region);
    check(`new song in ${loc} is ${want}`, got === want, got);
    if (loc === 'en-US') {   // a song the user set to PAL stays PAL when it is opened again
      await p2.evaluate(() => { window.__c64.S.project.region = 'pal'; window.__c64.FI.saveNow?.(); }); await sleep(300);
      await p2.evaluate(async () => { await window.__c64.FI.saveNow(); });
      await p2.reload(); await p2.waitForFunction(() => window.c64 && window.c64.ready, null, { timeout: 15000 });
      check('an opened song keeps its own TV system', await p2.evaluate(() => window.__c64.S.project.region) === 'pal');
    }
    await ctx.close(); s2.stop();
  }
  { const ctx = await browser.newContext({ locale: 'en-GB', viewport: { width: 1280, height: 800 } }); const p2 = await ctx.newPage(); await p2.addInitScript(() => { window.c64Region = 'US'; });
    const s2 = await startServer(); await open(p2, s2); check('the Mac app can tell the page its region (US gives NTSC)', await p2.evaluate(() => window.__c64.S.project.region) === 'ntsc'); await ctx.close(); s2.stop(); }
  // --- walkthrough opened again while the Chords tab is showing: "Choose a sound" must show the sound list
  await page.click('#sideTabs [data-panel="chords"]'); await page.click('#btnHelp'); await page.click('text=Show the walkthrough again'); await sleep(200);
  for (let i = 0; i < 12 && !/Choose a sound/.test(await A(() => document.querySelector('#tour h3')?.textContent || '')); i++) { await page.click('#tour .nextbtn'); await sleep(80); }
  check('the walkthrough step "Choose a sound" opens the sound list', await A(() => /Choose a sound/.test(document.querySelector('#tour h3')?.textContent || '') && window.__c64.S.panel === 'sound' && /Bright lead/.test(document.querySelector('#sidePanel').textContent)), await A(() => window.__c64.S.panel));
  await page.click('text=Skip walkthrough');
  check('no page errors', errors.length === 0, errors.join(' | '));
} catch (e) { console.log('TEST CRASH', e.stack || e.message); check('test run completed', false, e.message); }
finally { await browser.close(); srv.stop(); }
process.exit(summary() ? 1 : 0);
