// @vitest-environment happy-dom
import { createElement, type Dispatch } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StoreProvider, useStore, type Action, type AppState, type Bot, type Message } from "@/state/store";
import { Composer } from "@/components/Composer";
import { AgentChat } from "./AgentChat";
import { restoreComposerDraft } from "@/lib/drafts";
import { nextNavigationGeneration, type ThreadSelectionTarget } from "@/lib/composer-binding";

class FixtureEventSource {
  static current: FixtureEventSource;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  constructor() { FixtureEventSource.current = this; }
  close() {}
  send(frame: object) { this.onmessage?.({ data: JSON.stringify(frame) }); }
}

const deferred = () => {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => { resolve = done; });
  return { promise, resolve };
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const TASKS = [
  { threadId: "main", title: "Main", createdAt: 1 },
  { threadId: "orchid", title: "Audit Orchid", createdAt: 2 },
  { threadId: "cobalt", title: "Audit Cobalt", createdAt: 3 },
];

const ENGINE = "claude-fixture";

function makeBot(threadId: string, messages: Message[] = []): Bot {
  return {
    id: "starter",
    threadId,
    mainThreadId: "main",
    name: "Fixture Starter",
    title: "",
    description: "",
    notifications: false,
    unread: false,
    color: "green",
    modelSelection: { instanceId: ENGINE, model: "fixture" },
    tasks: TASKS,
    messages,
    activeLeafId: messages.at(-1)?.id ?? null,
  };
}

let state!: AppState;
let dispatch!: Dispatch<Action>;
function Probe() {
  ({ state, dispatch } = useStore());
  return null;
}

function MountedComposer({ target }: { target: ThreadSelectionTarget }) {
  const { state: s } = useStore();
  const bot = s.bots.find((b) => b.id === target.agentId);
  if (!bot) return createElement("div", { "data-loading": "1" }, "Loading");
  return createElement(Composer, { bot, expectedTarget: target });
}

