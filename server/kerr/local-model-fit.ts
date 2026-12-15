// Local models (Ollama / LM Studio) run on modest local GPUs where prefilling 40 KB of system prompt
// and 55 KB of MCP tool schemas takes 2-3 minutes per turn. This trims the system prompt and selects
// MCP tools using task evidence (attached file types, explicit tool requests, selected task, plurals,
// and supported languages) plus explicit user overrides (Proposal 13).
import type { SendTurnInput } from "../contracts.ts";
import {
  selectTurnTools,
  type ToolCategory,
  type ToolCategoryDecision,
  type ToolDisposition,
  type ToolSelectionEvidence,
  type ToolSelectionPlan,
  type TurnAttachmentEvidence,
} from "../../shared/tool-selection.ts";
import {
  buildPreDispatchManifest,
  explainBlockedChoices,
  type EffectiveToolPolicy,
  type PolicyLayerLimit,
  type PreDispatchManifest,
} from "../../shared/context-pilot.ts";
import { resolveProjectGuidanceForTask } from "./project-rules.ts";
import { decodeInjectId } from "../drivers/local-inject.ts";

export { selectTurnTools };
export type {
  ToolCategory,
  ToolCategoryDecision,
  ToolDisposition,
  ToolSelectionEvidence,
  ToolSelectionPlan,
  TurnAttachmentEvidence,
};

const LOCAL_PROVIDER_PREFIX = /^(?:kerr_)?(?:ollama|local_ollama|lmstudio|omlx|exo|unsloth|rapid_mlx|local)\//i;

/** True for both `<host>::<model>` inject IDs and slash-prefixed local OpenCode/ACP provider IDs (e.g. `kerr_ollama/qwen2.5-coder:7b-16k`). */
export function isLocalModelId(model: string | undefined): boolean {
  if (!model) return false;
  return Boolean(decodeInjectId(model)) || LOCAL_PROVIDER_PREFIX.test(model.trim());
}

const MAX_LOCAL_SYSTEM_CHARS = 1_100;
const MAX_LOCAL_VOLATILE_CHARS = 300;
export const LOCAL_MCP_TOOL_BUDGET = 12;

const WANTS_COMPUTER = /\b(?:screens?|screenshots?|capturas?\s+de\s+tela|clicks?\s+on|desktops?|windows?\s+(?:app|screen|control)|cursors?|type\s+on|computers?|local\s+computer)\b/i;

/** Keeps identity, working folder, and compact team roster lines, dropping giant cloud-oriented manuals. */
export function compactLocalSystemText(text: string | undefined, maxChars = MAX_LOCAL_SYSTEM_CHARS): string | undefined {
  if (!text || text.length <= maxChars) return text;
  const paragraphs = text.split(/\r?\n\r?\n/);
  const kept: string[] = [];
  let used = 0;

  const push = (chunk: string) => {
    const clean = chunk.trim();
    if (!clean) return;
    const room = maxChars - used - (kept.length ? 2 : 0);
    if (room <= 40) return;
    const clipped = clean.length <= room ? clean : `${clean.slice(0, room - 1).trimEnd()}…`;
    kept.push(clipped);
    used += clipped.length + (kept.length > 1 ? 2 : 0);
  };

  // 1. Always keep a crisp opening identity sentence (first ~240 chars).
  if (paragraphs[0]) push(paragraphs[0].slice(0, 240));

  // 2. Keep just the working folder path if present.
  const folderMatch = /"currentWorkingFolder":"([^"]+)"/.exec(text);
  if (folderMatch) push(`Folder: ${folderMatch[1]}`);

  // 3. Keep ultra-compact teammate roster (`NAME: id`, stripping descriptions and warning blobs).
  const rosterLines = text
    .split(/\r?\n/)
    .map((line) => /^-\s+([^—–\-[\]]+?)\s*(?:—|–|-).*?\[id:\s*([a-f0-9-]+)\]/i.exec(line.trim()))
    .filter((m): m is RegExpExecArray => Boolean(m))
    .map((m) => `${m[1]!.trim()}: ${m[2]}`);
  if (rosterLines.length) {
    push(`Team: ${rosterLines.slice(0, 14).join("; ")}`);
  }

  push("Reply concisely.");
  return kept.join("\n");
}

