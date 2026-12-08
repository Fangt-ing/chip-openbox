'use strict';
// Screen matrix of an SVG element that stays correct under the canvas zoom (CSS zoom).
// Some engines leave CSS zoom out of getScreenCTM() while getBoundingClientRect() includes it,
// so wires computed from element boxes would miss their ports at any zoom other than 100%.
(() => {
  let includesZoom = null;
  // One-time check of this engine: does getScreenCTM() already contain CSS zoom?
  function probe() {
    const host = document.createElement('div');
    host.style.cssText = 'position:absolute;left:0;top:0;width:10px;height:10px;zoom:0.5;visibility:hidden;pointer-events:none';
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', '10'); svg.setAttribute('height', '10');
    host.append(svg); document.body.append(host);
    const m = svg.getScreenCTM();
    host.remove();
    return !m || Math.abs(m.a - 0.5) < 0.01;
  }
  // Same contract as element.getScreenCTM(): null while not rendered.
  function matrix(element) {
    const m = element.getScreenCTM();
    if (!m) return m;
    if (includesZoom === null) includesZoom = probe();
    const zoom = includesZoom ? 1 : (element.currentCSSZoom ?? 1);
    if (zoom === 1) return m;
    // The origin (e, f) is already on screen; only the scale lacks the zoom.
    return new DOMMatrix([m.a * zoom, m.b * zoom, m.c * zoom, m.d * zoom, m.e, m.f]);
  }
  window.ChipOpenboxSvgScreen = Object.freeze({ matrix });
})();
