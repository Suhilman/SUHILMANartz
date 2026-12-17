/* eslint-disable no-restricted-globals */
/* SGP4 propagation off the main thread: Starlink alone is ~10k satellites. */
import { twoline2satrec, propagate, gstime, eciToGeodetic, degreesLat, degreesLong } from 'satellite.js';

const groups = new Map(); // key -> [{ name, id, rec }]
let enabled = [];
let timer = null;

const parseTLE = (text) => {
  const lines = text.split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean);
  const out = [];
  for (let i = 0; i + 2 < lines.length; i++) {
    if (lines[i + 1].startsWith('1 ') && lines[i + 2].startsWith('2 ')) {
      try {
        const rec = twoline2satrec(lines[i + 1], lines[i + 2]);
        out.push({ name: lines[i].trim(), id: Number(lines[i + 1].slice(2, 7)), rec });
      } catch {
        /* malformed element set */
      }
      i += 2;
    }
  }
  return out;
};

const locate = (rec, date, gmst) => {
  let pv;
  try {
    pv = propagate(rec, date);
  } catch {
    return null;
  }
  if (!pv || !pv.position || typeof pv.position !== 'object') return null;
  const g = eciToGeodetic(pv.position, gmst);
  const lon = degreesLong(g.longitude);
  const lat = degreesLat(g.latitude);
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
  const v = pv.velocity || { x: 0, y: 0, z: 0 };
  return { lon, lat, alt: g.height, vel: Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z) };
};

const total = () => enabled.reduce((n, k) => n + (groups.get(k) || []).length, 0);

const tick = () => {
  const now = new Date();
  const gmst = gstime(now);
  const features = [];
  enabled.forEach((key) => {
    (groups.get(key) || []).forEach((s) => {
      const p = locate(s.rec, now, gmst);
      if (!p || p.alt < 80) return; // decayed or bad elements
      features.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
        properties: { n: s.name, id: s.id, g: key, alt: Math.round(p.alt), vel: Math.round(p.vel * 100) / 100 },
      });
    });
  });
  self.postMessage({ type: 'positions', features, at: now.getTime() });
};

const schedule = () => {
  clearInterval(timer);
  timer = null;
  if (!enabled.length) {
    self.postMessage({ type: 'positions', features: [], at: Date.now() });
    return;
  }
  tick();
  timer = setInterval(tick, total() > 3000 ? 2000 : 1000);
};

const track = (key, id) => {
  const s = (groups.get(key) || []).find((x) => x.id === id);
  if (!s) return;
  // half an orbit back, one orbit ahead, sampled every 30 s
  const periodMin = (2 * Math.PI) / s.rec.no; // rec.no is rad/min
  const span = Math.min(Math.max(periodMin, 60), 24 * 60);
  const coords = []; // [lon, lat, altKm]
  const now = Date.now();
  const start = now - span * 0.5 * 60000;
  let split = 0; // first sample that lies ahead of now
  const steps = Math.ceil((span * 1.5 * 60) / 30);
  for (let i = 0; i <= steps; i++) {
    const t = new Date(start + i * 30000);
    const p = locate(s.rec, t, gstime(t));
    if (!p) continue;
    let lon = p.lon;
    if (coords.length) {
      const prev = coords[coords.length - 1][0];
      while (lon - prev > 180) lon -= 360;
      while (lon - prev < -180) lon += 360;
    }
    if (t.getTime() <= now) split = coords.length + 1;
    coords.push([lon, p.lat, Math.round(p.alt * 10) / 10]);
  }
  self.postMessage({ type: 'track', key, id, coords, split });
};

self.onmessage = (e) => {
  const msg = e.data || {};
  if (msg.type === 'load') {
    groups.set(msg.key, parseTLE(msg.tle || ''));
    self.postMessage({ type: 'loaded', key: msg.key, count: groups.get(msg.key).length });
    if (enabled.includes(msg.key)) schedule();
  } else if (msg.type === 'enable') {
    enabled = (msg.keys || []).filter((k) => typeof k === 'string');
    schedule();
  } else if (msg.type === 'track') {
    track(msg.key, msg.id);
  }
};
