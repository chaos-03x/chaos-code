# Bot settings and connectors

Bot settings is the directory of per-Bot configuration pages, and Connectors manages the chat
apps a Bot can use (Telegram, Lark, Slack, Discord) plus MCP app catalog entries. Users can
edit a Bot's profile, inspect its folders/machine, and connect or disconnect accounts.

## Sub-features

- `settings-directory` — `Bot settings` screen grouped into Bot (`General`, `Folders &
  pinning`, `Machine`), Work (`Memory & SOUL`, `Automations`, `Connectors`, `Group chats`) and
  Maintenance (`Backup & Templates`, `Advanced`) rows with descriptions.
- `general-profile` — `General` page `Profile` card: `Name`, mascot radio `Chaos · Star-C` and
  material/shape/glaze choices, `Purpose`, `Save changes`; inline saved/conflict notices
  (`Changes saved.`, `Version conflict`, `Reload latest`); model-defaults editor below.
- `folders-pinning` — `Folders & pinning` page with `Pin this bot`, folder chips (`No folder`,
  existing folders), `New folder` (`New folder name`, `Create`), `Rename`/`Delete`.
- `machine` — `Machine` page `Run on` with environment rows and `Switch`.
- `connectors-overview` — `Connectors` page: `Connectors` card, `Add app` catalog with `Search
  apps` and category chips, chat connectors (`Telegram`, `Lark`, `Slack`, `Discord`) showing
  account summaries and `Not connected` / `N connected`.
- `connectors-account` — platform setup view (`All apps` back link, account cards with
  `displayName`, `<Platform> · <Status>`, `Disconnect`, setup form fields, `Connect`,
  `Use QR setup`/`Set up manually`, `Advanced connector options`).
- `connectors-status-mapping` — DB `paired` renders `Connected`; DB `configured` renders
  `Configured`; `revoked` disappears from the connected list; `Disconnect` asks for
  confirmation and drops the account row.

## How to get to it (user POV)

- Open any Bot's workspace (`Open bot workspace for <name>`), scroll to `Manage`, and tap
  `Bot settings`.
- From Bot Home's `Manage` section tap `Connectors` to jump straight to the Connectors page.
- On `Bot settings`, choose `General` to edit profile, `Folders & pinning` to organize Bots,
  `Machine` to choose where it runs, `Connectors` to manage apps, or `Group chats` to browse
  rooms.
- On Connectors, tap a chat connector card (`Telegram`, `Lark`) to open its account list and
  add-account form; tap `All apps` to return to the catalog.

## Driving it with agent-device

Preconditions:

- Healthy paired run with seeded fixtures; `doctor --state-dir <state-dir>` exits `0`.
- `Star-C 主理` owns the seeded accounts: Telegram `Chaos 发布通知` (`paired`) and Lark
  `飞书发布群` (`configured`).
- The app is on Bot Home for `Star-C 主理` and the agent-device session is recorded in the
  manifest.

- **Open settings directory.** Scroll to `Manage` and press `Bot settings`. Run `node "$AGENT" scroll down --session "$SESSION" --settle --json` twice, then `node "$AGENT" press 'label="Bot settings"' --session "$SESSION" --settle --json`. Labels include `Bot settings`, `General`, `Folders & pinning`, `Machine`, `Memory & SOUL`, `Automations`, `Connectors`, `Group chats`, `Backup & Templates`, `Advanced`.
- **Edit General profile.** Press `General`, change the purpose, and save. Run `node "$AGENT" press 'label="General"' --session "$SESSION" --settle --json`, `node "$AGENT" fill 'label="Purpose"' "Keeps mobile releases moving" --session "$SESSION" --settle --json`, `node "$AGENT" press 'label="Save changes"' --session "$SESSION" --settle --json`. The screen shows `Changes saved.` and the Bot row updates; verify with `sqlite3 <state-dir>/bots/userdata/bots.sqlite "select name from bots where bot_id='bot-seed-star'"` (purpose is stored in `purpose/soul` Home files per implementation; assert the visible save notice and reload persistence).
- **Inspect Folders & pinning and Machine.** Back to the directory and press each row. Run `node "$AGENT" back --session "$SESSION" --settle --json`, `node "$AGENT" press 'label="Folders & pinning"' --session "$SESSION" --settle --json` (labels include `核心团队`, `发布`, `No folder`, `Pin this bot`, `New folder`), back, then press `Machine` (labels include `Run on`, `Current machine` and environment name).
- **Open Connectors catalog.** Back to the directory, press `Connectors`. Run `node "$AGENT" back --session "$SESSION" --settle --json` and `node "$AGENT" press 'label="Connectors"' --session "$SESSION" --settle --json`. The page shows `Connectors`, `Add app`, `Search apps`, and chat connector cards `Telegram`, `Lark`, `Slack`, `Discord`; the Telegram card shows account summary `Chaos 发布通知 · Connected` and one connected; Lark shows `飞书发布群 · Configured`.
- **Inspect the Telegram account.** Press `Telegram`. Run `node "$AGENT" press 'label="Telegram"' --session "$SESSION" --settle --json`. The setup view shows `All apps`, `Telegram`, `Chaos 发布通知`, `Telegram · Connected`, `Disconnect`, `Connector account ID`, `Telegram bot token`, `Advanced connector options`, `Connect`. Use `All apps` to return.
- **Inspect the Lark account.** Press `Lark`. Run `node "$AGENT" press 'label="Lark"' --session "$SESSION" --settle --json`. The view shows `飞书发布群`, `Lark · Configured`, `Disconnect`, and `Use QR setup` / manual fields (`Connector account ID`, `Lark App ID`, `Lark App secret`, `Lark connection` options, `Advanced connector options`, `Connect`). Pressing `All apps` returns to the catalog.
- **Proof.** Capture `04-bot-settings.png`, `04-connectors.png`, `04-connector-telegram.png` with `screenshot`; save the directory/catalog snapshots as the UI dump; verify `connector_accounts` rows in `bots.sqlite` (`platform`, `display_name`, `status`). Regenerate the Visual Atlas.

## Gotchas

- Labels repeat across screens: `Connectors` is both a Bot settings directory row and the card
  title inside the page; `General` and `Memory & SOUL` likewise. Always re-snapshot and press
  the visible ref/label for the current screen; after navigation the old label may still exist
  in the previous screen's tree until settle completes.
- Connector status copy is derived, not raw DB text: DB `paired` → UI `Connected`, DB
  `configured` → UI `Configured` (this is the Lark "pending transport" state; there is no
  literal `Paired` or `Pending` badge). `configured` still offers `Disconnect`.
- `Disconnect` opens a confirmation dialog and revokes/deletes the row from the connected list;
  do not press it in a read-only evidence run unless testing disconnect.
- Connector `Add app` is a catalog inside the page, not a modal dialog on mobile. Pressing a
  chat connector card (`Telegram`/`Lark`) switches the page to setup mode; `All apps` returns.
- Connector forms have an `Advanced connector options` disclosure and dirty-draft guards. If
  you type into a field and leave, a confirmation sheet may appear (`Your unsaved connector
  setup will be lost.` / `Discard`); avoid editing fields unless the flow needs it.
- `General` saves on button press (`Save changes`), unlike the web General page's auto-save.
  Wait for the `Changes saved.` notice or the field's persisted value; the save can be
  disabled while unchanged.
- Some rows (Backup & Templates, Advanced) require scrolling on long lists; if a label is not
  found, `scroll down --settle` or use `snapshot --json` to inspect the current viewport first.
