// sound_cpu6502.mjs - a small NMOS 6502 core (official opcodes, binary mode) for running the real
// assembled music player in tests. Checked against VICE by sound_core_vs_vice.py.
export class CPU {
  constructor(onWrite) {
    this.mem = new Uint8Array(65536);
    this.a = 0; this.x = 0; this.y = 0; this.sp = 0xfd; this.pc = 0;
    this.n = 0; this.v = 0; this.d = 0; this.i = 1; this.z = 0; this.c = 0;
    this.cycles = 0;
    this.onWrite = onWrite || null;     // (addr, value) for every store
  }
  rd(a) { return this.mem[a & 0xffff]; }
  wr(a, v) { a &= 0xffff; this.mem[a] = v & 255; if (this.onWrite) this.onWrite(a, v & 255); }
  rd16(a) { return this.rd(a) | (this.rd(a + 1) << 8); }
  push(v) { this.mem[0x100 + this.sp] = v & 255; this.sp = (this.sp - 1) & 255; }
  pull() { this.sp = (this.sp + 1) & 255; return this.mem[0x100 + this.sp]; }
  get p() { return (this.n << 7) | (this.v << 6) | 0x20 | (this.d << 3) | (this.i << 2) | (this.z << 1) | this.c; }
  set p(b) { this.n = (b >> 7) & 1; this.v = (b >> 6) & 1; this.d = (b >> 3) & 1; this.i = (b >> 2) & 1; this.z = (b >> 1) & 1; this.c = b & 1; }
  nz(v) { v &= 255; this.n = v >> 7; this.z = v === 0 ? 1 : 0; return v; }
  // effective address by mode
  ea(mode) {
    const pc = this.pc;
    switch (mode) {
      case 'imm': this.pc += 1; return pc;
      case 'zp': this.pc += 1; return this.rd(pc);
      case 'zpx': this.pc += 1; return (this.rd(pc) + this.x) & 255;
      case 'zpy': this.pc += 1; return (this.rd(pc) + this.y) & 255;
      case 'abs': this.pc += 2; return this.rd16(pc);
      case 'abx': this.pc += 2; return (this.rd16(pc) + this.x) & 0xffff;
      case 'aby': this.pc += 2; return (this.rd16(pc) + this.y) & 0xffff;
      case 'inx': { this.pc += 1; const z = (this.rd(pc) + this.x) & 255; return this.rd(z) | (this.rd((z + 1) & 255) << 8); }
      case 'iny': { this.pc += 1; const z = this.rd(pc); return ((this.rd(z) | (this.rd((z + 1) & 255) << 8)) + this.y) & 0xffff; }
      case 'ind': { this.pc += 2; const a = this.rd16(pc); return this.rd(a) | (this.rd((a & 0xff00) | ((a + 1) & 0xff)) << 8); }
    }
    throw new Error('mode ' + mode);
  }
  adc(v) {
    const s = this.a + v + this.c;
    this.v = (~(this.a ^ v) & (this.a ^ s) & 0x80) ? 1 : 0;
    this.c = s > 255 ? 1 : 0;
    this.a = this.nz(s);
  }
  sbc(v) { this.adc(v ^ 255); }
  cmp(r, v) { const t = r - v; this.c = r >= v ? 1 : 0; this.nz(t); }
  branch(cond) {
    const off = this.rd(this.pc); this.pc++;
    if (cond) this.pc = (this.pc + (off < 128 ? off : off - 256)) & 0xffff;
  }
  // run one instruction
  step() {
    const op = this.rd(this.pc); this.pc = (this.pc + 1) & 0xffff;
    const t = OPS[op];
    if (!t) throw new Error(`illegal opcode $${op.toString(16)} at $${((this.pc - 1) & 0xffff).toString(16)}`);
    t(this);
    this.cycles++;
  }
  // JSR to addr and run until it returns
  call(addr, maxSteps = 2000000) {
    this.push(0xff); this.push(0xfe);       // return address $ffff (pulled + 1)
    this.pc = addr;
    let n = 0;
    while (this.pc !== 0xffff) { this.step(); if (++n > maxSteps) throw new Error('call did not return'); }
  }
}

