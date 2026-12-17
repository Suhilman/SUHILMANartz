import React, { useEffect, useRef, useState } from 'react';
import styled from 'styled-components';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { observeCanvasSize } from './useCanvasSize';

const HEAD_MODEL_URL = `${process.env.PUBLIC_URL}/models/LeePerrySmith/LeePerrySmith.glb`;
const MATCAP_URL = `${process.env.PUBLIC_URL}/textures/matcaps/matcap-porcelain-white.jpg`;
const NORMAL_MAP_URL = `${process.env.PUBLIC_URL}/textures/normal/Infinite-Level_02_Tangent_SmoothUV.jpg`;

/**
 * Inspired by three.js's "webgl_materials_matcap" and
 * "webgl_materials_normalmap" examples. One head mesh, three looks:
 *  - Matcap: porcelain matcap re-lit by a moving key light + accent rim.
 *  - Normal Map: PBR skin relief with a camera-rigged key and two accent
 *    rim lights (cyan / violet) plus a fresnel rim.
 *  - Hologram: fresnel + scanline shader.
 * Switching modes runs a scan-line wipe with a glowing seam; the key light
 * follows the pointer while hovering and drifts on its own otherwise.
 */

const MODES = [
  { key: 'matcap', label: 'Matcap' },
  { key: 'normal', label: 'Normal Map' },
  { key: 'hologram', label: 'Hologram' },
];

const PALETTE = {
  dark: {
    additive: 1,
    toneMapping: THREE.ACESFilmicToneMapping,
    exposure: 1.0,
    key: '#fff1e2',
    keyIntensity: 3.6,
    rimA: '#5cc8d6',
    rimAIntensity: 9,
    rimB: '#9b87f5',
    rimBIntensity: 8,
    hemiSky: '#1d2742',
    hemiGround: '#040407',
    hemiIntensity: 0.3,
    head: '#727b8e',
    envIntensity: 0.12,
    matcapAmbient: 0.022,
    matcapKey: 1.35,
    matcapRim: 1.4,
    stdRim: 0.5,
    holoA: '#5cc8d6',
    holoB: '#9b87f5',
    holoBoost: 1.7,
    seam: '#5cc8d6',
    seamBoost: 3,
    aura: {
      matcap: { a: '#9b87f5', b: '#5cc8d6', i: 0.16 },
      normal: { a: '#5cc8d6', b: '#9b87f5', i: 0.14 },
      hologram: { a: '#5cc8d6', b: '#5cc8d6', i: 0.3 },
    },
  },
  light: {
    additive: 0,
    toneMapping: THREE.NeutralToneMapping,
    exposure: 1.0,
    key: '#ffffff',
    keyIntensity: 3.4,
    rimA: '#0891b2',
    rimAIntensity: 5,
    rimB: '#0066ff',
    rimBIntensity: 4.5,
    hemiSky: '#f1f4fb',
    hemiGround: '#8d96a8',
    hemiIntensity: 1.2,
    head: '#a7b0c2',
    envIntensity: 0.55,
    matcapAmbient: 0.12,
    matcapKey: 1,
    matcapRim: 0.9,
    stdRim: 0.35,
    holoA: '#0066ff',
    holoB: '#0891b2',
    holoBoost: 1,
    seam: '#0066ff',
    seamBoost: 1.5,
    aura: {
      matcap: { a: '#0066ff', b: '#0891b2', i: 0.05 },
      normal: { a: '#0891b2', b: '#0066ff', i: 0.05 },
      hologram: { a: '#0066ff', b: '#0891b2', i: 0.08 },
    },
  },
};

/* ------------------------------------------------------------------ */
/* Shader snippets                                                    */
/* ------------------------------------------------------------------ */