describe("S1 mounted composer and AgentChat thread binding", () => {
  let root: Root;
  let container: HTMLDivElement;
  let durable: Record<string, Message[]>;
  let posted: Array<{ threadId: string; text: string; sendId: string }>;
  let switchGates: Map<string, ReturnType<typeof deferred>>;
  let sendGate: ReturnType<typeof deferred> | null;
  let failNextSend: boolean;
  let snapshotGate: ReturnType<typeof deferred> | null;
  let snapshotCount: number;

  beforeEach(async () => {
    durable = { main: [], orchid: [], cobalt: [] };
    posted = [];
    switchGates = new Map();
    sendGate = null;
    failNextSend = false;
    snapshotGate = null;
    snapshotCount = 0;
    localStorage.clear();
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
    vi.stubGlobal("EventSource", FixtureEventSource);
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      if (path.startsWith("/api/bots?")) {
        snapshotCount += 1;
        if (snapshotCount > 1 && snapshotGate) return snapshotGate.promise;
        return json({ bots: [makeBot("main", durable.main)], groups: [] });
      }
      const sw = path.match(/^\/api\/bots\/starter\/tasks\/([\w-]+)/);
      if (sw && init?.method === "POST") {
        const tid = sw[1]!;
        if (tid === "missing") return json({ error: "no such task" }, 404);
        const gate = switchGates.get(tid);
        if (gate) return gate.promise;
        return json({ bot: makeBot(tid, durable[tid] ?? []) });
      }
      if (path === "/api/bots/starter/messages" && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { threadId: string; text: string; sendId: string };
        posted.push(body);
        if (sendGate) {
          const res = await sendGate.promise;
          if (res.ok) {
            const clone = res.clone();
            const parsed = await clone.json() as { message?: Message; threadId?: string };
            if (parsed.message && parsed.threadId) durable[parsed.threadId]?.push(parsed.message);
          }
          return res;
        }
        if (failNextSend) {
          failNextSend = false;
          return json({ error: "simulated reject" }, 500);
        }
        const msg: Message = { id: `m-${posted.length}`, at: Date.now(), role: "user", kind: "text", text: body.text, sendId: body.sendId, parentId: null };
        durable[body.threadId]?.push(msg);
        return json({ threadId: body.threadId, message: msg });
      }
      if (path === "/api/instances") {
        return json({
          instances: [{
            instanceId: ENGINE,
            driverKind: "claudeAgent",
            displayName: "Fake",
            capabilities: { agentsMcp: true, queueing: false, images: false },
            models: { options: [{ id: "fixture", label: "Fixture" }], defaultModel: "fixture" },
            snapshot: { state: "available", authenticated: true, models: [{ id: "fixture", label: "Fixture" }], chatgptPlan: false },
          }],
        });
      }
      if (path === "/api/config") return json({ language: "en" });
      if (path.startsWith("/api/routines")) return json({ routines: [], runs: [] });
      if (path === "/api/webhooks") return json({ webhooks: [], attempts: [] });
      return json({});
    });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    flushSync(() => root.unmount());
    container.remove();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const countMarker = (marker: string) =>
    ["main", "orchid", "cobalt"].map((tid) => (durable[tid] ?? []).filter((m) => m.text?.includes(marker)).length);

  it("blocks send until Orchid loads, routes Enter and button submits only to Orchid then Cobalt, and resists late Main snapshots", async () => {
    const orchidGate = deferred();
    switchGates.set("orchid", orchidGate);
    const orchidTarget: ThreadSelectionTarget = { generation: nextNavigationGeneration(), agentId: "starter", threadId: "orchid", project: "/repo", jobId: "job-1" };
    flushSync(() => root.render(createElement(StoreProvider, null, createElement(Probe), createElement(AgentChat, { agentId: "starter", threadId: "orchid", target: orchidTarget }))));
    FixtureEventSource.current.send({ kind: "hello", resumed: false, cursor: "fixture:0" });
    await vi.waitFor(() => expect(state.hydrated).toBe(true));

    // While Orchid switch is still in flight, Main composer MUST NOT be rendered or enabled.
    expect(container.querySelector("textarea")).toBeNull();
    expect(container.querySelector('[data-switching-thread="orchid"]')).not.toBeNull();
    expect(posted).toHaveLength(0);

    // Resolve Orchid load.
    orchidGate.resolve(json({ bot: makeBot("orchid", durable.orchid) }));
    await vi.waitFor(() => expect(container.querySelector("textarea")).not.toBeNull());
    expect(container.querySelector('[data-bound-thread="orchid"]')).not.toBeNull();

    // Submit via Enter at first permitted moment.
    const textarea = container.querySelector("textarea")!;
    expect(textarea.disabled).toBe(false);
    flushSync(() => restoreComposerDraft("bot:starter:orchid:job:job-1", { text: "Reply only to Orchid 93", attachments: [] }));
    flushSync(() => {
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    await vi.waitFor(() => expect(countMarker("Reply only to Orchid 93")).toEqual([0, 1, 0]));
    expect(posted[0]?.threadId).toBe("orchid");

    // Reconnect delivers a stale Main snapshot; Orchid must remain active.
    snapshotGate = deferred();
    FixtureEventSource.current.send({ kind: "hello", resumed: false, cursor: "fixture:1" });
    await vi.waitFor(() => expect(snapshotCount).toBe(2));
    snapshotGate.resolve(json({ bots: [makeBot("main", durable.main)], groups: [] }));
    await Promise.resolve();
    await Promise.resolve();
    expect(state.bots[0]?.threadId).toBe("orchid");

    // Switch to Cobalt and submit via the Send button (reusing the same mounted StoreProvider, like tab switch away and back).
    const cobaltTarget: ThreadSelectionTarget = { generation: nextNavigationGeneration(), agentId: "starter", threadId: "cobalt", project: "/repo", jobId: "job-2" };
    flushSync(() => root.render(createElement(StoreProvider, null, createElement(Probe), createElement(AgentChat, { agentId: "starter", threadId: "cobalt", target: cobaltTarget }))));
    await vi.waitFor(() => expect(container.querySelector('[data-bound-thread="cobalt"]')).not.toBeNull());
    flushSync(() => restoreComposerDraft("bot:starter:cobalt:job:job-2", { text: "Reply only to Cobalt 81", attachments: [] }));
    const sendBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Send message"]');
    expect(sendBtn).not.toBeNull();
    flushSync(() => sendBtn!.click());
    await vi.waitFor(() => expect(countMarker("Reply only to Cobalt 81")).toEqual([0, 0, 1]));
    expect(posted.at(-1)?.threadId).toBe("cobalt");
  });

  it("blocks rapid double submit, preserves draft until confirmed acceptance, and offers Retry on mismatch or rejection", async () => {
    const target: ThreadSelectionTarget = { generation: nextNavigationGeneration(), agentId: "starter", threadId: "orchid" };
    flushSync(() => root.render(createElement(StoreProvider, null, createElement(Probe), createElement(MountedComposer, { target }))));
    FixtureEventSource.current.send({ kind: "hello", resumed: false, cursor: "fixture:0" });
    await vi.waitFor(() => expect(state.hydrated).toBe(true));

    // Before switching from Main to Orchid, composer is locked (disabled).
    expect(container.querySelector("textarea")!.disabled).toBe(true);

    // Switch to Orchid.
    flushSync(() => dispatch({ type: "switchTask", botId: "starter", threadId: "orchid", generation: target.generation }));
    await vi.waitFor(() => expect(state.bots[0]?.threadId).toBe("orchid"));
    expect(container.querySelector("textarea")!.disabled).toBe(false);

    // Rapid double submit with in-flight gate: draft stays intact until confirmed and only 1 POST fires.
    sendGate = deferred();
    flushSync(() => restoreComposerDraft("bot:starter:orchid", { text: "Double submit guard", attachments: [] }));
    const textarea = container.querySelector("textarea")!;
    flushSync(() => {
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    await vi.waitFor(() => expect(posted).toHaveLength(1));
    expect(textarea.value).toBe("Double submit guard");

    // Confirm acceptance -> draft clears now.
    const acceptedMsg: Message = { id: "m-confirm", at: Date.now(), role: "user", kind: "text", text: "Double submit guard", sendId: posted[0]!.sendId, parentId: null };
    sendGate.resolve(json({ threadId: "orchid", message: acceptedMsg }));
    await vi.waitFor(() => expect(textarea.value).toBe(""));
    expect(posted).toHaveLength(1);

    // Rejected send preserves original draft and shows Retry.
    sendGate = null;
    failNextSend = true;
    flushSync(() => restoreComposerDraft("bot:starter:orchid", { text: "Retry me after reject", attachments: [] }));
    flushSync(() => {
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    await vi.waitFor(() => expect(container.querySelector("[data-composer-mismatch]")).not.toBeNull());
    expect(textarea.value).toBe("Retry me after reject");
    const retryBtn = container.querySelector<HTMLButtonElement>("[data-composer-mismatch] button")!;
    flushSync(() => retryBtn.click());
    await vi.waitFor(() => expect(countMarker("Retry me after reject")).toEqual([0, 1, 0]));
    expect(textarea.value).toBe("");
  });

  it("shows missing-target alert with Retry instead of substituting Main when requested thread returns 404", async () => {
    const target: ThreadSelectionTarget = { generation: nextNavigationGeneration(), agentId: "starter", threadId: "missing" };
    flushSync(() => root.render(createElement(StoreProvider, null, createElement(Probe), createElement(AgentChat, { agentId: "starter", threadId: "missing", target }))));
    FixtureEventSource.current.send({ kind: "hello", resumed: false, cursor: "fixture:0" });
    await vi.waitFor(() => expect(container.querySelector('[data-switch-failed="missing"]')).not.toBeNull());
    expect(container.querySelector("textarea")).toBeNull();
    expect(posted).toHaveLength(0);
  });
});
