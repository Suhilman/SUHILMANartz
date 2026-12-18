/*
 * Public CCTV layer for Global Monitor. Cameras come from two places, merged:
 *
 *   - transport agencies' own open data (cctvOfficial.js): TfL, Fintraffic, Caltrans,
 *     Hong Kong TD, Singapore LTA, Iowa DOT, City of Austin. These send CORS headers
 *     and always load on the static site.
 *   - the osirisai.live CCTV API, when it lets this origin read it (or through the
 *     monitor proxy). Its cameras that sit on top of an agency camera are dropped.
 *
 * osirisai.live endpoints:
 *   GET {API}                      camera list + metadata (JSON, about 17 MB)
 *   GET {API}/stream-status?url=   is an rtsp.me embed live right now (JSON)
 *   GET {API}/proxy?url=           media proxy for the hosts osirisai allows
 *   GET {API}/frame?id=            latest still frame of a camera (JPEG)
 *   GET {API}/resolve?url=         live page (YouTube channel, ...) -> embed URL (JSON)
 *
 * {API} is https://osirisai.live/api/cctv unless REACT_APP_CCTV_API overrides it.
 * The JSON endpoints are read with fetch(), so they need CORS headers for this
 * site's origin; when the monitor proxy is configured the list comes from its
 * /cctv route instead. frame and proxy are only used as <img>/<video> sources,
 * which need no CORS. Every camera is a public feed (DOT traffic, weather, river,
 * tourist webcams); streams play straight from the provider.
 */
import { request } from './sources';
import { PROXY } from './feeds';
import { OFFICIAL_FEEDS, loadOfficialCctv } from './cctvOfficial';

export const CCTV_API = (process.env.REACT_APP_CCTV_API || 'https://osirisai.live/api/cctv').replace(/\/+$/, '');
const CCTV_ORIGIN = new URL(CCTV_API).origin;

export const CCTV_COLORS = { video: '#f472b6', snapshot: '#c084fc', embed: '#fb7185' };
const KIND_LABEL = { video: 'Live video', snapshot: 'Snapshot', embed: 'Live embed' };

const PAGE_HTTPS = typeof window !== 'undefined' && window.location.protocol === 'https:';
const SNAPSHOT_REFRESH_MS = 30000;
const LOAD_TIMEOUT_MS = 20000;

/* ------------------------------------------------------------------ */
/* endpoints                                                           */
/* ------------------------------------------------------------------ */

// Dataset URLs can be relative ("/api/cctv/stream?..."). Only http(s) survives,
// since these end up in iframe/img/video src and link href.
export const absUrl = (u) => {
  if (!u || typeof u !== 'string') return '';
  try {
    const url = new URL(u, CCTV_ORIGIN);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : '';
  } catch {
    return '';
  }
};
const isOwn = (u) => u.startsWith(`${CCTV_ORIGIN}/`);

export const frameUrl = (id) => `${CCTV_API}/frame?id=${encodeURIComponent(id)}`;
export const proxyUrl = (url) => `${CCTV_API}/proxy?url=${encodeURIComponent(url)}`;
export const streamStatus = (url) => request(`${CCTV_API}/stream-status?url=${encodeURIComponent(url)}`, 'json', 15000);
export const resolveEmbed = (url) => request(`${CCTV_API}/resolve?url=${encodeURIComponent(url)}`, 'json', 15000);

const kindOf = (type, stream, feed) => {
  if (stream && (type === 'hls' || type === 'mp4' || type === 'mjpeg')) return 'video';
  if (stream && type === 'iframe') return 'embed';
  return feed ? 'snapshot' : 'embed';
};

// full camera records for the popup, keyed by id (map features carry only the basics)
const CAMS = new Map();

const addCamera = (c) => {
  if (!c.id || !Number.isFinite(c.lat) || !Number.isFinite(c.lng)) return null;
  const cam = {
    id: String(c.id),
    lat: c.lat,
    lng: c.lng,
    name: c.name || 'Camera',
    city: c.city || '',
    country: c.country || '',
    source: c.source || '',
    type: c.stream_type || '',
    stream: c.stream_url || '',
    feed: c.feed_url || '',
    ext: c.external_url || '',
  };
  cam.kind = kindOf(cam.type, cam.stream, cam.feed);
  CAMS.set(cam.id, cam);
  return cam;
};

