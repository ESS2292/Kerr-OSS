import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { QueueInbox } from "./OpsPanels";
import type { QueueItem } from "./ops";
import { buildOpsIntakePayload } from "./RoadmapPanels";
import { buildMobileOpsApprovalPatch, MOBILE_OPS_ACTION_LABEL } from "./PhoneApp";

const items: QueueItem[] = [
  { id: "a", title: "Fix the login callback", prompt: "Fix it", cwd: null, profileId: "p", status: "done", threadId: "t-a" },
  { id: "b", title: "Update the pricing page", prompt: "Update it", cwd: null, profileId: "p", status: "running", threadId: "t-b" },
  { id: "c", title: "Add a daily test report", prompt: "Add it", cwd: null, profileId: "p", status: "needs-you", threadId: "t-c" },
  { id: "d", title: "Repair the broken build", prompt: "Repair it", cwd: null, profileId: "p", status: "failed", threadId: "t-d" },
];

const render = (queue: QueueItem[]) => renderToStaticMarkup(createElement(QueueInbox, {
  items: queue,
  onOpen: () => undefined,
  onRemove: () => undefined,
}));

describe("background work inbox", () => {
  it("groups finished, active and failed work into review sections", () => {
    const html = render(items);
    expect(html).toContain("Ready for review");
    expect(html).toContain("In progress");
    expect(html).toContain("Failed");
    expect(html).toContain("Fix the login callback");
    expect(html).toContain("Update the pricing page");
    expect(html).toContain("Add a daily test report");
    expect(html).toContain("Repair the broken build");
    expect(html).toContain("2 ready");
    expect(html).toContain("1 active");
    expect(html).toContain("1 failed");
    expect(html.indexOf("Ready for review")).toBeLessThan(html.indexOf("In progress"));
    expect(html.indexOf("In progress")).toBeLessThan(html.indexOf("Failed"));
  });

  it("offers the next finished item for review", () => {
    const html = render(items);
    expect(html).toContain("Review next");
    expect(html).toContain('aria-label="Review Fix the login callback"');
  });

  it("explains each empty section", () => {
    const html = render([]);
    expect(html).toContain("Finished work will wait here for review.");
    expect(html).toContain("Queued and running work appears here.");
    expect(html).toContain("Failed tasks stay here until you clear them.");
    expect(html).not.toContain("Review next");
  });

  it("5.1–5.3: serializes all desktop quote-desk fields without inferring missing dimensions and builds specific mobile review patches keeping delivery unsent", () => {
    const payload = buildOpsIntakePayload({
      subject: "North Street Apt 2A Opening 3",
      source: "email:msg-101",
      jobId: "Q-184",
      externalRef: "Q-184-2A-OP3",
      customer: "Alice Vance",
      target: "alice@northst.example",
      address: "142 North Street",
      unit: "Apt 2A",
      opening: "Opening 3",
      body: "36 in x 80 in original drawing",
      requiredFields: "width, height",
      extractedText: "height: 80 in",
      drawingName: "Q184-OP3-v1.pdf",
      drawingWidth: "",
      drawingHeight: "80",
      drawingUnit: "in",
    });
    expect(payload).toMatchObject({
      source: "email:msg-101",
      jobId: "Q-184",
      externalRef: "Q-184-2A-OP3",
      address: "142 North Street",
      unit: "Apt 2A",
      opening: "Opening 3",
      target: "alice@northst.example",
      drawing: { name: "Q184-OP3-v1.pdf", heightIn: 80, unit: "in" },
    });
    expect((payload.drawing as { widthIn?: number }).widthIn).toBeUndefined();

    expect(MOBILE_OPS_ACTION_LABEL["review-duplicate"]).toBe("Review duplicate");
    expect(MOBILE_OPS_ACTION_LABEL["request-details"]).toBe("Request details");
    expect(MOBILE_OPS_ACTION_LABEL["review-revision"]).toBe("Review revision");
    expect(MOBILE_OPS_ACTION_LABEL["review-draft"]).toBe("Review draft");

    const esc = {
      requestId: "ops-1",
      source: "email:msg-102",
      jobId: "Q-184",
      subject: "Revised drawing",
      target: "alice@northst.example",
      draftReply: "Draft only",
      revision: 2,
      contentHash: "abcd1234ef567890",
      delivery: "unsent" as const,
      reviewAction: "review-revision" as const,
      kind: "revision",
      reason: "36 in -> 38 in",
    };
    expect(buildMobileOpsApprovalPatch(esc, false).ok).toBe(false);
    const built = buildMobileOpsApprovalPatch(esc, true);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.label).toBe("Review revision");
    expect(built.payload).toEqual({
      locallyApproved: true,
      expectedRevision: 2,
      expectedContentHash: "abcd1234ef567890",
      confirmRevision: true,
    });
  });
});
