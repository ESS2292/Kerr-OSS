import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readChain, recordChain } from "./chain-log.ts";
import { writeOrg, emptyOrg, type OrgBot } from "./org.ts";

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const bots: OrgBot[] = [
  { id: "coder", section: "Engineering" }, { id: "eng", section: "Engineering" }, { id: "cos", chiefOfStaff: true },
  { id: "mkt", section: "Marketing" }, { id: "darna", section: "Marketing" },
];

describe("chain log", () => {
  it("records the path work travels, once per move and thread", () => {
    const dir = mkdtempSync(join(tmpdir(), "kerr-chain-"));
    roots.push(dir);
    writeOrg(dir, { ...emptyOrg(), heads: { Engineering: "eng", Marketing: "mkt" } });
    const first = recordChain(dir, { from: "coder", to: "darna", thread: "t1", kind: "ask", note: "launch copy" }, bots);
    expect(first).toMatchObject({ ok: true, duplicate: false, entry: { hops: ["coder", "eng", "cos", "mkt", "darna"], kind: "ask" } });
    expect(recordChain(dir, { from: "coder", to: "darna", thread: "t1", kind: "ask" }, bots)).toMatchObject({ ok: true, duplicate: true });
    recordChain(dir, { from: "darna", to: "coder", thread: "t1", kind: "answer" }, bots);
    expect(readChain(dir).map((e) => e.kind)).toEqual(["answer", "ask"]);
    expect(recordChain(dir, { from: "coder", to: "ghost" }, bots)).toEqual({ ok: false, error: "from and to must be two different agents" });
  });

  it("isolates cached chain entries from mutation and picks up external disk appends", () => {
    const dir = mkdtempSync(join(tmpdir(), "kerr-chain-"));
    roots.push(dir);
    writeOrg(dir, { ...emptyOrg(), heads: { Engineering: "eng", Marketing: "mkt" } });
    recordChain(dir, { from: "coder", to: "darna", thread: "t1", kind: "ask", note: "orig" }, bots);
    const first = readChain(dir);
    first[0]!.note = "mutated";
    expect(readChain(dir)[0]!.note).toBe("orig");
    const ext = { id: "ext1", at: Date.now() + 5000, from: "darna", to: "coder", hops: ["darna", "coder"], thread: "t2", kind: "handoff", note: "from-disk" };
    appendFileSync(join(dir, "kerr", "chain.jsonl"), `${JSON.stringify(ext)}\n`);
    expect(readChain(dir)[0]!.note).toBe("from-disk");
  });
});
