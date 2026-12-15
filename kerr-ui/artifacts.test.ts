import { beforeEach, describe, expect, it, vi } from "vitest";
import { artifactDismissals, dismissArtifact, visibleArtifacts, type ArtifactItem } from "./artifacts";

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => { values.delete(key); },
    setItem: (key, value) => { values.set(key, value); },
  };
}

beforeEach(() => vi.stubGlobal("localStorage", memoryStorage()));

const item = (over: Partial<ArtifactItem>): ArtifactItem => ({
  id: "a", botId: "b", threadId: "t", messageId: "m", at: 1, kind: "file", title: "Report", ...over,
});

describe("artifact gallery", () => {
  it("filters by type, search, and dismissed items", () => {
    const items = [
      item({ id: "a", kind: "image", title: "Revenue chart" }),
      item({ id: "b", kind: "file", title: "Q3 report" }),
      item({ id: "c", kind: "link", title: "Docs", url: "https://docs.test" }),
    ];
    expect(visibleArtifacts(items, { type: "image", query: "", dismissed: new Set() }).map((entry) => entry.id)).toEqual(["a"]);
    expect(visibleArtifacts(items, { type: "all", query: "report", dismissed: new Set() }).map((entry) => entry.id)).toEqual(["b"]);
    expect(visibleArtifacts(items, { type: "all", query: "", dismissed: new Set(["b"]) }).map((entry) => entry.id)).toEqual(["a", "c"]);
  });

  it("persists dismissals without deleting the source", () => {
    dismissArtifact("a");
    expect(artifactDismissals().has("a")).toBe(true);
    expect(JSON.parse(localStorage.getItem("kerr.artifactDismissals.v1")!)).toEqual(["a"]);
  });
});