// Shared helpers for the window tests: start the helper on temp folders, launch headless Chrome (muted).
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
export const { chromium } = require('playwright');
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PY = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
export const HELPER = process.env.COMPOSER64_HELPER || '';   // test a finished build instead of server.py
export const SHOTS = process.env.SHOTS || tmpdir();

export async function startServer(opts = {}) {
  const dir = opts.dir || mkdtempSync(path.join(tmpdir(), 'c64win-'));
  const infoFile = path.join(dir, 'info.json');
  const args = [...(HELPER ? [] : [path.join(ROOT, 'server.py')]), '--parent-pid', String(process.pid), '--songs-dir', opts.songs || path.join(dir, 'Songs'), '--data-dir', path.join(dir, 'Data')];
  const proc = spawn(HELPER || PY, args, { env: { ...process.env, COMPOSER64_NO_OPEN: '1', COMPOSER64_NO_GAMES: '1', COMPOSER64_TEST_INFO: infoFile, ...(opts.env || {}) }, stdio: ['ignore', 'pipe', 'pipe'] });
  const info = await new Promise((res, rej) => {
    proc.stdout.resume(); proc.stderr.resume();
    const poll = setInterval(() => { if (existsSync(infoFile)) { clearInterval(poll); const i = JSON.parse(readFileSync(infoFile, 'utf8')); rmSync(infoFile); res(i); } }, 50);
    proc.on('exit', c => rej(new Error('server exited ' + c))); setTimeout(() => { clearInterval(poll); rej(new Error('server start timeout')); }, 30000);
  });
  return { proc, dir, ...info, stop() { try { proc.kill('SIGTERM'); } catch (e) {} if (!opts.dir) setTimeout(() => { try { rmSync(dir, { recursive: true, force: true }); } catch (e) {} }, 800); } };
}
export async function launch(w = 1280, h = 800) {
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome', headless: true, args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream'] });
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  return { browser, ctx, page, errors };
}
export async function open(page, srv) {
  await page.goto(srv.url);
  await page.waitForFunction(() => window.c64 && window.c64.ready, null, { timeout: 15000 });
}
export const sleep = ms => new Promise(r => setTimeout(r, ms));
let fails = 0, passes = 0;
export function check(name, ok, detail = '') { if (ok) { passes++; console.log('  ok   ' + name); } else { fails++; console.log('  FAIL ' + name + (detail ? '  -> ' + detail : '')); } }
export const summary = () => { console.log(`\n${passes} passed, ${fails} failed`); return fails; };
