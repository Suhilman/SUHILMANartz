/* Public, keyless data sources the globe reads straight from the visitor's browser.
   Every endpoint here sends CORS headers for any origin; nothing is relayed. */

const PUBLIC = process.env.PUBLIC_URL || '';

/* ------------------------------------------------------------------ */
/* fetch + cache                                                       */
/* ------------------------------------------------------------------ */

const readCache = (key) => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

const writeCache = (key, v) => {
  try {
    localStorage.setItem(key, JSON.stringify({ t: Date.now(), v }));
  } catch {
    /* quota or private mode: run without cache */
  }
};

/** Fresh cache wins; otherwise fetch; if the fetch fails, fall back to stale cache. */
const cached = async (key, maxAgeMs, load) => {
  const hit = readCache(key);
  if (hit && Date.now() - hit.t < maxAgeMs) return hit.v;
  try {
    const v = await load();
    writeCache(key, v);
    return v;
  } catch (err) {
    if (hit) return hit.v;
    throw err;
  }
};

export const request = async (url, as = 'json', timeout = 25000, init = {}) => {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    // await here so the timeout also covers a body that trickles in
    return await (as === 'text' ? res.text() : res.json());
  } catch (err) {
    if (err && err.name === 'AbortError') throw new Error('Timed out');
    throw err;
  } finally {
    clearTimeout(timer);
  }
};

const MIN = 60 * 1000;
const HOUR = 60 * MIN;

/* ------------------------------------------------------------------ */
/* basemaps                                                            */
/* ------------------------------------------------------------------ */

export const GLYPHS = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';
export const FONT = ['Noto Sans Regular'];

export const BASEMAPS = {
  dark: {
    label: 'Night',
    style: 'https://tiles.openfreemap.org/styles/dark',
  },
  satellite: {
    label: 'Satellite',
    style: {
      version: 8,
      glyphs: GLYPHS,
      sources: {
        bluemarble: {
          type: 'raster',
          tiles: [
            'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_ShadedRelief_Bathymetry/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpeg',
          ],
          tileSize: 256,
          maxzoom: 8,
          attribution: 'NASA Blue Marble via GIBS',
        },
      },
      layers: [
        { id: 'bg', type: 'background', paint: { 'background-color': '#02040a' } },
        { id: 'bluemarble', type: 'raster', source: 'bluemarble', paint: { 'raster-saturation': -0.15 } },
      ],
    },
  },
};

export const ATTRIBUTION = [
  '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
  'NASA GIBS · EONET',
  'USGS',
  '<a href="https://www.rainviewer.com" target="_blank" rel="noopener">RainViewer</a>',
  '<a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo</a>',
  'CelesTrak',
  '<a href="https://www.submarinecablemap.com" target="_blank" rel="noopener">TeleGeography</a> (CC BY-NC-SA)',
  'NOAA SWPC · NWS',
  '<a href="https://www.gdacs.org" target="_blank" rel="noopener">GDACS</a>',
  '<a href="https://ioda.inetintel.cc.gatech.edu" target="_blank" rel="noopener">IODA</a>',
  'MBTA',
  '<a href="https://www.digitraffic.fi/en/" target="_blank" rel="noopener">Fintraffic Digitraffic</a> (CC BY 4.0)',
  'Natural Earth',
  '<a href="https://datasets.wri.org/dataset/globalpowerplantdatabase" target="_blank" rel="noopener">WRI Power Plants</a> (CC BY 4.0)',
  'Mapzen terrain (AWS Open Data)',
  '<a href="https://tfl.gov.uk/info-for/open-data-users/" target="_blank" rel="noopener">Powered by TfL Open Data</a> · Contains OS data © Crown copyright and database rights',
  'Caltrans',
  'Transport Department, <a href="https://data.gov.hk" target="_blank" rel="noopener">DATA.GOV.HK</a>',
  'Contains information from Traffic Images, <a href="https://data.gov.sg/open-data-licence" target="_blank" rel="noopener">data.gov.sg (Singapore Open Data Licence 1.0)</a>',
  'Iowa DOT',
  'City of Austin',
];

/* ------------------------------------------------------------------ */
/* clouds: geostationary infrared, refreshed by GIBS every 10 minutes  */
/* ------------------------------------------------------------------ */

const gibsIR = (layer) =>
  `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/${layer}/default/default/GoogleMapsCompatible_Level6/{z}/{y}/{x}.png`;

