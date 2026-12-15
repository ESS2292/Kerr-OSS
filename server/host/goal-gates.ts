import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  DEFAULT_GATE_OUTPUT_TAIL,
  FREEZE_CACHE_DIRS,
  MAX_FROZEN_ENTRIES,
  type FreezeManifest,
  type FrozenChange,
  type GoalGateRecord,
  type GoalGateRun,
  type GoalGateSpec,
} from "../../shared/goal-gates.ts";
import { writeFileAtomic } from "../atomic.ts";
import { runCommand } from "../kerr/run-command.ts";

export type { GoalGateSpec } from "../../shared/goal-gates.ts";

function slash(path: string): string {
  return path.split(sep).join("/");
}

function digest(text: string | Buffer): string {
  return createHash("sha256").update(text).digest("hex");
}

function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function fileEntries(target: string, prefix: string, files: Record<string, string>, count: { n: number }): void {
  for (const entry of readdirSync(target, { withFileTypes: true })) {
    if (FREEZE_CACHE_DIRS.has(entry.name)) continue;
    const full = join(target, entry.name);
    const rel = `${prefix}${entry.name}`;
    if (entry.isSymbolicLink()) throw new Error(`Freeze paths may not contain symlinks: ${rel}`);
    if (entry.isDirectory()) {
      count.n += 1;
      if (count.n > MAX_FROZEN_ENTRIES) throw new Error(`A frozen directory may contain at most ${MAX_FROZEN_ENTRIES} entries`);
      fileEntries(full, `${rel}/`, files, count);
      continue;
    }
    if (!entry.isFile()) continue;
    count.n += 1;
    if (count.n > MAX_FROZEN_ENTRIES) throw new Error(`A frozen directory may contain at most ${MAX_FROZEN_ENTRIES} entries`);
    files[rel] = digest(readFileSync(full));
  }
}

function snapshotPath(root: string, path: string): FreezeManifest["paths"][number] {
  const resolved = resolve(root, path);
  if (!inside(root, resolved)) throw new Error(`Freeze path is outside the project: ${path}`);
  if (!existsSync(resolved)) throw new Error(`Freeze path does not exist: ${path}`);
  const stat = lstatSync(resolved);
  if (stat.isSymbolicLink()) throw new Error(`Freeze path may not be a symlink: ${path}`);
  const rel = slash(relative(root, resolved));
  if (stat.isFile()) {
    return { path: rel, kind: "file", sha256: digest(readFileSync(resolved)), files: { [rel]: digest(readFileSync(resolved)) } };
  }
  if (!stat.isDirectory()) throw new Error(`Freeze path is not a file or directory: ${path}`);
  if (existsSync(join(resolved, ".git"))) throw new Error(`Freeze the files, not a repository: ${path}`);
  const files: Record<string, string> = {};
  fileEntries(resolved, rel ? `${rel}/` : "", files, { n: 0 });
  return { path: rel, kind: "directory", sha256: digest(JSON.stringify(files)), files };
}

export function snapshotFrozenPaths(root: string, paths: readonly string[], now = Date.now()): FreezeManifest {
  const realRoot = realpathSync(root);
  return { version: 1, root: realRoot, createdAt: now, paths: paths.map((path) => snapshotPath(realRoot, path)) };
}

function compareEntry(root: string, entry: FreezeManifest["paths"][number]): FrozenChange[] {
  const changes: FrozenChange[] = [];
  const resolved = resolve(root, entry.path);
  const exists = existsSync(resolved);
  if (entry.kind === "file") {
    if (!exists) return [{ path: entry.path, kind: "removed" }];
    if (!lstatSync(resolved).isFile()) return [{ path: entry.path, kind: "changed" }];
    return digest(readFileSync(resolved)) === entry.sha256 ? [] : [{ path: entry.path, kind: "changed" }];
  }
  if (!exists) return [{ path: entry.path, kind: "removed" }];
  if (!lstatSync(resolved).isDirectory()) return [{ path: entry.path, kind: "changed" }];
  const current: Record<string, string> = {};
  fileEntries(resolved, entry.path ? `${entry.path}/` : "", current, { n: 0 });
  for (const [path, hash] of Object.entries(entry.files)) {
    if (!(path in current)) changes.push({ path, kind: "removed" });
    else if (current[path] !== hash) changes.push({ path, kind: "changed" });
  }
  for (const path of Object.keys(current)) {
    if (!(path in entry.files)) changes.push({ path, kind: "added" });
  }
  return changes;
}

