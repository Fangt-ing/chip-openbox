'use strict';
// MCS-51 instruction set shared by the scripts toolchain (assembler, disassembler)
// and the chip executor. One table, so encoding, decoding and timing cannot drift apart.
// Clock cycles: CIP-51 core, C8051F50x-F51x datasheet Rev. 1.0, Table 11.1.
// A pair [n, m] means n cycles when the branch is not taken and m when it is taken.
(() => {
  const table = new Array(256);
  function def(op, mnemonic, operands, bytes, cycles) {
    if (table[op]) throw new Error('Duplicate opcode 0x' + op.toString(16));
    table[op] = Object.freeze({ op, mnemonic, operands: Object.freeze(operands), bytes, cycles });
  }
  const rn = (base, mnemonic, before, after, bytes, cycles) => {
    for (let n = 0; n < 8; n++) def(base + n, mnemonic, [...before, 'R' + n, ...after], bytes, cycles);
  };
  const ri = (base, mnemonic, before, after, bytes, cycles) => {
    for (let i = 0; i < 2; i++) def(base + i, mnemonic, [...before, '@R' + i, ...after], bytes, cycles);
  };
  // Absolute jumps/calls: opcode carries address bits 10..8.
  for (let page = 0; page < 8; page++) {
    def(page << 5 | 0x01, 'ajmp', ['addr11'], 2, 3);
    def(page << 5 | 0x11, 'acall', ['addr11'], 2, 3);
  }
  def(0x00, 'nop', [], 1, 1);
  def(0x02, 'ljmp', ['addr16'], 3, 4);
  def(0x03, 'rr', ['A'], 1, 1);
  def(0x04, 'inc', ['A'], 1, 1);
  def(0x05, 'inc', ['direct'], 2, 2);
  ri(0x06, 'inc', [], [], 1, 2);
  rn(0x08, 'inc', [], [], 1, 1);
  def(0x10, 'jbc', ['bit', 'rel'], 3, [3, 4]);
  def(0x12, 'lcall', ['addr16'], 3, 4);
  def(0x13, 'rrc', ['A'], 1, 1);
  def(0x14, 'dec', ['A'], 1, 1);
  def(0x15, 'dec', ['direct'], 2, 2);
  ri(0x16, 'dec', [], [], 1, 2);
  rn(0x18, 'dec', [], [], 1, 1);
  def(0x20, 'jb', ['bit', 'rel'], 3, [3, 4]);
  def(0x22, 'ret', [], 1, 5);
  def(0x23, 'rl', ['A'], 1, 1);
  for (const [base, mnemonic] of [[0x20, 'add'], [0x30, 'addc'], [0x90, 'subb']]) {
    def(base + 4, mnemonic, ['A', '#data'], 2, 2);
    def(base + 5, mnemonic, ['A', 'direct'], 2, 2);
    ri(base + 6, mnemonic, ['A'], [], 1, 2);
    rn(base + 8, mnemonic, ['A'], [], 1, 1);
  }
  def(0x30, 'jnb', ['bit', 'rel'], 3, [3, 4]);
  def(0x32, 'reti', [], 1, 5);
  def(0x33, 'rlc', ['A'], 1, 1);
  def(0x40, 'jc', ['rel'], 2, [2, 3]);
  for (const [base, mnemonic] of [[0x40, 'orl'], [0x50, 'anl'], [0x60, 'xrl']]) {
    def(base + 2, mnemonic, ['direct', 'A'], 2, 2);
    def(base + 3, mnemonic, ['direct', '#data'], 3, 3);
    def(base + 4, mnemonic, ['A', '#data'], 2, 2);
    def(base + 5, mnemonic, ['A', 'direct'], 2, 2);
    ri(base + 6, mnemonic, ['A'], [], 1, 2);
    rn(base + 8, mnemonic, ['A'], [], 1, 1);
  }
  def(0x50, 'jnc', ['rel'], 2, [2, 3]);
  def(0x60, 'jz', ['rel'], 2, [2, 3]);
  def(0x70, 'jnz', ['rel'], 2, [2, 3]);
  def(0x72, 'orl', ['C', 'bit'], 2, 2);
  def(0x73, 'jmp', ['@A+DPTR'], 1, 3);
  def(0x74, 'mov', ['A', '#data'], 2, 2);
  def(0x75, 'mov', ['direct', '#data'], 3, 3);
  ri(0x76, 'mov', [], ['#data'], 2, 2);
  rn(0x78, 'mov', [], ['#data'], 2, 2);
  def(0x80, 'sjmp', ['rel'], 2, 3);
  def(0x82, 'anl', ['C', 'bit'], 2, 2);
  def(0x83, 'movc', ['A', '@A+PC'], 1, 3);
  def(0x84, 'div', ['AB'], 1, 8);
  def(0x85, 'mov', ['direct', 'direct'], 3, 3); // Encoded source first, then destination.
  ri(0x86, 'mov', ['direct'], [], 2, 2);
  rn(0x88, 'mov', ['direct'], [], 2, 2);
  def(0x90, 'mov', ['DPTR', '#data16'], 3, 3);
  def(0x92, 'mov', ['bit', 'C'], 2, 2);
  def(0x93, 'movc', ['A', '@A+DPTR'], 1, 3);
  def(0xA0, 'orl', ['C', '/bit'], 2, 2);
  def(0xA2, 'mov', ['C', 'bit'], 2, 2);
  def(0xA3, 'inc', ['DPTR'], 1, 1);
  def(0xA4, 'mul', ['AB'], 1, 4);
  def(0xA5, 'reserved', [], 1, 1); // Unused opcode; the CIP-51 treats it as NOP.
  ri(0xA6, 'mov', [], ['direct'], 2, 2);
  rn(0xA8, 'mov', [], ['direct'], 2, 2);
  def(0xB0, 'anl', ['C', '/bit'], 2, 2);
  def(0xB2, 'cpl', ['bit'], 2, 2);
  def(0xB3, 'cpl', ['C'], 1, 1);
  def(0xB4, 'cjne', ['A', '#data', 'rel'], 3, [3, 4]);
  def(0xB5, 'cjne', ['A', 'direct', 'rel'], 3, [3, 4]);
  ri(0xB6, 'cjne', [], ['#data', 'rel'], 3, [4, 5]);
  rn(0xB8, 'cjne', [], ['#data', 'rel'], 3, [3, 4]);
  def(0xC0, 'push', ['direct'], 2, 2);
  def(0xC2, 'clr', ['bit'], 2, 2);
  def(0xC3, 'clr', ['C'], 1, 1);
  def(0xC4, 'swap', ['A'], 1, 1);
  def(0xC5, 'xch', ['A', 'direct'], 2, 2);
  ri(0xC6, 'xch', ['A'], [], 1, 2);
  rn(0xC8, 'xch', ['A'], [], 1, 1);
  def(0xD0, 'pop', ['direct'], 2, 2);
  def(0xD2, 'setb', ['bit'], 2, 2);
  def(0xD3, 'setb', ['C'], 1, 1);
  def(0xD4, 'da', ['A'], 1, 1);
  def(0xD5, 'djnz', ['direct', 'rel'], 3, [3, 4]);
  ri(0xD6, 'xchd', ['A'], [], 1, 2);
  rn(0xD8, 'djnz', [], ['rel'], 2, [2, 3]);
  def(0xE0, 'movx', ['A', '@DPTR'], 1, 3);
  for (let i = 0; i < 2; i++) def(0xE2 + i, 'movx', ['A', '@R' + i], 1, 3);
  def(0xE4, 'clr', ['A'], 1, 1);
  def(0xE5, 'mov', ['A', 'direct'], 2, 2);
  ri(0xE6, 'mov', ['A'], [], 1, 2);
  rn(0xE8, 'mov', ['A'], [], 1, 1);
  def(0xF0, 'movx', ['@DPTR', 'A'], 1, 3);
  for (let i = 0; i < 2; i++) def(0xF2 + i, 'movx', ['@R' + i, 'A'], 1, 3);
  def(0xF4, 'cpl', ['A'], 1, 1);
  def(0xF5, 'mov', ['direct', 'A'], 2, 2);
  ri(0xF6, 'mov', [], ['A'], 1, 2);
  rn(0xF8, 'mov', [], ['A'], 1, 1);
  for (let op = 0; op < 256; op++) if (!table[op]) throw new Error('Missing opcode 0x' + op.toString(16));

  // Operand kinds that consume encoded bytes after the opcode.
  const valueKinds = new Set(['#data', '#data16', 'direct', 'bit', '/bit', 'rel', 'addr11', 'addr16']);
  // Index: mnemonic -> list of opcodes, for the assembler's operand-pattern match.
  const byMnemonic = new Map();
  for (const entry of table) {
    if (entry.mnemonic === 'reserved') continue;
    if (!byMnemonic.has(entry.mnemonic)) byMnemonic.set(entry.mnemonic, []);
    byMnemonic.get(entry.mnemonic).push(entry);
  }

  // Standard 8051 SFR and bit names. Device files add their own SFRs on top.
  const sfrNames = Object.freeze({
    P0: 0x80, SP: 0x81, DPL: 0x82, DPH: 0x83, PCON: 0x87, TCON: 0x88, TMOD: 0x89, TL0: 0x8A, TL1: 0x8B,
    TH0: 0x8C, TH1: 0x8D, P1: 0x90, SCON: 0x98, SBUF: 0x99, P2: 0xA0, IE: 0xA8, P3: 0xB0, IP: 0xB8,
    PSW: 0xD0, ACC: 0xE0, B: 0xF0
  });
  const bitNames = Object.freeze({
    IT0: 0x88, IE0: 0x89, IT1: 0x8A, IE1: 0x8B, TR0: 0x8C, TF0: 0x8D, TR1: 0x8E, TF1: 0x8F,
    RI: 0x98, TI: 0x99, RB8: 0x9A, TB8: 0x9B, REN: 0x9C, SM2: 0x9D, SM1: 0x9E, SM0: 0x9F,
    EX0: 0xA8, ET0: 0xA9, EX1: 0xAA, ET1: 0xAB, ES: 0xAC, EA: 0xAF,
    PX0: 0xB8, PT0: 0xB9, PX1: 0xBA, PT1: 0xBB, PS: 0xBC,
    P: 0xD0, F1: 0xD1, OV: 0xD2, RS0: 0xD3, RS1: 0xD4, F0: 0xD5, AC: 0xD6, CY: 0xD7
  });

  // Bit address -> "byte.bit" text, as the datasheet and listings write it.
  function bitText(bit, names = {}) {
    const byte = bit < 0x80 ? 0x20 + (bit >> 3) : bit & 0xF8;
    const byteName = names[byte] || '0x' + byte.toString(16).toUpperCase().padStart(2, '0');
    return byteName + '.' + (bit & 7);
  }
  const hex = (value, digits) => '0x' + value.toString(16).toUpperCase().padStart(digits, '0');

  // Decode one instruction from a byte reader. Returns operand values and text.
  function decode(read, address, options = {}) {
    const opcode = read(address);
    const entry = table[opcode];
    const operands = [];
    let offset = 1;
    const sfrs = options.sfrNames || {};
    const symbol = options.symbol || (() => null);
    for (const kind of entry.operands) {
      if (!valueKinds.has(kind)) { operands.push({ kind, text: kind === 'A' ? 'a' : kind === 'C' ? 'c' : kind.toLowerCase() }); continue; }
      if (kind === '#data16' || kind === 'addr16') {
        const value = read(address + offset) << 8 | read(address + offset + 1);
        offset += 2;
        const name = kind === 'addr16' ? symbol(value) : null;
        operands.push({ kind, value, text: (kind === '#data16' ? '#' : '') + (name || hex(value, 4)) });
        continue;
      }
      const raw = read(address + offset++);
      if (kind === 'addr11') {
        const value = ((address + entry.bytes) & 0xF800) | (opcode >> 5) << 8 | raw;
        operands.push({ kind, value, text: symbol(value) || hex(value, 4) });
      } else if (kind === 'rel') {
        const value = (address + entry.bytes + (raw << 24 >> 24)) & 0xFFFF;
        operands.push({ kind, value, text: symbol(value) || hex(value, 4) });
      } else if (kind === 'direct') {
        operands.push({ kind, value: raw, text: raw >= 0x80 && sfrs[raw] ? sfrs[raw] : hex(raw, 2) });
      } else if (kind === 'bit' || kind === '/bit') {
        operands.push({ kind, value: raw, text: (kind === '/bit' ? '/' : '') + (options.bitName?.(raw) || bitText(raw, sfrs)) });
      } else {
        operands.push({ kind, value: raw, text: '#' + hex(raw, 2) });
      }
    }
    // MOV direct,direct stores the source byte first.
    if (opcode === 0x85) [operands[0], operands[1]] = [operands[1], operands[0]];
    const mnemonic = entry.mnemonic === 'reserved' ? 'nop' : entry.mnemonic;
    return { address, opcode, entry, bytes: entry.bytes, operands,
      text: mnemonic + (operands.length ? ' ' + operands.map(item => item.text).join(', ') : '') };
  }

  window.ChipOpenboxMcs51 = Object.freeze({ table: Object.freeze(table), byMnemonic, valueKinds, sfrNames, bitNames, bitText, decode });
})();
