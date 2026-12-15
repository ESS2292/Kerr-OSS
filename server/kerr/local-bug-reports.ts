// Kerr is its own app: a bug report written in a chat (@devs) is saved on this computer, in Kerr's data folder, and is not
// sent to OpenMausBot's team or anyone else. It goes to an address only when one is set on purpose (OMB_BUG_REPORT_URL).
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DevsReportPayload } from "../devs-report.ts";
import { devsReportSender, devsStatusAsker, type SendOutcome } from "../devs-report-send.ts";

// Kerr talks to no OpenMausBot server: no announcement cards or release notes from its repo either. Read when a page
// asks, so setting it as this module loads (with the server) is in time. OMB_DISABLE_ANNOUNCEMENTS=0 brings them back.
process.env.OMB_DISABLE_ANNOUNCEMENTS ??= "1";

export const LOCAL_REPORTS_DIR = join("kerr", "bug-reports");

export function kerrReportRoutes(dataDir: string, env: NodeJS.ProcessEnv = process.env, fetcher: typeof fetch = fetch) {
  const explicit = env.OMB_BUG_REPORT_URL?.trim();
  if (explicit) return { send: devsReportSender(explicit, fetcher), askStatus: devsStatusAsker(explicit, null, fetcher) };
  return {
    async send(payload: DevsReportPayload): Promise<SendOutcome> {
      const id = `${new Date().toISOString().slice(0, 10)}-${randomBytes(4).toString("hex")}`;
      const dir = join(dataDir, LOCAL_REPORTS_DIR);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${id}.json`), `${JSON.stringify(payload, null, 2)}\n`);
      return { ok: true, id };
    },
    async askStatus(): Promise<null> { return null; },
    receipt: (id: string) => `Saved on this computer as report ${id}, in Kerr's data folder (kerr/bug-reports). Nothing was sent anywhere.`,
  };
}
