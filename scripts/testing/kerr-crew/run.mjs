// Crew e2e (virtual test): start `node --experimental-strip-types scripts/testing/kerr-crew/server.ts`, run vite with
// OMB_PORT set to its port on 5199, then `node scripts/testing/kerr-crew/run.mjs` (PLAYWRIGHT_CORE = path to playwright-core).
const { chromium } = await import(process.env.PLAYWRIGHT_CORE ?? "playwright-core");
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const info = JSON.parse(readFileSync(join(process.env.TMPDIR ?? "/tmp", "kerr-crew-e2e.json"), "utf8"));
const U = info.url;
const api = async (method, path, body) => { const r = await fetch(U + path, { method, headers: { "content-type": "application/json", origin: U }, ...(body ? { body: JSON.stringify(body) } : {}) }); return r.json(); };
const mk = async (name) => (await api("POST", "/api/bots", { name, section: "Engineering" })).bot.id;
const a = await mk("Coder A"); const b = await mk("Coder B");
const repo = join(process.env.TMPDIR ?? "/tmp", "kerr-crew-e2e-repo");
rmSync(repo, { recursive: true, force: true }); mkdirSync(repo);
const g = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
g(repo, "init", "-q", "-b", "main"); g(repo, "config", "user.email", "k@k"); g(repo, "config", "user.name", "k");
writeFileSync(join(repo, "README.md"), "demo\n"); g(repo, "add", "."); g(repo, "commit", "-qm", "init");
await api("POST", "/api/kerr/projects", { path: repo });
const rp = join(info.script, "replies.json");
writeFileSync(rp, readFileSync(rp, "utf8").replaceAll("WRITER_A", a).replaceAll("WRITER_B", b));

const br = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const p = await br.newPage({ viewport: { width: 1440, height: 900 } });
const errors = []; p.on("pageerror", (e) => errors.push(e.message));
await p.goto("http://127.0.0.1:5199/kerr"); await p.waitForTimeout(2500);
await p.keyboard.press("Control+3"); await p.waitForTimeout(1000);
await p.locator(".project-row").filter({ hasText: "repo" }).hover(); await p.getByRole("button", { name: "+Team" }).click();
await p.getByLabel(/Coder A/).check(); await p.getByLabel(/Coder B/).check();
await p.getByRole("button", { name: "Save team" }).click(); await p.waitForTimeout(500);
await p.locator(".project-row").filter({ hasText: "repo" }).hover(); await p.getByRole("button", { name: "Crew", exact: true }).click();
await p.getByPlaceholder("What should the crew build or fix?").fill("Add greeting and farewell files");
await p.getByRole("button", { name: "Start crew" }).click();
await p.getByRole("button", { name: "Approve split and start" }).waitFor({ timeout: 60000 });
await p.screenshot({ path: ""+(process.env.TMPDIR ?? "/tmp")+"/kerr-crew-1-split.png" });
await p.getByRole("button", { name: "Approve split and start" }).click();
// Wait until both parts have worktrees, then do the "work" the held writers stand for.
let job;
for (let i = 0; i < 120; i++) {
  job = (await api("GET", "/api/kerr/jobs")).jobs[0];
  if (job.parts.length === 2 && job.parts.every((x) => x.worktree && x.writerThread)) break;
  await new Promise((r) => setTimeout(r, 500));
}
writeFileSync(join(job.parts[0].worktree, "greet.txt"), "hello\n");
writeFileSync(join(job.parts[1].worktree, "bye.txt"), "bye\n");
writeFileSync(info.release, "go");
await p.getByRole("button", { name: "Approve", exact: true }).waitFor({ timeout: 120000 });
await p.screenshot({ path: ""+(process.env.TMPDIR ?? "/tmp")+"/kerr-crew-2-final.png" });
await p.getByRole("button", { name: "Approve", exact: true }).click(); await p.waitForTimeout(1000);
job = (await api("GET", "/api/kerr/jobs")).jobs[0];
console.log("state:", job.state, "parts:", JSON.stringify(job.parts.map((x) => [x.title, x.state, x.writer === a ? "A" : "B", x.reviewer === a ? "A" : "B"])));
console.log("merge branch:", job.mergeBranch, "files:", g(job.mergeWorktree, "ls-files").split("\n").join(","));
console.log("main untouched:", g(repo, "ls-files"));
console.log("log:", job.log.map((l) => l.text).join(" | "));
await p.screenshot({ path: ""+(process.env.TMPDIR ?? "/tmp")+"/kerr-crew-3-done.png" });
console.log("errors:", JSON.stringify(errors));
await br.close();
