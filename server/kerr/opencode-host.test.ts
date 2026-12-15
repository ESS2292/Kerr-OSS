import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createOpenCodeHost, parseServeOutput } from "./opencode-host.ts";

describe("OpenCode engine server", () => {
  it("reads where serve listens and its password", () => {
    expect(parseServeOutput("server listening on http://127.0.0.1:4100\nserver password abc_DEF-123\n")).toEqual({ url: "http://127.0.0.1:4100", password: "abc_DEF-123" });
    expect(parseServeOutput("starting")).toEqual({ url: null, password: null });
  });

  it("starts a private server once and reads its API with the password", async () => {
    // A stand-in `opencode` that serves one JSON route behind basic auth, as `opencode serve` does.
    const data = mkdtempSync(join(tmpdir(), "kerr-oc-host-"));
    const bin = join(data, "tools", "standalone", "opencode", "bin");
    mkdirSync(bin, { recursive: true });
    const script = join(bin, "opencode");
    writeFileSync(script, `#!${process.execPath}
const http = require("node:http");
const port = Number(process.argv[process.argv.indexOf("--port") + 1]);
http.createServer((req, res) => {
  if (req.headers.authorization !== "Basic " + Buffer.from("opencode:pw-1").toString("base64")) { res.writeHead(401); return res.end(); }
  res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ path: req.url }));
}).listen(port, "127.0.0.1", () => { console.log("server listening on http://127.0.0.1:" + port); console.log("server password pw-1"); });
`);
    chmodSync(script, 0o755);
    if (process.platform === "win32") return; // the stand-in is a shebang script
    const host = createOpenCodeHost(data);
    try {
      expect(host.status()).toMatchObject({ running: false, binary: script });
      expect(await host.get<{ path: string }>("/api/mcp?x=1")).toEqual({ path: "/api/mcp?x=1" });
      expect(host.status().running).toBe(true);
      expect(await host.get<{ path: string }>("/api/skill")).toEqual({ path: "/api/skill" });
    } finally { host.stop(); }
  });

  it("says plainly when OpenCode is not installed", async () => {
    const host = createOpenCodeHost(mkdtempSync(join(tmpdir(), "kerr-oc-none-")));
    const saved = process.env.PATH;
    process.env.PATH = "";
    try { await expect(host.get("/api/mcp")).rejects.toThrow(/not installed/); } finally { process.env.PATH = saved; }
  });
});
