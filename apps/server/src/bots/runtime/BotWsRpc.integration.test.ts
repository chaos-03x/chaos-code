import * as NodeServices from "@effect/platform-node/NodeServices";
import { BotWsRpcGroup, EnvironmentId, ThreadId, WS_METHODS } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../../config.ts";
import * as BotImportService from "../backup/BotImportService.ts";
import * as BotBackupService from "../backup/BotBackupService.ts";
import * as LocalConnectorHostService from "../connectors/LocalConnectorHostService.ts";
import * as ThreadControlStore from "../control/ThreadControlStore.ts";
import * as BotPrWatchBridge from "../github/BotPrWatchBridge.ts";
import * as BotGroupService from "../groups/BotGroupService.ts";
import * as BotHandoffService from "../handoff/BotHandoffService.ts";
import * as BotMcpService from "../mcp/BotMcpService.ts";
import * as BotActionOutbox from "../outbox/BotActionOutbox.ts";
import * as BotDatabase from "../persistence/BotDatabase.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotRuntimeLayer from "./BotRuntimeLayer.ts";
import * as BotService from "./BotService.ts";

const environmentId = EnvironmentId.make("environment:bots-ws-test");

/** Compiles each handler's success schema once, then decodes a result with it. */
const decoders = new Map(
  [...BotWsRpcGroup.requests].map(([method, rpc]) => {
    const schema = rpc.successSchema as unknown as Schema.Codec<unknown, unknown, never, never>;
    return [method, Schema.decodeUnknownSync(schema)] as const;
  }),
);

const decodeWire = (method: string, value: unknown): void => {
  const decode = decoders.get(method);
  if (decode === undefined) throw new Error(`${method} is not in BotWsRpcGroup`);
  decode(value);
};

const withRuntime = <A, E>(
  use: (
    stateDir: string,
  ) => Effect.Effect<A, E, BotRuntimeLayer.BotRuntimeServices | FileSystem.FileSystem | Path.Path>,
  options: { readonly disabled?: boolean } = {},
): Effect.Effect<A, E | PlatformError.PlatformError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bots-ws-rpc-" });
    return yield* use(stateDir).pipe(
      Effect.provide(
        BotRuntimeLayer.layerWithOptions({ stateDir, disabled: options.disabled === true }).pipe(
          Layer.orDie,
        ),
      ),
      Effect.ensuring(
        Effect.gen(function* () {
          // Blobs are written read-only, so make the tree writable before removing it.
          yield* BotRuntimeLayer.makeBotStateDirWritable(stateDir);
          yield* fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore);
        }).pipe(Effect.ignore),
      ),
      Effect.provideService(Path.Path, path),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

it.effect("creates, lists and replays bots over the runtime layer", () =>
  withRuntime(() =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const repository = yield* BotRepository.BotRepository;

      const blank = yield* bots.createBotBlank({ name: "Blank Bot" });
      assert.equal(blank.bot.status, "active");
      assert.equal(blank.homeChat.kind, "home");
      assert.equal(blank.homeChat.status, "open");
      assert.deepStrictEqual(blank.skills, []);
      // The wire view must accept what the service returns, or clients cannot decode it.
      decodeWire(WS_METHODS.botGet, { bot: blank.bot, homeChat: blank.homeChat });

      const created = yield* bots.createBotFromTemplate({
        templateId: "dependency-updates",
        clientRequestId: "template-create-1",
      });
      assert.equal(created.bot.templateId, "dependency-updates");
      assert.deepStrictEqual(created.skills, ["skills/dependency-upgrade/SKILL.md"]);

      const replay = yield* bots.createBotFromTemplate({
        templateId: "dependency-updates",
        clientRequestId: "template-create-1",
      });
      assert.equal(replay.bot.botId, created.bot.botId);

      const listed = yield* repository.listBots();
      assert.deepStrictEqual(
        listed.map((bot) => bot.botId).toSorted(),
        [blank.bot.botId, created.bot.botId].toSorted(),
      );
      decodeWire(WS_METHODS.botList, { bots: listed });
    }),
  ),
);

