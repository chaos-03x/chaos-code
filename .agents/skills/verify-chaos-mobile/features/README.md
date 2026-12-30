# Chaos Code Mobile verification map

This directory is the maintained source of user-facing verification recipes for the Chaos Code
Mobile Bot UI (`apps/mobile/src/features/bots/`), driven on the `ChaosPixel` Android emulator
with `agent-device`. Read this index first, then open the matching feature file as a recipe.
When Mobile changes, run `/maintain-verification-skill` to keep these maps accurate.

## Baseline preconditions

- An isolated stack is running from `node .agents/skills/verify-chaos-mobile/scripts/mobile-verify-env.mjs start`:
  throwaway `--state-dir` under `/tmp`, seeded fixtures, backend on its claimed port, Metro on
  its claimed port, both `adb reverse` entries on `emulator-5554`, and the app paired on
  `ChaosPixel` (`com.t3tools.t3code.dev`).
- The manifest `<state-dir>/verify-mobile-run.json` is readable and `STATUS` is `ready`; the
  agent-device session is `AGENT_DEVICE_SESSION` from that manifest (pass `--session <name>`).
- Seeded data is present: 3 projects (`Chaos Code`, `React Demo`, `Ops Notes`), 7 ordinary
  threads, 2 folders (`核心团队`, `发布`), 3 Bots (`Star-C 主理` active/pinned, `周报助手`
  paused, `PR 审校` active), Telegram `paired` / Lark `configured` connectors, 2 active + 1
  paused automation, `MEMORY.md`/`SOUL.md` revisions, Archived History segments, and 2 group
  chats (产品发布室 with 2 topics / 8 messages, 周报编辑部 with 1 topic / 2 messages).
- `node .agents/skills/verify-chaos-mobile/scripts/mobile-verify-env.mjs doctor --state-dir <state-dir>`
  exits `0` with all checks passing.
- Never drive an instance that this skill did not start, and never touch `~/.t3/userdata` or
  `~/.chaos-code`.

## Driving conventions

- Treat every `agent-device` command in the recipes literally; add `--session <session>` (and
  `--json` for machine-readable output). After the session is open, the target device is bound
  by the session.
- Prefer stable accessibility labels (`label="..."`), `id=<testID>` and roles from
  `snapshot --json` over coordinates. Take a fresh `snapshot` after mutations if refs go stale.
- Use `press ... --settle`, `fill ... --settle`, `scroll down --settle`, `back --settle` and
  the returned diffs; only `open`, `snapshot` and `close` do not accept `--settle`.
- Chinese labels are UTF-8 shell literals — quote them (`label="周报助手"`).
- Mobile is Chat-first (Entry A): tapping a Bot in Home's calm vertical `Bots` list opens its
  main chat directly. Bot Home is reached from `ThreadHeader`'s `Open bot workspace`; the
  `Bot settings` gear beside it opens settings in one tap.
- Home's Bot area is a collapsible `Bots` list with a persistent `Group chats` row opening the
  dedicated group directory. There is no horizontal Bot strip or Home `[Threads | Group chats]`
  segmented switcher.
- Bot settings pages use strict one-layer `ListSection`s, borderless `ListInputRow`s, inline
  auto-save marks, and native bottom sheets (including the Model Picker Sheet).
- Start each recipe from the paired Home screen unless it states otherwise.

## Proof and skipped-flow reporting

- Capture the user action and the resulting state, not just a final screen: a `1080×2400`
  PNG before/after (or per-state) under `--artifacts-dir`, plus `snapshot --json` saved as a UI
  hierarchy dump.
- Verify side effects independently with read-only SQLite on the same isolated state directory:
  `<state-dir>/bots/userdata/bots.sqlite` for Bot tables and `<state-dir>/userdata/statev2.sqlite`
  for projects/threads. Do not write fixtures by hand to make a flow pass.
- Save the SQLite transcript (`sqlite-check.txt`), a structured `report.json`, and regenerate
  the Visual Atlas (`atlas --dir <artifacts-dir>`) after the last screenshot.
- A flow that cannot be reached is reported as skipped with the attempted command and the
  unmet precondition (for example a missing provider/model). Do not weaken the flow or report a
  different entry point as proof of the skipped one.

## Feature entries

Each feature file starts with an H1 and a paragraph describing user-visible behavior, then uses
these four H2 sections in order: `Sub-features`, `How to get to it (user POV)`,
`Driving it with agent-device` (starting with `Preconditions:`), and `Gotchas`. Maps name user
paths, stable handles, required state, commands and observable proof — not implementation
details.

| Feature                   | File                                                               | Covers                                                                                                                 |
| ------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| Bot strip & create        | [bot-strip-and-create.md](./bot-strip-and-create.md)               | Home calm collapsible `Bots` list, folder pills, Entry A chat tap, `Group chats` row, blank/template/appearance create |
| Bot home & chat           | [bot-home-and-chat.md](./bot-home-and-chat.md)                     | Entry A main chat, `ThreadHeader` actions, calm Bot Home sections, side chats, room links, More actions                |
| Bot settings & connectors | [bot-settings-and-connectors.md](./bot-settings-and-connectors.md) | Settings directory, one-layer auto-save profile, Model Picker Sheet, Organization/Machine, flat connectors             |
| Automations & memory      | [bot-automations-and-memory.md](./bot-automations-and-memory.md)   | Memory & SOUL editors/revisions/pending writes, automations menu/editor/history, PR watch, OFF proactive rows          |
| Groups                    | [bot-groups.md](./bot-groups.md)                                   | Dedicated `Group chats` directory, new room sheet, room topics/messages/composer, Manage room + topic delete           |
