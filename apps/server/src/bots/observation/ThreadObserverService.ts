import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";

import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import type { OrchestratorProjectionError } from "../../orchestration-v2/Orchestrator.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";

/**
 * Read-only observation of a native thread: this service reads timeline pages and advances only
 * its own `bot_thread_observer_cursor`. It never dispatches, marks a thread visited, delivers a
 * steer, or acknowledges a parent's child completion, so observing a finished worker twice can
 * never consume the acknowledgement the parent thread still owes.
 */

export class ThreadObserverStorageError extends Schema.TaggedError<ThreadObserverStorageError>()(
  "ThreadObserverStorageError",
  {
    operation: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Thread observer storage operation ${this.operation} failed.`;
  }
}

export type ThreadObserverError = ThreadObserverStorageError | OrchestratorProjectionError;

const isThreadObserverStorageError = Schema.is(ThreadObserverStorageError);

export interface ThreadObserverCursor {
  readonly observerBotId: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly lastPosition: number;
  readonly updatedAt: string;
}

export interface ThreadObservation {
  readonly observerBotId: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly previousPosition: number | null;
  readonly lastPosition: number | null;
  readonly itemsObserved: number;
  readonly hasMore: boolean;
  readonly items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
  readonly updatedAt: string;
}

export interface ThreadObserverTimelineShape {
  readonly getTimelinePage: ThreadManagementService.ThreadManagementServiceShape["getTimelinePage"];
}

export interface ThreadObserverServiceShape {
  readonly getCursor: (input: {
    readonly observerBotId: string;
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
  }) => Effect.Effect<Option.Option<ThreadObserverCursor>, ThreadObserverStorageError>;
  /**
   * Reads a thread timeline page after the observer's own cursor. It never
   * dispatches reads, visit marks, acknowledgements, or wake commands.
   */
  readonly observeThread: (input: {
    readonly observerBotId: string;
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly limit?: number | undefined;
    readonly view?: "messages" | "activity" | undefined;
  }) => Effect.Effect<ThreadObservation, ThreadObserverError>;
}

const OBSERVER_CURSOR_SCHEMA = `CREATE TABLE IF NOT EXISTS bot_thread_observer_cursor (
  observer_bot_id TEXT NOT NULL,
  environment_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  last_position INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (observer_bot_id, environment_id, thread_id)
)`;

export const initThreadObserverSchema: Effect.Effect<void, SqlError.SqlError, SqlClient.SqlClient> =
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql.unsafe(OBSERVER_CURSOR_SCHEMA);
  });

interface ObserverCursorRow {
  readonly observer_bot_id: string;
  readonly environment_id: string;
  readonly thread_id: string;
  readonly last_position: number;
  readonly updated_at: string;
}

const rowToCursor = (row: ObserverCursorRow): ThreadObserverCursor => ({
  observerBotId: row.observer_bot_id,
  environmentId: row.environment_id as EnvironmentId,
  threadId: row.thread_id as ThreadId,
  lastPosition: row.last_position,
  updatedAt: row.updated_at,
});

const makeObserver = (
  database: BotPersistence.BotDatabase["Service"],
  timeline: ThreadObserverTimelineShape,
): ThreadObserverServiceShape => {
  const runStorage = Effect.fn("ThreadObserverService.runStorage")(function* <A, E>(
    operation: string,
    effect: Effect.Effect<A, E, SqlClient.SqlClient>,
  ): Effect.fn.Return<A, ThreadObserverStorageError, BotPersistence.BotDatabase> {
    const db = yield* BotPersistence.BotDatabase;
    return yield* db
      .transaction(effect)
      .pipe(
        Effect.mapError((cause) =>
          isThreadObserverStorageError(cause)
            ? cause
            : new ThreadObserverStorageError({ operation, cause }),
        ),
      );
  });

  const loadCursor = (input: {
    readonly observerBotId: string;
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
  }) =>
    runStorage(
      "getCursor",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql<ObserverCursorRow>`
          SELECT observer_bot_id, environment_id, thread_id, last_position, updated_at
          FROM bot_thread_observer_cursor
          WHERE observer_bot_id = ${input.observerBotId}
            AND environment_id = ${input.environmentId}
            AND thread_id = ${input.threadId}
          LIMIT 1
        `;
        return Option.fromUndefinedOr(rows[0] === undefined ? undefined : rowToCursor(rows[0]));
      }),
    ).pipe(Effect.provideService(BotPersistence.BotDatabase, database));

  const saveCursor = (input: {
    readonly observerBotId: string;
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly lastPosition: number;
    readonly updatedAt: string;
  }) =>
    runStorage(
      "saveCursor",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
          INSERT INTO bot_thread_observer_cursor (
            observer_bot_id, environment_id, thread_id, last_position, updated_at
          ) VALUES (
            ${input.observerBotId}, ${input.environmentId}, ${input.threadId}, ${input.lastPosition}, ${input.updatedAt}
          )
          ON CONFLICT(observer_bot_id, environment_id, thread_id) DO UPDATE SET
            last_position = max(bot_thread_observer_cursor.last_position, excluded.last_position),
            updated_at = CASE
              WHEN excluded.last_position > bot_thread_observer_cursor.last_position
              THEN excluded.updated_at
              ELSE bot_thread_observer_cursor.updated_at
            END
        `;
      }),
    ).pipe(Effect.provideService(BotPersistence.BotDatabase, database));

  const observeThread: ThreadObserverServiceShape["observeThread"] = Effect.fn(
    "ThreadObserverService.observeThread",
  )(function* (input) {
    const cursor = yield* loadCursor(input);
    const previousPosition = Option.isSome(cursor) ? cursor.value.lastPosition : null;
    const page = yield* timeline.getTimelinePage(input.threadId, {
      ...(previousPosition === null ? {} : { afterPosition: previousPosition }),
      limit: input.limit ?? 50,
      view: input.view ?? "activity",
    });
    const maxPosition =
      page.items.length === 0
        ? previousPosition
        : page.items.reduce(
            (highest, row) => Math.max(highest, row.position),
            previousPosition ?? -1,
          );
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    if (maxPosition !== null && maxPosition !== previousPosition) {
      yield* saveCursor({
        observerBotId: input.observerBotId,
        environmentId: input.environmentId,
        threadId: input.threadId,
        lastPosition: maxPosition,
        updatedAt: nowIso,
      });
    }
    const updatedAt =
      maxPosition !== null && maxPosition !== previousPosition
        ? nowIso
        : Option.isSome(cursor)
          ? cursor.value.updatedAt
          : nowIso;
    return {
      observerBotId: input.observerBotId,
      environmentId: input.environmentId,
      threadId: input.threadId,
      previousPosition,
      lastPosition: maxPosition,
      itemsObserved: page.items.length,
      hasMore: page.hasMore,
      items: page.items,
      updatedAt,
    } satisfies ThreadObservation;
  });

  const getCursor: ThreadObserverServiceShape["getCursor"] = Effect.fn(
    "ThreadObserverService.getCursor",
  )((input) => loadCursor(input));

  return ThreadObserverService.of({ getCursor, observeThread });
};

