import { describe, expect, it } from "vitest";
import { stripMarkdownForSpeech } from "./voice";

describe("voice speech helpers", () => {
  it("strips markdown headings, links, citations, bullets, and code fences cleanly", () => {
    const md = [
      "# Decision Brief",
      "",
      "- Ship **Path 2** using [Kerr Docs](https://example.com) [W1].",
      "```ts",
      "const x = 1;",
      "```",
      "1. Verify `tests` pass.",
    ].join("\n");
    const spoken = stripMarkdownForSpeech(md);
    expect(spoken).toBe("Decision Brief Ship Path 2 using Kerr Docs . code block omitted. Verify tests pass.");
  });
});
