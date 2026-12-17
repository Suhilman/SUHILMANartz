import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import styled from 'styled-components';
import * as THREE from 'three';
import Globe from 'react-globe.gl';

/**
 * Night globe parked over Indonesia.
 *
 * - Continents are drawn by a custom shader as a dot-matrix derived from the
 *   blue-marble texture (land/ocean is classified per dot), with Indonesia
 *   lit in the accent colour, a slow scan sweep and a fresnel rim.
 * - Jakarta / Ciawi link to the three SATRIA-1 HUB sites in Papua with
 *   animated arcs, pulsing rings and glowing markers + light beacons.
 * - A small stylised SATRIA-1 sits on its 146°E slot and beams down to the
 *   HUBs, on a dashed equatorial orbit line.
 */

const EARTH_TEXTURE = 'https://unpkg.com/three-globe/example/img/earth-blue-marble.jpg';
const GLOBE_R = 100; // three-globe's internal radius (scene units)
const HOME = { lat: 8, lng: 122, altitude: 1.9 };
// Narrow screens: pull back and shift east so Papua + SATRIA-1 stay in frame.
const HOME_NARROW = { lat: 7, lng: 127, altitude: 2.45 };
const homeFor = (width) => (width < 520 ? HOME_NARROW : HOME);
const INTRO_FROM = { lat: 26, lng: 66, altitude: 3.3 };
const INTRO_MS = 2600;
const RECENTER_MS = 1600;
const MIN_ALT = 1.1;
const MAX_ALT = 3.4;
const MIN_HEIGHT = 300;
const MAX_HEIGHT = 440;
// Gentle sway (±~22° over ~70 s) instead of a full spin, so Indonesia stays in frame.
const SWAY_OMEGA = (2 * Math.PI) / 70;
const SWAY_PEAK = 0.33; // OrbitControls.autoRotateSpeed units
const RENDERER_CONFIG = { antialias: true, alpha: true, powerPreference: 'high-performance' };
const REDUCED_QUERY = '(prefers-reduced-motion: reduce)';
// Additive colour, but alpha accumulates too, so glow over the transparent
// canvas survives GPU compositing (rgb never exceeds alpha).
const GLOW_BLENDING = {
  blending: THREE.CustomBlending,
  blendEquation: THREE.AddEquation,
  blendSrc: THREE.SrcAlphaFactor,
  blendDst: THREE.OneFactor,
  blendSrcAlpha: THREE.OneFactor,
  blendDstAlpha: THREE.OneFactor,
};

const CYAN = '#5cc8d6';
const VIOLET = '#9b87f5';
const ATMOS_DARK = '#5cc8d6';
const ATMOS_LIGHT = '#0891b2';
const CYAN_RGB = '92, 200, 214';
const VIOLET_RGB = '155, 135, 245';

const SITES = [
  { id: 'jakarta', name: 'Jakarta', kind: 'base', lat: -6.2088, lng: 106.8456, pin: 'nw' },
  { id: 'ciawi', name: 'Ciawi · Bogor', kind: 'base', lat: -6.656, lng: 106.856, pin: 'sw' },
  { id: 'manokwari', name: 'Manokwari', tag: 'HUB', kind: 'hub', lat: -0.8615, lng: 134.062, pin: 'nw' },
  { id: 'jayapura', name: 'Jayapura', tag: 'HUB', kind: 'hub', lat: -2.5337, lng: 140.7181, pin: 'sw' },
  { id: 'timika', name: 'Timika', tag: 'HUB', kind: 'hub', lat: -4.5468, lng: 136.8883, pin: 's' },
];
const ORIGIN = SITES[0];
const HUBS = SITES.filter((s) => s.kind === 'hub');
const SAT = { id: 'satria-1', name: 'SATRIA-1', tag: '146°E', kind: 'sat', lat: 0, lng: 146, alt: 0.55, pin: 'n' };

const ARC_ALT = { manokwari: 0.17, jayapura: 0.24, timika: 0.12 };
const arcEnds = (h) => ({
  startLat: ORIGIN.lat,
  startLng: ORIGIN.lng,
  endLat: h.lat,
  endLng: h.lng,
  alt: ARC_ALT[h.id],
});
const solid = { dashLength: 1, dashGap: 0, initialGap: 0, animTime: 0 };
// Faint permanent trace + a bright travelling "packet" per link.
const ARCS = HUBS.flatMap((h, i) => [
  {
    ...arcEnds(h),
    ...solid,
    id: `${h.id}-trace`,
    color: [`rgba(${VIOLET_RGB}, 0.22)`, `rgba(${CYAN_RGB}, 0.32)`],
    stroke: 0.3,
  },
  {
    ...arcEnds(h),
    id: `${h.id}-packet`,
    color: [`rgba(${VIOLET_RGB}, 0.95)`, `rgba(${CYAN_RGB}, 1)`],
    stroke: 0.55,
    dashLength: 0.24,
    dashGap: 0.76,
    initialGap: i * 0.33,
    animTime: 2300 + i * 350,
  },
]);
// Reduced motion: no travelling dashes, just a clear static link.
const ARCS_STATIC = HUBS.map((h) => ({
  ...arcEnds(h),
  ...solid,
  id: `${h.id}-static`,
  color: [`rgba(${VIOLET_RGB}, 0.7)`, `rgba(${CYAN_RGB}, 0.85)`],
  stroke: 0.38,
}));

const RINGS = [
  { lat: ORIGIN.lat, lng: ORIGIN.lng, rgb: VIOLET_RGB, maxR: 4.2, speed: 2.2, period: 2100 },
  ...HUBS.map((h, i) => ({ lat: h.lat, lng: h.lng, rgb: CYAN_RGB, maxR: 3, speed: 1.6, period: 1700 + i * 260 })),
];
const NO_RINGS = [];
const ringColor = (d) => (t) => `rgba(${d.rgb}, ${(Math.pow(Math.max(0, 1 - t), 1.6) * 0.85).toFixed(3)})`;

