// engine.js - what the window talks to. Compiles the project (compile.js), packs it for the player
// (pack.js) and plays it in an AudioWorklet (worklet.js -> runtime.js -> player.js + sid.js).
//
//   const e = new Engine(); await e.init(audioContext);
//   e.setProject(project);            // any time, also while playing: keeps the position, no click or restart
//   e.play({fromRow: 0, loop: [0, 64] | null}); e.stop(); e.playing
//   e.setMute(track, bool); e.setSolo(track, bool); e.setVolume(0..1); e.setChip("6581"|"8580"); e.setRegion("pal"|"ntsc");
//   e.noteOn(track, midi, instrument, chord); e.noteOff(track);
//   e.onPosition = row => {}; e.onLevels = ([v1, v2, v3]) => {};
//   await e.renderWav(project, {loops: 1, fade: 3}) -> ArrayBuffer
import { compile, limits, presets, emptyProject, importSong } from './compile.js';
import { buildData, instBytes, PackError } from './pack.js';
import { Runtime } from './runtime.js';

export { compile, limits, presets, emptyProject, importSong };

export function projectToData(project) {
  return buildData([compile(project)]);
}

export function encodeWav(samples, rate) {
  const n = samples.length;
  const buf = new ArrayBuffer(44 + n * 2);
  const dv = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, rate, true); dv.setUint32(28, rate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  str(36, 'data'); dv.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    dv.setInt16(44 + i * 2, Math.round(v < 0 ? v * 32768 : v * 32767), true);
  }
  return buf;
}

// Let the page handle clicks and drawing, then carry on. A message, not a timer: macOS slows timers to about one a second
// when the window is behind another app, which would make an export crawl.
function breathe() {
  return new Promise(res => {
    const c = new MessageChannel();
    c.port1.onmessage = () => { c.port1.close(); res(); };
    c.port2.postMessage(0);
  });
}

// Render a project to samples (mono, Float32) at `rate`, faster than real time.
// `yieldEvery` > 0: give the page a breath every that many milliseconds of work.
export async function renderSamples(project, { loops = 1, fade = 3, rate = 44100, chip, region, yieldEvery = 25, onProgress } = {}) {
  const data = projectToData(project);
  const rt = new Runtime(rate);
  rt.setChip(chip || project.chip || '6581');
  rt.setRegion(region || project.region || 'pal');
  rt.setData(data);
  rt.play(0, null);
  const len = data.songs[0].length_rows;
  const out = [];
  const block = new Float32Array(2048);
  let fading = false, fadeLeft = 0, fadeTotal = Math.round(fade * rate);
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  let t0 = now(), total = 0;
  for (;;) {
    rt.render(block, 0, block.length);
    if (!fading && rt.player.ticks - 1 >= len * loops) { fading = true; fadeLeft = fadeTotal; }
    const chunk = new Float32Array(block);
    if (fading) {
      for (let i = 0; i < chunk.length; i++) {
        const k = Math.max(0, fadeLeft - i) / fadeTotal;
        chunk[i] *= k;
      }
      fadeLeft -= chunk.length;
    }
    out.push(chunk);
    total += chunk.length;
    if (fading && fadeLeft <= 0) break;
    if (yieldEvery && now() - t0 > yieldEvery) {
      if (onProgress) onProgress(Math.min(1, (rt.player.ticks) / (len * loops)));
      await breathe();
      t0 = now();
    }
  }
  const all = new Float32Array(total);
  let o = 0;
  for (const c of out) { all.set(c, o); o += c.length; }
  return all;
}

export class Engine {
  constructor() {
    this.playing = false;
    this.onPosition = null;
    this.onLevels = null;
    this.onError = null;
    this.project = null;
    this.error = null;
    this.latency = 0;
    this.chip = '6581';
    this.region = 'pal';
    this.row = 0;
    this._pending = [];
    this.node = null;
  }

