import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import type { BrainNode } from "./brain-nodes";
import type { BrainMemoryItem } from "./BrainPanels";
import type { SynapseEdge } from "./brain-smart";
import { createBrainScene, eyePoint, glowTexture, isLightBrainTheme, PALETTE, selectPalette, type BrainQuality } from "./brain-scene";
import { LOOK_EVENT, theme } from "./look";
import { onToolStep, profileOfThread } from "./client";
import { regionOf, type Region } from "./features";
import { QualityGovernor } from "./brain-quality";
import { onTrimMemory, reportBrainGpu } from "./perf-health";
import { displayName } from "./agents-view";
import { agentColor } from "./agent-groups";
import { orbVars } from "./dept-hue";
import { departmentOf } from "./org-view";
import { outsidePlacement } from "./brain-labels";

const BRAIN_HIBERNATE_MS = 20_000;

// Where each kind of work lights the brain: reading at the front, editing on the left, commands low at the stem, tests
// at the top, the web at the back, planning in the middle.
const REGIONS: Record<Region, [number, number, number]> = {
  read: [0.95, 0.5, 0.35], edit: [-0.95, 0.45, 0.35], run: [0, -0.8, 0.45], test: [0.25, 1.0, -0.05], web: [-0.35, 0.1, -1.05], plan: [0, 0.35, 1.05],
};

// Cool-blue tone for ai-memory Cortex ring in 3D space (deep blueprint ink on Alabaster daylight).
const MEMORY_COLOR_DARK = 0x74c7ff;
const MEMORY_COLOR_LIGHT = 0x1e5c8c;

interface Props {
  nodes: BrainNode[];
  mode: "3d" | "2d";
  active?: boolean;
  onPick: (profileId: string) => void;
  onDoublePick?: (profileId: string) => void;
  selectedId?: string | null;
  pinnedIds?: readonly string[];
  onTogglePin?: (profileId: string) => void;
  synapses?: readonly SynapseEdge[];
  memoryNodes?: readonly BrainMemoryItem[];
  onPickMemory?: (item: BrainMemoryItem) => void;
  /** WebGL could not start: the caller switches to the 2D Brain. */
  onRendererUnavailable?: () => void;
  practice?: boolean;
}

function anchor(index: number, count: number): THREE.Vector3 {
  return eyePoint((index / Math.max(count, 1)) * Math.PI * 2 - Math.PI / 2);
}

function memoryAnchor(index: number, count: number): THREE.Vector3 {
  const a = (index / Math.max(count, 1)) * Math.PI * 2 + Math.PI / 6;
  const p = eyePoint(a);
  return new THREE.Vector3(p.x * 0.78, p.y * 0.78 + 0.65 * Math.sin(a * 2 + 0.5), p.z * 0.78);
}

