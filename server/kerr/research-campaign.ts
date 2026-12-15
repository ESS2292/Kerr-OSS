export type CampaignStatus = "running" | "stalled" | "done";
export type CampaignNodeStatus = "open" | "resolved";
export type CampaignSourceStatus = "active" | "withdrawn" | "changed";
export type ClaimKind = "direct" | "inference";
export type ClaimSupportStatus = "supported" | "needs-review" | "unsupported";
export type SourceBoundaryMode = "open" | "prefer" | "only";

export interface SourceBoundary {
  mode: SourceBoundaryMode;
  allowedSources: string[];
  scopeVersion: number;
  updatedAt: number;
}

export interface FindingVersionEntry {
  text: string;
  updatedAt: number;
  reason?: string;
}

export interface CampaignNode {
  id: string;
  question: string;
  status: CampaignNodeStatus;
}

export interface CampaignSource {
  id: string;
  url: string;
  title: string;
  version?: string;
  excerpt?: string;
  /** Proposal 05: True under "prefer" mode when evidence came from outside the preferred list. */
  outsidePreferredScope?: boolean;
  /** Proposal 05: Recorded redirect URL if the retrieval redirected. */
  redirectUrl?: string;
  status?: CampaignSourceStatus;
  withdrawnAt?: number;
  withdrawnReason?: string;
}

export interface OutboundResearchRequest {
  url: string;
  redirectUrl?: string;
  allowed: boolean;
  reason?: string;
}

export interface ClaimEvidence {
  sourceId: string;
  version?: string;
  location?: string;
  excerpt?: string;
  outsidePreferredScope?: boolean;
}

export interface CampaignFinding {
  id?: string;
  text: string;
  sourceIds: string[];
  evidence?: ClaimEvidence[];
  kind?: ClaimKind;
  status?: ClaimSupportStatus;
  lostSupportReason?: string;
  /** Proposal 08: Owner-written/edited findings are protected from automatic overwrite. */
  ownerEdited?: boolean;
  suggestedUpdate?: string;
  previousVersions?: FindingVersionEntry[];
}

export interface Campaign {
  id: string;
  question: string;
  tree: CampaignNode[];
  cycles: number;
  maxCycles: number;
  status: CampaignStatus;
  sources: CampaignSource[];
  findings: CampaignFinding[];
  /** Proposal 05: Optional research source boundary ("only" | "prefer" | "open") saved as versioned scope. */
  boundary?: SourceBoundary;
  /** Proposal 05: True when "only" boundary material could not answer the question. */
  unansweredByBoundary?: boolean;
  boundaryNotice?: string;
  excludedByBoundary?: string[];
  /** Proposal 05: Recorded outgoing retrieval destinations (including redirects). */
  outboundRequests?: OutboundResearchRequest[];
  /** Active source IDs that were read but not linked to any claim. */
  readingList?: string[];
  /** Shown when a campaign pauses after repeated unchanged cycles. */
  stallReason?: string;
  createdAt: number;
  updatedAt: number;
  stalledCycles: number;
  /** User-enabled unattended research. */
  auto: boolean;
  nextRunAt: number | null;
  intervalMs: number;
}

export interface CampaignSourceInput {
  id?: string;
  url: string;
  title: string;
  version?: string;
  excerpt?: string;
  redirectUrl?: string;
  outsidePreferredScope?: boolean;
}

export interface CampaignClaimEvidenceInput {
  sourceId?: string;
  sourceUrl?: string;
  version?: string;
  location?: string;
  excerpt?: string;
}

export interface CampaignClaimInput {
  text: string;
  sourceIds?: string[];
  sourceUrls?: string[];
  evidence?: CampaignClaimEvidenceInput[];
  kind?: ClaimKind;
}

export interface CampaignObservation {
  addQuestions: string[];
  sources: CampaignSourceInput[];
  findings: string[];
  /** Optional structured per-claim evidence entries (Proposal 06). */
  claims?: CampaignClaimInput[];
  resolvedNodeId?: string;
  /** Proposal 05: Scope version active when this retrieval was initiated. */
  scopeVersion?: number;
  /** Proposal 05: Recorded outgoing retrieval destinations including redirects. */
  outboundRequests?: OutboundResearchRequest[];
}

/**
 * Proposal 05: Strictly checks a URL or document path against authorized origins/documents.
 * NEVER matches on title substrings. Checks both initial URL and redirect target when provided.
 */
