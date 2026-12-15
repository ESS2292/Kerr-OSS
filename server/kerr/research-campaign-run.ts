import { settledText, type Question, type WebSource } from "./council.ts";
import { runResearch } from "./council-extra.ts";
import type { RunInput } from "./council-run.ts";
import { roomCandidates, textCall, usableMembers, type ChatMember, type KerrEngines } from "./engines.ts";
import { defaultRoom } from "./seats.ts";
import {
  matchesSourceScope,
  type CampaignClaimInput,
  type CampaignObservation,
  type OutboundResearchRequest,
  type SourceBoundary,
} from "./research-campaign.ts";

/** Pulls a bounded set of explicit questions from a research answer without another model call. */
export function boundedSubquestions(answer: string, exclude: readonly string[] = [], limit = 3): string[] {
  const seen = new Set(exclude.map((item) => item.trim().toLowerCase()).filter(Boolean));
  const found: string[] = [];
  for (const raw of answer.split(/\r?\n/)) {
    const line = raw.trim().replace(/^[-*+]\s+/, "").replace(/^\d+[.)]\s+/, "").replace(/^#+\s+/, "").trim();
    for (const match of line.match(/[^?]+\?/g) ?? []) {
      const question = match.trim();
      const key = question.toLowerCase();
      if (question.length < 8 || question.length > 300 || seen.has(key) || !/[\p{L}\p{N}]/u.test(question)) continue;
      seen.add(key);
      found.push(question);
      if (found.length >= Math.max(0, Math.min(10, Math.floor(limit)))) return found;
    }
  }
  return found;
}

function extractInlineRefs(text: string): string[] {
  const refs: string[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(/[[(]([^\]()]+)[\])]/g)) {
    const inside = match[1] ?? "";
    for (const token of inside.matchAll(/\bW(\d+)\b/gi)) {
      const id = `W${token[1]}`.toUpperCase();
      if (!seen.has(id)) {
        seen.add(id);
        refs.push(id);
      }
    }
  }
  return refs;
}

/**
 * Splits a multi-claim research answer into per-claim entries so each claim carries
 * only the sources it actually cites (Proposal 06).
 */
export function extractResearchClaims(
  answer: string,
  webSources: readonly WebSource[],
): { findings: string[]; claims?: CampaignClaimInput[] } {
  const trimmed = answer.trim();
  if (!trimmed) return { findings: [] };

  const byLocalId = new Map<string, WebSource>();
  for (let i = 0; i < webSources.length; i += 1) {
    const src = webSources[i]!;
    if (src.id) byLocalId.set(src.id.trim().toUpperCase(), src);
    byLocalId.set(`W${i + 1}`, src);
  }

  const rawLines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  // Check if the answer contains multiple distinct factual lines with separate source citations.
  const factualLines = rawLines
    .map((line) => line.replace(/^[-*+]\s+/, "").replace(/^\d+[.)]\s+/, "").trim())
    .filter((line) => {
      if (!line) return false;
      if (/^#+\s+/.test(line)) return false;
      if (/^(?:open questions|follow-up questions|sources|references)\s*:?$/i.test(line)) return false;
      if (line.endsWith("?")) return false;
      return true;
    });

  const lineRefSets = factualLines.map((line) => extractInlineRefs(line));
  const citedLineCount = lineRefSets.filter((refs) => refs.length > 0).length;
  const bulletCount = rawLines.filter((line) => /^[-*+]\s+|^\d+[.)]\s+/.test(line) && !line.endsWith("?")).length;
  const splitPerLine = factualLines.length > 1 && (citedLineCount >= 2 || (bulletCount >= 2 && citedLineCount >= 1));
  const candidateTexts = splitPerLine
    ? factualLines.map((line) => line.slice(0, 2_000))
    : [trimmed.slice(0, 8_000)];

  if (webSources.length === 0) {
    return { findings: candidateTexts };
  }

  const claims: CampaignClaimInput[] = candidateTexts.map((text) => {
    const refs = extractInlineRefs(text);
    const matchedSources: WebSource[] = [];
    const seenUrls = new Set<string>();
    for (const ref of refs) {
      const src = byLocalId.get(ref);
      if (src && !seenUrls.has(src.url)) {
        seenUrls.add(src.url);
        matchedSources.push(src);
      }
    }
    const sourceUrls = matchedSources.map((src) => src.url);
    const evidence = matchedSources
      .filter((src) => Boolean(src.snippet?.trim()))
      .map((src) => ({
        sourceUrl: src.url,
        excerpt: src.snippet.trim().slice(0, 300),
      }));
    return {
      text,
      ...(sourceUrls.length > 0 ? { sourceUrls } : {}),
      ...(evidence.length > 0 ? { evidence } : {}),
      kind: sourceUrls.length > 0 ? "direct" : "inference",
    };
  });

  return {
    findings: candidateTexts,
    ...(splitPerLine || claims.some((claim) => (claim.sourceUrls?.length ?? 0) > 0) ? { claims } : {}),
  };
}

