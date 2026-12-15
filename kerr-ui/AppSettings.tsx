// Kerr's app settings and connected apps as Kerr pages: a page list on the left, the chosen page on the right. Each
// settings page is MausBot's own working page (same hooks and saves) without the pop-up around it; Connect apps is
// MausBot's app directory laid flat into the page. Pages about a MausBot Cloud account, its billing or a team are left
// out: Kerr has no such account.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { revealAnchor } from "@/components/settings/SettingsWindow";
import { SettingsLook } from "@/components/SettingsPrimitives";
import { SettingsPageBody } from "@/components/settings/pages/SettingsPageBody";
import { useSettingsContext, useSettingsPlace } from "@/components/settings/settings-context";
import { pageById, visiblePages } from "@/components/settings/settings-index";
import { SettingsShellContext, type SettingsShell } from "@/components/settings/settings-shell";
import { pageLabel } from "@/components/settings/SettingsNav";
import { PluginsPanel } from "@/components/lazy-screens";
import { useKeyFocus } from "@/components/keys/key-focus";
import { useStoreDispatch, useStoreSelector } from "@/state/store-select";
import { TAKE_TOUR_EVENT } from "./UxMore";
import { LEFT_OUT, landingPage, type KerrSettingsPage } from "./app-settings-pages";
import { EnginesPage } from "./EnginesPage";
import { DirectConnections } from "./DirectConnections";
import { PhoneConnectCard } from "./PhoneConnectCard";
import { UpstreamUpgradesCard } from "./UpstreamUpgradesCard";
import { LookTab } from "./LookTab";
import { Skeleton } from "./EmptyState";
import { useElasticPill } from "./motion";
import { getPerfSnapshot, subscribePerf, trimMemoryNow } from "./perf-health";

function PerfHealthCard() {
  const [snap, setSnap] = useState(getPerfSnapshot);
  const [trimmed, setTrimmed] = useState(false);
  useEffect(() => {
    const sync = () => setSnap(getPerfSnapshot());
    const off = subscribePerf(sync);
    const timer = window.setInterval(() => { if (!document.hidden) sync(); }, 3_000);
    return () => { off(); window.clearInterval(timer); };
  }, []);
  const gpuLabel = snap.brainGpu === "hibernated" ? "Hibernated (0 MB)" : snap.brainGpu === "active" ? "Active 3D" : snap.brainGpu === "2d" ? "2D mode" : "Unmounted";
  return (
    <div className="kerr-perf-card">
      <div className="kerr-perf-head">
        <div>
          <strong>Memory &amp; Speed</strong>
          <small className="quiet">Live renderer footprint — off-tab WebGL and idle tabs hibernate automatically.</small>
        </div>
        <button
          type="button"
          className="ghost small"
          onClick={() => {
            setSnap(trimMemoryNow());
            setTrimmed(true);
            window.setTimeout(() => setTrimmed(false), 1_800);
          }}
        >
          {trimmed ? "Trimmed" : "Trim memory now"}
        </button>
      </div>
      <div className="kerr-perf-grid">
        <span><small>JS Heap</small><b>{snap.jsHeapUsedMb !== null ? `${snap.jsHeapUsedMb} MB` : "—"}</b></span>
        <span><small>Live SSE</small><b>{snap.sseStreams}</b></span>
        <span><small>3D Brain GPU</small><b>{gpuLabel}</b></span>
        <span><small>Warm Tabs</small><b>{snap.warmTabs.length || 1}</b></span>
        <span><small>Warm Threads</small><b>{snap.warmThreads} / 10</b></span>
      </div>
    </div>
  );
}

/** The settings list in a few named groups instead of one long run; a page Kerr adds later lands under App. */
const NAV_GROUPS: { label: string; ids: readonly string[] }[] = [
  { label: "Accounts and AI", ids: ["ai", "engines", "usage"] },
  { label: "Agents", ids: ["bots"] },
  { label: "Devices", ids: ["overview", "devices", "desktops"] },
  { label: "Apps", ids: ["apps"] },
  { label: "Privacy and data", ids: ["privacy", "vault", "data", "transfer"] },
  { label: "Appearance", ids: ["appearance"] },
  { label: "Advanced", ids: ["app", "general", "features"] },
];

export function navGroups(pageIds: readonly string[], apps: boolean, engines: boolean): { label: string; items: string[] }[] {
  const present = new Set([...pageIds, ...(apps ? ["apps"] : []), ...(engines ? ["engines"] : [])]);
  const placed = new Set(NAV_GROUPS.flatMap((group) => group.ids));
  const groups = NAV_GROUPS.map((group) => ({ label: group.label, items: group.ids.filter((id) => present.has(id)) }));
  const rest = pageIds.filter((id) => !placed.has(id));
  if (rest.length) groups[groups.length - 1]!.items.push(...rest);
  return groups.filter((group) => group.items.length);
}

