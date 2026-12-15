import type { Coder, ModelPick, Part, ReviewLevel } from "../../shared/kerr-crew-engine.ts";

export interface SpecTask {
  id: string;
  title: string;
  dependsOn?: string[];
  verify?: string;
}

export interface SpecPlan {
  title: string;
  requirements: string;
  design: string;
  tasks: SpecTask[];
  /** Optional integration command parsed from a `## Verification` section. */
  integrationCheck?: string;
  /** Optional user journey replay command parsed from `## Verification`. */
  journeyCheck?: string;
}

export interface SpecStartPart {
  id: string;
  title: string;
  detail: string;
  writer: string;
  reviewer: string;
  dependsOn: string[];
  verifyCommand?: string;
}

export interface SpecStartInput {
  repo: string;
  title: string;
  request: string;
  reviewLevel: ReviewLevel;
  lead: string;
  crew: Coder[];
  leadModel?: ModelPick;
  verificationCommand?: string;
  journeyCommand?: string;
  parts: SpecStartPart[];
  spec: { title: string; approvedAt: string };
}

const ID = /^[a-z][a-z0-9-]{0,40}$/;

function section(markdown: string, name: string): string | null {
  const match = new RegExp(`^##\\s+${name}\\s*$`, "im").exec(markdown);
  if (!match) return null;
  const rest = markdown.slice(match.index + match[0].length);
  const next = /^##\s+/m.exec(rest);
  return rest.slice(0, next?.index ?? rest.length).trim();
}

function title(markdown: string): string {
  const match = /^#\s+(.+?)\s*$/m.exec(markdown);
  return match?.[1]?.trim() ?? "";
}

function parseTasks(text: string): SpecTask[] {
  const tasks: SpecTask[] = [];
  const blocks = text.split(/(?=^- id:)/m).map((block) => block.trim()).filter(Boolean);
  for (const block of blocks) {
    const id = /^- id:\s*(\S+)\s*$/m.exec(block)?.[1];
    const name = /^\s+title:\s*(.+?)\s*$/m.exec(block)?.[1];
    if (!id || !name) throw new Error("Each task needs an id and title");
    if (!ID.test(id)) throw new Error(`Invalid task id: ${id}`);
    const depends = /^\s+depends:\s*(.+?)\s*$/m.exec(block)?.[1];
    const verify = /^\s+verify:\s*(.+?)\s*$/m.exec(block)?.[1];
    tasks.push({
      id,
      title: name,
      ...(depends ? { dependsOn: depends.split(",").map((part) => part.trim()).filter(Boolean) } : {}),
      ...(verify ? { verify } : {}),
    });
  }
  return tasks;
}

function assertAcyclic(tasks: readonly SpecTask[]): void {
  const ids = new Set(tasks.map((task) => task.id));
  const visiting = new Set<string>();
  const done = new Set<string>();
  const visit = (id: string) => {
    if (done.has(id)) return;
    if (visiting.has(id)) throw new Error(`The task dependencies contain a cycle at ${id}`);
    visiting.add(id);
    for (const dep of tasks.find((task) => task.id === id)?.dependsOn ?? []) visit(dep);
    visiting.delete(id);
    done.add(id);
  };
  for (const id of ids) visit(id);
}

