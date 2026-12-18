/*
 * The second tier of Global Monitor layers: aviation, maritime, transit, media,
 * threat, network and 3D display. Each feed is described once here (what it
 * loads, which layer keys it serves) and each map layer once (style, visibility,
 * popup), so GlobalMonitor only wires them in.
 */
import {
  CHOKEPOINTS, GDACS_LABEL, GDELT_ROOT, LIVE_NEWS,
  fetchAttacks, fetchAurora, fetchC2, fetchFires, fetchFlights, fetchGdacs, fetchGdelt, fetchMalware,
  fetchNuclear, fetchNws, fetchOutages, fetchTransit, newsEmbedUrl,
  fetchShips, fetchPorts, fetchFinnishTrains, vectorAhead,
} from './feeds';
import { REDUCED_MOTION } from './meteors';
import { CCTV_COLORS, fetchCctv } from './cctv';
import { request } from './sources';

const EMPTY = { type: 'FeatureCollection', features: [] };
const fmt = (n) => Number(n || 0).toLocaleString('en-US');
const ago = (ms) => {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 90) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 172800) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
};

export const FLIGHT_COLORS = { flights: '#5cc8d6', private: '#a3e635', jets: '#f472b6', military: '#ef4444' };
export const FLIGHT_KEYS = Object.keys(FLIGHT_COLORS);

export const EXTRA_DEFAULTS = {
  flights: false, private: false, jets: false, military: false,
  chokepoints: false, ships: false, ports: false, sdk_sea: false, sdk_air: false, sdk_naval: false,
  transit: false, news: false, cctv: false,
  fires: false, nws: false, gdacs: false, nuclear: false, alerts: false, gdelt: false,
  malware: false, c2: false, outages: false, attacks: false,
  aurora: false, buildings: false, terrain: false,
};

/* ------------------------------------------------------------------ */
/* feeds                                                               */
/* ------------------------------------------------------------------ */

let gdacsMemo = null;
const gdacsOnce = () => {
  if (!gdacsMemo || Date.now() - gdacsMemo.at > 5 * 60000) gdacsMemo = { at: Date.now(), p: fetchGdacs() };
  gdacsMemo.p.catch(() => { gdacsMemo = null; });
  return gdacsMemo.p;
};

/*
 * load(push) feeds map sources through push(sourceId, geojson) and resolves to
 * { rows: { layerKey: 'status line' }, stats?: {...} }.
 */
