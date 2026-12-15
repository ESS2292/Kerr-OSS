// Wave C1 Proposals 14, 15, and 16:
// - 14: Load optional guidance by matching file patterns or task, unload on job switch, detect conflicts.
// - 15: Pre-dispatch context manifest listing rules, tools, and sources with why, required/removable, and honest unknown counts.
// - 16: Explain effective limits across device, account, project, and job; visibility never grants permission.

export interface ConditionalGuidanceRule {
  id: string;
  title: string;
  content: string;
  /** Origin path or source identifier shown in pre-dispatch manifest. */
  source?: string;
  /** Simple glob patterns like "*.tsx", "kerr-ui/**", "server/routes/*.ts". */
  matchPaths?: readonly string[];
  /** Task tags like "ui", "accessibility", "quote-desk", "sql". */
  matchTasks?: readonly string[];
  /** If two active rules share a mutually exclusive group or contradict each other, surface a conflict. */
  conflictGroup?: string;
  required?: boolean;
}

export interface GuidanceConflict {
  ruleA: string;
  ruleB: string;
  reason: string;
}

export interface ConditionalGuidanceResult {
  baseActive: boolean;
  activeRules: Array<ConditionalGuidanceRule & { matchedBy: string[] }>;
  unloadedRuleIds: string[];
  conflicts: GuidanceConflict[];
}

function globToRegExp(pattern: string): RegExp {
  const norm = pattern.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  const escaped = norm
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "__DOUBLE_STAR__")
    .replace(/\*/g, "[^/]*")
    .replace(/__DOUBLE_STAR__/g, ".*");
  return new RegExp(`(?:^|/)${escaped}$`, "i");
}

function pathMatches(filePath: string, pattern: string): boolean {
  const norm = filePath.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (!norm || !pattern.trim()) return false;
  return globToRegExp(pattern).test(norm);
}

/**
 * Proposal 14: Keeps base project rules active, activates matching path/task guidance,
 * unloads non-matching extras when the job changes, and detects conflicts between active rules.
 */
