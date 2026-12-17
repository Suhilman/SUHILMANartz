import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshSurfaceSampler } from 'three/examples/jsm/math/MeshSurfaceSampler.js';
import { observeCanvasSize } from './Animation/threejs/useCanvasSize';

/**
 * Splash-screen head scan.
 *
 * Model: the open-licensed "Lee Perry-Smith" head scan (CC BY 3.0, also used
 * in three.js's official examples). Credit is shown in Preloader.js.
 *
 * Look: the bust condenses out of a loose cloud into a dense point cloud
 * sampled from the mesh surface. A scanner ring sweeps from the top of the
 * head down to the neck, hugging the cross-section as it goes. Where it passes,
 * points condense onto the surface, a fine wireframe/fresnel shell lights up
 * and a crisp contour line traces the face. Glowing landmark nodes connected
 * by a sparse face mesh appear behind the sweep. Everything is additive and
 * renders on a transparent canvas. An invisible depth-only copy of the head
 * hides whatever sits behind it, so the face reads as a solid hologram.
 */

const HEAD_MODEL_URL = `${process.env.PUBLIC_URL}/models/LeePerrySmith/LeePerrySmith.glb`;

const MAX_DPR = 2;
const FOV = 28;
const ELEVATION = THREE.MathUtils.degToRad(9);
// The model is normalised to a height of 2 (y in -1..1), centred on its bbox.
const LOOK_AT = new THREE.Vector3(0, 0.16, 0);
const PIVOT = new THREE.Vector3(-0.02, 0.32, 0.06); // approx. centre of the skull
const FRAME_HALF_H = 1.02;
const FRAME_HALF_W = 0.95;

const SCAN_TOP = 1.05;
const SCAN_BOTTOM = -0.48;
const SWEEP_START = 0.12;
const SWEEP_SECONDS = 1.1;
const SWEEP_CYCLE = 3.6;
const SCAN_SPEED = (SCAN_TOP - SCAN_BOTTOM) / SWEEP_SECONDS;
const INTRO_SECONDS = 2.4;

const DUST_COUNT = 320;
const OCCLUDER_INSET = 0.012;
const SURFACE_LIFT = 0.013;

// Facial landmarks as [x offset from the nose tip, y] in normalised model
// space. `null` marks the nose tip itself (the most forward vertex).
const LANDMARKS = [
  [0, 0.7], //        0 forehead
  [0, 0.47], //       1 nasion
  [null, 0], //       2 nose tip
  [-0.17, 0.43], //   3 eye
  [0.17, 0.43], //    4 eye
  [-0.27, 0.62], //   5 temple
  [0.27, 0.62], //    6 temple
  [-0.24, 0.25], //   7 cheekbone
  [0.24, 0.25], //    8 cheekbone
  [-0.12, 0.06], //   9 mouth corner
  [0.12, 0.06], //    10 mouth corner
  [-0.22, -0.02], //  11 jaw
  [0.22, -0.02], //   12 jaw
  [0, -0.12], //      13 chin
];
const LINKS = [
  [0, 1], [0, 5], [0, 6], [1, 3], [1, 4], [1, 2], [3, 5], [4, 6], [3, 7],
  [4, 8], [5, 7], [6, 8], [2, 7], [2, 8], [2, 9], [2, 10], [9, 10], [7, 9],
  [8, 10], [7, 11], [8, 12], [9, 11], [10, 12], [9, 13], [10, 13], [11, 13],
  [12, 13],
];
const LINK_STEPS = 14;

/* ------------------------------------------------------------------ */
/* Shaders                                                              */
/* ------------------------------------------------------------------ */

const GLSL_COLORS = /* glsl */ `
  const vec3 CYAN = vec3(0.361, 0.784, 0.839);
  const vec3 VIOLET = vec3(0.608, 0.529, 0.961);
  const vec3 ROSE = vec3(0.910, 0.471, 0.608);
  const vec3 HOT = vec3(0.86, 0.97, 1.0);
`;

const GLSL_SCAN = /* glsl */ `
  uniform float uTime;
  uniform float uScanY;
  uniform float uScanOn;
  uniform float uRevealY;
  uniform float uFade;

  // Dissolve the shoulders so the bust fades out at the bottom.
  float bustFade(vec3 p) {
    return smoothstep(-0.95, -0.38, p.y) * (1.0 - smoothstep(0.55, 1.05, abs(p.x)));
  }
  float scanLine(float dy, float sharpness) {
    return exp(-dy * dy * sharpness) * uScanOn;
  }
  float scanTrail(float dy, float falloff) {
    return dy > 0.0 ? exp(-dy * falloff) * uScanOn : 0.0;
  }
`;

const SPRITE_FRAG = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d2 = dot(c, c);
    if (d2 > 0.25) discard;
    float a = exp(-d2 * 20.0) * vAlpha;
    gl_FragColor = vec4(vColor * a, a);
  }
