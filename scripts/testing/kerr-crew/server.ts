// Starts a Kerr verification server with git on its PATH and a scripted fake engine for the crew e2e. Prints JSON.
import { closeSync, existsSync, mkdirSync, openSync, symlinkSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { delimiter, dirname, join } from "node:path";
import { launchVerificationServer } from "../../control-omb.ts";
import { waitForExit } from "../../../server/testing/cleanup.ts";

const fixture = await launchVerificationServer();
const { dataDir, url, logPath } = fixture.info;
const gitDir = join(dataDir, "git-only");
mkdirSync(gitDir, { recursive: true });
const git = (process.env.PATH ?? "").split(delimiter).map((d) => join(d, "git")).find((f) => existsSync(f))!;
symlinkSync(git, join(gitDir, "git"));
const script = join(dataDir, "crew-script");
mkdirSync(script, { recursive: true });
const release = join(script, "release");
const split = JSON.stringify({ size: "large", parts: [
  { title: "Add greeting", detail: "Create greet.txt", writer: "WRITER_A", reviewer: "WRITER_B" },
  { title: "Add farewell", detail: "Create bye.txt", writer: "WRITER_B", reviewer: "WRITER_A" },
] });
writeFileSync(join(script, "replies.json"), JSON.stringify({
  "Review one part": "Looks right.\n```json\n{\"verdict\":\"approve\",\"notes\":\"\"}\n```",
  "You lead a coding crew": "Here is the split.\n```json\n" + split + "\n```",
  "You are writing one part": "Done: wrote the file and checked it.",
  "The crew finished": "Summary: two files added.",
}));
writeFileSync(join(script, "calls.json"), JSON.stringify({ "You are writing one part": [{ name: "Bash", input: { command: "true" }, hold: "idle" }] }));
await waitForExit(fixture.child, { signal: "SIGTERM" });
const env: NodeJS.ProcessEnv = {
  HOME: dataDir, USERPROFILE: dataDir, OMB_DATA_DIR: dataDir, XDG_CONFIG_HOME: join(dataDir, ".config"), XDG_CACHE_HOME: join(dataDir, ".cache"),
  XDG_DATA_HOME: join(dataDir, ".local", "share"), TEMP: join(dataDir, "tmp"), TMP: join(dataDir, "tmp"), TMPDIR: join(dataDir, "tmp"),
  OMB_PORT: new URL(url).port, OMB_WEBHOOK_PORT: String(Number(new URL(url).port) + 1), PATH: [dirname(process.execPath), gitDir].join(delimiter),
  OMB_DEV_TRUST_LOCAL_BROWSER: "1", FAKE_CLAUDE_MARKERS_LATEST: "1", FAKE_CLAUDE_MODE: "happy", FAKE_CLAUDE_MARKER_REPLIES: join(script, "replies.json"), FAKE_CLAUDE_TOOL_CALLS_FILE: join(script, "calls.json"), FAKE_CLAUDE_RELEASE: release,
};
const log = openSync(logPath, "a", 0o600);
const child = spawn(process.execPath, ["--experimental-strip-types", new URL("../../../server/index.ts", import.meta.url).pathname], { cwd: new URL("../../..", import.meta.url).pathname, env, stdio: ["ignore", log, log], detached: true });
closeSync(log);
for (let i = 0; i < 80; i++) { try { if ((await fetch(`${url}/api/bots`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 250)); }
writeFileSync(join(process.env.TMPDIR ?? "/tmp", "kerr-crew-e2e.json"), JSON.stringify({ url, dataDir, logPath, pid: child.pid, release, script }));
console.log(JSON.stringify({ url, dataDir, pid: child.pid, release }));
child.unref();
process.exit(0);
