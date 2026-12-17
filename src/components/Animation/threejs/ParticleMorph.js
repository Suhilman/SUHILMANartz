import React, { useEffect, useRef, useState } from 'react';
import styled from 'styled-components';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { MeshSurfaceSampler } from 'three/examples/jsm/math/MeshSurfaceSampler.js';
import { observeCanvasSize } from './useCanvasSize';

/**
 * A cloud of glowing particles that morphs between shapes: the site owner's
 * name, a sphere, a torus knot, a spiral galaxy and a DNA helix. Each particle
 * travels with its own delay and a little swirl, the cursor pushes particles
 * out of its way, drag orbits, and a click (or the buttons) picks the next
 * shape. All motion runs in the vertex shader; the CPU only swaps targets.
 */

const SHAPES = [
  { key: 'name', label: 'Name' },
  { key: 'sphere', label: 'Sphere' },
  { key: 'knot', label: 'Knot' },
  { key: 'galaxy', label: 'Galaxy' },
  { key: 'helix', label: 'Helix' },
];

const AUTO_MS = 5200;
const MORPH_S = 1.9;

// ---- shape generators: each fills a Float32Array of n * 3 ----

function nameShape(n) {
  const c = document.createElement('canvas');
  c.width = 1200; c.height = 260;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '800 210px Inter, "Hanken Grotesk", system-ui, sans-serif';
  ctx.fillText('SUHILMAN', c.width / 2, c.height / 2 + 6);
  const { data } = ctx.getImageData(0, 0, c.width, c.height);
  const hits = [];
  for (let y = 0; y < c.height; y += 2) {
    for (let x = 0; x < c.width; x += 2) {
      if (data[(y * c.width + x) * 4 + 3] > 128) hits.push(x, y);
    }
  }
  const out = new Float32Array(n * 3);
  const scale = 7.6 / c.width;
  const count = hits.length / 2;
  for (let i = 0; i < n; i++) {
    const k = Math.floor(Math.random() * count) * 2;
    out[i * 3] = (hits[k] + Math.random() * 2 - c.width / 2) * scale;
    out[i * 3 + 1] = -(hits[k + 1] + Math.random() * 2 - c.height / 2) * scale;
    out[i * 3 + 2] = (Math.random() - 0.5) * 0.35;
  }
  return out;
}

function sphereShape(n) {
  const out = new Float32Array(n * 3);
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const y = 1 - (i / (n - 1)) * 2;
    const r = Math.sqrt(1 - y * y);
    const t = golden * i;
    const rad = 2.05 + (Math.random() - 0.5) * 0.12;
    out[i * 3] = Math.cos(t) * r * rad;
    out[i * 3 + 1] = y * rad;
    out[i * 3 + 2] = Math.sin(t) * r * rad;
  }
  return out;
}

function knotShape(n) {
  const geo = new THREE.TorusKnotGeometry(1.35, 0.42, 220, 28);
  const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial());
  const sampler = new MeshSurfaceSampler(mesh).build();
  const p = new THREE.Vector3();
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    sampler.sample(p);
    out[i * 3] = p.x; out[i * 3 + 1] = p.y; out[i * 3 + 2] = p.z;
  }
  geo.dispose();
  mesh.material.dispose();
  return out;
}

function galaxyShape(n) {
  const out = new Float32Array(n * 3);
  const arms = 3;
  for (let i = 0; i < n; i++) {
    const r = Math.pow(Math.random(), 0.65) * 3.3;
    const arm = ((i % arms) / arms) * Math.PI * 2;
    const spin = r * 1.25;
    const spread = 0.42 * Math.pow(Math.random(), 2.2) * (Math.random() < 0.5 ? 1 : -1);
    const a = arm + spin;
    // flat disc in XZ; the component tilts it towards the camera while it spins
    out[i * 3] = Math.cos(a) * r + spread * (Math.random() - 0.5) * 2;
    out[i * 3 + 1] = (Math.random() - 0.5) * 0.28 * (1.2 - r / 3.3);
    out[i * 3 + 2] = Math.sin(a) * r + spread * (Math.random() - 0.5) * 2;
  }
  return out;
}

