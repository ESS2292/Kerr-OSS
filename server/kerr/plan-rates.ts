// Live usage rates for Kerr's 4 core Brain companies: Claude, Gemini (Antigravity), ChatGPT, and Grok.
// Security: OAuth tokens are read from disk strictly in server memory and NEVER logged or returned to clients.
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { InstanceConfigMap } from "../contracts.ts";
import { loadPlanUsage, planAccountsFromInstances } from "../plan-usage.ts";
import { flushUsageLedger, readUsage, type UsageRow } from "../usage-ledger.ts";

const execFileAsync = promisify(execFile);

const CACHE_MS = 120_000;
const GROK_CLI_CACHE_MS = 600_000;
const FETCH_TIMEOUT_MS = 5_000;
const GROK_TIMEOUT_MS = 2_500;
const ANTIGRAVITY_MODELS_URL = "https://cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels";
const CHATGPT_USAGE_PAGE = "https://chatgpt.com/settings/usage";

export interface PlanRateGauge {
  label: string;
  usedPercent: number;
  resetsAt: string | null;
}

export interface PlanRateEntry {
  id: "claude" | "gemini" | "chatgpt" | "grok";
  name: string;
  source: "live" | "ledger";
  gauges: PlanRateGauge[];
  summary?: { turns: number; tokens: number; period: string };
  link?: { label: string; href: string };
}

export interface PlanRatesReport {
  fetchedAt: string;
  companies: PlanRateEntry[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function clampPct(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, Math.round(value)));
}

function isoOrNull(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

/** Parse Google Antigravity's `fetchAvailableModels` response into Gemini + Partner quota buckets. */
export function parseAntigravityQuota(body: unknown): PlanRateGauge[] {
  const root = isRecord(body) ? body : null;
  const models = isRecord(root?.models) ? root.models : null;
  if (!models) return [];

  let geminiUsed: number | null = null;
  let geminiReset: string | null = null;
  let partnerUsed: number | null = null;
  let partnerReset: string | null = null;

  const pickBucket = (
    currentUsed: number | null,
    currentReset: string | null,
    used: number,
    reset: string | null,
  ): { used: number; reset: string | null } => {
    const nextUsed = currentUsed === null ? used : Math.max(currentUsed, used);
    let nextReset = currentReset;
    if (reset) {
      if (!nextReset || Date.parse(reset) < Date.parse(nextReset)) nextReset = reset;
    }
    return { used: nextUsed, reset: nextReset };
  };

  for (const [id, rawModel] of Object.entries(models)) {
    if (!isRecord(rawModel)) continue;
    const quota = isRecord(rawModel.quotaInfo) ? rawModel.quotaInfo : null;
    if (!quota) continue;
    const frac = typeof quota.remainingFraction === "number" && Number.isFinite(quota.remainingFraction)
      ? quota.remainingFraction
      : null;
    if (frac === null) continue;
    const reset = isoOrNull(quota.resetTime);
    // Ignore internal tab-jump models without a reset window.
    if (!reset && /^tab_/i.test(id)) continue;
    const used = clampPct((1 - frac) * 100);
    if (/^gemini/i.test(id)) {
      const next = pickBucket(geminiUsed, geminiReset, used, reset);
      geminiUsed = next.used;
      geminiReset = next.reset;
    } else if (typeof rawModel.displayName === "string" && rawModel.displayName.trim()) {
      const next = pickBucket(partnerUsed, partnerReset, used, reset);
      partnerUsed = next.used;
      partnerReset = next.reset;
    }
  }

  const gauges: PlanRateGauge[] = [];
  if (geminiUsed !== null) gauges.push({ label: "Gemini", usedPercent: geminiUsed, resetsAt: geminiReset });
  if (partnerUsed !== null) gauges.push({ label: "Partner", usedPercent: partnerUsed, resetsAt: partnerReset });
  return gauges;
}

/** Parse JSON output from `grok usage --json` once xAI enables non-interactive CLI plan usage. */
export function parseGrokUsageJson(raw: string): PlanRateGauge[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!isRecord(parsed)) return [];
  const gauges: PlanRateGauge[] = [];
  const readWindow = (label: string, value: unknown) => {
    if (!isRecord(value)) return;
    const pct = typeof value.usedPercent === "number" ? value.usedPercent
      : typeof value.used_percent === "number" ? value.used_percent
        : typeof value.utilization === "number" ? value.utilization
          : typeof value.percent === "number" ? value.percent
            : typeof value.remainingPercent === "number" ? 100 - value.remainingPercent
              : typeof value.remaining_percent === "number" ? 100 - value.remaining_percent
                : null;
    if (pct === null || !Number.isFinite(pct)) return;
    gauges.push({
      label,
      usedPercent: clampPct(pct),
      resetsAt: isoOrNull(value.resetsAt ?? value.resets_at ?? value.resetTime ?? value.reset_at),
    });
  };
  readWindow("Session", parsed.session ?? parsed.fiveHour ?? parsed.five_hour ?? parsed.primary);
  readWindow("Weekly", parsed.weekly ?? parsed.sevenDay ?? parsed.seven_day ?? parsed.secondary);
  if (!gauges.length) readWindow("Plan", parsed.plan ?? parsed.usage ?? parsed);
  return gauges;
}

