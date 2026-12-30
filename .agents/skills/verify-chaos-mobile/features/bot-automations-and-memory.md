# Bot automations and memory

Memory & SOUL edits a Bot's Home files with revision history and pending write intents.
Automations manages recurring and event-driven Bot runs, run history, GitHub PR watches, and
proactive `Look Around` / `Memory Upkeep` settings. Pages use strict one-layer `ListSection`s
and borderless `ListInputRow`s; `Look Around` and `Memory Upkeep` collapse to a single OFF row
when disabled.

## Sub-features

- `memory-files` — `Memory & SOUL` page with `MEMORY.md` / `SOUL.md` segmented control, one-layer
  `ListSection`s titled with the active file, borderless multiline `ListInputRow`
  (`MEMORY.md content` / `SOUL.md content`), `Reload` / `Save <path>`, inline `Revision N` /
  `Not saved` trailing label, and `Revision history` rows (`vN · Saved`, `Restore` with
  accessible label `Restore revision N`).
- `memory-pending-writes` — collapsible `Pending Home writes` `ListSection` with a `Show`/`Hide`
  disclosure row; expanded rows show intent path/status/source, `Base version N · Attempts M`,
  request id, execution environment, `Retry`/`Abandon` (permission-gated), `Recently closed`,
  and `Results that never arrived`.
- `memory-conflict` — version conflict state (`Version conflict`, `Reload file`) when a file
  changes elsewhere; the draft is kept.
- `automations-list` — `Automations` page with one-layer `ListSection` rows showing name,
  active dot, status + humanized schedule + time zone (`Active · Every day at 9:00 AM · China
  Time`), next/last run, and trailing `⋯` menu (`Actions for <name>`) with `Run now`,
  `Pause`/`Resume`, `Edit`, `Delete`; `New automation` action row.
- `automations-history` — `Run history` row (`View and cancel runs`, `Show`/`Hide`), `Refresh
  runs`, rows with `trigger · status` (`scheduled · completed`, `scheduled · failed`), and
  `Cancel run` for active runs.
- `automations-editor` — `New automation` / `Edit automation` bottom `Sheet` with `Basics`
  (`Automation title`, `Automation prompt`), `SchedulePresetPicker` (`Frequency`, `Time`,
  `Days`, `Interval`, `Event source`, `Custom schedule`), `Time zone` choices/custom
  (`Automation custom time zone`), `Cancel`/`Cancel edit`, `Create automation` / `Save
  automation`.
- `automations-pr-watch` — `GitHub PR Watch` one-layer `ListSection` with watched repo rows,
  trailing `⋯` menu (`Actions for <name>`, `Edit` / `Remove`), and a collapsed `Add repo`
  action row; tapping it expands borderless `Repository`, `Branch or baseline (optional)`,
  `Event`, `Add watch` / `Save watch`, `Cancel`.
- `automations-proactive` — `Look Around & Memory Upkeep` one-layer `ListSection`: when OFF
  each toggle collapses to a single row with `Off · Turn on to set frequency…` description and
  no Frequency/Time/Focus/Run now/Save settings rows. Toggling ON reveals `Frequency`, `Time`,
  `Focus` (`Look Around focus`), `Look now` / `Tidy now`, and `Save settings`; `Undo last
  tidy` appears when applicable.

## How to get to it (user POV)

- From a Bot's main chat tap the `Bot settings` gear → `Memory & SOUL` or `Automations`.
- On `Memory & SOUL`, switch between `MEMORY.md` and `SOUL.md`, edit the multiline borderless
  input, press `Save <path>` or `Reload`, and press `Restore` on a revision row.
- On `Automations`, press `New automation` (opens a bottom sheet), use the trailing `⋯` menu on
  an automation row for Run now / Pause / Edit / Delete, expand `Add repo` in GitHub PR Watch,
  and toggle `Look Around` / `Memory Upkeep` to reveal their schedule settings.

## Driving it with agent-device

Preconditions:

