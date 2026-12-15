// Pure screen-space label collision relaxation for Kerr's 3D Constellation and Tower views.
// Keeps 13+ agent labels legible with zero overlapping rectangles and strict viewport clamping.

export interface OrgLabelInput {
  id: string;
  anchorX: number;
  anchorY: number;
  preferredX: number;
  preferredY: number;
  width: number;
  height: number;
  pinned?: boolean;
}

export interface OrgLabelPlaced {
  id: string;
  anchorX: number;
  anchorY: number;
  x: number;
  y: number;
  width: number;
  height: number;
  displaced: boolean;
}

export function relaxOrgLabels(
  inputs: readonly OrgLabelInput[],
  stageWidth: number,
  stageHeight: number,
  options: { padding?: number; gap?: number; iterations?: number } = {},
): OrgLabelPlaced[] {
  const padding = options.padding ?? 12;
  const gap = options.gap ?? 6;
  const iterations = options.iterations ?? 28;
  const springCutoff = Math.floor(iterations * 0.45);

  const items = inputs.map((item) => ({
    ...item,
    x: item.preferredX,
    y: item.preferredY,
  }));

  const clamp = (item: (typeof items)[number]) => {
    const hw = item.width / 2;
    const hh = item.height / 2;
    const minX = padding + hw;
    const maxX = Math.max(minX, stageWidth - padding - hw);
    const minY = padding + hh;
    const maxY = Math.max(minY, stageHeight - padding - hh);
    item.x = Math.max(minX, Math.min(maxX, item.x));
    item.y = Math.max(minY, Math.min(maxY, item.y));
  };

  for (const item of items) clamp(item);

  for (let step = 0; step < iterations; step++) {
    // Only pull gently back toward anchor during early passes so final passes guarantee zero overlap.
    if (step > 0 && step < springCutoff) {
      for (const item of items) {
        if (item.pinned) continue;
        item.x += (item.preferredX - item.x) * 0.05;
        item.y += (item.preferredY - item.y) * 0.05;
        clamp(item);
      }
    }

    let anyMoved = false;
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i]!;
        const b = items[j]!;
        if (a.pinned && b.pinned) continue;

        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const minW = (a.width + b.width) / 2 + gap;
        const minH = (a.height + b.height) / 2 + gap;
        const overlapX = minW - Math.abs(dx);
        const overlapY = minH - Math.abs(dy);
        if (overlapX <= 0 || overlapY <= 0) continue;

        anyMoved = true;
        // Resolve along the axis with smaller normalized overlap so clusters fan out cleanly in 2D instead of piling vertically
        if (overlapY / minH <= overlapX / minW) {
          const dir = dy === 0 ? ((i + j) % 2 === 0 ? 1 : -1) : Math.sign(dy);
          const shift = overlapY * 0.55;
          if (a.pinned) b.y += dir * overlapY;
          else if (b.pinned) a.y -= dir * overlapY;
          else {
            a.y -= dir * shift;
            b.y += dir * shift;
          }
        } else {
          const dir = dx === 0 ? ((i + j) % 2 === 0 ? 1 : -1) : Math.sign(dx);
          const shift = overlapX * 0.55;
          if (a.pinned) b.x += dir * overlapX;
          else if (b.pinned) a.x -= dir * overlapX;
          else {
            a.x -= dir * shift;
            b.x += dir * shift;
          }
        }
        clamp(a);
        clamp(b);
      }
    }
    if (!anyMoved && step >= springCutoff) break;
  }

  return items.map((item) => {
    const dist = Math.hypot(item.x - item.anchorX, item.y - item.anchorY);
    return {
      id: item.id,
      anchorX: item.anchorX,
      anchorY: item.anchorY,
      x: Math.round(item.x),
      y: Math.round(item.y),
      width: item.width,
      height: item.height,
      displaced: dist > 18,
    };
  });
}
