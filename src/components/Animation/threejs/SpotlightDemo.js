import React, { useEffect, useRef, useState } from 'react';
import styled from 'styled-components';
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { observeCanvasSize } from './useCanvasSize';

/**
 * Cinematic spotlight stage — inspired by three.js's "webgl_lights_spotlight"
 * example, pushed further: three shadow-casting spotlights in the site
 * palette with additive volumetric beams, dust motes that only show inside
 * the beams, a glossy floor whose grid lights up under each pool of light,
 * and a few sculptural pieces with physical materials. The key light aims
 * at the pointer; the camera drifts slowly and can be dragged to orbit.
 */

const PRESETS = {
  stage: {
    label: 'Stage',
    dark: [['#5cc8d6', 1], ['#9b87f5', 0.85], ['#e8789b', 0.32]],
    light: [['#0891b2', 1], ['#0066ff', 0.8], ['#9b87f5', 0.4]],
    env: 1,
  },
  noir: {
    label: 'Noir',
    dark: [['#f1eee8', 1.15], ['#9b87f5', 0], ['#5cc8d6', 0.32]],
    light: [['#ffffff', 1.15], ['#0066ff', 0], ['#0891b2', 0.35]],
    env: 0.45,
  },
  dusk: {
    label: 'Dusk',
    dark: [['#9b87f5', 1], ['#e8789b', 0.55], ['#5cc8d6', 0.5]],
    light: [['#0066ff', 1], ['#9b87f5', 0.6], ['#0891b2', 0.45]],
    env: 0.8,
  },
};
const PRESET_KEYS = Object.keys(PRESETS);

// key (follows pointer) · fill (slow sweep) · rim (back light)
const RIG = [
  { pos: [-3.3, 5.6, 2.5], angle: 0.32, power: 260, shadow: true },
  { pos: [3.5, 5.3, 1.1], angle: 0.3, power: 190, shadow: true },
  { pos: [0.6, 5.2, -4.6], angle: 0.24, power: 110, shadow: false, floor: 0.35 },
];

const LOOK_AT = new THREE.Vector3(0, 0.85, 0);
const ZERO2 = new THREE.Vector2();
const FOV = 34;

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const easeOutCubic = (x) => 1 - Math.pow(1 - x, 3);
const easeInOutCubic = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const isLightTheme = () => document.body.getAttribute('data-theme') === 'light';

/** Grayscale radial falloff used for alpha maps, contact shadows and lens glow. */
const radialTexture = (stops) => {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  stops.forEach(([offset, v]) => {
    const n = Math.round(v * 255);
    grad.addColorStop(offset, `rgb(${n},${n},${n})`);
  });
  g.fillStyle = grad;
  g.fillRect(0, 0, 256, 256);
  return new THREE.CanvasTexture(c);
};

/**
 * Additive "light" blending on the dark theme. Alpha accumulates with the
 * light, because GPU compositing (Chrome on macOS) drops colour written to
 * pixels whose alpha is still 0.
 * In the light theme, additive light would vanish on white — fall back to
 * normal alpha blending with darker tints instead.
 */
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

/** Small HDR "studio" in the site palette, prefiltered into an env map. */
const buildEnvironment = (renderer) => {
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color('#040406');
  const geo = new THREE.PlaneGeometry(1, 1);
  const mats = [];
  const panel = (hex, power, pos, scale) => {
    const mat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(hex).multiplyScalar(power),
      side: THREE.DoubleSide,
    });
    mats.push(mat);
    const m = new THREE.Mesh(geo, mat);
    m.position.set(...pos);
    m.scale.set(...scale);
    m.lookAt(0, 1, 0);
    envScene.add(m);
  };
  panel('#5cc8d6', 6, [-5, 2.5, 1.5], [1.2, 6, 1]);
  panel('#9b87f5', 6, [5, 2.5, -0.5], [1.2, 6, 1]);
  panel('#e6ecff', 3, [0, 7, 0], [5, 2.5, 1]);
  panel('#e8789b', 3.5, [0, 1.6, -6], [4, 0.5, 1]);
  panel('#ffffff', 1.1, [0, 2, 7], [6, 1.5, 1]);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const rt = pmrem.fromScene(envScene, 0.035);
  pmrem.dispose();
  geo.dispose();
  mats.forEach((m) => m.dispose());
  return rt;
};

