// Which file a tool call worked on, relative to the session folder, so the transcript can open it in the file view.
const KEYS = ["file_path", "filePath", "path", "notebook_path"] as const;

export function toolFilePath(input: string, cwd: string | null): string | null {
  if (!cwd) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(input); } catch { return null; }
  if (!parsed || typeof parsed !== "object") return null;
  const raw = KEYS.map((k) => (parsed as Record<string, unknown>)[k]).find((v): v is string => typeof v === "string" && v.trim() !== "");
  if (!raw) return null;
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
  const file = norm(raw), root = norm(cwd);
  const absolute = /^([a-zA-Z]:)?\//.test(file);
  if (!absolute) return file.split("/").includes("..") ? null : file.replace(/^\.\//, "");
  const same = (a: string, b: string) => (/^[a-zA-Z]:/.test(root) ? a.toLowerCase() === b.toLowerCase() : a === b);
  if (!same(file.slice(0, root.length), root) || file[root.length] !== "/") return null;
  return file.slice(root.length + 1);
}
