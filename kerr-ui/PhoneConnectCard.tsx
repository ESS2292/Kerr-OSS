// Settings › Devices, top of the page: zero-account Kerr Phone Connect.
// Starts Kerr's bundled cloudflared HTTPS quick tunnel, mints a single-use pairing code,
// renders a scannable QR code straight to /kerr.html#phone, and lets you revoke paired devices.
import { useCallback, useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { Check, Copy, RefreshCw, ShieldCheck, Smartphone, Trash2, WifiOff } from "lucide-react";

interface LocalPhoneHint {
  kind: "tailscale" | "lan";
  url: string;
  label: string;
}

interface PhoneBridgeStatus {
  state: "stopped" | "starting" | "live" | "error";
  mode?: "quick" | "named";
  url: string | null;
  startedAt: number | null;
  error: string | null;
  hasCloudflared: boolean;
  autoStart?: boolean;
  hasNamedToken?: boolean;
  namedUrl?: string | null;
  localUrls: LocalPhoneHint[];
}

interface PairingInfo {
  id: string;
  code: string;
  expiresAt: number;
}

interface PairedSession {
  id: string;
  label: string;
  scopes: string[];
  createdAt: number;
  lastSeenAt: number;
  platform?: string;
}

const PAIRING_TTL_MS = 10 * 60_000;

function formatRemaining(ms: number): string {
  const secs = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return m > 0 ? `${m}m ${String(s).padStart(2, "0")}s` : `${s}s`;
}

function formatAgo(at: number): string {
  if (!at) return "never";
  const diff = Math.max(0, Date.now() - at);
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { "content-type": "application/json", ...init?.headers },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(typeof data?.error === "string" ? data.error : `${res.status} ${res.statusText}`);
  }
  return data as T;
}

