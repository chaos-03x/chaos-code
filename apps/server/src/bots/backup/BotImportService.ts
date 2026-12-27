// oxlint-disable effecttsgo/node-builtin-import -- Read-only external Bot folder scanning needs directory entries and direct file hashing.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { isKnownTimeZone, isValidAutomationSchedule } from "../automations/scheduleParsing.ts";
import {
  isBotMemoryStatePath,
  BOT_MEMORY_STATE_PATH,
  decodeBotMemoryState,
  emptyBotMemoryState,
  readBotMemoryState,
  type BotMemoryState,
} from "../memory/memoryState.ts";
import { checkBotMemoryWrite, memoryWriteViolationDetail } from "../memory/memoryWriteGuard.ts";
import * as BotHomeSnapshot from "../sync/BotHomeSnapshot.ts";
import type * as BotRepositoryStore from "../store/BotRepository.ts";

export const BOT_IMPORT_REQUEST_PREFIX = "bot-import:";
export const BOT_IMPORT_SCHEDULES_FILE = "schedules.json";
export const BOT_IMPORT_DEFAULT_TIME_ZONE = "UTC";

const CHAT_HISTORY_DIRECTORIES = new Set(["chats", "history"]);
const IGNORED_DIRECTORIES = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  "dist",
  "build",
  ".cache",
  ".vscode",
  ".idea",
]);
const MODEL_CONFIG_FILES = new Set(["models.json", "settings.json"]);
const SECRET_NAME_PATTERN = /(?:token|secret|credential|auth)/i;
const MAX_SCAN_DEPTH = 12;
const MAX_SCAN_ENTRIES = 10_000;

export class BotImportError extends Schema.TaggedError<BotImportError>()("BotImportError", {
  operation: Schema.String,
  detail: Schema.String,
  path: Schema.optional(Schema.String),
}) {
  override get message(): string {
    return `Bot import ${this.operation} failed${this.path === undefined ? "" : ` for ${this.path}`}: ${this.detail}`;
  }
}

const isBotImportError = Schema.is(BotImportError);
const quoteText = (value: string): string => JSON.stringify(value);

export type BotImportFileKind = "soul" | "memory" | "memory_topic" | "skill";
export type BotImportItemKind = BotImportFileKind | "schedule";
export type BotImportExcludedCategory = "chat_history" | "model_config" | "secret" | "unsupported";

export interface BotImportFileItem {
  readonly id: string;
  readonly kind: BotImportFileKind;
  readonly group: "comes_over";
  readonly sourcePath: string;
  readonly targetPath: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly content: string;
}

export interface BotImportScheduleItem {
  readonly id: string;
  readonly kind: "schedule";
  readonly group: "comes_over";
  readonly sourcePath: string;
  readonly name: string;
  readonly description: string | null;
  readonly schedule: string;
  readonly timeZone: string;
  readonly enabled: false;
  readonly sha256: string;
  readonly bytes: number;
  readonly config?: Readonly<Record<string, unknown>> | undefined;
}

export type BotImportItem = BotImportFileItem | BotImportScheduleItem;

export interface BotImportExcluded {
  readonly path: string;
  readonly category: BotImportExcludedCategory;
  readonly reason: string;
}

export interface BotImportPlan {
  readonly sourceDir: string;
  readonly scannedAt: string;
  readonly items: ReadonlyArray<BotImportItem>;
  readonly excluded: ReadonlyArray<BotImportExcluded>;
  readonly warnings: ReadonlyArray<string>;
}

export type BotImportSkippedReason =
  | "not_selected"
  | "already_imported"
  | "already_present"
  | "user_edited"
  | "invalid_schedule";

export interface BotImportAppliedItem {
  readonly id: string;
  readonly kind: BotImportItemKind;
  readonly status: "imported" | "updated";
  readonly targetPath?: string | undefined;
  readonly automationId?: string | undefined;
  readonly timeZone?: string | undefined;
}

export interface BotImportSkippedItem {
  readonly id: string;
  readonly kind: BotImportItemKind;
  readonly reason: BotImportSkippedReason;
  readonly detail?: string | undefined;
}

