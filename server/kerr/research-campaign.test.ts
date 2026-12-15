import { describe, expect, it } from "vitest";
import { advanceCampaign, campaignMarkdown, createCampaign } from "./research-campaign.ts";

describe("research campaign", () => {
  it("expands a question into nodes and keeps stable source ids", () => {
    let campaign = createCampaign({ id: "c1", question: "Compare sync engines", now: 1 });
    campaign = advanceCampaign(campaign, {
      addQuestions: ["How does conflict handling work?", "What are the storage limits?"],
      sources: [{ url: "https://a.test/1", title: "A" }],
      findings: ["CRDTs are used."],
      resolvedNodeId: undefined,
    }, 2);
    campaign = advanceCampaign(campaign, {
      addQuestions: [],
      sources: [{ url: "https://a.test/1", title: "A" }, { url: "https://b.test/2", title: "B" }],
      findings: ["Storage varies."],
      resolvedNodeId: campaign.tree[0]!.id,
    }, 3);
    expect(campaign.cycles).toBe(2);
    expect(campaign.sources.map((source) => source.id)).toEqual(["W1", "W2"]);
    expect(campaign.tree.map((node) => [node.question, node.status])).toEqual([
      ["How does conflict handling work?", "resolved"],
      ["What are the storage limits?", "open"],
    ]);
  });

  it("detects stalled campaigns with no new sources or resolved nodes", () => {
    let campaign = createCampaign({ id: "c1", question: "q", now: 1 });
    campaign = advanceCampaign(campaign, { addQuestions: ["a"], sources: [], findings: [], resolvedNodeId: undefined }, 2);
    campaign = advanceCampaign(campaign, { addQuestions: [], sources: [], findings: [], resolvedNodeId: undefined }, 3);
    expect(campaign.status).toBe("running");
    campaign = advanceCampaign(campaign, { addQuestions: [], sources: [], findings: [], resolvedNodeId: undefined }, 4);
    expect(campaign.status).toBe("stalled");
  });

  it("marks the campaign done when every node is resolved", () => {
    let campaign = createCampaign({ id: "c1", question: "q", now: 1 });
    campaign = advanceCampaign(campaign, { addQuestions: ["a"], sources: [], findings: [], resolvedNodeId: undefined }, 2);
    const id = campaign.tree[0]!.id;
    campaign = advanceCampaign(campaign, { addQuestions: [], sources: [], findings: [], resolvedNodeId: id }, 3);
    expect(campaign.status).toBe("done");
  });

  it("starts paused with a bounded auto-run schedule", () => {
    const campaign = createCampaign({ id: "c1", question: "q", now: 1, intervalMs: 60_000 });
    expect(campaign.auto).toBe(false);
    expect(campaign.nextRunAt).toBeNull();
    expect(campaign.intervalMs).toBe(60_000);
  });

  it("exports findings with a stable source list", () => {
    let campaign = createCampaign({ id: "c1", question: "q", now: 1 });
    campaign = advanceCampaign(campaign, { addQuestions: [], sources: [{ url: "https://a.test/1", title: "A" }], findings: ["Fact"], resolvedNodeId: undefined }, 2);
    const markdown = campaignMarkdown(campaign);
    expect(markdown).toContain("Fact");
    expect(markdown).toContain("[W1] A — https://a.test/1");
  });
});