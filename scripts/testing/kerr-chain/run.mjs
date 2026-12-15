// Chain e2e (virtual test): reuses the crew server (scripts/testing/kerr-crew/server.ts) and vite on 5199.
// A coder asks a writer through the session bar; the writer's answer comes back into the coding session, and the
// Agents tab shows the hops with the Chief of Staff and the heads in between.
const { chromium } = await import(process.env.PLAYWRIGHT_CORE ?? "playwright-core");
import { readFileSync } from "node:fs";
import { join } from "node:path";
const info = JSON.parse(readFileSync(join(process.env.TMPDIR ?? "/tmp", "kerr-crew-e2e.json"), "utf8"));
const U = info.url;
const api = async (method, path, body) => { const r = await fetch(U + path, { method, headers: { "content-type": "application/json", origin: U }, ...(body ? { body: JSON.stringify(body) } : {}) }); return r.json(); };
const mk = async (name, section) => (await api("POST", "/api/bots", { name, section })).bot.id;
const coder = await mk("Coder", "Engineering"); const eng = await mk("Eng Head", "Engineering");
const writer = await mk("Writer", "Marketing"); const mkt = await mk("Marketing Head", "Marketing"); const chief = await mk("Chief", "Office");
await api("PATCH", "/api/kerr/org", { chief, heads: { Engineering: eng, Marketing: mkt }, reportsTo: { [coder]: eng, [writer]: mkt, [eng]: chief, [mkt]: chief } });
const task = (await api("POST", `/api/bots/${coder}/tasks`, { title: "Launch page", select: false })).task;

const br = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const p = await br.newPage({ viewport: { width: 1440, height: 900 } });
const errors = []; p.on("pageerror", (e) => errors.push(e.message));
await p.goto("http://127.0.0.1:5199/kerr"); await p.waitForTimeout(2500);
await p.keyboard.press("Control+3"); await p.waitForTimeout(800);
await p.getByText("Launch page").first().click(); await p.waitForTimeout(800);
await p.getByRole("button", { name: "Ask agent" }).click();
await p.getByLabel("Agent").selectOption(writer);
await p.getByLabel("Request").fill("Write the launch headline");
await p.screenshot({ path: (process.env.TMPDIR ?? "/tmp") + "/kerr-chain-1-ask.png" });
await p.locator(".scrim").getByRole("button", { name: "Send", exact: true }).click();
let answered = false;
for (let i = 0; i < 60 && !answered; i++) {
  await new Promise((r) => setTimeout(r, 500));
  const m = await api("GET", `/api/threads/${task.threadId}/messages`);
  answered = JSON.stringify(m).includes("Answer from Writer");
}
console.log("answer delivered into coding session:", answered);
const sidebarHasAsk = await p.locator(".code-side, aside").getByText(/^Ask · /).count();
console.log("Ask thread hidden from Code sidebar:", sidebarHasAsk === 0);
const chain = (await api("GET", "/api/kerr/chain")).chain;
const names = { [coder]: "Coder", [eng]: "Eng Head", [writer]: "Writer", [mkt]: "Marketing Head", [chief]: "Chief" };
console.log("chain:", JSON.stringify(chain.map((c) => [c.kind, c.hops.map((h) => names[h] ?? h).join(">")])));
await p.keyboard.press("Control+2"); await p.waitForTimeout(1200);
await p.screenshot({ path: (process.env.TMPDIR ?? "/tmp") + "/kerr-chain-2-feed.png", fullPage: true });
console.log("feed rows:", await p.locator(".chain-feed li").count());
await p.getByRole("button", { name: /Chief/ }).first().click(); await p.waitForTimeout(800);
console.log("chief informed rows:", await p.locator(".agent-detail .chain-feed li").count());
console.log("errors:", JSON.stringify(errors));
await br.close();
