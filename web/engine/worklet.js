// worklet.js - the AudioWorklet: runs the SID chip and the music player on the audio thread.
// No memory is allocated per sample or per frame (the player and the chip work on typed arrays);
// messages from the page only arrive between blocks.
import { Runtime } from './runtime.js';

class C64Processor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.rt = new Runtime(sampleRate, (m) => this.port.postMessage(m));
    this.buf = new Float32Array(128);
    this.blocks = 0;
    this.port.onmessage = (e) => this.message(e.data);
    // optional: start already holding a song (used by the offline speed test, where messages from the page cannot be timed)
    const o = options && options.processorOptions;
    if (o && o.data) {
      if (o.chip) this.rt.setChip(o.chip);
      if (o.region) this.rt.setRegion(o.region);
      this.rt.setData(o.data);
      if (o.play) this.rt.play(o.fromRow || 0, o.loop || null);
    }
    this.port.postMessage({ t: 'ready', sampleRate });
  }
  message(m) {
    const rt = this.rt;
    switch (m.t) {
      case 'data': rt.setData(m.data); break;
      case 'play': rt.play(m.fromRow, m.loop); break;
      case 'stop': rt.stop(); break;
      case 'mute': rt.setMute(m.track, m.on); break;
      case 'solo': rt.setSolo(m.track, m.on); break;
      case 'volume': rt.setVolume(m.v); break;
      case 'chip': rt.setChip(m.v); break;
      case 'region': rt.setRegion(m.v); break;
      case 'noteOn': rt.noteOn(m.track, m.midi, m.inst, m.chord); break;
      case 'noteOff': rt.noteOff(m.track); break;
      case 'ping': this.port.postMessage({ t: 'pong', id: m.id }); break;
    }
  }
  process(inputs, outputs) {
    const out = outputs[0];
    const n = out[0].length;
    let b = this.buf;
    if (b.length < n) b = this.buf = new Float32Array(n);
    this.rt.render(b, 0, n);
    for (let c = 0; c < out.length; c++) out[c].set(n === b.length ? b : b.subarray(0, n));
    this.blocks++;
    return true;
  }
}
registerProcessor('c64-sid', C64Processor);
