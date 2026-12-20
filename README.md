<h1 align="center">Kerr</h1>

<p align="center">
  <strong>Local-first, multi-model AI cockpit & coding-agent control plane.</strong><br/>
  Brain · Persistent Agents · 10-Mode Council Chats · Code Crews & Worktrees · Zero Telemetry by Default
</p>

<p align="center">
  <a href="https://github.com/ESS2292/Kerr-OSS/actions/workflows/kerr-oss-validation.yml">
    <img src="https://github.com/ESS2292/Kerr-OSS/actions/workflows/kerr-oss-validation.yml/badge.svg" alt="Kerr OSS Validation" />
  </a>
  <a href="./LICENSE">
    <img src="https://img.shields.io/badge/license-Apache%202.0-blue.svg" alt="Apache-2.0 License" />
  </a>
  <a href="https://github.com/ESS2292/Kerr-OSS/releases">
    <img src="https://img.shields.io/github/v/release/ESS2292/Kerr-OSS?include_prereleases" alt="Releases" />
  </a>
</p>

![Kerr's Brain: every agent at a glance, with what needs you on the right](docs/media/kerr-brain.png)

![A short tour: Brain, Agents, starter teams and Activity](docs/media/kerr-tour.gif)

---

## Release Status & What You Get

Kerr-OSS is a public Apache-2.0 source preview, with the original development repository kept private. Review release notes, provenance, and `SHA256SUMS.txt` before running any preview installer; do not bypass OS security warnings solely to install an unsigned preview.

- **Local-first & private by default.** All state lives in `~/.kerr`. Zero cloud lock-in, zero upstream brokers, and zero telemetry unless you explicitly enable it.
- **Every model & coding agent in one place.** Start free with local **Ollama / LM Studio**, or connect supported API keys and first-party CLIs (**OpenAI / Codex**, **Claude**, **Gemini / Antigravity**, **OpenCode**, **OpenRouter**, **Hermes**, and more) with **budgeted portable handoffs** when switching providers mid-thread.
- **Verified autonomous execution.** Server-owned durable `Jobs` & `WorkLedger`, bound single-use approvals, host-only verification receipts, isolated Git worktrees, and **hidden Git ref checkpoints** for atomic 1-click undo that never pollutes your branch history.
- **Project-aware out of the box (`kerr.json`).** Check a `kerr.json` into any repo to declare default worktree mode, setup scripts, dev preview URLs, and settle cleanup—or open a **`No project` scratch workspace** in one click for non-Git tasks, research, or video editing.
- **Fast, keyboard-first daily ergonomics.** Global `Ctrl/Cmd+K` Command Palette, `Alt+1–5` pinned favorite models in the composer, Prompt Stash above the composer, zero-AI `Note` entries into shared context, and ring-buffered live stdout streaming (`CommandOutputHub`).
- **Open source (Apache-2.0).** Full upstream and third-party attributions preserved in [`NOTICE`](./NOTICE); see [`TRADEMARK.md`](./TRADEMARK.md) for fork branding guidelines.

---

## Install

### Desktop App & CLI

| Platform | Command / Download |
| --- | --- |
| **Windows (Installer / ZIP)** | Download from [GitHub Releases](https://github.com/ESS2292/Kerr-OSS/releases) *(unsigned preview—verify `SHA256SUMS.txt`)* |
| **Windows (PowerShell CLI)** | `irm https://raw.githubusercontent.com/ESS2292/Kerr-OSS/main/scripts/install.ps1 \| iex` |
| **macOS / Linux (Shell CLI)** | `curl -fsSL https://raw.githubusercontent.com/ESS2292/Kerr-OSS/main/scripts/install.sh \| sh` |
| **Package Manager Manifests** | Ready templates in [`packaging/`](./packaging/) (`winget`, `scoop`, `homebrew`) |
| **From Source (Node 24+ / pnpm)** | `git clone https://github.com/ESS2292/Kerr-OSS && cd Kerr-OSS && pnpm install --frozen-lockfile && pnpm dev:desktop` |

> **Preview signing note:** Windows and macOS code-signing certificates are not yet attached to preview builds. Verify artifact digests against `SHA256SUMS.txt` on every release.

### The `kerr` Command

```bash
kerr                     # Start Kerr server and open the web cockpit
kerr ./my-project        # Open a project folder directly in Kerr
kerr serve               # Start headless server (no browser auto-open)
kerr pair                # Print pairing link / QR metadata for phone & remote devices
kerr doctor              # Check Node, Git, provider CLIs, local Ollama, and ~/.kerr health
kerr status              # Inspect running local server & multi-route connectivity
```

---

## Core Workspaces

| Agents | Starter teams | Chats |
| --- | --- | --- |
| ![Agents: the team as an org chart](docs/media/kerr-agents.png) | ![Starter teams on a free local model](docs/media/kerr-teams.png) | ![Chats: several models answer, with the cost shown before Send](docs/media/kerr-chats.png) |

1. **Brain — Situational Awareness & Smart Router:** Live 3D/2D agent constellation, smart `AskBox` with role-card routing, Pin-to-Target, 1-Prompt Mission Split, `SignalRadar`, `DayScrubber`, `OperatingBrief`, global Quick Ask (`Ctrl+Alt+Space`), and unified Activity & Access Log (`Ctrl+Shift+M`).
2. **Agents — Persistent AI Organization:** Specialist agents grouped by department under a Chief of Staff with delegated approval levels (`Off` / `Routine` / `Most` / `Everything`), live Handoffs graph, and per-agent Soul, Skills, Memory, Routines, Voice, Computer, and Browser tools.
3. **Chats — 10-Mode Multi-Model Council:** Up to 12 live-streaming specialist seats (`Fast 4`, `Frontier 6`, `Full 12`, `Custom`) with pre-send cost preview across 10 structured protocols (`Consensus`, `Evidence`, `Debate`, `Web Research`, `Quick Compare`, `Brainstorm`, `Workshop`, `Boardroom`, `Premortem`, `Forecast`).
4. **Code — Multi-Agent Software Engineering:** Isolated Git worktrees, `kerr.json` project actions, hidden Git ref checkpoints, Keep/Reject per file and hunk + 1-click Undo, integrated PTY terminal, Git commit/push/PR + CI auto-fix, `No project` scratch workspaces, and parallel **Coding Crews** (Lead → Writers → Reviewer → Verify → Merge).
5. **Work Drawer & Local Spine:** Crash-recoverable overnight Queue, Routines Hub, zero-secret local `ai-memory` MCP bridge, Kerr Bench & Model Duel, Plan Gauges & Budget Guard, and installable Skill Packs ([`community/packs`](./community/packs/README.md)).

---

## Project Configuration (`kerr.json`)

Drop a `kerr.json` in your repository root (schema at [`docs/schemas/kerr.json`](./docs/schemas/kerr.json)) to share worktree defaults and project actions:

```json
{
  "$schema": "./docs/schemas/kerr.json",
  "defaultWorktreeMode": "worktree",
  "scripts": [
    { "name": "Setup", "command": "pnpm install --frozen-lockfile", "icon": "configure", "runOnWorktreeCreate": true, "async": false },
    { "name": "Dev", "command": "pnpm dev", "icon": "play", "previewUrl": "http://localhost:5173", "autoOpenPreview": true, "stopOnSettle": true },
    { "name": "Test", "command": "pnpm test", "icon": "test" }
  ]
}
```

---

## Development & Verification

Requires **Node.js 24+** and **pnpm 10.33.0**.

```bash
pnpm install --frozen-lockfile
pnpm typecheck            # TypeScript check (web + server + phone-protocol)
pnpm lint                 # oxlint --deny-warnings (0 warnings)
pnpm check:contrast       # WCAG >= 4.5:1 contrast across all 6 Kerr themes
pnpm check:kerr           # Kerr UI & theme test suite
pnpm build && pnpm verify:chunks  # Production build + startup bundle budget check
pnpm test:electron        # Electron main/preload/updater suite
pnpm test:packaged-server # Packaged server bundle smoke suite
pnpm eval                 # Offline behavioral evaluations
```

See [`AGENTS.md`](./AGENTS.md), [`KERR.md`](./KERR.md), [`ROADMAP.md`](./ROADMAP.md), and [`CONTRIBUTING.md`](./CONTRIBUTING.md) for engineering rules and contribution guidelines.

---

## Provider Authentication & Compliance

Kerr does not sell, proxy, or share provider subscriptions. Use your own credentials and only authentication mechanisms authorized for each provider:

- **Claude:** Anthropic distinguishes running its unmodified native CLI under the end user's own sign-in from third-party Agent SDK products. Kerr's default SDK policy (`server/drivers/claude-sdk-policy.ts`) rejects unsupported consumer OAuth routing and requires `ANTHROPIC_API_KEY`, Amazon Bedrock, Google Vertex AI, Microsoft Foundry, a configured custom/local gateway, or an `apiKeyHelper` while stripping `CLAUDE_CODE_OAUTH_*` env vars. Native unmodified `claude` CLI status/sign-in is inspected read-only without reading or forwarding consumer OAuth tokens. This is not a provider endorsement. See [Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance).
- **OpenAI:** Supports API keys and the official [Codex app-server Sign in with ChatGPT integration](https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server) pathway (`wire_api="responses"`, PKCE `S256`, JWKS validation, file-locked token rotation, remote revocation), subject to its registration, user-consent, security, and preview requirements (pending end-to-end verification).
- **Grok Build (`@cursor/sdk`):** Proprietary `@cursor/sdk` runtime binaries are excluded from Kerr OSS desktop distributions by default and fail closed unless supplied independently.
- **Other providers:** Support and billing vary; do not assume all subscriptions authorize third-party automation.

---

## License & Attribution

Licensed under the **Apache License, Version 2.0** ([`LICENSE`](./LICENSE), [`NOTICE`](./NOTICE)). Kerr originated as a hard fork of [OpenMausBot](https://github.com/milind-soni/OpenMausBot) (Apache-2.0) and preserves all upstream and third-party copyright notices. See [`TRADEMARK.md`](./TRADEMARK.md) for branding terms.

---

## Works well with
- [SkillFoundry](https://github.com/ESS2292/skillfoundry) — Python MCP server for progressive `SKILL.md` discovery, validation, evolution, and outcome tracking.
- [Kerr-OSS](https://github.com/ESS2292/Kerr-OSS) — Local-first multi-model AI agent workspace (Apache-2.0).
- [skyfall](https://github.com/ESS2292/skyfall) — Zero-token Windows desktop & browser automation for Google Antigravity.
