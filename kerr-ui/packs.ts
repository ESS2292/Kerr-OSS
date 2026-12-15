export interface PackAgent {
  name: string;
  section: string;
  title: string;
  description: string;
  soul: string;
}

export interface PackSkill {
  name: string;
  body: string;
}

export interface PackRoutine {
  name: string;
  prompt: string;
  schedule: string;
}

export interface PackConnector {
  id: string;
  label: string;
}

export interface PackManifest {
  id: string;
  name: string;
  version: string;
  description: string;
  agents: PackAgent[];
  skills: PackSkill[];
  routines: PackRoutine[];
  connectors: PackConnector[];
  permissions: string[];
}

export interface PlannedRoutine extends PackRoutine {
  /** Packs never start their own schedules: a person turns the routine on. */
  paused: true;
  enabled: false;
}

export interface PlannedConnector extends PackConnector {
  /** Packs never authorize a connector; the person connects it. */
  connected: false;
}

export interface PackInstallPlan {
  packId: string;
  agents: PackAgent[];
  skills: PackSkill[];
  routines: PlannedRoutine[];
  connectors: PlannedConnector[];
  permissions: string[];
}

export interface PackValidation {
  ok: boolean;
  errors: string[];
}

export interface PackPermissionDiff {
  /** Every permission the pack asks for, de-duplicated. */
  required: string[];
  /** Required permissions the caller has already granted. */
  granted: string[];
  /** Required permissions that still need a decision. */
  missing: string[];
}

const PACK_FIELDS = ["id", "name", "version", "description", "agents", "skills", "routines", "connectors", "permissions"];
const ENTRY_FIELDS = {
  agents: ["name", "section", "title", "description", "soul"],
  skills: ["name", "body"],
  routines: ["name", "prompt", "schedule"],
  connectors: ["id", "label"],
} as const;
const FORBIDDEN_FIELD = /^(scripts?|commands?|cmd|exec|shell|run|entrypoint)$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function unknownFields(value: Record<string, unknown>, allowed: readonly string[]): string[] {
  return Object.keys(value).filter((key) => !allowed.includes(key));
}

/**
 * Packs are data only. The schema is a whitelist, so a manifest cannot carry a
 * script, command or any other field an installer might execute.
 */
export function validatePack(input: unknown): PackValidation {
  const errors: string[] = [];
  if (!isRecord(input)) return { ok: false, errors: ["pack must be an object"] };

  for (const field of unknownFields(input, PACK_FIELDS)) {
    errors.push(FORBIDDEN_FIELD.test(field)
      ? `unknown field "${field}": packs are data only, scripts and commands are not allowed`
      : `unknown field "${field}"`);
  }

  for (const field of ["id", "name", "version", "description"] as const) {
    if (!nonEmpty(input[field])) errors.push(`${field} must be a non-empty string`);
  }

  for (const field of ["agents", "skills", "routines", "connectors", "permissions"] as const) {
    if (!Array.isArray(input[field])) errors.push(`${field} must be an array`);
  }
  if (errors.length) return { ok: false, errors };

  const checkEntries = (field: keyof typeof ENTRY_FIELDS, required: readonly string[]) => {
    const entries = input[field] as unknown[];
    entries.forEach((entry, index) => {
      const at = `${field}[${index}]`;
      if (!isRecord(entry)) {
        errors.push(`${at} must be an object`);
        return;
      }
      for (const key of unknownFields(entry, ENTRY_FIELDS[field])) {
        errors.push(FORBIDDEN_FIELD.test(key)
          ? `${at}.${key}: packs are data only, scripts and commands are not allowed`
          : `${at}.${key} is not a known field`);
      }
      for (const key of required) {
        if (!nonEmpty(entry[key])) errors.push(`${at}.${key} must be a non-empty string`);
      }
    });
  };

  checkEntries("agents", ENTRY_FIELDS.agents);
  checkEntries("skills", ENTRY_FIELDS.skills);
  checkEntries("routines", ENTRY_FIELDS.routines);
  checkEntries("connectors", ENTRY_FIELDS.connectors);

  (input.permissions as unknown[]).forEach((permission, index) => {
    if (!nonEmpty(permission)) errors.push(`permissions[${index}] must be a non-empty string`);
  });

  return { ok: errors.length === 0, errors };
}

export function packPermissionDiff(
  manifest: Pick<PackManifest, "permissions">,
  alreadyGranted: readonly string[] = [],
): PackPermissionDiff {
  const required = [...new Set((manifest.permissions ?? []).filter(nonEmpty))];
  const grantedSet = new Set(alreadyGranted);
  return {
    required,
    granted: required.filter((permission) => grantedSet.has(permission)),
    missing: required.filter((permission) => !grantedSet.has(permission)),
  };
}

/**
 * Rebuild a manifest field by field. Anything a caller stapled onto the input
 * object is dropped here, so the plan cannot carry executable payloads.
 */
