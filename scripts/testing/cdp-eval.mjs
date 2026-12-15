// Evaluates an expression in Kerr's main window over the Chrome DevTools Protocol, for checking a build by hand:
// launch Kerr with --remote-debugging-port=9333, then: node scripts/testing/cdp-eval.mjs "<expression>"
const port = process.env.CDP_PORT ?? "9333";
const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = targets.find((t) => t.type === "page" && !/devtools/.test(t.url) && /127\.0\.0\.1|localhost/.test(t.url)) ?? targets.find((t) => t.type === "page");
if (!page) { console.error("no page target", targets.map((t) => t.url)); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve) => ws.addEventListener("open", resolve, { once: true }));
const reply = new Promise((resolve) => ws.addEventListener("message", (m) => { const d = JSON.parse(m.data); if (d.id === 1) resolve(d); }));
ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: process.argv[2], awaitPromise: true, returnByValue: true } }));
const d = await reply;
console.log(page.url);
console.log(JSON.stringify(d.result?.result?.value ?? d.result, null, 2));
ws.close();
