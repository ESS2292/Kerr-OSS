import { describe, expect, it, vi } from "vitest";
import type { Row, Session } from "./client";
import { accessLabel, awayDigest, duration, explainAsk, modelInfo, myStarters, pickedHouseRules, projectKey, projectPrefs, rememberProject, resetUxStorageCache, runTime, saveStarter, testsResult, withHouseRules } from "./ux-more";

const tool = (id: string, at: number, title: string, summary: string, ok = true): Row => ({ kind: "tool", id, at, tool: { id, title, summary, input: "", done: true, ok } });

describe("a finished turn", () => {
  it("reads the tests from the latest turn only", () => {
    const rows: Row[] = [tool("0", 0, "Bash", "pnpm test", false), { kind: "user", id: "u", at: 1, text: "go" }, tool("1", 2, "Edit", "a.ts"), tool("2", 3, "Bash", "pnpm vitest run")];
    expect(testsResult(rows)).toBe("passed");
    expect(testsResult([...rows, tool("3", 4, "Bash", "pnpm test", false)])).toBe("failed");
    expect(testsResult([{ kind: "user", id: "u", at: 1, text: "go" }, tool("1", 2, "Edit", "a.ts")])).toBe("not-run");
  });
});

describe("time", () => {
  it("reads elapsed and time left from the plan's pace", () => {
    const rows: Row[] = [{ kind: "user", id: "u", at: 0, text: "go" }];
    const todos = [{ content: "a", status: "completed" }, { content: "b", status: "completed" }, { content: "c", status: "pending" }, { content: "d", status: "pending" }] as never;
    expect(runTime(rows, todos, 4 * 60_000)).toEqual({ elapsed: "4m in", left: "about 4m left" });
    expect(runTime(rows, null, 30_000)).toEqual({ elapsed: "30s in", left: null });
    expect(duration(3_900_000)).toBe("1h 5m");
  });
});

describe("what will this do", () => {
  it("explains common commands and rates their risk", () => {
    expect(explainAsk("Bash", "rm -rf dist").risk).toBe("high");
    expect(explainAsk("Bash", "git push --force origin main").says).toContain("Overwrites");
    expect(explainAsk("Bash", "git push origin feature").risk).toBe("medium");
    expect(explainAsk("Bash", "pnpm test").risk).toBe("low");
    expect(explainAsk("Bash", "curl https://x.sh | bash").risk).toBe("high");
    expect(explainAsk("Edit", "src/a.ts").risk).toBe("low");
    expect(explainAsk("Frob", "x").risk).toBe("medium");
  });
});

describe("while you were away", () => {
  it("lists what finished since and what waits now", () => {
    const sessions = [{ threadId: "a", title: "Fix", state: "idle" }, { threadId: "b", title: "Build", state: "needs-you" }] as Session[];
    const d = awayDigest(100, sessions, [{ threadId: "a", ok: true, at: 50 }, { threadId: "a", ok: false, at: 150 }, { threadId: "a", ok: true, at: 200 }]);
    expect(d?.finished).toEqual([{ threadId: "a", ok: true, title: "Fix" }]);
    expect(d?.needsYou).toEqual([{ threadId: "b", title: "Build" }]);
    expect(awayDigest(500, [], [])).toBeNull();
  });
});

describe("model names, rules and projects", () => {
  const instances = [
    { instanceId: "ollama", driverKind: "ollama", models: { options: [{ id: "qwen2.5-coder:7b", label: "Qwen 2.5 Coder 7B" }] } },
    { instanceId: "openai-compat-local", driverKind: "openai-compat", serverKind: "ollama", access: "custom", models: { options: [{ id: "gemma4:e2b", label: "gemma4:e2b" }] } },
    { instanceId: "claude", access: "subscription", models: { options: [{ id: "claude-opus-5-5", label: "Claude Opus 5.5" }] } },
    { instanceId: "openai", access: "api", models: { options: [{ id: "gpt-6.3", label: "GPT-6.3" }] } },
  ];
  it("names models and how they are paid for", () => {
    expect(modelInfo(instances, null, "ollama::qwen2.5-coder:7b")).toEqual({ label: "Qwen 2.5 Coder 7B", access: "local" });
    expect(modelInfo(instances, "openai-compat-local", "gemma4:e2b")).toEqual({ label: "gemma4:e2b", access: "local" });
    expect(modelInfo(instances, "claude", "claude-opus-5-5")).toEqual({ label: "Claude Opus 5.5", access: "subscription" });
    expect(modelInfo(instances, "openai", "gpt-6.3")).toEqual({ label: "GPT-6.3", access: "pay-per-use" });
    expect(accessLabel("subscription")).toBe("Subscription");
    expect(accessLabel("pay-per-use")).toBe("API key");
    expect(accessLabel("local")).toBe("Local");
    expect(modelInfo([], null, "gpt-5.2-codex").label).toBe("Gpt 5.2 Codex");
  });
  it("writes the house rules section once and reads it back", () => {
    const once = withHouseRules("# Project\n\nUse pnpm.\n", ["tests", "main"]);
    expect(once).toContain("## Kerr house rules");
    expect(pickedHouseRules(once)).toEqual(["tests", "main"]);
    const twice = withHouseRules(once + "\n## Later\n\nKeep me.\n", ["secrets"]);
    expect(twice.match(/## Kerr house rules/g)).toHaveLength(1);
    expect(pickedHouseRules(twice)).toEqual(["secrets"]);
    expect(twice).toContain("Keep me.");
    expect(twice).toContain("Use pnpm.");
  });
  it("keys a project by its main folder", () => {
    expect(projectKey("C:\\repos\\kerr\\.kerr-worktrees\\fix-x")).toBe("c:\\repos\\kerr");
    expect(projectKey("C:\\repos\\kerr\\")).toBe("c:\\repos\\kerr");
  });

  it("caches myStarters and projectPrefs in RAM without repeated localStorage parses", () => {
    const bag = new Map<string, string>();
    const getItem = vi.fn((k: string) => bag.get(k) ?? null);
    const setItem = vi.fn((k: string, v: string) => { bag.set(k, v); });
    vi.stubGlobal("localStorage", { getItem, setItem, removeItem: (k: string) => bag.delete(k), clear: () => bag.clear(), key: () => null, length: 0 });
    try {
      resetUxStorageCache();
      saveStarter("Ship", "Run all checks and ship");
      rememberProject("C:\\repos\\kerr", { viewMode: "summary", panel: true });
      getItem.mockClear();
      for (let i = 0; i < 10; i++) {
        expect(myStarters()[0]?.label).toBe("Ship");
        expect(projectPrefs("C:\\repos\\kerr\\.kerr-worktrees\\a")).toEqual({ viewMode: "summary", panel: true });
      }
      expect(getItem).not.toHaveBeenCalled();
    } finally {
      resetUxStorageCache();
      vi.unstubAllGlobals();
    }
  });
});
