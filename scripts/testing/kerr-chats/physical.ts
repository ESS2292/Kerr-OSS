// Physical council run on Emilio's PC: Kerr's real council runner with real subscription CLIs and the local model.
// Not Kerr's engine layer (that needs the signed-in window); this proves the council with real models, timing and RAM.
// Run on Windows from the repo root: node scripts/testing/kerr-chats/physical.ts "<question>" <result.json>
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { runQuestion, type CallFn } from "../../../server/kerr/council-run.ts";
import type { ChatMember } from "../../../server/kerr/engines.ts";
import type { Question } from "../../../server/kerr/council.ts";

const HOME = process.env.USERPROFILE ?? "";
const CODEX = `${HOME}\\.kerr\\tools\\npm\\node_modules\\@openai\\codex\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe`;
const GROK = `${HOME}\\.grok\\bin\\grok.exe`;

function run(cmd: string, args: string[], stdin: string, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true, signal });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("error", reject);
    child.on("close", (code) => code === 0 ? resolve(out.trim()) : reject(new Error(`exit ${code}: ${err.slice(-200)}`)));
    child.stdin.end(stdin);
  });
}

const members: ChatMember[] = [
  { instanceId: "codex", model: "default", label: "Codex", engine: "codex", direct: true },
  { instanceId: "grok", model: "default", label: "Grok", engine: "grok", direct: true },
  { instanceId: "ollama", model: "qwen2.5-coder:7b-16k", label: "Local Qwen", engine: "ollama", direct: true },
];

const call: CallFn = async (m, prompt, { signal }) => {
  if (m.instanceId === "codex") return run(CODEX, ["exec", "--skip-git-repo-check", "-"], prompt, signal);
  if (m.instanceId === "grok") return run(GROK, ["-p", prompt], "", signal);
  const r = await fetch("http://127.0.0.1:11434/api/chat", { method: "POST", signal, body: JSON.stringify({ model: m.model, stream: false, messages: [{ role: "user", content: prompt }] }) });
  return ((await r.json()) as { message?: { content?: string } }).message?.content ?? "";
};

const text = process.argv[2];
if (!text) throw new Error("usage: physical.ts \"<question>\" <result.json>");
const started = Date.now();
const marks: Record<string, number> = {};
const question: Question = { id: "q1", text, at: started, state: "running", step: "answer", posts: [], votes: [], out: [] };
const done = await runQuestion({
  members, history: [], question, call, signal: new AbortController().signal,
  save: (q) => {
    if (q.posts.length && !marks.firstPost) marks.firstPost = Date.now() - started;
    if (!marks[q.step]) marks[q.step] = Date.now() - started;
  },
});
marks.end = Date.now() - started;
const out = { marks, state: done.state, outcome: done.outcome, out: done.out, votes: done.votes, posts: done.posts.map((p) => ({ m: p.memberKey, step: p.step, at: p.at - started, failed: p.failed, status: p.status, text: p.text.slice(0, 400) })) };
writeFileSync(process.argv[3] ?? "physical-result.json", JSON.stringify(out, null, 2));
console.log(JSON.stringify({ marks, state: done.state, outcome: done.outcome, out: done.out }));
