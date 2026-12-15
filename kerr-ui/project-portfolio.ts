import type { Session } from "./client";
import type { Job } from "./crew-engine";
import type { PrSummary } from "./GitBar";
import type { GoalContract } from "./goal-contract";
import type { Project } from "./org-client";

export const PORTFOLIO_STAGES = ["Proposed", "Active", "Waiting", "Review", "Done", "Unknown"] as const;
export type PortfolioStage = typeof PORTFOLIO_STAGES[number];
export type PortfolioRow = {
  project: Project;
  stage: PortfolioStage;
  inferred: boolean;
  owner: string;
  waitingSince?: number;
  sessionId?: string;
  jobId?: string;
  goal?: string;
  evidence: string;
};

function pathKey(value: string) {
  const normalized = value.replace(/\\/g, "/").replace(/\/+$/, "");
  return /^[A-Za-z]:\//.test(normalized) || normalized.startsWith("//") ? normalized.toLowerCase() : normalized;
}

export function portfolioProjects(
  projects: readonly Project[], sessions: readonly Session[], jobs: readonly Job[], prs: Record<string, PrSummary>,
  goals: readonly GoalContract[], assigned: Record<string, PortfolioStage>, nameOf: (id: string) => string,
): PortfolioRow[] {
  const prByPath = new Map(Object.entries(prs).map(([path, pr]) => [pathKey(path), pr]));
  const goalsByThread = new Map(goals.flatMap((goal) => goal.threadId ? [[goal.threadId, goal]] as const : []));
  return projects.map((project) => {
    const root = pathKey(project.path);
    const paths = new Set([root, ...(project.worktrees ?? []).map((tree) => pathKey(tree.path))]);
    const recent = sessions.filter((s) => s.cwd && paths.has(pathKey(s.cwd))).sort((a, b) => b.updatedAt - a.updatedAt);
    const job = jobs.filter((item) => pathKey(item.repo) === root && item.state !== "cancelled").sort((a, b) => b.createdAt - a.createdAt)[0];
    const waiting = recent.find((session) => session.state === "needs-you" || session.state === "failed");
    const running = recent.find((session) => session.state === "running");
    const freshest = recent[0];
    const source = waiting || running || freshest;
    const goal = source ? goalsByThread.get(source.threadId) : undefined;
    const openPr = [...paths].map((path) => prByPath.get(path)).find((pr) => pr?.state === "open" && !pr.draft);
    const merged = freshest?.cwd ? prByPath.get(pathKey(freshest.cwd)) : prByPath.get(root);
    let inferred: Exclude<PortfolioStage, "Unknown"> | undefined;
    let jobIsEvidence = false;
    let evidence = source?.title ?? job?.title ?? "";
    if (job?.state === "needs-you" || job?.state === "failed") { inferred = "Waiting"; evidence = job.blocker || job.title; jobIsEvidence = true; }
    else if (job?.state === "final-review" || job?.state === "split-approval") { inferred = "Review"; evidence = job.title; jobIsEvidence = true; }
    else if (waiting) inferred = "Waiting";
    else if (job && ["working", "planning", "merging"].includes(job.state)) { inferred = "Active"; evidence = job.title; jobIsEvidence = true; }
    else if (running) inferred = "Active";
    else if (openPr) { inferred = "Review"; evidence = "Pull request #" + openPr.number + " is open"; }
    else if (merged?.state === "merged") { inferred = "Done"; evidence = "Pull request #" + merged.number + " merged"; }
    else if (job?.state === "done") { inferred = "Done"; evidence = job.title; jobIsEvidence = true; }
    else if (goal && goal.checks.length && goal.checks.every((check) => check.status === "passed")) { inferred = "Done"; evidence = goal.title; }
    else if (goal && goal.checks.every((check) => check.status === "pending")) { inferred = "Proposed"; evidence = goal.title; }
    const ownerId = jobIsEvidence ? job?.lead : source?.profileId ?? job?.lead;
    const goalText = jobIsEvidence ? job?.request : goal?.goal ?? job?.request;
    const threadId = jobIsEvidence ? recent.find(item => item.threadId === job?.jobThread)?.threadId : source?.threadId;
    return {
      project, stage: inferred ?? (Object.hasOwn(assigned, project.path) ? assigned[project.path] : undefined) ?? "Unknown",
      inferred: inferred !== undefined, owner: (ownerId ? nameOf(ownerId) : "") || "Unassigned",
      ...(waiting && inferred === "Waiting" && !jobIsEvidence ? { waitingSince: waiting.updatedAt } : {}),
      ...(threadId ? { sessionId: threadId } : {}),
      ...(job ? { jobId: job.id } : {}),
      ...(goalText ? { goal: goalText } : {}),
      evidence,
    };
  });
}

const STAGES_KEY = "kerr.projectPortfolio.v1";
export function loadPortfolioStages(): Record<string, PortfolioStage> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STAGES_KEY) ?? "{}");
    return Object.fromEntries(Object.entries(saved ?? {}).filter(([, stage]) => typeof stage === "string" && PORTFOLIO_STAGES.includes(stage as PortfolioStage)));
  } catch { return {}; }
}

export function savePortfolioStages(stages: Record<string, PortfolioStage>): void {
  localStorage.setItem(STAGES_KEY, JSON.stringify(stages));
}

export const OPEN_PROJECT_PORTFOLIO = "kerr:open-project-portfolio";
let portfolioRequested = false;

export function requestProjectPortfolio(): void {
  portfolioRequested = true;
  window.dispatchEvent(new Event(OPEN_PROJECT_PORTFOLIO));
}

export function takeProjectPortfolioRequest(): boolean {
  const requested = portfolioRequested;
  portfolioRequested = false;
  return requested;
}