export const CLOUD_LAYERS = [
  { id: 'clouds-goes-w', tiles: gibsIR('GOES-West_ABI_Band13_Clean_Infrared'), bounds: [140, -81, 260, 81] },
  { id: 'clouds-goes-e', tiles: gibsIR('GOES-East_ABI_Band13_Clean_Infrared'), bounds: [-156, -81, -6, 81] },
  { id: 'clouds-him', tiles: gibsIR('Himawari_AHI_Band13_Clean_Infrared'), bounds: [70, -81, 211, 81] },
];

/* ------------------------------------------------------------------ */
/* rain radar                                                          */
/* ------------------------------------------------------------------ */

export const fetchRadarFrames = async () => {
  const j = await request('https://api.rainviewer.com/public/weather-maps.json');
  const frames = [...(j.radar?.past || []), ...(j.radar?.nowcast || [])];
  return frames.map((f) => ({
    time: f.time * 1000,
    tiles: `${j.host}${f.path}/256/{z}/{x}/{y}/2/1_1.png`,
  }));
};

/* ------------------------------------------------------------------ */
/* earthquakes                                                         */
/* ------------------------------------------------------------------ */

export const fetchQuakes = async () => {
  const j = await request('https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_week.geojson');
  const now = Date.now();
  const features = (j.features || [])
    .filter((f) => f.geometry && Array.isArray(f.geometry.coordinates))
    .map((f, i) => {
      const [lon, lat, depth] = f.geometry.coordinates;
      const p = f.properties || {};
      return {
        type: 'Feature',
        id: i,
        geometry: { type: 'Point', coordinates: [lon, lat] },
        properties: {
          mag: typeof p.mag === 'number' ? p.mag : 0,
          place: p.place || 'Unknown location',
          time: p.time,
          ageH: (now - p.time) / HOUR,
          depth: typeof depth === 'number' ? depth : null,
          url: p.url || '',
          tsunami: p.tsunami ? 1 : 0,
        },
      };
    })
    .sort((a, b) => a.properties.mag - b.properties.mag);
  return { type: 'FeatureCollection', features };
};

/* ------------------------------------------------------------------ */
/* natural events (EONET)                                              */
/* ------------------------------------------------------------------ */

export const EVENT_KINDS = {
  severeStorms: { label: 'Storm', color: '#c084fc' },
  wildfires: { label: 'Wildfire', color: '#ff7a1a' },
  volcanoes: { label: 'Volcano', color: '#ff3d5a' },
  seaLakeIce: { label: 'Sea ice', color: '#7dd3fc' },
  floods: { label: 'Flood', color: '#3b82f6' },
  landslides: { label: 'Landslide', color: '#c08457' },
  drought: { label: 'Drought', color: '#eab308' },
  dustHaze: { label: 'Dust & haze', color: '#d6b37a' },
  snow: { label: 'Snow', color: '#e2e8f0' },
  tempExtremes: { label: 'Temperature', color: '#f43f5e' },
  waterColor: { label: 'Water colour', color: '#22d3ee' },
  manmade: { label: 'Man-made', color: '#94a3b8' },
};

const centroid = (geom) => {
  if (geom.type === 'Point') return geom.coordinates;
  const ring = geom.type === 'Polygon' ? geom.coordinates[0] : geom.coordinates;
  const n = ring.length || 1;
  return [ring.reduce((s, c) => s + c[0], 0) / n, ring.reduce((s, c) => s + c[1], 0) / n];
};

const unwrap = (coords) => {
  const out = [];
  coords.forEach(([lon, lat], i) => {
    if (i === 0) { out.push([lon, lat]); return; }
    let l = lon;
    const prev = out[i - 1][0];
    while (l - prev > 180) l -= 360;
    while (l - prev < -180) l += 360;
    out.push([l, lat]);
  });
  return out;
};

