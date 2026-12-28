// runtime.js - everything that makes sound, with no browser parts: the SID chip, the music player,
// seeking, live edits, mute / solo, notes played live. Used by the audio worklet (worklet.js) and
// by the offline renderer and the tests (the same code, so "bounce to WAV" sounds like the speakers).
import { SidSynth } from './sid.js';
import { MusicPlayer } from './player.js';

const VOICE_ORDER = [5, 6, 2, 3, 0, 1, 4];      // ADSR first, gate last: no accidental retrigger

export function liveData(track, ib, chord, midi) {
  const chords = [[0]];
  let ci = 0;
  if (chord && chord.length > 1) { chords.push(chord.slice(0, 4)); ci = 1; }
  const idx = Math.max(0, Math.min(94, midi - 12));
  const orders = [null, null, null];
  orders[track] = [0];
  return {
    songs: [{ title: 'live', s50: 1, s60: 1, orders, vmask: 1 << track, fcut: 0, fres: 0, fmode: 0, fswp: 0, fdep: 0, loop_pos: 0, length_rows: 1 << 30 }],
    insts: [['live', ib]], chords, patterns: [[0xc0, 0xe0 | ci, 0x80 + 63, idx + 1, 0]],
  };
}

export class Runtime {
  constructor(sampleRate, post) {
    this.fs = sampleRate;
    this.post = post || (() => {});
    this.synth = new SidSynth(sampleRate, { model: '6581', region: 'pal' });
    this.region = 'pal';
    this.data = null;
    this.player = null;
    this.playing = false;
    this.loop = null;
    this.row = -1;
    this.sinceRow = 0;                    // frames played since the current row started
    this.shadow = new Uint8Array(25);
    this.live = [null, null, null];
    this.liveRel = new Int32Array(3);
    this.liveOn = new Uint8Array(3);
    this.mute = [false, false, false];
    this.solo = [false, false, false];
    this.volume = 1;
    this.samples = 0;
    this.levelEvery = Math.round(sampleRate / 30);
    this.nextLevel = this.levelEvery;
    this.synth.write(24, 0x0f);
    this.route = (reg, val) => {
      this.shadow[reg] = val;
      if (reg < 21 && this.liveOn[(reg / 7) | 0]) return;
      this.synth.write(reg, val);
    };
    this.onFrame = () => this.frame();
    this.updateGains();
  }

  get rate() { return this.region === 'ntsc' ? 1 : 0; }
  get length() { return this.data ? this.data.songs[0].length_rows : 0; }

  // ---------------------------------------------------------------- settings
  setChip(m) { this.synth.setModel(m); }
  setRegion(r) {
    r = r === 'ntsc' ? 'ntsc' : 'pal';
    if (r === this.region) return;
    this.region = r;
    this.synth.setRegion(r);
    if (this.data && this.playing) this.reseek(this.currentRow());
    else if (this.data) this.player = null;
  }
  setVolume(v) { this.volume = v; this.synth.gain = this.synth.masterGain * v; }
  setMute(t, on) { this.mute[t] = !!on; this.updateGains(); }
  setSolo(t, on) { this.solo[t] = !!on; this.updateGains(); }
  updateGains() {
    const anySolo = this.solo.some(x => x);
    for (let v = 0; v < 3; v++) {
      const audible = anySolo ? this.solo[v] : !this.mute[v];
      this.synth.gainTo[v] = (audible || this.liveOn[v]) ? 1 : 0;
    }
  }

  // ---------------------------------------------------------------- the song
  // Replace the song data. While playing this keeps the position (row and place inside the row):
  // the new data is played silently up to the same row and its register state is applied.
  setData(data) {
    const was = this.data;
    this.data = data;
    if (!this.playing || !this.player || !was) { this.player = null; return; }
    const old = this.player;
    const len = data.songs[0].length_rows;
    let r = old.ticks > 0 ? (old.ticks - 1) % was.songs[0].length_rows : 0;
    if (r >= len) r = 0;
    const a = was.songs[0], b = data.songs[0];
    if (a.s50 === b.s50 && a.s60 === b.s60 && r === (old.ticks > 0 ? (old.ticks - 1) % a.length_rows : 0)) {
      // same speed: replay the new song to the same row and then the same number of frames, so every running counter
      // (vibrato, pulse sweep, arpeggio, filter sweep) is exactly where it would be
      this.reseek(r, undefined, this.sinceRow);
    } else this.reseek(r, old.mus_acc);       // the speed changed: keep the place inside the row
  }

  currentRow() {
    const p = this.player;
    if (!p || !p.ticks) return 0;
    return (p.ticks - 1) % this.length;
  }