export const FEEDS = [
  {
    key: 'aviation', rows: [...FLIGHT_KEYS, 'sdk_air'], every: 60000,
    on: (L) => FLIGHT_KEYS.some((k) => L[k]) || L.sdk_air,
    load: async (push) => {
      const { data, counts, stale } = await fetchFlights();
      push('x-flights', data);
      // where each aircraft will be in 10 minutes on its current track
      const vectors = data.features
        .filter((f) => f.properties.spd > 30)
        .map((f) => ({
          type: 'Feature',
          geometry: { type: 'LineString', coordinates: vectorAhead(f.geometry.coordinates[0], f.geometry.coordinates[1], f.properties.trk, f.properties.spd, 10) },
          properties: { cls: f.properties.cls },
        }));
      push('x-flight-vectors', { type: 'FeatureCollection', features: vectors });
      const suffix = stale ? ' · cached' : '';
      return {
        rows: {
          ...Object.fromEntries(FLIGHT_KEYS.map((k) => [k, `${fmt(counts[k])} airborne${suffix}`])),
          sdk_air: `${fmt(vectors.length)} vectors · 10 min ahead`,
        },
        stats: { flights: data.features.length },
      };
    },
  },
  {
    key: 'fires', rows: ['fires'], every: 30 * 60000, on: (L) => L.fires,
    load: async (push) => {
      const { data } = await fetchFires();
      push('x-fires', data);
      return { rows: { fires: `${fmt(data.features.length)} hotspots · 24 h` }, stats: { fires: data.features.length } };
    },
  },
  {
    key: 'nws', rows: ['nws'], every: 10 * 60000, on: (L) => L.nws,
    load: async (push) => {
      const { data } = await fetchNws();
      push('x-nws', data);
      return { rows: { nws: `${fmt(data.features.length)} severe warnings (US)` } };
    },
  },
  {
    key: 'gdacs', rows: ['gdacs'], every: 15 * 60000, on: (L) => L.gdacs,
    load: async (push) => {
      const { points, areas } = await gdacsOnce();
      push('x-gdacs', points);
      push('x-gdacs-area', areas);
      const red = points.features.filter((f) => f.properties.level !== 'Green').length;
      return { rows: { gdacs: `${points.features.length} current · ${red} orange/red` } };
    },
  },
  {
    key: 'alerts', rows: ['alerts'], every: 10 * 60000, on: (L) => L.alerts,
    load: async (push) => {
      const [sig, gd] = await Promise.all([
        request('https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/significant_week.geojson').catch(() => EMPTY),
        gdacsOnce().catch(() => ({ points: EMPTY })),
      ]);
      const pins = [
        ...sig.features.map((f) => ({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: f.geometry.coordinates.slice(0, 2) },
          properties: { kind: 'Earthquake', title: f.properties.title, level: f.properties.alert || (f.properties.mag >= 6.5 ? 'orange' : 'yellow'), t: f.properties.time, url: f.properties.url },
        })),
        ...gd.points.features
          .filter((f) => f.properties.level !== 'Green')
          .map((f) => ({
            type: 'Feature',
            geometry: f.geometry,
            properties: { kind: GDACS_LABEL[f.properties.type] || 'Disaster', title: f.properties.name, level: f.properties.level.toLowerCase(), t: Date.parse(f.properties.from) || 0, url: f.properties.url },
          })),
      ];
      push('x-alerts', { type: 'FeatureCollection', features: pins });
      return { rows: { alerts: `${pins.length} live pins` } };
    },
  },
  {
    key: 'gdelt', rows: ['gdelt'], every: 15 * 60000, on: (L) => L.gdelt,
    load: async (push) => {
      const { data } = await fetchGdelt();
      push('x-gdelt', data);
      return { rows: { gdelt: `${fmt(data.features.length)} events · last hour` } };
    },
  },
  {
    key: 'nuclear', rows: ['nuclear'], every: 0, on: (L) => L.nuclear,
    load: async (push) => {
      const data = await fetchNuclear();
      push('x-nuclear', data);
      return { rows: { nuclear: `${data.features.length} power plants` } };
    },
  },
  {
    key: 'malware', rows: ['malware'], every: 60 * 60000, on: (L) => L.malware,
    load: async (push) => {
      const { data, links, families } = await fetchMalware();
      push('x-malware', data);
      push('x-malware-links', links);
      return { rows: { malware: `${fmt(data.features.length)} C2 hosts · ${families} families` } };
    },
  },
  {
    key: 'c2', rows: ['c2'], every: 60 * 60000, on: (L) => L.c2,
    load: async (push) => {
      const { data, online, proxied } = await fetchC2();
      push('x-c2', data);
      return { rows: { c2: proxied ? `${fmt(data.features.length)} listed · ${fmt(online)} online` : `${fmt(data.features.length)} servers · ${fmt(online)} in last 30 d` } };
    },
  },
  {
    key: 'outages', rows: ['outages'], every: 15 * 60000, on: (L) => L.outages,
    load: async (push) => {
      const { data, asn } = await fetchOutages();
      push('x-outages', data);
      return { rows: { outages: `${data.features.length} countries · ${fmt(asn)} networks` } };
    },
  },
  {
    key: 'attacks', rows: ['attacks'], every: 30 * 60000, on: (L) => L.attacks,
    load: async (push) => {
      const { data } = await fetchAttacks();
      push('x-attacks', data);
      return { rows: { attacks: `${data.features.length} origin countries` } };
    },
  },
  {
    key: 'aurora', rows: ['aurora'], every: 15 * 60000, on: (L) => L.aurora,
    load: async (push) => {
      const { data, kp } = await fetchAurora();
      push('x-aurora', data);
      return { rows: { aurora: kp != null ? `Kp ${kp.toFixed(1)} · 30 min forecast` : '30 min forecast' } };
    },
  },
  {
    key: 'transit', rows: ['transit'], every: 20000, on: (L) => L.transit,
    load: async (push) => {
      const [mbta, vr] = await Promise.allSettled([fetchTransit(), fetchFinnishTrains()]);
      if (mbta.status === 'rejected' && vr.status === 'rejected') throw mbta.reason;
      const features = [
        ...(mbta.status === 'fulfilled' ? mbta.value.data.features : []),
        ...(vr.status === 'fulfilled' ? vr.value : []),
      ];
      push('x-transit', { type: 'FeatureCollection', features });
      return { rows: { transit: `${fmt(features.length)} vehicles · Boston + Finland` } };
    },
  },
  {
    key: 'ships', rows: ['ships', 'sdk_naval'], every: 60000, on: (L) => L.ships || L.sdk_naval,
    load: async (push) => {
      const { data, vectors, global, aisError } = await fetchShips();
      push('x-ships', data);
      push('x-ship-vectors', vectors);
      const scope = global ? 'global AIS' : aisError ? 'Baltic only, global AIS failed' : 'Baltic only';
      return {
        rows: {
          ships: `${fmt(data.features.length)} ships · ${scope}`,
          sdk_naval: `${fmt(vectors.features.length)} vectors · 1 h ahead`,
        },
        stats: { ships: data.features.length },
      };
    },
  },
  {
    key: 'cctv', rows: ['cctv'], every: 0, on: (L) => L.cctv,
    load: async (push) => {
      const { data, countries, failed, more } = await fetchCctv();
      push('x-cctv', data);
      // osirisai.live cameras join later, when (and if) its list arrives
      if (more) more.then((merged) => { if (merged) push('x-cctv', merged.data); });
      const offline = failed ? ` · ${failed} feed${failed > 1 ? 's' : ''} offline` : '';
      return { rows: { cctv: `${fmt(data.features.length)} cameras · ${fmt(countries)} countries${offline}` } };
    },
  },
  {
    key: 'ports', rows: ['ports'], every: 0, on: (L) => L.ports,
    load: async (push) => {
      const data = await fetchPorts();
      push('x-ports', data);
      return { rows: { ports: `${fmt(data.features.length)} ports` } };
    },
  },
];

