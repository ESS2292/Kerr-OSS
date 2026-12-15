// Usage, as in the Claude Code desktop app's usage panel: the context window, what the session spent by token kind, cost,
// tool calls and timing, from the usage ledger. Export writes the session as Markdown.
import { useEffect, useState } from "react";
import type { Row, Session } from "./client";
import { downloadText, exportMarkdown, exportName } from "./session-export";
import { Gauge } from "./Gauge";

export type ThreadUsage = {
  input: number; output: number; cachedInput: number; cacheWrite: number; reasoning: number; cost: number; unpriced: number;
  tools: number; toolErrors: number; models: string[]; first: string | null; last: string | null;
  turns: { turnId: string; model: string; seconds: number; output: number; tokensPerSecond: number | null }[];
};

const MAX_USAGE_CACHE = 24;
const usageCache = new Map<string, ThreadUsage>();

function rememberUsage(key: string, value: ThreadUsage): void {
  usageCache.delete(key);
  usageCache.set(key, value);
  if (usageCache.size > MAX_USAGE_CACHE) usageCache.delete(usageCache.keys().next().value!);
}

export function useThreadUsage(threadId: string, refreshKey: number | null): ThreadUsage | null {
  const key = refreshKey !== null ? `${threadId}\0${refreshKey}` : null;
  const [usage, setUsage] = useState<ThreadUsage | null>(() => (key ? usageCache.get(key) ?? null : null));
  useEffect(() => {
    if (refreshKey === null) return;
    if (refreshKey === 0) { setUsage(null); return; }
    const k = `${threadId}\0${refreshKey}`;
    const cached = usageCache.get(k);
    if (cached) { setUsage(cached); return; }
    let gone = false;
    fetch(`/api/kerr/usage/thread?threadId=${encodeURIComponent(threadId)}`)
      .then((r) => r.json())
      .then((b: { usage?: ThreadUsage }) => {
        if (!gone && b.usage) {
          rememberUsage(k, b.usage);
          setUsage(b.usage);
        }
      }, () => undefined);
    return () => { gone = true; };
  }, [threadId, refreshKey]);
  return usage;
}

const n = (v: number) => v.toLocaleString();
const short = (v: number) => (v >= 1_000_000 ? `${(v / 1_000_000).toFixed(1)}M` : v >= 1000 ? `${Math.round(v / 1000)}k` : String(v));
const pctText = (v: number | null) => (v === null ? "–" : `${Math.round(v * 100)}%`);
/** Full scale on the speed dial, in output tokens per second. */
export const SPEED_SCALE = 150;

/** The dials' readings, 0..1 (speed in tokens/s); null where the session has no data for one yet. */
export function gauges(usage: ThreadUsage | null): { cache: number | null; tools: number | null; speed: number | null } {
  if (!usage) return { cache: null, tools: null, speed: null };
  const read = usage.input + usage.cachedInput;
  const timed = usage.turns.map((t) => t.tokensPerSecond).filter((v): v is number => typeof v === "number" && v > 0);
  return {
    cache: read ? usage.cachedInput / read : null,
    tools: usage.tools ? 1 - usage.toolErrors / usage.tools : null,
    speed: timed.length ? timed.reduce((a, b) => a + b, 0) / timed.length : null,
  };
}
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "None yet");

