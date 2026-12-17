/* Satellites lifted off the globe.

   MapLibre's own layers draw on the planet's surface. This custom WebGL layer takes the
   globe matrix MapLibre hands every custom layer (it maps a unit-sphere planet to clip
   space), places each satellite at 1 + height / Earth radius, and hides the ones the
   planet stands in front of with a ray-sphere test.

   Height is compressed by default: at true scale GPS sits three Earth radii out and GEO
   five and a half, so most of the catalogue ends up behind the camera at any zoom that
   still shows the ground. A square-root curve maps 150-36,000 km onto 600-2,500 km,
   which keeps LEO, MEO and GEO apart and all in view (OSIRIS draws its satellites the
   same way). Popups always give the real altitude, and setTrueScale(true) switches to
   real distances.

   On the flat map, past zoom 7, and while the globe eases into mercator, it draws
   nothing and reports the switch so the flat circle layers can take over. */

import { SAT_GROUPS } from './sources';

const R_KM = 6371.0088;
const FLOAT_MAX_ZOOM = 7; // past this the view is about the ground, not the sky above it
const LOW_KM = 150;
const HIGH_KM = 36000;
const FLOOR_KM = 600;
const CEILING_KM = 2500;
const displayKm = (altKm, real) => {
  if (real) return altKm;
  const a = Math.min(Math.max(altKm, LOW_KM), HIGH_KM);
  const t = (Math.sqrt(a) - Math.sqrt(LOW_KM)) / (Math.sqrt(HIGH_KM) - Math.sqrt(LOW_KM));
  return FLOOR_KM + (CEILING_KM - FLOOR_KM) * t;
};
const DEG = Math.PI / 180;
const STRIDE = 12; // prev xyz, now xyz, rgba, size, kind
const SEG = 11; // a xyz, b xyz, side, rgba

const hexRgb = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};
const RANK = Object.fromEntries(SAT_GROUPS.map((g, i) => [g.key, i]));
const RGB = Object.fromEntries(SAT_GROUPS.map((g) => [g.key, hexRgb(g.color)]));
const GREY = hexRgb('#94a3b8');
const GOLD = hexRgb('#ffd166');
const sizeOf = (g) => (g === 'stations' ? 13 : g === 'starlink' ? 2.4 : 4.6);
const alphaOf = (g) => (g === 'starlink' ? 0.72 : 0.95);

const toSphere = (lon, lat, altKm, out, o) => {
  const s = 1 + Math.max(0, altKm) / R_KM;
  const la = lat * DEG;
  const lo = lon * DEG;
  const c = Math.cos(la) * s;
  out[o] = Math.sin(lo) * c;
  out[o + 1] = Math.sin(la) * s;
  out[o + 2] = Math.cos(lo) * c;
};

const invert4 = (a) => {
  const [a00, a01, a02, a03, a10, a11, a12, a13, a20, a21, a22, a23, a30, a31, a32, a33] = a;
  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;
  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!det) return null;
  det = 1 / det;
  return [
    (a11 * b11 - a12 * b10 + a13 * b09) * det, (a02 * b10 - a01 * b11 - a03 * b09) * det,
    (a31 * b05 - a32 * b04 + a33 * b03) * det, (a22 * b04 - a21 * b05 - a23 * b03) * det,
    (a12 * b08 - a10 * b11 - a13 * b07) * det, (a00 * b11 - a02 * b08 + a03 * b07) * det,
    (a32 * b02 - a30 * b05 - a33 * b01) * det, (a20 * b05 - a22 * b02 + a23 * b01) * det,
    (a10 * b10 - a11 * b08 + a13 * b06) * det, (a01 * b08 - a00 * b10 - a03 * b06) * det,
    (a30 * b04 - a31 * b02 + a33 * b00) * det, (a21 * b02 - a20 * b04 - a23 * b00) * det,
    (a11 * b07 - a10 * b09 - a12 * b06) * det, (a00 * b09 - a01 * b07 + a02 * b06) * det,
    (a31 * b01 - a30 * b03 - a32 * b00) * det, (a20 * b03 - a21 * b01 + a22 * b00) * det,
  ];
};