/* ------------------------------------------------------------------ */
/* map layers                                                          */
/* ------------------------------------------------------------------ */

const DEM_TILES = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';

const planeImage = () => {
  const size = 48;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d');
  g.translate(size / 2, size / 2);
  g.fillStyle = '#fff';
  g.beginPath();
  // nose up; fuselage, wings, tailplane
  g.moveTo(0, -20);
  g.lineTo(3, -12); g.lineTo(3, -4); g.lineTo(19, 5); g.lineTo(19, 9); g.lineTo(3, 4);
  g.lineTo(3, 13); g.lineTo(8, 17); g.lineTo(8, 20); g.lineTo(0, 18);
  g.lineTo(-8, 20); g.lineTo(-8, 17); g.lineTo(-3, 13); g.lineTo(-3, 4);
  g.lineTo(-19, 9); g.lineTo(-19, 5); g.lineTo(-3, -4); g.lineTo(-3, -12);
  g.closePath();
  g.fill();
  return g.getImageData(0, 0, size, size);
};

const shipImage = () => {
  const size = 40;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d');
  g.translate(size / 2, size / 2);
  g.fillStyle = '#fff';
  g.beginPath();
  // bow up
  g.moveTo(0, -16);
  g.quadraticCurveTo(7, -6, 6, 6);
  g.lineTo(5, 15); g.lineTo(-5, 15); g.lineTo(-6, 6);
  g.quadraticCurveTo(-7, -6, 0, -16);
  g.closePath();
  g.fill();
  return g.getImageData(0, 0, size, size);
};

const SOURCES = [
  'x-flights', 'x-fires', 'x-nws', 'x-gdacs', 'x-gdacs-area', 'x-alerts', 'x-gdelt', 'x-nuclear',
  'x-malware', 'x-malware-links', 'x-c2', 'x-outages', 'x-attacks', 'x-aurora', 'x-transit',
  'x-ships', 'x-ship-vectors', 'x-flight-vectors', 'x-ports',
];

const GDACS_LEVEL = ['match', ['get', 'level'], 'Red', '#ef4444', 'Orange', '#f97316', '#22c55e'];
const GDELT_COLOR = ['match', ['get', 'root'], ...Object.entries(GDELT_ROOT).flatMap(([k, v]) => [k, v.color]), '#a78bfa'];

