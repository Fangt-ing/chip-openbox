# Chip-target definitions

**Cortex-M85 is selected as the demonstration core.** Exact MCU/package and execution backend remain undecided; RA8M1 is a candidate. A device-specific M85 definition must be grounded in the selected part's documentation and verified behavior. See [MCU component](../../../../implementation.md#mcu-component).

The [generic Cortex-M85 folder](cortex-m85/cortex-m85.md) supplies the default scripting build profile using Arm example memory regions and minimal build-only startup/vectors. It does not select a physical MCU or implement a running chip.

The [STM32F103C8 folder](stm32f103c8/stm32f103c8.md) currently contains verified firmware build support. It does not implement CPU, peripheral or bit-cell simulation.

The C8051F500 folder holds the only executable definition:

1. sfr-map.js: the 216 SFRs from the Rev. 1.0 datasheet with address, SFR page, reset value, bits, access and page reference, and the 18 interrupt sources (Table 14.1) with vector, flags, enable and priority bits. Its header lists the datasheet discrepancies and how each was resolved. The scripts profile generates c8051f500.h from the same map.
2. device.js: the device around the shared CIP-51 executor (../../../common/mcs51/). It models paged SFR storage, the SFRPAGE stack on interrupts, ports with the crossbar enable and push-pull/open-drain outputs, Timers 0–3, the PCA watchdog (on at reset), the internal oscillator divider (reset SYSCLK 187.5 kHz) and interrupt selection. Counters are brought up to date when software touches an SFR or at the next possible overflow, so flags, interrupts and watchdog resets occur on the instruction where they happen. It also supplies the live unit values and the "What is simulated" list.
3. chipsets.js registers the definition with `execution`, which tells the chip view to attach execution controls and which build profiles it accepts (c8051f500).

**Architecture-to-instance (a2i):** architecture → MCU-series definition → device definition → chip instance. Reuse documented blocks and behavior; specialize topology, addresses, startup and peripheral rules. Each board instance owns its live state. Runtime architecture/reference and series definitions remain to be designed; current target folders provide build support only.

The three component domains and four workflows are described in [component implementations](../../../../implementation.md#components). Chip definitions supply internal programming/debug behavior; PCB/board owns the Flash workflow and external programming route.

A candidate can receive build support before runtime selection. A complete device model must identify:

1. CPU/ISA and supported execution behavior.
2. Physical storage blocks, address spaces/aliases, memory widths and reset contents.
3. Boot/reset/vector behavior and required firmware-support inputs.
4. Buses, clocks, register access rules, peripheral state and pin interfaces.
5. Documentation sources and a fidelity declaration distinguishing documented structure from symbolic bit-cell presentation.
6. Build/trace compatibility and tests that the supported behavior actually passes.

A board references the target definition through a chip instance and owns that instance's connections. Shared data formats or reusable storage primitives belong under common/. Public architecture manuals do not by themselves establish exact manufactured cell positions or a complete production netlist.
