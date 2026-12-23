# Feature map: Chaos Code Bot flows (Stage 1-4)

Every flow here is driven through the desktop web UI, in a browser, against an isolated
`vp run dev` home. Routes are client-side (`apps/web/src/routes`). Selectors are the ones the app
actually renders; `data-testid` values come from `apps/web/src/components/bots/*` and
`apps/web/src/components/Sidebar.tsx`.

RPC method names are the wire names in `packages/contracts/src/rpc.ts`; SQLite names are the
tables `apps/server/src/bots/**` creates in `<home>/bots/userdata/bots.sqlite`.

Every flow in this map has its own `--mode` in `scripts/verify-chaos-web.mjs`; no flow relies on
an interactive fallback. A flow without a mode is not listed here. Modes may be combined with
`--real-model`, which routes model turns through the local magpie gateway instead of Replay (dev).

| Flow                              | `--mode`                            | Stage    |
| --------------------------------- | ----------------------------------- | -------- |
| smoke                             | `smoke`                             | all      |
| bot-create-blank                  | `bot-create`                        | 1        |
| bot-create-template               | `bot-create-template`               | 1        |
| bot-memory                        | `bot-memory`                        | 1, 3     |
| bot-handoff-control               | `bot-handoff-control`               | 2        |
| bot-automations-groups-connectors | `bot-automations-groups-connectors` | 3-4      |
| restart continuation              | `restart`                           | 1 (gate) |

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
5. Screenshots: `smoke-00-sidebar-projects`, `smoke-01-sidebar-workers`; both assert no horizontal
   overflow at 1440px.

**RPCs.** `environment` probe (`GET /.well-known/t3/environment`), `bots.summaries.list`,
`bots.templates.list`, `bots.list`. No writes.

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
real native T3 thread, the chip opens that thread directly (chat-first), a message typed there
gets a reply, and the binding survives a restart.

**How to get to it (user POV).** Bot strip → `+` (`Create bot`) → pick `Blank Bot` → type a name
and the device time zone → `Create Bot`. The Bot appears as a chip and the app navigates straight
to its bound native thread. Type in the native composer and press Enter.

**Driving it.**

1. `[data-testid="bots-create-button"]` click; wait for `[data-testid="bot-create-dialog"]`.
2. Fill `#bot-create-name` (`Chaos Verify <run>`), `#bot-create-timezone` (`Asia/Shanghai` inside
   the `bot-create-advanced` disclosure).
3. Submit with `[data-testid="bot-create-submit"]`; if Playwright says "element is not stable",
   press Enter in `#bot-create-name` (the dialog re-renders while templates stream in).
4. Assert `[data-testid="bot-create-error"]` is absent and a `[data-testid^="bot-chip-"]` appears.
5. Click the chip (only if `aria-pressed` is not already `true`), then
   `[data-testid="bot-chat-open-thread"]` if the composer is not already visible. The URL must be
   `/<environmentId>/<threadId>` (decoded) and `[data-testid="composer-editor"]` must appear.
6. Assert the chat-first invariant: the native `composer-editor` is the primary chat surface and
   `[data-testid="bot-home-panel"]` renders beside the same thread; no horizontal overflow.
7. Type the acceptance sentence (a unique marker, e.g. `记住本次验收编号 <RUN>`) and press Enter.
   Read the editor back before submitting: hydration replacing the draft is a real failure mode.
   The turn counts as answered only when three layers agree — the user bubble appears and the
   composer clears, `statev2.sqlite` holds a new settled assistant message behind a terminal run,
   and the transcript shows that reply's first twelve letters unchanged across two reads.

**RPCs.** `bots.list`, `bots.templates.list`, `bots.create`, `bots.homeChat.open`,
`bots.chats.list`, `bots.threadControl.get` (read), plus the native orchestration traffic the
bound thread generates (`thread.*` commands, `session/*` ACP frames from Replay (dev) or the
configured provider).

**SQLite invariants.**

- `bots`: one row, `name` = the typed name, `status = 'active'`, `default_time_zone` = the device
  zone, `kickoff_source = 'blank'` (or `handoff_goal` when purpose is set), `kickoff_status` set by
  the kickoff run.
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
`bot-thread-with-reply.png`; plus the JSON checks for the dialog, the binding, the chat-first
surface, the overflow check and the reply.