/* which layer key shows which map layer */
export const EXTRA_VIS = {
  'x-hillshade': (L) => L.terrain,
  'x-aurora': (L) => L.aurora,
  'x-nws-fill': (L) => L.nws,
  'x-nws-line': (L) => L.nws,
  'x-gdacs-area': (L) => L.gdacs,
  'x-buildings': (L) => L.buildings,
  'x-fires': (L) => L.fires,
  'x-sdk-sea-glow': (L) => L.sdk_sea,
  'x-sdk-sea': (L) => L.sdk_sea,
  'x-ports': (L) => L.ports,
  'x-ports-label': (L) => L.ports,
  'x-ship-vectors': (L) => L.sdk_naval,
  'x-ships': (L) => L.ships,
  'x-flight-vectors': (L) => L.sdk_air,
  'x-chokepoints': (L) => L.chokepoints,
  'x-chokepoints-label': (L) => L.chokepoints,
  'x-nuclear': (L) => L.nuclear,
  'x-outages': (L) => L.outages,
  'x-attacks': (L) => L.attacks,
  'x-malware-links': (L) => L.malware,
  'x-meteor-trail': (L) => L.malware,
  'x-meteor-head': (L) => L.malware,
  'x-malware': (L) => L.malware,
  'x-c2': (L) => L.c2,
  'x-gdelt': (L) => L.gdelt,
  'x-gdacs': (L) => L.gdacs,
  'x-transit': (L) => L.transit,
  'x-flights': (L) => FLIGHT_KEYS.some((k) => L[k]),
  'x-news': (L) => L.news,
  'x-news-label': (L) => L.news,
  'x-alerts-pulse': (L) => L.alerts,
  'x-alerts': (L) => L.alerts,
  'x-cctv': (L) => L.cctv,
};

export const flightFilter = (L) => ['in', ['get', 'cls'], ['literal', FLIGHT_KEYS.filter((k) => L[k])]];

/* topmost first when several features sit under the pointer */
export const EXTRA_INTERACTIVE = [
  'x-news', 'x-cctv', 'x-alerts', 'x-flights', 'x-ships', 'x-transit', 'x-gdacs', 'x-gdelt', 'x-c2', 'x-malware',
  'x-attacks', 'x-outages', 'x-nuclear', 'x-chokepoints', 'x-ports', 'x-fires', 'x-nws-fill',
];

/**
 * Adds every extra source and layer. `below` is the id the weather-like layers sit
 * under (the basemap labels anchor); point layers go under `pointsBelow` so quakes
 * and satellites stay on top.
 */
