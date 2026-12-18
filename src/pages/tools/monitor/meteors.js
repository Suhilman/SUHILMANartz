/* Meteors: each link between two locations becomes a bright head with a fading tail
   that streaks along an arc from one end to the other, then rests before the next pass.

   The trails live in a GeoJSON line source with lineMetrics on, so the layer can fade
   them with `line-gradient`; the heads are a plain point source. Both are rewritten
   about 30 times a second, only while the layer is on and the tab is visible. Under
   prefers-reduced-motion nothing moves and a faint static line stays instead. */

export const REDUCED_MOTION = typeof window !== 'undefined' && !!window.matchMedia
  && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const EMPTY = { type: 'FeatureCollection', features: [] };
const TRAIL = 0.3; // tail length, as a share of the link
const REST = 0.3; // share of each cycle a link sits quiet
const SAMPLES = 8; // points along the tail, so it bends with the arc
const FRAME_MS = 33;

const hash = (n) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};
const clampLat = (v) => Math.max(-84, Math.min(84, v));

// one flight path per link: a start, the way to the end, and how far the arc bulges
const prepare = (feature, i) => {
  const c = feature.geometry && feature.geometry.coordinates;
  if (!c || c.length < 2) return null;
  const a = c[0];
  let b = c[c.length - 1];
  // take the short way round the globe
  if (b[0] - a[0] > 180) b = [b[0] - 360, b[1]];
  else if (b[0] - a[0] < -180) b = [b[0] + 360, b[1]];
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len < 0.01) return null;
  // bulge toward the pole side of the link, like a ballistic arc
  let nx = -dy / len;
  let ny = dx / len;
  if (ny < 0) { nx = -nx; ny = -ny; }
  const lift = Math.min(len * 0.16, 16);
  return { a, dx, dy, nx: nx * lift, ny: ny * lift, period: 2600 + hash(i) * 3400, offset: hash(i + 991) * 6000 };
};

const along = (m, t) => {
  const bulge = 4 * t * (1 - t);
  return [m.a[0] + m.dx * t + m.nx * bulge, clampLat(m.a[1] + m.dy * t + m.ny * bulge)];
};

export const createMeteors = (map) => {
  let paths = [];
  let on = false;
  let raf = 0;
  let last = 0;

  const clear = () => {
    ['x-meteors', 'x-meteor-heads'].forEach((id) => {
      const src = map.getSource(id);
      if (src) src.setData(EMPTY);
    });
  };

  const frame = (now) => {
    raf = requestAnimationFrame(frame);
    if (document.hidden || now - last < FRAME_MS) return;
    const trailSrc = map.getSource('x-meteors');
    const headSrc = map.getSource('x-meteor-heads');
    if (!trailSrc || !headSrc) return; // the style is reloading; the next frame will find them
    last = now;
    const trails = [];
    const heads = [];
    paths.forEach((m) => {
      const q = ((now + m.offset) % m.period) / m.period;
      if (q > 1 - REST) return;
      const p = (q / (1 - REST)) * (1 + TRAIL); // runs past 1 so the tail clears the end
      const head = Math.min(p, 1);
      const tail = Math.max(0, p - TRAIL);
      if (head - tail < 0.004) return;
      const coords = [];
      for (let k = 0; k <= SAMPLES; k++) coords.push(along(m, tail + ((head - tail) * k) / SAMPLES));
      trails.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: coords }, properties: {} });
      if (p <= 1) heads.push({ type: 'Feature', geometry: { type: 'Point', coordinates: coords[SAMPLES] }, properties: {} });
    });
    trailSrc.setData({ type: 'FeatureCollection', features: trails });
    headSrc.setData({ type: 'FeatureCollection', features: heads });
  };

  const stop = () => {
    cancelAnimationFrame(raf);
    raf = 0;
  };

  return {
    // features from fetchMalware().links
    setLinks(collection) {
      paths = ((collection && collection.features) || []).map(prepare).filter(Boolean);
    },
    setOn(next) {
      const want = !!next && !REDUCED_MOTION;
      if (want === on) return;
      on = want;
      stop();
      if (on) raf = requestAnimationFrame(frame);
      else clear();
    },
    destroy() {
      on = false;
      stop();
    },
  };
};
