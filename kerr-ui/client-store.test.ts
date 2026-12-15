import { afterEach, describe, expect, it, vi } from "vitest";
import { mergeRows, shareUnchanged, turnCount, type Row } from "./client";

const text = (id: string, at: number): Row => ({ kind: "agent", id, at, text: id });

describe("mergeRows", () => {
  it("appends a newer row and keeps the order by time", () => {
    const rows = [text("a", 1), text("b", 3)];
    expect(mergeRows(rows, [text("c", 4)]).map((r) => r.id)).toEqual(["a", "b", "c"]);
    expect(mergeRows(rows, [text("x", 2)]).map((r) => r.id)).toEqual(["a", "x", "b"]);
  });

  it("puts an equal time after the rows already there, as a stable sort did", () => {
    expect(mergeRows([text("a", 1), text("b", 1)], [text("c", 1)]).map((r) => r.id)).toEqual(["a", "b", "c"]);
  });

  it("returns the same list for a row it already has", () => {
    const rows = [text("a", 1)];
    expect(mergeRows(rows, [text("a", 1)])).toBe(rows);
    expect(mergeRows(rows, [text("a", 1), text("a", 1)])).toBe(rows);
  });

  it("merges a page of rows by time", () => {
    expect(mergeRows([text("b", 2)], [text("c", 3), text("a", 1), text("b", 2)]).map((r) => r.id)).toEqual(["a", "b", "c"]);
  });
});

describe("shareUnchanged", () => {
  it("keeps the previous list when nothing changed", () => {
    const before = [{ id: "a", n: 1 }, { id: "b", n: 2 }];
    expect(shareUnchanged(before, [{ id: "a", n: 1 }, { id: "b", n: 2 }], (x) => x.id)).toBe(before);
  });

  it("keeps each unchanged item and takes the changed one", () => {
    const before = [{ id: "a", n: 1 }, { id: "b", n: 2 }];
    const after = shareUnchanged(before, [{ id: "a", n: 1 }, { id: "b", n: 3 }], (x) => x.id);
    expect(after).not.toBe(before);
    expect(after[0]).toBe(before[0]);
    expect(after[1]).toEqual({ id: "b", n: 3 });
  });

  it("gives a new list when the order changes", () => {
    const before = [{ id: "a" }, { id: "b" }];
    const after = shareUnchanged(before, [{ id: "b" }, { id: "a" }], (x) => x.id);
    expect(after).not.toBe(before);
    expect(after[0]).toBe(before[1]);
  });
});

describe("turnCount", () => {
  it("counts finished turns", () => {
    const rows: Row[] = [text("a", 1), { kind: "turn", id: "t1", at: 2, ok: true }, { kind: "turn", id: "t2", at: 3, ok: false }];
    expect(turnCount(rows)).toBe(2);
    expect(turnCount(undefined)).toBe(0);
  });
});

