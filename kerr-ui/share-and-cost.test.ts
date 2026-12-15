import { describe, expect, it } from "vitest";
import { cronRunsPerWeek, crewLine, estimateCrew, estimateRoutine, routineLine, runsPerWeek } from "./cost-estimates";
import { crewFileName, crewMarkdown } from "./crew-share";
import { newJob, type Job } from "./crew-engine";
import { escapeHtml, pageName, sharePage } from "./share-page";

describe("crew cost estimate", () => {
  it("assumes one part per coder, two to five, and names who pays", () => {
    const e = estimateCrew([{ engine: "claude", model: "sonnet" }, { engine: "codex", model: "gpt-5.5" }, { engine: "opencode", model: "ollama::qwen2.5-coder" }]);
    expect(e.parts).toBe(3);
    expect(e.calls).toBe(2 + 9);
    expect(e.tokens).toBe(8_000 + 3 * 1.5 * 37_000 + 10_000);
    const line = crewLine(e);
    expect(line).toMatch(/^Rough: ~3 parts · ~11 model calls · ~185k tokens · about 14 min · /);
    expect(line).toContain("your Claude plan");
    expect(line).toContain("free on this PC");
    expect(estimateCrew([{ engine: "claude", model: "x" }]).parts).toBe(2);
    expect(estimateCrew(Array.from({ length: 9 }, () => ({ engine: "claude", model: "x" }))).parts).toBe(5);
  });
});

describe("routine cost estimate", () => {
  it("counts runs a week from each schedule kind", () => {
    expect(runsPerWeek({ type: "daily", time: "09:00", weekdays: [1, 2, 3, 4, 5] })).toBe(5);
    expect(runsPerWeek({ type: "interval", everyMinutes: 60, anchorAt: 0 })).toBe(168);
    expect(cronRunsPerWeek("0 9 * * 1-5")).toBe(5);
    expect(cronRunsPerWeek("*/15 * * * *")).toBe(672);
    expect(cronRunsPerWeek("0 8 1 * *")).toBe(0.25);
    expect(cronRunsPerWeek("0 9 * * 0,7")).toBe(1);
    expect(cronRunsPerWeek("nonsense")).toBeNull();
    expect(cronRunsPerWeek("61 * * * *")).toBeNull();
  });

  it("reads as one line and flags heavy schedules", () => {
    const e = estimateRoutine({ type: "daily", time: "09:00", weekdays: [1, 2, 3, 4, 5] }, { engine: "claude", model: "sonnet" })!;
    expect(routineLine(e)).toBe("About 5 runs a week · ~75k tokens a week · your Claude plan");
    expect(e.heavy).toBe(false);
    const busy = estimateRoutine({ type: "interval", everyMinutes: 5, anchorAt: 0 }, { engine: "claude", model: "sonnet" })!;
    expect(busy.heavy).toBe(true);
    expect(routineLine(busy)).toContain("2,016 runs a week · ~30.2M tokens a week");
  });
});

const job = (): Job => {
  const j = newJob({ id: "j", repo: "C:/r", title: "Add dark mode", request: "Add a dark theme toggle", reviewLevel: "split-and-final", lead: "a", crew: [{ id: "a", name: "Ada", model: "sonnet", engine: "claude" }, { id: "b", name: "Bo", model: "gpt-5.5", engine: "codex" }] });
  return {
    ...j, state: "done",
    parts: [
      { id: "p1", title: "Theme tokens", detail: "Add CSS variables", writer: "a", reviewer: "b", state: "approved", rounds: 1, score: 9, commit: "abcdef1234567890", files: ["theme.css"], episode: { summary: "Added 12 tokens.", reviewerNotes: "Clean,\n good names." } },
      { id: "p2", title: "Toggle", detail: "", writer: "b", reviewer: "a", state: "approved", rounds: 0, dependsOn: ["p1"], writerModel: { instanceId: "o", model: "ollama::qwen" } },
    ],
    verificationCommand: "pnpm test",
    verification: [{ stage: "merged", ok: true, code: 0, timedOut: false, durationMs: 4200 }],
    log: [{ at: 0, text: "Lead split   the job" }],
  };
};

describe("crew export", () => {
  it("writes the request, parts, checks and log as Markdown", () => {
    const md = crewMarkdown(job(), new Date(0));
    expect(md).toMatch(/^# Add dark mode\n/);
    expect(md).toContain("**Result:** Done");
    expect(md).toContain("## Request\n\nAdd a dark theme toggle");
    expect(md).toContain("### 1. Theme tokens");
    expect(md).toContain("- State: Approved, 2 review rounds");
    expect(md).toContain("- Written by Ada (sonnet), reviewed by Bo (gpt-5.5)");
    expect(md).toContain("- Reviewer's score: 9/10");
    expect(md).toContain("- Commit: `abcdef123456`");
    expect(md).toContain("> Reviewer: Clean, good names.");
    expect(md).toContain("- Written by Bo (qwen), reviewed by Ada (sonnet)");
    expect(md).toContain("- Depends on: Theme tokens");
    expect(md).toContain("Command: `pnpm test`");
    expect(md).toContain("- Passed: merged, 4.2 s");
    expect(md).toContain(": Lead split the job");
    expect(crewFileName(job())).toBe("add-dark-mode.md");
    expect(crewFileName(job(), "html")).toBe("add-dark-mode.html");
  });
});

describe("share as web page", () => {
  it("renders Markdown into one self-contained page and never runs raw HTML", async () => {
    const html = await sharePage("A <b>chat</b>", "# Hi\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n<script>alert(1)</script>\n\n- one");
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(html).toContain("<title>A &lt;b&gt;chat&lt;/b&gt;</title>");
    expect(html).toContain("<h1>Hi</h1>");
    expect(html).toContain("<table>");
    expect(html).toContain("<li>one</li>");
    expect(html).not.toContain("<script>");
    expect(html).not.toMatch(/<link|src="http/);
  });

  it("names pages after the Markdown file", () => {
    expect(pageName("my-chat.md")).toBe("my-chat.html");
    expect(escapeHtml(`"'&`)).toBe("&quot;&#39;&amp;");
  });
});
