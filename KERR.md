# Kerr fork notes

Kerr began as a fork of [OpenMausBot](https://github.com/milind-soni/OpenMausBot) (Apache-2.0) and is now a hard fork:
Kerr owns all of this code and changes any of it freely. The last merge from upstream brought in upstream `main` at
`6a8becb` (Dec 3, 2026). Upstream is no longer merged; changes worth having are ported by hand.

## Rules

- Any file may be rewritten, moved or deleted. Code Kerr does not run is deleted rather than kept for upstream's sake.
- `enterprise/` stays deleted. It is source-available, not Apache-2.0, and needs a paid key in production.
- The OpenMausBot and MausBot names and the mouse mascot are Supamaus Software trademarks. None of them may ship in a
  public Kerr release.
- Apache-2.0 still applies to the code that came from upstream: keep `LICENSE` and `NOTICE` intact, and state in
  `NOTICE` that Kerr modified the upstream files.
- Kerr sends nothing to upstream's services (its cloud, broker, analytics or update feed).

## Porting changes from upstream

Upstream stays a read-only reference:

```
git remote add upstream https://github.com/milind-soni/OpenMausBot.git   # once
git fetch upstream main
git log --oneline <last-reviewed>..upstream/main -- <paths Kerr still has>
```

A weekly digest lists new upstream commits that touch code Kerr still has, marked fix, feature or security. For each one
chosen, port the change by hand (or `git cherry-pick -x` when it applies cleanly), run `pnpm typecheck` and the tests
for the touched area, and record the upstream commit in the commit message. Record the newest reviewed upstream commit
here:

- Last reviewed upstream commit: `6a8becb` (Dec 3, 2026)

## CI

Automatic CI is switched off on GitHub (Dec 3, 2026): the private repo's Actions allowance was spent and every run was
refused. The CI, Kerr agents e2e, Relay image and Windows Defender check workflows are disabled in the repository's
Actions settings; their files stay. The installer workflows (Package Windows, Package Ubuntu, Kerr v0.36 validation) still
run when started by hand. Until CI is back, run before each pull request: `pnpm exec tsc -b`, the server typecheck,
`oxlint`, the tests of the changed areas, and `scripts/testing/kerr-agents` (see `.github/workflows/kerr-agents-e2e.yml`
for the steps). To turn a workflow back on: GitHub › Actions › the workflow › Enable workflow.

## OpenCode

The Code tab runs on [OpenCode](https://opencode.ai) as its engine. Kerr owns the Code tab's interface and a thin
adapter; OpenCode itself is bundled at a pinned version inside Kerr's installer and started by Kerr, so nobody installs
it separately. Upgrading means moving the pin and testing the Code tab. The weekly digest also lists new OpenCode
releases.

## What changed from upstream

| Area | Change |
|---|---|
| Edition | `enterprise/` removed; the server reports `{"edition":"oss"}` |
| Name | Product name Kerr; window title, tray, installer, shortcuts |
| Data | `~/.kerr` instead of `~/.openmausbot`, so Kerr and MausBot can sit on one computer without sharing state |
| Identity | App id `com.kerr.app`; saved-app launchers under "Kerr Apps" |
| Updates | Auto-update reads releases from `ESS2292/kerr`, never from upstream |
| Analytics | Off: no upstream PostHog key. A Kerr project key can be set with `VITE_KERR_POSTHOG_KEY` (pages, at build time) and `KERR_POSTHOG_KEY` (desktop main); without one nothing loads or sends and the switch is hidden |
| Promotions | Upstream's upgrade offers, Cloud and Team offers and sponsored cards are off unless switched on in Settings › Features |
| App connections | No upstream Composio broker; apps connect with the person's own Composio key and direct MCP servers |
| Hosted services | Upstream's relay, Cloudflare workers (control plane, Composio broker), docs site and their CI jobs removed |
| Dev tools | Upstream's `*-preview.html` design sandboxes removed |
| Tests | Fixtures live in `~/.kerr`, as Kerr's server reads them |
| Icon | Placeholder Kerr mark (`build/icon.svg`) |

## Release hardening status

- **Mascot artwork:** Replaced with Kerr Orbs everywhere via `setMascotStandIn(orbStandIn)` and Orb-only Identity customization in `BotProfileAvatarCard.tsx` (custom image uploads and AI image generation remain available).
- **Protocol ownership:** Kerr owns the `kerr://` protocol (`kerr://thread/`, `kerr://bot/`, `kerr://app/`, `kerr://settings/`, `kerr://install`), registered in `electron-builder.yml` and `electron/main.mjs`.
- **Cloud / upsells:** Disabled in Kerr; all user-facing Electron error messages and desktop metadata (`com.kerr.app.desktop`, `Kerr-LICENSE.txt`, `Kerr-NOTICE.txt`) belong to Kerr.
- **Docs:** `README.md`, `LICENSE`, and `NOTICE` reflect Kerr with full Apache-2.0 attribution for OpenMausBot and third-party packages.
- **Local verification (while GitHub Actions CI is paused):** Run `pnpm check:kerr`, `pnpm test:electron`, and relevant `vitest run server/kerr/...` suites before tagging a release.