export function summarizeCompanyLedger(
  rows: readonly UsageRow[],
  drivers: ReadonlySet<string>,
): { turns: number; tokens: number } {
  let turns = 0;
  let tokens = 0;
  for (const row of rows) {
    if (!row.driverKind || !drivers.has(row.driverKind)) continue;
    turns += 1;
    tokens += (Number(row.input) || 0) + (Number(row.output) || 0);
  }
  return { turns, tokens };
}

function readNewestAntigravityAccessToken(dataDir: string): string | null {
  const root = join(dataDir, "providers", "antigravity");
  if (!existsSync(root)) return null;
  let bestPath: string | null = null;
  let bestMtime = -1;
  const walk = (dir: string, depth: number) => {
    if (depth > 3) return;
    let entries: string[];
    try { entries = readdirSync(dir); } catch { return; }
    for (const name of entries) {
      const full = join(dir, name);
      try {
        const st = statSync(full);
        if (st.isDirectory()) walk(full, depth + 1);
        else if (name === "antigravity-oauth-token" && st.mtimeMs > bestMtime) {
          bestMtime = st.mtimeMs;
          bestPath = full;
        }
      } catch { /* ignore */ }
    }
  };
  walk(root, 0);
  if (!bestPath) return null;
  try {
    const parsed = JSON.parse(readFileSync(bestPath, "utf8")) as { token?: string | { access_token?: string } };
    if (typeof parsed.token === "string" && parsed.token.trim()) return parsed.token.trim();
    if (isRecord(parsed.token) && typeof parsed.token.access_token === "string" && parsed.token.access_token.trim()) {
      return parsed.token.access_token.trim();
    }
  } catch { /* unreadable */ }
  return null;
}

async function fetchAntigravityGauges(dataDir: string, fetchFn: typeof fetch): Promise<PlanRateGauge[]> {
  const token = readNewestAntigravityAccessToken(dataDir);
  if (!token) return [];
  try {
    const res = await fetchFn(ANTIGRAVITY_MODELS_URL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "user-agent": "antigravity/1.0",
      },
      body: "{}",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return [];
    return parseAntigravityQuota(await res.json());
  } catch {
    return [];
  }
}

let grokCliCache: { at: number; gauges: PlanRateGauge[] } | null = null;

function findGrokBinary(): string | null {
  const exe = process.platform === "win32" ? "grok.exe" : "grok";
  const candidate = join(homedir(), ".grok", "bin", exe);
  return existsSync(candidate) ? candidate : null;
}

async function probeGrokCliGauges(now: number): Promise<PlanRateGauge[]> {
  if (grokCliCache && now - grokCliCache.at < GROK_CLI_CACHE_MS) return grokCliCache.gauges;
  const bin = findGrokBinary();
  if (!bin) {
    grokCliCache = { at: now, gauges: [] };
    return [];
  }
  try {
    const { stdout } = await execFileAsync(bin, ["usage", "--json"], {
      timeout: GROK_TIMEOUT_MS,
      windowsHide: true,
    });
    const gauges = parseGrokUsageJson(stdout);
    grokCliCache = { at: now, gauges };
    return gauges;
  } catch {
    grokCliCache = { at: now, gauges: [] };
    return [];
  }
}

let cachedReport: { at: number; report: PlanRatesReport } | null = null;

