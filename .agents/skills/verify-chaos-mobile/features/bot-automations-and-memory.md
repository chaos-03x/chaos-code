# Bot automations and memory

Memory & SOUL edits a Bot's Home files with revision history and pending write intents.
Automations manages recurring and event-driven Bot runs, run history, proactive check-ins and
PR watching. Users reach both from Bot settings.

## Sub-features

- `memory-files` — `Memory & SOUL` page with `MEMORY.md` / `SOUL.md` chips, editor labeled
  `<path> content`, `Save <path>`, `Reload`, `Revision N`, and `Revision history` rows
  (`vN · Saved`, `Undo` for reverts).
- `memory-pending-writes` — `Pending Home writes` section listing intents from another machine
  (`Base version N · Attempts M`, status chip, `Retry`/`Abandon`), plus `Recently closed` and
  `Results that never arrived` diagnostics.
- `memory-conflict` — version conflict state (`Version conflict`, `Reload file`/`Reload
  latest`) when a file changes elsewhere.
- `automations-list` — `Automations` page with `New automation`, cards showing name, status
  chip (`Active`/`Paused`/`Archived`), humanized schedule + time zone (`0 9 * * 1-5` →
  `Every day at 9:00 AM · China Time`), next/last run, and buttons `Pause`/`Resume`, `Run now`,
  `Edit`, `Delete`.
- `automations-editor` — `New automation`/`Edit automation` form with `Automation title`,
  `Automation prompt`, schedule presets/sections, time zone (`Automation custom time zone`),
  `Create automation`/`Save automation`, `Cancel`/`Cancel edit`.
- `automations-history` — `Show run history`/`Hide run history`, `Refresh automation runs`,
  rows with `trigger · status` (`scheduled · completed`, `scheduled · failed`), `Cancel run`
  for active runs.
- `automations-proactive-and-pr` — `Proactive` settings/save/run-now and GitHub PR watch
  sections on the same Automations page.

## How to get to it (user POV)

- Open a Bot workspace → scroll to `Manage` → `Bot settings` → tap `Memory & SOUL`.
- On `Memory & SOUL`, switch between `MEMORY.md` and `SOUL.md` chips, edit the textarea, press
  `Save <path>`, `Reload`, or `Undo` on a revision row.
- Open `Bot settings` → tap `Automations`; press `New automation` to compose a schedule, or
  use `Edit`, `Pause`/`Resume`, `Run now`, `Delete` on an existing row; toggle run history.

## Driving it with agent-device

Preconditions:

- Healthy paired run with seeded fixtures (`doctor --state-dir <state-dir>` exits `0`).
- Seeded `Star-C 主理` has `MEMORY.md` at revision 4 with history `v1…v4`, `SOUL.md` at
  revision 2, 3 saved revisions for Star, one pending Home write intent, and 3 automations
  (`工作日站会简报` active, `周五发布风险巡检` paused, PR `每小时巡检新 PR` active) with 3
  seeded runs.
- Agent-device session from the manifest; app on Bot Home for `Star-C 主理`.

