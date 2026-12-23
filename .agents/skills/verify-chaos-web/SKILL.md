---
name: verify-chaos-web
description: Verify Chaos Code's Bot UI and its end-to-end backend flows in a real browser. Use when proving a Bot change (create, template, home chat, native thread binding, memory, handoff, automations, groups, connectors, restart) works in the running app, before handing back a Stage 1-4 deliverable, or when asked to "verify chaos web", "check the Bot UI end-to-end", or to capture evidence for a Bot flow.
---

# Verify Chaos Code web

Drive the real app the way a user does: launch an isolated `vp run dev`, open it in headless
Chromium with a real browser session, click through the Bot UI, then assert the rows the flow
writes into that instance's own `bots.sqlite` and the reply the orchestrator persisted in its
`statev2.sqlite`. Everything here runs against a throwaway T3 home under `/tmp`;
`~/.t3/userdata` is never read by the dev server this skill starts.

`scripts/verify-chaos-web.mjs` automates all seven core flows in
[references/feature-map.md](references/feature-map.md). Every mode asserts observable UI and
SQLite state, the chat-first Orca surface, no horizontal overflow at 1440px, zero console/page/
network errors, and captures multi-state screenshots (before/after, empty/filled, error/reverse
states).

```sh
node .agents/skills/verify-chaos-web/scripts/verify-chaos-web.mjs --mode smoke
node .agents/skills/verify-chaos-web/scripts/verify-chaos-web.mjs --mode bot-create
node .agents/skills/verify-chaos-web/scripts/verify-chaos-web.mjs --mode bot-create-template
node .agents/skills/verify-chaos-web/scripts/verify-chaos-web.mjs --mode bot-memory
node .agents/skills/verify-chaos-web/scripts/verify-chaos-web.mjs --mode bot-handoff-control
node .agents/skills/verify-chaos-web/scripts/verify-chaos-web.mjs --mode bot-automations-groups-connectors
node .agents/skills/verify-chaos-web/scripts/verify-chaos-web.mjs --mode restart
```

Flags (all optional; existing flags keep their names and semantics):

