import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import type * as PlatformError from "effect/PlatformError";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import type * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as Scheduler from "../../scheduling/Scheduler.ts";
import * as BotMcpService from "../mcp/BotMcpService.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotSchema from "../store/BotSchema.ts";
import * as BotAutomationService from "./BotAutomationService.ts";
import { formatAutomationTurnPrompt } from "./botAutomationPrompt.ts";

const at = (iso: string): number => DateTime.toEpochMillis(DateTime.makeUnsafe(iso));
const DUE = at("2027-01-01T09:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const DTSTART = DUE - DAY;
const ENVIRONMENT_ID = EnvironmentId.make("env-bot-observation");
const PROVIDER_INSTANCE_ID = ProviderInstanceId.make("codex");
const isBotAutomationDispatchError = Schema.is(BotAutomationService.BotAutomationDispatchError);

type DispatchHandler = NonNullable<BotAutomationService.BotAutomationServiceOptions["dispatch"]>;
type DispatchInput = Parameters<DispatchHandler>[0];
type TestHandler = (
  input: DispatchInput,
) => Effect.Effect<void, OrchestratorMcpFailure | BotAutomationService.BotAutomationServiceError>;
type SeedError =
  | BotRepository.BotRepositoryError
  | BotPersistence.BotDatabaseError
  | BotPersistence.BotDatabaseDisabledError
  | BotMcpService.BotSessionBindingValidationError
  | SqlError.SqlError;

interface Seed {
  readonly botId: string;
  readonly chatId: string;
  readonly scope: McpInvocationContext.McpInvocationScope;
}

interface World {
  readonly database: BotPersistence.BotDatabase["Service"];
  readonly repository: BotRepository.BotRepository["Service"];
  readonly automations: BotAutomationService.BotAutomationService["Service"];
  readonly mcp: BotMcpService.BotMcpService["Service"];
  readonly setHandler: (handler: TestHandler | undefined) => Effect.Effect<void>;
  readonly seedBot: (name: string, botId?: string) => Effect.Effect<Seed, SeedError>;
}

const botThreadId = (botId: string): ThreadId => ThreadId.make(`thread:bot-${botId}`);
const botProviderSessionId = (botId: string): string => `provider-session:${botId}`;

const makeBotScope = (botId: string): McpInvocationContext.McpInvocationScope => {
  const threadId = botThreadId(botId);
  const providerSessionId = botProviderSessionId(botId);
  return {
    environmentId: ENVIRONMENT_ID,
    requestNamespace: providerSessionId,
    thread: { threadId, providerSessionId, providerInstanceId: PROVIDER_INSTANCE_ID },
    client: undefined,
    capabilities: new Set(["orchestration"]),
    issuedAt: 0,
  };
};

const makeWorldLayer = (stateDir: string, handlerRef: Ref.Ref<TestHandler | undefined>) => {
  const database = BotPersistence.layerBotDatabase(stateDir, BotSchema.BOT_FULL_MIGRATIONS).pipe(
    Layer.provide(NodeServices.layer),
  );
  const repository = BotRepository.layer.pipe(Layer.provideMerge(database));
  const scheduler = Layer.succeed(
    Scheduler.Scheduler,
    Scheduler.Scheduler.of({ register: () => Effect.void }),
  );
  const automations = BotAutomationService.layerWithOptions({
    dispatch: (input) =>
      Effect.flatMap(Ref.get(handlerRef), (handler) => {
        if (handler === undefined) return Effect.void;
        return handler(input).pipe(
          Effect.mapError((error) =>
            isBotAutomationDispatchError(error)
              ? error
              : new BotAutomationService.BotAutomationDispatchError({
                  reason:
                    "message" in error &&
                    typeof error.message === "string" &&
                    error.message.length > 0
                      ? error.message
                      : String(error),
                }),
          ),
        );
      }),
  }).pipe(Layer.provideMerge(Layer.merge(repository, scheduler)));
  return BotMcpService.layer.pipe(Layer.provideMerge(automations));
};

const withWorld = <A, E>(
  stateDir: string,
  use: (world: World) => Effect.Effect<A, E>,
): Effect.Effect<
  A,
  E | BotPersistence.BotDatabaseError | BotPersistence.BotMigrationError,
  Scope.Scope
> =>
  Effect.gen(function* () {
    const handlerRef = yield* Ref.make<TestHandler | undefined>(undefined);
    return yield* Effect.gen(function* () {
      const database = yield* BotPersistence.BotDatabase;
      const repository = yield* BotRepository.BotRepository;
      const automations = yield* BotAutomationService.BotAutomationService;
      const mcp = yield* BotMcpService.BotMcpService;
      const world: World = {
        database,
        repository,
        automations,
        mcp,
        setHandler: (handler) => Ref.set(handlerRef, handler),
        seedBot: (name, botId) =>
          Effect.gen(function* () {
            const bot = yield* repository.createBot({
              name,
              ...(botId === undefined ? {} : { botId }),
            });
            const home = yield* repository.getHomeChat(bot.botId);
            const threadId = botThreadId(bot.botId);
            const providerSessionId = botProviderSessionId(bot.botId);
            const bindingId = `chat:${home.chatId}:g1`;
            yield* database.transaction(
              Effect.flatMap(SqlClient.SqlClient, (sql) =>
                Effect.gen(function* () {
                  yield* sql`
                    INSERT INTO chat_bindings (
                      chat_id, generation, bot_id, environment_id, thread_id, status, operation_id,
                      is_current, failure_json, created_at, updated_at
                    ) VALUES (
                      ${home.chatId}, 1, ${bot.botId}, ${String(ENVIRONMENT_ID)},
                      ${String(threadId)}, 'ready', NULL, 1, NULL,
                      '2027-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z'
                    )
                  `;
                  yield* BotMcpService.issueBotSessionBindingWithSql(sql, {
                    botId: bot.botId,
                    environmentId: ENVIRONMENT_ID,
                    threadId,
                    providerInstanceId: PROVIDER_INSTANCE_ID,
                    providerSessionId,
                    bindingId,
                    botEpoch: bot.activeEpoch,
                    roleKind: "conversation",
                    controlVersion: 0,
                  });
                }),
              ),
            );
            return { botId: bot.botId, chatId: home.chatId, scope: makeBotScope(bot.botId) };
          }),
      };
      return yield* use(world);
    }).pipe(Effect.provide(makeWorldLayer(stateDir, handlerRef)));
  });

const withTempDir = <A, E, R>(
  use: (stateDir: string) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E | PlatformError.PlatformError, R> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bot-observation-" });
    return yield* use(stateDir).pipe(
      Effect.ensuring(fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore)),
    );
  }).pipe(Effect.provide(NodeServices.layer));

