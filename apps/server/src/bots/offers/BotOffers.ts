import { BotId, BotOfferId } from "@t3tools/contracts/botMcp";
import {
  type BotOfferIssue,
  type BotOfferPreviewProposalView,
  type BotOfferPreviewView,
  type BotOfferTemplateView,
  type BotOfferView,
} from "@t3tools/contracts/bots";
import { canonicalJsonDigest } from "@t3tools/contracts/canonicalDigest";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import {
  EnvironmentId,
  EventId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotService from "../runtime/BotService.ts";
import * as BotConversationService from "../runtime/BotConversationService.ts";
import { botTemplate } from "../catalog/botTemplates.ts";
import {
  BotOfferConflictError,
  BotOfferNotFoundError,
  BotOfferValidationError,
} from "./BotOfferErrors.ts";
import {
  appendBotOfferChangeWithSql,
  botExistsWithSql,
  decodeBotOfferRecordJson,
  nameTakenWithSql,
  readBotOfferRowWithSql,
  readCustomTemplateRecordWithSql,
  updateOpenBotOfferWithSql,
} from "./BotOfferStore.ts";
import type { BotOfferRecord } from "./BotOfferStore.ts";

export interface BotOfferLocalEnvironment {
  readonly environmentId: string;
  readonly label: string;
}

export interface BotOfferProposerInput {
  readonly botId: string;
  readonly botName: string;
  readonly chatId: string;
  readonly threadId: string;
  readonly runId: string | null;
}

export interface BotOfferProposalInput {
  readonly name: string;
  readonly purpose: string;
  readonly templateId: string | null;
}

export const toBotOfferView = (
  record: BotOfferRecord,
  createdBotExists: boolean,
): BotOfferView => ({
  offerId: BotOfferId.make(record.offerId),
  proposer: {
    botId: BotId.make(record.proposer.botId),
    botName: record.proposer.botName,
    chatId: record.proposer.chatId,
    threadId: ThreadId.make(record.proposer.threadId),
  },
  state: record.state,
  proposal: {
    name: record.proposal.name,
    purpose: record.proposal.purpose,
    templateId: record.proposal.templateId,
  },
  destination: {
    environmentId: EnvironmentId.make(record.destination.environmentId),
    label: record.destination.label,
  },
  createdAt: record.createdAt,
  updatedAt: record.updatedAt,
  createdBotId: record.createdBotId === null ? null : BotId.make(record.createdBotId),
  createdBotExists,
  resolvedAt: record.resolvedAt,
});

export const buildOpenBotOfferRecord = (input: {
  readonly offerId: string;
  readonly proposer: BotOfferProposerInput;
  readonly proposal: BotOfferProposalInput;
  readonly destination: BotOfferLocalEnvironment;
  readonly nowIso: string;
}): BotOfferRecord => ({
  version: 1,
  offerId: input.offerId,
  state: "open",
  proposer: input.proposer,
  proposal: input.proposal,
  destination: input.destination,
  createdAt: input.nowIso,
  updatedAt: input.nowIso,
  createdBotId: null,
  resolvedAt: null,
  resolvedBy: null,
});

const toTemplateView = (
  inspection: BotService.BotOfferTemplateInspection,
): BotOfferTemplateView => ({
  templateId: inspection.templateId,
  name: inspection.name,
  line: inspection.line,
  firstChat: inspection.firstChat,
  needsSetup: inspection.needsSetup,
  skills: [...inspection.skills],
  schedules: inspection.schedules.map((schedule) => ({
    when: schedule.when,
    what: schedule.what,
  })),
});

export const inspectOfferTemplateWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  templateId: string | null,
) {
  if (templateId === null) {
    return { status: "blank" as const, inspection: null };
  }
  const customTemplate =
    botTemplate(templateId) === null
      ? yield* readCustomTemplateRecordWithSql(sql, templateId)
      : null;
  const inspected = yield* BotService.inspectBotOfferTemplate({
    templateId,
    customTemplate,
  }).pipe(
    Effect.map((inspection) => ({ ok: true as const, inspection })),
    Effect.catchTags({
      BotValidationError: (error) => Effect.succeed({ ok: false as const, reason: error.reason }),
    }),
  );
  if (!inspected.ok) {
    return { status: "invalid" as const, reason: inspected.reason, inspection: null };
  }
  if (inspected.inspection === null) {
    return { status: "missing" as const, inspection: null };
  }
  return {
    status: "valid" as const,
    reason: null,
    inspection: inspected.inspection,
  };
});

