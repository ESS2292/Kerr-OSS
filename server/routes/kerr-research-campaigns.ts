import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "../atomic.ts";
import { startDueTimer, type DueTimer } from "../due-timer.ts";
import {
  advanceCampaign,
  campaignMarkdown,
  createCampaign,
  editCampaignFinding,
  matchesSourceScope,
  normalizeCampaignInterval,
  refreshDependentFindings,
  resolveOwnerFindingSuggestion,
  setCampaignBoundary,
  withdrawCampaignSource,
  type Campaign,
  type CampaignClaimEvidenceInput,
  type CampaignClaimInput,
  type CampaignObservation,
  type CampaignSourceInput,
  type SourceBoundary,
  type SourceBoundaryMode,
} from "../kerr/research-campaign.ts";
import { PASS, type RouteHandler } from "./table.ts";

export const KERR_CAMPAIGNS_PATH = "/api/kerr/research-campaigns";

export interface KerrResearchCampaignDeps {
  /** Runs one real Web Research council for a question under the current versioned scope boundary. */
  runCycle?(input: { question: string; boundary?: SourceBoundary; scopeVersion?: number }): Promise<CampaignObservation>;
  now?: () => number;
  /** False in tests that drive runDue directly. Production starts the due timer. */
  autoStart?: boolean;
}

export type KerrResearchCampaignRoutes = RouteHandler & {
  runDue(): Promise<void>;
  stopAuto(): void;
};

function normalize(campaign: Campaign): Campaign {
  return {
    ...campaign,
    auto: campaign.auto === true,
    nextRunAt: typeof campaign.nextRunAt === "number" ? campaign.nextRunAt : null,
    intervalMs: normalizeCampaignInterval(campaign.intervalMs),
  };
}

function readFile(path: string): Record<string, Campaign> {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed as Record<string, Campaign>).map(([id, campaign]) => [id, normalize(campaign)]));
  } catch { return {}; }
}

function parseSourcesInput(raw: unknown): CampaignSourceInput[] {
  if (!Array.isArray(raw)) return [];
  const out: CampaignSourceInput[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    if (typeof obj.url !== "string" || !obj.url.trim()) continue;
    const url = obj.url.trim();
    const title = typeof obj.title === "string" && obj.title.trim() ? obj.title.trim() : url;
    const id = typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : undefined;
    const version = typeof obj.version === "string" && obj.version.trim() ? obj.version.trim() : undefined;
    const excerpt = typeof obj.excerpt === "string" && obj.excerpt.trim() ? obj.excerpt.trim() : undefined;
    out.push({
      url,
      title,
      ...(id ? { id } : {}),
      ...(version ? { version } : {}),
      ...(excerpt ? { excerpt } : {}),
    });
  }
  return out;
}

function parseClaimsInput(raw: unknown): CampaignClaimInput[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: CampaignClaimInput[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    if (typeof obj.text !== "string" || !obj.text.trim()) continue;
    const sourceIds = Array.isArray(obj.sourceIds)
      ? obj.sourceIds.filter((s): s is string => typeof s === "string" && Boolean(s.trim()))
      : undefined;
    const sourceUrls = Array.isArray(obj.sourceUrls)
      ? obj.sourceUrls.filter((s): s is string => typeof s === "string" && Boolean(s.trim()))
      : undefined;
    const evidence: CampaignClaimEvidenceInput[] | undefined = Array.isArray(obj.evidence)
      ? obj.evidence.flatMap((ev) => {
        if (!ev || typeof ev !== "object" || Array.isArray(ev)) return [];
        const e = ev as Record<string, unknown>;
        return [{
          ...(typeof e.sourceId === "string" && e.sourceId.trim() ? { sourceId: e.sourceId.trim() } : {}),
          ...(typeof e.sourceUrl === "string" && e.sourceUrl.trim() ? { sourceUrl: e.sourceUrl.trim() } : {}),
          ...(typeof e.version === "string" && e.version.trim() ? { version: e.version.trim() } : {}),
          ...(typeof e.location === "string" && e.location.trim() ? { location: e.location.trim() } : {}),
          ...(typeof e.excerpt === "string" && e.excerpt.trim() ? { excerpt: e.excerpt.trim() } : {}),
        }];
      })
      : undefined;
    const kind = obj.kind === "direct" || obj.kind === "inference" ? obj.kind : undefined;
    out.push({
      text: obj.text.trim(),
      ...(sourceIds?.length ? { sourceIds } : {}),
      ...(sourceUrls?.length ? { sourceUrls } : {}),
      ...(evidence?.length ? { evidence } : {}),
      ...(kind ? { kind } : {}),
    });
  }
  return out.length ? out : undefined;
}

