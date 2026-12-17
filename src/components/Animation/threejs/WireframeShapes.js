import React, { useEffect, useRef, useState } from 'react';
import styled from 'styled-components';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { observeCanvasSize } from './useCanvasSize';

/**
 * Wireframe solids, grown out of three.js's "webgl_materials_wireframe"
 * idea: edges are drawn in the fragment shader from barycentric coords
 * (anti-aliased core line + soft glow falloff) around a fresnel-lit glass
 * core. Vertices drift on simplex noise and swell/ripple toward the
 * pointer; a click sends a shockwave across the surface. Switching shapes
 * runs a noise dissolve with a glowing front while a particle halo orbits.
 */

/* ------------------------------------------------------------------ */
/* Geometry                                                           */
/* ------------------------------------------------------------------ */

const NO_HIDE = [0, 0, 0];
const posKey = (x, y, z) => `${Math.round(x * 1e4)}|${Math.round(y * 1e4)}|${Math.round(z * 1e4)}`;

// Torus / torus-knot index buffers emit each quad as (a,b,d) + (b,c,d).
// Hiding the shared b-d diagonal turns the triangle soup into a clean grid.
const hideQuadDiagonal = (t) => (t % 2 === 0 ? [1, 0, 0] : [0, 1, 0]);

// Hide edges shared by two coplanar triangles (pentagon fan diagonals).
const coplanarHider = (geo) => {
  const pos = geo.attributes.position;
  const index = geo.index;
  const triCount = (index ? index.count : pos.count) / 3;
  const verts = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const keys = ['', '', ''];
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const normals = [];
  const hides = [];
  const edges = new Map();

  for (let t = 0; t < triCount; t++) {
    for (let k = 0; k < 3; k++) {
      const vi = index ? index.getX(t * 3 + k) : t * 3 + k;
      verts[k].fromBufferAttribute(pos, vi);
      keys[k] = posKey(verts[k].x, verts[k].y, verts[k].z);
    }
    e1.subVectors(verts[1], verts[0]);
    e2.subVectors(verts[2], verts[0]);
    normals.push(new THREE.Vector3().crossVectors(e1, e2).normalize());
    hides.push([0, 0, 0]);
    for (let k = 0; k < 3; k++) {
      const a = keys[(k + 1) % 3];
      const b = keys[(k + 2) % 3];
      const ek = a < b ? `${a}#${b}` : `${b}#${a}`;
      if (!edges.has(ek)) edges.set(ek, []);
      edges.get(ek).push([t, k]);
    }
  }

  edges.forEach((list) => {
    if (list.length !== 2) return;
    const [[ta, ka], [tb, kb]] = list;
    if (normals[ta].dot(normals[tb]) > 0.9999) {
      hides[ta][ka] = 1;
      hides[tb][kb] = 1;
    }
  });
  return (t) => hides[t];
};

// Lattice coords [i, j] inside a subdivided triangle: weights A = 1-i/n-j/n, B = i/n, C = j/n.
const lerpTri = (out, src, n, l) => {
  const wB = l[0] / n;
  const wC = l[1] / n;
  const wA = 1 - wB - wC;
  return out.set(
    src[0].x * wA + src[1].x * wB + src[2].x * wC,
    src[0].y * wA + src[1].y * wB + src[2].y * wC,
    src[0].z * wA + src[1].z * wB + src[2].z * wC
  );
};

const emitTri = (ctx, L) => {
  for (let k = 0; k < 3; k++) {
    lerpTri(ctx.p, ctx.P, ctx.n, L[k]);
    lerpTri(ctx.q, ctx.N, ctx.n, L[k]).normalize();
    ctx.pos.push(ctx.p.x, ctx.p.y, ctx.p.z);
    ctx.nor.push(ctx.q.x, ctx.q.y, ctx.q.z);
    // Barycentrics of the *parent* triangle (so edges + glow stay continuous
    // across the flat subdivision), plus its hide flags: a hidden edge's
    // coordinate is offset by 1 and never reaches 0.
    const wB = L[k][0] / ctx.n;
    const wC = L[k][1] / ctx.n;
    ctx.bary.push(1 - wB - wC + ctx.h[0], wB + ctx.h[1], wC + ctx.h[2]);
  }
};

/**
 * Converts a regular geometry into a non-indexed, shader-wireframe-ready one:
 * barycentric coords with per-edge hide flags, optional flat subdivision (so
 * big flat faces can still bend under displacement) and a smoothed
 * displacement direction shared by coincident vertices (no cracks).
 */
