---
name: verify-chaos-mobile
description: Verify Chaos Code Mobile Bot UI end-to-end on the already-booted ChaosPixel Android emulator (emulator-5554) with agent-device. Use when proving Mobile Bot flows — Bot strip/create, Bot home/chat, settings/connectors, automations/memory, or groups — against isolated state, capturing 1080×2400 screenshots and a Visual Atlas before cleanup. Also covers Fast Refresh while iterating.
---

# Verify Chaos Code Mobile

Drive the real Chaos Code Mobile app the way a user does, against an isolated backend and
throwaway fixture state, on the already-running `ChaosPixel` Android emulator
(`emulator-5554`). `scripts/mobile-verify-env.mjs` owns the backend, Metro, `adb reverse`
entries, port claims, agent-device session and manifest; nothing here ever reads or writes the
live `~/.t3/userdata` or `~/.chaos-code`.

Feature maps live in [features/README.md](features/README.md). Read the matching map before
driving a feature; use `/maintain-verification-skill` when Mobile changes so the maps and
handles stay accurate.

## Launch

One command launches everything from an empty throwaway state directory to a paired app on
`ChaosPixel`:

```sh
node .agents/skills/verify-chaos-mobile/scripts/mobile-verify-env.mjs start \
  --artifacts-dir /Users/chaos/Development/playground/chaos-code-design/verify-chaos-mobile-proof
```

Default behavior and what `start` does, in order:

1. **Preconditions.** Enforces a strict `ChaosPixel`-only emulator gate (`assertChaosPixelEmulator`):
   the serial MUST start with `emulator-` (physical USB/wireless devices are rejected before any
   device mutation) and `adb -s <serial> emu avd name` MUST return `ChaosPixel` (first non-empty
   line). Confirms the device is booted/online, `vp` and agent-device exist, and
   `com.t3tools.t3code.dev` is installed. If the dev client is missing it runs
   `vp run mobile:install android emulator-5554` (cache hit is seconds; a build can take 5–15
   minutes); `--skip-install` fails closed instead.
2. **Isolation.** Default `--state-dir` is `/tmp/chaos-mobile-verify-<runId>`, default
   `--artifacts-dir` is `/tmp/chaos-mobile-verify-artifacts/<runId>`. Every input/output path
   (`--state-dir`, `--artifacts-dir`, `atlas --dir`/`--out`) is resolved with `realpathSync` on
   existing ancestors and fails closed if it lands inside `~/.t3`, `~/.chaos-code`, tracked repo
   code (`apps/`, `packages/`, `scripts/`, `.git/`), `/`, contains a non-system symlink segment,
   or resolves outside allowed temp/playground roots. `seed-bots-fixture.mjs` likewise rejects
   ANY symlinked directory/database path segment and verifies `userdata/`, `bots/`,
   `bots/userdata/`, `statev2.sqlite`, `bots.sqlite` resolve strictly inside the isolated
   `--base-dir`.
3. **Atomic ports.** Claims a backend port by default probing from `3779` and a Metro port from
   `8081` under `/tmp/chaos-mobile-verify-port-claims/port-<port>/`. `owner.json` is updated
   immediately after spawning backend and Metro to record the persistent spawned service
   `{ pid, pgid, lstart, commandPattern, runId, stateDir }` (never the short-lived start CLI
   launcher). Stale-claim detection verifies the recorded persistent PID + `lstart` is still
   alive before declaring a claim stale; `--port` / `--metro-port` pin exact values and fail if
   busy/claimed.
