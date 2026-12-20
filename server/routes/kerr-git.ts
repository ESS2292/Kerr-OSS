// Built-in git for the Code tab over HTTP. Admin scope only. Pull request status is cached a minute per folder so the
// sidebar can show it for every session without spending the GitHub rate limit.
import { isAbsolute } from "node:path";
import { githubToken } from "../github/token.ts";
import { commitAll, diffStat, gitStatus, mergeIntoMain, openPr, prFor, pushBranch, type GithubDeps, type GitStatus, type PrSummary } from "../kerr/git-actions.ts";
import { createCheckpoint, listCheckpoints, restoreCheckpoint } from "../kerr/git-checkpoints.ts";
import { PASS, type RouteHandler } from "./pass.ts";

const PR_TTL_MS = 60_000;
const MAX_PR_CACHE = 128;

export function createKerrGitRoutes(deps: GithubDeps, now: () => number = Date.now): RouteHandler {
  const prCache = new Map<string, { at: number; pr: PrSummary | null }>();
  const prInflight = new Map<string, Promise<PrSummary | null>>();
  const rememberPr = (cwd: string, pr: PrSummary | null) => {
    prCache.delete(cwd);
    prCache.set(cwd, { at: now(), pr });
    while (prCache.size > MAX_PR_CACHE) {
      const oldest = prCache.keys().next().value;
      if (oldest === undefined) break;
      prCache.delete(oldest);
    }
  };
  const cachedPr = async (cwd: string, fresh = false, knownStatus?: GitStatus | null) => {
    if (!fresh) {
      const hit = prCache.get(cwd);
      if (hit && now() - hit.at < PR_TTL_MS) return hit.pr;
      const inflight = prInflight.get(cwd);
      if (inflight) return inflight;
    }
    const req = prFor(cwd, deps, knownStatus).catch(() => null).then((pr) => {
      rememberPr(cwd, pr);
      return pr;
    }).finally(() => {
      if (prInflight.get(cwd) === req) prInflight.delete(cwd);
    });
    prInflight.set(cwd, req);
    return req;
  };

  return async ({ req, res, url, path, method, auth, json, readBody }) => {
    if (!path.startsWith("/api/kerr/git")) return PASS;
    if (!auth.scopes.includes("admin")) return json(res, 403, { error: "Git actions require the admin scope" });

    if (method === "GET" && path === "/api/kerr/git") {
      const cwd = url.searchParams.get("cwd") ?? "";
      if (!isAbsolute(cwd)) return json(res, 400, { error: "cwd must be a full folder path" });
      const fresh = url.searchParams.get("fresh") === "1";
      const status = await gitStatus(cwd, fresh);
      return json(res, 200, { status, pr: status ? await cachedPr(cwd, fresh, status) : null });
    }
    if (method === "GET" && path === "/api/kerr/git/prs") {
      const cwds = [...new Set(url.searchParams.getAll("cwd").filter((c) => isAbsolute(c)))].slice(0, 40);
      const entries = await Promise.all(cwds.map(async (c) => [c, await cachedPr(c)] as const));
      return json(res, 200, { prs: Object.fromEntries(entries.filter(([, pr]) => pr)) });
    }
    if (method === "GET" && path === "/api/kerr/git/stats") {
      const cwds = [...new Set(url.searchParams.getAll("cwd").filter((c) => isAbsolute(c)))].slice(0, 40);
      const entries = await Promise.all(cwds.map(async (c) => [c, await diffStat(c)] as const));
      return json(res, 200, { stats: Object.fromEntries(entries.filter(([, s]) => s)) });
    }
    if (method === "GET" && path === "/api/kerr/git/checkpoints") {
      const cwd = url.searchParams.get("cwd") ?? "";
      if (!isAbsolute(cwd)) return json(res, 400, { error: "cwd must be a full folder path" });
      const sessionId = url.searchParams.get("sessionId") ?? undefined;
      return json(res, 200, { checkpoints: await listCheckpoints(cwd, sessionId || undefined) });
    }
    if (method !== "POST") return PASS;
    const body = (await readBody(req)) as {
      cwd?: unknown;
      message?: unknown;
      allowDefault?: unknown;
      title?: unknown;
      body?: unknown;
      sessionId?: unknown;
      turnId?: unknown;
      ref?: unknown;
      saveSafetySnapshot?: unknown;
    } | null;
    const cwd = typeof body?.cwd === "string" ? body.cwd : "";
    if (!isAbsolute(cwd)) return json(res, 400, { error: "cwd must be a full folder path" });
    const answer = (out: { ok: boolean }) => json(res, out.ok ? 200 : 409, out);

    if (path === "/api/kerr/git/checkpoints") {
      const sessionId = typeof body?.sessionId === "string" && body.sessionId.trim() ? body.sessionId : "manual";
      const turnId = typeof body?.turnId === "string" && body.turnId.trim() ? body.turnId : `t-${Date.now()}`;
      const message = typeof body?.message === "string" && body.message.trim() ? body.message : "Kerr checkpoint";
      return answer(await createCheckpoint(cwd, sessionId, turnId, message));
    }
    if (path === "/api/kerr/git/checkpoints/restore") {
      const ref = typeof body?.ref === "string" ? body.ref : "";
      if (!ref) return json(res, 400, { error: "ref is required" });
      return answer(await restoreCheckpoint(cwd, ref, { saveSafetySnapshot: body?.saveSafetySnapshot !== false }));
    }
    if (path === "/api/kerr/git/commit") return answer(await commitAll(cwd, typeof body?.message === "string" ? body.message : ""));
    if (path === "/api/kerr/git/merge") return answer(await mergeIntoMain(cwd));
    if (path === "/api/kerr/git/push") return answer(await pushBranch(cwd, { allowDefault: body?.allowDefault === true }));
    if (path === "/api/kerr/git/pr") {
      const out = await openPr(cwd, { title: typeof body?.title === "string" ? body.title : "", body: typeof body?.body === "string" ? body.body : "" }, deps);
      if (out.ok) prCache.set(cwd, { at: now(), pr: out.pr });
      return answer(out);
    }
    return PASS;
  };
}

export const kerrGitRoutes: RouteHandler = createKerrGitRoutes({ token: () => githubToken(), fetch: (input, init) => fetch(input, init) });
