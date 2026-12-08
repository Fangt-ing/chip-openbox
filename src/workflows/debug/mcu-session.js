'use strict';
// MCU execution session: programs an image into a chip model, then resets, steps and
// runs it. Owns timing and stop conditions; no DOM. The chip component renders state.
(() => {
  const isa = window.ChipOpenboxMcs51;
  // Jumps without side effects: when one targets itself the CPU state cannot change until a
  // counter overflows or an interrupt arrives. LJMP, AJMP (all pages), SJMP, JB, JNB, JC, JNC, JZ, JNZ.
  const SELF_LOOPS = new Set([0x02, 0x80, 0x20, 0x30, 0x40, 0x50, 0x60, 0x70, ...Array.from({ length: 8 }, (_, page) => page << 5 | 0x01)]);

  class Session {
    // target: { device (instance), memory: { code, iram, xram }, buildProfiles: [...], sfrNames }
    constructor(target) {
      this.target = target;
      this.device = target.device;
      this.code = new Uint8Array(target.memory.code).fill(0xFF); // erased Flash reads 0xFF
      this.iram = new Uint8Array(target.memory.iram);
      this.xram = new Uint8Array(target.memory.xram);
      this.core = new window.ChipOpenboxMcs51Core.Core({ code: this.code, iram: this.iram, xram: this.xram, device: this.device });
      this.image = null;
      this.breakpoints = new Set();
      this.resets = [];
      this.lines = [];
      this.symbols = [];
      this.stop = null;
      this.elapsed = 0;
    }
    // ── Programming ──
    compatible(image) {
      return !!image && this.target.buildProfiles.includes(image.profileId);
    }
    program(image) {
      if (!this.compatible(image)) {
        throw new Error('This image was built for "' + (image?.target || 'unknown') + '". ' +
          this.target.label + ' accepts images from the ' + this.target.buildProfiles.join(' / ') + ' build target.');
      }
      for (const byte of image.bytes) if (byte.address >= this.code.length) throw new Error('Image byte 0x' + byte.address.toString(16) + ' is outside ' + this.code.length + ' bytes of Flash.');
      this.code.fill(0xFF);
      for (const byte of image.bytes) this.code[byte.address] = byte.value;
      this.image = image;
      this.lines = (image.debug?.lines || []).slice().sort((a, b) => a.address - b.address);
      this.symbols = image.debug?.symbols || [];
      this.reset('power-on');
    }
    // ── Reset: SFRs and core to reset values. RAM keeps its contents except at power-on. ──
    reset(cause = 'pin') {
      if (cause === 'power-on') { this.iram.fill(0); this.xram.fill(0); } // simulator default; real power-up RAM is undefined
      this.device.reset(cause);
      this.core.reset();
      this.resets.push({ cause, cycle: 0 });
      this.stop = null;
      this.elapsed = 0; // seconds of simulated time
    }
    // ── Execution ──
    step() {
      this.core.tracing = true;
      const before = this.core.pc;
      const cycles = this.core.step();
      this.account(cycles);
      return this.after(before);
    }
    // Run up to `cycles` clock cycles; stops early at breakpoints, resets or a self-loop.
    run(cycles, { maxInstructions = 400000 } = {}) {
      const core = this.core, device = this.device, code = this.code, breakpoints = this.breakpoints;
      core.tracing = false;
      let used = 0, count = 0, outcome = null;
      // Simulated time is added in one go; the clock only changes on OSCICN / CLKSEL writes.
      let clock = device.clockWrites, hz = device.sysclk(), unaccounted = 0;
      while (used < cycles && count < maxInstructions) {
        const before = core.pc;
        const spent = core.step();
        used += spent; count++; unaccounted += spent;
        if (device.clockWrites !== clock) {
          if (hz) this.elapsed += unaccounted / hz;
          unaccounted = 0; clock = device.clockWrites; hz = device.sysclk();
        }
        // Full check only when something can stop the run: a reset request, a self-loop or erased Flash.
        if (device.resetRequest || core.pc === before || code[core.pc] === 0xFF) {
          if (hz) this.elapsed += unaccounted / hz;
          unaccounted = 0;
          outcome = this.after(before);
          if (outcome.stop) break;
          hz = device.sysclk(); clock = device.clockWrites; // a reset restores the reset clock
          // A pure self-loop ("sjmp ." or polling a flag with jb/jnb/jc/jz ...) changes nothing until
          // the next counter overflow, so jump to the last loop pass before it.
          if (core.pc === before && SELF_LOOPS.has(code[before]) && !core.lastInstruction?.interrupt) {
            const passes = Math.floor(Math.min(cycles - used, device.next - device.debt) / spent) - 1;
            if (passes > 0) {
              const skipped = passes * spent;
              core.cycles += skipped; device.tick(skipped);
              used += skipped; unaccounted += skipped;
            }
          }
        }
        if (breakpoints.size && count > 1 && breakpoints.has(core.pc)) { outcome = { stop: 'breakpoint', message: 'Breakpoint at ' + this.where(core.pc) }; break; }
      }
      if (hz) this.elapsed += unaccounted / hz;
      return { cycles: used, instructions: count, ...(outcome || {}) };
    }
    account(cycles) {
      const hz = this.device.sysclk();
      if (hz) this.elapsed += cycles / hz;
    }
    after(before) {
      if (this.device.resetRequest) {
        const cause = this.device.resetRequest;
        this.reset(cause);
        return { stop: 'reset', message: (cause === 'watchdog' ? 'Watchdog reset' : 'Software reset') + ' · the program restarts from 0x0000' };
      }
      const last = this.core.lastInstruction;
      // "sjmp ." (SDCC's end of main) or any jump to itself: nothing else can happen
      // unless an interrupt is enabled, so a run stops here.
      if (last && last.address === before && this.core.pc === before && !last.interrupt) {
        if (!this.device.interruptsEnabled()) return { stop: 'idle-loop', message: 'Program waits in an endless loop at ' + this.where(before) + ' with interrupts off' };
      }
      if (this.code[this.core.pc] === 0xFF && this.code[(this.core.pc + 1) & 0xFFFF] === 0xFF) {
        return { stop: 'erased', message: 'Program counter reached erased Flash at 0x' + hex(this.core.pc, 4) };
      }
      return {};
    }
    // ── Views ──
    symbolAt(address, space = 'CODE') {
      let best = null;
      for (const symbol of this.symbols) if (symbol.space === space && symbol.address <= address && (!best || symbol.address > best.address)) best = symbol;
      return best;
    }
    where(address) {
      const symbol = this.symbolAt(address);
      return '0x' + hex(address, 4) + (symbol ? ' (' + symbol.name + (address > symbol.address ? '+' + (address - symbol.address) : '') + ')' : '');
    }
    sourceLine(address) {
      let best = null;
      for (const line of this.lines) { if (line.address > address) break; best = line; }
      // Ignore a line far away (e.g. library code without C lines).
      const symbol = this.symbolAt(address);
      if (best && symbol && best.address < symbol.address) return null;
      return best;
    }
    disassemble(address, count = 1) {
      const sfrNames = this.target.sfrNames || {};
      const names = Object.fromEntries(Object.entries(sfrNames).map(([name, value]) => [value, name]));
      const labels = new Map(this.symbols.filter(symbol => symbol.space === 'CODE').map(symbol => [symbol.address, symbol.name]));
      const rows = [];
      let at = address;
      for (let i = 0; i < count; i++) {
        const decoded = isa.decode(a => this.code[a & 0xFFFF], at, { sfrNames: names, symbol: value => labels.get(value) || null });
        rows.push(decoded);
        at = (at + decoded.bytes) & 0xFFFF;
      }
      return rows;
    }
    state() {
      const core = this.core;
      const bank = (core.psw >> 3) & 3;
      return {
        pc: core.pc, acc: core.acc, b: core.b, psw: core.psw | core.parity(), sp: core.sp, dptr: core.dptr, bank,
        registers: Array.from(this.iram.slice(bank * 8, bank * 8 + 8)),
        cycles: core.cycles, seconds: this.elapsed, sysclk: this.device.sysclk(),
        inService: core.inService.slice(), last: core.lastInstruction, trace: core.trace.slice(),
        next: this.disassemble(core.pc, 1)[0], line: this.sourceLine(core.pc), symbol: this.symbolAt(core.pc),
        events: this.device.events.splice(0)
      };
    }
  }
  const hex = (value, digits = 2) => value.toString(16).toUpperCase().padStart(digits, '0');
  window.ChipOpenboxMcuSession = Object.freeze({ Session });
})();
