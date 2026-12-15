// Chats e2e (virtual test): the verification fixture for everything else, and a front server that answers
// /api/kerr/chats* with the real Chats routes and three scripted models. Point vite's OMB_PORT at the printed port.
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchVerificationServer } from "../../control-omb.ts";
import { createKerrChatsRoutes } from "../../../server/routes/kerr-chats.ts";
import type { KerrEngineInstance, KerrEngines } from "../../../server/kerr/engines.ts";
import type { RouteContext } from "../../../server/routes/table.ts";

const fixture = await launchVerificationServer();
const upstream = new URL(fixture.info.url);
const dir = mkdtempSync(join(tmpdir(), "kerr-chats-e2e-"));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const labelOf = (prompt: string, text: string) => [...prompt.matchAll(/Answer ([A-Z]):\n([^\n]*)/g)].find((x) => x[2] === text)?.[1];

/** "tie" in the question makes Claude and GPT vote for each other with Qwen sitting out of the vote. */
const DRIVERS: Record<string, string> = { claude: "claudeAgent", gpt: "codex", qwen: "qwenAgent", kimi: "kimiAgent", droid: "droidAgent" };
const model = (id: string, label: string, delay: number): KerrEngineInstance => ({
  instanceId: id, driverKind: DRIVERS[id] ?? id, displayName: label, enabled: true, models: { default: `${id}-1`, options: [{ id: `${id}-1`, label }, { id: `${id}-2`, label: `${label} Mini` }] },
  generateText: async (prompt) => {
    await wait(delay);
    const tie = /tie/i.test(prompt);
    // Evidence: Claude cites the benchmark; GPT and Qwen agree with each other without citing anything. "thin" questions
    // get everyone reporting the evidence insufficient.
    if (prompt.includes("CONCLUSION: <")) {
      if (/thin evidence/i.test(prompt)) return `CONCLUSION: The evidence does not say how much RAM the hosts have free.\nCLAIMS:\n- The cache needs 2 GB [E2]\nEVIDENCE: insufficient`;
      return id === "claude"
        ? "CONCLUSION: Turn the cache on: p95 latency drops by about 75%.\nCLAIMS:\n- p95 falls from 840 ms to 210 ms [E1]\n- The hosts can spare 2 GB [ASSUMPTION]\nEVIDENCE: sufficient"
        : "CONCLUSION: Keep the cache off; caches cause stale data.\nCLAIMS:\n- Caches cause stale data\nEVIDENCE: sufficient";
    }
    if (prompt.includes("Check each one against the evidence")) {
      return [...prompt.matchAll(/^Answer ([A-Z]):\n(.*)$/gm)].map((x) => `${x[1]}: ${/E1|840/.test(x[2]!) ? "supported" : "unsupported"} - checked against E1`).join("\n") + "\nCONTRADICTIONS: none";
    }
    if (prompt.includes("Name the two strongest opposing positions")) return "POSITION A: Turn the cache on now.\nPOSITION B: Keep it off until the hosts get more RAM.";
    if (prompt.includes("This is the opening statement")) return `${label} for side ${/debating side ([AB])/.exec(prompt)![1]}: 1. ${/debating side A/.test(prompt) ? "p95 drops 75%" : "RAM is tight"}.`;
    if (prompt.includes("This is your rebuttal")) return `STRONGEST OPPOSING ARGUMENT: ${label} grants the other side's best point.\nRESPONSE: ${label} answers it.\nWHAT STILL STANDS: ${label}'s main point.`;
    if (prompt.includes("STRONGEST FOR A: <")) return "STRONGEST FOR A: a 75% latency cut.\nSTRONGEST FOR B: memory headroom is unknown.\nAGREEMENT: both want a stable service.\nUNRESOLVED: how much RAM the hosts can spare.\nVERDICT: none";
    if (prompt.includes("Discussion round")) return `${id === "qwen" && !tie ? "I'd add basil." : "Agreed."}\nFINAL ANSWER:\n${label}'s final: margherita with fresh basil\n${id === "qwen" && !tie ? "STATUS: revise" : "STATUS: agree"}`;
    if (prompt.includes("Pick the best one")) {
      if (tie) return id === "claude" ? (labelOf(prompt, "GPT's final: margherita with fresh basil") ?? "A") : id === "gpt" ? (labelOf(prompt, "Claude's final: margherita with fresh basil") ?? "A") : "none of these";
      return (labelOf(prompt, "Claude's final: margherita with fresh basil") ?? labelOf(prompt, "GPT's final: margherita with fresh basil")) + ") clearest";
    }
    return `${label} says **margherita**\n\n- thin crust\n- a very hot oven`;
  },
});
// Droid also serves a Claude model: one member per seat, so it can take Claude's seat but never sit beside it.
const list = [model("claude", "Claude", 200), model("gpt", "GPT", 400), model("qwen", "Qwen", 600), model("kimi", "Kimi", 100), model("droid", "Droid Claude", 300)];
// Kimi is out of quota for two hours: listed, greyed, never asked.
const kimiBack = Date.now() + 2 * 3_600_000;
const engines: KerrEngines = { instances: () => list, access: () => "subscription", signedIn: () => true, book: () => undefined, outUntil: (id) => (id === "kimi" ? kimiBack : null) };
const chats = createKerrChatsRoutes(dir, () => engines);

