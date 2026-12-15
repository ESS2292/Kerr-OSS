import { describe, expect, it } from "vitest";
import type { KerrEngines } from "./engines.ts";
import { runCampaignResearchCycle } from "./research-campaign-run.ts";

function engines(): KerrEngines {
  return {
    instances: () => [{
      instanceId: "local",
      driverKind: "test",
      displayName: "Test",
      enabled: true,
      models: { default: "m1", options: [{ id: "m1", label: "Model One" }] },
      generateText: async () => "unused",
    }],
    access: () => "custom",
    signedIn: () => true,
    book: () => undefined,
  };
}

describe("campaign research runner", () => {
  it("runs a research council and returns cited findings and sources", async () => {
    let asked = "";
    const result = await runCampaignResearchCycle("Compare local sync engines", {
      engines: engines(),
      billing: "allow-metered",
      research: async (input) => {
        asked = input.question.text;
        const answer = { id: "p1", memberKey: "local::m1", step: "answer" as const, text: "CRDTs merge offline edits [W1].", at: 1 };
        input.question.posts.push(answer);
        input.question.sources = [{ id: "W1", title: "Sync guide", url: "https://example.com/sync", domain: "example.com", snippet: "" }];
        input.question.outcome = { kind: "summary", memberKey: "local::m1", title: "Web Research Brief", step: "answer" };
        return input.question;
      },
    });
    expect(asked).toBe("Compare local sync engines");
    expect(result.sources).toEqual([{ url: "https://example.com/sync", title: "Sync guide" }]);
    expect(result.findings).toEqual(["CRDTs merge offline edits [W1]."]);
  });

  it("extracts a bounded set of follow-up questions from the answer", async () => {
    const result = await runCampaignResearchCycle("Compare local sync engines", {
      engines: engines(),
      billing: "allow-metered",
      research: async (input) => {
        const answer = {
          id: "p1",
          memberKey: "local::m1",
          step: "answer" as const,
          text: [
            "CRDTs merge offline edits [W1].",
            "",
            "Open questions:",
            "- How does conflict handling work?",
            "- What are the storage limits?",
            "- Can it run without a server?",
            "- What is the pricing model?",
          ].join("\n"),
          at: 1,
        };
        input.question.posts.push(answer);
        input.question.outcome = { kind: "summary", memberKey: "local::m1", title: "Web Research Brief", step: "answer" };
        return input.question;
      },
    });
    expect(result.addQuestions).toEqual([
      "How does conflict handling work?",
      "What are the storage limits?",
      "Can it run without a server?",
    ]);
  });

  it("refuses when no signed-in research model is available", async () => {
    const none: KerrEngines = {
      instances: () => [],
      access: () => undefined,
      signedIn: () => false,
      book: () => undefined,
    };
    await expect(runCampaignResearchCycle("q", { engines: none, billing: "subscriptions-only" }))
      .rejects.toThrow("No signed-in research model");
  });
});
