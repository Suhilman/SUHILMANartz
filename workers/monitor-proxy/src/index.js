// SUHILMANartz monitor proxy: a small Cloudflare Worker that fetches a fixed set of
// public data feeds, normalizes them into lean JSON and serves them with CORS
// headers to the static map page. It never proxies arbitrary URLs.
//
// Rules this file follows:
// - At most one upstream refresh per cache window per endpoint (per isolate and,
//   where the Cache API works, per data center). Concurrent misses share one fetch.
// - An honest User-Agent and no header spoofing or identity rotation.
// - When an upstream fails: serve the last good copy marked `stale: true`, or 502.
// - Upstream rate-limit hints (OpenSky, ip-api) are honoured by backing off.

import { COUNTRY_CENTROIDS } from './countries.js';

const UA = 'SUHILMANartz-monitor/1.0 (+https://suhilman.github.io/SUHILMANartz)';
const DEFAULT_ORIGINS = 'https://suhilman.github.io,http://localhost:3000';

const ROUTES = {
  '/flights': { maxAge: 60, source: 'OpenSky Network · adsb.fi', load: loadFlights },
  '/fires': { maxAge: 30 * 60, source: 'NASA FIRMS (MODIS C6.1, last 24 h)', load: loadFires },
  '/c2': { maxAge: 60 * 60, source: 'abuse.ch Feodo Tracker', load: loadFeodoC2 },
  '/gdelt': { maxAge: 15 * 60, source: 'GDELT Project 2.0 events (last hour)', load: loadGdelt },
  '/malware': {
    maxAge: 6 * 60 * 60,
    source: 'C2IntelFeeds (drb-ra) · ip-api.com geolocation',
    load: loadMalware,
  },
  '/attacks': {
    maxAge: 30 * 60,
    source: 'Cloudflare Radar',
    load: loadAttacks,
    requires: 'CF_RADAR_TOKEN',
  },
  '/cctv': {
    maxAge: 4 * 60 * 60,
    source: 'osirisai.live public CCTV directory',
    load: loadCctv,
  },
  '/ships': {
    maxAge: 2 * 60,
    source: 'aisstream.io (AIS)',
    load: loadShips,
    requires: 'AISSTREAM_KEY',
  },
};

// Module-level state. Survives between requests inside one isolate and is the
// whole cache when the code runs under Node (no `caches` global there).
const memory = new Map(); // cache key -> { time, body } | { until, data }
const inflight = new Map(); // route path -> Promise<entry>
const upstreamStatus = {}; // upstream name -> last observed status, shown on /health
// Cache keys live under the Worker's own origin (the Cache API is per zone), in a
// path no route serves, so a cached entry can never be requested directly.
let cacheBase = 'https://monitor-proxy.invalid';

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export default {
  async fetch(request, env = {}, ctx = { waitUntil() {} }) {
    const url = new URL(request.url);
    const path = url.pathname;
    cacheBase = url.origin;
    const cors = corsHeaders(request, env);
    const route = ROUTES[path];

    if (!route && path !== '/health') return jsonError(404, 'not found', cors);

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          ...cors,
          'Access-Control-Allow-Methods': 'GET, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
          'Access-Control-Max-Age': '86400',
        },
      });
    }
    if (request.method !== 'GET') {
      return jsonError(405, 'method not allowed', { ...cors, Allow: 'GET, OPTIONS' });
    }

    if (path === '/health') return health(env, cors);
    if (route.requires && !env[route.requires]) return jsonError(501, 'not configured', cors);

    return serveRoute(path, route, env, ctx, cors);
  },
};

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

function corsHeaders(request, env) {
  const headers = { Vary: 'Origin' };
  const origin = request.headers.get('Origin');
  const allowed = String(env.ALLOWED_ORIGINS || DEFAULT_ORIGINS)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (origin && allowed.includes(origin)) headers['Access-Control-Allow-Origin'] = origin;
  return headers;
}

function jsonResponse(body, status, maxAge, extra = {}) {
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': maxAge > 0 ? `public, max-age=${maxAge}` : 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extra,
    },
  });
}

function jsonError(status, error, cors) {
  return jsonResponse(JSON.stringify({ error }), status, 0, cors);
}

function health(env, cors) {
  const endpoints = Object.entries(ROUTES).map(([path, r]) => ({
    path,
    maxAge: r.maxAge,
    source: r.source,
    ...(r.requires ? { configured: Boolean(env[r.requires]) } : {}),
  }));
  const body = JSON.stringify({ ok: true, time: Date.now(), endpoints, upstreams: upstreamStatus });
  return jsonResponse(body, 200, 0, cors);
}

// ---------------------------------------------------------------------------
// Caching: caches.default when available, module memory otherwise
// ---------------------------------------------------------------------------

function cacheApi() {
  try {
    return typeof caches !== 'undefined' && caches.default ? caches.default : null;
  } catch {
    return null;
  }
}

function cacheKey(name) {
  return `${cacheBase}/__cache/${encodeURIComponent(name)}`;
}