const OPS = new Array(256).fill(null);
const def = (op, f) => { OPS[op] = f; };
function g1(opcode, name, mode) {
  def(opcode, (c) => {
    if (name === 'sta') { c.wr(c.ea(mode), c.a); return; }
    const addr = c.ea(mode);
    const v = c.rd(addr);
    switch (name) {
      case 'lda': c.a = c.nz(v); break;
      case 'ora': c.a = c.nz(c.a | v); break;
      case 'and': c.a = c.nz(c.a & v); break;
      case 'eor': c.a = c.nz(c.a ^ v); break;
      case 'adc': c.adc(v); break;
      case 'sbc': c.sbc(v); break;
      case 'cmp': c.cmp(c.a, v); break;
    }
  });
}
const G1ops = {
  ora: [0x09, 0x05, 0x15, 0x0d, 0x1d, 0x19, 0x01, 0x11], and: [0x29, 0x25, 0x35, 0x2d, 0x3d, 0x39, 0x21, 0x31],
  eor: [0x49, 0x45, 0x55, 0x4d, 0x5d, 0x59, 0x41, 0x51], adc: [0x69, 0x65, 0x75, 0x6d, 0x7d, 0x79, 0x61, 0x71],
  sta: [null, 0x85, 0x95, 0x8d, 0x9d, 0x99, 0x81, 0x91], lda: [0xa9, 0xa5, 0xb5, 0xad, 0xbd, 0xb9, 0xa1, 0xb1],
  cmp: [0xc9, 0xc5, 0xd5, 0xcd, 0xdd, 0xd9, 0xc1, 0xd1], sbc: [0xe9, 0xe5, 0xf5, 0xed, 0xfd, 0xf9, 0xe1, 0xf1],
};
const G1order = ['imm', 'zp', 'zpx', 'abs', 'abx', 'aby', 'inx', 'iny'];
for (const [name, list] of Object.entries(G1ops)) list.forEach((op, i) => { if (op !== null) g1(op, name, G1order[i]); });
// ldx ldy stx sty
const ldr = (op, mode, reg) => def(op, (c) => { const v = c.rd(c.ea(mode)); c[reg] = c.nz(v); });
ldr(0xa2, 'imm', 'x'); ldr(0xa6, 'zp', 'x'); ldr(0xb6, 'zpy', 'x'); ldr(0xae, 'abs', 'x'); ldr(0xbe, 'aby', 'x');
ldr(0xa0, 'imm', 'y'); ldr(0xa4, 'zp', 'y'); ldr(0xb4, 'zpx', 'y'); ldr(0xac, 'abs', 'y'); ldr(0xbc, 'abx', 'y');
const str = (op, mode, reg) => def(op, (c) => c.wr(c.ea(mode), c[reg]));
str(0x86, 'zp', 'x'); str(0x96, 'zpy', 'x'); str(0x8e, 'abs', 'x'); str(0x84, 'zp', 'y'); str(0x94, 'zpx', 'y'); str(0x8c, 'abs', 'y');
// cpx cpy
const cpr = (op, mode, reg) => def(op, (c) => c.cmp(c[reg], c.rd(c.ea(mode))));
cpr(0xe0, 'imm', 'x'); cpr(0xe4, 'zp', 'x'); cpr(0xec, 'abs', 'x'); cpr(0xc0, 'imm', 'y'); cpr(0xc4, 'zp', 'y'); cpr(0xcc, 'abs', 'y');
// bit
def(0x24, (c) => { const v = c.rd(c.ea('zp')); c.z = (c.a & v) === 0 ? 1 : 0; c.n = v >> 7; c.v = (v >> 6) & 1; });
def(0x2c, (c) => { const v = c.rd(c.ea('abs')); c.z = (c.a & v) === 0 ? 1 : 0; c.n = v >> 7; c.v = (v >> 6) & 1; });
// shifts, inc, dec (memory + accumulator)
const rmw = (ops, f) => {
  const [acc, zp, zpx, abs, abx] = ops;
  def(acc, (c) => { c.a = f(c, c.a); });
  [[zp, 'zp'], [zpx, 'zpx'], [abs, 'abs'], [abx, 'abx']].forEach(([op, mode]) => def(op, (c) => { const a = c.ea(mode); c.wr(a, f(c, c.rd(a))); }));
};
rmw([0x0a, 0x06, 0x16, 0x0e, 0x1e], (c, v) => { c.c = v >> 7; return c.nz(v << 1); });
rmw([0x4a, 0x46, 0x56, 0x4e, 0x5e], (c, v) => { c.c = v & 1; return c.nz(v >> 1); });
rmw([0x2a, 0x26, 0x36, 0x2e, 0x3e], (c, v) => { const o = c.c; c.c = v >> 7; return c.nz((v << 1) | o); });
rmw([0x6a, 0x66, 0x76, 0x6e, 0x7e], (c, v) => { const o = c.c; c.c = v & 1; return c.nz((v >> 1) | (o << 7)); });
const mem = (ops, f) => { const [zp, zpx, abs, abx] = ops; [[zp, 'zp'], [zpx, 'zpx'], [abs, 'abs'], [abx, 'abx']].forEach(([op, mode]) => def(op, (c) => { const a = c.ea(mode); c.wr(a, c.nz(f(c.rd(a)))); })); };
mem([0xe6, 0xf6, 0xee, 0xfe], v => v + 1);
mem([0xc6, 0xd6, 0xce, 0xde], v => v - 1);
// register ops
def(0xe8, c => { c.x = c.nz(c.x + 1); }); def(0xca, c => { c.x = c.nz(c.x - 1); });
def(0xc8, c => { c.y = c.nz(c.y + 1); }); def(0x88, c => { c.y = c.nz(c.y - 1); });
def(0xaa, c => { c.x = c.nz(c.a); }); def(0xa8, c => { c.y = c.nz(c.a); });
def(0x8a, c => { c.a = c.nz(c.x); }); def(0x98, c => { c.a = c.nz(c.y); });
def(0xba, c => { c.x = c.nz(c.sp); }); def(0x9a, c => { c.sp = c.x; });
def(0x48, c => c.push(c.a)); def(0x68, c => { c.a = c.nz(c.pull()); });
def(0x08, c => c.push(c.p | 0x10)); def(0x28, c => { c.p = c.pull(); });
def(0x18, c => { c.c = 0; }); def(0x38, c => { c.c = 1; }); def(0x58, c => { c.i = 0; }); def(0x78, c => { c.i = 1; });
def(0xb8, c => { c.v = 0; }); def(0xd8, c => { c.d = 0; }); def(0xf8, c => { c.d = 1; }); def(0xea, () => {});
// branches
def(0x10, c => c.branch(!c.n)); def(0x30, c => c.branch(c.n)); def(0x50, c => c.branch(!c.v)); def(0x70, c => c.branch(c.v));
def(0x90, c => c.branch(!c.c)); def(0xb0, c => c.branch(c.c)); def(0xd0, c => c.branch(!c.z)); def(0xf0, c => c.branch(c.z));
// jumps
def(0x4c, c => { c.pc = c.ea('abs'); }); def(0x6c, c => { c.pc = c.ea('ind'); });
def(0x20, c => { const t = c.ea('abs'); const r = (c.pc - 1) & 0xffff; c.push(r >> 8); c.push(r & 255); c.pc = t; });
def(0x60, c => { const lo = c.pull(), hi = c.pull(); c.pc = (((hi << 8) | lo) + 1) & 0xffff; });
def(0x40, c => { c.p = c.pull(); const lo = c.pull(), hi = c.pull(); c.pc = (hi << 8) | lo; });