`;

const CLOUD_VERT = /* glsl */ `
  ${GLSL_COLORS}
  ${GLSL_SCAN}
  uniform float uViewH;
  uniform float uSize;
  uniform float uPivotDist;
  uniform float uTop;
  uniform float uSpeed;
  uniform float uT0;
  attribute vec4 aRand;
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    // Each point condenses onto the surface as the reveal sweep reaches it.
    float arrive = uT0 + (uTop - position.y) / uSpeed;
    float k = clamp((uTime - arrive + 0.4 - aRand.w * 0.25) / 0.55, 0.0, 1.0);
    k = 1.0 - pow(1.0 - k, 3.0);
    vec3 drift = normal * (0.04 + aRand.w * 0.2) + aRand.xyz * 0.07;
    vec3 p = position + drift * (1.0 - k);
    p += normal * sin(uTime * 1.6 + position.y * 11.0 + aRand.w * 6.2831) * 0.003 * k;

    float dy = p.y - uScanY;
    float line = scanLine(dy, 6000.0);
    float trail = scanTrail(dy, 9.0);
    p += normal * line * 0.012;

    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    vec3 nV = normalize(normalMatrix * normal);
    float facing = dot(nV, normalize(-mv.xyz));
    float rim = pow(1.0 - abs(facing), 2.0);
    float diff = max(dot(nV, normalize(vec3(-0.45, 0.55, 0.7))), 0.0);
    float depth = clamp(0.5 + (uPivotDist + mv.z) * 1.2, 0.0, 1.0);

    float body = (0.2 + 0.6 * rim) * (0.45 + 0.55 * depth) * (0.6 + 0.5 * diff);
    body *= facing < 0.0 ? 0.3 : 1.0;
    body *= mix(0.14, 1.0, k);
    vAlpha = (body + line * 0.55 + trail * 0.14) * bustFade(position) * uFade;

    float lower = smoothstep(0.35, -0.55, position.y);
    vec3 col = mix(CYAN, VIOLET, clamp(lower * 0.85 + rim * 0.35, 0.0, 1.0));
    vColor = mix(col, HOT, clamp(line * 0.8 + rim * 0.15, 0.0, 1.0));

    float px = uViewH * projectionMatrix[1][1] * 0.5 / -mv.z;
    float s = uSize * (0.65 + 0.7 * fract(aRand.w * 7.31)) * (0.8 + 0.4 * depth);
    s *= 1.0 + line * 0.5 + (1.0 - k) * 0.5;
    gl_PointSize = max(s * px, 1.0);
    gl_Position = projectionMatrix * mv;
  }
`;

const SHELL_VERT = /* glsl */ `
  attribute vec3 aBary;
  varying vec3 vBary;
  varying vec3 vPos;
  varying vec3 vN;
  varying vec3 vV;
  void main() {
    vBary = aBary;
    vPos = position;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vN = normalMatrix * normal;
    vV = -mv.xyz;
    gl_Position = projectionMatrix * mv;
  }
`;

const SHELL_FRAG = /* glsl */ `
  ${GLSL_COLORS}
  ${GLSL_SCAN}
  varying vec3 vBary;
  varying vec3 vPos;
  varying vec3 vN;
  varying vec3 vV;
  void main() {
    // No discard here: fwidth() must run in uniform control flow.
    float reveal = smoothstep(uRevealY, uRevealY + 0.03, vPos.y);

    float facing = clamp(dot(normalize(vN), normalize(vV)), 0.0, 1.0);
    float fres = pow(1.0 - facing, 3.0);

    float e = min(min(vBary.x, vBary.y), vBary.z);
    float wire = 1.0 - smoothstep(0.0, fwidth(e) * 1.2, e);

    float dy = vPos.y - uScanY;
    float band = scanLine(dy, 90.0);
    float trail = scanTrail(dy, 4.5);
    float lw = fwidth(vPos.y);
    float contour = (1.0 - smoothstep(lw * 0.5, lw * 1.5, abs(dy))) * uScanOn;

    float wireA = wire * (0.035 + 0.1 * fres + 0.55 * band + 0.18 * trail);
    float fresA = fres * 0.22;
    float k = bustFade(vPos) * uFade * reveal;
    vec3 col = (CYAN * wireA + VIOLET * fresA + HOT * contour * 0.8) * k;
    float a = min((wireA + fresA + contour * 0.8) * k, 1.0);
    gl_FragColor = vec4(col, a);
  }
`;

const OCCLUDER_VERT = /* glsl */ `
  uniform float uInset;
  varying vec3 vPos;
  void main() {
    vPos = position;
    vec3 p = position - normal * uInset;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }
`;

const OCCLUDER_FRAG = /* glsl */ `
  ${GLSL_SCAN}
  varying vec3 vPos;
  void main() {
    if (vPos.y < uRevealY || bustFade(vPos) < 0.35) discard;
    gl_FragColor = vec4(0.0);
  }
`;

const NODE_VERT = /* glsl */ `
  ${GLSL_SCAN}
  uniform float uViewH;
  uniform float uNodeSize;
  attribute float aSeed;
  varying float vAlpha;
  varying float vFlash;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    float flash = scanLine(position.y - uScanY, 900.0);
    float pulse = 0.5 + 0.5 * sin(uTime * 2.2 + aSeed * 6.2831);
    vFlash = flash;
    vAlpha = smoothstep(uRevealY, uRevealY + 0.04, position.y) * uFade * (0.75 + 0.25 * pulse);
    float px = uViewH * projectionMatrix[1][1] * 0.5 / -mv.z;
    gl_PointSize = uNodeSize * px * (1.0 + flash * 0.9 + pulse * 0.1);
    gl_Position = projectionMatrix * mv;
  }
