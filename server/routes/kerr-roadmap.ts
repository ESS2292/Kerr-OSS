// Kerr Roadmap Wave 1 HTTP routes (admin scope):
//   GET/PUT/DELETE /api/kerr/departments/charters
//   GET/POST       /api/kerr/agents/outcomes
//   GET/POST/PATCH /api/kerr/regressions
import {
  deleteDepartmentCharter,
  departmentCharterGaps,
  readDepartmentCharters,
  upsertDepartmentCharter,
} from "../kerr/department-charters.ts";
import { readAgentOutcomes, recordAgentOutcome } from "../kerr/agent-outcomes.ts";
import {
  createRegressionCase,
  readRegressions,
  recordRegressionCheck,
} from "../kerr/failure-regressions.ts";
import {
  createTryBothRun,
  dispatchTryBothRun,
  evaluateTryBothRun,
  readTryBothRuns,
  tryBothHost,
  type TryBothWorkerHost,
} from "../kerr/try-both.ts";
import {
  deleteToolBundle,
  importToolBundleIntoProject,
  packageApprovedRuleAsTool,
  packageBusinessTool,
  readToolBundles,
  type BusinessToolBundle,
} from "../kerr/business-tool-pack.ts";
import {
  ingestOpsRequest,
  opsEscalationsOf,
  readOpsIntakeAudit,
  readOpsRequests,
  sweepOpsDeadlines,
  updateOpsRequestStatus,
  type OpsRequestStatus,
} from "../kerr/ops-intake.ts";
import { PASS, type RouteHandler } from "./pass.ts";

export interface RoadmapRelapseInfo {
  regressionId: string;
  title: string;
  goalId?: string;
  sourceThreadId?: string;
  autoRevertedProposalIds?: string[];
}

