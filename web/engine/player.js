// player.js - an exact port of shared/lib/music.asm (the 6502 player every one of our games uses).
// It runs on the data pack.js makes (the same bytes the 6502 reads) and calls out(register, value)
// for every SID write, in the order the 6502 makes them. MUS_SFXLOCK = 0 as in the .sid/.prg wrappers
// (a preview has no sound effects). tests/sound_registers.mjs checks it write for write against the
// real assembled player on all 30 game songs.
//
// Names follow the assembly: mus_* are player variables, mv_* per voice, md_* the song data.

const MUS_FLO = new Uint8Array([
  22, 39, 57, 75, 95, 116, 138, 161, 186, 212, 240, 14, 45, 78, 113, 150,
  190, 231, 20, 66, 116, 169, 224, 27, 90, 156, 226, 45, 123, 207, 39, 133,
  232, 81, 193, 55, 180, 56, 196, 89, 247, 157, 78, 10, 208, 162, 129, 109,
  103, 112, 137, 178, 237, 59, 156, 19, 160, 69, 2, 218, 206, 224, 17, 100,
  218, 118, 57, 38, 64, 137, 4, 180, 156, 192, 35, 200, 180, 235, 114, 76,
  128, 18, 8, 104, 57, 128, 69, 144, 104, 214, 227, 153, 0, 36, 16, 255,
  12, 28, 45, 63, 82, 102, 123, 146, 170, 195, 222, 250, 24, 56, 90, 126,
  164, 204, 247, 36, 84, 134, 188, 245, 49, 113, 180, 252, 72, 152, 237, 72,
  167, 12, 120, 233, 98, 226, 105, 248, 144, 48, 219, 143, 78, 25, 240, 211,
  196, 195, 209, 240, 31, 97, 182, 30, 157, 50, 223, 166, 136, 134, 163, 224,
  63, 194, 107, 61, 58, 100, 190, 76, 15, 12, 70, 191, 125, 132, 214, 122,
  115, 200, 125, 151, 30, 24, 139, 127, 251, 7, 172, 244, 231, 143, 249, 47,
]);
const MUS_FHI = new Uint8Array([
  1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2,
  2, 2, 3, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 6, 6,
  6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 12, 13, 13, 14, 15, 16,
  17, 18, 19, 20, 21, 23, 24, 26, 27, 29, 31, 32, 34, 36, 39, 41,
  43, 46, 49, 52, 55, 58, 62, 65, 69, 73, 78, 82, 87, 92, 98, 104,
  110, 117, 124, 131, 139, 147, 156, 165, 175, 185, 196, 208, 221, 234, 248, 255,
  1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2,
  2, 2, 2, 3, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 6,
  6, 7, 7, 7, 8, 8, 9, 9, 10, 11, 11, 12, 13, 14, 14, 15,
  16, 17, 18, 19, 21, 22, 23, 25, 26, 28, 29, 31, 33, 35, 37, 39,
  42, 44, 47, 50, 53, 56, 59, 63, 67, 71, 75, 79, 84, 89, 94, 100,
  106, 112, 119, 126, 134, 142, 150, 159, 168, 179, 189, 200, 212, 225, 238, 253,
]);

const SIDOFS = [0, 7, 14];
const EMPTY = new Uint8Array([0]);