interface ComputedOpenPreview {
  readonly view: BotOfferPreviewView;
  readonly digest: string;
  readonly normalizedName: string;
  readonly normalizedPurpose: string;
  readonly templateInspection: BotService.BotOfferTemplateInspection | null;
  readonly issues: ReadonlyArray<BotOfferIssue>;
}

const issue = (
  code: BotOfferIssue["code"],
  field: string | null,
  message: string,
): BotOfferIssue => ({ code, field, message });

export const computeOpenBotOfferPreviewWithSql = Effect.fnUntraced(function* (input: {
  readonly sql: SqlClient.SqlClient;
  readonly record: BotOfferRecord;
  readonly name?: string | undefined;
  readonly purpose?: string | undefined;
  readonly localEnvironment: BotOfferLocalEnvironment;
}) {
  const rawName = input.name ?? input.record.proposal.name;
  const rawPurpose = input.purpose ?? input.record.proposal.purpose;
  const normalizedName = rawName.trim();
  const normalizedPurpose = rawPurpose.trim();
  const issues: Array<BotOfferIssue> = [];

  if (normalizedName.length === 0 || normalizedName.length > 64) {
    issues.push(issue("invalid_name", "name", "Name must be 1 to 64 characters after trimming."));
  }
  if (normalizedPurpose.length === 0 || normalizedPurpose.length > 1000) {
    issues.push(
      issue("invalid_purpose", "purpose", "Purpose must be 1 to 1000 characters after trimming."),
    );
  }

  const templateResult = yield* inspectOfferTemplateWithSql(
    input.sql,
    input.record.proposal.templateId,
  );
  let templateInspection: BotService.BotOfferTemplateInspection | null = null;
  if (templateResult.status === "missing") {
    issues.push(
      issue(
        "template_missing",
        "templateId",
        `Template ${input.record.proposal.templateId ?? "unknown"} no longer exists.`,
      ),
    );
  } else if (templateResult.status === "invalid") {
    issues.push(issue("template_invalid", "templateId", templateResult.reason));
  } else if (templateResult.status === "valid") {
    templateInspection = templateResult.inspection;
  }

  if (normalizedName.length > 0 && normalizedName.length <= 64) {
    const takenBy = yield* nameTakenWithSql(input.sql, normalizedName);
    if (takenBy !== null) {
      issues.push(issue("name_taken", "name", `A Bot named ${normalizedName} already exists.`));
    }
  }

  const destinationMatches =
    input.record.destination.environmentId === input.localEnvironment.environmentId;
  if (!destinationMatches) {
    issues.push(
      issue(
        "destination_unavailable",
        "destination",
        `This offer was made on environment ${input.record.destination.environmentId}, but this server is ${input.localEnvironment.environmentId}.`,
      ),
    );
  }

  const templateView = templateInspection === null ? null : toTemplateView(templateInspection);
  const previewProposal: BotOfferPreviewProposalView = {
    name: normalizedName,
    purpose: normalizedPurpose,
    templateId: input.record.proposal.templateId,
  };
  const destination = {
    environmentId: EnvironmentId.make(
      destinationMatches
        ? input.localEnvironment.environmentId
        : input.record.destination.environmentId,
    ),
    label: destinationMatches ? input.localEnvironment.label : input.record.destination.label,
  };
  const templateFingerprint = templateInspection === null ? null : templateInspection.fingerprint;
  const digest = computePreviewDigest({
    offerId: input.record.offerId,
    proposal: previewProposal,
    templateFingerprint,
    destinationEnvironmentId: input.record.destination.environmentId,
    issues,
  });
  const view: BotOfferPreviewView = {
    offerId: BotOfferId.make(input.record.offerId),
    state: input.record.state,
    proposal: previewProposal,
    template: templateView,
    destination,
    issues,
    previewDigest: digest,
    canConfirm: issues.length === 0,
  };
  return {
    view,
    digest,
    normalizedName,
    normalizedPurpose,
    templateInspection,
    issues,
  } satisfies ComputedOpenPreview;
});

