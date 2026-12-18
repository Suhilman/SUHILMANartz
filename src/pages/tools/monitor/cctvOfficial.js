/*
 * Public traffic and weather cameras read straight from the agencies that run them.
 * Every list here is open data, needs no key and answers with CORS for any origin,
 * so the static site loads it itself; images and streams play from the agency's
 * own servers. Credits for each source are in ATTRIBUTION (sources.js).
 *
 *   TfL JamCams (London)          JPEG + 10 s MP4 clips      api.tfl.gov.uk
 *   Fintraffic weather cameras    JPEG, several views each   tie.digitraffic.fi
 *   Caltrans CCTV (12 districts)  HLS + JPEG                 cwwp2.dot.ca.gov
 *   Transport Department, HK      JPEG                       static.data.gov.hk
 *   LTA traffic images, SG        JPEG (URL changes)         api.data.gov.sg
 *   Iowa DOT                      HLS + JPEG                 services.arcgis.com
 *   City of Austin                JPEG                       data.austintexas.gov
 *
 * Each loader returns camera records:
 *   { id, lat, lng, name, city, region, country, hls, mp4, images: [url], lookup? }
 * lookup() fetches a fresh image URL, for feeds whose URLs change on every update.
 */
import { request } from './sources';

const https = (u) => (typeof u === 'string' && /^https:\/\/\S+$/.test(u.trim()) ? u.trim() : '');
const num = (v) => (typeof v === 'number' ? v : parseFloat(v));
const valid = (c) => Number.isFinite(c.lat) && Number.isFinite(c.lng) && Math.abs(c.lat) <= 90 && Math.abs(c.lng) <= 180
  && (c.hls || c.mp4 || c.images.length);
const camera = (c) => ({ city: '', region: '', hls: '', mp4: '', ...c, images: (c.images || []).filter(Boolean) });

// "BEN WHITE BLVD SVRD / LAMAR BLVD" -> "Ben White Blvd Svrd / Lamar Blvd"; road codes stay as they are
const KEEP_UPPER = new Set(['IH', 'US', 'SH', 'FM', 'RM', 'SL', 'MLK', 'N', 'S', 'E', 'W', 'NB', 'SB', 'EB', 'WB']);
const titleCase = (s) => s.trim().replace(/\s+/g, ' ').split(' ')
  .map((w) => (/\d/.test(w) || KEEP_UPPER.has(w) ? w : w.charAt(0) + w.slice(1).toLowerCase()))
  .join(' ');

/* ------------------------------------------------------------------ */

const tfl = async () => {
  const list = await request('https://api.tfl.gov.uk/Place/Type/JamCam', 'json', 40000);
  return list.map((p) => {
    const prop = Object.fromEntries((p.additionalProperties || []).map((a) => [a.key, a.value]));
    if (prop.available === 'false') return null;
    return camera({
      id: `tfl:${p.id}`, lat: num(p.lat), lng: num(p.lon), name: p.commonName || 'JamCam',
      city: 'London', country: 'United Kingdom', mp4: https(prop.videoUrl), images: [https(prop.imageUrl)],
    });
  });
};

// "vt2_Karkkila_Korpi" -> "Karkkila Korpi (vt2)"
const finnishName = (raw) => {
  const s = String(raw || '').trim().replace(/_/g, ' ').replace(/\s+/g, ' ');
  const m = /^((?:vt|kt|st|mt)\s?\d+|tie \d+)\s+(.+)$/i.exec(s);
  return m ? `${m[2]} (${m[1]})` : s || 'Weather camera';
};

const digitraffic = async () => {
  // Fintraffic asks API users to name themselves in this header
  const body = await request('https://tie.digitraffic.fi/api/weathercam/v1/stations', 'json', 40000,
    { headers: { 'Digitraffic-User': 'SUHILMANartz-monitor' } });
  return (body.features || []).map((f) => {
    const p = f.properties || {};
    if (p.collectionStatus && p.collectionStatus !== 'GATHERING') return null;
    const [lng, lat] = (f.geometry && f.geometry.coordinates) || [];
    const images = (p.presets || [])
      .filter((v) => v.inCollection !== false && /^[A-Za-z0-9]+$/.test(v.id || ''))
      .map((v) => `https://weathercam.digitraffic.fi/${v.id}.jpg`);
    return camera({ id: `fi:${p.id || f.id}`, lat: num(lat), lng: num(lng), name: finnishName(p.name), country: 'Finland', images });
  });
};

const caltrans = async () => {
  const districts = Array.from({ length: 12 }, (_, i) => i + 1);
  const results = await Promise.allSettled(districts.map((d) =>
    request(`https://cwwp2.dot.ca.gov/data/d${d}/cctv/cctvStatusD${String(d).padStart(2, '0')}.json`, 'json', 60000)));
  if (results.every((r) => r.status === 'rejected')) throw results[0].reason;
  return results.flatMap((r, i) => (r.status === 'fulfilled' ? (r.value.data || []) : []).map(({ cctv: c }) => {
    if (!c || c.inService !== 'true') return null;
    const loc = c.location || {};
    const img = c.imageData || {};
    const hls = https(img.streamingVideoURL);
    return camera({
      id: `caltrans:d${districts[i]}-${c.index}`, lat: num(loc.latitude), lng: num(loc.longitude),
      name: loc.locationName || 'Caltrans camera', city: loc.nearbyPlace || loc.county || '',
      region: 'California', country: 'United States',
      hls: /\.m3u8(\?|$)/.test(hls) ? hls : '', images: [https(img.static && img.static.currentImageURL)],
    });
  }));
};

