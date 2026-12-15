// Preview before cut: what switching this session to another model means, worked out before anything changes.
// Pure, so the switcher shows it instantly and tests pin it down. Facts only: what the server reported about the
// model (context window, local, loaded, tool support) and the session (context used). No invented prices.

export interface Selection {
  instanceId: string;
  model: string;
  /** Reasoning effort, when the engine offers levels for this model. Absent: the engine's default. */
  effort?: string;
}

export interface CatalogModel extends Selection {
  /** Engine display name, e.g. "OpenCode", "Claude Code". */
  engine: string;
  label: string;
  contextWindow?: number;
  /** Runs on this machine (Ollama, LM Studio…): ids carry the host, `ollama::qwen2.5-coder:7b`. */
  local: boolean;
  /** Local model already in memory, so the first reply does not wait for a load. */
  loaded?: boolean;
  /** Local model's reported tool support; undefined when the runtime did not say. */
  tools?: boolean;
  /** How the engine is paid for. */
  access?: "subscription" | "api" | "custom";
  driverKind?: string;
  serverKind?: string;
  /** Reasoning effort levels this model takes; empty when the engine offers none. */
  effortLevels?: string[];
  signedIn: boolean;
  available: boolean;
}

export type SwitchKind = "same" | "model" | "engine";

export interface SwitchPreview {
  kind: SwitchKind;
  /** Context the session already uses against the target's window; null when either is unknown. */
  fit: { used: number; limit: number; ratio: number } | null;
  warm: "loaded" | "cold" | "remote";
  cost: "local" | "subscription" | "metered" | "unknown";
  /** Reasons the switch should not happen as is. */
  blocked: string[];
  /** Things to know, switch still allowed. */
  notes: string[];
}

/** Headroom kept for the next reply and tool output: a session at 90% of the window will not survive one turn. */
const HEADROOM = 0.9;

export function switchKind(current: Selection | null, target: Selection): SwitchKind {
  if (current && current.instanceId === target.instanceId && current.model === target.model) return "same";
  return current && current.instanceId === target.instanceId ? "model" : "engine";
}

export type Billing = "subscriptions-only" | "allow-metered";

export function previewSwitch(current: Selection | null, target: CatalogModel, contextTokens: number | null, billing: Billing = "subscriptions-only"): SwitchPreview {
  const kind = switchKind(current, target);
  const blocked: string[] = [];
  const notes: string[] = [];

  if (!target.available) blocked.push(`${target.engine} is not available on this computer right now.`);
  else if (!target.signedIn && !target.local) blocked.push(`${target.engine} is not signed in. Sign in first, then switch.`);

  let fit: SwitchPreview["fit"] = null;
  if (contextTokens !== null && contextTokens > 0 && target.contextWindow) {
    fit = { used: contextTokens, limit: target.contextWindow, ratio: contextTokens / target.contextWindow };
    if (fit.ratio > 1) blocked.push("This conversation is bigger than the model's context. Compact it first, then switch.");
    else if (fit.ratio > HEADROOM) notes.push("Close to the model's context limit: the next long reply may not fit.");
  }

  const warm: SwitchPreview["warm"] = target.local ? (target.loaded ? "loaded" : "cold") : "remote";
  if (warm === "cold") notes.push("Not loaded yet: the first reply waits while the model loads.");
  if (target.local && target.tools === false) notes.push("This model does not call tools: it can talk about code but not edit files.");

  if (kind === "engine") {
    notes.push(`Different engine: ${target.engine} starts its own session in the same folder. Your files and checkpoints stay; it does not see this conversation yet (handoff is being built).`);
  }

  const cost: SwitchPreview["cost"] = target.local ? "local"
    : target.access === "subscription" ? "subscription"
    : target.access === "api" ? "metered"
    : "unknown";

  if (target.access === "api" && billing === "subscriptions-only") {
    blocked.push("Billed per token through an API key. Kerr is set to run on subscriptions only (Settings › Engines and billing).");
  } else if (target.access === "custom" && !target.local) {
    notes.push(`${target.engine} uses its own sign-in or key. Kerr adds no charge; check how that account is paid.`);
  }

  return { kind, fit, warm, cost, blocked, notes };
}

export const COST_LABEL: Record<SwitchPreview["cost"], string> = {
  local: "Free, runs on this computer",
  subscription: "Included in your subscription",
  metered: "Billed per token by the provider",
  unknown: "Engine's own account",
};

/** 12_400 → "12.4k", 200_000 → "200k", 1_000_000 → "1M". */
export function tokens(n: number): string {
  if (n < 1000) return String(n);
  if (n >= 1_000_000) return `${Number((n / 1_000_000).toFixed(1))}M`;
  const k = n / 1000;
  return `${k >= 100 ? Math.round(k) : Number(k.toFixed(1))}k`;
}