export function AppSettings({ page, anchor: asked = null, onPage }: { page: KerrSettingsPage; anchor?: string | null; onPage: (page: KerrSettingsPage, anchor?: string) => void }) {
  const base = useSettingsContext();
  // Kerr has no Simple mode: every page that applies here shows.
  const ctx = useMemo(() => ({ ...base, advanced: true }), [base]);
  const place = useSettingsPlace();
  const config = useStoreSelector((s) => s.config);
  const sharedTour = useStoreSelector((s) => s.tourOpen);
  const dispatch = useStoreDispatch();
  useEffect(() => {
    if (!sharedTour) return;
    dispatch({ type: "toggleTour", open: false });
    window.dispatchEvent(new Event(TAKE_TOUR_EVENT));
  }, [sharedTour, dispatch]);
  const keyFocus = useKeyFocus();
  const [anchor, setAnchor] = useState<string | null>(asked);
  const [query, setQuery] = useState("");
  useEffect(() => setAnchor(asked), [asked, page]);
  const pageRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      if (anchor === "ai-keys" && keyFocus?.row) return;
      if (anchor) revealAnchor(pageRef.current, anchor);
      else if (pageRef.current) pageRef.current.scrollTop = 0;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [anchor, page, keyFocus]);
  const [headerAction, setHeaderAction] = useState<ReactNode | null>(null);
  const pages = visiblePages(ctx).filter((p) => !LEFT_OUT.includes(p.id));
  const resolved = landingPage(page, pages.map((p) => p.id));
  const current = resolved === "home" ? pages[0]?.id ?? "overview" : resolved;
  const needle = query.trim().toLowerCase();
  const shownPages = pages.filter((p) => !needle || pageLabel(p, place, ctx.desktop).toLowerCase().includes(needle));
  const showApps = !needle || "connect apps".includes(needle);
  const showEngines = !needle || "engines and billing".includes(needle);
  const shell: SettingsShell = {
    ctx, place, page: current === "apps" || current === "engines" ? "overview" : current, anchor,
    go: (next, nextAnchor) => { setAnchor(nextAnchor ?? null); onPage(next, nextAnchor); },
    narrow: false, setSub: () => undefined, setHeaderAction,
  };
  // The app directory is built as a pop-up that traps Tab. Laid flat in a page, Tab belongs to the page: catch it first
  // so the directory's window listener never sees it (the browser's own Tab still moves focus). Its Escape only asks to
  // close the pop-up, which Kerr ignores here.
  useEffect(() => {
    if (current !== "apps") return;
    const keep = (event: KeyboardEvent) => { if (event.key === "Tab") event.stopImmediatePropagation(); };
    window.addEventListener("keydown", keep, true);
    return () => window.removeEventListener("keydown", keep, true);
  }, [current]);
  const own = current === "apps" || current === "engines";
  const title = current === "apps" ? "Connect apps" : current === "engines" ? "Engines and billing" : pageLabel(pageById(current), place, ctx.desktop);
  const navRail = useElasticPill<HTMLElement>(current, { selector: '[aria-current="page"]' });

  return (
    <section className="agent-settings app-settings" aria-label="Kerr settings">
      <nav ref={navRail.containerRef} className="settings-nav elastic-host elastic-vertical" aria-label="Settings pages">
        <i ref={navRail.pillRef} className="elastic-pill" aria-hidden />
        <input className="settings-search" type="search" placeholder="Search settings" aria-label="Search settings" value={query} onChange={(e) => setQuery(e.target.value)} />
        {navGroups(shownPages.map((p) => p.id), showApps, showEngines).map((group) => (
          <div key={group.label} className="settings-nav-group" role="group" aria-label={group.label}>
            <p className="settings-nav-heading" aria-hidden>{group.label}</p>
            {group.items.map((id) => {
              const own = id === "apps" ? "Connect apps" : id === "engines" ? "Engines and billing" : null;
              const p = own ? null : shownPages.find((candidate) => candidate.id === id);
              return (
                <button key={id} className={id === current ? "on" : ""} aria-current={id === current ? "page" : undefined}
                  onClick={() => { setAnchor(null); onPage(id as KerrSettingsPage); }}>
                  {own ?? (p ? pageLabel(p, place, ctx.desktop) : id)}
                </button>
              );
            })}
          </div>
        ))}
        {!shownPages.length && !showApps && !showEngines && <p className="quiet">No settings match.</p>}
      </nav>
      <div className="settings-page" ref={pageRef} data-settings-scroll>
        <div className="settings-title"><h2>{title}</h2>{!own && headerAction}</div>
        {current === "apps" ? (
          <div key="apps" className="kerr-apps-page choreo-reveal" data-settings-page-body="apps"><PluginsPanel /></div>
        ) : current === "engines" ? (
          <div key="engines" className="choreo-reveal" data-settings-page-body="engines"><EnginesPage /></div>
        ) : (
          <SettingsLook.Provider value={true}>
            <SettingsShellContext.Provider value={shell}>
              <div key={current} className="settings-body choreo-reveal flex flex-col gap-6" data-settings-look="simple" data-settings-page-body={current}>
                {current === "ai" && <DirectConnections />}
                {current === "devices" && <PhoneConnectCard />}
                {current === "app" && (
                  <>
                    <PerfHealthCard />
                    {config?.features?.upstreamUpgrades === true && <UpstreamUpgradesCard onOpenEngines={() => onPage("engines")} />}
                  </>
                )}
                {current === "appearance" && <div className="settings-appearance-kerr"><LookTab /></div>}
                {config === null ? <Skeleton label="Loading settings" block lines={4} /> : <SettingsPageBody page={current} />}
              </div>
            </SettingsShellContext.Provider>
          </SettingsLook.Provider>
        )}
      </div>
    </section>
  );
}
