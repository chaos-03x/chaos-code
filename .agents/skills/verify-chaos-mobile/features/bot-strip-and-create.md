# Bot strip and create

The Home screen's Bot area is a calm, collapsible vertical `Bots` list with folder filters and a
persistent `Group chats` row. Tapping a Bot opens its main chat directly (Chat-first Entry A);
workspace and settings are reached from the chat header. `New bot` opens a strict one-layer
`ListSection` form, localized templates with a footer-sticky preview sheet, and an avatar
appearance sheet (`Chaos · Star-C` / `Ceramic` / `Plush`).

## Sub-features

- `strip-bots-list` — collapsible `Bots` header with count and chevron, `New bot` plus button,
  folder pills (`All`, seeded `核心团队`, `发布`), and a vertical list of Bot rows with mascot,
  name, Needs-you badge (`2`) or `Paused` text. No horizontal Bot strip and no Home
  `[Threads | Group chats]` segmented switcher.
- `strip-folder-filter` — folder pill filters the vertical list; an empty folder shows
  `No bots in this folder yet`.
- `strip-open-thread` — tapping a Bot row opens its bound native main chat thread directly
  (Entry A Chat-first) when the binding is ready; otherwise it opens Bot Home to prepare it.
- `strip-groups-entry` — persistent `Group chats` row with room count and chevron opens the
  dedicated `Group chats` directory screen.
- `create-open` — `New bot` opens `New bot` (blank state uses `Create a bot`).
- `create-blank` — strict one-layer `ListSection` form: `Basics` (`Avatar`, borderless
  `ListInputRow`s for `Name` / `Custom emoji` / `Purpose`) and `Model & host` (`Model`, `Host`,
  `Watched projects`), plus `Create bot` (busy label `Creating bot…`).
- `create-templates` — `Blank Bot` / `Templates` segmented control, 24 localized built-in
  templates, `Search templates`, category pills (`All`, `Coding`, `Releases`, `Support`,
  `Planning`, `Ops`, `Personal`), `Built-in templates` / `Personal templates` rows. Tapping a
  row opens a preview `Sheet` (`bot-template-preview`) with a footer-sticky `Use template` CTA
  (accessible label `Use <name> template`); using it switches to the configure form.
- `create-appearance` — `Avatar` row opens the bottom `Change avatar` sheet with mascot
  preview (`bot-create-mascot-editor-preview`), segmented `Chaos · Star-C` / `Ceramic` /
  `Plush`, and `Shape` / `Color` radio grids when a material is selected; `Done` closes.

## How to get to it (user POV)

- Launch the paired app: Home shows the calm collapsible vertical `Bots` list above the thread
  list and a persistent `Group chats` row beneath it.
- Tap `Bots` to collapse or expand the list; tap a folder pill (`核心团队`, `发布`) to filter it.
- Tap `New bot` (or `Create a bot` in the empty state) to open the create screen.
- On the create screen, use `Blank Bot` for the one-layer form, or `Templates` to browse,
  search, preview a template, and press `Use template` to configure from it.
- On Home, tap a Bot row to open its main chat directly; from the chat header use
  `Open bot workspace` for Bot Home or the `Bot settings` gear.

## Driving it with agent-device

Preconditions:

- An isolated paired run is healthy (`doctor --state-dir <state-dir>` exits `0`).
- The app is on Home with the seeded Bots (`Star-C 主理, 2 need you`, `周报助手`,
  `PR 审校, 2 need you`) visible in the expanded vertical `Bots` list.
- The agent-device session is the manifest's `AGENT_DEVICE_SESSION`.

- **Observe the Home list.** Capture the home hierarchy. Run
  `node "$AGENT" snapshot --session "$SESSION" --json`. Labels include `Bots`, `New bot`, `All`,
  `核心团队`, `发布`, `Star-C 主理, 2 need you`, `周报助手`, `PR 审校, 2 need you`, and
  `Group chats`; there is no `Chat view` tablist or horizontal Bot strip.
- **Collapse and expand.** Press `Bots`. Run
  `node "$AGENT" press 'label="Bots"' --session "$SESSION" --settle --json`; the vertical rows
  hide while `Group chats` stays visible. Press `Bots` again to restore the rows.
- **Filter by folder.** Press `发布`. Run
  `node "$AGENT" press 'label="发布"' --session "$SESSION" --settle --json`. Only the
  `PR 审校, 2 need you` row remains; pressing `All` restores all three.
- **Open the main chat (Entry A).** Press `Star-C 主理, 2 need you`. Run
  `node "$AGENT" press 'label="Star-C 主理, 2 need you"' --session "$SESSION" --settle --json`.
  The native thread titled `Star-C 主理 · 移动端基线` opens directly with the seeded
  user/assistant messages, and `ThreadHeader` shows `Open bot workspace` beside the
  `Bot settings` gear.
- **Open Bot Home workspace.** From the thread press `Open bot workspace`. Run
  `node "$AGENT" press 'label="Open bot workspace"' --session "$SESSION" --settle --json`. The
  calm `BotHomeScreen` overview appears (`Home chat` row, `Needs you`, `Work`, `Manage`).
