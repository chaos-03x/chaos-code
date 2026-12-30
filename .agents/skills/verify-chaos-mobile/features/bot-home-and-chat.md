# Bot home and chat

Mobile is Chat-first (Entry A): tapping a Bot on Home opens its bound main chat directly, and
`ThreadHeader` puts `Open bot workspace` beside a one-tap `Bot settings` gear. `BotHomeScreen`
is a calm `ListSection` overview — summary card, a neutral `Home chat` row (no giant blue
`Home chat · Ready` slab), work sections, `Chats & group chats`, and a `Connectors` row.

## Sub-features

- `home-entry-chat` — tapping a Bot row on Home opens its bound native main chat directly
  (Entry A). `ThreadHeader` shows `Open bot workspace` (robot) and a one-tap `Bot settings`
  gear beside it.
- `home-overview` — `BotHomeScreen` header shows the Bot name, `Bot settings` gear, and
  `More actions` menu. `TopSummaryCard` is a `ListSection` with mascot/name/status summary
  (`2 need you` / `2 in progress` / `Idle` / `Paused`) and a `Run on` row (opens
  `Switch machine` sheet). Machine recovery notices appear inline.
- `home-chat` — neutral `Home chat` row (`bubble.left` icon, description `Ready` / `Not ready` /
  `Starting…` / `Could not start`) opens the bound native thread. There is no primary blue
  card/slab.
- `home-actions` — header `More actions` menu: `Refresh`, `Pause` / `Resume`, `Reset home chat`
  (confirm `Reset home chat?`), `Duplicate` (confirm), `Delete` (confirm).
- `home-needs-you` — `Needs you` section listing active approvals/questions/decisions, e.g.
  `确认移动端底部 Sheet 动效方案` with `Review` and `确认发布评审时间` with `Open`; approval rows
  offer `Approve` / `Reject` and answer rows `Answer <title>` with `Send answer`.
- `home-suggestions` — `Suggestions` section with `Start` / `Dismiss` per suggestion.
- `home-in-progress` — unified `In progress` section with status lines (`#1 · Working`,
  `#2 · Needs you`, `#3 · Waiting`), item details, status change, comments, and `Add item`
  sheet (`Item title`, `Done means`, `Add item`, `Cancel`).
- `home-work` — calm `Work` section shown when nothing is active: `No active work.` and
  `Add work item`.
- `home-reports-and-waits` — `Recent reports` worker rows (`Open <title>, Worker · …`) and
  `Waiting` section.
- `home-chats` — `Chats & group chats` section listing side chats (`Release notes`, with
  `Close` when open), `New side chat` sheet (`Side chat title`, `Start`, `Cancel`), and the
  Bot's group rooms as rows (`<room name>`, description `Group chat`).
- `home-manage` — `Manage` section with the `Connectors` row (`N connected` or
  `Connect chat apps and services`). `Bot settings` is one tap from the header gear, not a
  Manage row.

## How to get to it (user POV)

- From Home, tap a Bot row (`Star-C 主理, 2 need you`) to open its main chat directly (Entry A).
- On that chat, tap the `Bot settings` gear to open `Bot settings` in one tap, or tap
  `Open bot workspace` to open the calm Bot Home overview.
- On Bot Home, tap `Home chat` (or a `Chats & group chats` row) to enter a thread; use
  `More actions` for Refresh / Pause / Reset home chat / Duplicate / Delete.
- Scroll to `Chats & group chats` for side chats and rooms, then `Manage` for `Connectors`.

## Driving it with agent-device

Preconditions:

- A healthy paired run with seeded fixtures (`doctor --state-dir <state-dir>` exits `0`).
- The seeded `Star-C 主理` Bot Home chat binding is `ready` and points at
  `thread-seed-star-home`, so Entry A opens the main chat immediately without a provider launch.
- The agent-device session is `AGENT_DEVICE_SESSION` from the manifest.

- **Open the main chat from Home (Entry A).** Press `Star-C 主理, 2 need you`. Run
  `node "$AGENT" press 'label="Star-C 主理, 2 need you"' --session "$SESSION" --settle --json`.
  The native thread titled `Star-C 主理 · 移动端基线` opens with messages
  `整理这一轮移动端基线改版的要点。` and the seeded assistant reply, composer `Ask anything`,
  and `Send`. `ThreadHeader` shows `Open bot workspace` and the `Bot settings` gear.
- **One-tap settings gear.** Press `Bot settings` from the thread header. Run
  `node "$AGENT" press 'label="Bot settings"' --session "$SESSION" --settle --json`. The
  `Bot settings` directory opens directly; `back --settle` returns to the chat.
