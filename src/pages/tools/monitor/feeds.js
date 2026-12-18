/*
 * Feeds for the extra Global Monitor layers.
 *
 * Feeds that answer browsers directly (CORS) are fetched from here. The ones that
 * do not (ADS-B, FIRMS, abuse.ch, GDELT, C2 geolocation) go through a small proxy of
 * our own, workers/monitor-proxy, whose URL is baked in at build time through
 * REACT_APP_MONITOR_PROXY. Without it those layers say so instead of failing.
 */
import { request } from './sources';
import { COUNTRY_CENTROIDS } from './countries';

const fc = (features) => ({ type: 'FeatureCollection', features });
const point = (lon, lat, properties) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties });
const https = (u) => (typeof u === 'string' && /^https:\/\//.test(u) ? u : '');

const devProxy = () => {
  // development only: point at a local copy of the Worker without rebuilding
  if (process.env.NODE_ENV !== 'development') return '';
  try { return localStorage.getItem('gm-proxy') || ''; } catch { return ''; }
};
export const PROXY = (process.env.REACT_APP_MONITOR_PROXY || devProxy()).replace(/\/+$/, '');

export class NeedsProxy extends Error {
  constructor() {
    super('Needs the monitor proxy');
    this.needsProxy = true;
  }
}

const viaProxy = async (path) => {
  if (!PROXY) throw new NeedsProxy();
  return request(`${PROXY}${path}`, 'json', 40000);
};

/* ------------------------------------------------------------------ */
/* aviation (proxy: OpenSky + adsb.fi military)                        */
/* ------------------------------------------------------------------ */

// ADS-B emitter categories as OpenSky numbers them: 2 light, 3 small, 4 large,
// 5 high-vortex large, 6 heavy, 7 high performance, 8 rotorcraft.
const AIRLINE_CALLSIGN = /^[A-Z]{3}\d/;
export const flightClass = (category, callsign, mil) => {
  if (mil) return 'military';
  if (category === 3) return 'jets';
  if (category === 2 || category === 8) return 'private';
  if (category >= 4 && category <= 7) return 'flights';
  return AIRLINE_CALLSIGN.test(callsign || '') ? 'flights' : 'private';
};

export const fetchFlights = async () => {
  const body = await viaProxy('/flights');
  const counts = { flights: 0, private: 0, jets: 0, military: 0 };
  const features = [];
  (body.states || []).forEach(([hex, callsign, lon, lat, alt, track, speed, ground, category, mil, type]) => {
    if (ground) return;
    const cls = flightClass(category, (callsign || '').trim(), mil);
    counts[cls] += 1;
    features.push(point(lon, lat, { hex, cs: (callsign || '').trim(), alt, trk: track || 0, spd: speed, cls, type: type || '' }));
  });
  return { data: fc(features), counts, time: body.time, stale: !!body.stale };
};

/* ------------------------------------------------------------------ */
/* hazards                                                             */
/* ------------------------------------------------------------------ */

export const fetchFires = async () => {
  const body = await viaProxy('/fires');
  const features = (body.fires || []).map(([lon, lat, frp, conf, day, t]) => point(lon, lat, { frp, conf, day, t }));
  return { data: fc(features), time: body.time };
};

// NWS covers the United States only; keep the warnings that matter on a world map.
export const fetchNws = async () => {
  const body = await request('https://api.weather.gov/alerts/active?status=actual&message_type=alert', 'json', 30000);
  const features = (body.features || [])
    .filter((f) => f.geometry && /^(Extreme|Severe)$/.test(f.properties.severity))
    .map((f) => ({
      type: 'Feature',
      geometry: f.geometry,
      properties: {
        event: f.properties.event,
        severity: f.properties.severity,
        area: f.properties.areaDesc,
        ends: f.properties.ends || f.properties.expires,
        sender: f.properties.senderName,
      },
    }));
  return { data: fc(features) };
};

/* GDACS answers one event type per request and is often slow, so a type that times out
   is skipped rather than holding up the rest. Earthquakes are left to USGS. */
const GDACS_TYPES = ['TC', 'FL', 'DR', 'VO', 'WF'];
export const GDACS_LABEL = { TC: 'Tropical cyclone', FL: 'Flood', DR: 'Drought', VO: 'Volcano', WF: 'Wildfire', EQ: 'Earthquake' };

export const fetchGdacs = async () => {
  const lists = await Promise.allSettled(
    GDACS_TYPES.map((t) => request(`https://www.gdacs.org/gdacsapi/api/events/geteventlist/MAP?eventtype=${t}`, 'json', 20000))
  );
  const points = [];
  const areas = [];
  lists.forEach((r) => {
    if (r.status !== 'fulfilled') return;
    (r.value.features || []).forEach((f) => {
      const p = f.properties || {};
      const props = {
        type: p.eventtype,
        name: p.name || p.eventname,
        level: p.alertlevel || 'Green',
        country: p.country,
        from: p.fromdate,
        to: p.todate,
        severity: p.severitydata && p.severitydata.severitytext,
        url: https(p.url && p.url.report),
      };
      if (f.geometry.type === 'Point' && p.Class === 'Point_Centroid') points.push({ type: 'Feature', geometry: f.geometry, properties: props });
      else if (f.geometry.type === 'Polygon' && /Poly_(Orange|Red)/.test(p.Class || '')) areas.push({ type: 'Feature', geometry: f.geometry, properties: props });
    });
  });
  if (!points.length && lists.every((r) => r.status === 'rejected')) throw new Error('GDACS unreachable');
  return { points: fc(points), areas: fc(areas) };
};

/* ------------------------------------------------------------------ */
/* space weather                                                       */
/* ------------------------------------------------------------------ */

export const fetchAurora = async () => {
  const [oval, kp] = await Promise.all([
    request('https://services.swpc.noaa.gov/json/ovation_aurora_latest.json', 'json', 30000),
    request('https://services.swpc.noaa.gov/json/planetary_k_index_1m.json', 'json', 20000).catch(() => []),
  ]);
  const features = [];
  (oval.coordinates || []).forEach(([lon, lat, p]) => {
    if (p < 6) return;
    features.push(point(lon > 180 ? lon - 360 : lon, lat, { p }));
  });
  const last = Array.isArray(kp) && kp.length ? kp[kp.length - 1] : null;
  return { data: fc(features), kp: last ? Number(last.kp_index ?? last.estimated_kp) : null, time: oval['Forecast Time'] };
};

/* ------------------------------------------------------------------ */
/* network                                                             */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* network intel: open feeds, read straight from the browser           */
/* ------------------------------------------------------------------ */

// The proxy (when connected) geolocates with a bigger database and also serves abuse.ch
// Feodo and Cloudflare Radar. Without it, these layers read three feeds that allow
// browsers: C2IntelFeeds and SANS ISC DShield for the data, GeoJS to place the IPs.

const GEO_CACHE = 'gm-geo-v1';
const readGeoCache = () => {
  try { return JSON.parse(localStorage.getItem(GEO_CACHE) || '{}'); } catch { return {}; }
};
const writeGeoCache = (cache) => {
  try {
    const keys = Object.keys(cache);
    if (keys.length > 4000) keys.slice(0, keys.length - 4000).forEach((k) => { delete cache[k]; });
    localStorage.setItem(GEO_CACHE, JSON.stringify(cache));
  } catch { /* private mode or full: it only costs a re-lookup */ }
};

const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;

/* ip -> [lon, lat, countryCode, city, network]; GeoJS looks up many IPs per request. */
const geolocate = async (ips) => {
  const cache = readGeoCache();
  const need = [...new Set(ips)].filter((ip) => IPV4.test(ip) && !cache[ip]);
  const chunks = [];
  for (let i = 0; i < need.length; i += 80) chunks.push(need.slice(i, i + 80));
  let next = 0;
  let failed = 0;
  await Promise.all(Array.from({ length: Math.min(3, chunks.length) }, async () => {
    while (next < chunks.length) {
      const chunk = chunks[next];
      next += 1;
      try {
        const body = await request(`https://get.geojs.io/v1/ip/geo.json?ip=${chunk.join(',')}`, 'json', 25000);
        (Array.isArray(body) ? body : [body]).forEach((g) => {
          const lat = parseFloat(g.latitude);
          const lon = parseFloat(g.longitude);
          if (g.ip && Number.isFinite(lat) && Number.isFinite(lon)) {
            cache[g.ip] = [lon, lat, g.country_code || '', g.city || '', g.organization_name || ''];
          }
        });
      } catch {
        failed += 1;
      }
    }
  }));
  if (chunks.length) writeGeoCache(cache);
  if (chunks.length && failed === chunks.length) throw new Error('Geolocation service unavailable');
  return cache;
};

const C2_FEEDS = 'https://raw.githubusercontent.com/drb-ra/C2IntelFeeds/master/feeds';
const COUNTRY_NAMES = typeof Intl !== 'undefined' && Intl.DisplayNames ? new Intl.DisplayNames(['en'], { type: 'region' }) : null;
const countryName = (code) => {
  try { return (COUNTRY_NAMES && COUNTRY_NAMES.of(code)) || code; } catch { return code; }
};

// "ip,ioc" or "ip,port,ioc" lines; the family is the IOC text without its boilerplate
const csvRows = (text) => text.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l) => l.split(','));
const familyOf = (ioc) => (ioc || 'Unknown').replace(/^Possible\s+/i, '').replace(/\s+C2.*$/i, '').replace(/^Cobaltstrike$/i, 'Cobalt Strike');

