import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotHomeSnapshot from "../sync/BotHomeSnapshot.ts";
import {
  applyBotMemoryChange,
  botMemoryChange,
  isEmptyBotMemoryChange,
  tagBotMemoryChanges,
} from "./botMemoryLines.ts";
import {
  filterForgottenLines,
  linesToKeepOut,
  type MemoryTombstoneLike,
  type TidyUpRemovalLike,
} from "./memoryGuard.ts";
import {
  botMemorySourceLabel,
  ownerWordsFromMessages,
  type BotMemoryTurnMessage,
  type BotMemoryWriteSource,
} from "./memorySource.ts";
import { readBotMemoryState } from "./memoryState.ts";

const isBotRepositoryStorageError = Schema.is(BotRepository.BotRepositoryStorageError);

export interface ApplyTurnEndMemoryInput {
  readonly before: string;
  readonly after: string;
  readonly messages?: ReadonlyArray<BotMemoryTurnMessage> | undefined;
  readonly source: BotMemoryWriteSource;
  readonly now: number;
  readonly forgotten?: ReadonlyArray<MemoryTombstoneLike> | undefined;
  readonly tidyUpRemoved?: ReadonlyArray<TidyUpRemovalLike> | undefined;
}

export interface ApplyTurnEndMemoryResult {
  readonly content: string;
  readonly changed: boolean;
  readonly sourceLabel: string | null;
  readonly added: number;
  readonly removed: number;
  readonly keptOut: ReadonlyArray<string>;
  readonly blockedForgotten: number;
  readonly ownerWords: string;
}

/**
 * Pure turn-end attribution and guards: strips forgotten facts, tags new facts with the turn's
 * outside source, and keeps out lines a Tidy-up removed in the last 14 days unless the owner's own
 * words in this turn asked for them (or the write is an explicit manual/undo author).
 */
export function applyTurnEndMemory(input: ApplyTurnEndMemoryInput): ApplyTurnEndMemoryResult {
  const messages = input.messages ?? [];
  const sourceLabel = botMemorySourceLabel(messages, input.source);
  const scrubbed = filterForgottenLines(input.after, input.forgotten ?? []);
  const tagged = tagBotMemoryChanges(input.before, scrubbed.content, sourceLabel);
  const ownerWords = ownerWordsFromMessages(messages);
  const proposed = botMemoryChange(input.before, tagged);
  const addedLines = proposed.added.map(({ line }) => line);
  const keptOut = linesToKeepOut(
    addedLines,
    input.tidyUpRemoved ?? [],
    ownerWords,
    input.now,
    input.source.kind,
  );
  const guarded =
    keptOut.length === 0
      ? tagged
      : applyBotMemoryChange(tagged, {
          added: [],
          removed: keptOut.map((line) => ({ line, after: null })),
        });
  const finalChange = botMemoryChange(input.before, guarded);
  const changed = !isEmptyBotMemoryChange(finalChange) || guarded !== input.before;
  return {
    content: guarded,
    changed,
    sourceLabel,
    added: finalChange.added.length,
    removed: finalChange.removed.length,
    keptOut,
    blockedForgotten: scrubbed.removedCount,
    ownerWords,
  };
}

export interface CommitTurnEndMemoryInput {
  readonly botId: string;
  readonly sessionId: string;
  readonly turnId?: string | undefined;
  readonly messages?: ReadonlyArray<BotMemoryTurnMessage> | undefined;
  readonly proposedContent: string;
  readonly baseVersion?: number | undefined;
  readonly clientRequestId?: string | undefined;
  readonly source?: BotMemoryWriteSource | undefined;
  readonly now?: number | undefined;
}

export interface CommitTurnEndMemoryResult extends ApplyTurnEndMemoryResult {
  readonly botId: string;
  readonly path: "MEMORY.md";
  readonly revision: number;
  readonly written: boolean;
  readonly replayed: boolean;
}

/**
 * Authority-owned turn-end writer for the Home machine. Runtime wiring belongs in the shared
 * BotRuntimeLayer; call this on a settled owner/agent/automation turn with the turn's messages
 * and proposed MEMORY.md. It uses the repository's single-writer guard, baseVersion check and
 * idempotent clientRequestId, and mirrors the result into the read-only snapshot store.
 */
export const commitTurnEndMemory = Effect.fn("BotMemory.commitTurnEndMemory")(function* (
  input: CommitTurnEndMemoryInput,
) {
  const repository = yield* BotRepository.BotRepository;
  const database = yield* BotPersistence.BotDatabase;
  const nowMillis = input.now ?? DateTime.toEpochMillis(yield* DateTime.now);
  const isKnownError = (cause: unknown): cause is BotRepository.BotRepositoryError =>
    isBotRepositoryStorageError(cause) || BotRepository.isBotRepositoryDomainError(cause);
  const result = yield* database
    .transaction(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        // The guard state, base check and committed write share one transaction, so a forget
        // committed by another writer cannot interleave and let stale turn-end content restore it.
        const current = yield* repository.readHomeFile(input.botId, "MEMORY.md");
        const state = yield* readBotMemoryState(sql, input.botId);
        const source: BotMemoryWriteSource = input.source ?? {
          kind: "agent",
          sessionId: input.sessionId,
        };
        const applied = applyTurnEndMemory({
          before: current.content ?? "",
          after: input.proposedContent,
          messages: input.messages,
          source,
          now: nowMillis,
          forgotten: state.forgotten,
          tidyUpRemoved: state.tidyUpRemoved,
        });
        const baseVersion = input.baseVersion ?? current.revision;
        const clientRequestId =
          input.clientRequestId ??
          `turn-end:${input.botId}:${input.turnId ?? input.sessionId}:${baseVersion}`;
        const revisions = yield* repository.listMemoryRevisions(input.botId, {
          path: "MEMORY.md",
        });
        const knownRequest = revisions.some(
          (revision) => revision.clientRequestId === clientRequestId,
        );
        if (!applied.changed && !knownRequest) {
          return {
            ...applied,
            botId: input.botId,
            path: "MEMORY.md",
            revision: current.revision,
            written: false,
            replayed: false,
          } satisfies CommitTurnEndMemoryResult;
        }
        const written = yield* repository.writeHomeFile({
          botId: input.botId,
          path: "MEMORY.md",
          content: applied.content,
          baseVersion,
          clientRequestId,
        });
        return {
          ...applied,
          content: written.content,
          botId: input.botId,
          path: "MEMORY.md",
          revision: written.revision,
          written: true,
          replayed: written.replayed,
        } satisfies CommitTurnEndMemoryResult;
      }),
    )
    .pipe(
      Effect.mapError((cause) =>
        isKnownError(cause)
          ? cause
          : new BotRepository.BotRepositoryStorageError({
              operation: "commitTurnEndMemory",
              cause,
            }),
      ),
    );
  if (result.written) {
    const snapshot = Option.getOrUndefined(
      yield* Effect.serviceOption(BotHomeSnapshot.BotHomeSnapshot),
    );
    if (snapshot !== undefined) {
      yield* snapshot.syncFile(input.botId, "MEMORY.md", result.content).pipe(
        Effect.mapError(
          (cause) =>
            new BotRepository.BotRepositoryStorageError({
              operation: "commitTurnEndMemory",
              cause,
            }),
        ),
      );
    }
  }
  return result;
});