- **Open the calm workspace.** Press `Open bot workspace`. Run
  `node "$AGENT" press 'label="Open bot workspace"' --session "$SESSION" --settle --json`.
  Labels include `Star-C 主理`, `Run on`, `Home chat` (`Ready`), `Needs you` (`2`),
  `Suggestions` (`1`), `In progress` (`3`), `Recent reports`, `Waiting`,
  `Chats & group chats`, `New side chat`, `Manage`, `Connectors`. The `Home chat` row is a
  neutral list row, not a primary blue slab.
- **Inspect More actions.** Press `More actions` (header ellipsis) and capture the menu
  (`Refresh`, `Pause`, `Reset home chat`, `Duplicate`, `Delete`). Run
  `node "$AGENT" press 'label="More actions"' --session "$SESSION" --settle --json`.
- **Open a need.** Press `Review` or `Open` on a needs row. Run
  `node "$AGENT" press 'label="Review"' --session "$SESSION" --settle --json`. The approval
  row expands with `Approve` / `Reject`; closing it returns to the same item.
- **Open Home chat from Bot Home.** Press `Home chat`. Run
  `node "$AGENT" press 'label="Home chat, Ready"' --session "$SESSION" --settle --json` (the
  row's accessible label combines title + state; use the visible row ref/label prefix if the
  state differs). The bound thread opens.
- **Inspect Chats & group chats.** Back on Bot Home, scroll down until `Chats & group chats`
  is visible. Run `node "$AGENT" scroll down --session "$SESSION" --settle --json`. Labels
  include side chat titles (`Release notes`), `New side chat`, and room rows
  `产品发布室, Group chat` / `周报编辑部, Group chat`.
- **Open a group from Bot Home.** Press the room row. Run
  `node "$AGENT" press 'label="产品发布室, Group chat"' --session "$SESSION" --settle --json`.
  The `产品发布室` room opens on its General topic with seeded messages.
- **Open New side chat sheet.** Press `New side chat`. Run
  `node "$AGENT" press 'label="New side chat"' --session "$SESSION" --settle --json`. The
  sheet shows borderless `Side chat title` input (placeholder `What should this chat cover?`),
  `Start`, and `Cancel`; close without submitting when no provider is configured.
- **Pause/resume (optional).** Open `More actions` and choose `Pause`; the status changes to
  `Paused` and the menu action becomes `Resume`. Verify with
  `sqlite3 <state-dir>/bots/userdata/bots.sqlite "select bot_id,status from bots where bot_id='bot-seed-star'"`.
- **Proof.** Capture `02-bot-home-chat.png` (Entry A thread with header actions),
  `03-bot-workspace.png` (calm Bot Home), and `03b-bot-workspace-actions-menu.png` with
  `screenshot`; save the thread and Bot Home snapshots as the UI dump; assert `chats`,
  `chat_bindings`, `bot_chat_history_segments`, and `groups` rows in `bots.sqlite`. Regenerate
  the Visual Atlas.

## Gotchas

- Entry A is chat-first: tapping a Bot row on Home goes straight to the bound native thread.
  Bot Home is reached from `ThreadHeader`'s `Open bot workspace`, not from a Home info button.
- `Bot settings` appears as the ThreadHeader gear (one tap), the BotHomeScreen header gear, and
  as the destination screen title. On Bot Home, `Manage` now holds only `Connectors`; do not
  scroll looking for a `Bot settings` row there.
- `Home chat` is a neutral `ListRow` with description `Ready`/`Not ready` (accessible label
  `Home chat, Ready` / `Home chat, Not ready`); there is no `Home chat · Ready` primary card,
  `Chat options` sheet, or `Open home chat` button label. Press the `Home chat` row/prefix to
  open the thread; `Reset home chat` lives in `More actions`.
- `More actions` appears once in the BotHomeScreen header. The old summary-card duplicate
  `More actions` button is gone.
- `Review` and `Open` repeat as both row label and button label for needs items. Target the
  row's title label when you need a specific item, and re-snapshot after any mutation.
- `Home chat` opens instantly when the fixture's `chat_bindings` row is `ready` (the seeder
  provides this). On an unbound Bot the row reads `Not ready` and tapping it asks the server to
  launch a provider run, which needs a valid provider/model; that is a separate precondition
  from viewing Bot Home.
- `Reset home chat` is destructive and opens a confirmation dialog; do not confirm it in
  evidence runs unless testing reset.
- Long Bot Home content requires scrolling before `Manage`/`Connectors` is visible; pressing an
  off-screen label fails with "Selector did not match".
- In `Chats & group chats` the room rows use the accessible label `<room name>, Group chat`
  (no `Open group chat <name>` label anymore). Side chat creation is a `Sheet` with borderless
  inputs and `Start`/`Cancel` actions.
- Worker report titles can display a truncated thread id (`Thread thread-s`) when the seeded
  worker title is not projected; assert on the section heading/first row instead of that
  shortened text.
