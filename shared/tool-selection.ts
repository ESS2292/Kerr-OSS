// Evidence-based tool selection for both local and subscription routes (Proposal 13).
// Combines attached file types, explicit tool requests, selected task, plurals, and supported languages.
// Uncertain matches are marked "suggested" (offered to the user without auto-attaching or calling).
// Explicit user overrides always win, but can never grant access to an unconfigured/disabled integration.

export type ToolCategory = "browser" | "localComputer" | "data" | "email" | "apps";
export type ToolDisposition = "enabled" | "suggested" | "off";

export const TOOL_CATEGORIES: readonly ToolCategory[] = ["data", "browser", "email", "localComputer", "apps"];

export interface TurnAttachmentEvidence {
  name?: string;
  path?: string;
  mime?: string;
  kind?: string;
}

export interface ToolSelectionEvidence {
  text?: string;
  attachments?: readonly TurnAttachmentEvidence[];
  /** Selected task / mode hint (e.g. "data", "spreadsheet", "email", "browser", "code"). */
  selectedTask?: string;
  /** Explicit tool requests from the user or workflow (e.g. ["data"]). */
  explicitTools?: readonly ToolCategory[];
  /** Explicit user corrections overriding inference (`true` = enable, `false` = disable). */
  userOverrides?: Partial<Record<ToolCategory, boolean>>;
  /** Optional list of integrations actually available/configured on this bot/device. */
  available?: readonly ToolCategory[];
}

export interface ToolCategoryDecision {
  category: ToolCategory;
  disposition: ToolDisposition;
  reasons: string[];
  overridden?: boolean;
}

export interface ToolSelectionPlan {
  decisions: Record<ToolCategory, ToolCategoryDecision>;
  enabled: ToolCategory[];
  suggested: ToolCategory[];
  off: ToolCategory[];
}

// Plurals & supported languages (English, Portuguese, Spanish, French, German, Italian, CJK).
const BROWSER_STRONG_RE = /(?:https?:\/\/|\b(?:browsers?|websites?|webpages?|web\s+pages?|urls?|chrome|chromium|playwright|tabs?|navigate\s+to|scrap(?:e|ing)|google\.com|navegador(?:es)?|p[áa]ginas?\s+web|sitios?\s+web|webseiten?)\b)/i;
const BROWSER_MAYBE_RE = /\b(?:look\s+(?:it|this|that)\s+up\s+online|check\s+(?:their|the)\s+site|open\s+the\s+link)\b/i;

const COMPUTER_STRONG_RE = /\b(?:screens?|screenshots?|capturas?\s+de\s+tela|capturas?\s+de\s+pantalla|clicks?\s+on|desktops?|windows?\s+(?:app|screen|control)|cursors?|type\s+on|computers?|local\s+computer|bildschirm(?:foto)?s?)\b/i;

const DATA_STRONG_RE = /(?:\b(?:sql|duckdb|spreadsheets?|workbooks?|worksheets?|csvs?|tsvs?|parquets?|excels?|xlsx?|charts?|tables?|datasets?|dataframes?|pivots?|query\s+data|planilhas?|planillas?|tabelas?|gr[áa]ficos?|hojas?\s+de\s+c[áa]lculo|tableurs?|feuilles?\s+de\s+calcul|tabellenkalkulation(?:en)?|tabellen?|fogli[o]?\s+di\s+calcolo)\b|スプレッドシート|电子表格|스프레드시트)/i;
const DATA_MAYBE_RE = /\b(?:compare\s+(?:these|the)\s+(?:numbers|totals|columns|rows|metrics|figures)|calculate\s+(?:the\s+)?totals?|analyze\s+the\s+data)\b/i;

