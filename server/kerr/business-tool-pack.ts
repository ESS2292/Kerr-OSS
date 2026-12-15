// Upgrade 05: Private Business Tool Packager.
// Packages a review app, rules, checks, and permission settings for reuse while strictly
// stripping customer PII/secrets and excluding customer data files.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { readJsonSafe, writeAtomicJson } from "./atomic-json.ts";
import { listLearningProposals } from "./learning-loop.ts";

export interface ToolBundleFile {
  path: string;
  content: string;
}

export interface ToolBundleFixture {
  name: string;
  input: Record<string, unknown>;
  expectedOutcome: string;
}

export interface BusinessToolBundle {
  id: string;
  name: string;
  description: string;
  sourceProposalId?: string;
  rules: string[];
  checks: string[];
  fictionalFixtures?: ToolBundleFixture[];
  permissionSettings: {
    approvalMode: "ask" | "auto" | "full";
    requireHumanApprovalFor: string[];
  };
  files: ToolBundleFile[];
  excludedFiles: string[];
  redactedCount: number;
  version: number;
  createdAt: number;
}

const EXCLUDED_FILE_RE = /(?:^|[\\/])(?:\.env(?:\..*)?|secrets?[^\\/]*|customers?|clients?|data|exports?|uploads?)(?:[\\/]|$)|\.(?:csv|xlsx|xls|sqlite|sqlite3|db|pem|key|p12)$/i;

const PII_PATTERNS: readonly [RegExp, string][] = [
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[REDACTED_EMAIL]"],
  [/\b(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}\b/g, "[REDACTED_PHONE]"],
  [/\b\d{3}-\d{2}-\d{4}\b/g, "[REDACTED_SSN]"],
  [/\b(?:\d[ -]*?){13,16}\b/g, "[REDACTED_CARD]"],
  [/\b(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{20,}|Bearer\s+[A-Za-z0-9._-]{16,})\b/g, "[REDACTED_SECRET]"],
  [/\b(?:email|portal|slack|sms):[A-Za-z0-9._-]+\b/gi, "[REDACTED_SOURCE_ID]"],
];

export interface ToolBundleCleanlinessReport {
  clean: boolean;
  findings: Array<{ field: string; matched: string }>;
}

/** Inspects a packaged tool bundle for any leaked customer names, addresses, drawings, source IDs, or credentials. */
export function inspectToolBundleCleanliness(
  bundle: BusinessToolBundle,
  forbiddenTerms: readonly string[] = [],
): ToolBundleCleanlinessReport {
  const findings: Array<{ field: string; matched: string }> = [];
  const checkText = (field: string, text: string) => {
    for (const [pattern] of PII_PATTERNS) {
      const re = new RegExp(pattern.source, pattern.flags);
      const m = text.match(re);
      if (m) {
        for (const hit of m) findings.push({ field, matched: hit });
      }
    }
    for (const term of forbiddenTerms) {
      const clean = term.trim();
      if (clean.length < 3) continue;
      if (text.toLowerCase().includes(clean.toLowerCase())) {
        findings.push({ field, matched: clean });
      }
    }
  };
  checkText("name", bundle.name);
  checkText("description", bundle.description);
  bundle.rules.forEach((r, i) => checkText(`rules[${i}]`, r));
  bundle.checks.forEach((c, i) => checkText(`checks[${i}]`, c));
  bundle.files.forEach((f) => {
    checkText(`files:${f.path}:path`, f.path);
    checkText(`files:${f.path}:content`, f.content);
  });
  (bundle.fictionalFixtures ?? []).forEach((fx, i) => {
    checkText(`fictionalFixtures[${i}]`, JSON.stringify(fx));
  });
  return { clean: findings.length === 0, findings };
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function sanitizeTextForBundle(
  text: string,
  stripIdentifiers: readonly string[] = [],
): { text: string; redactions: number } {
  let out = text;
  let redactions = 0;
  for (const [pattern, replacement] of PII_PATTERNS) {
    out = out.replace(pattern, () => {
      redactions += 1;
      return replacement;
    });
  }
  for (const raw of stripIdentifiers) {
    const clean = raw.trim();
    if (clean.length < 3) continue;
    const re = new RegExp(escapeRegex(clean), "gi");
    out = out.replace(re, () => {
      redactions += 1;
      return "[REDACTED_CUSTOMER_DETAIL]";
    });
  }
  return { text: out, redactions };
}

export function isExcludedCustomerFile(filePath: string): boolean {
  return EXCLUDED_FILE_RE.test(filePath.trim());
}

const MAX_BUNDLES = 50;
const bundlesFile = (dir: string) => join(dir, "kerr", "tool-bundles.json");

export function readToolBundles(dir: string): BusinessToolBundle[] {
  const raw = readJsonSafe<unknown>(bundlesFile(dir), []);
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is BusinessToolBundle => Boolean(item) && typeof item === "object" && typeof (item as BusinessToolBundle).id === "string");
}

