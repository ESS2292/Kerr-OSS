// Model audition: what Kerr Bench actually measured for a model on your tasks, shown where you pick the model. A result
// counts only for the model fingerprint and task fixture it ran on; capability labels alone never count as a pass.
import type { Bench, BenchResult, BenchTask } from "./ops";

export type Fingerprint = { instanceId: string; model: string; contextWindow?: number | null };
export type Audition =
  | { state: "measured"; passed: number; total: number; lastAt: number; failedTasks: string[] }
  | { state: "stale"; passed: number; total: number; lastAt: number }
  | { state: "unmeasured" };

function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, "0");
}

export const fixtureRevision = (task: Pick<BenchTask, "prompt" | "check" | "cwd">) => hash(`${task.cwd}\n${task.prompt}\n${task.check}`);
export const fingerprintOf = (m: Fingerprint) => `${m.instanceId}|${m.model}|${m.contextWindow ?? "?"}`;

/** Every finished Bench result for this model, judged against the model and tasks as they are now. */
export function auditionFor(bench: Bench, model: Fingerprint): Audition {
  const configs = new Set(bench.configs.filter((c) => c.model?.instanceId === model.instanceId && c.model.model === model.model).map((c) => c.id));
  const results: (BenchResult & { fingerprint?: string; fixture?: string })[] = bench.runs.flatMap((r) => r.results).filter((r) => configs.has(r.configId) && r.endedAt && r.passed !== null);
  if (!results.length) return { state: "unmeasured" };
  const now = fingerprintOf(model);
  const fixtures = new Map(bench.tasks.map((t) => [t.id, fixtureRevision(t)]));
  const current = results.filter((r) => r.fingerprint === now && r.fixture !== undefined && r.fixture === fixtures.get(r.taskId));
  const lastAt = Math.max(...results.map((r) => r.endedAt!));
  if (!current.length) return { state: "stale", passed: results.filter((r) => r.passed).length, total: results.length, lastAt };
  const failedTasks = [...new Set(current.filter((r) => !r.passed).map((r) => bench.tasks.find((t) => t.id === r.taskId)?.title ?? r.taskId))];
  return { state: "measured", passed: current.filter((r) => r.passed).length, total: current.length, lastAt: Math.max(...current.map((r) => r.endedAt!)), failedTasks };
}

export function auditionLabel(a: Audition): string {
  if (a.state === "unmeasured") return "Not measured on your tasks";
  if (a.state === "stale") return `Measured before a change (${a.passed}/${a.total}); rerun Kerr Bench`;
  return `${a.passed}/${a.total} of your Bench tasks passed${a.failedTasks.length ? ` · failed: ${a.failedTasks.slice(0, 2).join(", ")}` : ""}`;
}

/** Whether an audition run may start: never a paid one under subscription-and-local-only, and a paid one only with consent. */
export function auditionAllowed(payer: "local" | "plan" | "metered" | "unknown", billing: "subscriptions-only" | "allow-metered" | undefined, consented: boolean): { ok: boolean; why?: string } {
  if (payer === "local" || payer === "plan") return { ok: true };
  if (billing !== "allow-metered") return { ok: false, why: "Subscription and local only is on, so a pay-per-token model can't be auditioned." };
  return consented ? { ok: true } : { ok: false, why: "This audition bills per token. Confirm before it runs." };
}
