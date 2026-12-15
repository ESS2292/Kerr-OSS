// @vitest-environment happy-dom
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatsTab } from "./ChatsTab";
import { getChatDraft, requestResumeChatDraft } from "./chat-drafts";
import { ask, createChat, listChats, loadChat, warmRoom, type Chat } from "./chats-client";

vi.mock("./chats-client", async (original) => ({
  ...await original<typeof import("./chats-client")>(),
  ask: vi.fn(),
  createChat: vi.fn(),
  listChats: vi.fn(),
  loadChat: vi.fn(),
  loadRoom: vi.fn(async () => ({ billing: "allow-metered", members: [], families: [], room: [], generalRoom: [] })),
  warmRoom: vi.fn(async () => undefined),
}));
vi.mock("./Composer", () => ({ MicButton: () => null }));

const member = { instanceId: "test-model", model: "test", label: "Test", engine: "Test", direct: false };
const chat = (id: string, title: string): Chat => ({ id, title, createdAt: 1, updatedAt: 1, members: [member], questions: [] });
const rooms: Record<string, Chat> = { a: chat("a", "Room A"), b: chat("b", "Room B") };
let root: Root | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  window.dispatchEvent(new StorageEvent("storage", { key: null }));
  host = document.createElement("div");
  document.body.append(host);
  vi.mocked(listChats).mockResolvedValue(Object.values(rooms).map(room => ({ ...room, running: false })));
  vi.mocked(loadChat).mockImplementation(async id => rooms[id]!);
  vi.mocked(createChat).mockResolvedValue(chat("created", "New chat"));
  vi.mocked(ask).mockImplementation(async id => ({ questionId: "test-question", chat: rooms[id] }));
});

afterEach(async () => {
  await unmount();
  host.remove();
});

async function mount() {
  root = createRoot(host);
  await act(async () => root!.render(createElement(StrictMode, null, createElement(ChatsTab))));
}

async function unmount() {
  if (root) await act(async () => root!.unmount());
  root = null;
}

function find<T extends Element>(selector: string): T {
  const element = host.querySelector<T>(selector);
  if (!element) throw new Error(`Missing element ${selector}`);
  return element;
}

function button(label: string) {
  const match = [...host.querySelectorAll("button")].find(button => button.textContent?.trim() === label
    || button.querySelector(".chat-row-title")?.textContent === label);
  if (!match) throw new Error(`Missing button ${label}`);
  return match;
}

async function openRoom(title: string) {
  await act(async () => button(title).click());
  expect(find("h1").textContent).toBe(title);
}

