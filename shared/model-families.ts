// LLM families for the Chats room: at most one seat per family (Emilio), and a family's seat defaults to its most
// frontier model. A family is the model maker's line (Claude, GPT, Grok, ...), whichever engine serves it. Agent products
// that pick their own model (Cursor's Auto, Devin, Kiro, ...) belong to no family and keep a seat of their own.
//
// The rankings below are from the makers' own lineups, checked 2026-11-30: GPT-6.2 Astra above Sol (OpenAI), Gemini 4
// Carbon above Neon, Argon and Hydrogen (Google), Kimi K3.1 Pro above K3 (Moonshot), Muse Wonder above Spark (Meta),
// Qwen3.8-Max as Qwen's flagship (Alibaba). Update FAMILIES when a lineup changes; unknown models fall back to version.

export type FamilyId = "claude" | "gpt" | "grok" | "gemini" | "kimi" | "qwen" | "glm" | "meta" | "mistral" | "deepseek";
export type Access = "subscription" | "api" | "custom" | undefined;
export type Candidate = { instanceId: string; model: string; label: string; engine: string; direct: boolean; access: Access; driver?: string };

type Family = { id: FamilyId; label: string; match: RegExp; best: RegExp[]; native: string[] };

export const FAMILIES: readonly Family[] = [
  { id: "claude", label: "Claude", match: /claude|fable|opus|sonnet|haiku|mythos/i, native: ["claude"],
    best: [/fable-5[-.]2/, /fable-5[-.]1/, /fable-5\b/, /opus-5[-.]5/, /opus-5\b/, /sonnet-5[-.]5/, /sonnet-5\b/, /opus-4/, /sonnet-4/, /haiku-5/, /haiku/] },
  { id: "gpt", label: "GPT", match: /\bgpt|codex|(^|\/)o\d\b/i, native: ["codex", "chatgpt"],
    best: [/gpt-6\.2-astra/, /gpt-6\.2-sol/, /gpt-6-astra/, /gpt-6\.1-sol/, /gpt-6-sol/, /gpt-6\.1-terra/, /gpt-5\.6-sol/, /gpt-5\.6-terra/, /gpt-6-luna/, /gpt-5\.6-luna/, /gpt-5\.5/, /gpt-5\.4/, /gpt-5\b/] },
  { id: "grok", label: "Grok", match: /grok/i, native: ["grok"],
    best: [/grok-4\.7/, /grok-4\.6/, /grok-4\.5/, /grok-4(?![.-])/, /grok-4-fast/, /grok-3/] },
  { id: "gemini", label: "Gemini", match: /gemini|gemma/i, native: ["antigravity"],
    best: [/gemini-4-carbon/, /gemini-4-neon/, /gemini-4-argon/, /gemini-4-hydrogen/, /gemini-3\.8/, /gemini-3\.5/, /gemini-3\.1-pro/, /gemini-3/] },
  { id: "kimi", label: "Kimi", match: /kimi|(^|[/-])k[23](\.\d)?(-|$)/i, native: ["kimi"],
    best: [/k3\.1-pro(?!-highspeed)/, /k3\.1-pro-highspeed/, /k3(?![.-])/, /k3-256k/, /kimi-for-coding(?!-highspeed)/, /kimi-for-coding/, /k2/] },
  { id: "qwen", label: "Qwen", match: /qwen/i, native: ["qwen"],
    best: [/qwen-?4-?max/, /qwen-?4/, /qwen-?3\.8-?max/, /qwen-?3\.8/, /qwen-?3\.[67]/, /qwen3-8b/, /qwen2\.5-coder:7b-16k/, /qwen2\.5/] },
  { id: "glm", label: "GLM", match: /glm/i, native: [],
    best: [/glm-?5[.p-]?3(?!.*flash)/, /glm-?5[.p-]?3/, /glm-?5[.p-]?2/, /glm-4\.7/] },
  { id: "meta", label: "Meta", match: /muse-|llama/i, native: ["meta"],
    best: [/muse-wonder/, /muse-spark-1\.3/, /muse-spark/, /llama/] },
  { id: "mistral", label: "Mistral", match: /mistral|codestral|magistral|devstral/i, native: ["mistralVibe", "mistral"],
    best: [/mistral-large-4/, /mistral-medium-3\.5/, /mistral-large/, /mistral-medium/, /codestral/, /mistral-small/] },
  { id: "deepseek", label: "DeepSeek", match: /deepseek/i, native: ["deepseek"],
    best: [/v4-pro/, /v4(?!-flash)/, /v4-flash/, /deepseek/] },
];