export function matchesSourceScope(
  url: string,
  allowedSources: readonly string[],
  redirectUrl?: string,
): boolean {
  if (allowedSources.length === 0) return false;
  const checkSingle = (rawTarget: string): boolean => {
    const target = rawTarget.trim();
    if (!target) return false;
    let parsedTarget: URL | null = null;
    try { parsedTarget = new URL(target); } catch { parsedTarget = null; }
    const targetLower = target.toLowerCase();

    for (const rawRule of allowedSources) {
      const rule = rawRule.trim();
      if (!rule) continue;
      const ruleLower = rule.toLowerCase();
      if (targetLower === ruleLower) return true;

      // Full URL rule (origin + optional path prefix)
      if (/^https?:\/\//i.test(rule)) {
        try {
          const parsedRule = new URL(rule);
          if (!parsedTarget) continue;
          if (parsedTarget.origin.toLowerCase() !== parsedRule.origin.toLowerCase()) continue;
          const rulePath = parsedRule.pathname.replace(/\/+$/, "");
          const targetPath = parsedTarget.pathname;
          if (!rulePath || rulePath === "/") return true;
          if (targetPath === rulePath || targetPath.startsWith(`${rulePath}/`)) return true;
        } catch {
          continue;
        }
        continue;
      }

      // Bare hostname, host/path, or exact authorized document basename (NEVER title substrings)
      if (parsedTarget) {
        const slashIdx = ruleLower.indexOf("/");
        const ruleHost = slashIdx === -1 ? ruleLower : ruleLower.slice(0, slashIdx);
        const rulePath = slashIdx === -1 ? "" : ruleLower.slice(slashIdx).replace(/\/+$/, "");
        const targetHost = parsedTarget.hostname.toLowerCase();
        const hostMatches = targetHost === ruleHost || targetHost.endsWith(`.${ruleHost}`);
        if (hostMatches) {
          if (!rulePath) return true;
          const tPath = parsedTarget.pathname.toLowerCase();
          if (tPath === rulePath || tPath.startsWith(`${rulePath}/`)) return true;
        }
        // Authorized document basename (e.g. "price.pdf" matching exact final path segment "/price.pdf")
        if (slashIdx === -1 && /\.[a-z0-9]{2,6}$/i.test(ruleLower)) {
          const base = parsedTarget.pathname.toLowerCase().split("/").filter(Boolean).pop() ?? "";
          if (base === ruleLower) return true;
        }
        continue;
      }

      // Local authorized document path rule (non-HTTP)
      const normTarget = targetLower.replace(/\\/g, "/");
      const normRule = ruleLower.replace(/\\/g, "/").replace(/\/+$/, "");
      if (normTarget === normRule || normTarget.startsWith(`${normRule}/`)) return true;
    }
    return false;
  };

  if (!checkSingle(url)) return false;
  if (redirectUrl && !checkSingle(redirectUrl)) return false;
  return true;
}

export function createCampaign(input: { id: string; question: string; maxCycles?: number; now: number; auto?: boolean; intervalMs?: number }): Campaign {
  return {
    id: input.id,
    question: input.question,
    tree: [],
    cycles: 0,
    maxCycles: input.maxCycles ?? 8,
    status: "running",
    sources: [],
    findings: [],
    createdAt: input.now,
    updatedAt: input.now,
    stalledCycles: 0,
    auto: input.auto === true,
    nextRunAt: input.auto === true ? input.now + normalizeCampaignInterval(input.intervalMs) : null,
    intervalMs: normalizeCampaignInterval(input.intervalMs),
  };
}

export const DEFAULT_CAMPAIGN_INTERVAL_MS = 15 * 60_000;

export function normalizeCampaignInterval(value: unknown): number {
  const parsed = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : DEFAULT_CAMPAIGN_INTERVAL_MS;
  return Math.min(7 * 24 * 60 * 60_000, Math.max(1_000, parsed));
}

function nextNodeId(tree: readonly CampaignNode[]): string {
  let index = tree.length + 1;
  while (tree.some((node) => node.id === `q${index}`)) index += 1;
  return `q${index}`;
}

function normalizeTextKey(text: string): string {
  return text.trim().replace(/\s+/g, " ").toLowerCase();
}

function extractInlineSourceRefs(text: string): string[] {
  const refs: string[] = [];
  const seen = new Set<string>();
  const addRef = (raw: string) => {
    const id = raw.toUpperCase();
    if (!seen.has(id)) {
      seen.add(id);
      refs.push(id);
    }
  };
  for (const match of text.matchAll(/[[(]([^\]()]+)[\])]/g)) {
    const inside = match[1] ?? "";
    for (const token of inside.matchAll(/\bW(\d+)\b/gi)) {
      addRef(`W${token[1]}`);
    }
  }
  return refs;
}

