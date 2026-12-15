// One WebGL canvas for the whole Agents tab. Any element inside `root` with data-orb="<css colour>" (and optionally
// data-orb-mood / data-orb-variant="hero") gets a live Obsidian Horology 3D sculpture drawn into its box via scissor-rect,
// sharing one GPU context across all cards and the full-page Agent Profile. Adapts automatically to Kerr's 6 themes.
import { useEffect, useRef, useState, type RefObject } from "react";
import * as THREE from "three";
import type { AgentMood } from "./AgentOrb";
import { framePacer } from "./frame-pace";
import { environmentFor, lights, makeOrb } from "./agent-orb-3d";
import { LOOK_EVENT, theme } from "./look";

const MOODS = new Set<AgentMood>(["idle", "running", "thinking", "writing", "needs-you"]);
const MAX_RETRIES = 3;

export default function OrbCanvas({ root, active }: { root: RefObject<HTMLElement | null>; active: boolean }) {
  const layerRef = useRef<HTMLDivElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [look, setLook] = useState(theme);

  useEffect(() => {
    const onLook = () => setLook(theme());
    window.addEventListener(LOOK_EVENT, onLook);
    return () => window.removeEventListener(LOOK_EVENT, onLook);
  }, []);

  useEffect(() => {
    const host = root.current;
    const layer = layerRef.current;
    if (!host || !layer || !active || attempt > MAX_RETRIES) return;
    const lightMode = look === "alabaster";
    const canvas = document.createElement("canvas");
    canvas.className = "orb-canvas";
    canvas.setAttribute("aria-hidden", "true");
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "default" });
    } catch {
      return;
    }
    if (renderer.getContext().isContextLost()) { renderer.dispose(); return; }
    layer.appendChild(canvas);
    let retry = 0;
    const onLost = (event: Event) => {
      event.preventDefault();
      canvas.style.display = "none";
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      retry = window.setTimeout(() => setAttempt((n) => n + 1), 800);
    };
    canvas.addEventListener("webglcontextlost", onLost);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));
    renderer.setClearColor(0x000000, 0);
    renderer.setScissorTest(true);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = lightMode ? 1.05 : 1.15;
    renderer.autoClear = false;

    const scene = new THREE.Scene();
    scene.environment = environmentFor(renderer, lightMode);
    lights(scene, lightMode);

    const cardOrb = makeOrb(0.5, { variant: "card", lightMode });
    const heroOrb = makeOrb(0.48, { variant: "hero", lightMode });
    heroOrb.group.visible = false;
    scene.add(cardOrb.group, heroOrb.group);

    const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 50);
    camera.position.set(0, 0.22, 4.05);
    camera.lookAt(0, 0, 0);
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    let slots: HTMLElement[] = [];
    let measured = false;
    const scan = () => { slots = [...host.querySelectorAll<HTMLElement>("[data-orb]")]; measured = false; kick(); };
    const remeasure = () => { measured = false; kick(); };
    let liveUntil = 0;
    const follow = () => { liveUntil = performance.now() + 450; remeasure(); };
    const pointerPos = { x: 0, y: 0, clientX: -9999, clientY: -9999 };
    const onPointerMove = (e: PointerEvent) => {
      pointerPos.clientX = e.clientX;
      pointerPos.clientY = e.clientY;
    };
    const watch = new MutationObserver(scan);
    watch.observe(host, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-orb", "data-orb-mood", "data-orb-variant"] });

    let frame = 0;
    const pace = framePacer(30, 2);
    const idlePace = framePacer(16, 2);
    let view = host.getBoundingClientRect();
    let boxes: { el: HTMLElement; r: DOMRect }[] = [];
    let size = { w: 0, h: 0, left: -1, top: -1 };
    const start = performance.now();
    const draw = (now: number) => {
      frame = 0;
      if (document.hidden || canvas.style.display === "none") return;
      if (!calm) frame = requestAnimationFrame(draw);
      const busy = slots.some((el) => el.dataset.orbMood && el.dataset.orbMood !== "idle");
      if (!(busy ? pace : idlePace).due(now)) return;
      if (!measured || now < liveUntil) {
        view = host.getBoundingClientRect();
        boxes = slots.map((el) => ({ el, r: el.getBoundingClientRect() }));
        measured = true;
      }
      const left = Math.max(0, view.left), top = Math.max(0, view.top);
      const right = Math.min(window.innerWidth, view.right), bottom = Math.min(window.innerHeight, view.bottom);
      const w = Math.max(0, Math.round(right - left)), h = Math.max(0, Math.round(bottom - top));
      if (w !== size.w || h !== size.h || left !== size.left || top !== size.top) {
        size = { w, h, left, top };
        canvas.style.left = `${left}px`;
        canvas.style.top = `${top}px`;
        renderer.setSize(w, h);
      }
      if (!w || !h) return;
      // Read the canvas's true viewport rect so CSS containing blocks (transform/filter on ancestors) never shift orbs vertically!
      const cRect = canvas.getBoundingClientRect();
      const cLeft = cRect.left;
      const cTop = cRect.top;
      const cRight = cRect.right;
      const cBottom = cRect.bottom;
      renderer.setScissor(0, 0, w, h);
      renderer.clear();
      const t = calm ? 0 : (now - start) / 1000;
      boxes.forEach(({ el, r }, index) => {
        if (!r.width || !r.height || r.bottom <= cTop || r.top >= cBottom || r.right <= cLeft || r.left >= cRight) return;
        const mood = (MOODS.has(el.dataset.orbMood as AgentMood) ? el.dataset.orbMood : "idle") as AgentMood;
        const isHero = el.dataset.orbVariant === "hero";
        const activeOrb = isHero ? heroOrb : cardOrb;
        cardOrb.group.visible = !isHero;
        heroOrb.group.visible = isHero;

        // Subtle hover specular tilt when pointer is inside or near this slot
        const pad = isHero ? 80 : 32;
        let ptr: { x: number; y: number } | undefined;
        if (
          !calm
          && pointerPos.clientX >= r.left - pad && pointerPos.clientX <= r.right + pad
          && pointerPos.clientY >= r.top - pad && pointerPos.clientY <= r.bottom + pad
        ) {
          ptr = {
            x: Math.max(-1, Math.min(1, ((pointerPos.clientX - (r.left + r.width / 2)) / (r.width / 2 + pad)))),
            y: Math.max(-1, Math.min(1, ((pointerPos.clientY - (r.top + r.height / 2)) / (r.height / 2 + pad)))),
          };
        }

        activeOrb.setColor(el.dataset.orb || "#5c7cfa");
        activeOrb.tick(t, mood, index * 1.7, ptr);
        camera.position.set(0, isHero ? 0.14 : 0.18, isHero ? 3.55 : 3.05);
        camera.lookAt(0, isHero ? -0.1 : 0, 0);
        camera.aspect = r.width / r.height;
        camera.updateProjectionMatrix();
        const x = r.left - cLeft, y = cBottom - r.bottom;
        renderer.setViewport(x, y, r.width, r.height);
        renderer.setScissor(Math.max(0, x), Math.max(0, y), Math.min(r.width, w - x), Math.min(r.height, h - y));
        renderer.render(scene, camera);
      });
    };
    const kick = () => { if (!frame) { pace.reset(); idlePace.reset(); frame = requestAnimationFrame(draw); } };
    const onVisibility = () => { if (!document.hidden) kick(); };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("resize", remeasure);
    host.addEventListener("scroll", remeasure, { capture: true, passive: true });
    host.addEventListener("pointermove", onPointerMove, { passive: true });
    host.addEventListener("pointerover", follow, { passive: true });
    host.addEventListener("pointerout", follow, { passive: true });
    host.addEventListener("focusin", follow);
    const sizer = new ResizeObserver(remeasure);
    sizer.observe(host);
    scan();
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.clearTimeout(retry);
      canvas.removeEventListener("webglcontextlost", onLost);
      watch.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      pace.dispose();
      idlePace.dispose();
      sizer.disconnect();
      host.removeEventListener("pointermove", onPointerMove);
      host.removeEventListener("pointerover", follow);
      host.removeEventListener("pointerout", follow);
      host.removeEventListener("focusin", follow);
      window.removeEventListener("resize", remeasure);
      host.removeEventListener("scroll", remeasure, { capture: true });
      cardOrb.dispose();
      heroOrb.dispose();
      scene.environment?.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    };
  }, [root, active, attempt, look]);
  return <div ref={layerRef} className="orb-layer" aria-hidden />;
}
