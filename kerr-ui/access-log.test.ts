import { describe, expect, it } from "vitest";
import { accessLine, hasAccess, outcomeLine, sessionAccess, toolRowsFromEvents } from "./access-log";
import type { Row } from "./client";

const tool = (title: string, summary: string, ok = true, id = `call_${title}${summary}`): Row => ({ kind: "tool", id, at: 0, tool: { id, title, summary, input: "", done: true, ok } });

describe("the plain-language access log", () => {
  it("counts files edited once each, commands and web pages, from the session's own tool calls", () => {
    const a = sessionAccess([tool("Edit", "src/App.tsx"), tool("Edit", "src/App.tsx"), tool("Write", "README.md"), tool("Bash", "pnpm test", false), tool("Bash", "git status"), tool("Read", "x.ts"), tool("WebFetch", "https://example.com")]);
    expect(a.edited).toEqual(["src/App.tsx", "README.md"]);
    expect(a.commands).toEqual(["pnpm test", "git status"]);
    expect(a.web).toHaveLength(1);
    expect(a.failed).toBe(1);
    expect(accessLine("Agent", "Project", a, "command")).toBe("Agent tried 2 commands in Project");
    expect(accessLine("Claude", "m785", a)).toBe("Claude edited 2 files, tried 2 commands and read 1 web page in m785");
    expect(hasAccess(a, "command")).toBe(true);
  });

  it("reads engines that put the command in the title, name web fetches plainly, and count computer use", () => {
    const a = sessionAccess([
      tool("pnpm lint", "", true, "run_command_call_c4e3d5ad"),
      tool("Get-ChildItem -Force", "", true, "run_command_call_315205be"),
      tool("Fetch URL", "https://accounts.example.com/healthz"),
      tool("@computer/click", ""),
      tool("@computer/launch_app", ""),
      tool("Read File", "kerr.md"),
      tool("Tool Load", ""),
    ]);
    expect(a.commands).toEqual(["pnpm lint", "Get-ChildItem -Force"]);
    expect(a.web).toEqual(["https://accounts.example.com/healthz"]);
    expect(a.computer).toBe(2);
    expect(a.edited).toEqual([]);
    expect(accessLine("Amazon", null, a)).toBe("Amazon ran 2 commands, read 1 web page and worked your computer's apps 2 times");
  });

  it("reads tool calls from a thread's event log, with failures from their completion", () => {
    const rows = toolRowsFromEvents([
      { kind: "runtime", data: { type: "item.started", itemType: "tool", itemId: "run_command_call_1", title: "pnpm lint" } },
      { kind: "runtime", data: { type: "item.completed", itemType: "tool", itemId: "run_command_call_1", ok: false } },
      { kind: "runtime", data: { type: "item.started", itemType: "reasoning", itemId: "r1" } },
      { kind: "native", data: { type: "item.started", itemType: "tool", itemId: "n1", title: "Bash" } },
      { kind: "runtime", data: { type: "item.started", itemType: "tool", itemId: "call_2", title: "Fetch URL", summary: "https://x.dev" } },
    ]);
    const a = sessionAccess(rows);
    expect(a.commands).toEqual(["pnpm lint"]);
    expect(a.web).toEqual(["https://x.dev"]);
    expect(a.failed).toBe(1);
  });

  it("says so when an agent only read", () => {
    const a = sessionAccess([tool("Read", "a.ts"), tool("Grep", "useKerr")]);
    expect(hasAccess(a)).toBe(false);
    expect(accessLine("Gemini", null, a)).toBe("Gemini didn't touch any files or run anything");
  });
});

describe("access outcomes", () => {
  it("reconciles tried with ran, denied, failed and unfinished per kind, from the event log", () => {
    const started = (id: string, title: string, summary = "") => ({ kind: "runtime", data: { type: "item.started", itemType: "tool", itemId: id, title, summary } });
    const completed = (id: string, extra: Record<string, unknown> = {}) => ({ kind: "runtime", data: { type: "item.completed", itemId: id, ...extra } });
    const rows = toolRowsFromEvents([
      started("1", "bash", "pnpm test"), completed("1"),
      started("2", "bash", "rm -rf build"), completed("2", { status: "denied" }),
      started("3", "bash", "git push"), completed("3", { ok: false }),
      started("4", "bash", "pnpm build"),
      started("5", "Edit", "src/a.ts"), completed("5"),
    ]);
    const a = sessionAccess(rows);
    expect(a.outcomes.command).toEqual({ attempted: 4, succeeded: 1, denied: 1, failed: 1, unfinished: 1 });
    expect(a.outcomes.edit).toEqual({ attempted: 1, succeeded: 1, denied: 0, failed: 0, unfinished: 0 });
    expect(a.failed).toBe(1);
    expect(outcomeLine(a, "command")).toBe("4 tried · 1 ran · 1 denied · 1 failed · 1 unfinished");
    expect(outcomeLine(a)).toBe("5 tried · 2 ran · 1 denied · 1 failed · 1 unfinished");
    expect(outcomeLine(a, "web")).toBeNull();
  });
});