/*
 * Through the proxy: { cameras: [[id, lon, lat, name, city, country, sourceIndex,
 * type, stream, feed, ext]], sources: [...], upstreamTime }. Direct: osirisai's own
 * shape, { cameras: [{ id, lat, lng, name, ... }], timestamp }.
 */
const loadList = async () => {
  if (PROXY) {
    try {
      const body = await request(`${PROXY}/cctv`, 'json', 90000);
      const sources = body.sources || [];
      const cams = (body.cameras || []).map(([id, lng, lat, name, city, country, src, type, stream, feed, ext]) => ({
        id, lng, lat, name, city, country, source: sources[src] || '', stream_type: type, stream_url: stream, feed_url: feed, external_url: ext,
      }));
      return { cams, time: body.upstreamTime || body.time, proxied: true };
    } catch { /* fall back to the API itself */ }
  }
  let body;
  try {
    body = await request(CCTV_API, 'json', 90000);
  } catch (err) {
    // fetch() rejects with a bare TypeError when CORS blocks the response
    if (err instanceof TypeError) throw new Error(`${new URL(CCTV_API).host} blocks this origin (no CORS)`);
    throw err;
  }
  return { cams: body.cameras || [], time: Date.parse(body.timestamp) || null, proxied: false };
};

// the list is large and changes slowly (the API caches it for 4 h): keep it for 30 min
let listMemo = null;
const loadListOnce = () => {
  if (!listMemo || Date.now() - listMemo.at > 30 * 60000) {
    const memo = { at: Date.now(), p: loadList() };
    memo.p.catch(() => { if (listMemo === memo) listMemo = null; });
    listMemo = memo;
  }
  return listMemo.p;
};

let officialMemo = null;
const loadOfficialOnce = () => {
  if (!officialMemo || Date.now() - officialMemo.at > 15 * 60000) {
    const memo = { at: Date.now(), p: loadOfficialCctv() };
    memo.p.catch(() => { if (officialMemo === memo) officialMemo = null; });
    officialMemo = memo;
  }
  return officialMemo.p;
};

// about 50 m cells: an osirisai camera in or next to an agency camera's cell is the same camera
const CELL = 2000;
const cellKey = (lat, lng, dy = 0, dx = 0) => `${Math.round(lat * CELL) + dy}:${Math.round(lng * CELL) + dx}`;

// Rebuilds the camera table and the map features: agency cameras first, then the
// osirisai cameras that are not already on the map.
const build = (officialCams, osirisCams) => {
  CAMS.clear();
  const counts = { video: 0, snapshot: 0, embed: 0 };
  const countries = new Set();
  const features = [];
  const taken = new Set();
  const add = (c) => {
    counts[c.kind] += 1;
    if (c.country) countries.add(c.country);
    features.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [c.lng, c.lat] },
      properties: { id: c.id, kind: c.kind },
    });
  };
  officialCams.forEach((raw) => {
    const c = { ...raw, official: true, kind: raw.hls || raw.mp4 ? 'video' : 'snapshot' };
    CAMS.set(c.id, c);
    taken.add(cellKey(c.lat, c.lng));
    add(c);
  });
  const near = (lat, lng) => [-1, 0, 1].some((dy) => [-1, 0, 1].some((dx) => taken.has(cellKey(lat, lng, dy, dx))));
  osirisCams.forEach((raw) => {
    if (Number.isFinite(raw.lat) && Number.isFinite(raw.lng) && near(raw.lat, raw.lng)) return;
    const c = addCamera(raw);
    if (c) add(c);
  });
  return { data: { type: 'FeatureCollection', features }, counts, countries: countries.size };
};

/**
 * Resolves as soon as the agency feeds are in, with { data, counts, countries, failed,
 * more }. `failed` is how many agency feeds did not answer. The osirisai.live list is
 * large and often refused (no CORS), so it is not waited for: `more` resolves with the
 * merged set once it arrives, or with null. Rejects only when nothing answered.
 */
export const fetchCctv = async () => {
  const osirisai = loadListOnce().catch((error) => ({ cams: [], error }));
  const official = await loadOfficialOnce().catch((error) => ({ cams: [], failed: OFFICIAL_FEEDS, error }));
  if (!official.cams.length) {
    const o = await osirisai;
    if (!o.cams.length) throw official.error || o.error || new Error('No camera feed answered');
    return { ...build([], o.cams), failed: official.failed, more: null };
  }
  const more = osirisai
    .then((o) => (o.cams.length ? build(official.cams, o.cams) : null))
    .catch(() => null);
  return { ...build(official.cams, []), failed: official.failed, more };
};

