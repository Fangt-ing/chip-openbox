# Chip / MCU component

## 1. Open and select

Open [chip.html](chip.html) directly or select chip in [openbox](../../openbox.html). C8051F500 is the default diagram. Type in the existing heading selector and choose **Generic MCU · Cortex-M85** or **C8051F500 · CIP-51 / 8051**. [Open C8051F500 directly](chip.html?chipset=c8051f500).

1. Unit headers fold/expand and drag; expanded windows resize from the lower-right corner. References on unit names open source pages independently of folding. The selected MCU name inside the chip boundary opens its datasheet/reference; the pane heading has no Datasheet link.
2. Internal clock/timer rectangles fit their text. Drag their body with the move cursor; wires follow. Names with the pointer cursor open source documentation.
3. Drag a group name or boundary to move its members and nested groups together. Unrelated units remain outside its membership.
4. Click a wire or use Enter/Space to highlight it. One repeat click, blank-canvas click or Escape clears selection. Ports belong to actual units; routes and group outlines follow movement/resize/folding.
5. Background drag pans; wheel and heading buttons zoom. All view hides selectors/actions; dedicated/focused views show them in the existing heading.
6. Switching chipset reloads only this component and resets its view/fixtures. Scripts and board remain loaded; Open separately retains the selected chipset.

## 2. Implemented boundaries

<table>
<thead><tr><th>No.</th><th>Instance</th><th>Implemented / missing</th></tr></thead>
<tbody>
<tr><td>I1</td><td>Generic Cortex-M85</td><td>Existing 43-unit processor/reference/generic-MCU diagram, nested domains, selected 32-bit memory rows and CMSDK timer detail retained. No manufactured MCU or execution model.</td></tr>
<tr><td>I2</td><td>C8051F500</td><td>33 datasheet-based units, CIP-51 processor boundary, digital/analog groups, C2/reset contact fan-out, separate CODE/DATA/XDATA byte views and internal inspection views for every unit. Executes flashed SDCC images (section 3). No bootloader.</td></tr>
<tr><td>I3</td><td>Workflow boundary</td><td>Flash programs the C8051F500 CODE memory in this view. Standalone runs, the board Debug workflow and a C2 programmer/debugger connection are not implemented; the Cortex-M85 view refuses images.</td></tr>
</tbody></table>

## 3. Run a program (C8051F500)

1. Build the C8051F500 target in scripts, then press **Flash** on the board in openbox. The view programs CODE, performs a power-on reset and reports back to the board. It keeps the image for Reset.
2. The heading (and the openbox chip heading) has **Reset**, **Step** (one instruction), **Run/Pause**, **Speed** (Real time, 1/10, 1/100, 4 instructions/s, Fastest) and a status text. Real time follows the simulated SYSCLK; the panel reports the achieved ratio.
3. The **MCU state** panel (top right; collapsed in narrow panes) shows the image, the next instruction with its C line, ACC/B/SP/DPTR, PSW flags, R0–R7, SFRPAGE and IE, the P0–P4 pins, program variables from the debug symbols, simulated time and events (clock changes, crossbar, watchdog, resets). Click an undriven pin to change its input level; this is the placeholder for a board signal.
4. While running, open unit boxes show live values (PC, decode, registers, SFR page, timers, PCA, port latches/pins …). When a value needs more room, the card re-runs its layout: the box grows and the wires are re-routed. Open memory cards follow the last access: DATA and XDATA update at most once per second while running and at once on pause, step or opening.
5. The program stops at an endless loop with interrupts off, erased Flash, or a watchdog/software reset. **What is simulated** in the panel lists the modeled behaviour: the CIP-51 instruction set with datasheet cycle counts, SFR paging with the interrupt page stack, ports P0–P4 with the crossbar enable, Timers 0–3, the PCA watchdog, the internal oscillator divider and both interrupt priority levels. Analog peripherals, UART, SPI, SMBus, CAN, LIN, the external oscillator, PCA capture/compare/PWM, EMIF and Flash self-programming are not simulated.

The execution view is visualization/execution-view.js (controls, panel, live values); the session is [workflows/debug/mcu-session.js](../../workflows/debug/mcu-session.js) and the device model is chip-target/c8051f500/device.js.

## 4. Implementation and extension

Chip-target definitions and extension rules: [chip-target.md](chip-target/chip-target.md). Original datasheet provenance remains beside the retained source documents.
