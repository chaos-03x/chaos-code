#!/usr/bin/env node
/**
 * Deterministic fixture seeder for `verify-chaos-mobile`.
 * Targets only an isolated `--base-dir` migrated by a prior server boot; refuses live dirs.
 * Stop any server on the base directory before running to avoid SQLite write races.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";

const SCRIPT_DIR = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const REPO = NodePath.resolve(SCRIPT_DIR, "../../../..");
const HOME = NodeOS.homedir();
const LIVE_T3 = NodePath.join(HOME, ".t3");
const LIVE_CHAOS = NodePath.join(HOME, ".chaos-code");
const FORBIDDEN_ROOTS = [
  LIVE_T3,
  NodePath.join(LIVE_T3, "userdata"),
  LIVE_CHAOS,
  REPO,
  "/Users/chaos/Development/chaos-code",
  ...["apps", "packages", "scripts", ".git"].flatMap((dir) => [
    NodePath.join(REPO, dir),
    NodePath.join("/Users/chaos/Development/chaos-code", dir),
  ]),
];
// macOS exposes /tmp, /var and /etc as top-level aliases into /private.
const SYSTEM_PATH_ALIASES = new Set(["/tmp", "/var", "/etc"]);

const FIXTURE_BOTS = ["bot-seed-star", "bot-seed-weekly", "bot-seed-pr"];
const FIXTURE_CHATS = ["chat-seed-star-home", "chat-seed-weekly-home", "chat-seed-pr-home"];
const FIXTURE_ITEMS = [
  "item-seed-star-working",
  "item-seed-star-needs",
  "item-seed-star-waiting",
  "item-seed-star-done",
  "item-seed-pr-needs",
  "item-seed-pr-working",
  "item-seed-weekly-planned",
];
const FIXTURE_GROUPS = ["seed-group-main", "seed-group-weekly"];
const FIXTURE_FOLDERS = ["folder-seed-core", "folder-seed-release"];
const FIXTURE_THREADS = [
  "thread-seed-star-home",
  "thread-seed-weekly-home",
  "thread-seed-pr-home",
  "thread-seed-ordinary-1",
  "thread-seed-ordinary-2",
  "thread-seed-ordinary-3",
  "thread-seed-ordinary-4",
];

function fail(message) {
  NodeProcess.stderr.write(`[seed-bots-fixture] ERROR ${message}\n`);
  NodeProcess.exit(1);
}

function parseArgs(argv) {
  const options = { baseDir: null, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--base-dir") options.baseDir = argv[++index] ?? null;
    else if (arg.startsWith("--base-dir=")) options.baseDir = arg.slice("--base-dir=".length);
    else if (arg === "--help" || arg === "-h") options.help = true;
    else fail(`Unknown argument: ${arg}`);
  }
  return options;
}

function resolveReal(target) {
  try {
    return NodeFS.realpathSync.native(target);
  } catch {
    return null;
  }
}

function realPathBestEffort(target) {
  const absolute = NodePath.resolve(target);
  let current = absolute;
  const tail = [];
  while (true) {
    if (NodeFS.existsSync(current)) {
      const realBase = resolveReal(current) ?? current;
      return tail.length === 0 ? realBase : NodePath.join(realBase, ...tail);
    }
    const parent = NodePath.dirname(current);
    if (parent === current) return absolute;
    tail.unshift(NodePath.basename(current));
    current = parent;
  }
}

function lstatOrNull(target) {
  try {
    return NodeFS.lstatSync(target);
  } catch {
    return null;
  }
}

function isInside(candidate, parent) {
  const relative = NodePath.relative(parent, candidate);
  return relative === "" || (!relative.startsWith("..") && !NodePath.isAbsolute(relative));
}

function forbiddenRoots() {
  const roots = [];
  for (const root of FORBIDDEN_ROOTS) {
    roots.push(NodePath.resolve(root));
    const real = resolveReal(root);
    if (real !== null) roots.push(real);
    else roots.push(realPathBestEffort(root));
  }
  return [...new Set(roots)];
}

function assertNotForbidden(target, label) {
  for (const forbidden of forbiddenRoots()) {
    if (isInside(target, forbidden)) {
      fail(
        `Refusing to touch live or tracked repo state: ${label}=${target} resolves inside ${forbidden}. Use an isolated --base-dir under /tmp.`,
      );
    }
  }
}

function assertNoSymlinkSegments(target, label) {
  const absolute = NodePath.resolve(target);
  const root = NodePath.parse(absolute).root;
  let current = root;
  for (const segment of absolute.slice(root.length).split(NodePath.sep).filter(Boolean)) {
    current = NodePath.join(current, segment);
    const stat = lstatOrNull(current);
    if (!stat) continue;
    if (!stat.isSymbolicLink()) continue;
    if (SYSTEM_PATH_ALIASES.has(current)) {
      const real = resolveReal(current);
      if (real === `/private${current}`) continue;
    }
    fail(
      `Refusing symlinked path segment for ${label}: ${current} -> ${resolveReal(current) ?? "unknown"}. Use real directories, never symlinks.`,
    );
  }
}

function assertPathInsideBase(target, baseDir, label, options = {}) {
  const absolute = NodePath.resolve(target);
  const lexicalInside = absolute !== baseDir && isInside(absolute, baseDir);
  if (options.allowRoot ? absolute !== baseDir : !lexicalInside) {
    if (absolute !== baseDir || !options.allowRoot) {
      fail(`Refusing ${label}=${absolute}: path escapes isolated base directory ${baseDir}.`);
    }
  }
  assertNoSymlinkSegments(absolute, label);
  const existingStat = lstatOrNull(absolute);
  if (existingStat?.isSymbolicLink()) {
    fail(`Refusing symlinked ${label}: ${absolute}.`);
  }
  const resolved = resolveReal(absolute);
  const bestEffort = resolved ?? realPathBestEffort(absolute);
  if (resolved !== null) {
    if (!options.allowRoot && (resolved === baseDir || !isInside(resolved, baseDir))) {
      fail(`Refusing ${label}=${absolute}: resolves outside isolated base directory ${baseDir}.`);
    }
    if (options.allowRoot && resolved !== baseDir) {
      fail(`Refusing ${label}=${absolute}: must resolve to ${baseDir}, found ${resolved}.`);
    }
    assertNotForbidden(resolved, label);
  }
  if (bestEffort !== baseDir && !isInside(bestEffort, baseDir)) {
    fail(`Refusing ${label}=${absolute}: resolves outside isolated base directory ${baseDir}.`);
  }
  assertNotForbidden(bestEffort, label);
  if (options.kind === "dir" && existingStat && !existingStat.isDirectory()) {
    fail(`Expected ${label} to be a directory: ${absolute}`);
  }
  if (options.kind === "file" && existingStat && !existingStat.isFile()) {
    fail(`Expected ${label} to be a regular file: ${absolute}`);
  }
  return absolute;
}

function assertSafeBaseDir(raw) {
  if (!raw || raw.trim().length === 0) fail("--base-dir is required.");
  const resolved = NodePath.resolve(raw);
  const root = NodePath.parse(resolved).root;
  if (resolved === root) fail("Refusing to seed the filesystem root.");
  const existingStat = lstatOrNull(resolved);
  if (!existingStat) fail(`Base directory does not exist: ${resolved}`);
  if (existingStat.isSymbolicLink()) {
    fail(`Refusing symlinked --base-dir: ${resolved}. Use a real isolated directory under /tmp.`);
  }
  if (!existingStat.isDirectory()) fail(`--base-dir is not a directory: ${resolved}`);
  assertNoSymlinkSegments(resolved, "--base-dir");
  const real = resolveReal(resolved);
  if (real === null) fail(`Base directory does not exist: ${resolved}`);
  if (real === NodePath.parse(real).root) fail("Refusing to seed the filesystem root.");
  if (real !== resolved) {
    assertNoSymlinkSegments(real, "--base-dir");
  }
  assertNotForbidden(resolved, "--base-dir");
  assertNotForbidden(real, "--base-dir");
  // Re-run the canonical path through the same guard so a symlinked parent (e.g. /tmp alias)
  // can never redirect outside the isolated directory.
  assertPathInsideBase(real, real, "--base-dir", { allowRoot: true });
  return real;
}

function assertSafeChildPath(baseDir, relative, label, options = {}) {
  const target = NodePath.join(baseDir, ...relative.split("/"));
  return assertPathInsideBase(target, baseDir, label, options);
}

function assertSafeFixtureLayout(baseDir) {
  assertSafeChildPath(baseDir, "userdata", "userdata", { kind: "dir" });
  assertSafeChildPath(baseDir, "bots", "bots", { kind: "dir" });
  assertSafeChildPath(baseDir, "bots/userdata", "bots/userdata", { kind: "dir" });
  assertSafeChildPath(baseDir, "userdata/statev2.sqlite", "statev2.sqlite", { kind: "file" });
  assertSafeChildPath(baseDir, "bots/userdata/bots.sqlite", "bots.sqlite", { kind: "file" });
  assertSafeChildPath(baseDir, "userdata/environment-id", "environment-id", { kind: "file" });
  assertSafeChildPath(baseDir, "userdata/server-runtime.json", "server-runtime.json", {
    kind: "file",
  });
  for (const sidecar of [
    "userdata/statev2.sqlite-wal",
    "userdata/statev2.sqlite-shm",
    "bots/userdata/bots.sqlite-wal",
    "bots/userdata/bots.sqlite-shm",
  ]) {
    assertSafeChildPath(baseDir, sidecar, sidecar, { kind: "file" });
  }
}

function ensureSafeDirInsideBase(baseDir, relativeParts) {
  let current = baseDir;
  for (const part of relativeParts) {
    current = NodePath.join(current, part);
    const stat = lstatOrNull(current);
    if (stat?.isSymbolicLink()) {
      fail(`Refusing symlinked directory while seeding: ${current}.`);
    }
    if (stat && !stat.isDirectory()) {
      fail(`Expected directory while seeding: ${current}`);
    }
    if (!stat) {
      NodeFS.mkdirSync(current);
    }
    assertPathInsideBase(current, baseDir, `seeded directory ${relativeParts.join("/")}`, {
      kind: "dir",
    });
  }
  return current;
}

function writeSafeFileInsideBase(baseDir, target, content, label) {
  const absolute = NodePath.resolve(target);
  assertPathInsideBase(absolute, baseDir, label, { kind: "file" });
  const stat = lstatOrNull(absolute);
  if (stat?.isSymbolicLink()) fail(`Refusing symlinked ${label}: ${absolute}.`);
  if (stat && !stat.isFile()) fail(`Expected regular file for ${label}: ${absolute}`);
  NodeFS.writeFileSync(absolute, content);
}

function assertServerStopped(baseDir) {
  const runtimeFile = NodePath.join(baseDir, "userdata", "server-runtime.json");
  if (!NodeFS.existsSync(runtimeFile)) return;
  let runtime;
  try {
    runtime = JSON.parse(NodeFS.readFileSync(runtimeFile, "utf8"));
  } catch {
    return;
  }
  const pid = Number(runtime?.pid);
  if (!Number.isInteger(pid) || pid <= 1) return;
  try {
    NodeProcess.kill(pid, 0);
    fail(
      `A Chaos server appears to be running for this base directory (pid ${pid}). Stop it before seeding SQLite.`,
    );
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "EPERM") {
      fail(
        `A Chaos server appears to be running for this base directory (pid ${pid}). Stop it before seeding SQLite.`,
      );
    }
  }
}

const sha256 = (text) => NodeCrypto.createHash("sha256").update(text).digest("hex");
const byteLength = (text) => Buffer.byteLength(text, "utf8");

function insertRow(db, table, row) {
  const columns = Object.keys(row);
  const placeholders = columns.map(() => "?").join(", ");
  db.prepare(
    `INSERT OR REPLACE INTO ${table} (${columns.join(", ")}) VALUES (${placeholders})`,
  ).run(...columns.map((column) => row[column]));
}

function deleteWhereIn(db, table, column, values) {
  if (values.length === 0) return;
  const placeholders = values.map(() => "?").join(", ");
  db.prepare(`DELETE FROM ${table} WHERE ${column} IN (${placeholders})`).run(...values);
}

const STAR_SOUL_1 = `# Star-C 主理
我负责协调团队、跟踪发布节奏，并把重要进展整理成清晰的结论。

## How I work
- 先查看当前项目看板和等待事项，再决定谁适合接手。
- 需要时把代码工作交给 worker，并在 Bot Home 汇报结果。

## Never
- 不覆盖未确认的发布决定。
`;

const STAR_SOUL_2 = `# Star-C 主理
我负责统筹移动端的发布节奏、跨 Bot 协作与风险升级。

## How I work
- 每天早上先检查项目看板与自动化运行结果。
- 把明确的实现任务交给 worker，并让 PR 审校复核风险。
- 重要决定前先向 owner 确认。

## Never
- 不覆盖未确认的发布决定。
- 不在没有证据时宣称完成。
`;

const STAR_MEMORY_1 = `# MEMORY
- 移动端基线改造负责人：Chaos。
- 发布窗口：每周三 18:00（Asia/Shanghai）。
- 设计验收目录：playground/chaos-code-design/ui-overhaul。
- PR 审校偏好：先列风险，再列建议。
- 常用构建命令：vp run mobile:install android。
`;

const STAR_MEMORY_2 = `${STAR_MEMORY_1}- 当前阶段：Wave 2 移动端基线截图与体验复盘。
`;

const WEEKLY_SOUL_1 = `# 周报助手
我负责把一周的发布、风险和待办整理成简洁、可转发的周报。

## How I work
- 每周五汇总项目动态、已完成事项和下周风险。
- 遇到阻塞时，明确写出需要 owner 做的一个决定。

## Never
- 不把猜测写进周报。
`;

const WEEKLY_SOUL_2 = `# 周报助手
我负责整理每周发布摘要、风险与下周计划，让团队用三分钟读完。

## How I work
- 先收集各项目的完成项和阻塞项，再按“进展 / 风险 / 下周”组织内容。
- 遇到需要确认的事项，只保留一个最关键的问题。

## Never
- 不把猜测写进周报。
- 不遗漏正在等待决定的事项。
`;

const WEEKLY_MEMORY = `# MEMORY
- 周报发送时间：周五 17:30。
- 主要读者：产品、设计、移动端开发。
- 偏好：先结论，再细节，控制在 300 字内。
`;

const PR_SOUL = `# PR 审校
我负责在代码合并前识别行为回归、数据风险与测试缺口。

## How I work
- 先列阻塞风险，再给可操作建议。
- 重要变更要求带上验证步骤与回滚路径。

## Never
- 不在未阅读变更时批准 PR。
`;

const PR_MEMORY = `# MEMORY
- 重点检查目录：apps/desktop、apps/mobile。
- PR #482 关注点：ElectronSafeStorage 迁移与缓存失效重试。
- 风险输出格式：严重度 / 场景 / 建议。
`;

const STAR_PROJECT_NOTES = `# 项目笔记
- Chaos Code：移动端 Bot UI 与桌面端共享契约。
- React Demo：用于验证跨项目绑定。
`;

const PR_REVIEW_CHECKLIST = `# PR 审校清单
- 检查迁移兼容性与回滚。
- 检查缓存失效重试路径。
- 确认测试覆盖关键场景。
`;

const PENDING_MEMORY_CONTENT = `# MEMORY
- 移动端基线改造负责人：Chaos。
- 发布窗口：每周三 18:00（Asia/Shanghai）。
- 当前阶段：Wave 2 移动端基线截图与体验复盘。
- 待确认：发布评审时间尚未确定。
`;

function seedStateV2(dbPath, baseDir, now) {
  const db = new NodeSqlite.DatabaseSync(dbPath, { timeout: 10_000 });
  const iso = (offsetMs = 0) => new Date(now + offsetMs).toISOString();
  const minutesAgo = (minutes) => iso(-minutes * 60_000);
  try {
    db.exec("BEGIN IMMEDIATE");
    db.exec("PRAGMA foreign_keys = OFF");
    deleteWhereIn(db, "projection_thread_messages", "thread_id", FIXTURE_THREADS);
    deleteWhereIn(db, "projection_thread_sessions", "thread_id", FIXTURE_THREADS);
    deleteWhereIn(db, "projection_threads", "thread_id", FIXTURE_THREADS);

    const projects = [
      {
        id: "proj-chaos-code",
        title: "Chaos Code",
        directory: "chaos-code",
        minutesAgo: 5,
      },
      {
        id: "proj-react-demo",
        title: "React Demo",
        directory: "react-demo",
        minutesAgo: 60,
      },
      {
        id: "proj-ops-notes",
        title: "Ops Notes",
        directory: "ops-notes",
        minutesAgo: 120,
      },
    ];
    const workspaceRoots = new Map();
    for (const [index, project] of projects.entries()) {
      const workspaceRoot = ensureSafeDirInsideBase(baseDir, ["workspace", project.directory]);
      writeSafeFileInsideBase(
        baseDir,
        NodePath.join(workspaceRoot, "README.md"),
        `# ${project.title}\n\nSeeded workspace for verify-chaos-mobile.\n`,
        `workspace/${project.directory}/README.md`,
      );
      workspaceRoots.set(project.id, workspaceRoot);
      insertRow(db, "projection_projects", {
        project_id: project.id,
        title: project.title,
        workspace_root: workspaceRoot,
        scripts_json: "[]",
        created_at: iso(-index * 86_400_000 - 30 * 86_400_000),
        updated_at: minutesAgo(project.minutesAgo),
        deleted_at: null,
        default_model_selection_json: JSON.stringify({ instanceId: "codex", model: "gpt-5.4" }),
      });
    }

    const threads = [
      {
        id: "thread-seed-star-home",
        projectId: "proj-chaos-code",
        title: "Star-C 主理 · 移动端基线",
        branch: "feat/mobile-baseline",
        minutesAgo: 4,
        request: "整理这一轮移动端基线改版的要点。",
        response:
          "已整理：Bot Home、群聊、设置分区和底部 Sheet 的验收清单已同步，下一步补齐截图与 SQLite 证据。",
      },
      {
        id: "thread-seed-weekly-home",
        projectId: "proj-ops-notes",
        title: "周报助手 · 本周发布摘要",
        branch: "docs/weekly-digest",
        minutesAgo: 18,
        request: "把这周的发布进展整理成一页周报。",
        response: "本周完成移动端 Bot UI 基线，风险是发布评审时间尚未确认，下周一前给出结论。",
      },
      {
        id: "thread-seed-pr-home",
        projectId: "proj-chaos-code",
        title: "PR 审校 · PR #482 风险复核",
        branch: "review/pr-482",
        minutesAgo: 26,
        request: "复核 PR #482 的缓存失效重试和降级路径。",
        response: "阻塞项：解密失败被降级路径吞掉；建议补充失败重试测试并明确回滚路径。",
      },
      {
        id: "thread-seed-ordinary-1",
        projectId: "proj-chaos-code",
        title: "整理 Android 基线截图文档",
        branch: "feat/mobile-baseline-docs",
        minutesAgo: 42,
        request: "把 ChaosPixel 上的基线截图整理成可审阅文档。",
        response: "已列出 Bot Home、群聊、设置分区与底部 Sheet 的截图清单。",
      },
      {
        id: "thread-seed-ordinary-2",
        projectId: "proj-chaos-code",
        title: "审查 PR #482 缓存失效重试",
        branch: "review/pr-482-cache-retry",
        minutesAgo: 65,
        request: "检查缓存失效后的重试逻辑与 ElectronSafeStorage 迁移。",
        response: "发现一处降级路径会吞掉解密失败，需要 owner 确认是否阻塞合并。",
      },
      {
        id: "thread-seed-ordinary-3",
        projectId: "proj-react-demo",
        title: "把 Suspense 过渡调顺",
        branch: "perf/suspense-transitions",
        minutesAgo: 95,
        request: "排查嵌套 Suspense 过渡里的掉帧。",
        response: "已定位两处重复挂载，调整后过渡帧率保持稳定。",
      },
      {
        id: "thread-seed-ordinary-4",
        projectId: "proj-ops-notes",
        title: "整理本周发布会记录",
        branch: "notes/release-log",
        minutesAgo: 140,
        request: "汇总本周发布会的决定和待办。",
        response: "已按决定、负责人和截止日期整理完毕。",
      },
    ];

    const modelSelection = JSON.stringify({ instanceId: "codex", model: "gpt-5.4" });
    for (const thread of threads) {
      const workspaceRoot = workspaceRoots.get(thread.projectId);
      const turnId = `${thread.id}-turn`;
      const updatedAt = minutesAgo(thread.minutesAgo);
      const createdAt = minutesAgo(thread.minutesAgo + 90);
      insertRow(db, "projection_threads", {
        thread_id: thread.id,
        project_id: thread.projectId,
        title: thread.title,
        model_selection_json: modelSelection,
        runtime_mode: "full-access",
        interaction_mode: "default",
        branch: thread.branch,
        worktree_path: workspaceRoot,
        latest_turn_id: turnId,
        latest_user_message_at: minutesAgo(thread.minutesAgo + 2),
        pending_approval_count: 0,
        pending_user_input_count: 0,
        has_actionable_proposed_plan: 0,
        created_at: createdAt,
        updated_at: updatedAt,
        archived_at: null,
        deleted_at: null,
        settled_override: null,
        settled_at: null,
        snoozed_until: null,
        snoozed_at: null,
      });
      insertRow(db, "projection_thread_sessions", {
        thread_id: thread.id,
        status: "ready",
        provider_name: "Codex",
        provider_instance_id: "codex",
        provider_session_id: null,
        provider_thread_id: null,
        runtime_mode: "full-access",
        active_turn_id: null,
        last_error: null,
        updated_at: updatedAt,
      });
      insertRow(db, "projection_thread_messages", {
        message_id: `${thread.id}-request`,
        thread_id: thread.id,
        turn_id: turnId,
        role: "user",
        text: thread.request,
        is_streaming: 0,
        attachments_json: null,
        created_at: minutesAgo(thread.minutesAgo + 2),
        updated_at: minutesAgo(thread.minutesAgo + 2),
      });
      insertRow(db, "projection_thread_messages", {
        message_id: `${thread.id}-answer`,
        thread_id: thread.id,
        turn_id: turnId,
        role: "assistant",
        text: thread.response,
        is_streaming: 0,
        attachments_json: null,
        created_at: updatedAt,
        updated_at: updatedAt,
      });
    }
    db.exec("COMMIT");
    return { projects: projects.length, threads: threads.length };
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {}
    throw error;
  } finally {
    db.close();
  }
}

function seedBots(dbPath, baseDir, envId, now) {
  const db = new NodeSqlite.DatabaseSync(dbPath, { timeout: 10_000 });
  const iso = (offsetMs = 0) => new Date(now + offsetMs).toISOString();
  const minutesAgo = (minutes) => iso(-minutes * 60_000);
  try {
    db.exec("BEGIN IMMEDIATE");
    db.exec("PRAGMA foreign_keys = OFF");

    // Remove only fixture-owned rows so a rerun is idempotent without touching unrelated data.
    for (const [table, column] of [
      ["bot_home_file_write_intents", "bot_id"],
      ["bot_home_snapshot_files", "bot_id"],
      ["bot_home_snapshot_state", "bot_id"],
      ["bot_memory_revisions", "bot_id"],
      ["bot_home_files", "bot_id"],
      ["bot_proactive_settings", "bot_id"],
      ["bot_look_around_state", "bot_id"],
      ["bot_automation_bot_pauses", "bot_id"],
      ["bot_automation_bot_pause_watermarks", "bot_id"],
      ["bot_automation_suggestions", "bot_id"],
      ["bot_automation_runs", "bot_id"],
      ["automations", "bot_id"],
      ["bot_run_outcomes", "bot_id"],
      ["bot_workers", "bot_id"],
      ["bot_outbox_actions", "bot_id"],
      ["connector_accounts", "bot_id"],
      ["bot_coordinator_state", "bot_id"],
      ["item_comments", "item_id"],
      ["waits", "bot_id"],
      ["items", "bot_id"],
      ["chat_bindings", "bot_id"],
      ["bot_session_bindings", "bot_id"],
      ["bot_chat_history_segments", "chat_id"],
      ["bot_chat_history_cursors", "chat_id"],
      ["chats", "bot_id"],
      ["bots", "bot_id"],
    ]) {
      if (table === "bot_chat_history_segments" || table === "bot_chat_history_cursors") {
        deleteWhereIn(db, table, column, FIXTURE_CHATS);
      } else if (table === "item_comments") {
        deleteWhereIn(db, table, column, FIXTURE_ITEMS);
      } else {
        deleteWhereIn(db, table, column, FIXTURE_BOTS);
      }
    }
    deleteWhereIn(db, "bot_group_member_chats", "group_id", FIXTURE_GROUPS);
    deleteWhereIn(db, "bot_group_turn_state", "group_id", FIXTURE_GROUPS);
    deleteWhereIn(db, "bot_group_messages", "group_id", FIXTURE_GROUPS);
    deleteWhereIn(db, "bot_group_threads", "group_id", FIXTURE_GROUPS);
    deleteWhereIn(db, "bot_group_members", "group_id", FIXTURE_GROUPS);
    deleteWhereIn(db, "bot_groups", "group_id", FIXTURE_GROUPS);
    deleteWhereIn(db, "bot_folders", "folder_id", FIXTURE_FOLDERS);
    deleteWhereIn(db, "bot_thread_control", "bot_id", FIXTURE_BOTS);

    const star = "bot-seed-star";
    const weekly = "bot-seed-weekly";
    const pr = "bot-seed-pr";
    const starChat = "chat-seed-star-home";
    const weeklyChat = "chat-seed-weekly-home";
    const prChat = "chat-seed-pr-home";
    const coreFolder = "folder-seed-core";
    const releaseFolder = "folder-seed-release";

    const projectsFor = (ids) =>
      JSON.stringify(
        ids.map((projectId) => ({ projectId, workspaceRoot: null, isPrimary: false })),
      );

    insertRow(db, "bot_folders", {
      folder_id: coreFolder,
      name: "核心团队",
      position: 0,
      collapsed: 0,
      created_at: minutesAgo(1440),
      updated_at: minutesAgo(1440),
    });
    insertRow(db, "bot_folders", {
      folder_id: releaseFolder,
      name: "发布",
      position: 1,
      collapsed: 0,
      created_at: minutesAgo(1400),
      updated_at: minutesAgo(1400),
    });

    const botRows = [
      {
        bot_id: star,
        name: "Star-C 主理",
        status: "active",
        paused_at: null,
        mascot: "brand:star-c",
        folder_id: coreFolder,
        pinned: 1,
        position: 0,
        projects: ["proj-chaos-code", "proj-react-demo"],
        clientRequestId: "seed-create-star",
      },
      {
        bot_id: weekly,
        name: "周报助手",
        status: "paused",
        paused_at: minutesAgo(1200),
        mascot: "ceramic:bear:sky",
        folder_id: coreFolder,
        pinned: 0,
        position: 1,
        projects: ["proj-ops-notes"],
        clientRequestId: "seed-create-weekly",
      },
      {
        bot_id: pr,
        name: "PR 审校",
        status: "active",
        paused_at: null,
        mascot: "plush:dumpling:apricot",
        folder_id: releaseFolder,
        pinned: 0,
        position: 2,
        projects: ["proj-chaos-code", "proj-react-demo"],
        clientRequestId: "seed-create-pr",
      },
    ];
    for (const bot of botRows) {
      insertRow(db, "bots", {
        bot_id: bot.bot_id,
        name: bot.name,
        created_at: minutesAgo(1200),
        updated_at: minutesAgo(180),
        active_epoch: 1,
        client_request_id: bot.clientRequestId,
        create_request_json: null,
        template_id: null,
        status: bot.status,
        paused_at: bot.paused_at,
        default_machine: envId,
        project_bindings_json: projectsFor(bot.projects),
        mascot: bot.mascot,
        lifecycle_version: 1,
        default_time_zone: "Asia/Shanghai",
        kickoff_source: "blank",
        kickoff_status: "completed",
        home_version: 0,
        folder_id: bot.folder_id,
        position: bot.position,
        pinned: bot.pinned,
        first_greeting_status: "completed",
        model_preferences_json: null,
      });
    }

    const chats = [
      { id: starChat, botId: star, title: "Home" },
      { id: weeklyChat, botId: weekly, title: "Home" },
      { id: prChat, botId: pr, title: "Home" },
    ];
    for (const chat of chats) {
      insertRow(db, "chats", {
        chat_id: chat.id,
        bot_id: chat.botId,
        kind: "home",
        title: chat.title,
        status: "open",
        parent_chat_id: null,
        metadata_json: "{}",
        created_epoch: 1,
        created_at: minutesAgo(1200),
        updated_at: minutesAgo(180),
        archived_at: null,
        closed_at: null,
      });
    }

    // Ready bindings let each Bot Home chat open a seeded native thread without launching a provider.
    const bindings = [
      {
        chatId: starChat,
        botId: star,
        threadId: "thread-seed-star-home",
      },
      {
        chatId: weeklyChat,
        botId: weekly,
        threadId: "thread-seed-weekly-home",
      },
      {
        chatId: prChat,
        botId: pr,
        threadId: "thread-seed-pr-home",
      },
    ];
    for (const binding of bindings) {
      insertRow(db, "chat_bindings", {
        chat_id: binding.chatId,
        generation: 1,
        bot_id: binding.botId,
        environment_id: envId,
        thread_id: binding.threadId,
        status: "ready",
        operation_id: null,
        is_current: 1,
        failure_json: null,
        created_at: minutesAgo(600),
        updated_at: minutesAgo(600),
      });
    }

    const seedHomeFiles = (botId, files) => {
      // files: [{ path, revisions: [{ content, kind? }] }] -- revisions number globally per bot.
      let revision = 0;
      let latestAt = minutesAgo(1200);
      for (const file of files) {
        for (const entry of file.revisions) {
          revision += 1;
          const at = minutesAgo(1200 - revision * 5);
          latestAt = at;
          const digest = sha256(entry.content);
          insertRow(db, "bot_memory_revisions", {
            bot_id: botId,
            revision,
            content: entry.content,
            created_at: at,
            path: file.path,
            digest,
            client_request_id: `seed-${botId}-${file.path}-r${revision}`,
            kind: entry.kind ?? "write",
            reverted_from_revision: null,
            source: null,
          });
          insertRow(db, "bot_home_files", {
            bot_id: botId,
            path: file.path,
            content: entry.content,
            updated_at: at,
            revision,
            sha256: digest,
            bytes: byteLength(entry.content),
            source: null,
          });
          insertRow(db, "bot_home_snapshot_files", {
            bot_id: botId,
            path: file.path,
            revision,
            sha256: digest,
            bytes: byteLength(entry.content),
            updated_at: at,
          });
        }
      }
      insertRow(db, "bot_home_snapshot_state", {
        bot_id: botId,
        version: revision,
        updated_at: latestAt,
      });
    };

    seedHomeFiles(star, [
      { path: "SOUL.md", revisions: [{ content: STAR_SOUL_1 }, { content: STAR_SOUL_2 }] },
      { path: "MEMORY.md", revisions: [{ content: STAR_MEMORY_1 }, { content: STAR_MEMORY_2 }] },
      { path: "memory/projects.md", revisions: [{ content: STAR_PROJECT_NOTES }] },
    ]);
    seedHomeFiles(weekly, [
      { path: "SOUL.md", revisions: [{ content: WEEKLY_SOUL_1 }, { content: WEEKLY_SOUL_2 }] },
      { path: "MEMORY.md", revisions: [{ content: WEEKLY_MEMORY }] },
    ]);
    seedHomeFiles(pr, [
      { path: "SOUL.md", revisions: [{ content: PR_SOUL }] },
      { path: "MEMORY.md", revisions: [{ content: PR_MEMORY }] },
      { path: "memory/review-checklist.md", revisions: [{ content: PR_REVIEW_CHECKLIST }] },
    ]);

    const nowIso = iso();
    for (const botId of [star, weekly, pr]) {
      insertRow(db, "bot_coordinator_state", {
        bot_id: botId,
        active_machine_id: envId,
        active_epoch: 1,
        status: "active",
        pending_switch_id: null,
        updated_at: nowIso,
        active_switch_id: null,
        home_machine_id: null,
        home_grant_public_key: null,
        home_snapshot_version: null,
      });
    }

    // Items, comments and waits.
    const itemRows = [
      {
        item_id: "item-seed-star-working",
        bot_id: star,
        chat_id: starChat,
        number: 1,
        title: "整理 Android 移动端基线截图",
        description: "覆盖 Bot Home、群聊、设置各分区以及所有底部 Sheet。",
        done_means: "所有页面和 Sheet 均有清晰截图并归档到 ui-overhaul/mobile-baseline。",
        status: "working",
        last_activity: minutesAgo(25),
      },
      {
        item_id: "item-seed-star-needs",
        bot_id: star,
        chat_id: starChat,
        number: 2,
        title: "确认发布评审时间",
        description: "请确认周四 15:00 或周五 10:00 进行 Wave 2 评审。",
        done_means: "owner 已确认评审时间。",
        status: "needs_you",
        last_activity: minutesAgo(15),
      },
      {
        item_id: "item-seed-star-waiting",
        bot_id: star,
        chat_id: starChat,
        number: 3,
        title: "等待设计稿定稿",
        description: "底部 Sheet 的间距与按钮层级还差最后一次评审。",
        done_means: "设计稿标记为 Ready for build。",
        status: "waiting",
        last_activity: minutesAgo(35),
      },
      {
        item_id: "item-seed-star-done",
        bot_id: star,
        chat_id: starChat,
        number: 4,
        title: "归档移动端基线验收清单",
        description: "把验收清单归档到设计目录。",
        done_means: "清单已归档。",
        status: "done",
        last_activity: minutesAgo(300),
        closed_at: minutesAgo(300),
      },
      {
        item_id: "item-seed-pr-needs",
        bot_id: pr,
        chat_id: prChat,
        number: 1,
        title: "审核 PR #482 的合并风险",
        description: "重点确认 ElectronSafeStorage 迁移与缓存失效后的重试路径。",
        done_means: "给出明确的阻塞项或批准结论。",
        status: "needs_you",
        last_activity: minutesAgo(20),
      },
      {
        item_id: "item-seed-pr-working",
        bot_id: pr,
        chat_id: prChat,
        number: 2,
        title: "检查桌面端 ElectronSafeStorage 变更",
        description: "核对密钥读取失败时的回退行为和测试覆盖。",
        done_means: "给出风险等级和最小修复建议。",
        status: "working",
        last_activity: minutesAgo(12),
      },
      {
        item_id: "item-seed-weekly-planned",
        bot_id: weekly,
        chat_id: weeklyChat,
        number: 1,
        title: "整理本周发布摘要",
        description: "汇总各项目的发布进展和下周风险。",
        done_means: "生成一份可转发的三段式周报。",
        status: "planned",
        last_activity: minutesAgo(80),
      },
    ];
    for (const item of itemRows) {
      insertRow(db, "items", {
        item_id: item.item_id,
        bot_id: item.bot_id,
        chat_id: item.chat_id,
        number: item.number,
        client_request_id: `seed-${item.item_id}`,
        create_request_json: JSON.stringify({
          itemId: null,
          chatId: item.chat_id,
          title: item.title,
          description: item.description,
          doneMeans: item.done_means,
          status: item.status,
          snoozedUntil: null,
        }),
        title: item.title,
        description: item.description,
        done_means: item.done_means,
        status: item.status,
        version: 1,
        snoozed_until: null,
        close_note: null,
        last_activity_at: item.last_activity,
        created_at: item.last_activity,
        updated_at: item.last_activity,
        closed_at: item.closed_at ?? null,
      });
    }

    const commentRows = [
      {
        comment_id: "comment-seed-star-working",
        item_id: "item-seed-star-working",
        body: "先把已启动的 ChaosPixel 上的 Dev Client 和 Metro 链路跑通。",
        at: minutesAgo(30),
      },
      {
        comment_id: "comment-seed-star-needs",
        item_id: "item-seed-star-needs",
        body: "我倾向周四 15:00，但需要确认设计同学是否在线。",
        at: minutesAgo(14),
      },
      {
        comment_id: "comment-seed-pr-needs",
        item_id: "item-seed-pr-needs",
        body: "发现一处降级路径会吞掉解密失败，请确认是否需要阻塞合并。",
        at: minutesAgo(19),
      },
    ];
    for (const comment of commentRows) {
      insertRow(db, "item_comments", {
        comment_id: comment.comment_id,
        item_id: comment.item_id,
        client_request_id: `seed-${comment.comment_id}`,
        author_kind: "owner",
        author_id: null,
        body: comment.body,
        created_at: comment.at,
      });
    }

    const waitRows = [
      {
        wait_id: "wait-seed-star-approval",
        bot_id: star,
        chat_id: starChat,
        item_id: "item-seed-star-needs",
        kind: "approval",
        reason: "确认移动端底部 Sheet 动效方案",
        due_at: iso(24 * 60 * 60 * 1000),
        created_at: minutesAgo(14),
      },
      {
        wait_id: "wait-seed-star-ci",
        bot_id: star,
        chat_id: starChat,
        item_id: null,
        kind: "waiting-chat",
        reason: "等待 CI 完成移动端基线构建",
        due_at: null,
        created_at: minutesAgo(13),
      },
      {
        wait_id: "wait-seed-pr-decision",
        bot_id: pr,
        chat_id: prChat,
        item_id: "item-seed-pr-needs",
        kind: "decision",
        reason: "PR #482 是否接受缓存失效重试路径",
        due_at: iso(12 * 60 * 60 * 1000),
        created_at: minutesAgo(19),
      },
    ];
    for (const wait of waitRows) {
      insertRow(db, "waits", {
        wait_id: wait.wait_id,
        bot_id: wait.bot_id,
        chat_id: wait.chat_id,
        item_id: wait.item_id,
        kind: wait.kind,
        reason: wait.reason,
        status: "active",
        due_at: wait.due_at,
        resolution: null,
        metadata_json: "{}",
        created_at: wait.created_at,
        updated_at: wait.created_at,
        resolved_at: null,
      });
    }

    // Automations: two active schedules and one paused schedule, plus run history.
    const automations = [
      {
        automation_id: "automation-seed-star-standup",
        bot_id: star,
        name: "工作日站会简报",
        prompt: "汇总昨日完成项、今日重点和需要 owner 确认的风险。",
        schedule: "0 9 * * 1-5",
        enabled: 1,
        status: "active",
        next_run_at: iso(3 * 60 * 60 * 1000),
      },
      {
        automation_id: "automation-seed-star-risk",
        bot_id: star,
        name: "周五发布风险巡检",
        prompt: "检查发布前风险、未合并 PR 与阻塞项，并生成摘要。",
        schedule: "0 17 * * 5",
        enabled: 0,
        status: "paused",
        next_run_at: null,
      },
      {
        automation_id: "automation-seed-pr-prs",
        bot_id: pr,
        name: "每小时巡检新 PR",
        prompt: "扫描新提交和 CI 状态，发现高风险变更时创建待确认事项。",
        schedule: "0 * * * *",
        enabled: 1,
        status: "active",
        next_run_at: iso(45 * 60 * 1000),
      },
    ];
    for (const automation of automations) {
      insertRow(db, "automations", {
        automation_id: automation.automation_id,
        bot_id: automation.bot_id,
        chat_id: null,
        kind: "schedule",
        name: automation.name,
        description: null,
        schedule: automation.schedule,
        time_zone: "Asia/Shanghai",
        enabled: automation.enabled,
        status: automation.status,
        event_source: null,
        event_name: null,
        config_json: JSON.stringify({ prompt: automation.prompt, resultsTo: "chat" }),
        next_run_at: automation.next_run_at,
        last_run_at: null,
        // Start the schedule window now so an active cron does not catch up a missed slot on boot.
        created_at: iso(0),
        updated_at: iso(0),
      });
    }

    const runs = [
      {
        run_id: "seed-run-star-standup-1",
        automation_id: "automation-seed-star-standup",
        bot_id: star,
        trigger: "scheduled",
        status: "completed",
        scheduled_for: minutesAgo(600),
        delivery_status: "delivered",
        context_json: JSON.stringify({ summary: "昨日完成移动端基线准备，今日继续截图。" }),
        result_note: "已发送站会简报到 Home。",
        created_at: minutesAgo(600),
        updated_at: minutesAgo(598),
        error_code: null,
        error_message: null,
        native_thread_id: "thread-seed-ordinary-1",
      },
      {
        run_id: "seed-run-star-risk-1",
        automation_id: "automation-seed-star-risk",
        bot_id: star,
        trigger: "scheduled",
        status: "failed",
        scheduled_for: minutesAgo(420),
        delivery_status: "failed",
        context_json: JSON.stringify({ reason: "CI 仍在运行" }),
        result_note: null,
        created_at: minutesAgo(420),
        updated_at: minutesAgo(419),
        error_code: "ci_pending",
        error_message: "CI 仍在运行，已跳过本次巡检。",
        native_thread_id: null,
      },
      {
        run_id: "seed-run-pr-prs-1",
        automation_id: "automation-seed-pr-prs",
        bot_id: pr,
        trigger: "scheduled",
        status: "completed",
        scheduled_for: minutesAgo(60),
        delivery_status: "delivered",
        context_json: JSON.stringify({ prs: ["#482"] }),
        result_note: "发现 1 个高风险 PR，已创建待确认事项。",
        created_at: minutesAgo(60),
        updated_at: minutesAgo(59),
        error_code: null,
        error_message: null,
        native_thread_id: "thread-seed-ordinary-2",
      },
    ];
    for (const run of runs) {
      insertRow(db, "bot_automation_runs", {
        run_id: run.run_id,
        automation_id: run.automation_id,
        bot_id: run.bot_id,
        trigger: run.trigger,
        dedupe_key: run.run_id,
        status: run.status,
        scheduled_for: run.scheduled_for,
        execution_chat_id: run.bot_id === star ? starChat : prChat,
        delivery_chat_id: run.bot_id === star ? starChat : prChat,
        target_destination: "home",
        wake_bot: 1,
        model_woken: 1,
        delivery_status: run.delivery_status,
        item_id: null,
        context_json: run.context_json,
        event_source: null,
        event_id: null,
        pr_key: null,
        head_sha: null,
        event_kind: null,
        error_code: run.error_code,
        error_message: run.error_message,
        result_note: run.result_note,
        epoch: 1,
        created_at: run.created_at,
        updated_at: run.updated_at,
        started_at: run.created_at,
        dispatched_at: null,
        finished_at: run.updated_at,
        native_environment_id: envId,
        native_thread_id: run.native_thread_id,
        native_run_id: null,
        native_command_id: null,
        native_user_message_id: null,
        execution_status: null,
      });
    }

    insertRow(db, "bot_automation_suggestions", {
      suggestion_id: "seed-suggestion-star-cache",
      bot_id: star,
      run_id: "seed-run-star-standup-1",
      title: "补充缓存失效回归检查",
      why: "本周有两条移动端路径因缓存失效需要重试。",
      ask: "要把缓存失效回归加入发布前检查清单吗？",
      link: null,
      source: "look_around",
      status: "open",
      created_at: minutesAgo(45),
      resolved_at: null,
    });

    insertRow(db, "bot_proactive_settings", {
      bot_id: star,
      look_around_json: JSON.stringify({
        on: true,
        every: "every-4h",
        weekdaysOnly: false,
        focus: "项目进度、未处理 PR 和等待决定的事项",
        schedule: "0 10 * * 1-5",
      }),
      tidy_up_json: JSON.stringify({
        on: true,
        every: "night",
        at: "03:00",
        schedule: "0 20 * * 0",
      }),
      updated_at: minutesAgo(600),
    });

    // Pending Home write intent visible in Memory & SOUL.
    insertRow(db, "bot_home_file_write_intents", {
      intent_id: "seed-intent-star-memory",
      bot_id: star,
      path: "MEMORY.md",
      base_version: 4,
      content: PENDING_MEMORY_CONTENT,
      content_sha256: sha256(PENDING_MEMORY_CONTENT),
      client_request_id: "seed-request-star-memory",
      execution_environment_id: envId,
      execution_epoch: 1,
      execution_generation: 1,
      binding_version: 1,
      binding_id: "binding-seed-star-worker",
      command_id: "cmd-seed-intent-star-memory",
      chat_id: starChat,
      source: "switch",
      status: "pending",
      attempt_count: 1,
      conflict_reason: null,
      last_error: null,
      committed_revision: null,
      created_at: minutesAgo(20),
      updated_at: minutesAgo(18),
      committed_at: null,
    });

    // Workers, outbox actions, thread control and one undelivered automation result.
    const sha = (text) => sha256(text);
    const starDispatchPayload = JSON.stringify({
      workerId: "worker-seed-star",
      itemId: "item-seed-star-working",
      delegationId: "binding-seed-star-worker",
      task: "整理 Android 基线截图文档并核对所有 Bot 页面。",
      title: "整理 Android 基线截图文档",
    });
    const prDispatchPayload = JSON.stringify({
      workerId: "worker-seed-pr",
      itemId: "item-seed-pr-working",
      delegationId: "binding-seed-pr-worker",
      task: "审查 PR #482 的缓存失效重试及 ElectronSafeStorage 降级路径。",
      title: "审查 PR #482 缓存失效重试",
    });
    const starReportPayload = JSON.stringify({
      workerId: "worker-seed-star",
      itemId: "item-seed-star-working",
      delegationId: "binding-seed-star-worker",
      reportKind: "progress",
      body: "已完成 Bot Home 与群聊截图，正在检查设置页的底部 Sheet。",
    });
    const prReportPayload = JSON.stringify({
      workerId: "worker-seed-pr",
      itemId: "item-seed-pr-working",
      delegationId: "binding-seed-pr-worker",
      reportKind: "needs_input",
      body: "发现一处降级路径会吞掉解密失败，需要 owner 确认是否阻塞合并。",
    });

    const insertAction = (input) => {
      insertRow(db, "bot_outbox_actions", {
        action_id: input.actionId,
        idempotency_key: `idem-${input.actionId}`,
        target_environment_id: envId,
        target_thread_id: input.threadId,
        command_type: input.commandType,
        payload_json: input.payloadJson,
        payload_digest: sha(input.payloadJson),
        item_id: input.itemId,
        bot_id: input.botId,
        bot_epoch: 1,
        control_version: 1,
        binding_id: input.bindingId,
        status: "completed",
        receipt_sequence: 1,
        last_error: null,
        created_at: input.createdAt,
        updated_at: input.createdAt,
        operation_id: `op-${input.actionId}`,
        step_key: "execute",
        attempt_number: 1,
        command_id: `cmd-${input.actionId}`,
        authority: "coordinator",
      });
    };

    insertAction({
      actionId: "action-seed-star-worker-dispatch",
      threadId: "thread-seed-ordinary-1",
      commandType: "bot.worker.dispatch",
      payloadJson: starDispatchPayload,
      itemId: "item-seed-star-working",
      botId: star,
      bindingId: "binding-seed-star-worker",
      createdAt: minutesAgo(140),
    });
    insertAction({
      actionId: "action-seed-pr-worker-dispatch",
      threadId: "thread-seed-ordinary-2",
      commandType: "bot.worker.dispatch",
      payloadJson: prDispatchPayload,
      itemId: "item-seed-pr-working",
      botId: pr,
      bindingId: "binding-seed-pr-worker",
      createdAt: minutesAgo(130),
    });
    insertAction({
      actionId: "action-seed-star-worker-report",
      threadId: "thread-seed-ordinary-1",
      commandType: "worker.report",
      payloadJson: starReportPayload,
      itemId: "item-seed-star-working",
      botId: star,
      bindingId: "binding-seed-star-worker",
      createdAt: minutesAgo(35),
    });
    insertAction({
      actionId: "action-seed-pr-worker-report",
      threadId: "thread-seed-ordinary-2",
      commandType: "worker.report",
      payloadJson: prReportPayload,
      itemId: "item-seed-pr-working",
      botId: pr,
      bindingId: "binding-seed-pr-worker",
      createdAt: minutesAgo(25),
    });

    const workerRows = [
      {
        worker_id: "worker-seed-star",
        bot_id: star,
        item_id: "item-seed-star-working",
        chat_id: starChat,
        thread_id: "thread-seed-ordinary-1",
        binding_id: "binding-seed-star-worker",
        action_id: "action-seed-star-worker-dispatch",
        payload_json: starDispatchPayload,
        created_at: minutesAgo(140),
        updated_at: minutesAgo(35),
      },
      {
        worker_id: "worker-seed-pr",
        bot_id: pr,
        item_id: "item-seed-pr-working",
        chat_id: prChat,
        thread_id: "thread-seed-ordinary-2",
        binding_id: "binding-seed-pr-worker",
        action_id: "action-seed-pr-worker-dispatch",
        payload_json: prDispatchPayload,
        created_at: minutesAgo(130),
        updated_at: minutesAgo(25),
      },
    ];
    for (const worker of workerRows) {
      insertRow(db, "bot_workers", {
        worker_id: worker.worker_id,
        idempotency_key: `idem-${worker.worker_id}`,
        bot_id: worker.bot_id,
        item_id: worker.item_id,
        chat_id: worker.chat_id,
        origin_chat_id: worker.chat_id,
        worker_environment_id: envId,
        worker_thread_id: worker.thread_id,
        target_environment_id: envId,
        dispatch_id: `dispatch-${worker.worker_id}`,
        project_id: "proj-chaos-code",
        workspace_root: NodePath.join(baseDir, "workspace", "chaos-code"),
        command_id: `cmd-${worker.action_id}`,
        command_type: "bot.worker.dispatch",
        binding_id: worker.binding_id,
        outbox_action_id: worker.action_id,
        bot_epoch: 1,
        control_version: 1,
        dispatch_status: "launched",
        payload_json: worker.payload_json,
        created_at: worker.created_at,
        updated_at: worker.updated_at,
        attachments_json: "[]",
      });
    }
    for (const [botId, threadId, bindingId, at] of [
      [star, "thread-seed-ordinary-1", "binding-seed-star-worker", minutesAgo(140)],
      [pr, "thread-seed-ordinary-2", "binding-seed-pr-worker", minutesAgo(130)],
    ]) {
      insertRow(db, "bot_thread_control", {
        environment_id: envId,
        thread_id: threadId,
        state: "bot_managed",
        bot_id: botId,
        binding_id: bindingId,
        control_version: 1,
        updated_at: at,
      });
    }

    insertRow(db, "bot_run_outcomes", {
      outcome_id: "seed-outcome-star-undelivered",
      bot_id: star,
      environment_id: envId,
      thread_id: "thread-seed-ordinary-1",
      command_id: "cmd-seed-outcome-star",
      user_message_id: null,
      consumer_kind: "automation",
      consumer_ref_json: JSON.stringify({
        kind: "automation",
        automationId: "automation-seed-star-standup",
      }),
      result_state: "success",
      result_revision: 1,
      final_text: "基线截图巡检完成：发现 2 个需要确认的底部 Sheet 布局问题。",
      error_code: null,
      error_message: null,
      created_at: minutesAgo(15),
      updated_at: minutesAgo(14),
      settled_at: minutesAgo(14),
      delivered_at: null,
      run_wait_started_at: minutesAgo(16),
      terminal_observed_at: minutesAgo(14),
      root_run_id: null,
      answering_run_id: null,
      continuations_json: "[]",
      execution_environment_id: envId,
      execution_epoch: 1,
      execution_generation: 1,
      binding_id: "binding-seed-star-worker",
      binding_version: 1,
      control_version: 1,
      origin_action_id: "action-seed-star-worker-report",
      delivery_action_id: null,
      next_check_at: "2099-01-01T00:00:00.000Z",
      archived_at: null,
      evidence_json: "{}",
    });

    // Connectors: Telegram connected (paired), Lark configured (pending transport).
    insertRow(db, "connector_accounts", {
      account_id: "connector-seed-telegram",
      bot_id: star,
      platform: "telegram",
      external_account_id: "chaos_baseline_bot",
      display_name: "Chaos 发布通知",
      status: "paired",
      config_json: JSON.stringify({ username: "chaos_baseline_bot" }),
      created_at: minutesAgo(500),
      updated_at: minutesAgo(20),
      revoked_at: null,
    });
    insertRow(db, "connector_accounts", {
      account_id: "connector-seed-lark",
      bot_id: star,
      platform: "lark",
      external_account_id: "cli_seed_baseline",
      display_name: "飞书发布群",
      status: "configured",
      config_json: JSON.stringify({ region: "feishu", connectionMode: "long_connection" }),
      created_at: minutesAgo(480),
      updated_at: minutesAgo(30),
      revoked_at: null,
    });

    // Group chats with members, topics and message history.
    insertRow(db, "bot_groups", {
      group_id: "seed-group-main",
      name: "产品发布室",
      reply_mode_json: JSON.stringify({ kind: "mentions" }),
      scope: "group_room",
      created_at: minutesAgo(600),
      updated_at: minutesAgo(600),
    });
    insertRow(db, "bot_groups", {
      group_id: "seed-group-weekly",
      name: "周报编辑部",
      reply_mode_json: JSON.stringify({ kind: "mentions" }),
      scope: "group_room",
      created_at: minutesAgo(590),
      updated_at: minutesAgo(590),
    });
    const groupMembers = [
      ["seed-group-main", star, "Star-C", minutesAgo(600)],
      ["seed-group-main", weekly, "周报助手", minutesAgo(600)],
      ["seed-group-main", pr, "PR 审校", minutesAgo(600)],
      ["seed-group-weekly", weekly, "周报助手", minutesAgo(590)],
      ["seed-group-weekly", star, "Star-C", minutesAgo(590)],
    ];
    for (const [groupId, botId, handle, joinedAt] of groupMembers) {
      insertRow(db, "bot_group_members", {
        group_id: groupId,
        machine_id: "local",
        bot_id: botId,
        handle,
        session_id: null,
        active: 1,
        joined_at: joinedAt,
        left_at: null,
      });
    }
    const groupThreads = [
      ["seed-group-main", "thread-seed-group-main-general", "General", minutesAgo(600)],
      ["seed-group-main", "thread-seed-group-main-review", "Wave 2 发布评审", minutesAgo(540)],
      ["seed-group-weekly", "thread-seed-group-weekly-general", "General", minutesAgo(590)],
    ];
    for (const [groupId, threadId, title, at] of groupThreads) {
      insertRow(db, "bot_group_threads", {
        group_id: groupId,
        thread_id: threadId,
        title,
        created_at: at,
        updated_at: at,
      });
      insertRow(db, "bot_group_turn_state", {
        group_id: groupId,
        thread_id: threadId,
        turn_generation: 1,
        active_turns_json: "[]",
        updated_at: at,
      });
    }

    const insertGroupMessage = (input) => {
      insertRow(db, "bot_group_messages", {
        message_id: input.id,
        group_id: input.groupId,
        thread_id: input.threadId,
        sequence: input.sequence,
        sender_kind: input.senderKind,
        sender_bot_id: input.senderBotId ?? null,
        text: input.text,
        scope: "group_room",
        mentions_json: JSON.stringify(input.mentions ?? []),
        mentioned_all: input.mentionedAll ? 1 : 0,
        targets_json: JSON.stringify(input.targets ?? []),
        loop_stopped: 0,
        hop_depth: input.hopDepth ?? 0,
        next_hop_depth: input.nextHopDepth ?? 0,
        turn_generation: 1,
        client_request_id: input.id,
        created_at: input.createdAt,
      });
    };
    insertGroupMessage({
      id: "seed-msg-main-001",
      groupId: "seed-group-main",
      threadId: "thread-seed-group-main-general",
      sequence: 1,
      senderKind: "user",
      text: "大家好，今天同步一下移动端基线改造的进度。@Star-C 请牵头，@PR 审校 帮忙看风险。",
      mentions: [star, pr],
      targets: [star, pr],
      nextHopDepth: 1,
      createdAt: minutesAgo(180),
    });
    insertGroupMessage({
      id: "seed-msg-main-002",
      groupId: "seed-group-main",
      threadId: "thread-seed-group-main-general",
      sequence: 2,
      senderKind: "bot",
      senderBotId: star,
      text: "收到。我会先梳理基线截图清单，并把需要 PR 审校复核的变更整理出来。",
      hopDepth: 1,
      nextHopDepth: 1,
      createdAt: minutesAgo(178),
    });
    insertGroupMessage({
      id: "seed-msg-main-003",
      groupId: "seed-group-main",
      threadId: "thread-seed-group-main-general",
      sequence: 3,
      senderKind: "bot",
      senderBotId: pr,
      text: "已看到风险清单，重点检查缓存失效后的重试和 ElectronSafeStorage 的降级路径。",
      hopDepth: 1,
      nextHopDepth: 1,
      createdAt: minutesAgo(176),
    });
    insertGroupMessage({
      id: "seed-msg-main-004",
      groupId: "seed-group-main",
      threadId: "thread-seed-group-main-general",
      sequence: 4,
      senderKind: "user",
      text: "@周报助手 周五把发布进展整理成一页周报，语气简洁一点。",
      mentions: [weekly],
      targets: [weekly],
      nextHopDepth: 1,
      createdAt: minutesAgo(150),
    });
    insertGroupMessage({
      id: "seed-msg-main-005",
      groupId: "seed-group-main",
      threadId: "thread-seed-group-main-general",
      sequence: 5,
      senderKind: "bot",
      senderBotId: weekly,
      text: "好的，我会按“进展 / 风险 / 下周”三段来整理，周五 17:30 前发到群里。",
      hopDepth: 1,
      nextHopDepth: 1,
      createdAt: minutesAgo(148),
    });
    insertGroupMessage({
      id: "seed-msg-main-006",
      groupId: "seed-group-main",
      threadId: "thread-seed-group-main-review",
      sequence: 6,
      senderKind: "user",
      text: "@everyone Wave 2 评审先对齐目标和验收标准。",
      mentions: [star, weekly, pr],
      mentionedAll: true,
      targets: [star, weekly, pr],
      nextHopDepth: 1,
      createdAt: minutesAgo(90),
    });
    insertGroupMessage({
      id: "seed-msg-main-007",
      groupId: "seed-group-main",
      threadId: "thread-seed-group-main-review",
      sequence: 7,
      senderKind: "bot",
      senderBotId: star,
      text: "验收标准：首页 Bot Strip、Bot Home、群聊、所有设置分区和所有底部 Sheet 都要有基线截图。",
      hopDepth: 1,
      nextHopDepth: 1,
      createdAt: minutesAgo(88),
    });
    insertGroupMessage({
      id: "seed-msg-main-008",
      groupId: "seed-group-main",
      threadId: "thread-seed-group-main-review",
      sequence: 8,
      senderKind: "bot",
      senderBotId: pr,
      text: "我补充两条风险：长列表滚动位置，以及底部 Sheet 关闭后的返回栈一致性。",
      hopDepth: 1,
      nextHopDepth: 1,
      createdAt: minutesAgo(86),
    });
    insertGroupMessage({
      id: "seed-msg-weekly-001",
      groupId: "seed-group-weekly",
      threadId: "thread-seed-group-weekly-general",
      sequence: 1,
      senderKind: "user",
      text: "@周报助手 这周的周报先起个草稿。",
      mentions: [weekly],
      targets: [weekly],
      nextHopDepth: 1,
      createdAt: minutesAgo(70),
    });
    insertGroupMessage({
      id: "seed-msg-weekly-002",
      groupId: "seed-group-weekly",
      threadId: "thread-seed-group-weekly-general",
      sequence: 2,
      senderKind: "bot",
      senderBotId: weekly,
      text: "草稿已完成：重点关闭 Android 基线截图，同时列出尚未确认的发布评审时间。",
      hopDepth: 1,
      nextHopDepth: 1,
      createdAt: minutesAgo(68),
    });

    // Archived History segments read by Home chat -> Chat options -> Archived History.
    const historySegments = [
      {
        chatId: starChat,
        generation: 1,
        environmentId: envId,
        threadId: "thread-seed-star-home",
        originEventId: "seed-history-star-001",
        originSeq: 1,
        role: "user",
        source: "owner",
        text: "请整理这一轮移动端基线改版的要点。",
        occurredAt: minutesAgo(400),
        syncedAt: nowIso,
        homeSeq: 1,
      },
      {
        chatId: starChat,
        generation: 1,
        environmentId: envId,
        threadId: "thread-seed-star-home",
        originEventId: "seed-history-star-002",
        originSeq: 2,
        role: "assistant",
        source: "owner",
        text: "已归档：Bot Home、群聊、设置分区和底部 Sheet 的验收清单。",
        occurredAt: minutesAgo(398),
        syncedAt: nowIso,
        homeSeq: 2,
      },
      {
        chatId: prChat,
        generation: 2,
        environmentId: envId,
        threadId: "thread-seed-pr-home",
        originEventId: "seed-history-pr-001",
        originSeq: 1,
        role: "user",
        source: "owner",
        text: "归档上一轮 PR #482 的复核记录。",
        occurredAt: minutesAgo(350),
        syncedAt: nowIso,
        homeSeq: 1,
      },
      {
        chatId: prChat,
        generation: 2,
        environmentId: envId,
        threadId: "thread-seed-pr-home",
        originEventId: "seed-history-pr-002",
        originSeq: 2,
        role: "assistant",
        source: "owner",
        text: "已归档：缓存失效重试路径与 ElectronSafeStorage 降级风险。",
        occurredAt: minutesAgo(348),
        syncedAt: nowIso,
        homeSeq: 2,
      },
    ];
    for (const segment of historySegments) {
      insertRow(db, "bot_chat_history_segments", {
        chat_id: segment.chatId,
        generation: segment.generation,
        environment_id: segment.environmentId,
        thread_id: segment.threadId,
        origin_event_id: segment.originEventId,
        origin_seq: segment.originSeq,
        role: segment.role,
        source: segment.source,
        command_id: null,
        message_id: null,
        text: segment.text,
        attachments_json: "[]",
        status: "complete",
        occurred_at: segment.occurredAt,
        synced_at: segment.syncedAt,
        home_seq: segment.homeSeq,
        home_order_state: "assigned",
        home_seq_origin: "arrival",
      });
      insertRow(db, "bot_chat_history_cursors", {
        chat_id: segment.chatId,
        generation: segment.generation,
        environment_id: segment.environmentId,
        thread_id: segment.threadId,
        last_origin_seq: segment.originSeq,
        last_origin_event_id: segment.originEventId,
        updated_at: segment.syncedAt,
      });
    }

    db.exec("COMMIT");
    return {
      folders: FIXTURE_FOLDERS.length,
      bots: FIXTURE_BOTS.length,
      chats: FIXTURE_CHATS.length,
      items: FIXTURE_ITEMS.length,
      comments: commentRows.length,
      waits: waitRows.length,
      automations: automations.length,
      automationRuns: runs.length,
      groups: FIXTURE_GROUPS.length,
      groupMessages: 10,
      connectors: 2,
      homeFiles: 8,
      memoryRevisions: 11,
      chatHistorySegments: historySegments.length,
    };
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {}
    throw error;
  } finally {
    db.close();
  }
}

function main() {
  const options = parseArgs(NodeProcess.argv.slice(2));
  if (options.help) {
    process.stdout.write(
      "Usage: node .agents/skills/verify-chaos-mobile/scripts/seed-bots-fixture.mjs --base-dir <dir>\n",
    );
    return;
  }
  const baseDir = assertSafeBaseDir(options.baseDir);
  assertSafeFixtureLayout(baseDir);
  assertServerStopped(baseDir);

  const userdata = NodePath.join(baseDir, "userdata");
  const botsUserdata = NodePath.join(baseDir, "bots", "userdata");
  const stateDbPath = NodePath.join(userdata, "statev2.sqlite");
  const botsDbPath = NodePath.join(botsUserdata, "bots.sqlite");
  const envIdPath = NodePath.join(userdata, "environment-id");
  for (const required of [stateDbPath, botsDbPath, envIdPath]) {
    const stat = lstatOrNull(required);
    if (!stat) {
      fail(
        `Missing ${required}. Boot a server once against ${baseDir} so migrations run before seeding.`,
      );
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      fail(`Refusing unsafe database or environment file path: ${required}`);
    }
  }
  assertSafeChildPath(baseDir, "userdata/statev2.sqlite", "statev2.sqlite", { kind: "file" });
  assertSafeChildPath(baseDir, "bots/userdata/bots.sqlite", "bots.sqlite", { kind: "file" });
  assertSafeChildPath(baseDir, "userdata/environment-id", "environment-id", { kind: "file" });
  const envId = NodeFS.readFileSync(envIdPath, "utf8").trim();
  if (!envId) fail(`Empty environment id at ${envIdPath}.`);
  NodeProcess.env.__FIXTURE_ENV_ID = envId;

  const now = Date.now();
  const threads = seedStateV2(stateDbPath, baseDir, now);
  const bots = seedBots(botsDbPath, baseDir, envId, now);

  const summary = {
    ok: true,
    baseDir,
    environmentId: envId,
    dbs: {
      statev2: stateDbPath,
      bots: botsDbPath,
    },
    counts: {
      ...threads,
      ...bots,
    },
    ids: {
      bots: FIXTURE_BOTS,
      folders: FIXTURE_FOLDERS,
      chats: FIXTURE_CHATS,
      groups: FIXTURE_GROUPS,
      threads: FIXTURE_THREADS,
    },
  };
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
}

try {
  main();
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
