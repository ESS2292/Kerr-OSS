// The Agents tab's luxury Obsidian Horology 3D Org stage:
// - Constellation: Obsidian & brushed champagne-titanium Celestial Astrolabe with engraved degree tracks,
//   recessed Chief of Staff turret, glass-bezel node pedestals, and silk-fiber light arcs.
// - Tower: Architectural Smoked-Glass Executive Pavilion with beveled titanium tiers, crystal-topped obsidian
//   monoliths casting floor caustics, frosted optical central column, and non-overlapping leader-line labels.
// Supports smooth drag-to-orbit, scroll-to-zoom, double-click reset, hover spotlighting, and all 6 Kerr themes.
import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import type { AgentMood } from "./AgentOrb";
import { framePacer } from "./frame-pace";
import {
  environmentFor,
  lights,
  makeOrb,
  releaseCausticTexture,
  releaseTickTexture,
  retainCausticTexture,
  retainTickTexture,
  type Orb,
} from "./agent-orb-3d";
import { LOOK_EVENT, theme } from "./look";
import { relaxOrgLabels, type OrgLabelInput } from "./org-labels";

export type OrgMode = "constellation" | "tower";
export interface OrgAgentNode { id: string; name: string; color: string; mood: AgentMood; caption: string }
export interface OrgGroupNode { name: string; members: OrgAgentNode[] }
export interface OrgHop { from: string; to: string }

const AMBER = "#ffb547";
const RING_GAP = 1.65;
const FIRST_RING = 2.45;
const FLATTEN = 0.72;
const TOWER_COLUMNS = 5;
const FLOOR_GAP = 2.9;

interface PlacedNode {
  id: string;
  orb: Orb;
  at: THREE.Vector3;
  mood: AgentMood;
  phase: number;
}

interface LabelEntry {
  id: string;
  agentId: string | null;
  button: HTMLButtonElement;
  at: THREE.Vector3;
  offsetX: number;
  offsetY: number;
  pinned: boolean;
}