**Gotchas.** The Bot's first thread launch uses the **server default model**, not the composer's.
On a home where every real provider is enabled, creation silently picks a paid provider; write
`settings.json` with `defaultModelSelection = devReplay/multi-turn` and disable the real drivers
(see SKILL.md). A `chat_bindings.status = 'failed'` row carries the launch failure in
`failure_json` — read it before blaming the UI. Creating the Bot automatically navigates to its
home thread, so a flow that needs `/` must navigate back explicitly.

---

## bot-create-template

**What it is.** Creating from a built-in template seeds template Home files and a paused schedule
with the device time zone, and still binds a native home-chat thread opened by the Bot chip.

**How to get to it (user POV).** Create dialog → pick a template chip (`Dependency updates`) → the
name prefills; keep or edit it, set the time zone → `Create Bot`.

**Driving it.**

1. Open the dialog, wait for `[data-testid="bot-create-template-blank"]`; click the
   `role="radio"` chip `[data-testid="bot-create-template-dependency-updates"]` (expand
   `bot-create-template-more` if the chip is beyond the first ten).
2. Assert the chip is `aria-checked=true` and `#bot-create-name` prefilled with `Dependency
   updates`; then fill a unique name and `Asia/Shanghai`.
3. Submit, wait for the chip and ready home-chat binding, then open the Bot thread and assert the
   chat-first surface (`composer-editor` + `bot-home-panel`) and no horizontal overflow.
4. Open workspace → `Automations`; assert the seeded automation row is visible with a `Paused`
   badge. Screenshots: dialog with the template selected, created chip, thread/Home panel, paused
   automation.

**RPCs.** `bots.templates.list`, `bots.create` (with `templateId`), `bots.homeChat.open`,
`bots.homeFile.read`, `bots.automations.list`.

**SQLite invariants.**

- `bots.template_id` = `dependency-updates`; `default_time_zone` = `Asia/Shanghai`;
  `kickoff_source = 'template'`.
- `bot_home_files` holds `skills/dependency-upgrade/SKILL.md` and `template/setup.json`. Built-in
  templates keep their own SOUL in the template definition instead of seeding `SOUL.md`.
- `bot_home_snapshot_files` + `bot_home_snapshot_state` match every seeded file's
  `sha256(content)` and UTF-8 byte length. In this fork `bot_home_files.sha256` / `.bytes` columns
  may be null after `syncFile`; the snapshot manifest is the authoritative digest.
- `automations`: one row keyed `<botId>:dependency-updates:weekly-check`, name `New advisories and
  major versions`, schedule `0 9 * * 1`, `time_zone = Asia/Shanghai`, `enabled = 0`,
  `status = 'paused'` — a template never starts firing on creation.
- `chat_bindings` is `ready` + `is_current = 1` exactly as in the blank flow.

**Gotchas.** Template schedules are stored in UTC plus the Bot's zone; assert the zone column, not
a local-time string. A template whose skill list cannot be materialized must fail creation
visibly (`bot-create-error`), not half-create.

---

## bot-memory

**What it is.** Bot Home files (`SOUL.md`, `MEMORY.md`) can be read, edited, restored and
conflicted from the Memory & SOUL tab, and each write lands in a verifiable snapshot and revision
history.

**How to get to it (user POV).** Bot chip → `bot-home-settings` → workspace tab `SOUL & Memory` →
pick a file (`MEMORY.md` / `SOUL.md`) → edit the textarea → `Save changes`; revision history shows
each write and offers `Restore`.

**Driving it.**

1. Create a blank Bot, open its thread and enter workspace `SOUL & Memory`. `MEMORY.md` starts at
   revision 0/empty; revision history says `No revisions for MEMORY.md yet.`.
2. Edit the `MEMORY.md` textarea (`[aria-label="MEMORY.md"]`) and press `Save changes`; assert
   read-back content, revision badge, snapshot digest and no `[data-testid="bot-memory-conflict"]`.
3. Open a second browser tab on the same Bot's `SOUL & Memory` tab (it loads the same revision).
   In the first tab save a newer revision; back in the second tab save its stale draft and assert
   `bot-memory-conflict` appears, the draft is kept, and the DB row still holds the newer content.
   Click `Reload latest` and confirm discarding the stale draft; assert the newer content loads.