function computeReadingList(sources: readonly CampaignSource[], findings: readonly CampaignFinding[]): string[] {
  const cited = new Set<string>();
  for (const finding of findings) {
    for (const id of finding.sourceIds) cited.add(id);
    for (const ev of finding.evidence ?? []) cited.add(ev.sourceId);
  }
  return sources
    .filter((source) => source.status !== "withdrawn" && !cited.has(source.id))
    .map((source) => source.id);
}

function buildStallReason(question: string, tree: readonly CampaignNode[], capped: boolean): string {
  const openQuestions = tree.filter((node) => node.status === "open").map((node) => node.question);
  const openSummary = openQuestions.length > 0
    ? `Open question${openQuestions.length > 1 ? "s" : ""}: ${openQuestions.slice(0, 3).join("; ")}`
    : `Open question: ${question}`;
  if (capped) return `Reached cycle limit. ${openSummary}`;
  return `Paused after 2 cycles without new facts, changed evidence, or settled questions. ${openSummary}`;
}

function findingFingerprint(finding: CampaignFinding): string {
  const sources = [...finding.sourceIds].sort().join(",");
  const ev = (finding.evidence ?? [])
    .map((item) => `${item.sourceId}:${item.version ?? ""}:${item.location ?? ""}:${item.excerpt ?? ""}`)
    .sort()
    .join("|");
  return `${normalizeTextKey(finding.text)}::${sources}::${ev}`;
}

/**
 * Pure campaign advance:
 * - Proposal 06: binds each claim only to its own cited sources/evidence, separates direct vs inference,
 *   keeps uncited sources in readingList, and marks dependent claims for review if a source version changes.
 * - Proposal 07: counts only new facts, changed evidence, new subquestions, or newly settled questions as progress.
 *   Repeated unchanged URLs earn zero progress and pause the campaign after 2 unchanged cycles.
 */