const toXYZ = (lat, lng, alt = 0) => {
  const phi = ((90 - lat) * Math.PI) / 180;
  const theta = ((90 - lng) * Math.PI) / 180;
  const r = GLOBE_R * (1 + alt);
  return new THREE.Vector3(
    r * Math.sin(phi) * Math.cos(theta),
    r * Math.cos(phi),
    r * Math.sin(phi) * Math.sin(theta),
  );
};

// Labels are plain DOM overlays projected every frame. (globe.gl bundles its
// own copy of three, which breaks three-globe's HTML layer occlusion check.)
// On narrow screens the three HUBs (and Ciawi) collapse into one chip.
const PAPUA_HUBS = { id: 'papua-hubs', name: 'Papua', tag: '3 HUB', kind: 'hub', lat: -2.6, lng: 137.4, pin: 's', only: 'narrow' };
const LABELS = [
  ...SITES.map((s) => ({ ...s, alt: 0.008, only: s.id === 'jakarta' ? undefined : 'wide' })),
  { ...PAPUA_HUBS, alt: 0.008 },
  SAT,
].map((d) => ({
  ...d,
  pos: toXYZ(d.lat, d.lng, d.alt),
}));

const pinClass = (d, pin) => `gl-pin gl-pin--${pin} gl-pin--${d.kind}${d.only ? ` gl-pin--only-${d.only}` : ''}`;

// Point label chips away from the nearest canvas edge so they never clip.
const edgeAwarePin = (pin, x, w, flipped) => {
  const margin = flipped ? 105 : 125;
  if (x > w - margin) {
    if (pin.includes('e')) return pin.replace('e', 'w');
    if (pin === 'n' || pin === 's') return `${pin}w`;
  } else if (x < margin) {
    if (pin.includes('w')) return pin.replace('w', 'e');
    if (pin === 'n' || pin === 's') return `${pin}e`;
  }
  return pin;
};

// Is `p` hidden behind the globe when seen from `cam`? (segment/sphere test)
const occluded = (p, cam) => {
  const dx = p.x - cam.x;
  const dy = p.y - cam.y;
  const dz = p.z - cam.z;
  const dd = dx * dx + dy * dy + dz * dz;
  const t = -(cam.x * dx + cam.y * dy + cam.z * dz) / dd;
  if (t <= 0 || t >= 1) return false;
  const cx = cam.x + dx * t;
  const cy = cam.y + dy * t;
  const cz = cam.z + dz * t;
  return cx * cx + cy * cy + cz * cz < GLOBE_R * GLOBE_R * 0.998;
};

const fmtPov = ({ lat, lng, altitude }) => {
  const lon = ((((lng + 180) % 360) + 360) % 360) - 180;
  const km = Math.round(altitude * 6371).toLocaleString('en-US');
  return `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? 'N' : 'S'}  ${Math.abs(lon).toFixed(2)}°${lon >= 0 ? 'E' : 'W'}  ·  ALT ${km} KM`;
};

/* ------------------------------------------------------------------ */
/* Shaders                                                             */
/* ------------------------------------------------------------------ */

const GLOBE_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormalV;
  varying vec3 vViewPos;
  void main() {
    vUv = uv;
    vNormalV = normalize(normalMatrix * normal);
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vViewPos = mv.xyz;
    gl_Position = projectionMatrix * mv;
  }
`;

const GLOBE_FRAG = /* glsl */ `
  uniform sampler2D uMap;
  uniform float uHasMap;
  uniform float uReveal;
  uniform float uTime;
  uniform float uLight;
  uniform vec3 uOceanDeep;
  uniform vec3 uOceanLit;
  uniform vec3 uLandFill;
  uniform vec3 uDot;
  uniform vec3 uCyan;
  uniform vec3 uViolet;
  varying vec2 vUv;
  varying vec3 vNormalV;
  varying vec3 vViewPos;

  #define PI 3.141592653589793
  #define ROWS 150.0

  // Blue-marble oceans are strongly blue-dominant; land, desert and ice are not.
  float landOf(vec3 c) {
    float ratio = c.b / (max(c.r, c.g) + 0.02);
    return 1.0 - smoothstep(1.05, 1.35, ratio);
  }

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  void main() {
    vec3 N = normalize(vNormalV);
    vec3 V = normalize(-vViewPos);
    vec3 L = normalize(vec3(-0.5, 0.6, 0.65));
    float diff = smoothstep(-0.25, 1.0, dot(N, L));
    float shade = 0.22 + 0.78 * diff;
    float fres = pow(1.0 - max(dot(N, V), 0.0), 3.0);

    float latDeg = (vUv.y - 0.5) * 180.0;
    float lngDeg = vUv.x * 360.0 - 180.0;

    // Ocean + faint 10° graticule
    vec3 ocean = mix(uOceanDeep, uOceanLit, shade);
    ocean = mix(ocean, ocean * 1.5 + vec3(0.004, 0.008, 0.016), uLight * 0.6);
    vec2 g = vec2(lngDeg, latDeg) / 10.0;
    vec2 gd = abs(fract(g - 0.5) - 0.5) / max(fwidth(g), vec2(1e-4));
    float grid = (1.0 - min(min(gd.x, gd.y), 1.0)) * (1.0 - smoothstep(60.0, 85.0, abs(latDeg)));

    // Dot matrix on an equal-area-ish grid (columns shrink with latitude)
    float row = floor(vUv.y * ROWS);
    float rowLat = ((row + 0.5) / ROWS - 0.5) * PI;
    float cols = max(4.0, floor(ROWS * 2.0 * cos(rowLat)));
    float col = floor(vUv.x * cols);
    vec2 cell = vec2((col + 0.5) / cols, (row + 0.5) / ROWS);
    vec2 local = (vUv - cell) * vec2(cols, ROWS);
    float aa = clamp(length(fwidth(vUv * vec2(cols, ROWS))) * 0.75, 0.02, 0.6);
    float rad = 0.34;
    float dotShape = 1.0 - smoothstep(rad - aa, rad + aa, length(local));
    // Once dots get sub-pixel, fade to their average coverage (no moire)
    dotShape = mix(dotShape, PI * rad * rad, smoothstep(0.25, 0.55, aa));

    float reveal = uHasMap * uReveal;
    float landCell = landOf(textureLod(uMap, cell, 1.5).rgb) * reveal;
    float landFill = landOf(texture2D(uMap, vUv).rgb) * reveal;

    // Indonesia bounding region (95..141E, 11S..6N) with a soft falloff
    float dx = max(abs(lngDeg - 118.0) - 23.0, 0.0);
    float dy = max(abs(latDeg + 2.5) - 8.5, 0.0);
    float idn = 1.0 - smoothstep(0.0, 9.0, length(vec2(dx, dy)));

    // Slow eastward scan sweep with a trailing glow
    float sweep = exp(-fract(uTime * 0.028 - (lngDeg + 180.0) / 360.0) * 22.0);
    float twinkle = 0.82 + 0.18 * sin(uTime * 1.3 + hash12(cell * 517.0) * 6.2831);

    vec3 color = ocean;
    color += uCyan * grid * 0.03 * (0.4 + shade);
    color += uCyan * sweep * 0.03 * (1.0 - landFill);
    color = mix(color, uLandFill * (0.45 + 0.75 * shade), landFill * 0.6);

    vec3 dotColor = mix(uDot, uCyan, idn);
    float dotI = dotShape * landCell * (0.35 + 0.65 * shade) * twinkle
      * (1.0 + sweep * 0.9) * mix(0.8, 1.45, idn);
    color += dotColor * dotI;

    vec3 H = normalize(L + V);
    color += uCyan * pow(max(dot(N, H), 0.0), 60.0) * (1.0 - landFill) * 0.2;

    vec3 rim = mix(uCyan, uViolet, (1.0 - smoothstep(-0.8, 0.2, N.y)) * 0.6);
    color += rim * fres * 0.6;

    gl_FragColor = vec4(color, 1.0);
    #include <colorspace_fragment>
  }
