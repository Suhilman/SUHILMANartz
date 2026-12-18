import React from 'react';
import styled from 'styled-components';
import DocFonts, { DOC_COLORS as C } from './docFonts';
import DocOrnaments from './DocOrnaments';

/**
 * On-screen Portfolio. Same geometry as the PDF generator
 * (public/pdf/portfolio.js), written in CSS mm. Content lives in
 * public/data/portfolioContent.js (loaded dynamically because CRA's
 * ModuleScopePlugin blocks static imports from outside src/).
 */
const STATUS = {
  live: { label: 'Live', color: C.green },
  internal: { label: 'Internal', color: C.accent },
  shipped: { label: 'Shipped', color: '#94a3b8' },
};

const PortfolioDocument = () => {
  const [content, setContent] = React.useState(null);

  React.useEffect(() => {
    const url = `${process.env.PUBLIC_URL}/data/portfolioContent.js`;
    import(/* webpackIgnore: true */ url).then((mod) => setContent(mod.default));
  }, []);

  if (!content) return <Backdrop><DocFonts /></Backdrop>;

  return (
    <Backdrop>
      <DocFonts />
      <Page>
        <DocOrnaments />
        <Header>
          <Photo src={`${process.env.PUBLIC_URL}/${content.avatarSrc}`} alt={content.name} />
          <Identity>
            <h1>{content.name}</h1>
            <div className="role">{content.role}<span className="sep">·</span><span className="nb">{content.roleSuffix}</span></div>
            <div className="status"><span className="dot" />{content.availableStatus}</div>
            <p>{content.desc}</p>
          </Identity>
          <Stats>
            {content.highlights.map((h) => (
              <div key={h.label}><div className="n">{h.n}</div><div className="l">{h.label}</div></div>
            ))}
          </Stats>
        </Header>

        <Section>
          <H2>Featured Work</H2>
          <Grid>
            {content.projects.map((p) => {
              const st = STATUS[p.pin] || STATUS.shipped;
              return (
                <Card key={p.glyph}>
                  <div className="top">
                    <span className="glyph">{p.glyph}</span>
                    <span className="status"><i style={{ background: st.color }} />{st.label}</span>
                  </div>
                  <h3>{p.title}</h3>
                  <div className="meta">{p.meta || ' '}</div>
                  <p>{p.desc}</p>
                  <div className="tags">{p.tags.join(' · ')}</div>
                </Card>
              );
            })}
          </Grid>
          <More>{content.moreProjects}</More>
        </Section>

        <Bottom>
          <Section>
            <H2>Tech Stack</H2>
            <Tags>{content.techStack.map((t) => <span key={t}>{t}</span>)}</Tags>
          </Section>
          <Section>
            <H2>Get in touch</H2>
            <p className="sub">{content.contactSub}</p>
            <ContactRow>
              <dl>
                {content.contact.map((c) => (
                  <React.Fragment key={c.label}><dt>{c.label}</dt><dd>{c.value}</dd></React.Fragment>
                ))}
              </dl>
              <figure>
                <img
                  alt="QR code to the portfolio site"
                  crossOrigin="anonymous"
                  src={`https://quickchart.io/qr?text=${encodeURIComponent(content.portfolioUrl)}&size=320&dark=0f172a&light=ffffff&margin=0&ecLevel=Q&format=png`}
                />
                <figcaption>Scan for the site</figcaption>
              </figure>
            </ContactRow>
          </Section>
        </Bottom>
      </Page>
    </Backdrop>
  );
};

export default PortfolioDocument;

// ---------------------------------------------------------------------------
// Geometry mirrors public/pdf/portfolio.js: 12mm margins, 26mm photo, 54mm
// stats column, 3-column grid with 4mm gaps, 3.6mm card padding.

const Backdrop = styled.div`
  min-height: 100%;
  width: 100%;
  background: #eef1f5;
  padding: 24px 0;
  font-family: 'Hanken Grotesk', system-ui, sans-serif;
  color: ${C.text};
  -webkit-font-smoothing: antialiased;
  display: flex;
  justify-content: center;
  *, *::before, *::after { margin: 0; padding: 0; box-sizing: border-box; }
`;

const Page = styled.div`
  width: 210mm;
  min-height: 297mm;
  flex-shrink: 0;
  background: #fff;
  box-shadow: 0 1px 2px rgba(15, 23, 42, .06), 0 12px 40px rgba(15, 23, 42, .10);
  /* bottom padding keeps text clear of the 21mm wave band (DocOrnaments) */
  padding: 12mm 12mm 21mm;
  position: relative;
  isolation: isolate;
  overflow: hidden;
  @media (max-width: 820px) {
    width: 100%;
    min-height: 0;
    /* the wave band scales with page width: 21/210 = 10% of it */
    padding: 24px 20px calc(24px + 10%);
  }
`;

const Header = styled.header`
  display: grid;
  grid-template-columns: 26mm 1fr 54mm;
  column-gap: 6mm;
  align-items: start;
  padding-bottom: 4.5mm;
  border-bottom: 0.3mm solid ${C.rule};
  @media (max-width: 820px) {
    grid-template-columns: 72px 1fr;
    row-gap: 18px;
  }
`;

const Photo = styled.img`
  width: 26mm;
  height: 26mm;
  border-radius: 50%;
  object-fit: cover;
  object-position: center 20%;
  border: 0.3mm solid ${C.rule};
  display: block;
  @media (max-width: 820px) { width: 72px; height: 72px; }
`;