export class MusicPlayer {
  // data: result of buildData(); out(reg, value): reg is 0-24 ($d400 + reg)
  constructor(data, out) {
    this.out = out || (() => {});
    this.setData(data);
    const b = () => new Uint8Array(3);
    this.mv_on = b(); this.mv_ordpos = b(); this.mv_pat = b(); this.mv_rows = b(); this.mv_dur = b(); this.mv_inst = b();
    this.mv_chord = b(); this.mv_cpos = b(); this.mv_note = b(); this.mv_frame = b(); this.mv_gate = b(); this.mv_tfq = b();
    this.mv_pwlo = b(); this.mv_pwhi = b(); this.mv_pws = b(); this.mv_vofs = b(); this.mv_vofshi = b(); this.mv_vd = b();
    this.mv_tleft = b(); this.mv_pinst = b(); this.mv_vdir = b(); this.mv_vcnt = b(); this.mv_loopf = b(); this.mv_loopfh = b();
    this.mv_pats = [EMPTY, EMPTY, EMPTY];   // pattern bytes of each voice (mv_patlo/hi)
    this.mv_ords = [EMPTY, EMPTY, EMPTY];   // order list of each voice
    this.mus_state = 0; this.mus_song = 0xff; this.mus_next = 0xff; this.mus_rate = 0; this.mus_tofs = 0;
    this.mus_maxvol = 15; this.mus_xfade = 2; this.mus_vol = 15; this.mus_fspd = 0; this.mus_fcnt = 0;
    this.mus_spd = 0; this.mus_spd2 = 0; this.mus_acc = 0; this.mus_tick_ = 0; this.mus_soon = 0; this.mus_loops = 0;
    this.mus_fc = 0; this.mus_fbase = 0; this.mus_fres = 0; this.mus_fmode = 0; this.mus_fswp = 0; this.mus_fscnt = 0;
    this.mus_fdep = 0; this.mus_flfo = 0; this.mus_fdir = 0;
    this.mt_m = 0; this.mt_n = 0; this.mt_t = 0; this.mt_y = 0; this.mt_ctl = 0; this.mt_pwch = 0; this.mt_flo = 0; this.mt_fhi = 0;
    this.ticks = 0;          // rows started since the song began (preview helper, not in the 6502)
  }

  setData(data) {
    this.data = data;
    const I = data.insts;
    const col = (c) => Uint8Array.from(I.map(x => x[1][c]));
    this.md = {
      ad: col('ad'), sr: col('sr'), wave: col('wave'), pwlo: col('pwlo'), pwhi: col('pwhi'), pws: col('pws'), vdel: col('vdel'),
      vdep: col('vdep'), vspd: col('vspd'), flags: col('flags'), tfr: col('tfr'), twv: col('twv'), tfq: col('tfq'), tsl: col('tsl'),
    };
    this.md_ch_len = Uint8Array.from(data.chords.map(c => c.length));
    const off = new Uint8Array(data.chords.length * 4 + 4);
    data.chords.forEach((c, i) => { for (let k = 0; k < 4; k++) off[i * 4 + k] = k < c.length ? c[k] : 0; });
    this.md_ch_off = off;
    this.md_pats = data.patterns.map(p => Uint8Array.from(p));
    this.md_songs = data.songs.map(s => ({
      ...s, orders: s.orders.map(o => o === null ? null : Uint8Array.from([...o, 0xff, s.loop_pos])),
    }));
  }

