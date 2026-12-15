import { describe, expect, it } from "vitest";
import { defaultRoom, oneSeatEach, seatChoices, seatOf, type SeatCandidate } from "./seats.ts";

const c = (instanceId: string, driver: string, model: string, access: SeatCandidate["access"] = "subscription", extra: Partial<SeatCandidate> = {}): SeatCandidate =>
  ({ instanceId, driver, model, label: model, engine: instanceId, direct: false, access, ...extra });

// What Emilio's PC offers (2026-11-30), trimmed.
const pc: SeatCandidate[] = [
  c("museCode", "museCode", "muse-spark-1.3"), c("museCode", "museCode", "muse-wonder-1.0"), c("cursor", "cursorAgent", "muse-wonder-1.0"),
  c("meta", "meta", "muse-wonder-1.0", "api"),
  c("chatgpt", "codex", "gpt-6.2-sol"), c("chatgpt", "codex", "gpt-6.2-astra"), c("codex", "codex", "gpt-6.2-astra+priority"),
  c("claude", "claudeAgent", "claude-opus-5-5"), c("claude", "claudeAgent", "claude-fable-5-2"), c("claudeApi", "claudeAgent", "claude-fable-5-2", "api"),
  c("cursor", "cursorAgent", "claude-fable-5-2"),
  c("githubCopilot", "copilotAgent", "auto"),
  c("antigravity", "antigravityAgent", "gemini-4-neon"), c("antigravity", "antigravityAgent", "gemini-4-carbon"), c("antigravity", "antigravityAgent", "claude-opus-5-5"),
  c("grok", "grokAgent", "grok-4.6"), c("grok", "grokAgent", "grok-4.7"), c("xaiApi", "grok", "grok-4.7", "api"),
  c("qwen", "qwenAgent", "qwen3.8-max(qwen-subscription)", "custom"), c("qwen", "qwenAgent", "qwen4-max(qwen-subscription)", "custom"),
  c("kimi", "kimiAgent", "kimi-code/k3"), c("kimi", "kimiAgent", "kimi-code/k3.1-pro"), c("kimi", "kimiAgent", "kimi-code/k3.1-pro-highspeed"),
  c("cursor", "cursorAgent", "glm-5p3"), c("mistralVibe", "mistralVibeAgent", "zai-glm-5-3"),
  c("openai-compat-z1", "openai-compat", "glm-5.3-flash", "subscription", { engine: "Z.ai (GLM Coding Plan)" }),
  c("openai-compat-z1", "openai-compat", "glm-5.3", "subscription", { engine: "Z.ai (GLM Coding Plan)" }),
  c("codex", "codex", "ollama::qwen3-8b-local:latest", "subscription", { label: "qwen3-8b-local:latest (Ollama)" }),
  c("codex", "codex", "ollama::qwen2.5-coder:7b-16k", "subscription", { label: "qwen2.5-coder:7b-16k (Ollama)" }),
  c("codex", "codex", "ollama::byczech/glm-4.7-flash-16G-UD-IQ3_XSS:30b", "subscription", { label: "glm-4.7-flash (Ollama)" }),
  c("qwen", "qwenAgent", "qwen2.5-coder:7b-16k(openai)", "custom", { label: "qwen2.5-coder:7b-16k (Ollama)" }),
  c("mistralVibe", "mistralVibeAgent", "mistral-medium-3.5"), c("devin", "devinAgent", "agent-default"),
];