export function PhoneConnectCard() {
  const [status, setStatus] = useState<PhoneBridgeStatus | null>(null);
  const [pairing, setPairing] = useState<PairingInfo | null>(null);
  const [sessions, setSessions] = useState<PairedSession[]>([]);
  const [busy, setBusy] = useState<"start" | "code" | "stop" | string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [namedUrlDraft, setNamedUrlDraft] = useState("");
  const [namedTokenDraft, setNamedTokenDraft] = useState("");
  const [configMsg, setConfigMsg] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    try {
      const s = await jsonFetch<PhoneBridgeStatus>("/api/kerr/phone/status");
      setStatus(s);
      setNamedUrlDraft((cur) => cur || s.namedUrl || "");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const loadSessions = useCallback(async () => {
    try {
      const data = await jsonFetch<{ sessions: PairedSession[] }>("/api/auth/sessions");
      setSessions(Array.isArray(data.sessions) ? data.sessions : []);
    } catch { /* non-fatal */ }
  }, []);

  useEffect(() => {
    void loadStatus();
    void loadSessions();
  }, [loadStatus, loadSessions]);

  // Live countdown + auto-refresh paired sessions while a QR code is displayed (paused when hidden).
  useEffect(() => {
    if (!pairing) return;
    const onVis = () => {
      if (document.hidden) return;
      setNow(Date.now());
      void loadSessions();
    };
    const tick = window.setInterval(() => { if (!document.hidden) setNow(Date.now()); }, 1000);
    const poll = window.setInterval(() => { if (!document.hidden) void loadSessions(); }, 4000);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.clearInterval(tick);
      window.clearInterval(poll);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [pairing, loadSessions]);

  const mintCode = useCallback(async () => {
    const opened = await jsonFetch<{ id: string; code: string; expiresAt: number }>("/api/auth/pairing", {
      method: "POST",
      body: JSON.stringify({ label: "Phone", scopes: ["admin", "client"], ttlMs: PAIRING_TTL_MS }),
    });
    setPairing({ id: opened.id, code: opened.code, expiresAt: opened.expiresAt });
    setNow(Date.now());
  }, []);

  const startAndPair = async () => {
    setBusy("start");
    setError(null);
    try {
      const next = await jsonFetch<PhoneBridgeStatus>("/api/kerr/phone/start", { method: "POST", body: "{}" });
      setStatus(next);
      if (next.state === "live") {
        await mintCode();
        await loadSessions();
      } else if (next.error) {
        setError(next.error);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      void loadStatus();
    } finally {
      setBusy(null);
    }
  };

  const refreshCode = async () => {
    setBusy("code");
    setError(null);
    try {
      await mintCode();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const stopTunnel = async () => {
    setBusy("stop");
    setError(null);
    try {
      const next = await jsonFetch<PhoneBridgeStatus>("/api/kerr/phone/stop", { method: "POST", body: "{}" });
      setStatus(next);
      setPairing(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const revoke = async (id: string) => {
    setBusy(id);
    setError(null);
    try {
      await jsonFetch(`/api/auth/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
      await loadSessions();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const toggleAutoStart = async (nextVal: boolean) => {
    setBusy("config");
    setError(null);
    setConfigMsg(null);
    try {
      const next = await jsonFetch<PhoneBridgeStatus>("/api/kerr/phone/config", {
        method: "PATCH",
        body: JSON.stringify({ autoStart: nextVal }),
      });
      setStatus(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const saveNamedTunnel = async (clear = false) => {
    setBusy("config");
    setError(null);
    setConfigMsg(null);
    try {
      const payload = clear
        ? { namedToken: "", namedUrl: "" }
        : { namedUrl: namedUrlDraft.trim(), ...(namedTokenDraft.trim() ? { namedToken: namedTokenDraft.trim() } : {}) };
      const next = await jsonFetch<PhoneBridgeStatus>("/api/kerr/phone/config", {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
      setStatus(next);
      setNamedTokenDraft("");
      if (clear) setNamedUrlDraft("");
      setConfigMsg(clear ? "Switched back to zero-account quick tunnel." : "Saved permanent tunnel. Click Turn off → Connect phone to use it.");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const isLive = status?.state === "live" && Boolean(status.url);
  const codeRemaining = pairing ? pairing.expiresAt - now : 0;
  const codeValid = Boolean(pairing && codeRemaining > 0);
  const phoneUrl = isLive && status?.url
    ? codeValid && pairing
      ? `${status.url}/kerr.html#phone&code=${encodeURIComponent(pairing.code)}`
      : `${status.url}/kerr.html#phone`
    : null;

  const copyLink = async () => {
    if (!phoneUrl) return;
    try {
      await navigator.clipboard.writeText(phoneUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch { /* clipboard unavailable */ }
  };

  return (
    <section className="direct-card kerr-phone-card" data-settings-anchor="phones" aria-label="Connect your phone">
      <header>
        <span className={`direct-light${isLive ? " on" : status?.state === "starting" ? " warn" : ""}`} aria-hidden />
        <div>
          <h3><Smartphone size={16} aria-hidden className="kerr-inline-ico" /> Connect your phone</h3>
          <p className="quiet">
            {isLive
              ? "Encrypted HTTPS tunnel is live. Scan with your iPhone or Android camera — works on Wi-Fi or 5G, no account needed."
              : status?.state === "starting"
                ? "Starting encrypted HTTPS tunnel to this computer…"
                : "Control Kerr, reply to agents, run Chats & Routines, and approve asks from your phone browser."}
          </p>
        </div>
        <div className="direct-actions">
          {!isLive ? (
            <button className="primary" disabled={busy !== null} onClick={() => void startAndPair()}>
              {busy === "start" ? "Starting tunnel…" : "Connect phone"}
            </button>
          ) : (
            <>
              <button disabled={busy !== null} onClick={() => void refreshCode()}>
                <RefreshCw size={13} aria-hidden /> {busy === "code" ? "Generating…" : "New QR code"}
              </button>
              <button disabled={busy !== null} onClick={() => void stopTunnel()}>
                <WifiOff size={13} aria-hidden /> {busy === "stop" ? "Stopping…" : "Turn off"}
              </button>
            </>
          )}
        </div>
      </header>

      {error && <p className="error" role="alert">{error}</p>}

      {isLive && phoneUrl && (
        <div className="kerr-phone-qr-grid">
          <div className="kerr-qr-frame" aria-label="QR code to open Kerr on your phone">
            <QRCodeSVG value={phoneUrl} size={172} level="M" bgColor="#ffffff" fgColor="#060708" includeMargin />
          </div>
          <div className="kerr-phone-qr-meta">
            <div className="kerr-phone-steps">
              <p><strong>1.</strong> Point your phone camera at this QR code and tap the link.</p>
              <p><strong>2.</strong> Kerr pairs automatically with a single-use encrypted session cookie.</p>
              <p><strong>3.</strong> Optional: tap <em>Share › Add to Home Screen</em> for an app-like experience.</p>
            </div>
            <div className="kerr-phone-code-row">
              {codeValid && pairing ? (
                <>
                  <span className="quiet">One-time code</span>
                  <code className="kerr-phone-code">{pairing.code}</code>
                  <span className="quiet">expires in {formatRemaining(codeRemaining)}</span>
                </>
              ) : (
                <>
                  <span className="quiet">Pairing code expired or not minted yet.</span>
                  <button disabled={busy !== null} onClick={() => void refreshCode()}>Generate code</button>
                </>
              )}
            </div>
            <div className="kerr-phone-url-row">
              <code className="kerr-phone-url" title={phoneUrl}>{status.url}/kerr.html#phone</code>
              <button onClick={() => void copyLink()}>
                {copied ? <><Check size={13} aria-hidden /> Copied</> : <><Copy size={13} aria-hidden /> Copy link</>}
              </button>
            </div>
            <p className="quiet kerr-phone-sec">
              <ShieldCheck size={13} aria-hidden /> Fail-closed auth: nobody can access Kerr without scanning an active code. Risky approvals stay locked to this PC.
            </p>
          </div>
        </div>
      )}

      {!isLive && status && !status.hasCloudflared && (
        <p className="error">Bundled cloudflared binary was not found. Reinstall Kerr or put cloudflared on your PATH.</p>
      )}

      {status && (
        <div className="kerr-phone-persist">
          <label className="kerr-phone-check">
            <input
              type="checkbox"
              checked={status.autoStart === true}
              disabled={busy !== null}
              onChange={(e) => void toggleAutoStart(e.target.checked)}
            />
            <span>Auto-start phone tunnel whenever Kerr launches</span>
          </label>
          <details className="kerr-phone-local">
            <summary className="quiet">
              Permanent HTTPS URL (optional Cloudflare Tunnel token){status.hasNamedToken && status.namedUrl ? ` · Active (${status.namedUrl})` : ""}
            </summary>
            <div className="kerr-phone-named-form">
              <p className="quiet">Optional: keep the exact same Home Screen PWA URL across PC restarts using a free Cloudflare Zero Trust tunnel pointing to <code>http://127.0.0.1:8799</code>.</p>
              <input
                value={namedUrlDraft}
                onChange={(e) => setNamedUrlDraft(e.target.value)}
                placeholder="https://kerr.yourdomain.com"
                aria-label="Permanent tunnel HTTPS URL"
              />
              <input
                type="password"
                value={namedTokenDraft}
                onChange={(e) => setNamedTokenDraft(e.target.value)}
                placeholder={status.hasNamedToken ? "Tunnel token saved (paste new token to replace)" : "Paste Cloudflare tunnel token"}
                aria-label="Cloudflare tunnel token"
              />
              <div className="direct-actions">
                <button className="primary" disabled={busy !== null || !namedUrlDraft.trim()} onClick={() => void saveNamedTunnel(false)}>Save permanent tunnel</button>
                {status.hasNamedToken && (
                  <button disabled={busy !== null} onClick={() => void saveNamedTunnel(true)}>Use quick tunnel</button>
                )}
              </div>
              {configMsg && <p className="quiet">{configMsg}</p>}
            </div>
          </details>
        </div>
      )}

      <div className="kerr-phone-sessions">
        <div className="kerr-phone-sessions-head">
          <strong>Paired devices ({sessions.length})</strong>
          <button onClick={() => void loadSessions()} disabled={busy !== null}>Refresh</button>
        </div>
        {sessions.length === 0 ? (
          <p className="quiet">No phones or remote browsers are paired yet.</p>
        ) : (
          <ul className="direct-models">
            {sessions.map((s) => (
              <li key={s.id}>
                <div className="direct-model">
                  <strong>{s.label || "Paired device"}</strong>
                  <span className="quiet">Last seen {formatAgo(s.lastSeenAt)}</span>
                  <span className="direct-tag">{s.scopes.includes("admin") ? "full access" : "chat"}</span>
                </div>
                <div className="direct-actions">
                  <button disabled={busy === s.id} onClick={() => void revoke(s.id)} title="Sign this device out immediately">
                    <Trash2 size={13} aria-hidden /> {busy === s.id ? "Revoking…" : "Revoke"}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {status && status.localUrls.length > 0 && (
        <details className="kerr-phone-local">
          <summary className="quiet">Direct Tailscale / Wi-Fi addresses (no tunnel needed on same network)</summary>
          <ul>
            {status.localUrls.map((h) => (
              <li key={h.url}>
                <span>{h.label}</span>
                <code>{h.url}</code>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