| Flag                    | Meaning                                                                                                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--mode <mode>`         | One of the seven modes above (a bare positional mode also works).                                                                                                               |
| `--real-model`          | Route model turns through the local magpie gateway (`[::]:3425`, model `magpie/auto/deepseek-v4.1-flash`) instead of `devReplay`. Fails closed when the gateway is unreachable. |
| `--timeout <seconds>`   | Stack-ready timeout per boot (default 240). First cold boot can take up to two minutes.                                                                                         |
| `--home-dir <dir>`      | Run against a home you own; reuses its recorded ports/token when still free and never deletes it.                                                                               |
| `--artifacts-dir <dir>` | Put screenshots and `report.json` somewhere durable.                                                                                                                            |
| `--keep-artifacts`      | Keep both the artifacts and the throwaway home for post-mortem.                                                                                                                 |

Exit codes: `0` only when every check passed **and** teardown released both ports and port claims;
`1` when any check failed, a flow threw, or `--real-model` could not reach the gateway; `2` for
invalid CLI arguments (usage is printed). The JSON summary on stdout was also written to
`<artifacts-dir>/report.json`; logs (including dev-stack output) go to stderr and
`<artifacts-dir>/dev-stack.log`.

## Modes and expected duration

Measured on this Mac with a warm Vite cache; a cold checkout boot adds 1-2 minutes to any mode.

| Mode                                | Proves                                                                                                                                                     | Typical duration |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| `smoke`                             | Empty home boots, sidebar Projects/Workers switcher, Bot top bar, migrated tables, clean console, no overflow                                              | ~20-30s          |
| `bot-create`                        | Blank Bot created in dialog, chip opens its bound native thread directly, chat-first surface, one tri-layer turn, active session binding                   | ~30-60s          |
| `bot-create-template`               | `dependency-updates` chip prefills name, seeds skill + `template/setup.json` with snapshot digests, paused schedule in zone, native thread + workspace row | ~35-60s          |
| `bot-memory`                        | `MEMORY.md` save/read-back, snapshot digest, second-tab stale-write conflict, reload confirm, revision `Restore`/undo                                      | ~50-80s          |
| `bot-handoff-control`               | Normal thread handed to Bot, `bot_handoffs` outcome + outbox evidence, Workers row, Take over → owner turn → Hand back version transitions                 | ~40-90s          |
| `bot-automations-groups-connectors` | Two Bots, automation create/pause/resume/Run now to completed, group + member + thread + message + Stop run, connector configured → revoked                | ~2-4min          |
| `restart`                           | `bot-create`, full stack replacement on same home, history/binding/message id survive, turn 2 completes on same thread                                     | ~1.5-3min        |

`--real-model` adds real-model latency to every turn (and makes Bot creation's kickoff turn and
automation runs call magpie); allow the default timeouts and expect roughly 1-3 minutes for a
single-turn mode such as `bot-create`.

## Launch: an isolated stack

`vp run dev` runs `node scripts/dev-runner.ts dev`. It has no `--web-port` flag: the backend port
is `13773 + offset` and the web port `5733 + offset`, where `offset` comes from
`T3CODE_PORT_OFFSET`. The script reserves a random offset whose two ports are free on
`127.0.0.1`, then launches the same dev-runner entry with:

```sh
T3CODE_PORT_OFFSET=<offset> T3CODE_DEV_AUTH_TOKEN=<64 hex> \
T3CODE_DEV_ALLOWED_ORIGINS=http://127.0.0.1:<webPort> \
node scripts/dev-runner.ts dev --home-dir /tmp/chaos-verify-<runId> --no-seed --port <serverPort>
```

- `--home-dir` makes that directory the state root: the server keeps `userdata/`, and the Bot
  runtime keeps `bots/userdata/bots.sqlite` plus its Home blobs. `--no-seed` keeps the live
  `~/.t3/userdata/statev2.sqlite` out of the run. Never pass `~/.t3` or `~/.t3/userdata` here.
- `T3CODE_DEV_AUTH_TOKEN` (32+ chars) only works on a web-mode server started with a dev URL,
  which the dev runner sets from `VITE_DEV_SERVER_URL`. Never set `VITE_HTTP_URL` /
  `VITE_WS_URL`: dev is single-origin and Vite proxies `/api`, `/ws`, `/.well-known`.
- The script writes `<home>/userdata/settings.json` before boot. In the default mode:
  `defaultModelSelection` = `devReplay` / `multi-turn`, and every real provider driver switched
  off (Codex pointed at `/usr/bin/false`). That keeps every Bot thread launch on the free replay
  agent.
- Ready means both halves answer: `GET http://127.0.0.1:<webPort>/.well-known/t3/environment`
  returns 200 (through the Vite proxy) and `GET /` returns 200. First boot warms the web
  dependency cache and can take two minutes; `--timeout <seconds>` raises the limit (default 240).
- Read the real ports from the `[dev-runner] ... serverPort=... webPort=...` line, not from your
  assumption: the runner may pick the next free offset.

### `--real-model`: local magpie instead of replay

`--real-model` probes `GET /v1/models` on `http://[::1]:3425` (then `http://127.0.0.1:3425`).
Semantics are fail-closed and visible in the report:

1. If neither answers, the run records a failed check `real-model: magpie gateway reachable on
   [::]:3425`, sets `report.realModel.gateway.failures`, throws before starting the dev stack,
   cleans up its claimed ports/home, and exits `1`. It never silently falls back to Replay (dev).
2. If the gateway answers but does not list `auto/deepseek-v4.1-flash`, the run records
   `real-model: gateway lists magpie/auto/deepseek-v4.1-flash` as failed and exits `1`.