const SPOT_UNIFORMS_GLSL = /* glsl */ `
  #define SPOTS 3
  uniform vec3 uSpotPos[SPOTS];
  uniform vec3 uSpotDir[SPOTS];
  uniform float uSpotCos[SPOTS];
  uniform vec3 uSpotCol[SPOTS];
  vec3 spotLit(vec3 p) {
    vec3 lit = vec3(0.0);
    for (int i = 0; i < SPOTS; i++) {
      float c = dot(normalize(p - uSpotPos[i]), uSpotDir[i]);
      lit += uSpotCol[i] * smoothstep(uSpotCos[i], mix(uSpotCos[i], 1.0, 0.4), c);
    }
    return lit;
  }
`;

const CONE_VERT = /* glsl */ `
  varying vec3 vNormalV;
  varying vec3 vViewPos;
  varying vec3 vWorldPos;
  varying float vAlong;
  void main() {
    vAlong = 1.0 - uv.y; // 0 at the lamp, 1 at the far end
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorldPos = world.xyz;
    vec4 mv = viewMatrix * world;
    vViewPos = mv.xyz;
    vNormalV = normalize(normalMatrix * normal);
    gl_Position = projectionMatrix * mv;
  }
`;

const CONE_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  uniform float uTime;
  varying vec3 vNormalV;
  varying vec3 vViewPos;
  varying vec3 vWorldPos;
  varying float vAlong;

  float hash(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }
  float noise(vec3 x) {
    vec3 i = floor(x);
    vec3 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(hash(i), hash(i + vec3(1, 0, 0)), f.x), mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), f.x), f.y),
      mix(mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), f.x), mix(hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)), f.x), f.y),
      f.z);
  }

  void main() {
    float facing = abs(dot(normalize(vNormalV), normalize(-vViewPos)));
    float body = pow(facing, 2.0);                    // soft silhouette edges
    float apex = smoothstep(0.0, 0.07, vAlong);        // no hard tip at the lens
    float fall = pow(1.0 - vAlong, 0.8);               // dissipates with distance
    float ground = smoothstep(0.0, 0.6, vWorldPos.y);  // melts into the floor
    vec3 q = vWorldPos * 1.6 + vec3(0.0, -uTime * 0.18, uTime * 0.07);
    float haze = 0.6 + 0.28 * noise(q) + 0.22 * noise(q * 2.3 + 4.0);
    float a = body * apex * fall * ground * haze * uOpacity;
    if (a < 0.001) discard;
    gl_FragColor = vec4(uColor, a);
    #include <colorspace_fragment>
  }
`;

const GRID_VERT = /* glsl */ `
  varying vec3 vWorld;
  void main() {
    vec4 w = modelMatrix * vec4(position, 1.0);
    vWorld = w.xyz;
    gl_Position = projectionMatrix * viewMatrix * w;
  }
`;

const GRID_FRAG = /* glsl */ `
  ${SPOT_UNIFORMS_GLSL}
  uniform vec3 uBaseCol;
  uniform float uBase;
  uniform float uLight;
  varying vec3 vWorld;

  float gridLine(vec2 p, float cell) {
    vec2 g = p / cell;
    vec2 w = max(fwidth(g), vec2(1e-4));
    vec2 l = abs(fract(g - 0.5) - 0.5) / w;
    return 1.0 - min(min(l.x, l.y), 1.0);
  }

  void main() {
    float line = max(gridLine(vWorld.xz, 0.5) * 0.4, gridLine(vWorld.xz, 2.0));
    float fade = 1.0 - smoothstep(2.0, 6.5, length(vWorld.xz));
    vec3 lit = spotLit(vWorld);
    float a = line * fade;
    if (uLight > 0.5) {
      float litAmt = clamp(dot(lit, vec3(0.333)) * 1.6, 0.0, 1.0);
      vec3 litHue = lit / max(max(lit.r, max(lit.g, lit.b)), 1e-3);
      gl_FragColor = vec4(mix(uBaseCol, litHue, litAmt), a * (uBase + litAmt * 0.18));
    } else {
      gl_FragColor = vec4(uBaseCol * uBase + lit * 0.14, a);
    }
    if (gl_FragColor.a < 0.002) discard;
    #include <colorspace_fragment>
  }
