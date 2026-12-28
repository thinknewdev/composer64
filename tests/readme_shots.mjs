// (chords and sound are then cropped to the side panel.) Takes the pictures used in README.md, with the example songs, into docs/media/.   node tests/readme_shots.mjs
import path from 'node:path';
import { startServer, launch, open, sleep, ROOT } from './window_lib.mjs';
const out = path.join(ROOT, 'docs', 'media');
const srv = await startServer(); const { browser, page } = await launch(1440, 900);
const shot = async n => { await sleep(350); await page.evaluate(() => document.getElementById('toasts').replaceChildren()); await page.screenshot({ path: path.join(out, n + '.png') }); };
const example = async name => { await page.click('#btnSongs'); await page.click('.dtabs [data-t="game"]'); await page.click(`#songList .item[data-name="examples/${name}.c64song"]`); await page.click('#songOpen'); await page.waitForFunction(n => window.__c64.FI.F.name.startsWith(n), name); await sleep(800); };
try {
  await open(page, srv); await sleep(700); await page.click('text=Skip walkthrough');
  await page.click('#btnSongs'); await page.click('.dtabs [data-t="game"]'); await sleep(400); await shot('songs'); await page.keyboard.press('Escape');
  await example('Rooftop Run');
  await page.click('.slabel[data-track="2"]'); await page.keyboard.press('Space'); await sleep(6500); await shot('playing'); await page.keyboard.press('Space');
  await page.keyboard.press('Home'); await page.click('.slabel[data-track="1"]'); await page.click('#sideTabs [data-panel="chords"]'); await shot('chords');
  await page.click('#sideTabs [data-panel="sound"]'); await page.evaluate(() => document.querySelector('#shape')?.scrollIntoView()); await shot('sound');
  await page.click('#btnExport'); await page.evaluate(() => { const p = [...document.querySelectorAll('.dlg p')].find(p => p.textContent.startsWith('Files go to')); p.textContent = 'Files go to ~/Music/Composer 64/Exports/Rooftop Run'; }); await shot('export');
} finally { await browser.close(); srv.stop(); }
