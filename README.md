# Kerr

Every AI you already pay for, in one place. Agents that keep working while you're away. You approve what matters.

![Kerr's Brain: every agent at a glance, with what needs you on the right](docs/media/kerr-brain.png)

![A short tour: Brain, Agents, starter teams and Activity](docs/media/kerr-tour.gif)

## Release status

Kerr is currently a private development preview. A public source distribution and independently validated installers are not yet available. The instructions below describe the development workflow; check the exact release and its provenance before installation.

## Install in 2 minutes

1. Download the latest installer from [Releases](https://github.com/ESS2292/kerr/releases/latest):
   `Kerr-<version>-setup.exe` on Windows, the `.dmg` on macOS, the `.AppImage` or `.deb` on Linux.
2. Run it. The Windows installer isn't code-signed yet, so Windows may warn about an unknown publisher: choose
   **More info**, then **Run anyway**.
3. Kerr opens on the Brain. Under **Start your team**, pick a team and a model. If [Ollama](https://ollama.com) is
   installed, its models are listed first and cost nothing. Otherwise configure an explicitly supported provider authentication method in **Settings > AI**. Provider-plan eligibility and charges depend on the provider and integration.
4. Type a question in the box at the top. Kerr sends it to the right agent.

| Agents | Starter teams | Chats |
| --- | --- | --- |
| ![Agents: the team as an org chart](docs/media/kerr-agents.png) | ![Starter teams on a free local model](docs/media/kerr-teams.png) | ![Chats: several models answer, with the cost shown before Send](docs/media/kerr-chats.png) |

---

**Kerr** is a local-first, multi-model AI desktop cockpit for Windows, macOS, and Linux. Connect supported provider accounts, API keys, and local models (Claude, OpenAI / Codex, Gemini, Grok, GitHub Copilot, OpenRouter, Ollama, Z.ai, Amazon, Meta, Nvidia, and more) into one unified workspace with zero cloud lock-in and zero telemetry by default.

---

## Core Workspaces

### 1. Brain — Situational Awareness & Smart Router
- **3D / 2D Live Constellation** showing every agent, live tool-firing synapses, handoff arcs, and an interactive `ai-memory` Cortex ring.
- **Smart AskBox** with role-card routing, subscription plan-rate quota shift suggestions, **Pin-to-Target** (up to 4 agents), **1-Prompt Mission Split** (parallel tracks), live `ai-memory` recall, and **Hands-Free Voice Command** (native dictation + optional auto-send).
- **Quick-Inspect Drawer** (live step, 1-click Approve/Deny, inline ModelSwitcher, Stop), **Proactive Brain Radar**, **Day Scrubber Replay**, **Morning Briefing** (with Read Aloud), **Away Digest**, and global **Quick Ask** (`Ctrl+Alt+Space`).
- **Activity (`Ctrl+Shift+M`)**: what needs you, missions, coding crews, the work queue and live sessions in one view, with today's finished and failed counts, a link to Day recap, and an **Access log** of what each agent edited, ran and read.

### 2. Agents — Persistent AI Organization
- Group specialist agents by department with a **Chief of Staff**, department heads, role cards, delegated approval levels (`Off` / `Routine` / `Most` / `Everything`), and a live chain-of-command **Handoffs** graph.
- Full per-agent configuration (Soul, Skills, Memory, Library, Routines, Permissions, Voice, Computer & Browser tools) rendered with Kerr Orbs and Kerr's Noir / Ice / Graphite themes.

### 3. Chats — 10-Mode Multi-Model Council
- Dynamically mirrors your General department specialists (up to 12 distinct seats with 1-click **Sync from General**) plus instant **Seat Presets** (`Fast 4`, `Frontier 6`, `Full 12`, `Custom`).
- **Live token streaming** per seat, quorum-aware straggler grace, and **10 structured protocols** via a grouped Mode Switcher:
  - **Decide & Verify:** `Consensus`, `Evidence`, `Debate`, `Web Research` (live public web sources `[W1]–[W6]` + cited Research Brief)
  - **Explore & Create:** `Quick Compare` (`1 Round · Fast` with Pin Winner & 1-click Escalate), `Brainstorm` (`Top 5 Ranked`), `Workshop` (`Draft → Critique → Polish`)
  - **Strategize & Stress-Test:** `Boardroom` (12 distinct executive lenses → Decision Brief), `Premortem` (failure-mode audit & fixes), `Forecast` (2-round Delphi panel with median/range gauge)
- A **cost preview** before Send: model calls, tokens, time, which plan or key pays, and a cheaper way to ask.
- 1-click **Save to `ai-memory`**, **Copy or download the whole chat as Markdown** (every seat's reasoning included), **Speak aloud**, **Do this in Code**, or **Add to the queue**.

### 4. Code — Multi-Agent Software Engineering
- Runs on bundled **OpenCode** (`2.3.2`) with Kerr-wide project tracking, isolated **git worktrees** per session, diff review with Keep / Reject per file and per hunk plus one-click **Undo this session**, integrated PTY terminal, built-in Git commit / push / PR + CI auto-fix loop, Plan board, Rules (`AGENTS.md` / `CLAUDE.md`), Files tree + Quick Open, Preview pane, Branch Map, Repo Atlas, Day Recap, Side Chat, and `!command` execution.
- **Coding Crews:** Lead splits a request → parallel Writers work in isolated worktrees → independent Reviewer scores & iterates → automated diff/test verification → clean merge.

### 5. Work Drawer & Local Spine
- **Queue:** Overnight/background task runner with crash recovery.
- **Routines Hub:** Unified schedule & trigger dashboard across all Kerr agents (Daily, Weekdays, Interval, Cron, Run now, Pause/Enable, Cancel, 7-day pass rates, and optional `ai-memory` logging).
- **Local `ai-memory`:** Zero-secret local MCP bridge for Kerr's agents, Code auto-briefings, Brain Cortex recall, and Chats wiki exports.
- **Kerr Bench & Model Duel:** Reproducible task benchmarking and head-to-head model comparison.
- **Plan gauges & Budget Guard:** Subscription plan-rate gauges and `subscriptions-only` vs `allow-metered` protection.
- **Skill packs (Tools > Skill packs):** agents, skills and routines in one install, including community packs from [`community/packs`](community/packs/README.md).

---

## Local-First Architecture & Privacy

- All data lives locally in `~/.kerr` (never shared with upstream apps).
- Zero hosted cloud accounts, zero upstream brokers, and zero analytics unless explicitly configured via build/runtime env vars.
- Deep links use the `kerr://` protocol (`kerr://thread/...`, `kerr://bot/...`, `kerr://app/...`, `kerr://settings/...`, `kerr://install?url=...`).

---

## Development

Requires **Node.js 24+** and **pnpm**.

```bash
pnpm install

# Run full Kerr quality gate (oxlint --deny-warnings, tsc app+server, Noir/Ice/Graphite contrast, kerr-ui vitest)
pnpm check:kerr

# Run desktop app in development
pnpm dev:desktop

# Build production UI, server bundle, and Windows installer
pnpm build
pnpm build:server
pnpm exec electron-builder --win --publish never
```

See [KERR.md](KERR.md) for fork notes, OpenCode pin details, and architecture conventions. What's shipped and what's next is in [ROADMAP.md](ROADMAP.md); how to contribute is in [CONTRIBUTING.md](CONTRIBUTING.md).

---

## Provider authentication

Kerr does not sell or share provider subscriptions. Use your own credentials and only the authentication mechanisms authorized for the specific provider and integration. Local model availability does not imply zero cost for cloud providers.

- Claude: Anthropic distinguishes running its unmodified native CLI under the end user's own sign-in from third-party Agent SDK products. The SDK-based integration requires verification of API-key or supported cloud-provider authentication; subscription-backed SDK routing is not cleared for the public release. See [Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance).
- OpenAI: the official [Codex app-server Sign in with ChatGPT integration](https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server) provides a supported pathway for eligible open-source apps, subject to its registration, user-consent, security and preview requirements. Kerr's implementation is pending end-to-end verification.
- Other providers: support and billing vary; do not assume all subscriptions authorize third-party automation.

## License & Attribution

Kerr is licensed under the **Apache License, Version 2.0** (see [LICENSE](LICENSE) and [NOTICE](NOTICE)).

Kerr originated as a hard fork of [OpenMausBot](https://github.com/milind-soni/OpenMausBot) (Apache-2.0) and includes substantial independent additions and modifications. All upstream and third-party copyright notices are preserved in [NOTICE](NOTICE).
