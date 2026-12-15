// Agent management on MausBot's own endpoints (the ones its sidebar and bot panel use): create, rename, move between
// departments, archive, delete, and the agent's default model. Each change refreshes the roster.
import { refresh } from "./client";
import type { Selection } from "./switch-preview";

async function call<T = unknown>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { ...init, headers: { "content-type": "application/json", ...init?.headers } });
  const body = await response.json().catch(() => ({})) as { error?: string; message?: string };
  if (!response.ok) throw new Error(body.error ?? body.message ?? `Request failed (${response.status})`);
  return body as T;
}

export interface NewAgent { name: string; section?: string; title?: string; description?: string; soul?: string; color?: string; mascotBody?: string }

export async function createAgent(input: NewAgent, stableId?: string): Promise<string> {
  const { soul, ...rest } = input;
  if (stableId) {
    const { color, mascotBody, ...profile } = rest;
    type Result = { bot: { id: string; name: string; section?: string } };
    const body = { ...profile, id: stableId, name: rest.name.trim(), settings: { soul, color, mascotBody } };
    const result = await call<Result>("/api/bots", { method: "POST", body: JSON.stringify(body) }).catch(async (error) =>
      await call<Result>(`/api/bots/${encodeURIComponent(stableId)}?messages=0`).catch(() => { throw error; }));
    if (result.bot?.id !== stableId || result.bot.name !== body.name || (result.bot.section ?? "") !== (input.section ?? "")) {
      throw new Error("The existing agent no longer matches this pack.");
    }
    return result.bot.id;
  }
  const { bot } = await call<{ bot: { id: string } }>("/api/bots", { method: "POST", body: JSON.stringify({ ...rest, name: rest.name.trim() }) });
  if (soul?.trim()) await call(`/api/bots/${encodeURIComponent(bot.id)}/profile`, { method: "PATCH", body: JSON.stringify({ soul }) });
  await refresh();
  return bot.id;
}

/** A repeated request can recover the exact agent from a lost response or interrupted team setup. */
export async function createAgentOn(id: string, input: NewAgent, selection: Selection): Promise<string> {
  type Created = { bot: { id: string; name: string; section?: string; modelSelection?: Selection } };
  const { name: rawName, soul, color, mascotBody, ...profile } = input;
  const name = rawName.trim();
  let result: Created;
  try {
    result = await call<Created>("/api/bots", { method: "POST", body: JSON.stringify({
      ...profile, id, name, settings: { soul, color, mascotBody }, modelSelection: selection, requireAvailableModel: true,
    }) });
  } catch (failure) {
    const existing = await call<Created>(`/api/bots/${encodeURIComponent(id)}?messages=0`).catch(() => null);
    if (!existing) throw failure;
    result = existing;
  }
  if (result.bot?.id !== id || result.bot.name !== name || result.bot.section !== input.section
    || result.bot.modelSelection?.instanceId !== selection.instanceId || result.bot.modelSelection.model !== selection.model) {
    throw new Error(`Check ${name}'s department and model in Agents before resuming.`);
  }
  await refresh();
  return id;
}

export async function updateAgent(id: string, patch: { name?: string; title?: string; description?: string }): Promise<void> {
  await call(`/api/bots/${encodeURIComponent(id)}/profile`, { method: "PATCH", body: JSON.stringify(patch) });
  await refresh();
}

/** Moves agents into a department (made if new); "" takes them back to General. */
export async function moveToDepartment(ids: string[], department: string): Promise<void> {
  await call("/api/sidebar-sections", { method: "POST", body: JSON.stringify({ name: department, botIds: ids }) });
  await refresh();
}

export async function renameDepartment(from: string, to: string): Promise<void> {
  await call(`/api/sidebar-sections?section=${encodeURIComponent(from)}`, { method: "PATCH", body: JSON.stringify({ name: to.trim() }) });
  await refresh();
}

export async function loadDepartments(): Promise<string[]> {
  return (await call<{ sections?: string[] }>("/api/sidebar-sections")).sections ?? [];
}

/** Hidden, not gone: MausBot keeps archived bots and can bring them back. */
export async function archiveAgent(id: string): Promise<void> {
  await call(`/api/bots/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ hidden: true, chiefOfStaff: false }) });
  await refresh();
}

export async function deleteAgent(id: string): Promise<void> {
  await call(`/api/bots/${encodeURIComponent(id)}`, { method: "DELETE" });
  await refresh();
}

export async function deleteRoom(id: string): Promise<void> {
  await call(`/api/groups/${encodeURIComponent(id)}`, { method: "DELETE" });
  await refresh();
}

export async function deleteDepartment(name: string): Promise<void> {
  await call(`/api/sidebar-sections?section=${encodeURIComponent(name)}`, { method: "DELETE" });
  await refresh();
}

/** The model the agent starts new work on: set on its main thread and made its default, as MausBot's picker does. */
export async function setDefaultModel(id: string, mainThread: string, selection: Selection): Promise<void> {
  await call(`/api/bots/${encodeURIComponent(id)}/tasks/${encodeURIComponent(mainThread)}`, { method: "PATCH", body: JSON.stringify({ modelSelection: selection, updateBotDefault: true }) });
  await refresh();
}

export async function skillCount(id: string): Promise<number | null> {
  try {
    const body = await call<{ skills?: unknown[] }>(`/api/bots/${encodeURIComponent(id)}/skills`);
    return Array.isArray(body.skills) ? body.skills.length : null;
  } catch { return null; }
}
