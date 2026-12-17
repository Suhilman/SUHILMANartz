import React, { useEffect, useRef } from 'react';
import styled, { keyframes } from 'styled-components';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { observeCanvasSize } from './useCanvasSize';

/**
 * Inspired by cyber-ocean.vercel.app's look — a night ocean of shader-driven
 * particles (layered swell, depth-aware size/alpha, pointer ripples) under a
 * glowing horizon, with a luminous manta-like creature (membrane + filaments,
 * wake trails and sparks) gliding above and lighting the water beneath it.
 * HDR bloom + ACES tone mapping. All geometry is procedural.
 */

const DPR_CAP = 2;
const OCEAN_W = 48;
const OCEAN_Z_NEAR = 10;
const OCEAN_Z_FAR = -36;
const RIPPLES = 8;
const WALK_SPACING = 0.05;
const BODY_N = 70;
const BODY_M = 9;
const WING_K = 16;
const TAIL_K = 58;
const TRAIL_N = 110;
const WALK_N = TAIL_K + TRAIL_N;
const SPARKS = 90;
const SPARK_LIFE = 3.4;
const FLAP_W = 2.1;
const WING_SPAN = 1.55;
const CRUISE = 0.8; // approx. creature speed (units/s), used to phase the wake
const UNIT_TO_M = 4;
const SWAY_OMEGA = (2 * Math.PI) / 40;
const SWAY_PEAK = 0.5; // OrbitControls.autoRotateSpeed units
const FROZEN_T = 7.5; // pose shown when the user prefers reduced motion
const PATH_W = 0.22;

const COLORS = {
  cyan: '#5cc8d6',
  violet: '#9b87f5',
  rose: '#e8789b',
  deep: '#1d5f73',
  foam: '#c4f1f5',
  skyTop: '#03040a',
  skyHorizon: '#0b1626',
  skyBottom: '#04060c',
  star: '#c9d6ff',
  clear: 0x03050a,
};

// Figure-of-eight glide with slow drift; speed stays within ~0.65–1 units/s.
const pathAt = (t, out) => {
  const lx = 3.7 * Math.sin(PATH_W * t);
  const lz = 1.55 * Math.sin(2 * PATH_W * t);
  const phi = 0.35 * Math.sin(0.031 * t);
  const c = Math.cos(phi);
  const s = Math.sin(phi);
  out.x = lx * c - lz * s;
  out.y = 1.3 + 0.24 * Math.sin(0.5 * t + 0.6) + 0.08 * Math.sin(1.3 * t);
  out.z = -1.5 + 0.5 * Math.sin(0.05 * t) + lx * s + lz * c;
  return out;
};

// CPU twin of the swell in OCEAN_VERT (used for the HUD).
const swellAt = (x, z, t) =>
  0.32 * Math.sin(x * 0.26 + z * 0.11 + t * 0.55) +
  0.19 * Math.sin(-x * 0.17 + z * 0.39 + t * 0.78 + 1.7) +
  0.1 * Math.sin(x * 0.64 - z * 0.31 + t * 1.21 + 0.4) +
  0.05 * Math.sin(-x * 1.07 - z * 0.83 + t * 1.93 + 2.3) +
  0.035 * Math.sin(x * 1.9 + t * 1.7) * Math.sin(z * 2.1 - t * 1.3);

// Manta silhouette: broad wings up front, tapering into a thin tail.
const halfSpan = (s) => {
  if (s < 0.24) return WING_SPAN * (0.22 + 0.78 * Math.sin((s / 0.24) * Math.PI * 0.5));
  if (s < 0.62) {
    const u = (s - 0.24) / 0.38;
    return WING_SPAN * (1 - 0.94 * u * u * (3 - 2 * u));
  }
  const u = (s - 0.62) / 0.38;
  return WING_SPAN * 0.06 * (1 - u) + 0.015 * u;
};
const WING_S = WING_K / (BODY_N - 1);
const WING_TIP = halfSpan(WING_S);

const hash = (n) => {
  const x = Math.sin(n) * 43758.5453;
  return x - Math.floor(x);
};
const smooth01 = (x) => {
  const c = Math.min(1, Math.max(0, x));
  return c * c * (3 - 2 * c);
};

/* ------------------------------------------------------------------ */
/* Shaders                                                             */
/* ------------------------------------------------------------------ */