  async init(audioContext) {
    this.ctx = audioContext;
    const url = new URL('./worklet.js', import.meta.url);
    await audioContext.audioWorklet.addModule(url.href);
    const node = new AudioWorkletNode(audioContext, 'c64-sid', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
    node.connect(audioContext.destination);
    this.node = node;
    node.port.onmessage = (ev) => this._message(ev.data);
    this._post({ t: 'chip', v: this.chip });
    this._post({ t: 'region', v: this.region });
    if (this.project) this._sendData();
    return this;
  }

  _post(m) { if (this.node) this.node.port.postMessage(m); }

  _message(m) {
    if (m.t === 'pos') {
      this.row = m.row;
      if (m.stopped) this.playing = false;
      const lat = this.ctx ? ((this.ctx.outputLatency || 0) + (this.ctx.baseLatency || 0)) : 0;
      const cb = this.onPosition;
      if (cb) { if (lat > 0.02) setTimeout(() => cb(m.row), lat * 1000); else cb(m.row); }
    } else if (m.t === 'pong') {
      const f = this._pongs && this._pongs.get(m.id);
      if (f) { this._pongs.delete(m.id); f(); }
    } else if (m.t === 'lv') {
      if (this.onLevels) this.onLevels(m.levels);
    }
  }

  _sendData() {
    try {
      const data = projectToData(this.project);
      this.error = null;
      this._post({ t: 'data', data });
    } catch (e) {
      // keep playing the last good version; the window shows limits() to the person
      this.error = e instanceof PackError ? e.message : String(e);
      if (this.onError) this.onError(this.error);
    }
  }

  // resolves when the audio thread has handled everything posted so far (used by tests; the window does not need it)
  sync() {
    if (!this.node) return Promise.resolve();
    this._pongs = this._pongs || new Map();
    const id = (this._pongId = (this._pongId || 0) + 1);
    return new Promise(res => { this._pongs.set(id, res); this._post({ t: 'ping', id }); });
  }

  setProject(project) {
    this.project = project;
    if (project.chip && project.chip !== this.chip) this.setChip(project.chip);
    if (project.region && project.region !== this.region) this.setRegion(project.region);
    this._sendData();
  }

  play(opts = {}) {
    this.playing = true;
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
    this._post({ t: 'play', fromRow: opts.fromRow || 0, loop: opts.loop || null });
  }
  stop() { this.playing = false; this._post({ t: 'stop' }); }
  setMute(track, on) { this._post({ t: 'mute', track, on: !!on }); }
  setSolo(track, on) { this._post({ t: 'solo', track, on: !!on }); }
  setVolume(v) { this._post({ t: 'volume', v: Math.max(0, Math.min(1, v)) }); }
  setChip(chip) { this.chip = chip === '8580' ? '8580' : '6581'; this._post({ t: 'chip', v: this.chip }); }
  setRegion(r) { this.region = r === 'ntsc' ? 'ntsc' : 'pal'; this._post({ t: 'region', v: this.region }); }

  // try a sound or play live; instrument = an instrument object (preset or from the project), or its id in the project
  noteOn(track, midi, instrument, chord) {
    let inst = instrument;
    if (typeof inst === 'string') inst = (this.project && this.project.instruments && this.project.instruments[inst]) || presets()[inst] || presets().lead;
    if (!inst) inst = presets().lead;
    const ch = chord && chord.length > 1 ? Array.from(new Set(chord)).sort((a, b) => a - b).slice(0, 4) : null;
    this._post({ t: 'noteOn', track, midi: Math.round(midi), inst: instBytes(inst), chord: ch });
  }
  noteOff(track) { this._post({ t: 'noteOff', track }); }

  async renderWav(project, opts = {}) {
    const rate = opts.rate || 44100;
    const s = await renderSamples(project || this.project, Object.assign({ chip: this.chip, region: this.region }, opts, { rate }));
    return encodeWav(s, rate);
  }
}
