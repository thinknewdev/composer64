// sid.js - the SID chip (MOS 6581 / 8580) as software, and the way down to audio samples.
//
//  * 3 oscillators at the chip's own clock (985248 Hz PAL, 1022727 Hz NTSC): 24-bit phase accumulator,
//    sawtooth / triangle / pulse (12-bit width) / 23-bit noise shift register clocked by phase bit 19,
//    hard sync and ring modulation, TEST bit. Combined waveforms are approximated by AND-ing the
//    waveforms (the real chip's combined waves are measured tables that this file does not contain).
//  * the real envelope generator: 15-bit rate counter with the "ADSR delay bug", the exponential
//    decay counter (period 1,2,4,8,16,30 by level), attack linear, hold at zero.
//  * a state-variable filter (low / band / high pass, resonance) run at the chip clock, with a
//    cutoff curve per chip model (6581: strongly bent, 8580: nearly straight), volume, voice 3 off.
//  * output: 72-tap Kaiser FIR /8 at the clock rate, then a 150-tap Kaiser sinc to any sample rate
//    (table with linear interpolation). Nothing above ~0.46 x the sample rate gets through, so no
//    aliasing whistle.
// No memory is allocated after the constructor: everything lives in typed arrays.

export const CLOCKS = { pal: 985248, ntsc: 1022727 };
export const CYCLES_PER_FRAME = { pal: 19656, ntsc: 17095 };   // 312 x 63, 263 x 65

const RATE_PERIOD = new Int32Array([9, 32, 63, 95, 149, 220, 267, 313, 392, 977, 1954, 3126, 3907, 11720, 19532, 31251]);
const ATTACK = 0, DECAY = 1, RELEASE = 2;

// Filter cutoff in Hz for the 11-bit FC value, fitted to what vsid (reSID) does with white noise
// (tests/sound_filter.py, a 98 Hz sawtooth through the filter): the 6581 stays low and climbs steeply, the 8580 is straight.
const CURVES = {
  '6581': [[0, 250], [128, 420], [192, 700], [256, 1050], [384, 1700], [512, 2460], [640, 3500], [768, 4800], [896, 6000],
    [1024, 6900], [1152, 8000], [1280, 9700], [1536, 13300], [1792, 17000], [2047, 21000]],
  '8580': [[0, 20], [2047, 18470]],
};
// resonance: 1/Q for res 0..15 (Q measured on vsid at FC 1024)
function qTable(model) {
  const t = new Float64Array(16);
  for (let r = 0; r < 16; r++) {
    const Q = model === '6581' ? 0.9 * Math.exp(0.0777 * r) : 0.707 * Math.exp(0.0924 * r);
    t[r] = 1 / Q;
  }
  return t;
}
function interpCurve(pts, x) {
  if (x <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (x <= pts[i][0]) {
      const a = pts[i - 1], b = pts[i];
      return a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0]);
    }
  }
  return pts[pts.length - 1][1];
}

function bessel0(x) {
  let s = 1, t = 1;
  for (let k = 1; k < 40; k++) { t *= (x / (2 * k)) * (x / (2 * k)); s += t; if (t < 1e-12 * s) break; }
  return s;
}
function kaiser(x, half, beta) {   // x in [-half, half]
  const r = x / half;
  if (r <= -1 || r >= 1) return 0;
  return bessel0(beta * Math.sqrt(1 - r * r)) / bessel0(beta);
}
const sinc = (x) => (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x));

// overall level: calibrated so that the loudness of whole songs equals vsid's (tests/sound_vsid.py)
const MASTER = 0.133;
// vsid's 6581 filter output is 2.4 dB below the unfiltered path; the 8580 matches it
const FGAIN_6581 = 0.76;
// vsid plays the 8580 about 1.7 dB quieter than the 6581 (a lower-level mix in the chip itself)
const GAIN_8580 = 0.81;
// the chip's output stage rolls the top off: measured on vsid as a one-pole low pass at about 13.5 kHz
const EXT_LP_HZ = 13500;
const N1 = 72, DEC = 8;
const SUBS = 64;