`;

const NODE_FRAG = /* glsl */ `
  ${GLSL_COLORS}
  varying float vAlpha;
  varying float vFlash;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    if (d > 1.0) discard;
    float core = exp(-d * d * 30.0);
    float halo = exp(-d * d * 8.0) * 0.3;
    float ring = (1.0 - smoothstep(0.0, 0.08, abs(d - 0.62))) * (0.45 + vFlash);
    vec3 col = HOT * core + CYAN * halo + mix(CYAN, ROSE, vFlash) * ring;
    float a = min((core + halo + ring) * vAlpha, 1.0);
    gl_FragColor = vec4(col * vAlpha, a);
  }
`;

const LINK_VERT = /* glsl */ `
  attribute float aT;
  attribute float aSeed;
  varying float vT;
  varying float vSeed;
  varying vec3 vPos;
  void main() {
    vT = aT;
    vSeed = aSeed;
    vPos = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const LINK_FRAG = /* glsl */ `
  ${GLSL_COLORS}
  ${GLSL_SCAN}
  varying float vT;
  varying float vSeed;
  varying vec3 vPos;
  void main() {
    float reveal = smoothstep(uRevealY, uRevealY + 0.03, vPos.y);
    float flash = scanLine(vPos.y - uScanY, 500.0);
    float pulse = smoothstep(0.86, 1.0, fract(vT - uTime * 0.45 + vSeed));
    float a = (0.16 + pulse * 0.5 + flash * 0.6) * reveal * uFade;
    vec3 col = mix(CYAN, HOT, clamp(pulse * 0.6 + flash * 0.5, 0.0, 1.0));
    gl_FragColor = vec4(col * a, a);
  }
`;

const RING_VERT = /* glsl */ `
  varying vec2 vL;
  void main() {
    vL = position.xz;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const RING_FRAG = /* glsl */ `
  ${GLSL_COLORS}
  uniform float uRingOn;
  uniform float uClock;
  varying vec2 vL;
  void main() {
    float r = length(vL);
    float aa = max(fwidth(r), 1e-4);
    float inside = 1.0 - smoothstep(1.2, 1.3, r);

    float ringMain = 1.0 - smoothstep(aa * 0.6, aa * 1.8, abs(r - 1.0));
    float ringIn = (1.0 - smoothstep(aa * 0.5, aa * 1.5, abs(r - 0.93))) * 0.22;
    float glow = exp(-abs(r - 1.0) * 16.0) * 0.22;
    float sheet = smoothstep(0.2, 1.0, r) * (1.0 - smoothstep(1.0 - aa, 1.0 + aa, r)) * 0.075;

    // Tick marks. The angular derivative is computed analytically so the
    // atan seam does not produce a stray line.
    float ang = atan(vL.y, vL.x);
    vec2 ddx = dFdx(vL);
    vec2 ddy = dFdy(vL);
    float aw = length(vec2(vL.x * ddx.y - vL.y * ddx.x, vL.x * ddy.y - vL.y * ddy.x)) / max(r * r, 1e-4);
    float q = (ang + uClock * 0.12) / 6.2831853 * 72.0;
    float qw = aw / 6.2831853 * 72.0;
    float dq = abs(fract(q + 0.5) - 0.5);
    float isMajor = step(mod(floor(q + 0.5) + 0.5, 6.0), 1.0);
    float outer = mix(1.09, 1.13, isMajor);
    float tickBand = smoothstep(1.05 - aa, 1.05 + aa, r) * (1.0 - smoothstep(outer - aa, outer + aa, r));
    float tick = (1.0 - smoothstep(0.07, 0.07 + qw * 1.5, dq)) * tickBand;
    tick *= (1.0 - smoothstep(0.2, 0.45, qw)) * (0.3 + 0.35 * isMajor);

    // Two highlights orbiting the ring.
    float sweep = ang - uClock * 1.3;
    float h1 = pow(max(cos(sweep), 0.0), 28.0);
    float h2 = pow(max(cos(sweep + 3.14159), 0.0), 28.0);

    vec3 col = CYAN * (ringMain * 0.75 + ringIn + glow * 0.7 + tick + sheet)
             + VIOLET * glow * 0.4
             + HOT * ringMain * h1
             + ROSE * ringMain * h2 * 0.6;
    float a = ringMain * (0.75 + h1 + 0.6 * h2) + ringIn + glow + sheet + tick;
    float on = uRingOn * inside;
    gl_FragColor = vec4(col * on, min(a, 1.0) * on);
  }
`;

const DUST_VERT = /* glsl */ `
  ${GLSL_COLORS}
  uniform float uClock;
  uniform float uViewH;
  uniform float uDustOn;
  attribute vec4 aSeed;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec3 p = position;
    p.y = mod(p.y + 0.9 + uClock * (0.025 + aSeed.x * 0.05), 2.4) - 0.9;
    float ang = uClock * (0.02 + aSeed.y * 0.05);
    float c = cos(ang);
    float s = sin(ang);
    p.xz = mat2(c, -s, s, c) * p.xz;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    float edge = smoothstep(-0.9, -0.55, p.y) * (1.0 - smoothstep(1.1, 1.5, p.y));
    float tw = 0.55 + 0.45 * sin(uClock * (0.7 + aSeed.z * 1.6) + aSeed.w * 40.0);
    vAlpha = edge * tw * (0.18 + 0.32 * aSeed.z) * uDustOn;
    vColor = mix(CYAN, VIOLET, step(0.55, aSeed.w));
    float px = uViewH * projectionMatrix[1][1] * 0.5 / -mv.z;
    gl_PointSize = max((0.006 + 0.012 * aSeed.z) * px, 1.0);
    gl_Position = projectionMatrix * mv;
  }
