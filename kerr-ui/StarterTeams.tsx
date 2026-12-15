// Starter teams: a whole working team in one click, running on a model you already have. Local models on this PC come
// first and are picked by default, so someone with no subscriptions still gets a team that works, for free.
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { readyBot, readyBotCopy } from "@/lib/ready-bots";
import { loadModels } from "./client";
import { createAgentOn } from "./agents-api";
import { prettyModel } from "./boot-widgets";
import { MenuSelect } from "./MenuSelect";
import { orbVars } from "./dept-hue";
import type { CatalogModel } from "./switch-preview";
import { createStarterProgress, finishStarterProgress, lockStarter, saveStarterProgress, starterSnapshot, unlockStarter, watchStarter } from "./starter-progress";

export type StarterTeam = { id: string; name: string; blurb: string; members: string[] };

export const STARTER_TEAMS: readonly StarterTeam[] = [
  { id: "solo-dev", name: "Solo developer", blurb: "Builds, researches and double-checks code with you.", members: ["coder", "research", "checker"] },
  { id: "content", name: "Content studio", blurb: "Drafts, edits and posts your writing.", members: ["writer", "editor", "social"] },
  { id: "research", name: "Research desk", blurb: "Digs into a question, crunches the numbers and checks the facts.", members: ["research", "analyst", "checker"] },
];

const keyOf = (m: CatalogModel) => `${m.instanceId}|${m.model}`;

/** Models a starter team can run on: local ones (free) first, loaded and tool-capable before the rest, then models from
 * subscriptions that are signed in. Pay-per-token engines are left out so a first team never runs up a bill. */
export function starterModels(models: readonly CatalogModel[]): CatalogModel[] {
  const usable = models.filter((m) => m.available !== false && m.signedIn !== false && (m.local || m.access === "subscription"));
  const rank = (m: CatalogModel) => (m.local ? 0 : 10) + (m.tools === false ? 2 : 0) + (m.loaded ? 0 : 1);
  return [...usable].sort((a, b) => rank(a) - rank(b));
}

/** One option per model: exact repeats are dropped, and when two engines serve a model under the same name each hint
 * says which engine runs it, so the list never shows two identical rows. */
export function starterOptions(models: readonly CatalogModel[]): { value: string; label: string; hint: string }[] {
  const unique = [...new Map(models.map((m) => [keyOf(m), m])).values()];
  const labelCount = new Map<string, number>();
  for (const m of unique) labelCount.set(prettyModel(m.label), (labelCount.get(prettyModel(m.label)) ?? 0) + 1);
  return unique.map((m) => {
    const label = prettyModel(m.label);
    const base = m.local ? "Free, on this PC" : `${m.engine}, your plan`;
    return { value: keyOf(m), label, hint: (labelCount.get(label) ?? 0) > 1 && m.local ? `${base} · via ${m.engine}` : base };
  });
}