function availableCategories(integrations: SendTurnInput["integrations"]): ToolCategory[] | undefined {
  if (!integrations) return undefined;
  const avail: ToolCategory[] = [];
  if (integrations.browser) avail.push("browser");
  if (integrations.localComputer) avail.push("localComputer");
  if (integrations.data) avail.push("data");
  if (integrations.email) avail.push("email");
  if (integrations.composio || integrations.composioOwn || integrations.custom) avail.push("apps");
  return avail;
}

/**
 * Computes evidence-based tool selection and applies it to a turn for either a local or subscription route.
 * - On `"local"`: keeps only `"enabled"` optional integrations (uncertain `"suggested"` tools stay unattached so
 *   they are offered without calling) and compacts oversized system prompts.
 * - On `"subscription"`: honors explicit user overrides (`false` removes the integration; `true` keeps it if configured)
 *   while returning the full inspection plan. Never enables an integration that is not configured on `turn.integrations`.
 */
export function applyTurnToolSelection(
  turn: SendTurnInput,
  route: "local" | "subscription",
): { turn: SendTurnInput; plan: ToolSelectionPlan } {
  const plan = selectTurnTools({
    text: turn.text,
    attachments: turn.attachments,
    selectedTask: turn.selectedTask,
    explicitTools: turn.explicitTools,
    userOverrides: turn.toolOverrides,
    available: availableCategories(turn.integrations),
  });

  const integrations = turn.integrations ? { ...turn.integrations } : undefined;
  if (integrations) {
    if (route === "local") {
      if (plan.decisions.browser.disposition !== "enabled") delete integrations.browser;
      if (plan.decisions.localComputer.disposition !== "enabled") delete integrations.localComputer;
      if (plan.decisions.data.disposition !== "enabled") delete integrations.data;
      if (plan.decisions.email.disposition !== "enabled") delete integrations.email;
      if (plan.decisions.apps.disposition !== "enabled") {
        delete integrations.composio;
        delete integrations.composioOwn;
        delete integrations.custom;
      }
      delete integrations.device;
      delete integrations.phone;
    } else {
      // Subscription route: enforce evidence-based email guard even on default path with no overrides
      // (so "Draft a poem" never attaches mail tools) and honor all explicit user opt-outs.
      const overrides = turn.toolOverrides ?? {};
      if (overrides.browser === false) delete integrations.browser;
      if (overrides.localComputer === false) delete integrations.localComputer;
      if (overrides.data === false) delete integrations.data;
      if (overrides.email === false || plan.decisions.email.disposition !== "enabled") delete integrations.email;
      if (overrides.apps === false) {
        delete integrations.composio;
        delete integrations.composioOwn;
        delete integrations.custom;
      }
    }
  }

  if (route === "local") {
    return {
      plan,
      turn: {
        ...turn,
        ...(integrations ? { integrations } : {}),
        ...(turn.system !== undefined ? { system: compactLocalSystemText(turn.system, MAX_LOCAL_SYSTEM_CHARS) } : {}),
        ...(turn.systemStable !== undefined ? { systemStable: compactLocalSystemText(turn.systemStable, MAX_LOCAL_SYSTEM_CHARS) } : {}),
        ...(turn.systemVolatile !== undefined ? { systemVolatile: turn.systemVolatile.length > MAX_LOCAL_VOLATILE_CHARS ? `${turn.systemVolatile.slice(0, MAX_LOCAL_VOLATILE_CHARS - 1).trimEnd()}…` : turn.systemVolatile } : {}),
      },
    };
  }

  return {
    plan,
    turn: {
      ...turn,
      ...(integrations ? { integrations } : {}),
    },
  };
}

/** Filters heavy MCP integrations for local models using evidence-based tool selection (Proposal 13). */
export function compactLocalTurn(turn: SendTurnInput): SendTurnInput {
  return applyTurnToolSelection(turn, "local").turn;
}