`;

const MARKER_VERT = /* glsl */ `
  uniform float uTime;
  uniform float uViewportHalfH;
  attribute vec3 aColor;
  attribute float aSize;
  attribute float aPhase;
  attribute float aSurface;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vPulse;
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vec4 mv = viewMatrix * world;
    gl_Position = projectionMatrix * mv;
    // Surface markers fade out as they roll over the horizon
    float facing = dot(normalize(world.xyz), cameraPosition) - GLOBE_R;
    vAlpha = mix(1.0, smoothstep(0.0, 12.0, facing), aSurface);
    vPulse = 0.72 + 0.28 * sin(uTime * 2.0 + aPhase);
    vColor = aColor;
    gl_PointSize = aSize * projectionMatrix[1][1] * uViewportHalfH / max(-mv.z, 1.0);
  }
`;

const MARKER_FRAG = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  varying float vPulse;
  void main() {
    float r = length(gl_PointCoord - 0.5) * 2.0;
    if (r > 1.0) discard;
    float core = 1.0 - smoothstep(0.08, 0.17, r);
    float ring = (1.0 - smoothstep(0.0, 0.05, abs(r - 0.36))) * 0.45;
    float halo = exp(-r * r * 6.0) * 0.6 * vPulse;
    vec3 color = mix(vColor, vec3(1.0), core * 0.75);
    gl_FragColor = vec4(color, (core + ring + halo) * vAlpha);
    #include <colorspace_fragment>
  }
`;

// Camera-facing strips: HUB light beacons (kind 0) and satellite downlinks (kind 1).
const BEAM_VERT = /* glsl */ `
  attribute vec3 aStart;
  attribute vec3 aEnd;
  attribute vec2 aWidth;
  attribute float aKind;
  attribute float aPhase;
  varying float vT;
  varying float vAW;
  varying float vW;
  varying float vKind;
  varying float vPhase;
  varying float vVis;
  void main() {
    float t = position.y;
    vec3 p = mix(aStart, aEnd, t);
    vec3 dir = normalize(aEnd - aStart);
    vec3 side = cross(dir, normalize(cameraPosition - p));
    side /= max(length(side), 1e-4);
    float w = mix(aWidth.x, aWidth.y, t);
    p += side * position.x * w;
    vT = t;
    vAW = position.x * w;
    vW = w;
    vKind = aKind;
    vPhase = aPhase;
    vVis = aKind < 0.5 ? smoothstep(GLOBE_R, GLOBE_R + 10.0, dot(normalize(aStart), cameraPosition)) : 1.0;
    gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(p, 1.0);
  }
`;

const BEAM_FRAG = /* glsl */ `
  uniform float uTime;
  uniform vec3 uCyan;
  uniform vec3 uViolet;
  varying float vT;
  varying float vAW;
  varying float vW;
  varying float vKind;
  varying float vPhase;
  varying float vVis;
  void main() {
    float across = vAW / max(vW, 1e-4) * 2.0;
    float soft = max(1.0 - across * across, 0.0);
    vec3 color;
    float a;
    if (vKind < 0.5) {
      float flicker = 0.8 + 0.2 * sin(uTime * 3.0 + vPhase);
      color = mix(vec3(1.0), uCyan, smoothstep(0.0, 0.35, vT));
      a = soft * soft * pow(1.0 - vT, 1.8) * flicker * 0.9 * vVis;
    } else {
      float p = fract(vT * 2.2 - uTime * 0.45 + vPhase);
      float band = smoothstep(0.0, 0.05, p) * (1.0 - smoothstep(0.05, 0.22, p));
      float ends = smoothstep(0.0, 0.08, vT) * (1.0 - smoothstep(0.9, 1.0, vT));
      color = mix(uViolet, uCyan, vT);
      a = (0.05 + 0.4 * band) * pow(soft, 0.75) * ends;
    }
    gl_FragColor = vec4(color, a);
    #include <colorspace_fragment>
  }
`;