`;

const HALO_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const HALO_FRAG = /* glsl */ `
  ${GLSL_COLORS}
  uniform float uHalo;
  varying vec2 vUv;
  void main() {
    vec2 c = vUv - 0.5;
    float r2 = dot(c, c) * 4.0;
    float a = exp(-r2 * 2.5) * (1.0 - smoothstep(0.45, 1.0, r2)) * uHalo;
    vec3 col = mix(VIOLET, CYAN, exp(-r2 * 8.0) * 0.5);
    gl_FragColor = vec4(col * a, a);
  }
`;

/* ------------------------------------------------------------------ */
/* Geometry helpers (run once, right after the model loads)            */
/* ------------------------------------------------------------------ */

const { clamp, lerp, smoothstep } = THREE.MathUtils;
const easeOutCubic = (x) => 1 - Math.pow(1 - x, 3);
const damp = (current, target, rate, dt) => current + (target - current) * (1 - Math.exp(-rate * dt));

const disposeObjectTree = (root) => {
  root.traverse((child) => {
    if (child.geometry) child.geometry.dispose();
    const mats = Array.isArray(child.material) ? child.material : [child.material];
    mats.forEach((mat) => {
      if (!mat) return;
      Object.values(mat).forEach((value) => {
        if (value && value.isTexture) value.dispose();
      });
      mat.dispose();
    });
  });
};

/** Surface points weighted towards the head and face (the shoulders fade out). */
const sampleCloud = (geo, count) => {
  const pos = geo.attributes.position;
  const weights = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    const z = pos.getZ(i);
    weights[i] = (0.12 + 0.88 * smoothstep(y, -0.62, -0.22)) * (0.6 + 0.4 * smoothstep(z, -0.35, 0.45));
  }
  geo.setAttribute('sampleWeight', new THREE.BufferAttribute(weights, 1));
  const sampler = new MeshSurfaceSampler({ geometry: geo }).setWeightAttribute('sampleWeight').build();
  geo.deleteAttribute('sampleWeight');

  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const rand = new Float32Array(count * 4);
  const p = new THREE.Vector3();
  const n = new THREE.Vector3();
  for (let i = 0; i < count; i++) {
    sampler.sample(p, n);
    p.toArray(positions, i * 3);
    n.toArray(normals, i * 3);
    const u = Math.random() * 2 - 1;
    const th = Math.random() * Math.PI * 2;
    const sq = Math.sqrt(1 - u * u);
    rand[i * 4] = sq * Math.cos(th);
    rand[i * 4 + 1] = u;
    rand[i * 4 + 2] = sq * Math.sin(th);
    rand[i * 4 + 3] = Math.random();
  }
  const cloud = new THREE.BufferGeometry();
  cloud.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  cloud.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  cloud.setAttribute('aRand', new THREE.BufferAttribute(rand, 4));
  return cloud;
};

/** Non-indexed copy with barycentric coordinates for an anti-aliased wireframe. */
const buildShell = (geo) => {
  const shell = geo.index ? geo.toNonIndexed() : geo.clone();
  const count = shell.attributes.position.count;
  const bary = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) bary[i * 3 + (i % 3)] = 1;
  shell.setAttribute('aBary', new THREE.BufferAttribute(bary, 3));
  return shell;
};

/** Front-facing height field z(x, y), used to lay landmarks and links on the face. */
const buildHeightField = (geo) => {
  const G = 72;
  const X0 = -1.1;
  const X1 = 1.1;
  const Y0 = -1;
  const Y1 = 1;
  const sx = (G - 1) / (X1 - X0);
  const sy = (G - 1) / (Y1 - Y0);
  const H = new Float32Array(G * G).fill(-Infinity);
  const pos = geo.attributes.position.array;
  const idx = geo.index ? geo.index.array : null;
  const tris = idx ? idx.length / 3 : pos.length / 9;

  for (let t = 0; t < tris; t++) {
    const ia = (idx ? idx[t * 3] : t * 3) * 3;
    const ib = (idx ? idx[t * 3 + 1] : t * 3 + 1) * 3;
    const ic = (idx ? idx[t * 3 + 2] : t * 3 + 2) * 3;
    const ax = (pos[ia] - X0) * sx;
    const ay = (pos[ia + 1] - Y0) * sy;
    const bx = (pos[ib] - X0) * sx;
    const by = (pos[ib + 1] - Y0) * sy;
    const cx = (pos[ic] - X0) * sx;
    const cy = (pos[ic + 1] - Y0) * sy;
    const d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (Math.abs(d) < 1e-9) continue;
    const gx0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx)));
    const gx1 = Math.min(G - 1, Math.floor(Math.max(ax, bx, cx)));
    const gy0 = Math.max(0, Math.ceil(Math.min(ay, by, cy)));
    const gy1 = Math.min(G - 1, Math.floor(Math.max(ay, by, cy)));
    for (let gy = gy0; gy <= gy1; gy++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const l1 = ((by - cy) * (gx - cx) + (cx - bx) * (gy - cy)) / d;
        const l2 = ((cy - ay) * (gx - cx) + (ax - cx) * (gy - cy)) / d;
        const l3 = 1 - l1 - l2;
        if (l1 < -1e-5 || l2 < -1e-5 || l3 < -1e-5) continue;
        const z = l1 * pos[ia + 2] + l2 * pos[ib + 2] + l3 * pos[ic + 2];
        const k = gy * G + gx;
        if (z > H[k]) H[k] = z;
      }
    }
  }

  return (x, y) => {
    const fx = (x - X0) * sx;
    const fy = (y - Y0) * sy;
    const x0 = clamp(Math.floor(fx), 0, G - 2);
    const y0 = clamp(Math.floor(fy), 0, G - 2);
    const tx = clamp(fx - x0, 0, 1);
    const ty = clamp(fy - y0, 0, 1);
    const h = [H[y0 * G + x0], H[y0 * G + x0 + 1], H[(y0 + 1) * G + x0], H[(y0 + 1) * G + x0 + 1]];
    if (h.every(Number.isFinite)) {
      return lerp(lerp(h[0], h[1], tx), lerp(h[2], h[3], tx), ty);
    }
    const valid = h.filter(Number.isFinite);
    return valid.length ? Math.max(...valid) : null;
  };
};

/** Landmark nodes plus a sparse face mesh of links that follow the surface. */
const buildLandmarks = (geo, heightAt) => {
  const pos = geo.attributes.position;
  const nose = new THREE.Vector3(0, 0.3, 0);
  let bestZ = -Infinity;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    if (z > bestZ && Math.abs(x) < 0.3 && y > 0 && y < 0.6) {
      bestZ = z;
      nose.set(x, y, z);
    }
  }

  const surfaceZ = (x, y, fallback) => {
    const z = heightAt(x, y);
    return z === null ? fallback : z + SURFACE_LIFT;
  };

  const points = LANDMARKS.map(([dx, y]) => {
    if (dx === null) return new THREE.Vector3(nose.x, nose.y, nose.z + SURFACE_LIFT);
    const x = nose.x + dx;
    return new THREE.Vector3(x, y, surfaceZ(x, y, 0.4));
  });

  const nodePos = new Float32Array(points.length * 3);
  const nodeSeed = new Float32Array(points.length);
  points.forEach((p, i) => {
    p.toArray(nodePos, i * 3);
    nodeSeed[i] = Math.random();
  });
  const nodes = new THREE.BufferGeometry();
  nodes.setAttribute('position', new THREE.BufferAttribute(nodePos, 3));
  nodes.setAttribute('aSeed', new THREE.BufferAttribute(nodeSeed, 1));

  const verts = LINKS.length * LINK_STEPS * 2;
  const linkPos = new Float32Array(verts * 3);
  const linkT = new Float32Array(verts);
  const linkSeed = new Float32Array(verts);
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  let v = 0;
  LINKS.forEach(([ia, ib]) => {
    const pa = points[ia];
    const pb = points[ib];
    const seed = Math.random();
    const at = (t, out) => {
      if (t <= 0) return out.copy(pa);
      if (t >= 1) return out.copy(pb);
      const x = lerp(pa.x, pb.x, t);
      const y = lerp(pa.y, pb.y, t);
      return out.set(x, y, surfaceZ(x, y, lerp(pa.z, pb.z, t)));
    };
    for (let s = 0; s < LINK_STEPS; s++) {
      const t0 = s / LINK_STEPS;
      const t1 = (s + 1) / LINK_STEPS;
      at(t0, a).toArray(linkPos, v * 3);
      linkT[v] = t0;
      linkSeed[v] = seed;
      v++;
      at(t1, b).toArray(linkPos, v * 3);
      linkT[v] = t1;
      linkSeed[v] = seed;
      v++;
    }
  });
  const links = new THREE.BufferGeometry();
  links.setAttribute('position', new THREE.BufferAttribute(linkPos, 3));
  links.setAttribute('aT', new THREE.BufferAttribute(linkT, 1));
  links.setAttribute('aSeed', new THREE.BufferAttribute(linkSeed, 1));

  return { nodes, links };
};

/**
 * Cross-section profile along y: centre and half extents (x, z) of the head
 * at each height, smoothed, so the scanner ring can hug the head as an ellipse
 * while it travels down.
 */
const buildProfile = (geo) => {
  const BINS = 40;
  const pos = geo.attributes.position;
  const minX = new Float32Array(BINS).fill(Infinity);
  const maxX = new Float32Array(BINS).fill(-Infinity);
  const minZ = new Float32Array(BINS).fill(Infinity);
  const maxZ = new Float32Array(BINS).fill(-Infinity);

  for (let i = 0; i < pos.count; i++) {
    const b = clamp(Math.floor(((pos.getY(i) + 1) / 2) * BINS), 0, BINS - 1);
    const x = pos.getX(i);
    const z = pos.getZ(i);
    if (x < minX[b]) minX[b] = x;
    if (x > maxX[b]) maxX[b] = x;
    if (z < minZ[b]) minZ[b] = z;
    if (z > maxZ[b]) maxZ[b] = z;
  }

  const filled = [];
  for (let b = 0; b < BINS; b++) if (Number.isFinite(minX[b])) filled.push(b);
  if (!filled.length) return null;

  const cx = new Float32Array(BINS);
  const cz = new Float32Array(BINS);
  const hx = new Float32Array(BINS);
  const hz = new Float32Array(BINS);
  for (let b = 0; b < BINS; b++) {
    let src = b;
    if (!Number.isFinite(minX[b])) {
      src = filled.reduce((best, f) => (Math.abs(f - b) < Math.abs(best - b) ? f : best), filled[0]);
    }
    cx[b] = (minX[src] + maxX[src]) / 2;
    cz[b] = (minZ[src] + maxZ[src]) / 2;
    hx[b] = (maxX[src] - minX[src]) / 2;
    hz[b] = (maxZ[src] - minZ[src]) / 2;
  }

  // Weighted blur; extents first take the max of their neighbours so the
  // ring never cuts into the head between bins.
  const smooth = (src, reduceMax) => {
    const out = new Float32Array(BINS);
    for (let b = 0; b < BINS; b++) {
      let acc = 0;
      let wsum = 0;
      for (let o = -2; o <= 2; o++) {
        const j = clamp(b + o, 0, BINS - 1);
        const value = reduceMax
          ? Math.max(src[clamp(j - 1, 0, BINS - 1)], src[j], src[clamp(j + 1, 0, BINS - 1)])
          : src[j];
        const w = 3 - Math.abs(o);
        acc += value * w;
        wsum += w;
      }
      out[b] = acc / wsum;
    }
    return out;
  };
  const sx = smooth(cx, false);
  const sz = smooth(cz, false);
  const shx = smooth(hx, true);
  const shz = smooth(hz, true);

  return (y, out) => {
    const f = clamp(((y + 1) / 2) * BINS - 0.5, 0, BINS - 1);
    const i0 = Math.floor(f);
    const i1 = Math.min(i0 + 1, BINS - 1);
    const t = f - i0;
    out.x = lerp(sx[i0], sx[i1], t);
    out.z = lerp(sz[i0], sz[i1], t);
    out.hx = lerp(shx[i0], shx[i1], t);
    out.hz = lerp(shz[i0], shz[i1], t);
    return out;
  };
};

const buildDust = (count) => {
  const positions = new Float32Array(count * 3);
  const seeds = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    const r = 0.75 + Math.random() * 0.85;
    const a = Math.random() * Math.PI * 2;
    positions[i * 3] = Math.cos(a) * r;
    positions[i * 3 + 1] = Math.random() * 2.4 - 0.9;
    positions[i * 3 + 2] = Math.sin(a) * r;
    for (let k = 0; k < 4; k++) seeds[i * 4 + k] = Math.random();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));
  return geo;
};

/* ------------------------------------------------------------------ */
/* Component                                                            */
/* ------------------------------------------------------------------ */

const ScanMesh = () => {
  const mountRef = useRef(null);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return undefined;

    const reduceMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    } catch {
      return undefined; // No WebGL: the splash still works without the scan.
    }
    renderer.setClearColor(0x000000, 0);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_DPR));
    const canvas = renderer.domElement;
    Object.assign(canvas.style, {
      position: 'absolute',
      top: '0',
      left: '0',
      width: '100%',
      height: '100%',
      display: 'block',
      background: 'transparent',
    });
    mount.appendChild(canvas);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 30);

    // pivot rotates around the skull centre; model keeps raw model coordinates.
    const pivot = new THREE.Group();
    pivot.position.copy(PIVOT);
    scene.add(pivot);
    const model = new THREE.Group();
    model.position.copy(PIVOT).negate();
    pivot.add(model);

    const geometries = new Set();
    const materials = [];
    const track = (geo) => {
      geometries.add(geo);
      return geo;
    };

    const shared = {
      uTime: { value: 0 },
      uScanY: { value: SCAN_TOP },
      uScanOn: { value: 0 },
      uRevealY: { value: SCAN_TOP + 0.2 },
      uFade: { value: 0 },
      uViewH: { value: 1 },
      uClock: { value: 0 },
      uPivotDist: { value: 4 },
    };

    const glowMaterial = (vertexShader, fragmentShader, extraUniforms = {}, extra = {}) => {
      const mat = new THREE.ShaderMaterial({
        uniforms: { ...shared, ...extraUniforms },
        vertexShader,
        fragmentShader,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        premultipliedAlpha: true,
        ...extra,
      });
      materials.push(mat);
      return mat;
    };

    const cloudMat = glowMaterial(CLOUD_VERT, SPRITE_FRAG, {
      uSize: { value: 0.0105 },
      uTop: { value: SCAN_TOP },
      uSpeed: { value: SCAN_SPEED },
      uT0: { value: SWEEP_START },
    });
    const shellMat = glowMaterial(SHELL_VERT, SHELL_FRAG);
    const nodeMat = glowMaterial(NODE_VERT, NODE_FRAG, { uNodeSize: { value: 0.045 } });
    const linkMat = glowMaterial(LINK_VERT, LINK_FRAG);
    const ringMat = glowMaterial(RING_VERT, RING_FRAG, { uRingOn: { value: 0 } }, {
      side: THREE.DoubleSide,
      forceSinglePass: true,
    });
    const dustMat = glowMaterial(DUST_VERT, SPRITE_FRAG, { uDustOn: { value: 0 } });
    const haloMat = glowMaterial(HALO_VERT, HALO_FRAG, { uHalo: { value: 0 } });

    // Depth-only copy of the head, slightly inset: hides points, lines and
    // glow that sit behind the face without drawing any colour itself.
    const occluderMat = new THREE.ShaderMaterial({
      uniforms: { ...shared, uInset: { value: OCCLUDER_INSET } },
      vertexShader: OCCLUDER_VERT,
      fragmentShader: OCCLUDER_FRAG,
      colorWrite: false,
    });
    materials.push(occluderMat);

    // Head objects start with empty geometry so their shaders can be
    // compiled while the model is still downloading.
    const occluder = new THREE.Mesh(track(new THREE.BufferGeometry()), occluderMat);
    occluder.renderOrder = -1;
    const shell = new THREE.Mesh(track(new THREE.BufferGeometry()), shellMat);
    const cloud = new THREE.Points(track(new THREE.BufferGeometry()), cloudMat);
    const nodes = new THREE.Points(track(new THREE.BufferGeometry()), nodeMat);
    const links = new THREE.LineSegments(track(new THREE.BufferGeometry()), linkMat);
    const headObjects = [occluder, shell, cloud, nodes, links];
    headObjects.forEach((obj) => {
      obj.visible = false;
      obj.frustumCulled = false;
      model.add(obj);
    });

    const ringGeo = track(new THREE.PlaneGeometry(2.6, 2.6, 1, 1));
    ringGeo.rotateX(-Math.PI / 2);
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.frustumCulled = false;
    model.add(ring);

    const dust = new THREE.Points(track(buildDust(DUST_COUNT)), dustMat);
    dust.position.set(PIVOT.x, 0, PIVOT.z);
    dust.frustumCulled = false;
    scene.add(dust);

    const halo = new THREE.Mesh(track(new THREE.PlaneGeometry(1, 1)), haloMat);
    // Sized so it fully fades out before reaching the canvas edges.
    halo.position.set(PIVOT.x, 0.28, -1.0);
    halo.scale.setScalar(2.3);
    halo.frustumCulled = false;
    scene.add(halo);

    /* ---------------- state ---------------- */

    let disposed = false;
    let sized = false;
    let viewW = 0;
    let viewH = 0;
    let baseDist = 4.2;
    let headReady = false;
    let profile = null;
    let elapsed = 0;
    let sinceReady = 0;
    let scanOn = 0;
    let haloLevel = 0;
    let dustLevel = 0;
    let raf = 0;
    let precompiled = false;
    const pointer = { x: 0, y: 0, tx: 0, ty: 0 };
    const prof = { x: PIVOT.x, z: PIVOT.z, hx: 0.3, hz: 0.3 };
    const ringTarget = { rx: 0.42, rz: 0.42 };
    const ringState = { x: PIVOT.x, z: PIVOT.z, rx: 0.42, rz: 0.42 };
    const clock = new THREE.Clock();

    const placeCamera = (dist) => {
      camera.position.set(
        LOOK_AT.x,
        LOOK_AT.y + Math.sin(ELEVATION) * dist,
        LOOK_AT.z + Math.cos(ELEVATION) * dist
      );
      camera.lookAt(LOOK_AT);
      shared.uPivotDist.value = camera.position.distanceTo(PIVOT);
    };

    // Ellipse that hugs the head's cross-section at height y.
    const ringTargetAt = (y) => {
      if (profile) {
        profile(y, prof);
      } else {
        prof.x = PIVOT.x;
        prof.z = PIVOT.z;
        prof.hx = 0.32;
        prof.hz = 0.32;
      }
      ringTarget.rx = clamp(prof.hx * 1.1 + 0.07, 0.22, 0.85);
      ringTarget.rz = clamp(prof.hz * 1.1 + 0.07, 0.22, 0.85);
      return ringTarget;
    };

    const renderStatic = () => {
      if (!sized || disposed) return;
      const y = headReady ? 0.3 : SCAN_TOP;
      shared.uClock.value = 12;
      shared.uTime.value = 60;
      shared.uFade.value = headReady ? 1 : 0;
      shared.uRevealY.value = -2;
      shared.uScanY.value = y;
      shared.uScanOn.value = headReady ? 0.85 : 0.45;
      ringMat.uniforms.uRingOn.value = shared.uScanOn.value;
      const target = ringTargetAt(y);
      ring.position.set(prof.x, y, prof.z);
      ring.scale.set(target.rx, 1, target.rz);
      haloMat.uniforms.uHalo.value = 0.13 * (headReady ? 1 : 0.5);
      dustMat.uniforms.uDustOn.value = 1;
      pivot.rotation.set(0.03, -0.25, 0);
      placeCamera(baseDist);
      renderer.render(scene, camera);
    };

    const update = (dt) => {
      shared.uClock.value = elapsed;

      let scanY = SCAN_TOP;
      let scanTarget = 0;
      let revealY = SCAN_TOP + 0.2;
      let intro = 0;

      if (headReady) {
        shared.uTime.value = sinceReady;
        shared.uFade.value = Math.min(1, sinceReady / 0.45);
        intro = easeOutCubic(Math.min(1, sinceReady / INTRO_SECONDS));
        const local = sinceReady - SWEEP_START;
        if (local < 0) {
          scanTarget = 0.55;
        } else {
          revealY = Math.max(SCAN_TOP - local * SCAN_SPEED, -1.4);
          const phase = (local % SWEEP_CYCLE) / SWEEP_SECONDS;
          if (phase <= 1) {
            scanY = SCAN_TOP - (SCAN_TOP - SCAN_BOTTOM) * phase;
            scanTarget = 1 - smoothstep(phase, 0.78, 1);
          } else {
            scanY = SCAN_BOTTOM;
          }
        }
      } else {
        // Waiting for the model: the ring idles above the head, breathing.
        scanTarget = 0.4 + 0.12 * Math.sin(elapsed * 2.6);
      }

      scanOn = damp(scanOn, scanTarget, 12, dt);
      shared.uScanY.value = scanY;
      shared.uScanOn.value = scanOn;
      shared.uRevealY.value = revealY;
      ringMat.uniforms.uRingOn.value = scanOn;

      const target = ringTargetAt(scanY);
      ringState.x = damp(ringState.x, prof.x, 14, dt);
      ringState.z = damp(ringState.z, prof.z, 14, dt);
      ringState.rx = damp(ringState.rx, target.rx, 14, dt);
      ringState.rz = damp(ringState.rz, target.rz, 14, dt);
      ring.position.set(ringState.x, scanY, ringState.z);
      ring.scale.set(ringState.rx, 1, ringState.rz);

      haloLevel = damp(haloLevel, headReady ? 1 : 0.5, 3, dt);
      haloMat.uniforms.uHalo.value = 0.13 * haloLevel;
      dustLevel = damp(dustLevel, 1, 2.5, dt);
      dustMat.uniforms.uDustOn.value = dustLevel;

      pointer.x = damp(pointer.x, pointer.tx, 3, dt);
      pointer.y = damp(pointer.y, pointer.ty, 3, dt);
      const sway = headReady ? Math.sin(sinceReady * 0.3) * 0.3 : 0;
      pivot.rotation.set(0.03 - pointer.y * 0.12, sway - 0.55 * (1 - intro) + pointer.x * 0.28, 0);

      placeCamera(baseDist * (1 + 0.1 * (1 - intro)));
    };

    const frame = () => {
      raf = requestAnimationFrame(frame);
      if (!precompiled) {
        // Kick off shader compilation for the (still hidden) head objects
        // while the model downloads. Done on the first frame rather than at
        // mount, so React StrictMode's throwaway mount never compiles.
        precompiled = true;
        try {
          renderer.compile(scene, camera);
        } catch {
          // Compilation will simply happen on first render instead.
        }
      }
      const dt = Math.min(clock.getDelta(), 0.1);
      elapsed += dt;
      if (headReady) sinceReady += dt;
      update(dt);
      if (sized) renderer.render(scene, camera);
    };

    const onPointerMove = (e) => {
      pointer.tx = clamp((e.clientX / window.innerWidth) * 2 - 1, -1, 1);
      pointer.ty = clamp(1 - (e.clientY / window.innerHeight) * 2, -1, 1);
    };

    /* ---------------- model ---------------- */

    const loader = new GLTFLoader();
    loader.load(
      HEAD_MODEL_URL,
      (gltf) => {
        if (disposed) {
          disposeObjectTree(gltf.scene);
          return;
        }
        let headMesh = null;
        gltf.scene.traverse((child) => {
          if (!headMesh && child.isMesh) headMesh = child;
        });
        if (!headMesh) {
          disposeObjectTree(gltf.scene);
          return;
        }

        gltf.scene.updateMatrixWorld(true);
        const geo = track(headMesh.geometry.clone());
        disposeObjectTree(gltf.scene);
        geo.applyMatrix4(headMesh.matrixWorld);
        if (geo.attributes.uv) geo.deleteAttribute('uv');
        if (!geo.attributes.normal) geo.computeVertexNormals();
        geo.computeBoundingBox();
        const center = geo.boundingBox.getCenter(new THREE.Vector3());
        const size = geo.boundingBox.getSize(new THREE.Vector3());
        geo.translate(-center.x, -center.y, -center.z);
        const s = 2 / (size.y || 1);
        geo.scale(s, s, s);

        const pointCount = sized ? Math.round(clamp(viewW * viewH * 0.1, 12000, 26000)) : 20000;
        const heightAt = buildHeightField(geo);
        const landmarks = buildLandmarks(geo, heightAt);
        const swap = (obj, next) => {
          obj.geometry.dispose();
          geometries.delete(obj.geometry);
          obj.geometry = track(next);
          obj.visible = true;
        };
        swap(cloud, sampleCloud(geo, pointCount));
        swap(shell, buildShell(geo));
        swap(occluder, geo);
        swap(nodes, landmarks.nodes);
        swap(links, landmarks.links);
        profile = buildProfile(geo);

        headReady = true;
        sinceReady = 0;
        if (reduceMotion) renderStatic();
      },
      undefined,
      () => {
        // Load failure: the dust and idle ring keep the splash alive.
      }
    );

    /* ---------------- sizing & loop ---------------- */

    const stopObserving = observeCanvasSize(mount, (w, h) => {
      sized = true;
      viewW = w;
      viewH = h;
      const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
      renderer.setPixelRatio(dpr);
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      const t = Math.tan(THREE.MathUtils.degToRad(FOV / 2));
      baseDist = Math.max(FRAME_HALF_H / t, FRAME_HALF_W / (t * camera.aspect));
      shared.uViewH.value = h * dpr;
      if (reduceMotion) renderStatic();
    });

    if (!reduceMotion) {
      window.addEventListener('pointermove', onPointerMove, { passive: true });
      clock.start();
      raf = requestAnimationFrame(frame);
    }

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      stopObserving();
      window.removeEventListener('pointermove', onPointerMove);
      geometries.forEach((geo) => geo.dispose());
      geometries.clear();
      materials.forEach((mat) => mat.dispose());
      renderer.dispose();
      try {
        renderer.forceContextLoss();
      } catch {
        // Context already gone.
      }
      if (canvas.parentNode === mount) mount.removeChild(canvas);
    };
  }, []);

  return (
    <div
      ref={mountRef}
      aria-hidden="true"
      style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden' }}
    />
  );
};

export default ScanMesh;
