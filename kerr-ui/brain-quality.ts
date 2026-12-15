// Adaptive quality for the Brain: watches frame times and steps the scene down when the machine can't keep up.
// It only steps down, never back up, so the look never flickers between levels mid-session.
// Slow frames alone are not enough: Windows and Chromium cap a window that is unfocused, partly covered or on battery at
// 30 fps, which looks slow but costs nothing. When the time spent drawing each frame is known, the scene only steps down
// if that work is heavy too, so a capped window keeps the sharp, full-quality brain.
import type { BrainQuality } from "./brain-scene";

const WINDOW = 90;
const SLOW_MS = 26;
const HEAVY_WORK_MS = 9;

const median = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]!;

export class QualityGovernor {
  level: BrainQuality = 2;
  private frames: number[] = [];
  private work: number[] = [];

  constructor(private readonly apply: (level: BrainQuality) => void) {}

  /** Feed the time since the last frame and, when known, the time spent drawing it, in ms. Uses the median of each
   *  window so one long frame can't trigger a drop. */
  sample(ms: number, workMs?: number): void {
    if (this.level === 0) return;
    this.frames.push(ms);
    if (workMs !== undefined) this.work.push(workMs);
    if (this.frames.length < WINDOW) return;
    const slow = median(this.frames) > SLOW_MS;
    const heavy = this.work.length < WINDOW / 2 || median(this.work) > HEAVY_WORK_MS;
    this.frames = [];
    this.work = [];
    if (!slow || !heavy) return;
    this.level = (this.level - 1) as BrainQuality;
    this.apply(this.level);
  }
}
