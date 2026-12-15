import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import { newJob, step, type Action, type Coder, type Event, type Job, type ModelPick, type ReviewLevel } from "../../shared/kerr-crew-engine.ts";
import { listJobs, readJob, saveJob, mergeParts, preparePartWorktree, cleanCrewCommit, inspectWorktreeTree, verifyMergedTree } from "./crews.ts";
import { commitAll, gitStatus } from "./git-actions.ts";
import { runCommand, type RunResult } from "./run-command.ts";
import { createSessionWorktree } from "./worktrees.ts";

type JournalEntry = { id: string; action: Action; status: "queued" | "running" | "settled" | "abandoned"; thread?: string };
type ManagedJob = Job & { serverOwned: true; journal: JournalEntry[] };
type StartInput = Parameters<typeof newJob>[0];
type HumanEvent = Extract<Event, { type: "approveSplit" | "approveFinal" | "recheckMerge" | "cancel" | "retry" }>;
export interface CrewHost {
  createThread(bot: string, title: string, cwd: string, model?: ModelPick): Promise<string> | string;
  run(bot: string, thread: string, text: string): Promise<{ ok: boolean; text: string }>;
  stop(bot: string, thread: string): Promise<void>;
}
export interface CrewEffects {
  worktree(job: ManagedJob, partId: string, title: string): ReturnType<typeof preparePartWorktree>;
  commit(cwd: string, message: string): ReturnType<typeof commitAll>;
  merge(job: ManagedJob, branches: string[], title: string): ReturnType<typeof mergeParts>;
  recheckMerge?(job: ManagedJob, cwd: string): ReturnType<typeof verifyMergedTree>;
  inspectTree?(cwd: string): ReturnType<typeof inspectWorktreeTree>;
  verify?(cwd: string, command: string, options: { timeoutMs: number }): Promise<RunResult>;
  cleanCommit?(cwd: string): Promise<string | null>;
  planningWorktree?(job: ManagedJob): ReturnType<typeof createSessionWorktree>;
}
const OWNER = "server-crew";
const terminal = (job: Job) => job.state === "done" || job.state === "cancelled" || job.state === "failed";
const managed = (raw: unknown): raw is ManagedJob => !!raw && typeof raw === "object" && (raw as ManagedJob).serverOwned === true && Array.isArray((raw as ManagedJob).journal);
const err = (e: unknown) => e instanceof Error ? e.message : String(e);
const jid = () => randomUUID().replace(/-/g, "");

export function validateCrewInput(raw: unknown, knownBots: string[]): Omit<StartInput, "id"> {
  if (!raw || typeof raw !== "object") throw new Error("Expected a crew job");
  const v = raw as Partial<StartInput>;
  if (typeof v.repo !== "string" || !isAbsolute(v.repo) || typeof v.title !== "string" || !v.title.trim() || typeof v.request !== "string" || !v.request.trim()) throw new Error("Repository, title and request are required");
  if (!Array.isArray(v.crew) || !v.crew.length || v.crew.length > 32) throw new Error("Choose 1–32 crew members");
  const crew: Coder[] = v.crew.map(c => {
    if (!c || typeof c.id !== "string" || !knownBots.includes(c.id) || typeof c.name !== "string" || typeof c.model !== "string" || typeof c.engine !== "string") throw new Error("Unknown or invalid crew member");
    return { id: c.id, name: c.name.slice(0, 180), model: c.model.slice(0, 180), engine: c.engine.slice(0, 180) };
  });
  if (new Set(crew.map(c => c.id)).size !== crew.length || typeof v.lead !== "string" || !crew.some(c => c.id === v.lead)) throw new Error("The lead must belong to the crew, with no duplicate members");
  if (!["split-and-final", "split-only", "hands-off"].includes(v.reviewLevel as string)) throw new Error("Invalid review level");
  if (v.verificationCommand !== undefined && (typeof v.verificationCommand !== "string" || v.verificationCommand.length > 2000)) throw new Error("Invalid verification command");
  if (v.journeyCommand !== undefined && (typeof v.journeyCommand !== "string" || v.journeyCommand.length > 2000)) throw new Error("Invalid user journey command");
  const model = v.leadModel;
  if (model !== undefined && (!model || typeof model.instanceId !== "string" || typeof model.model !== "string")) throw new Error("Invalid lead model");
  return { repo: v.repo, title: v.title.trim().slice(0, 180), request: v.request.trim().slice(0, 20000), lead: v.lead, crew, reviewLevel: v.reviewLevel as ReviewLevel, ...(model ? { leadModel: { instanceId: model.instanceId, model: model.model } } : {}), ...(v.verificationCommand?.trim() ? { verificationCommand: v.verificationCommand.trim() } : {}), ...(v.journeyCommand?.trim() ? { journeyCommand: v.journeyCommand.trim() } : {}) };
}

