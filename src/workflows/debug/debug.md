# Debug workflow

1. mcu-session.js is the execution session the chip view uses. It holds the CODE, internal RAM and XRAM arrays, the instruction executor (common/mcs51/core.js) and the chip's device model, and offers program, reset (power-on, pin, watchdog, software), step, run, breakpoints, symbol/C-line lookup and disassembly. It has no DOM code.
2. run(cycles) executes without access tracing and stops at a breakpoint, a reset request, erased Flash, or an endless loop with interrupts off. A pure self-loop (`sjmp .`, or polling a flag with jb/jnb/jc/jz) is skipped forward to the next counter overflow; the result is the same as stepping through it.
3. step() traces every memory and SFR access so the views can show it.
4. debug.js keeps the board's Debug request as an explicit placeholder: no debugger connection (C2), board-driven halt or state modification. Breakpoint controls in the chip view are future work.