- Healthy paired run with seeded fixtures (`doctor --state-dir <state-dir>` exits `0`).
- Seeded `Star-C 主理` has `MEMORY.md` at revision 4 with history `v1…v4`, `SOUL.md` at
  revision 2, one pending Home write intent, and 3 automations (`工作日站会简报` active,
  `周五发布风险巡检` paused, PR `每小时巡检新 PR` active) with 3 seeded runs. The seeder
  stores `Look Around` and `Memory Upkeep` as ON; toggle both OFF and save each to capture the
  collapsed OFF rows.
- Agent-device session from the manifest; app on the `Star-C 主理` main chat or Bot Home.

- **Open Memory & SOUL.** Press the `Bot settings` gear, then `Memory & SOUL`. Run
  `node "$AGENT" press 'label="Bot settings"' --session "$SESSION" --settle --json` and
  `node "$AGENT" press 'label="Memory & SOUL"' --session "$SESSION" --settle --json`. The
  `SOUL.md` view shows the `MEMORY.md` / `SOUL.md` segmented control, one-layer `SOUL.md`
  section (`Revision 2`), `SOUL.md content` multiline row, `Reload`, `Save SOUL.md`, and
  `Revision history` (`v1 · Saved`, `v2 · Saved`, `Restore revision 1` / `Restore revision 2`).
- **Switch to MEMORY.md and inspect pending writes.** Press the `MEMORY.md` segment. Run
  `node "$AGENT" press 'label="MEMORY.md"' --session "$SESSION" --settle --json`. The section
  is titled `MEMORY.md` (revision 4), and `Pending Home writes` starts collapsed (`Show`);
  press `Pending Home writes` to expand and see the seeded intent (`Base version 4 · Attempts
  1`, status Pending) plus `Retry` / `Abandon`.
- **Save a memory edit and verify revision.** Edit the draft, press `Save MEMORY.md`, and
  observe `Revision 5` / a new history row. Run
  `node "$AGENT" fill 'label="MEMORY.md content"' "<updated markdown>" --session "$SESSION" --settle --json`
  and `node "$AGENT" press 'label="Save MEMORY.md"' --session "$SESSION" --settle --json`.
  Then verify
  `sqlite3 <state-dir>/bots/userdata/bots.sqlite "select path,revision,bytes from bot_home_files where bot_id='bot-seed-star' and path='MEMORY.md'"`.
  `bot_memory_revisions` gains the next global revision for that Bot.
- **Open Automations.** Back to `Bot settings` and press `Automations`. Run
  `node "$AGENT" back --session "$SESSION" --settle --json` and
  `node "$AGENT" press 'label="Automations"' --session "$SESSION" --settle --json`. Labels
  include `Automations`, `New automation`, `工作日站会简报`, `Active`, `周五发布风险巡检`,
  `Paused`, `Run history`, `Actions for 工作日站会简报`, `GitHub PR Watch`, `Add repo`,
  `Look Around & Memory Upkeep`.
- **Inspect PR watch and toggle proactive rows OFF.** Capture the page while `Add repo` is
  collapsed. `GitHub PR Watch` shows the watched repo row with trailing `Actions for …` and
  collapsed `Add repo`; the seeded `Look Around & Memory Upkeep` toggles start ON with their
  `Frequency` / `Time` / `Focus` child rows. Press each switch (`Look Around`, `Memory Upkeep`)
  and its `Save settings` row; each collapse to a single OFF row (`Off · Turn on to set
  frequency…`) with no frequency/time/focus rows. Capture `09-bot-settings-automations.png`
  with both OFF and `Add repo` collapsed. Press `Add repo` only if testing the expanded form
  (press `Cancel` to collapse without saving); do not toggle proactive settings back on in
  read-only evidence runs.
- **Inspect run history.** Press `Run history`. Run
  `node "$AGENT" press 'label="Run history"' --session "$SESSION" --settle --json`. Rows show
  `scheduled · completed` and `scheduled · failed` with `Refresh runs`; press `Run history`
  again (now `Hide`) to collapse.
- **Inspect row actions menu.** Press `Actions for 工作日站会简报`. Run
  `node "$AGENT" press 'label="Actions for 工作日站会简报"' --session "$SESSION" --settle --json`.
  The trailing `⋯` menu offers `Run now`, `Pause`, `Edit`, `Delete` (no inline Pause/Edit/
  Delete buttons on the row).