async function cacheGet(name) {
  const cache = cacheApi();
  if (!cache) return null;
  try {
    const res = await cache.match(cacheKey(name));
    if (!res) return null;
    return { meta: Number(res.headers.get('X-Meta')) || 0, text: await res.text() };
  } catch {
    return null;
  }
}

function cachePut(name, text, meta, ttl, ctx) {
  const cache = cacheApi();
  if (!cache) return;
  try {
    const res = new Response(text, {
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': `public, max-age=${Math.max(1, Math.ceil(ttl))}`,
        'X-Meta': String(meta),
      },
    });
    const p = cache.put(cacheKey(name), res).catch(() => {});
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(p);
  } catch {
    // Cache API unavailable here (e.g. some preview environments): memory only.
  }
}

// Data entries ({ time, body }) are kept well past their window so a last good
// copy is available when an upstream fails.
function keepSeconds(route) {
  return Math.max(24 * 60 * 60, route.maxAge * 12);
}

async function readEntry(path, route) {
  const mem = memory.get(`data:${path}`);
  if (mem && Date.now() - mem.time < route.maxAge * 1000) return mem;
  const c = await cacheGet(`data:${path}`);
  const fromCache = c && c.meta ? { time: c.meta, body: c.text } : null;
  if (fromCache && (!mem || fromCache.time > mem.time)) {
    memory.set(`data:${path}`, fromCache);
    return fromCache;
  }
  return mem || null;
}

function writeEntry(path, route, entry, ctx) {
  memory.set(`data:${path}`, entry);
  cachePut(`data:${path}`, entry.body, entry.time, keepSeconds(route), ctx);
}

// Short-lived flags: failure backoff per route, rate-limit blocks per upstream.
async function getFlag(name) {
  const mem = memory.get(`flag:${name}`);
  if (mem && mem.until > Date.now()) return mem.data;
  const c = await cacheGet(`flag:${name}`);
  if (c && c.meta > Date.now()) {
    try {
      const data = JSON.parse(c.text);
      memory.set(`flag:${name}`, { until: c.meta, data });
      return data;
    } catch {
      return null;
    }
  }
  return null;
}

function setFlag(name, seconds, data, ctx) {
  const until = Date.now() + seconds * 1000;
  memory.set(`flag:${name}`, { until, data });
  cachePut(`flag:${name}`, JSON.stringify(data), until, seconds, ctx);
}

// ---------------------------------------------------------------------------
// Route serving
// ---------------------------------------------------------------------------

async function serveRoute(path, route, env, ctx, cors) {
  const entry = await readEntry(path, route);
  const age = entry ? (Date.now() - entry.time) / 1000 : Infinity;
  if (entry && age < route.maxAge) {
    // Cache hit: let the browser keep it only for what is left of the window.
    const left = Math.max(1, Math.ceil(route.maxAge - age));
    return jsonResponse(entry.body, 200, left, { ...cors, 'X-Cache': 'HIT' });
  }

  let error = null;
  const failed = await getFlag(`fail:${path}`);
  if (failed) {
    error = failed.error;
  } else {
    try {
      const fresh = await refresh(path, route, env, ctx);
      return jsonResponse(fresh.body, 200, route.maxAge, { ...cors, 'X-Cache': 'MISS' });
    } catch (err) {
      error = errorMessage(err);
    }
  }

  if (entry) {
    const maxAge = Math.min(route.maxAge, 60);
    return jsonResponse(markStale(entry.body), 200, maxAge, { ...cors, 'X-Cache': 'STALE' });
  }
  return jsonError(502, `upstream failed: ${error}`, cors);
}

function refresh(path, route, env, ctx) {
  const running = inflight.get(path);
  if (running) return running;
  const p = (async () => {
    const time = Date.now();
    try {
      const payload = await route.load(env, ctx);
      const entry = { time, body: JSON.stringify({ time, source: route.source, ...payload }) };
      writeEntry(path, route, entry, ctx);
      return entry;
    } catch (err) {
      // Back off before the next attempt so a broken upstream is not hammered.
      setFlag(`fail:${path}`, Math.min(route.maxAge, 300), { error: errorMessage(err) }, ctx);
      throw err;
    } finally {
      inflight.delete(path);
    }
  })();
  inflight.set(path, p);
  return p;
}

function markStale(body) {
  const o = JSON.parse(body);
  return JSON.stringify({ time: o.time, source: o.source, stale: true, ...o });
}

// ---------------------------------------------------------------------------
// Upstream helpers
// ---------------------------------------------------------------------------

class UpstreamError extends Error {
  constructor(upstream, detail) {
    super(`${upstream}: ${detail}`);
    this.upstream = upstream;
  }
}

function errorMessage(err) {
  if (!err) return 'unknown error';
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return 'timeout';
  return String(err.message || err);
}

async function upstream(name, url, { timeout = 20000, headers = {}, method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(url, {
      method,
      body,
      headers: { 'User-Agent': UA, ...headers },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeout),
    });
  } catch (err) {
    upstreamStatus[name] = { at: Date.now(), error: errorMessage(err) };
    throw new UpstreamError(name, errorMessage(err));
  }
  upstreamStatus[name] = { at: Date.now(), status: res.status };
  return res;
}

