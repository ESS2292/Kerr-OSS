// Agents e2e (virtual test). Start server.ts, then vite with OMB_PORT=<its port> on 5199, then this with PLAYWRIGHT_CORE set.
// Talks to an agent inside the Agents tab: a reply arrives, a Bash call is approved from its card, the panel hides and
// comes back, and a past session opens in the same pane.
const { chromium } = await import(process.env.PLAYWRIGHT_CORE ?? "playwright-core");
import { readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { randomUUID } from "node:crypto";
import { brandSweep } from "./brand-sweep.mjs";
import { join } from "node:path";
const tmp = process.env.TMPDIR ?? "/tmp";
const info = JSON.parse(readFileSync(join(tmp, "kerr-agents-e2e.json"), "utf8"));
const U = info.url;
const api = async (method, path, body) => { const r = await fetch(U + path, { method, headers: { "content-type": "application/json", origin: U }, ...(body ? { body: JSON.stringify(body) } : {}) }); return r.json(); };
await api("PUT", "/api/config", { onboarding: { completedAt: Date.now(), version: 1, reelSeen: true, firstTurnAt: Date.now() } });
const ada = (await api("POST", "/api/bots", { name: "Ada", section: "Engineering", settings: { approvalMode: "ask" } })).bot;
await api("POST", "/api/bots", { name: "Max", section: "Marketing" });

const br = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const p = await br.newPage({ viewport: { width: 1440, height: 900 } });
p.setDefaultTimeout(20000);
const errors = []; p.on("pageerror", (e) => errors.push(e.message));
const check = (label, ok) => { console.log(`${ok ? "ok  " : "FAIL"} ${label}`); if (!ok) process.exitCode = 1; };
const chat = p.locator(".agent-chat");
const brandHits = [];
const sweep = async (where) => { brandHits.push(...await brandSweep(p, where)); };
const send = async (text) => { const box = chat.locator("textarea").first(); await box.click(); await box.fill(text); await p.keyboard.press("Enter"); };

await p.goto("http://127.0.0.1:5199/kerr", { timeout: 120000 }); await p.waitForTimeout(3000);
await p.keyboard.press("Control+2"); await p.locator(".roster .kerr-orb").first().waitFor(); await p.waitForTimeout(600);
check("orbs in the roster", (await p.locator(".roster .kerr-orb").count()) >= 3);
await p.locator(".agent-row").filter({ hasText: "Ada" }).locator(".agent-main").click();
await chat.locator("textarea").first().waitFor();
check("picking an agent shows its conversation and its details", (await p.locator(".agent-stage.with-chat .agent-panel").count()) === 1);
await send("Hello");
await chat.getByText("Hello from your agent. Ready when you are.").first().waitFor();
check("a reply arrives in the Agents tab", true);
await send("Run the check");
// The held turn's permission socket, from the fake engine's dump; ask a Bash card on it as Claude Code would.
let socketPath;
for (let i = 0; i < 80 && !socketPath; i++) {
  await p.waitForTimeout(250);
  try { const d = JSON.parse(readFileSync(join(info.script, "dump.json"), "utf8")); if (JSON.stringify(d.prompt).includes("Run the check")) socketPath = d.mcpConfig?.mcpServers?.ogb?.args?.[1]; } catch { /* not yet */ }
}
check("the held turn has a permission socket", Boolean(socketPath));
const socket = connect(socketPath);
socket.on("error", () => {});
await new Promise((resolve, reject) => { socket.once("connect", resolve); socket.once("error", reject); });
let answered = "";
socket.on("data", (d) => { answered += d; });
socket.write(`${JSON.stringify({ t: "ask", id: randomUUID(), tool: "Bash", input: { command: "rm -rf ./build" } })}\n`);
const allow = chat.getByRole("button", { name: /^(Allow|Approve|Allow once|Yes|Run)/ }).first();
await allow.waitFor({ timeout: 30000 });
await p.screenshot({ path: `${tmp}/kerr-agents-1-approval.png` }); await sweep("kerr-agents-1-approval");
check("the Bash call asks for approval in a card", true);
await allow.click();
for (let i = 0; i < 40 && !answered; i++) await p.waitForTimeout(250);
check(`the card's answer reaches the engine (${answered.trim().slice(0, 80)})`, /allow|true/i.test(answered));
socket.end();
writeFileSync(info.release, "");
await chat.getByText("The check ran and passed.").first().waitFor({ timeout: 30000 });
check("the turn finishes after approval", true);
await p.screenshot({ path: `${tmp}/kerr-agents-2-done.png` }); await sweep("kerr-agents-2-done");
check("chat avatars are Kerr Orbs", (await chat.locator(".kerr-orb").count()) > 0);
await p.getByRole("button", { name: "Hide details" }).click();
check("details hide", (await p.locator(".agent-panel").count()) === 0);
await p.getByRole("button", { name: "Show agent details" }).click();
check("details come back", (await p.locator(".agent-panel").count()) === 1);
await p.locator(".agent-panel").getByRole("button", { name: "New session" }).click();
await p.waitForTimeout(1500);
const tasks = ((await api("GET", `/api/bots/${ada.id}`)).bot?.tasks ?? []).map((t) => t.title);
check(`a new session opens in the pane (${tasks.join(", ")})`, tasks.includes("New session") && (await chat.getByText("Hello from your agent").count()) === 0);
await p.locator(".agent-panel").getByRole("tab", { name: /Sessions/ }).click();
await p.locator(".agent-panel .prow").filter({ hasText: /^(Main|Hello)/ }).first().click();
await chat.getByText("Hello from your agent. Ready when you are.").first().waitFor();
check("a past session opens in the same pane", true);
await p.screenshot({ path: `${tmp}/kerr-agents-3-session.png` }); await sweep("kerr-agents-3-session");
// The chat header's computer button opens the computer panel beside the chat; the header's settings open Kerr's pages.
const header = await p.evaluate(() => [...document.querySelectorAll(".agent-chat header button, .agent-chat [data-chat-head] button")].map((b) => b.getAttribute("aria-label") || b.getAttribute("title") || b.textContent?.trim()).filter(Boolean));
console.log("chat header buttons:", JSON.stringify(header));
const computerBtn = chat.getByRole("button", { name: /computer|screen|desktop/i }).first();
if (await computerBtn.count()) {
  await computerBtn.click(); await p.waitForTimeout(1500);
  await p.screenshot({ path: `${tmp}/kerr-agents-7-computer.png` }); await sweep("computer panel");
  check("the computer button opens its panel beside the chat", (await p.locator(".agent-computer").count()) === 1);
  await computerBtn.click(); await p.waitForTimeout(500);
} else check("the chat header has a computer button", false);
// Settings as Kerr pages: every section opens and renders.
await p.locator(".agent-panel").getByRole("button", { name: "Settings" }).click();
await p.locator(".agent-settings").waitFor();
const names = await p.locator(".settings-nav button:not(.settings-back)").allInnerTexts();
const empty = [];
for (const name of names) {
  await p.locator(".settings-nav button").filter({ hasText: name.trim() }).first().click();
  await p.waitForTimeout(500);
  await sweep(`settings ${name.trim()}`);
  const text = (await p.locator(".settings-body").innerText()).trim();
  if (!text && (await p.locator(".settings-body *").count()) < 3) empty.push(name.trim());
}
await p.locator(".settings-nav button").filter({ hasText: "Soul" }).first().click(); await p.waitForTimeout(500);
await p.screenshot({ path: `${tmp}/kerr-agents-6-settings.png` }); await sweep("kerr-agents-6-settings");
check(`all ${names.length} settings sections render (${names.map((n) => n.trim()).join(", ")})${empty.length ? ` empty: ${empty.join(", ")}` : ""}`, names.length >= 10 && empty.length === 0);
check(`no page errors in settings ${JSON.stringify(errors)}`, errors.length === 0);
await p.getByRole("button", { name: "‹ Conversation" }).click();
check("back to the conversation", (await p.locator(".agent-chat textarea").count()) > 0);

// Inbox and rooms.
await p.locator(".inbox-row").click();
await p.locator(".kerr-inbox").waitFor();
await p.waitForTimeout(800);
await p.screenshot({ path: `${tmp}/kerr-agents-4-inbox.png` }); await sweep("kerr-agents-4-inbox");
check("the inbox opens in the middle", (await p.locator(".kerr-inbox").innerText()).length > 0);
await p.locator(".kerr-inbox").getByText(/^(Main|Hello)$/).first().click();
await p.waitForTimeout(1200);
check("an inbox line opens that agent's conversation here", (await p.locator(".agent-row.on").filter({ hasText: "Ada" }).count()) === 1 && (await p.locator(".kerr-inbox").count()) === 0);
await p.getByRole("button", { name: "New room" }).first().click();
const dialog = p.getByRole("dialog");
await dialog.getByRole("checkbox", { name: /Ada/ }).click();
await dialog.getByRole("checkbox", { name: /Max/ }).click();
await dialog.locator("button").last().click();
await p.locator(".rooms .agent-row").first().waitFor();
await p.waitForTimeout(1200);
check("a new room is listed and open", (await p.locator(".rooms .agent-row.on").count()) === 1);
const roomBox = chat.locator("textarea").first();
await roomBox.click(); await roomBox.fill("Room hello"); await p.keyboard.press("Enter");
await chat.getByText("Hi team, here.").first().waitFor({ timeout: 30000 });
check("a message in the room gets an answer", true);
await p.screenshot({ path: `${tmp}/kerr-agents-5-room.png` }); await sweep("kerr-agents-5-room");
// Agent chats stay in Agents; Code lists them only once promoted (Emilio, 2026-12-01).
await p.keyboard.press("Control+4"); await p.waitForTimeout(1200);
const codeBefore = await p.locator(".projects").innerText();
check("agent chats do not show up as Code sessions or projects", !/Hello/.test(codeBefore) && (await p.locator(".projects .job").count()) === 0);
await p.keyboard.press("Control+2"); await p.waitForTimeout(800);
await p.locator(".roster .agent-row").filter({ hasText: "Ada" }).first().click(); await p.waitForTimeout(800);
await p.locator(".agent-panel").getByRole("button", { name: "Open in Code" }).click();
await p.locator(".projects .job").first().waitFor({ timeout: 10000 });
check("Open in Code promotes the chat: it opens in Code as a session", (await p.getByRole("tab", { name: "Code" }).getAttribute("aria-selected")) === "true" && (await p.locator(".projects .job").count()) === 1);
// Every top-level tab, and the Agents home with nothing picked.
for (const [key, tab] of [["1", "Brain"], ["3", "Chats"], ["4", "Code"], ["2", "Agents"]]) {
  await p.keyboard.press(`Control+${key}`); await p.waitForTimeout(1500); await sweep(`${tab} tab`);
}
// App settings and Connect apps are Kerr pages (the Classic workspace is gone).
await p.getByRole("button", { name: "Kerr settings" }).click(); await p.waitForTimeout(1500);
const settingsPages = await p.locator(".app-settings .settings-nav button").allInnerTexts();
check(`settings pages are Kerr pages, without a MausBot account or billing (${settingsPages.length})`, ["AI", "Devices", "Appearance", "Connect apps"].every((x) => settingsPages.includes(x)) && !settingsPages.some((x) => /^(plan|billing|account)/i.test(x)));
for (const page of ["AI", "Devices", "Appearance", "General"]) {
  await p.locator(".app-settings .settings-nav button").filter({ hasText: new RegExp(`^${page}$`) }).click(); await p.waitForTimeout(1200); await sweep(`settings ${page}`);
}
// Settings › AI opens with Kerr's direct connections: Ollama on this PC and Z.ai's Coding Plan (0.35).
await p.locator(".app-settings .settings-nav button").filter({ hasText: /^AI$/ }).click();
await p.locator("[data-kerr-direct] .direct-card").nth(1).waitFor({ timeout: 8000 });
const direct = await p.locator("[data-kerr-direct]").innerText();
check("Settings › AI has Ollama and Z.ai direct connections (status, Check again, Coding Plan key field)", /Ollama/.test(direct) && /Check again/.test(direct) && /GLM Coding Plan/.test(direct)
  && (await p.getByLabel("Z.ai Coding Plan API key").count()) === 1);
await p.screenshot({ path: `${tmp}/kerr-agents-6-direct.png` }); await sweep("settings AI direct");
check("no Fuel tab; its parts live in Settings › Engines and billing", (await p.getByRole("tab", { name: "Fuel" }).count()) === 0);
await p.locator(".app-settings .settings-nav button").filter({ hasText: "Engines and billing" }).click(); await p.waitForTimeout(800);
const engines = await p.locator("[data-settings-page-body='engines']").innerText();
check("Engines and billing has the per-token switch, GitHub and engine import", /Allow engines billed per token/.test(engines) && /GitHub/.test(engines) && /Import from OpenMausBot/.test(engines));
await sweep("settings Engines and billing");
await p.locator(".app-settings .settings-nav button").filter({ hasText: "Connect apps" }).click();
await p.locator(".kerr-apps-page [data-apps-filter='all']").waitFor();
await p.screenshot({ path: `${tmp}/kerr-agents-6-apps.png` }); await sweep("Connect apps");
await p.locator(".app-settings .settings-nav button").filter({ hasText: "Connect apps" }).focus();
await p.keyboard.press("Shift+Tab");
check("keyboard focus can leave the Connect apps page (no pop-up focus trap)", await p.evaluate(() => Boolean(document.activeElement?.closest(".settings-nav"))));
const askSettings = p.locator(".kerr-apps-page").getByText("Open settings");
if (await askSettings.count()) {
  await askSettings.click(); await p.waitForTimeout(800);
  check("a reused screen asking for settings lands on Kerr's AI page", (await p.locator(".settings-title h2").innerText()) === "AI");
}
await p.keyboard.press("Control+k"); await p.waitForTimeout(300);
check("the command palette has Settings and no Classic workspace", (await p.locator(".palette").innerText()).includes("Settings") && !(await p.locator(".palette").innerText()).includes("Classic"));
await p.keyboard.press("Escape");
check(`no MausBot branding or promos in Kerr's views${brandHits.length ? `: ${JSON.stringify([...new Set(brandHits)].slice(0, 12))}` : ""}`, brandHits.length === 0);
check(`no page errors ${JSON.stringify(errors)}`, errors.length === 0);
await br.close();