const proxyFirst = async (path, direct) => {
  if (PROXY) {
    try { return { body: await viaProxy(path), proxied: true }; } catch { /* fall back to the open feeds */ }
  }
  return { body: await direct(), proxied: false };
};

export const fetchMalware = async () => {
  const { body } = await proxyFirst('/malware', async () => {
    const rows = csvRows(await request(`${C2_FEEDS}/IPC2s-30day.csv`, 'text', 25000));
    const geo = await geolocate(rows.map((r) => r[0]));
    return {
      servers: rows.filter((r) => geo[r[0]]).map((r) => {
        const g = geo[r[0]];
        return { ip: r[0], family: familyOf(r[1]), country: g[2], city: g[3], as: g[4], lon: g[0], lat: g[1] };
      }),
    };
  });
  const servers = body.servers || [];
  const features = servers.map((s) => point(s.lon, s.lat, { ip: s.ip, family: s.family || 'Unknown', country: s.country, city: s.city, as: s.as }));
  // a faint line from each server to the first one seen in its family
  const hub = {};
  const links = [];
  features.forEach((f) => {
    const fam = f.properties.family;
    if (!hub[fam]) { hub[fam] = f.geometry.coordinates; return; }
    links.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: [hub[fam], f.geometry.coordinates] }, properties: { family: fam } });
  });
  return { data: fc(features), links: fc(links), families: Object.keys(hub).length };
};