async function expectOk(name, res) {
  if (res.ok) return res;
  try {
    await res.body?.cancel();
  } catch {
    // ignore
  }
  throw new UpstreamError(name, `HTTP ${res.status}`);
}

const r1 = (n) => Math.round(n * 10) / 10;
const r3 = (n) => Math.round(n * 1000) / 1000;
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function splitLines(text) {
  return text.split('\n').map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l));
}

// ---------------------------------------------------------------------------
// /flights: OpenSky state vectors + adsb.fi military feed
// ---------------------------------------------------------------------------

const OPENSKY_STATES = 'https://opensky-network.org/api/states/all?extended=1';
const OPENSKY_TOKEN =
  'https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token';
const ADSBFI_MIL = 'https://opendata.adsb.fi/api/v2/mil';
const ADSBLOL_POINT = (lat, lon) => `https://api.adsb.lol/v2/lat/${lat}/lon/${lon}/dist/250`;
// When OpenSky is down: a few 250 nm circles from adsb.lol, fetched one after another.
// Override with FALLBACK_POINTS="lat,lon;lat,lon" (keep it short, it runs every window).
const DEFAULT_FALLBACK_POINTS = '-6.2,106.8;1.35,103.99;-8.7,115.2;3.6,98.7';
const KNOT_MS = 0.514444;
const FOOT_M = 0.3048;

let openskyToken = null; // { value, exp }
let lastOpensky = null; // { time, rows } last good OpenSky rows (partial-failure fallback)
let lastMil = null; // { time, rows } last good adsb.fi rows

async function loadFlights(env, ctx) {
  const [os, mil] = await Promise.allSettled([fetchOpensky(env, ctx), fetchAdsbMil()]);
  const now = Date.now();
  const degraded = [];
  let stale = false;

  // Partial failure: reuse the other source's last good rows if they are recent,
  // otherwise serve what we have and name the missing source in `degraded`.
  const pick = (result, last) => {
    if (result.status === 'fulfilled') return result.value;
    degraded.push(errorMessage(result.reason));
    if (last && now - last.time < 5 * 60 * 1000) {
      stale = true;
      return last.rows;
    }
    return null;
  };
  if (os.status === 'fulfilled') lastOpensky = { time: now, rows: os.value };
  if (mil.status === 'fulfilled') lastMil = { time: now, rows: mil.value };
  let osRows = pick(os, lastOpensky);
  const milRows = pick(mil, lastMil);
  if (!osRows) {
    try {
      osRows = await fetchRegionalFallback(env);
      degraded.push('regional adsb.lol coverage only');
    } catch (err) {
      degraded.push(errorMessage(err));
    }
  }
  if (!osRows && !milRows) throw new Error(degraded.join('; '));

  const byHex = new Map();
  for (const row of osRows || []) byHex.set(row[0], row);
  for (const m of milRows || []) {
    const hex = m.row[0];
    if (m.hasPos) {
      byHex.set(hex, m.row); // mil rows replace OpenSky rows with the same hex
    } else if (byHex.has(hex)) {
      const row = byHex.get(hex).slice();
      row[9] = 1;
      row[10] = m.row[10];
      byHex.set(hex, row);
    }
  }

  return {
    ...(stale ? { stale: true } : {}),
    ...(degraded.length ? { degraded } : {}),
    states: [...byHex.values()],
  };
}

async function getOpenskyToken(env) {
  if (!env.OPENSKY_CLIENT_ID || !env.OPENSKY_CLIENT_SECRET) return null;
  if (openskyToken && openskyToken.exp - 60000 > Date.now()) return openskyToken.value;
  const res = await upstream('opensky-auth', OPENSKY_TOKEN, {
    method: 'POST',
    timeout: 10000,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: env.OPENSKY_CLIENT_ID,
      client_secret: env.OPENSKY_CLIENT_SECRET,
    }).toString(),
  });
  await expectOk('opensky-auth', res);
  const j = await res.json();
  if (!j.access_token) throw new UpstreamError('opensky-auth', 'no access_token');
  openskyToken = { value: j.access_token, exp: Date.now() + (Number(j.expires_in) || 1800) * 1000 };
  return openskyToken.value;
}