const STAR_VERT = /* glsl */ `
  uniform float uTime;
  uniform float uPixelRatio;
  attribute float aSize;
  attribute float aPhase;
  attribute float aTint;
  varying float vAlpha;
  varying float vTint;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = aSize * uPixelRatio;
    vAlpha = 0.35 + 0.65 * (0.5 + 0.5 * sin(uTime * (0.4 + aTint * 0.9) + aPhase));
    vTint = aTint;
  }
`;

const STAR_FRAG = /* glsl */ `
  uniform vec3 uCyan;
  uniform vec3 uViolet;
  varying float vAlpha;
  varying float vTint;
  void main() {
    float r = length(gl_PointCoord - 0.5) * 2.0;
    if (r > 1.0) discard;
    vec3 color = mix(vec3(0.82, 0.88, 1.0), mix(uViolet, uCyan, vTint), 0.35);
    gl_FragColor = vec4(color, pow(1.0 - r, 2.0) * vAlpha * 0.8);
    #include <colorspace_fragment>
  }
`;

/* ------------------------------------------------------------------ */
/* Scene builders                                                      */
/* ------------------------------------------------------------------ */

const createGlobeMaterial = (shared) =>
  new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: null },
      uHasMap: { value: 0 },
      uReveal: { value: 0 },
      uTime: shared.uTime,
      uLight: { value: 0 },
      uOceanDeep: { value: new THREE.Color('#02050b') },
      uOceanLit: { value: new THREE.Color('#0b1a30') },
      uLandFill: { value: new THREE.Color('#15243c') },
      uDot: { value: new THREE.Color('#56698f') },
      uCyan: { value: new THREE.Color(CYAN) },
      uViolet: { value: new THREE.Color(VIOLET) },
    },
    vertexShader: GLOBE_VERT,
    fragmentShader: GLOBE_FRAG,
  });

