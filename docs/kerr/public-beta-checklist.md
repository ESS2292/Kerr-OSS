# Public beta checklist (Windows)

From the Dec 9, 2026 design review (A09). Each line is either verified in the repository or waits on a decision only the
owner can make. Re-check every line against the build you are about to publish, not against this file.

## Verified in the repository

| Item | Where | State |
|---|---|---|
| Updates come from Kerr's own releases | `electron-builder.yml` `publish` → `ESS2292/kerr` | Verified |
| README download link | `README.md` → `github.com/ESS2292/kerr/releases/latest` | Verified |
| README tells people about the unsigned-publisher warning | `README.md` install step 1 | Present; remove once the build is signed |
| `package.json` homepage and author are Kerr's | `package.json` | Verified |
| Installer product name | `electron-builder.yml` `productName: Kerr` | Verified |
| Apache-2.0 `LICENSE` and `NOTICE` kept, with Kerr's changes stated | `LICENSE`, `NOTICE`, `KERR.md` | Present; confirm NOTICE wording before publishing |
| `enterprise/` absent | repository root | Verified |

## Needs the owner

| Item | Why it waits | Suggested step |
|---|---|---|
| Code signing certificate | A paid certificate (OV or EV, or Azure Trusted Signing) is a purchase. Without it Windows shows "Unknown publisher" and SmartScreen warns. | Choose a provider; then set `publisherName` in `electron-builder.yml` in the same release that first ships signed, never before. |
| Public history | The private history includes upstream commits, other agents' branches and test data. | Decide: publish the full history, or a squashed first public commit. |
| Trademark sweep | KERR.md: the OpenMausBot and MausBot names and the mouse mascot may not ship in a public release. Some screens still say "Import from OpenMausBot" and "MausBot and OpenCode upgrades". `package.json` `name` is still `openmausbot`. | Decide which mentions are factual references to the upstream app (an import source) and which must be renamed. Changing the package `name` or app ids can move user data: test an upgrade from the current install first. |
| Feedback destination | Confirm where in-app feedback and bug reports go before advertising them. | Point them at `ESS2292/kerr` issues or a Kerr address. |
| Screenshots | Public screenshots must come from a synthetic profile, never a real one. | Generate with `pnpm shots` on a fresh fixture. |

## Before each public release

1. `pnpm typecheck`, `pnpm exec oxlint --deny-warnings .`, the full `pnpm exec vitest run`, `pnpm test:electron`.
2. Build the installer by hand (Package Windows workflow or `windows-release` skill) and install it under a standard,
   non-admin Windows account.
3. Check Properties › Digital Signatures on the installer and on `Kerr.exe` (once signing is in place).
4. Confirm the README download and the auto-update feed both point to that exact release.
5. Search the bundled files and screenshots for personal paths, keys and names.