describe("refresh", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

  const bots = { bots: [{ id: "b1", name: "Bot", tasks: [{ threadId: "t1", title: "One" }] }] };

  it("keeps the thread's confirmed permission across a refusal and uses the acknowledged thread on success", async () => {
    const bot = { ...bots.bots[0], approvalMode: "full", tasks: [{ threadId: "t1", approvalMode: "ask" }, { threadId: "t2" }] };
    const confirmed = { threadId: "t1", approvalMode: "edits" };
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(Response.json({ bots: [bot] }))
      .mockResolvedValueOnce(Response.json({ error: "Unsupported by this engine" }, { status: 400 }))
      .mockResolvedValueOnce(Response.json({ task: confirmed, bot: { ...bot, tasks: [confirmed, bot.tasks[1]] } })));
    const client = await import("./client");
    await client.refresh();
    const mode = (id: string) => client.rosterNow().sessions.find(s => s.threadId === id)?.approvalMode;
    expect(mode("t1")).toBe("ask");
    expect(mode("t2")).toBe("full");
    await expect(client.setSessionApproval("b1", "t1", "edits")).rejects.toThrow("Unsupported");
    expect(mode("t1")).toBe("ask");
    await client.setSessionApproval("b1", "t1", "edits");
    expect(mode("t1")).toBe("edits");
    expect(mode("t2")).toBe("full");
  });

  it("asks for a bounded page of messages per bot", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify(bots)));
    vi.stubGlobal("fetch", fetch);
    const client = await import("./client");
    await client.refresh();
    expect(String((fetch.mock.calls[0] as unknown[])[0])).toMatch(/^\/api\/bots\?messages=\d+$/);
  });

  it("runs one read at a time and one follow-up for calls made meanwhile", async () => {
    let release!: () => void;
    const fetch = vi.fn(async () => {
      if (fetch.mock.calls.length === 1) await new Promise<void>((r) => { release = r; });
      return new Response(JSON.stringify(bots));
    });
    vi.stubGlobal("fetch", fetch);
    const client = await import("./client");
    const first = client.refresh();
    const second = client.refresh();
    const third = client.refresh();
    expect(second).toBe(third);
    await Promise.resolve();
    expect(fetch).toHaveBeenCalledTimes(1);
    release();
    await Promise.all([first, second, third]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe("pushed frames", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); vi.useRealTimers(); });

  const task = (threadId: string, extra: Record<string, unknown> = {}) => ({ threadId, title: threadId, updatedAt: 1, ...extra });
  const botA = { id: "a", name: "A", threadId: "a1", messages: [{ id: "m1", kind: "text", text: "hello" }], tasks: [task("a1"), task("a2")] };
  const botB = { id: "b", name: "B", threadId: "b1", messages: [], tasks: [task("b1")] };

  async function connected() {
    vi.useFakeTimers();
    const fetch = vi.fn(async () => new Response(JSON.stringify({ bots: [botA, botB] })));
    vi.stubGlobal("fetch", fetch);
    type Stream = { url: string; onopen?: () => void; onmessage?: (e: { data: string }) => void; onerror?: () => void; close(): void };
    const streams: Stream[] = [];
    vi.stubGlobal("EventSource", class { url: string; onopen?: () => void; onmessage?: (e: { data: string }) => void; onerror?: () => void; constructor(url: string) { this.url = url; streams.push(this); } close() {} });
    const client = await import("./client");
    client.connect();
    await vi.waitFor(() => expect(client.rosterNow().sessions).toHaveLength(3));
    const stream = streams[0]!;
    const push = (frame: object) => stream.onmessage!({ data: JSON.stringify(frame) });
    return { client, fetch, stream, push };
  }

  it("opts into session-only frames and no live screens", async () => {
    const { stream } = await connected();
    expect(stream.url).toBe("/api/events?frames=thread&screens=off");
  });

  it("applies a one-session frame without dropping the agent's other sessions or refetching", async () => {
    const { client, fetch, push } = await connected();
    const other = client.rosterNow().sessions.find((s) => s.threadId === "a2");
    push({ kind: "bot", bot: { ...botA, messages: undefined, tasks: [task("a1", { busy: true, updatedAt: 5 })] }, tasksPartial: true });
    const { sessions, profiles } = client.rosterNow();
    expect(sessions.map((s) => s.threadId).sort()).toEqual(["a1", "a2", "b1"]);
    expect(sessions[0]).toMatchObject({ threadId: "a1", state: "running" });
    expect(sessions.find((s) => s.threadId === "a2")).toBe(other);
    expect(profiles.find((p) => p.id === "a")?.preview).toBe("hello");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("replaces all of an agent's sessions from a whole frame, and drops archived ones", async () => {
    const { client, push } = await connected();
    push({ kind: "bot", bot: { ...botA, tasks: [task("a1", { archivedAt: 9 }), task("a3")] } });
    expect(client.rosterNow().sessions.map((s) => s.threadId).sort()).toEqual(["a3", "b1"]);
  });

  it("asks for attention when a pushed session waits on you", async () => {
    const { client, push } = await connected();
    push({ kind: "bot", bot: { ...botB, tasks: [task("b1", { activity: "asking" })] }, tasksPartial: true });
    expect(client.rosterNow().attention).toBe(1);
    expect(client.rosterNow().sessions[0]?.threadId).toBe("b1");
  });

  it("removes a deleted or hidden agent and follows the server's order", async () => {
    const { client, push } = await connected();
    push({ kind: "bots.order", botIds: ["b", "a"] });
    expect(client.rosterNow().profiles.map((p) => p.id)).toEqual(["b", "a"]);
    push({ kind: "bot.deleted", botId: "b" });
    expect(client.rosterNow().profiles.map((p) => p.id)).toEqual(["a"]);
    push({ kind: "bot", bot: { ...botA, hidden: true } });
    expect(client.rosterNow().profiles).toEqual([]);
    expect(client.rosterNow().sessions).toEqual([]);
  });

  it("keeps the preview current from pushed messages in the preview thread only", async () => {
    const { client, push } = await connected();
    const preview = () => client.rosterNow().profiles.find((p) => p.id === "a")?.preview;
    push({ kind: "message", threadId: "a2", message: { id: "x", at: 2, role: "bot", kind: "text", text: "elsewhere" } });
    expect(preview()).toBe("hello");
    push({ kind: "message", threadId: "a1", message: { id: "m2", at: 3, role: "bot", kind: "text", text: "  new\n line " } });
    expect(preview()).toBe(" new line ");
    push({ kind: "message.patch", threadId: "a1", message: { id: "m1", at: 1, role: "bot", kind: "text", text: "old edit" } });
    expect(preview()).toBe(" new line ");
    push({ kind: "message.patch", threadId: "a1", message: { id: "m2", at: 3, role: "bot", kind: "text", text: "final" } });
    expect(preview()).toBe("final");
  });

  it("reads the whole roster again after a reconnect, and on a slow safety interval after pushes", async () => {
    const { fetch, stream, push } = await connected();
    stream.onopen!();
    expect(fetch).toHaveBeenCalledTimes(1);
    stream.onopen!();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    push({ kind: "bot", bot: botA });
    push({ kind: "bot", bot: botA });
    await vi.advanceTimersByTimeAsync(14_000);
    expect(fetch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("evicts failed projectFiles reads so the next call retries, and memoizes latestTodos per row list", async () => {
    const fetch = vi.fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(new Response(JSON.stringify({ files: ["src/a.ts"] })));
    vi.stubGlobal("fetch", fetch);
    const client = await import("./client");
    expect(await client.projectFiles("/repo-retry")).toEqual([]);
    expect(await client.projectFiles("/repo-retry")).toEqual(["src/a.ts"]);
    expect(fetch).toHaveBeenCalledTimes(2);
    const rows: Row[] = [{ kind: "tool", id: "t1", at: 1, tool: { id: "t1", title: "TodoWrite", summary: "", input: JSON.stringify({ todos: [{ content: "Ship", status: "in_progress" }] }), done: true } }];
    const first = client.latestTodos(rows);
    expect(first).toEqual([{ content: "Ship", status: "in_progress" }]);
    expect(client.latestTodos(rows)).toBe(first);
  });

  it("caps warm transcripts LRU while protecting the active, running, and needs-you threads", async () => {
    const tasks = Array.from({ length: 28 }, (_, i) => task(`t-${i}`, i === 0 ? { busy: true } : i === 1 ? { activity: "asking" } : {}));
    const fetch = vi.fn(async (input: string) => {
      if (String(input).startsWith("/api/bots")) return new Response(JSON.stringify({ bots: [{ id: "a", name: "A", tasks }] }));
      return new Response(JSON.stringify({ messages: [{ id: `m-${input}`, at: 1, role: "bot", kind: "text", text: "ok" }] }));
    });
    vi.stubGlobal("fetch", fetch);
    const client = await import("./client");
    await client.refresh();
    client.setActiveThread("t-2");
    for (let i = 0; i < 28; i++) await client.openSession(`t-${i}`);
    // Running (t-0), needs-you (t-1), and pinned active (t-2) must survive LRU eviction.
    expect(client.rowsOf("t-0")).toBeDefined();
    expect(client.rowsOf("t-1")).toBeDefined();
    expect(client.rowsOf("t-2")).toBeDefined();
    // Coldest unprotected idle threads (t-3..t-6) are evicted to stay within MAX_WARM_THREADS.
    expect(client.rowsOf("t-3")).toBeUndefined();
    expect(client.rowsOf("t-27")).toBeDefined();
  });

  it("retries transient 503 responses once on idempotent GET requests", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: "busy" }), { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ files: ["ok.ts"] })));
    vi.stubGlobal("fetch", fetch);
    const client = await import("./client");
    expect(await client.projectFiles("/repo-503")).toEqual(["ok.ts"]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("caches saved drafts in RAM so repeated hasSavedDraft checks do not re-read localStorage", async () => {
    const bag = new Map<string, string>();
    const getItem = vi.fn((k: string) => bag.get(k) ?? null);
    const setItem = vi.fn((k: string, v: string) => { bag.set(k, v); });
    vi.stubGlobal("localStorage", { getItem, setItem, removeItem: (k: string) => bag.delete(k), clear: () => bag.clear(), key: () => null, length: 0 });
    const drafts = await import("./drafts");
    drafts.resetSavedDraftCache();
    drafts.saveSavedDraft("th-1", "hello world");
    getItem.mockClear();
    for (let i = 0; i < 20; i++) expect(drafts.hasSavedDraft("th-1")).toBe(true);
    expect(drafts.loadSavedDraft("th-1")).toBe("hello world");
    expect(getItem).not.toHaveBeenCalled();
  });

  it("debounces thread presence pings and deduplicates optimistic user echoes against SSE", async () => {
    const { client, fetch, push } = await connected();
    fetch.mockClear();

    client.reportThreadPresence("a1", false);
    client.reportThreadPresence("a1", false);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenLastCalledWith("/api/presence/active", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ source: "desktop", threadId: "a1", typing: false }),
    }));

    client.reportThreadPresence("a1", true);
    client.reportThreadPresence("a1", true);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenLastCalledWith("/api/presence/active", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ source: "desktop", threadId: "a1", typing: true }),
    }));

    // Optimistic send renders user text & running state immediately, then dedupes when SSE message arrives.
    const sendPromise = client.send("a", "a1", "hello fast");
    expect(client.rowsOf("a1")?.map((r) => (r.kind === "user" ? r.text : null))).toEqual(["hello fast"]);
    expect(client.rosterNow().sessions.find((s) => s.threadId === "a1")?.state).toBe("running");
    await sendPromise;

    push({ kind: "message", threadId: "a1", message: { id: "srv-1", at: Date.now(), role: "user", kind: "text", text: "hello fast" } });
    const rows = client.rowsOf("a1") ?? [];
    expect(rows.filter((r) => r.kind === "user")).toHaveLength(1);
    expect(rows[0]?.id).toBe("srv-1");
  });

  it("rolls back optimistic echo if send fails", async () => {
    const { client, fetch } = await connected();
    fetch.mockRejectedValueOnce(new Error("offline"));
    await expect(client.send("a", "a1", "will fail")).rejects.toThrow("offline");
    expect(client.rowsOf("a1") ?? []).toEqual([]);
    expect(client.rosterNow().sessions.find((s) => s.threadId === "a1")?.state).toBe("idle");
  });

  it("caches loadModels for 30 s with in-flight dedupe and applies optimistic switchModel with rollback", async () => {
    const { client, fetch } = await connected();
    fetch.mockReset();
    fetch.mockResolvedValue(new Response(JSON.stringify({
      instances: [{ instanceId: "claude", displayName: "Claude", enabled: true, models: { options: [{ id: "sonnet" }] } }],
    })));
    const [m1, m2] = await Promise.all([client.loadModels(), client.loadModels()]);
    expect(m1).toHaveLength(1);
    expect(m2).toBe(m1);
    expect(fetch).toHaveBeenCalledTimes(1);
    const m3 = await client.loadModels();
    expect(m3).toBe(m1);
    expect(fetch).toHaveBeenCalledTimes(1);

    // Optimistic switchModel patches session.model immediately and rolls back on failure.
    fetch.mockRejectedValueOnce(new Error("denied"));
    await expect(client.switchModel("a", "a1", { instanceId: "claude", model: "opus" })).rejects.toThrow("denied");
    expect(client.rosterNow().sessions.find((s) => s.threadId === "a1")?.model).toBeNull();
  });
});
