// Obsidian Horology 3D orb engine for Kerr's Agents tab:
// - Custom curved studio softbox PMREM (zero white-square RoomEnvironment reflections, adapts to light/dark themes)
// - Smoked optical obsidian glass shell + faceted inner jewel heart + Fresnel rim glow shader
// - Precision counter-rotating brushed titanium & champagne tourbillon gimbal rings with engraved micro-ticks
// - Optional machined ring pedestal for the full-page Agent Profile hero
import * as THREE from "three";
import type { AgentMood } from "./AgentOrb";

const AMBER = new THREE.Color("#ffb547");

let tickRingTexture: THREE.CanvasTexture | null = null;
let tickRingUsers = 0;

let causticTexture: THREE.CanvasTexture | null = null;
let causticUsers = 0;

/** Crisp radial graduated degree-tick texture for horology bezels & astrolabe rings (cached & ref-counted). */
export function retainTickTexture(): THREE.CanvasTexture {
  tickRingUsers++;
  if (tickRingTexture) return tickRingTexture;
  const size = 512;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const c = size / 2;
  ctx.clearRect(0, 0, size, size);

  // Subtle concentric hairline grooves
  ctx.strokeStyle = "rgba(255, 248, 236, 0.24)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(c, c, c * 0.91, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(c, c, c * 0.77, 0, Math.PI * 2);
  ctx.stroke();

  // 72 precision graduated watchmaker degree ticks (major every 6th tick)
  for (let i = 0; i < 72; i++) {
    const angle = (i / 72) * Math.PI * 2;
    const major = i % 6 === 0;
    const r0 = c * (major ? 0.78 : 0.82);
    const r1 = c * 0.905;
    ctx.strokeStyle = major ? "rgba(255, 250, 240, 0.72)" : "rgba(232, 236, 244, 0.34)";
    ctx.lineWidth = major ? 2.4 : 1.25;
    ctx.beginPath();
    ctx.moveTo(c + Math.cos(angle) * r0, c + Math.sin(angle) * r0);
    ctx.lineTo(c + Math.cos(angle) * r1, c + Math.sin(angle) * r1);
    ctx.stroke();
  }

  tickRingTexture = new THREE.CanvasTexture(canvas);
  tickRingTexture.anisotropy = 4;
  tickRingTexture.needsUpdate = true;
  return tickRingTexture;
}

export function releaseTickTexture(): void {
  tickRingUsers = Math.max(0, tickRingUsers - 1);
  if (tickRingUsers === 0 && tickRingTexture) {
    tickRingTexture.dispose();
    tickRingTexture = null;
  }
}

