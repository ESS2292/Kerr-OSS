import { useEffect, useRef, useState } from "react";
import { COMMUNITY_FOLDER, loadCommunityPacks, type CommunityPacks } from "./community-packs";
import { BUILT_IN_PACKS, packInstallPlan, packPermissionDiff, type PackManifest } from "./packs";
import type { PackInstallResult } from "./pack-installer";
import "./packs-library.css";

export interface PacksPanelProps {
  owners?: readonly { id: string; name: string }[];
  onInstall: (manifest: PackManifest, ownerId: string) => PackInstallResult | Promise<PackInstallResult>;
}

type InstallState = { status: "installing" } | { status: "done"; result: PackInstallResult } | { status: "error"; error: string };

function matchesPack(pack: PackManifest, query: string): boolean {
  if (!query) return true;
  const text = [pack.name, pack.description, ...pack.skills.map(skill => skill.name),
    ...pack.agents.flatMap(agent => [agent.name, agent.section]), ...pack.routines.map(routine => routine.name),
    ...pack.connectors.map(connector => connector.label)].join(" ").toLowerCase();
  return query.split(/\s+/).every(term => text.includes(term));
}

export function PacksPanel({ owners = [], onInstall }: PacksPanelProps) {
  const [states, setStates] = useState<Record<string, InstallState>>({});
  const [ownerId, chooseOwner] = useState("");
  const [query, setQuery] = useState("");
  const [selected, select] = useState<string>(BUILT_IN_PACKS[0]?.id ?? "");
  const [community, setCommunity] = useState<CommunityPacks | null>(null);
  const active = useRef(false);
  useEffect(() => {
    let live = true;
    void loadCommunityPacks(new Set(BUILT_IN_PACKS.map((pack) => pack.id)))
      .then((result) => { if (live) setCommunity(result); });
    return () => { live = false; };
  }, []);
  const owner = owners.find(item => item.id === ownerId);
  const needle = query.trim().toLowerCase();
  const filteredBuiltIn = BUILT_IN_PACKS.filter(pack => matchesPack(pack, needle));
  const filteredCommunity = (community?.packs ?? []).filter(pack => matchesPack(pack, needle));
  const filtered = [...filteredBuiltIn, ...filteredCommunity];
  const pack = filtered.find(item => item.id === selected) ?? filtered[0];
  const installKey = pack ? JSON.stringify([pack.id, ownerId]) : "";
  const state = states[installKey];
  const busy = Object.values(states).some(item => item.status === "installing");
  const plan = pack ? packInstallPlan(pack) : null;
  const permissions = pack ? packPermissionDiff(pack).required : [];

  const install = async () => {
    if (!pack || !owner || active.current) return;
    active.current = true;
    setStates(previous => ({ ...previous, [installKey]: { status: "installing" } }));
    try {
      const result = await onInstall(pack, owner.id);
      setStates(previous => ({ ...previous, [installKey]: { status: "done", result } }));
    } catch (error) {
      setStates(previous => ({ ...previous, [installKey]: { status: "error", error: error instanceof Error ? error.message : String(error) } }));
    } finally {
      active.current = false;
    }
  };

  return (
    <section aria-label="Skill and pack library" className="packs-library">
      <div className="packs-library-header">
        <h2>Skill and pack library</h2>
        <label>Search packs and skills<input type="search" value={query} onChange={event => setQuery(event.target.value)} /></label>
      </div>
      <div className="packs-library-columns">
        <nav aria-label="Available packs">
          {([["Built-in packs", filteredBuiltIn], ["Community packs", filteredCommunity]] as const).map(([label, items]) =>
            items.length > 0 && <section key={label}>
              <h3>{label}</h3>
              <ul>{items.map(item => <li key={item.id}>
                <button type="button" className="ghost" aria-pressed={pack?.id === item.id} onClick={() => select(item.id)}>
                  {item.name}
                </button>
              </li>)}</ul>
            </section>)}
          {!pack && <p className="quiet">No packs match this search.</p>}
          <p className="quiet pack-community-note">
            {community === null ? "Looking for community packs" : community.error ?? (community.rejected ? `${community.rejected} community packs did not pass validation.` : "")}
            {" "}<a href={COMMUNITY_FOLDER} target="_blank" rel="noreferrer">Share a pack</a>
          </p>
        </nav>
        {pack && plan && <div className="packs-library-detail">
          <h3>{pack.name}</h3>
          <p className="quiet">{pack.description}</p>
          <section aria-label="Install preview">
            <h4>Install preview</h4>
            {plan.agents.length > 0 && <div><h5>New agents and memory pages</h5>
              <ul>{plan.agents.map((agent, index) => <li key={index}>{agent.name} · {agent.section}</li>)}</ul>
            </div>}
            {plan.skills.length > 0 && <div><h5>Skills</h5>
              <ul>{plan.skills.map((skill, index) => <li key={index}>
                <details><summary>{skill.name}</summary><p className="pack-skill-details">{skill.body}</p></details>
              </li>)}</ul>
            </div>}
            {plan.routines.length > 0 && <div><h5>Routines</h5>
              <ul>{plan.routines.map((routine, index) => <li key={index}>{routine.name} · Paused</li>)}</ul>
            </div>}
            <div><h5>Connectors</h5>
              {plan.connectors.length ? <ul>{plan.connectors.map(connector => <li key={connector.id}>{connector.label} · Connection unchanged</li>)}</ul>
                : <p className="quiet">None required.</p>}
            </div>
            <div><h5>Permissions</h5><p className="quiet">{permissions.length ? permissions.join(", ") : "None listed."}</p></div>
          </section>
          <label>Skills and routines go to
            <select value={ownerId} onChange={event => chooseOwner(event.target.value)} disabled={busy || !owners.length}>
              <option value="">Choose an agent</option>
              {owners.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
          <p className="quiet">Routines install paused. Connectors keep their current access. Already installed assets are skipped on retry for the same agent and pack version.</p>
          {!owners.length && <p className="quiet">Create an agent to use this pack.</p>}
          <button type="button" className="primary small" disabled={busy || !owner} aria-label={`Install ${pack.name} pack`} onClick={() => void install()}>
            {state?.status === "installing" ? "Installing…" : "Install pack"}
          </button>
          {state?.status === "error" && <p role="alert">{state.error}</p>}
          {state?.status === "done" && <div role="status" className="quiet">
            {state.result.installed.length} installed · {state.result.skipped.length} skipped · {state.result.failed.length} failed
            {!!state.result.failed.length && <ul>{state.result.failed.map(failure => <li key={failure.item}>{failure.item} · {failure.error}</li>)}</ul>}
          </div>}
        </div>}
      </div>
    </section>
  );
}
