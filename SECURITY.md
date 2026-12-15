# Security Policy

## Reporting a vulnerability

Please **do not open a public issue** for security problems.

Use [Kerr's private vulnerability reporting](https://github.com/ESS2292/Kerr-OSS/security/advisories/new) when enabled. If private reporting is unavailable, contact the Kerr maintainer privately and request a secure reporting channel without sharing vulnerability details in public. Do not send Kerr reports to the upstream project's maintainers unless the issue is independently confirmed to affect upstream.

Please include the affected version, reproduction steps and impact. Do not include live credentials. Response times are best effort.

## Scope notes for researchers

The following scope is inherited from the upstream architecture and must be verified against each Kerr release; it is not a certification of current behavior.

- The harness server binds **127.0.0.1 only**. Packaged builds allow anonymous loopback reads, but
  public mutations require either the desktop's private per-launch capability or a paired session;
  built-in agent integrations use narrower per-turn capabilities. Anything that makes it reachable
  from off-machine without a paired session, lets one bot reuse another turn's capability, or lets
  a local *unprivileged other user* drive it is a vulnerability. On a hosted or shared workspace
  (service loopback trust, see `docs/self-hosting.md`) a session-less loopback caller — which
  includes every bot's shell — may use only the routes in `SERVICE_ALLOW`
  (`server/request-auth.ts`); reaching an admin route or approving a card that way is a
  vulnerability. The co-located Slack worker's routes (`SERVICE_RELAY_ALLOW`) are closed to
  session-less loopback callers by default and require a dedicated worker-only relay token
  (`x-openmausbot-service-relay`, configured via `OMB_SERVICE_RELAY_TOKEN`, deleted from server
  environment at startup and blocked from all bot child environments), so a bot's shell cannot
  post into Full-access threads or read other conversations over loopback.
- `openmausbot login` asks through `POST /api/auth/cli-login`, which needs no session and grants
  nothing: only Allow in the owner's or an admin's window (an admin route behind the same gate)
  mints a session, and the terminal collects it once with a secret only it holds. A way to get a
  session from that route without a person pressing Allow is a vulnerability. Any program here,
  a bot's shell included, can ask, so the matching code on the card is the person's check. The
  saved session is in the macOS Keychain or a 0600 file, which a bot with Full access, running as
  the person, can read like any of their files.
- API keys live in `~/.openmausbot/config.json` and are write-only through the API (`configured`
  booleans out, never values). The packaged desktop app keeps AI provider and service keys in an
  OS-encrypted store (`credentials.bin`) instead; OpenCode provider keys, per-engine `environment`
  or `key` values, MCP env and header values and `mcp-oauth.json` stay plaintext on every install,
  except a key a bot set from a secret card, which `config.json` holds only as a `vault:<id>` pointer
  into the sealed Vault. Any path
  that echoes a stored secret back — API response, SSE event,
  log line, argv visible in `ps` — is a vulnerability.
- Agents run real CLIs (`claude`, `codex`) with the user's own privileges, and the permission broker
  is the consent layer for risky actions. Bypasses of the broker (approving without a user decision,
  spoofing the broker socket) are vulnerabilities unless that bot is explicitly set to **Full
  access**. Full access is a standing user decision to approve provider permission requests; it must
  never answer questions or silently broaden product-level confirmations such as credentials,
  routines, skills, or peer communication.
- The announcements file (`announcements/announcements.json`, downloaded from `main`; `docs/announcements.md`) is
  untrusted input to every install. A card that renders markup, runs anything, navigates the app's own window, opens a
  non-https address, loads a picture from outside the repository's `announcements/` folder, or makes the download carry
  anything identifying the install or the person is a vulnerability.
- Spawning must never route user-influenced strings through a shell. Report any `shell: true` /
  `cmd.exe` string-building you find.