export function createKerrRoadmapRoutes(
  dataDir: string,
  knownBotIds: () => string[],
  now: () => number = Date.now,
  workerHost: () => TryBothWorkerHost | null = tryBothHost,
  onRelapse?: (info: RoadmapRelapseInfo) => void,
): RouteHandler {
  return async ({ req, res, path, method, auth, json, readBody }) => {
    const isCharter = path === "/api/kerr/departments/charters" || path.startsWith("/api/kerr/departments/charters/");
    const isOutcome = path === "/api/kerr/agents/outcomes";
    const isRegression = path === "/api/kerr/regressions" || path.startsWith("/api/kerr/regressions/");
    const isTryBoth = path === "/api/kerr/try-both" || path.startsWith("/api/kerr/try-both/");
    const isToolBundle = path === "/api/kerr/tool-bundles" || path.startsWith("/api/kerr/tool-bundles/");
    const isOpsIntake = path === "/api/kerr/ops-intake" || path.startsWith("/api/kerr/ops-intake/");
    if (!isCharter && !isOutcome && !isRegression && !isTryBoth && !isToolBundle && !isOpsIntake) return PASS;
    if (!auth.scopes.includes("admin")) return json(res, 403, { error: "This route requires the admin scope" });

    if (isCharter) {
      if (path === "/api/kerr/departments/charters") {
        if (method === "GET") {
          const charters = readDepartmentCharters(dataDir);
          return json(res, 200, { charters, gaps: departmentCharterGaps(charters, knownBotIds(), now()) });
        }
        if (method === "PUT") {
          const out = upsertDepartmentCharter(dataDir, await readBody(req), now());
          if (!out.ok) return json(res, 400, { error: out.error });
          return json(res, 200, { charter: out.charter, gaps: departmentCharterGaps(out.charters, knownBotIds(), now()) });
        }
        return PASS;
      }
      if (method === "DELETE") {
        const dept = decodeURIComponent(path.slice("/api/kerr/departments/charters/".length));
        const deleted = deleteDepartmentCharter(dataDir, dept);
        return deleted ? json(res, 200, { ok: true }) : json(res, 404, { error: "No such department charter" });
      }
      return PASS;
    }

    if (isOutcome) {
      if (method === "GET") return json(res, 200, { outcomes: readAgentOutcomes(dataDir) });
      if (method === "POST") {
        const out = recordAgentOutcome(dataDir, await readBody(req), now());
        return out.ok ? json(res, 200, { outcomes: out.outcomes }) : json(res, 400, { error: out.error });
      }
      return PASS;
    }

    if (isTryBoth) {
      if (path === "/api/kerr/try-both") {
        if (method === "GET") return json(res, 200, { runs: readTryBothRuns(dataDir) });
        if (method === "POST") {
          const out = await createTryBothRun(dataDir, await readBody(req), now(), {
            knownBotIds: knownBotIds(),
            host: workerHost(),
          });
          return out.ok ? json(res, 201, { run: out.run }) : json(res, 400, { error: out.error });
        }
        return PASS;
      }
      const dm = path.match(/^\/api\/kerr\/try-both\/([^/]+)\/dispatch$/);
      if (dm && method === "POST") {
        let id: string;
        try { id = decodeURIComponent(dm[1]!); } catch { return json(res, 400, { error: "Invalid Try Both run id." }); }
        const host = workerHost();
        if (!host) return json(res, 503, { error: "Try Both worker runner is not ready yet." });
        const raw = await readBody(req).catch(() => null);
        const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
        const known = knownBotIds();
        const workerA = typeof body.workerA === "string" && body.workerA.trim() ? body.workerA.trim() : known[0];
        const workerB = typeof body.workerB === "string" && body.workerB.trim() ? body.workerB.trim() : (known[1] ?? known[0]);
        if ((workerA && !known.includes(workerA)) || (workerB && !known.includes(workerB))) {
          return json(res, 400, { error: "workerA and workerB must be known agents." });
        }
        const out = await dispatchTryBothRun(dataDir, id, host, {
          workerA,
          workerB,
          autoEvaluate: body.autoEvaluate !== false,
          now: now(),
        });
        return out.ok ? json(res, 200, { run: out.run }) : json(res, out.status, { error: out.error });
      }
      const m = path.match(/^\/api\/kerr\/try-both\/([^/]+)\/evaluate$/);
      if (m && method === "POST") {
        let id: string;
        try { id = decodeURIComponent(m[1]!); } catch { return json(res, 400, { error: "Invalid Try Both run id." }); }
        const raw = await readBody(req).catch(() => null);
        const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
        const acceptanceCommand = typeof body.acceptanceCommand === "string" && body.acceptanceCommand.trim()
          ? body.acceptanceCommand.trim().slice(0, 2000)
          : undefined;
        const speedObjective = typeof body.speedObjective === "boolean" ? body.speedObjective : undefined;
        const out = await evaluateTryBothRun(dataDir, id, {
          acceptanceCommand,
          speedObjective,
          now: now(),
        });
        return out.ok ? json(res, 200, { run: out.run }) : json(res, out.status, { error: out.error });
      }
      return PASS;
    }

    if (isToolBundle) {
      if (path === "/api/kerr/tool-bundles") {
        if (method === "GET") return json(res, 200, { bundles: readToolBundles(dataDir) });
        if (method === "POST") {
          const out = packageBusinessTool(dataDir, await readBody(req), now());
          return out.ok ? json(res, 201, { bundle: out.bundle }) : json(res, 400, { error: out.error });
        }
        return PASS;
      }
      if (path === "/api/kerr/tool-bundles/from-rule" && method === "POST") {
        const raw = await readBody(req);
        const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
        const proposalId = typeof body.proposalId === "string" ? body.proposalId.trim() : "";
        if (!proposalId) return json(res, 400, { error: "proposalId is required" });
        const out = packageApprovedRuleAsTool(
          dataDir,
          {
            proposalId,
            name: typeof body.name === "string" ? body.name : undefined,
            checks: Array.isArray(body.checks) ? body.checks.filter((x): x is string => typeof x === "string") : undefined,
            stripIdentifiers: Array.isArray(body.stripIdentifiers) ? body.stripIdentifiers.filter((x): x is string => typeof x === "string") : undefined,
          },
          now(),
        );
        return out.ok ? json(res, 201, { bundle: out.bundle, cleanliness: out.cleanliness }) : json(res, out.status, { error: out.error });
      }
      if (path === "/api/kerr/tool-bundles/import" && method === "POST") {
        const raw = await readBody(req);
        const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
        const bundle = body.bundle as BusinessToolBundle | undefined;
        if (!bundle || typeof bundle !== "object" || typeof bundle.name !== "string") {
          return json(res, 400, { error: "bundle object is required" });
        }
        const forbiddenTerms = Array.isArray(body.forbiddenTerms)
          ? body.forbiddenTerms.filter((x): x is string => typeof x === "string")
          : [];
        const out = importToolBundleIntoProject(dataDir, bundle, { forbiddenTerms, now: now() });
        return out.ok
          ? json(res, 201, { bundle: out.bundle, cleanliness: out.cleanliness })
          : json(res, out.status, { error: out.error, findings: out.findings });
      }
      if (method === "DELETE") {
        let id: string;
        try { id = decodeURIComponent(path.slice("/api/kerr/tool-bundles/".length)); } catch { return json(res, 400, { error: "Invalid bundle id." }); }
        return deleteToolBundle(dataDir, id) ? json(res, 200, { ok: true }) : json(res, 404, { error: "No such tool bundle" });
      }
      return PASS;
    }

    if (isOpsIntake) {
      if (path === "/api/kerr/ops-intake") {
        if (method === "GET") {
          const requests = readOpsRequests(dataDir);
          return json(res, 200, {
            requests,
            escalations: opsEscalationsOf(requests, now()),
            audit: readOpsIntakeAudit(dataDir),
          });
        }
        if (method === "POST") {
          const out = ingestOpsRequest(dataDir, await readBody(req), now());
          return out.ok
            ? json(res, 201, {
                request: out.request,
                duplicate: out.duplicate,
                suppressed: out.suppressed === true,
                revisionCandidate: out.revisionCandidate === true,
                escalations: out.escalations,
              })
            : json(res, 400, { error: out.error });
        }
        return PASS;
      }
      if (path === "/api/kerr/ops-intake/sweep" && method === "POST") {
        return json(res, 200, sweepOpsDeadlines(dataDir, now()));
      }
      if (method === "PATCH") {
        let id: string;
        try {
          id = decodeURIComponent(path.slice("/api/kerr/ops-intake/".length));
        } catch {
          return json(res, 400, { error: "Invalid ops request id." });
        }
        const raw = await readBody(req);
        const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
        const validStatuses = new Set<OpsRequestStatus>(["new", "drafted", "needs-approval", "duplicate", "overdue", "completed"]);
        const patch: {
          status?: OpsRequestStatus;
          draftReply?: string;
          target?: string;
          delivery?: "unsent" | "sent";
          confirmSend?: boolean;
          locallyApproved?: boolean;
          approvedBy?: string;
          confirmRevision?: boolean;
          expectedRevision?: number;
          expectedContentHash?: string;
        } = {};
        if (typeof body.status === "string" && validStatuses.has(body.status as OpsRequestStatus)) {
          patch.status = body.status as OpsRequestStatus;
        }
        if (typeof body.draftReply === "string") patch.draftReply = body.draftReply;
        if (typeof body.target === "string") patch.target = body.target;
        if (body.delivery === "unsent" || body.delivery === "sent") patch.delivery = body.delivery;
        if (typeof body.confirmSend === "boolean") patch.confirmSend = body.confirmSend;
        if (typeof body.locallyApproved === "boolean") patch.locallyApproved = body.locallyApproved;
        if (typeof body.approvedBy === "string" && body.approvedBy.trim()) patch.approvedBy = body.approvedBy.trim().slice(0, 80);
        if (typeof body.confirmRevision === "boolean") patch.confirmRevision = body.confirmRevision;
        if (typeof body.expectedRevision === "number" && Number.isInteger(body.expectedRevision) && body.expectedRevision >= 1) {
          patch.expectedRevision = body.expectedRevision;
        }
        if (typeof body.expectedContentHash === "string" && body.expectedContentHash.trim()) {
          patch.expectedContentHash = body.expectedContentHash.trim().slice(0, 64);
        }
        const out = updateOpsRequestStatus(dataDir, id, patch, now());
        return out.ok
          ? json(res, 200, { request: out.request })
          : json(res, out.status, {
              error: out.error,
              ...(out.code ? { code: out.code } : {}),
              ...(out.currentRevision !== undefined ? { currentRevision: out.currentRevision } : {}),
              ...(out.currentContentHash ? { currentContentHash: out.currentContentHash } : {}),
            });
      }
      return PASS;
    }

    if (path === "/api/kerr/regressions") {
      if (method === "GET") return json(res, 200, { regressions: readRegressions(dataDir) });
      if (method === "POST") {
        const out = createRegressionCase(dataDir, await readBody(req), now());
        return out.ok ? json(res, 201, { regression: out.regression }) : json(res, 400, { error: out.error });
      }
      return PASS;
    }
    if (method === "PATCH") {
      let id: string;
      try { id = decodeURIComponent(path.slice("/api/kerr/regressions/".length)); } catch { return json(res, 400, { error: "Invalid regression id." }); }
      const body = (await readBody(req)) as { passed?: unknown; note?: unknown } | null;
      if (typeof body?.passed !== "boolean") return json(res, 400, { error: "passed boolean is required" });
      const note = typeof body.note === "string" ? body.note : undefined;
      const out = recordRegressionCheck(dataDir, id, body.passed, now(), { note });
      if (!out.ok) return json(res, out.status, { error: out.error });
      if (out.relapsed && onRelapse) {
        try {
          onRelapse({
            regressionId: out.regression.id,
            title: out.regression.title,
            goalId: out.reopenedGoalId,
            sourceThreadId: out.regression.sourceThreadId,
            autoRevertedProposalIds: out.autoRevertedProposalIds,
          });
        } catch {
          // Do not fail persistence if optional side-effect listener throws
        }
      }
      return json(res, 200, {
        regression: out.regression,
        relapsed: out.relapsed,
        ...(out.reopenedGoalId ? { reopenedGoalId: out.reopenedGoalId } : {}),
        ...(out.autoRevertedProposalIds?.length ? { autoRevertedProposalIds: out.autoRevertedProposalIds } : {}),
      });
    }
    return PASS;
  };
}
