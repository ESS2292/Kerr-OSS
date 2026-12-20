// Kerr-only server calls: the org chart, Code tab projects and the engine import from OpenMausBot.
import type { OrgState } from "./org-view";
import { invalidateRoomCache } from "./chats-client";

async function api<T>(path: string, init?: RequestInit, timeoutMs = 20_000): Promise<T> {
  const ctrl = new AbortController();
  const outer = init?.signal;
  const onOuter = () => ctrl.abort(outer?.reason);
  if (outer) {
    if (outer.aborted) ctrl.abort(outer.reason);
    else outer.addEventListener("abort", onOuter, { once: true });
  }
  const timer = timeoutMs > 0 ? setTimeout(() => ctrl.abort(), timeoutMs) : undefined;
  try {
    const res = await fetch(path, { ...init, signal: ctrl.signal, headers: { "content-type": "application/json", ...init?.headers } });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(typeof body?.error === "string" ? body.error : `${res.status} ${res.statusText}`);
    return body as T;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (outer) outer.removeEventListener("abort", onOuter);
  }
}

let orgCache: { at: number; data: OrgState } | null = null;
let orgInflight: Promise<OrgState> | null = null;
/** Reads the org state, coalescing concurrent callers and caching for 4s across tabs. */
export function loadOrg(fresh = false): Promise<OrgState> {
  if (!fresh && orgCache && Date.now() - orgCache.at < 4_000) return Promise.resolve(orgCache.data);
  if (orgInflight) return orgInflight;
  orgInflight = api<{ org: OrgState }>("/api/kerr/org")
    .then((r) => {
      orgCache = { at: Date.now(), data: r.org };
      return r.org;
    })
    .finally(() => { orgInflight = null; });
  return orgInflight;
}

type Patch<T> = { [K in keyof T]?: T[K] | null };
export type OrgPatch = {
  chief?: string | null;
  heads?: Patch<OrgState["heads"]>;
  reportsTo?: Patch<OrgState["reportsTo"]>;
  roles?: Patch<OrgState["roles"]>;
  approvals?: Patch<OrgState["approvals"]>;
};
export const patchOrg = (patch: OrgPatch) => api<{ org: OrgState }>("/api/kerr/org", { method: "PATCH", body: JSON.stringify(patch) }).then((r) => {
  orgCache = { at: Date.now(), data: r.org };
  return r.org;
});

export type Project = { path: string; name: string; branch: string | null; dirty: boolean | null; git: boolean; scratch?: boolean; worktrees?: { path: string; branch: string }[] };
export type KerrProjectScript = {
  id: string;
  name: string;
  command: string;
  icon: "play" | "test" | "lint" | "configure" | "build" | "debug";
  runOnWorktreeCreate: boolean;
  async: boolean;
  stopOnSettle: boolean;
  runOnSettle: boolean;
  previewUrl?: string;
  autoOpenPreview: boolean;
};
export type KerrProjectConfig = {
  iconPath?: string;
  defaultWorktreeMode: "worktree" | "local";
  worktreeSubmodules: "recursive" | "top-level" | "none";
  ignoreRepositories: string[];
  scripts: KerrProjectScript[];
};
export type KerrProjectConfigReply =
  | { found: false; path: string; config: null }
  | { found: true; path: string; config: KerrProjectConfig; error?: undefined }
  | { found: true; path: string; config: null; error: string };
export type GitCheckpoint = {
  ref: string;
  sessionId: string;
  turnId: string;
  commit: string;
  createdAt: string;
  message: string;
};
export function loadProjects(cwds: string[]): Promise<Project[]> {
  const query = [...new Set(cwds)].map((c) => `cwd=${encodeURIComponent(c)}`).join("&");
  return api<{ projects: Project[] }>(`/api/kerr/projects${query ? `?${query}` : ""}`).then((r) => r.projects);
}
/** Code's own sessions (started in Code or promoted from Agents). Every change is announced so the window updates at once. */
export type CodeThreadsReply = { threads: string[]; seeded: boolean; worktreeRoot: string };
export const CODE_THREADS_EVENT = "kerr:code-threads";
const announce = (r: CodeThreadsReply) => { window.dispatchEvent(new CustomEvent<CodeThreadsReply>(CODE_THREADS_EVENT, { detail: r })); return r; };
export const loadCodeThreads = () => api<CodeThreadsReply>("/api/kerr/code-threads").then(announce);
/** Marks sessions as Code's; with `project`, also saves that folder as a Code project (promoting an agent chat). */
export const markCodeThreads = (threadIds: string[], project?: string) =>
  api<CodeThreadsReply>("/api/kerr/code-threads", { method: "POST", body: JSON.stringify({ threadIds, ...(project ? { project } : {}) }) }).then(announce);
export const seedCodeThreads = (seed: { threadId: string; cwd: string }[]) =>
  api<CodeThreadsReply>("/api/kerr/code-threads", { method: "POST", body: JSON.stringify({ seed }) }).then(announce);