export class SidSynth {
  constructor(sampleRate = 48000, opts = {}) {
    this.fs = sampleRate;
    this.model = opts.model || '6581';
    this.region = opts.region || 'pal';
    this.masterGain = opts.gain || MASTER;
    this.gain = this.masterGain;
    // voice state
    this.acc = new Int32Array(3); this.freq = new Int32Array(3); this.pw = new Int32Array(3);
    this.ctl = new Int32Array(3); this.shift = new Int32Array(3);
    this.wsel = new Int32Array(3); this.testb = new Int32Array(3); this.syncb = new Int32Array(3); this.ringb = new Int32Array(3);
    this.rise = new Int32Array(3);
    this.eState = new Int32Array(3); this.eRate = new Int32Array(3); this.eRateCnt = new Int32Array(3);
    this.eExp = new Int32Array(3); this.eExpPer = new Int32Array(3); this.eLevel = new Int32Array(3); this.eHold = new Int32Array(3);
    this.eA = new Int32Array(3); this.eD = new Int32Array(3); this.eS = new Int32Array(3); this.eR = new Int32Array(3);
    this.gate = new Int32Array(3);
    this.gainNow = new Float64Array([1, 1, 1]); this.gainTo = new Float64Array([1, 1, 1]);
    this.regs = new Uint8Array(32);
    // filter
    this.fc = 0; this.res = 0; this.route = 0; this.fmode = 0; this.vol = 0; this.off3 = 0;
    this.vlp = 0; this.vbp = 0; this.vhp = 0; this.w0 = 0.01; this.q = 1;
    this.cutHz = new Float64Array(2048);
    // stage 1
    this.h1 = new Float64Array(N1); this.hist = new Float64Array(256); this.hpos = 0; this.phase = 0;
    // stage 2 / stream
    this.y1 = new Float32Array(8192); this.y1n = 0;
    this.t = 0;                         // read position in y1 samples
    this.dc = 0; this.dcPrev = 0; this.ext = 0;
    this.cyc = 0; this.nextFrame = 0;
    this.qt = qTable(this.model);
    this.setModel(this.model);
    this.setRegion(this.region, true);
    this.reset();
  }

  setModel(m) {
    this.model = m === '8580' ? '8580' : '6581';
    const pts = CURVES[this.model];
    for (let i = 0; i < 2048; i++) this.cutHz[i] = interpCurve(pts, i);
    this.qt = qTable(this.model);
    this.fgain = this.model === '6581' ? FGAIN_6581 : 1;
    if (this.clock) this.updateFilter();
  }
  setRegion(r, init) {
    this.region = r === 'ntsc' ? 'ntsc' : 'pal';
    this.clock = CLOCKS[this.region];
    this.cpf = CYCLES_PER_FRAME[this.region];
    this.designFilters();
    this.updateFilter();
    if (!init) this.nextFrame = this.cyc + this.cpf;
  }
  setSampleRate(fs) { this.fs = fs; this.designFilters(); }

  designFilters() {
    // stage 1: lowpass 40 kHz at the clock rate, 72 taps, Kaiser 70 dB, decimate by 8
    const fc1 = 40000 / this.clock * 2;
    let s = 0;
    for (let n = 0; n < N1; n++) {
      const x = n - (N1 - 1) / 2;
      this.h1[n] = fc1 * sinc(fc1 * x) * kaiser(x, N1 / 2, 6.76);
      s += this.h1[n];
    }
    for (let n = 0; n < N1; n++) this.h1[n] /= s;
    // stage 2: from clock/8 to the output rate
    this.fs1 = this.clock / DEC;
    this.ratio = this.fs1 / this.fs;
    const fcut = 0.46 * this.fs;                    // -6 dB point
    const trans = 0.08 * this.fs;
    const half = Math.ceil((70 - 8) / (2.285 * 2 * Math.PI * trans / this.fs1) / 2);
    this.taps = half * 2;
    const fcn = 2 * fcut / this.fs1;
    this.h2 = new Float32Array((SUBS + 1) * this.taps);
    for (let sidx = 0; sidx <= SUBS; sidx++) {
      const fr = sidx / SUBS;
      let sum = 0;
      for (let k = 0; k < this.taps; k++) {
        const x = (k - half + 1) - fr;                 // sample offset from the output position
        const v = fcn * sinc(fcn * x) * kaiser(x, half, 6.76);
        this.h2[sidx * this.taps + k] = v; sum += v;
      }
      for (let k = 0; k < this.taps; k++) this.h2[sidx * this.taps + k] /= sum;
    }
    this.half = half;
    this.dcCoef = 1 - 2 * Math.PI * 12 / this.fs;     // DC blocker, 12 Hz
    this.extA = 1 - Math.exp(-2 * Math.PI * EXT_LP_HZ / this.fs1);
  }

