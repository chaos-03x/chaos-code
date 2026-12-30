# Bot settings and connectors

Bot settings is the per-Bot directory (`Bot` / `Work` / `Maintenance`) and its pages use strict
one-layer `ListSection`s with borderless `ListInputRow`s, inline auto-save marks (no Save
buttons), and native bottom sheets (including the Model Picker Sheet). Connectors shows only
connected apps in a flat section, with `+ Add app` opening the catalog sheet and flattened IM
setup wizards.

## Sub-features

- `settings-directory` — `Bot settings` grouped into Bot (`General`, `Organization`, `Machine`),
  Work (`Memory & SOUL`, `Automations`, `Connectors`, `Group chats`) and Maintenance
  (`Backup & Templates`, `Advanced`) rows with descriptions.
- `general-profile` — `General` page `Profile` one-layer `ListSection`: `Avatar` row (opens
  `Change avatar` sheet), borderless `ListInputRow`s for `Name`, `Custom emoji`, `Purpose`;
  per-field auto-save with inline marks (`Saving…`, `Saved`, `Not saved · Try again`) and no
  `Save changes` buttons. Conflict notice `Version conflict` + `Reload latest`.
- `general-model-defaults` — `Model defaults` `ListSection` with `Bot default model`
  (`Server default`) and `Worker default model` (`Inherit current Bot run`) rows. Tapping a row
  opens the native bottom `Model picker` Sheet (`ListChoiceRow`s, `Clear selection`, `Done`);
  selection saves automatically with an inline mark.
- `organization` — `Organization` page (formerly Folders & pinning) with `Pin this bot`, folder
  choices (`No folder`, existing folders), `New folder` (`New folder name`, `Create`),
  `Manage folders` (`Rename` / `Delete`).
- `machine` — `Machine` page with `Run on` row opening the `Run on` bottom sheet (`Current
  machine`, `Online` / `Offline`), quiet `Home: <machine>` footer, and a collapsed `Advanced`
  row (`Show` / `Hide`) that reveals diagnostics only when opened.
- `connectors-overview` — `Connectors` page: flat `Connected` `ListSection` (connected-only;
  `N` trailing count), account rows (`<name>`, description `<Platform> · <Status> · …`),
  enable switch (`Enable <name>`), trailing `More actions for <name>` menu (`Edit`,
  `Disconnect`), and `Add app` action. Status mapping: DB `paired` → `Connected`, DB
  `configured` → `Configured`, `revoked`/`disconnected` are hidden.
- `connectors-catalog` — `+ Add app` opens the native bottom `Add app` sheet (`bot-app-catalog`)
  with `Search apps`, category chips, chat connector rows (`Telegram`, `Lark`,
  `Slack Socket Mode`, `Discord Gateway` with `Connected` / `Not connected` detail), `MCP apps`
  rows, and `Custom`.
- `connectors-im-setup` — flattened IM setup wizard in a bottom sheet titled with the app name.
  Telegram uses `Step 1 of 3 · Create your Telegram bot`, `I have the token`, `Step 2 of 3 ·
  Connection token` (`Account ID` / `Connector account ID`, `Bot token` / `Telegram bot
  token`, `Advanced` disclosure, `Connect`); Lark uses `Choose Feishu or Lark`,
  `Show QR code`, `Set up manually`, and manual `Credentials` (`Account ID` / `Connector
  account ID`, `Lark App ID`, `Lark App secret`, `Connect`); Slack Socket Mode and Discord
  Gateway show setup steps + `Credentials` (`Account ID`, tokens, `Connect`).
- `connectors-disconnect` — `Disconnect` opens a confirmation dialog (`Disconnect <name>?`)
  and removes the account row after confirmation.

## How to get to it (user POV)

- From a Bot's main chat, tap the `Bot settings` gear in `ThreadHeader` (one tap); or from
  Bot Home tap its header gear.
- On `Bot settings`, choose `General` to edit profile and model defaults, `Organization` to
  organize Bots, `Machine` to choose where it runs, `Connectors` to manage apps, or
  `Group chats` to browse rooms.
- On `General`, edit Name / Custom emoji / Purpose inline (auto-save marks confirm each write)
  and tap `Bot default model` or `Worker default model` to open the bottom Model Picker Sheet.
- On `Connectors`, tap `+ Add app` (`Add app`) to open the catalog sheet, then pick a chat app
  to open its flattened setup sheet; tap the trailing `⋯` on a connected row for Edit /
  Disconnect.

## Driving it with agent-device

Preconditions:

- Healthy paired run with seeded fixtures; `doctor --state-dir <state-dir>` exits `0`.
- `Star-C 主理` owns the seeded accounts: Telegram `Chaos 发布通知` (`paired`) and Lark
  `飞书发布群` (`configured`).
- The app is on the `Star-C 主理` main chat (Entry A) or Bot Home; the agent-device session is
  recorded in the manifest.

- **Open settings directory.** From the thread press the `Bot settings` gear. Run
  `node "$AGENT" press 'label="Bot settings"' --session "$SESSION" --settle --json`. Labels
  include `Bot settings`, `Bot` (`General`, `Organization`, `Machine`), `Work` (`Memory & SOUL`,
  `Automations`, `Connectors`, `Group chats`), and `Maintenance` (`Backup & Templates`,
  `Advanced`).
