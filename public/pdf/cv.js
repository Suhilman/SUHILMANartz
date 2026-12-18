/**
 * Vector CV for the Download PDF button. The on-screen version
 * (src/components/CvDocument.js) uses the same geometry in CSS mm, so the two
 * read as one design. Content comes from public/data/cvContent.js.
 *
 * Layout: header (photo, name, role, contact) across the top, then two
 * columns: Profile + Experience on the left, skills/education on the right.
 * All coordinates are in mm; font sizes are CSS px (kit converts to pt).
 * `y` cursors always mean the TOP of a text box.
 */
import * as kit from './kit.js';
import { drawOrnaments } from './ornaments.js';
import content from '../data/cvContent.js';

const { mm } = kit;

const C = {
  accent: '#0e7490', ink: '#0f172a', text: '#1e293b', body: '#334155',
  muted: '#64748b', rule: '#e2e8f0', tag: '#f1f5f9', green: '#16a34a',
};

const PAGE_W = 210;
const PAGE_H = 297;
const M = 14;                       // outer margin
const CONTENT_W = PAGE_W - M * 2;   // 182
const PHOTO = 25;
const MAIN_W = 118;
const GUTTER = 10;
const SIDE_X = M + MAIN_W + GUTTER; // 142
const SIDE_W = CONTENT_W - MAIN_W - GUTTER; // 54
const BODY_TOP = 50;
const SECTION_GAP = 7;

const base = (top, px) => top + mm(px * kit.BASELINE_RATIO);

export default async function generateCvPdf(opts = {}) {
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
  drawHeader(doc, avatarImg);
  const mainBottom = drawMain(doc);
  const sideBottom = drawSide(doc, kit.imageToDataUrl(qrImg));

  // Below ~277 mm the bottom wave band begins (ornaments.js).
  const bottom = Math.max(mainBottom, sideBottom);
  if (bottom > PAGE_H - 21) console.warn(`CV PDF runs into the bottom wave band (${bottom.toFixed(1)} mm)`);
  if (opts.returnLayout) return { mainBottom, sideBottom, pageMm: PAGE_H };
  if (opts.returnDoc) return doc;
  doc.save('CV Suhilman.pdf');
}

function drawHeader(doc, avatarImg) {
  const top = M;
  kit.addImageMm(doc, kit.circularCoverChip(avatarImg, PHOTO, 0.2), M, top, PHOTO, PHOTO);
  kit.strokedRect(doc, M, top, PHOTO, PHOTO, C.rule, 0.3, PHOTO / 2);

  const x = M + PHOTO + 6;
  let y = top + 3;
  y = kit.textTop(doc, content.name, x, y, { family: 'display', weight: 'bold', px: 32, color: C.ink, letterSpacingEm: -0.01 }) + 2.4;
  y = kit.textTop(doc, content.role, x, y, { family: 'body', weight: 'semibold', px: 12, color: C.accent }) + 2.6;
  // status: small green dot + muted text
  const dot = 1.6;
  kit.filledRect(doc, x, y + mm(9.5) * 0.5 - dot / 2 + 0.15, dot, dot, C.green, dot / 2);
  kit.textTop(doc, content.status, x + dot + 1.6, y, { family: 'body', weight: 'medium', px: 9.5, color: C.muted });

  // contact, right-aligned
  const right = M + CONTENT_W;
  let cy = top + 0.6;
  content.contact.forEach(({ value }) => {
    kit.textTop(doc, value, right, cy, { family: 'body', weight: 'regular', px: 9.5, color: C.text, align: 'right' });
    cy += 4.15;
  });

  kit.hLine(doc, M, top + PHOTO + 5, right, C.rule, 0.3);
}

/** Uppercase accent label with a hairline under it. Returns where the section's content starts. */
function heading(doc, label, x, w, y) {
  kit.textTop(doc, label.toUpperCase(), x, y, { family: 'body', weight: 'semibold', px: 8.5, color: C.accent, letterSpacingEm: 0.14 });
  const ruleY = y + mm(8.5) + 1.6;
  kit.hLine(doc, x, ruleY, x + w, C.rule, 0.25);
  return ruleY + 3.2;
}

function drawMain(doc) {
  const x = M, w = MAIN_W;
  let y = BODY_TOP;

  y = heading(doc, 'Profile', x, w, y);
  y = kit.richTextBlock(
    doc,
    content.profile.map((seg) => ({ str: seg.text, weight: seg.strong ? 'semibold' : 'regular', color: seg.strong ? C.ink : C.body })),
    x, y, w, { px: 10.5, lineHeightPx: 10.5 * 1.55, baseColor: C.body }
  );
  y += SECTION_GAP;

  y = heading(doc, 'Experience', x, w, y);
  content.jobs.forEach((job, i) => {
    y = drawJob(doc, x, w, y, job);
    if (i < content.jobs.length - 1) y += 6;
  });
  return y;
}

