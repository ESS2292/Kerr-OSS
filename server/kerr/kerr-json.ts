// Declarative repo-root project configuration (`kerr.json`): worktree defaults, setup/dev/test/settle scripts,
// and preview URLs. Scripts are strictly validated and require explicit approval before execution.
import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, normalize } from "node:path";
import { z } from "zod";

export const KERR_JSON_FILENAME = "kerr.json";
export const KERR_JSON_SCHEMA_URL = "https://raw.githubusercontent.com/ESS2292/Kerr-OSS/main/docs/schemas/kerr.json";
const MAX_CONFIG_BYTES = 64 * 1024;

export type KerrScriptIcon = "play" | "test" | "lint" | "configure" | "build" | "debug";

function safePreviewUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function safeRelativePath(raw: string): boolean {
  const cleaned = raw.trim();
  if (!cleaned || isAbsolute(cleaned) || cleaned.includes("\0")) return false;
  const parts = cleaned.replaceAll("\\", "/").split("/");
  return !parts.some((p) => p === "..");
}

const scriptSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9._-]{1,64}$/).optional(),
  name: z.string().trim().min(1).max(80),
  command: z.string().trim().min(1).max(2000),
  icon: z.enum(["play", "test", "lint", "configure", "build", "debug"]).default("play"),
  runOnWorktreeCreate: z.boolean().default(false),
  async: z.boolean().default(true),
  stopOnSettle: z.boolean().default(false),
  runOnSettle: z.boolean().default(false),
  previewUrl: z.string().trim().max(512).refine(safePreviewUrl, "previewUrl must be an http:// or https:// URL").optional(),
  autoOpenPreview: z.boolean().default(false),
}).strict();

const kerrJsonSchema = z.object({
  $schema: z.string().max(512).optional(),
  iconPath: z.string().trim().min(1).max(240).refine(safeRelativePath, "iconPath must stay inside the project folder").optional(),
  defaultWorktreeMode: z.enum(["worktree", "local"]).default("worktree"),
  worktreeSubmodules: z.enum(["recursive", "top-level", "none"]).default("recursive"),
  ignoreRepositories: z.array(z.string().trim().min(1).max(240).refine(safeRelativePath, "ignoreRepositories entries must be relative")).max(100).default([]),
  scripts: z.array(scriptSchema).max(50).default([]),
}).strict();

export type KerrProjectScript = z.infer<typeof scriptSchema> & { id: string };
export type KerrProjectConfig = Omit<z.infer<typeof kerrJsonSchema>, "scripts"> & { scripts: KerrProjectScript[] };

function slugifyScriptId(name: string, index: number): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
  return slug || `script-${index + 1}`;
}

export function validateKerrProjectConfig(raw: unknown): { ok: true; config: KerrProjectConfig } | { ok: false; error: string } {
  const parsed = kerrJsonSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const loc = issue?.path?.length ? `${issue.path.join(".")}: ` : "";
    return { ok: false, error: `Invalid kerr.json (${loc}${issue?.message ?? "schema mismatch"})` };
  }
  const seenIds = new Set<string>();
  const scripts: KerrProjectScript[] = parsed.data.scripts.map((s, idx) => {
    const base = s.id ?? slugifyScriptId(s.name, idx);
    let id = base;
    let suffix = 2;
    while (seenIds.has(id)) {
      id = `${base}-${suffix++}`;
    }
    seenIds.add(id);
    return { ...s, id };
  });
  return { ok: true, config: { ...parsed.data, scripts } };
}

export type ReadKerrConfigResult =
  | { found: false; path: string; config: null }
  | { found: true; path: string; config: KerrProjectConfig; error?: undefined }
  | { found: true; path: string; config: null; error: string };

/** Reads and validates `<cwd>/kerr.json` without executing any commands. */
export function readKerrProjectConfig(cwd: string): ReadKerrConfigResult {
  const filePath = join(normalize(cwd), KERR_JSON_FILENAME);
  if (!existsSync(filePath)) return { found: false, path: filePath, config: null };
  try {
    const st = statSync(filePath);
    if (!st.isFile()) return { found: true, path: filePath, config: null, error: "kerr.json is not a regular file" };
    if (st.size > MAX_CONFIG_BYTES) return { found: true, path: filePath, config: null, error: "kerr.json exceeds 64 KiB limit" };
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    const validated = validateKerrProjectConfig(parsed);
    if (!validated.ok) return { found: true, path: filePath, config: null, error: validated.error };
    return { found: true, path: filePath, config: validated.config };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unable to read kerr.json";
    return { found: true, path: filePath, config: null, error: msg };
  }
}

export function findProjectScript(config: KerrProjectConfig, idOrName: string): KerrProjectScript | null {
  const needle = idOrName.trim().toLowerCase();
  if (!needle) return null;
  return config.scripts.find((s) => s.id.toLowerCase() === needle || s.name.toLowerCase() === needle) ?? null;
}

export function worktreeCreateScripts(config: KerrProjectConfig | null): KerrProjectScript[] {
  return config ? config.scripts.filter((s) => s.runOnWorktreeCreate) : [];
}

export function settleScripts(config: KerrProjectConfig | null): KerrProjectScript[] {
  return config ? config.scripts.filter((s) => s.runOnSettle) : [];
}