const buildWireGeometry = (source, { hide = null, subdivide = 1 } = {}) => {
  const srcPos = source.attributes.position;
  const srcNor = source.attributes.normal;
  const index = source.index;
  const triCount = (index ? index.count : srcPos.count) / 3;
  const n = Math.max(1, subdivide);
  const ctx = {
    n,
    h: NO_HIDE,
    P: [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()],
    N: [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()],
    p: new THREE.Vector3(),
    q: new THREE.Vector3(),
    pos: [],
    nor: [],
    bary: [],
  };

  for (let t = 0; t < triCount; t++) {
    for (let k = 0; k < 3; k++) {
      const vi = index ? index.getX(t * 3 + k) : t * 3 + k;
      ctx.P[k].fromBufferAttribute(srcPos, vi);
      ctx.N[k].fromBufferAttribute(srcNor, vi);
    }
    ctx.h = hide ? hide(t) : NO_HIDE;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n - i; j++) {
        emitTri(ctx, [[i, j], [i + 1, j], [i, j + 1]]);
        if (i + j < n - 1) emitTri(ctx, [[i + 1, j], [i + 1, j + 1], [i, j + 1]]);
      }
    }
  }

  const count = ctx.pos.length / 3;
  const sums = new Map();
  const keys = new Array(count);
  for (let v = 0; v < count; v++) {
    const k = posKey(ctx.pos[v * 3], ctx.pos[v * 3 + 1], ctx.pos[v * 3 + 2]);
    keys[v] = k;
    let s = sums.get(k);
    if (!s) {
      s = [0, 0, 0];
      sums.set(k, s);
    }
    s[0] += ctx.nor[v * 3];
    s[1] += ctx.nor[v * 3 + 1];
    s[2] += ctx.nor[v * 3 + 2];
  }
  const dir = new Float32Array(count * 3);
  for (let v = 0; v < count; v++) {
    const s = sums.get(keys[v]);
    const len = Math.hypot(s[0], s[1], s[2]) || 1;
    dir[v * 3] = s[0] / len;
    dir[v * 3 + 1] = s[1] / len;
    dir[v * 3 + 2] = s[2] / len;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(ctx.pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(ctx.nor, 3));
  geo.setAttribute('aBary', new THREE.Float32BufferAttribute(ctx.bary, 3));
  geo.setAttribute('aDir', new THREE.BufferAttribute(dir, 3));
  geo.computeBoundingSphere();
  source.dispose();
  return geo;
};

const SHAPES = {
  torusKnot: {
    label: 'Torus Knot',
    amp: 0.032,
    freq: 1.6,
    glow: 0.7,
    build: () => buildWireGeometry(new THREE.TorusKnotGeometry(0.95, 0.3, 128, 16), { hide: hideQuadDiagonal }),
  },
  icosahedron: {
    label: 'Icosahedron',
    amp: 0.07,
    freq: 1.1,
    glow: 0.75,
    build: () => buildWireGeometry(new THREE.IcosahedronGeometry(1.42, 6)),
  },
  dodecahedron: {
    label: 'Dodecahedron',
    amp: 0.085,
    freq: 1.25,
    glow: 1.2,
    build: () => {
      const src = new THREE.DodecahedronGeometry(1.5, 0);
      return buildWireGeometry(src, { hide: coplanarHider(src), subdivide: 7 });
    },
  },
  torus: {
    label: 'Torus',
    amp: 0.045,
    freq: 1.5,
    glow: 0.8,
    build: () => {
      const src = new THREE.TorusGeometry(1.18, 0.42, 20, 72);
      src.rotateX(-Math.PI * 0.3);
      return buildWireGeometry(src, { hide: hideQuadDiagonal });
    },
  },
};

/* ------------------------------------------------------------------ */
/* Palettes                                                           */
/* ------------------------------------------------------------------ */

// Dark: HDR emission + additive-style compositing, ACES tone mapping.
// Light: premultiplied "over" compositing with darker accents (additive
// light would wash out on the light page), hue-preserving Neutral mapping.
const PALETTE = {
  dark: {
    additive: 1,
    toneMapping: THREE.ACESFilmicToneMapping,
    exposure: 1.05,
    wireA: '#5cc8d6',
    wireB: '#9b87f5',
    hot: '#9fe6f0',
    edge: '#e8789b',
    lineWidth: 1.1,
    glowWidth: 3.2,
    glowAmt: 0.28,
    boost: 1.35,
    backSide: 0.34,
    core: '#05070f',
    coreAlpha: 0.55,
    rimAlpha: 0.1,
    rimA: '#5cc8d6',
    rimB: '#9b87f5',
    rimBoost: 0.7,
    fresPow: 3,
    haloA: '#5cc8d6',
    haloB: '#9b87f5',
    haloC: '#e8789b',
    haloBoost: 1.6,
    haloOpacity: 0.8,
    auraA: '#5cc8d6',
    auraB: '#9b87f5',
    auraIntensity: 0.2,
  },
  light: {
    additive: 0,
    toneMapping: THREE.NeutralToneMapping,
    exposure: 1,
    wireA: '#0066ff',
    wireB: '#0891b2',
    hot: '#0a3d91',
    edge: '#0891b2',
    lineWidth: 1.25,
    glowWidth: 2.4,
    glowAmt: 0.22,
    boost: 1,
    backSide: 0.3,
    core: '#ffffff',
    coreAlpha: 0.4,
    rimAlpha: 0.62,
    rimA: '#0066ff',
    rimB: '#0891b2',
    rimBoost: 1,
    fresPow: 2.2,
    haloA: '#0066ff',
    haloB: '#0891b2',
    haloC: '#0066ff',
    haloBoost: 1,
    haloOpacity: 0.55,
    auraA: '#0066ff',
    auraB: '#0891b2',
    auraIntensity: 0.05,
  },
};

