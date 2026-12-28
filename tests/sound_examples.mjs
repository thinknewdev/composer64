// The sound you hear in the window is made by a JavaScript copy of the C64 player. This proves the copy is exact: each example song is
// compiled, assembled with 64tass, and the real 6502 player runs next to the JavaScript one. Every write to the SID chip is compared,
// in order, frame by frame, for two times through the song, on PAL and NTSC.        node tests/sound_examples.mjs    (needs 64tass, python3)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CPU } from './sound_cpu6502.mjs';
import { compile } from '../web/engine/compile.js';
import { buildData } from '../web/engine/pack.js';
import { MusicPlayer } from '../web/engine/player.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PY = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c64ex-'));
let frames = 0, writes = 0, bad = 0;

function js(data, ntsc) {
  const out = []; let cur = []; const p = new MusicPlayer(data, (r, v) => cur.push(r + ':' + v));
  p.init(ntsc ? 1 : 0, ntsc); p.play(0); out.push(cur);
  for (let extra = -1; ;) { cur = []; p.tick(); out.push(cur); if (p.mus_loops >= 2 && extra < 0) extra = 30; if (extra >= 0 && extra-- === 0) return out; }
}
function c64(bin, ntsc, n) {
  let cur = []; const out = [], cpu = new CPU((a, v) => { if (a >= 0xd400 && a <= 0xd418) cur.push((a - 0xd400) + ':' + v); });
  cpu.mem.set(bin, 0x1000); cpu.mem[0x02a6] = ntsc ? 0 : 1; cpu.a = 0; cpu.call(0x1000); out.push(cur);
  for (let f = 1; f < n; f++) { cur = []; cpu.call(0x1003); out.push(cur); }
  return out;
}
try {
  for (const f of fs.readdirSync(path.join(ROOT, 'examples')).filter(f => f.endsWith('.c64song'))) {
    const song = compile(JSON.parse(fs.readFileSync(path.join(ROOT, 'examples', f), 'utf8')));
    fs.writeFileSync(path.join(tmp, 's.json'), JSON.stringify(song));
    execFileSync(PY, ['-c', "import sys,json; sys.path.insert(0, sys.argv[1]); import export; export.export(json.load(open(sys.argv[2], encoding='utf-8')), sys.argv[3], 's', ['bin'])", path.join(ROOT, 'c64'), path.join(tmp, 's.json'), tmp], { stdio: 'inherit' });
    const bin = fs.readFileSync(path.join(tmp, 's.bin')).subarray(2), data = buildData([song]);
    for (const ntsc of [false, true]) {
      const a = js(data, ntsc), b = c64(bin, ntsc, a.length); let d = 0;
      a.forEach((w, i) => { frames++; writes += w.length; if (w.join() !== b[i].join()) d++; }); bad += d;
      console.log(`  ${d ? 'FAIL' : 'ok  '} ${f.replace('.c64song', '')}, ${ntsc ? 'NTSC' : 'PAL'}: ${a.length} frames, ${d} differ`);
    }
  }
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
console.log(`${frames} frames and ${writes} SID writes compared, ${bad} frames differ`);
process.exit(bad || !writes ? 1 : 0);