const computePreviewDigest = (input: {
  readonly offerId: string;
  readonly proposal: BotOfferPreviewProposalView;
  readonly templateFingerprint: string | null;
  readonly destinationEnvironmentId: string;
  readonly issues: ReadonlyArray<BotOfferIssue>;
}) =>
  canonicalJsonDigest({
    version: 1,
    offerId: input.offerId,
    proposal: input.proposal,
    templateFingerprint: input.templateFingerprint,
    destinationEnvironmentId: input.destinationEnvironmentId,
    issues: input.issues,
  });

const terminalPreviewView = (
  record: BotOfferRecord,
  localEnvironment: BotOfferLocalEnvironment,
): BotOfferPreviewView => ({
  offerId: BotOfferId.make(record.offerId),
  state: record.state,
  proposal: {
    name: record.proposal.name,
    purpose: record.proposal.purpose,
    templateId: record.proposal.templateId,
  },
  template: null,
  destination: {
    environmentId: EnvironmentId.make(record.destination.environmentId),
    label:
      record.destination.environmentId === localEnvironment.environmentId
        ? localEnvironment.label
        : record.destination.label,
  },
  issues: [],
  previewDigest: null,
  canConfirm: false,
});

export const getBotOffer = Effect.fnUntraced(function* (input: {
  readonly database: BotPersistence.BotDatabase["Service"];
  readonly offerId: string;
}) {
  return yield* input.database.transaction(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const row = yield* readBotOfferRowWithSql(sql, input.offerId);
      if (row === null) return yield* new BotOfferNotFoundError({ offerId: input.offerId });
      const record = yield* decodeBotOfferRecordJson(row.result_json);
      const createdBotExists =
        record.createdBotId === null ? false : yield* botExistsWithSql(sql, record.createdBotId);
      return { record, createdBotExists };
    }),
  );
});

export const previewBotOffer = Effect.fnUntraced(function* (input: {
  readonly database: BotPersistence.BotDatabase["Service"];
  readonly offerId: string;
  readonly name?: string | undefined;
  readonly purpose?: string | undefined;
  readonly localEnvironment: BotOfferLocalEnvironment;
}) {
  return yield* input.database.transaction(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const row = yield* readBotOfferRowWithSql(sql, input.offerId);
      if (row === null) return yield* new BotOfferNotFoundError({ offerId: input.offerId });
      const record = yield* decodeBotOfferRecordJson(row.result_json);
      if (record.state !== "open") {
        return {
          record,
          preview: terminalPreviewView(record, input.localEnvironment),
        };
      }
      const computed = yield* computeOpenBotOfferPreviewWithSql({
        sql,
        record,
        name: input.name,
        purpose: input.purpose,
        localEnvironment: input.localEnvironment,
      });
      return { record, preview: computed.view };
    }),
  );
});

export interface ConfirmBotOfferDeps {
  readonly database: BotPersistence.BotDatabase["Service"];
  readonly repository: BotRepository.BotRepository["Service"];
  readonly bots: BotService.BotService["Service"];
  readonly conversation: BotConversationService.BotConversationService["Service"];
}

export interface ConfirmBotOfferInput {
  readonly offerId: string;
  readonly expectedPreviewDigest: string;
  readonly name?: string | undefined;
  readonly purpose?: string | undefined;
  readonly clientRequestId?: string | undefined;
  readonly localEnvironment: BotOfferLocalEnvironment;
}

export interface ConfirmBotOfferResult {
  readonly offer: BotOfferView;
  readonly outcome: "created" | "replayed";
  readonly bot: BotRepository.BotRecord | null;
  readonly homeChat: BotConversationService.BotChatLocationView | null;
}

const goalSoulSeed = (purpose: string): string => `## Goal\n${purpose.trim()}`;

const issueFailure = (
  offerId: string,
  issueValue: BotOfferIssue,
  destinationEnvironmentId: string,
  localEnvironmentId: string,
): BotOfferConflictError | BotOfferValidationError =>
  issueValue.code === "destination_unavailable"
    ? new BotOfferConflictError({
        offerId,
        code: "destination_unavailable",
        destinationEnvironmentId,
        localEnvironmentId,
      })
    : new BotOfferValidationError({
        ...(issueValue.field === null ? {} : { field: issueValue.field }),
        reason: issueValue.message,
      });

