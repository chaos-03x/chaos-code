# CLI reference (`chaos`)

The `chaos` command runs and manages Chaos servers, background services, remote access, threads, workflows, and diagnostics. Run `chaos --help` or `chaos <command> --help` for full flags.

See [Install Chaos](./install.md#command-line) for installation (`curl -fsSL https://raw.githubusercontent.com/chaos-03x/chaos-code/main/scripts/install.sh | sh`, `irm https://raw.githubusercontent.com/chaos-03x/chaos-code/main/scripts/install.ps1 | iex`).

## Running and connecting

| Command                  | Description                                                                                                                      |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `chaos [path]` / `chaos start` | Start a foreground server and open the web app (optionally in a project directory).                                              |
| `chaos serve`               | Start the server without opening a browser (`--lan`, `--tailscale-serve`, `--host`, `--port`, `--base-dir`).                     |
| `chaos app [path]`          | Open a directory as a project/thread in the running desktop app.                                                                 |
| `chaos up`                  | Interactive setup for remote access (Chaos Connect and/or LAN) plus background service (`--connect`, `--lan`, `--no-lan`, `--yes`). |
| `chaos connect`             | Manage Chaos Connect (`chaos connect`, `--for <email>`, `request`, `status`, `login`, `logout`, `link`, `unlink`).                     |
| `chaos status`              | Show how other devices can reach this host (`--json`).                                                                           |
| `chaos pair`                | Generate a one-time pairing URL / QR code (`--tailscale`, `--scope <scope>`).                                                    |

## Background service and updates

| Command               | Description                                                                                                                                         |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `chaos service`          | Manage the background service (`install`, `status`, `restart`, `uninstall`, `protect [--undo]`). See [Background service](./background-service.md). |
| `chaos update [version]` | Update `chaos` and the service (`--channel nightly`, `--allow-downgrade`, `--yes`).                                                                    |
| `chaos install`          | Install this version as the `chaos` command. To install the background service, run `chaos service install`.                                              |
| `chaos uninstall`        | Remove the launcher, background service, and downloaded versions (keeps `~/.chaos-code/userdata` and `service.env`).                                        |

## Threads, projects, and workflows

| Command       | Description                                                                                                                                                                                                                                                 |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `chaos thread`   | Script threads on the host (`start`, `send`, `show`, `configure`, `settle`, `unsettle`, `list`; supports `--wait`, `--json`, `--worktree`, `--local`, `--provider`, `--model`, `--option`). See [Host scripts](./outside-agents.md#host-scripts-chaos-thread). |
| `chaos project`  | Manage projects on the host (e.g. `chaos project add <path> --track <folder>`).                                                                                                                                                                                |
| `chaos workflow` | Start and steer durable workflows (`start`, `list`, `show`, `resume`, `cancel`, `questions`, `signal`, `withdraw`, `hooks`, `store`). See [Workflows](./workflows.md).                                                                                      |

## Environments, auth, themes, and policy

| Command          | Description                                                                                                                                                                           |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `chaos environment` | Name this environment on every device (`chaos environment name "Big Box"`, `--reset`), or link peer environments (`link <addr> --pairing-code <code> --access <mode>`, `--from <file>`). |
| `chaos auth`        | Manage pairing codes, sessions, and Chaos Connect device approvals (`pairing create`, `session list/revoke/issue`, `connect-device list/approve/revoke`).                                |
| `chaos theme`       | Manage server-published themes (`set <id>`, `clear`, `show`). See [Appearance](./appearance.md#environment-themes).                                                                   |
| `chaos policy`      | Validate, inspect, sign, and generate MDM/GPO templates for [managed policies](./managed-policy.md) (`check`, `show`, `settings`, `templates`, `sign`).                               |

## Diagnostics and maintenance

| Command            | Description                                                                                                |
| ------------------ | ---------------------------------------------------------------------------------------------------------- |
| `chaos doctor`        | Inspect database size and reclaim disk space (`--dry-run`, `--fix`); names a settings file it cannot read. |
| `chaos browser setup` | One-time Linux host setup (AppArmor sandbox profile, libraries, fonts) for the headless preview browser.   |
| `chaos browser open`  | Open a URL in the thread's built-in browser or the default browser; Linux terminals use it as `BROWSER`.   |
| `chaos trace summary` | Summarize local server trace latency and errors (`--since 30m`, `--limit 50`).                             |
| `chaos triage`        | Launch Claude Code, Codex, or Antigravity in your terminal with the Chaos triage playbook.                    |
| `chaos feedback`      | Send or inspect agent feedback reports (`list [--json]`, `--kind`, `--subject`, `--expected`, `--actual`). |