describe("Chats seats (Emilio, 2026-11-30)", () => {
  it("seats Meta, ChatGPT, Claude, GitHub, Gemini, Grok, Qwen, Kimi Code, GLM through Z.ai and a local model, each on its highest model", () => {
    expect(defaultRoom(pc).map((m) => `${seatOf(m)} ${m.instanceId} ${m.model}`)).toEqual([
      "meta museCode muse-wonder-1.0",
      "chatgpt chatgpt gpt-6.2-astra",
      "claude claude claude-fable-5-2",
      "github githubCopilot auto",
      "gemini antigravity gemini-4-carbon",
      "grok grok grok-4.7",
      "qwen qwen qwen4-max(qwen-subscription)",
      "kimi kimi kimi-code/k3.1-pro",
      "glm openai-compat-z1 glm-5.3",
      "local codex ollama::qwen3-8b-local:latest",
    ]);
  });

  it("never seats a per-token engine by default, and skips a seat whose own service is missing instead of borrowing another", () => {
    const room = defaultRoom(pc.filter((m) => !["museCode", "openai-compat-z1", "qwen", "githubCopilot"].includes(m.instanceId)));
    const seats = room.map((m) => `${seatOf(m)} ${m.instanceId}`);
    expect(seats).toContain("meta cursor");
    expect(seats.some((s) => s.startsWith("glm") || s.startsWith("qwen") || s.startsWith("github"))).toBe(false);
    expect(room.every((m) => m.access !== "api")).toBe(true);
  });

  it("lists every seat's models for switching, highest first, other engines' models of the family after, per-token ones marked", () => {
    const seats = seatChoices(pc);
    expect(seats.map((s) => s.id)).toEqual(["meta", "chatgpt", "claude", "github", "gemini", "grok", "qwen", "kimi", "glm", "local"]);
    const glm = seats.find((s) => s.id === "glm")!;
    expect(glm.label).toBe("GLM (Z.ai)");
    expect(glm.options.map((o) => o.model)).toEqual(["glm-5.3", "glm-5.3-flash", "glm-5p3", "zai-glm-5-3"]);
    const claude = seats.find((s) => s.id === "claude")!;
    expect(claude.options.map((o) => `${o.instanceId} ${o.model} ${o.paid}`)).toEqual([
      "claude claude-fable-5-2 false", "claude claude-opus-5-5 false", "cursor claude-fable-5-2 false", "antigravity claude-opus-5-5 false", "claudeApi claude-fable-5-2 true",
    ]);
    expect(seats.find((s) => s.id === "local")!.options.map((o) => o.model)).toEqual([
      "ollama::qwen3-8b-local:latest", "ollama::byczech/glm-4.7-flash-16G-UD-IQ3_XSS:30b", "ollama::qwen2.5-coder:7b-16k", "qwen2.5-coder:7b-16k(openai)",
    ]);
  });

  it("seats Kerr's direct Ollama connection first in Local, ahead of the same model through an agent CLI (0.35)", () => {
    const direct = [c("ollama1", "openai-compat", "qwen3-8b-local:latest", "custom", { engine: "Ollama (this PC)" }), c("ollama1", "openai-compat", "qwen2.5-coder:7b-16k", "custom", { engine: "Ollama (this PC)" })];
    const room = defaultRoom([...pc, ...direct]);
    expect(room.filter((m) => seatOf(m) === "local").map((m) => `${m.instanceId} ${m.model}`)).toEqual(["ollama1 qwen3-8b-local:latest"]);
    expect(seatChoices([...pc, ...direct]).find((s) => s.id === "local")!.options.slice(0, 2).map((o) => `${o.instanceId} ${o.model}`))
      .toEqual(["ollama1 qwen3-8b-local:latest", "codex ollama::qwen3-8b-local:latest"]);
    expect(seatOf({ instanceId: "ollama1", model: "qwen3-8b-local:latest", label: "qwen3-8b-local:latest", engine: "Ollama (this PC)" })).toBe("local");
  });

  it("shows the GLM seat with a Connect step when Z.ai is not connected yet", () => {
    const glm = seatChoices(pc.filter((m) => m.instanceId !== "openai-compat-z1")).find((s) => s.id === "glm")!;
    expect(glm.connect).toBe("zai");
  });

  it("keeps one member per seat: a later pick for the same seat replaces the earlier one; other engines keep a seat each", () => {
    const kept = oneSeatEach([c("claude", "claudeAgent", "claude-opus-5-5"), c("cursor", "cursorAgent", "claude-fable-5-2"), c("devin", "devinAgent", "agent-default"), c("codex", "codex", "ollama::qwen2.5-coder:7b-16k")], (id) => pc.find((m) => m.instanceId === id)?.driver);
    expect(kept.map((m) => `${m.instanceId} ${m.model}`)).toEqual(["cursor claude-fable-5-2", "devin agent-default", "codex ollama::qwen2.5-coder:7b-16k"]);
  });

  it("gives Kiro its own strict seat when Kiro models are present, separate from Claude and GitHub", () => {
    const withKiro = [...pc, c("kiro", "kiroAgent", "agent-default"), c("kiro", "kiroAgent", "claude-opus-5.5"), c("kiro", "kiroAgent", "amazon-ergo")];
    const choices = seatChoices(withKiro);
    const kiro = choices.find((s) => s.id === "kiro");
    expect(kiro?.label).toBe("Kiro");
    expect(kiro?.options.map((o) => o.model)).toEqual(expect.arrayContaining(["claude-opus-5.5", "amazon-ergo", "agent-default"]));
    expect(seatOf({ instanceId: "kiro", driver: "kiroAgent", model: "claude-opus-5.5", label: "Claude Opus 5.5", engine: "Kiro" })).toBe("kiro");
  });
});
