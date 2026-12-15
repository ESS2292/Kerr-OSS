import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchArtifactFile } from "./artifacts-client";
import type { ArtifactItem } from "./artifacts";

const item: ArtifactItem = {
  id: "image:bot:t:m:/work/chart.png",
  botId: "bot",
  threadId: "t",
  messageId: "m",
  at: 1,
  kind: "image",
  title: "chart.png",
  path: "/work/chart.png",
};

afterEach(() => vi.unstubAllGlobals());

describe("artifact file access", () => {
  it("stops an unlabelled response at the review byte limit", async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array([1, 2])); controller.enqueue(new Uint8Array([3, 4])); }, cancel,
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body)));
    await expect(fetchArtifactFile(item, { maxBytes: 3 })).rejects.toThrow(/review limit/i);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("preserves the MIME type and exact bytes when a bounded read fits", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("ab", { headers: { "content-type": "text/plain" } })));
    const blob = await fetchArtifactFile(item, { maxBytes: 2 });
    expect(blob.type).toBe("text/plain");
    expect(await blob.text()).toBe("ab");
  });
  it("reads the file through its exact source message", async () => {
    const blob = new Blob(["chart"], { type: "image/png" });
    const fetchMock = vi.fn(async () => ({ ok: true, blob: async () => blob }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchArtifactFile(item)).resolves.toBe(blob);
    expect(fetchMock).toHaveBeenCalledWith("/api/threads/t/messages/m/file", expect.objectContaining({
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "/work/chart.png" }),
    }));
  });

  it("surfaces the server's refusal", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: false,
      status: 403,
      json: async () => ({ error: "that bot message does not link to this file" }),
    })));
    await expect(fetchArtifactFile(item)).rejects.toThrow("that bot message does not link to this file");
  });
});
