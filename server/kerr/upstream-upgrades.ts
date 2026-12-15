// Automatic upstream upgrade checker for OpenMausBot (MausBot) and OpenCode.
// Checks GitHub releases/commits on a 12-hour cadence (plus on-demand), compares against Kerr's
// synced upstream commit & pinned/installed OpenCode versions, and persists the latest report locally.
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { OPENCODE_STANDALONE } from "../drivers/acp/opencode-release.ts";
import { findOpenCode } from "./opencode-host.ts";

const execFileAsync = promisify(execFile);

export const MAUSBOT_REPO = "milind-soni/OpenMausBot";
export const OPENCODE_REPO = "anomalyco/opencode";
/** Upstream OpenMausBot commit that Kerr last reviewed & ported fixes from. */
export const DEFAULT_MAUSBOT_SYNCED_SHA = "7621e9c134";
export const DEFAULT_MAUSBOT_SYNCED_LABEL = "0.1.198";
export const UPGRADE_CHECK_INTERVAL_MS = 12 * 60 * 60_000;
const INITIAL_DELAY_MS = 20_000;
const FETCH_TIMEOUT_MS = 10_000;

export interface UpstreamCommitSummary {
  sha: string;
  message: string;
  date: string;
  url: string;
}

export interface MausBotUpgradeStatus {
  repo: string;
  syncedSha: string;
  syncedLabel: string;
  latestSha: string | null;
  latestRelease: string | null;
  aheadBy: number;
  hasUpdate: boolean;
  compareUrl: string | null;
  commits: UpstreamCommitSummary[];
  error: string | null;
}

export interface OpenCodeUpgradeStatus {
  repo: string;
  pinnedVersion: string;
  installedVersion: string | null;
  installedBinary: string | null;
  latestVersion: string | null;
  publishedAt: string | null;
  releaseUrl: string | null;
  notes: string | null;
  pinnedBehind: boolean;
  installedBehind: boolean;
  hasUpdate: boolean;
  error: string | null;
}

export interface UpstreamUpgradesReport {
  checkedAt: number | null;
  checking: boolean;
  autoCheckHours: number;
  mausbot: MausBotUpgradeStatus;
  opencode: OpenCodeUpgradeStatus;
}

interface StoredUpgradeFile {
  checkedAt?: number | null;
  acknowledgedMausbotSha?: string | null;
  mausbot?: MausBotUpgradeStatus;
  opencode?: OpenCodeUpgradeStatus;
}