function enterText(selector: string, text: string) {
  const field = find<HTMLTextAreaElement>(selector);
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function chooseEvidence() {
  act(() => find<HTMLButtonElement>(".mode-trigger").click());
  const choice = [...host.querySelectorAll<HTMLButtonElement>(".mode-card")].find(card => card.querySelector("strong")?.textContent === "Evidence");
  if (!choice) throw new Error("Missing Evidence mode");
  act(() => choice.click());
}

const question = 'textarea[aria-label="Question"]';
const evidence = 'textarea[aria-label="Evidence 1"]';
const draftValue = (selector = question) => find<HTMLTextAreaElement>(selector).value;

describe("Chats draft isolation", () => {
  it("keeps a separate local question, evidence, and mode for each room and restores them after hibernation", async () => {
    await mount();
    await openRoom("Room A");
    chooseEvidence();
    enterText(question, "Ask room A");
    enterText(evidence, "Only A should see this");
    await openRoom("Room B");
    expect(draftValue()).toBe("");
    expect(host.querySelector(evidence)).toBeNull();
    chooseEvidence();
    enterText(question, "Ask room B");
    enterText(evidence, "Only B should see this");
    await openRoom("Room A");
    expect(draftValue()).toBe("Ask room A");
    expect(draftValue(evidence)).toBe("Only A should see this");
    await unmount();
    requestResumeChatDraft("b");
    vi.mocked(warmRoom).mockClear();
    await mount();
    expect(find("h1").textContent).toBe("Room B");
    expect(draftValue()).toBe("Ask room B");
    expect(draftValue(evidence)).toBe("Only B should see this");
    expect(document.activeElement).toBe(find(question));
    expect(warmRoom).not.toHaveBeenCalled();
    expect(ask).not.toHaveBeenCalled();
  });

  it("sends only the captured room evidence and preserves later edits when a reply arrives after navigation", async () => {
    let accept!: (result: { questionId: string; chat?: Chat }) => void;
    vi.mocked(ask).mockReturnValueOnce(new Promise(resolve => { accept = resolve; }));
    await mount();
    await openRoom("Room A");
    chooseEvidence();
    enterText(question, "First A question");
    enterText(evidence, "First A evidence");
    act(() => find<HTMLButtonElement>('[aria-label="Send"]').click());
    expect(ask).toHaveBeenCalledExactlyOnceWith("a", "First A question", { mode: "evidence", evidence: [{ text: "First A evidence" }] });
    expect(find<HTMLButtonElement>('[aria-label="Send"]').disabled).toBe(true);
    enterText(question, "Next A question");
    await openRoom("Room B");
    enterText(question, "B draft");
    await act(async () => accept({ questionId: "accepted", chat: { ...rooms.a!, updatedAt: 2 } }));
    expect(find("h1").textContent).toBe("Room B");
    expect(draftValue()).toBe("B draft");
    await openRoom("Room A");
    expect(draftValue()).toBe("Next A question");
    expect(draftValue(evidence)).toBe("First A evidence");
    await act(async () => find<HTMLButtonElement>('[aria-label="Send"]').click());
    expect(draftValue()).toBe("");
    expect(getChatDraft("a")).toBeNull();
    expect(getChatDraft("b")?.text).toBe("B draft");
  });

  it("keeps an unsent new-room draft with a created chat if the first send fails", async () => {
    vi.mocked(ask).mockRejectedValueOnce(new Error("Room refused the question"));
    await mount();
    enterText(question, "Retry this draft");
    await act(async () => find<HTMLButtonElement>('[aria-label="Send"]').click());
    expect(find('[role="alert"]').textContent).toBe("Room refused the question");
    expect(draftValue()).toBe("Retry this draft");
    expect(getChatDraft(null)).toBeNull();
    expect(getChatDraft("created")?.text).toBe("Retry this draft");
    vi.mocked(ask).mockResolvedValueOnce({ questionId: "accepted", chat: chat("created", "New chat") });
    await act(async () => find<HTMLButtonElement>('[aria-label="Send"]').click());
    expect(createChat).toHaveBeenCalledTimes(1);
    expect(ask).toHaveBeenLastCalledWith("created", "Retry this draft", { mode: "compare" });
    expect(draftValue()).toBe("");
  });

  it("keeps the final room selected when an earlier room request finishes late", async () => {
    let finish!: (result: Chat) => void;
    vi.mocked(loadChat).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await mount();
    enterText(question, "New room draft");
    act(() => button("Room A").click());
    expect(find<HTMLTextAreaElement>(question).disabled).toBe(true);
    await openRoom("Room B");
    enterText(question, "Room B draft");
    await act(async () => finish(rooms.a!));
    expect(find("h1").textContent).toBe("Room B");
    expect(draftValue()).toBe("Room B draft");
    expect(getChatDraft(null)?.text).toBe("New room draft");
  });
});

it("focuses the room-mode chooser and returns focus after Escape, Done, or selection", async () => {
  await mount();
  const trigger = find<HTMLButtonElement>(".mode-trigger");
  act(() => trigger.click());
  expect(document.activeElement).toBe(button("Done"));
  act(() => trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(trigger);
  act(() => trigger.click());
  act(() => button("Done").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(document.activeElement).toBe(trigger);
  act(() => trigger.click());
  act(() => button("Done").click());
  expect(document.activeElement).toBe(trigger);
  chooseEvidence();
  expect(trigger.textContent).toContain("Evidence");
  expect(document.activeElement).toBe(trigger);
});
