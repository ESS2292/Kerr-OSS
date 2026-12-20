import { beforeEach, describe, expect, it } from "vitest";
import {
  addLocalNote,
  loadLocalNotes,
  loadStash,
  popStash,
  pushStash,
  removeLocalNote,
  removeStash,
} from "./prompt-stash";

function installMemoryStorage() {
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, String(v)),
      removeItem: (k: string) => store.delete(k),
      clear: () => store.clear(),
    },
  });
}

beforeEach(() => {
  installMemoryStorage();
});

describe("prompt stash and zero-token local notes", () => {
  it("pushes, deduplicates, pops, and caps stashed drafts per thread", () => {
    const tid = "thread-1";
    pushStash(tid, "First draft", 100);
    pushStash(tid, "Second draft", 200);
    pushStash(tid, "First draft", 300);

    const list = loadStash(tid);
    expect(list.map((s) => s.text)).toEqual(["First draft", "Second draft"]);

    const { popped, remaining } = popStash(tid, list[0]!.id);
    expect(popped?.text).toBe("First draft");
    expect(remaining.map((s) => s.text)).toEqual(["Second draft"]);

    expect(removeStash(tid, remaining[0]!.id)).toEqual([]);
  });

  it("records and removes zero-token local notes without affecting other threads", () => {
    addLocalNote("t-a", "Do not modify migration 004", 10);
    addLocalNote("t-a", "Verify on macOS CI", 20);
    addLocalNote("t-b", "Other thread note", 30);

    const notesA = loadLocalNotes("t-a");
    expect(notesA.map((n) => n.text)).toEqual(["Do not modify migration 004", "Verify on macOS CI"]);
    expect(loadLocalNotes("t-b").length).toBe(1);

    const after = removeLocalNote("t-a", notesA[0]!.id);
    expect(after.map((n) => n.text)).toEqual(["Verify on macOS CI"]);
  });
});
