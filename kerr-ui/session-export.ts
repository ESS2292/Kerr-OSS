// A Code session as Markdown: title, folder and model, then the conversation, with tool calls as one-liners.
import type { Row, Session } from "./client";

export function exportMarkdown(session: Session, rows: readonly Row[], agent: string): string {
  const out: string[] = [`# ${session.title}`, ""];
  if (session.cwd) out.push(`Folder: \`${session.cwd}\``);
  if (session.model) out.push(`Model: ${session.model.instanceId} / ${session.model.model}`);
  out.push("");
  let tools: string[] = [];
  const flush = () => { if (tools.length) { out.push(...tools, ""); tools = []; } };
  for (const row of rows) {
    if (row.kind === "tool") { tools.push(`- ${row.tool.title}: ${row.tool.summary}${row.tool.done && row.tool.ok === false ? " (failed)" : ""}`); continue; }
    if (row.kind === "user" || row.kind === "agent") { flush(); out.push(`## ${row.kind === "user" ? "You" : agent}`, "", row.text.trim(), ""); continue; }
    if (row.kind === "ask") { flush(); out.push(`> Asked: ${row.summary}${row.resolved ? ` (${row.resolved})` : ""}`, ""); }
  }
  flush();
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}

export function exportName(session: Session): string {
  const slug = session.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return `${slug || "session"}.md`;
}

export function downloadText(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "text/markdown" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