// Scan-line wipe shared by every mode: uClipMode 1 keeps the part above
// the (slightly wavy) sweep line, -1 keeps the part below, 0 keeps all.
const SWEEP_VERT_DECL = 'varying vec3 vSweepPos;\n';
const SWEEP_FRAG_DECL = `
uniform float uClipMode;
uniform float uSweepY;
uniform float uSweepWidth;
uniform vec3 uSeamColor;
uniform float uSeamBoost;
varying vec3 vSweepPos;
`;
const SWEEP_FRAG_CLIP = `
  float sweepD = vSweepPos.y + sin(vSweepPos.x * 3.2 + vSweepPos.z * 2.1) * 0.05 - uSweepY;
  if (uClipMode * sweepD < 0.0) discard;
  float sweepSeam = abs(uClipMode) * exp(-abs(sweepD) / uSweepWidth);
`;

const FINALIZE = `
vec3 finalizeColor(vec3 c) {
  vec4 o = vec4(c, 1.0);
  #ifdef TONE_MAPPING
    o.rgb = toneMapping(o.rgb);
  #endif
  return linearToOutputTexel(o).rgb;
}
`;

const MATCAP_PARS = `
uniform vec3 uKeyDir;
uniform vec3 uRimA;
uniform vec3 uRimB;
uniform float uRimBoost;
uniform float uAmbient;
uniform float uKeyStrength;
`;

// Re-light the porcelain matcap: wrapped key term, soft spec, rim on the
// shadow side tinted cyan -> violet across the face.
const MATCAP_LIGHTING = `
  vec3 keyDirN = normalize(uKeyDir);
  float keyL = smoothstep(0.0, 1.0, dot(normal, keyDirN));
  float keySpec = pow(max(dot(reflect(-keyDirN, normal), viewDir), 0.0), 24.0);
  float rimF = pow(1.0 - clamp(dot(normal, viewDir), 0.0, 1.0), 3.0);
  vec3 rimC = mix(uRimA, uRimB, smoothstep(-0.55, 0.55, normal.x));
  vec3 outgoingLight = diffuseColor.rgb * matcapColor.rgb * (uAmbient * vec3(0.8, 0.88, 1.2) + keyL * uKeyStrength)
    + vec3(keySpec * 0.25 * uKeyStrength)
    + rimC * rimF * uRimBoost * (0.35 + 0.65 * (1.0 - keyL));
`;

const STD_RIM_PARS = `
uniform vec3 uRimA;
uniform vec3 uRimB;
uniform float uRimBoost;
`;

const STD_RIM = `
  #include <emissivemap_fragment>
  float rimF = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 3.2);
  totalEmissiveRadiance += mix(uRimA, uRimB, smoothstep(-0.55, 0.55, normal.x)) * rimF * uRimBoost;
`;

const HOLO_VERT = `
uniform float uGlitch;
uniform float uGlitchY;
varying vec3 vSweepPos;
varying vec3 vNormalV;
varying vec3 vViewPos;

void main() {
  vec3 p = position;
  vSweepPos = position;
  float slice = 1.0 - smoothstep(0.0, 0.08, abs(p.y - uGlitchY));
  p.x += slice * uGlitch * 0.09;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  vViewPos = mv.xyz;
  vNormalV = normalize(normalMatrix * normal);
  gl_Position = projectionMatrix * mv;
}
`;

