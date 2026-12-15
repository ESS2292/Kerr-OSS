import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { DevsReportPayload } from "../devs-report.ts";
import { kerrReportRoutes, LOCAL_REPORTS_DIR } from "./local-bug-reports.ts";

const payload = { installId: "i1", source: "bot", description: "The diff pane stays empty" } as unknown as DevsReportPayload;

describe("bug reports stay on this computer", () => {
  it("saves the report in Kerr's data folder and sends nothing anywhere", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kerr-reports-"));
    let fetched = 0;
    const routes = kerrReportRoutes(dir, {}, (async () => { fetched++; return new Response("{}"); }) as typeof fetch);
    const out = await routes.send(payload);
    expect(out.ok).toBe(true);
    const files = readdirSync(join(dir, LOCAL_REPORTS_DIR));
    expect(files).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(dir, LOCAL_REPORTS_DIR, files[0]!), "utf8"))).toMatchObject({ description: "The diff pane stays empty" });
    expect(out.ok && files[0]).toBe(`${out.ok ? out.id : ""}.json`);
    expect(await routes.askStatus({ installId: "i1", ids: ["x"] } as never)).toBeNull();
    expect(fetched).toBe(0);
    expect(routes.receipt?.("2026-11-30-ab")).toBe("Saved on this computer as report 2026-11-30-ab, in Kerr's data folder (kerr/bug-reports). Nothing was sent anywhere.");
  });

  it("turns off OpenMausBot's announcement downloads once loaded", () => {
    expect(process.env.OMB_DISABLE_ANNOUNCEMENTS).toBe("1");
  });
  it("sends only to an address set on purpose", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kerr-reports-"));
    const asked: string[] = [];
    const routes = kerrReportRoutes(dir, { OMB_BUG_REPORT_URL: "https://reports.example.test/api/bug-reports" }, (async (url: string) => { asked.push(url); return new Response(JSON.stringify({ id: "r9" }), { status: 201 }); }) as unknown as typeof fetch);
    expect(await routes.send(payload)).toEqual({ ok: true, id: "r9" });
    expect(asked).toEqual(["https://reports.example.test/api/bug-reports"]);
    expect("receipt" in routes).toBe(false);
  });
});