/* ------------------------------------------------------------------ */
/* Shaders                                                            */
/* ------------------------------------------------------------------ */

// Ashima Arts / Stefan Gustavson 3D simplex noise (MIT).
const NOISE = /* glsl */ `
vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 permute(vec4 x) { return mod289(((x * 34.0) + 1.0) * x); }
vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }
float snoise(vec3 v) {
  const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;
  i = mod289(i);
  vec4 p = permute(permute(permute(
      i.z + vec4(0.0, i1.z, i2.z, 1.0))
    + i.y + vec4(0.0, i1.y, i2.y, 1.0))
    + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  float n_ = 0.142857142857;
  vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0) * 2.0 + 1.0;
  vec4 s1 = floor(b1) * 2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);
  vec4 norm = taylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
  vec4 m = max(0.6 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
  m = m * m;
  return 42.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
}
`;

// Tone map + sRGB encode a straight (un-premultiplied) linear color.
const FINALIZE = /* glsl */ `
uniform float uAdditive;
vec3 finalizeColor(vec3 c) {
  vec4 o = vec4(c, 1.0);
  #ifdef TONE_MAPPING
    o.rgb = toneMapping(o.rgb);
  #endif
  return linearToOutputTexel(o).rgb;
}
`;

const SHAPE_VERT = /* glsl */ `
uniform float uTime;
uniform float uAmp;
uniform float uFreq;
uniform float uHover;
uniform float uBurst;
uniform float uPulseAge;
uniform float uRadius;
uniform vec3 uPointer;
uniform vec3 uPulseOrigin;

attribute vec3 aDir;
attribute vec3 aBary;

varying vec3 vBary;
varying vec3 vViewPos;
varying vec3 vNormalV;
varying float vReveal;
varying float vEnergy;
varying float vMix;

${NOISE}

void main() {
  vec3 p = position;
  float n = snoise(p * uFreq + vec3(0.0, uTime * 0.21, uTime * 0.13));
  float disp = n * uAmp * (1.0 + uBurst * 1.6);

  // Pointer: soft swell plus rings travelling outward from the hit point.
  float dist = distance(p, uPointer);
  float bulge = exp(-dist * dist * 2.4);
  float wave = sin(dist * 11.0 - uTime * 4.5) * exp(-dist * 2.2);
  disp += (bulge * 0.14 + wave * 0.035) * uHover;

  // Click shockwave.
  float pd = distance(p, uPulseOrigin);
  float rq = (pd - uPulseAge * 2.4) * 4.5;
  float ring = exp(-rq * rq) * exp(-uPulseAge * 1.3);
  disp += ring * 0.15;

  p += aDir * disp;

  float h = position.y / uRadius;
  vEnergy = clamp(bulge * uHover * 0.7 + ring * 1.3 + max(wave, 0.0) * uHover * 0.3, 0.0, 1.2);
  vReveal = clamp(0.5 - h * 0.32 + snoise(position * 1.35 + 11.7) * 0.32, 0.0, 1.0);
  vMix = clamp(0.5 + h * 0.45 + n * 0.3, 0.0, 1.0);
  vBary = aBary;
  vNormalV = normalize(normalMatrix * normal);

  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  vViewPos = mv.xyz;
  gl_Position = projectionMatrix * mv;
}
`;

const SHAPE_FRAG_COMMON = /* glsl */ `
uniform float uProgress;
uniform float uFogNear;
uniform float uFogFar;

varying vec3 vBary;
varying vec3 vViewPos;
varying vec3 vNormalV;
varying float vReveal;
varying float vEnergy;
varying float vMix;

${FINALIZE}

// Noise dissolve: visible where reveal value < threshold, glowing front band.
float reveal(float r, out float band) {
  float th = mix(-0.08, 1.1, uProgress);
  float bq = (r - th) / 0.045;
  band = exp(-bq * bq) * step(0.002, uProgress) * step(uProgress, 0.998);
  return 1.0 - smoothstep(th - 0.03, th + 0.01, r);
}

float fogFactor(float viewZ) {
  return 1.0 - smoothstep(uFogNear, uFogFar, -viewZ) * 0.82;
}
`;

const WIRE_FRAG = /* glsl */ `
uniform vec3 uColorA;
uniform vec3 uColorB;
uniform vec3 uColorHot;
uniform vec3 uColorEdge;
uniform float uLineWidth;
uniform float uGlowWidth;
uniform float uGlowAmt;
uniform float uGlowMul;
uniform float uBoost;
uniform float uSide;
uniform float uDpr;

${SHAPE_FRAG_COMMON}

void main() {
  float band;
  float vis = reveal(vReveal, band);
  float mask = max(vis, band);
  if (mask < 0.003) discard;

  // Distance to the nearest visible edge, in framebuffer pixels.
  vec3 fw = max(fwidth(vBary), vec3(1e-5));
  vec3 px = vBary / fw;
  float d = min(min(px.x, px.y), px.z);
  float hw = 0.5 * uLineWidth * uDpr;
  float core = 1.0 - smoothstep(hw - 0.5, hw + 0.8, d);
  float glow = exp(-d / (uGlowWidth * uDpr)) * uGlowAmt * uGlowMul;

  float grazing = 1.0 - clamp(abs(dot(normalize(vNormalV), normalize(-vViewPos))), 0.0, 1.0);
  float k = fogFactor(vViewPos.z) * uSide * mask * (1.0 - grazing * grazing * grazing * 0.65);
  vec3 col = mix(uColorA, uColorB, vMix);
  col = mix(col, uColorHot, clamp(vEnergy, 0.0, 1.0) * 0.55);
  col = mix(col, uColorEdge, clamp(band, 0.0, 1.0) * 0.85);

  if (uAdditive > 0.5) {
    float lum = (core * uBoost + glow) * (1.0 + vEnergy * 0.6 + band * 1.1) * k;
    gl_FragColor = vec4(finalizeColor(col * lum), clamp(core * k, 0.0, 1.0) * 0.25);
  } else {
    float a = clamp((core + glow) * k * (1.0 + vEnergy * 0.3 + band * 0.5), 0.0, 1.0);
    gl_FragColor = vec4(finalizeColor(col) * a, a);
  }
}
`;