function hasNewSubstance(base: Campaign, observation: CampaignObservation): boolean {
  const knownFindings = new Set(base.findings.map((item) => item.text.trim().replace(/\s+/g, " ").toLowerCase()));
  const hasNewFinding = observation.findings.some((text) => {
    const key = text.trim().replace(/\s+/g, " ").toLowerCase();
    return Boolean(key) && !knownFindings.has(key);
  });
  if (hasNewFinding) return true;
  const hasNewClaim = (observation.claims ?? []).some((claim) => {
    const key = claim.text.trim().replace(/\s+/g, " ").toLowerCase();
    return Boolean(key) && !knownFindings.has(key);
  });
  if (hasNewClaim) return true;
  const knownSources = new Map(base.sources.map((src) => [src.url, src]));
  for (const src of observation.sources) {
    const url = src.url.trim();
    if (!url) continue;
    const existing = knownSources.get(url);
    if (!existing) {
      // Proposal 07: A new URL without new evidence (no version/excerpt) does NOT count as progress!
      if (src.version?.trim() || src.excerpt?.trim()) return true;
      continue;
    }
    if (existing.status === "withdrawn") continue;
    if (src.version?.trim() && src.version.trim() !== existing.version) return true;
    if (src.excerpt?.trim() && src.excerpt.trim() !== existing.excerpt) return true;
  }
  return false;
}