// The point MapLibre's matrix measures from at high zoom (zero = planet centre), see globeTileOrigin().
const originOf = (o) => {
  if (!o || o[3] < 0.5) return [0, 0, 0];
  const t = o[2];
  const denom = t * t + 1;
  const cosLat = (2 * t) / denom;
  return [o[0] * cosLat, (t * t - 1) / denom, o[1] * cosLat];
};

// Does the planet (unit sphere) stand between the camera and p?
const OCCLUDED_GLSL = `
bool occluded(vec3 p) {
  vec3 d = p - u_cam;
  float a = dot(d, d);
  float b = 2.0 * dot(u_cam, d);
  float c = dot(u_cam, u_cam) - 1.0;
  float disc = b * b - 4.0 * a * c;
  if (disc <= 0.0) return false;
  float t = (-b - sqrt(disc)) / (2.0 * a);
  return t > 0.0 && t < 0.9995;
}`;
const occluded = (cam, x, y, z) => {
  const dx = x - cam[0];
  const dy = y - cam[1];
  const dz = z - cam[2];
  const a = dx * dx + dy * dy + dz * dz;
  const b = 2 * (cam[0] * dx + cam[1] * dy + cam[2] * dz);
  const c = cam[0] * cam[0] + cam[1] * cam[1] + cam[2] * cam[2] - 1;
  const disc = b * b - 4 * a * c;
  if (disc <= 0) return false;
  const t = (-b - Math.sqrt(disc)) / (2 * a);
  return t > 0 && t < 0.9995;
};

const POINT_VS = `#version 300 es
precision highp float;
uniform mat4 u_matrix;
uniform vec3 u_origin;
uniform vec3 u_cam;
uniform float u_t;
uniform float u_scale;
in vec3 a_prev;
in vec3 a_pos;
in vec4 a_color;
in vec2 a_style;
out vec4 v_color;
out float v_kind;
${OCCLUDED_GLSL}
void main() {
  vec3 p = mix(a_prev, a_pos, u_t);
  vec4 clip = u_matrix * vec4(p - u_origin, 1.0);
  if (clip.w <= 0.0 || occluded(p)) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 1.0;
    v_color = vec4(0.0);
    v_kind = 0.0;
    return;
  }
  gl_Position = vec4(clip.xy, 0.0, clip.w);
  gl_PointSize = a_style.x * u_scale;
  v_color = a_color;
  v_kind = a_style.y;
}`;

const POINT_FS = `#version 300 es
precision mediump float;
in vec4 v_color;
in float v_kind;
out vec4 fragColor;
void main() {
  float d = length(gl_PointCoord * 2.0 - 1.0);
  if (d > 1.0) discard;
  float a;
  if (v_kind > 1.5) {
    a = 1.0 - smoothstep(0.05, 0.14, abs(d - 0.82));
  } else if (v_kind > 0.5) {
    float core = 1.0 - smoothstep(0.24, 0.36, d);
    float ring = 1.0 - smoothstep(0.05, 0.13, abs(d - 0.8));
    a = max(core, ring * 0.85);
  } else {
    float core = 1.0 - smoothstep(0.42, 0.68, d);
    a = max(core, (1.0 - d) * 0.35);
  }
  a *= v_color.a;
  fragColor = vec4(v_color.rgb * a, a);
}`;

