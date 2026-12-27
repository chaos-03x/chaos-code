import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";

import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotSchema from "../store/BotSchema.ts";
import * as ThreadControlStore from "./ThreadControlStore.ts";

const environmentId = EnvironmentId.make("environment:rebind-test");

const storeLayer = (stateDir: string) =>
  ThreadControlStore.layer.pipe(
    Layer.provideMerge(
      BotPersistence.layerBotDatabase(stateDir, BotSchema.BOT_FULL_MIGRATIONS).pipe(
        Layer.provide(NodeServices.layer),
        Layer.orDie,
      ),
    ),
  );

const withStore = <A, E>(
  use: Effect.Effect<A, E, ThreadControlStore.ThreadControlStore>,
): Effect.Effect<A, E | PlatformError.PlatformError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-thread-control-rebind-" });
    return yield* use.pipe(
      Effect.provide(storeLayer(stateDir)),
      Effect.ensuring(fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore)),
    );
  }).pipe(Effect.provide(NodeServices.layer));

it.effect("rebindToBot rebinds a bot-managed thread owned by the same bot", () =>
  withStore(
    Effect.gen(function* () {
      const store = yield* ThreadControlStore.ThreadControlStore;
      const threadId = ThreadId.make("thread:rebind-same-bot");
      const bound = yield* store.bindToBot(environmentId, threadId, "bot-1", "binding-1", 0);
      expect(bound.state).toBe("bot_managed");
      expect(bound.controlVersion).toBe(1);

      const rebound = yield* store.rebindToBot(
        environmentId,
        threadId,
        "bot-1",
        "binding-2",
        bound.controlVersion,
      );
      expect(rebound.state).toBe("bot_managed");
      expect(rebound.botId).toBe("bot-1");
      expect(rebound.bindingId).toBe("binding-2");
      expect(rebound.controlVersion).toBe(2);

      const stored = yield* store.getState(environmentId, threadId);
      expect(stored).toEqual(rebound);
    }),
  ),
);

it.effect("rebindToBot rejects user_owned, user_taken_over, foreign bots and stale versions", () =>
  withStore(
    Effect.gen(function* () {
      const store = yield* ThreadControlStore.ThreadControlStore;

      const userOwned = ThreadId.make("thread:rebind-user-owned");
      const userOwnedError = yield* Effect.flip(
        store.rebindToBot(environmentId, userOwned, "bot-1", "binding-1", 0),
      );
      expect(userOwnedError._tag).toBe("ThreadControlInvalidTransitionError");
      if (userOwnedError._tag === "ThreadControlInvalidTransitionError") {
        expect(userOwnedError.state).toBe("user_owned");
        expect(userOwnedError.operation).toBe("rebindToBot");
      }

      const takenOver = ThreadId.make("thread:rebind-taken-over");
      yield* store.bindToBot(environmentId, takenOver, "bot-1", "binding-1", 0);
      const taken = yield* store.takeOverByUser(environmentId, takenOver);
      expect(taken.state).toBe("user_taken_over");
      const takenOverError = yield* Effect.flip(
        store.rebindToBot(environmentId, takenOver, "bot-1", "binding-2", taken.controlVersion),
      );
      expect(takenOverError._tag).toBe("ThreadControlInvalidTransitionError");
      if (takenOverError._tag === "ThreadControlInvalidTransitionError") {
        expect(takenOverError.state).toBe("user_taken_over");
        expect(takenOverError.operation).toBe("rebindToBot");
      }
      expect(yield* store.getState(environmentId, takenOver)).toEqual(taken);

      const foreign = ThreadId.make("thread:rebind-foreign-bot");
      const foreignBound = yield* store.bindToBot(environmentId, foreign, "bot-1", "binding-1", 0);
      const foreignError = yield* Effect.flip(
        store.rebindToBot(
          environmentId,
          foreign,
          "bot-2",
          "binding-other",
          foreignBound.controlVersion,
        ),
      );
      expect(foreignError._tag).toBe("ThreadControlInvalidTransitionError");
      if (foreignError._tag === "ThreadControlInvalidTransitionError") {
        expect(foreignError.state).toBe("bot_managed");
        expect(foreignError.operation).toBe("rebindToBot");
      }
      expect(yield* store.getState(environmentId, foreign)).toEqual(foreignBound);

      const stale = ThreadId.make("thread:rebind-stale");
      const staleBound = yield* store.bindToBot(environmentId, stale, "bot-1", "binding-1", 0);
      const staleError = yield* Effect.flip(
        store.rebindToBot(environmentId, stale, "bot-1", "binding-2", 0),
      );
      expect(staleError._tag).toBe("ThreadControlVersionConflictError");
      if (staleError._tag === "ThreadControlVersionConflictError") {
        expect(staleError.expectedVersion).toBe(0);
        expect(staleError.actualVersion).toBe(staleBound.controlVersion);
      }
      expect(yield* store.getState(environmentId, stale)).toEqual(staleBound);

      const rebound = yield* store.rebindToBot(
        environmentId,
        stale,
        "bot-1",
        "binding-2",
        staleBound.controlVersion,
      );
      expect(rebound.bindingId).toBe("binding-2");
      expect(rebound.controlVersion).toBe(2);

      // bindToBot stays strict: it only binds user-owned threads, never bot-managed ones.
      const strictBindError = yield* Effect.flip(
        store.bindToBot(environmentId, stale, "bot-1", "binding-3", rebound.controlVersion),
      );
      expect(strictBindError._tag).toBe("ThreadControlInvalidTransitionError");
    }),
  ),
);