const Identity = styled.div`
  padding-top: 2mm;
  padding-right: 2mm;
  h1 {
    font-family: 'Fraunces', Georgia, serif;
    font-weight: 700;
    font-size: 32px;
    line-height: 1;
    letter-spacing: -.01em;
    color: ${C.ink};
  }
  .role { margin-top: 2.4mm; font-size: 12px; line-height: 1; font-weight: 600; color: ${C.accent}; }
  .sep { color: #94a3b8; margin: 0 2.2mm; }
  .nb { white-space: nowrap; }
  .status {
    margin-top: 2.4mm;
    display: flex;
    align-items: center;
    gap: 1.6mm;
    font-size: 9.5px;
    line-height: 1;
    font-weight: 500;
    color: ${C.muted};
  }
  .dot { width: 1.6mm; height: 1.6mm; border-radius: 50%; background: ${C.green}; flex-shrink: 0; }
  p { margin-top: 3mm; font-size: 10px; line-height: 1.55; color: ${C.body}; }
  @media (max-width: 820px) { p { font-size: 14px; } .role { font-size: 14px; } }
`;

const Stats = styled.div`
  padding-top: 3mm;
  display: grid;
  grid-template-columns: 1fr 1fr;
  row-gap: 4.5mm;
  .n { font-family: 'Fraunces', Georgia, serif; font-weight: 700; font-size: 20px; line-height: 1; color: ${C.ink}; }
  .l { margin-top: 1.4mm; font-size: 8.5px; line-height: 1; color: ${C.muted}; }
  @media (max-width: 820px) {
    grid-column: 1 / -1;
    grid-template-columns: repeat(4, 1fr);
    .l { font-size: 11px; line-height: 1.3; }
  }
`;

const Section = styled.section`
  margin-top: 5.5mm;
`;

const H2 = styled.h2`
  font-size: 8.5px;
  line-height: 1;
  font-weight: 600;
  letter-spacing: .14em;
  text-transform: uppercase;
  color: ${C.accent};
  padding-bottom: 1.6mm;
  border-bottom: 0.25mm solid ${C.rule};
  margin-bottom: 3.2mm;
  @media (max-width: 820px) { font-size: 11px; }
`;

const Grid = styled.div`
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 4mm;
  @media (max-width: 820px) { grid-template-columns: 1fr; gap: 12px; }
`;

const Card = styled.article`
  border: 0.25mm solid ${C.rule};
  border-radius: 1.5mm;
  padding: 3.6mm;
  display: flex;
  flex-direction: column;
  min-width: 0;
  .top { display: flex; justify-content: space-between; align-items: center; font-size: 7.5px; line-height: 1; }
  .glyph { font-weight: 600; letter-spacing: .1em; text-transform: uppercase; color: ${C.accent}; }
  .status { display: flex; align-items: center; gap: 1.3mm; font-weight: 500; color: ${C.muted}; }
  .status i { width: 1.3mm; height: 1.3mm; border-radius: 50%; display: block; }
  h3 {
    margin-top: 2mm;
    font-family: 'Fraunces', Georgia, serif;
    font-weight: 700;
    font-size: 11px;
    line-height: 1.22;
    color: ${C.ink};
  }
  .meta { margin-top: 0.8mm; font-size: 8px; line-height: 1; color: ${C.muted}; }
  p { margin-top: 1.8mm; font-size: 9px; line-height: 1.42; color: ${C.body}; }
  .tags { margin-top: auto; padding-top: 2.4mm; font-size: 8px; line-height: 1.3; font-weight: 500; color: ${C.muted}; }
  @media (max-width: 820px) {
    padding: 14px;
    .top { font-size: 10.5px; }
    h3 { font-size: 16px; }
    .meta { font-size: 12px; }
    p { font-size: 13.5px; }
    .tags { font-size: 12px; }
  }
`;

const More = styled.div`
  margin-top: 2.6mm;
  text-align: right;
  font-size: 8.5px;
  line-height: 1;
  color: ${C.muted};
  @media (max-width: 820px) { font-size: 12px; text-align: left; }
`;

const Bottom = styled.div`
  display: grid;
  grid-template-columns: 92mm 1fr;
  column-gap: 10mm;
  margin-top: 0.5mm;
  .sub { font-size: 9.5px; line-height: 1.45; color: ${C.body}; }
  @media (max-width: 820px) {
    grid-template-columns: 1fr;
    .sub { font-size: 14px; }
  }
`;

const Tags = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 1.4mm;
  span {
    font-size: 8.5px;
    line-height: 4.6mm;
    height: 4.6mm;
    padding: 0 1.8mm;
    border-radius: 0.9mm;
    background: ${C.tag};
    color: ${C.body};
    font-weight: 500;
    white-space: nowrap;
  }
  @media (max-width: 820px) { span { font-size: 12px; height: auto; line-height: 1.9; padding: 0 8px; } }
`;

const ContactRow = styled.div`
  margin-top: 2.6mm;
  display: flex;
  justify-content: space-between;
  gap: 4mm;
  dl {
    display: grid;
    grid-template-columns: 15mm 1fr;
    row-gap: 2.1mm;
    align-items: baseline;
    min-width: 0;
  }
  dt { font-size: 8px; line-height: 1; font-weight: 500; color: ${C.muted}; }
  dd { font-size: 9px; line-height: 1; color: ${C.text}; word-break: break-word; }
  figure { flex-shrink: 0; text-align: center; }
  img { width: 20mm; height: 20mm; display: block; }
  figcaption { margin-top: 1.4mm; font-size: 7.5px; line-height: 1; color: ${C.muted}; }
  @media (max-width: 820px) {
    dl { grid-template-columns: 76px 1fr; row-gap: 10px; }
    dt { font-size: 12px; }
    dd { font-size: 13.5px; }
  }
`;
