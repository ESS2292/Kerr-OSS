// Model duel (Work panel): one prompt to two models side by side, each in its own copy of the project, then you pick
// the winner. The result lands in Kerr Bench as a run, so duels add up in the same scores as benchmark runs.
import { useEffect, useMemo, useState } from "react";
import { createSession, latestTodos, loadModels, send, switchModel, useKerr, type Profile } from "./client";
import { useSessionHealth } from "./FeatureViews";
import { latestStep } from "./liveliness";
import { opsState, saveBench } from "./ops-driver";
import { signatureColor } from "./model-signature";
import type { BenchConfig, BenchResult } from "./ops";
import { isolatedCodeFolder, loadSettings, markCodeThreads } from "./org-client";
import type { CatalogModel } from "./switch-preview";
import { orderSections, SECTION_BADGE_LABEL, sectionKind } from "./model-sections";
import { toast } from "./Toasts";
import { titleFrom } from "./ux";
import { runTime, testsResult } from "./ux-more";

type Side = { threadId: string; model: CatalogModel; startedAt: number };
type DuelState = { id: string; prompt: string; cwd: string | null; profileId: string; sides: [Side, Side]; winner?: 0 | 1 | null };
const KEY = "kerr.duel";

const loadDuel = (): DuelState | null => { try { return JSON.parse(localStorage.getItem(KEY) ?? "null") as DuelState | null; } catch { return null; } };
const saveDuel = (d: DuelState | null) => { try { if (d) localStorage.setItem(KEY, JSON.stringify(d)); else localStorage.removeItem(KEY); } catch { /* this run */ } };

/** Compare's "Duel their models" leaves the two models here for the Duel tab to pick up. */
let prefill: { a: string; b: string } | null = null;
if (typeof window !== "undefined") window.addEventListener("kerr:duel-prefill", (e) => { prefill = (e as CustomEvent<{ a: string; b: string }>).detail; });

export function DuelTab({ profiles, defaultCwd, onOpen }: { profiles: Profile[]; defaultCwd: string | null; onOpen: (threadId: string) => void }) {
  const [duel, setDuel] = useState<DuelState | null>(loadDuel);
  const [models, setModels] = useState<CatalogModel[]>([]);
  const [prompt, setPrompt] = useState("");
  const [cwd, setCwd] = useState(defaultCwd ?? "");
  const [a, setA] = useState(() => prefill?.a ?? "");
  const [b, setB] = useState(() => { const v = prefill?.b ?? ""; prefill = null; return v; });
  const [busy, setBusy] = useState(false);
  const profileId = profiles.find((p) => p.chief)?.id ?? profiles[0]?.id ?? "";
  useEffect(() => {
    void Promise.all([loadModels(), loadSettings().catch(() => ({ billing: "subscriptions-only" as const }))]).then(
      ([list, settings]) => {
        const allowApi = settings.billing === "allow-metered";
        setModels(list.filter((m) => m.available && (m.signedIn || m.local) && (allowApi || m.access !== "api")));
      },
      () => undefined,
    );
  }, []);
  const id = (m: CatalogModel) => `${m.instanceId}::${m.model}`;
  const pick = (v: string) => models.find((m) => id(m) === v);

  const start = async () => {
    const ma = pick(a); const mb = pick(b);
    if (!prompt.trim() || !ma || !mb || !profileId) return;
    setBusy(true);
    try {
      const title = titleFrom(prompt);
      const project = cwd.trim();
      const folders = project ? await Promise.all([isolatedCodeFolder(project, `duel a ${title}`), isolatedCodeFolder(project, `duel b ${title}`)]) : [];
      const sides = await Promise.all([ma, mb].map(async (m, i) => {
        const threadId = await createSession(profileId, `Duel ${i ? "B" : "A"}: ${title}`, folders[i]);
        await switchModel(profileId, threadId, { instanceId: m.instanceId, model: m.model });
        void markCodeThreads([threadId]).catch(() => undefined);
        await send(profileId, threadId, prompt.trim());
        return { threadId, model: m, startedAt: Date.now() };
      }));
      const next: DuelState = { id: `duel-${Date.now().toString(36)}`, prompt: prompt.trim(), cwd: cwd.trim() || null, profileId, sides: [sides[0]!, sides[1]!] };
      saveDuel(next);
      setDuel(next);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { tone: "error" });
    } finally { setBusy(false); }
  };

  const decide = (winner: 0 | 1 | null) => {
    if (!duel) return;
    const bench = opsState().bench;
    const configs: BenchConfig[] = [...bench.configs];
    const configId = (m: CatalogModel) => `duel:${id(m)}`;
    for (const s of duel.sides) if (!configs.some((c) => c.id === configId(s.model))) configs.push({ id: configId(s.model), label: s.model.label, profileId: duel.profileId, model: { instanceId: s.model.instanceId, model: s.model.model } });
    const taskId = `task-${duel.id}`;
    const results: BenchResult[] = duel.sides.map((s, i) => ({ taskId, configId: configId(s.model), threadId: s.threadId, startedAt: s.startedAt, endedAt: Date.now(), passed: winner === null ? null : winner === i, interventions: 0, tokens: 0, cost: 0, note: winner === i ? "Won the duel" : winner === null ? "Tie" : "Lost the duel" }));
    saveBench({ ...bench, configs, tasks: [...bench.tasks, { id: taskId, title: titleFrom(duel.prompt), prompt: duel.prompt, cwd: duel.cwd ?? "", check: "" }], runs: [...bench.runs, { id: duel.id, at: Date.now(), label: `Duel: ${titleFrom(duel.prompt)}`, results }] });
    toast(winner === null ? "Recorded a tie in Kerr Bench" : `${duel.sides[winner].model.label} wins. Recorded in Kerr Bench.`);
    saveDuel(null);
    setDuel(null);
  };

  if (duel) {
    return (
      <div className="duel">
        <p className="quiet">"{duel.prompt.slice(0, 140)}"</p>
        <div className="duel-sides">
          <DuelSide side={duel.sides[0]} label="Corner A" onOpen={() => onOpen(duel.sides[0].threadId)} onWin={() => decide(0)} />
          <span className="duel-vs-badge" aria-hidden>VS</span>
          <DuelSide side={duel.sides[1]} label="Corner B" onOpen={() => onOpen(duel.sides[1].threadId)} onWin={() => decide(1)} />
        </div>
        <div className="row-actions">
          <button className="ghost small" onClick={() => decide(null)}>Call it a tie</button>
          <button className="ghost small" onClick={() => { saveDuel(null); setDuel(null); }}>Discard</button>
        </div>
      </div>
    );
  }
  return (
    <form className="duel-new" onSubmit={(e) => { e.preventDefault(); void start(); }}>
      <p className="quiet">Two models get the same job, each in its own copy of the project. Watch them side by side, then pick the winner; the result goes into Kerr Bench.</p>
      <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="The job, e.g. Add dark mode to the settings page" rows={3} />
      <input className="mono" value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder="Project folder (optional)" aria-label="Project folder (optional)" />
      <div className="duel-pick">
        <ModelPick value={a} onChange={setA} models={models} label="Model A" />
        <span className="vs">vs</span>
        <ModelPick value={b} onChange={setB} models={models} label="Model B" />
      </div>
      <button className="primary" disabled={busy || !prompt.trim() || !a || !b || a === b}>{busy ? "Starting…" : "Start the duel"}</button>
    </form>
  );
}

