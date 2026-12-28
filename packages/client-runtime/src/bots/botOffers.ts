/**
 * Shared Bot creation offer state for web and mobile. The server owns the offer, preview, digest
 * and terminal state; this module keeps only local draft fields and guards against stale replies.
 */
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  sessionGrantsScope,
  type AuthSessionState,
} from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { BotOfferId, type BotId } from "@t3tools/contracts/botMcp";
import type { BotOfferPreviewView, BotOfferView } from "@t3tools/contracts/bots";
import type {
  BotOffersConfirmInput,
  BotOffersConfirmResult,
  BotOffersDismissInput,
  BotOffersDismissResult,
  BotOffersGetInput,
  BotOffersGetResult,
  BotOffersPreviewInput,
  BotOffersPreviewResult,
  BotResourceChangeView,
  BotWsRpcGroup,
} from "@t3tools/contracts/rpc";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as RpcClient from "effect/rpc/RpcClient";
import type * as RpcClientError from "effect/rpc/RpcClientError";

import { isBotRpcTransportFailure } from "./botRpcPool.ts";
import {
  createBotIdempotencyRegistry,
  type BotIdempotencyKeyFactory,
} from "./botWorkspaceLoader.ts";

export const BOT_OFFER_READ_SCOPE = AuthOrchestrationReadScope;
export const BOT_OFFER_OPERATE_SCOPE = AuthOrchestrationOperateScope;
export const BOT_OFFER_CHANGE_RESOURCE_KIND = "bot_offer";

/** Deduped offer ids referenced by `bot_changes` rows, in page order. */
export function botOfferIdsFromChanges(
  changes: ReadonlyArray<BotResourceChangeView>,
): ReadonlyArray<BotOfferId> {
  const ids: BotOfferId[] = [];
  const seen = new Set<string>();
  for (const change of changes) {
    if (change.resourceKind !== BOT_OFFER_CHANGE_RESOURCE_KIND) continue;
    const offerId = change.resourceId.trim();
    if (offerId.length === 0 || seen.has(offerId)) continue;
    seen.add(offerId);
    ids.push(BotOfferId.make(offerId));
  }
  return ids;
}

export interface BotOfferAccess {
  readonly canRead: boolean;
  readonly canOperate: boolean;
}

/** Operate requires read too, so a partial or missing session stays fail-closed. */
export function botOfferAccessForSession(
  session: AuthSessionState | null | undefined,
): BotOfferAccess {
  if (session == null) return { canRead: false, canOperate: false };
  const canRead = sessionGrantsScope(session, BOT_OFFER_READ_SCOPE);
  return {
    canRead,
    canOperate: canRead && sessionGrantsScope(session, BOT_OFFER_OPERATE_SCOPE),
  };
}

export interface BotOfferNoticeLike {
  readonly type: string;
  readonly botOffer?: { readonly offerId: string } | undefined;
}

/**
 * Only the typed `system_notice.botOffer` pointer makes an offer. A legacy notice keeps its
 * normal row even if its message happens to mention a suggestion.
 */
export function botOfferIdFromNotice(
  notice: BotOfferNoticeLike | null | undefined,
): BotOfferId | null {
  if (notice?.type !== "system_notice") return null;
  const offerId = notice.botOffer?.offerId;
  if (typeof offerId !== "string") return null;
  const trimmed = offerId.trim();
  return trimmed.length > 0 ? BotOfferId.make(trimmed) : null;
}

export const isBotOfferNotice = (notice: BotOfferNoticeLike | null | undefined): boolean =>
  botOfferIdFromNotice(notice) !== null;

/** Paused schedules shown on a template preview, in the server's order. */
export function botOfferTemplateSchedules(
  template: {
    readonly schedules: ReadonlyArray<{ readonly when: string; readonly what: string }>;
  } | null,
): ReadonlyArray<{ readonly when: string; readonly what: string }> {
  return template?.schedules ?? [];
}

export interface BotOfferDraft {
  readonly name: string;
  readonly purpose: string;
}

export interface BotOfferOpenTarget {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
}

export type BotOfferFailureKind =
  | "not_found"
  | "unauthorized"
  | "disabled"
  | "unavailable"
  | "conflict"
  | "validation"
  | "unknown";