export function resolveConditionalGuidance(input: {
  baseRulesText?: string;
  rules: readonly ConditionalGuidanceRule[];
  files?: readonly string[];
  task?: string;
}): ConditionalGuidanceResult {
  const files = (input.files ?? []).map((f) => f.trim()).filter(Boolean);
  const taskNorm = (input.task ?? "").trim().toLowerCase();
  const activeRules: Array<ConditionalGuidanceRule & { matchedBy: string[] }> = [];
  const unloadedRuleIds: string[] = [];

  for (const rule of input.rules) {
    const matchedBy: string[] = [];
    if (rule.required) matchedBy.push("required project rule");
    for (const pattern of rule.matchPaths ?? []) {
      const hit = files.find((f) => pathMatches(f, pattern));
      if (hit) matchedBy.push(`file ${hit} matched ${pattern}`);
    }
    if (taskNorm) {
      for (const tag of rule.matchTasks ?? []) {
        const cleanTag = tag.trim().toLowerCase();
        if (cleanTag && (taskNorm === cleanTag || taskNorm.includes(cleanTag))) {
          matchedBy.push(`task matched "${tag}"`);
        }
      }
    }
    if (matchedBy.length > 0) {
      activeRules.push({ ...rule, matchedBy });
    } else {
      unloadedRuleIds.push(rule.id);
    }
  }

  const conflicts: GuidanceConflict[] = [];
  for (let i = 0; i < activeRules.length; i += 1) {
    for (let j = i + 1; j < activeRules.length; j += 1) {
      const a = activeRules[i]!;
      const b = activeRules[j]!;
      if (a.conflictGroup && b.conflictGroup && a.conflictGroup === b.conflictGroup) {
        conflicts.push({
          ruleA: a.id,
          ruleB: b.id,
          reason: `Both "${a.title}" and "${b.title}" target conflict group "${a.conflictGroup}".`,
        });
        continue;
      }
      const textA = a.content.toLowerCase();
      const textB = b.content.toLowerCase();
      const hasNegationClash = (
        (/\b(?:never|do not|don't|forbid)\s+send\b/.test(textA) && /\b(?:auto(?:matically)?|always)\s+send\b/.test(textB))
        || (/\b(?:never|do not|don't|forbid)\s+send\b/.test(textB) && /\b(?:auto(?:matically)?|always)\s+send\b/.test(textA))
        || (/\buse tabs\b/.test(textA) && /\buse spaces\b/.test(textB))
        || (/\buse tabs\b/.test(textB) && /\buse spaces\b/.test(textA))
      );
      if (hasNegationClash) {
        conflicts.push({
          ruleA: a.id,
          ruleB: b.id,
          reason: `Rules "${a.title}" and "${b.title}" give conflicting instructions.`,
        });
      }
    }
  }

  return {
    baseActive: Boolean(input.baseRulesText?.trim()),
    activeRules,
    unloadedRuleIds,
    conflicts,
  };
}

export interface ContextManifestItem {
  id: string;
  label: string;
  kind: "rule" | "tool" | "source";
  origin?: string;
  why: string;
  required: boolean;
  removable: boolean;
  /** Exact UTF-8 bytes when known, or null (never guessed). */
  knownBytes: number | null;
  /** Exact token count when known from provider/counter, or null (never guessed). */
  knownTokens: number | null;
}

export interface PreDispatchManifest {
  /** Deterministic revision fingerprint of the previewed manifest (recomputed at dispatch). */
  revision: string;
  rules: ContextManifestItem[];
  tools: ContextManifestItem[];
  sources: ContextManifestItem[];
  totalKnownBytes: number;
  totalKnownTokens: number | null;
  unknownSizeCount: number;
}

function manifestRevisionHash(value: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < value.length; i += 1) {
    const c = value.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `mf_${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

/**
 * Proposal 15: Builds an inspectable pre-dispatch context manifest listing every rule, tool,
 * and source that will travel, why it appeared, whether it is required or removable, and
 * marks unknown sizes honestly as null instead of inventing counts.
 */
export function buildPreDispatchManifest(input: {
  rules?: readonly Omit<ContextManifestItem, "kind" | "removable">[];
  tools?: readonly Omit<ContextManifestItem, "kind" | "removable">[];
  sources?: readonly Omit<ContextManifestItem, "kind" | "removable">[];
}): PreDispatchManifest {
  const normalize = (
    items: readonly Omit<ContextManifestItem, "kind" | "removable">[] | undefined,
    kind: ContextManifestItem["kind"],
  ): ContextManifestItem[] => (items ?? []).map((item) => ({
    ...item,
    kind,
    removable: !item.required,
    knownBytes: typeof item.knownBytes === "number" && Number.isFinite(item.knownBytes) && item.knownBytes >= 0 ? Math.floor(item.knownBytes) : null,
    knownTokens: typeof item.knownTokens === "number" && Number.isFinite(item.knownTokens) && item.knownTokens >= 0 ? Math.floor(item.knownTokens) : null,
  }));

  const rules = normalize(input.rules, "rule");
  const tools = normalize(input.tools, "tool");
  const sources = normalize(input.sources, "source");
  const all = [...rules, ...tools, ...sources];

  let totalKnownBytes = 0;
  let knownTokenSum = 0;
  let anyKnownTokens = false;
  let unknownSizeCount = 0;

  for (const item of all) {
    if (item.knownBytes !== null) totalKnownBytes += item.knownBytes;
    if (item.knownTokens !== null) {
      knownTokenSum += item.knownTokens;
      anyKnownTokens = true;
    }
    if (item.knownBytes === null && item.knownTokens === null) {
      unknownSizeCount += 1;
    }
  }

  const revision = manifestRevisionHash(JSON.stringify({
    rules: rules.map((r) => [r.id, r.origin ?? "", r.required, r.knownBytes]),
    tools: tools.map((t) => [t.id, t.origin ?? "", t.required]),
    sources: sources.map((s) => [s.id, s.origin ?? "", s.required, s.knownBytes]),
  }));

  return {
    revision,
    rules,
    tools,
    sources,
    totalKnownBytes,
    totalKnownTokens: anyKnownTokens ? knownTokenSum : null,
    unknownSizeCount,
  };
}

export type PolicyLayer = "device" | "account" | "project" | "job";

export interface PolicyLayerLimit {
  layer: PolicyLayer;
  blockedTools?: readonly string[];
  allowCloudTools?: boolean;
  reason?: string;
}

export interface ToolAccessCandidate {
  id: string;
  label: string;
  cloud?: boolean;
  /** Even if a tool becomes visible or suggested in the UI, it can NEVER grant permission. */
  visibleInUi?: boolean;
  suggested?: boolean;
}

export interface EffectiveToolPolicy {
  id: string;
  label: string;
  allowed: boolean;
  blockedBy: PolicyLayer | null;
  reason: string;
  visibleInUi: boolean;
  permissionGrantedByVisibility: false;
}

const LAYER_ORDER: readonly PolicyLayer[] = ["device", "account", "project", "job"];

/**
 * Proposal 16: Evaluates effective limits from device, account, project, and job layers.
 * A blocked cloud or named tool reports the exact layer restricting it; visibility never grants access.
 */
export function explainBlockedChoices(
  tools: readonly ToolAccessCandidate[],
  layers: readonly PolicyLayerLimit[],
): EffectiveToolPolicy[] {
  const ordered = [...layers].sort((a, b) => LAYER_ORDER.indexOf(a.layer) - LAYER_ORDER.indexOf(b.layer));
  return tools.map((tool) => {
    const idLower = tool.id.toLowerCase();
    for (const limit of ordered) {
      if (tool.cloud && limit.allowCloudTools === false) {
        return {
          id: tool.id,
          label: tool.label,
          allowed: false,
          blockedBy: limit.layer,
          reason: limit.reason || `Blocked by ${limit.layer} policy: cloud tools are disabled.`,
          visibleInUi: Boolean(tool.visibleInUi),
          permissionGrantedByVisibility: false,
        };
      }
      const explicitlyBlocked = (limit.blockedTools ?? []).some((name) => name.trim().toLowerCase() === idLower);
      if (explicitlyBlocked) {
        return {
          id: tool.id,
          label: tool.label,
          allowed: false,
          blockedBy: limit.layer,
          reason: limit.reason || `Blocked by ${limit.layer} policy for "${tool.label}".`,
          visibleInUi: Boolean(tool.visibleInUi),
          permissionGrantedByVisibility: false,
        };
      }
    }
    return {
      id: tool.id,
      label: tool.label,
      allowed: true,
      blockedBy: null,
      reason: "Allowed under active device, account, project, and job policies.",
      visibleInUi: Boolean(tool.visibleInUi),
      permissionGrantedByVisibility: false,
    };
  });
}