3. On success it writes a temporary Codex home (`<tmpdir>/chaos-verify-codex-*`, removed in
   teardown and reported as `teardown.codexHomeRemoved`) with a `config.toml` whose `[model_providers.magpie]`
   uses `base_url = <gateway>/v1`, `wire_api = "responses"`, `requires_openai_auth = false` (no API
   key; the local gateway needs none), and `<gateway>/v1` works with `/v1/responses`.
4. `settings.json` gets one enabled provider instance `magpie` (`driver: "codex"`, `homePath`
   pointing at that temp Codex home, custom model `auto/deepseek-v4.1-flash`) and
   `defaultModelSelection = { instanceId: "magpie", model: "auto/deepseek-v4.1-flash" }`, which is
   the rendered `magpie/auto/deepseek-v4.1-flash`. The real drivers stay disabled.
5. All other modes/flags behave the same; the same turns now route through magpie. `report.realModel`
   records `enabled`, `instanceId`, `model`, `gateway`, `gatewayUrl`, `codexBinary` and `codexHome`.

For a deterministic unreachable-gateway check, set `MAGPIE_GATEWAY_URL` to a dead endpoint (for
example `http://127.0.0.1:9`); the default remains `[::]:3425`.

### One port pair per run, claimed atomically

Two verification runs on one machine must never drive the same offset. Before probing, the run
creates `<tmpdir>/chaos-verify-port-claims/port-<port>/` with `mkdir`, which is atomic and fails
with `EEXIST` while another run holds it; the claim dir's `owner.json` holds `RUN_ID`, `PID` and
`CLAIMED_AT`. A claim whose owning process is gone is stale and gets taken over, so a run killed
with `SIGKILL` does not wedge the next one. Teardown drops both claims and the claim root once it
is empty; `report.teardown.portClaimsReleased` reports the result.

### `<home>/verify-run.json`: one source of truth

Right after launch (and again after a restart) the run writes `verify-run.json` into the home with
`RUN_ID`, `HOME_DIR`, `ARTIFACTS_DIR`, `SERVER_PORT`, `WEB_PORT`, `ORIGIN`, `AUTH_TOKEN`, `PGID`,
`UPDATED_AT` and `RESUMED_FROM`. That is the whole operational identity of the home: the auth token
the browser uses, the origin the app answers on, and the process group teardown kills. A run that
is given an existing `--home-dir` reads the manifest first and reuses its port pair and token when
they are still free, so a resumed home comes back on its recorded origin with the same credential
instead of shifting to a new offset. The file is written `0600`; never paste its token elsewhere.

### Signing the browser in

The reusable dev token is a full admin credential. Exchange it once per browser context, then
navigate:

```
POST http://127.0.0.1:<webPort>/api/auth/browser-session   { "credential": "<token>" }
```

`browserContext.request` in Playwright shares its cookie jar with the pages, so one call is
enough. Do not open the pairing URL instead: it is single-use and races the app's own reload.

A brand-new home lands on `/welcome` ("Set up your agents"). Click `Start`, or
`Start without an agent` when no agent is ready (that is the state with the real providers off).
Either path is the route the app itself takes; do not seed onboarding state.

## Diagnose before driving

Cheap checks that answer "is this instance worth driving?":

```sh
curl -s http://127.0.0.1:<webPort>/.well-known/t3/environment   # environment id, served via Vite
lsof -nP -iTCP:<webPort> -sTCP:LISTEN -t                        # the listener must be this run
sqlite3 /tmp/chaos-verify-<runId>/bots/userdata/bots.sqlite 'select count(*) from bots'
```

A stack that answers the environment probe but whose page shows a Vite error overlay, or a
`bots.sqlite` with no `bots` / `chats` / `chat_bindings` tables, is not worth driving.

## Driving the Bot UI

Real selectors, in the order a user meets them:

