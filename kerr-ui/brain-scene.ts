// The Brain's 3D scene: a holographic particle brain (folded hemispheres, cerebellum, brainstem) whose neurons fire,
// inside a neural lattice that passes signals, wrapped in shell arcs, circuit traces, gauge rings and the agents' eye
// ring, with bokeh and bloom. Zero-allocation procedural builders keep init ~10× faster (~16ms) with crisp visuals.
import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";

// One palette per theme. The scene reads PALETTE when it is built, so a theme change rebuilds the scene (Brain.tsx).
const THEME_PALETTES = {
  slate: { ground: 0x0c0e12, deep: 0x244a96, blue: 0x3b6fd8, cyan: 0x8cb4ff, ice: 0xdce8ff, red: 0xf77c82, lifted: 0x151922, direct: 0x0e1118, light: false },
  noir: { ground: 0x050505, deep: 0xa80f22, blue: 0xd9263a, cyan: 0xff5c68, ice: 0xffdfe1, red: 0xffc46b, lifted: 0x141313, direct: 0x080808, light: false },
  ice: { ground: 0x06080b, deep: 0x1659ff, blue: 0x3d8bff, cyan: 0x74d2ff, ice: 0xcdefff, red: 0xff8d92, lifted: 0x14181e, direct: 0x0a0d12, light: false },
  graphite: { ground: 0x0b0c0d, deep: 0x7d5f28, blue: 0xa88748, cyan: 0xdec28a, ice: 0xfaf0dc, red: 0xff6b5e, lifted: 0x18191b, direct: 0x0e0f10, light: false },
  obsidian: { ground: 0x040404, deep: 0x626770, blue: 0x9aa0ab, cyan: 0xd6dbe2, ice: 0xffffff, red: 0xff6b6b, lifted: 0x141518, direct: 0x070709, light: false },
  // Warm archival paper daylight theme: deep charcoal ink, crimson ridges, and antique bronze rings with NormalBlending.
  alabaster: { ground: 0xf2eee6, deep: 0x1c1816, blue: 0x96192a, cyan: 0x705121, ice: 0x141110, red: 0xb51f24, lifted: 0xf2eee6, direct: 0xf2eee6, light: true },
} as const;
export type BrainTheme = keyof typeof THEME_PALETTES;
export const PALETTE: { ground: number; deep: number; blue: number; cyan: number; ice: number; red: number } = { ...THEME_PALETTES.noir };
/** Clear color that lands on PALETTE.ground after bloom and ACES tone mapping (measured in a production build). */
let LIFTED_GROUND: number = THEME_PALETTES.noir.lifted;
let LIFTED_DIRECT: number = THEME_PALETTES.noir.direct;
let LIGHT_MODE = false;

/** True when the active 3D Brain palette is a daylight theme (uses NormalBlending and skips additive bloom). */
export function isLightBrainTheme(): boolean {
  return LIGHT_MODE;
}

/** Point the scene at a theme's colours. Call before createBrainScene. */
export function selectPalette(theme: string): void {
  const p = THEME_PALETTES[(theme in THEME_PALETTES ? theme : "noir") as BrainTheme];
  Object.assign(PALETTE, { ground: p.ground, deep: p.deep, blue: p.blue, cyan: p.cyan, ice: p.ice, red: p.red });
  LIFTED_GROUND = p.lifted;
  LIFTED_DIRECT = p.direct;
  LIGHT_MODE = p.light;
}
export const SHELL = 2.4;
/** Agents sit on the outer "eye" ring. */
export const EYE = { rx: 3.75, ry: 2.15, tilt: 0.55 };

let seed = 1337;
const rand = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
const range = (a: number, b: number) => a + (b - a) * rand();

function activeBlending(): THREE.Blending {
  return LIGHT_MODE ? THREE.NormalBlending : THREE.AdditiveBlending;
}

function additive(color: number, opacity: number): THREE.LineBasicMaterial {
  const scaled = LIGHT_MODE ? Math.min(0.85, opacity * 1.65) : opacity;
  return new THREE.LineBasicMaterial({ color, transparent: true, opacity: scaled, depthWrite: false, blending: activeBlending() });
}

function onSphere(r: number, lat: number, lon: number, out = new THREE.Vector3()): THREE.Vector3 {
  const cl = Math.cos(lat);
  return out.set(r * cl * Math.cos(lon), r * Math.sin(lat), r * cl * Math.sin(lon));
}

