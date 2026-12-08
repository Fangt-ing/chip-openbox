'use strict';
// Browser linker for SDCC 8051 modules produced by mcs51-assembler.js.
// It follows sdld's rules for the areas SDCC emits: CODE areas are concatenated
// from 0x0000 in first-appearance order; register banks, bit variables and data
// share internal RAM; the stack (SSEG) starts after the last allocated byte; XDATA
// areas fill on-chip XRAM. Missing symbols are looked up in the SDCC library through
// a caller-supplied loader (the library sources are compiled online).
// No DOM access.
(() => {
  const asm = window.ChipOpenboxMcs51Assembler;
  const hex = (value, digits = 4) => '0x' + value.toString(16).toUpperCase().padStart(digits, '0');

  // memory: { code, iram, xram } sizes in bytes; loadLibrary(symbol) -> Promise<module|null>.
  async function link(modules, { memory = { code: 0x10000, iram: 0x100, xram: 0x1000 }, loadLibrary = async () => null, signal } = {}) {
    const errors = [];
    const all = [...modules];
    const libraryReasons = new Map();
    const tried = new Set();
    // ── Resolve externals, pulling library modules on demand ──
    for (;;) {
      const defined = globalDefinitions(all, errors);
      const missing = [];
      for (const module of all) for (const symbol of module.externals) {
        if (!defined.has(symbol) && !linkerSymbol(symbol) && !tried.has(symbol)) missing.push({ symbol, by: module.name });
      }
      if (!missing.length) break;
      let added = false;
      for (const { symbol, by } of missing) {
        // A module loaded for an earlier symbol may already define this one.
        if (tried.has(symbol) || globalDefinitions(all, []).has(symbol)) continue;
        tried.add(symbol);
        if (signal?.aborted) throw signal.reason || new Error('Build cancelled');
        const module = await loadLibrary(symbol);
        if (module && !all.some(item => item.name === module.name)) {
          all.push(module);
          libraryReasons.set(module.name, { symbol, by });
          added = true;
        }
      }
      if (!added) break;
    }
    const definitions = globalDefinitions(all, errors);
    for (const module of all) for (const symbol of module.externals) {
      if (!definitions.has(symbol) && !linkerSymbol(symbol)) {
        errors.push({ module: module.name, message: 'Undefined symbol ' + symbol + ' (referenced in ' + module.file + ')' });
      }
    }

    // ── Merge areas by name in first-appearance order ──
    const areas = new Map();
    for (const module of all) for (const name of module.areaOrder) {
      const part = module.areas.get(name);
      if (!areas.has(name)) areas.set(name, { name, space: part.space, abs: part.abs, ovr: part.ovr, pag: part.pag, parts: [], size: 0, base: 0 });
      const area = areas.get(name);
      if (area.space !== part.space) errors.push({ module: module.name, message: 'Area ' + name + ' declared as ' + part.space + ' and ' + area.space });
      const offset = area.abs || area.ovr ? 0 : area.size;
      area.parts.push({ module, part, offset });
      area.size = area.abs ? Math.max(area.size, part.size) : area.ovr ? Math.max(area.size, part.size) : area.size + part.size;
    }

    // ── Place areas ──
    const byName = name => areas.get(name);
    const ordered = space => [...areas.values()].filter(area => area.space === space);
    const usage = { code: [], iram: new Array(memory.iram).fill(null), xram: [] };
    // CODE: relocatable areas back to back from 0; absolute ones where written.
    let codeTop = 0;
    for (const area of ordered('CODE')) {
      if (area.abs) continue;
      area.base = codeTop;
      codeTop += area.size;
    }
    // Internal RAM.
    const claim = (start, size, owner) => {
      for (let i = start; i < start + size; i++) {
        if (i >= memory.iram) { errors.push({ message: owner + ' does not fit in ' + memory.iram + ' bytes of internal RAM' }); return; }
        usage.iram[i] = owner;
      }
    };
    for (const area of ordered('DATA')) {
      const bank = /^REG_BANK_([0-3])$/.exec(area.name);
      if (bank) { area.base = Number(bank[1]) * 8; claim(area.base, area.size, area.name); }
    }
    for (const area of ordered('DATA')) if (area.abs) {
      // Absolute DATA (e.g. RSEG equates, IABS __at variables): claim only emitted bytes.
      for (const { part } of area.parts) for (const item of part.items) if (item.size) claim(item.offset, item.size, area.name);
    }
    const bits = ordered('BIT').reduce((total, area) => { area.base = total; return total + area.size; }, 0);
    if (bits > 128) errors.push({ message: 'Bit variables need ' + bits + ' bits; 128 are bit-addressable' });
    if (bits) claim(0x20, Math.ceil(bits / 8), 'BSEG');
    const fit = (area, limit) => {
      for (let start = 0; start + area.size <= limit; start++) {
        if (usage.iram.slice(start, start + area.size).every(owner => owner === null)) { area.base = start; claim(start, area.size, area.name); return; }
      }
      errors.push({ message: area.name + ' (' + area.size + ' bytes) does not fit in ' + (limit === 0x80 ? 'directly addressable' : 'internal') + ' RAM' });
    };
    const special = new Set(['SSEG', 'ISEG']);
    for (const area of ordered('DATA')) if (!area.abs && !/^REG_BANK_/.test(area.name) && !special.has(area.name) && area.size) fit(area, 0x80);
    if (byName('ISEG')?.size) fit(byName('ISEG'), memory.iram);
    const stack = byName('SSEG');
    const lastUsed = usage.iram.reduce((last, owner, index) => owner ? index : last, -1);
    if (stack) {
      stack.base = lastUsed + 1;
      if (stack.base + stack.size > memory.iram) errors.push({ message: 'No internal RAM left for the stack' });
    }
    // XDATA: paged area first (MOVX @Ri), then the rest.
    let xTop = 0;
    for (const area of [...ordered('XDATA')].sort((a, b) => (b.pag ? 1 : 0) - (a.pag ? 1 : 0))) {
      if (area.abs) continue;
      area.base = xTop;
      xTop += area.size;
      if (area.pag && area.size > 256) errors.push({ message: 'PSEG exceeds one 256-byte XDATA page' });
    }
    if (xTop > memory.xram) errors.push({ message: 'XDATA needs ' + xTop + ' bytes; on-chip XRAM has ' + memory.xram });

    // ── Symbol values ──
    const symbolTable = new Map();
    const valueOf = (module, entry) => {
      if (entry.kind === 'equ') {
        if (entry.value !== undefined) return entry.value;
        return asm.evaluate(entry.node, symbol => resolveIn(module, symbol), entry.here !== undefined ? placeLocal(module, entry.area, entry.here) : undefined);
      }
      return placeLocal(module, entry.area, entry.offset);
    };
    function placeLocal(module, areaName, offset) {
      const area = areas.get(areaName);
      if (area.abs) return offset;
      const part = area.parts.find(item => item.module === module);
      return area.base + part.offset + offset;
    }
    function resolveIn(module, symbol) {
      const local = module.symbols.get(symbol);
      if (local) return valueOf(module, local);
      if (asm.predefinedValue(symbol) !== undefined) return asm.predefinedValue(symbol);
      const global = definitions.get(symbol);
      if (global) return valueOf(global.module, global.entry);
      const special = linkerSymbol(symbol);
      if (special) return special(areas, memory);
      throw new asm.Unresolved(symbol);
    }
    for (const [name, { module, entry }] of definitions) {
      try { symbolTable.set(name, { name, value: valueOf(module, entry), module: module.name, space: entry.area ? areas.get(entry.area).space : 'ABS' }); }
      catch (error) { errors.push({ module: module.name, message: error.message }); }
    }

    // ── Encode ──
    const code = new Map();
    const placed = [];
    for (const module of all) for (const item of module.items) {
      const area = areas.get(item.area);
      if (area.space !== 'CODE') continue;
      const address = placeLocal(module, item.area, item.offset);
      let bytes = null;
      try { bytes = asm.encode(item, address, symbol => resolveIn(module, symbol)); }
      catch (error) {
        errors.push({ module: module.name, line: item.line, message: error.message, text: item.text });
        continue;
      }
      placed.push({ address, item, module, bytes });
      if (!bytes) continue;
      bytes.forEach((value, i) => {
        const at = address + i;
        if (at >= memory.code) errors.push({ module: module.name, line: item.line, message: 'Code beyond ' + hex(memory.code) });
        else if (code.has(at)) errors.push({ module: module.name, line: item.line, message: 'Code overlaps at ' + hex(at) });
        code.set(at, value);
      });
    }
    placed.sort((a, b) => a.address - b.address);
    const bytes = [...code].sort((a, b) => a[0] - b[0]).map(([address, value]) => ({ address, value }));
    return {
      ok: !errors.length, errors, modules: all, areas, symbols: symbolTable, placed, bytes,
      libraryReasons, memory, stackStart: stack ? stack.base : null, iramUsage: usage.iram, xdataTop: xTop, codeTop
    };
  }

  function globalDefinitions(modules, errors) {
    const definitions = new Map();
    for (const module of modules) for (const name of module.globals) {
      const entry = module.symbols.get(name);
      if (!entry) continue;
      const existing = definitions.get(name);
      if (existing) {
        // Identical absolute definitions (e.g. SFR equates from one header) may repeat.
        const same = entry.kind === 'equ' && existing.entry.kind === 'equ' && entry.value !== undefined && entry.value === existing.entry.value;
        if (!same && !errors.some(error => error.message.startsWith('Symbol ' + name + ' '))) {
          errors.push({ module: module.name, message: 'Symbol ' + name + ' is defined in both ' + existing.module.file + ' and ' + module.file });
        }
        continue;
      }
      definitions.set(name, { module, entry });
    }
    return definitions;
  }
  // Linker-defined area symbols: s_<AREA> start, l_<AREA> length; l_IRAM internal RAM size.
  function linkerSymbol(symbol) {
    const match = /^([sl])_(\w+)$/.exec(symbol);
    if (!match) return null;
    return (areas, memory) => {
      if (match[2] === 'IRAM') return match[1] === 's' ? 0 : memory.iram;
      const area = areas.get(match[2]);
      if (!area) return 0;
      return match[1] === 's' ? area.base : area.size;
    };
  }

  // ── Outputs for the Link and Export stages ──
  function intelHex(bytes) {
    const lines = [];
    const record = (address, type, data) => {
      const body = [data.length, (address >> 8) & 0xFF, address & 0xFF, type, ...data];
      const sum = (-body.reduce((total, value) => total + value, 0)) & 0xFF;
      lines.push(':' + [...body, sum].map(value => value.toString(16).toUpperCase().padStart(2, '0')).join(''));
    };
    let row = [];
    const flush = () => { if (row.length) record(row[0].address, 0, row.map(byte => byte.value)); row = []; };
    for (const byte of bytes) {
      if (row.length && (row.length === 16 || byte.address !== row.at(-1).address + 1)) flush();
      row.push(byte);
    }
    flush();
    record(0, 1, []);
    return lines.join('\n') + '\n';
  }

  function mapText(result, profile) {
    const rows = [];
    const { memory } = result;
    const percent = (used, total) => (100 * used / total).toFixed(1) + '%';
    const iramUsed = result.iramUsage.filter(Boolean).length;
    rows.push(profile.label + ' · memory map (SDCC areas placed by the browser linker)', '');
    rows.push('Memory use');
    rows.push('  CODE   ' + String(result.codeTop).padStart(6) + ' of ' + memory.code + ' bytes Flash  (' + percent(result.codeTop, memory.code) + ')');
    rows.push('  DATA   ' + String(iramUsed).padStart(6) + ' of ' + memory.iram + ' bytes internal RAM before the stack');
    rows.push('  XDATA  ' + String(result.xdataTop).padStart(6) + ' of ' + memory.xram + ' bytes on-chip XRAM');
    if (result.stackStart !== null) rows.push('  Stack  starts at ' + hex(result.stackStart, 2) + ' and grows up to 0xFF (' + (memory.iram - result.stackStart) + ' bytes free)');
    rows.push('', 'Areas', '  Area       Space  Start   Size   Modules');
    for (const area of result.areas.values()) {
      if (!area.size && area.name !== 'SSEG') continue;
      const size = area.space === 'BIT' ? area.size + ' bits' : area.size + ' B';
      const start = area.space === 'BIT' ? 'bit ' + hex(area.base, 2) : area.space === 'DATA' ? hex(area.base, 2) : hex(area.base);
      rows.push('  ' + area.name.padEnd(10) + ' ' + area.space.padEnd(6) + ' ' + (area.abs ? 'ABS' : start).padEnd(7) + ' ' + size.padEnd(6) + ' ' +
        area.parts.filter(part => part.part.size).map(part => part.module.file).join(', '));
    }
    rows.push('', 'Internal RAM (DATA/IDATA) layout');
    for (let row = 0; row < memory.iram; row += 32) {
      const cells = result.iramUsage.slice(row, row + 32).map((owner, i) => {
        if (result.stackStart !== null && row + i >= result.stackStart) return 's';
        if (!owner) return '.';
        return owner.startsWith('REG_BANK') ? 'r' : owner === 'BSEG' ? 'b' : owner === 'DSEG' ? 'd' : owner === 'OSEG' ? 'o' : owner === 'ISEG' ? 'i' : 'a';
      }).join('');
      rows.push('  ' + hex(row, 2) + '  ' + cells);
    }
    rows.push('  r register bank · b bit variables · d data · o overlay · i idata · a absolute · s stack · . free');
    rows.push('', 'Modules');
    for (const module of result.modules) {
      const reason = result.libraryReasons.get(module.name);
      rows.push('  ' + module.file.padEnd(28) + (reason ? 'SDCC library · pulled in for ' + reason.symbol + ' (used by ' + reason.by + ')' : 'project source'));
    }
    rows.push('', 'Symbols (global)', '  Value   Space  Symbol                       Module');
    const symbols = [...result.symbols.values()].filter(entry => entry.space !== 'ABS' || !/^_?[A-Z0-9_]+$/.test(entry.name) || entry.name.startsWith('__'))
      .sort((a, b) => a.space.localeCompare(b.space) || a.value - b.value);
    for (const entry of symbols) rows.push('  ' + hex(entry.value).padEnd(7) + ' ' + entry.space.padEnd(6) + ' ' + entry.name.padEnd(28) + ' ' + entry.module);
    const sfrCount = result.symbols.size - symbols.length;
    if (sfrCount) rows.push('  … ' + sfrCount + ' absolute SFR / bit names from headers not listed');
    return rows.join('\n') + '\n';
  }

  // Disassembly of the linked image with labels and the C lines SDCC recorded.
  function disassembly(result, profile) {
    const isa = window.ChipOpenboxMcs51;
    const image = new Map(result.bytes.map(byte => [byte.address, byte.value]));
    const labels = new Map();
    for (const entry of result.symbols.values()) if (entry.space === 'CODE') {
      if (!labels.has(entry.value)) labels.set(entry.value, []);
      labels.get(entry.value).push(entry.name);
    }
    // Module-local labels too, so branches read as names.
    for (const module of result.modules) for (const entry of module.symbols.values()) {
      if (entry.kind !== 'label' || result.areas.get(entry.area)?.space !== 'CODE' || /^\d+\$$/.test(entry.name)) continue;
      const area = result.areas.get(entry.area);
      const part = area.parts.find(item => item.module === module);
      const address = area.abs ? entry.offset : area.base + part.offset + entry.offset;
      if (!labels.has(address)) labels.set(address, []);
      if (!labels.get(address).includes(entry.name)) labels.get(address).push(entry.name);
    }
    const symbol = address => labels.get(address)?.[0] || null;
    const sfrs = Object.fromEntries(Object.entries(profile.sfrNames || isa.sfrNames).map(([name, address]) => [address, name]));
    const rows = [profile.label + ' · linked program, decoded from the image bytes', ''];
    let lastC = null, lastArea = null;
    for (const { address, item, module, bytes } of result.placed) {
      if (!bytes || !bytes.length) continue;
      if (item.area !== lastArea) { rows.push('', '; ── area ' + item.area + ' ──'); lastArea = item.area; }
      for (const name of labels.get(address) || []) rows.push(name + ':');
      const cKey = item.cLine ? module.file + ':' + item.cLine.line : null;
      if (cKey && cKey !== lastC) { rows.push('        ; ' + module.file + ':' + item.cLine.line + '  ' + item.cLine.text.trim()); lastC = cKey; }
      const raw = bytes.map(value => value.toString(16).toUpperCase().padStart(2, '0')).join(' ');
      let text;
      if (item.kind === 'inst') {
        const decoded = isa.decode(at => image.get(at) ?? 0, address, { sfrNames: sfrs, symbol });
        text = decoded.text;
      } else text = '.db ' + bytes.map(value => '0x' + value.toString(16).toUpperCase().padStart(2, '0')).join(', ');
      rows.push('  ' + address.toString(16).toUpperCase().padStart(4, '0') + '  ' + raw.padEnd(10) + '  ' + text);
    }
    return rows.join('\n') + '\n';
  }

  // Interrupt vectors: an LJMP (or RETI) at each 8-byte slot from 0x0003.
  function vectors(result, profile) {
    const image = new Map(result.bytes.map(byte => [byte.address, byte.value]));
    const names = new Map();
    for (const entry of result.symbols.values()) if (entry.space === 'CODE' && !names.has(entry.value)) names.set(entry.value, entry.name);
    const rows = [profile.label + ' · interrupt vector table', profile.vectorNote || '', '',
      'Slot  Address  Source                      Stored bytes   Meaning'];
    const slots = [{ name: 'Reset', vector: 0 }, ...(profile.interrupts || [])];
    // SDCC ends its table after the highest handler; later slots hold ordinary code.
    let inTable = true;
    for (const slot of slots) {
      const first = image.get(slot.vector);
      const bytes = [0, 1, 2].map(i => image.get(slot.vector + i));
      let meaning;
      if (inTable && first === 0x02) { const target = bytes[1] << 8 | bytes[2]; meaning = 'ljmp ' + (names.get(target) || hex(target)); }
      else if (inTable && first === 0x32) meaning = 'reti (no handler: returns at once)';
      else {
        inTable = false;
        meaning = first === undefined ? 'no handler, erased Flash' : 'no handler; other code uses this space (do not enable this interrupt)';
      }
      const shown = first === undefined ? '' : bytes.filter(value => value !== undefined).map(value => value.toString(16).toUpperCase().padStart(2, '0')).join(' ');
      rows.push(String(slot.number ?? '—').padEnd(6) + hex(slot.vector).padEnd(9) + slot.name.padEnd(28) + shown.padEnd(15) + meaning);
    }
    return rows.join('\n') + '\n';
  }

  // Debug data travelling with the image: symbols and C source lines by address.
  function debugInfo(result) {
    const lines = [];
    let last = null;
    for (const { address, item, module, bytes } of result.placed) {
      if (!bytes?.length || !item.cLine) continue;
      const key = module.file + ':' + item.cLine.line;
      if (key === last) continue;
      last = key;
      lines.push({ address, file: module.file, line: item.cLine.line, text: item.cLine.text.trim() });
    }
    const symbols = [...result.symbols.values()].filter(entry => entry.space !== 'ABS')
      .map(entry => ({ name: entry.name, address: entry.value, space: entry.space }));
    return { symbols, lines, stackStart: result.stackStart };
  }

  window.ChipOpenboxMcs51Linker = Object.freeze({ link, intelHex, mapText, disassembly, vectors, debugInfo });
})();
