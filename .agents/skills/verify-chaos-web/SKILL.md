---
name: verify-chaos-web
description: Verify Chaos Code's Bot UI and its end-to-end backend flows in a real browser. Use when proving a Bot change (create, home chat, native thread binding, memory, handoff, automations, groups, connectors) works in the running app, before handing back a Stage 1-4 deliverable, or when asked to "verify chaos web", "check the Bot UI end-to-end", or to capture evidence for a Bot flow.
---

# Verify Chaos Code web

Drive the real app the way a user does: launch an isolated `vp run dev`, open it in headless
Chromium with a real browser session, click through the Bot UI, then assert the rows the flow
writes into that instance's own `bots.sqlite` and the reply the orchestrator persisted in its
`statev2.sqlite`. Everything here runs against a throwaway T3 home under `/tmp`;
`~/.t3/userdata` is never read by the dev server this skill starts.

`scripts/verify-chaos-web.mjs` does all of it. Run it first; fall back to the manual steps in this
file when a mode does not cover the flow you are changing.

```sh
node .agents/skills/verify-chaos-web/scripts/verify-chaos-web.mjs --mode smoke
node .agents/skills/verify-chaos-web/scripts/verify-chaos-web.mjs --mode bot-create
node .agents/skills/verify-chaos-web/scripts/verify-chaos-web.mjs --mode restart
```

Exit `0` means every check passed and teardown released both ports. The JSON summary on stdout
was also written to `<artifacts-dir>/report.json`; logs (including the whole dev-stack output) go
to stderr and `<artifacts-dir>/dev-stack.log`.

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
- The script also writes `<home>/userdata/settings.json` before boot: `defaultModelSelection` =
  `devReplay` / `multi-turn`, and every real provider driver switched off (Codex pointed at
  `/usr/bin/false`). That is what keeps a Bot thread launch on the free replay agent.
- Ready means both halves answer: `GET http://127.0.0.1:<webPort>/.well-known/t3/environment`
  returns 200 (through the Vite proxy) and `GET /` returns 200. First boot warms the web
  dependency cache and can take two minutes; `--timeout <seconds>` raises the limit (default 240).
- Read the real ports from the `[dev-runner] ... serverPort=... webPort=...` line, not from your
  assumption: the runner may pick the next free offset.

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

| Step                       | Handle                                                                                                                                                                       |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sidebar view switcher      | `role=tablist[name="Sidebar view"]`, tabs `Projects` / `Workers`                                                                                                             |
| Bot strip + create entry   | `[data-testid="bot-top-bar"]`, `[data-testid="bots-create-button"]`                                                                                                          |
| Create dialog              | `[data-testid="bot-create-dialog"]`, `#bot-create-name`, `#bot-create-timezone`, `#bot-create-goal`, `[data-testid="bot-create-submit"]`, `[data-testid="bot-create-error"]` |
| The new Bot                | `[data-testid^="bot-chip-"]` (one per Bot)                                                                                                                                   |
| Bot workspace              | `[data-testid="bot-workspace"]`; tabs Home, Items & needs, Memory & SOUL, Automations & connectors, Groups, Machine & data                                                   |
| Home chat -> native thread | `[data-testid="bot-chat-open-thread"]` (the Bot UI deliberately has no composer of its own)                                                                                  |
| Native thread              | `[data-testid="composer-editor"]`, `[data-message-role="assistant"]`, `[data-user-message-bubble]`                                                                           |

The Bot dialog re-renders while its template list streams in, so the submit button never looks
"stable" to Playwright. Click it with a short timeout and fall back to `Enter` in
`#bot-create-name`; both are the same form submission.

Every fill is read back before it is used: `fillInputWithReadback` re-fills up to three times until
`inputValue()` equals what was typed, and the prompt in the native composer is read back from the
Tiptap editor before `Enter`. React hydration replacing a field mid-fill is the failure this
catches; without the readback the run submits an empty name and fails much later, at the binding.

After "Open thread", the thread URL is `/<environmentId>/<threadId>` with the thread id
percent-encoded. Compare the decoded path.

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
follow-up turn 2 sent into the restarted stack.

## Providers: free first

`vp run dev` registers **Replay (dev)**, a local ACP agent that streams recorded turns
(`apps/server/scripts/dev-replay-agent.ts`). Its models are the recordings: `showcase`,
`todo-list`, `approval`, `question`, `multi-turn`, `command-output`, `bench-heavy`,
`bench-stream`. It costs nothing, so use it for every UI and binding check; the assertion is that
an assistant row arrived, not which recording answered.

