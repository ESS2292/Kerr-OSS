// Team memory rules with scope and expiry, so a one-off exception does not quietly become the rule for every session.
// A rule names a setting; two rules on the same setting with different values and overlapping scope conflict, and the
// person resolves it. Retrieval returns, per setting, the most specific live rule for the task at hand.
export type RuleScope = { kind: "team" } | { kind: "project"; project: string } | { kind: "task"; project: string; task: string };
export type MemoryRule = {
  id: string; setting: string; value: string; scope: RuleScope;
  /** Where the rule came from: a chat, a routine result or a session, with its id. */
  source: { kind: "chat" | "routine" | "session" | "person"; id: string };
  owner: string; at: number; expiresAt?: number;
};
export type Conflict = { incoming: MemoryRule; existing: MemoryRule };
export type Context = { project?: string; task?: string; now: number };

const rank = (s: RuleScope) => (s.kind === "task" ? 2 : s.kind === "project" ? 1 : 0);
const norm = (s: string) => s.trim().toLowerCase();

function applies(scope: RuleScope, ctx: Context): boolean {
  if (scope.kind === "team") return true;
  if (scope.kind === "project") return scope.project === ctx.project;
  return scope.project === ctx.project && scope.task === ctx.task;
}

function overlaps(a: RuleScope, b: RuleScope): boolean {
  if (a.kind === "team" || b.kind === "team") return true;
  if (a.project !== b.project) return false;
  return a.kind === "project" || b.kind === "project" || a.task === b.task;
}

const live = (r: MemoryRule, now: number) => r.expiresAt === undefined || r.expiresAt > now;

/** Explicit contradictions only: the same named setting, a different value, scopes that can meet. */
export function findConflicts(rules: readonly MemoryRule[], incoming: MemoryRule, now: number): Conflict[] {
  return rules.filter((r) => live(r, now) && r.id !== incoming.id && norm(r.setting) === norm(incoming.setting) && norm(r.value) !== norm(incoming.value) && overlaps(r.scope, incoming.scope))
    .map((existing) => ({ incoming, existing }));
}

/** The rules a task sees: one per setting, the most specific live one; other projects' exceptions never appear. */
export function effectiveRules(rules: readonly MemoryRule[], ctx: Context): MemoryRule[] {
  const best = new Map<string, MemoryRule>();
  for (const r of rules) {
    if (!live(r, ctx.now) || !applies(r.scope, ctx)) continue;
    const key = norm(r.setting);
    const held = best.get(key);
    if (!held || rank(r.scope) > rank(held.scope) || (rank(r.scope) === rank(held.scope) && r.at > held.at)) best.set(key, r);
  }
  return [...best.values()];
}

export function scopeLabel(s: RuleScope): string {
  return s.kind === "team" ? "Whole team" : s.kind === "project" ? `Project ${s.project}` : `Task ${s.task} in ${s.project}`;
}

const KEY = "kerr.memoryRules";
export function readRules(): MemoryRule[] { try { return JSON.parse(localStorage.getItem(KEY) ?? "[]") as MemoryRule[]; } catch { return []; } }
export function writeRules(rules: readonly MemoryRule[]): void { try { localStorage.setItem(KEY, JSON.stringify(rules)); } catch { /* this view only */ } }
