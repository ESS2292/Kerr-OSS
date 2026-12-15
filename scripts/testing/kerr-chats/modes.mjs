// Chats council modes e2e (virtual test). Start server.ts, then vite with OMB_PORT=<its port> on 5199, then this with
// PLAYWRIGHT_CORE set. Runs Evidence, Evidence with thin evidence, and Debate from the composer, reloads, checks the
// Debate guard with one model, and stops a run.
const { chromium } = await import(process.env.PLAYWRIGHT_CORE ?? "playwright-core");
const tmp = process.env.TMPDIR ?? "/tmp";
const br = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const p = await br.newPage({ viewport: { width: 1440, height: 1000 } });
p.setDefaultTimeout(20000);
const errors = []; p.on("pageerror", (e) => errors.push(e.message));
const check = (label, ok) => { console.log(`${ok ? "ok  " : "FAIL"} ${label}`); if (!ok) process.exitCode = 1; };
const composer = p.locator(".chats-composer");
const send = p.locator(".chats-composer button.primary");
const mode = (name) => composer.getByRole("button", { name, exact: true }).click();
const last = () => p.locator("article.question").last();
const settled = () => p.waitForFunction(() => !document.querySelector(".chats-composer button.ghost"), null, { timeout: 30000 });

await p.goto("http://127.0.0.1:5199/kerr", { timeout: 120000 }); await p.waitForTimeout(3000);
await p.keyboard.press("Control+3"); await p.waitForTimeout(800);
await p.getByRole("button", { name: "New chat" }).click(); await p.waitForTimeout(500);
check("Consensus is selected by default and no evidence box shows", (await composer.getByRole("button", { name: "Consensus", exact: true }).getAttribute("aria-pressed")) === "true" && (await p.locator(".evidence-editor").count()) === 0);

// Evidence: one cited answer against two that agree with each other without citing anything.
await mode("Evidence");
check("Evidence mode shows the evidence box", (await p.locator(".evidence-editor").count()) === 1);
await composer.getByLabel("Question").fill("Should we turn the cache on?");
check("Send waits for evidence", await send.isDisabled());
await composer.getByLabel("Evidence 1 source").fill("Load test, 2026-12-01");
await composer.getByLabel("Evidence 1", { exact: true }).fill("p95 latency was 840 ms with the cache off and 210 ms with it on.");
await composer.getByRole("button", { name: "+ Add evidence" }).click();
await composer.getByLabel("Evidence 2", { exact: true }).fill("The cache needs 2 GB of RAM per host.");
await send.click();
await last().locator(".answer-card.pinned").waitFor({ timeout: 30000 });
await settled();
const ev = await last().innerText();
check("the run and its stages are labelled", /evidence/i.test(await last().locator(".mode-chip").innerText()) && /answers from the evidence/i.test(ev) && /cross-check of citations/i.test(ev));
check("the cited answer wins over the uncited majority", /Conclusion/.test(ev) && /by Claude/.test(ev) && /p95 latency drops by about 75%/.test(ev));
check("references and unresolved claims are shown", /\[E1\]/.test(await last().locator(".evidence-report").innerText()) && /Claude assumes: The hosts can spare 2 GB/.test(ev));
check("the unsupported answers are named and not eligible", /Not supported by the evidence, so not eligible: GPT, Qwen/.test(ev));
check("no vote ran", !/votes/.test(await last().locator(".answer-card.pinned header").innerText()));
check("the evidence box is cleared after sending, the mode stays", (await composer.getByLabel("Evidence 1", { exact: true }).inputValue()) === "" && (await composer.getByRole("button", { name: "Evidence", exact: true }).getAttribute("aria-pressed")) === "true");
await p.screenshot({ path: `${tmp}/kerr-modes-1-evidence.png`, fullPage: true });

await composer.getByLabel("Question").fill("Thin evidence: how much RAM do the hosts have free?");
await composer.getByLabel("Evidence 1", { exact: true }).fill("The cache needs 2 GB of RAM per host.");
await send.click();
await last().locator(".answer-card.unresolved").waitFor({ timeout: 30000 });
await settled();
check("insufficient evidence gives no conclusion instead of a forced one", /No conclusion/.test(await last().innerText()) && /insufficient/.test(await last().locator(".answer-card.unresolved").innerText()) && (await last().locator(".answer-card.pinned").count()) === 0);

