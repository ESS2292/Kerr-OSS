// GitHub connection for pull requests (Settings › Engines and billing). Uses the server's GitHub sign-in: a device code typed on github.com;
// the token stays on the server. Kerr fetches GitHub's own CLI for this the first time if it is missing.
import { useEffect, useState } from "react";

type Status = { state: "signed-out" | "installing" | "signing-in" | "signed-in" | "invalid"; login?: string; code?: string; verificationUrl?: string; reason?: string; last?: { reason?: string } };

export function GithubConnect() {
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  const read = () => fetch("/api/github/sign-in").then((r) => r.json()).then((s: Status) => setStatus(s), (e: Error) => setError(e.message));
  useEffect(() => { void read(); }, []);
  useEffect(() => {
    if (status?.state !== "installing" && status?.state !== "signing-in") return;
    const pull = () => { if (!document.hidden) void read(); };
    const onVis = () => { if (!document.hidden) void read(); };
    const t = setInterval(pull, 2000);
    document.addEventListener("visibilitychange", onVis);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", onVis); };
  }, [status?.state]);

  const start = async () => {
    setError(null);
    try {
      const res = await fetch("/api/github/sign-in/start", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error ?? `${res.status}`);
      setStatus(body as Status);
    } catch (e) { setError((e as Error).message); }
  };

  if (!status) return <p className="quiet">{error ?? "Checking GitHub"}</p>;
  return (
    <div className="github-connect">
      {status.state === "signed-in" && <p>Connected as <strong>{status.login}</strong>. Open PR in the Code tab uses this account.</p>}
      {status.state === "signing-in" && (
        <p>Enter <code className="device-code">{status.code}</code> at <a href={status.verificationUrl} target="_blank" rel="noreferrer">{status.verificationUrl}</a>. This page updates when you are done.</p>
      )}
      {status.state === "installing" && <p className="quiet">Getting GitHub's sign-in tool ready</p>}
      {(status.state === "signed-out" || status.state === "invalid") && (
        <>
          <p className="quiet">{status.state === "invalid" ? status.reason : "Connect GitHub so the Code tab can open pull requests and show their checks. Commit and push work without it."}</p>
          {status.last?.reason && <p className="quiet">{status.last.reason}</p>}
          <button className="primary" onClick={() => void start()}>Connect GitHub</button>
        </>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