export interface BotOfferFailure {
  readonly kind: BotOfferFailureKind;
  readonly message: string;
  readonly code?: string | undefined;
  readonly outcomeUnknown?: boolean | undefined;
  readonly cause?: unknown;
}

export type BotOfferRpcResult<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly error: BotOfferFailure };

/**
 * BotWsRpcGroup sits outside WsRpcClientGroup, so platform adapters supply the pooled transport.
 * Once offer methods join the guarded environment RPC surface, these calls belong there.
 */
export interface BotOfferRpcTransport {
  readonly get: (
    environmentId: EnvironmentId,
    input: BotOffersGetInput,
  ) => Promise<BotOfferRpcResult<BotOffersGetResult>>;
  readonly preview: (
    environmentId: EnvironmentId,
    input: BotOffersPreviewInput,
  ) => Promise<BotOfferRpcResult<BotOffersPreviewResult>>;
  readonly confirm: (
    environmentId: EnvironmentId,
    input: BotOffersConfirmInput,
  ) => Promise<BotOfferRpcResult<BotOffersConfirmResult>>;
  readonly dismiss: (
    environmentId: EnvironmentId,
    input: BotOffersDismissInput,
  ) => Promise<BotOfferRpcResult<BotOffersDismissResult>>;
}

export type BotOfferRpcClient = RpcClient.FromGroup<
  typeof BotWsRpcGroup,
  RpcClientError.RpcClientError
>;

/** Typed wire calls for a platform adapter's pooled BotWsRpcGroup client. */
export const botOfferRpcCalls = {
  get: (client: BotOfferRpcClient, input: BotOffersGetInput) =>
    client[WS_METHODS.botOffersGet](input),
  preview: (client: BotOfferRpcClient, input: BotOffersPreviewInput) =>
    client[WS_METHODS.botOffersPreview](input),
  confirm: (client: BotOfferRpcClient, input: BotOffersConfirmInput) =>
    client[WS_METHODS.botOffersConfirm](input),
  dismiss: (client: BotOfferRpcClient, input: BotOffersDismissInput) =>
    client[WS_METHODS.botOffersDismiss](input),
} as const;

const errorRecord = (value: unknown): Readonly<Record<string, unknown>> | null =>
  typeof value === "object" && value !== null ? (value as Readonly<Record<string, unknown>>) : null;

const stringField = (
  record: Readonly<Record<string, unknown>>,
  key: string,
): string | undefined => {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
};

const KNOWN_FAILURE_TAGS: ReadonlySet<string> = new Set([
  "BotNotFoundError",
  "BotOfferNotFoundError",
  "BotConflictError",
  "BotOfferConflictError",
  "BotValidationError",
  "BotOfferValidationError",
  "BotRuntimeError",
  "EnvironmentAuthorizationError",
  "EnvironmentRpcUnavailableError",
  "EnvironmentNotRegisteredError",
  "ConnectionBlockedError",
  "ConnectionTransientError",
  "RpcClientError",
]);

const BOT_OFFER_FALLBACK_KINDS: ReadonlySet<BotOfferFailureKind> = new Set([
  "not_found",
  "unauthorized",
  "disabled",
  "unknown",
]);

export const botOfferFailureIsFallback = (failure: BotOfferFailure): boolean =>
  BOT_OFFER_FALLBACK_KINDS.has(failure.kind);

const errorMessageOf = (error: unknown): string => {
  if (error instanceof Error && error.message.length > 0) return error.message;
  const record = errorRecord(error);
  const message = record === null ? undefined : stringField(record, "message");
  if (message !== undefined && message.length > 0) return message;
  return error == null ? "" : String(error);
};