const HOLO_FRAG = `
${SWEEP_FRAG_DECL}
uniform float uTime;
uniform float uAdditive;
uniform float uBoost;
uniform float uFlicker;
uniform float uBandY;
uniform vec3 uHoloA;
uniform vec3 uHoloB;
varying vec3 vNormalV;
varying vec3 vViewPos;

${FINALIZE}

void main() {
  ${SWEEP_FRAG_CLIP}
  vec3 N = normalize(vNormalV);
  vec3 V = normalize(-vViewPos);
  float facing = clamp(abs(dot(N, V)), 0.0, 1.0);
  float fres = pow(1.0 - facing, 2.2);

  // Thin horizontal slices drifting upward + a slow bright scan band.
  float lineMask = smoothstep(0.55, 1.0, abs(fract(vSweepPos.y * 13.0 - uTime * 0.35) - 0.5) * 2.0);
  float bq = (vSweepPos.y - uBandY) * 2.6;
  float band = exp(-bq * bq);

  float inten = (0.05 + fres * 1.3) * (0.6 + 0.4 * lineMask) + lineMask * 0.12 + band * (0.18 + fres * 0.7);
  inten = inten * uFlicker + sweepSeam * uSeamBoost * 0.6;
  vec3 col = mix(uHoloA, uHoloB, clamp(fres * 0.5 + vSweepPos.y * 0.1 + 0.15, 0.0, 1.0));
  col = mix(col, uSeamColor, clamp(sweepSeam, 0.0, 1.0));

  if (uAdditive > 0.5) {
    // premultiplied "light": alpha must cover the colour, or GPU compositing
    // (Chrome on macOS) drops it on the transparent canvas
    vec3 c = finalizeColor(col * inten * uBoost);
    gl_FragColor = vec4(c, clamp(max(c.r, max(c.g, c.b)), 0.0, 1.0));
  } else {
    float a = clamp(inten * 0.9, 0.0, 1.0);
    gl_FragColor = vec4(finalizeColor(col) * a, a);
  }
}
`;

const AURA_VERT = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const AURA_FRAG = `
uniform vec3 uAuraA;
uniform vec3 uAuraB;
uniform float uAuraIntensity;
uniform float uTime;
uniform float uAdditive;
varying vec2 vUv;

${FINALIZE}

void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  float falloff = pow(max(1.0 - r, 0.0), 2.2);
  vec2 dir = vec2(sin(uTime * 0.12), cos(uTime * 0.12));
  float sweep = smoothstep(-0.9, 0.9, dot(p, dir) * 1.5);
  vec3 col = mix(uAuraA, uAuraB, sweep);
  float k = falloff * uAuraIntensity;
  // Dither: low-intensity gradients band visibly in 8-bit otherwise.
  float dither = (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
  if (uAdditive > 0.5) {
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
const BASE_DIST = 8.8;

const disposeObject = (root) => {
  root.traverse((obj) => {
    if (obj.geometry) obj.geometry.dispose();
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    mats.forEach((m) => {
      if (!m) return;
      Object.values(m).forEach((v) => {
        if (v && v.isTexture) v.dispose();
      });
      m.dispose();
    });
  });
};

// Inject the sweep clip/seam (and a material-specific patch) into a built-in material.
const withSweep = (material, uniforms, patchFragment) => {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = SWEEP_VERT_DECL + shader.vertexShader.replace(
      '#include <begin_vertex>',
      '#include <begin_vertex>\n  vSweepPos = position;'
    );
    let fs = SWEEP_FRAG_DECL + shader.fragmentShader;
    fs = fs.replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>\n${SWEEP_FRAG_CLIP}`);
    fs = patchFragment(fs);
    fs = fs.replace(
      '#include <opaque_fragment>',
      'outgoingLight += uSeamColor * sweepSeam * uSeamBoost;\n  #include <opaque_fragment>'
    );
    shader.fragmentShader = fs;
  };
};

/* ------------------------------------------------------------------ */
/* Component                                                          */
/* ------------------------------------------------------------------ */