| Step                     | Handle                                                                                                                                                                                                                                                                                                                                     |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Sidebar view switcher    | `role=tablist[name="Sidebar view"]`, tabs `Projects` / `Workers`                                                                                                                                                                                                                                                                           |
| Bot strip + create entry | `[data-testid="bot-top-bar"]`, `[data-testid="bots-create-button"]`, `[data-testid^="bot-chip-"]`                                                                                                                                                                                                                                          |
| Create dialog            | `[data-testid="bot-create-dialog"]`, `#bot-create-name`, `#bot-create-purpose`, `#bot-create-timezone` (in `bot-create-advanced`), `[data-testid="bot-create-submit"]`, `[data-testid="bot-create-error"]`                                                                                                                                 |
| Template picker          | `role=radiogroup[name="Bot templates"]`, `role=radio` chips `[data-testid="bot-create-template-<id>"]`, `[data-testid="bot-create-template-more"]`                                                                                                                                                                                         |
| New Bot                  | `[data-testid^="bot-chip-"]`; creating a Bot navigates straight to its bound home thread                                                                                                                                                                                                                                                   |
| Chat-first thread        | `[data-testid="composer-editor"]` plus `[data-testid="bot-home-panel"]` in the right panel; `[data-testid="bot-chat-open-thread"]` is only a fallback when opening from Bot home                                                                                                                                                           |
| Bot workspace            | `[data-testid="bot-home-settings"]` opens `[data-testid="bot-workspace"]`; tabs `role=tablist[name="Bot settings sections"]`: `General`, `SOUL & Memory`, `Automations`, `Connectors`, `Groups`, `Backup & Import`; back via `bot-workspace-back`                                                                                          |
| Memory & SOUL            | `[data-testid="bot-memory-panel"]`, textarea `[aria-label="MEMORY.md"]` / `[aria-label="SOUL.md"]`, buttons `Save changes` / `Reload` / `Restore`, alert `[data-testid="bot-memory-conflict"]` with `Reload latest`                                                                                                                        |
| Automations              | `[data-testid="bot-automations-panel"]`, labels `Automation title` / `Automation prompt`, preset `[data-testid="bot-automation-schedule-preset-daily"]`, timezone `[data-testid="bot-automation-schedule-timezone"]` inside `bot-automation-schedule-advanced`, rows `[data-testid="bot-automation-<id>"]` with `Pause`/`Resume`/`Run now` |
| Groups                   | `[data-testid="bot-groups-panel"]`, labels `Group name` / `Group description` / `Group thread title` / `Group message text`, member buttons by Bot name, `Create group` / `New thread` / `Send message` / `Stop run`, rows `[data-testid^="bot-group-"]`, `[data-testid="bot-group-messages"]`                                             |
| Connectors               | `[data-testid="bot-connectors-panel"]`, `[data-testid="bot-connector-account-id"]`, `[data-testid="bot-connector-display-name"]` inside `bot-connector-advanced`, `[data-testid="bot-connector-submit"]`, rows `[data-testid="bot-connector-<accountId>"]`                                                                                 |
| Handoff                  | `[data-testid="hand-to-bot-trigger"]` (only on non-Bot threads), `[data-testid="hand-to-bot-dialog"]`, `role=listbox[name="Target Bot"]`, `#handoff-goal`, `[data-testid="handoff-submit"]`                                                                                                                                                |
| Workers                  | `[data-testid="bot-worker-list"]`, `[data-testid="worker-row-<threadId>"]`, buttons `Take over` / `Hand back` / `Open thread`, badge `[data-testid="worker-control-state-<threadId>"]` only while `Taken over`                                                                                                                             |
| Native thread            | `[data-testid="composer-editor"]`, `[data-message-role="assistant"]`, `[data-user-message-bubble]`                                                                                                                                                                                                                                         |
| Confirm dialog           | `role=alertdialog` with `Confirm` button (used by Restore, Reload latest over a dirty draft, Disconnect)                                                                                                                                                                                                                                   |