export function advanceCampaign(campaign: Campaign, observation: CampaignObservation, now: number): Campaign {
  const tree: CampaignNode[] = campaign.tree.map((node) => ({ ...node }));
  let addedQuestions = 0;
  for (const question of observation.addQuestions) {
    const text = question.trim();
    if (!text) continue;
    const key = normalizeTextKey(text);
    if (tree.some((node) => normalizeTextKey(node.question) === key)) continue;
    tree.push({ id: nextNodeId(tree), question: text, status: "open" });
    addedQuestions += 1;
  }

  let resolvedNow = false;
  if (observation.resolvedNodeId) {
    const node = tree.find((item) => item.id === observation.resolvedNodeId);
    if (node && node.status !== "resolved") {
      node.status = "resolved";
      resolvedNow = true;
    }
  }

  const sources: CampaignSource[] = campaign.sources.map((source) => ({ ...source }));
  const localIdMap = new Map<string, string>();
  const urlToId = new Map<string, string>(sources.map((source) => [source.url, source.id]));
  const cycleSourceIds: string[] = [];
  const changedSourceIds = new Map<string, { previousVersion?: string; nextVersion?: string }>();
  const excludedByBoundary = new Set<string>(campaign.excludedByBoundary ?? []);
  const boundary = campaign.boundary;
  const staleScope = Boolean(
    boundary
    && typeof observation.scopeVersion === "number"
    && observation.scopeVersion < boundary.scopeVersion,
  );
  const matchesBoundary = (url: string, redirectUrl?: string): boolean => {
    if (!boundary || boundary.mode === "open") return true;
    return matchesSourceScope(url, boundary.allowedSources, redirectUrl);
  };
  let changedEvidence = 0;

  const orderedObservationSources = boundary?.mode === "prefer"
    ? [...observation.sources].sort((a, b) => Number(matchesBoundary(b.url, b.redirectUrl)) - Number(matchesBoundary(a.url, a.redirectUrl)))
    : observation.sources;

  for (const rawSource of orderedObservationSources) {
    const url = rawSource.url.trim();
    if (!url) continue;
    const title = rawSource.title.trim() || url;
    const redirectUrl = rawSource.redirectUrl?.trim() || undefined;
    const inScope = matchesBoundary(url, redirectUrl);
    if (boundary?.mode === "only" && !inScope) {
      excludedByBoundary.add(redirectUrl ?? url);
      continue;
    }
    const outsidePreferredScope = boundary?.mode === "prefer" && !inScope ? true : rawSource.outsidePreferredScope === true;
    const version = rawSource.version?.trim() || undefined;
    const excerpt = rawSource.excerpt?.trim() || undefined;
    const localTag = rawSource.id?.trim().toUpperCase();

    const existing = sources.find((item) => item.url === url);
    if (existing) {
      // Never allow an observation (especially a stale late response) to silently reinstate a withdrawn source!
      if (existing.status === "withdrawn") {
        if (localTag) localIdMap.set(localTag, existing.id);
        urlToId.set(url, existing.id);
        continue;
      }
      const versionChanged = Boolean(version && version !== existing.version);
      const excerptChanged = Boolean(excerpt && excerpt !== existing.excerpt);
      if (versionChanged || excerptChanged) {
        const previousVersion = existing.version;
        if (version) existing.version = version;
        if (excerpt) existing.excerpt = excerpt;
        if (title && title !== url) existing.title = title;
        if (outsidePreferredScope) existing.outsidePreferredScope = true;
        existing.status = "active";
        changedEvidence += 1;
        changedSourceIds.set(existing.id, { previousVersion, nextVersion: version });
      }
      if (localTag) localIdMap.set(localTag, existing.id);
      if (!cycleSourceIds.includes(existing.id)) cycleSourceIds.push(existing.id);
      urlToId.set(url, existing.id);
      continue;
    }

    // If this observation arrived from a superseded scope version, drop new sources that weren't already active.
    if (staleScope && boundary?.mode === "only" && !inScope) {
      excludedByBoundary.add(url);
      continue;
    }

    const id = `W${sources.length + 1}`;
    const created: CampaignSource = {
      id,
      url,
      title,
      ...(version ? { version } : {}),
      ...(excerpt ? { excerpt } : {}),
      ...(redirectUrl ? { redirectUrl } : {}),
      ...(outsidePreferredScope ? { outsidePreferredScope: true } : {}),
    };
    sources.push(created);
    if (localTag) localIdMap.set(localTag, id);
    cycleSourceIds.push(id);
    urlToId.set(url, id);
    // Proposal 07: A new URL without new evidence (no version/excerpt and not tied to a new fact)
    // stays in readingList and MUST NOT count as progress or reset the stall counter!
    if (version || excerpt) {
      changedEvidence += 1;
    }
  }

  const sourceById = new Map<string, CampaignSource>(sources.map((source) => [source.id, source]));
  const resolveRef = (ref: string | undefined, url?: string): string | null => {
    if (url?.trim()) {
      const byUrl = urlToId.get(url.trim());
      if (byUrl) return byUrl;
    }
    if (!ref?.trim()) return null;
    const upper = ref.trim().toUpperCase();
    if (localIdMap.has(upper)) return localIdMap.get(upper)!;
    if (sourceById.has(upper)) return upper;
    return null;
  };

  // Mark prior findings that depend on a changed source version as needing review.
  const findings: CampaignFinding[] = campaign.findings.map((finding) => {
    const affected = finding.sourceIds.filter((id) => changedSourceIds.has(id));
    if (affected.length === 0) return { ...finding, sourceIds: [...finding.sourceIds], ...(finding.evidence ? { evidence: finding.evidence.map((e) => ({ ...e })) } : {}) };
    const change = changedSourceIds.get(affected[0]!)!;
    const reason = change.previousVersion && change.nextVersion
      ? `Source ${affected[0]} updated (${change.previousVersion} -> ${change.nextVersion}); re-verify claim.`
      : `Source ${affected[0]} changed; re-verify claim.`;
    return {
      ...finding,
      sourceIds: [...finding.sourceIds],
      ...(finding.evidence ? { evidence: finding.evidence.map((e) => ({ ...e })) } : {}),
      status: "needs-review",
      lostSupportReason: reason,
    };
  });

  const existingFingerprints = new Set(findings.map(findingFingerprint));
  const existingTexts = new Set(findings.map((item) => normalizeTextKey(item.text)));
  let addedFacts = 0;

  const pushIfNew = (candidate: CampaignFinding) => {
    const fp = findingFingerprint(candidate);
    const textKey = normalizeTextKey(candidate.text);
    // Do not count identical repeated findings as new progress.
    if (existingFingerprints.has(fp) || (existingTexts.has(textKey) && candidate.sourceIds.every((id) => !changedSourceIds.has(id)))) {
      return;
    }
    existingFingerprints.add(fp);
    existingTexts.add(textKey);
    findings.push(candidate);
    addedFacts += 1;
  };

  // 1. Structured claims with explicit per-claim source binding, version/location/excerpt, and direct/inference kind.
  const claims = observation.claims ?? [];
  for (const claim of claims) {
    const text = claim.text.trim();
    if (!text) continue;
    const resolvedIds: string[] = [];
    const addId = (id: string | null) => {
      if (id && !resolvedIds.includes(id)) resolvedIds.push(id);
    };
    const evidenceList: ClaimEvidence[] = [];
    const seenEvidence = new Set<string>();

    for (const ev of claim.evidence ?? []) {
      const id = resolveRef(ev.sourceId, ev.sourceUrl);
      if (!id) continue;
      addId(id);
      const src = sourceById.get(id);
      const version = ev.version?.trim() || src?.version;
      const location = ev.location?.trim() || undefined;
      const excerpt = ev.excerpt?.trim() || src?.excerpt;
      const key = `${id}:${version ?? ""}:${location ?? ""}:${excerpt ?? ""}`;
      if (!seenEvidence.has(key)) {
        seenEvidence.add(key);
        evidenceList.push({
          sourceId: id,
          ...(version ? { version } : {}),
          ...(location ? { location } : {}),
          ...(excerpt ? { excerpt } : {}),
          ...(src?.outsidePreferredScope ? { outsidePreferredScope: true } : {}),
        });
      }
    }

    for (const ref of claim.sourceIds ?? []) addId(resolveRef(ref));
    for (const url of claim.sourceUrls ?? []) addId(resolveRef(undefined, url));
    if (resolvedIds.length === 0) {
      for (const inlineRef of extractInlineSourceRefs(text)) addId(resolveRef(inlineRef));
    }

    // Backfill evidence entries for linked sources that carry version/excerpt metadata.
    for (const id of resolvedIds) {
      if (evidenceList.some((ev) => ev.sourceId === id)) continue;
      const src = sourceById.get(id);
      if (src?.version || src?.excerpt) {
        evidenceList.push({
          sourceId: id,
          ...(src.version ? { version: src.version } : {}),
          ...(src.excerpt ? { excerpt: src.excerpt } : {}),
        });
      }
    }

    const activeLinked = resolvedIds.filter((id) => sourceById.get(id)?.status !== "withdrawn");
    // Proposal 06: Validate evidence excerpt against retrieved source excerpt when both exist.
    const evidenceValid = evidenceList.every((ev) => {
      const src = sourceById.get(ev.sourceId);
      if (!src || src.status === "withdrawn") return false;
      if (ev.excerpt && src.excerpt && !src.excerpt.toLowerCase().includes(ev.excerpt.toLowerCase()) && !ev.excerpt.toLowerCase().includes(src.excerpt.toLowerCase())) {
        return false;
      }
      return true;
    });
    const kind: ClaimKind = claim.kind ?? (resolvedIds.length > 0 ? "direct" : "inference");
    const status: ClaimSupportStatus | undefined = activeLinked.length > 0
      ? (evidenceValid ? "supported" : "needs-review")
      : kind === "inference"
        ? undefined
        : "unsupported";

    pushIfNew({
      id: `f${findings.length + 1}`,
      text,
      sourceIds: resolvedIds,
      ...(evidenceList.length > 0 ? { evidence: evidenceList } : {}),
      kind,
      ...(status ? { status } : {}),
    });
  }

  // 2. Plain string findings: bind ONLY explicitly cited sources (never blindly attach all cycle sources).
  const cleanFindings = observation.findings.map((text) => text.trim()).filter(Boolean);
  const singleSourceLegacy = claims.length === 0 && cleanFindings.length === 1 && cycleSourceIds.length === 1;
  for (const text of cleanFindings) {
    if (claims.length > 0 && existingTexts.has(normalizeTextKey(text))) continue;
    const inlineRefs = extractInlineSourceRefs(text);
    const resolvedIds: string[] = [];
    for (const ref of inlineRefs) {
      const id = resolveRef(ref);
      if (id && !resolvedIds.includes(id)) resolvedIds.push(id);
    }

    if (resolvedIds.length === 0 && singleSourceLegacy) {
      const soleId = cycleSourceIds[0]!;
      const soleSrc = sourceById.get(soleId);
      if (!soleSrc?.version && !soleSrc?.excerpt) {
        pushIfNew({ text, sourceIds: [soleId] });
      } else {
        pushIfNew({
          text,
          sourceIds: [soleId],
          evidence: [{
            sourceId: soleId,
            ...(soleSrc.version ? { version: soleSrc.version } : {}),
            ...(soleSrc.excerpt ? { excerpt: soleSrc.excerpt } : {}),
          }],
          kind: "direct",
          status: soleSrc.status === "withdrawn" ? "unsupported" : "supported",
        });
      }
      continue;
    }

    if (resolvedIds.length > 0) {
      const evidenceList: ClaimEvidence[] = [];
      for (const id of resolvedIds) {
        const src = sourceById.get(id);
        if (src?.version || src?.excerpt) {
          evidenceList.push({
            sourceId: id,
            ...(src.version ? { version: src.version } : {}),
            ...(src.excerpt ? { excerpt: src.excerpt } : {}),
          });
        }
      }
      const activeLinked = resolvedIds.filter((id) => sourceById.get(id)?.status !== "withdrawn");
      pushIfNew({
        text,
        sourceIds: resolvedIds,
        ...(evidenceList.length > 0 ? { evidence: evidenceList } : {}),
        kind: "direct",
        status: activeLinked.length > 0 ? "supported" : "unsupported",
      });
    } else {
      // Uncited finding when multiple sources or zero sources exist: keep uncited as inference (do not fabricate citations).
      pushIfNew({
        text,
        sourceIds: [],
        kind: "inference",
      });
    }
  }

  const progressed = addedFacts > 0 || changedEvidence > 0 || resolvedNow || addedQuestions > 0;
  const stalledCycles = progressed ? 0 : campaign.stalledCycles + 1;
  const allResolved = tree.length > 0 && tree.every((node) => node.status === "resolved");
  const capped = campaign.cycles + 1 >= campaign.maxCycles;
  const status: CampaignStatus = allResolved ? "done" : stalledCycles >= 2 || capped ? "stalled" : "running";
  const readingList = computeReadingList(sources, findings);
  const stallReason = status === "stalled" ? buildStallReason(campaign.question, tree, capped && stalledCycles < 2) : undefined;
  const hasSupportedAllowed = boundary?.mode === "only"
    ? findings.some((f) => f.sourceIds.length > 0 && f.status !== "unsupported")
    : true;
  const unansweredByBoundary = boundary?.mode === "only" && !hasSupportedAllowed;
  const boundaryNotice = unansweredByBoundary
    ? `Allowed sources (${boundary.allowedSources.join(", ")}) did not answer the question under scope v${boundary.scopeVersion}.`
    : undefined;

  const outboundRequests = [
    ...(campaign.outboundRequests ?? []),
    ...(observation.outboundRequests ?? []),
  ].slice(-200);

  return {
    ...campaign,
    tree,
    sources,
    findings,
    ...(boundary ? { boundary } : {}),
    ...(boundary?.mode === "only" ? { unansweredByBoundary } : {}),
    ...(boundaryNotice ? { boundaryNotice } : { boundaryNotice: undefined }),
    ...(excludedByBoundary.size > 0 ? { excludedByBoundary: [...excludedByBoundary] } : {}),
    ...(outboundRequests.length > 0 ? { outboundRequests } : {}),
    ...(readingList.length > 0 ? { readingList } : { readingList: [] }),
    ...(stallReason ? { stallReason } : { stallReason: undefined }),
    cycles: campaign.cycles + 1,
    status,
    stalledCycles,
    nextRunAt: status === "running" ? campaign.nextRunAt : null,
    updatedAt: now,
  };
}

