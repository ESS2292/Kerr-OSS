# OpenCode 2.3.2 inventory for Kerr's Code tab

Walked screen by screen on 2026-11-30 against OpenCode 2.3.2's own app (`opencode serve`, real binary, a scratch git
project and a scripted local model so a turn could run). Screenshots were taken in the sandbox only.

**Target (Emilio, 2026-11-30):** the Code tab looks and works like the Claude Code desktop app, with OpenCode running
underneath. So a feature is rebuilt in Claude Code's shape (session sidebar, chat in the middle, panes for diff, terminal,
files, preview and usage beside it), not in OpenCode's (top tabs, its own wordmark). Claude Code desktop reference
(public docs and release notes, April 2026): parallel sessions sidebar; chat with panes for diff, terminal, file editor,
preview; `+N -M` indicator opening the diff; click a file path to open it; usage panel with context window and session
consumption; Verbose / Normal / Summary; side chat.

Decision key: **have** (Kerr already does it), **rebuild** (milestone C task), **skip** (Kerr owns it another way, or it
does not fit the Claude Code shape).

| OpenCode feature | Kerr today | Decision |
|---|---|---|
| Projects list, add project by folder | Code sidebar, Add project | have |
| Sessions per project, new session (Ctrl+T) | Code sidebar, `+` per project | have |
| Session tabs along the top, reopen closed tab | Sidebar (Claude Code shape) | skip |
| Search sessions (Ctrl+Shift+F), command palette (Ctrl+K) | Palette searches commands and sessions | have |
| Composer: Build / Plan agent | Ask / Auto-edit / Plan (Shift+Tab) | have |
| Model picker grouped by provider, favorites | Model switcher with preview | have |
| Model variant (Default, Low to Max effort) | none | **rebuilt (C4)** |
| `+` menu: images and files (Ctrl+U) | none in Code composer | **rebuilt (C4)** |
| `@` file context, `/` commands (/init, /review, /model, /compact…) | `@` files, `/model /review /compact /clear /init /help` | have |
| `!` shell command from the composer | Terminal panel only | **rebuilt (C4)** |
| Follow-up behaviour: queue or steer | queue (engine default) | skip for now (one behaviour) |
| Run session in: this folder or new worktree | This folder / separate copy | have |
| Context ring in the session header (tokens) | context meter in composer | have |
| Session context panel: provider, model, context limit, usage %, input / output / reasoning / cache tokens, cost, messages, created, last activity | Fuel tab: input, output, cost only | **rebuilt (C3)** as the Usage pane |
| Export session | none | **rebuilt (C3)** |
| Session menu: rename, export, delete | none in Code | **rebuilt (C5)** |
| Turn footer: agent · model · duration · tok/s, copy response | none | **rebuilt (C5)** |
| Timeline grouping ("Used 1 Write"), detail level | Verbose / Normal / Summary | have |
| Side panel tabs: Review, Terminal, Open file (Ctrl+Alt+P) | Changes, Terminal, Preview, Plan, Rules; Files says "shows here" | **rebuilt (C2)** Files tab: tree, file view with line numbers, quick editor with safe save, Ctrl+Alt+P, Open on a tool call |
| Review with per-line comments | Diff review with comments | have |
| Settings › Providers (connect API keys, OpenCode Go) | Fuel engines; subscriptions only | skip (no paid keys) |
| Settings › Models (which models show in the picker) | all models shown | **rebuilt (C6)** Code › Settings › Models |
| Settings › Extensions: MCPs, Plugins, Skills | agent Access and Skills settings (per agent) | **rebuilt (C6)** Code › Settings › Extensions, read from the private `opencode serve` |
| Settings › Worktrees: list, disk use, remove | worktrees created, never cleaned | **rebuilt (C6)** Code › Settings › Worktrees (size, uncommitted work, remove) |
| Settings › Projects | sidebar add / hide | have |
| Settings › Appearance (themes, fonts), Notifications, Sounds | Kerr's own look; MausBot notifications | skip |
| Settings › Shortcuts editor | fixed Kerr shortcuts | skip for now |
| Settings › Server (connections, terminal shell) | Kerr owns its server | skip |
| Experimental, About, OpenCode wordmark | not wanted | skip |
| Remote pairing, tunnels, updater | Kerr owns these | skip |

C2 to C6 are built (virtual test: `scripts/testing/kerr-code/`, 26 checks). C7 removed the Kerr / OpenCode switch and the hosted OpenCode app; OpenCode runs underneath as the engine, and a private `opencode serve` remains only for Code settings › Extensions.