function drawJob(doc, x, w, y, job) {
  const b1 = base(y, 11.5);
  kit.text(doc, job.company, x, b1, { family: 'body', weight: 'bold', px: 11.5, color: C.ink });
  kit.text(doc, job.period, x + w, b1, { family: 'body', weight: 'medium', px: 9, color: C.muted, align: 'right' });
  y += mm(11.5) + 1.3;

  const b2 = base(y, 10);
  kit.text(doc, job.role, x, b2, { family: 'body', weight: 'semibold', px: 10, color: C.accent });
  kit.text(doc, job.location, x + w, b2, { family: 'body', weight: 'regular', px: 9, color: C.muted, align: 'right' });
  y += mm(10) + 2.2;

  const px = 10;
  const indent = 3.6;
  job.bullets.forEach((runs) => {
    const d = 0.9;
    kit.filledRect(doc, x + 0.5, base(y, px) - mm(px * 0.33) - d / 2, d, d, C.accent, d / 2);
    y = kit.richTextBlock(
      doc,
      runs.map((seg) => ({ str: seg.text, weight: seg.strong ? 'semibold' : 'regular', color: seg.strong ? C.ink : C.text })),
      x + indent, y, w - indent, { px, lineHeightPx: px * 1.45, baseColor: C.text }
    ) + 0.9;
  });

  y += 0.6;
  return kit.richTextBlock(
    doc,
    [{ str: 'Stack  ', weight: 'semibold', color: C.muted }, { str: job.tech, weight: 'regular', color: C.muted }],
    x, y, w, { px: 8.5, lineHeightPx: 8.5 * 1.45, baseColor: C.muted }
  );
}

function drawSide(doc, qrDataUrl) {
  const x = SIDE_X, w = SIDE_W;
  let y = BODY_TOP;
  const rowPx = 10;
  const rowPitch = mm(rowPx) + 2.5;

  const list = (items) => {
    items.forEach((name, i) => {
      kit.textTop(doc, name, x, y, { family: 'body', weight: 'regular', px: rowPx, color: C.text });
      y += i < items.length - 1 ? rowPitch : mm(rowPx);
    });
  };

  y = heading(doc, 'Skills', x, w, y);
  list(content.professionalSkills.map((s) => s.name));
  y += SECTION_GAP;

  y = heading(doc, 'Tech Stack', x, w, y);
  y = drawTags(doc, content.techStack, x, y, w) + SECTION_GAP;

  y = heading(doc, 'Education', x, w, y);
  content.education.forEach((e, i) => {
    y = kit.textBlock(doc, e.school, x, y, w, { family: 'body', weight: 'semibold', px: 9.5, color: C.ink, lineHeightPx: 9.5 * 1.3 }) + 0.7;
    const b = base(y, 8.5);
    kit.text(doc, e.major, x, b, { family: 'body', weight: 'regular', px: 8.5, color: C.muted });
    kit.text(doc, e.year, x + w, b, { family: 'body', weight: 'regular', px: 8.5, color: C.muted, align: 'right' });
    y += mm(8.5) + (i < content.education.length - 1 ? 2.6 : 0);
  });
  y += SECTION_GAP;

  y = heading(doc, 'Soft Skills', x, w, y);
  list(content.softSkills.map((s) => s.name));
  y += SECTION_GAP;

  y = heading(doc, 'Languages', x, w, y);
  content.languages.forEach(({ name, level }, i) => {
    const b = base(y, rowPx);
    kit.text(doc, name, x, b, { family: 'body', weight: 'regular', px: rowPx, color: C.text });
    kit.text(doc, level, x + w, b, { family: 'body', weight: 'regular', px: 9, color: C.muted, align: 'right' });
    y += i < content.languages.length - 1 ? rowPitch : mm(rowPx);
  });
  y += SECTION_GAP + 1;

  // Portfolio QR with its URL beside it
  const qr = 19;
  kit.addImageMm(doc, qrDataUrl, x, y, qr, qr);
  const tx = x + qr + 3.5;
  let ty = y + 3;
  ty = kit.textTop(doc, 'Portfolio', tx, ty, { family: 'body', weight: 'semibold', px: 9, color: C.ink }) + 1.2;
  ty = kit.textTop(doc, 'suhilman.github.io/', tx, ty, { family: 'body', weight: 'regular', px: 8.5, color: C.muted }) + 0.6;
  kit.textTop(doc, 'SUHILMANartz', tx, ty, { family: 'body', weight: 'regular', px: 8.5, color: C.muted });
  return y + qr;
}

/** Flow small grey tags left to right, wrapping. Returns the bottom y. */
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
