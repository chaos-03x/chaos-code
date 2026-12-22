import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";

import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotSchema from "../store/BotSchema.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotService from "./BotService.ts";
import * as BotTurnContextService from "./BotTurnContextService.ts";

const withTempDir = <A, E>(
  use: (stateDir: string) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
): Effect.Effect<A, E | PlatformError.PlatformError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bot-turn-context-" });
    return yield* use(stateDir).pipe(
      Effect.ensuring(fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore)),
    );
  }).pipe(Effect.provide(NodeServices.layer));

const botRepositoryLayer = (stateDir: string) =>
  BotRepository.layer.pipe(
    Layer.provideMerge(
      BotPersistence.layerBotDatabase(stateDir, BotSchema.BOT_FULL_MIGRATIONS).pipe(
        Layer.provide(NodeServices.layer),
      ),
    ),
  );

const runtimeLayer = (stateDir: string) =>
  Layer.mergeAll(BotTurnContextService.layer, BotService.layer).pipe(
    Layer.provideMerge(botRepositoryLayer(stateDir)),
  );

it.effect(
  "a late commit after markCompacted keeps the full post-compaction preamble on the next turn",
  () =>
    withTempDir((stateDir) =>
      Effect.gen(function* () {
        const bots = yield* BotService.BotService;
        const turnContext = yield* BotTurnContextService.BotTurnContextService;
        const botId = (yield* bots.createBotBlank({
          name: "Compaction Race Bot",
          conversation: { soulContent: "# Soul\nKeep the compaction invariant." },
        })).bot.botId;
        yield* bots.writeHomeFile({
          botId,
          path: "MEMORY.md",
          content: "Remember the compaction race.",
        });
        const sessionId = "session:compaction-race";

        const prepared = yield* turnContext.prepareTurnContext(botId, sessionId, {
          firstRun: false,
        });
        const staleTracker: BotTurnContextService.BotTurnContextTracker = {
          sessionId: prepared.sessionId,
          botId: prepared.botId,
          soulDigest: prepared.soulDigest,
          memoryDigest: prepared.memoryDigest,
          rulesDigest: prepared.rulesDigest,
          compactionGen: prepared.compactionGen,
          firstRunActive: prepared.firstRunActive,
        };

        yield* turnContext.markCompacted(sessionId);
        // The provider accepted the older turn context after compaction was already marked.
        yield* turnContext.commitTurnContext(staleTracker);

        const next = yield* turnContext.buildTurnContext({
          botId,
          sessionId,
          isFreshSession: false,
          kickoff: { pending: false, source: null },
        });
        assert.isTrue(next.compacted);
        assert.isString(next.text);
        if (next.text === null) return;
        assert.include(next.text, "## SOUL.md");
        assert.include(next.text, "Keep the compaction invariant.");
        assert.include(next.text, "## MEMORY.md");
        assert.include(next.text, "Remember the compaction race.");
        assert.include(next.text, "the conversation was compacted");
      }).pipe(Effect.provide(runtimeLayer(stateDir))),
    ),
);