// CRITICAL (Proposal 13 / Page 2): NEVER match bare "draft" (e.g. "Draft a poem" must offer NO mail tools!).
const EMAIL_STRONG_RE = /\b(?:e-?mails?|inboxes?|gmail|outlook|webmail|imap|smtp|mailboxes?|mail\s+(?:box|client|thread|folder|message|account)|(?:send|write|compose|draft|check|read|reply(?:\s+to)?|forward)\s+(?:an?\s+|the\s+|my\s+)?(?:e-?mail|mail|inbox|gmail|outlook)|correios?\s+eletr[oô]nicos?|caixa\s+de\s+entrada|rascunhos?\s+de\s+e-?mail|correos?\s+electr[oó]nicos?|bandejas?\s+de\s+entrada|borrador(?:es)?\s+de\s+correo|courriels?|bo[îi]tes?\s+de\s+r[ée]ception|posteingang)\b/i;
const EMAIL_MAYBE_RE = /\b(?:send\s+(?:this|that|it|a\s+note|the\s+reply)\s+to\s+[a-z0-9._%+-]+@|reply\s+to\s+the\s+(?:client|vendor|customer)\s+(?:message|thread))\b/i;

const APPS_STRONG_RE = /\b(?:calendars?|slack|notion|linear|jira|github|google\s+drive|google\s+sheets|google\s+docs|composio|connect(?:ed)?\s+apps?|calend[áa]rios?|agendas?)\b/i;

const DATA_FILE_EXT_RE = /\.(?:xlsx|xls|xlsm|xlsb|ods|csv|tsv|parquet|duckdb|sqlite3?|db)$/i;
const DATA_MIME_RE = /^(?:text\/csv|text\/tab-separated-values|application\/vnd\.ms-excel|application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet|application\/vnd\.oasis\.opendocument\.spreadsheet|application\/x-sqlite3)/i;
const EMAIL_FILE_EXT_RE = /\.(?:eml|msg|mbox)$/i;
const EMAIL_MIME_RE = /^message\/rfc822/i;
const BROWSER_FILE_EXT_RE = /\.(?:html?|mhtml|url|webloc)$/i;

const INLINE_DATA_FILE_RE = /\b[\w.-]+\.(?:xlsx|xls|xlsm|xlsb|ods|csv|tsv|parquet|duckdb|sqlite)\b/i;
const INLINE_EMAIL_FILE_RE = /\b[\w.-]+\.(?:eml|msg)\b/i;

const TASK_MAP: Record<string, ToolCategory> = {
  data: "data",
  analytics: "data",
  spreadsheet: "data",
  spreadsheets: "data",
  workbook: "data",
  workbooks: "data",
  csv: "data",
  sql: "data",
  planilha: "data",
  planilhas: "data",
  browser: "browser",
  web: "browser",
  browse: "browser",
  email: "email",
  mail: "email",
  inbox: "email",
  computer: "localComputer",
  desktop: "localComputer",
  localcomputer: "localComputer",
  apps: "apps",
  integrations: "apps",
  calendar: "apps",
};

function countAttachments(
  attachments: readonly TurnAttachmentEvidence[],
  extRe: RegExp,
  mimeRe?: RegExp,
): number {
  let count = 0;
  for (const att of attachments) {
    const label = `${att.name ?? ""} ${att.path ?? ""}`.trim();
    const mime = (att.mime ?? "").trim();
    if ((label && extRe.test(label)) || (mime && mimeRe?.test(mime))) {
      count += 1;
    }
  }
  return count;
}

/**
 * Computes which tool categories should be enabled, suggested (uncertain; offer without calling),
 * or left off for a turn based on attached files, explicit requests, selected task, and multilingual keywords.
 */