async function fetchOpensky(env, ctx) {
  const blocked = await getFlag('block:opensky');
  if (blocked) throw new UpstreamError('opensky', blocked.error);

  let token = null;
  try {
    token = await getOpenskyToken(env);
  } catch (err) {
    console.warn('[opensky] token request failed, continuing anonymously:', errorMessage(err));
  }
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await upstream('opensky', OPENSKY_STATES, { timeout: 25000, headers });
  const remaining = res.headers.get('X-Rate-Limit-Remaining');
  if (remaining !== null) upstreamStatus.opensky.rateLimitRemaining = Number(remaining);

  if (res.status === 429) {
    // Honour OpenSky's own back-off hint instead of retrying every window.
    const retry = Number(res.headers.get('X-Rate-Limit-Retry-After-Seconds')) || 300;
    const wait = Math.min(Math.max(retry, 60), 24 * 60 * 60);
    setFlag('block:opensky', wait, { error: `rate limited, retry in ${wait}s` }, ctx);
  }
  if (res.status === 401 && token) openskyToken = null;
  await expectOk('opensky', res);

  const data = await res.json();
  const rows = [];
  for (const s of data.states || []) {
    const lon = num(s[5]);
    const lat = num(s[6]);
    if (lon === null || lat === null) continue;
    const onGround = s[8] ? 1 : 0;
    const alt = num(s[7]) ?? num(s[13]);
    const track = num(s[10]);
    const speed = num(s[9]);
    rows.push([
      String(s[0] || '').toLowerCase(),
      String(s[1] || '').trim(),
      r3(lon),
      r3(lat),
      alt === null ? (onGround ? 0 : null) : Math.round(alt),
      track === null ? null : Math.round(track),
      speed === null ? null : Math.round(speed),
      onGround,
      Number.isInteger(s[17]) ? s[17] : 0,
      0,
      null,
    ]);
  }
  return rows;
}

// ADS-B emitter category (A0-C7, as adsb.fi reports it) -> OpenSky's numeric
// category, so both sources share one scale.
const ADSB_CATEGORY = {
  A0: 1, A1: 2, A2: 3, A3: 4, A4: 5, A5: 6, A6: 7, A7: 8,
  B0: 1, B1: 9, B2: 10, B3: 11, B4: 12, B5: 13, B6: 14, B7: 15,
  C0: 1, C1: 16, C2: 17, C3: 18, C4: 19, C5: 20,
};

async function fetchAdsbMil() {
  const res = await expectOk(
    'adsb.fi',
    await upstream('adsb.fi', ADSBFI_MIL, { headers: { Accept: 'application/json' } })
  );
  return readsbRows(await res.json(), true);
}

async function fetchRegionalFallback(env) {
  const points = String(env.FALLBACK_POINTS || DEFAULT_FALLBACK_POINTS)
    .split(';')
    .map((p) => p.split(',').map(Number))
    .filter(([lat, lon]) => Number.isFinite(lat) && Number.isFinite(lon))
    .slice(0, 6);
  const byHex = new Map();
  let ok = 0;
  for (const [lat, lon] of points) {
    try {
      const res = await expectOk('adsb.lol', await upstream('adsb.lol', ADSBLOL_POINT(lat, lon), { headers: { Accept: 'application/json' } }));
      for (const m of readsbRows(await res.json(), false)) if (m.hasPos) byHex.set(m.row[0], m.row);
      ok += 1;
    } catch (err) {
      console.warn('[adsb.lol] point failed:', errorMessage(err));
    }
    await new Promise((r) => setTimeout(r, 250)); // one request at a time
  }
  if (!ok) throw new UpstreamError('adsb.lol', 'regional fallback failed');
  return [...byHex.values()];
}

