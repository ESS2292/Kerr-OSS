# Kerr

Local-first AI agent orchestration in one workspace. Connect supported models, keep control of approvals, and inspect the work.

![Kerr's Brain: every agent at a glance, with what needs you on the right](docs/media/kerr-brain.png)

![A short tour: Brain, Agents, starter teams and Activity](docs/media/kerr-tour.gif)

## Release status

Kerr-OSS is a public Apache-2.0 source preview, with the original development repository kept private. Linux and macOS passed the [release validation workflow](https://github.com/ESS2292/Kerr-OSS/actions/runs/49529173502) at commit `20c81cb08`. This verifies the listed CI checks, not every feature or native installer.

## Try Kerr

- Check [public releases](https://github.com/ESS2292/Kerr-OSS/releases) for available downloads. The first Windows preview is unsigned and remains a draft until the release review is complete. Linux and macOS native installers are not yet offered.
- Review the release notes, provenance and SHA-256 checksums before running any installer. Do not bypass OS security warnings solely to install a preview.
- For source evaluation, use the development instructions below. Work in an isolated test profile with non-production data and restrict agent permissions.
- Configure a supported model in **Settings > AI**. Ollama can run local models without a cloud API fee; provider-plan eligibility and charges depend on the provider and integration.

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

- Claude: Anthropic distinguishes running its unmodified native CLI under the end user's own sign-in from third-party Agent SDK products. The SDK-based integration requires verification of API-key or supported cloud-provider authentication; Kerr's default SDK policy rejects unsupported consumer OAuth routing; use an approved API key or supported cloud provider. This is not a provider endorsement. See [Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance).
- OpenAI: the official [Codex app-server Sign in with ChatGPT integration](https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server) provides a supported pathway for eligible open-source apps, subject to its registration, user-consent, security and preview requirements. Kerr's implementation is pending end-to-end verification.
- Other providers: support and billing vary; do not assume all subscriptions authorize third-party automation.

## License & Attribution

Kerr is licensed under the **Apache License, Version 2.0** (see [LICENSE](LICENSE) and [NOTICE](NOTICE)).

Kerr originated as a hard fork of [OpenMausBot](https://github.com/milind-soni/OpenMausBot) (Apache-2.0) and includes substantial independent additions and modifications. All upstream and third-party copyright notices are preserved in [NOTICE](NOTICE).