  // ---- API
  init(rate, ntsc) {        // mus_init: rate 0 = 50 Hz calls, 1 = 60 Hz calls; ntsc picks the tuning table ($02a6 bit 0 = 0)
    this.mus_rate = rate & 1;
    this.mus_tofs = ntsc ? 96 : 0;
    this.mus_maxvol = 15; this.mus_xfade = 2; this.mus_song = 0xff;
    this.stop();
  }
  stop() { this.stop_(); }
  stop_() {
    this.mus_state = 0; this.mus_fspd = 0;
    for (let x = 2; x >= 0; x--) {
      if (this.mv_on[x]) {
        this.mv_gate[x] &= 0xfe;
        this.out(SIDOFS[x] + 4, this.mv_gate[x]);
      }
      this.mv_on[x] = 0;
    }
    this.out(23, 0);
    this.out(24, 0x0f);
  }
  fade(spd) { this.mus_fspd = spd & 255; this.mus_fcnt = spd & 255; this.mus_next = 0xff; }
  change(song) {
    if (song === this.mus_song && this.mus_state && !this.mus_fspd) return;
    if (!this.mus_state) { this.play_(song); return; }
    this.mus_next = song; this.mus_fspd = this.mus_xfade; this.mus_fcnt = this.mus_xfade;
  }
  play(song) { this.play_(song); }
  play_(song) {
    this.stop_();
    if (song >= this.md_songs.length) return;
    this.mus_song = song;
    const s = this.md_songs[song];
    this.mus_spd = this.mus_rate ? s.s60 : s.s50;
    this.mus_spd2 = (this.mus_spd << 1) & 0xffff;
    this.mus_acc = (0x10000 - this.mus_spd) & 0xffff;
    this.mus_fbase = s.fcut; this.mus_fres = s.fres; this.mus_fmode = s.fmode;
    this.mus_fswp = s.fswp; this.mus_fscnt = s.fswp; this.mus_fdep = s.fdep;
    this.mus_flfo = 0; this.mus_fdir = 0; this.mus_loops = 0; this.mus_fc = 0;
    this.mus_vol = this.mus_maxvol;
    let m = s.vmask;
    for (let x = 0; x < 3; x++) {
      this.mv_ords[x] = s.orders[x] || new Uint8Array([0xff, 0]);   // md_onone
    }
    for (let x = 0; x < 3; x++) {
      this.mv_on[x] = m & 1; m >>= 1;
      this.mv_ordpos[x] = 0xff; this.mv_rows[x] = 1; this.mv_dur[x] = 1; this.mv_inst[x] = 0; this.mv_chord[x] = 0;
      this.mv_gate[x] = 0; this.mv_frame[x] = 0; this.mv_pat[x] = 0; this.mv_pats[x] = EMPTY;
    }
    this.mus_state = 1;
    this.ticks = 0;
  }

  // ---- one step
  tick() {
    if (!this.mus_state) return;
    this.mus_fc = (this.mus_fc + 1) & 0xffff;
    let a = this.mus_acc + this.mus_spd;
    this.mus_acc = a & 0xffff;
    this.mus_tick_ = a > 0xffff ? 1 : 0;
    this.mus_soon = (this.mus_acc + this.mus_spd2) > 0xffff ? 1 : 0;
    if (this.mus_tick_) this.ticks++;
    if (this.mus_fspd) {
      this.mus_fcnt = (this.mus_fcnt - 1) & 255;
      if (this.mus_fcnt === 0) {
        this.mus_fcnt = this.mus_fspd;
        this.mus_vol = (this.mus_vol - 1) & 255;
        if (this.mus_vol & 0x80) {
          if (this.mus_next === 0xff) { this.stop_(); return; }
          this.play_(this.mus_next); return;
        }
      }
    }
    this.voice(0); this.voice(1); this.voice(2);
    // filter: base cutoff + slow triangle sweep
    if (this.mus_fswp) {
      this.mus_fscnt = (this.mus_fscnt - 1) & 255;
      if (this.mus_fscnt === 0) {
        this.mus_fscnt = this.mus_fswp;
        if (this.mus_fdir === 0) {
          this.mus_flfo = (this.mus_flfo + 1) & 255;
          if (this.mus_flfo >= this.mus_fdep) this.mus_fdir = (this.mus_fdir + 1) & 255;
        } else {
          this.mus_flfo = (this.mus_flfo - 1) & 255;
          if (this.mus_flfo === 0) this.mus_fdir = (this.mus_fdir - 1) & 255;
        }
      }
    }
    this.out(22, (this.mus_fbase + this.mus_flfo) & 255);
    this.out(23, this.mus_fres);
    this.out(24, ((this.mus_vol & 0x80) ? 0 : this.mus_vol) | this.mus_fmode);
  }

