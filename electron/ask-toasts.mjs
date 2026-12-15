// Approve from a Windows notification. When an agent asks for permission while Kerr is not in front, the page asks main
// to show a toast with Allow, Deny and Open. The buttons are kerr://ask/<nonce>/<action> links: Windows starts Kerr with
// the link, single-instance hands it to this process, and only a nonce this process minted for that toast, still
// unused and less than 30 minutes old, does anything. A web page cannot guess one, so a link can't approve on its own.
// Risky asks (deleting, pushing, publishing) get no Allow button: those need the hold in the window.
import { randomBytes } from "node:crypto";

const ACTIONS = new Set(["allow", "deny", "open"]);
const LINK = /^kerr:\/\/ask\/([a-f0-9]{32})\/(allow|deny|open)\/?$/i;
const TTL_MS = 30 * 60_000;
const ID = /^[\w.:-]{1,200}$/;
const text = (v, max = 240) => (typeof v === "string" ? v.slice(0, max) : "");
const xml = (s) => s.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]);

/** The toast's XML: title and body, a click opens Kerr there, and the buttons (no Allow on a risky ask). */
export function askToastXml({ title, body, risky }, nonce) {
  const link = (action) => `kerr://ask/${nonce}/${action}`;
  const buttons = [
    ...(risky ? [] : [`<action content="Allow" arguments="${link("allow")}" activationType="protocol"/>`]),
    `<action content="Deny" arguments="${link("deny")}" activationType="protocol"/>`,
    `<action content="Open" arguments="${link("open")}" activationType="protocol"/>`,
  ];
  return `<toast launch="${link("open")}" activationType="protocol" scenario="reminder"><visual><binding template="ToastGeneric"><text>${xml(title)}</text><text>${xml(body)}</text></binding></visual><actions>${buttons.join("")}</actions></toast>`;
}

/** Reads a kerr://ask link; null for anything else. */
export function parseAskLink(value) {
  const m = LINK.exec(typeof value === "string" ? value.trim() : "");
  return m && ACTIONS.has(m[2].toLowerCase()) ? { nonce: m[1].toLowerCase(), action: m[2].toLowerCase() } : null;
}

export function installAskToasts({ ipcMain, Notification, platform, window, reveal, now = Date.now }) {
  const pending = new Map();
  const live = new Map();
  const page = () => { const win = window(); return win && !win.isDestroyed() ? win.webContents : null; };

  ipcMain.handle("kerr-ask:notify", (event, ask) => {
    const contents = page();
    if (!contents || event.sender !== contents || event.senderFrame !== contents.mainFrame) return false;
    if (!ask || typeof ask !== "object" || !Notification.isSupported()) return false;
    const { botId, threadId, requestId } = ask;
    if (![botId, threadId, requestId].every((v) => typeof v === "string" && ID.test(v))) return false;
    const title = text(ask.title) || "An agent needs you";
    const body = text(ask.body, 400);
    const risky = ask.risky === true;
    for (const [key, entry] of pending) if (now() - entry.at > TTL_MS) pending.delete(key);
    const nonce = randomBytes(16).toString("hex");
    pending.set(nonce, { botId, threadId, requestId, risky, at: now() });
    const options = platform === "win32" ? { toastXml: askToastXml({ title, body, risky }, nonce) } : { title, body };
    const note = new Notification(options);
    live.set(nonce, note);
    note.on("click", () => { live.delete(nonce); handle({ nonce, action: "open" }); });
    note.on("close", () => live.delete(nonce));
    note.show();
    return true;
  });

  /** A toast button or click: answer in the page (allow, deny) or just bring Kerr to the ask (open). */
  function handle({ nonce, action }) {
    const entry = pending.get(nonce);
    if (!entry || now() - entry.at > TTL_MS) { pending.delete(nonce); reveal(); return true; }
    pending.delete(nonce);
    live.get(nonce)?.close();
    live.delete(nonce);
    const answer = action === "allow" && entry.risky ? "open" : action;
    if (answer === "open") reveal();
    page()?.send("kerr-ask:act", { botId: entry.botId, threadId: entry.threadId, requestId: entry.requestId, action: answer });
    return true;
  }

  return {
    /** Takes a kerr://ask link from the command line or open-url; true when it was one (handled or stale). */
    fromLink(value) { const link = parseAskLink(value); return link ? handle(link) : false; },
    fromArgs(argv) { for (const value of argv ?? []) { const link = parseAskLink(value); if (link) return handle(link); } return false; },
  };
}