/** Classifies a raw BotWsRpcGroup failure without depending on an app's local classifier. */
export function classifyBotOfferRpcError(error: unknown): BotOfferFailure {
  let tag: string | undefined;
  let code: string | undefined;
  let current: unknown = error;
  for (let depth = 0; depth < 6; depth += 1) {
    const record = errorRecord(current);
    if (record === null) break;
    const recordCode = stringField(record, "code");
    if (recordCode !== undefined && code === undefined) code = recordCode;
    const recordTag = stringField(record, "_tag");
    if (recordTag !== undefined && KNOWN_FAILURE_TAGS.has(recordTag)) {
      tag = recordTag;
      break;
    }
    if (recordTag !== undefined && tag === undefined) tag = recordTag;
    current = record["cause"] ?? record["reason"] ?? record["error"];
    if (current === undefined) break;
  }
  const message = errorMessageOf(error);
  const extraCode = code === undefined ? {} : { code };
  switch (tag) {
    case "BotNotFoundError":
    case "BotOfferNotFoundError":
      return { kind: "not_found", message, cause: error };
    case "BotConflictError":
    case "BotOfferConflictError":
      return { kind: "conflict", message, ...extraCode, cause: error };
    case "BotValidationError":
    case "BotOfferValidationError":
      return { kind: "validation", message, cause: error };
    case "BotRuntimeError":
      return { kind: "disabled", message, cause: error };
    case "EnvironmentAuthorizationError":
      return { kind: "unauthorized", message, cause: error };
    case "EnvironmentRpcUnavailableError":
    case "EnvironmentNotRegisteredError":
    case "ConnectionBlockedError":
    case "ConnectionTransientError":
    case "RpcClientError":
      return { kind: "unavailable", message, outcomeUnknown: true, cause: error };
    default:
      break;
  }
  if (isBotRpcTransportFailure(error)) {
    return { kind: "unavailable", message, outcomeUnknown: true, cause: error };
  }
  if (
    /not connected|offline|network|socket|timed out|timeout|unreachable|econn|enotfound|eai_again/i.test(
      message,
    )
  ) {
    return { kind: "unavailable", message, outcomeUnknown: true, cause: error };
  }
  if (/disabled|bots are unavailable|persistence is disabled|bot runtime/i.test(message)) {
    return { kind: "disabled", message, cause: error };
  }
  if (/unauthorized|forbidden|permission|requires .*scope|access denied/i.test(message)) {
    return { kind: "unauthorized", message, cause: error };
  }
  if (/not found|unknown method|unsupported|does not support|no such method/i.test(message)) {
    return { kind: "unknown", message, cause: error };
  }
  return { kind: "unknown", message, cause: error };
}

export type BotOfferPhase = "loading" | "open" | "created" | "dismissed" | "fallback";

export interface BotOfferError {
  readonly kind: BotOfferFailureKind;
  readonly code: string | null;
  readonly message: string;
  readonly outcomeUnknown: boolean;
}

export interface BotOfferSnapshot {
  readonly phase: BotOfferPhase;
  readonly offer: BotOfferView | null;
  readonly preview: BotOfferPreviewView | null;
  readonly draft: BotOfferDraft;
  readonly editing: boolean;
  readonly loading: boolean;
  readonly previewPending: boolean;
  readonly previewStale: boolean;
  readonly pendingAction: "confirm" | "dismiss" | null;
  readonly uncertainAction: "confirm" | "dismiss" | null;
  readonly error: BotOfferError | null;
  readonly previewMismatch: boolean;
  readonly canRead: boolean;
  readonly canOperate: boolean;
  readonly canOpenBot: boolean;
  readonly openBot: BotOfferOpenTarget | null;
}

export interface BotOfferController {
  readonly environmentId: EnvironmentId;
  readonly offerId: BotOfferId;
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => BotOfferSnapshot;
  readonly setAccess: (access: BotOfferAccess) => void;
  readonly refresh: () => Promise<void>;
  readonly startEdit: () => void;
  readonly setDraftName: (name: string) => void;
  readonly setDraftPurpose: (purpose: string) => void;
  readonly previewDraft: () => Promise<void>;
  readonly cancelEdit: () => Promise<void>;
  readonly confirm: () => Promise<void>;
  readonly dismiss: () => Promise<void>;
  readonly retry: () => Promise<void>;
  /** Re-reads server state after a matching change, keeping local draft edits while still open. */
  readonly invalidate: () => Promise<void>;
  readonly dispose: () => void;
}

export interface BotOfferStoreOptions {
  readonly transport: BotOfferRpcTransport;
  readonly createId?: BotIdempotencyKeyFactory | undefined;
}

