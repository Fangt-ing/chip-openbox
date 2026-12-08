# Workflows

```text
workflows/
├── scripting/
│   ├── scripting.js
│   ├── integrations/compiler-explorer.js
│   ├── integrations/compiler-explorer-sdcc.js
│   └── toolchain/mcs51-assembler.js, mcs51-linker.js
├── flash/flash.js
├── standalone/standalone.js
└── debug/
    ├── debug.js
    └── mcu-session.js
```

Each workflow has a uniquely named Markdown document and operation file. Components own objects, ports, connections, controls and display state; workflow controllers own operations/status and drive simulation events. Components render those events. The C8051F500 chip view has Reset, Step and Run controls backed by debug/mcu-session.js; cross-component wires remain static.

<table>
<thead><tr><th>No.</th><th>Workflow</th><th>Implemented / remaining</th></tr></thead>
<tbody>
<tr><td>1</td><td><a href="scripting/scripting.md">Scripting</a></td><td>Live build/cache operations and a current-image snapshot for handoff. SDCC builds are assembled and linked in the browser.</td></tr>
<tr><td>2</td><td><a href="flash/flash.md">Flash</a></td><td>Current-image selection; each request sends the image to the chip view, which programs its CODE memory and reports the result. No programmer transport.</td></tr>
<tr><td>3</td><td><a href="standalone/standalone.md">Standalone</a></td><td>Board request routed to an explicit controller placeholder; no execution.</td></tr>
<tr><td>4</td><td><a href="debug/debug.md">Debug</a></td><td>mcu-session.js programs, resets, steps and runs an image for the chip view. The board Debug request remains a placeholder.</td></tr>
</tbody>
</table>

openbox coordinates the components through common/component-channel.js. The channel carries image previews, Flash requests and results, and the chip target; it is not a programmer protocol or circuit bus.