const OCEAN_VERT = /* glsl */ `
  uniform float uTime;
  uniform float uPixelRatio;
  uniform float uScale;
  uniform float uSize;
  uniform float uFar;
  uniform vec4 uRipples[RIPPLES];
  uniform vec3 uPointer;
  uniform vec3 uCreature;
  uniform vec3 uDeep;
  uniform vec3 uCyan;
  uniform vec3 uViolet;
  uniform vec3 uFoam;
  attribute float aRand;
  varying vec3 vColor;
  varying float vAlpha;

  float swell(vec2 p, float t) {
    float h = 0.32 * sin(dot(p, vec2(0.26, 0.11)) + t * 0.55);
    h += 0.19 * sin(dot(p, vec2(-0.17, 0.39)) + t * 0.78 + 1.7);
    h += 0.10 * sin(dot(p, vec2(0.64, -0.31)) + t * 1.21 + 0.4);
    h += 0.05 * sin(dot(p, vec2(-1.07, -0.83)) + t * 1.93 + 2.3);
    h += 0.035 * sin(p.x * 1.9 + t * 1.7) * sin(p.y * 2.1 - t * 1.3);
    return h;
  }

  void main() {
    vec3 p = position;
    float t = uTime;
    float h = swell(p.xz, t);

    // Expanding ring packets from pointer / click ripples
    float rip = 0.0;
    for (int i = 0; i < RIPPLES; i++) {
      vec4 r = uRipples[i];
      float age = t - r.z;
      if (r.w > 0.0 && age > 0.0 && age < 7.0) {
        float d = distance(p.xz, r.xy);
        float x = d - age * 2.4;
        rip += r.w * sin(x * 3.4) * exp(-x * x * 0.9) * exp(-age * 0.55) / (1.0 + d * 0.35);
      }
    }
    float pd = distance(p.xz, uPointer.xy);
    float hover = exp(-pd * pd * 0.45) * uPointer.z;
    h += rip + hover * 0.1 * sin(pd * 4.0 - t * 3.2);
    p.y = h;

    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    float depth = max(-mv.z, 0.001);
    gl_Position = projectionMatrix * mv;

    float crest = smoothstep(0.18, 0.62, h);
    float cd = distance(p.xz, uCreature.xz);
    float lit = exp(-cd * cd * 0.22) * (1.0 - smoothstep(0.6, 3.4, uCreature.y - h));
    float energy = crest * 0.7 + abs(rip) * 3.0 + hover * 0.9 + lit * 1.1;

    float size = uSize * (0.7 + aRand * 0.6) * (1.0 + energy * 0.8);
    float px = size * uScale * uPixelRatio / depth;
    float minPx = 1.5 * uPixelRatio;
    float twinkle = 0.75 + 0.25 * sin(t * 1.7 + aRand * 40.0);
    float fadeFar = 1.0 - smoothstep(uFar * 0.45, uFar, depth);
    float fadeNear = smoothstep(0.8, 2.6, depth);
    vAlpha = fadeFar * fadeNear * (0.22 + energy * 0.85) * twinkle
      * mix(1.0, 0.55, smoothstep(8.0, 30.0, depth))
      * clamp(px / minPx, 0.0, 1.0);
    gl_PointSize = clamp(px, minPx, 18.0 * uPixelRatio);

    vec3 c = mix(uDeep, uCyan, 0.35 + 0.65 * crest);
    c = mix(c, uViolet, smoothstep(uFar * 0.2, uFar * 0.75, depth) * 0.6);
    c += uFoam * (abs(rip) * 3.5 + hover * 0.5);
    c += uViolet * lit * 1.3;
    vColor = c;
  }
`;

const OCEAN_FRAG = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float r2 = dot(c, c) * 4.0;
    if (r2 > 1.0) discard;
    gl_FragColor = vec4(vColor * exp(-r2 * 7.0) * vAlpha, 1.0);
    #include <colorspace_fragment>
  }
`;

const SKY_VERT = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SKY_FRAG = /* glsl */ `
  uniform vec3 uTop;
  uniform vec3 uHorizon;
  uniform vec3 uBottom;
  uniform vec3 uGlowA;
  uniform vec3 uGlowB;
  varying vec3 vDir;
  void main() {
    vec3 d = normalize(vDir);
    float y = d.y;
    vec3 color = mix(uHorizon, uTop, smoothstep(0.0, 0.5, y));
    color = mix(color, uBottom, smoothstep(0.0, 0.25, -y));
    float ahead = 0.55 + 0.45 * smoothstep(-0.2, 1.0, -d.z);
    color += uGlowA * exp(-abs(y - 0.01) * 34.0) * 0.2 * ahead;
    color += uGlowB * exp(-abs(y - 0.05) * 7.0) * 0.06 * ahead;
    gl_FragColor = vec4(color, 1.0);
    #include <colorspace_fragment>
  }
`;

const STAR_VERT = /* glsl */ `
  uniform float uTime;
  uniform float uPixelRatio;
  attribute float aSize;
  attribute float aPhase;
  varying float vAlpha;
  void main() {
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = aSize * uPixelRatio;
    float h = normalize(position).y;
    vAlpha = smoothstep(0.04, 0.25, h) * (0.45 + 0.55 * (0.5 + 0.5 * sin(uTime * 0.9 + aPhase)));
  }
`;

const STAR_FRAG = /* glsl */ `
  uniform vec3 uColor;
  varying float vAlpha;
  void main() {
    float r = length(gl_PointCoord - 0.5) * 2.0;
    if (r > 1.0) discard;
    gl_FragColor = vec4(uColor * pow(1.0 - r, 2.0) * vAlpha, 1.0);
    #include <colorspace_fragment>
  }
`;

const BODY_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const BODY_FRAG = /* glsl */ `
  uniform float uTime;
  uniform vec3 uCyan;
  uniform vec3 uViolet;
  varying vec2 vUv;
  void main() {
    float s = vUv.x;
    float a = abs(vUv.y - 0.5) * 2.0;
    float lengthFade = smoothstep(0.0, 0.04, s) * (1.0 - smoothstep(0.7, 1.0, s));
    float wing = 1.0 - smoothstep(0.55, 0.75, s);
    float edge = smoothstep(0.8, 1.0, a) * wing;
    float spine = exp(-a * a * 90.0);
    float filaments = pow(abs(cos(vUv.y * 3.14159265 * 4.0)), 60.0) * 0.6 * wing;
    float bands = pow(0.5 + 0.5 * sin(s * 55.0 - uTime * 5.0), 10.0) * (1.0 - a * 0.7);
    float membrane = 0.12 + 0.12 * (1.0 - a);
    float intensity = (membrane + edge * 0.9 + spine * 0.9 + filaments * 0.5 + bands * 0.55) * lengthFade;
    vec3 color = mix(uCyan, uViolet, smoothstep(0.15, 0.85, s) * 0.85);
    color = mix(color, vec3(1.0), spine * 0.25 * (1.0 - s));
    gl_FragColor = vec4(color * intensity * 1.2, 1.0);
    #include <colorspace_fragment>
  }