export const fetchC2 = async () => {
  const { body, proxied } = await proxyFirst('/c2', async () => {
    // 90 days of IP:port pairs; the 30-day list says which ones are recent
    const [all, recent] = await Promise.all([
      request(`${C2_FEEDS}/IPPortC2s-90day.csv`, 'text', 25000),
      request(`${C2_FEEDS}/IPC2s-30day.csv`, 'text', 25000).catch(() => ''),
    ]);
    const fresh = new Set(csvRows(recent).map((r) => r[0]));
    const byIp = new Map();
    csvRows(all).forEach(([ip, port, ioc]) => {
      const e = byIp.get(ip) || { ip, ports: [], family: familyOf(ioc) };
      if (port && !e.ports.includes(port)) e.ports.push(port);
      byIp.set(ip, e);
    });
    const geo = await geolocate([...byIp.keys()]);
    return {
      servers: [...byIp.values()].filter((e) => geo[e.ip]).map((e) => {
        const g = geo[e.ip];
        return {
          ip: e.ip, port: e.ports.slice(0, 4).join(', ') + (e.ports.length > 4 ? '…' : ''), malware: e.family,
          status: fresh.has(e.ip) ? 'seen in the last 30 days' : 'seen 30-90 days ago', as: g[4], country: g[2], lon: g[0], lat: g[1],
        };
      }),
    };
  });
  const features = (body.servers || []).map((s) =>
    point(s.lon, s.lat, {
      ip: s.ip, port: s.port, malware: s.malware, status: s.status, as: s.as, country: s.country, lastOnline: s.lastOnline,
      src: proxied ? 'Feodo Tracker' : 'C2IntelFeeds',
    })
  );
  const live = features.filter((f) => f.properties.status === 'online' || f.properties.status === 'seen in the last 30 days').length;
  return { data: fc(features), online: live, proxied };
};

