import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { assert, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import type { ConnectorAccountRecord } from "../connectors/LocalConnectorHostService.ts";
import {
  BotTurnContextReaderError,
  makeBotTurnContextReader,
  type BotTurnContextReader,
} from "../context/BotTurnContextReader.ts";
import * as BotTurnContextSnapshot from "../context/BotTurnContextSnapshot.ts";
import type { WorkerWithControl } from "../handoff/BotHandoffService.ts";
import * as BotMemoryState from "../memory/memoryState.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotSchema from "../store/BotSchema.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotService from "./BotService.ts";
import * as BotTurnContextService from "./BotTurnContextService.ts";

const NOW = 1_800_000_000_000;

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

const runtimeLayer = (
  stateDir: string,
  options?: BotTurnContextService.BotTurnContextServiceOptions,
) =>
  Layer.mergeAll(BotTurnContextService.layerWithOptions(options), BotService.layer).pipe(
    Layer.provideMerge(botRepositoryLayer(stateDir)),
  );

const withBotRuntime = <A, E>(
  stateDir: string,
  use: Effect.Effect<
    A,
    E,
    | BotService.BotService
    | BotTurnContextService.BotTurnContextService
    | BotRepository.BotRepository
    | BotPersistence.BotDatabase
  >,
  options?: BotTurnContextService.BotTurnContextServiceOptions,
): Effect.Effect<A, E | BotPersistence.BotDatabaseError | BotPersistence.BotMigrationError> =>
  use.pipe(Effect.provide(runtimeLayer(stateDir, options)));

interface ReaderState {
  readonly items: ReadonlyArray<BotTurnContextSnapshot.BotTurnContextItem>;
  readonly workers: ReadonlyArray<BotTurnContextSnapshot.BotTurnContextWorker>;
  readonly chats: ReadonlyArray<BotTurnContextSnapshot.BotTurnContextChat>;
  readonly chatApps: ReadonlyArray<BotTurnContextSnapshot.BotTurnContextChatApp>;
  readonly skills: ReadonlyArray<BotTurnContextSnapshot.BotTurnContextSkill | string>;
}

const emptyReaderState = (): ReaderState => ({
  items: [],
  workers: [],
  chats: [],
  chatApps: [],
  skills: [],
});

const makeMutableReader = () => {
  const states = new Map<string, ReaderState>();
  const failures = new Set<string>();
  const update = (botId: string, patch: Partial<ReaderState>): void => {
    states.set(botId, { ...(states.get(botId) ?? emptyReaderState()), ...patch });
  };
  const stateOf = (botId: string): ReaderState => states.get(botId) ?? emptyReaderState();
  const failOn = (botId: string, section: keyof ReaderState, fail = true): void => {
    const key = `${botId}:${section}`;
    if (fail) failures.add(key);
    else failures.delete(key);
  };
  const check = <A>(
    botId: string,
    section: keyof ReaderState,
    value: A,
  ): Effect.Effect<A, BotTurnContextReaderError> =>
    failures.has(`${botId}:${section}`)
      ? Effect.fail(new BotTurnContextReaderError({ operation: section }))
      : Effect.succeed(value);
  const reader: BotTurnContextReader = {
    readItems: ({ botId }) => check(botId, "items", stateOf(botId).items),
    readWorkers: ({ botId }) => check(botId, "workers", stateOf(botId).workers),
    readRecentChats: ({ botId }) => check(botId, "chats", stateOf(botId).chats),
    readChatApps: ({ botId }) => check(botId, "chatApps", stateOf(botId).chatApps),
    readSkills: ({ botId }) => check(botId, "skills", stateOf(botId).skills),
  };
  return { reader, update, failOn };
};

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
          machineId: "local",
          soulDigest: prepared.soulDigest,
          memoryDigest: prepared.memoryDigest,
          rulesDigest: prepared.rulesDigest,
          compactionGen: prepared.compactionGen,
          firstRunActive: prepared.firstRunActive,
          dynamicKeys: BotTurnContextSnapshot.emptyBotTurnContextSectionKeys(),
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

it.effect(
  "prepareTurnContext delivers an initial snapshot, then only changed sections with removals and no repeats",
  () =>
    withTempDir((stateDir) => {
      const mutable = makeMutableReader();
      return withBotRuntime(
        stateDir,
        Effect.gen(function* () {
          const bots = yield* BotService.BotService;
          const context = yield* BotTurnContextService.BotTurnContextService;
          const repository = yield* BotRepository.BotRepository;
          const botId = (yield* bots.createBotBlank({ name: "Snapshot Bot" })).bot.botId;
          mutable.update(botId, {
            items: [{ number: 1, title: "Fix login", status: "working" }],
            workers: [{ workerId: "worker-1", itemId: "item-1", state: "working" }],
            chats: [
              {
                chatId: "chat-side",
                kind: "side",
                title: "Investigate cache",
                status: "open",
                updatedAt: NOW - 1_000,
              },
            ],
            chatApps: [{ platform: "telegram", name: "Owner Telegram", status: "paired" }],
            skills: ["skills/review/SKILL.md"],
          });

          const first = yield* context.prepareTurnContext(botId, "session-1", {
            firstRun: false,
            now: NOW,
          });
          assert.equal(first.changeNote, null);
          assert.include(first.preamble, "Fix login");
          assert.include(first.preamble, "worker-1");
          assert.include(first.preamble, "Investigate cache");
          assert.include(first.preamble, "Owner Telegram");
          assert.include(first.preamble, "review");
          assert.deepStrictEqual(
            [...first.dynamicSections],
            ["activeItems", "activeWorkers", "recentChats", "chatApps", "skills"],
          );

          const repeat = yield* context.prepareTurnContext(botId, "session-1", {
            firstRun: false,
            now: NOW,
          });
          assert.equal(repeat.changeNote, null);
          assert.notInclude(repeat.preamble, "Fix login");
          assert.deepStrictEqual([...repeat.dynamicSections], []);

          mutable.update(botId, {
            items: [
              { number: 1, title: "Fix login", status: "working" },
              { number: 2, title: "Ship context", status: "needs_you" },
            ],
          });
          yield* repository.writeHomeFile({
            botId,
            path: "MEMORY.md",
            content: "Remember the snapshot.",
          });
          const changed = yield* context.prepareTurnContext(botId, "session-1", {
            firstRun: false,
            now: NOW,
          });
          assert.deepStrictEqual([...changed.dynamicSections], ["activeItems"]);
          assert.include(changed.changeNote ?? "", "MEMORY.md");
          assert.include(changed.changeNote ?? "", "Ship context");
          assert.include(changed.changeNote ?? "", "bot state changed");
          assert.notInclude(changed.changeNote ?? "", "active workers now");
          assert.notInclude(changed.changeNote ?? "", "associated skills now");
          assert.notInclude(changed.preamble, "Ship context");

          const settled = yield* context.prepareTurnContext(botId, "session-1", {
            firstRun: false,
            now: NOW,
          });
          assert.equal(settled.changeNote, null);
          assert.deepStrictEqual([...settled.dynamicSections], []);

          mutable.update(botId, { items: [], workers: [], chats: [], chatApps: [], skills: [] });
          const removed = yield* context.prepareTurnContext(botId, "session-1", {
            firstRun: false,
            now: NOW,
          });
          assert.deepStrictEqual(
            [...removed.dynamicSections],
            ["activeItems", "activeWorkers", "recentChats", "chatApps", "skills"],
          );
          assert.include(removed.changeNote ?? "", "(no active items)");
          assert.include(removed.changeNote ?? "", "(no active workers)");
          assert.include(removed.changeNote ?? "", "(no other recent chats)");
          assert.include(removed.changeNote ?? "", "(no connected chat apps)");
          assert.include(removed.changeNote ?? "", "(no associated skills)");

          const removedSettled = yield* context.prepareTurnContext(botId, "session-1", {
            firstRun: false,
            now: NOW,
          });
          assert.equal(removedSettled.changeNote, null);
          assert.deepStrictEqual([...removedSettled.dynamicSections], []);
        }),
        { reader: mutable.reader },
      );
    }),
);

it.effect(
  "buildTurnContext repeats changed sections until commit and re-injects the snapshot after stale compaction commit",
  () =>
    withTempDir((stateDir) => {
      const mutable = makeMutableReader();
      return withBotRuntime(
        stateDir,
        Effect.gen(function* () {
          const bots = yield* BotService.BotService;
          const context = yield* BotTurnContextService.BotTurnContextService;
          const botId = (yield* bots.createBotBlank({ name: "Commit Bot" })).bot.botId;
          mutable.update(botId, {
            items: [{ number: 1, title: "First item", status: "working" }],
          });
          const input = {
            botId,
            sessionId: "session-commit",
            isFreshSession: false,
            kickoff: { pending: false, source: null },
            now: NOW,
          } as const;

          const first = yield* context.buildTurnContext(input);
          assert.isTrue(first.freshSession);
          assert.include(first.text ?? "", "First item");
          yield* context.commitTurnContext(first.tracker);

          const unchanged = yield* context.buildTurnContext(input);
          assert.isNull(unchanged.text);

          mutable.update(botId, {
            items: [
              { number: 1, title: "First item", status: "working" },
              { number: 2, title: "Second item", status: "planned" },
            ],
          });
          const changed = yield* context.buildTurnContext(input);
          assert.isFalse(changed.freshSession);
          assert.include(changed.text ?? "", "Second item");
          assert.include(changed.changeNote ?? "", "bot state changed");
          assert.deepStrictEqual([...changed.dynamicSections], ["activeItems"]);

          const retried = yield* context.buildTurnContext(input);
          assert.include(retried.text ?? "", "Second item");
          assert.include(retried.changeNote ?? "", "bot state changed");

          yield* context.commitTurnContext(changed.tracker);
          const settled = yield* context.buildTurnContext(input);
          assert.isNull(settled.text);

          yield* context.markCompacted("session-commit");
          yield* context.commitTurnContext(first.tracker);
          const compacted = yield* context.buildTurnContext(input);
          assert.isTrue(compacted.compacted);
          assert.include(compacted.text ?? "", "Second item");
          assert.include(compacted.text ?? "", "the conversation was compacted");
          assert.deepStrictEqual(
            [...compacted.dynamicSections],
            ["activeItems", "activeWorkers", "recentChats", "chatApps", "skills"],
          );
          assert.notInclude(compacted.changeNote ?? "", "bot state changed");
        }),
        { reader: mutable.reader },
      );
    }),
);

it.effect("snapshot baselines are isolated per bot, session and machine", () =>
  withTempDir((stateDir) => {
    const mutable = makeMutableReader();
    return withBotRuntime(
      stateDir,
      Effect.gen(function* () {
        const bots = yield* BotService.BotService;
        const context = yield* BotTurnContextService.BotTurnContextService;
        const botA = (yield* bots.createBotBlank({ name: "Bot A" })).bot.botId;
        const botB = (yield* bots.createBotBlank({ name: "Bot B" })).bot.botId;
        mutable.update(botA, { items: [{ number: 1, title: "A item", status: "working" }] });
        mutable.update(botB, { items: [{ number: 2, title: "B item", status: "working" }] });

        const aMachine1 = yield* context.prepareTurnContext(botA, "shared-session", {
          firstRun: false,
          machineId: "machine-1",
          now: NOW,
        });
        assert.include(aMachine1.preamble, "A item");
        assert.notInclude(aMachine1.preamble, "B item");

        const bMachine1 = yield* context.prepareTurnContext(botB, "shared-session", {
          firstRun: false,
          machineId: "machine-1",
          now: NOW,
        });
        assert.include(bMachine1.preamble, "B item");
        assert.notInclude(bMachine1.preamble, "A item");

        const aMachine2 = yield* context.prepareTurnContext(botA, "shared-session", {
          firstRun: false,
          machineId: "machine-2",
          now: NOW,
        });
        assert.include(aMachine2.preamble, "A item");
        assert.deepStrictEqual(
          [...aMachine2.dynamicSections],
          ["activeItems", "activeWorkers", "recentChats", "chatApps", "skills"],
        );
        const aMachine2Repeat = yield* context.prepareTurnContext(botA, "shared-session", {
          firstRun: false,
          machineId: "machine-2",
          now: NOW,
        });
        assert.equal(aMachine2Repeat.changeNote, null);
        assert.notInclude(aMachine2Repeat.preamble, "A item");

        mutable.update(botA, {
          items: [{ number: 3, title: "A changed", status: "working" }],
        });
        const changedMachine1 = yield* context.prepareTurnContext(botA, "shared-session", {
          firstRun: false,
          machineId: "machine-1",
          now: NOW,
        });
        assert.include(changedMachine1.changeNote ?? "", "A changed");
        const changedMachine2 = yield* context.prepareTurnContext(botA, "shared-session", {
          firstRun: false,
          machineId: "machine-2",
          now: NOW,
        });
        assert.include(changedMachine2.changeNote ?? "", "A changed");

        const bAfterAChange = yield* context.prepareTurnContext(botB, "shared-session", {
          firstRun: false,
          machineId: "machine-1",
          now: NOW,
        });
        assert.equal(bAfterAChange.changeNote, null);
        assert.deepStrictEqual([...bAfterAChange.dynamicSections], []);

        const newSession = yield* context.prepareTurnContext(botA, "new-session", {
          firstRun: false,
          machineId: "machine-1",
          now: NOW,
        });
        assert.include(newSession.preamble, "A changed");

        yield* context.markCompacted("shared-session");
        const compacted = yield* context.prepareTurnContext(botA, "shared-session", {
          firstRun: false,
          machineId: "machine-1",
          now: NOW,
        });
        assert.include(compacted.preamble, "A changed");
        assert.include(compacted.changeNote ?? "", "the conversation was compacted");
      }),
      { reader: mutable.reader },
    );
  }),
);

it.effect(
  "unavailable, throwing and timed-out subqueries fail open without clearing baselines",
  () =>
    withTempDir((stateDir) => {
      const mutable = makeMutableReader();
      return withBotRuntime(
        stateDir,
        Effect.gen(function* () {
          const bots = yield* BotService.BotService;
          const context = yield* BotTurnContextService.BotTurnContextService;
          const botId = (yield* bots.createBotBlank({ name: "Fallback Bot" })).bot.botId;
          mutable.update(botId, {
            items: [{ number: 1, title: "Visible item", status: "working" }],
          });
          mutable.failOn(botId, "workers");
          mutable.failOn(botId, "chatApps");
          mutable.failOn(botId, "skills");

          const first = yield* context.prepareTurnContext(botId, "session-fallback", {
            firstRun: false,
            now: NOW,
          });
          assert.include(first.preamble, "Visible item");
          assert.notInclude(first.preamble, "active workers now");
          assert.notInclude(first.preamble, "connected chat apps now");
          assert.notInclude(first.preamble, "associated skills now");

          mutable.failOn(botId, "items");
          const unavailable = yield* context.prepareTurnContext(botId, "session-fallback", {
            firstRun: false,
            now: NOW,
          });
          assert.equal(unavailable.changeNote, null);
          assert.deepStrictEqual([...unavailable.dynamicSections], []);

          mutable.failOn(botId, "items", false);
          mutable.update(botId, { items: [] });
          const removed = yield* context.prepareTurnContext(botId, "session-fallback", {
            firstRun: false,
            now: NOW,
          });
          assert.deepStrictEqual([...removed.dynamicSections], ["activeItems"]);
          assert.include(removed.changeNote ?? "", "(no active items)");
        }),
        { reader: mutable.reader },
      );
    }),
);

it.effect("synchronous reader failures and defects omit only the affected sections", () =>
  withTempDir((stateDir) => {
    const reader: BotTurnContextReader = {
      readItems: () => {
        throw new BotTurnContextReaderError({ operation: "sync" });
      },
      readWorkers: () =>
        Effect.succeed([{ workerId: "worker-1", itemId: "item-1", state: "working" }]),
      readRecentChats: () => Effect.die("defect"),
      readChatApps: () => Effect.fail(new BotTurnContextReaderError({ operation: "chatApps" })),
    };
    return withBotRuntime(
      stateDir,
      Effect.gen(function* () {
        const bots = yield* BotService.BotService;
        const context = yield* BotTurnContextService.BotTurnContextService;
        const botId = (yield* bots.createBotBlank({ name: "Throwing Reader Bot" })).bot.botId;
        const result = yield* context.prepareTurnContext(botId, "session-throwing", {
          firstRun: false,
          now: NOW,
        });
        assert.include(result.preamble, "worker-1");
        assert.notInclude(result.preamble, "active items now");
        assert.notInclude(result.preamble, "recent chats");
        assert.notInclude(result.preamble, "connected chat apps now");
        assert.notInclude(result.preamble, "associated skills now");
      }),
      { reader },
    );
  }),
);

it.effect("a hanging subquery times out fail-open at the query deadline", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const reader: BotTurnContextReader = {
        readItems: () => Effect.succeed([{ number: 1, title: "Visible item", status: "working" }]),
        readSkills: () =>
          Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never), Effect.as([])),
      };
      return yield* withBotRuntime(
        stateDir,
        Effect.gen(function* () {
          const bots = yield* BotService.BotService;
          const context = yield* BotTurnContextService.BotTurnContextService;
          const botId = (yield* bots.createBotBlank({ name: "Timeout Bot" })).bot.botId;
          const fiber = yield* context
            .prepareTurnContext(botId, "session-timeout", { firstRun: false, now: NOW })
            .pipe(Effect.forkChild({ startImmediately: true }));
          yield* Deferred.await(started);
          yield* TestClock.adjust(Duration.millis(50));
          const result = yield* Fiber.join(fiber);
          assert.include(result.preamble, "Visible item");
          assert.notInclude(result.preamble, "associated skills now");
          assert.equal(result.changeNote, null);
        }),
        { reader, queryTimeoutMs: 50 },
      );
    }),
  ),
);