export interface BotOfferStore {
  readonly controller: (environmentId: EnvironmentId, offerId: BotOfferId) => BotOfferController;
  readonly reset: (environmentId?: EnvironmentId, offerId?: BotOfferId) => void;
  /** Refreshes the mounted controller for this environment and offer, if one exists. */
  readonly invalidate: (environmentId: EnvironmentId, offerId: BotOfferId) => Promise<void>;
  /** Feeds `bot_changes` rows to matching controllers without fetching unrelated offers. */
  readonly applyChanges: (
    environmentId: EnvironmentId,
    changes: ReadonlyArray<BotResourceChangeView>,
  ) => Promise<void>;
}

const offerKey = (environmentId: EnvironmentId, offerId: BotOfferId): string =>
  JSON.stringify([String(environmentId), String(offerId)]);

const CONFIRM_OPERATION = "bot-offer:confirm";
const DISMISS_OPERATION = "bot-offer:dismiss";
const intentKey = (environmentId: EnvironmentId, offerId: BotOfferId): string =>
  JSON.stringify([String(environmentId), String(offerId)]);

const failureToError = (failure: BotOfferFailure): BotOfferError => ({
  kind: failure.kind,
  code: failure.code ?? null,
  message: failure.message,
  outcomeUnknown: failure.outcomeUnknown === true,
});

const initialSnapshot = (): BotOfferSnapshot => ({
  phase: "loading",
  offer: null,
  preview: null,
  draft: { name: "", purpose: "" },
  editing: false,
  loading: false,
  previewPending: false,
  previewStale: false,
  pendingAction: null,
  uncertainAction: null,
  error: null,
  previewMismatch: false,
  canRead: false,
  canOperate: false,
  canOpenBot: false,
  openBot: null,
});

class BotOfferControllerImpl implements BotOfferController {
  readonly environmentId: EnvironmentId;
  readonly offerId: BotOfferId;
  private readonly transport: BotOfferRpcTransport;
  private readonly requestIdFor: (
    operation: typeof CONFIRM_OPERATION | typeof DISMISS_OPERATION,
  ) => string;
  private readonly listeners = new Set<() => void>();
  private snapshot: BotOfferSnapshot = initialSnapshot();
  private access: BotOfferAccess = { canRead: false, canOperate: false };
  private disposed = false;
  private epoch = 0;
  private opSeq = 0;
  private latestGetSeq = 0;
  private previewSeq = 0;
  private contextGeneration = 0;
  private draftRevision = 0;
  private previewForDraftRevision: number | null = null;
  private previewForContext: number | null = null;
  private latestMutationStartSeq = 0;
  private mutationAttemptSeq = 0;
  private pendingMutation: { readonly action: "confirm" | "dismiss"; readonly seq: number } | null =
    null;

