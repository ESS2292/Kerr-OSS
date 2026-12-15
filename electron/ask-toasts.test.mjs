import { describe, expect, it, vi } from "vitest";
import { askToastXml, installAskToasts, parseAskLink } from "./ask-toasts.mjs";

const NONCE = "0123456789abcdef0123456789abcdef";

function setup() {
  const handlers = {};
  const sent = [];
  const contents = { mainFrame: {}, send: (channel, payload) => sent.push([channel, payload]) };
  const notes = [];
  class Note { constructor(o) { this.o = o; this.on = vi.fn(); this.show = vi.fn(); this.close = vi.fn(); notes.push(this); } static isSupported() { return true; } }
  const reveal = vi.fn();
  const toasts = installAskToasts({ ipcMain: { handle: (c, h) => { handlers[c] = h; } }, Notification: Note, platform: "win32", window: () => ({ isDestroyed: () => false, webContents: contents }), reveal });
  const notify = (ask) => handlers["kerr-ask:notify"]({ sender: contents, senderFrame: contents.mainFrame }, ask);
  return { toasts, notify, notes, sent, reveal, contents, handlers };
}
const nonceOf = (note) => /kerr:\/\/ask\/([a-f0-9]{32})\//.exec(note.o.toastXml)[1];

describe("approve from a notification", () => {
  it("reads only well-formed ask links", () => {
    expect(parseAskLink(`kerr://ask/${NONCE}/allow`)).toEqual({ nonce: NONCE, action: "allow" });
    expect(parseAskLink(`kerr://ask/${NONCE}/delete`)).toBeNull();
    expect(parseAskLink("kerr://app/x")).toBeNull();
  });

  it("builds a toast with Allow only for safe asks, and escapes text", () => {
    expect(askToastXml({ title: "Allow Bash?", body: "pnpm <test>", risky: false }, NONCE)).toContain(`kerr://ask/${NONCE}/allow`);
    const risky = askToastXml({ title: "t", body: "rm -rf", risky: true }, NONCE);
    expect(risky).not.toContain("/allow");
    expect(risky).toContain("/deny");
    expect(askToastXml({ title: "a", body: "<b>&", risky: false }, NONCE)).toContain("&lt;b&gt;&amp;");
  });

  it("answers in the page once per toast, and never from a stranger's link", async () => {
    const { toasts, notify, notes, sent } = setup();
    expect(await notify({ botId: "b", threadId: "t", requestId: "r", title: "Allow Bash?", body: "pnpm test" })).toBe(true);
    const nonce = nonceOf(notes[0]);
    expect(toasts.fromArgs(["Kerr.exe", `kerr://ask/${nonce}/allow`])).toBe(true);
    expect(sent).toEqual([["kerr-ask:act", { botId: "b", threadId: "t", requestId: "r", action: "allow" }]]);
    toasts.fromLink(`kerr://ask/${nonce}/allow`);
    toasts.fromLink(`kerr://ask/${NONCE}/allow`);
    expect(sent).toHaveLength(1);
  });

  it("turns Allow on a risky ask into Open", async () => {
    const { toasts, notify, notes, sent, reveal } = setup();
    await notify({ botId: "b", threadId: "t", requestId: "r", title: "Allow Bash?", body: "git push", risky: true });
    toasts.fromLink(`kerr://ask/${nonceOf(notes[0])}/allow`);
    expect(sent[0][1].action).toBe("open");
    expect(reveal).toHaveBeenCalled();
  });

  it("refuses asks from anything but the window's own page", async () => {
    const { handlers } = setup();
    expect(await handlers["kerr-ask:notify"]({ sender: {}, senderFrame: {} }, { botId: "b", threadId: "t", requestId: "r" })).toBe(false);
  });
});