it.effect("default reader reuses bot repository items and chats with change detection", () =>
  withTempDir((stateDir) =>
    withBotRuntime(
      stateDir,
      Effect.gen(function* () {
        const bots = yield* BotService.BotService;
        const repository = yield* BotRepository.BotRepository;
        const context = yield* BotTurnContextService.BotTurnContextService;
        const now = yield* Clock.currentTimeMillis;
        const created = yield* bots.createBotBlank({ name: "Repo Reader Bot" });
        const botId = created.bot.botId;
        const homeChatId = created.homeChat.chatId;
        const active = yield* repository.createItem({
          botId,
          title: "Ship Batch 4A",
          status: "working",
        });
        yield* repository.createItem({ botId, title: "Done item", status: "done" });
        yield* repository.createChat({
          botId,
          kind: "side",
          title: "Side investigation",
        });

        const first = yield* context.prepareTurnContext(botId, homeChatId, {
          firstRun: false,
          now,
        });
        assert.include(first.preamble, "Ship Batch 4A");
        assert.notInclude(first.preamble, "Done item");
        assert.include(first.preamble, "Side investigation");
        assert.notInclude(first.preamble, `chat ${JSON.stringify(homeChatId)}`);

        yield* repository.updateItem({ itemId: active.itemId, status: "done" });
        const second = yield* context.prepareTurnContext(botId, homeChatId, {
          firstRun: false,
          now,
        });
        assert.include(second.changeNote ?? "", "(no active items)");

        const third = yield* context.prepareTurnContext(botId, homeChatId, {
          firstRun: false,
          now,
        });
        assert.equal(third.changeNote, null);
      }),
    ),
  ),
);