/** Proposal 05: Sets the research source boundary ("only" | "prefer" | "open") as a new versioned scope. */
export function setCampaignBoundary(
  campaign: Campaign,
  input: { mode: SourceBoundaryMode; allowedSources: readonly string[] },
  now: number,
): Campaign {
  const allowedSources = [...new Set(input.allowedSources.map((s) => s.trim()).filter(Boolean))];
  const scopeVersion = (campaign.boundary?.scopeVersion ?? 0) + 1;
  const boundary: SourceBoundary = {
    mode: input.mode,
    allowedSources,
    scopeVersion,
    updatedAt: now,
  };
  const activeAllowedSources = input.mode === "only"
    ? campaign.sources.filter((src) => src.status !== "withdrawn" && matchesSourceScope(src.url, allowedSources, src.redirectUrl))
    : campaign.sources;
  const unansweredByBoundary = input.mode === "only" && activeAllowedSources.length === 0;
  return {
    ...campaign,
    boundary,
    unansweredByBoundary,
    boundaryNotice: unansweredByBoundary
      ? `Only-these-sources scope v${scopeVersion} has no matching evidence yet (${allowedSources.join(", ") || "none specified"}).`
      : undefined,
    updatedAt: now,
  };
}

/** Proposal 08: Records an owner edit on a finding, preserving previous versions within retention limit. */
export function editCampaignFinding(
  campaign: Campaign,
  targetIndex: number,
  nextText: string,
  now: number,
  retentionLimit = 10,
): Campaign {
  const trimmed = nextText.trim();
  if (!trimmed || targetIndex < 0 || targetIndex >= campaign.findings.length) return campaign;
  const findings = campaign.findings.map((finding, idx) => {
    if (idx !== targetIndex) return finding;
    const prevVersions = [
      ...(finding.previousVersions ?? []),
      { text: finding.text, updatedAt: now, reason: "Owner edit" },
    ].slice(-Math.max(1, retentionLimit));
    return {
      ...finding,
      text: trimmed,
      ownerEdited: true,
      suggestedUpdate: undefined,
      previousVersions: prevVersions,
    };
  });
  return { ...campaign, findings, updatedAt: now };
}