/** Compares two semver strings (ignoring leading `v`). Returns >0 if a > b, <0 if a < b, 0 if equal. */
export function compareSemver(a: string | null | undefined, b: string | null | undefined): number {
  if (!a || !b) return 0;
  const parse = (raw: string) =>
    raw.trim().replace(/^v/i, "").split("-")[0]!.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export function extractSemver(raw: string): string | null {
  const m = /\bv?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/.exec(raw);
  return m ? m[1]! : null;
}

async function detectInstalledOpenCode(dataDir: string): Promise<{ binary: string | null; version: string | null }> {
  const binary = findOpenCode(dataDir);
  if (!binary) return { binary: null, version: null };
  try {
    const { stdout, stderr } = await execFileAsync(binary, ["--version"], {
      timeout: 4_000,
      windowsHide: true,
    });
    return { binary, version: extractSemver(`${stdout}\n${stderr}`) };
  } catch {
    return { binary, version: null };
  }
}

export interface UpstreamUpgradeCheckerDeps {
  dataDir: () => string;
  fetchFn?: typeof fetch;
  detectOpenCode?: (dataDir: string) => Promise<{ binary: string | null; version: string | null }>;
  pinnedOpenCodeVersion?: () => string;
  now?: () => number;
  intervalMs?: number;
  initialDelayMs?: number;
}

export interface UpstreamUpgradeChecker {
  status(): UpstreamUpgradesReport;
  check(options?: { force?: boolean }): Promise<UpstreamUpgradesReport>;
  acknowledgeMausBot(sha: string): UpstreamUpgradesReport;
  start(): void;
  stop(): void;
}

export function createUpstreamUpgradeChecker(deps: UpstreamUpgradeCheckerDeps): UpstreamUpgradeChecker {
  const fetchFn = deps.fetchFn ?? fetch;
  const detectOc = deps.detectOpenCode ?? detectInstalledOpenCode;
  const pinnedOc = deps.pinnedOpenCodeVersion ?? (() => OPENCODE_STANDALONE.version);
  const now = deps.now ?? Date.now;
  const intervalMs = deps.intervalMs ?? UPGRADE_CHECK_INTERVAL_MS;
  const initialDelayMs = deps.initialDelayMs ?? INITIAL_DELAY_MS;

  const filePath = () => join(deps.dataDir(), "upstream-upgrades.json");

  const readStore = (): StoredUpgradeFile => {
    try {
      const parsed = JSON.parse(readFileSync(filePath(), "utf8")) as StoredUpgradeFile;
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  };

  const writeStore = (data: StoredUpgradeFile): void => {
    try {
      const p = filePath();
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, JSON.stringify(data, null, 2));
    } catch { /* best effort */ }
  };

  const syncedSha = (store: StoredUpgradeFile) => {
    const ack = store.acknowledgedMausbotSha?.trim();
    return ack && /^[0-9a-f]{7,40}$/i.test(ack) ? ack : DEFAULT_MAUSBOT_SYNCED_SHA;
  };

  const defaultReport = (store: StoredUpgradeFile): UpstreamUpgradesReport => {
    const baseSha = syncedSha(store);
    const pinned = pinnedOc();
    return {
      checkedAt: store.checkedAt ?? null,
      checking: false,
      autoCheckHours: Math.round(intervalMs / 3_600_000),
      mausbot: store.mausbot ?? {
        repo: MAUSBOT_REPO,
        syncedSha: baseSha,
        syncedLabel: baseSha === DEFAULT_MAUSBOT_SYNCED_SHA ? DEFAULT_MAUSBOT_SYNCED_LABEL : baseSha.slice(0, 10),
        latestSha: null,
        latestRelease: null,
        aheadBy: 0,
        hasUpdate: false,
        compareUrl: `https://github.com/${MAUSBOT_REPO}/compare/${baseSha}...main`,
        commits: [],
        error: null,
      },
      opencode: store.opencode ?? {
        repo: OPENCODE_REPO,
        pinnedVersion: pinned,
        installedVersion: null,
        installedBinary: null,
        latestVersion: null,
        publishedAt: null,
        releaseUrl: `https://github.com/${OPENCODE_REPO}/releases`,
        notes: null,
        pinnedBehind: false,
        installedBehind: false,
        hasUpdate: false,
        error: null,
      },
    };
  };

  let cached: UpstreamUpgradesReport | null = null;
  let inFlight: Promise<UpstreamUpgradesReport> | null = null;
  let startTimer: ReturnType<typeof setTimeout> | null = null;
  let repeatTimer: ReturnType<typeof setInterval> | null = null;

  const loadCached = (): UpstreamUpgradesReport => {
    if (!cached) cached = defaultReport(readStore());
    return cached;
  };

  const ghJson = async <T>(url: string): Promise<T> => {
    const res = await fetchFn(url, {
      headers: {
        accept: "application/vnd.github+json",
        "user-agent": "Kerr-Upstream-Checker",
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`GitHub HTTP ${res.status}`);
    return (await res.json()) as T;
  };

  const checkMausBot = async (baseSha: string): Promise<MausBotUpgradeStatus> => {
    const syncedLabel = baseSha === DEFAULT_MAUSBOT_SYNCED_SHA ? DEFAULT_MAUSBOT_SYNCED_LABEL : baseSha.slice(0, 10);
    try {
      const compare = await ghJson<{
        ahead_by?: number;
        html_url?: string;
        commits?: Array<{ sha?: string; html_url?: string; commit?: { message?: string; author?: { date?: string } } }>;
      }>(`https://api.github.com/repos/${MAUSBOT_REPO}/compare/${encodeURIComponent(baseSha)}...main`);

      let latestRelease: string | null = null;
      try {
        const rel = await ghJson<{ tag_name?: string }>(`https://api.github.com/repos/${MAUSBOT_REPO}/releases/latest`);
        if (typeof rel.tag_name === "string" && rel.tag_name.trim()) latestRelease = rel.tag_name.trim();
      } catch { /* repo may have no published releases */ }

      const allCommits = Array.isArray(compare.commits) ? compare.commits : [];
      const newest = [...allCommits].reverse().slice(0, 12).map((c) => ({
        sha: (c.sha ?? "").slice(0, 10),
        message: (c.commit?.message ?? "").split(/\r?\n/)[0]?.slice(0, 140) ?? "",
        date: c.commit?.author?.date ?? "",
        url: c.html_url ?? `https://github.com/${MAUSBOT_REPO}/commit/${c.sha ?? ""}`,
      }));
      const aheadBy = typeof compare.ahead_by === "number" ? compare.ahead_by : allCommits.length;
      return {
        repo: MAUSBOT_REPO,
        syncedSha: baseSha,
        syncedLabel,
        latestSha: newest[0]?.sha ?? baseSha,
        latestRelease,
        aheadBy,
        hasUpdate: aheadBy > 0,
        compareUrl: compare.html_url ?? `https://github.com/${MAUSBOT_REPO}/compare/${baseSha}...main`,
        commits: newest,
        error: null,
      };
    } catch (error) {
      return {
        repo: MAUSBOT_REPO,
        syncedSha: baseSha,
        syncedLabel,
        latestSha: null,
        latestRelease: null,
        aheadBy: 0,
        hasUpdate: false,
        compareUrl: `https://github.com/${MAUSBOT_REPO}/compare/${baseSha}...main`,
        commits: [],
        error: error instanceof Error ? error.message : String(error),
      };
    }
  };

  const checkOpenCode = async (): Promise<OpenCodeUpgradeStatus> => {
    const pinnedVersion = pinnedOc();
    const installed = await detectOc(deps.dataDir());
    try {
      const rel = await ghJson<{
        tag_name?: string;
        published_at?: string;
        html_url?: string;
        body?: string;
      }>(`https://api.github.com/repos/${OPENCODE_REPO}/releases/latest`);
      const latestVersion = extractSemver(rel.tag_name ?? "") ?? (rel.tag_name?.replace(/^v/i, "") || null);
      const pinnedBehind = compareSemver(latestVersion, pinnedVersion) > 0;
      const installedBehind = Boolean(installed.version && compareSemver(latestVersion, installed.version) > 0);
      return {
        repo: OPENCODE_REPO,
        pinnedVersion,
        installedVersion: installed.version,
        installedBinary: installed.binary,
        latestVersion,
        publishedAt: rel.published_at ?? null,
        releaseUrl: rel.html_url ?? `https://github.com/${OPENCODE_REPO}/releases`,
        notes: typeof rel.body === "string" ? rel.body.trim().slice(0, 800) : null,
        pinnedBehind,
        installedBehind,
        hasUpdate: pinnedBehind || installedBehind,
        error: null,
      };
    } catch (error) {
      return {
        repo: OPENCODE_REPO,
        pinnedVersion,
        installedVersion: installed.version,
        installedBinary: installed.binary,
        latestVersion: null,
        publishedAt: null,
        releaseUrl: `https://github.com/${OPENCODE_REPO}/releases`,
        notes: null,
        pinnedBehind: false,
        installedBehind: false,
        hasUpdate: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  };

  const runCheck = async (force = false): Promise<UpstreamUpgradesReport> => {
    const current = loadCached();
    if (!force && current.checkedAt && now() - current.checkedAt < intervalMs) {
      return current;
    }
    if (inFlight) return inFlight;

    cached = { ...current, checking: true };
    const work = (async () => {
      const store = readStore();
      const baseSha = syncedSha(store);
      const [mausbot, opencode] = await Promise.all([checkMausBot(baseSha), checkOpenCode()]);
      const report: UpstreamUpgradesReport = {
        checkedAt: now(),
        checking: false,
        autoCheckHours: Math.round(intervalMs / 3_600_000),
        mausbot,
        opencode,
      };
      cached = report;
      writeStore({
        checkedAt: report.checkedAt,
        acknowledgedMausbotSha: store.acknowledgedMausbotSha ?? null,
        mausbot,
        opencode,
      });
      return report;
    })().finally(() => {
      inFlight = null;
    });
    inFlight = work;
    return work;
  };

  return {
    status() {
      return { ...loadCached(), checking: inFlight !== null };
    },

    check(options = {}) {
      return runCheck(options.force === true);
    },

    acknowledgeMausBot(sha: string) {
      const clean = sha.trim();
      if (!/^[0-9a-f]{7,40}$/i.test(clean)) {
        throw new Error("Invalid commit SHA");
      }
      const current = loadCached();
      const updatedMausbot: MausBotUpgradeStatus = {
        ...current.mausbot,
        syncedSha: clean,
        syncedLabel: clean.slice(0, 10),
        aheadBy: 0,
        hasUpdate: false,
        commits: [],
        compareUrl: `https://github.com/${MAUSBOT_REPO}/compare/${clean}...main`,
      };
      const next: UpstreamUpgradesReport = { ...current, mausbot: updatedMausbot };
      cached = next;
      writeStore({
        checkedAt: next.checkedAt,
        acknowledgedMausbotSha: clean,
        mausbot: updatedMausbot,
        opencode: next.opencode,
      });
      return next;
    },

    start() {
      if (startTimer || repeatTimer) return;
      startTimer = setTimeout(() => {
        startTimer = null;
        void runCheck(false).catch(() => {});
      }, initialDelayMs);
      if (typeof startTimer.unref === "function") startTimer.unref();

      repeatTimer = setInterval(() => {
        void runCheck(false).catch(() => {});
      }, intervalMs);
      if (typeof repeatTimer.unref === "function") repeatTimer.unref();
    },

    stop() {
      if (startTimer) { clearTimeout(startTimer); startTimer = null; }
      if (repeatTimer) { clearInterval(repeatTimer); repeatTimer = null; }
    },
  };
}
