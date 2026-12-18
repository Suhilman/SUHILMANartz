import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import styled, { css } from 'styled-components';
import { useSearchParams } from 'react-router-dom';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import {
  FaGlobeAsia, FaMap, FaPlay, FaPause, FaCloudSunRain, FaBolt, FaSatellite, FaSun, FaCrosshairs, FaInfoCircle,
  FaPlane, FaShip, FaBus, FaTv, FaExclamationTriangle, FaNetworkWired,
} from 'react-icons/fa';
import {
  ATTRIBUTION, BASEMAPS, CLOUD_LAYERS, EVENT_KINDS, FONT, REGIONS, SAT_GROUPS,
  fetchCables, fetchEvents, fetchQuakes, fetchRadarFrames, fetchTLE, fetchWind, nightGeoJSON,
} from './sources';
import { createWindParticles, WIND_COLORS } from './windParticles';
import {
  EXTRA_DEFAULTS, EXTRA_INTERACTIVE, EXTRA_VIS, FEEDS, FLIGHT_COLORS, extraPopup, flightFilter, installExtra,
} from './extraLayers';
import { LIVE_NEWS, PROXY } from './feeds';
import { CCTV_COLORS, cctvPopup, fullscreenButton } from './cctv';
import { createSatOrbits } from './satOrbits';
import { createMeteors } from './meteors';
// The worker has to reach the browser untouched. Imported as a plain asset, Create React App runs it
// through Babel, which adds imports of helper files by absolute paths on the build machine and
// breaks the worker in production. `!!` skips every configured loader; file-loader just copies it.
// eslint-disable-next-line import/no-webpack-loader-syntax
import maplibreWorkerUrl from '!!file-loader?name=static/media/[name].[contenthash:8].[ext]!maplibre-gl/dist/maplibre-gl-worker.mjs';

maplibregl.setWorkerUrl(maplibreWorkerUrl);

/* ================================================================== */
/* layer catalogue                                                     */
/* ================================================================== */

const SAT_KEYS = SAT_GROUPS.map((g) => `sat_${g.key}`);

const DEFAULTS = {
  night: true, clouds: false, rain: true, wind: false,
  quakes: true, events: true, cables: false, landings: true,
  sat_stations: true, sat_gnss: false, sat_weather: false, sat_resource: false, sat_science: false,
  sat_military: false, sat_geo: false, sat_starlink: false, orbit_scale: false,
  ...EXTRA_DEFAULTS,
};

/* OSIRIS layer names, so a ?layers= link copied from there opens the same view here */
const ALIASES = {
  day_night: ['night'], live_clouds: ['clouds'], earthquakes: ['quakes'], weather: ['events', 'nws'],
  wind_particles: ['wind'], wind_controls: ['wind'], rain_controls: ['rain'],
  satellites: SAT_GROUPS.map((g) => `sat_${g.key}`), sat_comms: ['sat_geo', 'sat_starlink'], sat_navigation: ['sat_gnss'],
  sat_earth: ['sat_resource', 'sat_weather'], sat_science: ['sat_stations', 'sat_science'],
  maritime: ['chokepoints', 'ships', 'ports'], live_news: ['news'], infrastructure: ['nuclear'], global_incidents: ['gdacs'],
  alert_pins: ['alerts'], gdelt_events: ['gdelt'], cyber_attacks: ['c2'], cf_outages: ['outages'], cf_attacks: ['attacks'],
  terrain_3d: ['buildings'], terrain_elevation: ['terrain'],
};
const ALL_KEYS = Object.keys(DEFAULTS);

const STATIC_LAYERS = {
  night: ['night-twilight', 'night-core', 'sun'],
  clouds: CLOUD_LAYERS.map((c) => c.id),
  quakes: ['quakes-glow', 'quakes', 'quakes-pulse'],
  events: ['events-track', 'events-halo', 'events'],
  cables: ['cables'],
};
const SAT_LAYERS = ['sat-track', 'sats', 'sats-label', 'sat-selected'];
// flat satellite layers show on the 2D map and at high zoom; on the globe they float (satOrbits.js)
const showFlatSats = (map, satsOn, floating) => {
  SAT_LAYERS.forEach((id) => map.getLayer(id) && map.setLayoutProperty(id, 'visibility', satsOn && !floating ? 'visible' : 'none'));
};
const INTERACTIVE = [
  'x-news', 'x-alerts', 'sats', 'x-flights', 'quakes', 'events',
  ...EXTRA_INTERACTIVE.filter((id) => !['x-news', 'x-alerts', 'x-flights'].includes(id)),
  'cable-landings', 'cables',
];
const EMPTY = { type: 'FeatureCollection', features: [] };
const NEWS_COUNT = LIVE_NEWS.features.filter((f) => f.properties.embed).length;
// "zoom" must stay the top-level input, so a scale is folded into each stop
const quakeRadius = (scale = 1) => [
  'interpolate', ['linear'], ['zoom'],
  1, ['*', scale, ['interpolate', ['exponential', 1.7], ['get', 'mag'], 2.5, 1.8, 5, 5, 7, 14]],
  6, ['*', scale, ['interpolate', ['exponential', 1.7], ['get', 'mag'], 2.5, 4, 5, 11, 7, 30]],
];
const SAT_COLOR = ['match', ['get', 'g'], ...SAT_GROUPS.flatMap((g) => [g.key, g.color]), '#94a3b8'];

const readStored = (key, fallback) => {
  try {
    const v = JSON.parse(localStorage.getItem(key));
    return v == null ? fallback : v;
  } catch {
    return fallback;
  }
};

const initialLayers = (params) => {
  const fromUrl = params.get('layers');
  if (fromUrl != null) {
    const on = new Set(fromUrl.split(',').map((s) => s.trim()).flatMap((k) => ALIASES[k] || [k]));
    return Object.fromEntries(ALL_KEYS.map((k) => [k, on.has(k)]));
  }
  return { ...DEFAULTS, ...readStored('gm-layers', {}) };
};

/* ================================================================== */
/* formatting + popup DOM (API text only ever goes in via textContent) */
/* ================================================================== */

const ago = (ms) => {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 90) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400 * 2) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
};
const hhmm = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const fmt = (n) => n.toLocaleString('en-US');

const node = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

const popupDom = ({ kicker, color, title, rows = [], embed }) => {
  const root = node('div', 'gm-pop');
  const k = node('div', 'gm-pop-k', kicker);
  if (color) k.style.setProperty('--dot', color);
  root.append(k, node('div', 'gm-pop-t', title));
  rows.forEach(([label, value]) => {
    if (value == null || value === '') return;
    const r = node('div', 'gm-pop-r');
    r.append(node('span', null, label), node('b', null, String(value)));
    root.append(r);
  });
  if (embed && embed.startsWith('https://www.youtube-nocookie.com/embed/')) {
    const frame = node('iframe', 'gm-pop-v');
    frame.src = embed;
    frame.title = title;
    frame.allow = 'autoplay; encrypted-media; picture-in-picture';
    frame.allowFullscreen = true;
    frame.referrerPolicy = 'strict-origin-when-cross-origin';
    const stage = node('div', 'gm-pop-stage');
    stage.append(frame, fullscreenButton(stage));
    root.append(stage);
  }
  return root;
};

/* one effect per extra feed, so toggling a layer only (re)starts its own feed */
const FEED_OF = Object.fromEntries(FEEDS.flatMap((f) => f.rows.map((k) => [k, f.key])));

