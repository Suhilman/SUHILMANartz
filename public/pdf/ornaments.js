/**
 * Wave ornaments shared by the CV and the Portfolio: a pale swoosh behind the
 * header (top-left) and layered waves along the bottom edge, in the documents'
 * teal palette. One definition, two renderers:
 *   - on screen, CvDocument/PortfolioDocument draw each band as an inline SVG
 *     (via toSvgPath) pinned to the top / bottom of the page;
 *   - in the PDF, drawOrnaments() paints the same shapes as native vector paths.
 *
 * Coordinates are mm on the A4 page (210 x 297). Shapes are painted in array
 * order, back to front. Both documents' content ends above ~274 mm, so the
 * bottom band stays below 277 mm and the top band ends above the header rule.
 */

export const PAGE_W = 210;
export const PAGE_H = 297;

/** Top-left swoosh behind the photo and name. */
export const TOP = {
  y0: 0,
  h: 42,
  shapes: [
    { fill: '#f0f7f9', d: [['M', 0, 0], ['L', 124, 0], ['C', 104, 5, 90, 15, 72, 25], ['C', 54, 35, 30, 41, 0, 42], ['Z']] },
    { fill: '#e0eff3', d: [['M', 0, 0], ['L', 64, 0], ['C', 52, 6, 42, 15, 30, 21.5], ['C', 20, 27, 10, 29.5, 0, 30], ['Z']] },
  ],
};

/** Layered waves along the bottom edge: teal on the left, navy on the right. */
export const BOTTOM = {
  y0: 276,
  h: 21,
  shapes: [
    // pale wash behind everything
    { fill: '#e6f1f4', d: [['M', 0, 285], ['C', 28, 280, 52, 287, 82, 286], ['C', 114, 285, 140, 277.5, 170, 279], ['C', 188, 280, 200, 282, 210, 280.5], ['L', 210, 297], ['L', 0, 297], ['Z']] },
    // light teal, left
    { fill: '#a9d3dd', d: [['M', 0, 283.5], ['C', 18, 281, 38, 283.5, 56, 288], ['C', 72, 292, 88, 295.5, 108, 297], ['L', 0, 297], ['Z']] },
    // slate, peeking out above the navy in the middle
    { fill: '#cbd5e1', d: [['M', 60, 297], ['C', 86, 294.5, 108, 287, 132, 285.5], ['C', 148, 284.5, 160, 286.5, 174, 289], ['L', 174, 297], ['Z']] },
    // teal accent, left
    { fill: '#0e7490', d: [['M', 0, 288], ['C', 16, 285.5, 32, 287, 48, 290.5], ['C', 62, 293.5, 76, 296, 94, 297], ['L', 0, 297], ['Z']] },
    // deep navy, right
    { fill: '#0c3446', d: [['M', 76, 297], ['C', 100, 295.5, 122, 291, 144, 287], ['C', 164, 283.5, 182, 284, 196, 281], ['C', 202, 279.8, 206, 279, 210, 279], ['L', 210, 297], ['Z']] },
  ],
};

/** One shape's commands as an SVG path `d` string (absolute mm coordinates). */
export function toSvgPath(d) {
  return d.map(([op, ...c]) => (c.length ? `${op}${c.join(',')}` : op)).join(' ');
}

/** Paint both bands onto a jsPDF page (unit: mm) as filled vector paths. */
export function drawOrnaments(doc) {
  [TOP, BOTTOM].forEach((band) => {
    band.shapes.forEach(({ fill, d }) => {
      doc.setFillColor(fill);
      doc.path(d.map(([op, ...c]) => ({ op: op === 'Z' ? 'h' : op.toLowerCase(), c }))).fill();
    });
  });
}
