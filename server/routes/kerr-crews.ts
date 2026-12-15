// Coding crews over HTTP. Admin scope only.
//   GET  /api/kerr/crews                      { crews }
//   PUT  /api/kerr/crews        { repo, crew|null }
//   GET  /api/kerr/jobs                       { jobs }
//   GET  /api/kerr/jobs/:id                   { job }
//   PUT  /api/kerr/jobs/:id     { job, owner }   saves while holding the lease (409 otherwise)
//   POST /api/kerr/jobs/:id/lease { owner }   claims a free or expired lease
//   POST /api/kerr/jobs/:id/merge { branches, title }
import { isAbsolute } from "node:path";
import { DATA_DIR } from "../config.ts";
import { claimJob, listJobs, mergeParts, preparePartWorktree, readCrews, readJob, saveCrew, saveJob } from "../kerr/crews.ts";
import { crewRunner, validateCrewInput, type CrewRunner } from "../kerr/crew-runner.ts";
import type { Event } from "../../shared/kerr-crew-engine.ts";
import { readBotsFile } from "./kerr-org.ts";
import { kerrEngines, meteredRefusal, type KerrEngines } from "../kerr/engines.ts";
import { readSettings, type Billing } from "../kerr/settings.ts";
import { PASS, type RouteHandler } from "./pass.ts";

const OWNER = /^[\w-]{4,64}$/;

type Seat = { instanceId: string; model: string; engine: string };

/** What a restart left behind: actions that were running or never ran, so the person can inspect before cancelling. */
export function recoveryOf(journal: unknown): { action: string; status: string; thread?: string }[] {
  if (!Array.isArray(journal)) return [];
  return journal.filter((e: { status?: string }) => e?.status === "running" || e?.status === "abandoned")
    .map((e: { action?: { do?: string }; status: string; thread?: string }) => ({ action: e.action?.do ?? "action", status: e.status, ...(e.thread ? { thread: e.thread } : {}) }));
}

/** Every crew seat's refusal under the billing policy; empty when the whole crew may run. */
export function crewBillingRefusals(engines: KerrEngines | null, billing: Billing, seats: readonly Seat[]): string[] {
  if (!engines || billing === "allow-metered") return [];
  return seats.map((seat) => meteredRefusal(engines, seat, billing)).filter((why): why is string => Boolean(why));
}

const seatsOf = (job: { crew: { model: string; engine: string }[]; leadModel?: { instanceId: string; model: string } }): Seat[] => [
  ...job.crew.map((c) => ({ instanceId: c.engine, model: c.model, engine: c.engine })),
  ...(job.leadModel ? [{ instanceId: job.leadModel.instanceId, model: job.leadModel.model, engine: job.leadModel.instanceId }] : []),
];

