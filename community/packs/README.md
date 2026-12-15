# Community packs

A pack adds agents, their skills and routines to Kerr in one step. Packs listed in [`index.json`](index.json) show up
for everyone in Kerr under **Tools > Skill packs**, marked Community.

## What a pack can hold

Packs are data only. Kerr checks every pack against a fixed list of fields before it shows it, and drops any pack that
carries anything else. There is no field for a script or a command, so a pack cannot run code on someone's computer.

| Field | What it is |
| --- | --- |
| `id`, `name`, `version`, `description` | Required text. `id` is lowercase with dashes and must be unique. |
| `agents` | Each with `name`, `section` (the department), `title`, `description` and `soul` (its standing instructions). |
| `skills` | Each with `name` and `body` (Markdown instructions). |
| `routines` | Each with `name`, `prompt` and `schedule` (cron). They install paused. |
| `connectors` | Each with `id` and `label`. Listed as suggestions; never connected for the person. |
| `permissions` | What the pack asks for, shown before install. |

## Share a pack

1. Add your pack to the `packs` list in `index.json`. Copy the shape of the example already there.
2. Run `pnpm exec vitest run kerr-ui/community-packs.test.ts`. It fails if any pack in the list does not pass the check.
3. Open a pull request that says what the pack is for and who it helps.

Keep instructions honest and specific. A pack whose agents claim access they don't have, or that asks for permissions
its work doesn't need, will be asked to change.