The Bot dialog re-renders while its template list streams in, so the submit button never looks
"stable" to Playwright. Click it with a short timeout and fall back to `Enter` in
`#bot-create-name`; both are the same form submission.

Every fill is read back before it is used: `fillInputWithReadback` re-fills up to three times until
`inputValue()` equals what was typed, and the prompt in the native composer is read back from the
Tiptap editor before `Enter`. React hydration replacing a field mid-fill is the failure this
catches; without the readback the run submits an empty name and fails much later, at the binding.

After "Open thread", the thread URL is `/<environmentId>/<threadId>` with the thread id
percent-encoded. Compare the decoded path.

### Product invariants

- **Chat-first Orca UI.** Home chat is the primary surface: the Bot chip opens its bound native
  thread directly, the native `composer-editor` is the primary chat input (the Bot UI has no
  composer of its own), and `bot-home-panel` renders beside that thread inside the right panel.
  Workspace settings are a secondary view opened by `bot-home-settings`.
- **No horizontal overflow.** Every captured screen asserts `document.documentElement.scrollWidth`
  and `body.scrollWidth` are at most `window.innerWidth + 1` at the 1440×900 viewport.
- **No developer jargon** (`From bots.now.get`, `Operation → action`, `waiting_chat`) in primary
  UI text.
- **Zero console errors, zero page errors, zero failed requests/WebSocket errors** for the app,
  collected from `console`, `pageerror`, `requestfailed`, `5xx` responses and `socketerror`. A dev
  server restarting under the page (someone else editing the checkout) answers 502/503 on
  `/.well-known/t3/environment` and drops the HMR socket; those are recorded as `stackRestarts`
  and are not product failures. A clean checkout reports none.
- **Multi-state screenshots.** Each flow captures before/after or empty/filled/reverse states:
  e.g. `memory-04-initial-empty` → `memory-05-first-saved` → `memory-07-conflict` →
  `memory-08-undone`; `workspace-05-automations-empty` → `workspace-06-automation-created` →
  `workspace-07-automation-paused` → `workspace-08-automation-run-completed`;
  `workspace-14-connectors-empty` → `workspace-15-connector-configured` →
  `workspace-16-connector-disconnected`; `handoff-05-worker-bot-managed` →
  `handoff-06-taken-over` → `handoff-07-handed-back`.

### A turn is done only when three layers agree

`sendThreadTurn` refuses to call a turn complete until all three hold, because any one of them
alone is fooled by the UI:

1. **Accepted.** The prompt is in the composer, the `[data-user-message-bubble]` row appears, and
   the composer comes back empty — the thread took the draft rather than an optimistic echo.
2. **Persisted.** `statev2.sqlite` has a new `orchestration_v2_projection_messages` row for the
   thread with `role = 'assistant'`, `streaming = 0` and non-empty `payload_json.text`, and the
   thread's latest `orchestration_v2_projection_runs` row is in a terminal status (`completed`,
   `interrupted`, `failed`, `cancelled`, `rolled_back`). This is what the clients re-render from.
3. **Rendered and stable.** The `Stop generation` control is gone, the first twelve letters of the
   persisted reply (the semantic anchor, punctuation and whitespace stripped the way markdown
   rendering strips them) are in the transcript, and the transcript is byte-identical on a second
   read 400 ms later. Placeholder or optimistic text changes between the two reads; a settled
   reply does not.

In `--mode restart` the same predicate gates turn 1, then the reload after the restart, then a
follow-up turn 2 sent into the restarted stack. In `--mode bot-handoff-control` a lighter owner
turn (accepted bubble + persisted settled assistant reply + exactly one bubble for the turn) runs
while the thread is `user_taken_over`.

## Providers: free first, real model on request

`vp run dev` registers **Replay (dev)**, a local ACP agent that streams recorded turns
(`apps/server/scripts/dev-replay-agent.ts`). Its models are the recordings: `showcase`,
`todo-list`, `approval`, `question`, `multi-turn`, `command-output`, `bench-heavy`,
`bench-stream`. It costs nothing, so it is the default for every UI and binding check; the
assertion is that an assistant row arrived, not which recording answered.