  voice(x) {
    if (!this.mv_on[x]) return;
    const md = this.md, out = this.out;
    if (this.mus_tick_) {
      this.mv_rows[x] = (this.mv_rows[x] - 1) & 255;
      if (this.mv_rows[x] === 0) this.events(x);
    }
    let y = SIDOFS[x];
    // hard restart: gate off and ADSR 0 just before the next note
    if (this.mv_rows[x] === 1 && this.mus_soon && !this.mus_tick_ && (this.mv_gate[x] & 1)) {
      const yi = this.mv_inst[x];
      if (md.flags[yi] & 1) {
        this.mv_gate[x] &= 0xfe;
        out(y + 5, 0);
        out(y + 6, 0);
      }
    }
    if (this.mv_frame[x] !== 0xff) this.mv_frame[x]++;
    this.mt_y = y;
    if (this.mv_tleft[x]) {
      const yi = this.mv_inst[x];
      this.mv_tleft[x]--;
      if (this.mv_tleft[x] === 0 && (md.flags[yi] & 2)) this.mv_gate[x] &= 0xfe;
      const tfq = this.mv_tfq[x];
      this.mt_fhi = tfq;
      this.mv_tfq[x] = (tfq + md.tsl[yi]) & 255;
      this.mt_flo = 0;
      this.mt_ctl = md.twv[yi] | 1;
      this.mt_pwch = 1;
    } else {
      let n;
      if (this.mv_chord[x]) {
        const m = this.mv_chord[x];
        this.mt_m = m;
        const idx = ((m << 2) & 255) + this.mv_cpos[x];
        n = (this.md_ch_off[idx] + this.mv_note[x]) & 255;
        this.mv_cpos[x]++;
        if (this.mv_cpos[x] >= this.md_ch_len[m]) this.mv_cpos[x] = 0;
      } else n = this.mv_note[x];
      const ti = (n + this.mus_tofs) & 255;
      this.mt_flo = MUS_FLO[ti];
      this.mt_fhi = MUS_FHI[ti];
      // vibrato: centred triangle
      if (this.mv_vd[x]) {
        const yi = this.mv_inst[x];
        if (this.mv_frame[x] >= md.vdel[yi]) {
          if (this.mv_vdir[x] === 0) {
            const s = this.mv_vofs[x] + this.mv_vd[x];
            this.mv_vofs[x] = s & 255;
            if (s > 255) this.mv_vofshi[x] = (this.mv_vofshi[x] + 1) & 255;
          } else {
            const s = this.mv_vofs[x] - this.mv_vd[x];
            this.mv_vofs[x] = s & 255;
            if (s < 0) this.mv_vofshi[x] = (this.mv_vofshi[x] - 1) & 255;
          }
          this.mv_vcnt[x] = (this.mv_vcnt[x] - 1) & 255;
          if (this.mv_vcnt[x] === 0) {
            this.mv_vcnt[x] = md.vspd[yi];
            this.mv_vdir[x] ^= 1;
          }
          const lo = this.mt_flo + this.mv_vofs[x];
          this.mt_flo = lo & 255;
          this.mt_fhi = (this.mt_fhi + this.mv_vofshi[x] + (lo > 255 ? 1 : 0)) & 255;
        }
      }
      this.mt_ctl = this.mv_gate[x];
    }
    // _write: pulse width sweep, bouncing between $200 and $e00
    const pws = this.mv_pws[x];
    if (pws) {
      this.mt_pwch = pws;
      let flip = false;
      if (!(pws & 0x80)) {
        const s = this.mv_pwlo[x] + pws;
        this.mv_pwlo[x] = s & 255;
        if (s > 255) this.mv_pwhi[x] = (this.mv_pwhi[x] + 1) & 255;
        flip = this.mv_pwhi[x] >= 0x0e;
      } else {
        const s = pws + this.mv_pwlo[x];
        this.mv_pwlo[x] = s & 255;
        if (!(s > 255)) this.mv_pwhi[x] = (this.mv_pwhi[x] - 1) & 255;
        flip = !(this.mv_pwhi[x] >= 0x02);
      }
      if (flip) this.mv_pws[x] = ((pws ^ 0xff) + 1) & 255;
    }
    y = this.mt_y;
    out(y, this.mt_flo);
    out(y + 1, this.mt_fhi);
    out(y + 4, this.mt_ctl);
    if (this.mt_pwch) {
      this.mt_pwch = 0;
      out(y + 2, this.mv_pwlo[x]);
      out(y + 3, this.mv_pwhi[x]);
    }
  }