/* ------------------------------------------------------------------ */
/* popup player                                                        */
/* ------------------------------------------------------------------ */

// The sources to try for one camera, best first; the player falls through on failure.
const planFor = (c) => {
  if (c.official) {
    const steps = [];
    if (c.hls) steps.push({ kind: 'hls', url: c.hls, label: 'Live video' });
    if (c.mp4) steps.push({ kind: 'video', url: c.mp4, label: 'Latest clip' });
    c.images.forEach((url, i) => steps.push({
      kind: 'image', urls: [url], refresh: true, lookup: c.lookup,
      label: c.images.length > 1 ? `View ${i + 1} of ${c.images.length}` : 'Snapshot',
    }));
    return steps;
  }
  const stream = absUrl(c.stream);
  const feed = absUrl(c.feed);
  const ext = absUrl(c.ext);
  const steps = [];
  if (stream) {
    // an https page cannot load http video or frames: those only go through the proxy
    const mixed = PAGE_HTTPS && stream.startsWith('http:');
    const proxied = isOwn(stream) ? '' : proxyUrl(stream);
    if (c.type === 'iframe' && !mixed) steps.push({ kind: 'iframe', url: stream, label: 'Live embed', check: /^https?:\/\/(www\.)?rtsp\.me\//.test(stream) });
    if (c.type === 'hls' && (!mixed || proxied)) steps.push({ kind: 'hls', url: mixed ? proxied : stream, label: 'Live HLS' });
    if (c.type === 'mp4' && (!mixed || proxied)) steps.push({ kind: 'video', url: mixed ? proxied : stream, label: 'Live video' });
    if (c.type === 'mjpeg') steps.push({ kind: 'image', urls: [mixed ? '' : stream, proxied].filter(Boolean), label: 'Live MJPEG' });
  }
  if (feed) {
    // frame?id= answers 422 for cameras that only have a live stream; the feed URL is next
    const urls = [frameUrl(c.id), feed];
    if (!isOwn(feed)) urls.push(proxyUrl(feed));
    steps.push({ kind: 'image', urls, label: 'Snapshot', refresh: true });
  }
  if (ext) steps.push({ kind: 'resolve', url: ext, label: 'Live page' });
  return steps;
};

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

const iframe = (url, title) => {
  const f = el('iframe', 'gm-cctv-media');
  f.src = url;
  f.title = title;
  f.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
  f.allowFullscreen = true;
  f.referrerPolicy = 'strict-origin-when-cross-origin';
  // third-party pages from a third-party list: no top navigation, no same-site access
  f.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation allow-popups');
  return f;
};

/* ------------------------------------------------------------------ */
/* fullscreen                                                          */
/* ------------------------------------------------------------------ */

const SVG_NS = 'http://www.w3.org/2000/svg';
const ICON_EXPAND = 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5';
const ICON_SHRINK = 'M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5';
const fullscreenElement = () => document.fullscreenElement || document.webkitFullscreenElement || null;

/**
 * A button that puts `target` (a player box) in fullscreen and back. The change
 * event fires on the element itself, so no document listener outlives the popup.
 */
export const fullscreenButton = (target) => {
  const btn = el('button', 'gm-fs-btn');
  btn.type = 'button';
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG_NS, 'path');
  [['fill', 'none'], ['stroke', 'currentColor'], ['stroke-width', '2'], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round']]
    .forEach(([k, v]) => path.setAttribute(k, v));
  svg.append(path);
  btn.append(svg);

  const sync = () => {
    const on = fullscreenElement() === target;
    path.setAttribute('d', on ? ICON_SHRINK : ICON_EXPAND);
    btn.setAttribute('aria-label', on ? 'Exit fullscreen' : 'Fullscreen');
    btn.title = on ? 'Exit fullscreen (Esc)' : 'Fullscreen';
  };
  sync();
  target.addEventListener('fullscreenchange', sync);
  target.addEventListener('webkitfullscreenchange', sync);

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (fullscreenElement() === target) {
      (document.exitFullscreen || document.webkitExitFullscreen).call(document);
      return;
    }
    const enter = target.requestFullscreen || target.webkitRequestFullscreen;
    if (enter) {
      Promise.resolve(enter.call(target)).catch(() => {});
      return;
    }
    // iPhone Safari lets only a <video> go fullscreen
    const video = target.querySelector('video');
    if (video && video.webkitEnterFullscreen) video.webkitEnterFullscreen();
  });
  return btn;
};