`;

const TRAIL_VERT = /* glsl */ `
  attribute float aTint;
  varying vec2 vUv;
  varying float vTint;
  void main() {
    vUv = uv;
    vTint = aTint;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const TRAIL_FRAG = /* glsl */ `
  uniform float uTime;
  uniform vec3 uCyan;
  uniform vec3 uViolet;
  varying vec2 vUv;
  varying float vTint;
  void main() {
    float u = vUv.x;
    float a = abs(vUv.y - 0.5) * 2.0;
    float fade = pow(1.0 - u, 1.7) * smoothstep(0.0, 0.03, u);
    float soft = 1.0 - a * a;
    float sparkle = 0.6 + 0.4 * pow(0.5 + 0.5 * sin(u * 60.0 - uTime * 7.0), 4.0);
    vec3 color = mix(uCyan, uViolet, clamp(smoothstep(0.0, 0.6, u) + vTint * 0.5, 0.0, 1.0));
    gl_FragColor = vec4(color * fade * soft * sparkle * 1.6, 1.0);
    #include <colorspace_fragment>
  }
`;

const SPARK_VERT = /* glsl */ `
  uniform float uPixelRatio;
  uniform float uScale;
  attribute float aAlpha;
  attribute float aSize;
  attribute float aTint;
  varying float vAlpha;
  varying float vTint;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = clamp(aSize * uScale * uPixelRatio / max(-mv.z, 0.001), 1.0, 24.0 * uPixelRatio);
    vAlpha = aAlpha;
    vTint = aTint;
  }
`;

const SPARK_FRAG = /* glsl */ `
  uniform vec3 uCyan;
  uniform vec3 uViolet;
  uniform vec3 uRose;
  varying float vAlpha;
  varying float vTint;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float r2 = dot(c, c) * 4.0;
    if (r2 > 1.0) discard;
    vec3 color = mix(uCyan, uViolet, vTint);
    color = mix(color, uRose, step(0.93, vTint) * 0.6);
    gl_FragColor = vec4(color * exp(-r2 * 5.0) * vAlpha * 1.6, 1.0);
    #include <colorspace_fragment>
  }
`;

/* ------------------------------------------------------------------ */
/* Component                                                           */
/* ------------------------------------------------------------------ */

const CyberOcean = () => {
  const mountRef = useRef(null);
  const hudRef = useRef({ alt: null, vel: null, session: null });

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return undefined;

    const mq = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    let reduced = !!(mq && mq.matches);
    let dirty = true;

    const dpr = Math.min(window.devicePixelRatio || 1, DPR_CAP);
    const spacing = (mount.clientWidth || 800) < 640 ? 0.24 : 0.18;

    /* Renderer + post ------------------------------------------------ */
    const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: false, powerPreference: 'high-performance' });
    renderer.setPixelRatio(dpr);
    renderer.setClearColor(COLORS.clear, 1);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.domElement.style.display = 'block';
    mount.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 200);
    camera.position.set(0, 3.8, 9.4);

    const target = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      samples: dpr < 1.5 ? 4 : 0,
    });
    const composer = new EffectComposer(renderer, target);
    const renderPass = new RenderPass(scene, camera);
    const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.65, 0.45, 0.6);
    const outputPass = new OutputPass();
    composer.addPass(renderPass);
    composer.addPass(bloom);
    composer.addPass(outputPass);

    const controls = new OrbitControls(camera, renderer.domElement);
    const baseTarget = new THREE.Vector3(0, 0.9, -1.2);
    controls.target.copy(baseTarget);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.enablePan = false;
    controls.rotateSpeed = 0.55;
    controls.zoomSpeed = 0.6;
    controls.minDistance = 5.5;
    controls.maxDistance = 15;
    controls.minPolarAngle = 0.95;
    controls.maxPolarAngle = 1.48;
    controls.minAzimuthAngle = -0.9;
    controls.maxAzimuthAngle = 0.9;
    controls.update();

    const uTime = { value: reduced ? FROZEN_T : 0 };
    const uPixelRatio = { value: dpr };
    const uScale = { value: 500 };
    const cyan = new THREE.Color(COLORS.cyan);
    const violet = new THREE.Color(COLORS.violet);

    /* Sky dome + stars (follow the camera) ---------------------------- */
    const skyGeo = new THREE.SphereGeometry(90, 48, 24);
    const skyMat = new THREE.ShaderMaterial({
      uniforms: {
        uTop: { value: new THREE.Color(COLORS.skyTop) },
        uHorizon: { value: new THREE.Color(COLORS.skyHorizon) },
        uBottom: { value: new THREE.Color(COLORS.skyBottom) },
        uGlowA: { value: cyan },
        uGlowB: { value: violet },
      },
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: false,
    });
    const sky = new THREE.Mesh(skyGeo, skyMat);
    sky.renderOrder = -10;
    sky.frustumCulled = false;
    scene.add(sky);

    const STAR_COUNT = 520;
    const starPos = new Float32Array(STAR_COUNT * 3);
    const starSize = new Float32Array(STAR_COUNT);
    const starPhase = new Float32Array(STAR_COUNT);
    const sv = new THREE.Vector3();
    for (let i = 0; i < STAR_COUNT; i++) {
      sv.randomDirection();
      sv.y = Math.abs(sv.y) * 0.9 + 0.05;
      sv.normalize().multiplyScalar(80);
      sv.toArray(starPos, i * 3);
      starSize[i] = 0.7 + Math.pow(Math.random(), 4) * 2.2;
      starPhase[i] = Math.random() * Math.PI * 2;
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
    starGeo.setAttribute('aSize', new THREE.BufferAttribute(starSize, 1));
    starGeo.setAttribute('aPhase', new THREE.BufferAttribute(starPhase, 1));
    const starMat = new THREE.ShaderMaterial({
      uniforms: { uTime, uPixelRatio, uColor: { value: new THREE.Color(COLORS.star).multiplyScalar(0.7) } },
      vertexShader: STAR_VERT,
      fragmentShader: STAR_FRAG,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: false,
      transparent: true,
    });
    const stars = new THREE.Points(starGeo, starMat);
    stars.renderOrder = -9;
    stars.frustumCulled = false;
    sky.add(stars);

    /* Ocean ---------------------------------------------------------- */
    const cols = Math.round(OCEAN_W / spacing);
    const rows = Math.round((OCEAN_Z_NEAR - OCEAN_Z_FAR) / spacing);
    const oceanCount = cols * rows;
    const oceanPos = new Float32Array(oceanCount * 3);
    const oceanRand = new Float32Array(oceanCount);
    let n = 0;
    for (let i = 0; i < cols; i++) {
      for (let j = 0; j < rows; j++) {
        oceanPos[n * 3] = -OCEAN_W / 2 + (i + 0.5 + (Math.random() - 0.5) * 0.7) * spacing;
        oceanPos[n * 3 + 2] = OCEAN_Z_NEAR - (j + 0.5 + (Math.random() - 0.5) * 0.7) * spacing;
        oceanRand[n] = Math.random();
        n++;
      }
    }
    const oceanGeo = new THREE.BufferGeometry();
    oceanGeo.setAttribute('position', new THREE.BufferAttribute(oceanPos, 3));
    oceanGeo.setAttribute('aRand', new THREE.BufferAttribute(oceanRand, 1));
    const ripples = Array.from({ length: RIPPLES }, () => new THREE.Vector4(0, 0, -100, 0));
    const pointerU = new THREE.Vector3(0, 0, 0);
    const creatureU = new THREE.Vector3(0, 1.4, -1.5);
    const oceanMat = new THREE.ShaderMaterial({
      defines: { RIPPLES },
      uniforms: {
        uTime,
        uPixelRatio,
        uScale,
        uSize: { value: spacing * 0.34 },
        uFar: { value: 42 },
        uRipples: { value: ripples },
        uPointer: { value: pointerU },
        uCreature: { value: creatureU },
        uDeep: { value: new THREE.Color(COLORS.deep) },
        uCyan: { value: cyan },
        uViolet: { value: violet },
        uFoam: { value: new THREE.Color(COLORS.foam) },
      },
      vertexShader: OCEAN_VERT,
      fragmentShader: OCEAN_FRAG,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      transparent: true,
    });
    const ocean = new THREE.Points(oceanGeo, oceanMat);
    ocean.frustumCulled = false;
    scene.add(ocean);

    /* Creature: membrane ---------------------------------------------- */
    const bodyPos = new Float32Array(BODY_N * BODY_M * 3);
    const bodyUv = new Float32Array(BODY_N * BODY_M * 2);
    const bodyIndex = [];
    for (let k = 0; k < BODY_N; k++) {
      for (let j = 0; j < BODY_M; j++) {
        const v = k * BODY_M + j;
        bodyUv[v * 2] = k / (BODY_N - 1);
        bodyUv[v * 2 + 1] = j / (BODY_M - 1);
        if (k < BODY_N - 1 && j < BODY_M - 1) {
          const b = v + BODY_M;
          bodyIndex.push(v, b, v + 1, b, b + 1, v + 1);
        }
      }
    }
    const bodyGeo = new THREE.BufferGeometry();
    const bodyAttr = new THREE.BufferAttribute(bodyPos, 3).setUsage(THREE.DynamicDrawUsage);
    bodyGeo.setAttribute('position', bodyAttr);
    bodyGeo.setAttribute('uv', new THREE.BufferAttribute(bodyUv, 2));
    bodyGeo.setIndex(bodyIndex);
    const bodyMat = new THREE.ShaderMaterial({
      uniforms: { uTime, uCyan: { value: cyan }, uViolet: { value: violet } },
      vertexShader: BODY_VERT,
      fragmentShader: BODY_FRAG,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      transparent: true,
      side: THREE.DoubleSide,
    });
    const body = new THREE.Mesh(bodyGeo, bodyMat);
    body.frustumCulled = false;
    body.renderOrder = 2;
    scene.add(body);

    /* Creature: wake trails (2 wingtips + tail) ------------------------ */
    const trailVerts = 3 * TRAIL_N * 2;
    const trailPos = new Float32Array(trailVerts * 3);
    const trailUv = new Float32Array(trailVerts * 2);
    const trailTint = new Float32Array(trailVerts);
    const trailIndex = [];
    for (let r = 0; r < 3; r++) {
      for (let m = 0; m < TRAIL_N; m++) {
        const v = (r * TRAIL_N + m) * 2;
        trailUv[v * 2] = m / (TRAIL_N - 1);
        trailUv[v * 2 + 1] = 0;
        trailUv[(v + 1) * 2] = m / (TRAIL_N - 1);
        trailUv[(v + 1) * 2 + 1] = 1;
        trailTint[v] = r === 2 ? 1 : 0;
        trailTint[v + 1] = r === 2 ? 1 : 0;
        if (m < TRAIL_N - 1) trailIndex.push(v, v + 2, v + 1, v + 1, v + 2, v + 3);
      }
    }
    const trailGeo = new THREE.BufferGeometry();
    const trailAttr = new THREE.BufferAttribute(trailPos, 3).setUsage(THREE.DynamicDrawUsage);
    trailGeo.setAttribute('position', trailAttr);
    trailGeo.setAttribute('uv', new THREE.BufferAttribute(trailUv, 2));
    trailGeo.setAttribute('aTint', new THREE.BufferAttribute(trailTint, 1));
    trailGeo.setIndex(trailIndex);
    const trailMat = new THREE.ShaderMaterial({
      uniforms: { uTime, uCyan: { value: cyan }, uViolet: { value: violet } },
      vertexShader: TRAIL_VERT,
      fragmentShader: TRAIL_FRAG,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      transparent: true,
      side: THREE.DoubleSide,
    });
    const trails = new THREE.Mesh(trailGeo, trailMat);
    trails.frustumCulled = false;
    trails.renderOrder = 2;
    scene.add(trails);

    /* Creature: sparks drifting down to the water ---------------------- */
    const sparkPos = new Float32Array(SPARKS * 3);
    const sparkAlpha = new Float32Array(SPARKS);
    const sparkSize = new Float32Array(SPARKS);
    const sparkTint = new Float32Array(SPARKS);
    const sparkGeo = new THREE.BufferGeometry();
    const sparkPosAttr = new THREE.BufferAttribute(sparkPos, 3).setUsage(THREE.DynamicDrawUsage);
    const sparkAlphaAttr = new THREE.BufferAttribute(sparkAlpha, 1).setUsage(THREE.DynamicDrawUsage);
    const sparkSizeAttr = new THREE.BufferAttribute(sparkSize, 1).setUsage(THREE.DynamicDrawUsage);
    const sparkTintAttr = new THREE.BufferAttribute(sparkTint, 1).setUsage(THREE.DynamicDrawUsage);
    sparkGeo.setAttribute('position', sparkPosAttr);
    sparkGeo.setAttribute('aAlpha', sparkAlphaAttr);
    sparkGeo.setAttribute('aSize', sparkSizeAttr);
    sparkGeo.setAttribute('aTint', sparkTintAttr);
    const sparkMat = new THREE.ShaderMaterial({
      uniforms: {
        uPixelRatio,
        uScale,
        uCyan: { value: cyan },
        uViolet: { value: violet },
        uRose: { value: new THREE.Color(COLORS.rose) },
      },
      vertexShader: SPARK_VERT,
      fragmentShader: SPARK_FRAG,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      transparent: true,
    });
    const sparks = new THREE.Points(sparkGeo, sparkMat);
    sparks.frustumCulled = false;
    sparks.renderOrder = 3;
    scene.add(sparks);

    /* Creature simulation ---------------------------------------------- */
    // The body is sampled at equal arc-length steps back along the glide
    // path, so it keeps its proportions regardless of speed.
    const W = new Float32Array(WALK_N * 3);
    const TT = new Float32Array(WALK_N * 3);
    const SS = new Float32Array(WALK_N * 3);
    const UU = new Float32Array(WALK_N * 3);
    const va = new THREE.Vector3();
    const vb = new THREE.Vector3();

    const walk = (t) => {
      pathAt(t, va);
      va.toArray(W, 0);
      let filled = 1;
      let acc = 0;
      let tt = t;
      let guard = 0;
      while (filled < WALK_N && guard < 4000) {
        guard += 1;
        tt -= 0.02;
        pathAt(tt, vb);
        let seg = va.distanceTo(vb);
        while (filled < WALK_N && acc + seg >= WALK_SPACING) {
          const need = WALK_SPACING - acc;
          va.lerp(vb, need / seg);
          va.toArray(W, filled * 3);
          filled += 1;
          seg -= need;
          acc = 0;
        }
        acc += seg;
        va.copy(vb);
      }
      for (let k = filled; k < WALK_N; k++) W.copyWithin(k * 3, (k - 1) * 3, k * 3);

      for (let k = 0; k < WALK_N; k++) {
        const a = Math.max(0, k - 1) * 3;
        const b = Math.min(WALK_N - 1, k + 1) * 3;
        let tx = W[a] - W[b];
        let ty = W[a + 1] - W[b + 1];
        let tz = W[a + 2] - W[b + 2];
        let l = Math.hypot(tx, ty, tz) || 1;
        tx /= l;
        ty /= l;
        tz /= l;
        // side = T x up, up = S x T
        let sx = -tz;
        let sz = tx;
        l = Math.hypot(sx, sz) || 1;
        sx /= l;
        sz /= l;
        const o = k * 3;
        TT[o] = tx;
        TT[o + 1] = ty;
        TT[o + 2] = tz;
        SS[o] = sx;
        SS[o + 1] = 0;
        SS[o + 2] = sz;
        UU[o] = -sz * ty;
        UU[o + 1] = sz * tx - sx * tz;
        UU[o + 2] = sx * ty;
      }
    };

    const camPos = camera.position;
    const updateCreature = (t) => {
      walk(t);

      // Membrane with banking into turns and a travelling wing flap
      const step2 = (WALK_SPACING * 3) * (WALK_SPACING * 3);
      for (let k = 0; k < BODY_N; k++) {
        const o = k * 3;
        const k0 = Math.max(0, k - 3) * 3;
        const k1 = Math.min(WALK_N - 1, k + 3) * 3;
        const lat =
          ((W[k0] + W[k1] - 2 * W[o]) * SS[o] + (W[k0 + 2] + W[k1 + 2] - 2 * W[o + 2]) * SS[o + 2]) / step2;
        const roll = Math.max(-0.6, Math.min(0.6, lat * 1.1));
        const cr = Math.cos(roll);
        const sr = Math.sin(roll);
        const sx = SS[o] * cr - UU[o] * sr;
        const sy = SS[o + 1] * cr - UU[o + 1] * sr;
        const sz = SS[o + 2] * cr - UU[o + 2] * sr;
        const ux = UU[o] * cr + SS[o] * sr;
        const uy = UU[o + 1] * cr + SS[o + 1] * sr;
        const uz = UU[o + 2] * cr + SS[o + 2] * sr;
        const s = k / (BODY_N - 1);
        const half = halfSpan(s);
        const flap = Math.sin(t * FLAP_W - s * 4.0);
        const damp = 1 - 0.5 * s;
        for (let j = 0; j < BODY_M; j++) {
          const a = (j / (BODY_M - 1)) * 2 - 1;
          const lift = (0.32 * half * Math.pow(Math.abs(a), 1.7) * flap - 0.1 * half * a * a) * damp;
          const off = a * half;
          const v = (k * BODY_M + j) * 3;
          bodyPos[v] = W[o] + sx * off + ux * lift;
          bodyPos[v + 1] = W[o + 1] + sy * off + uy * lift;
          bodyPos[v + 2] = W[o + 2] + sz * off + uz * lift;
        }
      }
      bodyAttr.needsUpdate = true;

      // Wake trails: wingtips converge behind the body, tail continues straight
      const wingDamp = 1 - 0.5 * WING_S;
      for (let r = 0; r < 3; r++) {
        const baseK = r < 2 ? WING_K : TAIL_K;
        const side = r === 0 ? -1 : 1;
        for (let m = 0; m < TRAIL_N; m++) {
          const o = (baseK + m) * 3;
          const u = m / (TRAIL_N - 1);
          let px = W[o];
          let py = W[o + 1];
          let pz = W[o + 2];
          if (r < 2) {
            const off = WING_TIP * (1 - 0.6 * smooth01(u)) * side;
            const lag = (m * WALK_SPACING) / CRUISE;
            const lift =
              (0.32 * WING_TIP * Math.sin((t - lag) * FLAP_W - WING_S * 4.0) * (1 - 0.7 * u) - 0.1 * WING_TIP) *
              wingDamp;
            px += SS[o] * off + UU[o] * lift;
            py += UU[o + 1] * lift;
            pz += SS[o + 2] * off + UU[o + 2] * lift;
          }
          // camera-facing width
          const cx = camPos.x - px;
          const cy = camPos.y - py;
          const cz = camPos.z - pz;
          let wx = TT[o + 1] * cz - TT[o + 2] * cy;
          let wy = TT[o + 2] * cx - TT[o] * cz;
          let wz = TT[o] * cy - TT[o + 1] * cx;
          const wl = Math.hypot(wx, wy, wz) || 1;
          const w = (r < 2 ? 0.028 : 0.045) * (1 + u * 1.6);
          wx = (wx / wl) * w;
          wy = (wy / wl) * w;
          wz = (wz / wl) * w;
          const v = (r * TRAIL_N + m) * 6;
          trailPos[v] = px - wx;
          trailPos[v + 1] = py - wy;
          trailPos[v + 2] = pz - wz;
          trailPos[v + 3] = px + wx;
          trailPos[v + 4] = py + wy;
          trailPos[v + 5] = pz + wz;
        }
      }
      trailAttr.needsUpdate = true;

      // Sparks shed from the wings, sinking and fading before the surface
      for (let i = 0; i < SPARKS; i++) {
        const phase = t + i * (SPARK_LIFE / SPARKS);
        const cycle = Math.floor(phase / SPARK_LIFE);
        const age = phase - cycle * SPARK_LIFE;
        const r1 = hash(i * 1.37 + cycle * 13.1);
        const r2 = hash(i * 7.11 + cycle * 3.7);
        const r3 = hash(i * 3.93 + cycle * 29.3);
        pathAt(t - age, va);
        const px = va.x + (r1 - 0.5) * 2.6 + (r1 - 0.5) * 0.3 * age;
        const py = va.y - (0.18 + r3 * 0.25) * age - 0.04 * age * age;
        const pz = va.z + (r2 - 0.5) * 1.2 + (r2 - 0.5) * 0.3 * age;
        sparkPos[i * 3] = px;
        sparkPos[i * 3 + 1] = py;
        sparkPos[i * 3 + 2] = pz;
        const life = Math.pow(Math.sin((Math.PI * age) / SPARK_LIFE), 1.5);
        sparkAlpha[i] = life * (0.5 + 0.5 * r3) * smooth01((py + 0.1) / 0.4);
        sparkSize[i] = 0.05 + r2 * 0.05;
        sparkTint[i] = r1;
      }
      sparkPosAttr.needsUpdate = true;
      sparkAlphaAttr.needsUpdate = true;
      sparkSizeAttr.needsUpdate = true;
      sparkTintAttr.needsUpdate = true;

      creatureU.set(W[8 * 3], W[8 * 3 + 1], W[8 * 3 + 2]);
    };

    /* Pointer: hover glow, trailing ripples, click pulses -------------- */
    const ndc = new THREE.Vector2();
    const ndcSmooth = new THREE.Vector2();
    const raycaster = new THREE.Raycaster();
    const waterPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const hit = new THREE.Vector3();
    const pointerWorld = new THREE.Vector3();
    const lastSpawn = { x: 1e9, z: 1e9, t: -1e9 };
    let rippleIdx = 0;
    let hoverTarget = 0;
    let down = null;

    const toWater = (e) => {
      const rect = renderer.domElement.getBoundingClientRect();
      if (!rect.width || !rect.height) return false;
      ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      raycaster.setFromCamera(ndc, camera);
      return raycaster.ray.intersectPlane(waterPlane, hit) !== null;
    };
    const spawnRipple = (x, z, amp) => {
      ripples[rippleIdx].set(x, z, uTime.value, amp);
      rippleIdx = (rippleIdx + 1) % RIPPLES;
      lastSpawn.x = x;
      lastSpawn.z = z;
      lastSpawn.t = uTime.value;
    };
    const onPointerMove = (e) => {
      if (!toWater(e)) {
        hoverTarget = 0;
        return;
      }
      hoverTarget = 1;
      pointerWorld.copy(hit);
      if (reduced || down) return;
      const dx = hit.x - lastSpawn.x;
      const dz = hit.z - lastSpawn.z;
      const d2 = dx * dx + dz * dz;
      if (d2 > 0.8 || (uTime.value - lastSpawn.t > 0.45 && d2 > 0.06)) spawnRipple(hit.x, hit.z, 0.09);
    };
    const onPointerDown = (e) => {
      down = { x: e.clientX, y: e.clientY, at: performance.now() };
    };
    const onPointerUp = (e) => {
      if (down && !reduced) {
        const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
        if (moved < 6 && performance.now() - down.at < 500 && toWater(e)) spawnRipple(hit.x, hit.z, 0.36);
      }
      down = null;
    };
    const onPointerLeave = () => {
      hoverTarget = 0;
    };
    const onPointerCancel = () => {
      down = null;
    };
    const canvas = renderer.domElement;
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointerleave', onPointerLeave);
    canvas.addEventListener('pointercancel', onPointerCancel);

    // Idle camera sway, paused while the user is orbiting.
    let userActive = false;
    let swayClock = 0;
    const onControlStart = () => {
      userActive = true;
    };
    const onControlEnd = () => {
      userActive = false;
      swayClock = 0;
    };
    controls.addEventListener('start', onControlStart);
    controls.addEventListener('end', onControlEnd);

    /* HUD ------------------------------------------------------------- */
    const headNow = new THREE.Vector3();
    const headPrev = new THREE.Vector3();
    let session = 0;
    let hudClock = 1;
    const updateHud = () => {
      const hud = hudRef.current;
      const t = uTime.value;
      pathAt(t, headNow);
      pathAt(t - 0.05, headPrev);
      const alt = (headNow.y - swellAt(headNow.x, headNow.z, t)) * UNIT_TO_M;
      const vel = (headNow.distanceTo(headPrev) / 0.05) * UNIT_TO_M;
      if (hud.alt) hud.alt.textContent = `${alt.toFixed(1)} m`;
      if (hud.vel) hud.vel.textContent = `${vel.toFixed(1)} m/s`;
      if (hud.session) {
        const mins = Math.floor(session / 60).toString().padStart(2, '0');
        const secs = Math.floor(session % 60).toString().padStart(2, '0');
        hud.session.textContent = `${mins}:${secs}`;
      }
    };

    /* Loop ------------------------------------------------------------ */
    let raf = 0;
    let running = false;
    let last = performance.now();
    let simT = 0;
    const zero = new THREE.Vector2();

    const frame = (now) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
      last = now;
      session += dt;

      if (!reduced) simT += dt;
      uTime.value = reduced ? FROZEN_T : simT;

      if (!reduced && !userActive) {
        swayClock += dt;
        controls.autoRotate = true;
        controls.autoRotateSpeed = SWAY_PEAK * Math.cos(swayClock * SWAY_OMEGA) * smooth01(swayClock / 4);
      } else {
        controls.autoRotate = false;
      }

      if (!reduced) {
        ndcSmooth.lerp(hoverTarget ? ndc : zero, Math.min(1, dt * 2.4));
        controls.target.set(baseTarget.x + ndcSmooth.x * 0.4, baseTarget.y + ndcSmooth.y * 0.15, baseTarget.z);
        pointerU.x = pointerWorld.x;
        pointerU.y = pointerWorld.z;
        pointerU.z += (hoverTarget - pointerU.z) * Math.min(1, dt * 4);
      }
      const moved = controls.update(dt);

      hudClock += dt;
      if (hudClock > 0.125) {
        hudClock = 0;
        updateHud();
      }

      // Reduced motion: static pose, only re-render when the view changes.
      if (reduced && !moved && !dirty) return;
      dirty = false;
      updateCreature(uTime.value);
      sky.position.copy(camera.position);
      composer.render(dt);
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

    let onScreen = true;
    const sync = () => {
      if (onScreen && !document.hidden) start();
      else stop();
    };
    const io = new IntersectionObserver((entries) => {
      onScreen = entries[entries.length - 1].isIntersecting;
      sync();
    });
    io.observe(mount);
    document.addEventListener('visibilitychange', sync);

    const onMotionPref = () => {
      reduced = !!(mq && mq.matches);
      dirty = true;
    };
    if (mq) {
      if (mq.addEventListener) mq.addEventListener('change', onMotionPref);
      else mq.addListener(onMotionPref);
    }

    const stopObserving = observeCanvasSize(mount, (w, h) => {
      camera.aspect = w / h;
      camera.fov = w / h < 1 ? 58 : 45;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      composer.setSize(w, h);
      uScale.value = (h * 0.5) / Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
      dirty = true;
    });

    start();

    return () => {
      stop();
      io.disconnect();
      document.removeEventListener('visibilitychange', sync);
      if (mq) {
        if (mq.removeEventListener) mq.removeEventListener('change', onMotionPref);
        else mq.removeListener(onMotionPref);
      }
      stopObserving();
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      canvas.removeEventListener('pointercancel', onPointerCancel);
      controls.removeEventListener('start', onControlStart);
      controls.removeEventListener('end', onControlEnd);
      controls.dispose();
      [skyGeo, starGeo, oceanGeo, bodyGeo, trailGeo, sparkGeo].forEach((g) => g.dispose());
      [skyMat, starMat, oceanMat, bodyMat, trailMat, sparkMat].forEach((m) => m.dispose());
      renderPass.dispose();
      bloom.dispose();
      outputPass.dispose();
      composer.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      if (canvas.parentNode === mount) mount.removeChild(canvas);
    };
  }, []);

  return (
    <Wrap>
      <Canvas ref={mountRef} />
      <Vignette />
      <Frame />
      <HudPanel>
        <HudTitle>
          <Pulse /> Telemetry
        </HudTitle>
        <HudRow>
          <span>Altitude</span>
          <strong
            ref={(el) => {
              hudRef.current.alt = el;
            }}
          >
            5.8 m
          </strong>
        </HudRow>
        <HudRow>
          <span>Velocity</span>
          <strong
            ref={(el) => {
              hudRef.current.vel = el;
            }}
          >
            3.2 m/s
          </strong>
        </HudRow>
        <HudRow>
          <span>Session</span>
          <strong
            ref={(el) => {
              hudRef.current.session = el;
            }}
          >
            00:00
          </strong>
        </HudRow>
      </HudPanel>
      <Hint>
        Drag <em>orbit</em>
        <Sep />
        Scroll <em>zoom</em>
        <Sep />
        Click <em>pulse</em>
      </Hint>
    </Wrap>
  );
};