`;

const DUST_VERT = /* glsl */ `
  ${SPOT_UNIFORMS_GLSL}
  attribute float aSeed;
  uniform float uTime;
  uniform float uSize;
  uniform float uPixelRatio;
  varying vec3 vCol;
  varying float vAlpha;
  void main() {
    vec3 p = position;
    p.y = mod(p.y + uTime * (0.04 + aSeed * 0.07), 4.6);
    p.x += sin(uTime * 0.3 + aSeed * 40.0) * 0.16;
    p.z += cos(uTime * 0.23 + aSeed * 23.0) * 0.16;
    vec3 lit = spotLit(p);
    float strength = clamp(dot(lit, vec3(0.333)) * 1.2, 0.0, 0.85);
    vCol = mix(lit / max(max(lit.r, max(lit.g, lit.b)), 1e-3), vec3(1.0), 0.35);
    float twinkle = 0.55 + 0.45 * sin(uTime * (0.8 + aSeed * 1.7) + aSeed * 60.0);
    vAlpha = strength * twinkle * smoothstep(0.0, 0.5, p.y) * (1.0 - smoothstep(4.0, 4.6, p.y));
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_PointSize = uSize * (0.5 + aSeed) * uPixelRatio / -mv.z;
    gl_Position = projectionMatrix * mv;
  }
`;

const DUST_FRAG = /* glsl */ `
  varying vec3 vCol;
  varying float vAlpha;
  void main() {
    float r = length(gl_PointCoord - 0.5);
    float a = smoothstep(0.5, 0.0, r);
    a *= a * vAlpha;
    if (a < 0.003) discard;
    gl_FragColor = vec4(vCol, a);
    #include <colorspace_fragment>
  }
