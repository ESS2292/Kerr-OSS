import { lazy, StrictMode, Suspense, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { DesktopCapabilitiesProvider } from "@/components/DesktopCapabilities";
import { ErrorBoundary } from "./ErrorBoundary";
import { parsePhoneHash } from "./phone-auth";
import { setAgentWording } from "@/lib/agent-words";
// Kerr's own stylesheets load immediately. MausBot's 367 KB styles.css loads lazily inside LazyStoreHost / Markdown
// (inserted before Kerr's stylesheet in <head>) so Brain, Code, QuickAsk, HUD, and Phone boot with zero classic bloat.
import "./maus-skin.css";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
// Kerr's display face: wide, instrument-cluster letterforms for greetings and big numbers. Geist stays for everything else.
import "@fontsource-variable/unbounded";
import "./kerr.css";
import "./kerr-luxe.css";
import "./kerr-v2.css";
import "./kerr-signature.css";
// The finish layer decides the look: themes (Noir by default), tokens, materials, motion.
import "./kerr-noir.css";
import "./kerr-features.css";
import "./kerr-agents.css";
import "./kerr-craft.css";
import "./kerr-studio.css";
// The public-launch consistency pass; last, so it settles what it touches.
import "./kerr-polish.css";
import "./kerr-features-next.css";
import "./kerr-agents-3d.css";
import "./kerr-chats-views.css";
import "./kerr-code-views.css";
import "./founderos.css";
import { applyTheme } from "./look";

// Sub-windows (#quick-ask, #hud, #panel=, #phone, #approvals) lazy-load ONLY their own lightweight shell without
// pulling App.tsx, MausBot's StoreProvider, duplicate SSE streams, or 882 KB locale-en.
const App = lazy(() => import("./App").then((m) => ({ default: m.App })));
const PhoneApp = lazy(() => import("./PhoneApp").then((m) => ({ default: m.PhoneApp })));
const PhoneApprovals = lazy(() => import("./PhoneApprovals").then((m) => ({ default: m.PhoneApprovals })));
const QuickAsk = lazy(() => import("./QuickAsk").then((m) => ({ default: m.QuickAsk })));
const Hud = lazy(() => import("./Hud").then((m) => ({ default: m.Hud })));
const Popout = lazy(() => import("./Hud").then((m) => ({ default: m.Popout })));

// MausBot's screens draw from its dark skin, recoloured to Kerr's palette in maus-skin.css.
document.documentElement.dataset.skin = "midnight";
document.documentElement.classList.add("kerr", "dark");
applyTheme();

// In the desktop app on Windows 11 22H2 or later the window sits on Mica (electron/main.mjs): draw the chrome translucent
// so the material shows. Chromium reports Windows 11 22H2 as platform version 15 and later. A browser tab stays opaque.
const brands = (navigator as Navigator & { userAgentData?: { platform: string; getHighEntropyValues: (hints: string[]) => Promise<{ platformVersion?: string }> } }).userAgentData;
if (window.ogb && brands?.platform === "Windows" && location.hash !== "#quick-ask") {
  void brands.getHighEntropyValues(["platformVersion"]).then(({ platformVersion }) => {
    if (Number((platformVersion ?? "0").split(".")[0]) >= 15) document.documentElement.classList.add("mica");
  }, () => undefined);
}

// Reused MausBot screens say agent where MausBot says bot.
setAgentWording(true);

// Bounded client-side error diagnostic ring buffer (0 timers, max 20 entries).
const clientErrors: { at: number; kind: string; message: string }[] = [];
function pushClientError(kind: string, message: string): void {
  clientErrors.unshift({ at: Date.now(), kind, message: message.slice(0, 260) });
  if (clientErrors.length > 20) clientErrors.length = 20;
  (window as unknown as { __kerrClientErrors?: typeof clientErrors }).__kerrClientErrors = clientErrors;
}
window.addEventListener("error", (e) => pushClientError("error", e.message || String(e.error ?? "Window error")));
window.addEventListener("unhandledrejection", (e) => pushClientError("unhandledrejection", e.reason instanceof Error ? e.reason.message : String(e.reason ?? "Unhandled rejection")));

function Entry() {
  const [hash, setHash] = useState(() => location.hash);
  useEffect(() => {
    const onHash = () => setHash(location.hash);
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  if (parsePhoneHash(hash).isPhone) return <PhoneApp />;
  if (hash === "#approvals") return <PhoneApprovals />;
  if (hash === "#quick-ask") return <QuickAsk />;
  if (hash === "#hud") return <Hud />;
  if (hash.startsWith("#panel=")) return <Popout />;
  return <App />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary label="Kerr">
      <DesktopCapabilitiesProvider>
        <Suspense fallback={<div className="tab-loading" aria-busy="true" />}>
          <Entry />
        </Suspense>
      </DesktopCapabilitiesProvider>
    </ErrorBoundary>
  </StrictMode>,
);
