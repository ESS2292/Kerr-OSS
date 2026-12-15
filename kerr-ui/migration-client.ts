import { createAgent } from "./agents-api";
import { buildImportPlan, type AgentImport, type MigrationCandidate } from "./migration-plan";

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { ...init, headers: { "content-type": "application/json", ...init?.headers } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof body?.error === "string" ? body.error : `HTTP ${res.status}`);
  return body as T;
}

export function scanMigration(): Promise<MigrationCandidate[]> {
  return req<{ candidates: MigrationCandidate[] }>("/api/kerr/migration").then((r) => r.candidates);
}

export function readMigration(ids: string[]): Promise<MigrationCandidate[]> {
  return req<{ candidates: MigrationCandidate[] }>("/api/kerr/migration", {
    method: "POST",
    body: JSON.stringify({ ids }),
  }).then((r) => r.candidates);
}

/** Creates the selected agents. Config candidates are skipped by buildImportPlan, so secrets never enter prompts. */
export async function importMigrationAgents(candidates: MigrationCandidate[]): Promise<{ imported: AgentImport[]; failed: { name: string; error: string }[] }> {
  const plan = buildImportPlan(candidates);
  const imported: AgentImport[] = [];
  const failed: { name: string; error: string }[] = [];
  for (const item of plan) {
    try {
      await createAgent({
        name: item.name,
        section: item.section,
        title: item.title,
        description: item.description,
        soul: item.soul,
      });
      imported.push(item);
    } catch (error) {
      failed.push({ name: item.name, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return { imported, failed };
}