export function createKerrResearchCampaignRoutes(dataDir: string, deps: KerrResearchCampaignDeps = {}): KerrResearchCampaignRoutes {
  const file = join(dataDir, "research-campaigns.json");
  const clock = deps.now ?? Date.now;
  let campaigns = readFile(file);
  let timer: DueTimer | null = null;
  const running = new Set<string>();
  const save = () => {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileAtomic(file, `${JSON.stringify(campaigns, null, 2)}\n`, { mode: 0o600 });
  };

  function nextDue(): number | null {
    let soonest: number | null = null;
    const now = clock();
    for (const campaign of Object.values(campaigns)) {
      if (!campaign.auto || campaign.status !== "running" || campaign.cycles >= campaign.maxCycles) continue;
      const at = campaign.nextRunAt ?? now;
      soonest = soonest === null ? at : Math.min(soonest, at);
    }
    return soonest;
  }

  async function runOne(id: string, at: number): Promise<Campaign> {
    if (!deps.runCycle) throw new Error("the research runner is not ready");
    if (running.has(id)) throw new Error("this campaign is already running");
    const current = campaigns[id];
    if (!current) throw new Error("no such campaign");
    running.add(id);
    try {
      let base = current;
      if (!base.tree.length) {
        // Seeding the root is not a research cycle; the first real run resolves it.
        base = { ...base, tree: [{ id: "q1", question: base.question, status: "open" }], updatedAt: at };
        campaigns[id] = base;
      }
      const node = base.tree.find((item) => item.status === "open");
      if (!node) {
        const done = { ...base, status: "done" as const, nextRunAt: null, updatedAt: at };
        campaigns[id] = done;
        save();
        return done;
      }
      try {
        const startedScopeVersion = base.boundary?.scopeVersion ?? 0;
        const observation = await deps.runCycle({
          question: node.question,
          ...(base.boundary ? { boundary: base.boundary, scopeVersion: base.boundary.scopeVersion } : {}),
        });
        // Re-read CURRENT campaign state so concurrent scope narrowing, source withdrawal, or owner edits
        // that happened while this retrieval was pending are strictly preserved (Proposal 05 & 08).
        const latest = campaigns[id] ?? base;
        const withdrawnUrls = new Set(latest.sources.filter((s) => s.status === "withdrawn").map((s) => s.url));
        const filteredSources = observation.sources.filter((src) => {
          if (withdrawnUrls.has(src.url.trim())) return false;
          if (latest.boundary?.mode === "only" && !matchesSourceScope(src.url, latest.boundary.allowedSources, src.redirectUrl)) return false;
          return true;
        });
        const droppedUrls = new Set(
          observation.sources
            .map((s) => s.url.trim())
            .filter((u) => !filteredSources.some((kept) => kept.url.trim() === u)),
        );
        const filteredClaims = observation.claims?.filter((claim) => {
          const urls = [
            ...(claim.sourceUrls ?? []),
            ...(claim.evidence?.map((e) => e.sourceUrl).filter((u): u is string => Boolean(u)) ?? []),
          ];
          return urls.length === 0 || urls.some((u) => !droppedUrls.has(u.trim()));
        });
        const staleLateResponse = Boolean(latest.boundary && latest.boundary.scopeVersion > startedScopeVersion);
        const sanitizedObservation: CampaignObservation = {
          ...observation,
          sources: filteredSources,
          ...(filteredClaims ? { claims: filteredClaims } : {}),
          // Drop findings if a stale late response arrived after scope narrowing with zero remaining allowed sources.
          findings: staleLateResponse && filteredSources.length === 0 ? [] : observation.findings,
          scopeVersion: observation.scopeVersion ?? startedScopeVersion,
        };
        // Only resolve the open question if the cycle produced new facts or changed evidence (Proposal 07).
        const resolvedNodeId = hasNewSubstance(latest, sanitizedObservation) ? node.id : undefined;
        const advanced = advanceCampaign(latest, { ...sanitizedObservation, ...(resolvedNodeId ? { resolvedNodeId } : {}) }, at);
        const next: Campaign = {
          ...advanced,
          nextRunAt: advanced.auto && advanced.status === "running" && advanced.cycles < advanced.maxCycles
            ? at + advanced.intervalMs
            : null,
        };
        campaigns[id] = next;
        save();
        return next;
      } catch (error) {
        const latest = campaigns[id] ?? base;
        const retry = { ...latest, nextRunAt: latest.auto ? at + latest.intervalMs : latest.nextRunAt, updatedAt: at };
        campaigns[id] = retry;
        save();
        throw error;
      }
    } finally {
      running.delete(id);
    }
  }

  async function runDue(): Promise<void> {
    if (!deps.runCycle) return;
    const at = clock();
    const due = Object.values(campaigns)
      .filter((campaign) => campaign.auto && campaign.status === "running" && campaign.cycles < campaign.maxCycles && (campaign.nextRunAt ?? at) <= at)
      .map((campaign) => campaign.id);
    for (const id of due) {
      try { await runOne(id, at); } catch { /* The next due time is persisted; surface errors on manual runs. */ }
    }
  }

  function ensureTimer(): void {
    if (timer || !deps.runCycle || deps.autoStart === false) return;
    timer = startDueTimer({
      next: nextDue,
      run: runDue,
      now: clock,
      retryMs: 30_000,
      onError: (error) => console.error("research campaign auto-run failed", error),
    });
  }

  const handler: RouteHandler = async ({ path, method, auth, json, res, readBody, req }) => {
    if (path !== KERR_CAMPAIGNS_PATH) return PASS;
    if (!auth.scopes.includes("admin")) return json(res, 403, { error: "Research campaigns require the admin scope" });
    if (method === "GET") return json(res, 200, { campaigns: Object.values(campaigns).sort((a, b) => b.updatedAt - a.updatedAt) });
    if (method !== "POST") return json(res, 405, { error: "Use GET or POST." });
    let raw: unknown;
    try { raw = await readBody(req, 65_536); } catch { return json(res, 400, { error: "Send a campaign action." }); }
    const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    const action = typeof body.action === "string" ? body.action : "";
    const now = clock();
    if (action === "create") {
      const question = typeof body.question === "string" ? body.question.trim() : "";
      if (!question) return json(res, 400, { error: "question is required" });
      const maxCycles = typeof body.maxCycles === "number" && Number.isFinite(body.maxCycles)
        ? Math.min(100, Math.max(1, Math.floor(body.maxCycles)))
        : undefined;
      const id = `campaign-${now.toString(36)}`;
      campaigns[id] = createCampaign({
        id,
        question,
        now,
        ...(maxCycles !== undefined ? { maxCycles } : {}),
        auto: body.auto === true,
        intervalMs: normalizeCampaignInterval(body.intervalMs),
      });
      save();
      if (campaigns[id]!.auto) { ensureTimer(); timer?.poke(); }
      return json(res, 201, { campaign: campaigns[id] });
    }
    const id = typeof body.id === "string" ? body.id : "";
    const current = campaigns[id];
    if (!current) return json(res, 404, { error: "no such campaign" });
    if (action === "run") {
      try {
        const campaign = await runOne(id, now);
        if (campaign.auto) { ensureTimer(); timer?.poke(); }
        return json(res, 200, { campaign });
      } catch (error) {
        return json(res, running.has(id) ? 409 : 503, { error: error instanceof Error ? error.message : String(error), campaign: campaigns[id] });
      }
    }
    if (action === "auto") {
      const auto = body.auto === true;
      const intervalMs = body.intervalMs === undefined ? current.intervalMs : normalizeCampaignInterval(body.intervalMs);
      const canResume = current.cycles < current.maxCycles && (current.tree.length === 0 || current.tree.some((node) => node.status === "open"));
      const status = auto && canResume ? "running" : current.status;
      campaigns[id] = {
        ...current,
        auto,
        intervalMs,
        status,
        ...(auto && canResume ? { stalledCycles: 0, stallReason: undefined } : {}),
        nextRunAt: auto && status === "running" ? now + intervalMs : null,
        updatedAt: now,
      };
      save();
      if (auto) { ensureTimer(); timer?.poke(); }
      return json(res, 200, { campaign: campaigns[id] });
    }
    if (action === "advance") {
      const addQuestions = Array.isArray(body.addQuestions) ? body.addQuestions.filter((item): item is string => typeof item === "string") : [];
      const findings = Array.isArray(body.findings) ? body.findings.filter((item): item is string => typeof item === "string") : [];
      const claims = parseClaimsInput(body.claims);
      const sources = parseSourcesInput(body.sources);
      const resolvedNodeId = typeof body.resolvedNodeId === "string" ? body.resolvedNodeId : undefined;
      const advanced = advanceCampaign(current, {
        addQuestions,
        findings,
        ...(claims ? { claims } : {}),
        sources,
        resolvedNodeId,
      }, now);
      campaigns[id] = {
        ...advanced,
        nextRunAt: advanced.auto && advanced.status === "running" ? now + advanced.intervalMs : null,
      };
      save();
      return json(res, 200, { campaign: campaigns[id] });
    }
    if (action === "withdraw-source") {
      const sourceId = typeof body.sourceId === "string" ? body.sourceId.trim() : undefined;
      const url = typeof body.url === "string" ? body.url.trim() : undefined;
      const reason = typeof body.reason === "string" ? body.reason.trim() : undefined;
      if (!sourceId && !url) return json(res, 400, { error: "sourceId or url is required" });
      const result = withdrawCampaignSource(current, { sourceId, url, reason }, now);
      if (!result.withdrawnSourceId) return json(res, 404, { error: "no such source in campaign" });
      campaigns[id] = result.campaign;
      save();
      return json(res, 200, {
        campaign: result.campaign,
        withdrawnSourceId: result.withdrawnSourceId,
        affectedCount: result.affectedCount,
        unaffectedSupportedCount: result.unaffectedSupportedCount,
      });
    }
    if (action === "set-boundary") {
      const mode: SourceBoundaryMode = body.mode === "only" || body.mode === "prefer" ? body.mode : "open";
      const allowedSources = Array.isArray(body.allowedSources)
        ? body.allowedSources.filter((item): item is string => typeof item === "string")
        : [];
      campaigns[id] = setCampaignBoundary(current, { mode, allowedSources }, now);
      save();
      return json(res, 200, { campaign: campaigns[id] });
    }
    if (action === "edit-finding") {
      const index = typeof body.index === "number" ? Math.floor(body.index) : -1;
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (index < 0 || index >= current.findings.length || !text) return json(res, 400, { error: "valid finding index and text are required" });
      campaigns[id] = editCampaignFinding(current, index, text, now);
      save();
      return json(res, 200, { campaign: campaigns[id] });
    }
    if (action === "refresh-dependent") {
      const sourceId = typeof body.sourceId === "string" ? body.sourceId.trim() : "";
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (!sourceId || !text) return json(res, 400, { error: "sourceId and replacement text are required" });
      const result = refreshDependentFindings(current, sourceId, text, now);
      campaigns[id] = result.campaign;
      save();
      return json(res, 200, result);
    }
    if (action === "resolve-suggestion") {
      const index = typeof body.index === "number" ? Math.floor(body.index) : -1;
      const decision = body.decision === "accept" ? "accept" : "keep-owner";
      if (index < 0 || index >= current.findings.length) return json(res, 400, { error: "valid finding index is required" });
      campaigns[id] = resolveOwnerFindingSuggestion(current, index, decision, now);
      save();
      return json(res, 200, { campaign: campaigns[id] });
    }
    if (action === "export") return json(res, 200, { markdown: campaignMarkdown(current) });
    return json(res, 400, { error: "unknown campaign action" });
  };

  if (deps.autoStart !== false && Object.values(campaigns).some((campaign) => campaign.auto)) ensureTimer();
  return Object.assign(handler, {
    runDue,
    stopAuto() {
      timer?.stop();
      timer = null;
    },
  });
}
