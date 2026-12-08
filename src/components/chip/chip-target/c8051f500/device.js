'use strict';
// C8051F500 device behaviour around the CIP-51 core: paged SFR storage, ports,
// Timers 0-3, the PCA watchdog, the system clock and interrupt selection.
// Register addresses, pages, reset values and vectors come from sfr-map.js (datasheet).
// What is simulated is listed in `coverage`; other SFRs store values without behaviour.
// No DOM access.
(() => {
  const map = window.ChipOpenboxC8051F500Sfrs;
  const ALL = 'all';
  const coverage = Object.freeze([
    'CIP-51 instruction set with datasheet clock cycles',
    'SFR paging (SFRPAGE, automatic page stack on interrupts)',
    'Ports P0-P4: latches, push-pull / open-drain, crossbar enable, pin inputs (placeholders until a board drives them)',
    'Timers 0 and 1 (modes 0-3, SYSCLK, /4, /12, /48 clocks); Timers 2 and 3 (16-bit auto-reload and split 8-bit)',
    'PCA watchdog enabled at reset (Module 5, SYSCLK/12, /4 or SYSCLK)',
    'Internal 24 MHz oscillator with the IFCN divider (reset: 187.5 kHz)',
    'Interrupt enables, two priority levels, vectors and hardware-cleared flags'
  ]);
  const notSimulated = Object.freeze([
    'Analog (ADC, comparators, voltage reference), UART, SPI, SMBus, CAN and LIN transfers',
    'External oscillator and clock multiplier, PCA capture/compare/PWM outputs, EMIF',
    'Flash self-programming (PSCTL / FLKEY), counter inputs and gated timers from pins'
  ]);

  // Register storage: one byte per register in map order ("slot"). Slots are resolved once
  // here so the per-instruction paths (SFR bus, timers, watchdog, interrupts) do array access only.
  const registers = map.registers;
  const slotOf = new Map(registers.map((register, slot) => [register, slot]));
  const nameSlot = new Map(); // first register with each name (as the datasheet lists it)
  const pageTables = new Map(); // page -> Int16Array over 0x80-0xFF, -1 where the page has no register
  const table = page => { if (!pageTables.has(page)) pageTables.set(page, new Int16Array(128).fill(-1)); return pageTables.get(page); };
  registers.forEach((register, slot) => {
    if (register.address >= 0x80 && register.address <= 0xFF) table(register.page === ALL ? ALL : register.page)[register.address - 0x80] = slot;
    if (!nameSlot.has(register.name)) nameSlot.set(register.name, slot);
  });
  const allPages = table(ALL);
  // SFR access selects the page-specific register when one exists, otherwise the "all pages" register.
  const slotAt = (page, address) => {
    if (address < 0x80 || address > 0xFF) return -1;
    const own = pageTables.get(page);
    const slot = own ? own[address - 0x80] : -1;
    return slot >= 0 ? slot : allPages[address - 0x80];
  };
  const slotFor = (name, page) => {
    const slot = nameSlot.get(name);
    if (slot === undefined) return -1;
    return page === undefined ? slot : slotAt(page, registers[slot].address);
  };
  const registerAt = (page, address) => registers[slotAt(page, address)] || null;
  // Slots of the registers the per-instruction paths use (an object literal keeps property access fast).
  const S = {
    SFRPAGE: slotFor('SFRPAGE'),
    SFRNEXT: slotFor('SFRNEXT'),
    SFRLAST: slotFor('SFRLAST'),
    SFR0CN: slotFor('SFR0CN'),
    IE: slotFor('IE'),
    TCON: slotFor('TCON'),
    TMOD: slotFor('TMOD'),
    CKCON: slotFor('CKCON'),
    TL0: slotFor('TL0'),
    TH0: slotFor('TH0'),
    TL1: slotFor('TL1'),
    TH1: slotFor('TH1'),
    PCA0MD: slotFor('PCA0MD'),
    PCA0CN: slotFor('PCA0CN'),
    PCA0L: slotFor('PCA0L'),
    PCA0H: slotFor('PCA0H'),
    PCA0CPL5: slotFor('PCA0CPL5'),
    PCA0CPH5: slotFor('PCA0CPH5'),
    XBR2: slotFor('XBR2'),
    EMI0CN: slotFor('EMI0CN'),
    CLKSEL: slotFor('CLKSEL'),
    OSCICN: slotFor('OSCICN'),
  };
  const PRESCALE_T01 = 0, PRESCALE_PCA = 3, T01_DIVIDERS = [12, 4, 48, 0]; // CKCON SCA: SYSCLK/12, /4, /48, EXTCLK/8 (not simulated)
  const timer23Slots = [2, 3].map(n => ({ n, prescale: n - 1, cn: slotFor('TMR' + n + 'CN', 0x00), l: slotFor('TMR' + n + 'L'), h: slotFor('TMR' + n + 'H'), rll: slotFor('TMR' + n + 'RLL'), rlh: slotFor('TMR' + n + 'RLH') }));
  const portSlots = [0, 1, 2, 3, 4].map(port => ({
    latch: slotFor('P' + port), mdout: slotFor('P' + port + 'MDOUT', 0x0F), mdin: port < 4 ? slotFor('P' + port + 'MDIN', 0x0F) : -1
  }));
  const portOfSlot = new Int8Array(registers.length).fill(-1);
  portSlots.forEach(({ latch }, port) => { if (latch >= 0) portOfSlot[latch] = port; });

  // Hardware page used by each interrupt when SFR automatic paging is on (CAN0 lives on page 0xC).
  const interruptPage = name => /CAN/.test(name) ? 0x0C : 0x00;
  // "EX0 (IE.0)" -> { register: 'IE', bit: 0 }
  const location = text => {
    const match = /\(([A-Z0-9]+)\.(\d)\)/.exec(text || '');
    return match ? { register: match[1], bit: Number(match[2]) } : null;
  };
  const interrupts = map.interrupts.map(source => {
    const page = interruptPage(source.name);
    const enableAt = location(source.enable), priorityAt = location(source.priority);
    const flagsAt = (source.flags || []).map(location).filter(Boolean);
    return {
      ...source, enableAt, priorityAt, flagsAt, page,
      // Resolved slots for the per-instruction interrupt check.
      enableSlot: enableAt ? slotFor(enableAt.register) : -1,
      prioritySlot: priorityAt ? slotFor(priorityAt.register, 0x00) : -1,
      flagSlots: flagsAt.map(({ register, bit }) => ({
        slot: slotFor(register, page), bit,
        // TFnL only requests an interrupt when TFnLEN (bit 5) is set.
        gate: /^TMR[23]CN$/.test(register) && bit === 6 ? 0x20 : 0
      }))
    };
  });

  class Device {
    constructor() {
      this.v = new Uint8Array(registers.length); // register values by slot
      this.inputs = Array.from({ length: 5 }, () => 0xFF); // external pin levels (placeholder: pulled high)
      this.events = [];
      this.resetCause = 'power-on';
      this.prescale = new Float64Array(4); // clock prescaler phases: Timers 0/1, Timer 2, Timer 3, PCA
      this.reset('power-on');
    }
    // ── Reset ──
    reset(cause = 'pin') {
      registers.forEach((register, slot) => {
        let value = register.reset ?? 0;
        if (register.name === 'RSTSRC') value = { 'power-on': 0x02, pin: 0x01, watchdog: 0x08, software: 0x10, 'missing-clock': 0x04 }[cause] ?? 0;
        this.v[slot] = value;
      });
      this.resetCause = cause;
      this.prescale.fill(0);
      this.pageStack = [];
      this.resetRequest = null;
      this.events = [];
      this.debt = 0;
      this.clockWrites = (this.clockWrites || 0) + 1; // the reset clock applies again
      this.schedule();
    }
    // ── Raw register access by name; a page selects that page's register at the same address ──
    get(name, page) { this.settle(); const slot = slotFor(name, page); return slot < 0 ? 0 : this.v[slot]; }
    set(name, value, page) { this.settle(); const slot = slotFor(name, page); if (slot >= 0) this.v[slot] = value; this.schedule(); }
    bit(name, bit) { return (this.get(name) >> bit) & 1; }
    setBit(name, bit, on) { const value = this.get(name); this.set(name, on ? value | 1 << bit : value & ~(1 << bit)); }
    get page() { return this.v[S.SFRPAGE]; }
    interruptsEnabled() { return !!(this.v[S.IE] & 0x80); } // EA; not affected by counters, so no settle
    register(address, page = this.page) { return registerAt(page, address); }

    // ── SFR bus used by the core ──
    readSfr(address, rmw) {
      this.settle();
      const slot = slotAt(this.v[S.SFRPAGE], address);
      if (slot < 0) return 0; // reserved location
      // Port reads return pin levels; read-modify-write instructions read the latch.
      const port = portOfSlot[slot];
      if (port >= 0 && !rmw) return this.pins(port);
      return this.v[slot];
    }
    writeSfr(address, value) {
      this.settle();
      this.store(address, value);
      this.schedule();
    }
    store(address, value) {
      const slot = slotAt(this.v[S.SFRPAGE], address);
      if (slot < 0) return;
      const old = this.v[slot], v = this.v;
      switch (slot) {
        case S.PCA0MD: {
          // WDLCK keeps the watchdog on; CPS/CIDL are frozen while it runs.
          let next = value;
          if (old & 0x20) next |= 0x40;
          if (old & 0x40) next = (next & ~0x8E) | (old & 0x8E);
          v[slot] = next;
          this.event('Watchdog ' + ((next & 0x40) ? 'enabled' : 'disabled') + ' (PCA0MD = 0x' + hex(next) + ')');
          return;
        }
        case S.PCA0CPH5:
          if (v[S.PCA0MD] & 0x40) { v[slot] = v[S.PCA0H] + v[S.PCA0CPL5]; return; } // watchdog update: reload PCA0H + offset
          break;
        case S.PCA0L: case S.PCA0H:
          if (v[S.PCA0MD] & 0x40) return; // not writable while the watchdog runs
          break;
        case S.SFR0CN: v[slot] = value & 0x01; return;
        case S.OSCICN:
          this.clockWrites++;
          v[slot] = (value & ~0x18) | 0x10; // IFRDY reads 1: the oscillator settles at once here
          this.event('System clock ' + formatHz(this.sysclk()));
          return;
        case S.CLKSEL: this.clockWrites++; v[slot] = value & 0x03; this.event('Clock source ' + ['internal oscillator', 'external oscillator (not simulated)', 'clock multiplier (not simulated)', 'reserved'][value & 3]); return;
        case S.XBR2:
          if ((old ^ value) & 0x40) this.event('Crossbar ' + (value & 0x40 ? 'enabled: port outputs drive pins' : 'disabled: port outputs released'));
          break;
      }
      if (registers[slot].name === 'RSTSRC') {
        if (value & 0x10) this.resetRequest = 'software';
        v[slot] = (old & ~0x26) | (value & 0x26); // writable enables: C0RSEF, MCDRSF, PORSF
        return;
      }
      v[slot] = value;
    }
    xpage() { return this.v[S.EMI0CN]; }
    event(text) { this.events.push(text); }

    // ── Ports ──
    portIndex(register) { return portOfSlot[slotOf.get(register)] ?? -1; }
    latch(port) { return this.v[portSlots[port].latch]; }
    // Digital level at each pin of a port.
    pins(port) {
      const slots = portSlots[port], input = this.inputs[port];
      const latch = this.v[slots.latch];
      const pushPull = this.v[slots.mdout];
      const digital = slots.mdin >= 0 ? this.v[slots.mdin] : 0xFF;
      let level;
      if (!(this.v[S.XBR2] & 0x40)) level = input;                // outputs disabled
      else level = (pushPull & latch) | (~pushPull & latch & input); // push-pull drives 0 and 1; open-drain drives 0 only
      return level & digital & 0xFF;                                // analog mode: digital input reads 0
    }
    pinState(port) {
      const crossbar = (this.v[S.XBR2] >> 6) & 1;
      const pushPull = this.v[portSlots[port].mdout];
      const latch = this.latch(port), levels = this.pins(port);
      return Array.from({ length: 8 }, (_, b) => {
        const mask = 1 << b;
        const driving = !!(crossbar && ((pushPull & mask) || !(latch & mask)));
        return { port, bit: b, level: (levels & mask) ? 1 : 0, driving, mode: pushPull & mask ? 'push-pull' : 'open-drain', input: (this.inputs[port] & mask) ? 1 : 0 };
      });
    }
    setInput(port, bit, level) { this.inputs[port] = level ? this.inputs[port] | 1 << bit : this.inputs[port] & ~(1 << bit); }

    // ── Clock ──
    sysclk() {
      if ((this.v[S.CLKSEL] & 3) !== 0) return 0;
      const oscicn = this.v[S.OSCICN];
      if (!(oscicn & 0x80)) return 0; // internal oscillator disabled
      return 24000000 / (128 >> (oscicn & 7)); // IFCN 000 = /128 (reset) ... 111 = /1
    }

    // ── Time passes: timers and watchdog ──
    // Cycles are collected as debt and applied when software touches an SFR or when the
    // debt reaches the next possible overflow (schedule), so flags, interrupts and watchdog
    // resets still appear on the instruction where they happen.
    tick(cycles) {
      this.debt += cycles;
      if (this.debt >= this.next) this.settle();
    }
    settle() {
      const cycles = this.debt;
      if (!cycles) return;
      this.debt = 0;
      this.timers01(cycles);
      this.timer23(timer23Slots[0], cycles);
      this.timer23(timer23Slots[1], cycles);
      this.watchdog(cycles);
      this.schedule();
    }
    // Clock cycles until the earliest counter overflow (the only moments a flag or reset can change).
    schedule() {
      const v = this.v;
      let next = Infinity;
      const cyclesFor = (ticks, fast, divider, phase) => fast ? ticks : divider ? ticks * divider - this.prescale[phase] : Infinity;
      const ckcon = v[S.CKCON], tmod = v[S.TMOD], tcon = v[S.TCON], divider = T01_DIVIDERS[ckcon & 3];
      for (let timer = 0; timer < 2; timer++) {
        const mode = (tmod >> (timer * 4)) & 3, counter = (tmod >> (timer * 4 + 2)) & 1;
        const fast = (ckcon >> (timer ? 3 : 2)) & 1;
        if (counter || (timer === 1 && mode === 3)) continue;
        const at = ticks => { next = Math.min(next, cyclesFor(ticks, fast, divider, PRESCALE_T01)); };
        if (timer === 0 && mode === 3) {
          if (tcon & 0x10) at(256 - v[S.TL0]);
          if (tcon & 0x40) at(256 - v[S.TH0]);
          continue;
        }
        if (!((tcon >> (timer ? 6 : 4)) & 1)) continue;
        const tl = v[timer ? S.TL1 : S.TL0], th = v[timer ? S.TH1 : S.TH0];
        at(mode === 2 ? 256 - tl : mode === 0 ? 0x2000 - (th << 5 | (tl & 0x1F)) : 0x10000 - (th << 8 | tl));
      }
      for (const t of timer23Slots) {
        const cn = v[t.cn];
        if (!(cn & 0x04) || (cn & 0x01)) continue;
        const lowFast = (ckcon >> (t.n === 2 ? 4 : 6)) & 1, highFast = (ckcon >> (t.n === 2 ? 5 : 7)) & 1;
        if (cn & 0x08) {
          next = Math.min(next, cyclesFor(256 - v[t.l], lowFast, 12, t.prescale), cyclesFor(256 - v[t.h], highFast, 12, t.prescale));
        } else next = Math.min(next, cyclesFor(0x10000 - (v[t.h] << 8 | v[t.l]), lowFast, 12, t.prescale));
      }
      const md = v[S.PCA0MD], cps = (md >> 1) & 7, pcaDivider = cps === 0 ? 12 : cps === 1 ? 4 : cps === 4 ? 1 : 0;
      if (((md & 0x40) || (v[S.PCA0CN] & 0x40)) && pcaDivider) next = Math.min(next, cyclesFor(256 - v[S.PCA0L], pcaDivider === 1, pcaDivider, PRESCALE_PCA));
      this.next = Math.max(1, next);
    }
    prescaled(cycles, divider, index) {
      const phase = this.prescale[index] + cycles;
      if (phase < divider) { this.prescale[index] = phase; return 0; }
      const ticks = Math.floor(phase / divider);
      this.prescale[index] = phase - ticks * divider;
      return ticks;
    }
    timers01(cycles) {
      const v = this.v, ckcon = v[S.CKCON], tmod = v[S.TMOD], tcon = v[S.TCON];
      const divider = T01_DIVIDERS[ckcon & 3];
      const slow = divider ? this.prescaled(cycles, divider, PRESCALE_T01) : 0;
      if (!(tcon & 0x50)) return; // TR0 and TR1 off
      this.timer01(0, (ckcon >> 2) & 1 ? cycles : slow, tmod, tcon);
      this.timer01(1, (ckcon >> 3) & 1 ? cycles : slow, tmod, tcon);
    }
    timer01(timer, ticks, tmod, tcon) {
      const v = this.v;
      const mode = (tmod >> (timer * 4)) & 3, counter = (tmod >> (timer * 4 + 2)) & 1;
      if (counter || !ticks) return; // counting pin edges is not simulated
      if (timer === 1 && mode === 3) return; // Timer 1 holds in mode 3
      if (timer === 0 && mode === 3) {
        // Split: TL0 under TR0/TF0, TH0 under TR1/TF1.
        if (tcon & 0x10) this.count8(S.TL0, ticks, S.TCON, 0x20, -1);
        if (tcon & 0x40) this.count8(S.TH0, ticks, S.TCON, 0x80, -1);
        return;
      }
      if (!((tcon >> (timer ? 6 : 4)) & 1)) return;
      const tl = timer ? S.TL1 : S.TL0, th = timer ? S.TH1 : S.TH0, flag = timer ? 0x80 : 0x20;
      if (mode === 2) { this.count8(tl, ticks, S.TCON, flag, th); return; }
      const bits = mode === 0 ? 13 : 16;
      let value = mode === 0 ? (v[th] << 5 | (v[tl] & 0x1F)) : (v[th] << 8 | v[tl]);
      value += ticks;
      if (value >= 1 << bits) { value &= (1 << bits) - 1; v[S.TCON] |= flag; }
      if (mode === 0) { v[th] = value >> 5; v[tl] = (v[tl] & 0xE0) | (value & 0x1F); }
      else { v[th] = value >> 8; v[tl] = value; }
    }
    // 8-bit counter: each overflow sets the flag bits and restarts from the reload register (or 0).
    count8(slot, ticks, flagSlot, flag, reloadSlot) {
      const v = this.v;
      let value = v[slot] + ticks;
      while (value > 0xFF) { v[flagSlot] |= flag; value = (reloadSlot >= 0 ? v[reloadSlot] : 0) + (value - 0x100); }
      v[slot] = value;
    }
    timer23(t, cycles) {
      const v = this.v, cn = v[t.cn];
      if (!(cn & 0x04)) return; // TRn
      if (cn & 0x01) return; // external clock / 8 is not simulated
      const ckcon = v[S.CKCON];
      const lowFast = (ckcon >> (t.n === 2 ? 4 : 6)) & 1, highFast = (ckcon >> (t.n === 2 ? 5 : 7)) & 1;
      const slow = this.prescaled(cycles, 12, t.prescale);
      if (cn & 0x08) { // split 8-bit timers
        const lowTicks = lowFast ? cycles : slow, highTicks = highFast ? cycles : slow;
        if (lowTicks) this.count8(t.l, lowTicks, t.cn, 0x40, t.rll);
        if (highTicks) this.count8(t.h, highTicks, t.cn, 0x80, t.rlh);
        return;
      }
      const ticks = lowFast ? cycles : slow;
      if (!ticks) return;
      let value = (v[t.h] << 8 | v[t.l]) + ticks;
      const reload = v[t.rlh] << 8 | v[t.rll];
      while (value > 0xFFFF) {
        v[t.cn] |= (cn & 0x20) ? 0xC0 : 0x80; // TFnH; TFnL also set when TFnLEN
        value = reload + (value - 0x10000);
      }
      v[t.h] = value >> 8; v[t.l] = value;
    }
    watchdog(cycles) {
      const v = this.v, md = v[S.PCA0MD];
      const wdt = (md >> 6) & 1;
      if (!wdt && !(v[S.PCA0CN] & 0x40)) return; // watchdog off and CR clear
      const cps = (md >> 1) & 7;
      const divider = cps === 0 ? 12 : cps === 1 ? 4 : cps === 4 ? 1 : 0;
      if (!divider) return; // timer-0, ECI and external clock sources are not simulated
      let ticks = this.prescaled(cycles, divider, PRESCALE_PCA);
      while (ticks > 0) {
        const room = 0x100 - v[S.PCA0L]; // PCA ticks until PCA0L overflows
        if (ticks < room) { v[S.PCA0L] += ticks; return; }
        ticks -= room;
        v[S.PCA0L] = 0;
        if (wdt && v[S.PCA0H] === v[S.PCA0CPH5]) {
          this.resetRequest = 'watchdog';
          this.event('Watchdog reset: PCA0H matched PCA0CPH5 at a PCA0L overflow');
        }
        v[S.PCA0H]++;
        if (!v[S.PCA0H]) v[S.PCA0CN] |= 0x80; // CF
        if (this.resetRequest) return;
      }
    }

    // ── Interrupts ──
    flagged(source) {
      for (const { slot, bit, gate } of source.flagSlots) {
        const value = this.v[slot];
        if (gate && !(value & gate)) continue;
        if ((value >> bit) & 1) return true;
      }
      return false;
    }
    enabled(source) { return source.enableSlot >= 0 && (this.v[source.enableSlot] >> source.enableAt.bit) & 1; }
    priority(source) { return source.prioritySlot >= 0 && (this.v[source.prioritySlot] >> source.priorityAt.bit) & 1 ? 1 : 0; }
    pendingInterrupt(level) {
      if (!(this.v[S.IE] & 0x80)) return null; // EA
      let best = null;
      for (const source of interrupts) {
        if (!this.enabled(source) || !this.flagged(source)) continue;
        const priority = this.priority(source);
        if (priority <= level) continue;
        if (!best || priority > best.priority) best = { ...source, priority };
      }
      return best;
    }
    acknowledge(request) {
      // Flags the hardware clears on vectoring (Table 14.1).
      if (request.clearedByHardware) for (const { register, bit } of request.flagsAt) {
        if (register === 'TCON' && (bit === 1 || bit === 3) && !((this.get('TCON') >> (bit - 1)) & 1)) continue; // level-triggered INTn
        this.setBit(register, bit, 0);
      }
      if (this.v[S.SFR0CN] & 1) { // SFRPGEN: push the page and switch to the source's page
        this.v[S.SFRLAST] = this.v[S.SFRNEXT];
        this.v[S.SFRNEXT] = this.v[S.SFRPAGE];
        this.v[S.SFRPAGE] = request.page;
      }
    }
    returnFromInterrupt() {
      if (this.v[S.SFR0CN] & 1) {
        this.v[S.SFRPAGE] = this.v[S.SFRNEXT];
        this.v[S.SFRNEXT] = this.v[S.SFRLAST];
      }
    }
    // Readable list of SFRs for the views, with values.
    snapshot() {
      this.settle();
      return registers.map((register, slot) => ({ ...register, value: this.v[slot] }));
    }
  }
  const hex = value => value.toString(16).toUpperCase().padStart(2, '0');
  const formatHz = hz => !hz ? 'stopped / not simulated' : hz >= 1e6 ? (hz / 1e6).toFixed(hz % 1e6 ? 3 : 0) + ' MHz' : (hz / 1e3).toFixed(1) + ' kHz';

  // Live values for the functional unit boxes (unit-details.js ids): [block, unit, text].
  function liveUnits(session) {
    const device = session.device, core = session.core, state = session.lastState || session.state();
    const h = (value, digits = 2) => '0x' + value.toString(16).toUpperCase().padStart(digits, '0');
    const last = space => [...state.trace].reverse().find(item => item.space === space);
    const timer = n => {
      const value = n < 2 ? device.get('TH' + n) << 8 | device.get('TL' + n) : device.get('TMR' + n + 'H') << 8 | device.get('TMR' + n + 'L');
      const running = n < 2 ? (device.get('TCON') >> (n ? 6 : 4)) & 1 : (device.get('TMR' + n + 'CN') >> 2) & 1;
      return 'T' + n + ' ' + h(value, 4) + (running ? ' · run' : ' · stop');
    };
    const sfr = last('sfr'), data = last('data');
    const serving = core.inService.length ? state.last?.interrupt?.name || 'interrupt' : null;
    const pending = interrupts.filter(source => device.flagged(source)).map(source => source.name);
    const ports = [0, 1, 2, 3, 4];
    const psw = state.psw;
    return [
      ['pc', 'pc', 'PC ' + h(state.pc, 4)],
      ['pc', 'address', 'fetch ' + h(state.pc, 4)],
      ['pipeline', 'buffer', state.next ? Array.from({ length: state.next.bytes }, (_, i) => h(session.code[(state.pc + i) & 0xFFFF]).slice(2)).join(' ') : '—'],
      ['control', 'decode', state.next ? state.next.text.slice(0, 24) : '—'],
      ['alu', 'flags', 'CY' + (psw >> 7 & 1) + ' AC' + (psw >> 6 & 1) + ' OV' + (psw >> 2 & 1) + ' P' + (psw & 1)],
      ['registers', 'acc', 'ACC ' + h(state.acc)],
      ['registers', 'b', 'B ' + h(state.b)],
      ['registers', 'psw', 'PSW ' + h(psw) + ' · bank ' + state.bank],
      ['pointers', 'dptr', 'DPTR ' + h(state.dptr, 4)],
      ['pointers', 'sp', 'SP ' + h(state.sp)],
      ['sram-address', 'address', data ? data.operation + ' ' + h(data.address) : '—'],
      ['sfr-interface', 'page', 'SFRPAGE ' + h(device.page)],
      ['sfr-interface', 'address', sfr ? sfr.operation + ' ' + h(sfr.address) : '—'],
      ['interrupts', 'enable', 'IE ' + h(device.get('IE')) + (device.bit('IE', 7) ? ' · EA on' : ' · EA off')],
      ['interrupts', 'flags', pending.length ? 'pending ' + pending.join(', ').slice(0, 18) : 'none pending'],
      ['interrupts', 'handler', serving ? 'serving ' + serving : 'main program'],
      ['power-control', 'pcon', 'PCON ' + h(device.get('PCON'))],
      ['reset', 'src', 'RSTSRC ' + h(device.get('RSTSRC')) + ' · ' + device.resetCause],
      ['timers', 't0', timer(0)], ['timers', 't1', timer(1)], ['timers', 't2', timer(2)], ['timers', 't3', timer(3)],
      ['timers', 'control', 'TMOD ' + h(device.get('TMOD')) + ' TCON ' + h(device.get('TCON'))],
      ['pca', 'counter', 'PCA0 ' + h(device.get('PCA0H') << 8 | device.get('PCA0L'), 4)],
      ['pca', 'control', device.bit('PCA0MD', 6) ? 'watchdog running' : 'watchdog off'],
      ['ports', 'latch', 'latch ' + ports.map(p => h(device.latch(p)).slice(2)).join(' ')],
      ['ports', 'pads', 'pins ' + ports.map(p => h(device.pins(p)).slice(2)).join(' ')],
      ['ports', 'config', 'MDOUT ' + ports.map(p => h(device.get('P' + p + 'MDOUT', 0x0F)).slice(2)).join(' ')],
      ['crossbar', 'regs', 'XBR2 ' + h(device.get('XBR2', 0x0F)) + (device.bit('XBR2', 6) ? ' · on' : ' · off')]
    ];
  }
  // What the chip view needs to execute programs on this target.
  const sfrNames = {};
  for (const register of map.registers) if ((register.page === ALL || register.page === 0) && !(register.name in sfrNames)) sfrNames[register.name] = register.address;
  const execution = Object.freeze({
    label: 'C8051F500', core: 'mcs51', buildProfiles: Object.freeze(['c8051f500']),
    memory: Object.freeze({ code: 0x10000, iram: 0x100, xram: 0x1000 }),
    create: () => new Device(), sfrNames, coverage, notSimulated, formatHz, liveUnits
  });
  window.ChipOpenboxC8051F500Device = Object.freeze({ Device, interrupts, coverage, notSimulated, registers: map.registers, formatHz, execution });
})();