it.effect("resets the home chat and opens and closes side chats", () =>
  withRuntime(() =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const { bot, homeChat } = yield* bots.createBotBlank({ name: "Chat Bot" });

      const reopened = yield* bots.openOrGetHomeChat(bot.botId);
      assert.equal(reopened.chatId, homeChat.chatId);

      const reset = yield* bots.resetHomeChat(bot.botId);
      assert.equal(reset.archivedChat?.chatId, homeChat.chatId);
      assert.notEqual(reset.homeChat.chatId, homeChat.chatId);
      assert.equal(reset.homeChat.status, "open");

      const side = yield* bots.openSideChat(bot.botId, "Cache strategy");
      assert.equal(side.kind, "side");
      assert.equal(side.parentChatId, reset.homeChat.chatId);

      const closed = yield* bots.closeSideChat({ botId: bot.botId, chatId: side.chatId });
      assert.equal(closed.chat.status, "closed");
      assert.isTrue(closed.handover.ok);
    }),
  ),
);

it.effect("writes, reads and undoes bot memory revisions", () =>
  withRuntime(() =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const { bot } = yield* bots.createBotBlank({ name: "Memory Bot" });

      const first = yield* bots.writeHomeFile({
        botId: bot.botId,
        path: "MEMORY.md",
        content: "# Memory v1\n",
        clientRequestId: "memory-write-1",
      });
      assert.equal(first.revision, 1);
      assert.isFalse(first.replayed);

      const replayed = yield* bots.writeHomeFile({
        botId: bot.botId,
        path: "MEMORY.md",
        content: "# Memory v1\n",
        clientRequestId: "memory-write-1",
      });
      assert.equal(replayed.revision, first.revision);
      assert.isTrue(replayed.replayed);

      const second = yield* bots.writeHomeFile({
        botId: bot.botId,
        path: "MEMORY.md",
        content: "# Memory v2\n",
        baseVersion: first.revision,
      });
      assert.equal(second.revision, 2);

      const read = yield* bots.readHomeFile(bot.botId, "MEMORY.md");
      assert.equal(read.content, "# Memory v2\n");
      assert.equal(read.revision, second.revision);
      decodeWire(WS_METHODS.botHomeFileRead, read);

      const revisions = yield* bots.listMemoryRevisions(bot.botId, { path: "MEMORY.md" });
      assert.deepStrictEqual(
        revisions.map((revision) => revision.revision),
        [1, 2],
      );
      decodeWire(WS_METHODS.botMemoryRevisionsList, { revisions });

      const undone = yield* bots.undoMemoryRevision({
        botId: bot.botId,
        revision: first.revision,
      });
      assert.equal(undone.revertedFromRevision, first.revision);
      assert.equal(undone.content, "# Memory v1\n");
      decodeWire(WS_METHODS.botMemoryRevisionUndo, undone);
      assert.equal((yield* bots.readHomeFile(bot.botId, "MEMORY.md")).content, "# Memory v1\n");
    }),
  ),
);

it.effect("tracks items, comments, waits and the bot's needs-you summary", () =>
  withRuntime(() =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const { bot, homeChat } = yield* bots.createBotBlank({ name: "Items Bot" });

      const item = yield* bots.createItem({
        botId: bot.botId,
        chatId: homeChat.chatId,
        title: "Reproduce the login regression",
        clientRequestId: "item-create-1",
      });
      assert.equal(item.status, "planned");
      assert.equal(item.number, 1);
      decodeWire(WS_METHODS.botItemCreate, { item });

      const waiting = yield* bots.updateItem({
        itemId: item.itemId,
        expectedVersion: item.version,
        status: "needs_you",
      });
      assert.equal(waiting.version, item.version + 1);

      const comment = yield* bots.addItemComment({
        itemId: item.itemId,
        authorKind: "owner",
        body: "Check the token refresh path first.",
      });
      assert.equal(comment.authorKind, "owner");
      decodeWire(WS_METHODS.botItemCommentAdd, { comment });

      const wait = yield* bots.upsertWait({
        botId: bot.botId,
        chatId: homeChat.chatId,
        itemId: item.itemId,
        kind: "decision",
        reason: "Should every user sign in again?",
      });
      decodeWire(WS_METHODS.botWaitUpsert, { wait });

      const now = yield* bots.getBotNow(bot.botId);
      assert.equal(now.needsYou, 2);
      assert.deepStrictEqual(
        now.needs.map((need) => need.kind),
        ["decision", "decision"],
      );

      const resolved = yield* bots.resolveWait({ waitId: wait.waitId, resolution: "Yes." });
      assert.equal(resolved.status, "resolved");
      decodeWire(WS_METHODS.botWaitResolve, { wait: resolved });

      const after = yield* bots.getBotNow(bot.botId);
      assert.equal(after.needsYou, 1);
      assert.deepStrictEqual(
        (yield* bots.listItems(bot.botId)).map((row) => row.status),
        ["needs_you"],
      );
    }),
  ),
);

