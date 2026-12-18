// Smoke test: runs the Worker in-process under Node 24 against the live upstreams.
// Usage (from the repo root): node workers/monitor-proxy/test/smoke.mjs
// Optional: OPENSKY_CLIENT_ID / OPENSKY_CLIENT_SECRET / CF_RADAR_TOKEN in the
// environment are passed through to the Worker.
import { gzipSync } from 'node:zlib';
import worker from '../src/index.js';

const ORIGIN = 'http://localhost:3000';
const env = { ALLOWED_ORIGINS: ORIGIN };
for (const k of ['OPENSKY_CLIENT_ID', 'OPENSKY_CLIENT_SECRET', 'CF_RADAR_TOKEN']) {
  if (process.env[k]) env[k] = process.env[k];
}
const ctx = { waitUntil() {} };

const ENDPOINTS = ['/health', '/flights', '/fires', '/c2', '/gdelt', '/malware', '/attacks', '/cctv'];
const ROW_KEYS = ['states', 'fires', 'servers', 'events', 'origins', 'cameras', 'endpoints'];
// Expected statuses; /attacks is 501 unless CF_RADAR_TOKEN is set.
const EXPECT = { '/attacks': env.CF_RADAR_TOKEN ? 200 : 501 };

let failures = 0;
const check = (ok, label) => {
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${label}`);
  if (!ok) failures++;
};

async function call(path, origin = ORIGIN, method = 'GET') {
  const headers = origin ? { Origin: origin } : {};
  const t0 = performance.now();
  const cpu0 = process.cpuUsage();
  const res = await worker.fetch(new Request(`http://x${path}`, { method, headers }), env, ctx);
  const text = method === 'OPTIONS' ? '' : await res.text();
  const cpu = process.cpuUsage(cpu0);
  return {
    res,
    text,
    ms: Math.round(performance.now() - t0),
    cpuMs: Math.round((cpu.user + cpu.system) / 1000),
  };
}

const kb = (n) => `${(n / 1024).toFixed(1)} KB`;

for (const path of ENDPOINTS) {
  const { res, text, ms, cpuMs } = await call(path);
  let body = {};
  try {
    body = JSON.parse(text);
  } catch {
    // reported below
  }
  const key = ROW_KEYS.find((k) => Array.isArray(body[k]));
  const rows = key ? body[key] : [];
  const bytes = Buffer.byteLength(text);
  console.log(`\n${path}`);
  console.log(`  status        ${res.status}  (${ms} ms wall, ~${cpuMs} ms CPU in Node)`);
  console.log(`  x-cache       ${res.headers.get('X-Cache') ?? '-'}`);
  console.log(`  cache-control ${res.headers.get('Cache-Control')}`);
  console.log(`  content-type  ${res.headers.get('Content-Type')}`);
  console.log(`  ACAO          ${res.headers.get('Access-Control-Allow-Origin') ?? '(none)'}`);
  console.log(`  size          ${kb(bytes)} raw, ${kb(gzipSync(text).length)} gzip`);
  if (body.error) console.log(`  error         ${body.error}`);
  if (key) console.log(`  rows          ${rows.length} (${key})`);
  const extras = Object.keys(body).filter((k) => !['time', 'source', key].includes(k));
  if (body.source) console.log(`  source        ${body.source}`);
  if (body.time) console.log(`  time          ${new Date(body.time).toISOString()}`);
  if (extras.length) console.log(`  other keys    ${extras.map((k) => `${k}=${JSON.stringify(body[k])}`).join(' ')}`);
  if (rows.length) console.log(`  sample        ${JSON.stringify(rows[0])}`);
  check(res.status === (EXPECT[path] ?? 200), `status ${EXPECT[path] ?? 200}`);
  check(res.headers.get('Access-Control-Allow-Origin') === ORIGIN, 'ACAO echoes allowed origin');
  check(res.headers.get('Content-Type') === 'application/json', 'Content-Type application/json');
  if (res.status === 200 && path !== '/health') {
    check(rows.length > 0, 'has rows');
    check(typeof body.time === 'number' && typeof body.source === 'string', 'time + source');
  }
}

console.log('\nsecond /fires call (should be served from cache, no upstream fetch)');
{
  const { res, ms } = await call('/fires');
  console.log(`  status ${res.status}, x-cache ${res.headers.get('X-Cache')}, ${ms} ms, ${res.headers.get('Cache-Control')}`);
  check(res.headers.get('X-Cache') === 'HIT', 'cache hit');
}

console.log('\ndisallowed origin');
{
  const { res } = await call('/c2', 'https://evil.example');
  console.log(`  status ${res.status}, ACAO ${res.headers.get('Access-Control-Allow-Origin') ?? '(none)'}`);
  check(!res.headers.has('Access-Control-Allow-Origin'), 'no ACAO header');
}

console.log('\nno Origin header');
{
  const { res } = await call('/health', null);
  check(!res.headers.has('Access-Control-Allow-Origin'), 'no ACAO header');
}

console.log('\nOPTIONS preflight');
{
  const { res } = await call('/flights', ORIGIN, 'OPTIONS');
  console.log(`  status ${res.status}, ACAO ${res.headers.get('Access-Control-Allow-Origin')}, methods ${res.headers.get('Access-Control-Allow-Methods')}`);
  check(res.status === 204 && res.headers.get('Access-Control-Allow-Origin') === ORIGIN, '204 with ACAO');
}

console.log('\nPOST /flights');
{
  const { res } = await call('/flights', ORIGIN, 'POST');
  check(res.status === 405, `405 (got ${res.status})`);
}

for (const p of ['/nope', '/', '/flights/', '/https://example.com']) {
  const { res, text } = await call(p);
  console.log(`\n${p}`);
  console.log(`  status ${res.status} ${text}`);
  check(res.status === 404, '404');
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exitCode = failures ? 1 : 0;