  constructor(
    environmentId: EnvironmentId,
    offerId: BotOfferId,
    transport: BotOfferRpcTransport,
    requestIdFor: (operation: typeof CONFIRM_OPERATION | typeof DISMISS_OPERATION) => string,
  ) {
    this.environmentId = environmentId;
    this.offerId = offerId;
    this.transport = transport;
    this.requestIdFor = requestIdFor;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    if (this.disposed) return () => {};
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly getSnapshot = (): BotOfferSnapshot => this.snapshot;

  private previewIsStale(preview: BotOfferPreviewView | null): boolean {
    return (
      preview === null ||
      this.previewForDraftRevision !== this.draftRevision ||
      this.previewForContext !== this.contextGeneration
    );
  }

  private update(patch: Partial<BotOfferSnapshot>): void {
    if (this.disposed) return;
    const next: BotOfferSnapshot = { ...this.snapshot, ...patch };
    const previewStale = next.phase === "open" ? this.previewIsStale(next.preview) : false;
    this.snapshot = next.previewStale === previewStale ? next : { ...next, previewStale };
    for (const listener of Array.from(this.listeners)) listener();
  }

  private clearPreview(): void {
    this.previewSeq += 1;
    this.previewForDraftRevision = null;
    this.previewForContext = null;
  }

  private invalidateAll(): void {
    this.epoch += 1;
    this.latestGetSeq += 1;
    this.previewSeq += 1;
    this.contextGeneration += 1;
    this.latestMutationStartSeq = this.opSeq + 1;
    this.opSeq += 1;
    this.pendingMutation = null;
    this.previewForDraftRevision = null;
    this.previewForContext = null;
  }

  private applyFallback(): void {
    this.invalidateAll();
    this.update({
      phase: "fallback",
      preview: null,
      editing: false,
      loading: false,
      previewPending: false,
      pendingAction: null,
      uncertainAction: null,
      previewMismatch: false,
      canOpenBot: false,
      openBot: null,
    });
  }

  private applyTerminal(offer: BotOfferView): void {
    this.invalidateAll();
    this.pendingMutation = null;
    const canOpenBot =
      offer.state === "created" && offer.createdBotId !== null && offer.createdBotExists;
    const openBot: BotOfferOpenTarget | null =
      canOpenBot && offer.createdBotId !== null
        ? { environmentId: offer.destination.environmentId, botId: offer.createdBotId }
        : null;
    this.clearPreview();
    this.update({
      phase: offer.state === "dismissed" ? "dismissed" : "created",
      offer,
      preview: null,
      editing: false,
      loading: false,
      previewPending: false,
      pendingAction: null,
      uncertainAction: null,
      previewMismatch: false,
      canOpenBot,
      openBot,
      error: null,
    });
  }

  readonly setAccess = (access: BotOfferAccess): void => {
    if (this.disposed) return;
    const next: BotOfferAccess = {
      canRead: access.canRead === true,
      canOperate: access.canRead === true && access.canOperate === true,
    };
    if (next.canRead === this.access.canRead && next.canOperate === this.access.canOperate) return;
    this.access = next;
    if (!next.canRead) {
      this.applyFallback();
      this.update({ canRead: false, canOperate: false });
      return;
    }
    this.update({ canRead: true, canOperate: next.canOperate });
  };

  private canUseOperate(): boolean {
    return this.access.canRead && this.access.canOperate;
  }

  private applyOpenOffer(offer: BotOfferView, seq: number, epoch: number): void {
    if (
      this.disposed ||
      epoch !== this.epoch ||
      seq !== this.latestGetSeq ||
      seq < this.latestMutationStartSeq
    ) {
      return;
    }
    const oldPhase = this.snapshot.phase;
    if (oldPhase === "created" || oldPhase === "dismissed") {
      // A read that predates the resolved state must not reopen a terminal card.
      return;
    }
    if (offer.state !== "open") {
      if (offer.state === "created" || offer.state === "dismissed") {
        this.applyTerminal(offer);
      } else {
        this.applyFallback();
      }
      return;
    }
    this.contextGeneration += 1;
    this.clearPreview();
    const keepDraft = oldPhase === "open";
    if (!keepDraft) {
      this.draftRevision += 1;
    }
    const draft: BotOfferDraft = keepDraft
      ? this.snapshot.draft
      : { name: offer.proposal.name, purpose: offer.proposal.purpose };
    this.update({
      phase: "open",
      offer,
      preview: null,
      draft,
      editing: keepDraft && this.snapshot.editing && this.snapshot.uncertainAction === null,
      loading: false,
      previewPending: true,
      error: this.snapshot.uncertainAction === null ? null : this.snapshot.error,
    });
    void this.runPreview(draft);
  }

  readonly refresh = async (): Promise<void> => {
    if (this.disposed) return;
    if (!this.access.canRead) {
      this.applyFallback();
      this.update({ canRead: false, canOperate: false });
      return;
    }
    if (this.pendingMutation !== null) return;
    const seq = ++this.opSeq;
    this.latestGetSeq = seq;
    const epoch = this.epoch;
    this.update({
      loading: true,
      error: this.snapshot.uncertainAction === null ? null : this.snapshot.error,
    });
    const result = await this.transport.get(this.environmentId, { offerId: this.offerId });
    if (
      this.disposed ||
      epoch !== this.epoch ||
      seq !== this.latestGetSeq ||
      seq < this.latestMutationStartSeq
    ) {
      return;
    }
    if (!result.ok) {
      const failure = result.error;
      if (botOfferFailureIsFallback(failure)) {
        this.applyFallback();
        this.update({ error: failureToError(failure) });
        return;
      }
      if (failure.kind === "unavailable") {
        if (this.snapshot.offer === null || this.snapshot.phase === "loading") {
          this.applyFallback();
          this.update({ error: failureToError(failure) });
        } else {
          this.update({ loading: false, error: failureToError(failure) });
        }
        return;
      }
      this.update({ loading: false, error: failureToError(failure) });
      return;
    }
    const offer = result.value.offer;
    if (String(offer.offerId) !== String(this.offerId)) {
      this.applyFallback();
      return;
    }
    this.update({ loading: false });
    if (offer.state === "open") {
      this.applyOpenOffer(offer, seq, epoch);
      return;
    }
    this.applyTerminal(offer);
  };

  private async runPreview(draft: BotOfferDraft): Promise<void> {
    if (this.disposed || !this.access.canRead || this.pendingMutation !== null) return;
    const seq = ++this.previewSeq;
    const epoch = this.epoch;
    const context = this.contextGeneration;
    const revision = this.draftRevision;
    this.update({ previewPending: true });
    const result = await this.transport.preview(this.environmentId, {
      offerId: this.offerId,
      name: draft.name,
      purpose: draft.purpose,
    });
    if (
      this.disposed ||
      epoch !== this.epoch ||
      seq !== this.previewSeq ||
      context !== this.contextGeneration ||
      revision !== this.draftRevision ||
      this.snapshot.phase !== "open" ||
      this.pendingMutation !== null
    ) {
      return;
    }
    if (!result.ok) {
      const failure = result.error;
      if (botOfferFailureIsFallback(failure)) {
        this.applyFallback();
        this.update({ error: failureToError(failure) });
        return;
      }
      this.update({ previewPending: false, error: failureToError(failure) });
      return;
    }
    const preview = result.value.preview;
    if (String(preview.offerId) !== String(this.offerId)) {
      this.applyFallback();
      return;
    }
    if (preview.state !== "open") {
      // Another device resolved it; load the authoritative terminal view with the created bot id.
      this.update({ previewPending: false });
      void this.refresh();
      return;
    }
    this.previewForDraftRevision = revision;
    this.previewForContext = context;
    this.update({
      preview,
      previewPending: false,
      error: this.snapshot.uncertainAction === null ? null : this.snapshot.error,
    });
  }

  readonly previewDraft = async (): Promise<void> => {
    if (this.disposed || this.snapshot.phase !== "open" || !this.access.canRead) return;
    if (this.pendingMutation !== null || !this.access.canOperate) return;
    this.update({ error: this.snapshot.uncertainAction === null ? null : this.snapshot.error });
    await this.runPreview(this.snapshot.draft);
  };

  readonly startEdit = (): void => {
    if (this.disposed || this.snapshot.phase !== "open" || !this.canUseOperate()) return;
    if (this.pendingMutation !== null || this.snapshot.uncertainAction !== null) return;
    if (this.snapshot.editing) return;
    this.update({
      editing: true,
      error: null,
      previewMismatch: false,
    });
  };

  readonly setDraftName = (name: string): void => {
    if (this.disposed || this.snapshot.phase !== "open" || !this.snapshot.editing) return;
    if (
      !this.canUseOperate() ||
      this.pendingMutation !== null ||
      this.snapshot.uncertainAction !== null
    )
      return;
    if (name === this.snapshot.draft.name) return;
    this.draftRevision += 1;
    const draft: BotOfferDraft = { ...this.snapshot.draft, name };
    this.update({ draft, previewMismatch: false, error: null });
  };

  readonly setDraftPurpose = (purpose: string): void => {
    if (this.disposed || this.snapshot.phase !== "open" || !this.snapshot.editing) return;
    if (
      !this.canUseOperate() ||
      this.pendingMutation !== null ||
      this.snapshot.uncertainAction !== null
    )
      return;
    if (purpose === this.snapshot.draft.purpose) return;
    this.draftRevision += 1;
    const draft: BotOfferDraft = { ...this.snapshot.draft, purpose };
    this.update({ draft, previewMismatch: false, error: null });
  };

  readonly cancelEdit = async (): Promise<void> => {
    if (this.disposed || this.snapshot.phase !== "open" || !this.snapshot.editing) return;
    if (this.pendingMutation !== null || this.snapshot.uncertainAction !== null) return;
    this.clearPreview();
    this.draftRevision += 1;
    this.contextGeneration += 1;
    const offer = this.snapshot.offer;
    const draft: BotOfferDraft =
      offer === null
        ? { name: "", purpose: "" }
        : { name: offer.proposal.name, purpose: offer.proposal.purpose };
    this.update({
      editing: false,
      draft,
      preview: null,
      previewPending: false,
      previewMismatch: false,
      error: null,
    });
    await this.refresh();
  };

  private validPreviewForConfirm(): {
    readonly preview: BotOfferPreviewView;
    readonly digest: string;
  } | null {
    const preview = this.snapshot.preview;
    if (
      preview === null ||
      preview.state !== "open" ||
      !preview.canConfirm ||
      preview.previewDigest === null ||
      preview.issues.length > 0 ||
      this.previewForDraftRevision !== this.draftRevision ||
      this.previewForContext !== this.contextGeneration ||
      this.snapshot.previewStale
    ) {
      return null;
    }
    return { preview, digest: preview.previewDigest };
  }

  private async handleDefinitiveMutationFailure(
    action: "confirm" | "dismiss",
    failure: BotOfferFailure,
  ): Promise<void> {
    if (failure.kind === "unavailable") {
      this.pendingMutation = null;
      this.update({
        pendingAction: null,
        uncertainAction: action,
        loading: false,
        previewPending: false,
        error: failureToError(failure),
      });
      return;
    }
    if (botOfferFailureIsFallback(failure)) {
      this.applyFallback();
      this.update({ error: failureToError(failure) });
      return;
    }
    const mismatch = failure.kind === "conflict" && failure.code === "preview_stale";
    this.pendingMutation = null;
    this.clearPreview();
    this.update({
      pendingAction: null,
      uncertainAction: null,
      loading: false,
      previewPending: false,
      previewMismatch: mismatch,
      error: failureToError(failure),
    });
    // A stale digest, a taken name or another device's resolution all need fresh server state.
    await this.refresh();
  }

  readonly confirm = async (): Promise<void> => {
    if (this.disposed || this.snapshot.phase !== "open" || !this.canUseOperate()) return;
    if (this.pendingMutation !== null) return;
    const uncertain = this.snapshot.uncertainAction;
    if (uncertain !== null && uncertain !== "confirm") return;
    const valid = this.validPreviewForConfirm();
    if (valid === null) return;
    const seq = ++this.opSeq;
    this.latestMutationStartSeq = seq;
    this.mutationAttemptSeq = seq;
    const epoch = this.epoch;
    const pending = { action: "confirm" as const, seq };
    this.pendingMutation = pending;
    this.clearPreview();
    this.update({
      editing: false,
      loading: false,
      previewPending: false,
      pendingAction: "confirm",
      uncertainAction: null,
      error: null,
      previewMismatch: false,
    });
    const draft = this.snapshot.draft;
    const requestId = this.requestIdFor(CONFIRM_OPERATION);
    const input: BotOffersConfirmInput = {
      offerId: this.offerId,
      expectedPreviewDigest: valid.digest,
      name: draft.name,
      purpose: draft.purpose,
      clientRequestId: requestId,
    };
    const result = await this.transport.confirm(this.environmentId, input);
    if (
      this.disposed ||
      epoch !== this.epoch ||
      this.pendingMutation !== pending ||
      seq !== this.mutationAttemptSeq
    ) {
      return;
    }
    if (result.ok) {
      const offer = result.value.offer;
      if (String(offer.offerId) !== String(this.offerId)) {
        this.applyFallback();
        return;
      }
      if (offer.state === "created" || offer.state === "dismissed") {
        this.applyTerminal(offer);
        return;
      }
      this.pendingMutation = null;
      this.update({ pendingAction: null });
      await this.refresh();
      return;
    }
    await this.handleDefinitiveMutationFailure("confirm", result.error);
  };

  readonly dismiss = async (): Promise<void> => {
    if (this.disposed || this.snapshot.phase !== "open" || !this.canUseOperate()) return;
    if (this.pendingMutation !== null || this.snapshot.editing) return;
    const uncertain = this.snapshot.uncertainAction;
    if (uncertain !== null && uncertain !== "dismiss") return;
    const seq = ++this.opSeq;
    this.latestMutationStartSeq = seq;
    this.mutationAttemptSeq = seq;
    const epoch = this.epoch;
    const pending = { action: "dismiss" as const, seq };
    this.pendingMutation = pending;
    this.clearPreview();
    this.update({
      loading: false,
      previewPending: false,
      pendingAction: "dismiss",
      uncertainAction: null,
      error: null,
      previewMismatch: false,
    });
    const requestId = this.requestIdFor(DISMISS_OPERATION);
    const input: BotOffersDismissInput = {
      offerId: this.offerId,
      clientRequestId: requestId,
    };
    const result = await this.transport.dismiss(this.environmentId, input);
    if (
      this.disposed ||
      epoch !== this.epoch ||
      this.pendingMutation !== pending ||
      seq !== this.mutationAttemptSeq
    ) {
      return;
    }
    if (result.ok) {
      const offer = result.value.offer;
      if (String(offer.offerId) !== String(this.offerId)) {
        this.applyFallback();
        return;
      }
      if (offer.state === "created" || offer.state === "dismissed") {
        this.applyTerminal(offer);
        return;
      }
      this.pendingMutation = null;
      this.update({ pendingAction: null });
      await this.refresh();
      return;
    }
    await this.handleDefinitiveMutationFailure("dismiss", result.error);
  };

  readonly retry = async (): Promise<void> => {
    if (this.disposed || this.snapshot.phase !== "open" || this.pendingMutation !== null) return;
    const uncertain = this.snapshot.uncertainAction;
    if (uncertain === null) return;
    if (uncertain === "dismiss") {
      await this.dismiss();
      return;
    }
    if (!this.canUseOperate()) return;
    if (this.validPreviewForConfirm() === null) {
      await this.previewDraft();
    }
    if (this.validPreviewForConfirm() !== null) {
      await this.confirm();
    }
  };

  readonly invalidate = async (): Promise<void> => {
    if (this.disposed) return;
    const phase = this.snapshot.phase;
    if (phase === "created" || phase === "dismissed") return;
    if (this.pendingMutation !== null) return;
    await this.refresh();
  };

  readonly dispose = (): void => {
    if (this.disposed) return;
    this.disposed = true;
    this.invalidateAll();
    this.listeners.clear();
  };
}

export function createBotOfferStore(options: BotOfferStoreOptions): BotOfferStore {
  const controllers = new Map<
    string,
    {
      readonly environmentId: EnvironmentId;
      readonly offerId: BotOfferId;
      readonly controller: BotOfferControllerImpl;
    }
  >();
  const requests = createBotIdempotencyRegistry(
    options.createId === undefined ? {} : { createId: options.createId },
  );
  const controller = (environmentId: EnvironmentId, offerId: BotOfferId): BotOfferController => {
    const key = offerKey(environmentId, offerId);
    const existing = controllers.get(key);
    if (existing !== undefined) return existing.controller;
    const created = new BotOfferControllerImpl(
      environmentId,
      offerId,
      options.transport,
      (operation) => requests.clientRequestIdFor(operation, intentKey(environmentId, offerId)),
    );
    controllers.set(key, { environmentId, offerId, controller: created });
    return created;
  };
  const reset = (environmentId?: EnvironmentId, offerId?: BotOfferId): void => {
    for (const [key, entry] of Array.from(controllers.entries())) {
      const matchesEnvironment =
        environmentId === undefined || String(entry.environmentId) === String(environmentId);
      const matchesOffer = offerId === undefined || String(entry.offerId) === String(offerId);
      if (!matchesEnvironment || !matchesOffer) continue;
      entry.controller.dispose();
      controllers.delete(key);
      requests.clear(CONFIRM_OPERATION, intentKey(entry.environmentId, entry.offerId));
      requests.clear(DISMISS_OPERATION, intentKey(entry.environmentId, entry.offerId));
    }
  };
  const invalidate = async (environmentId: EnvironmentId, offerId: BotOfferId): Promise<void> => {
    const existing = controllers.get(offerKey(environmentId, offerId));
    if (existing === undefined) return;
    await existing.controller.invalidate();
  };
  const applyChanges = async (
    environmentId: EnvironmentId,
    changes: ReadonlyArray<BotResourceChangeView>,
  ): Promise<void> => {
    const offerIds = botOfferIdsFromChanges(changes);
    if (offerIds.length === 0) return;
    await Promise.all(offerIds.map((offerId) => invalidate(environmentId, offerId)));
  };
  return { controller, reset, invalidate, applyChanges };
}