`;

const SpotlightDemo = () => {
  const mountRef = useRef(null);
  const [preset, setPreset] = useState('stage');
  const presetRef = useRef(preset);
  const wakeRef = useRef(null);

  useEffect(() => {
    presetRef.current = preset;
    if (wakeRef.current) wakeRef.current();
  }, [preset]);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return undefined;

    const reducedMq = window.matchMedia('(prefers-reduced-motion: reduce)');
    let reduced = reducedMq.matches;
    let light = isLightTheme();

    /* ---------- renderer / scene ---------- */
    const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    const canvas = renderer.domElement;
    canvas.style.display = 'block';
    canvas.style.touchAction = 'pan-y';
    mount.appendChild(canvas);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 80);

    const disposables = [];
    const track = (o) => {
      disposables.push(o);
      return o;
    };

    const envRT = buildEnvironment(renderer);
    scene.environment = envRT.texture;

    const hemi = new THREE.HemisphereLight(0xffffff, 0x000000, 1);
    scene.add(hemi);

    /* ---------- floor + light-reactive grid ---------- */
    const floorAlpha = track(radialTexture([[0, 1], [0.5, 0.94], [0.8, 0.35], [1, 0]]));
    const floorMat = track(new THREE.MeshStandardMaterial({ alphaMap: floorAlpha, transparent: true }));
    const floorGeo = track(new THREE.CircleGeometry(9, 96));
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    floor.renderOrder = -3;
    scene.add(floor);

    const spotPos = RIG.map(() => new THREE.Vector3());
    const spotDir = RIG.map(() => new THREE.Vector3(0, -1, 0));
    const spotCos = RIG.map((d) => Math.cos(d.angle));
    const spotCol = RIG.map(() => new THREE.Color(0, 0, 0));
    const spotUniforms = () => ({
      uSpotPos: { value: spotPos },
      uSpotDir: { value: spotDir },
      uSpotCos: { value: spotCos },
      uSpotCol: { value: spotCol },
    });

    const gridGeo = track(new THREE.PlaneGeometry(18, 18));
    gridGeo.rotateX(-Math.PI / 2);
    const gridMat = track(new THREE.ShaderMaterial({
      uniforms: {
        ...spotUniforms(),
        uBaseCol: { value: new THREE.Color('#ffffff') },
        uBase: { value: 0.014 },
        uLight: { value: 0 },
      },
      vertexShader: GRID_VERT,
      fragmentShader: GRID_FRAG,
      transparent: true,
      depthWrite: false,
    }));
    const grid = new THREE.Mesh(gridGeo, gridMat);
    grid.position.y = 0.004;
    grid.renderOrder = -2;
    scene.add(grid);

    /* ---------- sculptures ---------- */
    const plinthMat = track(new THREE.MeshStandardMaterial({ roughness: 0.62, metalness: 0.1 }));
    const chromeMat = track(new THREE.MeshPhysicalMaterial({ color: '#d7dbe4', metalness: 1, roughness: 0.14 }));
    const obsidianMat = track(new THREE.MeshPhysicalMaterial({
      color: '#12131b', roughness: 0.22, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.06,
    }));
    const ceramicMat = track(new THREE.MeshPhysicalMaterial({
      color: '#ecebe8', roughness: 0.42, clearcoat: 0.5, clearcoatRoughness: 0.3,
    }));
    const ringMat = track(new THREE.MeshBasicMaterial({ toneMapped: false }));

    const add = (geo, mat, pos, opts = {}) => {
      track(geo);
      const m = new THREE.Mesh(geo, mat);
      m.position.set(...pos);
      if (opts.rotation) m.rotation.set(...opts.rotation);
      m.castShadow = opts.cast !== false;
      m.receiveShadow = true;
      scene.add(m);
      return m;
    };

    add(new THREE.CylinderGeometry(0.95, 1, 0.16, 64), plinthMat, [0, 0.08, 0]);
    add(new THREE.TorusGeometry(0.955, 0.009, 8, 160), ringMat, [0, 0.162, 0], { rotation: [Math.PI / 2, 0, 0], cast: false });
    const hero = add(new THREE.TorusKnotGeometry(0.5, 0.15, 260, 36, 2, 3), chromeMat, [0, 1.38, 0]);
    add(new RoundedBoxGeometry(0.62, 2.1, 0.62, 4, 0.05), obsidianMat, [-2.05, 1.05, -0.55], { rotation: [0, 0.5, 0] });
    add(new THREE.CylinderGeometry(0.5, 0.5, 0.56, 48), plinthMat, [2.05, 0.28, 0.35]);
    add(new THREE.SphereGeometry(0.52, 64, 48), ceramicMat, [2.05, 1.08, 0.35]);
    add(new THREE.SphereGeometry(0.2, 48, 32), chromeMat, [-0.85, 0.2, 1.55]);
    add(new THREE.SphereGeometry(0.12, 32, 24), chromeMat, [-1.3, 0.12, 2.0]);
    add(new THREE.TorusGeometry(0.32, 0.05, 24, 96), obsidianMat, [1.05, 0.05, 1.7], { rotation: [Math.PI / 2, 0, 0.4] });

    // soft contact shadows to ground everything, independent of the spots
    const aoTex = track(radialTexture([[0, 1], [0.35, 0.6], [1, 0]]));
    const aoGeo = track(new THREE.PlaneGeometry(1, 1));
    aoGeo.rotateX(-Math.PI / 2);
    const aoMat = track(new THREE.MeshBasicMaterial({ color: 0x000000, alphaMap: aoTex, transparent: true, depthWrite: false }));
    [[0, 0, 2.6], [-2.05, -0.55, 1.5], [2.05, 0.35, 1.7], [-0.85, 1.55, 0.7], [-1.3, 2.0, 0.42], [1.05, 1.7, 0.95]].forEach(([x, z, s]) => {
      const m = new THREE.Mesh(aoGeo, aoMat);
      m.position.set(x, 0.006, z);
      m.scale.setScalar(s);
      m.renderOrder = -1;
      scene.add(m);
    });

    /* ---------- lights, beams, fixtures ---------- */
    const coneGeo = track(new THREE.ConeGeometry(1, 1, 64, 1, true));
    coneGeo.translate(0, -0.5, 0); // apex at origin
    coneGeo.rotateX(-Math.PI / 2); // opens along +Z, so lookAt() aims it
    const housingGeo = track(new THREE.CylinderGeometry(0.12, 0.17, 0.38, 32));
    housingGeo.rotateX(Math.PI / 2);
    const lensGeo = track(new THREE.CircleGeometry(0.115, 32));
    const housingMat = track(new THREE.MeshStandardMaterial({ color: '#15171f', metalness: 0.85, roughness: 0.35 }));
    const glowTex = track(radialTexture([[0, 1], [0.18, 0.5], [0.5, 0.1], [1, 0]]));

    const paletteColors = {};
    PRESET_KEYS.forEach((key) => {
      paletteColors[key] = {
        dark: PRESETS[key].dark.map(([hex, lv]) => [new THREE.Color(hex), lv]),
        light: PRESETS[key].light.map(([hex, lv]) => [new THREE.Color(hex), lv]),
      };
    });
    const goals = () => paletteColors[presetRef.current][light ? 'light' : 'dark'];

    const rig = RIG.map((def, i) => {
      const spot = new THREE.SpotLight(0xffffff, 0, 0, def.angle, 0.75, 2);
      spot.position.set(...def.pos);
      if (def.shadow) {
        spot.castShadow = true;
        spot.shadow.mapSize.set(1024, 1024);
        spot.shadow.camera.near = 1;
        spot.shadow.camera.far = 16;
        spot.shadow.bias = -0.0003;
        spot.shadow.normalBias = 0.02;
        spot.shadow.focus = 0.9;
      }
      scene.add(spot);
      scene.add(spot.target);

      const coneMat = track(new THREE.ShaderMaterial({
        uniforms: {
          uColor: { value: new THREE.Color() },
          uOpacity: { value: 0 },
          uTime: { value: 0 },
        },
        vertexShader: CONE_VERT,
        fragmentShader: CONE_FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
      }));
      const cone = new THREE.Mesh(coneGeo, coneMat);
      cone.renderOrder = 2;
      scene.add(cone);

      const fixture = new THREE.Group();
      const lensMat = track(new THREE.MeshBasicMaterial({ toneMapped: false }));
      const lens = new THREE.Mesh(lensGeo, lensMat);
      lens.position.z = 0.191;
      fixture.add(new THREE.Mesh(housingGeo, housingMat), lens);
      scene.add(fixture);

      const glowMat = track(new THREE.SpriteMaterial({
        map: glowTex, transparent: true, depthWrite: false, toneMapped: false,
      }));
      const glow = new THREE.Sprite(glowMat);
      glow.scale.setScalar(1.15);
      glow.renderOrder = 4;
      scene.add(glow);

      const [c0, lv0] = goals()[i];
      return {
        def,
        spot,
        cone,
        coneMat,
        fixture,
        lensMat,
        glow,
        glowMat,
        aim: new THREE.Vector3(i === 2 ? 0 : (i ? 1 : -1) * 1.2, i === 2 ? 1.5 : 0, i === 2 ? 0 : 0.3),
        color: c0.clone(),
        level: lv0,
      };
    });

    /* ---------- dust motes (only visible inside the beams) ---------- */
    const DUST = 220;
    const dustPos = new Float32Array(DUST * 3);
    const dustSeed = new Float32Array(DUST);
    let seed = 7;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    for (let i = 0; i < DUST; i++) {
      dustPos[i * 3] = (rand() - 0.5) * 8;
      dustPos[i * 3 + 1] = rand() * 4.6;
      dustPos[i * 3 + 2] = (rand() - 0.5) * 6;
      dustSeed[i] = rand();
    }
    const dustGeo = track(new THREE.BufferGeometry());
    dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
    dustGeo.setAttribute('aSeed', new THREE.BufferAttribute(dustSeed, 1));
    const dustMat = track(new THREE.ShaderMaterial({
      uniforms: {
        ...spotUniforms(),
        uTime: { value: 0 },
        uSize: { value: 26 },
        uPixelRatio: { value: renderer.getPixelRatio() },
      },
      vertexShader: DUST_VERT,
      fragmentShader: DUST_FRAG,
      transparent: true,
      depthWrite: false,
    }));
    const dust = new THREE.Points(dustGeo, dustMat);
    dust.frustumCulled = false;
    dust.renderOrder = 3;
    scene.add(dust);

    /* ---------- theme ---------- */
    let envLevel = PRESETS[presetRef.current].env;
    const glowMaterials = [gridMat, dustMat, ...rig.map((L) => L.coneMat), ...rig.map((L) => L.glowMat)];
    const applyTheme = () => {
      light = isLightTheme();
      renderer.toneMappingExposure = light ? 1.15 : 1.1;
      hemi.color.set(light ? '#ffffff' : '#3b3566');
      hemi.groundColor.set(light ? '#b9c3d6' : '#050508');
      hemi.intensity = light ? 1.7 : 0.45;
      floorMat.color.set(light ? '#e6eaf1' : '#272a36');
      floorMat.roughness = light ? 0.72 : 0.36;
      floorMat.metalness = light ? 0 : 0.22;
      plinthMat.color.set(light ? '#d3d9e4' : '#1b1d27');
      ringMat.color.set(light ? '#0066ff' : '#5cc8d6');
      aoMat.opacity = light ? 0.28 : 0.55;
      gridMat.uniforms.uBaseCol.value.set(light ? '#0f172a' : '#ffffff');
      gridMat.uniforms.uBase.value = light ? 0.08 : 0.014;
      gridMat.uniforms.uLight.value = light ? 1 : 0;
      glowMaterials.forEach((m) => setGlowBlending(m, light));
      dust.visible = !light;
      rig.forEach((L) => { L.glow.visible = !light; });
    };
    applyTheme();

    /* ---------- interaction ---------- */
    const orbit = { theta: 0, phi: 1.2, tTheta: 0, tPhi: 1.2 };
    const pointer = new THREE.Vector2();
    const parallax = new THREE.Vector2();
    const raycaster = new THREE.Raycaster();
    const floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const aimGoal = new THREE.Vector3();
    const hit = new THREE.Vector3();
    let hovering = false;
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    let radiusFit = 9;

    let realT = 0;
    let animT = 0;
    let dirtyUntil = 1.5;
    const markDirty = (sec = 1.5) => { dirtyUntil = Math.max(dirtyUntil, realT + sec); };
    wakeRef.current = () => markDirty(2);

    const setPointer = (e) => {
      const rect = canvas.getBoundingClientRect();
      pointer.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    };
    const onPointerDown = (e) => {
      dragging = true;
      hovering = true;
      lastX = e.clientX;
      lastY = e.clientY;
      setPointer(e);
      canvas.setPointerCapture?.(e.pointerId);
      markDirty();
    };
    const onPointerMove = (e) => {
      setPointer(e);
      hovering = true;
      if (dragging) {
        orbit.tTheta -= (e.clientX - lastX) * 0.006;
        orbit.tPhi = clamp(orbit.tPhi - (e.clientY - lastY) * 0.004, 0.78, 1.42);
        lastX = e.clientX;
        lastY = e.clientY;
      }
      markDirty();
    };
    const onPointerUp = (e) => {
      dragging = false;
      if (canvas.hasPointerCapture?.(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
      if (e.pointerType === 'touch') hovering = false;
      markDirty();
    };
    const onPointerLeave = () => {
      if (!dragging) hovering = false;
      markDirty();
    };
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerUp);
    canvas.addEventListener('pointerleave', onPointerLeave);

    /* ---------- frame ---------- */
    const renderNow = () => renderer.render(scene, camera);

    const frame = (dt) => {
      realT += dt;
      if (!reduced) animT += dt;
      const ease = (rate) => 1 - Math.exp(-dt * rate);
      const palette = goals();

      // key light: pointer → floor, otherwise a slow figure-eight
      if (hovering) {
        raycaster.setFromCamera(pointer, camera);
        if (raycaster.ray.intersectPlane(floorPlane, hit)) {
          if (hit.length() > 3.4) hit.setLength(3.4);
          aimGoal.copy(hit);
        }
      } else {
        aimGoal.set(Math.sin(animT * 0.33) * 2.0, 0, 0.4 + Math.sin(animT * 0.21) * 1.2);
      }
      rig[0].aim.lerp(aimGoal, ease(hovering ? 5 : 1.6));
      rig[1].aim.set(Math.cos(animT * 0.27 + 1) * 1.6, 0, Math.sin(animT * 0.19) * 1.1 - 0.2);

      envLevel += (PRESETS[presetRef.current].env - envLevel) * ease(2.5);
      scene.environmentIntensity = envLevel * (light ? 0.9 : 0.6);

      const beamBase = light ? 0.1 : 0.17;
      rig.forEach((L, i) => {
        const [goalColor, goalLevel] = palette[i];
        L.color.lerp(goalColor, ease(2.5));
        L.level += (goalLevel - L.level) * ease(2.5);
        // stage lights switch on one after another
        const on = reduced ? 1 : easeOutCubic(clamp((realT - 0.3 - i * 0.4) / 1.1, 0, 1));
        const lv = L.level * on;

        const { spot } = L;
        spot.target.position.copy(L.aim);
        spot.color.copy(L.color);
        spot.intensity = L.def.power * lv * (light ? 2.2 : 1);

        L.cone.position.copy(spot.position);
        L.cone.lookAt(L.aim);
        const len = spot.position.distanceTo(L.aim) * 1.08;
        const r = len * Math.tan(L.def.angle);
        L.cone.scale.set(r, r, len);
        L.coneMat.uniforms.uColor.value.copy(L.color);
        L.coneMat.uniforms.uOpacity.value = beamBase * lv;
        L.coneMat.uniforms.uTime.value = animT;

        L.fixture.position.copy(spot.position);
        L.fixture.lookAt(L.aim);
        L.lensMat.color.copy(L.color).multiplyScalar(0.25 + lv * 0.9);
        spotDir[i].subVectors(L.aim, spot.position).normalize();
        L.glow.position.copy(spot.position).addScaledVector(spotDir[i], 0.22);
        L.glowMat.color.copy(L.color);
        L.glowMat.opacity = Math.min(1, lv) * 0.9;

        spotPos[i].copy(spot.position);
        spotCol[i].copy(L.color).multiplyScalar(lv * (L.def.floor ?? 1));
      });
      dustMat.uniforms.uTime.value = animT;

      // sculpture
      hero.rotation.set(Math.sin(animT * 0.3) * 0.25, animT * 0.35, 0);
      hero.position.y = 1.38 + Math.sin(animT * 0.9) * 0.06;

      // camera: intro dolly, slow drift, drag orbit, pointer parallax
      orbit.theta += (orbit.tTheta - orbit.theta) * ease(5);
      orbit.phi += (orbit.tPhi - orbit.phi) * ease(5);
      parallax.lerp(hovering && !dragging ? pointer : ZERO2, ease(2));
      const intro = reduced ? 1 : easeInOutCubic(clamp(realT / 3, 0, 1));
      const drift = reduced ? 0 : Math.sin(animT * 0.11) * 0.32;
      const driftPhi = reduced ? 0 : Math.sin(animT * 0.083) * 0.035;
      const radius = radiusFit * (1 + (1 - intro) * 0.28);
      const phi = clamp(orbit.phi + driftPhi + parallax.y * 0.035 - (1 - intro) * 0.18, 0.6, 1.48);
      const theta = orbit.theta + drift - parallax.x * 0.06 + (1 - intro) * 0.35;
      camera.position.setFromSphericalCoords(radius, phi, theta).add(LOOK_AT);
      camera.lookAt(LOOK_AT);

      // with reduced motion, stop drawing once everything has settled
      if (reduced && realT > dirtyUntil) return;
      renderNow();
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
      // keep the whole stage in frame on narrow screens
      radiusFit = Math.max(8.8, 3.2 / (Math.tan(THREE.MathUtils.degToRad(FOV / 2)) * aspect));
      renderer.setSize(w, h);
      dustMat.uniforms.uPixelRatio.value = renderer.getPixelRatio();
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
      wakeRef.current = null;
      rig.forEach((L) => L.spot.dispose());
      disposables.forEach((d) => d.dispose());
      envRT.dispose();
      renderer.dispose();
      if (canvas.parentNode === mount) mount.removeChild(canvas);
    };
  }, []);

  return (
    <Wrap>
      <Canvas ref={mountRef} />
      <Toolbar>
        {PRESET_KEYS.map((key) => (
          <PresetBtn key={key} type="button" $active={preset === key} onClick={() => setPreset(key)}>
            {PRESETS[key].label}
          </PresetBtn>
        ))}
      </Toolbar>
      <Hint>Point to aim · drag to orbit</Hint>
    </Wrap>
  );
};

export default SpotlightDemo;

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
  /* soft vignette so the stage melts into the card instead of ending at hard edges */
  -webkit-mask-image: radial-gradient(ellipse 54% 58% at 50% 46%, #000 60%, transparent 100%);
  mask-image: radial-gradient(ellipse 54% 58% at 50% 46%, #000 60%, transparent 100%);
  &:active { cursor: grabbing; }
`;

const Toolbar = styled.div`
  position: absolute;
  top: 10px; left: 10px;
  display: flex; flex-wrap: wrap; gap: 6px;
`;

const PresetBtn = styled.button`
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

const Hint = styled.div`
  position: absolute;
  right: 12px; bottom: 10px;
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--text-muted);
  opacity: 0.7;
  pointer-events: none;
`;
