import React from 'react';
import styled from 'styled-components';
import DocFonts, { DOC_COLORS as C } from './docFonts';
import DocOrnaments from './DocOrnaments';

/**
 * On-screen CV. Same geometry as the PDF generator (public/pdf/cv.js), written
 * in CSS mm so both read as one design. Content lives in
 * public/data/cvContent.js (loaded dynamically because CRA's ModuleScopePlugin
 * blocks static imports from outside src/), shared with the PDF generator.
 */
const CvDocument = () => {
  const [content, setContent] = React.useState(null);

  React.useEffect(() => {
    const url = `${process.env.PUBLIC_URL}/data/cvContent.js`;
    import(/* webpackIgnore: true */ url).then((mod) => setContent(mod.default));
  }, []);

  if (!content) return <Backdrop><DocFonts /></Backdrop>;

  const runs = (segments, strongColor) => segments.map((seg, i) => (
    seg.strong ? <strong key={i} style={strongColor ? { color: strongColor } : undefined}>{seg.text}</strong> : <React.Fragment key={i}>{seg.text}</React.Fragment>
  ));

  return (
    <Backdrop>
      <DocFonts />
      <Page>
        <DocOrnaments />
        <Header>
          <Photo src={`${process.env.PUBLIC_URL}/${content.avatarSrc}`} alt={content.name} />
          <Identity>
            <h1>{content.name}</h1>
            <div className="role">{content.role}</div>
            <div className="status"><span className="dot" />{content.status}</div>
          </Identity>
          <Contact>
            {content.contact.map((c) => (
              <li key={c.label} title={c.label}>{c.value}</li>
            ))}
          </Contact>
        </Header>

        <Body>
          <Main>
            <Section>
              <H2>Profile</H2>
              <Profile>{runs(content.profile)}</Profile>
            </Section>

            <Section>
              <H2>Experience</H2>
              {content.jobs.map((job) => (
                <Job key={job.company}>
                  <div className="row">
                    <span className="company">{job.company}</span>
                    <span className="period">{job.period}</span>
                  </div>
                  <div className="row sub">
                    <span className="role">{job.role}</span>
                    <span className="loc">{job.location}</span>
                  </div>
                  <ul>
                    {job.bullets.map((b, bi) => <li key={bi}>{runs(b)}</li>)}
                  </ul>
                  <div className="stack"><strong>Stack</strong>{job.tech}</div>
                </Job>
              ))}
            </Section>
          </Main>

          <Side>
            <Section>
              <H2>Skills</H2>
              <List>{content.professionalSkills.map((s) => <li key={s.name}>{s.name}</li>)}</List>
            </Section>

            <Section>
              <H2>Tech Stack</H2>
              <Tags>{content.techStack.map((t) => <span key={t}>{t}</span>)}</Tags>
            </Section>

            <Section>
              <H2>Education</H2>
              {content.education.map((e) => (
                <Edu key={e.school}>
                  <div className="school">{e.school}</div>
                  <div className="row"><span>{e.major}</span><span>{e.year}</span></div>
                </Edu>
              ))}
            </Section>

            <Section>
              <H2>Soft Skills</H2>
              <List>{content.softSkills.map((s) => <li key={s.name}>{s.name}</li>)}</List>
            </Section>

            <Section>
              <H2>Languages</H2>
              <List>
                {content.languages.map((l) => (
                  <li key={l.name} className="split"><span>{l.name}</span><span className="muted">{l.level}</span></li>
                ))}
              </List>
            </Section>

            <Qr>
              <img
                alt="QR code to the portfolio site"
                crossOrigin="anonymous"
                src={`https://quickchart.io/qr?text=${encodeURIComponent(content.portfolioUrl)}&size=320&dark=0f172a&light=ffffff&margin=0&ecLevel=Q&format=png`}
              />
              <div>
                <strong>Portfolio</strong>
                <span>suhilman.github.io/<br />SUHILMANartz</span>
              </div>
            </Qr>
          </Side>
        </Body>
      </Page>
    </Backdrop>
  );
};

export default CvDocument;

// ---------------------------------------------------------------------------
// Geometry mirrors public/pdf/cv.js: 14mm margins, 25mm photo, 118mm main
// column + 10mm gutter + 54mm side column, body starting at 50mm.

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
  padding: 14mm 14mm 21mm;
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
  grid-template-columns: 25mm 1fr auto;
  column-gap: 6mm;
  align-items: start;
  padding-bottom: 5mm;
  border-bottom: 0.3mm solid ${C.rule};
  @media (max-width: 820px) {
    grid-template-columns: 72px 1fr;
    row-gap: 16px;
  }
`;

const Photo = styled.img`
  width: 25mm;
  height: 25mm;
  border-radius: 50%;
  object-fit: cover;
  object-position: center 20%;
  border: 0.3mm solid ${C.rule};
  display: block;
  @media (max-width: 820px) { width: 72px; height: 72px; }