- **Open blank create.** Return Home and press `New bot`. Run
  `node "$AGENT" press 'label="New bot"' --session "$SESSION" --settle --json`. The `New bot`
  screen shows the `Blank Bot` / `Templates` segmented control and one-layer `ListSection`s:
  `Basics` (`Avatar`, `Bot name`, `Custom emoji`, `Purpose`) and `Model & host` (`Model`,
  `Host`, `Watched projects`), plus `Create bot`.
- **Fill the blank form.** Type a unique name and purpose using the input refs from
  `snapshot --json` (the Android edit texts surface their placeholder text as labels:
  `e.g. Release helper`, `For example, keeps releases moving and drafts release notes after each ship`).
  Run `node "$AGENT" fill @<name-ref> "Verify Mobile Bot" --session "$SESSION" --settle --json`
  and `node "$AGENT" fill @<purpose-ref> "Captures baseline screenshots" --session "$SESSION" --settle --json`.
  Both borderless rows show the typed values; `Create bot` is enabled.
- **Explore template mode.** Press `Templates` and inspect the 24 localized templates. Run
  `node "$AGENT" press 'label="Templates"' --session "$SESSION" --settle --json`. Press a
  template row to open its preview sheet; labels include `First chat`, `Trigger events`,
  `Skills`, `Integrations`, `Paused schedules`, and the footer-sticky `Use <name> template`.
  Pressing it switches to configure mode showing `Applied template: <name>` without submitting.
- **Open the appearance sheet.** On the blank form press the `Avatar` row (accessible label
  `Avatar, <summary>`, e.g. `Avatar, Ceramic · Pudgy Drop · Mint Celadon`; prefer its snapshot
  ref). Run `node "$AGENT" press @<avatar-ref> --session "$SESSION" --settle --json`. The
  `Change avatar` sheet shows `Chaos · Star-C`, `Ceramic`, `Plush`, `Shape`, `Color`, `Done`;
  choosing `Ceramic` reveals the shape/color grids and the summary updates.
- **Create and verify (optional).** Press `Create bot` and wait for the destination. Run
  `node "$AGENT" press 'label="Create bot"' --session "$SESSION" --settle --json` and
  `sqlite3 <state-dir>/bots/userdata/bots.sqlite "select bot_id,name,status from bots order by created_at desc limit 3"`.
  The new Bot row exists and appears in Home's `Bots` list.
- **Proof.** Capture `01-home-light.png` (and `01b-home-dark.png` if dark mode is reachable),
  `04-bot-create-blank.png`, `04b-bot-create-templates.png`,
  `04c-bot-create-template-sheet.png`, and `04d-bot-create-appearance-sheet.png` with
  `screenshot`; save snapshots as UI dumps and regenerate the Visual Atlas.

## Gotchas

- A Bot row's accessibility label includes its Needs-you count (`Star-C 主理, 2 need you`);
  when the count drops to zero the same row's label becomes just the Bot name (`周报助手`), so
  match on the current snapshot instead of hard-coding the badge text.
- There is no per-Bot info button or horizontal strip anymore: tapping a Bot row opens its main
  chat directly (Entry A), and Bot Home is reached from the chat header's `Open bot workspace`
  action. Do not expect `Open bot workspace for <name>` on Home.
- `Bots` is the collapsible section header (expanded state announced); `New bot` is the plus
  action at its trailing edge and can appear twice in the accessibility tree. Prefer the button
  ref from `snapshot --json` or `press 'label="New bot"'`, which taps the hittable node.
- The persistent `Group chats` row is outside the collapsible Bots body; keep it visible while
  testing collapse/expand.
- Home has no `[Threads | Group chats]` segmented switcher; the group directory is its own
  screen navigated from the `Group chats` row.
- Bot creation requires a connected environment and a selectable model. On an isolated backend
  with no working provider catalog, `Create bot` may be disabled or return an error on the
  screen; that is a precondition failure, not a UI pass. Keep seeded Bots for Bot Home
  verification and report the skipped create with the provider error.
- The create screen's footer label changes while busy (`Creating bot…`); wait for navigation
  to the new Bot chat or Bot Home rather than pressing twice.
- Template rows open a preview sheet instead of applying immediately; the CTA is intended as a
  pinned sheet footer (`Use template` with accessible label `Use <name> template`). On the
  current Android sheet the preview opens at the 0.5 detent with the CTA below the fold; if it
  is not visible, scroll/swipe the sheet up to expand it before pressing. Template rows may
  stream in after the tab opens; wait for the row's accessible name before pressing. The time
  zone is detected from the device; there is no time-zone field on the create screen.
- The `Chaos · Star-C` brand choice hides Shape and Color (it is the official brand mascot);
  switching to `Ceramic` or `Plush` reveals the shape and color radio grids.
- `--skip-seed` gives an empty Home; `Create a bot` is the empty-state entry, not `New bot`
  with seeded Bots present.
