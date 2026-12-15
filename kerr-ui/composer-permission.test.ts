// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { selectBehind } from "../src/testing/select";
import { Composer } from "./Composer";
import { setSessionApproval, type Profile, type Session } from "./client";

vi.mock("./client", async (original) => ({
  ...await original<typeof import("./client")>(),
  loadModels: async () => [{ instanceId: "fixture", model: "m", driverKind: "claudeAgent" }],
  setSessionApproval: vi.fn(),
}));
vi.mock("./dictation", () => ({ useKerrDictation: () => ({ ready: false }) }));

it("ignores a stale Auto-edit badge on mount, during a request and after the engine refuses", async () => {
  const session: Session = { threadId: "test-permission", profileId: "fixture", title: "Test", state: "idle", unread: false, updatedAt: 0,
    cwd: null, model: { instanceId: "fixture", model: "m" }, contextTokens: null, contextWindow: null, approvalMode: "ask" };
  const profile: Profile = { id: "fixture", name: "Fixture", engine: "fixture", model: "m", approvalMode: "full", chief: false,
    section: "", title: "", description: "", look: { color: "blue" }, mainThread: session.threadId, preview: "" };
  const key = `kerr.mode.${session.threadId}`;
  localStorage.setItem(key, "edits");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    let refuse!: (error: Error) => void;
    vi.mocked(setSessionApproval).mockReturnValueOnce(new Promise<void>((_, reject) => { refuse = reject; }));
    flushSync(() => root.render(createElement(Composer, { session, profile, actions: { openModel: vi.fn(), openReview: vi.fn(), clear: vi.fn() } })));
    const selector = selectBehind(host.querySelector('[aria-label="Permission for this session"]'))!;
    await vi.waitFor(() => expect(selector.querySelector<HTMLOptionElement>('[value="edits"]')!.disabled).toBe(false));
    expect(selector.value).toBe("ask");
    flushSync(() => {
      selector.value = "edits";
      selector.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(setSessionApproval).toHaveBeenCalledWith(profile.id, session.threadId, "edits");
    expect(selector.value).toBe("ask");
    expect(selector.disabled).toBe(true);
    refuse(new Error("This provider refused the new permission"));
    await vi.waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent).toContain("This provider refused"));
    expect(selector.disabled).toBe(false);
    expect(selector.value).toBe("ask");
  } finally {
    flushSync(() => root.unmount());
    host.remove();
    localStorage.removeItem(key);
  }
});