// readsb-shaped aircraft list (adsb.fi, adsb.lol) -> our rows.
function readsbRows(data, allMil) {
  const out = [];
  for (const a of data.ac || []) {
    const hex = String(a.hex || '').toLowerCase();
    if (!hex) continue;
    const lon = num(a.lon);
    const lat = num(a.lat);
    const onGround = a.alt_baro === 'ground' ? 1 : 0;
    const altFt = onGround ? 0 : num(a.alt_baro) ?? num(a.alt_geom);
    const track = num(a.track);
    const gs = num(a.gs);
    // Deliberately not copied: r (registration), ownOp (owner/operator), desc, squawk.
    out.push({
      hasPos: lon !== null && lat !== null,
      row: [
        hex,
        String(a.flight || '').trim(),
        lon === null ? null : r3(lon),
        lat === null ? null : r3(lat),
        altFt === null ? null : Math.round(altFt * FOOT_M),
        track === null ? null : Math.round(track),
        gs === null ? null : Math.round(gs * KNOT_MS),
        onGround,
        ADSB_CATEGORY[a.category] ?? 0,
        allMil || (num(a.dbFlags) ?? 0) & 1 ? 1 : 0,
        a.t ? String(a.t) : null,
      ],
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// /fires: NASA FIRMS MODIS C6.1 active fires, last 24 h
// ---------------------------------------------------------------------------

const FIRMS_CSV =
  'https://firms.modaps.eosdis.nasa.gov/data/active_fire/modis-c6.1/csv/MODIS_C6_1_Global_24h.csv';

async function loadFires() {
  const res = await expectOk(
    'firms',
    await upstream('firms', FIRMS_CSV, { timeout: 30000, headers: { Accept: 'text/csv' } })
  );
  const lines = splitLines(await res.text());
  const header = lines[0].split(',');
  const col = (name) => {
    const i = header.indexOf(name);
    if (i < 0) throw new UpstreamError('firms', `missing column ${name}`);
    return i;
  };
  const iLat = col('latitude');
  const iLon = col('longitude');
  const iDate = col('acq_date');
  const iTime = col('acq_time');
  const iConf = col('confidence');
  const iFrp = col('frp');
  const iDn = col('daynight');

  const fires = [];
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i]) continue;
    const f = lines[i].split(',');
    const conf = parseInt(f[iConf], 10);
    if (!(conf >= 30)) continue;
    const lat = parseFloat(f[iLat]);
    const lon = parseFloat(f[iLon]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const hhmm = String(f[iTime]).padStart(4, '0');
    const [y, mo, d] = String(f[iDate]).split('-').map(Number);
    const acq = Date.UTC(y, mo - 1, d, Number(hhmm.slice(0, 2)), Number(hhmm.slice(2, 4)));
    fires.push([
      r3(lon),
      r3(lat),
      r1(parseFloat(f[iFrp]) || 0),
      Math.min(100, conf),
      f[iDn] === 'D' ? 1 : 0,
      Number.isFinite(acq) ? acq : null,
    ]);
  }
  return { fires };
}

// ---------------------------------------------------------------------------
// Public CCTV directory (osirisai.live)
// ---------------------------------------------------------------------------

const CCTV_LIST = 'https://osirisai.live/api/cctv';
const CCTV_TYPES = new Set(['hls', 'mp4', 'mjpeg', 'iframe', 'jpg']);
const r5 = (n) => Math.round(n * 1e5) / 1e5;
const text = (v, max = 160) => (typeof v === 'string' ? v.slice(0, max) : '');
// absolute http(s) URLs and the API's own relative paths survive; anything else becomes ""
const cctvUrl = (u) => (typeof u === 'string' && (/^https?:\/\//i.test(u) || u.startsWith('/api/cctv/')) ? u.slice(0, 600) : '');

async function loadCctv() {
  const res = await upstream('osirisai', CCTV_LIST, { timeout: 60000, headers: { Accept: 'application/json' } });
  if (res.status === 403 && res.headers.get('cf-mitigated') === 'challenge') {
    try { await res.body?.cancel(); } catch { /* ignore */ }
    throw new UpstreamError('osirisai', 'HTTP 403, Cloudflare challenge (the site does not admit server-side clients)');
  }
  const data = await (await expectOk('osirisai', res)).json();

  // the source names repeat tens of thousands of times: send each once
  const sources = [];
  const sourceIndex = new Map();
  const cameras = [];
  for (const c of data.cameras || []) {
    const lat = num(c.lat);
    const lon = num(c.lng);
    if (lat === null || lon === null || !c.id) continue;
    const src = text(c.source, 80);
    let si = sourceIndex.get(src);
    if (si === undefined) {
      si = sources.length;
      sources.push(src);
      sourceIndex.set(src, si);
    }
    cameras.push([
      text(String(c.id), 200),
      r5(lon),
      r5(lat),
      text(c.name),
      text(c.city, 80),
      text(c.country, 60),
      si,
      CCTV_TYPES.has(c.stream_type) ? c.stream_type : '',
      cctvUrl(c.stream_url),
      cctvUrl(c.feed_url),
      cctvUrl(c.external_url),
    ]);
  }
  if (!cameras.length) throw new UpstreamError('osirisai', 'empty camera list');
  return { upstreamTime: Date.parse(data.timestamp) || null, sources, cameras };
}

// ---------------------------------------------------------------------------
// Country centroid placement with a stable per-IP jitter
// ---------------------------------------------------------------------------

function hash32(str, seed) {
  let h = (0x811c9dc5 ^ seed) >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

function jitteredCentroid(country, key, spread = 1.5) {
  const c = COUNTRY_CENTROIDS[String(country || '').toUpperCase()];
  if (!c) return null;
  const jx = (hash32(key, 1) / 0xffffffff) * 2 - 1;
  const jy = (hash32(key, 2) / 0xffffffff) * 2 - 1;
  let lon = c[0] + jx * spread;
  if (lon > 180) lon -= 360;
  if (lon < -180) lon += 360;
  const lat = Math.max(-89, Math.min(89, c[1] + jy * spread));
  return [r3(lon), r3(lat)];
}

// ---------------------------------------------------------------------------
// /c2: abuse.ch Feodo Tracker botnet C2 blocklist
// ---------------------------------------------------------------------------

const FEODO_JSON = 'https://feodotracker.abuse.ch/downloads/ipblocklist.json';

async function loadFeodoC2() {
  const res = await expectOk(
    'feodo',
    await upstream('feodo', FEODO_JSON, { headers: { Accept: 'application/json' } })
  );
  const list = await res.json();
  if (!Array.isArray(list)) throw new UpstreamError('feodo', 'unexpected format');
  const servers = [];
  let unplaced = 0;
  for (const s of list) {
    const ip = String(s.ip_address || '');
    const pos = ip ? jitteredCentroid(s.country, ip) : null;
    if (!pos) {
      unplaced++;
      continue;
    }
    servers.push({
      ip,
      port: s.port ?? null,
      malware: s.malware || null,
      status: s.status || null,
      as: s.as_name || null,
      country: s.country || null,
      firstSeen: s.first_seen || null,
      lastOnline: s.last_online || null,
      lon: pos[0],
      lat: pos[1],
    });
  }
  return { ...(unplaced ? { unplaced } : {}), servers };
}

// ---------------------------------------------------------------------------
// /gdelt: GDELT 2.0 event export, last four 15-minute files
// ---------------------------------------------------------------------------

const GDELT_LASTUPDATE = 'https://data.gdeltproject.org/gdeltv2/lastupdate.txt';
const GDELT_BASE = 'https://data.gdeltproject.org/gdeltv2/';
const GDELT_MAX_ROWS = 3000;
const GDELT_COLUMNS = 61;
// Published export files never change, so parsed rows are kept per file URL and
// each refresh normally downloads only the newest file.
const gdeltFiles = new Map(); // url -> rows

function gdeltStampToMs(stamp) {
  const s = String(stamp);
  return Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10), +s.slice(10, 12), +s.slice(12, 14));
}

function msToGdeltStamp(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}

async function loadGdelt() {
  const res = await expectOk('gdelt', await upstream('gdelt', GDELT_LASTUPDATE, { timeout: 10000 }));
  const text = await res.text();
  const line = splitLines(text).find((l) => /\.export\.CSV\.zip\s*$/i.test(l));
  const latestUrl = line ? line.trim().split(/\s+/).pop() : null;
  const m = latestUrl && latestUrl.match(/(\d{14})\.export\.CSV\.zip$/i);
  if (!m) throw new UpstreamError('gdelt', 'lastupdate.txt has no export URL');

  const latestMs = gdeltStampToMs(m[1]);
  const urls = [0, 1, 2, 3].map(
    (k) => `${GDELT_BASE}${msToGdeltStamp(latestMs - k * 15 * 60 * 1000)}.export.CSV.zip`
  );

  const results = await Promise.allSettled(urls.map((u) => gdeltFileRows(u)));
  for (const key of gdeltFiles.keys()) if (!urls.includes(key)) gdeltFiles.delete(key);
  const ok = results.filter((r) => r.status === 'fulfilled');
  if (!ok.length) throw new UpstreamError('gdelt', errorMessage(results[0].reason));

  // Deduplicate by rounded location + root code + actor pair, keep the most mentioned.
  const best = new Map();
  for (const r of ok) {
    for (const row of r.value) {
      const key = `${row[0].toFixed(2)},${row[1].toFixed(2)}|${row[2]}|${row[6]}|${row[7]}`;
      const prev = best.get(key);
      if (!prev || row[4] > prev[4]) best.set(key, row);
    }
  }
  const events = [...best.values()].sort((a, b) => b[4] - a[4]).slice(0, GDELT_MAX_ROWS);
  return { files: ok.length, events };
}

async function gdeltFileRows(url) {
  if (gdeltFiles.has(url)) return gdeltFiles.get(url);
  // A missing (404) older file only rejects this file; loadGdelt uses the rest.
  const res = await expectOk('gdelt', await upstream('gdelt', url, { timeout: 20000 }));
  const csv = new TextDecoder('utf-8').decode(await unzipFirstEntry(await res.arrayBuffer()));
  const rows = parseGdeltCsv(csv);
  gdeltFiles.set(url, rows);
  return rows;
}

const GDELT_ROOTS = new Set(['14', '18', '19', '20']);

function parseGdeltCsv(csv) {
  const rows = [];
  let start = 0;
  while (start < csv.length) {
    let end = csv.indexOf('\n', start);
    if (end < 0) end = csv.length;
    const line = csv.slice(start, end);
    start = end + 1;
    if (!line) continue;
    const f = line.split('\t');
    if (f.length < GDELT_COLUMNS) continue;
    const quad = f[29];
    const root = f[28];
    if (quad !== '3' && quad !== '4' && !GDELT_ROOTS.has(root)) continue;
    if (!f[56] || !f[57]) continue;
    const lat = parseFloat(f[56]);
    const lon = parseFloat(f[57]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const src = f[60].trim();
    rows.push([
      r3(lon),
      r3(lat),
      parseInt(root, 10),
      r1(parseFloat(f[30]) || 0),
      parseInt(f[31], 10) || 0,
      f[52],
      f[6],
      f[16],
      src.startsWith('https://') ? src : '',
      gdeltStampToMs(f[59]) || null,
    ]);
  }
  return rows;
}

// Minimal ZIP reader for single-file archives: reads the first local file header,
// takes sizes from the central directory when a data descriptor is used, and
// inflates with the platform's DecompressionStream (Workers and Node 18+).
async function unzipFirstEntry(buffer) {
  const dv = new DataView(buffer);
  if (buffer.byteLength < 30 || dv.getUint32(0, true) !== 0x04034b50) {
    throw new Error('zip: no local file header');
  }
  const flags = dv.getUint16(6, true);
  const method = dv.getUint16(8, true);
  let compressedSize = dv.getUint32(18, true);
  const nameLen = dv.getUint16(26, true);
  const extraLen = dv.getUint16(28, true);
  const dataStart = 30 + nameLen + extraLen;

  if (compressedSize === 0 || flags & 0x08) {
    compressedSize = centralDirectorySize(dv, 0);
  }
  if (compressedSize === 0xffffffff) throw new Error('zip: ZIP64 not supported');
  if (dataStart + compressedSize > buffer.byteLength) throw new Error('zip: truncated');

  const data = new Uint8Array(buffer, dataStart, compressedSize);
  if (method === 0) return data;
  if (method !== 8) throw new Error(`zip: unsupported compression method ${method}`);
  const stream = new Response(data).body.pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function centralDirectorySize(dv, localHeaderOffset) {
  const len = dv.byteLength;
  let eocd = -1;
  for (let i = len - 22; i >= Math.max(0, len - 22 - 0xffff); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('zip: no end of central directory');
  const entries = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  for (let n = 0; n < entries && p + 46 <= len; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const size = dv.getUint32(p + 20, true);
    const offset = dv.getUint32(p + 42, true);
    if (offset === localHeaderOffset) return size;
    p += 46 + dv.getUint16(p + 28, true) + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
  }
  throw new Error('zip: entry not in central directory');
}

// ---------------------------------------------------------------------------
// /malware: C2IntelFeeds (30-day C2 IPs) geolocated with ip-api.com batch
// ---------------------------------------------------------------------------

const C2INTEL_CSV =
  'https://raw.githubusercontent.com/drb-ra/C2IntelFeeds/master/feeds/IPC2s-30day.csv';
// ip-api's free tier is HTTP only and limited to 15 batch calls per minute per IP.
const IPAPI_BATCH = 'http://ip-api.com/batch?fields=status,countryCode,city,lat,lon,as,query';
const IPAPI_BATCH_SIZE = 100;
const IPAPI_MAX_BATCHES = 10;
const IPAPI_SPACING_MS = 1000;

const IP_RE = /^(?:\d{1,3}\.){3}\d{1,3}$|^[0-9a-f:]+:[0-9a-f:]*$/i;

async function loadMalware(env, ctx) {
  const res = await expectOk(
    'c2intel',
    await upstream('c2intel', C2INTEL_CSV, { headers: { Accept: 'text/csv, text/plain' } })
  );
  const lines = splitLines(await res.text());

  // Header is "#ip,ioc"; locate columns by name so a reordered file still works.
  let iIp = 0;
  let iIoc = 1;
  const families = new Map(); // ip -> family
  for (const line of lines) {
    if (!line.trim()) continue;
    if (line.startsWith('#')) {
      const h = line.slice(1).split(',').map((s) => s.trim().toLowerCase());
      if (h.includes('ip')) {
        iIp = h.indexOf('ip');
        iIoc = h.indexOf('ioc');
      }
      continue;
    }
    const f = line.split(',');
    const ip = (f[iIp] || '').trim();
    if (!IP_RE.test(ip) || families.has(ip)) continue;
    const ioc = iIoc >= 0 ? (f[iIoc] || '').trim() : '';
    // "Possible Cobaltstrike C2 IP" -> "Cobaltstrike"
    const family = ioc.replace(/^possible\s+/i, '').replace(/\s+c2(\s+ip)?$/i, '') || null;
    families.set(ip, family);
  }

  const ips = [...families.keys()];
  const located = await geolocate(ips.slice(0, IPAPI_BATCH_SIZE * IPAPI_MAX_BATCHES), ctx);
  const servers = [];
  for (const ip of ips) {
    const g = located.get(ip);
    if (!g) continue;
    servers.push({
      ip,
      family: families.get(ip),
      country: g.countryCode || null,
      city: g.city || null,
      as: g.as || null,
      lon: r3(g.lon),
      lat: r3(g.lat),
    });
  }
  const unplaced = ips.length - servers.length;
  if (!servers.length && ips.length) throw new UpstreamError('ip-api', 'no IPs could be geolocated');
  return { ...(unplaced ? { unplaced } : {}), servers };
}

async function geolocate(ips, ctx) {
  const out = new Map();
  for (let b = 0; b * IPAPI_BATCH_SIZE < ips.length && b < IPAPI_MAX_BATCHES; b++) {
    const blocked = await getFlag('block:ip-api');
    if (blocked) break;
    if (b > 0) await new Promise((r) => setTimeout(r, IPAPI_SPACING_MS));

    const batch = ips.slice(b * IPAPI_BATCH_SIZE, (b + 1) * IPAPI_BATCH_SIZE);
    const res = await upstream('ip-api', IPAPI_BATCH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(batch),
    });
    const remaining = Number(res.headers.get('X-Rl'));
    const ttl = Number(res.headers.get('X-Ttl')) || 60;
    if (res.headers.has('X-Rl')) upstreamStatus['ip-api'].rateLimitRemaining = remaining;
    if (res.status === 429) {
      setFlag('block:ip-api', Math.max(ttl, 60), { error: 'rate limited' }, ctx);
      break;
    }
    if (!res.ok) {
      if (!out.size) await expectOk('ip-api', res);
      break;
    }
    for (const g of await res.json()) {
      if (g && g.status === 'success' && num(g.lat) !== null && num(g.lon) !== null) {
        out.set(g.query, g);
      }
    }
    // Stop early rather than run the per-minute allowance down to zero.
    if (res.headers.has('X-Rl') && remaining <= 3) {
      setFlag('block:ip-api', Math.max(ttl, 1), { error: 'near rate limit' }, ctx);
      break;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// /attacks: Cloudflare Radar layer-7 attack origins, last 24 h (optional)
// ---------------------------------------------------------------------------

const RADAR_L7_ORIGINS =
  'https://api.cloudflare.com/client/v4/radar/attacks/layer7/top/locations/origin?dateRange=1d&limit=50&format=json';

async function loadAttacks(env) {
  const res = await upstream('cloudflare-radar', RADAR_L7_ORIGINS, {
    headers: { Authorization: `Bearer ${env.CF_RADAR_TOKEN}`, Accept: 'application/json' },
  });
  await expectOk('cloudflare-radar', res);
  const j = await res.json();
  const top = j && j.result && Array.isArray(j.result.top_0) ? j.result.top_0 : null;
  if (!j.success || !top) throw new UpstreamError('cloudflare-radar', 'unexpected response');
  const origins = [];
  for (const t of top) {
    const country = String(t.originCountryAlpha2 || '').toUpperCase();
    const c = COUNTRY_CENTROIDS[country];
    if (!c) continue;
    origins.push({
      country,
      name: t.originCountryName || country,
      share: r3(parseFloat(t.value) || 0),
      lon: c[0],
      lat: c[1],
    });
  }
  return { origins };
}


// ---------------------------------------------------------------------------
// /ships: AIS positions from aisstream.io. It only offers a WebSocket, so each
// refresh listens for a few seconds, keeps what it heard, and merges it into a
// fleet remembered for 30 minutes (ships report every few seconds to minutes).
// ---------------------------------------------------------------------------

const AIS_URL = 'wss://stream.aisstream.io/v0/stream';
const AIS_LISTEN_MS = 8000;
const AIS_KEEP_MS = 30 * 60 * 1000;
const AIS_MAX = 20000;
const fleet = new Map(); // mmsi -> row

function openSocket(url) {
  // Workers: outbound sockets go through fetch with an Upgrade header.
  if (typeof WebSocketPair !== 'undefined') {
    return fetch(url.replace(/^wss:/, 'https:'), { headers: { Upgrade: 'websocket', 'User-Agent': UA } }).then((res) => {
      const ws = res.webSocket;
      if (!ws) throw new UpstreamError('aisstream', `no websocket (HTTP ${res.status})`);
      ws.accept();
      return ws;
    });
  }
  // Node 22+ and browsers
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.addEventListener('open', () => resolve(ws), { once: true });
    ws.addEventListener('error', () => reject(new UpstreamError('aisstream', 'socket error')), { once: true });
  });
}

async function loadShips(env) {
  const ws = await openSocket(AIS_URL);
  let heard = 0;
  let failure = null;
  let closedEarly = '';
  await new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      try { ws.close(1000, 'snapshot taken'); } catch { /* already closed */ }
      resolve();
    };
    const timer = setTimeout(done, AIS_LISTEN_MS);
    ws.addEventListener('message', async (ev) => {
      let msg;
      try {
        const text = typeof ev.data === 'string' ? ev.data : await new Response(ev.data).text();
        msg = JSON.parse(text);
      } catch {
        return;
      }
      if (msg.error) { failure = String(msg.error); done(); return; }
      const meta = msg.MetaData || {};
      const pos = msg.Message && msg.Message.PositionReport;
      const lat = num(meta.latitude);
      const lon = num(meta.longitude);
      if (!pos || lat === null || lon === null || !meta.MMSI) return;
      heard += 1;
      fleet.set(meta.MMSI, [
        meta.MMSI,
        String(meta.ShipName || '').trim(),
        r3(lon),
        r3(lat),
        num(pos.Cog) === null ? null : Math.round(pos.Cog),
        num(pos.Sog) === null ? null : r1(pos.Sog),
        num(pos.TrueHeading) === null || pos.TrueHeading === 511 ? null : pos.TrueHeading,
        num(pos.NavigationalStatus),
        Date.now(),
      ]);
    });
    ws.addEventListener('close', (ev) => {
      closedEarly = `closed by server${ev && ev.code ? ` (${ev.code}${ev.reason ? `: ${ev.reason}` : ''})` : ''}`;
      done();
    });
    ws.send(JSON.stringify({
      APIKey: env.AISSTREAM_KEY,
      BoundingBoxes: [[[-90, -180], [90, 180]]],
      FilterMessageTypes: ['PositionReport'],
    }));
  });
  if (failure) throw new UpstreamError('aisstream', failure);
  if (!heard && !fleet.size) {
    throw new UpstreamError('aisstream', `no AIS messages${closedEarly ? `, ${closedEarly}` : ''}; check AISSTREAM_KEY`);
  }

  const cutoff = Date.now() - AIS_KEEP_MS;
  for (const [mmsi, row] of fleet) if (row[8] < cutoff) fleet.delete(mmsi);
  const ships = [...fleet.values()].sort((a, b) => b[8] - a[8]).slice(0, AIS_MAX);
  return { heard, ships };
}