/** Soft studio pedestal/caustic shadow & ambient glow disc texture (cached & ref-counted). */
export function retainCausticTexture(): THREE.CanvasTexture {
  causticUsers++;
  if (causticTexture) return causticTexture;
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const c = size / 2;
  const grad = ctx.createRadialGradient(c, c, 0, c, c, c);
  grad.addColorStop(0, "rgba(255, 255, 255, 0.72)");
  grad.addColorStop(0.28, "rgba(255, 255, 255, 0.34)");
  grad.addColorStop(0.62, "rgba(255, 255, 255, 0.08)");
  grad.addColorStop(1, "rgba(255, 255, 255, 0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  causticTexture = new THREE.CanvasTexture(canvas);
  causticTexture.needsUpdate = true;
  return causticTexture;
}

export function releaseCausticTexture(): void {
  causticUsers = Math.max(0, causticUsers - 1);
  if (causticUsers === 0 && causticTexture) {
    causticTexture.dispose();
    causticTexture = null;
  }
}

// Backwards-compatible aliases kept in case external callers/tests reference them.
export function retainHalo(): void { retainCausticTexture(); }
export function releaseHalo(): void { releaseCausticTexture(); }

/**
 * Procedural Curved Studio Softbox Environment (PMREM):
 * Produces sweeping watch-photography specular ribbons across obsidian glass & brushed titanium,
 * eliminating the harsh white square blotches created by Three.js's default RoomEnvironment.
 */
export function environmentFor(renderer: THREE.WebGLRenderer, lightMode = false): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const studio = new THREE.Scene();
  studio.background = new THREE.Color(lightMode ? 0xe9e4da : 0x050609);

  const disposables: { dispose(): void }[] = [];
  const track = <T extends { dispose(): void }>(x: T) => { disposables.push(x); return x; };

  // Soft overhead curved champagne-ivory key ribbon (wraps around front-upper hemisphere so bezels gleam brightly)
  const keyRibbon = new THREE.Mesh(
    track(new THREE.CylinderGeometry(7.8, 7.8, 2.8, 56, 1, true, -Math.PI * 0.62, Math.PI * 1.24)),
    track(new THREE.MeshBasicMaterial({ color: lightMode ? 0xffffff : 0xfff5e8, side: THREE.BackSide })),
  );
  keyRibbon.position.set(0, 3.2, 0);
  keyRibbon.rotation.z = 0.22;
  studio.add(keyRibbon);

  // Broad front-facing studio fill strip so brushed titanium faces toward the camera shine cleanly
  const frontFill = new THREE.Mesh(
    track(new THREE.CylinderGeometry(8.2, 8.2, 2.0, 48, 1, true, -Math.PI * 0.45, Math.PI * 0.9)),
    track(new THREE.MeshBasicMaterial({ color: lightMode ? 0xf5f0e8 : 0x9aa8bf, side: THREE.BackSide })),
  );
  frontFill.position.set(0, 0.4, 0);
  studio.add(frontFill);

  // Cool platinum-silver opposing rim arc
  const rimRibbon = new THREE.Mesh(
    track(new THREE.CylinderGeometry(8.5, 8.5, 1.8, 48, 1, true, Math.PI * 0.68, Math.PI * 0.64)),
    track(new THREE.MeshBasicMaterial({ color: lightMode ? 0xd8e2f0 : 0xa9c0e6, side: THREE.BackSide })),
  );
  rimRibbon.position.set(0, 1.0, 0);
  studio.add(rimRibbon);

  // Delicate lower horizon bounce band so the underside of brushed titanium bezels catches subtle light
  const floorBounce = new THREE.Mesh(
    track(new THREE.CylinderGeometry(9, 9, 1.1, 48, 1, true, 0, Math.PI * 2)),
    track(new THREE.MeshBasicMaterial({ color: lightMode ? 0xcfc7b9 : 0x262c38, side: THREE.BackSide })),
  );
  floorBounce.position.set(0, -3.4, 0);
  studio.add(floorBounce);

  // Soft zenith dome highlight
  const zenith = new THREE.Mesh(
    track(new THREE.CircleGeometry(4.2, 40)),
    track(new THREE.MeshBasicMaterial({ color: lightMode ? 0xf8f4ec : 0x9aa4b8, side: THREE.DoubleSide })),
  );
  zenith.rotation.x = Math.PI / 2;
  zenith.position.y = 7.4;
  studio.add(zenith);

  const texture = pmrem.fromScene(studio, 0.045).texture;
  for (const d of disposables) d.dispose();
  pmrem.dispose();
  return texture;
}

/** Calibrated neutral luxury studio lighting (no hardcoded crimson bleed). */
export function lights(scene: THREE.Scene, lightMode = false): void {
  scene.add(new THREE.HemisphereLight(lightMode ? 0xfffaf2 : 0xeef4ff, lightMode ? 0xbeb4a4 : 0x10131c, lightMode ? 1.05 : 0.55));
  const key = new THREE.DirectionalLight(0xfff7ec, lightMode ? 1.55 : 1.35);
  key.position.set(3.4, 5.2, 4.6);
  scene.add(key);
  const rim = new THREE.DirectionalLight(lightMode ? 0x8ea4c4 : 0xb8cef2, lightMode ? 0.65 : 0.85);
  rim.position.set(-4.2, 1.8, -3.2);
  scene.add(rim);
  const under = new THREE.DirectionalLight(0xdfd3be, lightMode ? 0.35 : 0.28);
  under.position.set(0.4, -3.8, 2.2);
  scene.add(under);
}

