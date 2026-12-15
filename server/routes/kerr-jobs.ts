// HTTP routes for Kerr's shared permanent Job record across Brain, Agents, Chats, Code, and Phone.
// Enforces authenticated reviewer identity, blocks client-forged passing checks / sent states,
// and exposes host-run verification and single-use delivery dispatch.
import type { JobCheckRecord, JobCheckStatus, JobDeliveryState, JobProvenanceEntry, JobRecord } from "../../shared/jobs.ts";
import type { HostCheckInput, JobStore, PatchJobInput } from "../kerr/jobs.ts";
import { runPostEditVerify } from "../kerr/post-edit-verify.ts";
import { PASS, type RouteHandler } from "./pass.ts";

export const KERR_JOBS_PATH = "/api/kerr/work-jobs";
const JOB_ID = /^[A-Za-z0-9_-]{1,80}$/;
const CHECK_STATUSES = new Set<JobCheckStatus>(["passed", "failed", "unchecked", "skipped"]);
const DELIVERY_STATES = new Set<JobDeliveryState>(["unsent", "sent"]);
const PROVENANCE_KINDS = new Set<JobProvenanceEntry["kind"]>([
  "request",
  "edit",
  "check",
  "pin",
  "handoff",
  "approval",
  "delivery",
]);

function clean(value: unknown, max: number): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined;
}

function cleanStringArray(value: unknown, maxItems = 32, maxLen = 120): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value
    .filter((item): item is string => typeof item === "string" && Boolean(item.trim()))
    .slice(0, maxItems)
    .map((item) => item.trim().slice(0, maxLen));
}

function authenticatedReviewer(auth: { kind: string; session?: { id?: string; email?: string; name?: string } }): string {
  if (auth.kind === "session" && auth.session) {
    return auth.session.email || auth.session.name || auth.session.id || "authenticated-user";
  }
  return "Owner";
}

function parsePatchInput(raw: unknown): PatchJobInput {
  const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const patch: PatchJobInput = {
    projectId: clean(body.projectId, 160),
    title: clean(body.title, 180),
    threadId: clean(body.threadId, 160),
    turnId: clean(body.turnId, 160),
    attemptId: clean(body.attemptId, 160),
    chatId: clean(body.chatId, 160),
    artifactId: clean(body.artifactId, 240),
    cwd: clean(body.cwd, 2000),
    workerId: clean(body.workerId, 160),
    workerName: clean(body.workerName, 120),
    destination: clean(body.destination, 200),
    draftText: typeof body.draftText === "string" ? body.draftText : undefined,
    unsentNotes: typeof body.unsentNotes === "string" ? body.unsentNotes : undefined,
    attachmentDigest: typeof body.attachmentDigest === "string" ? body.attachmentDigest.trim().slice(0, 64) : undefined,
    requiredCheckIds: cleanStringArray(body.requiredCheckIds),
    contentHash: clean(body.contentHash, 64),
    bumpRevision: body.bumpRevision === true,
    editSummary: clean(body.editSummary, 300),
    editActor: clean(body.editActor, 80),
    operationId: clean(body.operationId, 160),
    parentEventId: clean(body.parentEventId, 160),
  };

  if (typeof body.delivery === "string" && DELIVERY_STATES.has(body.delivery as JobDeliveryState)) {
    patch.delivery = body.delivery as JobDeliveryState;
  }

  if (body.check && typeof body.check === "object" && !Array.isArray(body.check)) {
    const c = body.check as Record<string, unknown>;
    const checkId = clean(c.id, 120);
    const label = clean(c.label, 160);
    if (checkId && label && typeof c.status === "string" && CHECK_STATUSES.has(c.status as JobCheckStatus)) {
      patch.check = {
        id: checkId,
        label,
        status: c.status as JobCheckStatus,
        ...(typeof c.revision === "number" && Number.isInteger(c.revision) && c.revision >= 1 ? { revision: c.revision } : {}),
        ...(clean(c.contentHash, 64) ? { contentHash: clean(c.contentHash, 64) } : {}),
        ...(typeof c.detail === "string" ? { detail: c.detail.slice(0, 1000) } : {}),
        ...(typeof c.at === "number" && Number.isFinite(c.at) ? { at: c.at } : {}),
      };
    }
  }

  if (body.provenance && typeof body.provenance === "object" && !Array.isArray(body.provenance)) {
    const p = body.provenance as Record<string, unknown>;
    const actor = clean(p.actor, 80);
    const summary = clean(p.summary, 400);
    if (actor && summary && typeof p.kind === "string" && PROVENANCE_KINDS.has(p.kind as JobProvenanceEntry["kind"])) {
      patch.provenance = {
        kind: p.kind as JobProvenanceEntry["kind"],
        actor,
        summary,
        ...(typeof p.detail === "string" ? { detail: p.detail.slice(0, 2000) } : {}),
        ...(typeof p.at === "number" && Number.isFinite(p.at) ? { at: p.at } : {}),
        ...(typeof p.revision === "number" && Number.isInteger(p.revision) && p.revision >= 1 ? { revision: p.revision } : {}),
        ...(clean(p.operationId, 160) ? { operationId: clean(p.operationId, 160) } : {}),
        ...(clean(p.parentEventId, 160) ? { parentEventId: clean(p.parentEventId, 160) } : {}),
      };
    }
  }

  return patch;
}