  reset() {
    this.acc.fill(0); this.freq.fill(0); this.pw.fill(0); this.ctl.fill(0); this.shift.fill(0x7ffff8);
    this.wsel.fill(0); this.testb.fill(0); this.syncb.fill(0); this.ringb.fill(0);
    this.eState.fill(RELEASE); this.eRate.fill(RATE_PERIOD[0]); this.eRateCnt.fill(0); this.eExp.fill(0); this.eExpPer.fill(1);
    this.eLevel.fill(0); this.eHold.fill(1); this.eA.fill(0); this.eD.fill(0); this.eS.fill(0); this.eR.fill(0); this.gate.fill(0);
    this.regs.fill(0);
    this.fc = 0; this.res = 0; this.route = 0; this.fmode = 0; this.vol = 0; this.off3 = 0;
    this.vlp = this.vbp = this.vhp = 0;
    this.hist.fill(0); this.y1.fill(0); this.y1n = 0; this.t = 0; this.phase = 0; this.hpos = 0;
    this.dc = 0; this.dcPrev = 0; this.ext = 0;
    this.cyc = 0; this.nextFrame = this.cpf;   // vsid runs the first play call one frame after init
    this.updateFilter();
  }

  updateFilter() {
    this.w0 = 2 * Math.PI * this.cutHz[this.fc] / this.clock;
    this.q = this.qt[this.res];
  }

  write(reg, v) {
    v &= 255;
    this.regs[reg] = v;
    if (reg < 21) {
      const x = (reg / 7) | 0, r = reg - x * 7;
      switch (r) {
        case 0: this.freq[x] = (this.freq[x] & 0xff00) | v; break;
        case 1: this.freq[x] = (this.freq[x] & 0x00ff) | (v << 8); break;
        case 2: this.pw[x] = (this.pw[x] & 0xf00) | v; break;
        case 3: this.pw[x] = (this.pw[x] & 0x0ff) | ((v & 15) << 8); break;
        case 4: {
          const old = this.ctl[x];
          this.ctl[x] = v;
          this.wsel[x] = v >> 4; this.syncb[x] = (v >> 1) & 1; this.ringb[x] = (v >> 2) & 1;
          const test = (v >> 3) & 1;
          if (test && !this.testb[x]) { this.acc[x] = 0; }
          if (!test && this.testb[x]) { this.shift[x] = 0x7ffff8; }
          this.testb[x] = test;
          const g = v & 1;
          if (g && !(old & 1)) {
            this.eHold[x] = 0;
            // a note struck while the sound is still at full level: vsid keeps it at full level and goes straight on to decay
            // (counting up from 255 would wrap round to silence and freeze there)
            if (this.eLevel[x] === 0xff) { this.eState[x] = DECAY; this.eRate[x] = RATE_PERIOD[this.eD[x]]; }
            else { this.eState[x] = ATTACK; this.eRate[x] = RATE_PERIOD[this.eA[x]]; }
          }
          else if (!g && (old & 1)) { this.eState[x] = RELEASE; this.eRate[x] = RATE_PERIOD[this.eR[x]]; }
          this.gate[x] = g;
          break;
        }
        case 5:
          this.eA[x] = v >> 4; this.eD[x] = v & 15;
          if (this.eState[x] === ATTACK) this.eRate[x] = RATE_PERIOD[this.eA[x]];
          else if (this.eState[x] === DECAY) this.eRate[x] = RATE_PERIOD[this.eD[x]];
          break;
        case 6:
          this.eS[x] = v >> 4; this.eR[x] = v & 15;
          if (this.eState[x] === RELEASE) this.eRate[x] = RATE_PERIOD[this.eR[x]];
          break;
      }
    } else if (reg === 21) { this.fc = (this.fc & 0x7f8) | (v & 7); this.updateFilter(); }
    else if (reg === 22) { this.fc = (this.fc & 7) | (v << 3); this.updateFilter(); }
    else if (reg === 23) { this.res = v >> 4; this.route = v & 7; this.updateFilter(); }
    else if (reg === 24) { this.vol = v & 15; this.fmode = (v >> 4) & 7; this.off3 = (v >> 7) & 1; }
  }