export const fetchEvents = async () => {
  const j = await request('https://eonet.gsfc.nasa.gov/api/v3/events/geojson?status=open&days=45');
  const byId = new Map();
  (j.features || []).forEach((f) => {
    const p = f.properties || {};
    if (!f.geometry || !p.id) return;
    const cat = (p.categories && p.categories[0] && p.categories[0].id) || 'manmade';
    if (cat === 'earthquakes') return; // USGS covers these
    const list = byId.get(p.id) || [];
    list.push({ at: Date.parse(p.date) || 0, pos: centroid(f.geometry), p, cat });
    byId.set(p.id, list);
  });

  const points = [];
  const tracks = [];
  byId.forEach((list) => {
    list.sort((a, b) => a.at - b.at);
    const last = list[list.length - 1];
    const kind = EVENT_KINDS[last.cat] ? last.cat : 'manmade';
    const src = (last.p.sources || []).find((s) => /^https:\/\//.test(s.url || ''));
    points.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: last.pos },
      properties: {
        title: last.p.title || 'Event',
        kind,
        color: EVENT_KINDS[kind].color,
        date: last.at,
        since: list[0].at,
        magnitude: last.p.magnitudeValue != null ? `${last.p.magnitudeValue} ${last.p.magnitudeUnit || ''}`.trim() : '',
        source: src ? src.url : '',
        sourceName: src ? src.id : '',
        steps: list.length,
      },
    });
    if (list.length > 1) {
      tracks.push({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: unwrap(list.map((x) => x.pos)) },
        properties: { color: EVENT_KINDS[kind].color, kind },
      });
    }
  });
  return {
    points: { type: 'FeatureCollection', features: points },
    tracks: { type: 'FeatureCollection', features: tracks },
  };
};

/* ------------------------------------------------------------------ */
/* submarine cables (bundled copy: the source sends no CORS header)    */
/* ------------------------------------------------------------------ */

export const fetchCables = async () => {
  const [lines, landings] = await Promise.all([
    request(`${PUBLIC}/data/geo/submarine-cables.json`),
    request(`${PUBLIC}/data/geo/cable-landing-points.json`),
  ]);
  return { lines, landings };
};

/* ------------------------------------------------------------------ */
/* satellites                                                          */
/* ------------------------------------------------------------------ */

export const SAT_GROUPS = [
  { key: 'stations', label: 'Space stations', sub: 'ISS, Tiangong & crew vehicles', color: '#ffd166' },
  { key: 'gnss', label: 'Navigation', sub: 'GPS, Galileo, BeiDou, GLONASS', color: '#5cc8d6' },
  { key: 'weather', label: 'Weather', sub: 'Himawari, GOES, NOAA, Meteosat', color: '#7dd3fc' },
  { key: 'resource', label: 'Earth observation', sub: 'Landsat, Sentinel & friends', color: '#34d399' },
  { key: 'science', label: 'Science', sub: 'Hubble, telescopes, probes', color: '#c4b5fd' },
  { key: 'military', label: 'Military', sub: 'Public military catalogue', color: '#f87171' },
  { key: 'geo', label: 'Comms (GEO)', sub: 'Geostationary relay belt', color: '#f0abfc' },
  { key: 'starlink', label: 'Starlink', sub: 'The big constellation', color: '#94a3b8' },
];

/* CelesTrak publishes new elements every ~2 hours and answers 403 to a repeat download
   before then, so element sets are kept in Cache Storage (Starlink alone is ~1.8 MB,
   too big to trust to localStorage). A stale copy still beats nothing. */
const TLE_STORE = 'gm-tle-v1';

export const fetchTLE = async (group) => {
  const key = `${window.location.origin}/__gm/tle/${encodeURIComponent(group)}`;
  const store = typeof caches !== 'undefined' ? await caches.open(TLE_STORE).catch(() => null) : null;
  let stale = null;
  if (store) {
    const hit = await store.match(key).catch(() => null);
    if (hit) {
      const savedAt = Number(hit.headers.get('x-saved')) || 0;
      const text = await hit.text();
      if (Date.now() - savedAt < 2 * HOUR) return text;
      stale = text;
    }
  }
  try {
    const res = await fetch(`https://celestrak.org/NORAD/elements/gp.php?GROUP=${encodeURIComponent(group)}&FORMAT=tle`);
    const text = await res.text();
    if (res.status === 403) throw new Error('CelesTrak allows one download per 2 h');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (!/^1 /m.test(text)) throw new Error('No elements returned');
    if (store) {
      await store
        .put(key, new Response(text, { headers: { 'content-type': 'text/plain', 'x-saved': String(Date.now()) } }))
        .catch(() => {});
    }
    return text;
  } catch (err) {
    if (stale) return stale;
    throw err;
  }
};

/* ------------------------------------------------------------------ */
/* wind field (GFS via Open-Meteo, 10° grid)                           */
/* ------------------------------------------------------------------ */

const WIND_GRID = { lat0: -70, lon0: -180, dLat: 10, dLon: 10, nLat: 16, nLon: 36 };

