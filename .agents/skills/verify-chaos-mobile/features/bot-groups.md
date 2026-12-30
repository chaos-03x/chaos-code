# Bot groups

Group chats let users put several Bots in one room, organize conversations into topics, read
persisted room messages, and manage members and topics. Two entry points exist: the Home
`Group chats` tab and the Bot settings `Group chats` directory.

## Sub-features

- `groups-home-tab` — Home chat-view tablist `Chat view` with `Threads` / `Group chats`;
  selecting `Group chats` replaces the thread list with the group directory while keeping the
  Bot strip above it.
- `groups-directory` — group directory (`bot-groups-directory`) with `New group chat` button,
  room rows labeled `Open group chat <name>` (testID `bot-group-room-<id>`), reply-mode and
  member-count subtitles (`Mentions only · 3 members`), and empty state `No group chats yet.`
- `groups-new-room` — `New group chat` sheet with `Group chat name`, optional `Room host`
  chips, bot picker options (`<name>, <machine>`), `Create group chat` → `Start topic` flow,
  `Cancel`, and draft-discard guard.
- `groups-room` — `bot-group-room` view with room title/subtitle (`<host> · <topic>`),
  `Manage room`, horizontal topic chips (`General`, `Wave 2 发布评审`), message list
  (`bot-group-messages`, per-row testID `bot-group-message-<id>`, `You` / Bot sender labels),
  `Load earlier`, and composer (`bot-group-composer`, placeholder `Message the group chat`,
  send button, `Stop replies` while replies are active).
- `groups-manage-room` — `Manage room` sheet with `Members (N)`, `Remove <name>`, `Add
  member` picker, `Topics` list and `New topic title` + `Create topic`.

## How to get to it (user POV)

- On Home, tap the `Group chats` tab in the `Chat view` switcher; the Bot strip stays at the
  top and the group directory lists rooms.
- Or open a Bot workspace → scroll to `Manage` → `Bot settings` → `Group chats`.
- Tap `New group chat` to open the creation sheet, enter a name, pick Bots, and create the
  room (and its General topic).
- Tap a room row (`产品发布室`, `周报编辑部`) to enter the room, switch topics with the chips,
  type in the composer, or tap `Manage room` to edit members/topics.
- Bot Home also links the rooms a Bot belongs to under `Chats & group chats` (`Open group chat
  <name>`).

## Driving it with agent-device

Preconditions:

- Healthy paired run with seeded fixtures (`doctor --state-dir <state-dir>` exits `0`).
- Seeded groups exist: `产品发布室` (members Star-C 主理, 周报助手, PR 审校; topics `General`
  and `Wave 2 发布评审`; 8 messages) and `周报编辑部` (members 周报助手, Star-C 主理; topic
  `General`; 2 messages).
- Agent-device session from the manifest; app on Home.

- **Open the directory from Home.** Press the `Group chats` tab. Run `node "$AGENT" press 'label="Group chats"' --session "$SESSION" --settle --json`. Labels include `Chat view`, `Threads`, `Group chats`, `New group chat`, `Open group chat 产品发布室`, `Open group chat 周报编辑部`, and member subtitles (`Mentions only · 3 members`).
- **Open a room.** Press `Open group chat 产品发布室`. Run `node "$AGENT" press 'label="Open group chat 产品发布室"' --session "$SESSION" --settle --json`. The room shows title `产品发布室`, topic chips `General` and `Wave 2 发布评审`, `Manage room`, seeded messages such as `大家好，今天同步一下移动端基线改造的进度。@Star-C 请牵头，@PR 审校 帮忙看风险。`, and the composer placeholder `Message the group chat`.
- **Switch topic.** Press the `Wave 2 发布评审` chip. Run `node "$AGENT" press 'label="Wave 2 发布评审"' --session "$SESSION" --settle --json`. The subtitle updates to the new topic and the seeded review messages (`@everyone Wave 2 评审先对齐目标和验收标准。`, …) appear.
- **Compose (without relying on a model).** Focus the composer and type a draft, then clear it or leave without sending if no provider is configured. Run `node "$AGENT" fill 'label="Message the group chat"' "Draft from verify-chaos-mobile" --session "$SESSION" --settle --json` (or focus the editor by ref and `type`). The send button enables when the trimmed draft is non-empty.
- **Manage room.** Press `Manage room`, inspect members and topics, then close. Run `node "$AGENT" press 'label="Manage room"' --session "$SESSION" --settle --json`. Labels include `Members (3)`, `Remove Star-C`, `Add member`, `Topics`, `General`, `Wave 2 发布评审`, `New topic title`, `Create topic`.
- **Create a topic (optional).** Enter a new topic title and press `Create topic`; a new chip appears and the sheet closes on the new topic. Run `node "$AGENT" fill 'label="New topic title"' "Release checklist" --session "$SESSION" --settle --json` and `node "$AGENT" press 'label="Create topic"' --session "$SESSION" --settle --json`.
- **Open from Bot Home / settings.** Back to Home, open `Star-C 主理` workspace, scroll to `Manage`; `Chats & group chats` lists both rooms, and `Bot settings` → `Group chats` opens the same directory.
- **Create a new room (optional).** From the directory press `New group chat`, fill `Group chat name`, select Bot options, then `Create group chat` and `Start topic` if prompted. Verify with `sqlite3 <state-dir>/bots/userdata/bots.sqlite "select group_id,name from bot_groups order by created_at desc limit 2"`.
- **Proof.** Capture `07-groups-directory.png` and `07-group-room.png` (plus Manage room if desired) with `screenshot`; save the room snapshot as the UI dump; assert `bot_groups`, `bot_group_members`, `bot_group_threads`, `bot_group_messages` rows in `sqlite-check.txt`. Regenerate the Visual Atlas.

## Gotchas

- On the room screen the composer is a rich text composer; its placeholder is `Message the
  group chat`, not an accessibility label in every snapshot. Prefer focusing the ref from
  `snapshot --json` or using `fill` on the placeholder/hint if matched, and inspect labels via
  `snapshot --json` when in doubt.
- `Group chats` appears as both the Home tab label and the Bot settings directory row; on the
  Home screen it is a `tab` in `Chat view`. Press the tab to stay in the directory, not the Bot
  settings page.
- The directory shows rooms across connected environments; with a single machine no host
  heading is rendered. Room member counts come from active members.
- Room message sending wakes mentioned Bots and needs a working provider/model. On the
  isolated backend with no provider, sending can surface `Could not send the message.` or fail
  to get a reply; use seeded messages plus composer/focus checks as UI proof and report the
  provider precondition for live replies. `Stop replies` only appears while replies are active.
- The `New group chat` sheet locks its fields after the group exists while the General topic is
  starting (`Creating…`/`Starting topic…`); wait for the room to open or retry `Start topic`
  instead of tapping twice.
- On room rows, the accessible label is `Open group chat <name>` while the visible text is just
  the room name; press the full label or the row ref. The testID is
  `bot-group-room-<groupId>` (seeded ids `seed-group-main`, `seed-group-weekly`).
- The room defaults to a topic when `requestedThreadId` is absent, then updates the route;
  after opening a room give the snapshot a moment to settle on the `General` chip.
