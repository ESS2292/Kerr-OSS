import { type Coder, type Event, type Job, type ModelPick, type ReviewLevel } from "./crew-engine";

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { ...init, headers: { "content-type": "application/json" } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof body?.error === "string" ? body.error : String(res.status));
  return body as T;
}

type Listener = (jobs: Job[]) => void;
const jobs = new Map<string, Job>();
const listeners = new Set<Listener>();
let pending: Promise<void> | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let lastSig = "";
let lastList: Job[] = [];
function snapshotList(): Job[] {
  const list = [...jobs.values()].sort((a, b) => b.createdAt - a.createdAt);
  const sig = list.map((j) => `${j.id}:${j.state}:${j.log.length}:${j.log.at(-1)?.at ?? 0}:${j.verification?.length ?? 0}:${j.mergeTreeHash ?? ""}:${j.testedTreeHash ?? ""}:${j.parts.map((p) => `${p.id}:${p.state}:${p.rounds}`).join(",")}`).join("|");
  if (sig !== lastSig) {
    lastSig = sig;
    lastList = list;
  }
  return lastList;
}
function emit(force = false) {
  const prev = lastList;
  const list = snapshotList();
  if (!force && list === prev) return;
  listeners.forEach((l) => l(list));
}
function schedule() {
  if (timer !== undefined || !listeners.size) return;
  const active = [...jobs.values()].some((j) => j.serverOwned && !["done", "cancelled", "failed", "needs-you", "split-approval", "final-review"].includes(j.state));
  timer = setTimeout(() => { timer = undefined; void loadJobs().catch(() => undefined); }, active ? 1_000 : document.hidden ? 60_000 : 20_000);
}
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => { if (!document.hidden && listeners.size) void loadJobs().catch(() => undefined); });
}
export function subscribeJobs(listener: Listener): () => void {
  listeners.add(listener); listener(snapshotList()); schedule();
  return () => { listeners.delete(listener); if (!listeners.size && timer !== undefined) { clearTimeout(timer); timer = undefined; } };
}
export async function loadJobs(): Promise<void> {
  if (pending) return pending;
  pending = api<{ jobs: Job[] }>("/api/kerr/jobs").then(({ jobs: list }) => { jobs.clear(); list.forEach(j => jobs.set(j.id,j)); emit(); }).finally(() => { pending = null; schedule(); });
  return pending;
}
export async function startJob(input: { repo: string; title: string; request: string; reviewLevel: ReviewLevel; lead: string; crew: Coder[]; leadModel?: ModelPick; verificationCommand?: string; journeyCommand?: string }): Promise<string> {
  const { id } = await api<{ id: string }>("/api/kerr/jobs", { method: "POST", body: JSON.stringify(input) });
  await loadJobs(); return id;
}
export async function dispatch(jobId: string, event: Event): Promise<void> {
  await api(`/api/kerr/jobs/${jobId}/event`, { method: "POST", body: JSON.stringify(event) });
  await loadJobs();
}
export const isDriving = (id: string) => jobs.get(id)?.serverOwned === true;
