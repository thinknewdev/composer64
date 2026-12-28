// End-to-end check: writes a small song the way a person would, with real mouse and key events.
import { tmpdir } from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, launch, open, sleep, check, summary, ROOT } from './window_lib.mjs';

const SHOTS = process.env.SHOTS || '';
const srv = await startServer();
const { browser, page, errors } = await launch(1280, 800);
const st = () => page.evaluate(() => ({ notes: window.__c64.S.project.tracks.map(t => t.notes.map(n => ({ ...n }))), hits: window.__c64.S.project.drums.hits.map(h => ({ ...h })), sel: window.__c64.S.sel.size, bars: window.__c64.S.project.bars, bpm: window.__c64.S.project.bpm, track: window.__c64.S.track, playing: window.__c64.S.playing, inst: window.__c64.S.project.tracks.map(t => t.inst), chord: window.__c64.S.project.tracks.map(t => t.chord), cursor: window.__c64.S.cursor, loop: window.__c64.S.loop, dirty: window.__c64.S.file.dirty }));
// screen position of a grid cell centre
const cell = (row, pitch, len = 1) => page.evaluate(([row, pitch, len]) => { const g = window.__c64.grid, r = g.sc.getBoundingClientRect(); const y0 = g.Y(pitch); if (y0 < 40 || y0 > g.notesBottom - 20) g.scrollToPitch(pitch); const x0 = g.X(row); if (x0 < 90 || x0 > g.w - 80) g.scrollToRow(row, .3); return new Promise(res => requestAnimationFrame(() => res({ x: r.left + g.X(row) + g.zoomPx(len) / 2, y: r.top + g.Y(pitch) + 8 }))); }, [row, pitch, len]);
const kbKey = midi => page.evaluate(m => { const k = window.__c64.kb, r = k.cv.getBoundingClientRect(), key = k.keyList().find(x => x.midi === m); return { x: r.left + key.x + key.w / 2, y: r.top + (key.black ? k.h * .3 : k.h * .8) }; }, midi);
const skipTour = async () => { await page.click('text=Skip walkthrough'); await sleep(150); };
const heldNow = () => page.evaluate(() => [...window.__c64.live.heldSet()]);

