// How the Agents tab colours and groups agents: each agent takes its model family's colour (Claude orange, ChatGPT green,
// Gemini blue...), so a roster of agents on different models no longer reads as one row of identical orbs, and agents can
// be grouped by department or, when everything sits in General, by the kind of model they run.
import { signatureOf, spreadHue } from "./model-signature";

export type Lab = "Frontier" | "Open models" | "Local";
export const LABS: readonly Lab[] = ["Frontier", "Open models", "Local"];
export type GroupBy = "department" | "lab";

type AgentLike = { name: string; model: string; engine?: string };

const FRONTIER = new Set(["Claude", "ChatGPT", "Gemini", "Grok", "Meta", "Muse"]);
const LOCAL = /ollama|lm-?studio|llama\.?cpp|\blocal\b/i;

export function labOf(agent: AgentLike): Lab {
  if (LOCAL.test(`${agent.model} ${agent.engine ?? ""}`) || /^local$/i.test(agent.name.trim())) return "Local";
  const signature = signatureOf(agent.model) ?? signatureOf(agent.name);
  return signature && FRONTIER.has(signature.family) ? "Frontier" : "Open models";
}

/** Hue (0-360) and saturation (0-100) of an agent's colour: its model family's, else a stable hue from its name. */
export function agentHue(agent: AgentLike): { h: number; s: number } {
  const signature = signatureOf(agent.model) ?? signatureOf(agent.name);
  return signature ? { h: signature.hue, s: signature.sat } : { h: spreadHue(agent.name), s: 70 };
}

export function agentColor(agent: AgentLike, lightness = 60): string {
  const { h, s } = agentHue(agent);
  // Comma syntax: three.js Color parses only this form, and CSS reads it too.
  return `hsl(${h}, ${Math.max(s, 6)}%, ${lightness}%)`;
}

export interface AgentGroup<T> { name: string; members: T[] }

/** Agents in groups, in a stable order. Departments keep the order given; labs go Frontier, Open models, Local. */
export function groupAgents<T extends AgentLike & { section?: string }>(agents: readonly T[], by: GroupBy, departmentOf: (section: string) => string): AgentGroup<T>[] {
  const groups = new Map<string, T[]>();
  if (by === "lab") for (const lab of LABS) groups.set(lab, []);
  for (const agent of agents) {
    const key = by === "lab" ? labOf(agent) : departmentOf(agent.section ?? "");
    const list = groups.get(key) ?? [];
    list.push(agent);
    groups.set(key, list);
  }
  return [...groups].filter(([, members]) => members.length > 0).map(([name, members]) => ({ name, members }));
}

/** Grouping by lab only helps when departments do not already split the team. */
export function defaultGroupBy(agents: readonly { section?: string }[], departmentOf: (section: string) => string): GroupBy {
  return new Set(agents.map((a) => departmentOf(a.section ?? ""))).size > 1 ? "department" : "lab";
}