- **Create an automation (optional).** Press `New automation`; the editor opens as a bottom
  `Sheet` with `New automation` title. Run
  `node "$AGENT" press 'label="New automation"' --session "$SESSION" --settle --json`,
  `node "$AGENT" fill 'label="Automation title"' "Mobile nightly check" --session "$SESSION" --settle --json`,
  `node "$AGENT" fill 'label="Automation prompt"' "Check release risks" --session "$SESSION" --settle --json`,
  press a preset chip, then
  `node "$AGENT" press 'label="Create automation"' --session "$SESSION" --settle --json`.
  Verify `automations` in `bots.sqlite` shows the new title, schedule and time zone. Delete the
  test automation afterwards to restore fixtures.
- **Pause/resume (optional).** Open `Actions for <name>` on an active row and choose `Pause`;
  verify the dot/status text changes to `Paused` and the menu offers `Resume`; verify
  `automations.status`/`enabled` in SQLite.
- **Proof.** Capture `10b-bot-settings-memory.png` (Memory & SOUL), `10b`-adjacent states if
  needed, and `09-bot-settings-automations.png` (collapsed PR watch + OFF proactive rows) with
  `screenshot`; save snapshots as UI dumps; save SQLite queries for `bot_home_files`,
  `bot_memory_revisions`, `automations`, `bot_automation_runs` in `sqlite-check.txt`.
  Regenerate the Visual Atlas.

## Gotchas

- Memory revisions are numbered globally per Bot across all Home files, not per file. In the
  seeded Star Bot, `SOUL.md` ends at revision 2 and `MEMORY.md` at revision 4; the next save is
  revision 5. Assert relative revision growth, not "revision 1 for each file".
- The memory file switcher is a `SegmentedControl` labeled `MEMORY.md` / `SOUL.md`, and the
  active editor section is titled with the file path and carries `Revision N` (or `Not saved`).
  Save buttons are `Save SOUL.md` / `Save MEMORY.md`; revision actions read `Restore` (with
  accessible label `Restore revision N`), not `Undo`.
- The memory editor is a borderless multiline `ListInputRow` inside a one-layer `ListSection`;
  edits require an actual change and saves are disabled while loading/saving. `Restore` opens
  a confirmation dialog and creates a new revision rather than renumbering history.
- `Pending Home writes` is a collapsible `ListSection` that starts collapsed (`Show`); press it
  to reveal the seeded intent and diagnostics. A seeded pending intent intentionally makes the
  count non-empty; `Retry`/`Abandon` mutate real state and need permission—do not press them in
  read-only evidence runs.
- Automations display a humanized schedule plus time zone, not the raw cron string; assert the
  humanized text or query `automations.schedule`/`time_zone` in SQLite.
- Automation rows have no inline Pause/Resume/Run now/Edit/Delete buttons. All actions live in
  the trailing `⋯` `Menu` button labeled `Actions for <name>`. The editor opens in a bottom
  `Sheet`, not an inline form on the page.
- `GitHub PR Watch` keeps `Add repo` collapsed until pressed; inside the expanded form the
  inputs are `Repository` and `Branch or baseline (optional)`, the event row opens a `Watch
  event` sheet, and `Add watch`/`Save watch`/`Cancel` live in the same one-layer section.
- `Look Around` and `Memory Upkeep` collapse to one OFF row each when disabled; only toggling
  them ON reveals `Frequency`, `Time`, `Focus`, `Look now`/`Tidy now`, and `Save settings`.
  Each OFF row still renders its disabled `Save settings` action row to persist turning the
  feature off; do not expect the Frequency/Time/Focus rows while OFF. The seeded fixture
  starts both ON, so toggle both switches and press each `Save settings` to capture the
  collapsed state and verify `bot_proactive_settings` in SQLite.
- A row is `Active` only when `status='active'` and `enabled=1`; the seeded paused row is
  `enabled=0, status='paused'` and shows `Paused` with `Resume` in its menu.
- `Run now` needs a bound Home chat and a working provider/model; on a fresh isolated backend
  it can create a failed automation run. Inspect seeded completed/failed runs in history
  instead, and report the provider precondition if testing new runs.
