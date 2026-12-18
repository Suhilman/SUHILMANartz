# monitor-proxy

A small Cloudflare Worker that fetches a fixed set of public data feeds, trims them
into lean JSON and serves them with CORS headers to the Global Monitor page on
GitHub Pages. The upstreams send no CORS headers, so the browser cannot call them
directly. Plain JavaScript (ES modules), no npm dependencies.

It never proxies arbitrary URLs: only the routes below exist, everything else is 404.

## Endpoints

Every data response is `application/json` with
`Cache-Control: public, max-age=<seconds left in the window>` and a body of

```js
{ time: <ms epoch of the upstream fetch>, source: "<attribution>", stale?: true, ...payload }
```

| Route | Refresh | Upstream | Payload |
| --- | --- | --- | --- |
| `/flights` | 60 s | [OpenSky Network](https://opensky-network.org) `states/all?extended=1` + [adsb.fi](https://adsb.fi) `/api/v2/mil`; if OpenSky fails, a few 250 nm circles from [adsb.lol](https://adsb.lol) (`FALLBACK_POINTS`, default Jakarta, Singapore, Bali, Medan) | `{ states: [[hex, callsign, lon, lat, altMeters, trackDeg, speedMs, onGround0or1, category, mil0or1, type]] }` |
| `/fires` | 30 min | [NASA FIRMS](https://firms.modaps.eosdis.nasa.gov) MODIS C6.1 global 24 h CSV | `{ fires: [[lon, lat, frp, confidence, day1orNight0, acqEpochMs]] }` |
| `/c2` | 60 min | [abuse.ch Feodo Tracker](https://feodotracker.abuse.ch) IP blocklist | `{ servers: [{ ip, port, malware, status, as, country, firstSeen, lastOnline, lon, lat }] }` |
| `/gdelt` | 15 min | [GDELT 2.0](https://www.gdeltproject.org) event export (latest 4 × 15-min files) | `{ files, events: [[lon, lat, rootCode, goldstein, numMentions, placeName, actor1, actor2, sourceUrl, dateAddedEpochMs]] }` |
| `/malware` | 6 h | [C2IntelFeeds](https://github.com/drb-ra/C2IntelFeeds) `IPC2s-30day.csv`, geolocated with [ip-api.com](https://ip-api.com) batch | `{ servers: [{ ip, family, country, city, as, lon, lat }] }` |
| `/attacks` | 30 min | [Cloudflare Radar](https://radar.cloudflare.com) layer-7 attack origins, last 24 h (optional) | `{ origins: [{ country, name, share, lon, lat }] }` |
| `/ships` | 2 min | [aisstream.io](https://aisstream.io) AIS WebSocket, listened to for 8 s per refresh and merged into a 30-min fleet (optional, needs `AISSTREAM_KEY`) | `{ heard, ships: [[mmsi, name, lon, lat, cogDeg, sogKnots, headingDeg, navStatus, seenMs]] }` |
| `/cctv` | 4 h | [osirisai.live](https://osirisai.live) public CCTV directory (`/api/cctv`) | `{ upstreamTime, sources: [name], cameras: [[id, lon, lat, name, city, country, sourceIndex, streamType, streamUrl, feedUrl, externalUrl]] }` |
| `/health` | no cache | none | `{ ok, time, endpoints: [{ path, maxAge, source }], upstreams }` |

Details:

- **`/flights`**: lon/lat rounded to 3 decimals, altitude (m) and speed (m/s) to integers,
  track to whole degrees. `category` uses OpenSky's numeric scale (0-20); adsb.fi's
  `A0`-`C5` codes are mapped onto it. Rows from the military feed have `mil = 1`, carry the
  ICAO type code in `type`, and replace OpenSky rows with the same hex. No registration,
  owner/operator or other person-identifying field is included. If only one of the two
  upstreams fails, the response lists it in `degraded: ["opensky: HTTP 429"]` and, when
  its last good rows are under 5 min old, reuses them and sets `stale: true`.
- **`/fires`**: rows with confidence below 30 are dropped. `frp` (fire radiative power,
  MW) has 1 decimal.
- **`/c2`** and **`/attacks`**: the upstreams have no coordinates, so points sit on the
  country centroid from `src/countries.js`. `/c2` adds a stable jitter of up to ±1.5°
  derived from a hash of the IP, so points do not stack and do not move between refreshes.
  Entries with an unknown country are counted in `unplaced`.
- **`/gdelt`**: only rows with coordinates and QuadClass 3/4 (verbal or material conflict)
  or root code 14 (protest), 18, 19, 20. Deduplicated by location (2 decimals) + root code
  + actor pair, keeping the most mentioned, then capped at 3000 rows by mentions.
  `sourceUrl` is kept only when it is `https://`, otherwise `""`. `files` says how many of
  the 4 export files were available. The GEO 2.0 API is gone, so the Worker unzips the raw
  export in plain JS (`DecompressionStream('deflate-raw')`).
- **`/malware`**: up to 10 ip-api batches of 100 IPs per refresh (1 s apart), stopping
  early if ip-api's `X-Rl` header says the per-minute allowance is nearly used. IPs that
  could not be geolocated are counted in `unplaced`. `family` comes from the feed's `ioc`
  column (for example `Possible Cobaltstrike C2 IP` becomes `Cobaltstrike`).
- **`/cctv`**: camera coordinates rounded to 5 decimals, text fields capped, source names
  sent once in `sources` and referenced by index. Only `http(s)://` URLs and the API's own
  `/api/cctv/...` paths are kept (the page resolves those against osirisai.live). The page
  reads `frame?id=` and `proxy?url=` straight from osirisai.live as image/video sources,
  and calls `resolve` / `stream-status` directly, so those need no route here. osirisai.live
  sits behind a Cloudflare managed challenge; if it challenges the Worker, `/cctv` answers
  502 with that reason instead of trying to get around it.
- **`/attacks`**: returns `501 {"error":"not configured"}` unless the `CF_RADAR_TOKEN`
  secret is set. `share` is the percentage of layer-7 attack traffic from that country.

## Behaviour

- **One upstream refresh per window.** Responses are cached in `caches.default` and in
  module memory. Concurrent cache misses share one upstream fetch. GDELT export files never
  change once published, so each refresh normally downloads only the newest one.
- **Failures.** If a refresh fails, the last good copy is served with `stale: true`
  (`X-Cache: STALE`), otherwise `502 {"error": "..."}`. A failed route is not retried
  for `min(window, 5 min)`. On HTTP 429, OpenSky's `X-Rate-Limit-Retry-After-Seconds` and
  ip-api's `X-Ttl` are honoured before the next attempt.
- **Honest client.** Every upstream request sends
  `User-Agent: SUHILMANartz-monitor/1.0 (+https://suhilman.github.io/SUHILMANartz)`.
  No header spoofing, forwarded-for headers or identity rotation.
- **CORS.** `Access-Control-Allow-Origin` is echoed only for origins listed in
  `ALLOWED_ORIGINS` (comma-separated, exact match; default
  `https://suhilman.github.io,http://localhost:3000`). `OPTIONS` preflight is answered;
  only `GET` is allowed (`405` otherwise).
- `X-Cache: HIT | MISS | STALE` is set on data responses for debugging.

## Licences and attribution

Show the `source` string near the map. Upstream terms (check them before any change of use):

| Feed | Terms |
| --- | --- |
| OpenSky Network | Free for research and non-commercial use; credit "The OpenSky Network". |
| adsb.fi | Personal, non-commercial use only; credit adsb.fi with a link to adsb.fi. |
| NASA FIRMS | NASA open data; acknowledge "NASA FIRMS". |
| abuse.ch Feodo Tracker | CC0. |
| GDELT 2.0 | Free and open; cite the GDELT Project. |
| C2IntelFeeds | CC BY-NC-SA 4.0 (attribution, non-commercial, share-alike). |
| ip-api.com | Free endpoint is for non-commercial use only and HTTP only. |
| Cloudflare Radar | CC BY-NC 4.0. |
| osirisai.live CCTV | No published terms; the cameras themselves are public feeds of their listed operators. Ask osirisai.live before relying on it. |

## Deploy

```sh
cd workers/monitor-proxy
npx wrangler login
npx wrangler deploy

# optional: an OpenSky account (free at opensky-network.org) raises the anonymous quota
npx wrangler secret put OPENSKY_CLIENT_ID
npx wrangler secret put OPENSKY_CLIENT_SECRET
npx wrangler secret put AISSTREAM_KEY     # optional: live ships (free key at aisstream.io)

# optional: enables /attacks (API token with Account > Radar > Read)
npx wrangler secret put CF_RADAR_TOKEN
```

Edit `ALLOWED_ORIGINS` in `wrangler.toml` if the site moves.

`wrangler deploy` prints the URL, `https://suhilmanartz-monitor-proxy.<account>.workers.dev`.
Put it in the site's `REACT_APP_MONITOR_PROXY` env var at build time (for example in
`.env.production` or the GitHub Actions build step); Create React App bakes it into the
bundle, so rebuild after changing it.

## Limits to know about

- **OpenSky quota.** A global `states/all` call costs 4 credits. Anonymous clients get 400
  credits a day (about 100 calls), registered accounts 4,000 (about 1,000 calls), active
  feeders 8,000. A 60 s window needs up to 1,440 calls a day per data centre, so the
  anonymous quota runs out after roughly 100 minutes. After that `/flights` serves the
  adsb.fi military feed only (with `degraded`) until OpenSky's retry-after passes. The
  last `X-Rate-Limit-Remaining` value is shown on `/health`.
- **Cache scope.** The Cache API is per data centre, and it has historically been a no-op
  on `*.workers.dev` hostnames. The in-memory cache still limits refreshes per isolate,
  but several isolates or data centres can each refresh. Routing the Worker through a
  custom domain makes the Cache API effective.
- **CPU time.** A cache miss on `/flights`, `/gdelt` or `/fires` parses hundreds of KB.
  In Node that took about 15-60 ms of CPU, which can exceed the Workers Free plan's 10 ms
  per request (error 1102). Cache hits are cheap. If misses fail with 1102, use the Workers
  Paid plan.

## Smoke test

Runs the Worker in-process under Node 24 against the live upstreams:

```sh
node workers/monitor-proxy/test/smoke.mjs
```

It prints status, row count, size, a sample row and the CORS header per route, and checks
that a disallowed origin gets no `Access-Control-Allow-Origin`, `OPTIONS` works, `POST`
is 405 and unknown paths are 404. `OPENSKY_CLIENT_ID`, `OPENSKY_CLIENT_SECRET` and
`CF_RADAR_TOKEN` from the environment are passed through if set.

`src/countries.js` (ISO2 to `[lon, lat]`) was generated from Google's
[canonical countries list](https://developers.google.com/public-data/docs/canonical/countries_csv);
regenerate it rather than editing it by hand.