  // pattern events (x = voice)
  events(x) {
    const md = this.md;
    let pat = this.mv_pats[x];
    let y = this.mv_pat[x];
    for (;;) {
      let a = pat[y]; y++;
      if (a < 0x61) {
        if (a === 0) {
          // end of pattern: next order entry
          const ord = this.mv_ords[x];
          this.mv_ordpos[x] = (this.mv_ordpos[x] + 1) & 255;
          y = this.mv_ordpos[x];
          a = ord[y];
          if (a === 0xff) {
            y++;
            a = ord[y];
            this.mv_ordpos[x] = a;
            y = a;
            this.mv_loopf[x] = this.mus_fc & 255;
            this.mv_loopfh[x] = this.mus_fc >> 8;
            if (x === 0) this.mus_loops = (this.mus_loops + 1) & 255;
          }
          a = ord[y];
          pat = this.md_pats[a];
          this.mv_pats[x] = pat;
          y = 0;
          continue;
        }
        // note: trigger
        this.mv_note[x] = a - 1;
        this.mv_pat[x] = y;
        this.mv_rows[x] = this.mv_dur[x];
        this.mv_cpos[x] = 0;
        const yi = this.mv_inst[x];
        if (md.flags[yi] & 4) {                       // legato: same instrument, gate still on -> new pitch only
          if (yi === this.mv_pinst[x] && (this.mv_gate[x] & 1)) return;
        }
        this.attack(x, yi);
        return;
      }
      if (a === 0x61) {                               // rest
        this.mv_pat[x] = y;
        this.mv_rows[x] = this.mv_dur[x];
        this.mv_gate[x] &= 0xfe;
        return;
      }
      if (a >= 0xc0) {
        if (a >= 0xe0) this.mv_chord[x] = a & 0x0f;
        else this.mv_inst[x] = a & 0x1f;
        continue;
      }
      this.mv_dur[x] = ((a & 0x3f) + 1) & 255;
    }
  }

  attack(x, yi) {
    const md = this.md;
    this.mv_pinst[x] = yi;
    this.mv_frame[x] = 0; this.mv_vofs[x] = 0; this.mv_vofshi[x] = 0; this.mv_vdir[x] = 0;
    this.mv_vcnt[x] = (md.vspd[yi] >> 1) + (md.vspd[yi] & 1);
    this.mv_tfq[x] = md.tfq[yi];
    this.mv_tleft[x] = md.tfr[yi];
    this.mt_pwch = 1;
    this.mv_pws[x] = md.pws[yi];
    this.mv_pwlo[x] = md.pwlo[yi];
    this.mv_pwhi[x] = md.pwhi[yi];
    let a = md.vdep[yi], vd = 0;
    if (a) {
      let m = a;
      a = MUS_FHI[(this.mv_note[x] + this.mus_tofs) & 255];
      for (;;) {
        m--;
        if (m === 0) { vd = a; break; }
        a >>= 1;
        if (a === 0) { vd = 0; break; }
      }
    }
    this.mv_vd[x] = vd;
    this.mv_gate[x] = md.wave[yi] | 1;
    const y = SIDOFS[x];
    this.out(y + 6, md.sr[yi]);
    this.out(y + 5, md.ad[yi]);
    this.out(y + 4, this.mv_gate[x] & 0xfe);       // gate off then on again next: the envelope restarts
  }
}
