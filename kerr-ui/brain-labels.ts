// Agent labels on the Brain sit outside the ring of agent dots, never over the brain inside it.
const LABEL_GAP_PX = 14;
const EDGE_PX = 6;

/** Where a label's top-left corner goes so the whole label sits beyond its dot, on the far side from the brain's center,
 *  kept inside the view. */
export function outsidePlacement(dotX: number, dotY: number, centerX: number, centerY: number, w: number, h: number, viewW: number, viewH: number): { x: number; y: number } {
  let ux = dotX - centerX;
  let uy = dotY - centerY;
  const len = Math.hypot(ux, uy);
  if (len < 1e-3) { ux = 0; uy = 1; } else { ux /= len; uy /= len; }
  const box = Math.max(Math.abs(ux), Math.abs(uy));
  const ax = dotX + ux * LABEL_GAP_PX;
  const ay = dotY + uy * LABEL_GAP_PX;
  const left = ax + (-0.5 + 0.5 * (ux / box)) * w;
  const top = ay + (-0.5 + 0.5 * (uy / box)) * h;
  const clamp = (v: number, max: number) => Math.round(Math.min(Math.max(v, EDGE_PX), Math.max(EDGE_PX, max - EDGE_PX)) * 2) / 2;
  return { x: clamp(left, viewW - w), y: clamp(top, viewH - h) };
}
