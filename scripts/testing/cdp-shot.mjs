// Screenshots Kerr's main window over the Chrome DevTools Protocol (works while the screen is locked), optionally after
// running an expression: node scripts/testing/cdp-shot.mjs out.png ["<expression>"] [waitMs]
import { writeFileSync } from "node:fs";
const port = process.env.CDP_PORT ?? "9333";
const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = targets.find((t) => t.type === "page" && /127\.0\.0\.1|localhost/.test(t.url));
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0;
const call = (method, params = {}) => new Promise((resolve) => {
  const mine = ++id;
  const on = (m) => { const d = JSON.parse(m.data); if (d.id === mine) { ws.removeEventListener("message", on); resolve(d.result); } };
  ws.addEventListener("message", on);
  ws.send(JSON.stringify({ id: mine, method, params }));
});
if (process.argv[3]) {
  const r = await call("Runtime.evaluate", { expression: process.argv[3], awaitPromise: true, returnByValue: true });
  console.log(JSON.stringify(r?.result?.value ?? r?.exceptionDetails ?? null));
}
await new Promise((r) => setTimeout(r, Number(process.argv[4] ?? 900)));
const shot = await call("Page.captureScreenshot", { format: "png" });
writeFileSync(process.argv[2], Buffer.from(shot.data, "base64"));
console.log("saved", process.argv[2]);
ws.close();