const byId = new Map(FAMILIES.map((f) => [f.id, f]));
export const familyLabel = (id: FamilyId) => byId.get(id)?.label ?? id;

export function familyOf(model: string, label = ""): FamilyId | null {
  const text = `${model} ${label}`;
  return FAMILIES.find((f) => f.match.test(text))?.id ?? null;
}

/** A member's seat: its family, or its own engine when it belongs to none. */
export const seatOf = (m: Pick<Candidate, "instanceId" | "model" | "label">) => familyOf(m.model, m.label) ?? `engine:${m.instanceId}`;

const isLocal = (c: Candidate) => c.model.startsWith("ollama::");
/** Subscriptions and local models only: nothing in the default room is billed per token. */
const free = (c: Candidate) => c.access !== "api" || isLocal(c);

function score(family: Family, c: Candidate): number[] {
  const id = c.model.toLowerCase();
  const named = `${id} ${c.label.toLowerCase()}`;
  const rank = family.best.findIndex((re) => re.test(id));
  const version = Number(/(\d+(?:\.\d+)?)/.exec(id)?.[1] ?? 0);
  return [
    rank === -1 ? family.best.length : rank,
    // Variants that only change speed or price come after the plain model.
    /\+priority|highspeed|\[1m\]|[- ]mini\b|[- ]nano\b|[- ]lite\b|[- ]flash\b/.test(named) ? 1 : 0,
    -version,
    family.native.includes(c.instanceId) ? 0 : 1,
    c.access === "subscription" ? 0 : 1,
    c.direct ? 0 : 1,
  ];
}
/** A model's rank inside its family (lower is more frontier); a model with no family ranks last. */
export function familyRank(c: Candidate): number[] {
  const id = familyOf(c.model, c.label);
  return id ? score(byId.get(id)!, c) : [99, 0, 0, 1, 1, 1];
}
export const before = (a: number[], b: number[]) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! < b[i]!; return false; };

/** The most frontier model of a family among what is connected, or null. */
export function frontierOf(id: FamilyId, candidates: readonly Candidate[]): Candidate | null {
  const family = byId.get(id)!;
  let best: { c: Candidate; s: number[] } | null = null;
  for (const c of candidates) {
    if (!free(c) || familyOf(c.model, c.label) !== id) continue;
    const s = score(family, c);
    if (!best || before(s, best.s)) best = { c, s };
  }
  return best?.c ?? null;
}

/** The default room: one seat per family, each on that family's most frontier model, in FAMILIES order. */
export function frontierRoom(candidates: readonly Candidate[]): Candidate[] {
  return FAMILIES.map((f) => frontierOf(f.id, candidates)).filter((c): c is Candidate => c !== null);
}

/** At most one member per family: the later one wins and takes its place in the order. */
export function oneSeatPerFamily<T extends Pick<Candidate, "instanceId" | "model" | "label">>(members: readonly T[]): T[] {
  const seen = new Set<string>();
  const kept: T[] = [];
  for (let i = members.length - 1; i >= 0; i--) {
    const seat = seatOf(members[i]!);
    if (seen.has(seat)) continue;
    seen.add(seat);
    kept.unshift(members[i]!);
  }
  return kept;
}

export type FamilyChoice = { id: FamilyId; label: string; options: (Candidate & { paid: boolean })[] };

/** Each connected family's models, most frontier first; per-token engines last and marked, for the person to pick. */
export function familyChoices(candidates: readonly Candidate[]): FamilyChoice[] {
  return FAMILIES.flatMap((family) => {
    const mine = candidates.filter((c) => familyOf(c.model, c.label) === family.id);
    if (!mine.length) return [];
    const ranked = mine.map((c) => ({ c, s: [free(c) ? 0 : 1, ...score(family, c)] }))
      .sort((a, b) => (before(a.s, b.s) ? -1 : before(b.s, a.s) ? 1 : 0))
      .map(({ c }) => ({ ...c, paid: !free(c) }));
    return [{ id: family.id, label: family.label, options: ranked }];
  });
}