- **Open Memory & SOUL.** Scroll to Manage, press `Bot settings`, then `Memory & SOUL`. Run `node "$AGENT" scroll down --session "$SESSION" --settle --json` twice, `node "$AGENT" press 'label="Bot settings"' --session "$SESSION" --settle --json`, and `node "$AGENT" press 'label="Memory & SOUL"' --session "$SESSION" --settle --json`. Labels include `MEMORY.md`, `SOUL.md`, `SOUL.md content`, `Save SOUL.md`, `Reload`, `Revision 2`, `Revision history`, `v1 · Saved`, `v2 · Saved`, `Undo`.
- **Switch to MEMORY.md and inspect pending writes.** Press the `MEMORY.md` chip and scroll down. Run `node "$AGENT" press 'label="MEMORY.md"' --session "$SESSION" --settle --json`, `node "$AGENT" scroll down --session "$SESSION" --settle --json`. The editor is `MEMORY.md content`, revision 4, and the page lists `Pending Home writes` with the seeded `MEMORY.md` intent (`Base version 4 · Attempts 1`, status Pending).
- **Save a memory edit and verify revision.** Edit the draft, press `Save MEMORY.md`, and observe `Revision 5`/new history row. Run `node "$AGENT" fill 'label="MEMORY.md content"' "<updated markdown>" --session "$SESSION" --settle --json`, `node "$AGENT" press 'label="Save MEMORY.md"' --session "$SESSION" --settle --json`. Then verify with `sqlite3 <state-dir>/bots/userdata/bots.sqlite "select path,revision,bytes from bot_home_files where bot_id='bot-seed-star' and path='MEMORY.md'"`. `bot_memory_revisions` gains the next global revision for that Bot.
- **Open Automations.** Back to `Bot settings` and press `Automations`. Run `node "$AGENT" back --session "$SESSION" --settle --json` and `node "$AGENT" press 'label="Automations"' --session "$SESSION" --settle --json`. Labels include `Automations`, `New automation`, `工作日站会简报`, `Active`, `Pause`, `Run now`, `Edit`, `Delete`, `周五发布风险巡检`, `Paused`, `Resume`.
- **Inspect run history.** Press `Show run history`. Run `node "$AGENT" press 'label="Show run history"' --session "$SESSION" --settle --json`. Rows show `scheduled · completed` and `scheduled · failed` with `Refresh automation runs`; toggle `Hide run history` to collapse.
- **Create an automation.** Press `New automation`, fill title/prompt, choose a schedule preset/time zone, submit. Run `node "$AGENT" press 'label="New automation"' --session "$SESSION" --settle --json`, `node "$AGENT" fill 'label="Automation title"' "Mobile nightly check" --session "$SESSION" --settle --json`, `node "$AGENT" fill 'label="Automation prompt"' "Check release risks" --session "$SESSION" --settle --json`, press a preset chip, then `node "$AGENT" press 'label="Create automation"' --session "$SESSION" --settle --json`. A new row appears; verify `automations` in `bots.sqlite` shows the new title, schedule and `Asia/Shanghai` (or chosen zone). Delete the test automation afterwards if you want fixtures restored.
- **Pause/resume an automation.** Press `Pause` on an active row and confirm the chip changes to `Paused` and button to `Resume`; verify `automations.status`/`enabled` in SQLite.
- **Proof.** Capture `05-memory-soul.png`, `05-memory-pending.png`, `06-automations.png`, `06-automation-history.png` with `screenshot`; save the snapshots as UI dumps; save SQLite queries for `bot_home_files`, `bot_memory_revisions`, `automations`, `bot_automation_runs` in `sqlite-check.txt`. Regenerate the Visual Atlas.

## Gotchas

- Memory revisions are numbered globally per Bot across all Home files, not per file. In the
  seeded Star Bot, `SOUL.md` ends at revision 2 and `MEMORY.md` at revision 4; the next save is
  revision 5. Assert relative revision growth, not "revision 1 for each file".
- Saving a memory draft requires an actual edit; pressing `Save MEMORY.md` with an unchanged
  draft may be a no-op/disabled. The `Save <path>` button is disabled while loading/saving.
- The on-screen `Revision N` and `Revision history` come from `bot_home_files.revision` and
  `bot_memory_revisions`; `Undo` opens a confirmation dialog and creates a new revision rather
  than renumbering history.
- A seeded pending Home write intent (`bot_home_file_write_intents`) intentionally makes
  `Pending Home writes` non-empty. `Retry`/`Abandon` mutate real state and need permission; do
  not press them in read-only evidence runs.
- Automations display a humanized schedule plus timezone, not the cron string (`0 9 * * 1-5`
  becomes `Every day at 9:00 AM · China Time` depending on locale). Assert the humanized text
  or query `automations.schedule`/`time_zone` in SQLite; don't search the screen for raw cron.
- A row is `Active` only when `status='active'` and `enabled=1`; the seeded paused row is
  `enabled=0, status='paused'` and shows `Paused` with `Resume`.
- `Run now` needs a bound Home chat and a working provider/model; on a fresh isolated backend
  it can create a failed automation run. For UI verification inspect seeded completed/failed
  runs in history instead, and report the provider precondition if testing new runs.
- The active cron scheduler catches up missed occurrences on server boot. The fixture seeder
  sets automation `created_at` to seed time so active schedules do not fire immediately; if
  you add automations manually in tests, expect them to schedule from their creation time.
- `New automation` opens an inline editor on the same page (not a separate modal); button
  labels switch to `Save automation` / `Cancel edit` while editing.
