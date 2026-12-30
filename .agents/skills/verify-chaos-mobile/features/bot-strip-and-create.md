# Bot strip and create

The Home screen's Bots strip shows folders, every Bot's status and Needs-you count, and the
entry to blank or template Bot creation. Users can filter by folder, open a Bot's bound home
chat or workspace, and create a new Bot with a name, purpose, avatar, model/machine and
optional focus projects.

## Sub-features

- `strip-overview` — `BOTS` header, `New bot` button, folder pills (`All`, seeded `核心团队`,
  `发布`), horizontally scrolling Bot chips with status (`Active`/`Paused`), machine label when
  multiple machines exist, and Needs-you badge.
- `strip-folder-filter` — folder pill filters the visible chips; an empty folder shows
  `No bots in this folder yet.`
- `strip-open-thread` — tapping a Bot chip opens its bound native Home chat directly when the
  chat binding is ready, otherwise it opens Bot Home to prepare it.
- `strip-open-workspace` — the info button `Open bot workspace for <name>` opens Bot Home.
- `create-open` — `New bot` opens the `New bot` screen (blank state uses `Create a bot`).
- `create-blank` — `Bot name` (required), `Purpose`, `Change avatar`, `Model`, `Run on`,
  `Advanced` focus-project checkboxes, and `Create bot` (busy label `Creating bot…`).
- `create-template` — `Blank Bot` / `Templates` tabs, `Search templates`, category chips,
  template rows, preview (`bot-template-preview`), `Use template` → configure mode, then
  `Create bot`.

## How to get to it (user POV)

- Launch the paired app: Home (`Threads`) shows the Bots strip above the chat-view tabs.
- Tap `New bot` (or `Create a bot` in the empty state) to open the create screen.
- On the create screen, switch between `Blank Bot` and `Templates`, preview a template, and
  press `Use template` / `Create bot`.
- On Home, swipe the Bot strip horizontally to reveal another Bot chip or its info button; tap
  the chip for the Bot's home chat, or the info button for its Bot Home workspace.
- Tap a folder pill (`核心团队`, `发布`) to filter the strip.

## Driving it with agent-device

Preconditions:

- An isolated paired run is healthy (`doctor --state-dir <state-dir>` exits `0`).
- The app is on Home with the seeded Bots (`Star-C 主理, 2 need you`, `周报助手`,
  `PR 审校, 2 need you`) visible.
- The agent-device session is the manifest's `AGENT_DEVICE_SESSION`.

- **Observe the strip.** Capture the home hierarchy. Run `node "$AGENT" snapshot --session "$SESSION" --json`. Labels include `BOTS`, `New bot`, `All`, `核心团队`, `发布`, `Star-C 主理, 2 need you`, `周报助手`, `PR 审校, 2 need you`; chips show status `Active`/`Paused`.
- **Filter by folder.** Press `发布`. Run `node "$AGENT" press 'label="发布"' --session "$SESSION" --settle --json`. Only the `PR 审校, 2 need you` chip remains; pressing `All` restores all three chips.
- **Open a workspace.** If the info button is clipped, swipe the strip left, then press it. Run `node "$AGENT" swipe 950 610 250 610 --session "$SESSION" --json` and `node "$AGENT" press 'label="Open bot workspace for Star-C 主理"' --session "$SESSION" --settle --json`. The `Bot` screen appears with `Needs you`, `Suggestions` and `Manage`.
- **Open a bound home chat from the chip.** Return Home and press `Star-C 主理, 2 need you`. Run `node "$AGENT" back --session "$SESSION" --settle --json` and `node "$AGENT" press 'label="Star-C 主理, 2 need you"' --session "$SESSION" --settle --json`. The native thread titled `Star-C 主理 · 移动端基线` opens with the seeded user/assistant messages.
- **Open blank create.** From Home press `New bot`. Run `node "$AGENT" press 'label="New bot"' --session "$SESSION" --settle --json`. The `New bot` screen shows `Bot name`, `Purpose`, `Change avatar`, `Advanced`, `Create bot` (the `Bot name` input has placeholder `e.g. Release helper`).
- **Fill the blank form.** Type a unique name and purpose. Run `node "$AGENT" fill 'label="Bot name"' "Verify Mobile Bot" --session "$SESSION" --settle --json` and `node "$AGENT" fill 'label="Purpose"' "Captures baseline screenshots" --session "$SESSION" --settle --json`. Both fields show the typed values; `Create bot` is enabled.
- **Explore template mode.** Switch to `Templates` and preview a template. Run `node "$AGENT" press 'label="Templates"' --session "$SESSION" --settle --json`, `node "$AGENT" press 'label="Search templates"'`/`fill`, press a template row by its name, and inspect `Use template`. Pressing `Use template` switches to configure mode without submitting; the footer then offers `Create bot`.
- **Create and verify.** Press `Create bot` (or submit via the keyboard) and wait for the new Bot's Home screen to open. Run `node "$AGENT" press 'label="Create bot"' --session "$SESSION" --settle --json` and then `sqlite3 <state-dir>/bots/userdata/bots.sqlite "select bot_id,name,status from bots order by created_at desc limit 3"`. The new Bot row exists and its chip is selected on Home.
- **Proof.** Capture `01-home.png` at the strip and `02-create-blank.png`/`02-create-templates.png` on the create screen with `screenshot`, plus the UI dump, then regenerate the Visual Atlas.

## Gotchas

- A Bot chip's accessibility label includes its Needs-you count (`Star-C 主理, 2 need you`);
  when the count drops to zero the same chip's label becomes just the Bot name, so match on
  the current snapshot instead of hard-coding the badge text.
- `Star-C 主理` is the first chip and its info button is clipped off-screen on the seeded
  layout; swipe the strip left (`swipe` across the chips row) before pressing
  `Open bot workspace for Star-C 主理`. `Open bot workspace for PR 审校` is visible without
  swiping.
- `New bot` appears twice in the accessibility tree (button and text child). Prefer the button
  ref from `snapshot --json` or `press 'label="New bot"'`, which taps the hittable node.
- Bot creation requires a connected environment and a selectable model. On an isolated
  backend with no working provider catalog, `Create bot` may be disabled or return an error on
  the screen; that is a precondition failure, not a UI pass. Keep seeded Bots for Bot Home
  verification and report the skipped create with the provider error.
- The create screen's footer label changes while busy (`Creating bot…`); wait for navigation
  to the new Bot Home rather than pressing twice.
- Template rows may stream in after the tab opens; wait for the row's accessible name or
  `bot-create-template-*` id before pressing. The time zone is detected from the device; there
  is no time-zone field on the create screen.
- `--skip-seed` gives an empty Home; `Create a bot` is the empty-state entry, not `New bot`
  with seeded Bots present.
