// Nothing may run off its container: top bar, tool bar, status bar, keyboard bar and every side panel tab and section,
// at every window width from 1100 to 1728. Also: tabs open at their top, toasts stay in the status bar and fit.
import { startServer, launch, open, check, summary, sleep } from './window_lib.mjs';

const WIDTHS = [[1100, 720], [1180, 760], [1280, 800], [1440, 900], [1728, 1117]];
const srv = await startServer();
const { browser, page, errors } = await launch(1280, 800);
// elements in `root` whose box sticks out past the right edge of `box`, or whose text is cut off
const overflow = (rootSel, boxSel) => page.evaluate(([rootSel, boxSel]) => {
  const root = document.querySelector(rootSel), box = document.querySelector(boxSel || rootSel), bad = [];
  const br = box.getBoundingClientRect(), right = br.left + box.clientWidth + 0.5;
  for (const e of [root, ...root.querySelectorAll('*')]) {
    if (e.closest('svg') && e.tagName !== 'svg') continue;
    const cs = getComputedStyle(e); if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    const r = e.getBoundingClientRect(); if (!r.width) continue;
    if (e.closest('details:not([open]) > :not(summary)')) continue;
    if (r.right > right + 1 || r.left < br.left - 1) bad.push(`${e.tagName.toLowerCase()}#${e.id}.${String(e.className).slice(0, 20)} "${(e.textContent || '').trim().slice(0, 30)}" ${Math.round(r.left)}-${Math.round(r.right)} box ${Math.round(br.left)}-${Math.round(right)}`);
    else if (e.scrollWidth > e.clientWidth + 1 && ['visible', 'clip'].indexOf(cs.overflowX) < 0 && cs.textOverflow === 'ellipsis' && e.children.length === 0) bad.push('cut text: ' + (e.textContent || '').trim().slice(0, 40));
  }
  return bad;
}, [rootSel, boxSel]);
try {
  for (const [w, h] of WIDTHS) {
    console.log(`width ${w}`);
    await page.setViewportSize({ width: w, height: h }); await sleep(300);
    if (w === WIDTHS[0][0]) { await open(page, srv); await sleep(500); await page.click('text=Skip walkthrough').catch(() => {}); await sleep(200); }
    for (const [name, sel] of [['top bar', '#topbar'], ['tool bar', '#toolbar'], ['status bar', '#status'], ['keyboard bar', '#dockBar'], ['song strip header', '#stripHead']]) {
      const bad = await overflow(sel);
      check(`${w}: ${name} fits`, bad.length === 0 && await page.evaluate(s => { const e = document.querySelector(s); return e.scrollWidth <= e.clientWidth + 1; }, sel), bad.slice(0, 3).join(' | '));
    }
    check(`${w}: the page does not scroll sideways`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.body.scrollWidth <= innerWidth));
  }
  // side panel: a song with notes and the filter on, every tab, every section open
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.click('#btnSongs'); await page.click('.dtabs [data-t="game"]'); await sleep(400);
  await page.click('#songList .item[data-name="examples/Rooftop Run.c64song"]'); await page.click('#songOpen'); await page.waitForFunction(() => window.__c64.S.project.tracks[0].notes.length > 5, null, { timeout: 8000 }); await sleep(300);
  await page.evaluate(() => { const P = window.__c64.S.project; P.tracks[1].name = 'A very long track name for testing wrap'; });
  for (const [w, h] of WIDTHS) {
    await page.setViewportSize({ width: w, height: h }); await sleep(250);
    for (const tab of ['sound', 'chords', 'song']) {
      await page.click(`#sideTabs [data-panel="${tab}"]`); await sleep(150);
      if (tab === 'sound') {
        await page.evaluate(() => { if (!document.querySelector('#filterOn')) return; });
        if (!await page.evaluate(() => document.querySelector('#filterOn')?.checked)) { await page.evaluate(() => document.querySelector('#filterOn')?.click()); await sleep(200); }
      }
      await page.evaluate(() => document.querySelectorAll('#sidePanel details').forEach(d => d.open = true)); await sleep(100);
      const bad = await overflow('#sidePanel');
      check(`${w}: ${tab} panel stays inside the panel`, bad.length === 0, bad.slice(0, 4).join(' | '));
    }
  }
  // each tab opens at its top
  await page.setViewportSize({ width: 1280, height: 800 }); await sleep(200);
  await page.click('#sideTabs [data-panel="sound"]'); await page.evaluate(() => { document.getElementById('sidePanel').scrollTop = 99999; });
  for (const tab of ['chords', 'song', 'sound']) { await page.click(`#sideTabs [data-panel="${tab}"]`); await sleep(100); check(`tab ${tab} opens at the top`, await page.evaluate(() => document.getElementById('sidePanel').scrollTop === 0)); }
  // toasts: inside the status bar, never over the keys, the pads or the grid, and not cut off
  await page.click('#sideTabs [data-panel="sound"]');
  await page.evaluate(() => window.__c64.live.noteOn(60, 'mouse')); await page.evaluate(() => window.__c64.live.releaseAll());
  await page.evaluate(() => window.__c64.toastTest('Added one bar.')); await sleep(200);
  const t = await page.evaluate(() => { const t = document.querySelector('.toast'); if (!t) return null; const r = t.getBoundingClientRect(), s = document.querySelector('#status').getBoundingClientRect(); const k = document.querySelector('#dock').getBoundingClientRect(); return { inStatus: r.top >= s.top - 1 && r.bottom <= s.bottom + 1, belowDock: r.top >= k.bottom - 1, cut: t.firstChild.scrollWidth > t.firstChild.clientWidth + 1 }; });
  check('a message shows in the status bar below the keyboard', t && t.inStatus && t.belowDock && !t.cut, JSON.stringify(t));
  await page.click('#btnHelp'); await sleep(300);
  check('opening a dialog clears the message', await page.evaluate(() => !document.querySelector('.toast')));
  await page.keyboard.press('Escape');
  // the longest messages fit at 1280
  const msgs = ['Opened a copy named "Boss at the Gate". The example itself is not changed.', 'Song shortened to 12 bars. Notes after that were removed. Undo brings them back.', 'A track plays one note at a time, and another note already sounds here. Shorten it first, or use another track.', 'Recorded 123 notes and 45 drum hits. Undo takes them away.'];
  for (const [w, h] of [[1100, 720], [1280, 800]]) {
    await page.setViewportSize({ width: w, height: h }); await sleep(200);
    for (const m of msgs) {
      await page.evaluate(m => { const box = document.querySelector('#toasts'); window.__c64.toastTest(m); }, m);
      const r = await page.evaluate(() => { const t = document.querySelector('.toast'); return t && { cut: t.firstChild.scrollWidth > t.firstChild.clientWidth + 1, w: t.getBoundingClientRect().width }; });
      check(`${w}: message fits "${m.slice(0, 30)}..."`, r && !r.cut, JSON.stringify(r));
    }
  }
  check('no page errors', errors.length === 0, errors.join(' | '));
} catch (e) { console.log('TEST CRASH', e.message); check('test run completed', false, e.message); }
finally { await browser.close(); srv.stop(); }
process.exit(summary() ? 1 : 0);