export const fetchAttacks = async () => {
  const { body, proxied } = await proxyFirst('/attacks', async () => {
    // SANS ISC DShield: the sources reported most often by its sensors worldwide
    const top = await request('https://isc.sans.edu/api/sources/attacks/100?json', 'json', 25000);
    const geo = await geolocate(top.map((t) => t.ip));
    const byCountry = {};
    let total = 0;
    top.forEach((t) => {
      const g = geo[t.ip];
      if (!g || !g[2]) return;
      const weight = Number(t.count) || 0;
      total += weight;
      byCountry[g[2]] = (byCountry[g[2]] || 0) + weight;
    });
    return {
      origins: Object.entries(byCountry)
        .filter(([code]) => COUNTRY_CENTROIDS[code])
        .map(([code, w]) => ({ country: code, name: countryName(code), share: total ? Math.round((w / total) * 1000) / 10 : 0, lon: COUNTRY_CENTROIDS[code][0], lat: COUNTRY_CENTROIDS[code][1] })),
    };
  });
  const features = (body.origins || []).map((o) => point(o.lon, o.lat, { country: o.country, name: o.name, share: o.share, src: proxied ? 'Cloudflare Radar' : 'SANS ISC DShield' }));
  return { data: fc(features), proxied };
};

/* IODA flags outages per country, region and network; only countries can be placed. */
export const fetchOutages = async () => {
  const now = Math.floor(Date.now() / 1000);
  const body = await request(
    `https://api.ioda.inetintel.cc.gatech.edu/v2/outages/events?from=${now - 48 * 3600}&until=${now}&limit=2000`,
    'json',
    30000
  );
  const byCountry = {};
  (body.data || []).forEach((e) => {
    const m = /^country\/([A-Z]{2})$/.exec(e.location || '');
    if (!m) return;
    const c = byCountry[m[1]] || { code: m[1], name: e.location_name, score: 0, events: 0, sources: new Set(), start: e.start };
    c.score = Math.max(c.score, e.score || 0);
    c.events += 1;
    c.sources.add(e.datasource);
    c.start = Math.min(c.start, e.start);
    byCountry[m[1]] = c;
  });
  const features = Object.values(byCountry)
    .filter((c) => COUNTRY_CENTROIDS[c.code])
    .map((c) => point(COUNTRY_CENTROIDS[c.code][0], COUNTRY_CENTROIDS[c.code][1], {
      code: c.code, name: c.name, score: Math.round(c.score), events: c.events, sources: [...c.sources].join(', '), start: c.start * 1000,
    }));
  return { data: fc(features), asn: (body.data || []).filter((e) => /^asn\//.test(e.location || '')).length };
};

/* ------------------------------------------------------------------ */
/* threat                                                              */
/* ------------------------------------------------------------------ */

export const fetchGdelt = async () => {
  const body = await viaProxy('/gdelt');
  const features = (body.events || []).map(([lon, lat, root, goldstein, mentions, place, a1, a2, url, t]) =>
    point(lon, lat, { root: String(root), g: goldstein, m: mentions, place, a1, a2, url: https(url), t })
  );
  return { data: fc(features) };
};

export const GDELT_ROOT = {
  14: { label: 'Protest', color: '#facc15' },
  15: { label: 'Show of force', color: '#fb923c' },
  17: { label: 'Coercion', color: '#f97316' },
  18: { label: 'Assault', color: '#ef4444' },
  19: { label: 'Fighting', color: '#dc2626' },
  20: { label: 'Mass violence', color: '#991b1b' },
};

export const fetchNuclear = () => request(`${process.env.PUBLIC_URL}/data/geo/nuclear-plants.json`, 'json');

/* ------------------------------------------------------------------ */
/* transit: MBTA publishes live vehicle positions with no key           */
/* ------------------------------------------------------------------ */

export const fetchTransit = async () => {
  const body = await request('https://api-v3.mbta.com/vehicles?fields[vehicle]=latitude,longitude,bearing,current_status,label', 'json', 20000);
  const features = (body.data || [])
    .filter((v) => v.attributes && v.attributes.latitude != null)
    .map((v) => point(v.attributes.longitude, v.attributes.latitude, {
      id: v.id,
      label: v.attributes.label,
      bearing: v.attributes.bearing || 0,
      status: (v.attributes.current_status || '').replace(/_/g, ' ').toLowerCase(),
      route: v.relationships && v.relationships.route && v.relationships.route.data ? v.relationships.route.data.id : '',
      op: 'MBTA (Boston)',
    }));
  return { data: fc(features) };
};

/* ------------------------------------------------------------------ */
/* static sets                                                         */
/* ------------------------------------------------------------------ */

// Approximate positions of the narrowest point of each strait or canal.
export const CHOKEPOINTS = fc([
  ['Strait of Malacca', 101.3, 2.5, 'About a quarter of seaborne trade'],
  ['Singapore Strait', 104.0, 1.2, 'Gateway between Malacca and the South China Sea'],
  ['Sunda Strait', 105.8, -6.0, 'Java–Sumatra passage'],
  ['Lombok Strait', 115.75, -8.5, 'Deep-water bypass for the largest ships'],
  ['Taiwan Strait', 119.5, 24.3, 'East Asia’s main north–south lane'],
  ['Strait of Hormuz', 56.45, 26.57, 'Gulf oil and LNG exports'],
  ['Bab-el-Mandeb', 43.33, 12.58, 'Red Sea southern gate'],
  ['Suez Canal', 32.35, 30.6, 'Mediterranean–Red Sea link'],
  ['Bosphorus', 29.05, 41.1, 'Black Sea access'],
  ['Strait of Gibraltar', -5.6, 35.95, 'Atlantic–Mediterranean gate'],
  ['Dover Strait', 1.45, 51.0, 'World’s busiest shipping lane'],
  ['Danish Straits', 12.7, 55.9, 'Baltic Sea access'],
  ['Panama Canal', -79.68, 9.12, 'Atlantic–Pacific shortcut'],
  ['Cape of Good Hope', 18.47, -34.36, 'Route around Africa'],
].map(([name, lon, lat, note]) => point(lon, lat, { name, note })));

// Broadcasters that allow their 24/7 stream to be embedded play on the map; the rest open YouTube.
export const LIVE_NEWS = fc([
  ['Al Jazeera English', 'Doha', 51.534, 25.286, 'UCNye-wNBqNL5ZzHSJj3l8Bg', true],
  ['DW News', 'Berlin', 13.376, 52.508, 'UCknLrEdhRCp1aegoMqRaCZg', true],
  ['France 24 English', 'Paris', 2.28, 48.83, 'UCQfwfsi5VrQ8yKZ-UWmAEFg', true],
  ['Sky News', 'London', -0.118, 51.5, 'UCoMdktPbSTixAyNGwb-UYkQ', true],
  ['NHK World', 'Tokyo', 139.692, 35.69, 'UCSPEjw8F2nQDtmUKPFNF7_A', true],
  ['CNA 24/7', 'Singapore', 103.852, 1.29, 'UC83jt4dlz1Gjl58fzQrrKZg', true],
  ['WION', 'New Delhi', 77.209, 28.614, 'UC_gUM8rL-Lrg6O3adPW9K1g', true],
  ['NBC News NOW', 'New York', -73.98, 40.759, 'UCeY0bbntWzzVIaj2z3QigXg', false],
  ['ABC News Live', 'New York', -73.979, 40.763, 'UCBi2mrWuNuyYy4gbM6fU18Q', false],
  ['Bloomberg TV', 'New York', -73.988, 40.756, 'UCIALMKvObZNtJ6AmdCLP7Lg', false],
  ['CBC News', 'Toronto', -79.387, 43.644, 'UCuFFtHWoLl5fauMMD5Ww2jA', false],
].map(([name, city, lon, lat, channel, embed]) => point(lon, lat, { name, city, channel, embed })));

export const newsEmbedUrl = (channel) =>
  /^UC[A-Za-z0-9_-]{22}$/.test(channel) ? `https://www.youtube-nocookie.com/embed/live_stream?channel=${channel}&autoplay=1&mute=1` : '';
export const newsPageUrl = (channel) =>
  /^UC[A-Za-z0-9_-]{22}$/.test(channel) ? `https://www.youtube.com/channel/${channel}/live` : '';

/* ------------------------------------------------------------------ */
/* maritime: Digitraffic (Baltic, keyless) + aisstream via the proxy   */
/* ------------------------------------------------------------------ */

// Fintraffic asks API users to name themselves in this header.
const DIGITRAFFIC = { headers: { 'Digitraffic-User': 'SUHILMANartz-monitor' } };
const digitraffic = async (url, timeout = 25000) => {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, { ...DIGITRAFFIC, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
};

let vesselNames = { at: 0, map: new Map() };
const balticNames = async () => {
  if (Date.now() - vesselNames.at < 60 * 60000) return vesselNames.map;
  const list = await digitraffic('https://meri.digitraffic.fi/api/ais/v1/vessels').catch(() => []);
  const map = new Map(list.map((v) => [v.mmsi, { name: (v.name || '').trim(), dest: (v.destination || '').trim() }]));
  if (map.size) vesselNames = { at: Date.now(), map };
  return vesselNames.map;
};

const fetchBalticShips = async () => {
  const [locs, names] = await Promise.all([digitraffic('https://meri.digitraffic.fi/api/ais/v1/locations'), balticNames()]);
  const cutoff = Date.now() - 30 * 60000;
  return (locs.features || [])
    .filter((f) => f.properties && f.properties.timestampExternal > cutoff)
    .map((f) => {
      const p = f.properties;
      const meta = names.get(p.mmsi) || {};
      return {
        mmsi: p.mmsi, name: meta.name || '', dest: meta.dest || '',
        lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1],
        cog: p.cog, sog: p.sog, hdg: p.heading === 511 ? null : p.heading, t: p.timestampExternal, src: 'Digitraffic',
      };
    });
};

const fetchAisShips = async () => {
  const body = await viaProxy('/ships');
  return (body.ships || []).map(([mmsi, name, lon, lat, cog, sog, hdg, , t]) => ({ mmsi, name, dest: '', lon, lat, cog, sog, hdg, t, src: 'aisstream' }));
};

// course over ground can read 360 when unknown; prefer the true heading
const shipBearing = (s) => (s.hdg != null ? s.hdg : s.cog != null && s.cog < 360 ? s.cog : 0);

// a short line ahead of a moving thing: where it will be in `minutes` at this speed
export const vectorAhead = (lon, lat, bearingDeg, speedMs, minutes) => {
  const d = (speedMs * minutes * 60) / 6371000;
  const b = (bearingDeg * Math.PI) / 180;
  const p1 = (lat * Math.PI) / 180;
  const l1 = (lon * Math.PI) / 180;
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
  const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  let lon2 = (l2 * 180) / Math.PI;
  if (lon2 - lon > 180) lon2 -= 360;
  if (lon2 - lon < -180) lon2 += 360;
  return [[lon, lat], [lon2, (p2 * 180) / Math.PI]];
};

export const fetchShips = async () => {
  const [baltic, ais] = await Promise.allSettled([fetchBalticShips(), PROXY ? fetchAisShips() : Promise.reject(new NeedsProxy())]);
  if (baltic.status === 'rejected' && ais.status === 'rejected') throw baltic.reason;
  const byMmsi = new Map();
  [baltic, ais].forEach((r) => {
    if (r.status !== 'fulfilled') return;
    r.value.forEach((s) => {
      const prev = byMmsi.get(s.mmsi);
      if (!prev || (s.t || 0) > (prev.t || 0)) byMmsi.set(s.mmsi, { ...prev, ...s, name: s.name || (prev && prev.name) || '' });
    });
  });
  const ships = [...byMmsi.values()];
  const points = ships.map((s) => point(s.lon, s.lat, {
    mmsi: s.mmsi, name: s.name, dest: s.dest, sog: s.sog, brg: shipBearing(s), t: s.t, src: s.src, moving: s.sog > 0.5 ? 1 : 0,
  }));
  const vectors = ships
    .filter((s) => s.sog > 0.5 && s.sog < 60)
    .map((s) => ({ type: 'Feature', geometry: { type: 'LineString', coordinates: vectorAhead(s.lon, s.lat, shipBearing(s), s.sog * 0.514444, 60) }, properties: { mmsi: s.mmsi } }));
  return {
    data: fc(points),
    vectors: fc(vectors),
    global: ais.status === 'fulfilled',
    aisError: ais.status === 'rejected' && !(ais.reason && ais.reason.needsProxy) ? ais.reason.message : '',
  };
};

export const fetchPorts = () => request(`${process.env.PUBLIC_URL}/data/geo/ports.json`, 'json');

/* Finnish rail publishes every train's GPS position, no key needed. */
export const fetchFinnishTrains = async () => {
  const list = await digitraffic('https://rata.digitraffic.fi/api/v1/train-locations/latest', 20000);
  return list
    .filter((t) => t.location && t.location.coordinates)
    .map((t) => point(t.location.coordinates[0], t.location.coordinates[1], {
      id: `fi-${t.trainNumber}`, label: String(t.trainNumber), bearing: 0, status: `${Math.round(t.speed || 0)} km/h`, route: `VR ${t.trainNumber}`, op: 'VR (Finland)',
    }));
};