export const confirmBotOffer = Effect.fnUntraced(function* (
  deps: ConfirmBotOfferDeps,
  input: ConfirmBotOfferInput,
) {
  const transactionResult = yield* deps.database.transaction(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const row = yield* readBotOfferRowWithSql(sql, input.offerId);
      if (row === null) return yield* new BotOfferNotFoundError({ offerId: input.offerId });
      const record = yield* decodeBotOfferRecordJson(row.result_json);
      if (record.state === "dismissed") {
        return yield* new BotOfferConflictError({
          offerId: input.offerId,
          code: "offer_dismissed",
        });
      }
      if (record.state === "created") {
        const createdBotExists =
          record.createdBotId === null ? false : yield* botExistsWithSql(sql, record.createdBotId);
        return {
          kind: "replayed" as const,
          record,
          botId: record.createdBotId,
          botExists: createdBotExists,
          createdBot: null as BotRepository.BotRecord | null,
        };
      }

      const computed = yield* computeOpenBotOfferPreviewWithSql({
        sql,
        record,
        name: input.name,
        purpose: input.purpose,
        localEnvironment: input.localEnvironment,
      });
      if (computed.digest !== input.expectedPreviewDigest) {
        return yield* new BotOfferConflictError({
          offerId: input.offerId,
          code: "preview_stale",
        });
      }
      const firstIssue = computed.issues[0];
      if (firstIssue !== undefined) {
        return yield* issueFailure(
          input.offerId,
          firstIssue,
          record.destination.environmentId,
          input.localEnvironment.environmentId,
        );
      }
      const templateId = record.proposal.templateId;
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      const callerNamespace = `bot-offer:${input.offerId}`;
      const conversation = {
        environmentId: input.localEnvironment.environmentId,
        goal: computed.normalizedPurpose,
        ...(templateId === null ? { soulContent: goalSoulSeed(computed.normalizedPurpose) } : {}),
      };
      const created =
        templateId === null
          ? yield* deps.bots.createBotBlank({
              name: computed.normalizedName,
              callerNamespace,
              clientRequestId: input.offerId,
              conversation: { ...conversation, kickoffSource: "handoff_goal" },
            })
          : botTemplate(templateId) !== null
            ? yield* deps.bots.createBotFromTemplate({
                templateId,
                name: computed.normalizedName,
                callerNamespace,
                clientRequestId: input.offerId,
                conversation: { ...conversation, kickoffSource: "template" },
              })
            : yield* deps.bots.createBotFromCustomTemplate({
                templateId,
                name: computed.normalizedName,
                callerNamespace,
                clientRequestId: input.offerId,
                conversation: { ...conversation, kickoffSource: "template" },
              });
      const nextRecord: BotOfferRecord = {
        ...record,
        state: "created",
        createdBotId: created.bot.botId,
        resolvedAt: nowIso,
        updatedAt: nowIso,
        resolvedBy: input.clientRequestId?.trim() || null,
      };
      yield* updateOpenBotOfferWithSql(sql, {
        previousResultJson: row.result_json ?? "",
        record: nextRecord,
        nextStatus: "completed",
        nowIso,
      });
      yield* appendBotOfferChangeWithSql(sql, {
        offerId: nextRecord.offerId,
        botId: nextRecord.proposer.botId,
        version: 2,
        createdAt: nowIso,
      });
      return {
        kind: "created" as const,
        record: nextRecord,
        botId: created.bot.botId,
        botExists: true,
        createdBot: created.bot,
      };
    }),
  );

  let bot: BotRepository.BotRecord | null = transactionResult.createdBot;
  if (bot === null && transactionResult.botId !== null && transactionResult.botExists) {
    bot = yield* deps.repository
      .getBot(transactionResult.botId)
      .pipe(Effect.catchTags({ BotNotFoundError: () => Effect.succeed(null) }));
  }
  let homeChat: BotConversationService.BotChatLocationView | null = null;
  if (bot !== null) {
    const botId = bot.botId;
    homeChat = yield* deps.conversation.openHomeChat(botId).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning("Confirmed Bot chat could not be opened", {
              botId,
              offerId: input.offerId,
              cause,
            }).pipe(Effect.as(null)),
      ),
    );
  }
  return {
    offer: toBotOfferView(transactionResult.record, bot !== null),
    outcome: transactionResult.kind,
    bot,
    homeChat,
  } satisfies ConfirmBotOfferResult;
});

