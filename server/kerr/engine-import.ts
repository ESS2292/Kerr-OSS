// Kerr imports the engines OpenMausBot already installed (npm tools, own-account provider homes) and the
// per-engine CLI settings, by copying. Kerr never reads OpenMausBot's folder at runtime and never writes to it.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cp, lstat, readlink, rename, rm, stat, symlink } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

export type ImportReport = {
  ran: boolean;
  at: string;
  copied: string[];
  settings: string[];
  skipped: { what: string; why: string }[];
};

export type ImportOptions = {
  ombDir: string;
  kerrDir: string;
  currentCli: (instanceId: string) => string | undefined;
  setCli: (instanceId: string, cli: string) => boolean;
};

const MARKER = ["kerr", "engine-import.json"];

/** Only what an engine needs to run: the npm-installed CLIs and the small own-account homes. Big caches
 * (antigravity's browser profile, downloaded models, jdk) are left out: Kerr installs or signs in to those itself. */
export const ENGINE_UNITS = ["tools/npm", "providers/codex-own", "providers/claude-own", "providers/opencode", "providers/pi-own"] as const;

function copyUnits(ombDir: string): string[] {
  return ENGINE_UNITS.filter((unit) => existsSync(join(ombDir, ...unit.split("/"))));
}

function ombClis(ombDir: string, skipped: ImportReport["skipped"]): Record<string, string> {
  const path = join(ombDir, "config.json");
  if (!existsSync(path)) return {};
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { instances?: Record<string, { config?: { cli?: unknown } }> };
    const out: Record<string, string> = {};
    for (const [id, entry] of Object.entries(parsed.instances ?? {})) {
      const cli = entry?.config?.cli;
      if (typeof cli === "string" && cli.trim()) out[id] = cli.trim();
    }
    return out;
  } catch {
    skipped.push({ what: "OpenMausBot settings", why: "unreadable" });
    return {};
  }
}

/** Rewrites any path inside OpenMausBot's folder to the same path inside Kerr's, so nothing is shared. */
function rehome(cli: string, ombDir: string, kerrDir: string): string {
  const variants = new Set([ombDir, ombDir.replaceAll("\\", "/"), ombDir.replaceAll("/", "\\")]);
  let out = cli;
  for (const v of variants) out = out.split(v).join(kerrDir);
  return out;
}

export async function importEnginesFromOpenMausBot(opts: ImportOptions): Promise<ImportReport> {
  const { ombDir, kerrDir } = opts;
  const report: ImportReport = { ran: true, at: new Date().toISOString(), copied: [], settings: [], skipped: [] };
  if (!existsSync(ombDir)) {
    report.skipped.push({ what: "OpenMausBot", why: "not found" });
    return remember(kerrDir, report);
  }
  if (resolve(ombDir) === resolve(kerrDir)) {
    report.skipped.push({ what: "OpenMausBot", why: "same folder as Kerr" });
    return remember(kerrDir, report);
  }
  for (const unit of copyUnits(ombDir)) {
    const target = join(kerrDir, ...unit.split("/"));
    if (existsSync(target)) {
      report.skipped.push({ what: unit, why: "already present" });
      continue;
    }
    // Copy beside the target and rename at the end, so a copy cut short never reads as "already present".
    const staging = `${target}.kerr-importing`;
    try {
      await rm(staging, { recursive: true, force: true });
      const source = join(ombDir, ...unit.split("/"));
      const links: { at: string; to: string }[] = [];
      // Links are left out of the copy and made again after it: on Windows a plain symlink needs admin rights or
      // Developer Mode (EPERM), while a directory junction does not.
      await cp(source, staging, {
        recursive: true, force: false, errorOnExist: false,
        filter: async (src) => {
          if (!(await lstat(src)).isSymbolicLink()) return true;
          links.push({ at: join(staging, relative(source, src)), to: rehome(await readlink(src), ombDir, kerrDir) });
          return false;
        },
      });
      for (const link of links) await relink(link.at, link.to);
      await rename(staging, target);
      report.copied.push(unit);
    } catch (error) {
      await rm(staging, { recursive: true, force: true }).catch(() => undefined);
      report.skipped.push({ what: unit, why: error instanceof Error ? error.message : String(error) });
    }
  }
  for (const [id, cli] of Object.entries(ombClis(ombDir, report.skipped))) {
    if (opts.currentCli(id)) {
      report.skipped.push({ what: id, why: "already set" });
      continue;
    }
    if (opts.setCli(id, rehome(cli, ombDir, kerrDir))) report.settings.push(id);
    else report.skipped.push({ what: id, why: "engine not known to Kerr" });
  }
  return remember(kerrDir, report);
}

/** Makes a link again: a junction for a folder, a symlink otherwise, and a copy of the file when Windows refuses the link. */
async function relink(at: string, to: string): Promise<void> {
  const absolute = isAbsolute(to) ? to : resolve(dirname(at), to);
  if (!existsSync(absolute)) return; // a link to nothing carries nothing worth keeping
  const isDir = await stat(absolute).then((s) => s.isDirectory(), () => false);
  try {
    await symlink(isDir ? absolute : to, at, isDir ? "junction" : "file");
  } catch (error) {
    if (isDir) throw error;
    await cp(absolute, at, { force: false, errorOnExist: false });
  }
}

function remember(kerrDir: string, report: ImportReport): ImportReport {
  try {
    mkdirSync(join(kerrDir, MARKER[0]), { recursive: true });
    writeFileSync(join(kerrDir, ...MARKER), JSON.stringify(report, null, 2));
  } catch { /* the report is still returned */ }
  return report;
}

export function lastImportReport(kerrDir: string): ImportReport | null {
  try {
    return JSON.parse(readFileSync(join(kerrDir, ...MARKER), "utf8")) as ImportReport;
  } catch {
    return null;
  }
}