export const installExtra = (map, L, data, { below, pointsBelow, font }) => {
  const vis = (id) => (EXTRA_VIS[id](L) ? 'visible' : 'none');
  SOURCES.forEach((id) => {
    if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data: data[id] || EMPTY });
  });
  // lineMetrics lets the trail fade along its length (line-gradient)
  if (!map.getSource('x-meteors')) map.addSource('x-meteors', { type: 'geojson', data: EMPTY, lineMetrics: true });
  if (!map.getSource('x-meteor-heads')) map.addSource('x-meteor-heads', { type: 'geojson', data: EMPTY });
  if (!map.getSource('x-chokepoints')) map.addSource('x-chokepoints', { type: 'geojson', data: CHOKEPOINTS });
  if (!map.getSource('x-news')) map.addSource('x-news', { type: 'geojson', data: LIVE_NEWS });
  // every camera is its own dot at every zoom (no clustering); tolerance 0 keeps points exact
  if (!map.getSource('x-cctv')) map.addSource('x-cctv', { type: 'geojson', data: data['x-cctv'] || EMPTY, tolerance: 0 });
  if (!map.getSource('x-dem')) map.addSource('x-dem', { type: 'raster-dem', tiles: [DEM_TILES], encoding: 'terrarium', tileSize: 256, maxzoom: 14 });
  if (!map.getSource('x-ofm')) map.addSource('x-ofm', { type: 'vector', url: 'https://tiles.openfreemap.org/planet' });
  if (!map.hasImage('gm-plane')) map.addImage('gm-plane', planeImage(), { sdf: true, pixelRatio: 2 });
  if (!map.hasImage('gm-ship')) map.addImage('gm-ship', shipImage(), { sdf: true, pixelRatio: 2 });

  const add = (spec, before) => {
    if (map.getLayer(spec.id)) return;
    map.addLayer({ ...spec, layout: { ...(spec.layout || {}), visibility: vis(spec.id) } }, before);
  };

  /* under the labels, with the other weather */
  add({ id: 'x-hillshade', type: 'hillshade', source: 'x-dem', paint: { 'hillshade-exaggeration': 0.45, 'hillshade-shadow-color': '#020617', 'hillshade-highlight-color': '#94a3b8' } }, below);
  add({
    id: 'x-aurora', type: 'circle', source: 'x-aurora',
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, 3, 4, 9],
      'circle-blur': 1,
      'circle-color': ['interpolate', ['linear'], ['get', 'p'], 6, '#14532d', 20, '#22c55e', 45, '#a3e635', 70, '#f0abfc'],
      'circle-opacity': ['interpolate', ['linear'], ['get', 'p'], 6, 0.18, 40, 0.55, 80, 0.8],
    },
  }, below);
  add({ id: 'x-nws-fill', type: 'fill', source: 'x-nws', paint: { 'fill-color': ['match', ['get', 'severity'], 'Extreme', '#d946ef', '#ef4444'], 'fill-opacity': 0.22 } }, below);
  add({ id: 'x-nws-line', type: 'line', source: 'x-nws', paint: { 'line-color': ['match', ['get', 'severity'], 'Extreme', '#f0abfc', '#fca5a5'], 'line-width': 0.8, 'line-opacity': 0.7 } }, below);
  add({ id: 'x-gdacs-area', type: 'fill', source: 'x-gdacs-area', paint: { 'fill-color': GDACS_LEVEL, 'fill-opacity': 0.12, 'fill-outline-color': GDACS_LEVEL } }, below);

  /* 3D city blocks from the OpenMapTiles building layer */
  add({
    id: 'x-buildings', type: 'fill-extrusion', source: 'x-ofm', 'source-layer': 'building', minzoom: 14,
    paint: {
      'fill-extrusion-color': ['interpolate', ['linear'], ['coalesce', ['get', 'render_height'], 8], 0, '#1e293b', 60, '#334155', 200, '#5cc8d6'],
      'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 8],
      'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
      'fill-extrusion-opacity': 0.85,
    },
  }, pointsBelow);

  /* "maritime lines": the cable network drawn as a glowing mesh, as OSIRIS does */
  if (map.getSource('cables')) {
    add({ id: 'x-sdk-sea-glow', type: 'line', source: 'cables', paint: { 'line-color': '#1976D2', 'line-width': 6, 'line-blur': 5, 'line-opacity': 0.35 } }, pointsBelow);
    add({ id: 'x-sdk-sea', type: 'line', source: 'cables', paint: { 'line-color': '#3b8fe8', 'line-width': 1.1, 'line-opacity': 0.85 } }, pointsBelow);
  }
  add({ id: 'x-flight-vectors', type: 'line', source: 'x-flight-vectors', paint: { 'line-color': ['match', ['get', 'cls'], ...FLIGHT_KEYS.flatMap((k) => [k, FLIGHT_COLORS[k]]), '#94a3b8'], 'line-width': 1, 'line-opacity': 0.55 } }, pointsBelow);
  add({ id: 'x-ship-vectors', type: 'line', source: 'x-ship-vectors', paint: { 'line-color': '#22d3ee', 'line-width': 1, 'line-opacity': 0.6, 'line-dasharray': [2, 2] } }, pointsBelow);
  add({
    id: 'x-ports', type: 'circle', source: 'x-ports',
    paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, 1.6, 6, 4], 'circle-color': '#93c5fd', 'circle-opacity': 0.8, 'circle-stroke-color': '#0b1220', 'circle-stroke-width': 0.6 },
  }, pointsBelow);
  add({
    id: 'x-ports-label', type: 'symbol', source: 'x-ports', minzoom: 4.5,
    layout: { 'text-field': ['get', 'name'], 'text-font': [font], 'text-size': 10, 'text-offset': [0, 0.9], 'text-anchor': 'top', 'text-optional': true },
    paint: { 'text-color': '#bfdbfe', 'text-halo-color': '#020617', 'text-halo-width': 1.1 },
  }, pointsBelow);
  add({
    id: 'x-ships', type: 'symbol', source: 'x-ships',
    layout: {
      'icon-image': 'gm-ship',
      'icon-size': ['interpolate', ['linear'], ['zoom'], 1, 0.3, 6, 0.5, 11, 0.85],
      'icon-rotate': ['get', 'brg'],
      'icon-rotation-alignment': 'map',
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
    },
    paint: { 'icon-color': ['case', ['==', ['get', 'moving'], 1], '#22d3ee', '#64748b'], 'icon-opacity': 0.9 },
  }, pointsBelow);

  /* points, under quakes and satellites */
  add({
    id: 'x-fires', type: 'circle', source: 'x-fires',
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, ['interpolate', ['linear'], ['get', 'frp'], 0, 1, 100, 2.2, 1000, 4], 8, ['interpolate', ['linear'], ['get', 'frp'], 0, 3, 100, 6, 1000, 12]],
      'circle-color': ['interpolate', ['linear'], ['get', 'frp'], 0, '#fde047', 30, '#fb923c', 150, '#ef4444', 600, '#be123c'],
      'circle-opacity': 0.85,
      'circle-blur': 0.3,
    },
  }, pointsBelow);
  add({
    id: 'x-chokepoints', type: 'circle', source: 'x-chokepoints',
    paint: { 'circle-radius': 6, 'circle-color': 'rgba(56,189,248,0.15)', 'circle-stroke-color': '#38bdf8', 'circle-stroke-width': 1.5 },
  }, pointsBelow);
  add({
    id: 'x-chokepoints-label', type: 'symbol', source: 'x-chokepoints', minzoom: 2.5,
    layout: { 'text-field': ['get', 'name'], 'text-font': [font], 'text-size': 11, 'text-offset': [0, 1.2], 'text-anchor': 'top' },
    paint: { 'text-color': '#7dd3fc', 'text-halo-color': '#020617', 'text-halo-width': 1.2 },
  }, pointsBelow);
  add({
    id: 'x-nuclear', type: 'circle', source: 'x-nuclear',
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, ['interpolate', ['linear'], ['get', 'mw'], 0, 2, 4000, 4.5], 6, ['interpolate', ['linear'], ['get', 'mw'], 0, 5, 4000, 10]],
      'circle-color': '#facc15',
      'circle-opacity': 0.25,
      'circle-stroke-color': '#facc15',
      'circle-stroke-width': 1.4,
    },
  }, pointsBelow);
  add({
    id: 'x-outages', type: 'circle', source: 'x-outages',
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['get', 'events'], 1, 8, 10, 16, 40, 26],
      'circle-color': '#fb923c',
      'circle-opacity': 0.18,
      'circle-stroke-color': '#fb923c',
      'circle-stroke-width': 1.5,
      'circle-stroke-opacity': 0.8,
    },
  }, pointsBelow);
  add({
    id: 'x-attacks', type: 'circle', source: 'x-attacks',
    paint: { 'circle-radius': ['interpolate', ['linear'], ['get', 'share'], 0, 4, 10, 14, 40, 30], 'circle-color': '#e11d48', 'circle-opacity': 0.3, 'circle-stroke-color': '#fb7185', 'circle-stroke-width': 1 },
  }, pointsBelow);
  // the links themselves are only a faint guide; the meteors (meteors.js) do the moving
  add({ id: 'x-malware-links', type: 'line', source: 'x-malware-links', paint: { 'line-color': '#e879f9', 'line-width': 0.6, 'line-opacity': REDUCED_MOTION ? 0.35 : 0.06 } }, pointsBelow);
  add({
    id: 'x-meteor-trail', type: 'line', source: 'x-meteors', layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-width': ['interpolate', ['linear'], ['zoom'], 1, 1.4, 8, 2.4],
      'line-gradient': ['interpolate', ['linear'], ['line-progress'], 0, 'rgba(232,121,249,0)', 0.55, 'rgba(232,121,249,0.5)', 1, 'rgba(255,240,255,1)'],
    },
  }, pointsBelow);
  add({
    id: 'x-meteor-head', type: 'circle', source: 'x-meteor-heads',
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, 2.2, 8, 3.6],
      'circle-color': '#ffffff',
      'circle-blur': 0.35,
      'circle-stroke-color': 'rgba(232,121,249,0.55)',
      'circle-stroke-width': 3,
    },
  }, pointsBelow);
  add({
    id: 'x-malware', type: 'circle', source: 'x-malware',
    paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, 2.5, 8, 6], 'circle-color': '#e879f9', 'circle-stroke-color': '#3b0764', 'circle-stroke-width': 0.8 },
  }, pointsBelow);
  add({
    id: 'x-c2', type: 'circle', source: 'x-c2',
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, 3.5, 8, 8],
      'circle-color': ['match', ['get', 'status'], 'online', '#f43f5e', '#64748b'],
      'circle-stroke-color': '#fecdd3',
      'circle-stroke-width': 1,
    },
  }, pointsBelow);
  add({
    id: 'x-gdelt', type: 'circle', source: 'x-gdelt',
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, ['interpolate', ['linear'], ['get', 'm'], 1, 2, 50, 5], 7, ['interpolate', ['linear'], ['get', 'm'], 1, 4, 50, 10]],
      'circle-color': GDELT_COLOR,
      'circle-opacity': 0.75,
      'circle-stroke-color': '#0b1220',
      'circle-stroke-width': 0.6,
    },
  }, pointsBelow);
  add({
    id: 'x-gdacs', type: 'circle', source: 'x-gdacs',
    paint: { 'circle-radius': ['match', ['get', 'level'], 'Red', 9, 'Orange', 7, 5], 'circle-color': GDACS_LEVEL, 'circle-opacity': 0.35, 'circle-stroke-color': GDACS_LEVEL, 'circle-stroke-width': 1.6 },
  }, pointsBelow);
  add({
    id: 'x-transit', type: 'circle', source: 'x-transit',
    paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 6, 2, 13, 5], 'circle-color': '#2dd4bf', 'circle-stroke-color': '#042f2e', 'circle-stroke-width': 0.8 },
  }, pointsBelow);
  add({
    id: 'x-flights', type: 'symbol', source: 'x-flights', filter: flightFilter(L),
    layout: {
      'icon-image': 'gm-plane',
      'icon-size': ['interpolate', ['linear'], ['zoom'], 1, 0.32, 5, 0.5, 9, 0.8],
      'icon-rotate': ['get', 'trk'],
      'icon-rotation-alignment': 'map',
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
    },
    paint: { 'icon-color': ['match', ['get', 'cls'], ...FLIGHT_KEYS.flatMap((k) => [k, FLIGHT_COLORS[k]]), '#94a3b8'], 'icon-opacity': 0.9 },
  }, pointsBelow);
  add({
    id: 'x-alerts-pulse', type: 'circle', source: 'x-alerts',
    paint: { 'circle-radius': 14, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': ['match', ['get', 'level'], 'red', '#ef4444', 'orange', '#f97316', '#facc15'], 'circle-stroke-width': 1.5, 'circle-stroke-opacity': 0.6 },
  }, pointsBelow);
  add({
    id: 'x-alerts', type: 'circle', source: 'x-alerts',
    paint: { 'circle-radius': 5, 'circle-color': ['match', ['get', 'level'], 'red', '#ef4444', 'orange', '#f97316', '#facc15'], 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5 },
  }, pointsBelow);
  // small and outline-free when zoomed out, so 65k dots read as a density map
  add({
    id: 'x-cctv', type: 'circle', source: 'x-cctv',
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, 1.4, 4, 2.2, 8, 3.5, 13, 6],
      'circle-color': ['match', ['get', 'kind'], 'video', CCTV_COLORS.video, 'snapshot', CCTV_COLORS.snapshot, CCTV_COLORS.embed],
      'circle-opacity': ['interpolate', ['linear'], ['zoom'], 1, 0.75, 8, 0.95],
      'circle-stroke-color': '#fdf2f8',
      'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 5, 0, 9, 1],
    },
  });
  add({
    id: 'x-news', type: 'circle', source: 'x-news', filter: ['==', ['get', 'embed'], true],
    paint: { 'circle-radius': 7, 'circle-color': '#0ea5e9', 'circle-stroke-color': '#e0f2fe', 'circle-stroke-width': 2 },
  });
  add({
    id: 'x-news-label', type: 'symbol', source: 'x-news', minzoom: 2, filter: ['==', ['get', 'embed'], true],
    layout: { 'text-field': ['get', 'name'], 'text-font': [font], 'text-size': 11, 'text-offset': [0, 1.3], 'text-anchor': 'top' },
    paint: { 'text-color': '#bae6fd', 'text-halo-color': '#020617', 'text-halo-width': 1.2 },
  });
};

