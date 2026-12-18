/**
 * Vector Portfolio for the Download PDF button. Same visual system as the CV
 * (public/pdf/cv.js); the on-screen version (src/components/PortfolioDocument.js)
 * mirrors this geometry in CSS mm. Content: public/data/portfolioContent.js.
 *
 * Layout: header (photo, name, role, status, summary | 2x2 highlights), a
 * 3-column Featured Work grid whose rows size to their own cards, then
 * Tech Stack | Get in touch. Coordinates are mm, font sizes CSS px, and
 * `y` cursors always mean the TOP of a text box.
 */
import * as kit from './kit.js';
import { drawOrnaments } from './ornaments.js';
import content from '../data/portfolioContent.js';

const { mm } = kit;

const C = {
  accent: '#0e7490', ink: '#0f172a', text: '#1e293b', body: '#334155',
  muted: '#64748b', rule: '#e2e8f0', tag: '#f1f5f9', green: '#16a34a', grey: '#94a3b8',
};

const PAGE_W = 210;
const PAGE_H = 297;
const M = 12;
const CONTENT_W = PAGE_W - M * 2; // 186
const PHOTO = 26;
const STATS_W = 54;
const GRID_GAP = 4;
const COLS = 3;
const COL_W = (CONTENT_W - GRID_GAP * (COLS - 1)) / COLS;
const PAD = 3.6;
const INNER_W = COL_W - PAD * 2;

const STATUS = {
  live: { label: 'Live', color: C.green },
  internal: { label: 'Internal', color: C.accent },
  shipped: { label: 'Shipped', color: C.grey },
};

const TITLE = { family: 'display', weight: 'bold', px: 11, lineHeightPx: 11 * 1.22 };
const DESC = { family: 'body', weight: 'regular', px: 9, lineHeightPx: 9 * 1.42 };

const base = (top, px) => top + mm(px * kit.BASELINE_RATIO);

export default async function generatePortfolioPdf(opts = {}) {
  const jsPDF = await kit.loadJsPDF();
  const doc = new jsPDF({ unit: 'mm', format: 'a4', compress: true });

  const qrUrl = `https://quickchart.io/qr?text=${encodeURIComponent(content.portfolioUrl)}&size=320&dark=0f172a&light=ffffff&margin=0&ecLevel=Q&format=png`;
  const [, avatarImg, qrImg] = await Promise.all([
    kit.loadFonts(doc),
    kit.loadImage(kit.resolvePublicAsset(content.avatarSrc)),
    kit.loadImage(qrUrl),
  ]);

  kit.filledRect(doc, 0, 0, PAGE_W, PAGE_H, '#ffffff');
  drawOrnaments(doc);
  let y = drawHeader(doc, avatarImg);
  y = drawProjects(doc, y + 5.5);
  y = drawBottom(doc, y + 6, kit.imageToDataUrl(qrImg));

  // The page is a fixed A4 and its bottom ~21 mm is the wave band (ornaments.js):
  // anything drawn there would sit on the waves.
  if (y > PAGE_H - 21) console.warn(`Portfolio PDF runs into the bottom wave band (${y.toFixed(1)} mm)`);
  if (opts.returnLayout) return { bottomMm: y, pageMm: PAGE_H };
  if (opts.returnDoc) return doc;
  doc.save('Portofolio Suhilman.pdf');
}

function heading(doc, label, x, w, y) {
  kit.textTop(doc, label.toUpperCase(), x, y, { family: 'body', weight: 'semibold', px: 8.5, color: C.accent, letterSpacingEm: 0.14 });
  const ruleY = y + mm(8.5) + 1.6;
  kit.hLine(doc, x, ruleY, x + w, C.rule, 0.25);
  return ruleY + 3.2;
}

function drawHeader(doc, avatarImg) {
  const top = M;
  kit.addImageMm(doc, kit.circularCoverChip(avatarImg, PHOTO, 0.2), M, top, PHOTO, PHOTO);
  kit.strokedRect(doc, M, top, PHOTO, PHOTO, C.rule, 0.3, PHOTO / 2);

  const statsX = M + CONTENT_W - STATS_W;
  const x = M + PHOTO + 6;
  const idW = statsX - 8 - x;

  let y = top + 2;
  y = kit.textTop(doc, content.name, x, y, { family: 'display', weight: 'bold', px: 32, color: C.ink, letterSpacingEm: -0.01 }) + 2.4;

  // "Application Developer · Full-Stack"
  const roleB = base(y, 12);
  kit.text(doc, content.role, x, roleB, { family: 'body', weight: 'semibold', px: 12, color: C.accent });
  kit.setFont(doc, 'body', 'semibold', 12);
  let rx = x + kit.measureMm(doc, content.role);
  kit.text(doc, '  ·  ', rx, roleB, { family: 'body', weight: 'semibold', px: 12, color: C.grey });
  rx += kit.measureMm(doc, '  ·  ');
  kit.text(doc, content.roleSuffix, rx, roleB, { family: 'body', weight: 'semibold', px: 12, color: C.accent });
  y += mm(12) + 2.4;

  const dot = 1.6;
  kit.filledRect(doc, x, y + mm(9.5) * 0.5 - dot / 2 + 0.15, dot, dot, C.green, dot / 2);
  y = kit.textTop(doc, content.availableStatus, x + dot + 1.6, y, { family: 'body', weight: 'medium', px: 9.5, color: C.muted }) + 3;

  y = kit.textBlock(doc, content.desc, x, y, idW, { family: 'body', weight: 'regular', px: 10, color: C.body, lineHeightPx: 10 * 1.55 });

  // Highlights, 2x2, top-aligned with the name
  const statColW = STATS_W / 2;
  content.highlights.forEach(({ n, label }, i) => {
    const sx = statsX + (i % 2) * statColW;
    const sy = top + 3 + Math.floor(i / 2) * 14;
    kit.textTop(doc, n, sx, sy, { family: 'display', weight: 'bold', px: 20, color: C.ink });
    kit.textTop(doc, label, sx, sy + mm(20) + 1.4, { family: 'body', weight: 'regular', px: 8.5, color: C.muted });
  });

  const bottom = Math.max(top + PHOTO, y, top + 3 + 14 + mm(20) + 1.4 + mm(8.5)) + 4.5;
  kit.hLine(doc, M, bottom, M + CONTENT_W, C.rule, 0.3);
  return bottom;
}

