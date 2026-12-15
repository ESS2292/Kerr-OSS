import { describe, expect, it } from "vitest";
import { newJob, parseSplit, parseVerdict, splitPrompt, writerPrompt, type Job } from "./crew-engine";

const job = (): Job => newJob({ id: "j", repo: "C:/r", title: "T", request: "do it", reviewLevel: "split-and-final", lead: "a", crew: [{ id: "a", name: "Ada", model: "m1", engine: "e1" }, { id: "b", name: "Bo", model: "m2", engine: "e2" }] });

describe("crew upgrades", () => {
  it("asks the lead for owned files and cheap writers, strong reviewers", () => {
    const p = splitPrompt(job());
    expect(p).toContain("files each part owns");
    expect(p).toContain("cheaper coders as writers");
  });
  it("keeps each part's owned files and tells writers to stay in their lane", () => {
    const reply = "```json\n" + JSON.stringify({ parts: [
      { title: "Server", detail: "x", writer: "a", reviewer: "b", files: ["server/a.ts", "server/a.ts", 4] },
      { title: "UI", detail: "y", writer: "b", reviewer: "a", files: ["ui/b.tsx"] },
    ] }) + "\n```";
    const out = parseSplit(reply, job());
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.parts[0]!.files).toEqual(["server/a.ts"]);
    const j = { ...job(), parts: out.parts };
    const prompt = writerPrompt(j, out.parts[0]!);
    expect(prompt).toContain("You own these files");
    expect(prompt).toContain("- server/a.ts");
    expect(prompt).toContain("do not edit them:\n- ui/b.tsx");
  });
  it("reads the reviewer's score, clamped to 1-10", () => {
    expect(parseVerdict('```json\n{"verdict":"approve","score":8.6,"notes":""}\n```')).toEqual({ verdict: "approve", notes: "", score: 9 });
    expect(parseVerdict('{"verdict":"changes","score":42,"notes":"fix"}')?.score).toBe(10);
    expect(parseVerdict('{"verdict":"approve","notes":""}')).toEqual({ verdict: "approve", notes: "" });
  });
});
