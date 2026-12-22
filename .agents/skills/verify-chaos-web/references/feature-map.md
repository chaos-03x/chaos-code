# Feature map: Chaos Code Bot flows (Stage 1-4)

Every flow here is driven through the desktop web UI, in a browser, against an isolated
`vp run dev` home. Routes are client-side (`apps/web/src/routes`). Selectors are the ones the app
actually renders; `data-testid` values come from `apps/web/src/components/bots/*` and
`apps/web/src/components/Sidebar.tsx`.

RPC method names are the wire names in `packages/contracts/src/rpc.ts`; SQLite names are the
tables `apps/server/src/bots/**` creates in `<home>/bots/userdata/bots.sqlite`.

`--mode` is what `scripts/verify-chaos-web.mjs` already automates. A flow without one is manual
today; use the driving steps below and assert the same invariants.

| Flow                              | `--mode`     | Stage    |
| --------------------------------- | ------------ | -------- |
| smoke                             | `smoke`      | all      |
| bot-create-blank                  | `bot-create` | 1        |
| bot-create-template               | manual       | 1        |
| bot-memory                        | manual       | 1, 3     |
| bot-handoff-control               | manual       | 2        |
| bot-automations-groups-connectors | manual       | 3-4      |
| restart continuation              | `restart`    | 1 (gate) |

---

## smoke

**What it is.** The app boots on an empty home, connects to its backend, and renders the Bot
surfaces without a single console or page error.

**How to get to it (user POV).** Open the dev server URL. A brand-new home shows `/welcome`; press
`Start` (or `Start without an agent` when no agent is ready). The sidebar appears with the
`Projects | Workers` switcher and the Bot strip on top.

**Driving it.**

1. Sign in with the reusable dev token (`POST /api/auth/browser-session`), then `goto /`.
2. Wait for `[data-testid="bot-top-bar"]`. If the URL is `/welcome`, click `Start` /
   `Start without an agent` first.
3. Assert `role=tablist[name="Sidebar view"]` with tabs `Projects` and `Workers`; `Projects` is
   `aria-selected=true`; clicking `Workers` flips `aria-selected`.
4. Assert `[data-testid="bots-create-button"]` is visible.
5. Screenshot: `smoke-01-sidebar-workers`.

**RPCs.** `environment` probe (`GET /.well-known/t3/environment`), `bots.list`
(`bots.list` in the WS group), `bots.workers.list`. No writes.

**SQLite invariants.** `<home>/bots/userdata/bots.sqlite` exists at boot; tables `bots`, `chats`,
`chat_bindings`, `bot_session_bindings`, `bot_home_files`, `bot_thread_control`,
`bot_outbox_actions`, `bot_automation_runs` are all created by the schema migrations. `bots` is
empty.

**Gotchas.** `/welcome` routes before the first paint decides the destination, so wait for either
`/welcome` or the bot top bar before reading the path. A dev server restarting under the page (a
concurrent edit in the checkout) produces 502s on the `.well-known` proxy path; retry the load
once and treat the rest as `stackRestarts`, not product errors.

---

## bot-create-blank

**What it is.** A project-less blank Bot is created from the dialog, its home chat is bound to a
real native T3 thread, a message typed there gets a reply, and the binding survives a restart.

**How to get to it (user POV).** Bot strip → `+` (`Create bot`) → pick `Blank Bot` → type a name
and the device time zone → `Create Bot`. The Bot appears as a chip; open it, then press the
`Open thread` control in the Home chat card, type in the native composer, press Enter.

**Driving it.**

1. `[data-testid="bots-create-button"]` click; wait for `[data-testid="bot-create-dialog"]`.
2. Fill `#bot-create-name` (`Chaos Verify <run>`), `#bot-create-timezone` (`Asia/Shanghai`).
3. Submit with `[data-testid="bot-create-submit"]`; if Playwright says "element is not stable",
   press Enter in `#bot-create-name` (the dialog re-renders while templates stream in).
4. Assert `[data-testid="bot-create-error"]` is absent and a `[data-testid^="bot-chip-"]` appears.
5. Click the chip (only if `aria-pressed` is not already `true`), then
   `[data-testid="bot-chat-open-thread"]`. The URL must be `/<environmentId>/<threadId>`
   (decoded) and `[data-testid="composer-editor"]` must appear.