export interface HostDispatchPreviewInput {
  turn: SendTurnInput;
  route: "local" | "subscription";
  workerId: string;
  cwd?: string;
  files?: readonly string[];
  policyLayers?: readonly PolicyLayerLimit[];
  billingMode?: "subscriptions-only" | "allow-metered";
  workerIsMetered?: boolean;
  canEnforceToolSelection?: boolean;
  /** Optional known byte sizes by attachment path/name. */
  attachmentBytes?: Readonly<Record<string, number | null>>;
}

export interface HostDispatchPreviewResult {
  revision: string;
  workerId: string;
  manifest: PreDispatchManifest;
  turn: SendTurnInput;
  plan: ToolSelectionPlan;
  effectiveTools: ToolCategory[];
  blockedTools: EffectiveToolPolicy[];
  guidanceConflicts: Array<{ ruleA: string; ruleB: string; reason: string }>;
  held: boolean;
  holdReason?: string;
}

/**
 * Proposals 14, 15, and 16: Builds the host-side pre-dispatch manifest combining resolved worker,
 * evidence-based tool selection, project rules/conditional guidance, and device/account/project/job policy layers.
 * Suggestions and user overrides can NEVER grant blocked permissions or switch to metered billing.
 */
export function buildHostDispatchPreview(input: HostDispatchPreviewInput): HostDispatchPreviewResult {
  const { turn: selectedTurn, plan } = applyTurnToolSelection(input.turn, input.route);
  const policyLayers = input.policyLayers ?? [];

  const toolCandidates = (["data", "browser", "email", "localComputer", "apps"] as const).map((cat) => ({
    id: cat,
    label: cat,
    cloud: cat === "apps" || cat === "email",
    visibleInUi: plan.decisions[cat].disposition !== "off",
    suggested: plan.decisions[cat].disposition === "suggested",
  }));
  const evaluatedPolicies = explainBlockedChoices(toolCandidates, policyLayers);
  const policyById = new Map(evaluatedPolicies.map((p) => [p.id as ToolCategory, p]));

  // Enforce combined policy limits on actual integrations passed to the worker.
  const integrations = selectedTurn.integrations ? { ...selectedTurn.integrations } : undefined;
  if (integrations) {
    if (policyById.get("browser")?.allowed === false) delete integrations.browser;
    if (policyById.get("localComputer")?.allowed === false) delete integrations.localComputer;
    if (policyById.get("data")?.allowed === false) delete integrations.data;
    if (policyById.get("email")?.allowed === false) delete integrations.email;
    if (policyById.get("apps")?.allowed === false) {
      delete integrations.composio;
      delete integrations.composioOwn;
      delete integrations.custom;
    }
  }
  const finalTurn: SendTurnInput = {
    ...selectedTurn,
    ...(integrations ? { integrations } : {}),
  };

  const effectiveTools: ToolCategory[] = [];
  if (integrations?.data) effectiveTools.push("data");
  if (integrations?.browser) effectiveTools.push("browser");
  if (integrations?.email) effectiveTools.push("email");
  if (integrations?.localComputer) effectiveTools.push("localComputer");
  if (integrations?.composio || integrations?.composioOwn || integrations?.custom) effectiveTools.push("apps");
  const blockedTools = evaluatedPolicies.filter((p) => !p.allowed);

  // Resolve project base & conditional rules (Proposal 14).
  const guidance = input.cwd
    ? resolveProjectGuidanceForTask(input.cwd, {
        files: input.files ?? (input.turn.attachments ?? []).map((a) => a.path ?? a.name ?? "").filter(Boolean),
        task: input.turn.selectedTask ?? input.turn.text,
      })
    : null;

  const ruleItems = guidance
    ? [
        ...(guidance.baseActive
          ? [{
              id: "base-rules",
              label: "Project rules",
              origin: guidance.baseSource,
              why: `Base project rules (rev ${guidance.rulesRevision})`,
              required: true,
              knownBytes: Buffer.byteLength(guidance.baseRulesText, "utf8"),
              knownTokens: null,
            }]
          : []),
        ...guidance.activeRules.map((r) => ({
          id: r.id,
          label: r.title,
          origin: r.source ?? ".kerr/guidance.json",
          why: r.matchedBy.join("; "),
          required: Boolean(r.required),
          knownBytes: Buffer.byteLength(r.content, "utf8"),
          knownTokens: null,
        })),
      ]
    : [];

  const toolItems = effectiveTools.map((cat) => ({
    id: cat,
    label: cat,
    origin: `worker:${input.workerId}`,
    why: plan.decisions[cat].reasons.join("; ") || `${input.route} default`,
    required: false,
    knownBytes: null,
    knownTokens: null,
  }));

  const sourceItems = (input.turn.attachments ?? []).map((att, idx) => {
    const key = att.path ?? att.name ?? `att-${idx}`;
    const bytes = input.attachmentBytes?.[key] ?? null;
    return {
      id: `att:${key}`,
      label: att.name ?? att.path ?? `Attachment ${idx + 1}`,
      origin: att.path ?? "attachment",
      why: att.mime ? `Attached (${att.mime})` : "Attached to turn",
      required: false,
      knownBytes: bytes,
      knownTokens: null,
    };
  });

  const manifest = buildPreDispatchManifest({
    rules: ruleItems,
    tools: toolItems,
    sources: sourceItems,
  });

  const billingBlocked = input.billingMode === "subscriptions-only" && input.workerIsMetered === true;
  const adapterCannotEnforce = input.canEnforceToolSelection === false;
  const conflictBlocked = Boolean(guidance?.heldForConflict);
  const held = billingBlocked || adapterCannotEnforce || conflictBlocked;
  const holdReason = billingBlocked
    ? "Blocked: subscriptions-only policy forbids metered billing; suggestions or overrides cannot grant metered access."
    : adapterCannotEnforce
      ? "Held: target worker adapter cannot enforce the previewed tool selection."
      : conflictBlocked
        ? `Held: conflicting conditional guidance (${guidance!.conflicts.map((c) => c.reason).join("; ")}).`
        : undefined;

  return {
    revision: manifest.revision,
    workerId: input.workerId,
    manifest,
    turn: finalTurn,
    plan,
    effectiveTools,
    blockedTools,
    guidanceConflicts: guidance?.conflicts ?? [],
    held,
    ...(holdReason ? { holdReason } : {}),
  };
}