export class ThreadObserverService extends Context.Service<
  ThreadObserverService,
  ThreadObserverServiceShape
>()("t3/bots/observation/ThreadObserverService") {}

export class ThreadObserverTimeline extends Context.Service<
  ThreadObserverTimeline,
  ThreadObserverTimelineShape
>()("t3/bots/observation/ThreadObserverService/ThreadObserverTimeline") {}

export const layerWithTimeline: Layer.Layer<
  ThreadObserverService,
  never,
  BotPersistence.BotDatabase | ThreadObserverTimeline
> = Layer.effect(
  ThreadObserverService,
  Effect.gen(function* () {
    const database = yield* BotPersistence.BotDatabase;
    const timeline = yield* ThreadObserverTimeline;
    yield* database.transaction(initThreadObserverSchema).pipe(Effect.orDie);
    return makeObserver(database, timeline);
  }),
);

/** Builds the observer directly from the current database and thread manager. */
export const makeThreadObserverService: Effect.Effect<
  ThreadObserverServiceShape,
  never,
  BotPersistence.BotDatabase | ThreadManagementService.ThreadManagementService
> = Effect.gen(function* () {
  const database = yield* BotPersistence.BotDatabase;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  yield* database.transaction(initThreadObserverSchema).pipe(Effect.orDie);
  return makeObserver(database, {
    getTimelinePage: (threadId, options) => threadManagement.getTimelinePage(threadId, options),
  });
});

export const layer: Layer.Layer<
  ThreadObserverService,
  never,
  BotPersistence.BotDatabase | ThreadManagementService.ThreadManagementService
> = Layer.effect(ThreadObserverService, makeThreadObserverService);