export interface KerrJobRouteDeps {
  store: JobStore;
  /** Host-side verifier invoked by POST /api/kerr/work-jobs/:id/checks/run. */
  runHostCheck?: (job: JobRecord, request: { checkId: string; label?: string; taskId?: string; attemptId?: string; turnId?: string }) => Promise<Omit<HostCheckInput, "id"> & { id?: string }>;
}

export function createKerrJobRoutes(deps: KerrJobRouteDeps): RouteHandler {
  return async ({ req, res, url, path, method, auth, json, readBody }) => {
    if (path !== KERR_JOBS_PATH && !path.startsWith(`${KERR_JOBS_PATH}/`)) return PASS;
    if (!auth.scopes.includes("admin")) return json(res, 403, { error: "Jobs require the admin scope" });

    if (path === KERR_JOBS_PATH) {
      if (method === "GET") {
        res.setHeader("cache-control", "no-store");
        const projectId = url.searchParams.get("projectId")?.trim() || undefined;
        const threadId = url.searchParams.get("threadId")?.trim() || undefined;
        const chatId = url.searchParams.get("chatId")?.trim() || undefined;
        const artifactId = url.searchParams.get("artifactId")?.trim() || undefined;
        return json(res, 200, { jobs: deps.store.list({ projectId, threadId, chatId, artifactId }) });
      }
      if (method !== "POST") return json(res, 405, { error: "Use GET or POST." });
      let raw: unknown;
      try { raw = await readBody(req, 131_072); } catch { return json(res, 400, { error: "Send a job object." }); }
      const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
      const title = clean(body.title, 180) ?? "Untitled job";
      const job = deps.store.resolveOrCreate({
        projectId: clean(body.projectId, 160),
        title,
        instruction: clean(body.instruction, 4000),
        requestedBy: clean(body.requestedBy, 80) ?? authenticatedReviewer(auth as { kind: string; session?: { id?: string } }),
        host: clean(body.host, 64),
        threadId: clean(body.threadId, 160),
        turnId: clean(body.turnId, 160),
        attemptId: clean(body.attemptId, 160),
        chatId: clean(body.chatId, 160),
        artifactId: clean(body.artifactId, 240),
        cwd: clean(body.cwd, 2000),
        workerId: clean(body.workerId, 160),
        workerName: clean(body.workerName, 120),
        destination: clean(body.destination, 200),
        draftText: typeof body.draftText === "string" ? body.draftText : undefined,
        contentHash: clean(body.contentHash, 64),
        attachmentDigest: clean(body.attachmentDigest, 64),
        requiredCheckIds: cleanStringArray(body.requiredCheckIds),
        operationId: clean(body.operationId, 160),
      });
      return json(res, 200, { ok: true, job });
    }

    const parts = path.slice(KERR_JOBS_PATH.length + 1).split("/");
    let id: string;
    try {
      id = decodeURIComponent(parts[0] ?? "");
    } catch {
      return json(res, 400, { error: "Invalid job id." });
    }
    if (!JOB_ID.test(id)) return json(res, 400, { error: "Invalid job id." });

    const sub = parts[1] ?? "";
    const sub2 = parts[2] ?? "";

    if (!sub) {
      if (method === "GET") {
        const job = deps.store.get(id);
        return job ? json(res, 200, { job }) : json(res, 404, { error: "No such job" });
      }
      if (method === "PATCH") {
        let raw: unknown;
        try { raw = await readBody(req, 131_072); } catch { return json(res, 400, { error: "Invalid patch body." }); }
        // Public client PATCH is never trusted to manufacture passing checks or sent receipts.
        const out = deps.store.patch(id, parsePatchInput(raw), { trustedHost: false });
        return out.ok ? json(res, 200, out) : json(res, out.status, { error: out.error });
      }
      return json(res, 405, { error: "Use GET or PATCH." });
    }

    if (sub === "checks" && sub2 === "run" && method === "POST") {
      const job = deps.store.get(id);
      if (!job) return json(res, 404, { error: "No such job" });
      let raw: unknown;
      try { raw = await readBody(req, 16_384); } catch { return json(res, 400, { error: "Invalid check request." }); }
      const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
      const checkId = clean(body.checkId, 120) ?? clean(body.id, 120) ?? "verify";
      let result: Omit<HostCheckInput, "id"> & { id?: string };
      if (deps.runHostCheck) {
        result = await deps.runHostCheck(job, {
          checkId,
          label: clean(body.label, 160),
          taskId: clean(body.taskId, 160),
          attemptId: clean(body.attemptId, 160),
          turnId: clean(body.turnId, 160),
        });
      } else if (job.cwd) {
        const verified = await runPostEditVerify(job.cwd);
        result = {
          id: checkId,
          label: clean(body.label, 160) ?? (verified.command || "Post-edit verification"),
          status: verified.status,
          detail: verified.errors.length ? verified.errors.join("; ") : verified.skipped,
          environment: verified.environment,
          exitCode: verified.exitCode ?? null,
          logRef: verified.logRef,
          taskId: clean(body.taskId, 160),
          attemptId: clean(body.attemptId, 160) ?? job.attemptId,
          turnId: clean(body.turnId, 160) ?? job.turnId,
          at: verified.checkedAt,
        };
      } else {
        return json(res, 503, { error: "Host check runner is not configured and job has no workspace folder." });
      }
      const recorded = deps.store.recordHostCheck(id, {
        ...result,
        id: result.id ?? checkId,
        revision: job.revision,
        contentHash: job.contentHash,
      });
      return recorded.ok
        ? json(res, 200, { ok: true, job: recorded.job, check: recorded.check as JobCheckRecord })
        : json(res, recorded.status, { error: recorded.error });
    }

    if (sub === "pins") {
      if (!sub2 && method === "POST") {
        let raw: unknown;
        try { raw = await readBody(req, 32_768); } catch { return json(res, 400, { error: "Invalid pin body." }); }
        const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
        const note = clean(body.note, 2000);
        if (!note) return json(res, 400, { error: "Pin note is required." });
        const sourceRaw = body.source && typeof body.source === "object" && !Array.isArray(body.source)
          ? body.source as Record<string, unknown>
          : {};
        const vpRaw = body.viewport && typeof body.viewport === "object" && !Array.isArray(body.viewport)
          ? body.viewport as Record<string, unknown>
          : null;
        const cropRaw = body.crop && typeof body.crop === "object" && !Array.isArray(body.crop)
          ? body.crop as Record<string, unknown>
          : null;
        const out = deps.store.addPin(id, {
          id: clean(body.id, 120),
          kind: body.kind === "paragraph" ? "paragraph" : "visual",
          target: clean(body.target, 200) ?? "Preview",
          ...(typeof body.x === "number" && Number.isFinite(body.x) ? { x: body.x } : {}),
          ...(typeof body.y === "number" && Number.isFinite(body.y) ? { y: body.y } : {}),
          ...(vpRaw && typeof vpRaw.width === "number" && typeof vpRaw.height === "number"
            ? {
                viewport: {
                  width: Math.round(vpRaw.width),
                  height: Math.round(vpRaw.height),
                  ...(vpRaw.preset === "desktop" || vpRaw.preset === "mobile" ? { preset: vpRaw.preset } : {}),
                },
              }
            : {}),
          ...(cropRaw && typeof cropRaw.x === "number" && typeof cropRaw.y === "number" && typeof cropRaw.width === "number" && typeof cropRaw.height === "number"
            ? { crop: { x: Math.round(cropRaw.x), y: Math.round(cropRaw.y), width: Math.round(cropRaw.width), height: Math.round(cropRaw.height) } }
            : {}),
          ...(typeof body.excerpt === "string" ? { excerpt: body.excerpt } : {}),
          note,
          source: {
            artifactId: clean(sourceRaw.artifactId, 240),
            threadId: clean(sourceRaw.threadId, 160),
            messageId: clean(sourceRaw.messageId, 160),
            path: clean(sourceRaw.path, 2000),
          },
          revision: clean(body.revision, 64) ?? "",
        });
        return out.ok ? json(res, 200, out) : json(res, out.status, { error: out.error });
      }
      if (sub2 === "send" && method === "POST") {
        let raw: unknown;
        try { raw = await readBody(req, 16_384); } catch { return json(res, 400, { error: "Invalid send payload." }); }
        const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
        const pinIds = Array.isArray(body.pinIds)
          ? body.pinIds.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
          : [];
        if (!pinIds.length) return json(res, 400, { error: "pinIds must be a non-empty list." });
        const sentTurnId = clean(body.sentTurnId, 160);
        if (!sentTurnId) return json(res, 400, { error: "sentTurnId receipt from the target turn is required." });
        const out = deps.store.markPinsSent(id, pinIds, sentTurnId, clean(body.sentBatchId, 160));
        return out.ok ? json(res, 200, out) : json(res, out.status, { error: out.error });
      }
      if (sub2 && method === "DELETE") {
        let pinId: string;
        try { pinId = decodeURIComponent(sub2); } catch { return json(res, 400, { error: "Invalid pin id." }); }
        const out = deps.store.deletePin(id, pinId);
        return out.ok ? json(res, 200, out) : json(res, out.status, { error: out.error });
      }
      return PASS;
    }

    if (sub === "approve" && method === "POST") {
      let raw: unknown;
      try { raw = await readBody(req, 16_384); } catch { return json(res, 400, { error: "Invalid approval payload." }); }
      const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
      if (typeof body.expectedRevision !== "number" || !Number.isInteger(body.expectedRevision) || body.expectedRevision < 1) {
        return json(res, 400, { error: "expectedRevision must be a positive integer." });
      }
      // Reviewer identity is resolved from the authenticated session, not trusted from unauthenticated body claims.
      const reviewer = authenticatedReviewer(auth as { kind: string; session?: { id?: string; email?: string; name?: string } });
      const out = deps.store.approve(id, {
        action: clean(body.action, 60),
        user: auth.kind === "session" ? reviewer : (clean(body.user, 80) ?? reviewer),
        destination: clean(body.destination, 200),
        expectedRevision: body.expectedRevision,
        expectedContentHash: clean(body.expectedContentHash, 64),
        expectedAttachmentDigest: typeof body.expectedAttachmentDigest === "string" ? body.expectedAttachmentDigest.trim().slice(0, 64) : undefined,
        expectedRequiredCheckIds: cleanStringArray(body.expectedRequiredCheckIds),
        expiresAt: typeof body.expiresAt === "number" && Number.isFinite(body.expiresAt) ? body.expiresAt : undefined,
        operationId: clean(body.operationId, 160),
      });
      return out.ok ? json(res, 200, out) : json(res, out.status, out);
    }

    if (sub === "deliver" && method === "POST") {
      let raw: unknown;
      try { raw = await readBody(req, 16_384); } catch { return json(res, 400, { error: "Invalid delivery payload." }); }
      const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
      const approvalId = clean(body.approvalId, 120);
      const operationId = clean(body.operationId, 160);
      if (!approvalId || !operationId) return json(res, 400, { error: "approvalId and operationId are required." });
      const actor = authenticatedReviewer(auth as { kind: string; session?: { id?: string; email?: string; name?: string } });
      const out = deps.store.dispatchApprovedDelivery(id, {
        approvalId,
        operationId,
        actor,
        destination: clean(body.destination, 200),
      });
      return out.ok ? json(res, 200, out) : json(res, out.status, out);
    }

    return PASS;
  };
}
