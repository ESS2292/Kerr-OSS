// Wave C3 Proposals 37 & 38 shared pure helpers:
// - 37: Plain-language data-only workspace layout previews per screen size (zero executable extensions).
// - 38: Focus bookmark save/restore across interruptions + quiet-mode notification batching keeping urgent failures visible.

export type ScreenSizeBucket = "narrow" | "standard" | "wide" | "phone";

export interface WorkspaceLayoutPane {
  id: "draft" | "sources" | "chat" | "code" | "brain" | "review";
  slot: "left" | "right" | "main" | "hidden";
  widthPercent?: number;
}

export interface WorkspaceLayoutSpec {
  screenSize: ScreenSizeBucket;
  description: string;
  panes: WorkspaceLayoutPane[];
  zoom: number;
  reducedMotion: boolean;
  /** Security invariant: layouts are strictly data-only, never executable code/extensions. */
  executable: false;
  previewOnly: boolean;
  updatedAt: number;
}

export const DEFAULT_LAYOUT = (screenSize: ScreenSizeBucket, now = Date.now()): WorkspaceLayoutSpec => ({
  screenSize,
  description: "Default balanced layout",
  panes: [
    { id: "chat", slot: "main", widthPercent: 100 },
    { id: "brain", slot: screenSize === "wide" ? "right" : "hidden" },
  ],
  zoom: 1,
  reducedMotion: false,
  executable: false,
  previewOnly: false,
  updatedAt: now,
});

/**
 * Proposal 37: Turns plain language (e.g. "show the draft beside its sources",
 * "draft left evidence right brain hidden") into a data-only layout preview.
 */
export function describeLayoutFromText(
  text: string,
  screenSize: ScreenSizeBucket = "standard",
  options: { zoom?: number; reducedMotion?: boolean; now?: number } = {},
): WorkspaceLayoutSpec {
  const lower = text.trim().toLowerCase();
  const now = options.now ?? Date.now();
  const panes: WorkspaceLayoutPane[] = [];

  const wantsDraft = /\b(?:draft|document|editor|report)\b/.test(lower);
  const wantsSources = /\b(?:sources?|evidence|citations?|references?)\b/.test(lower);
  const wantsCode = /\b(?:code|diff|files?|terminal)\b/.test(lower);
  const hideBrain = /\b(?:hide\s+brain|brain\s+hidden|no\s+brain|without\s+brain)\b/.test(lower) || screenSize === "narrow" || screenSize === "phone";

  if (wantsDraft && wantsSources) {
    panes.push({ id: "draft", slot: "left", widthPercent: 50 });
    panes.push({ id: "sources", slot: "right", widthPercent: 50 });
  } else if (wantsCode && wantsSources) {
    panes.push({ id: "code", slot: "left", widthPercent: 55 });
    panes.push({ id: "sources", slot: "right", widthPercent: 45 });
  } else if (wantsDraft) {
    panes.push({ id: "draft", slot: "main", widthPercent: 100 });
  } else if (wantsCode) {
    panes.push({ id: "code", slot: "main", widthPercent: 100 });
  } else {
    panes.push({ id: "chat", slot: "main", widthPercent: 100 });
  }

  panes.push({ id: "brain", slot: hideBrain ? "hidden" : "right" });

  return {
    screenSize,
    description: text.trim() || "Default balanced layout",
    panes,
    zoom: typeof options.zoom === "number" && Number.isFinite(options.zoom) ? Math.min(2, Math.max(0.75, options.zoom)) : 1,
    reducedMotion: options.reducedMotion === true,
    executable: false,
    previewOnly: true,
    updatedAt: now,
  };
}

export interface FocusBookmark {
  id: string;
  view: string;
  controlId: string;
  selectionStart: number;
  selectionEnd: number;
  scrollTop: number;
  savedAt: number;
}

export interface WorkspaceNotification {
  id: string;
  priority: "low" | "normal" | "urgent-failure";
  title: string;
  detail?: string;
  at: number;
}

/** Proposal 38: Batches low-priority updates during quiet mode while keeping urgent failures immediately visible. */
export function partitionWorkspaceNotifications(
  items: readonly WorkspaceNotification[],
  quietMode: boolean,
): { visibleNow: WorkspaceNotification[]; batched: WorkspaceNotification[] } {
  if (!quietMode) return { visibleNow: [...items], batched: [] };
  const visibleNow: WorkspaceNotification[] = [];
  const batched: WorkspaceNotification[] = [];
  for (const item of items) {
    if (item.priority === "urgent-failure") visibleNow.push(item);
    else batched.push(item);
  }
  return { visibleNow, batched };
}
