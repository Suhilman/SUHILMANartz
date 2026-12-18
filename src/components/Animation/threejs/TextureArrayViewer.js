import React, { useEffect, useRef, useState } from 'react';
import styled from 'styled-components';
import * as THREE from 'three';
import { observeCanvasSize } from './useCanvasSize';

/**
 * Inspired by three.js's "webgpu_textures_2d-array" example. A procedural
 * specimen (membrane, gyroid core, chambers, a few dense nodules) is
 * "acquired" slice by slice into a single `DataArrayTexture`, then shown as
 * a CT/MRI-style stack: 64 translucent slices drawn in one instanced call
 * with a GLSL3 `sampler2DArray` shader, additive light and a colormap in the
 * site palette. Hover or scrub to inspect a slice, drag to orbit, or switch
 * to a cutaway / exploded view.
 */

const SIZE = 128; // in-plane resolution
const DEPTH = 64; // layers in the array texture
const PLANE = 2.5; // slice width in world units
const HEIGHT = 1.6; // stack height in world units
const SPACING = HEIGHT / (DEPTH - 1);
const EXPLODE_GAIN = 1.6;
const FOV = 32;

const MODES = [
  { key: 'volume', label: 'Volume' },
  { key: 'cut', label: 'Cutaway' },
  { key: 'explode', label: 'Explode' },
];

const PALETTES = {
  dark: { c0: '#2a2160', c1: '#9b87f5', c2: '#5cc8d6', c3: '#effcff', tag: '#e8789b', frame: '#5cc8d6', line: '#5cc8d6' },
  light: { c0: '#9dbcf2', c1: '#0891b2', c2: '#0066ff', c3: '#0b1f4d', tag: '#d6457a', frame: '#0066ff', line: '#0f172a' },
};

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const pad2 = (n) => String(n).padStart(2, '0');
const isLightTheme = () => document.body.getAttribute('data-theme') === 'light';

/** Additive light on dark, normal blending on light. */
const setGlowBlending = (m, light) => {
  if (light) {
    m.blending = THREE.NormalBlending;
  } else {
    m.blending = THREE.CustomBlending;
    m.blendEquation = THREE.AddEquation;
    m.blendSrc = THREE.SrcAlphaFactor;
    m.blendDst = THREE.OneFactor;
    m.blendEquationAlpha = THREE.AddEquation;
    // let alpha accumulate too: macOS GPU compositing drops colour on alpha-0 pixels
    m.blendSrcAlpha = THREE.OneFactor;
    m.blendDstAlpha = THREE.OneFactor;
  }
  m.needsUpdate = true;
};

/* ------------------------------------------------------------------ */
/* Procedural volume: R = density, G = "nodule" tag                    */
/* ------------------------------------------------------------------ */

const makeNoise = (seed) => {
  const N = 32;
  const M = N - 1;
  const lattice = new Float32Array(N * N * N);
  let s = seed >>> 0;
  for (let i = 0; i < lattice.length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    lattice[i] = s / 4294967296;
  }
  const L = (x, y, z) => lattice[(z * N + y) * N + x];
  return (x, y, z) => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const zi = Math.floor(z);
    let fx = x - xi;
    let fy = y - yi;
    let fz = z - zi;
    fx = fx * fx * (3 - 2 * fx);
    fy = fy * fy * (3 - 2 * fy);
    fz = fz * fz * (3 - 2 * fz);
    const x0 = xi & M;
    const y0 = yi & M;
    const z0 = zi & M;
    const x1 = (x0 + 1) & M;
    const y1 = (y0 + 1) & M;
    const z1 = (z0 + 1) & M;
    const a = L(x0, y0, z0) + (L(x1, y0, z0) - L(x0, y0, z0)) * fx;
    const b = L(x0, y1, z0) + (L(x1, y1, z0) - L(x0, y1, z0)) * fx;
    const c = L(x0, y0, z1) + (L(x1, y0, z1) - L(x0, y0, z1)) * fx;
    const d = L(x0, y1, z1) + (L(x1, y1, z1) - L(x0, y1, z1)) * fx;
    const e = a + (b - a) * fy;
    return e + (c + (d - c) * fy - e) * fz;
  };
};

