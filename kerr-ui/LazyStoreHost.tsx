// Lazy MausBot runtime boundary: loads MausBot's StoreProvider (245 KB), locale-en (882 KB), and styles.css (367 KB)
// ONLY when Kerr mounts Agents or Settings — keeping Brain, Code, Chats, QuickAsk, HUD, and Phone completely free of a
// second SSE stream, duplicate message heap, and 1.5+ MB of boot parsing.
import { lazy, Suspense, useEffect, type ReactNode } from "react";
import type { AppSettingsSection } from "@/state/store";
import { settingsRequest, type KerrSettingsPage } from "./app-settings-pages";

let mausStylesPromise: Promise<void> | null = null;
let mausStoreMounted = false;

/** Loads MausBot's classic stylesheet and active locale pack lazily, keeping styles BEFORE Kerr's own stylesheets. */
export function ensureMausStyles(): Promise<void> {
  if (mausStylesPromise) return mausStylesPromise;
  mausStylesPromise = Promise.all([
    import("@/styles.css"),
    import("@/lib/language-preference").then((m) => m.loadPageLanguage()).catch(() => undefined),
  ]).then(() => {
    if (typeof document === "undefined") return;
    const head = document.head;
    const kerrLink = head.querySelector('link[rel="stylesheet"][href*="kerr"]');
    if (!kerrLink) return;
    for (const link of Array.from(head.querySelectorAll('link[rel="stylesheet"][href*="styles"]'))) {
      if (link !== kerrLink && (kerrLink.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING)) {
        head.insertBefore(link, kerrLink);
      }
    }
  });
  return mausStylesPromise;
}

export function isMausStoreMounted(): boolean {
  return mausStoreMounted;
}

type InnerProps = {
  onOpenSettings: (page: KerrSettingsPage, anchor?: string) => void;
  children: ReactNode;
};

let loadedInner: React.ComponentType<InnerProps> | null = null;
let innerPromise: Promise<{ default: React.ComponentType<InnerProps> }> | null = null;

function loadStoreHost() {
  innerPromise ??= Promise.all([
    import("@/state/store"),
    import("@/state/store-select"),
    ensureMausStyles(),
  ]).then(([storeMod, selectMod]) => {
    const { StoreProvider } = storeMod;
    const { useStoreDispatch, useStoreSelector } = selectMod;

    function StoreBridge({ onOpenSettings }: { onOpenSettings: (page: KerrSettingsPage, anchor?: string) => void }) {
      const dispatch = useStoreDispatch();
      const settingsAsked = useStoreSelector((s) => (s.appSettingsOpen ? s.appSettingsSection : null));
      const appsAsked = useStoreSelector((s) => s.pluginsOpen);

      useEffect(() => {
        mausStoreMounted = true;
        return () => { mausStoreMounted = false; };
      }, []);

      useEffect(() => {
        if (!settingsAsked) return;
        const target = settingsRequest(settingsAsked as AppSettingsSection);
        onOpenSettings(target.page, target.anchor);
        dispatch({ type: "toggleAppSettings", open: false });
      }, [settingsAsked, dispatch, onOpenSettings]);

      useEffect(() => {
        if (!appsAsked) return;
        onOpenSettings("apps");
        dispatch({ type: "togglePlugins", open: false });
      }, [appsAsked, dispatch, onOpenSettings]);

      return null;
    }

    const Host: React.ComponentType<InnerProps> = ({ onOpenSettings, children }) => (
      <StoreProvider>
        <StoreBridge onOpenSettings={onOpenSettings} />
        {children}
      </StoreProvider>
    );
    loadedInner = Host;
    return { default: Host };
  });
  return innerPromise;
}

const LazyInner = lazy(loadStoreHost);

/** Pre-warms MausBot's store & styles when hovering the Agents or Settings nav buttons. */
export function preloadMausStore(): void {
  void loadStoreHost().catch(() => undefined);
}

/** Wraps Agents and Settings in a single on-demand StoreProvider. Unmounts cleanly when neither tab is active/warm. */
export function LazyStoreHost({ onOpenSettings, children }: InnerProps) {
  if (loadedInner) {
    const Ready = loadedInner;
    return <Ready onOpenSettings={onOpenSettings}>{children}</Ready>;
  }
  return (
    <Suspense fallback={<div className="tab-loading" aria-busy="true" />}>
      <LazyInner onOpenSettings={onOpenSettings}>{children}</LazyInner>
    </Suspense>
  );
}
