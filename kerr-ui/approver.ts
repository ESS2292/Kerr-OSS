// Runs delegated approvals in this window: when an agent asks permission and a manager above it has an approval level
// that covers the action, Kerr allows it on that manager's behalf (no model turn, no tokens) and logs it.
// Questions, spending, and anything no manager covers stay with the person.
import { onAsk, profileOfThread, respond, type AskEvent } from "./client";
import { approver, classify } from "./approvals";
import { loadOrg } from "./org-client";
import type { OrgAgent, OrgState } from "./org-view";

let org: OrgState | null = null;
let orgAt = 0;
const ORG_FRESH_MS = 20_000;
const MAX_HANDLED = 500;
let agents: () => OrgAgent[] = () => [];
const handled = new Set<string>();

function rememberHandled(requestId: string): void {
  handled.add(requestId);
  while (handled.size > MAX_HANDLED) {
    const oldest = handled.values().next().value;
    if (oldest === undefined) break;
    handled.delete(oldest);
  }
}

function hasDelegatedApprovers(state: OrgState | null): boolean {
  if (!state) return false;
  return Object.values(state.approvals).some((a) => a && a.level !== "off");
}

async function refreshOrg(fresh = false): Promise<void> {
  try { org = await loadOrg(fresh); orgAt = Date.now(); } catch { /* keep the last one */ }
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function handle(ask: AskEvent): Promise<void> {
  if (handled.has(ask.requestId)) return;
  rememberHandled(ask.requestId);
  // An ask can arrive before this window has read the org or the sessions (right after it opens): wait a little.
  if (!org || Date.now() - orgAt > ORG_FRESH_MS) await refreshOrg(true);
  let bot = profileOfThread(ask.threadId);
  for (let i = 0; !bot && i < 10; i++) { await wait(500); bot = profileOfThread(ask.threadId); }
  if (!org || !bot) return;
  const cls = classify(ask.tool, ask.summary);
  const decision = approver(bot, cls, org, agents());
  if (!decision) return;
  try {
    await respond(bot, ask.threadId, ask.requestId, "allow");
  } catch {
    return; // already answered elsewhere, or gone
  }
  await fetch("/api/kerr/approvals", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ bot, thread: ask.threadId, tool: ask.tool, summary: ask.summary, class: cls, by: decision.by, level: decision.level }),
  }).catch(() => undefined);
}

let started = false;
/** Starts listening once per window. `currentAgents` reads the live roster. */
export function startApprover(currentAgents: () => OrgAgent[]): void {
  agents = currentAgents;
  if (started) return;
  started = true;
  void refreshOrg();
  // Only poll in the background when delegated approvers are actually configured; otherwise event/ask refreshes suffice.
  setInterval(() => { if (!document.hidden && hasDelegatedApprovers(org)) void refreshOrg(); }, 60_000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden && Date.now() - orgAt > ORG_FRESH_MS) void refreshOrg(); });
  window.addEventListener("kerr:org-changed", () => void refreshOrg(true));
  onAsk((ask) => void handle(ask));
}