function helixShape(n) {
  const out = new Float32Array(n * 3);
  const turns = 2.6, height = 4.6, radius = 1.05;
  for (let i = 0; i < n; i++) {
    const u = Math.random();
    const y = (u - 0.5) * height;
    const a = u * turns * Math.PI * 2;
    const kind = Math.random();
    let x, z;
    if (kind < 0.78) {
      const strand = kind < 0.39 ? 0 : Math.PI;
      const jitter = 0.07;
      x = Math.cos(a + strand) * radius + (Math.random() - 0.5) * jitter;
      z = Math.sin(a + strand) * radius + (Math.random() - 0.5) * jitter;
    } else {
      // base-pair rungs, snapped to evenly spaced steps
      const step = Math.round(u * 34) / 34;
      const sa = step * turns * Math.PI * 2;
      const t = Math.random() * 2 - 1;
      x = Math.cos(sa) * radius * t;
      z = Math.sin(sa) * radius * t;
      out[i * 3 + 1] = (step - 0.5) * height;
      out[i * 3] = x; out[i * 3 + 2] = z;
      continue;
    }
    out[i * 3] = x; out[i * 3 + 1] = y; out[i * 3 + 2] = z;
  }
  return out;
}

const BUILDERS = { name: nameShape, sphere: sphereShape, knot: knotShape, galaxy: galaxyShape, helix: helixShape };

// ---- shaders ----

const vertexShader = /* glsl */ `
  attribute vec3 aFrom;
  attribute vec3 aTo;
  attribute float aRand;
  uniform float uMix;
  uniform float uTime;
  uniform vec3 uMouse;
  uniform float uMouseStrength;
  uniform float uSize;
  uniform float uPixelRatio;
  varying float vRand;
  varying float vFade;

  void main() {
    // each particle starts a little later than the last, then eases in/out
    float t = clamp((uMix - aRand * 0.35) / 0.65, 0.0, 1.0);
    t = t * t * (3.0 - 2.0 * t);
    vec3 p = mix(aFrom, aTo, t);

    // swirl outward mid-flight
    float flight = sin(t * 3.14159);
    p += flight * vec3(
      sin(aRand * 41.0 + uTime * 0.9),
      cos(aRand * 29.0 + uTime * 1.1),
      sin(aRand * 17.0 - uTime * 0.7)
    ) * 0.55;

    // idle drift so the cloud never looks frozen
    p += 0.025 * vec3(
      sin(uTime * 1.3 + aRand * 23.0),
      cos(uTime * 1.1 + aRand * 19.0),
      sin(uTime * 0.9 + aRand * 13.0)
    );

    // the cursor pushes particles aside
    vec3 d = p - uMouse;
    float dist = length(d);
    float push = uMouseStrength * smoothstep(1.35, 0.0, dist);
    p += normalize(d + vec3(1e-4)) * push * 0.75;

    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = uSize * uPixelRatio * (0.55 + aRand * 0.9) * (1.0 + push * 0.8) / -mv.z;

    vRand = aRand;
    vFade = smoothstep(16.0, 4.0, -mv.z);
  }
`;

const fragmentShader = /* glsl */ `
  uniform vec3 uColorA;
  uniform vec3 uColorB;
  uniform vec3 uColorC;
  uniform float uAlpha;
  varying float vRand;
  varying float vFade;

  void main() {
    float d = length(gl_PointCoord - 0.5);
    float core = smoothstep(0.5, 0.0, d);
    float a = pow(core, 1.8);
    vec3 col = mix(uColorA, uColorB, smoothstep(0.55, 0.92, vRand));
    col = mix(col, uColorC, step(0.97, vRand)); // a few warm sparks
    if (a * uAlpha < 0.01) discard;
    gl_FragColor = vec4(col, a * uAlpha * (0.45 + 0.55 * vFade));
    // uniforms hold linear colours; convert back so cyan reads as the site's cyan
    #include <colorspace_fragment>
  }
`;

const PALETTES = {
  dark: { a: '#5cc8d6', b: '#9b87f5', c: '#e8789b', alpha: 0.72, blending: THREE.AdditiveBlending },
  light: { a: '#0066ff', b: '#0891b2', c: '#7c3aed', alpha: 0.75, blending: THREE.NormalBlending },
};