export function compareFrozenPaths(manifest: FreezeManifest): FrozenChange[] {
  const changes = manifest.paths.flatMap((entry) => compareEntry(manifest.root, entry));
  const seen = new Set<string>();
  return changes
    .filter((change) => {
      const key = `${change.kind}\0${change.path}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => a.path.localeCompare(b.path) || a.kind.localeCompare(b.kind));
}

function tail(text: string, max: number): string {
  return text.length <= max ? text : text.slice(-max);
}

function checkFreezeIntegrity(manifest: FreezeManifest | undefined): { changes: FrozenChange[]; error?: string } {
  if (!manifest) return { changes: [] };
  try {
    return { changes: compareFrozenPaths(manifest) };
  } catch (error) {
    return {
      changes: [{ path: manifest.paths[0]?.path ?? ".", kind: "changed" }],
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function freezeFailureSummary(phase: "before" | "after", changes: readonly FrozenChange[], error?: string): string {
  if (error) return `Frozen verification inputs check failed (${phase} attempt): ${error}`;
  const prefix = phase === "before"
    ? "Frozen verification inputs changed"
    : "Frozen verification inputs changed during verification";
  return `${prefix}: ${changes.map((change) => `${change.kind} ${change.path}`).join(", ")}`;
}

export async function runGoalGates(
  specs: readonly GoalGateSpec[],
  options: { manifests?: Readonly<Record<string, FreezeManifest>>; outputTailChars?: number; signal?: AbortSignal } = {},
): Promise<GoalGateRun[]> {
  const outputTailChars = options.outputTailChars ?? DEFAULT_GATE_OUTPUT_TAIL;
  const runs: GoalGateRun[] = [];
  for (const spec of specs) {
    const started = Date.now();
    const manifest = options.manifests?.[spec.id];
    const attemptsAllowed = Math.max(1, Math.floor(spec.retries) + 1);
    let attempt = 0;
    let last: { code: number | null; output: string; timedOut: boolean } = { code: null, output: "", timedOut: false };
    let freezeChanges: FrozenChange[] = [];
    let freezeNote = "";
    while (attempt < attemptsAllowed) {
      if (options.signal?.aborted) break;
      const before = checkFreezeIntegrity(manifest);
      if (before.changes.length) {
        attempt = Math.max(1, attempt + 1);
        freezeChanges = before.changes;
        freezeNote = freezeFailureSummary("before", before.changes, before.error);
        break;
      }
      attempt += 1;
      last = await runCommand(spec.cwd, spec.command, { timeoutMs: spec.timeoutMs });
      const after = checkFreezeIntegrity(manifest);
      if (after.changes.length) {
        freezeChanges = after.changes;
        freezeNote = freezeFailureSummary("after", after.changes, after.error);
        break;
      }
      if (last.code === 0 && !last.timedOut) break;
    }
    const passed = freezeChanges.length === 0 && last.code === 0 && !last.timedOut && !options.signal?.aborted;
    const rawOutput = freezeNote
      ? (last.output.trim() ? `${freezeNote}\n${last.output}` : freezeNote)
      : last.output;
    runs.push({
      id: spec.id,
      status: passed ? "passed" : "failed",
      attempts: attempt,
      exitCode: freezeChanges.length > 0 && last.code === 0 ? null : last.code,
      outputTail: tail(rawOutput, outputTailChars),
      freezeChanges,
      durationMs: Date.now() - started,
      ...(last.timedOut ? { timedOut: true } : {}),
    });
    if (options.signal?.aborted) break;
  }
  return runs;
}

export interface GoalGateStore {
  get(goalId: string): GoalGateRecord | null;
  saveSpecs(goalId: string, specs: readonly GoalGateSpec[]): GoalGateRecord;
  recordRuns(goalId: string, runs: readonly GoalGateRun[]): GoalGateRecord;
  saveManifests(goalId: string, manifests: Readonly<Record<string, FreezeManifest>>): GoalGateRecord;
  manifests(goalId: string): Record<string, FreezeManifest>;
}

/** Small JSON store, one record per goal. Writes are atomic and never include command output beyond the tail. */
export function createGoalGateStore(dataDir: string): GoalGateStore {
  const dir = join(dataDir, "goal-gates");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, "goals.json");
  let records: Record<string, GoalGateRecord & { manifests?: Record<string, FreezeManifest> }> = {};
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) records = parsed as typeof records;
  } catch { /* first run */ }

  const save = () => writeFileAtomic(file, `${JSON.stringify(records, null, 2)}\n`, { mode: 0o600 });
  const ensure = (goalId: string): GoalGateRecord & { manifests?: Record<string, FreezeManifest> } => {
    const existing = records[goalId];
    if (existing) return existing;
    const created: GoalGateRecord & { manifests?: Record<string, FreezeManifest> } = { goalId, specs: [], runs: [], updatedAt: Date.now() };
    records[goalId] = created;
    return created;
  };

  return {
    get: (goalId) => records[goalId] ?? null,
    saveSpecs(goalId, specs) {
      const record = ensure(goalId);
      record.specs = [...specs];
      record.updatedAt = Date.now();
      save();
      return record;
    },
    recordRuns(goalId, runs) {
      const record = ensure(goalId);
      const byId = new Map(record.runs.map((run) => [run.id, run]));
      for (const run of runs) byId.set(run.id, run);
      record.runs = [...byId.values()];
      record.updatedAt = Date.now();
      save();
      return record;
    },
    saveManifests(goalId, manifests) {
      const record = ensure(goalId);
      record.manifests = { ...manifests };
      record.updatedAt = Date.now();
      save();
      return record;
    },
    manifests: (goalId) => records[goalId]?.manifests ?? {},
  };
}

// Keep the file's directory helper referenced here for callers that build a store beside another file.
export const goalGateStoreFile = (dataDir: string): string => join(dataDir, "goal-gates", "goals.json");
export const goalGateStoreDirectory = (dataDir: string): string => dirname(goalGateStoreFile(dataDir));