try {
  await open(page, srv);
  await sleep(700);
  console.log('first run');
  check('walkthrough shows on first run', await page.isVisible('#tour .card'));
  check('walkthrough starts with the keyboard', (await page.textContent('#tour .card h3')).includes('Welcome'));
  // add helper to Grid for tests: pixel width of n rows
  await page.evaluate(() => { window.__c64.grid.zoomPx = n => n * window.__c64.S.zoom; });
  await skipTour();
  check('walkthrough skip closes it', !(await page.isVisible('#tour .card')));

  console.log('note grid');
  let p = await cell(0, 60); await page.mouse.click(p.x, p.y);
  let s = await st();
  check('click adds one note on the edited track', s.notes[2].length === 1 && s.notes[2][0].note === 60 && s.notes[2][0].row === 0, JSON.stringify(s.notes[2]));
  check('new note is one snap long (1/8 = 2 rows)', s.notes[2][0].len === 2);
  check('new note is not selected', s.sel === 0);
  // second note via drag to set length
  p = await cell(4, 62); await page.mouse.move(p.x - 8, p.y); await page.mouse.down(); await page.mouse.move(p.x + 50, p.y, { steps: 5 }); await page.mouse.up();
  s = await st(); const n2 = s.notes[2].find(n => n.row === 4);
  check('drag on empty space sets the new note length', n2 && n2.len >= 3, JSON.stringify(n2));
  // click on existing note selects, does not add
  p = await cell(0, 60); await page.mouse.click(p.x, p.y); s = await st();
  check('click on a note selects it and adds nothing', s.sel === 1 && s.notes[2].length === 2);
  // click on empty with selection: only deselects
  p = await cell(20, 64); await page.mouse.click(p.x, p.y); s = await st();
  check('click on empty space with a selection only clears the selection', s.sel === 0 && s.notes[2].length === 2);
  await page.mouse.click(p.x, p.y); s = await st();
  check('second click adds the note', s.notes[2].length === 3);
  // move a note: drag note at row 4 pitch 62 to row 8 pitch 65
  const a = await cell(4, 62, 1); const b = await cell(8, 65, 1);
  await page.mouse.move(a.x - 4, a.y); await page.mouse.down(); await page.mouse.move(b.x - 4, b.y, { steps: 8 }); await page.mouse.up();
  s = await st(); const mv = s.notes[2].find(n => n.row === 8);
  check('dragging moves a note by whole grid steps and semitones', mv && mv.note === 65, JSON.stringify(s.notes[2]));
  check('moved note keeps its length', mv && mv.len >= 3);
  // resize by right edge
  const mvLen = mv.len; const e0 = await cell(8, 65, mvLen); const edgeX = e0.x + (mvLen * 22) / 2 - 3;
  await page.mouse.move(edgeX, e0.y); await page.mouse.down(); await page.mouse.move(edgeX + 44, e0.y, { steps: 5 }); await page.mouse.up();
  s = await st(); const rz = s.notes[2].find(n => n.row === 8);
  check('dragging the right edge changes the length', rz && rz.len === mvLen + 2, JSON.stringify(rz));
  // right click deletes
  const d0 = await cell(20, 64); await page.mouse.click(d0.x, d0.y, { button: 'right' }); s = await st();
  check('right-click deletes a note', s.notes[2].length === 2, JSON.stringify(s.notes[2]));
  // undo / redo
  console.log('   undo label before:', await page.evaluate(() => window.__c64.undoLabel()));
  await page.keyboard.press('Meta+z'); s = await st();
  check('Cmd+Z undoes the delete', s.notes[2].length === 3, JSON.stringify(s.notes[2]) + ' undo=' + await page.evaluate(() => window.__c64.S.file.dirty));
  await page.keyboard.press('Meta+Shift+z'); s = await st();
  check('Shift+Cmd+Z redoes it', s.notes[2].length === 2);
  await page.keyboard.press('Meta+z');
  // overlap: drawing a note on top never silently overlaps
  s = await st();
  check('notes in a track never overlap', s.notes[2].every((n, i, arr) => i === 0 || arr[i - 1].row + arr[i - 1].len <= n.row));
  // box select + delete + arrows
  await page.click('#toolSelect');
  const t0 = await cell(0, 66), t1 = await cell(22, 59);
  await page.mouse.move(t0.x - 8, t0.y - 8); await page.mouse.down(); await page.mouse.move(t1.x + 60, t1.y + 40, { steps: 6 }); await page.mouse.up();
  s = await st(); check('box select picks the notes inside', s.sel === 3, 'sel=' + s.sel);
  await page.keyboard.press('ArrowUp'); await page.keyboard.press('Shift+ArrowUp'); s = await st();
  check('arrow keys move by semitone and octave', s.notes[2].some(n => n.note === 60 + 1 + 12) , JSON.stringify(s.notes[2]));
  await page.keyboard.press('Shift+ArrowDown'); await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Meta+c'); await page.evaluate(() => { window.__c64.S.cursor = 40; }); await page.keyboard.press('Meta+v'); s = await st();
  check('copy and paste at the marker', s.notes[2].length === 6, 'n=' + s.notes[2].length);
  await page.keyboard.press('Delete'); s = await st();
  check('Delete removes selected notes', s.notes[2].length === 3);
  await page.click('#toolPencil');

  console.log('drums');
  await page.evaluate(() => document.getElementById('btnDrumLane').click());   // show the drum rows
  await sleep(100);
  const dpos = (row, k) => page.evaluate(([row, k]) => { const g = window.__c64.grid, r = g.sc.getBoundingClientRect(); return { x: r.left + g.X(row) + 6, y: r.top + g.notesBottom + 3 + k * 24 + 12 }; }, [row, k]);
  for (const [row, k] of [[0, 0], [4, 1], [2, 2], [6, 2]]) { const q = await dpos(row, k); await page.mouse.click(q.x, q.y); }
  s = await st(); check('clicking the drum rows adds kick, snare and hat hits', s.hits.length === 4 && s.hits.some(h => h.kind === 'kick' && h.row === 0) && s.hits.some(h => h.kind === 'snare' && h.row === 4));
  let q = await dpos(2, 2); await page.mouse.click(q.x, q.y); s = await st();
  check('clicking a hit again removes it', s.hits.length === 3);
  q = await dpos(8, 2); await page.mouse.move(q.x, q.y); await page.mouse.down(); const q2 = await dpos(14, 2); await page.mouse.move(q2.x, q2.y, { steps: 6 }); await page.mouse.up();
  s = await st(); check('dragging paints a run of hits', s.hits.filter(h => h.kind === 'hat').length >= 5, JSON.stringify(s.hits.filter(h => h.kind === 'hat')));

  console.log('sounds and chords');
  await page.click('[data-preset="bell"]'); s = await st();
  check('picking a sound sets the track sound', s.inst[2] === 'bell', JSON.stringify(s.inst));
  await page.click('#strip-none', { timeout: 100 }).catch(() => {});
  await page.click('.slabel[data-track="1"]'); s = await st(); check('clicking a track name edits that track', s.track === 1);
  await page.click('#sideTabs [data-panel="chords"]'); await page.click('[data-chord="minor"]'); s = await st();
  check('chord choice is set for new notes on the track', JSON.stringify(s.chord[1]) === '[0,3,7]');
  p = await cell(0, 57); await page.mouse.click(p.x, p.y); s = await st();
  check('a chord note carries its chord', s.notes[1].length === 1 && JSON.stringify(s.notes[1][0].chord) === '[0,3,7]');
  await page.click('.slabel[data-track="2"]');

  console.log('song strip');
  const stripBar = async b => page.evaluate(b => { const st = window.__c64.strip, r = st.cv.getBoundingClientRect(); return { x: r.left + (b + .5) * st.barW, y: r.top + 50 }; }, b);
  let sb = await stripBar(0), sb2 = await stripBar(1);
  await page.mouse.move(sb.x, sb.y); await page.mouse.down(); await page.mouse.move(sb2.x, sb2.y, { steps: 4 }); await page.mouse.up();
  const sel = await page.evaluate(() => window.__c64.S.barSel); check('dragging across the strip selects bars', sel && sel.a === 0 && sel.b === 1, JSON.stringify(sel));
  await page.click('#barRepeat'); s = await st(); check('Repeat inserts a copy right after and lengthens the song', s.bars === 18);
  await page.click('#barDelete'); s = await st(); check('Delete removes the selected bars', s.bars === 16);
  sb = await stripBar(0); await page.mouse.click(sb.x, sb.y);
  await page.click('#barInsert'); s = await st(); check('Insert adds empty bars before the selected one', s.bars === 17);
  await page.keyboard.press('Meta+z'); await page.keyboard.press('Meta+z'); await page.keyboard.press('Meta+z'); s = await st();
  check('undo walks back through the bar operations', s.bars === 16);

  await page.screenshot({ path: tmpdir() + '/e2e1.png' });
  console.log('errors:', errors);
  check('no page errors so far', errors.length === 0, errors.join(' | '));
} catch (e) { console.log('TEST CRASH', e); check('test run completed', false, e.message); await page.screenshot({ path: tmpdir() + '/crash.png' }); }
finally { await browser.close(); srv.stop(); }
process.exit(summary() ? 1 : 0);