const CORE_FRAG = /* glsl */ `
uniform vec3 uCoreColor;
uniform vec3 uRimA;
uniform vec3 uRimB;
uniform vec3 uColorHot;
uniform vec3 uColorEdge;
uniform float uCoreAlpha;
uniform float uRimAlpha;
uniform float uRimBoost;
uniform float uFresPow;

${SHAPE_FRAG_COMMON}

void main() {
  float band;
  float vis = reveal(vReveal, band);
  float mask = max(vis, band);
  if (mask < 0.003) discard;

  vec3 N = normalize(vNormalV);
  vec3 V = normalize(-vViewPos);
  float fres = pow(1.0 - clamp(abs(dot(N, V)), 0.0, 1.0), uFresPow);
  float fog = fogFactor(vViewPos.z);
  vec3 rim = mix(uRimA, uRimB, vMix);
  float cover = mix(uCoreAlpha, uRimAlpha, fres) * vis;

  if (uAdditive > 0.5) {
    // Dark tinted glass (veils the back wires) + emissive fresnel rim.
    vec3 emis = (rim * fres * uRimBoost + uColorHot * vEnergy * 0.15 + uColorEdge * band * 0.6) * fog;
    vec3 base = finalizeColor(uCoreColor) * cover;
    gl_FragColor = vec4(base + finalizeColor(emis) * mask, cover);
  } else {
    // Frosted glass with an accent rim.
    vec3 c = mix(uCoreColor, rim, fres * 0.85);
    c = mix(c, uColorHot, clamp(vEnergy, 0.0, 1.0) * 0.25);
    c = mix(c, uColorEdge, clamp(band, 0.0, 1.0) * 0.6);
    float a = clamp(cover + band * 0.35, 0.0, 1.0);
    gl_FragColor = vec4(finalizeColor(c) * a, a);
  }
}
`;

const HALO_VERT = /* glsl */ `
uniform float uTime;
uniform float uBurst;
uniform float uDpr;
uniform float uScale;

attribute vec3 aOrbit; // horizontal radius, start angle, height
attribute float aSeed;
attribute float aSize;

varying float vTwinkle;
varying float vSeed;
varying float vDepth;

void main() {
  float r = aOrbit.x * (1.0 + uBurst * 0.28);
  float ang = aOrbit.y + uTime * 0.2 / pow(max(aOrbit.x, 0.6), 1.3);
  float y = aOrbit.z * (1.0 + uBurst * 0.4) + sin(uTime * 0.5 + aSeed * 31.4) * 0.05;
  vec4 mv = modelViewMatrix * vec4(cos(ang) * r, y, sin(ang) * r, 1.0);
  gl_PointSize = aSize * uScale * uDpr / max(-mv.z, 0.1);
  vTwinkle = 0.55 + 0.45 * sin(uTime * (0.8 + aSeed * 2.2) + aSeed * 57.0);
  vSeed = aSeed;
  vDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
}
`;

const HALO_FRAG = /* glsl */ `
uniform vec3 uHaloA;
uniform vec3 uHaloB;
uniform vec3 uHaloC;
uniform float uHaloBoost;
uniform float uHaloOpacity;
uniform float uFogNear;
uniform float uFogFar;

varying float vTwinkle;
varying float vSeed;
varying float vDepth;

${FINALIZE}

void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  if (d > 1.0) discard;
  float a = exp(-d * d * 4.5) * (1.0 - d);
  float fog = 1.0 - smoothstep(uFogNear - 1.5, uFogFar + 2.0, vDepth) * 0.85;
  vec3 col = vSeed > 0.94 ? uHaloC : mix(uHaloA, uHaloB, fract(vSeed * 13.17));
  float k = a * vTwinkle * fog * uHaloOpacity;
  if (uAdditive > 0.5) {
    gl_FragColor = vec4(finalizeColor(col * k * uHaloBoost), k * 0.15);
  } else {
    gl_FragColor = vec4(finalizeColor(col) * k, k);
  }
}
`;

