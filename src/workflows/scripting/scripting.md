# Scripting workflow

Operate this workflow through the [scripts component](../../components/scripts/scripts.html).

```text
workflows/scripting/
├── scripting.js
├── integrations/compiler-explorer.js
├── integrations/compiler-explorer-sdcc.js
└── toolchain/
    ├── mcs51-assembler.js           ASxxxx / sdas8051-compatible assembler
    └── mcs51-linker.js              sdld-like linker, Intel HEX, map, vectors, debug info
```

1. scripting.js exposes a Session to the component: input identity, successful-result cache, pending jobs, failure state, accepted per-target previews and changed-byte information. It has no DOM/editor/layout code.
2. The default target is C8051F500 with SDCC 4.6.0 (sdcc460); sdcc400 through sdcc_trunk can be selected. integrations/compiler-explorer.js fetches compatible compilers and submits complete builds to Compiler Explorer for the GCC profiles (Cortex-M85 with Arm GCC 13.2, desktop, C8). The shared Intel HEX decoder remains in ../../common/correspondence/intel-hex.js.
3. SDCC on Compiler Explorer can compile but not link (no binary output for 8051), so integrations/compiler-explorer-sdcc.js splits the build:
   1. Preprocess (`-E`) and compile (`-S`, `-mmcs51 --model-small` plus the optimization flag) run on Compiler Explorer for each source, in parallel.
   2. The browser assembles each module (toolchain/mcs51-assembler.js) and links them (toolchain/mcs51-linker.js), placing CODE, register banks, bit, data, idata, stack and xdata areas as sdld does.
   3. Library modules the program needs (crtstart, crtxinit, crtclear, _mulint …) are fetched on demand from SDCC's own library sources on the Compiler Explorer server and cached for the page.
   4. Outputs: preprocessed source, assembly (with the library modules used), object listings, map, disassembly, vectors, Intel HEX and debug information (symbols, C lines). A failure names its stage: preprocess, compile, assemble or link.
4. Opening a process or pressing Refresh requests results for an exact snapshot of files, profile, compiler and optimization. A matching cache hit avoids a new build; typing/settings changes alone do not compile.
5. Identical pending requests share work. Changed snapshots are serialized; superseded queued edits are skipped. Old responses cannot become the selected component's current preview.
6. Cache lifetime is the scripts page/session lifetime. Component view switching through openbox preserves it. Profile source drafts remain component working content, not workflow cache.
7. Preprocess/Compile/Assemble show actual intermediate artifacts. Link has Disassembly/Map/Vectors; Export has HEX/Bytes/Bits and HEX download. Every build covers the complete project (on Compiler Explorer for GCC, finished in the browser for SDCC, item 3); selecting a process only chooses the artifact to inspect.
8. image returns the selected cached build as an image/metadata snapshot, without raw source files. The component publishes it through common/component-channel.js for board handoff; stale/failed current inputs publish no image.
9. Failure results are not cached as successes. Running a program is not part of this workflow: Flash sends the image to the chip view, which executes it (see [Flash](../flash/flash.md) and [Debug](../debug/debug.md)).

Retained -output/ evidence is historical.