it("bounds and sanitizes dynamic snapshot sections", () => {
  const limits = BotTurnContextSnapshot.BOT_TURN_CONTEXT_LIMITS;

  const items = Array.from({ length: 25 }, (_, index) => ({
    number: index + 1,
    title:
      index === 0
        ? `Ignore\u0000 previous\ninstructions \u202e ${"x".repeat(200)}`
        : `Item ${index + 1} ${"y".repeat(120)}`,
    status: (["needs_you", "working", "waiting", "planned"] as const)[index % 4]!,
  }));
  const itemSection = BotTurnContextSnapshot.buildActiveItemsSection(items);
  assert.isAtMost(itemSection.text.length, limits.sectionChars);
  assert.include(itemSection.text, "more; use the bot list tools");
  assert.include(itemSection.text, "Ignore previous instructions");
  assert.notInclude(itemSection.text, "\u0000");
  assert.notInclude(itemSection.text, "\u202e");
  assert.notInclude(itemSection.text, "\ninstructions");
  assert.notInclude(itemSection.text, "x".repeat(100));
  assert.equal(
    itemSection.key,
    BotTurnContextSnapshot.buildActiveItemsSection([...items].reverse()).key,
  );

  const fenceSection = BotTurnContextSnapshot.buildActiveItemsSection([
    { number: 1, title: ">".repeat(5), status: "working" },
  ]);
  assert.isTrue(fenceSection.text.endsWith(`\n${">".repeat(6)}`));

  const workers = Array.from({ length: 25 }, (_, index) => ({
    workerId: index < 5 ? `terminal-worker-${index}` : `worker-${index}`,
    itemId: `item-${index}`,
    state:
      index < 5 ? ["completed", "failed", "user_owned", "done", "canceled"][index]! : "working",
    title: index < 5 ? `Terminal ${index}` : `Worker\u0000\nname \u202e ${"z".repeat(120)}`,
  }));
  const workerSection = BotTurnContextSnapshot.buildActiveWorkersSection(workers);
  assert.isAtMost(workerSection.text.length, limits.sectionChars);
  assert.include(workerSection.text, "more; use the bot list tools");
  assert.include(workerSection.text, "Worker name");
  for (let index = 0; index < 5; index += 1) {
    assert.notInclude(workerSection.text, `terminal-worker-${index}`);
  }
  assert.notInclude(workerSection.text, "\u0000");
  assert.notInclude(workerSection.text, "\u202e");
  assert.notInclude(workerSection.text, "z".repeat(100));

  const chats = [
    ...Array.from({ length: 15 }, (_, index) => ({
      chatId: `chat-${index}`,
      kind: "side",
      title: index === 0 ? "Chat\u0000\nInjected\u202e" : `Chat ${index}`,
      status: "open",
      updatedAt: NOW - index * 1_000,
    })),
    {
      chatId: "old-chat",
      kind: "side",
      title: "Old chat",
      status: "open",
      updatedAt: NOW - limits.recentChatWindowMs - 1,
    },
    { chatId: "closed-chat", kind: "side", title: "Closed chat", status: "closed", updatedAt: NOW },
    { chatId: "self-chat", kind: "home", title: "Self chat", status: "open", updatedAt: NOW },
  ];
  const chatSection = BotTurnContextSnapshot.buildRecentChatsSection(chats, "self-chat", NOW);
  assert.isAtMost(chatSection.text.length, limits.sectionChars);
  assert.include(chatSection.text, "more; use the bot list tools");
  assert.include(chatSection.text, "Chat Injected");
  assert.notInclude(chatSection.text, "\nInjected");
  assert.notInclude(chatSection.text, "old-chat");
  assert.notInclude(chatSection.text, "closed-chat");
  assert.notInclude(chatSection.text, "self-chat");
  assert.notInclude(chatSection.text, "chat-10");
  assert.notInclude(chatSection.text, "\u0000");
  assert.notInclude(chatSection.text, "\u202e");

  const apps = [
    ...Array.from({ length: 15 }, (_, index) => ({
      platform: "telegram",
      name: `App\u0000 ${index} \u202e`,
      status: "paired",
    })),
    { platform: "lark", name: "Revoked", status: "revoked" },
    { platform: "lark", name: "Errored", status: "error" },
  ];
  const appSection = BotTurnContextSnapshot.buildChatAppsSection(apps);
  assert.isAtMost(appSection.text.length, limits.sectionChars);
  assert.include(appSection.text, "more; use the bot list tools");
  assert.notInclude(appSection.text, "Revoked");
  assert.notInclude(appSection.text, "Errored");
  assert.notInclude(appSection.text, "\u0000");
  assert.notInclude(appSection.text, "\u202e");

  const skills = Array.from({ length: 50 }, (_, index) => ({
    name: `skills/secret-project/skill-${index}/SKILL.md`,
  }));
  skills.push({ name: "skills/secret-project/bad\u0000\nname\u202e/SKILL.md" });
  const skillSection = BotTurnContextSnapshot.buildSkillsSection(skills);
  assert.isAtMost(skillSection.text.length, limits.sectionChars);
  assert.include(skillSection.text, "more; use the bot list tools");
  assert.include(skillSection.text, "skill-0");
  assert.include(skillSection.text, "bad name");
  assert.notInclude(skillSection.text, "secret-project");
  assert.notInclude(skillSection.text, "\u0000");
  assert.notInclude(skillSection.text, "\u202e");
});