/**
 * Proposal 15 & 16: Recomputes the host manifest AT DISPATCH and rejects/holds if an attachment,
 * permission, rule, or tool set changed materially since preview (requiring fresh owner review).
 */
export function verifyHostDispatchManifest(
  previewRevision: string,
  currentInput: HostDispatchPreviewInput,
): HostDispatchPreviewResult & {
  matchesPreview: boolean;
  requiresFreshReview: boolean;
  materialChanges: string[];
} {
  const current = buildHostDispatchPreview(currentInput);
  const matchesPreview = current.revision === previewRevision;
  const materialChanges: string[] = [];
  if (!matchesPreview) {
    materialChanges.push(`Manifest revision changed (${previewRevision} -> ${current.revision})`);
  }
  if (current.held && current.holdReason) {
    materialChanges.push(current.holdReason);
  }
  return {
    ...current,
    matchesPreview,
    requiresFreshReview: !matchesPreview || current.held,
    materialChanges,
  };
}

const OPENCODE_HEAVY_TOOLS = new Set([
  "bash", "read", "write", "edit", "multiedit", "patch", "apply_patch",
  "glob", "grep", "list", "ls", "todowrite", "todoread", "webfetch",
  "websearch", "task", "question", "skill", "lsp", "notebookedit", "invalid",
]);
const KERR_SWARM_TOOLS = new Set(["coordinate_bots", "burst", "create_bot", "assignment_status"]);
const WANTS_CODE_TOOLS = /\b(?:files?|folders?|dirs?|paths?|code|repos?|git|branch(?:es)?|commits?|diffs?|edits?|write|read|run|bash|shell|cmd|powershell|terminal|scripts?|tests?|builds?|bugs?|fix(?:es)?|errors?|install|grep|workspace|projects?|src|server|package\.json)\b/i;
const WANTS_EXTRA_AGENTS_TOOLS = /\b(?:memory|remember|remind|triggers?|schedules?|automations?|skills?|logins?|passwords?|credentials?|voice|rooms?|threads?|delete bot|remove bot|propose|mcp server)\b/i;
const COMPACT_LOCAL_SYSTEM = "You are a helpful, direct assistant. Reply in plain text directly to the user. Never wrap normal replies in JSON or invent a reply tool; only call a provided tool when needed.";

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((p) => (typeof (p as { text?: unknown })?.text === "string" ? (p as { text: string }).text : "")).join("\n");
  }
  return "";
}