const AURA_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const AURA_FRAG = /* glsl */ `
uniform vec3 uAuraA;
uniform vec3 uAuraB;
uniform float uAuraIntensity;
uniform float uAuraPulse;
uniform float uTime;
varying vec2 vUv;

${FINALIZE}

void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  float falloff = pow(max(1.0 - r, 0.0), 2.4);
  vec2 dir = vec2(sin(uTime * 0.15), cos(uTime * 0.15));
  float sweep = smoothstep(-0.9, 0.9, dot(p, dir) * 1.5);
  vec3 col = mix(uAuraA, uAuraB, sweep);
  float k = falloff * uAuraIntensity * (1.0 + uAuraPulse);
  // Dither: low-intensity gradients band visibly in 8-bit otherwise.
  float dither = (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
  if (uAdditive > 0.5) {
    // alpha must cover the colour, or GPU compositing drops it on the transparent canvas
    vec3 c = max(finalizeColor(col * k) + dither, 0.0);
    gl_FragColor = vec4(c, clamp(max(c.r, max(c.g, c.b)), 0.0, 1.0));
  } else {
    float a = clamp(k + dither, 0.0, 1.0);
    gl_FragColor = vec4(finalizeColor(col) * a, a);
  }
}
`;

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

const easeInOut = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const easeOut = (x) => 1 - Math.pow(1 - x, 3);
const BASE_DIST = 6.4;
const HALO_COUNT = 1100;

