# OpenCode patch set

Kerr runs upstream OpenCode, pinned in `server/drivers/acp/opencode-release.ts` (currently **2.3.2**). Changes Kerr needs go here as small patches that apply cleanly to the pinned release; each one says why upstream config, flags or ACP cannot do it instead.

## Patches

None. Everything Kerr needs so far is reachable without modifying OpenCode:

| Need | How, without a patch |
|---|---|
| Kerr-owned providers and models | `OPENCODE_CONFIG_CONTENT` or `OPENCODE_CONFIG`, plus `OPENCODE_MODELS_PATH` |
| Offline | `OPENCODE_DISABLE_MODELS_FETCH=true` with a local models file |
| No self-update behind Kerr's back | `OPENCODE_DISABLE_AUTOUPDATE=1` (already set by the driver) |
| Mid-session model switch | ACP `session/set_config_option` (stable in ACP v1) |

## Upgrade check
On a new pin: run the OpenCode e2e tests (`server/opencode-*.e2e.test.ts`, `server/kerr-model-switch.e2e.test.ts`) with `OMB_OPENCODE_E2E_CLI` set to the new binary, then apply each patch above in order with `git apply --check`.

Fixed 2026-11-28: the inherited `opencode-variants.e2e` test passed `--pure`, which OpenCode 2.x removed. The flag is gone from the test wrapper and the test passes on 2.3.2.
