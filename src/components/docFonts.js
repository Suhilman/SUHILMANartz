import { createGlobalStyle } from 'styled-components';

/**
 * The CV and Portfolio documents are set in Fraunces + Hanken Grotesk, the same
 * TTF files the PDF generator embeds (public/fonts). The site itself never
 * loads these two families, so without this the on-screen documents silently
 * fell back to the browser's default serif/sans and looked nothing like the PDF.
 */
const base = `${process.env.PUBLIC_URL}/fonts`;

const DocFonts = createGlobalStyle`
  @font-face { font-family: 'Hanken Grotesk'; font-weight: 400; font-display: swap; src: url('${base}/HankenGrotesk-Regular.ttf') format('truetype'); }
  @font-face { font-family: 'Hanken Grotesk'; font-weight: 500; font-display: swap; src: url('${base}/HankenGrotesk-Medium.ttf') format('truetype'); }
  @font-face { font-family: 'Hanken Grotesk'; font-weight: 600; font-display: swap; src: url('${base}/HankenGrotesk-SemiBold.ttf') format('truetype'); }
  @font-face { font-family: 'Hanken Grotesk'; font-weight: 700; font-display: swap; src: url('${base}/HankenGrotesk-Bold.ttf') format('truetype'); }
  @font-face { font-family: 'Fraunces'; font-weight: 700; font-display: swap; src: url('${base}/Fraunces-Bold.ttf') format('truetype'); }
`;

/** Shared palette for both documents (screen and PDF use the same values). */
export const DOC_COLORS = {
  accent: '#0e7490',
  ink: '#0f172a',
  text: '#1e293b',
  body: '#334155',
  muted: '#64748b',
  rule: '#e2e8f0',
  tag: '#f1f5f9',
  panel: '#f8fafc',
  green: '#16a34a',
};

export default DocFonts;