export function Brain({
  nodes,
  mode,
  active = true,
  onPick,
  onDoublePick,
  selectedId = null,
  pinnedIds = [],
  onTogglePin,
  synapses = [],
  memoryNodes = [],
  onPickMemory,
  onRendererUnavailable,
  practice = false,
}: Props) {
  const host = useRef<HTMLDivElement>(null);
  const unavailableRef = useRef(onRendererUnavailable);
  unavailableRef.current = onRendererUnavailable;
  const labels = useRef<(HTMLButtonElement | null)[]>([]);
  const memLabels = useRef<(HTMLButtonElement | null)[]>([]);
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  const pinnedRef = useRef(pinnedIds);
  pinnedRef.current = pinnedIds;
  const selectedRef = useRef(selectedId);
  selectedRef.current = selectedId;
  const synapsesRef = useRef(synapses);
  synapsesRef.current = synapses;
  const memoryRef = useRef(memoryNodes);
  memoryRef.current = memoryNodes;
  const focus = useRef(-1);
  const savedSpin = useRef(0);
  const [focusedIdx, setFocusedIdx] = useState(-1);
  const [look, setLook] = useState(theme);
  const [hibernated, setHibernated] = useState(false);
  const activeRef = useRef(active);
  activeRef.current = active;
  useEffect(() => {
    const on = () => setLook(theme());
    window.addEventListener(LOOK_EVENT, on);
    return () => window.removeEventListener(LOOK_EVENT, on);
  }, []);

  // Auto-hibernate the WebGL context & bloom render targets 20s after leaving the Brain tab (or immediately on a
  // memory trim while off-tab), freeing ~80-150 MB of GPU/VRAM. Rebuilds in ~16ms when you return to Brain.
  useEffect(() => {
    if (mode !== "3d") {
      setHibernated(false);
      if (!practice) reportBrainGpu("2d");
      return;
    }
    if (active) {
      setHibernated(false);
      return;
    }
    const timer = window.setTimeout(() => setHibernated(true), BRAIN_HIBERNATE_MS);
    const offTrim = practice ? () => undefined : onTrimMemory(() => {
      if (!activeRef.current) setHibernated(true);
    });
    return () => {
      window.clearTimeout(timer);
      offTrim();
    };
  }, [active, mode, practice]);

  useEffect(() => {
    const el = host.current;
    if (!el || mode !== "3d") return;
    if (hibernated) {
      if (!practice) reportBrainGpu("hibernated");
      return;
    }
    selectPalette(look);
    const light = isLightBrainTheme();
    const blend = light ? THREE.NormalBlending : THREE.AdditiveBlending;
    const memoryColor = light ? MEMORY_COLOR_LIGHT : MEMORY_COLOR_DARK;
    let renderer: THREE.WebGLRenderer;
    try {
      // On light themes render with alpha + MSAA directly onto the paper canvas (no offscreen bloom wash);
      // on dark themes EffectComposer handles bloom so MSAA on the default framebuffer is skipped to save VRAM.
      renderer = new THREE.WebGLRenderer({ alpha: light, antialias: light, powerPreference: "default", preserveDrawingBuffer: false });
    } catch {
      unavailableRef.current?.();
      return;
    }
    if (!practice) reportBrainGpu("active");
    const maxRatio = Math.min(window.devicePixelRatio, 1.25);
    renderer.setPixelRatio(maxRatio);
    renderer.domElement.className = "brain-canvas";
    el.prepend(renderer.domElement);
    const world = createBrainScene(renderer);
    const { camera, root: group } = world;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    interface Link { id: string; line: THREE.Line; dot: THREE.Sprite; pulse: THREE.Mesh; phase: number; base: number; size: number }
    interface Synapse3D { line: THREE.Line; pulse: THREE.Mesh; curve: THREE.QuadraticBezierCurve3; phase: number }
    interface Mem3D { line: THREE.Line; dot: THREE.Sprite }

    const linkPulseGeo = new THREE.SphereGeometry(0.045, 8, 8);
    const synapsePulseGeo = new THREE.SphereGeometry(0.06, 10, 10);
    let links: Link[] = [];
    let syn3d: Synapse3D[] = [];
    let mem3d: Mem3D[] = [];

    const clearLinks = () => {
      for (const link of links) {
        group.remove(link.line, link.dot, link.pulse);
        link.line.geometry.dispose();
        (link.line.material as THREE.Material).dispose();
        link.dot.material.dispose();
        (link.pulse.material as THREE.Material).dispose();
      }
      links = [];
    };

    const clearSynapses = () => {
      for (const s of syn3d) {
        group.remove(s.line, s.pulse);
        s.line.geometry.dispose();
        (s.line.material as THREE.Material).dispose();
        (s.pulse.material as THREE.Material).dispose();
      }
      syn3d = [];
    };

    const clearMemory = () => {
      for (const m of mem3d) {
        group.remove(m.line, m.dot);
        m.line.geometry.dispose();
        (m.line.material as THREE.Material).dispose();
        m.dot.material.dispose();
      }
      mem3d = [];
    };

    const buildSynapses = () => {
      clearSynapses();
      const posById = new Map(links.map((l) => [l.id, l.dot.position]));
      const active = synapsesRef.current;
      syn3d = active.flatMap((edge, idx) => {
        const a = posById.get(edge.from);
        const b = posById.get(edge.to);
        if (!a || !b) return [];
        const mid = a.clone().add(b).multiplyScalar(0.5);
        mid.y += 0.9;
        mid.multiplyScalar(1.08);
        const curve = new THREE.QuadraticBezierCurve3(a.clone(), mid, b.clone());
        const pts = curve.getPoints(28);
        const color = edge.kind === "answer" ? PALETTE.ice : PALETTE.cyan;
        const line = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(pts),
          new THREE.LineBasicMaterial({ color, transparent: true, opacity: light ? 0.72 : 0.62, depthWrite: false, blending: blend }),
        );
        const pulse = new THREE.Mesh(synapsePulseGeo, new THREE.MeshBasicMaterial({ color: PALETTE.ice }));
        group.add(line, pulse);
        return [{ line, pulse, curve, phase: idx * 0.29 }];
      });
    };

    const buildMemory = () => {
      clearMemory();
      const items = memoryRef.current;
      mem3d = items.map((item, idx) => {
        const at = memoryAnchor(idx, items.length);
        const ownerIndex = item.kind === "source" ? nodesRef.current.findIndex(node => node.profile.id === item.profileId) : -1;
        const owner = ownerIndex >= 0 ? anchor(ownerIndex, nodesRef.current.length) : new THREE.Vector3();
        const line = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints([owner, at]),
          new THREE.LineBasicMaterial({
            color: memoryColor,
            transparent: true,
            opacity: item.kind === "handoff" ? (light ? 0.56 : 0.38) : (light ? 0.36 : 0.2),
            depthWrite: false,
            blending: blend,
          }),
        );
        const dot = new THREE.Sprite(
          new THREE.SpriteMaterial({
            map: glowTexture(),
            color: memoryColor,
            transparent: true,
            opacity: item.kind === "handoff" ? 0.95 : 0.78,
            depthWrite: false,
            blending: blend,
          }),
        );
        dot.scale.setScalar(item.kind === "handoff" ? 0.44 : 0.34);
        dot.position.copy(at);
        group.add(line, dot);
        return { line, dot };
      });
    };

    const build = () => {
      clearLinks();
      const list = nodesRef.current;
      const pins = new Set(pinnedRef.current);
      const sel = selectedRef.current;
      links = list.map((node, index) => {
        const at = anchor(index, list.length);
        const isPinned = pins.has(node.profile.id);
        const isSelected = sel === node.profile.id;
        const color = node.needsYou ? PALETTE.red : isPinned || isSelected ? PALETTE.ice : PALETTE.cyan;
        const opacity = node.running || node.needsYou || isPinned || isSelected ? (light ? 0.78 : 0.62) : (light ? 0.34 : 0.16);
        const line = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), at]),
          new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthWrite: false, blending: blend }),
        );
        const dot = new THREE.Sprite(
          new THREE.SpriteMaterial({ map: glowTexture(), color, transparent: true, depthWrite: false, blending: blend }),
        );
        dot.scale.setScalar(isPinned || isSelected ? 0.64 : node.running || node.needsYou ? 0.55 : 0.38);
        dot.position.copy(at);
        const pulse = new THREE.Mesh(linkPulseGeo, new THREE.MeshBasicMaterial({ color }));
        pulse.visible = node.running > 0 || isPinned;
        group.add(line, dot, pulse);
        return { id: node.profile.id, line, dot, pulse, phase: index * 0.37, base: opacity, size: dot.scale.x };
      });
      buildSynapses();
    };

    build();
    buildMemory();

    const signatureOf = (list: BrainNode[], pins: readonly string[], sel: string | null) =>
      JSON.stringify([list.map((n) => [n.profile.id, n.running, n.needsYou]), pins, sel]);
    const synSigOf = (list: readonly SynapseEdge[]) => JSON.stringify(list.map((s) => [s.from, s.to, s.kind]));
    const memSigOf = (list: readonly BrainMemoryItem[]) => JSON.stringify(list.map((m) => [m.id, m.kind, m.kind === "source" ? m.profileId : null]));

    let prevNodes = nodesRef.current;
    let prevPins = pinnedRef.current;
    let prevSel = selectedRef.current;
    let prevSyn = synapsesRef.current;
    let prevMem = memoryRef.current;
    let builtFor = signatureOf(prevNodes, prevPins, prevSel);
    let builtSyn = synSigOf(prevSyn);
    let builtMem = memSigOf(prevMem);
    const labelCache: string[] = [];
    const labelSize: ({ w: number; h: number } | undefined)[] = [];
    const memLabelCache: string[] = [];
    // A label's text changes (running counts, health), so its measured box is refreshed now and then.
    const sizeRefresh = window.setInterval(() => { labelSize.length = 0; labelCache.length = 0; }, 1500);

    let width = el.clientWidth;
    let height = el.clientHeight;
    let rect = el.getBoundingClientRect();
    const resize = () => {
      width = el.clientWidth;
      height = el.clientHeight;
      rect = el.getBoundingClientRect();
      if (width && height) world.resize(width, height);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    resize();

    let hovering = false;
    let windowFocused = typeof document !== "undefined" ? document.hasFocus() : true;
    const pointer = { x: 0, y: 0 };
    const pointerEvents = new AbortController();
    el.addEventListener("pointerenter", () => { hovering = true; lastDraw = 0; rect = el.getBoundingClientRect(); }, { signal: pointerEvents.signal });
    el.addEventListener("pointerleave", () => { hovering = false; pointer.x = 0; pointer.y = 0; }, { signal: pointerEvents.signal });
    el.addEventListener("pointermove", (e) => {
      if (!rect.width || !rect.height) return;
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = ((e.clientY - rect.top) / rect.height) * 2 - 1;
    }, { signal: pointerEvents.signal });
    window.addEventListener("focus", () => { windowFocused = true; lastDraw = 0; }, { signal: pointerEvents.signal });
    window.addEventListener("blur", () => { windowFocused = false; hovering = false; pointer.x = 0; pointer.y = 0; }, { signal: pointerEvents.signal });

    // Real work fires the brain: each tool call sends a spark from the agent's node into the region for that kind of
    // work, and the region flares as it lands.
    interface Spark { sprite: THREE.Sprite; flare: THREE.Sprite; from: THREE.Vector3; to: THREE.Vector3; born: number }
    const sparks: Spark[] = [];
    const offStep = practice ? () => undefined : onToolStep((step) => {
      if (calm || sparks.length > 24) return;
      const index = nodesRef.current.findIndex((n) => n.profile.id === profileOfThread(step.threadId));
      const link = links[index];
      const region = regionOf(step.title, step.summary);
      const to = new THREE.Vector3(...REGIONS[region]);
      const color = region === "edit" || region === "test" ? PALETTE.ice : region === "run" ? PALETTE.blue : PALETTE.cyan;
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color, transparent: true, depthWrite: false, blending: blend }));
      sprite.scale.setScalar(0.32);
      const flare = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color, transparent: true, opacity: 0, depthWrite: false, blending: blend }));
      flare.position.copy(to);
      flare.scale.setScalar(0.1);
      const from = link ? link.dot.position.clone() : to.clone().multiplyScalar(2.2);
      sprite.position.copy(from);
      group.add(sprite, flare);
      sparks.push({ sprite, flare, from, to, born: performance.now() });
    });

    const stepSparks = (now: number) => {
      for (let i = sparks.length - 1; i >= 0; i--) {
        const s = sparks[i]!;
        const k = (now - s.born) / 900;
        if (k >= 1.6) {
          group.remove(s.sprite, s.flare);
          s.sprite.material.dispose(); s.flare.material.dispose();
          sparks.splice(i, 1);
          continue;
        }
        const p = Math.min(1, k);
        const ease = 1 - (1 - p) ** 3;
        s.sprite.position.lerpVectors(s.from, s.to, ease);
        s.sprite.material.opacity = k < 1 ? 1 : 0;
        const f = k < 1 ? 0 : (k - 1) / 0.6;
        s.flare.material.opacity = k < 1 ? 0 : 0.9 * (1 - f);
        s.flare.scale.setScalar(0.3 + f * 1.1);
      }
    };

    const projected = new THREE.Vector3();
    let frame = 0;
    let spin = savedSpin.current;
    let last = 0;
    let visible = true;
    let shown = false;
    let disposed = false;
    const stopLoop = () => {
      if (frame) { cancelAnimationFrame(frame); frame = 0; }
      last = 0;
    };
    const startLoop = () => {
      if (disposed || frame || document.hidden || !visible || !activeRef.current) return;
      frame = requestAnimationFrame(tick);
    };
    const seen = new IntersectionObserver(([entry]) => {
      visible = entry?.isIntersecting ?? true;
      if (visible) startLoop(); else stopLoop();
    }, { threshold: 0.01 });
    seen.observe(el);
    const onVisibility = () => { if (document.hidden || !activeRef.current) stopLoop(); else startLoop(); };
    document.addEventListener("visibilitychange", onVisibility, { signal: pointerEvents.signal });
    const governor = new QualityGovernor((level: BrainQuality) => {
      world.setQuality(level);
      renderer.setPixelRatio(level === 2 ? maxRatio : level === 1 ? Math.min(maxRatio, 1) : 0.75);
      resize();
    });
    const start = performance.now();
    let lastDraw = 0;
    const tick = (now: number) => {
      frame = 0;
      if (disposed || document.hidden || !visible || !activeRef.current) { last = 0; return; }
      frame = requestAnimationFrame(tick);

      // Frame pacing: every display frame while the window is focused, so the spin stays fluid; ~6fps when the window
      // is unfocused and nothing is happening (e.g. parked on a second monitor), snapping back on focus.
      const list = nodesRef.current;
      let busy = 0;
      for (const n of list) if (n.running > 0) busy++;
      const activeMotion = hovering || busy > 0 || sparks.length > 0 || syn3d.length > 0;
      const minGap = activeMotion || windowFocused ? 0 : 160;
      if (minGap > 0 && lastDraw && now - lastDraw < minGap) return;
      lastDraw = now;

      const dt = last ? Math.min((now - last) / 1000, 0.1) : 1 / 60;
      const interval = last ? now - last : 0;
      last = now;

      // Reference-check before hashing so steady frames allocate zero JSON strings.
      if (list !== prevNodes || pinnedRef.current !== prevPins || selectedRef.current !== prevSel) {
        prevNodes = list;
        prevPins = pinnedRef.current;
        prevSel = selectedRef.current;
        const nextSig = signatureOf(list, prevPins, prevSel);
        if (nextSig !== builtFor) {
          build();
          if (memoryRef.current.some(item => item.kind === "source")) buildMemory();
          builtFor = nextSig;
          prevSyn = synapsesRef.current;
          builtSyn = synSigOf(prevSyn);
          labelCache.length = 0;
          labelSize.length = 0;
        }
      }
      if (synapsesRef.current !== prevSyn) {
        prevSyn = synapsesRef.current;
        const nextSyn = synSigOf(prevSyn);
        if (nextSyn !== builtSyn) {
          buildSynapses();
          builtSyn = nextSyn;
        }
      }
      if (memoryRef.current !== prevMem) {
        prevMem = memoryRef.current;
        const nextMem = memSigOf(prevMem);
        if (nextMem !== builtMem) {
          buildMemory();
          builtMem = nextMem;
          memLabelCache.length = 0;
        }
      }

      const t = (now - start) / 1000;
      if (!hovering && !calm) spin += 0.1 * dt;

      for (let index = 0; index < links.length; index++) {
        const link = links[index]!;
        const on = focus.current === index;
        const mat = link.line.material as THREE.LineBasicMaterial;
        mat.opacity += ((on ? Math.max(link.base, 0.78) : link.base) - mat.opacity) * Math.min(1, dt * 10);
        const target = on ? link.size * 1.35 : link.size;
        link.dot.scale.setScalar(link.dot.scale.x + (target - link.dot.scale.x) * Math.min(1, dt * 10));
        if (!link.pulse.visible) continue;
        const p = (t * 0.45 + link.phase) % 1;
        link.pulse.position.copy(link.dot.position).multiplyScalar(p);
      }

      // Animate agent-to-agent synapse energy pulses along each curved arc
      for (const s of syn3d) {
        const p = calm ? 0.5 : (t * 0.55 + s.phase) % 1;
        s.curve.getPoint(p, s.pulse.position);
      }

      stepSparks(now);
      const drawStart = performance.now();
      world.frame(calm ? 0 : t, spin, pointer, list.length ? Math.min(1, busy / Math.max(2, list.length * 0.5)) : 0);
      if (interval && minGap === 0) governor.sample(interval, performance.now() - drawStart);
      if (!shown) { shown = true; renderer.domElement.classList.add("ready"); }

      group.getWorldPosition(projected);
      projected.project(camera);
      const cx = ((projected.x + 1) / 2) * width;
      const cy = ((1 - projected.y) / 2) * height;
      for (let index = 0; index < links.length; index++) {
        const label = labels.current[index];
        if (!label) continue;
        links[index]!.dot.getWorldPosition(projected);
        projected.project(camera);
        const dotX = ((projected.x + 1) / 2) * width;
        const dotY = ((1 - projected.y) / 2) * height;
        let size = labelSize[index];
        if (!size) size = labelSize[index] = { w: label.offsetWidth, h: label.offsetHeight };
        const { x, y } = outsidePlacement(dotX, dotY, cx, cy, size.w, size.h, width, height);
        const vis = projected.z < 1 ? "1" : "0";
        const next = `${x},${y},${vis}`;
        if (labelCache[index] === next) continue;
        labelCache[index] = next;
        label.style.transform = `translate3d(${x}px, ${y}px, 0)`;
        label.style.opacity = vis;
      }

      mem3d.forEach((m, index) => {
        const label = memLabels.current[index];
        if (!label) return;
        m.dot.getWorldPosition(projected);
        projected.project(camera);
        const px = Math.round(((projected.x + 1) / 2) * width * 2) / 2;
        const py = Math.round(((1 - projected.y) / 2) * height * 2) / 2;
        const vis = projected.z < 1 ? "0.95" : "0";
        const next = `${px},${py},${vis}`;
        if (memLabelCache[index] === next) return;
        memLabelCache[index] = next;
        label.style.transform = `translate3d(${px}px, ${py}px, 0) translate(-50%, -50%)`;
        label.style.opacity = vis;
      });
    };
    startLoop();
    return () => {
      savedSpin.current = spin;
      disposed = true;
      window.clearInterval(sizeRefresh);
      offStep();
      for (const s of sparks) { s.sprite.material.dispose(); s.flare.material.dispose(); }
      clearLinks();
      clearSynapses();
      clearMemory();
      linkPulseGeo.dispose();
      synapsePulseGeo.dispose();
      pointerEvents.abort();
      stopLoop();
      observer.disconnect();
      seen.disconnect();
      world.dispose();
      renderer.dispose();
      // Explicitly release the WebGL context so Electron's GPU process frees framebuffers & VRAM immediately.
      renderer.forceContextLoss();
      renderer.domElement.remove();
      if (!practice) reportBrainGpu(activeRef.current ? "unmounted" : "hibernated");
    };
  }, [mode, look, hibernated, practice]);

  const pinSet = new Set(pinnedIds);

  return (
    <div className={`brain brain-${mode}`} ref={host}>
      {mode === "2d" && <FlatBrain nodes={nodes} synapses={synapses} memoryNodes={memoryNodes} pinnedIds={pinSet} />}
      <div className={`${mode === "3d" ? "brain-labels" : "brain-labels flat"}${focusedIdx >= 0 ? " has-focus" : ""}`}>
        {nodes.map((node, index) => {
          const isPinned = pinSet.has(node.profile.id);
          const isSelected = selectedId === node.profile.id;
          return (
            <button
              key={node.profile.id}
              ref={(button) => { labels.current[index] = button; }}
              className={`node-label${node.needsYou ? " alert" : node.running ? " live" : ""}${isPinned ? " pinned" : ""}${isSelected ? " selected" : ""}${focusedIdx === index ? " is-focused" : ""}`}
              style={{ ...(mode === "2d" ? flatPosition(index, nodes.length) : {}), "--i": index } as React.CSSProperties}
              title={onTogglePin ? "Click to inspect · Shift+click to pin target · Double-click to open chat" : undefined}
              onClick={(e) => {
                if (e.shiftKey && onTogglePin) {
                  e.preventDefault();
                  onTogglePin(node.profile.id);
                  return;
                }
                onPick(node.profile.id);
              }}
              onDoubleClick={() => onDoublePick?.(node.profile.id)}
              onPointerEnter={() => { focus.current = index; setFocusedIdx(index); }}
              onPointerLeave={() => { focus.current = -1; setFocusedIdx(-1); }}
              onFocus={() => { focus.current = index; setFocusedIdx(index); }}
              onBlur={() => { focus.current = -1; setFocusedIdx(-1); }}
            >
              <span
                className="node-dot orb-dot"
                style={{
                  ...orbVars(node.profile.name, departmentOf(node.profile.section), node.profile.model),
                  "--agent": agentColor(node.profile, 56),
                } as React.CSSProperties}
                aria-hidden
              >
                <svg className="orb-dot-ring" viewBox="0 0 28 28" aria-hidden>
                  <circle className="orb-dot-bezel" cx="14" cy="14" r="11.2" />
                  <ellipse className="orb-dot-gimbal" cx="14" cy="14" rx="13" ry="4.4" transform="rotate(-22 14 14)" />
                </svg>
              </span>
              <span>
                <strong>
                  {displayName(node.profile.name)}
                  {isPinned && <em className="node-pin-tag">Pinned</em>}
                </strong>
                <small>
                  {node.needsYou ? "Needs you" : node.running ? `${node.running} running` : "Ready"}
                  {node.health !== undefined && (
                    <i className={`node-health ${node.health >= 70 ? "good" : node.health >= 50 ? "fair" : "poor"}`}
                      title={`Health ${node.health} of 100: how cleanly its latest session ran. Failed steps or turns, denied asks and many follow-ups lower it; a passed check raises it.`}
                      aria-label={`Health ${node.health} of 100`}>
                      <span className="node-health-word">Health</span> {node.health}
                    </i>
                  )}
                </small>
              </span>
            </button>
          );
        })}

        {memoryNodes.map((item, index) => (
          <button
            key={item.id}
            type="button"
            ref={(button) => { memLabels.current[index] = button; }}
            className={`mem-node-label${item.kind === "handoff" ? " handoff" : ""}`}
            style={mode === "2d" ? flatMemoryPosition(index, memoryNodes.length) : undefined}
            onClick={() => onPickMemory?.(item)}
            title={item.kind === "handoff" ? `Open handoff from ${item.handoff.fromAgent}` : item.kind === "page" ? `ai-memory wiki: ${item.page.path}` : item.source.title}
          >
            <i className="brain-mem-dot" aria-hidden />
            <span>{item.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function flatCoords(index: number, count: number): { x: number; y: number } {
  const angle = (index / Math.max(count, 1)) * Math.PI * 2 - Math.PI / 2;
  return { x: Math.cos(angle) * 72, y: Math.sin(angle) * 68 };
}

function flatPosition(index: number, count: number): React.CSSProperties {
  const angle = (index / Math.max(count, 1)) * Math.PI * 2 - Math.PI / 2;
  const ux = Math.cos(angle), uy = Math.sin(angle);
  const box = Math.max(Math.abs(ux), Math.abs(uy));
  return {
    left: `${50 + ux * 37}%`, top: `${50 + uy * 35}%`,
    transform: `translate(${-50 + 50 * (ux / box)}%, ${-50 + 50 * (uy / box)}%)`,
  };
}

function flatMemoryPosition(index: number, count: number): React.CSSProperties {
  const angle = (index / Math.max(count, 1)) * Math.PI * 2 + Math.PI / 6;
  return { left: `${50 + Math.cos(angle) * 26}%`, top: `${50 + Math.sin(angle) * 43}%`, transform: "translate(-50%, -50%)" };
}

function FlatBrain({
  nodes,
  synapses,
  memoryNodes,
  pinnedIds,
}: {
  nodes: BrainNode[];
  synapses: readonly SynapseEdge[];
  memoryNodes: readonly BrainMemoryItem[];
  pinnedIds: ReadonlySet<string>;
}) {
  const posById = new Map(nodes.map((n, i) => [n.profile.id, flatCoords(i, nodes.length)]));

  return (
    <svg className="brain-flat" viewBox="-100 -100 200 200" aria-hidden>
      <defs>
        <radialGradient id="flat-core-fill">
          <stop offset="0" style={{ stopColor: "var(--accent-hi)" }} />
          <stop offset="0.18" style={{ stopColor: "var(--ice)" }} />
          <stop offset="0.5" style={{ stopColor: "var(--ice-deep)", stopOpacity: 0.35 }} />
          <stop offset="1" style={{ stopColor: "var(--ice-deep)", stopOpacity: 0 }} />
        </radialGradient>
      </defs>
      <circle r="62" className="flat-ring dashed" />
      <circle r="48" className="flat-ring" />
      {memoryNodes.length > 0 && <ellipse rx="52" ry="84" className="flat-ring mem-ring" />}
      {memoryNodes.map((item, index) => {
        if (item.kind !== "source") return null;
        const owner = posById.get(item.profileId);
        if (!owner) return null;
        const angle = index / memoryNodes.length * Math.PI * 2 + Math.PI / 6;
        return <line key={item.id} className="flat-link live" x1={owner.x} y1={owner.y}
          x2={Math.cos(angle) * 52} y2={Math.sin(angle) * 86} />;
      })}
      {Array.from({ length: 60 }, (_, i) => {
        const a = (i / 60) * Math.PI * 2;
        const l = i % 5 === 0 ? 5 : 2;
        return <line key={i} className="flat-tick" x1={Math.cos(a) * 52} y1={Math.sin(a) * 52} x2={Math.cos(a) * (52 + l)} y2={Math.sin(a) * (52 + l)} />;
      })}
      {nodes.map((node, index) => {
        const { x, y } = flatCoords(index, nodes.length);
        const cls = node.needsYou
          ? "flat-link alert"
          : pinnedIds.has(node.profile.id) || node.running
            ? "flat-link live"
            : "flat-link";
        return <line key={node.profile.id} x1="0" y1="0" x2={x} y2={y} className={cls} />;
      })}
      {synapses.map((edge) => {
        const a = posById.get(edge.from);
        const b = posById.get(edge.to);
        if (!a || !b) return null;
        const cx = (a.x + b.x) * 0.5;
        const cy = (a.y + b.y) * 0.5 - 24;
        return (
          <path
            key={edge.id}
            d={`M ${a.x} ${a.y} Q ${cx} ${cy} ${b.x} ${b.y}`}
            className="flat-synapse"
          />
        );
      })}
      <circle r="34" fill="url(#flat-core-fill)" className="flat-core" />
    </svg>
  );
}
