import {
  packInstallPlan,
  validatePack,
  type PackAgent,
  type PackManifest,
  type PackSkill,
  type PlannedRoutine,
} from "./packs";

export interface PackMemoryPage {
  title: string;
  body: string;
}

export interface PackInstallDeps {
  createAgent: (agent: PackAgent, key: string) => unknown | Promise<unknown>;
  createRoutine: (routine: PlannedRoutine, key: string) => unknown | Promise<unknown>;
  installSkill?: (skill: PackSkill, key: string) => unknown | Promise<unknown>;
  saveMemoryPage?: (page: PackMemoryPage, key: string) => unknown | Promise<unknown>;
}

export interface PackProgress {
  ownerId: string;
  completed: ReadonlySet<string>;
  markCompleted: (key: string) => void;
}

export interface PackInstallFailure {
  item: string;
  error: string;
}

export interface PackInstallSkip {
  item: string;
  reason: string;
}

export interface PackInstallResult {
  installed: string[];
  failed: PackInstallFailure[];
  skipped: PackInstallSkip[];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Install a pack as data: create agents, skills and paused routines. There is
 * no connector dependency to call and no code path that enables a routine, so
 * connector authorization and scheduling always stay with the person.
 * One failed item never stops the rest.
 */
export async function installPack(
  manifest: PackManifest,
  deps: PackInstallDeps,
  progress?: PackProgress,
): Promise<PackInstallResult> {
  const result: PackInstallResult = { installed: [], failed: [], skipped: [] };
  const validation = validatePack(manifest);
  if (!validation.ok) {
    const packId = typeof manifest?.id === "string" && manifest.id.trim() ? manifest.id : "unknown";
    result.failed.push({ item: `pack:${packId}`, error: validation.errors.join("; ") });
    return result;
  }

  const plan = packInstallPlan(manifest);
  const completed = new Set(progress?.completed);
  const apply = async (item: string, run: (key: string) => unknown | Promise<unknown>) => {
    const seed = JSON.stringify([progress?.ownerId ?? "", manifest.id, manifest.version, item]);
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(seed));
    const key = "kerr-pack-" + Array.from(new Uint8Array(bytes).subarray(0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("");
    if (completed.has(key)) {
      result.skipped.push({ item, reason: "Already installed for this agent" });
      return true;
    }
    try {
      await run(key);
      completed.add(key);
      progress?.markCompleted(key);
      result.installed.push(item);
      return true;
    } catch (error) {
      result.failed.push({ item, error: errorMessage(error) });
      return false;
    }
  };

  for (const agent of plan.agents) {
    const item = `agent:${agent.name}`;
    if (!await apply(item, key => deps.createAgent(agent, key))) continue;
    const savePage = deps.saveMemoryPage;
    if (savePage) {
      await apply(`memory:${agent.name}`, key => savePage({ title: `${manifest.name}: ${agent.title}`, body: agent.soul }, key));
    }
  }

  for (const skill of plan.skills) {
    const item = `skill:${skill.name}`;
    const installSkill = deps.installSkill;
    if (!installSkill) {
      result.skipped.push({ item, reason: "skill installation is not available" });
      continue;
    }
    await apply(item, key => installSkill(skill, key));
  }

  for (const routine of plan.routines) {
    await apply(`routine:${routine.name}`, key => deps.createRoutine(routine, key));
  }

  for (const connector of plan.connectors) {
    // Deliberately no auth, fetch or token exchange: a pack cannot connect anything.
    result.skipped.push({
      item: `connector:${connector.id}`,
      reason: `${connector.label} stays disconnected until you connect it`,
    });
  }

  return result;
}