interface ObservationState {
  readonly knownThreadIds: ReadonlyArray<string>;
  readonly cursors: Readonly<Record<string, number>>;
  readonly sourceLinks: Readonly<Record<string, string>>;
  readonly reportedBlockers: Readonly<Record<string, string>>;
}

const emptyObservationState = (): ObservationState => ({
  knownThreadIds: [],
  cursors: {},
  sourceLinks: {},
  reportedBlockers: {},
});

const parseObservationState = (description: string | null): ObservationState => {
  if (description === null || description.trim().length === 0) {
    return emptyObservationState();
  }
  const parsed = JSON.parse(description) as Partial<ObservationState>;
  return {
    knownThreadIds: Array.isArray(parsed.knownThreadIds) ? parsed.knownThreadIds : [],
    cursors: parsed.cursors ?? {},
    sourceLinks: parsed.sourceLinks ?? {},
    reportedBlockers: parsed.reportedBlockers ?? {},
  };
};

interface ObservationItem {
  readonly itemId: string;
  readonly version: number;
  readonly description: string | null;
}

const readObservationItem = (
  world: World,
  scope: McpInvocationContext.McpInvocationScope,
  itemId: string,
) =>
  Effect.gen(function* () {
    const listed = yield* world.mcp.listItems(scope, {});
    const item = listed.items.find((candidate) => candidate.itemId === itemId);
    if (item === undefined) {
      return yield* Effect.die(`Observation item ${itemId} was not found.`);
    }
    return {
      itemId: item.itemId,
      version: item.version,
      description: item.description,
    } satisfies ObservationItem;
  });

const saveObservationState = (
  world: World,
  scope: McpInvocationContext.McpInvocationScope,
  itemId: string,
  state: ObservationState,
) =>
  Effect.gen(function* () {
    const item = yield* readObservationItem(world, scope, itemId);
    yield* world.mcp.updateItem(scope, {
      itemId,
      expectedVersion: item.version,
      description: JSON.stringify(state),
    });
  });

const createObservationItem = (
  world: World,
  scope: McpInvocationContext.McpInvocationScope,
  input: { readonly itemId: string; readonly title: string; readonly state?: ObservationState },
) =>
  world.mcp.createItem(scope, {
    clientRequestId: `create:${input.itemId}`,
    itemId: input.itemId,
    title: input.title,
    description: JSON.stringify(input.state ?? emptyObservationState()),
    doneMeans: "Report changes once; pause when done.",
  });

const createObservationAutomation = (
  world: World,
  scope: McpInvocationContext.McpInvocationScope,
  input: {
    readonly automationId: string;
    readonly name: string;
    readonly prompt: string;
    readonly itemId: string;
    readonly extraConfig?: Readonly<Record<string, unknown>>;
  },
) =>
  world.mcp.upsertAutomation(scope, {
    automationId: input.automationId,
    name: input.name,
    schedule: "0 9 * * *",
    timeZone: "UTC",
    config: {
      dtstart: DTSTART,
      wakeBot: true,
      prompt: input.prompt,
      itemId: input.itemId,
      ...input.extraConfig,
    },
  });