const LINE_VS = `#version 300 es
precision highp float;
uniform mat4 u_matrix;
uniform vec3 u_origin;
uniform vec3 u_cam;
uniform vec2 u_viewport;
uniform float u_width;
in vec3 a_a;
in vec3 a_b;
in float a_side;
in vec4 a_color;
out vec4 v_color;
${OCCLUDED_GLSL}
void main() {
  vec4 ca = u_matrix * vec4(a_a - u_origin, 1.0);
  vec4 cb = u_matrix * vec4(a_b - u_origin, 1.0);
  if (ca.w <= 0.0 || cb.w <= 0.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    v_color = vec4(0.0);
    return;
  }
  vec2 na = ca.xy / ca.w;
  vec2 dir = (cb.xy / cb.w - na) * u_viewport;
  float len = length(dir);
  vec2 n = len > 1e-5 ? vec2(-dir.y, dir.x) / len : vec2(0.0);
  gl_Position = vec4(na + n * a_side * u_width / u_viewport, 0.0, 1.0);
  v_color = occluded(a_a) ? vec4(0.0) : a_color;
}`;

const LINE_FS = `#version 300 es
precision mediump float;
in vec4 v_color;
out vec4 fragColor;
void main() {
  fragColor = vec4(v_color.rgb * v_color.a, v_color.a);
}`;

const compile = (gl, vs, fs) => {
  const make = (type, src) => {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh) || 'shader failed');
    return sh;
  };
  const prog = gl.createProgram();
  const v = make(gl.VERTEX_SHADER, vs);
  const f = make(gl.FRAGMENT_SHADER, fs);
  gl.attachShader(prog, v);
  gl.attachShader(prog, f);
  gl.linkProgram(prog);
  gl.deleteShader(v);
  gl.deleteShader(f);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) || 'link failed');
  const uni = {};
  const count = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < count; i++) {
    const { name } = gl.getActiveUniform(prog, i);
    uni[name] = gl.getUniformLocation(prog, name);
  }
  return { prog, uni };
};

const bindAttribs = (gl, prog, layout, stride) => {
  let off = 0;
  layout.forEach(([name, size]) => {
    const loc = gl.getAttribLocation(prog, name);
    if (loc >= 0) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride * 4, off * 4);
    }
    off += size;
  });
};

// two triangles per segment, widened in screen space by the vertex shader
const pushSegment = (out, a, b, colA, colB) => {
  const v = (p, q, side, col) => out.push(p[0], p[1], p[2], q[0], q[1], q[2], side, col[0], col[1], col[2], col[3]);
  v(a, b, 1, colA); v(a, b, -1, colA); v(b, a, -1, colB);
  v(a, b, -1, colA); v(b, a, 1, colB); v(b, a, -1, colB);
};