4. Click `Restore` on the oldest revision row, confirm the dialog, and assert the content returns
   to the old value and a new `Restored` (`kind = 'undo'`) revision row appears.
5. Screenshots: initial empty editor, first save, second revision, conflict alert, restored state.

**RPCs.** `bots.homeFile.read`, `bots.homeFile.write`, `bots.memoryRevisions.list`,
`bots.memoryRevision.undo`.

**SQLite invariants.**

- `bot_home_files` for `MEMORY.md`: `content` matches the editor, `revision` equals the newest
  `bot_memory_revisions.revision` for that file; `sha256` / `bytes` columns may remain null in
  this fork.
- `bot_memory_revisions`: one row per write/undo with `path = 'MEMORY.md'`, non-empty canonical
  `digest` (`canonicalJsonDigest({path, content})`, not raw sha256), `kind` (`write` / `undo`) and
  `reverted_from_revision` set on undo.
- `bot_home_snapshot_state` / `bot_home_snapshot_files`: newest snapshot's sha256 and byte length
  equal `sha256(content)` / UTF-8 byte length of the authoritative content.
- A stale write (same path, older base revision) is rejected with a conflict and leaves the row
  untouched. In a fresh home `SOUL.md` is seeded at global revision 1, so the first `MEMORY.md`
  write is revision 2 and its undo is revision 4; assert relative advances, not fixed numbers.

**Gotchas.** Never edit the materialized Home directory on disk: `bots/userdata/runtime-home/...`
is a read-only versioned snapshot (`dr-xr-xr-x`), and changing it is what the conflict path
detects. The database row and the editor are the only supported write surfaces. `Reload latest`
over a dirty draft opens a confirmation dialog that must be confirmed.

---

## bot-handoff-control

**What it is.** An existing native thread is handed to a Bot, a human can take control and hand it
back, and each transition advances the thread control version.

**How to get to it (user POV).** Create a normal thread (on a project-less home, starting without
a project or opening `/` starts a draft), send a message, then press `Hand to Bot…`
(`[data-testid="hand-to-bot-trigger"]`) in the Bot strip, pick a target in
`[data-testid="hand-to-bot-dialog"]` and submit. Workers show up under the sidebar's `Workers`
view; each `worker-row-<threadId>` has `Take over` / `Hand back` / `Open thread`.

**Driving it.**

1. Create the target Bot through the dialog, return to `/` and start a normal native thread (or
   let the home route promote its draft); send a message and wait for a settled assistant reply.
2. On that thread press `hand-to-bot-trigger` → choose the Bot in the `role=listbox` named
   `Target Bot` → fill `#handoff-goal` → `[data-testid="handoff-submit"]`.
3. Assert `bot_handoffs` has a resolved outcome with no failure: `completed`, or
   `pending_delivery` backed by a real queued `handoff.notify` action in `bot_outbox_actions`.
4. Sidebar → `Workers`: worker scanning reads `bot_thread_control`, so `worker-row-<threadId>`
   appears with `Take over`. Press `Take over`, assert the row flips to `Taken over`, shows
   `Hand back`, and `bot_thread_control.state = 'user_taken_over'`.
5. Open the thread, send one owner turn while taken over (one user bubble, one settled reply), then
   `Hand back` and assert the row returns to the `Take over` control and control state is
   `bot_managed` with a higher `control_version`.
6. Screenshots: source thread, handoff dialog, Bot-managed worker row, taken over, handed back.

**RPCs.** `bots.handoff.thread`, `bots.workers.list`, `bots.threadControl.get`,
`bots.threadControl.takeOver`, `bots.threadControl.handBack`.

**SQLite invariants.**

- `bot_handoffs`: a row for the source thread with resolved target Bot/chat/binding, status
  `completed` or `pending_delivery`, and null `failure_reason`.
- `bot_thread_control` for `(environment_id, thread_id)`: `state` moves
  `bot_managed` → `user_taken_over` → `bot_managed`, `control_version` increases on each
  transition (observed 1 → 2 → 3), `bot_id` / `binding_id` populated while Bot-managed.
- `bot_session_bindings` for the work thread has `role_kind = 'work'` (freshly `needs_rebuild`
  until a Bot turn pins the provider session); no second active conversation binding is created.