  // silent fast-forward: a fresh player run until row `row` has started (accKeep set) or until the
  // next call starts it (accKeep undefined). Returns the player and the registers it wrote.
  fastForward(row, accKeep, extra) {
    const regs = new Uint8Array(25), set = new Uint8Array(25);
    const p = new MusicPlayer(this.data, (r, v) => { regs[r] = v; set[r] = 1; });
    p.init(this.rate, this.region === 'ntsc');
    p.play(0);
    const target = (accKeep === undefined && extra === undefined) ? row : row + 1;
    let guard = 0;
    while (p.ticks < target && guard++ < 50000000) p.tick();
    if (extra !== undefined) { for (let i = 0; i < extra; i++) p.tick(); }
    else if (accKeep === undefined) { if (row > 0) p.mus_acc = (0x10000 - p.mus_spd) & 0xffff; }
    else p.mus_acc = accKeep;
    return { p, regs, set };
  }

  reseek(row, accKeep, extra) {
    const { p, regs, set } = this.fastForward(row, accKeep, extra);
    this.sinceRow = extra || 0;
    p.out = this.route;
    this.player = p;
    this.applyRegs(regs, set);
  }

  applyRegs(regs, set) {
    for (let v = 0; v < 3; v++) {
      if (this.liveOn[v]) { for (let k = 0; k < 7; k++) if (set[v * 7 + k]) this.shadow[v * 7 + k] = regs[v * 7 + k]; continue; }
      for (const k of VOICE_ORDER) { const r = v * 7 + k; if (set[r]) this.route(r, regs[r]); }
    }
    for (let r = 21; r < 25; r++) if (set[r]) this.route(r, regs[r]);
  }

  play(fromRow = 0, loop = null) {
    if (!this.data) return;
    this.loop = loop && loop.length === 2 ? [loop[0], loop[1]] : null;
    const len = this.length;
    let row = Math.max(0, Math.min(len - 1, Math.round(fromRow || 0)));
    this.playing = true;
    if (row === 0) {
      const p = new MusicPlayer(this.data, this.route);
      p.init(this.rate, this.region === 'ntsc');
      p.play(0);
      this.player = p;
      this.sinceRow = 0;
    } else {
      const { p, regs, set } = this.fastForward(row);
      p.out = this.route;
      this.player = p;
      this.applyRegs(regs, set);
      this.sinceRow = 0;
    }
    this.row = -1;
  }

  stop() {
    if (this.player && this.playing) this.player.stop();
    this.playing = false;
    this.row = -1;
    this.post({ t: 'pos', row: 0, stopped: true });
  }

  // ---------------------------------------------------------------- live notes
  noteOn(track, midi, ib, chord) {
    const d = liveData(track, ib, chord, midi);
    const p = new MusicPlayer(d, (r, v) => {
      if (r >= track * 7 && r < track * 7 + 7) this.synth.write(r, v);
    });
    p.init(this.rate, this.region === 'ntsc');
    p.play(0);
    this.live[track] = p;
    this.liveOn[track] = 1;
    this.liveRel[track] = 0;
    this.updateGains();
  }
  noteOff(track) {
    const p = this.live[track];
    if (!p) return;
    p.mv_gate[track] &= 0xfe;
    this.liveRel[track] = 1;
  }
  handBack(track) {
    this.live[track] = null;
    this.liveOn[track] = 0;
    this.liveRel[track] = 0;
    // give the voice back to the song: what the song player wrote last (ADSR first, gate last)
    for (const k of VOICE_ORDER) { const r = track * 7 + k; this.synth.write(r, this.shadow[r]); }
    this.updateGains();
  }

  // ---------------------------------------------------------------- frames
  frame() {
    if (this.playing && this.player) {
      const before = this.player.ticks;
      this.player.tick();
      if (this.player.ticks !== before) this.sinceRow = 0; else this.sinceRow++;
      const len = this.length;
      if (this.player.ticks > 0) {
        const row = (this.player.ticks - 1) % len;
        if (this.loop && row >= this.loop[1] && row < len) {
          this.reseek(this.loop[0]);
          this.row = this.loop[0];
          this.post({ t: 'pos', row: this.row });
        } else if (row !== this.row) { this.row = row; this.post({ t: 'pos', row }); }
      }
    }
    for (let v = 0; v < 3; v++) {
      const p = this.live[v];
      if (!p) continue;
      p.tick();
      if (this.liveRel[v] && ++this.liveRel[v] > 3 && (this.synth.silent(v) || this.liveRel[v] > 30)) this.handBack(v);
    }
  }

  idle() {
    if (this.playing) return false;
    for (let v = 0; v < 3; v++) if (this.live[v] || this.synth.level(v) !== 0) return false;
    return true;
  }

  render(out, off, count) {
    if (this.idle()) {
      for (let i = 0; i < count; i++) out[off + i] = 0;
      this.synth.cyc += 0;
    } else this.synth.process(out, off, count, this.onFrame);
    this.samples += count;
    if (this.samples >= this.nextLevel) {
      this.nextLevel = this.samples + this.levelEvery;
      const s = this.synth;
      this.post({ t: 'lv', levels: [s.level(0) / 255 * s.gainTo[0], s.level(1) / 255 * s.gainTo[1], s.level(2) / 255 * s.gainTo[2]] });
    }
  }
}