const front = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  // Connect Z.ai: the real route stores the key; here the connected plan simply joins the engine list.
  if (url.pathname === "/api/instances/openai-compat" && req.method === "POST") {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw) as { displayName: string; url: string; key: string; models: string[] };
    if (body.url !== "https://api.z.ai/api/coding/paas/v4" || !body.key) { res.writeHead(400); res.end("{}"); return; }
    list.push({ ...model("zai", body.displayName, 150), driverKind: "openai-compat", models: { default: body.models[0]!, options: body.models.map((id) => ({ id, label: id.toUpperCase() })) } });
    res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ instanceId: "zai" }));
    return;
  }
  if (url.pathname.startsWith("/api/kerr/chats")) {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const ctx = { req, res, url, path: url.pathname, method: req.method ?? "GET", auth: { kind: "loopback", scopes: ["admin"] },
      json: (r: typeof res, status: number, body: unknown) => { r.writeHead(status, { "content-type": "application/json" }); r.end(JSON.stringify(body)); },
      readBody: async () => (raw ? JSON.parse(raw) : null) } as unknown as RouteContext;
    await chats(ctx);
    if (!res.writableEnded) { res.writeHead(404); res.end(); }
    return;
  }
  const out = request({ host: upstream.hostname, port: upstream.port, method: req.method, path: req.url, headers: { ...req.headers, host: upstream.host } }, (up) => {
    res.writeHead(up.statusCode ?? 502, up.headers);
    up.pipe(res);
  });
  out.on("error", () => { res.writeHead(502); res.end(); });
  req.pipe(out);
});
front.on("upgrade", (req, socket, head) => {
  const up = connect(Number(upstream.port), upstream.hostname, () => {
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i]!.toLowerCase() === "host" ? upstream.host : req.rawHeaders[i + 1]}`);
    up.write(lines.join("\r\n") + "\r\n\r\n");
    if (head.length) up.write(head);
    up.pipe(socket); socket.pipe(up);
  });
  up.on("error", () => socket.destroy());
  socket.on("error", () => up.destroy());
});
front.listen(0, "127.0.0.1", () => {
  const port = (front.address() as { port: number }).port;
  writeFileSync(join(tmpdir(), "kerr-chats-e2e.json"), JSON.stringify({ port, fixture: fixture.info.url, dataDir: dir }));
  console.log(JSON.stringify({ port, fixture: fixture.info.url }));
});