/** Detects OpenCode's parallel background title-generation request so local Ollama does not stall Turn 1 behind it. */
export function localTitleShortcut(body: Record<string, unknown> | null): string | null {
  if (!body || (Array.isArray(body.tools) && body.tools.length > 0)) return null;
  const messages = Array.isArray(body.messages) ? body.messages : [];
  let isTitlePrompt = false;
  for (const raw of messages) {
    const msg = raw as { role?: unknown; content?: unknown } | null;
    if (!msg) continue;
    const text = messageText(msg.content);
    if (msg.role === "system" || msg.role === "developer") {
      if (/(?:you name conversations|title generator|output only a (?:short |brief |concise )?(?:thread |session |chat )?title|generate a (?:brief |short |concise )?(?:\d+[-–]\d+ word )?title|(?:brief|short|concise|conversation|thread|session) title[\s\S]{0,400}(?:50 char|under \d+ words|single line|no quotes|nothing else))/i.test(text)) {
        isTitlePrompt = true;
        break;
      }
    } else if (msg.role === "user" && /^\s*generate a title for this conversation\b/i.test(text)) {
      isTitlePrompt = true;
      break;
    }
  }
  if (!isTitlePrompt) return null;
  const tail = latestUserText(messages).trim().split(/\r?\n\r?\n/).at(-1) ?? "";
  const ask = tail.split(/\r?\n/).find((l) => l.trim() && !/^generate a title for this conversation/i.test(l.trim())) ?? "New chat";
  return ask.replace(/^@\S+\s*/, "").trim().slice(0, 60) || "New chat";
}

function latestUserText(messages: unknown[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i] as { role?: unknown; content?: unknown } | null;
    if (msg?.role !== "user") continue;
    if (typeof msg.content === "string") return msg.content;
    if (Array.isArray(msg.content)) {
      return msg.content.map((p) => (typeof (p as { text?: unknown })?.text === "string" ? (p as { text: string }).text : "")).join("\n");
    }
  }
  return "";
}

function isKerrChiefRequest(messages: unknown[]): boolean {
  for (const raw of messages) {
    const msg = raw as { role?: unknown; content?: unknown } | null;
    if (!msg || msg.role !== "user") continue;
    const text = typeof msg.content === "string"
      ? msg.content
      : Array.isArray(msg.content)
        ? msg.content.map((p) => (typeof (p as { text?: unknown })?.text === "string" ? (p as { text: string }).text : "")).join("\n")
        : "";
    if (/^You are Kerr\b/m.test(text.slice(0, 400))) return true;
  }
  return false;
}

/** Strips OpenCode's multi-thousand-token coding prompt and unused built-in coding tools on plain local Ollama chats.
 * For the Kerr local agent specifically, narrows `agents` tools on plain asks to the 4 core swarm tools
 * (`coordinate_bots`, `burst`, `create_bot`, `assignment_status`) unless extra agent tools are asked for. */