export function UsagePane({ session, rows, agent, usage }: { session: Session; rows: readonly Row[]; agent: string; usage: ThreadUsage | null }) {
  const pct = session.contextTokens && session.contextWindow ? Math.min(100, Math.round((session.contextTokens / session.contextWindow) * 100)) : null;
  const messages = rows.filter((r) => r.kind === "user" || r.kind === "agent").length;
  const g = gauges(usage);
  const totalTokens = usage ? usage.input + usage.output + usage.cachedInput + usage.reasoning : 0;
  const share = (v: number) => (totalTokens > 0 ? Math.max(0, Math.round((v / totalTokens) * 100)) : 0);
  return (
    <div className="usage-pane">
      <section className="usage-kpis" aria-label="Session summary">
        <div className="usage-kpi"><b>{usage ? `$${usage.cost.toFixed(2)}` : "–"}</b><span>Cost</span></div>
        <div className="usage-kpi"><b className="ok">{pctText(g.cache)}</b><span>Cache hit</span></div>
        <div className="usage-kpi"><b>{totalTokens ? short(totalTokens) : "–"}</b><span>Tokens</span></div>
        <div className="usage-kpi"><b className="metal">{g.speed === null ? "–" : `${Math.round(g.speed)}/s`}</b><span>Speed</span></div>
      </section>
      {usage && totalTokens > 0 && (
        <section className="usage-mix" aria-label="Token breakdown">
          <div className="usage-mix-head">
            <span className="eyebrow">Token mix</span>
            <span className="quiet">{usage.turns.length} turns · {n(usage.tools)} tools</span>
          </div>
          <div className="usage-mix-bar" role="img" aria-label={`Cached ${share(usage.cachedInput)}%, input ${share(usage.input)}%, output ${share(usage.output)}%, reasoning ${share(usage.reasoning)}%`}>
            {usage.cachedInput > 0 && <i className="um-cache" style={{ width: `${share(usage.cachedInput)}%` }} title={`Cached: ${n(usage.cachedInput)}`} />}
            {usage.input > 0 && <i className="um-in" style={{ width: `${share(usage.input)}%` }} title={`Input: ${n(usage.input)}`} />}
            {usage.output > 0 && <i className="um-out" style={{ width: `${share(usage.output)}%` }} title={`Output: ${n(usage.output)}`} />}
            {usage.reasoning > 0 && <i className="um-reason" style={{ width: `${share(usage.reasoning)}%` }} title={`Reasoning: ${n(usage.reasoning)}`} />}
          </div>
          <div className="usage-mix-legend">
            <span><i className="um-cache" />Cached {short(usage.cachedInput)}</span>
            <span><i className="um-in" />In {short(usage.input)}</span>
            <span><i className="um-out" />Out {short(usage.output)}</span>
            {usage.reasoning > 0 && <span><i className="um-reason" />Reason {short(usage.reasoning)}</span>}
          </div>
        </section>
      )}
      <section className="cluster" aria-label="Usage gauges">
        <Gauge size="large" label="Context" value={pct === null ? null : pct / 100} warnAbove={0.8}
          reading={pct === null ? "–" : `${pct}%`} sub={pct === null ? "after the first reply" : `${short(session.contextTokens!)} of ${short(session.contextWindow!)}`} />
        <div className="cluster-row">
          <Gauge label="Cache hits" value={g.cache} reading={pctText(g.cache)} />
          <Gauge label="Tool success" value={g.tools} reading={pctText(g.tools)} sub={usage ? `${n(usage.tools)} calls` : undefined} />
          <Gauge label="Speed" value={g.speed === null ? null : Math.min(1, g.speed / SPEED_SCALE)} reading={g.speed === null ? "–" : `${Math.round(g.speed)}`} sub="tokens/s" />
        </div>
      </section>
      <dl className="usage-grid">
        <dt>Model</dt><dd>{session.model ? `${session.model.instanceId} / ${session.model.model}` : "Agent default"}{usage && usage.models.length > 1 ? ` (also ${usage.models.slice(0, -1).join(", ")})` : ""}</dd>
        <dt>Input tokens</dt><dd>{usage ? n(usage.input) : "…"}</dd>
        <dt>Output tokens</dt><dd>{usage ? n(usage.output) : "…"}</dd>
        <dt>Reasoning tokens</dt><dd>{usage ? n(usage.reasoning) : "…"}</dd>
        <dt>Cache read / write</dt><dd>{usage ? `${n(usage.cachedInput)} / ${n(usage.cacheWrite)}` : "…"}</dd>
        <dt>Cost</dt><dd>{usage ? `$${usage.cost.toFixed(2)}${usage.unpriced ? ` · ${usage.unpriced} on a plan, not billed per token` : ""}` : "…"}</dd>
        <dt>Tool calls</dt><dd>{usage ? `${n(usage.tools)}${usage.toolErrors ? ` · ${usage.toolErrors} failed` : ""}` : "…"}</dd>
        <dt>Messages</dt><dd>{messages}</dd>
        <dt>First activity</dt><dd>{when(usage?.first ?? null)}</dd>
        <dt>Last activity</dt><dd>{when(usage?.last ?? null)}</dd>
      </dl>
      <button className="ghost" onClick={() => downloadText(exportName(session), exportMarkdown(session, rows, agent))}>Export session</button>
    </div>
  );
}