export const addProject = (path: string) => api("/api/kerr/projects", { method: "POST", body: JSON.stringify({ path }) });
export const hideProject = (path: string) => api("/api/kerr/projects", { method: "DELETE", body: JSON.stringify({ path }) });
export const createScratchProject = (label?: string) =>
  api<{ ok: true; path: string; name: string }>("/api/kerr/projects/scratch", {
    method: "POST",
    body: JSON.stringify(label ? { label } : {}),
  });
export const loadProjectConfig = (cwd: string) =>
  api<KerrProjectConfigReply>(`/api/kerr/projects/config?cwd=${encodeURIComponent(cwd)}`);
export const listGitCheckpoints = (cwd: string, sessionId?: string) => {
  const qs = new URLSearchParams({ cwd });
  if (sessionId) qs.set("sessionId", sessionId);
  return api<{ checkpoints: GitCheckpoint[] }>(`/api/kerr/git/checkpoints?${qs.toString()}`).then((r) => r.checkpoints);
};
export const createGitCheckpoint = (cwd: string, sessionId: string, message?: string) =>
  api<{ ok: true; checkpoint: GitCheckpoint }>("/api/kerr/git/checkpoints", {
    method: "POST",
    body: JSON.stringify({ cwd, sessionId, ...(message ? { message } : {}) }),
  });
export const restoreGitCheckpoint = (cwd: string, ref: string) =>
  api<{ ok: true; restoredRef: string; safetyRef?: string }>("/api/kerr/git/checkpoints/restore", {
    method: "POST",
    body: JSON.stringify({ cwd, ref }),
  });

export type ImportReport = { ran: boolean; at: string; copied: string[]; settings: string[]; skipped: { what: string; why: string }[] };
export const lastImport = () => api<{ report: ImportReport | null }>("/api/kerr/import-engines").then((r) => r.report);

/** Copies OpenMausBot's engines into Kerr, then applies each carried-over CLI path through the normal engine settings route. */
export async function importEngines(): Promise<{ report: ImportReport; applied: string[]; failed: { id: string; error: string }[] }> {
  const { report, pendingCli } = await api<{ report: ImportReport; pendingCli: Record<string, string> }>("/api/kerr/import-engines", { method: "POST" });
  const applied: string[] = [];
  const failed: { id: string; error: string }[] = [];
  for (const [id, cli] of Object.entries(pendingCli)) {
    try {
      await api(`/api/instances/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ cli }) });
      applied.push(id);
    } catch (error) {
      failed.push({ id, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return { report, applied, failed };
}

/** First run only: when Kerr has never imported, import once. Errors are swallowed; Settings › Engines and billing can run it again. */
export async function importEnginesOnFirstRun(): Promise<void> {
  try {
    if ((await lastImport()) === null) await importEngines();
  } catch { /* shown in Settings › Engines and billing */ }
}

export type Billing = "subscriptions-only" | "allow-metered";
let settingsCache: { at: number; data: { billing: Billing } } | null = null;
let settingsInflight: Promise<{ billing: Billing }> | null = null;

/** Settings are read by several tabs; share one request briefly so Agents opens from cache. */
export const loadSettings = (): Promise<{ billing: Billing }> => {
  if (settingsCache && Date.now() - settingsCache.at < 4_000) return Promise.resolve(settingsCache.data);
  if (settingsInflight) return settingsInflight;
  settingsInflight = api<{ settings: { billing: Billing } }>("/api/kerr/settings")
    .then((r) => { settingsCache = { at: Date.now(), data: r.settings }; return r.settings; })
    .finally(() => { settingsInflight = null; });
  return settingsInflight;
};
export const BILLING_CHANGED = "kerr:billing-changed";
export const saveBilling = (billing: Billing) => api<{ settings: { billing: Billing } }>("/api/kerr/settings", { method: "PATCH", body: JSON.stringify({ billing }) }).then((r) => {
  invalidateRoomCache();
  window.dispatchEvent(new Event(BILLING_CHANGED));
  return r.settings;
});

export type WorktreeResult = { ok: true; path: string; branch: string } | { ok: false; reason: string };
/** A separate copy of the repo on its own branch, the default for a new Code session. A refusal is returned, not thrown. */
export async function makeWorktree(repo: string, title: string): Promise<WorktreeResult> {
  const res = await fetch("/api/kerr/worktrees", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ repo, title }) });
  const body = await res.json().catch(() => ({}));
  if (res.status === 409) return body as WorktreeResult;
  if (!res.ok) throw new Error(typeof body?.error === "string" ? body.error : `${res.status} ${res.statusText}`);
  return body as WorktreeResult;
}

export async function isolatedCodeFolder(repo: string, title: string): Promise<string> {
  const made = await makeWorktree(repo, title);
  if (made.ok && made.path) return made.path;
  const reason = !made.ok ? made.reason : undefined;
  throw new Error(`Could not create a separate copy for “${title}”. ${reason ?? "Kerr did not receive a worktree path."} No session started in the original folder.`);
}