export const createSatOrbits = (map, { onMode } = {}) => {
  const st = {
    data: new Float32Array(0), count: 0, version: 0,
    props: [], index: new Map(), // `${g}:${id}` -> slot
    at: 0, interval: 1000,
    selected: null,
    track: new Float32Array(0), trackRaw: [], trackSplit: 0,
    enabled: true, floating: null, real: false,
    m: null, origin: [0, 0, 0], cam: [0, 0, 0], w: 0, h: 0,
    follow: null,
  };

  const labelBox = document.createElement('div');
  labelBox.className = 'gm-sat-labels';
  Object.assign(labelBox.style, { position: 'absolute', inset: '0', pointerEvents: 'none', overflow: 'hidden', zIndex: '2' });
  map.getCanvasContainer().appendChild(labelBox);
  const labels = new Map(); // slot key -> element

  const tNow = () => Math.min(1, Math.max(0, (performance.now() - st.at) / st.interval));
  const posAt = (slot, t, out) => {
    const o = slot * STRIDE;
    const d = st.data;
    out[0] = d[o] + (d[o + 3] - d[o]) * t;
    out[1] = d[o + 1] + (d[o + 4] - d[o + 1]) * t;
    out[2] = d[o + 2] + (d[o + 5] - d[o + 2]) * t;
    return out;
  };
  const toScreen = (x, y, z, out) => {
    const m = st.m;
    const px = x - st.origin[0];
    const py = y - st.origin[1];
    const pz = z - st.origin[2];
    const cw = m[3] * px + m[7] * py + m[11] * pz + m[15];
    if (cw <= 1e-9) return false;
    out[0] = ((m[0] * px + m[4] * py + m[8] * pz + m[12]) / cw + 1) * 0.5 * st.w;
    out[1] = (1 - (m[1] * px + m[5] * py + m[9] * pz + m[13]) / cw) * 0.5 * st.h;
    return true;
  };
  const visibleAt = (p, scr) => toScreen(p[0], p[1], p[2], scr) && !occluded(st.cam, p[0], p[1], p[2])
    && scr[0] > -40 && scr[1] > -40 && scr[0] < st.w + 40 && scr[1] < st.h + 40;

  const hideLabels = () => labels.forEach((el) => { el.style.display = 'none'; });

  const updateLabels = (t) => {
    const want = new Set();
    const p = [0, 0, 0];
    const scr = [0, 0];
    const place = (key, slot, text, color) => {
      want.add(key);
      let el = labels.get(key);
      if (!el) {
        el = document.createElement('div');
        Object.assign(el.style, {
          position: 'absolute', left: '0', top: '0', whiteSpace: 'nowrap', font: '600 10.5px/1.2 var(--font-mono, monospace)',
          textShadow: '0 0 3px #03060f, 0 0 2px #03060f, 0 0 1px #03060f', willChange: 'transform',
        });
        labelBox.appendChild(el);
        labels.set(key, el);
      }
      if (el.textContent !== text) el.textContent = text;
      el.style.color = color;
      if (visibleAt(posAt(slot, t, p), scr)) {
        el.style.display = '';
        el.style.transform = `translate(${scr[0].toFixed(1)}px, ${(scr[1] + 10).toFixed(1)}px) translateX(-50%)`;
      } else {
        el.style.display = 'none';
      }
    };
    st.props.forEach((pr, slot) => {
      if (pr.g === 'stations') place(`${pr.g}:${pr.id}`, slot, pr.n, '#ffd166');
    });
    const sel = st.selected && st.index.get(`${st.selected.g}:${st.selected.id}`);
    if (sel != null && st.props[sel].g !== 'stations') place('selected', sel, st.props[sel].n, '#f8fafc');
    labels.forEach((el, key) => {
      if (!want.has(key)) {
        el.remove();
        labels.delete(key);
      }
    });
  };

  const followPopup = (t) => {
    const f = st.follow;
    if (!f) return;
    const slot = st.index.get(f.key);
    if (slot == null) return;
    const sat = posAt(slot, t, [0, 0, 0]);
    const len = Math.hypot(sat[0], sat[1], sat[2]) || 1;
    const s = [0, 0];
    const g = [0, 0];
    if (!toScreen(sat[0], sat[1], sat[2], s) || !toScreen(sat[0] / len, sat[1] / len, sat[2] / len, g)) return;
    const dx = s[0] - g[0];
    const dy = s[1] - g[1];
    if (f.dx != null && Math.abs(f.dx - dx) < 0.5 && Math.abs(f.dy - dy) < 0.5) return;
    f.dx = dx;
    f.dy = dy;
    const c = 10 / Math.SQRT2;
    f.popup.setOffset({
      center: [dx, dy], top: [dx, dy + 10], bottom: [dx, dy - 10], left: [dx + 10, dy], right: [dx - 10, dy],
      'top-left': [dx + c, dy + c], 'top-right': [dx - c, dy + c], 'bottom-left': [dx + c, dy - c], 'bottom-right': [dx - c, dy - c],
    });
  };

  const setMode = (floating) => {
    if (floating === st.floating) return;
    st.floating = floating;
    if (!floating) {
      hideLabels();
      if (st.follow) {
        st.follow.popup.setOffset(10);
        st.follow.dx = null;
      }
    }
    // style changes are not allowed mid-render
    setTimeout(() => onMode && onMode(floating), 0);
  };

  const layer = () => {
    let gl = null;
    let pts = null;
    let lines = null;
    let ptBuf = null;
    let ptVao = null;
    let lineBuf = null;
    let lineVao = null;
    let uploaded = -1;
    let failed = false;

    return {
      id: 'sat-orbits',
      type: 'custom',
      renderingMode: '2d',
      onAdd(_map, context) {
        gl = context;
        try {
          pts = compile(gl, POINT_VS, POINT_FS);
          lines = compile(gl, LINE_VS, LINE_FS);
        } catch (err) {
          failed = true;
          console.warn('Floating satellites unavailable:', err.message); // eslint-disable-line no-console
          return;
        }
        ptBuf = gl.createBuffer();
        ptVao = gl.createVertexArray();
        gl.bindVertexArray(ptVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, ptBuf);
        bindAttribs(gl, pts.prog, [['a_prev', 3], ['a_pos', 3], ['a_color', 4], ['a_style', 2]], STRIDE);
        lineBuf = gl.createBuffer();
        lineVao = gl.createVertexArray();
        gl.bindVertexArray(lineVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, lineBuf);
        bindAttribs(gl, lines.prog, [['a_a', 3], ['a_b', 3], ['a_side', 1], ['a_color', 4]], SEG);
        gl.bindVertexArray(null);
      },
      onRemove() {
        if (!gl || failed) return;
        gl.deleteBuffer(ptBuf);
        gl.deleteBuffer(lineBuf);
        gl.deleteVertexArray(ptVao);
        gl.deleteVertexArray(lineVao);
        gl.deleteProgram(pts.prog);
        gl.deleteProgram(lines.prog);
      },
      render(context, options) {
        const pd = options.defaultProjectionData;
        const floating = !failed && pd && (pd.projectionTransition || 0) > 0.999 && map.getZoom() <= FLOAT_MAX_ZOOM;
        setMode(!!floating);
        if (!floating || !st.enabled || !st.count) {
          hideLabels();
          return;
        }
        const inv = invert4(pd.mainMatrix);
        if (!inv || Math.abs(inv[11]) < 1e-12) return;
        st.m = pd.mainMatrix;
        st.origin = originOf(pd.tileOrigin);
        st.cam = [inv[8] / inv[11] + st.origin[0], inv[9] / inv[11] + st.origin[1], inv[10] / inv[11] + st.origin[2]];
        const canvas = map.getCanvas();
        st.w = canvas.clientWidth;
        st.h = canvas.clientHeight;
        const t = tNow();
        const ratio = map.getPixelRatio ? map.getPixelRatio() : window.devicePixelRatio || 1;
        const zoomFactor = Math.min(1.35, Math.max(0.8, 0.75 + 0.1 * map.getZoom()));
        const m32 = new Float32Array(st.m);

        context.disable(context.DEPTH_TEST);
        context.disable(context.STENCIL_TEST);
        context.disable(context.CULL_FACE);
        context.enable(context.BLEND);
        context.blendFunc(context.ONE, context.ONE_MINUS_SRC_ALPHA);

        /* orbit track and the selected satellite's drop line */
        const seg = [];
        const sel = st.selected && st.index.get(`${st.selected.g}:${st.selected.id}`);
        if (st.track.length >= 6 && sel != null) {
          const tr = st.track;
          for (let i = 0; i + 1 < tr.length / 4; i++) {
            const a = [tr[i * 4], tr[i * 4 + 1], tr[i * 4 + 2]];
            const b = [tr[i * 4 + 4], tr[i * 4 + 5], tr[i * 4 + 6]];
            const ahead = tr[i * 4 + 3] > 0.5;
            const col = [GOLD[0], GOLD[1], GOLD[2], ahead ? 0.85 : 0.3];
            pushSegment(seg, a, b, col, col);
          }
        }
        let ring = null;
        if (sel != null) {
          const p = posAt(sel, t, [0, 0, 0]);
          const len = Math.hypot(p[0], p[1], p[2]) || 1;
          pushSegment(seg, p, [p[0] / len, p[1] / len, p[2] / len], [GOLD[0], GOLD[1], GOLD[2], 0.75], [GOLD[0], GOLD[1], GOLD[2], 0.1]);
          ring = p;
        }
        if (seg.length) {
          context.useProgram(lines.prog);
          context.uniformMatrix4fv(lines.uni.u_matrix, false, m32);
          context.uniform3fv(lines.uni.u_origin, st.origin);
          context.uniform3fv(lines.uni.u_cam, st.cam);
          context.uniform2f(lines.uni.u_viewport, context.drawingBufferWidth, context.drawingBufferHeight);
          context.uniform1f(lines.uni.u_width, 1.6 * ratio);
          context.bindVertexArray(lineVao);
          context.bindBuffer(context.ARRAY_BUFFER, lineBuf);
          context.bufferData(context.ARRAY_BUFFER, new Float32Array(seg), context.DYNAMIC_DRAW);
          context.drawArrays(context.TRIANGLES, 0, seg.length / SEG);
        }

        /* the satellites, plus a ring around the selected one */
        context.useProgram(pts.prog);
        context.uniformMatrix4fv(pts.uni.u_matrix, false, m32);
        context.uniform3fv(pts.uni.u_origin, st.origin);
        context.uniform3fv(pts.uni.u_cam, st.cam);
        context.uniform1f(pts.uni.u_scale, ratio * zoomFactor);
        context.bindVertexArray(ptVao);
        context.bindBuffer(context.ARRAY_BUFFER, ptBuf);
        if (uploaded !== st.version) {
          // one spare slot at the end for the selection ring
          context.bufferData(context.ARRAY_BUFFER, (st.count + 1) * STRIDE * 4, context.DYNAMIC_DRAW);
          context.bufferSubData(context.ARRAY_BUFFER, 0, st.data);
          uploaded = st.version;
        }
        const extra = ring ? 1 : 0;
        if (ring) {
          const r = new Float32Array([ring[0], ring[1], ring[2], ring[0], ring[1], ring[2], GOLD[0], GOLD[1], GOLD[2], 1, 24, 2]);
          context.bufferSubData(context.ARRAY_BUFFER, st.count * STRIDE * 4, r);
        }
        context.uniform1f(pts.uni.u_t, t);
        context.drawArrays(context.POINTS, 0, st.count + extra);
        context.bindVertexArray(null);

        updateLabels(t);
        followPopup(t);
        // glide between position updates when the motion is big enough to see
        if (t < 1 && (map.getZoom() >= 3.5 || sel != null)) map.triggerRepaint();
      },
    };
  };

  return {
    layer,
    get floating() { return st.floating; },
    setEnabled(on) {
      st.enabled = on;
      if (!on) hideLabels();
      map.triggerRepaint();
    },
    // features from satWorker: Point [lon, lat], properties { n, id, g, alt, vel }
    setData(features) {
      const now = performance.now();
      const t = tNow();
      const old = st.data;
      const oldIndex = st.index;
      const order = features
        .map((f, i) => [RANK[f.properties.g] ?? 99, i])
        .sort((a, b) => b[0] - a[0] || a[1] - b[1]); // Starlink first, stations drawn last
      const data = new Float32Array(order.length * STRIDE);
      const props = new Array(order.length);
      const index = new Map();
      order.forEach(([, fi], slot) => {
        const f = features[fi];
        const p = f.properties;
        const [lon, lat] = f.geometry.coordinates;
        const o = slot * STRIDE;
        toSphere(lon, lat, displayKm(p.alt, st.real), data, o + 3);
        const key = `${p.g}:${p.id}`;
        const was = oldIndex.get(key);
        if (was != null) {
          const q = was * STRIDE;
          data[o] = old[q] + (old[q + 3] - old[q]) * t;
          data[o + 1] = old[q + 1] + (old[q + 4] - old[q + 1]) * t;
          data[o + 2] = old[q + 2] + (old[q + 5] - old[q + 2]) * t;
        } else {
          data[o] = data[o + 3];
          data[o + 1] = data[o + 4];
          data[o + 2] = data[o + 5];
        }
        const rgb = RGB[p.g] || GREY;
        data.set([rgb[0], rgb[1], rgb[2], alphaOf(p.g), sizeOf(p.g), p.g === 'stations' ? 1 : 0], o + 6);
        props[slot] = { ...p, lon, lat };
        index.set(key, slot);
      });
      if (st.at) st.interval = Math.min(3000, Math.max(500, now - st.at));
      st.at = now;
      st.data = data;
      st.count = order.length;
      st.props = props;
      st.index = index;
      st.version += 1;
      if (st.follow) {
        const slot = index.get(st.follow.key);
        if (slot != null) st.follow.popup.setLngLat([props[slot].lon, props[slot].lat]);
      }
      map.triggerRepaint();
    },
    select(sel) {
      st.selected = sel ? { g: sel.g, id: sel.id } : null;
      if (!sel) this.setTrack([]);
      map.triggerRepaint();
    },
    // coords [[lon, lat, altKm]] from satWorker; samples before `split` are in the past
    setTrack(coords, split = 0) {
      st.trackRaw = coords || [];
      st.trackSplit = split;
      const tr = new Float32Array(st.trackRaw.length * 4);
      st.trackRaw.forEach(([lon, lat, alt], i) => {
        toSphere(lon, lat, displayKm(alt || 0, st.real), tr, i * 4);
        tr[i * 4 + 3] = i >= split ? 1 : 0;
      });
      st.track = tr;
      map.triggerRepaint();
    },
    // real distances instead of the compressed band
    setTrueScale(on) {
      if (!!on === st.real) return;
      st.real = !!on;
      st.props.forEach((p, slot) => {
        const o = slot * STRIDE;
        toSphere(p.lon, p.lat, displayKm(p.alt, st.real), st.data, o + 3);
        st.data[o] = st.data[o + 3];
        st.data[o + 1] = st.data[o + 4];
        st.data[o + 2] = st.data[o + 5];
      });
      st.version += 1;
      this.setTrack(st.trackRaw, st.trackSplit);
    },
    // keep a popup pinned to the satellite rather than the ground point below it
    follow(popup, sel) {
      if (st.follow && st.follow.popup !== popup) st.follow.popup.setOffset(10);
      st.follow = popup && sel ? { popup, key: `${sel.g}:${sel.id}`, dx: null, dy: null } : null;
      if (popup) popup.once('close', () => { if (st.follow && st.follow.popup === popup) st.follow = null; });
      map.triggerRepaint();
    },
    // nearest visible satellite to a screen point; rarer groups win over the Starlink swarm
    pick(point, radius = 7) {
      if (!st.floating || !st.enabled || !st.m || !st.count) return null;
      const t = tNow();
      const p = [0, 0, 0];
      const scr = [0, 0];
      const r2 = radius * radius;
      let best = null;
      for (let slot = 0; slot < st.count; slot++) {
        posAt(slot, t, p);
        if (!toScreen(p[0], p[1], p[2], scr)) continue;
        const dx = scr[0] - point.x;
        const dy = scr[1] - point.y;
        const d2 = dx * dx + dy * dy;
        if (d2 > r2 || occluded(st.cam, p[0], p[1], p[2])) continue;
        const rank = RANK[st.props[slot].g] ?? 99;
        if (!best || rank < best.rank || (rank === best.rank && d2 < best.d2)) best = { rank, d2, props: st.props[slot] };
      }
      return best && best.props;
    },
    destroy() {
      labelBox.remove();
    },
  };
};