const FeedRunner = ({ feed, on, ready, retry, push, onRows, onState }) => {
  useEffect(() => {
    if (!ready || !on) return undefined;
    let alive = true;
    let first = true;
    const run = async () => {
      if (first) onState(feed, 'loading');
      try {
        const res = await feed.load(push);
        if (!alive) return;
        first = false;
        onRows(res);
        onState(feed, 'ok');
      } catch (err) {
        if (alive) onState(feed, err && err.needsProxy ? 'proxy' : 'error', err && err.message ? err.message : 'Unavailable');
      }
    };
    run();
    const id = feed.every ? setInterval(run, feed.every) : null;
    return () => { alive = false; if (id) clearInterval(id); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, on, retry]);
  return null;
};

/* ================================================================== */
/* component                                                           */
/* ================================================================== */

const GlobalMonitor = () => {
  const [params, setParams] = useSearchParams();
  const [layers, setLayers] = useState(() => initialLayers(params));
  const [projection, setProjection] = useState(() => readStored('gm-projection', 'globe'));
  const [basemap, setBasemap] = useState(() => readStored('gm-basemap', 'dark'));
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState({});
  const [stats, setStats] = useState({ quakes: 0, big: 0, events: 0, sats: 0, cables: 0, satBy: {}, flights: 0, fires: 0 });
  const [extraRows, setExtraRows] = useState({});
  const [radar, setRadar] = useState({ frames: [], index: 0, playing: false });
  const [windTime, setWindTime] = useState('');
  const [clock, setClock] = useState(() => new Date());
  const [openCat, setOpenCat] = useState(null);
  const [flyTop, setFlyTop] = useState(12);
  const flyRef = useRef(null);
  const rootRef = useRef(null);

  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const windRef = useRef(null);
  const workerRef = useRef(null);
  const popupRef = useRef(null);
  const selectedSatRef = useRef(null);
  const satGLRef = useRef(null);
  const meteorsRef = useRef(null);
  const floatRef = useRef(false);
  const loadedTle = useRef(new Set());
  const anchorRef = useRef(undefined);
  // latest data, so a basemap switch can rebuild every layer
  const data = useRef({ night: nightGeoJSON(), quakes: EMPTY, events: EMPTY, tracks: EMPTY, cables: EMPTY, landings: EMPTY, sats: EMPTY, satTrack: EMPTY });
  const layersRef = useRef(layers);
  const radarRef = useRef(radar);
  const projectionRef = useRef(projection);
  layersRef.current = layers;
  radarRef.current = radar;
  projectionRef.current = projection;

  const setLayerStatus = useCallback((key, state, text = '') => {
    setStatus((s) => ({ ...s, [key]: { state, text } }));
  }, []);

  const push = useCallback((source, value) => {
    data.current[source] = value;
    const src = mapRef.current && mapRef.current.getSource(source);
    if (src) src.setData(value);
    if (source === 'x-malware-links' && meteorsRef.current) meteorsRef.current.setLinks(value);
  }, []);

  /* ---------------- layer install (runs on every style load) ---------------- */

  const applyRainFrame = useCallback((map, frames, index) => {
    const on = layersRef.current.rain;
    frames.forEach((_, i) => {
      const id = `rain-${i}`;
      if (!map.getLayer(id)) return;
      const current = i === index;
      const preload = i === (index + 1) % frames.length;
      map.setLayoutProperty(id, 'visibility', on && (current || preload) ? 'visible' : 'none');
      map.setPaintProperty(id, 'raster-opacity', current ? 0.78 : 0);
    });
  }, []);

  const syncRain = useCallback((map) => {
    const style = map.getStyle();
    if (!style) return;
    style.layers.filter((l) => l.id.startsWith('rain-')).forEach((l) => map.removeLayer(l.id));
    Object.keys(style.sources).filter((s) => s.startsWith('rain-')).forEach((s) => map.removeSource(s));
    const { frames, index } = radarRef.current;
    frames.forEach((f, i) => {
      map.addSource(`rain-${i}`, { type: 'raster', tiles: [f.tiles], tileSize: 256, maxzoom: 7 });
      map.addLayer(
        {
          id: `rain-${i}`, type: 'raster', source: `rain-${i}`,
          layout: { visibility: 'none' },
          paint: { 'raster-opacity': 0, 'raster-fade-duration': 0 },
        },
        anchorRef.current
      );
    });
    applyRainFrame(map, frames, index);
  }, [applyRainFrame]);

  const installLayers = useCallback((map) => {
    const L = layersRef.current;
    const satsOn = SAT_KEYS.some((k) => L[k]);
    const vis = (on) => (on ? 'visible' : 'none');
    const flatSats = satsOn && !floatRef.current;
    const d = data.current;
    const firstSymbol = (map.getStyle().layers || []).find((l) => l.type === 'symbol');

    try {
      map.setProjection({ type: projectionRef.current });
    } catch { /* older engines: stay mercator */ }
    try {
      map.setSky({
        'sky-color': '#03060f',
        'horizon-color': '#0d2a4a',
        'sky-horizon-blend': 0.7,
        'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 5, 0.8, 8, 0],
      });
    } catch { /* sky not supported */ }

    // rasters and shading sit under the basemap labels
    map.addLayer({ id: 'gm-anchor', type: 'background', paint: { 'background-opacity': 0 } }, firstSymbol && firstSymbol.id);
    anchorRef.current = 'gm-anchor';

    map.addSource('night', { type: 'geojson', data: d.night });
    map.addLayer({
      id: 'night-twilight', type: 'fill', source: 'night', filter: ['==', ['get', 'band'], 'twilight'],
      layout: { visibility: vis(L.night) }, paint: { 'fill-color': '#01030b', 'fill-opacity': 0.3, 'fill-antialias': false },
    }, 'gm-anchor');
    map.addLayer({
      id: 'night-core', type: 'fill', source: 'night', filter: ['==', ['get', 'band'], 'night'],
      layout: { visibility: vis(L.night) }, paint: { 'fill-color': '#01030b', 'fill-opacity': 0.32, 'fill-antialias': false },
    }, 'gm-anchor');

    CLOUD_LAYERS.forEach((c) => {
      map.addSource(c.id, { type: 'raster', tiles: [c.tiles], tileSize: 256, maxzoom: 6 });
      map.addLayer({
        id: c.id, type: 'raster', source: c.id, layout: { visibility: vis(L.clouds) },
        paint: { 'raster-opacity': 0.5, 'raster-saturation': -0.35, 'raster-contrast': 0.2, 'raster-fade-duration': 250 },
      }, 'gm-anchor');
    });

    syncRain(map);

    // vector overlays above the labels
    map.addSource('cables', { type: 'geojson', data: d.cables });
    map.addLayer({
      id: 'cables', type: 'line', source: 'cables', layout: { visibility: vis(L.cables), 'line-join': 'round' },
      paint: {
        'line-color': ['get', 'color'],
        'line-width': ['interpolate', ['linear'], ['zoom'], 1, 0.7, 6, 1.8],
        'line-opacity': 0.8,
      },
    });
    map.addSource('cable-landings', { type: 'geojson', data: d.landings });
    map.addLayer({
      id: 'cable-landings', type: 'circle', source: 'cable-landings', minzoom: 2.5, layout: { visibility: vis(L.cables && L.landings) },
      paint: { 'circle-radius': 2.2, 'circle-color': '#e2e8f0', 'circle-opacity': 0.75, 'circle-stroke-width': 0.8, 'circle-stroke-color': '#0b1020' },
    });

    map.addSource('events', { type: 'geojson', data: d.events });
    map.addSource('event-tracks', { type: 'geojson', data: d.tracks });
    map.addLayer({
      id: 'events-track', type: 'line', source: 'event-tracks', layout: { visibility: vis(L.events), 'line-join': 'round' },
      paint: { 'line-color': ['get', 'color'], 'line-width': 1.3, 'line-opacity': 0.7, 'line-dasharray': [2, 1.5] },
    });
    map.addLayer({
      id: 'events-halo', type: 'circle', source: 'events', layout: { visibility: vis(L.events) },
      paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, 7, 6, 14], 'circle-color': ['get', 'color'], 'circle-opacity': 0.2, 'circle-blur': 0.6 },
    });
    map.addLayer({
      id: 'events', type: 'circle', source: 'events', layout: { visibility: vis(L.events) },
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, 3.2, 6, 6],
        'circle-color': ['get', 'color'],
        'circle-stroke-width': 1.4,
        'circle-stroke-color': '#050811',
      },
    });

    const quakeColor = ['step', ['get', 'ageH'], '#ff3b3b', 1, '#ff7a1a', 24, '#ffc53d'];
    map.addSource('quakes', { type: 'geojson', data: d.quakes });
    map.addLayer({
      id: 'quakes-glow', type: 'circle', source: 'quakes', layout: { visibility: vis(L.quakes) },
      paint: { 'circle-radius': quakeRadius(2.2), 'circle-color': quakeColor, 'circle-opacity': 0.14, 'circle-blur': 0.8 },
    });
    map.addLayer({
      id: 'quakes', type: 'circle', source: 'quakes', layout: { visibility: vis(L.quakes) },
      paint: {
        'circle-radius': quakeRadius(),
        'circle-color': quakeColor,
        'circle-opacity': ['interpolate', ['linear'], ['get', 'ageH'], 0, 0.95, 168, 0.5],
        'circle-stroke-width': 0.8,
        'circle-stroke-color': '#050811',
      },
    });
    map.addLayer({
      id: 'quakes-pulse', type: 'circle', source: 'quakes', filter: ['<', ['get', 'ageH'], 6],
      layout: { visibility: vis(L.quakes) },
      paint: { 'circle-radius': quakeRadius(), 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#ff3b3b', 'circle-stroke-width': 1.5, 'circle-stroke-opacity': 0.8 },
    });

    map.addSource('sat-track', { type: 'geojson', data: d.satTrack });
    map.addLayer({
      id: 'sat-track', type: 'line', source: 'sat-track', layout: { visibility: vis(flatSats), 'line-join': 'round' },
      paint: { 'line-color': '#ffd166', 'line-width': 1.4, 'line-opacity': 0.85, 'line-dasharray': [3, 2] },
    });
    map.addSource('sats', { type: 'geojson', data: d.sats });
    map.addLayer({
      id: 'sats', type: 'circle', source: 'sats', layout: { visibility: vis(flatSats) },
      paint: {
        'circle-radius': [
          'interpolate', ['linear'], ['zoom'],
          1, ['match', ['get', 'g'], 'stations', 3.6, 'starlink', 0.9, 1.8],
          6, ['match', ['get', 'g'], 'stations', 6, 'starlink', 2, 3.4],
        ],
        'circle-color': SAT_COLOR,
        'circle-opacity': ['match', ['get', 'g'], 'starlink', 0.7, 0.95],
        'circle-stroke-width': ['match', ['get', 'g'], 'stations', 1.5, 0],
        'circle-stroke-color': '#fff7d6',
      },
    });
    map.addLayer({
      id: 'sats-label', type: 'symbol', source: 'sats', filter: ['==', ['get', 'g'], 'stations'],
      layout: {
        visibility: vis(flatSats), 'text-field': ['get', 'n'], 'text-font': FONT, 'text-size': 10.5,
        'text-offset': [0, 1.1], 'text-anchor': 'top', 'text-optional': true,
      },
      paint: { 'text-color': '#ffd166', 'text-halo-color': '#03060f', 'text-halo-width': 1.4 },
    });
    map.addLayer({
      id: 'sat-selected', type: 'circle', source: 'sats',
      filter: ['==', ['get', 'id'], selectedSatRef.current ? selectedSatRef.current.id : -1],
      layout: { visibility: vis(flatSats) },
      paint: { 'circle-radius': 9, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#ffd166', 'circle-stroke-width': 2 },
    });

    map.addSource('sun', { type: 'geojson', data: { type: 'Feature', geometry: { type: 'Point', coordinates: [d.night.sun.lon, d.night.sun.lat] }, properties: {} } });
    map.addLayer({
      id: 'sun', type: 'circle', source: 'sun', layout: { visibility: vis(L.night) },
      paint: { 'circle-radius': 9, 'circle-color': '#ffd166', 'circle-blur': 0.9, 'circle-opacity': 0.9 },
    });

    installExtra(map, L, d, { below: anchorRef.current, pointsBelow: 'quakes-glow', font: FONT[0] });
    if (L.terrain) {
      try { map.setTerrain({ source: 'x-dem', exaggeration: 1.4 }); } catch { /* terrain unsupported here */ }
    }
    // satellites at altitude, above everything else
    if (satGLRef.current && !map.getLayer('sat-orbits')) {
      try {
        map.addLayer(satGLRef.current.layer());
        satGLRef.current.setEnabled(satsOn);
        satGLRef.current.setTrueScale(!!L.orbit_scale);
      } catch { /* no custom layers here: the flat layers stay */ }
    }
  }, [syncRain]);

  /* ---------------- map lifecycle ---------------- */

  useEffect(() => {
    const narrow = window.innerWidth < 700;
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: (BASEMAPS[basemap] || BASEMAPS.dark).style,
      center: [112, 2],
      zoom: narrow ? 0.9 : 2.1,
      attributionControl: false,
      maxPitch: 60,
      dragRotate: true,
    });
    mapRef.current = map;
    floatRef.current = projectionRef.current === 'globe';
    meteorsRef.current = createMeteors(map);
    satGLRef.current = createSatOrbits(map, {
      onMode: (floating) => {
        floatRef.current = floating;
        if (mapRef.current === map) showFlatSats(map, SAT_KEYS.some((k) => layersRef.current[k]), floating);
      },
    });
    if (process.env.NODE_ENV === 'development') window.__gmMap = map; // handy in devtools; stripped from builds
    map.addControl(new maplibregl.AttributionControl({ compact: true, customAttribution: ATTRIBUTION }), 'bottom-right');
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right');
    // the whole monitor (rail, HUD, popups), not just the canvas, goes fullscreen
    map.addControl(new maplibregl.FullscreenControl({ container: rootRef.current }), 'bottom-right');

    map.on('style.load', () => {
      installLayers(map);
      setReady(true);
    });
    // start with the attribution folded into its (i) button
    map.once('load', () => {
      const attrib = map.getContainer().querySelector('.maplibregl-ctrl-attrib');
      if (attrib) attrib.classList.remove('maplibregl-compact-show');
    });

    // wind canvas lives inside the canvas container, under popups and controls
    const canvas = document.createElement('canvas');
    canvas.className = 'gm-wind';
    canvas.style.display = 'none';
    map.getCanvasContainer().appendChild(canvas);
    windRef.current = createWindParticles(map, canvas);

    const pickBox = (pt, r = 6) => [[pt.x - r, pt.y - r], [pt.x + r, pt.y + r]];
    const interactiveLayers = () => INTERACTIVE.filter((id) => map.getLayer(id) && map.getLayoutProperty(id, 'visibility') !== 'none');

    map.on('mousedown', () => setOpenCat(null));
    map.on('touchstart', () => setOpenCat(null));

    let hoverRaf = 0;
    map.on('mousemove', (e) => {
      cancelAnimationFrame(hoverRaf);
      hoverRaf = requestAnimationFrame(() => {
        const hit = map.queryRenderedFeatures(pickBox(e.point, 5), { layers: interactiveLayers() }).length > 0
          || !!(satGLRef.current && satGLRef.current.pick(e.point, 6));
        map.getCanvas().style.cursor = hit ? 'pointer' : '';
      });
    });

    map.on('click', (e) => {
      const feats = map.queryRenderedFeatures(pickBox(e.point), { layers: interactiveLayers() });
      // floating satellites are drawn by our own layer, so they are picked by hand
      const floatingSat = satGLRef.current && satGLRef.current.pick(e.point, 7);
      if (floatingSat) {
        feats.push({ layer: { id: 'sats' }, properties: floatingSat, geometry: { type: 'Point', coordinates: [floatingSat.lon, floatingSat.lat] } });
      }
      // layer order first; among satellites the rarer groups win over the Starlink swarm
      const satRank = (f) => (f.layer.id === 'sats' ? SAT_KEYS.indexOf(`sat_${f.properties.g}`) : 0);
      const rank = (f) => INTERACTIVE.indexOf(f.layer.id) * 100 + satRank(f);
      const f = feats.sort((a, b) => rank(a) - rank(b))[0];
      if (popupRef.current) popupRef.current.remove();
      if (!f) {
        selectedSatRef.current = null;
        push('satTrack', EMPTY);
        if (satGLRef.current) satGLRef.current.select(null);
        if (map.getLayer('sat-selected')) map.setFilter('sat-selected', ['==', ['get', 'id'], -1]);
        return;
      }
      const p = f.properties;
      let content;
      let cctv = null;
      const extra = f.layer.id.startsWith('x-') ? extraPopup(f.layer.id, p) : null;
      if (f.layer.id === 'x-cctv') {
        cctv = cctvPopup(p.id);
        if (!cctv) return;
        content = cctv.node;
      } else if (extra) {
        content = popupDom(extra);
      } else if (f.layer.id === 'sats') {
        const group = SAT_GROUPS.find((g) => g.key === p.g);
        selectedSatRef.current = { key: p.g, id: p.id };
        map.setFilter('sat-selected', ['==', ['get', 'id'], p.id]);
        if (satGLRef.current) {
          satGLRef.current.select({ g: p.g, id: p.id });
          satGLRef.current.setTrack([]);
        }
        if (workerRef.current) workerRef.current.postMessage({ type: 'track', key: p.g, id: p.id });
        content = popupDom({
          kicker: group ? group.label : 'Satellite',
          color: group ? group.color : '#94a3b8',
          title: p.n,
          rows: [['NORAD ID', p.id], ['Altitude', `${fmt(p.alt)} km`], ['Speed', `${p.vel} km/s`]],
        });
      } else if (f.layer.id === 'quakes') {
        content = popupDom({
          kicker: `M ${Number(p.mag).toFixed(1)} earthquake`,
          color: p.ageH < 1 ? '#ff3b3b' : p.ageH < 24 ? '#ff7a1a' : '#ffc53d',
          title: p.place,
          rows: [['When', `${ago(p.time)} · ${hhmm(p.time)}`], ['Depth', p.depth != null ? `${Math.round(p.depth)} km` : ''], ['Tsunami flag', p.tsunami ? 'Yes' : '']],
        });
      } else if (f.layer.id === 'events') {
        const kind = EVENT_KINDS[p.kind] || EVENT_KINDS.manmade;
        content = popupDom({
          kicker: kind.label,
          color: kind.color,
          title: p.title,
          rows: [['Last update', ago(p.date)], ['Tracked since', p.steps > 1 ? ago(p.since) : ''], ['Intensity', p.magnitude]],
        });
      } else if (f.layer.id === 'cable-landings') {
        content = popupDom({ kicker: 'Cable landing point', color: '#e2e8f0', title: p.name });
      } else {
        content = popupDom({ kicker: 'Submarine cable', color: p.color, title: p.name });
      }
      const isSat = f.layer.id === 'sats';
      popupRef.current = new maplibregl.Popup({ closeButton: true, maxWidth: cctv ? '380px' : extra && extra.embed ? '360px' : '280px', offset: 10, className: 'gm-popup' })
        .setLngLat(isSat || cctv ? f.geometry.coordinates : e.lngLat)
        .setDOMContent(content)
        .addTo(map);
      if (cctv) popupRef.current.on('close', cctv.destroy);
      if (satGLRef.current) satGLRef.current.follow(isSat ? popupRef.current : null, isSat ? { g: p.g, id: p.id } : null);
    });

    return () => {
      cancelAnimationFrame(hoverRaf);
      if (windRef.current) windRef.current.destroy();
      windRef.current = null;
      if (popupRef.current) popupRef.current.remove();
      if (satGLRef.current) satGLRef.current.destroy();
      satGLRef.current = null;
      if (meteorsRef.current) meteorsRef.current.destroy();
      meteorsRef.current = null;
      map.remove();
      mapRef.current = null;
    };
    // the map is created once; later changes go through the effects below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------------- persisted view settings ---------------- */

  useEffect(() => {
    try { localStorage.setItem('gm-layers', JSON.stringify(layers)); } catch { /* ignore */ }
    const on = ALL_KEYS.filter((k) => layers[k]).join(',');
    if (params.get('layers') !== on) {
      const next = new URLSearchParams(params);
      next.set('layers', on);
      setParams(next, { replace: true });
    }
    // params/setParams change identity on every navigation; layers drive this
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layers]);

  useEffect(() => {
    try { localStorage.setItem('gm-projection', JSON.stringify(projection)); } catch { /* ignore */ }
    const map = mapRef.current;
    if (map && ready) {
      try { map.setProjection({ type: projection }); } catch { /* ignore */ }
    }
  }, [projection, ready]);

  const appliedBasemap = useRef(basemap);
  useEffect(() => {
    try { localStorage.setItem('gm-basemap', JSON.stringify(basemap)); } catch { /* ignore */ }
    const map = mapRef.current;
    if (!map || appliedBasemap.current === basemap) return;
    appliedBasemap.current = basemap;
    map.setStyle((BASEMAPS[basemap] || BASEMAPS.dark).style, { diff: false });
  }, [basemap]);

  /* ---------------- visibility ---------------- */

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    Object.entries(STATIC_LAYERS).forEach(([key, ids]) => {
      ids.forEach((id) => map.getLayer(id) && map.setLayoutProperty(id, 'visibility', layers[key] ? 'visible' : 'none'));
    });
    if (map.getLayer('cable-landings')) map.setLayoutProperty('cable-landings', 'visibility', layers.cables && layers.landings ? 'visible' : 'none');
    const satsOn = SAT_KEYS.some((k) => layers[k]);
    showFlatSats(map, satsOn, floatRef.current);
    if (meteorsRef.current) meteorsRef.current.setOn(!!layers.malware);
    if (satGLRef.current) {
      satGLRef.current.setEnabled(satsOn);
      satGLRef.current.setTrueScale(!!layers.orbit_scale);
    }
    Object.entries(EXTRA_VIS).forEach(([id, isOn]) => map.getLayer(id) && map.setLayoutProperty(id, 'visibility', isOn(layers) ? 'visible' : 'none'));
    if (map.getLayer('x-flights')) map.setFilter('x-flights', flightFilter(layers));
    try {
      const want = !!layers.terrain;
      if (want !== !!map.getTerrain()) map.setTerrain(want ? { source: 'x-dem', exaggeration: 1.4 } : null);
    } catch { /* terrain unsupported here */ }
    applyRainFrame(map, radarRef.current.frames, radarRef.current.index);
  }, [layers, ready, applyRainFrame]);

  /* ---------------- clock + day/night ---------------- */

  useEffect(() => {
    const id = setInterval(() => setClock(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!ready) return undefined;
    const update = () => {
      const night = nightGeoJSON();
      push('night', night);
      const sun = mapRef.current && mapRef.current.getSource('sun');
      if (sun) sun.setData({ type: 'Feature', geometry: { type: 'Point', coordinates: [night.sun.lon, night.sun.lat] }, properties: {} });
    };
    update();
    const id = setInterval(update, 60000);
    return () => clearInterval(id);
  }, [ready, push]);

  /* ---------------- data feeds ---------------- */

  const [retry, setRetry] = useState({});
  const bump = (key) => setRetry((r) => ({ ...r, [key]: (r[key] || 0) + 1 }));

  const onFeedState = useCallback((feed, state, text = '') => {
    setStatus((s) => ({ ...s, ...Object.fromEntries(feed.rows.map((k) => [k, { state, text }])) }));
  }, []);
  const onFeedRows = useCallback((res) => {
    if (res.rows) setExtraRows((r) => ({ ...r, ...res.rows }));
    if (res.stats) setStats((s) => ({ ...s, ...res.stats }));
  }, []);

  // poll a feed while its layer is on
  const usePoll = (key, on, everyMs, load) => {
    useEffect(() => {
      if (!ready || !on) return undefined;
      let alive = true;
      const run = async () => {
        setLayerStatus(key, 'loading');
        try {
          const text = await load();
          if (alive) setLayerStatus(key, 'ok', text);
        } catch (err) {
          if (alive) setLayerStatus(key, 'error', err && err.message ? err.message : 'Unavailable');
        }
      };
      run();
      const id = everyMs ? setInterval(run, everyMs) : null;
      return () => { alive = false; if (id) clearInterval(id); };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [ready, on, retry[key]]);
  };

  usePoll('quakes', layers.quakes, 5 * 60000, async () => {
    const fc = await fetchQuakes();
    push('quakes', fc);
    const big = fc.features.filter((f) => f.properties.mag >= 5).length;
    setStats((s) => ({ ...s, quakes: fc.features.length, big }));
    return `${fmt(fc.features.length)} in 7 days · ${big} at M5+`;
  });

  usePoll('events', layers.events, 30 * 60000, async () => {
    const { points, tracks } = await fetchEvents();
    push('events', points);
    push('tracks', tracks);
    setStats((s) => ({ ...s, events: points.features.length }));
    const storms = points.features.filter((f) => f.properties.kind === 'severeStorms').length;
    return `${points.features.length} open · ${storms} storms`;
  });

  usePoll('cables', layers.cables || layers.sdk_sea, 0, async () => {
    const { lines, landings } = await fetchCables();
    push('cables', lines);
    push('landings', landings);
    setStats((s) => ({ ...s, cables: lines.features.length }));
    return `${fmt(lines.features.length)} cables · ${fmt(landings.features.length)} landings`;
  });

  usePoll('rain', layers.rain, 5 * 60000, async () => {
    const frames = await fetchRadarFrames();
    if (!frames.length) throw new Error('No radar frames');
    const prev = radarRef.current;
    const next = { ...prev, frames, index: prev.playing ? Math.min(prev.index, frames.length - 1) : frames.length - 1 };
    radarRef.current = next;
    setRadar(next);
    if (mapRef.current) syncRain(mapRef.current);
    return `${frames.length} frames · last ${hhmm(frames[frames.length - 1].time)}`;
  });

  usePoll('wind', layers.wind, 60 * 60000, async () => {
    const field = await fetchWind();
    if (windRef.current) windRef.current.setField(field);
    const t = field.time ? `${field.time.replace('T', ' ')} UTC` : '';
    setWindTime(t);
    return `GFS 10 m wind · ${t}`;
  });

  useEffect(() => {
    if (!windRef.current) return;
    if (layers.wind && ready) windRef.current.start();
    else windRef.current.stop();
  }, [layers.wind, ready]);

  // radar playback
  useEffect(() => {
    const map = mapRef.current;
    if (map && ready) applyRainFrame(map, radar.frames, radar.index);
  }, [radar.index, radar.frames, ready, applyRainFrame]);

  useEffect(() => {
    if (!radar.playing || radar.frames.length < 2) return undefined;
    const id = setInterval(() => {
      setRadar((r) => ({ ...r, index: (r.index + 1) % r.frames.length }));
    }, 650);
    return () => clearInterval(id);
  }, [radar.playing, radar.frames.length]);

  // quake pulse
  useEffect(() => {
    if (!ready || !(layers.quakes || layers.alerts)) return undefined;
    let raf = 0;
    let last = 0;
    const loop = (t) => {
      raf = requestAnimationFrame(loop);
      if (t - last < 40 || document.hidden) return;
      last = t;
      const map = mapRef.current;
      if (!map || !map.getLayer('quakes-pulse')) return;
      const phase = (t % 2200) / 2200;
      if (layersRef.current.quakes) {
        map.setPaintProperty('quakes-pulse', 'circle-stroke-opacity', 0.85 * (1 - phase));
        map.setPaintProperty('quakes-pulse', 'circle-radius', quakeRadius(1 + phase * 2.4));
      }
      if (layersRef.current.alerts && map.getLayer('x-alerts-pulse')) {
        map.setPaintProperty('x-alerts-pulse', 'circle-stroke-opacity', 0.9 * (1 - phase));
        map.setPaintProperty('x-alerts-pulse', 'circle-radius', 6 + phase * 22);
      }
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [ready, layers.quakes, layers.alerts]);

  /* ---------------- satellites ---------------- */

  const satKeysOn = SAT_GROUPS.filter((g) => layers[`sat_${g.key}`]).map((g) => g.key);
  const satSig = satKeysOn.join(',');

  useEffect(() => {
    if (!satKeysOn.length && !workerRef.current) return;
    let worker = workerRef.current;
    if (!worker) {
      worker = new Worker(new URL('./satWorker.js', import.meta.url));
      worker.onmessage = (e) => {
        const m = e.data || {};
        if (m.type === 'positions') {
          push('sats', { type: 'FeatureCollection', features: m.features });
          if (satGLRef.current) satGLRef.current.setData(m.features);
          const satBy = {};
          m.features.forEach((f) => { satBy[f.properties.g] = (satBy[f.properties.g] || 0) + 1; });
          setStats((s) => (s.sats === m.features.length && JSON.stringify(s.satBy) === JSON.stringify(satBy) ? s : { ...s, sats: m.features.length, satBy }));
        } else if (m.type === 'loaded') {
          setLayerStatus(`sat_${m.key}`, 'ok', `${fmt(m.count)} tracked`);
        } else if (m.type === 'track') {
          const sel = selectedSatRef.current;
          if (sel && sel.id === m.id) {
            push('satTrack', { type: 'Feature', geometry: { type: 'LineString', coordinates: m.coords }, properties: {} });
            if (satGLRef.current) satGLRef.current.setTrack(m.coords, m.split);
          }
        }
      };
      workerRef.current = worker;
      loadedTle.current = new Set(); // a fresh worker holds no elements yet
    }
    worker.postMessage({ type: 'enable', keys: satKeysOn });
    satKeysOn.forEach((key) => {
      if (loadedTle.current.has(key)) return;
      loadedTle.current.add(key);
      setLayerStatus(`sat_${key}`, 'loading');
      fetchTLE(key)
        .then((tle) => worker.postMessage({ type: 'load', key, tle }))
        .catch((err) => {
          loadedTle.current.delete(key);
          setLayerStatus(`sat_${key}`, 'error', err && err.message ? err.message : 'Unavailable');
        });
    });
    // satSig captures the enabled set
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [satSig, retry.sats]);

  useEffect(() => () => {
    if (workerRef.current) workerRef.current.terminate();
    workerRef.current = null;
  }, []);

  /* ---------------- UI ---------------- */

  const toggle = (key) => setLayers((l) => ({ ...l, [key]: !l[key] }));
  const flyTo = (r) => {
    const map = mapRef.current;
    if (map) map.flyTo({ center: r.center, zoom: r.zoom - (window.innerWidth < 700 ? 0.8 : 0), speed: 1.2, essential: true });
    setOpenCat(null);
  };

  const CATEGORIES = [
    {
      key: 'weather', label: 'Weather', icon: <FaCloudSunRain />,
      source: 'RainViewer · NASA GIBS (GOES, Himawari) · GFS via Open-Meteo · NWS',
      items: [
        { key: 'clouds', label: 'Live clouds', color: '#cbd5e1' },
        { key: 'wind', label: 'Wind', color: '#34d399' },
        { key: 'rain', label: 'Rain radar', color: '#5cc8d6', sub: { label: 'Time loop', on: radar.playing, toggle: () => setRadar((r) => ({ ...r, playing: !r.playing })) } },
        { key: 'nws', label: 'US severe alerts', color: '#ef4444' },
      ],
    },
    {
      key: 'aviation', label: 'Aviation', icon: <FaPlane />,
      source: 'OpenSky Network · adsb.fi military feed · classed by ADS-B emitter category',
      items: [
        { key: 'flights', label: 'Commercial', color: FLIGHT_COLORS.flights, proxy: true },
        { key: 'private', label: 'Private / light', color: FLIGHT_COLORS.private, proxy: true },
        { key: 'jets', label: 'Business jets', color: FLIGHT_COLORS.jets, proxy: true },
        { key: 'military', label: 'Military', color: FLIGHT_COLORS.military, proxy: true },
        { key: 'sdk_air', label: 'Flight vectors', color: '#7dd3fc', proxy: true },
      ],
    },
    {
      key: 'maritime', label: 'Maritime', icon: <FaShip />,
      source: 'Fintraffic Digitraffic AIS (CC BY 4.0) · aisstream.io via proxy · Natural Earth ports · TeleGeography (CC BY-NC-SA)',
      items: [
        { key: 'ships', label: 'Live ships (AIS)', color: '#22d3ee' },
        { key: 'sdk_naval', label: 'Ship vectors', color: '#22d3ee' },
        { key: 'ports', label: 'Ports', color: '#93c5fd' },
        { key: 'chokepoints', label: 'Chokepoints', color: '#38bdf8' },
        { key: 'cables', label: 'Undersea cables', color: '#38bdf8', sub: { key: 'landings', label: 'Landing points' } },
        { key: 'sdk_sea', label: 'Maritime lines', color: '#1976D2' },
      ],
    },
    {
      key: 'transit', label: 'Transit', icon: <FaBus />,
      source: 'MBTA V3 API (Boston) · Fintraffic Digitraffic rail (Finland) · both open, no key',
      items: [{ key: 'transit', label: 'Live buses & trains', color: '#2dd4bf' }],
    },
    {
      key: 'space', label: 'Space', icon: <FaSatellite />,
      source: 'CelesTrak element sets · SGP4 in a web worker · NOAA SWPC aurora',
      items: [
        ...SAT_GROUPS.map((g) => ({ key: `sat_${g.key}`, label: g.label, color: g.color })),
        { key: 'aurora', label: 'Aurora oval', color: '#a3e635' },
        { key: 'orbit_scale', label: 'True orbit scale', color: '#e2e8f0' },
      ],
    },
    {
      key: 'media', label: 'Live media', icon: <FaTv />,
      source: 'Broadcasters’ own 24/7 YouTube streams · traffic and weather cameras from road agencies’ open data',
      items: [
        { key: 'news', label: 'Live news feeds', color: '#0ea5e9' },
        { key: 'cctv', label: 'Public CCTV', color: CCTV_COLORS.video },
      ],
    },
    {
      key: 'hazard', label: 'Hazard', icon: <FaBolt />,
      source: 'USGS M2.5+ · NASA FIRMS · NASA EONET',
      items: [
        { key: 'quakes', label: 'Earthquakes', color: '#ff7a1a' },
        { key: 'fires', label: 'Active fires', color: '#fb923c', proxy: true },
        { key: 'events', label: 'Storms, volcanoes & ice', color: '#c084fc' },
      ],
    },
    {
      key: 'threat', label: 'Threat', icon: <FaExclamationTriangle />,
      source: 'WRI power plants (CC BY 4.0) · GDACS · USGS significant · GDELT 2.0',
      items: [
        { key: 'nuclear', label: 'Nuclear plants', color: '#facc15' },
        { key: 'gdacs', label: 'Global incidents', color: '#f97316' },
        { key: 'alerts', label: 'Live alert pins', color: '#ef4444' },
        { key: 'gdelt', label: 'GDELT events', color: '#dc2626', proxy: true },
      ],
    },
    {
      key: 'network', label: 'Network', icon: <FaNetworkWired />,
      source: 'C2IntelFeeds · SANS ISC DShield · GeoJS · IODA · abuse.ch Feodo and Cloudflare Radar when the proxy is connected',
      items: [
        { key: 'malware', label: 'Live malware C2', color: '#e879f9' },
        { key: 'c2', label: 'Botnet C2 servers', color: '#f43f5e' },
        { key: 'outages', label: 'Internet outages', color: '#fb923c' },
        { key: 'attacks', label: 'Attack origins', color: '#e11d48' },
      ],
    },
    {
      key: 'display', label: 'Display', icon: <FaSun />,
      source: 'Terminator computed in the browser · OpenFreeMap buildings · Mapzen terrain tiles',
      items: [
        { key: 'night', label: 'Day / night', color: '#ffd166' },
        { key: 'buildings', label: '3D buildings', color: '#94a3b8' },
        { key: 'terrain', label: '3D terrain', color: '#a8a29e' },
      ],
    },
  ];

  const countFor = (key) => {
    if (!layers[key]) return '';
    const st = status[key];
    if (st && st.state === 'loading') return '…';
    if (extraRows[key]) {
      const m = /^(Kp [\d.]+|[\d,]+)/.exec(extraRows[key]);
      return m ? m[1] : extraRows[key];
    }
    if (key === 'orbit_scale') return '1:1';
    if (key === 'buildings') return 'zoom 14+';
    if (key === 'terrain') return 'zoom 8+';
    if (key === 'chokepoints') return '14';
    if (key === 'news') return String(NEWS_COUNT);
    if (key === 'rain') return radar.frames.length ? hhmm(radar.frames[radar.frames.length - 1].time) : '';
    if (key === 'wind') return windTime ? windTime.slice(11, 16) : '';
    if (key === 'clouds') return '3 sats';
    if (key === 'quakes') return fmt(stats.quakes);
    if (key === 'events') return fmt(stats.events);
    if (key === 'cables') return fmt(stats.cables);
    if (key.startsWith('sat_')) {
      const n = stats.satBy[key.slice(4)];
      return n != null ? fmt(n) : '';
    }
    return '';
  };

  const openFly = (cat, e) => {
    if (openCat === cat) { setOpenCat(null); return; }
    const btn = e.currentTarget;
    setFlyTop(Math.max(8, btn.offsetTop - 8));
    setOpenCat(cat);
  };

  // keep the flyout inside the map once its height is known
  useLayoutEffect(() => {
    const fly = flyRef.current;
    const root = rootRef.current;
    if (!fly || !root) return;
    const maxTop = root.clientHeight - fly.offsetHeight - 12;
    if (flyTop > maxTop) setFlyTop(Math.max(8, maxTop));
  }, [openCat, flyTop]);

  useEffect(() => {
    if (!openCat) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setOpenCat(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openCat]);

  const usable = (it) => !it.disabled && !(it.proxy && !PROXY);
  const activeIn = (cat) => cat.items.filter((it) => usable(it) && layers[it.key]).length;
  const setAll = (cat, on) => setLayers((l) => {
    const next = { ...l };
    cat.items.filter(usable).forEach((it) => { next[it.key] = on; });
    return next;
  });

  const flyRow = (it) => {
    if (!usable(it)) {
      return (
        <React.Fragment key={it.key}>
          <FlyRow $off>
            <Toggle type="button" role="switch" aria-checked="false" disabled $on={false} $color="#52525b" aria-label={`${it.label} (unavailable)`}>
              <i />
            </Toggle>
            <FlyLabel as="span">{it.label}</FlyLabel>
            <FlyCount>{it.disabled ? 'n/a' : 'proxy'}</FlyCount>
          </FlyRow>
          <FlyErr $muted>{it.disabled || 'Needs the monitor proxy (see About)'}</FlyErr>
        </React.Fragment>
      );
    }
    const st = status[it.key] || {};
    const failed = layers[it.key] && st.state === 'error';
    return (
      <React.Fragment key={it.key}>
        <FlyRow title={failed ? st.text : undefined}>
          <Toggle type="button" role="switch" aria-checked={!!layers[it.key]} $on={!!layers[it.key]} $color={it.color} onClick={() => toggle(it.key)} aria-label={it.label}>
            <i />
          </Toggle>
          <FlyLabel onClick={() => toggle(it.key)}>{it.label}</FlyLabel>
          {failed ? (
            <FlyRetry type="button" onClick={() => bump(it.key.startsWith('sat_') ? 'sats' : FEED_OF[it.key] || it.key)}>Retry</FlyRetry>
          ) : (
            <FlyCount>{countFor(it.key)}</FlyCount>
          )}
        </FlyRow>
        {failed && <FlyErr>{st.text}</FlyErr>}
        {it.sub && layers[it.key] && (
          <FlyRow $sub>
            <Elbow aria-hidden />
            <Toggle
              type="button"
              role="switch"
              aria-checked={it.sub.key ? !!layers[it.sub.key] : !!it.sub.on}
              $on={it.sub.key ? !!layers[it.sub.key] : !!it.sub.on}
              $color={it.color}
              onClick={it.sub.key ? () => toggle(it.sub.key) : it.sub.toggle}
              aria-label={it.sub.label}
            >
              <i />
            </Toggle>
            <FlyLabel onClick={it.sub.key ? () => toggle(it.sub.key) : it.sub.toggle}>{it.sub.label}</FlyLabel>
          </FlyRow>
        )}
      </React.Fragment>
    );
  };

  const current = CATEGORIES.find((c) => c.key === openCat);

  const frame = radar.frames[radar.index];
  const latest = radar.frames.length - 1;
  const utc = clock.toISOString().slice(11, 19);

  return (
    <Root ref={rootRef} data-native-cursor>
      <MapBox ref={containerRef} data-lenis-prevent />
      {FEEDS.map((f) => (
        <FeedRunner key={f.key} feed={f} on={f.on(layers)} ready={ready} retry={retry[f.key]} push={push} onRows={onFeedRows} onState={onFeedState} />
      ))}

      <Hud>
        <Stat><small>UTC</small><b>{utc}</b></Stat>
        {layers.quakes && <Stat $c="#ff7a1a"><small>Quakes 7d</small><b>{fmt(stats.quakes)}</b></Stat>}
        {layers.quakes && <Stat $c="#ff3b3b"><small>M5+</small><b>{stats.big}</b></Stat>}
        {layers.events && <Stat $c="#c084fc"><small>Events</small><b>{stats.events}</b></Stat>}
        {satKeysOn.length > 0 && <Stat $c="#ffd166"><small>Sats</small><b>{fmt(stats.sats)}</b></Stat>}
        {stats.flights > 0 && ['flights', 'private', 'jets', 'military'].some((k) => layers[k]) && <Stat $c="#5cc8d6"><small>Aircraft</small><b>{fmt(stats.flights)}</b></Stat>}
        {layers.rain && frame && <Stat $c="#5cc8d6"><small>Radar</small><b>{hhmm(frame.time)}</b></Stat>}
      </Hud>

      <ViewBar>
        <Seg>
          <SegBtn type="button" $on={projection === 'globe'} onClick={() => setProjection('globe')} aria-pressed={projection === 'globe'}>
            <FaGlobeAsia /> Globe
          </SegBtn>
          <SegBtn type="button" $on={projection === 'mercator'} onClick={() => setProjection('mercator')} aria-pressed={projection === 'mercator'}>
            <FaMap /> 2D
          </SegBtn>
        </Seg>
        <Seg>
          {Object.entries(BASEMAPS).map(([k, b]) => (
            <SegBtn key={k} type="button" $on={basemap === k} onClick={() => setBasemap(k)} aria-pressed={basemap === k}>
              {b.label}
            </SegBtn>
          ))}
        </Seg>
      </ViewBar>

      <Rail aria-label="Map layers">
        {CATEGORIES.map((cat) => {
          const n = activeIn(cat);
          return (
            <RailBtn
              key={cat.key}
              type="button"
              $active={openCat === cat.key}
              onClick={(e) => openFly(cat.key, e)}
              aria-expanded={openCat === cat.key}
              aria-label={`${cat.label}, ${n} of ${cat.items.length} on`}
              title={cat.label}
            >
              {cat.icon}
              {n > 0 && <Badge>{n}</Badge>}
            </RailBtn>
          );
        })}
        <RailGap />
        <RailBtn type="button" $active={openCat === 'regions'} onClick={(e) => openFly('regions', e)} aria-expanded={openCat === 'regions'} aria-label="Region presets" title="Region presets">
          <FaCrosshairs />
        </RailBtn>
        <RailBtn type="button" $active={openCat === 'about'} onClick={(e) => openFly('about', e)} aria-expanded={openCat === 'about'} aria-label="About this map" title="About this map">
          <FaInfoCircle />
        </RailBtn>
      </Rail>

      {openCat && (
        <Flyout ref={flyRef} style={{ top: flyTop }} role="dialog" aria-label={current ? current.label : openCat}>
          {current && (
            <>
              <FlyHead>
                <span>{current.label}</span>
                {current.items.some(usable) && (
                  <FlyAll type="button" onClick={() => setAll(current, activeIn(current) === 0)}>
                    {activeIn(current) === 0 ? 'All' : 'None'}
                  </FlyAll>
                )}
              </FlyHead>
              {current.items.map(flyRow)}
              <FlyFoot>{current.source}</FlyFoot>
            </>
          )}
          {openCat === 'regions' && (
            <>
              <FlyHead><span>Region presets</span></FlyHead>
              <RegionGrid>
                {REGIONS.map((r) => (
                  <RegionBtn key={r.key} type="button" onClick={() => flyTo(r)}>{r.label}</RegionBtn>
                ))}
              </RegionGrid>
            </>
          )}
          {openCat === 'about' && (
            <>
              <FlyHead><span>About this map</span></FlyHead>
              <About>
                <p>
                  Each layer reads a public feed: most straight from your browser, and the ones that
                  block browsers (aircraft, fires, GDELT) through a small proxy of my own
                  that caches each feed and fetches it once per window. The URL keeps the layers you
                  turn on, and OSIRIS-style <code>?layers=</code> names work too.
                </p>
                <p>
                  {PROXY ? 'The proxy is connected.' : 'The proxy is not connected on this build, so those layers are greyed out. The network layers still work: they read open feeds directly.'}
                </p>
                <p>
                  Ships come from Finland&apos;s open AIS feed (Baltic) and, with an aisstream key on the proxy,
                  from the whole world. Flight and ship vectors show where each one will be on its current
                  course. Public CCTV shows the traffic and weather cameras that transport agencies publish
                  as open data (TfL, Fintraffic, Caltrans, Hong Kong&apos;s Transport Department, Singapore&apos;s
                  LTA, Iowa DOT and the City of Austin), plus the public webcams listed by osirisai.live when
                  that site lets this one read its list. Images and streams load straight from each agency,
                  and the map adds no detection or tracking of its own.
                </p>
                <p>
                  On the globe, satellite heights are compressed so LEO, GPS and the GEO belt all fit in view;
                  popups give the real altitude, and True orbit scale shows the real distances.
                </p>
                <p>Clouds cover the Americas, Pacific, Asia and Oceania (no Meteosat feed in GIBS). Transit covers Boston&apos;s MBTA and Finland&apos;s trains.</p>
              </About>
            </>
          )}
        </Flyout>
      )}

      <Dock>
        {layers.rain && radar.frames.length > 0 && (
          <DockCard>
            <IconBtn
              type="button"
              onClick={() => setRadar((r) => ({ ...r, playing: !r.playing }))}
              aria-label={radar.playing ? 'Pause radar loop' : 'Play radar loop'}
            >
              {radar.playing ? <FaPause /> : <FaPlay />}
            </IconBtn>
            <DockText>
              <small>Rain</small>
              <b>{frame ? hhmm(frame.time) : '--:--'}</b>
              <Live $on={radar.index === latest}>{radar.index === latest ? 'Live' : `−${Math.round((radar.frames[latest].time - frame.time) / 60000)} min`}</Live>
            </DockText>
            <input
              type="range"
              min="0"
              max={latest}
              value={radar.index}
              onChange={(e) => setRadar((r) => ({ ...r, playing: false, index: Number(e.target.value) }))}
              aria-label="Radar time"
            />
          </DockCard>
        )}
        {layers.wind && (
          <DockCard>
            <DockText>
              <small>Wind m/s</small>
              <b>{windTime ? windTime.slice(11, 16) : '--:--'}</b>
            </DockText>
            <Legend>
              {WIND_COLORS.map(([max, color], i) => (
                <span key={color} style={{ '--c': color }}>
                  {i === 0 ? '0' : WIND_COLORS[i - 1][0]}{max === Infinity ? '+' : ''}
                </span>
              ))}
            </Legend>
          </DockCard>
        )}
      </Dock>
    </Root>
  );
};

export default GlobalMonitor;

/* ================================================================== */
/* styles — a fixed dark HUD, since the map is always dark             */
/* ================================================================== */

const HUD_BG = 'rgba(6, 10, 20, 0.78)';
const RAIL_W = 64;
const RAIL_W_SM = 50;
const HUD_LINE = 'rgba(148, 163, 184, 0.18)';
const ACCENT = '#5cc8d6';

const glass = css`
  background: ${HUD_BG};
  border: 1px solid ${HUD_LINE};
  backdrop-filter: blur(14px) saturate(1.2);
  -webkit-backdrop-filter: blur(14px) saturate(1.2);
  color: #e2e8f0;
`;

const Root = styled.div`
  position: absolute;
  inset: 0;
  overflow: hidden;
  background: #02040a;
  font-family: var(--font-body);

  .gm-wind { position: absolute; left: 0; top: 0; pointer-events: none; }

  && .maplibregl-ctrl-group {
    ${glass};
    border-radius: 12px;
    box-shadow: none;
    button { width: 34px; height: 34px; }
    button + button { border-top: 1px solid ${HUD_LINE}; }
    .maplibregl-ctrl-icon { filter: invert(0.9); }
  }
  && .maplibregl-ctrl-attrib {
    ${glass};
    border-radius: 10px;
    font-size: 10.5px;
    a { color: #93c5fd; }
  }
  && .maplibregl-ctrl-attrib-button { filter: invert(0.9); background-color: transparent; }
  && .maplibregl-ctrl-attrib.maplibregl-compact { min-height: 24px; }
  .maplibregl-ctrl-bottom-right { margin-bottom: 8px; margin-right: 4px; }

  /* popups sit over the HUD stats, view bar and dock (z-index 3), under the rail and flyout */
  && .gm-popup { z-index: 4; }
  && .gm-popup .maplibregl-popup-content {
    ${glass};
    border-radius: 14px;
    padding: 12px 14px 12px;
    box-shadow: 0 12px 40px rgba(0, 0, 0, 0.5);
  }
  && .gm-popup .maplibregl-popup-tip { border-top-color: ${HUD_BG}; border-bottom-color: ${HUD_BG}; }
  && .gm-popup .maplibregl-popup-close-button { color: #94a3b8; font-size: 18px; right: 6px; top: 4px; }
  .gm-pop-k {
    display: flex; align-items: center; gap: 7px;
    font-family: var(--font-mono); font-size: 10.5px; letter-spacing: 0.1em; text-transform: uppercase;
    color: #94a3b8; margin-bottom: 4px;
    &::before { content: ''; width: 8px; height: 8px; border-radius: 50%; background: var(--dot, ${ACCENT}); box-shadow: 0 0 8px var(--dot, ${ACCENT}); }
  }
  .gm-pop-t { font-family: var(--font-display); font-weight: 700; font-size: 15px; line-height: 1.3; margin: 0 18px 8px 0; color: #f8fafc; }
  .gm-pop-r {
    display: flex; justify-content: space-between; gap: 14px;
    font-size: 12.5px; padding: 3px 0; border-top: 1px solid ${HUD_LINE};
    span { color: #94a3b8; }
    b { font-weight: 600; color: #e2e8f0; text-align: right; }
  }
  .gm-pop-stage, .gm-cctv-stage {
    position: relative; width: 340px; max-width: 100%; aspect-ratio: 16 / 9;
    border-radius: 8px; overflow: hidden; background: #000;
    display: flex; align-items: center; justify-content: center;
  }
  .gm-pop-stage { width: 320px; margin-top: 10px; }
  .gm-cctv-stage { margin: 2px 0 8px; }
  .gm-pop-v { display: block; width: 100%; height: 100%; border: 0; background: #000; }
  .gm-pop-stage:fullscreen, .gm-cctv-stage:fullscreen {
    width: 100vw; height: 100vh; max-width: none; aspect-ratio: auto; margin: 0; border-radius: 0;
  }
  /* Safari: kept apart, an unknown pseudo-class would void the rule above */
  .gm-pop-stage:-webkit-full-screen, .gm-cctv-stage:-webkit-full-screen {
    width: 100vw; height: 100vh; max-width: none; aspect-ratio: auto; margin: 0; border-radius: 0;
  }
  .gm-fs-btn {
    position: absolute; top: 6px; right: 6px; z-index: 3;
    width: 28px; height: 28px; padding: 0; border-radius: 7px;
    border: 1px solid rgba(255, 255, 255, 0.22); background: rgba(0, 0, 0, 0.55); color: #f8fafc;
    display: flex; align-items: center; justify-content: center; cursor: pointer;
    svg { width: 15px; height: 15px; }
    &:hover { border-color: ${ACCENT}; color: ${ACCENT}; }
  }
  .gm-cctv-media { width: 100%; height: 100%; object-fit: contain; border: 0; background: #000; display: block; }
  .gm-cctv-tag {
    position: absolute; top: 6px; left: 6px; z-index: 2; pointer-events: none;
    padding: 2px 7px; border-radius: 5px; background: rgba(0, 0, 0, 0.62);
    font-family: var(--font-mono); font-size: 10px; letter-spacing: 0.04em; color: #f8fafc;
  }
  .gm-cctv-bar {
    position: absolute; left: 0; right: 0; bottom: 0; padding: 5px 8px; pointer-events: none;
    background: linear-gradient(transparent, rgba(0, 0, 0, 0.7)); font-size: 10.5px; color: #e2e8f0;
  }
  .gm-cctv-msg { padding: 14px; font-size: 12px; color: #cbd5e1; text-align: center; line-height: 1.5; }
  .gm-cctv-actions { display: flex; align-items: center; gap: 12px; margin-top: 6px; }
  .gm-cctv-btn {
    border: 1px solid ${HUD_LINE}; background: rgba(255, 255, 255, 0.06); color: #e2e8f0;
    border-radius: 7px; padding: 4px 10px; font: inherit; font-size: 12px; cursor: pointer;
    &:hover:not(:disabled) { border-color: ${ACCENT}; color: ${ACCENT}; }
    &:disabled { opacity: 0.4; cursor: default; }
  }
  .gm-cctv-notes { margin-top: 6px; font-size: 11px; color: #94a3b8; line-height: 1.45; &:empty { display: none; } }
`;

const MapBox = styled.div`
  /* maplibre-gl.css sets .maplibregl-map { position: relative }, so win on specificity */
  && {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }
`;

const Hud = styled.div`
  position: absolute;
  top: 12px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 3;
  display: flex;
  gap: 2px;
  padding: 4px;
  border-radius: 14px;
  ${glass};
  max-width: calc(100% - 24px);
  overflow-x: auto;
  scrollbar-width: none;
  &::-webkit-scrollbar { display: none; }
  @media (max-width: 900px) {
    left: ${RAIL_W + 12}px; right: 12px; transform: none; justify-content: flex-start;
  }
  @media (max-width: 700px) { left: ${RAIL_W_SM + 10}px; right: 10px; }
`;

const Stat = styled.div`
  flex-shrink: 0;
  display: flex; flex-direction: column; align-items: center;
  padding: 5px 12px;
  border-radius: 10px;
  small {
    font-family: var(--font-mono); font-size: 9.5px; letter-spacing: 0.12em; text-transform: uppercase;
    color: #64748b;
  }
  b {
    font-family: var(--font-mono); font-size: 14px; font-weight: 600;
    color: ${({ $c }) => $c || '#e2e8f0'};
    font-variant-numeric: tabular-nums;
  }
`;

const ViewBar = styled.div`
  position: absolute;
  top: 12px;
  right: 12px;
  z-index: 3;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
  @media (max-width: 900px) { top: 74px; }
`;

const Seg = styled.div`
  display: flex;
  padding: 3px;
  border-radius: 12px;
  ${glass};
`;

const SegBtn = styled.button`
  display: inline-flex; align-items: center; gap: 6px;
  border: 0; cursor: pointer;
  padding: 7px 11px;
  border-radius: 9px;
  font: inherit; font-size: 12px; font-weight: 600;
  color: ${({ $on }) => ($on ? '#04121a' : '#94a3b8')};
  background: ${({ $on }) => ($on ? ACCENT : 'transparent')};
  transition: background 0.2s, color 0.2s;
  svg { font-size: 12px; }
  &:hover { color: ${({ $on }) => ($on ? '#04121a' : '#e2e8f0')}; }
`;

const Rail = styled.nav`
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  z-index: 5;
  width: ${RAIL_W}px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 14px 0;
  background: linear-gradient(90deg, rgba(3, 6, 13, 0.94), rgba(3, 6, 13, 0.82));
  border-right: 1px solid ${HUD_LINE};
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  overflow-y: auto;
  scrollbar-width: none;
  &::-webkit-scrollbar { display: none; }
  @media (max-width: 700px) { width: ${RAIL_W_SM}px; gap: 4px; padding: 10px 0; }
`;

const RailBtn = styled.button`
  position: relative;
  flex-shrink: 0;
  width: 46px;
  height: 46px;
  border-radius: 12px;
  border: 0;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 19px;
  color: ${({ $active }) => ($active ? '#f8fafc' : '#cbd5e1')};
  background: ${({ $active }) => ($active ? 'rgba(148, 163, 184, 0.16)' : 'transparent')};
  transition: background 0.2s, color 0.2s;
  &:hover { background: rgba(148, 163, 184, 0.1); color: #fff; }
  &:focus-visible { outline: 2px solid ${ACCENT}; outline-offset: 1px; }
  @media (max-width: 700px) { width: 40px; height: 40px; font-size: 16px; }
`;

const Badge = styled.span`
  position: absolute;
  top: 1px;
  right: 0;
  min-width: 19px;
  height: 19px;
  padding: 0 5px;
  border-radius: 999px;
  background: ${ACCENT};
  color: #04121a;
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 700;
  line-height: 19px;
  text-align: center;
  box-shadow: 0 0 0 2px #03060d;
  @media (max-width: 700px) { min-width: 16px; height: 16px; line-height: 16px; font-size: 10px; }
`;

const RailGap = styled.div`
  flex: 1;
  min-height: 12px;
`;

const Flyout = styled.div`
  position: absolute;
  left: ${RAIL_W + 14}px;
  z-index: 6;
  width: 340px;
  max-width: calc(100% - ${RAIL_W + 28}px);
  max-height: calc(100% - 24px);
  overflow-y: auto;
  padding: 18px 20px 14px;
  border-radius: 16px;
  background: rgba(10, 12, 16, 0.9);
  border: 1px solid rgba(148, 163, 184, 0.16);
  box-shadow: 0 18px 50px rgba(0, 0, 0, 0.55);
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
  color: #e4e4e7;
  font-family: var(--font-mono);
  @media (max-width: 700px) {
    left: ${RAIL_W_SM + 10}px;
    max-width: calc(100% - ${RAIL_W_SM + 20}px);
    padding: 14px 14px 12px;
  }
`;

const FlyHead = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-bottom: 12px;
  margin-bottom: 8px;
  border-bottom: 1px solid rgba(148, 163, 184, 0.16);
  span {
    font-size: 12.5px;
    letter-spacing: 0.24em;
    text-transform: uppercase;
    color: #a1a1aa;
  }
`;

const FlyAll = styled.button`
  border: 0;
  background: none;
  cursor: pointer;
  font: inherit;
  font-size: 12px;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  color: #a1a1aa;
  padding: 2px 0 2px 8px;
  &:hover { color: #fff; }
`;

const FlyRow = styled.div`
  display: flex;
  align-items: center;
  gap: 14px;
  padding: ${({ $sub }) => ($sub ? '6px 0 6px 0' : '9px 0')};
  opacity: ${({ $off }) => ($off ? 0.5 : 1)};
  ${({ $sub }) => $sub && css`padding-left: 4px;`}
`;

const Elbow = styled.i`
  width: 12px;
  height: 18px;
  margin: -14px -4px 0 4px;
  border-left: 1.5px solid rgba(148, 163, 184, 0.35);
  border-bottom: 1.5px solid rgba(148, 163, 184, 0.35);
  border-bottom-left-radius: 4px;
`;

const Toggle = styled.button`
  position: relative;
  flex-shrink: 0;
  width: 44px;
  height: 24px;
  border-radius: 999px;
  border: 1px solid rgba(148, 163, 184, 0.22);
  cursor: pointer;
  background: ${({ $on, $color }) => ($on ? `linear-gradient(90deg, #3f3f46, ${$color}55)` : '#18181b')};
  transition: background 0.2s;
  i {
    position: absolute;
    top: 3px;
    left: 3px;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: ${({ $on }) => ($on ? '#f4f4f5' : '#52525b')};
    box-shadow: ${({ $on }) => ($on ? '0 1px 4px rgba(0, 0, 0, 0.5)' : 'none')};
    transform: translateX(${({ $on }) => ($on ? '20px' : '0')});
    transition: transform 0.2s, background 0.2s;
  }
  &:focus-visible { outline: 2px solid ${ACCENT}; outline-offset: 2px; }
`;

const FlyLabel = styled.span`
  flex: 1;
  min-width: 0;
  cursor: pointer;
  font-size: 13px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: #e4e4e7;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
`;

const FlyCount = styled.span`
  flex-shrink: 0;
  font-size: 12.5px;
  color: #a1a1aa;
  font-variant-numeric: tabular-nums;
`;

const FlyRetry = styled.button`
  flex-shrink: 0;
  border: 1px solid rgba(248, 113, 113, 0.5);
  background: none;
  border-radius: 6px;
  padding: 2px 7px;
  font: inherit;
  font-size: 10.5px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: #f87171;
  cursor: pointer;
`;

const FlyErr = styled.div`
  margin: -4px 0 4px 58px;
  font-size: 10.5px;
  color: ${({ $muted }) => ($muted ? '#71717a' : '#f87171')};
  font-family: var(--font-body);
`;

const FlyFoot = styled.div`
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid rgba(148, 163, 184, 0.12);
  font-family: var(--font-body);
  font-size: 11px;
  line-height: 1.5;
  color: #71717a;
`;

const RegionGrid = styled.div`
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
  padding-top: 4px;
`;

const RegionBtn = styled.button`
  border: 1px solid rgba(148, 163, 184, 0.18);
  background: rgba(24, 24, 27, 0.8);
  color: #e4e4e7;
  border-radius: 10px;
  padding: 9px 10px;
  text-align: left;
  font: inherit;
  font-size: 11.5px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  cursor: pointer;
  &:hover { border-color: ${ACCENT}; color: #fff; }
`;

const About = styled.div`
  font-family: var(--font-body);
  font-size: 12.5px;
  line-height: 1.6;
  color: #a1a1aa;
  p { margin: 0 0 10px; }
  p:last-child { margin-bottom: 0; }
  code { font-family: var(--font-mono); font-size: 11.5px; color: #e4e4e7; }
`;

const IconBtn = styled.button`
  flex-shrink: 0;
  width: 32px; height: 32px;
  border-radius: 9px; border: 1px solid ${HUD_LINE};
  background: rgba(15, 23, 42, 0.6); color: #cbd5e1; cursor: pointer;
  display: inline-flex; align-items: center; justify-content: center;
  font-size: 12px;
  &:hover { color: #fff; border-color: ${ACCENT}; }
`;

const Dock = styled.div`
  position: absolute;
  left: 50%;
  bottom: 14px;
  transform: translateX(-50%);
  z-index: 3;
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  justify-content: center;
  pointer-events: none;
  > * { pointer-events: auto; }
  @media (max-width: 900px) {
    left: ${RAIL_W + 12}px; right: 56px; transform: none; justify-content: flex-start;
    > * { max-width: 100%; }
  }
  @media (max-width: 700px) { left: ${RAIL_W_SM + 10}px; right: 48px; bottom: 10px; }
`;

const DockCard = styled.div`
  display: flex; align-items: center; gap: 12px;
  padding: 8px 12px 8px 8px;
  border-radius: 14px;
  ${glass};
  input[type='range'] { width: 150px; accent-color: ${ACCENT}; }
  @media (max-width: 560px) {
    gap: 8px;
    input[type='range'] { width: auto; flex: 1; min-width: 60px; }
  }
`;

const DockText = styled.div`
  display: flex; align-items: baseline; gap: 8px;
  white-space: nowrap;
  small { font-family: var(--font-mono); font-size: 10px; letter-spacing: 0.14em; text-transform: uppercase; color: #64748b; }
  b { font-family: var(--font-mono); font-size: 14px; color: #f1f5f9; font-variant-numeric: tabular-nums; }
`;

const Live = styled.span`
  font-family: var(--font-mono); font-size: 10.5px; letter-spacing: 0.08em; text-transform: uppercase;
  color: ${({ $on }) => ($on ? ACCENT : '#94a3b8')};
`;

const Legend = styled.div`
  display: flex;
  span {
    font-family: var(--font-mono); font-size: 10px; color: #cbd5e1;
    padding: 3px 6px 2px;
    border-bottom: 3px solid var(--c);
  }
`;
