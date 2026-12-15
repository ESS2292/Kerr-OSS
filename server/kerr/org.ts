// Kerr's chain of command: department heads, reporting lines, role cards and delegated approvals.
// Departments are MausBot "sections"; the Chief of Staff is MausBot's chiefOfStaff flag unless Kerr names one.
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const APPROVAL_LEVELS = ["off", "routine", "most", "everything"] as const;
export type ApprovalLevel = (typeof APPROVAL_LEVELS)[number];
export type RoleCard = { does: string; accepts: string; handsOffTo: string[] };
export type ManagerApproval = { level: ApprovalLevel; weeklyCapUsd: number | null };
export type OrgState = {
  chief: string | null;
  heads: Record<string, string>;
  reportsTo: Record<string, string>;
  roles: Record<string, RoleCard>;
  approvals: Record<string, ManagerApproval>;
};
export type OrgBot = { id: string; section?: string; chiefOfStaff?: boolean };
type Patchable<T> = { [K in keyof T]?: T[K] | null };
export type OrgPatch = {
  chief?: string | null;
  heads?: Patchable<Record<string, string>>;
  reportsTo?: Patchable<Record<string, string>>;
  roles?: Patchable<Record<string, RoleCard>>;
  approvals?: Patchable<Record<string, ManagerApproval>>;
};

export const emptyOrg = (): OrgState => ({ chief: null, heads: {}, reportsTo: {}, roles: {}, approvals: {} });

const file = (dir: string) => join(dir, "kerr", "org.json");
const orgCache = new Map<string, { mtimeMs: number; size: number; value: OrgState }>();

export function readOrg(dir: string): OrgState {
  const path = file(dir);
  try {
    const st = statSync(path);
    const hit = orgCache.get(path);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return structuredClone(hit.value);
    const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<OrgState>;
    const value: OrgState = { ...emptyOrg(), ...raw };
    orgCache.set(path, { mtimeMs: st.mtimeMs, size: st.size, value });
    return structuredClone(value);
  } catch {
    orgCache.delete(path);
    return emptyOrg();
  }
}

export function writeOrg(dir: string, next: OrgState): void {
  const path = file(dir);
  mkdirSync(join(dir, "kerr"), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2));
  renameSync(tmp, path);
  try {
    const st = statSync(path);
    orgCache.set(path, { mtimeMs: st.mtimeMs, size: st.size, value: structuredClone(next) });
  } catch {
    orgCache.delete(path);
  }
}

export const departmentOf = (bot: OrgBot | undefined) => (bot?.section ?? "").trim() || "General";

export function chiefOf(state: OrgState, bots: OrgBot[]): string | null {
  const ids = new Set(bots.map((b) => b.id));
  if (state.chief && ids.has(state.chief)) return state.chief;
  return bots.find((b) => b.chiefOfStaff)?.id ?? null;
}

function headOf(department: string, state: OrgState, bots: OrgBot[]): string | null {
  const head = state.heads[department];
  return head && bots.some((b) => b.id === head) ? head : null;
}

export function managerOf(botId: string, state: OrgState, bots: OrgBot[]): string | null {
  const known = new Set(bots.map((b) => b.id));
  const explicit = state.reportsTo[botId];
  if (explicit && known.has(explicit) && explicit !== botId) return explicit;
  const chief = chiefOf(state, bots);
  if (botId === chief) return null;
  const head = headOf(departmentOf(bots.find((b) => b.id === botId)), state, bots);
  if (head && head !== botId) return head;
  return chief;
}

function dedupe(path: (string | null)[]): string[] {
  const out: string[] = [];
  for (const id of path) if (id && out[out.length - 1] !== id && !out.includes(id)) out.push(id);
  return out;
}

/** The hops a request travels: sender, own head, Chief of Staff, target head, target. Same department skips the Chief. */
export function chainBetween(fromBotId: string, toBotId: string, state: OrgState, bots: OrgBot[]): string[] {
  const byId = new Map(bots.map((b) => [b.id, b]));
  const fromDept = departmentOf(byId.get(fromBotId));
  const toDept = departmentOf(byId.get(toBotId));
  const fromHead = headOf(fromDept, state, bots);
  const toHead = headOf(toDept, state, bots);
  if (fromDept === toDept) return dedupe([fromBotId, fromHead, toBotId]);
  return dedupe([fromBotId, fromHead, chiefOf(state, bots), toHead, toBotId]);
}

function merge<T>(current: Record<string, T>, patch: Patchable<Record<string, T>> | undefined): Record<string, T> {
  const out = { ...current };
  for (const [key, value] of Object.entries(patch ?? {})) {
    if (value === null || value === undefined) delete out[key];
    else out[key] = value as T;
  }
  return out;
}

function loops(reportsTo: Record<string, string>): boolean {
  for (const start of Object.keys(reportsTo)) {
    const seen = new Set<string>([start]);
    let at = reportsTo[start];
    while (at) {
      if (seen.has(at)) return true;
      seen.add(at);
      at = reportsTo[at];
    }
  }
  return false;
}

export function applyOrgPatch(state: OrgState, patch: OrgPatch, bots: OrgBot[]): { ok: true; state: OrgState } | { ok: false; error: string } {
  const known = new Set(bots.map((b) => b.id));
  const next: OrgState = {
    chief: patch.chief === undefined ? state.chief : patch.chief,
    heads: merge(state.heads, patch.heads),
    reportsTo: merge(state.reportsTo, patch.reportsTo),
    roles: merge(state.roles, patch.roles),
    approvals: merge(state.approvals, patch.approvals),
  };
  const mentioned = [
    ...(patch.chief ? [patch.chief] : []),
    ...Object.values(patch.heads ?? {}),
    ...Object.entries(patch.reportsTo ?? {}).flatMap(([k, v]) => (v ? [k, v] : [])),
  ].filter((id): id is string => typeof id === "string");
  const unknown = mentioned.find((id) => !known.has(id));
  if (unknown) return { ok: false, error: `Unknown agent: ${unknown}` };
  if (loops(next.reportsTo)) return { ok: false, error: "That would make a reporting loop" };
  for (const [, approval] of Object.entries(patch.approvals ?? {})) {
    if (!approval) continue;
    if (!APPROVAL_LEVELS.includes(approval.level)) return { ok: false, error: "Unknown approval level" };
    if (approval.weeklyCapUsd !== null && !(Number.isFinite(approval.weeklyCapUsd) && approval.weeklyCapUsd >= 0)) return { ok: false, error: "Cap must be zero or more" };
  }
  for (const [id, role] of Object.entries(patch.roles ?? {})) {
    if (!role) continue;
    next.roles[id] = { does: String(role.does ?? "").slice(0, 500), accepts: String(role.accepts ?? "").slice(0, 500), handsOffTo: (role.handsOffTo ?? []).filter((target) => known.has(target) && target !== id) };
  }
  return { ok: true, state: next };
}

export const orgFileExists = (dir: string) => existsSync(file(dir));