export function trimOpenCodeLocalRequest(body: Record<string, unknown>): boolean {
  let changed = false;
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const ask = latestUserText(messages);
  // 1. Collapse oversized OpenCode system/developer prompts (even when split across multiple messages > 1 KB total)
  // and strip injected <system-reminder> blocks from user messages.
  let sysTotal = 0;
  const sysIndices: number[] = [];
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i] as { role?: unknown; content?: unknown } | null;
    if (!msg) continue;
    if (msg.role === "system" || msg.role === "developer") {
      sysIndices.push(i);
      if (typeof msg.content === "string") sysTotal += msg.content.length;
      else if (Array.isArray(msg.content)) {
        sysTotal += msg.content.reduce((sum, p) => sum + (typeof (p as { text?: unknown })?.text === "string" ? (p as { text: string }).text.length : 0), 0);
      }
    } else if (msg.role === "user" && typeof msg.content === "string" && msg.content.includes("<system-reminder>")) {
      const stripped = msg.content.replace(/<system-reminder>[\s\S]*?<\/system-reminder>\s*/g, "").trim();
      if (stripped !== msg.content) { msg.content = stripped; changed = true; }
    }
  }
  if (sysTotal > 1_000 && sysIndices.length > 0) {
    const first = messages[sysIndices[0]!] as { role: string; content: string };
    first.content = COMPACT_LOCAL_SYSTEM;
    for (let k = sysIndices.length - 1; k >= 1; k--) messages.splice(sysIndices[k]!, 1);
    changed = true;
  }
  // 2. On plain chat asks (no file/code/shell intent), drop OpenCode's heavy built-in coding tools
  // when a large tool list (> 4 tools or > 2 KB) was attached.
  if (Array.isArray(body.tools) && (body.tools.length > 4 || JSON.stringify(body.tools).length > 2_000)) {
    // Check only the final user paragraph so Kerr's Folder preamble never falsely triggers coding tools.
    const userTail = (ask.trim().split(/\r?\n\r?\n/).at(-1) ?? "").slice(-500);
    if (!WANTS_CODE_TOOLS.test(userTail)) {
      const kerrSwarmOnly = isKerrChiefRequest(messages) && !WANTS_EXTRA_AGENTS_TOOLS.test(userTail);
      const wantsComputer = WANTS_COMPUTER.test(userTail);
      const kept = body.tools.filter((tool) => {
        const name = String((tool as { function?: { name?: unknown } })?.function?.name ?? "").toLowerCase();
        if (OPENCODE_HEAVY_TOOLS.has(name)) return false;
        if (!wantsComputer && (name === "select_computer" || name === "agents_select_computer")) return false;
        if (kerrSwarmOnly && name.startsWith("agents_")) {
          return KERR_SWARM_TOOLS.has(name.slice("agents_".length));
        }
        return true;
      });
      if (kept.length !== body.tools.length) {
        body.tools = kept;
        changed = true;
      }
    }
  }
  if (compactLocalChatTools(body, 2_000)) changed = true;
  return changed;
}

/** Compacts verbose tool descriptions and trims non-required property docs in OpenAI /v1/chat/completions requests to local runtimes. */
export function compactLocalChatTools(body: Record<string, unknown>, thresholdBytes = 12_000): boolean {
  if (!Array.isArray(body.tools) || body.tools.length === 0) return false;
  if (JSON.stringify(body.tools).length <= thresholdBytes) return false;
  for (const tool of body.tools) {
    const fn = (tool as { function?: { description?: unknown; parameters?: { required?: unknown; properties?: Record<string, Record<string, unknown>> } } })?.function;
    if (!fn) continue;
    if (typeof fn.description === "string" && fn.description.length > 80) {
      fn.description = `${fn.description.slice(0, 79).trimEnd()}…`;
    }
    const req = new Set(Array.isArray(fn.parameters?.required) ? fn.parameters.required.filter((k): k is string => typeof k === "string") : []);
    const props = fn.parameters?.properties;
    if (props && typeof props === "object") {
      for (const [key, prop] of Object.entries(props)) {
        if (!prop || typeof prop !== "object") continue;
        if (!req.has(key)) {
          delete prop.description;
        } else if (typeof prop.description === "string" && prop.description.length > 50) {
          prop.description = `${prop.description.slice(0, 49).trimEnd()}…`;
        }
      }
    }
  }
  return true;
}