const ParticleMorph = () => {
  const mountRef = useRef(null);
  const [active, setActive] = useState('name');
  const requestRef = useRef(null); // set by the effect: (key) => void

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return undefined;

    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const n = mount.clientWidth < 560 ? 9000 : 18000;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
    camera.position.set(0, 0.4, 8);

    const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: false, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setClearColor(0x000000, 0);
    mount.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.enableZoom = false;
    controls.enablePan = false;
    controls.autoRotate = false;
    let dragging = false;
    controls.addEventListener('start', () => { dragging = true; });
    controls.addEventListener('end', () => { dragging = false; });

    // shapes are built once and reused
    const shapes = {};
    const getShape = (key) => {
      if (!shapes[key]) shapes[key] = BUILDERS[key](n);
      return shapes[key];
    };

    const geometry = new THREE.BufferGeometry();
    const from = new Float32Array(getShape('name'));
    const to = new Float32Array(getShape('name'));
    const rand = new Float32Array(n);
    for (let i = 0; i < n; i++) rand[i] = Math.random();
    // three needs a `position` attribute for bounds; the shader ignores it
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    geometry.setAttribute('aFrom', new THREE.BufferAttribute(from, 3));
    geometry.setAttribute('aTo', new THREE.BufferAttribute(to, 3));
    geometry.setAttribute('aRand', new THREE.BufferAttribute(rand, 1));
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 6);

    const uniforms = {
      uMix: { value: 1 },
      uTime: { value: 0 },
      uMouse: { value: new THREE.Vector3(99, 99, 99) },
      uMouseStrength: { value: 0 },
      uSize: { value: 27 },
      uPixelRatio: { value: renderer.getPixelRatio() },
      uColorA: { value: new THREE.Color() },
      uColorB: { value: new THREE.Color() },
      uColorC: { value: new THREE.Color() },
      uAlpha: { value: 1 },
    };
    const material = new THREE.ShaderMaterial({
      vertexShader, fragmentShader, uniforms,
      transparent: true, depthWrite: false,
    });
    const points = new THREE.Points(geometry, material);
    scene.add(points);

    const applyTheme = () => {
      const pal = document.body.getAttribute('data-theme') === 'light' ? PALETTES.light : PALETTES.dark;
      uniforms.uColorA.value.set(pal.a);
      uniforms.uColorB.value.set(pal.b);
      uniforms.uColorC.value.set(pal.c);
      uniforms.uAlpha.value = pal.alpha;
      material.blending = pal.blending;
      material.needsUpdate = true;
    };
    applyTheme();
    const themeObserver = new MutationObserver(applyTheme);
    themeObserver.observe(document.body, { attributes: true, attributeFilter: ['data-theme'] });

    // ---- morphing ----
    const clock = new THREE.Clock();
    let current = 'name';
    let morphStart = -1;
    let lastSwitch = performance.now();

    const morphTo = (key) => {
      if (key === current && morphStart < 0) return;
      // freeze where particles are right now, so a mid-flight switch doesn't jump
      const m = uniforms.uMix.value;
      for (let i = 0; i < n; i++) {
        let t = Math.min(Math.max((m - rand[i] * 0.35) / 0.65, 0), 1);
        t = t * t * (3 - 2 * t);
        const j = i * 3;
        from[j] += (to[j] - from[j]) * t;
        from[j + 1] += (to[j + 1] - from[j + 1]) * t;
        from[j + 2] += (to[j + 2] - from[j + 2]) * t;
      }
      to.set(getShape(key));
      geometry.attributes.aFrom.needsUpdate = true;
      geometry.attributes.aTo.needsUpdate = true;
      uniforms.uMix.value = 0;
      morphStart = clock.getElapsedTime();
      current = key;
      lastSwitch = performance.now();
      setActive(key);
    };
    const next = () => {
      const i = SHAPES.findIndex((s) => s.key === current);
      morphTo(SHAPES[(i + 1) % SHAPES.length].key);
    };
    requestRef.current = morphTo;

    let disposed = false;
    if (document.fonts && document.fonts.load) {
      document.fonts.load('800 210px Inter').then(() => {
        if (disposed) return;
        delete shapes.name;
        if (current === 'name' && morphStart < 0) {
          to.set(getShape('name'));
          from.set(to);
          geometry.attributes.aFrom.needsUpdate = true;
          geometry.attributes.aTo.needsUpdate = true;
        }
      }).catch(() => {});
    }

    // ---- pointer: project onto a plane through the origin facing the camera ----
    const raycaster = new THREE.Raycaster();
    const sph = new THREE.Spherical();
    const ndc = new THREE.Vector2();
    const plane = new THREE.Plane();
    const hit = new THREE.Vector3();
    let pointerInside = false;
    let downAt = null;

    const onMove = (e) => {
      const r = renderer.domElement.getBoundingClientRect();
      ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      pointerInside = true;
    };
    const onLeave = () => { pointerInside = false; };
    const onDown = (e) => { downAt = { x: e.clientX, y: e.clientY }; };
    const onUp = (e) => {
      // a click, not the end of a drag-to-orbit
      if (downAt && Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) < 6) next();
      downAt = null;
    };
    const el = renderer.domElement;
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerleave', onLeave);
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointerup', onUp);

    // ---- sizing: keep the name fully in frame on narrow panels ----
    const stopObserving = observeCanvasSize(mount, (w, h) => {
      camera.aspect = w / h;
      const halfFov = THREE.MathUtils.degToRad(camera.fov / 2);
      const fitWidth = 4.2 / (Math.tan(halfFov) * camera.aspect);
      camera.position.setLength(Math.max(8, fitWidth));
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });

    // ---- loop, paused offscreen / in background tabs ----
    let raf = 0;
    let visible = true;
    const tick = () => {
      raf = 0;
      if (!visible || document.hidden) return;
      const dt = Math.min(clock.getDelta(), 0.05);
      const t = clock.elapsedTime;
      uniforms.uTime.value = reduceMotion ? 0 : t;

      // the name faces the viewer; every other shape slowly turns
      if (current === 'name') {
        const home = Math.round(points.rotation.y / (Math.PI * 2)) * Math.PI * 2;
        points.rotation.y += (home - points.rotation.y) * 0.06;
        if (!dragging) {
          sph.setFromVector3(camera.position);
          sph.theta += (0 - sph.theta) * 0.05;
          sph.phi += (Math.PI / 2 - 0.05 - sph.phi) * 0.05;
          camera.position.setFromSpherical(sph);
        }
      } else if (!reduceMotion) {
        points.rotation.y += dt * 0.22;
      }
      // Euler XYZ spins about Y first, then tilts about X: the galaxy turns in its own
      // plane, tilted ~55deg so it never reads as a flat line.
      const tiltTarget = current === 'galaxy' ? 0.95 : 0;
      points.rotation.x += (tiltTarget - points.rotation.x) * 0.05;

      if (morphStart >= 0) {
        const k = Math.min((t - morphStart) / (reduceMotion ? 0.01 : MORPH_S), 1);
        uniforms.uMix.value = k;
        if (k >= 1) morphStart = -1;
      }
      if (!reduceMotion && morphStart < 0 && performance.now() - lastSwitch > AUTO_MS && !pointerInside) next();

      if (pointerInside) {
        raycaster.setFromCamera(ndc, camera);
        plane.setFromNormalAndCoplanarPoint(camera.getWorldDirection(new THREE.Vector3()).negate(), new THREE.Vector3());
        if (raycaster.ray.intersectPlane(plane, hit)) uniforms.uMouse.value.lerp(points.worldToLocal(hit), 0.25);
      }
      const target = pointerInside ? 1 : 0;
      uniforms.uMouseStrength.value += (target - uniforms.uMouseStrength.value) * 0.08;

      controls.update();
      renderer.render(scene, camera);
      raf = requestAnimationFrame(tick);
    };
    const start = () => { if (!raf) raf = requestAnimationFrame(tick); };

    const io = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      // the auto-cycle timer only counts while the demo is on screen
      if (visible) { lastSwitch = performance.now(); start(); }
    }, { threshold: 0.05 });
    io.observe(mount);
    const onVisibility = () => { if (!document.hidden) start(); };
    document.addEventListener('visibilitychange', onVisibility);
    start();

    return () => {
      disposed = true;
      if (raf) cancelAnimationFrame(raf);
      io.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      themeObserver.disconnect();
      stopObserving();
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerleave', onLeave);
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointerup', onUp);
      controls.dispose();
      geometry.dispose();
      material.dispose();
      renderer.dispose();
      requestRef.current = null;
      if (el.parentNode === mount) mount.removeChild(el);
    };
  }, []);

  return (
    <Wrap>
      <Canvas ref={mountRef} />
      <Toolbar>
        {SHAPES.map((s) => (
          <ShapeBtn key={s.key} $active={active === s.key} onClick={() => requestRef.current && requestRef.current(s.key)}>
            {s.label}
          </ShapeBtn>
        ))}
      </Toolbar>
      <Hint>Drag to orbit · move through the particles · click to morph</Hint>
    </Wrap>
  );
};

export default ParticleMorph;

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
  touch-action: pan-y;
  &:active { cursor: grabbing; }
`;

const Toolbar = styled.div`
  position: absolute;
  top: 10px; left: 10px;
  display: flex; flex-wrap: wrap; gap: 6px;
  z-index: 1;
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

const Hint = styled.div`
  position: absolute;
  left: 12px; bottom: 10px;
  font-family: var(--font-mono);
  font-size: 10.5px;
  letter-spacing: 0.04em;
  color: var(--text-muted);
  pointer-events: none;
  z-index: 1;
`;
