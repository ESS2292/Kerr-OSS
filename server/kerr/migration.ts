// Finds the prompt and memory files other harnesses keep on this computer. Only markdown is importable:
// JSON/TOML config is listed for visibility but never read into a prompt, so credentials cannot leak.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";

export type MigrationKind = "memory" | "config";

export interface MigrationCandidate {
  id: string;
  harness: string;
  kind: MigrationKind;
  title: string;
  path: string;
  bytes: number;
  preview: string;
  content?: string;
}

type Source = { harness: string; dir: string; files?: string[]; dirs?: string[] };

const SOURCES: Source[] = [
  { harness: "Claude Code", dir: ".claude", files: ["CLAUDE.md", "settings.json"], dirs: ["commands", "agents"] },
  { harness: "Codex", dir: ".codex", files: ["AGENTS.md", "instructions.md", "config.toml"] },
  { harness: "Cursor", dir: ".cursor", files: ["mcp.json"], dirs: ["rules"] },
  { harness: "OpenCode", dir: join(".config", "opencode"), files: ["AGENTS.md", "opencode.json"] },
  { harness: "Windsurf", dir: join(".codeium", "windsurf"), files: ["mcp_config.json"] },
  { harness: "Continue", dir: ".continue", files: ["config.json"] },
];

const idFor = (relative: string) => Buffer.from(relative, "utf8").toString("base64url");
const titleFor = (path: string) => path.split(/[\\/]/).pop()!.replace(/\.(md|mdc|json|toml)$/i, "");

function safeRead(path: string, max = 64 * 1024): string {
  try {
    const body = readFileSync(path, "utf8");
    return body.length > max ? body.slice(0, max) : body;
  } catch {
    return "";
  }
}

function candidate(harness: string, root: string, path: string): MigrationCandidate | null {
  try {
    const stat = statSync(path);
    if (!stat.isFile()) return null;
    const rel = relative(root, path);
    const isMarkdown = /\.(md|mdc)$/i.test(path);
    const content = isMarkdown ? safeRead(path) : undefined;
    return {
      id: idFor(rel),
      harness,
      kind: isMarkdown ? "memory" : "config",
      title: titleFor(path),
      path,
      bytes: stat.size,
      preview: content ? content.replace(/\s+/g, " ").trim().slice(0, 180) : "",
      ...(content !== undefined ? { content } : {}),
    };
  } catch {
    return null;
  }
}

function markdownIn(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.(md|mdc)$/i.test(entry.name))
      .map((entry) => join(dir, entry.name));
  } catch {
    return [];
  }
}

export function scanMigrationSources(home: string = homedir()): MigrationCandidate[] {
  const out: MigrationCandidate[] = [];
  for (const source of SOURCES) {
    const root = join(home, source.dir);
    for (const file of source.files ?? []) {
      const found = candidate(source.harness, home, join(root, file));
      if (found) out.push(found);
    }
    for (const dir of source.dirs ?? []) {
      for (const file of markdownIn(join(root, dir))) {
        const found = candidate(source.harness, home, file);
        if (found) out.push(found);
      }
    }
  }
  return out;
}

export function readMigrationCandidate(home: string, id: string): MigrationCandidate | null {
  return scanMigrationSources(home).find((candidate) => candidate.id === id) ?? null;
}