export function packageBusinessTool(
  dir: string,
  input: unknown,
  now = Date.now(),
): { ok: true; bundle: BusinessToolBundle } | { ok: false; error: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "bundle must be a JSON object" };
  }
  const b = input as Record<string, unknown>;
  const name = typeof b.name === "string" ? b.name.trim().slice(0, 100) : "";
  if (!name) return { ok: false, error: "name is required" };

  let redactedCount = 0;
  const stripIdentifiers = Array.isArray(b.stripIdentifiers)
    ? b.stripIdentifiers.filter((x): x is string => typeof x === "string" && x.trim().length >= 3).slice(0, 40)
    : [];
  const cleanStr = (s: string, max: number) => {
    const res = sanitizeTextForBundle(s.trim().slice(0, max), stripIdentifiers);
    redactedCount += res.redactions;
    return res.text;
  };

  const description = typeof b.description === "string" ? cleanStr(b.description, 500) : "";
  const rules = Array.isArray(b.rules)
    ? b.rules.filter((x): x is string => typeof x === "string" && x.trim().length > 0).slice(0, 30).map((x) => cleanStr(x, 300))
    : [];
  const checks = Array.isArray(b.checks)
    ? b.checks.filter((x): x is string => typeof x === "string" && x.trim().length > 0).slice(0, 30).map((x) => cleanStr(x, 300))
    : [];

  const permIn = (b.permissionSettings && typeof b.permissionSettings === "object" && !Array.isArray(b.permissionSettings))
    ? (b.permissionSettings as Record<string, unknown>)
    : {};
  const approvalMode = permIn.approvalMode === "auto" || permIn.approvalMode === "full" ? permIn.approvalMode : "ask";
  const requireHumanApprovalFor = Array.isArray(permIn.requireHumanApprovalFor)
    ? permIn.requireHumanApprovalFor.filter((x): x is string => typeof x === "string" && x.trim().length > 0).slice(0, 20).map((x) => x.trim().slice(0, 80))
    : ["pricing", "sending", "spending", "deployment"];

  const files: ToolBundleFile[] = [];
  const excludedFiles: string[] = [];
  if (Array.isArray(b.files)) {
    for (const rawFile of b.files.slice(0, 40)) {
      if (!rawFile || typeof rawFile !== "object") continue;
      const f = rawFile as Record<string, unknown>;
      const path = typeof f.path === "string" ? f.path.trim().slice(0, 200) : "";
      const content = typeof f.content === "string" ? f.content : "";
      if (!path) continue;
      if (isExcludedCustomerFile(path)) {
        excludedFiles.push(path);
        continue;
      }
      files.push({ path, content: cleanStr(content, 20_000) });
    }
  }

  const fictionalFixtures: ToolBundleFixture[] | undefined = Array.isArray(b.fictionalFixtures)
    ? b.fictionalFixtures
        .filter((fx): fx is Record<string, unknown> => Boolean(fx) && typeof fx === "object" && !Array.isArray(fx))
        .slice(0, 20)
        .map((fx, i) => ({
          name: typeof fx.name === "string" && fx.name.trim() ? cleanStr(fx.name, 120) : `fixture-${i + 1}`,
          input: fx.input && typeof fx.input === "object" && !Array.isArray(fx.input)
            ? JSON.parse(cleanStr(JSON.stringify(fx.input), 4_000)) as Record<string, unknown>
            : {},
          expectedOutcome: typeof fx.expectedOutcome === "string" ? cleanStr(fx.expectedOutcome, 200) : "needs-approval",
        }))
    : undefined;
  const sourceProposalId = typeof b.sourceProposalId === "string" && b.sourceProposalId.trim()
    ? b.sourceProposalId.trim().slice(0, 80)
    : undefined;

  const bundle: BusinessToolBundle = {
    id: `tool-${randomUUID().slice(0, 8)}`,
    name,
    description,
    ...(sourceProposalId ? { sourceProposalId } : {}),
    rules,
    checks,
    ...(fictionalFixtures?.length ? { fictionalFixtures } : {}),
    permissionSettings: { approvalMode, requireHumanApprovalFor },
    files,
    excludedFiles,
    redactedCount,
    version: typeof b.version === "number" && Number.isInteger(b.version) && b.version >= 1 ? b.version : 1,
    createdAt: now,
  };

  const next = [bundle, ...readToolBundles(dir)].slice(0, MAX_BUNDLES);
  writeAtomicJson(bundlesFile(dir), next);
  return { ok: true, bundle };
}