const buildHaloGeometry = () => {
  const orbit = new Float32Array(HALO_COUNT * 3);
  const positions = new Float32Array(HALO_COUNT * 3);
  const seeds = new Float32Array(HALO_COUNT);
  const sizes = new Float32Array(HALO_COUNT);
  for (let i = 0; i < HALO_COUNT; i++) {
    let r;
    let y;
    if (Math.random() < 0.72) {
      // Thin orbiting disc, thicker toward the outside.
      r = 2.05 + Math.pow(Math.random(), 1.7) * 1.45;
      y = (Math.random() + Math.random() + Math.random() - 1.5) * 0.09 * (0.6 + (r - 2.05));
    } else {
      // Sparse spherical dust shell.
      const R = 1.95 + Math.random() * 1.7;
      const ct = Math.random() * 2 - 1;
      r = Math.max(0.35, R * Math.sqrt(1 - ct * ct));
      y = R * ct * 0.85;
    }
    const a = Math.random() * Math.PI * 2;
    orbit[i * 3] = r;
    orbit[i * 3 + 1] = a;
    orbit[i * 3 + 2] = y;
    positions[i * 3] = Math.cos(a) * r;
    positions[i * 3 + 1] = y;
    positions[i * 3 + 2] = Math.sin(a) * r;
    seeds[i] = Math.random();
    sizes[i] = 0.02 + Math.pow(Math.random(), 3) * 0.055;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aOrbit', new THREE.BufferAttribute(orbit, 3));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
  geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
  return geo;
};

/* ------------------------------------------------------------------ */
/* Component                                                          */
/* ------------------------------------------------------------------ */

const WireframeShapes = () => {
  const mountRef = useRef(null);
  const [shape, setShape] = useState('torusKnot');
  const shapeRef = useRef(shape);
  shapeRef.current = shape;

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return undefined;

    const motionQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    let reduced = !!(motionQuery && motionQuery.matches);
    const isLight = () => document.body.getAttribute('data-theme') === 'light';
    let palette = isLight() ? PALETTE.light : PALETTE.dark;

    /* --- renderer / scene ------------------------------------------ */
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100);
    camera.position.set(0, 0, BASE_DIST);

    const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    mount.appendChild(renderer.domElement);
    const canvas = renderer.domElement;

    const controls = new OrbitControls(camera, canvas);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.enableZoom = false;
    controls.enablePan = false;
    controls.rotateSpeed = 0.6;

    const world = new THREE.Group(); // pointer parallax tilt
    const spin = new THREE.Group(); // slow idle rotation of the solid
    world.add(spin);
    scene.add(world);

    /* --- shared uniforms -------------------------------------------- */
    const shared = {
      uTime: { value: 0 },
      uDpr: { value: Math.min(window.devicePixelRatio || 1, 2) },
      uFogNear: { value: BASE_DIST - 1.5 },
      uFogFar: { value: BASE_DIST + 1.7 },
      uAdditive: { value: 1 },
      uColorA: { value: new THREE.Color() },
      uColorB: { value: new THREE.Color() },
      uColorHot: { value: new THREE.Color() },
      uColorEdge: { value: new THREE.Color() },
      uLineWidth: { value: 1 },
      uGlowWidth: { value: 3 },
      uGlowAmt: { value: 0.4 },
      uBoost: { value: 2 },
      uCoreColor: { value: new THREE.Color() },
      uCoreAlpha: { value: 0.5 },
      uRimAlpha: { value: 0.1 },
      uRimA: { value: new THREE.Color() },
      uRimB: { value: new THREE.Color() },
      uRimBoost: { value: 1 },
      uFresPow: { value: 2.5 },
    };

    /* --- halo ------------------------------------------------------- */
    const haloUniforms = {
      uTime: shared.uTime,
      uDpr: shared.uDpr,
      uAdditive: shared.uAdditive,
      uFogNear: shared.uFogNear,
      uFogFar: shared.uFogFar,
      uScale: { value: 500 },
      uBurst: { value: 0 },
      uHaloA: { value: new THREE.Color() },
      uHaloB: { value: new THREE.Color() },
      uHaloC: { value: new THREE.Color() },
      uHaloBoost: { value: 2 },
      uHaloOpacity: { value: 0 },
    };
    const haloGeo = buildHaloGeometry();
    const haloMat = new THREE.ShaderMaterial({
      uniforms: haloUniforms,
      vertexShader: HALO_VERT,
      fragmentShader: HALO_FRAG,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      premultipliedAlpha: true,
    });
    const halo = new THREE.Points(haloGeo, haloMat);
    halo.frustumCulled = false;
    halo.renderOrder = 4;
    const haloRig = new THREE.Group();
    haloRig.rotation.set(0.42, 0, -0.2);
    haloRig.add(halo);
    world.add(haloRig);

    /* --- aura (soft backlight behind everything) -------------------- */
    const auraUniforms = {
      uTime: shared.uTime,
      uAdditive: shared.uAdditive,
      uAuraA: { value: new THREE.Color() },
      uAuraB: { value: new THREE.Color() },
      uAuraIntensity: { value: 0.2 },
      uAuraPulse: { value: 0 },
    };
    const auraGeo = new THREE.PlaneGeometry(7.5, 7.5);
    const auraMat = new THREE.ShaderMaterial({
      uniforms: auraUniforms,
      vertexShader: AURA_VERT,
      fragmentShader: AURA_FRAG,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      premultipliedAlpha: true,
    });
    const aura = new THREE.Mesh(auraGeo, auraMat);
    aura.renderOrder = 0;
    aura.frustumCulled = false;
    scene.add(aura);

    /* --- shapes ----------------------------------------------------- */
    const shapes = new Map();

    const createShape = (key) => {
      const def = SHAPES[key];
      const geometry = def.build();
      const u = {
        uProgress: { value: 0 },
        uBurst: { value: 0 },
        uHover: { value: 0 },
        uPointer: { value: new THREE.Vector3(0, 0, 50) },
        uPulseOrigin: { value: new THREE.Vector3(0, 0, 50) },
        uPulseAge: { value: 100 },
        uAmp: { value: def.amp },
        uFreq: { value: def.freq },
        uRadius: { value: geometry.boundingSphere.radius },
        uGlowMul: { value: def.glow },
      };
      const backSide = { value: palette.backSide };
      const frontSide = { value: 1 };
      const base = {
        vertexShader: SHAPE_VERT,
        transparent: true,
        depthWrite: false,
        depthTest: false,
        premultipliedAlpha: true,
      };
      const wireBackMat = new THREE.ShaderMaterial({
        ...base,
        side: THREE.BackSide,
        fragmentShader: WIRE_FRAG,
        uniforms: { ...shared, ...u, uSide: backSide },
      });
      const coreMat = new THREE.ShaderMaterial({
        ...base,
        side: THREE.FrontSide,
        fragmentShader: CORE_FRAG,
        uniforms: { ...shared, ...u },
      });
      const wireFrontMat = new THREE.ShaderMaterial({
        ...base,
        side: THREE.FrontSide,
        fragmentShader: WIRE_FRAG,
        uniforms: { ...shared, ...u, uSide: frontSide },
      });

      // Draw order: back edges -> glass core (veils them) -> front edges.
      const group = new THREE.Group();
      const wireBack = new THREE.Mesh(geometry, wireBackMat);
      const core = new THREE.Mesh(geometry, coreMat);
      const wireFront = new THREE.Mesh(geometry, wireFrontMat);
      wireBack.renderOrder = 1;
      core.renderOrder = 2;
      wireFront.renderOrder = 3;
      [wireBack, core, wireFront].forEach((m) => {
        m.frustumCulled = false;
        group.add(m);
      });
      group.visible = false;
      spin.add(group);

      const s = {
        key,
        group,
        core,
        geometry,
        materials: [wireBackMat, coreMat, wireFrontMat],
        u,
        backSide,
        t: 0,
        hover: 0,
        pulseStart: -100,
      };
      shapes.set(key, s);
      return s;
    };

    const ensureShape = (key) => shapes.get(key) || createShape(key);

    /* --- theme ------------------------------------------------------ */
    const applyTheme = () => {
      palette = isLight() ? PALETTE.light : PALETTE.dark;
      const p = palette;
      renderer.toneMapping = p.toneMapping;
      renderer.toneMappingExposure = p.exposure;
      shared.uAdditive.value = p.additive;
      shared.uColorA.value.set(p.wireA);
      shared.uColorB.value.set(p.wireB);
      shared.uColorHot.value.set(p.hot);
      shared.uColorEdge.value.set(p.edge);
      shared.uLineWidth.value = p.lineWidth;
      shared.uGlowWidth.value = p.glowWidth;
      shared.uGlowAmt.value = p.glowAmt;
      shared.uBoost.value = p.boost;
      shared.uCoreColor.value.set(p.core);
      shared.uCoreAlpha.value = p.coreAlpha;
      shared.uRimAlpha.value = p.rimAlpha;
      shared.uRimA.value.set(p.rimA);
      shared.uRimB.value.set(p.rimB);
      shared.uRimBoost.value = p.rimBoost;
      shared.uFresPow.value = p.fresPow;
      haloUniforms.uHaloA.value.set(p.haloA);
      haloUniforms.uHaloB.value.set(p.haloB);
      haloUniforms.uHaloC.value.set(p.haloC);
      haloUniforms.uHaloBoost.value = p.haloBoost;
      auraUniforms.uAuraA.value.set(p.auraA);
      auraUniforms.uAuraB.value.set(p.auraB);
      auraUniforms.uAuraIntensity.value = p.auraIntensity;
      shapes.forEach((s) => {
        s.backSide.value = p.backSide;
      });
    };
    applyTheme();

    const themeObserver = new MutationObserver(applyTheme);
    themeObserver.observe(document.body, { attributes: true, attributeFilter: ['data-theme'] });

    const onMotionPref = () => {
      reduced = !!(motionQuery && motionQuery.matches);
    };
    if (motionQuery && motionQuery.addEventListener) motionQuery.addEventListener('change', onMotionPref);

    /* --- pointer ---------------------------------------------------- */
    const pointer = new THREE.Vector2();
    const parallax = new THREE.Vector2();
    const downAt = new THREE.Vector2();
    const raycaster = new THREE.Raycaster();
    const hits = [];
    const tmpV = new THREE.Vector3();
    let pointerInside = false;
    let pendingPulse = false;
    let pulseKick = 0;

    const setPointer = (e) => {
      const r = canvas.getBoundingClientRect();
      if (!r.width || !r.height) return;
      pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    };
    const onPointerMove = (e) => {
      setPointer(e);
      pointerInside = true;
    };
    const onPointerLeave = () => {
      pointerInside = false;
    };
    const onPointerDown = (e) => {
      setPointer(e);
      pointerInside = true;
      downAt.set(e.clientX, e.clientY);
    };
    const onPointerUp = (e) => {
      if (Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) < 6) {
        setPointer(e);
        pendingPulse = true;
      }
    };
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerleave', onPointerLeave);
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointerup', onPointerUp);

    /* --- sizing ----------------------------------------------------- */
    const stopObserving = observeCanvasSize(mount, (w, h) => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const aspect = w / h;
      camera.aspect = aspect;
      camera.position.setLength(BASE_DIST * Math.max(1, 1.1 / aspect));
      camera.updateProjectionMatrix();
      renderer.setPixelRatio(dpr);
      renderer.setSize(w, h);
      const dist = camera.position.length();
      shared.uDpr.value = dpr;
      shared.uFogNear.value = dist - 1.5;
      shared.uFogFar.value = dist + 1.7;
      haloUniforms.uScale.value = h / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
    });

    /* --- loop ------------------------------------------------------- */
    let activeKey = SHAPES[shapeRef.current] ? shapeRef.current : 'torusKnot';
    ensureShape(activeKey);

    let raf = 0;
    let running = false;
    let last = 0;
    let clock = 0; // real seconds (interaction timing)
    let drift = 0; // auto-motion time, slowed under reduced motion

    const frame = (now) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
      last = now;
      clock += dt;
      drift += dt * (reduced ? 0.12 : 1);
      shared.uTime.value = drift;

      const wanted = shapeRef.current;
      if (wanted !== activeKey && SHAPES[wanted]) {
        activeKey = wanted;
        ensureShape(activeKey);
      }

      /* transitions: outgoing dissolves outward, incoming swirls in */
      const dur = reduced ? 0.45 : 1.1;
      let othersMax = 0;
      shapes.forEach((s) => {
        if (s.key !== activeKey) othersMax = Math.max(othersMax, s.t);
      });
      let burst = 0;
      shapes.forEach((s) => {
        const incoming = s.key === activeKey;
        if (incoming) {
          if (othersMax < 0.6 || s.t > 0) s.t = Math.min(1, s.t + dt / dur);
        } else {
          s.t = Math.max(0, s.t - dt / (dur * 0.85));
          s.hover += (0 - s.hover) * Math.min(1, dt * 6);
          s.u.uHover.value = s.hover;
        }
        s.group.visible = s.t > 0;
        if (!s.group.visible) return;
        const e = easeInOut(s.t);
        const b = Math.sin(Math.PI * s.t);
        burst = Math.max(burst, b);
        s.u.uProgress.value = e;
        s.u.uBurst.value = b * (reduced ? 0.3 : 1);
        s.u.uPulseAge.value = clock - s.pulseStart;
        s.group.scale.setScalar(incoming ? 0.8 + 0.2 * easeOut(s.t) : 1.16 - 0.16 * e);
        s.group.rotation.y = (incoming ? 1 : -0.6) * (1 - e) * (reduced ? 0.2 : 1.1);
      });

      /* pointer ripple + click pulse on the active solid */
      const active = shapes.get(activeKey);
      if (active) {
        let hit = null;
        if ((pointerInside || pendingPulse) && active.t > 0.4) {
          scene.updateMatrixWorld();
          raycaster.setFromCamera(pointer, camera);
          hits.length = 0;
          raycaster.intersectObject(active.core, false, hits);
          if (hits.length) hit = hits[0];
        }
        const hoverTarget = hit && pointerInside ? 1 : 0;
        active.hover += (hoverTarget - active.hover) * Math.min(1, dt * (hoverTarget ? 5 : 2.5));
        if (hit) {
          active.group.worldToLocal(tmpV.copy(hit.point));
          if (active.hover < 0.08) active.u.uPointer.value.copy(tmpV);
          else active.u.uPointer.value.lerp(tmpV, Math.min(1, dt * 14));
          if (pendingPulse) {
            active.u.uPulseOrigin.value.copy(tmpV);
            active.pulseStart = clock;
            pulseKick = 1;
          }
        }
        active.u.uHover.value = active.hover;
      }
      pendingPulse = false;
      pulseKick *= Math.exp(-dt * 3);

      /* idle motion + parallax */
      const k = 1 - Math.exp(-dt * 3);
      parallax.x += ((pointerInside ? pointer.x : 0) - parallax.x) * k;
      parallax.y += ((pointerInside ? pointer.y : 0) - parallax.y) * k;
      world.rotation.x = -parallax.y * 0.2;
      world.rotation.y = parallax.x * 0.28;
      haloRig.position.set(-parallax.x * 0.25, -parallax.y * 0.15, 0);
      spin.rotation.y += dt * (reduced ? 0 : 0.16);
      spin.rotation.x = Math.sin(drift * 0.17) * 0.22;
      spin.rotation.z = Math.cos(drift * 0.11) * 0.08;

      const hover = active ? active.hover : 0;
      haloUniforms.uBurst.value = burst * 0.9 + pulseKick * 0.35;
      haloUniforms.uHaloOpacity.value = palette.haloOpacity * Math.min(1, clock / 1.4);
      auraUniforms.uAuraPulse.value = burst * 0.5 + hover * 0.2 + pulseKick * 0.4;

      // Backlight sits behind the solid, always facing the camera.
      aura.position.copy(camera.position).normalize().multiplyScalar(-2);
      aura.quaternion.copy(camera.quaternion);

      controls.update();
      renderer.render(scene, camera);
    };

    const start = () => {
      if (running) return;
      running = true;
      last = performance.now();
      raf = requestAnimationFrame(frame);
    };
    const stop = () => {
      running = false;
      cancelAnimationFrame(raf);
    };

    let inView = true;
    let tabVisible = !document.hidden;
    const syncRunning = () => (inView && tabVisible ? start() : stop());
    const io = typeof IntersectionObserver !== 'undefined'
      ? new IntersectionObserver(([entry]) => {
        inView = entry.isIntersecting;
        syncRunning();
      }, { threshold: 0.01 })
      : null;
    if (io) io.observe(mount);
    const onVisibility = () => {
      tabVisible = !document.hidden;
      syncRunning();
    };
    document.addEventListener('visibilitychange', onVisibility);
    syncRunning();

    return () => {
      stop();
      if (io) io.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      themeObserver.disconnect();
      if (motionQuery && motionQuery.removeEventListener) motionQuery.removeEventListener('change', onMotionPref);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointerup', onPointerUp);
      stopObserving();
      controls.dispose();
      shapes.forEach((s) => {
        s.geometry.dispose();
        s.materials.forEach((m) => m.dispose());
      });
      shapes.clear();
      haloGeo.dispose();
      haloMat.dispose();
      auraGeo.dispose();
      auraMat.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      if (canvas.parentNode === mount) mount.removeChild(canvas);
    };
  }, []);

  return (
    <Wrap>
      <Canvas ref={mountRef} />
      <Toolbar>
        {Object.keys(SHAPES).map((key) => (
          <ShapeBtn key={key} $active={shape === key} onClick={() => setShape(key)}>
            {SHAPES[key].label}
          </ShapeBtn>
        ))}
      </Toolbar>
    </Wrap>
  );
};

