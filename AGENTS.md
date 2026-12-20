# Kerr — Engineering Guide (`AGENTS.md`)

Kerr is a local-first, multi-model AI desktop cockpit and coding-agent control plane (Apache-2.0). A Node server manages provider sessions, isolated Git worktrees, hidden-ref checkpoints, durable `Jobs`/`WorkLedger` state, `ai-memory`, and `kerr.json` project actions across desktop (Electron), web, CLI (`kerr`), and phone companion surfaces.

## Non-Negotiable Principles

1. **Local-first & zero telemetry by default.** All runtime state lives under `~/.kerr`. Never phone home to upstream brokers, upsells, or analytics unless the user explicitly opts in.
2. **Verified evidence over claims.** Server-owned `WorkLedger` receipts and approvals stay authoritative (`403` on client-forged checks).
3. **Performance is a feature.** Keep stdout streaming off SQLite (`CommandOutputHub`), enforce eager bundle chunk budgets (`pnpm verify:chunks`), and avoid continuous GPU-pegging animations.
4. **Honest provider compliance.** Keep `claude-sdk-policy.ts` fail-closed on unsupported consumer OAuth SDK routes, preserve OpenAI SIWC PKCE/JWKS/revocation invariants, and exclude proprietary `@cursor/sdk` binaries from OSS bundles.

## Three Ways to Hurt Yourself

1. **Never touch `~/.kerr` live state.** `~/.kerr` holds the developer's real local Kerr database and sessions. Tests and dev checks must always use an isolated temp `OMB_DATA_DIR`.
2. **Never kill processes by broad pattern.** Do not run broad `pkill -f` or `Stop-Process -Name node` commands; terminate only PIDs you spawned.
3. **Never commit credentials, local machine paths, or build outputs.** Keep `release/`, `dist/`, raw secret-scan reports, and personal paths (`C:\Users\...`) out of Git.

## Hit Every Surface Before Finishing a Change

- **Backend & Auth:** New `/api/kerr/*` endpoints must check `auth.scopes.includes("admin")` (or narrower explicit scope), validate `isAbsolute(cwd)` on filesystem inputs, and fail closed.
- **UI & Accessibility:** Verify contrast (`pnpm check:contrast`), keyboard navigation (`Ctrl/Cmd+K`, `Escape`), and progressive disclosure so first-run stays clean.
- **CLI & Packaging:** Keep `scripts/kerr-cli.mjs`, `electron-builder.yml`, and `test:packaged-server` green.
- **Cross-Platform:** Preserve LF endings and `100755` executable modes on POSIX scripts (`build/*.sh`, `scripts/install.sh`, `server/testing/fake-*.ts`).

## Verification Commands

```bash
pnpm check:changed        # Fast check on touched areas
pnpm typecheck            # Full TypeScript check (web + server + phone-protocol)
pnpm lint                 # oxlint --deny-warnings (must be 0 warnings)
pnpm check:contrast       # WCAG >= 4.5:1 contrast across all 6 Kerr themes
pnpm check:kerr           # Full Kerr UI & theme suite
pnpm build && pnpm verify:chunks   # Production build + startup chunk budget gate
pnpm test:electron        # Electron main/preload/updater suite
pnpm test:packaged-server # Packaged server bundle smoke checks (8/8)
pnpm eval                 # Offline behavioral eval harness (6/6)
```

## Documentation Discipline

- Keep `docs/kerr/` concise and decision-oriented; link to source files rather than duplicating catalogs that drift.
- Never commit ephemeral scratch plans, raw scan logs, or PR-only screenshots.