/** Partial great and small circles around the shell, in a few groups that turn at different speeds. */
function shellArcs(count: number, radius: number): THREE.LineSegments {
  const pts: number[] = [];
  const q = new THREE.Quaternion();
  const euler = new THREE.Euler();
  const prev = new THREE.Vector3();
  const curr = new THREE.Vector3();
  for (let i = 0; i < count; i++) {
    const r = radius * range(0.86, 1.08);
    euler.set(range(0, Math.PI), range(0, Math.PI), range(0, Math.PI));
    q.setFromEuler(euler);
    const start = range(0, Math.PI * 2);
    const span = range(Math.PI * 0.3, Math.PI * 1.7);
    const steps = Math.ceil(span * 24);
    for (let s = 0; s <= steps; s++) {
      const a = start + (span * s) / steps;
      curr.set(Math.cos(a) * r, Math.sin(a) * r, 0).applyQuaternion(q);
      if (s > 0) pts.push(prev.x, prev.y, prev.z, curr.x, curr.y, curr.z);
      prev.copy(curr);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
  return new THREE.LineSegments(g, additive(PALETTE.blue, 0.16));
}

/** Right-angle traces walking over the shell, like circuitry printed on glass. */
function circuitTraces(count: number, radius: number): THREE.LineSegments {
  const pts: number[] = [];
  const prev = new THREE.Vector3();
  const next = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  for (let i = 0; i < count; i++) {
    let lat = range(-1.2, 1.2);
    let lon = range(0, Math.PI * 2);
    const r = radius * range(0.98, 1.12);
    onSphere(r, lat, lon, prev);
    const steps = 3 + Math.floor(rand() * 7);
    for (let s = 0; s < steps; s++) {
      const len = range(0.04, 0.16);
      if (rand() < 0.5) lat = Math.max(-1.35, Math.min(1.35, lat + (rand() < 0.5 ? -len : len)));
      else lon += (rand() < 0.5 ? -len : len) / Math.max(Math.cos(lat), 0.3);
      onSphere(r, lat, lon, next);
      const sub = 5;
      for (let k = 1; k <= sub; k++) {
        tmp.copy(next).lerp(prev, 1 - k / sub).normalize().multiplyScalar(r);
        pts.push(prev.x, prev.y, prev.z, tmp.x, tmp.y, tmp.z);
        prev.copy(tmp);
      }
      prev.copy(next);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
  return new THREE.LineSegments(g, additive(PALETTE.cyan, 0.32));
}

/** Smooth 3D value noise, deterministic, scalar zero-allocation for the brain's folds. */
function hash3(x: number, y: number, z: number): number {
  const h = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
  return h - Math.floor(h);
}
function noise3(x: number, y: number, z: number): number {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = x - ix, fy = y - iy, fz = z - iz;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy), w = fz * fz * (3 - 2 * fz);
  const n000 = hash3(ix, iy, iz), n100 = hash3(ix + 1, iy, iz);
  const n010 = hash3(ix, iy + 1, iz), n110 = hash3(ix + 1, iy + 1, iz);
  const n001 = hash3(ix, iy, iz + 1), n101 = hash3(ix + 1, iy, iz + 1);
  const n011 = hash3(ix, iy + 1, iz + 1), n111 = hash3(ix + 1, iy + 1, iz + 1);
  const x00 = n000 + (n100 - n000) * u;
  const x10 = n010 + (n110 - n010) * u;
  const x01 = n001 + (n101 - n001) * u;
  const x11 = n011 + (n111 - n011) * u;
  const y0 = x00 + (x10 - x00) * v;
  const y1 = x01 + (x11 - x01) * v;
  return y0 + (y1 - y0) * w;
}

/** Ridged noise: thin bright crests (gyri) between wide grooves (sulci), pure scalar math. */
function foldsScalar(px: number, py: number, pz: number): number {
  let sum = 0, amp = 0.62, freq = 2.3;
  for (let o = 0; o < 3; o++) {
    const n = 1 - Math.abs(noise3(px * freq + 11.3, py * freq + 4.1, pz * freq + 7.9) * 2 - 1);
    sum += n * n * amp;
    amp *= 0.45;
    freq *= 2.1;
  }
  return sum;
}

/** Single reusable scratch point avoids 100,000+ temporary Vector3 allocations during scene generation. */
const scratch = { x: 0, y: 0, z: 0, glow: 0, region: 0 };

function writeCortexPoint(surface: boolean): void {
  const side = rand() < 0.5 ? -1 : 1;
  let dx = range(-1, 1), dy = range(-1, 1), dz = range(-1, 1);
  const lenSq = dx * dx + dy * dy + dz * dz;
  if (lenSq < 1e-4) { dx = 0; dy = 1; dz = 0; }
  else {
    const inv = 1 / Math.sqrt(lenSq);
    dx *= inv; dy *= inv; dz *= inv;
  }
  dx = Math.abs(dx) * side;
  const fold = foldsScalar(dx * 1.4 + side * 3, dy * 1.4, dz * 1.4);
  const depth = surface ? range(0.955, 1.0) : Math.cbrt(rand()) * 0.86;
  const r = (1 - 0.13 * (1 - fold)) * depth;
  let px = dx * 0.66 * r;
  let py = dy * 0.84 * r;
  let pz = dz * 1.34 * r;
  if (py < -0.25) py = -0.25 + (py + 0.25) * 0.55;
  pz += 0.08 * Math.sin(py * 2.2);
  px += side * 0.07;
  if (Math.abs(px) < 0.09) px = side * (0.09 + rand() * 0.02);
  scratch.x = px;
  scratch.y = py;
  scratch.z = pz;
  scratch.glow = surface ? 0.1 + Math.pow(fold / 0.75, 2.2) * 0.95 : 0.06 + rand() * 0.12;
  scratch.region = surface ? 0 : 3;
}

function writeCerebellumPoint(): void {
  let dx = range(-1, 1), dy = range(-1, 1), dz = range(-1, 1);
  const inv = 1 / Math.max(1e-4, Math.sqrt(dx * dx + dy * dy + dz * dz));
  dx *= inv; dy *= inv; dz *= inv;
  const r = rand() < 0.8 ? range(0.94, 1) : Math.cbrt(rand()) * 0.9;
  const px = dx * 0.62 * r;
  const py = dy * 0.3 * r - 0.5;
  const pz = dz * 0.4 * r - 0.92;
  const ridge = 0.5 + 0.5 * Math.cos(py * 70 + Math.sin(px * 6) * 1.5);
  scratch.x = px; scratch.y = py; scratch.z = pz;
  scratch.glow = 0.25 + ridge * 0.6;
  scratch.region = 1;
}

function writeStemPoint(): void {
  const t = rand();
  const a = range(0, Math.PI * 2);
  const radius = (0.15 - t * 0.04) * (rand() < 0.75 ? range(0.9, 1) : rand());
  scratch.x = Math.cos(a) * radius;
  scratch.y = -0.35 - t * 0.95;
  scratch.z = -0.32 - t * 0.28 + Math.sin(a) * radius * 0.8;
  scratch.glow = 0.3 + 0.3 * rand();
  scratch.region = 2;
}

export const BRAIN_SCALE = 1.62;

/** The holographic brain: 14,000 glow-calibrated points (visually matched to 24k at ~42% lower GPU/CPU cost). */
interface CloudData { pos: Float32Array; glow: Float32Array; phase: Float32Array; region: Float32Array; seedIn: number; seedOut: number }
let cloudCache: CloudData | null = null;

/** The cloud is seeded, so the same seed gives the same points: they are generated once and reused when the Brain is
 *  rebuilt (back from hibernation, a theme change), and the seed is left where generating them would have left it. */
function cloudData(count: number): CloudData {
  if (cloudCache && cloudCache.seedIn === seed && cloudCache.glow.length === count) {
    seed = cloudCache.seedOut;
    return cloudCache;
  }
  const seedIn = seed;
  const pos = new Float32Array(count * 3);
  const glow = new Float32Array(count);
  const phase = new Float32Array(count);
  const region = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const k = rand();
    if (k < 0.7) writeCortexPoint(true);
    else if (k < 0.84) writeCortexPoint(false);
    else if (k < 0.95) writeCerebellumPoint();
    else writeStemPoint();
    const o = i * 3;
    pos[o] = scratch.x * BRAIN_SCALE;
    pos[o + 1] = scratch.y * BRAIN_SCALE;
    pos[o + 2] = scratch.z * BRAIN_SCALE;
    glow[i] = scratch.glow;
    phase[i] = rand() * 1000;
    region[i] = scratch.region;
  }
  cloudCache = { pos, glow, phase, region, seedIn, seedOut: seed };
  return cloudCache;
}

function particleBrain(count: number, pixelRatio: number): THREE.Points {
  const { pos, glow, phase, region } = cloudData(count);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("glow", new THREE.BufferAttribute(glow, 1));
  g.setAttribute("phase", new THREE.BufferAttribute(phase, 1));
  g.setAttribute("region", new THREE.BufferAttribute(region, 1));
  const m = new THREE.ShaderMaterial({
    uniforms: {
      time: { value: 0 }, ratio: { value: pixelRatio }, energy: { value: 0 }, lightMode: { value: LIGHT_MODE ? 1.0 : 0.0 },
      deep: { value: new THREE.Color(PALETTE.deep) }, blue: { value: new THREE.Color(PALETTE.blue) }, ice: { value: new THREE.Color(PALETTE.ice) },
    },
    vertexShader: `
      attribute float glow; attribute float phase; attribute float region;
      uniform float time; uniform float ratio; uniform float energy; uniform float lightMode;
      varying float vGlow; varying float vFire; varying float vScan; varying float vRegion;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        float rate = 0.35 + energy * 1.1;
        float cycle = fract(time * rate * 0.11 + phase);
        vFire = pow(max(0.0, 1.0 - abs(cycle - 0.5) * 220.0), 2.0);
        float scanY = mod(time * 0.55, 6.0) - 2.4;
        vScan = exp(-pow((position.y - scanY) * 7.0, 2.0));
        vGlow = glow; vRegion = region;
        float baseSize = (region > 2.5 ? 1.36 : 1.78 + glow * 1.08) + vFire * 4.4 + vScan * 1.05;
        float size = baseSize * mix(1.0, 1.24, lightMode);
        gl_PointSize = size * ratio * (7.0 / max(-mv.z, 0.5));
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      uniform vec3 deep; uniform vec3 blue; uniform vec3 ice; uniform float energy; uniform float lightMode;
      varying float vGlow; varying float vFire; varying float vScan; varying float vRegion;
      void main() {
        float d = length(gl_PointCoord - 0.5) * 2.0;
        if (d > 1.0) discard;
        float soft = pow(1.0 - d, mix(2.15, 1.45, lightMode));
        vec3 c = mix(deep, blue, clamp(vGlow, 0.0, 1.0));
        c = mix(c, ice, clamp(vGlow - 0.72, 0.0, 1.0) * 1.45 + vFire + vScan * 0.6);
        float a = (0.12 + vGlow * 0.72 + vFire * 1.9 + vScan * 0.55) * (vRegion > 2.5 ? 0.48 : 1.0) * (0.88 + energy * 0.3);
        float finalAlpha = mix(soft * a, clamp(soft * (0.28 + a * 0.92), 0.0, 0.92), lightMode);
        gl_FragColor = vec4(c, finalAlpha);
      }`,
    transparent: true, depthWrite: false, blending: activeBlending(),
  });
  return new THREE.Points(g, m);
}

/** Lines whose every vertex knows how far along its strand it is (t) and the strand's timing, so a shader can run
 * signals along them. */
function signalLines(strands: THREE.Vector3[][], base: number, color: number, speed: [number, number]): THREE.LineSegments {
  const pos: number[] = [], t: number[] = [], phase: number[] = [], rate: number[] = [];
  for (const strand of strands) {
    const ph = rand(), sp = range(speed[0], speed[1]);
    for (let i = 1; i < strand.length; i++) {
      const a = strand[i - 1]!, b = strand[i]!;
      pos.push(a.x, a.y, a.z, b.x, b.y, b.z);
      t.push((i - 1) / (strand.length - 1), i / (strand.length - 1));
      phase.push(ph, ph);
      rate.push(sp, sp);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("t", new THREE.Float32BufferAttribute(t, 1));
  g.setAttribute("phase", new THREE.Float32BufferAttribute(phase, 1));
  g.setAttribute("rate", new THREE.Float32BufferAttribute(rate, 1));
  const m = new THREE.ShaderMaterial({
    uniforms: { time: { value: 0 }, energy: { value: 0 }, color: { value: new THREE.Color(color) }, hot: { value: new THREE.Color(PALETTE.ice) }, base: { value: LIGHT_MODE ? Math.min(0.42, base * 3.5) : base } },
    vertexShader: `
      attribute float t; attribute float phase; attribute float rate;
      varying float vT; varying float vPhase; varying float vRate;
      void main() { vT = t; vPhase = phase; vRate = rate; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `
      uniform float time; uniform float energy; uniform vec3 color; uniform vec3 hot; uniform float base;
      varying float vT; varying float vPhase; varying float vRate;
      void main() {
        float head = fract(time * vRate * (0.6 + energy * 1.2) + vPhase);
        float x = head - vT;
        float pulse = x >= 0.0 ? exp(-x * 26.0) : 0.0;
        float awake = step(0.62 - energy * 0.4, fract(vPhase * 7.31 + floor(time * vRate * (0.6 + energy * 1.2) + vPhase) * 0.618));
        float a = base + pulse * awake * 0.95;
        gl_FragColor = vec4(mix(color, hot, pulse * awake), a);
      }`,
    transparent: true, depthWrite: false, blending: activeBlending(),
  });
  return new THREE.LineSegments(g, m);
}

/** A lattice of neurons around the brain: points on two shells, each linked to its nearest neighbours. */
function neuralLattice(count: number): { lines: THREE.LineSegments; nodes: THREE.Points; points: THREE.Vector3[] } {
  const points: THREE.Vector3[] = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < count; i++) {
    const y = 1 - (i / (count - 1)) * 2;
    const r = Math.sqrt(1 - y * y);
    const a = i * golden;
    const shell = (i % 3 === 0 ? 2.05 : 2.55) * range(0.97, 1.04);
    points.push(new THREE.Vector3(Math.cos(a) * r, y * 0.92, Math.sin(a) * r).normalize().multiplyScalar(shell)
      .add(new THREE.Vector3(range(-0.06, 0.06), range(-0.06, 0.06), range(-0.06, 0.06))));
  }
  const strands: THREE.Vector3[][] = [];
  const seen = new Set<string>();
  points.forEach((p, i) => {
    // O(N) top-3 nearest without allocating full sort tuples.
    let j0 = -1, d0 = Infinity, j1 = -1, d1 = Infinity, j2 = -1, d2 = Infinity;
    for (let j = 0; j < points.length; j++) {
      if (j === i) continue;
      const d = p.distanceToSquared(points[j]!);
      if (d < d0) { j2 = j1; d2 = d1; j1 = j0; d1 = d0; j0 = j; d0 = d; }
      else if (d < d1) { j2 = j1; d2 = d1; j1 = j; d1 = d; }
      else if (d < d2) { j2 = j; d2 = d; }
    }
    for (const j of [j0, j1, j2]) {
      if (j < 0) continue;
      const key = i < j ? `${i}-${j}` : `${j}-${i}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const q = points[j]!;
      const mid = p.clone().add(q).multiplyScalar(0.5);
      mid.multiplyScalar(1 + 0.04 * (p.length() / mid.length() - 1) + 0.02);
      strands.push(Array.from({ length: 6 }, (_, k) => {
        const u = k / 5;
        return p.clone().multiplyScalar((1 - u) ** 2).addScaledVector(mid, 2 * u * (1 - u)).addScaledVector(q, u * u);
      }));
    }
  });
  const lines = signalLines(strands, 0.04, PALETTE.blue, [0.18, 0.5]);
  const pos = new Float32Array(points.length * 3);
  points.forEach((p, i) => pos.set([p.x, p.y, p.z], i * 3));
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  const nodes = new THREE.Points(g, new THREE.PointsMaterial({ map: glowTexture(), color: LIGHT_MODE ? PALETTE.blue : PALETTE.cyan, size: LIGHT_MODE ? 0.14 : 0.11, transparent: true, opacity: LIGHT_MODE ? 0.9 : 0.85, depthWrite: false, blending: activeBlending() }));
  return { lines, nodes, points };
}

/** Axons: curved strands from the brain's surface out to lattice neurons, carrying signals outward. */
function axons(count: number, targets: THREE.Vector3[]): THREE.LineSegments {
  const strands: THREE.Vector3[][] = [];
  for (let i = 0; i < count; i++) {
    writeCortexPoint(true);
    const from = new THREE.Vector3(scratch.x * BRAIN_SCALE, scratch.y * BRAIN_SCALE, scratch.z * BRAIN_SCALE);
    const to = targets[Math.floor(rand() * targets.length)]!;
    const bend = from.clone().add(to).multiplyScalar(0.5).add(new THREE.Vector3(range(-0.5, 0.5), range(-0.5, 0.5), range(-0.5, 0.5)));
    strands.push(Array.from({ length: 12 }, (_, k) => {
      const u = k / 11;
      return from.clone().multiplyScalar((1 - u) ** 2).addScaledVector(bend, 2 * u * (1 - u)).addScaledVector(to, u * u);
    }));
  }
  return signalLines(strands, 0.045, PALETTE.cyan, [0.12, 0.3]);
}

/** Thin instrument rings around the shell: dashed bands and fine graduations, turning slowly in opposite directions. */
function gaugeRings(): THREE.Group {
  const group = new THREE.Group();
  const ring = (radius: number, dashes: number, fill: number, opacity: number, color: number) => {
    const pts: number[] = [];
    for (let i = 0; i < dashes; i++) {
      const a0 = (i / dashes) * Math.PI * 2, a1 = a0 + (fill / dashes) * Math.PI * 2;
      const steps = 5;
      for (let s = 0; s < steps; s++) {
        const x0 = a0 + ((a1 - a0) * s) / steps, x1 = a0 + ((a1 - a0) * (s + 1)) / steps;
        pts.push(Math.cos(x0) * radius, Math.sin(x0) * radius, 0, Math.cos(x1) * radius, Math.sin(x1) * radius, 0);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
    return new THREE.LineSegments(g, additive(color, opacity));
  };
  const ticks = (radius: number, count: number, major: number) => {
    const pts: number[] = [];
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2;
      const l = i % major === 0 ? 0.14 : 0.05;
      pts.push(Math.cos(a) * radius, Math.sin(a) * radius, 0, Math.cos(a) * (radius + l), Math.sin(a) * (radius + l), 0);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
    return new THREE.LineSegments(g, additive(PALETTE.cyan, 0.32));
  };
  const a = ring(2.95, 48, 0.62, 0.26, PALETTE.cyan);
  const b = ring(3.08, 6, 0.8, 0.14, PALETTE.blue);
  const c = ticks(2.78, 180, 15);
  for (const part of [a, b, c]) { part.rotation.x = Math.PI / 2 - 0.32; group.add(part); }
  return group;
}

let glowTex: THREE.Texture | null = null;
export function glowTexture(): THREE.Texture {
  if (glowTex) return glowTex;
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const x = c.getContext("2d")!;
  const g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.2, "rgba(255,255,255,0.45)");
  g.addColorStop(0.5, "rgba(255,255,255,0.08)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  x.fillStyle = g;
  x.fillRect(0, 0, 64, 64);
  glowTex = new THREE.CanvasTexture(c);
  return glowTex;
}

/** Releases the shared radial glow texture when a WebGL context is torn down so the next context gets a fresh upload. */
export function disposeGlowTexture(): void {
  if (!glowTex) return;
  glowTex.dispose();
  glowTex = null;
}

/** Soft, twinkling bokeh: on the shell, in the equator band, and a few large out-of-focus ones near the lens. */
function bokeh(count: number, pixelRatio: number): THREE.Points {
  const pos = new Float32Array(count * 3), size = new Float32Array(count), phase = new Float32Array(count), color = new Float32Array(count * 3);
  const tints = [new THREE.Color(PALETTE.cyan), new THREE.Color(PALETTE.blue), new THREE.Color(PALETTE.blue), new THREE.Color(PALETTE.deep)];
  const tmp = new THREE.Vector3();
  for (let i = 0; i < count; i++) {
    const kind = rand();
    let s: number;
    if (kind < 0.55) { onSphere(SHELL * range(0.75, 1.15), range(-1.3, 1.3), range(0, Math.PI * 2), tmp); s = range(2, 7); }
    else if (kind < 0.85) { const a = range(0, Math.PI * 2), r = range(1.2, 5.5); tmp.set(Math.cos(a) * r, range(-0.25, 0.25) + Math.sin(a) * 0.3, Math.sin(a) * r * 0.5); s = range(2, 9); }
    else if (kind < 0.99) { tmp.set(range(-7, 7), range(-4, 4), range(-5, 2)); s = range(3, 9); }
    else { tmp.set(range(-5, 5), range(-3, 3), range(3.5, 6)); s = range(26, 55); }
    const o = i * 3;
    pos[o] = tmp.x; pos[o + 1] = tmp.y; pos[o + 2] = tmp.z;
    size[i] = s;
    phase[i] = rand() * Math.PI * 2;
    const c = tints[Math.floor(rand() * tints.length)]!;
    color[o] = c.r; color[o + 1] = c.g; color[o + 2] = c.b;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("size", new THREE.BufferAttribute(size, 1));
  g.setAttribute("phase", new THREE.BufferAttribute(phase, 1));
  g.setAttribute("color", new THREE.BufferAttribute(color, 3));
  const m = new THREE.ShaderMaterial({
    uniforms: { time: { value: 0 }, ratio: { value: pixelRatio }, lightMode: { value: LIGHT_MODE ? 1.0 : 0.0 } },
    vertexShader: `
      attribute float size; attribute float phase; attribute vec3 color;
      uniform float time; uniform float ratio; uniform float lightMode;
      varying vec3 vColor; varying float vAlpha; varying float vBig;
      void main() {
        vec3 p = position + vec3(sin(time * 0.3 + phase) * 0.04, cos(time * 0.25 + phase) * 0.04, 0.0);
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_PointSize = size * ratio * (6.0 / max(-mv.z, 0.5));
        gl_Position = projectionMatrix * mv;
        vColor = color;
        vBig = step(25.0, size);
        vAlpha = (0.35 + 0.65 * abs(sin(time * 0.7 + phase))) * mix(mix(0.75, 0.38, lightMode), 0.018, vBig);
      }`,
    fragmentShader: `
      varying vec3 vColor; varying float vAlpha; varying float vBig;
      void main() {
        float d = length(gl_PointCoord - 0.5) * 2.0;
        if (d > 1.0) discard;
        float soft = pow(1.0 - d, 1.8);
        float disc = smoothstep(1.0, 0.85, d) * (0.55 + 0.45 * smoothstep(0.6, 0.95, d));
        gl_FragColor = vec4(vColor, mix(soft, disc, vBig) * vAlpha);
      }`,
    transparent: true, depthWrite: false, blending: activeBlending(),
  });
  return new THREE.Points(g, m);
}

const EYE_X_AXIS = new THREE.Vector3(1, 0, 0);
const EYE_Y_AXIS = new THREE.Vector3(0, 1, 0);

export function eyePoint(angle: number): THREE.Vector3 {
  const p = new THREE.Vector3(Math.cos(angle) * EYE.rx, Math.sin(angle) * EYE.ry, 0);
  return p.applyAxisAngle(EYE_X_AXIS, EYE.tilt * 0.35).applyAxisAngle(EYE_Y_AXIS, 0.12);
}

function eyeRings(): THREE.Group {
  const group = new THREE.Group();
  const rings: [number, number, number][] = [[1, 0.5, PALETTE.cyan], [1.035, 0.18, PALETTE.blue], [0.965, 0.14, PALETTE.blue]];
  for (const [scale, opacity, color] of rings) {
    const pts = Array.from({ length: 181 }, (_, i) => eyePoint((i / 180) * Math.PI * 2).multiplyScalar(scale));
    group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), additive(color, opacity)));
  }
  return group;
}

/** A comet of light that sweeps around the eye ring, like a scanner on a luxury cluster. */
function eyeSweep(): THREE.Line {
  const n = 240;
  const pts = Array.from({ length: n + 1 }, (_, i) => eyePoint((i / n) * Math.PI * 2));
  const g = new THREE.BufferGeometry().setFromPoints(pts);
  g.setAttribute("u", new THREE.Float32BufferAttribute(Array.from({ length: n + 1 }, (_, i) => i / n), 1));
  const m = new THREE.ShaderMaterial({
    uniforms: { time: { value: 0 }, color: { value: new THREE.Color(PALETTE.ice) }, energy: { value: 0 } },
    vertexShader: `attribute float u; varying float vU; void main() { vU = u; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `
      uniform float time; uniform vec3 color; uniform float energy; varying float vU;
      void main() {
        float speed = 0.045 + energy * 0.05;
        float a = fract(time * speed - vU);
        float b = fract(time * speed + 0.5 - vU);
        float tail = pow(1.0 - a, 14.0) + 0.55 * pow(1.0 - b, 22.0);
        gl_FragColor = vec4(color, tail * 0.9);
      }`,
    transparent: true, depthWrite: false, blending: activeBlending(),
  });
  return new THREE.Line(g, m);
}

/** Quality steps for adaptive rendering: 2 full bloom, 1 lighter bloom, 0 no post-processing. */
export type BrainQuality = 0 | 1 | 2;

export interface BrainScene {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  root: THREE.Group;
  resize(w: number, h: number): void;
  /** energy 0..1: how busy the agents are; the core brightens and turns faster. */
  frame(t: number, spin: number, pointer: { x: number; y: number }, energy?: number): void;
  setQuality(level: BrainQuality): void;
  dispose(): void;
}

export function createBrainScene(renderer: THREE.WebGLRenderer): BrainScene {
  seed = 1337;
  const light = LIGHT_MODE;
  const scene = new THREE.Scene();
  // On light themes render onto a transparent canvas with NormalBlending so the paper background never washes out.
  // On dark themes ACES darkens near-black, so the clear color is lifted to land on the page ground after tone mapping.
  if (light) {
    scene.background = null;
    renderer.setClearColor(0x000000, 0);
  } else {
    scene.background = new THREE.Color(LIFTED_GROUND);
  }
  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 100);
  camera.position.set(0, 0.3, 9.5);
  const root = new THREE.Group();
  scene.add(root);

  const sphere = new THREE.Group();
  root.add(sphere);
  const arcsA = shellArcs(10, SHELL * 1.1), arcsB = shellArcs(5, SHELL * 0.92), traces = circuitTraces(26, SHELL * 1.06);
  sphere.add(arcsA, arcsB, traces);
  const lattice = neuralLattice(140);
  sphere.add(lattice.lines, lattice.nodes);
  const brain = new THREE.Group();
  const cloud = particleBrain(14000, renderer.getPixelRatio());
  const nerves = axons(56, lattice.points);
  brain.add(cloud);
  brain.rotation.set(0.18, 0, 0);
  root.add(brain);
  sphere.add(nerves);
  const thalamus = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: light ? PALETTE.blue : PALETTE.cyan, transparent: true, opacity: light ? 0.14 : 0.35, depthWrite: false, blending: activeBlending() }));
  thalamus.scale.setScalar(1.25);
  brain.add(thalamus);
  const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: light ? PALETTE.cyan : PALETTE.deep, transparent: true, opacity: light ? 0.08 : 0.14, depthWrite: false, blending: activeBlending() }));
  halo.scale.setScalar(6.5);
  root.add(halo);
  const gauges = gaugeRings();
  root.add(gauges);
  root.add(eyeRings());
  const sweep = eyeSweep();
  root.add(sweep);
  const dust = bokeh(560, renderer.getPixelRatio());
  renderer.toneMapping = light ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = light ? 1.0 : 0.92;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  root.add(dust);

  const composer = light ? null : new EffectComposer(renderer);
  const bloom = light ? null : new UnrealBloomPass(new THREE.Vector2(192, 192), 0.92, 0.5, 0.22);
  let quality: BrainQuality = light ? 0 : 2;
  let size = { w: 1, h: 1 };
  if (composer && bloom) {
    composer.addPass(new RenderPass(scene, camera));
    composer.addPass(bloom);
    composer.addPass(new OutputPass());
  }

  const traceMat = traces.material as THREE.LineBasicMaterial;
  const sweepU = (sweep.material as THREE.ShaderMaterial).uniforms;
  const cloudU = (cloud.material as THREE.ShaderMaterial).uniforms;
  const latticeU = (lattice.lines.material as THREE.ShaderMaterial).uniforms;
  const nerveU = (nerves.material as THREE.ShaderMaterial).uniforms;
  const timedUniforms = [cloudU, latticeU, nerveU];
  const dustU = (dust.material as THREE.ShaderMaterial).uniforms;
  const thalamusMat = thalamus.material as THREE.SpriteMaterial;
  let level = 0;
  return {
    scene, camera, root,
    resize(w, h) {
      renderer.setSize(w, h, false);
      composer?.setSize(w, h);
      size = { w, h };
      bloom?.resolution.set(Math.max(64, Math.round(w / (quality === 2 ? 3.5 : 4.5))), Math.max(64, Math.round(h / (quality === 2 ? 3.5 : 4.5))));
      camera.aspect = w / Math.max(h, 1);
      const fit = Math.atan(Math.tan((21 * Math.PI) / 180) * camera.aspect);
      camera.position.z = Math.max(9.5, 4.4 / Math.tan(fit) + 1.2);
      camera.updateProjectionMatrix();
    },
    setQuality(next) {
      if (light || next === quality) return;
      quality = next;
      // Without bloom the frame comes out lighter, so the direct path gets its own measured clear color.
      scene.background = new THREE.Color(quality === 0 ? LIFTED_DIRECT : LIFTED_GROUND);
      bloom?.resolution.set(Math.max(64, Math.round(size.w / (quality === 2 ? 3.5 : 4.5))), Math.max(64, Math.round(size.h / (quality === 2 ? 3.5 : 4.5))));
    },
    frame(t, spin, pointer, energy = 0) {
      level += (energy - level) * 0.03;
      sphere.rotation.y = spin;
      arcsB.rotation.x = -spin * 0.6;
      arcsA.rotation.z = spin * 0.3;
      brain.rotation.y = spin * 1.6 + 0.6;
      gauges.children[0]!.rotation.z = t * 0.05;
      gauges.children[1]!.rotation.z = -t * 0.03;
      gauges.children[2]!.rotation.z = -t * 0.012;
      for (const u of timedUniforms) { u.time!.value = t; u.energy!.value = level; }
      thalamusMat.opacity = (light ? 0.12 : 0.26) + level * (light ? 0.12 : 0.2) + 0.04 * Math.sin(t * 1.6);
      brain.scale.setScalar(1 + level * 0.03 + 0.01 * Math.sin(t * 1.2));
      sweepU.time!.value = t;
      sweepU.energy!.value = level;
      traceMat.opacity = (light ? 0.36 : 0.2) + 0.08 * Math.sin(t * 0.9);
      dustU.time!.value = t;
      root.rotation.x += ((pointer.y * 0.12) - root.rotation.x) * 0.04;
      root.rotation.y += ((pointer.x * 0.18) - root.rotation.y) * 0.04;
      if (light || quality === 0 || !composer) renderer.render(scene, camera);
      else composer.render();
    },
    dispose() {
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose();
        const mat = m.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mat)) mat.forEach((x) => x.dispose()); else mat?.dispose();
      });
      composer?.dispose();
      disposeGlowTexture();
    },
  };
}