// Debate: three models, so the third judges.
await mode("Debate");
check("Debate hides the evidence box", (await p.locator(".evidence-editor").count()) === 0);
await composer.getByLabel("Question").fill("Should we turn the cache on?");
await send.click();
await last().locator(".synthesis").waitFor({ timeout: 30000 });
await settled();
const db = await last().innerText();
check("debate stages are labelled in order", ["positions", "opening statements", "rebuttals", "synthesis"].every((s) => new RegExp(s, "i").test(db)) && /positions[\s\S]*opening statements[\s\S]*rebuttals[\s\S]*synthesis/i.test(db));
check("two sides open with opposing positions", (await last().locator(".row.side-A").filter({ hasText: "for side A" }).count()) === 1 && (await last().locator(".row.side-B").filter({ hasText: "for side B" }).count()) === 1);
check("each side rebuts", (await last().locator(".row.side-A").filter({ hasText: "STRONGEST OPPOSING ARGUMENT" }).count()) + (await last().locator(".row.side-B").filter({ hasText: "STRONGEST OPPOSING ARGUMENT" }).count()) === 2 || /rebuttal · side A[\s\S]*rebuttal · side B/.test(db));
const syn = await last().locator(".synthesis").innerText();
check("the synthesis shows both sides, agreement and what is unresolved", /Side A · Turn the cache on now/.test(syn) && /Side B · Keep it off/.test(syn) && /Both sides agree/.test(syn) && /Unresolved/.test(syn));
check("a third model judged independently and gave no forced winner", /independent judge/.test(syn) && /None: neither side clearly prevails/.test(syn));
check("no vote in Debate", !/votes/.test(db));
await p.screenshot({ path: `${tmp}/kerr-modes-2-debate.png`, fullPage: true });

// Reload: each question keeps its mode, results and the composer opens in the last mode.
const title = await p.locator(".chats-head h1").innerText();
await p.reload(); await p.waitForTimeout(2500);
await p.keyboard.press("Control+3"); await p.waitForTimeout(800);
await p.locator(".chats-list button").filter({ hasText: title }).first().click(); await p.waitForTimeout(800);
const chips = await p.locator(".mode-chip").allInnerTexts();
check(`modes survive a reload (${chips.join(", ")})`, chips.join(",").toLowerCase() === "evidence,evidence,debate");
check("results survive a reload", (await p.locator(".evidence-report").count()) === 2 && (await p.locator(".synthesis").count()) === 1);
check("the composer reopens in the chat's last mode", (await composer.getByRole("button", { name: "Debate", exact: true }).getAttribute("aria-pressed")) === "true");

// Stop a Debate mid-run.
await composer.getByLabel("Question").fill("Should we turn the cache on, again?");
await send.click();
await p.locator(".chats-composer button.ghost").click({ timeout: 5000 });
await settled();
check("Stop ends a Debate and pins nothing", /Stopped\. Nothing was pinned\./.test(await last().innerText()) && (await last().locator(".synthesis").count()) === 0);

// One model left: Debate explains why it cannot start.
await p.getByRole("button", { name: "New chat" }).click(); await p.waitForTimeout(500);
await p.locator(".seats-toggle").click(); await p.locator(".seats-pop .member-bar").waitFor();
for (let i = 0; i < 2; i++) { await p.locator(".member-x").first().click(); await p.waitForTimeout(400); }
await p.locator(".seats-toggle").click();
await mode("Debate");
await composer.getByLabel("Question").fill("Argue it");
check("with one model, Debate says why and Send stays off", /Debate needs at least 2 models that can answer now; this room has 1/.test(await composer.innerText()) && await send.isDisabled());
const chatId = await p.evaluate(async () => (await (await fetch("/api/kerr/chats")).json()).chats[0].id);
const refused = await p.evaluate(async (id) => { const r = await fetch(`/api/kerr/chats/${id}/ask`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "x", mode: "debate" }) }); return { status: r.status, body: await r.json() }; }, chatId);
check(`the server refuses it too (${refused.status})`, refused.status === 400 && /Debate needs at least 2/.test(refused.body.error));
await p.screenshot({ path: `${tmp}/kerr-modes-3-guard.png` });
check(`no page errors ${JSON.stringify(errors)}`, errors.length === 0);
await br.close();