`;

const Identity = styled.div`
  padding-top: 3mm;
  h1 {
    font-family: 'Fraunces', Georgia, serif;
    font-weight: 700;
    font-size: 32px;
    line-height: 1;
    letter-spacing: -.01em;
    color: ${C.ink};
  }
  .role { margin-top: 2.4mm; font-size: 12px; line-height: 1; font-weight: 600; color: ${C.accent}; }
  .status {
    margin-top: 2.6mm;
    display: flex;
    align-items: center;
    gap: 1.6mm;
    font-size: 9.5px;
    line-height: 1;
    font-weight: 500;
    color: ${C.muted};
  }
  .dot { width: 1.6mm; height: 1.6mm; border-radius: 50%; background: ${C.green}; flex-shrink: 0; }
  @media (max-width: 820px) { padding-top: 4px; }
`;

const Contact = styled.ul`
  list-style: none;
  text-align: right;
  font-size: 9.5px;
  line-height: 4.15mm;
  color: ${C.text};
  margin-top: -0.4mm;
  @media (max-width: 820px) {
    grid-column: 1 / -1;
    text-align: left;
    font-size: 13px;
    line-height: 1.7;
  }
`;

const Body = styled.div`
  display: grid;
  grid-template-columns: 118mm 1fr;
  column-gap: 10mm;
  padding-top: 6mm;
  @media (max-width: 820px) {
    grid-template-columns: 1fr;
    row-gap: 8px;
    padding-top: 20px;
  }
`;

const Main = styled.main`min-width: 0;`;
const Side = styled.aside`min-width: 0;`;

const Section = styled.section`
  & + & { margin-top: 7mm; }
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

const Profile = styled.p`
  font-size: 10.5px;
  line-height: 1.55;
  color: ${C.body};
  strong { color: ${C.ink}; font-weight: 600; }
  @media (max-width: 820px) { font-size: 14px; }
`;

const Job = styled.article`
  & + & { margin-top: 6mm; }
  .row { display: flex; justify-content: space-between; align-items: baseline; gap: 4mm; }
  .company { font-size: 11.5px; line-height: 1; font-weight: 700; color: ${C.ink}; }
  .period { font-size: 9px; font-weight: 500; color: ${C.muted}; white-space: nowrap; }
  .sub { margin-top: 1.3mm; }
  .role { font-size: 10px; line-height: 1; font-weight: 600; color: ${C.accent}; }
  .loc { font-size: 9px; color: ${C.muted}; white-space: nowrap; }
  ul { list-style: none; margin-top: 2.2mm; }
  li {
    position: relative;
    padding-left: 3.6mm;
    font-size: 10px;
    line-height: 1.45;
    color: ${C.text};
    & + li { margin-top: 0.9mm; }
    &::before {
      content: '';
      position: absolute;
      left: 0.5mm;
      top: calc(0.725em - 0.45mm);
      width: 0.9mm;
      height: 0.9mm;
      border-radius: 50%;
      background: ${C.accent};
    }
    strong { color: ${C.ink}; font-weight: 600; }
  }
  .stack {
    margin-top: 1.5mm;
    font-size: 8.5px;
    line-height: 1.45;
    color: ${C.muted};
    strong { font-weight: 600; margin-right: 1.8mm; }
  }
  @media (max-width: 820px) {
    .company { font-size: 15px; }
    .period, .loc { font-size: 12px; }
    .role { font-size: 13px; }
    li { font-size: 13.5px; }
    .stack { font-size: 12px; }
  }
`;

const List = styled.ul`
  list-style: none;
  li {
    font-size: 10px;
    line-height: 1;
    color: ${C.text};
    & + li { margin-top: 2.5mm; }
  }
  .split { display: flex; justify-content: space-between; }
  .muted { color: ${C.muted}; font-size: 9px; }
  @media (max-width: 820px) { li { font-size: 13.5px; } .muted { font-size: 12px; } }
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

const Edu = styled.div`
  & + & { margin-top: 2.6mm; }
  .school { font-size: 9.5px; line-height: 1.3; font-weight: 600; color: ${C.ink}; }
  .row { margin-top: 0.7mm; display: flex; justify-content: space-between; font-size: 8.5px; line-height: 1; color: ${C.muted}; }
  @media (max-width: 820px) { .school { font-size: 13.5px; } .row { font-size: 12px; } }
`;

const Qr = styled.div`
  margin-top: 8mm;
  display: flex;
  align-items: flex-start;
  gap: 3.5mm;
  img { width: 19mm; height: 19mm; display: block; }
  div { padding-top: 3mm; display: flex; flex-direction: column; gap: 1.2mm; }
  strong { font-size: 9px; line-height: 1; font-weight: 600; color: ${C.ink}; }
  span { font-size: 8.5px; line-height: 1.3; color: ${C.muted}; }
`;
