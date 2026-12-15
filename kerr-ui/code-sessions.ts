// Which sessions the Code tab lists (Emilio, 2026-12-01): chats with agents stay in Agents and never become Code
// projects on their own. Code lists sessions started there or promoted from Agents, plus any session in a Kerr worktree.
export type CodeThreadState = { threads: Set<string>; root: string | null; seeded: boolean };
const norm = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

export function isCodeSession(session: { threadId: string; cwd: string | null }, state: CodeThreadState): boolean {
  if (state.threads.has(session.threadId)) return true;
  return Boolean(state.root && session.cwd && norm(session.cwd).startsWith(`${norm(state.root)}/`));
}

/** The one-time seed: the server keeps those that ran in a saved project or a Kerr worktree. */
export const seedList = (sessions: readonly { threadId: string; cwd: string | null }[]) =>
  sessions.flatMap((x) => (x.cwd ? [{ threadId: x.threadId, cwd: x.cwd }] : []));