export function selectTurnTools(evidence: ToolSelectionEvidence): ToolSelectionPlan {
  const text = (evidence.text ?? "").trim();
  const attachments = evidence.attachments ?? [];
  const explicit = new Set<ToolCategory>(evidence.explicitTools ?? []);
  const overrides = evidence.userOverrides ?? {};
  const availableSet = evidence.available ? new Set<ToolCategory>(evidence.available) : null;
  const taskCat = evidence.selectedTask ? TASK_MAP[evidence.selectedTask.trim().toLowerCase()] : undefined;

  const dataAttachments = countAttachments(attachments, DATA_FILE_EXT_RE, DATA_MIME_RE);
  const emailAttachments = countAttachments(attachments, EMAIL_FILE_EXT_RE, EMAIL_MIME_RE);
  const browserAttachments = countAttachments(attachments, BROWSER_FILE_EXT_RE);

  const decide = (category: ToolCategory): ToolCategoryDecision => {
    const reasons: string[] = [];
    let disposition: ToolDisposition = "off";

    if (explicit.has(category)) {
      disposition = "enabled";
      reasons.push("explicitly requested");
    }
    if (taskCat === category) {
      disposition = "enabled";
      reasons.push(`selected task (${evidence.selectedTask})`);
    }

    if (category === "data") {
      if (dataAttachments > 0) {
        disposition = "enabled";
        reasons.push(`${dataAttachments} workbook/data attachment${dataAttachments === 1 ? "" : "s"}`);
      }
      if (INLINE_DATA_FILE_RE.test(text)) {
        disposition = "enabled";
        reasons.push("tabular file path mentioned");
      }
      if (DATA_STRONG_RE.test(text)) {
        disposition = "enabled";
        reasons.push("matched spreadsheet/data keyword");
      } else if (disposition === "off" && DATA_MAYBE_RE.test(text)) {
        disposition = "suggested";
        reasons.push("possible data comparison (offered without calling)");
      }
    } else if (category === "browser") {
      if (browserAttachments > 0) {
        disposition = "enabled";
        reasons.push(`${browserAttachments} web document attachment${browserAttachments === 1 ? "" : "s"}`);
      }
      if (BROWSER_STRONG_RE.test(text)) {
        disposition = "enabled";
        reasons.push("matched browser/URL intent");
      } else if (disposition === "off" && BROWSER_MAYBE_RE.test(text)) {
        disposition = "suggested";
        reasons.push("possible web lookup (offered without calling)");
      }
    } else if (category === "email") {
      if (emailAttachments > 0) {
        disposition = "enabled";
        reasons.push(`${emailAttachments} email file attachment${emailAttachments === 1 ? "" : "s"}`);
      }
      if (INLINE_EMAIL_FILE_RE.test(text)) {
        disposition = "enabled";
        reasons.push("email file mentioned");
      }
      if (EMAIL_STRONG_RE.test(text)) {
        disposition = "enabled";
        reasons.push("matched email intent");
      } else if (disposition === "off" && EMAIL_MAYBE_RE.test(text)) {
        disposition = "suggested";
        reasons.push("possible email reply (offered without calling)");
      }
    } else if (category === "localComputer") {
      if (COMPUTER_STRONG_RE.test(text)) {
        disposition = "enabled";
        reasons.push("matched desktop/screen control intent");
      }
    } else if (category === "apps") {
      if (APPS_STRONG_RE.test(text)) {
        disposition = "enabled";
        reasons.push("matched connected app keyword");
      }
    }

    // Explicit user correction always overrides inference (unless integration is unavailable).
    let overridden = false;
    if (typeof overrides[category] === "boolean") {
      overridden = true;
      if (overrides[category]) {
        disposition = "enabled";
        reasons.push("enabled by user override");
      } else {
        disposition = "off";
        reasons.push("disabled by user override");
      }
    }

    // Security invariant: suggesting or overriding a tool can NEVER grant permission to a disabled/unconfigured integration.
    if (availableSet && !availableSet.has(category)) {
      disposition = "off";
      reasons.push("integration unavailable on this agent");
    }

    return {
      category,
      disposition,
      reasons,
      ...(overridden ? { overridden: true } : {}),
    };
  };

  const decisions = {
    data: decide("data"),
    browser: decide("browser"),
    email: decide("email"),
    localComputer: decide("localComputer"),
    apps: decide("apps"),
  } satisfies Record<ToolCategory, ToolCategoryDecision>;

  return {
    decisions,
    enabled: TOOL_CATEGORIES.filter((cat) => decisions[cat].disposition === "enabled"),
    suggested: TOOL_CATEGORIES.filter((cat) => decisions[cat].disposition === "suggested"),
    off: TOOL_CATEGORIES.filter((cat) => decisions[cat].disposition === "off"),
  };
}
