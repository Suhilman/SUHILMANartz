import React from 'react';
import styled from 'styled-components';

/**
 * Wave ornaments for the on-screen CV and Portfolio. The shapes live in
 * public/pdf/ornaments.js, shared with the PDF generators so screen and PDF
 * match; it is loaded dynamically because CRA's ModuleScopePlugin blocks
 * static imports from outside src/.
 *
 * Render it inside a page that is `position: relative; isolation: isolate`:
 * the bands sit at z-index -1, above the page's white background and below
 * its text. Each band keeps its viewBox aspect ratio, so on narrow screens it
 * scales down with the page width instead of stretching.
 */
const DocOrnaments = () => {
  const [o, setO] = React.useState(null);

  React.useEffect(() => {
    let alive = true;
    const url = `${process.env.PUBLIC_URL}/pdf/ornaments.js`;
    import(/* webpackIgnore: true */ url).then((mod) => { if (alive) setO(mod); });
    return () => { alive = false; };
  }, []);

  if (!o) return null;

  const band = (b, edge) => (
    <Band
      $edge={edge}
      viewBox={`0 ${b.y0} ${o.PAGE_W} ${b.h}`}
      style={{ aspectRatio: `${o.PAGE_W} / ${b.h}` }}
      aria-hidden="true"
      focusable="false"
    >
      {b.shapes.map((s, i) => <path key={i} fill={s.fill} d={o.toSvgPath(s.d)} />)}
    </Band>
  );

  return (
    <>
      {band(o.TOP, 'top')}
      {band(o.BOTTOM, 'bottom')}
    </>
  );
};

export default DocOrnaments;

const Band = styled.svg`
  position: absolute;
  left: 0;
  ${({ $edge }) => $edge}: 0;
  width: 100%;
  height: auto;
  display: block;
  z-index: -1;
  pointer-events: none;
`;