- `bot_outbox_actions`: a pending handoff carries `handoff-notify:<handoffId>` with
  `command_type = 'handoff.notify'`.

**Gotchas.** A takeover has to be verified against the server's control version; a stale
`control_version` must be rejected, so do not "fix" a rejected takeover by retrying with a
fabricated version. The Workers row has no separate `Bot managed` text badge: the `Take over`
button (and later `Taken over` badge / `Hand back` button) is the visible state. Opening the
worker's thread must go through `Open thread`, not a guessed URL. In this isolated stack the
receiving side-chat launch can fail with `missing_capability` (`Thread launch is unavailable on
this server.`), leaving the handoff `pending_delivery` with its outbox action queued; the flow
accepts that honest outcome instead of pretending delivery completed.

---

## bot-automations-groups-connectors

**What it is.** Stage 3-4 surfaces that work in a single local isolated environment: automations
on a per-Bot clock, multi-Bot group threads, and chat connectors.

**How to get to it (user POV).** Bot workspace tabs: `Automations`
(`[data-testid="bot-automations-panel"]`), `Groups` (`[data-testid="bot-groups-panel"]`),
`Connectors` (`[data-testid="bot-connectors-panel"]`). Create two Bots so the group has two
members.

**Driving it.**

1. **Automations.** `New automation` → fill `Automation title`, choose preset `Daily` (schedule
   summary `Every day at 9:00 AM`), set `Automation time zone` inside the schedule `Advanced`
   disclosure, fill `Automation prompt` → `Create automation`. Assert the row
   `bot-automation-<id>` exists with the humanized schedule. `Pause` → assert `enabled = 0`,
   `status = 'paused'` and button becomes `Resume`; `Resume` → back to `active`. `Run now` →
   assert a `bot_automation_runs` row created by the Run now trigger reaches `status = 'completed'`.
2. **Groups.** Create a group (`Group name`, `Group description`), select both Bots, `Create
   group`; assert `bot_groups` + two active `bot_group_members`. Create a thread (`Group thread
   title` → `New thread`), send an owner message (`Group message text` → `Send message`), assert
   `bot_group_messages` row with `sender_kind = 'user'`, `scope = 'group_room'`, and the message
   rendered. Press `Stop run` and assert `bot_group_turn_state.turn_generation` advances.
3. **Connectors.** `Connector account ID` + optional `Connector display name` → `Connect` with no
   credentials. Assert `connector_accounts.status = 'configured'` (not `paired`) and the row does
   not show a `Paired` badge. `Disconnect` + confirm → assert `status = 'revoked'` and row shows
   `Removed`.
4. Screenshots: automation empty/created/paused/run-completed, groups empty/created/thread/message/
   stopped, connectors empty/configured/disconnected; every screen also asserts no horizontal
   overflow.

**RPCs.** `bots.automations.list|upsert|pause|resume|runNow`, `bots.groups.list|create`,
`bots.groups.thread.new`, `bots.groups.message.send`, `bots.groups.run.stop`,
`bots.connectors.list|connect|disconnect`.

**SQLite invariants.**

- `automations` / `bot_automation_runs`: an active automation has `enabled = 1`,
  `status = 'active'`, the chosen cron and time zone; pausing produces no new run; `Run now`
  creates one Run now run and reaches `completed` (or the run's explicit error fields if it
  fails).
  `automation_runs` is consolidated into `bot_automation_runs` by the schema migration.
- `bot_groups`, `bot_group_members`, `bot_group_threads`, `bot_group_messages`,
  `bot_group_turn_state`: one row per accepted message, one turn state per room thread, and a
  stopped run advances the turn generation without reopening a round.
- `connector_accounts`: without a live transport the account is `configured` and never claims
  `paired`; disconnecting revokes it. No outbound intent is written by the UI connect flow.

**Gotchas.** Bot-to-Bot group replies, inbound connector events, backup/import and coordinator
machine switching are not exercised by this mode: they need a live group turn driver, a real
connector transport, or a second connected environment. The panels render and persist without
them, so a passing UI check here is not a real-platform pass. Say which part was real (rows,
state, panels) and which part is still unproven instead of claiming the platform integration.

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
stale client state; the script closes it and signs in again on purpose. Both stacks boot on the
same claimed port pair from the home's `verify-run.json`.
