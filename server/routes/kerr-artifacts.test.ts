import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import type { RequestAuth } from "../request-auth.ts";
import { PASS, type RouteContext } from "./table.ts";
import { createKerrArtifactRoutes, type KerrArtifactDeps } from "./kerr-artifacts.ts";

const auth = { kind: "loopback", scopes: ["admin", "client"] } as RequestAuth;

function request(path: string) {
  const sent: { status?: number; body?: any } = {};
  const res = Object.assign(new EventEmitter(), { writableFinished: false, writableEnded: false, destroyed: false });
  const context = {
    req: {} as RouteContext["req"], res: res as unknown as RouteContext["res"],
    url: new URL(`http://x${path}`), path: path.split("?")[0]!, method: "GET", auth,
    json: ((_res: unknown, status: number, value: unknown) => { sent.status = status; sent.body = value; res.writableEnded = true; res.writableFinished = true; }) as unknown as RouteContext["json"],
    readBody: (async () => ({})) as unknown as RouteContext["readBody"],
  } as RouteContext;
  return { context, sent };
}

function deps(over: Partial<KerrArtifactDeps> = {}): KerrArtifactDeps {
  return {
    bots: () => [
      { id: "scout", threadId: "t1", tasks: [{ threadId: "t2" }] },
      { id: "hidden", threadId: "secret" },
    ],
    visibleFor: () => ({ bot: (id) => id !== "hidden", thread: (id) => id !== "secret" }),
    pages: () => [{ pageId: "p", url: "https://page.test", title: "Page", botId: "scout", source: "/p", cards: [{ threadId: "t1", messageId: "m-page" }], createdAt: 1, updatedAt: 1 }],
    rows: {
      apps: () => [],
      fileReplies: (threadIds) => threadIds.includes("t1") ? [
        { threadId: "t1", messageId: "m1", at: 20, text: "See [site](https://example.com)", attachments: JSON.stringify([{ path: "/work/chart.png", kind: "image" }]) },
      ] : [],
    },
    ...over,
  };
}

describe("GET /api/kerr/artifacts", () => {
  it("returns only visible bots' artifacts with source ids", async () => {
    const { context, sent } = request("/api/kerr/artifacts");
    await createKerrArtifactRoutes(deps())(context);
    expect(sent.status).toBe(200);
    expect(sent.body.items.map((item: any) => [item.kind, item.title, item.botId])).toEqual([
      ["image", "chart.png", "scout"],
      ["link", "Page", "scout"],
      ["link", "example.com", "scout"],
    ]);
    expect(sent.body.items.every((item: any) => item.threadId && item.messageId)).toBe(true);
    expect(sent.body.items[2]).toMatchObject({ reference: true });
  });

  it("filters by type, search, and bot", async () => {
    const route = createKerrArtifactRoutes(deps());
    const links = request("/api/kerr/artifacts?type=link&q=page");
    await route(links.context);
    expect(links.sent.body.items.map((item: any) => item.title)).toEqual(["Page"]);
    const images = request("/api/kerr/artifacts?type=image&botId=scout");
    await route(images.context);
    expect(images.sent.body.items.map((item: any) => item.title)).toEqual(["chart.png"]);
    const hidden = request("/api/kerr/artifacts?botId=hidden");
    await route(hidden.context);
    expect(hidden.sent.body.items).toEqual([]);
  });

  it("passes other paths", async () => {
    const { context } = request("/api/other");
    expect(await createKerrArtifactRoutes(deps())(context)).toBe(PASS);
  });
});