  // envelope level 0..255 of a voice (for the level meters and for handing a voice back)
  level(v) { return this.eLevel[v]; }
  silent(v) { return this.eLevel[v] === 0 && !this.gate[v]; }

  // run the chip for n cycles, appending decimated samples to the stream y1
  clockChunk(n) {
    const acc = this.acc, freq = this.freq, pw = this.pw, shift = this.shift, wsel = this.wsel, testb = this.testb;
    const syncb = this.syncb, ringb = this.ringb, rise = this.rise;
    const eState = this.eState, eRate = this.eRate, eRateCnt = this.eRateCnt, eExp = this.eExp, eExpPer = this.eExpPer;
    const eLevel = this.eLevel, eHold = this.eHold, eD = this.eD, eS = this.eS;
    const gainNow = this.gainNow, gainTo = this.gainTo;
    const hist = this.hist, h1 = this.h1, y1 = this.y1;
    let hpos = this.hpos, phase = this.phase, y1n = this.y1n;
    let vlp = this.vlp, vbp = this.vbp, vhp = this.vhp;
    const w0 = this.w0, q = this.q, route = this.route, fmode = this.fmode, off3 = this.off3;
    const volk = this.vol / 15 * this.gain * (this.model === '8580' ? GAIN_8580 : 1), fg = this.fgain;
    let ext = this.ext;
    const extA = this.extA;
    const SCALE = 1 / (2048 * 255);
    const useFilter = (route & 7) !== 0 && (fmode !== 0);
    // per chunk gain smoothing (mute / solo without clicks)
    for (let v = 0; v < 3; v++) gainNow[v] += (gainTo[v] - gainNow[v]) * 0.12;
    const g0 = gainNow[0] * SCALE, g1 = gainNow[1] * SCALE, g2 = gainNow[2] * SCALE;
    const r0 = route & 1, r1 = (route >> 1) & 1, r2 = (route >> 2) & 1;
    for (let c = 0; c < n; c++) {
      // ---- oscillators
      for (let v = 0; v < 3; v++) {
        if (testb[v]) { acc[v] = 0; rise[v] = 0; continue; }
        const a0 = acc[v];
        const a1 = (a0 + freq[v]) & 0xffffff;
        acc[v] = a1;
        rise[v] = (~a0 & a1 & 0x800000) !== 0 ? 1 : 0;
        if ((~a0 & a1 & 0x080000) !== 0) {
          const s = shift[v];
          shift[v] = ((s << 1) & 0x7fffff) | (((s >> 22) ^ (s >> 17)) & 1);
        }
      }
      if (syncb[0] && rise[2]) acc[0] = 0;
      if (syncb[1] && rise[0]) acc[1] = 0;
      if (syncb[2] && rise[1]) acc[2] = 0;
      // ---- envelopes
      for (let v = 0; v < 3; v++) {
        let rc = eRateCnt[v] + 1;
        if (rc & 0x8000) rc = (rc + 1) & 0x7fff;
        if (rc !== eRate[v]) { eRateCnt[v] = rc; continue; }
        eRateCnt[v] = 0;
        const st = eState[v];
        if (st === ATTACK || ++eExp[v] === eExpPer[v]) {
          eExp[v] = 0;
          if (eHold[v]) continue;
          let L = eLevel[v];
          if (st === ATTACK) {
            L = (L + 1) & 0xff;
            if (L === 0xff) { eState[v] = DECAY; eRate[v] = RATE_PERIOD[eD[v]]; }
          } else if (st === DECAY) {
            if (L !== eS[v] * 17) L--;
          } else L = (L - 1) & 0xff;
          eLevel[v] = L;
          switch (L) {
            case 0xff: eExpPer[v] = 1; break;
            case 0x5d: eExpPer[v] = 2; break;
            case 0x36: eExpPer[v] = 4; break;
            case 0x1a: eExpPer[v] = 8; break;
            case 0x0e: eExpPer[v] = 16; break;
            case 0x06: eExpPer[v] = 30; break;
            case 0x00: eExpPer[v] = 1; eHold[v] = 1; break;
          }
        }
      }
      // ---- waveforms -> voice outputs
      let fin = 0, nf = 0;
      for (let v = 0; v < 3; v++) {
        const L = eLevel[v];
        if (L === 0) continue;
        const ws = wsel[v];
        if (ws === 0) continue;
        const a = acc[v];
        let w = 0xfff;
        if (ws & 1) {                                   // triangle
          let x = (a >> 12) & 0xfff;
          let msb = x & 0x800;
          if (ringb[v] && (ws & 1)) msb ^= (acc[v === 0 ? 2 : v - 1] >> 12) & 0x800;
          if (msb) x ^= 0xfff;
          w &= (x << 1) & 0xfff;
        }
        if (ws & 2) w &= (a >> 12) & 0xfff;             // sawtooth
        if (ws & 4) w &= (testb[v] || ((a >> 12) & 0xfff) >= pw[v]) ? 0xfff : 0;   // pulse
        if (ws & 8) {                                   // noise
          const s = shift[v];
          w &= ((s & 0x100000) >> 9) | ((s & 0x040000) >> 7) | ((s & 0x004000) >> 4) | ((s & 0x000800) >> 1)
            | ((s & 0x000200) << 2) | ((s & 0x000020) << 5) | ((s & 0x000004) << 7) | ((s & 0x000001) << 8);
        }
        const o = (w - 0x800) * L;
        if (v === 0) { const t = o * g0; if (r0) fin += t; else nf += t; }
        else if (v === 1) { const t = o * g1; if (r1) fin += t; else nf += t; }
        else { const t = o * g2; if (r2) fin += t; else if (!off3) nf += t; }
      }
      // ---- filter
      let mix = nf;
      if (useFilter) {
        vhp = fin - vlp - q * vbp;
        vbp += w0 * vhp;
        vlp += w0 * vbp;
        let fo = 0;
        if (fmode & 1) fo += vlp;
        if (fmode & 2) fo += vbp;
        if (fmode & 4) fo += vhp;
        mix += fo * fg;
      } else {
        mix += fin;
        // keep the filter state calm while unused
        vlp *= 0.999; vbp *= 0.999;
      }
      // ---- stage 1: history, decimate by 8
      hist[hpos] = mix * volk;
      hpos = (hpos + 1) & 255;
      if (++phase === DEC) {
        phase = 0;
        let s = 0, p = hpos - 1;
        for (let k = 0; k < N1; k++) { s += h1[k] * hist[(p - k) & 255]; }
        ext += extA * (s - ext);
        y1[y1n & 8191] = ext;
        y1n++;
      }
    }
    this.hpos = hpos; this.phase = phase; this.y1n = y1n; this.ext = ext;
    this.vlp = vlp; this.vbp = vbp; this.vhp = vhp;
  }