export interface ApplyBotImportOptions {
  readonly botId: string;
  readonly selectedIds: ReadonlyArray<string> | ReadonlySet<string>;
  readonly botRepo: BotRepositoryStore.BotRepository["Service"];
  readonly timeZone?: string | undefined;
  /** Evaluates the selection and reports what would apply without committing any writes. */
  readonly dryRun?: boolean | undefined;
  /** Standalone callers inject the snapshot store; otherwise the fiber context is used. */
  readonly homeSnapshot?: BotHomeSnapshot.BotHomeSnapshot["Service"] | undefined;
  /**
   * Ops/test seam that runs inside the import transaction after one item's writes. Failing here
   * rolls back every item staged before it.
   */
  readonly onApplyItem?:
    | ((
        item: BotImportItem,
      ) => Effect.Effect<void, BotImportError | BotRepositoryStore.BotRepositoryError>)
    | undefined;
}

export interface ApplyBotImportResult {
  readonly botId: string;
  readonly applied: ReadonlyArray<BotImportAppliedItem>;
  readonly skipped: ReadonlyArray<BotImportSkippedItem>;
  readonly warnings: ReadonlyArray<string>;
}

const sha256Bytes = (bytes: Uint8Array): string =>
  NodeCrypto.createHash("sha256").update(bytes).digest("hex");

const errorMessage = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

