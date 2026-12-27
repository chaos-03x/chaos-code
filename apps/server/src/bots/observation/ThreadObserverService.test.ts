import type { EnvironmentId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotSchema from "../store/BotSchema.ts";
import * as ThreadObserverService from "./ThreadObserverService.ts";

const OBSERVER_BOT = "bot-observer-1";
const PARENT_THREAD = "thread-parent-1";
const CHILD_THREAD = "thread-child-1";
const OTHER_THREAD = "thread-child-empty";
const NOW = DateTime.makeUnsafe("2026-01-02T03:04:05.000Z");

interface ObserverEnv {
  readonly root: string;
  readonly stateDir: string;
  readonly dbPath: string;
}

type ObserverServices =
  | ThreadObserverService.ThreadObserverService
  | BotPersistence.BotDatabase
  | SqlClient.SqlClient;

const childTurnItem = (
  position: number,
  text: string,
  threadId: string = CHILD_THREAD,
): OrchestrationV2ProjectedTurnItem => ({
  position,
  visibility: "local",
  sourceThreadId: threadId as ThreadId,
  sourceItemId: `turn-${position}` as TurnItemId,
  item: {
    type: "system_notice",
    id: `turn-${position}` as TurnItemId,
    threadId: threadId as ThreadId,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: position,
    status: "completed",
    title: null,
    startedAt: null,
    completedAt: null,
    updatedAt: NOW,
    message: text,
  },
});

interface RecordedTimelineCall {
  readonly threadId: string;
  readonly optionKeys: ReadonlyArray<string>;
}

const makeTimeline = (rows: { readonly childThread: Array<OrchestrationV2ProjectedTurnItem> }) => {
  const calls: Array<RecordedTimelineCall> = [];
  const timeline: ThreadObserverService.ThreadObserverTimelineShape = {
    getTimelinePage: ((
      threadId: string,
      options: { readonly afterPosition?: number; readonly limit: number },
    ) => {
      calls.push({ threadId, optionKeys: Object.keys(options).sort() });
      const after = options.afterPosition ?? -1;
      const threadRows = threadId === CHILD_THREAD ? rows.childThread : [];
      const matching = threadRows.filter((row) => row.position > after);
      const items = matching.slice(0, options.limit);
      return Effect.succeed({
        items,
        totalItems: threadRows.length,
        hasMore: matching.length > items.length,
        hasEarlier: after >= 0,
      });
    }) as ThreadObserverService.ThreadObserverTimelineShape["getTimelinePage"],
  };
  return { timeline, calls };
};

const observerLayer = (
  env: ObserverEnv,
  timeline: ThreadObserverService.ThreadObserverTimelineShape,
) => {
  const database = BotPersistence.layerBotDatabaseFromSqlClient({
    stateDir: env.stateDir,
    dbPath: env.dbPath,
    migrations: BotSchema.BOT_FULL_MIGRATIONS,
  });
  return Layer.mergeAll(
    ThreadObserverService.layerWithTimeline.pipe(
      Layer.provide(Layer.succeed(ThreadObserverService.ThreadObserverTimeline, timeline)),
      Layer.provide(database),
    ),
    database,
  ).pipe(
    Layer.provideMerge(NodeSqliteClient.layer({ filename: env.dbPath })),
    Layer.provide(NodeServices.layer),
  );
};

interface ParentAckState {
  readonly unreadCompletions: number;
  readonly ackCount: number;
  readonly auditRows: number;
}

const withObserverEnv = <A, E>(
  timeline: ThreadObserverService.ThreadObserverTimelineShape,
  use: (env: ObserverEnv) => Effect.Effect<A, E, ObserverServices>,
): Effect.Effect<
  A,
  | E
  | PlatformError.PlatformError
  | BotPersistence.BotDatabaseError
  | BotPersistence.BotDatabaseDisabledError
  | BotPersistence.BotMigrationError
  | SqlError.SqlError,
  never
> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectory({ prefix: "t3-bot-observer-" });
    const stateDir = path.join(root, "state");
    const dbPath = path.join(stateDir, "bots.sqlite");
    yield* fs.makeDirectory(stateDir, { recursive: true });
    const env: ObserverEnv = { root, stateDir, dbPath };
    return yield* use(env).pipe(
      Effect.provide(observerLayer(env, timeline)),
      Effect.ensuring(fs.remove(root, { recursive: true, force: true }).pipe(Effect.ignore)),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

/**
 * The parent thread's own acknowledgement ledger, plus triggers that record every write to it.
 * Any mutation the observer performed would show up here, whoever performed it.
 */
const seedParentAckState = () =>
  Effect.gen(function* () {
    const db = yield* BotPersistence.BotDatabase;
    yield* db.transaction(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
          CREATE TABLE parent_thread_ack_state (
            parent_thread_id TEXT PRIMARY KEY,
            child_thread_id TEXT NOT NULL,
            unread_completions INTEGER NOT NULL,
            ack_count INTEGER NOT NULL
          )
        `;
        yield* sql`
          CREATE TABLE parent_ack_audit (
            audit_id INTEGER PRIMARY KEY AUTOINCREMENT,
            operation TEXT NOT NULL,
            created_at TEXT NOT NULL
          )
        `;
        yield* sql`
          CREATE TRIGGER parent_ack_state_insert_audit
          AFTER INSERT ON parent_thread_ack_state
          BEGIN
            INSERT INTO parent_ack_audit (operation, created_at)
            VALUES ('insert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
          END
        `;
        yield* sql`
          CREATE TRIGGER parent_ack_state_update_audit
          AFTER UPDATE ON parent_thread_ack_state
          BEGIN
            INSERT INTO parent_ack_audit (operation, created_at)
            VALUES ('update', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
          END
        `;
        yield* sql`
          CREATE TRIGGER parent_ack_state_delete_audit
          AFTER DELETE ON parent_thread_ack_state
          BEGIN
            INSERT INTO parent_ack_audit (operation, created_at)
            VALUES ('delete', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
          END
        `;
        yield* sql`
          INSERT INTO parent_thread_ack_state (
            parent_thread_id, child_thread_id, unread_completions, ack_count
          ) VALUES (${PARENT_THREAD}, ${CHILD_THREAD}, 1, 0)
        `;
      }),
    );
  });

const readParentAckState = () =>
  Effect.gen(function* () {
    const db = yield* BotPersistence.BotDatabase;
    return yield* db.transaction(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const state = yield* sql<{
          readonly unread_completions: number;
          readonly ack_count: number;
        }>`
          SELECT unread_completions, ack_count
          FROM parent_thread_ack_state
          WHERE parent_thread_id = ${PARENT_THREAD}
        `;
        const audit = yield* sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count FROM parent_ack_audit
        `;
        const row = state[0];
        assert.isDefined(row);
        return {
          unreadCompletions: Number(row?.unread_completions ?? -1),
          ackCount: Number(row?.ack_count ?? -1),
          auditRows: Number(audit[0]?.count ?? 0),
        } satisfies ParentAckState;
      }),
    );
  });

/** One parent acknowledgement, exactly as the thread-read acknowledge path performs it. */
const acknowledgeParentOnce = () =>
  Effect.gen(function* () {
    const db = yield* BotPersistence.BotDatabase;
    return yield* db.transaction(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const updated = yield* sql<{ readonly parent_thread_id: string }>`
          UPDATE parent_thread_ack_state
          SET unread_completions = 0, ack_count = ack_count + 1
          WHERE parent_thread_id = ${PARENT_THREAD} AND unread_completions > 0
          RETURNING parent_thread_id
        `;
        return updated.length;
      }),
    );
  });

it.effect(
  "observing a completed worker thread twice advances the cursor once and never acks for the parent",
  () => {
    const rows = {
      childThread: [
        childTurnItem(1, "worker started"),
        childTurnItem(2, "worker ran the tests"),
        childTurnItem(3, "worker finished"),
      ],
    };
    const { timeline, calls } = makeTimeline(rows);
    return withObserverEnv(timeline, (_env) =>
      Effect.gen(function* () {
        const observer = yield* ThreadObserverService.ThreadObserverService;
        yield* seedParentAckState();
        const seeded = yield* readParentAckState();
        assert.equal(seeded.unreadCompletions, 1);
        assert.equal(seeded.ackCount, 0);
        assert.equal(seeded.auditRows, 1);

        const scope = {
          observerBotId: OBSERVER_BOT,
          environmentId: "env-local" as EnvironmentId,
          threadId: CHILD_THREAD as ThreadId,
        };
        const first = yield* observer.observeThread(scope);
        assert.isNull(first.previousPosition);
        assert.equal(first.lastPosition, 3);
        assert.equal(first.itemsObserved, 3);
        assert.equal(first.items.length, 3);

        const afterFirst = yield* readParentAckState();
        assert.equal(
          afterFirst.unreadCompletions,
          1,
          "the observer did not consume the completion",
        );
        assert.equal(afterFirst.ackCount, 0, "the observer did not acknowledge for the parent");
        assert.equal(afterFirst.auditRows, 1, "the observer wrote nothing to the ack ledger");

        const second = yield* observer.observeThread(scope);
        assert.equal(second.previousPosition, 3);
        assert.equal(second.lastPosition, 3);
        assert.equal(second.itemsObserved, 0);
        assert.deepStrictEqual(second.items, []);
        assert.equal(second.updatedAt, first.updatedAt);

        const afterSecond = yield* readParentAckState();
        assert.equal(afterSecond.unreadCompletions, 1);
        assert.equal(afterSecond.ackCount, 0);
        assert.equal(afterSecond.auditRows, 1);

        // The parent still acknowledges the child's completion exactly once.
        assert.equal(yield* acknowledgeParentOnce(), 1);
        const acked = yield* readParentAckState();
        assert.equal(acked.ackCount, 1);
        assert.equal(acked.unreadCompletions, 0);
        assert.equal(yield* acknowledgeParentOnce(), 0);
        assert.equal((yield* readParentAckState()).ackCount, 1);

        // Every timeline read was a plain page read: no dispatch, visit, or acknowledgement option.
        assert.isAtLeast(calls.length, 2);
        for (const call of calls) {
          assert.equal(call.threadId, CHILD_THREAD);
          for (const key of call.optionKeys) {
            assert.include(["afterPosition", "limit", "view"], key);
          }
        }

        // A newer completion is an incremental delta, not a replay of the whole thread.
        rows.childThread.push(childTurnItem(4, "worker answered a follow-up"));
        const incremental = yield* observer.observeThread(scope);
        assert.equal(incremental.previousPosition, 3);
        assert.equal(incremental.lastPosition, 4);
        assert.equal(incremental.itemsObserved, 1);
        assert.equal(incremental.items[0]?.position, 4);

        // An unrelated, empty thread never invents a cursor.
        const empty = yield* observer.observeThread({
          ...scope,
          threadId: OTHER_THREAD as ThreadId,
        });
        assert.isNull(empty.previousPosition);
        assert.isNull(empty.lastPosition);
        assert.equal(empty.itemsObserved, 0);
        assert.isTrue(
          Option.isNone(
            yield* observer.getCursor({ ...scope, threadId: OTHER_THREAD as ThreadId }),
          ),
        );
      }),
    );
  },
);

it.effect("the observer cursor survives a database reopen", () => {
  const { timeline } = makeTimeline({
    childThread: [childTurnItem(1, "worker started"), childTurnItem(2, "worker finished")],
  });
  return withObserverEnv(timeline, (env) =>
    Effect.gen(function* () {
      const observer = yield* ThreadObserverService.ThreadObserverService;
      const scope = {
        observerBotId: OBSERVER_BOT,
        environmentId: "env-local" as EnvironmentId,
        threadId: CHILD_THREAD as ThreadId,
      };
      const first = yield* observer.observeThread(scope);
      assert.equal(first.lastPosition, 2);

      const reopened = yield* Effect.gen(function* () {
        const freshObserver = yield* ThreadObserverService.ThreadObserverService;
        return {
          cursor: yield* freshObserver.getCursor(scope),
          observation: yield* freshObserver.observeThread(scope),
        };
      }).pipe(Effect.provide(Layer.fresh(observerLayer(env, timeline))));

      const cursor = reopened.cursor;
      assert.isTrue(Option.isSome(cursor));
      assert.equal(Option.getOrThrow(cursor).lastPosition, 2);
      assert.equal(reopened.observation.previousPosition, 2);
      assert.equal(reopened.observation.itemsObserved, 0);
      assert.equal(reopened.observation.lastPosition, 2);
    }),
  );
});