Thread launches — including a Bot's first home-chat thread — use the server's default model, not
the composer's. To make that free, write `settings.json` as above and switch the real providers
off. `--real-model` is the explicit opt-in that swaps the default to the local magpie gateway via
a temporary Codex provider instance (see above); it never falls back to replay and cleans up the
temporary Codex home. To verify a different real provider, enable only the provider under test,
pick its cheapest model, and expect a paid turn: say so in the report.

## Evidence contract

A run passes only when all of these hold:

- **Real user path.** Bot created through the dialog, template selected through the template
  radio, native thread opened by clicking the chip/`Open thread`, message typed in the real
  composer, memory edited in the textarea, handoff submitted through the dialog, Workers controls
  clicked through the sidebar, automations/groups/connectors saved through their panels. No RPC
  injection, no direct thread URL guessed for a Bot home chat, no rows inserted by hand.
- **Zero console/page/network errors** plus `stackRestarts` recorded separately, as described
  above.
- **Screenshots** at each checkpoint, saved as PNG in the artifacts dir and listed with byte size
  in `report.screenshots`; every capture also records a `no horizontal overflow` check.
- **SQLite assertions**, read-only, from the same home the server writes:
  `<home>/bots/userdata/bots.sqlite` for the Bot rows (`resolveBotsStateDir` puts `stateDir` under
  `bots/`, so an explicit `--home-dir` yields `bots/userdata`, not `bots/`) and
  `<home>/userdata/statev2.sqlite` for the settled reply and run status.
- **Restart continuation**: `--mode restart` stops the whole stack, starts a second one on the
  same home, signs in again, reloads the same thread URL and proves the message, the assistant
  row and the same `message_id` came back from the server; it then sends turn 2 into the restarted
  stack and only passes once turn 2 clears all three completion layers on that same thread.

Tables the script inspects: `bots`, `chats`, `chat_bindings`, `bot_session_bindings`,
`bot_home_files`, `bot_memory_revisions`, `bot_home_snapshot_state`, `bot_home_snapshot_files`,
`automations`, `bot_automation_runs`, `bot_handoffs`, `bot_thread_control`, `bot_outbox_actions`,
`bot_groups`, `bot_group_members`, `bot_group_threads`, `bot_group_messages`,
`bot_group_turn_state`, `connector_accounts` in `bots.sqlite`;
`orchestration_v2_projection_messages` and `orchestration_v2_projection_runs` in
`statev2.sqlite`. The mode matrix and invariants per flow are in
[references/feature-map.md](references/feature-map.md).

## How to read a failure

1. **stdout `report.json`** — `ok`, `mode`, `realModel`, `checks[]` (each with `ok` and `detail`),
   `error`, `screenshots[]`, `sqlite[]`, `flow`. Every check logs `PASS`/`FAIL name — detail` to
   stderr, so `grep '\\[verify\\]'` gives the quick timeline.
2. **The failing check** — read `detail`: binding failures include `failure_json`, memory checks
   include revision/digest/bytes, handoff checks include status/version numbers, automation checks
   include run status/error fields.
3. **`report.failurePage` and `failure.png`** — URL, title, `viteErrorOverlay` count, first 2000
   chars of `bodyText`, and a screenshot captured at the failure moment.
4. **`<artifacts-dir>/dev-stack.log`** — server/dev-runner log, including any stack restart output
   (also tailed into stderr on failure).
5. **`report.teardown`** — `portsReleased`, `portClaimsReleased`, `tempDirRemoved`,
   `codexHomeRemoved`, `orphanPidsKilled`; a run is only `ok` when ports and port claims released.
   `report.stackRestarts` lists ignored 502/503/HMR restarts (someone editing the checkout); a
   real product failure shows up in `consoleErrors`, `pageErrors` or `networkErrors` instead.