export default WireframeShapes;

const Wrap = styled.div`
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 420px;
`;

// Absolutely positioned so it fills Wrap's min-height (a % height would
// collapse to the canvas' intrinsic 150px inside the flex panel).
const Canvas = styled.div`
  position: absolute;
  inset: 0;
  cursor: grab;
  &:active { cursor: grabbing; }
  canvas { display: block; }
  /* soft vignette so the orbiting halo melts into the card edges */
  -webkit-mask-image: radial-gradient(ellipse 58% 60% at 50% 50%, #000 70%, transparent 100%);
  mask-image: radial-gradient(ellipse 58% 60% at 50% 50%, #000 70%, transparent 100%);
`;

const Toolbar = styled.div`
  position: absolute;
  top: 10px; left: 10px;
  display: flex; flex-wrap: wrap; gap: 6px;
`;

const ShapeBtn = styled.button`
  font-family: var(--font-mono);
  font-size: 10.5px;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid ${({ $active }) => ($active ? 'var(--accent-1)' : 'var(--glass-border-strong)')};
  background: ${({ $active }) => ($active ? 'var(--button-background-color)' : 'var(--card-bg-color)')};
  color: ${({ $active }) => ($active ? 'var(--tittle-color)' : 'var(--text-color)')};
  cursor: pointer;
  transition: all 0.15s;
  &:hover { border-color: var(--accent-1); color: var(--tittle-color); }
`;