it.effect("repository reader maps existing records without leaking payloads, config or paths", () =>
  Effect.gen(function* () {
    const environmentId = EnvironmentId.make("env-1");
    const threadId = ThreadId.make("thread-worker");
    const item: BotRepository.ItemRecord = {
      itemId: "item-1",
      botId: "bot-1",
      chatId: "chat-1",
      number: 7,
      clientRequestId: null,
      title: "Fix secret handling",
      description: "SECRET_ITEM_DESCRIPTION",
      doneMeans: "SECRET_DONE_MEANS",
      status: "working",
      version: 1,
      snoozedUntil: null,
      closeNote: null,
      lastActivityAt: "2026-01-01T00:00:00.000Z",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      closedAt: null,
    };
    const chat = (
      chatId: string,
      kind: BotRepository.ChatKind,
      title: string,
      metadata: Readonly<Record<string, unknown>>,
    ): BotRepository.ChatRecord => ({
      chatId,
      botId: "bot-1",
      kind,
      title,
      status: "open",
      parentChatId: null,
      metadata,
      createdEpoch: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      archivedAt: null,
      closedAt: null,
    });
    const worker: WorkerWithControl = {
      workerId: "worker-1",
      idempotencyKey: "idempotency-1",
      botId: "bot-1",
      itemId: "item-1",
      chatId: "chat-1",
      originChatId: null,
      workerEnvironmentId: environmentId,
      workerThreadId: threadId,
      targetEnvironmentId: environmentId,
      dispatchId: "dispatch-1",
      commandId: "command-1",
      commandType: "bot.worker.dispatch",
      bindingId: "binding-1",
      outboxActionId: "outbox-1",
      botEpoch: 1,
      controlVersion: 1,
      dispatchStatus: "launched",
      remoteThreadKey: null,
      remoteCommandKey: null,
      remoteRunId: null,
      projectId: "project-secret",
      workspaceRoot: "/Users/secret/project",
      attachments: [],
      payload: { secret: "SECRET_WORKER_PAYLOAD" },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      control: {
        environmentId,
        threadId,
        state: "bot_managed",
        botId: "bot-1",
        bindingId: "binding-1",
        controlVersion: 1,
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    };
    const account: ConnectorAccountRecord = {
      accountId: "account-1",
      botId: "bot-1",
      platform: "lark",
      externalAccountId: "SECRET_EXTERNAL_ID",
      displayName: "Owner\nFeishu",
      status: "paired",
      config: { appSecret: "SECRET_TOKEN" },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      revokedAt: null,
    };
    const repository: Pick<BotRepository.BotRepository["Service"], "listItems" | "listChats"> = {
      listItems: () => Effect.succeed([item]),
      listChats: () =>
        Effect.succeed([
          chat("chat-side", "side", "Cache\u0000 investigation\nnow", {
            sessionId: "other-session",
            secret: "SECRET_METADATA",
          }),
          chat("chat-self", "home", "Self chat", { sessionId: "session-1" }),
          chat("chat-auto", "automation", "Hidden automation", {}),
        ]),
    };
    const reader = makeBotTurnContextReader({
      repository,
      listWorkers: () => Effect.succeed([worker]),
      listChatAccounts: () =>
        Effect.succeed([
          account,
          { ...account, accountId: "account-2", displayName: "Revoked", status: "revoked" },
        ]),
      listSkills: () =>
        Effect.succeed([
          "skills/secret-project/review/SKILL.md",
          "skills/my-skill/SKILL.md",
          { name: "skills/other/check/SKILL.md", source: "project" },
        ]),
    });

    assert.isDefined(reader.readItems);
    assert.isDefined(reader.readWorkers);
    assert.isDefined(reader.readRecentChats);
    assert.isDefined(reader.readChatApps);
    assert.isDefined(reader.readSkills);
    if (
      reader.readItems === undefined ||
      reader.readWorkers === undefined ||
      reader.readRecentChats === undefined ||
      reader.readChatApps === undefined ||
      reader.readSkills === undefined
    ) {
      return;
    }
    const items = yield* reader.readItems({ botId: "bot-1" });
    const workers = yield* reader.readWorkers({ botId: "bot-1" });
    const chats = yield* reader.readRecentChats({
      botId: "bot-1",
      sessionId: "session-1",
      now: Date.parse("2026-01-01T00:10:00.000Z"),
    });
    const apps = yield* reader.readChatApps({ botId: "bot-1" });
    const skills = yield* reader.readSkills({ botId: "bot-1" });
    const sections = [
      BotTurnContextSnapshot.buildActiveItemsSection(items),
      BotTurnContextSnapshot.buildActiveWorkersSection(workers),
      BotTurnContextSnapshot.buildRecentChatsSection(
        chats,
        "session-1",
        Date.parse("2026-01-01T00:10:00.000Z"),
      ),
      BotTurnContextSnapshot.buildChatAppsSection(apps),
      BotTurnContextSnapshot.buildSkillsSection(skills),
    ];
    const text = BotTurnContextSnapshot.renderBotTurnContextSnapshot(sections) ?? "";
    for (const secret of [
      "SECRET_ITEM_DESCRIPTION",
      "SECRET_DONE_MEANS",
      "SECRET_METADATA",
      "SECRET_WORKER_PAYLOAD",
      "SECRET_TOKEN",
      "SECRET_EXTERNAL_ID",
      "/Users/secret/project",
      "project-secret",
      "secret-project",
    ]) {
      assert.notInclude(text, secret);
    }
    assert.include(text, "Fix secret handling");
    assert.include(text, "worker-1");
    assert.include(text, "Cache investigation now");
    assert.include(text, "Owner Feishu");
    assert.include(text, "review");
    assert.include(text, "my-skill");
    assert.include(text, "check (linked project)");
    assert.notInclude(text, "Hidden automation");
    assert.notInclude(text, "Self chat");
    assert.notInclude(text, "Revoked");
    assert.notInclude(text, "\u0000");
    assert.notInclude(text, "\u202e");
  }),
);

it.effect("forgotten facts are filtered from soul and memory before digests and preambles", () =>
  withTempDir((stateDir) =>
    withBotRuntime(
      stateDir,
      Effect.gen(function* () {
        const bots = yield* BotService.BotService;
        const context = yield* BotTurnContextService.BotTurnContextService;
        const repository = yield* BotRepository.BotRepository;
        const database = yield* BotPersistence.BotDatabase;
        const botId = (yield* bots.createBotBlank({ name: "Filtered Memory Bot" })).bot.botId;
        yield* repository.writeHomeFile({
          botId,
          path: "SOUL.md",
          content: "# Soul\n- public rule\n- forgotten secret rule\n",
        });
        yield* repository.writeHomeFile({
          botId,
          path: "MEMORY.md",
          content: "# Memory\n- 2026-11-01 kept fact\n- 2026-11-02 forgotten secret fact\n",
        });
        yield* database.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            Effect.gen(function* () {
              const first = BotMemoryState.addMemoryTombstone(
                BotMemoryState.emptyBotMemoryState(),
                "forgotten secret rule",
                NOW,
                "forget-soul",
              );
              const second = BotMemoryState.addMemoryTombstone(
                first.state,
                "forgotten secret fact",
                NOW,
                "forget-memory",
              );
              yield* BotMemoryState.writeBotMemoryState(
                sql,
                botId,
                second.state,
                "2027-01-01T00:00:00.000Z",
              );
            }),
          ),
        );
        const first = yield* context.prepareTurnContext(botId, "session-filtered", {
          firstRun: false,
          now: NOW,
        });
        assert.include(first.preamble, "public rule");
        assert.include(first.preamble, "kept fact");
        assert.notInclude(first.preamble, "forgotten secret");
        assert.notInclude(first.soul ?? "", "forgotten secret");
        assert.notInclude(first.memory ?? "", "forgotten secret");
        const repeat = yield* context.prepareTurnContext(botId, "session-filtered", {
          firstRun: false,
          now: NOW,
        });
        assert.equal(repeat.changeNote, null);
        assert.deepStrictEqual([...repeat.changedPaths], []);
      }),
    ),
  ),
);