/**
 * Proposal 08: Refreshes ONLY findings that depend on a changed/withdrawn source.
 * Preserves all unaffected findings and NEVER overwrites owner-edited text (stores suggestedUpdate instead),
 * keeping previous versions available within retention rules.
 */
export function refreshDependentFindings(
  campaign: Campaign,
  sourceId: string,
  replacementText: string,
  now: number,
  retentionLimit = 10,
): { campaign: Campaign; updatedCount: number; protectedOwnerEdits: number; untouchedCount: number } {
  const key = sourceId.trim().toUpperCase();
  const nextText = replacementText.trim();
  let updatedCount = 0;
  let protectedOwnerEdits = 0;
  let untouchedCount = 0;

  const findings = campaign.findings.map((finding) => {
    const depends = finding.sourceIds.some((id) => id.toUpperCase() === key)
      || (finding.evidence ?? []).some((ev) => ev.sourceId.toUpperCase() === key);
    if (!depends) {
      untouchedCount += 1;
      return finding;
    }
    if (finding.ownerEdited) {
      protectedOwnerEdits += 1;
      return {
        ...finding,
        status: "needs-review" as const,
        suggestedUpdate: nextText,
        lostSupportReason: `Source ${key} updated; owner edit preserved for review.`,
      };
    }
    updatedCount += 1;
    const prevVersions = [
      ...(finding.previousVersions ?? []),
      { text: finding.text, updatedAt: now, reason: `Refreshed from ${key}` },
    ].slice(-Math.max(1, retentionLimit));
    return {
      ...finding,
      text: nextText,
      status: "supported" as const,
      lostSupportReason: undefined,
      previousVersions: prevVersions,
    };
  });

  return {
    campaign: { ...campaign, findings, updatedAt: now },
    updatedCount,
    protectedOwnerEdits,
    untouchedCount,
  };
}