/** Server owns the only execution loop. Persist the reducer result and queued effects together before dispatch. */
export function createCrewRunner(dir: string, host: CrewHost, effects: CrewEffects = {
  worktree: (job, partId, title) => preparePartWorktree(dir, { ...job }, partId, title),
  commit: commitAll,
  merge: (job, branches, title) => mergeParts(dir, job.repo, title, branches, job.verificationCommand, job.baseCommit, job.baseCommit ? Object.fromEntries(job.parts.map(p => [p.branch ?? "", p.commit ?? ""])) : undefined, job.journeyCommand),
  recheckMerge: (job, cwd) => verifyMergedTree(cwd, job.verificationCommand, job.journeyCommand),
  inspectTree: inspectWorktreeTree,
  verify: (cwd, command, options) => runCommand(cwd, command, options),
  cleanCommit: cleanCrewCommit,
  planningWorktree: job => createSessionWorktree(dir, job.repo, `plan-${job.id}`, job.baseCommit),
}) {
  const active = new Map<string, Set<string>>();
  const get = (id: string): ManagedJob | null => { const j = readJob(dir, id); return managed(j) ? j : null; };
  const put = (j: ManagedJob) => { const saved = saveJob(dir, j, OWNER); if (!saved.ok) throw new Error(saved.error); };
  const add = (job: ManagedJob, event: Event): ManagedJob => {
    const result = step(job, event);
    return { ...job, ...result.job, serverOwned: true, journal: [...job.journal, ...result.actions.map(action => ({ id: jid(), action, status: "queued" as const }))] };
  };
  const setEntry = (job: ManagedJob, entryId: string, patch: Partial<JournalEntry>): ManagedJob => ({ ...job, journal: job.journal.map(a => a.id === entryId ? { ...a, ...patch } : a) });
  const update = (id: string, fn: (job: ManagedJob) => ManagedJob) => { const j = get(id); if (!j) throw new Error("No such server-owned crew job"); const next = fn(j); put(next); return next; };
  const abandonQueued = (job: ManagedJob): ManagedJob => ({ ...job, journal: job.journal.map(j => j.status === "queued" ? { ...j, status: "abandoned" } : j) });
  const isLive = (id: string) => (active.get(id)?.size ?? 0) > 0;
  const permitted = (j: ManagedJob, id: string) => !terminal(j) && j.state !== "needs-you" && j.journal.some(a => a.id === id && a.status === "running");
  function finish(id: string, entryId: string, event?: Event) {
    update(id, job => {
      if (!job.journal.some(a => a.id === entryId && a.status === "running")) return job;
      let next = setEntry(job, entryId, { status: "settled" });
      if (!terminal(next) && next.state !== "needs-you" && event) next = add(next, event);
      return next.state === "needs-you" || terminal(next) ? abandonQueued(next) : next;
    });
  }
  async function perform(id: string, entry: JournalEntry): Promise<void> {
    const action = entry.action;
    try {
      const job = get(id);
      if (!job || !permitted(job, entry.id)) { if (job) finish(id, entry.id); return; }
      switch (action.do) {
        case "createThread": {
          let cwd = action.cwd;
          if (action.key === "lead" && effects.planningWorktree) {
            const plan = await effects.planningWorktree(job);
            if (!plan.ok) throw new Error(plan.reason);
            cwd = plan.path;
          }
          const latest = get(id);
          if (!latest || !permitted(latest, entry.id)) { finish(id, entry.id); return; }
          const reviewing = action.key.startsWith("review:") ? job.parts.find(p => p.id === action.key.slice(7)) : undefined;
          if (reviewing?.commit && effects.cleanCommit && await effects.cleanCommit(cwd) !== reviewing.commit) throw new Error("Reviewed checkout is no longer the committed version");
          const thread = await host.createThread(action.bot, action.title, cwd, action.model);
          const next = update(id, j => permitted(j, entry.id) ? add(setEntry(j, entry.id, { thread }), { type: "threadMade", key: action.key, thread }) : j);
          if (!permitted(next, entry.id)) { finish(id, entry.id); return; }
          const result = await host.run(action.bot, thread, action.message);
          if (reviewing?.commit && effects.cleanCommit && await effects.cleanCommit(cwd) !== reviewing.commit) throw new Error("Reviewer changed the checkout; approval refused");
          finish(id, entry.id, { type: "turnDone", thread, reply: result.text, ok: result.ok });
          return;
        }
        case "send": {
          update(id, j => setEntry(j, entry.id, { thread: action.thread }));
          const reviewing = job.parts.find(p => p.state === "reviewing" && p.reviewerThread === action.thread);
          if (reviewing?.commit && reviewing.worktree && effects.cleanCommit && await effects.cleanCommit(reviewing.worktree) !== reviewing.commit) throw new Error("Reviewed checkout is no longer the committed version");
          const result = await host.run(action.bot, action.thread, action.message);
          if (reviewing?.commit && reviewing.worktree && effects.cleanCommit && await effects.cleanCommit(reviewing.worktree) !== reviewing.commit) throw new Error("Reviewer changed the checkout; approval refused");
          finish(id, entry.id, { type: "turnDone", thread: action.thread, reply: result.text, ok: result.ok });
          return;
        }
        case "makeWorktree": {
          const result = await effects.worktree(job, action.partId, action.title);
          finish(id, entry.id, result.ok ? { type: "worktreeMade", partId: action.partId, path: result.path, branch: result.branch } : { type: "worktreeFailed", partId: action.partId, reason: result.reason ?? result.conflict ?? "Worktree creation failed" });
          return;
        }
        case "verifyPart": {
          const started = Date.now();
          const result = await (effects.verify ?? ((cwd, command, options) => runCommand(cwd, command, options)))(action.cwd, action.command, { timeoutMs: 120_000 });
          const evidence = {
            stage: "Part verification",
            ok: result.code === 0 && !result.timedOut,
            code: result.code,
            timedOut: result.timedOut,
            durationMs: Date.now() - started,
          };
          finish(id, entry.id, { type: "partVerified", partId: action.partId, evidence });
          return;
        }
        case "commit": {
          const result = await effects.commit(action.cwd, action.message);
          const empty = !result.ok && result.reason === "Nothing to commit.";
          const commit = (result.ok || empty) && effects.cleanCommit ? await effects.cleanCommit(action.cwd) : undefined;
          if ((result.ok || empty) && effects.cleanCommit && !commit) throw new Error("Could not verify a clean committed worker checkout");
          finish(id, entry.id, result.ok ? { type: "committed", partId: action.partId, ok: true, ...(commit ? { commit } : {}) } : { type: "committed", partId: action.partId, ok: false, empty, reason: result.reason, ...(commit ? { commit } : {}) });
          return;
        }
        case "merge": {
          const result = await effects.merge(job, action.branches, action.title);
          finish(id, entry.id, { type: "merged", ...result });
          return;
        }
        case "recheckMerge": {
          const runRecheck = effects.recheckMerge ?? ((j: ManagedJob, cwd: string) => verifyMergedTree(cwd, j.verificationCommand, j.journeyCommand));
          const result = await runRecheck(job, action.cwd);
          finish(id, entry.id, { type: "mergeRechecked", ...result });
          return;
        }
      }
    } catch (e) {
      finish(id, entry.id, { type: "actionFailed", reason: err(e).slice(0, 1000) });
    }
  }
  function pump(id: string) {
    const job = get(id);
    if (!job || terminal(job) || job.state === "needs-you") return;
    for (const entry of job.journal.filter(a => a.status === "queued")) {
      const latest = get(id);
      if (!latest || terminal(latest) || latest.state === "needs-you" || !latest.journal.some(a => a.id === entry.id && a.status === "queued")) continue;
      update(id, j => setEntry(j, entry.id, { status: "running" }));
      const running = active.get(id) ?? new Set<string>(); active.set(id, running); running.add(entry.id);
      void perform(id, entry).catch(e => console.error("Kerr crew action persistence failed", err(e))).finally(() => {
        running.delete(entry.id); if (!running.size) active.delete(id);
        setImmediate(() => { try { pump(id); } catch (e) { console.error("Kerr crew pump failed", err(e)); } });
      });
    }
  }
  async function start(input: Omit<StartInput, "id">): Promise<string> {
    const status = await gitStatus(input.repo);
    if (!status?.head) throw new Error("Crew jobs require a Git repository with a commit");
    const id = jid(), job: ManagedJob = { ...newJob({ ...input, id }), baseCommit: status.head, serverOwned: true, journal: [] };
    put(add(job, { type: "start" })); pump(id); return id;
  }
  async function dispatch(id: string, event: HumanEvent): Promise<Job> {
    if (event.type === "approveFinal") {
      const current = get(id);
      if (!current) throw new Error("No such server-owned crew job");
      if (current.state !== "final-review" || isLive(id) || current.journal.some(a => a.status === "queued" || a.status === "running")) {
        throw new Error("Wait for the final review to finish");
      }
      const checks = current.verification ?? [];
      if (checks.some(c => !c.ok)) {
        throw new Error("Cannot approve: a merged verification check failed. Recheck the combined version first.");
      }
      if (current.verificationCommand && !checks.some(c => c.stage === "User-configured integration check" && c.ok)) {
        throw new Error("Cannot approve: the integration check has not passed on the merged tree.");
      }
      if (current.journeyCommand && !checks.some(c => c.stage === "User journey replay check" && c.ok)) {
        throw new Error("Cannot approve: the user journey replay check has not passed on the merged tree.");
      }
      if (!current.testedTreeHash) {
        throw new Error("Cannot approve: the merged tree is Unchecked (zero required checks ran on the combined version).");
      }
      if (current.mergeWorktree && (current.testedTreeHash || current.mergeCommit)) {
        const inspect = effects.inspectTree ?? inspectWorktreeTree;
        const liveTree = await inspect(current.mergeWorktree);
        if (!liveTree.ok) {
          throw new Error(`Cannot verify the merged worktree before approval: ${liveTree.reason}`);
        }
        const expectedDigest = (current as ManagedJob & { testedTreeDigest?: string }).testedTreeDigest;
        const treeMismatch = (current.testedTreeHash && liveTree.treeHash !== current.testedTreeHash)
          || (expectedDigest && liveTree.treeDigest && liveTree.treeDigest !== expectedDigest)
          || (current.mergeCommit && liveTree.commit !== current.mergeCommit)
          || !liveTree.clean;
        if (treeMismatch) {
          const reason = !liveTree.clean
            ? "Merged worktree has uncommitted changes after verification. Recheck the combined version before approving."
            : `Merged files changed after verification (tested tree ${current.testedTreeHash?.slice(0, 10) ?? "unknown"} vs offered ${liveTree.treeHash.slice(0, 10)}). Recheck before approving.`;
          update(id, j => ({
            ...j,
            mergeCommit: liveTree.commit,
            mergeTreeHash: liveTree.treeHash,
            blocker: reason,
          }));
          throw new Error(reason);
        }
      }
    }
    const next = update(id, job => {
      if (event.type === "approveFinal" && (job.state !== "final-review" || isLive(id) || job.journal.some(a => a.status === "queued" || a.status === "running"))) throw new Error("Wait for the final review to finish");
      if (event.type === "approveSplit" && job.state !== "split-approval") throw new Error("No split is awaiting approval");
      if (event.type === "recheckMerge" && (!job.mergeWorktree || isLive(id) || (job.state !== "final-review" && job.state !== "needs-you"))) {
        throw new Error("Merged worktree is not ready to recheck");
      }
      if (event.type === "retry") {
        if (job.state !== "needs-you" || isLive(id)) throw new Error("Wait until active work stops before retrying");
        if (job.journal.some(a => a.status === "running")) throw new Error("An interrupted action must be inspected; cancel this job and start a new one");
        const reset: ManagedJob = { ...abandonQueued(job), state: "planning", parts: [], leadThread: undefined, jobThread: undefined, mergeBranch: undefined, mergeWorktree: undefined, verification: undefined, blocker: undefined, log: [...job.log, { at: Date.now(), text: "Retrying from a fresh plan; earlier worktrees remain for inspection." }].slice(-200) };
        return add(reset, { type: "start" });
      }
      const changed = add(job, event);
      return terminal(changed) ? abandonQueued(changed) : changed;
    });
    if (event.type === "cancel") {
      await Promise.allSettled(next.journal.filter(a => a.status === "running" && a.thread).map(a => {
        const action = a.action; return action.do === "createThread" || action.do === "send" ? host.stop(action.bot, a.thread!) : Promise.resolve();
      }));
    } else pump(id);
    return next;
  }
  function recover() {
    for (const j of listJobs(dir).filter(managed)) {
      if (terminal(j)) continue;
      if (j.journal.some(a => a.status === "running")) {
        // Do not replay an external effect whose outcome is unknown after a server crash.
        put(abandonQueued({ ...j, state: "needs-you", blocker: "Server restarted during an action. Inspect the existing threads and worktrees; cancel and start a fresh job to avoid duplicate effects." }));
      } else pump(j.id);
    }
  }
  async function startSpec(input: Omit<StartInput, "id">, parts: Job["parts"]): Promise<string> {
    const status = await gitStatus(input.repo);
    if (!status?.head) throw new Error("Crew jobs require a Git repository with a commit");
    const id = jid();
    const job: ManagedJob = {
      ...newJob({ ...input, id }),
      baseCommit: status.head,
      serverOwned: true,
      journal: [],
      parts: parts.map((part) => ({ ...part, state: "waiting", rounds: part.rounds ?? 0 })),
      state: "split-approval",
    };
    put(job);
    return id;
  }
  return { start, startSpec, dispatch, recover };
}
export type CrewRunner = ReturnType<typeof createCrewRunner>;
let current: CrewRunner | null = null;
export function provideCrewRunner(dir: string, host: CrewHost) { current = createCrewRunner(dir, host); current.recover(); }
export const crewRunner = () => current;