const buildStrips = (strips, seg) => {
  const perStrip = (seg + 1) * 2;
  const total = strips.length * perStrip;
  const position = new Float32Array(total * 3);
  const aStart = new Float32Array(total * 3);
  const aEnd = new Float32Array(total * 3);
  const aWidth = new Float32Array(total * 2);
  const aKind = new Float32Array(total);
  const aPhase = new Float32Array(total);
  const index = [];
  strips.forEach((s, si) => {
    for (let k = 0; k <= seg; k++) {
      for (let side = 0; side < 2; side++) {
        const v = si * perStrip + k * 2 + side;
        position[v * 3] = side === 0 ? -0.5 : 0.5;
        position[v * 3 + 1] = k / seg;
        s.start.toArray(aStart, v * 3);
        s.end.toArray(aEnd, v * 3);
        aWidth[v * 2] = s.w0;
        aWidth[v * 2 + 1] = s.w1;
        aKind[v] = s.kind;
        aPhase[v] = s.phase;
      }
      if (k < seg) {
        const a = si * perStrip + k * 2;
        index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geo.setAttribute('aStart', new THREE.BufferAttribute(aStart, 3));
  geo.setAttribute('aEnd', new THREE.BufferAttribute(aEnd, 3));
  geo.setAttribute('aWidth', new THREE.BufferAttribute(aWidth, 2));
  geo.setAttribute('aKind', new THREE.BufferAttribute(aKind, 1));
  geo.setAttribute('aPhase', new THREE.BufferAttribute(aPhase, 1));
  geo.setIndex(index);
  return geo;
};

const buildNetwork = (shared) => {
  const group = new THREE.Group();
  group.name = 'satria-network';
  const disposables = [];
  const keep = (x) => {
    disposables.push(x);
    return x;
  };
  const defines = { GLOBE_R: GLOBE_R.toFixed(1) };
  const satPos = toXYZ(SAT.lat, SAT.lng, SAT.alt);

  // Glowing markers (sites + satellite)
  const markers = [
    ...SITES.map((s, i) => ({
      pos: toXYZ(s.lat, s.lng, 0.004),
      color: s.kind === 'hub' ? CYAN : VIOLET,
      size: s.id === 'jakarta' ? 11 : s.kind === 'hub' ? 9.5 : 7,
      phase: i * 1.7,
      surface: 1,
    })),
    { pos: satPos, color: VIOLET, size: 14, phase: 0.5, surface: 0 },
  ];
  const n = markers.length;
  const mPos = new Float32Array(n * 3);
  const mCol = new Float32Array(n * 3);
  const mSize = new Float32Array(n);
  const mPhase = new Float32Array(n);
  const mSurf = new Float32Array(n);
  const tmpColor = new THREE.Color();
  markers.forEach((m, i) => {
    m.pos.toArray(mPos, i * 3);
    tmpColor.set(m.color).toArray(mCol, i * 3);
    mSize[i] = m.size;
    mPhase[i] = m.phase;
    mSurf[i] = m.surface;
  });
  const mGeo = keep(new THREE.BufferGeometry());
  mGeo.setAttribute('position', new THREE.BufferAttribute(mPos, 3));
  mGeo.setAttribute('aColor', new THREE.BufferAttribute(mCol, 3));
  mGeo.setAttribute('aSize', new THREE.BufferAttribute(mSize, 1));
  mGeo.setAttribute('aPhase', new THREE.BufferAttribute(mPhase, 1));
  mGeo.setAttribute('aSurface', new THREE.BufferAttribute(mSurf, 1));
  const mMat = keep(
    new THREE.ShaderMaterial({
      uniforms: { uTime: shared.uTime, uViewportHalfH: shared.uViewportHalfH },
      defines,
      vertexShader: MARKER_VERT,
      fragmentShader: MARKER_FRAG,
      transparent: true,
      depthWrite: false,
      ...GLOW_BLENDING,
    }),
  );
  const markerPoints = new THREE.Points(mGeo, mMat);
  markerPoints.renderOrder = 4;
  markerPoints.frustumCulled = false;
  group.add(markerPoints);

  // HUB beacons + downlink cones from the satellite
  const strips = [
    ...HUBS.map((h, i) => ({
      start: toXYZ(h.lat, h.lng, 0.003),
      end: toXYZ(h.lat, h.lng, 0.13),
      w0: 1.5,
      w1: 0.25,
      kind: 0,
      phase: i * 2.1,
    })),
    ...HUBS.map((h, i) => ({
      start: satPos,
      end: toXYZ(h.lat, h.lng, 0.004),
      w0: 0.9,
      w1: 6.5,
      kind: 1,
      phase: i * 0.37,
    })),
  ];
  const bGeo = keep(buildStrips(strips, 10));
  const bMat = keep(
    new THREE.ShaderMaterial({
      uniforms: {
        uTime: shared.uTime,
        uCyan: { value: new THREE.Color(CYAN) },
        uViolet: { value: new THREE.Color(VIOLET) },
      },
      defines,
      vertexShader: BEAM_VERT,
      fragmentShader: BEAM_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      ...GLOW_BLENDING,
    }),
  );
  const beams = new THREE.Mesh(bGeo, bMat);
  beams.renderOrder = 3;
  beams.frustumCulled = false;
  group.add(beams);

  // Stylised SATRIA-1: body, solar wings, dish facing Earth
  const sat = new THREE.Group();
  sat.position.copy(satPos);
  sat.lookAt(0, 0, 0);
  const bodyMat = keep(new THREE.MeshLambertMaterial({ color: 0xd3dae8, emissive: 0x1a2036 }));
  const panelMat = keep(
    new THREE.MeshLambertMaterial({ color: 0x343a8c, emissive: 0x23245e, side: THREE.DoubleSide }),
  );
  const body = new THREE.Mesh(keep(new THREE.BoxGeometry(2.4, 2.4, 3.2)), bodyMat);
  const panels = new THREE.Group();
  const panelGeo = keep(new THREE.BoxGeometry(7.5, 0.12, 2.6));
  const left = new THREE.Mesh(panelGeo, panelMat);
  left.position.x = -5.3;
  const right = new THREE.Mesh(panelGeo, panelMat);
  right.position.x = 5.3;
  const strut = new THREE.Mesh(keep(new THREE.CylinderGeometry(0.12, 0.12, 13, 6)), bodyMat);
  strut.rotation.z = Math.PI / 2;
  panels.add(left, right, strut);
  const dish = new THREE.Mesh(keep(new THREE.ConeGeometry(1.3, 0.9, 20, 1, true)), bodyMat);
  dish.rotation.x = -Math.PI / 2;
  dish.position.z = 2.1;
  sat.add(body, panels, dish);
  group.add(sat);

  // Dashed equatorial orbit at the satellite's altitude
  const orbitR = GLOBE_R * (1 + SAT.alt);
  const orbitPts = [];
  for (let i = 0; i <= 256; i++) {
    const a = (i / 256) * Math.PI * 2;
    orbitPts.push(new THREE.Vector3(Math.cos(a) * orbitR, 0, Math.sin(a) * orbitR));
  }
  const orbitGeo = keep(new THREE.BufferGeometry().setFromPoints(orbitPts));
  const orbitMat = keep(
    new THREE.LineDashedMaterial({
      color: CYAN,
      dashSize: 2.2,
      gapSize: 3.2,
      transparent: true,
      opacity: 0.26,
      depthWrite: false,
    }),
  );
  const orbit = new THREE.Line(orbitGeo, orbitMat);
  orbit.computeLineDistances();
  group.add(orbit);

  return {
    group,
    tick: (t) => {
      panels.rotation.x = Math.sin(t * 0.35) * 0.3;
    },
    dispose: () => disposables.forEach((d) => d.dispose()),
  };
};

const buildStars = (shared) => {
  const count = 1200;
  const pos = new Float32Array(count * 3);
  const size = new Float32Array(count);
  const phase = new Float32Array(count);
  const tint = new Float32Array(count);
  const v = new THREE.Vector3();
  for (let i = 0; i < count; i++) {
    v.randomDirection().multiplyScalar(900 + Math.random() * 700);
    v.toArray(pos, i * 3);
    size[i] = 0.6 + Math.pow(Math.random(), 3) * 2.2;
    phase[i] = Math.random() * Math.PI * 2;
    tint[i] = Math.random();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
  geo.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
  geo.setAttribute('aTint', new THREE.BufferAttribute(tint, 1));
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: shared.uTime,
      uPixelRatio: shared.uPixelRatio,
      uCyan: { value: new THREE.Color(CYAN) },
      uViolet: { value: new THREE.Color(VIOLET) },
    },
    vertexShader: STAR_VERT,
    fragmentShader: STAR_FRAG,
    transparent: true,
    depthWrite: false,
    ...GLOW_BLENDING,
  });
  const stars = new THREE.Points(geo, mat);
  stars.frustumCulled = false;
  return stars;
};

/* ------------------------------------------------------------------ */
/* Hooks                                                               */
/* ------------------------------------------------------------------ */

const readLight = () =>
  typeof document !== 'undefined' && document.body?.getAttribute('data-theme') === 'light';

const useLightTheme = () => {
  const [isLight, setIsLight] = useState(readLight);
  useEffect(() => {
    const update = () => setIsLight(readLight());
    const mo = new MutationObserver(update);
    mo.observe(document.body, { attributes: true, attributeFilter: ['data-theme'] });
    update();
    return () => mo.disconnect();
  }, []);
  return isLight;
};

const readReduced = () =>
  typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia(REDUCED_QUERY).matches;

const useReducedMotion = () => {
  const [reduced, setReduced] = useState(readReduced);
  useEffect(() => {
    if (!window.matchMedia) return undefined;
    const mq = window.matchMedia(REDUCED_QUERY);
    const update = () => setReduced(mq.matches);
    if (mq.addEventListener) mq.addEventListener('change', update);
    else mq.addListener(update);
    return () => {
      if (mq.removeEventListener) mq.removeEventListener('change', update);
      else mq.removeListener(update);
    };
  }, []);
  return reduced;
};

/* ------------------------------------------------------------------ */
/* Component                                                           */
/* ------------------------------------------------------------------ */

const BasicGlobe = () => {
  const wrapRef = useRef(null);
  const globeRef = useRef();
  const readoutRef = useRef(null);
  const starsRef = useRef(null);
  const lightRef = useRef(false);
  const reducedRef = useRef(false);
  const swayRef = useRef({ active: false, start: 0, timer: 0 });
  const pinsRef = useRef([]);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [visible, setVisible] = useState(false);
  const isLight = useLightTheme();
  const reduced = useReducedMotion();
  const hasSize = size.w > 0;

  const shared = useMemo(
    () => ({ uTime: { value: 0 }, uViewportHalfH: { value: 400 }, uPixelRatio: { value: 1 } }),
    [],
  );
  const globeMaterial = useMemo(() => createGlobeMaterial(shared), [shared]);
  useEffect(() => () => globeMaterial.dispose(), [globeMaterial]);

  // Fill the container width; square on narrow screens, capped height on wide ones.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return undefined;
    const apply = () => {
      const w = Math.round(el.clientWidth);
      if (!w) return;
      const h = Math.round(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, w)));
      setSize((s) => (s.w === w && s.h === h ? s : { w, h }));
    };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    lightRef.current = isLight;
    if (starsRef.current) starsRef.current.visible = !isLight;
    globeMaterial.uniforms.uLight.value = isLight ? 1 : 0;
  }, [isLight, globeMaterial]);

  useEffect(() => {
    reducedRef.current = reduced;
    const sway = swayRef.current;
    const globe = globeRef.current;
    if (reduced) {
      sway.active = false;
      if (globe) globe.controls().autoRotate = false;
    } else if (globe) {
      sway.active = true;
      sway.start = performance.now();
    }
  }, [reduced]);

  useEffect(() => {
    if (!hasSize) return undefined;
    const globe = globeRef.current;
    const wrap = wrapRef.current;
    const pins = pinsRef.current;
    if (!globe || !wrap) return undefined;
    const scene = globe.scene();
    const controls = globe.controls();
    const renderer = globe.renderer();
    const sway = swayRef.current;
    const timers = [];

    globe.resumeAnimation();
    controls.minDistance = GLOBE_R * (1 + MIN_ALT);
    controls.maxDistance = GLOBE_R * (1 + MAX_ALT);
    controls.autoRotate = false;

    const network = buildNetwork(shared);
    scene.add(network.group);
    const stars = buildStars(shared);
    stars.visible = !lightRef.current;
    starsRef.current = stars;
    scene.add(stars);

    let disposed = false;
    let revealStart = performance.now();
    new THREE.TextureLoader().load(EARTH_TEXTURE, (tex) => {
      if (disposed) {
        tex.dispose();
        return;
      }
      tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
      globeMaterial.uniforms.uMap.value = tex;
      globeMaterial.uniforms.uHasMap.value = 1;
      revealStart = performance.now();
    });

    // Per-frame hook: three-globe owns the render loop, so drive our uniforms
    // and the idle sway from the globe material's onBeforeRender.
    const t0 = performance.now();
    const drawSize = new THREE.Vector2();
    const camera = globe.camera();
    const proj = new THREE.Vector3();
    const pinState = LABELS.map((d) => ({ x: -1, y: -1, vis: null, pin: d.pin }));
    const placePins = (w, h) => {
      LABELS.forEach((d, i) => {
        const el = pins[i];
        if (!el) return;
        proj.copy(d.pos).project(camera);
        const x = Math.round((proj.x + 1) * 0.5 * w * 10) / 10;
        const y = Math.round((1 - proj.y) * 0.5 * h * 10) / 10;
        const vis = proj.z < 1 && !occluded(d.pos, camera.position);
        const st = pinState[i];
        const pin = edgeAwarePin(d.pin, x, w, st.pin !== d.pin);
        if (pin !== st.pin) {
          el.className = pinClass(d, pin);
          st.pin = pin;
        }
        if (st.x !== x || st.y !== y) {
          el.style.transform = `translate3d(${x}px, ${y}px, 0)`;
          st.x = x;
          st.y = y;
        }
        if (st.vis !== vis) {
          el.style.opacity = vis ? '1' : '0';
          st.vis = vis;
        }
      });
    };
    globeMaterial.onBeforeRender = (r) => {
      const now = performance.now();
      const still = reducedRef.current;
      if (!still) shared.uTime.value = (now - t0) / 1000;
      r.getDrawingBufferSize(drawSize);
      shared.uViewportHalfH.value = drawSize.y * 0.5;
      shared.uPixelRatio.value = r.getPixelRatio();
      const u = globeMaterial.uniforms;
      if (u.uHasMap.value > 0 && u.uReveal.value < 1) {
        u.uReveal.value = still ? 1 : Math.min(1, (now - revealStart) / 1100);
      }
      network.tick(shared.uTime.value);
      placePins(r.domElement.clientWidth, r.domElement.clientHeight);
      if (sway.active && !still) {
        const ramp = Math.min(1, (now - sway.start) / 5000);
        const ease = ramp * ramp * (3 - 2 * ramp);
        controls.autoRotate = true;
        controls.autoRotateSpeed = SWAY_PEAK * Math.cos(((now - sway.start) / 1000) * SWAY_OMEGA) * ease;
      } else if (controls.autoRotate) {
        controls.autoRotate = false;
      }
    };

    if (reducedRef.current) {
      globe.pointOfView(homeFor(wrap.clientWidth), 0);
    } else {
      globe.pointOfView(INTRO_FROM, 0);
      timers.push(setTimeout(() => globe.pointOfView(homeFor(wrap.clientWidth), INTRO_MS), 60));
      timers.push(
        setTimeout(() => {
          sway.active = !reducedRef.current;
          sway.start = performance.now();
        }, INTRO_MS + 200),
      );
    }
    setVisible(true);

    let lastReadout = 0;
    const onChange = () => {
      const now = performance.now();
      if (now - lastReadout < 120 || !readoutRef.current) return;
      lastReadout = now;
      readoutRef.current.textContent = fmtPov(globe.pointOfView());
    };
    const onStart = () => {
      sway.active = false;
    };
    const onEnd = () => {
      sway.active = !reducedRef.current;
      sway.start = performance.now();
    };
    controls.addEventListener('change', onChange);
    controls.addEventListener('start', onStart);
    controls.addEventListener('end', onEnd);

    // Stop rendering while offscreen or while the tab is hidden.
    let onScreen = true;
    let pageVisible = !document.hidden;
    let paused = false;
    const sync = () => {
      const run = onScreen && pageVisible;
      if (run && paused) {
        globe.resumeAnimation();
        paused = false;
      } else if (!run && !paused) {
        globe.pauseAnimation();
        paused = true;
      }
    };
    const io = new IntersectionObserver((entries) => {
      onScreen = entries[entries.length - 1].isIntersecting;
      sync();
    });
    io.observe(wrap);
    const onVisibility = () => {
      pageVisible = !document.hidden;
      sync();
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      disposed = true;
      timers.forEach(clearTimeout);
      clearTimeout(sway.timer);
      sway.active = false;
      io.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      controls.removeEventListener('change', onChange);
      controls.removeEventListener('start', onStart);
      controls.removeEventListener('end', onEnd);
      controls.autoRotate = false;
      globeMaterial.onBeforeRender = () => {};
      scene.remove(network.group);
      network.dispose();
      scene.remove(stars);
      stars.geometry.dispose();
      stars.material.dispose();
      starsRef.current = null;
      const tex = globeMaterial.uniforms.uMap.value;
      if (tex) tex.dispose();
      globeMaterial.uniforms.uMap.value = null;
      globeMaterial.uniforms.uHasMap.value = 0;
      globeMaterial.uniforms.uReveal.value = 0;
    };
  }, [hasSize, globeMaterial, shared]);

  const recenter = useCallback(() => {
    const globe = globeRef.current;
    if (!globe) return;
    const sway = swayRef.current;
    const ms = reducedRef.current ? 0 : RECENTER_MS;
    sway.active = false;
    globe.pointOfView(homeFor(wrapRef.current ? wrapRef.current.clientWidth : 1000), ms);
    clearTimeout(sway.timer);
    sway.timer = setTimeout(() => {
      sway.active = !reducedRef.current;
      sway.start = performance.now();
    }, ms + 150);
  }, []);

  return (
    <Wrap ref={wrapRef} style={{ height: size.h || 380 }} $visible={visible}>
      {hasSize && (
        <Globe
          ref={globeRef}
          width={size.w}
          height={size.h}
          rendererConfig={RENDERER_CONFIG}
          animateIn={false}
          backgroundColor="rgba(0,0,0,0)"
          globeMaterial={globeMaterial}
          showAtmosphere
          atmosphereColor={isLight ? ATMOS_LIGHT : ATMOS_DARK}
          atmosphereAltitude={0.2}
          arcsData={reduced ? ARCS_STATIC : ARCS}
          arcColor="color"
          arcAltitude="alt"
          arcStroke="stroke"
          arcDashLength="dashLength"
          arcDashGap="dashGap"
          arcDashInitialGap="initialGap"
          arcDashAnimateTime="animTime"
          arcsTransitionDuration={reduced ? 0 : 1200}
          ringsData={reduced ? NO_RINGS : RINGS}
          ringColor={ringColor}
          ringMaxRadius="maxR"
          ringPropagationSpeed="speed"
          ringRepeatPeriod="period"
          enablePointerInteraction={false}
        />
      )}

      {LABELS.map((d, i) => (
        <div
          key={d.id}
          aria-hidden="true"
          className={pinClass(d, d.pin)}
          ref={(el) => {
            pinsRef.current[i] = el;
          }}
        >
          <span className="gl-pin__line" />
          <span className="gl-pin__chip">
            <b>{d.name}</b>
            {d.tag && <em>{d.tag}</em>}
          </span>
        </div>
      ))}

      <Hud aria-hidden="true">
        <HudTitle>
          <Dot /> SATRIA-1 network
        </HudTitle>
        <Legend>
          <Swatch $color={VIOLET} /> Jakarta · Ciawi
        </Legend>
        <Legend>
          <Swatch $color={CYAN} /> HUB sites, Papua
        </Legend>
      </Hud>
      <Readout ref={readoutRef} aria-hidden="true">
        {fmtPov(HOME)}
      </Readout>
      <Recenter type="button" onClick={recenter} aria-label="Recenter the globe on Indonesia">
        <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
          <circle cx="8" cy="8" r="5" fill="none" stroke="currentColor" strokeWidth="1.4" />
          <circle cx="8" cy="8" r="1.6" fill="currentColor" />
          <path d="M8 0.5v2.5M8 13v2.5M0.5 8h2.5M13 8h2.5" stroke="currentColor" strokeWidth="1.4" />
        </svg>
        Indonesia
      </Recenter>
    </Wrap>
  );
};