export default CyberOcean;

/* ------------------------------------------------------------------ */
/* Styles                                                              */
/* ------------------------------------------------------------------ */

const Wrap = styled.div`
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 420px;
  border-radius: 14px;
  overflow: hidden;
  isolation: isolate;
  background: #03050a;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.05);
  font-family: var(--font-mono), ui-monospace, monospace;
`;

const Canvas = styled.div`
  position: absolute;
  inset: 0;
  cursor: grab;
  &:active { cursor: grabbing; }
`;

const Vignette = styled.div`
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: radial-gradient(ellipse 120% 90% at 50% 42%, transparent 58%, rgba(1, 2, 6, 0.6) 100%);
`;

const corner = 'rgba(92, 200, 214, 0.32)';
const Frame = styled.div`
  position: absolute;
  inset: 12px;
  pointer-events: none;
  background:
    linear-gradient(${corner}, ${corner}) top left / 14px 1px no-repeat,
    linear-gradient(${corner}, ${corner}) top left / 1px 14px no-repeat,
    linear-gradient(${corner}, ${corner}) top right / 14px 1px no-repeat,
    linear-gradient(${corner}, ${corner}) top right / 1px 14px no-repeat,
    linear-gradient(${corner}, ${corner}) bottom left / 14px 1px no-repeat,
    linear-gradient(${corner}, ${corner}) bottom left / 1px 14px no-repeat,
    linear-gradient(${corner}, ${corner}) bottom right / 14px 1px no-repeat,
    linear-gradient(${corner}, ${corner}) bottom right / 1px 14px no-repeat;
`;

