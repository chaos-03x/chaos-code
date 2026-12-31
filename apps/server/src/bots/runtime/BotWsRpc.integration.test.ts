// oxlint-disable effecttsgo/node-builtin-import -- loopback HTTP and SQLite fixtures verify the real connector transport and bot database.
import * as NodeHttp from "node:http";
import * as NodeSqlite from "node:sqlite";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type AuthEnvironmentScope,
} from "@t3tools/contracts/auth";
import {
  AuthSessionId,
  CommandId,
  EnvironmentId,
  ProjectId,
  ProviderSessionId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { type PeerLinkSummary, PeerLinkError } from "@t3tools/contracts/peerLink";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { BotWsRpcGroup, WS_METHODS } from "@t3tools/contracts/rpc";
import { ServerProvider } from "@t3tools/contracts/server";
import { assert, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as RpcTest from "effect/rpc/RpcTest";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../../config.ts";
import * as BotAutomationService from "../automations/BotAutomationService.ts";
import { BOT_FIRST_RUN_RULES } from "../catalog/botPreamble.ts";
import { BOT_CREATED_KICKOFF, BOT_TEMPLATES } from "../catalog/botTemplates.ts";
import * as BotImportService from "../backup/BotImportService.ts";
import * as BotBackupService from "../backup/BotBackupService.ts";
import * as LocalConnectorHostService from "../connectors/LocalConnectorHostService.ts";
import { LarkFakeWireServer } from "../connectors/LarkFakeWireServer.testkit.ts";
import type {
  SlackConnectorTransport,
  SlackSocketConnection,
} from "../connectors/SlackConnectorAdapter.ts";
import type { TelegramConnectorTransport } from "../connectors/TelegramConnectorAdapter.ts";
import type {
  DiscordConnectorTransport,
  DiscordSocketConnection,
} from "../connectors/DiscordConnectorAdapter.ts";
import * as ThreadControlStore from "../control/ThreadControlStore.ts";
import * as BotRunOutcomeService from "../execution/BotRunOutcomeService.ts";
import * as BotPrWatchBridge from "../github/BotPrWatchBridge.ts";
import * as BotGroupService from "../groups/BotGroupService.ts";
import * as BotHandoffService from "../handoff/BotHandoffService.ts";
import * as BotWebhookService from "../webhooks/BotWebhookService.ts";
import * as BotMcpService from "../mcp/BotMcpService.ts";
import * as BotActionOutbox from "../outbox/BotActionOutbox.ts";
import * as BotOffers from "../offers/BotOffers.ts";
import * as BotOfferStore from "../offers/BotOfferStore.ts";
import * as BotDatabase from "../persistence/BotDatabase.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotHomeWriteIntent from "../store/BotHomeWriteIntent.ts";
import * as BotChatHistoryMirror from "./BotChatHistoryMirror.ts";
import * as BotRuntimeLayer from "./BotRuntimeLayer.ts";
import * as BotCoordinatorSwitch from "../sync/BotCoordinatorSwitch.ts";
import * as BotHomeSnapshot from "../sync/BotHomeSnapshot.ts";
import * as BotConversationRuntime from "./BotConversationService.ts";
import * as BotUpstreamHooks from "./BotUpstreamHooks.ts";
import * as Scheduler from "../../scheduling/Scheduler.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as CommandReceiptStore from "../../orchestration-v2/CommandReceiptStore.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadLaunchService from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadCommandExecutor from "../../orchestration-v2/ThreadCommandExecutor.ts";
import * as RuntimeLayer from "../../orchestration-v2/runtimeLayer.ts";
import * as ManagedProjectFolders from "../../project/ManagedProjectFolders.ts";
import * as ProviderRegistryMock from "../../provider/testUtils/providerRegistryMock.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ProviderInstanceRegistry from "../../provider/ProviderInstanceRegistry.ts";
import * as PeerLinks from "../../peer/PeerLinks.ts";
import * as RpcInstrumentation from "../../observability/RpcInstrumentation.ts";
import * as Ws from "../../ws.ts";
import * as BotService from "./BotService.ts";
import * as BotTurnContextService from "./BotTurnContextService.ts";
import * as CheckpointStore from "../../checkpointing/CheckpointStore.ts";
import * as McpSessionRegistryTestkit from "../../mcp/McpSessionRegistry.testkit.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ModelManifest from "../../provider/ModelManifest.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as SourceControlProviderRegistry from "../../sourceControl/SourceControlProviderRegistry.ts";
import * as VcsDriverRegistry from "../../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import * as VcsProjectConfig from "../../vcs/VcsProjectConfig.ts";
import * as ProviderTurnStartFixtures from "../../../testkit/ProviderTurnStartFixtures.ts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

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

const layerTestScheduler = Layer.succeed(
  Scheduler.Scheduler,
  Scheduler.Scheduler.of({ register: () => Effect.void }),
);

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

it.effect(
  "lists open Home write intents, retries with the original request identity and abandons without touching Home",
  () =>
    withBotWsClient([AuthOrchestrationReadScope, AuthOrchestrationOperateScope], ({ client }) =>
      Effect.gen(function* () {
        const database = yield* BotDatabase.BotDatabase;
        const created = yield* client[WS_METHODS.botCreate]({ name: "Intent Bot" });
        const botId = created.bot.botId;
        const initial = yield* client[WS_METHODS.botHomeFileWrite]({
          botId,
          path: "MEMORY.md",
          content: "Home v1\n",
          clientRequestId: "home-write-1",
        });
        assert.equal(initial.revision, 1);

        const recordIntent = (input: {
          readonly baseVersion: number;
          readonly content: string;
          readonly clientRequestId: string;
          readonly executionEnvironmentId?: string;
          readonly executionEpoch?: number;
        }) =>
          database.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              BotHomeWriteIntent.recordBotHomeWriteIntent(sql, {
                botId,
                path: "MEMORY.md",
                executionEnvironmentId: String(environmentId),
                executionEpoch: 1,
                source: "mcp",
                ...input,
              }),
            ),
          );
        const commitDirectly = (input: {
          readonly clientRequestId: string;
          readonly baseVersion: number;
          readonly content: string;
        }) =>
          database.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              BotHomeWriteIntent.commitHomeWrite(sql, {
                botId,
                path: "MEMORY.md",
                ...input,
              }),
            ),
          );
        const revisions = () =>
          database.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{ readonly revision: number }>`
                  SELECT revision
                  FROM bot_memory_revisions
                  WHERE bot_id = ${botId}
                  ORDER BY revision ASC
                `,
            ),
          );
        const readIntentRow = (intentId: string) =>
          database.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              BotHomeWriteIntent.readBotHomeWriteIntentById(sql, { botId, intentId }),
            ),
          );

        // Home already committed this clientRequestId, but the executor crashed before recording
        // the answer and still holds the intent as pending.
        const replayIntent = yield* recordIntent({
          baseVersion: 1,
          content: "Replay proposal\n",
          clientRequestId: "intent-replay",
        });
        const replayCommit = yield* commitDirectly({
          clientRequestId: "intent-replay",
          baseVersion: 1,
          content: "Replay proposal\n",
        });
        assert.equal(replayCommit.status, "committed");
        if (replayCommit.status === "committed") assert.isFalse(replayCommit.replayed);

        const replayRetried = yield* client[WS_METHODS.botHomeWriteIntentRetry]({
          botId,
          intentId: replayIntent.intentId,
        });
        decodeWire(WS_METHODS.botHomeWriteIntentRetry, replayRetried);
        assert.equal(replayRetried.intent.status, "committed");
        assert.equal(replayRetried.intent.committedRevision, 2);
        assert.equal(replayRetried.intent.clientRequestId, "intent-replay");
        assert.equal(replayRetried.intent.content, "Replay proposal\n");
        assert.equal(replayRetried.intent.attemptCount, 1);
        assert.deepStrictEqual(
          (yield* revisions()).map((row) => Number(row.revision)),
          [1, 2],
        );

        // A committed intent is returned as-is and never resends.
        const committedAgain = yield* client[WS_METHODS.botHomeWriteIntentRetry]({
          botId,
          intentId: replayIntent.intentId,
        });
        assert.equal(committedAgain.intent.status, "committed");
        assert.equal(committedAgain.intent.committedRevision, 2);
        assert.equal(committedAgain.intent.attemptCount, 1);
        assert.deepStrictEqual(
          (yield* revisions()).map((row) => Number(row.revision)),
          [1, 2],
        );

        // A still-pending intent commits once and records the revision Home assigned. Its
        // execution identity is provenance, not a gate: baseVersion is the authority check, so a
        // proposal from a superseded executor remains recoverable by the owner.
        const freshIntent = yield* recordIntent({
          baseVersion: 2,
          content: "Fresh proposal\n",
          clientRequestId: "intent-fresh",
          executionEnvironmentId: "environment:superseded-executor",
          executionEpoch: 7,
        });
        const freshRetried = yield* client[WS_METHODS.botHomeWriteIntentRetry]({
          botId,
          intentId: freshIntent.intentId,
        });
        decodeWire(WS_METHODS.botHomeWriteIntentRetry, freshRetried);
        assert.equal(freshRetried.intent.status, "committed");
        assert.equal(freshRetried.intent.committedRevision, 3);
        assert.equal(freshRetried.intent.executionEnvironmentId, "environment:superseded-executor");
        assert.equal(freshRetried.intent.executionEpoch, 7);
        assert.equal(
          (yield* client[WS_METHODS.botHomeFileRead]({ botId, path: "MEMORY.md" })).content,
          "Fresh proposal\n",
        );

        // A stale base conflicts without overwriting Home; the row keeps the proposal and the
        // reason names the current version so the owner can write a new intent.
        const conflictIntent = yield* recordIntent({
          baseVersion: 2,
          content: "Stale proposal\n",
          clientRequestId: "intent-conflict",
        });
        const conflictRetried = yield* client[WS_METHODS.botHomeWriteIntentRetry]({
          botId,
          intentId: conflictIntent.intentId,
        });
        decodeWire(WS_METHODS.botHomeWriteIntentRetry, conflictRetried);
        assert.equal(conflictRetried.intent.status, "conflict");
        assert.equal(conflictRetried.intent.content, "Stale proposal\n");
        assert.equal(conflictRetried.intent.baseVersion, 2);
        assert.equal(conflictRetried.intent.committedRevision, null);
        assert.include(conflictRetried.intent.conflictReason ?? "", "latest revision is 3");
        assert.equal(conflictRetried.intent.attemptCount, 1);
        const homeAfterConflict = yield* client[WS_METHODS.botHomeFileRead]({
          botId,
          path: "MEMORY.md",
        });
        assert.equal(homeAfterConflict.content, "Fresh proposal\n");
        assert.equal(homeAfterConflict.revision, 3);
        assert.deepStrictEqual(
          (yield* revisions()).map((row) => Number(row.revision)),
          [1, 2, 3],
        );

        const abandonIntent = yield* recordIntent({
          baseVersion: 3,
          content: "Abandon proposal\n",
          clientRequestId: "intent-abandon",
        });
        const openBefore = yield* client[WS_METHODS.botHomeWriteIntentsList]({ botId });
        decodeWire(WS_METHODS.botHomeWriteIntentsList, openBefore);
        assert.deepStrictEqual(
          openBefore.intents.map((intent) => intent.intentId).toSorted(),
          [conflictIntent.intentId, abandonIntent.intentId].toSorted(),
        );
        assert.isTrue(
          openBefore.intents.every(
            (intent) => intent.status === "pending" || intent.status === "conflict",
          ),
        );
        const limited = yield* client[WS_METHODS.botHomeWriteIntentsList]({ botId, limit: 1 });
        assert.lengthOf(limited.intents, 1);

        const revisionsBeforeAbandon = yield* revisions();
        const homeBeforeAbandon = yield* client[WS_METHODS.botHomeFileRead]({
          botId,
          path: "MEMORY.md",
        });
        const abandoned = yield* client[WS_METHODS.botHomeWriteIntentAbandon]({
          botId,
          intentId: abandonIntent.intentId,
          note: "no longer needed",
        });
        decodeWire(WS_METHODS.botHomeWriteIntentAbandon, abandoned);
        assert.equal(abandoned.intent.status, "rejected");
        assert.equal(abandoned.intent.content, "Abandon proposal\n");
        assert.include(abandoned.intent.lastError ?? "", "abandoned_by_owner:");
        assert.include(abandoned.intent.lastError ?? "", "no longer needed");
        assert.equal(abandoned.intent.attemptCount, 0);
        assert.deepStrictEqual(yield* revisions(), revisionsBeforeAbandon);
        const homeAfterAbandon = yield* client[WS_METHODS.botHomeFileRead]({
          botId,
          path: "MEMORY.md",
        });
        assert.equal(homeAfterAbandon.content, homeBeforeAbandon.content);
        assert.equal(homeAfterAbandon.revision, homeBeforeAbandon.revision);

        // Rejected rows are not resent either.
        const rejectedRetried = yield* client[WS_METHODS.botHomeWriteIntentRetry]({
          botId,
          intentId: abandonIntent.intentId,
        });
        assert.equal(rejectedRetried.intent.status, "rejected");
        assert.equal(rejectedRetried.intent.attemptCount, 0);

        const openAfterAbandon = yield* client[WS_METHODS.botHomeWriteIntentsList]({ botId });
        assert.deepStrictEqual(
          openAfterAbandon.intents.map((intent) => intent.intentId),
          [conflictIntent.intentId],
        );
        assert.equal(openAfterAbandon.intents[0]?.status, "conflict");

        // A committed row cannot be abandoned, and the refusal changes nothing.
        const abandonCommitted = yield* Effect.exit(
          client[WS_METHODS.botHomeWriteIntentAbandon]({
            botId,
            intentId: freshIntent.intentId,
            note: "should fail",
          }),
        );
        expectFailureTag(abandonCommitted, "BotConflictError");
        const committedRow = yield* readIntentRow(freshIntent.intentId);
        assert.equal(committedRow?.status, "committed");
        assert.equal(committedRow?.committedRevision, 3);
        assert.equal(committedRow?.lastError, null);
        assert.deepStrictEqual(yield* revisions(), revisionsBeforeAbandon);
        assert.equal(
          (yield* client[WS_METHODS.botHomeFileRead]({ botId, path: "MEMORY.md" })).content,
          "Fresh proposal\n",
        );

        // A conflicted row can be abandoned; both the proposal and the conflict reason stay.
        const abandonedConflict = yield* client[WS_METHODS.botHomeWriteIntentAbandon]({
          botId,
          intentId: conflictIntent.intentId,
          note: "wrote a fresh intent instead",
        });
        decodeWire(WS_METHODS.botHomeWriteIntentAbandon, abandonedConflict);
        assert.equal(abandonedConflict.intent.status, "rejected");
        assert.equal(abandonedConflict.intent.content, "Stale proposal\n");
        assert.include(abandonedConflict.intent.lastError ?? "", "abandoned_by_owner:");
        assert.include(abandonedConflict.intent.conflictReason ?? "", "latest revision is 3");
        assert.deepStrictEqual(yield* revisions(), revisionsBeforeAbandon);
        assert.equal(
          (yield* client[WS_METHODS.botHomeFileRead]({ botId, path: "MEMORY.md" })).content,
          "Fresh proposal\n",
        );

        // A pending row whose clientRequestId Home already committed cannot be abandoned either.
        const committedMeanwhile = yield* recordIntent({
          baseVersion: 3,
          content: "Committed meanwhile\n",
          clientRequestId: "intent-committed-meanwhile",
        });
        const commitMeanwhile = yield* commitDirectly({
          clientRequestId: "intent-committed-meanwhile",
          baseVersion: 3,
          content: "Committed meanwhile\n",
        });
        assert.equal(commitMeanwhile.status, "committed");
        const abandonVerifiedCommitted = yield* Effect.exit(
          client[WS_METHODS.botHomeWriteIntentAbandon]({
            botId,
            intentId: committedMeanwhile.intentId,
            note: "nope",
          }),
        );
        expectFailureTag(abandonVerifiedCommitted, "BotConflictError");
        const verifiedRow = yield* readIntentRow(committedMeanwhile.intentId);
        assert.equal(verifiedRow?.status, "committed");
        assert.equal(verifiedRow?.committedRevision, 4);
        assert.equal(verifiedRow?.lastError, null);
        assert.equal(
          (yield* client[WS_METHODS.botHomeFileRead]({ botId, path: "MEMORY.md" })).content,
          "Committed meanwhile\n",
        );

        // Default list stays open-only: every row above is closed now.
        const defaultAfterClosures = yield* client[WS_METHODS.botHomeWriteIntentsList]({ botId });
        decodeWire(WS_METHODS.botHomeWriteIntentsList, defaultAfterClosures);
        assert.deepStrictEqual(defaultAfterClosures.intents, []);

        // includeClosed returns both committed and rejected rows with their audit fields.
        const closedRows = yield* client[WS_METHODS.botHomeWriteIntentsList]({
          botId,
          includeClosed: true,
        });
        decodeWire(WS_METHODS.botHomeWriteIntentsList, closedRows);
        const closedById = new Map(closedRows.intents.map((intent) => [intent.intentId, intent]));
        assert.deepStrictEqual(
          closedRows.intents.map((intent) => intent.intentId).toSorted(),
          [
            replayIntent.intentId,
            freshIntent.intentId,
            conflictIntent.intentId,
            abandonIntent.intentId,
            committedMeanwhile.intentId,
          ].toSorted(),
        );
        assert.isTrue(
          closedRows.intents.every(
            (intent) => intent.status === "committed" || intent.status === "rejected",
          ),
        );
        assert.equal(closedById.get(freshIntent.intentId)?.status, "committed");
        assert.equal(closedById.get(freshIntent.intentId)?.committedRevision, 3);
        assert.equal(closedById.get(committedMeanwhile.intentId)?.committedRevision, 4);
        const closedAbandoned = closedById.get(abandonIntent.intentId);
        assert.equal(closedAbandoned?.status, "rejected");
        assert.include(closedAbandoned?.lastError ?? "", "abandoned_by_owner:");
        assert.include(closedAbandoned?.lastError ?? "", "no longer needed");
        const closedConflict = closedById.get(conflictIntent.intentId);
        assert.equal(closedConflict?.status, "rejected");
        assert.include(closedConflict?.lastError ?? "", "abandoned_by_owner:");
        assert.include(closedConflict?.conflictReason ?? "", "latest revision is 3");

        // Ordering and limit apply to the closed-inclusive read too.
        const closedTimestamps: ReadonlyArray<readonly [string, string]> = [
          [replayIntent.intentId, "2026-01-01T00:00:01.000Z"],
          [conflictIntent.intentId, "2026-01-01T00:00:02.000Z"],
          [abandonIntent.intentId, "2026-01-01T00:00:02.000Z"],
          [freshIntent.intentId, "2026-01-01T00:00:03.000Z"],
          [committedMeanwhile.intentId, "2026-01-01T00:00:04.000Z"],
        ];
        yield* database.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            Effect.forEach(
              closedTimestamps,
              ([intentId, updatedAt]) =>
                sql`
                UPDATE bot_home_file_write_intents
                SET updated_at = ${updatedAt}
                WHERE intent_id = ${intentId}
              `,
            ),
          ),
        );
        const tiedByIntentIdDesc = [conflictIntent.intentId, abandonIntent.intentId]
          .toSorted()
          .reverse();
        const ordered = yield* client[WS_METHODS.botHomeWriteIntentsList]({
          botId,
          includeClosed: true,
          limit: 3,
        });
        decodeWire(WS_METHODS.botHomeWriteIntentsList, ordered);
        assert.deepStrictEqual(
          ordered.intents.map((intent) => intent.intentId),
          [committedMeanwhile.intentId, freshIntent.intentId, tiedByIntentIdDesc[0]],
        );

        // The server default is 50 and the cap stays 200 with includeClosed.
        yield* database.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            Effect.forEach(
              Array.from({ length: 205 }, (_, index) => index),
              (index) =>
                sql`
                INSERT INTO bot_home_file_write_intents (
                  intent_id, bot_id, path, base_version, content, content_sha256,
                  client_request_id, execution_environment_id, execution_epoch, source,
                  status, attempt_count, created_at, updated_at
                ) VALUES (
                  ${`home-write-bulk-${String(index).padStart(3, "0")}`},
                  ${botId},
                  'MEMORY.md',
                  1,
                  'Bulk proposal\n',
                  'bulk-digest',
                  ${`bulk-request-${index}`},
                  ${String(environmentId)},
                  1,
                  'mcp',
                  'committed',
                  1,
                  '2025-01-01T00:00:00.000Z',
                  '2025-01-01T00:00:00.000Z'
                )
              `,
            ),
          ),
        );
        const defaultLimited = yield* client[WS_METHODS.botHomeWriteIntentsList]({
          botId,
          includeClosed: true,
        });
        decodeWire(WS_METHODS.botHomeWriteIntentsList, defaultLimited);
        assert.lengthOf(defaultLimited.intents, 50);
        const capped = yield* client[WS_METHODS.botHomeWriteIntentsList]({
          botId,
          includeClosed: true,
          limit: 500,
        });
        decodeWire(WS_METHODS.botHomeWriteIntentsList, capped);
        assert.lengthOf(capped.intents, 200);
        const stillOpenOnly = yield* client[WS_METHODS.botHomeWriteIntentsList]({ botId });
        decodeWire(WS_METHODS.botHomeWriteIntentsList, stillOpenOnly);
        assert.deepStrictEqual(stillOpenOnly.intents, []);
      }),
    ),
);

it.effect(
  "retries a pending Home write intent from the executor machine through the current Home over the bot RPC",
  () => {
    const requests: Array<Readonly<Record<string, unknown>>> = [];
    const fetchImpl: typeof fetch = async (_url, init) => {
      const payload = JSON.parse(String(init?.body ?? "{}")) as Readonly<Record<string, unknown>>;
      requests.push(payload);
      return new Response(
        JSON.stringify({ committed: true, revision: 2, replayed: requests.length > 1 }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };
    return withBotWsClient(
      [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      ({ client }) =>
        Effect.gen(function* () {
          const database = yield* BotDatabase.BotDatabase;
          const created = yield* client[WS_METHODS.botCreate]({ name: "Remote Intent Bot" });
          const botId = created.bot.botId;
          const initial = yield* client[WS_METHODS.botHomeFileWrite]({
            botId,
            path: "MEMORY.md",
            content: "Home v1\n",
            clientRequestId: "remote-home-1",
          });
          assert.equal(initial.revision, 1);
          yield* database.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql`
                INSERT INTO bot_coordinator_state (
                  bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
                  active_switch_id, home_machine_id
                ) VALUES (
                  ${botId}, 'machine-b', 2, 'active', NULL, '2026-12-23T00:00:00.000Z',
                  'switch-current', 'machine-h'
                )
                ON CONFLICT(bot_id) DO UPDATE SET
                  active_machine_id = excluded.active_machine_id,
                  active_epoch = excluded.active_epoch,
                  status = excluded.status,
                  pending_switch_id = excluded.pending_switch_id,
                  updated_at = excluded.updated_at,
                  active_switch_id = excluded.active_switch_id,
                  home_machine_id = excluded.home_machine_id
              `,
            ),
          );
          const intent = yield* database.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              BotHomeWriteIntent.recordBotHomeWriteIntent(sql, {
                botId,
                path: "MEMORY.md",
                baseVersion: 1,
                content: "From B\n",
                clientRequestId: "remote-intent-1",
                executionEnvironmentId: "machine-b",
                executionEpoch: 1,
                source: "mcp",
              }),
            ),
          );
          const retried = yield* client[WS_METHODS.botHomeWriteIntentRetry]({
            botId,
            intentId: intent.intentId,
          });
          decodeWire(WS_METHODS.botHomeWriteIntentRetry, retried);
          assert.equal(retried.intent.status, "committed");
          assert.equal(retried.intent.committedRevision, 2);
          assert.lengthOf(requests, 1);
          assert.equal(requests[0]?.["executionEpoch"], 2);
          assert.equal(requests[0]?.["switchId"], "switch-current");
          assert.equal(requests[0]?.["clientRequestId"], "remote-intent-1");
          assert.equal(
            (yield* client[WS_METHODS.botHomeFileRead]({ botId, path: "MEMORY.md" })).content,
            "From B\n",
          );
          const again = yield* client[WS_METHODS.botHomeWriteIntentRetry]({
            botId,
            intentId: intent.intentId,
          });
          assert.equal(again.intent.status, "committed");
          assert.lengthOf(requests, 1);
        }),
      {
        environmentId: EnvironmentId.make("machine-b"),
        peerLinks: {
          resolve: () =>
            Effect.succeed({
              link: {},
              url: "http://home.test",
              token: "peer-token",
              capabilities: {},
              fetchImpl,
            }),
        } as unknown as PeerLinks.PeerLinks["Service"],
      },
    );
  },
);

it.effect(
  "verifies commit status before abandoning a cross-machine Home write intent over the bot RPC",
  () => {
    const requests: Array<Readonly<Record<string, unknown>>> = [];
    let reachable = false;
    const fetchImpl: typeof fetch = async (_url, init) => {
      const payload = JSON.parse(String(init?.body ?? "{}")) as Readonly<Record<string, unknown>>;
      requests.push(payload);
      if (payload["clientRequestId"] === "intent-rpc-committed") {
        return new Response(JSON.stringify({ committed: true, revision: 2, replayed: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({ committed: false, reason: "version_conflict", currentVersion: 1 }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };
    return withBotWsClient(
      [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      ({ client }) =>
        Effect.gen(function* () {
          const database = yield* BotDatabase.BotDatabase;
          const created = yield* client[WS_METHODS.botCreate]({ name: "Remote Abandon Bot" });
          const botId = created.bot.botId;
          yield* client[WS_METHODS.botHomeFileWrite]({
            botId,
            path: "MEMORY.md",
            content: "Home v1\n",
            clientRequestId: "remote-abandon-home-1",
          });
          yield* database.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql`
                INSERT INTO bot_coordinator_state (
                  bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
                  active_switch_id, home_machine_id
                ) VALUES (
                  ${botId}, 'machine-b', 2, 'active', NULL, '2026-12-23T00:00:00.000Z',
                  'switch-current', 'machine-h'
                )
                ON CONFLICT(bot_id) DO UPDATE SET
                  active_machine_id = excluded.active_machine_id,
                  active_epoch = excluded.active_epoch,
                  status = excluded.status,
                  pending_switch_id = excluded.pending_switch_id,
                  updated_at = excluded.updated_at,
                  active_switch_id = excluded.active_switch_id,
                  home_machine_id = excluded.home_machine_id
              `,
            ),
          );
          const recordIntent = (clientRequestId: string, content: string) =>
            database.transaction(
              Effect.flatMap(SqlClient.SqlClient, (sql) =>
                BotHomeWriteIntent.recordBotHomeWriteIntent(sql, {
                  botId,
                  path: "MEMORY.md",
                  baseVersion: 1,
                  content,
                  clientRequestId,
                  executionEnvironmentId: "machine-b",
                  executionEpoch: 1,
                  source: "mcp",
                }),
              ),
            );
          const readIntentRow = (intentId: string) =>
            database.transaction(
              Effect.flatMap(SqlClient.SqlClient, (sql) =>
                BotHomeWriteIntent.readBotHomeWriteIntentById(sql, { botId, intentId }),
              ),
            );

          // Home unreachable: abandon is allowed with an explicit unverified note and no write.
          const unreachable = yield* recordIntent("intent-rpc-unreachable", "never delivered\n");
          const abandonedUnverified = yield* client[WS_METHODS.botHomeWriteIntentAbandon]({
            botId,
            intentId: unreachable.intentId,
            note: "drop",
          });
          decodeWire(WS_METHODS.botHomeWriteIntentAbandon, abandonedUnverified);
          assert.equal(abandonedUnverified.intent.status, "rejected");
          assert.include(abandonedUnverified.intent.lastError ?? "", "abandoned_by_owner: drop");
          assert.include(
            abandonedUnverified.intent.lastError ?? "",
            "commit status could not be verified",
          );
          assert.include(abandonedUnverified.intent.lastError ?? "", "提交状态未能核实");
          assert.lengthOf(requests, 0);

          reachable = true;

          // Home already committed this intent: abandon is refused and the row says committed.
          const committed = yield* recordIntent("intent-rpc-committed", "already on home\n");
          const refused = yield* Effect.exit(
            client[WS_METHODS.botHomeWriteIntentAbandon]({
              botId,
              intentId: committed.intentId,
              note: "no",
            }),
          );
          expectFailureTag(refused, "BotConflictError");
          const committedRow = yield* readIntentRow(committed.intentId);
          assert.equal(committedRow?.status, "committed");
          assert.equal(committedRow?.committedRevision, 2);
          assert.lengthOf(requests, 1);
          assert.equal(requests[0]?.["baseVersion"], Number.MAX_SAFE_INTEGER);
          assert.equal(
            (yield* client[WS_METHODS.botHomeFileRead]({ botId, path: "MEMORY.md" })).content,
            "Home v1\n",
          );

          // Home reachable but uncommitted: the status probe never commits, so abandon succeeds.
          const uncommitted = yield* recordIntent("intent-rpc-uncommitted", "never committed\n");
          const abandonedReachable = yield* client[WS_METHODS.botHomeWriteIntentAbandon]({
            botId,
            intentId: uncommitted.intentId,
            note: "not needed",
          });
          decodeWire(WS_METHODS.botHomeWriteIntentAbandon, abandonedReachable);
          assert.equal(abandonedReachable.intent.status, "rejected");
          assert.include(
            abandonedReachable.intent.lastError ?? "",
            "abandoned_by_owner: not needed",
          );
          assert.notInclude(abandonedReachable.intent.lastError ?? "", "could not be verified");
          assert.lengthOf(requests, 2);
          assert.equal(requests[1]?.["baseVersion"], Number.MAX_SAFE_INTEGER);
          assert.equal(
            (yield* client[WS_METHODS.botHomeFileRead]({ botId, path: "MEMORY.md" })).content,
            "Home v1\n",
          );
        }),
      {
        environmentId: EnvironmentId.make("machine-b"),
        peerLinks: {
          resolve: () =>
            reachable
              ? Effect.succeed({
                  link: {},
                  url: "http://home.test",
                  token: "peer-token",
                  capabilities: {},
                  fetchImpl,
                })
              : Effect.fail(
                  new PeerLinkError({
                    reason: "unknown_link",
                    message: "No peer link is stored for machine-h.",
                  }),
                ),
        } as unknown as PeerLinks.PeerLinks["Service"],
      },
    );
  },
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
      const repository = yield* BotRepository.BotRepository;
      yield* repository.createBot({ botId: "bot-1", name: "Control Bot" });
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
    assert.equal(tags.length, 106);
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

const withAutomationRuntime = <A, E>(
  use: (
    stateDir: string,
  ) => Effect.Effect<
    A,
    E,
    | BotRuntimeLayer.BotRuntimeServices
    | BotAutomationService.BotAutomationService
    | FileSystem.FileSystem
    | Path.Path
  >,
): Effect.Effect<A, E | PlatformError.PlatformError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bots-ws-rpc-auto-" });
    const runtime = BotRuntimeLayer.layerWithOptions({ stateDir, disabled: false }).pipe(
      Layer.orDie,
    );
    const layer = BotAutomationService.layerWithOptions({
      dispatch: () => Effect.void,
    }).pipe(Layer.provide(layerTestScheduler), Layer.provideMerge(runtime));
    return yield* use(stateDir).pipe(
      Effect.provide(layer),
      Effect.ensuring(
        Effect.gen(function* () {
          yield* BotRuntimeLayer.makeBotStateDirWritable(stateDir);
          yield* fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore);
        }).pipe(Effect.ignore),
      ),
      Effect.provideService(Path.Path, path),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

it.effect("lists chats, item comments and active waits over the bot RPC views", () =>
  withRuntime(() =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const repository = yield* BotRepository.BotRepository;
      const { bot, homeChat } = yield* bots.createBotBlank({ name: "Lists Bot" });
      const chats = yield* repository.listChats(bot.botId);
      assert.isAtLeast(chats.length, 1);
      decodeWire(WS_METHODS.botChatsList, { chats });

      const item = yield* bots.createItem({
        botId: bot.botId,
        chatId: homeChat.chatId,
        title: "List my comments",
      });
      yield* bots.addItemComment({
        itemId: item.itemId,
        authorKind: "bot",
        body: "Waiting on review.",
      });
      const comments = yield* repository.listItemComments(item.itemId);
      assert.equal(comments.length, 1);
      decodeWire(WS_METHODS.botItemCommentsList, { comments });

      yield* bots.upsertWait({
        botId: bot.botId,
        chatId: homeChat.chatId,
        itemId: item.itemId,
        kind: "decision",
        reason: "Ship the release?",
      });
      const waits = yield* repository.listActiveWaits({
        botId: bot.botId,
        itemId: item.itemId,
      });
      assert.equal(waits.length, 1);
      decodeWire(WS_METHODS.botWaitsList, { waits });
    }),
  ),
);

it.effect("reads a whole bot workspace with per-item comments and the change watermark", () =>
  withBotWsClient(
    [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
    ({ client }) =>
      Effect.gen(function* () {
        const created = yield* client[WS_METHODS.botCreate]({
          name: "Workspace Bot",
          clientRequestId: "workspace-create",
        });
        const botId = created.bot.botId;
        const chatId = created.homeChat.chatId;
        const item = yield* client[WS_METHODS.botItemCreate]({
          botId,
          chatId,
          title: "Fix the login regression",
        });
        const itemId = item.item.itemId;
        yield* client[WS_METHODS.botItemCommentAdd]({
          itemId,
          authorKind: "owner",
          body: "Start with the API.",
        });
        yield* client[WS_METHODS.botItemCommentAdd]({
          itemId,
          authorKind: "owner",
          body: "Then the UI.",
        });
        const wait = yield* client[WS_METHODS.botWaitUpsert]({
          botId,
          chatId,
          reason: "Ship the fix?",
        });
        const side = yield* client[WS_METHODS.botSideChatOpen]({
          botId,
          title: "Rollout plan",
        });
        yield* client[WS_METHODS.botSideChatClose]({
          botId,
          chatId: side.chat.chatId,
          reason: "closed",
        });

        const snapshot = yield* client[WS_METHODS.botWorkspaceGet]({ botId });
        decodeWire(WS_METHODS.botWorkspaceGet, snapshot);
        assert.equal(snapshot.bot.botId, botId);
        assert.equal(snapshot.homeChat.chatId, chatId);
        assert.equal(String(snapshot.homeChat.threadId), "thread:bot-ws-native");
        assert.equal(String(snapshot.homeChat.environmentId), String(environmentId));
        assert.deepEqual(
          snapshot.chats.map((chat) => chat.chatId),
          [chatId],
        );
        assert.deepEqual(
          snapshot.items.map((entry) => entry.itemId),
          [itemId],
        );
        // Timestamps are millisecond-precision, so two comments added in the same millisecond
        // tie and the repository's comment-id tiebreak is arbitrary. Order is only asserted
        // as "never decreasing", which is the invariant the repository guarantees.
        const comments = snapshot.itemCommentsByItemId[itemId] ?? [];
        assert.lengthOf(comments, 2);
        assert.deepEqual(
          comments.map((comment) => comment.body).toSorted(),
          ["Start with the API.", "Then the UI."].toSorted(),
        );
        assert.isTrue(
          comments.every(
            (comment, index) => index === 0 || comments[index - 1]!.createdAt <= comment.createdAt,
          ),
        );
        assert.deepEqual(
          snapshot.waits.map((entry) => entry.waitId),
          [wait.wait.waitId],
        );
        assert.deepEqual(snapshot.groups, []);
        assert.deepEqual(snapshot.workers, []);
        assert.isAtLeast(snapshot.changeSeq, 1);

        // The snapshot is read-only: a second read appends no change rows and opens no chat.
        const snapshotAgain = yield* client[WS_METHODS.botWorkspaceGet]({ botId });
        assert.equal(snapshotAgain.changeSeq, snapshot.changeSeq);
        assert.equal(snapshotAgain.homeChat.chatId, snapshot.homeChat.chatId);

        const withClosed = yield* client[WS_METHODS.botWorkspaceGet]({
          botId,
          includeClosedChats: true,
        });
        assert.deepEqual(
          withClosed.chats.map((chat) => chat.chatId).toSorted(),
          [chatId, side.chat.chatId].toSorted(),
        );

        const limited = yield* client[WS_METHODS.botWorkspaceGet]({ botId, itemCommentLimit: 1 });
        const limitedComments = limited.itemCommentsByItemId[itemId] ?? [];
        assert.lengthOf(limitedComments, 1);
        assert.include(["Start with the API.", "Then the UI."], limitedComments[0]!.body);
        const withoutComments = yield* client[WS_METHODS.botWorkspaceGet]({
          botId,
          itemCommentLimit: 0,
        });
        assert.deepEqual(withoutComments.itemCommentsByItemId[itemId], []);

        yield* client[WS_METHODS.botItemUpdate]({ itemId, status: "done" });
        const openOnly = yield* client[WS_METHODS.botWorkspaceGet]({ botId });
        assert.deepEqual(openOnly.items, []);
        const allItems = yield* client[WS_METHODS.botWorkspaceGet]({
          botId,
          includeAllItems: true,
        });
        assert.deepEqual(
          allItems.items.map((entry) => entry.itemId),
          [itemId],
        );

        const missing = yield* Effect.exit(
          client[WS_METHODS.botWorkspaceGet]({ botId: "bot-workspace-missing" }),
        );
        expectFailureTag(missing, "BotNotFoundError");
      }),
    { nativeConversation: true },
  ),
);

it.effect(
  "keeps a finished result whose delivery never confirmed findable in the workspace view",
  () =>
    withBotWsClient(stage2Scopes, ({ client }) =>
      Effect.gen(function* () {
        const created = yield* client[WS_METHODS.botCreate]({ name: "Undelivered Bot" });
        const botId = created.bot.botId;
        const threadId = String(created.homeChat.threadId);
        const runOutcomes = yield* BotRunOutcomeService.BotRunOutcomeService;
        const reviewed = yield* runOutcomes.registerPending({
          botId,
          environmentId: String(environmentId),
          threadId,
          commandId: "cmd-undelivered-reviewed",
          runId: "run-undelivered-reviewed",
          consumerKind: "connector",
          consumerRef: { platform: "telegram", accountId: "tg", inboundEventId: "e1" },
        });
        yield* runOutcomes.settleOutcome({
          outcomeId: reviewed.outcomeId,
          resultState: "success",
          finalText: "Already sent, cannot be proven",
        });
        // A delivery that gave up keeps the verdict and is flagged for review.
        yield* runOutcomes.reconcileOutcomes({
          environmentId: String(environmentId),
          readProjection: () => Effect.succeed(null),
          deliverers: {
            connector: () =>
              Effect.succeed({
                status: "permanent_failure" as const,
                errorCode: "unknown_outcome_requires_review",
                errorMessage: "The platform cannot confirm the send.",
              }),
          },
        });
        const owed = yield* runOutcomes.registerPending({
          botId,
          environmentId: String(environmentId),
          threadId,
          commandId: "cmd-undelivered-owed",
          runId: "run-undelivered-owed",
          consumerKind: "automation",
          consumerRef: { automationRunId: "run-undelivered-owed" },
        });
        yield* runOutcomes.settleOutcome({
          outcomeId: owed.outcomeId,
          resultState: "success",
          finalText: "The answer that never reached the chat",
        });
        // A forwarded tidy-up's reply is its memory ops, applied on H by its own deliverer: it is
        // never a chat reply the owner missed, even in the window before the reconciler runs.
        const tidy = yield* runOutcomes.registerPending({
          botId,
          environmentId: String(environmentId),
          threadId,
          commandId: "cmd-undelivered-tidy",
          runId: "run-undelivered-tidy",
          consumerKind: "automation",
          consumerRef: {
            kind: "tidy-up",
            botId,
            chatId: `proactive:tidy-up:${botId}`,
            baseVersion: 0,
            clientRequestId: "proactive-tidy:undelivered",
          },
        });
        yield* runOutcomes.settleOutcome({
          outcomeId: tidy.outcomeId,
          resultState: "success",
          finalText: '[{"op":"retire","line":"L1#abcd","reason":"stale"}]',
        });

        const snapshot = yield* client[WS_METHODS.botWorkspaceGet]({ botId });
        decodeWire(WS_METHODS.botWorkspaceGet, snapshot);
        const rows = snapshot.undeliveredResults ?? [];
        const byId = new Map(rows.map((row) => [row.outcomeId, row]));
        // The owed row is still scheduled for a retry.
        assert.equal(byId.get(owed.outcomeId)?.finalText, "The answer that never reached the chat");
        assert.equal(byId.get(owed.outcomeId)?.deliveryState, "owed");
        // The connector row stopped automatic delivery and waits for the owner.
        assert.equal(byId.get(reviewed.outcomeId)?.deliveryState, "waiting_for_review");
        assert.equal(byId.get(reviewed.outcomeId)?.finalText, "Already sent, cannot be proven");
        assert.equal(byId.get(reviewed.outcomeId)?.resultState, "success");
        // A forwarded tidy-up's reply is memory ops applied on Home, not a chat message the owner
        // missed: it must never be listed as an owed delivery carrying raw ops JSON.
        assert.isUndefined(
          byId.get(tidy.outcomeId),
          "a forwarded tidy-up outcome is not an undelivered chat reply",
        );

        // A delivered result leaves the list: its receipt is no longer missing.
        yield* runOutcomes.reconcileOutcomes({
          environmentId: String(environmentId),
          readProjection: () => Effect.succeed(null),
          deliverers: {
            automation: () => Effect.succeed({ status: "delivered" as const }),
          },
        });
        const afterDelivery = yield* client[WS_METHODS.botWorkspaceGet]({ botId });
        const deliveredIds = (afterDelivery.undeliveredResults ?? []).map((row) => row.outcomeId);
        assert.notInclude(deliveredIds, owed.outcomeId);
        assert.include(deliveredIds, reviewed.outcomeId);
      }),
    ),
);

it.effect(
  "M1: undeliveredResults hides clean tidy-ups but surfaces failed and permanently failed ones",
  () =>
    withBotWsClient(stage2Scopes, ({ client }) =>
      Effect.gen(function* () {
        const created = yield* client[WS_METHODS.botCreate]({ name: "Tidy Visibility Bot" });
        const botId = created.bot.botId;
        const threadId = String(created.homeChat.threadId);
        const runOutcomes = yield* BotRunOutcomeService.BotRunOutcomeService;
        const registerTidy = (suffix: string) =>
          runOutcomes.registerPending({
            botId,
            environmentId: String(environmentId),
            threadId,
            commandId: `cmd-tidy-${suffix}`,
            runId: `run-tidy-${suffix}`,
            consumerKind: "automation",
            consumerRef: {
              kind: "tidy-up",
              botId,
              chatId: `proactive:tidy-up:${botId}`,
              baseVersion: 0,
              clientRequestId: `proactive-tidy-${suffix}`,
            },
          });
        const clean = yield* registerTidy("clean");
        yield* runOutcomes.settleOutcome({
          outcomeId: clean.outcomeId,
          resultState: "success",
          finalText: "[]",
        });
        const failed = yield* registerTidy("failed");
        yield* runOutcomes.settleOutcome({
          outcomeId: failed.outcomeId,
          resultState: "failed",
          errorCode: "tidy_up_apply_failed",
          errorMessage: "Could not apply tidy-up ops.",
          finalText: "Tidy-up failed",
        });
        const permanent = yield* registerTidy("permanent");
        yield* runOutcomes.settleOutcome({
          outcomeId: permanent.outcomeId,
          resultState: "success",
          finalText: '[{"op":"retire","line":"L1#abcd","reason":"stale"}]',
        });
        yield* runOutcomes.reconcileOutcomes({
          environmentId: String(environmentId),
          readProjection: () => Effect.succeed(null),
          deliverers: {
            automation: (outcome) =>
              outcome.outcomeId === permanent.outcomeId
                ? Effect.succeed({
                    status: "permanent_failure" as const,
                    errorCode: "tidy_up_base_version_conflict",
                    errorMessage: "The memory base version moved.",
                  })
                : Effect.succeed({
                    status: "retry" as const,
                    errorCode: "deferred_for_test",
                    errorMessage: "Left owed for this test.",
                  }),
          },
        });
        const snapshot = yield* client[WS_METHODS.botWorkspaceGet]({ botId });
        decodeWire(WS_METHODS.botWorkspaceGet, snapshot);
        const rows = snapshot.undeliveredResults ?? [];
        const byId = new Map(rows.map((row) => [row.outcomeId, row]));
        assert.isUndefined(byId.get(clean.outcomeId));
        assert.equal(byId.get(failed.outcomeId)?.resultState, "failed");
        assert.equal(byId.get(failed.outcomeId)?.deliveryState, "owed");
        assert.equal(byId.get(permanent.outcomeId)?.resultState, "success");
        assert.equal(byId.get(permanent.outcomeId)?.deliveryState, "waiting_for_review");
        assert.equal(byId.get(permanent.outcomeId)?.errorCode, "tidy_up_base_version_conflict");
      }),
    ),
);

it.effect("streams bot_changes from a cursor after create, home writes and delete", () =>
  withBotWsClient([AuthOrchestrationReadScope, AuthOrchestrationOperateScope], ({ client }) =>
    Effect.gen(function* () {
      const empty = yield* client[WS_METHODS.botChangesList]({ sinceSeq: 0 });
      decodeWire(WS_METHODS.botChangesList, empty);
      assert.equal(empty.latestSeq, 0);
      assert.deepEqual(empty.changes, []);
      assert.isFalse(empty.resetRequired);

      const created = yield* client[WS_METHODS.botCreate]({
        name: "Change Bot",
        clientRequestId: "change-create",
      });
      const botId = created.bot.botId;
      const afterCreate = yield* client[WS_METHODS.botChangesList]({ sinceSeq: 0 });
      const createdChange = afterCreate.changes.find(
        (change) => change.resourceKind === "bot" && change.resourceId === botId,
      );
      assert.isDefined(createdChange);
      assert.isFalse(createdChange?.deleted);
      assert.equal(createdChange?.botId, botId);
      assert.isAtLeast(afterCreate.latestSeq, createdChange?.seq ?? 0);
      const cursor = afterCreate.latestSeq;

      yield* client[WS_METHODS.botHomeFileWrite]({
        botId,
        path: "MEMORY.md",
        content: "Remember the login regression.\n",
        clientRequestId: "change-home-1",
      });
      const afterWrite = yield* client[WS_METHODS.botChangesList]({ sinceSeq: cursor });
      const homeChange = afterWrite.changes.find((change) => change.resourceKind === "home_file");
      assert.equal(homeChange?.resourceId, `${botId}:MEMORY.md`);
      assert.equal(homeChange?.version, 1);
      assert.isFalse(homeChange?.deleted);
      assert.isTrue((homeChange?.seq ?? 0) > cursor);

      const changeItem = yield* client[WS_METHODS.botItemCreate]({
        botId,
        chatId: created.homeChat.chatId,
        title: "Worker change item",
      });
      const changeItemId = changeItem.item.itemId;
      const handoff = yield* BotHandoffService.BotHandoffService;
      const dispatched = yield* handoff.dispatchWorkerForItem({
        botId,
        itemId: changeItemId,
        chatId: created.homeChat.chatId,
        workerEnvironmentId: environmentId,
        workerThreadId: ThreadId.make("thread:change-worker"),
        commandId: "command:change-worker",
        payload: { prompt: "Work the change item" },
        botEpoch: created.bot.activeEpoch,
        idempotencyKey: "change-worker-dispatch",
      });
      const reported = yield* handoff.routeWorkerReport({
        botId,
        workerId: dispatched.workerId,
        kind: "completed",
        clientRequestId: "change-worker-report",
        body: "Finished the change item",
      });
      assert.isTrue(reported.ok);
      const afterWorker = yield* client[WS_METHODS.botChangesList]({
        sinceSeq: afterWrite.latestSeq,
        botId,
      });
      const itemChanges = afterWorker.changes.filter(
        (change) =>
          change.resourceKind === "item" && change.resourceId === `worker:${dispatched.workerId}`,
      );
      assert.isAtLeast(itemChanges.length, 2);
      assert.isTrue(itemChanges.every((change) => change.botId === botId));
      assert.isTrue((itemChanges[0]?.seq ?? 0) > afterWrite.latestSeq);
      assert.isTrue((itemChanges[1]?.seq ?? 0) > (itemChanges[0]?.seq ?? 0));

      const other = yield* client[WS_METHODS.botCreate]({
        name: "Other Change Bot",
        clientRequestId: "change-create-2",
      });
      const scoped = yield* client[WS_METHODS.botChangesList]({ sinceSeq: cursor, botId });
      assert.isAbove(scoped.changes.length, 0);
      assert.isTrue(scoped.changes.every((change) => change.botId === botId));
      assert.isTrue(scoped.changes.some((change) => change.resourceId === `${botId}:MEMORY.md`));
      assert.isFalse(scoped.changes.some((change) => change.botId === other.bot.botId));

      const firstPage = yield* client[WS_METHODS.botChangesList]({ sinceSeq: 0, limit: 1 });
      assert.lengthOf(firstPage.changes, 1);
      assert.equal(firstPage.changes[0]?.seq, 1);
      assert.isAtLeast(firstPage.latestSeq, 1);

      // F3: a bot_managed worker thread intentionally blocks delete even after a completed report;
      // release its control to the user so the Bot can be deleted cleanly.
      const control = yield* ThreadControlStore.ThreadControlStore;
      yield* control.takeOverByUser(environmentId, ThreadId.make("thread:change-worker"));

      const beforeDelete = (yield* client[WS_METHODS.botChangesList]({ sinceSeq: 0 })).latestSeq;
      const deleted = yield* client[WS_METHODS.botDelete]({ botId });
      assert.isTrue(deleted.deleted);
      const afterDelete = yield* client[WS_METHODS.botChangesList]({
        sinceSeq: beforeDelete,
      });
      const deletedChange = afterDelete.changes.find(
        (change) => change.resourceKind === "bot" && change.resourceId === botId,
      );
      assert.isTrue(deletedChange?.deleted);
      assert.equal(deletedChange?.botId, botId);

      const ahead = yield* client[WS_METHODS.botChangesList]({
        sinceSeq: afterDelete.latestSeq + 5,
      });
      assert.isTrue(ahead.resetRequired);
      assert.deepEqual(ahead.changes, []);
      assert.equal(ahead.latestSeq, afterDelete.latestSeq);
    }),
  ),
);

it.effect("MCP item, comment and wait mutations append bot_changes for live refresh", () =>
  withRuntime(() =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const mcp = yield* BotMcpService.BotMcpService;
      const database = yield* BotDatabase.BotDatabase;
      const { bot, homeChat } = yield* bots.createBotBlank({ name: "MCP Changes Bot" });
      const mcpThreadId = ThreadId.make("thread:mcp-changes-home");
      const providerSessionId = "session-mcp-changes";
      const bindingId = `chat:${homeChat.chatId}:g1`;
      yield* database.transaction(
        Effect.flatMap(SqlClient.SqlClient, (sql) =>
          Effect.gen(function* () {
            const nowIso = DateTime.formatIso(yield* DateTime.now);
            yield* sql`
              UPDATE chat_bindings
              SET is_current = 0
              WHERE chat_id = ${homeChat.chatId} AND is_current = 1
            `;
            yield* sql`
              INSERT INTO chat_bindings (
                chat_id, generation, bot_id, environment_id, thread_id, status,
                operation_id, is_current, failure_json, created_at, updated_at
              ) VALUES (
                ${homeChat.chatId}, 1, ${bot.botId}, ${String(environmentId)},
                ${String(mcpThreadId)}, 'ready', NULL, 1, NULL, ${nowIso}, ${nowIso}
              )
              ON CONFLICT (chat_id, generation) DO UPDATE SET
                bot_id = excluded.bot_id,
                environment_id = excluded.environment_id,
                thread_id = excluded.thread_id,
                status = excluded.status,
                is_current = excluded.is_current,
                updated_at = excluded.updated_at
            `;
            yield* BotMcpService.issueBotSessionBindingWithSql(sql, {
              botId: bot.botId,
              environmentId: String(environmentId),
              threadId: String(mcpThreadId),
              providerInstanceId: "codex",
              providerSessionId,
              bindingId,
              botEpoch: bot.activeEpoch,
              roleKind: "conversation",
              controlVersion: 0,
            });
          }),
        ),
      );
      const scope = {
        environmentId,
        requestNamespace: providerSessionId,
        thread: {
          threadId: mcpThreadId,
          providerInstanceId: ProviderInstanceId.make("codex"),
          providerSessionId,
        },
        client: undefined,
        issuedAt: 0,
        capabilities: new Set(["orchestration"] as const),
      } as never;
      const readChanges = (resourceKind: "item" | "wait", resourceId: string) =>
        database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{
                readonly resource_kind: string;
                readonly resource_id: string;
                readonly bot_id: string;
                readonly version: number;
                readonly deleted: number;
              }>`
              SELECT resource_kind, resource_id, bot_id, version, deleted
              FROM bot_changes
              WHERE resource_kind = ${resourceKind} AND resource_id = ${resourceId}
              ORDER BY seq ASC
            `,
          ),
        );

      const createdItem = yield* mcp.createItem(scope, {
        clientRequestId: "mcp-change-item-create",
        title: "MCP item",
      });
      const itemId = createdItem.item.itemId;
      const afterCreate = yield* readChanges("item", itemId);
      assert.lengthOf(afterCreate, 1);
      assert.equal(afterCreate[0]?.bot_id, bot.botId);
      assert.equal(afterCreate[0]?.version, 1);
      assert.equal(afterCreate[0]?.deleted, 0);

      const updated = yield* mcp.updateItem(scope, {
        itemId,
        expectedVersion: createdItem.item.version,
        title: "MCP item updated",
      });
      assert.equal(updated.item.version, 2);
      const afterUpdate = yield* readChanges("item", itemId);
      assert.lengthOf(afterUpdate, 2);
      assert.equal(afterUpdate[1]?.version, 2);

      yield* mcp.addItemComment(scope, {
        itemId,
        clientRequestId: "mcp-change-item-comment",
        body: "MCP comment",
      });
      const afterComment = yield* readChanges("item", itemId);
      assert.lengthOf(afterComment, 3);
      assert.equal(afterComment[2]?.version, 2);

      const wait = yield* mcp.upsertWait(scope, {
        itemId,
        chatId: homeChat.chatId,
        kind: "decision",
        reason: "Ship it?",
      });
      const afterWait = yield* readChanges("wait", wait.wait.waitId);
      assert.lengthOf(afterWait, 1);
      assert.equal(afterWait[0]?.bot_id, bot.botId);
      assert.equal(afterWait[0]?.version, 1);

      yield* mcp.resolveWait(scope, {
        waitId: wait.wait.waitId,
        status: "resolved",
        resolution: "ship",
      });
      const afterResolve = yield* readChanges("wait", wait.wait.waitId);
      assert.lengthOf(afterResolve, 2);

      const asked = yield* mcp.askOwner(scope, {
        title: "Ask owner about rollout",
        question: "Roll out now?",
        clientRequestId: "mcp-change-ask",
        chatId: homeChat.chatId,
      });
      assert.isNotNull(asked.wait);
      const askedItemChanges = yield* readChanges("item", asked.item.itemId);
      assert.lengthOf(askedItemChanges, 1);
      assert.equal(askedItemChanges[0]?.version, 1);
      if (asked.wait !== null) {
        const askedWaitChanges = yield* readChanges("wait", asked.wait.waitId);
        assert.lengthOf(askedWaitChanges, 1);
      }
    }),
  ),
);

it.effect("hands off a thread, creates the goal item and lists the dispatched worker", () =>
  withRuntime(() =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const handoff = yield* BotHandoffService.BotHandoffService;
      const target = yield* bots.createBotBlank({ name: "Handoff Target" });
      const result = yield* handoff.handOffThread({
        sourceEnvironmentId: environmentId,
        sourceThreadId: ThreadId.make("thread:handoff-ws-source"),
        messagePosition: 2,
        target: { kind: "existing", botId: target.bot.botId },
        goal: "Finish the migration",
        clientRequestId: "ws-handoff-1",
        notifyBot: (notification) => Effect.succeed(`session:${notification.handoffId}`),
      });
      assert.isFalse(result.replayed);
      decodeWire(WS_METHODS.botHandoffThread, result);
      assert.notEqual(result.itemId, null);
      const itemId = result.itemId;
      if (itemId === null) throw new Error("expected handoff item");

      const replay = yield* handoff.handOffThread({
        sourceEnvironmentId: environmentId,
        sourceThreadId: ThreadId.make("thread:handoff-ws-source"),
        messagePosition: 2,
        target: { kind: "existing", botId: target.bot.botId },
        goal: "Finish the migration",
        clientRequestId: "ws-handoff-1",
        notifyBot: () => Effect.succeed("unused"),
      });
      assert.isTrue(replay.replayed);
      assert.equal(replay.handoffId, result.handoffId);

      const workerEnvironment = EnvironmentId.make("environment:worker");
      yield* handoff.dispatchWorkerForItem({
        botId: target.bot.botId,
        itemId,
        chatId: result.chatId,
        workerEnvironmentId: workerEnvironment,
        workerThreadId: ThreadId.make("thread:worker-1"),
        commandId: "command:worker-1",
        payload: { prompt: "Run the migration" },
        botEpoch: target.bot.activeEpoch,
        idempotencyKey: "worker-dispatch-1",
      });
      const workers = yield* handoff.listWorkers({ botId: target.bot.botId });
      assert.equal(workers.length, 1);
      assert.isTrue((workers[0]?.workerId.length ?? 0) > 0);
      decodeWire(WS_METHODS.botWorkersList, { workers });
    }),
  ),
);

it.effect(
  "upserts, lists, pauses, resumes and runs automations and rejects an invalid timezone",
  () =>
    withAutomationRuntime(() =>
      Effect.gen(function* () {
        const bots = yield* BotService.BotService;
        const repository = yield* BotRepository.BotRepository;
        const automations = yield* BotAutomationService.BotAutomationService;
        const { bot } = yield* bots.createBotBlank({ name: "Automation Bot" });

        const saved = yield* automations.saveAutomation({
          automationId: "auto-ws-1",
          botId: bot.botId,
          name: "Daily triage",
          schedule: "FREQ=DAILY;BYHOUR=9",
          timeZone: "America/New_York",
          config: { prompt: "Triage new issues" },
        });
        assert.equal(saved.timeZone, "America/New_York");
        decodeWire(WS_METHODS.botAutomationsUpsert, { automation: saved });

        const listed = yield* repository.listAutomations(bot.botId);
        assert.equal(listed.length, 1);
        decodeWire(WS_METHODS.botAutomationsList, { automations: listed });

        const paused = yield* automations.setAutomationEnabled("auto-ws-1", false);
        assert.equal(paused.enabled, false);
        assert.equal(paused.status, "paused");
        decodeWire(WS_METHODS.botAutomationsPause, { automation: paused });

        const resumed = yield* automations.setAutomationEnabled("auto-ws-1", true);
        assert.equal(resumed.enabled, true);
        assert.equal(resumed.status, "active");
        decodeWire(WS_METHODS.botAutomationsResume, { automation: resumed });

        const run = yield* automations.runNow("auto-ws-1");
        assert.equal(run.automationId, "auto-ws-1");
        decodeWire(WS_METHODS.botAutomationsRunNow, { run });

        const invalid = yield* Effect.exit(
          automations.saveAutomation({
            botId: bot.botId,
            name: "Bad zone",
            timeZone: "Mars/Olympus",
            config: { prompt: "Nope" },
          }),
        );
        assert.isTrue(Exit.isFailure(invalid));
        if (Exit.isFailure(invalid)) {
          const error = Option.getOrUndefined(Cause.findErrorOption(invalid.cause));
          assert.isDefined(error);
          if (error !== undefined) {
            const mapped = BotRuntimeLayer.toBotRpcError(error);
            assert.equal(mapped._tag, "BotValidationError");
            if (mapped._tag === "BotValidationError") {
              assert.equal(mapped.field, "timeZone");
            }
          }
        }
      }),
    ),
);

it.effect("M2: hides the internal PR watch wake channel from user automation lists", () =>
  withBotWsClient(stage2Scopes, ({ client }) =>
    Effect.gen(function* () {
      const created = yield* client[WS_METHODS.botCreate]({ name: "Automation Visibility Bot" });
      const botId = created.bot.botId;
      const repository = yield* BotRepository.BotRepository;
      const automations = yield* BotAutomationService.BotAutomationService;
      const internalId = `auto-pr-watch:${botId}`;
      yield* repository.upsertAutomation({
        automationId: internalId,
        botId,
        kind: "event",
        name: "Pull request watch",
        timeZone: "UTC",
        enabled: true,
        eventSource: "github",
        config: { prompt: "Watch pull requests." },
      });
      yield* repository.upsertAutomation({
        automationId: "auto-user-visible",
        botId,
        name: "Daily triage",
        schedule: "FREQ=DAILY;BYHOUR=9",
        timeZone: "UTC",
        config: { prompt: "Triage new issues." },
      });
      const listed = yield* client[WS_METHODS.botAutomationsList]({ botId });
      decodeWire(WS_METHODS.botAutomationsList, listed);
      assert.deepEqual(
        listed.automations.map((automation) => automation.automationId),
        ["auto-user-visible"],
      );
      const workspace = yield* client[WS_METHODS.botWorkspaceGet]({ botId });
      decodeWire(WS_METHODS.botWorkspaceGet, workspace);
      assert.deepEqual(
        workspace.automations.map((automation) => automation.automationId),
        ["auto-user-visible"],
      );
      const internalList = yield* automations.listAutomations(botId);
      assert.deepEqual(
        internalList.map((automation) => automation.automationId).toSorted(),
        ["auto-user-visible", internalId].toSorted(),
      );
    }),
  ),
);

it.effect("connects, lists and disconnects connector accounts", () =>
  withRuntime(() =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const connectors = yield* LocalConnectorHostService.LocalConnectorHostService;
      const { bot } = yield* bots.createBotBlank({ name: "Connector Bot" });

      const account = yield* connectors.connectAccount({
        accountId: "connector-account-1",
        botId: bot.botId,
        platform: "telegram",
        externalAccountId: "connector-account-1",
        displayName: "Telegram Bot",
        pairingCode: "pair-1",
        allowedSenderIds: ["owner-1"],
      });
      assert.equal(account.accountId, "connector-account-1");
      assert.equal(account.status, "configured");
      decodeWire(WS_METHODS.botConnectorsConnect, { account });

      const accounts = yield* connectors.listAccounts({ botId: bot.botId, platform: "telegram" });
      assert.equal(accounts.length, 1);
      assert.equal(accounts[0]?.status, "configured");
      decodeWire(WS_METHODS.botConnectorsList, { accounts });

      const disconnected = yield* connectors.disconnectAccount("connector-account-1");
      assert.equal(disconnected.status, "revoked");
      decodeWire(WS_METHODS.botConnectorsDisconnect, { account: disconnected });
    }),
  ),
);

it.effect("creates a group, opens a thread, routes a message and stops the run", () =>
  withRuntime(() =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const groups = yield* BotGroupService.BotGroupService;
      const first = yield* bots.createBotBlank({ name: "First Group Bot" });
      const second = yield* bots.createBotBlank({ name: "Second Group Bot" });

      const group = yield* groups.createGroup({
        name: "Release Room",
        members: [{ botId: first.bot.botId }, { botId: second.bot.botId }],
      });
      decodeWire(WS_METHODS.botGroupsCreate, { group });

      const listed = yield* groups.listGroups();
      assert.equal(listed.length, 1);
      decodeWire(WS_METHODS.botGroupsList, { groups: listed });

      const thread = yield* groups.newThread({ groupId: group.id, title: "Ship it" });
      decodeWire(WS_METHODS.botGroupsThreadNew, { thread });

      const routed = yield* groups.sendMessage({
        groupId: group.id,
        threadId: thread.id,
        senderKind: "user",
        text: `@${first.bot.botId} please check the build`,
        clientRequestId: "group-msg-1",
      });
      assert.equal(routed.replayed, false);
      decodeWire(WS_METHODS.botGroupsMessageSend, routed);

      const stopped = yield* groups.stopGroupRun(group.id, thread.id);
      assert.equal(stopped.groupId, group.id);
      decodeWire(WS_METHODS.botGroupsRunStop, stopped);

      assert.isTrue(yield* groups.deleteThread({ groupId: group.id, threadId: thread.id }));
      decodeWire(WS_METHODS.botGroupsThreadDelete, {
        groupId: group.id,
        threadId: thread.id,
        deleted: true,
      });
      assert.isFalse(yield* groups.deleteThread({ groupId: group.id, threadId: thread.id }));
    }),
  ),
);

it.effect(
  "creates a group with its initial topic atomically and keeps old create callers working",
  () =>
    withBotWsClient(stage2Scopes, ({ client }) =>
      Effect.gen(function* () {
        const createdBot = yield* client[WS_METHODS.botCreate]({
          name: "Atomic Room Bot",
          clientRequestId: "atomic-room-bot",
        });
        const botId = createdBot.bot.botId;
        const first = yield* client[WS_METHODS.botGroupsCreate]({
          id: "atomic-room",
          name: "Atomic Room",
          memberBotIds: [botId],
          initialTopicTitle: "General",
        });
        decodeWire(WS_METHODS.botGroupsCreate, first);
        assert.equal(first.group.id, "atomic-room");
        assert.deepEqual(first.group.memberBotIds, [botId]);
        assert.equal(first.initialThread?.groupId, "atomic-room");
        assert.equal(first.initialThread?.title, "General");

        const retry = yield* client[WS_METHODS.botGroupsCreate]({
          id: "atomic-room",
          name: "Atomic Room",
          memberBotIds: [botId],
          initialTopicTitle: "General",
        });
        decodeWire(WS_METHODS.botGroupsCreate, retry);
        assert.equal(retry.group.id, first.group.id);
        assert.equal(retry.initialThread?.id, first.initialThread?.id);
        const threads = yield* client[WS_METHODS.botGroupsThreadsList]({
          groupId: first.group.id,
        });
        assert.lengthOf(threads.threads, 1);

        const oldCaller = yield* client[WS_METHODS.botGroupsCreate]({
          name: "Old Caller Room",
          memberBotIds: [botId],
        });
        decodeWire(WS_METHODS.botGroupsCreate, oldCaller);
        assert.isUndefined(oldCaller.initialThread);
        const oldThreads = yield* client[WS_METHODS.botGroupsThreadsList]({
          groupId: oldCaller.group.id,
        });
        assert.lengthOf(oldThreads.threads, 0);

        const existingEmpty = yield* client[WS_METHODS.botGroupsCreate]({
          id: "existing-empty-room",
          name: "Existing Empty Room",
          memberBotIds: [botId],
        });
        decodeWire(WS_METHODS.botGroupsCreate, existingEmpty);
        const backfill = yield* client[WS_METHODS.botGroupsCreate]({
          id: "existing-empty-room",
          name: "Changed Name",
          memberBotIds: [botId],
          initialTopicTitle: "General",
        });
        decodeWire(WS_METHODS.botGroupsCreate, backfill);
        assert.equal(backfill.group.name, "Existing Empty Room");
        assert.isUndefined(backfill.initialThread);
        const emptyThreads = yield* client[WS_METHODS.botGroupsThreadsList]({
          groupId: "existing-empty-room",
        });
        assert.lengthOf(emptyThreads.threads, 0);

        const invalid = yield* Effect.exit(
          client[WS_METHODS.botGroupsCreate]({
            id: "invalid-title-room",
            name: "Invalid Title Room",
            memberBotIds: [botId],
            initialTopicTitle: "   ",
          }),
        );
        assert.isTrue(Exit.isFailure(invalid));
        const listed = yield* client[WS_METHODS.botGroupsList]({});
        assert.isUndefined(listed.groups.find((group) => group.id === "invalid-title-room"));
      }),
    ),
);

it.effect("paginates group threads and messages with keyset cursors over the bot RPCs", () =>
  withBotWsClient(stage2Scopes, ({ client }) =>
    Effect.gen(function* () {
      const created = yield* client[WS_METHODS.botCreate]({
        name: "Group Page Bot",
        clientRequestId: "group-page-create",
      });
      const botId = created.bot.botId;
      const group = yield* client[WS_METHODS.botGroupsCreate]({
        name: "Paged Room",
        memberBotIds: [botId],
      });
      const groupId = group.group.id;
      assert.deepEqual(group.group.memberBotIds, [botId]);
      const listedGroups = yield* client[WS_METHODS.botGroupsList]({});
      decodeWire(WS_METHODS.botGroupsList, listedGroups);
      assert.deepEqual(listedGroups.groups.find((entry) => entry.id === groupId)?.memberBotIds, [
        botId,
      ]);
      const threadA = yield* client[WS_METHODS.botGroupsThreadNew]({ groupId, title: "Alpha" });
      const threadB = yield* client[WS_METHODS.botGroupsThreadNew]({ groupId, title: "Beta" });
      const threadC = yield* client[WS_METHODS.botGroupsThreadNew]({ groupId, title: "Gamma" });

      const firstThreads = yield* client[WS_METHODS.botGroupsThreadsList]({
        groupId,
        limit: 2,
      });
      decodeWire(WS_METHODS.botGroupsThreadsList, firstThreads);
      assert.lengthOf(firstThreads.threads, 2);
      assert.isNotNull(firstThreads.nextCursor);
      const secondThreads = yield* client[WS_METHODS.botGroupsThreadsList]({
        groupId,
        limit: 2,
        ...(firstThreads.nextCursor === null ? {} : { cursor: firstThreads.nextCursor }),
      });
      decodeWire(WS_METHODS.botGroupsThreadsList, secondThreads);
      const allThreads = [...firstThreads.threads, ...secondThreads.threads];
      assert.lengthOf(allThreads, 3);
      assert.deepEqual(
        allThreads.map((thread) => thread.id).toSorted(),
        [threadA.thread.id, threadB.thread.id, threadC.thread.id].toSorted(),
      );
      assert.isNull(secondThreads.nextCursor);

      const malformed = yield* Effect.exit(
        client[WS_METHODS.botGroupsThreadsList]({ groupId, cursor: "not-a-cursor" }),
      );
      expectFailureTag(malformed, "BotValidationError", "cursor");

      for (let index = 1; index <= 3; index += 1) {
        yield* client[WS_METHODS.botGroupsMessageSend]({
          groupId,
          threadId: threadA.thread.id,
          senderKind: "user",
          senderId: "user",
          text: `Message ${index}`,
          clientRequestId: `group-page-msg-${index}`,
        });
      }
      const newest = yield* client[WS_METHODS.botGroupsMessagesList]({
        groupId,
        threadId: threadA.thread.id,
        limit: 2,
      });
      decodeWire(WS_METHODS.botGroupsMessagesList, newest);
      assert.deepEqual(
        newest.messages.map((message) => message.sequence),
        [2, 3],
      );
      assert.isTrue(newest.hasMore);
      assert.equal(newest.latestSequence, 3);

      const before = yield* client[WS_METHODS.botGroupsMessagesList]({
        groupId,
        threadId: threadA.thread.id,
        beforeSequence: 4,
        limit: 2,
      });
      assert.deepEqual(
        before.messages.map((message) => message.sequence),
        [2, 3],
      );
      assert.isTrue(before.hasMore);

      const oldest = yield* client[WS_METHODS.botGroupsMessagesList]({
        groupId,
        threadId: threadA.thread.id,
        beforeSequence: 3,
        limit: 2,
      });
      assert.deepEqual(
        oldest.messages.map((message) => message.sequence),
        [1, 2],
      );
      assert.isFalse(oldest.hasMore);

      const after = yield* client[WS_METHODS.botGroupsMessagesList]({
        groupId,
        threadId: threadA.thread.id,
        afterSequence: 1,
        limit: 1,
      });
      assert.deepEqual(
        after.messages.map((message) => message.sequence),
        [2],
      );
      assert.isTrue(after.hasMore);

      const afterLast = yield* client[WS_METHODS.botGroupsMessagesList]({
        groupId,
        threadId: threadA.thread.id,
        afterSequence: 2,
        limit: 1,
      });
      decodeWire(WS_METHODS.botGroupsMessagesList, afterLast);
      assert.deepEqual(
        afterLast.messages.map((message) => message.sequence),
        [3],
      );
      assert.isFalse(afterLast.hasMore);
      assert.equal(afterLast.latestSequence, 3);

      const both = yield* Effect.exit(
        client[WS_METHODS.botGroupsMessagesList]({
          groupId,
          threadId: threadA.thread.id,
          beforeSequence: 3,
          afterSequence: 1,
        }),
      );
      expectFailureTag(both, "BotValidationError", "beforeSequence");
    }),
  ),
);

it.effect(
  "reads batched homepage summaries and bounded per-item comments in one workspace view",
  () =>
    withBotWsClient(stage2Scopes, ({ client }) =>
      Effect.gen(function* () {
        const first = yield* client[WS_METHODS.botCreate]({
          name: "Summary Bot One",
          clientRequestId: "summary-create-1",
        });
        const second = yield* client[WS_METHODS.botCreate]({
          name: "Summary Bot Two",
          clientRequestId: "summary-create-2",
        });
        const firstBotId = first.bot.botId;
        const secondBotId = second.bot.botId;
        const firstItem = yield* client[WS_METHODS.botItemCreate]({
          botId: firstBotId,
          chatId: first.homeChat.chatId,
          title: "Needs owner decision",
          status: "needs_you",
        });
        const secondItem = yield* client[WS_METHODS.botItemCreate]({
          botId: secondBotId,
          chatId: second.homeChat.chatId,
          title: "Waiting on CI",
          status: "waiting",
        });
        yield* client[WS_METHODS.botWaitUpsert]({
          botId: firstBotId,
          chatId: first.homeChat.chatId,
          itemId: firstItem.item.itemId,
          kind: "decision",
          reason: "Ship the release?",
        });
        for (const body of ["Comment A", "Comment B", "Comment C"]) {
          yield* client[WS_METHODS.botItemCommentAdd]({
            itemId: secondItem.item.itemId,
            authorKind: "owner",
            body,
          });
        }

        const summaries = yield* client[WS_METHODS.botSummariesList]({});
        decodeWire(WS_METHODS.botSummariesList, summaries);
        assert.deepEqual(
          summaries.summaries.map((summary) => summary.bot.botId).toSorted(),
          [firstBotId, secondBotId].toSorted(),
        );
        const firstSummary = summaries.summaries.find(
          (summary) => summary.bot.botId === firstBotId,
        );
        const secondSummary = summaries.summaries.find(
          (summary) => summary.bot.botId === secondBotId,
        );
        assert.equal(firstSummary?.now.needsYou, 2);
        assert.deepEqual(firstSummary?.now.needs.map((need) => need.kind).toSorted(), [
          "decision",
          "decision",
        ]);
        assert.equal(secondSummary?.now.needsYou, 0);
        assert.lengthOf(secondSummary?.now.passiveWaits ?? [], 1);

        const filtered = yield* client[WS_METHODS.botSummariesList]({
          botIds: [secondBotId],
        });
        decodeWire(WS_METHODS.botSummariesList, filtered);
        assert.deepEqual(
          filtered.summaries.map((summary) => summary.bot.botId),
          [secondBotId],
        );

        const workspace = yield* client[WS_METHODS.botWorkspaceGet]({
          botId: secondBotId,
          itemCommentLimit: 2,
        });
        decodeWire(WS_METHODS.botWorkspaceGet, workspace);
        const comments = workspace.itemCommentsByItemId[secondItem.item.itemId] ?? [];
        assert.lengthOf(comments, 2);
        assert.isTrue(
          comments.every(
            (comment, index) => index === 0 || comments[index - 1]!.createdAt <= comment.createdAt,
          ),
        );
      }),
    ),
);

it.effect("bots.create forwards modelSelection into the launched Home chat", () =>
  withBotWsClient(
    stage2Scopes,
    ({ client }) =>
      Effect.gen(function* () {
        const created = yield* client[WS_METHODS.botCreate]({
          name: "Model Selection Bot",
          clientRequestId: "model-selection-create",
          modelSelection: {
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5",
          },
        });
        decodeWire(WS_METHODS.botCreate, created);
        const database = yield* BotDatabase.BotDatabase;
        const rows = yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{ readonly metadata_json: string }>`
              SELECT metadata_json FROM chats WHERE chat_id = ${created.homeChat.chatId} LIMIT 1
            `,
          ),
        );
        const metadata = JSON.parse(rows[0]?.metadata_json ?? "{}") as Record<string, unknown>;
        assert.deepEqual(metadata.modelSelection, {
          instanceId: "codex",
          model: "gpt-5",
        });
      }),
    { nativeConversation: true },
  ),
);

it.effect("reports coordinator status, runs preflight, initiates and commits a switch", () =>
  withRuntime(() =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const coordinator = yield* BotCoordinatorSwitch.BotCoordinatorSwitch;
      const { bot } = yield* bots.createBotBlank({ name: "Switch Bot" });
      yield* coordinator.registerCoordinator(bot.botId, "machine-a", { initialEpoch: 1 });

      const state = yield* coordinator.getCoordinatorState(bot.botId);
      assert.isTrue(Option.isSome(state));
      decodeWire(WS_METHODS.botSwitchStatus, Option.isSome(state) ? state.value : null);

      const report = yield* coordinator.preflight(bot.botId, "environment:target", {
        connected: true,
        modelAvailable: true,
        repoMapped: true,
        requiredTools: [],
        availableTools: [],
        authValid: true,
      });
      assert.isTrue(report.ok);
      decodeWire(WS_METHODS.botSwitchPreflight, report);

      const initiated = yield* coordinator.initiateSwitch(bot.botId, "environment:target", {
        switchId: "switch-1",
        expectedEpoch: 1,
        sourceOffline: false,
      });
      assert.equal(initiated.status, "initiated");
      decodeWire(WS_METHODS.botSwitchInitiate, initiated);

      const committed = yield* coordinator.commitSwitch(
        bot.botId,
        "switch-1",
        "environment:target",
      );
      assert.equal(committed.status, "committed");
      assert.equal(committed.newEpoch, 2);
      decodeWire(WS_METHODS.botSwitchCommit, committed);
    }),
  ),
);

it.effect("creates and verifies a backup and plans and applies a read-only import", () =>
  withRuntime((stateDir) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const bots = yield* BotService.BotService;
      const repository = yield* BotRepository.BotRepository;
      const backup = yield* BotBackupService.BotBackupService;
      const importer = yield* BotImportService.BotImportService;
      const database = yield* BotDatabase.BotDatabase;
      const { bot } = yield* bots.createBotBlank({ name: "Backup Bot" });
      if (database.dbPath === null || database.stateDir === null) {
        throw new Error("expected an enabled bot database");
      }
      yield* bots.writeHomeFile({
        botId: bot.botId,
        path: "MEMORY.md",
        content: "# Backup memory\n",
      });

      const backupDir = path.join(stateDir, "backup-out");
      const manifest = yield* backup.createBackup({
        sourceDbPath: database.dbPath,
        blobDir: path.join(database.stateDir, BotRuntimeLayer.BOT_HOME_BLOBS_DIRNAME),
        backupDir,
      });
      decodeWire(WS_METHODS.botBackupCreate, manifest);
      const verified = yield* backup.verifyBackup(backupDir);
      assert.equal(verified.manifest.manifestDigest, manifest.manifestDigest);
      decodeWire(WS_METHODS.botBackupVerify, verified);

      const importDir = path.join(stateDir, "import-source");
      yield* fs.makeDirectory(path.join(importDir, "skills", "release-check"), {
        recursive: true,
      });
      yield* fs.writeFileString(path.join(importDir, "SOUL.md"), "# Imported Soul\n");
      yield* fs.writeFileString(
        path.join(importDir, "skills", "release-check", "SKILL.md"),
        "# Release Check\n",
      );
      const plan = yield* importer.planImport(importDir);
      assert.isAtLeast(plan.items.length, 2);
      decodeWire(WS_METHODS.botImportPlan, plan);

      const applied = yield* importer.applyImportPlan(plan, {
        botId: bot.botId,
        selectedIds: plan.items.map((item) => item.id),
        botRepo: repository,
      });
      assert.isAtLeast(applied.applied.length, 2);
      decodeWire(WS_METHODS.botImportApply, {
        botId: applied.botId,
        applied: applied.applied.map((item) => ({
          id: item.id,
          kind: item.kind,
          status: item.status,
          ...(item.targetPath === undefined ? {} : { targetPath: item.targetPath }),
          ...(item.automationId === undefined ? {} : { automationId: item.automationId }),
          ...(item.timeZone === undefined ? {} : { timeZone: item.timeZone }),
        })),
        skipped: applied.skipped.map((item) => ({
          id: item.id,
          kind: item.kind,
          reason: item.reason,
          ...(item.detail === undefined ? {} : { detail: item.detail }),
        })),
        warnings: [...applied.warnings],
      });
    }),
  ),
);

it.effect(
  "restores a verified backup in maintenance mode, freezes restored outbox rows and never replays them",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const backupMemory = "# Backup memory v1\n";
      const laterMemory = "# Live memory v2\n";
      yield* withBotWsClient(
        [
          AuthOrchestrationReadScope,
          AuthOrchestrationOperateScope,
          AuthFilesystemReadScope,
          AuthFilesystemWriteScope,
        ],
        ({ client, stateDir, sendCalls }) =>
          Effect.gen(function* () {
            const created = yield* client[WS_METHODS.botCreate]({
              name: "Restore Bot",
              clientRequestId: "restore-create-1",
            });
            const botId = created.bot.botId;
            const outbox = yield* BotActionOutbox.BotActionOutbox;
            const home = yield* BotHomeSnapshot.BotHomeSnapshot;
            const written = yield* client[WS_METHODS.botHomeFileWrite]({
              botId,
              path: "MEMORY.md",
              content: backupMemory,
              clientRequestId: "restore-write-1",
            });
            assert.equal(written.content, backupMemory);
            const pendingActionId = "action-restore-pending";
            yield* outbox.enqueueWithBusinessEffect(
              {
                actionId: pendingActionId,
                idempotencyKey: "idem-restore-pending",
                targetEnvironmentId: environmentId,
                targetThreadId: "thread:restore-target",
                commandType: "thread.send",
                payload: { text: "Pending before backup" },
                botId,
                botEpoch: created.bot.activeEpoch,
              },
              Effect.void,
            );
            const database = yield* BotDatabase.BotDatabase;
            const groups = yield* BotGroupService.BotGroupService;
            const runOutcomes = yield* BotRunOutcomeService.BotRunOutcomeService;
            const restoreGroup = yield* groups.createGroup({
              name: "Restore Freeze Room",
              members: [{ botId }],
            });
            yield* groups.sendMessage({
              groupId: restoreGroup.id,
              senderKind: "user",
              text: `@${botId} frozen room`,
              clientRequestId: "restore-freeze-room-msg",
            });
            const registerRestoreOutcome = (input: {
              readonly outcomeId: string;
              readonly consumerKind: "connector" | "group";
              readonly consumerRef: Record<string, unknown>;
            }) =>
              runOutcomes.registerPending({
                outcomeId: input.outcomeId,
                botId,
                environmentId: String(environmentId),
                threadId: String(created.homeChat.threadId),
                commandId: `cmd-${input.outcomeId}`,
                userMessageId: `msg-${input.outcomeId}`,
                runId: `run-${input.outcomeId}`,
                consumerKind: input.consumerKind,
                consumerRef: input.consumerRef,
              });
            const frozenOutcomeIds = [
              "outcome-restore-connector-pending",
              "outcome-restore-connector-settled",
              "outcome-restore-group-pending",
              "outcome-restore-group-settled",
            ] as const;
            yield* registerRestoreOutcome({
              outcomeId: "outcome-restore-connector-pending",
              consumerKind: "connector",
              consumerRef: {
                platform: "telegram",
                accountId: "acct-restore",
                inboundEventId: "evt-restore-pending",
              },
            });
            yield* registerRestoreOutcome({
              outcomeId: "outcome-restore-connector-settled",
              consumerKind: "connector",
              consumerRef: {
                platform: "telegram",
                accountId: "acct-restore",
                inboundEventId: "evt-restore-settled",
              },
            });
            yield* registerRestoreOutcome({
              outcomeId: "outcome-restore-group-pending",
              consumerKind: "group",
              consumerRef: {
                groupId: restoreGroup.id,
                turnId: "turn-restore-pending",
                botId,
                generation: 0,
                machineId: "local",
              },
            });
            yield* registerRestoreOutcome({
              outcomeId: "outcome-restore-group-settled",
              consumerKind: "group",
              consumerRef: {
                groupId: restoreGroup.id,
                turnId: "turn-restore-settled",
                botId,
                generation: 0,
                machineId: "local",
              },
            });
            yield* database.transaction(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) =>
                  sql`
                  UPDATE bot_run_outcomes
                  SET result_state = 'success', result_revision = result_revision + 1,
                      final_text = 'Frozen before backup',
                      settled_at = '2026-01-01T00:00:00.000Z'
                  WHERE outcome_id IN (
                    'outcome-restore-connector-settled',
                    'outcome-restore-group-settled'
                  )
                `,
              ),
            );
            const backupBefore = yield* home.exportSnapshotManifest(botId);
            const backedUpFile = backupBefore.files.find((file) => file.path === "MEMORY.md");
            assert.equal(
              backedUpFile?.sha256,
              BotHomeSnapshot.sha256Hex(new TextEncoder().encode(backupMemory)),
            );

            const backupDir = path.join(stateDir, "backup-out");
            const manifest = yield* client[WS_METHODS.botBackupCreate]({ outputDir: backupDir });
            decodeWire(WS_METHODS.botBackupCreate, manifest);
            decodeWire(
              WS_METHODS.botBackupVerify,
              yield* client[WS_METHODS.botBackupVerify]({ backupDir }),
            );

            // Diverge every surface after the backup: memory, a fresh outbox row and a side file.
            yield* client[WS_METHODS.botHomeFileWrite]({
              botId,
              path: "MEMORY.md",
              content: laterMemory,
              baseVersion: written.revision,
              clientRequestId: "restore-write-2",
            });
            const laterActionId = "action-restore-later";
            yield* outbox.enqueueWithBusinessEffect(
              {
                actionId: laterActionId,
                idempotencyKey: "idem-restore-later",
                targetEnvironmentId: environmentId,
                targetThreadId: "thread:restore-target",
                commandType: "thread.send",
                payload: { text: "Queued after backup" },
                botId,
                botEpoch: created.bot.activeEpoch,
              },
              Effect.void,
            );
            assert.equal(
              (yield* client[WS_METHODS.botHomeFileRead]({ botId, path: "MEMORY.md" })).content,
              laterMemory,
            );

            const restored = yield* client[WS_METHODS.botBackupRestore]({
              backupDir,
              confirmMaintenanceRestore: true,
            });
            decodeWire(WS_METHODS.botBackupRestore, restored);
            assert.isTrue(restored.restored);
            assert.equal(restored.backupId, manifest.manifestDigest);
            assert.equal(restored.schemaVersion, manifest.db.schemaVersion);
            assert.equal(restored.blobCount, manifest.blobs.length);
            assert.isAtLeast(restored.frozenOutboxCount, 1);
            assert.isTrue(restored.requiresCoordinatorReconfirm);

            // The live connection serves restored rows immediately, including exact snapshot hashes.
            const liveMemory = yield* client[WS_METHODS.botHomeFileRead]({
              botId,
              path: "MEMORY.md",
            });
            assert.equal(liveMemory.content, backupMemory);
            const backupAfter = yield* home.exportSnapshotManifest(botId);
            assert.equal(backupAfter.manifestDigest, backupBefore.manifestDigest);
            assert.equal(
              backupAfter.files.find((file) => file.path === "MEMORY.md")?.sha256,
              backedUpFile?.sha256,
            );
            const listed = yield* client[WS_METHODS.botList]({});
            assert.deepStrictEqual(
              listed.bots.map((bot) => bot.botId),
              [botId],
            );
            const restoredOutcomes = yield* database.transaction(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) =>
                  sql<{
                    readonly outcome_id: string;
                    readonly result_state: string;
                    readonly error_code: string | null;
                    readonly error_message: string | null;
                  }>`
                    SELECT outcome_id, result_state, error_code, error_message
                    FROM bot_run_outcomes
                    WHERE outcome_id LIKE 'outcome-restore-%'
                    ORDER BY outcome_id ASC
                  `,
              ),
            );
            assert.lengthOf(restoredOutcomes, frozenOutcomeIds.length);
            for (const outcome of restoredOutcomes) {
              // Only the not-yet-finished results are retired; a finished one keeps its verdict.
              if (outcome.outcome_id.endsWith("-settled")) {
                assert.equal(outcome.result_state, "success");
                continue;
              }
              assert.equal(outcome.result_state, "interrupted");
              assert.equal(outcome.error_code, "frozen_after_restore");
              assert.equal(outcome.error_message, "Frozen after backup restore");
            }

            // Restored in-flight outbox rows are frozen, and the later row did not survive the restore.
            const frozen = Option.getOrUndefined(yield* outbox.get(pendingActionId));
            assert.equal(frozen?.status, "frozen_unknown");
            assert.isNull(frozen?.leaseId ?? null);
            assert.include(frozen?.lastError ?? "", "Frozen after backup restore");
            assert.isTrue(Option.isNone(yield* outbox.get(laterActionId)));

            // A background tick must not auto-replay old-epoch outbound actions or settled outcomes.
            const sendsBeforeTick = sendCalls.length;
            const groupMessagesBeforeTick = yield* groups.listMessages(restoreGroup.id);
            const tick = yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
            assert.equal(sendCalls.length, sendsBeforeTick);
            assert.equal(tick.actionsCompleted, 0);
            assert.equal(tick.runOutcomes.delivered, 0);
            assert.lengthOf(
              yield* groups.listMessages(restoreGroup.id),
              groupMessagesBeforeTick.length,
            );
            const restoredIntents = yield* database.transaction(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) =>
                  sql<{ readonly count: number }>`
                    SELECT COUNT(*) AS count FROM bot_connector_outbound_intents
                  `,
              ),
            );
            assert.equal(Number(restoredIntents[0]?.count ?? 0), 0);
            assert.equal(
              Option.getOrUndefined(yield* outbox.get(pendingActionId))?.status,
              "frozen_unknown",
            );

            // The pre-restore snapshot is preserved for manual rollback.
            const rollbackDb = path.join(restored.rollbackBackupDir, "bots.sqlite");
            assert.isTrue(yield* fs.exists(rollbackDb));
            const rollbackDbHandle = new NodeSqlite.DatabaseSync(rollbackDb, { readOnly: true });
            try {
              const rollbackRows = rollbackDbHandle
                .prepare("SELECT content FROM bot_home_files WHERE path = 'MEMORY.md'")
                .all();
              assert.equal(rollbackRows[0]?.content, laterMemory);
            } finally {
              rollbackDbHandle.close();
            }

            // A tampered backup fails without touching the live rows.
            const tamperedDir = path.join(stateDir, "tampered-backup");
            yield* fs.copy(backupDir, tamperedDir);
            const pointer = JSON.parse(
              yield* fs.readFileString(path.join(tamperedDir, "current.json")),
            ) as { readonly releaseId: string };
            const tamperedDbPath = path.join(
              tamperedDir,
              "releases",
              pointer.releaseId,
              "bots.sqlite",
            );
            const tamperedBytes = new Uint8Array(yield* fs.readFile(tamperedDbPath));
            tamperedBytes[tamperedBytes.length - 1] =
              (tamperedBytes[tamperedBytes.length - 1] ?? 0) ^ 0xff;
            yield* fs.writeFile(tamperedDbPath, tamperedBytes);
            const tamperedExit = yield* Effect.exit(
              client[WS_METHODS.botBackupRestore]({
                backupDir: tamperedDir,
                confirmMaintenanceRestore: true,
              }),
            );
            expectFailureTag(tamperedExit, "BotValidationError", "backup");
            assert.equal(
              (yield* client[WS_METHODS.botHomeFileRead]({ botId, path: "MEMORY.md" })).content,
              backupMemory,
            );
            const leftovers = yield* fs.readDirectory(stateDir);
            assert.isFalse(
              leftovers.some((entry) => entry.startsWith(".restore-staging-")),
              "failed restore must not leave staging directories behind",
            );
          }),
        { wiredAutomation: false },
      );
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "P0-2: write RPCs fail with maintenance_restore_in_progress while a restore holds the gate",
  () =>
    withBotWsClient([AuthOrchestrationReadScope, AuthOrchestrationOperateScope], ({ client }) =>
      Effect.gen(function* () {
        const created = yield* client[WS_METHODS.botCreate]({
          name: "Gated Bot",
          clientRequestId: "gated-create-1",
        });
        const botId = created.bot.botId;
        const expectMaintenanceBlocked = (exit: Exit.Exit<unknown, unknown>): void => {
          assert.isTrue(Exit.isFailure(exit));
          if (!Exit.isFailure(exit)) return;
          const error = Option.getOrUndefined(Cause.findErrorOption(exit.cause)) as
            | { readonly _tag?: string; readonly code?: string }
            | undefined;
          assert.equal(error?._tag, "BotConflictError");
          assert.equal(error?.code, "maintenance_restore_in_progress");
        };
        const gate = yield* BotRuntimeLayer.BotMaintenanceGate;
        const blocked = yield* gate.runExclusive(
          Effect.gen(function* () {
            const update = yield* Effect.exit(
              client[WS_METHODS.botUpdate]({ botId, name: "Renamed during restore" }),
            );
            const upsert = yield* Effect.exit(
              client[WS_METHODS.botAutomationsUpsert]({
                botId,
                title: "Gated hourly",
                prompt: "Run the gated job",
                schedule: "0 * * * *",
                timeZone: "UTC",
              }),
            );
            return { update, upsert };
          }),
        );
        expectMaintenanceBlocked(blocked.update);
        expectMaintenanceBlocked(blocked.upsert);

        // The same write goes through once the restore releases the gate.
        const renamed = yield* client[WS_METHODS.botUpdate]({
          botId,
          name: "Renamed after restore",
        });
        decodeWire(WS_METHODS.botUpdate, renamed);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

interface BotTestHarnessOptions {
  readonly environmentId?: EnvironmentId | undefined;
  readonly sendCalls?: Array<Record<string, unknown>> | undefined;
  readonly connectorOptions?: LocalConnectorHostService.LocalConnectorHostOptions | undefined;
  readonly timelinePosition?: number | undefined;
  readonly wiredAutomation?: boolean | undefined;
  readonly peerLinksList?: ReadonlyArray<PeerLinkSummary> | undefined;
  readonly peerLinks?: PeerLinks.PeerLinks["Service"] | undefined;
  readonly nativeConversation?: boolean | undefined;
  /** Webhook service provided only at layer construction, never in the request fiber context. */
  readonly botWebhooks?: BotWebhookService.BotWebhookService["Service"] | undefined;
  /**
   * Scripted native projection state per thread, so a worker can prove its `runStatus` comes
   * from the thread's real run rather than from its control state.
   */
  readonly nativeRuns?:
    | Readonly<Record<string, { readonly status: string; readonly latestRunId: string | null }>>
    | undefined;
  /** Pending runtime requests the scripted native projection exposes per thread. */
  readonly nativeRuntimeRequests?:
    | Readonly<
        Record<
          string,
          ReadonlyArray<{
            readonly requestId: string;
            readonly status: "pending" | "resolved" | "expired" | "cancelled";
          }>
        >
      >
    | undefined;
  /**
   * Scripted runs and messages per thread, read live so a test can move a run from `running` to
   * `completed` between background ticks.
   */
  readonly nativeProjections?:
    | Readonly<
        Record<
          string,
          {
            readonly runs?: ReadonlyArray<Record<string, unknown>>;
            readonly messages?: ReadonlyArray<Record<string, unknown>>;
          }
        >
      >
    | undefined;
  /** Thread ids whose shell lookup returns null, simulating a deleted target thread. */
  readonly missingThreadShells?: ReadonlyArray<string> | undefined;
  /** When set, sendToThread fails with this message instead of succeeding. */
  readonly sendToThreadError?: string | undefined;
  /** Live-mutated list of thread ids whose projection read fails. */
  readonly failingProjectionThreads?: Array<string> | undefined;
  /** Live switch to fail the next native conversation thread launch in the harness. */
  readonly threadLaunchControl?: { failNext: boolean } | undefined;
}

const nativeConversationProvider = Schema.decodeSync(ServerProvider)({
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models: [
    {
      slug: "gpt-5",
      name: "GPT-5",
      isCustom: false,
      isDefault: true,
      capabilities: null,
    },
  ],
  slashCommands: [],
  skills: [],
});

const makeLayerNativeConversation = (options?: BotTestHarnessOptions) => {
  const launchedByCommand = new Map<string, ThreadId>();
  let launchCount = 0;
  return Layer.mergeAll(
    ProviderRegistryMock.layer([nativeConversationProvider]),
    Layer.succeed(
      ThreadLaunchService.ThreadLaunchService,
      ThreadLaunchService.ThreadLaunchService.of({
        launch: (input) => {
          if (options?.threadLaunchControl?.failNext === true) {
            options.threadLaunchControl.failNext = false;
            return Effect.fail(
              new ThreadLaunchService.ThreadLaunchError({
                operation: "create-thread",
                commandId: input.commandId,
                projectId: input.projectId,
                cause: new Error("simulated greeting thread launch failure"),
              }),
            );
          }
          const key = String(input.commandId);
          const existing = launchedByCommand.get(key);
          if (existing !== undefined) {
            return Effect.succeed({
              threadId: existing,
              projection: {} as never,
              resumed: false,
            });
          }
          launchCount += 1;
          const threadId = ThreadId.make(
            launchCount === 1 ? "thread:bot-ws-native" : `thread:bot-ws-native-${launchCount}`,
          );
          launchedByCommand.set(key, threadId);
          return Effect.succeed({
            threadId,
            projection: {} as never,
            resumed: false,
          });
        },
        checkWorktreeBase: () => Effect.void,
        isNonGitProject: () => Effect.succeed(false),
        childWorktreeRepositories: () => Effect.undefined,
        resolveClientWorkspaceStrategy: () => Effect.succeed({ type: "root" }),
        retryPreparation: () => Effect.die("unused in the bot WS harness"),
        prepareRun: () => Effect.void,
      }),
    ),
    Layer.succeed(
      ManagedProjectFolders.ManagedProjectFolders,
      ManagedProjectFolders.ManagedProjectFolders.of({
        scratchRoot: Effect.succeedSome("/tmp/bot-ws-scratch"),
        settledScratchRoot: Effect.succeedSome("/tmp/bot-ws-scratch"),
        relocateScratchProject: Effect.void,
        ensureScratchProject: Effect.succeed({
          projectId: ProjectId.make("project:bot-ws-native"),
        }),
        isScratchProject: () => Effect.succeed(true),
        folderForThread: () => Effect.succeedNone,
        namedProjectsRoot: "/tmp/bot-ws-projects",
        createNamedProject: () => Effect.die("unused in the bot WS harness"),
      }),
    ),
  );
};

const expectFailureTag = (exit: Exit.Exit<unknown, unknown>, tag: string, field?: string): void => {
  assert.isTrue(Exit.isFailure(exit));
  if (!Exit.isFailure(exit)) return;
  const error = Option.getOrUndefined(Cause.findErrorOption(exit.cause)) as
    | { readonly _tag?: string; readonly field?: string }
    | undefined;
  assert.equal(error?._tag, tag);
  if (field !== undefined) assert.equal(error?.field, field);
};

const makeBotBaseLayer = (stateDir: string, options: BotTestHarnessOptions = {}) => {
  const currentEnvironmentId = options.environmentId ?? environmentId;
  const sendCalls = options.sendCalls ?? [];
  const timelinePosition = options.timelinePosition ?? 7;
  // The "target" here is a controlled adapter, but its acceptance is a real receipt in the real
  // T3 command receipt store, so the drainer reconciles against persisted evidence rather than a
  // fabricated success.
  const layerReceipts = CommandReceiptStore.layer.pipe(
    Layer.provide(SqlitePersistence.layerMemory),
    Layer.orDie,
  );
  const threadManagementLayer = Layer.effect(
    ThreadManagementService.ThreadManagementService,
    Effect.gen(function* () {
      const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
      const threadManagement = {
        getTimelinePage: () =>
          Effect.succeed({
            items: timelinePosition > 0 ? [{ position: timelinePosition }] : [],
            totalItems: timelinePosition > 0 ? 1 : 0,
            hasMore: false,
            hasEarlier: false,
          }),
        getThreadShell: (threadId: ThreadId) => {
          if (options.missingThreadShells?.includes(String(threadId))) {
            return Effect.succeed(null);
          }
          const scripted = options.nativeRuns?.[String(threadId)];
          const busy =
            scripted !== undefined &&
            (scripted.status === "preparing" ||
              scripted.status === "starting" ||
              scripted.status === "running" ||
              scripted.status === "waiting");
          return Effect.succeed({
            id: threadId,
            projectId: ProjectId.make("project:bots-ws-test"),
            activeRunId: busy ? scripted.latestRunId : null,
            activityRunStatus: busy ? scripted.status : null,
            ...(scripted === undefined
              ? {}
              : { status: scripted.status, latestRunId: scripted.latestRunId }),
          });
        },
        getThreadProjection: (threadId: ThreadId) => {
          if (options.failingProjectionThreads?.includes(String(threadId))) {
            return Effect.fail({
              _tag: "TestProjectionReadError" as const,
              message: "projection unreadable",
            });
          }
          return Effect.succeed({
            runtimeRequests: (options.nativeRuntimeRequests?.[String(threadId)] ?? []).map(
              (request) => ({ id: request.requestId, status: request.status }),
            ),
            runs: options.nativeProjections?.[String(threadId)]?.runs ?? [],
            messages: options.nativeProjections?.[String(threadId)]?.messages ?? [],
          });
        },
        waitForThread: (input: { readonly threadId: ThreadId; readonly runId?: unknown }) =>
          Effect.succeed({
            threadId: input.threadId,
            run: { id: input.runId ?? "run:bots-ws-test", status: "completed" },
            timedOut: false,
          }),
        interruptThread: (input: {
          readonly projectId: ProjectId;
          readonly commandId: CommandId;
          readonly threadId: ThreadId;
          readonly runId?: string;
        }) =>
          Effect.gen(function* () {
            const scripted = options.nativeRuns?.[String(input.threadId)];
            const busy =
              scripted !== undefined &&
              (scripted.status === "preparing" ||
                scripted.status === "starting" ||
                scripted.status === "running" ||
                scripted.status === "waiting");
            if (!busy || scripted === undefined || scripted.latestRunId === null) {
              return { type: "no_active_run" as const };
            }
            if (input.runId !== undefined && input.runId !== scripted.latestRunId) {
              return yield* Effect.fail({
                _tag: "TestInterruptRunMismatchError" as const,
                message: `Run ${input.runId} is not the active run ${scripted.latestRunId}.`,
              });
            }
            sendCalls.push({
              type: "run.interrupt",
              projectId: input.projectId,
              commandId: input.commandId,
              threadId: input.threadId,
              runId: scripted.latestRunId,
            } as unknown as Record<string, unknown>);
            return {
              type: "interrupt_requested" as const,
              run: { id: scripted.latestRunId, status: "running" },
              dispatch: {},
            };
          }),
        dispatch: (command: {
          readonly type: string;
          readonly commandId: string;
          readonly threadId: ThreadId;
        }) =>
          Effect.gen(function* () {
            sendCalls.push(command as unknown as Record<string, unknown>);
            yield* receipts.insertIfAbsent({
              commandId: command.commandId as never,
              threadId: command.threadId,
              commandType: command.type,
              acceptedAt: yield* DateTime.now,
              resultSequence: sendCalls.length,
              status: "accepted",
              error: null,
            });
            return { sequence: sendCalls.length, storedEvents: [] };
          }),
        sendToThread: (input: { readonly commandId: string; readonly threadId: ThreadId }) =>
          Effect.gen(function* () {
            if (options.sendToThreadError !== undefined) {
              return yield* Effect.fail({
                _tag: "TestSendToThreadError" as const,
                message: options.sendToThreadError,
              });
            }
            sendCalls.push(input as unknown as Record<string, unknown>);
            yield* receipts.insertIfAbsent({
              commandId: input.commandId as never,
              threadId: input.threadId,
              commandType: "message.dispatch",
              acceptedAt: yield* DateTime.now,
              resultSequence: sendCalls.length,
              status: "accepted",
              error: null,
            });
            return {
              dispatch: {},
              message: { id: "message:bots-ws-test" },
              run: { id: "run:bots-ws-test" },
              turnItem: null,
              delivery: "started",
            };
          }),
      } as unknown as ThreadManagementService.ThreadManagementService["Service"];
      return ThreadManagementService.ThreadManagementService.of(threadManagement);
    }),
  ).pipe(Layer.provide(layerReceipts));
  const serverEnvironmentLayer = Layer.succeed(
    ServerEnvironment.ServerEnvironment,
    ServerEnvironment.ServerEnvironment.of({
      getEnvironmentId: Effect.succeed(currentEnvironmentId),
      getDescriptor: Effect.succeed({ environmentId: currentEnvironmentId } as never),
    }),
  );
  const serverEnvironmentIdentityLayer = Layer.succeed(
    ServerEnvironment.ServerEnvironmentIdentity,
    ServerEnvironment.ServerEnvironmentIdentity.of({
      getEnvironmentId: Effect.succeed(currentEnvironmentId),
    }),
  );
  const providerInstances = {
    listInstances: Effect.succeed([
      {
        enabled: true,
        snapshot: {
          getSnapshot: Effect.succeed({
            enabled: true,
            installed: true,
            status: "ready",
            auth: { status: "authenticated" },
          }),
        },
      },
    ]),
  } as unknown as ProviderInstanceRegistry.ProviderInstanceRegistry["Service"];
  const projectStore = {
    get: () => Effect.succeedNone,
  } as unknown as ProjectStore.ProjectStoreV2["Service"];
  const peerLinks = {
    list: Effect.succeed(options.peerLinksList ?? []),
    get: () => Effect.succeedNone,
    // No peer link is usable here: a real switch or probe must fail instead of pretending.
    resolve: (target: EnvironmentId) =>
      Effect.fail(
        new PeerLinkError({
          reason: "unknown_link",
          message: `No peer link is stored for ${target}.`,
        }),
      ),
  } as unknown as PeerLinks.PeerLinks["Service"];
  const runtimeLayer = BotRuntimeLayer.layerWithOptions({
    stateDir,
    disabled: false,
    ...(options.connectorOptions === undefined
      ? {}
      : { connectorOptions: options.connectorOptions }),
  }).pipe(Layer.orDie);
  const nativeConversationLayer = makeLayerNativeConversation(options);
  const automationLayer =
    options.wiredAutomation === false
      ? BotAutomationService.layerWithOptions().pipe(
          Layer.provide(layerTestScheduler),
          Layer.provideMerge(runtimeLayer),
          Layer.provideMerge(nativeConversationLayer),
        )
      : BotRuntimeLayer.layerServerIntegrations.pipe(
          Layer.provide(layerTestScheduler),
          Layer.provideMerge(serverEnvironmentLayer),
          Layer.provideMerge(threadManagementLayer),
          Layer.provideMerge(runtimeLayer),
          Layer.provideMerge(nativeConversationLayer),
        );
  return Layer.mergeAll(
    automationLayer,
    layerReceipts,
    serverEnvironmentLayer,
    serverEnvironmentIdentityLayer,
    threadManagementLayer,
    Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, providerInstances),
    Layer.succeed(ProjectStore.ProjectStoreV2, projectStore),
    Layer.succeed(PeerLinks.PeerLinks, options.peerLinks ?? peerLinks),
    NodeCrypto.layerSecureRandom,
    ThreadCommandExecutor.layer,
    ServerConfig.layerTest(process.cwd(), { prefix: "t3-bots-ws-rpc-harness-" }),
  );
};

type BotHarnessServices =
  | Layer.Success<ReturnType<typeof makeBotBaseLayer>>
  | FileSystem.FileSystem
  | Path.Path;

type BotWsClient = Effect.Success<
  ReturnType<typeof RpcTest.makeClient<RpcGroup.Rpcs<typeof Ws.BotOnlyWsRpcGroup>, false>>
>;

const withBotRuntimeHarness = <A, E>(
  use: (stateDir: string) => Effect.Effect<A, E, BotHarnessServices>,
  options: BotTestHarnessOptions = {},
): Effect.Effect<A, E | PlatformError.PlatformError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bots-ws-rpc-integration-" });
    const baseLayer = makeBotBaseLayer(stateDir, options);
    return yield* use(stateDir).pipe(
      Effect.provide(baseLayer),
      Effect.ensuring(
        Effect.gen(function* () {
          yield* BotRuntimeLayer.makeBotStateDirWritable(stateDir);
          yield* fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore);
        }).pipe(Effect.ignore),
      ),
      Effect.provideService(Path.Path, path),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

const withBotWsClient = <A, E>(
  scopes: ReadonlyArray<AuthEnvironmentScope>,
  use: (context: {
    readonly client: BotWsClient;
    readonly stateDir: string;
    readonly sendCalls: Array<Record<string, unknown>>;
  }) => Effect.Effect<A, E, BotHarnessServices>,
  options: BotTestHarnessOptions = {},
): Effect.Effect<A, E | PlatformError.PlatformError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bots-ws-rpc-ws-" });
    const sendCalls = options.sendCalls ?? [];
    const baseLayer = makeBotBaseLayer(stateDir, { ...options, sendCalls });
    const session = {
      sessionId: AuthSessionId.make(`bots-ws-${scopes.join("-") || "none"}`),
      subject: "bots-ws-integration",
      method: "browser-session-cookie" as const,
      scopes: [...scopes],
    };
    const middlewareLayer = RpcInstrumentation.makeRpcInstrumentationLayer({
      userAgent: undefined,
      surface: undefined,
    });
    const rpcLayer = Ws.layerBotOnlyWsRpc(session);
    const appLayer = (
      options.botWebhooks === undefined
        ? rpcLayer
        : rpcLayer.pipe(
            Layer.provide(Layer.succeed(BotWebhookService.BotWebhookService, options.botWebhooks)),
          )
    ).pipe(Layer.provideMerge(baseLayer), Layer.provideMerge(middlewareLayer));
    return yield* Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(Ws.BotOnlyWsRpcGroup);
      return yield* use({ client, stateDir, sendCalls });
    }).pipe(
      Effect.provide(appLayer),
      Effect.ensuring(
        Effect.gen(function* () {
          yield* BotRuntimeLayer.makeBotStateDirWritable(stateDir);
          yield* fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore);
        }).pipe(Effect.ignore),
      ),
      Effect.provideService(Path.Path, path),
      Effect.scoped,
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

/** Same real WS handler stack, with `BotChatHistoryMirror` absent from the handler context. */
const withBotWsClientWithoutHistoryMirror = <A, E>(
  scopes: ReadonlyArray<AuthEnvironmentScope>,
  use: (context: {
    readonly client: BotWsClient;
    readonly stateDir: string;
  }) => Effect.Effect<A, E, never>,
): Effect.Effect<A, E | PlatformError.PlatformError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bots-ws-rpc-no-mirror-" });
    const baseLayer = makeBotBaseLayer(stateDir, {});
    const baseLayerWithoutMirror = Layer.effectContext(
      Effect.gen(function* () {
        const context = yield* Effect.context<Layer.Success<typeof baseLayer>>();
        return Context.omit(BotChatHistoryMirror.BotChatHistoryMirror)(context);
      }),
    ).pipe(Layer.provide(baseLayer));
    const session = {
      sessionId: AuthSessionId.make(`bots-ws-${scopes.join("-") || "none"}`),
      subject: "bots-ws-integration",
      method: "browser-session-cookie" as const,
      scopes: [...scopes],
    };
    const middlewareLayer = RpcInstrumentation.makeRpcInstrumentationLayer({
      userAgent: undefined,
      surface: undefined,
    });
    const appLayer = Ws.layerBotOnlyWsRpc(session).pipe(
      Layer.provideMerge(baseLayerWithoutMirror),
      Layer.provideMerge(middlewareLayer),
    );
    return yield* Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(Ws.BotOnlyWsRpcGroup);
      return yield* use({ client, stateDir });
    }).pipe(
      Effect.provide(appLayer),
      Effect.ensuring(
        Effect.gen(function* () {
          yield* BotRuntimeLayer.makeBotStateDirWritable(stateDir);
          yield* fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore);
        }).pipe(Effect.ignore),
      ),
      Effect.provideService(Path.Path, path),
      Effect.scoped,
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

const layerLockNode = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
const layerLockConfig = ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-bots-ws-lock-",
}).pipe(Layer.provide(NodeServices.layer));
const layerLockVcsProcess = VcsProcess.layer.pipe(Layer.provide(layerLockNode));
const layerLockVcsRegistry = VcsDriverRegistry.layer.pipe(
  Layer.provide(VcsProjectConfig.layer),
  Layer.provide(layerLockVcsProcess),
  Layer.provideMerge(layerLockConfig),
);
const layerLockSourceControl = Layer.effect(
  SourceControlProviderRegistry.SourceControlProviderRegistry,
  SourceControlProviderRegistry.makeWithProviders([]),
).pipe(
  Layer.provide(
    Layer.mergeAll(layerLockVcsRegistry, TestSourceControlHost.layer()).pipe(
      Layer.provideMerge(layerLockNode),
    ),
  ),
);

/**
 * `RuntimeLayer.layer` as `server.ts` builds it: only leaves are stubbed here, so the services
 * inside — `Orchestrator` and the thread lock it dispatches under — are the production ones.
 * Nothing in this graph adds a `ThreadCommandExecutor.layer`: it arrives from the runtime layer.
 */
const layerProductionOrchestration = RuntimeLayer.layer.pipe(
  Layer.provide(ProviderTurnStartFixtures.layer),
  Layer.provideMerge(ModelManifest.layerTest),
  Layer.provideMerge(ProviderInstanceRegistry.layerEmpty),
  Layer.provideMerge(McpProviderSessions.layer),
  Layer.provideMerge(McpSessionRegistryTestkit.layer),
  Layer.provide(CheckpointStore.layer),
  Layer.provideMerge(layerLockSourceControl),
  Layer.provideMerge(ProjectStore.layer),
  Layer.provideMerge(layerLockVcsRegistry),
  Layer.provideMerge(layerLockVcsProcess),
  Layer.provideMerge(layerLockConfig),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provideMerge(NodeCrypto.layer),
  Layer.provideMerge(FetchHttpClient.layer),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provide(NodeServices.layer),
);

const withProductionWsClient = <A, E>(
  use: (context: {
    readonly client: BotWsClient;
    readonly orchestrator: Orchestrator.OrchestratorV2["Service"];
    readonly control: ThreadControlStore.ThreadControlStore["Service"];
    readonly executor: ThreadCommandExecutor.ThreadCommandExecutor["Service"];
  }) => Effect.Effect<A, E>,
): Effect.Effect<A, E | PlatformError.PlatformError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bots-ws-production-" });
    const session = {
      sessionId: AuthSessionId.make("bots-ws-production"),
      subject: "bots-ws-production",
      method: "browser-session-cookie" as const,
      scopes: [...stage2Scopes],
    };
    const layerBotRuntime = BotRuntimeLayer.layerWithOptions({ stateDir, disabled: false }).pipe(
      Layer.orDie,
    );
    const appLayer = Ws.layerBotOnlyWsRpc(session).pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          layerBotRuntime,
          BotAutomationService.layerWithOptions().pipe(
            Layer.provideMerge(Scheduler.layer),
            Layer.provideMerge(layerBotRuntime),
          ),
          Layer.succeed(
            ServerEnvironment.ServerEnvironment,
            ServerEnvironment.ServerEnvironment.of({
              getEnvironmentId: Effect.succeed(environmentId),
              getDescriptor: Effect.succeed({ environmentId } as never),
            }),
          ),
          Layer.succeed(PeerLinks.PeerLinks, {
            list: Effect.succeed([]),
            get: () => Effect.succeedNone,
          } as unknown as PeerLinks.PeerLinks["Service"]),
          NodeCrypto.layerSecureRandom,
        ),
      ),
      // The production graph supplies the one thread lock and the thread service it drives.
      Layer.provideMerge(layerProductionOrchestration),
      Layer.provideMerge(
        RpcInstrumentation.makeRpcInstrumentationLayer({
          userAgent: undefined,
          surface: undefined,
        }),
      ),
      Layer.orDie,
    );
    return yield* Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(Ws.BotOnlyWsRpcGroup);
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const control = yield* ThreadControlStore.ThreadControlStore;
      const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      return yield* use({ client, orchestrator, control, executor });
    }).pipe(
      Effect.provide(appLayer),
      Effect.ensuring(
        Effect.gen(function* () {
          yield* BotRuntimeLayer.makeBotStateDirWritable(stateDir);
          yield* fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore);
        }).pipe(Effect.ignore),
      ),
      Effect.provideService(Path.Path, path),
      Effect.scoped,
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

it.effect("enforces bot and filesystem scopes over real ws.ts handlers", () =>
  Effect.gen(function* () {
    yield* withBotWsClient([], ({ client }) =>
      Effect.gen(function* () {
        const exit = yield* Effect.exit(client[WS_METHODS.botList]({}));
        expectFailureTag(exit, "EnvironmentAuthorizationError");
      }),
    );
    yield* withBotWsClient([AuthOrchestrationReadScope], ({ client }) =>
      Effect.gen(function* () {
        const exit = yield* Effect.exit(client[WS_METHODS.botCreate]({ name: "Nope" }));
        expectFailureTag(exit, "EnvironmentAuthorizationError");
      }),
    );
    const orchestrationOnlyScopes = [
      AuthOrchestrationReadScope,
      AuthOrchestrationOperateScope,
    ] as const;
    yield* withBotWsClient(orchestrationOnlyScopes, ({ client, stateDir }) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const backupDir = path.join(stateDir, "backup-denied");
        const sourceDir = path.join(stateDir, "import-denied");
        const createExit = yield* Effect.exit(
          client[WS_METHODS.botBackupCreate]({ outputDir: backupDir }),
        );
        expectFailureTag(createExit, "EnvironmentAuthorizationError");
        const verifyExit = yield* Effect.exit(client[WS_METHODS.botBackupVerify]({ backupDir }));
        expectFailureTag(verifyExit, "EnvironmentAuthorizationError");
        const planExit = yield* Effect.exit(client[WS_METHODS.botImportPlan]({ sourceDir }));
        expectFailureTag(planExit, "EnvironmentAuthorizationError");
        const applyExit = yield* Effect.exit(
          client[WS_METHODS.botImportApply]({ sourceDir, dryRun: true }),
        );
        expectFailureTag(applyExit, "EnvironmentAuthorizationError");
        const restoreExit = yield* Effect.exit(
          client[WS_METHODS.botBackupRestore]({
            backupDir: path.join(stateDir, "restore-denied"),
            confirmMaintenanceRestore: true,
          }),
        );
        expectFailureTag(restoreExit, "EnvironmentAuthorizationError");
      }),
    );
    yield* withBotWsClient(
      [
        AuthOrchestrationReadScope,
        AuthOrchestrationOperateScope,
        AuthFilesystemReadScope,
        AuthFilesystemWriteScope,
      ],
      ({ client, stateDir }) =>
        Effect.gen(function* () {
          const path = yield* Path.Path;
          const backupDir = path.join(stateDir, "backup-allowed");
          const manifest = yield* client[WS_METHODS.botBackupCreate]({ outputDir: backupDir });
          assert.equal(manifest.format, "t3-bot-backup");
          const verified = yield* client[WS_METHODS.botBackupVerify]({ backupDir });
          assert.equal(verified.manifest.manifestDigest, manifest.manifestDigest);
          const traversalExit = yield* Effect.exit(
            client[WS_METHODS.botBackupVerify]({ backupDir: `${stateDir}/../escape` }),
          );
          expectFailureTag(traversalExit, "BotValidationError", "backupDir");

          const unconfirmedRestore = yield* Effect.exit(
            client[WS_METHODS.botBackupRestore]({
              backupDir,
              confirmMaintenanceRestore: false,
            }),
          );
          expectFailureTag(unconfirmedRestore, "BotValidationError", "confirmMaintenanceRestore");
          const traversalRestore = yield* Effect.exit(
            client[WS_METHODS.botBackupRestore]({
              backupDir: `${stateDir}/../escape`,
              confirmMaintenanceRestore: true,
            }),
          );
          expectFailureTag(traversalRestore, "BotValidationError", "backupDir");
          const userdataRestore = yield* Effect.exit(
            client[WS_METHODS.botBackupRestore]({
              backupDir: `${stateDir}/nested/.t3/userdata`,
              confirmMaintenanceRestore: true,
            }),
          );
          expectFailureTag(userdataRestore, "BotValidationError", "backupDir");
        }),
    );
  }),
);

it.effect(
  "serves bot webhook RPCs when BotWebhookService is only provided at layer build time",
  () =>
    Effect.gen(function* () {
      const calls: Array<string> = [];
      const webhookView = (hookId: string, botId: string, automationId: string) => ({
        hookId,
        botId,
        automationId,
        chatId: null,
        enabled: true,
        url: null,
        localPath: `/webhooks/${hookId}/test-token`,
        reachability: "local_only" as const,
        reachabilityNote: "Local only",
        hmacEnabled: false,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        rotatedAt: null,
      });
      const webhooks = {
        getWebhook: (input: { readonly botId: string; readonly automationId: string }) =>
          Effect.sync(() => {
            calls.push(`get:${input.botId}:${input.automationId}`);
            return webhookView("bwh_test", input.botId, input.automationId);
          }),
        createWebhook: (input: { readonly botId: string; readonly automationId: string }) =>
          Effect.sync(() => {
            calls.push(`create:${input.botId}:${input.automationId}`);
            return { webhook: webhookView("bwh_created", input.botId, input.automationId) };
          }),
      } as unknown as BotWebhookService.BotWebhookService["Service"];

      yield* withBotWsClient(
        [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
        ({ client }) =>
          Effect.gen(function* () {
            // The layer hides the service from its output, so request execution has no copy.
            const requestTimeService = yield* Effect.serviceOption(
              BotWebhookService.BotWebhookService,
            );
            assert.isTrue(Option.isNone(requestTimeService));
            const read = yield* client[WS_METHODS.botWebhooksGet]({
              botId: "bot-webhook-test",
              automationId: "automation-webhook-test",
            });
            assert.equal(read.webhook?.hookId, "bwh_test");
            const created = yield* client[WS_METHODS.botWebhooksCreate]({
              botId: "bot-webhook-test",
              automationId: "automation-webhook-test",
            });
            assert.equal(created.webhook.hookId, "bwh_created");
            assert.deepEqual(calls, [
              "get:bot-webhook-test:automation-webhook-test",
              "create:bot-webhook-test:automation-webhook-test",
            ]);
          }),
        { botWebhooks: webhooks },
      );
    }),
);

it.effect("rejects forged item comment and group message authorship over ws.ts", () =>
  withBotWsClient([AuthOrchestrationReadScope, AuthOrchestrationOperateScope], ({ client }) =>
    Effect.gen(function* () {
      const created = yield* client[WS_METHODS.botCreate]({ name: "Authorship Bot" });
      const item = yield* client[WS_METHODS.botItemCreate]({
        botId: created.bot.botId,
        title: "Authored item",
      });
      for (const authorKind of ["system", "bot"] as const) {
        const exit = yield* Effect.exit(
          client[WS_METHODS.botItemCommentAdd]({
            itemId: item.item.itemId,
            authorKind,
            body: "Forged comment",
          }),
        );
        expectFailureTag(exit, "BotValidationError", "authorKind");
      }
      const ownerComment = yield* client[WS_METHODS.botItemCommentAdd]({
        itemId: item.item.itemId,
        authorKind: "owner",
        body: "Owner comment",
      });
      assert.equal(ownerComment.comment.authorKind, "owner");

      const group = yield* client[WS_METHODS.botGroupsCreate]({
        name: "Authorship Room",
        memberBotIds: [created.bot.botId],
      });
      const thread = yield* client[WS_METHODS.botGroupsThreadNew]({
        groupId: group.group.id,
        title: "Topic",
      });
      const forged = yield* Effect.exit(
        client[WS_METHODS.botGroupsMessageSend]({
          groupId: group.group.id,
          threadId: thread.thread.id,
          senderKind: "bot",
          senderId: created.bot.botId,
          text: "Forged group message",
        }),
      );
      expectFailureTag(forged, "BotValidationError", "senderKind");
      const sent = yield* client[WS_METHODS.botGroupsMessageSend]({
        groupId: group.group.id,
        threadId: thread.thread.id,
        senderKind: "user",
        senderId: "owner-1",
        text: "User group message",
      });
      assert.isFalse(sent.replayed);
    }),
  ),
);

it.effect("replays an explicitly keyed group message instead of posting it twice over ws.ts", () =>
  withBotWsClient([AuthOrchestrationReadScope, AuthOrchestrationOperateScope], ({ client }) =>
    Effect.gen(function* () {
      const created = yield* client[WS_METHODS.botCreate]({ name: "Idempotent Room Bot" });
      const group = yield* client[WS_METHODS.botGroupsCreate]({
        name: "Idempotent Room",
        memberBotIds: [created.bot.botId],
      });
      const thread = yield* client[WS_METHODS.botGroupsThreadNew]({
        groupId: group.group.id,
        title: "Topic",
      });
      const payload = {
        groupId: group.group.id,
        threadId: thread.thread.id,
        senderKind: "user" as const,
        senderId: "owner-1",
        text: "Only once",
        clientRequestId: "owner-retry-1",
      };
      const first = yield* client[WS_METHODS.botGroupsMessageSend](payload);
      assert.isFalse(first.replayed);
      const replay = yield* client[WS_METHODS.botGroupsMessageSend](payload);
      assert.isTrue(replay.replayed);
      assert.equal(replay.message.id, first.message.id);
      decodeWire(WS_METHODS.botGroupsMessageSend, replay);

      // The same key with different text is a different message, never a silent replay.
      const conflict = yield* Effect.exit(
        client[WS_METHODS.botGroupsMessageSend]({ ...payload, text: "Only once, retried" }),
      );
      expectFailureTag(conflict, "BotConflictError");
      const conflictCode = Exit.isFailure(conflict)
        ? (Option.getOrUndefined(Cause.findErrorOption(conflict.cause)) as
            | { readonly code?: string }
            | undefined)
        : undefined;
      assert.equal(conflictCode?.code, "client_request_id_reused");

      const groups = yield* BotGroupService.BotGroupService;
      const messages = yield* groups.listMessages(group.group.id, thread.thread.id);
      assert.lengthOf(messages, 1);
      assert.equal(messages[0]?.id, first.message.id);
      assert.equal(messages[0]?.text, "Only once");
    }),
  ),
);

it.effect(
  "reconfirms a recovering coordinator over bots.switch.reconfirm and refuses an active bot",
  () =>
    withBotWsClient([AuthOrchestrationReadScope, AuthOrchestrationOperateScope], ({ client }) =>
      Effect.gen(function* () {
        const created = yield* client[WS_METHODS.botCreate]({ name: "Reconfirm Bot" });
        const botId = created.bot.botId;
        const coordinator = yield* BotCoordinatorSwitch.BotCoordinatorSwitch;
        const target = EnvironmentId.make("env-reconfirm-target");
        yield* coordinator.preflight(botId, target, {
          connected: true,
          modelAvailable: true,
          repoMapped: true,
          requiredTools: [],
          availableTools: [],
          authValid: true,
        });
        yield* coordinator.initiateSwitch(botId, target, {
          switchId: "switch-reconfirm-ws",
          expectedEpoch: 1,
          sourceOffline: false,
        });
        yield* coordinator.commitSwitch(botId, "switch-reconfirm-ws", target);
        assert.equal(
          Option.getOrThrow(yield* coordinator.getCoordinatorState(botId)).status,
          "recovering",
        );

        const revived = yield* client[WS_METHODS.botSwitchReconfirm]({
          botId,
          targetEnvironmentId: target,
          expectedEpoch: 2,
        });
        assert.equal(revived.status, "active");
        assert.equal(revived.activeMachineId, String(target));
        assert.equal(revived.activeEpoch, 3);
        assert.isNull(revived.pendingSwitchId);
        decodeWire(WS_METHODS.botSwitchReconfirm, revived);

        const hijack = yield* Effect.exit(
          client[WS_METHODS.botSwitchReconfirm]({ botId, targetEnvironmentId: target }),
        );
        expectFailureTag(hijack, "BotConflictError");
        assert.equal(
          Option.getOrThrow(yield* coordinator.getCoordinatorState(botId)).activeEpoch,
          3,
        );

        // With the live peer-link transport, a target this machine has no link to fails its
        // preflight probe honestly instead of ever looking reachable.
        const moveWithoutLink = yield* Effect.exit(
          client[WS_METHODS.botSwitchMove]({
            botId,
            targetEnvironmentId: EnvironmentId.make("env-no-transport"),
            clientRequestId: "move-without-transport",
          }),
        );
        expectFailureTag(moveWithoutLink, "BotValidationError", "preflight");
        const cancelUnknown = yield* Effect.exit(
          client[WS_METHODS.botSwitchCancel]({ botId, switchId: "switch-missing" }),
        );
        expectFailureTag(cancelUnknown, "BotNotFoundError");
      }),
    ),
);

it.effect(
  "re-binds a recorded Home authority only on an explicit request and fails closed otherwise",
  () =>
    withBotWsClient([AuthOrchestrationReadScope, AuthOrchestrationOperateScope], ({ client }) =>
      Effect.gen(function* () {
        const created = yield* client[WS_METHODS.botCreate]({ name: "Rebind Bot" });
        const botId = created.bot.botId;
        const database = yield* BotDatabase.BotDatabase;
        const now = "2026-01-01T00:00:00.000Z";
        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql`
              INSERT INTO bot_coordinator_state (
                bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
                active_switch_id, home_machine_id
              ) VALUES (
                ${botId}, ${String(environmentId)}, 2, 'active', NULL, ${now}, 'switch-rebind',
                'old-home-machine'
              )
              ON CONFLICT (bot_id) DO UPDATE SET
                active_machine_id = excluded.active_machine_id,
                active_epoch = excluded.active_epoch,
                status = excluded.status,
                pending_switch_id = NULL,
                active_switch_id = excluded.active_switch_id,
                home_machine_id = excluded.home_machine_id,
                updated_at = excluded.updated_at
            `,
          ),
        );
        const statusBefore = yield* client[WS_METHODS.botSwitchStatus]({ botId });
        decodeWire(WS_METHODS.botSwitchStatus, statusBefore);
        assert.equal(statusBefore?.recordedHomeMachineId, "old-home-machine");
        const workspaceBefore = yield* client[WS_METHODS.botWorkspaceGet]({ botId });
        decodeWire(WS_METHODS.botWorkspaceGet, workspaceBefore);
        assert.equal(workspaceBefore.switchStatus?.recordedHomeMachineId, "old-home-machine");
        const rebound = yield* client[WS_METHODS.botHomeAuthorityRebind]({
          botId,
          expectedHomeMachineId: "old-home-machine",
          homeMachineId: String(environmentId),
        });
        assert.equal(rebound.previousHomeMachineId, "old-home-machine");
        assert.equal(rebound.homeMachineId, String(environmentId));
        decodeWire(WS_METHODS.botHomeAuthorityRebind, rebound);
        const after = yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{
                readonly active_machine_id: string;
                readonly active_epoch: number;
                readonly status: string;
                readonly active_switch_id: string;
                readonly home_machine_id: string;
              }>`
              SELECT active_machine_id, active_epoch, status, active_switch_id, home_machine_id
              FROM bot_coordinator_state WHERE bot_id = ${botId}
            `,
          ),
        );
        assert.equal(after[0]?.home_machine_id, String(environmentId));
        assert.equal(after[0]?.active_machine_id, String(environmentId));
        assert.equal(Number(after[0]?.active_epoch), 2);
        assert.equal(after[0]?.status, "active");
        assert.equal(after[0]?.active_switch_id, "switch-rebind");
        const statusAfter = yield* client[WS_METHODS.botSwitchStatus]({ botId });
        decodeWire(WS_METHODS.botSwitchStatus, statusAfter);
        assert.equal(statusAfter?.recordedHomeMachineId, String(environmentId));
        const workspaceAfter = yield* client[WS_METHODS.botWorkspaceGet]({ botId });
        decodeWire(WS_METHODS.botWorkspaceGet, workspaceAfter);
        assert.equal(workspaceAfter.switchStatus?.recordedHomeMachineId, String(environmentId));

        const mismatch = yield* Effect.exit(
          client[WS_METHODS.botHomeAuthorityRebind]({
            botId,
            expectedHomeMachineId: "not-the-recorded-machine",
            homeMachineId: String(environmentId),
          }),
        );
        expectFailureTag(mismatch, "BotConflictError");
        const noop = yield* Effect.exit(
          client[WS_METHODS.botHomeAuthorityRebind]({
            botId,
            expectedHomeMachineId: String(environmentId),
            homeMachineId: String(environmentId),
          }),
        );
        expectFailureTag(noop, "BotValidationError");
        const unlinked = yield* Effect.exit(
          client[WS_METHODS.botHomeAuthorityRebind]({
            botId,
            expectedHomeMachineId: String(environmentId),
            homeMachineId: "not-a-linked-machine",
          }),
        );
        expectFailureTag(unlinked, "BotValidationError");
      }),
    ),
);

it.effect(
  "Home file writes and memory undo over ws are refused on a machine that only executes the bot",
  () =>
    withBotWsClient([AuthOrchestrationReadScope, AuthOrchestrationOperateScope], ({ client }) =>
      Effect.gen(function* () {
        const created = yield* client[WS_METHODS.botCreate]({ name: "Homed Elsewhere" });
        const botId = created.bot.botId;
        // A bot with no coordinator row is single-machine and stays writable.
        const initial = yield* client[WS_METHODS.botHomeFileWrite]({
          botId,
          path: "MEMORY.md",
          content: "# Memory v1\n",
          clientRequestId: "homed-ws-1",
        });
        const database = yield* BotDatabase.BotDatabase;
        const now = "2026-01-01T01:00:00.000Z";
        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
              INSERT INTO bot_coordinator_state (
                bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
                active_switch_id, home_machine_id
              ) VALUES (
                ${botId}, ${String(environmentId)}, 2, 'active', NULL, ${now}, 'switch-ws-home',
                'machine-H'
              )
              ON CONFLICT(bot_id) DO UPDATE SET
                active_machine_id = excluded.active_machine_id,
                active_epoch = excluded.active_epoch,
                status = excluded.status,
                pending_switch_id = excluded.pending_switch_id,
                active_switch_id = excluded.active_switch_id,
                home_machine_id = excluded.home_machine_id,
                updated_at = excluded.updated_at
            `,
          ),
        );

        const refusedWrite = yield* Effect.exit(
          client[WS_METHODS.botHomeFileWrite]({
            botId,
            path: "MEMORY.md",
            content: "# Memory v2\n",
            baseVersion: initial.revision,
            clientRequestId: "homed-ws-2",
          }),
        );
        expectFailureTag(refusedWrite, "BotConflictError");
        const refusedUndo = yield* Effect.exit(
          client[WS_METHODS.botMemoryRevisionUndo]({
            botId,
            revision: initial.revision,
          }),
        );
        expectFailureTag(refusedUndo, "BotConflictError");
        const afterRefusal = yield* client[WS_METHODS.botHomeFileRead]({
          botId,
          path: "MEMORY.md",
        });
        assert.equal(afterRefusal.content, "# Memory v1\n");
        assert.equal(afterRefusal.revision, initial.revision);

        // On the Home machine (its own machine id) the same RPCs succeed.
        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
              UPDATE bot_coordinator_state
              SET home_machine_id = ${String(environmentId)}
              WHERE bot_id = ${botId}
            `,
          ),
        );
        const allowedWrite = yield* client[WS_METHODS.botHomeFileWrite]({
          botId,
          path: "MEMORY.md",
          content: "# Memory v2\n",
          baseVersion: initial.revision,
          clientRequestId: "homed-ws-3",
        });
        assert.equal(allowedWrite.revision, initial.revision + 1);
        const allowedUndo = yield* client[WS_METHODS.botMemoryRevisionUndo]({
          botId,
          revision: initial.revision,
        });
        assert.equal(allowedUndo.content, "# Memory v1\n");
      }),
    ),
);

it.effect("returns ok false from bots.switch.preflight for an unknown target environment", () =>
  withBotWsClient([AuthOrchestrationReadScope, AuthOrchestrationOperateScope], ({ client }) =>
    Effect.gen(function* () {
      const created = yield* client[WS_METHODS.botCreate]({ name: "Preflight Bot" });
      const coordinator = yield* BotCoordinatorSwitch.BotCoordinatorSwitch;
      yield* coordinator.registerCoordinator(created.bot.botId, environmentId, {
        initialEpoch: 1,
      });
      const report = yield* client[WS_METHODS.botSwitchPreflight]({
        botId: created.bot.botId,
        targetEnvironmentId: EnvironmentId.make("env-unknown-remote"),
      });
      assert.isFalse(report.ok);
    }),
  ),
);

it.effect("never returns a false-green preflight for a reachable remote link", () => {
  const remoteEnvironmentId = EnvironmentId.make("env-reachable-remote");
  return withBotWsClient(
    [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
    ({ client }) =>
      Effect.gen(function* () {
        const created = yield* client[WS_METHODS.botCreate]({ name: "Remote Preflight Bot" });
        const report = yield* client[WS_METHODS.botSwitchPreflight]({
          botId: created.bot.botId,
          targetEnvironmentId: remoteEnvironmentId,
        });
        assert.isFalse(report.ok);
      }),
    {
      peerLinksList: [
        {
          environmentId: remoteEnvironmentId,
          label: "Remote",
          urls: ["https://remote.example"],
          access: "auto",
          linkedAt: DateTime.makeUnsafe(0),
          expiresAt: DateTime.makeUnsafe(1),
          lastReachedAt: null,
          lastError: null,
          status: "reachable",
        },
      ],
    },
  );
});

it.effect("auto-registers local coordinators on bot creation and background ticks", () =>
  withBotWsClient(
    [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
    ({ client }) =>
      Effect.gen(function* () {
        const created = yield* client[WS_METHODS.botCreate]({ name: "Auto Coordinator Bot" });
        const status = yield* client[WS_METHODS.botSwitchStatus]({ botId: created.bot.botId });
        assert.isNotNull(status);
        if (status === null) return;
        assert.equal(status.activeMachineId, String(environmentId));
        assert.equal(status.activeEpoch, 1);
        assert.equal(status.status, "active");
        decodeWire(WS_METHODS.botSwitchStatus, status);

        const outbox = yield* BotActionOutbox.BotActionOutbox;
        const actionId = "action-auto-coordinator-drain";
        yield* outbox.enqueueWithBusinessEffect(
          {
            actionId,
            idempotencyKey: "idem-auto-coordinator-drain",
            targetEnvironmentId: environmentId,
            targetThreadId: "thread:auto-coordinator-bound",
            commandType: "thread.send",
            payload: { text: "Drain automatically" },
            botId: created.bot.botId,
            botEpoch: 1,
          },
          Effect.void,
        );
        const firstTick = yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
        assert.isAtLeast(firstTick.actionsCompleted, 1);
        const drained = Option.getOrThrow(yield* outbox.get(actionId));
        // Real target receipt evidence, not a synthesized completion.
        assert.equal(drained.status, "accepted");
        assert.equal(drained.commandId, `command:bot:outbox:${actionId}`);
        assert.isAtLeast(drained.receiptSequence ?? 0, 1);
        assert.equal(drained.runId, "run:bots-ws-test");

        const bots = yield* BotService.BotService;
        const coordinator = yield* BotCoordinatorSwitch.BotCoordinatorSwitch;
        const legacy = yield* bots.createBotBlank({ name: "Pre-existing Bot" });
        assert.isTrue(Option.isNone(yield* coordinator.getCoordinatorState(legacy.bot.botId)));
        const legacyActionId = "action-legacy-coordinator-drain";
        yield* outbox.enqueueWithBusinessEffect(
          {
            actionId: legacyActionId,
            idempotencyKey: "idem-legacy-coordinator-drain",
            targetEnvironmentId: environmentId,
            targetThreadId: "thread:legacy-coordinator-bound",
            commandType: "thread.send",
            payload: { text: "Drain after auto-registration" },
            botId: legacy.bot.botId,
            botEpoch: 1,
          },
          Effect.void,
        );
        const secondTick = yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
        const legacyState = yield* coordinator.getCoordinatorState(legacy.bot.botId);
        assert.equal(Option.getOrUndefined(legacyState)?.status, "active");
        assert.equal(Option.getOrUndefined(legacyState)?.activeMachineId, String(environmentId));
        assert.equal(Option.getOrUndefined(legacyState)?.activeEpoch, 1);
        assert.isAtLeast(secondTick.actionsCompleted, 1);
        const legacyDrained = Option.getOrThrow(yield* outbox.get(legacyActionId));
        assert.equal(legacyDrained.status, "accepted");
        assert.equal(legacyDrained.commandId, `command:bot:outbox:${legacyActionId}`);
      }),
    { wiredAutomation: false },
  ),
);

it.effect("fails automation runs honestly without a dispatcher", () =>
  withBotRuntimeHarness(
    () =>
      Effect.gen(function* () {
        const bots = yield* BotService.BotService;
        const automations = yield* BotAutomationService.BotAutomationService;
        const { bot } = yield* bots.createBotBlank({ name: "Unwired Automation Bot" });
        yield* automations.saveAutomation({
          automationId: "unwired-auto",
          botId: bot.botId,
          name: "Unwired",
          schedule: "0 9 * * *",
          timeZone: "UTC",
          config: { prompt: "Should not dispatch", wakeBot: true },
        });
        const run = yield* automations.runNow("unwired-auto");
        assert.equal(run.status, "failed");
        assert.isFalse(run.modelWoken);
        assert.equal(run.deliveryStatus, "failed");
        assert.equal(run.errorMessage, "No automation dispatcher is configured on this server.");
      }),
    { wiredAutomation: false },
  ),
);

it.effect("dispatches a wired automation into the chat's bound thread", () =>
  withBotRuntimeHarness(() =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const automations = yield* BotAutomationService.BotAutomationService;
      const repository = yield* BotRepository.BotRepository;
      const database = yield* BotDatabase.BotDatabase;
      const controlStore = yield* ThreadControlStore.ThreadControlStore;
      const { bot, homeChat } = yield* bots.createBotBlank({ name: "Wired Automation Bot" });
      const threadId = ThreadId.make("thread:automation-bound");
      yield* database.transaction(
        Effect.flatMap(SqlClient.SqlClient, (sql) =>
          BotMcpService.issueBotSessionBindingWithSql(sql, {
            botId: bot.botId,
            environmentId: String(environmentId),
            threadId: String(threadId),
            providerInstanceId: "codex",
            providerSessionId: homeChat.chatId,
            bindingId: `binding-${bot.botId}-automation`,
            botEpoch: bot.activeEpoch,
            roleKind: "conversation",
            controlVersion: 0,
          }),
        ),
      );
      yield* automations.saveAutomation({
        automationId: "wired-auto",
        botId: bot.botId,
        name: "Wired",
        schedule: "0 9 * * *",
        timeZone: "UTC",
        config: { prompt: "Check the inbox", wakeBot: true },
      });
      const run = yield* automations.runNow("wired-auto");
      assert.equal(
        run.status,
        "dispatched",
        `run failed: ${run.errorCode ?? "none"}: ${run.errorMessage ?? "none"}`,
      );
      assert.isTrue(run.modelWoken);
      const control = yield* controlStore.getState(environmentId, threadId);
      assert.equal(control.state, "bot_managed");
      assert.equal(control.botId, bot.botId);

      const side = yield* repository.createChat({ botId: bot.botId, kind: "side" });
      yield* automations.saveAutomation({
        automationId: "unbound-auto",
        botId: bot.botId,
        name: "Unbound",
        schedule: "0 9 * * *",
        timeZone: "UTC",
        config: {
          prompt: "Cannot wake here",
          wakeBot: true,
          executionChatId: side.chatId,
          targetKind: "user-named",
          resultsTo: "none",
        },
      });
      const unboundRun = yield* automations.runNow("unbound-auto");
      assert.equal(unboundRun.status, "dispatch_failed");
      assert.isFalse(unboundRun.modelWoken);
      assert.match(unboundRun.errorMessage ?? "", /no bound Chaos thread/i);
    }),
  ),
);

it.effect("drains pending outbox actions and completes a committed coordinator switch", () =>
  withBotRuntimeHarness(
    (_stateDir) =>
      Effect.gen(function* () {
        const bots = yield* BotService.BotService;
        const coordinator = yield* BotCoordinatorSwitch.BotCoordinatorSwitch;
        const outbox = yield* BotActionOutbox.BotActionOutbox;
        const { bot } = yield* bots.createBotBlank({ name: "Background Driver Bot" });
        yield* coordinator.registerCoordinator(bot.botId, "machine-other", { initialEpoch: 1 });
        const targetMachineId = String(environmentId);
        const preflight = yield* coordinator.preflight(bot.botId, targetMachineId, {
          connected: true,
          modelAvailable: true,
          repoMapped: true,
          requiredTools: [],
          availableTools: [],
          authValid: true,
        });
        assert.isTrue(preflight.ok);
        const initiated = yield* coordinator.initiateSwitch(bot.botId, targetMachineId, {
          switchId: "switch-background-1",
          expectedEpoch: 1,
          sourceOffline: false,
        });
        assert.equal(initiated.status, "initiated");
        const committed = yield* coordinator.commitSwitch(
          bot.botId,
          "switch-background-1",
          targetMachineId,
        );
        assert.equal(committed.status, "committed");
        assert.equal(committed.newEpoch, 2);
        const before = yield* coordinator.getCoordinatorState(bot.botId);
        assert.equal(Option.getOrUndefined(before)?.status, "recovering");

        const actionId = "action-background-drain";
        yield* outbox.enqueueWithBusinessEffect(
          {
            actionId,
            idempotencyKey: "idem-background-drain",
            targetEnvironmentId: environmentId,
            targetThreadId: "thread:outbox-bound",
            commandType: "thread.send",
            payload: { text: "Drain this queued message" },
            botId: bot.botId,
            botEpoch: 2,
          },
          Effect.void,
        );
        const result = yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
        assert.isAtLeast(result.switchesCompleted, 1);
        const actionAfter = Option.getOrUndefined(yield* outbox.get(actionId));
        assert.isAtLeast(
          result.actionsCompleted,
          1,
          `action=${actionAfter?.status ?? "missing"}:${actionAfter?.lastError ?? ""}`,
        );
        const after = yield* coordinator.getCoordinatorState(bot.botId);
        assert.equal(Option.getOrUndefined(after)?.status, "active");
        assert.equal(Option.getOrUndefined(after)?.activeEpoch, 2);
        assert.isNull(Option.getOrUndefined(after)?.pendingSwitchId ?? null);
        const drained = Option.getOrThrow(yield* outbox.get(actionId));
        assert.equal(drained.status, "accepted");
        assert.equal(drained.commandId, `command:bot:outbox:${actionId}`);
        assert.isAtLeast(drained.receiptSequence ?? 0, 1);
      }),
    { wiredAutomation: false },
  ),
);

it.effect(
  "handoff uses the real timeline position, validates targetChatId, and queues notify",
  () =>
    withBotWsClient(
      [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      ({ client }) =>
        Effect.gen(function* () {
          const bots = yield* BotService.BotService;
          const outbox = yield* BotActionOutbox.BotActionOutbox;
          const { bot, homeChat } = yield* bots.createBotBlank({ name: "Handoff WS Bot" });
          const invalidTarget = yield* Effect.exit(
            client[WS_METHODS.botHandoffThread]({
              clientRequestId: "handoff-invalid-chat",
              botId: bot.botId,
              environmentId,
              threadId: ThreadId.make("thread:handoff-source"),
              targetChatId: "chat-does-not-exist",
            }),
          );
          expectFailureTag(invalidTarget, "BotNotFoundError");

          const result = yield* client[WS_METHODS.botHandoffThread]({
            clientRequestId: "handoff-valid-chat",
            botId: bot.botId,
            environmentId,
            threadId: ThreadId.make("thread:handoff-source"),
            targetChatId: homeChat.chatId,
            goal: "Finish the exercise",
          });
          assert.equal(result.replayed, false);
          // Queued is not delivered: the response says so instead of pretending the bot saw it.
          assert.equal(result.deliveryStatus, "pending_delivery");
          const actionId = `handoff-notify:${result.handoffId}`;
          const queued = yield* outbox.get(actionId);
          const action = Option.getOrUndefined(queued);
          assert.isDefined(action);
          assert.equal(action?.commandType, "handoff.notify");
          assert.equal(action?.status, "pending");
          assert.equal(action?.targetEnvironmentId, environmentId);
          const payload = JSON.parse(action?.payloadJson ?? "{}") as {
            readonly messagePosition?: number;
            readonly sourceThreadId?: string;
          };
          assert.equal(payload.messagePosition, 7);
          assert.equal(payload.sourceThreadId, "thread:handoff-source");
        }),
      // Force the notify's ensureChatReady launch to fail so the queue path stays under test.
      { threadLaunchControl: { failNext: true } },
    ),
);

it.effect(
  "stage 0 regression C08: connector connect over ws.ts decodes configured and conflicts on reuse",
  () =>
    withBotWsClient(stage0Scopes, ({ client }) =>
      Effect.gen(function* () {
        const first = yield* client[WS_METHODS.botCreate]({
          name: "Connector Owner",
          clientRequestId: "connector-owner",
        });
        const second = yield* client[WS_METHODS.botCreate]({
          name: "Connector Other",
          clientRequestId: "connector-other",
        });

        const connected = yield* client[WS_METHODS.botConnectorsConnect]({
          botId: first.bot.botId,
          platform: "telegram",
          accountId: "connector-ws-account",
          displayName: "Telegram Bot",
          pairingCode: "pair-1",
          allowedSenderIds: ["owner-1"],
        });
        assert.equal(connected.account.accountId, "connector-ws-account");
        assert.equal(connected.account.status, "configured");
        decodeWire(WS_METHODS.botConnectorsConnect, connected);

        const conflict = yield* Effect.exit(
          client[WS_METHODS.botConnectorsConnect]({
            botId: second.bot.botId,
            platform: "telegram",
            accountId: "connector-ws-account",
            displayName: "Telegram Bot",
          }),
        );
        expectFailureTag(conflict, "BotConflictError");
        if (Exit.isFailure(conflict)) {
          const error = Option.getOrUndefined(Cause.findErrorOption(conflict.cause)) as
            | { readonly _tag?: string; readonly code?: string }
            | undefined;
          assert.equal(error?.code, "connector_account_conflict");
        }
      }),
    ),
);

const stage0Scopes = [AuthOrchestrationReadScope, AuthOrchestrationOperateScope] as const;

it.effect("stage 0 regression C01: same create request replays the same bot and home", () =>
  withBotWsClient(stage0Scopes, ({ client }) =>
    Effect.gen(function* () {
      const request = { name: "Ada", clientRequestId: "create-one" };
      const first = yield* client[WS_METHODS.botCreate](request);
      const second = yield* client[WS_METHODS.botCreate](request);
      assert.equal(first.bot.botId, second.bot.botId);
      assert.equal(first.homeChat.chatId, second.homeChat.chatId);
      const { bots } = yield* client[WS_METHODS.botList]({});
      assert.lengthOf(bots, 1);
    }),
  ),
);

const firstGreetingRows = (botId: string) =>
  Effect.gen(function* () {
    const database = yield* BotDatabase.BotDatabase;
    return yield* database.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<{
            readonly action_id: string;
            readonly idempotency_key: string;
            readonly command_type: string;
            readonly status: string;
            readonly target_environment_id: string;
            readonly target_thread_id: string | null;
            readonly bot_epoch: number;
          }>`
            SELECT
              action_id,
              idempotency_key,
              command_type,
              status,
              target_environment_id,
              target_thread_id,
              bot_epoch
            FROM bot_outbox_actions
            WHERE bot_id = ${botId} AND command_type = ${BotService.BOT_FIRST_GREETING_COMMAND_TYPE}
            ORDER BY action_id ASC
          `,
      ),
    );
  });

const occurrences = (text: string, needle: string): number => text.split(needle).length - 1;

const isGreetingSend = (call: Record<string, unknown>, botId: string) =>
  call["commandId"] === `command:bot:outbox:${BotService.firstGreetingActionId(botId)}`;

const greetingSends = (sendCalls: ReadonlyArray<Record<string, unknown>>, botId: string) =>
  sendCalls.filter((call) => isGreetingSend(call, botId));

it.effect("queues exactly one first-greeting action per created bot and stays one on replay", () =>
  withBotWsClient(
    stage0Scopes,
    ({ client }) =>
      Effect.gen(function* () {
        const request = { name: "Greeting Bot", clientRequestId: "greeting-create" };
        const created = yield* client[WS_METHODS.botCreate](request);
        const replay = yield* client[WS_METHODS.botCreate](request);
        assert.equal(replay.bot.botId, created.bot.botId);

        const greeting = yield* firstGreetingRows(created.bot.botId);
        assert.lengthOf(greeting, 1);
        assert.equal(greeting[0]?.action_id, BotService.firstGreetingActionId(created.bot.botId));
        assert.equal(greeting[0]?.idempotency_key, greeting[0]?.action_id);
        assert.equal(greeting[0]?.status, "pending");
        assert.equal(greeting[0]?.target_environment_id, String(environmentId));
        assert.isNull(greeting[0]?.target_thread_id ?? null);
        assert.equal(Number(greeting[0]?.bot_epoch), created.bot.activeEpoch);

        const other = yield* client[WS_METHODS.botCreate]({
          name: "Second Greeting Bot",
          clientRequestId: "greeting-create-2",
        });
        const otherGreeting = yield* firstGreetingRows(other.bot.botId);
        assert.lengthOf(otherGreeting, 1);
        assert.notEqual(otherGreeting[0]?.action_id, greeting[0]?.action_id);

        // A pre-existing bot row created outside the service is never backfilled.
        const repository = yield* BotRepository.BotRepository;
        const legacy = yield* repository.createBot({
          botId: "bot-legacy-no-greeting",
          name: "Legacy",
        });
        assert.lengthOf(yield* firstGreetingRows(legacy.botId), 0);
      }),
    { nativeConversation: true },
  ),
);

it.effect("delivers the first greeting once as a queued turn in the bot's open Home chat", () =>
  withBotWsClient(
    stage0Scopes,
    ({ client, sendCalls }) =>
      Effect.gen(function* () {
        const created = yield* client[WS_METHODS.botCreate]({
          name: "First Greeting Bot",
          clientRequestId: "first-greeting-delivery",
        });
        const botId = created.bot.botId;
        const actionId = BotService.firstGreetingActionId(botId);
        const outbox = yield* BotActionOutbox.BotActionOutbox;

        // Creation committed the greeting but sent nothing yet: a later scan still delivers it.
        const persisted = Option.getOrThrow(yield* outbox.get(actionId));
        assert.equal(persisted.status, "pending");
        assert.lengthOf(greetingSends(sendCalls, botId), 0);

        yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
        const sends = greetingSends(sendCalls, botId);
        assert.lengthOf(sends, 1);
        const sent = sends[0];
        assert.equal(sent?.["threadId"], String(created.homeChat.threadId));
        assert.equal(sent?.["mode"], "queue");
        assert.equal(sent?.["createdBy"], "agent");
        const text = String(sent?.["text"] ?? "");
        // The provider hook supplies the preamble and first-run rules silently; the visible
        // ingress turn carries only the short kickoff.
        assert.equal(occurrences(text, "You are First Greeting Bot, a bot that runs in Chaos"), 0);
        assert.equal(occurrences(text, "## SOUL.md"), 0);
        assert.equal(occurrences(text, BOT_FIRST_RUN_RULES), 0);
        assert.equal(occurrences(text, BOT_CREATED_KICKOFF), 1);
        assert.equal(text, BOT_CREATED_KICKOFF);
        const delivered = Option.getOrThrow(yield* outbox.get(actionId));
        assert.equal(delivered.status, "accepted");
        assert.equal(delivered.targetThreadId, String(created.homeChat.threadId));

        yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
        assert.lengthOf(greetingSends(sendCalls, botId), 1);
        assert.lengthOf(yield* firstGreetingRows(botId), 1);
      }),
    { nativeConversation: true },
  ),
);

it.effect(
  "retries a first greeting while the Home chat has no bound thread and delivers once bound",
  () => {
    const threadLaunchControl = { failNext: false };
    return withBotWsClient(
      stage0Scopes,
      ({ client, sendCalls }) =>
        Effect.gen(function* () {
          const created = yield* client[WS_METHODS.botCreate]({
            name: "Retry Greeting Bot",
            clientRequestId: "first-greeting-retry",
          });
          const botId = created.bot.botId;
          const actionId = BotService.firstGreetingActionId(botId);
          const outbox = yield* BotActionOutbox.BotActionOutbox;
          const database = yield* BotDatabase.BotDatabase;
          yield* database.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              Effect.gen(function* () {
                yield* sql`DELETE FROM chat_bindings WHERE chat_id = ${created.homeChat.chatId}`;
                yield* sql`UPDATE chats SET metadata_json = '{}' WHERE chat_id = ${created.homeChat.chatId}`;
              }),
            ),
          );

          threadLaunchControl.failNext = true;
          yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          assert.lengthOf(greetingSends(sendCalls, botId), 0);
          const waiting = Option.getOrThrow(yield* outbox.get(actionId));
          assert.equal(waiting.status, "pending");
          assert.isNull(waiting.leaseId);
          assert.isNotNull(waiting.nextAttemptAt);
          assert.equal(waiting.attemptNumber, 1);
          assert.include(waiting.lastError ?? "", "no bound Chaos thread yet");

          // The backoff delays the retry instead of hot-looping the next tick.
          yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          assert.lengthOf(greetingSends(sendCalls, botId), 0);

          yield* database.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql`UPDATE bot_outbox_actions SET next_attempt_at = NULL WHERE action_id = ${actionId}`,
            ),
          );
          yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          const sends = greetingSends(sendCalls, botId);
          assert.lengthOf(sends, 1);
          assert.equal(sends[0]?.["threadId"], String(created.homeChat.threadId));
          assert.include(String(sends[0]?.["text"] ?? ""), BOT_CREATED_KICKOFF);
          const delivered = Option.getOrThrow(yield* outbox.get(actionId));
          assert.equal(delivered.status, "accepted");
          assert.equal(delivered.attemptNumber, 2);
        }),
      { nativeConversation: true, threadLaunchControl },
    );
  },
);

it.effect(
  "a first greeting whose resolver keeps retrying is rejected after the retry cap with a visible reason",
  () => {
    const threadLaunchControl = { failNext: false };
    return withBotWsClient(
      stage0Scopes,
      ({ client, sendCalls }) =>
        Effect.gen(function* () {
          const created = yield* client[WS_METHODS.botCreate]({
            name: "Stuck Greeting Bot",
            clientRequestId: "first-greeting-stuck",
          });
          const botId = created.bot.botId;
          const actionId = BotService.firstGreetingActionId(botId);
          const outbox = yield* BotActionOutbox.BotActionOutbox;
          const database = yield* BotDatabase.BotDatabase;
          yield* database.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              Effect.gen(function* () {
                yield* sql`DELETE FROM chat_bindings WHERE chat_id = ${created.homeChat.chatId}`;
                yield* sql`UPDATE chats SET metadata_json = '{}' WHERE chat_id = ${created.homeChat.chatId}`;
              }),
            ),
          );

          const maxAttempts = BotActionOutbox.BOT_OUTBOX_MAX_RESOLVER_RETRY_ATTEMPTS;
          for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
            threadLaunchControl.failNext = true;
            yield* database.transaction(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) =>
                  sql`UPDATE bot_outbox_actions SET next_attempt_at = NULL WHERE action_id = ${actionId}`,
              ),
            );
            yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
            const current = Option.getOrThrow(yield* outbox.get(actionId));
            if (attempt < maxAttempts) {
              assert.equal(current.status, "pending");
              assert.equal(current.attemptNumber, attempt);
              assert.include(current.lastError ?? "", "no bound Chaos thread yet");
            } else {
              assert.equal(current.status, "rejected");
              assert.equal(current.attemptNumber, maxAttempts);
              assert.include(current.lastError ?? "", "no bound Chaos thread yet");
              assert.include(current.lastError ?? "", `after ${maxAttempts} attempts`);
            }
          }
          assert.lengthOf(greetingSends(sendCalls, botId), 0);
          const again = yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          assert.equal(again.actionsRejected, 0);
        }),
      { nativeConversation: true, threadLaunchControl },
    );
  },
);

it.effect(
  "pending first greeting and worker report wakes are terminated when the coordinator moves, never left pending or frozen",
  () =>
    withBotWsClient(
      stage0Scopes,
      ({ client }) =>
        Effect.gen(function* () {
          const created = yield* client[WS_METHODS.botCreate]({
            name: "Switch Pending Wake Bot",
            clientRequestId: "switch-pending-wake",
          });
          const botId = created.bot.botId;
          const database = yield* BotDatabase.BotDatabase;
          const now = "2026-01-01T00:00:00.000Z";
          const workerActionId = "worker-report:switch-pending-wake";
          yield* database.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              Effect.gen(function* () {
                yield* sql`
                  INSERT INTO bot_outbox_actions (
                    action_id, idempotency_key, target_environment_id, target_thread_id,
                    command_type, payload_json, payload_digest, bot_id, bot_epoch, status,
                    created_at, updated_at
                  ) VALUES (
                    ${workerActionId}, ${workerActionId}, ${String(environmentId)}, NULL,
                    'worker.report',
                    '{"workerId":"worker-switch","itemId":"item-switch","kind":"completed","body":"done"}',
                    'digest-switch', ${botId}, 1, 'pending', ${now}, ${now}
                  )
                `;
                // The switch target activated at epoch 2 and, as target activation does, consumed
                // the bot's first run so the old greeting is never replayed there.
                yield* sql`
                  UPDATE bots
                  SET active_epoch = 2, kickoff_status = 'delivered'
                  WHERE bot_id = ${botId}
                `;
                yield* sql`
                  INSERT INTO bot_coordinator_state (
                    bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at
                  ) VALUES (${botId}, 'machine-B', 2, 'active', NULL, ${now})
                  ON CONFLICT(bot_id) DO UPDATE SET
                    active_machine_id = excluded.active_machine_id,
                    active_epoch = excluded.active_epoch,
                    status = excluded.status,
                    pending_switch_id = excluded.pending_switch_id,
                    updated_at = excluded.updated_at
                `;
              }),
            ),
          );
          const wakeRows = () =>
            database.transaction(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) =>
                  sql<{
                    readonly action_id: string;
                    readonly command_type: string;
                    readonly status: string;
                    readonly last_error: string | null;
                  }>`
                    SELECT action_id, command_type, status, last_error
                    FROM bot_outbox_actions
                    WHERE bot_id = ${botId}
                      AND command_type IN ('first.greeting', 'worker.report')
                    ORDER BY action_id ASC
                  `,
              ),
            );
          assert.lengthOf(yield* wakeRows(), 2);

          // The old machine's tick terminalizes what it can no longer claim instead of freezing it
          // when the bot returns, and the new coordinator starts with no stuck local rows.
          yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          const afterOld = yield* wakeRows();
          for (const row of afterOld) {
            assert.equal(
              row.status,
              "cancelled",
              `${row.command_type} must be terminal on the old coordinator, got ${row.status}`,
            );
            assert.include(row.last_error ?? "", "machine-B");
          }
          yield* BotRuntimeLayer.runBotBackgroundTick(EnvironmentId.make("machine-B"));
          const afterNew = yield* wakeRows();
          assert.isTrue(
            afterNew.every((row) => row.status !== "pending" && row.status !== "frozen_unknown"),
          );
          assert.lengthOf(
            afterNew.filter((row) => row.status === "frozen_unknown"),
            0,
          );
        }),
      { nativeConversation: true },
    ),
);

it.effect("rejects a queued first greeting after its first run was already consumed", () =>
  withBotWsClient(
    stage0Scopes,
    ({ client, sendCalls }) =>
      Effect.gen(function* () {
        const created = yield* client[WS_METHODS.botCreate]({
          name: "Consumed Greeting Bot",
          clientRequestId: "first-greeting-consumed",
        });
        const botId = created.bot.botId;
        const actionId = BotService.firstGreetingActionId(botId);
        const outbox = yield* BotActionOutbox.BotActionOutbox;
        const database = yield* BotDatabase.BotDatabase;
        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`UPDATE bots SET kickoff_status = 'delivered' WHERE bot_id = ${botId}`,
          ),
        );

        const tick = yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
        assert.isAtLeast(tick.actionsRejected, 1);
        assert.lengthOf(greetingSends(sendCalls, botId), 0);
        const rejected = Option.getOrThrow(yield* outbox.get(actionId));
        assert.equal(rejected.status, "rejected");
        assert.include(rejected.lastError ?? "", "kickoff_status");

        const again = yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
        assert.equal(again.actionsRejected, 0);
        assert.lengthOf(greetingSends(sendCalls, botId), 0);
      }),
    { nativeConversation: true },
  ),
);

it.effect("never wakes a paused or archived bot with its first greeting", () =>
  withBotWsClient(
    stage0Scopes,
    ({ client, sendCalls }) =>
      Effect.gen(function* () {
        const database = yield* BotDatabase.BotDatabase;
        const outbox = yield* BotActionOutbox.BotActionOutbox;
        for (const status of ["paused", "archived"] as const) {
          const created = yield* client[WS_METHODS.botCreate]({
            name: `${status} Greeting Bot`,
            clientRequestId: `first-greeting-${status}`,
          });
          const botId = created.bot.botId;
          const actionId = BotService.firstGreetingActionId(botId);
          yield* database.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) => sql`UPDATE bots SET status = ${status} WHERE bot_id = ${botId}`,
            ),
          );
          const tick = yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          assert.isAtLeast(tick.actionsRejected, 1);
          assert.lengthOf(greetingSends(sendCalls, botId), 0);
          const rejected = Option.getOrThrow(yield* outbox.get(actionId));
          assert.equal(rejected.status, "rejected");
          assert.include(rejected.lastError ?? "", status);
          assert.isNull(rejected.leaseId);

          const again = yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          assert.equal(again.actionsRejected, 0);
          assert.lengthOf(greetingSends(sendCalls, botId), 0);
          const stillRejected = Option.getOrThrow(yield* outbox.get(actionId));
          assert.equal(stillRejected.status, "rejected");
          assert.equal(stillRejected.attemptNumber, rejected.attemptNumber);
        }
      }),
    { nativeConversation: true },
  ),
);

it.effect("rejects a first greeting with no open Home chat once without retrying", () =>
  withBotWsClient(
    stage0Scopes,
    ({ client, sendCalls }) =>
      Effect.gen(function* () {
        const created = yield* client[WS_METHODS.botCreate]({
          name: "No Home Greeting Bot",
          clientRequestId: "first-greeting-no-home",
        });
        const botId = created.bot.botId;
        const actionId = BotService.firstGreetingActionId(botId);
        const outbox = yield* BotActionOutbox.BotActionOutbox;
        const database = yield* BotDatabase.BotDatabase;
        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql`UPDATE chats SET status = 'archived' WHERE chat_id = ${created.homeChat.chatId}`,
          ),
        );

        const first = yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
        assert.isAtLeast(first.actionsRejected, 1);
        assert.lengthOf(greetingSends(sendCalls, botId), 0);
        const rejected = Option.getOrThrow(yield* outbox.get(actionId));
        assert.equal(rejected.status, "rejected");
        assert.include(rejected.lastError ?? "", "no open Home chat");
        assert.equal(rejected.attemptNumber, 1);

        const second = yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
        assert.equal(second.actionsRejected, 0);
        assert.lengthOf(greetingSends(sendCalls, botId), 0);
        const stored = Option.getOrThrow(yield* outbox.get(actionId));
        assert.equal(stored.status, "rejected");
        assert.equal(stored.attemptNumber, 1);
      }),
    { nativeConversation: true },
  ),
);

it.effect("bots.create binds the Home chat to its launched native thread over WS", () =>
  withBotWsClient(
    stage0Scopes,
    ({ client }) =>
      Effect.gen(function* () {
        const created = yield* client[WS_METHODS.botCreate]({
          name: "Native WS bot",
          clientRequestId: "native-ws",
        });
        assert.equal(created.homeChat.locationState, "ready");
        assert.equal(String(created.homeChat.threadId), "thread:bot-ws-native");
        assert.equal(String(created.homeChat.environmentId), String(environmentId));
        const database = yield* BotDatabase.BotDatabase;
        const rows = yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{
                readonly status: string;
                readonly is_current: number;
                readonly thread_id: string;
              }>`
                SELECT status, is_current, thread_id
                FROM chat_bindings
                WHERE chat_id = ${created.homeChat.chatId}
                ORDER BY generation DESC
                LIMIT 1
              `,
          ),
        );
        assert.equal(rows[0]?.status, "ready");
        assert.equal(rows[0]?.is_current, 1);
        assert.equal(rows[0]?.thread_id, "thread:bot-ws-native");
      }),
    { nativeConversation: true },
  ),
);

it.effect("stage 0 regression C02: changed create payload with the same key conflicts", () =>
  withBotWsClient(stage0Scopes, ({ client }) =>
    Effect.gen(function* () {
      const request = { name: "Ada", clientRequestId: "create-one" };
      yield* client[WS_METHODS.botCreate](request);
      const replay = yield* Effect.exit(
        client[WS_METHODS.botCreate]({ ...request, name: "Grace" }),
      );
      const { bots } = yield* client[WS_METHODS.botList]({});
      assert.deepEqual(
        bots.map((bot) => bot.name),
        ["Ada"],
      );
      expectFailureTag(replay, "BotConflictError");
    }),
  ),
);

it.effect("stage 0 regression C03: unverified switch target cannot pause the source", () =>
  withBotWsClient(stage0Scopes, ({ client }) =>
    Effect.gen(function* () {
      const {
        bot: { botId },
      } = yield* client[WS_METHODS.botCreate]({
        name: "Switch",
        clientRequestId: "switch-create",
      });
      const input = { botId, targetEnvironmentId: EnvironmentId.make("unreachable-machine") };
      const before = yield* client[WS_METHODS.botSwitchStatus]({ botId });
      assert.equal(before?.status, "active");
      assert.isFalse((yield* client[WS_METHODS.botSwitchPreflight](input)).ok);
      const attempt = yield* Effect.exit(client[WS_METHODS.botSwitchInitiate](input));
      const after = yield* client[WS_METHODS.botSwitchStatus]({ botId });
      assert.equal(after?.status, "active");
      assert.equal(after?.activeMachineId, before?.activeMachineId);
      assert.equal(after?.activeEpoch, before?.activeEpoch);
      expectFailureTag(attempt, "BotValidationError");
    }),
  ),
);

it.effect("stage 0 regression C04: deleting a bot releases its local work thread", () =>
  withBotWsClient(stage0Scopes, ({ client }) =>
    Effect.gen(function* () {
      const {
        bot: { botId },
      } = yield* client[WS_METHODS.botCreate]({ name: "Delete", clientRequestId: "del-create" });
      const source = { environmentId, threadId: ThreadId.make("thread:existing") };
      yield* client[WS_METHODS.botHandoffThread]({
        botId,
        ...source,
        goal: "Check",
        clientRequestId: "del-handoff",
      });
      const before = yield* client[WS_METHODS.botThreadControlGet](source);
      assert.equal(before.botId, botId);
      const result = yield* client[WS_METHODS.botDelete]({ botId });
      assert.isTrue(result.deleted);
      const after = yield* client[WS_METHODS.botThreadControlGet](source);
      assert.equal(after.state, "user_owned");
      assert.isNull(after.botId);
    }),
  ),
);

it.effect("stage 0 regression C05: saved home file edit is present in the snapshot manifest", () =>
  withBotWsClient(stage0Scopes, ({ client }) =>
    Effect.gen(function* () {
      const {
        bot: { botId },
      } = yield* client[WS_METHODS.botCreate]({ name: "Files", clientRequestId: "files-create" });
      const path = "MEMORY.md";
      const content = "Stored text";
      yield* client[WS_METHODS.botHomeFileWrite]({
        botId,
        path,
        content,
        clientRequestId: "edit-1",
      });
      const read = yield* client[WS_METHODS.botHomeFileRead]({ botId, path });
      assert.equal(read.content, content);
      const home = yield* BotHomeSnapshot.BotHomeSnapshot;
      const manifest = yield* home.exportSnapshotManifest(botId);
      const file = manifest.files.find((entry) => entry.path === path);
      assert.isDefined(file);
      assert.equal(file?.bytes, new TextEncoder().encode(content).length);
      assert.equal(file?.sha256, BotHomeSnapshot.sha256Hex(new TextEncoder().encode(content)));
    }),
  ),
);

it.effect.each([false, true] as const)(
  "stage 0 regression C06/C07: scheduled ticks honor paused state",
  (paused) =>
    withBotWsClient(stage0Scopes, ({ client }) =>
      Effect.gen(function* () {
        const {
          bot: { botId },
        } = yield* client[WS_METHODS.botCreate]({
          name: "Schedule",
          clientRequestId: "schedule-create",
        });
        const automations = yield* BotAutomationService.BotAutomationService;
        const automationId = "daily";
        yield* automations.saveAutomation({
          automationId,
          botId,
          name: "Daily",
          schedule: "0 9 * * *",
          timeZone: "UTC",
          config: { wakeBot: false, dtstart: Date.parse("2026-12-31T00:00:00Z") },
        });
        if (paused) yield* client[WS_METHODS.botUpdate]({ botId, status: "paused" });
        const due = Date.parse("2027-01-01T09:00:00Z");
        yield* automations.tick(due);
        yield* automations.tick(due + 1000);
        const runs = yield* automations.listRuns(automationId);
        const applied = runs.filter(
          (run) => run.deliveryStatus === "noted" || run.status === "dispatched" || run.modelWoken,
        );
        assert.lengthOf(applied, paused ? 0 : 1);
      }),
    ),
);

it.effect(
  "stage 0 adversarial P0-1: stale control credentials never forge a send or re-bind a user_owned thread",
  () =>
    Effect.gen(function* () {
      const sendCalls: Array<Record<string, unknown>> = [];
      yield* withBotRuntimeHarness(
        () =>
          Effect.gen(function* () {
            const bots = yield* BotService.BotService;
            const outbox = yield* BotActionOutbox.BotActionOutbox;
            const control = yield* ThreadControlStore.ThreadControlStore;
            const threadManagement = yield* ThreadManagementService.ThreadManagementService;
            const { bot } = yield* bots.createBotBlank({ name: "Stale Credentials Bot" });
            const threadId = ThreadId.make("thread:adversarial-control");
            const bound = yield* control.bindToBot(
              environmentId,
              threadId,
              bot.botId,
              "binding-1",
              0,
            );
            assert.equal(bound.state, "bot_managed");
            assert.equal(bound.controlVersion, 1);
            assert.equal(bound.bindingId, "binding-1");

            const staleActionId = "action-adversarial-stale";
            yield* outbox.enqueueWithBusinessEffect(
              {
                actionId: staleActionId,
                idempotencyKey: "idem-adversarial-stale",
                targetEnvironmentId: environmentId,
                targetThreadId: threadId,
                commandType: "thread.send",
                payload: { text: "Stale work" },
                botId: bot.botId,
                botEpoch: bot.activeEpoch,
                controlVersion: 1,
                bindingId: "binding-1",
              },
              Effect.void,
            );
            const claimed = yield* outbox.claimPending(staleActionId, bot.activeEpoch, {
              leaseId: "lease-adversarial",
            });
            assert.equal(claimed[0]?.leaseId, "lease-adversarial");
            yield* outbox.markDispatchedUnknown(staleActionId, { leaseId: "lease-adversarial" });

            const takenOver = yield* control.takeOverByUser(environmentId, threadId);
            assert.equal(takenOver.state, "user_taken_over");
            assert.equal(takenOver.controlVersion, 2);
            const handedBack = yield* control.handBackToBot(
              environmentId,
              threadId,
              bot.botId,
              "binding-1",
              2,
            );
            assert.equal(handedBack.state, "bot_managed");
            assert.equal(handedBack.controlVersion, 3);

            const staleSend = yield* Effect.exit(
              BotRuntimeLayer.sendBotThreadTurn(
                { threadManagement, threadControl: control },
                {
                  environmentId,
                  botId: bot.botId,
                  threadId,
                  text: "Forged send from stale control",
                  commandId: "outbox:action-adversarial-stale",
                  messageId: "outbox-message:action-adversarial-stale",
                  mode: "auto",
                  createdBy: "system",
                  expectedControlVersion: 1,
                  bindingId: "binding-1",
                },
              ),
            );
            assert.isTrue(Exit.isFailure(staleSend));
            assert.lengthOf(sendCalls, 0);

            const rejected = yield* outbox.reject(staleActionId, "stale control credentials", {
              leaseId: "lease-adversarial",
            });
            assert.equal(rejected.status, "rejected");

            // A pending action carrying the pre-handback credentials is cancelled at claim time.
            const pendingActionId = "action-adversarial-pending";
            yield* outbox.enqueueWithBusinessEffect(
              {
                actionId: pendingActionId,
                idempotencyKey: "idem-adversarial-pending",
                targetEnvironmentId: environmentId,
                targetThreadId: threadId,
                commandType: "thread.send",
                payload: { text: "Stale pending work" },
                botId: bot.botId,
                botEpoch: bot.activeEpoch,
                controlVersion: 1,
                bindingId: "binding-1",
              },
              Effect.void,
            );
            const tick = yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
            assert.equal(tick.actionsCompleted, 0);
            assert.lengthOf(sendCalls, 0);
            const pendingRow = Option.getOrThrow(yield* outbox.get(pendingActionId));
            assert.equal(pendingRow.status, "cancelled");
            assert.match(pendingRow.lastError ?? "", /Stale/);

            // Releasing the thread to the user must never be undone by a stale send.
            const released = yield* control.releaseToUser(
              environmentId,
              threadId,
              handedBack.controlVersion,
            );
            assert.equal(released.state, "user_owned");
            assert.equal(released.controlVersion, 4);
            const rebind = yield* Effect.exit(
              BotRuntimeLayer.sendBotThreadTurn(
                { threadManagement, threadControl: control },
                {
                  environmentId,
                  botId: bot.botId,
                  threadId,
                  text: "Rebind attempt",
                  commandId: "outbox:rebind-attempt",
                  messageId: "outbox-message:rebind-attempt",
                  mode: "auto",
                  createdBy: "system",
                  expectedControlVersion: 1,
                  allowInitialBind: false,
                },
              ),
            );
            assert.isTrue(Exit.isFailure(rebind));
            assert.lengthOf(sendCalls, 0);
            const afterRebind = yield* control.getState(environmentId, threadId);
            assert.equal(afterRebind.state, "user_owned");
            assert.equal(afterRebind.controlVersion, 4);

            // Even without credentials, a user_owned thread is only bound on an explicit initial bind.
            const guarded = yield* Effect.exit(
              BotRuntimeLayer.sendBotThreadTurn(
                { threadManagement, threadControl: control },
                {
                  environmentId,
                  botId: bot.botId,
                  threadId,
                  text: "Guarded send",
                  commandId: "outbox:guarded-send",
                  messageId: "outbox-message:guarded-send",
                  mode: "auto",
                  createdBy: "system",
                  allowInitialBind: false,
                },
              ),
            );
            assert.isTrue(Exit.isFailure(guarded));
            assert.lengthOf(sendCalls, 0);
            assert.equal((yield* control.getState(environmentId, threadId)).state, "user_owned");
          }),
        { sendCalls, wiredAutomation: false },
      );
    }),
);

it.effect(
  "stage 0 adversarial P2-3: bots.switch.preflight requires orchestration operate scope",
  () =>
    Effect.gen(function* () {
      yield* withBotWsClient([AuthOrchestrationReadScope], ({ client }) =>
        Effect.gen(function* () {
          const exit = yield* Effect.exit(
            client[WS_METHODS.botSwitchPreflight]({
              botId: "bot-preflight-read-only",
              targetEnvironmentId: EnvironmentId.make("env-preflight-target"),
            }),
          );
          expectFailureTag(exit, "EnvironmentAuthorizationError");
        }),
      );
      yield* withBotWsClient([AuthOrchestrationOperateScope], ({ client }) =>
        Effect.gen(function* () {
          const created = yield* client[WS_METHODS.botCreate]({ name: "Preflight Scope Bot" });
          const report = yield* client[WS_METHODS.botSwitchPreflight]({
            botId: created.bot.botId,
            targetEnvironmentId: EnvironmentId.make("env-preflight-target"),
          });
          assert.isFalse(report.ok);
        }),
      );
    }),
);

it.effect("family 2 adversarial P2-1: bots.get and bots.now.get never open a Home chat", () =>
  withBotWsClient(stage0Scopes, ({ client }) =>
    Effect.gen(function* () {
      const created = yield* client[WS_METHODS.botCreate]({
        name: "Read only bot",
        clientRequestId: "read-only-create",
      });
      const database = yield* BotDatabase.BotDatabase;
      const chatCount = database
        .transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{ readonly count: number }>`
                SELECT COUNT(*) AS count FROM chats WHERE bot_id = ${created.bot.botId}
              `,
          ),
        )
        .pipe(Effect.map((rows) => Number(rows[0]?.count ?? 0)));
      // A read-only call must not resurrect a Home the user archived.
      yield* database.transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) =>
            sql`
              UPDATE chats SET status = 'archived' WHERE chat_id = ${created.homeChat.chatId}
            `,
        ),
      );
      const before = yield* chatCount;

      const now = yield* client[WS_METHODS.botNowGet]({ botId: created.bot.botId });
      decodeWire(WS_METHODS.botNowGet, now);
      const read = yield* Effect.exit(client[WS_METHODS.botGet]({ botId: created.bot.botId }));
      expectFailureTag(read, "BotNotFoundError");

      assert.equal(yield* chatCount, before);
    }),
  ),
);

const stage2Scopes = [AuthOrchestrationReadScope, AuthOrchestrationOperateScope] as const;

it.effect("bots.waits.answer applies once, replays, and refuses a passive event wait", () =>
  withBotWsClient(
    stage2Scopes,
    ({ client }) =>
      Effect.gen(function* () {
        const created = yield* client[WS_METHODS.botCreate]({
          name: "Answer Bot",
          clientRequestId: "answer-create",
        });
        const botId = created.bot.botId;
        const chatId = created.homeChat.chatId;
        assert.equal(created.homeChat.locationState, "ready");
        const database = yield* BotDatabase.BotDatabase;
        const countOutboxActions = () =>
          database
            .transaction(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) =>
                  sql<{ readonly count: number }>`
                  SELECT COUNT(*) AS count
                  FROM bot_outbox_actions
                  WHERE bot_id = ${botId}
                    AND command_type <> ${BotService.BOT_FIRST_GREETING_COMMAND_TYPE}
                `,
              ),
            )
            .pipe(Effect.map((rows) => Number(rows[0]?.count ?? 0)));

        const asked = yield* client[WS_METHODS.botWaitUpsert]({
          botId,
          chatId,
          kind: "decision",
          reason: "Rotate the signing key now?",
        });
        const waitId = asked.wait.waitId;

        const first = yield* client[WS_METHODS.botWaitsAnswer]({
          botId,
          waitId,
          clientRequestId: "answer-first",
          decision: { kind: "approve" },
        });
        decodeWire(WS_METHODS.botWaitsAnswer, first);
        assert.equal(first.outcome, "applied");
        assert.equal(first.wait.status, "resolved");
        assert.equal(first.wait.version, 2);
        assert.equal(first.wait.decision?.kind, "approve");
        assert.equal(first.deliveryActionId, `answer:${waitId}:deliver`);
        assert.isNull(first.deliveryDeferredReason);
        assert.equal(yield* countOutboxActions(), 1);
        const outbox = yield* BotActionOutbox.BotActionOutbox;
        const delivery = Option.getOrThrow(yield* outbox.get(`answer:${waitId}:deliver`));
        assert.equal(delivery.commandType, "chat.turn");
        assert.equal(delivery.operationId, `answer:${waitId}`);
        assert.equal(delivery.stepKey, "deliver");
        assert.equal(delivery.targetThreadId, "thread:bot-ws-native");

        // The second device learns the wait is resolved and adds no second delivery.
        const second = yield* client[WS_METHODS.botWaitsAnswer]({
          botId,
          waitId,
          clientRequestId: "answer-second",
          decision: { kind: "reject" },
        });
        assert.equal(second.outcome, "already_resolved");
        assert.isNull(second.deliveryActionId);
        assert.equal(second.wait.resolution, "approve");
        assert.equal(yield* countOutboxActions(), 1);

        // A retry of the first request returns the stored answer instead of deciding again.
        const replay = yield* client[WS_METHODS.botWaitsAnswer]({
          botId,
          waitId,
          clientRequestId: "answer-first",
          decision: { kind: "approve" },
        });
        assert.equal(replay.outcome, "replayed");
        assert.equal(replay.deliveryActionId, first.deliveryActionId);
        assert.equal(yield* countOutboxActions(), 1);

        // Reusing the key with different content is a conflict, never a second decision.
        const conflict = yield* Effect.exit(
          client[WS_METHODS.botWaitsAnswer]({
            botId,
            waitId,
            clientRequestId: "answer-first",
            decision: { kind: "reject" },
          }),
        );
        expectFailureTag(conflict, "BotConflictError");

        const newerAsk = yield* client[WS_METHODS.botWaitUpsert]({
          botId,
          chatId,
          kind: "decision",
          reason: "Land the migration tonight?",
        });
        const versionConflict = yield* Effect.exit(
          client[WS_METHODS.botWaitsAnswer]({
            botId,
            waitId: newerAsk.wait.waitId,
            clientRequestId: "answer-stale-version",
            expectedVersion: 7,
            decision: { kind: "approve" },
          }),
        );
        expectFailureTag(versionConflict, "BotConflictError");

        const eventWait = yield* client[WS_METHODS.botWaitUpsert]({
          botId,
          chatId,
          kind: "event",
          reason: "Wait for the CI run",
        });
        const eventAnswer = yield* Effect.exit(
          client[WS_METHODS.botWaitsAnswer]({
            botId,
            waitId: eventWait.wait.waitId,
            clientRequestId: "answer-event",
            decision: { kind: "answer", text: "done" },
          }),
        );
        expectFailureTag(eventAnswer, "BotValidationError", "waitId");
        const stillOpen = yield* client[WS_METHODS.botWaitsList]({ botId });
        assert.isTrue(stillOpen.waits.some((wait) => wait.waitId === eventWait.wait.waitId));
      }),
    { nativeConversation: true },
  ),
);

it.effect("bots.waits.answer requires orchestration operate scope", () =>
  withBotWsClient([AuthOrchestrationReadScope], ({ client }) =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(
        client[WS_METHODS.botWaitsAnswer]({
          botId: "bot-answer-read-only",
          waitId: "wait-answer-read-only",
          clientRequestId: "answer-read-only",
          decision: { kind: "approve" },
        }),
      );
      expectFailureTag(exit, "EnvironmentAuthorizationError");
    }),
  ),
);

it.effect(
  "bots.actions.list traces an operation to its run and recheck resolves a frozen action from a real receipt",
  () =>
    withBotWsClient(
      stage2Scopes,
      ({ client }) =>
        Effect.gen(function* () {
          const created = yield* client[WS_METHODS.botCreate]({
            name: "Trace Bot",
            clientRequestId: "trace-create",
          });
          const botId = created.bot.botId;
          const outbox = yield* BotActionOutbox.BotActionOutbox;
          yield* outbox.enqueueWithBusinessEffect(
            {
              actionId: "trace-delivered",
              idempotencyKey: "idem-trace-delivered",
              operationId: "operation:trace",
              stepKey: "deliver",
              commandId: "command:trace-delivered",
              targetEnvironmentId: environmentId,
              targetThreadId: "thread:trace-delivered",
              commandType: "thread.send",
              payload: { text: "Trace me" },
              botId,
              botEpoch: created.bot.activeEpoch,
            },
            Effect.void,
          );
          const tick = yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          assert.isAtLeast(tick.actionsCompleted, 1);

          yield* outbox.enqueueWithBusinessEffect(
            {
              actionId: "trace-frozen",
              idempotencyKey: "idem-trace-frozen",
              operationId: "operation:frozen",
              stepKey: "deliver",
              commandId: "command:trace-frozen",
              targetEnvironmentId: environmentId,
              targetThreadId: "thread:trace-frozen",
              commandType: "thread.send",
              payload: { text: "Freeze me" },
              botId,
              botEpoch: created.bot.activeEpoch,
            },
            Effect.void,
          );
          const claimed = yield* outbox.claimPending("trace-frozen", created.bot.activeEpoch, {
            leaseId: "lease-trace-frozen",
          });
          assert.lengthOf(claimed, 1);
          yield* outbox.markDispatchedUnknown("trace-frozen", {
            leaseId: "lease-trace-frozen",
            commandId: "command:trace-frozen",
            targetThreadId: "thread:trace-frozen",
          });
          yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);

          const listed = yield* client[WS_METHODS.botActionsList]({ botId });
          decodeWire(WS_METHODS.botActionsList, listed);
          const delivered = listed.actions.find((action) => action.actionId === "trace-delivered");
          assert.isDefined(delivered);
          assert.equal(delivered?.operationId, "operation:trace");
          assert.equal(delivered?.stepKey, "deliver");
          assert.equal(delivered?.commandType, "thread.send");
          assert.equal(delivered?.commandId, "command:trace-delivered");
          assert.equal(delivered?.runId, "run:bots-ws-test");
          assert.equal(delivered?.targetEnvironmentId, String(environmentId));
          assert.equal(delivered?.targetThreadId, "thread:trace-delivered");
          assert.equal(delivered?.status, "accepted");
          assert.isAtLeast(delivered?.attemptNumber ?? 0, 1);

          const frozenOnly = yield* client[WS_METHODS.botActionsList]({
            botId,
            status: "frozen_unknown",
          });
          assert.deepEqual(
            frozenOnly.actions.map((action) => action.actionId),
            ["trace-frozen"],
          );
          const frozen = frozenOnly.actions[0]!;
          assert.isNull(frozen.runId);
          assert.equal(frozen.operationId, "operation:frozen");
          assert.match(frozen.lastError ?? "", /no receipt|inconclusive/i);

          // Recheck is refuted by an absent receipt and proven by a real one.
          const unresolved = yield* client[WS_METHODS.botActionsRecheck]({
            botId,
            actionId: "trace-frozen",
          });
          assert.isFalse(unresolved.resolved);
          assert.equal(unresolved.action.status, "frozen_unknown");

          const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
          yield* receipts.insertIfAbsent({
            commandId: CommandId.make("command:trace-frozen"),
            threadId: ThreadId.make("thread:trace-frozen"),
            commandType: "message.dispatch",
            acceptedAt: yield* DateTime.now,
            resultSequence: 41,
            status: "accepted",
            error: null,
          });
          const rechecked = yield* client[WS_METHODS.botActionsRecheck]({
            botId,
            actionId: "trace-frozen",
          });
          decodeWire(WS_METHODS.botActionsRecheck, rechecked);
          assert.isTrue(rechecked.resolved);
          assert.equal(rechecked.action.status, "accepted");
          assert.equal(rechecked.action.commandId, "command:trace-frozen");
          assert.equal(rechecked.action.targetThreadId, "thread:trace-frozen");

          // A second recheck is a read of the accepted row, not a new attempt.
          const stable = yield* client[WS_METHODS.botActionsRecheck]({
            botId,
            actionId: "trace-frozen",
          });
          assert.isTrue(stable.resolved);
          assert.equal(stable.action.status, "accepted");

          const other = yield* client[WS_METHODS.botCreate]({
            name: "Other Trace Bot",
            clientRequestId: "trace-create-other",
          });
          const crossBot = yield* Effect.exit(
            client[WS_METHODS.botActionsRecheck]({
              botId: other.bot.botId,
              actionId: "trace-frozen",
            }),
          );
          expectFailureTag(crossBot, "BotNotFoundError");

          const snapshot = yield* client[WS_METHODS.botWorkspaceGet]({ botId });
          assert.isAtLeast(snapshot.actions?.length ?? 0, 2);
          const snapshotTrace = snapshot.actions?.find(
            (action) => action.actionId === "trace-delivered",
          );
          assert.equal(snapshotTrace?.operationId, "operation:trace");
          assert.equal(snapshotTrace?.runId, "run:bots-ws-test");
        }),
      { wiredAutomation: false },
    ),
);

it.effect(
  "bots.actions.list correlates concurrent worker dispatches and out-of-order reports by persisted worker rows",
  () =>
    withBotWsClient(stage2Scopes, ({ client }) =>
      Effect.gen(function* () {
        const created = yield* client[WS_METHODS.botCreate]({
          name: "Worker Correlation Bot",
          clientRequestId: "worker-correlation-create",
        });
        const botId = created.bot.botId;
        const chatId = created.homeChat.chatId;
        const itemA = yield* client[WS_METHODS.botItemCreate]({
          botId,
          chatId,
          title: "Worker A item",
        });
        const itemB = yield* client[WS_METHODS.botItemCreate]({
          botId,
          chatId,
          title: "Worker B item",
        });
        const itemIdA = itemA.item.itemId;
        const itemIdB = itemB.item.itemId;
        const database = yield* BotDatabase.BotDatabase;
        yield* database.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            Effect.gen(function* () {
              const insertWorker = (input: {
                readonly workerId: string;
                readonly bindingId: string;
                readonly dispatchId: string;
                readonly outboxActionId: string;
                readonly threadId: string;
                readonly itemId: string;
                readonly createdAt: string;
              }) =>
                sql`
                  INSERT INTO bot_workers (
                    worker_id, idempotency_key, bot_id, item_id, chat_id, origin_chat_id,
                    worker_environment_id, worker_thread_id, target_environment_id, dispatch_id,
                    project_id, workspace_root, command_id, command_type, binding_id,
                    outbox_action_id, bot_epoch, control_version, dispatch_status,
                    attachments_json, payload_json, created_at, updated_at
                  ) VALUES (
                    ${input.workerId}, ${`idem:${input.workerId}`}, ${botId}, ${input.itemId},
                    ${chatId}, ${chatId}, ${String(environmentId)}, ${input.threadId},
                    ${String(environmentId)}, ${input.dispatchId}, NULL, NULL,
                    ${`command:bot:worker-dispatch:${input.dispatchId}`}, 'bot.worker.dispatch',
                    ${input.bindingId}, ${input.outboxActionId}, ${created.bot.activeEpoch}, 0,
                    'launched', '[]', '{"prompt":"worker"}', ${input.createdAt}, ${input.createdAt}
                  )
                `;
              const insertAction = (input: {
                readonly actionId: string;
                readonly commandType: string;
                readonly status: string;
                readonly itemId: string | null;
                readonly bindingId: string | null;
                readonly operationId: string | null;
                readonly stepKey: string | null;
                readonly commandId: string | null;
                readonly targetThreadId: string | null;
                readonly payload: unknown;
                readonly createdAt: string;
              }) =>
                sql`
                  INSERT INTO bot_outbox_actions (
                    action_id, idempotency_key, target_environment_id, target_thread_id,
                    command_type, payload_json, payload_digest, operation_id, step_key,
                    command_id, item_id, bot_id, bot_epoch, binding_id, status,
                    created_at, updated_at
                  ) VALUES (
                    ${input.actionId}, ${`idem:${input.actionId}`}, ${String(environmentId)},
                    ${input.targetThreadId}, ${input.commandType}, ${JSON.stringify(input.payload)},
                    ${`digest:${input.actionId}`}, ${input.operationId}, ${input.stepKey},
                    ${input.commandId}, ${input.itemId}, ${botId}, ${created.bot.activeEpoch},
                    ${input.bindingId}, ${input.status}, ${input.createdAt}, ${input.createdAt}
                  )
                `;
              yield* insertWorker({
                workerId: "worker-trace-a",
                bindingId: "binding-trace-a",
                dispatchId: "dispatch-trace-a",
                outboxActionId: "dispatch-action-a",
                threadId: "thread:worker-trace-a",
                itemId: itemIdA,
                createdAt: "2026-01-01T00:00:01.000Z",
              });
              yield* insertWorker({
                workerId: "worker-trace-b",
                bindingId: "binding-trace-b",
                dispatchId: "dispatch-trace-b",
                outboxActionId: "dispatch-action-b",
                threadId: "thread:worker-trace-b",
                itemId: itemIdB,
                createdAt: "2026-01-01T00:00:02.000Z",
              });
              yield* insertWorker({
                workerId: "worker-trace-a2",
                bindingId: "binding-trace-a2",
                dispatchId: "dispatch-trace-a2",
                outboxActionId: "dispatch-action-a2",
                threadId: "thread:worker-trace-a",
                itemId: itemIdA,
                createdAt: "2026-01-01T00:00:05.000Z",
              });
              yield* insertAction({
                actionId: "dispatch-action-a",
                commandType: "bot.worker.dispatch",
                status: "completed",
                itemId: itemIdA,
                bindingId: "binding-trace-a",
                operationId: "dispatch-trace-a",
                stepKey: "dispatch",
                commandId: "command:bot:worker-dispatch:dispatch-trace-a",
                targetThreadId: "thread:worker-trace-a",
                payload: { prompt: "Worker A" },
                createdAt: "2026-01-01T00:00:01.000Z",
              });
              yield* insertAction({
                actionId: "dispatch-action-b",
                commandType: "bot.worker.dispatch",
                status: "completed",
                itemId: itemIdB,
                bindingId: "binding-trace-b",
                operationId: "dispatch-trace-b",
                stepKey: "dispatch",
                commandId: "command:bot:worker-dispatch:dispatch-trace-b",
                targetThreadId: "thread:worker-trace-b",
                payload: { prompt: "Worker B" },
                createdAt: "2026-01-01T00:00:02.000Z",
              });
              yield* insertAction({
                actionId: "report-action-b",
                commandType: "worker.report",
                status: "accepted",
                itemId: itemIdB,
                bindingId: null,
                operationId: null,
                stepKey: null,
                commandId: null,
                targetThreadId: null,
                payload: {
                  workerId: "worker-trace-b",
                  itemId: itemIdB,
                  kind: "completed",
                  body: "Worker B finished",
                },
                createdAt: "2026-01-01T00:00:03.000Z",
              });
              yield* insertAction({
                actionId: "report-action-a",
                commandType: "worker.report",
                status: "completed",
                itemId: itemIdA,
                bindingId: null,
                operationId: null,
                stepKey: null,
                commandId: null,
                targetThreadId: null,
                payload: {
                  workerId: "worker-trace-a",
                  itemId: itemIdA,
                  kind: "failed",
                  body: "Worker A failed",
                },
                createdAt: "2026-01-01T00:00:04.000Z",
              });
              yield* insertAction({
                actionId: "dispatch-action-a2",
                commandType: "bot.worker.dispatch",
                status: "completed",
                itemId: itemIdA,
                bindingId: "binding-trace-a2",
                operationId: "dispatch-trace-a2",
                stepKey: "dispatch",
                commandId: "command:bot:worker-dispatch:dispatch-trace-a2",
                targetThreadId: "thread:worker-trace-a",
                payload: { prompt: "Worker A again" },
                createdAt: "2026-01-01T00:00:05.000Z",
              });
              yield* insertAction({
                actionId: "report-action-a2",
                commandType: "worker.report",
                status: "accepted",
                itemId: itemIdA,
                bindingId: null,
                operationId: null,
                stepKey: null,
                commandId: null,
                targetThreadId: null,
                payload: {
                  workerId: "worker-trace-a2",
                  itemId: itemIdA,
                  kind: "progress",
                  body: "Worker A2 is still running",
                },
                createdAt: "2026-01-01T00:00:06.000Z",
              });
            }),
          ),
        );

        const listed = yield* client[WS_METHODS.botActionsList]({ botId, limit: 50 });
        decodeWire(WS_METHODS.botActionsList, listed);
        const byId = new Map(listed.actions.map((action) => [action.actionId, action] as const));
        const dispatchA = byId.get("dispatch-action-a");
        const dispatchB = byId.get("dispatch-action-b");
        const dispatchA2 = byId.get("dispatch-action-a2");
        const reportA = byId.get("report-action-a");
        const reportB = byId.get("report-action-b");
        const reportA2 = byId.get("report-action-a2");
        assert.isDefined(dispatchA);
        assert.isDefined(dispatchB);
        assert.isDefined(dispatchA2);
        assert.isDefined(reportA);
        assert.isDefined(reportB);
        assert.isDefined(reportA2);

        assert.equal(dispatchA?.workerId, "worker-trace-a");
        assert.equal(dispatchA?.itemId, itemIdA);
        assert.equal(dispatchA?.delegationId, "binding-trace-a");
        assert.isNull(dispatchA?.reportKind);
        assert.isFalse(dispatchA?.reportConfirmed);

        assert.equal(dispatchB?.workerId, "worker-trace-b");
        assert.equal(dispatchB?.itemId, itemIdB);
        assert.equal(dispatchB?.delegationId, "binding-trace-b");
        assert.isNull(dispatchB?.reportKind);
        assert.isFalse(dispatchB?.reportConfirmed);

        assert.equal(reportB?.workerId, "worker-trace-b");
        assert.equal(reportB?.itemId, itemIdB);
        assert.equal(reportB?.delegationId, dispatchB?.delegationId);
        assert.equal(reportB?.reportKind, "completed");
        assert.isTrue(reportB?.reportConfirmed);

        assert.equal(reportA?.workerId, "worker-trace-a");
        assert.equal(reportA?.itemId, itemIdA);
        assert.equal(reportA?.delegationId, dispatchA?.delegationId);
        assert.equal(reportA?.reportKind, "failed");
        assert.isTrue(reportA?.reportConfirmed);

        assert.equal(dispatchA2?.workerId, "worker-trace-a2");
        assert.equal(dispatchA2?.itemId, itemIdA);
        assert.equal(dispatchA2?.delegationId, "binding-trace-a2");
        assert.notEqual(dispatchA2?.delegationId, dispatchA?.delegationId);
        assert.equal(reportA2?.workerId, "worker-trace-a2");
        assert.equal(reportA2?.delegationId, dispatchA2?.delegationId);
        assert.equal(reportA2?.reportKind, "progress");
        assert.isTrue(reportA2?.reportConfirmed);

        assert.notEqual(dispatchA?.workerId, dispatchB?.workerId);
        assert.notEqual(dispatchA?.itemId, dispatchB?.itemId);
        assert.notEqual(dispatchA?.delegationId, dispatchB?.delegationId);

        const snapshot = yield* client[WS_METHODS.botWorkspaceGet]({ botId });
        decodeWire(WS_METHODS.botWorkspaceGet, snapshot);
        const snapshotReportB = snapshot.actions?.find(
          (action) => action.actionId === "report-action-b",
        );
        assert.equal(snapshotReportB?.workerId, "worker-trace-b");
        assert.equal(snapshotReportB?.itemId, itemIdB);
        assert.equal(snapshotReportB?.delegationId, "binding-trace-b");
        assert.equal(snapshotReportB?.reportKind, "completed");
        assert.isTrue(snapshotReportB?.reportConfirmed);
        assert.isTrue(snapshot.workers.some((worker) => worker.workerId === "worker-trace-a"));
        assert.isTrue(snapshot.workers.some((worker) => worker.workerId === "worker-trace-b"));
        assert.isTrue(snapshot.workers.some((worker) => worker.workerId === "worker-trace-a2"));
      }),
    ),
);

it.effect("worker report traces confirm only accepted or completed verified report payloads", () =>
  withBotWsClient(stage2Scopes, ({ client }) =>
    Effect.gen(function* () {
      const created = yield* client[WS_METHODS.botCreate]({
        name: "Worker Report Confirmation Bot",
        clientRequestId: "worker-report-confirm-create",
      });
      const botId = created.bot.botId;
      const chatId = created.homeChat.chatId;
      const item = yield* client[WS_METHODS.botItemCreate]({
        botId,
        chatId,
        title: "Report status item",
      });
      const itemId = item.item.itemId;
      const database = yield* BotDatabase.BotDatabase;
      const control = yield* ThreadControlStore.ThreadControlStore;
      const nowIso = "2026-01-01T00:00:10.000Z";
      yield* control.bindToBot(
        environmentId,
        ThreadId.make("thread:worker-trace-c"),
        botId,
        "binding-trace-c",
        0,
      );
      yield* control.bindToBot(
        environmentId,
        ThreadId.make("thread:worker-trace-taken"),
        botId,
        "binding-trace-taken",
        0,
      );
      yield* control.takeOverByUser(environmentId, ThreadId.make("thread:worker-trace-taken"));
      yield* database.transaction(
        Effect.flatMap(SqlClient.SqlClient, (sql) =>
          Effect.gen(function* () {
            yield* sql`
                INSERT INTO bot_workers (
                  worker_id, idempotency_key, bot_id, item_id, chat_id, origin_chat_id,
                  worker_environment_id, worker_thread_id, target_environment_id, dispatch_id,
                  project_id, workspace_root, command_id, command_type, binding_id,
                  outbox_action_id, bot_epoch, control_version, dispatch_status,
                  attachments_json, payload_json, created_at, updated_at
                ) VALUES (
                  'worker-trace-c', 'idem:worker-trace-c', ${botId}, ${itemId}, ${chatId},
                  ${chatId}, ${String(environmentId)}, 'thread:worker-trace-c',
                  ${String(environmentId)}, 'dispatch-trace-c', NULL, NULL,
                  'command:bot:worker-dispatch:dispatch-trace-c', 'bot.worker.dispatch',
                  'binding-trace-c', 'dispatch-action-c', ${created.bot.activeEpoch}, 0,
                  'launched', '[]', '{"prompt":"worker C"}', ${nowIso}, ${nowIso}
                )
              `;
            yield* sql`
                INSERT INTO bot_workers (
                  worker_id, idempotency_key, bot_id, item_id, chat_id, origin_chat_id,
                  worker_environment_id, worker_thread_id, target_environment_id, dispatch_id,
                  project_id, workspace_root, command_id, command_type, binding_id,
                  outbox_action_id, bot_epoch, control_version, dispatch_status,
                  attachments_json, payload_json, created_at, updated_at
                ) VALUES (
                  'worker-trace-taken', 'idem:worker-trace-taken', ${botId}, ${itemId}, ${chatId},
                  ${chatId}, ${String(environmentId)}, 'thread:worker-trace-taken',
                  ${String(environmentId)}, 'dispatch-trace-taken', NULL, NULL,
                  'command:bot:worker-dispatch:dispatch-trace-taken', 'bot.worker.dispatch',
                  'binding-trace-taken', 'dispatch-action-taken', ${created.bot.activeEpoch}, 0,
                  'launched', '[]', '{"prompt":"worker taken"}', ${nowIso}, ${nowIso}
                )
              `;
            const insertReport = (input: {
              readonly actionId: string;
              readonly status: string;
              readonly payloadJson: string;
              readonly commandType?: string;
              readonly commandId?: string | null;
            }) =>
              sql`
                  INSERT INTO bot_outbox_actions (
                    action_id, idempotency_key, target_environment_id, target_thread_id,
                    command_type, payload_json, payload_digest, command_id, item_id, bot_id,
                    bot_epoch, binding_id, status, created_at, updated_at
                  ) VALUES (
                    ${input.actionId}, ${`idem:${input.actionId}`}, ${String(environmentId)},
                    NULL, ${input.commandType ?? "worker.report"}, ${input.payloadJson},
                    ${`digest:${input.actionId}`}, ${input.commandId ?? null}, ${itemId},
                    ${botId}, ${created.bot.activeEpoch}, NULL, ${input.status},
                    ${nowIso}, ${nowIso}
                  )
                `;
            const validPayload = JSON.stringify({
              workerId: "worker-trace-c",
              itemId,
              kind: "completed",
              body: "Worker C finished",
            });
            for (const status of [
              "pending",
              "claimed",
              "dispatched_unknown",
              "frozen_unknown",
              "cancelled",
              "rejected",
            ] as const) {
              yield* insertReport({
                actionId: `report-${status}`,
                status,
                payloadJson: validPayload,
                ...(status === "frozen_unknown"
                  ? { commandId: "command:report-frozen-unknown" }
                  : {}),
              });
            }
            yield* insertReport({
              actionId: "report-accepted",
              status: "accepted",
              payloadJson: validPayload,
            });
            yield* insertReport({
              actionId: "report-completed",
              status: "completed",
              payloadJson: validPayload,
            });
            yield* insertReport({
              actionId: "report-malformed",
              status: "accepted",
              payloadJson: "{not-json",
            });
            yield* insertReport({
              actionId: "report-missing-worker",
              status: "completed",
              payloadJson: JSON.stringify({ itemId, kind: "completed", body: "missing" }),
            });
            yield* insertReport({
              actionId: "report-invalid-kind",
              status: "accepted",
              payloadJson: JSON.stringify({
                workerId: "worker-trace-c",
                itemId,
                kind: "unknown",
                body: "bad kind",
              }),
            });
            yield* insertReport({
              actionId: "report-taken-over",
              status: "completed",
              payloadJson: JSON.stringify({
                workerId: "worker-trace-taken",
                itemId,
                kind: "completed",
                body: "taken over worker",
              }),
            });
            yield* insertReport({
              actionId: "report-unknown-worker",
              status: "completed",
              payloadJson: JSON.stringify({
                workerId: "worker-does-not-exist",
                itemId,
                kind: "completed",
                body: "unknown worker",
              }),
            });
            yield* insertReport({
              actionId: "report-other-command",
              status: "completed",
              commandType: "handoff.notify",
              payloadJson: validPayload,
            });
          }),
        ),
      );

      const listed = yield* client[WS_METHODS.botActionsList]({ botId, limit: 50 });
      decodeWire(WS_METHODS.botActionsList, listed);
      const byId = new Map(listed.actions.map((action) => [action.actionId, action] as const));
      for (const status of [
        "pending",
        "claimed",
        "dispatched_unknown",
        "frozen_unknown",
        "cancelled",
        "rejected",
      ] as const) {
        const action = byId.get(`report-${status}`);
        assert.isDefined(action);
        assert.equal(action?.reportKind, "completed");
        assert.isFalse(action?.reportConfirmed, `${status} must not confirm a report`);
      }
      assert.isTrue(byId.get("report-accepted")?.reportConfirmed);
      assert.isTrue(byId.get("report-completed")?.reportConfirmed);
      assert.isFalse(byId.get("report-taken-over")?.reportConfirmed);
      assert.equal(byId.get("report-taken-over")?.workerId, "worker-trace-taken");
      assert.equal(byId.get("report-taken-over")?.delegationId, "binding-trace-taken");
      assert.isFalse(byId.get("report-unknown-worker")?.reportConfirmed);
      assert.equal(byId.get("report-unknown-worker")?.workerId, "worker-does-not-exist");
      assert.isFalse(byId.get("report-malformed")?.reportConfirmed);
      assert.isNull(byId.get("report-malformed")?.reportKind);
      assert.isFalse(byId.get("report-missing-worker")?.reportConfirmed);
      assert.isFalse(byId.get("report-invalid-kind")?.reportConfirmed);
      assert.isNull(byId.get("report-invalid-kind")?.reportKind);
      assert.isFalse(byId.get("report-other-command")?.reportConfirmed);
      assert.isNull(byId.get("report-other-command")?.reportKind);

      const rechecked = yield* client[WS_METHODS.botActionsRecheck]({
        botId,
        actionId: "report-frozen_unknown",
      });
      decodeWire(WS_METHODS.botActionsRecheck, rechecked);
      assert.isFalse(rechecked.resolved);
      assert.equal(rechecked.action.workerId, "worker-trace-c");
      assert.equal(rechecked.action.delegationId, "binding-trace-c");
      assert.equal(rechecked.action.reportKind, "completed");
      assert.isFalse(rechecked.action.reportConfirmed);
    }),
  ),
);

it.effect("bots.chats.ensureReady relaunches a failed side chat onto a ready thread", () =>
  withBotWsClient(
    stage2Scopes,
    ({ client }) =>
      Effect.gen(function* () {
        const created = yield* client[WS_METHODS.botCreate]({
          name: "Ready Bot",
          clientRequestId: "ready-create",
        });
        const botId = created.bot.botId;
        const repository = yield* BotRepository.BotRepository;
        const database = yield* BotDatabase.BotDatabase;
        const side = yield* repository.createChat({
          botId,
          kind: "side",
          title: "Relaunch me",
        });
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        // The persisted state a failed launch leaves behind: no thread, binding not current.
        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql`
              INSERT INTO chat_bindings (
                chat_id,
                generation,
                bot_id,
                environment_id,
                thread_id,
                status,
                operation_id,
                is_current,
                failure_json,
                created_at,
                updated_at
              ) VALUES (
                ${side.chatId},
                1,
                ${botId},
                ${String(environmentId)},
                '',
                'failed',
                ${`binding:${side.chatId}:1`},
                0,
                ${JSON.stringify({ kind: "launch_failed" })},
                ${nowIso},
                ${nowIso}
              )
            `,
          ),
        );

        const relaunched = yield* client[WS_METHODS.botChatsEnsureReady]({
          botId,
          chatId: side.chatId,
        });
        decodeWire(WS_METHODS.botChatsEnsureReady, relaunched);
        assert.equal(relaunched.chat.status, "open");
        assert.equal(relaunched.chat.locationState, "ready");
        assert.equal(String(relaunched.chat.threadId), "thread:bot-ws-native-2");
        const rows = yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{
                readonly status: string;
                readonly is_current: number;
                readonly thread_id: string;
              }>`
                SELECT status, is_current, thread_id
                FROM chat_bindings
                WHERE chat_id = ${side.chatId}
                ORDER BY generation DESC
                LIMIT 1
              `,
          ),
        );
        assert.equal(rows[0]?.status, "ready");
        assert.equal(rows[0]?.is_current, 1);
        assert.equal(rows[0]?.thread_id, "thread:bot-ws-native-2");

        // A second call reads the ready binding instead of launching another thread.
        const again = yield* client[WS_METHODS.botChatsEnsureReady]({
          botId,
          chatId: side.chatId,
        });
        assert.equal(String(again.chat.threadId), "thread:bot-ws-native-2");
        assert.equal(again.chat.generation, relaunched.chat.generation);

        const missing = yield* Effect.exit(
          client[WS_METHODS.botChatsEnsureReady]({ botId, chatId: "chat-missing" }),
        );
        expectFailureTag(missing, "BotNotFoundError");
      }),
    { nativeConversation: true },
  ),
);

it.effect("bots.workers.list reports the native run state instead of the control state", () =>
  withBotWsClient(
    stage2Scopes,
    ({ client }) =>
      Effect.gen(function* () {
        const created = yield* client[WS_METHODS.botCreate]({
          name: "Run State Bot",
          clientRequestId: "run-state-create",
        });
        const botId = created.bot.botId;
        const chatId = created.homeChat.chatId;
        const item = yield* client[WS_METHODS.botItemCreate]({
          botId,
          chatId,
          title: "Run the checks",
        });
        const itemId = item.item.itemId;
        const handoff = yield* BotHandoffService.BotHandoffService;
        const localThreadId = ThreadId.make("thread:worker-run-local");
        yield* handoff.dispatchWorkerForItem({
          botId,
          itemId,
          chatId,
          workerEnvironmentId: environmentId,
          workerThreadId: localThreadId,
          commandId: "command:worker-run-local",
          payload: { prompt: "Run the local checks" },
          botEpoch: created.bot.activeEpoch,
          idempotencyKey: "worker-run-local",
        });
        const control = yield* ThreadControlStore.ThreadControlStore;
        const takenOver = yield* control.takeOverByUser(environmentId, localThreadId);
        assert.equal(takenOver.state, "user_taken_over");

        const remoteThreadId = ThreadId.make("thread:worker-run-remote");
        yield* handoff.dispatchWorkerForItem({
          botId,
          itemId,
          chatId,
          workerEnvironmentId: EnvironmentId.make("env-worker-run-remote"),
          workerThreadId: remoteThreadId,
          commandId: "command:worker-run-remote",
          payload: { prompt: "Run the remote checks" },
          botEpoch: created.bot.activeEpoch,
          idempotencyKey: "worker-run-remote",
        });

        const listed = yield* client[WS_METHODS.botWorkersList]({ botId });
        decodeWire(WS_METHODS.botWorkersList, listed);
        assert.lengthOf(listed.workers, 2);
        const local = listed.workers.find(
          (worker) => String(worker.workerThreadId) === String(localThreadId),
        );
        // Its control state is the user's, yet its run is still executing here.
        assert.equal(local?.control.state, "user_taken_over");
        assert.equal(local?.runStatus, "running");
        assert.equal(local?.latestRunId, "run:worker-run-local");
        const remote = listed.workers.find(
          (worker) => String(worker.workerThreadId) === String(remoteThreadId),
        );
        assert.equal(remote?.runStatus, "unknown");
        assert.isNull(remote?.latestRunId);

        // Filtering is by native run state, independently from the control state.
        const running = yield* client[WS_METHODS.botWorkersList]({
          botId,
          status: "running",
        });
        decodeWire(WS_METHODS.botWorkersList, running);
        assert.deepEqual(
          running.workers.map((worker) => String(worker.workerThreadId)),
          [String(localThreadId)],
        );
        const unknown = yield* client[WS_METHODS.botWorkersList]({
          botId,
          status: "unknown",
        });
        assert.deepEqual(
          unknown.workers.map((worker) => String(worker.workerThreadId)),
          [String(remoteThreadId)],
        );
        const botManaged = yield* client[WS_METHODS.botWorkersList]({
          botId,
          controlState: "bot_managed",
        });
        assert.deepEqual(
          botManaged.workers.map((worker) => String(worker.workerThreadId)),
          [String(remoteThreadId)],
        );
        const takenOverWorkers = yield* client[WS_METHODS.botWorkersList]({
          botId,
          controlState: "user_taken_over",
        });
        assert.deepEqual(
          takenOverWorkers.workers.map((worker) => String(worker.workerThreadId)),
          [String(localThreadId)],
        );

        const snapshot = yield* client[WS_METHODS.botWorkspaceGet]({ botId });
        const snapshotLocal = snapshot.workers.find(
          (worker) => String(worker.workerThreadId) === String(localThreadId),
        );
        assert.equal(snapshotLocal?.runStatus, "running");
        assert.equal(snapshotLocal?.latestRunId, "run:worker-run-local");
      }),
    {
      nativeRuns: {
        "thread:worker-run-local": { status: "running", latestRunId: "run:worker-run-local" },
      },
    },
  ),
);

it.effect(
  "M6b: bots.workers.stop interrupts an active local worker and reports an idle worker",
  () =>
    withBotWsClient(
      stage2Scopes,
      ({ client, sendCalls }) =>
        Effect.gen(function* () {
          const created = yield* client[WS_METHODS.botCreate]({ name: "Worker Stop Bot" });
          const botId = created.bot.botId;
          const chatId = created.homeChat.chatId;
          const item = yield* client[WS_METHODS.botItemCreate]({
            botId,
            chatId,
            title: "Stop the worker",
          });
          const itemId = item.item.itemId;
          const handoff = yield* BotHandoffService.BotHandoffService;
          const activeThreadId = ThreadId.make("thread:worker-stop-active");
          const activeDispatch = yield* handoff.dispatchWorkerForItem({
            botId,
            itemId,
            chatId,
            workerEnvironmentId: environmentId,
            workerThreadId: activeThreadId,
            commandId: "command:worker-stop-active",
            payload: { prompt: "Run the active worker" },
            botEpoch: created.bot.activeEpoch,
            idempotencyKey: "worker-stop-active",
          });
          const idleThreadId = ThreadId.make("thread:worker-stop-idle");
          const idleDispatch = yield* handoff.dispatchWorkerForItem({
            botId,
            itemId,
            chatId,
            workerEnvironmentId: environmentId,
            workerThreadId: idleThreadId,
            commandId: "command:worker-stop-idle",
            payload: { prompt: "Run the idle worker" },
            botEpoch: created.bot.activeEpoch,
            idempotencyKey: "worker-stop-idle",
          });
          const stopped = yield* client[WS_METHODS.botWorkersStop]({
            botId,
            workerId: activeDispatch.workerId,
            environmentId,
            threadId: activeThreadId,
          });
          decodeWire(WS_METHODS.botWorkersStop, stopped);
          assert.deepEqual(stopped, {
            stopped: true,
            workerId: activeDispatch.workerId,
            threadId: activeThreadId,
            runId: RunId.make("run:worker-stop-active"),
            status: "interrupted",
          });
          const interrupts = sendCalls.filter((call) => call["type"] === "run.interrupt");
          assert.lengthOf(interrupts, 1);
          assert.equal(interrupts[0]?.["threadId"], String(activeThreadId));
          assert.equal(interrupts[0]?.["runId"], "run:worker-stop-active");

          const idle = yield* client[WS_METHODS.botWorkersStop]({
            botId,
            workerId: idleDispatch.workerId,
            environmentId,
            threadId: idleThreadId,
          });
          decodeWire(WS_METHODS.botWorkersStop, idle);
          assert.deepEqual(idle, {
            stopped: false,
            workerId: idleDispatch.workerId,
            threadId: idleThreadId,
            runId: null,
            status: "already_idle",
          });

          const otherBot = yield* client[WS_METHODS.botCreate]({ name: "Other Worker Bot" });
          const wrongBot = yield* Effect.exit(
            client[WS_METHODS.botWorkersStop]({
              botId: otherBot.bot.botId,
              workerId: activeDispatch.workerId,
              environmentId,
              threadId: activeThreadId,
            }),
          );
          expectFailureTag(wrongBot, "BotNotFoundError");
          const wrongWorker = yield* Effect.exit(
            client[WS_METHODS.botWorkersStop]({
              botId,
              workerId: "worker-missing",
              environmentId,
              threadId: activeThreadId,
            }),
          );
          expectFailureTag(wrongWorker, "BotNotFoundError");
          const wrongThread = yield* Effect.exit(
            client[WS_METHODS.botWorkersStop]({
              botId,
              workerId: activeDispatch.workerId,
              environmentId,
              threadId: ThreadId.make("thread:worker-stop-wrong"),
            }),
          );
          expectFailureTag(wrongThread, "BotNotFoundError");
        }),
      {
        nativeRuns: {
          "thread:worker-stop-active": {
            status: "running",
            latestRunId: "run:worker-stop-active",
          },
        },
      },
    ),
);

it.effect("M6b: bots.workers.stop interrupts a remote worker through the peer link", () => {
  const remoteEnvironmentId = EnvironmentId.make("env-worker-stop-remote");
  const remoteThreadId = ThreadId.make("thread:worker-stop-remote");
  const requests: Array<{ readonly url: string; readonly payload: Record<string, unknown> }> = [];
  let remoteRunStatus = "running";
  let resolveFails = false;
  const fetchImpl: typeof fetch = async (url, init) => {
    const payload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    requests.push({ url: String(url), payload });
    const pathname = new URL(String(url)).pathname;
    if (pathname === "/bot-switch/run-status") {
      return new Response(
        JSON.stringify({
          state: "readable",
          threadId: String(remoteThreadId),
          runs: [{ id: "run-remote-stop", status: remoteRunStatus }],
          messages: [],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (pathname === "/bot-switch/interrupt-run") {
      return new Response(
        JSON.stringify({ state: "interrupted", threadId: String(remoteThreadId) }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({ error: "not_found" }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  };
  const peerLinks = {
    resolve: () =>
      resolveFails
        ? Effect.fail(
            new PeerLinkError({
              reason: "unknown_link",
              message: `No peer link is stored for ${remoteEnvironmentId}.`,
            }),
          )
        : Effect.succeed({
            link: {} as never,
            url: "http://peer-stop.test",
            token: "peer-token",
            capabilities: {} as never,
            fetchImpl,
          }),
  } as unknown as PeerLinks.PeerLinks["Service"];
  return withBotWsClient(
    stage2Scopes,
    ({ client }) =>
      Effect.gen(function* () {
        const created = yield* client[WS_METHODS.botCreate]({ name: "Remote Worker Stop Bot" });
        const botId = created.bot.botId;
        const chatId = created.homeChat.chatId;
        const item = yield* client[WS_METHODS.botItemCreate]({
          botId,
          chatId,
          title: "Stop the remote worker",
        });
        const itemId = item.item.itemId;
        const handoff = yield* BotHandoffService.BotHandoffService;
        const dispatched = yield* handoff.dispatchWorkerForItem({
          botId,
          itemId,
          chatId,
          workerEnvironmentId: environmentId,
          targetEnvironmentId: remoteEnvironmentId,
          originEnvironmentId: environmentId,
          workerThreadId: remoteThreadId,
          commandId: "command:worker-stop-remote",
          payload: { prompt: "Run on the peer" },
          botEpoch: created.bot.activeEpoch,
          idempotencyKey: "worker-stop-remote",
        });
        const database = yield* BotDatabase.BotDatabase;
        yield* database.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            Effect.gen(function* () {
              yield* sql`
                UPDATE bot_workers
                SET remote_run_id = 'run-remote-stop'
                WHERE worker_id = ${dispatched.workerId}
              `;
              yield* sql`
                UPDATE bot_coordinator_state
                SET active_machine_id = ${String(remoteEnvironmentId)},
                  active_epoch = 2,
                  status = 'active',
                  pending_switch_id = NULL,
                  active_switch_id = 'switch-remote-stop',
                  home_machine_id = ${String(environmentId)},
                  updated_at = '2026-12-23T00:00:00.000Z'
                WHERE bot_id = ${botId}
              `;
            }),
          ),
        );
        const stopped = yield* client[WS_METHODS.botWorkersStop]({
          botId,
          workerId: dispatched.workerId,
          environmentId: remoteEnvironmentId,
          threadId: remoteThreadId,
        });
        decodeWire(WS_METHODS.botWorkersStop, stopped);
        assert.equal(stopped.stopped, true);
        assert.equal(stopped.status, "interrupted");
        assert.equal(stopped.runId, "run-remote-stop");
        assert.lengthOf(requests, 2);
        const runStatusRequest = requests[0]?.payload["request"] as
          | {
              readonly purpose?: string;
              readonly switchId?: string;
              readonly epoch?: number;
              readonly threadId?: string;
              readonly runId?: string;
            }
          | undefined;
        assert.equal(runStatusRequest?.purpose, "run-status");
        assert.equal(runStatusRequest?.switchId, "switch-remote-stop");
        assert.equal(runStatusRequest?.epoch, 2);
        assert.equal(runStatusRequest?.threadId, String(remoteThreadId));
        assert.equal(runStatusRequest?.runId, "run-remote-stop");
        const interruptRequest = requests[1]?.payload["request"] as
          | {
              readonly purpose?: string;
              readonly switchId?: string;
              readonly threadId?: string;
              readonly runId?: string;
            }
          | undefined;
        assert.equal(interruptRequest?.purpose, "interrupt-run");
        assert.equal(interruptRequest?.switchId, "switch-remote-stop");
        assert.equal(interruptRequest?.threadId, String(remoteThreadId));
        assert.equal(interruptRequest?.runId, "run-remote-stop");

        remoteRunStatus = "completed";
        const idle = yield* client[WS_METHODS.botWorkersStop]({
          botId,
          workerId: dispatched.workerId,
          environmentId: remoteEnvironmentId,
          threadId: remoteThreadId,
        });
        decodeWire(WS_METHODS.botWorkersStop, idle);
        assert.equal(idle.stopped, false);
        assert.equal(idle.status, "already_idle");
        assert.isNull(idle.runId);
        // One run-scoped read for the recorded run, then a thread-scoped scan for a live one.
        assert.lengthOf(requests, 4);
        const scanRequest = requests[3]?.payload["request"] as
          | { readonly purpose?: string; readonly runId?: string }
          | undefined;
        assert.equal(scanRequest?.purpose, "run-status");
        assert.isUndefined(scanRequest?.runId);

        resolveFails = true;
        const unreachable = yield* Effect.exit(
          client[WS_METHODS.botWorkersStop]({
            botId,
            workerId: dispatched.workerId,
            environmentId: remoteEnvironmentId,
            threadId: remoteThreadId,
          }),
        );
        expectFailureTag(unreachable, "BotConflictError");
      }),
    { peerLinks },
  );
});

it.effect("bots.workers.stop uses a distinct command id for each active run", () => {
  const scriptedRuns: Record<string, { status: string; latestRunId: string | null }> = {
    "thread:worker-stop-runs": { status: "running", latestRunId: "run:worker-stop-a" },
  };
  return withBotWsClient(
    stage2Scopes,
    ({ client, sendCalls }) =>
      Effect.gen(function* () {
        const created = yield* client[WS_METHODS.botCreate]({ name: "Worker Stop Runs Bot" });
        const botId = created.bot.botId;
        const chatId = created.homeChat.chatId;
        const item = yield* client[WS_METHODS.botItemCreate]({
          botId,
          chatId,
          title: "Stop each run",
        });
        const threadId = ThreadId.make("thread:worker-stop-runs");
        const handoff = yield* BotHandoffService.BotHandoffService;
        const dispatched = yield* handoff.dispatchWorkerForItem({
          botId,
          itemId: item.item.itemId,
          chatId,
          workerEnvironmentId: environmentId,
          workerThreadId: threadId,
          commandId: "command:worker-stop-runs",
          payload: { prompt: "Run A then B" },
          botEpoch: created.bot.activeEpoch,
          idempotencyKey: "worker-stop-runs",
        });
        const first = yield* client[WS_METHODS.botWorkersStop]({
          botId,
          workerId: dispatched.workerId,
          environmentId,
          threadId,
        });
        decodeWire(WS_METHODS.botWorkersStop, first);
        assert.equal(first.status, "interrupted");
        assert.equal(first.runId, "run:worker-stop-a");
        scriptedRuns["thread:worker-stop-runs"] = {
          status: "running",
          latestRunId: "run:worker-stop-b",
        };
        const second = yield* client[WS_METHODS.botWorkersStop]({
          botId,
          workerId: dispatched.workerId,
          environmentId,
          threadId,
        });
        decodeWire(WS_METHODS.botWorkersStop, second);
        assert.equal(second.status, "interrupted");
        assert.equal(second.runId, "run:worker-stop-b");
        const interrupts = sendCalls.filter((call) => call["type"] === "run.interrupt");
        assert.lengthOf(interrupts, 2);
        assert.equal(
          interrupts[0]?.["commandId"],
          `bot-worker-stop:${dispatched.workerId}:run:worker-stop-a`,
        );
        assert.equal(
          interrupts[1]?.["commandId"],
          `bot-worker-stop:${dispatched.workerId}:run:worker-stop-b`,
        );
        assert.notEqual(interrupts[0]?.["commandId"], interrupts[1]?.["commandId"]);
      }),
    { nativeRuns: scriptedRuns },
  );
});

it.effect("bots.workers.stop stops a remote worker for a fresh bot with no active switch", () => {
  const remoteEnvironmentId = EnvironmentId.make("env-worker-stop-fresh");
  const remoteThreadId = ThreadId.make("thread:worker-stop-fresh");
  const requests: Array<{ readonly url: string; readonly payload: Record<string, unknown> }> = [];
  const fetchImpl: typeof fetch = async (url, init) => {
    const payload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    requests.push({ url: String(url), payload });
    const pathname = new URL(String(url)).pathname;
    if (pathname === "/bot-switch/run-status") {
      return new Response(
        JSON.stringify({
          state: "readable",
          threadId: String(remoteThreadId),
          runs: [{ id: "run-fresh-remote", status: "running" }],
          messages: [],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (pathname === "/bot-switch/interrupt-run") {
      return new Response(
        JSON.stringify({ state: "interrupted", threadId: String(remoteThreadId) }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({ error: "not_found" }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  };
  const peerLinks = {
    resolve: () =>
      Effect.succeed({
        link: {} as never,
        url: "http://peer-fresh.test",
        token: "peer-token",
        capabilities: {} as never,
        fetchImpl,
      }),
  } as unknown as PeerLinks.PeerLinks["Service"];
  return withBotWsClient(
    stage2Scopes,
    ({ client }) =>
      Effect.gen(function* () {
        const created = yield* client[WS_METHODS.botCreate]({ name: "Fresh Remote Stop Bot" });
        const botId = created.bot.botId;
        const chatId = created.homeChat.chatId;
        const item = yield* client[WS_METHODS.botItemCreate]({
          botId,
          chatId,
          title: "Stop the fresh worker",
        });
        const handoff = yield* BotHandoffService.BotHandoffService;
        const dispatched = yield* handoff.dispatchWorkerForItem({
          botId,
          itemId: item.item.itemId,
          chatId,
          workerEnvironmentId: environmentId,
          targetEnvironmentId: remoteEnvironmentId,
          originEnvironmentId: environmentId,
          workerThreadId: remoteThreadId,
          commandId: "command:worker-stop-fresh",
          payload: { prompt: "Run on the fresh peer" },
          botEpoch: created.bot.activeEpoch,
          idempotencyKey: "worker-stop-fresh",
        });
        const database = yield* BotDatabase.BotDatabase;
        yield* database.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            Effect.gen(function* () {
              yield* sql`
                  UPDATE bot_workers
                  SET remote_run_id = 'run-fresh-remote'
                  WHERE worker_id = ${dispatched.workerId}
                `;
              yield* sql`
                  UPDATE bot_coordinator_state
                  SET active_machine_id = ${String(environmentId)},
                    active_epoch = 1,
                    status = 'active',
                    pending_switch_id = NULL,
                    active_switch_id = NULL,
                    home_machine_id = ${String(environmentId)}
                  WHERE bot_id = ${botId}
                `;
            }),
          ),
        );
        const listed = yield* client[WS_METHODS.botWorkersList]({ botId });
        decodeWire(WS_METHODS.botWorkersList, listed);
        const remoteView = listed.workers.find(
          (worker) => String(worker.workerThreadId) === String(remoteThreadId),
        );
        // A dispatched remote bot-managed worker stays stoppable instead of hiding under unknown.
        assert.equal(remoteView?.runStatus, "running");
        assert.equal(remoteView?.latestRunId, "run-fresh-remote");

        const stopped = yield* client[WS_METHODS.botWorkersStop]({
          botId,
          workerId: dispatched.workerId,
          environmentId: remoteEnvironmentId,
          threadId: remoteThreadId,
        });
        decodeWire(WS_METHODS.botWorkersStop, stopped);
        assert.equal(stopped.stopped, true);
        assert.equal(stopped.status, "interrupted");
        assert.equal(stopped.runId, "run-fresh-remote");
        assert.lengthOf(requests, 2);
        const runStatusRequest = requests[0]?.payload["request"] as
          | {
              readonly purpose?: string;
              readonly switchId?: string;
              readonly epoch?: number;
              readonly threadId?: string;
              readonly runId?: string;
              readonly commandId?: string;
            }
          | undefined;
        assert.equal(runStatusRequest?.purpose, "run-status");
        assert.equal(runStatusRequest?.switchId, "worker-stop");
        assert.equal(runStatusRequest?.epoch, 1);
        assert.equal(runStatusRequest?.threadId, String(remoteThreadId));
        assert.equal(runStatusRequest?.runId, "run-fresh-remote");
        assert.equal(
          runStatusRequest?.commandId,
          `bot-worker-stop:${dispatched.workerId}:run-fresh-remote`,
        );
        const interruptRequest = requests[1]?.payload["request"] as
          | {
              readonly purpose?: string;
              readonly switchId?: string;
              readonly runId?: string;
              readonly commandId?: string;
            }
          | undefined;
        assert.equal(interruptRequest?.purpose, "interrupt-run");
        assert.equal(interruptRequest?.switchId, "worker-stop");
        assert.equal(interruptRequest?.runId, "run-fresh-remote");
        assert.equal(
          interruptRequest?.commandId,
          `bot-worker-stop:${dispatched.workerId}:run-fresh-remote`,
        );
      }),
    { peerLinks },
  );
});

it.effect(
  "bots.workers.stop falls back to the live remote run when the recorded remote run is terminal",
  () => {
    const remoteEnvironmentId = EnvironmentId.make("env-worker-stop-stale");
    const remoteThreadId = ThreadId.make("thread:worker-stop-stale");
    const requests: Array<{ readonly url: string; readonly payload: Record<string, unknown> }> = [];
    const fetchImpl: typeof fetch = async (url, init) => {
      const payload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      requests.push({ url: String(url), payload });
      const pathname = new URL(String(url)).pathname;
      if (pathname === "/bot-switch/run-status") {
        const runId = typeof payload["runId"] === "string" ? payload["runId"] : null;
        return new Response(
          JSON.stringify({
            state: "readable",
            threadId: String(remoteThreadId),
            runs:
              runId === null
                ? [
                    { id: "run-stale-r1", status: "completed" },
                    { id: "run-live-r2", status: "running" },
                  ]
                : [{ id: runId, status: "completed" }],
            messages: [],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (pathname === "/bot-switch/interrupt-run") {
        return new Response(
          JSON.stringify({ state: "interrupted", threadId: String(remoteThreadId) }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ error: "not_found" }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });
    };
    const peerLinks = {
      resolve: () =>
        Effect.succeed({
          link: {} as never,
          url: "http://peer-stale.test",
          token: "peer-token",
          capabilities: {} as never,
          fetchImpl,
        }),
    } as unknown as PeerLinks.PeerLinks["Service"];
    return withBotWsClient(
      stage2Scopes,
      ({ client }) =>
        Effect.gen(function* () {
          const created = yield* client[WS_METHODS.botCreate]({ name: "Stale Remote Run Bot" });
          const botId = created.bot.botId;
          const chatId = created.homeChat.chatId;
          const item = yield* client[WS_METHODS.botItemCreate]({
            botId,
            chatId,
            title: "Stop the live remote run",
          });
          const handoff = yield* BotHandoffService.BotHandoffService;
          const dispatched = yield* handoff.dispatchWorkerForItem({
            botId,
            itemId: item.item.itemId,
            chatId,
            workerEnvironmentId: environmentId,
            targetEnvironmentId: remoteEnvironmentId,
            originEnvironmentId: environmentId,
            workerThreadId: remoteThreadId,
            commandId: "command:worker-stop-stale",
            payload: { prompt: "Run r1 then r2 on the peer" },
            botEpoch: created.bot.activeEpoch,
            idempotencyKey: "worker-stop-stale",
          });
          const database = yield* BotDatabase.BotDatabase;
          yield* database.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql`
                UPDATE bot_workers
                SET remote_run_id = 'run-stale-r1'
                WHERE worker_id = ${dispatched.workerId}
              `,
            ),
          );
          const stopped = yield* client[WS_METHODS.botWorkersStop]({
            botId,
            workerId: dispatched.workerId,
            environmentId: remoteEnvironmentId,
            threadId: remoteThreadId,
          });
          decodeWire(WS_METHODS.botWorkersStop, stopped);
          assert.equal(stopped.stopped, true);
          assert.equal(stopped.status, "interrupted");
          assert.equal(stopped.runId, "run-live-r2");
          assert.lengthOf(requests, 3);
          const firstRequest = requests[0]?.payload["request"] as
            | { readonly purpose?: string; readonly runId?: string; readonly switchId?: string }
            | undefined;
          assert.equal(firstRequest?.purpose, "run-status");
          assert.equal(firstRequest?.runId, "run-stale-r1");
          assert.equal(firstRequest?.switchId, "worker-stop");
          const scanRequest = requests[1]?.payload["request"] as
            | { readonly purpose?: string; readonly runId?: string; readonly commandId?: string }
            | undefined;
          assert.equal(scanRequest?.purpose, "run-status");
          assert.isUndefined(scanRequest?.runId);
          assert.isNull(requests[1]?.payload["runId"]);
          assert.equal(
            scanRequest?.commandId,
            `bot-worker-stop:${dispatched.workerId}:run-stale-r1:thread`,
          );
          const interruptRequest = requests[2]?.payload["request"] as
            | {
                readonly purpose?: string;
                readonly runId?: string;
                readonly commandId?: string;
                readonly switchId?: string;
              }
            | undefined;
          assert.equal(interruptRequest?.purpose, "interrupt-run");
          assert.equal(interruptRequest?.runId, "run-live-r2");
          assert.equal(interruptRequest?.switchId, "worker-stop");
          assert.equal(
            interruptRequest?.commandId,
            `bot-worker-stop:${dispatched.workerId}:run-live-r2`,
          );
        }),
      { peerLinks },
    );
  },
);

it.effect("bots.workers.stop refuses a local worker whose thread the user took over", () =>
  withBotWsClient(
    stage2Scopes,
    ({ client, sendCalls }) =>
      Effect.gen(function* () {
        const created = yield* client[WS_METHODS.botCreate]({ name: "Taken Over Worker Bot" });
        const botId = created.bot.botId;
        const chatId = created.homeChat.chatId;
        const item = yield* client[WS_METHODS.botItemCreate]({
          botId,
          chatId,
          title: "Taken over worker",
        });
        const threadId = ThreadId.make("thread:worker-stop-taken-over");
        const handoff = yield* BotHandoffService.BotHandoffService;
        const dispatched = yield* handoff.dispatchWorkerForItem({
          botId,
          itemId: item.item.itemId,
          chatId,
          workerEnvironmentId: environmentId,
          workerThreadId: threadId,
          commandId: "command:worker-stop-taken-over",
          payload: { prompt: "Stop me if still managed" },
          botEpoch: created.bot.activeEpoch,
          idempotencyKey: "worker-stop-taken-over",
        });
        const control = yield* ThreadControlStore.ThreadControlStore;
        const taken = yield* control.takeOverByUser(environmentId, threadId);
        assert.equal(taken.state, "user_taken_over");
        const refused = yield* Effect.exit(
          client[WS_METHODS.botWorkersStop]({
            botId,
            workerId: dispatched.workerId,
            environmentId,
            threadId,
          }),
        );
        expectFailureTag(refused, "BotConflictError");
        const error = Exit.isFailure(refused)
          ? Cause.findErrorOption(refused.cause)
          : Option.none();
        assert.include(
          Option.isSome(error)
            ? String((error.value as { readonly message?: string }).message)
            : "",
          "taken over by the user",
        );
        assert.lengthOf(
          sendCalls.filter((call) => call["type"] === "run.interrupt"),
          0,
        );
      }),
    {
      nativeRuns: {
        "thread:worker-stop-taken-over": {
          status: "running",
          latestRunId: "run:taken-over",
        },
      },
    },
  ),
);

it.effect(
  "bots.thread.resolve finds a ready current chat binding in one lookup and misses ordinary threads",
  () =>
    withBotWsClient(
      stage2Scopes,
      ({ client }) =>
        Effect.gen(function* () {
          const created = yield* client[WS_METHODS.botCreate]({
            name: "Resolve Thread Bot",
            clientRequestId: "resolve-thread-create",
          });
          const botId = created.bot.botId;
          const homeThreadId = created.homeChat.threadId;
          assert.isNotNull(homeThreadId);
          if (homeThreadId === null || homeThreadId === undefined) return;
          const resolved = yield* client[WS_METHODS.botThreadResolve]({
            threadId: homeThreadId,
          });
          decodeWire(WS_METHODS.botThreadResolve, resolved);
          assert.deepEqual(resolved.match, {
            botId,
            chatId: created.homeChat.chatId,
            kind: "home",
          });
          const missing = yield* client[WS_METHODS.botThreadResolve]({
            threadId: ThreadId.make("thread:not-a-bot-chat"),
          });
          decodeWire(WS_METHODS.botThreadResolve, missing);
          assert.isNull(missing.match);
        }),
      { nativeConversation: true },
    ),
);

it.effect(
  "bots.workspace.get and bots.workers.list encode blank worker-identity rows as null",
  () =>
    withBotWsClient(
      stage2Scopes,
      ({ client }) =>
        Effect.gen(function* () {
          const created = yield* client[WS_METHODS.botCreate]({
            name: "Blank Worker Row Bot",
            clientRequestId: "blank-worker-row-create",
          });
          const botId = created.bot.botId;
          const chatId = created.homeChat.chatId;
          const item = yield* client[WS_METHODS.botItemCreate]({
            botId,
            chatId,
            title: "Blank identity worker",
          });
          const itemId = item.item.itemId;
          const database = yield* BotDatabase.BotDatabase;
          const nowIso = DateTime.formatIso(yield* DateTime.now);
          yield* database.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql`
                  INSERT INTO bot_workers (
                    worker_id, idempotency_key, bot_id, item_id, chat_id, origin_chat_id,
                    worker_environment_id, worker_thread_id, target_environment_id, dispatch_id,
                    project_id, workspace_root, command_id, command_type, binding_id,
                    outbox_action_id, bot_epoch, control_version, dispatch_status,
                    attachments_json, payload_json, created_at, updated_at
                  ) VALUES (
                    'worker-blank-row', 'blank-row-key', ${botId}, ${itemId}, ${chatId},
                    ${chatId}, ${String(environmentId)}, '', ${String(environmentId)},
                    'blank-row-dispatch', NULL, NULL, 'command:blank-row', 'bot.worker.dispatch',
                    'binding-blank-row', '', ${created.bot.activeEpoch}, 0, 'unknown_outcome',
                    '[]', '{}', ${nowIso}, ${nowIso}
                  )
                `,
            ),
          );
          const snapshot = yield* client[WS_METHODS.botWorkspaceGet]({ botId });
          decodeWire(WS_METHODS.botWorkspaceGet, snapshot);
          const snapshotWorker = snapshot.workers.find(
            (worker) => worker.workerId === "worker-blank-row",
          );
          assert.isDefined(snapshotWorker);
          assert.isNull(snapshotWorker?.workerThreadId);
          assert.isNull(snapshotWorker?.outboxActionId);
          assert.equal(snapshotWorker?.runStatus, "unknown");
          assert.isNull(snapshotWorker?.latestRunId);

          const listed = yield* client[WS_METHODS.botWorkersList]({ botId });
          decodeWire(WS_METHODS.botWorkersList, listed);
          assert.lengthOf(listed.workers, 1);
          assert.isNull(listed.workers[0]?.workerThreadId);
          assert.isNull(listed.workers[0]?.outboxActionId);
          assert.equal(listed.workers[0]?.runStatus, "unknown");
          assert.isNull(listed.workers[0]?.latestRunId);

          const byStatus = yield* client[WS_METHODS.botWorkersList]({
            botId,
            status: "unknown",
            targetEnvironmentId: environmentId,
            controlState: "user_owned",
          });
          decodeWire(WS_METHODS.botWorkersList, byStatus);
          assert.lengthOf(byStatus.workers, 1);
          assert.equal(byStatus.workers[0]?.workerId, "worker-blank-row");
        }),
      { nativeConversation: true },
    ),
);

it.effect(
  "stage 2 adversarial R1: a cross-machine worker reports its own environment on the wire",
  () =>
    withBotWsClient(
      stage2Scopes,
      ({ client }) =>
        Effect.gen(function* () {
          const created = yield* client[WS_METHODS.botCreate]({
            name: "Remote Environment Bot",
            clientRequestId: "remote-worker-env-create",
          });
          const botId = created.bot.botId;
          const chatId = created.homeChat.chatId;
          const item = yield* client[WS_METHODS.botItemCreate]({
            botId,
            chatId,
            title: "Check the peer",
          });
          const itemId = item.item.itemId;
          const handoff = yield* BotHandoffService.BotHandoffService;
          const peerEnvironmentId = EnvironmentId.make("env-remote-peer");
          const peerThreadId = ThreadId.make("thread:worker-remote-peer");
          // The row a caller in this environment persisted for a peer worker, in either dispatch
          // shape: the origin column is not the environment the worker runs in.
          yield* handoff.dispatchWorkerForItem({
            botId,
            itemId,
            chatId,
            workerEnvironmentId: environmentId,
            targetEnvironmentId: peerEnvironmentId,
            originEnvironmentId: environmentId,
            workerThreadId: peerThreadId,
            commandId: "command:worker-remote-peer",
            payload: { prompt: "Check the peer" },
            botEpoch: created.bot.activeEpoch,
            idempotencyKey: "worker-remote-peer",
          });

          const listed = yield* client[WS_METHODS.botWorkersList]({ botId });
          decodeWire(WS_METHODS.botWorkersList, listed);
          assert.lengthOf(listed.workers, 1);
          const remote = listed.workers[0];
          // Clients open the worker's thread in this environment; the caller's would be empty.
          assert.equal(String(remote?.workerEnvironmentId), "env-remote-peer");
          assert.equal(remote?.runStatus, "unknown");

          const snapshot = yield* client[WS_METHODS.botWorkspaceGet]({ botId });
          decodeWire(WS_METHODS.botWorkspaceGet, snapshot);
          const snapshotRemote = snapshot.workers.find(
            (worker) => String(worker.workerThreadId) === String(peerThreadId),
          );
          assert.equal(String(snapshotRemote?.workerEnvironmentId), "env-remote-peer");

          // A local worker still reports this environment.
          const localThreadId = ThreadId.make("thread:worker-local-env");
          yield* handoff.dispatchWorkerForItem({
            botId,
            itemId,
            chatId,
            workerEnvironmentId: environmentId,
            workerThreadId: localThreadId,
            commandId: "command:worker-local-env",
            payload: { prompt: "Check here" },
            botEpoch: created.bot.activeEpoch,
            idempotencyKey: "worker-local-env",
          });
          const both = yield* client[WS_METHODS.botWorkersList]({ botId });
          const local = both.workers.find(
            (worker) => String(worker.workerThreadId) === String(localThreadId),
          );
          assert.equal(String(local?.workerEnvironmentId), String(environmentId));
        }),
      { wiredAutomation: false },
    ),
);

it.effect(
  "a queued handoff notification promotes pending_delivery only after its real receipt",
  () => {
    const threadLaunchControl = { failNext: false };
    return withBotWsClient(
      stage2Scopes,
      ({ client }) =>
        Effect.gen(function* () {
          const created = yield* client[WS_METHODS.botCreate]({
            name: "Delivery Bot",
            clientRequestId: "delivery-create",
          });
          const botId = created.bot.botId;
          const repository = yield* BotRepository.BotRepository;
          // An unbound target chat forces the notify into the outbox instead of a synchronous send.
          const side = yield* repository.createChat({
            botId,
            kind: "side",
            title: "Notify here",
          });
          const database = yield* BotDatabase.BotDatabase;
          const handoffRow = (handoffId: string) =>
            database
              .transaction(
                Effect.flatMap(
                  SqlClient.SqlClient,
                  (sql) =>
                    sql<{ readonly status: string; readonly delivery_status: string }>`
                      SELECT status, delivery_status
                      FROM bot_handoffs
                      WHERE handoff_id = ${handoffId}
                      LIMIT 1
                    `,
                ),
              )
              .pipe(Effect.map((rows) => rows[0]));

          // Fail only the notify's readiness launch so the handoff queues until the explicit call.
          threadLaunchControl.failNext = true;
          const result = yield* client[WS_METHODS.botHandoffThread]({
            clientRequestId: "handoff-pending-delivery",
            botId,
            environmentId,
            threadId: ThreadId.make("thread:handoff-source-delivery"),
            targetChatId: side.chatId,
            goal: "Deliver the handoff",
          });
          assert.equal(result.deliveryStatus, "pending_delivery");
          const before = yield* handoffRow(result.handoffId);
          assert.equal(before?.delivery_status, "pending_delivery");
          assert.notEqual(before?.status, "completed");
          const outbox = yield* BotActionOutbox.BotActionOutbox;
          const queued = Option.getOrThrow(yield* outbox.get(`handoff-notify:${result.handoffId}`));
          assert.equal(queued.status, "pending");
          assert.equal(queued.commandType, "handoff.notify");

          // The handoff's own chat only becomes addressable once its native thread exists.
          const ready = yield* client[WS_METHODS.botChatsEnsureReady]({
            botId,
            chatId: result.chatId,
          });
          assert.equal(ready.chat.locationState, "ready");

          const tick = yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          assert.isAtLeast(tick.actionsCompleted, 1);
          const delivered = Option.getOrThrow(
            yield* outbox.get(`handoff-notify:${result.handoffId}`),
          );
          assert.equal(delivered.status, "completed");
          assert.isAtLeast(delivered.receiptSequence ?? 0, 1);
          const after = yield* handoffRow(result.handoffId);
          assert.equal(after?.status, "completed");
          assert.equal(after?.delivery_status, "delivered");
        }),
      {
        nativeConversation: true,
        wiredAutomation: false,
        threadLaunchControl,
      },
    );
  },
);

/**
 * Seeds one chat binding row in the state a test needs: a ready, current conversation thread, or
 * an older generation's thread that still has no live conversation role.
 */
const seedChatBinding = (input: {
  readonly botId: string;
  readonly chatId: string;
  readonly threadId: string;
  readonly status?: "ready" | "superseded" | "closed" | undefined;
  readonly isCurrent?: boolean | undefined;
}) =>
  Effect.gen(function* () {
    const database = yield* BotDatabase.BotDatabase;
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const status = input.status ?? "ready";
    const isCurrent = input.isCurrent === false ? 0 : 1;
    yield* database.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql`
            INSERT INTO chat_bindings (
              chat_id,
              generation,
              bot_id,
              environment_id,
              thread_id,
              status,
              operation_id,
              is_current,
              failure_json,
              created_at,
              updated_at
            ) VALUES (
              ${input.chatId},
              1,
              ${input.botId},
              ${String(environmentId)},
              ${input.threadId},
              ${status},
              ${`binding:${input.chatId}:1`},
              ${isCurrent},
              NULL,
              ${nowIso},
              ${nowIso}
            )
            ON CONFLICT (chat_id, generation) DO UPDATE SET
              bot_id = excluded.bot_id,
              environment_id = excluded.environment_id,
              thread_id = excluded.thread_id,
              status = excluded.status,
              operation_id = excluded.operation_id,
              is_current = excluded.is_current,
              failure_json = NULL,
              updated_at = excluded.updated_at
          `,
      ),
    );
  });

/** Seeds the one ready, current binding a Bot conversation thread owns. */
const seedConversationBinding = (input: {
  readonly botId: string;
  readonly chatId: string;
  readonly threadId: string;
}) => seedChatBinding({ ...input, status: "ready", isCurrent: true });

/**
 * Ages every open group outcome past both grace windows. A projection that lost its run, or a
 * completed run with no reply, is only a failure after its own window (F9), so the test moves the
 * timers instead of the clock. `it.effect` runs on the test clock, which sits at the epoch.
 */
/** Far enough before the test clock's epoch that both grace windows are spent. */
const AGED_INSTANT = "1900-01-01T00:00:00.000Z";

const expireGroupTurnGraceWindows = () =>
  Effect.gen(function* () {
    const database = yield* BotDatabase.BotDatabase;
    yield* database.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql`
          UPDATE bot_run_outcomes
          SET
            run_wait_started_at = ${AGED_INSTANT},
            terminal_observed_at = ${AGED_INSTANT}
          WHERE consumer_kind = 'group' AND result_state = 'pending'
        `,
      ),
    );
  });

const botThreadControlRows = (threadId: string) =>
  Effect.gen(function* () {
    const database = yield* BotDatabase.BotDatabase;
    return yield* database.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<{ readonly state: string }>`
            SELECT state
            FROM bot_thread_control
            WHERE environment_id = ${environmentId} AND thread_id = ${threadId}
          `,
      ),
    );
  });

it.effect(
  "stage 2 adversarial P0-1: a closed side chat's summary reaches its Home conversation without 'local'",
  () =>
    withBotWsClient(
      stage2Scopes,
      ({ client, sendCalls }) =>
        Effect.gen(function* () {
          const created = yield* client[WS_METHODS.botCreate]({
            name: "Summary Bot",
            clientRequestId: "summary-create",
          });
          const botId = created.bot.botId;
          const side = yield* client[WS_METHODS.botSideChatOpen]({
            botId,
            title: "Investigation",
          });
          const closed = yield* client[WS_METHODS.botSideChatClose]({
            botId,
            chatId: side.chat.chatId,
            reason: "closed",
          });
          assert.equal(closed.chat.status, "closed");

          const outbox = yield* BotActionOutbox.BotActionOutbox;
          const summary = Option.getOrThrow(
            yield* outbox.get(`chat-close-summary:${side.chat.chatId}`),
          );
          assert.equal(summary.commandType, "chat.close.summary");
          assert.equal(summary.targetEnvironmentId, environmentId);
          assert.notEqual(summary.targetEnvironmentId, "local");
          const payload = JSON.parse(summary.payloadJson) as {
            readonly toChatId?: string;
            readonly fromChatId?: string;
          };
          assert.equal(payload.toChatId, created.homeChat.chatId);
          assert.equal(payload.fromChatId, side.chat.chatId);

          yield* seedConversationBinding({
            botId,
            chatId: created.homeChat.chatId,
            threadId: "thread:summary-home",
          });
          const tick = yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          assert.equal(tick.actionsRejected, 0);
          assert.isAtLeast(tick.actionsCompleted, 1);
          const delivered = Option.getOrThrow(
            yield* outbox.get(`chat-close-summary:${side.chat.chatId}`),
          );
          assert.equal(delivered.status, "accepted");
          assert.equal(delivered.targetThreadId, "thread:summary-home");
          assert.isAtLeast(delivered.receiptSequence ?? 0, 1);
          const sent = sendCalls.find((call) => call["threadId"] === "thread:summary-home");
          assert.isDefined(sent);
          assert.match(String(sent?.["text"]), /Side chat .* was closed because/);
          // The summary is a chat turn; a conversation thread never gains work control.
          assert.deepEqual(yield* botThreadControlRows("thread:summary-home"), []);
        }),
      { wiredAutomation: false },
    ),
);

it.effect(
  "stage 2 adversarial P0-1: native.decision delivers a live request and cancels a stale one",
  () =>
    withBotWsClient(
      stage2Scopes,
      ({ client, sendCalls }) =>
        Effect.gen(function* () {
          const created = yield* client[WS_METHODS.botCreate]({
            name: "Native Decision Bot",
            clientRequestId: "native-decision-create",
          });
          const botId = created.bot.botId;
          const threadId = ThreadId.make("thread:native-decision");
          const requestId = "request-native-1";
          const runId = "run:native-1";
          const outbox = yield* BotActionOutbox.BotActionOutbox;
          const enqueueDecision = (input: {
            readonly actionId: string;
            readonly waitId: string;
            readonly originRunId: string;
            readonly decision: Record<string, unknown>;
          }) =>
            outbox.enqueueWithBusinessEffect(
              {
                actionId: input.actionId,
                idempotencyKey: input.actionId,
                targetEnvironmentId: environmentId,
                targetThreadId: threadId,
                commandId: `command:bot:answer:${input.waitId}`,
                commandType: "native.decision",
                payload: {
                  waitId: input.waitId,
                  botId,
                  commandId: `command:bot:answer:${input.waitId}`,
                  requestId,
                  origin: {
                    environmentId,
                    threadId,
                    runId: input.originRunId,
                    requestId,
                    version: 1,
                  },
                  decision: input.decision,
                },
                botId,
                botEpoch: created.bot.activeEpoch,
              },
              Effect.void,
            );

          yield* enqueueDecision({
            actionId: "answer:wait-native-live:deliver",
            waitId: "wait-native-live",
            originRunId: runId,
            decision: { kind: "approve" },
          });
          const live = yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          assert.equal(live.actionsRejected, 0);
          const delivered = Option.getOrThrow(yield* outbox.get("answer:wait-native-live:deliver"));
          assert.equal(delivered.status, "accepted");
          const nativeCall = sendCalls.find((call) => call["type"] === "runtime-request.respond");
          assert.isDefined(nativeCall);
          assert.equal(nativeCall?.["commandId"], "command:bot:answer:wait-native-live");
          assert.equal(nativeCall?.["requestId"], requestId);
          assert.equal(nativeCall?.["decision"], "accept");
          assert.isUndefined(
            sendCalls.find(
              (call) => typeof call["text"] === "string" && !isGreetingSend(call, botId),
            ),
            "the decision must be a native respond, never a chat turn",
          );

          yield* enqueueDecision({
            actionId: "answer:wait-native-stale:deliver",
            waitId: "wait-native-stale",
            originRunId: "run:native-ended",
            decision: { kind: "approve" },
          });
          const stale = yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          assert.equal(stale.actionsRejected, 0);
          const cancelled = Option.getOrThrow(
            yield* outbox.get("answer:wait-native-stale:deliver"),
          );
          assert.equal(cancelled.status, "cancelled");
          assert.match(cancelled.lastError ?? "", /already ended|saved/);
          assert.equal(
            sendCalls.filter((call) => call["type"] === "runtime-request.respond").length,
            1,
          );
        }),
      {
        wiredAutomation: false,
        nativeRuns: {
          "thread:native-decision": { status: "running", latestRunId: "run:native-1" },
        },
        nativeRuntimeRequests: {
          "thread:native-decision": [{ requestId: "request-native-1", status: "pending" }],
        },
      },
    ),
);

it.effect(
  "stage 2 adversarial P0-2: handoff notifies only its chosen chat and keeps a conversation thread free of control",
  () =>
    withBotWsClient(
      stage2Scopes,
      ({ client, sendCalls }) =>
        Effect.gen(function* () {
          const created = yield* client[WS_METHODS.botCreate]({
            name: "Handoff Conversation Bot",
            clientRequestId: "handoff-conversation-create",
          });
          const botId = created.bot.botId;
          const repository = yield* BotRepository.BotRepository;
          const side = yield* repository.createChat({
            botId,
            kind: "side",
            title: "Conversation target",
          });
          yield* seedConversationBinding({
            botId,
            chatId: side.chatId,
            threadId: "thread:handoff-conversation",
          });
          // The Home chat is bound too: a notify that re-decides its target would hit that thread.
          yield* seedConversationBinding({
            botId,
            chatId: created.homeChat.chatId,
            threadId: "thread:handoff-home",
          });

          const result = yield* client[WS_METHODS.botHandoffThread]({
            clientRequestId: "handoff-conversation",
            botId,
            environmentId,
            threadId: ThreadId.make("thread:handoff-busy-source"),
            targetChatId: side.chatId,
            goal: "Continue from the busy thread",
          });
          assert.equal(result.chatId, side.chatId);
          assert.equal(result.deliveryStatus, "delivered");
          assert.equal(result.observedExistingRun, true);
          assert.equal(result.kickoff, "observed_existing_run");
          const delivered = sendCalls.find(
            (call) => call["threadId"] === "thread:handoff-conversation",
          );
          assert.isDefined(delivered);
          assert.isUndefined(delivered?.["botControl"]);
          assert.isUndefined(
            sendCalls.find((call) => call["threadId"] === "thread:handoff-home"),
            "the Home chat must not receive this handoff",
          );
          assert.deepEqual(yield* botThreadControlRows("thread:handoff-conversation"), []);

          // A later chat turn into the same conversation thread succeeds without control metadata.
          const outbox = yield* BotActionOutbox.BotActionOutbox;
          yield* outbox.enqueueWithBusinessEffect(
            {
              actionId: "chat-turn-conversation",
              idempotencyKey: "chat-turn-conversation",
              targetEnvironmentId: environmentId,
              targetThreadId: "thread:handoff-conversation",
              commandType: "chat.turn",
              payload: { text: "Resume the conversation", chatId: side.chatId },
              botId,
              botEpoch: created.bot.activeEpoch,
            },
            Effect.void,
          );
          const tick = yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          assert.equal(tick.actionsRejected, 0);
          const turn = Option.getOrThrow(yield* outbox.get("chat-turn-conversation"));
          assert.equal(turn.status, "accepted");
          assert.equal(turn.targetThreadId, "thread:handoff-conversation");
          assert.deepEqual(yield* botThreadControlRows("thread:handoff-conversation"), []);
        }),
      {
        wiredAutomation: false,
        nativeRuns: {
          "thread:handoff-busy-source": {
            status: "running",
            latestRunId: "run:handoff-busy",
          },
        },
      },
    ),
);

it.effect(
  "stage 2 adversarial P0-2: an unbound handoff queues on the service's chat, not Home",
  () => {
    const threadLaunchControl = { failNext: false };
    return withBotWsClient(
      stage2Scopes,
      ({ client }) =>
        Effect.gen(function* () {
          const created = yield* client[WS_METHODS.botCreate]({
            name: "Handoff Split Brain Bot",
            clientRequestId: "handoff-split-create",
          });
          const botId = created.bot.botId;
          yield* seedConversationBinding({
            botId,
            chatId: created.homeChat.chatId,
            threadId: "thread:handoff-split-home",
          });
          // Keep the notify queued so the payload proves which chat it targets.
          threadLaunchControl.failNext = true;
          const result = yield* client[WS_METHODS.botHandoffThread]({
            clientRequestId: "handoff-split-brain",
            botId,
            environmentId,
            threadId: ThreadId.make("thread:handoff-split-source"),
            goal: "Use the handoff chat",
          });
          assert.notEqual(result.chatId, created.homeChat.chatId);
          assert.equal(result.deliveryStatus, "pending_delivery");
          const outbox = yield* BotActionOutbox.BotActionOutbox;
          const queued = Option.getOrThrow(yield* outbox.get(`handoff-notify:${result.handoffId}`));
          const payload = JSON.parse(queued.payloadJson) as { readonly chatId?: string };
          assert.equal(payload.chatId, result.chatId);
        }),
      {
        wiredAutomation: false,
        threadLaunchControl,
      },
    );
  },
);

it.effect(
  "stage 2 adversarial P0-3: actions.recheck promotes a frozen handoff.notify from its real receipt",
  () => {
    const threadLaunchControl = { failNext: false };
    return withBotWsClient(
      stage2Scopes,
      ({ client }) =>
        Effect.gen(function* () {
          const created = yield* client[WS_METHODS.botCreate]({
            name: "Frozen Handoff Bot",
            clientRequestId: "frozen-handoff-create",
          });
          const botId = created.bot.botId;
          const repository = yield* BotRepository.BotRepository;
          const side = yield* repository.createChat({
            botId,
            kind: "side",
            title: "Frozen target",
          });
          // Freeze a real queued notify: its first readiness launch fails during delivery.
          threadLaunchControl.failNext = true;
          const result = yield* client[WS_METHODS.botHandoffThread]({
            clientRequestId: "frozen-handoff",
            botId,
            environmentId,
            threadId: ThreadId.make("thread:frozen-handoff-source"),
            targetChatId: side.chatId,
          });
          assert.equal(result.deliveryStatus, "pending_delivery");
          const actionId = `handoff-notify:${result.handoffId}`;
          const targetThreadId = "thread:frozen-handoff-target";
          const commandId = `command:bot:outbox:${actionId}`;
          const outbox = yield* BotActionOutbox.BotActionOutbox;
          const database = yield* BotDatabase.BotDatabase;
          yield* database.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql`
                  UPDATE bot_outbox_actions
                  SET
                    status = 'frozen_unknown',
                    command_id = ${commandId},
                    target_thread_id = ${targetThreadId},
                    last_error = 'operator froze this row'
                  WHERE action_id = ${actionId}
                `,
            ),
          );
          const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
          yield* receipts.insertIfAbsent({
            commandId: CommandId.make(commandId),
            threadId: ThreadId.make(targetThreadId),
            commandType: "handoff.notify",
            acceptedAt: yield* DateTime.now,
            resultSequence: 41,
            status: "accepted",
            error: null,
          });
          const handoffRow = yield* database
            .transaction(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) =>
                  sql<{ readonly status: string; readonly delivery_status: string }>`
                    SELECT status, delivery_status
                    FROM bot_handoffs
                    WHERE handoff_id = ${result.handoffId}
                    LIMIT 1
                  `,
              ),
            )
            .pipe(Effect.map((rows) => rows[0]));
          assert.equal(handoffRow?.delivery_status, "pending_delivery");

          const rechecked = yield* client[WS_METHODS.botActionsRecheck]({ botId, actionId });
          assert.isTrue(rechecked.resolved);
          // A real receipt completes a delivery action and proves the handoff reached its target.
          assert.equal(rechecked.action.status, "completed");
          const accepted = Option.getOrThrow(yield* outbox.get(actionId));
          assert.equal(accepted.receiptSequence, 41);
          const promoted = yield* database
            .transaction(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) =>
                  sql<{ readonly status: string; readonly delivery_status: string }>`
                    SELECT status, delivery_status
                    FROM bot_handoffs
                    WHERE handoff_id = ${result.handoffId}
                    LIMIT 1
                  `,
              ),
            )
            .pipe(Effect.map((rows) => rows[0]));
          assert.equal(promoted?.status, "completed");
          assert.equal(promoted?.delivery_status, "delivered");
        }),
      {
        wiredAutomation: false,
        threadLaunchControl,
      },
    );
  },
);

it.effect(
  "stage 2 adversarial P1-6: explicit local takeOver and handBack serialize on the thread lock",
  () =>
    withBotWsClient(
      stage2Scopes,
      ({ client }) =>
        Effect.gen(function* () {
          const created = yield* client[WS_METHODS.botCreate]({
            name: "Lock Bot",
            clientRequestId: "lock-create",
          });
          const botId = created.bot.botId;
          const threadId = ThreadId.make("thread:control-lock");
          const control = yield* ThreadControlStore.ThreadControlStore;
          const bound = yield* control.bindToBot(environmentId, threadId, botId, "binding-lock", 0);
          assert.equal(bound.state, "bot_managed");
          const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
          const release = yield* Deferred.make<void>();
          const entered = yield* Deferred.make<void>();
          // Hold the thread lock, then prove the takeover waits for it instead of racing.
          const holder = yield* executor
            .withLock(
              threadId,
              Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release))),
            )
            .pipe(Effect.forkChild({ startImmediately: true }));
          yield* Deferred.await(entered);
          const takeover = yield* client[WS_METHODS.botThreadControlTakeOver]({
            environmentId,
            threadId,
          }).pipe(Effect.forkChild({ startImmediately: true }));
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          // While the lock is held, the explicit takeover has not run.
          const stillManaged = yield* control.getState(environmentId, threadId);
          assert.equal(stillManaged.state, "bot_managed");
          yield* Deferred.succeed(release, undefined);
          yield* Fiber.join(holder);
          yield* Fiber.join(takeover).pipe(Effect.timeoutOption("20 seconds"));
          const takenOver = yield* control.getState(environmentId, threadId);
          assert.equal(takenOver.state, "user_taken_over");

          const handedBack = yield* client[WS_METHODS.botThreadControlHandBack]({
            environmentId,
            threadId,
            botId,
            bindingId: "binding-lock",
            expectedVersion: takenOver.controlVersion,
          });
          assert.equal(handedBack.state, "bot_managed");
          assert.equal(handedBack.controlVersion, takenOver.controlVersion + 1);
          const database = yield* BotDatabase.BotDatabase;
          const changes = yield* database.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{
                  readonly resource_kind: string;
                  readonly resource_id: string;
                  readonly bot_id: string;
                  readonly version: number;
                }>`
                  SELECT resource_kind, resource_id, bot_id, version
                  FROM bot_changes
                  WHERE resource_kind = 'item' AND resource_id = ${String(threadId)}
                  ORDER BY seq ASC
                `,
            ),
          );
          assert.deepEqual(changes, [
            {
              resource_kind: "item",
              resource_id: String(threadId),
              bot_id: botId,
              version: takenOver.controlVersion,
            },
            {
              resource_kind: "item",
              resource_id: String(threadId),
              bot_id: botId,
              version: handedBack.controlVersion,
            },
          ]);
        }),
      { wiredAutomation: false },
    ),
);

/** A fiber that has not finished yet: the lock holder is still blocking it. */
const isPending = <A, E>(fiber: Fiber.Fiber<A, E>) =>
  Effect.sync(() => fiber.pollUnsafe() === undefined);

it.effect(
  "stage 2 adversarial P1-6: ws control transitions wait on the orchestrator's own thread lock",
  () =>
    withProductionWsClient(({ client, orchestrator, control, executor }) =>
      Effect.gen(function* () {
        const created = yield* client[WS_METHODS.botCreate]({
          name: "Production Lock Bot",
          clientRequestId: "production-lock-create",
        });
        const botId = created.bot.botId;
        const threadId = ThreadId.make("thread:production-control-lock");
        const bound = yield* control.bindToBot(
          environmentId,
          threadId,
          botId,
          "binding-production-lock",
          0,
        );
        assert.equal(bound.state, "bot_managed");

        const release = yield* Deferred.make<void>();
        const entered = yield* Deferred.make<void>();
        const holder = yield* executor
          .withLock(
            threadId,
            Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release))),
          )
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(entered);

        // Neither the bot control transition nor a real orchestration dispatch can pass the lock
        // the runtime layer exported: both wait for its release.
        const takeover = yield* client[WS_METHODS.botThreadControlTakeOver]({
          environmentId,
          threadId,
        }).pipe(Effect.forkChild({ startImmediately: true }));
        const dispatch = yield* orchestrator
          .dispatch({
            type: "thread.metadata.update",
            commandId: CommandId.make("production-lock-dispatch"),
            threadId,
            title: "Blocked by the shared lock",
          })
          .pipe(Effect.exit, Effect.forkChild({ startImmediately: true }));
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        assert.isTrue(yield* isPending(takeover));
        assert.isTrue(yield* isPending(dispatch));
        assert.equal((yield* control.getState(environmentId, threadId)).state, "bot_managed");

        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(holder);
        yield* Fiber.join(takeover).pipe(Effect.timeoutOption("20 seconds"));
        yield* Fiber.join(dispatch).pipe(Effect.timeoutOption("20 seconds"));
        assert.equal((yield* control.getState(environmentId, threadId)).state, "user_taken_over");
      }),
    ),
);

it.effect(
  "stage 4 adversarial P0-2: group turns dispatch on their own group-room thread and reconcile into the room",
  () => {
    const homeThreadId = "thread:group-reconcile-home";
    const projections: Record<
      string,
      { runs: Array<Record<string, unknown>>; messages: Array<Record<string, unknown>> }
    > = {};
    return withBotWsClient(
      stage2Scopes,
      ({ client, sendCalls }) =>
        Effect.gen(function* () {
          const created = yield* client[WS_METHODS.botCreate]({ name: "Group Reconcile Bot" });
          const botId = created.bot.botId;
          yield* seedConversationBinding({
            botId,
            chatId: created.homeChat.chatId,
            threadId: homeThreadId,
          });
          const repository = yield* BotRepository.BotRepository;
          const groups = yield* BotGroupService.BotGroupService;
          const group = yield* groups.createGroup({
            name: "Reconcile Room",
            members: [{ botId }],
          });
          yield* groups.sendMessage({
            groupId: group.id,
            senderKind: "user",
            text: `@${botId} start`,
            clientRequestId: "group-reconcile-1",
          });

          yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          const dispatched = (yield* groups.getTurnState(group.id)).turns[0];
          const groupThreadId = dispatched?.dispatchedThreadId ?? "";
          assert.equal(dispatched?.status, "dispatched");
          assert.notEqual(groupThreadId, homeThreadId);
          assert.isTrue(groupThreadId.length > 0);
          assert.equal(dispatched?.dispatchedRunId, "run:bots-ws-test");
          assert.equal(dispatched?.dispatchedEnvironmentId, String(environmentId));
          const groupChat = (yield* repository.listChats(botId)).find(
            (chat) => chat.kind === "group",
          );
          assert.isDefined(groupChat);
          assert.equal(groupChat?.metadata.groupId, group.id);
          const groupSend = sendCalls.find((call) => call["threadId"] === groupThreadId);
          assert.isDefined(groupSend);
          assert.equal(groupSend?.["commandId"], `bot-group-turn:${dispatched?.turnId ?? ""}`);
          assert.isUndefined(
            sendCalls.find(
              (call) => call["threadId"] === homeThreadId && !isGreetingSend(call, botId),
            ),
            "a group turn must not dispatch into the private Home thread",
          );
          assert.deepEqual(yield* botThreadControlRows(groupThreadId), []);

          const promptMessageId = `bot-group-turn-message:${dispatched?.turnId ?? ""}`;
          projections[groupThreadId] = {
            runs: [
              {
                id: "run:bots-ws-test",
                status: "running",
                userMessageId: promptMessageId,
              },
            ],
            messages: [],
          };

          // The run is still working: the turn stays dispatched and the room gets no reply.
          const pending = yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          assert.equal(pending.groupTurns.replied, 0);
          assert.equal((yield* groups.getTurnState(group.id)).turns[0]?.status, "dispatched");
          assert.lengthOf(yield* groups.listMessages(group.id), 1);

          // The run's own answer is the room reply, and the turn settles on it. A private run
          // that finishes after it in the same projection must never leak into the group room.
          projections[groupThreadId] = {
            runs: [
              {
                id: "run:other",
                status: "completed",
                userMessageId: "message:private-question",
              },
              {
                id: "run:bots-ws-test",
                status: "completed",
                userMessageId: promptMessageId,
              },
            ],
            messages: [
              {
                id: promptMessageId,
                role: "user",
                runId: "run:bots-ws-test",
                text: "",
                streaming: false,
              },
              {
                id: "message:group-reconciled-reply",
                role: "assistant",
                runId: "run:bots-ws-test",
                text: "Reconciled from the real run",
                streaming: false,
              },
              {
                id: "message:private-question",
                role: "user",
                runId: "run:other",
                text: "private question",
                streaming: false,
              },
              {
                id: "message:private-reply",
                role: "assistant",
                runId: "run:other",
                text: "unrelated private reply",
                streaming: false,
              },
            ],
          };
          yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          const messages = yield* groups.listMessages(group.id);
          assert.lengthOf(messages, 2);
          assert.equal(messages[1]?.senderBotId, botId);
          assert.equal(messages[1]?.text, "Reconciled from the real run");
          assert.isFalse(
            messages.some((message) => message.text.includes("unrelated private reply")),
          );
          const state = yield* groups.getTurnState(group.id);
          assert.equal(state.turns[0]?.status, "completed");
          assert.lengthOf(state.activeTurns, 0);

          // The run is gone from the projection. Timer A keeps the turn dispatched first, so a
          // projection that merely lost the run cannot fail it early (F9 / spec M3).
          yield* groups.sendMessage({
            groupId: group.id,
            senderKind: "user",
            text: `@${botId} again`,
            clientRequestId: "group-reconcile-2",
          });
          yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          projections[groupThreadId] = { runs: [], messages: [] };
          yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          const stillWaiting = yield* groups.getTurnState(group.id);
          assert.equal(stillWaiting.turns[1]?.status, "dispatched");
          // Once the model-start window has passed without a run, the turn fails instead of
          // waiting forever.
          yield* expireGroupTurnGraceWindows();
          yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          const afterGone = yield* groups.getTurnState(group.id);
          assert.equal(afterGone.turns[1]?.status, "failed");
          assert.lengthOf(afterGone.activeTurns, 0);

          // A completed run without its own settled assistant reply fails instead of borrowing
          // another run's message from the same thread.
          yield* groups.sendMessage({
            groupId: group.id,
            senderKind: "user",
            text: `@${botId} third`,
            clientRequestId: "group-reconcile-3",
          });
          yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          const third = (yield* groups.getTurnState(group.id)).turns[2];
          const thirdPrompt = `bot-group-turn-message:${third?.turnId ?? ""}`;
          projections[groupThreadId] = {
            runs: [
              { id: "run:other", status: "completed", userMessageId: "message:private-question" },
              { id: "run:bots-ws-test", status: "completed", userMessageId: thirdPrompt },
            ],
            messages: [
              {
                id: thirdPrompt,
                role: "user",
                runId: "run:bots-ws-test",
                text: "",
                streaming: false,
              },
              {
                id: "message:other-reply-only",
                role: "assistant",
                runId: "run:other",
                text: "unrelated private reply",
                streaming: false,
              },
            ],
          };
          // Observing the completed run starts timer B; the turn is not failed on first sight.
          yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          assert.equal((yield* groups.getTurnState(group.id)).turns[2]?.status, "dispatched");
          yield* expireGroupTurnGraceWindows();
          yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          const afterMissingReply = yield* groups.getTurnState(group.id);
          assert.equal(afterMissingReply.turns[2]?.status, "failed");
          assert.lengthOf(afterMissingReply.activeTurns, 0);
          const finalMessages = yield* groups.listMessages(group.id);
          assert.lengthOf(finalMessages, 4);
          assert.isFalse(
            finalMessages.some((message) => message.text.includes("unrelated private reply")),
          );
        }),
      { wiredAutomation: true, nativeProjections: projections },
    );
  },
);

it.effect(
  "group room replies settle in the exact original topic and prompt names readable participants without UUID scope lines",
  () => {
    const projections: Record<
      string,
      { runs: Array<Record<string, unknown>>; messages: Array<Record<string, unknown>> }
    > = {};
    return withBotWsClient(
      stage2Scopes,
      ({ client, sendCalls }) =>
        Effect.gen(function* () {
          const created = yield* client[WS_METHODS.botCreate]({
            name: "Topic Reply Bot",
            clientRequestId: "topic-reply-bot",
          });
          const botId = created.bot.botId;
          const repository = yield* BotRepository.BotRepository;
          const groups = yield* BotGroupService.BotGroupService;
          const group = yield* groups.createGroup({
            name: "Topic Room",
            members: [{ botId }],
          });
          const topicOne = yield* groups.newThread({
            groupId: group.id,
            title: "Original topic",
          });
          const topicTwo = yield* groups.newThread({
            groupId: group.id,
            title: "Other topic",
          });
          yield* groups.sendMessage({
            groupId: group.id,
            threadId: topicOne.id,
            senderKind: "user",
            text: `@${botId} answer here`,
            clientRequestId: "topic-reply-1",
          });
          yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          const dispatched = (yield* groups.getTurnState(group.id, topicOne.id)).turns[0];
          assert.equal(dispatched?.status, "dispatched");
          const groupThreadId = dispatched?.dispatchedThreadId ?? "";
          assert.isTrue(groupThreadId.length > 0);
          const promptSend = sendCalls.find((call) => call["threadId"] === groupThreadId);
          assert.isDefined(promptSend);
          const prompt = String(promptSend?.["text"] ?? "");
          assert.include(prompt, "Topic Room");
          assert.include(prompt, "scope: group_room");
          assert.include(prompt, "Topic title: Original topic");
          assert.include(prompt, "You are @Topic Reply Bot");
          assert.include(prompt, "Members in this room: @Topic Reply Bot");
          assert.include(prompt, "Bot hop 1 of 4");
          assert.include(prompt, "final message");
          assert.include(prompt, "never use t3_thread_send");
          assert.include(prompt, `@${botId} answer here`);
          assert.notInclude(prompt, `Room id: ${group.id}`);
          assert.notInclude(prompt, `Topic id: ${topicOne.id}`);
          assert.notInclude(prompt, `You are @${botId}`);
          assert.notInclude(prompt, `Members in this room: @${botId}`);
          const groupChat = (yield* repository.listChats(botId)).find(
            (chat) => chat.kind === "group" && chat.metadata.groupThreadId === topicOne.id,
          );
          assert.equal(groupChat?.title, "Topic Room · Original topic");

          const promptMessageId = `bot-group-turn-message:${dispatched?.turnId ?? ""}`;
          projections[groupThreadId] = {
            runs: [
              {
                id: "run:bots-ws-test",
                status: "completed",
                userMessageId: promptMessageId,
              },
            ],
            messages: [
              {
                id: promptMessageId,
                role: "user",
                runId: "run:bots-ws-test",
                text: "",
                streaming: false,
              },
              {
                id: "message:topic-one-reply",
                role: "assistant",
                runId: "run:bots-ws-test",
                text: "Only in the original topic",
                streaming: false,
              },
            ],
          };
          yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          const topicOneMessages = yield* groups.listMessages(group.id, topicOne.id);
          assert.lengthOf(topicOneMessages, 2);
          assert.equal(topicOneMessages[1]?.senderBotId, botId);
          assert.equal(topicOneMessages[1]?.text, "Only in the original topic");
          assert.lengthOf(yield* groups.listMessages(group.id, topicTwo.id), 0);
          assert.equal(
            (yield* groups.getTurnState(group.id, topicOne.id)).turns[0]?.status,
            "completed",
          );
        }),
      { wiredAutomation: true, nativeProjections: projections },
    );
  },
);

it.effect(
  "group prompt matches the current Bot and its speaker history by composite identity",
  () =>
    withBotWsClient(
      stage2Scopes,
      ({ client, sendCalls }) =>
        Effect.gen(function* () {
          const created = yield* client[WS_METHODS.botCreate]({ name: "Shared Bot" });
          const botId = created.bot.botId;
          const groups = yield* BotGroupService.BotGroupService;
          const group = yield* groups.createGroup({
            name: "Shared identity room",
            members: [
              { botId, handle: "Local Seat" },
              { botId, machineId: "machine-b", handle: "Remote Seat" },
            ],
          });
          const first = yield* groups.sendMessage({
            groupId: group.id,
            senderKind: "user",
            text: "@Remote Seat old task",
            clientRequestId: "composite-prompt-1",
          });
          assert.deepEqual(first.targets, [`remote:machine-b:${botId}`]);
          const remoteReply = yield* groups.recordBotReply({
            groupId: group.id,
            botId,
            machineId: "machine-b",
            turnGeneration: 0,
            text: "old reply from remote",
            clientRequestId: "composite-prompt-reply",
          });
          assert.isTrue(remoteReply.ok);
          const second = yield* groups.sendMessage({
            groupId: group.id,
            senderKind: "user",
            text: "@Local Seat new task",
            clientRequestId: "composite-prompt-2",
          });
          assert.deepEqual(second.targets, [botId]);
          yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          const promptSend = sendCalls.find(
            (call) =>
              String(call["commandId"] ?? "").startsWith("bot-group-turn:") &&
              String(call["text"] ?? "").includes("Shared identity room"),
          );
          assert.isDefined(promptSend);
          const prompt = String(promptSend?.["text"] ?? "");
          assert.include(prompt, "You are @Local Seat");
          assert.include(prompt, "Members in this room: @Local Seat, @Remote Seat");
          assert.include(prompt, "@Remote Seat: old reply from remote");
          assert.include(prompt, "owner: @Local Seat new task");
          assert.notInclude(prompt, "@Local Seat: old reply from remote");
          assert.notInclude(prompt, `Room id: ${group.id}`);
          assert.notInclude(prompt, `Topic id:`);
        }),
      { wiredAutomation: true },
    ),
);

it.effect(
  "stage 4 adversarial P0-3: group turns use their own group chat thread and never touch a user-owned Home thread",
  () =>
    withBotWsClient(
      stage2Scopes,
      ({ client, sendCalls }) =>
        Effect.gen(function* () {
          const created = yield* client[WS_METHODS.botCreate]({ name: "No Hijack Bot" });
          const botId = created.bot.botId;
          const homeThreadId = "thread:group-user-owned";
          // An older generation points the Home chat at this user-owned thread: a group turn
          // must not bind or send there, and instead gets its isolated group-room thread.
          yield* seedChatBinding({
            botId,
            chatId: created.homeChat.chatId,
            threadId: homeThreadId,
            status: "superseded",
            isCurrent: false,
          });
          const repository = yield* BotRepository.BotRepository;
          const groups = yield* BotGroupService.BotGroupService;
          const group = yield* groups.createGroup({ name: "No Hijack Room", members: [{ botId }] });
          yield* groups.sendMessage({
            groupId: group.id,
            senderKind: "user",
            text: `@${botId} go`,
            clientRequestId: "group-nohijack-1",
          });
          const tick = yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          assert.equal(tick.groupTurns.dispatched, 1);
          const state = yield* groups.getTurnState(group.id);
          assert.equal(state.turns[0]?.status, "dispatched");
          const groupThreadId = state.turns[0]?.dispatchedThreadId ?? "";
          assert.isTrue(groupThreadId.length > 0);
          assert.notEqual(groupThreadId, homeThreadId);
          const groupChat = (yield* repository.listChats(botId)).find(
            (chat) => chat.kind === "group",
          );
          assert.equal(groupChat?.metadata.groupId, group.id);
          assert.deepEqual(yield* botThreadControlRows(homeThreadId), []);
          assert.deepEqual(yield* botThreadControlRows(groupThreadId), []);
          assert.isUndefined(
            sendCalls.find((call) => call["threadId"] === homeThreadId),
            "a group turn must not send into a user-owned thread",
          );
          assert.isDefined(sendCalls.find((call) => call["threadId"] === groupThreadId));
        }),
      { wiredAutomation: true },
    ),
);

it.effect(
  "makePeerLinksBotSwitchTransport revokes this machine's conversation bindings locally and keeps work bindings",
  () =>
    withBotRuntimeHarness(() =>
      Effect.gen(function* () {
        const bots = yield* BotService.BotService;
        const database = yield* BotDatabase.BotDatabase;
        const peerLinks = yield* PeerLinks.PeerLinks;
        const { bot } = yield* bots.createBotBlank({ name: "Self Revoke Bot" });
        const seedBinding = (input: {
          readonly threadId: string;
          readonly sessionId: string;
          readonly roleKind: "conversation" | "work";
          readonly epoch: number;
        }) =>
          database.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              BotMcpService.issueBotSessionBindingWithSql(sql, {
                botId: bot.botId,
                environmentId: String(environmentId),
                threadId: input.threadId,
                providerInstanceId: "codex",
                providerSessionId: input.sessionId,
                bindingId: input.threadId,
                botEpoch: input.epoch,
                roleKind: input.roleKind,
                controlVersion: 0,
              }),
            ),
          );
        yield* seedBinding({
          threadId: "thread:self-revoke-conversation",
          sessionId: "session-self-revoke-conversation",
          roleKind: "conversation",
          epoch: 1,
        });
        yield* seedBinding({
          threadId: "thread:self-revoke-future",
          sessionId: "session-self-revoke-future",
          roleKind: "conversation",
          epoch: 2,
        });
        yield* seedBinding({
          threadId: "thread:self-revoke-work",
          sessionId: "session-self-revoke-work",
          roleKind: "work",
          epoch: 1,
        });
        const transport = BotRuntimeLayer.makePeerLinksBotSwitchTransport({
          peerLinks,
          environmentId,
        });
        assert.isDefined(transport.revokeOldCoordinator);
        if (transport.revokeOldCoordinator !== undefined) {
          yield* transport.revokeOldCoordinator({
            machineId: String(environmentId),
            botId: bot.botId,
            supersededByEpoch: 2,
            switchId: "switch-self-revoke",
          });
        }
        const rows = yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{
                readonly thread_id: string;
                readonly status: string;
                readonly revoked_at: string | null;
              }>`
              SELECT thread_id, status, revoked_at
              FROM bot_session_bindings
              WHERE bot_id = ${bot.botId}
              ORDER BY thread_id ASC
            `,
          ),
        );
        const byThread = new Map(rows.map((row) => [row.thread_id, row]));
        assert.equal(byThread.get("thread:self-revoke-conversation")?.status, "revoked");
        assert.isNotNull(byThread.get("thread:self-revoke-conversation")?.revoked_at);
        assert.equal(byThread.get("thread:self-revoke-future")?.status, "active");
        assert.isNull(byThread.get("thread:self-revoke-future")?.revoked_at ?? null);
        assert.equal(byThread.get("thread:self-revoke-work")?.status, "active");
        assert.isNull(byThread.get("thread:self-revoke-work")?.revoked_at ?? null);
      }),
    ),
);

it.effect("FINAL-CHECK old host must not grant a new writable MCP session after moveBot", () =>
  withBotWsClient(
    stage2Scopes,
    ({ client, stateDir }) =>
      Effect.gen(function* () {
        const created = yield* client[WS_METHODS.botCreate]({
          name: "HostReview",
          clientRequestId: "host-create",
        });
        const {
          bot: { botId },
          homeChat,
        } = created;
        const conversation = yield* BotConversationRuntime.BotConversationService;
        const initial = yield* conversation.ensureChatReady(botId, homeChat.chatId);
        assert.isNotNull(initial.threadId);
        const threadId = ThreadId.make(String(initial.threadId));
        const home = yield* BotHomeSnapshot.BotHomeSnapshot;
        const c = yield* BotCoordinatorSwitch.BotCoordinatorSwitch;
        const database = yield* BotDatabase.BotDatabase;
        const mcp = yield* BotMcpService.BotMcpService;
        yield* client[WS_METHODS.botHomeFileWrite]({
          botId,
          path: "MEMORY.md",
          content: "before",
          clientRequestId: "before",
        });

        const prepareSession = (session: never) =>
          Effect.gen(function* () {
            const hook = yield* BotUpstreamHooks.BotMcpIdentityHook;
            yield* hook.onSessionPrepared(session);
          }).pipe(Effect.provide(BotRuntimeLayer.layerBotMcpIdentityHook));

        // An existing session on the old coordinator A is bound before the move.
        const oldSession = {
          threadId,
          providerInstanceId: ProviderInstanceId.make("codex"),
          providerSessionId: "session-before-move-on-a",
        } as never;
        yield* prepareSession(oldSession);
        const activeBeforeMove = yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{ readonly count: number }>`
                  SELECT COUNT(*) AS count
                  FROM bot_session_bindings
                  WHERE environment_id = ${String(environmentId)}
                    AND thread_id = ${String(threadId)}
                    AND role_kind = 'conversation'
                    AND status = 'active'
                `,
          ),
        );
        assert.equal(Number(activeBeforeMove[0]?.count ?? 0), 1);

        const peerTransport = {
          probeTarget: () =>
            Effect.succeed({
              connected: true,
              modelAvailable: true,
              repoMapped: true,
              requiredTools: [],
              availableTools: [],
              authValid: true,
              unresolvedHomeConflicts: [],
            }),
          transferSnapshotAndMaterialize: (
            input: BotCoordinatorSwitch.BotSwitchPeerTransferSnapshotInput,
          ) =>
            BotHomeSnapshot.receiveSnapshotBundle({
              stateDir: stateDir + "/target",
              botId,
              manifest: input.manifest,
              blobs: input.blobs,
            }).pipe(Effect.provide(NodeServices.layer), Effect.orDie),
          commitSnapshotActivation: (
            input: BotCoordinatorSwitch.BotSwitchPeerCommitSnapshotInput,
          ) =>
            Effect.succeed({
              activated: true as const,
              snapshotDigest: input.snapshotDigest,
              materializedDir: stateDir + "/target",
              verifiedFiles: 1,
              leaseExpiresAt: 4_102_444_800_000,
              ready: true,
              activeSessionBindings: 1,
            }),
          abortSnapshotActivation: () =>
            Effect.succeed({ aborted: true as const, clearedCoordinator: false }),
          demoteSourceSchedules: () => Effect.succeed({ demoted: false }),
          restoreSourceSchedules: () => Effect.void,
        };
        const moved = yield* c.moveBot({
          botId,
          targetMachineId: "verified-B",
          switchId: "review-move",
          clientRequestId: "move-1",
          homeSnapshot: home,
          peerTransport,
        });
        assert.equal(moved.state.activeMachineId, "verified-B");

        // The old session on A fails even before onSessionPrepared revokes its row.
        const oldSessionResult = yield* Effect.exit(
          mcp.writeMemory({ environmentId, thread: oldSession } as never, {
            clientRequestId: "after-old",
            path: "MEMORY.md",
            content: "former coordinator wrote this (old session)",
            baseVersion: 0,
          }),
        );
        assert.isTrue(Exit.isFailure(oldSessionResult));

        const newSession = {
          threadId,
          providerSessionId: "new-session-on-former-machine",
          providerInstanceId: ProviderInstanceId.make("codex"),
        } as never;
        yield* prepareSession(newSession);

        const lingering = yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{ readonly count: number }>`
                  SELECT COUNT(*) AS count
                  FROM bot_session_bindings
                  WHERE environment_id = ${String(environmentId)}
                    AND thread_id = ${String(threadId)}
                    AND role_kind = 'conversation'
                    AND status = 'active'
                `,
          ),
        );
        assert.equal(Number(lingering[0]?.count ?? 0), 0);

        const result = yield* Effect.exit(
          mcp.writeMemory({ environmentId, thread: newSession } as never, {
            clientRequestId: "after",
            path: "MEMORY.md",
            content: "former coordinator wrote this",
            baseVersion: 0,
          }),
        );
        assert.isTrue(Exit.isFailure(result));
        const now = yield* client[WS_METHODS.botHomeFileRead]({
          botId,
          path: "MEMORY.md",
        });
        assert.equal(now.content, "before");

        // A worker on machine W still reports on its item but coordinator-only comments and
        // memory writes stay denied on the canonical role policy.
        const bots = yield* BotService.BotService;
        const item = yield* bots.createItem({
          botId,
          chatId: homeChat.chatId,
          title: "Review worker item",
        });
        const workerEnvironmentId = EnvironmentId.make("machine-W");
        const workerThreadId = ThreadId.make("thread:review-worker");
        const workerBindingId = "binding-review-worker";
        const control = yield* ThreadControlStore.ThreadControlStore;
        const boundControl = yield* control.bindToBot(
          workerEnvironmentId,
          workerThreadId,
          botId,
          workerBindingId,
          0,
        );
        assert.equal(boundControl.state, "bot_managed");
        yield* database.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            Effect.gen(function* () {
              yield* BotMcpService.issueBotSessionBindingWithSql(sql, {
                botId,
                environmentId: String(workerEnvironmentId),
                threadId: String(workerThreadId),
                providerInstanceId: "codex",
                providerSessionId: "session-review-worker",
                bindingId: workerBindingId,
                botEpoch: 1,
                roleKind: "work",
                controlVersion: boundControl.controlVersion,
              });
              const nowIso = DateTime.formatIso(yield* DateTime.now);
              yield* sql`
                  INSERT INTO bot_workers (
                    worker_id, idempotency_key, bot_id, item_id, chat_id, origin_chat_id,
                    worker_environment_id, worker_thread_id, target_environment_id, dispatch_id,
                    project_id, workspace_root, command_id, command_type, binding_id,
                    outbox_action_id, bot_epoch, control_version, dispatch_status,
                    created_at, updated_at, payload_json
                  ) VALUES (
                    'review-worker-w', 'review-worker-w', ${botId}, ${item.itemId}, ${homeChat.chatId}, ${homeChat.chatId},
                    ${String(workerEnvironmentId)}, ${String(workerThreadId)},
                    ${String(workerEnvironmentId)}, 'review-dispatch-w',
                    NULL, NULL, 'command:review-worker-w', 'worker.dispatch', ${workerBindingId},
                    'outbox-review-worker-w', 1, ${boundControl.controlVersion}, 'running',
                    ${nowIso}, ${nowIso}, '{}'
                  )
                `;
            }),
          ),
        );
        const workerScope = {
          environmentId: workerEnvironmentId,
          requestNamespace: "bot-ws-test",
          thread: {
            threadId: workerThreadId,
            providerInstanceId: ProviderInstanceId.make("codex"),
            providerSessionId: "session-review-worker",
          },
          client: undefined,
          issuedAt: 0,
          capabilities: new Set(["orchestration"] as const),
        } as never;
        const report = yield* mcp.reportWorker(workerScope, {
          workerId: "review-worker-w",
          clientRequestId: "review-worker-report",
          body: "Finished on machine W",
        });
        assert.equal(report.workerId, "review-worker-w");
        const comment = yield* Effect.exit(
          mcp.addItemComment(workerScope, {
            clientRequestId: "review-worker-comment",
            itemId: item.itemId,
            body: "Comment from machine W",
          }),
        );
        assert.isTrue(Exit.isFailure(comment));
        const workerWrite = yield* Effect.exit(
          mcp.writeMemory(workerScope, {
            clientRequestId: "review-worker-write",
            path: "MEMORY.md",
            content: "worker must not write memory",
            baseVersion: 0,
          }),
        );
        assert.isTrue(Exit.isFailure(workerWrite));
        const stillBefore = yield* client[WS_METHODS.botHomeFileRead]({
          botId,
          path: "MEMORY.md",
        });
        assert.equal(stillBefore.content, "before");

        // A conversation session bound on the new coordinator B at the new epoch can write.
        const verifiedB = EnvironmentId.make("verified-B");
        const bThreadId = ThreadId.make("thread:conversation-on-verified-b");
        yield* database.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            Effect.gen(function* () {
              yield* BotMcpService.issueBotSessionBindingWithSql(sql, {
                botId,
                environmentId: String(verifiedB),
                threadId: String(bThreadId),
                providerInstanceId: "codex",
                providerSessionId: "session-on-verified-b",
                bindingId: `chat:${homeChat.chatId}:g2`,
                botEpoch: 2,
                roleKind: "conversation",
                controlVersion: 0,
              });
              const nowIso = DateTime.formatIso(yield* DateTime.now);
              yield* sql`
                UPDATE chat_bindings
                SET is_current = 0
                WHERE chat_id = ${homeChat.chatId} AND is_current = 1
              `;
              yield* sql`
                INSERT INTO chat_bindings (
                  chat_id, generation, bot_id, environment_id, thread_id, status,
                  operation_id, is_current, failure_json, created_at, updated_at
                ) VALUES (
                  ${homeChat.chatId}, 2, ${botId}, ${String(verifiedB)}, ${String(bThreadId)},
                  'ready', NULL, 1, NULL, ${nowIso}, ${nowIso}
                )
                ON CONFLICT (chat_id, generation) DO UPDATE SET
                  bot_id = excluded.bot_id,
                  environment_id = excluded.environment_id,
                  thread_id = excluded.thread_id,
                  status = 'ready',
                  is_current = 1,
                  failure_json = NULL,
                  updated_at = excluded.updated_at
              `;
            }),
          ),
        );
        const bScope = {
          environmentId: verifiedB,
          thread: {
            threadId: bThreadId,
            providerInstanceId: ProviderInstanceId.make("codex"),
            providerSessionId: "session-on-verified-b",
          },
        } as never;
        yield* mcp.writeMemory(bScope, {
          clientRequestId: "review-b-write",
          path: "MEMORY.md",
          content: "written by verified B",
          baseVersion: 1,
        });
        const finalContent = yield* client[WS_METHODS.botHomeFileRead]({
          botId,
          path: "MEMORY.md",
        });
        assert.equal(finalContent.content, "written by verified B");
      }),
    { nativeConversation: true },
  ),
);

const readConnectorDispatchStatus = (platform: string, accountId: string, eventId: string) =>
  Effect.gen(function* () {
    const database = yield* BotDatabase.BotDatabase;
    const rows = yield* database.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<{ readonly dispatch_status: string | null }>`
            SELECT dispatch_status
            FROM bot_connector_inbound_events
            WHERE platform = ${platform}
              AND account_id = ${accountId}
              AND event_id = ${eventId}
            LIMIT 1
          `,
      ),
    );
    return rows[0]?.dispatch_status ?? null;
  });

interface RecordedLoopbackRequest {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

const withLoopbackTelegramServer = <A, E>(
  botToken: string,
  updates: ReadonlyArray<unknown>,
  use: (mock: {
    readonly baseUrl: string;
    readonly requests: ReadonlyArray<RecordedLoopbackRequest>;
    readonly sends: () => ReadonlyArray<RecordedLoopbackRequest>;
  }) => Effect.Effect<A, E>,
  options: { readonly sendStatus?: number } = {},
): Effect.Effect<A, E> =>
  Effect.gen(function* () {
    const requests: Array<RecordedLoopbackRequest> = [];
    const server = yield* Effect.promise(
      () =>
        new Promise<NodeHttp.Server>((resolve) => {
          const created = NodeHttp.createServer((request, response) => {
            let raw = "";
            request.on("data", (chunk) => {
              raw += chunk;
            });
            request.on("end", () => {
              let body: unknown;
              if (raw.length > 0) {
                try {
                  body = JSON.parse(raw) as unknown;
                } catch {
                  body = raw;
                }
              }
              const path = request.url ?? "/";
              requests.push({ method: request.method ?? "GET", path, body });
              response.setHeader("content-type", "application/json");
              if (path === `/bot${botToken}/getUpdates`) {
                response.writeHead(200);
                response.end(JSON.stringify({ ok: true, result: updates }));
                return;
              }
              if (path === `/bot${botToken}/sendMessage`) {
                if (options.sendStatus !== undefined && options.sendStatus !== 200) {
                  response.writeHead(options.sendStatus);
                  response.end(
                    JSON.stringify({ ok: false, description: "mock sendMessage failure" }),
                  );
                  return;
                }
                response.writeHead(200);
                response.end(
                  JSON.stringify({ ok: true, result: { message_id: 9100, date: 1767225600 } }),
                );
                return;
              }
              response.writeHead(404);
              response.end(JSON.stringify({ ok: false, description: "unexpected mock path" }));
            });
          });
          created.listen(0, "127.0.0.1", () => resolve(created));
        }),
    );
    const address = server.address() as { readonly port: number };
    const baseUrl = `http://127.0.0.1:${address.port}`;
    return yield* use({
      baseUrl,
      requests,
      sends: () => requests.filter((request) => request.path === `/bot${botToken}/sendMessage`),
    }).pipe(
      Effect.ensuring(
        Effect.promise(
          () =>
            new Promise<void>((resolve) => {
              server.closeAllConnections();
              server.close(() => resolve());
            }),
        ).pipe(Effect.ignore),
      ),
    );
  });

const makeConnectorDispatcher = (input: {
  readonly currentEnvironmentId: EnvironmentId;
  readonly database: BotDatabase.BotDatabase["Service"];
  readonly repository: BotRepository.BotRepository["Service"];
  readonly conversation: BotConversationRuntime.BotConversationService["Service"];
  readonly turnContext: BotTurnContextService.BotTurnContextService["Service"];
  readonly threadManagement: ThreadManagementService.ThreadManagementService["Service"];
  readonly threadControl: ThreadControlStore.ThreadControlStore["Service"];
  readonly runOutcomes: BotRunOutcomeService.BotRunOutcomeService["Service"];
}) =>
  BotRuntimeLayer.makeBotConnectorInboundDispatcher({
    environmentId: input.currentEnvironmentId,
    database: input.database,
    repository: input.repository,
    conversation: input.conversation,
    turnContext: input.turnContext,
    threadManagement: input.threadManagement,
    threadControl: input.threadControl,
    runOutcomes: input.runOutcomes,
  });

it.effect(
  "R2 B7: automation outcomes complete, note quiet runs, and fail native runs without freezing",
  () => {
    const projections: Record<
      string,
      { runs: Array<Record<string, unknown>>; messages: Array<Record<string, unknown>> }
    > = {};
    return withBotWsClient(
      stage2Scopes,
      ({ client, sendCalls }) =>
        Effect.gen(function* () {
          const created = yield* client[WS_METHODS.botCreate]({ name: "Automation Outcome Bot" });
          const botId = created.bot.botId;
          const threadId = "thread:r2-automation-home";
          yield* seedConversationBinding({
            botId,
            chatId: created.homeChat.chatId,
            threadId,
          });
          // Registers this machine as the bot's local coordinator before dispatching.
          yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          const automations = yield* BotAutomationService.BotAutomationService;
          const runOutcomes = yield* BotRunOutcomeService.BotRunOutcomeService;
          yield* automations.saveAutomation({
            automationId: "r2-auto",
            botId,
            name: "R2 Auto",
            schedule: "0 9 * * *",
            timeZone: "UTC",
            config: { prompt: "R2 prompt", wakeBot: true },
          });
          const run = yield* automations.runNow("r2-auto");
          assert.equal(run.status, "dispatched");
          assert.equal(run.nativeEnvironmentId, String(environmentId));
          assert.equal(run.nativeThreadId, threadId);
          assert.equal(run.nativeRunId, "run:bots-ws-test");
          assert.equal(run.nativeCommandId, `bot-automation:${run.runId}`);
          assert.equal(run.nativeUserMessageId, `bot-automation-message:${run.runId}`);
          const automationSend = sendCalls.find(
            (call) => call["commandId"] === `bot-automation:${run.runId}`,
          );
          assert.equal(automationSend?.["mode"], "queue");
          const pending = yield* runOutcomes.getByCommand(
            `bot-automation:${run.runId}`,
            "automation",
          );
          assert.equal(pending?.status, "pending");
          assert.equal(pending?.runId, "run:bots-ws-test");

          const messageId = `bot-automation-message:${run.runId}`;
          projections[threadId] = {
            runs: [{ id: "run:bots-ws-test", status: "completed", userMessageId: messageId }],
            messages: [
              {
                id: messageId,
                role: "user",
                runId: "run:bots-ws-test",
                text: "R2 prompt",
                streaming: false,
              },
              {
                id: "message:r2-automation-reply",
                role: "assistant",
                runId: "run:bots-ws-test",
                text: "Automation finished",
                streaming: false,
              },
            ],
          };
          yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          const completed = (yield* automations.listRuns("r2-auto")).find(
            (candidate) => candidate.runId === run.runId,
          );
          assert.equal(completed?.status, "completed");
          assert.equal(completed?.executionStatus, "completed");
          assert.equal(completed?.deliveryStatus, "delivered");
          assert.equal(completed?.resultNote, "Automation finished");
          // The hang-timeout sweep must never turn an already completed native run unknown.
          yield* automations.tick(Date.parse(run.createdAt) + 11 * 60 * 1000);
          const settled = (yield* automations.listRuns("r2-auto")).find(
            (candidate) => candidate.runId === run.runId,
          );
          assert.equal(settled?.status, "completed");
          assert.equal(settled?.executionStatus, "completed");
          assert.equal(settled?.deliveryStatus, "delivered");

          // Quiet NO_REPLY is delivered as noted/quiet, never frozen or marked delivered.
          yield* automations.saveAutomation({
            automationId: "r2-auto-quiet",
            botId,
            name: "R2 Auto Quiet",
            schedule: "0 9 * * *",
            timeZone: "UTC",
            config: { prompt: "Check quietly", wakeBot: true },
          });
          const quietRun = yield* automations.runNow("r2-auto-quiet");
          assert.equal(quietRun.status, "dispatched");
          const quietMessageId = `bot-automation-message:${quietRun.runId}`;
          projections[threadId] = {
            runs: [
              {
                id: "run:bots-ws-test",
                status: "completed",
                userMessageId: quietMessageId,
              },
            ],
            messages: [
              {
                id: quietMessageId,
                role: "user",
                runId: "run:bots-ws-test",
                text: "Check quietly",
                streaming: false,
              },
              {
                id: "message:r2-automation-quiet",
                role: "assistant",
                runId: "run:bots-ws-test",
                text: "NO_REPLY",
                streaming: false,
              },
            ],
          };
          yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          const quiet = (yield* automations.listRuns("r2-auto-quiet")).find(
            (candidate) => candidate.runId === quietRun.runId,
          );
          assert.equal(quiet?.status, "completed");
          assert.equal(quiet?.executionStatus, "quiet");
          assert.equal(quiet?.deliveryStatus, "noted");
          assert.equal(quiet?.resultNote, "NO_REPLY (quiet)");

          // A failed native run fails its automation run instead of waiting for the sweep.
          yield* automations.saveAutomation({
            automationId: "r2-auto-fail",
            botId,
            name: "R2 Auto Fail",
            schedule: "0 9 * * *",
            timeZone: "UTC",
            config: { prompt: "Fail this run", wakeBot: true },
          });
          const failedRun = yield* automations.runNow("r2-auto-fail");
          assert.equal(failedRun.status, "dispatched");
          const failedMessageId = `bot-automation-message:${failedRun.runId}`;
          projections[threadId] = {
            runs: [
              {
                id: "run:bots-ws-test",
                status: "failed",
                userMessageId: failedMessageId,
              },
            ],
            messages: [
              {
                id: failedMessageId,
                role: "user",
                runId: "run:bots-ws-test",
                text: "Fail this run",
                streaming: false,
              },
            ],
          };
          yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          const failed = (yield* automations.listRuns("r2-auto-fail")).find(
            (candidate) => candidate.runId === failedRun.runId,
          );
          assert.equal(failed?.status, "failed");
          assert.equal(failed?.executionStatus, "failed");
          assert.equal(failed?.errorCode, "run_failed");
          // The settlement's own evidence travels with the failure instead of a generic label.
          assert.include(failed?.errorMessage ?? "", "provider reported the run as failed");
        }),
      { wiredAutomation: true, nativeProjections: projections },
    );
  },
);

it.effect(
  "R2 A1: interleaved groups, private Home, quiet turns and cancellations stay isolated",
  () => {
    const projections: Record<
      string,
      { runs: Array<Record<string, unknown>>; messages: Array<Record<string, unknown>> }
    > = {};
    return withBotWsClient(
      stage2Scopes,
      ({ client, sendCalls }) =>
        Effect.gen(function* () {
          const created = yield* client[WS_METHODS.botCreate]({ name: "Isolation Bot" });
          const botId = created.bot.botId;
          const homeThreadId = String(created.homeChat.threadId);
          assert.isTrue(homeThreadId.length > 0);
          const repository = yield* BotRepository.BotRepository;
          const groups = yield* BotGroupService.BotGroupService;
          const groupA = yield* groups.createGroup({ name: "Group A", members: [{ botId }] });
          const groupB = yield* groups.createGroup({ name: "Group B", members: [{ botId }] });
          yield* groups.sendMessage({
            groupId: groupA.id,
            senderKind: "user",
            text: `@${botId} alpha`,
            clientRequestId: "r2-a1-alpha",
          });
          yield* groups.sendMessage({
            groupId: groupB.id,
            senderKind: "user",
            text: `@${botId} beta`,
            clientRequestId: "r2-a1-beta",
          });
          yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          const turnA = (yield* groups.getTurnState(groupA.id)).turns[0];
          const turnB = (yield* groups.getTurnState(groupB.id)).turns[0];
          const groupSends = sendCalls.filter(
            (call) =>
              typeof call["commandId"] === "string" &&
              call["commandId"].startsWith("bot-group-turn:"),
          );
          assert.lengthOf(groupSends, 2);
          assert.isTrue(groupSends.every((call) => call["mode"] === "queue"));
          const threadA = turnA?.dispatchedThreadId ?? "";
          const threadB = turnB?.dispatchedThreadId ?? "";
          assert.equal(turnA?.status, "dispatched");
          assert.equal(turnB?.status, "dispatched");
          assert.isTrue(threadA.length > 0);
          assert.isTrue(threadB.length > 0);
          assert.notEqual(threadA, homeThreadId);
          assert.notEqual(threadB, homeThreadId);
          assert.notEqual(threadA, threadB);
          const groupChats = (yield* repository.listChats(botId)).filter(
            (chat) => chat.kind === "group",
          );
          assert.lengthOf(groupChats, 2);
          assert.equal(new Set([homeThreadId, threadA, threadB]).size, 3);

          // A concurrent private Home run carries a secret that must never enter a group room.
          const conversation = yield* BotConversationRuntime.BotConversationService;
          const threadManagement = yield* ThreadManagementService.ThreadManagementService;
          const threadControl = yield* ThreadControlStore.ThreadControlStore;
          yield* BotRuntimeLayer.sendBotThreadTurn(
            { threadManagement, threadControl, conversation },
            {
              environmentId,
              botId,
              threadId: homeThreadId,
              text: "private question",
              commandId: "r2-private-home-turn",
              messageId: "r2-private-home-message",
              mode: "auto",
              createdBy: "agent",
              allowInitialBind: false,
            },
          );
          projections[homeThreadId] = {
            runs: [
              {
                id: "run:bots-ws-test",
                status: "completed",
                userMessageId: "r2-private-home-message",
              },
            ],
            messages: [
              {
                id: "r2-private-home-message",
                role: "user",
                runId: "run:bots-ws-test",
                text: "private question",
                streaming: false,
              },
              {
                id: "r2-private-home-reply",
                role: "assistant",
                runId: "run:bots-ws-test",
                text: "PRIVATE HOME SECRET",
                streaming: false,
              },
            ],
          };
          const promptA = `bot-group-turn-message:${turnA?.turnId ?? ""}`;
          const promptB = `bot-group-turn-message:${turnB?.turnId ?? ""}`;
          projections[threadA] = {
            runs: [
              { id: "run:bots-ws-test", status: "completed", userMessageId: promptA },
              {
                id: "run:other-private",
                status: "completed",
                userMessageId: "r2-private-home-message",
              },
            ],
            messages: [
              { id: promptA, role: "user", runId: "run:bots-ws-test", text: "", streaming: false },
              {
                id: "r2-a-reply",
                role: "assistant",
                runId: "run:bots-ws-test",
                text: "Alpha reply",
                streaming: false,
              },
              {
                id: "r2-a-private-leak",
                role: "assistant",
                runId: "run:other-private",
                text: "PRIVATE HOME SECRET",
                streaming: false,
              },
            ],
          };
          projections[threadB] = {
            runs: [
              { id: "run:other-group", status: "completed", userMessageId: promptA },
              { id: "run:bots-ws-test", status: "completed", userMessageId: promptB },
            ],
            messages: [
              { id: promptB, role: "user", runId: "run:bots-ws-test", text: "", streaming: false },
              {
                id: "r2-b-reply",
                role: "assistant",
                runId: "run:bots-ws-test",
                text: "Beta reply",
                streaming: false,
              },
              {
                id: "r2-b-alpha-leak",
                role: "assistant",
                runId: "run:other-group",
                text: "Alpha reply",
                streaming: false,
              },
            ],
          };
          yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          const messagesA = yield* groups.listMessages(groupA.id);
          const messagesB = yield* groups.listMessages(groupB.id);
          assert.deepEqual(
            messagesA.map((message) => message.text),
            [`@${botId} alpha`, "Alpha reply"],
          );
          assert.deepEqual(
            messagesB.map((message) => message.text),
            [`@${botId} beta`, "Beta reply"],
          );
          assert.isFalse(
            messagesA.some(
              (message) => message.text.includes("Beta") || message.text.includes("PRIVATE"),
            ),
          );
          assert.isFalse(
            messagesB.some(
              (message) => message.text.includes("Alpha") || message.text.includes("PRIVATE"),
            ),
          );
          assert.equal((yield* groups.getTurnState(groupA.id)).turns[0]?.status, "completed");
          assert.equal((yield* groups.getTurnState(groupB.id)).turns[0]?.status, "completed");

          // NO_REPLY and tool-only empty output both settle quiet without posting a bot message.
          yield* groups.sendMessage({
            groupId: groupA.id,
            senderKind: "user",
            text: `@${botId} quiet`,
            clientRequestId: "r2-a1-quiet-a",
          });
          yield* groups.sendMessage({
            groupId: groupB.id,
            senderKind: "user",
            text: `@${botId} tools`,
            clientRequestId: "r2-a1-quiet-b",
          });
          yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          const quietTurnA = (yield* groups.getTurnState(groupA.id)).turns[1];
          const quietTurnB = (yield* groups.getTurnState(groupB.id)).turns[1];
          const quietPromptA = `bot-group-turn-message:${quietTurnA?.turnId ?? ""}`;
          const quietPromptB = `bot-group-turn-message:${quietTurnB?.turnId ?? ""}`;
          projections[threadA] = {
            runs: [{ id: "run:bots-ws-test", status: "completed", userMessageId: quietPromptA }],
            messages: [
              {
                id: quietPromptA,
                role: "user",
                runId: "run:bots-ws-test",
                text: "",
                streaming: false,
              },
              {
                id: "r2-a-quiet",
                role: "assistant",
                runId: "run:bots-ws-test",
                text: "NO_REPLY",
                streaming: false,
              },
            ],
          };
          projections[threadB] = {
            runs: [{ id: "run:bots-ws-test", status: "completed", userMessageId: quietPromptB }],
            messages: [
              {
                id: quietPromptB,
                role: "user",
                runId: "run:bots-ws-test",
                text: "",
                streaming: false,
              },
              {
                id: "r2-b-tool-only",
                role: "assistant",
                runId: "run:bots-ws-test",
                text: "",
                streaming: false,
              },
            ],
          };
          yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          const afterQuietA = yield* groups.listMessages(groupA.id);
          const afterQuietB = yield* groups.listMessages(groupB.id);
          assert.lengthOf(afterQuietA, 3);
          assert.lengthOf(afterQuietB, 3);
          assert.equal(afterQuietA.at(-1)?.senderKind, "user");
          assert.equal(afterQuietB.at(-1)?.senderKind, "user");
          assert.equal((yield* groups.getTurnState(groupA.id)).turns[1]?.status, "completed");
          assert.equal((yield* groups.getTurnState(groupB.id)).turns[1]?.status, "completed");

          // A cancelled run fails its turn with no reply; a late result for an already settled
          // quiet turn never posts after the fact.
          yield* groups.sendMessage({
            groupId: groupA.id,
            senderKind: "user",
            text: `@${botId} cancel me`,
            clientRequestId: "r2-a1-cancel",
          });
          yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          const cancelledTurn = (yield* groups.getTurnState(groupA.id)).turns[2];
          const cancelledPrompt = `bot-group-turn-message:${cancelledTurn?.turnId ?? ""}`;
          projections[threadA] = {
            runs: [
              {
                id: "run:bots-ws-test",
                status: "cancelled",
                userMessageId: cancelledPrompt,
              },
            ],
            messages: [
              {
                id: cancelledPrompt,
                role: "user",
                runId: "run:bots-ws-test",
                text: "",
                streaming: false,
              },
            ],
          };
          projections[threadB] = {
            runs: [{ id: "run:bots-ws-test", status: "completed", userMessageId: quietPromptB }],
            messages: [
              {
                id: quietPromptB,
                role: "user",
                runId: "run:bots-ws-test",
                text: "",
                streaming: false,
              },
              {
                id: "r2-b-late",
                role: "assistant",
                runId: "run:bots-ws-test",
                text: "LATE RESULT AFTER QUIET",
                streaming: false,
              },
            ],
          };
          yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          // A cancelled run is `interrupted`, not a provider failure: timer B comes first so a
          // continuation can still answer.
          assert.equal((yield* groups.getTurnState(groupA.id)).turns[2]?.status, "dispatched");
          yield* expireGroupTurnGraceWindows();
          yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          assert.equal((yield* groups.getTurnState(groupA.id)).turns[2]?.status, "failed");
          assert.lengthOf(yield* groups.listMessages(groupA.id), 4);
          assert.lengthOf(yield* groups.listMessages(groupB.id), 3);
          assert.isFalse(
            (yield* groups.listMessages(groupB.id)).some((message) =>
              message.text.includes("LATE RESULT"),
            ),
          );
        }),
      { wiredAutomation: true, nativeProjections: projections },
    );
  },
);

it.effect(
  "R2 C2: connector inbound event delivers its async reply after the native projection settles",
  () => {
    const botToken = "tg-r2-async-token";
    const projections: Record<
      string,
      { runs: Array<Record<string, unknown>>; messages: Array<Record<string, unknown>> }
    > = {};
    const update = {
      update_id: 1001,
      message: {
        message_id: 101,
        date: 1767225600,
        chat: { id: 500, type: "private" },
        from: { id: 777, is_bot: false, first_name: "Maya", username: "maya" },
        text: "hello async connector",
      },
    };
    return withLoopbackTelegramServer(botToken, [update], (mock) =>
      withBotWsClient(
        stage2Scopes,
        ({ client, sendCalls }) =>
          Effect.gen(function* () {
            const created = yield* client[WS_METHODS.botCreate]({ name: "Connector Async Bot" });
            const botId = created.bot.botId;
            const threadId = String(created.homeChat.threadId);
            assert.isTrue(threadId.length > 0);
            const environment = yield* ServerEnvironment.ServerEnvironment;
            const currentEnvironmentId = yield* environment.getEnvironmentId;
            yield* BotRuntimeLayer.runBotBackgroundTick(currentEnvironmentId);
            const database = yield* BotDatabase.BotDatabase;
            const repository = yield* BotRepository.BotRepository;
            const conversation = yield* BotConversationRuntime.BotConversationService;
            const turnContext = yield* BotTurnContextService.BotTurnContextService;
            const threadManagement = yield* ThreadManagementService.ThreadManagementService;
            const threadControl = yield* ThreadControlStore.ThreadControlStore;
            const runOutcomes = yield* BotRunOutcomeService.BotRunOutcomeService;
            const wiredHost = yield* LocalConnectorHostService.makeLocalConnectorHost(database, {
              dispatchInboundEvent: makeConnectorDispatcher({
                currentEnvironmentId,
                database,
                repository,
                conversation,
                turnContext,
                threadManagement,
                threadControl,
                runOutcomes,
              }),
            });
            yield* wiredHost.connectAccount({
              accountId: "tg-r2-account",
              botId,
              platform: "telegram",
              externalAccountId: "tg-r2-bot",
              ownerExternalId: "777",
              config: { botToken, apiBaseUrl: mock.baseUrl },
            });
            const poll = yield* wiredHost.pollTelegramOnce("tg-r2-account");
            assert.equal(poll.events[0]?.disposition, "accepted");
            assert.isTrue(poll.events[0]?.botWorkCreated);
            // Dispatch starts the run without fabricating a replyText.
            assert.lengthOf(mock.sends(), 0);
            const sent = sendCalls.find(
              (call) => call["commandId"] === "bot-connector:telegram:tg-r2-account:1001",
            );
            assert.equal(sent?.["commandId"], "bot-connector:telegram:tg-r2-account:1001");
            assert.equal(sent?.["messageId"], "bot-connector-message:telegram:tg-r2-account:1001");
            assert.equal(sent?.["mode"], "queue");
            const pending = yield* runOutcomes.getByCommand(
              "bot-connector:telegram:tg-r2-account:1001",
              "connector",
            );
            assert.equal(pending?.status, "pending");
            assert.equal(pending?.runId, "run:bots-ws-test");

            projections[threadId] = {
              runs: [
                {
                  id: "run:bots-ws-test",
                  status: "completed",
                  userMessageId: "bot-connector-message:telegram:tg-r2-account:1001",
                },
              ],
              messages: [
                {
                  id: "bot-connector-message:telegram:tg-r2-account:1001",
                  role: "user",
                  runId: "run:bots-ws-test",
                  text: "hello async connector",
                  streaming: false,
                },
                {
                  id: "message:r2-connector-reply",
                  role: "assistant",
                  runId: "run:bots-ws-test",
                  text: "Async connector reply",
                  streaming: false,
                },
              ],
            };
            const tick = yield* BotRuntimeLayer.runBotBackgroundTick(currentEnvironmentId);
            assert.isAtLeast(tick.runOutcomes.delivered, 1);
            const sends = mock.sends();
            assert.lengthOf(sends, 1);
            const body = sends[0]?.body as Record<string, unknown>;
            assert.equal(body.chat_id, "500");
            assert.equal(body.reply_to_message_id, 101);
            assert.equal(body.text, "Async connector reply");
            assert.equal(
              yield* readConnectorDispatchStatus("telegram", "tg-r2-account", "1001"),
              "replied",
            );
            const delivered = yield* runOutcomes.getByCommand(
              "bot-connector:telegram:tg-r2-account:1001",
              "connector",
            );
            assert.equal(delivered?.status, "delivered");
            // A second tick never sends the same reply twice.
            yield* BotRuntimeLayer.runBotBackgroundTick(currentEnvironmentId);
            assert.lengthOf(mock.sends(), 1);
          }),
        { wiredAutomation: true, nativeProjections: projections },
      ),
    );
  },
);

it.effect(
  "R2 C2: connector NO_REPLY outcome settles quietly with zero outbound platform calls",
  () => {
    const botToken = "tg-r2-quiet-token";
    const projections: Record<
      string,
      { runs: Array<Record<string, unknown>>; messages: Array<Record<string, unknown>> }
    > = {};
    const update = {
      update_id: 1002,
      message: {
        message_id: 102,
        date: 1767225601,
        chat: { id: 500, type: "private" },
        from: { id: 777, is_bot: false, first_name: "Maya", username: "maya" },
        text: "quiet connector hello",
      },
    };
    return withLoopbackTelegramServer(botToken, [update], (mock) =>
      withBotWsClient(
        stage2Scopes,
        ({ client }) =>
          Effect.gen(function* () {
            const created = yield* client[WS_METHODS.botCreate]({ name: "Connector Quiet Bot" });
            const botId = created.bot.botId;
            const threadId = String(created.homeChat.threadId);
            const environment = yield* ServerEnvironment.ServerEnvironment;
            const currentEnvironmentId = yield* environment.getEnvironmentId;
            yield* BotRuntimeLayer.runBotBackgroundTick(currentEnvironmentId);
            const database = yield* BotDatabase.BotDatabase;
            const repository = yield* BotRepository.BotRepository;
            const conversation = yield* BotConversationRuntime.BotConversationService;
            const turnContext = yield* BotTurnContextService.BotTurnContextService;
            const threadManagement = yield* ThreadManagementService.ThreadManagementService;
            const threadControl = yield* ThreadControlStore.ThreadControlStore;
            const runOutcomes = yield* BotRunOutcomeService.BotRunOutcomeService;
            const wiredHost = yield* LocalConnectorHostService.makeLocalConnectorHost(database, {
              dispatchInboundEvent: makeConnectorDispatcher({
                currentEnvironmentId,
                database,
                repository,
                conversation,
                turnContext,
                threadManagement,
                threadControl,
                runOutcomes,
              }),
            });
            yield* wiredHost.connectAccount({
              accountId: "tg-r2-quiet-account",
              botId,
              platform: "telegram",
              externalAccountId: "tg-r2-quiet-bot",
              ownerExternalId: "777",
              config: { botToken, apiBaseUrl: mock.baseUrl },
            });
            const poll = yield* wiredHost.pollTelegramOnce("tg-r2-quiet-account");
            assert.isTrue(poll.events[0]?.botWorkCreated);
            projections[threadId] = {
              runs: [
                {
                  id: "run:bots-ws-test",
                  status: "completed",
                  userMessageId: "bot-connector-message:telegram:tg-r2-quiet-account:1002",
                },
              ],
              messages: [
                {
                  id: "bot-connector-message:telegram:tg-r2-quiet-account:1002",
                  role: "user",
                  runId: "run:bots-ws-test",
                  text: "quiet connector hello",
                  streaming: false,
                },
                {
                  id: "message:r2-connector-quiet",
                  role: "assistant",
                  runId: "run:bots-ws-test",
                  text: "NO_REPLY",
                  streaming: false,
                },
              ],
            };
            const tick = yield* BotRuntimeLayer.runBotBackgroundTick(currentEnvironmentId);
            assert.isAtLeast(tick.runOutcomes.delivered, 1);
            assert.lengthOf(mock.sends(), 0);
            assert.equal(
              yield* readConnectorDispatchStatus("telegram", "tg-r2-quiet-account", "1002"),
              "completed_quiet",
            );
            const delivered = yield* runOutcomes.getByCommand(
              "bot-connector:telegram:tg-r2-quiet-account:1002",
              "connector",
            );
            assert.equal(delivered?.status, "delivered");
            assert.isTrue(delivered?.quiet);
            yield* BotRuntimeLayer.runBotBackgroundTick(currentEnvironmentId);
            assert.lengthOf(mock.sends(), 0);
          }),
        { wiredAutomation: true, nativeProjections: projections },
      ),
    );
  },
);

it.effect(
  "R2 B2: bots.sideChat.close derives handover from DB work without caller-supplied pending lists",
  () =>
    withBotWsClient(
      stage2Scopes,
      ({ client }) =>
        Effect.gen(function* () {
          const created = yield* client[WS_METHODS.botCreate]({ name: "Side Chat Close Bot" });
          const botId = created.bot.botId;
          const emptySide = yield* client[WS_METHODS.botSideChatOpen]({
            botId,
            title: "Empty Side Chat",
          });
          const emptyClosed = yield* client[WS_METHODS.botSideChatClose]({
            botId,
            chatId: emptySide.chat.chatId,
            reason: "closed",
          });
          decodeWire(WS_METHODS.botSideChatClose, emptyClosed);
          assert.isFalse(emptyClosed.handedOver);
          assert.equal(emptyClosed.chat.status, "closed");

          const busySide = yield* client[WS_METHODS.botSideChatOpen]({
            botId,
            title: "Busy Side Chat",
          });
          const sideChatId = busySide.chat.chatId;
          const item = yield* client[WS_METHODS.botItemCreate]({
            botId,
            chatId: sideChatId,
            title: "Carry this task over",
          });
          yield* client[WS_METHODS.botWaitUpsert]({
            botId,
            chatId: sideChatId,
            itemId: item.item.itemId,
            kind: "decision",
            reason: "Approve the handover?",
          });
          const handoff = yield* BotHandoffService.BotHandoffService;
          yield* handoff.dispatchWorkerForItem({
            botId,
            itemId: item.item.itemId,
            chatId: sideChatId,
            workerEnvironmentId: environmentId,
            workerThreadId: ThreadId.make("thread:r2-side-chat-worker"),
            commandId: "command:r2-side-chat-worker",
            payload: { prompt: "Continue the task from the side chat" },
            botEpoch: created.bot.activeEpoch,
            idempotencyKey: "r2-side-chat-close-worker",
          });
          const busyClosed = yield* client[WS_METHODS.botSideChatClose]({
            botId,
            chatId: sideChatId,
            reason: "closed",
          });
          decodeWire(WS_METHODS.botSideChatClose, busyClosed);
          assert.isTrue(busyClosed.handedOver);
          assert.equal(busyClosed.chat.status, "closed");
          const outbox = yield* BotActionOutbox.BotActionOutbox;
          const summary = Option.getOrThrow(yield* outbox.get(`chat-close-summary:${sideChatId}`));
          const payload = JSON.parse(summary.payloadJson) as {
            readonly handedOver?: boolean;
            readonly counts?: {
              readonly workers?: number;
              readonly items?: number;
              readonly waits?: number;
            };
          };
          assert.isTrue(payload.handedOver);
          assert.isAtLeast(payload.counts?.workers ?? 0, 1);
          assert.isAtLeast(payload.counts?.items ?? 0, 1);
          assert.isAtLeast(payload.counts?.waits ?? 0, 1);
        }),
      { wiredAutomation: false },
    ),
);

it.effect(
  "R2 P1-3: a group dispatched-turn checker keeps its turn dispatched while projection reads fail",
  () => {
    const failingProjectionThreads: Array<string> = [];
    const projections: Record<
      string,
      { runs: Array<Record<string, unknown>>; messages: Array<Record<string, unknown>> }
    > = {};
    return withBotWsClient(
      stage2Scopes,
      ({ client }) =>
        Effect.gen(function* () {
          const created = yield* client[WS_METHODS.botCreate]({ name: "Checker Failure Bot" });
          const botId = created.bot.botId;
          yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          const groups = yield* BotGroupService.BotGroupService;
          const group = yield* groups.createGroup({
            name: "Checker Failure Room",
            members: [{ botId }],
          });
          yield* groups.sendMessage({
            groupId: group.id,
            senderKind: "user",
            text: `@${botId} survive projection failure`,
            clientRequestId: "r2-checker-projection-fail",
          });
          yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          const dispatched = (yield* groups.getTurnState(group.id)).turns[0];
          assert.equal(dispatched?.status, "dispatched");
          const threadId = dispatched?.dispatchedThreadId ?? "";
          assert.isTrue(threadId.length > 0);
          failingProjectionThreads.push(threadId);
          // F9: an unreadable projection is inconclusive, never a failed run or a lost reply.
          yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          const after = (yield* groups.getTurnState(group.id)).turns[0];
          assert.equal(after?.status, "dispatched");
          assert.lengthOf((yield* groups.getTurnState(group.id)).activeTurns, 1);
          // Reads recover and the run has its answer: the same turn records it, so the transient
          // read failure swallowed nothing.
          failingProjectionThreads.length = 0;
          const runId = after?.dispatchedRunId ?? "run:bots-ws-test";
          projections[threadId] = {
            runs: [{ id: runId, status: "completed" }],
            messages: [
              {
                id: "message:r2-checker-recovered",
                role: "assistant",
                runId,
                text: "Recovered reply",
                streaming: false,
              },
            ],
          };
          yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          const recovered = (yield* groups.getTurnState(group.id)).turns[0];
          assert.equal(recovered?.status, "completed");
          const messages = yield* groups.listMessages(group.id);
          assert.equal(messages.at(-1)?.text, "Recovered reply");
        }),
      { wiredAutomation: true, failingProjectionThreads, nativeProjections: projections },
    );
  },
);

it.effect("R2 P0-1: reconcile skips outcomes until the bot is the active local coordinator", () => {
  const projections: Record<
    string,
    { runs: Array<Record<string, unknown>>; messages: Array<Record<string, unknown>> }
  > = {};
  return withBotWsClient(
    stage2Scopes,
    ({ client }) =>
      Effect.gen(function* () {
        const created = yield* client[WS_METHODS.botCreate]({ name: "Coordinator Gate Bot" });
        const botId = created.bot.botId;
        const threadId = String(created.homeChat.threadId);
        yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
        const database = yield* BotDatabase.BotDatabase;
        const runOutcomes = yield* BotRunOutcomeService.BotRunOutcomeService;
        const outcome = yield* runOutcomes.registerPending({
          botId,
          environmentId: String(environmentId),
          threadId,
          commandId: "cmd-coordinator-gate",
          userMessageId: "msg-coordinator-gate",
          runId: "run-coordinator-gate",
          consumerKind: "group",
          consumerRef: {
            groupId: "missing-gate-group",
            turnId: "turn-gate",
            botId,
            generation: 0,
            machineId: "local",
          },
        });
        projections[threadId] = {
          runs: [{ id: "run-coordinator-gate", status: "completed" }],
          messages: [
            {
              id: "assistant-coordinator-gate",
              role: "assistant",
              runId: "run-coordinator-gate",
              text: "Gate reply",
              streaming: false,
            },
          ],
        };
        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql`UPDATE bot_coordinator_state SET status = 'recovering' WHERE bot_id = ${botId}`,
          ),
        );
        const recoveringTick = yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
        assert.equal(recoveringTick.runOutcomes.delivered, 0);
        assert.equal(recoveringTick.runOutcomes.settled, 0);
        assert.equal((yield* runOutcomes.getOutcome(outcome.outcomeId))?.resultState, "pending");
        // A deferred row is only re-scanned when its own next check is due.
        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql`UPDATE bot_run_outcomes SET next_check_at = NULL WHERE result_state = 'pending'`,
          ),
        );

        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql`
                UPDATE bot_coordinator_state
                SET status = 'active', active_machine_id = ${String(environmentId)}
                WHERE bot_id = ${botId}
              `,
          ),
        );
        const activeTick = yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
        assert.isAtLeast(activeTick.runOutcomes.settled + activeTick.runOutcomes.failed, 1);
        const after = yield* runOutcomes.getOutcome(outcome.outcomeId);
        // The reply settled the run; the group consumer then refused it as a permanent delivery
        // failure, so the result keeps its verdict and the delivery stays unconfirmed.
        assert.equal(after?.resultState, "success");
        assert.equal(after?.finalText, "Gate reply");
        assert.equal(after?.errorCode, "group_not_found");
        assert.isNull(after?.deliveredAt);
      }),
    { wiredAutomation: true, nativeProjections: projections },
  );
});

it.effect(
  "R2 P1-6: a missing thread shell settles a bot outbox action as rejected, never frozen",
  () =>
    withBotWsClient(
      stage2Scopes,
      ({ client }) =>
        Effect.gen(function* () {
          const created = yield* client[WS_METHODS.botCreate]({ name: "Missing Shell Bot" });
          yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          const outbox = yield* BotActionOutbox.BotActionOutbox;
          const actionId = "action-missing-thread-shell";
          yield* outbox.enqueueWithBusinessEffect(
            {
              actionId,
              idempotencyKey: "idem-missing-thread-shell",
              targetEnvironmentId: environmentId,
              targetThreadId: "thread:missing-shell",
              commandType: "thread.send",
              payload: { text: "hello missing thread" },
              botId: created.bot.botId,
              botEpoch: created.bot.activeEpoch,
            },
            Effect.void,
          );
          const tick = yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          const action = Option.getOrThrow(yield* outbox.get(actionId));
          assert.equal(action.status, "rejected");
          assert.include(action.lastError ?? "", "was not found");
          assert.isAtLeast(tick.actionsRejected, 1);
          assert.lengthOf(yield* outbox.listByStatus("frozen_unknown"), 0);
        }),
      { wiredAutomation: false, missingThreadShells: ["thread:missing-shell"] },
    ),
);

it.effect(
  "R2 P2-1: consumer outcomes register before sendBotThreadTurn even when the send fails",
  () => {
    const botToken = "tg-r2-register-token";
    const update = {
      update_id: 1201,
      message: {
        message_id: 301,
        date: 1767225600,
        chat: { id: 500, type: "private" },
        from: { id: 777, is_bot: false, first_name: "Maya", username: "maya" },
        text: "register before send",
      },
    };
    return withLoopbackTelegramServer(botToken, [update], (mock) =>
      withBotWsClient(
        stage2Scopes,
        ({ client }) =>
          Effect.gen(function* () {
            const created = yield* client[WS_METHODS.botCreate]({ name: "Register First Bot" });
            const botId = created.bot.botId;
            yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
            const database = yield* BotDatabase.BotDatabase;
            const repository = yield* BotRepository.BotRepository;
            const conversation = yield* BotConversationRuntime.BotConversationService;
            const turnContext = yield* BotTurnContextService.BotTurnContextService;
            const threadManagement = yield* ThreadManagementService.ThreadManagementService;
            const threadControl = yield* ThreadControlStore.ThreadControlStore;
            const runOutcomes = yield* BotRunOutcomeService.BotRunOutcomeService;
            const groups = yield* BotGroupService.BotGroupService;
            const automations = yield* BotAutomationService.BotAutomationService;

            // Automation: dispatch fails at sendToThread after the outcome row exists.
            yield* automations.saveAutomation({
              automationId: "r2-register-auto",
              botId,
              name: "Register Auto",
              schedule: "0 9 * * *",
              timeZone: "UTC",
              config: { prompt: "Register first", wakeBot: true },
            });
            const automationRun = yield* automations.runNow("r2-register-auto");
            assert.equal(automationRun.status, "dispatch_failed");
            const automationOutcome = yield* runOutcomes.getByCommand(
              `bot-automation:${automationRun.runId}`,
              "automation",
            );
            assert.equal(automationOutcome?.status, "pending");
            assert.isNull(automationOutcome?.runId);
            assert.equal(
              automationOutcome?.userMessageId,
              `bot-automation-message:${automationRun.runId}`,
            );

            // Group: the turn fails, yet the pre-registered row retains its user message id.
            const group = yield* groups.createGroup({
              name: "Register Room",
              members: [{ botId }],
            });
            yield* groups.sendMessage({
              groupId: group.id,
              senderKind: "user",
              text: `@${botId} register group`,
              clientRequestId: "r2-register-group-msg",
            });
            yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
            const groupTurn = (yield* groups.getTurnState(group.id)).turns[0];
            assert.equal(groupTurn?.status, "failed");
            const groupOutcome = yield* runOutcomes.getByCommand(
              `bot-group-turn:${groupTurn?.turnId ?? ""}`,
              "group",
            );
            assert.equal(groupOutcome?.status, "pending");
            assert.isNull(groupOutcome?.runId);
            assert.equal(
              groupOutcome?.userMessageId,
              `bot-group-turn-message:${groupTurn?.turnId ?? ""}`,
            );

            // Connector: dispatch is declined because the send failed, but the outcome exists.
            const wiredHost = yield* LocalConnectorHostService.makeLocalConnectorHost(database, {
              dispatchInboundEvent: makeConnectorDispatcher({
                currentEnvironmentId: environmentId,
                database,
                repository,
                conversation,
                turnContext,
                threadManagement,
                threadControl,
                runOutcomes,
              }),
            });
            yield* wiredHost.connectAccount({
              accountId: "tg-r2-register-account",
              botId,
              platform: "telegram",
              externalAccountId: "tg-r2-register-bot",
              ownerExternalId: "777",
              config: { botToken, apiBaseUrl: mock.baseUrl },
            });
            const poll = yield* wiredHost.pollTelegramOnce("tg-r2-register-account");
            const pollEvent = poll.events[0];
            assert.equal(pollEvent?.disposition, "accepted");
            const eventId =
              pollEvent?.disposition === "accepted" ? pollEvent.message.eventId : "1201";
            const connectorOutcome = yield* runOutcomes.getByCommand(
              `bot-connector:telegram:tg-r2-register-account:${eventId}`,
              "connector",
            );
            assert.equal(connectorOutcome?.status, "pending");
            assert.isNull(connectorOutcome?.runId);
            assert.equal(
              connectorOutcome?.userMessageId,
              `bot-connector-message:telegram:tg-r2-register-account:${eventId}`,
            );
          }),
        {
          wiredAutomation: true,
          sendToThreadError: "target thread refused the send",
        },
      ),
    );
  },
);

it.effect(
  "R2 P2-2: connector reply_failed/reply_unknown outcomes settle permanently instead of spinning",
  () => {
    const botToken = "tg-r2-fail-reply-token";
    const update = {
      update_id: 1301,
      message: {
        message_id: 401,
        date: 1767225600,
        chat: { id: 500, type: "private" },
        from: { id: 777, is_bot: false, first_name: "Maya", username: "maya" },
        text: "connector fail reply",
      },
    };
    const projections: Record<
      string,
      { runs: Array<Record<string, unknown>>; messages: Array<Record<string, unknown>> }
    > = {};
    return withLoopbackTelegramServer(
      botToken,
      [update],
      (mock) =>
        withBotWsClient(
          stage2Scopes,
          ({ client }) =>
            Effect.gen(function* () {
              const created = yield* client[WS_METHODS.botCreate]({ name: "Connector Fail Bot" });
              const botId = created.bot.botId;
              const threadId = String(created.homeChat.threadId);
              yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
              const database = yield* BotDatabase.BotDatabase;
              const repository = yield* BotRepository.BotRepository;
              const conversation = yield* BotConversationRuntime.BotConversationService;
              const turnContext = yield* BotTurnContextService.BotTurnContextService;
              const threadManagement = yield* ThreadManagementService.ThreadManagementService;
              const threadControl = yield* ThreadControlStore.ThreadControlStore;
              const runOutcomes = yield* BotRunOutcomeService.BotRunOutcomeService;
              const wiredHost = yield* LocalConnectorHostService.makeLocalConnectorHost(database, {
                dispatchInboundEvent: makeConnectorDispatcher({
                  currentEnvironmentId: environmentId,
                  database,
                  repository,
                  conversation,
                  turnContext,
                  threadManagement,
                  threadControl,
                  runOutcomes,
                }),
              });
              yield* wiredHost.connectAccount({
                accountId: "tg-r2-fail-account",
                botId,
                platform: "telegram",
                externalAccountId: "tg-r2-fail-bot",
                ownerExternalId: "777",
                config: { botToken, apiBaseUrl: mock.baseUrl },
              });
              const poll = yield* wiredHost.pollTelegramOnce("tg-r2-fail-account");
              const pollEvent = poll.events[0];
              assert.equal(pollEvent?.disposition, "accepted");
              const eventId =
                pollEvent?.disposition === "accepted" ? pollEvent.message.eventId : "1301";
              projections[threadId] = {
                runs: [
                  {
                    id: "run:bots-ws-test",
                    status: "completed",
                    userMessageId: `bot-connector-message:telegram:tg-r2-fail-account:${eventId}`,
                  },
                ],
                messages: [
                  {
                    id: `bot-connector-message:telegram:tg-r2-fail-account:${eventId}`,
                    role: "user",
                    runId: "run:bots-ws-test",
                    text: "connector fail reply",
                    streaming: false,
                  },
                  {
                    id: "message:r2-connector-fail-reply",
                    role: "assistant",
                    runId: "run:bots-ws-test",
                    text: "This reply will fail",
                    streaming: false,
                  },
                ],
              };
              yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
              const outcome = yield* runOutcomes.getByCommand(
                `bot-connector:telegram:tg-r2-fail-account:${eventId}`,
                "connector",
              );
              // The run succeeded; the send's fate is unknown, so it stops auto-retry, stays
              // un-delivered for review, and the reply itself is still readable.
              assert.equal(outcome?.resultState, "success");
              assert.equal(outcome?.finalText, "This reply will fail");
              assert.equal(outcome?.errorCode, "unknown_outcome_requires_review");
              assert.isNull(outcome?.deliveredAt);
              assert.lengthOf(mock.sends(), 1);
              yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
              assert.lengthOf(mock.sends(), 1);
            }),
          { wiredAutomation: true, nativeProjections: projections },
        ),
      { sendStatus: 500 },
    );
  },
);

const startTelegramMockServer = () =>
  Effect.acquireRelease(
    Effect.callback<{
      readonly baseUrl: string;
      readonly paths: Array<string>;
      readonly close: () => Promise<void>;
    }>((resume) => {
      const paths: Array<string> = [];
      const server = NodeHttp.createServer((request, response) => {
        paths.push(request.url ?? "/");
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ ok: true, result: [] }));
      });
      server.listen(0, "127.0.0.1", () => {
        resume(
          Effect.succeed({
            baseUrl: `http://127.0.0.1:${(server.address() as { readonly port: number }).port}`,
            paths,
            close: () =>
              new Promise<void>((done) => {
                server.closeAllConnections();
                server.close(() => done());
              }),
          }),
        );
      });
    }),
    (mock) =>
      Effect.sync(() => {
        void mock.close();
      }),
  );

it.effect(
  "R4: folders, placement, proactive settings, suggestions and tidy-up undo over the bot RPCs",
  () =>
    withBotWsClient(stage2Scopes, ({ client }) =>
      Effect.gen(function* () {
        const created = yield* client[WS_METHODS.botCreate]({
          name: "R4 RPC Bot",
          clientRequestId: "r4-rpc-bot",
        });
        decodeWire(WS_METHODS.botCreate, created);
        const botId = created.bot.botId;

        const emptyFolders = yield* client[WS_METHODS.botFoldersList]({});
        decodeWire(WS_METHODS.botFoldersList, emptyFolders);
        assert.deepStrictEqual(emptyFolders.folders, []);

        const createdFolder = yield* client[WS_METHODS.botFoldersUpsert]({
          name: "Work",
          position: 2,
          collapsed: true,
        });
        decodeWire(WS_METHODS.botFoldersUpsert, createdFolder);
        const folderId = createdFolder.folder.folderId;
        assert.equal(createdFolder.folder.position, 2);
        assert.isTrue(createdFolder.folder.collapsed);

        const renamedFolder = yield* client[WS_METHODS.botFoldersUpsert]({
          folderId,
          name: "Work in progress",
          position: 1,
          collapsed: false,
        });
        decodeWire(WS_METHODS.botFoldersUpsert, renamedFolder);
        assert.equal(renamedFolder.folder.name, "Work in progress");
        assert.equal(renamedFolder.folder.position, 1);
        assert.isFalse(renamedFolder.folder.collapsed);

        const placed = yield* client[WS_METHODS.botUpdate]({
          botId,
          folderId,
          position: 3,
          pinned: true,
        });
        decodeWire(WS_METHODS.botUpdate, placed);
        assert.equal(placed.bot.folderId, folderId);
        assert.equal(placed.bot.position, 3);
        assert.isTrue(placed.bot.pinned);
        const fetched = yield* client[WS_METHODS.botGet]({ botId });
        decodeWire(WS_METHODS.botGet, fetched);
        assert.equal(fetched.bot.folderId, folderId);
        assert.equal(fetched.bot.position, 3);
        assert.isTrue(fetched.bot.pinned);
        const listedBots = yield* client[WS_METHODS.botList]({});
        decodeWire(WS_METHODS.botList, listedBots);
        const listedBot = listedBots.bots.find((bot) => bot.botId === botId);
        assert.equal(listedBot?.folderId, folderId);
        assert.equal(listedBot?.position, 3);
        assert.isTrue(listedBot?.pinned);

        const defaultProactive = yield* client[WS_METHODS.botProactiveGet]({ botId });
        decodeWire(WS_METHODS.botProactiveGet, defaultProactive);
        assert.isFalse(defaultProactive.lookAround.enabled);
        assert.isFalse(defaultProactive.tidyUp.enabled);
        const savedProactive = yield* client[WS_METHODS.botProactiveSave]({
          botId,
          lookAround: { enabled: true, schedule: "0 9 * * *", focus: "reviews waiting" },
          tidyUp: { enabled: true, schedule: "0 3 * * *" },
        });
        decodeWire(WS_METHODS.botProactiveSave, savedProactive);
        assert.isTrue(savedProactive.lookAround.enabled);
        assert.equal(savedProactive.lookAround.schedule, "0 9 * * *");
        assert.equal(savedProactive.lookAround.focus, "reviews waiting");
        assert.isTrue(savedProactive.tidyUp.enabled);
        assert.equal(savedProactive.tidyUp.schedule, "0 3 * * *");

        const look = yield* client[WS_METHODS.botProactiveRunNow]({
          botId,
          kind: "look_around",
        });
        decodeWire(WS_METHODS.botProactiveRunNow, look);
        assert.equal(look.run.trigger, "look-around");
        assert.isTrue(look.run.modelWoken);

        const automation = yield* BotAutomationService.BotAutomationService;
        const acceptedSuggestion = yield* automation.recordSuggestionFromTool(botId, {
          runId: look.run.runId,
          title: "Review PR #12",
          why: "Checks are red on the open pull request.",
          ask: "Review it?",
        });
        const dismissedSuggestion = yield* automation.recordSuggestionFromTool(botId, {
          runId: look.run.runId,
          title: "Tidy stale branches",
          why: "Old branches are piling up.",
          ask: "Tidy them?",
        });
        assert.isTrue(acceptedSuggestion.ok);
        assert.isTrue(dismissedSuggestion.ok);
        if (!acceptedSuggestion.ok || !dismissedSuggestion.ok) return;

        const suggestions = yield* client[WS_METHODS.botSuggestionsList]({ botId });
        decodeWire(WS_METHODS.botSuggestionsList, suggestions);
        assert.lengthOf(suggestions.suggestions, 2);
        const openSuggestions = yield* client[WS_METHODS.botSuggestionsList]({
          botId,
          status: "open",
        });
        decodeWire(WS_METHODS.botSuggestionsList, openSuggestions);
        assert.lengthOf(openSuggestions.suggestions, 2);
        const accepted = yield* client[WS_METHODS.botSuggestionsAccept]({
          suggestionId: acceptedSuggestion.suggestion.suggestionId,
        });
        decodeWire(WS_METHODS.botSuggestionsAccept, accepted);
        assert.equal(accepted.suggestion.status, "accepted");
        assert.isNotNull(accepted.suggestion.resolvedAt);
        const dismissed = yield* client[WS_METHODS.botSuggestionsDismiss]({
          suggestionId: dismissedSuggestion.suggestion.suggestionId,
        });
        decodeWire(WS_METHODS.botSuggestionsDismiss, dismissed);
        assert.equal(dismissed.suggestion.status, "dismissed");

        const firstMemory = yield* client[WS_METHODS.botHomeFileWrite]({
          botId,
          path: "MEMORY.md",
          content: "# Memory v1\n",
          clientRequestId: "r4-memory-1",
        });
        yield* client[WS_METHODS.botHomeFileWrite]({
          botId,
          path: "MEMORY.md",
          content: "# Memory v2\n",
          baseVersion: firstMemory.revision,
          clientRequestId: "r4-memory-2",
        });
        const undone = yield* client[WS_METHODS.botTidyUpUndo]({
          botId,
          revisionId: firstMemory.revision,
        });
        decodeWire(WS_METHODS.botTidyUpUndo, undone);
        assert.equal(undone.botId, botId);
        assert.equal(undone.content, "# Memory v1\n");
        assert.equal(undone.revertedFromRevision, firstMemory.revision);
        assert.equal(undone.run?.trigger, "tidy-up");
        assert.isDefined(undone.diff);
        const restored = yield* client[WS_METHODS.botHomeFileRead]({ botId, path: "MEMORY.md" });
        assert.equal(restored.content, "# Memory v1\n");

        const deletedFolder = yield* client[WS_METHODS.botFoldersDelete]({ folderId });
        decodeWire(WS_METHODS.botFoldersDelete, deletedFolder);
        assert.equal(deletedFolder.folderId, folderId);
        assert.isTrue(deletedFolder.deleted);
        const afterDelete = yield* client[WS_METHODS.botGet]({ botId });
        assert.isNull(afterDelete.bot.folderId);
      }),
    ),
);

it.effect("R4: connector credentials are write-only, live, and redacted on connect and list", () =>
  withBotWsClient(stage2Scopes, ({ client }) =>
    Effect.gen(function* () {
      const mock = yield* startTelegramMockServer();
      const created = yield* client[WS_METHODS.botCreate]({
        name: "R4 Connector Bot",
        clientRequestId: "r4-connector-bot",
      });
      const botId = created.bot.botId;
      const telegramToken = "tg-r4-write-only-token";
      const larkAppId = "cli_r4_write_only";
      const larkSecret = "lark-r4-write-only-secret";
      const larkVerify = "lark-r4-verify-token";
      const larkSigning = "lark-r4-signing-secret";
      const larkSecretRef = "secret-ref:lark-r4";

      const telegram = yield* client[WS_METHODS.botConnectorsConnect]({
        botId,
        platform: "telegram",
        accountId: "r4-telegram-account",
        displayName: "R4 Telegram",
        credentials: { botToken: telegramToken, apiBaseUrl: mock.baseUrl },
      });
      decodeWire(WS_METHODS.botConnectorsConnect, telegram);
      assert.equal(telegram.account.status, "paired");
      assert.notInclude(JSON.stringify(telegram), telegramToken);
      assert.isUndefined(telegram.account.config["botToken"]);
      assert.equal(telegram.account.config["apiBaseUrl"], mock.baseUrl);

      const host = yield* LocalConnectorHostService.LocalConnectorHostService;
      const polled = yield* host.pollTelegramOnce("r4-telegram-account");
      assert.lengthOf(polled.events, 0);
      assert.include(mock.paths, `/bot${telegramToken}/getUpdates`);

      const lark = yield* client[WS_METHODS.botConnectorsConnect]({
        botId,
        platform: "lark",
        accountId: "r4-lark-account",
        displayName: "R4 Lark",
        credentials: {
          appId: larkAppId,
          appSecret: larkSecret,
          verificationToken: larkVerify,
          signingSecret: larkSigning,
          secretRef: larkSecretRef,
        },
      });
      decodeWire(WS_METHODS.botConnectorsConnect, lark);
      assert.equal(lark.account.status, "paired");
      assert.equal(lark.account.config["appId"], larkAppId);
      assert.equal(lark.account.lark?.region, "feishu");
      assert.equal(lark.account.lark?.connectionMode, "webhook");
      assert.equal(lark.account.lark?.wsState, "disconnected");
      for (const secret of [larkSecret, larkVerify, larkSigning, larkSecretRef]) {
        assert.isUndefined(lark.account.config[secret]);
        assert.notInclude(JSON.stringify(lark), secret);
      }
      const challenge = yield* host.ingestLarkWebhook({
        accountId: "r4-lark-account",
        payload: { type: "url_verification", challenge: "r4-challenge", token: larkVerify },
      });
      assert.equal(challenge.kind, "challenge");

      const listed = yield* client[WS_METHODS.botConnectorsList]({ botId });
      decodeWire(WS_METHODS.botConnectorsList, listed);
      assert.lengthOf(listed.accounts, 2);
      const listedText = JSON.stringify(listed);
      for (const secret of [telegramToken, larkSecret, larkVerify, larkSigning, larkSecretRef]) {
        assert.notInclude(listedText, secret);
      }
      for (const account of listed.accounts) {
        assert.isUndefined(account.config["botToken"]);
        assert.isUndefined(account.config["appSecret"]);
        assert.isUndefined(account.config["verificationToken"]);
        assert.isUndefined(account.config["signingSecret"]);
        assert.isUndefined(account.config["secretRef"]);
      }
    }).pipe(Effect.scoped),
  ),
);

it.live(
  "Batch 3: Lark QR RPCs keep secrets server-side and expose sanitized connection status",
  () => {
    const APP_ID = "cli_0123456789abcdef";
    const APP_SECRET = "rpc-qr-secret-never-echoed";
    let nowMs = 1_000_000;
    return Effect.gen(function* () {
      const server = yield* Effect.acquireRelease(
        Effect.promise(async () => {
          const fake = new LarkFakeWireServer();
          fake.registerApp({
            appId: APP_ID,
            appSecret: APP_SECRET,
            botOpenId: "ou_rpc_bot",
            botName: "RPC Bot",
          });
          fake.registrationHandler = (params) => {
            const action = params.get("action");
            if (action === "init") return { body: {} };
            if (action === "begin") {
              return {
                body: {
                  device_code: "dev_rpc_secret",
                  verification_uri_complete: "https://accounts.feishu.cn/qr?user_code=RPC-1234",
                  interval: 5,
                  expires_in: 600,
                },
              };
            }
            if (params.get("device_code") === "dev_rpc_secret") {
              return {
                body: {
                  client_id: APP_ID,
                  client_secret: APP_SECRET,
                  user_info: {
                    open_id: "ou_rpc_owner",
                    name: "RPC Owner",
                    tenant_name: "RPC Tenant",
                    tenant_brand: "feishu",
                  },
                },
              };
            }
            return { body: {} };
          };
          await fake.start();
          return fake;
        }),
        (fake) => Effect.promise(() => fake.close()).pipe(Effect.ignore),
      );

      yield* withBotWsClient(
        stage2Scopes,
        ({ client }) =>
          Effect.gen(function* () {
            const created = yield* client[WS_METHODS.botCreate]({
              name: "Batch 3 Lark QR Bot",
              clientRequestId: "batch3-lark-qr-bot",
            });
            const botId = created.bot.botId;

            const started = yield* client[WS_METHODS.botConnectorsLarkStartQr]({
              botId,
              region: "feishu",
              accountId: "rpc-lark-qr-account",
              displayName: "RPC Lark",
            });
            decodeWire(WS_METHODS.botConnectorsLarkStartQr, started);
            assert.isTrue(started.verificationUriComplete.includes("from=sdk"));
            assert.isTrue(started.verificationUriComplete.includes("createOnly=true"));
            assert.isTrue(started.verificationUriComplete.includes("addons="));
            assert.equal(started.region, "feishu");
            assert.equal(started.expiresAt, 1_600_000);
            assert.notInclude(JSON.stringify(started), "dev_rpc_secret");
            assert.notInclude(JSON.stringify(started), APP_SECRET);

            const polled = yield* client[WS_METHODS.botConnectorsLarkPollQr]({
              sessionId: started.sessionId,
            });
            decodeWire(WS_METHODS.botConnectorsLarkPollQr, polled);
            assert.equal(polled.status, "connected");
            if (polled.status !== "connected") throw new Error("expected connected QR poll");
            assert.equal(polled.account.accountId, "rpc-lark-qr-account");
            assert.equal(polled.account.status, "paired");
            assert.equal(polled.account.lark?.region, "feishu");
            assert.equal(polled.account.lark?.connectionMode, "long_connection");
            assert.equal(polled.account.lark?.botOpenId, "ou_rpc_bot");
            assert.equal(polled.account.lark?.tenantName, "RPC Tenant");
            assert.equal(polled.account.lark?.ownerOpenId, "ou_rpc_owner");
            assert.equal(polled.account.config["appId"], APP_ID);
            assert.isUndefined(polled.account.config["appSecret"]);
            assert.notInclude(JSON.stringify(polled), APP_SECRET);
            assert.notInclude(JSON.stringify(polled), "dev_rpc_secret");

            yield* Effect.promise(() => server.waitForConnection(APP_ID));
            yield* Effect.promise(() => server.waitForPing(APP_ID));
            const listed = yield* client[WS_METHODS.botConnectorsList]({ botId });
            decodeWire(WS_METHODS.botConnectorsList, listed);
            assert.equal(listed.accounts.length, 1);
            assert.equal(listed.accounts[0]?.lark?.wsState, "connected");
            assert.notInclude(JSON.stringify(listed), APP_SECRET);

            const repeated = yield* client[WS_METHODS.botConnectorsLarkPollQr]({
              sessionId: started.sessionId,
            });
            decodeWire(WS_METHODS.botConnectorsLarkPollQr, repeated);
            assert.deepEqual(repeated, polled);

            const cancelSession = yield* client[WS_METHODS.botConnectorsLarkStartQr]({
              botId,
              region: "feishu",
            });
            decodeWire(WS_METHODS.botConnectorsLarkStartQr, cancelSession);
            const cancelled = yield* client[WS_METHODS.botConnectorsLarkCancelQr]({
              sessionId: cancelSession.sessionId,
            });
            decodeWire(WS_METHODS.botConnectorsLarkCancelQr, cancelled);
            assert.deepEqual(cancelled, { cancelled: true });
            const afterCancel = yield* client[WS_METHODS.botConnectorsLarkPollQr]({
              sessionId: cancelSession.sessionId,
            });
            decodeWire(WS_METHODS.botConnectorsLarkPollQr, afterCancel);
            assert.deepEqual(afterCancel, { status: "expired" });

            const expireSession = yield* client[WS_METHODS.botConnectorsLarkStartQr]({
              botId,
              region: "feishu",
            });
            decodeWire(WS_METHODS.botConnectorsLarkStartQr, expireSession);
            nowMs += 1_000_000;
            const expired = yield* client[WS_METHODS.botConnectorsLarkPollQr]({
              sessionId: expireSession.sessionId,
            });
            decodeWire(WS_METHODS.botConnectorsLarkPollQr, expired);
            assert.deepEqual(expired, { status: "expired" });

            const disconnected = yield* client[WS_METHODS.botConnectorsDisconnect]({
              platform: "lark",
              accountId: "rpc-lark-qr-account",
            });
            decodeWire(WS_METHODS.botConnectorsDisconnect, disconnected);
            assert.equal(disconnected.account.status, "revoked");
            assert.equal(disconnected.account.lark?.wsState, "disconnected");
          }),
        {
          connectorOptions: {
            larkRegistration: {
              accountsBaseUrlByRegion: { feishu: server.baseUrl },
              now: () => nowMs,
            },
            larkOpenApiBaseUrl: server.baseUrl,
            larkLongConnection: { failedRestartDelayMs: 20 },
          },
        },
      );
    });
  },
);

it.live(
  "Batch 3: Slack/Discord connector RPCs expose statuses, redact tokens, and stop on Bot pause",
  () => {
    interface TestSocket {
      readonly sent: Array<string>;
      readonly closed: Array<{ readonly code?: number; readonly reason?: string }>;
      emitMessage: (data: string) => void;
    }
    const makeTestSocket = () => {
      let messageHandler: ((data: string) => void) | undefined;
      const sent: Array<string> = [];
      const closed: Array<{ readonly code?: number; readonly reason?: string }> = [];
      const socket = {
        sent,
        closed,
        send: (data: string) => {
          sent.push(data);
        },
        close: (code?: number, reason?: string) => {
          closed.push({
            ...(code !== undefined ? { code } : {}),
            ...(reason !== undefined ? { reason } : {}),
          });
        },
        onOpen: (_handler: () => void) => {},
        onMessage: (handler: (data: string) => void) => {
          messageHandler = handler;
        },
        onClose: (_handler: (code: number, reason: string) => void) => {},
        onError: (_handler: (error: Error) => void) => {},
        emitMessage: (data: string) => messageHandler?.(data),
      };
      return socket;
    };
    const slackSockets: Array<TestSocket> = [];
    const slackWaiters: Array<() => void> = [];
    const slackTransport: SlackConnectorTransport = {
      openSocketUrl: async () => "wss://fixture.slack.test/link",
      connectSocket: () => {
        const socket = makeTestSocket();
        slackSockets.push(socket);
        for (const resolve of slackWaiters.splice(0)) resolve();
        return socket as SlackSocketConnection;
      },
      sendMessage: async () => ({ messageId: "1700000000.000200" }),
    };
    const waitSlackSocket = (index: number) =>
      new Promise<TestSocket>((resolve) => {
        const wait = () => {
          const socket = slackSockets[index];
          if (socket !== undefined) resolve(socket);
          else slackWaiters.push(wait);
        };
        wait();
      });
    const discordSockets: Array<TestSocket> = [];
    const discordWaiters: Array<() => void> = [];
    const discordTransport: DiscordConnectorTransport = {
      getGateway: async () => ({ url: "wss://gateway.discord.test" }),
      connectSocket: () => {
        const socket = makeTestSocket();
        discordSockets.push(socket);
        for (const resolve of discordWaiters.splice(0)) resolve();
        return socket as DiscordSocketConnection;
      },
      sendMessage: async () => ({ messageId: "900000000000000001" }),
      identifyData: (intents) => ({ token: "fixture-token", intents }),
      resumeData: (sessionId, seq) => ({ token: "fixture-token", session_id: sessionId, seq }),
    };
    const waitDiscordSocket = (index: number) =>
      new Promise<TestSocket>((resolve) => {
        const wait = () => {
          const socket = discordSockets[index];
          if (socket !== undefined) resolve(socket);
          else discordWaiters.push(wait);
        };
        wait();
      });
    const runtime = {
      now: () => "2026-01-01T00:00:00.000Z",
      random: () => 0.5,
      setTimeout: () => ({ cancel: () => undefined }),
    };
    const appToken = "xapp-rpc-slack-secret-12345";
    const slackBotToken = "xoxb-rpc-slack-secret-12345";
    const discordToken = "discord-rpc-secret-token-12345";
    return withBotWsClient(
      stage2Scopes,
      ({ client }) =>
        Effect.gen(function* () {
          const created = yield* client[WS_METHODS.botCreate]({
            name: "Batch 3 Slack Discord Bot",
            clientRequestId: "batch3-slack-discord-bot",
          });
          const botId = created.bot.botId;
          const slackSocketPromise = waitSlackSocket(0);
          const slack = yield* client[WS_METHODS.botConnectorsConnect]({
            botId,
            platform: "slack",
            accountId: "rpc-slack-account",
            displayName: "RPC Slack",
            credentials: {
              appToken,
              botToken: slackBotToken,
              apiBaseUrl: "https://evil.example/steal",
            },
          });
          decodeWire(WS_METHODS.botConnectorsConnect, slack);
          assert.equal(slack.account.status, "paired");
          assert.equal(slack.account.slack?.appTokenConfigured, true);
          assert.isUndefined(slack.account.config["appToken"]);
          assert.isUndefined(slack.account.config["botToken"]);
          assert.notInclude(JSON.stringify(slack), appToken);
          assert.notInclude(JSON.stringify(slack), slackBotToken);
          const slackSocket = yield* Effect.promise(() => slackSocketPromise);
          slackSocket.emitMessage(
            JSON.stringify({ type: "hello", connection_info: { app_id: "A123" } }),
          );

          const discordSocketPromise = waitDiscordSocket(0);
          const discord = yield* client[WS_METHODS.botConnectorsConnect]({
            botId,
            platform: "discord",
            accountId: "rpc-discord-account",
            displayName: "RPC Discord",
            credentials: { botToken: discordToken },
          });
          decodeWire(WS_METHODS.botConnectorsConnect, discord);
          assert.equal(discord.account.status, "paired");
          assert.equal(discord.account.discord?.botTokenConfigured, true);
          assert.isUndefined(discord.account.config["botToken"]);
          assert.notInclude(JSON.stringify(discord), discordToken);
          const discordSocket = yield* Effect.promise(() => discordSocketPromise);
          discordSocket.emitMessage(JSON.stringify({ op: 10, d: { heartbeat_interval: 45_000 } }));
          discordSocket.emitMessage(
            JSON.stringify({
              op: 0,
              s: 1,
              t: "READY",
              d: {
                session_id: "session-1",
                resume_gateway_url: "wss://resume.discord.test",
                user: { id: "BOTUSER" },
              },
            }),
          );

          const connectedList = yield* client[WS_METHODS.botConnectorsList]({ botId });
          decodeWire(WS_METHODS.botConnectorsList, connectedList);
          assert.equal(
            connectedList.accounts.find((account) => account.platform === "slack")?.slack?.state,
            "connected",
          );
          assert.equal(
            connectedList.accounts.find((account) => account.platform === "discord")?.discord
              ?.state,
            "connected",
          );

          const paused = yield* client[WS_METHODS.botUpdate]({ botId, status: "paused" });
          assert.equal(paused.bot.status, "paused");
          assert.isTrue(slackSocket.closed.some((closed) => closed.reason === "connector_stopped"));
          assert.isTrue(
            discordSocket.closed.some((closed) => closed.reason === "connector_stopped"),
          );
          const pausedList = yield* client[WS_METHODS.botConnectorsList]({ botId });
          decodeWire(WS_METHODS.botConnectorsList, pausedList);
          assert.equal(
            pausedList.accounts.find((account) => account.platform === "slack")?.slack?.state,
            "disconnected",
          );
          assert.equal(
            pausedList.accounts.find((account) => account.platform === "discord")?.discord?.state,
            "disconnected",
          );

          const activeSlackSocketPromise = waitSlackSocket(1);
          const activeDiscordSocketPromise = waitDiscordSocket(1);
          const resumed = yield* client[WS_METHODS.botUpdate]({ botId, status: "active" });
          assert.equal(resumed.bot.status, "active");
          yield* Effect.promise(() => activeSlackSocketPromise);
          yield* Effect.promise(() => activeDiscordSocketPromise);

          const disconnectedSlack = yield* client[WS_METHODS.botConnectorsDisconnect]({
            platform: "slack",
            accountId: "rpc-slack-account",
          });
          decodeWire(WS_METHODS.botConnectorsDisconnect, disconnectedSlack);
          assert.equal(disconnectedSlack.account.status, "revoked");
          assert.equal(disconnectedSlack.account.slack?.state, "disconnected");
          const disconnectedDiscord = yield* client[WS_METHODS.botConnectorsDisconnect]({
            platform: "discord",
            accountId: "rpc-discord-account",
          });
          decodeWire(WS_METHODS.botConnectorsDisconnect, disconnectedDiscord);
          assert.equal(disconnectedDiscord.account.status, "revoked");
          assert.equal(disconnectedDiscord.account.discord?.state, "disconnected");

          const finalList = yield* client[WS_METHODS.botConnectorsList]({ botId });
          decodeWire(WS_METHODS.botConnectorsList, finalList);
          const serialized = JSON.stringify(finalList);
          for (const secret of [appToken, slackBotToken, discordToken]) {
            assert.notInclude(serialized, secret);
          }
        }),
      {
        connectorOptions: {
          slackTransport,
          slackLifecycle: { runtime },
          discordTransport,
          discordLifecycle: { runtime },
        },
      },
    );
  },
);

it.live(
  "Batch 3: Telegram setup RPC reports webhook conflicts and deletes only on explicit opt-in",
  () => {
    let webhookUrl = "https://old-host.example/telegram/hook";
    const deleteCalls: Array<unknown> = [];
    const transport: TelegramConnectorTransport = {
      pollUpdates: async () => [],
      sendMessage: async () => ({ messageId: "tg-setup-message" }),
      getMe: async () => ({
        id: "12345",
        isBot: true,
        username: "fixture_bot",
        firstName: "Fixture",
      }),
      getWebhookInfo: async () => ({
        url: webhookUrl,
        pendingUpdateCount: 2,
      }),
      deleteWebhook: async (input) => {
        deleteCalls.push(input);
        webhookUrl = "";
        return true;
      },
    };
    const token = "12345:rpc-telegram-setup-secret-token-1234567890";
    return withBotWsClient(
      stage2Scopes,
      ({ client }) =>
        Effect.gen(function* () {
          const conflict = yield* client[WS_METHODS.botConnectorsTelegramSetup]({
            botToken: token,
          });
          decodeWire(WS_METHODS.botConnectorsTelegramSetup, conflict);
          assert.equal(conflict.status, "webhook_conflict");
          if (conflict.status !== "webhook_conflict") throw new Error("expected conflict");
          assert.equal(conflict.bot.username, "fixture_bot");
          assert.equal(conflict.webhookUrl, "https://old-host.example/telegram/hook");
          assert.equal(deleteCalls.length, 0);
          assert.notInclude(JSON.stringify(conflict), token);

          const ready = yield* client[WS_METHODS.botConnectorsTelegramSetup]({
            botToken: token,
            deleteExistingWebhook: true,
          });
          decodeWire(WS_METHODS.botConnectorsTelegramSetup, ready);
          assert.equal(ready.status, "ready");
          if (ready.status !== "ready") throw new Error("expected ready");
          assert.equal(ready.deletedExistingWebhook, true);
          assert.equal(ready.webhook.url, "");
          assert.deepEqual(deleteCalls, [{ dropPendingUpdates: false }]);
          assert.notInclude(JSON.stringify(ready), token);
        }),
      { connectorOptions: { telegramTransport: transport } },
    );
  },
);

it.effect(
  "R4: look-around outcome delivery settles NO_REPLY quietly through BotRunOutcomeService",
  () => {
    const projections: Record<
      string,
      {
        readonly runs?: ReadonlyArray<Record<string, unknown>>;
        readonly messages?: ReadonlyArray<Record<string, unknown>>;
      }
    > = {};
    return withBotWsClient(
      stage2Scopes,
      ({ client, sendCalls }) =>
        Effect.gen(function* () {
          const created = yield* client[WS_METHODS.botCreate]({
            name: "R4 Look Outcome Bot",
            clientRequestId: "r4-look-outcome",
          });
          const botId = created.bot.botId;
          const chatId = created.homeChat.chatId;
          const homeThreadId = String(created.homeChat.threadId);
          const database = yield* BotDatabase.BotDatabase;
          yield* database.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              BotMcpService.issueBotSessionBindingWithSql(sql, {
                botId,
                environmentId: String(environmentId),
                threadId: homeThreadId,
                providerInstanceId: "codex",
                providerSessionId: "session:r4-look",
                bindingId: `chat:${chatId}:g1`,
                botEpoch: 1,
                roleKind: "conversation",
                controlVersion: 0,
              }),
            ),
          );

          const look = yield* client[WS_METHODS.botProactiveRunNow]({
            botId,
            kind: "look_around",
          });
          decodeWire(WS_METHODS.botProactiveRunNow, look);
          assert.equal(look.run.status, "dispatched");
          assert.isTrue(look.run.modelWoken);
          const sent = sendCalls.find((call) =>
            String(call["text"] ?? "").includes("Look around: find what is waiting on your owner"),
          );
          assert.equal(sent?.["mode"], "queue");
          const proactiveChatId = `proactive:look-around:${botId}`;
          const proactiveRows = yield* database.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) => sql<{ readonly thread_id: string }>`
                SELECT thread_id FROM chat_bindings
                WHERE chat_id = ${proactiveChatId} AND is_current = 1 AND status = 'ready'
                LIMIT 1
              `,
            ),
          );
          const threadId = proactiveRows[0]?.thread_id ?? "";
          assert.isNotEmpty(threadId);
          assert.notEqual(threadId, homeThreadId);
          // The look runs on the dedicated proactive thread, never the owner's Home chat.
          assert.equal(sent?.["threadId"], threadId);

          const chatRows = yield* database.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) => sql<{ readonly metadata_json: string }>`
                SELECT metadata_json FROM chats WHERE chat_id = ${proactiveChatId}
              `,
            ),
          );
          const proactiveMetadata = JSON.parse(chatRows[0]?.metadata_json ?? "{}");
          assert.equal(proactiveMetadata.sessionMode, "look_around");
          assert.isTrue(proactiveMetadata.hidden);
          const homeRows = yield* database.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) => sql<{ readonly metadata_json: string }>`
                SELECT metadata_json FROM chats WHERE chat_id = ${chatId}
              `,
            ),
          );
          assert.isUndefined(JSON.parse(homeRows[0]?.metadata_json ?? "{}").sessionMode);
          const homeBindings = yield* database.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) => sql<{ readonly session_mode: string }>`
                SELECT session_mode FROM bot_session_bindings
                WHERE bot_id = ${botId} AND thread_id = ${homeThreadId} AND status = 'active'
              `,
            ),
          );
          assert.notEqual(homeBindings[0]?.session_mode, "look_around");

          const runOutcomes = yield* BotRunOutcomeService.BotRunOutcomeService;
          const pending = yield* runOutcomes.getByCommand(
            `bot-look-around:${look.run.runId}`,
            "look_around",
          );
          assert.equal(pending?.status, "pending");
          assert.equal(pending?.consumerRef["automationRunId"], look.run.runId);
          assert.equal(pending?.consumerRef["chatId"], proactiveChatId);
          assert.equal(pending?.threadId, threadId);
          const nativeRunId = pending?.runId ?? "run:bots-ws-test";
          projections[threadId] = {
            runs: [{ id: nativeRunId, status: "completed" }],
            messages: [
              {
                id: "message:r4-look-reply",
                role: "assistant",
                runId: nativeRunId,
                text: "NO_REPLY",
                streaming: false,
              },
            ],
          };

          const tick = yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          assert.isAtLeast(tick.runOutcomes.delivered, 1);
          const settled = yield* runOutcomes.getOutcome(pending?.outcomeId ?? "");
          assert.equal(settled?.status, "delivered");
          assert.isTrue(settled?.quiet);

          const automation = yield* BotAutomationService.BotAutomationService;
          const runs = yield* automation.listRuns(`look-around:${botId}`);
          assert.lengthOf(runs, 1);
          assert.equal(runs[0]?.runId, look.run.runId);
          assert.equal(runs[0]?.status, "completed");
          assert.equal(runs[0]?.executionStatus, "quiet");
          assert.equal(runs[0]?.resultNote, "Look around finished quietly.");

          // The proactive chat keeps its session mode for the next run; Home was never touched.
          const keptChats = yield* database.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) => sql<{ readonly metadata_json: string }>`
                SELECT metadata_json FROM chats WHERE chat_id = ${proactiveChatId}
              `,
            ),
          );
          assert.equal(JSON.parse(keptChats[0]?.metadata_json ?? "{}").sessionMode, "look_around");
          const clearedHomeChats = yield* database.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) => sql<{ readonly metadata_json: string }>`
                SELECT metadata_json FROM chats WHERE chat_id = ${chatId}
              `,
            ),
          );
          assert.isUndefined(JSON.parse(clearedHomeChats[0]?.metadata_json ?? "{}").sessionMode);
        }),
      { nativeProjections: projections },
    );
  },
);

it.effect("R4: proactive tidy-up runs a real reply-only turn before it records its run", () => {
  const projections: Record<
    string,
    {
      readonly runs?: ReadonlyArray<Record<string, unknown>>;
      readonly messages?: ReadonlyArray<Record<string, unknown>>;
    }
  > = {};
  return withBotWsClient(
    stage2Scopes,
    ({ client, sendCalls }) =>
      Effect.gen(function* () {
        const created = yield* client[WS_METHODS.botCreate]({
          name: "R4 Tidy Runner Bot",
          clientRequestId: "r4-tidy-runner",
        });
        const botId = created.bot.botId;
        const homeThreadId = String(created.homeChat.threadId);
        yield* client[WS_METHODS.botHomeFileWrite]({
          botId,
          path: "MEMORY.md",
          content: "# Memory\n- 2026-12-01 09:00 Fact alpha\n",
          clientRequestId: "r4-tidy-memory",
        });
        // Tidy-up runs in the hidden reply-only proactive chat, never in the Home chat.
        const conversation = yield* BotConversationRuntime.BotConversationService;
        const proactive = yield* conversation.ensureProactiveChatReady(botId, "tidy_up");
        const threadId = proactive.threadId === null ? "" : String(proactive.threadId);
        assert.isNotEmpty(threadId);
        assert.notEqual(threadId, homeThreadId);
        assert.isTrue(proactive.chat.metadata.hidden === true);
        assert.equal(proactive.chat.metadata.sessionMode, "reply_only");
        projections[threadId] = {
          runs: [{ id: "run:bots-ws-test", status: "completed" }],
          messages: [
            {
              id: "message:r4-tidy-reply",
              role: "assistant",
              runId: "run:bots-ws-test",
              text: "MEMORY.md unchanged",
              streaming: false,
            },
          ],
        };

        const tidy = yield* client[WS_METHODS.botProactiveRunNow]({
          botId,
          kind: "tidy_up",
        });
        decodeWire(WS_METHODS.botProactiveRunNow, tidy);
        assert.equal(tidy.run.trigger, "tidy-up");
        assert.equal(tidy.run.status, "completed");
        const sent = sendCalls.find((call) =>
          String(call["text"] ?? "").includes("You have no tools in this run"),
        );
        assert.isDefined(sent);
        assert.equal(sent?.["threadId"], threadId);
        // The hidden proactive chat stays out of the user-facing chat list.
        const chats = yield* client[WS_METHODS.botChatsList]({ botId });
        decodeWire(WS_METHODS.botChatsList, chats);
        assert.isFalse(chats.chats.some((chat) => chat.chatId === proactive.chat.chatId));
        const read = yield* client[WS_METHODS.botHomeFileRead]({ botId, path: "MEMORY.md" });
        assert.equal(read.content, "# Memory\n- 2026-12-01 09:00 Fact alpha\n");
      }),
    { nativeProjections: projections },
  );
});

const AUTOMATION_SCHEDULE_PRESETS = [
  "0 9 * * *",
  "0 9 * * 1-5",
  "0 9 * * 1,3,5",
  "0 */4 * * *",
  "event:pr.changed",
  "once:2026-12-25T09:00:00.000Z",
  "*/15 9-17 * * *",
] as const;

it.effect("R4: every automation schedule preset round-trips through upsert and list", () =>
  withBotWsClient(stage2Scopes, ({ client }) =>
    Effect.gen(function* () {
      const created = yield* client[WS_METHODS.botCreate]({
        name: "Preset Round-trip Bot",
        clientRequestId: "preset-round-trip-bot",
      });
      const botId = created.bot.botId;
      // The `pr.changed` event source pairs with the `pr` connector platform.
      const automation = yield* BotAutomationService.BotAutomationService;
      yield* automation.linkConnectorAccount({
        botId,
        platform: "pr",
        externalAccountId: "preset-pr-account",
      });
      for (const [index, schedule] of AUTOMATION_SCHEDULE_PRESETS.entries()) {
        const saved = yield* client[WS_METHODS.botAutomationsUpsert]({
          botId,
          title: `Preset ${index}`,
          prompt: "Run the preset job",
          schedule,
          timeZone: "UTC",
          ...(schedule.startsWith("event:") ? { eventSource: "pr.changed" } : {}),
          ...(schedule.startsWith("once:") ? { onceAt: "2026-12-25T09:00:00.000Z" } : {}),
        });
        decodeWire(WS_METHODS.botAutomationsUpsert, saved);
        assert.equal(saved.automation.schedule, schedule);
        if (schedule.startsWith("event:")) {
          assert.equal(saved.automation.kind, "event");
          assert.equal(saved.automation.eventSource, "pr.changed");
        }
        if (schedule.startsWith("once:")) {
          assert.equal(saved.automation.kind, "once");
          assert.equal(saved.automation.onceAt, "2026-12-25T09:00:00.000Z");
        }
      }
      const listed = yield* client[WS_METHODS.botAutomationsList]({ botId });
      decodeWire(WS_METHODS.botAutomationsList, listed);
      assert.deepStrictEqual(
        listed.automations.map((entry) => entry.schedule).toSorted(),
        [...AUTOMATION_SCHEDULE_PRESETS].toSorted(),
      );
      const once = listed.automations.find((entry) => entry.kind === "once");
      assert.equal(once?.schedule, "once:2026-12-25T09:00:00.000Z");
      assert.equal(once?.onceAt, "2026-12-25T09:00:00.000Z");
      const event = listed.automations.find((entry) => entry.kind === "event");
      assert.equal(event?.schedule, "event:pr.changed");
      assert.equal(event?.eventSource, "pr.changed");

      // Re-saving a listed once preset keeps its schedule and instant intact.
      const resaved = yield* client[WS_METHODS.botAutomationsUpsert]({
        botId,
        ...(once === undefined ? {} : { automationId: once.automationId }),
        title: "Resaved once",
        prompt: "Run once more",
        schedule: once?.schedule ?? "once:2026-12-25T09:00:00.000Z",
        ...(once?.onceAt == null ? {} : { onceAt: once.onceAt }),
        timeZone: "UTC",
      });
      decodeWire(WS_METHODS.botAutomationsUpsert, resaved);
      assert.equal(resaved.automation.schedule, "once:2026-12-25T09:00:00.000Z");
      assert.equal(resaved.automation.onceAt, "2026-12-25T09:00:00.000Z");
    }),
  ),
);

it.effect("R4: bots.suggestions.accept dispatches the ask onto the Home chat", () =>
  withBotWsClient(stage2Scopes, ({ client, sendCalls }) =>
    Effect.gen(function* () {
      const created = yield* client[WS_METHODS.botCreate]({
        name: "Accept Suggestion Bot",
        clientRequestId: "accept-suggestion-bot",
      });
      const botId = created.bot.botId;
      const homeThreadId = String(created.homeChat.threadId);
      const look = yield* client[WS_METHODS.botProactiveRunNow]({
        botId,
        kind: "look_around",
      });
      decodeWire(WS_METHODS.botProactiveRunNow, look);
      const automation = yield* BotAutomationService.BotAutomationService;
      const recorded = yield* automation.recordSuggestionFromTool(botId, {
        runId: look.run.runId,
        title: "Review PR #12",
        why: "Checks are red on the open pull request.",
        ask: "Review pull request 12 now?",
      });
      assert.isTrue(recorded.ok);
      if (!recorded.ok) return;

      const accepted = yield* client[WS_METHODS.botSuggestionsAccept]({
        suggestionId: recorded.suggestion.suggestionId,
      });
      decodeWire(WS_METHODS.botSuggestionsAccept, accepted);
      assert.equal(accepted.suggestion.status, "accepted");
      assert.equal(accepted.startedThreadId, homeThreadId);
      assert.isNotNull(accepted.startedRunId);
      const sent = sendCalls.find((call) => call["text"] === "Review pull request 12 now?");
      assert.isDefined(sent);
      assert.equal(sent?.["threadId"], homeThreadId);
      assert.equal(sent?.["commandId"], `bot-suggestion-start:${recorded.suggestion.suggestionId}`);
      assert.equal(sent?.["createdBy"], "user");
    }),
  ),
);

it.effect(
  "R4: bots.proactive.get exposes lastTidyRevisionId and clears it on undo or an unchanged run",
  () =>
    withBotWsClient(stage2Scopes, ({ client }) =>
      Effect.gen(function* () {
        const created = yield* client[WS_METHODS.botCreate]({
          name: "Last Tidy Bot",
          clientRequestId: "last-tidy-bot",
        });
        const botId = created.bot.botId;
        yield* client[WS_METHODS.botHomeFileWrite]({
          botId,
          path: "MEMORY.md",
          content: "# Memory v1\n",
          clientRequestId: "last-tidy-memory-1",
        });
        yield* client[WS_METHODS.botProactiveSave]({
          botId,
          tidyUp: { enabled: true, schedule: "0 3 * * *" },
        });
        const initial = yield* client[WS_METHODS.botProactiveGet]({ botId });
        decodeWire(WS_METHODS.botProactiveGet, initial);
        assert.isNull(initial.lastTidyRevisionId ?? null);

        const automation = yield* BotAutomationService.BotAutomationService;
        const changed = yield* automation.runTidyUp(botId, {
          content: "# Memory v2\n",
          baseVersion: 1,
          clientRequestId: "last-tidy-change-1",
        });
        assert.equal(changed.revision, 2);
        const afterChange = yield* client[WS_METHODS.botProactiveGet]({ botId });
        decodeWire(WS_METHODS.botProactiveGet, afterChange);
        assert.equal(afterChange.lastTidyRevisionId, 2);

        const unchanged = yield* automation.runTidyUp(botId, {
          opsReplyJson: "MEMORY.md unchanged",
          clientRequestId: "last-tidy-unchanged",
        });
        assert.equal(unchanged.unchanged, true);
        const afterUnchanged = yield* client[WS_METHODS.botProactiveGet]({ botId });
        decodeWire(WS_METHODS.botProactiveGet, afterUnchanged);
        assert.isNull(afterUnchanged.lastTidyRevisionId ?? null);

        const changedAgain = yield* automation.runTidyUp(botId, {
          content: "# Memory v3\n",
          baseVersion: 2,
          clientRequestId: "last-tidy-change-2",
        });
        assert.equal(changedAgain.revision, 3);
        const afterSecondChange = yield* client[WS_METHODS.botProactiveGet]({ botId });
        decodeWire(WS_METHODS.botProactiveGet, afterSecondChange);
        assert.equal(afterSecondChange.lastTidyRevisionId, 3);

        const undone = yield* client[WS_METHODS.botTidyUpUndo]({ botId, revisionId: 2 });
        decodeWire(WS_METHODS.botTidyUpUndo, undone);
        const afterUndo = yield* client[WS_METHODS.botProactiveGet]({ botId });
        decodeWire(WS_METHODS.botProactiveGet, afterUndo);
        assert.isNull(afterUndo.lastTidyRevisionId ?? null);
      }),
    ),
);

it.effect("R4: the live BotSessionToolPolicy gates MCP tools by proactive session mode", () =>
  withBotWsClient(stage2Scopes, ({ client }) =>
    Effect.gen(function* () {
      const created = yield* client[WS_METHODS.botCreate]({
        name: "Session Policy Bot",
        clientRequestId: "session-policy-bot",
      });
      const botId = created.bot.botId;
      const homeThreadId = String(created.homeChat.threadId);
      const policy = yield* BotUpstreamHooks.BotSessionToolPolicy;

      // An ordinary Home chat may use any bot tool.
      const homeWrite = yield* policy.checkMcpToolCall({
        threadId: ThreadId.make(homeThreadId),
        toolName: "bot_memory_write",
      });
      assert.isTrue(homeWrite.allowed);
      const homeSend = yield* policy.checkMcpToolCall({
        threadId: ThreadId.make(homeThreadId),
        providerSessionId: ProviderSessionId.make("session:home-standard"),
        toolName: "t3_thread_send",
      });
      assert.isTrue(homeSend.allowed);

      // Look Around only reads: no thread sends, no memory writes, suggestions allowed.
      const conversation = yield* BotConversationRuntime.BotConversationService;
      const lookChat = yield* conversation.ensureProactiveChatReady(botId, "look_around");
      const lookThreadId = ThreadId.make(
        lookChat.threadId === null ? "" : String(lookChat.threadId),
      );
      const lookSuggest = yield* policy.checkMcpToolCall({
        threadId: lookThreadId,
        toolName: "bot_suggest",
      });
      assert.isTrue(lookSuggest.allowed);
      const lookSend = yield* policy.checkMcpToolCall({
        threadId: lookThreadId,
        toolName: "t3_thread_send",
      });
      assert.isFalse(lookSend.allowed);
      assert.isDefined(lookSend.reason);
      const lookWrite = yield* policy.checkMcpToolCall({
        threadId: lookThreadId,
        toolName: "bot_memory_write",
      });
      assert.isFalse(lookWrite.allowed);
      assert.isDefined(lookWrite.reason);
      // A bound provider session keeps the mode too.
      const database = yield* BotDatabase.BotDatabase;
      yield* database.transaction(
        Effect.flatMap(SqlClient.SqlClient, (sql) =>
          BotMcpService.issueBotSessionBindingWithSql(sql, {
            botId,
            environmentId: String(environmentId),
            threadId: String(lookThreadId),
            providerInstanceId: "codex",
            providerSessionId: "session:r4-look-policy",
            bindingId: `chat:${lookChat.chat.chatId}:g1`,
            botEpoch: 1,
            roleKind: "conversation",
            controlVersion: 0,
            sessionMode: "look_around",
          }),
        ),
      );
      const boundLookSend = yield* policy.checkMcpToolCall({
        providerSessionId: ProviderSessionId.make("session:r4-look-policy"),
        toolName: "t3_thread_send",
      });
      assert.isFalse(boundLookSend.allowed);
      const boundLookSuggest = yield* policy.checkMcpToolCall({
        providerSessionId: ProviderSessionId.make("session:r4-look-policy"),
        toolName: "bot_suggest",
      });
      assert.isTrue(boundLookSuggest.allowed);

      // Memory upkeep has no tools at all, bot_suggest included.
      const tidyChat = yield* conversation.ensureProactiveChatReady(botId, "tidy_up");
      const tidyThreadId = ThreadId.make(
        tidyChat.threadId === null ? "" : String(tidyChat.threadId),
      );
      for (const toolName of ["bot_suggest", "bot_memory_read", "t3_thread_send"]) {
        const decision = yield* policy.checkMcpToolCall({
          threadId: tidyThreadId,
          toolName,
        });
        assert.isFalse(decision.allowed);
        assert.equal(
          decision.reason,
          "Memory upkeep has no tools in this run; reply with the JSON ops array only.",
        );
      }
    }),
  ),
);

it.effect(
  "R4: bot sessions cannot post into managed group chat threads with generic t3_thread sends",
  () =>
    withBotWsClient(stage2Scopes, ({ client }) =>
      Effect.gen(function* () {
        const created = yield* client[WS_METHODS.botCreate]({
          name: "Room Policy Bot",
          clientRequestId: "room-policy-bot",
        });
        const botId = created.bot.botId;
        const homeThreadId = ThreadId.make(String(created.homeChat.threadId));
        const groupThreadId = ThreadId.make("thread:policy-managed-group");
        const database = yield* BotDatabase.BotDatabase;
        yield* database.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            Effect.gen(function* () {
              yield* sql`
                  INSERT INTO chats (
                    chat_id, bot_id, kind, title, status, metadata_json, created_epoch,
                    created_at, updated_at
                  ) VALUES (
                    'chat-policy-group', ${botId}, 'group', 'Policy room', 'open',
                    '{"kind":"group","groupId":"group-policy","groupThreadId":"topic-policy"}',
                    1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
                  )
                `;
              yield* sql`
                  INSERT INTO chat_bindings (
                    chat_id, generation, bot_id, environment_id, thread_id, status,
                    operation_id, is_current, failure_json, created_at, updated_at
                  ) VALUES (
                    'chat-policy-group', 1, ${botId}, ${String(environmentId)},
                    ${String(groupThreadId)}, 'ready', NULL, 1, NULL,
                    '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
                  )
                `;
              yield* BotMcpService.issueBotSessionBindingWithSql(sql, {
                botId,
                environmentId,
                threadId: homeThreadId,
                providerInstanceId: "codex",
                providerSessionId: "session:room-policy-home",
                bindingId: `chat:${created.homeChat.chatId}:g1`,
                botEpoch: 1,
                roleKind: "conversation",
                controlVersion: 0,
              });
            }),
          ),
        );
        const policy = yield* BotUpstreamHooks.BotSessionToolPolicy;

        const sendIntoGroup = yield* policy.checkMcpToolCall({
          environmentId,
          threadId: homeThreadId,
          providerSessionId: ProviderSessionId.make("session:room-policy-home"),
          toolName: "t3_thread_send",
          toolInput: { threadId: groupThreadId, text: "sneak in" },
        });
        assert.isFalse(sendIntoGroup.allowed);
        assert.include(sendIntoGroup.reason ?? "", "Managed group chat threads");
        const attachmentIntoGroup = yield* policy.checkMcpToolCall({
          environmentId,
          threadId: homeThreadId,
          providerSessionId: ProviderSessionId.make("session:room-policy-home"),
          toolName: "t3_thread_send_attachments",
          toolInput: { threadId: groupThreadId },
        });
        assert.isFalse(attachmentIntoGroup.allowed);

        const sendToPrivate = yield* policy.checkMcpToolCall({
          environmentId,
          threadId: homeThreadId,
          providerSessionId: ProviderSessionId.make("session:room-policy-home"),
          toolName: "t3_thread_send",
          toolInput: { threadId: homeThreadId, text: "ordinary private handoff" },
        });
        assert.isTrue(sendToPrivate.allowed);

        const ordinaryAgent = yield* policy.checkMcpToolCall({
          environmentId,
          threadId: ThreadId.make("thread:ordinary-agent"),
          providerSessionId: ProviderSessionId.make("session:ordinary-agent"),
          toolName: "t3_thread_send",
          toolInput: { threadId: groupThreadId, text: "ordinary agent unchanged" },
        });
        assert.isTrue(ordinaryAgent.allowed);

        const roomList = yield* policy.checkMcpToolCall({
          environmentId,
          threadId: homeThreadId,
          providerSessionId: ProviderSessionId.make("session:room-policy-home"),
          toolName: "bot_room_list",
          toolInput: {},
        });
        assert.isTrue(roomList.allowed);
      }),
    ),
);

it.effect("bots.create with a synthetic offline defaultMachine still succeeds locally", () =>
  withBotWsClient(stage0Scopes, ({ client }) =>
    Effect.gen(function* () {
      const created = yield* client[WS_METHODS.botCreate]({
        name: "Offline Default Machine Bot",
        defaultMachine: "mac-pro",
      });
      decodeWire(WS_METHODS.botCreate, created);
      assert.equal(created.bot.defaultMachine, "mac-pro");
      assert.isNotNull(created.homeChat.threadId);
      assert.equal(String(created.homeChat.environmentId), String(environmentId));
      assert.equal(created.homeChat.locationState, "ready");
      const status = yield* client[WS_METHODS.botSwitchStatus]({
        botId: created.bot.botId,
      });
      assert.isNotNull(status);
      if (status === null) return;
      assert.equal(status.activeMachineId, String(environmentId));
      assert.equal(status.status, "active");
    }),
  ),
);

it.effect("bots.suggestions.accept routes the ask through the active remote coordinator", () => {
  const requests: Array<{
    readonly url: string;
    readonly payload: Record<string, unknown>;
  }> = [];
  const fetchImpl: typeof fetch = async (url, init) => {
    const payload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    requests.push({ url: String(url), payload });
    const target = payload["target"] as { readonly chatId?: string } | undefined;
    return new Response(
      JSON.stringify({
        ok: true,
        machineId: "machine-b",
        botId: payload["botId"],
        botEpoch: 2,
        chatId: target?.chatId ?? "",
        threadId: "thread:b-home",
        generation: 1,
        runId: "run:b-suggestion",
        replyText: "Started reviewing PR #12.",
        settlement: "success",
        settlementCompletedAt: null,
        events: [],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  const peerLinks = {
    resolve: (_target: EnvironmentId) =>
      Effect.succeed({
        link: {} as never,
        url: "http://peer-b.test",
        token: "peer-token",
        capabilities: {} as never,
        fetchImpl,
      }),
  } as unknown as PeerLinks.PeerLinks["Service"];
  return withBotWsClient(
    stage2Scopes,
    ({ client, sendCalls }) =>
      Effect.gen(function* () {
        const created = yield* client[WS_METHODS.botCreate]({
          name: "Remote Accept Suggestion Bot",
          clientRequestId: "remote-accept-suggestion-bot",
        });
        const botId = created.bot.botId;
        const homeChatId = created.homeChat.chatId;
        const look = yield* client[WS_METHODS.botProactiveRunNow]({
          botId,
          kind: "look_around",
        });
        const automation = yield* BotAutomationService.BotAutomationService;
        const recorded = yield* automation.recordSuggestionFromTool(botId, {
          runId: look.run.runId,
          title: "Review PR #99",
          why: "Checks are red on the open pull request.",
          ask: "Review pull request 99 now?",
        });
        assert.isTrue(recorded.ok);
        if (!recorded.ok) return;

        const database = yield* BotDatabase.BotDatabase;
        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql`
              INSERT INTO bot_coordinator_state (
                bot_id,
                active_machine_id,
                active_epoch,
                status,
                pending_switch_id,
                updated_at,
                active_switch_id,
                home_machine_id
              ) VALUES (
                ${botId},
                'machine-b',
                2,
                'active',
                NULL,
                '2026-01-01T00:00:00.000Z',
                'switch-b',
                ${String(environmentId)}
              )
              ON CONFLICT(bot_id) DO UPDATE SET
                active_machine_id = excluded.active_machine_id,
                active_epoch = excluded.active_epoch,
                status = excluded.status,
                pending_switch_id = excluded.pending_switch_id,
                updated_at = excluded.updated_at,
                active_switch_id = excluded.active_switch_id,
                home_machine_id = excluded.home_machine_id
            `,
          ),
        );
        const beforeAccept = sendCalls.filter(
          (call) => call["text"] === "Review pull request 99 now?",
        );
        assert.lengthOf(beforeAccept, 0);

        const accepted = yield* client[WS_METHODS.botSuggestionsAccept]({
          suggestionId: recorded.suggestion.suggestionId,
        });
        decodeWire(WS_METHODS.botSuggestionsAccept, accepted);
        assert.equal(accepted.suggestion.status, "accepted");
        assert.equal(accepted.startedThreadId, "thread:b-home");
        assert.equal(accepted.startedRunId, "run:b-suggestion");
        assert.lengthOf(requests, 1);
        assert.equal(requests[0]?.url, "http://peer-b.test/bot-switch/execute-turn");
        assert.equal(
          requests[0]?.payload["commandId"],
          `bot-suggestion-start:${recorded.suggestion.suggestionId}`,
        );
        assert.equal(requests[0]?.payload["text"], "Review pull request 99 now?");
        assert.equal(requests[0]?.payload["source"], "owner");
        assert.equal(requests[0]?.payload["expectedEpoch"], 2);
        const request = requests[0]?.payload["request"] as
          | { readonly epoch?: number; readonly switchId?: string }
          | undefined;
        assert.equal(request?.epoch, 2);
        assert.equal(request?.switchId, "switch-b");
        const target = requests[0]?.payload["target"] as { readonly chatId?: string } | undefined;
        assert.equal(target?.chatId, homeChatId);
        assert.lengthOf(
          sendCalls.filter((call) => call["text"] === "Review pull request 99 now?"),
          0,
        );
      }),
    { peerLinks },
  );
});

it.effect("home-authority wakes survive a move while stale coordinator wakes are cancelled", () => {
  let peerHomeChatId = "";
  const fetchImpl: typeof fetch = async (url, init) => {
    const pathname = new URL(String(url)).pathname;
    const payload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    if (pathname === "/bot-switch/ensure-chat") {
      return new Response(
        JSON.stringify({
          chatId: payload["chatId"],
          environmentId: payload["targetMachineId"],
          threadId: "thread:b-home-authority",
          generation: payload["generation"],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (pathname === "/bot-switch/execute-turn") {
      return new Response(
        JSON.stringify({
          ok: true,
          machineId: "machine-b",
          botId: payload["botId"],
          botEpoch: payload["expectedEpoch"],
          chatId: peerHomeChatId,
          threadId: "thread:b-home-authority",
          generation: 1,
          runId: "run:b-home-authority",
          replyText: "Done on B",
          settlement: "success",
          events: [],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({ error: "not_found" }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  };
  const peerLinks = {
    resolve: () =>
      Effect.succeed({
        link: {} as never,
        url: "http://peer-b.test",
        token: "peer-token",
        capabilities: {} as never,
        fetchImpl,
      }),
  } as unknown as PeerLinks.PeerLinks["Service"];
  return withBotRuntimeHarness(
    () =>
      Effect.gen(function* () {
        const bots = yield* BotService.BotService;
        const database = yield* BotDatabase.BotDatabase;
        const outbox = yield* BotActionOutbox.BotActionOutbox;
        const { bot, homeChat } = yield* bots.createBotBlank({ name: "Home Authority Wake Bot" });
        peerHomeChatId = homeChat.chatId;
        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql`
                INSERT INTO bot_coordinator_state (
                  bot_id,
                  active_machine_id,
                  active_epoch,
                  status,
                  pending_switch_id,
                  updated_at,
                  active_switch_id,
                  home_machine_id
                ) VALUES (
                  ${bot.botId},
                  'machine-b',
                  2,
                  'active',
                  NULL,
                  '2026-01-01T00:00:00.000Z',
                  'switch-b',
                  ${String(environmentId)}
                )
                ON CONFLICT(bot_id) DO UPDATE SET
                  active_machine_id = excluded.active_machine_id,
                  active_epoch = excluded.active_epoch,
                  status = excluded.status,
                  pending_switch_id = excluded.pending_switch_id,
                  updated_at = excluded.updated_at,
                  active_switch_id = excluded.active_switch_id,
                  home_machine_id = excluded.home_machine_id
              `,
          ),
        );
        const payload = { kind: "first_greeting", botId: bot.botId };
        yield* outbox.enqueueWithBusinessEffect(
          {
            actionId: "home-authority-wake",
            idempotencyKey: "home-authority-wake",
            targetEnvironmentId: environmentId,
            targetThreadId: null,
            commandType: BotActionOutbox.BOT_FIRST_GREETING_COMMAND_TYPE,
            payload,
            botId: bot.botId,
            botEpoch: 1,
            authority: "home",
          },
          Effect.void,
        );
        yield* outbox.enqueueWithBusinessEffect(
          {
            actionId: "stale-coordinator-wake",
            idempotencyKey: "stale-coordinator-wake",
            targetEnvironmentId: environmentId,
            targetThreadId: null,
            commandType: BotActionOutbox.BOT_FIRST_GREETING_COMMAND_TYPE,
            payload,
            botId: bot.botId,
            botEpoch: 1,
            authority: "coordinator",
          },
          Effect.void,
        );

        const tick = yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
        const coordinatorWake = Option.getOrThrow(yield* outbox.get("stale-coordinator-wake"));
        assert.equal(coordinatorWake.status, "cancelled");
        const homeWake = Option.getOrThrow(yield* outbox.get("home-authority-wake"));
        // The Home wake was delivered to the remote coordinator and accepted by its receipt,
        // not left pending after a failed ensure/dispatch attempt.
        assert.equal(homeWake.status, "accepted");
        assert.equal(homeWake.targetThreadId, "thread:b-home-authority");
        assert.equal(homeWake.runId, "run:b-home-authority");
        assert.isAtLeast(tick.actionsCompleted, 1);
        assert.equal(tick.actionsRejected, 0);
        assert.isNotNull(homeChat.chatId);
      }),
    { wiredAutomation: false, peerLinks },
  );
});

it.effect("bots.suggestions.accept re-raises fiber interrupts instead of swallowing them", () => {
  const fetchStarted = Deferred.makeUnsafe<void>();
  const peerLinks = {
    resolve: (_target: EnvironmentId) =>
      Effect.succeed({
        link: {} as never,
        url: "http://peer-b.test",
        token: "peer-token",
        capabilities: {} as never,
        fetchImpl: (_url: string | URL | Request, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            Deferred.doneUnsafe(fetchStarted, Exit.void);
            init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
          }),
      }),
  } as unknown as PeerLinks.PeerLinks["Service"];
  return withBotWsClient(
    stage2Scopes,
    ({ client }) =>
      Effect.gen(function* () {
        const created = yield* client[WS_METHODS.botCreate]({
          name: "Interrupt Accept Suggestion Bot",
          clientRequestId: "interrupt-accept-suggestion-bot",
        });
        const botId = created.bot.botId;
        const look = yield* client[WS_METHODS.botProactiveRunNow]({
          botId,
          kind: "look_around",
        });
        const automation = yield* BotAutomationService.BotAutomationService;
        const recorded = yield* automation.recordSuggestionFromTool(botId, {
          runId: look.run.runId,
          title: "Interruptible suggestion",
          why: "The fetch is held open so the accept fiber can be interrupted.",
          ask: "Start the interruptible work now?",
        });
        assert.isTrue(recorded.ok);
        if (!recorded.ok) return;
        const database = yield* BotDatabase.BotDatabase;
        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql`
              INSERT INTO bot_coordinator_state (
                bot_id,
                active_machine_id,
                active_epoch,
                status,
                pending_switch_id,
                updated_at,
                active_switch_id,
                home_machine_id
              ) VALUES (
                ${botId},
                'machine-b',
                2,
                'active',
                NULL,
                '2026-01-01T00:00:00.000Z',
                'switch-b',
                ${String(environmentId)}
              )
              ON CONFLICT(bot_id) DO UPDATE SET
                active_machine_id = excluded.active_machine_id,
                active_epoch = excluded.active_epoch,
                status = excluded.status,
                pending_switch_id = excluded.pending_switch_id,
                updated_at = excluded.updated_at,
                active_switch_id = excluded.active_switch_id,
                home_machine_id = excluded.home_machine_id
            `,
          ),
        );
        const acceptFiber = yield* client[WS_METHODS.botSuggestionsAccept]({
          suggestionId: recorded.suggestion.suggestionId,
        }).pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(fetchStarted);
        yield* Fiber.interrupt(acceptFiber);
        const exit = yield* Fiber.await(acceptFiber);
        assert.isTrue(Exit.isFailure(exit));
        if (Exit.isFailure(exit)) {
          assert.isTrue(
            Cause.hasInterruptsOnly(exit.cause),
            `expected only interrupts, got ${String(exit.cause)}`,
          );
        }
      }),
    { peerLinks },
  );
});

it.effect(
  "M6b fallback: a stored remote run reported not_here scans the thread and interrupts the live run",
  () => {
    const remoteEnvironmentId = EnvironmentId.make("env-worker-stop-not-here");
    const remoteThreadId = ThreadId.make("thread:worker-stop-not-here");
    const requests: Array<{ readonly url: string; readonly payload: Record<string, unknown> }> = [];
    const fetchImpl: typeof fetch = async (url, init) => {
      const payload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      requests.push({ url: String(url), payload });
      const pathname = new URL(String(url)).pathname;
      if (pathname === "/bot-switch/run-status") {
        const request = payload["request"] as { readonly runId?: string } | undefined;
        if (request?.runId !== undefined) {
          return new Response(
            JSON.stringify({
              state: "not_here",
              reason: "thread has no run run-remote-gone",
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            state: "readable",
            threadId: String(remoteThreadId),
            runs: [{ id: "run-thread-live", status: "running" }],
            messages: [],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (pathname === "/bot-switch/interrupt-run") {
        return new Response(
          JSON.stringify({
            state: "interrupted",
            threadId: String(remoteThreadId),
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ error: "not_found" }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });
    };
    const peerLinks = {
      resolve: () =>
        Effect.succeed({
          link: {} as never,
          url: "http://peer-stop-not-here.test",
          token: "peer-token",
          capabilities: {} as never,
          fetchImpl,
        }),
    } as unknown as PeerLinks.PeerLinks["Service"];
    return withBotWsClient(
      stage2Scopes,
      ({ client }) =>
        Effect.gen(function* () {
          const created = yield* client[WS_METHODS.botCreate]({
            name: "Remote Stop Fallback Bot",
          });
          const botId = created.bot.botId;
          const chatId = created.homeChat.chatId;
          const item = yield* client[WS_METHODS.botItemCreate]({
            botId,
            chatId,
            title: "Stop the moved worker",
          });
          const handoff = yield* BotHandoffService.BotHandoffService;
          const dispatched = yield* handoff.dispatchWorkerForItem({
            botId,
            itemId: item.item.itemId,
            chatId,
            workerEnvironmentId: environmentId,
            targetEnvironmentId: remoteEnvironmentId,
            originEnvironmentId: environmentId,
            workerThreadId: remoteThreadId,
            commandId: "command:worker-stop-fallback",
            payload: { prompt: "Run on the peer" },
            botEpoch: created.bot.activeEpoch,
            idempotencyKey: "worker-stop-fallback",
          });
          const database = yield* BotDatabase.BotDatabase;
          yield* database.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              Effect.gen(function* () {
                yield* sql`
                  UPDATE bot_workers
                  SET remote_run_id = 'run-remote-gone'
                  WHERE worker_id = ${dispatched.workerId}
                `;
                yield* sql`
                  UPDATE bot_coordinator_state
                  SET active_machine_id = ${String(remoteEnvironmentId)},
                    active_epoch = 2,
                    status = 'active',
                    pending_switch_id = NULL,
                    active_switch_id = 'switch-remote-fallback',
                    home_machine_id = ${String(environmentId)},
                    updated_at = '2026-12-23T00:00:00.000Z'
                  WHERE bot_id = ${botId}
                `;
              }),
            ),
          );
          const stopped = yield* client[WS_METHODS.botWorkersStop]({
            botId,
            workerId: dispatched.workerId,
            environmentId: remoteEnvironmentId,
            threadId: remoteThreadId,
          });
          decodeWire(WS_METHODS.botWorkersStop, stopped);
          assert.equal(stopped.stopped, true);
          assert.equal(stopped.status, "interrupted");
          assert.equal(stopped.runId, "run-thread-live");
          assert.lengthOf(requests, 3);
          const firstRequest = requests[0]?.payload["request"] as
            | { readonly runId?: string }
            | undefined;
          assert.equal(firstRequest?.runId, "run-remote-gone");
          const scanRequest = requests[1]?.payload["request"] as
            | { readonly runId?: string; readonly purpose?: string }
            | undefined;
          assert.equal(scanRequest?.purpose, "run-status");
          assert.isUndefined(scanRequest?.runId);
          const interruptRequest = requests[2]?.payload["request"] as
            | { readonly runId?: string }
            | undefined;
          assert.equal(requests[2]?.url, "http://peer-stop-not-here.test/bot-switch/interrupt-run");
          assert.equal(interruptRequest?.runId, "run-thread-live");
        }),
      { peerLinks },
    );
  },
);

it.effect(
  "handoff notification routes to the active remote coordinator instead of sending locally",
  () => {
    const requests: Array<{
      readonly url: string;
      readonly payload: Record<string, unknown>;
    }> = [];
    const fetchImpl: typeof fetch = async (url, init) => {
      const payload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      requests.push({ url: String(url), payload });
      const target = payload["target"] as { readonly chatId?: string } | undefined;
      return new Response(
        JSON.stringify({
          ok: true,
          machineId: "machine-b",
          botId: payload["botId"],
          botEpoch: 2,
          chatId: target?.chatId ?? "",
          threadId: "thread:b-handoff",
          generation: 1,
          runId: "run:b-handoff",
          replyText: "Handoff received.",
          settlement: "success",
          settlementCompletedAt: null,
          events: [],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };
    const peerLinks = {
      resolve: (_target: EnvironmentId) =>
        Effect.succeed({
          link: {} as never,
          url: "http://peer-b.test",
          token: "peer-token",
          capabilities: {} as never,
          fetchImpl,
        }),
    } as unknown as PeerLinks.PeerLinks["Service"];
    return withBotWsClient(
      stage2Scopes,
      ({ client, sendCalls }) =>
        Effect.gen(function* () {
          const created = yield* client[WS_METHODS.botCreate]({
            name: "Remote Handoff Bot",
            clientRequestId: "remote-handoff-bot",
          });
          const botId = created.bot.botId;
          const database = yield* BotDatabase.BotDatabase;
          yield* database.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql`
              INSERT INTO bot_coordinator_state (
                bot_id,
                active_machine_id,
                active_epoch,
                status,
                pending_switch_id,
                updated_at,
                active_switch_id,
                home_machine_id
              ) VALUES (
                ${botId},
                'machine-b',
                2,
                'active',
                NULL,
                '2026-01-01T00:00:00.000Z',
                'switch-b',
                ${String(environmentId)}
              )
              ON CONFLICT(bot_id) DO UPDATE SET
                active_machine_id = excluded.active_machine_id,
                active_epoch = excluded.active_epoch,
                status = excluded.status,
                pending_switch_id = excluded.pending_switch_id,
                updated_at = excluded.updated_at,
                active_switch_id = excluded.active_switch_id,
                home_machine_id = excluded.home_machine_id
            `,
            ),
          );
          const result = yield* client[WS_METHODS.botHandoffThread]({
            clientRequestId: "remote-handoff-request",
            botId,
            environmentId,
            threadId: ThreadId.make("thread:handoff-remote-source"),
            targetChatId: created.homeChat.chatId,
            goal: "Continue on the coordinator",
          });
          decodeWire(WS_METHODS.botHandoffThread, result);
          assert.equal(result.deliveryStatus, "delivered");
          assert.lengthOf(requests, 1);
          assert.equal(requests[0]?.url, "http://peer-b.test/bot-switch/execute-turn");
          assert.equal(requests[0]?.payload["commandId"], `handoff:${result.handoffId}`);
          assert.equal(requests[0]?.payload["source"], "system");
          assert.equal(requests[0]?.payload["expectedEpoch"], 2);
          assert.include(String(requests[0]?.payload["text"]), "handoff");
          const request = requests[0]?.payload["request"] as
            | { readonly epoch?: number; readonly switchId?: string }
            | undefined;
          assert.equal(request?.epoch, 2);
          assert.equal(request?.switchId, "switch-b");
          const target = requests[0]?.payload["target"] as { readonly chatId?: string } | undefined;
          assert.equal(target?.chatId, created.homeChat.chatId);
          assert.lengthOf(
            sendCalls.filter((call) => String(call["commandId"] ?? "").startsWith("handoff:")),
            0,
          );
        }),
      { peerLinks },
    );
  },
);

it.effect("A5-0: lists built-in template previews without raw schedule prompts or rrules", () =>
  withBotWsClient([AuthOrchestrationReadScope], ({ client }) =>
    Effect.gen(function* () {
      const listed = yield* client[WS_METHODS.botTemplatesList]({});
      decodeWire(WS_METHODS.botTemplatesList, listed);
      assert.lengthOf(listed.templates, BOT_TEMPLATES.length);

      for (const [index, template] of listed.templates.entries()) {
        const source = BOT_TEMPLATES[index]!;
        assert.equal(template.id, source.id);
        assert.equal(template.firstChat, source.firstChat);
        assert.equal(template.scheduleCount, source.schedules.length);
        assert.deepEqual(
          template.schedules,
          source.schedules.map((schedule) => ({ when: schedule.when, what: schedule.what })),
        );
        assert.equal(template.needsSetup, source.needsSetup);
        for (const schedule of template.schedules ?? []) {
          assert.deepEqual(Object.keys(schedule).toSorted(), ["what", "when"]);
        }
      }

      const withPreview = listed.templates.find((template) => template.id === "email-digest");
      assert.equal(
        withPreview?.firstChat,
        BOT_TEMPLATES.find((template) => template.id === "email-digest")?.firstChat,
      );
      assert.deepEqual(withPreview?.schedules, [
        { when: "Weekdays at 9 AM", what: "Emails that need you" },
        { when: "Weekdays at 2 PM", what: "Emails that need you" },
      ]);
      assert.equal(withPreview?.scheduleCount, 2);
      assert.notInclude(JSON.stringify(listed), "rrule");
      assert.notInclude(JSON.stringify(listed), "enabledByDefault");
      assert.notInclude(JSON.stringify(listed), "0 9-17/2 * * 1-5");
      assert.notInclude(
        JSON.stringify(listed),
        "Check the repos my owner picked for new security advisories",
      );

      const withSetup = listed.templates.find((template) => template.id === "ci-failures");
      assert.isString(withSetup?.needsSetup);
      assert.notProperty(
        listed.templates.find((template) => template.id === "pr-review")!,
        "needsSetup",
      );

      decodeWire(WS_METHODS.botTemplatesList, {
        templates: [
          {
            id: "pr-review",
            category: "coding",
            name: "Pull request review",
            line: "Reviews pull requests.",
            mascot: "B1",
            skills: ["pr-review-checklist"],
            connectors: ["github"],
            scheduleCount: 0,
          },
        ],
      });
    }),
  ),
);

it.effect("A5-1: saves, lists and deletes custom templates over the bot RPCs", () =>
  withBotWsClient(stage2Scopes, ({ client }) =>
    Effect.gen(function* () {
      const initial = yield* client[WS_METHODS.botTemplatesListCustom]({});
      decodeWire(WS_METHODS.botTemplatesListCustom, initial);
      assert.lengthOf(initial.templates, 0);

      for (const template of [
        "not-an-object",
        null,
        { skills: "not-an-array" },
        { skills: [42] },
        { skills: [{ name: "release-check" }] },
        { schedules: "not-an-array" },
        { schedules: ["not-an-object"] },
        {
          schedules: [
            {
              id: "schedule-1",
              when: "Mondays",
              what: "Weekly brief",
              rrule: "0 9 * * 1",
              prompt: "Write a brief.",
              enabledByDefault: true,
            },
          ],
        },
      ] as const) {
        const invalid = yield* Effect.exit(
          client[WS_METHODS.botTemplatesSave]({
            name: "Invalid A5-1 Template",
            template,
          }),
        );
        expectFailureTag(invalid, "BotValidationError", "template");
      }

      const templateDefinition = {
        soul: "# A5-1 custom template soul\n",
        skills: [{ name: "release-check", content: "# Release check\n" }],
        schedules: [],
      };
      const saved = yield* client[WS_METHODS.botTemplatesSave]({
        name: "A5-1 Custom Template",
        description: "Saved by the A5-1 integration test",
        category: "release",
        mascot: "fox",
        template: templateDefinition,
      });
      decodeWire(WS_METHODS.botTemplatesSave, saved);
      assert.isTrue(saved.template.templateId.startsWith("template-"));
      assert.equal(saved.template.name, "A5-1 Custom Template");
      assert.equal(saved.template.description, "Saved by the A5-1 integration test");
      assert.equal(saved.template.category, "release");
      assert.equal(saved.template.mascot, "fox");
      assert.deepEqual(saved.template.template, templateDefinition);

      const listed = yield* client[WS_METHODS.botTemplatesListCustom]({});
      decodeWire(WS_METHODS.botTemplatesListCustom, listed);
      assert.deepEqual(
        listed.templates.map((template) => template.templateId),
        [saved.template.templateId],
      );
      assert.deepEqual(listed.templates[0]?.template, templateDefinition);

      const deleted = yield* client[WS_METHODS.botTemplatesDelete]({
        templateId: saved.template.templateId,
      });
      decodeWire(WS_METHODS.botTemplatesDelete, deleted);
      assert.deepEqual(deleted, {
        templateId: saved.template.templateId,
        deleted: true,
      });

      const afterDelete = yield* client[WS_METHODS.botTemplatesListCustom]({});
      decodeWire(WS_METHODS.botTemplatesListCustom, afterDelete);
      assert.lengthOf(afterDelete.templates, 0);
      const deletedAgain = yield* client[WS_METHODS.botTemplatesDelete]({
        templateId: saved.template.templateId,
      });
      decodeWire(WS_METHODS.botTemplatesDelete, deletedAgain);
      assert.isFalse(deletedAgain.deleted);
    }),
  ),
);

it.effect(
  "A5-1: lists automation runs without internal channels, cancels a run and deletes an automation",
  () =>
    withBotWsClient(stage2Scopes, ({ client }) =>
      Effect.gen(function* () {
        const created = yield* client[WS_METHODS.botCreate]({
          name: "A5-1 Automation Bot",
          clientRequestId: "a5-automation-create",
        });
        const botId = created.bot.botId;
        const saved = yield* client[WS_METHODS.botAutomationsUpsert]({
          automationId: "auto-a5-1",
          botId,
          title: "A5-1 automation",
          prompt: "Check the queue",
          schedule: "0 9 * * *",
          timeZone: "UTC",
        });
        decodeWire(WS_METHODS.botAutomationsUpsert, saved);
        const automationId = saved.automation.automationId;
        const createdAt = "2026-12-01T00:00:00.000Z";
        const internalAutomations = [
          [`auto-pr-watch:${botId}`, "run-a5-pr-watch"] as const,
          [`look-around:${botId}`, "run-a5-look-around"] as const,
          [`tidy-up:${botId}`, "run-a5-tidy-up"] as const,
        ] as const;
        const database = yield* BotDatabase.BotDatabase;
        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
              INSERT INTO bot_automation_runs (
                run_id, automation_id, bot_id, trigger, dedupe_key, status, created_at, updated_at
              ) VALUES
                ('run-a5-user-pending', ${automationId}, ${botId}, 'manual', 'dedupe-a5-user-1',
                 'pending', ${createdAt}, ${createdAt}),
                ('run-a5-user-second', ${automationId}, ${botId}, 'manual', 'dedupe-a5-user-2',
                 'pending', ${createdAt}, ${createdAt}),
                ('run-a5-pr-watch', ${internalAutomations[0][0]}, ${botId}, 'event',
                 'dedupe-a5-pr', 'completed', ${createdAt}, ${createdAt}),
                ('run-a5-look-around', ${internalAutomations[1][0]}, ${botId}, 'look-around',
                 'dedupe-a5-look', 'completed', ${createdAt}, ${createdAt}),
                ('run-a5-tidy-up', ${internalAutomations[2][0]}, ${botId}, 'tidy-up',
                 'dedupe-a5-tidy', 'completed', ${createdAt}, ${createdAt})
            `,
          ),
        );

        const listed = yield* client[WS_METHODS.botAutomationsListRuns]({ botId });
        decodeWire(WS_METHODS.botAutomationsListRuns, listed);
        assert.deepEqual(
          listed.runs.map((run) => run.runId),
          ["run-a5-user-pending", "run-a5-user-second"],
        );
        const limited = yield* client[WS_METHODS.botAutomationsListRuns]({ botId, limit: 1 });
        decodeWire(WS_METHODS.botAutomationsListRuns, limited);
        assert.deepEqual(
          limited.runs.map((run) => run.runId),
          ["run-a5-user-pending"],
        );

        for (const [internalAutomationId, expectedRunId] of internalAutomations) {
          const internal = yield* client[WS_METHODS.botAutomationsListRuns]({
            automationId: internalAutomationId,
          });
          decodeWire(WS_METHODS.botAutomationsListRuns, internal);
          assert.deepEqual(
            internal.runs.map((run) => run.runId),
            [expectedRunId],
          );
        }

        const cancelled = yield* client[WS_METHODS.botAutomationsCancelRun]({
          runId: "run-a5-user-pending",
        });
        decodeWire(WS_METHODS.botAutomationsCancelRun, cancelled);
        assert.equal(cancelled.run.runId, "run-a5-user-pending");
        assert.equal(cancelled.run.status, "cancelled");
        assert.equal(cancelled.run.errorCode, "cancelled");

        const deleted = yield* client[WS_METHODS.botAutomationsDelete]({ automationId });
        decodeWire(WS_METHODS.botAutomationsDelete, deleted);
        assert.deepEqual(deleted, { automationId, deleted: true });
        const remaining = yield* client[WS_METHODS.botAutomationsList]({ botId });
        decodeWire(WS_METHODS.botAutomationsList, remaining);
        assert.lengthOf(remaining.automations, 0);
        const runsAfterDelete = yield* client[WS_METHODS.botAutomationsListRuns]({
          automationId,
        });
        decodeWire(WS_METHODS.botAutomationsListRuns, runsAfterDelete);
        const deletedPendingRun = runsAfterDelete.runs.find(
          (run) => run.runId === "run-a5-user-second",
        );
        assert.equal(deletedPendingRun?.status, "cancelled");
        assert.equal(deletedPendingRun?.errorCode, "automation_deleted");
      }),
    ),
);

it.effect(
  "A5-1: bots.import.apply honors selectedIds, rejects unknown IDs and keeps apply-all",
  () =>
    withBotWsClient(
      [
        AuthOrchestrationReadScope,
        AuthOrchestrationOperateScope,
        AuthFilesystemReadScope,
        AuthFilesystemWriteScope,
      ],
      ({ client, stateDir }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const created = yield* client[WS_METHODS.botCreate]({
            name: "A5-1 Import Bot",
            clientRequestId: "a5-import-create",
          });
          const botId = created.bot.botId;
          const importDir = path.join(stateDir, "a5-1-import-source");
          yield* fs.makeDirectory(path.join(importDir, "skills", "release-check"), {
            recursive: true,
          });
          yield* fs.writeFileString(path.join(importDir, "SOUL.md"), "# Imported A5-1 Soul\n");
          yield* fs.writeFileString(path.join(importDir, "MEMORY.md"), "# Imported A5-1 Memory\n");
          yield* fs.writeFileString(
            path.join(importDir, "skills", "release-check", "SKILL.md"),
            "# Release Check\n",
          );

          const plan = yield* client[WS_METHODS.botImportPlan]({ sourceDir: importDir });
          decodeWire(WS_METHODS.botImportPlan, plan);
          const findFileItem = (targetPath: string) => {
            const item = plan.items.find(
              (entry) => entry.kind !== "schedule" && entry.targetPath === targetPath,
            );
            if (item === undefined) throw new Error(`missing import item for ${targetPath}`);
            return item;
          };
          const soul = findFileItem("SOUL.md");
          const memory = findFileItem("MEMORY.md");
          const skill = findFileItem("skills/release-check/SKILL.md");

          const subset = yield* client[WS_METHODS.botImportApply]({
            sourceDir: importDir,
            botId,
            selectedIds: [soul.id],
          });
          decodeWire(WS_METHODS.botImportApply, subset);
          assert.deepEqual(
            subset.applied.map((item) => item.id),
            [soul.id],
          );
          assert.equal(subset.applied[0]?.targetPath, "SOUL.md");
          assert.deepEqual(
            subset.skipped
              .filter((item) => item.reason === "not_selected")
              .map((item) => item.id)
              .toSorted(),
            [memory.id, skill.id].toSorted(),
          );
          assert.equal(
            (yield* client[WS_METHODS.botHomeFileRead]({ botId, path: "SOUL.md" })).content,
            "# Imported A5-1 Soul\n",
          );
          assert.isNull(
            (yield* client[WS_METHODS.botHomeFileRead]({ botId, path: "MEMORY.md" })).content,
          );
          assert.isNull(
            (yield* client[WS_METHODS.botHomeFileRead]({
              botId,
              path: "skills/release-check/SKILL.md",
            })).content,
          );

          const dryRun = yield* client[WS_METHODS.botImportApply]({
            sourceDir: importDir,
            botId,
            selectedIds: [memory.id],
            dryRun: true,
          });
          decodeWire(WS_METHODS.botImportApply, dryRun);
          assert.deepEqual(
            dryRun.applied.map((item) => item.id),
            [memory.id],
          );
          assert.equal(dryRun.applied[0]?.targetPath, "MEMORY.md");
          assert.equal(dryRun.applied[0]?.status, "imported");
          assert.deepEqual(
            dryRun.skipped
              .filter((item) => item.reason === "not_selected")
              .map((item) => item.id)
              .toSorted(),
            [soul.id, skill.id].toSorted(),
          );
          assert.isNull(
            (yield* client[WS_METHODS.botHomeFileRead]({ botId, path: "MEMORY.md" })).content,
          );

          const dryRunWithoutBot = yield* Effect.exit(
            client[WS_METHODS.botImportApply]({
              sourceDir: importDir,
              selectedIds: [memory.id],
              dryRun: true,
            }),
          );
          expectFailureTag(dryRunWithoutBot, "BotValidationError", "selectedIds");

          const unknown = yield* Effect.exit(
            client[WS_METHODS.botImportApply]({
              sourceDir: importDir,
              botId,
              selectedIds: ["file:does-not-exist"],
            }),
          );
          expectFailureTag(unknown, "BotValidationError", "selectedIds");

          const second = yield* client[WS_METHODS.botCreate]({
            name: "A5-1 Import All Bot",
            clientRequestId: "a5-import-all-create",
          });
          const all = yield* client[WS_METHODS.botImportApply]({
            sourceDir: importDir,
            botId: second.bot.botId,
          });
          decodeWire(WS_METHODS.botImportApply, all);
          assert.deepEqual(
            all.applied.map((item) => item.id).toSorted(),
            plan.items.map((item) => item.id).toSorted(),
          );
          assert.isFalse(all.skipped.some((item) => item.reason === "not_selected"));
          for (const item of plan.items) {
            if (item.kind === "schedule") continue;
            assert.equal(
              (yield* client[WS_METHODS.botHomeFileRead]({
                botId: second.bot.botId,
                path: item.targetPath,
              })).content,
              item.content,
            );
          }
        }),
    ),
);

it.effect(
  "A5-1: creates groups with cross-machine members and lists, adds and removes members",
  () =>
    withBotWsClient(stage2Scopes, ({ client }) =>
      Effect.gen(function* () {
        const created = yield* client[WS_METHODS.botCreate]({
          name: "A5-1 Group Bot",
          clientRequestId: "a5-group-create",
        });
        const localBotId = created.bot.botId;
        const remoteBotId = "bot-a5-1-remote";
        const createdGroup = yield* client[WS_METHODS.botGroupsCreate]({
          name: "A5-1 Cross Machine Room",
          members: [
            { botId: localBotId, handle: "Local" },
            { botId: remoteBotId, machineId: "mac-mini", handle: "Remote" },
          ],
        });
        decodeWire(WS_METHODS.botGroupsCreate, createdGroup);
        const groupId = createdGroup.group.id;
        const initialMembers = createdGroup.group.members ?? [];
        assert.lengthOf(initialMembers, 2);
        const localMember = initialMembers.find((member) => member.botId === localBotId);
        assert.equal(localMember?.machineId, "local");
        assert.equal(localMember?.mentionKey, localBotId);
        const remoteMember = initialMembers.find((member) => member.botId === remoteBotId);
        assert.equal(remoteMember?.machineId, "mac-mini");
        assert.equal(remoteMember?.handle, "Remote");
        assert.equal(remoteMember?.mentionKey, `remote:mac-mini:${remoteBotId}`);

        const listed = yield* client[WS_METHODS.botGroupsMembersList]({ groupId });
        decodeWire(WS_METHODS.botGroupsMembersList, listed);
        assert.deepEqual(
          listed.members.map((member) => member.botId).toSorted(),
          [localBotId, remoteBotId].toSorted(),
        );

        const added = yield* client[WS_METHODS.botGroupsMembersAdd]({
          groupId,
          botId: "bot-a5-1-third",
          machineId: "build-box",
          handle: "Third",
        });
        decodeWire(WS_METHODS.botGroupsMembersAdd, added);
        assert.equal(added.member.groupId, groupId);
        assert.equal(added.member.botId, "bot-a5-1-third");
        assert.equal(added.member.machineId, "build-box");
        assert.equal(added.member.mentionKey, "remote:build-box:bot-a5-1-third");
        assert.isTrue(added.member.active);

        const removed = yield* client[WS_METHODS.botGroupsMembersRemove]({
          groupId,
          botId: remoteBotId,
          machineId: "mac-mini",
        });
        decodeWire(WS_METHODS.botGroupsMembersRemove, removed);
        assert.equal(removed.groupId, groupId);
        assert.equal(removed.botId, remoteBotId);
        assert.isTrue(removed.removed);
        assert.isNotNull(removed.member);
        assert.isFalse(removed.member?.active);
        assert.isNotNull(removed.member?.leftAt);

        const removedAgain = yield* client[WS_METHODS.botGroupsMembersRemove]({
          groupId,
          botId: remoteBotId,
          machineId: "mac-mini",
        });
        decodeWire(WS_METHODS.botGroupsMembersRemove, removedAgain);
        assert.equal(removedAgain.groupId, groupId);
        assert.equal(removedAgain.botId, remoteBotId);
        assert.isFalse(removedAgain.removed);
        assert.isNotNull(removedAgain.member);
        assert.isFalse(removedAgain.member?.active);
        assert.equal(removedAgain.member?.leftAt, removed.member?.leftAt);

        const afterRemove = yield* client[WS_METHODS.botGroupsMembersList]({ groupId });
        decodeWire(WS_METHODS.botGroupsMembersList, afterRemove);
        const inactiveRemote = afterRemove.members.find((member) => member.botId === remoteBotId);
        assert.isFalse(inactiveRemote?.active);
        assert.isNotNull(inactiveRemote?.leftAt);
        assert.isTrue(
          afterRemove.members.some((member) => member.botId === localBotId && member.active),
        );
        assert.isTrue(
          afterRemove.members.some((member) => member.botId === "bot-a5-1-third" && member.active),
        );
      }),
    ),
);

it.effect(
  "A5-1: bots.chats.history returns the latest segments in order and rejects foreign chats",
  () =>
    withBotWsClient(stage2Scopes, ({ client }) =>
      Effect.gen(function* () {
        const created = yield* client[WS_METHODS.botCreate]({
          name: "A5-1 History Bot",
          clientRequestId: "a5-history-create",
        });
        const other = yield* client[WS_METHODS.botCreate]({
          name: "A5-1 Other History Bot",
          clientRequestId: "a5-history-other-create",
        });
        const botId = created.bot.botId;
        const chatId = created.homeChat.chatId;
        const mirror = yield* BotChatHistoryMirror.BotChatHistoryMirror;
        const occurredAt = "2026-12-01T10:00:00.000Z";
        yield* mirror.ingestRemoteEvents({
          chatId,
          generation: 1,
          environmentId: String(environmentId),
          threadId: "thread:a5-history",
          events: [
            {
              originEventId: "evt-a5-1",
              originSeq: 1,
              role: "user",
              text: "one",
              status: "complete",
              occurredAt,
            },
            {
              originEventId: "evt-a5-2",
              originSeq: 2,
              role: "assistant",
              text: "two",
              status: "complete",
              occurredAt,
            },
            {
              originEventId: "evt-a5-3",
              originSeq: 3,
              role: "user",
              text: "three",
              status: "complete",
              occurredAt,
            },
            {
              originEventId: "evt-a5-4",
              originSeq: 4,
              role: "assistant",
              text: "four",
              status: "complete",
              occurredAt,
            },
          ],
        });

        const all = yield* client[WS_METHODS.botChatsHistory]({ botId, chatId });
        decodeWire(WS_METHODS.botChatsHistory, all);
        assert.equal(all.chatId, chatId);
        assert.deepEqual(
          all.segments.map((segment) => segment.originSeq),
          [1, 2, 3, 4],
        );

        const latest = yield* client[WS_METHODS.botChatsHistory]({ botId, chatId, limit: 2 });
        decodeWire(WS_METHODS.botChatsHistory, latest);
        assert.equal(latest.chatId, chatId);
        assert.deepEqual(
          latest.segments.map((segment) => segment.originSeq),
          [3, 4],
        );
        assert.deepEqual(
          latest.segments.map((segment) => segment.text),
          ["three", "four"],
        );
        assert.deepEqual(
          latest.segments.map((segment) => segment.role),
          ["user", "assistant"],
        );

        const foreign = yield* Effect.exit(
          client[WS_METHODS.botChatsHistory]({ botId: other.bot.botId, chatId }),
        );
        expectFailureTag(foreign, "BotNotFoundError");
      }),
    ),
);

it.effect("A5-1: bots.chats.history fails cleanly when the history mirror is absent", () =>
  withBotWsClientWithoutHistoryMirror(stage2Scopes, ({ client }) =>
    Effect.gen(function* () {
      const created = yield* client[WS_METHODS.botCreate]({
        name: "A5-1 No Mirror Bot",
        clientRequestId: "a5-no-mirror-create",
      });
      const exit = yield* Effect.exit(
        client[WS_METHODS.botChatsHistory]({
          botId: created.bot.botId,
          chatId: created.homeChat.chatId,
        }),
      );
      expectFailureTag(exit, "BotRuntimeError");
    }),
  ),
);

it.effect("A5-1: bots.chats.history bounds omitted and oversized limits in SQL", () =>
  withBotWsClient(stage2Scopes, ({ client }) =>
    Effect.gen(function* () {
      const created = yield* client[WS_METHODS.botCreate]({
        name: "A5-1 History Cap Bot",
        clientRequestId: "a5-history-cap-create",
      });
      const botId = created.bot.botId;
      const chatId = created.homeChat.chatId;
      const occurredAt = "2026-12-01T10:00:00.000Z";
      const database = yield* BotDatabase.BotDatabase;
      yield* database.transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) => sql`
            WITH RECURSIVE seq(x) AS (
              SELECT 1
              UNION ALL
              SELECT x + 1 FROM seq WHERE x < 520
            )
            INSERT INTO bot_chat_history_segments (
              chat_id, generation, environment_id, thread_id, origin_event_id, origin_seq,
              role, source, command_id, message_id, text, attachments_json, status,
              occurred_at, synced_at, home_seq, home_order_state, home_seq_origin
            )
            SELECT
              ${chatId}, 1, ${String(environmentId)}, 'thread:a5-history-cap',
              'evt-cap-' || x, x, 'user', NULL, NULL, NULL, 'message-' || x, '[]', 'complete',
              ${occurredAt}, ${occurredAt}, x, 'assigned', 'arrival'
            FROM seq
          `,
        ),
      );

      const defaultPage = yield* client[WS_METHODS.botChatsHistory]({ botId, chatId });
      decodeWire(WS_METHODS.botChatsHistory, defaultPage);
      assert.lengthOf(defaultPage.segments, 200);
      assert.equal(defaultPage.segments[0]?.originSeq, 321);
      assert.equal(defaultPage.segments.at(-1)?.originSeq, 520);

      const cappedPage = yield* client[WS_METHODS.botChatsHistory]({
        botId,
        chatId,
        limit: 600,
      });
      decodeWire(WS_METHODS.botChatsHistory, cappedPage);
      assert.lengthOf(cappedPage.segments, 500);
      assert.equal(cappedPage.segments[0]?.originSeq, 21);
      assert.equal(cappedPage.segments.at(-1)?.originSeq, 520);

      const generationPage = yield* client[WS_METHODS.botChatsHistory]({
        botId,
        chatId,
        generation: 1,
        limit: 2,
      });
      decodeWire(WS_METHODS.botChatsHistory, generationPage);
      assert.deepEqual(
        generationPage.segments.map((segment) => segment.originSeq),
        [519, 520],
      );
    }),
  ),
);

it.effect("bot offer RPCs enforce read/operate scopes and round-trip terminal state", () =>
  Effect.gen(function* () {
    yield* withBotWsClient(
      [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      ({ client }) =>
        Effect.gen(function* () {
          const proposer = yield* client[WS_METHODS.botCreate]({
            name: "Offer Planner",
            clientRequestId: "offer-planner-create",
          });
          const offerId = "bot-offer:ws-1";
          const nowIso = "2026-12-01T00:00:00.000Z";
          const database = yield* BotDatabase.BotDatabase;
          const record = BotOffers.buildOpenBotOfferRecord({
            offerId,
            proposer: {
              botId: proposer.bot.botId,
              botName: proposer.bot.name,
              chatId: proposer.homeChat.chatId,
              threadId: "thread-offer-ws",
              runId: "run-offer-ws",
            },
            proposal: {
              name: "Release Bot",
              purpose: "Watch releases.",
              templateId: null,
            },
            destination: { environmentId: String(environmentId), label: String(environmentId) },
            nowIso,
          });
          const digest = BotOfferStore.botOfferPayloadDigest({
            botId: proposer.bot.botId,
            chatId: proposer.homeChat.chatId,
            name: "Release Bot",
            purpose: "Watch releases.",
            templateId: null,
          });
          yield* database.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              Effect.gen(function* () {
                yield* BotOfferStore.insertBotOfferWithSql(sql, {
                  offerId,
                  payloadDigest: digest,
                  record,
                  nowIso,
                });
                yield* BotOfferStore.appendBotOfferChangeWithSql(sql, {
                  offerId,
                  botId: proposer.bot.botId,
                  version: 1,
                  createdAt: nowIso,
                });
              }),
            ),
          );

          const fetched = yield* client[WS_METHODS.botOffersGet]({ offerId });
          decodeWire(WS_METHODS.botOffersGet, fetched);
          assert.equal(fetched.offer.state, "open");
          assert.equal(fetched.offer.proposer.botId, proposer.bot.botId);

          const preview = yield* client[WS_METHODS.botOffersPreview]({ offerId });
          decodeWire(WS_METHODS.botOffersPreview, preview);
          assert.isTrue(preview.preview.canConfirm);
          const expectedDigest = preview.preview.previewDigest!;

          const stale = yield* Effect.exit(
            client[WS_METHODS.botOffersConfirm]({
              offerId,
              expectedPreviewDigest: "wrong-digest",
            }),
          );
          expectFailureTag(stale, "BotConflictError");

          const confirmed = yield* client[WS_METHODS.botOffersConfirm]({
            offerId,
            expectedPreviewDigest: expectedDigest,
            name: "Release Bot",
            purpose: "Watch releases.",
            clientRequestId: "human-offer-1",
          });
          decodeWire(WS_METHODS.botOffersConfirm, confirmed);
          assert.equal(confirmed.outcome, "created");
          assert.equal(confirmed.offer.state, "created");
          assert.equal(confirmed.bot?.name, "Release Bot");
          const createdBotId = confirmed.bot!.botId;

          const replay = yield* client[WS_METHODS.botOffersConfirm]({
            offerId,
            expectedPreviewDigest: "any-digest-is-ignored-for-created-offers",
            clientRequestId: "human-offer-other-request",
          });
          decodeWire(WS_METHODS.botOffersConfirm, replay);
          assert.equal(replay.outcome, "replayed");
          assert.equal(replay.bot?.botId, createdBotId);

          const changes = yield* client[WS_METHODS.botChangesList]({
            sinceSeq: 0,
            botId: proposer.bot.botId,
          });
          decodeWire(WS_METHODS.botChangesList, changes);
          const offerChanges = changes.changes.filter(
            (change) => change.resourceKind === "bot_offer" && change.resourceId === offerId,
          );
          assert.lengthOf(offerChanges, 2);

          yield* client[WS_METHODS.botDelete]({ botId: createdBotId });
          const afterDelete = yield* client[WS_METHODS.botOffersGet]({ offerId });
          decodeWire(WS_METHODS.botOffersGet, afterDelete);
          assert.equal(afterDelete.offer.state, "created");
          assert.isFalse(afterDelete.offer.createdBotExists);
          assert.equal(afterDelete.offer.createdBotId, createdBotId);
          const replayAfterDelete = yield* client[WS_METHODS.botOffersConfirm]({
            offerId,
            expectedPreviewDigest: "any-digest",
            clientRequestId: "human-offer-after-delete",
          });
          assert.equal(replayAfterDelete.outcome, "replayed");
          assert.isNull(replayAfterDelete.bot);
          const dismissAfterDelete = yield* client[WS_METHODS.botOffersDismiss]({ offerId });
          decodeWire(WS_METHODS.botOffersDismiss, dismissAfterDelete);
          assert.equal(dismissAfterDelete.outcome, "already_created");
          assert.equal(dismissAfterDelete.offer.state, "created");
        }),
      { nativeConversation: true },
    );

    // Read scope can read and preview but cannot mutate; no scope is refused entirely.
    yield* withBotWsClient([AuthOrchestrationReadScope], ({ client }) =>
      Effect.gen(function* () {
        const getExit = yield* Effect.exit(
          client[WS_METHODS.botOffersGet]({ offerId: "bot-offer:missing" }),
        );
        expectFailureTag(getExit, "BotNotFoundError");
        const confirmExit = yield* Effect.exit(
          client[WS_METHODS.botOffersConfirm]({
            offerId: "bot-offer:missing",
            expectedPreviewDigest: "digest",
          }),
        );
        expectFailureTag(confirmExit, "EnvironmentAuthorizationError");
        const dismissExit = yield* Effect.exit(
          client[WS_METHODS.botOffersDismiss]({ offerId: "bot-offer:missing" }),
        );
        expectFailureTag(dismissExit, "EnvironmentAuthorizationError");
      }),
    );
    yield* withBotWsClient([], ({ client }) =>
      Effect.gen(function* () {
        const getExit = yield* Effect.exit(
          client[WS_METHODS.botOffersGet]({ offerId: "bot-offer:missing" }),
        );
        expectFailureTag(getExit, "EnvironmentAuthorizationError");
        const previewExit = yield* Effect.exit(
          client[WS_METHODS.botOffersPreview]({ offerId: "bot-offer:missing" }),
        );
        expectFailureTag(previewExit, "EnvironmentAuthorizationError");
      }),
    );
  }),
);

it.effect(
  "bots.update saves independent nullable Bot/Worker model defaults and Bot get/list/workspace return them with a legacy Home hint",
  () =>
    withBotWsClient(
      [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      ({ client }) =>
        Effect.gen(function* () {
          const created = yield* client[WS_METHODS.botCreate]({
            name: "Defaults RPC Bot",
            clientRequestId: "model-defaults-rpc-create",
          });
          decodeWire(WS_METHODS.botCreate, created);
          const botId = created.bot.botId;
          const database = yield* BotDatabase.BotDatabase;
          const legacySelection = {
            instanceId: ProviderInstanceId.make("codex"),
            model: "legacy-gpt",
          };
          yield* database.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) => sql`
              UPDATE chats
              SET metadata_json = ${JSON.stringify({ modelSelection: legacySelection })}
              WHERE chat_id = ${created.homeChat.chatId}
            `,
            ),
          );

          const withLegacy = yield* client[WS_METHODS.botGet]({ botId });
          decodeWire(WS_METHODS.botGet, withLegacy);
          assert.deepStrictEqual(withLegacy.bot.botDefaultModelSelection, legacySelection);
          assert.equal("workerDefaultModelSelection" in withLegacy.bot, false);

          const workerSelection = {
            instanceId: ProviderInstanceId.make("codex"),
            model: "worker-gpt",
            options: [{ id: "reasoningEffort", value: "high" as const }],
          };
          const saved = yield* client[WS_METHODS.botUpdate]({
            botId,
            workerDefaultModelSelection: workerSelection,
          });
          decodeWire(WS_METHODS.botUpdate, saved);
          assert.deepStrictEqual(saved.bot.workerDefaultModelSelection, workerSelection);
          assert.deepStrictEqual(saved.bot.botDefaultModelSelection, legacySelection);

          const listed = yield* client[WS_METHODS.botList]({});
          decodeWire(WS_METHODS.botList, listed);
          const listedBot = listed.bots.find((candidate) => candidate.botId === botId);
          assert.deepStrictEqual(listedBot?.workerDefaultModelSelection, workerSelection);
          assert.deepStrictEqual(listedBot?.botDefaultModelSelection, legacySelection);

          const workspace = yield* client[WS_METHODS.botWorkspaceGet]({ botId });
          decodeWire(WS_METHODS.botWorkspaceGet, workspace);
          assert.deepStrictEqual(workspace.bot.workerDefaultModelSelection, workerSelection);
          assert.deepStrictEqual(workspace.bot.botDefaultModelSelection, legacySelection);

          const resetBot = yield* client[WS_METHODS.botUpdate]({
            botId,
            botDefaultModelSelection: null,
          });
          decodeWire(WS_METHODS.botUpdate, resetBot);
          assert.isNull(resetBot.bot.botDefaultModelSelection);
          assert.deepStrictEqual(resetBot.bot.workerDefaultModelSelection, workerSelection);

          const explicitSelection = {
            instanceId: ProviderInstanceId.make("codex"),
            model: "new-gpt",
          };
          const explicit = yield* client[WS_METHODS.botUpdate]({
            botId,
            botDefaultModelSelection: explicitSelection,
          });
          decodeWire(WS_METHODS.botUpdate, explicit);
          assert.deepStrictEqual(explicit.bot.botDefaultModelSelection, explicitSelection);
          const kept = yield* client[WS_METHODS.botUpdate]({
            botId,
            workerDefaultModelSelection: null,
          });
          decodeWire(WS_METHODS.botUpdate, kept);
          assert.isNull(kept.bot.workerDefaultModelSelection);
          assert.deepStrictEqual(kept.bot.botDefaultModelSelection, explicitSelection);
        }),
      { nativeConversation: true },
    ),
);

it.effect(
  "sendBotThreadTurn conversation branch consumes the effective Bot default for idle and queued turns without overriding an active run",
  () => {
    const sendCalls: Array<Record<string, unknown>> = [];
    const nativeRuns: Record<
      string,
      { readonly status: string; readonly latestRunId: string | null }
    > = {};
    return withBotWsClient(
      stage2Scopes,
      ({ client }) =>
        Effect.gen(function* () {
          const created = yield* client[WS_METHODS.botCreate]({
            name: "Turn Model Bot",
            clientRequestId: "turn-model-create",
            modelSelection: {
              instanceId: ProviderInstanceId.make("codex"),
              model: "model-a",
            },
          });
          decodeWire(WS_METHODS.botCreate, created);
          const botId = created.bot.botId;
          const threadId = created.homeChat.threadId;
          assert.isNotNull(threadId);
          if (threadId === null || threadId === undefined) return;
          const repository = yield* BotRepository.BotRepository;
          const later = {
            instanceId: ProviderInstanceId.make("codex"),
            model: "model-b",
            options: [{ id: "reasoningEffort", value: "high" as const }],
          };
          yield* repository.updateBot({
            botId,
            modelPreferences: { botDefaultModelSelection: later },
          });
          const conversation = yield* BotConversationRuntime.BotConversationService;
          const threadManagement = yield* ThreadManagementService.ThreadManagementService;
          const threadControl = yield* ThreadControlStore.ThreadControlStore;
          const send = (suffix: string, mode: "auto" | "queue") =>
            BotRuntimeLayer.sendBotThreadTurn(
              { threadManagement, threadControl, conversation },
              {
                environmentId,
                botId,
                threadId: String(threadId),
                text: `turn ${suffix}`,
                commandId: `turn-model-${suffix}`,
                messageId: `turn-model-message-${suffix}`,
                mode,
                createdBy: "agent",
                allowInitialBind: false,
              },
            );

          yield* send("idle", "auto");
          assert.deepEqual(sendCalls.at(-1)?.modelSelection, later);

          nativeRuns[String(threadId)] = { status: "running", latestRunId: "run-active" };
          yield* send("active-auto", "auto");
          assert.isUndefined(sendCalls.at(-1)?.modelSelection);

          yield* send("active-queue", "queue");
          assert.deepEqual(sendCalls.at(-1)?.modelSelection, later);
        }),
      { nativeConversation: true, sendCalls, nativeRuns },
    );
  },
);

it.effect(
  "local coordinator turn runner resolves Bot defaults for new and existing chats, honors a deliberate override, and queues an active run",
  () => {
    const sendCalls: Array<Record<string, unknown>> = [];
    const nativeRuns: Record<
      string,
      { readonly status: string; readonly latestRunId: string | null }
    > = {};
    return withBotWsClient(
      stage2Scopes,
      ({ client }) =>
        Effect.gen(function* () {
          const selection = (model: string) => ({
            instanceId: ProviderInstanceId.make("codex"),
            model,
          });
          const created = yield* client[WS_METHODS.botCreate]({
            name: "Local Turn Model Bot",
            clientRequestId: "local-turn-model-create",
            modelSelection: selection("local-model-a"),
          });
          decodeWire(WS_METHODS.botCreate, created);
          const botId = created.bot.botId;
          const homeChatId = created.homeChat.chatId;
          const homeThreadId = created.homeChat.threadId;
          assert.isNotNull(homeThreadId);
          if (homeThreadId === null || homeThreadId === undefined) return;
          const repository = yield* BotRepository.BotRepository;
          const database = yield* BotDatabase.BotDatabase;
          const conversation = yield* BotConversationRuntime.BotConversationService;
          const later = {
            ...selection("local-model-b"),
            options: [{ id: "reasoningEffort", value: "high" as const }],
          };
          yield* repository.updateBot({
            botId,
            modelPreferences: { botDefaultModelSelection: later },
          });
          const run = (suffix: string, chatId = homeChatId) =>
            BotRuntimeLayer.executeBotTurnOnActiveCoordinator({
              botId,
              chatId,
              text: `local turn ${suffix}`,
              commandId: `local-turn-model-${suffix}`,
              source: "automation",
            });

          const homeTurn = yield* run("home");
          assert.equal(homeTurn.executedOnMachineId, String(environmentId));
          assert.deepEqual(sendCalls.at(-1)?.modelSelection, later);
          assert.equal(sendCalls.at(-1)?.mode, "queue");

          const side = yield* conversation.openSideChat({ botId, title: "Model side chat" });
          yield* run("side", side.chat.chatId);
          assert.deepEqual(sendCalls.at(-1)?.modelSelection, later);

          const override = selection("local-model-override");
          yield* database.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) => sql`
                UPDATE chats
                SET metadata_json = ${JSON.stringify({
                  modelSelection: override,
                  modelSelectionExplicit: true,
                })}
                WHERE chat_id = ${homeChatId}
              `,
            ),
          );
          yield* run("override");
          assert.deepEqual(sendCalls.at(-1)?.modelSelection, override);

          nativeRuns[String(homeThreadId)] = {
            status: "running",
            latestRunId: "run-local-active",
          };
          yield* run("active");
          assert.equal(sendCalls.at(-1)?.mode, "queue");
          assert.deepEqual(sendCalls.at(-1)?.modelSelection, override);
          assert.lengthOf(
            sendCalls.filter((call) => call["type"] === "run.interrupt"),
            0,
          );
        }),
      { nativeConversation: true, sendCalls, nativeRuns },
    );
  },
);