export default BasicGlobe;

/* ------------------------------------------------------------------ */
/* Styles                                                              */
/* ------------------------------------------------------------------ */

const Wrap = styled.div`
  position: relative;
  width: 100%;
  overflow: hidden;
  opacity: ${({ $visible }) => ($visible ? 1 : 0)};
  transition: opacity 0.9s ease;
  cursor: grab;
  user-select: none;
  -webkit-user-select: none;
  &:active { cursor: grabbing; }

  /* Projected DOM labels */
  .gl-pin {
    position: absolute;
    left: 0;
    top: 0;
    width: 0;
    height: 0;
    opacity: 0;
    pointer-events: none;
    will-change: transform;
    transition: opacity 0.4s ease;
    font-family: var(--font-mono), ui-monospace, monospace;
  }
  .gl-pin,
  .gl-pin * {
    max-width: none !important;
  }
  .gl-pin__line {
    position: absolute;
    display: block;
    background: rgba(232, 233, 243, 0.38);
  }
  .gl-pin__chip {
    position: absolute;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    white-space: nowrap;
    padding: 3px 8px;
    font-size: 9.5px;
    line-height: 1.3;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: #e8e9f3;
    background: rgba(6, 9, 18, 0.72);
    border: 1px solid rgba(92, 200, 214, 0.3);
    border-radius: 999px;
    box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35);
    -webkit-backdrop-filter: blur(6px);
    backdrop-filter: blur(6px);
  }
  .gl-pin__chip b { font-weight: 500; }
  .gl-pin--only-narrow { display: none; }
  @media (max-width: 520px) {
    .gl-pin--only-narrow { display: block; }
    .gl-pin--only-wide { display: none; }
  }
  @media (max-width: 520px) {
    .gl-pin__chip {
      gap: 4px;
      padding: 2px 6px;
      font-size: 8px;
      letter-spacing: 0.08em;
    }
    .gl-pin__chip em { font-size: 7px; padding-left: 4px; }
  }
  .gl-pin__chip em {
    font-style: normal;
    font-size: 8.5px;
    letter-spacing: 0.16em;
    color: ${CYAN};
    padding-left: 6px;
    border-left: 1px solid rgba(92, 200, 214, 0.3);
  }
  .gl-pin--base .gl-pin__chip { border-color: rgba(155, 135, 245, 0.38); }
  .gl-pin--sat .gl-pin__chip { border-color: rgba(155, 135, 245, 0.45); }
  .gl-pin--sat .gl-pin__chip em {
    color: #b7a8ff;
    border-left-color: rgba(155, 135, 245, 0.35);
  }

  /* Leader line + chip placement per direction (line length 22px @ 35deg) */
  .gl-pin--nw .gl-pin__line,
  .gl-pin--sw .gl-pin__line {
    right: 0;
    width: 22px;
    height: 1px;
    transform-origin: 100% 50%;
  }
  .gl-pin--nw .gl-pin__line { bottom: 0; transform: rotate(35deg); }
  .gl-pin--sw .gl-pin__line { top: 0; transform: rotate(-35deg); }
  .gl-pin--nw .gl-pin__chip { right: 18px; bottom: 12.6px; transform: translateY(50%); }
  .gl-pin--sw .gl-pin__chip { right: 18px; top: 12.6px; transform: translateY(-50%); }

  .gl-pin--ne .gl-pin__line,
  .gl-pin--se .gl-pin__line {
    left: 0;
    width: 22px;
    height: 1px;
    transform-origin: 0 50%;
  }
  .gl-pin--ne .gl-pin__line { bottom: 0; transform: rotate(-35deg); }
  .gl-pin--se .gl-pin__line { top: 0; transform: rotate(35deg); }
  .gl-pin--ne .gl-pin__chip { left: 18px; bottom: 12.6px; transform: translateY(50%); }
  .gl-pin--se .gl-pin__chip { left: 18px; top: 12.6px; transform: translateY(-50%); }

  .gl-pin--e .gl-pin__line { left: 0; top: 0; width: 18px; height: 1px; }
  .gl-pin--e .gl-pin__chip { left: 20px; top: 0; transform: translateY(-50%); }
  .gl-pin--w .gl-pin__line { right: 0; top: 0; width: 18px; height: 1px; }
  .gl-pin--w .gl-pin__chip { right: 20px; top: 0; transform: translateY(-50%); }

  .gl-pin--n .gl-pin__line { left: 0; bottom: 0; width: 1px; height: 18px; }
  .gl-pin--n .gl-pin__chip { left: 0; bottom: 20px; transform: translateX(-50%); }
  .gl-pin--s .gl-pin__line { left: 0; top: 0; width: 1px; height: 18px; }
  .gl-pin--s .gl-pin__chip { left: 0; top: 20px; transform: translateX(-50%); }
`;

