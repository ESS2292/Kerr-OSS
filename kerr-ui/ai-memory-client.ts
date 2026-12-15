// Client for Kerr's local akitaonrails/ai-memory bridge (/api/kerr/memory/*).
// All live turn hooks (briefing, handoff) fail open and never throw, so an offline daemon never blocks chat or Code.

export interface MemorySettings {
  mcpEnabled: boolean;
  autoBriefing: boolean;
  autoHandoff: boolean;
}

export interface MemoryPageSummary {
  path: string;
  title: string;
  updatedAt: string;
  kind?: string;
}

export interface MemoryHandoffItem {
  id: string;
  fromAgent: string;
  summary: string;
  createdAt: string;
  state: string;
  openQuestions: string[];
  nextSteps: string[];
}

export interface MemoryStatus {
  installed: boolean;
  running: boolean;
  dataDir: string | null;
  baseUrl: string;
  mcpMounted: boolean;
  mcpEnabledInConfig: boolean;
  settings: MemorySettings;
  counts: {
    pagesLatest: number;
    pagesAll: number;
    sessions: number;
    observations: number;
  } | null;
  scope: { workspace: string; project: string } | null;
  recentPages: MemoryPageSummary[];
  handoffs: MemoryHandoffItem[];
  error?: string;
  mountWarning?: string;
}

export interface MemoryQueryHit {
  path: string;
  title: string;
  excerpt: string;
  score?: number;
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { ...init, headers: { "content-type": "application/json" } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof body?.error === "string" ? body.error : `HTTP ${res.status}`);
  return body as T;
}

export function loadMemoryStatus(): Promise<MemoryStatus> {
  return req<MemoryStatus>("/api/kerr/memory/status");
}

export function updateMemorySettings(patch: Partial<MemorySettings>): Promise<MemoryStatus> {
  return req<MemoryStatus>("/api/kerr/memory/settings", { method: "POST", body: JSON.stringify(patch) });
}

export function parseQueryHits(payload: unknown): MemoryQueryHit[] {
  const root = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : null;
  const data = root?.data && typeof root.data === "object" ? (root.data as Record<string, unknown>) : root;
  const raw = Array.isArray(data?.results) ? data.results
    : Array.isArray(data?.hits) ? data.hits
      : Array.isArray(data?.pages) ? data.pages
        : Array.isArray(data) ? data : [];
  return raw
    .filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object")
    .map((row) => ({
      path: String(row.path ?? ""),
      title: String(row.title ?? row.path ?? "Untitled"),
      excerpt: String(row.snippet ?? row.excerpt ?? row.summary ?? row.body ?? "").slice(0, 260),
      ...(typeof row.score === "number" ? { score: row.score } : typeof row.relevance === "number" ? { score: row.relevance } : {}),
    }))
    .filter((hit) => hit.path || hit.title);
}

export async function queryMemory(q: string, project?: string): Promise<{ ok: boolean; hits: MemoryQueryHit[]; error?: string }> {
  const params = new URLSearchParams({ q: q.trim() });
  if (project) params.set("project", project);
  const res = await req<{ ok?: boolean; data?: unknown; error?: string }>(`/api/kerr/memory/query?${params.toString()}`);
  if (res.ok === false) return { ok: false, hits: [], error: res.error };
  return { ok: true, hits: parseQueryHits(res) };
}

export async function readMemoryPage(path: string): Promise<{ ok: boolean; title: string; body: string; error?: string }> {
  const res = await req<{ ok?: boolean; data?: Record<string, unknown>; text?: string; error?: string }>(
    `/api/kerr/memory/page?path=${encodeURIComponent(path)}`,
  );
  if (res.ok === false) return { ok: false, title: path, body: "", error: res.error };
  const data = res.data;
  const body = typeof data?.content === "string" ? data.content
    : typeof data?.body === "string" ? data.body
      : typeof res.text === "string" ? res.text : JSON.stringify(data ?? {}, null, 2);
  const title = typeof data?.title === "string" && data.title ? data.title : path;
  return { ok: true, title, body };
}

/** Fail-open: returns a compact wiki briefing string for a project folder, or null if offline/disabled/empty. */
export async function fetchMemoryBriefing(cwd: string | null | undefined): Promise<string | null> {
  if (!cwd?.trim()) return null;
  try {
    const res = await req<{ ok?: boolean; note?: string | null }>("/api/kerr/memory/briefing", {
      method: "POST",
      body: JSON.stringify({ cwd }),
    });
    return res.ok && typeof res.note === "string" && res.note.trim() ? res.note : null;
  } catch {
    return null;
  }
}

/** Fail-open: records a structured cross-engine handoff in ai-memory when switching engines. */
export async function beginMemoryHandoff(input: {
  summary: string;
  nextSteps?: string[];
  filesTouched?: string[];
  cwd?: string | null;
}): Promise<boolean> {
  if (!input.summary.trim()) return false;
  try {
    const res = await req<{ ok?: boolean }>("/api/kerr/memory/handoff", {
      method: "POST",
      body: JSON.stringify({
        action: "begin",
        summary: input.summary,
        nextSteps: input.nextSteps ?? [],
        filesTouched: input.filesTouched ?? [],
        ...(input.cwd ? { cwd: input.cwd } : {}),
      }),
    });
    return res.ok === true;
  } catch {
    return false;
  }
}

export async function acceptMemoryHandoff(handoffId: string, cwd?: string | null): Promise<{ ok: boolean; error?: string }> {
  return req<{ ok: boolean; error?: string }>("/api/kerr/memory/handoff", {
    method: "POST",
    body: JSON.stringify({ action: "accept", handoffId, ...(cwd ? { cwd } : {}) }),
  });
}

export async function consolidateMemory(): Promise<{ ok: boolean; summary: string; error?: string }> {
  const res = await req<{ ok?: boolean; data?: unknown; text?: string; error?: string }>("/api/kerr/memory/consolidate", {
    method: "POST",
    body: JSON.stringify({}),
  });
  if (res.ok === false) return { ok: false, summary: "", error: res.error };
  return { ok: true, summary: res.text?.slice(0, 300) || "Consolidation complete." };
}

export async function saveMemoryPage(input: {
  title: string;
  body: string;
  mode?: string;
  tags?: string[];
}): Promise<{ ok: boolean; path?: string; error?: string }> {
  try {
    return await req<{ ok: boolean; path?: string; error?: string }>("/api/kerr/memory/save", {
      method: "POST",
      body: JSON.stringify(input),
    });
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function lintMemory(): Promise<{ ok: boolean; summary: string; error?: string }> {
  const res = await req<{ ok?: boolean; data?: unknown; text?: string; error?: string }>("/api/kerr/memory/lint", {
    method: "POST",
    body: JSON.stringify({}),
  });
  if (res.ok === false) return { ok: false, summary: "", error: res.error };
  return { ok: true, summary: res.text?.slice(0, 300) || "Lint complete." };
}