/** Proposal 08: Applies an owner's decision ("accept" proposed patch or "keep-owner") to a single paragraph only. */
export function resolveOwnerFindingSuggestion(
  campaign: Campaign,
  targetIndex: number,
  decision: "accept" | "keep-owner",
  now: number,
  retentionLimit = 10,
): Campaign {
  if (targetIndex < 0 || targetIndex >= campaign.findings.length) return campaign;
  const findings = campaign.findings.map((finding, idx) => {
    if (idx !== targetIndex) return finding;
    if (decision === "accept" && finding.suggestedUpdate) {
      const prevVersions = [
        ...(finding.previousVersions ?? []),
        { text: finding.text, updatedAt: now, reason: "Owner accepted proposed refresh" },
      ].slice(-Math.max(1, retentionLimit));
      return {
        ...finding,
        text: finding.suggestedUpdate,
        suggestedUpdate: undefined,
        status: "supported" as const,
        lostSupportReason: undefined,
        previousVersions: prevVersions,
      };
    }
    return {
      ...finding,
      suggestedUpdate: undefined,
      lostSupportReason: undefined,
    };
  });
  return { ...campaign, findings, updatedAt: now };
}

/** Proposal 08: Indexes claims by sourceId and source version so refreshes affect only dependent claims. */
export function indexClaimsBySourceVersion(campaign: Campaign): Record<string, number[]> {
  const index: Record<string, number[]> = {};
  const sourceMap = new Map(campaign.sources.map((s) => [s.id, s]));
  campaign.findings.forEach((finding, i) => {
    const keys = new Set<string>();
    for (const ev of finding.evidence ?? []) {
      const ver = ev.version ?? sourceMap.get(ev.sourceId)?.version ?? "unversioned";
      keys.add(`${ev.sourceId}@${ver}`);
    }
    for (const id of finding.sourceIds) {
      const ver = sourceMap.get(id)?.version ?? "unversioned";
      keys.add(`${id}@${ver}`);
    }
    for (const k of keys) {
      (index[k] ??= []).push(i);
    }
  });
  return index;
}

/**
 * Proposal 06: Withdraws a single source and removes support ONLY from claims that rely on it.
 * Unaffected claims remain supported.
 */