const hongKong = async () => {
  const xml = await request('https://static.data.gov.hk/td/traffic-snapshot-images/code/Traffic_Camera_Locations_En.xml', 'text', 40000);
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  return [...doc.getElementsByTagName('image')].map((n) => {
    const t = (tag) => (n.getElementsByTagName(tag)[0] || {}).textContent || '';
    return camera({
      id: `hk:${t('key').trim()}`, lat: num(t('latitude')), lng: num(t('longitude')),
      name: t('description').replace(/\s*\[[^\]]*\]\s*$/, '').trim() || 'Traffic camera',
      city: t('district').trim(), region: t('region').trim(), country: 'Hong Kong',
      images: [https(t('url'))],
    });
  });
};

// every answer carries the newest image URL of each camera; the URLs change each minute
const SG_API = 'https://api.data.gov.sg/v1/transport/traffic-images';
const sgCameras = async () => {
  const body = await request(SG_API, 'json', 30000);
  return (body.items && body.items[0] && body.items[0].cameras) || [];
};
let sgMemo = null;
const sgImage = async (id) => {
  if (!sgMemo || Date.now() - sgMemo.at > 50000) {
    sgMemo = { at: Date.now(), p: sgCameras() };
    sgMemo.p.catch(() => { sgMemo = null; });
  }
  const hit = (await sgMemo.p).find((c) => String(c.camera_id) === id);
  return hit ? https(hit.image) : '';
};

const singapore = async () => (await sgCameras()).map((c) => {
  const id = String(c.camera_id);
  const loc = c.location || {};
  return camera({
    id: `sg:${id}`, lat: num(loc.latitude), lng: num(loc.longitude), name: `Traffic camera ${id}`,
    city: 'Singapore', country: 'Singapore', images: [https(c.image)], lookup: () => sgImage(id),
  });
});

const IOWA = 'https://services.arcgis.com/8lRhdTsQyJpO52F1/arcgis/rest/services/Traffic_Cameras_View/FeatureServer/0/query';
// REGION is a metro area ("Des Moines", "Quad Cities") or an internal group: "District 3",
// "RWIS Cameras", "WWD", "RA80EB44 Parking Only: ..."; only the place names are shown
const IOWA_PLACE = (r) => /^[A-Za-z][A-Za-z /.-]*$/.test(r) && /[a-z]/.test(r) && !/camera/i.test(r);
const iowa = async () => {
  const out = [];
  for (let page = 0; page < 5; page += 1) {
    const q = new URLSearchParams({
      where: '1=1', outFields: 'FID,COMMON_ID,Desc_,ImageURL,VideoURL,REGION', f: 'geojson',
      resultRecordCount: '2000', resultOffset: String(page * 2000),
    });
    const body = await request(`${IOWA}?${q}`, 'json', 40000);
    out.push(...(body.features || []));
    if (!(body.properties && body.properties.exceededTransferLimit)) break;
  }
  return out.map((f, i) => {
    const p = f.properties || {};
    const [lng, lat] = (f.geometry && f.geometry.coordinates) || [];
    const hls = https(p.VideoURL);
    const region = String(p.REGION || '').trim();
    return camera({
      id: `iowa:${f.id ?? p.FID ?? p.COMMON_ID ?? i}`, lat: num(lat), lng: num(lng), name: (p.Desc_ || 'Iowa DOT camera').trim(),
      city: IOWA_PLACE(region) ? region : '', region: 'Iowa', country: 'United States',
      hls: /\.m3u8(\?|$)/.test(hls) ? hls : '', images: [https(p.ImageURL)],
    });
  });
};

const austin = async () => {
  const q = new URLSearchParams({
    $select: 'camera_id,location_name,screenshot_address,location', camera_status: 'TURNED_ON', $limit: '5000',
  });
  const list = await request(`https://data.austintexas.gov/resource/b4k4-adkb.json?${q}`, 'json', 40000);
  return list.map((c) => {
    const [lng, lat] = (c.location && c.location.coordinates) || [];
    return camera({
      id: `austin:${c.camera_id}`, lat: num(lat), lng: num(lng), name: titleCase(c.location_name || 'Traffic camera'),
      city: 'Austin', region: 'Texas', country: 'United States', images: [https(c.screenshot_address)],
    });
  });
};

const PROVIDERS = [tfl, digitraffic, caltrans, hongKong, singapore, iowa, austin];
export const OFFICIAL_FEEDS = PROVIDERS.length;

/**
 * Loads every provider at once. Resolves with { cams, failed }: the cameras that
 * came back, and how many providers did not answer. Rejects only if none did.
 */
export const loadOfficialCctv = async () => {
  const results = await Promise.allSettled(PROVIDERS.map((load) => load()));
  if (results.every((r) => r.status === 'rejected')) throw results[0].reason;
  // ids key the popup's camera lookup, so a repeated one would open the wrong camera
  const seen = new Set();
  const cams = results.flatMap((r) => (r.status === 'fulfilled' ? r.value : [])).filter((c) => {
    if (!c || !valid(c) || seen.has(c.id)) return false;
    seen.add(c.id);
    return true;
  });
  return { cams, failed: results.filter((r) => r.status === 'rejected').length };
};
