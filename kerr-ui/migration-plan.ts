export interface MigrationCandidate {
  id: string;
  harness: string;
  kind: "memory" | "config";
  title: string;
  path: string;
  bytes: number;
  preview: string;
  content?: string;
}

export interface AgentImport {
  sourceId: string;
  name: string;
  section: string;
  title: string;
  description: string;
  soul: string;
}

export function agentNameFor(harness: string, title: string): string {
  return `${harness.trim()} · ${title.trim()}`;
}

/** Config files are listed for visibility but never imported, so credentials cannot leak into prompts. */
export function buildImportPlan(candidates: MigrationCandidate[]): AgentImport[] {
  return candidates
    .filter((c) => c.kind === "memory" && typeof c.content === "string" && c.content.trim().length > 0)
    .map((c) => ({
      sourceId: c.id,
      name: agentNameFor(c.harness, c.title),
      section: "Imported",
      title: `Imported from ${c.harness}`,
      description: c.path,
      soul: c.content!.trim(),
    }));
}
