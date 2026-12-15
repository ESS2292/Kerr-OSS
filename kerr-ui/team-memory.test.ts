import { describe, expect, it } from "vitest";
import { addSuggestion, approveSuggestion, decideSuggestion, parseSuggestions, pendingSuggestions, type MemorySuggestion } from "./team-memory";

const existing: MemorySuggestion[] = [
  { id: "a", title: "Use pnpm", body: "Run tests with pnpm.", status: "pending", createdAt: 1 },
  { id: "b", title: "Old rule", body: "Keep this.", status: "approved", createdAt: 2 },
];

describe("team memory suggestions", () => {
  it("adds a pending suggestion", () => {
    const next = addSuggestion(existing, { id: "c", title: " Ask first ", body: " Ask before changing billing. ", createdAt: 3 });
    expect(next[0]).toMatchObject({ id: "c", title: "Ask first", body: "Ask before changing billing.", status: "pending", createdAt: 3 });
    expect(next).toHaveLength(3);
  });

  it("approves or rejects only the selected suggestion", () => {
    expect(decideSuggestion(existing, "a", "approved").find((s) => s.id === "a")?.status).toBe("approved");
    expect(decideSuggestion(existing, "a", "rejected").find((s) => s.id === "a")?.status).toBe("rejected");
    expect(decideSuggestion(existing, "b", "rejected").find((s) => s.id === "b")?.status).toBe("approved");
  });

  it("lists pending suggestions first", () => {
    expect(pendingSuggestions(existing).map((s) => s.id)).toEqual(["a"]);
  });

  it("parses stored data safely", () => {
    expect(parseSuggestions(JSON.stringify(existing))).toHaveLength(2);
    expect(parseSuggestions("not json")).toEqual([]);
    expect(parseSuggestions(JSON.stringify([{ id: "x" }]))).toEqual([]);
  });

  it("saves only an explicitly approved pending suggestion", async () => {
    const saved: { title: string; body: string }[] = [];
    const result = await approveSuggestion(existing, "a", async (input) => {
      saved.push(input);
      return { ok: true, path: "notes/team.md" };
    });
    expect(saved).toEqual([{ title: "Use pnpm", body: "Run tests with pnpm." }]);
    expect(result.saved).toBe(true);
    expect(result.suggestions.find((s) => s.id === "a")?.status).toBe("approved");
  });

  it("keeps a suggestion pending when shared memory rejects the save", async () => {
    const result = await approveSuggestion(existing, "a", async () => ({ ok: false, error: "ai-memory is offline" }));
    expect(result.saved).toBe(false);
    expect(result.error).toBe("ai-memory is offline");
    expect(result.suggestions.find((s) => s.id === "a")?.status).toBe("pending");
  });

  it("never writes a rejected or already decided suggestion", async () => {
    let calls = 0;
    const save = async () => { calls++; return { ok: true }; };
    expect((await approveSuggestion(existing, "b", save)).saved).toBe(false);
    expect((await approveSuggestion(existing, "missing", save)).saved).toBe(false);
    expect(calls).toBe(0);
  });
});