6. Type the acceptance sentence (a unique marker, e.g. `记住本次验收编号 <RUN>`) and press Enter.
   Read the editor back before submitting: hydration replacing the draft is a real failure mode.
   The turn counts as answered only when three layers agree — the user bubble appears and the
   composer clears, `statev2.sqlite` holds a new settled assistant message behind a terminal run,
   and the transcript shows that reply's first twelve letters unchanged across two reads.

**RPCs.** `bots.list`, `bots.templates.list`, `bots.create`, `bots.homeChat.open`,
`bots.chats.list`, `bots.threadControl.get` (read), plus the native orchestration traffic the
bound thread generates (`thread.*` commands, `session/*` ACP frames from Replay (dev)).

**SQLite invariants.**

- `bots`: one row, `name` = the typed name, `status = 'active'`, `default_time_zone` = the device
  zone, `kickoff_source = 'blank'`, `kickoff_status` set by the kickoff run.
- `chats`: one `kind = 'home'`, `status = 'open'` row for that bot (the unique
  `chats_active_home_idx` index allows exactly one open home chat).
- `chat_bindings`: for that chat, exactly one row with `is_current = 1`, `status = 'ready'`,
  non-empty `environment_id` and `thread_id`, `generation = 1`, `failure_json` null.
- `bot_session_bindings`: an `active` row for the same `environment_id` + `thread_id` with a
  non-empty `provider_session_id`, `role_kind = 'conversation'`; an earlier `revoked` row is fine
  (a rebuild), two `active` rows for one thread are not.
- `statev2.sqlite` (`<home>/userdata`): an `orchestration_v2_projection_messages` row for the
  thread with `role = 'assistant'`, `streaming = 0` and non-empty `json_extract(payload_json,
  '$.text')`, plus an `orchestration_v2_projection_runs` row for that thread in a terminal status.

**Evidence.** `bot-01-create-dialog.png`, `bot-02-chip-created.png`,
`bot-thread-with-reply.png`; plus the JSON checks for the dialog, the binding, and the reply.

**Gotchas.** The Bot's first thread launch uses the **server default model**, not the composer's.
On a home where every real provider is enabled, creation silently picks a paid provider; write
`settings.json` with `defaultModelSelection = devReplay/multi-turn` and disable the real drivers
(see SKILL.md). A `chat_bindings.status = 'failed'` row carries the launch failure in
`failure_json` — read it before blaming the UI.

---

## bot-create-template

**What it is.** Creating from a built-in template seeds SOUL.md, skills, and paused schedules with
the device time zone, and still binds a native home-chat thread.

**How to get to it (user POV).** Create dialog → pick a template card (e.g. `Dependency updates`,
`Pull request review`) → keep or edit the name and time zone → `Create Bot`.

**Driving it.**

1. Open the dialog, click the `role=option` for the template inside `[aria-label="Bot templates"]`.
   The name field prefills with the template name.
2. Submit, then repeat the chip → `bot-chat-open-thread` steps from bot-create-blank.
3. Screenshot: dialog with the template selected; Bot workspace Home tab; the native thread.

**RPCs.** `bots.templates.list`, `bots.create` (with `templateId`), `bots.homeChat.open`,
`bots.homeFile.read` (`SOUL.md`, skills), `bots.automations.list`.

**SQLite invariants.**

- `bots.template_id` = the chosen template id; `default_time_zone` = the device zone.
- `bot_home_files` holds the seeded `SOUL.md` (and each template skill file) with `revision >= 1`,
  `sha256` = SHA-256 of `content`, `bytes` = UTF-8 byte length.