const FRESNEL_VERT = /* glsl */ `
  varying vec3 vNormalW;
  varying vec3 vViewDir;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vNormalW = normalize(mat3(modelMatrix) * normal);
    vViewDir = normalize(cameraPosition - wp.xyz);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const FRESNEL_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uStrength;
  uniform float uLightMode;
  varying vec3 vNormalW;
  varying vec3 vViewDir;
  void main() {
    float ndotv = clamp(dot(normalize(vNormalW), normalize(vViewDir)), 0.0, 1.0);
    float rim = pow(1.0 - ndotv, 2.8);
    float core = pow(ndotv, 2.4) * 0.16;
    vec3 jewel = mix(uColor, vec3(0.94, 0.96, 1.0), 0.32 * rim);
    float alpha = clamp((rim * 0.72 + core) * uStrength, 0.0, 0.92);
    vec3 col = mix(jewel, uColor * 0.65, uLightMode * 0.45);
    gl_FragColor = vec4(col, alpha);
  }
`;

export type OrbVariant = "card" | "hero" | "node";

export interface OrbOptions {
  variant?: OrbVariant;
  lightMode?: boolean;
}

export interface Orb {
  group: THREE.Group;
  setColor(css: string): void;
  /** Advance the horology sculpture's motion. `phase` keeps orbs out of lockstep; `pointer` adds subtle hover parallax. */
  tick(t: number, mood: AgentMood, phase?: number, pointer?: { x: number; y: number }): void;
  dispose(): void;
}