export async function loadBrainPlanRates(deps: {
  dataDir: string;
  instances: InstanceConfigMap;
  refresh?: boolean;
  now?: number;
  fetchFn?: typeof fetch;
}): Promise<PlanRatesReport> {
  const now = deps.now ?? Date.now();
  if (!deps.refresh && cachedReport && now - cachedReport.at < CACHE_MS) {
    return cachedReport.report;
  }
  const fetchFn = deps.fetchFn ?? fetch;

  const monthStart = new Date(now);
  monthStart.setDate(1);
  monthStart.setHours(0, 0, 0, 0);

  const [planReport, geminiGauges, grokGauges] = await Promise.all([
    loadPlanUsage({ accounts: planAccountsFromInstances(deps.instances), refresh: deps.refresh, now }).catch(() => ({ fetchedAt: new Date(now).toISOString(), providers: [] })),
    fetchAntigravityGauges(deps.dataDir, fetchFn),
    probeGrokCliGauges(now),
  ]);

  await flushUsageLedger(deps.dataDir).catch(() => undefined);
  const rows = readUsage(deps.dataDir, { from: monthStart, to: new Date(now) });

  const companies: PlanRateEntry[] = [];

  // 1. Claude
  const claudeRow = planReport.providers.find((p) => p.driver === "claude" && p.ok && (p.fiveHour.available || p.weekly.available));
  if (claudeRow) {
    const gauges: PlanRateGauge[] = [];
    if (claudeRow.fiveHour.available && claudeRow.fiveHour.usedPercent !== null) {
      gauges.push({ label: "5-hour", usedPercent: clampPct(claudeRow.fiveHour.usedPercent), resetsAt: claudeRow.fiveHour.resetsAt });
    }
    if (claudeRow.weekly.available && claudeRow.weekly.usedPercent !== null) {
      gauges.push({ label: "Weekly", usedPercent: clampPct(claudeRow.weekly.usedPercent), resetsAt: claudeRow.weekly.resetsAt });
    }
    companies.push({ id: "claude", name: "Claude", source: "live", gauges });
  } else {
    const ledger = summarizeCompanyLedger(rows, new Set(["claudeAgent"]));
    if (ledger.turns > 0) {
      companies.push({ id: "claude", name: "Claude", source: "ledger", gauges: [], summary: { ...ledger, period: "This month" } });
    }
  }

  // 2. Gemini (Google Antigravity)
  if (geminiGauges.length > 0) {
    companies.push({ id: "gemini", name: "Gemini", source: "live", gauges: geminiGauges });
  } else {
    const ledger = summarizeCompanyLedger(rows, new Set(["antigravityAgent", "geminiAgent"]));
    if (ledger.turns > 0) {
      companies.push({ id: "gemini", name: "Gemini", source: "ledger", gauges: [], summary: { ...ledger, period: "This month" } });
    }
  }

  // 3. ChatGPT (live 5h/weekly if Codex CLI is signed in; otherwise Kerr ledger + 1-click usage link)
  const codexRow = planReport.providers.find((p) => p.driver === "codex" && p.ok && (p.fiveHour.available || p.weekly.available));
  if (codexRow) {
    const gauges: PlanRateGauge[] = [];
    if (codexRow.fiveHour.available && codexRow.fiveHour.usedPercent !== null) {
      gauges.push({ label: "5-hour", usedPercent: clampPct(codexRow.fiveHour.usedPercent), resetsAt: codexRow.fiveHour.resetsAt });
    }
    if (codexRow.weekly.available && codexRow.weekly.usedPercent !== null) {
      gauges.push({ label: "Weekly", usedPercent: clampPct(codexRow.weekly.usedPercent), resetsAt: codexRow.weekly.resetsAt });
    }
    companies.push({ id: "chatgpt", name: "ChatGPT", source: "live", gauges });
  } else {
    const ledger = summarizeCompanyLedger(rows, new Set(["codex"]));
    companies.push({
      id: "chatgpt",
      name: "ChatGPT",
      source: "ledger",
      gauges: [],
      summary: { ...ledger, period: "This month in Kerr" },
      link: { label: "Open usage page", href: CHATGPT_USAGE_PAGE },
    });
  }

  // 4. Grok (auto-upgrades if grok usage --json starts returning data; otherwise Kerr ledger)
  if (grokGauges.length > 0) {
    companies.push({ id: "grok", name: "Grok", source: "live", gauges: grokGauges });
  } else {
    const ledger = summarizeCompanyLedger(rows, new Set(["grokAgent", "grokBuild", "grok"]));
    companies.push({
      id: "grok",
      name: "Grok",
      source: "ledger",
      gauges: [],
      summary: { ...ledger, period: "This month in Kerr" },
    });
  }

  const report: PlanRatesReport = { fetchedAt: new Date(now).toISOString(), companies };
  cachedReport = { at: now, report };
  return report;
}
