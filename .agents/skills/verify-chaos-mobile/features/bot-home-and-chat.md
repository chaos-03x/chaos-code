# Bot home and chat

Bot Home is the per-Bot cockpit: its summary and Needs-you queue, home chat entry, suggestions,
in-progress items, recent worker reports, waiting items, group chats, and links to Connectors
and Bot settings. Opening the home chat lands in the Bot's bound native thread.

## Sub-features

- `home-overview` — header `Bot`, `More actions` menu (`Pause Bot` / `Resume Bot`), Bot name,
  `Run on: <machine>`, summary counts (`2 need you` / `in progress` / `Idle`), and refresh via
  the top bar.
- `home-needs-you` — `Needs you` section listing active approvals/questions/decisions, e.g.
  `确认移动端底部 Sheet 动效方案` with `Review` and `确认发布评审时间` with `Open`; approval
  sheet offers `Approve` / `Reject` and an `Answer <title>` field with `Send answer`.
- `home-suggestions` — `Suggestions` section with `Start` and `Dismiss` per suggestion.
- `home-in-progress` — `In progress` items with status lines (`#1 · Working`, `#2 · Needs you`,
  `#3 · Waiting`), item detail expansion, status change, comments, and `Add item` sheet
  (`Item title`, `Done means`).
- `home-reports-and-waits` — `Recent reports` worker rows, `Waiting` section, `Chats & group
  chats` with `New side chat` and group room links.
- `home-chat` — `Home chat` card (`Open home chat`, state `Ready` or `Not ready`), `Chat
  options` sheet (`Archived History`, `Reset Home`), and the bound native thread transcript.
- `home-archived-history` — `Archived History` sheet reading mirrored segments with role,
  source and text (`No archived history yet.` when empty).
- `home-side-chat` — `New side chat` sheet with `Side chat title` / placeholder `What should
  this chat cover?` and `Start`.
- `home-manage` — `Manage` rows `Connectors` and `Bot settings`.

## How to get to it (user POV)

- From Home, swipe the Bot strip and tap `Open bot workspace for Star-C 主理` (or another
  Bot's info button) to open Bot Home.
- Tap a Bot chip on Home to jump straight to its bound native home-chat thread.
- On Bot Home, tap `Open home chat` to enter the native thread; tap `Chat options` →
  `Archived History` to read earlier mirrored messages; tap `Reset Home` to archive and start a
  fresh home chat (destructive confirm).
- Scroll to `Manage` at the bottom to open `Connectors` or `Bot settings`.
- Use the `More actions` menu or top-bar `More actions` to pause/resume the Bot.

## Driving it with agent-device

Preconditions:

- A healthy paired run with seeded fixtures (`doctor --state-dir <state-dir>` exits `0`).
- The seeded `Star-C 主理` Bot Home chat binding is `ready` and points at
  `thread-seed-star-home`, so `Open home chat` opens immediately without a provider launch.
- The agent-device session is `AGENT_DEVICE_SESSION` from the manifest.

- **Open Bot Home.** Swipe the strip left and press the info button. Run `node "$AGENT" swipe 950 610 250 610 --session "$SESSION" --json` and `node "$AGENT" press 'label="Open bot workspace for Star-C 主理"' --session "$SESSION" --settle --json`. Labels include `Bot`, `Star-C 主理`, `Run on: chaos.z 的Mac Pro`, `Open home chat` (`Ready`), `Needs you` (`2`), `Suggestions` (`1`), `In progress` (`3`), `Add item`.
- **Open a need.** Press `Review` or `Open` on a needs row. Run `node "$AGENT" press 'label="Review"' --session "$SESSION" --settle --json`. The approval sheet shows the item title, `Approve`/`Reject`; closing it returns to the same item.
- **Open home chat.** Press `Open home chat`. Run `node "$AGENT" press 'label="Open home chat"' --session "$SESSION" --settle --json`. The thread screen shows title `Star-C 主理 · 移动端基线`, messages `整理这一轮移动端基线改版的要点。` and the seeded assistant reply, composer `Ask anything`, and `Send`.
- **Read Archived History.** Go back to Bot Home and use `Chat options`. Run `node "$AGENT" back --session "$SESSION" --settle --json`, `node "$AGENT" press 'label="Chat options"' --session "$SESSION" --settle --json`, then `node "$AGENT" press 'label="Archived History"' --session "$SESSION" --settle --json`. The sheet lists seeded segments such as `user · owner` / `请整理这一轮移动端基线改版的要点。` and `assistant · owner` / `已归档：…`. Close it with `back --settle`.
- **Reach Manage.** Scroll down until the Manage section is visible. Run `node "$AGENT" scroll down --session "$SESSION" --settle --json` twice. Labels include `Recent reports`, `Waiting`, `Chats & group chats` (`产品发布室`, `周报编辑部`), `Connectors` (`2 connected`), and `Bot settings`.
- **Pause/resume (optional).** Open the summary card menu and choose `Pause Bot`; after confirmation the chip/status changes to `Paused` and `Resume Bot` replaces it. Verify DB with `sqlite3 <state-dir>/bots/userdata/bots.sqlite "select bot_id,status from bots where bot_id='bot-seed-star'"`.
- **Open a group from Bot Home.** Press `Open group chat 产品发布室`. Run `node "$AGENT" press 'label="Open group chat 产品发布室"' --session "$SESSION" --settle --json`. The `产品发布室` room opens on the General topic with seeded messages.
- **Proof.** Capture `02-bot-home.png`, `03-home-chat.png`, and an Archived History sheet screenshot with `screenshot`; save the Bot Home and thread snapshots as the UI dump; assert the thread/chat rows in `bots.sqlite` (`chats`, `chat_bindings`, `bot_chat_history_segments`). Regenerate the Visual Atlas.

## Gotchas

- The Bot Home accessibility tree contains two `More actions` labels (header and summary
  card). A bare `press 'label="More actions"'` can hit the wrong one; select the intended ref
  from `snapshot --json` or use the button's rect.
- `Review` and `Open` repeat as both row label and button label for needs items. Target the
  row's title label when you need a specific item, and re-snapshot after any mutation.
- `Open home chat` only opens instantly when the fixture's `chat_bindings` row is `ready`
  (the seeder provides this). On an unbound Bot the card reads `Not ready` and tapping it asks
  the server to launch a provider run, which needs a valid provider/model; that is a separate
  precondition from viewing Bot Home.
- `Reset Home` is destructive and opens a confirmation dialog; do not press it in evidence
  runs unless testing reset.
- Archived History reads `bot_chat_history_segments`; the seeded rows exist for the Star and
  PR home chats. Empty chats show `No archived history yet.`, which is not a failure of the
  sheet.
- Long Bot Home content requires two or three `scroll down --settle` passes before `Manage` is
  visible; pressing an off-screen `Bot settings` label fails with "Selector did not match".
- Worker report titles can display a truncated thread id (`Thread thread-s`) when the seeded
  worker title is not projected; assert on the section heading/first row instead of that
  shortened text.
