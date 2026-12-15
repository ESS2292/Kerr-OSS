import { describe, expect, it } from "vitest";
import type { ChatMember } from "./engines.ts";
import { settledText, type Question } from "./council.ts";
import { parseEstimate } from "./council-extra.ts";
import { runQuestion } from "./council-run.ts";

const MEMBERS: ChatMember[] = [
  { instanceId: "openai", model: "gpt-6.2", label: "GPT-6.2", engine: "ChatGPT", direct: true, seatId: "bot:1", seatName: "OPENAI" },
  { instanceId: "google", model: "gemini-4", label: "Gemini 4", engine: "Antigravity", direct: true, seatId: "bot:2", seatName: "GOOGLE" },
  { instanceId: "grok", model: "grok-4.7", label: "Grok 4.7", engine: "Grok Build", direct: true, seatId: "bot:3", seatName: "SPACEX" },
];

const blankQuestion = (mode: Question["mode"], text = "Test question"): Question => ({
  id: "q1",
  text,
  at: 1000,
  state: "running",
  step: "answer",
  posts: [],
  votes: [],
  out: [],
  mode,
});

describe("council-extra (6 new pure-Chats modes)", () => {
  it("parses percentage and plain numeric estimates cleanly", () => {
    expect(parseEstimate("ESTIMATE: 68%\nBase rate is strong.")).toEqual({ value: 68, unit: "%" });
    expect(parseEstimate("ESTIMATE: $4500\nExpected budget.")).toEqual({ value: 4500, unit: "number" });
    expect(parseEstimate("I would put this at 72.5% chance.")).toEqual({ value: 72.5, unit: "%" });
    expect(parseEstimate("No numbers here at all.")).toBeNull();
  });

  it("Quick Compare runs 1 parallel round and produces a compare outcome", async () => {
    const q = blankQuestion("compare", "Best 3-day Kyoto plan?");
    let calls = 0;
    const done = await runQuestion({
      members: MEMBERS,
      history: [],
      question: q,
      signal: new AbortController().signal,
      save: () => undefined,
      call: async (m) => { calls++; return `Take from ${m.seatName}`; },
    });
    expect(calls).toBe(3);
    expect(done.state).toBe("done");
    expect(done.outcome).toEqual({ kind: "compare", memberKeys: ["openai::gpt-6.2", "google::gemini-4", "grok::grok-4.7"] });
    done.picked = "google::gemini-4";
    expect(settledText(done)).toBe("Take from GOOGLE");
  });

  it("Brainstorm runs diverge -> remix -> Top 5 rank summary", async () => {
    const q = blankQuestion("brainstorm", "Names for a local AI workspace");
    const done = await runQuestion({
      members: MEMBERS,
      history: [],
      question: q,
      signal: new AbortController().signal,
      save: () => undefined,
      call: async (m, prompt) => {
        if (prompt.includes("Top 5")) return "#1 Ironloom (9.4/10)\n#2 QuietForge (8.8/10)";
        if (prompt.includes("remix")) return `Remix by ${m.seatName}`;
        return `Seed by ${m.seatName}`;
      },
    });
    expect(done.state).toBe("done");
    expect(done.outcome).toMatchObject({ kind: "summary", title: "Top 5 Shortlist", step: "rank" });
    expect(settledText(done)).toContain("#1 Ironloom");
  });

  it("Boardroom assigns distinct non-overlapping lenses and produces a Decision Brief", async () => {
    const q = blankQuestion("boardroom", "Launch freemium or $29/mo paid?");
    const done = await runQuestion({
      members: MEMBERS,
      history: [],
      question: q,
      signal: new AbortController().signal,
      save: () => undefined,
      call: async (m, prompt) => {
        if (prompt.includes("Decision Brief")) return "Recommendation: $29/mo with 14-day trial.";
        return `Lens input from ${m.seatName}`;
      },
    });
    expect(done.state).toBe("done");
    expect(Object.values(done.boardroom?.roles ?? {})).toEqual(["Strategist", "Skeptic", "Numbers / ROI"]);
    expect(done.outcome).toMatchObject({ kind: "summary", title: "Decision Brief", step: "brief" });
    expect(settledText(done)).toContain("$29/mo");
  });

  it("Premortem collects failure modes and synthesizes risks + fixes", async () => {
    const q = blankQuestion("premortem", "Move consulting to fixed retainers");
    const done = await runQuestion({
      members: MEMBERS,
      history: [],
      question: q,
      signal: new AbortController().signal,
      save: () => undefined,
      call: async (m, prompt) => {
        if (prompt.includes("Premortem Report")) return "HIGH: Scope creep. FIX: Hard monthly cap.";
        return `Failure reason from ${m.seatName}`;
      },
    });
    expect(done.state).toBe("done");
    expect(done.outcome).toMatchObject({ kind: "summary", title: "Premortem & Fixes", step: "brief" });
    expect(settledText(done)).toContain("Scope creep");
  });

  it("Workshop drafts on 1 seat, critiques in parallel on others, and polishes on an editor seat", async () => {
    const q = blankQuestion("workshop", "Write a friendly rate increase email");
    const steps: string[] = [];
    const done = await runQuestion({
      members: MEMBERS,
      history: [],
      question: q,
      signal: new AbortController().signal,
      save: () => undefined,
      call: async (m, prompt) => {
        if (prompt.includes("first draft")) { steps.push(`draft:${m.seatName}`); return "Draft v1"; }
        if (prompt.includes("reviewing this draft")) { steps.push(`critique:${m.seatName}`); return "Tighten opening"; }
        steps.push(`polish:${m.seatName}`);
        return "Polished final email.\n\nWhat improved:\n- Tightened opening";
      },
    });
    expect(done.state).toBe("done");
    expect(steps[0]).toBe("draft:OPENAI");
    expect(steps.filter((s) => s.startsWith("critique:")).sort()).toEqual(["critique:GOOGLE", "critique:SPACEX"]);
    expect(steps.at(-1)).toBe("polish:GOOGLE");
    expect(done.outcome).toMatchObject({ kind: "summary", title: "Polished Final Piece", step: "polish" });
    expect(settledText(done)).toContain("Polished final email");
  });

  it("Forecast runs 2 Delphi rounds and computes exact median, min, max & summary", async () => {
    const q = blankQuestion("forecast", "Probability Q2 hits 500 customers?");
    const r1: Record<string, string> = { OPENAI: "ESTIMATE: 60%", GOOGLE: "ESTIMATE: 70%", SPACEX: "ESTIMATE: 80%" };
    const r2: Record<string, string> = { OPENAI: "ESTIMATE: 65%", GOOGLE: "ESTIMATE: 70%", SPACEX: "ESTIMATE: 80%" };
    const done = await runQuestion({
      members: MEMBERS,
      history: [],
      question: q,
      signal: new AbortController().signal,
      save: () => undefined,
      call: async (m, prompt) => {
        if (prompt.includes("Forecast Summary")) return "Consensus Outlook: 70% median.";
        if (prompt.includes("Delphi Round 2")) return `${r2[m.seatName!]}\nUpdated after peer reasoning.`;
        return `${r1[m.seatName!]}\nBase rate reasoning.`;
      },
    });
    expect(done.state).toBe("done");
    expect(done.forecast).toMatchObject({ unit: "%", median: 70, min: 65, max: 80 });
    expect(done.forecast?.estimates).toHaveLength(3);
    expect(done.outcome).toMatchObject({ kind: "summary", title: "Delphi Forecast", step: "brief" });
    expect(settledText(done)).toContain("70% median");
  });

  it("Web Research retrieves live sources, injects [W#] citations, and synthesizes a Web Research Brief", async () => {
    const q = blankQuestion("research", "What changed in Node 22?");
    const done = await runQuestion({
      members: MEMBERS,
      history: [],
      question: q,
      signal: new AbortController().signal,
      save: () => undefined,
      searchWeb: async () => [
        { id: "W1", title: "Node.js 22 Release", url: "https://nodejs.org/en/blog/release/v22.0.0", domain: "nodejs.org", snippet: "Native WebSocket client and require(esm)." },
      ],
      call: async (m, prompt) => {
        expect(prompt).toContain("[W1] Node.js 22 Release");
        if (prompt.includes("Web Research Brief")) return "Bottom Line: Node 22 adds native WebSocket and require(esm) [W1].";
        return `${m.seatName}: Verified require(esm) [W1].`;
      },
    });
    expect(done.state).toBe("done");
    expect(done.sources).toHaveLength(1);
    expect(done.sources?.[0]?.domain).toBe("nodejs.org");
    expect(done.outcome).toMatchObject({ kind: "summary", title: "Web Research Brief", step: "brief" });
    expect(settledText(done)).toContain("[W1]");
  });
});
