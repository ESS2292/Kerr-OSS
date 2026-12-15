// Shared two-stage elastic liquid-pill motion engine: the leading edge shoots to the destination first while the
// trailing edge catches up cleanly via Web Animations API (works horizontally and vertically, zero React state churn).
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

export interface PillBox {
  l: number;
  t: number;
  w: number;
  h: number;
}

const DEFAULT_SELECTOR = '[aria-selected="true"], [aria-current="page"], [aria-checked="true"], .on';
const lastRects = new WeakMap<HTMLElement, PillBox>();

/** Computes the stretched midpoint frame where the leading edge reaches `to` first and the trailing edge trails behind. */
export function elasticMidpoint(from: PillBox, to: PillBox, stretch = 0.84): PillBox {
  const fromR = from.l + from.w;
  const toR = to.l + to.w;
  const fromB = from.t + from.h;
  const toB = to.t + to.h;
  const minL = Math.min(from.l, to.l) * stretch + to.l * (1 - stretch);
  const maxR = Math.max(fromR, toR) * stretch + toR * (1 - stretch);
  const minT = Math.min(from.t, to.t) * stretch + to.t * (1 - stretch);
  const maxB = Math.max(fromB, toB) * stretch + toB * (1 - stretch);
  return {
    l: Math.round(minL * 10) / 10,
    t: Math.round(minT * 10) / 10,
    w: Math.max(0, Math.round((maxR - minL) * 10) / 10),
    h: Math.max(0, Math.round((maxB - minT) * 10) / 10),
  };
}

/** Measures `target` relative to `container`'s scroll-adjusted padding box (works with nested list items & scroll). */
export function measurePillBox(container: HTMLElement, target: HTMLElement): PillBox | null {
  const br = container.getBoundingClientRect();
  const tr = target.getBoundingClientRect();
  if (br.width <= 0 || br.height <= 0 || tr.width <= 0 || tr.height <= 0) return null;
  return {
    l: Math.round((tr.left - br.left + container.scrollLeft - container.clientLeft) * 10) / 10,
    t: Math.round((tr.top - br.top + container.scrollTop - container.clientTop) * 10) / 10,
    w: Math.round(tr.width * 10) / 10,
    h: Math.round(tr.height * 10) / 10,
  };
}

function reducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function applyBox(pill: HTMLElement, box: PillBox): void {
  pill.style.left = "0px";
  pill.style.top = "0px";
  pill.style.width = `${box.w}px`;
  pill.style.height = `${box.h}px`;
  pill.style.transformOrigin = "top left";
  pill.style.transform = `translate3d(${box.l}px, ${box.t}px, 0) scale(1, 1)`;
  pill.style.opacity = "1";
}

function toTransformKeyframe(box: PillBox, target: PillBox, offset?: number): Keyframe {
  const sx = target.w > 0 ? box.w / target.w : 1;
  const sy = target.h > 0 ? box.h / target.h : 1;
  const frame: Keyframe = {
    transform: `translate3d(${box.l}px, ${box.t}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`,
  };
  if (offset !== undefined) frame.offset = offset;
  return frame;
}

/** Glides `pill` to `target` with a 2-stage GPU-composited leading-edge elastic stretch, cancelling any in-flight animation cleanly. */
export function slidePill(
  pill: HTMLElement | null,
  target: HTMLElement | null,
  opts: { instant?: boolean; duration?: number; stretch?: number; container?: HTMLElement | null } = {},
): void {
  if (!pill) return;
  const container = opts.container ?? pill.parentElement;
  if (!container || !target) {
    pill.style.opacity = "0";
    return;
  }
  const to = measurePillBox(container, target);
  if (!to) return;
  const prev = lastRects.get(pill);
  lastRects.set(pill, to);
  if (typeof pill.getAnimations === "function") {
    for (const anim of pill.getAnimations()) anim.cancel();
  }
  const moved = prev && (Math.abs(prev.l - to.l) > 0.5 || Math.abs(prev.t - to.t) > 0.5 || Math.abs(prev.w - to.w) > 0.5 || Math.abs(prev.h - to.h) > 0.5);
  applyBox(pill, to);
  if (opts.instant || !prev || !moved || reducedMotion() || typeof pill.animate !== "function") return;
  const mid = elasticMidpoint(prev, to, opts.stretch ?? 0.84);
  pill.animate(
    [toTransformKeyframe(prev, to, 0), toTransformKeyframe(mid, to, 0.36), toTransformKeyframe(to, to, 1)],
    { duration: opts.duration ?? 280, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "none" },
  );
}

/**
 * Wires an elastic liquid pill indicator inside any tablist, segmented control, or vertical sidebar nav.
 * Uses direct WAAPI animation so switching tabs causes zero extra React re-renders.
 */
export function useElasticPill<T extends HTMLElement = HTMLDivElement>(
  activeKey: unknown,
  options: { selector?: string; duration?: number; stretch?: number } = {},
): { containerRef: RefObject<T | null>; pillRef: RefObject<HTMLElement | null> } {
  const containerRef = useRef<T | null>(null);
  const pillRef = useRef<HTMLElement | null>(null);
  const mountedRef = useRef(false);
  const selector = options.selector ?? DEFAULT_SELECTOR;
  const duration = options.duration;
  const stretch = options.stretch;

  useLayoutEffect(() => {
    const container = containerRef.current;
    const pill = pillRef.current;
    if (!container || !pill) return;
    const target = container.querySelector<HTMLElement>(selector);
    const instant = !mountedRef.current;
    mountedRef.current = true;
    slidePill(pill, target, { instant, duration, stretch, container });
  }, [activeKey, selector, duration, stretch]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      const pill = pillRef.current;
      if (!pill) return;
      const target = container.querySelector<HTMLElement>(selector);
      slidePill(pill, target, { instant: true, container });
    });
    ro.observe(container);
    return () => ro.disconnect();
  }, [selector]);

  return { containerRef, pillRef };
}