## Teardown

The stack is spawned `detached`, so its whole process group is ours: `SIGTERM` to `-pid`, wait for
both ports to close, `SIGKILL` the group if they do not. Only if a port is still held does the
script fall back to the exact PIDs listening on the two ports this run reserved — never a name
match, never `pkill`. It then verifies the ports are free, releases both port claims (removing
`<tmpdir>/chaos-verify-port-claims` once it is empty), removes the home (Bot Home snapshots are
read-only, so the script widens permissions before the second remove), removes the temporary
`--real-model` Codex home, and keeps the artifacts directory. `SIGINT`/`SIGTERM` on the verifier
run the same cleanup.

A run is only `ok` when `portClaimsReleased` is true as well as `portsReleased`: a claim left behind
makes the next run skip that offset, and a failing teardown must show up in the summary, not in a
puzzling "why is 14002 never used" later.

Artifacts live outside the home on purpose (`$TMPDIR/chaos-verify-web-artifacts/<runId>` by
default) so evidence survives teardown. `--keep-artifacts` also keeps the home for post-mortem
and turns off its removal; `--artifacts-dir <dir>` puts the evidence somewhere durable;
`--home-dir <dir>` runs against a directory you own and never deletes it.

## Gotchas

- **Concurrent checkout edits** restart the dev server (`[dev] Restarting ...`), showing up as 502s
  and a disconnected environment mid-run (a create click can fail with "The selected environment
  is not connected."). Check `report.stackRestarts` before blaming a flow; rerun once the checkout
  is quiet. A run that keeps retrying means the checkout does not currently build.
- **Template files** are `template/setup.json` and `skills/<skill>/SKILL.md`; built-in templates do
  not seed `SOUL.md`. `bot_home_files.sha256` / `.bytes` can be null in this fork; compare
  `bot_home_snapshot_files.sha256` / `.bytes` to `sha256(content)` / UTF-8 length instead.
- **Memory revisions** number globally across Bot Home files, so a fresh blank Bot seeds `SOUL.md`
  at revision 1 and `MEMORY.md`'s first save is revision 2; assert relative advances. Conflict is
  driven with a second browser tab and `Reload latest` over a dirty draft asks for confirmation.
- **Handoff delivery** can remain `pending_delivery` in the isolated stack because the receiving
  side-chat launch reports `missing_capability` and queues `handoff-notify:<id>` in
  `bot_outbox_actions`; the flow accepts that honest status (with the outbox row) instead of
  claiming delivered. The thread control transition is still `bot_managed → user_taken_over →
  bot_managed` with growing `control_version`.
- **Workers row** appears after the Workers view scans visible thread controls; it shows
  `Take over` while Bot-managed, and only renders the `Taken over` badge/`Hand back` button when
  taken over. There is no separate "Bot managed" label.
- **Connectors** without a live transport store `status = 'configured'`, whose UI badge copy is
  `Connected` (not `Paired`); disconnect stores `revoked`, rendered as `Removed`.
- **Automations** render the humanized schedule (`Every day at 9:00 AM · China Time`), not the
  cron/preset label; assert DB `schedule = '0 9 * * *'` plus UI text.
- **Restart / handoff timing** — `restart` boots the stack twice; `bot-handoff-control` runs a
  side-chat handoff notification and an owner turn; allow a couple of minutes each.
- The installed Playwright may not have its pinned Chromium revision. The script launches the
  default first, then the cached `chromium_headless_shell-*` / `chromium-*` builds under
  `~/Library/Caches/ms-playwright` (or `PLAYWRIGHT_BROWSERS_PATH`), and reports which one it used.
- Browser-blocked ports (6000, 6665-6669, 6697, 10080) are skipped; the reserved pair avoids them.
- Never point this at a shared or running dev server; two drivers on one home is how bot bindings
  and thread state get corrupted.
