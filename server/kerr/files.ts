// The Code tab's files pane: list, read and save files inside a session's folder. Every path is resolved through links and
// must stay inside the folder; saves only land when the file is still what the editor loaded.
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export const MAX_READ = 1_000_000;
const HIDDEN = new Set([".git", "node_modules"]);

export type Entry = { name: string; path: string; kind: "dir" | "file"; size?: number };
type Fail = { ok: false; error: string; status?: number };

const inside = (root: string, target: string) => {
  const rel = relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel) && !rel.split(sep).includes(".."));
};

/** The real path of `rel` inside `cwd`, or why not. For a file that does not exist yet, its folder must. */
function locate(cwd: string, rel: string, mustExist = true): { ok: true; root: string; full: string } | Fail {
  if (!isAbsolute(cwd) || !existsSync(cwd)) return { ok: false, error: "That folder does not exist" };
  const root = realpathSync(cwd);
  const asked = resolve(root, rel || ".");
  if (!inside(root, asked)) return { ok: false, error: "That path is outside the session folder" };
  if (!existsSync(asked)) {
    if (mustExist) return { ok: false, error: "No such file", status: 404 };
    const parent = dirname(asked);
    if (!existsSync(parent) || !inside(root, realpathSync(parent))) return { ok: false, error: "That path is outside the session folder" };
    return { ok: true, root, full: asked };
  }
  const real = realpathSync(asked);
  if (!inside(root, real)) return { ok: false, error: "That path is outside the session folder" };
  return { ok: true, root, full: real };
}

const toRel = (root: string, full: string) => relative(root, full).split(sep).join("/");

export function listDir(cwd: string, rel: string): { ok: true; entries: Entry[] } | Fail {
  const at = locate(cwd, rel);
  if (!at.ok) return at;
  if (!statSync(at.full).isDirectory()) return { ok: false, error: "That is not a folder" };
  const entries: Entry[] = [];
  for (const name of readdirSync(at.full)) {
    if (HIDDEN.has(name)) continue;
    const full = join(at.full, name);
    let kind: Entry["kind"], size: number | undefined;
    try {
      const link = lstatSync(full);
      const st = link.isSymbolicLink() ? statSync(full) : link;
      if (link.isSymbolicLink() && !inside(at.root, realpathSync(full))) continue;
      kind = st.isDirectory() ? "dir" : "file";
      size = kind === "file" ? st.size : undefined;
    } catch { continue; }
    entries.push({ name, path: toRel(at.root, full), kind, ...(size !== undefined ? { size } : {}) });
  }
  entries.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) : a.kind === "dir" ? -1 : 1));
  return { ok: true, entries };
}

export function readText(cwd: string, rel: string): { ok: true; text: string } | Fail {
  const at = locate(cwd, rel);
  if (!at.ok) return at;
  const st = statSync(at.full);
  if (!st.isFile()) return { ok: false, error: "That is not a file" };
  if (st.size > MAX_READ) return { ok: false, error: "That file is too large to open here (over 1 MB)" };
  const buf = readFileSync(at.full);
  if (buf.includes(0)) return { ok: false, error: "That is not a text file" };
  return { ok: true, text: buf.toString("utf8") };
}

/** Saves `text` when the file still holds `base`; `base: null` creates a file that must not exist yet. */
export function writeText(cwd: string, rel: string, text: string, base: string | null): { ok: true } | Fail {
  if (text.length > MAX_READ) return { ok: false, error: "That text is too large to save here (over 1 MB)" };
  const at = locate(cwd, rel, false);
  if (!at.ok) return at;
  const exists = existsSync(at.full);
  if (base === null ? exists : !exists || readFileSync(at.full, "utf8") !== base) return { ok: false, error: "The file changed since you opened it", status: 409 };
  writeFileSync(at.full, text);
  return { ok: true };
}
