import { describe, expect, it, vi } from "vitest";
import type { FileChange } from "./change-review.ts";
import type { ChatMember } from "./engines.ts";
import {
  formatDiffForReview,
  parseReviewerOutput,
  pickReviewSeats,
  runDiffCouncilReview,
} from "./diff-review.ts";

const MEMBER = (id: string, model: string, label: string): ChatMember => ({
  instanceId: id,
  model,
  label,
  engine: id,
  direct: true,
});

const SAMPLE_FILES: FileChange[] = [{
  path: "server/auth.ts",
  status: "modified",
  binary: false,
  head: "diff --git a/server/auth.ts b/server/auth.ts",
  hunks: [{ id: "h1", header: "@@ -10,3 +10,5 @@", lines: ["+const token = req.query.token;", "+if (!token) return;"] }],
}];

describe("diff-review helpers", () => {
  it("picks up to 3 distinct instances first", () => {
    const seats = pickReviewSeats([
      MEMBER("claude", "claude-opus", "Claude"),
      MEMBER("claude", "claude-sonnet", "Claude Sonnet"),
      MEMBER("codex", "gpt-5", "Codex"),
      MEMBER("gemini", "gemini-2.5", "Gemini"),
    ]);
    expect(seats.map((s) => s.instanceId)).toEqual(["claude", "codex", "gemini"]);
  });

  it("parses JSON findings and normalizes severities", () => {
    const parsed = parseReviewerOutput(
      'Here you go:\n[{"severity":"critical","file":"server/auth.ts","line":11,"title":"Token in query string","detail":"Logs may capture query params.","fixPrompt":"Read token from Authorization header instead."}]',
      "Claude",
      "Security & Safety",
    );
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({
      severity: "high",
      file: "server/auth.ts",
      line: 11,
      title: "Token in query string",
      reviewer: "Claude",
    });
  });

  it("formats non-binary hunks cleanly", () => {
    const formatted = formatDiffForReview(SAMPLE_FILES);
    expect(formatted.text).toContain("MODIFIED server/auth.ts");
    expect(formatted.truncated).toBe(false);
  });
});

describe("runDiffCouncilReview", () => {
  it("runs parallel reviewers, deduplicates, and sorts high severity first", async () => {
    const call = vi.fn()
      .mockResolvedValueOnce(JSON.stringify([
        { severity: "low", file: "server/auth.ts", title: "Minor naming", detail: "Use clearer name", fixPrompt: "Rename variable." },
      ]))
      .mockResolvedValueOnce(JSON.stringify([
        { severity: "high", file: "server/auth.ts", line: 11, title: "Secret in URL query", detail: "Leaks in logs", fixPrompt: "Move token to header." },
      ]));

    const result = await runDiffCouncilReview({
      files: SAMPLE_FILES,
      members: [MEMBER("a", "m1", "Model A"), MEMBER("b", "m2", "Model B")],
      call,
    });

    expect(call).toHaveBeenCalledTimes(2);
    expect(result.models).toEqual(["Model A", "Model B"]);
    expect(result.findings.map((f) => f.severity)).toEqual(["high", "low"]);
  });
});
