// Seat presets (Fast 4 / Frontier 6 / Full 12 / Custom) and clean Markdown export for Kerr Chats.
import { memberKey, type ChatMember, type ForecastInfo } from "./chats-client";
import { seatOf } from "../shared/model-families";

export type SeatPresetId = "fast4" | "frontier6" | "full" | "custom";

export interface SeatPresets {
  fast4: ChatMember[];
  frontier6: ChatMember[];
  full: ChatMember[];
}

const seatIdentity = (m: ChatMember) => m.seatId ?? memberKey(m);

const FAST_ORDER = [/claude/i, /openai|chatgpt|gpt/i, /google|gemini/i, /spacex|grok|xai/i, /github|copilot/i, /meta|llama/i, /amazon|nova/i, /nvidia/i, /zen/i];

function rankSeat(m: ChatMember): number {
  const primary = `${m.seatName ?? ""} ${m.engine}`;
  const full = `${primary} ${m.label} ${m.model}`;
  // Deprioritize local Ollama or free-router fallback behind flagship cloud seats for Fast 4 / Frontier 6.
  if (m.model.startsWith("ollama::") || /\blocal\b/i.test(m.seatName ?? "")) return 90;
  if (/free model router|openrouter:free/i.test(full)) return 85;
  const bySeat = FAST_ORDER.findIndex((re) => re.test(primary));
  if (bySeat >= 0) return bySeat;
  const byModel = FAST_ORDER.findIndex((re) => re.test(full));
  return byModel >= 0 ? byModel : 50;
}

/** Builds Fast 4, Frontier 6, and Full presets deterministically from the room's base seats. */
export function buildSeatPresets(pool: readonly ChatMember[]): SeatPresets {
  const full = [...pool];
  const ranked = [...pool].sort((a, b) => rankSeat(a) - rankSeat(b));
  const seen = new Set<string>();
  const distinct = ranked.filter((m) => { const family = seatOf(m); if (seen.has(family)) return false; seen.add(family); return true; });
  return {
    fast4: distinct.slice(0, Math.min(4, distinct.length)),
    frontier6: distinct.slice(0, Math.min(6, distinct.length)),
    full,
  };
}

function sameSeatSet(a: readonly ChatMember[], b: readonly ChatMember[]): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  const setA = new Set(a.map(seatIdentity));
  return b.every((m) => setA.has(seatIdentity(m)));
}

export function activePresetId(current: readonly ChatMember[], presets: SeatPresets): SeatPresetId {
  if (sameSeatSet(current, presets.full)) return "full";
  if (presets.fast4.length < presets.full.length && sameSeatSet(current, presets.fast4)) return "fast4";
  if (presets.frontier6.length < presets.full.length && sameSeatSet(current, presets.frontier6)) return "frontier6";
  return "custom";
}

export function formatCouncilMarkdown(input: {
  modeLabel: string;
  prompt: string;
  title: string;
  author?: string;
  body: string;
  forecast?: ForecastInfo;
  at?: number;
}): string {
  const date = new Date(input.at ?? Date.now()).toISOString().slice(0, 10);
  const lines: string[] = [
    `# ${input.title}`,
    "",
    `> **Mode:** ${input.modeLabel}${input.author ? ` · **Synthesized by:** ${input.author}` : ""} · **Date:** ${date}`,
    "",
    "## Prompt",
    input.prompt.trim(),
    "",
  ];
  if (input.forecast) {
    const unit = input.forecast.unit === "%" ? "%" : "";
    lines.push(
      "## Panel Forecast",
      `- **Median:** ${input.forecast.median}${unit}`,
      `- **Range:** ${input.forecast.min}${unit} – ${input.forecast.max}${unit} (${input.forecast.estimates.length} panelists)`,
      "",
    );
  }
  lines.push("## Outcome", input.body.trim(), "");
  return lines.join("\n");
}

export function downloadMarkdown(filename: string, content: string): void {
  const safe = filename.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "kerr-chats";
  const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${safe}.md`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
