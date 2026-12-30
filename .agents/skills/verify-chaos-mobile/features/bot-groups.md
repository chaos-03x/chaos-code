# Bot groups

Group chats let users put several Bots in one room, organize conversations into topics, read
persisted room messages, and manage members and topics, including real topic deletion. The
primary entry point is Home's persistent `Group chats` row, which opens a dedicated `Group
chats` directory screen (Home has no `[Threads | Group chats]` segmented switcher); Bot
settings also links to the same directory.

## Sub-features

- `groups-directory` — dedicated `Group chats` screen (`SettingsScreen` title `Group chats`,
  header `+` action `New group chat`) containing `bot-groups-directory`: rooms grouped by
  machine in one-layer `ListSection`s, room rows labeled with the room name (`产品发布室`,
  `周报编辑部`, testID `bot-group-room-<id>`), description `<reply mode> · N members`
  (`Mentions only · 3 members`), and empty state `No group chats yet.`.
- `groups-new-room` — `New group chat` bottom `Sheet` with borderless `Group chat name`,
  optional `Room host` choices when multiple machines exist, `Invite Bots` picker
  (`<name>, <machine>`), footer-sticky `Cancel` / `Create group chat` → `Start topic` flow,
  and draft-discard guard.
- `groups-room` — `bot-group-room` view with room title/subtitle (`<host> · <topic>`),
  `Manage room` header action, topic pills (`General`, `Wave 2 发布评审`), message list
  (`bot-group-messages`, per-row testID `bot-group-message-<id>`, `You` / Bot sender labels),
  `Load earlier`, and composer (`bot-group-composer`, placeholder `Message the group chat`,
  send button, `Stop replies` while replies are active).
- `groups-manage-room` — `Manage room` bottom `Sheet` with `Room settings` (`Refresh`),
  `Members` (`Remove` buttons, `Left` for inactive), `Add bot` picker + `Add member`,
  `Topics` list (tap row to switch topic, trailing trash button labeled `Delete <title>` with
  testID `bot-group-topic-delete-<threadId>`, `Current topic` marker), `New topic title`
  input, and `Create topic`.
- `groups-topic-delete` — pressing `Delete <title>` opens a native confirm dialog
  `Delete topic?` with message `<title> and its messages will be deleted. Active replies in
  this topic will stop.` and actions `Cancel` / `Delete`. Confirming actually deletes the
  topic and its messages via the server, removes the pill/row, and persists across reload.

## How to get to it (user POV)

- On Home, tap the persistent `Group chats` row below the Bots list; the dedicated `Group
  chats` directory opens. There is no `Group chats` tab/switcher on Home anymore.
- Or from a Bot's main chat tap the `Bot settings` gear → `Group chats`.
- Tap `New group chat` to open the creation sheet, enter a name, choose Bots, and create the
  room (and its General topic).
- Tap a room row (`产品发布室`, `周报编辑部`) to enter the room, switch topics with the pills,
  type in the composer, or tap `Manage room` to edit members/topics and delete topics.
- Bot Home also links the rooms a Bot belongs to under `Chats & group chats` (`<room name>`
  rows with description `Group chat`).

## Driving it with agent-device

Preconditions:

- Healthy paired run with seeded fixtures (`doctor --state-dir <state-dir>` exits `0`).
- Seeded groups exist: `产品发布室` (members Star-C 主理, 周报助手, PR 审校; topics `General`
  and `Wave 2 发布评审`; 8 messages) and `周报编辑部` (members 周报助手, Star-C 主理; topic
  `General`; 2 messages).
- Agent-device session from the manifest; app on Home.

- **Open the dedicated directory from Home.** Press the persistent `Group chats` row. Run
  `node "$AGENT" press 'label="Group chats"' --session "$SESSION" --settle --json`. The screen
  title is `Group chats`; labels include `New group chat`, machine section heading, room rows
  `产品发布室` / `周报编辑部` with descriptions (`Mentions only · 3 members`), and **no**
  `Chat view` / `Threads` segmented control. Capture `05-groups-directory.png`.
- **Open a room.** Press `产品发布室`. Run
  `node "$AGENT" press 'label="产品发布室, Mentions only · 3 members"' --session "$SESSION" --settle --json`
  (the row testID is `bot-group-room-seed-group-main`). The room shows title `产品发布室`,
  topic pills
  `General` and `Wave 2 发布评审`, `Manage room`, seeded messages such as
  `大家好，今天同步一下移动端基线改造的进度。@Star-C 请牵头，@PR 审校 帮忙看风险。`, and the
  composer placeholder `Message the group chat`. Capture `05b-group-room.png`.
- **Switch topic.** Press the `Wave 2 发布评审` pill. Run
  `node "$AGENT" press 'label="Wave 2 发布评审"' --session "$SESSION" --settle --json`. The
  subtitle updates to the new topic and the seeded review messages
  (`@everyone Wave 2 评审先对齐目标和验收标准。`, …) appear.
- **Compose (without relying on a model).** Focus the composer and type a draft, then clear
  it or leave without sending if no provider is configured. Run
  `node "$AGENT" fill 'label="Message the group chat"' "Draft from verify-chaos-mobile" --session "$SESSION" --settle --json`
  (or focus the editor by ref and `type`). The send button enables when the trimmed draft is
  non-empty.
- **Manage room and inspect Topics.** Press `Manage room`, then scroll to `Topics`. Run
  `node "$AGENT" press 'label="Manage room"' --session "$SESSION" --settle --json` and
  `node "$AGENT" scroll down --session "$SESSION" --settle --json`. Labels include
  `Room settings`, `Members`, `Remove`, `Add member`, `Topics`, `General`,
  `Wave 2 发布评审`, `Delete General`, `Delete Wave 2 发布评审`, `New topic title`,
  `Create topic`. Capture `05c-group-manage-topics.png`.
- **Create a disposable test topic.** Run
  `node "$AGENT" fill 'label="New topic title"' "Release checklist" --session "$SESSION" --settle --json`
  and `node "$AGENT" press 'label="Create topic"' --session "$SESSION" --settle --json`. A new
  topic is created and selected; verify
  `sqlite3 <state-dir>/bots/userdata/bots.sqlite "select id,title from bot_group_threads where group_id='seed-group-main' order by created_at"`.
- **Delete the test topic end-to-end.** Reopen `Manage room`, switch back to `General` if
  needed, scroll to `Topics`, and press `Delete Release checklist`. Run
  `node "$AGENT" press 'label="Delete Release checklist"' --session "$SESSION" --settle --json`.
  The native confirm dialog `Delete topic?` appears with `Cancel` / `Delete`; capture
  `05d-group-topic-delete-confirm.png`. Press `Delete` and wait for the sheet to settle. The
  topic disappears from `Topics` and the room's topic pills; assert the `bot_group_threads`
  row (and any `bot_group_messages` rows for it) are gone from `bots.sqlite`. Reopen the room
  to confirm the topic stays deleted after reload.
- **Create a new room (optional).** From the directory press `New group chat`, fill
  `Group chat name`, choose bots in `Invite Bots`, then footer `Create group chat`; verify
  with `sqlite3 <state-dir>/bots/userdata/bots.sqlite "select group_id,name from bot_groups order by created_at desc limit 2"`.
- **Open from Bot settings.** Open a Bot's `Bot settings` gear → `Group chats`; the same
  directory opens.
- **Proof.** Capture `05-groups-directory.png`, `05b-group-room.png`,
  `05c-group-manage-topics.png`, `05d-group-topic-delete-confirm.png` (plus an after-delete
  shot if useful) with `screenshot`; save snapshots as UI dumps; assert `bot_groups`,
  `bot_group_members`, `bot_group_threads`, `bot_group_messages` rows (before/after topic
  delete) in `sqlite-check.txt`. Regenerate the Visual Atlas.

## Gotchas

- On Home, `Group chats` is a persistent navigation row at the bottom of the Bot area — not a
  tab in a `Chat view` segmented control. There is no `[Threads | Group chats]` switcher; the
  directory is its own screen titled `Group chats` with a header `+` action and directory
  `New group chat` action row.
- Room rows in the directory have accessible label `<room name>, <reply mode> · N members`
  (visible label `<room name>` with description `<reply mode> · N members`); the testID is
  `bot-group-room-<groupId>` (seeded ids `seed-group-main`, `seed-group-weekly`). Press the
  full label or testID rather than an old `Open group chat <name>` label.
- On the room screen the composer is a rich text composer; its placeholder is
  `Message the group chat`, not an accessibility label in every snapshot. Prefer focusing the
  ref from `snapshot --json` or using `fill` on the placeholder/hint if matched, and inspect
  labels via `snapshot --json` when in doubt.
- Room message sending wakes mentioned Bots and needs a working provider/model. On the
  isolated backend with no provider, sending can surface `Could not send the message.` or fail
  to get a reply; use seeded messages plus composer/focus checks as UI proof and report the
  provider precondition for live replies. `Stop replies` only appears while replies are active.
- `Manage room` is a bottom `Sheet` with `Topics` below `Members` and `Add bot`; scroll down
  to reach the topic rows and `New topic title`. Each topic row has a trailing trash button
  (`Delete <title>`, testID `bot-group-topic-delete-<threadId>`). Tapping the row title closes
  the sheet and switches topic; tapping the trash icon opens the native `Delete topic?`
  confirmation.
- Deleting a topic is real and irreversible (`<title> and its messages will be deleted.
  Active replies in this topic will stop.`). In evidence runs, create a disposable test topic
  and delete it — or delete a seeded topic only when that destructive mutation is intended —
  and assert `bot_group_threads`/`bot_group_messages` row removal in read-only SQLite. Do not
  press `Delete` unless you intend the mutation.
- The topic row marked `Current topic` cannot be distinguished by label alone; the active
  topic is the one with the `Current topic` subtitle. After deleting the active topic, reopen
  the room and choose a remaining topic (or `Open <title>`) if the route shows `Topic not
  found`.
- The `New group chat` sheet locks its fields after the group exists while the General topic
  is starting (`Creating…`/`Starting topic…`); wait for the room to open or retry `Start topic`
  instead of tapping twice. Its footer `Cancel` / `Create group chat` buttons are sticky at the
  bottom of the sheet.
- The room defaults to a topic when `requestedThreadId` is absent, then updates the route;
  after opening a room give the snapshot a moment to settle on the `General` pill.
