// A session's changes as a star map: each folder is a constellation around its own point on a ring, each changed file a
// star in it, brighter and larger the more lines changed. Laid out from the paths alone, so the same change always draws
// the same sky.
import type { FileChange } from "./diff-view";

export interface Star { path: string; name: string; group: string; x: number; y: number; r: number; glow: number; status: FileChange["status"]; added: number; removed: number }
export interface Group { name: string; x: number; y: number; stars: Star[] }

const hash = (text: string) => {
  let h = 2166136261;
  for (const ch of text) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
  return h;
};

/** Lines added and removed in one file. */
export function churn(file: FileChange): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const hunk of file.hunks) for (const line of hunk.lines) {
    if (line.startsWith("+")) added++;
    else if (line.startsWith("-")) removed++;
  }
  return { added, removed };
}

/** The folder a file is grouped under: its first two path parts, or "." for files at the top. */
export function groupOf(path: string): string {
  const parts = path.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts.length <= 1 ? "." : parts.slice(0, Math.min(2, parts.length - 1)).join("/");
}

/** Positions in a 0..100 square: groups on a ring (one group sits in the middle), stars scattered around their group. */
export function constellation(files: FileChange[]): Group[] {
  const byGroup = new Map<string, FileChange[]>();
  for (const f of files) byGroup.set(groupOf(f.path), [...(byGroup.get(groupOf(f.path)) ?? []), f]);
  const names = [...byGroup.keys()].sort();
  const most = Math.max(1, ...files.map((f) => { const c = churn(f); return c.added + c.removed; }));
  return names.map((name, gi) => {
    const angle = (gi / names.length) * Math.PI * 2 + (hash(name) % 100) / 400;
    const ring = names.length === 1 ? 0 : 30;
    const gx = 50 + Math.cos(angle) * ring;
    const gy = 50 + Math.sin(angle) * ring * 0.82;
    const members = byGroup.get(name)!.sort((a, b) => a.path.localeCompare(b.path));
    const spread = Math.min(18, 7 + members.length * 1.6);
    const stars = members.map((f, i) => {
      const h = hash(f.path);
      const a = i === 0 && members.length > 1 ? 0 : ((h % 360) * Math.PI) / 180;
      const d = members.length === 1 ? 0 : spread * (0.35 + ((h >>> 9) % 65) / 100);
      const { added, removed } = churn(f);
      const weight = Math.sqrt((added + removed) / most);
      return {
        path: f.path, name: f.path.split(/[\\/]/).pop() ?? f.path, group: name,
        x: Math.max(4, Math.min(96, gx + Math.cos(a) * d)), y: Math.max(4, Math.min(96, gy + Math.sin(a) * d)),
        r: 0.9 + weight * 2.6, glow: 0.35 + weight * 0.65, status: f.status, added, removed,
      };
    });
    return { name, x: gx, y: gy, stars };
  });
}
