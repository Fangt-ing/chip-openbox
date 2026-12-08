'use strict';
// Browser assembler for the SDCC 8051 assembly dialect (ASxxxx / sdas8051 syntax).
// Compiler Explorer returns SDCC assembly but no linked image, so the assemble and
// link stages run here. The output is a relocatable module, shown in the Assemble stage.
// No DOM access.
(() => {
  const isa = window.ChipOpenboxMcs51;

  // ── Expressions ────────────────────────────────────────────────────────────
  class Unresolved extends Error {
    constructor(name) { super('Unresolved symbol ' + name); this.symbol = name; }
  }
  const SYMBOL = /^(?:\d+\$|[A-Za-z_$][\w$]*)/;
  function tokenize(text) {
    const tokens = [];
    let rest = text.trim();
    while (rest.length) {
      let match;
      if ((match = /^\s+/.exec(rest))) { rest = rest.slice(match[0].length); continue; }
      if ((match = /^\d+\$/.exec(rest))) tokens.push({ t: 'sym', v: match[0] });
      else if ((match = /^0[xX][0-9a-fA-F]+/.exec(rest))) tokens.push({ t: 'num', v: parseInt(match[0].slice(2), 16) });
      else if ((match = /^0[bB][01]+/.exec(rest))) tokens.push({ t: 'num', v: parseInt(match[0].slice(2), 2) });
      else if ((match = /^[0-9a-fA-F]+[hH](?![\w$])/.exec(rest)) && /^\d/.test(match[0])) tokens.push({ t: 'num', v: parseInt(match[0], 16) });
      else if ((match = /^\d+/.exec(rest))) tokens.push({ t: 'num', v: parseInt(match[0], 10) });
      else if ((match = /^'(\\.|[^\\])'?/.exec(rest))) tokens.push({ t: 'num', v: charValue(match[1]) });
      else if ((match = SYMBOL.exec(rest))) tokens.push({ t: 'sym', v: match[0] });
      else if ((match = /^(<<|>>|[-+*/%&|^~()<>.#])/.exec(rest))) tokens.push({ t: 'op', v: match[0] });
      else throw new Error('Unexpected character "' + rest[0] + '" in expression');
      rest = rest.slice(match[0].length);
    }
    return tokens;
  }
  function charValue(text) {
    if (text[0] !== '\\') return text.charCodeAt(0);
    return { n: 10, r: 13, t: 9, 0: 0, '\\': 92, "'": 39, '"': 34 }[text[1]] ?? text.charCodeAt(1);
  }
  const binary = [['|'], ['^'], ['&'], ['<<', '>>'], ['+', '-'], ['*', '/', '%']];
  function parseExpression(text) {
    const tokens = tokenize(text);
    let index = 0;
    const peek = () => tokens[index];
    const take = () => tokens[index++];
    function primary() {
      const token = take();
      if (!token) throw new Error('Incomplete expression');
      if (token.t === 'num') return { t: 'num', v: token.v };
      if (token.t === 'sym') return { t: 'sym', v: token.v };
      if (token.v === '.') return { t: 'here' };
      if (token.v === '#') return primary(); // SDCC peephole output may write ".+#5".
      if (token.v === '(') {
        const node = level(0);
        if (take()?.v !== ')') throw new Error('Missing ")"');
        return node;
      }
      if (['-', '~', '+', '<', '>'].includes(token.v)) return { t: 'un', op: token.v, a: primary() };
      throw new Error('Unexpected "' + token.v + '" in expression');
    }
    function level(depth) {
      if (depth === binary.length) return primary();
      let node = level(depth + 1);
      while (peek()?.t === 'op' && binary[depth].includes(peek().v)) {
        const op = take().v;
        node = { t: 'bin', op, a: node, b: level(depth + 1) };
      }
      return node;
    }
    const node = level(0);
    if (index !== tokens.length) throw new Error('Unexpected "' + tokens[index].v + '" in expression');
    return node;
  }
  function evaluate(node, resolve, here) {
    switch (node.t) {
      case 'num': return node.v;
      case 'sym': return resolve(node.v);
      case 'here': if (here === undefined) throw new Unresolved('.'); return here;
      case 'un': {
        const a = evaluate(node.a, resolve, here);
        return node.op === '-' ? -a : node.op === '~' ? ~a : node.op === '<' ? a & 0xFF : node.op === '>' ? (a >> 8) & 0xFF : a;
      }
      default: {
        const a = evaluate(node.a, resolve, here), b = evaluate(node.b, resolve, here);
        switch (node.op) {
          case '+': return a + b; case '-': return a - b; case '*': return a * b;
          case '/': if (!b) throw new Error('Division by zero'); return Math.trunc(a / b);
          case '%': if (!b) throw new Error('Division by zero'); return a % b;
          case '&': return a & b; case '|': return a | b; case '^': return a ^ b;
          case '<<': return a << b; case '>>': return a >> b;
        }
      }
    }
    throw new Error('Bad expression');
  }
  function symbolsIn(node, out = new Set()) {
    if (node.t === 'sym') out.add(node.v);
    if (node.a) symbolsIn(node.a, out);
    if (node.b) symbolsIn(node.b, out);
    return out;
  }

  // ── Predefined sdas8051 names (lower case, as SDCC writes them) ───────────
  const predefined = new Map();
  for (const [name, value] of Object.entries(isa.sfrNames)) predefined.set(name.toLowerCase(), value);
  for (const [name, value] of Object.entries(isa.bitNames)) predefined.set(name.toLowerCase(), value);
  // sdas matches its built-in SFR and bit names in either case (SDCC's library writes F0, ACC, ...).
  const predefinedValue = symbol => predefined.get(symbol) ?? predefined.get(symbol.toLowerCase());
  const registerWords = new Set(['a', 'ab', 'c', 'dptr', 'pc', 'r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7']);

  // ── Source lines ───────────────────────────────────────────────────────────
  function stripComment(line) {
    let quote = null;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quote) { if (ch === '\\') i++; else if (ch === quote) quote = null; }
      else if (ch === '"') quote = ch;
      else if (ch === "'") i++; // character constant 'x
      else if (ch === ';') return [line.slice(0, i), line.slice(i + 1)];
    }
    return [line, null];
  }
  function splitOperands(text) {
    const parts = [];
    let depth = 0, quote = null, start = 0;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (quote) { if (ch === '\\') i++; else if (ch === quote) quote = null; continue; }
      if (ch === '"') quote = ch;
      else if (ch === '(') depth++;
      else if (ch === ')') depth--;
      else if (ch === ',' && !depth) { parts.push(text.slice(start, i).trim()); start = i + 1; }
    }
    const last = text.slice(start).trim();
    if (last || parts.length) parts.push(last);
    return parts;
  }
  function parseString(text) {
    const match = /^"((?:\\.|[^"\\])*)"$/.exec(text.trim());
    if (!match) throw new Error('Expected a quoted string');
    const bytes = [];
    for (let i = 0; i < match[1].length; i++) {
      let ch = match[1][i];
      if (ch === '\\') { ch = match[1][++i]; bytes.push(charValue('\\' + ch)); }
      else bytes.push(match[1].charCodeAt(i) & 0xFF);
    }
    return bytes;
  }
  function areaFlags(name, text) {
    const flags = (text || '').replace(/[()]/g, '').split(',').map(item => item.trim().toUpperCase()).filter(Boolean);
    const space = flags.includes('BIT') ? 'BIT' : flags.includes('XDATA') ? 'XDATA' : flags.includes('DATA') ? 'DATA'
      : flags.includes('CODE') ? 'CODE' : /^(SSEG|DSEG|OSEG|ISEG|IABS|RSEG|REG_BANK_\d)$/.test(name) ? 'DATA'
        : /^BSEG$/.test(name) ? 'BIT' : /^(XSEG|PSEG|XISEG|XABS)$/.test(name) ? 'XDATA' : 'CODE';
    return { space, abs: flags.includes('ABS'), ovr: flags.includes('OVR'), pag: flags.includes('PAG') };
  }

  // Operand classification for instruction selection.
  function classify(text) {
    const lower = text.toLowerCase().replace(/\s+/g, '');
    if (lower === 'a') return { reg: 'A' };
    if (lower === 'ab') return { reg: 'AB' };
    if (lower === 'c') return { reg: 'C' };
    if (lower === 'dptr') return { reg: 'DPTR' };
    if (lower === '@dptr') return { reg: '@DPTR' };
    if (lower === '@a+dptr') return { reg: '@A+DPTR' };
    if (lower === '@a+pc') return { reg: '@A+PC' };
    if (/^r[0-7]$/.test(lower)) return { reg: 'R' + lower[1] };
    if (/^@r[01]$/.test(lower)) return { reg: '@R' + lower[2] };
    if (text.startsWith('#')) return { immediate: text.slice(1).trim() };
    if (text.startsWith('/')) return { complement: text.slice(1).trim() };
    return { value: text.trim() };
  }
  function matches(entry, operands) {
    if (entry.operands.length !== operands.length) return false;
    return entry.operands.every((kind, i) => {
      const operand = operands[i];
      if (kind === '#data' || kind === '#data16') return operand.immediate !== undefined;
      if (kind === '/bit') return operand.complement !== undefined;
      if (['direct', 'bit', 'rel', 'addr11', 'addr16'].includes(kind)) return operand.value !== undefined && !registerWords.has(operand.value.toLowerCase());
      return operand.reg === kind;
    });
  }
  // "acc.7" / "_P1.0" style bit operands: byte address plus bit number.
  function bitOperand(text) {
    const dotted = /^(.*\S)\.([0-7])$/.exec(text);
    if (!dotted || /^\d+$/.test(dotted[1])) return { node: parseExpression(text) };
    return { node: parseExpression(dotted[1]), bit: Number(dotted[2]) };
  }

  // ── Assembler ─────────────────────────────────────────────────────────────
  function assemble(source, { name = 'module', file = name } = {}) {
    const module = {
      name, file, areas: new Map(), areaOrder: [], symbols: new Map(), globals: new Set(),
      externals: new Set(), items: [], lines: [], errors: [], sourceFiles: new Map()
    };
    let area = null;
    let scope = 0;
    let cLine = null;
    const conditions = [];
    const active = () => conditions.every(item => item.active);
    function useArea(areaName, flagText) {
      if (!module.areas.has(areaName)) {
        module.areas.set(areaName, { name: areaName, ...areaFlags(areaName, flagText), size: 0, location: 0, items: [] });
        module.areaOrder.push(areaName);
      }
      area = module.areas.get(areaName);
    }
    useArea('_CODE', '(CODE)');
    const localName = symbol => /^\d+\$$/.test(symbol) ? symbol + '@' + scope : symbol;
    // Module-time resolution: only absolute equates and predefined names.
    function absolute(node, here) {
      return evaluate(node, symbol => {
        const entry = module.symbols.get(localName(symbol));
        if (entry?.kind === 'equ' && entry.value !== undefined) return entry.value;
        if (entry?.kind === 'equ') {
          const value = absolute(entry.node);
          entry.value = value;
          return value;
        }
        if (!entry && predefinedValue(symbol) !== undefined) return predefinedValue(symbol);
        throw new Unresolved(symbol);
      }, here);
    }
    function scopedNode(node) {
      // Bind reusable local labels to the current scope at parse time.
      if (node.t === 'sym') return /^\d+\$$/.test(node.v) ? { t: 'sym', v: localName(node.v) } : node;
      return { ...node, ...(node.a ? { a: scopedNode(node.a) } : {}), ...(node.b ? { b: scopedNode(node.b) } : {}) };
    }
    const expression = text => scopedNode(parseExpression(text));
    function define(symbol, entry, lineNumber) {
      const key = localName(symbol);
      if (module.symbols.has(key) && module.symbols.get(key).kind !== 'equ') throw new Error('Symbol ' + symbol + ' is defined twice');
      module.symbols.set(key, { name: symbol, line: lineNumber, ...entry });
    }
    function emit(item, lineRecord) {
      item.area = area.name;
      item.offset = area.location;
      item.module = module.name;
      item.line = lineRecord.number;
      item.cLine = cLine;
      area.items.push(item);
      module.items.push(item);
      lineRecord.items.push(item);
      area.location += item.size;
      area.size = Math.max(area.size, area.location);
    }
    const sourceLines = source.replace(/\r/g, '').split('\n');
    sourceLines.forEach((raw, index) => {
      const number = index + 1;
      const lineRecord = { number, text: raw, items: [], area: null, offset: null };
      module.lines.push(lineRecord);
      try {
        let [code, comment] = stripComment(raw);
        // SDCC writes C source lines as comments: ";	/app/example.c:3: statement"
        const cMatch = comment && /^\s*(\S+?\.[ch]):(\d+):\s?(.*)$/.exec(comment);
        if (cMatch) cLine = { file: cMatch[1], line: Number(cMatch[2]), text: cMatch[3] };
        code = code.replace(/\t/g, ' ').trim();
        if (!code) return;
        const directive = /^\.(\w+)\b\s*(.*)$/.exec(code);
        if (directive && ['if', 'ifdef', 'ifndef', 'else', 'endif'].includes(directive[1].toLowerCase())) {
          const keyword = directive[1].toLowerCase();
          if (keyword === 'endif') { if (!conditions.length) throw new Error('.endif without .if'); conditions.pop(); return; }
          if (keyword === 'else') {
            const top = conditions.at(-1);
            if (!top) throw new Error('.else without .if');
            top.active = !top.taken && conditions.slice(0, -1).every(item => item.active);
            top.taken ||= top.active;
            return;
          }
          if (!active()) { conditions.push({ active: false, taken: true }); return; }
          const value = keyword === 'if' ? absolute(expression(directive[2])) !== 0
            : (module.symbols.has(directive[2].trim()) || predefinedValue(directive[2].trim()) !== undefined) === (keyword === 'ifdef');
          conditions.push({ active: value, taken: value });
          return;
        }
        if (!active()) return;
        lineRecord.area = area.name;
        lineRecord.offset = area.location;
        // Labels: "name:" (module) or "name::" (global); several may precede a statement.
        let match;
        while ((match = /^(\d+\$|[A-Za-z_$][\w$]*)\s*(::?)(?!=)\s*/.exec(code))) {
          const label = match[1];
          if (!/^\d+\$$/.test(label)) scope++;
          define(label, { kind: 'label', area: area.name, offset: area.location }, number);
          if (match[2] === '::') module.globals.add(label);
          code = code.slice(match[0].length);
        }
        if (!code) return;
        // Assignments: "name = expr", "name == expr" (global), "name =: expr" (local).
        if ((match = /^(\d+\$|[A-Za-z_$][\w$]*)\s*(==|=:|=)\s*(.+)$/.exec(code))) {
          const node = expression(match[3]);
          let value;
          try { value = absolute(node); } catch (error) { if (!(error instanceof Unresolved)) throw error; }
          if (value === undefined) {
            // Relocatable equate, e.g. "label2 = label1 + 2": stays symbolic until link time.
            define(match[1], { kind: 'equ', node, area: area.name, here: area.location }, number);
          } else {
            module.symbols.set(localName(match[1]), { name: match[1], kind: 'equ', value, node, line: number });
          }
          if (match[2] === '==') module.globals.add(match[1]);
          return;
        }
        if (directive || code.startsWith('.')) {
          const [, keyword, rest] = /^\.(\w+)\b\s*(.*)$/.exec(code) || [];
          switch ((keyword || '').toLowerCase()) {
            case 'module': module.moduleName = rest.trim(); return;
            case 'optsdcc': module.options = rest.trim(); return;
            case 'title': case 'sbttl': case 'list': case 'nlist': case 'page': case 'end': case 'radix': case 'local': return;
            case 'globl': case 'global': rest.split(',').map(item => item.trim()).filter(Boolean).forEach(item => module.globals.add(item)); return;
            case 'area': {
              const areaMatch = /^(\S+)\s*(\(.*\))?/.exec(rest.trim());
              if (!areaMatch) throw new Error('Missing area name');
              useArea(areaMatch[1], areaMatch[2]);
              lineRecord.area = area.name; lineRecord.offset = area.location;
              return;
            }
            case 'org': {
              if (!area.abs) throw new Error('.org is only valid in an absolute (ABS) area');
              area.location = absolute(expression(rest));
              lineRecord.offset = area.location;
              return;
            }
            case 'ds': case 'blkb': case 'rmb': {
              const size = absolute(expression(rest));
              if (size < 0 || size > 0x10000) throw new Error('Bad .ds size');
              emit({ kind: 'space', size, text: code }, lineRecord);
              return;
            }
            case 'db': case 'byte': case 'fcb': case 'dw': case 'word': case 'fdb': {
              const width = /^(dw|word|fdb)$/i.test(keyword) ? 2 : 1;
              const values = splitOperands(rest).map(item => item.startsWith('"') && width === 1
                ? { bytes: parseString(item) }
                : { node: expression(item.replace(/^#/, '')) });
              const size = values.reduce((total, value) => total + (value.bytes ? value.bytes.length : width), 0);
              emit({ kind: 'data', width, values, size, text: code }, lineRecord);
              return;
            }
            case 'ascii': case 'str': case 'asciz': case 'strz': {
              const bytes = parseString(rest);
              if (/z$/i.test(keyword)) bytes.push(0);
              emit({ kind: 'data', width: 1, values: [{ bytes }], size: bytes.length, text: code }, lineRecord);
              return;
            }
            default: throw new Error('Unsupported directive .' + keyword);
          }
        }
        // Instruction.
        const [, mnemonicText, operandText = ''] = /^(\S+)\s*(.*)$/.exec(code);
        let mnemonic = mnemonicText.toLowerCase();
        const operands = splitOperands(operandText).map(classify);
        // Generic jumps: sdas resolves these by range; SDCC normally writes explicit forms.
        if (mnemonic === 'jmp' && operands[0]?.value !== undefined) mnemonic = 'ljmp';
        if (mnemonic === 'call') mnemonic = 'lcall';
        const candidates = isa.byMnemonic.get(mnemonic);
        if (!candidates) throw new Error('Unknown instruction "' + mnemonicText + '"');
        const entry = candidates.find(candidate => matches(candidate, operands));
        if (!entry) throw new Error('Invalid operands for ' + mnemonic + ': ' + operandText);
        const args = entry.operands.map((kind, i) => {
          const operand = operands[i];
          if (kind === 'bit' || kind === '/bit') {
            const parsed = bitOperand(kind === 'bit' ? operand.value : operand.complement);
            return { kind, node: scopedNode(parsed.node), bit: parsed.bit };
          }
          if (kind === '#data' || kind === '#data16') return { kind, node: expression(operand.immediate) };
          if (isa.valueKinds.has(kind)) return { kind, node: expression(operand.value) };
          return { kind };
        });
        emit({ kind: 'inst', entry, args, size: entry.bytes, text: code }, lineRecord);
      } catch (error) {
        module.errors.push({ line: number, message: error.message, text: raw });
      }
    });
    if (conditions.length) module.errors.push({ line: sourceLines.length, message: 'Missing .endif' });
    // References: every symbol an expression uses that this module does not define.
    const used = new Set();
    for (const item of module.items) {
      for (const arg of item.args || []) if (arg.node) symbolsIn(arg.node, used);
      for (const value of item.values || []) if (value.node) symbolsIn(value.node, used);
    }
    for (const entry of module.symbols.values()) if (entry.kind === 'equ' && entry.node) symbolsIn(entry.node, used);
    for (const symbol of [...used, ...module.globals]) {
      if (!module.symbols.has(symbol) && predefinedValue(symbol) === undefined && !/@\d+$/.test(symbol)) module.externals.add(symbol);
    }
    for (const symbol of used) if (/@\d+$/.test(symbol) && !module.symbols.has(symbol)) {
      module.errors.push({ line: 0, message: 'Undefined local label ' + symbol.replace(/@\d+$/, '') });
    }
    // Drop the implicit default area if nothing used it.
    if (!module.areas.get('_CODE').size) { module.areas.delete('_CODE'); module.areaOrder.shift(); }
    return module;
  }

  // ── Encoding (used by the linker, and by the listing with partial knowledge) ─
  // resolve(symbol, item) returns an absolute value or throws Unresolved.
  function encode(item, address, resolve) {
    const at = (node) => evaluate(node, symbol => resolve(symbol, item), address);
    const check = (value, min, max, what) => {
      if (value < min || value > max) throw new Error(what + ' out of range: ' + value);
      return value;
    };
    if (item.kind === 'space') return null;
    if (item.kind === 'data') {
      const bytes = [];
      for (const value of item.values) {
        if (value.bytes) { bytes.push(...value.bytes); continue; }
        const number = at(value.node);
        // Like sdas, a byte field keeps the low byte of a wider (address) value.
        if (item.width === 1) bytes.push(number & 0xFF);
        else { check(number, -32768, 65535, 'Word value'); bytes.push((number >> 8) & 0xFF, number & 0xFF); }
      }
      return bytes;
    }
    const bytes = [item.entry.op];
    const next = address + item.entry.bytes;
    const fields = [];
    for (const arg of item.args) {
      if (!arg.node) continue;
      let value = at(arg.node);
      switch (arg.kind) {
        case '#data': fields.push(value & 0xFF); break; // low byte, as sdas does for #address
        case '#data16': value = check(value, -32768, 65535, 'Immediate') & 0xFFFF; fields.push(value >> 8, value & 0xFF); break;
        case 'direct': fields.push(check(value, 0, 255, 'Direct address')); break;
        case 'bit': case '/bit': {
          if (arg.bit !== undefined) {
            if (value >= 0x80 && (value & 7) === 0 && value <= 0xF8) value += arg.bit;
            else if (value >= 0x20 && value <= 0x2F) value = (value - 0x20) * 8 + arg.bit;
            else throw new Error('Address ' + value + ' is not bit-addressable');
          }
          fields.push(check(value, 0, 255, 'Bit address'));
          break;
        }
        case 'rel': fields.push(check(value - next, -128, 127, 'Relative jump') & 0xFF); break;
        case 'addr11':
          if ((value & 0xF800) !== (next & 0xF800)) throw new Error('ajmp/acall target outside the current 2 KB page');
          bytes[0] |= ((value >> 8) & 7) << 5; fields.push(value & 0xFF); break;
        case 'addr16': value = check(value, 0, 65535, 'Address'); fields.push(value >> 8, value & 0xFF); break;
      }
    }
    // MOV direct,direct is encoded source first.
    if (item.entry.op === 0x85) fields.reverse();
    bytes.push(...fields);
    return bytes;
  }

  // Object listing: bytes known inside the module; relocated fields print as "rr".
  function listing(module) {
    const rows = [];
    const pad = (text, width) => String(text).padEnd(width);
    for (const line of module.lines) {
      if (!line.items.length) continue;
      for (const item of line.items) {
        let text;
        if (item.kind === 'space') text = '(' + item.size + ' bytes reserved)';
        else {
          let bytes = null;
          try {
            bytes = encode(item, item.offset, (symbol, current) => {
              const entry = module.symbols.get(symbol);
              if (entry?.kind === 'equ' && entry.value !== undefined) return entry.value;
              // Same-area labels are known relative to each other; enough for relative jumps.
              const relative = item.kind === 'inst' && item.args.some(arg => arg.kind === 'rel');
              if (entry?.kind === 'label' && relative && entry.area === current.area) return entry.offset;
              if (!entry && predefinedValue(symbol) !== undefined) return predefinedValue(symbol);
              throw new Unresolved(symbol);
            });
          } catch (error) { if (!(error instanceof Unresolved)) bytes = null; }
          if (!bytes) bytes = Array.from({ length: item.size }, () => null);
          text = bytes.map(value => value === null ? 'rr' : value.toString(16).toUpperCase().padStart(2, '0')).join(' ');
        }
        rows.push(pad(item.area, 9) + pad(item.offset.toString(16).toUpperCase().padStart(4, '0'), 7) + pad(text.length > 26 ? text.slice(0, 23) + '…' : text, 27) + line.text.trim());
      }
    }
    const symbols = [...module.symbols.values()].filter(entry => entry.kind === 'label' && !/^\d+\$$/.test(entry.name));
    const head = [
      'Module ' + (module.moduleName || module.name) + ' · ' + module.file,
      'Areas: ' + module.areaOrder.map(name => {
        const area = module.areas.get(name);
        return name + ' ' + area.space + (area.abs ? ' ABS' : '') + (area.ovr ? ' OVR' : '') + ' ' + area.size + (area.space === 'BIT' ? ' bits' : ' B');
      }).filter((_, i) => module.areas.get(module.areaOrder[i]).size).join(' · '),
      'Defines: ' + (symbols.filter(entry => module.globals.has(entry.name)).map(entry => entry.name).join(', ') || '—'),
      'Needs from other modules: ' + ([...module.externals].join(', ') || '—'),
      '',
      'Area     Offset Bytes (rr = filled in by the linker) Source'
    ];
    return head.join('\n') + '\n' + rows.join('\n');
  }

  window.ChipOpenboxMcs51Assembler = Object.freeze({ assemble, encode, listing, parseExpression, evaluate, Unresolved, predefined, predefinedValue });
})();
