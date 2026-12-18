/* Wind particles drawn on a canvas laid over the map. Particles live in lon/lat,
   are advected through a bilinear-interpolated u/v grid, and are projected with
   the map's own projection every frame, so they follow the globe and 2D map. */

export const WIND_COLORS = [
  [3, '#3b82f6'],
  [6, '#22d3ee'],
  [9, '#34d399'],
  [12, '#facc15'],
  [16, '#fb923c'],
  [Infinity, '#f43f5e'],
];

const D2R = Math.PI / 180;

export const createWindParticles = (map, canvas) => {
  const ctx = canvas.getContext('2d');
  let field = null;
  let raf = 0;
  let running = false;
  let moving = false;
  let dpr = 1;
  let w = 0;
  let h = 0;
  let count = 0;
  let lon;
  let lat;
  let age;
  let sx;
  let sy;
  const MAX_AGE = 90;

  const isGlobe = () => {
    try {
      const p = map.getProjection && map.getProjection();
      return !!p && p.type === 'globe';
    } catch {
      return false;
    }
  };

  const sample = (x, y) => {
    const f = field;
    const fy = (y - f.lat0) / f.dLat;
    if (fy < 0 || fy > f.nLat - 1) return null;
    let fx = ((((x - f.lon0) % 360) + 360) % 360) / f.dLon;
    const x0 = Math.floor(fx) % f.nLon;
    const x1 = (x0 + 1) % f.nLon;
    fx -= Math.floor(fx);
    const y0 = Math.min(Math.floor(fy), f.nLat - 2);
    const ty = fy - y0;
    const i00 = y0 * f.nLon + x0;
    const i10 = y0 * f.nLon + x1;
    const i01 = (y0 + 1) * f.nLon + x0;
    const i11 = (y0 + 1) * f.nLon + x1;
    const lerp = (arr) =>
      (arr[i00] * (1 - fx) + arr[i10] * fx) * (1 - ty) + (arr[i01] * (1 - fx) + arr[i11] * fx) * ty;
    return [lerp(f.u), lerp(f.v)];
  };

  // is a lon/lat on the visible face of the globe?
  const facing = (x, y, c) => {
    const p1 = y * D2R;
    const p2 = c.lat * D2R;
    return Math.sin(p1) * Math.sin(p2) + Math.cos(p1) * Math.cos(p2) * Math.cos((x - c.lng) * D2R) > 0.12;
  };

  const spawn = (i) => {
    for (let tries = 0; tries < 6; tries++) {
      const px = Math.random() * w;
      const py = Math.random() * h;
      const ll = map.unproject([px, py]);
      if (!ll || !Number.isFinite(ll.lng) || !Number.isFinite(ll.lat)) continue;
      const back = map.project(ll);
      // off-globe pixels unproject to the horizon; the round trip catches them
      if (Math.abs(back.x - px) > 1.5 || Math.abs(back.y - py) > 1.5) continue;
      if (ll.lat < field.lat0 || ll.lat > field.lat0 + (field.nLat - 1) * field.dLat) continue;
      lon[i] = ll.lng;
      lat[i] = ll.lat;
      age[i] = Math.floor(Math.random() * MAX_AGE);
      sx[i] = px;
      sy[i] = py;
      return;
    }
    age[i] = MAX_AGE; // try again next frame
  };

  const resize = () => {
    const el = map.getCanvas();
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = el.clientWidth;
    h = el.clientHeight;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    const next = Math.round(Math.min(2400, Math.max(600, (w * h) / 560)));
    if (next !== count) {
      count = next;
      lon = new Float32Array(count);
      lat = new Float32Array(count);
      age = new Uint8Array(count);
      sx = new Float32Array(count);
      sy = new Float32Array(count);
      if (field) for (let i = 0; i < count; i++) spawn(i);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };

  const clear = () => ctx.clearRect(0, 0, w, h);

  const frame = () => {
    raf = requestAnimationFrame(frame);
    if (!field || moving || document.hidden) return;

    // fade the previous frame to leave trails
    ctx.globalCompositeOperation = 'destination-in';
    ctx.fillStyle = 'rgba(0, 0, 0, 0.92)';
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'source-over';

    const zoom = map.getZoom();
    const step = 0.09 / Math.pow(2, zoom);
    const globe = isGlobe();
    const c = map.getCenter();
    const buckets = WIND_COLORS.map(() => []);

    for (let i = 0; i < count; i++) {
      if (age[i] >= MAX_AGE) { spawn(i); continue; }
      const uv = sample(lon[i], lat[i]);
      if (!uv) { age[i] = MAX_AGE; continue; }
      const speed = Math.hypot(uv[0], uv[1]);
      const nx = lon[i] + (uv[0] * step) / Math.max(Math.cos(lat[i] * D2R), 0.2);
      const ny = lat[i] + uv[1] * step;
      if (globe && !facing(nx, ny, c)) { age[i] = MAX_AGE; continue; }
      const p = map.project([nx, ny]);
      const dx = p.x - sx[i];
      const dy = p.y - sy[i];
      if (dx * dx + dy * dy < 900 && p.x >= 0 && p.y >= 0 && p.x <= w && p.y <= h) {
        let b = 0;
        while (speed > WIND_COLORS[b][0]) b++;
        buckets[b].push(sx[i], sy[i], p.x, p.y);
      } else {
        age[i] = MAX_AGE;
      }
      lon[i] = nx;
      lat[i] = ny;
      sx[i] = p.x;
      sy[i] = p.y;
      age[i] += 1;
    }

    ctx.lineWidth = 1.1;
    ctx.lineCap = 'round';
    ctx.globalAlpha = 0.85;
    buckets.forEach((segs, b) => {
      if (!segs.length) return;
      ctx.strokeStyle = WIND_COLORS[b][1];
      ctx.beginPath();
      for (let k = 0; k < segs.length; k += 4) {
        ctx.moveTo(segs[k], segs[k + 1]);
        ctx.lineTo(segs[k + 2], segs[k + 3]);
      }
      ctx.stroke();
    });
    ctx.globalAlpha = 1;
  };

  const respawnAll = () => {
    if (!field) return;
    for (let i = 0; i < count; i++) spawn(i);
  };
  const onMoveStart = () => { moving = true; clear(); };
  const onMoveEnd = () => { moving = false; clear(); respawnAll(); };
  const onResize = () => { resize(); clear(); respawnAll(); };

  map.on('movestart', onMoveStart);
  map.on('moveend', onMoveEnd);
  map.on('resize', onResize);
  resize();

  return {
    setField(next) {
      field = next;
      clear();
      respawnAll();
    },
    start() {
      if (running) return;
      running = true;
      canvas.style.display = 'block';
      clear();
      respawnAll();
      raf = requestAnimationFrame(frame);
    },
    stop() {
      running = false;
      cancelAnimationFrame(raf);
      clear();
      canvas.style.display = 'none';
    },
    destroy() {
      this.stop();
      map.off('movestart', onMoveStart);
      map.off('moveend', onMoveEnd);
      map.off('resize', onResize);
    },
  };
};