export function createKerrCrewRoutes(dataDir: string, bots: () => string[], runner: () => CrewRunner | null = () => null, engines: () => KerrEngines | null = kerrEngines): RouteHandler {
  const refusals = (job: Parameters<typeof seatsOf>[0]) => crewBillingRefusals(engines(), readSettings(dataDir).billing, seatsOf(job));
  return async ({ req, res, path, method, auth, json, readBody }) => {
    if (path !== "/api/kerr/crews" && !path.startsWith("/api/kerr/jobs")) return PASS;
    if (!auth.scopes.includes("admin")) return json(res, 403, { error: "Crews require the admin scope" });

    if (path === "/api/kerr/crews") {
      if (method === "GET") return json(res, 200, { crews: readCrews(dataDir) });
      if (method !== "PUT") return PASS;
      const body = (await readBody(req)) as { repo?: unknown; crew?: unknown } | null;
      if (typeof body?.repo !== "string" || !isAbsolute(body.repo)) return json(res, 400, { error: "repo must be a full folder path" });
      const out = saveCrew(dataDir, body.repo, body.crew ?? null, bots());
      return out.ok ? json(res, 200, { crew: out.crew }) : json(res, 400, { error: out.error });
    }

    if (path === "/api/kerr/jobs" && method === "GET") return json(res, 200, { jobs: listJobs(dataDir).map(({ journal: _journal, ...job }) => job) });
    if (path === "/api/kerr/jobs" && method === "POST") {
      const service = runner(); if (!service) return json(res, 503, { error: "Server crew runner is not available" });
      let input: ReturnType<typeof validateCrewInput>;
      try { input = validateCrewInput(await readBody(req), bots()); }
      catch (error) { return json(res, 400, { error: error instanceof Error ? error.message : String(error) }); }
      const refused = refusals(input);
      if (refused.length) return json(res, 409, { error: refused.join(" "), refused });
      try { const id = await service.start(input); return json(res, 201, { id }); }
      catch (error) { return json(res, 400, { error: error instanceof Error ? error.message : String(error) }); }
    }
    const [, , , , id, action] = path.split("/");
    if (!id) return PASS;
    if (method === "GET" && !action) {
      const job = readJob(dataDir, id);
      if (!job) return json(res, 404, { error: "No such job" });
      const { journal, ...publicJob } = job;
      return json(res, 200, { job: { ...publicJob, recovery: recoveryOf(journal) } });
    }
    if (method === "POST" && action === "event") {
      const service = runner(); if (!service) return json(res, 503, { error: "Server crew runner is not available" });
      const event = (await readBody(req)) as Extract<Event, { type: "approveSplit" | "approveFinal" | "recheckMerge" | "retry" | "cancel" }> | null;
      if (!event || !["approveSplit", "approveFinal", "recheckMerge", "retry", "cancel"].includes(event.type)) return json(res, 400, { error: "Only user approval, recheck, retry and cancellation events are accepted" });
      const current = event.type === "retry" ? readJob(dataDir, id) : null;
      const refused = current && Array.isArray(current.crew) ? refusals(current as unknown as Parameters<typeof seatsOf>[0]) : [];
      if (refused.length) return json(res, 409, { error: refused.join(" "), refused });
      try { await service.dispatch(id, event); return json(res, 200, { ok: true }); }
      catch (error) { return json(res, 409, { error: error instanceof Error ? error.message : String(error) }); }
    }
    if (runner() || readJob(dataDir, id)?.serverOwned === true) return json(res, 409, { error: "Crew jobs are server-owned; use the event endpoint" });
    const body = (await readBody(req)) as { job?: unknown; owner?: unknown; branches?: unknown; title?: unknown; partId?: unknown } | null;
    const owner = typeof body?.owner === "string" && OWNER.test(body.owner) ? body.owner : null;
    if (method === "PUT" && !action) {
      if (!owner) return json(res, 400, { error: "owner is required" });
      if ((body?.job as { id?: unknown } | undefined)?.id !== id) return json(res, 400, { error: "job id does not match" });
      const out = saveJob(dataDir, body!.job, owner);
      return out.ok ? json(res, 200, { ok: true }) : json(res, out.status, { error: out.error });
    }
    if (method === "POST" && action === "lease") {
      if (!owner) return json(res, 400, { error: "owner is required" });
      return claimJob(dataDir, id, owner) ? json(res, 200, { ok: true }) : json(res, 409, { error: "Another Kerr window is driving this job" });
    }
    if (method === "POST" && action === "worktree") {
      const job = readJob(dataDir, id);
      if (!job) return json(res, 404, { error: "No such job" });
      if (typeof body?.partId !== "string") return json(res, 400, { error: "partId is required" });
      return json(res, 200, await preparePartWorktree(dataDir, job, body.partId, typeof body.title === "string" ? body.title : `job-${id}-${body.partId}`));
    }
    if (method === "POST" && action === "merge") {
      const job = readJob(dataDir, id);
      if (!job) return json(res, 404, { error: "No such job" });
      const branches = Array.isArray(body?.branches) ? body!.branches.filter((b): b is string => typeof b === "string") : [];
      const out = await mergeParts(
        dataDir,
        job.repo,
        typeof body?.title === "string" ? body.title : `job-${id}`,
        branches,
        typeof job.verificationCommand === "string" ? job.verificationCommand : undefined,
        undefined,
        undefined,
        typeof job.journeyCommand === "string" ? job.journeyCommand : undefined,
      );
      return json(res, 200, out);
    }
    return PASS;
  };
}

export const kerrCrewRoutes: RouteHandler = (ctx) => createKerrCrewRoutes(DATA_DIR, () => readBotsFile(DATA_DIR).map((b) => b.id), crewRunner)(ctx);
