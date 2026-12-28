// cli.mjs - command line use of the engine from Node (for c64/export.py and the tests)
//   node cli.mjs compile PROJECT.c64song          -> song JSON on stdout
//   node cli.mjs wav PROJECT.c64song OUT.wav [loops] [fade]
import fs from 'node:fs';
import { compile, importSong } from './compile.js';
import { buildData } from './pack.js';
import { renderSamples, encodeWav } from './engine.js';
import { Runtime } from './runtime.js';

const [cmd, file, out, loops, fade] = process.argv.slice(2);
const project = JSON.parse(fs.readFileSync(file, 'utf8'));
if (cmd === 'compile') {
  process.stdout.write(JSON.stringify(compile(project)));
} else if (cmd === 'pack') {            // a song (tng-sidsong/1) -> packed data
  process.stdout.write(JSON.stringify(buildData([project])));
} else if (cmd === 'import') {          // a song -> project
  process.stdout.write(JSON.stringify(importSong(project)));
} else if (cmd === 'wavsong') {         // a song (tng-sidsong/1): SONG.json OUT.wav seconds region chip [rate]
  const [, , , secs, region, chip, rate] = process.argv.slice(2);
  const fs_ = Number(rate || 44100);
  const rt = new Runtime(fs_);
  rt.setChip(chip || '6581'); rt.setRegion(region || 'pal');
  rt.setData(buildData([project]));
  rt.play(0, null);
  const n = Math.round(Number(secs) * fs_);
  const out = new Float32Array(n), blk = new Float32Array(1024);
  for (let i = 0; i < n; i += blk.length) { rt.render(blk, 0, blk.length); out.set(blk.subarray(0, Math.min(blk.length, n - i)), i); }
  fs.writeFileSync(out_(), Buffer.from(encodeWav(out, fs_)));
  function out_() { return process.argv[4]; }
} else if (cmd === 'wav') {
  const s = await renderSamples(project, { loops: Number(loops || 1), fade: Number(fade || 3), yieldEvery: 0 });
  fs.writeFileSync(out, Buffer.from(encodeWav(s, 44100)));
} else {
  console.error('usage: cli.mjs compile|wav ...');
  process.exit(2);
}
