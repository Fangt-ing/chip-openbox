'use strict';
// C8051F500 build profile (SDCC, 8051). The register header is generated here from the
// chip target's datasheet table (chip-target/c8051f500/sfr-map.js), so the names the
// program uses and the registers the chip view simulates come from one source.
(() => {
  const sfrs = window.ChipOpenboxC8051F500Sfrs;
  const hex = (value, digits = 2) => '0x' + value.toString(16).toUpperCase().padStart(digits, '0');
  const pageText = page => page === 'all' ? 'all pages' : 'page ' + hex(page);
  const identifier = name => /^[A-Za-z_]\w*$/.test(name);

  function header() {
    const lines = [
      '/* C8051F500 special function registers for SDCC.',
      ' * Generated from the C8051F50x-F51x datasheet Rev. 1.0 tables',
      ' * (chip-target/c8051f500/sfr-map.js). Registers marked "page 0x0F"',
      ' * or "page 0x0C" are reached after writing that page to SFRPAGE. */',
      '#ifndef C8051F500_H',
      '#define C8051F500_H',
      '',
      '#define ACTIVE_PAGE 0x00   /* most peripherals */',
      '#define CONFIG_PAGE 0x0F   /* port modes, crossbar, oscillator */',
      '#define CAN0_PAGE   0x0C',
      '',
      '/* Registers */'
    ];
    const names = new Set();
    for (const register of sfrs.registers) {
      if (!identifier(register.name) || names.has(register.name)) continue; // EIP1/EIP2 appear on two pages
      names.add(register.name);
      lines.push(('__sfr __at(' + hex(register.address) + ') ' + register.name + ';').padEnd(32) + '/* ' + pageText(register.page) + ' · ' + register.description + ' */');
    }
    lines.push('', '/* Bits of bit-addressable registers (port pins as Pn_m) */');
    const bits = new Set();
    for (const register of sfrs.registers) {
      if (!register.bitAddressable || !register.bits) continue;
      register.bits.forEach((name, index) => {
        const bit = 7 - index;
        const symbol = name.replace(/^P(\d)\.(\d)$/, 'P$1_$2');
        if (!identifier(symbol) || /^(Unused|Reserved)$/.test(symbol) || bits.has(symbol) || names.has(symbol)) return;
        bits.add(symbol);
        lines.push(('__sbit __at(' + hex(register.address + bit) + ') ' + symbol + ';').padEnd(32) + '/* ' + register.name + '.' + bit + ' */');
      });
    }
    lines.push('', '/* Interrupt numbers for __interrupt(n); vector = 0x0003 + 8 * n */');
    for (const source of sfrs.interrupts) lines.push(('#define INTERRUPT_' + source.name).padEnd(32) + source.number + '   /* ' + hex(source.vector, 4) + ' · ' + source.source + ' */');
    lines.push('',
      '/* SDCC startup code pages MOVX @Ri through __XPAGE. On this device',
      ' * the upper address byte comes from EMI0CN, not P2. */',
      '__sfr __at(0xAA) _XPAGE;',
      '',
      '#endif', '');
    return lines.join('\n');
  }

  const main = `#include "c8051f500.h"
#include "config.h"

/* SDCC's startup code (crtstart.asm) calls this first,
 * before variables are initialized. */
unsigned char __sdcc_external_startup(void)
{
    SFRPAGE = ACTIVE_PAGE;
    PCA0MD &= ~0x40;   /* WDTE = 0: stop the watchdog that runs after reset */
    return 0;          /* 0: let the startup code initialize variables */
}

volatile unsigned char toggles;

/* Timer 2 overflow · vector 0x002B */
void timer2_isr(void) __interrupt(INTERRUPT_TIMER2)
{
    TF2H = 0;          /* not cleared by hardware */
    LED = !LED;
    toggles++;
}

void main(void)
{
    SFRPAGE = CONFIG_PAGE;
    LED_MODE |= LED_MASK;  /* LED pin push-pull */
    XBR2 = 0x40;           /* XBARE: port latches drive the pins */
    SFRPAGE = ACTIVE_PAGE;

    TMR2RLL = TIMER2_RELOAD & 0xFF;
    TMR2RLH = TIMER2_RELOAD >> 8;
    TMR2L = TMR2RLL;
    TMR2H = TMR2RLH;
    TMR2CN = 0x04;         /* TR2: count SYSCLK / 12 */
    ET2 = 1;
    EA = 1;

    while (1) {
        /* the LED changes in timer2_isr */
    }
}
`;
  const config = `#ifndef CONFIG_H
#define CONFIG_H

/* Reset clock: internal 24 MHz oscillator / 128 */
#define SYSCLK_HZ     187500UL
#define TOGGLE_HZ     4UL

/* Timer 2 counts SYSCLK / 12 and reloads after one toggle period */
#define TIMER2_RELOAD (65536UL - SYSCLK_HZ / 12 / TOGGLE_HZ)

/* Example LED on P1.3 (no board circuit is selected yet) */
#define LED           P1_3
#define LED_MASK      0x08
#define LED_MODE      P1MDOUT

#endif
`;
  // Names for the disassembly: the page-0 / all-pages register at each address.
  const sfrNames = {};
  for (const register of sfrs.registers) if ((register.page === 'all' || register.page === 0) && !(register.name in sfrNames)) sfrNames[register.name] = register.address;

  window.ChipOpenboxBuildProfiles.c8051f500 = {
    id: 'c8051f500',
    label: 'C8051F500 · 8051 (SDCC)',
    chipset: 'c8051f500',
    toolchain: 'sdcc',
    default: true,
    defaultCompiler: 'sdcc460',
    defaultCompilerName: 'SDCC 4.6.0',
    defaultOptimization: 'default',
    optimizations: [
      { value: 'default', label: 'Default' },
      { value: 'size', label: '--opt-code-size' },
      { value: 'speed', label: '--opt-code-speed' }
    ],
    memory: { code: 0x10000, iram: 0x100, xram: 0x1000 },
    sources: ['main.c'],
    sfrNames,
    interrupts: sfrs.interrupts.map(source => ({ number: source.number, name: source.source, vector: source.vector })),
    vectorNote: 'Reset at 0x0000; interrupt n at 0x0003 + 8n (datasheet Table 14.1). SDCC writes an LJMP for each used handler and RETI elsewhere.',
    stageNotes: {
      preprocess: 'SDCC preprocessor on Compiler Explorer: headers included, macros expanded.',
      compile: 'SDCC 8051 assembly from Compiler Explorer, plus the SDCC library modules the linker pulled in.',
      assemble: 'Assembled in this browser into relocatable modules; "rr" bytes are filled in by the linker.',
      link: 'Linked in this browser. Startup code and helper routines are SDCC library sources compiled online on demand.',
      export: 'Intel HEX image for the C8051F500 Flash (CODE space).'
    },
    note: 'C8051F500 example: SDCC compiles on Compiler Explorer; assembly and linking run in this browser. Flash the image from the board pane, then run it in the chip view.',
    files: { 'main.c': main, 'config.h': config, 'c8051f500.h': header() }
  };
})();