interface FeedItem {
  readonly position: number;
  readonly text: string;
  readonly blockerKey?: string | undefined;
}

interface FeedThread {
  readonly threadId: string;
  readonly projectId: string;
  readonly title: string;
  readonly updatedAt: string;
  readonly createdBy: "user" | "bot";
  readonly items: Array<FeedItem>;
}

interface FeedThreadSummary {
  readonly threadId: string;
  readonly projectId: string;
  readonly title: string;
  readonly updatedAt: string;
  readonly createdBy: "user" | "bot";
}

interface FeedReadCall {
  readonly threadId: string;
  readonly afterPosition: number | undefined;
  readonly limit: number | undefined;
}

const makeFeed = (
  initial: ReadonlyArray<{
    readonly threadId: string;
    readonly projectId: string;
    readonly title: string;
    readonly createdBy?: "user" | "bot";
    readonly items?: ReadonlyArray<{ readonly text: string; readonly blockerKey?: string }>;
  }>,
) => {
  const threads = new Map<string, FeedThread>();
  const reads: Array<FeedReadCall> = [];
  const addItem = (
    threadId: string,
    input: { readonly text: string; readonly blockerKey?: string },
  ) => {
    const thread = threads.get(threadId);
    if (thread === undefined) throw new Error(`Missing feed thread ${threadId}`);
    const position =
      thread.items.length === 0 ? 0 : thread.items[thread.items.length - 1]!.position + 1;
    thread.items.push({
      position,
      text: input.text,
      ...(input.blockerKey === undefined ? {} : { blockerKey: input.blockerKey }),
    });
    return position;
  };
  const addThread = (input: {
    readonly threadId: string;
    readonly projectId: string;
    readonly title: string;
    readonly createdBy?: "user" | "bot";
    readonly items?: ReadonlyArray<{ readonly text: string; readonly blockerKey?: string }>;
  }) => {
    if (threads.has(input.threadId)) throw new Error(`Duplicate feed thread ${input.threadId}`);
    threads.set(input.threadId, {
      threadId: input.threadId,
      projectId: input.projectId,
      title: input.title,
      updatedAt: "2027-01-01T08:00:00.000Z",
      createdBy: input.createdBy ?? "user",
      items: [],
    });
    for (const item of input.items ?? []) {
      addItem(input.threadId, item);
    }
  };
  const listThreads = (projectId: string): ReadonlyArray<FeedThreadSummary> =>
    [...threads.values()]
      .filter((thread) => thread.projectId === projectId)
      .map((thread) => ({
        threadId: thread.threadId,
        projectId: thread.projectId,
        title: thread.title,
        updatedAt: thread.updatedAt,
        createdBy: thread.createdBy,
      }));
  const readThread = (
    threadId: string,
    options: {
      readonly afterPosition?: number | undefined;
      readonly limit?: number | undefined;
    } = {},
  ) => {
    reads.push({ threadId, afterPosition: options.afterPosition, limit: options.limit });
    const thread = threads.get(threadId);
    if (thread === undefined) throw new Error(`Missing feed thread ${threadId}`);
    const after = options.afterPosition ?? -1;
    const limit = options.limit ?? 50;
    const remaining = thread.items.filter((item) => item.position > after);
    const items = remaining.slice(0, limit);
    const nextPosition = items.length > 0 ? items[items.length - 1]!.position : null;
    return {
      items,
      nextPosition,
      hasMore: remaining.length > items.length,
    };
  };
  for (const thread of initial) addThread(thread);
  return { addItem, addThread, listThreads, readThread, reads };
};

const readFromCursor = (
  feed: ReturnType<typeof makeFeed>,
  threadId: string,
  cursor: number | undefined,
  limit: number,
) => {
  let after = cursor ?? -1;
  const items: Array<FeedItem> = [];
  for (;;) {
    const page = feed.readThread(threadId, { afterPosition: after, limit });
    items.push(...page.items);
    if (page.nextPosition === null) break;
    after = page.nextPosition;
    if (!page.hasMore) break;
  }
  return { items, cursor: after };
};

const tickAndSettle = (
  world: World,
  automationId: string,
  nowMillis: number,
  replies: ReadonlyMap<string, string>,
) =>
  Effect.gen(function* () {
    const runs = yield* world.automations.tick(nowMillis);
    for (const run of runs) {
      if (run.automationId !== automationId || run.status !== "dispatched") continue;
      const reply = replies.get(run.runId);
      if (reply === undefined) continue;
      if (reply === "NO_REPLY") {
        yield* world.automations.completeRun(run.runId, {
          resultNote: "NO_REPLY (quiet)",
          quiet: true,
          delivered: false,
          executionStatus: "quiet",
        });
      } else {
        yield* world.automations.completeRun(run.runId, {
          resultNote: reply.slice(0, 500),
          quiet: false,
          delivered: true,
          executionStatus: "completed",
        });
      }
    }
  });

