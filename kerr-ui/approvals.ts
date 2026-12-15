// Delegated approvals (spec 7.4): when an agent asks permission, the nearest manager above it whose approval level
// covers that kind of action answers it, so the person is not asked. Spending is never approvable on anyone's behalf.
// Anything Kerr cannot classify needs the Everything level. Every decision is logged on the server.
import { chiefId, departmentOf, type ApprovalLevel, type OrgAgent, type OrgState } from "./org-view";

export type ActionClass = "routine" | "most" | "everything" | "never";
const RANK: Record<ApprovalLevel, number> = { off: 0, routine: 1, most: 2, everything: 3 };
const NEED: Record<Exclude<ActionClass, "never">, number> = { routine: 1, most: 2, everything: 3 };

const READ_TOOLS = /^(read|view|glob|grep|ls|list|search|find|notebookread|webfetch|websearch)$/i;
const EDIT_TOOLS = /^(edit|multiedit|write|create|patch|apply_patch|notebookedit|str_replace|todowrite|update_plan)$/i;
const SHELL_TOOLS = /^(bash|shell|powershell|terminal|run|exec|command|execute|run_command)$/i;

// Letters, not word boundaries: tool names like mcp__stripe__create_charge join words with underscores.
const NEVER = [
  /(?<![a-z])(purchase|buy|payment|pay for|subscribe|subscription|billing|credit card|invoice|stripe|paypal|top[- ]?up|charge)(?![a-z])/i,
  /(?<!git\s+)(?<![a-z])checkout(?![a-z])(?!\s+-)/i,
];
const EVERYTHING = [
  /\bgit\s+push\b[^\n]*\b(main|master|--force|-f\b|--force-with-lease|--mirror|--delete)/i,
  /\b(npm|pnpm|yarn)\s+publish\b|\bcargo\s+publish\b|\btwine\s+upload\b|\bdocker\s+push\b|\bgh\s+(release|repo\s+(create|delete))\b/i,
  /\brm\s+-[a-z]*[rf]|\bdel\s+\/[sq]|\bremove-item\b[^\n]*-recurse|\brmdir\s+\/s|\bformat\s+[a-z]:/i,
  /\bgit\s+(reset\s+--hard|clean\s+-[a-z]*f|branch\s+-D|checkout\s+--\s|restore\s+--source)/i,
  /\b(drop|truncate)\s+(table|database|schema)\b|\bdelete\s+from\b/i,
  /\b(deploy|kubectl\s+(apply|delete)|terraform\s+(apply|destroy)|vercel\s+--prod|fly\s+deploy)\b/i,
  /\b(sudo|runas|set-executionpolicy|reg\s+(add|delete)|setx)\b/i,
];
const MOST = [
  /\b(npm|pnpm|yarn|bun)\s+(i|install|add)\b|\bpip3?\s+install\b|\bcargo\s+(add|install)\b|\b(winget|choco|scoop|brew|apt(-get)?)\s+install\b|\bgo\s+get\b|\bdotnet\s+add\b/i,
  /\bgit\s+(checkout\s+-b|switch\s+-c|branch\s+(?!-D)\S|push\b|merge\b|rebase\b|tag\b|stash\b|cherry-pick\b)/i,
  /\bgh\s+pr\s+(create|merge)\b/i,
  /\b(curl|wget|invoke-webrequest|iwr)\b/i,
];
const ROUTINE = [
  /^\s*(ls|dir|pwd|cat|type|head|tail|echo|grep|rg|find|tree|wc|which|where|get-childitem|get-content|select-string)\b/i,
  /\bgit\s+(status|diff|log|show|add|commit|blame|branch\s*$|fetch)\b/i,
  /\b(npm|pnpm|yarn|bun)\s+(run\s+)?(test|lint|build|typecheck|check|format)\b|\b(vitest|jest|pytest|tsc|eslint|oxlint|prettier|ruff|mypy)\b|\b(cargo|go|dotnet)\s+(test|build|check|fmt|vet)\b|\bgradlew?\s+(test|build|assemble)/i,
  /^\s*(node|python3?|deno)\s+\S+\.(m?js|ts|py)\b/i,
];

/** What level an approval request needs. Shell commands are judged by their most dangerous part. */
export function classify(tool: string, summary: string): ActionClass {
  const text = `${tool}\n${summary}`;
  if (NEVER.some((r) => r.test(text))) return "never";
  if (READ_TOOLS.test(tool.trim()) || EDIT_TOOLS.test(tool.trim())) return EVERYTHING.some((r) => r.test(summary)) ? "everything" : "routine";
  if (!SHELL_TOOLS.test(tool.trim())) return "everything";
  const parts = summary.split(/&&|\|\||;|\n|\|/).map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return "everything";
  let worst: ActionClass = "routine";
  for (const part of parts) {
    const cls: ActionClass = EVERYTHING.some((r) => r.test(part)) ? "everything" : MOST.some((r) => r.test(part)) ? "most" : ROUTINE.some((r) => r.test(part)) ? "routine" : "everything";
    if (NEED[cls as Exclude<ActionClass, "never">] > NEED[worst as Exclude<ActionClass, "never">]) worst = cls;
  }
  return worst;
}

/** Managers above `botId`, nearest first: its explicit line, its department head, then the Chief of Staff. */
export function managersOf(botId: string, org: OrgState, agents: OrgAgent[]): string[] {
  const known = new Set(agents.map((a) => a.id));
  const chief = chiefId(agents, org);
  const out: string[] = [];
  let at = botId;
  for (let i = 0; i < 10; i++) {
    const explicit = org.reportsTo[at];
    const me = agents.find((a) => a.id === at);
    const head = org.heads[departmentOf(me?.section)];
    const next = explicit && known.has(explicit) && explicit !== at ? explicit
      : head && known.has(head) && head !== at ? head
      : chief && chief !== at ? chief : null;
    if (!next || out.includes(next) || next === botId) break;
    out.push(next);
    at = next;
  }
  return out;
}

/** The nearest manager whose level covers this request, or null: it goes to the person. */
export function approver(botId: string, cls: ActionClass, org: OrgState, agents: OrgAgent[]): { by: string; level: ApprovalLevel } | null {
  if (cls === "never") return null;
  for (const manager of managersOf(botId, org, agents)) {
    const level = org.approvals[manager]?.level ?? "off";
    if (RANK[level] >= NEED[cls]) return { by: manager, level };
  }
  return null;
}