const HudPanel = styled.div`
  position: absolute;
  top: 22px;
  left: 22px;
  min-width: 148px;
  padding: 10px 12px 8px;
  pointer-events: none;
  background: rgba(6, 10, 18, 0.38);
  border: 1px solid rgba(92, 200, 214, 0.14);
  border-radius: 10px;
  -webkit-backdrop-filter: blur(8px);
  backdrop-filter: blur(8px);
`;

const HudTitle = styled.div`
  display: flex;
  align-items: center;
  gap: 7px;
  margin-bottom: 8px;
  font-size: 9.5px;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  color: #5cc8d6;
`;

const breathe = keyframes`
  0%, 100% { opacity: 1; box-shadow: 0 0 8px rgba(92, 200, 214, 0.9); }
  50% { opacity: 0.45; box-shadow: 0 0 2px rgba(92, 200, 214, 0.4); }
`;

const Pulse = styled.span`
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #5cc8d6;
  animation: ${breathe} 2.4s ease-in-out infinite;
  @media (prefers-reduced-motion: reduce) { animation: none; }
`;

const HudRow = styled.div`
  display: flex;
  justify-content: space-between;
  gap: 14px;
  margin-bottom: 4px;
  font-size: 10px;
  letter-spacing: 0.06em;
  color: rgba(232, 233, 243, 0.42);
  strong {
    color: rgba(232, 233, 243, 0.92);
    font-weight: 500;
    font-variant-numeric: tabular-nums;
  }
`;

const Hint = styled.div`
  position: absolute;
  left: 22px;
  bottom: 20px;
  display: flex;
  align-items: center;
  gap: 10px;
  pointer-events: none;
  font-size: 9.5px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: rgba(232, 233, 243, 0.4);
  em {
    font-style: normal;
    color: rgba(92, 200, 214, 0.85);
    margin-left: 4px;
  }
  @media (max-width: 560px) { display: none; }
`;

const Sep = styled.i`
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: rgba(232, 233, 243, 0.25);
`;
