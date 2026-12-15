// MausBot's ready-made agents, as its Templates gallery shows them: search, categories, a card per agent with what it
// does and something to try, and Add. Kerr adds the department it joins; its standing instructions come with it.
import { useState } from "react";
import { useDialog } from "./use-dialog";
import { READY_BOT_CATEGORIES, READY_BOTS, matchesReadyBot, readyBotCopy, type ReadyBotCategory } from "@/lib/ready-bots";
import { AgentOrb } from "./AgentOrb";
import { createAgent } from "./agents-api";
import type { AgentLook } from "./client";
import { MenuSelect } from "./MenuSelect";
import { OPEN_SETTINGS_EVENT, StarterTeams } from "./StarterTeams";

const LABEL: Record<ReadyBotCategory, string> = { everyday: "Everyday", work: "Work", writing: "Writing", design: "Design", sales: "Sales", personal: "Personal" };

export function TemplatesSheet({ departments, onClose, onCreated }: { departments: string[]; onClose: () => void; onCreated: (id: string) => void }) {
  useDialog(onClose);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<ReadyBotCategory | null>(null);
  const [dept, setDept] = useState("General");
  const [adding, setAdding] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const visible = READY_BOTS.filter((bot) => (!category || bot.category === category) && matchesReadyBot(bot, query));
  return (
    <div className="scrim" onMouseDown={onClose}>
      <div className="palette sheet templates" role="dialog" aria-modal="true" aria-label="Templates" onMouseDown={(e) => e.stopPropagation()}>
        <div className="templates-head">
          <div><h2>Teams and templates</h2><p className="quiet">Start a whole team in one click, or add ready-made agents one at a time.</p></div>
          <button className="ghost" aria-label="Close" onClick={onClose}>×</button>
        </div>
        <section className="templates-teams" aria-label="Starter teams">
          <h3>Starter teams</h3>
          <StarterTeams onCreated={(ids) => { if (ids[0]) onCreated(ids[0]); }} onConnect={() => { onClose(); window.dispatchEvent(new CustomEvent(OPEN_SETTINGS_EVENT, { detail: "ai" })); }} />
        </section>
        <h3 className="templates-single">Single agents</h3>
        <div className="templates-bar">
          <input autoFocus placeholder="Search templates" aria-label="Search templates" value={query} onChange={(e) => setQuery(e.target.value)} />
          <label>Adds to
            <MenuSelect label="Adds to" value={dept} onChange={setDept} options={[...new Set([...departments, "General"])].map((d) => ({ value: d, label: d }))} />
          </label>
        </div>
        <div className="pills" role="group" aria-label="Categories">
          {[null, ...READY_BOT_CATEGORIES].map((value) => (
            <button key={value ?? "all"} aria-pressed={category === value} className={category === value ? "on" : ""} onClick={() => setCategory(value)}>{value ? LABEL[value] : "All"}</button>
          ))}
        </div>
        {error && <p className="error">{error}</p>}
        <div className="template-grid">
          {visible.map((bot) => {
            const copy = readyBotCopy(bot);
            const look: AgentLook = { name: bot.name, color: bot.look.color as AgentLook["color"], mascotBody: bot.look.mascotBody };
            return (
              <article key={bot.id} className="template-card">
                <div className="template-top">
                  <AgentOrb look={look} size={40} />
                  <span><strong>{bot.name}</strong><small>{copy.title} · {LABEL[bot.category]}</small></span>
                  <button disabled={adding !== null} onClick={async () => {
                    setAdding(bot.id); setError(null);
                    try { onCreated(await createAgent({ name: bot.name, title: copy.title, description: copy.description, soul: bot.soul, color: bot.look.color, mascotBody: bot.look.mascotBody, section: dept === "General" ? "" : dept })); }
                    catch (failure) { setError((failure as Error).message); setAdding(null); }
                  }}>{adding === bot.id ? "Adding" : "+ Add"}</button>
                </div>
                <p>{copy.description}</p>
                <p className="try">Try: “{copy.tryAsking}”</p>
              </article>
            );
          })}
          {!visible.length && <p className="quiet">No template matches.</p>}
        </div>
      </div>
    </div>
  );
}
