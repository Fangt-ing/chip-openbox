# Source layout

Open [openbox.html](openbox.html) directly. Each [scripts](components/scripts/scripts.html), [chip](components/chip/chip.html) and [board](components/board/board.html) page can also open independently. Optional HTTP serving: `node src/server.mjs` from the project root.

```text
src/
├── openbox.html / openbox.css / openbox.js
├── server.mjs
├── components/
│   ├── scripts/                    editors, working content and result views
│   ├── chip/                       architecture/package, memory views, definitions and C8051F500 execution view
│   └── board/                      workflow controls and image preview
├── workflows/
│   ├── workflows.md                status of all four workflows
│   ├── scripting/                  build/cache operations, compiler integration, 8051 assembler/linker
│   ├── flash/                      image selection and Flash request
│   ├── standalone/                 execution placeholder
│   └── debug/                      MCU session (program, reset, step, run); board Debug placeholder
├── common/
│   ├── correspondence/intel-hex.js
│   ├── mcs51/                      8051 instruction table and instruction executor
│   ├── component-channel.js        component/coordinator messages
│   └── visualization/              shared diagram objects, navigation and SVG connections
├── documents/                      reference catalog, reader and original source PDFs
└── -output/                         retained evidence and cited source-page previews
```

<table>
<thead><tr><th>No.</th><th>Area</th><th>Boundary</th></tr></thead>
<tbody>
<tr><td>1</td><td>components/</td><td>Views, editable working content and component presentation/state. Scripts is implemented. Chip has architectural/package windows, pin connections, memory inspectors and, for C8051F500, an execution view (toolbar, MCU state panel, live unit values); board retains workflow controls and image previews. Board runtime models remain unimplemented.</td></tr>
<tr><td>2</td><td>workflows/</td><td>Operations on component content. Scripting is implemented. Flash selects the image and forwards each request to the chip view, which programs it. debug/mcu-session.js runs programmed images; standalone and the board Debug request return explicit placeholders.</td></tr>
<tr><td>3</td><td>components/scripts/default-content/</td><td>C8051F500 (default), generic M85, desktop and C8 prefills and profile snapshots. These initialize editable containers, not a new project/template structure.</td></tr>
<tr><td>4</td><td>common/</td><td>Shared data handling. Add shared contracts only when consumers require them.</td></tr>
<tr><td>5</td><td>-output/</td><td>Retained build/research/design evidence. Temporary intermediates use -inter/ and operation scratch uses -tmp/ beneath -output/ when needed.</td></tr>
</tbody>
</table>

C8051F500 is the default scripting build target: SDCC on Compiler Explorer preprocesses and compiles, and the browser assembles and links (Compiler Explorer cannot link SDCC output). Cortex-M85, desktop and C8 profiles remain build-only. Flash belongs to board: openbox routes the current image from scripts to board, and each Flash press sends it to the chip view. The C8051F500 view programs its CODE memory and runs the program with the CIP-51 instruction set, SFR paging, ports, Timers 0–3, the PCA watchdog, the internal oscillator and interrupts; it reports the result back to board. Other peripherals and all board signals are placeholders.

In openbox’s All view, drag the vertical dividers to resize adjacent component panes. Focus a divider and use Left/Right arrows for keyboard adjustment. Width proportions remain when switching views or resizing the browser; narrow screens keep the stacked layout. The helper is common/visualization/pane-resizer.js.

The cross-component connection works within openbox, for direct-file and HTTP use. Separate pages remain independent; source-set save/import and cross-tab state persistence are not implemented.

The optional server serves static assets only: files under src/ with a known type, on 127.0.0.1. It refuses paths outside src/, hidden files and its own source. Retained build records in -output/ are historical. The reference reader uses the prepared page previews in -output/source-documents/.

Current details and directory trees: [component implementations](../implementation.md#components) and [workflows](../implementation.md#3-workflows-current-operation).
