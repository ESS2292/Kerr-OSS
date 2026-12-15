// Heavy tabs and modals load strictly on demand (or on hover/focus intent) so initial boot never parses unused
// chunks into V8 heap and never pulls MausBot's 882 KB locale-en or 367 KB styles.css until actually needed.
import { lazy, memo, Suspense, useState, type ComponentProps, type ComponentType, type ReactNode } from "react";
import { StreamingReplyContext } from "@/state/live-reply";
import { ensureMausStyles, preloadMausStore } from "./LazyStoreHost";
import { ensureOrbsReady } from "./orbs";

type LazyOpts = { orbs?: boolean; mausStyles?: boolean };

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- any component shape; props are carried through below
function lazyChunk<C extends ComponentType<any>>(
  load: () => Promise<{ default: C }>,
  Fallback: ComponentType<ComponentProps<C>> = TabLoading,
  opts: LazyOpts = {},
) {
  let pending: Promise<{ default: C }> | null = null;
  // Once loaded, render directly so React Suspense never imposes a fallback delay on subsequent switches.
  let ready: C | null = null;
  const once = () => {
    pending ??= Promise.all([
      load(),
      opts.orbs ? ensureOrbsReady() : Promise.resolve(),
      opts.mausStyles ? ensureMausStyles() : Promise.resolve(),
    ]).then(([m]) => {
      ready = m.default;
      return m;
    });
    return pending;
  };
  const Lazy = lazy(once);
  function LazyTab(props: ComponentProps<C>) {
    const [Ready] = useState(() => ready);
    return Ready ? <Ready {...props} /> : <Suspense fallback={<Fallback {...props} />}><Lazy {...props} /></Suspense>;
  }
  LazyTab.preload = once;
  return LazyTab;
}

function TabLoading(): ReactNode {
  return (
    <div className="tab-loading" aria-busy="true" role="status">
      <span className="tab-loading-pill">Loading workspace…</span>
    </div>
  );
}

function PlainText({ text }: { text: string }): ReactNode {
  return <p className="md-plain">{text}</p>;
}

function EmptyFallback(): ReactNode {
  return null;
}

// The 3D Brain (three.js and bloom shaders) loads on demand; needs neither MausBot styles nor avatars.
export const Brain = lazyChunk(() => import("./Brain").then((m) => ({ default: m.Brain })));

// Markdown renderer (with KaTeX) uses Tailwind utility classes from MausBot's styles.css, loaded lazily alongside it.
const RawMarkdown = lazyChunk(
  () => import("@/components/ChatMarkdown").then((m) => ({ default: m.ChatMarkdown })),
  PlainText,
  { orbs: true, mausStyles: true },
);
export const Markdown = memo(function Markdown({ streaming = false, ...props }: ComponentProps<typeof RawMarkdown> & { streaming?: boolean }) {
  if (!streaming) return <RawMarkdown {...props} />;
  return (
    <StreamingReplyContext.Provider value={true}>
      <RawMarkdown {...props} />
    </StreamingReplyContext.Provider>
  );
});

export const AgentsTab = lazyChunk(
  () => import("./AgentsTab").then((m) => ({ default: m.AgentsTab })),
  TabLoading,
  { orbs: true, mausStyles: true },
);
export const ChatsTab = lazyChunk(
  () => import("./ChatsTab").then((m) => ({ default: m.ChatsTab })),
  TabLoading,
  { mausStyles: true },
);
export const AppSettings = lazyChunk(
  () => import("./AppSettings").then((m) => ({ default: m.AppSettings })),
  TabLoading,
  { orbs: true, mausStyles: true },
);
export const LazyCodeShell = lazyChunk(
  () => import("./CodeShell").then((m) => ({ default: m.CodeShell })),
  TabLoading,
);

// Heavy on-demand sheets & panels: stay completely out of the initial boot bundle until opened.
export const LazyWorkPanel = lazyChunk(
  () => import("./OpsPanels").then((m) => ({ default: m.WorkPanel })),
  EmptyFallback,
);
export const LazyMissionControl = lazyChunk(
  () => import("./FeatureViews").then((m) => ({ default: m.MissionControl })),
  EmptyFallback,
);
export const LazyDayRecap = lazyChunk(
  () => import("./FeatureViews").then((m) => ({ default: m.DayRecap })),
  EmptyFallback,
);
export const LazyWelcome = lazyChunk(
  () => import("./Welcome").then((m) => ({ default: m.Welcome })),
  EmptyFallback,
);
export const LazyVoiceDock = lazyChunk(
  () => import("./VoiceDock").then((m) => ({ default: m.VoiceDock })),
  EmptyFallback,
);
export const LazyOperatingBrief = lazyChunk(
  () => import("./OperatingBrief").then((m) => ({ default: m.OperatingBrief })),
  EmptyFallback,
);
export const LazyUsageEvidence = lazyChunk(
  () => import("./UsageEvidence").then((m) => ({ default: m.UsageEvidence })),
  EmptyFallback,
);
export const LazyPracticeWorkspace = lazyChunk(
  () => import("./PracticeWorkspace").then((m) => ({ default: m.PracticeWorkspace })),
  EmptyFallback,
);

/** Preload a specific tab chunk on pointer hover / keyboard focus (~10ms from localhost, 0 wasted idle RAM). */
export function preloadTab(tab: "brain" | "agents" | "chats" | "code" | "settings"): void {
  if (tab === "brain") void Brain.preload().catch(() => undefined);
  else if (tab === "agents") { preloadMausStore(); void AgentsTab.preload().catch(() => undefined); }
  else if (tab === "chats") void ChatsTab.preload().catch(() => undefined);
  else if (tab === "code") { void LazyCodeShell.preload().catch(() => undefined); void RawMarkdown.preload().catch(() => undefined); }
  else if (tab === "settings") { preloadMausStore(); void AppSettings.preload().catch(() => undefined); }
}

/** Kept for API compatibility: no longer dumps all 5 heavy tabs into V8 heap after boot. */
export function preloadTabs(): void {
  // Intentionally empty: tabs preload on hover/focus via preloadTab() to preserve ~60-100 MB of idle RAM.
}
