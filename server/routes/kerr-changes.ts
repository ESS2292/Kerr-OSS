// Kerr change review over HTTP. Admin scope only, and change-review.ts only reaches folders that were already
// checkpointed, so these routes cannot open a folder no bot has worked in.
import { isAbsolute } from "node:path";
import { DATA_DIR } from "../config.ts";
import { changesSince, listCheckpoints, rejectHunk, restoreCheckpoint } from "../kerr/change-review.ts";
import { hashWorkspacePaths } from "../kerr/content-hash.ts";
import { runDiffCouncilReview } from "../kerr/diff-review.ts";
import { kerrEngines, textCall, usableMembers } from "../kerr/engines.ts";
import { readSettings } from "../kerr/settings.ts";
import { PASS, type RouteHandler } from "./pass.ts";

const ID = /^[A-Za-z0-9_-]{1,128}$/;

export const kerrChangeRoutes: RouteHandler = async ({ req, res, url, path, method, auth, json, readBody }) => {
  if (!path.startsWith("/api/kerr/changes")) return PASS;
  if (!auth.scopes.includes("admin")) return json(res, 403, { error: "Change review requires the admin scope" });

  if (path === "/api/kerr/changes" && method === "GET") {
    const bot = url.searchParams.get("bot") ?? "";
    const thread = url.searchParams.get("thread") ?? "";
    const cwd = url.searchParams.get("cwd") ?? "";
    if (!ID.test(bot) || !ID.test(thread) || !isAbsolute(cwd)) return json(res, 400, { error: "bot, thread and an absolute cwd are required" });
    const checkpoints = await listCheckpoints(bot, cwd, thread);
    if (checkpoints === null) return json(res, 404, { error: "no checkpoints for that folder" });
    const whole = url.searchParams.get("whole") === "1";
    const from = url.searchParams.get("from") ?? (whole ? checkpoints.at(-1) : checkpoints[0])?.hash;
    const files = from ? await changesSince(bot, cwd, from) : [];
    const contentDigest = hashWorkspacePaths(cwd).digest;
    return json(res, 200, { checkpoints, from: from ?? null, contentDigest, files: (files ?? []).map(({ head: _head, ...file }) => file) });
  }

  if (method !== "POST") return PASS;
  const body = await readBody(req);
  if (!body || typeof body !== "object" || Array.isArray(body)) return json(res, 400, { error: "body must be a JSON object" });
  const { bot, cwd } = body as { bot?: unknown; cwd?: unknown };
  if (typeof bot !== "string" || !ID.test(bot) || typeof cwd !== "string" || !isAbsolute(cwd)) return json(res, 400, { error: "bot and an absolute cwd are required" });

  if (path === "/api/kerr/changes/reject") {
    const { from, hunk } = body as { from?: unknown; hunk?: unknown };
    if (typeof from !== "string" || typeof hunk !== "string") return json(res, 400, { error: "from and hunk are required" });
    const result = await rejectHunk(bot, cwd, from, hunk);
    return json(res, result.ok ? 200 : result.reason === "conflict" ? 409 : 404, result);
  }

  if (path === "/api/kerr/changes/restore") {
    const { hash } = body as { hash?: unknown };
    if (typeof hash !== "string") return json(res, 400, { error: "hash is required" });
    const result = await restoreCheckpoint(bot, cwd, hash);
    return json(res, result.ok ? 200 : 404, result);
  }

  if (path === "/api/kerr/changes/review") {
    const { thread, from: requestedFrom } = body as { thread?: unknown; from?: unknown };
    if (typeof thread !== "string" || !ID.test(thread)) {
      return json(res, 400, { error: "thread is required" });
    }
    const checkpoints = await listCheckpoints(bot, cwd, thread);
    if (!checkpoints || checkpoints.length === 0) {
      return json(res, 404, { error: "No checkpoint diff exists yet for this session." });
    }
    const from = typeof requestedFrom === "string" && requestedFrom ? requestedFrom : checkpoints.at(-1)?.hash;
    const files = from ? await changesSince(bot, cwd, from) : [];
    if (!files || files.length === 0) {
      return json(res, 200, { models: [], findings: [], elapsedMs: 0, truncated: false });
    }
    const engines = kerrEngines();
    const billing = readSettings(DATA_DIR).billing;
    const usable = engines ? usableMembers(engines, billing).filter((m) => m.usable) : [];
    if (!engines || usable.length === 0) {
      return json(res, 503, { error: "No connected AI models are ready to review this diff." });
    }
    const result = await runDiffCouncilReview({
      files,
      members: usable,
      call: (member, prompt, signal) => {
        const fn = textCall(engines, member);
        if (!fn) return Promise.reject(new Error("Engine not connected"));
        return fn(prompt, { signal, timeoutMs: 28_000, onUsage: () => {} });
      },
    });
    return json(res, 200, result);
  }
  return PASS;
};