export function StarterTeams({ onCreated, onConnect }: { onCreated: (ids: string[]) => void; onConnect: () => void }) {
  const [models, setModels] = useState<CatalogModel[] | null>(null);
  const [pick, setPick] = useState<string>("");
  const { progress, busy } = useSyncExternalStore(watchStarter, starterSnapshot, starterSnapshot);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void loadModels().then((all) => { if (!live) return; const list = starterModels(all); setModels(list); setPick((p) => p || (list[0] ? keyOf(list[0]) : "")); }, () => live && setModels([]));
    return () => { live = false; };
  }, []);
  const chosen = useMemo(() => models?.find((m) => keyOf(m) === pick) ?? null, [models, pick]);

  const start = async (team: StarterTeam) => {
    const existing = starterSnapshot().progress;
    if ((existing && existing.teamId !== team.id) || (!existing && !chosen) || !lockStarter()) return;
    setError(null);
    try {
      const current = existing ?? createStarterProgress(team.id, { instanceId: chosen!.instanceId, model: chosen!.model }, team.members.length);
      saveStarterProgress(current);
      const ids = await finishStarterProgress(current, async (id, slot) => {
        const bot = readyBot(team.members[slot]!);
        if (!bot) throw new Error("This team template changed. Open Agents to check the roles already created.");
        const copy = readyBotCopy(bot);
        return createAgentOn(
          id,
          { name: bot.name, title: copy.title, description: copy.description, soul: bot.soul, color: bot.look.color, mascotBody: bot.look.mascotBody, section: team.name },
          current.selection,
        );
      }, saveStarterProgress);
      saveStarterProgress(null);
      onCreated(ids);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Kerr could not finish setting up the team.");
    } finally {
      unlockStarter();
    }
  };

  if (models === null && !progress) return <p className="quiet">Looking for AI on this computer</p>;
  if (!models?.length && !progress) {
    return (
      <div className="starter-empty">
        <p className="quiet">No AI is connected yet. Install Ollama for free models on this PC, or sign in to a subscription you already have.</p>
        <button type="button" className="primary small" onClick={onConnect}>Connect an AI</button>
        <details className="starter-example">
          <summary>See an example first (offline, no model runs)</summary>
          <p className="quiet">Example only. You ask the Solo developer team to “add a dark mode toggle”. The Coder plans and edits the settings screen, Research checks how other apps label it, and the Checker runs your tests and reports what passed before anything is kept.</p>
        </details>
      </div>
    );
  }
  return (
    <div className="starter-teams">
      {!progress && <div className="starter-model">
        <span>Runs on</span>
        <MenuSelect label="Model for the new team" value={pick} onChange={setPick}
          options={starterOptions(models ?? [])} disabled={busy} />
        {chosen?.local && <span className="starter-free">Free</span>}
      </div>}
      <div className="starter-grid">
        {STARTER_TEAMS.filter(team => !progress || team.id === progress.teamId).map((team) => (
          <article key={team.id} className="starter-card">
            <header>
              <strong>{team.name}</strong>
              <small>{team.blurb}</small>
            </header>
            <ul>
              {team.members.map((id, index) => {
                const bot = readyBot(id);
                if (!bot) return null;
                return (
                  <li key={id}>
                    <i className="starter-orb" style={orbVars(bot.name, team.name)} aria-hidden />
                    <span><b>{bot.name}</b> {readyBotCopy(bot).title}{progress && <small className="quiet"> · {index < progress.completed ? "Created" : "Remaining"}</small>}</span>
                  </li>
                );
              })}
            </ul>
            {progress && <p className="quiet" role="status">{progress.completed} of {team.members.length} created · {prettyModel(progress.selection.model)}</p>}
            <button type="button" className="primary small" disabled={busy || (!progress && !chosen)} onClick={() => void start(team)}>
              {busy ? "Setting up" : progress ? "Resume team setup" : "Start this team"}
            </button>
          </article>
        ))}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}

/** Opens app Settings at a page from anywhere: `window.dispatchEvent(new CustomEvent(OPEN_SETTINGS_EVENT, { detail: "ai" }))`. */
export const OPEN_SETTINGS_EVENT = "kerr:open-settings";
const STARTER_KEY = "kerr.starterDone";

/** On the Brain of a new install (one agent or none besides the Chief of Staff): start a team in one click. */
export function StarterCard({ agentCount, onCreated }: { agentCount: number; onCreated: (ids: string[]) => void }) {
  const [done, setDone] = useState(() => { try { return localStorage.getItem(STARTER_KEY) === "1"; } catch { return false; } });
  const { progress } = useSyncExternalStore(watchStarter, starterSnapshot, starterSnapshot);
  if (done || (agentCount > 1 && !progress)) return null;
  const finish = () => { setDone(true); try { localStorage.setItem(STARTER_KEY, "1"); } catch { /* shown again next time */ } };
  return (
    <section className="setup-card starter-card-wrap" aria-label="Start your team">
      <header>
        <strong>Start your team</strong>
        <span className="quiet">Pick a team and a model. Free models on this PC are listed first.</span>
        {!progress && <button className="link" onClick={finish}>Hide</button>}
      </header>
      <StarterTeams onCreated={(ids) => { finish(); onCreated(ids); }} onConnect={() => window.dispatchEvent(new CustomEvent(OPEN_SETTINGS_EVENT, { detail: "ai" }))} />
    </section>
  );
}