it.effect("binds, takes over and hands a thread back to the bot", () =>
  withRuntime(() =>
    Effect.gen(function* () {
      const store = yield* ThreadControlStore.ThreadControlStore;
      const threadId = ThreadId.make("thread:bots-ws-test");

      const initial = yield* store.getState(environmentId, threadId);
      assert.equal(initial.state, "user_owned");
      assert.equal(initial.controlVersion, 0);
      decodeWire(WS_METHODS.botThreadControlGet, initial);

      const bound = yield* store.bindToBot(environmentId, threadId, "bot-1", "binding-1", 0);
      assert.equal(bound.state, "bot_managed");
      assert.equal(bound.controlVersion, 1);

      const takenOver = yield* store.takeOverByUser(environmentId, threadId);
      assert.equal(takenOver.state, "user_taken_over");
      assert.equal(takenOver.controlVersion, 2);
      decodeWire(WS_METHODS.botThreadControlTakeOver, takenOver);

      const handedBack = yield* store.handBackToBot(
        environmentId,
        threadId,
        "bot-1",
        "binding-1",
        2,
      );
      assert.equal(handedBack.state, "bot_managed");
      assert.equal(handedBack.controlVersion, 3);
      decodeWire(WS_METHODS.botThreadControlHandBack, handedBack);

      const stale = yield* Effect.exit(
        store.handBackToBot(environmentId, threadId, "bot-1", "binding-1", 2),
      );
      assert.isTrue(Exit.isFailure(stale));
    }),
  ),
);

it.effect(
  "shares one bot database connection across services so transactions roll back atomically",
  () =>
    withRuntime(() =>
      Effect.gen(function* () {
        const database = yield* BotDatabase.BotDatabase;
        const outbox = yield* BotActionOutbox.BotActionOutbox;
        const bots = yield* BotService.BotService;
        const { bot } = yield* bots.createBotBlank({ name: "Atomic Bot" });

        // Every wired service is available from the runtime layer.
        assert.isDefined(yield* BotMcpService.BotMcpService);
        assert.isDefined(yield* BotHandoffService.BotHandoffService);
        assert.isDefined(yield* LocalConnectorHostService.LocalConnectorHostService);
        assert.isDefined(yield* BotGroupService.BotGroupService);
        assert.isDefined(yield* BotPrWatchBridge.BotPrWatchBridge);
        assert.isDefined(yield* BotBackupService.BotBackupService);
        assert.isDefined(yield* BotImportService.BotImportService);

        const baseAction = {
          idempotencyKey: "idem-rollback",
          targetEnvironmentId: environmentId,
          commandType: "thread.send",
          payload: { message: "rolled back" },
          botId: bot.botId,
          botEpoch: bot.activeEpoch,
        } as const;
        const rolledBack = yield* Effect.exit(
          database.transaction(
            Effect.gen(function* () {
              yield* outbox.enqueueWithBusinessEffect(
                { ...baseAction, actionId: "action-rollback" },
                Effect.void,
              );
              return yield* Effect.fail("rollback" as const);
            }),
          ),
        );
        assert.isTrue(Exit.isFailure(rolledBack));
        if (Exit.isFailure(rolledBack)) {
          // A separate connection would fail with SQLITE_BUSY instead of reaching the rollback.
          const failure = Cause.findErrorOption(rolledBack.cause);
          assert.isTrue(Option.isSome(failure));
          assert.equal(Option.getOrUndefined(failure), "rollback");
        }
        assert.isTrue(Option.isNone(yield* outbox.get("action-rollback")));

        yield* database.transaction(
          outbox.enqueueWithBusinessEffect(
            {
              ...baseAction,
              idempotencyKey: "idem-commit",
              actionId: "action-commit",
            },
            Effect.void,
          ),
        );
        const committed = yield* outbox.get("action-commit");
        assert.isTrue(Option.isSome(committed));
      }),
    ),
);