function cardHeight(doc, p) {
  const titleH = kit.measureBlockHeight(doc, p.title, INNER_W, TITLE);
  const descH = kit.measureBlockHeight(doc, p.desc, INNER_W, DESC);
  return PAD + mm(7.5) + 2 + titleH + 0.8 + mm(8) + 1.8 + descH + 2.4 + mm(8) + PAD;
}

function drawProjects(doc, y) {
  y = heading(doc, 'Featured Work', M, CONTENT_W, y);
  for (let i = 0; i < content.projects.length; i += COLS) {
    const row = content.projects.slice(i, i + COLS);
    const rowH = Math.max(...row.map((p) => cardHeight(doc, p)));
    row.forEach((p, ci) => drawCard(doc, p, M + ci * (COL_W + GRID_GAP), y, rowH));
    y += rowH + (i + COLS < content.projects.length ? GRID_GAP : 0);
  }
  y += 2.6;
  return kit.textTop(doc, content.moreProjects, M + CONTENT_W, y, { family: 'body', weight: 'regular', px: 8.5, color: C.muted, align: 'right' });
}

function drawCard(doc, p, x, y, h) {
  kit.strokedRect(doc, x, y, COL_W, h, C.rule, 0.25, 1.5, '#ffffff');
  const ix = x + PAD;
  let iy = y + PAD;

  kit.textTop(doc, p.glyph.toUpperCase(), ix, iy, { family: 'body', weight: 'semibold', px: 7.5, color: C.accent, letterSpacingEm: 0.1 });
  const st = STATUS[p.pin] || STATUS.shipped;
  kit.setFont(doc, 'body', 'medium', 7.5);
  const stW = kit.measureMm(doc, st.label);
  const right = x + COL_W - PAD;
  kit.textTop(doc, st.label, right, iy, { family: 'body', weight: 'medium', px: 7.5, color: C.muted, align: 'right' });
  const d = 1.3;
  kit.filledRect(doc, right - stW - 1.3 - d, iy + mm(7.5) * 0.5 - d / 2 + 0.1, d, d, st.color, d / 2);
  iy += mm(7.5) + 2;

  iy = kit.textBlock(doc, p.title, ix, iy, INNER_W, { ...TITLE, color: C.ink }) + 0.8;
  kit.textTop(doc, p.meta || '', ix, iy, { family: 'body', weight: 'regular', px: 8, color: C.muted });
  iy += mm(8) + 1.8;
  kit.textBlock(doc, p.desc, ix, iy, INNER_W, { ...DESC, color: C.body });

  // Tags sit on the card's bottom edge so they line up across a row.
  const tagsY = y + h - PAD - mm(8);
  kit.textBlock(doc, p.tags.join(' · '), ix, tagsY, INNER_W, { family: 'body', weight: 'medium', px: 8, color: C.muted, lineHeightPx: 8 * 1.3 });
}

function drawBottom(doc, y, qrDataUrl) {
  const gap = 10;
  const leftW = 92;
  const rightX = M + leftW + gap;
  const rightW = CONTENT_W - leftW - gap;

  // Tech Stack
  let ly = heading(doc, 'Tech Stack', M, leftW, y);
  ly = drawTags(doc, content.techStack, M, ly, leftW);

  // Get in touch
  let ry = heading(doc, 'Get in touch', rightX, rightW, y);
  ry = kit.textBlock(doc, content.contactSub, rightX, ry, rightW, { family: 'body', weight: 'regular', px: 9.5, color: C.body, lineHeightPx: 9.5 * 1.45 }) + 2.6;

  const qr = 20;
  const qrX = rightX + rightW - qr;
  kit.addImageMm(doc, qrDataUrl, qrX, ry, qr, qr);
  kit.textTop(doc, 'Scan for the site', qrX + qr / 2, ry + qr + 1.4, { family: 'body', weight: 'regular', px: 7.5, color: C.muted, align: 'center' });

  const labelW = 15;
  let cy = ry;
  content.contact.forEach(({ label, value }) => {
    const b = base(cy, 9);
    kit.text(doc, label, rightX, b, { family: 'body', weight: 'medium', px: 8, color: C.muted });
    kit.text(doc, value, rightX + labelW, b, { family: 'body', weight: 'regular', px: 9, color: C.text });
    cy += 4.5;
  });
  ry = Math.max(cy - 4.5 + mm(9), ry + qr + 1.4 + mm(7.5));

  return Math.max(ly, ry);
}

function drawTags(doc, tags, x0, y0, maxW) {
  const px = 8.5, padX = 1.8, h = 4.6, gap = 1.4;
  let x = x0, y = y0;
  tags.forEach((t) => {
    kit.setFont(doc, 'body', 'medium', px);
    const w = kit.measureMm(doc, t) + padX * 2;
    if (x + w > x0 + maxW + 0.01 && x > x0) { x = x0; y += h + gap; }
    kit.filledRect(doc, x, y, w, h, C.tag, 0.9);
    kit.textCenterY(doc, t, x + padX, y, h, { family: 'body', weight: 'medium', px, color: C.body });
    x += w + gap;
  });
  return y + h;
}