Thread launches — including a Bot's first home-chat thread — use the server's default model, not
the composer's. To make that free, write `settings.json` as above and switch the real providers
off. To verify real provider behavior, enable only the provider under test, pick its cheapest
model, and expect a paid turn: say so in the report.

## Evidence contract

A run passes only when all of these hold:

- **Real user path.** Bot created through the dialog, native thread opened by clicking
  `bot-chat-open-thread`, message typed in the real composer. No RPC injection, no direct thread
  URL, no rows inserted by hand.
- **Zero console errors, zero page errors, zero failed requests/WebSocket errors** for the app,
  collected from `console`, `pageerror`, `requestfailed`, `5xx` responses and `socketerror`.
  A dev server restarting under the page (someone else editing the checkout) answers 502/503 on
  `/.well-known/t3/environment` and drops the HMR socket; those are recorded as `stackRestarts`
  and are not product failures. A clean checkout reports none.
- **Screenshots** at each checkpoint, saved as PNG in the artifacts dir and listed with byte size
  in `report.screenshots`.
- **SQLite assertions**, read-only, from the same home the server writes:
  `<home>/bots/userdata/bots.sqlite` for the Bot rows (`resolveBotsStateDir` puts `stateDir` under
  `bots/`, so an explicit `--home-dir` yields `bots/userdata`, not `bots/`) and
  `<home>/userdata/statev2.sqlite` for the settled reply and run status.
- **Restart continuation**: `--mode restart` stops the whole stack, starts a second one on the
  same home, signs in again, reloads the same thread URL and proves the message, the assistant
  row and the same `message_id` came back from the server; it then sends turn 2 into the restarted
  stack and only passes once turn 2 clears all three completion layers on that same thread.

Tables the script inspects: `bots`, `chats`, `chat_bindings`, `bot_session_bindings`,
`bot_home_files`, `bot_thread_control`, `bot_outbox_actions`, `bot_automation_runs` in
`bots.sqlite`; `orchestration_v2_projection_messages` and `orchestration_v2_projection_runs` in
`statev2.sqlite`. The mode matrix and the invariants per flow are in
[references/feature-map.md](references/feature-map.md).

## Teardown

The stack is spawned `detached`, so its whole process group is ours: `SIGTERM` to `-pid`, wait for
both ports to close, `SIGKILL` the group if they do not. Only if a port is still held does the
script fall back to the exact PIDs listening on the two ports this run reserved — never a name
match, never `pkill`. It then verifies the ports are free, releases both port claims (removing
`<tmpdir>/chaos-verify-port-claims` once it is empty), removes the home (Bot Home snapshots are
read-only, so the script widens permissions before the second remove), and keeps the artifacts
directory. `SIGINT`/`SIGTERM` on the verifier run the same cleanup.

A run is only `ok` when `portClaimsReleased` is true as well as `portsReleased`: a claim left behind
makes the next run skip that offset, and a failing teardown must show up in the summary, not in a
puzzling "why is 14002 never used" later.

Artifacts live outside the home on purpose (`$TMPDIR/chaos-verify-web-artifacts/<runId>` by
default) so evidence survives teardown. `--keep-artifacts` also keeps the home for post-mortem
and turns off its removal; `--artifacts-dir <dir>` puts the evidence somewhere durable;
`--home-dir <dir>` runs against a directory you own and never deletes it.

## Gotchas

- The main checkout may be edited by another agent while you verify. Source edits restart the dev
  server (`[dev] Restarting ...`), which shows up as a 502 during load and one boot retry. A run
  that keeps retrying means the checkout does not currently build.
- The installed Playwright may not have its pinned Chromium revision. The script launches the
  default first, then the cached `chromium_headless_shell-*` / `chromium-*` builds under
  `~/Library/Caches/ms-playwright` (or `PLAYWRIGHT_BROWSERS_PATH`), and reports which one it used.
- Browser-blocked ports (6000, 6665-6669, 6697, 10080) are skipped; the reserved pair avoids them.
- `--mode bot-create` and `--mode restart` need a few minutes: bot creation launches a real native
  thread, and `restart` boots the stack twice.
- Never point this at a shared or running dev server; two drivers on one home is how bot bindings
  and thread state get corrupted.
