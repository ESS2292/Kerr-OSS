import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { RequestAuth } from "../request-auth.ts";
import { installLibrarySkill, readSkillLibraryIndex, skillsLibraryRoot } from "../skill-library.ts";
import { PASS, type RouteContext } from "./table.ts";
import { createKerrCuratorRoutes, KERR_CURATOR_ACTION_PATH, KERR_CURATOR_PATH } from "./kerr-curator.ts";

const auth = { kind: "loopback", scopes: ["admin", "client"] } as RequestAuth;
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); });
const DAY = 86_400_000;

function skill(root: string, name: string) {
  const made = installLibrarySkill({
    name,
    instructions: `---\nname: ${name}\ndescription: Test skill\n---\n\n# ${name}\n`,
    source: "test",
    root,
  });
  if ("error" in made) throw new Error(made.error);
}

function request(path: string, method: string, body?: unknown) {
  const sent: { status?: number; body?: any } = {};
  const res = Object.assign(new EventEmitter(), { writableFinished: false, writableEnded: false, destroyed: false });
  const context = {
    req: {} as RouteContext["req"], res: res as unknown as RouteContext["res"],
    url: new URL(`http://x${path}`), path, method, auth,
    json: ((_res: unknown, status: number, value: unknown) => { sent.status = status; sent.body = value; res.writableEnded = true; res.writableFinished = true; }) as unknown as RouteContext["json"],
    readBody: (async () => body) as unknown as RouteContext["readBody"],
  } as RouteContext;
  return { context, sent };
}

describe("curator policy", () => {
  it("previews stale and archive suggestions without changing anything", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "kerr-curator-route-"));
    dirs.push(dataDir);
    const root = skillsLibraryRoot(dataDir);
    skill(root, "old-skill");
    skill(root, "routine-skill");
    const now = Date.now();
    const route = createKerrCuratorRoutes({
      dataDir,
      routineSkills: () => new Set(["routine-skill"]),
      telemetry: () => ({
        "old-skill": { useCount: 1, viewCount: 2, patchCount: 0, lastUsedAt: now - 40 * DAY },
        "routine-skill": { useCount: 1, viewCount: 0, patchCount: 0, lastUsedAt: now - 40 * DAY },
      }),
      noteTelemetry: () => undefined,
    });
    const { context, sent } = request(KERR_CURATOR_PATH, "GET");
    await route(context);
    expect(sent.status).toBe(200);
    expect(sent.body.dryRun).toBe(true);
    expect(sent.body.suggestions).toEqual([{ name: "old-skill", action: "archive", reason: "unused for 40 days" }]);
    expect(readSkillLibraryIndex(root)["old-skill"]).toBeTruthy();
  });

  it("applies the suggested policy and records a ledger entry", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "kerr-curator-route-"));
    dirs.push(dataDir);
    const root = skillsLibraryRoot(dataDir);
    skill(root, "old-skill");
    const now = Date.now();
    const route = createKerrCuratorRoutes({
      dataDir,
      routineSkills: () => new Set(),
      telemetry: () => ({ "old-skill": { useCount: 0, viewCount: 0, patchCount: 0, lastUsedAt: now - 40 * DAY } }),
      noteTelemetry: () => undefined,
    });
    const { context, sent } = request(KERR_CURATOR_ACTION_PATH, "POST", { action: "apply-policy" });
    await route(context);
    expect(sent.status).toBe(200);
    expect(sent.body.applied).toEqual([{ name: "old-skill", action: "archive", reason: "unused for 40 days" }]);
    expect(readSkillLibraryIndex(root)["old-skill"]).toBeUndefined();
    const ledger = readFileSync(join(root, ".curator-ledger.json"), "utf8");
    expect(ledger).toContain('"action": "archive"');
  });

  it("passes other paths", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "kerr-curator-route-"));
    dirs.push(dataDir);
    const route = createKerrCuratorRoutes({ dataDir, routineSkills: () => new Set(), telemetry: () => ({}), noteTelemetry: () => undefined });
    const { context } = request("/api/other", "GET");
    expect(await route(context)).toBe(PASS);
  });
});
