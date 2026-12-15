import { describe, expect, it } from "vitest";
import { artifactKindForPath, artifactItems, replyWebLinks } from "./artifacts.ts";
import type { BotLibrary } from "../shared/bot-library.ts";

describe("artifact indexing", () => {
  it("extracts web links without images or local links", () => {
    const text = "[site](https://example.com/a) ![pic](https://example.com/p.png) [local](./a.md) [mail](mailto:a@example.com)";
    expect(replyWebLinks(text)).toEqual(["https://example.com/a"]);
  });

  it("classifies images and files by kind and extension", () => {
    expect(artifactKindForPath("shot.png", "image")).toBe("image");
    expect(artifactKindForPath("report.pdf")).toBe("file");
    expect(artifactKindForPath("photo.webp")).toBe("image");
  });

  it("keeps connection and signed links in their original chats", () => {
    const text = "[Connect](https://connect.composio.dev/request/test) [Sign in](https://example.com/oauth/authorize) [Copy](https://example.com/?access_token=demo) [Read](https://example.com/reference?q=docs)";
    expect(replyWebLinks(text)).toEqual(["https://example.com/reference?q=docs"]);
  });

  it("normalizes pages, apps, attachments, local files and web links", () => {
    const library: BotLibrary = {
      pages: [{ threadId: "t1", messageId: "p1", at: 10, title: "Launch page", url: "https://page.test" }],
      apps: [{ threadId: "t1", messageId: "a1", at: 20, title: "Budget app" }],
      files: [
        { threadId: "t1", messageId: "f1", at: 30, attachments: [{ path: "/work/chart.png", kind: "image" }], links: ["/work/report.pdf"] },
        { threadId: "t2", messageId: "f2", at: 40, attachments: [], links: [] },
      ],
    };
    const items = artifactItems({
      botId: "scout",
      library,
      webReplies: [
        { threadId: "t1", messageId: "f1", at: 30, text: "See [site](https://example.com) and [chart](/work/chart.png)" },
        { threadId: "t2", messageId: "f2", at: 40, text: "More at [docs](https://docs.example.com)" },
      ],
    });
    expect(items.map((item) => [item.kind, item.title, item.threadId])).toEqual([
      ["link", "docs.example.com", "t2"],
      ["file", "report.pdf", "t1"],
      ["image", "chart.png", "t1"],
      ["link", "example.com", "t1"],
      ["link", "Budget app", "t1"],
      ["link", "Launch page", "t1"],
    ]);
    expect(items.find((item) => item.title === "example.com")?.url).toBe("https://example.com");
  });

  it("shows a repeated web link once, keeping the newest source", () => {
    const items = artifactItems({
      botId: "scout",
      library: { pages: [], apps: [], files: [] },
      webReplies: [
        { threadId: "t1", messageId: "old", at: 10, text: "[docs](https://docs.example.com)" },
        { threadId: "t2", messageId: "new", at: 20, text: "[docs again](https://docs.example.com)" },
      ],
    });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ messageId: "new", threadId: "t2", url: "https://docs.example.com" });
  });
});
