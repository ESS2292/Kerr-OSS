# Kerr shell: server capability inventory (Phase 0)

Checked 2026-11-28 against an isolated fake-engine fixture (`scripts/control-omb.ts launch`), server 0.1.186, open-source edition. "Verified" means the call was made and the answer read.

| Kerr concept | Server today | Status |
|---|---|---|
| Agent profile | `GET /api/bots` → `bots[]` with `id`, `name`, `soul` (instructions), `modelSelection {instanceId, model}`, `approvalMode`, `chiefOfStaff`, `color` | Verified. A bot is a profile. |
| Session | `bots[].tasks[]` → `threadId`, `title`, `activity`, `busy`, `unread`, `updatedAt`, `modelSelection` | Verified. A task thread is a session, owned by one bot. |
| Session history | `GET /api/threads/:threadId/messages` → `messages[]` (`role`, `kind`, `text`, `parentId`, `digest`) | Verified |
| Send a turn | `POST /api/bots/:botId/messages` `{ text, threadId, followUp? }` (`followUp`: steer, queue, restart) | Verified (fake engine replied) |
| Live stream | `GET /api/events` (SSE). Frames by `kind`: `hello`, `message`, `runtime` (`turn.started`, `item.started`, `item.completed`, `content.delta`, `thread.token-usage.updated`, `turn.completed`), `bot`, `activity`, `done`, `notify` | Verified |
| Engines and auth | `GET /api/instances` → driver kind, version, `authenticated`, `billing` (subscription or API), models with context windows | Verified |
| Approvals | `GET /api/inbox` → `rows[]`; permission answers via `/api/threads/:id/respond` | Endpoint verified, empty in fixture; row shape not yet seen |
| Fuel | `GET /api/limit-resets` → `engines[]`; token usage on `thread.token-usage.updated` | Endpoint verified, empty in fixture |
| Checkpoints | `server/checkpoints.ts` | Exists, not yet called |
| Project (repo folder) | `POST /api/bots/:botId/tasks` `{ title, cwd, projectId, select }` runs a new task in a validated working folder (admin scope); projects exist per bot | Route read in source. **Gap:** no Kerr-wide project list across profiles, no git worktree per session |
| Diff review per hunk | Tool items in `item.started/completed` | **Gap.** No per-hunk accept or reject API |
| Terminal pane | Bot "computers" and browser panes exist | **Gap.** No session-scoped PTY API |

## Narrow server extensions to build (proven gaps)
1. Projects: a Kerr-wide list of repo paths shared by every profile (sessions already accept `cwd`), plus an optional git worktree per session.
2. Change review: capture a baseline at turn start, expose per-file and per-hunk diffs, apply an inverse patch on reject against the expected revision.
3. Session terminal: a PTY in the session's working directory, streamed over the same event channel.

Everything else in the Kerr shell reads and writes through the existing routes above.