export function withdrawCampaignSource(
  campaign: Campaign,
  target: { sourceId?: string; url?: string; reason?: string },
  now: number,
): { campaign: Campaign; withdrawnSourceId: string | null; affectedCount: number; unaffectedSupportedCount: number } {
  const idMatch = target.sourceId?.trim().toUpperCase();
  const urlMatch = target.url?.trim();
  const foundIndex = campaign.sources.findIndex((source) =>
    (idMatch && source.id.toUpperCase() === idMatch) || (urlMatch && source.url === urlMatch),
  );
  if (foundIndex < 0) {
    return { campaign, withdrawnSourceId: null, affectedCount: 0, unaffectedSupportedCount: 0 };
  }

  const reason = target.reason?.trim() || "Source withdrawn";
  const sources: CampaignSource[] = campaign.sources.map((source, index) => (
    index === foundIndex
      ? { ...source, status: "withdrawn", withdrawnAt: now, withdrawnReason: reason }
      : { ...source }
  ));
  const withdrawn = sources[foundIndex]!;
  const activeSourceIds = new Set(sources.filter((source) => source.status !== "withdrawn").map((source) => source.id));

  let affectedCount = 0;
  let unaffectedSupportedCount = 0;

  const findings: CampaignFinding[] = campaign.findings.map((finding) => {
    const linkedIds = new Set<string>([
      ...finding.sourceIds,
      ...(finding.evidence ?? []).map((ev) => ev.sourceId),
    ]);
    const dependsOnWithdrawn = linkedIds.has(withdrawn.id);
    if (!dependsOnWithdrawn) {
      const hasActiveSupport = [...linkedIds].some((id) => activeSourceIds.has(id));
      if (hasActiveSupport) unaffectedSupportedCount += 1;
      return {
        ...finding,
        sourceIds: [...finding.sourceIds],
        ...(finding.evidence ? { evidence: finding.evidence.map((e) => ({ ...e })) } : {}),
        ...(hasActiveSupport && !finding.status ? { status: "supported" as const } : {}),
      };
    }

    affectedCount += 1;
    const remainingActive = [...linkedIds].filter((id) => id !== withdrawn.id && activeSourceIds.has(id));
    const nextStatus: ClaimSupportStatus = remainingActive.length > 0 ? "needs-review" : "unsupported";
    return {
      ...finding,
      sourceIds: [...finding.sourceIds],
      ...(finding.evidence ? { evidence: finding.evidence.map((e) => ({ ...e })) } : {}),
      status: nextStatus,
      lostSupportReason: `${withdrawn.id} (${withdrawn.title}) withdrawn: ${reason}`,
    };
  });

  const readingList = computeReadingList(sources, findings);
  return {
    campaign: {
      ...campaign,
      sources,
      findings,
      readingList,
      updatedAt: now,
    },
    withdrawnSourceId: withdrawn.id,
    affectedCount,
    unaffectedSupportedCount,
  };
}

export function campaignMarkdown(campaign: Campaign): string {
  const readingListIds = new Set(campaign.readingList ?? computeReadingList(campaign.sources, campaign.findings));
  const lines = [
    `# ${campaign.question}`,
    "",
    `Status: ${campaign.status} · ${campaign.cycles} cycles`,
    ...(campaign.stallReason ? [`Pause reason: ${campaign.stallReason}`] : []),
    "",
    "## Question tree",
    "",
    ...campaign.tree.map((node) => `- [${node.status === "resolved" ? "x" : " "}] ${node.question}`),
    "",
    "## Findings",
    "",
    ...(campaign.findings.length
      ? campaign.findings.map((finding) => {
        const tags: string[] = [];
        if (finding.kind === "inference") tags.push("[inference]");
        if (finding.status === "unsupported") tags.push("[needs fresh source]");
        else if (finding.status === "needs-review") tags.push("[needs review]");
        const cite = finding.sourceIds.length ? ` [${finding.sourceIds.join(", ")}]` : "";
        const evDetails = (finding.evidence ?? [])
          .filter((ev) => ev.version || ev.location || ev.excerpt)
          .map((ev) => {
            const parts = [ev.sourceId, ev.version, ev.location].filter(Boolean).join(" ");
            return ev.excerpt ? `${parts}: "${ev.excerpt}"` : parts;
          });
        const evSuffix = evDetails.length ? ` (${evDetails.join("; ")})` : "";
        const prefix = tags.length ? `${tags.join(" ")} ` : "";
        return `- ${prefix}${finding.text}${cite}${evSuffix}`;
      })
      : ["No findings yet."]),
    "",
    "## Sources",
    "",
    ...(campaign.sources.length
      ? campaign.sources.map((source) => {
        const ver = source.version ? ` (${source.version})` : "";
        const statusTag = source.status === "withdrawn"
          ? ` [withdrawn${source.withdrawnReason ? `: ${source.withdrawnReason}` : ""}]`
          : "";
        return `[${source.id}] ${source.title}${ver} — ${source.url}${statusTag}`;
      })
      : ["No sources yet."]),
  ];

  const unmatched = campaign.sources.filter((source) => readingListIds.has(source.id));
  if (unmatched.length > 0) {
    lines.push(
      "",
      "## Reading list (unmatched sources)",
      "",
      ...unmatched.map((source) => `- [${source.id}] ${source.title} — ${source.url}`),
    );
  }
  return `${lines.join("\n")}\n`;
}