const MatcapNormalDemo = () => {
  const mountRef = useRef(null);
  const [mode, setMode] = useState('matcap');
  const modeRef = useRef(mode);
  modeRef.current = mode;

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return undefined;

    const motionQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    let reduced = !!(motionQuery && motionQuery.matches);
    const isLight = () => document.body.getAttribute('data-theme') === 'light';
    let palette = isLight() ? PALETTE.light : PALETTE.dark;

    /* --- renderer / scene ------------------------------------------ */
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 100);
    camera.position.set(0, 0.4, BASE_DIST);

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
    controls.minPolarAngle = Math.PI * 0.3;
    controls.maxPolarAngle = Math.PI * 0.62;
    controls.autoRotate = !reduced;
    controls.autoRotateSpeed = 0.7;

    // Soft studio reflections for the PBR mode only.
    const pmrem = new THREE.PMREMGenerator(renderer);
    const room = new RoomEnvironment();
    const envRT = pmrem.fromScene(room, 0.04);
    room.dispose();
    pmrem.dispose();

    /* --- lights: rig follows the camera so the rim stays visible ---- */
    const rig = new THREE.Group();
    scene.add(rig);
    const keyLight = new THREE.DirectionalLight(0xffffff, 4);
    const rimLightA = new THREE.DirectionalLight(0xffffff, 6);
    const rimLightB = new THREE.DirectionalLight(0xffffff, 5);
    rimLightA.position.set(-5, 2.4, -4.5);
    rimLightB.position.set(5.5, 0.4, -4);
    rig.add(keyLight, rimLightA, rimLightB);
    const hemi = new THREE.HemisphereLight(0xffffff, 0x000000, 0.5);
    scene.add(hemi);

    /* --- uniforms ---------------------------------------------------- */
    const sweepU = {
      uSweepY: { value: 10 },
      uSweepWidth: { value: 0.07 },
      uSeamColor: { value: new THREE.Color() },
      uSeamBoost: { value: 2 },
    };
    const clip = {
      matcap: { value: 0 },
      normal: { value: 0 },
      hologram: { value: 0 },
    };
    const rimU = {
      uRimA: { value: new THREE.Color() },
      uRimB: { value: new THREE.Color() },
    };
    const keyDir = new THREE.Vector3(1.4, 0.6, 0.4).normalize();
    const matcapU = {
      uKeyDir: { value: keyDir },
      uRimBoost: { value: 1.5 },
      uAmbient: { value: 0.15 },
      uKeyStrength: { value: 1.2 },
    };
    const stdRimBoost = { value: 0.5 };
    const holoU = {
      uTime: { value: 0 },
      uAdditive: { value: 1 },
      uBoost: { value: 1.6 },
      uFlicker: { value: 1 },
      uBandY: { value: 0 },
      uGlitch: { value: 0 },
      uGlitchY: { value: 100 },
      uHoloA: { value: new THREE.Color() },
      uHoloB: { value: new THREE.Color() },
    };
    const auraU = {
      uTime: holoU.uTime,
      uAdditive: holoU.uAdditive,
      uAuraA: { value: new THREE.Color() },
      uAuraB: { value: new THREE.Color() },
      uAuraIntensity: { value: 0 },
    };

    /* --- aura backlight ----------------------------------------------- */
    const auraGeo = new THREE.PlaneGeometry(9, 9);
    const auraMat = new THREE.ShaderMaterial({
      uniforms: auraU,
      vertexShader: AURA_VERT,
      fragmentShader: AURA_FRAG,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      premultipliedAlpha: true,
    });
    const aura = new THREE.Mesh(auraGeo, auraMat);
    aura.renderOrder = -1;
    aura.frustumCulled = false;
    scene.add(aura);

    /* --- head (async) ------------------------------------------------- */
    const headGroup = new THREE.Group();
    scene.add(headGroup);
    const meshes = {};
    const materials = [];
    const textures = [];
    let geometry = null;
    let normalMat = null;
    let ready = false;
    let disposed = false;
    let currentMode = modeRef.current;
    let sweepTop = 3;
    let sweepBottom = -3;
    const sweep = { active: false, from: null, to: null, t: 0 };

    const finishSweep = () => {
      const { from, to } = sweep;
      clip[to].value = 0;
      if (from && from !== to) {
        meshes[from].visible = false;
        clip[from].value = 0;
      }
      sweep.active = false;
    };
    const startSweep = (from, to) => {
      if (sweep.active) finishSweep();
      sweep.active = true;
      sweep.from = from;
      sweep.to = to;
      sweep.t = 0;
      meshes[to].visible = true;
      clip[to].value = 1;
      if (from && from !== to) {
        meshes[from].visible = true;
        clip[from].value = -1;
      }
      sweepU.uSweepY.value = sweepTop;
    };

    /* --- theme -------------------------------------------------------- */
    const applyTheme = () => {
      palette = isLight() ? PALETTE.light : PALETTE.dark;
      const p = palette;
      renderer.toneMapping = p.toneMapping;
      renderer.toneMappingExposure = p.exposure;
      keyLight.color.set(p.key);
      keyLight.intensity = p.keyIntensity;
      rimLightA.color.set(p.rimA);
      rimLightA.intensity = p.rimAIntensity;
      rimLightB.color.set(p.rimB);
      rimLightB.intensity = p.rimBIntensity;
      hemi.color.set(p.hemiSky);
      hemi.groundColor.set(p.hemiGround);
      hemi.intensity = p.hemiIntensity;
      rimU.uRimA.value.set(p.rimA);
      rimU.uRimB.value.set(p.rimB);
      matcapU.uRimBoost.value = p.matcapRim;
      matcapU.uAmbient.value = p.matcapAmbient;
      matcapU.uKeyStrength.value = p.matcapKey;
      stdRimBoost.value = p.stdRim;
      holoU.uAdditive.value = p.additive;
      holoU.uBoost.value = p.holoBoost;
      holoU.uHoloA.value.set(p.holoA);
      holoU.uHoloB.value.set(p.holoB);
      sweepU.uSeamColor.value.set(p.seam);
      sweepU.uSeamBoost.value = p.seamBoost;
      if (normalMat) {
        normalMat.color.set(p.head);
        normalMat.envMapIntensity = p.envIntensity;
      }
    };
    applyTheme();
    const initialAura = palette.aura[currentMode] || palette.aura.matcap;
    auraU.uAuraA.value.set(initialAura.a);
    auraU.uAuraB.value.set(initialAura.b);

    const themeObserver = new MutationObserver(applyTheme);
    themeObserver.observe(document.body, { attributes: true, attributeFilter: ['data-theme'] });

    const onMotionPref = () => {
      reduced = !!(motionQuery && motionQuery.matches);
      controls.autoRotate = !reduced;
    };
    if (motionQuery && motionQuery.addEventListener) motionQuery.addEventListener('change', onMotionPref);

    /* --- loading ------------------------------------------------------ */
    const texLoader = new THREE.TextureLoader();
    const loadTexture = (url) => new Promise((resolve) => {
      texLoader.load(url, resolve, undefined, () => resolve(null));
    });
    const loadModel = new Promise((resolve) => {
      new GLTFLoader().load(HEAD_MODEL_URL, resolve, undefined, () => resolve(null));
    });

    Promise.all([loadModel, loadTexture(MATCAP_URL), loadTexture(NORMAL_MAP_URL)]).then(([gltf, matcapTex, normalTex]) => {
      if (matcapTex) textures.push(matcapTex);
      if (normalTex) textures.push(normalTex);
      if (disposed || !gltf) {
        if (gltf) disposeObject(gltf.scene);
        textures.forEach((t) => t.dispose());
        textures.length = 0;
        return;
      }

      let headMesh = null;
      gltf.scene.traverse((child) => {
        if (!headMesh && child.isMesh) headMesh = child;
      });
      if (!headMesh) {
        disposeObject(gltf.scene);
        return;
      }
      geometry = headMesh.geometry.clone();
      disposeObject(gltf.scene);

      geometry.center();
      geometry.computeBoundingSphere();
      const scale = 2.6 / geometry.boundingSphere.radius;
      geometry.scale(scale, scale, scale);
      if (!geometry.attributes.normal) geometry.computeVertexNormals();
      geometry.computeBoundingBox();
      sweepTop = geometry.boundingBox.max.y + 0.2;
      sweepBottom = geometry.boundingBox.min.y - 0.2;

      if (matcapTex) matcapTex.colorSpace = THREE.SRGBColorSpace;
      if (normalTex) normalTex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());

      const matcapMat = new THREE.MeshMatcapMaterial({ color: 0xffffff, matcap: matcapTex });
      withSweep(
        matcapMat,
        { ...sweepU, ...rimU, ...matcapU, uClipMode: clip.matcap },
        (fs) => (MATCAP_PARS + fs).replace('vec3 outgoingLight = diffuseColor.rgb * matcapColor.rgb;', MATCAP_LIGHTING)
      );

      normalMat = new THREE.MeshStandardMaterial({
        color: palette.head,
        roughness: 0.48,
        metalness: 0.05,
        normalMap: normalTex,
        normalScale: new THREE.Vector2(0.9, 0.9),
        envMap: envRT.texture,
        envMapIntensity: palette.envIntensity,
      });
      withSweep(
        normalMat,
        { ...sweepU, ...rimU, uRimBoost: stdRimBoost, uClipMode: clip.normal },
        (fs) => (STD_RIM_PARS + fs).replace('#include <emissivemap_fragment>', STD_RIM)
      );

      const holoMat = new THREE.ShaderMaterial({
        uniforms: { ...sweepU, ...holoU, uClipMode: clip.hologram },
        vertexShader: HOLO_VERT,
        fragmentShader: HOLO_FRAG,
        transparent: true,
        depthWrite: false,
        premultipliedAlpha: true,
      });
      // Depth-only pre-pass with the same shader (same clip + glitch), so the
      // additive hologram shows only the nearest surface instead of piling
      // up the mouth cavity / eye sockets behind it.
      const holoDepthMat = new THREE.ShaderMaterial({
        uniforms: holoMat.uniforms,
        vertexShader: HOLO_VERT,
        fragmentShader: HOLO_FRAG,
        colorWrite: false,
      });
      materials.push(matcapMat, normalMat, holoMat, holoDepthMat);

      meshes.matcap = new THREE.Mesh(geometry, matcapMat);
      meshes.normal = new THREE.Mesh(geometry, normalMat);
      meshes.hologram = new THREE.Mesh(geometry, holoMat);
      meshes.hologram.renderOrder = 1;
      meshes.hologram.add(new THREE.Mesh(geometry, holoDepthMat)); // follows the parent's visibility
      Object.values(meshes).forEach((m) => {
        m.visible = false;
        headGroup.add(m);
      });

      ready = true;
      currentMode = meshes[modeRef.current] ? modeRef.current : 'matcap';
      startSweep(null, currentMode); // materialise top-down
    });

    /* --- pointer ------------------------------------------------------ */
    const pointer = new THREE.Vector2();
    const parallax = new THREE.Vector2();
    const keyAuto = new THREE.Vector3();
    const keyPointer = new THREE.Vector3();
    const keyTarget = new THREE.Vector3();
    const tmpColor = new THREE.Color();
    let pointerInside = false;
    let influence = 0;

    const onPointerMove = (e) => {
      const r = canvas.getBoundingClientRect();
      if (!r.width || !r.height) return;
      pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      pointerInside = true;
    };
    const onPointerLeave = () => {
      pointerInside = false;
    };
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerleave', onPointerLeave);

    /* --- sizing ------------------------------------------------------- */
    const stopObserving = observeCanvasSize(mount, (w, h) => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const aspect = w / h;
      camera.aspect = aspect;
      camera.position.setLength(BASE_DIST * Math.max(1, 1.15 / aspect));
      camera.updateProjectionMatrix();
      renderer.setPixelRatio(dpr);
      renderer.setSize(w, h);
    });

    /* --- loop --------------------------------------------------------- */
    let raf = 0;
    let running = false;
    let last = 0;
    let clock = 0;
    let drift = 0;
    let glitchStart = -10;
    let glitchDir = 1;

    const frame = (now) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
      last = now;
      clock += dt;
      drift += dt * (reduced ? 0.12 : 1);
      holoU.uTime.value = drift;

      /* mode switch -> scan wipe */
      if (ready && modeRef.current !== currentMode && meshes[modeRef.current]) {
        startSweep(currentMode, modeRef.current);
        currentMode = modeRef.current;
      }
      if (sweep.active) {
        sweep.t = Math.min(1, sweep.t + dt / (reduced ? 0.5 : 1.3));
        sweepU.uSweepY.value = sweepTop + (sweepBottom - sweepTop) * easeInOut(sweep.t);
        if (sweep.t >= 1) finishSweep();
      }

      /* key light: pointer-driven while hovering, slow orbit otherwise */
      keyAuto.set(Math.sin(drift * 0.45 + 1.2) * 1.6, 0.6 + Math.sin(drift * 0.31) * 0.3, 0.38);
      keyPointer.set(pointer.x * 1.8, pointer.y * 1.3 + 0.2, 0.45);
      influence += ((pointerInside ? 1 : 0) - influence) * Math.min(1, dt * 3);
      keyTarget.copy(keyAuto).lerp(keyPointer, influence).normalize();
      keyDir.lerp(keyTarget, Math.min(1, dt * 4)).normalize();
      keyLight.position.copy(keyDir).multiplyScalar(8);

      /* hologram life */
      const holoRange = sweepTop - sweepBottom;
      holoU.uBandY.value = sweepBottom - 0.6 + ((drift * 0.9) % (holoRange + 1.6));
      holoU.uFlicker.value = reduced ? 1 : 0.94 + 0.06 * Math.sin(clock * 43) * Math.sin(clock * 17.3);
      const holoShown = ready && meshes.hologram.visible;
      if (holoShown && !reduced && Math.random() < dt * 0.3) {
        glitchStart = clock;
        glitchDir = Math.random() < 0.5 ? -1 : 1;
        holoU.uGlitchY.value = sweepBottom + Math.random() * holoRange;
      }
      const glitchAge = clock - glitchStart;
      holoU.uGlitch.value = glitchAge < 0.14 ? glitchDir * (1 - glitchAge / 0.14) : 0;

      /* parallax: head leans a touch toward the pointer */
      const k = 1 - Math.exp(-dt * 3);
      parallax.x += ((pointerInside ? pointer.x : 0) - parallax.x) * k;
      parallax.y += ((pointerInside ? pointer.y : 0) - parallax.y) * k;
      headGroup.rotation.y = parallax.x * 0.2;
      headGroup.rotation.x = -parallax.y * 0.08;

      /* aura colour follows the mode */
      const auraTarget = palette.aura[currentMode] || palette.aura.matcap;
      const ak = Math.min(1, dt * 2.5);
      auraU.uAuraA.value.lerp(tmpColor.set(auraTarget.a), ak);
      auraU.uAuraB.value.lerp(tmpColor.set(auraTarget.b), ak);
      const breathe = ready ? 1 : 0.6 + 0.4 * Math.sin(clock * 2.2);
      auraU.uAuraIntensity.value += (auraTarget.i * breathe - auraU.uAuraIntensity.value) * ak;

      controls.update();
      rig.quaternion.copy(camera.quaternion);
      aura.position.copy(camera.position).normalize().multiplyScalar(-2.5);
      aura.quaternion.copy(camera.quaternion);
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
      disposed = true;
      stop();
      if (io) io.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      themeObserver.disconnect();
      if (motionQuery && motionQuery.removeEventListener) motionQuery.removeEventListener('change', onMotionPref);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      stopObserving();
      controls.dispose();
      if (geometry) geometry.dispose();
      materials.forEach((m) => m.dispose());
      textures.forEach((t) => t.dispose());
      envRT.dispose();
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
        {MODES.map(({ key, label }) => (
          <ModeBtn key={key} $active={mode === key} onClick={() => setMode(key)}>{label}</ModeBtn>
        ))}
      </Toolbar>
    </Wrap>
  );
};

export default MatcapNormalDemo;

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
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid ${({ $active }) => ($active ? 'var(--accent-1)' : 'var(--glass-border-strong)')};
  background: ${({ $active }) => ($active ? 'var(--button-background-color)' : 'var(--card-bg-color)')};
  color: ${({ $active }) => ($active ? 'var(--tittle-color)' : 'var(--text-color)')};
  cursor: pointer;
  transition: all 0.15s;
  &:hover { border-color: var(--accent-1); color: var(--tittle-color); }
`;