export interface CampaignResearchDeps {
  engines: KerrEngines;
  billing: "subscriptions-only" | "allow-metered";
  /** Proposal 05: Versioned research source scope enforced BEFORE any retrieval or redirect. */
  boundary?: SourceBoundary;
  /** Test seam: defaults to the real research runner. */
  research?: (input: RunInput) => Promise<Question>;
  searchWeb?: RunInput["searchWeb"];
  /** Optional direct URL retriever checked against boundary (including redirects) before fetching. */
  retrieveUrl?: (url: string) => Promise<{ url: string; redirectUrl?: string; title?: string; snippet?: string; version?: string } | null>;
  signal?: AbortSignal;
  now?: () => number;
  chatId?: string;
}

function strip(member: ChatMember): ChatMember {
  return {
    instanceId: member.instanceId,
    model: member.model,
    label: member.label,
    engine: member.engine,
    direct: member.direct,
    ...(member.seatId ? { seatId: member.seatId } : {}),
    ...(member.seatName ? { seatName: member.seatName } : {}),
  };
}

/** Runs one bounded Web Research council and turns its answer into campaign state, enforcing source scope BEFORE retrieval. */
export async function runCampaignResearchCycle(question: string, deps: CampaignResearchDeps): Promise<CampaignObservation> {
  const seated = defaultRoom(roomCandidates(deps.engines, deps.billing)).map(strip);
  const fallback = usableMembers(deps.engines, deps.billing).filter((member) => member.usable).map((member) => strip(member));
  const members = (seated.length ? seated : fallback).slice(0, 3);
  if (!members.length) throw new Error("No signed-in research model is available");
  const now = deps.now ?? Date.now;
  const chatId = deps.chatId ?? "research-campaign";
  const boundary = deps.boundary;
  const outboundRequests: OutboundResearchRequest[] = [];

  // Proposal 05: Pre-retrieval scope enforcement for "only" and "prefer" modes (including redirects).
  const isUrlAllowed = (url: string, redirectUrl?: string): boolean => {
    if (!boundary || boundary.mode === "open") return true;
    return matchesSourceScope(url, boundary.allowedSources, redirectUrl);
  };

  const scopedSearchWeb: RunInput["searchWeb"] | undefined = deps.searchWeb
    ? async (query: string) => {
        if (boundary?.mode === "only") {
          if (boundary.allowedSources.length === 0) {
            return [];
          }
          // When query explicitly names a URL outside "only" scope, refuse BEFORE calling retriever!
          const urlTokens = query.match(/https?:\/\/[^\s)]+/gi) ?? [];
          for (const candidateUrl of urlTokens) {
            if (!isUrlAllowed(candidateUrl)) {
              outboundRequests.push({ url: candidateUrl, allowed: false, reason: "Blocked before retrieval by only-these-sources policy" });
              return [];
            }
          }
        }
        const results = await deps.searchWeb!(query);
        const kept: WebSource[] = [];
        for (const item of results) {
          const redirectUrl = (item as WebSource & { redirectUrl?: string }).redirectUrl;
          const allowed = isUrlAllowed(item.url, redirectUrl);
          outboundRequests.push({
            url: item.url,
            ...(redirectUrl ? { redirectUrl } : {}),
            allowed: boundary?.mode === "only" ? allowed : true,
            ...(boundary?.mode === "only" && !allowed ? { reason: "Blocked by only-these-sources policy" } : {}),
          });
          if (boundary?.mode === "only" && !allowed) continue;
          kept.push(item);
        }
        if (boundary?.mode === "prefer") {
          kept.sort((a, b) => Number(isUrlAllowed(b.url)) - Number(isUrlAllowed(a.url)));
        }
        return kept;
      }
    : undefined;

  // If a direct URL retriever is configured under an "only" boundary, fetch ONLY authorized URLs before running research.
  const preRetrievedSources: WebSource[] = [];
  if (deps.retrieveUrl && boundary?.allowedSources.length) {
    for (const targetUrl of boundary.allowedSources) {
      if (!/^https?:\/\//i.test(targetUrl)) continue;
      if (boundary.mode === "only" && !isUrlAllowed(targetUrl)) {
        outboundRequests.push({ url: targetUrl, allowed: false, reason: "Outside authorized scope" });
        continue;
      }
      const fetched = await deps.retrieveUrl(targetUrl);
      if (!fetched) continue;
      const redirectAllowed = isUrlAllowed(fetched.url, fetched.redirectUrl);
      outboundRequests.push({
        url: fetched.url,
        ...(fetched.redirectUrl ? { redirectUrl: fetched.redirectUrl } : {}),
        allowed: boundary.mode === "only" ? redirectAllowed : true,
        ...(boundary.mode === "only" && !redirectAllowed ? { reason: "Redirect target outside only-these-sources scope" } : {}),
      });
      if (boundary.mode === "only" && !redirectAllowed) continue;
      preRetrievedSources.push({
        id: `W${preRetrievedSources.length + 1}`,
        url: fetched.redirectUrl ?? fetched.url,
        title: fetched.title ?? fetched.url,
        domain: (() => { try { return new URL(fetched.redirectUrl ?? fetched.url).hostname; } catch { return ""; } })(),
        snippet: fetched.snippet ?? "",
      });
    }
  }

  const draft: Question = {
    id: `research-${now().toString(36)}`,
    text: question,
    at: now(),
    state: "running",
    step: "answer",
    posts: [],
    votes: [],
    out: [],
    ...(preRetrievedSources.length > 0 ? { sources: preRetrievedSources } : {}),
    mode: "research",
  };
  const research = deps.research ?? runResearch;
  const done = await research({
    members,
    history: [],
    question: draft,
    save: () => undefined,
    signal: deps.signal ?? new AbortController().signal,
    ...(scopedSearchWeb ? { searchWeb: scopedSearchWeb } : {}),
    call: (member, prompt, options) => {
      const call = textCall(deps.engines, member);
      if (!call) return Promise.reject(new Error("This engine is not connected"));
      const driverKind = deps.engines.instances().find((instance) => instance.instanceId === member.instanceId)?.driverKind ?? member.instanceId;
      return call(prompt, {
        ...options,
        onUsage: (usage) => deps.engines.book(chatId, member.instanceId, driverKind, usage),
      });
    },
  });
  const answer = settledText(done)
    ?? done.posts.filter((post) => post.step === "answer" && !post.failed).map((post) => post.text).join("\n\n");
  const rawWebSources = done.sources ?? [];
  const webSources: WebSource[] = [];
  for (const src of rawWebSources) {
    const redirectUrl = (src as WebSource & { redirectUrl?: string }).redirectUrl;
    const inScope = isUrlAllowed(src.url, redirectUrl);
    if (!outboundRequests.some((r) => r.url === src.url && r.redirectUrl === redirectUrl)) {
      outboundRequests.push({
        url: src.url,
        ...(redirectUrl ? { redirectUrl } : {}),
        allowed: boundary?.mode === "only" ? inScope : true,
        ...(boundary?.mode === "only" && !inScope ? { reason: "Filtered by only-these-sources scope" } : {}),
      });
    }
    if (boundary?.mode === "only" && !inScope) continue;
    webSources.push(src);
  }
  if (boundary?.mode === "prefer") {
    webSources.sort((a, b) => Number(isUrlAllowed(b.url)) - Number(isUrlAllowed(a.url)));
  }
  const sources = webSources.map((source) => {
    const redirectUrl = (source as WebSource & { redirectUrl?: string }).redirectUrl;
    const outsidePreferred = boundary?.mode === "prefer" && !isUrlAllowed(source.url, redirectUrl);
    return {
      url: source.url,
      title: source.title,
      ...(source.snippet?.trim() ? { excerpt: source.snippet.trim().slice(0, 300) } : {}),
      ...(redirectUrl ? { redirectUrl } : {}),
      ...(outsidePreferred ? { outsidePreferredScope: true } : {}),
    };
  });
  const extracted = extractResearchClaims(answer, webSources);
  return {
    addQuestions: boundedSubquestions(answer, [question]),
    sources,
    findings: extracted.findings,
    ...(extracted.claims ? { claims: extracted.claims } : {}),
    ...(boundary ? { scopeVersion: boundary.scopeVersion } : {}),
    ...(outboundRequests.length > 0 ? { outboundRequests } : {}),
  };
}