describe("formatAutomationTurnPrompt", () => {
  it("keeps the trimmed prompt first and appends the automationId footer for user automations", () => {
    const result = formatAutomationTurnPrompt({
      automationId: "watch-release",
      name: "Release watch",
      config: { prompt: "  Watch release threads.\nReport blockers.  " },
    });
    assert.isTrue(result.startsWith("Watch release threads.\nReport blockers."));
    assert.include(result, "automationId: watch-release");
    assert.include(result, "bot_automation_pause");
  });

  it("falls back to the name and leaves internal automations untouched", () => {
    const user = formatAutomationTurnPrompt({
      automationId: "user-watch",
      name: "My watch",
      config: { prompt: "   " },
    });
    assert.isTrue(user.startsWith("My watch"));
    assert.include(user, "automationId: user-watch");
    for (const automationId of ["auto-pr-watch:bot-1", "look-around:bot-1", "tidy-up:bot-1"]) {
      assert.equal(
        formatAutomationTurnPrompt({
          automationId,
          name: "Internal",
          config: { prompt: "  Internal prompt  " },
        }),
        "Internal prompt",
      );
    }
  });
});

describe("Bot continuous observation via native composition", () => {
  it.effect(
    "watches one explicit thread across runs with afterPosition/nextPosition cursor progression",
    () =>
      withTempDir((stateDir) =>
        withWorld(stateDir, (world) =>
          Effect.gen(function* () {
            const seed = yield* world.seedBot("Thread Watch Bot");
            const scope = seed.scope;
            const item = yield* createObservationItem(world, scope, {
              itemId: "item-watch-thread",
              title: "Watch release thread",
              state: {
                ...emptyObservationState(),
                knownThreadIds: ["thread:release-1"],
              },
            });
            const feed = makeFeed([
              {
                threadId: "thread:release-1",
                projectId: "project:release",
                title: "Release 1.2",
                items: [{ text: "build started" }, { text: "tests running" }],
              },
            ]);
            const promptText = "Watch thread thread:release-1 and report new blockers.";
            yield* createObservationAutomation(world, scope, {
              automationId: "watch-thread",
              name: "Watch thread",
              prompt: promptText,
              itemId: item.item.itemId,
              extraConfig: { threadId: "thread:release-1" },
            });
            const replies = new Map<string, string>();
            const prompts: Array<string> = [];
            yield* world.setHandler((input) =>
              Effect.gen(function* () {
                const prompt = formatAutomationTurnPrompt(input.automation);
                prompts.push(prompt);
                assert.isTrue(prompt.startsWith(promptText));
                assert.include(prompt, "automationId: watch-thread");
                const current = yield* readObservationItem(world, scope, item.item.itemId);
                const state = parseObservationState(current.description);
                const read = readFromCursor(
                  feed,
                  "thread:release-1",
                  state.cursors["thread:release-1"],
                  1,
                );
                yield* saveObservationState(world, scope, item.item.itemId, {
                  ...state,
                  cursors: { ...state.cursors, "thread:release-1": read.cursor },
                  sourceLinks: {
                    ...state.sourceLinks,
                    "thread:release-1": "chaos://thread/thread:release-1",
                  },
                });
                replies.set(
                  input.run.runId,
                  read.items.length === 0
                    ? "NO_REPLY"
                    : `New in thread:release-1: ${read.items.map((entry) => entry.text).join("; ")}`,
                );
              }),
            );

            yield* tickAndSettle(world, "watch-thread", DUE, replies);
            const firstRuns = yield* world.automations.listRuns("watch-thread");
            assert.lengthOf(firstRuns, 1);
            const firstReply = replies.get(firstRuns[0]!.runId) ?? "";
            assert.include(firstReply, "build started");
            assert.include(firstReply, "tests running");
            const firstState = parseObservationState(
              (yield* readObservationItem(world, scope, item.item.itemId)).description,
            );
            assert.equal(firstState.cursors["thread:release-1"], 1);
            assert.equal(
              firstState.sourceLinks["thread:release-1"],
              "chaos://thread/thread:release-1",
            );
            assert.deepStrictEqual(
              feed.reads.map((call) => call.afterPosition),
              [-1, 0],
            );

            feed.addItem("thread:release-1", { text: "blocker: api timeout" });
            yield* tickAndSettle(world, "watch-thread", DUE + DAY, replies);
            const secondRuns = yield* world.automations.listRuns("watch-thread");
            assert.lengthOf(secondRuns, 2);
            const secondReply = replies.get(secondRuns[1]!.runId) ?? "";
            assert.include(secondReply, "blocker: api timeout");
            assert.notInclude(secondReply, "build started");
            assert.notInclude(secondReply, "tests running");
            const secondState = parseObservationState(
              (yield* readObservationItem(world, scope, item.item.itemId)).description,
            );
            assert.equal(secondState.cursors["thread:release-1"], 2);
            assert.deepStrictEqual(
              feed.reads.map((call) => call.afterPosition),
              [-1, 0, 1],
            );

            assert.isNull((yield* world.repository.readHomeFile(seed.botId, "SOUL.md")).content);
            assert.isNull((yield* world.repository.readHomeFile(seed.botId, "MEMORY.md")).content);
            assert.lengthOf(yield* world.repository.listMemoryRevisions(seed.botId), 0);
            assert.lengthOf(prompts, 2);
          }),
        ),
      ),
  );

  it.effect(
    "discovers newly created project threads across runs while excluding self-echo notifications",
    () =>
      withTempDir((stateDir) =>
        withWorld(stateDir, (world) =>
          Effect.gen(function* () {
            const seed = yield* world.seedBot("Discovery Bot");
            const scope = seed.scope;
            const item = yield* createObservationItem(world, scope, {
              itemId: "item-discover-threads",
              title: "Follow release threads",
            });
            const feed = makeFeed([
              {
                threadId: "thread:release-a",
                projectId: "project:release",
                title: "Release notes",
                items: [{ text: "first thread started" }],
              },
              {
                threadId: "thread:self-echo",
                projectId: "project:release",
                title: "Automation notification",
                createdBy: "bot",
                items: [{ text: "self notification" }],
              },
            ]);
            yield* createObservationAutomation(world, scope, {
              automationId: "discover-release-era",
              name: "Discover release threads",
              prompt: "Find new threads in project:release and report changes.",
              itemId: item.item.itemId,
              extraConfig: { projectId: "project:release" },
            });
            const replies = new Map<string, string>();
            yield* world.setHandler((input) =>
              Effect.gen(function* () {
                const prompt = formatAutomationTurnPrompt(input.automation);
                assert.include(prompt, "automationId: discover-release-era");
                const current = yield* readObservationItem(world, scope, item.item.itemId);
                const state = parseObservationState(current.description);
                const known = new Set(state.knownThreadIds);
                const discovered = feed
                  .listThreads("project:release")
                  .filter((thread) => thread.createdBy !== "bot")
                  .filter((thread) => !known.has(thread.threadId));
                const cursors: Record<string, number> = { ...state.cursors };
                const sourceLinks: Record<string, string> = { ...state.sourceLinks };
                const summaries: Array<string> = [];
                for (const thread of discovered) {
                  const read = readFromCursor(feed, thread.threadId, cursors[thread.threadId], 10);
                  cursors[thread.threadId] = read.cursor;
                  sourceLinks[thread.threadId] = `chaos://thread/${thread.threadId}`;
                  summaries.push(...read.items.map((entry) => entry.text));
                }
                yield* saveObservationState(world, scope, item.item.itemId, {
                  ...state,
                  knownThreadIds: [
                    ...state.knownThreadIds,
                    ...discovered.map((thread) => thread.threadId),
                  ],
                  cursors,
                  sourceLinks,
                });
                replies.set(
                  input.run.runId,
                  discovered.length === 0
                    ? "NO_REPLY"
                    : `New threads: ${discovered
                        .map((thread) => thread.threadId)
                        .join(", ")}: ${summaries.join("; ")}`,
                );
              }),
            );

            yield* tickAndSettle(world, "discover-release-era", DUE, replies);
            const firstRuns = yield* world.automations.listRuns("discover-release-era");
            assert.lengthOf(firstRuns, 1);
            const firstReply = replies.get(firstRuns[0]!.runId) ?? "";
            assert.include(firstReply, "thread:release-a");
            assert.include(firstReply, "first thread started");
            assert.notInclude(firstReply, "thread:self-echo");
            const firstState = parseObservationState(
              (yield* readObservationItem(world, scope, item.item.itemId)).description,
            );
            assert.deepStrictEqual(firstState.knownThreadIds, ["thread:release-a"]);
            assert.equal(
              firstState.sourceLinks["thread:release-a"],
              "chaos://thread/thread:release-a",
            );
            assert.notProperty(firstState.cursors, "thread:self-echo");

            feed.addThread({
              threadId: "thread:release-b",
              projectId: "project:release",
              title: "Release branch cut",
              items: [{ text: "release branch cut" }],
            });
            yield* tickAndSettle(world, "discover-release-era", DUE + DAY, replies);
            const secondRuns = yield* world.automations.listRuns("discover-release-era");
            assert.lengthOf(secondRuns, 2);
            const secondReply = replies.get(secondRuns[1]!.runId) ?? "";
            assert.include(secondReply, "thread:release-b");
            assert.include(secondReply, "release branch cut");
            assert.notInclude(secondReply, "thread:release-a");
            assert.notInclude(secondReply, "thread:self-echo");
            const secondState = parseObservationState(
              (yield* readObservationItem(world, scope, item.item.itemId)).description,
            );
            assert.deepStrictEqual(secondState.knownThreadIds, [
              "thread:release-a",
              "thread:release-b",
            ]);
            assert.notInclude(
              feed.reads.map((call) => call.threadId),
              "thread:self-echo",
            );
            assert.lengthOf(yield* world.repository.listMemoryRevisions(seed.botId), 0);
          }),
        ),
      ),
  );

  it.effect(
    "keeps an identical blocker across consecutive runs silent with NO_REPLY and no duplicate notification",
    () =>
      withTempDir((stateDir) =>
        withWorld(stateDir, (world) =>
          Effect.gen(function* () {
            const seed = yield* world.seedBot("Blocker Bot");
            const scope = seed.scope;
            const item = yield* createObservationItem(world, scope, {
              itemId: "item-watch-blocker",
              title: "Watch CI blocker",
              state: {
                ...emptyObservationState(),
                knownThreadIds: ["thread:blocker"],
              },
            });
            const feed = makeFeed([
              {
                threadId: "thread:blocker",
                projectId: "project:release",
                title: "Release CI",
                items: [{ text: "CI red on linux", blockerKey: "ci-red-linux" }],
              },
            ]);
            yield* createObservationAutomation(world, scope, {
              automationId: "watch-blocker",
              name: "Watch blocker",
              prompt: "Watch thread:blocker and report new blockers only once.",
              itemId: item.item.itemId,
              extraConfig: { threadId: "thread:blocker" },
            });
            const replies = new Map<string, string>();
            const notifications: Array<string> = [];
            yield* world.setHandler((input) =>
              Effect.gen(function* () {
                const current = yield* readObservationItem(world, scope, item.item.itemId);
                const state = parseObservationState(current.description);
                const read = readFromCursor(
                  feed,
                  "thread:blocker",
                  state.cursors["thread:blocker"],
                  10,
                );
                const reportedBlockers: Record<string, string> = {
                  ...state.reportedBlockers,
                };
                const newBlockers = read.items.filter(
                  (entry) =>
                    entry.blockerKey !== undefined &&
                    reportedBlockers[`thread:blocker:${entry.blockerKey}`] === undefined,
                );
                for (const blocker of newBlockers) {
                  if (blocker.blockerKey === undefined) continue;
                  reportedBlockers[`thread:blocker:${blocker.blockerKey}`] = blocker.text;
                  notifications.push(blocker.text);
                }
                yield* saveObservationState(world, scope, item.item.itemId, {
                  ...state,
                  cursors: { ...state.cursors, "thread:blocker": read.cursor },
                  sourceLinks: {
                    ...state.sourceLinks,
                    "thread:blocker": "chaos://thread/thread:blocker",
                  },
                  reportedBlockers,
                });
                replies.set(
                  input.run.runId,
                  newBlockers.length === 0
                    ? "NO_REPLY"
                    : `Blocked: ${newBlockers.map((entry) => entry.text).join("; ")}`,
                );
              }),
            );

            yield* tickAndSettle(world, "watch-blocker", DUE, replies);
            feed.addItem("thread:blocker", {
              text: "CI red on linux (still blocked)",
              blockerKey: "ci-red-linux",
            });
            yield* tickAndSettle(world, "watch-blocker", DUE + DAY, replies);

            const runs = yield* world.automations.listRuns("watch-blocker");
            assert.lengthOf(runs, 2);
            assert.equal(runs[0]!.executionStatus, "completed");
            assert.equal(runs[0]!.deliveryStatus, "delivered");
            assert.include(runs[0]!.resultNote ?? "", "Blocked: CI red on linux");
            assert.equal(runs[1]!.executionStatus, "quiet");
            assert.equal(runs[1]!.deliveryStatus, "noted");
            assert.equal(runs[1]!.resultNote, "NO_REPLY (quiet)");
            assert.deepStrictEqual(notifications, ["CI red on linux"]);
            assert.equal(replies.get(runs[1]!.runId), "NO_REPLY");
            const state = parseObservationState(
              (yield* readObservationItem(world, scope, item.item.itemId)).description,
            );
            assert.equal(state.cursors["thread:blocker"], 1);
            assert.deepStrictEqual(Object.keys(state.reportedBlockers), [
              "thread:blocker:ci-red-linux",
            ]);
            assert.lengthOf(yield* world.repository.listMemoryRevisions(seed.botId), 0);
          }),
        ),
      ),
  );

  it.effect(
    "resumes the cursor from the linked work item after database reopen without re-alerting",
    () =>
      withTempDir((stateDir) =>
        Effect.gen(function* () {
          const botId = "bot-observe-restart";
          const itemId = "item-observe-restart";
          yield* withWorld(stateDir, (world) =>
            Effect.gen(function* () {
              yield* world.seedBot("Restart Bot", botId);
              const scope = makeBotScope(botId);
              yield* createObservationItem(world, scope, {
                itemId,
                title: "Watch release after restart",
                state: {
                  ...emptyObservationState(),
                  knownThreadIds: ["thread:restart"],
                },
              });
              const feed = makeFeed([
                {
                  threadId: "thread:restart",
                  projectId: "project:release",
                  title: "Release restart",
                  items: [
                    { text: "build started" },
                    { text: "blocker: credentials expired", blockerKey: "cred-expired" },
                  ],
                },
              ]);
              yield* createObservationAutomation(world, scope, {
                automationId: "watch-restart",
                name: "Watch restart",
                prompt: "Watch thread:restart and report blockers only once.",
                itemId,
                extraConfig: { threadId: "thread:restart" },
              });
              const replies = new Map<string, string>();
              yield* world.setHandler((input) =>
                Effect.gen(function* () {
                  const current = yield* readObservationItem(world, scope, itemId);
                  const state = parseObservationState(current.description);
                  const read = readFromCursor(
                    feed,
                    "thread:restart",
                    state.cursors["thread:restart"],
                    10,
                  );
                  const reportedBlockers: Record<string, string> = {
                    ...state.reportedBlockers,
                  };
                  const newBlockers = read.items.filter(
                    (entry) =>
                      entry.blockerKey !== undefined &&
                      reportedBlockers[`thread:restart:${entry.blockerKey}`] === undefined,
                  );
                  for (const blocker of newBlockers) {
                    if (blocker.blockerKey === undefined) continue;
                    reportedBlockers[`thread:restart:${blocker.blockerKey}`] = blocker.text;
                  }
                  yield* saveObservationState(world, scope, itemId, {
                    ...state,
                    cursors: { ...state.cursors, "thread:restart": read.cursor },
                    sourceLinks: {
                      ...state.sourceLinks,
                      "thread:restart": "chaos://thread/thread:restart",
                    },
                    reportedBlockers,
                  });
                  replies.set(
                    input.run.runId,
                    newBlockers.length === 0
                      ? "NO_REPLY"
                      : `Blocked: ${newBlockers.map((entry) => entry.text).join("; ")}`,
                  );
                }),
              );
              yield* tickAndSettle(world, "watch-restart", DUE, replies);
              const runs = yield* world.automations.listRuns("watch-restart");
              assert.lengthOf(runs, 1);
              assert.include(replies.get(runs[0]!.runId) ?? "", "credentials expired");
              const state = parseObservationState(
                (yield* readObservationItem(world, scope, itemId)).description,
              );
              assert.equal(state.cursors["thread:restart"], 1);
              assert.deepStrictEqual(Object.keys(state.reportedBlockers), [
                "thread:restart:cred-expired",
              ]);
            }),
          );

          yield* withWorld(stateDir, (world) =>
            Effect.gen(function* () {
              const scope = makeBotScope(botId);
              const feed = makeFeed([
                {
                  threadId: "thread:restart",
                  projectId: "project:release",
                  title: "Release restart",
                  items: [
                    { text: "build started" },
                    { text: "blocker: credentials expired", blockerKey: "cred-expired" },
                    {
                      text: "credentials expired (same blocker)",
                      blockerKey: "cred-expired",
                    },
                  ],
                },
              ]);
              const replies = new Map<string, string>();
              const notifications: Array<string> = [];
              yield* world.setHandler((input) =>
                Effect.gen(function* () {
                  const current = yield* readObservationItem(world, scope, itemId);
                  const state = parseObservationState(current.description);
                  const read = readFromCursor(
                    feed,
                    "thread:restart",
                    state.cursors["thread:restart"],
                    10,
                  );
                  const reportedBlockers: Record<string, string> = {
                    ...state.reportedBlockers,
                  };
                  const newBlockers = read.items.filter(
                    (entry) =>
                      entry.blockerKey !== undefined &&
                      reportedBlockers[`thread:restart:${entry.blockerKey}`] === undefined,
                  );
                  for (const blocker of newBlockers) {
                    if (blocker.blockerKey === undefined) continue;
                    reportedBlockers[`thread:restart:${blocker.blockerKey}`] = blocker.text;
                    notifications.push(blocker.text);
                  }
                  yield* saveObservationState(world, scope, itemId, {
                    ...state,
                    cursors: { ...state.cursors, "thread:restart": read.cursor },
                    sourceLinks: {
                      ...state.sourceLinks,
                      "thread:restart": "chaos://thread/thread:restart",
                    },
                    reportedBlockers,
                  });
                  replies.set(
                    input.run.runId,
                    newBlockers.length === 0
                      ? "NO_REPLY"
                      : `Blocked: ${newBlockers.map((entry) => entry.text).join("; ")}`,
                  );
                }),
              );
              yield* tickAndSettle(world, "watch-restart", DUE + DAY, replies);
              assert.lengthOf(feed.reads, 1);
              assert.equal(feed.reads[0]!.afterPosition, 1);
              assert.deepStrictEqual([...replies.values()], ["NO_REPLY"]);
              assert.lengthOf(notifications, 0);
              const runs = yield* world.automations.listRuns("watch-restart");
              assert.lengthOf(runs, 2);
              assert.equal(runs[1]!.executionStatus, "quiet");
              const state = parseObservationState(
                (yield* readObservationItem(world, scope, itemId)).description,
              );
              assert.equal(state.cursors["thread:restart"], 2);
              assert.deepStrictEqual(Object.keys(state.reportedBlockers), [
                "thread:restart:cred-expired",
              ]);
            }),
          );
        }),
      ),
  );

  it.effect(
    "pauses itself with the injected automationId and posts a final summary when finished",
    () =>
      withTempDir((stateDir) =>
        withWorld(stateDir, (world) =>
          Effect.gen(function* () {
            const seed = yield* world.seedBot("Completion Bot");
            const scope = seed.scope;
            const item = yield* createObservationItem(world, scope, {
              itemId: "item-watch-complete",
              title: "Watch until release is complete",
              state: {
                ...emptyObservationState(),
                knownThreadIds: ["thread:release-done"],
              },
            });
            const feed = makeFeed([
              {
                threadId: "thread:release-done",
                projectId: "project:release",
                title: "Release complete",
                items: [{ text: "release 1.2 is complete" }],
              },
            ]);
            const promptText = "Watch thread:release-done until the release is complete.";
            const automationId = "watch-release-complete";
            yield* createObservationAutomation(world, scope, {
              automationId,
              name: "Watch release completion",
              prompt: promptText,
              itemId: item.item.itemId,
              extraConfig: { threadId: "thread:release-done" },
            });
            const replies = new Map<string, string>();
            let extractedAutomationId: string | undefined;
            let finalSummary = "";
            yield* world.setHandler((input) =>
              Effect.gen(function* () {
                const prompt = formatAutomationTurnPrompt(input.automation);
                assert.isTrue(prompt.startsWith(promptText));
                assert.include(prompt, "bot_automation_pause");
                const injectedAutomationId = /automationId: ([^.\s]+)/.exec(prompt)?.[1];
                if (injectedAutomationId === undefined) {
                  return yield* Effect.die("Automation footer is missing automationId.");
                }
                extractedAutomationId = injectedAutomationId;
                assert.equal(extractedAutomationId, automationId);
                const current = yield* readObservationItem(world, scope, item.item.itemId);
                const state = parseObservationState(current.description);
                const read = readFromCursor(
                  feed,
                  "thread:release-done",
                  state.cursors["thread:release-done"],
                  10,
                );
                yield* saveObservationState(world, scope, item.item.itemId, {
                  ...state,
                  cursors: { ...state.cursors, "thread:release-done": read.cursor },
                  sourceLinks: {
                    ...state.sourceLinks,
                    "thread:release-done": "chaos://thread/thread:release-done",
                  },
                });
                finalSummary = "Release complete: thread:release-done finished; paused this watch.";
                yield* world.mcp.addItemComment(scope, {
                  itemId: item.item.itemId,
                  clientRequestId: "final-summary-comment",
                  body: finalSummary,
                });
                const paused = yield* world.mcp.pauseAutomation(scope, {
                  automationId: injectedAutomationId,
                });
                assert.equal(paused.automation.automationId, injectedAutomationId);
                assert.isFalse(paused.automation.enabled);
                assert.equal(paused.automation.status, "paused");
                replies.set(input.run.runId, finalSummary);
              }),
            );

            yield* tickAndSettle(world, automationId, DUE, replies);
            const runs = yield* world.automations.listRuns(automationId);
            assert.lengthOf(runs, 1);
            assert.equal(runs[0]!.deliveryStatus, "delivered");
            assert.equal(runs[0]!.executionStatus, "completed");
            assert.equal(runs[0]!.resultNote, finalSummary);
            assert.equal(replies.get(runs[0]!.runId), finalSummary);
            const automations = yield* world.mcp.listAutomations(scope, {});
            const saved = automations.automations.find(
              (candidate) => candidate.automationId === automationId,
            );
            assert.isFalse(saved?.enabled);
            assert.equal(saved?.status, "paused");
            const comments = yield* world.repository.listItemComments(item.item.itemId);
            assert.include(comments.map((comment) => comment.body).join("\n"), finalSummary);

            yield* tickAndSettle(world, automationId, DUE + DAY, replies);
            assert.lengthOf(yield* world.automations.listRuns(automationId), 1);
            assert.lengthOf(replies, 1);

            const other = yield* world.seedBot("Other Bot");
            const denied = yield* Effect.flip(
              world.mcp.pauseAutomation(other.scope, { automationId }),
            );
            assert.equal(denied.code, "invalid_request");
            assert.include(denied.message, automationId);
          }),
        ),
      ),
  );
});
