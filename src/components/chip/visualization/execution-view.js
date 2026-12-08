'use strict';
// Chip-view rendering of an MCU execution session: run controls in the pane heading,
// a state panel, live values in the functional unit boxes, the memory views and pin levels.
// The session (workflows/debug/mcu-session.js) owns execution; this file only renders it.
(() => {
  const hex = (value, digits = 2) => '0x' + value.toString(16).toUpperCase().padStart(digits, '0');
  const speeds = [
    { value: '1', label: 'Real time' }, { value: '0.1', label: '1/10' }, { value: '0.01', label: '1/100' },
    { value: 'slow', label: '4 instructions/s' }, { value: 'max', label: 'Fastest' }
  ];
  const VIEW_INTERVAL = 120; // ms between panel / unit refreshes while running
  // Memory views redraw their whole word slice and re-route the chip diagram on each update,
  // so while running they follow at a lower rate; pause, step and opening a card update at once.
  const MEMORY_INTERVAL = 1000;

  function attach({ execution, instance, diagram, channel, toolbar, main }) {
    const session = new window.ChipOpenboxMcuSession.Session({ ...execution, device: execution.create() });
    let running = false, speed = '1', frame = 0, lastFrame = 0, lastView = 0, lastMemory = 0, slowCarry = 0;
    const shown = new Map(); // memory view id -> last driven "address:operation"
    let stopMessage = '', lastRequest, wallStart = 0, simStart = 0;
    const eventLog = [];

    // ── Toolbar controls (mirrored into the openbox pane heading) ──
    const controls = document.createElement('div');
    controls.className = 'mcu-controls';
    controls.setAttribute('role', 'group');
    controls.setAttribute('aria-label', 'Program execution');
    controls.innerHTML = '<button id="mcu-reset" type="button" title="Reset the MCU: registers and SFRs to reset values; RAM keeps its contents">Reset</button>' +
      '<button id="mcu-step" type="button" title="Execute one instruction">Step</button>' +
      '<button id="mcu-run" class="primary" type="button" title="Run or pause the program">Run</button>' +
      '<label>Speed: <select id="mcu-speed" aria-label="Speed"></select></label>' +
      '<span id="mcu-status" class="mcu-status" role="status" data-pane-status aria-label="MCU state"></span>';
    toolbar.insertBefore(controls, toolbar.querySelector('.zoom-controls'));
    const $ = selector => controls.querySelector(selector);
    $('#mcu-speed').replaceChildren(...speeds.map(item => Object.assign(document.createElement('option'), { value: item.value, textContent: item.label })));

    // ── State panel ──
    main.classList.add('has-mcu-panel');
    const panel = document.createElement('details');
    panel.className = 'mcu-panel';
    // Open beside a wide diagram; collapsed in a narrow pane (e.g. openbox "All") so the diagram stays visible.
    panel.open = (main.clientWidth || window.innerWidth) >= 900;
    panel.innerHTML = '<summary>MCU state <span class="mcu-summary"></span></summary><div class="mcu-body">' +
      '<p class="mcu-image"></p>' +
      '<section class="mcu-next" aria-label="Next instruction"><h3>Next instruction</h3><code class="mcu-instruction"></code><p class="mcu-line"></p></section>' +
      '<section aria-label="Core registers"><h3>Core registers</h3><div class="mcu-registers"></div></section>' +
      '<section aria-label="Pins"><h3>Port pins <small>click an input pin to change its placeholder level</small></h3><div class="mcu-pins"></div></section>' +
      '<section aria-label="Program variables"><h3>Variables</h3><div class="mcu-variables"></div></section>' +
      '<section aria-label="Time"><h3>Time</h3><p class="mcu-time"></p></section>' +
      '<section aria-label="Events"><h3>Events</h3><ol class="mcu-events"></ol></section>' +
      '<details class="mcu-coverage"><summary>What is simulated</summary><ul></ul></details>' +
      '</div>';
    main.append(panel);
    const p = selector => panel.querySelector(selector);
    p('.mcu-coverage ul').replaceChildren(
      ...execution.coverage.map(text => Object.assign(document.createElement('li'), { textContent: text })),
      ...execution.notSimulated.map(text => Object.assign(document.createElement('li'), { className: 'not-simulated', textContent: 'Not simulated: ' + text })));
    // Pins: P0-P4, bit 7 on the left like the register value.
    const pinCells = [];
    p('.mcu-pins').replaceChildren(...[0, 1, 2, 3, 4].map(port => {
      const row = document.createElement('div');
      row.className = 'mcu-pin-row';
      row.append(Object.assign(document.createElement('span'), { className: 'mcu-pin-port', textContent: 'P' + port }));
      for (let bit = 7; bit >= 0; bit--) {
        const cell = document.createElement('button');
        cell.type = 'button';
        cell.className = 'mcu-pin';
        cell.dataset.port = port; cell.dataset.bit = bit;
        cell.textContent = bit;
        cell.addEventListener('click', () => {
          const state = session.device.pinState(port)[bit];
          if (state.driving) return; // a driven pin follows its latch
          session.device.setInput(port, bit, state.input ? 0 : 1);
          log('P' + port + '.' + bit + ' input placeholder set to ' + (state.input ? 0 : 1));
          render(true);
        });
        pinCells.push(cell);
        row.append(cell);
      }
      return row;
    }));

    // ── Memory models shared with the existing memory views ──
    const memory = id => diagram.memoryViews.get(id)?.view;
    function programStores() {
      memory('program')?.model.program(0, Array.from(session.code));
      syncStores();
    }
    // Only open memory cards are kept in step; a card is brought up to date when it opens
    // (see the toggle listener). Unchanged data and selections are not redrawn.
    const isOpen = id => !!document.querySelector('#block-' + id)?.open;
    function syncStores() {
      for (const [id, data] of [['ram', session.iram], ['xram', session.xram]]) {
        if (isOpen(id)) memory(id)?.model.sync(data);
      }
    }
    function driveViews(state) {
      // Show the last access of each space in its memory view.
      const last = space => [...state.trace].reverse().find(item => item.space === space);
      const select = (id, access) => {
        const view = memory(id), key = access.address + ':' + access.operation + ':' + access.value;
        if (!view?.model || !isOpen(id) || shown.get(id) === key) return;
        const signals = access.operation === 'write' ? { address: access.address, operation: 'write', input: [access.value] } : { address: access.address, operation: 'read' };
        try { view.drive(signals); shown.set(id, key); } catch { /* outside the view */ }
      };
      for (const [id, access] of [['ram', last('data')], ['xram', last('xdata')]]) if (access) select(id, access);
      select('program', { address: state.pc, operation: 'read' });
    }
    function refreshMemory(state) {
      lastMemory = performance.now();
      syncStores();
      driveViews(state);
    }
    function liveUnits() {
      for (const [block, unit, text] of execution.liveUnits(session)) {
        const value = document.querySelector('#block-' + block + ' [data-unit="' + unit + '"] .functional-value');
        if (!value || value.textContent === text) continue;
        value.textContent = text;
        fitValue(value, text);
      }
    }
    // Unit boxes are sized once from the diagram's static text; keep the layout and squeeze longer live text into the box.
    function fitValue(value, text) {
      const group = value.closest('[data-unit]'), shape = group?.querySelector('rect, path');
      value.removeAttribute('textLength'); value.removeAttribute('lengthAdjust');
      let title = group?.querySelector(':scope > title');
      if (group && !title) { title = document.createElementNS('http://www.w3.org/2000/svg', 'title'); group.prepend(title); }
      if (title) title.textContent = text;
      if (!shape || !value.getScreenCTM()) return;
      const room = shape.getBBox().width - 8;
      if (room > 0 && value.getComputedTextLength() > room) { value.setAttribute('textLength', room.toFixed(1)); value.setAttribute('lengthAdjust', 'spacingAndGlyphs'); }
    }

    // ── Rendering ──
    function log(text) {
      eventLog.unshift({ text, cycle: session.core.cycles });
      eventLog.length = Math.min(eventLog.length, 8);
    }
    function status(text, tone = '') {
      const node = $('#mcu-status');
      if (node.textContent !== text) node.textContent = text;
      if (node.dataset.tone !== tone) node.dataset.tone = tone;
    }
    function render(full = false) {
      const state = session.state();
      session.lastState = state;
      for (const text of state.events) log(text);
      const programmed = !!session.image;
      $('#mcu-step').disabled = !programmed || running;
      $('#mcu-reset').disabled = !programmed;
      $('#mcu-run').disabled = !programmed;
      $('#mcu-run').textContent = running ? 'Pause' : 'Run';
      const where = session.where(state.pc);
      if (!programmed) status('Not programmed · build in scripts, then Flash from the board', '');
      else if (running) status('Running' + (speed === 'slow' ? ' · 4 instructions/s' : ''), 'running');
      else status((stopMessage || 'Paused') + ' · PC ' + where, stopMessage ? 'stopped' : '');
      p('.mcu-summary').textContent = programmed ? (running ? 'running' : 'paused') + ' · PC ' + hex(state.pc, 4) : 'not programmed';
      p('.mcu-image').textContent = programmed
        ? 'Programmed: ' + session.image.target + ' · ' + session.image.compiler + ' · ' + session.image.byteCount + ' bytes · ' + session.image.imageId.slice(0, 8)
        : 'No program. Build the C8051F500 target in scripts, then press Flash on the board.';
      p('.mcu-instruction').textContent = programmed && state.next
        ? hex(state.pc, 4) + '  ' + Array.from({ length: state.next.bytes }, (_, i) => hex(session.code[(state.pc + i) & 0xFFFF]).slice(2)).join(' ').padEnd(9) + ' ' + state.next.text
        : '—';
      p('.mcu-line').textContent = state.line ? state.line.file + ':' + state.line.line + '  ' + state.line.text : (state.symbol ? 'in ' + state.symbol.name + ' (no C line: startup or library code)' : '');
      const psw = state.psw;
      const flags = ['CY', 'AC', 'F0', 'RS1', 'RS0', 'OV', 'F1', 'P'].map((name, i) => '<span class="' + ((psw >> (7 - i)) & 1 ? 'on' : '') + '">' + name + '</span>').join('');
      p('.mcu-registers').innerHTML =
        cell('ACC', hex(state.acc)) + cell('B', hex(state.b)) + cell('SP', hex(state.sp)) + cell('DPTR', hex(state.dptr, 4)) +
        '<div class="mcu-flags" title="PSW ' + hex(psw) + '">' + flags + '</div>' +
        '<div class="mcu-bank">Bank ' + state.bank + ': ' + state.registers.map((value, i) => '<span title="R' + i + '">R' + i + ' ' + hex(value).slice(2) + '</span>').join('') + '</div>' +
        cell('SFRPAGE', hex(session.device.page)) + cell('IE', hex(session.device.get('IE')));
      for (const node of pinCells) {
        const pin = session.device.pinState(Number(node.dataset.port))[Number(node.dataset.bit)];
        node.dataset.level = pin.level;
        node.dataset.driving = pin.driving;
        node.title = 'P' + pin.port + '.' + pin.bit + ': ' + (pin.level ? 'high' : 'low') + ' · ' +
          (pin.driving ? 'driven by the latch (' + pin.mode + ')' : 'not driven; input placeholder ' + pin.input + ' (a board will supply this later)');
      }
      p('.mcu-variables').innerHTML = variables().map(item => '<span title="' + item.space + ' ' + hex(item.address, item.space === 'XDATA' ? 4 : 2) + '"><b>' + item.name + '</b> ' + item.value + '</span>').join('') || '<span class="muted">No program variables.</span>';
      const ratio = running && speed !== 'slow' ? achieved() : '';
      p('.mcu-time').textContent = state.cycles.toLocaleString() + ' clock cycles · ' + formatSeconds(state.seconds) + ' at SYSCLK ' + execution.formatHz(state.sysclk) + (ratio ? ' · ' + ratio : '');
      p('.mcu-events').replaceChildren(...eventLog.map(item => Object.assign(document.createElement('li'), { textContent: item.text })));
      const now = performance.now();
      if (full || !running || now - lastView > VIEW_INTERVAL) { lastView = now; liveUnits(); }
      if (full || !running || now - lastMemory > MEMORY_INTERVAL) refreshMemory(state);
    }
    const cell = (name, value) => '<div class="mcu-reg"><span>' + name + '</span><b>' + value + '</b></div>';
    function variables() {
      if (!session.image?.debug) return [];
      return session.symbols.filter(symbol => (symbol.space === 'DATA' || symbol.space === 'XDATA' || symbol.space === 'BIT') && /^_[A-Za-z]/.test(symbol.name) && !/_PARM_\d+$/.test(symbol.name) && !/^__/.test(symbol.name))
        .slice(0, 16).map(symbol => {
          const value = symbol.space === 'BIT' ? String((session.iram[0x20 + (symbol.address >> 3)] >> (symbol.address & 7)) & 1)
            : hex(symbol.space === 'XDATA' ? session.xram[symbol.address % session.xram.length] : session.iram[symbol.address]);
          return { name: symbol.name.slice(1), address: symbol.address, space: symbol.space, value };
        });
    }
    const formatSeconds = seconds => seconds < 1e-3 ? (seconds * 1e6).toFixed(1) + ' µs' : seconds < 1 ? (seconds * 1e3).toFixed(2) + ' ms' : seconds.toFixed(3) + ' s';
    function achieved() {
      const wall = (performance.now() - wallStart) / 1000;
      if (wall < 0.5) return '';
      const factor = (session.elapsed - simStart) / wall;
      if (factor >= 0.9 && factor <= 1.1) return 'real time';
      return (factor < 1 ? (factor >= 0.1 ? factor.toFixed(2) + '×' : '1/' + Math.round(1 / factor)) : factor.toFixed(1) + '×') + ' of real time';
    }

    // ── Execution control ──
    function stopped(outcome) {
      if (!outcome?.stop) return false;
      stopMessage = outcome.message;
      log(outcome.message);
      pause();
      return true;
    }
    function frameLoop(now) {
      if (!running) return;
      const dt = Math.min(0.1, (now - lastFrame) / 1000);
      lastFrame = now;
      let outcome = null;
      if (speed === 'slow') {
        slowCarry += dt * 4;
        while (slowCarry >= 1 && !outcome?.stop) { slowCarry -= 1; outcome = session.step(); }
      } else if (speed === 'max') {
        const end = performance.now() + 12;
        while (performance.now() < end && !outcome?.stop) outcome = session.run(20000, { maxInstructions: 10000 });
      } else {
        const hz = session.device.sysclk() || 1e6; // unsimulated clock source: assume 1 MHz
        const budget = Math.max(1, Math.round(hz * dt * Number(speed)));
        const end = performance.now() + 14;
        let used = 0;
        while (used < budget && performance.now() < end && !outcome?.stop) {
          outcome = session.run(Math.min(20000, budget - used), { maxInstructions: 10000 });
          used += outcome.cycles;
        }
      }
      if (!outcome?.stop && speed !== 'slow') outcome = session.step(); // one traced step for the views
      if (stopped(outcome)) { render(true); return; }
      render();
      frame = requestAnimationFrame(frameLoop);
    }
    function start() {
      if (!session.image || running) return;
      running = true; stopMessage = '';
      lastFrame = performance.now(); wallStart = lastFrame; simStart = session.elapsed; slowCarry = 0;
      render(true);
      frame = requestAnimationFrame(frameLoop);
    }
    function pause() {
      running = false;
      cancelAnimationFrame(frame);
      render(true);
    }
    $('#mcu-run').addEventListener('click', () => running ? pause() : start());
    $('#mcu-step').addEventListener('click', () => { if (!session.image) return; stopMessage = ''; stopped(session.step()); render(true); });
    $('#mcu-reset').addEventListener('click', () => { if (!session.image) return; session.reset('pin'); stopMessage = ''; log('Reset (RST pin): SFRs and core to reset values; RAM kept'); render(true); });
    $('#mcu-speed').addEventListener('change', event => {
      speed = event.target.value;
      wallStart = performance.now(); simStart = session.elapsed;
    });

    // ── Flash requests from the board, through openbox ──
    function flash(image) {
      if (!image || image.request === lastRequest) return;
      lastRequest = image.request;
      pause();
      try {
        session.program(image);
        programStores();
        stopMessage = '';
        eventLog.length = 0;
        log('Flash programmed: ' + image.byteCount + ' bytes; power-on reset');
        channel.send('chip:flash', { status: 'programmed', imageId: image.imageId,
          message: instance.label + ' Flash programmed with ' + image.byteCount + ' bytes. Use Run or Step in the chip view.' });
      } catch (error) {
        log('Flash refused: ' + error.message);
        channel.send('chip:flash', { status: 'refused', imageId: image.imageId, message: 'Flash refused by the chip: ' + error.message });
      }
      render(true);
    }
    channel.subscribe(message => {
      if (message.type === 'host:sync') channel.send('chip:target', { id: instance.id, label: instance.label, buildProfiles: [...execution.buildProfiles], executable: true });
      if (message.type === 'host:sync' || message.type === 'host:state') flash(message.payload.chipPreview);
    });
    // Unit diagrams mount when their card opens: fill in live values then.
    document.addEventListener('toggle', () => requestAnimationFrame(() => { shown.clear(); liveUnits(); if (session.lastState) refreshMemory(session.lastState); }), true);
    render(true);
    return {
      session,
      description: () => $('#mcu-status').textContent,
      // Programs an image directly (standalone chip page without openbox, and tests).
      program: image => flash({ ...image, request: 'direct-' + Date.now() })
    };
  }
  window.ChipOpenboxExecutionView = Object.freeze({ attach });
})();
