// One Code session's usage for the Usage pane and turn footers, plus Brain's 4-company plan rates (Claude, Gemini, ChatGPT, Grok). Admin scope.
import { DATA_DIR, instanceConfigs, loadConfig } from "../config.ts";
import { loadBrainPlanRates } from "../kerr/plan-rates.ts";
import { flushUsageLedger, readUsage } from "../usage-ledger.ts";
import { summarizeThread, threadEvidence } from "../kerr/thread-usage.ts";
import { PASS, type RouteHandler } from "./pass.ts";

const DAY = 86_400_000;

export function createKerrUsageRoutes(dataDir: string): RouteHandler {
  return async ({ res, url, path, method, auth, json }) => {
    if (method !== "GET" || (path !== "/api/kerr/usage/thread" && path !== "/api/kerr/usage/plans")) return PASS;
    if (!auth.scopes.includes("admin")) return json(res, 403, { error: "Usage requires the admin scope" });

    if (path === "/api/kerr/usage/plans") {
      res.setHeader("cache-control", "no-store");
      const report = await loadBrainPlanRates({
        dataDir,
        instances: instanceConfigs(loadConfig()),
        refresh: url.searchParams.get("refresh") === "1",
      });
      return json(res, 200, report);
    }

    const threadId = url.searchParams.get("threadId") ?? "";
    if (!/^[\w-]{1,80}$/.test(threadId)) return json(res, 400, { error: "threadId is required" });
    await flushUsageLedger(dataDir);
    const now = new Date();
    const rows = readUsage(dataDir, { from: new Date(now.getTime() - 90 * DAY), to: now });
    if (url.searchParams.get("evidence") === "1") return json(res, 200, { evidence: threadEvidence(rows, threadId) });
    return json(res, 200, { usage: summarizeThread(rows, threadId) });
  };
}

export const kerrUsageRoutes: RouteHandler = createKerrUsageRoutes(DATA_DIR);