export interface DismissBotOfferResult {
  readonly offer: BotOfferView;
  readonly outcome: "dismissed" | "already_dismissed" | "already_created";
}

export const dismissBotOffer = Effect.fnUntraced(function* (input: {
  readonly database: BotPersistence.BotDatabase["Service"];
  readonly offerId: string;
  readonly clientRequestId?: string | undefined;
}) {
  return yield* input.database.transaction(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const row = yield* readBotOfferRowWithSql(sql, input.offerId);
      if (row === null) return yield* new BotOfferNotFoundError({ offerId: input.offerId });
      const record = yield* decodeBotOfferRecordJson(row.result_json);
      const createdBotExists =
        record.createdBotId === null ? false : yield* botExistsWithSql(sql, record.createdBotId);
      if (record.state === "created") {
        return {
          offer: toBotOfferView(record, createdBotExists),
          outcome: "already_created" as const,
        };
      }
      if (record.state === "dismissed") {
        return {
          offer: toBotOfferView(record, createdBotExists),
          outcome: "already_dismissed" as const,
        };
      }
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      const nextRecord: BotOfferRecord = {
        ...record,
        state: "dismissed",
        resolvedAt: nowIso,
        updatedAt: nowIso,
        resolvedBy: input.clientRequestId?.trim() || null,
      };
      yield* updateOpenBotOfferWithSql(sql, {
        previousResultJson: row.result_json ?? "",
        record: nextRecord,
        nextStatus: "failed",
        nowIso,
      });
      yield* appendBotOfferChangeWithSql(sql, {
        offerId: nextRecord.offerId,
        botId: nextRecord.proposer.botId,
        version: 2,
        createdAt: nowIso,
      });
      return {
        offer: toBotOfferView(nextRecord, false),
        outcome: "dismissed" as const,
      };
    }),
  );
});

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();
const sentence = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);

export const botOfferNoticeText = (record: BotOfferRecord): string =>
  `${record.proposer.botName} suggests a new Bot, ${record.proposal.name}: ${sentence(oneLine(record.proposal.purpose))} Nothing is created until you confirm it in a current Chaos client.`;

export const botOfferNoticeItemId = (offerId: string): TurnItemId =>
  TurnItemId.make(`turn-item:bot-offer:${offerId}`);

export const botOfferNoticeEventId = (offerId: string): EventId =>
  EventId.make(`event:bot-offer:${offerId}`);

export const ensureBotOfferNotice = Effect.fnUntraced(function* (input: {
  readonly eventSink: EventSink.EventSinkV2["Service"];
  readonly projections: ProjectionStore.ProjectionStoreV2["Service"];
  readonly record: BotOfferRecord;
}) {
  const threadId = ThreadId.make(input.record.proposer.threadId);
  const itemId = botOfferNoticeItemId(input.record.offerId);
  const existing = yield* input.projections.getTurnItem({ threadId, itemId });
  if (existing !== null) return "already_present" as const;
  const now = yield* DateTime.now;
  const runId =
    input.record.proposer.runId === null ? null : RunId.make(input.record.proposer.runId);
  const event: OrchestrationV2DomainEvent = {
    id: botOfferNoticeEventId(input.record.offerId),
    type: "turn-item.updated",
    threadId,
    ...(runId === null ? {} : { runId }),
    occurredAt: now,
    payload: {
      id: itemId,
      threadId,
      runId,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "completed",
      title: "New Bot suggestion",
      startedAt: now,
      completedAt: now,
      updatedAt: now,
      type: "system_notice",
      message: botOfferNoticeText(input.record),
      level: "info",
      botOffer: { offerId: input.record.offerId },
    },
  };
  const written = yield* input.eventSink.write({ events: [event] }).pipe(
    Effect.as("written" as const),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.gen(function* () {
            const present = yield* input.projections.getTurnItem({ threadId, itemId }).pipe(
              Effect.map((item) => item !== null),
              Effect.orElseSucceed(() => false),
            );
            if (present) return "already_present" as const;
            return yield* new BotOfferConflictError({
              offerId: input.record.offerId,
              code: "notice_unavailable",
              cause: Cause.squash(cause),
            });
          }),
    ),
  );
  return written;
});