/**
 * Builds the camera popup body. Returns { node, destroy } or null for an unknown id;
 * destroy() stops video, timers and pending requests when the popup closes.
 */
export const cctvPopup = (id) => {
  const c = CAMS.get(String(id));
  if (!c) return null;
  const steps = planFor(c);
  const cleanups = [];
  let alive = true;
  let stepIdx = -1;

  const root = el('div', 'gm-pop gm-cctv');
  const k = el('div', 'gm-pop-k', `Public CCTV · ${KIND_LABEL[c.kind]}`);
  k.style.setProperty('--dot', CCTV_COLORS[c.kind]);
  root.append(k, el('div', 'gm-pop-t', c.name));

  const stage = el('div', 'gm-cctv-stage');
  const tag = el('span', 'gm-cctv-tag');
  const bar = el('div', 'gm-cctv-bar');
  const notes = el('div', 'gm-cctv-notes');
  const fsBtn = fullscreenButton(stage);
  root.append(stage);

  [['Place', [c.city, c.region, c.country].filter(Boolean).join(', ')], ['Coordinates', `${c.lat.toFixed(4)}, ${c.lng.toFixed(4)}`]]
    .forEach(([label, value]) => {
      if (!value) return;
      const r = el('div', 'gm-pop-r');
      r.append(el('span', null, label), el('b', null, value));
      root.append(r);
    });

  const actions = el('div', 'gm-cctv-actions');
  const views = steps.length > 1 && steps.every((s) => s.kind === 'image');
  const nextBtn = el('button', 'gm-cctv-btn', views ? 'Next view' : 'Try another feed');
  nextBtn.type = 'button';
  actions.append(nextBtn);
  root.append(actions, notes);

  const clearStage = () => {
    while (cleanups.length) {
      try { cleanups.pop()(); } catch { /* ignore */ }
    }
    stage.replaceChildren();
    bar.replaceChildren();
  };

  const message = (text) => {
    const m = el('div', 'gm-cctv-msg', text);
    stage.append(m);
    return m;
  };

  // why: the reason the current source failed (noted under the player); none for a skip
  const show = (idx, why) => {
    if (!alive) return;
    if (why && steps[stepIdx]) notes.append(el('div', null, `${steps[stepIdx].label}: ${why}`));
    clearStage();
    stepIdx = idx;
    nextBtn.disabled = steps.length < 2;
    const step = steps[stepIdx];
    if (!step) {
      message('This camera is not available right now.');
      return;
    }
    tag.textContent = step.label;
    stage.append(tag, fsBtn);
    const token = stepIdx;
    const fail = (msg) => { if (alive && token === stepIdx) show(stepIdx + 1, msg); };
    const timeout = () => {
      const t = setTimeout(() => fail('timed out'), LOAD_TIMEOUT_MS);
      cleanups.push(() => clearTimeout(t));
      return () => clearTimeout(t);
    };

    if (step.kind === 'hls' || step.kind === 'video') {
      const v = el('video', 'gm-cctv-media');
      v.muted = true;
      v.autoplay = true;
      v.playsInline = true;
      v.controls = true;
      if (step.kind === 'video') v.loop = true;
      const stop = timeout();
      v.addEventListener('loadeddata', stop, { once: true });
      stage.append(v);
      cleanups.push(() => { v.removeAttribute('src'); v.load(); });
      if (step.kind === 'video') {
        v.addEventListener('error', () => fail('cannot play'));
        v.src = step.url;
        return;
      }
      import('hls.js')
        .then(({ default: Hls }) => {
          if (!alive || token !== stepIdx) return;
          if (Hls.isSupported()) {
            const hls = new Hls({ manifestLoadingMaxRetry: 1, levelLoadingMaxRetry: 1, fragLoadingMaxRetry: 2 });
            cleanups.push(() => hls.destroy());
            hls.on(Hls.Events.ERROR, (_e, d) => { if (d.fatal) fail(d.details || 'stream error'); });
            hls.loadSource(step.url);
            hls.attachMedia(v);
          } else if (v.canPlayType('application/vnd.apple.mpegurl')) {
            v.addEventListener('error', () => fail('cannot play'));
            v.src = step.url; // Safari on iOS plays HLS natively
          } else {
            fail('HLS not supported here');
            return;
          }
          v.play().catch(() => {});
        })
        .catch(() => fail('player failed to load'));
      return;
    }

    if (step.kind === 'image') {
      const img = el('img', 'gm-cctv-media');
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      const when = el('span', null, '');
      const urls = [...step.urls];
      let i = 0;
      let bust = 0;
      let canBust = !!step.refresh && !step.lookup;
      let timer = 0;
      let shown = false;
      const src = () => {
        const base = urls[i];
        return bust ? `${base}${base.includes('?') ? '&' : '?'}t=${bust}` : base;
      };
      // feeds whose image URL changes on every update: ask for the newest one
      const fresh = () => step.lookup()
        .then((u) => {
          if (!alive || token !== stepIdx) return;
          if (u && u !== urls[i]) { urls[i] = u; img.src = u; } else if (!shown) img.src = src();
          else timer = setTimeout(fresh, SNAPSHOT_REFRESH_MS);
        })
        .catch(() => {
          if (!alive || token !== stepIdx) return;
          if (!shown) img.src = src();
          else timer = setTimeout(fresh, SNAPSHOT_REFRESH_MS);
        });
      img.addEventListener('load', () => {
        shown = true;
        when.textContent = step.refresh ? `Updated ${new Date().toLocaleTimeString([], { hourCycle: 'h23' })}` : '';
        clearTimeout(timer);
        if (step.refresh && step.lookup) timer = setTimeout(fresh, SNAPSHOT_REFRESH_MS);
        else if (canBust) timer = setTimeout(() => { bust = Date.now(); img.src = src(); }, SNAPSHOT_REFRESH_MS);
      });
      img.addEventListener('error', () => {
        if (bust) { canBust = false; bust = 0; img.src = src(); return; } // the host refused the cache-buster
        if (shown && step.refresh) { timer = setTimeout(step.lookup ? fresh : () => { img.src = src(); }, SNAPSHOT_REFRESH_MS); return; }
        i += 1;
        if (i < urls.length) img.src = src();
        else fail('no image');
      });
      cleanups.push(() => { clearTimeout(timer); img.removeAttribute('src'); });
      if (step.lookup) fresh(); else img.src = src();
      stage.append(img);
      if (step.refresh) {
        bar.append(when);
        stage.append(bar);
      }
      return;
    }

    if (step.kind === 'iframe') {
      if (!step.check) { stage.append(iframe(step.url, c.name)); return; }
      const m = message('Checking stream…');
      streamStatus(step.url)
        .then((s) => {
          if (!alive || token !== stepIdx) return;
          if (s && s.available === false && s.reason !== 'not_rtsp_me') fail(s.blocked ? 'blocked by provider' : `offline (${s.reason || 'unavailable'})`);
          else { m.remove(); stage.append(iframe(step.url, c.name)); }
        })
        .catch(() => {
          // status unknown (CORS, network): show it anyway
          if (!alive || token !== stepIdx) return;
          m.remove();
          stage.append(iframe(step.url, c.name));
        });
      return;
    }

    if (step.kind === 'resolve') {
      const m = message('Looking for an embed…');
      resolveEmbed(step.url)
        .then((r) => {
          if (!alive || token !== stepIdx) return;
          const embed = r && r.embeddable ? absUrl(r.embedUrl) : '';
          if (embed && embed.startsWith('https://')) { m.remove(); stage.append(iframe(embed, c.name)); } else fail(`not embeddable (${(r && (r.reason || r.kind)) || 'unknown'})`);
        })
        .catch((err) => fail(err instanceof TypeError ? 'resolve blocked (CORS)' : (err && err.message) || 'resolve failed'));
    }
  };

  nextBtn.addEventListener('click', () => show(stepIdx + 1 < steps.length ? stepIdx + 1 : 0));
  show(0);

  return {
    node: root,
    destroy: () => {
      alive = false;
      if (fullscreenElement() === stage) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
      clearStage();
    },
  };
};
