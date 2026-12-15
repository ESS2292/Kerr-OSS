# Public preview release checklist

Recheck every gate for the exact release commit and installer. A green CI job is not a security certification.

## Verified on 2026-12-15

| Gate | Evidence |
| --- | --- |
| Public source distribution | [Kerr-OSS](https://github.com/ESS2292/Kerr-OSS); private development history remains separate |
| Clean initial public commit | `4cbf2f4ca898b8f7eb1988f76a5eb21c460160f3`, no parents |
| License and attribution | LICENSE, NOTICE, LICENSING.md, third_party/ |
| Update destination | electron-builder.yml points to ESS2292/Kerr-OSS |
| CI | [Linux and macOS validation](https://github.com/ESS2292/Kerr-OSS/actions/runs/49529173502) on `20c81cb08` |
| Public reporting | [Issues](https://github.com/ESS2292/Kerr-OSS/issues) for non-sensitive reports; SECURITY.md for private vulnerability reporting |

## Before publishing installers

- Verify the immutable build commit and SHA-256 of each exact installer; ensure tag and release notes match. Do not substitute a later source commit for the artifact's actual provenance.
- Reproduce the Windows preview under a standard non-admin user with an isolated profile. Verify startup, permission approvals, shutdown, uninstallation, and update behavior.
- Confirm redistribution and attribution for all bundled files, binaries and assets, and review vulnerability reports. Do not distribute private runtime files.
- Verify the service relay and provider authentication regression tests. Confirm any required provider registration independently.
- Document unsigned status accurately. Native Linux/macOS installers are separate release gates.
- Confirm feedback links and public screenshots use synthetic, non-private data.
- Publish a prerelease only after the remaining checks are evidenced. Never publish the original private Git history.

Do not publish npm packages using the inherited upstream package identity.