export function deleteToolBundle(dir: string, id: string): boolean {
  const existing = readToolBundles(dir);
  const next = existing.filter((b) => b.id !== id);
  if (next.length === existing.length) return false;
  writeAtomicJson(bundlesFile(dir), next);
  return true;
}

/** Saves an approved, replay-tested learning proposal as a sanitized reusable project tool bundle. */
export function packageApprovedRuleAsTool(
  dir: string,
  input: {
    proposalId: string;
    name?: string;
    checks?: string[];
    fictionalFixtures?: ToolBundleFixture[];
    stripIdentifiers?: string[];
    extraFiles?: ToolBundleFile[];
  },
  now = Date.now(),
): { ok: true; bundle: BusinessToolBundle; cleanliness: ToolBundleCleanlinessReport } | { ok: false; status: number; error: string } {
  const proposal = listLearningProposals(dir).find((p) => p.id === input.proposalId);
  if (!proposal) return { ok: false, status: 404, error: "No such learning proposal" };
  if (proposal.status !== "approved" || proposal.decision?.verdict !== "keep") {
    return { ok: false, status: 409, error: "Rule must be replay-tested and approved before saving as a reusable project tool." };
  }
  const defaultFixtures: ToolBundleFixture[] = [
    {
      name: "same-address-distinct-unit",
      input: { jobId: "SAMPLE-01", address: "100 Sample Way", unit: "Unit B", opening: "Opening 1", widthIn: 36, heightIn: 80 },
      expectedOutcome: "separate-record",
    },
    {
      name: "matching-job-unit-opening-revision",
      input: { jobId: "SAMPLE-01", address: "100 Sample Way", unit: "Unit A", opening: "Opening 1", widthIn: 38, heightIn: 80 },
      expectedOutcome: "review-revision",
    },
  ];
  const out = packageBusinessTool(
    dir,
    {
      name: input.name?.trim() || `${proposal.title} Tool`,
      description: `Reusable ${proposal.kind} packaged from approved rule ${proposal.id}. Customer details stripped.`,
      sourceProposalId: proposal.id,
      version: 1,
      rules: [proposal.activeContent, "Refer incomplete identifiers to the owner.", "Leave pricing and outbound sending to the owner."],
      checks: input.checks?.length
        ? input.checks
        : ["Suppress exact duplicates across restart", "Require job, unit, and opening match for revisions", "Keep local approval separate from sending"],
      fictionalFixtures: input.fictionalFixtures?.length ? input.fictionalFixtures : defaultFixtures,
      permissionSettings: {
        approvalMode: "ask",
        requireHumanApprovalFor: ["pricing", "sending", "revision-confirm"],
      },
      stripIdentifiers: input.stripIdentifiers ?? [],
      files: [
        { path: `rules/${proposal.targetKey.replace(/[^a-z0-9_-]/gi, "-")}.md`, content: `# ${proposal.title}\n\n${proposal.activeContent}\n` },
        ...(input.extraFiles ?? []),
      ],
    },
    now,
  );
  if (!out.ok) return { ok: false, status: 400, error: out.error };
  const cleanliness = inspectToolBundleCleanliness(out.bundle, input.stripIdentifiers ?? []);
  return { ok: true, bundle: out.bundle, cleanliness };
}

/** Imports a previously packaged, inspected bundle into a clean target project dataDir without copying case data. */
export function importToolBundleIntoProject(
  targetDataDir: string,
  bundle: BusinessToolBundle,
  options?: { forbiddenTerms?: readonly string[]; now?: number },
): { ok: true; bundle: BusinessToolBundle; cleanliness: ToolBundleCleanlinessReport } | { ok: false; status: number; error: string; findings?: ToolBundleCleanlinessReport["findings"] } {
  const cleanliness = inspectToolBundleCleanliness(bundle, options?.forbiddenTerms ?? []);
  if (!cleanliness.clean) {
    return {
      ok: false,
      status: 409,
      error: `Refusing to import tool bundle containing sensitive or customer-specific data (${cleanliness.findings.length} finding(s)).`,
      findings: cleanliness.findings,
    };
  }
  const imported: BusinessToolBundle = {
    ...bundle,
    id: `tool-imp-${randomUUID().slice(0, 8)}`,
    createdAt: options?.now ?? Date.now(),
  };
  const next = [imported, ...readToolBundles(targetDataDir)].slice(0, MAX_BUNDLES);
  writeAtomicJson(bundlesFile(targetDataDir), next);
  return { ok: true, bundle: imported, cleanliness };
}