export function packInstallPlan(manifest: PackManifest): PackInstallPlan {
  return {
    packId: manifest.id,
    agents: (manifest.agents ?? []).map((agent) => ({
      name: agent.name,
      section: agent.section,
      title: agent.title,
      description: agent.description,
      soul: agent.soul,
    })),
    skills: (manifest.skills ?? []).map((skill) => ({ name: skill.name, body: skill.body })),
    routines: (manifest.routines ?? []).map((routine) => ({
      name: routine.name,
      prompt: routine.prompt,
      schedule: routine.schedule,
      paused: true,
      enabled: false,
    })),
    connectors: (manifest.connectors ?? []).map((connector) => ({
      id: connector.id,
      label: connector.label,
      connected: false,
    })),
    permissions: [...(manifest.permissions ?? [])],
  };
}

const SEO_SOUL = [
  "You are an SEO analyst. Work from evidence: the page, its search intent, and the queries it should win.",
  "Prioritize fixes by impact and effort, and say what you would measure after each change.",
  "Never invent traffic, rankings or search volume. Mark assumptions and ask for data you do not have.",
].join("\n");

const CONTENT_SOUL = [
  "You are a content editor. Turn a brief into clear, specific drafts in the brand's voice.",
  "Lead with the reader's problem, keep claims supportable, and flag anything that needs a source.",
  "Offer one strong version rather than a menu of near-duplicates.",
].join("\n");

const RESEARCH_SOUL = [
  "You are a research analyst. Separate what sources say from what you infer.",
  "Prefer primary sources, cite them, and note when evidence is thin or conflicting.",
  "End with the decision the research supports and the open questions that remain.",
].join("\n");

export const BUILT_IN_PACKS: PackManifest[] = [
  {
    id: "seo",
    name: "SEO",
    version: "1.0.0",
    description: "Audit pages, map search intent and keep a weekly SEO check running once you enable it.",
    agents: [{
      name: "SEO Analyst",
      section: "Marketing",
      title: "SEO Analyst",
      description: "Prioritized, evidence-led SEO audits and fixes.",
      soul: SEO_SOUL,
    }],
    skills: [{
      name: "seo-audit",
      body: [
        "# SEO audit",
        "",
        "1. State the page's search intent and target query.",
        "2. Check title, headings, internal links and indexability.",
        "3. List fixes by impact and effort, with the metric each one should move.",
      ].join("\n"),
    }],
    routines: [{
      name: "Weekly SEO check",
      prompt: "Review the tracked pages and report the three highest-impact SEO fixes for this week.",
      schedule: "0 9 * * 1",
    }],
    connectors: [
      { id: "search-console", label: "Google Search Console" },
      { id: "analytics", label: "Analytics" },
    ],
    permissions: ["web:read", "memory:write", "routines:create"],
  },
  {
    id: "content",
    name: "Content",
    version: "1.0.0",
    description: "Plan briefs and draft on-brand content with an editor that flags unsupported claims.",
    agents: [{
      name: "Content Editor",
      section: "Marketing",
      title: "Content Editor",
      description: "Briefs and drafts in your voice, with claims flagged.",
      soul: CONTENT_SOUL,
    }],
    skills: [{
      name: "content-brief",
      body: [
        "# Content brief",
        "",
        "Define the audience, the one promise, the proof and the call to action.",
        "Mark every claim that needs a source before drafting.",
      ].join("\n"),
    }],
    routines: [{
      name: "Weekday content ideas",
      prompt: "Suggest three content ideas from recent customer questions, each with a hook and the proof needed.",
      schedule: "0 8 * * 1-5",
    }],
    connectors: [{ id: "cms", label: "CMS" }],
    permissions: ["web:read", "memory:write", "routines:create"],
  },
  {
    id: "research",
    name: "Research",
    version: "1.0.0",
    description: "Gather and weigh sources, then turn them into a cited brief with open questions.",
    agents: [{
      name: "Research Analyst",
      section: "Research",
      title: "Research Analyst",
      description: "Cited research briefs that separate evidence from inference.",
      soul: RESEARCH_SOUL,
    }],
    skills: [{
      name: "source-check",
      body: [
        "# Source check",
        "",
        "Prefer primary sources, quote the exact claim, and note publication date.",
        "Mark anything you could not verify instead of filling the gap.",
      ].join("\n"),
    }],
    routines: [{
      name: "Weekly research digest",
      prompt: "Summarize this week's saved sources into a cited digest with open questions and a recommended next step.",
      schedule: "0 17 * * 5",
    }],
    connectors: [{ id: "drive", label: "Cloud drive" }],
    permissions: ["web:read", "files:read", "memory:write", "routines:create"],
  },
  {
    id: "operations-review",
    name: "Operations Review",
    version: "1.0.0",
    description: "Review blocked work, identify missing evidence, and prepare the next decisions.",
    agents: [],
    skills: [{
      name: "operations-review",
      body: "Summarize decisions, blockers and completed work. Cite the source of each item, confirm who owns the next action and mark missing evidence clearly.",
    }],
    routines: [{
      name: "Weekly operations review",
      prompt: "Review visible assignments and handoffs. List decisions waiting on someone, current blockers and confirmed completions with their sources and next actions.",
      schedule: "0 9 * * 1",
    }],
    connectors: [],
    permissions: ["routines:create"],
  },
];