- Automations seeded by the template exist in `automations` with their paused state recorded
  (`bot_automation_bot_pauses` / the automation row's enabled flag) — a template never starts
  firing on creation.
- `chat_bindings` is `ready` + `is_current = 1` exactly as in the blank flow.

**Gotchas.** Template schedules are stored in UTC plus the Bot's zone; assert the zone column, not
a local-time string. A template whose skill list cannot be materialized must fail creation
visibly (`bot-create-error`), not half-create.

---

## bot-memory

**What it is.** Bot Home files (`SOUL.md`, `MEMORY.md`, skills) can be read, edited and undone
from the Memory & SOUL tab, by the user and by the Bot's `bot_memory_write` MCP tool, and each
write lands in a verifiable snapshot and revision history.

**How to get to it (user POV).** Bot chip → tab `Memory & SOUL` → pick a file → edit the textarea
→ `Save changes`; the revision list below shows each write and offers `Undo`.

**Driving it.**

1. `[data-testid="bot-memory-panel"]`; click the file button with `aria-label` = the path
   (`SOUL.md`, `MEMORY.md`).
2. Edit the textarea `[aria-label="SOUL.md"]`, press `Save changes`.
3. Assert the "Saved revision N" line, and that no `[data-testid="bot-memory-conflict"]` alert
   appeared. Then press `Undo` on an earlier revision and assert a new revision row appears.
4. Drive the tool path from the Bot's own thread: ask it in the native composer to write a memory
   line, or call `bots.homeFile.write` through the MCP tool inside a real Bot turn.

**RPCs.** `bots.homeFile.read`, `bots.homeFile.write`, `bots.memoryRevisions.list`,
`bots.memoryRevision.undo`; the MCP side is `bot_memory_write` on the Bot MCP server.

**SQLite invariants.**

- `bot_home_files` for that `bot_id` + `path`: `revision` increased, `content` is exactly what the
  editor saved, `sha256 = sha256(content)`, `bytes = Buffer.byteLength(content)`, `source`
  records user vs tool.
- `bot_memory_revisions`: one row per write with `path`, `digest = sha256(content)`, `kind`
  (`write` / `undo`), and `reverted_from_revision` set on an undo.
- `bot_home_snapshot_state` / `bot_home_snapshot_files`: the newest snapshot's file digest and
  byte length match `bot_home_files` for the same path (manifest digest equality is the point of
  the check).
- A stale write (same path, older revision) must be rejected with a conflict and leave the row
  untouched.

**Gotchas.** Never edit the materialized Home directory on disk: `bots/userdata/runtime-home/...`
is a read-only versioned snapshot (`dr-xr-xr-x`), and changing it is what the conflict path
detects. The database row and the editor are the only supported write surfaces.

---

## bot-handoff-control

**What it is.** An existing native thread is handed to a Bot, the Bot runs it, a human can take
control and hand it back, and a stale takeover never resurrects the old writer.

**How to get to it (user POV).** Open any native thread, press `Hand to Bot…`
(`[data-testid="hand-to-bot-trigger"]`) in the Bot strip, pick a target in
`[data-testid="hand-to-bot-dialog"]` and submit. Workers show up under the sidebar's `Workers`
view; each `worker-row-<threadId>` has `Take over` / `Hand back` / `Open thread`.

**Driving it.**

1. Create a thread (or use the Bot's own), open it, then `Hand to Bot…` → choose the Bot →
   `[data-testid="handoff-submit"]`.
2. Sidebar → `Workers`: assert `[data-testid="bot-worker-list"]` contains
   `worker-row-<threadId>` with the "Bot managed" state.
3. Press `Take over`, assert the row flips to "Taken over" and the thread's control state follows;
   then `Hand back` and assert it returns to "Bot managed".
4. Send one message from the thread while taken over, then hand back and send again: exactly one
   writer each time, no duplicated turn.

**RPCs.** `bots.handoff.thread`, `bots.workers.list`, `bots.threadControl.get`,
`bots.threadControl.takeOver`, `bots.threadControl.handBack`.

**SQLite invariants.**

- `bot_handoffs`: a row for the source thread with the resolved target and outcome.
- `bot_thread_control` for `(environment_id, thread_id)`: `state` moves
  `bot_managed` → `user_taken_over` → `bot_managed`, `control_version` increases on each
  transition, `bot_id` / `binding_id` populated while Bot-managed.
- `bot_session_bindings` for a `work` role thread has `role_kind = 'work'`; a takeover must not
  create a second `active` conversation binding for the same thread.
- `bot_outbox_actions`: no new send action is consumed twice; a late reply after a handback is
  recorded once.

**Gotchas.** A takeover has to be verified against the server's control version; a stale
`control_version` must be rejected, so do not "fix" a rejected takeover by retrying with a
fabricated version. Opening the worker's thread must go through `Open thread`, not a guessed URL.

---

## bot-automations-groups-connectors

**What it is.** Stage 3-4 surfaces: automations on a per-Bot clock, multi-Bot group threads, chat
connectors, coordinator switching, and backup/restore.

**How to get to it (user POV).** Bot workspace tabs: `Automations & connectors`
(`[data-testid="bot-automations-panel"]`, `[data-testid="bot-connectors-panel"]`), `Groups`
(`[data-testid="bot-groups-panel"]`), `Machine & data` (`bot-switch-state`,
`[data-testid="bot-backup-manifest"]`, `bot-backup-verification`, `[data-testid="bot-import-plan"]`,
`bot-import-applied`).

**Driving it.**

1. **Automations.** `New automation` → fill `Automation title`, `Automation schedule`
   (cron), `Automation time zone`, `Automation prompt`, `Automation delivery` → save. Assert the
   row `bot-automation-<id>` exists, then `Pause`, wait past the boundary, and `Resume`.
2. **Groups.** Create a group (`Group name`, `Group description`), add two Bots, start a group
   thread (`Group thread title`), send one message as each sender kind and stop the run: the
   server resolves rounds and reply identity.
3. **Connectors.** `Connector platform`, `Connector account ID`, `Connector display name`,
   `Connector pairing code`: without a real transport the account must stay unpaired (no
   "paired" badge) instead of showing a fake success.
4. **Switch.** `Machine & data` → preflight, then initiate/commit against the local environment;
   assert `bot-switch-state` shows the confirmed coordinator and `bot-switch-preflight` reports a
   rejection for an unverified target.
5. **Backup / import.** `bots.backup.create` → `bots.backup.verify`; confirm the manifest and
   verification panels, then plan and apply an import on a second Bot.

**RPCs.** `bots.automations.list|upsert|pause|resume|runNow`, `bots.groups.list|create`,
`bots.groups.thread.new`, `bots.groups.message.send`, `bots.groups.run.stop`,
`bots.connectors.list|connect|disconnect`, `bots.switch.status|preflight|initiate|commit`,
`bots.backup.create|verify`, `bots.import.plan|apply`.

**SQLite invariants.**

- `automations` / `bot_automation_runs`: one run per due Bot per boundary — a paused Bot produces
  no new run, and two Bots due at the same time produce one run each (`bot_automation_runs` rows
  keyed by bot + automation + generation).
- `bot_groups`, `bot_group_members`, `bot_group_threads`, `bot_group_messages`,
  `bot_group_turn_state`: one row per accepted message, one turn state per round, and a stopped
  run leaves late replies without reopening the round.
- `connector_accounts` (paired state), `bot_connector_inbound_events`,
  `bot_connector_outbound_intents`, `bot_connector_cursors`: a repeated inbound event is
  deduplicated to a single reply; a missing transport writes no outbound intent and the account
  never claims `paired`.
- `bot_home_snapshot_files` + `bot_home_snapshot_state`: a backup verification compares a
  manifest digest to the stored file digests; a corrupted copy fails verification while the last
  usable backup still verifies.
- Coordinator switching writes its verified target before it commits; an unverified target leaves
  the previous coordinator in place.

**Gotchas.** These flows need real transports, a second environment, or long schedules to be
truly proven; the panels render and persist without them, so a passing UI check here is not a
real-platform pass. Say which part was real (rows, state, panels) and which part is still
unproven instead of claiming the platform integration.

---

## restart continuation (Stage 1 gate)

**What it is.** The same chat continues after the server process is replaced: history, the
binding and the session come back from disk, not from page memory.

**How to drive it.** `--mode restart`: create a blank Bot, send the marker message, confirm the
reply through all three completion layers, then stop the whole stack (process group + port
release), start a second stack on the same `--home-dir`, sign in with a new browser context,
reload the same thread URL, and assert the user bubble, the same number of
`[data-message-role="assistant"]` rows, and the same persisted `message_id` in `statev2.sqlite`.
Finally send turn 2 into the restarted stack and require it to clear the same three layers on the
same thread URL.

**SQLite invariants.** After the restart, `chat_bindings` for the home chat still has
`is_current = 1` and `status = 'ready'` with the **same** `thread_id` and `generation`, and
`bot_session_bindings` still has an `active` row (or a fresh `active` row replacing a `revoked`
one) for that thread. No second home chat, no second current binding. `statev2.sqlite` keeps the
first assistant message with the same `message_id`, and turn 2 adds a second settled one.

**Gotchas.** A restart must be a real process replacement. Reusing the same browser context hides
stale client state; the script closes it and signs in again on purpose.
