// presets.js - ready-made sounds. Each one is an instrument in the song format of SIDMUSIC.md,
// plus "name" (plain words) and "group" (where it shows in the sound picker).
// The first nine come from sidmus/arrange.py (the instruments of the finished game songs);
// the others are variations of them built the same way.

export const GROUPS = ['Bass', 'Lead', 'Chords', 'Bells & plucks', 'Drums & effects'];

const P = {
  // ---- Bass
  bass:        { name: 'Round bass', group: 'Bass', wave: 'pulse', adsr: [0, 9, 7, 5], pw: 0.40, pw_sweep: 6, hard_restart: true },
  bass_punch:  { name: 'Punchy bass', group: 'Bass', wave: 'pulse', adsr: [0, 5, 6, 3], pw: 0.18, pw_sweep: 0, hard_restart: true },
  bass_sub:    { name: 'Deep sub bass', group: 'Bass', wave: 'tri', adsr: [0, 7, 12, 5], hard_restart: true },
  bass_saw:    { name: 'Buzzy bass', group: 'Bass', wave: 'saw', adsr: [0, 9, 8, 4], hard_restart: true },
  // ---- Lead
  lead:        { name: 'Bright lead', group: 'Lead', wave: 'pulse', adsr: [0, 10, 7, 8], pw: 0.50, pw_sweep: 3, vibrato: [12, 8, 4], hard_restart: true },
  lead_soft:   { name: 'Soft whistle', group: 'Lead', wave: 'tri', adsr: [3, 7, 11, 7], vibrato: [10, 8, 5], hard_restart: true },
  lead_saw:    { name: 'Sharp lead', group: 'Lead', wave: 'saw', adsr: [0, 8, 9, 6], vibrato: [14, 8, 4], hard_restart: true },
  lead_hollow: { name: 'Hollow lead', group: 'Lead', wave: 'pulse', adsr: [1, 9, 8, 7], pw: 0.125, pw_sweep: 0, vibrato: [10, 9, 5], hard_restart: true },
  // ---- Chords (a chord is played as a fast arpeggio on one voice)
  chord:       { name: 'Warm chords', group: 'Chords', wave: 'pulse', adsr: [1, 8, 9, 7], pw: 0.25, pw_sweep: 12, hard_restart: false, legato: true },
  chord_glass: { name: 'Glassy chords', group: 'Chords', wave: 'tri', adsr: [2, 8, 10, 8], hard_restart: false, legato: true },
  chord_pad:   { name: 'Slow pad', group: 'Chords', wave: 'pulse', adsr: [6, 9, 10, 9], pw: 0.50, pw_sweep: 4, hard_restart: false, legato: true },
  arp:         { name: 'Quick arpeggio', group: 'Chords', wave: 'pulse', adsr: [0, 6, 4, 5], pw: 0.20, pw_sweep: 5, hard_restart: true },
  // ---- Bells & plucks
  pluck:       { name: 'Pluck', group: 'Bells & plucks', wave: 'pulse', adsr: [0, 6, 0, 5], pw: 0.30, pw_sweep: 0, hard_restart: true },
  bell:        { name: 'Bell', group: 'Bells & plucks', wave: 'tri', adsr: [0, 10, 0, 9], hard_restart: true },
  music_box:   { name: 'Music box', group: 'Bells & plucks', wave: 'tri', adsr: [0, 8, 0, 8], vibrato: [0, 0, 1], hard_restart: true },
  wood_tap:    { name: 'Wooden tap', group: 'Bells & plucks', wave: 'pulse', adsr: [0, 4, 0, 4], pw: 0.35, pw_sweep: 0, hard_restart: true },
  // ---- Drums & effects (kick, snare and hat are also what the drum rows play)
  kick:        { name: 'Kick drum', group: 'Drums & effects', wave: 'pulse', adsr: [0, 0, 15, 4], pw: 0.50, hard_restart: true, drum: true,
                 transient: { frames: 4, wave: 'pulse', freq: 15, slide: -3 } },
  snare:       { name: 'Snare drum', group: 'Drums & effects', wave: 'noise', adsr: [0, 0, 15, 5], pw: 0.50, hard_restart: true, drum: true,
                 transient: { frames: 3, wave: 'noise', freq: 64, slide: -6 } },
  hat:         { name: 'Hi-hat', group: 'Drums & effects', wave: 'noise', adsr: [0, 0, 12, 2], pw: 0.50, hard_restart: true, drum: true,
                 transient: { frames: 1, wave: 'noise', freq: 192, slide: 0 } },
  zap:         { name: 'Laser zap', group: 'Drums & effects', wave: 'saw', adsr: [0, 0, 15, 6], hard_restart: true, drum: true,
                 transient: { frames: 8, wave: 'saw', freq: 240, slide: -24 } },
  rumble:      { name: 'Low rumble', group: 'Drums & effects', wave: 'noise', adsr: [2, 10, 8, 9], hard_restart: true },
};

// the instruments the arranger used by default (some are not offered as presets by themselves)
export const EXTRA = {
  counter: { name: 'Second voice', group: 'Lead', wave: 'pulse', adsr: [0, 5, 6, 4], pw: 0.50, pw_sweep: 0, hard_restart: true },
  echo:    { name: 'Echo', group: 'Lead', wave: 'pulse', adsr: [0, 8, 3, 6], pw: 0.50, pw_sweep: 3, hard_restart: true },
};

// what a drum leaves on a note it lands on (arrange.py DRUM_ON_NOTE), and the note a drum hit gets
export const DRUM_ON_NOTE = {
  kick:  { frames: 2, wave: 'pulse', freq: 16, slide: -5 },
  snare: { frames: 2, wave: 'noise', freq: 64, slide: -6 },
  hat:   { frames: 1, wave: 'noise', freq: 192, slide: 0 },
};
export const DRUM_NOTE = { kick: 24, snare: 84, hat: 100 };

export function presets() {
  return JSON.parse(JSON.stringify(P));
}
export function allKnownInstruments() {
  return Object.assign(JSON.parse(JSON.stringify(EXTRA)), presets());
}
