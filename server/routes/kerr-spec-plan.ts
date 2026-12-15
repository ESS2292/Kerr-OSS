import { isAbsolute } from "node:path";
import type { Coder, ReviewLevel } from "../../shared/kerr-crew-engine.ts";
import { compileSpecPlan, parseSpecPlan, specPartsToCrewParts } from "../kerr/spec-plan.ts";
import type { CrewRunner } from "../kerr/crew-runner.ts";
import type { SpecModeGate } from "../kerr/spec-mode-gate.ts";
import { PASS, type RouteHandler } from "./table.ts";

export const KERR_SPEC_PLAN_PATH = "/api/kerr/spec-plan";
export const KERR_SPEC_PLAN_START_PATH = "/api/kerr/spec-plan/start";
export const KERR_SPEC_MODE_PATH = "/api/kerr/spec-mode";

const REVIEW_LEVELS = new Set<ReviewLevel>(["split-and-final", "split-only", "hands-off"]);

export interface KerrSpecPlanDeps {
  runner: CrewRunner | null | (() => CrewRunner | null);
  specModeGate?: SpecModeGate;
  /** Known bots, so a spec cannot invent a writer or reviewer. */
  bots(): ReadonlyArray<{ id: string; name: string; model?: string; engine?: string }>;
}

export function createKerrSpecPlanRoutes(deps: KerrSpecPlanDeps): RouteHandler {
  return async ({ path, method, auth, json, res, readBody, req, url }) => {
    if (path === KERR_SPEC_MODE_PATH) {
      if (!auth.scopes.includes("admin")) return json(res, 403, { error: "Spec mode controls require the admin scope" });
      if (!deps.specModeGate) return json(res, 503, { error: "Spec mode gate is not configured" });
      if (method === "GET") {
        const threadId = url.searchParams.get("threadId")?.trim() ?? "";
        if (!threadId) return json(res, 400, { error: "threadId is required" });
        return json(res, 200, { hold: deps.specModeGate.getHold(threadId), active: deps.specModeGate.isActive(threadId) });
      }
      if (method !== "POST") return json(res, 405, { error: "Use GET or POST." });
      let rawMode: unknown;
      try { rawMode = await readBody(req, 65_536); } catch { return json(res, 400, { error: "Send a spec mode action." }); }
      const b = rawMode && typeof rawMode === "object" && !Array.isArray(rawMode) ? rawMode as Record<string, unknown> : {};
      const threadId = typeof b.threadId === "string" ? b.threadId.trim() : "";
      const action = typeof b.action === "string" ? b.action.trim() : "";
      if (!threadId) return json(res, 400, { error: "threadId is required" });
      if (action === "enable" || action === "update") {
        const hold = action === "enable"
          ? deps.specModeGate.enable(threadId, {
              project: typeof b.project === "string" ? b.project.trim() : undefined,
              planText: typeof b.planText === "string" ? b.planText : undefined,
              planDigest: typeof b.planDigest === "string" ? b.planDigest.trim() : undefined,
            })
          : deps.specModeGate.updatePlan(threadId, {
              project: typeof b.project === "string" ? b.project.trim() : undefined,
              planText: typeof b.planText === "string" ? b.planText : undefined,
              planDigest: typeof b.planDigest === "string" ? b.planDigest.trim() : undefined,
            });
        return json(res, 200, { hold, active: deps.specModeGate.isActive(threadId) });
      }
      if (action === "approve") {
        const result = deps.specModeGate.approve(threadId, {
          expectedRevision: typeof b.expectedRevision === "number" ? b.expectedRevision : undefined,
          expectedDigest: typeof b.expectedDigest === "string" ? b.expectedDigest.trim() : undefined,
          approvedBy: auth.kind === "session" ? auth.session.id : "owner",
        });
        return result.ok
          ? json(res, 200, { ok: true, hold: result.hold, active: deps.specModeGate.isActive(threadId) })
          : json(res, result.status, { ok: false, error: result.error, hold: result.hold });
      }
      if (action === "cancel") {
        const hold = deps.specModeGate.cancel(threadId);
        return hold ? json(res, 200, { ok: true, hold, active: deps.specModeGate.isActive(threadId) }) : json(res, 404, { error: "No pending plan hold for this thread." });
      }
      return json(res, 400, { error: "action must be enable, update, approve, or cancel" });
    }
    if (path !== KERR_SPEC_PLAN_PATH && path !== KERR_SPEC_PLAN_START_PATH) return PASS;
    if (!auth.scopes.includes("admin")) return json(res, 403, { error: "Spec plans require the admin scope" });
    if (method !== "POST") return json(res, 405, { error: "Use POST." });
    let raw: unknown;
    try { raw = await readBody(req, 65_536); } catch { return json(res, 400, { error: "Send a spec." }); }
    const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    const markdown = typeof body.markdown === "string" ? body.markdown : "";
    if (!markdown.trim()) return json(res, 400, { error: "markdown is required" });
    let plan;
    try {
      plan = parseSpecPlan(markdown);
    } catch (error) {
      return json(res, 400, { error: error instanceof Error ? error.message : String(error) });
    }
    if (path === KERR_SPEC_PLAN_PATH) return json(res, 200, { plan });

    const repo = typeof body.repo === "string" ? body.repo.trim() : "";
    const writer = typeof body.writer === "string" ? body.writer.trim() : "";
    const reviewer = typeof body.reviewer === "string" ? body.reviewer.trim() : "";
    if (!repo || !writer || !reviewer) return json(res, 400, { error: "repo, writer and reviewer are required" });
    if (!isAbsolute(repo)) return json(res, 400, { error: "repo must be an absolute folder path" });

    const rawVerification = typeof body.verificationCommand === "string"
      ? body.verificationCommand.trim()
      : typeof body.integrationCheck === "string"
        ? body.integrationCheck.trim()
        : "";
    if (rawVerification.length > 2000) return json(res, 400, { error: "verificationCommand must be at most 2000 characters" });
    const rawJourney = typeof body.journeyCommand === "string"
      ? body.journeyCommand.trim()
      : typeof body.journeyCheck === "string"
        ? body.journeyCheck.trim()
        : "";
    if (rawJourney.length > 2000) return json(res, 400, { error: "journeyCommand must be at most 2000 characters" });

    const reviewLevel = typeof body.reviewLevel === "string" && REVIEW_LEVELS.has(body.reviewLevel as ReviewLevel)
      ? (body.reviewLevel as ReviewLevel)
      : undefined;

    const runner = typeof deps.runner === "function" ? deps.runner() : deps.runner;
    if (!runner) return json(res, 503, { error: "the crew runner is not ready" });
    const known = deps.bots();
    const writerBot = known.find((bot) => bot.id === writer);
    const reviewerBot = known.find((bot) => bot.id === reviewer);
    if (!writerBot || !reviewerBot) return json(res, 400, { error: "writer and reviewer must be known bots" });
    const crew: Coder[] = [
      { id: writerBot.id, name: writerBot.name, model: writerBot.model ?? "", engine: writerBot.engine ?? "" },
      ...(reviewerBot.id === writerBot.id ? [] : [{ id: reviewerBot.id, name: reviewerBot.name, model: reviewerBot.model ?? "", engine: reviewerBot.engine ?? "" }]),
    ];
    const compiled = compileSpecPlan(plan, {
      writer,
      reviewer,
      repo,
      approvedAt: new Date().toISOString(),
      lead: writer,
      crew,
      ...(reviewLevel ? { reviewLevel } : {}),
      ...(rawVerification ? { verificationCommand: rawVerification } : {}),
      ...(rawJourney ? { journeyCommand: rawJourney } : {}),
    });
    try {
      const id = await runner.startSpec(compiled, specPartsToCrewParts(compiled.parts));
      return json(res, 200, {
        id,
        plan,
        ...(compiled.verificationCommand ? { verificationCommand: compiled.verificationCommand } : {}),
        ...(compiled.journeyCommand ? { journeyCommand: compiled.journeyCommand } : {}),
      });
    } catch (error) {
      return json(res, 400, { error: error instanceof Error ? error.message : String(error) });
    }
  };
}