it.effect("builds from ServerConfig into <baseDir>/bots, never the T3 userdata directory", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const config = yield* ServerConfig.ServerConfig;
    const bots = yield* BotService.BotService;

    const { bot } = yield* bots.createBotBlank({ name: "Configured Bot" });
    assert.equal(bot.name, "Configured Bot");

    const botsDir = BotRuntimeLayer.resolveBotsStateDir(config);
    assert.equal(botsDir, path.join(config.baseDir, "bots", "userdata"));
    assert.isFalse(botsDir.startsWith(path.join(config.baseDir, "userdata")));
    assert.isTrue(yield* fs.exists(path.join(botsDir, "bots.sqlite")));
    assert.isFalse(yield* fs.exists(path.join(config.stateDir, "bots.sqlite")));

    yield* BotRuntimeLayer.makeBotStateDirWritable(botsDir);
  }).pipe(
    Effect.provide(
      BotRuntimeLayer.layer.pipe(
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-bots-layer-" })),
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  ),
);

it.effect("exposes every bot RPC once, under the bots prefix", () =>
  Effect.sync(() => {
    const tags = [...BotWsRpcGroup.requests.keys()];
    assert.equal(tags.length, 25);
    assert.equal(new Set(tags).size, tags.length);
    for (const tag of tags) assert.isTrue(tag.startsWith("bots."), tag);
  }),
);

it.effect("reads the kill switch from the environment and keeps bots outside userdata", () =>
  Effect.sync(() => {
    assert.isTrue(BotRuntimeLayer.isBotsDisabled({ CHAOS_BOTS_DISABLED: "1" }));
    assert.isFalse(BotRuntimeLayer.isBotsDisabled({ CHAOS_BOTS_DISABLED: "0" }));
    assert.isFalse(BotRuntimeLayer.isBotsDisabled({}));
    assert.equal(
      BotRuntimeLayer.resolveBotsStateDir({ baseDir: "/home/.t3", stateDir: "/home/.t3/userdata" }),
      "/home/.t3/bots/userdata",
    );
    assert.equal(
      BotRuntimeLayer.resolveBotsStateDir({ baseDir: "/home/.t3", stateDir: "/home/.t3/dev" }),
      "/home/.t3/bots/dev",
    );
  }),
);

it.effect("CHAOS_BOTS_DISABLED=1 opens no bot database and fails cleanly", () =>
  withRuntime(
    (
      stateDir,
    ): Effect.Effect<
      void,
      PlatformError.PlatformError,
      BotRuntimeLayer.BotRuntimeServices | FileSystem.FileSystem | Path.Path
    > =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const bots = yield* BotService.BotService;
        const store = yield* ThreadControlStore.ThreadControlStore;

        const created = yield* Effect.exit(bots.createBotBlank({ name: "Nope" }));
        assert.isTrue(Exit.isFailure(created));

        const control = yield* Effect.exit(store.getState(environmentId, ThreadId.make("t:1")));
        assert.isTrue(Exit.isFailure(control));

        assert.isFalse(yield* fs.exists(path.join(stateDir, "bots.sqlite")));
        assert.isFalse(yield* fs.exists(path.join(stateDir, "home")));
      }),
    { disabled: true },
  ),
);

it.effect("CHAOS_BOTS_DISABLED=1 creates no bot state directory when it does not exist", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectory({ prefix: "t3-bots-disabled-" });
    const stateDir = path.join(root, "bots", "userdata");
    return yield* Effect.gen(function* () {
      assert.isFalse(yield* fs.exists(stateDir));
      yield* Effect.gen(function* () {
        const database = yield* BotDatabase.BotDatabase;
        assert.isFalse(database.enabled);
        const mcp = yield* BotMcpService.BotMcpService;
        assert.isDefined(mcp);
        const bots = yield* BotService.BotService;
        const created = yield* Effect.exit(bots.createBotBlank({ name: "Nope" }));
        assert.isTrue(Exit.isFailure(created));
      }).pipe(
        Effect.provide(
          BotRuntimeLayer.layerWithOptions({ stateDir, disabled: true }).pipe(Layer.orDie),
        ),
      );
      assert.isFalse(yield* fs.exists(path.join(root, "bots")));
      assert.isFalse(yield* fs.exists(stateDir));
      assert.isFalse(yield* fs.exists(path.join(stateDir, "bots.sqlite")));
    }).pipe(Effect.ensuring(fs.remove(root, { recursive: true, force: true }).pipe(Effect.ignore)));
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
