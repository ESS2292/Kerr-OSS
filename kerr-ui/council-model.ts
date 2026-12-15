// Council Model presets: an explicit set of reference models plus the one model
// that writes the answer. Pure data and helpers; no model calls happen here.

export interface CouncilModel {
  instanceId: string;
  model: string;
}

export interface CouncilPreset {
  id: string;
  name: string;
  references: CouncilModel[];
  aggregator: CouncilModel;
}

export interface CouncilValidation {
  ok: boolean;
  errors: string[];
}

/** Longest prompt handed to a council. Matches the server-side input cap. */
export const COUNCIL_PROMPT_CAP = 12_000;
/** A council stays small enough that its fan-out cost stays visible. */
export const MAX_COUNCIL_REFERENCES = 4;

const COUNCIL_FIELDS = ["id", "name", "references", "aggregator"];
const MODEL_FIELDS = ["instanceId", "model"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function unknownFields(value: Record<string, unknown>, allowed: readonly string[]): string[] {
  return Object.keys(value).filter((key) => !allowed.includes(key));
}

function validateModel(value: unknown, at: string, errors: string[]): void {
  if (!isRecord(value)) {
    errors.push(`${at} must be an object`);
    return;
  }
  for (const key of unknownFields(value, MODEL_FIELDS)) errors.push(`${at}.${key} is not a known field`);
  for (const field of MODEL_FIELDS) {
    if (!nonEmpty(value[field])) errors.push(`${at}.${field} must be a non-empty string`);
  }
}

/** Validates the preset shape so a picker never offers a council that cannot run. */
export function validateCouncil(input: unknown): CouncilValidation {
  if (!isRecord(input)) return { ok: false, errors: ["council must be an object"] };
  const errors: string[] = [];
  for (const key of unknownFields(input, COUNCIL_FIELDS)) errors.push(`${key} is not a known field`);
  for (const field of ["id", "name"] as const) {
    if (!nonEmpty(input[field])) errors.push(`${field} must be a non-empty string`);
  }
  if (!Array.isArray(input.references)) {
    errors.push("references must be an array");
  } else {
    if (input.references.length === 0) errors.push("references must include at least one model");
    if (input.references.length > MAX_COUNCIL_REFERENCES) {
      errors.push(`references must include at most ${MAX_COUNCIL_REFERENCES} models`);
    }
    input.references.forEach((reference, index) => validateModel(reference, `references[${index}]`, errors));
  }
  validateModel(input.aggregator, "aggregator", errors);
  return { ok: errors.length === 0, errors };
}

/** Shows fan-out before the person chooses: how many models answer, and what it costs. */
export function councilCostLabel(preset: Pick<CouncilPreset, "references">): string {
  const models = preset.references.length + 1;
  if (models <= 2) return `${models} models · Lower cost`;
  return `${models} models · 1 answer`;
}

/** Builds the bounded request a council runs, naming the fan-out for the caller. */
export function councilPrompt(preset: CouncilPreset, prompt: string): string {
  const request = prompt.trim();
  if (!request) return "";
  const references = preset.references.map((model) => `${model.instanceId}/${model.model}`).join(", ");
  const header = [
    `Council: ${preset.name}`,
    `References: ${references}`,
    `Aggregator: ${preset.aggregator.instanceId}/${preset.aggregator.model}`,
    "",
    "Request:",
  ].join("\n");
  const room = Math.max(0, COUNCIL_PROMPT_CAP - header.length - 1);
  return `${header}\n${request.slice(0, room)}`.slice(0, COUNCIL_PROMPT_CAP);
}

export const BUILT_IN_COUNCILS: CouncilPreset[] = [
  {
    id: "review",
    name: "Review",
    references: [
      { instanceId: "claude", model: "claude-sonnet-4-5" },
      { instanceId: "google", model: "gemini-2.5-pro" },
    ],
    aggregator: { instanceId: "openai", model: "gpt-5" },
  },
  {
    id: "fast",
    name: "Fast",
    references: [{ instanceId: "claude", model: "claude-haiku-4-5" }],
    aggregator: { instanceId: "openai", model: "gpt-5-mini" },
  },
];
export interface CouncilModelOption {
  instanceId: string;
  model: string;
}

/**
 * Builds usable presets from the models this Kerr can actually run. Distinct
 * engines come first so a council does not quietly fan out to the same engine.
 * Returns an empty list when fewer than two models are available.
 */
export function councilPresetsFor(models: readonly CouncilModelOption[]): CouncilPreset[] {
  const picked: CouncilModelOption[] = [];
  const seenEngines = new Set<string>();
  const seenModels = new Set<string>();
  for (const model of models) {
    const instanceId = model.instanceId?.trim();
    const id = model.model?.trim();
    if (!instanceId || !id) continue;
    const key = `${instanceId}/${id}`;
    if (seenModels.has(key)) continue;
    seenModels.add(key);
    if (seenEngines.has(instanceId) && picked.length >= 2) continue;
    seenEngines.add(instanceId);
    picked.push({ instanceId, model: id });
    if (picked.length === 4) break;
  }
  if (picked.length < 2) return [];
  const [aggregator, ...references] = picked;
  const reviewRefs = references.slice(0, 3);
  const fastRef = references.slice(0, 1);
  return [
    { id: "review", name: "Review", references: reviewRefs, aggregator: aggregator! },
    { id: "fast", name: "Fast", references: fastRef, aggregator: aggregator! },
  ];
}