const isNotFoundError = (cause: unknown): boolean => {
  if (typeof cause !== "object" || cause === null || !("code" in cause)) return false;
  const code = (cause as { readonly code?: unknown }).code;
  return code === "ENOENT" || code === "ENOTDIR";
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const SCHEDULER_OWNED_CONFIG_KEYS = new Set([
  "ownerEpoch",
  "nextRunAt",
  "lastRunAt",
  "pausedAt",
  "resumedAt",
  "executableAfterMs",
  "resumeFloorMs",
]);

/**
 * Imported schedules come from another Bot's folder, so their config can name chats, items and
 * waits that only exist there. Import applies the same trust boundary as `copyBot`: scheduler
 * bookkeeping is dropped and every foreign runtime reference is stripped and marked for rebinding.
 */
const IMPORTED_SCHEDULE_FOREIGN_CONFIG_KEYS = new Set([
  "botId",
  "chatId",
  "deliveryChatId",
  "executionChatId",
  "itemId",
  "waitId",
]);

interface SanitizedImportedScheduleConfig {
  readonly config: Record<string, unknown>;
  readonly rebindReasons: ReadonlyArray<string>;
}

const sanitizeImportedScheduleConfig = (
  config: Readonly<Record<string, unknown>>,
): SanitizedImportedScheduleConfig => {
  const rebindReasons: Array<string> = [];
  const noteRebind = (reason: string): void => {
    if (!rebindReasons.includes(reason)) rebindReasons.push(reason);
  };
  const sanitizeValue = (value: unknown, key: string | null): unknown => {
    if (key !== null && SCHEDULER_OWNED_CONFIG_KEYS.has(key)) {
      return undefined;
    }
    if (key !== null && IMPORTED_SCHEDULE_FOREIGN_CONFIG_KEYS.has(key)) {
      if (typeof value !== "string") {
        if (value === null || value === undefined) return value;
        noteRebind(`config.${key} referenced the source Bot's runtime state`);
        return undefined;
      }
      if (value.trim().length === 0) return value;
      noteRebind(`config.${key} referenced the source Bot's runtime state`);
      return undefined;
    }
    if (Array.isArray(value)) return value.map((entry) => sanitizeValue(entry, key));
    if (isRecord(value)) {
      const next: Record<string, unknown> = {};
      for (const [childKey, childValue] of Object.entries(value)) {
        const sanitized = sanitizeValue(childValue, childKey);
        if (sanitized !== undefined) next[childKey] = sanitized;
      }
      return next;
    }
    return value;
  };
  const sanitized = sanitizeValue(config, null);
  return { config: isRecord(sanitized) ? sanitized : {}, rebindReasons };
};

const withRebindMarkers = (
  config: Record<string, unknown>,
  rebindReasons: ReadonlyArray<string>,
): Record<string, unknown> => {
  if (rebindReasons.length === 0) return config;
  const prior = typeof config.rebindReason === "string" ? config.rebindReason : "";
  const merged = prior.split("; ").filter((reason) => reason.length > 0);
  for (const reason of rebindReasons) {
    if (!merged.includes(reason)) merged.push(reason);
  }
  return { ...config, needsRebind: true, rebindReason: merged.join("; ") };
};

const stringField = (
  record: Record<string, unknown>,
  names: ReadonlyArray<string>,
): string | null => {
  for (const name of names) {
    const value = record[name];
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return null;
};

const isSecretName = (name: string): boolean => {
  const lower = name.toLowerCase();
  if (lower === ".env" || lower.startsWith(".env.")) return true;
  return SECRET_NAME_PATTERN.test(lower);
};

const classifyFileKind = (relativePath: string): BotImportFileKind | null => {
  if (relativePath === "SOUL.md") return "soul";
  if (relativePath === "MEMORY.md") return "memory";
  if (/^memory\/[^/]+\.md$/.test(relativePath)) return "memory_topic";
  if (/^skills\/[^/]+\/SKILL\.md$/.test(relativePath)) return "skill";
  return null;
};

interface ScheduleParseResult {
  readonly items: ReadonlyArray<BotImportScheduleItem>;
  readonly excluded: ReadonlyArray<BotImportExcluded>;
  readonly warnings: ReadonlyArray<string>;
}

const parseSchedules = (raw: string): ScheduleParseResult => {
  const items: Array<BotImportScheduleItem> = [];
  const excluded: Array<BotImportExcluded> = [];
  const warnings: Array<string> = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (cause) {
    return {
      items,
      excluded: [
        {
          path: BOT_IMPORT_SCHEDULES_FILE,
          category: "unsupported",
          reason: `schedules.json is not valid JSON: ${errorMessage(cause)}`,
        },
      ],
      warnings: [`schedules.json could not be parsed: ${errorMessage(cause)}`],
    };
  }
  let rawEntries: ReadonlyArray<unknown>;
  if (Array.isArray(parsed)) {
    rawEntries = parsed;
  } else if (isRecord(parsed) && Array.isArray(parsed.schedules)) {
    rawEntries = parsed.schedules;
  } else if (isRecord(parsed) && Array.isArray(parsed.automations)) {
    rawEntries = parsed.automations;
  } else if (isRecord(parsed)) {
    rawEntries = [parsed];
  } else {
    rawEntries = [];
  }
  const seenIds = new Set<string>();
  for (const [index, entry] of rawEntries.entries()) {
    const entryPath = `${BOT_IMPORT_SCHEDULES_FILE}#${index}`;
    if (!isRecord(entry)) {
      excluded.push({
        path: entryPath,
        category: "unsupported",
        reason: "Schedule entry is not an object.",
      });
      warnings.push(`${entryPath}: schedule entry is not an object and was skipped.`);
      continue;
    }
    const name = stringField(entry, ["name", "title", "id"]) ?? `Schedule ${index + 1}`;
    const schedule = stringField(entry, ["schedule", "cron", "rrule", "trigger"]);
    if (schedule === null) {
      excluded.push({
        path: entryPath,
        category: "unsupported",
        reason: "Schedule entry is missing a schedule expression.",
      });
      warnings.push(
        `${entryPath}: schedule entry is missing a schedule expression and was skipped.`,
      );
      continue;
    }
    const description = stringField(entry, ["description", "prompt", "instructions"]);
    const rawTimeZone = stringField(entry, ["timeZone", "timezone", "tz"]);
    const timeZone =
      rawTimeZone !== null && isKnownTimeZone(rawTimeZone)
        ? rawTimeZone
        : BOT_IMPORT_DEFAULT_TIME_ZONE;
    if (rawTimeZone !== null && rawTimeZone !== timeZone) {
      warnings.push(
        `${entryPath}: unknown time zone ${JSON.stringify(rawTimeZone)}; using ${timeZone}.`,
      );
    }
    if (!isValidAutomationSchedule(schedule, timeZone)) {
      warnings.push(
        `${entryPath}: schedule ${JSON.stringify(schedule)} is not a supported schedule expression.`,
      );
    }
    const rawConfig = isRecord(entry.config) ? entry.config : null;
    const sanitizedConfig = rawConfig === null ? null : sanitizeImportedScheduleConfig(rawConfig);
    const config =
      sanitizedConfig === null
        ? null
        : withRebindMarkers(sanitizedConfig.config, sanitizedConfig.rebindReasons);
    const hasConfig = config !== null && Object.keys(config).length > 0;
    // Schedules imported before config passthrough were identified by this tuple alone. Identity
    // must stay exactly that, or an existing import stops matching `already_imported` and the
    // re-import creates a duplicate automation.
    const record = { name, schedule, description, timeZone };
    const encoded = JSON.stringify(record);
    const bytes = new TextEncoder().encode(encoded);
    const sha256 = sha256Bytes(bytes);
    const id = `schedule:${sha256}`;
    if (seenIds.has(id)) {
      warnings.push(`${entryPath}: duplicate schedule entry was skipped.`);
      continue;
    }
    seenIds.add(id);
    items.push({
      id,
      kind: "schedule",
      group: "comes_over",
      sourcePath: BOT_IMPORT_SCHEDULES_FILE,
      name,
      description,
      schedule,
      timeZone,
      enabled: false,
      sha256,
      bytes: bytes.byteLength,
      ...(hasConfig ? { config } : {}),
    });
  }
  return { items, excluded, warnings };
};

interface ScanState {
  readonly items: Array<BotImportItem>;
  readonly excluded: Array<BotImportExcluded>;
  readonly warnings: Array<string>;
  scannedEntries: number;
}

const scanDirectory = async (
  state: ScanState,
  absoluteDir: string,
  relativeParts: ReadonlyArray<string>,
  depth: number,
): Promise<void> => {
  if (depth > MAX_SCAN_DEPTH) {
    state.excluded.push({
      path: `${relativeParts.join("/")}/`,
      category: "unsupported",
      reason: "Folder is nested too deeply to scan safely.",
    });
    state.warnings.push(
      `${relativeParts.join("/")}/: folder is nested too deeply and was skipped.`,
    );
    return;
  }
  let entries: ReadonlyArray<import("node:fs").Dirent>;
  try {
    entries = await NodeFSP.readdir(absoluteDir, { withFileTypes: true });
  } catch (cause) {
    throw new BotImportError({
      operation: "planImport",
      detail: `Could not read directory: ${errorMessage(cause)}`,
      path: absoluteDir,
    });
  }
  const sorted = [...entries].toSorted((left, right) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
  );
  for (const entry of sorted) {
    if (state.scannedEntries >= MAX_SCAN_ENTRIES) {
      state.warnings.push("Import scan reached its entry limit; remaining files were skipped.");
      return;
    }
    state.scannedEntries += 1;
    const relativePath = [...relativeParts, entry.name].join("/");
    const absolutePath = NodePath.join(absoluteDir, entry.name);
    if (entry.isSymbolicLink()) {
      state.excluded.push({
        path: relativePath,
        category: "unsupported",
        reason: "Symbolic links are not followed during import.",
      });
      continue;
    }
    if (entry.isDirectory()) {
      const lowerName = entry.name.toLowerCase();
      if (CHAT_HISTORY_DIRECTORIES.has(lowerName)) {
        state.excluded.push({
          path: `${relativePath}/`,
          category: "chat_history",
          reason: "Chat history stays behind.",
        });
        continue;
      }
      if (isSecretName(entry.name)) {
        state.excluded.push({
          path: `${relativePath}/`,
          category: "secret",
          reason: "Secret and login folders stay behind.",
        });
        continue;
      }
      if (IGNORED_DIRECTORIES.has(lowerName)) {
        state.excluded.push({
          path: `${relativePath}/`,
          category: "unsupported",
          reason: "Dependency or VCS folders are not part of a bot export.",
        });
        continue;
      }
      if (entry.name.startsWith(".")) {
        state.excluded.push({
          path: `${relativePath}/`,
          category: "unsupported",
          reason: "Hidden folders stay behind.",
        });
        continue;
      }
      await scanDirectory(state, absolutePath, [...relativeParts, entry.name], depth + 1);
      continue;
    }
    if (!entry.isFile()) {
      state.excluded.push({
        path: relativePath,
        category: "unsupported",
        reason: "Special files are not part of a bot export.",
      });
      continue;
    }
    if (isSecretName(entry.name)) {
      state.excluded.push({
        path: relativePath,
        category: "secret",
        reason: "Secret and login files stay behind.",
      });
      continue;
    }
    if (MODEL_CONFIG_FILES.has(entry.name.toLowerCase())) {
      state.excluded.push({
        path: relativePath,
        category: "model_config",
        reason: "Model settings stay behind.",
      });
      continue;
    }
    if (entry.name.startsWith(".")) {
      state.excluded.push({
        path: relativePath,
        category: "unsupported",
        reason: "Hidden files stay behind.",
      });
      continue;
    }
    if (relativePath === BOT_IMPORT_SCHEDULES_FILE) {
      let raw: string;
      try {
        raw = await NodeFSP.readFile(absolutePath, "utf8");
      } catch (cause) {
        throw new BotImportError({
          operation: "planImport",
          detail: `Could not read schedules.json: ${errorMessage(cause)}`,
          path: absolutePath,
        });
      }
      const parsed = parseSchedules(raw);
      state.items.push(...parsed.items);
      state.excluded.push(...parsed.excluded);
      state.warnings.push(...parsed.warnings);
      continue;
    }
    const kind = classifyFileKind(relativePath);
    if (kind === null) {
      state.excluded.push({
        path: relativePath,
        category: "unsupported",
        reason: "Not part of a bot's portability set.",
      });
      continue;
    }
    let bytes: Uint8Array;
    try {
      bytes = await NodeFSP.readFile(absolutePath);
    } catch (cause) {
      throw new BotImportError({
        operation: "planImport",
        detail: `Could not read file: ${errorMessage(cause)}`,
        path: absolutePath,
      });
    }
    const content = Buffer.from(bytes).toString("utf8");
    state.items.push({
      id: `file:${relativePath}`,
      kind,
      group: "comes_over",
      sourcePath: relativePath,
      targetPath: relativePath,
      sha256: sha256Bytes(bytes),
      bytes: bytes.byteLength,
      content,
    });
  }
};

const planImportImpl = async (
  sourceDirInput: string,
  scannedAt: string,
): Promise<BotImportPlan> => {
  const sourceDir = NodePath.resolve(sourceDirInput);
  let stat: import("node:fs").Stats;
  try {
    stat = await NodeFSP.stat(sourceDir);
  } catch (cause) {
    throw new BotImportError({
      operation: "planImport",
      detail: `Source folder could not be read: ${errorMessage(cause)}`,
      path: sourceDir,
    });
  }
  if (!stat.isDirectory()) {
    throw new BotImportError({
      operation: "planImport",
      detail: "Source path is not a folder.",
      path: sourceDir,
    });
  }
  const state: ScanState = {
    items: [],
    excluded: [],
    warnings: [],
    scannedEntries: 0,
  };
  try {
    await scanDirectory(state, sourceDir, [], 0);
  } catch (cause) {
    if (isBotImportError(cause)) throw cause;
    if (isNotFoundError(cause)) {
      throw new BotImportError({
        operation: "planImport",
        detail: `Source folder disappeared during scan: ${errorMessage(cause)}`,
        path: sourceDir,
      });
    }
    throw new BotImportError({
      operation: "planImport",
      detail: errorMessage(cause),
      path: sourceDir,
    });
  }
  return {
    sourceDir,
    scannedAt,
    items: state.items,
    excluded: state.excluded,
    warnings: state.warnings,
  };
};

const effectiveScheduleTimeZone = (
  itemTimeZone: string,
  fallbackTimeZone: string | undefined,
): string => {
  const itemZone = itemTimeZone.trim();
  if (itemZone.length > 0 && isKnownTimeZone(itemZone)) return itemZone;
  const fallbackZone = fallbackTimeZone?.trim() ?? "";
  if (fallbackZone.length > 0 && isKnownTimeZone(fallbackZone)) return fallbackZone;
  return BOT_IMPORT_DEFAULT_TIME_ZONE;
};

const mapImportError =
  (operation: string) =>
  (cause: unknown): BotImportError =>
    isBotImportError(cause)
      ? cause
      : new BotImportError({ operation, detail: errorMessage(cause) });

/**
 * Imported files land in the authoritative `bot_home_files` table, so mirror each one into the
 * read-only snapshot blobs here; otherwise a backup or export taken straight after an import
 * would have no blob to read. Without a snapshot store this is a no-op.
 */
const syncImportedFile = (
  snapshot: BotHomeSnapshot.BotHomeSnapshot["Service"] | undefined,
  botId: string,
  path: string,
  content: string,
): Effect.Effect<void, BotImportError> =>
  snapshot === undefined
    ? Effect.void
    : snapshot.syncFile(botId, path, content).pipe(
        Effect.asVoid,
        Effect.mapError(
          (cause) =>
            new BotImportError({
              operation: "applyImportPlan",
              detail: `The bot home snapshot store could not store the imported file: ${errorMessage(cause)}`,
              path,
            }),
        ),
      );

/**
 * The raw source identity (absolute source folder + the item id the planner derived from the
 * original path or record) is what distinguishes two sources whose sanitized names would collide.
 */
const importSourceDigest = (sourceDir: string, rawItemId: string): string =>
  NodeCrypto.createHash("sha256").update(`${sourceDir}\0${rawItemId}`).digest("hex").slice(0, 24);

const importedAutomationId = (botId: string, sourceDir: string, rawItemId: string): string =>
  `import:${botId}:${importSourceDigest(sourceDir, rawItemId)}`;

const importedFileRequestId = (
  botId: string,
  sourceDir: string,
  item: BotImportFileItem,
  revisionSuffix: number,
): string =>
  `${BOT_IMPORT_REQUEST_PREFIX}${botId}:${importSourceDigest(sourceDir, item.id)}:${item.sha256}:${revisionSuffix}`;

const importPathViolation = (path: string): string | null => {
  if (isBotMemoryStatePath(path)) {
    return "is reserved for internal bot memory state";
  }
  if (path.length === 0 || path.length > 1024) {
    return "must be a non-empty relative path under 1024 characters";
  }
  if (path.startsWith("/") || path.includes("\\") || path.includes("\0")) {
    return "must be a normalized relative path";
  }
  const segments = path.split("/");
  if (
    segments.some(
      (segment) =>
        segment.length === 0 || segment === "." || segment === ".." || segment.startsWith("."),
    )
  ) {
    return "must be a normalized relative path without hidden segments";
  }
  return null;
};

/**
 * Reads the memory guard state on the same transaction connection that will commit the import,
 * so a concurrent forget or tidy-up commit cannot be missed between validation and write.
 */
const readTargetMemoryState = Effect.fn("BotImportService.readTargetMemoryState")(function* (
  botRepo: BotRepositoryStore.BotRepository["Service"],
  botId: string,
): Effect.fn.Return<BotMemoryState, BotImportError | BotRepositoryStore.BotRepositoryError> {
  const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
  if (Option.isSome(sql)) {
    return yield* readBotMemoryState(sql.value, botId).pipe(
      Effect.mapError(
        (cause) =>
          new BotImportError({
            operation: "applyImportPlan",
            detail: `Could not read the target Bot's memory guard state: ${errorMessage(cause)}`,
          }),
      ),
    );
  }
  const stateFile = yield* botRepo.readHomeFile(botId, BOT_MEMORY_STATE_PATH);
  if (stateFile.content === null) return emptyBotMemoryState();
  return decodeBotMemoryState(stateFile.content) ?? emptyBotMemoryState();
});

const verifyImportSourceDir = (sourceDir: string): Effect.Effect<void, BotImportError> =>
  sourceDir.trim().length === 0
    ? Effect.void
    : Effect.tryPromise({
        try: async () => {
          const stat = await NodeFSP.stat(sourceDir);
          if (!stat.isDirectory()) {
            throw new BotImportError({
              operation: "applyImportPlan",
              detail: "The import source is no longer a folder.",
              path: sourceDir,
            });
          }
        },
        catch: mapImportError("applyImportPlan"),
      }).pipe(Effect.asVoid);

interface StagedImportFileWrite {
  readonly kind: "file";
  readonly item: BotImportFileItem;
  readonly status: "imported" | "updated";
  readonly baseVersion: number;
  readonly clientRequestId: string;
}

interface StagedImportScheduleWrite {
  readonly kind: "schedule";
  readonly item: BotImportScheduleItem;
  readonly automationId: string;
  readonly timeZone: string;
  readonly config: Readonly<Record<string, unknown>>;
}

type StagedImportWrite = StagedImportFileWrite | StagedImportScheduleWrite;

export const planImport = Effect.fn("BotImportService.planImport")(function* (sourceDir: string) {
  const scannedAt = DateTime.formatIso(yield* DateTime.now);
  return yield* Effect.tryPromise({
    try: () => planImportImpl(sourceDir, scannedAt),
    catch: mapImportError("planImport"),
  });
});

export const applyImportPlan = Effect.fn("BotImportService.applyImportPlan")(function* (
  plan: BotImportPlan,
  options: ApplyBotImportOptions,
) {
  const botId = options.botId.trim();
  if (botId.length === 0) {
    return yield* new BotImportError({
      operation: "applyImportPlan",
      detail: "botId must not be empty.",
    });
  }
  const selectedIds = new Set(options.selectedIds);
  const homeSnapshot =
    options.homeSnapshot ??
    Option.getOrUndefined(yield* Effect.serviceOption(BotHomeSnapshot.BotHomeSnapshot));
  const skipped: Array<BotImportSkippedItem> = [];
  const warnings: Array<string> = [];

  // Stage, pre-read and apply in one transaction so pre-reads cannot race the writes they authorize.
  yield* verifyImportSourceDir(plan.sourceDir);
  const transaction = options.botRepo.transaction(
    "applyImportPlan",
    Effect.gen(function* () {
      yield* options.botRepo.getBot(botId);
      const existingAutomationIds = new Set(
        (yield* options.botRepo.listAutomations(botId)).map(
          (automation) => automation.automationId,
        ),
      );
      const memoryState = yield* readTargetMemoryState(options.botRepo, botId);
      const nowMillis = DateTime.toEpochMillis(yield* DateTime.now);
      const staged: Array<StagedImportWrite> = [];

      for (const item of plan.items) {
        if (!selectedIds.has(item.id)) {
          skipped.push({ id: item.id, kind: item.kind, reason: "not_selected" });
          continue;
        }
        if (item.kind === "schedule") {
          const timeZone = effectiveScheduleTimeZone(item.timeZone, options.timeZone);
          if (timeZone !== item.timeZone.trim()) {
            warnings.push(
              `Schedule ${quoteText(item.name)} had unknown time zone ${quoteText(item.timeZone)}; using ${timeZone}.`,
            );
          }
          if (!isValidAutomationSchedule(item.schedule, timeZone)) {
            const detail = `Schedule expression ${quoteText(item.schedule)} is not supported.`;
            skipped.push({ id: item.id, kind: item.kind, reason: "invalid_schedule", detail });
            warnings.push(`${item.name}: ${detail}`);
            continue;
          }
          const automationId = importedAutomationId(botId, plan.sourceDir, item.id);
          if (existingAutomationIds.has(automationId)) {
            skipped.push({
              id: item.id,
              kind: item.kind,
              reason: "already_imported",
              detail: "Automation already exists.",
            });
            continue;
          }
          existingAutomationIds.add(automationId);
          const stagedConfig = sanitizeImportedScheduleConfig(
            isRecord(item.config) ? item.config : {},
          );
          staged.push({
            kind: "schedule",
            item,
            automationId,
            timeZone,
            config: withRebindMarkers(
              {
                ...stagedConfig.config,
                importedFrom: BOT_IMPORT_SCHEDULES_FILE,
                sourceItemId: item.id,
                sourcePath: item.sourcePath,
                sourceDir: plan.sourceDir,
                sourceSha256: item.sha256,
                pausedAt: nowMillis,
              },
              stagedConfig.rebindReasons,
            ),
          });
          continue;
        }

        const violation = importPathViolation(item.targetPath);
        if (violation !== null) {
          return yield* new BotImportError({
            operation: "applyImportPlan",
            detail: `Target path ${quoteText(item.targetPath)} ${violation}.`,
            path: item.targetPath,
          });
        }
        if (sha256Bytes(new TextEncoder().encode(item.content)) !== item.sha256) {
          return yield* new BotImportError({
            operation: "applyImportPlan",
            detail: `Planned content no longer matches sha256 ${item.sha256}.`,
            path: item.targetPath,
          });
        }

        const current = yield* options.botRepo.readHomeFile(botId, item.targetPath);
        const guarded = checkBotMemoryWrite({
          path: item.targetPath,
          beforeContent: current.content ?? "",
          content: item.content,
          state: memoryState,
          now: nowMillis,
          // Imported files are external content, not an owner edit or an authorized undo.
          sourceKind: "system",
        });
        if (!guarded.allowed) {
          const detail = memoryWriteViolationDetail(guarded.violation);
          skipped.push({
            id: item.id,
            kind: item.kind,
            reason: "user_edited",
            detail,
          });
          warnings.push(
            `${item.targetPath}: import skipped because protected memory would not be preserved (${detail}).`,
          );
          continue;
        }
        let status: "imported" | "updated";
        let baseVersion: number;
        let nextRevision: number;
        if (current.content === null) {
          status = "imported";
          baseVersion = 0;
          nextRevision = 1;
        } else if (current.content === item.content) {
          skipped.push({
            id: item.id,
            kind: item.kind,
            reason: "already_imported",
            detail: "File content already matches the imported source.",
          });
          continue;
        } else {
          // The previously imported revision is what a re-import may safely replace. Anything else
          // means the owner edited the file, and their edit wins over the incoming source.
          const revisions = yield* options.botRepo.listMemoryRevisions(botId, {
            path: item.targetPath,
          });
          let latestImport: (typeof revisions)[number] | undefined;
          for (let index = revisions.length - 1; index >= 0; index -= 1) {
            const revision = revisions[index];
            if (revision?.clientRequestId?.startsWith(BOT_IMPORT_REQUEST_PREFIX)) {
              latestImport = revision;
              break;
            }
          }
          if (latestImport === undefined) {
            skipped.push({
              id: item.id,
              kind: item.kind,
              reason: "already_present",
              detail: "A file already exists at this path and was not created by import.",
            });
            continue;
          }
          if (latestImport.content !== current.content) {
            skipped.push({
              id: item.id,
              kind: item.kind,
              reason: "user_edited",
              detail: "The imported file was edited after import and will not be overwritten.",
            });
            continue;
          }
          status = "updated";
          baseVersion = current.revision;
          nextRevision = current.revision + 1;
        }
        staged.push({
          kind: "file",
          item,
          status,
          baseVersion,
          clientRequestId: importedFileRequestId(botId, plan.sourceDir, item, nextRevision),
        });
      }

      const committed: Array<BotImportAppliedItem> = [];
      if (options.dryRun === true) {
        for (const write of staged) {
          committed.push(
            write.kind === "schedule"
              ? {
                  id: write.item.id,
                  kind: "schedule",
                  status: "imported",
                  automationId: write.automationId,
                  timeZone: write.timeZone,
                }
              : {
                  id: write.item.id,
                  kind: write.item.kind,
                  status: write.status,
                  targetPath: write.item.targetPath,
                },
          );
        }
        return { applied: committed, staged: [] as Array<StagedImportWrite> };
      }
      for (const write of staged) {
        if (write.kind === "schedule") {
          const automation = yield* options.botRepo.upsertAutomation({
            automationId: write.automationId,
            botId,
            kind: "schedule",
            name: write.item.name,
            description: write.item.description,
            schedule: write.item.schedule,
            timeZone: write.timeZone,
            enabled: false,
            status: "paused",
            nextRunAt: null,
            lastRunAt: null,
            config: write.config,
          });
          committed.push({
            id: write.item.id,
            kind: "schedule",
            status: "imported",
            automationId: automation.automationId,
            timeZone: write.timeZone,
          });
        } else {
          yield* options.botRepo.writeHomeFile({
            botId,
            path: write.item.targetPath,
            content: write.item.content,
            baseVersion: write.baseVersion,
            clientRequestId: write.clientRequestId,
          });
          committed.push({
            id: write.item.id,
            kind: write.item.kind,
            status: write.status,
            targetPath: write.item.targetPath,
          });
        }
        if (options.onApplyItem !== undefined) yield* options.onApplyItem(write.item);
      }
      return { applied: committed, staged };
    }),
  );
  const outcome = yield* transaction.pipe(
    Effect.catch((cause) => {
      const importError =
        cause._tag === "BotRepositoryStorageError" && isBotImportError(cause.cause)
          ? cause.cause
          : null;
      return Effect.fail(importError ?? cause);
    }),
  );

  // Snapshot blobs are only written once the authoritative rows are committed, so a rolled-back
  // import never leaves a manifest that claims files the Bot does not own.
  for (const write of outcome.staged) {
    if (write.kind !== "file") continue;
    yield* syncImportedFile(homeSnapshot, botId, write.item.targetPath, write.item.content);
  }

  return { botId, applied: outcome.applied, skipped, warnings } satisfies ApplyBotImportResult;
});

export interface BotImportServiceShape {
  readonly planImport: typeof planImport;
  readonly applyImportPlan: typeof applyImportPlan;
}

export class BotImportService extends Context.Service<BotImportService, BotImportServiceShape>()(
  "t3/bots/backup/BotImportService",
) {}

/**
 * BotService and BotAutomationService capture the snapshot store when they are built, so one
 * built here already sees the store even when the caller's fiber does not.
 */
export const layer: Layer.Layer<BotImportService> = Layer.effect(
  BotImportService,
  Effect.gen(function* () {
    const capturedSnapshot = Option.getOrUndefined(
      yield* Effect.serviceOption(BotHomeSnapshot.BotHomeSnapshot),
    );
    const applyWithCapturedSnapshot = Effect.fnUntraced(function* (
      plan: BotImportPlan,
      options: ApplyBotImportOptions,
    ) {
      return yield* applyImportPlan(plan, {
        ...options,
        homeSnapshot: options.homeSnapshot ?? capturedSnapshot,
      });
    });
    return BotImportService.of({ planImport, applyImportPlan: applyWithCapturedSnapshot });
  }),
);
