# Kerr and MausBot: what lives where

Kerr is a standalone app. MausBot's code is the parts bin: Kerr runs MausBot's own screens inside its window, on
Kerr's skin, and replaces them with Kerr-native screens one area at a time. Nothing needs the MausBot app.

How it works (0.21): Kerr's page mounts MausBot's data layer (StoreProvider) and stylesheet once. MausBot's Midnight
skin is recoloured to Kerr's palette in `kerr-ui/maus-skin.css`, so hosted screens read as Kerr. Kerr's own CSS loads
last and wins where the two overlap.

Status per area. Native = Kerr's own screen. Hosted = MausBot's screen running inside Kerr. Both = native screen with
MausBot's deeper screen one click away.

| Area | Status | Where in Kerr |
| --- | --- | --- |
| Agent roster, departments, create, rename, move, archive, delete, templates | Native | Agents |
| Agent avatars | Native: the Kerr Orb (also drawn inside reused MausBot screens; an uploaded picture still shows) | everywhere agents show |
| Talking to an agent: transcript, composer, attachments, voice, ask and approval cards, sessions | Reused MausBot chat in Kerr's layout | Agents › agent (middle) |
| Agent settings: overview, identity, soul, skills, memory, library, routines, access, model, permissions, voice, visibility, history, usage | Reused MausBot sections as Kerr pages | Agents › agent › Settings |
| Inbox | Reused MausBot inbox in Kerr's layout | Agents › Inbox |
| Group rooms, new room | Reused MausBot room and room creation in Kerr's layout | Agents › Rooms |
| Agent's computer, browser, phone and data panel | Reused MausBot panel beside the chat | Agents › agent › computer button |
| Chief of Staff, heads, role cards, delegated approvals, chain of command | Native (Kerr only) | Agents |
| Chats: every model answers, discusses and votes | Native (Kerr only) | Chats |
| Coding sessions, diff review, terminal, git, PRs, worktrees, crews | Native (Kerr only) | Code › Kerr |
| Coding: files, usage and export, attachments, `!` commands, effort, session menu, turn footer, models in the picker, engine extensions, worktrees | Native, rebuilt from OpenCode in the Claude Code shape (`docs/kerr/opencode-inventory.md`) | Code |
| Engines, plan limits, billing guard | Native | Fuel |
| Brain overview | Native (Kerr only) | Brain |
| App settings: AI providers and keys, devices and phone, desktops and browser, vault, spending, import and export, data, features, general, appearance, updates | Reused MausBot pages as Kerr pages (no MausBot Cloud account, plan, team or fleet pages) | Settings (gear in the header, Ctrl+, or command palette) |
| Connect apps (app directory, sign-ins, MCP servers) | Reused MausBot directory laid flat as a Kerr page | Settings › Connect apps |

The Classic workspace is gone (0.28). A reused screen that asks for MausBot's settings window or app directory opens the
matching Kerr page instead. Connect apps uses your own free Composio project key (Settings › AI › Other services); Kerr
has no hosted broker. Branding: a sweep in `scripts/testing/kerr-agents/` fails on any visible "MausBot" or "OpenMausBot" text or
MausBot promo component in Kerr's tabs (Fuel's engine import names OpenMausBot on purpose: it is the app it imports from).

