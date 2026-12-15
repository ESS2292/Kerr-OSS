import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { deleteChat, newChat, readChat, readDefaultMembers, saveChat, saveDefaultMembers, listChats } from "./chats.ts";

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const dir = () => { const d = mkdtempSync(join(tmpdir(), "kerr-chats-")); roots.push(d); return d; };
const member = { instanceId: "a", model: "m", label: "A", engine: "a", direct: true };

describe("chat storage", () => {
  it("round-trips a chat and lists newest first", () => {
    const d = dir();
    const one = newChat([member], 1000), two = newChat([member], 2000);
    saveChat(d, one); saveChat(d, two);
    expect(readChat(d, one.id, () => false)).toEqual(one);
    expect(listChats(d, () => false).map((c) => c.id)).toEqual([two.id, one.id]);
    one.title = "Renamed"; one.updatedAt = 3000; saveChat(d, one);
    expect(listChats(d, () => false).map((c) => [c.id, c.title])).toEqual([[one.id, "Renamed"], [two.id, "New chat"]]);
    expect(deleteChat(d, one.id)).toBe(true);
    expect(listChats(d, () => false).map((c) => c.id)).toEqual([two.id]);
  });

  it("turns a question left running by a stopped app into interrupted, keeping its posts", () => {
    const d = dir();
    const chat = newChat([member], 1);
    chat.questions.push({ id: "q", text: "?", at: 1, state: "running", step: "discuss1", posts: [{ id: "p1", at: 1, memberKey: "a::m", step: "answer", text: "hi" }], votes: [], out: [] });
    saveChat(d, chat);
    const back = readChat(d, chat.id, () => false)!;
    expect(back.questions[0]).toMatchObject({ state: "interrupted", posts: [{ text: "hi" }] });
    expect(readChat(d, chat.id, () => true)!.questions[0]!.state).toBe("running");
  });

  it("refuses ids that are not chat ids", () => expect(readChat(dir(), "../x", () => false)).toBeNull());

  it("remembers the default members", () => {
    const d = dir();
    expect(readDefaultMembers(d)).toBeNull();
    saveDefaultMembers(d, [member]);
    expect(readDefaultMembers(d)).toEqual([member]);
  });

  it("isolates cached chats from caller mutation and invalidates on external disk edits", () => {
    const d = dir();
    const chat = newChat([member], 1000);
    saveChat(d, chat);
    const first = readChat(d, chat.id, () => false)!;
    first.title = "Mutated in caller";
    expect(readChat(d, chat.id, () => false)!.title).toBe("New chat");
    const external = { ...chat, title: "Updated externally on disk", updatedAt: 5000 };
    writeFileSync(join(d, "kerr", "chats", `${chat.id}.json`), JSON.stringify(external));
    expect(readChat(d, chat.id, () => false)!.title).toBe("Updated externally on disk");
  });
});