function ModelPick({ value, onChange, models, label }: { value: string; onChange: (v: string) => void; models: CatalogModel[]; label: string }) {
  const sections = useMemo(() => {
    const byEngine = new Map<string, CatalogModel[]>();
    for (const m of models) byEngine.set(m.engine, [...(byEngine.get(m.engine) ?? []), m]);
    return orderSections([...byEngine.entries()]);
  }, [models]);
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{label}</option>
      {sections.map((section) => (
        <optgroup key={section.key} label={`${section.title} (${SECTION_BADGE_LABEL[section.kind]})`}>
          {section.models.map((m) => <option key={`${m.instanceId}::${m.model}`} value={`${m.instanceId}::${m.model}`}>{m.label}</option>)}
        </optgroup>
      ))}
    </select>
  );
}

function DuelSide({ side, label, onOpen, onWin }: { side: Side; label: string; onOpen: () => void; onWin: () => void }) {
  const session = useKerr((s) => s.sessions.find((x) => x.threadId === side.threadId));
  const rows = useKerr((s) => s.rows[side.threadId]);
  const live = useKerr((s) => Boolean(s.live[side.threadId]));
  const health = useSessionHealth(side.threadId);
  const todos = rows ? latestTodos(rows) : null;
  const timing = rows ? runTime(rows, todos) : null;
  const tests = rows ? testsResult(rows) : "not-run";
  const sig = signatureColor(`${side.model.engine} ${side.model.label} ${side.model.model}`, 62);
  return (
    <div className={`duel-side ${session?.state ?? "idle"}`} style={{ "--duel-sig": sig } as React.CSSProperties}>
      <div className="duel-side-rail" aria-hidden />
      <p className="eyebrow">{label}</p>
      <h4>{side.model.label}</h4>
      <p className="quiet small-text">
        {side.model.engine}{" "}
        <em className={`access ${sectionKind(side.model) === "api" ? "pay-per-use" : sectionKind(side.model) === "subscription" ? "subscription" : "local"}`}>
          {SECTION_BADGE_LABEL[sectionKind(side.model)]}
        </em>
      </p>
      <p className="duel-step">{session ? (session.state === "running" ? latestStep(session, rows, live) || "Working" : session.state === "needs-you" ? "Needs you" : session.state === "failed" ? "Failed" : "Finished") : "Starting"}</p>
      <dl>
        <div><dt>Time</dt><dd>{timing?.elapsed ?? "…"}</dd></div>
        <div><dt>Tests</dt><dd className={tests}>{tests === "not-run" ? "not run" : tests}</dd></div>
        <div><dt>Health</dt><dd>{health ? health.score : "…"}</dd></div>
      </dl>
      <div className="row-actions">
        <button className="ghost small" onClick={onOpen}>Open</button>
        <button className="primary small" onClick={onWin} disabled={session?.state === "running"}>★ Crown {label.replace("Corner ", "")}</button>
      </div>
    </div>
  );
}