  // Produce `count` output samples into out[off...]; onFrame() is called at every frame boundary
  // (that is where the music player writes its registers).
  process(out, off, count, onFrame) {
    const taps = this.taps, h2 = this.h2, y1 = this.y1, half = this.half;
    for (let i = 0; i < count; i++) {
      // make sure the stream reaches far enough ahead
      const need = Math.floor(this.t) + half + 2;
      while (this.y1n < need) {
        let n = 128;
        const toFrame = this.nextFrame - this.cyc;
        if (toFrame < n) n = toFrame;
        if (n > 0) { this.clockChunk(n); this.cyc += n; }
        if (this.cyc >= this.nextFrame) { this.nextFrame += this.cpf; if (onFrame) onFrame(); }
      }
      const ti = Math.floor(this.t);
      const fr = (this.t - ti) * SUBS;
      const si = Math.floor(fr);
      const lf = fr - si;
      const b0 = si * taps, b1 = b0 + taps;
      let s0 = 0, s1 = 0;
      let p = ti - half + 1;
      for (let k = 0; k < taps; k++) {
        const y = y1[(p + k) & 8191];
        s0 += h2[b0 + k] * y; s1 += h2[b1 + k] * y;
      }
      const x = s0 + (s1 - s0) * lf;
      // DC blocker
      const yv = x - this.dcPrev + this.dcCoef * this.dc;
      this.dcPrev = x; this.dc = yv;
      out[off + i] = yv;
      this.t += this.ratio;
    }
    // keep t small: shift by whole stream lengths of 4096
    if (this.t > 1e9) { this.t -= 1e9; this.y1n -= 1e9; }
  }
}
