'use strict';
// MCS-51 instruction executor. Device-neutral: the chip model supplies the SFR bus,
// interrupt sources, timers and the MOVX page register. Timing uses the cycle counts
// of the shared instruction table (CIP-51 values for the C8051F50x).
// No DOM access; the chip view reads state after each batch.
(() => {
  const isa = window.ChipOpenboxMcs51;
  const ACC = 0xE0, B = 0xF0, PSW = 0xD0, SP = 0x81, DPL = 0x82, DPH = 0x83;
  const CY = 0x80, AC = 0x40, OV = 0x04;

  // Writes to IE, IP, EIE1/2 and EIP1/2 delay interrupt acceptance by one instruction.
  const INTERRUPT_SFRS = new Set([0xA8, 0xB8, 0xE6, 0xE7, 0xF6, 0xF7]);
  // Opcode -> case number of the dispatch in step(), built once from the case conditions
  // (first matching condition wins, as in a switch (true)); 255 = unimplemented.
  const CASES = [
    op => op === 0x00 || op === 0xA5,
    op => (op & 0x1F) === 0x01,
    op => (op & 0x1F) === 0x11,
    op => op === 0x02,
    op => op === 0x12,
    op => op === 0x22,
    op => op === 0x32,
    op => op === 0x03,
    op => op === 0x13,
    op => op === 0x23,
    op => op === 0x33,
    op => op === 0x04,
    op => op === 0x05,
    op => op === 0x06 || op === 0x07,
    op => op >= 0x08 && op <= 0x0F,
    op => op === 0x14,
    op => op === 0x15,
    op => op === 0x16 || op === 0x17,
    op => op >= 0x18 && op <= 0x1F,
    op => op === 0x10,
    op => op === 0x20,
    op => op === 0x30,
    op => op === 0x40,
    op => op === 0x50,
    op => op === 0x60,
    op => op === 0x70,
    op => op === 0x80,
    op => op >= 0x24 && op <= 0x2F,
    op => op >= 0x34 && op <= 0x3F,
    op => op >= 0x94 && op <= 0x9F,
    op => op >= 0x42 && op <= 0x6F && (op & 0x0F) >= 2,
    op => op === 0x72,
    op => op === 0xA0,
    op => op === 0x82,
    op => op === 0xB0,
    op => op === 0x73,
    op => op === 0x74,
    op => op === 0x75,
    op => op === 0x76 || op === 0x77,
    op => op >= 0x78 && op <= 0x7F,
    op => op === 0x83,
    op => op === 0x93,
    op => op === 0x84,
    op => op === 0xA4,
    op => op === 0x85,
    op => op === 0x86 || op === 0x87,
    op => op >= 0x88 && op <= 0x8F,
    op => op === 0x90,
    op => op === 0x92,
    op => op === 0xA2,
    op => op === 0xA3,
    op => op === 0xA6 || op === 0xA7,
    op => op >= 0xA8 && op <= 0xAF,
    op => op === 0xB2,
    op => op === 0xB3,
    op => op >= 0xB4 && op <= 0xBF,
    op => op === 0xC0,
    op => op === 0xD0,
    op => op === 0xC2,
    op => op === 0xC3,
    op => op === 0xD2,
    op => op === 0xD3,
    op => op === 0xC4,
    op => op === 0xC5,
    op => op === 0xC6 || op === 0xC7,
    op => op >= 0xC8 && op <= 0xCF,
    op => op === 0xD4,
    op => op === 0xD5,
    op => op === 0xD6 || op === 0xD7,
    op => op >= 0xD8 && op <= 0xDF,
    op => op === 0xE0,
    op => op === 0xE2 || op === 0xE3,
    op => op === 0xF0,
    op => op === 0xF2 || op === 0xF3,
    op => op === 0xE4,
    op => op === 0xF4,
    op => op === 0xE5,
    op => op === 0xE6 || op === 0xE7,
    op => op >= 0xE8 && op <= 0xEF,
    op => op === 0xF5,
    op => op === 0xF6 || op === 0xF7,
    op => op >= 0xF8 && op <= 0xFF,
  ];
  const KIND = Uint8Array.from({ length: 256 }, (_, op) => { const k = CASES.findIndex(test => test(op)); return k < 0 ? 255 : k; });

  class Core {
    // device: { readSfr(address, rmw), writeSfr(address, value), tick(cycles),
    //           pendingInterrupt(level), acknowledge(source), returnFromInterrupt(), xpage() }
    constructor({ code, iram, xram, device }) {
      this.code = code;
      this.iram = iram;
      this.xram = xram;
      this.device = device;
      this.trace = [];
      this.tracing = true;
      this.reset();
    }
    reset() {
      this.pc = 0;
      this.acc = 0; this.b = 0; this.psw = 0; this.sp = 0x07; this.dpl = 0; this.dph = 0;
      this.cycles = 0;
      this.inService = []; // priority levels of interrupts being serviced
      this.blockInterrupt = false;
      this.trace = [];
      this.lastInstruction = null;
    }

    // ── Memory access, with a trace for the views ──
    // Access trace for the views. Turned off while running fast; the last steps are traced again.
    note(space, address, value, operation) { if (this.tracing) this.trace.push({ space, address, value, operation }); }
    bank() { return this.psw & 0x18; }
    reg(n) { return this.iram[this.bank() + n]; }
    setReg(n, value) { const at = this.bank() + n; this.iram[at] = value & 0xFF; this.note('data', at, value & 0xFF, 'write'); }
    readDirect(address, rmw = false) {
      if (address < 0x80) { const value = this.iram[address]; this.note('data', address, value, 'read'); return value; }
      let value;
      switch (address) {
        case ACC: value = this.acc; break;
        case B: value = this.b; break;
        case PSW: value = this.psw & 0xFE | this.parity(); break;
        case SP: value = this.sp; break;
        case DPL: value = this.dpl; break;
        case DPH: value = this.dph; break;
        default: value = this.device.readSfr(address, rmw) & 0xFF;
      }
      this.note('sfr', address, value, 'read');
      return value;
    }
    writeDirect(address, value) {
      value &= 0xFF;
      if (address < 0x80) { this.iram[address] = value; this.note('data', address, value, 'write'); return; }
      switch (address) {
        case ACC: this.acc = value; break;
        case B: this.b = value; break;
        case PSW: this.psw = value & 0xFE; break;
        case SP: this.sp = value; break;
        case DPL: this.dpl = value; break;
        case DPH: this.dph = value; break;
        default: this.device.writeSfr(address, value);
      }
      this.sfrWrite = address;
      this.note('sfr', address, value, 'write');
    }
    readIndirect(address) { const value = this.iram[address & 0xFF]; this.note('data', address & 0xFF, value, 'read'); return value; }
    writeIndirect(address, value) { this.iram[address & 0xFF] = value & 0xFF; this.note('data', address & 0xFF, value & 0xFF, 'write'); }
    xramIndex(address) { return address % this.xram.length; } // On-chip XRAM repeats through the 64 KB XDATA space.
    readX(address) { const at = this.xramIndex(address); const value = this.xram[at]; this.note('xdata', at, value, 'read'); return value; }
    writeX(address, value) { const at = this.xramIndex(address); this.xram[at] = value & 0xFF; this.note('xdata', at, value & 0xFF, 'write'); }
    readCode(address) { address &= 0xFFFF; const value = this.code[address]; this.note('code', address, value, 'read'); return value; }
    bitLocation(bit) { return bit < 0x80 ? { byte: 0x20 + (bit >> 3), mask: 1 << (bit & 7) } : { byte: bit & 0xF8, mask: 1 << (bit & 7) }; }
    readBit(bit, rmw = false) { const { byte, mask } = this.bitLocation(bit); return (this.readDirect(byte, rmw) & mask) ? 1 : 0; }
    writeBit(bit, value) {
      const { byte, mask } = this.bitLocation(bit);
      const current = this.readDirect(byte, true); // read-modify-write reads the latch
      this.writeDirect(byte, value ? current | mask : current & ~mask);
    }
    push(value) { this.sp = (this.sp + 1) & 0xFF; this.writeIndirect(this.sp, value); }
    pop() { const value = this.readIndirect(this.sp); this.sp = (this.sp - 1) & 0xFF; return value; }
    get dptr() { return this.dph << 8 | this.dpl; }
    set dptr(value) { this.dph = (value >> 8) & 0xFF; this.dpl = value & 0xFF; }
    get carry() { return this.psw & CY ? 1 : 0; }
    set carry(value) { this.psw = value ? this.psw | CY : this.psw & ~CY; }
    parity() { let value = this.acc, p = 0; while (value) { p ^= value & 1; value >>= 1; } return p; }

    // ── Arithmetic helpers (flags as the 8051 defines them) ──
    add(value, withCarry) {
      const c = withCarry ? this.carry : 0;
      const a = this.acc;
      const sum = a + value + c;
      const ac = ((a & 0x0F) + (value & 0x0F) + c) > 0x0F;
      const ov = ((a ^ sum) & (value ^ sum) & 0x80) !== 0;
      this.psw = (this.psw & ~(CY | AC | OV)) | (sum > 0xFF ? CY : 0) | (ac ? AC : 0) | (ov ? OV : 0);
      this.acc = sum & 0xFF;
    }
    subb(value) {
      const c = this.carry;
      const a = this.acc;
      const diff = a - value - c;
      const ac = ((a & 0x0F) - (value & 0x0F) - c) < 0;
      const ov = ((a ^ value) & (a ^ diff) & 0x80) !== 0;
      this.psw = (this.psw & ~(CY | AC | OV)) | (diff < 0 ? CY : 0) | (ac ? AC : 0) | (ov ? OV : 0);
      this.acc = diff & 0xFF;
    }

    // Relative branch target from the already advanced PC.
    rel(byte) { return (this.pc + (byte << 24 >> 24)) & 0xFFFF; }
    // Operand fetch for the regular ALU rows (ADD/ADDC/ORL/ANL/XRL/SUBB/MOV A,src ...).
    source(low, b1) { return low === 4 ? b1 : low === 5 ? this.readDirect(b1) : low >= 6 && low <= 7 ? this.readIndirect(this.reg(low & 1)) : this.reg(low & 7); }

    // ── One instruction (or interrupt entry). Returns clock cycles used. ──
    step() {
      if (this.trace.length) this.trace = [];
      const level = this.inService.length ? this.inService.at(-1) : -1;
      if (!this.blockInterrupt) {
        const request = this.device.pendingInterrupt(level);
        if (request) {
          this.device.acknowledge(request);
          this.push(this.pc & 0xFF); this.push(this.pc >> 8);
          this.inService.push(request.priority);
          this.pc = request.vector;
          this.lastInstruction = { address: this.pc, text: 'interrupt → ' + request.name, interrupt: request };
          this.cycles += 5; // LCALL into the vector (CIP-51 interrupt response: 5+ clocks)
          this.device.tick(5);
          return 5;
        }
      }
      this.blockInterrupt = false;
      this.sfrWrite = null;
      const start = this.pc;
      const op = this.readCode(start);
      const entry = isa.table[op];
      const b1 = entry.bytes > 1 ? this.readCode(start + 1) : 0;
      const b2 = entry.bytes > 2 ? this.readCode(start + 2) : 0;
      this.pc = (start + entry.bytes) & 0xFFFF;
      let taken = false;
      const n = op & 7, i = op & 1;
      const low = op & 0x0F;
      switch (KIND[op]) {
        case 0: /* op === 0x00 || op === 0xA5 */ break;
        case 1: /* (op & 0x1F) === 0x01 */ this.pc = (this.pc & 0xF800) | (op >> 5) << 8 | b1; taken = true; break; // AJMP
        case 2: /* (op & 0x1F) === 0x11 */ this.push(this.pc & 0xFF); this.push(this.pc >> 8); this.pc = (this.pc & 0xF800) | (op >> 5) << 8 | b1; break; // ACALL
        case 3: /* op === 0x02 */ this.pc = b1 << 8 | b2; break;
        case 4: /* op === 0x12 */ this.push(this.pc & 0xFF); this.push(this.pc >> 8); this.pc = b1 << 8 | b2; break;
        case 5: /* op === 0x22 */ { const high = this.pop(); this.pc = high << 8 | this.pop(); break; }
        case 6: /* op === 0x32 */ {
          const high = this.pop(); this.pc = high << 8 | this.pop();
          this.inService.pop(); this.device.returnFromInterrupt(); this.blockInterrupt = true; break;
        }
        case 7: /* op === 0x03 */ this.acc = (this.acc >> 1 | this.acc << 7) & 0xFF; break;
        case 8: /* op === 0x13 */ { const c = this.acc & 1; this.acc = this.acc >> 1 | this.carry << 7; this.carry = c; break; }
        case 9: /* op === 0x23 */ this.acc = (this.acc << 1 | this.acc >> 7) & 0xFF; break;
        case 10: /* op === 0x33 */ { const c = this.acc >> 7; this.acc = (this.acc << 1 | this.carry) & 0xFF; this.carry = c; break; }
        case 11: /* op === 0x04 */ this.acc = (this.acc + 1) & 0xFF; break;
        case 12: /* op === 0x05 */ this.writeDirect(b1, this.readDirect(b1, true) + 1); break;
        case 13: /* op === 0x06 || op === 0x07 */ { const at = this.reg(i); this.writeIndirect(at, this.readIndirect(at) + 1); break; }
        case 14: /* op >= 0x08 && op <= 0x0F */ this.setReg(n, this.reg(n) + 1); break;
        case 15: /* op === 0x14 */ this.acc = (this.acc - 1) & 0xFF; break;
        case 16: /* op === 0x15 */ this.writeDirect(b1, this.readDirect(b1, true) - 1); break;
        case 17: /* op === 0x16 || op === 0x17 */ { const at = this.reg(i); this.writeIndirect(at, this.readIndirect(at) - 1); break; }
        case 18: /* op >= 0x18 && op <= 0x1F */ this.setReg(n, this.reg(n) - 1); break;
        case 19: /* op === 0x10 */ if (this.readBit(b1, true)) { this.writeBit(b1, 0); this.pc = this.rel(b2); taken = true; } break; // JBC
        case 20: /* op === 0x20 */ if (this.readBit(b1)) { this.pc = this.rel(b2); taken = true; } break;
        case 21: /* op === 0x30 */ if (!this.readBit(b1)) { this.pc = this.rel(b2); taken = true; } break;
        case 22: /* op === 0x40 */ if (this.carry) { this.pc = this.rel(b1); taken = true; } break;
        case 23: /* op === 0x50 */ if (!this.carry) { this.pc = this.rel(b1); taken = true; } break;
        case 24: /* op === 0x60 */ if (!this.acc) { this.pc = this.rel(b1); taken = true; } break;
        case 25: /* op === 0x70 */ if (this.acc) { this.pc = this.rel(b1); taken = true; } break;
        case 26: /* op === 0x80 */ this.pc = this.rel(b1); break;
        case 27: /* op >= 0x24 && op <= 0x2F */ this.add(this.source(low, b1), false); break;
        case 28: /* op >= 0x34 && op <= 0x3F */ this.add(this.source(low, b1), true); break;
        case 29: /* op >= 0x94 && op <= 0x9F */ this.subb(this.source(low, b1)); break;
        case 30: /* op >= 0x42 && op <= 0x6F && (op & 0x0F) >= 2 */ {
          const fn = op < 0x50 ? (a, b) => a | b : op < 0x60 ? (a, b) => a & b : (a, b) => a ^ b;
          if (low === 2) this.writeDirect(b1, fn(this.readDirect(b1, true), this.acc));
          else if (low === 3) this.writeDirect(b1, fn(this.readDirect(b1, true), b2));
          else this.acc = fn(this.acc, this.source(low, b1));
          break;
        }
        case 31: /* op === 0x72 */ this.carry = this.carry | this.readBit(b1); break;
        case 32: /* op === 0xA0 */ this.carry = this.carry | (this.readBit(b1) ^ 1); break;
        case 33: /* op === 0x82 */ this.carry = this.carry & this.readBit(b1); break;
        case 34: /* op === 0xB0 */ this.carry = this.carry & (this.readBit(b1) ^ 1); break;
        case 35: /* op === 0x73 */ this.pc = (this.acc + this.dptr) & 0xFFFF; break;
        case 36: /* op === 0x74 */ this.acc = b1; break;
        case 37: /* op === 0x75 */ this.writeDirect(b1, b2); break;
        case 38: /* op === 0x76 || op === 0x77 */ this.writeIndirect(this.reg(i), b1); break;
        case 39: /* op >= 0x78 && op <= 0x7F */ this.setReg(n, b1); break;
        case 40: /* op === 0x83 */ this.acc = this.readCode((this.acc + this.pc) & 0xFFFF); break;
        case 41: /* op === 0x93 */ this.acc = this.readCode((this.acc + this.dptr) & 0xFFFF); break;
        case 42: /* op === 0x84 */ { // DIV AB
          const a = this.acc, b = this.b;
          this.psw &= ~(CY | OV);
          if (b === 0) this.psw |= OV; else { this.acc = Math.floor(a / b); this.b = a % b; }
          break;
        }
        case 43: /* op === 0xA4 */ { // MUL AB
          const product = this.acc * this.b;
          this.acc = product & 0xFF; this.b = product >> 8;
          this.psw = (this.psw & ~(CY | OV)) | (product > 0xFF ? OV : 0);
          break;
        }
        case 44: /* op === 0x85 */ this.writeDirect(b2, this.readDirect(b1)); break; // source b1, destination b2
        case 45: /* op === 0x86 || op === 0x87 */ this.writeDirect(b1, this.readIndirect(this.reg(i))); break;
        case 46: /* op >= 0x88 && op <= 0x8F */ this.writeDirect(b1, this.reg(n)); break;
        case 47: /* op === 0x90 */ this.dptr = b1 << 8 | b2; break;
        case 48: /* op === 0x92 */ this.writeBit(b1, this.carry); break;
        case 49: /* op === 0xA2 */ this.carry = this.readBit(b1); break;
        case 50: /* op === 0xA3 */ this.dptr = (this.dptr + 1) & 0xFFFF; break;
        case 51: /* op === 0xA6 || op === 0xA7 */ this.writeIndirect(this.reg(i), this.readDirect(b1)); break;
        case 52: /* op >= 0xA8 && op <= 0xAF */ this.setReg(n, this.readDirect(b1)); break;
        case 53: /* op === 0xB2 */ this.writeBit(b1, this.readBit(b1, true) ^ 1); break;
        case 54: /* op === 0xB3 */ this.carry = this.carry ^ 1; break;
        case 55: /* op >= 0xB4 && op <= 0xBF */ { // CJNE
          const left = op === 0xB4 || op === 0xB5 ? this.acc : op <= 0xB7 ? this.readIndirect(this.reg(i)) : this.reg(n);
          const right = op === 0xB5 ? this.readDirect(b1) : b1;
          this.carry = left < right ? 1 : 0;
          if (left !== right) { this.pc = this.rel(b2); taken = true; }
          break;
        }
        case 56: /* op === 0xC0 */ this.push(this.readDirect(b1)); break;
        case 57: /* op === 0xD0 */ { const value = this.pop(); this.writeDirect(b1, value); break; }
        case 58: /* op === 0xC2 */ this.writeBit(b1, 0); break;
        case 59: /* op === 0xC3 */ this.carry = 0; break;
        case 60: /* op === 0xD2 */ this.writeBit(b1, 1); break;
        case 61: /* op === 0xD3 */ this.carry = 1; break;
        case 62: /* op === 0xC4 */ this.acc = (this.acc << 4 | this.acc >> 4) & 0xFF; break;
        case 63: /* op === 0xC5 */ { const value = this.readDirect(b1); this.writeDirect(b1, this.acc); this.acc = value; break; }
        case 64: /* op === 0xC6 || op === 0xC7 */ { const at = this.reg(i), value = this.readIndirect(at); this.writeIndirect(at, this.acc); this.acc = value; break; }
        case 65: /* op >= 0xC8 && op <= 0xCF */ { const value = this.reg(n); this.setReg(n, this.acc); this.acc = value; break; }
        case 66: /* op === 0xD4 */ { // DA A
          let a = this.acc, c = this.carry;
          if ((a & 0x0F) > 9 || this.psw & AC) { a += 6; if (a > 0xFF) c = 1; }
          if ((a >> 4) > 9 || c) { a += 0x60; if (a > 0xFF) c = 1; }
          this.acc = a & 0xFF; this.carry = c;
          break;
        }
        case 67: /* op === 0xD5 */ { const value = (this.readDirect(b1, true) - 1) & 0xFF; this.writeDirect(b1, value); if (value) { this.pc = this.rel(b2); taken = true; } break; }
        case 68: /* op === 0xD6 || op === 0xD7 */ {
          const at = this.reg(i), value = this.readIndirect(at);
          this.writeIndirect(at, (value & 0xF0) | (this.acc & 0x0F)); this.acc = (this.acc & 0xF0) | (value & 0x0F); break;
        }
        case 69: /* op >= 0xD8 && op <= 0xDF */ { const value = (this.reg(n) - 1) & 0xFF; this.setReg(n, value); if (value) { this.pc = this.rel(b1); taken = true; } break; }
        case 70: /* op === 0xE0 */ this.acc = this.readX(this.dptr); break;
        case 71: /* op === 0xE2 || op === 0xE3 */ this.acc = this.readX(this.device.xpage() << 8 | this.reg(op & 1)); break;
        case 72: /* op === 0xF0 */ this.writeX(this.dptr, this.acc); break;
        case 73: /* op === 0xF2 || op === 0xF3 */ this.writeX(this.device.xpage() << 8 | this.reg(op & 1), this.acc); break;
        case 74: /* op === 0xE4 */ this.acc = 0; break;
        case 75: /* op === 0xF4 */ this.acc = ~this.acc & 0xFF; break;
        case 76: /* op === 0xE5 */ this.acc = this.readDirect(b1); break;
        case 77: /* op === 0xE6 || op === 0xE7 */ this.acc = this.readIndirect(this.reg(i)); break;
        case 78: /* op >= 0xE8 && op <= 0xEF */ this.acc = this.reg(n); break;
        case 79: /* op === 0xF5 */ this.writeDirect(b1, this.acc); break;
        case 80: /* op === 0xF6 || op === 0xF7 */ this.writeIndirect(this.reg(i), this.acc); break;
        case 81: /* op >= 0xF8 && op <= 0xFF */ this.setReg(n, this.acc); break;
        default: throw new Error('Unimplemented opcode 0x' + op.toString(16));
      }
      // Writes to interrupt enable/priority registers delay interrupt acceptance by one instruction.
      if (this.sfrWrite !== null && INTERRUPT_SFRS.has(this.sfrWrite)) this.blockInterrupt = true;
      const cycles = Array.isArray(entry.cycles) ? entry.cycles[taken ? 1 : 0] : entry.cycles;
      this.cycles += cycles;
      this.lastInstruction = { address: start, opcode: op, bytes: entry.bytes, cycles };
      this.device.tick(cycles);
      return cycles;
    }
  }
  window.ChipOpenboxMcs51Core = Object.freeze({ Core });
})();