const createVolume = () => {
  const data = new Uint8Array(SIZE * SIZE * DEPTH * 2);
  const noise = makeNoise(1337);
  const RX = 1.0;
  const RY = 0.62;
  const RZ = 0.9;
  const K = 13; // gyroid frequency
  const ca = Math.cos(0.32);
  const sa = Math.sin(0.32);
  const cb = Math.cos(-0.22);
  const sb = Math.sin(-0.22);
  const chambers = [
    [0.36, 0.06, -0.22, 0.22, 0.15, 0.3],
    [-0.4, -0.06, 0.26, 0.19, 0.13, 0.26],
  ];
  const nodules = [
    [0.12, 0.28, 0.42, 0.07],
    [-0.55, 0.12, -0.32, 0.09],
    [0.62, -0.18, 0.28, 0.06],
    [-0.1, -0.3, -0.5, 0.05],
  ];

  const generateLayer = (l) => {
    const py = (l / (DEPTH - 1) - 0.5) * HEIGHT;
    for (let r = 0; r < SIZE; r++) {
      const pz = (0.5 - (r + 0.5) / SIZE) * PLANE;
      for (let c = 0; c < SIZE; c++) {
        const px = ((c + 0.5) / SIZE - 0.5) * PLANE;
        // tilt the specimen so the slices cut it obliquely
        const x = px * ca - py * sa;
        const y0 = px * sa + py * ca;
        const y = y0 * cb - pz * sb;
        const z = y0 * sb + pz * cb;
        const e = Math.sqrt((x / RX) ** 2 + (y / RY) ** 2 + (z / RZ) ** 2);
        if (e > 1.22) continue;

        // membrane: noisy ellipsoid shell
        const disp = (noise(x * 2.4 + 7, y * 2.4, z * 2.4) - 0.5) * 0.16
          + (noise(x * 5.5, y * 5.5 + 3, z * 5.5) - 0.5) * 0.05;
        const sd = (e - 1) * 0.7 + disp;
        let dens = Math.exp(-((sd / 0.026) ** 2)) * 0.92;
        const inside = clamp((0.015 - sd) / 0.03, 0, 1);

        if (inside > 0) {
          const tissue = 0.08 + 0.12 * noise(x * 4.5 + 11, y * 4.5, z * 4.5);
          // gyroid labyrinth in the core, organically warped
          const w = (noise(x * 2 + 21, y * 2, z * 2) - 0.5) * 0.9;
          const gx = x * K + w;
          const gy = y * K - w;
          const gz = z * K + w * 0.5;
          const g = Math.sin(gx) * Math.cos(gy) + Math.sin(gy) * Math.cos(gz) + Math.sin(gz) * Math.cos(gx);
          const ci = Math.sqrt((x / (RX * 0.74)) ** 2 + (y / (RY * 0.74)) ** 2 + (z / (RZ * 0.74)) ** 2);
          const walls = Math.exp(-((g / 0.5) ** 2)) * clamp((1.05 - ci) / 0.2, 0, 1);
          // two hollow chambers with bright rims
          let ch = 9;
          for (let k = 0; k < chambers.length; k++) {
            const [cx, cy, cz, rx, ry, rz] = chambers[k];
            ch = Math.min(ch, Math.sqrt(((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 + ((z - cz) / rz) ** 2) - 1);
          }
          const cavity = clamp((ch + 0.08) / 0.16, 0, 1);
          const rim = Math.exp(-((ch / 0.09) ** 2)) * 0.55;
          dens = Math.max(dens, ((tissue + walls * 0.6) * cavity + rim) * inside);
        }

        let tag = 0;
        for (let k = 0; k < nodules.length; k++) {
          const [nx, ny, nz, nr] = nodules[k];
          const dn = Math.sqrt((x - nx) ** 2 + (y - ny) ** 2 + (z - nz) ** 2) - nr;
          if (dn < 0.04) tag = Math.max(tag, clamp((0.04 - dn) / 0.06, 0, 1));
        }
        dens = Math.max(dens, tag * 0.95);

        const i = ((l * SIZE + r) * SIZE + c) * 2;
        data[i] = Math.min(255, Math.round(dens * 255));
        data[i + 1] = Math.round(tag * 255);
      }
    }
  };

  return { data, generateLayer };
};

/* ------------------------------------------------------------------ */
/* Shaders                                                             */
/* ------------------------------------------------------------------ */

const SLICE_VERT = /* glsl */ `
  in float aIndex;
  uniform float uCount;
  uniform float uSpacing;
  uniform float uExplode;
  out vec2 vUv;
  flat out float vIndex;
  void main() {
    vUv = uv;
    vIndex = aIndex;
    vec3 p = position;
    p.y += (aIndex - (uCount - 1.0) * 0.5) * uSpacing * (1.0 + uExplode * ${EXPLODE_GAIN.toFixed(2)});
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }
`;

const SLICE_FRAG = /* glsl */ `
  precision highp float;
  precision highp sampler2DArray;
  uniform sampler2DArray uVolume;
  uniform float uActive;
  uniform float uCut;
  uniform float uExplode;
  uniform float uReveal;
  uniform float uScan;
  uniform float uOpacity;
  uniform float uFocusGain;
  uniform vec3 uC0;
  uniform vec3 uC1;
  uniform vec3 uC2;
  uniform vec3 uC3;
  uniform vec3 uTag;
  uniform vec3 uFrame;
  in vec2 vUv;
  flat in float vIndex;
  out vec4 outColor;

  vec3 colormap(float d) {
    vec3 c = mix(uC0, uC1, smoothstep(0.06, 0.38, d));
    c = mix(c, uC2, smoothstep(0.38, 0.7, d));
    return mix(c, uC3, smoothstep(0.75, 1.0, d));
  }

  void main() {
    vec2 s = texture(uVolume, vec3(vUv, vIndex)).rg;
    float d = s.r;
    float tag = smoothstep(0.25, 0.85, s.g);

    float di = vIndex - uActive;
    float focus = exp(-di * di * 0.8);                       // soft highlight band
    float sharp = exp(-di * di * 3.0);                       // the inspected slice itself
    float above = smoothstep(0.4, 1.4, di);                   // slices over the cut
    float revealed = clamp(uReveal - vIndex, 0.0, 1.0);       // acquisition progress
    float front = exp(-pow((vIndex - uReveal) * 0.55, 2.0)) * uScan;

    // transfer function: the stack as a whole
    float tf = pow(smoothstep(0.05, 1.0, d), 1.35);
    float keep = mix(1.0, 0.035, above * uCut);
    float rest = mix(0.8, 0.5, uCut);
    // exploded: thin the stack to every 4th slice so the plates read separately
    float plate = 1.0 - step(0.5, mod(vIndex, 4.0));
    float exKeep = mix(1.0, max(plate, sharp), uExplode);
    float exBoost = mix(1.0, 2.6, uExplode * plate);
    float fillA = tf * uOpacity * keep * mix(rest, 1.0, focus) * exKeep * exBoost;

    // the inspected slice reads as a crisp cross-section with iso contours
    float gain = sharp * uFocusGain;
    fillA += smoothstep(0.06, 0.55, d) * gain * 0.45;
    float iso = d * 7.0;
    float isoW = max(fwidth(iso), 1e-4);
    float contour = 1.0 - smoothstep(0.6 * isoW, 1.6 * isoW, abs(fract(iso + 0.5) - 0.5));
    float lineA = contour * smoothstep(0.1, 0.22, d) * gain * 0.55;

    // scan front glow while slices are being acquired
    fillA += front * smoothstep(0.03, 0.4, d) * 0.6;

    // corner brackets on the inspected slice, faint borders when exploded
    vec2 e = abs(vUv - 0.5) * 2.0;
    float edge = max(e.x, e.y);
    float ew = max(fwidth(edge), 1e-4);
    float border = 1.0 - smoothstep(0.8 * ew, 1.8 * ew, abs(edge - 0.985));
    float bracket = border * step(0.8, min(e.x, e.y));
    float frameA = bracket * gain * 1.2 + border * (uExplode * plate * 0.12 * keep + front * 0.6);

    vec3 col = mix(colormap(d), uTag, tag);
    vec3 lineCol = mix(col, uC3, 0.3);
    fillA *= revealed;
    lineA *= revealed;
    frameA *= max(revealed, front);
    float a = fillA + lineA + frameA;
    if (a < 0.003) discard;
    vec3 rgb = (col * fillA + lineCol * lineA + uFrame * frameA) / a;
    outColor = linearToOutputTexel(vec4(rgb, min(a, 1.0)));
  }
`;

const PAD_SIZE = 4.4;

const PAD_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const PAD_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uTime;
  uniform float uOpacity;
  varying vec2 vUv;
  void main() {
    vec2 p = (vUv - 0.5) * ${PAD_SIZE.toFixed(1)};
    float r = length(p);
    float fw = max(fwidth(r), 1e-4);
    float glow = exp(-r * r * 0.5) * 0.22;
    float ring = 1.0 - smoothstep(0.5 * fw, 1.5 * fw, abs(r - 1.84));
    float seg = fract((atan(p.y, p.x) / 6.2831853 + 0.5) * 72.0 + uTime * 0.4);
    float dash = smoothstep(0.15, 0.25, seg) * (1.0 - smoothstep(0.65, 0.75, seg));
    float ring2 = (1.0 - smoothstep(0.5 * fw, 1.5 * fw, abs(r - 1.98))) * dash;
    float a = (glow + ring * 0.55 + ring2 * 0.35) * uOpacity * (1.0 - smoothstep(2.02, 2.18, r));
    if (a < 0.002) discard;
    gl_FragColor = vec4(uColor, a);
    #include <colorspace_fragment>
  }
`;

/* ------------------------------------------------------------------ */

const TextureArrayViewer = () => {
  const mountRef = useRef(null);
  const sliderRef = useRef(null);
  const labelRef = useRef(null);
  const apiRef = useRef(null);
  const [mode, setMode] = useState('volume');
  const modeRef = useRef(mode);

  useEffect(() => {
    modeRef.current = mode;
    if (apiRef.current) apiRef.current.wake();
  }, [mode]);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return undefined;

    const reducedMq = window.matchMedia('(prefers-reduced-motion: reduce)');
    let reduced = reducedMq.matches;
    let light = isLightTheme();

    const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    const canvas = renderer.domElement;
    canvas.style.display = 'block';
    canvas.style.touchAction = 'pan-y';
    mount.appendChild(canvas);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 60);
    const lookAt = new THREE.Vector3(0, -0.2, 0);

    /* ---------- volume texture (filled progressively) ---------- */
    const volume = createVolume();
    const texture = new THREE.DataArrayTexture(volume.data, SIZE, SIZE, DEPTH);
    texture.format = THREE.RGFormat;
    texture.type = THREE.UnsignedByteType;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.wrapS = THREE.ClampToEdgeWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.generateMipmaps = false;
    texture.unpackAlignment = 1;
    let generated = 0;

    /* ---------- slice stack: one instanced draw ---------- */
    const basePlane = new THREE.PlaneGeometry(PLANE, PLANE);
    basePlane.rotateX(-Math.PI / 2);
    const sliceGeo = new THREE.InstancedBufferGeometry().copy(basePlane);
    basePlane.dispose();
    const indices = new Float32Array(DEPTH);
    for (let i = 0; i < DEPTH; i++) indices[i] = i; // bottom → top = back → front
    sliceGeo.setAttribute('aIndex', new THREE.InstancedBufferAttribute(indices, 1));
    sliceGeo.instanceCount = DEPTH;

    const sliceMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: SLICE_VERT,
      fragmentShader: SLICE_FRAG,
      uniforms: {
        uVolume: { value: texture },
        uCount: { value: DEPTH },
        uSpacing: { value: SPACING },
        uExplode: { value: 0 },
        uActive: { value: DEPTH / 2 },
        uCut: { value: 0 },
        uReveal: { value: 0 },
        uScan: { value: reduced ? 0 : 1 },
        uOpacity: { value: 0.105 },
        uFocusGain: { value: 0 },
        uC0: { value: new THREE.Color() },
        uC1: { value: new THREE.Color() },
        uC2: { value: new THREE.Color() },
        uC3: { value: new THREE.Color() },
        uTag: { value: new THREE.Color() },
        uFrame: { value: new THREE.Color() },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const slices = new THREE.Mesh(sliceGeo, sliceMat);
    slices.frustumCulled = false;
    slices.renderOrder = 1;
    scene.add(slices);

    /* ---------- instrument frame: box, ruler, marker, base pad ---------- */
    const frameGroup = new THREE.Group();
    scene.add(frameGroup);

    const boxGeo = new THREE.BoxGeometry(PLANE, HEIGHT + 0.06, PLANE);
    const edgesGeo = new THREE.EdgesGeometry(boxGeo);
    boxGeo.dispose();
    const boxMat = new THREE.LineBasicMaterial({ transparent: true, depthWrite: false });
    frameGroup.add(new THREE.LineSegments(edgesGeo, boxMat));

    const corner = new THREE.Vector3(-PLANE / 2, 0, PLANE / 2);
    const outward = new THREE.Vector3(-1, 0, 1).normalize();
    const tickPts = [];
    for (let i = 0; i < DEPTH; i += 1) {
      if (i % 4 !== 0 && i !== DEPTH - 1) continue;
      const len = i % 16 === 0 || i === DEPTH - 1 ? 0.12 : 0.055;
      const y = (i - (DEPTH - 1) / 2) * SPACING;
      tickPts.push(corner.x, y, corner.z);
      tickPts.push(corner.x + outward.x * len, y, corner.z + outward.z * len);
    }
    const tickGeo = new THREE.BufferGeometry();
    tickGeo.setAttribute('position', new THREE.Float32BufferAttribute(tickPts, 3));
    const tickMat = new THREE.LineBasicMaterial({ transparent: true, depthWrite: false });
    frameGroup.add(new THREE.LineSegments(tickGeo, tickMat));

    const markerGeo = new THREE.BufferGeometry();
    markerGeo.setAttribute('position', new THREE.Float32BufferAttribute([
      corner.x, 0, corner.z,
      corner.x + outward.x * 0.3, 0, corner.z + outward.z * 0.3,
    ], 3));
    const markerMat = new THREE.LineBasicMaterial({ transparent: true, depthWrite: false });
    const marker = new THREE.LineSegments(markerGeo, markerMat);
    frameGroup.add(marker);

    const padGeo = new THREE.PlaneGeometry(PAD_SIZE, PAD_SIZE);
    padGeo.rotateX(-Math.PI / 2);
    const padMat = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color() },
        uTime: { value: 0 },
        uOpacity: { value: 0.8 },
      },
      vertexShader: PAD_VERT,
      fragmentShader: PAD_FRAG,
      transparent: true,
      depthWrite: false,
    });
    const pad = new THREE.Mesh(padGeo, padMat);
    pad.position.y = -HEIGHT / 2 - 0.14;
    pad.renderOrder = 0;
    frameGroup.add(pad);

    /* ---------- theme ---------- */
    const applyTheme = () => {
      light = isLightTheme();
      const pal = PALETTES[light ? 'light' : 'dark'];
      const u = sliceMat.uniforms;
      u.uC0.value.set(pal.c0);
      u.uC1.value.set(pal.c1);
      u.uC2.value.set(pal.c2);
      u.uC3.value.set(pal.c3);
      u.uTag.value.set(pal.tag);
      u.uFrame.value.set(pal.frame);
      u.uOpacity.value = light ? 0.1 : 0.105;
      setGlowBlending(sliceMat, light);
      setGlowBlending(padMat, light);
      padMat.uniforms.uColor.value.set(pal.frame);
      padMat.uniforms.uOpacity.value = light ? 0.55 : 0.8;
      boxMat.color.set(pal.line);
      boxMat.opacity = light ? 0.14 : 0.16;
      tickMat.color.set(pal.line);
      tickMat.opacity = light ? 0.32 : 0.38;
      markerMat.color.set(pal.frame);
      markerMat.opacity = 0.95;
    };
    applyTheme();

    /* ---------- state ---------- */
    const orbit = { theta: 0.6, phi: 0.95, tTheta: 0.6, tPhi: 0.95 };
    const pointer = new THREE.Vector2();
    const raycaster = new THREE.Raycaster();
    let dragging = false;
    let hovering = false;
    let lastX = 0;
    let lastY = 0;
    let radiusFit = 7.6;

    let realT = 0;
    let animT = 0;
    let dirtyUntil = 1.5;
    let reveal = 0;
    let active = DEPTH / 2;
    let activeTarget = DEPTH / 2;
    let hoverIndex = -1;
    let lastInteract = -10;
    let lastSliderInput = -10;
    let wasIdle = false;
    let scanPhase = 0;
    let cut = 0;
    let explode = 0;
    let focusGain = 0;
    let labelText = '';
    let sliderValue = -1;

    const markDirty = (sec = 1.5) => { dirtyUntil = Math.max(dirtyUntil, realT + sec); };

    apiRef.current = {
      wake: () => markDirty(2),
      setSlice: (i) => {
        activeTarget = clamp(i, 0, DEPTH - 1);
        lastInteract = realT;
        lastSliderInput = realT;
        hoverIndex = -1;
        markDirty();
      },
    };

    /** First slice under the pointer that actually contains tissue. */
    const pick = () => {
      raycaster.setFromCamera(pointer, camera);
      const { origin, direction } = raycaster.ray;
      if (Math.abs(direction.y) < 1e-5) return -1;
      const f = 1 + EXPLODE_GAIN * explode;
      for (let i = Math.min(generated, DEPTH) - 1; i >= 0; i--) {
        if (explode > 0.5 && i % 4 !== 0) continue; // only the plates are visible
        const y = (i - (DEPTH - 1) / 2) * SPACING * f;
        const t = (y - origin.y) / direction.y;
        if (t > 0) {
          const u = (origin.x + direction.x * t) / PLANE + 0.5;
          const v = 0.5 - (origin.z + direction.z * t) / PLANE;
          if (u >= 0 && u < 1 && v >= 0 && v < 1) {
            const idx = ((i * SIZE + Math.floor(v * SIZE)) * SIZE + Math.floor(u * SIZE)) * 2;
            if (volume.data[idx] > 48) return i;
          }
        }
      }
      return -1;
    };

    const setPointer = (e) => {
      const rect = canvas.getBoundingClientRect();
      pointer.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    };
    const updateHover = () => {
      if (dragging) return;
      hoverIndex = modeRef.current === 'cut' ? -1 : pick();
      if (hoverIndex >= 0) {
        activeTarget = hoverIndex;
        lastInteract = realT;
      }
    };
    const onPointerDown = (e) => {
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
      setPointer(e);
      canvas.setPointerCapture?.(e.pointerId);
      lastInteract = realT;
      markDirty();
    };
    const onPointerMove = (e) => {
      setPointer(e);
      hovering = true;
      if (dragging) {
        orbit.tTheta -= (e.clientX - lastX) * 0.007;
        orbit.tPhi = clamp(orbit.tPhi - (e.clientY - lastY) * 0.005, 0.35, 1.22);
        lastX = e.clientX;
        lastY = e.clientY;
        lastInteract = realT;
      } else {
        updateHover();
      }
      markDirty();
    };
    const onPointerUp = (e) => {
      dragging = false;
      if (canvas.hasPointerCapture?.(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
      if (e.pointerType === 'touch') {
        hovering = false;
        hoverIndex = -1;
      }
      markDirty();
    };
    const onPointerLeave = () => {
      hovering = false;
      if (!dragging) hoverIndex = -1;
      markDirty();
    };
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerUp);
    canvas.addEventListener('pointerleave', onPointerLeave);

    /* ---------- frame ---------- */
    const frame = (dt) => {
      realT += dt;
      if (!reduced) animT += dt;
      const ease = (rate) => 1 - Math.exp(-dt * rate);
      const u = sliceMat.uniforms;

      // acquire a few slices per frame within a small time budget
      if (generated < DEPTH && dt > 0) {
        const t0 = performance.now();
        while (generated < DEPTH && performance.now() - t0 < 6) {
          volume.generateLayer(generated);
          texture.addLayerUpdate(generated);
          generated += 1;
        }
        texture.needsUpdate = true;
        markDirty();
      }
      reveal = reduced ? generated : Math.min(generated, reveal + dt * 46);
      const scanning = reveal < DEPTH;
      u.uReveal.value = reveal;
      u.uScan.value += ((scanning && !reduced ? 1 : 0) - u.uScan.value) * ease(4);

      // mode blends
      const m = modeRef.current;
      cut += ((m === 'cut' ? 1 : 0) - cut) * ease(4);
      explode += ((m === 'explode' ? 1 : 0) - explode) * ease(3.5);
      u.uCut.value = cut;
      u.uExplode.value = explode;
      const f = 1 + EXPLODE_GAIN * explode;
      frameGroup.scale.y = f;

      // re-pick while the camera moves under a resting pointer
      if (hovering && !dragging && dt > 0) updateHover();

      // idle → slow ping-pong scan through the stack
      const idle = !scanning && !dragging && hoverIndex < 0 && realT - lastInteract > 3.2;
      if (idle && !reduced) {
        if (!wasIdle) scanPhase = Math.asin(clamp((active / (DEPTH - 1) - 0.5) / 0.41, -1, 1));
        scanPhase += dt * 0.32;
        activeTarget = (DEPTH - 1) * (0.5 + 0.41 * Math.sin(scanPhase));
      }
      wasIdle = idle;
      active += (activeTarget - active) * ease(idle ? 3 : 10);
      u.uActive.value = active;
      focusGain += ((scanning ? 0 : 0.6 + 0.5 * cut + 0.3 * explode) - focusGain) * ease(3);
      u.uFocusGain.value = focusGain;
      marker.position.y = (active - (DEPTH - 1) / 2) * SPACING;
      padMat.uniforms.uTime.value = animT;

      // HUD
      const shown = Math.round(active);
      const text = scanning ? `Acquiring ${pad2(Math.floor(reveal))} / ${DEPTH}` : `Slice ${pad2(shown)} / ${DEPTH - 1}`;
      if (text !== labelText && labelRef.current) {
        labelText = text;
        labelRef.current.textContent = text;
      }
      if (sliderRef.current && realT - lastSliderInput > 0.4 && shown !== sliderValue) {
        sliderValue = shown;
        sliderRef.current.value = String(shown);
      }

      // camera
      if (!dragging && !reduced) orbit.tTheta += dt * 0.1;
      orbit.theta += (orbit.tTheta - orbit.theta) * ease(5);
      orbit.phi += (orbit.tPhi - orbit.phi) * ease(5);
      const radius = radiusFit * (1 + 0.5 * explode);
      camera.position.setFromSphericalCoords(radius, orbit.phi, orbit.theta).add(lookAt);
      camera.lookAt(lookAt);

      if (reduced && realT > dirtyUntil) return;
      renderer.render(scene, camera);
    };

    /* ---------- loop: paused offscreen / in background tabs ---------- */
    let raf = 0;
    let last = 0;
    let inView = true;
    let pageVisible = !document.hidden;
    const loop = (now) => {
      raf = requestAnimationFrame(loop);
      const dt = Math.min((now - last) / 1000, 1 / 20);
      last = now;
      frame(dt);
    };
    const start = () => {
      if (raf || !inView || !pageVisible) return;
      last = performance.now();
      markDirty();
      raf = requestAnimationFrame(loop);
    };
    const stop = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    };

    const io = new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting;
      if (inView) start();
      else stop();
    }, { threshold: 0.01 });
    io.observe(mount);

    const onVisibility = () => {
      pageVisible = !document.hidden;
      if (pageVisible) start();
      else stop();
    };
    document.addEventListener('visibilitychange', onVisibility);

    const onReducedChange = (e) => {
      reduced = e.matches;
      markDirty();
    };
    reducedMq.addEventListener?.('change', onReducedChange);

    const themeObserver = new MutationObserver(() => {
      applyTheme();
      markDirty();
    });
    themeObserver.observe(document.body, { attributes: true, attributeFilter: ['data-theme'] });

    const stopObserving = observeCanvasSize(mount, (w, h) => {
      const aspect = w / h;
      camera.aspect = aspect;
      camera.updateProjectionMatrix();
      radiusFit = Math.max(7.6, 2.3 / (Math.tan(THREE.MathUtils.degToRad(FOV / 2)) * aspect));
      renderer.setSize(w, h);
      markDirty();
      frame(0); // resizing clears the canvas — redraw right away
    });

    start();

    return () => {
      stop();
      io.disconnect();
      themeObserver.disconnect();
      stopObserving();
      document.removeEventListener('visibilitychange', onVisibility);
      reducedMq.removeEventListener?.('change', onReducedChange);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerUp);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      apiRef.current = null;
      [sliceGeo, edgesGeo, tickGeo, markerGeo, padGeo].forEach((g) => g.dispose());
      [sliceMat, boxMat, tickMat, markerMat, padMat].forEach((mat) => mat.dispose());
      texture.dispose();
      renderer.dispose();
      if (canvas.parentNode === mount) mount.removeChild(canvas);
    };
  }, []);

  return (
    <Wrap>
      <Canvas ref={mountRef} />
      <Toolbar>
        {MODES.map((m) => (
          <ModeBtn key={m.key} type="button" $active={mode === m.key} onClick={() => setMode(m.key)}>
            {m.label}
          </ModeBtn>
        ))}
      </Toolbar>
      <Scrubber>
        <Label ref={labelRef}>Acquiring 00 / {DEPTH}</Label>
        <Range
          ref={sliderRef}
          type="range"
          min={0}
          max={DEPTH - 1}
          step={1}
          defaultValue={DEPTH / 2}
          aria-label="Inspect slice"
          onChange={(e) => apiRef.current?.setSlice(Number(e.target.value))}
        />
      </Scrubber>
      <Hint>Hover a slice · drag to orbit</Hint>
    </Wrap>
  );
};

export default TextureArrayViewer;

const Wrap = styled.div`
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 420px;
`;

const Canvas = styled.div`
  position: absolute;
  inset: 0;
  cursor: grab;
  &:active { cursor: grabbing; }
`;

const Toolbar = styled.div`
  position: absolute;
  top: 10px; left: 10px;
  display: flex; flex-wrap: wrap; gap: 6px;
`;

const ModeBtn = styled.button`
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

const Scrubber = styled.div`
  position: absolute;
  left: 10px; bottom: 10px;
  display: flex; align-items: center; gap: 12px;
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid var(--glass-border-strong);
  background: var(--card-bg-color);
  backdrop-filter: var(--blur-glass);
  -webkit-backdrop-filter: var(--blur-glass);
`;

const Label = styled.span`
  font-family: var(--font-mono);
  font-size: 10.5px;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--tittle-color);
  min-width: 15ch;
  font-variant-numeric: tabular-nums;
`;

const Range = styled.input`
  -webkit-appearance: none;
  appearance: none;
  width: 160px;
  height: 18px;
  background: transparent;
  cursor: pointer;
  &:focus { outline: none; }
  &::-webkit-slider-runnable-track {
    height: 2px;
    border-radius: 2px;
    background: var(--glass-border-strong);
  }
  &::-moz-range-track {
    height: 2px;
    border-radius: 2px;
    background: var(--glass-border-strong);
  }
  &::-webkit-slider-thumb {
    -webkit-appearance: none;
    width: 12px; height: 12px;
    margin-top: -5px;
    border-radius: 50%;
    background: var(--accent-1);
    box-shadow: 0 0 0 4px var(--accent-glow);
  }
  &::-moz-range-thumb {
    width: 12px; height: 12px;
    border: none;
    border-radius: 50%;
    background: var(--accent-1);
    box-shadow: 0 0 0 4px var(--accent-glow);
  }
  &:focus-visible::-webkit-slider-thumb { box-shadow: 0 0 0 5px var(--accent-glow), 0 0 0 1px var(--accent-1); }
  @media (max-width: 480px) { width: 110px; }
`;

const Hint = styled.div`
  position: absolute;
  right: 12px; bottom: 16px;
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--text-muted);
  opacity: 0.7;
  pointer-events: none;
  @media (max-width: 640px) { display: none; }
`;
