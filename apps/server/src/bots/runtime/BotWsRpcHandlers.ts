import * as Context from "effect/Context";
import * as RpcGroup from "effect/rpc/RpcGroup";
import type * as Rpc from "effect/rpc/Rpc";
import { BotWsRpcGroup } from "@t3tools/contracts/rpc";
import * as Cause from "effect/Cause";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as PeerLinks from "../../peer/PeerLinks.ts";
import { rebindHomeAuthority } from "../sync/BotHomeAuthority.ts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import {
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type AuthEnvironmentScope,
  EnvironmentAuthorizationError,
} from "@t3tools/contracts/auth";
import {
  CommandId,
  ProjectId,
  RunId,
  ThreadId,
  EnvironmentId,
} from "@t3tools/contracts/baseSchemas";
import { BotId } from "@t3tools/contracts/botMcp";
import {
  BotFolderId,
  type BotRpcError,
  BotConflictError,
  BotNotFoundError,
  BotValidationError,
} from "@t3tools/contracts/bots";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { PeerLinkSummary } from "@t3tools/contracts/peerLink";
import { BotRuntimeError, type BotWorkspaceGetInput, WS_METHODS } from "@t3tools/contracts/rpc";
import * as ServerConfig from "../../config.ts";
import * as BotConversationService from "./BotConversationService.ts";
import * as BotAnswerService from "./BotAnswerService.ts";
import * as BotExecutionService from "../execution/BotExecutionService.ts";
import * as BotRuntimeLayer from "./BotRuntimeLayer.ts";
import {
  botNow,
  type BotExternalWait,
  type BotItemNeedInput,
  type BotNeed,
} from "../domain/botNow.ts";
import * as BotAutomationService from "../automations/BotAutomationService.ts";
import * as BotBackupService from "../backup/BotBackupService.ts";
import * as BotImportService from "../backup/BotImportService.ts";
import * as LocalConnectorHostService from "../connectors/LocalConnectorHostService.ts";
import * as BotGroupService from "../groups/BotGroupService.ts";
import * as BotHandoffService from "../handoff/BotHandoffService.ts";
import * as BotActionOutbox from "../outbox/BotActionOutbox.ts";
import * as BotOffers from "../offers/BotOffers.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotHomeWriteIntent from "../store/BotHomeWriteIntent.ts";
import * as BotService from "./BotService.ts";
import * as BotWebhookService from "../webhooks/BotWebhookService.ts";
import * as ThreadControlStore from "../control/ThreadControlStore.ts";
import * as BotCoordinatorSwitch from "../sync/BotCoordinatorSwitch.ts";
import * as BotHomeSnapshot from "../sync/BotHomeSnapshot.ts";
import * as BotSwitchRequest from "../sync/BotSwitchRequest.ts";
import * as BotTurnRouter from "./BotTurnRouter.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadCommandExecutor from "../../orchestration-v2/ThreadCommandExecutor.ts";
import * as CommandReceiptStore from "../../orchestration-v2/CommandReceiptStore.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ProviderInstanceRegistry from "../../provider/ProviderInstanceRegistry.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import { rpcAuthorizationError } from "../../auth/RpcAuthorization.ts";
import * as SqlClient from "effect/sql/SqlClient";
import * as BotChatHistoryMirror from "./BotChatHistoryMirror.ts";

/** Bot-only RPC group, built directly from contracts to avoid importing ws.ts. */
export const BotOnlyWsRpcGroup = BotWsRpcGroup;
type BotOnlyWsRpc = RpcGroup.Rpcs<typeof BotOnlyWsRpcGroup>;

const DEFAULT_CHAT_HISTORY_LIMIT = 200;
const MAX_CHAT_HISTORY_LIMIT = 500;

