<p><img src="./assets/prod/logo.svg" width="64" height="64" alt="Chaos" /></p>

# Chaos

Chaos is a personal, trusted-device fork of [T3 Code](https://github.com/pingdotgg/t3code) that adds a persistent Bot runtime to T3 Code's control plane for coding agents.

> **Unofficial fork.** Chaos is **not affiliated with or endorsed by** Ping, T3 Tools, Inc., or the T3 Code project. The upstream source code is MIT licensed (see [LICENSE](./LICENSE), Copyright (c) 2026 T3 Tools Inc.); T3 Code's name, wordmark, logos and application icons remain subject to [TRADEMARK.md](./TRADEMARK.md). Chaos does not resell tokens, is not distributed on the App Store or Google Play, and has no official binary downloads outside artifacts built from this repository.

## What this is

Chaos keeps T3 Code's core control plane (desktop, web and mobile clients, native threads, worktrees, providers, MCP and remote access) and adds a Bot layer ported from Orca: Home chat, `SOUL.md` / `MEMORY.md`, items, waits ("Needs you"), automations, Look Around, Tidy-Up, and cross-machine Bot moves where the Home machine stays the single business authority.

It is built for one person coordinating their own trusted devices, not as a multi-tenant product. Scope, architecture and acceptance rules live in [docs/chaos/architecture.md](./docs/chaos/architecture.md), [docs/chaos/brief.md](./docs/chaos/brief.md), [docs/chaos/execution.md](./docs/chaos/execution.md) and [docs/chaos/parity.md](./docs/chaos/parity.md).

## Fork specifics

### Independent identity and data home

- App name **Chaos**, desktop app id `com.chaoscode.desktop` (dev `com.chaoscode.desktop.dev`), independent data home, boot services and `chaos` CLI.
- Identity and URL schemes: local data, service, CLI, app id and Star-C artwork stay independent. Packaged desktop registers official production `t3code://app` (with legacy `t3code-dev://app` and `chaos-code://` kept for already-installed clients and old links) so live Clerk OAuth/Connect allowlists Google/GitHub sign-in without private secrets; local `vp run dev:desktop` stays `chaos-code-dev://`. If the official T3 Code desktop app is installed alongside Chaos, both claim `t3code://` (and the `t3code-dev://` dev slot), so the OS default handler sends those links to whichever app owns the scheme. The standalone Android APK still uses the official `dev` slot (package `com.t3tools.t3code.dev`, scheme `t3code-dev`), and iOS keeps bundle id `com.chaoscode.mobile`.
- CI builds embed the public `.env.example` Connect identifiers (`T3CODE_CLERK_PUBLISHABLE_KEY`, `T3CODE_CLERK_JWT_TEMPLATE`, `T3CODE_CLERK_CLI_OAUTH_CLIENT_ID`, `T3CODE_RELAY_URL`); official auto-updates, telemetry and upstream triage remain disabled.
- Data home `~/.chaos-code`, resolved in order `CHAOS_CODE_HOME` > `T3CODE_HOME` > `~/.chaos-code` on both server and desktop.
- Independent boot service identities: launchd label `com.chaoscode.service` (`com.chaoscode.service.plist`) and systemd user unit `chaos-code.service`.
- Automatic updates from the official T3 Code release feed are disabled in Chaos.
- Tests and verification scripts must run against throwaway homes and never read or write a live `~/.t3/userdata` or `~/.chaos-code`.

### One-way import from T3 Code

Chaos can copy a snapshot of official T3 Code data (`~/.t3/userdata`, or `CHAOS_CODE_T3_DATA_DIR`) into `~/.chaos-code/userdata`. The packaged desktop app offers this in the first-run `/welcome` wizard, and the same import can be started later from **Settings -> Storage** (`Chaos data & T3 Code compatibility`):

- `statev2.sqlite` and its `-wal` / `-shm` sidecars are cloned into a private temporary directory with APFS `COPYFILE_FICLONE` and a stability check; when cloning cannot settle (for example while a writer is active, or on filesystems without clone support), Chaos falls back to a read-only SQLite `VACUUM INTO` snapshot. The live source is never opened for writing.
- Migration preflight validates the staged database's `recordedMigrations` history against this build's manifest (`checkMigrationHistory`) before attachments are copied, and validates it again before replacing anything in the target folder. Databases with newer, unknown, skipped, or corrupt migration state are refused with a clear error.
- `auth_*` tables and `peer_environment_links` are deleted from the imported copy (`PRAGMA secure_delete = ON`). Imported execution authority is disarmed: scheduled tasks are preserved but paused (`enabled = 0`, `next_run_at = NULL`, running status marked `interrupted`, webhook and pending outcome secrets cleared), and active webhook, workflow trigger/hook, settle-script, and effect-outbox queues are emptied while workflow history, threads, projects, messages, and attachments are kept.
- `environment-id`, `secrets/` and everything outside `attachments`, `settings.json`, `keybindings.json` and `themes` are skipped. The staged snapshot is applied on restart only after verifying `ready.json`, every listed staged entry, and the staged database's `quick_check`.
- Applying a full snapshot replaces `statev2.sqlite`, `attachments`, `themes`, `settings.json`, and `keybindings.json` on restart. Existing state is moved non-destructively into a timestamped `.pre-import-<timestamp>/` backup generation, with consistent read-only `VACUUM INTO` backups at `statev2.sqlite.pre-import-<timestamp>.bak` (and `.pre-import-<timestamp>/bots.sqlite` when a Bot database exists) plus `settings.json.pre-import-<timestamp>.bak`. If any error occurs mid-swap, every moved entry is rolled back in reverse order so the target is left as either the complete old generation or the complete new one. If another live server holds the `server-owner.sqlite` ownership lock, the pending import is refused without touching existing files or deleting the pending folder.
- The original `~/.t3/userdata` is left untouched.

### Standalone Android APK

`APP_VARIANT=chaos` builds a standalone Android app:

- package `com.t3tools.t3code.dev`, application label `Chaos`, scheme `t3code-dev` (iOS bundle id stays `com.chaoscode.mobile`);
- official `dev`-slot Connect is built in via the public `.env.example` identifiers (Clerk publishable key/JWT template and relay URL); `updates.enabled: false` and no Expo project or owner, so it never receives upstream T3 Code OTA updates;
- embedded JS bundle (`assets/index.android.bundle`, CI checks it is larger than 500 KB) so it boots without Metro or an Expo dev server;
- signed with Expo's generated **debug keystore** for sideloading — no release keystore or signing credential is supplied, and it is not a Play Store build.
- native FCM push remains optional and is not enabled by CI.

Status: CI builds the APK and verifies its embedded JS bundle, package name, label and signature (**L4** artifact/bundle verification). Installation and cold boot on a physical Android device (**L5**) have been verified. The APK remains signed with Expo's generated **debug keystore** for sideloading — no release keystore or signing credential is supplied, and it is not a Play Store build.

### CI

[`.github/workflows/chaos-ci.yml`](./.github/workflows/chaos-ci.yml) runs sharded tests (8 server shards, 2 web shards, packages) and builds four unsigned artifacts from change-detected paths:

- Linux server/web bundle (`chaos-server-web-bundle`, Node 26);
- self-contained Linux x64 runtime archive (`chaos-linux-x64-runtime`, `chaos-<version>-linux-x64.tar.gz`): a Node 26 single-executable with the embedded web UI, bundled `libatomic.so.1`, runtime native externals, and `resource-monitor`, smoke-tested in CI;
- macOS x64 DMG + ZIP (`chaos-desktop-mac-x64`, unsigned);
- Windows x64 NSIS installer (`chaos-desktop-win-x64`, unsigned);
- Android standalone APK (`chaos-android-standalone-apk`, debug-signed as described above).

### Local development and verification

```bash
vp install
vp run check            # format, lint, typecheck and Effect rules
vp run check:changed    # scoped check before pushing
```

- `chaos` CLI: the fork's command (the upstream `t3` command renamed) is built from `apps/server` and installed by the desktop app. `chaos` starts the local server and web app, `chaos up` connects remote devices, and `chaos service install` registers the boot service (`com.chaoscode.service` / `chaos-code.service`).
- Branding and identity checks: `node scripts/apply-chaos-branding.mjs` rewrites user-visible T3 copy to Chaos after upstream merges, and `node scripts/check-chaos-identity.mjs` verifies the fork's identity, asset and migration invariants.
- Bot UI flows in a real browser: `node .agents/skills/verify-chaos-web/scripts/verify-chaos-web.mjs --mode smoke` (modes `bot-create`, `bot-create-template`, `bot-memory`, `bot-handoff-control`, `bot-automations-groups-connectors`, `restart`; add `--real-model` to route through the Magpie gateway). See [.agents/skills/verify-chaos-web/SKILL.md](./.agents/skills/verify-chaos-web/SKILL.md).
- Real-model Bot eval: `node scripts/verify-bot-real-model.mjs [--scenarios 1,4,7] [--out report.md]` boots isolated server processes per scenario and asserts SQLite rows, Home files, worktrees and cross-machine delivery. It needs the local Magpie gateway and the `opencode` provider configured.
- Upstream T3 Code user and contributor docs remain under [docs/README.md](./docs/README.md).

## License

The source code in this repository is licensed under the [MIT License](./LICENSE). See [TRADEMARK.md](./TRADEMARK.md) for upstream trademark and fork branding rules.
