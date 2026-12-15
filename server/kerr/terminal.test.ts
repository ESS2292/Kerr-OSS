import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createTerminals } from "./terminal.ts";

const roots: string[] = [];
const terms = createTerminals();
afterEach(() => { terms.closeAll(); for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });
const dir = () => { const d = mkdtempSync(join(tmpdir(), "kerr-term-")); roots.push(d); return d; };

async function until(id: string, pattern: RegExp, since = 0): Promise<string> {
  for (let i = 0; i < 100; i++) {
    const out = terms.read(id, since)!;
    if (pattern.test(out.output)) return out.output;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timed out waiting for ${pattern}: ${terms.read(id, since)?.output}`);
}

describe("terminal", () => {
  it("runs commands in the folder and keeps state between them", async () => {
    const d = dir();
    mkdirSync(join(d, "sub"));
    const opened = terms.open(d);
    if (!opened.ok) throw new Error(opened.error);
    terms.input(opened.id, "pwd");
    expect(await until(opened.id, /kerr-term-/)).toContain("> pwd");
    terms.input(opened.id, process.platform === "win32" ? "cd sub; pwd" : "cd sub && pwd");
    await until(opened.id, /[\\/]sub\r?\n/);
    terms.input(opened.id, "echo oops >&2");
    await until(opened.id, /oops/);
  });

  it("reads from an offset so the client gets only new output", async () => {
    const opened = terms.open(dir());
    if (!opened.ok) throw new Error(opened.error);
    terms.input(opened.id, "echo first");
    await until(opened.id, /first\n/);
    const { next } = terms.read(opened.id, 0)!;
    terms.input(opened.id, "echo second");
    const later = await until(opened.id, /second\n/, next);
    expect(later).not.toContain("first");
  });

  it("reports the shell exiting and refuses input after", async () => {
    const opened = terms.open(dir());
    if (!opened.ok) throw new Error(opened.error);
    terms.input(opened.id, "exit 3");
    for (let i = 0; i < 100 && terms.read(opened.id, 0)!.alive; i++) await new Promise((r) => setTimeout(r, 30));
    expect(terms.read(opened.id, 0)).toMatchObject({ alive: false, exitCode: 3 });
    expect(terms.input(opened.id, "echo hi")).toBe(false);
  });

  it("refuses a missing folder and closes cleanly", () => {
    expect(terms.open(join(tmpdir(), "no-such-kerr-folder"))).toEqual({ ok: false, error: "That folder does not exist" });
    const opened = terms.open(dir());
    if (!opened.ok) throw new Error(opened.error);
    expect(terms.close(opened.id)).toBe(true);
    expect(terms.read(opened.id, 0)).toBeNull();
  });
});

describe("terminal long poll", () => {
  const open = () => { const opened = terms.open(dir()); if (!opened.ok) throw new Error(opened.error); return opened.id; };

  it("answers at once when there is output to read", async () => {
    const id = open();
    terms.input(id, "true");
    const started = Date.now();
    const out = await terms.wait(id, 0, 5000);
    expect(out?.output).toContain("> true");
    expect(Date.now() - started).toBeLessThan(500);
  });

  it("holds until new output arrives, then returns only the new part", async () => {
    const id = open();
    terms.input(id, "echo first");
    await until(id, /^first$/m);
    const { next } = terms.read(id, 0)!;
    const held = terms.wait(id, next, 10_000);
    setTimeout(() => terms.input(id, "sleep 0.2; echo second"), 50);
    const out = await held;
    expect(out?.output).toContain("second");
    expect(out?.output).not.toContain("first");
  });

  it("gives up after the wait with nothing new", async () => {
    const id = open();
    terms.input(id, "true");
    await until(id, /> true/);
    const { next } = terms.read(id, 0)!;
    const started = Date.now();
    const out = await terms.wait(id, next, 150);
    expect(out).toMatchObject({ output: "", alive: true });
    expect(Date.now() - started).toBeGreaterThanOrEqual(140);
  });

  it("ends the wait when the caller goes away, when the shell exits, and when the panel closes", async () => {
    const id = open();
    const { next } = terms.read(id, 0)!;
    const gone = new AbortController();
    const aborted = terms.wait(id, next, 10_000, gone.signal);
    gone.abort();
    expect((await aborted)?.output).toBe("");

    const exiting = terms.wait(id, terms.read(id, 0)!.next, 10_000);
    terms.input(id, "exit 3");
    const exited = await exiting;
    if (exited?.alive) expect((await terms.wait(id, exited.next, 5000))?.alive).toBe(false);

    const other = open();
    const closing = terms.wait(other, terms.read(other, 0)!.next, 10_000);
    terms.close(other);
    expect(await closing).toBeNull();
  });
});