- **Inspect General and auto-save.** Press `General`. Run
  `node "$AGENT" press 'label="General"' --session "$SESSION" --settle --json`. Labels include
  `Profile`, `Avatar`, `Name`, `Custom emoji`, `Purpose`, `Model defaults`, `Bot default model`,
  `Worker default model`. The form is a single-layer `ListSection` with borderless input rows
  and **no** `Save changes` button. Edit Purpose, press Return/dismiss keyboard, and observe
  the inline `Saving…` → `Saved` mark; verify persisted value via reload/SQLite (`bot_home_files`
  for SOUL/purpose).
- **Open the native Model Picker Sheet.** Press `Bot default model`. Run
  `node "$AGENT" press 'label="Bot default model"' --session "$SESSION" --settle --json`. A
  bottom sheet titled `Model picker` appears with the `Bot default model` section, choice rows
  (`Server default`, provider/model choices), `Clear selection`, and `Done`; no inline menu list
  in the page itself. Capture it and close with `Done` or `back --settle`.
- **Inspect Organization and Machine.** Back to the directory and press each row. Run
  `node "$AGENT" back --session "$SESSION" --settle --json`,
  `node "$AGENT" press 'label="Organization"' --session "$SESSION" --settle --json` (labels
  `Pinning`, `Pin this bot`, `Folder`, `No folder`, `核心团队`, `发布`, `Manage folders`,
  `New folder`), back, then press `Machine`. Labels include `Run on`, quiet footer
  `Home: Not recorded yet` (or `Home: <machine>` once recorded), and collapsed `Advanced`
  (`Show`). Capture `10-bot-settings-machine.png`.
- **Open Connectors.** Back to the directory, press `Connectors`. Run
  `node "$AGENT" back --session "$SESSION" --settle --json` and
  `node "$AGENT" press 'label="Connectors"' --session "$SESSION" --settle --json`. The page shows
  a connected-only flat `Connected` section with account rows `Chaos 发布通知` (description
  `Telegram · Connected · …`) and `飞书发布群` (`Lark · Configured · …`), plus `Add app`.
- **Open the Add app catalog sheet.** Press `Add app`. Run
  `node "$AGENT" press 'label="Add app"' --session "$SESSION" --settle --json`. The bottom
  `Add app` sheet shows `Search apps`, category chips, and chat connector rows `Telegram`,
  `Lark`, `Slack Socket Mode`, `Discord Gateway` with `1 connected` / `Not connected` details,
  plus `MCP apps` and `Custom`. Capture `08b-bot-connector-catalog.png`.
- **Open a flattened IM setup sheet.** Press `Telegram` (or `Lark`) in the catalog. Run
  `node "$AGENT" press 'label="Telegram, Chat with your Bot from Telegram., 1 connected"' --session "$SESSION" --settle --json`.
  The bottom sheet titled `Telegram` shows the flattened wizard: `Step 1 of 3 · Create your
  Telegram bot`, `Open @BotFather`, `I have the token`; pressing `I have the token` reveals
  `Step 2 of 3 · Connection token` with `Account ID`, `Bot token`, `Advanced` disclosure, and
  `Connect` below. Capture `08c-bot-connector-im-setup.png` and (optionally) the Step 2
  credentials view; close without editing. Manage an existing account from the `Connected`
  row's switch or trailing `⋯` menu.
- **Proof.** Capture `06-bot-settings-directory.png`, `07-bot-settings-general-model.png`,
  `07b-bot-model-picker-sheet.png`, `08-bot-settings-connectors.png`,
  `08b-bot-connector-catalog.png`, `08c-bot-connector-im-setup.png`,
  `10-bot-settings-machine.png` with `screenshot`; save snapshots as UI dumps; verify
  `connector_accounts` rows in `bots.sqlite` (`platform`, `display_name`, `status`).
  Regenerate the Visual Atlas.

## Gotchas

- Labels repeat across screens: `Connectors` is both a Bot settings row and the page title;
  `General`, `Machine` and `Connectors` likewise. Re-snapshot and press the visible ref/label
  for the current screen; after navigation the old label may linger until settle completes.
- Settings forms are strict one-layer `ListSection`s with borderless `ListInputRow`s: there is
  no card-inside-card nesting and no per-section `Save changes` button. Saves happen on field
  blur/submit or picker close and show an inline `Saved` / `Saving…` / `Not saved · Try again`
  mark. Wait for the mark or persisted value instead of looking for `Changes saved.`.
- The model picker is a native bottom Sheet titled `Model picker` opened from the
  `Bot default model` / `Worker default model` rows. It uses `ListChoiceRow`s; select `Done` or
  press back to close. It is not a menu/inline list on the General page.
- Connector status copy is derived, not raw DB text: DB `paired` → UI `Connected`, DB
  `configured` → UI `Configured`. `configured` still offers the enable switch and Disconnect.
- The Connectors page lists only connected accounts; unconnected apps live in the `Add app`
  catalog sheet (`+ Add app` row). The catalog is a bottom `Sheet`, not an inline page section.
- Connector setup is a flattened bottom sheet titled with the app (`Telegram`, `Lark`, …) with
  wizard steps/`Credentials` sections inside; there is no separate `All apps` page except the
  MCP variable setup back row. Close via back chevron; dirty drafts prompt
  `Discard unsaved connector setup?` / `Discard`.
- `Disconnect` opens a confirmation dialog (`Disconnect <name>?`) and removes the row from the
  connected list; do not confirm it in a read-only evidence run unless testing disconnect.
- `Organization` replaced the old `Folders & pinning` directory label; folder management lives
  under `Manage folders`. `Advanced` on the Machine page is collapsed and shows diagnostics
  only after pressing it.