/* ------------------------------------------------------------------ */
/* popups: plain data, rendered by GlobalMonitor's popupDom             */
/* ------------------------------------------------------------------ */

const mps2kt = (v) => (v == null ? '' : `${Math.round(v * 1.944)} kt`);
const m2ft = (v) => (v == null ? '' : `${fmt(Math.round(v * 3.281))} ft`);

export const extraPopup = (id, p) => {
  switch (id) {
    case 'x-flights':
      return {
        kicker: { flights: 'Commercial', private: 'Private / light', jets: 'Business jet class', military: 'Military' }[p.cls],
        color: FLIGHT_COLORS[p.cls],
        title: p.cs || p.hex.toUpperCase(),
        rows: [['ICAO hex', p.hex.toUpperCase()], ['Type', p.type], ['Altitude', m2ft(p.alt)], ['Ground speed', mps2kt(p.spd)], ['Heading', `${Math.round(p.trk)}°`]],
      };
    case 'x-fires':
      return {
        kicker: 'Active fire', color: '#fb923c', title: `${Number(p.frp).toFixed(1)} MW radiative power`,
        rows: [['Detected', ago(p.t)], ['Confidence', `${p.conf}%`], ['Pass', p.day ? 'Day' : 'Night']],
      };
    case 'x-nws-fill':
      return {
        kicker: `${p.severity} weather warning`, color: p.severity === 'Extreme' ? '#d946ef' : '#ef4444', title: p.event,
        rows: [['Area', (p.area || '').slice(0, 90)], ['Until', p.ends ? new Date(p.ends).toLocaleString() : '']],
      };
    case 'x-gdacs':
      return {
        kicker: `${p.level} alert · ${GDACS_LABEL[p.type] || 'Disaster'}`, color: p.level === 'Red' ? '#ef4444' : p.level === 'Orange' ? '#f97316' : '#22c55e', title: p.name,
        rows: [['Country', p.country], ['Severity', p.severity], ['Since', p.from ? new Date(`${p.from}Z`).toLocaleDateString() : '']],
      };
    case 'x-alerts':
      return {
        kicker: `Live alert · ${p.kind}`, color: p.level === 'red' ? '#ef4444' : p.level === 'orange' ? '#f97316' : '#facc15', title: p.title,
        rows: [['When', p.t ? ago(p.t) : '']],
      };
    case 'x-gdelt': {
      const root = GDELT_ROOT[p.root];
      return {
        kicker: root ? root.label : 'Conflict event', color: root ? root.color : '#a78bfa', title: p.place,
        rows: [['Actors', [p.a1, p.a2].filter(Boolean).join(' → ')], ['Mentions', p.m], ['Goldstein', p.g], ['Reported', p.t ? ago(p.t) : '']],
      };
    }
    case 'x-nuclear':
      return { kicker: 'Nuclear power plant', color: '#facc15', title: p.name, rows: [['Country', p.country], ['Capacity', p.mw ? `${fmt(p.mw)} MW` : ''], ['Commissioned', p.year]] };
    case 'x-chokepoints':
      return { kicker: 'Maritime chokepoint', color: '#38bdf8', title: p.name, rows: [['Why it matters', p.note]] };
    case 'x-outages':
      return {
        kicker: 'Internet outage', color: '#fb923c', title: p.name,
        rows: [['Signals', p.sources], ['Events (48 h)', p.events], ['Started', ago(p.start)]],
      };
    case 'x-attacks':
      return {
        kicker: 'Attack origin', color: '#e11d48', title: p.name || p.country,
        rows: [['Share of reported attacks', `${Number(p.share).toFixed(1)}%`]],
      };
    case 'x-malware':
      return { kicker: `C2 server · ${p.family}`, color: '#e879f9', title: p.ip, rows: [['Location', [p.city, p.country].filter(Boolean).join(', ')], ['Network', p.as]] };
    case 'x-c2':
      return {
        kicker: `Botnet C2 · ${p.malware}`, color: p.status === 'online' ? '#f43f5e' : '#64748b', title: `${p.ip}:${p.port}`,
        rows: [['Status', p.status], ['Network', p.as], ['Country', p.country], ['Last online', p.lastOnline]],
      };
    case 'x-transit':
      return { kicker: p.op || 'Transit', color: '#2dd4bf', title: p.route ? `Route ${p.route}` : `Vehicle ${p.label}`, rows: [['Vehicle', p.label], ['Status', p.status]] };
    case 'x-ships':
      return {
        kicker: 'Ship · AIS', color: p.moving ? '#22d3ee' : '#64748b', title: p.name || `MMSI ${p.mmsi}`,
        rows: [['MMSI', p.mmsi], ['Speed', p.sog != null ? `${Number(p.sog).toFixed(1)} kn` : ''], ['Heading', `${Math.round(p.brg)}°`], ['Destination', p.dest], ['Last report', p.t ? ago(p.t) : '']],
      };
    case 'x-ports':
      return { kicker: 'Port', color: '#93c5fd', title: p.name };
    case 'x-news':
      return {
        kicker: `Live news · ${p.city}`, color: '#0ea5e9', title: p.name,
        embed: newsEmbedUrl(p.channel),
      };
    default:
      return null;
  }
};