export function parseSpecPlan(markdown: string): SpecPlan {
  const name = title(markdown);
  const requirements = section(markdown, "Requirements");
  const design = section(markdown, "Design");
  const tasksText = section(markdown, "Tasks");
  if (!name) throw new Error("The spec needs a title");
  if (requirements === null) throw new Error("The spec needs a Requirements section");
  if (design === null) throw new Error("The spec needs a Design section");
  if (tasksText === null) throw new Error("The spec needs a Tasks section");
  const tasks = parseTasks(tasksText);
  if (!tasks.length) throw new Error("The spec needs at least one task");
  const ids = new Set<string>();
  for (const task of tasks) {
    if (ids.has(task.id)) throw new Error(`Duplicate task id: ${task.id}`);
    ids.add(task.id);
  }
  for (const task of tasks) {
    for (const dep of task.dependsOn ?? []) {
      if (!ids.has(dep)) throw new Error(`Task ${task.id} depends on unknown task ${dep}`);
    }
  }
  assertAcyclic(tasks);
  const verificationText = section(markdown, "Verification");
  let integrationCheck: string | undefined;
  let journeyCheck: string | undefined;
  if (verificationText) {
    const intMatch = /^(?:-\s*)?(?:integration|verify|command):\s*(.+?)\s*$/im.exec(verificationText);
    const journeyMatch = /^(?:-\s*)?(?:journey|replay):\s*(.+?)\s*$/im.exec(verificationText);
    if (intMatch?.[1]) integrationCheck = intMatch[1].trim().slice(0, 2000);
    if (journeyMatch?.[1]) journeyCheck = journeyMatch[1].trim().slice(0, 2000);
    if (!integrationCheck && !journeyCheck) {
      const firstLine = verificationText.split(/\r?\n/).map((l) => l.replace(/^[-*]\s*/, "").trim()).find(Boolean);
      if (firstLine) integrationCheck = firstLine.slice(0, 2000);
    }
  }
  return {
    title: name,
    requirements,
    design,
    tasks,
    ...(integrationCheck ? { integrationCheck } : {}),
    ...(journeyCheck ? { journeyCheck } : {}),
  };
}

/** Compiles an approved spec into the existing crew runner's start shape. */
export function compileSpecPlan(
  plan: SpecPlan,
  input: {
    writer: string;
    reviewer: string;
    repo: string;
    approvedAt: string;
    lead?: string;
    crew?: Coder[];
    reviewLevel?: ReviewLevel;
    leadModel?: ModelPick;
    verificationCommand?: string;
    journeyCommand?: string;
  },
): SpecStartInput {
  const parts: SpecStartPart[] = plan.tasks.map((task) => ({
    id: task.id,
    title: task.title,
    detail: task.verify ? `Verification: ${task.verify}` : "",
    writer: input.writer,
    reviewer: input.reviewer,
    dependsOn: task.dependsOn ?? [],
    ...(task.verify ? { verifyCommand: task.verify } : {}),
  }));
  const verificationCommand = input.verificationCommand?.trim() || plan.integrationCheck?.trim() || undefined;
  const journeyCommand = input.journeyCommand?.trim() || plan.journeyCheck?.trim() || undefined;
  return {
    repo: input.repo,
    title: plan.title,
    request: [plan.requirements, plan.design].filter(Boolean).join("\n\n"),
    reviewLevel: input.reviewLevel ?? "split-and-final",
    lead: input.lead ?? input.writer,
    crew: input.crew ?? [
      { id: input.writer, name: input.writer, model: "", engine: "" },
      { id: input.reviewer, name: input.reviewer, model: "", engine: "" },
    ],
    ...(input.leadModel ? { leadModel: input.leadModel } : {}),
    ...(verificationCommand ? { verificationCommand } : {}),
    ...(journeyCommand ? { journeyCommand } : {}),
    parts,
    spec: { title: plan.title, approvedAt: input.approvedAt },
  };
}

export function specPlanMarkdown(plan: SpecPlan): string {
  const lines = [
    `# ${plan.title}`,
    "",
    "## Requirements",
    "",
    plan.requirements,
    "",
    "## Design",
    "",
    plan.design,
    "",
    "## Tasks",
    "",
  ];
  for (const task of plan.tasks) {
    lines.push(`- id: ${task.id}`, `  title: ${task.title}`);
    if (task.dependsOn?.length) lines.push(`  depends: ${task.dependsOn.join(", ")}`);
    if (task.verify) lines.push(`  verify: ${task.verify}`);
  }
  if (plan.integrationCheck || plan.journeyCheck) {
    lines.push("", "## Verification", "");
    if (plan.integrationCheck) lines.push(`- integration: ${plan.integrationCheck}`);
    if (plan.journeyCheck) lines.push(`- journey: ${plan.journeyCheck}`);
  }
  return `${lines.join("\n")}\n`;
}

/** Maps compiled parts into the crew engine's Part shape for review and execution. */
export function specPartsToCrewParts(parts: readonly SpecStartPart[]): Part[] {
  return parts.map((part) => ({
    id: part.id,
    title: part.title,
    detail: part.detail,
    writer: part.writer,
    reviewer: part.reviewer,
    dependsOn: part.dependsOn,
    state: "waiting",
    rounds: 0,
    ...(part.verifyCommand ? { verifyCommand: part.verifyCommand } : {}),
  }));
}