const authorizeBotScope = <A, E, R>(
  currentSession: EnvironmentAuth.AuthenticatedSession,
  requiredScopes: ReadonlyArray<AuthEnvironmentScope>,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E | EnvironmentAuthorizationError, R> => {
  const missing = requiredScopes.find((scope) => !currentSession.scopes.includes(scope));
  return missing === undefined ? effect : Effect.fail(rpcAuthorizationError(missing));
};

const botErrorMessage = (cause: unknown): string => {
  if (cause instanceof Error && cause.message.length > 0) return cause.message;
  if (
    typeof cause === "object" &&
    cause !== null &&
    "message" in cause &&
    typeof (cause as { readonly message?: unknown }).message === "string"
  ) {
    const message = (cause as { readonly message: string }).message;
    if (message.length > 0) return message;
  }
  return String(cause);
};

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Turns the peer link list into the source machine's reachability for switch preflight and move.
 * An expired auth token or a missing link stays `unknown`, never proof that the source is offline.
 */
const resolvePeerSourceReachability = (
  localMachineId: string,
  sourceMachineId: string,
  links: ReadonlyArray<PeerLinkSummary>,
): BotCoordinatorSwitch.SwitchSourceReachability => {
  if (sourceMachineId.length === 0) return "unknown";
  if (sourceMachineId === localMachineId) return "reachable";
  const status = links.find((link) => String(link.environmentId) === sourceMachineId)?.status;
  if (status === "reachable") return "reachable";
  if (status === "unreachable") return "unreachable";
  return "unknown";
};

/**
 * Validates the untyped `template: Schema.Unknown` payload against `BotCustomTemplateDefinition`
 * before it is persisted, so malformed shapes never surface later when creating a bot from it.
 */
const validateCustomTemplateDefinition = (
  value: unknown,
): Effect.Effect<BotService.BotCustomTemplateDefinition, BotValidationError> => {
  const fail = (message: string) =>
    Effect.fail(new BotValidationError({ field: "template", message }));
  if (!isPlainRecord(value)) return fail("Template must be a plain object.");
  if (value.soul !== undefined && typeof value.soul !== "string") {
    return fail("Template soul must be a string.");
  }
  if (value.memory !== undefined && typeof value.memory !== "string") {
    return fail("Template memory must be a string.");
  }
  if (value.skills !== undefined) {
    if (!Array.isArray(value.skills)) return fail("Template skills must be an array.");
    for (const [index, entry] of value.skills.entries()) {
      if (typeof entry === "string") {
        if (entry.trim().length === 0) {
          return fail(`Template skills[${index}] must not be empty.`);
        }
        continue;
      }
      if (!isPlainRecord(entry)) {
        return fail(
          `Template skills[${index}] must be a skill name or a { name, content } object.`,
        );
      }
      if (typeof entry.name !== "string" || entry.name.trim().length === 0) {
        return fail(`Template skills[${index}].name must be a non-empty string.`);
      }
      if (typeof entry.content !== "string" || entry.content.trim().length === 0) {
        return fail(`Template skills[${index}].content must be a non-empty string.`);
      }
    }
  }
  if (value.schedules !== undefined) {
    if (!Array.isArray(value.schedules)) return fail("Template schedules must be an array.");
    for (const [index, entry] of value.schedules.entries()) {
      if (!isPlainRecord(entry)) {
        return fail(`Template schedules[${index}] must be an object.`);
      }
      for (const field of ["id", "when", "what", "rrule", "prompt"] as const) {
        const fieldValue = entry[field];
        if (typeof fieldValue !== "string" || fieldValue.trim().length === 0) {
          return fail(`Template schedules[${index}].${field} must be a non-empty string.`);
        }
      }
      if (entry.enabledByDefault !== false) {
        return fail(`Template schedules[${index}].enabledByDefault must be false.`);
      }
    }
  }
  return Effect.succeed(value as unknown as BotService.BotCustomTemplateDefinition);
};

/** Comments per item kept in a workspace snapshot; enough for the first screen of every item. */
const BOT_WORKSPACE_ITEM_COMMENT_LIMIT = 20;
/** Recent action trace rows shipped with the snapshot, frozen ones included. */
const BOT_WORKSPACE_ACTION_LIMIT = 20;
const BOT_WORKSPACE_UNDELIVERED_RESULT_LIMIT = 20;
/** `bot_changes` reads stay bounded; a client keeps paging with the seq it last saw. */
const BOT_CHANGES_DEFAULT_LIMIT = 200;
const BOT_CHANGES_MAX_LIMIT = 500;

interface BotChangeRow {
  readonly seq: number;
  readonly resource_kind: string;
  readonly resource_id: string;
  readonly bot_id: string | null;
  readonly version: number;
  readonly deleted: number;
  readonly created_at: string;
}

interface BotNowLike {
  readonly needsYou: number;
  readonly working: number;
  readonly needs: ReadonlyArray<{
    readonly kind: string;
    readonly key: string;
    readonly title?: string | undefined;
    readonly chatId?: string | undefined;
  }>;
  readonly passiveWaits: ReadonlyArray<{
    readonly key: string;
    readonly label: string;
    readonly chatId?: string | undefined;
  }>;
}

const toBotNowView = (now: BotNowLike) => ({
  needsYou: now.needsYou,
  working: now.working,
  needs: now.needs.map((need) => ({
    kind: need.kind,
    key: need.key,
    title: need.title ?? null,
    chatId: need.chatId ?? null,
  })),
  passiveWaits: now.passiveWaits.map((wait) => ({
    key: wait.key,
    label: wait.label,
    chatId: wait.chatId ?? null,
  })),
});

const toBotRecordView = (
  bot: BotRepository.BotRecord,
  defaults: BotConversationService.BotModelDefaultsView = {},
) => ({
  botId: BotId.make(bot.botId),
  name: bot.name,
  templateId: bot.templateId,
  status: bot.status,
  pausedAt: bot.pausedAt,
  activeEpoch: bot.activeEpoch,
  defaultMachine: bot.defaultMachine,
  projectBindings: bot.projectBindings,
  mascot: bot.mascot,
  folderId: bot.folderId === null ? null : BotFolderId.make(bot.folderId),
  position: bot.position,
  pinned: bot.pinned,
  ...(defaults.botDefaultModelSelection === undefined
    ? {}
    : { botDefaultModelSelection: defaults.botDefaultModelSelection }),
  ...(defaults.workerDefaultModelSelection === undefined
    ? {}
    : { workerDefaultModelSelection: defaults.workerDefaultModelSelection }),
  createdAt: bot.createdAt,
  updatedAt: bot.updatedAt,
});

const toBotHomeWriteIntentView = (intent: BotHomeWriteIntent.BotHomeWriteIntent) => ({
  intentId: intent.intentId,
  botId: BotId.make(intent.botId),
  path: intent.path,
  baseVersion: intent.baseVersion,
  content: intent.content,
  clientRequestId: intent.clientRequestId,
  status: intent.status,
  source: intent.source,
  attemptCount: intent.attemptCount,
  conflictReason: intent.conflictReason,
  lastError: intent.lastError,
  committedRevision: intent.committedRevision,
  executionEnvironmentId: intent.executionEnvironmentId,
  executionEpoch: intent.executionEpoch,
  createdAt: intent.createdAt,
  updatedAt: intent.updatedAt,
  committedAt: intent.committedAt,
});

const lookAroundScheduleFromSetting = (
  setting: BotAutomationService.BotLookAroundSetting | null,
): string => {
  const schedule = setting?.schedule?.trim();
  if (schedule !== undefined && schedule.length > 0) return schedule;
  switch (setting?.every) {
    case "every-2h":
      return "0 */2 * * *";
    case "twice-daily":
      return "0 9,21 * * *";
    case "mornings":
      return "0 9 * * *";
    case "every-4h":
      return "0 */4 * * *";
    default:
      return "0 9 * * *";
  }
};

const tidyUpScheduleFromSetting = (
  setting: BotAutomationService.BotTidyUpSetting | null,
): string => {
  const schedule = setting?.schedule?.trim();
  if (schedule !== undefined && schedule.length > 0) return schedule;
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(setting?.at ?? "03:00");
  if (match === null) return "0 3 * * *";
  return `${Number(match[2])} ${Number(match[1])} * * *`;
};

const toBotProactiveSettingsView = (
  botId: string,
  settings: BotAutomationService.BotProactiveSettingsRecord | null,
) => ({
  botId: BotId.make(botId),
  lookAround: {
    enabled: settings?.lookAround?.on ?? false,
    schedule: lookAroundScheduleFromSetting(settings?.lookAround ?? null),
    focus: settings?.lookAround?.focus ?? "",
  },
  tidyUp: {
    enabled: settings?.tidyUp?.on ?? false,
    schedule: tidyUpScheduleFromSetting(settings?.tidyUp ?? null),
  },
  lastTidyRevisionId: settings?.lastTidyRevisionId ?? null,
  updatedAt: settings?.updatedAt ?? null,
});

/** A once trigger stores its instant in `config.once.by`; every preset round-trips via `schedule`. */
const toBotAutomationView = (automation: BotRepository.AutomationRecord) => {
  const onceConfig =
    typeof automation.config.once === "object" &&
    automation.config.once !== null &&
    !Array.isArray(automation.config.once)
      ? (automation.config.once as { readonly by?: unknown })
      : undefined;
  const onceAt =
    automation.kind === "once" &&
    typeof onceConfig?.by === "number" &&
    Number.isFinite(onceConfig.by)
      ? DateTime.formatIso(DateTime.makeUnsafe(onceConfig.by))
      : null;
  const schedule =
    automation.kind === "once"
      ? onceAt === null
        ? automation.schedule
        : `once:${onceAt}`
      : automation.kind === "event" && automation.eventSource !== null
        ? `event:${automation.eventSource}`
        : automation.schedule;
  return {
    ...automation,
    schedule,
    eventSource: automation.eventSource,
    onceAt,
  };
};

const toBotSuggestionView = (suggestion: BotAutomationService.BotAutomationSuggestionRecord) => ({
  suggestionId: suggestion.suggestionId,
  botId: BotId.make(suggestion.botId),
  runId: suggestion.runId,
  title: suggestion.title,
  why: suggestion.why,
  ask: suggestion.ask,
  link: suggestion.link,
  source: suggestion.source,
  status: suggestion.status,
  createdAt: suggestion.createdAt,
  resolvedAt: suggestion.resolvedAt,
});

const toBotAutomationRunView = (run: BotAutomationService.BotAutomationRunRecord) => ({
  ...run,
  status: run.status === "failed" ? ("dispatch_failed" as const) : run.status,
});

/**
 * Native run state of a worker thread. It is never inferred from the thread's control state:
 * a `user_taken_over` thread can still be idle, and a `bot_managed` one can be waiting.
 */
type BotWorkerRunStatus = "running" | "waiting" | "idle" | "completed" | "failed" | "unknown";

const botWorkerRunFields = (
  shell: OrchestrationV2ThreadShell | null,
): { readonly runStatus: BotWorkerRunStatus; readonly latestRunId: string | null } => {
  if (shell === null) return { runStatus: "unknown", latestRunId: null };
  const latestRunId = shell.latestRunId === null ? null : String(shell.latestRunId);
  switch (shell.status) {
    case "preparing":
    case "queued":
    case "starting":
    case "running":
      return { runStatus: "running", latestRunId };
    case "waiting":
      return { runStatus: "waiting", latestRunId };
    case "completed":
      return { runStatus: "completed", latestRunId };
    case "failed":
      return { runStatus: "failed", latestRunId };
    case "idle":
    case "interrupted":
    case "cancelled":
    case "rolled_back":
      return { runStatus: "idle", latestRunId };
    default:
      return { runStatus: "unknown", latestRunId };
  }
};

/**
 * The `getBotNow` aggregation over rows the snapshot already read in one transaction: calling
 * `BotService.getBotNow` there would read the same rows again outside that view.
 */
const buildReadOnlyBotNow = (
  items: ReadonlyArray<BotRepository.ItemRecord>,
  waits: ReadonlyArray<BotRepository.WaitRecord>,
  homeChatId: string | undefined,
) => {
  const itemNeeds: BotItemNeedInput[] = [];
  for (const item of items) {
    if (item.status !== "needs_you" && item.status !== "waiting") continue;
    itemNeeds.push({
      key: item.itemId,
      status: item.status,
      title: item.title,
      ...(item.chatId === null ? {} : { chatId: item.chatId }),
    });
  }
  const externalWaits: BotExternalWait[] = [];
  const waitAsks: BotNeed[] = [];
  for (const wait of waits) {
    const ask = typeof wait.metadata.ask === "string" ? wait.metadata.ask : wait.kind;
    const chatId = wait.chatId ?? undefined;
    if (ask === "approval") {
      const tool = typeof wait.metadata.tool === "string" ? wait.metadata.tool : undefined;
      waitAsks.push({
        kind: "approval",
        key: `wait:${wait.waitId}`,
        title: wait.reason,
        ...(chatId === undefined ? {} : { chatId }),
        ...(tool === undefined ? {} : { tool }),
      });
      continue;
    }
    if (ask === "decision") {
      waitAsks.push({
        kind: "decision",
        key: `wait:${wait.waitId}`,
        title: wait.reason,
        ...(chatId === undefined ? {} : { chatId }),
      });
      continue;
    }
    if (ask === "owner-action") {
      waitAsks.push({
        kind: "owner-action",
        key: `wait:${wait.waitId}`,
        title: wait.reason,
        ...(chatId === undefined ? {} : { chatId }),
      });
      continue;
    }
    externalWaits.push({
      key: `wait:${wait.waitId}`,
      label: wait.reason,
      reason: wait.reason,
      ...(chatId === undefined ? {} : { chatId }),
    });
  }
  return botNow({
    items: itemNeeds,
    asks: waitAsks,
    externalWaits,
    ...(homeChatId === undefined ? {} : { homeChatId }),
  });
};

interface WsBotItemRow {
  readonly item_id: string;
  readonly bot_id: string;
  readonly chat_id: string | null;
  readonly number: number;
  readonly client_request_id: string | null;
  readonly title: string;
  readonly description: string | null;
  readonly done_means: string | null;
  readonly status: string;
  readonly version: number;
  readonly snoozed_until: string | null;
  readonly close_note: string | null;
  readonly last_activity_at: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly closed_at: string | null;
}

const toWsItemStatus = (value: string): BotRepository.ItemStatus =>
  (BotRepository.ITEM_STATUSES as ReadonlyArray<string>).includes(value)
    ? (value as BotRepository.ItemStatus)
    : "planned";

const toWsBotItemRecord = (row: WsBotItemRow): BotRepository.ItemRecord => ({
  itemId: row.item_id,
  botId: row.bot_id,
  chatId: row.chat_id,
  number: Number(row.number),
  clientRequestId: row.client_request_id,
  title: row.title,
  description: row.description,
  doneMeans: row.done_means,
  status: toWsItemStatus(row.status),
  version: Number(row.version),
  snoozedUntil: row.snoozed_until,
  closeNote: row.close_note,
  lastActivityAt: row.last_activity_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  closedAt: row.closed_at,
});

interface WsBotWaitRow {
  readonly wait_id: string;
  readonly bot_id: string;
  readonly chat_id: string | null;
  readonly item_id: string | null;
  readonly kind: string;
  readonly reason: string;
  readonly status: string;
  readonly due_at: string | null;
  readonly resolution: string | null;
  readonly metadata_json: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly resolved_at: string | null;
}

const parseWsMetadata = (value: string): Readonly<Record<string, unknown>> => {
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
};

const parseWsJsonObject = (value: string): Readonly<Record<string, unknown>> | null => {
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

const wsNonEmptyString = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

type WsWorkerReportKind = "progress" | "completed" | "failed" | "needs_input";

const WS_WORKER_REPORT_KINDS: ReadonlySet<string> = new Set([
  "progress",
  "completed",
  "failed",
  "needs_input",
]);

const parseWsWorkerReportKind = (value: unknown): WsWorkerReportKind | null =>
  typeof value === "string" && WS_WORKER_REPORT_KINDS.has(value)
    ? (value as WsWorkerReportKind)
    : null;

interface WsWorkerCorrelationRow {
  readonly worker_id: string;
  readonly outbox_action_id: string;
  readonly binding_id: string;
  readonly dispatch_id: string;
  readonly item_id: string;
  readonly control_state: string | null;
}

interface WsWorkerCorrelationIndex {
  readonly byWorkerId: ReadonlyMap<string, WsWorkerCorrelationRow>;
  readonly byOutboxActionId: ReadonlyMap<string, WsWorkerCorrelationRow>;
  readonly byBindingId: ReadonlyMap<string, WsWorkerCorrelationRow>;
}

interface WsActionCorrelationSource {
  readonly actionId: string;
  readonly operationId: string | null;
  readonly commandType: string;
  readonly status: string;
  readonly itemId: string | null;
  readonly bindingId: string | null;
  readonly payloadJson: string;
}

/**
 * Correlates a worker dispatch with its reports without guessing from comments or item status.
 * The binding id is minted per worker dispatch (including a sequential re-dispatch of the same
 * thread), so it is the shared, collision-free delegation id; payload fields override it when a
 * caller persists them explicitly.
 */
const wsActionCorrelationFields = (
  source: WsActionCorrelationSource,
  workers: WsWorkerCorrelationIndex,
) => {
  const payload = parseWsJsonObject(source.payloadJson);
  const payloadWorkerId = wsNonEmptyString(payload?.["workerId"]);
  const payloadItemId = wsNonEmptyString(payload?.["itemId"]);
  const payloadDelegationId = wsNonEmptyString(payload?.["delegationId"]);
  const payloadReportKind =
    payload === null
      ? null
      : (parseWsWorkerReportKind(payload["reportKind"]) ??
        parseWsWorkerReportKind(payload["kind"]));
  const rowBindingId = wsNonEmptyString(source.bindingId);
  const worker =
    (payloadWorkerId === null ? undefined : workers.byWorkerId.get(payloadWorkerId)) ??
    workers.byOutboxActionId.get(source.actionId) ??
    (rowBindingId === null ? undefined : workers.byBindingId.get(rowBindingId));
  const commandType = source.commandType.trim();
  const isWorkerDispatch =
    commandType === "bot.worker.dispatch" || commandType === "worker.dispatch";
  const isWorkerReport = commandType === "worker.report";
  const isWorkerAction = isWorkerDispatch || isWorkerReport;
  const workerId = isWorkerAction
    ? (payloadWorkerId ?? wsNonEmptyString(worker?.worker_id) ?? null)
    : null;
  const itemId =
    wsNonEmptyString(source.itemId) ?? payloadItemId ?? wsNonEmptyString(worker?.item_id) ?? null;
  const delegationId = !isWorkerAction
    ? null
    : (payloadDelegationId ??
      rowBindingId ??
      wsNonEmptyString(worker?.binding_id) ??
      wsNonEmptyString(worker?.dispatch_id) ??
      (isWorkerDispatch ? wsNonEmptyString(source.operationId) : null));
  const reportKind = isWorkerReport ? payloadReportKind : null;
  const reportConfirmed =
    isWorkerReport &&
    (source.status === "accepted" || source.status === "completed") &&
    payload !== null &&
    payloadWorkerId !== null &&
    payloadReportKind !== null &&
    itemId !== null &&
    worker !== undefined &&
    delegationId !== null &&
    worker.control_state !== "user_taken_over";
  return {
    itemId,
    workerId,
    delegationId,
    reportKind,
    reportConfirmed,
  };
};

const toWsWaitStatus = (value: string): BotRepository.WaitStatus =>
  (BotRepository.WAIT_STATUSES as ReadonlyArray<string>).includes(value)
    ? (value as BotRepository.WaitStatus)
    : "active";

const toWsBotWaitRecord = (row: WsBotWaitRow): BotRepository.WaitRecord => ({
  waitId: row.wait_id,
  botId: row.bot_id,
  chatId: row.chat_id,
  itemId: row.item_id,
  kind: row.kind,
  reason: row.reason,
  status: toWsWaitStatus(row.status),
  dueAt: row.due_at,
  resolution: row.resolution,
  metadata: parseWsMetadata(row.metadata_json),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  resolvedAt: row.resolved_at,
});

interface WsBotItemCommentRow {
  readonly comment_id: string;
  readonly item_id: string;
  readonly client_request_id: string | null;
  readonly author_kind: string;
  readonly author_id: string | null;
  readonly body: string;
  readonly created_at: string;
}

const toWsAuthorKind = (value: string): BotRepository.ItemAuthorKind =>
  (BotRepository.ITEM_AUTHOR_KINDS as ReadonlyArray<string>).includes(value)
    ? (value as BotRepository.ItemAuthorKind)
    : "system";

const toWsBotItemCommentRecord = (row: WsBotItemCommentRow): BotRepository.ItemCommentRecord => ({
  commentId: row.comment_id,
  itemId: row.item_id,
  clientRequestId: row.client_request_id,
  authorKind: toWsAuthorKind(row.author_kind),
  authorId: row.author_id,
  body: row.body,
  createdAt: row.created_at,
});

export const layerBotOnlyWsRpc = (currentSession: EnvironmentAuth.AuthenticatedSession) =>
  Layer.effectContext(
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const botRepository = yield* BotRepository.BotRepository;
      const bots = yield* BotService.BotService;
      const botConversation = yield* BotConversationService.BotConversationService;
      const threadControl = yield* ThreadControlStore.ThreadControlStore;
      const botAutomation = yield* BotAutomationService.BotAutomationService;
      const botBackup = yield* BotBackupService.BotBackupService;
      const botImport = yield* BotImportService.BotImportService;
      const botConnectors = yield* LocalConnectorHostService.LocalConnectorHostService;
      const botGroups = yield* BotGroupService.BotGroupService;
      const botHandoff = yield* BotHandoffService.BotHandoffService;
      const botCoordinatorSwitch = yield* BotCoordinatorSwitch.BotCoordinatorSwitch;
      const botHomeSnapshot = yield* BotHomeSnapshot.BotHomeSnapshot;
      const botDatabase = yield* BotPersistence.BotDatabase;
      const botOutbox = yield* BotActionOutbox.BotActionOutbox;
      const random = yield* SecureRandom.SecureRandom;
      const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
      const providerInstances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
      const projectStore = yield* ProjectStore.ProjectStoreV2;
      const peerLinks = yield* PeerLinks.PeerLinks;
      const threadManagement = yield* ThreadManagementService.ThreadManagementService;
      const config = yield* ServerConfig.ServerConfig;
      const botAnswer = yield* BotAnswerService.BotAnswerService;
      const botWebhooksOption = yield* Effect.serviceOption(BotWebhookService.BotWebhookService);
      const currentEnvironmentId = yield* serverEnvironment.getEnvironmentId;
      const threadCommandExecutor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      // An explicit local control transition serializes with message.dispatch on the same
      // thread, so a takeover and the bot send it must quarantine cannot interleave.
      const localThreadLock = <A, E, R>(
        environmentId: EnvironmentId,
        threadId: ThreadId,
        effect: Effect.Effect<A, E, R>,
      ): Effect.Effect<A, E, R> =>
        String(environmentId) === String(currentEnvironmentId)
          ? threadCommandExecutor.withLock(threadId, effect)
          : effect;
      // The RPC surface only rechecks and traces actions; claiming and dispatching stay in the
      // background tick, which owns the target transport adapters.
      const botExecution = BotExecutionService.makeBotExecutionService({
        environmentId: currentEnvironmentId,
        outbox: botOutbox,
        receipts: Option.getOrUndefined(
          yield* Effect.serviceOption(CommandReceiptStore.CommandReceiptStoreV2),
        ),
        // A frozen `handoff.notify` recheck that finds its real receipt promotes the handoff.
        handoffs: botHandoff,
        readControl: (threadId) =>
          threadControl.getState(currentEnvironmentId, ThreadId.make(threadId)),
        listActiveBots: () => Effect.succeed([]),
        resolveTarget: () =>
          Effect.succeed({
            kind: "rejected" as const,
            reason: "A bot RPC never dispatches outbox actions.",
          }),
        dispatch: () =>
          Effect.fail(
            new BotExecutionService.BotExecutionDispatchError({
              reason: "A bot RPC never dispatches outbox actions.",
              disposition: "target_rejected",
            }),
          ),
      });

      const botRead = <A, E extends { readonly _tag: string }, R>(
        effect: Effect.Effect<A, E, R>,
      ): Effect.Effect<A, BotRpcError | BotRuntimeError | EnvironmentAuthorizationError, R> =>
        authorizeBotScope(
          currentSession,
          [AuthOrchestrationReadScope],
          BotRuntimeLayer.asBotRpc(effect),
        );
      const mapBotGroupValidation = <A, R>(
        effect: Effect.Effect<A, BotGroupService.BotGroupServiceError, R>,
      ): Effect.Effect<
        A,
        | Exclude<BotGroupService.BotGroupServiceError, BotGroupService.BotGroupValidationError>
        | BotValidationError,
        R
      > =>
        effect.pipe(
          Effect.catchTags({
            BotGroupValidationError: (error) =>
              Effect.fail(new BotValidationError({ field: error.field, message: error.message })),
          }),
        );
      const botCallerNamespace =
        currentSession.subject.trim().length > 0 ? `ws:${currentSession.subject.trim()}` : "ws";
      // A maintenance restore swaps every live bot table; a write that starts during it would
      // race the swap, so it fails fast and the client retries once the restore completes.
      const withBotMaintenanceWrite = Effect.fn("ws.withBotMaintenanceWrite")(function* <A, E, R>(
        effect: Effect.Effect<A, E, R>,
      ) {
        const maintenanceGate = yield* Effect.serviceOption(BotRuntimeLayer.BotMaintenanceGate);
        if (Option.isNone(maintenanceGate)) return yield* effect;
        return yield* maintenanceGate.value.runWrite(
          effect,
          () =>
            new BotConflictError({
              message:
                "Bot database maintenance restore is in progress; retry after restore completes.",
              code: "maintenance_restore_in_progress",
            }),
        );
      });
      const botWrite = <A, E extends { readonly _tag: string }, R>(
        effect: Effect.Effect<A, E, R>,
      ): Effect.Effect<A, BotRpcError | BotRuntimeError | EnvironmentAuthorizationError, R> =>
        authorizeBotScope(
          currentSession,
          [AuthOrchestrationOperateScope],
          withBotMaintenanceWrite(BotRuntimeLayer.asBotRpc(effect)),
        );
      const requireBotWebhooks = Effect.fromOption(
        botWebhooksOption,
        () =>
          new BotRuntimeError({
            message: "Bot webhooks are unavailable on this server.",
          }),
      );
      const botRecordView = (bot: BotRepository.BotRecord) => {
        const describeBotModelDefaults = (
          botConversation as Partial<
            Pick<
              BotConversationService.BotConversationService["Service"],
              "describeBotModelDefaults"
            >
          >
        ).describeBotModelDefaults;
        if (typeof describeBotModelDefaults !== "function") {
          return Effect.succeed(toBotRecordView(bot, bot.modelPreferences));
        }
        return botConversation.describeBotModelDefaults(bot).pipe(
          Effect.map((defaults) => toBotRecordView(bot, defaults)),
          Effect.orElseSucceed(() => toBotRecordView(bot, bot.modelPreferences)),
        );
      };
      const reconcileConnectorConnections = botConnectors.reconcileConnections().pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(
                "Connector connections could not be reconciled after a bot change",
                {
                  cause,
                },
              ).pipe(Effect.asVoid),
        ),
      );
      const botFsRead = <A, E extends { readonly _tag: string }, R>(
        effect: Effect.Effect<A, E, R>,
      ): Effect.Effect<A, BotRpcError | BotRuntimeError | EnvironmentAuthorizationError, R> =>
        authorizeBotScope(
          currentSession,
          [AuthOrchestrationReadScope, AuthFilesystemReadScope],
          BotRuntimeLayer.asBotRpc(effect),
        );
      const botFsWrite = <A, E extends { readonly _tag: string }, R>(
        effect: Effect.Effect<A, E, R>,
      ): Effect.Effect<A, BotRpcError | BotRuntimeError | EnvironmentAuthorizationError, R> =>
        authorizeBotScope(
          currentSession,
          [AuthOrchestrationOperateScope, AuthFilesystemWriteScope],
          withBotMaintenanceWrite(BotRuntimeLayer.asBotRpc(effect)),
        );
      // `botBackupRestore` takes the gate itself (`runExclusive`); wrapping it in `runWrite`
      // would make it wait on the permit it already holds.
      const botFsWriteMaintenance = <A, E extends { readonly _tag: string }, R>(
        effect: Effect.Effect<A, E, R>,
      ): Effect.Effect<A, BotRpcError | BotRuntimeError | EnvironmentAuthorizationError, R> =>
        authorizeBotScope(
          currentSession,
          [AuthOrchestrationOperateScope, AuthFilesystemWriteScope],
          BotRuntimeLayer.asBotRpc(effect),
        );
      const validateBotFsPath = Effect.fn("ws.validateBotFsPath")(function* (
        field: string,
        value: string,
      ) {
        if (value.includes("\0") || value.split(/[\\/]+/).some((segment) => segment === "..")) {
          return yield* new BotValidationError({
            field,
            message: `${field} must not contain path traversal.`,
          });
        }
        const resolved = path.resolve(value);
        const stateDir = path.resolve(config.stateDir);
        const relative = path.relative(stateDir, resolved);
        const insideStateDir =
          relative === "" ||
          (!relative.startsWith(`..${path.sep}`) &&
            relative !== ".." &&
            !path.isAbsolute(relative));
        if (insideStateDir || /(?:^|[\\/])\.t3[\\/]userdata(?:[\\/]|$)/.test(resolved)) {
          return yield* new BotValidationError({
            field,
            message: `${field} must not point into the T3 userdata directory.`,
          });
        }
      });

      const currentBotOfferEnvironment = Effect.fn("ws.botOfferEnvironment")(function* () {
        const descriptor = yield* serverEnvironment.getDescriptor.pipe(
          Effect.orElseSucceed(() => null),
        );
        const descriptorLabel =
          descriptor !== null &&
          typeof descriptor === "object" &&
          "label" in descriptor &&
          typeof (descriptor as { readonly label?: unknown }).label === "string"
            ? (descriptor as { readonly label: string }).label.trim()
            : "";
        return {
          environmentId: String(currentEnvironmentId),
          label: descriptorLabel.length > 0 ? descriptorLabel : String(currentEnvironmentId),
        };
      });

      const toBotChatView = (view: BotConversationService.BotChatLocationView) => ({
        ...view.chat,
        environmentId: view.environmentId,
        threadId: view.threadId,
        ...(view.generation === null ? {} : { generation: view.generation }),
        ...(view.locationState === undefined ? {} : { locationState: view.locationState }),
      });

      const toBotGroupMemberView = (member: BotGroupService.BotGroupMemberRecord) => ({
        groupId: member.groupId,
        botId: member.botId,
        machineId: member.machineId,
        handle: member.handle,
        sessionId: member.sessionId,
        mentionKey: member.mentionKey,
        active: member.active,
        joinedAt: member.joinedAt,
        leftAt: member.leftAt,
      });

      const toBotGroupView = (
        group: BotGroupService.BotGroupRecord,
        members: ReadonlyArray<BotGroupService.BotGroupMemberRecord>,
      ) => {
        const activeMembers = members.filter((member) => member.active);
        return {
          ...group,
          memberBotIds: Array.from(
            new Set(activeMembers.map((member) => BotId.make(member.botId))),
          ),
          members: activeMembers.map(toBotGroupMemberView),
        };
      };

      const listBotGroupViews = (groups: ReadonlyArray<BotGroupService.BotGroupRecord>) =>
        Effect.forEach(groups, (group) =>
          botGroups
            .listMembers(group.id)
            .pipe(Effect.map((members) => toBotGroupView(group, members))),
        );

      /**
       * Adds the honest native run state to each worker. A remote worker's run is unreadable
       * here, so it reports `unknown` instead of borrowing its local control state.
       * `workerEnvironmentId` is the worker's own environment: clients open its thread there, so
       * a cross-machine worker must never report the caller's environment.
       */
      const botWorkerViews = (workers: ReadonlyArray<BotHandoffService.WorkerWithControl>) =>
        Effect.forEach(
          workers,
          (worker) => {
            const rawWorkerThreadId = String(worker.workerThreadId ?? "").trim();
            const workerThreadId =
              rawWorkerThreadId.length === 0 ? null : ThreadId.make(rawWorkerThreadId);
            const outboxActionId =
              String(worker.outboxActionId ?? "").trim().length === 0
                ? null
                : worker.outboxActionId;
            const controlThreadId = String(worker.control.threadId ?? "").trim();
            const control =
              workerThreadId === null || controlThreadId.length === 0
                ? { ...worker.control, threadId: workerThreadId }
                : { ...worker.control, threadId: ThreadId.make(controlThreadId) };
            const shell =
              workerThreadId !== null &&
              String(worker.targetEnvironmentId) === String(currentEnvironmentId)
                ? threadManagement
                    .getThreadShell(workerThreadId)
                    .pipe(Effect.orElseSucceed(() => null))
                : Effect.succeed(null);
            return shell.pipe(
              Effect.map((shell) => {
                const remoteRunId = String(worker.remoteRunId ?? "").trim();
                const remoteWorker =
                  shell === null &&
                  String(worker.targetEnvironmentId) !== String(currentEnvironmentId);
                // A remote run cannot be read here, but a dispatched bot-managed worker with a
                // recorded run stays stoppable instead of hiding forever under `unknown`.
                const runFields =
                  remoteWorker &&
                  control.state === "bot_managed" &&
                  (remoteRunId.length > 0 || worker.dispatchStatus === "launched")
                    ? {
                        runStatus: "running" as const,
                        latestRunId: remoteRunId.length > 0 ? remoteRunId : null,
                      }
                    : botWorkerRunFields(shell);
                return {
                  ...worker,
                  workerThreadId,
                  outboxActionId,
                  control,
                  workerEnvironmentId: worker.targetEnvironmentId,
                  ...runFields,
                };
              }),
            );
          },
          { concurrency: "unbounded" },
        );

      const loadWorkerCorrelationIndex = Effect.fn("ws.loadWorkerCorrelationIndex")(function* (
        sql: SqlClient.SqlClient,
        botId: string,
      ) {
        const controlTable = yield* sql<{ readonly name: string }>`
          SELECT name FROM sqlite_schema
          WHERE type = 'table' AND name = 'bot_thread_control'
          LIMIT 1
        `;
        const rows =
          controlTable.length > 0
            ? yield* sql<WsWorkerCorrelationRow>`
                SELECT
                  bw.worker_id,
                  bw.outbox_action_id,
                  bw.binding_id,
                  bw.dispatch_id,
                  bw.item_id,
                  btc.state AS control_state
                FROM bot_workers bw
                LEFT JOIN bot_thread_control btc
                  ON btc.environment_id = COALESCE(NULLIF(bw.target_environment_id, ''), bw.worker_environment_id)
                 AND btc.thread_id = bw.worker_thread_id
                WHERE bw.bot_id = ${botId}
              `
            : yield* sql<WsWorkerCorrelationRow>`
                SELECT
                  worker_id,
                  outbox_action_id,
                  binding_id,
                  dispatch_id,
                  item_id,
                  NULL AS control_state
                FROM bot_workers
                WHERE bot_id = ${botId}
              `;
        const byWorkerId = new Map<string, WsWorkerCorrelationRow>();
        const byOutboxActionId = new Map<string, WsWorkerCorrelationRow>();
        const byBindingId = new Map<string, WsWorkerCorrelationRow>();
        for (const row of rows) {
          if (row.worker_id.length > 0) byWorkerId.set(row.worker_id, row);
          if (row.outbox_action_id.length > 0) byOutboxActionId.set(row.outbox_action_id, row);
          if (row.binding_id.length > 0) byBindingId.set(row.binding_id, row);
        }
        return { byWorkerId, byOutboxActionId, byBindingId };
      });

      const actionTraceViewsForBot = Effect.fn("ws.actionTraceViewsForBot")(function* (
        sql: SqlClient.SqlClient,
        botId: string,
        actions: ReadonlyArray<BotExecutionService.BotActionTrace>,
      ) {
        if (actions.length === 0) return [];
        const rows = yield* sql<{
          readonly action_id: string;
          readonly operation_id: string | null;
          readonly item_id: string | null;
          readonly binding_id: string | null;
          readonly payload_json: string;
        }>`
          SELECT action_id, operation_id, item_id, binding_id, payload_json
          FROM bot_outbox_actions
          WHERE bot_id = ${botId}
            AND ${sql.in(
              "action_id",
              actions.map((action) => action.actionId),
            )}
        `;
        const rowByActionId = new Map(rows.map((row) => [row.action_id, row] as const));
        const workers = yield* loadWorkerCorrelationIndex(sql, botId);
        return actions.map((action) => {
          const row = rowByActionId.get(action.actionId);
          if (row === undefined) return action;
          return {
            ...action,
            ...wsActionCorrelationFields(
              {
                actionId: action.actionId,
                operationId: row.operation_id,
                commandType: action.commandType,
                status: action.status,
                itemId: row.item_id,
                bindingId: row.binding_id,
                payloadJson: row.payload_json,
              },
              workers,
            ),
          };
        });
      });

      const actionTraceViewForOutboxAction = (
        sql: SqlClient.SqlClient,
        botId: string,
        action: BotActionOutbox.BotOutboxAction,
      ) =>
        loadWorkerCorrelationIndex(sql, botId).pipe(
          Effect.map((workers) => ({
            ...action,
            ...wsActionCorrelationFields(
              {
                actionId: action.actionId,
                operationId: action.operationId,
                commandType: action.commandType,
                status: action.status,
                itemId: action.itemId,
                bindingId: action.bindingId,
                payloadJson: action.payloadJson,
              },
              workers,
            ),
          })),
        );

      const appendThreadControlChange = (botId: string, threadId: ThreadId, version: number) =>
        botDatabase.transaction(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const changeTable = yield* sql<{ readonly name: string }>`
              SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'bot_changes' LIMIT 1
            `;
            if (changeTable.length === 0) return;
            const createdAt = DateTime.formatIso(yield* DateTime.now);
            yield* sql`
              INSERT INTO bot_changes (resource_kind, resource_id, bot_id, version, deleted, created_at)
              VALUES (
                'item',
                ${String(threadId)},
                ${botId},
                ${Math.max(1, version)},
                0,
                ${createdAt}
              )
            `;
          }),
        );

      const stopBotWorker = Effect.fn("ws.botWorkers.stop")(function* (input: {
        readonly botId: BotId;
        readonly workerId: string;
        readonly environmentId: EnvironmentId;
        readonly threadId: ThreadId;
      }) {
        const workers = yield* botHandoff.listWorkers({ botId: input.botId });
        const worker = workers.find((candidate) => candidate.workerId === input.workerId);
        const workerThreadId =
          worker === undefined ? "" : String(worker.workerThreadId ?? "").trim();
        if (
          worker === undefined ||
          worker.botId !== String(input.botId) ||
          workerThreadId !== String(input.threadId)
        ) {
          return yield* new BotNotFoundError({
            message: `Worker ${input.workerId} for bot ${input.botId} on thread ${input.threadId} was not found.`,
            botId: input.botId,
            resourceId: input.workerId,
          });
        }
        if (String(worker.targetEnvironmentId) !== String(input.environmentId)) {
          return yield* new BotValidationError({
            field: "environmentId",
            message: `Worker ${input.workerId} runs in ${worker.targetEnvironmentId}, not ${input.environmentId}.`,
            botId: input.botId,
          });
        }
        const alreadyIdle = {
          stopped: false,
          workerId: input.workerId,
          threadId: input.threadId,
          runId: null,
          status: "already_idle" as const,
        };
        if (String(input.environmentId) === String(currentEnvironmentId)) {
          const shell = yield* threadManagement.getThreadShell(input.threadId).pipe(
            Effect.mapError(
              (cause) =>
                new BotConflictError({
                  message: `Could not read worker thread ${input.threadId}: ${botErrorMessage(cause)}`,
                  botId: input.botId,
                  code: "worker_stop_failed",
                }),
            ),
          );
          if (shell === null || shell.activeRunId === null) return alreadyIdle;
          const control = yield* threadControl.getState(input.environmentId, input.threadId).pipe(
            Effect.mapError(
              (cause) =>
                new BotConflictError({
                  message: `Could not read thread control for worker ${input.workerId}: ${botErrorMessage(cause)}`,
                  botId: input.botId,
                  code: "worker_stop_failed",
                }),
            ),
          );
          if (control.state !== "bot_managed" || control.botId !== String(input.botId)) {
            return yield* new BotConflictError({
              message:
                control.state === "user_taken_over"
                  ? `Thread ${input.threadId} was taken over by the user, so worker ${input.workerId} is no longer bot-managed and cannot be stopped as a bot worker.`
                  : `Thread ${input.threadId} is ${control.state}${control.botId === null ? "" : ` for ${control.botId}`}, not bot-managed for ${input.botId}; refusing to stop worker ${input.workerId}.`,
              botId: input.botId,
              code: "worker_stop_not_managed",
            });
          }
          const interrupted = yield* threadManagement
            .interruptThread({
              projectId: shell.projectId,
              commandId: CommandId.make(`bot-worker-stop:${input.workerId}:${shell.activeRunId}`),
              threadId: input.threadId,
              runId: shell.activeRunId,
              reason: "Stopped by owner",
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new BotConflictError({
                    message: `Could not stop worker ${input.workerId}: ${botErrorMessage(cause)}`,
                    botId: input.botId,
                    code: "worker_stop_failed",
                  }),
              ),
            );
          return interrupted.type === "interrupt_requested"
            ? {
                stopped: true,
                workerId: input.workerId,
                threadId: input.threadId,
                runId: interrupted.run.id,
                status: "interrupted" as const,
              }
            : alreadyIdle;
        }
        const coordinator = yield* BotTurnRouter.readBotCoordinatorStateFailClosed(
          botDatabase,
          input.botId,
        ).pipe(
          Effect.mapError(
            (cause) =>
              new BotConflictError({
                message: `Could not read coordinator state for bot ${input.botId}: ${botErrorMessage(cause)}`,
                botId: input.botId,
                code: "worker_stop_unavailable",
              }),
          ),
        );
        const coordinatorSwitchId = coordinator?.activeSwitchId?.trim() ?? "";
        const issuer = String(currentEnvironmentId);
        // A fresh bot homed on this machine or a thread this machine still manages as bot_managed
        // authorizes the worker stop without an active coordinator switch; every other stop keeps
        // the coordinator-switch requirement.
        const homedOnIssuer =
          coordinator === null ||
          coordinator.homeMachineId === null ||
          coordinator.homeMachineId === issuer;
        const control = yield* threadControl
          .getState(input.environmentId, input.threadId)
          .pipe(Effect.orElseSucceed(() => null));
        const threadBotManaged =
          control !== null &&
          control.state === "bot_managed" &&
          control.botId === String(input.botId);
        if (coordinatorSwitchId.length === 0 && !homedOnIssuer && !threadBotManaged) {
          return yield* new BotConflictError({
            message: `Bot ${input.botId} has no active coordinator switch and is neither homed on ${issuer} nor managing thread ${input.threadId} here, so worker ${input.workerId} cannot be stopped.`,
            botId: input.botId,
            code: "worker_stop_unavailable",
          });
        }
        const switchId =
          coordinatorSwitchId.length > 0
            ? coordinatorSwitchId
            : BotSwitchRequest.BOT_WORKER_STOP_SWITCH_ID;
        const epoch =
          coordinator !== null && Number.isInteger(coordinator.activeEpoch)
            ? coordinator.activeEpoch
            : worker.botEpoch;
        const peer = yield* peerLinks.resolve(input.environmentId).pipe(
          Effect.mapError(
            (cause) =>
              new BotConflictError({
                message: `No usable peer link to ${input.environmentId} to stop worker ${input.workerId}: ${botErrorMessage(cause)}`,
                botId: input.botId,
                code: "peer_transport",
              }),
          ),
        );
        const targetMachineId = String(input.environmentId);
        const botId = String(input.botId);
        const threadId = String(input.threadId);
        const expiresAt = DateTime.toEpochMillis(yield* DateTime.now) + 60_000;
        const commandIdForRun = (runId: string) =>
          `${BotSwitchRequest.BOT_WORKER_STOP_COMMAND_PREFIX}${input.workerId}:${runId}`;
        const requestFor = (
          purpose: "run-status" | "interrupt-run",
          request: { readonly commandId: string; readonly runId: string | null },
        ) =>
          BotSwitchRequest.makeBotSwitchRequest({
            purpose,
            issuer,
            targetMachineId,
            botId,
            epoch,
            switchId,
            expiresAt,
            commandId: request.commandId,
            threadId,
            ...(request.runId === null ? {} : { runId: request.runId }),
          });
        const readStatus = (runId: string | null, commandId: string) =>
          BotCoordinatorSwitch.readRemoteRunStatus(
            {
              url: peer.url,
              ...(peer.token === undefined ? {} : { token: peer.token }),
              ...(peer.fetchImpl === undefined ? {} : { fetchImpl: peer.fetchImpl }),
              request: requestFor("run-status", { commandId, runId }),
            },
            {
              botId,
              commandId,
              threadId,
              runId,
              issuer,
              expectedEpoch: epoch,
              switchId,
            },
          ).pipe(
            Effect.mapError(
              (cause) =>
                new BotConflictError({
                  message: `Could not read worker ${input.workerId} on ${input.environmentId}: ${botErrorMessage(cause)}`,
                  botId: input.botId,
                  code: "peer_transport",
                }),
            ),
          );
        const activeStatuses = new Set(["preparing", "queued", "starting", "running", "waiting"]);
        const latestActiveRun = (
          runs: ReadonlyArray<{ readonly id: string; readonly status: string }>,
        ) => {
          for (let index = runs.length - 1; index >= 0; index -= 1) {
            const run = runs[index];
            if (run !== undefined && activeStatuses.has(run.status)) return run;
          }
          return undefined;
        };
        const storedRunId = worker.remoteRunId?.trim() ?? "";
        let activeRunId: string | null = null;
        let scanThread = storedRunId.length === 0;
        if (storedRunId.length > 0) {
          const status = yield* readStatus(storedRunId, commandIdForRun(storedRunId));
          if (status.state === "not_here") {
            // The recorded run is unknown to the coordinator (for example after it moved); its
            // thread may still hold a live run, so scan the thread instead of refusing the stop.
            scanThread = true;
          } else if (status.state !== "readable") {
            return yield* new BotConflictError({
              message: `Could not read worker ${input.workerId} on ${input.environmentId}: ${status.reason}`,
              botId: input.botId,
              code: "worker_stop_unavailable",
            });
          } else {
            const active = latestActiveRun(status.runs);
            if (active !== undefined) {
              activeRunId = active.id;
            } else {
              // The recorded run is terminal or gone; the thread may still have a live run.
              scanThread = true;
            }
          }
        }
        if (activeRunId === null && scanThread) {
          const scanCommandId =
            storedRunId.length > 0
              ? `${commandIdForRun(storedRunId)}:thread`
              : `${BotSwitchRequest.BOT_WORKER_STOP_COMMAND_PREFIX}${input.workerId}:thread`;
          const scan = yield* readStatus(null, scanCommandId);
          if (scan.state !== "readable") {
            return yield* new BotConflictError({
              message: `Could not read worker ${input.workerId} on ${input.environmentId}: ${scan.reason}`,
              botId: input.botId,
              code: "worker_stop_unavailable",
            });
          }
          activeRunId = latestActiveRun(scan.runs)?.id ?? null;
        }
        if (activeRunId === null) return alreadyIdle;
        const interruptCommandId = commandIdForRun(activeRunId);
        const interrupted = yield* BotCoordinatorSwitch.interruptRemoteRun(
          {
            url: peer.url,
            ...(peer.token === undefined ? {} : { token: peer.token }),
            ...(peer.fetchImpl === undefined ? {} : { fetchImpl: peer.fetchImpl }),
            request: requestFor("interrupt-run", {
              commandId: interruptCommandId,
              runId: activeRunId,
            }),
          },
          {
            botId,
            commandId: interruptCommandId,
            threadId,
            runId: activeRunId,
            reason: "Stopped by owner",
            issuer,
            expectedEpoch: epoch,
            switchId,
          },
        ).pipe(
          Effect.mapError(
            (cause) =>
              new BotConflictError({
                message: `Could not stop worker ${input.workerId} on ${input.environmentId}: ${botErrorMessage(cause)}`,
                botId: input.botId,
                code: "peer_transport",
              }),
          ),
        );
        if (interrupted.state === "interrupted") {
          return {
            stopped: true,
            workerId: input.workerId,
            threadId: input.threadId,
            runId: RunId.make(activeRunId),
            status: "interrupted" as const,
          };
        }
        if (interrupted.state === "already_terminal") return alreadyIdle;
        return yield* new BotConflictError({
          message: `Could not stop worker ${input.workerId} on ${input.environmentId}: ${interrupted.reason}`,
          botId: input.botId,
          code: "worker_stop_unavailable",
        });
      });

      /** Change-index watermark of the ambient read view. */
      const readBotChangeSeq = (sql: SqlClient.SqlClient) =>
        Effect.map(
          sql<{ readonly seq: number | null }>`
            SELECT COALESCE(MAX(seq), 0) AS seq FROM bot_changes
          `,
          (rows) => Number(rows[0]?.seq ?? 0),
        );

      const readBotChanges = (input: {
        readonly sinceSeq: number;
        readonly botId?: string | undefined;
        readonly limit?: number | undefined;
      }) => {
        const limit = Math.min(
          Math.max(Math.trunc(input.limit ?? BOT_CHANGES_DEFAULT_LIMIT), 1),
          BOT_CHANGES_MAX_LIMIT,
        );
        return botDatabase.transaction(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const latestSeq = yield* readBotChangeSeq(sql);
            const rows =
              input.botId === undefined
                ? yield* sql<BotChangeRow>`
                    SELECT seq, resource_kind, resource_id, bot_id, version, deleted, created_at
                    FROM bot_changes
                    WHERE seq > ${input.sinceSeq}
                    ORDER BY seq ASC
                    LIMIT ${limit + 1}
                  `
                : yield* sql<BotChangeRow>`
                    SELECT seq, resource_kind, resource_id, bot_id, version, deleted, created_at
                    FROM bot_changes
                    WHERE seq > ${input.sinceSeq} AND bot_id = ${input.botId}
                    ORDER BY seq ASC
                    LIMIT ${limit + 1}
                  `;
            const hasMore = rows.length > limit;
            const pageRows = hasMore ? rows.slice(0, limit) : rows;
            return {
              latestSeq,
              changes: pageRows.map((row) => ({
                seq: Number(row.seq),
                resourceKind: row.resource_kind,
                resourceId: row.resource_id,
                botId: row.bot_id === null ? null : BotId.make(row.bot_id),
                version: Number(row.version),
                deleted: Number(row.deleted) === 1,
                createdAt: row.created_at,
              })),
              resetRequired: input.sinceSeq > latestSeq,
              hasMore,
            };
          }),
        );
      };

      /**
       * One read view: the watermark first, then every row the snapshot carries, in one
       * transaction. Pure — it opens no chat and mints no thread.
       */
      const readBotWorkspace = (input: BotWorkspaceGetInput) =>
        botDatabase.transaction(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const changeSeq = yield* readBotChangeSeq(sql);
            const bot = yield* botRepository.getBot(input.botId);
            const homeChatRecord = yield* botRepository.getHomeChat(input.botId);
            const homeChat = yield* botConversation.getChatView(homeChatRecord.chatId);
            // Hidden proactive chats (Look around, Memory upkeep) never clutter user chat lists.
            const chatViews = (yield* botConversation.listChatsWithLocations(
              input.botId,
              {},
            )).filter((view) => view.chat.metadata.hidden !== true);
            const allItems = yield* botRepository.listItems(input.botId);
            const items =
              input.includeAllItems === true
                ? allItems
                : allItems.filter((item) => item.status !== "done" && item.status !== "canceled");
            const commentLimit = input.itemCommentLimit ?? BOT_WORKSPACE_ITEM_COMMENT_LIMIT;
            const itemCommentsByItemId: Record<string, Array<BotRepository.ItemCommentRecord>> = {};
            for (const item of items) itemCommentsByItemId[item.itemId] = [];
            if (commentLimit > 0 && items.length > 0) {
              const commentRows = yield* sql<WsBotItemCommentRow>`
                SELECT comment_id, item_id, client_request_id, author_kind, author_id, body,
                  created_at
                FROM (
                  SELECT
                    comment_id,
                    item_id,
                    client_request_id,
                    author_kind,
                    author_id,
                    body,
                    created_at,
                    ROW_NUMBER() OVER (
                      PARTITION BY item_id
                      ORDER BY created_at DESC, comment_id DESC
                    ) AS rn
                  FROM item_comments
                  WHERE ${sql.in(
                    "item_id",
                    items.map((item) => item.itemId),
                  )}
                )
                WHERE rn <= ${commentLimit}
                ORDER BY item_id ASC, created_at ASC, comment_id ASC
              `;
              for (const row of commentRows) {
                const comment = toWsBotItemCommentRecord(row);
                itemCommentsByItemId[comment.itemId]?.push(comment);
              }
            }
            const waits = yield* botRepository.listActiveWaits({ botId: input.botId });
            const workers = yield* botWorkerViews(
              yield* botHandoff.listWorkers({ botId: input.botId }),
            );
            const automations = (yield* botRepository.listAutomations(input.botId))
              .filter((automation) => !BotAutomationService.isInternalBotAutomation(automation))
              .map(toBotAutomationView);
            const connectors = yield* botConnectors.listAccounts({ botId: input.botId });
            const groups = yield* listBotGroupViews(yield* botGroups.listGroups());
            const coordinator = yield* botCoordinatorSwitch.getCoordinatorState(input.botId);
            const actions = yield* actionTraceViewsForBot(
              sql,
              input.botId,
              yield* botExecution.listActionsForBot(input.botId, {
                limit: BOT_WORKSPACE_ACTION_LIMIT,
              }),
            );
            // A result that finished but never reached its chat must stay findable, so the read
            // view carries it with the same delivery verdict the reconciler recorded.
            const undeliveredRows = yield* sql<{
              readonly outcome_id: string;
              readonly consumer_kind: string;
              readonly result_state: string;
              readonly final_text: string | null;
              readonly error_code: string | null;
              readonly error_message: string | null;
              readonly settled_at: string | null;
              readonly updated_at: string;
              readonly evidence_json: string | null;
            }>`
              SELECT
                outcome_id, consumer_kind, result_state, final_text, error_code, error_message,
                settled_at, updated_at, evidence_json
              FROM bot_run_outcomes
              WHERE bot_id = ${input.botId}
                AND delivered_at IS NULL
                AND result_state IN ('success', 'quiet', 'failed', 'interrupted')
                -- A settlement that suppressed delivery delivered itself through its own business
                -- write (a forwarded tidy-up applies its memory ops on H), so nothing is owed.
                AND COALESCE(json_extract(evidence_json, '$.deliverySuppressed'), 0) != 1
                -- A forwarded tidy-up's finalText is its memory ops, applied to Home memory by
                -- its own deliverer; it is never a chat reply the owner is missing. A failed or
                -- permanently failed tidy-up is still worth review, so only clean outcomes hide.
                AND NOT (
                  COALESCE(json_extract(consumer_ref_json, '$.kind'), '') = 'tidy-up'
                  AND result_state IN ('success', 'quiet')
                  AND json_extract(evidence_json, '$.deliveryPermanent') IS NULL
                )
              ORDER BY updated_at DESC, outcome_id DESC
              LIMIT ${BOT_WORKSPACE_UNDELIVERED_RESULT_LIMIT}
            `;
            const undeliveredResults = undeliveredRows.map((row) => {
              let permanent: unknown;
              try {
                const evidence = JSON.parse(row.evidence_json ?? "{}") as Record<string, unknown>;
                permanent = evidence["deliveryPermanent"];
              } catch {
                permanent = undefined;
              }
              return {
                outcomeId: row.outcome_id,
                consumerKind: row.consumer_kind,
                resultState: row.result_state as "success" | "quiet" | "failed" | "interrupted",
                deliveryState:
                  permanent === undefined || permanent === null
                    ? ("owed" as const)
                    : ("waiting_for_review" as const),
                finalText: row.final_text,
                errorCode: row.error_code,
                errorMessage: row.error_message,
                settledAt: row.settled_at,
                updatedAt: row.updated_at,
              };
            });
            return {
              bot: yield* botRecordView(bot),
              homeChat: toBotChatView(homeChat),
              chats: chatViews
                .filter(
                  (view) => input.includeClosedChats === true || view.chat.status !== "closed",
                )
                .map(toBotChatView),
              items,
              itemCommentsByItemId,
              waits,
              workers,
              now: toBotNowView(buildReadOnlyBotNow(allItems, waits, homeChatRecord.chatId)),
              automations,
              connectors,
              groups,
              switchStatus: Option.isSome(coordinator) ? coordinator.value : null,
              actions,
              undeliveredResults,
              changeSeq,
            };
          }),
        );

      /**
       * Batch homepage summaries in one read-only transaction: bots, open items, active waits
       * and open Home chat ids are read in bulk and aggregated with the same pure `botNow`.
       */
      const readBotSummaries = (input: { readonly botIds?: ReadonlyArray<BotId> | undefined }) =>
        botDatabase.transaction(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const allBots = yield* botRepository.listBots();
            const requested = input.botIds === undefined ? null : new Set(input.botIds.map(String));
            const bots =
              requested === null ? allBots : allBots.filter((bot) => requested.has(bot.botId));
            if (bots.length === 0) return { summaries: [] };
            const botIds = bots.map((bot) => bot.botId);
            const itemRows = yield* sql<WsBotItemRow>`
              SELECT * FROM items
              WHERE ${sql.in("bot_id", botIds)}
                AND status NOT IN ('done', 'canceled')
              ORDER BY bot_id ASC, number ASC, item_id ASC
            `;
            const waitRows = yield* sql<WsBotWaitRow & { readonly item_bot_id: string | null }>`
              SELECT w.*, i.bot_id AS item_bot_id
              FROM waits AS w
              LEFT JOIN items AS i ON i.item_id = w.item_id
              WHERE w.status = 'active'
                AND (
                  (
                    w.item_id IS NULL
                    AND ${sql.or(botIds.map((botId) => sql`w.bot_id = ${botId}`))}
                  )
                  OR (
                    w.item_id IS NOT NULL
                    AND i.bot_id IS NOT NULL
                    AND ${sql.or(botIds.map((botId) => sql`i.bot_id = ${botId}`))}
                  )
                )
              ORDER BY w.created_at ASC, w.wait_id ASC
            `;
            const homeRows = yield* sql<{ readonly bot_id: string; readonly chat_id: string }>`
              SELECT bot_id, chat_id FROM chats
              WHERE ${sql.in("bot_id", botIds)}
                AND kind = 'home' AND status = 'open'
              ORDER BY created_at ASC, chat_id ASC
            `;
            const itemsByBot = new Map<string, Array<BotRepository.ItemRecord>>();
            for (const row of itemRows) {
              const item = toWsBotItemRecord(row);
              const list = itemsByBot.get(item.botId) ?? [];
              list.push(item);
              itemsByBot.set(item.botId, list);
            }
            const waitsByBot = new Map<string, Array<BotRepository.WaitRecord>>();
            for (const row of waitRows) {
              const wait = toWsBotWaitRecord(row);
              const ownerBotId = row.item_id === null ? row.bot_id : row.item_bot_id;
              if (ownerBotId === null) continue;
              const list = waitsByBot.get(ownerBotId) ?? [];
              list.push(wait);
              waitsByBot.set(ownerBotId, list);
            }
            const homeChatIdByBot = new Map<string, string>();
            for (const row of homeRows) {
              if (!homeChatIdByBot.has(row.bot_id)) homeChatIdByBot.set(row.bot_id, row.chat_id);
            }
            return {
              summaries: yield* Effect.forEach(bots, (bot) =>
                botRecordView(bot).pipe(
                  Effect.map((view) => ({
                    bot: view,
                    now: toBotNowView(
                      buildReadOnlyBotNow(
                        itemsByBot.get(bot.botId) ?? [],
                        waitsByBot.get(bot.botId) ?? [],
                        homeChatIdByBot.get(bot.botId),
                      ),
                    ),
                  })),
                ),
              ),
            };
          }),
        );

      const registerLocalCoordinator = Effect.fn("ws.registerLocalCoordinator")(function* (
        botId: string,
      ) {
        const currentEnvironmentId = yield* serverEnvironment.getEnvironmentId;
        yield* botCoordinatorSwitch
          .registerCoordinator(botId, String(currentEnvironmentId), { initialEpoch: 1 })
          .pipe(
            Effect.asVoid,
            Effect.catchTags({
              BotSwitchConflictError: () => Effect.void,
            }),
          );
      });

      const syncMovedHomeChatBinding = Effect.fn("ws.syncMovedHomeChatBinding")(function* (
        botId: string,
        result: {
          readonly toMachineId: string;
          readonly homeChatId?: string | undefined;
          readonly homeThreadId?: string | undefined;
        },
      ) {
        if (result.homeChatId === undefined || result.homeThreadId === undefined) return null;
        const synced = yield* botConversation
          .syncRemoteChatBinding({
            botId,
            chatId: result.homeChatId,
            environmentId: EnvironmentId.make(result.toMachineId),
            threadId: ThreadId.make(result.homeThreadId),
          })
          .pipe(
            Effect.map((view) => ({ ok: true as const, view })),
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : Effect.logWarning(
                    "Bot move committed but remote Home chat binding could not be synced",
                    {
                      botId,
                      chatId: result.homeChatId,
                      toMachineId: result.toMachineId,
                      cause,
                    },
                  ).pipe(Effect.as({ ok: false as const, view: null })),
            ),
          );
        return synced.ok ? synced.view : null;
      });

      const openHomeChatBestEffort = (botId: string) =>
        botConversation.openHomeChat(botId).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning("Bot Home chat could not be opened on its active coordinator", {
                  botId,
                  cause,
                }).pipe(Effect.as(null)),
          ),
        );

      const botHandlers = BotOnlyWsRpcGroup.of({
        [WS_METHODS.botList]: () =>
          botRead(
            Effect.flatMap(botRepository.listBots(), (bots) => Effect.forEach(bots, botRecordView)),
          ).pipe(Effect.map((bots) => ({ bots }))),
        [WS_METHODS.botSummariesList]: (input) => botRead(readBotSummaries(input)),
        [WS_METHODS.botGet]: (input) =>
          botRead(
            Effect.gen(function* () {
              const bot = yield* botRepository.getBot(input.botId);
              // A read never opens a chat. Only an existing open Home is returned.
              const openHomes = yield* botRepository.listChats(input.botId, {
                kind: "home",
                status: "open",
              });
              const homeChatRecord =
                openHomes[0] ?? (yield* botRepository.getHomeChat(input.botId));
              const view = yield* botConversation.getChatView(homeChatRecord.chatId);
              return {
                bot: yield* botRecordView(bot),
                homeChat: toBotChatView(view),
              };
            }),
          ),
        [WS_METHODS.botCreate]: (input) =>
          botWrite(
            Effect.gen(function* () {
              const requestedTargetMachineId = (
                input.defaultMachine ??
                input.preferredEnvironmentId ??
                ""
              ).trim();
              const moveToRemoteDefault =
                requestedTargetMachineId.length > 0 &&
                requestedTargetMachineId !== String(currentEnvironmentId)
                  ? yield* peerLinks.resolve(EnvironmentId.make(requestedTargetMachineId)).pipe(
                      Effect.as(true),
                      Effect.orElseSucceed(() => false),
                    )
                  : false;
              const created = yield* botConversation.createBot({
                callerNamespace: botCallerNamespace,
                ...(input.name === undefined ? {} : { name: input.name }),
                ...(input.templateId === undefined ? {} : { templateId: input.templateId }),
                ...(input.clientRequestId === undefined
                  ? {}
                  : { clientRequestId: input.clientRequestId }),
                ...(input.mascot === undefined ? {} : { mascot: input.mascot }),
                ...(input.defaultMachine === undefined
                  ? {}
                  : { defaultMachine: input.defaultMachine }),
                ...(input.projectIds === undefined ? {} : { projectIds: input.projectIds }),
                ...(input.timeZone === undefined ? {} : { timeZone: input.timeZone }),
                ...(input.goal === undefined ? {} : { goal: input.goal }),
                ...(input.soulContent === undefined ? {} : { soulContent: input.soulContent }),
                ...(input.preferredEnvironmentId === undefined
                  ? {}
                  : { preferredEnvironmentId: input.preferredEnvironmentId }),
                ...(input.modelSelection === undefined
                  ? {}
                  : { modelSelection: input.modelSelection }),
                ...(moveToRemoteDefault ? { deferHomeThread: true } : {}),
              });
              yield* registerLocalCoordinator(created.bot.botId);
              const targetMachineId = requestedTargetMachineId;
              if (targetMachineId.length > 0 && targetMachineId !== String(currentEnvironmentId)) {
                if (!moveToRemoteDefault) {
                  yield* Effect.logWarning(
                    "Bot created on this machine; its default machine is not reachable, keeping it local",
                    { botId: created.bot.botId, targetMachineId },
                  );
                  return created;
                }
                const state = yield* botCoordinatorSwitch
                  .getCoordinatorState(created.bot.botId)
                  .pipe(
                    Effect.orElseSucceed(() =>
                      Option.none<BotCoordinatorSwitch.CoordinatorState>(),
                    ),
                  );
                const activeMachineId = Option.isSome(state)
                  ? state.value.activeMachineId
                  : String(currentEnvironmentId);
                if (activeMachineId === targetMachineId) {
                  const homeChat = yield* openHomeChatBestEffort(created.bot.botId);
                  return homeChat === null ? created : { ...created, homeChat };
                }
                if (activeMachineId === String(currentEnvironmentId)) {
                  const switchId = yield* random.uuidV4().pipe(Effect.orDie);
                  const peerTransport = BotRuntimeLayer.makePeerLinksBotSwitchTransport({
                    peerLinks,
                    environmentId: currentEnvironmentId,
                  });
                  // The initial greeting is Home's delivery, aimed at the remote default machine
                  // before the switch: the move's coordinator-wake cancellation must spare it and
                  // H's home-authority drain then runs it on the new coordinator.
                  const markFirstGreetingForRemote = Effect.gen(function* () {
                    const nowIso = DateTime.formatIso(yield* DateTime.now);
                    yield* botDatabase.transaction(
                      Effect.flatMap(
                        SqlClient.SqlClient,
                        (sql) =>
                          sql`
                            UPDATE bot_outbox_actions
                            SET authority = 'home',
                              target_environment_id = ${targetMachineId},
                              updated_at = ${nowIso}
                            WHERE bot_id = ${created.bot.botId}
                              AND command_type = 'first.greeting'
                              AND status = 'pending'
                          `,
                      ),
                    );
                  }).pipe(
                    Effect.catchCause((cause) =>
                      Cause.hasInterruptsOnly(cause)
                        ? Effect.interrupt
                        : Effect.logWarning(
                            "Bot created but its first greeting could not be marked as Home authority",
                            { botId: created.bot.botId, targetMachineId, cause },
                          ),
                    ),
                  );
                  yield* markFirstGreetingForRemote;
                  const moved = yield* botCoordinatorSwitch
                    .moveBot({
                      botId: created.bot.botId,
                      targetMachineId: EnvironmentId.make(targetMachineId),
                      switchId,
                      homeSnapshot: botHomeSnapshot,
                      peerTransport,
                    })
                    .pipe(
                      Effect.map((result) => ({ ok: true as const, result })),
                      Effect.catchCause((cause) =>
                        Cause.hasInterruptsOnly(cause)
                          ? Effect.interrupt
                          : Effect.logWarning(
                              "Bot created on this machine but could not move to its default machine",
                              { botId: created.bot.botId, targetMachineId, cause },
                            ).pipe(Effect.as({ ok: false as const, result: null })),
                      ),
                    );
                  if (!moved.ok || moved.result === null) {
                    // Keep the greeting deliverable on this machine if the move failed.
                    yield* Effect.gen(function* () {
                      const nowIso = DateTime.formatIso(yield* DateTime.now);
                      yield* botDatabase.transaction(
                        Effect.flatMap(
                          SqlClient.SqlClient,
                          (sql) =>
                            sql`
                              UPDATE bot_outbox_actions
                              SET authority = 'coordinator',
                                target_environment_id = ${String(currentEnvironmentId)},
                                updated_at = ${nowIso}
                              WHERE bot_id = ${created.bot.botId}
                                AND command_type = 'first.greeting'
                                AND status = 'pending'
                            `,
                        ),
                      );
                    }).pipe(
                      Effect.catchCause((cause) =>
                        Cause.hasInterruptsOnly(cause)
                          ? Effect.interrupt
                          : Effect.logWarning(
                              "Bot move failed and its first greeting authority could not be restored",
                              { botId: created.bot.botId, targetMachineId, cause },
                            ),
                      ),
                    );
                    const homeChat = yield* openHomeChatBestEffort(created.bot.botId);
                    return homeChat === null ? created : { ...created, homeChat };
                  }
                  const synced = yield* syncMovedHomeChatBinding(created.bot.botId, moved.result);
                  if (synced !== null) return { ...created, homeChat: synced };
                  const homeChat = yield* openHomeChatBestEffort(created.bot.botId);
                  return homeChat === null ? created : { ...created, homeChat };
                }
              }
              return created;
            }),
          ).pipe(
            Effect.flatMap(({ bot, homeChat, skills }) =>
              botRecordView(bot).pipe(
                Effect.map((view) => ({
                  bot: view,
                  homeChat: toBotChatView(homeChat),
                  skills: [...skills],
                })),
              ),
            ),
          ),
        [WS_METHODS.botOffersGet]: (input) =>
          botRead(
            Effect.gen(function* () {
              const result = yield* BotOffers.getBotOffer({
                database: botDatabase,
                offerId: input.offerId,
              });
              return { offer: BotOffers.toBotOfferView(result.record, result.createdBotExists) };
            }),
          ),
        [WS_METHODS.botOffersPreview]: (input) =>
          botRead(
            Effect.gen(function* () {
              const localEnvironment = yield* currentBotOfferEnvironment();
              const result = yield* BotOffers.previewBotOffer({
                database: botDatabase,
                offerId: input.offerId,
                name: input.name,
                purpose: input.purpose,
                localEnvironment,
              });
              return { preview: result.preview };
            }),
          ),
        [WS_METHODS.botOffersConfirm]: (input) =>
          botWrite(
            Effect.gen(function* () {
              const localEnvironment = yield* currentBotOfferEnvironment();
              const result = yield* BotOffers.confirmBotOffer(
                {
                  database: botDatabase,
                  repository: botRepository,
                  bots,
                  conversation: botConversation,
                },
                {
                  offerId: input.offerId,
                  expectedPreviewDigest: input.expectedPreviewDigest,
                  name: input.name,
                  purpose: input.purpose,
                  clientRequestId: input.clientRequestId,
                  localEnvironment,
                },
              );
              if (result.bot !== null) {
                yield* registerLocalCoordinator(result.bot.botId);
              }
              return {
                offer: result.offer,
                outcome: result.outcome,
                bot: result.bot === null ? null : yield* botRecordView(result.bot),
                homeChat: result.homeChat === null ? null : toBotChatView(result.homeChat),
              };
            }),
          ),
        [WS_METHODS.botOffersDismiss]: (input) =>
          botWrite(
            BotOffers.dismissBotOffer({
              database: botDatabase,
              offerId: input.offerId,
              clientRequestId: input.clientRequestId,
            }),
          ),
        [WS_METHODS.botUpdate]: (input) =>
          botWrite(
            Effect.gen(function* () {
              const bot = yield* botRepository.updateBot({
                botId: input.botId,
                ...(input.name === undefined ? {} : { name: input.name }),
                ...(input.status === undefined ? {} : { status: input.status }),
                ...(input.mascot === undefined ? {} : { mascot: input.mascot }),
                ...(input.defaultMachine === undefined
                  ? {}
                  : { defaultMachine: input.defaultMachine }),
                ...(input.projectIds === undefined
                  ? {}
                  : {
                      projectBindings: input.projectIds.map((projectId) => ({ projectId })),
                    }),
                ...(input.folderId === undefined ? {} : { folderId: input.folderId }),
                ...(input.position === undefined ? {} : { position: input.position }),
                ...(input.pinned === undefined ? {} : { pinned: input.pinned ?? false }),
                ...(input.botDefaultModelSelection === undefined &&
                input.workerDefaultModelSelection === undefined
                  ? {}
                  : {
                      modelPreferences: {
                        ...(input.botDefaultModelSelection === undefined
                          ? {}
                          : { botDefaultModelSelection: input.botDefaultModelSelection }),
                        ...(input.workerDefaultModelSelection === undefined
                          ? {}
                          : {
                              workerDefaultModelSelection: input.workerDefaultModelSelection,
                            }),
                      },
                    }),
              });
              yield* reconcileConnectorConnections;
              return { bot: yield* botRecordView(bot) };
            }),
          ),
        [WS_METHODS.botDelete]: (input) =>
          botWrite(
            Effect.gen(function* () {
              const deleted = yield* botRepository.deleteBot(input.botId);
              yield* reconcileConnectorConnections;
              return { botId: input.botId, deleted };
            }),
          ),
        [WS_METHODS.botCopy]: (input) =>
          botWrite(
            Effect.gen(function* () {
              const copied = yield* bots.copyBot({
                sourceBotId: input.sourceBotId,
                name: input.name,
                includeMemory: input.includeMemory,
                callerNamespace: botCallerNamespace,
                ...(input.clientRequestId === undefined
                  ? {}
                  : { clientRequestId: input.clientRequestId }),
              });
              const view = yield* botConversation.getChatView(copied.homeChat.chatId);
              yield* registerLocalCoordinator(copied.bot.botId);
              return {
                bot: yield* botRecordView(copied.bot),
                homeChat: toBotChatView(view),
                skills: [...copied.skills],
              };
            }),
          ),
        [WS_METHODS.botTemplatesList]: () =>
          botRead(bots.listTemplates()).pipe(
            Effect.map((templates) => ({
              templates: templates.map((template) => ({
                id: template.id,
                category: template.category,
                name: template.name,
                line: template.line,
                mascot: template.mascot,
                skills: [...template.skills],
                connectors: [...template.connectors],
                scheduleCount: template.schedules.length,
                firstChat: template.firstChat,
                schedules: template.schedules.map((schedule) => ({
                  when: schedule.when,
                  what: schedule.what,
                })),
                ...(template.needsSetup === undefined ? {} : { needsSetup: template.needsSetup }),
              })),
            })),
          ),
        [WS_METHODS.botTemplatesListCustom]: () =>
          botRead(bots.listCustomTemplates()).pipe(Effect.map((templates) => ({ templates }))),
        [WS_METHODS.botTemplatesSave]: (input) =>
          botWrite(
            Effect.gen(function* () {
              const template = yield* validateCustomTemplateDefinition(input.template);
              return yield* bots.saveCustomTemplate({
                ...(input.templateId === undefined ? {} : { templateId: input.templateId }),
                name: input.name,
                ...(input.description === undefined ? {} : { description: input.description }),
                ...(input.category === undefined ? {} : { category: input.category }),
                ...(input.mascot === undefined ? {} : { mascot: input.mascot }),
                template,
              });
            }),
          ).pipe(Effect.map((template) => ({ template }))),
        [WS_METHODS.botTemplatesDelete]: (input) =>
          botWrite(bots.deleteCustomTemplate(input.templateId)).pipe(
            Effect.map((deleted) => ({ templateId: input.templateId, deleted })),
          ),
        [WS_METHODS.botHomeChatOpen]: (input) =>
          botWrite(botConversation.openHomeChat(input.botId)).pipe(
            Effect.map((view) => ({ chat: toBotChatView(view) })),
          ),
        [WS_METHODS.botHomeChatReset]: (input) =>
          botWrite(
            botConversation.resetHomeChat({
              botId: input.botId,
              ...(input.chatId === undefined ? {} : { chatId: input.chatId }),
            }),
          ).pipe(
            Effect.map(({ archivedChat, homeChat }) => ({
              chat: toBotChatView(homeChat),
              archivedChatId: archivedChat === null ? null : archivedChat.chat.chatId,
            })),
          ),
        [WS_METHODS.botSideChatOpen]: (input) =>
          botWrite(botConversation.openSideChat({ botId: input.botId, title: input.title })).pipe(
            Effect.map((view) => ({ chat: toBotChatView(view) })),
          ),
        [WS_METHODS.botSideChatClose]: (input) =>
          botWrite(
            botConversation.closeSideChat({
              botId: input.botId,
              chatId: input.chatId,
              ...(input.reason === undefined ? {} : { reason: input.reason }),
            }),
          ).pipe(
            Effect.map(({ chat, handover }) => ({
              chat: toBotChatView(chat),
              handedOver: handover.ok && handover.handedOver,
            })),
          ),
        [WS_METHODS.botHomeFileRead]: (input) =>
          botRead(bots.readHomeFile(input.botId, input.path)),
        [WS_METHODS.botHomeFileWrite]: (input) =>
          botWrite(
            bots.writeHomeFile({
              botId: input.botId,
              path: input.path,
              content: input.content,
              ...(input.baseVersion === undefined ? {} : { baseVersion: input.baseVersion }),
              ...(input.clientRequestId === undefined
                ? {}
                : { clientRequestId: input.clientRequestId }),
            }),
          ),
        [WS_METHODS.botMemoryRevisionsList]: (input) =>
          botRead(
            bots.listMemoryRevisions(
              input.botId,
              input.path === undefined ? {} : { path: input.path },
            ),
          ).pipe(Effect.map((revisions) => ({ revisions }))),
        [WS_METHODS.botMemoryRevisionUndo]: (input) =>
          botWrite(
            bots.undoMemoryRevision({
              botId: input.botId,
              revision: input.revision,
              ...(input.clientRequestId === undefined
                ? {}
                : { clientRequestId: input.clientRequestId }),
            }),
          ),
        [WS_METHODS.botHomeWriteIntentsList]: (input) =>
          botRead(
            bots.listHomeWriteIntents({
              botId: input.botId,
              ...(input.limit === undefined ? {} : { limit: input.limit }),
              ...(input.includeClosed === undefined ? {} : { includeClosed: input.includeClosed }),
            }),
          ).pipe(Effect.map((intents) => ({ intents: intents.map(toBotHomeWriteIntentView) }))),
        [WS_METHODS.botHomeWriteIntentRetry]: (input) =>
          botWrite(
            bots.retryHomeWriteIntent({ botId: input.botId, intentId: input.intentId }),
          ).pipe(Effect.map((intent) => ({ intent: toBotHomeWriteIntentView(intent) }))),
        [WS_METHODS.botHomeWriteIntentAbandon]: (input) =>
          botWrite(
            bots.abandonHomeWriteIntent({
              botId: input.botId,
              intentId: input.intentId,
              ...(input.note === undefined ? {} : { note: input.note }),
            }),
          ).pipe(Effect.map((intent) => ({ intent: toBotHomeWriteIntentView(intent) }))),
        [WS_METHODS.botItemList]: (input) =>
          botRead(
            bots.listItems(input.botId, input.status === undefined ? {} : { status: input.status }),
          ).pipe(Effect.map((items) => ({ items }))),
        [WS_METHODS.botItemGet]: (input) =>
          botRead(botRepository.getItemByReference(input)).pipe(
            Effect.map(({ item, movedFrom, assignmentEvents }) => ({
              item,
              movedFrom,
              assignmentEvents,
            })),
          ),
        [WS_METHODS.botItemReassign]: (input) =>
          botWrite(
            Effect.gen(function* () {
              const outcome = yield* botRepository.reassignItem({
                itemId: input.itemId,
                expectedVersion: input.expectedVersion,
                target: input.target,
                ...(input.note === undefined ? {} : { note: input.note }),
                ...(input.clientRequestId === undefined
                  ? {}
                  : { clientRequestId: input.clientRequestId }),
                callerNamespace: botCallerNamespace,
                actor: { kind: "owner", id: botCallerNamespace },
              });
              return {
                item: outcome.item,
                event: outcome.event,
                unchanged: outcome.unchanged,
                replayed: outcome.replayed,
                handoffStatus: outcome.handoffStatus,
                handoffError: outcome.handoffError,
              };
            }),
          ),
        [WS_METHODS.botItemCreate]: (input) =>
          botWrite(
            bots.createItem({
              botId: input.botId,
              title: input.title,
              ...(input.chatId === undefined ? {} : { chatId: input.chatId }),
              ...(input.description === undefined ? {} : { description: input.description }),
              ...(input.doneMeans === undefined ? {} : { doneMeans: input.doneMeans }),
              ...(input.status === undefined ? {} : { status: input.status }),
              ...(input.clientRequestId === undefined
                ? {}
                : { clientRequestId: input.clientRequestId }),
            }),
          ).pipe(Effect.map((item) => ({ item }))),
        [WS_METHODS.botItemUpdate]: (input) =>
          botWrite(
            bots.updateItem({
              itemId: input.itemId,
              ...(input.expectedVersion === undefined
                ? {}
                : { expectedVersion: input.expectedVersion }),
              ...(input.title === undefined ? {} : { title: input.title }),
              ...(input.description === undefined ? {} : { description: input.description }),
              ...(input.status === undefined ? {} : { status: input.status }),
              ...(input.closeNote === undefined ? {} : { closeNote: input.closeNote }),
            }),
          ).pipe(Effect.map((item) => ({ item }))),
        [WS_METHODS.botItemCommentAdd]: (input) =>
          botWrite(
            Effect.gen(function* () {
              if (input.authorKind !== "owner") {
                return yield* new BotValidationError({
                  field: "authorKind",
                  message: "Client item comments must use authorKind 'owner'.",
                });
              }
              return yield* bots.addItemComment({
                itemId: input.itemId,
                authorKind: "owner",
                body: input.body,
                ...(input.authorId === undefined ? {} : { authorId: input.authorId }),
                ...(input.clientRequestId === undefined
                  ? {}
                  : { clientRequestId: input.clientRequestId }),
              });
            }),
          ).pipe(Effect.map((comment) => ({ comment }))),
        [WS_METHODS.botWaitUpsert]: (input) =>
          botWrite(
            bots.upsertWait({
              botId: input.botId,
              reason: input.reason,
              ...(input.waitId === undefined ? {} : { waitId: input.waitId }),
              ...(input.chatId === undefined ? {} : { chatId: input.chatId }),
              ...(input.itemId === undefined ? {} : { itemId: input.itemId }),
              ...(input.kind === undefined ? {} : { kind: input.kind }),
              ...(input.dueAt === undefined ? {} : { dueAt: input.dueAt }),
            }),
          ).pipe(Effect.map((wait) => ({ wait }))),
        [WS_METHODS.botWaitResolve]: (input) =>
          botWrite(
            bots.resolveWait({
              waitId: input.waitId,
              ...(input.status === undefined ? {} : { status: input.status }),
              ...(input.resolution === undefined ? {} : { resolution: input.resolution }),
            }),
          ).pipe(Effect.map((wait) => ({ wait }))),
        [WS_METHODS.botNowGet]: (input) =>
          botRead(bots.getBotNow(input.botId)).pipe(Effect.map(toBotNowView)),
        [WS_METHODS.botWorkspaceGet]: (input) => botRead(readBotWorkspace(input)),
        [WS_METHODS.botChangesList]: (input) => botRead(readBotChanges(input)),
        [WS_METHODS.botThreadControlGet]: (input) =>
          botRead(threadControl.getState(input.environmentId, input.threadId)),
        [WS_METHODS.botThreadControlTakeOver]: (input) =>
          botWrite(
            localThreadLock(
              input.environmentId,
              input.threadId,
              Effect.gen(function* () {
                const control = yield* threadControl.takeOverByUser(
                  input.environmentId,
                  input.threadId,
                );
                if (control.botId !== null) {
                  yield* appendThreadControlChange(
                    control.botId,
                    input.threadId,
                    control.controlVersion,
                  );
                }
                return control;
              }),
            ),
          ),
        [WS_METHODS.botThreadControlHandBack]: (input) =>
          botWrite(
            localThreadLock(
              input.environmentId,
              input.threadId,
              Effect.gen(function* () {
                const control = yield* threadControl.handBackToBot(
                  input.environmentId,
                  input.threadId,
                  input.botId,
                  input.bindingId,
                  input.expectedVersion,
                );
                if (control.botId !== null) {
                  yield* appendThreadControlChange(
                    control.botId,
                    input.threadId,
                    control.controlVersion,
                  );
                }
                return control;
              }),
            ),
          ),
        [WS_METHODS.botChatsList]: (input) =>
          botRead(
            botConversation.listChatsWithLocations(input.botId, {
              ...(input.kind === undefined ? {} : { kind: input.kind }),
              ...(input.status === undefined ? {} : { status: input.status }),
            }),
          ).pipe(
            Effect.map((views) => ({
              // Hidden proactive chats (Look around, Memory upkeep) are internal, never listed.
              chats: views.filter((view) => view.chat.metadata.hidden !== true).map(toBotChatView),
            })),
          ),
        [WS_METHODS.botChatsHistory]: (input) =>
          botRead(
            Effect.gen(function* () {
              const chats = yield* botRepository.listChats(input.botId);
              if (!chats.some((chat) => chat.chatId === input.chatId)) {
                return yield* new BotNotFoundError({
                  message: `Chat ${input.chatId} was not found for bot ${input.botId}.`,
                  botId: input.botId,
                  resourceId: input.chatId,
                });
              }
              const mirror = Option.getOrUndefined(
                yield* Effect.serviceOption(BotChatHistoryMirror.BotChatHistoryMirror),
              );
              if (mirror === undefined) {
                return yield* new BotRuntimeError({
                  message: "Chat history mirror is unavailable on this server.",
                });
              }
              const requestedLimit = input.limit ?? DEFAULT_CHAT_HISTORY_LIMIT;
              const limit = Math.min(
                Math.max(Math.trunc(requestedLimit), 1),
                MAX_CHAT_HISTORY_LIMIT,
              );
              const segments = yield* mirror
                .readChatHistory({
                  chatId: input.chatId,
                  ...(input.generation === undefined ? {} : { generation: input.generation }),
                  limit,
                })
                .pipe(
                  Effect.mapError(
                    (cause) => new BotRuntimeError({ message: botErrorMessage(cause) }),
                  ),
                );
              return {
                chatId: input.chatId,
                segments: segments.map((segment) => ({
                  ...segment,
                  environmentId: EnvironmentId.make(segment.environmentId),
                  threadId: ThreadId.make(segment.threadId),
                  attachments: segment.attachments.map((attachment) => ({
                    sha256: attachment.sha256,
                    bytes: attachment.bytes,
                    ...(attachment.name === undefined ? {} : { name: attachment.name }),
                    ...(attachment.mimeType === undefined ? {} : { mimeType: attachment.mimeType }),
                  })),
                })),
              };
            }),
          ),
        [WS_METHODS.botItemCommentsList]: (input) =>
          botRead(botRepository.listItemComments(input.itemId)).pipe(
            Effect.map((comments) => ({ comments })),
          ),
        [WS_METHODS.botWaitsList]: (input) =>
          botRead(
            botRepository.listActiveWaits({
              ...(input.botId === undefined ? {} : { botId: input.botId }),
              ...(input.itemId === undefined ? {} : { itemId: input.itemId }),
            }),
          ).pipe(
            Effect.map((waits) => ({
              waits:
                input.kind === undefined ? waits : waits.filter((wait) => wait.kind === input.kind),
            })),
          ),
        [WS_METHODS.botWorkersList]: (input) =>
          botRead(
            Effect.gen(function* () {
              const rawWorkers = yield* botHandoff.listWorkers(
                input.botId === undefined ? {} : { botId: input.botId },
              );
              const cheapFiltered = rawWorkers.filter((worker) => {
                if (
                  input.targetEnvironmentId !== undefined &&
                  String(worker.targetEnvironmentId) !== String(input.targetEnvironmentId)
                ) {
                  return false;
                }
                if (
                  input.controlState !== undefined &&
                  worker.control.state !== input.controlState
                ) {
                  return false;
                }
                return true;
              });
              // Derive native run state after cheap filters: a remote worker reports `unknown`,
              // and a `user_taken_over` thread may still have a running local run.
              const views = yield* botWorkerViews(cheapFiltered);
              const workers =
                input.status === undefined
                  ? views
                  : views.filter((worker) => worker.runStatus === input.status);
              return { workers };
            }),
          ),
        [WS_METHODS.botWorkersStop]: (input) => botWrite(stopBotWorker(input)),
        [WS_METHODS.botThreadResolve]: (input) =>
          botRead(
            botDatabase.transaction(
              Effect.gen(function* () {
                const sql = yield* SqlClient.SqlClient;
                const rows = yield* sql<{
                  readonly bot_id: string;
                  readonly chat_id: string;
                  readonly kind: string;
                }>`
                  SELECT cb.bot_id, cb.chat_id, c.kind
                  FROM chat_bindings AS cb
                  JOIN chats AS c ON c.chat_id = cb.chat_id
                  WHERE cb.environment_id = ${String(currentEnvironmentId)}
                    AND cb.thread_id = ${String(input.threadId)}
                    AND cb.is_current = 1
                    AND cb.status = 'ready'
                  LIMIT 1
                `;
                const row = rows[0];
                return {
                  match:
                    row === undefined
                      ? null
                      : {
                          botId: BotId.make(row.bot_id),
                          chatId: row.chat_id,
                          kind: row.kind,
                        },
                };
              }),
            ),
          ),
        [WS_METHODS.botWaitsAnswer]: (input) =>
          botWrite(
            botAnswer
              .answerPending({
                callerNamespace: botCallerNamespace,
                botId: input.botId,
                waitId: input.waitId,
                clientRequestId: input.clientRequestId,
                ...(input.expectedVersion === undefined
                  ? {}
                  : { expectedVersion: input.expectedVersion }),
                decision: input.decision,
              })
              .pipe(
                Effect.map((result) => ({
                  outcome: result.replayed
                    ? ("replayed" as const)
                    : result.outcome === "already_resolved"
                      ? ("already_resolved" as const)
                      : ("applied" as const),
                  wait: result.wait,
                  deliveryActionId: result.deliveryActionId,
                  deliveryDeferredReason: result.deliveryDeferredReason,
                  notice: result.notice,
                  staleOriginalRequest: result.staleOriginalRequest,
                })),
              ),
          ),
        [WS_METHODS.botActionsList]: (input) =>
          botRead(
            botDatabase.transaction(
              Effect.gen(function* () {
                const sql = yield* SqlClient.SqlClient;
                const actions = yield* botExecution.listActionsForBot(input.botId, {
                  ...(input.status === undefined ? {} : { status: input.status }),
                  ...(input.limit === undefined ? {} : { limit: input.limit }),
                });
                return yield* actionTraceViewsForBot(sql, input.botId, actions);
              }),
            ),
          ).pipe(Effect.map((actions) => ({ actions }))),
        [WS_METHODS.botActionsRecheck]: (input) =>
          botWrite(
            Effect.gen(function* () {
              const existing = yield* botOutbox.get(input.actionId);
              // An action of another bot is reported as missing, not as a cross-bot read.
              if (Option.isNone(existing) || existing.value.botId !== input.botId) {
                return yield* new BotNotFoundError({
                  message: `Action ${input.actionId} was not found for bot ${input.botId}.`,
                  botId: input.botId,
                  resourceId: input.actionId,
                });
              }
              const rechecked = yield* botExecution.recheckFrozenAction(input.actionId);
              if (Option.isNone(rechecked)) {
                return yield* new BotNotFoundError({
                  message: `Action ${input.actionId} was not found for bot ${input.botId}.`,
                  botId: input.botId,
                  resourceId: input.actionId,
                });
              }
              const action = yield* botDatabase.transaction(
                Effect.flatMap(SqlClient.SqlClient, (sql) =>
                  actionTraceViewForOutboxAction(sql, input.botId, rechecked.value),
                ),
              );
              return {
                action,
                resolved: rechecked.value.status !== "frozen_unknown",
              };
            }),
          ),
        [WS_METHODS.botChatsEnsureReady]: (input) =>
          botWrite(botConversation.ensureChatReady(input.botId, input.chatId)).pipe(
            Effect.map((view) => ({ chat: toBotChatView(view) })),
          ),
        [WS_METHODS.botHandoffThread]: (input) =>
          botWrite(
            Effect.gen(function* () {
              if (input.targetChatId !== undefined && input.targetChatId !== null) {
                const chats = yield* botRepository.listChats(input.botId);
                if (!chats.some((chat) => chat.chatId === input.targetChatId)) {
                  return yield* new BotNotFoundError({
                    message: `Chat ${input.targetChatId} was not found for bot ${input.botId}.`,
                    botId: input.botId,
                    resourceId: input.targetChatId,
                  });
                }
              }
              const page = yield* threadManagement
                .getTimelinePage(input.threadId, {
                  view: "activity",
                  limit: 1,
                  beforePosition: Number.POSITIVE_INFINITY,
                })
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new BotValidationError({
                        field: "threadId",
                        message: `Could not read thread ${input.threadId} for handoff: ${cause.message}`,
                      }),
                  ),
                );
              const messagePosition = page.items.at(-1)?.position ?? 0;
              const shell = yield* threadManagement.getThreadShell(input.threadId).pipe(
                Effect.mapError(
                  (cause) =>
                    new BotValidationError({
                      field: "threadId",
                      message: `Could not read thread ${input.threadId} for handoff: ${cause.message}`,
                    }),
                ),
              );
              const activityStatus = shell?.activityRunStatus ?? null;
              const sourceThreadBusy =
                shell !== null &&
                (shell.activeRunId != null ||
                  activityStatus === "preparing" ||
                  activityStatus === "starting" ||
                  activityStatus === "running" ||
                  activityStatus === "waiting");
              const notifyBot = Effect.fn("ws.botHandoff.notifyBot")(function* (
                notification: BotHandoffService.HandoffNotification,
              ) {
                const environmentId = yield* serverEnvironment.getEnvironmentId;
                // The receiving business chat is decided once by the handoff service; re-deriving
                // it here is what split the source thread and the notified chat apart.
                const chats = yield* botRepository.listChats(input.botId);
                const targetChat = chats.find((chat) => chat.chatId === notification.chatId);
                if (targetChat === undefined) {
                  return yield* new BotValidationError({
                    field: "targetChatId",
                    message: `Target chat ${notification.chatId} for bot ${input.botId} was not found.`,
                  });
                }
                const notificationText = `A thread was handed off to this bot (handoff ${notification.handoffId}).${
                  notification.goal === null ? "" : ` Goal: ${notification.goal}`
                }\nSource thread: ${notification.sourceThreadId} at position ${notification.messagePosition}.`;
                const coordinator = yield* BotTurnRouter.readBotCoordinatorStateFailClosed(
                  botDatabase,
                  input.botId,
                ).pipe(Effect.orElseSucceed(() => null));
                const remoteCoordinator =
                  coordinator !== null &&
                  coordinator.status === "active" &&
                  coordinator.activeMachineId !== null &&
                  coordinator.activeMachineId !== String(environmentId) &&
                  !BotTurnRouter.isBotCoordinatorSentinelMachineId(coordinator.activeMachineId);
                if (remoteCoordinator) {
                  // The chat's live thread belongs to the coordinator machine, so route the
                  // notification there instead of sending locally on H or leaving an undrained row.
                  const result = yield* BotRuntimeLayer.executeBotTurnOnActiveCoordinator({
                    botId: input.botId,
                    chatId: notification.chatId,
                    commandId: `handoff:${notification.handoffId}`,
                    text: notificationText,
                    source: "system",
                  }).pipe(
                    Effect.provideService(BotPersistence.BotDatabase, botDatabase),
                    Effect.provideService(BotRepository.BotRepository, botRepository),
                    Effect.provideService(ServerEnvironment.ServerEnvironment, serverEnvironment),
                    Effect.provideService(PeerLinks.PeerLinks, peerLinks),
                    Effect.provideService(
                      ThreadManagementService.ThreadManagementService,
                      threadManagement,
                    ),
                    Effect.provideService(
                      BotConversationService.BotConversationService,
                      botConversation,
                    ),
                  );
                  return { delivered: true, runId: String(result.runId), sessionId: null };
                }
                let bound = yield* BotRuntimeLayer.resolveBoundBotThread(
                  botDatabase,
                  input.botId,
                  targetChat,
                );
                if (Option.isNone(bound)) {
                  // A chat the user asked to receive a handoff gets its own thread first; the
                  // queued notification below is the fallback only if that fails.
                  yield* botConversation.ensureChatReady(input.botId, notification.chatId).pipe(
                    Effect.asVoid,
                    Effect.catchCause((cause) =>
                      Effect.logWarning("Could not make the handoff chat ready", {
                        botId: input.botId,
                        chatId: notification.chatId,
                        cause: Cause.pretty(cause),
                      }),
                    ),
                  );
                  bound = yield* BotRuntimeLayer.resolveBoundBotThread(
                    botDatabase,
                    input.botId,
                    targetChat,
                  );
                }
                if (Option.isSome(bound)) {
                  const sent = yield* BotRuntimeLayer.sendBotThreadTurn(
                    {
                      threadManagement,
                      threadControl,
                      conversation: botConversation,
                      database: botDatabase,
                    },
                    {
                      environmentId,
                      botId: input.botId,
                      threadId: bound.value.threadId,
                      text: notificationText,
                      commandId: `handoff:${notification.handoffId}`,
                      messageId: `handoff-message:${notification.handoffId}`,
                      mode: "auto",
                      createdBy: "agent",
                      allowInitialBind: true,
                    },
                  );
                  return sent.run.id;
                }
                const bot = yield* botRepository.getBot(notification.botId);
                const actionId = `handoff-notify:${notification.handoffId}`;
                const enqueued = yield* botOutbox.enqueueWithBusinessEffect(
                  {
                    actionId,
                    idempotencyKey: `handoff-notify:${notification.handoffId}`,
                    targetEnvironmentId: environmentId,
                    targetThreadId: null,
                    commandType: "handoff.notify",
                    payload: notification,
                    itemId: notification.itemId,
                    botId: notification.botId,
                    botEpoch: bot.activeEpoch,
                  },
                  Effect.void,
                );
                // The enqueue is not delivery evidence: report the queued action, so the handoff
                // stays `pending_delivery` until its real target receipt arrives.
                return {
                  delivered: false,
                  queued: true,
                  status: "pending_delivery" as const,
                  actionId: enqueued.actionId,
                  sessionId: null,
                };
              });
              return yield* botHandoff.handOffThread({
                sourceEnvironmentId: input.environmentId,
                sourceThreadId: input.threadId,
                messagePosition,
                target: { kind: "existing", botId: input.botId },
                ...(input.targetChatId === undefined ? {} : { targetChatId: input.targetChatId }),
                sourceThreadBusy,
                ...(input.goal === undefined ? {} : { goal: input.goal }),
                clientRequestId: input.clientRequestId,
                notifyBot: (notification) =>
                  notifyBot(notification).pipe(
                    Effect.mapError(
                      (cause) =>
                        new BotValidationError({
                          field: "notifyBot",
                          message: botErrorMessage(cause),
                        }),
                    ),
                  ),
              });
            }),
          ),
        [WS_METHODS.botAutomationsList]: (input) =>
          botRead(botRepository.listAutomations(input.botId)).pipe(
            Effect.map((automations) => ({
              automations: automations
                .filter((automation) => !BotAutomationService.isInternalBotAutomation(automation))
                .filter(
                  (automation) => input.status === undefined || automation.status === input.status,
                )
                .map(toBotAutomationView),
            })),
          ),
        [WS_METHODS.botAutomationsUpsert]: (input) =>
          botWrite(
            Effect.gen(function* () {
              const deliveryTarget = input.deliveryTarget?.trim();
              const config: BotAutomationService.BotAutomationConfig = {
                prompt: input.prompt,
                ...(deliveryTarget === undefined || deliveryTarget.length === 0
                  ? {}
                  : deliveryTarget === "none"
                    ? { resultsTo: "none" as const }
                    : deliveryTarget === "home"
                      ? { resultsTo: "chat" as const }
                      : { resultsTo: "chat" as const, deliveryChatId: deliveryTarget }),
              };
              const schedule = input.schedule.trim();
              const lowerSchedule = schedule.toLowerCase();
              const eventSourceInput = input.eventSource?.trim() ?? "";
              const onceAtInput = input.onceAt?.trim() ?? "";
              const isEvent = lowerSchedule.startsWith("event:") || eventSourceInput.length > 0;
              const isOnce =
                !isEvent && (lowerSchedule.startsWith("once:") || onceAtInput.length > 0);
              const trigger = isEvent
                ? {
                    triggerKind: "event" as const,
                    schedule: null,
                    eventSource:
                      eventSourceInput.length > 0
                        ? eventSourceInput
                        : schedule.slice("event:".length).trim(),
                  }
                : isOnce
                  ? {
                      triggerKind: "once" as const,
                      schedule: null,
                      onceAt:
                        onceAtInput.length > 0
                          ? onceAtInput
                          : schedule.slice("once:".length).trim(),
                    }
                  : { triggerKind: "schedule" as const, schedule };
              return yield* botAutomation.saveAutomation({
                botId: input.botId,
                ...(input.automationId === undefined ? {} : { automationId: input.automationId }),
                name: input.title,
                ...trigger,
                timeZone: input.timeZone,
                ...(input.status === undefined ? {} : { status: input.status }),
                config,
              });
            }),
          ).pipe(Effect.map((automation) => ({ automation: toBotAutomationView(automation) }))),
        [WS_METHODS.botAutomationsPause]: (input) =>
          botWrite(botAutomation.setAutomationEnabled(input.automationId, false)).pipe(
            Effect.map((automation) => ({ automation: toBotAutomationView(automation) })),
          ),
        [WS_METHODS.botAutomationsResume]: (input) =>
          botWrite(botAutomation.setAutomationEnabled(input.automationId, true)).pipe(
            Effect.map((automation) => ({ automation: toBotAutomationView(automation) })),
          ),
        [WS_METHODS.botAutomationsRunNow]: (input) =>
          botWrite(botAutomation.runNow(input.automationId)).pipe(
            Effect.map((run) => ({
              run: {
                ...run,
                status: run.status === "failed" ? ("dispatch_failed" as const) : run.status,
              },
            })),
          ),
        [WS_METHODS.botAutomationsDelete]: (input) =>
          botWrite(
            botAutomation.deleteAutomation(
              input.automationId,
              input.expectedEpoch === undefined
                ? undefined
                : { expectedEpoch: input.expectedEpoch },
            ),
          ).pipe(Effect.map((deleted) => ({ automationId: input.automationId, deleted }))),
        [WS_METHODS.botAutomationsCancelRun]: (input) =>
          botWrite(
            botAutomation.cancelRun(
              input.runId,
              input.expectedEpoch === undefined
                ? undefined
                : { expectedEpoch: input.expectedEpoch },
            ),
          ).pipe(Effect.map((run) => ({ run: toBotAutomationRunView(run) }))),
        [WS_METHODS.botAutomationsListRuns]: (input) =>
          botRead(
            botAutomation.listRuns({
              ...(input.botId === undefined ? {} : { botId: String(input.botId) }),
              ...(input.automationId === undefined ? {} : { automationId: input.automationId }),
              ...(input.limit === undefined ? {} : { limit: input.limit }),
              excludeInternal: input.automationId === undefined,
            }),
          ).pipe(Effect.map((runs) => ({ runs: runs.map(toBotAutomationRunView) }))),
        [WS_METHODS.botWebhooksGet]: (input) =>
          botRead(
            Effect.gen(function* () {
              const webhooks = yield* requireBotWebhooks;
              return { webhook: yield* webhooks.getWebhook(input) };
            }),
          ),
        [WS_METHODS.botWebhooksCreate]: (input) =>
          botWrite(
            Effect.gen(function* () {
              const webhooks = yield* requireBotWebhooks;
              const result = yield* webhooks.createWebhook({
                botId: input.botId,
                automationId: input.automationId,
                ...(input.chatId === undefined ? {} : { chatId: input.chatId }),
                ...(input.hmacSecret === undefined ? {} : { hmacSecret: input.hmacSecret }),
                ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
              });
              return {
                webhook: result.webhook,
                ...(result.hmacSecret === undefined ? {} : { hmacSecret: result.hmacSecret }),
              };
            }),
          ),
        [WS_METHODS.botWebhooksRotate]: (input) =>
          botWrite(
            Effect.gen(function* () {
              const webhooks = yield* requireBotWebhooks;
              const result = yield* webhooks.rotateWebhook(input);
              return { webhook: result.webhook };
            }),
          ),
        [WS_METHODS.botWebhooksSignatureUpdate]: (input) =>
          botWrite(
            Effect.gen(function* () {
              const webhooks = yield* requireBotWebhooks;
              const result = yield* webhooks.updateWebhookSignature({
                botId: input.botId,
                automationId: input.automationId,
                hmacEnabled: input.hmacEnabled,
                ...(input.hmacSecret === undefined ? {} : { hmacSecret: input.hmacSecret }),
                ...(input.rotateSecret === undefined ? {} : { rotateSecret: input.rotateSecret }),
              });
              return {
                webhook: result.webhook,
                ...(result.hmacSecret === undefined ? {} : { hmacSecret: result.hmacSecret }),
              };
            }),
          ),
        [WS_METHODS.botWebhooksDelete]: (input) =>
          botWrite(
            Effect.gen(function* () {
              const webhooks = yield* requireBotWebhooks;
              const deleted = yield* webhooks.deleteWebhook(input);
              return { automationId: input.automationId, deleted };
            }),
          ),
        [WS_METHODS.botConnectorsList]: (input) =>
          botRead(
            botConnectors.listAccounts({
              ...(input.botId === undefined ? {} : { botId: input.botId }),
              ...(input.platform === undefined ? {} : { platform: input.platform }),
            }),
          ).pipe(Effect.map((accounts) => ({ accounts }))),
        [WS_METHODS.botConnectorsConnect]: (input) =>
          botWrite(
            Effect.gen(function* () {
              const credentialConfig =
                input.credentials === undefined
                  ? undefined
                  : Object.fromEntries(
                      Object.entries(input.credentials).filter(
                        (entry): entry is [string, string] => entry[1] !== undefined,
                      ),
                    );
              return yield* botConnectors.connectAccount({
                accountId: input.accountId,
                botId: input.botId,
                platform: input.platform,
                externalAccountId: input.accountId,
                ...(typeof input.displayName === "string"
                  ? { displayName: input.displayName }
                  : {}),
                ...(credentialConfig === undefined ? {} : { config: credentialConfig }),
                ...(input.pairingCode === undefined ? {} : { pairingCode: input.pairingCode }),
                ...(input.allowedSenderIds === undefined
                  ? {}
                  : { allowedSenderIds: input.allowedSenderIds }),
                ...(input.region === undefined ? {} : { region: input.region }),
                ...(input.connectionMode === undefined
                  ? {}
                  : { connectionMode: input.connectionMode }),
              });
            }),
          ).pipe(Effect.map((account) => ({ account }))),
        [WS_METHODS.botConnectorsDisconnect]: (input) =>
          botWrite(
            Effect.gen(function* () {
              const account = yield* botConnectors.getAccount(input.accountId);
              if (account !== undefined && account.platform !== input.platform) {
                return yield* new BotValidationError({
                  field: "platform",
                  message: `Connector account ${input.accountId} is on ${account.platform}, not ${input.platform}.`,
                });
              }
              return yield* botConnectors.disconnectAccount(input.accountId);
            }),
          ).pipe(Effect.map((account) => ({ account }))),
        [WS_METHODS.botConnectorsLarkStartQr]: (input) =>
          botWrite(
            Effect.gen(function* () {
              const bot = yield* botRepository.getBot(input.botId);
              return yield* botConnectors.startLarkQrRegistration({
                botId: input.botId,
                region: input.region,
                botName: input.botName ?? bot.name,
                ...(input.botDesc === undefined ? {} : { botDesc: input.botDesc }),
                ...(input.accountId === undefined ? {} : { accountId: input.accountId }),
                ...(typeof input.displayName === "string"
                  ? { displayName: input.displayName }
                  : {}),
              });
            }),
          ),
        [WS_METHODS.botConnectorsLarkPollQr]: (input) =>
          botWrite(botConnectors.pollLarkQrRegistration(input.sessionId)),
        [WS_METHODS.botConnectorsLarkCancelQr]: (input) =>
          botWrite(botConnectors.cancelLarkQrRegistration(input.sessionId)),
        [WS_METHODS.botConnectorsTelegramSetup]: (input) =>
          botWrite(
            botConnectors.setupTelegramBot({
              botToken: input.botToken,
              ...(input.deleteExistingWebhook === undefined
                ? {}
                : { deleteExistingWebhook: input.deleteExistingWebhook }),
              ...(input.clearExistingWebhook === undefined
                ? {}
                : { clearExistingWebhook: input.clearExistingWebhook }),
            }),
          ),
        [WS_METHODS.botFoldersList]: () =>
          botRead(botRepository.listFolders()).pipe(Effect.map((folders) => ({ folders }))),
        [WS_METHODS.botFoldersUpsert]: (input) =>
          botWrite(
            botRepository.upsertFolder({
              name: input.name,
              ...(input.folderId === undefined ? {} : { folderId: input.folderId }),
              ...(input.position === undefined ? {} : { position: input.position }),
              ...(input.collapsed === undefined ? {} : { collapsed: input.collapsed }),
            }),
          ).pipe(Effect.map((folder) => ({ folder }))),
        [WS_METHODS.botFoldersDelete]: (input) =>
          botWrite(botRepository.deleteFolder(input.folderId)).pipe(
            Effect.map((deleted) => ({ folderId: input.folderId, deleted })),
          ),
        [WS_METHODS.botProactiveGet]: (input) =>
          botRead(botAutomation.getProactiveSettings(input.botId)).pipe(
            Effect.map((settings) => toBotProactiveSettingsView(input.botId, settings)),
          ),
        [WS_METHODS.botProactiveSave]: (input) =>
          botWrite(
            botAutomation.saveProactiveSettings(input.botId, {
              ...(input.lookAround === undefined
                ? {}
                : {
                    lookAround: {
                      on: input.lookAround.enabled,
                      schedule: input.lookAround.schedule,
                      focus: input.lookAround.focus,
                    },
                  }),
              ...(input.tidyUp === undefined
                ? {}
                : {
                    tidyUp: {
                      on: input.tidyUp.enabled,
                      schedule: input.tidyUp.schedule,
                    },
                  }),
            }),
          ).pipe(Effect.map((settings) => toBotProactiveSettingsView(input.botId, settings))),
        [WS_METHODS.botProactiveRunNow]: (input) =>
          botWrite(
            Effect.gen(function* () {
              if (input.kind === "look_around") {
                const result = yield* botAutomation.runLookAroundNow(input.botId);
                if (result.run === null) {
                  return yield* new BotConflictError({
                    message: result.error ?? `Look around did not run (${result.outcome}).`,
                    botId: input.botId,
                    code: `proactive_${result.outcome}`,
                  });
                }
                return { run: toBotAutomationRunView(result.run) };
              }
              const result = yield* botAutomation.runTidyUp(input.botId);
              return { run: toBotAutomationRunView(result.run) };
            }),
          ),
        [WS_METHODS.botSuggestionsList]: (input) =>
          botRead(
            input.status === undefined
              ? botAutomation.listSuggestions(input.botId)
              : botAutomation.listSuggestions(input.botId, input.status),
          ).pipe(
            Effect.map((suggestions) => ({
              suggestions: suggestions.map(toBotSuggestionView),
            })),
          ),
        [WS_METHODS.botSuggestionsAccept]: (input) =>
          botWrite(
            Effect.gen(function* () {
              const suggestion = yield* botAutomation.acceptSuggestion(input.suggestionId);
              const ask = suggestion.ask.trim();
              if (ask.length === 0) {
                return {
                  suggestion: toBotSuggestionView(suggestion),
                  startedThreadId: null,
                  startedRunId: null,
                };
              }
              // Starting the accepted work on the active coordinator is best effort: accepting still succeeds.
              const started = yield* Effect.gen(function* () {
                const chats = yield* botRepository.listChats(suggestion.botId);
                const home =
                  chats.find((chat) => chat.kind === "home" && chat.status === "open") ??
                  chats.find((chat) => chat.kind === "home");
                if (home === undefined) return null;
                const result = yield* BotRuntimeLayer.executeBotTurnOnActiveCoordinator({
                  botId: suggestion.botId,
                  chatId: home.chatId,
                  commandId: `bot-suggestion-start:${suggestion.suggestionId}`,
                  text: ask,
                  source: "owner",
                });
                return {
                  threadId: ThreadId.make(result.threadId),
                  runId: RunId.make(result.runId),
                };
              }).pipe(
                Effect.catchCause((cause) =>
                  Cause.hasInterruptsOnly(cause)
                    ? Effect.interrupt
                    : Effect.logWarning(
                        "Accepted suggestion could not start on the active coordinator",
                        {
                          botId: suggestion.botId,
                          suggestionId: suggestion.suggestionId,
                          cause,
                        },
                      ).pipe(Effect.as(null)),
                ),
              );
              return {
                suggestion: toBotSuggestionView(suggestion),
                startedThreadId: started?.threadId ?? null,
                startedRunId: started?.runId ?? null,
              };
            }),
          ),
        [WS_METHODS.botSuggestionsDismiss]: (input) =>
          botWrite(botAutomation.dismissSuggestion(input.suggestionId)).pipe(
            Effect.map((suggestion) => ({ suggestion: toBotSuggestionView(suggestion) })),
          ),
        [WS_METHODS.botTidyUpUndo]: (input) =>
          botWrite(botAutomation.undoTidyUp(input.botId, input.revisionId)).pipe(
            Effect.map((result) => ({
              botId: BotId.make(result.undo.botId),
              path: result.undo.path,
              revision: result.undo.revision,
              content: result.undo.content,
              revertedFromRevision: result.undo.revertedFromRevision,
              createdAt: result.undo.createdAt,
              replayed: result.undo.replayed,
              diff: result.diff,
              run: toBotAutomationRunView(result.run),
            })),
          ),
        [WS_METHODS.botGroupsList]: () =>
          botRead(botGroups.listGroups().pipe(Effect.flatMap(listBotGroupViews))).pipe(
            Effect.map((groups) => ({ groups })),
          ),
        [WS_METHODS.botGroupsCreate]: (input) =>
          botWrite(
            botGroups
              .createGroup({
                ...(input.id === undefined ? {} : { id: input.id }),
                name: input.name,
                members: [
                  ...(input.memberBotIds ?? []).map((botId) => ({ botId })),
                  ...(input.members ?? []),
                ],
                ...(input.initialTopicTitle === undefined
                  ? {}
                  : { initialTopicTitle: input.initialTopicTitle }),
              })
              .pipe(
                Effect.flatMap((created) => {
                  const { initialThread, ...group } = created;
                  return botGroups.listMembers(created.id).pipe(
                    Effect.map((members) => ({
                      group: toBotGroupView(group, members),
                      ...(initialThread === undefined ? {} : { initialThread }),
                    })),
                  );
                }),
              ),
          ),
        [WS_METHODS.botGroupsMembersList]: (input) =>
          botRead(
            mapBotGroupValidation(
              botGroups.listMembers(input.groupId).pipe(
                Effect.map((members) => ({
                  members: members.map(toBotGroupMemberView),
                })),
              ),
            ),
          ),
        [WS_METHODS.botGroupsMembersAdd]: (input) =>
          botWrite(
            mapBotGroupValidation(
              botGroups.addMember({
                groupId: input.groupId,
                botId: input.botId,
                ...(input.machineId === undefined ? {} : { machineId: input.machineId }),
                ...(input.handle === undefined ? {} : { handle: input.handle }),
                ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
              }),
            ),
          ).pipe(Effect.map((member) => ({ member: toBotGroupMemberView(member) }))),
        [WS_METHODS.botGroupsMembersRemove]: (input) =>
          botWrite(
            mapBotGroupValidation(
              botGroups
                .removeMemberWithStatus({
                  groupId: input.groupId,
                  botId: input.botId,
                  ...(input.machineId === undefined ? {} : { machineId: input.machineId }),
                })
                .pipe(
                  Effect.map(({ member, wasActive }) => ({
                    groupId: input.groupId,
                    botId: input.botId,
                    removed: wasActive,
                    member: member === null ? null : toBotGroupMemberView(member),
                  })),
                ),
            ),
          ),
        [WS_METHODS.botGroupsThreadNew]: (input) =>
          botWrite(
            botGroups.newThread({
              groupId: input.groupId,
              title: input.title ?? "New thread",
            }),
          ).pipe(Effect.map((thread) => ({ thread }))),
        [WS_METHODS.botGroupsThreadDelete]: (input) =>
          botWrite(
            mapBotGroupValidation(
              botGroups.deleteThread({
                groupId: input.groupId,
                threadId: input.threadId,
              }),
            ),
          ).pipe(
            Effect.map((deleted) => ({
              groupId: input.groupId,
              threadId: input.threadId,
              deleted,
            })),
          ),
        [WS_METHODS.botGroupsThreadsList]: (input) =>
          botRead(
            mapBotGroupValidation(
              botGroups.listThreadsPage({
                groupId: input.groupId,
                ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
                ...(input.limit === undefined ? {} : { limit: input.limit }),
              }),
            ),
          ),
        [WS_METHODS.botGroupsMessagesList]: (input) =>
          botRead(
            mapBotGroupValidation(
              botGroups.listMessagesPage({
                groupId: input.groupId,
                threadId: input.threadId,
                ...(input.beforeSequence === undefined
                  ? {}
                  : { beforeSequence: input.beforeSequence }),
                ...(input.afterSequence === undefined
                  ? {}
                  : { afterSequence: input.afterSequence }),
                ...(input.limit === undefined ? {} : { limit: input.limit }),
              }),
            ),
          ),
        [WS_METHODS.botGroupsMessageSend]: (input) =>
          botWrite(
            Effect.gen(function* () {
              if (input.senderKind !== "user") {
                return yield* new BotValidationError({
                  field: "senderKind",
                  message: "Client group messages must use senderKind 'user'.",
                });
              }
              // A caller-supplied key replays an owner retry instead of posting the message twice.
              const clientRequestId =
                input.clientRequestId === undefined || input.clientRequestId.length === 0
                  ? yield* random.uuidV4().pipe(Effect.orDie)
                  : input.clientRequestId;
              return yield* botGroups.sendMessage({
                groupId: input.groupId,
                threadId: input.threadId,
                senderKind: "user",
                text: input.text,
                clientRequestId,
              });
            }),
          ),
        [WS_METHODS.botGroupsRunStop]: (input) =>
          botWrite(botGroups.stopGroupRun(input.groupId, input.threadId)),
        [WS_METHODS.botSwitchStatus]: (input) =>
          botRead(botCoordinatorSwitch.getCoordinatorState(input.botId)).pipe(
            Effect.map((state) => (Option.isSome(state) ? state.value : null)),
          ),
        [WS_METHODS.botSwitchPreflight]: (input) =>
          botWrite(
            Effect.gen(function* () {
              const currentEnvironmentId = yield* serverEnvironment.getEnvironmentId;
              const localMachineId = String(currentEnvironmentId);
              const bot = yield* botRepository.getBot(input.botId);
              const stateOption = yield* botCoordinatorSwitch
                .getCoordinatorState(input.botId)
                .pipe(
                  Effect.orElseSucceed(() => Option.none<BotCoordinatorSwitch.CoordinatorState>()),
                );
              const coordinatorState = Option.getOrUndefined(stateOption);
              const recordedHome = coordinatorState?.recordedHomeMachineId?.trim() ?? "";
              const homeMachineId = recordedHome.length > 0 ? recordedHome : localMachineId;
              const sourceMachineId = coordinatorState?.activeMachineId?.trim() ?? "";
              const links = yield* peerLinks.list.pipe(Effect.orElseSucceed(() => []));
              const linkStatusFor = (machineId: string) =>
                links.find((link) => String(link.environmentId) === machineId)?.status;
              let homeReachable = homeMachineId === localMachineId;
              if (!homeReachable) {
                homeReachable = linkStatusFor(homeMachineId) === "reachable";
              }
              const sourceReachability = resolvePeerSourceReachability(
                localMachineId,
                sourceMachineId,
                links,
              );
              const lastConfirmedAt = coordinatorState?.updatedAt ?? null;
              const sourceBoundWorkers: Array<BotCoordinatorSwitch.SourceBoundWorkerSummary> = [];
              if (coordinatorState !== undefined && sourceMachineId.length > 0) {
                const rawWorkers = yield* botHandoff
                  .listWorkers({ botId: input.botId })
                  .pipe(Effect.orElseSucceed(() => []));
                const views = yield* botWorkerViews(rawWorkers).pipe(
                  Effect.orElseSucceed(() => []),
                );
                for (const worker of views) {
                  const workerEnvironmentId = String(worker.workerEnvironmentId);
                  const targetEnvironmentId = String(worker.targetEnvironmentId ?? "");
                  if (
                    workerEnvironmentId !== sourceMachineId &&
                    targetEnvironmentId !== sourceMachineId
                  ) {
                    continue;
                  }
                  const runStatus = worker.runStatus ?? "unknown";
                  const active =
                    runStatus === "running" ||
                    runStatus === "waiting" ||
                    (runStatus === "unknown" && worker.control.state === "bot_managed");
                  if (!active) continue;
                  sourceBoundWorkers.push({
                    workerId: worker.workerId,
                    botId: String(worker.botId),
                    workerEnvironmentId,
                    workerThreadId:
                      worker.workerThreadId === null ? null : String(worker.workerThreadId),
                    title: null,
                    status: runStatus,
                    runStatus,
                    controlState: worker.control.state,
                    itemId: worker.itemId,
                    updatedAt: worker.updatedAt,
                  });
                }
              }
              const isLocal = String(input.targetEnvironmentId) === localMachineId;
              let probe: BotCoordinatorSwitch.PreflightProbe;
              if (isLocal) {
                const instances = yield* providerInstances.listInstances.pipe(
                  Effect.orElseSucceed(() => []),
                );
                const snapshots = yield* Effect.forEach(
                  instances,
                  (instance) =>
                    instance.snapshot.getSnapshot.pipe(Effect.orElseSucceed(() => null)),
                  { concurrency: "unbounded" },
                );
                const modelAvailable = snapshots.some(
                  (snapshot) =>
                    snapshot !== null &&
                    snapshot.enabled &&
                    snapshot.installed &&
                    snapshot.status !== "error" &&
                    snapshot.status !== "disabled" &&
                    snapshot.auth.status !== "unauthenticated",
                );
                const bindings = bot.projectBindings;
                const repoMapped =
                  bindings.length === 0
                    ? true
                    : yield* Effect.forEach(
                        bindings,
                        (binding) =>
                          projectStore.get(ProjectId.make(binding.projectId)).pipe(
                            Effect.map(Option.isSome),
                            Effect.orElseSucceed(() => false),
                          ),
                        { concurrency: "unbounded" },
                      ).pipe(Effect.map((results) => results.every(Boolean)));
                const identity = yield* Effect.serviceOption(
                  ServerEnvironment.ServerEnvironmentIdentity,
                );
                const authValid = Option.isSome(identity)
                  ? yield* identity.value.getEnvironmentId.pipe(
                      Effect.map(
                        (environmentId) => String(environmentId) === String(currentEnvironmentId),
                      ),
                      Effect.orElseSucceed(() => false),
                    )
                  : false;
                probe = {
                  connected: true,
                  modelAvailable,
                  repoMapped,
                  requiredTools: [],
                  availableTools: [],
                  authValid,
                };
              } else {
                const peerProbe = yield* botCoordinatorSwitch.probePeerTarget({
                  botId: input.botId,
                  targetMachineId: input.targetEnvironmentId,
                  requiredTools: [],
                  requiredRepoPaths: [],
                });
                if (Option.isSome(peerProbe)) {
                  probe = peerProbe.value;
                } else {
                  // The switch service has no transport of its own here, so ask the target over
                  // its peer link. A link that cannot be resolved or an unanswered probe keeps
                  // every capability false instead of reporting a green machine.
                  const transport = BotRuntimeLayer.makePeerLinksBotSwitchTransport({
                    peerLinks,
                    environmentId: currentEnvironmentId,
                  });
                  const state = yield* botCoordinatorSwitch
                    .getCoordinatorState(input.botId)
                    .pipe(
                      Effect.orElseSucceed(() =>
                        Option.none<BotCoordinatorSwitch.CoordinatorState>(),
                      ),
                    );
                  const live = yield* transport
                    .probeTarget({
                      targetMachineId: input.targetEnvironmentId,
                      botId: input.botId,
                      sourceEpoch: Option.isSome(state) ? state.value.activeEpoch : 1,
                      requiredTools: [],
                      requiredRepoPaths: [],
                    })
                    .pipe(Effect.option);
                  if (Option.isSome(live)) {
                    probe = {
                      connected: live.value.connected,
                      modelAvailable: live.value.modelAvailable,
                      repoMapped: live.value.repoMapped,
                      requiredTools: live.value.requiredTools,
                      availableTools: live.value.availableTools,
                      authValid: live.value.authValid,
                    };
                  } else {
                    const links = yield* peerLinks.list.pipe(Effect.orElseSucceed(() => []));
                    const link = links.find(
                      (candidate) =>
                        String(candidate.environmentId) === String(input.targetEnvironmentId),
                    );
                    const connected = link !== undefined && link.status === "reachable";
                    probe = {
                      connected,
                      modelAvailable: false,
                      repoMapped: false,
                      requiredTools: [],
                      availableTools: [],
                      authValid: false,
                    };
                  }
                }
              }
              probe = {
                ...probe,
                sourceReachability,
                homeReachable,
                lastConfirmedAt,
                sourceBoundWorkers,
              };
              return yield* botCoordinatorSwitch
                .preflight(input.botId, input.targetEnvironmentId, probe)
                .pipe(
                  Effect.catchTags({
                    BotPreflightFailedError: Effect.fn("ws.botSwitchPreflight.failedReport")(
                      function* () {
                        const checkedAt = DateTime.formatIso(yield* DateTime.now);
                        return {
                          ok: false,
                          botId: input.botId,
                          targetMachineId: input.targetEnvironmentId,
                          requiredTools: [],
                          checkedAt,
                          sourceReachability,
                          homeReachable,
                          lastConfirmedAt,
                          unresolvedActions: [],
                          sourceBoundWorkers,
                        };
                      },
                    ),
                  }),
                );
            }),
          ),
        [WS_METHODS.botSwitchInitiate]: (input) =>
          botWrite(
            Effect.gen(function* () {
              const state = yield* botCoordinatorSwitch.getCoordinatorState(input.botId);
              if (Option.isNone(state)) {
                return yield* new BotCoordinatorSwitch.BotCoordinatorNotFoundError({
                  botId: input.botId,
                });
              }
              const switchId = yield* random.uuidV4().pipe(Effect.orDie);
              return yield* botCoordinatorSwitch.initiateSwitch(
                input.botId,
                input.targetEnvironmentId,
                {
                  switchId,
                  expectedEpoch: state.value.activeEpoch,
                  sourceOffline: false,
                },
              );
            }),
          ),
        [WS_METHODS.botSwitchCommit]: (input) =>
          botWrite(
            Effect.gen(function* () {
              const existing = yield* botCoordinatorSwitch.getSwitch(input.switchId);
              if (Option.isNone(existing)) {
                return yield* new BotCoordinatorSwitch.BotSwitchNotFoundError({
                  switchId: input.switchId,
                });
              }
              return yield* botCoordinatorSwitch.commitSwitch(
                existing.value.botId,
                input.switchId,
                existing.value.toMachineId,
              );
            }),
          ),
        [WS_METHODS.botSwitchMove]: (input) =>
          botWrite(
            Effect.gen(function* () {
              const requestedSwitchId = input.switchId?.trim();
              const switchId =
                requestedSwitchId !== undefined && requestedSwitchId.length > 0
                  ? requestedSwitchId
                  : yield* random.uuidV4().pipe(Effect.orDie);
              let verifiedHomeReachable: boolean | undefined;
              const stateOption = yield* botCoordinatorSwitch
                .getCoordinatorState(input.botId)
                .pipe(
                  Effect.orElseSucceed(() => Option.none<BotCoordinatorSwitch.CoordinatorState>()),
                );
              const state = Option.getOrUndefined(stateOption);
              let verifiedSourceReachability:
                | BotCoordinatorSwitch.SwitchSourceReachability
                | undefined;
              if (state !== undefined) {
                const localMachineId = String(currentEnvironmentId);
                const recordedHome = state.recordedHomeMachineId?.trim() ?? "";
                const homeMachineId = recordedHome.length > 0 ? recordedHome : localMachineId;
                const sourceMachineId = state.activeMachineId.trim();
                const needsHomeLinkCheck = homeMachineId !== localMachineId;
                const needsSourceLinkCheck =
                  sourceMachineId.length > 0 && sourceMachineId !== localMachineId;
                const links =
                  needsHomeLinkCheck || needsSourceLinkCheck
                    ? yield* peerLinks.list.pipe(Effect.orElseSucceed(() => []))
                    : [];
                if (homeMachineId !== localMachineId) {
                  const homeReachable = links.some(
                    (link) =>
                      String(link.environmentId) === homeMachineId && link.status === "reachable",
                  );
                  verifiedHomeReachable = homeReachable;
                  if (!homeReachable) {
                    return yield* new BotCoordinatorSwitch.BotSwitchConflictError({
                      botId: input.botId,
                      switchId,
                      reason: "Home machine is offline; cannot switch right now",
                    });
                  }
                  // An offline source cannot demote or revoke itself, so only those moves need
                  // Home to confirm this machine still holds the coordinator lease.
                  if (input.sourceOffline === true) {
                    const activeSwitchRows = yield* botDatabase
                      .transaction(
                        Effect.flatMap(
                          SqlClient.SqlClient,
                          (sql) =>
                            sql<{ readonly active_switch_id: string | null }>`
                            SELECT active_switch_id
                            FROM bot_coordinator_state
                            WHERE bot_id = ${input.botId}
                            LIMIT 1
                          `,
                        ),
                      )
                      .pipe(Effect.orElseSucceed(() => []));
                    const activeSwitchId = activeSwitchRows[0]?.active_switch_id?.trim() ?? "";
                    if (activeSwitchId.length === 0) {
                      return yield* new BotCoordinatorSwitch.BotSwitchConflictError({
                        botId: input.botId,
                        switchId,
                        reason: "Home authority could not confirm this machine's coordinator lease",
                      });
                    }
                    const confirm = BotCoordinatorSwitch.makeCoordinatorConfirmation({
                      cache: new Map<string, number>(),
                      localMachineId,
                      peerLinks,
                    });
                    yield* confirm({
                      homeMachineId,
                      botId: input.botId,
                      expectedEpoch: input.expectedEpoch ?? state.activeEpoch,
                      switchId: activeSwitchId,
                    }).pipe(
                      Effect.mapError(
                        (cause) =>
                          new BotCoordinatorSwitch.BotSwitchConflictError({
                            botId: input.botId,
                            switchId,
                            reason:
                              cause.code === "coordinator_unconfirmed"
                                ? "Home machine is offline; cannot switch right now"
                                : `Home authority rejected this move: ${cause.reason}`,
                          }),
                      ),
                    );
                  }
                } else {
                  verifiedHomeReachable = true;
                }
                verifiedSourceReachability = resolvePeerSourceReachability(
                  localMachineId,
                  sourceMachineId,
                  links,
                );
              }
              // A move back to this machine still needs the peer transport for its remote source's
              // schedule demotion and revocation; a local target is activated in-process.
              const peerTransport = BotRuntimeLayer.makePeerLinksBotSwitchTransport({
                peerLinks,
                environmentId: currentEnvironmentId,
              });
              const result = yield* botCoordinatorSwitch.moveBot({
                botId: input.botId,
                targetMachineId: input.targetEnvironmentId,
                switchId,
                homeSnapshot: botHomeSnapshot,
                peerTransport,
                ...(verifiedHomeReachable === undefined
                  ? {}
                  : { homeReachable: verifiedHomeReachable }),
                ...(verifiedSourceReachability === undefined
                  ? {}
                  : { sourceReachability: verifiedSourceReachability }),
                ...(input.clientRequestId === undefined
                  ? {}
                  : { clientRequestId: input.clientRequestId }),
                ...(input.expectedEpoch === undefined
                  ? {}
                  : { expectedEpoch: input.expectedEpoch }),
                ...(input.sourceOffline === undefined
                  ? {}
                  : { sourceOffline: input.sourceOffline }),
                ...(input.requiredTools === undefined
                  ? {}
                  : { requiredTools: input.requiredTools }),
                ...(input.requiredRepoPaths === undefined
                  ? {}
                  : { requiredRepoPaths: input.requiredRepoPaths }),
              });
              yield* syncMovedHomeChatBinding(input.botId, result);
              return {
                replayed: result.replayed,
                botId: BotId.make(result.botId),
                switchId: result.switchId,
                fromMachineId: result.fromMachineId,
                toMachineId: result.toMachineId,
                expectedEpoch: result.expectedEpoch,
                newEpoch: result.newEpoch,
                snapshotDigest: result.snapshotDigest,
                materializedDir: result.materializedDir,
                verifiedFiles: result.verifiedFiles,
                revokedSource: result.revokedSource,
                state: {
                  botId: BotId.make(result.state.botId),
                  activeMachineId: result.state.activeMachineId,
                  activeEpoch: result.state.activeEpoch,
                  status: result.state.status,
                  pendingSwitchId: result.state.pendingSwitchId,
                  updatedAt: result.state.updatedAt,
                },
              };
            }),
          ),
        [WS_METHODS.botSwitchCancel]: (input) =>
          botWrite(
            Effect.gen(function* () {
              const existing = yield* botCoordinatorSwitch.getSwitch(input.switchId);
              if (Option.isNone(existing)) {
                return yield* new BotCoordinatorSwitch.BotSwitchNotFoundError({
                  switchId: input.switchId,
                });
              }
              if (existing.value.botId !== input.botId) {
                return yield* new BotCoordinatorSwitch.BotSwitchConflictError({
                  botId: input.botId,
                  switchId: input.switchId,
                  reason: `switch belongs to bot ${existing.value.botId}`,
                });
              }
              return yield* botCoordinatorSwitch.cancelSwitch(input.botId, input.switchId);
            }),
          ),
        [WS_METHODS.botSwitchReconfirm]: (input) =>
          botWrite(
            botCoordinatorSwitch.reconfirmCoordinator({
              botId: input.botId,
              machineId: input.targetEnvironmentId,
              ...(input.expectedEpoch === undefined ? {} : { expectedEpoch: input.expectedEpoch }),
            }),
          ),
        [WS_METHODS.botHomeAuthorityRebind]: (input) =>
          botWrite(
            Effect.gen(function* () {
              const localEnvironmentId = String(yield* serverEnvironment.getEnvironmentId);
              if (input.homeMachineId !== localEnvironmentId) {
                const linked = yield* peerLinks.get(EnvironmentId.make(input.homeMachineId)).pipe(
                  Effect.map((link) => Option.isSome(link)),
                  Effect.orElseSucceed(() => false),
                );
                if (!linked) {
                  return yield* new BotValidationError({
                    field: "homeMachineId",
                    message: `${input.homeMachineId} is neither this machine nor a linked peer environment, so it cannot be re-bound as Home`,
                  });
                }
              }
              return yield* rebindHomeAuthority(botDatabase, {
                botId: input.botId,
                expectedHomeMachineId: input.expectedHomeMachineId,
                homeMachineId: input.homeMachineId,
              });
            }),
          ),
        [WS_METHODS.botBackupCreate]: (input) =>
          botFsWrite(
            Effect.gen(function* () {
              yield* validateBotFsPath("outputDir", input.outputDir);
              if (
                !botDatabase.enabled ||
                botDatabase.stateDir === null ||
                botDatabase.dbPath === null
              ) {
                return yield* new BotRuntimeError({
                  message: "Bot persistence is disabled on this server.",
                });
              }
              return yield* botBackup.createBackup({
                sourceDbPath: botDatabase.dbPath,
                blobDir: `${botDatabase.stateDir}/${BotRuntimeLayer.BOT_HOME_BLOBS_DIRNAME}`,
                backupDir: input.outputDir,
              });
            }),
          ),
        [WS_METHODS.botBackupVerify]: (input) =>
          botFsRead(
            Effect.gen(function* () {
              yield* validateBotFsPath("backupDir", input.backupDir);
              return yield* botBackup.verifyBackup(input.backupDir);
            }),
          ),
        [WS_METHODS.botBackupRestore]: (input) =>
          botFsWriteMaintenance(
            Effect.gen(function* () {
              yield* validateBotFsPath("backupDir", input.backupDir);
              if (input.confirmMaintenanceRestore !== true) {
                return yield* new BotValidationError({
                  field: "confirmMaintenanceRestore",
                  message:
                    "Restoring a backup replaces live bot data; confirmMaintenanceRestore must be true.",
                });
              }
              if (
                !botDatabase.enabled ||
                botDatabase.stateDir === null ||
                botDatabase.dbPath === null
              ) {
                return yield* new BotRuntimeError({
                  message: "Bot persistence is disabled on this server.",
                });
              }
              const maintenanceGate = yield* BotRuntimeLayer.BotMaintenanceGate;
              const restored = yield* maintenanceGate.runExclusive(
                botBackup.restoreBackupIntoLiveDatabase(botDatabase, {
                  backupDir: input.backupDir,
                  stateDir: botDatabase.stateDir,
                  blobDir: `${botDatabase.stateDir}/${BotRuntimeLayer.BOT_HOME_BLOBS_DIRNAME}`,
                  secretsDir: config.secretsDir,
                  freezePendingOutbound: true,
                }),
              );
              return {
                restored: true as const,
                backupId: restored.backupId,
                schemaVersion: restored.schemaVersion,
                blobCount: restored.restoredBlobs,
                frozenOutboxCount: restored.frozenOutboxCount,
                rollbackBackupDir: restored.rollbackBackupDir,
                requiresCoordinatorReconfirm: restored.requiresCoordinatorReconfirm,
              };
            }),
          ),
        [WS_METHODS.botImportPlan]: (input) =>
          botFsRead(
            Effect.gen(function* () {
              yield* validateBotFsPath("sourceDir", input.sourceDir);
              return yield* botImport.planImport(input.sourceDir);
            }),
          ),
        [WS_METHODS.botImportApply]: (input) =>
          botFsWrite(
            Effect.gen(function* () {
              yield* validateBotFsPath("sourceDir", input.sourceDir);
              const plan = yield* botImport.planImport(input.sourceDir);
              if (input.selectedIds !== undefined) {
                const knownIds = new Set(plan.items.map((item) => item.id));
                const unknownIds = input.selectedIds.filter((id) => !knownIds.has(id));
                if (unknownIds.length > 0) {
                  return yield* new BotValidationError({
                    field: "selectedIds",
                    message: `Unknown import item id(s): ${unknownIds.join(", ")}.`,
                  });
                }
              }
              const selectedIds = input.selectedIds ?? plan.items.map((item) => item.id);
              const dryRun = input.dryRun === true;
              const botId = input.botId ?? "";
              if (botId.length === 0) {
                if (dryRun) {
                  if (input.selectedIds !== undefined) {
                    return yield* new BotValidationError({
                      field: "selectedIds",
                      message: "selectedIds requires a botId to evaluate a dry-run import.",
                    });
                  }
                  return {
                    botId: "",
                    applied: [],
                    skipped: plan.items.map((item) => ({
                      id: item.id,
                      kind: item.kind,
                      reason: "not_selected" as const,
                    })),
                    warnings: [...plan.warnings],
                  };
                }
                return yield* new BotValidationError({
                  field: "botId",
                  message: "botId is required when applying an import.",
                });
              }
              const result = yield* botImport.applyImportPlan(plan, {
                botId,
                selectedIds,
                botRepo: botRepository,
                ...(dryRun ? { dryRun: true } : {}),
              });
              return {
                botId: result.botId,
                applied: result.applied.map((item) => ({
                  id: item.id,
                  kind: item.kind,
                  status: item.status,
                  ...(item.targetPath === undefined ? {} : { targetPath: item.targetPath }),
                  ...(item.automationId === undefined ? {} : { automationId: item.automationId }),
                  ...(item.timeZone === undefined ? {} : { timeZone: item.timeZone }),
                })),
                skipped: result.skipped.map((item) => ({
                  id: item.id,
                  kind: item.kind,
                  reason: item.reason,
                  ...(item.detail === undefined ? {} : { detail: item.detail }),
                })),
                warnings: [...result.warnings],
              };
            }),
          ),
      });
      const toBotHandlers = BotOnlyWsRpcGroup.toHandlers.bind(BotOnlyWsRpcGroup) as unknown as (
        handlers: typeof botHandlers,
      ) => Effect.Effect<Context.Context<Rpc.ToHandler<BotOnlyWsRpc>>, never, never>;
      return yield* toBotHandlers(botHandlers);
    }),
  );