export default function OrgScene({ mode, chief, groups, hops, active, onPick, onGroup }: {
  mode: OrgMode; chief: OrgAgentNode | null; groups: OrgGroupNode[]; hops: OrgHop[]; active: boolean;
  onPick: (id: string) => void; onGroup?: (name: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const labels = useRef<HTMLDivElement>(null);
  const leaders = useRef<SVGSVGElement>(null);
  const data = useRef({ chief, groups, hops });
  data.current = { chief, groups, hops };
  const pick = useRef(onPick);
  pick.current = onPick;
  const group = useRef(onGroup);
  group.current = onGroup;
  const [attempt, setAttempt] = useState(0);
  const [look, setLook] = useState(theme);

  useEffect(() => {
    const onLook = () => setLook(theme());
    window.addEventListener(LOOK_EVENT, onLook);
    return () => window.removeEventListener(LOOK_EVENT, onLook);
  }, []);

  const signature = JSON.stringify([
    mode,
    look,
    chief && [chief.id, chief.mood, chief.color],
    groups.map((g) => [g.name, g.members.map((m) => [m.id, m.mood, m.color, m.caption])]),
    hops,
  ]);

  useEffect(() => {
    const el = host.current;
    const overlay = labels.current;
    const svg = leaders.current;
    if (!el || !overlay || !svg || !active || attempt > 3) return;
    const lightMode = look === "alabaster";

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "default" });
    } catch {
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));
    renderer.setClearColor(0x000000, 0);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = lightMode ? 1.06 : 1.16;
    if (renderer.getContext().isContextLost()) { renderer.dispose(); return; }
    renderer.domElement.className = "org-canvas";
    el.prepend(renderer.domElement);

    let retry = 0;
    let frame = 0;
    const onLost = (event: Event) => {
      event.preventDefault();
      renderer.domElement.style.display = "none";
      overlay.style.display = "none";
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      retry = window.setTimeout(() => setAttempt((n) => n + 1), 800);
    };
    renderer.domElement.addEventListener("webglcontextlost", onLost);

    const scene = new THREE.Scene();
    scene.environment = environmentFor(renderer, lightMode);
    lights(scene, lightMode);
    const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 200);
    const world = new THREE.Group();
    scene.add(world);

    const disposables: { dispose(): void }[] = [];
    const keep = <T extends { dispose(): void }>(thing: T) => { disposables.push(thing); return thing; };
    const placed: PlacedNode[] = [];
    const labelEntries: LabelEntry[] = [];
    const leaderLines: { line: SVGLineElement; dot: SVGCircleElement; entry: LabelEntry }[] = [];
    let hoveredAgentId: string | null = null;

    // Shared luxury architectural materials
    const titaniumMat = keep(new THREE.MeshStandardMaterial({
      color: lightMode ? 0x66615a : 0xaeb5c2,
      metalness: 0.9,
      roughness: 0.26,
      envMapIntensity: 1.5,
    }));
    const champagneMat = keep(new THREE.MeshStandardMaterial({
      color: lightMode ? 0x857154 : 0xcbc0ae,
      metalness: 0.88,
      roughness: 0.28,
      envMapIntensity: 1.45,
    }));
    const obsidianMat = keep(new THREE.MeshStandardMaterial({
      color: lightMode ? 0xd9d3c8 : 0x101218,
      metalness: lightMode ? 0.18 : 0.62,
      roughness: lightMode ? 0.42 : 0.34,
      envMapIntensity: 1.15,
    }));
    const smokedGlassMat = keep(new THREE.MeshPhysicalMaterial({
      color: lightMode ? 0xe7e1d5 : 0x0d1017,
      roughness: lightMode ? 0.18 : 0.12,
      metalness: lightMode ? 0.1 : 0.25,
      clearcoat: 1.0,
      clearcoatRoughness: 0.08,
      transparent: true,
      opacity: lightMode ? 0.72 : 0.66,
      envMapIntensity: 1.55,
    }));

    const tickTex = retainTickTexture();
    const causticTex = retainCausticTexture();
    const causticGeo = keep(new THREE.CircleGeometry(0.68, 32));

    const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

    const applyHoverState = () => {
      for (const entry of labelEntries) {
        if (!entry.agentId) continue;
        const activeHover = !hoveredAgentId || entry.agentId === hoveredAgentId;
        entry.button.classList.toggle("dimmed", !activeHover);
        entry.button.classList.toggle("focused", hoveredAgentId === entry.agentId);
      }
    };

    const addLabel = (
      id: string,
      html: string,
      at: THREE.Vector3,
      offsetX: number,
      offsetY: number,
      onClick: () => void,
      options: { cls?: string; pinned?: boolean; agentId?: string | null } = {},
    ) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `org-label ${options.cls ?? ""}`.trim();
      button.innerHTML = html;
      button.addEventListener("click", onClick);
      if (options.agentId) {
        button.addEventListener("pointerenter", () => { hoveredAgentId = options.agentId!; applyHoverState(); });
        button.addEventListener("pointerleave", () => { hoveredAgentId = null; applyHoverState(); });
      }
      overlay.appendChild(button);
      const entry: LabelEntry = {
        id,
        agentId: options.agentId ?? null,
        button,
        at,
        offsetX,
        offsetY,
        pinned: options.pinned === true,
      };
      labelEntries.push(entry);

      if (!entry.pinned) {
        const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
        line.setAttribute("class", "org-leader-line");
        const dot = document.createElementNS("http://www.w3.org/2000/svg", "circle");
        dot.setAttribute("r", "2.5");
        dot.setAttribute("class", "org-leader-dot");
        svg.appendChild(line);
        svg.appendChild(dot);
        leaderLines.push({ line, dot, entry });
      }
    };

    const agentLabel = (node: OrgAgentNode, at: THREE.Vector3, offsetX: number, offsetY: number) =>
      addLabel(
        `agent-${node.id}`,
        `<b>${escape(node.name)}</b><small class="m-${node.mood === "idle" ? "idle" : node.mood === "needs-you" ? "warn" : "live"}">${escape(node.caption)}</small>`,
        at,
        offsetX,
        offsetY,
        () => pick.current(node.id),
        { agentId: node.id },
      );

    const addOrb = (node: OrgAgentNode, at: THREE.Vector3, radius: number) => {
      const orb = makeOrb(radius, { variant: "node", lightMode });
      orb.setColor(node.color);
      orb.group.position.copy(at);
      world.add(orb.group);
      disposables.push(orb);
      placed.push({ id: node.id, orb, at, mood: node.mood, phase: placed.length * 1.35 });
      return orb;
    };

    const pulses: { mesh: THREE.Mesh; path: THREE.QuadraticBezierCurve3; phase: number }[] = [];
    const pulseGeo = keep(new THREE.SphereGeometry(0.055, 14, 14));

    const addSilkArc = (a: THREE.Vector3, b: THREE.Vector3, lift: number, color: string, opacity: number, withPulse = true) => {
      const mid = a.clone().add(b).multiplyScalar(0.5);
      mid.y += lift;
      const bezier = new THREE.QuadraticBezierCurve3(a, mid, b);
      const tubeGeo = keep(new THREE.TubeGeometry(bezier, 44, withPulse ? 0.016 : 0.01, 8, false));
      const tubeMat = keep(new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity,
        depthWrite: false,
        blending: lightMode ? THREE.NormalBlending : THREE.AdditiveBlending,
      }));
      world.add(new THREE.Mesh(tubeGeo, tubeMat));
      if (withPulse) {
        const bead = new THREE.Mesh(pulseGeo, keep(new THREE.MeshBasicMaterial({ color: lightMode ? color : "#f5f7ff" })));
        world.add(bead);
        pulses.push({ mesh: bead, path: bezier, phase: pulses.length * 0.37 });
      }
    };

    const { chief: top, groups: list, hops: hopList } = data.current;
    let baseRadius = 9.5;
    let baseTheta = 0;
    let basePhi = 0.88;
    const targetLook = new THREE.Vector3(0, 0, 0);

    if (mode === "constellation") {
      // --- CONSTELLATION: Obsidian & Brushed Titanium Celestial Astrolabe ---
      const center = new THREE.Vector3(0, 0.38, 0);
      let outerRadius = FIRST_RING;

      list.forEach((g, gi) => {
        const radius = Math.max(outerRadius + (gi === 0 ? 0 : RING_GAP), FIRST_RING, g.members.length * 0.56);
        outerRadius = radius;

        // Beveled metallic orbital rail (true 3D machined band, zero jagged 1px lines)
        const rail = new THREE.Mesh(keep(new THREE.TorusGeometry(radius, 0.022, 12, 128)), gi === 0 ? champagneMat : titaniumMat);
        rail.rotation.x = Math.PI / 2;
        rail.scale.set(1, FLATTEN, 0.55);
        rail.position.y = 0.02;
        world.add(rail);

        // Engraved radial degree-tick band alongside each orbital rail
        const tickBand = new THREE.Mesh(
          keep(new THREE.RingGeometry(radius - 0.16, radius + 0.16, 96)),
          keep(new THREE.MeshBasicMaterial({
            map: tickTex,
            color: lightMode ? 0x3b352e : 0xe4dccd,
            transparent: true,
            opacity: lightMode ? 0.32 : 0.22,
            side: THREE.DoubleSide,
            depthWrite: false,
          })),
        );
        tickBand.rotation.x = -Math.PI / 2;
        tickBand.scale.set(1, FLATTEN, 1);
        tickBand.position.y = 0.015;
        world.add(tickBand);

        if (list.length > 1) {
          const labelAngle = -Math.PI * 0.5 + (gi === 1 ? Math.PI * 0.78 : gi === 2 ? Math.PI : 0);
          const ringLabelAt = new THREE.Vector3(Math.cos(labelAngle) * (radius + 0.18), 0.06, Math.sin(labelAngle) * (radius + 0.18) * FLATTEN);
          addLabel(`ring-${gi}`, `<span>${escape(g.name)}</span>`, ringLabelAt, 0, -4, () => group.current?.(g.name), { cls: "ring", pinned: true });
        }

        // Socket pedestals + Obsidian Horology agent nodes along each track
        const socketGeo = keep(new THREE.TorusGeometry(0.24, 0.032, 12, 40));
        g.members.forEach((node, j) => {
          const angle = (j / Math.max(g.members.length, 1)) * Math.PI * 2 + gi * 0.85 + 0.35;
          const x = Math.cos(angle) * radius;
          const z = Math.sin(angle) * radius * FLATTEN;

          const socket = new THREE.Mesh(socketGeo, titaniumMat);
          socket.rotation.x = Math.PI / 2;
          socket.position.set(x, 0.035, z);
          world.add(socket);

          const pool = new THREE.Mesh(
            causticGeo,
            keep(new THREE.MeshBasicMaterial({
              map: causticTex,
              color: node.color,
              transparent: true,
              opacity: lightMode ? 0.18 : 0.3,
              depthWrite: false,
              blending: lightMode ? THREE.NormalBlending : THREE.AdditiveBlending,
            })),
          );
          pool.rotation.x = -Math.PI / 2;
          pool.scale.setScalar(0.75);
          pool.position.set(x, 0.018, z);
          world.add(pool);

          const at = new THREE.Vector3(x, 0.34, z);
          addOrb(node, at, node.mood === "idle" ? 0.18 : 0.23);
          agentLabel(node, at, 0, 28);

          // Subtle luminous silk filament to center (moving pearl pulse ONLY when active or waiting!)
          if (top) {
            const isLive = node.mood !== "idle";
            addSilkArc(
              center,
              at,
              isLive ? 0.95 : 0.48,
              node.mood === "needs-you" ? AMBER : isLive ? node.color : (lightMode ? "#6d665c" : "#8996b2"),
              isLive ? 0.72 : (lightMode ? 0.16 : 0.16),
              isLive,
            );
          }
        });
      });

      // Stepped matte-obsidian observatory deck underneath all tracks
      const deckRadius = outerRadius + 0.9;
      const deck = new THREE.Mesh(keep(new THREE.CylinderGeometry(deckRadius, deckRadius + 0.25, 0.16, 96)), obsidianMat);
      deck.scale.set(1, 1, FLATTEN);
      deck.position.y = -0.09;
      world.add(deck);

      const outerBezel = new THREE.Mesh(keep(new THREE.TorusGeometry(deckRadius, 0.055, 14, 128)), champagneMat);
      outerBezel.rotation.x = Math.PI / 2;
      outerBezel.scale.set(1, FLATTEN, 0.55);
      outerBezel.position.y = 0.0;
      world.add(outerBezel);

      // Recessed brushed-champagne central turret cradling Chief of Staff
      if (top) {
        const turretOuter = new THREE.Mesh(keep(new THREE.TorusGeometry(0.92, 0.075, 16, 64)), champagneMat);
        turretOuter.rotation.x = Math.PI / 2;
        turretOuter.scale.set(1, 1, 0.55);
        turretOuter.position.y = 0.04;
        world.add(turretOuter);

        const turretFloor = new THREE.Mesh(keep(new THREE.CylinderGeometry(0.88, 0.94, 0.08, 64)), smokedGlassMat);
        turretFloor.position.y = 0.02;
        world.add(turretFloor);

        const chiefPool = new THREE.Mesh(
          causticGeo,
          keep(new THREE.MeshBasicMaterial({
            map: causticTex,
            color: top.color,
            transparent: true,
            opacity: lightMode ? 0.22 : 0.36,
            depthWrite: false,
            blending: lightMode ? THREE.NormalBlending : THREE.AdditiveBlending,
          })),
        );
        chiefPool.rotation.x = -Math.PI / 2;
        chiefPool.scale.setScalar(1.4);
        chiefPool.position.y = 0.065;
        world.add(chiefPool);

        addOrb(top, center, 0.44);
        agentLabel(top, center, 0, 52);
      }

      baseRadius = outerRadius * 2.34;
      baseTheta = 0.04;
      basePhi = 0.84;
      targetLook.set(0, -0.04, 0.12);
    } else {
      // --- TOWER: Architectural Smoked-Glass Executive Pavilion ---
      const floors = [...list].reverse();
      const maxCols = Math.max(1, ...list.map((g) => Math.min(TOWER_COLUMNS, g.members.length)));
      const width = Math.max(4.6, 1.5 + maxCols * 1.45);
      const rowsOf = (g: { members: unknown[] }) => Math.max(1, Math.ceil(g.members.length / TOWER_COLUMNS));
      const depth = Math.max(3.6, ...list.map((g) => 1.4 + rowsOf(g) * 1.75));

      const plinthGeo = keep(new THREE.BoxGeometry(0.56, 0.1, 0.56));
      const collarGeo = keep(new THREE.BoxGeometry(0.42, 0.04, 0.42));

      floors.forEach((g, fi) => {
        const y = fi * FLOOR_GAP;
        const tierNumber = String(floors.length - fi).padStart(2, "0");

        // Beveled smoked-obsidian glass slab (ZERO GridHelper graph paper!)
        const slab = new THREE.Mesh(keep(new THREE.BoxGeometry(width, 0.14, depth)), smokedGlassMat);
        slab.position.y = y;
        world.add(slab);

        // Brushed titanium architectural edge trim bars (top/bottom hairline bezel)
        const trimT = 0.036;
        const barFront = new THREE.Mesh(keep(new THREE.BoxGeometry(width + trimT, trimT, trimT)), fi === floors.length - 1 ? champagneMat : titaniumMat);
        const barBack = barFront.clone();
        barFront.position.set(0, y + 0.072, depth / 2);
        barBack.position.set(0, y + 0.072, -depth / 2);
        const barLeft = new THREE.Mesh(keep(new THREE.BoxGeometry(trimT, trimT, depth + trimT)), fi === floors.length - 1 ? champagneMat : titaniumMat);
        const barRight = barLeft.clone();
        barLeft.position.set(-width / 2, y + 0.072, 0);
        barRight.position.set(width / 2, y + 0.072, 0);
        world.add(barFront, barBack, barLeft, barRight);

        // Subtle inner inset architectural perimeter line
        const insetPts = [
          new THREE.Vector3(-width / 2 + 0.22, y + 0.076, -depth / 2 + 0.22),
          new THREE.Vector3(width / 2 - 0.22, y + 0.076, -depth / 2 + 0.22),
          new THREE.Vector3(width / 2 - 0.22, y + 0.076, depth / 2 - 0.22),
          new THREE.Vector3(-width / 2 + 0.22, y + 0.076, depth / 2 - 0.22),
        ];
        const insetLine = new THREE.LineLoop(
          keep(new THREE.BufferGeometry().setFromPoints(insetPts)),
          keep(new THREE.LineBasicMaterial({ color: lightMode ? 0x6f675d : 0x5c6475, transparent: true, opacity: 0.35 })),
        );
        world.add(insetLine);

        // Brushed titanium pass-through collar around the central frosted glass column
        if (top) {
          const passCollar = new THREE.Mesh(keep(new THREE.TorusGeometry(0.24, 0.032, 12, 48)), champagneMat);
          passCollar.rotation.x = Math.PI / 2;
          passCollar.position.set(0, y + 0.08, 0);
          world.add(passCollar);
        }

        // Architectural left-margin tier number & name (pinned cleanly to left of slab)
        addLabel(
          `floor-${fi}`,
          `<span class="floor-num">${tierNumber}</span><span>${escape(g.name)}</span><em>${g.members.length}</em>`,
          new THREE.Vector3(-width / 2 - 0.55, y + 0.08, depth / 2 - 0.2),
          -24,
          0,
          () => group.current?.(g.name),
          { cls: "floor", pinned: true },
        );

        const rows = rowsOf(g);
        g.members.forEach((node, i) => {
          const row = Math.floor(i / TOWER_COLUMNS);
          const inRow = Math.min(TOWER_COLUMNS, g.members.length - row * TOWER_COLUMNS);
          const col = i % TOWER_COLUMNS;
          const x = -width / 2 + 0.95 + (inRow > 1 ? (col / (inRow - 1)) * (width - 1.9) : (width - 1.9) / 2);
          // Avoid colliding with the central optical light column at (0, z=0) when an odd agent lands near center
          const zBase = rows > 1 ? -depth / 2 + 0.85 + (row / (rows - 1)) * (depth - 1.7) : 0.42;
          const z = Math.abs(x) < 0.45 && Math.abs(zBase) < 0.45 ? 0.82 : zBase;

          // Precision-milled matte-obsidian plinth + metallic collar
          const plinth = new THREE.Mesh(plinthGeo, obsidianMat);
          plinth.position.set(x, y + 0.12, z);
          world.add(plinth);
          const collar = new THREE.Mesh(collarGeo, titaniumMat);
          collar.position.set(x, y + 0.18, z);
          world.add(collar);

          // Soft colored caustic glow pool on the smoked glass floor
          const pool = new THREE.Mesh(
            causticGeo,
            keep(new THREE.MeshBasicMaterial({
              map: causticTex,
              color: node.color,
              transparent: true,
              opacity: lightMode ? 0.2 : 0.34,
              depthWrite: false,
              blending: lightMode ? THREE.NormalBlending : THREE.AdditiveBlending,
            })),
          );
          pool.rotation.x = -Math.PI / 2;
          pool.scale.setScalar(0.85);
          pool.position.set(x, y + 0.078, z);
          world.add(pool);

          // Faceted optical crystal monolith (4-sided chamfered glass prism, taller while working)
          const tall = node.mood === "idle" ? 0.62 : 0.98;
          const crystalMat = keep(new THREE.MeshPhysicalMaterial({
            color: lightMode ? 0x262933 : 0x10131c,
            emissive: node.color,
            emissiveIntensity: node.mood === "idle" ? 0.28 : 0.58,
            roughness: 0.12,
            metalness: 0.25,
            clearcoat: 1.0,
            clearcoatRoughness: 0.06,
            transparent: true,
            opacity: 0.84,
            flatShading: true,
          }));
          const monolith = new THREE.Mesh(keep(new THREE.CylinderGeometry(0.13, 0.17, tall, 4)), crystalMat);
          monolith.rotation.y = Math.PI / 4;
          monolith.position.set(x, y + 0.2 + tall / 2, z);
          world.add(monolith);

          const crown = new THREE.Vector3(x, y + 0.2 + tall + 0.24, z);
          addOrb(node, crown, node.mood === "idle" ? 0.13 : 0.17);

          // Stagger initial preferred offsets radially outward so relaxation finds clean leader lines immediately
          const sideSign = x >= 0 ? 1 : -1;
          const prefX = Math.abs(x) < 0.6 ? 0 : sideSign * 22;
          const prefY = row === 0 ? -34 : 26;
          agentLabel(node, crown, prefX, prefY);
        });
      });

      const topFloorY = Math.max(0, floors.length - 1) * FLOOR_GAP;
      if (top) {
        const chiefAt = new THREE.Vector3(0, topFloorY + 2.15, 0);
        addOrb(top, chiefAt, 0.42);
        agentLabel(top, chiefAt, 64, -18);

        // Frosted optical glass central light-column (replaces harsh red stick!)
        const colHeight = topFloorY + 1.95;
        const outerSleeve = new THREE.Mesh(
          keep(new THREE.CylinderGeometry(0.16, 0.18, colHeight, 32, 1, true)),
          keep(new THREE.MeshPhysicalMaterial({
            color: lightMode ? 0xd9d2c4 : 0x8ea8d8,
            roughness: 0.18,
            metalness: 0.1,
            clearcoat: 1,
            transparent: true,
            opacity: lightMode ? 0.26 : 0.22,
            depthWrite: false,
            side: THREE.DoubleSide,
          })),
        );
        outerSleeve.position.y = colHeight / 2 - 0.05;
        world.add(outerSleeve);

        const innerFilament = new THREE.Mesh(
          keep(new THREE.CylinderGeometry(0.022, 0.022, colHeight, 12)),
          keep(new THREE.MeshBasicMaterial({
            color: top.color,
            transparent: true,
            opacity: lightMode ? 0.55 : 0.72,
            depthWrite: false,
          })),
        );
        innerFilament.position.y = colHeight / 2 - 0.05;
        world.add(innerFilament);
      }

      const totalHeight = topFloorY + (top ? 2.5 : 1.0);
      world.position.y = -totalHeight * 0.48;
      const span = Math.max(width * 1.15, totalHeight * 1.18);
      baseRadius = span * 1.82;
      baseTheta = 0.62;
      basePhi = 1.06;
      targetLook.set(0, 0.02, 0);
    }

    // Recent handoffs as luminous pearl silk arcs
    const byId = new Map(placed.map((p) => [p.id, p]));
    for (const hop of hopList) {
      const a = byId.get(hop.from);
      const b = byId.get(hop.to);
      if (!a || !b || a === b) continue;
      addSilkArc(a.at.clone(), b.at.clone(), mode === "constellation" ? 1.1 : 1.45, lightMode ? "#37568d" : "#dbe7ff", 0.72);
    }

    // Smooth interactive orbit + scroll zoom + double-click reset
    let targetTheta = baseTheta;
    let targetPhi = basePhi;
    let targetZoom = 1;
    let curTheta = baseTheta;
    let curPhi = basePhi;
    let curZoom = 1;
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    let width = 0;
    let height = 0;

    const projected = new THREE.Vector3();
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const start = performance.now();
    const pace = framePacer(30, 3);

    const tick = (now: number) => {
      frame = 0;
      if (document.hidden || renderer.domElement.style.display === "none") return;
      if (!calm) frame = requestAnimationFrame(tick);
      if (!calm && !pace.due(now) && !dragging) return;
      const t = calm ? 0 : (now - start) / 1000;

      // Smooth damped camera orbit + subtle living ambient sway when idle; snap immediately in calm/reduced-motion mode
      const ambientTheta = !calm && !dragging ? Math.sin(t * 0.12) * 0.08 : 0;
      const lerpFactor = calm ? 1 : 0.1;
      curTheta += (targetTheta + ambientTheta - curTheta) * lerpFactor;
      curPhi += (targetPhi - curPhi) * lerpFactor;
      curZoom += (targetZoom - curZoom) * (calm ? 1 : 0.12);

      const aspectComp = camera.aspect < 1.35 ? (1.35 / Math.max(0.6, camera.aspect)) ** 0.55 : 1;
      const r = baseRadius * curZoom * aspectComp;
      camera.position.set(
        targetLook.x + r * Math.sin(curPhi) * Math.sin(curTheta),
        targetLook.y + r * Math.cos(curPhi),
        targetLook.z + r * Math.sin(curPhi) * Math.cos(curTheta),
      );
      camera.lookAt(targetLook);
      camera.updateMatrixWorld();

      for (const p of placed) p.orb.tick(t, p.mood, p.phase);
      for (const p of pulses) p.path.getPoint((t * 0.36 + p.phase) % 1, p.mesh.position);
      world.updateMatrixWorld();
      renderer.render(scene, camera);

      if (!width || !height) return;
      // Project 3D anchors and relax label collisions so zero labels ever collide
      const inputs: OrgLabelInput[] = labelEntries.map((entry) => {
        projected.copy(entry.at).applyMatrix4(world.matrixWorld).project(camera);
        const ax = ((projected.x + 1) / 2) * width;
        const ay = ((1 - projected.y) / 2) * height;
        const bw = entry.button.offsetWidth || 108;
        const bh = entry.button.offsetHeight || 34;
        return {
          id: entry.id,
          anchorX: ax,
          anchorY: ay,
          preferredX: ax + entry.offsetX,
          preferredY: ay + entry.offsetY,
          width: bw,
          height: bh,
          pinned: entry.pinned,
        };
      });

      const relaxed = relaxOrgLabels(inputs, width, height, { padding: 14, gap: 7, iterations: 24 });
      const placedById = new Map(relaxed.map((p) => [p.id, p]));

      for (const entry of labelEntries) {
        const pos = placedById.get(entry.id);
        if (!pos) continue;
        entry.button.style.transform = `translate3d(${pos.x}px, ${pos.y}px, 0) translate(-50%, -50%)`;
      }

      for (const { line, dot, entry } of leaderLines) {
        const pos = placedById.get(entry.id);
        if (!pos) continue;
        const show = pos.displaced && !entry.button.classList.contains("dimmed");
        line.style.opacity = show ? "1" : "0";
        dot.style.opacity = show ? "1" : "0";
        if (show) {
          // Connect anchor dot to the nearest vertical edge of the label pill
          const edgeY = pos.y > pos.anchorY ? pos.y - pos.height / 2 : pos.y + pos.height / 2;
          line.setAttribute("x1", String(Math.round(pos.anchorX)));
          line.setAttribute("y1", String(Math.round(pos.anchorY)));
          line.setAttribute("x2", String(pos.x));
          line.setAttribute("y2", String(Math.round(edgeY)));
          dot.setAttribute("cx", String(Math.round(pos.anchorX)));
          dot.setAttribute("cy", String(Math.round(pos.anchorY)));
        }
      }
    };

    const requestRedraw = () => {
      if (!document.hidden && !frame) frame = requestAnimationFrame(tick);
    };

    const onPointerDown = (e: PointerEvent) => {
      if ((e.target as HTMLElement)?.closest("button")) return;
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
      el.classList.add("orbiting");
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!dragging) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      targetTheta -= dx * 0.0065;
      targetPhi = Math.max(0.45, Math.min(1.38, targetPhi - dy * 0.0055));
      requestRedraw();
    };
    const onPointerUp = () => {
      dragging = false;
      el.classList.remove("orbiting");
    };
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && Math.abs(e.deltaY) < 1) return;
      // Only zoom when user holds Ctrl or explicitly scrolls on the 3D canvas while hovered
      e.preventDefault();
      targetZoom = Math.max(0.72, Math.min(1.45, targetZoom + e.deltaY * 0.0008));
      requestRedraw();
    };
    const onDoubleClick = () => {
      targetTheta = baseTheta;
      targetPhi = basePhi;
      targetZoom = 1;
      requestRedraw();
    };

    el.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("dblclick", onDoubleClick);

    const resize = () => {
      width = el.clientWidth;
      height = el.clientHeight;
      if (!width || !height) return;
      renderer.setSize(width, height, false);
      svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      requestRedraw();
    };
    const sizer = new ResizeObserver(resize);
    sizer.observe(el);
    resize();

    const onVisibility = () => { if (!document.hidden && !frame) frame = requestAnimationFrame(tick); };
    document.addEventListener("visibilitychange", onVisibility);
    if (!frame) frame = requestAnimationFrame(tick);

    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.clearTimeout(retry);
      renderer.domElement.removeEventListener("webglcontextlost", onLost);
      el.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("dblclick", onDoubleClick);
      overlay.style.display = "";
      document.removeEventListener("visibilitychange", onVisibility);
      pace.dispose();
      sizer.disconnect();
      for (const thing of disposables) thing.dispose();
      releaseTickTexture();
      releaseCausticTexture();
      overlay.replaceChildren();
      svg.replaceChildren();
      scene.environment?.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    };
  }, [signature, active, attempt, look]); // eslint-disable-line react-hooks/exhaustive-deps -- signature covers mode, look, chief, groups, and hops

  return (
    <div className={`org-stage org-${mode}`} ref={host}>
      <svg className="org-leaders" ref={leaders} aria-hidden="true" />
      <div className="org-labels" ref={labels} />
      <span className="org-hint" aria-hidden="true">Drag to orbit · Scroll to zoom · Double-click to reset</span>
    </div>
  );
}
