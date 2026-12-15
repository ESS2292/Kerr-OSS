// @vitest-environment happy-dom
import { webcrypto } from "node:crypto";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ArtifactsPanel } from "./ArtifactsPanel";
import type { ArtifactItem } from "./artifacts";

const item: ArtifactItem = {
  id: "file:bot:thread:message:/private/path/notes.txt",
  title: "notes.txt https://user:secret@fixture.test/file?token=hidden-value",
  path: "/private/path/notes.txt", kind: "file", botId: "bot",
  threadId: "thread", messageId: "message", at: 100,
};

it("reviews the downloaded snapshot, recognizes a same-size replacement, and removes access on a refusal", async () => {
  const actGlobal = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  actGlobal.IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement("div");
  const root = createRoot(host);
  document.body.append(host);
  let contents = "v1";
  let allowed = true;
  const fetchFile = vi.fn(async () => new Response(allowed ? contents : '{"error":"Source is unavailable"}', {
    status: allowed ? 200 : 403,
    headers: { "content-type": allowed ? "text/plain" : "application/json" },
  }));
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("fetch", async (url: string) => {
    if (url === "/api/kerr/artifacts") return Response.json({ items: [item] });
    expect(url).toBe("/api/threads/thread/messages/message/file");
    return fetchFile();
  });
  const objectUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:fixture");
  const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  const open = vi.fn();
  const useContext = vi.fn();
  const panel = () => createElement(ArtifactsPanel, { onOpen: open, onUseContext: useContext });
  const press = async (label: string | RegExp) => {
    const button = [...host.querySelectorAll("button")].find(node => {
      const name = node.textContent?.trim() ?? "";
      return typeof label === "string" ? label === name : label.test(name);
    });
    expect(button).toBeDefined();
    await act(async () => button!.click());
  };

  try {
    await act(async () => root.render(panel()));
    expect(fetchFile).not.toHaveBeenCalled();
    await press(/notes\.txt/);
    await vi.waitFor(() => expect(host.querySelector("pre")?.textContent).toBe("v1"));
    expect(host.querySelector("a[download]")?.getAttribute("href")).toBe("blob:fixture");
    const reviewedBlob = objectUrl.mock.calls.at(-1)?.[0];
    expect(reviewedBlob).toBeInstanceOf(Blob);
    expect(reviewedBlob instanceof Blob && await reviewedBlob.text()).toBe("v1");
    await press("Use in Brain draft");
    await vi.waitFor(() => expect(useContext).toHaveBeenCalledOnce());
    const [context] = useContext.mock.lastCall ?? [];
    expect(context).toEqual({ id: expect.stringMatching(/^[a-f0-9]{64}$/), title: "notes.txt", detail: expect.any(String) });
    expect(JSON.stringify(context)).not.toMatch(/private\/path|fixture\.test|hidden-value|v1/);
    contents = "v2";
    await press("Mark this version reviewed");
    expect(fetchFile).toHaveBeenCalledOnce();
    await press(/notes\.txt/);
    await vi.waitFor(() => expect(host.textContent).toContain("Changed since review"));
    expect(host.querySelector("pre")?.textContent).toBe("v2");
    await press("Source chat");
    expect(open).toHaveBeenCalledWith("thread", "message");
    await act(async () => root.render(null));
    await act(async () => root.render(panel()));
    await vi.waitFor(() => expect(host.querySelector("pre")?.textContent).toBe("v2"));
    allowed = false;
    await press(/notes\.txt/);
    await vi.waitFor(() => expect(host.textContent).toContain("Source is unavailable"));
    expect(host.querySelector("a[download]")).toBeNull();
    expect(host.textContent).not.toContain("Mark this version reviewed");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    localStorage.clear();
    sessionStorage.clear();
    objectUrl.mockRestore();
    revoke.mockRestore();
    vi.unstubAllGlobals();
  }
});