/** Builds a precision Obsidian Horology 3D sculpture: faceted inner jewel, smoked obsidian glass, Fresnel rim, and counter-rotating titanium gimbal rings. */
export function makeOrb(radius = 0.5, options: OrbOptions = {}): Orb {
  const variant = options.variant ?? "card";
  const lightMode = options.lightMode === true;
  const accent = new THREE.Color("#5c7cfa");
  const deepTint = new THREE.Color("#0c1120");
  const group = new THREE.Group();
  const rig = new THREE.Group();
  group.add(rig);

  const disposables: { dispose(): void }[] = [];
  const keep = <T extends { dispose(): void }>(x: T) => { disposables.push(x); return x; };

  // 1. Sculpted faceted inner obsidian-jewel heart (creates real crystalline depth inside the smoked glass)
  const heartMat = keep(new THREE.MeshStandardMaterial({
    color: deepTint,
    emissive: accent,
    emissiveIntensity: lightMode ? 0.38 : 0.6,
    roughness: 0.16,
    metalness: 0.68,
    flatShading: true,
    envMapIntensity: 1.8,
  }));
  const heart = new THREE.Mesh(keep(new THREE.IcosahedronGeometry(radius * 0.71, 1)), heartMat);
  rig.add(heart);

  // 2. Outer smoked-obsidian optical crystal sphere (mirror-smooth curved softbox reflections)
  const glassMat = keep(new THREE.MeshPhysicalMaterial({
    color: lightMode ? 0x191d28 : 0x0a0d16,
    roughness: 0.045,
    metalness: 0.16,
    clearcoat: 1.0,
    clearcoatRoughness: 0.035,
    reflectivity: 1.0,
    envMapIntensity: lightMode ? 1.7 : 2.2,
    transparent: true,
    opacity: lightMode ? 0.64 : 0.56,
  }));
  const glass = new THREE.Mesh(keep(new THREE.SphereGeometry(radius * 0.96, 44, 44)), glassMat);
  rig.add(glass);

  // 3. Crisp Fresnel optical edge sheen (replaces blurry cotton-ball Sprite halo)
  const fresnelUniforms = {
    uColor: { value: accent.clone() },
    uStrength: { value: 0.75 },
    uLightMode: { value: lightMode ? 1.0 : 0.0 },
  };
  const fresnelMat = keep(new THREE.ShaderMaterial({
    vertexShader: FRESNEL_VERT,
    fragmentShader: FRESNEL_FRAG,
    uniforms: fresnelUniforms,
    transparent: true,
    depthWrite: false,
    blending: lightMode ? THREE.NormalBlending : THREE.AdditiveBlending,
  }));
  const fresnel = new THREE.Mesh(keep(new THREE.SphereGeometry(radius * 0.985, 36, 36)), fresnelMat);
  rig.add(fresnel);

  // 4. Outer precision brushed-titanium equatorial bezel + graduated degree-tick face
  const titaniumMat = keep(new THREE.MeshStandardMaterial({
    color: lightMode ? 0x5c606b : 0xc5ccd8,
    metalness: 0.86,
    roughness: 0.22,
    envMapIntensity: 1.95,
  }));
  const champagneMat = keep(new THREE.MeshStandardMaterial({
    color: lightMode ? 0x7b6a52 : 0xd9cfc0,
    metalness: 0.85,
    roughness: 0.24,
    envMapIntensity: 1.9,
  }));

  const outerGimbal = new THREE.Group();
  const outerBand = new THREE.Mesh(keep(new THREE.TorusGeometry(radius * 1.44, radius * 0.076, 16, 88)), titaniumMat);
  outerBand.scale.set(1, 1, 0.48);
  outerGimbal.add(outerBand);

  const ticksTex = retainTickTexture();
  const tickDialMat = keep(new THREE.MeshBasicMaterial({
    map: ticksTex,
    color: lightMode ? 0x2b2926 : 0xf6f1e8,
    transparent: true,
    opacity: lightMode ? 0.58 : 0.58,
    side: THREE.DoubleSide,
    depthWrite: false,
  }));
  const tickDial = new THREE.Mesh(keep(new THREE.RingGeometry(radius * 1.31, radius * 1.58, 64)), tickDialMat);
  outerGimbal.add(tickDial);

  // Hairline status filament inlaid along the inner perimeter of the outer bezel
  const accentRingMat = keep(new THREE.MeshBasicMaterial({
    color: accent,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
  }));
  const accentRing = new THREE.Mesh(keep(new THREE.TorusGeometry(radius * 1.34, radius * 0.016, 10, 88)), accentRingMat);
  outerGimbal.add(accentRing);

  outerGimbal.rotation.set(Math.PI / 2.45, 0.18, 0);
  rig.add(outerGimbal);

  // 5. Inner counter-rotating champagne-titanium tourbillon gimbal with 4 precision pivot pins
  const innerGimbal = new THREE.Group();
  const innerBand = new THREE.Mesh(keep(new THREE.TorusGeometry(radius * 1.21, radius * 0.054, 14, 72)), champagneMat);
  innerBand.scale.set(1, 1, 0.46);
  innerGimbal.add(innerBand);

  const pinGeo = keep(new THREE.CylinderGeometry(radius * 0.022, radius * 0.022, radius * 0.14, 8));
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2;
    const pin = new THREE.Mesh(pinGeo, titaniumMat);
    pin.position.set(Math.cos(a) * radius * 1.22, Math.sin(a) * radius * 1.22, 0);
    pin.rotation.z = a + Math.PI / 2;
    innerGimbal.add(pin);
  }
  innerGimbal.rotation.set(Math.PI / 3.1, -0.55, 0.35);
  rig.add(innerGimbal);

  // 6. Optional machined dark-titanium ring pedestal + subtle floor caustic (for Agent Profile hero)
  let pedestalGlowMat: THREE.MeshBasicMaterial | null = null;
  const usesPedestal = variant === "hero";
  if (usesPedestal) {
    const pedGroup = new THREE.Group();
    pedGroup.position.y = -radius * 1.62;
    const pedMat = keep(new THREE.MeshStandardMaterial({
      color: lightMode ? 0x45423d : 0x242730,
      metalness: 0.88,
      roughness: 0.28,
      envMapIntensity: 1.4,
    }));
    const pedRing = new THREE.Mesh(keep(new THREE.TorusGeometry(radius * 1.02, radius * 0.09, 16, 72)), pedMat);
    pedRing.rotation.x = Math.PI / 2;
    pedRing.scale.set(1, 1, 0.45);
    pedGroup.add(pedRing);

    const pedBevel = new THREE.Mesh(keep(new THREE.TorusGeometry(radius * 1.02, radius * 0.018, 10, 72)), champagneMat);
    pedBevel.rotation.x = Math.PI / 2;
    pedBevel.position.y = radius * 0.045;
    pedGroup.add(pedBevel);

    pedestalGlowMat = keep(new THREE.MeshBasicMaterial({
      map: retainCausticTexture(),
      color: accent,
      transparent: true,
      opacity: lightMode ? 0.18 : 0.28,
      depthWrite: false,
      blending: lightMode ? THREE.NormalBlending : THREE.AdditiveBlending,
    }));
    const glowDisc = new THREE.Mesh(keep(new THREE.CircleGeometry(radius * 1.45, 48)), pedestalGlowMat);
    glowDisc.rotation.x = -Math.PI / 2;
    glowDisc.position.y = -radius * 0.05;
    pedGroup.add(glowDisc);
    group.add(pedGroup);
    rig.position.y = radius * 0.18;
  }

  let current = "";
  return {
    group,
    setColor(css) {
      if (css === current) return;
      current = css;
      accent.set(css);
      deepTint.copy(accent).multiplyScalar(lightMode ? 0.38 : 0.22);
      heartMat.color.copy(deepTint);
      heartMat.emissive.copy(accent);
      fresnelUniforms.uColor.value.copy(accent);
      accentRingMat.color.copy(accent);
      if (pedestalGlowMat) pedestalGlowMat.color.copy(accent);
    },
    tick(t, mood, phase = 0, pointer) {
      const busy = mood !== "idle" && mood !== "needs-you";
      const rate = busy ? 0.72 : 0.18;
      const pulse = 0.5 + 0.5 * Math.sin(t * (busy ? 2.6 : 0.9) + phase);

      // Gentle horological levitation on hero pedestal
      if (usesPedestal) {
        rig.position.y = radius * 0.18 + Math.sin(t * 0.95 + phase) * radius * 0.055;
      }

      // Smooth pointer specular tilt when hovered
      if (pointer) {
        rig.rotation.y = pointer.x * 0.34;
        rig.rotation.x = -pointer.y * 0.24;
      } else {
        rig.rotation.y = 0;
        rig.rotation.x = 0;
      }

      // Counter-rotating mechanical watch motion
      heart.rotation.y = t * (busy ? 0.55 : 0.16) + phase;
      heart.rotation.x = Math.sin(t * 0.32 + phase) * 0.28;
      outerGimbal.rotation.z = t * rate * 0.55 + phase;
      outerGimbal.rotation.x = Math.PI / 2.45 + Math.sin(t * 0.35 + phase) * 0.14;
      innerGimbal.rotation.z = -t * rate * 0.88 - phase * 0.7;
      innerGimbal.rotation.y = -0.55 + Math.cos(t * 0.42 + phase) * 0.22;

      heartMat.emissiveIntensity = busy
        ? (lightMode ? 0.5 : 0.72) + pulse * 0.22
        : (lightMode ? 0.3 : 0.44) + pulse * 0.08;
      fresnelUniforms.uStrength.value = busy ? 0.85 + pulse * 0.2 : 0.62 + pulse * 0.1;

      if (mood === "needs-you") {
        accentRingMat.color.copy(AMBER);
        accentRingMat.opacity = 0.5 + pulse * 0.48;
        fresnelUniforms.uColor.value.copy(AMBER);
        outerGimbal.scale.setScalar(1 + pulse * 0.045);
      } else {
        accentRingMat.color.copy(accent);
        accentRingMat.opacity = busy ? 0.88 : 0.52;
        fresnelUniforms.uColor.value.copy(accent);
        outerGimbal.scale.setScalar(1);
      }
    },
    dispose() {
      for (const d of disposables) d.dispose();
      releaseTickTexture();
      if (usesPedestal) releaseCausticTexture();
    },
  };
}