export const fetchWind = () =>
  cached('gm-wind', HOUR, async () => {
    const lats = [];
    const lons = [];
    for (let r = 0; r < WIND_GRID.nLat; r++) {
      for (let c = 0; c < WIND_GRID.nLon; c++) {
        lats.push(WIND_GRID.lat0 + r * WIND_GRID.dLat);
        lons.push(WIND_GRID.lon0 + c * WIND_GRID.dLon);
      }
    }
    const url =
      'https://api.open-meteo.com/v1/forecast?current=wind_speed_10m,wind_direction_10m&wind_speed_unit=ms' +
      `&latitude=${lats.join(',')}&longitude=${lons.join(',')}`;
    const rows = await request(url, 'json', 40000);
    const u = [];
    const v = [];
    let time = '';
    rows.forEach((row) => {
      const s = row.current?.wind_speed_10m ?? 0;
      const d = ((row.current?.wind_direction_10m ?? 0) * Math.PI) / 180;
      // meteorological direction = where the wind comes from
      u.push(+(-s * Math.sin(d)).toFixed(2));
      v.push(+(-s * Math.cos(d)).toFixed(2));
      time = row.current?.time || time;
    });
    return { ...WIND_GRID, u, v, time };
  });

/* ------------------------------------------------------------------ */
/* day / night                                                         */
/* ------------------------------------------------------------------ */

const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;

export const subsolarPoint = (date = new Date()) => {
  const d = date.getTime() / 86400000 - 10957.5; // days since J2000.0
  const g = (357.529 + 0.98560028 * d) * D2R;
  const q = 280.459 + 0.98564736 * d;
  const L = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * D2R;
  const e = (23.439 - 0.00000036 * d) * D2R;
  const dec = Math.asin(Math.sin(e) * Math.sin(L)) * R2D;
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)) * R2D;
  const gmst = (((18.697374558 + 24.06570982441908 * d) % 24) + 24) % 24;
  let lon = ra - gmst * 15;
  lon = ((((lon + 180) % 360) + 360) % 360) - 180;
  return { lat: dec, lon };
};

/** Night side as polygons: the sunset line plus a deeper core where the sun is 12° down. */
export const nightGeoJSON = (date = new Date()) => {
  const sun = subsolarPoint(date);
  const dec = Math.abs(sun.lat) < 0.05 ? 0.05 * Math.sign(sun.lat || 1) : sun.lat;
  const pole = dec > 0 ? -89.9 : 89.9;
  const d = Math.abs(dec) * D2R;
  // solve sin(h) = sin(phi)sin(d) + cos(phi)cos(d)cos(H) for phi, per meridian
  const ring = (altitudeDeg) => {
    const sinH = Math.sin(altitudeDeg * D2R);
    const pts = [];
    for (let lon = -180; lon <= 180; lon += 2) {
      const H = (lon - sun.lon) * D2R;
      const A = Math.sin(d);
      const B = Math.cos(d) * Math.cos(H);
      const x = sinH / Math.hypot(A, B);
      let phi;
      if (x <= -1) phi = -90;
      else if (x >= 1) phi = 90;
      else phi = (Math.asin(x) - Math.atan2(B, A)) * R2D;
      phi = Math.max(-89.9, Math.min(89.9, phi));
      pts.push([lon, dec < 0 ? -phi : phi]);
    }
    return [[[-180, pole], ...pts, [180, pole], [-180, pole]]];
  };
  return {
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', properties: { band: 'twilight' }, geometry: { type: 'Polygon', coordinates: ring(-0.833) } },
      { type: 'Feature', properties: { band: 'night' }, geometry: { type: 'Polygon', coordinates: ring(-12) } },
    ],
    sun,
  };
};

/* ------------------------------------------------------------------ */
/* region presets                                                      */
/* ------------------------------------------------------------------ */

export const REGIONS = [
  { key: 'global', label: 'Global', center: [100, 10], zoom: 1.4 },
  { key: 'id', label: 'Indonesia', center: [118, -2.5], zoom: 3.7 },
  { key: 'sea', label: 'SE Asia', center: [112, 8], zoom: 3.4 },
  { key: 'ea', label: 'East Asia', center: [127, 33], zoom: 3.3 },
  { key: 'sa', label: 'South Asia', center: [80, 21], zoom: 3.5 },
  { key: 'me', label: 'Middle East', center: [46, 27], zoom: 3.6 },
  { key: 'eu', label: 'Europe', center: [12, 50], zoom: 3.4 },
  { key: 'af', label: 'Africa', center: [20, 3], zoom: 2.6 },
  { key: 'am', label: 'Americas', center: [-82, 15], zoom: 2.1 },
  { key: 'au', label: 'Oceania', center: [145, -25], zoom: 3.1 },
];