4. **Migrate, seed, serve.** When `seeded` (`!skip-seed`), boots the backend once
   (`node apps/server/src/bin.ts serve --base-dir <stateDir> --port <port> --host 127.0.0.1`) to
   run migrations, stops it, runs `seed-bots-fixture.mjs --base-dir <stateDir>` while SQLite is
   quiescent, then starts the runtime backend with the same isolated `--base-dir`. `--skip-seed`
   skips migration/seed boot and starts from a fresh empty home; manifest records `seeded: false`
   and `start` verifies the paired empty Home independently (UI past pairing/onboarding plus the
   isolated server's consumed pairing link / connected session and environment id) without
   demanding `Star-C 主理` or seeded Bots. Seeded rows match the schemas from
   `apps/server/.t3/seed-mobile-baseline.mts` / `seed-mobile-sql.mts`: 3 projects, 7 ordinary
   threads, 2 folders, 3 Bots (`Star-C 主理`, `周报助手`, `PR 审校`) with
   Needs-you/Suggestions/In-progress/Archived History data, 3 automations (2 active, 1 paused),
   Telegram `paired` + Lark `configured`, `MEMORY.md`/`SOUL.md` revisions, and 2 group chats
   with 10 messages. Both backend spawns (bootstrap and runtime) and Metro capture their
   start identity right after spawn via `ps -o pid=,ppid=,pgid=,lstart=,command=`.
5. **Metro.** Starts Expo from `apps/mobile` (`APP_VARIANT=development`, `CI=1`,
   `EXPO_NO_METRO_LAZY=1`) on the claimed Metro port with `expo start --dev-client --scheme
   t3code-dev --lan --port <metroPort>`, then waits for `http://127.0.0.1:<metroPort>/status`
   to return `packager-status:running`.
6. **Device transport.** Refuses to clobber another session: inspects
   `adb -s emulator-5554 reverse --list` before each mapping and fails closed if `tcp:<port>` is
   already mapped; adds `adb -s emulator-5554 reverse tcp:<serverPort> tcp:<serverPort>` and
   `tcp:<metroPort> tcp:<metroPort>`, recording each actually-created port in the manifest's
   `createdReversePorts` array immediately. Runs the strict `ChaosPixel` gate again before
   reverse and before `pm clear`. Clears `com.t3tools.t3code.dev` app data (aborts and cleans up
   if `pm clear` exits non-zero or does not print `Success`), grants notifications, and opens
   the dev client:
   `t3code-dev://expo-development-client/?url=<encoded http://127.0.0.1:<metroPort>>&disableOnboarding=1&disableFab=1&disableAutoLaunch=1`
   through `agent-device open com.t3tools.t3code.dev … --platform android --serial emulator-5554
   --session verify-chaos-mobile-<runId>`. `disableFab` / `disableAutoLaunch` keep developer
   chrome out of screenshots and taps; SDK 58 applies them before the app loads.
7. **Pair.** Calls `.agents/skills/test-t3-mobile/scripts/pair-client.sh <serverPort>
   <stateDir> http://127.0.0.1:<serverPort> <agent-device> --platform android --serial
   emulator-5554 --session <session>`. That mints a 15-minute one-time pairing credential and
   opens `t3code-dev://connections/new?pairingUrl=…&autoConnect=1`; the device reaches the
   backend through `adb reverse` on the same loopback origin. `start` waits for the paired Home
   screen (seeded projects/Bots when seeded, empty Home when `--skip-seed`), then prints a JSON
   summary and writes `<state-dir>/verify-mobile-run.json` (`0600`) with `RUN_ID`, `SERIAL`,
   `STATE_DIR`, `ARTIFACTS_DIR`, `SERVER_PORT`, `METRO_PORT`, `SERVER_PID`, `SERVER_PGID`,
   `METRO_PID`, `METRO_PGID`, `serverProcessIdentity`, `metroProcessIdentity`, `seeded`,
   `createdReversePorts`, `ENVIRONMENT_ID`, `STARTED_AT`, `BACKEND_ORIGIN` plus the
   agent-device session and seed summary. All subprocess output/errors pass through
   `redactSecrets` (`token=…`, `credential=…`, `pairingUrl=…`, `Authorization: Bearer …`, 32+
   hex tokens); pairing timeouts report only allowlisted structural diagnostics (`nodeCount`,
   `screenHint`, safe labels), never raw accessibility snapshots. No auth token or pairing
   credential is ever written to the manifest or printed.

**ChaosPixel AVD reuse.** The emulator is shared and already running; this skill never starts,
reboots, wipes or kills it. If the AVD must be booted outside this skill, configure
`kernel.parameters=clearcpuid=waitpkg` and `hw.gpu.mode=swiftshader_indirect` in its AVD config
(and keep software GPU/`-gpu swiftshader_indirect`) so the x86_64 image boots under the host
hypervisor and screenshots render correctly. `start` requires `adb -s emulator-5554 get-state`
= `device` and `getprop sys.boot_completed` = `1`; it aborts with a clear message otherwise.

**Fast Refresh loop.** Keep the run alive while iterating. JS/TS edits under `apps/mobile`
reload through Metro Fast Refresh on the running dev client; no restart is needed for UI copy
or component changes. Native module changes under `apps/mobile/modules` need `vp run mobile:install
android emulator-5554` (or the cache-backed install) and a fresh `agent-device open` of the dev
client URL. If Fast Refresh gets stuck, re-open the dev client URL with the recorded session:

```sh
AGENT="$PWD/scripts/node_modules/agent-device/bin/agent-device.mjs"
node "$AGENT" open com.t3tools.t3code.dev \
  "t3code-dev://expo-development-client/?url=http%3A%2F%2F127.0.0.1%3A<metroPort>&disableOnboarding=1&disableFab=1&disableAutoLaunch=1" \
  --platform android --serial emulator-5554 --session "<AGENT_DEVICE_SESSION>" --no-snapshot
```

## Diagnose

Run the read-only doctor before driving or when a run looks odd. It never starts a server or
modifies the app/emulator; it checks `adb`, `ChaosPixel` online/booted, AVD name,
`com.t3tools.t3code.dev` installed, `emulator`/`ChaosPixel` AVD registration, `vp`, agent-device
executable and device visibility, default port claim state, and the manifest status when
`--state-dir` is given:

```sh
node .agents/skills/verify-chaos-mobile/scripts/mobile-verify-env.mjs doctor \
  --state-dir <state-dir>
```

Output is one `PASS`/`FAIL` line per check and `doctor: N passed, M failed`; exit `0` only when
every check passes. It verifies `emulator-*` and `ChaosPixel` AVD, and with a live manifest it
checks process identities (`lstart`/command), the backend's `/.well-known/t3/environment`,
Metro's `/status`, and `createdReversePorts` in `adb reverse --list`. A stale manifest or dead
process fails and tells you to run `stop --state-dir <dir>`.

## Drive

Use agent-device against the session recorded in the manifest (or `agent-device sessions` /
`AGENT_DEVICE_SESSION=<session>`). Every command can take `--session <session> --json`; after
the initial open, the session already knows the Android target. Prefer `snapshot --json` refs
or stable labels over coordinates; `press`, `fill`, `scroll`, `back`, `swipe` accept `--settle`
and return the UI diff. Grounded handles from `apps/mobile/src/features/bots/`:

| Screen / behavior      | Useful handles (labels/ids/testIDs)                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Home + Bot strip       | Visible `BOTS`, `New bot`, folder pills `All`, `核心团队`, `发布`, chips like `Star-C 主理, 2 need you` / `周报助手` / `PR 审校, 2 need you`; info buttons `Open bot workspace for <name>` (may require horizontal `swipe` on the strip); `Chat view` tabs `Threads` / `Group chats`; lower tabs `Chats`, `Pulls`, `Usage`, `Settings`                                                                                                                                                          |
| Bot create             | `New bot` → `Bot name` input (placeholder `e.g. Release helper`), `Purpose`, `Change avatar`, `Advanced`, `Create bot`; template tab `Templates`, `Search templates`, template rows accessible by name, CTA `Use template` / `Use <name> template`, preview testID `bot-template-preview`                                                                                                                                                                                                       |
| Bot home               | Header `Bot`, `More actions` (`Pause Bot` / `Resume Bot`), `Open home chat` (state `Ready`/`Not ready`), `Chat options` → `Archived History` / `Reset Home`, sections `Needs you`, `Suggestions` (`Start`/`Dismiss`), `In progress` (`Add item`, status labels `Working`/`Needs you`/`Waiting`), `Waiting`, `Recent reports` (`Open <title>, Worker · Reported`), `Chats & group chats` (`New side chat`, `Open group chat <name>`), `Manage` rows `Connectors` and `Bot settings`              |
| Bot settings directory | `Bot settings` screen rows: `General`, `Folders & pinning`, `Machine`, `Memory & SOUL`, `Automations`, `Connectors`, `Group chats`, `Backup & Templates`, `Advanced`                                                                                                                                                                                                                                                                                                                            |
| General / profile      | `#`/labels `Name`, `Purpose`, mascot radio `Chaos · Star-C` and material/shape/glaze labels, `Save changes`; after save `Changes saved.`                                                                                                                                                                                                                                                                                                                                                        |
| Memory & SOUL          | Chips `MEMORY.md` / `SOUL.md`, multiline editors `MEMORY.md content` / `SOUL.md content`, buttons `Save MEMORY.md` / `Save SOUL.md`, `Reload`, `Revision N`, revision rows `vN · Saved` + `Undo`, pending writes section                                                                                                                                                                                                                                                                        |
| Automations            | `Automations` page: `New automation`, editor labels `Automation title`, `Automation prompt`, schedule preset chips, time zone, `Create automation` / `Save automation`, rows with status `Active`/`Paused` and buttons `Pause`/`Resume`/`Run now`/`Edit`/`Delete`, history toggle `Show run history`/`Hide run history`                                                                                                                                                                         |
| Connectors             | `Connectors` page/card: `All apps`, `Add app`, `Search apps`, local app cards accessible labels `Telegram`/`Lark`/`Slack`/`Discord` (testID `bot-connector-app-<platform>`), existing account testID `bot-connector-<accountId>` with `Disconnect`, setup fields `Connector account ID` etc., `Connect`, `Use QR setup`                                                                                                                                                                         |
| Groups                 | From Home `Group chats` tab or Bot settings `Group chats`: directory `New group chat`, rooms `Open group chat <name>` (testID `bot-group-room-<id>`); new-room sheet `Group chat name`, bot option labels `<name>, <machine>`, `Create group chat` / `Start topic`; room `Manage room`, topic chips, message testID `bot-group-message-<id>`, composer placeholder `Message the group chat`, send button (label from send presentation e.g. `Send`) and `Stop replies` while replies are active |

Typical commands:

```sh
AGENT="$PWD/scripts/node_modules/agent-device/bin/agent-device.mjs"
SESSION="verify-chaos-mobile-<runId>"   # from the manifest
node "$AGENT" snapshot --session "$SESSION" --json
node "$AGENT" swipe 950 610 250 610 --session "$SESSION" --json
node "$AGENT" press 'label="Open bot workspace for Star-C 主理"' --session "$SESSION" --settle --json
node "$AGENT" press 'label="Open home chat"' --session "$SESSION" --settle --json
node "$AGENT" scroll down --session "$SESSION" --settle --json
node "$AGENT" press 'label="Bot settings"' --session "$SESSION" --settle --json
node "$AGENT" press 'label="Memory & SOUL"' --session "$SESSION" --settle --json
node "$AGENT" back --session "$SESSION" --settle --json
node "$AGENT" fill 'label="Bot name"' "Release helper" --session "$SESSION" --settle --json
node "$AGENT" screenshot "$ARTIFACTS/02-bot-home.png" --session "$SESSION" --json
```

Handy selectors: exact `label="..."`, `id=<testID>`, `text="..."`, `role=button`; inspect the
full tree with `snapshot --json` when a label is not in the visible viewport. Horizontal
`swipe` the Bot strip to reveal an off-screen info button; `scroll down --settle` before
pressing `Bot settings` (the Manage rows are below the fold). If a ref is stale after a
mutation, take a new `snapshot` or use the label selector. Remember Chinese labels are UTF-8
and must be shell-quoted.

## Evidence

Capture proof from real user paths — no SQLite mutation or internal setter to make a screen
pass. Proof standard for a flow:

- **Screenshots** in `--artifacts-dir` as non-empty `1080×2400` PNGs (e.g. `01-home.png`,
  `02-bot-home.png`, `03-home-chat.png`, `04-bot-settings.png`, `05-memory-soul.png`); take
  before/after or multiple states, not just one final frame.
- **UI hierarchy dump** captured with `snapshot --json` (save as `ui-dump.json` and a readable
  `ui-dump.txt` summary if useful) showing the labels/refs you drove.
- **SQLite assertions** read-only against the same isolated run:
  `sqlite3 <state-dir>/bots/userdata/bots.sqlite` (counts/rows for `bots`, `items`, `waits`,
  `automations`, `connector_accounts`, `bot_groups`, `bot_group_messages`, `bot_home_files`,
  `bot_memory_revisions`, `bot_chat_history_segments`, etc.) and
  `<state-dir>/userdata/statev2.sqlite` (`projection_projects`, `projection_threads`,
  `projection_thread_messages`). Save the transcript to `sqlite-check.txt` and a structured
  summary to `report.json` with head SHA, run id, ports, screenshots (width/height/bytes),
  checks and SQLite counts.
- **Visual Atlas** — generate the standalone responsive dark/light gallery after capturing
  PNGs:

  ```sh
  node .agents/skills/verify-chaos-mobile/scripts/mobile-verify-env.mjs atlas \
    --dir <artifacts-dir> \
    --out <artifacts-dir>/index.html \
    --title "Chaos Code Mobile · verify-chaos-mobile proof"
  ```

  It scans PNGs in `--dir` (default output `<dir>/index.html`) and lists each screenshot at
  phone proportions with filename, dimensions, byte size and a dark/light viewer toggle.

- **Teardown survival.** Proof lives outside the throwaway state dir. After `stop`, re-check
  that every PNG, `ui-dump.*`, `sqlite-check.txt`, `report.json` and `index.html` still exists,
  and report any flow that could not be reached (with the attempted command and unmet
  precondition) rather than weakening it.

## Cleanup

```sh
node .agents/skills/verify-chaos-mobile/scripts/mobile-verify-env.mjs stop \
  --state-dir <state-dir>
```

`--state-dir` (or `--manifest <path>`) is **required**; `stop` never auto-selects another run's
newest manifest and fails closed with a usage error if omitted. `stop` reads
`verify-mobile-run.json` and:

1. Closes only the recorded agent-device session (without `--shutdown`).
2. Before sending ANY signal to a PID or `-pgid`, re-queries
   `ps -o pid=,pgid=,lstart=,command= -p <pid>` and requires the recorded `lstart` verbatim,
   the expected backend/Metro command pattern, and that the command never matches
   `qemu`/`emulator`/`ChaosPixel`. For group kills it also verifies every PGID member belongs
   to the spawned service tree (no emulator/qemu/unrelated process). If ownership cannot be
   positively verified it **refuses to send any signal** and reports the unverified PID cleanly.
   `SIGTERM`, then `SIGKILL` after a grace period, goes only to the verified recorded groups.
3. Verifies the manifest owns from `createdReversePorts` (must be subset of its own
   server/metro ports), passes the strict `ChaosPixel` emulator gate, then removes only those
   recorded reverse entries and confirms they are absent. It never calls `reverse --remove-all`.
4. Releases the two port claims (owner-checked by persisted `runId`) under
   `/tmp/chaos-mobile-verify-port-claims/`.
5. Removes `--state-dir` only if this run created it and neither the manifest nor `stop` has
   `--keep-state`; a pre-existing state dir is preserved.
6. **Never stops `ChaosPixel`** and **never deletes `--artifacts-dir`**. It prints a JSON
   summary including `portsReleased`, `portClaimsReleased`, `reverseClean`, `emulatorOnline`,
   `stateDirRemoved`, `artifactsIntact`, `artifactFiles` and exits `0` only when teardown and
   those checks pass. A failed start also performs this teardown for whatever it spawned
   (refusing signals for any unverified process).

## Helpers

Both helpers are executable (`chmod +x`) Node scripts:

```sh
# Inspect readiness without launching anything
node .agents/skills/verify-chaos-mobile/scripts/mobile-verify-env.mjs doctor [--serial emulator-5554] [--state-dir <dir>]

# Launch isolated backend + seed (unless --skip-seed) + Metro + adb reverse + dev client + pairing
# Serial must be emulator-* with AVD ChaosPixel; physical devices are refused.
node .agents/skills/verify-chaos-mobile/scripts/mobile-verify-env.mjs start \
  [--serial emulator-5554] [--state-dir <dir>] [--artifacts-dir <dir>] \
  [--port <n>] [--metro-port <n>] [--skip-seed] [--skip-install] [--keep-state] [--timeout <sec>]

# Identity-verified teardown; --state-dir or --manifest is required; preserves emulator and artifacts
node .agents/skills/verify-chaos-mobile/scripts/mobile-verify-env.mjs stop \
  (--state-dir <dir> | --manifest <path>) [--keep-state]

# Standalone HTML gallery of PNGs
node .agents/skills/verify-chaos-mobile/scripts/mobile-verify-env.mjs atlas \
  --dir <artifacts-dir> [--out <html-path>] [--title <title>]

# Deterministic fixture seeder (run only while the backend on --base-dir is stopped)
node .agents/skills/verify-chaos-mobile/scripts/seed-bots-fixture.mjs --base-dir <isolated-base-dir>
```

`seed-bots-fixture.mjs` fails closed (exit `1`) if `--base-dir` is missing, does not exist, is
a symlink, resolves inside `~/.t3`, `~/.t3/userdata`, `~/.chaos-code`,
`/Users/chaos/Development/chaos-code` or `/`, has any symlinked path segment, or if any target
(`userdata/`, `bots/`, `bots/userdata/`, `statev2.sqlite`, `bots.sqlite`, existing parent dirs)
resolves outside the isolated `--base-dir`; it also fails if a server is running on that base
directory. It preserves unrelated rows and replaces only its deterministic fixture IDs, writing
`statev2.sqlite` projects/threads and `bots.sqlite` Bot/Home/automation/group/connector/
chat-history rows, then prints a JSON summary of counts and DB paths on stdout.
