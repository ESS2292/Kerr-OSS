// Pure shaping of the org chart for the Agents tab and the Brain. Mirrors server/kerr/org.ts rules:
// departments are sections, a department's head comes from the org file, the Chief of Staff sits on top.
export type ApprovalLevel = "off" | "routine" | "most" | "everything";
export type RoleCard = { does: string; accepts: string; handsOffTo: string[] };
export type OrgState = {
  chief: string | null;
  heads: Record<string, string>;
  reportsTo: Record<string, string>;
  roles: Record<string, RoleCard>;
  approvals: Record<string, { level: ApprovalLevel; weeklyCapUsd: number | null }>;
};
export type OrgAgent = { id: string; name: string; section?: string; chiefOfStaff?: boolean; threads: number };
export type OrgTreeNode = {
  id: string;
  name: string;
  kind: "chief" | "department" | "head" | "member";
  threads?: number;
  level?: ApprovalLevel;
  children: OrgTreeNode[];
};

export const emptyOrg = (): OrgState => ({ chief: null, heads: {}, reportsTo: {}, roles: {}, approvals: {} });
export const departmentOf = (section?: string) => (section ?? "").trim() || "General";

export function chiefId(agents: OrgAgent[], org: OrgState): string | null {
  if (org.chief && agents.some((a) => a.id === org.chief)) return org.chief;
  return agents.find((a) => a.chiefOfStaff)?.id ?? null;
}

export function buildOrgTree(agents: OrgAgent[], org: OrgState): OrgTreeNode {
  const chief = chiefId(agents, org);
  const chiefAgent = agents.find((a) => a.id === chief);
  const level = (id: string) => org.approvals[id]?.level ?? "off";
  const root: OrgTreeNode = chiefAgent
    ? { id: chiefAgent.id, name: chiefAgent.name, kind: "chief", threads: chiefAgent.threads, level: level(chiefAgent.id), children: [] }
    : { id: "you", name: "You", kind: "chief", children: [] };
  const departments = new Map<string, OrgAgent[]>();
  for (const agent of agents) {
    if (agent.id === chief) continue;
    const dept = departmentOf(agent.section);
    departments.set(dept, [...(departments.get(dept) ?? []), agent]);
  }
  const names = [...departments.keys()].sort((a, b) => (a === "General" ? 1 : b === "General" ? -1 : a.localeCompare(b)));
  for (const dept of names) {
    const members = departments.get(dept)!;
    const headId = members.some((m) => m.id === org.heads[dept]) ? org.heads[dept] : undefined;
    const leaf = (a: OrgAgent): OrgTreeNode => ({ id: a.id, name: a.name, kind: "member", threads: a.threads, children: [] });
    const others = members.filter((m) => m.id !== headId).sort((a, b) => a.name.localeCompare(b.name)).map(leaf);
    const head = members.find((m) => m.id === headId);
    root.children.push({
      id: `dept:${dept}`,
      name: dept,
      kind: "department",
      children: head ? [{ id: head.id, name: head.name, kind: "head", threads: head.threads, level: level(head.id), children: others }] : others,
    });
  }
  return root;
}

export function isManager(id: string, agents: OrgAgent[], org: OrgState): boolean {
  return id === chiefId(agents, org) || Object.values(org.heads).includes(id) || Object.values(org.reportsTo).includes(id);
}