const Hud = styled.div`
  position: absolute;
  top: 4px;
  left: 4px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  pointer-events: none;
  font-family: var(--font-mono), ui-monospace, monospace;
`;

const HudTitle = styled.div`
  display: flex;
  align-items: center;
  gap: 7px;
  margin-bottom: 2px;
  font-size: 10px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--tittle-color);
`;

const Dot = styled.span`
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: currentColor;
  box-shadow: 0 0 8px currentColor;
`;

const Legend = styled.div`
  @media (max-width: 480px) { display: none !important; }
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 10px;
  letter-spacing: 0.06em;
  color: var(--text-muted);
`;

const Swatch = styled.i`
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: ${({ $color }) => $color};
  box-shadow: 0 0 6px ${({ $color }) => $color};
`;

const Readout = styled.div`
  position: absolute;
  left: 4px;
  bottom: 4px;
  pointer-events: none;
  font-family: var(--font-mono), ui-monospace, monospace;
  font-size: 9.5px;
  letter-spacing: 0.12em;
  white-space: pre;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
  @media (max-width: 480px) { display: none; }
`;

const Recenter = styled.button`
  position: absolute;
  right: 4px;
  bottom: 2px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  font-family: var(--font-mono), ui-monospace, monospace;
  font-size: 9.5px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--text-color);
  background: var(--card-bg-color);
  border: 1px solid var(--glass-border-strong);
  border-radius: 999px;
  cursor: pointer;
  -webkit-backdrop-filter: blur(8px);
  backdrop-filter: blur(8px);
  transition: border-color 0.2s, color 0.2s, box-shadow 0.2s;
  &:hover {
    color: var(--tittle-color);
    border-color: var(--accent-1);
    box-shadow: 0 0 14px var(--accent-glow);
  }
  &:focus-visible {
    outline: none;
    border-color: var(--accent-1);
    box-shadow: 0 0 0 3px var(--accent-glow);
  }
`;
