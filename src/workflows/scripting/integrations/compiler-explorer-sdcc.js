'use strict';
// SDCC (8051) builds through Compiler Explorer.
// Compiler Explorer runs SDCC's preprocessor and compiler but does not link SDCC
// programs, so the assemble and link stages run in the browser (toolchain/mcs51-*.js).
// Startup code and helper routines come from SDCC's own library sources, which are
// compiled (C) or preprocessed (assembly) by the same online SDCC on demand.
(() => {
  const asm = window.ChipOpenboxMcs51Assembler;
  const linker = window.ChipOpenboxMcs51Linker;
  const libraryCache = new Map();
  // Library modules SDCC's own linker would take from mcs51.lib / libsdcc.lib.
  const knownModules = {
    __sdcc_gsinit_startup: 'mcs51/crtstart.asm',
    __mcs51_genXINIT: 'mcs51/crtxinit.asm',
    __mcs51_genRAMCLEAR: 'mcs51/crtclear.asm',
    __mcs51_genXRAMCLEAR: 'mcs51/crtxclear.asm',
    __XPAGE: 'mcs51/crtpagesfr.asm',
    __sdcc_call_dptr: 'mcs51/crtcall.asm',
    ___sdcc_external_startup: '_startup.c'
  };
  const optimizationFlags = { default: '', size: '--opt-code-size', speed: '--opt-code-speed' };

  function sdccRoot(compiler, catalog) {
    const exe = catalog?.find(entry => entry.id === compiler)?.exe;
    if (exe && /\/bin\/sdcc$/.test(exe)) return exe.replace(/\/bin\/sdcc$/, '');
    const version = /^sdcc(\d)(\d)(\d)$/.exec(compiler);
    return '/opt/compiler-explorer/' + (version ? 'sdcc-' + version.slice(1).join('.') : 'sdcc-trunk');
  }
  const lines = entries => (entries || []).map(entry => typeof entry === 'string' ? entry : entry.text || '').join('\n');
  function payload(source, files, args) {
    return {
      source, lang: 'c', allowStoreCodeDebug: false,
      files: Object.entries(files).map(([filename, contents]) => ({ filename, contents })),
      options: {
        userArguments: args, compilerOptions: { executorRequest: false, skipAsm: false },
        filters: { execute: false, binary: false, intel: false, labels: false, directives: false, commentOnly: false, trim: false, libraryCode: true, demangle: false },
        tools: [], libraries: []
      }
    };
  }
  // Compiler Explorer names the main source "<source>" in messages and /app/example.c in output.
  const rename = (text, name) => text.replace(/<source>/g, name).replace(/\/app\/example\.c/g, name).replace(/\/app\//g, '');
  async function run(request, compiler, source, files, args, signal, name) {
    const response = await request('/compiler/' + encodeURIComponent(compiler) + '/compile', payload(source, files, args), signal);
    const stderr = rename(lines(response.stderr), name);
    if (response.code !== 0 || response.timedOut || response.truncated) return { ok: false, diagnostics: stderr || 'Compiler Explorer reported a failed SDCC run.' };
    const asmText = rename(lines(response.asm), name);
    const stdout = rename(lines(response.stdout), name);
    return { ok: true, asm: asmText, stdout, diagnostics: stderr };
  }
  const cleanPreprocessed = text => text.split('\n').filter(line => !/^#(line)?\s+\d/.test(line)).join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';

  // One SDCC library module, as assembly text (null when no such source exists).
  function librarySource({ request, compiler, root, file, flags, signal }) {
    const key = compiler + '|' + flags + '|' + file;
    if (!libraryCache.has(key)) {
      const path = root + '/share/sdcc/lib/src/' + file;
      const source = '#include "' + path + '"\n';
      const job = (async () => {
        if (file.endsWith('.asm')) {
          // Assembly sources are fetched through the preprocessor; they use no C directives.
          const result = await run(request, compiler, source, {}, flags + ' -E', signal, file);
          return result.ok ? cleanPreprocessed(result.asm || result.stdout) : null;
        }
        const result = await run(request, compiler, source, {}, flags, signal, file);
        return result.ok ? result.asm.replaceAll(root + '/share/sdcc/lib/src/', 'lib/') : null;
      })();
      libraryCache.set(key, job);
      job.then(text => { if (text === null) libraryCache.delete(key); }, () => libraryCache.delete(key));
    }
    return libraryCache.get(key);
  }
  function candidates(symbol) {
    const base = symbol.replace(/_PARM_\d+$/, '');
    if (knownModules[base]) return [knownModules[base]];
    const bare = base.replace(/^_+/, '');
    return [...new Set([base.slice(1) + '.c', '_' + bare + '.c', bare + '.c'])];
  }

  async function build({ request, files, compiler, optimization, signal, profile, catalog }) {
    if (!(optimization in optimizationFlags)) throw new Error('Unsupported SDCC optimization setting.');
    const flags = ['-mmcs51', '--model-small', optimizationFlags[optimization]].filter(Boolean).join(' ');
    const root = sdccRoot(compiler, catalog);
    const headers = Object.fromEntries(Object.entries(files).filter(([name]) => name.endsWith('.h')));
    const sources = profile.sources || Object.keys(files).filter(name => name.endsWith('.c'));
    const outputs = { preprocessed: {}, assembly: {}, objects: {} };
    // Preprocess and compile each C file (parallel requests).
    const results = await Promise.all(sources.map(async name => {
      const [pre, compiled] = await Promise.all([
        run(request, compiler, files[name], headers, flags + ' -E', signal, name),
        run(request, compiler, files[name], headers, flags, signal, name)
      ]);
      return { name, pre, compiled };
    }));
    for (const { name, pre, compiled } of results) {
      if (!pre.ok) return { ok: false, failedStage: 'preprocess', diagnostics: pre.diagnostics };
      if (!compiled.ok) return { ok: false, failedStage: 'compile', diagnostics: compiled.diagnostics };
      outputs.preprocessed[name] = cleanPreprocessed(pre.asm || pre.stdout);
      outputs.assembly[name] = compiled.asm;
    }
    const warnings = results.map(item => item.compiled.diagnostics).filter(Boolean).join('\n');
    // Assemble in the browser.
    const modules = sources.map(name => asm.assemble(outputs.assembly[name], { name: name.replace(/\.c$/, ''), file: name }));
    const assembleErrors = modules.flatMap(module => module.errors.map(error => module.file + ' (assembly line ' + error.line + '): ' + error.message + (error.text ? '\n    ' + error.text.trim() : '')));
    if (assembleErrors.length) return { ok: false, failedStage: 'assemble', diagnostics: assembleErrors.join('\n') };
    // Link, loading SDCC library modules for unresolved symbols.
    const libraryModules = new Map();
    const loadLibrary = async symbol => {
      for (const file of candidates(symbol)) {
        if (libraryModules.has(file)) return null;
        const text = await librarySource({ request, compiler, root, file, flags, signal });
        if (text === null) continue;
        const module = asm.assemble(text, { name: 'lib/' + file, file: 'lib/' + file.replace(/^mcs51\//, '') });
        if (module.errors.length) throw new Error('SDCC library module ' + file + ' did not assemble: ' + module.errors[0].message + ' (line ' + module.errors[0].line + ')');
        libraryModules.set(file, text);
        return module;
      }
      return null;
    };
    let linked;
    try { linked = await linker.link(modules, { memory: profile.memory, loadLibrary, signal }); }
    catch (error) { return { ok: false, failedStage: 'link', diagnostics: error.message }; }
    for (const module of linked.modules) outputs.objects[module.file + (module.file.startsWith('lib/') ? ' · SDCC library' : ' · project')] = asm.listing(module);
    if (!linked.ok) {
      const text = linked.errors.map(error => (error.module ? error.module + (error.line ? ':' + error.line : '') + ': ' : '') + error.message + (error.text ? '\n    ' + error.text.trim() : '')).join('\n');
      return { ok: false, failedStage: 'link', diagnostics: text + (/Undefined symbol/.test(text) ? '\n\nThe SDCC library module for this symbol could not be found online.' : '') };
    }
    outputs.map = linker.mapText(linked, profile);
    outputs.disassembly = linker.disassembly(linked, profile);
    outputs.vectors = linker.vectors(linked, profile);
    outputs.hex = linker.intelHex(linked.bytes);
    for (const [file, text] of libraryModules) outputs.assembly['lib/' + file.replace(/^mcs51\//, '') + ' · SDCC library'] = text;
    return { ok: true, outputs, debug: linker.debugInfo(linked), warnings, flags };
  }

  window.ChipOpenboxSdccBuild = Object.freeze({ build, optimizationFlags });
})();
