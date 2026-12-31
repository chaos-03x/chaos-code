// oxlint-disable effecttsgo/node-builtin-import -- backup fixtures inspect restored SQLite directly.
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as CommandReceiptStore from "../../orchestration-v2/CommandReceiptStore.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../../mcp/McpToolAccess.testkit.ts";
import * as PeerLinks from "../../peer/PeerLinks.ts";
import * as Scheduler from "../../scheduling/Scheduler.ts";
import * as BotAutomationService from "../automations/BotAutomationService.ts";
import * as BotBackup from "../backup/BotBackupService.ts";
import * as ThreadControlStore from "../control/ThreadControlStore.ts";
import * as BotHandoffService from "../handoff/BotHandoffService.ts";
import * as BotMcpService from "../mcp/BotMcpService.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotAnswerService from "../runtime/BotAnswerService.ts";
import * as BotRuntimeLayer from "../runtime/BotRuntimeLayer.ts";
import * as BotService from "../runtime/BotService.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotSchema from "../store/BotSchema.ts";
import * as BotItemReassignment from "./BotItemReassignment.ts";

const HOME_ENV = "env-home-reassign";
const createdAt = "2027-01-01T00:00:00.000Z";

const envLayer = Layer.succeed(
  ServerEnvironment.ServerEnvironment,
  ServerEnvironment.ServerEnvironment.of({
    getEnvironmentId: Effect.succeed("env-home-reassign" as never),
    getDescriptor: Effect.succeed({ environmentId: HOME_ENV } as never),
  }),
);

const repositoryLayer = (stateDir: string) => {
  const database = BotPersistence.layerBotDatabase(stateDir, BotSchema.BOT_FULL_MIGRATIONS).pipe(
    Layer.provide(NodeServices.layer),
  );
  return BotRepository.layer.pipe(Layer.provideMerge(database), Layer.provideMerge(envLayer));
};

const withRepository = <A, E>(
  use: (
    stateDir: string,
  ) => Effect.Effect<A, E, BotRepository.BotRepository | BotPersistence.BotDatabase>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bot-reassign-" });
    return yield* use(stateDir).pipe(
      Effect.provide(repositoryLayer(stateDir)),
      Effect.ensuring(fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore)),
    );
  }).pipe(Effect.provide(NodeServices.layer));

type DeleteBlocker = BotRepository.BotDeleteBlocker;

const deleteBlockers = (error: BotRepository.BotDeleteBlockedError): ReadonlyArray<DeleteBlocker> =>
  error.blockers as ReadonlyArray<DeleteBlocker>;

const blockersOfKind = <K extends DeleteBlocker["kind"]>(
  error: BotRepository.BotDeleteBlockedError,
  kind: K,
): ReadonlyArray<Extract<DeleteBlocker, { readonly kind: K }>> =>
  deleteBlockers(error).filter(
    (blocker): blocker is Extract<DeleteBlocker, { readonly kind: K }> => blocker.kind === kind,
  );

const reassign = (input: {
  readonly itemId: string;
  readonly expectedVersion: number;
  readonly target: Parameters<BotRepository.BotRepository["Service"]["reassignItem"]>[0]["target"];
  readonly note?: string | null;
  readonly clientRequestId?: string;
  readonly actorKind?: "owner" | "bot";
  readonly actorId?: string;
}) =>
  Effect.gen(function* () {
    const repository = yield* BotRepository.BotRepository;
    return yield* repository.reassignItem({
      itemId: input.itemId,
      expectedVersion: input.expectedVersion,
      target: input.target,
      ...(input.note === undefined ? {} : { note: input.note }),
      ...(input.clientRequestId === undefined ? {} : { clientRequestId: input.clientRequestId }),
      callerNamespace: input.actorKind === "bot" ? `bot:${input.actorId ?? ""}` : "ws:owner",
      actor:
        input.actorKind === "bot"
          ? { kind: "bot", id: input.actorId ?? "" }
          : { kind: "owner", id: "ws:owner" },
    });
  });

it.effect("reassigns A -> owner -> B -> A preserving data, links and aliases", () =>
  withRepository((stateDir) =>
    Effect.gen(function* () {
      const repository = yield* BotRepository.BotRepository;
      const database = yield* BotPersistence.BotDatabase;
      const botA = yield* repository.createBot({
        name: "Alpha",
        projectBindings: [{ projectId: "p-a", workspaceRoot: "/workspace/alpha" }],
      });
      const botB = yield* repository.createBot({ name: "Beta" });
      const homeA = yield* repository.getHomeChat(botA.botId);
      const homeB = yield* repository.getHomeChat(botB.botId);
      const item = yield* repository.createItem({
        botId: botA.botId,
        chatId: homeA.chatId,
        title: "Ship release",
        description: "Cut and publish the release",
        doneMeans: "Release is live",
        status: "working",
        snoozedUntil: "2027-02-01T00:00:00.000Z",
      });
      const itemId = item.itemId;
      const itemNumber = item.number;
      yield* repository.addItemComment({
        itemId,
        authorKind: "owner",
        body: "Keep this comment",
      });
      yield* repository.linkItemResource({
        itemId,
        kind: "file",
        ref: "./docs/spec.md",
      });
      yield* repository.linkItemResource({
        itemId,
        kind: "file",
        ref: "/abs/already.md",
      });
      yield* repository.linkItemResource({
        itemId,
        kind: "pr",
        ref: "owner/repo#7",
      });
      yield* repository.upsertWait({
        waitId: "wait-open",
        botId: botA.botId,
        itemId,
        kind: "decision",
        reason: "Which channel?",
      });

      // A -> owner: hosting bot stays A, no Bot wake, snooze stays.
      const toOwner = yield* reassign({
        itemId,
        expectedVersion: 1,
        target: { kind: "owner" },
        note: "Owner will drive this",
        clientRequestId: "step-owner",
      });
      assert.isFalse(toOwner.unchanged);
      assert.equal(toOwner.item.botId, botA.botId);
      assert.equal(toOwner.item.assigneeKind, "owner");
      assert.equal(toOwner.item.chatId, homeA.chatId);
      assert.equal(toOwner.item.version, 2);
      assert.equal(toOwner.handoffStatus, "none");
      assert.equal(toOwner.item.snoozedUntil, "2027-02-01T00:00:00.000Z");
      assert.lengthOf(toOwner.item.assignmentEvents ?? [], 1);

      const extActionsAfterOwner = yield* database.transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) =>
            sql<{ readonly action_id: string }>`
              SELECT action_id FROM bot_outbox_actions
              WHERE item_id = ${itemId} AND command_type = 'item.reassign.notify'
            `,
        ),
      );
      assert.lengthOf(extActionsAfterOwner, 0);

      // Old hosting Bot cannot write while owner-assigned.
      const deniedOwner = yield* Effect.flip(
        reassign({
          itemId,
          expectedVersion: 2,
          target: { kind: "bot", botId: botB.botId },
          actorKind: "bot",
          actorId: botA.botId,
        }),
      );
      assert.equal(deniedOwner._tag, "BotItemReassignmentRejectedError");
      if (deniedOwner._tag === "BotItemReassignmentRejectedError") {
        assert.equal(deniedOwner.code, "item_not_assigned_to_bot");
      }

      // owner -> B: clears snooze, anchors relative file link to A's workspace, emits event.
      const toB = yield* reassign({
        itemId,
        expectedVersion: 2,
        target: { kind: "bot", botId: botB.botId },
        note: "Beta, please finish",
        clientRequestId: "step-b",
      });
      assert.equal(toB.item.botId, botB.botId);
      assert.equal(toB.item.assigneeKind, "bot");
      assert.equal(toB.item.chatId, homeB.chatId);
      assert.equal(toB.item.number, itemNumber);
      assert.equal(toB.item.version, 3);
      assert.isNull(toB.item.snoozedUntil);
      assert.equal(toB.item.status, "working");
      assert.equal(toB.item.doneMeans, "Release is live");
      assert.equal(toB.handoffStatus, "waiting_to_notify");
      assert.isNotNull(toB.event);
      assert.equal(toB.event?.fromAssigneeKind, "owner");
      assert.equal(toB.event?.toBotId, botB.botId);
      assert.equal(toB.event?.note, "Beta, please finish");
      assert.equal(toB.enqueuedActionId, `item-reassign:${itemId}:3`);

      const linksB = yield* repository.listItemLinks(itemId);
      const fileRefs = linksB.filter((link) => link.kind === "file").map((link) => link.ref);
      assert.include(fileRefs, "/workspace/alpha/docs/spec.md");
      assert.include(fileRefs, "/abs/already.md");
      assert.notInclude(fileRefs, "./docs/spec.md");
      assert.isTrue(linksB.some((link) => link.kind === "pr" && link.ref === "owner/repo#7"));

      const commentsAfterB = yield* repository.listItemComments(itemId);
      assert.lengthOf(commentsAfterB, 1);
      const waitsAfterB = yield* repository.listActiveWaits({ itemId });
      assert.lengthOf(waitsAfterB, 1);

      // Exactly one pending notification outbox action for B.
      const outbox = yield* database.transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) =>
            sql<{
              readonly action_id: string;
              readonly bot_id: string;
              readonly status: string;
              readonly authority: string;
              readonly payload_json: string;
              readonly idempotency_key: string;
            }>`
              SELECT action_id, bot_id, status, authority, payload_json, idempotency_key
              FROM bot_outbox_actions
              WHERE item_id = ${itemId} AND command_type = 'item.reassign.notify'
              ORDER BY created_at ASC
            `,
        ),
      );
      assert.lengthOf(outbox, 1);
      assert.equal(outbox[0]?.action_id, `item-reassign:${itemId}:3`);
      assert.equal(outbox[0]?.idempotency_key, `item.reassign:${itemId}:3`);
      assert.equal(outbox[0]?.bot_id, botB.botId);
      assert.equal(outbox[0]?.status, "pending");
      assert.equal(outbox[0]?.authority, "home");
      const payload = JSON.parse(outbox[0]?.payload_json ?? "{}") as Record<string, unknown>;
      assert.equal(payload["fromBotId"], botA.botId);
      assert.equal(payload["toBotId"], botB.botId);
      assert.equal(payload["toNumber"], itemNumber);

      // A's list no longer has it, B's list has it once, old A alias resolves to same item.
      assert.lengthOf(yield* repository.listItems(botA.botId), 0);
      const listB = yield* repository.listItems(botB.botId);
      assert.lengthOf(listB, 1);
      assert.equal(listB[0]?.itemId, itemId);
      assert.equal(listB[0]?.legacyAliases?.[0]?.botId, botA.botId);
      assert.equal(listB[0]?.legacyAliases?.[0]?.number, itemNumber);

      const oldAlias = yield* repository.getItemByReference({
        botId: botA.botId,
        number: itemNumber,
      });
      assert.equal(oldAlias.item.itemId, itemId);
      assert.equal(oldAlias.movedFrom?.botId, botA.botId);
      assert.equal(oldAlias.movedFrom?.number, itemNumber);
      assert.isAtLeast(oldAlias.assignmentEvents.length, 2);

      // Old A cannot write, update, comment or reassign through bot writes.
      const deniedReassign = yield* Effect.flip(
        reassign({
          itemId,
          expectedVersion: 3,
          target: { kind: "owner" },
          actorKind: "bot",
          actorId: botA.botId,
        }),
      );
      assert.equal(deniedReassign._tag, "BotItemReassignmentRejectedError");

      // B -> A reclaims A's original number, B loses the active item.
      const backToA = yield* reassign({
        itemId,
        expectedVersion: 3,
        target: { kind: "bot", botId: botA.botId },
        clientRequestId: "step-a",
      });
      assert.equal(backToA.item.botId, botA.botId);
      assert.equal(backToA.item.number, itemNumber);
      assert.equal(backToA.item.chatId, homeA.chatId);
      assert.equal(backToA.item.version, 4);
      assert.lengthOf(yield* repository.listItems(botB.botId), 0);
      assert.lengthOf(yield* repository.listItems(botA.botId), 1);
      // Previous pending handoff to B is cancelled; new handoff to A is pending.
      const outboxAfter = yield* database.transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) =>
            sql<{ readonly action_id: string; readonly status: string }>`
              SELECT action_id, status FROM bot_outbox_actions
              WHERE item_id = ${itemId} AND command_type = 'item.reassign.notify'
              ORDER BY action_id ASC
            `,
        ),
      );
      const byId = new Map(outboxAfter.map((row) => [row.action_id, row.status]));
      assert.equal(byId.get(`item-reassign:${itemId}:3`), "cancelled");
      assert.equal(byId.get(`item-reassign:${itemId}:4`), "pending");
      void stateDir;
    }),
  ),
);

it.effect(
  "guards closed items, no-ops, closed target chat fallback and legacy alias preservation",
  () =>
    withRepository(() =>
      Effect.gen(function* () {
        const repository = yield* BotRepository.BotRepository;
        const botA = yield* repository.createBot({ name: "Alpha" });
        const botB = yield* repository.createBot({ name: "Beta" });
        const homeB = yield* repository.getHomeChat(botB.botId);
        const sideB = yield* repository.createChat({ botId: botB.botId, kind: "side" });
        const item = yield* repository.createItem({
          botId: botA.botId,
          title: "Closed work",
        });
        const closed = yield* repository.updateItem({
          itemId: item.itemId,
          status: "done",
          closeNote: "Done",
        });
        const rejected = yield* Effect.flip(
          reassign({
            itemId: item.itemId,
            expectedVersion: closed.version,
            target: { kind: "bot", botId: botB.botId },
          }),
        );
        assert.equal(rejected._tag, "BotItemReassignmentRejectedError");
        if (rejected._tag === "BotItemReassignmentRejectedError") {
          assert.equal(rejected.code, "item_closed");
          assert.include(rejected.reason.toLowerCase(), "reopen");
        }

        // Reopen and assign to B on an explicit side chat.
        const reopened = yield* repository.updateItem({
          itemId: item.itemId,
          expectedVersion: closed.version,
          status: "working",
        });
        const toB = yield* reassign({
          itemId: item.itemId,
          expectedVersion: reopened.version,
          target: { kind: "bot", botId: botB.botId, chatId: sideB.chatId },
        });
        assert.equal(toB.item.chatId, sideB.chatId);
        // Same assignee + same chat is a no-op (no new version/event/outbox).
        const noop = yield* reassign({
          itemId: item.itemId,
          expectedVersion: toB.item.version,
          target: { kind: "bot", botId: botB.botId, chatId: sideB.chatId },
        });
        assert.isTrue(noop.unchanged);
        assert.isNull(noop.event);
        assert.equal(noop.item.version, toB.item.version);

        // Owner -> return same bot after its chat closed falls back to open Home chat.
        const owner = yield* reassign({
          itemId: item.itemId,
          expectedVersion: toB.item.version,
          target: { kind: "owner" },
        });
        yield* repository.closeChat(sideB.chatId);
        const back = yield* reassign({
          itemId: item.itemId,
          expectedVersion: owner.item.version,
          target: { kind: "bot", botId: botB.botId },
        });
        assert.equal(back.item.chatId, homeB.chatId);

        // A target Bot that is paused or archived is rejected before changes.
        yield* repository.updateBot({ botId: botB.botId, status: "paused" });
        const paused = yield* Effect.flip(
          reassign({
            itemId: item.itemId,
            expectedVersion: back.item.version,
            target: { kind: "bot", botId: botB.botId },
          }),
        );
        assert.equal(paused._tag, "BotItemReassignmentRejectedError");
        if (paused._tag === "BotItemReassignmentRejectedError") {
          assert.equal(paused.code, "target_bot_paused");
        }
      }),
    ),
);

it.effect(
  "worker report wakes survive ordinary edits but stale round-one wakes are rejected after A -> B -> A",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bot-worker-version-" });
      const sent: Array<ThreadManagementService.ThreadManagementSendInput> = [];
      const threadLayer = Layer.effect(
        ThreadManagementService.ThreadManagementService,
        Effect.gen(function* () {
          const base = yield* ThreadManagementService.ThreadManagementService;
          return ThreadManagementService.ThreadManagementService.of({
            ...base,
            sendToThread: (input) =>
              Effect.gen(function* () {
                sent.push(input);
                const receipts = Option.getOrUndefined(
                  yield* Effect.serviceOption(CommandReceiptStore.CommandReceiptStoreV2),
                );
                if (receipts !== undefined) {
                  yield* receipts
                    .upsert({
                      commandId: input.commandId,
                      threadId: input.threadId,
                      commandType: "message.dispatch",
                      acceptedAt: yield* DateTime.now,
                      resultSequence: 1,
                      status: "accepted",
                      error: null,
                    })
                    .pipe(Effect.ignore);
                }
                return {
                  dispatch: { replayed: false, sequence: 0, storedEvents: [] } as never,
                  message: {
                    id: input.messageId,
                    threadId: input.threadId,
                    runId: "run:worker-version",
                  } as never,
                  run: { id: "run:worker-version", threadId: input.threadId } as never,
                  turnItem: null,
                  delivery: "queued" as const,
                } satisfies ThreadManagementService.ThreadManagementSendResult;
              }),
          });
        }),
      ).pipe(Layer.provide(McpToolAccessTestkit.liveThreadsLayer));
      const runtimeLayer = BotRuntimeLayer.layerWithOptions({
        stateDir,
        disabled: false,
      }).pipe(
        Layer.provideMerge(envLayer),
        Layer.provideMerge(threadLayer),
        Layer.provideMerge(
          CommandReceiptStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
        ),
        Layer.provideMerge(NodeServices.layer),
        Layer.orDie,
      );
      yield* Effect.gen(function* () {
        const repository = yield* BotRepository.BotRepository;
        const database = yield* BotPersistence.BotDatabase;
        const handoff = yield* BotHandoffService.BotHandoffService;
        const environmentId = EnvironmentId.make(HOME_ENV);
        const botA = yield* repository.createBot({ name: "Alpha" });
        const botB = yield* repository.createBot({ name: "Beta" });
        const homeA = yield* repository.getHomeChat(botA.botId);
        const threadA = ThreadId.make("thread-worker-version-a");
        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql`
              INSERT INTO chat_bindings (
                chat_id, generation, bot_id, environment_id, thread_id, status,
                operation_id, is_current, failure_json, created_at, updated_at
              ) VALUES (
                ${homeA.chatId}, 1, ${botA.botId}, ${HOME_ENV}, ${String(threadA)},
                'ready', NULL, 1, NULL, ${createdAt}, ${createdAt}
              )
            `,
          ),
        );
        const seedWorker = (
          workerId: string,
          itemId: string,
          bindingId: string,
          threadId: string,
        ) =>
          database.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              Effect.gen(function* () {
                yield* sql`
                  INSERT INTO bot_workers (
                    worker_id, idempotency_key, bot_id, item_id, chat_id, origin_chat_id,
                    worker_environment_id, worker_thread_id, target_environment_id, dispatch_id,
                    command_id, command_type, binding_id, outbox_action_id, bot_epoch,
                    control_version, dispatch_status, attachments_json, payload_json,
                    created_at, updated_at
                  ) VALUES (
                    ${workerId}, ${workerId}, ${botA.botId}, ${itemId}, ${homeA.chatId},
                    ${homeA.chatId}, ${HOME_ENV}, ${threadId}, ${HOME_ENV}, ${`dispatch-${workerId}`},
                    ${`cmd-${workerId}`}, 'bot.worker.dispatch', ${bindingId}, '', 1, 1,
                    'launched', '[]', '{}', ${createdAt}, ${createdAt}
                  )
                `;
                yield* sql`
                  INSERT INTO bot_thread_control (
                    environment_id, thread_id, state, bot_id, binding_id, control_version, updated_at
                  ) VALUES (
                    ${HOME_ENV}, ${threadId}, 'bot_managed', ${botA.botId}, ${bindingId}, 1,
                    ${createdAt}
                  )
                `;
              }),
            ),
          );
        // An ordinary item edit does not change latestAssignmentVersion; the wake survives.
        const itemEdit = yield* repository.createItem({
          botId: botA.botId,
          chatId: homeA.chatId,
          title: "Editable worker item",
        });
        yield* seedWorker("worker-edit", itemEdit.itemId, "binding-edit", "thread-edit");
        const editReport = yield* handoff.routeWorkerReport({
          botId: botA.botId,
          workerId: "worker-edit",
          kind: "completed",
          clientRequestId: "report-edit",
          body: "Finished before edit",
        });
        assert.isTrue(editReport.ok);
        yield* repository.updateItem({
          itemId: itemEdit.itemId,
          expectedVersion: 1,
          title: "Edited worker item",
        });
        yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
        assert.lengthOf(sent, 1);
        assert.equal(String(sent[0]?.threadId), String(threadA));
        // A -> B -> A advances latestAssignmentVersion; the round-one wake is now stale.
        const itemRoundTrip = yield* repository.createItem({
          botId: botA.botId,
          chatId: homeA.chatId,
          title: "Round trip worker item",
        });
        yield* seedWorker("worker-stale", itemRoundTrip.itemId, "binding-stale", "thread-stale");
        const staleReport = yield* handoff.routeWorkerReport({
          botId: botA.botId,
          workerId: "worker-stale",
          kind: "completed",
          clientRequestId: "report-stale",
          body: "Round one report",
        });
        assert.isTrue(staleReport.ok);
        const moved = yield* repository.reassignItem({
          itemId: itemRoundTrip.itemId,
          expectedVersion: 1,
          target: { kind: "bot", botId: botB.botId },
          callerNamespace: "ws:owner",
          actor: { kind: "owner", id: "ws:owner" },
        });
        yield* repository.reassignItem({
          itemId: itemRoundTrip.itemId,
          expectedVersion: moved.item.version,
          target: { kind: "bot", botId: botA.botId },
          callerNamespace: "ws:owner",
          actor: { kind: "owner", id: "ws:owner" },
        });
        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql`
              DELETE FROM bot_outbox_actions
              WHERE item_id = ${itemRoundTrip.itemId}
                AND command_type = 'item.reassign.notify'
            `,
          ),
        );
        yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
        assert.lengthOf(sent, 1);
        const staleWake = yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{ readonly status: string; readonly last_error: string | null }>`
                SELECT status, last_error
                FROM bot_outbox_actions
                WHERE item_id = ${itemRoundTrip.itemId}
                  AND command_type = 'worker.report'
                LIMIT 1
              `,
          ),
        );
        assert.equal(staleWake[0]?.status, "rejected");
        assert.include(staleWake[0]?.last_error ?? "", "stale_reassignment_version");
      }).pipe(Effect.provide(runtimeLayer));
      yield* fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "remote coordinator forwarding resolves B's current open chat for reassign and worker-report wakes",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bot-remote-forward-" });
      const REMOTE_ENV = "env-remote-coordinator";
      const peerRequests: Array<{
        readonly url: string;
        readonly body: Record<string, unknown>;
      }> = [];
      const peerFetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const rawBody = typeof init?.body === "string" ? init.body : "";
        const body = rawBody.length > 0 ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
        peerRequests.push({ url, body });
        if (url.endsWith("/bot-switch/run-status")) {
          return new Response(
            JSON.stringify({
              state: "readable",
              threadId: typeof body.threadId === "string" ? body.threadId : "",
              runs: [{ id: "run-remote-forward", status: "completed" }],
              messages: [],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        const botId = typeof body.botId === "string" ? body.botId : "";
        const target =
          typeof body.target === "object" && body.target !== null
            ? (body.target as { readonly chatId?: unknown })
            : {};
        const chatId = typeof target.chatId === "string" ? target.chatId : "";
        const response = {
          ok: true,
          machineId: REMOTE_ENV,
          botId,
          botEpoch: typeof body.expectedEpoch === "number" ? body.expectedEpoch : 2,
          chatId,
          threadId: `thread-remote-${chatId}`,
          generation: 1,
          runId: "run-remote-forward",
          replyText: "Forwarded reply",
          settlement: "completed",
          settlementCompletedAt: "2027-01-01T00:00:01.000Z",
          events: [],
        };
        return new Response(JSON.stringify(response), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch;
      const peerLinksLayer = Layer.succeed(
        PeerLinks.PeerLinks,
        PeerLinks.PeerLinks.of({
          resolve: () =>
            Effect.succeed({
              link: {} as never,
              url: "http://peer.test",
              token: "peer-token",
              capabilities: {} as never,
              fetchImpl: peerFetch,
            }),
        } as unknown as PeerLinks.PeerLinks["Service"]),
      );
      const runtimeLayer = BotRuntimeLayer.layerWithOptions({
        stateDir,
        disabled: false,
      }).pipe(
        Layer.provideMerge(envLayer),
        Layer.provideMerge(McpToolAccessTestkit.liveThreadsLayer),
        Layer.provideMerge(
          CommandReceiptStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
        ),
        Layer.provideMerge(peerLinksLayer),
        Layer.provideMerge(NodeServices.layer),
        Layer.orDie,
      );
      yield* Effect.gen(function* () {
        const repository = yield* BotRepository.BotRepository;
        const database = yield* BotPersistence.BotDatabase;
        const handoff = yield* BotHandoffService.BotHandoffService;
        const environmentId = EnvironmentId.make(HOME_ENV);
        const botA = yield* repository.createBot({ name: "Alpha" });
        const botB = yield* repository.createBot({ name: "Beta" });
        const homeA = yield* repository.getHomeChat(botA.botId);
        const homeB = yield* repository.getHomeChat(botB.botId);
        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql`
              INSERT INTO bot_coordinator_state (
                bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
                active_switch_id, home_machine_id
              ) VALUES (
                ${botB.botId}, ${REMOTE_ENV}, 2, 'active', NULL, ${createdAt},
                'switch-remote-b', ${HOME_ENV}
              )
            `,
          ),
        );
        const bindChat = (botId: string, chatId: string, threadId: string) =>
          database.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql`
                INSERT INTO chat_bindings (
                  chat_id, generation, bot_id, environment_id, thread_id, status,
                  operation_id, is_current, failure_json, created_at, updated_at
                ) VALUES (
                  ${chatId}, 1, ${botId}, ${REMOTE_ENV}, ${threadId}, 'ready',
                  NULL, 1, NULL, ${createdAt}, ${createdAt}
                )
              `,
            ),
          );

        // Remote item.reassign.notify with a closed toChatId falls back to B's open Home chat.
        const item = yield* repository.createItem({
          botId: botA.botId,
          chatId: homeA.chatId,
          title: "Remote reassign notify",
        });
        const sideB = yield* repository.createChat({ botId: botB.botId, kind: "side" });
        yield* repository.reassignItem({
          itemId: item.itemId,
          expectedVersion: 1,
          target: { kind: "bot", botId: botB.botId, chatId: sideB.chatId },
          callerNamespace: "ws:owner",
          actor: { kind: "owner", id: "ws:owner" },
        });
        yield* repository.closeChat(sideB.chatId);
        yield* bindChat(botB.botId, homeB.chatId, "thread-remote-home-b");
        const executeRequests = () =>
          peerRequests.filter((request) => request.url.endsWith("/bot-switch/execute-turn"));
        yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
        assert.lengthOf(executeRequests(), 1);
        const reassignTarget = executeRequests()[0]?.body.target as
          | { readonly chatId?: string; readonly kind?: string }
          | undefined;
        assert.equal(reassignTarget?.chatId, homeB.chatId);
        assert.equal(reassignTarget?.kind, "home");

        // Remote worker-report wake routes to B's assigned side chat, never A's old worker chat.
        const sideB2 = yield* repository.createChat({ botId: botB.botId, kind: "side" });
        const item2 = yield* repository.createItem({
          botId: botA.botId,
          chatId: homeA.chatId,
          title: "Remote worker report",
        });
        yield* database.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            Effect.gen(function* () {
              yield* sql`
                INSERT INTO bot_workers (
                  worker_id, idempotency_key, bot_id, item_id, chat_id, origin_chat_id,
                  worker_environment_id, worker_thread_id, target_environment_id, dispatch_id,
                  command_id, command_type, binding_id, outbox_action_id, bot_epoch,
                  control_version, dispatch_status, attachments_json, payload_json,
                  created_at, updated_at
                ) VALUES (
                  'worker-remote', 'worker-remote', ${botA.botId}, ${item2.itemId},
                  ${homeA.chatId}, ${homeA.chatId}, ${HOME_ENV}, 'thread-remote-worker',
                  ${HOME_ENV}, 'dispatch-remote-worker', 'command-remote-worker',
                  'bot.worker.dispatch', 'binding-remote-worker', '', 1, 1, 'launched', '[]',
                  '{}', ${createdAt}, ${createdAt}
                )
              `;
              yield* sql`
                INSERT INTO bot_thread_control (
                  environment_id, thread_id, state, bot_id, binding_id, control_version, updated_at
                ) VALUES (
                  ${HOME_ENV}, 'thread-remote-worker', 'bot_managed', ${botA.botId},
                  'binding-remote-worker', 1, ${createdAt}
                )
              `;
            }),
          ),
        );
        yield* repository.reassignItem({
          itemId: item2.itemId,
          expectedVersion: 1,
          target: { kind: "bot", botId: botB.botId, chatId: sideB2.chatId },
          callerNamespace: "ws:owner",
          actor: { kind: "owner", id: "ws:owner" },
        });
        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql`
              DELETE FROM bot_outbox_actions
              WHERE item_id = ${item2.itemId}
                AND command_type = 'item.reassign.notify'
            `,
          ),
        );
        yield* bindChat(botB.botId, sideB2.chatId, "thread-remote-side-b2");
        const report = yield* handoff.routeWorkerReport({
          botId: botA.botId,
          workerId: "worker-remote",
          kind: "completed",
          clientRequestId: "remote-worker-report",
          body: "Remote worker finished",
        });
        assert.isTrue(report.ok);
        yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
        assert.lengthOf(executeRequests(), 2);
        const workerTarget = executeRequests()[1]?.body.target as
          | { readonly chatId?: string; readonly kind?: string }
          | undefined;
        assert.equal(workerTarget?.chatId, sideB2.chatId);
        assert.notEqual(workerTarget?.chatId, homeA.chatId);
      }).pipe(Effect.provide(runtimeLayer));
      yield* fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("same-Bot reassign without explicit chatId keeps its side chat as a no-op", () =>
  withRepository(() =>
    Effect.gen(function* () {
      const repository = yield* BotRepository.BotRepository;
      const database = yield* BotPersistence.BotDatabase;
      const botA = yield* repository.createBot({ name: "Alpha" });
      const homeA = yield* repository.getHomeChat(botA.botId);
      const sideA = yield* repository.createChat({ botId: botA.botId, kind: "side" });
      const item = yield* repository.createItem({
        botId: botA.botId,
        chatId: sideA.chatId,
        title: "Stay in side chat",
      });
      const before = yield* database.transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) =>
            sql<{ readonly events: number; readonly actions: number }>`
              SELECT
                (SELECT COUNT(*) FROM item_assignment_events WHERE item_id = ${item.itemId}) AS events,
                (SELECT COUNT(*) FROM bot_outbox_actions WHERE item_id = ${item.itemId}) AS actions
            `,
        ),
      );
      const same = yield* reassign({
        itemId: item.itemId,
        expectedVersion: 1,
        target: { kind: "bot", botId: botA.botId },
      });
      assert.isTrue(same.unchanged);
      assert.isNull(same.event);
      assert.isNull(same.enqueuedActionId);
      assert.equal(same.item.botId, botA.botId);
      assert.equal(same.item.chatId, sideA.chatId);
      assert.equal(same.item.version, item.version);
      const afterNoop = yield* database.transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) =>
            sql<{ readonly events: number; readonly actions: number }>`
              SELECT
                (SELECT COUNT(*) FROM item_assignment_events WHERE item_id = ${item.itemId}) AS events,
                (SELECT COUNT(*) FROM bot_outbox_actions WHERE item_id = ${item.itemId}) AS actions
            `,
        ),
      );
      assert.deepEqual(
        {
          events: Number(afterNoop[0]?.events),
          actions: Number(afterNoop[0]?.actions),
        },
        {
          events: Number(before[0]?.events),
          actions: Number(before[0]?.actions),
        },
      );
      // Only an explicit different target chat moves chats within the same Bot and keeps its number.
      const moved = yield* reassign({
        itemId: item.itemId,
        expectedVersion: same.item.version,
        target: { kind: "bot", botId: botA.botId, chatId: homeA.chatId },
      });
      assert.isFalse(moved.unchanged);
      assert.equal(moved.item.chatId, homeA.chatId);
      assert.equal(moved.item.number, item.number);
      assert.lengthOf(moved.item.legacyAliases ?? [], 0);
      assert.isAbove(moved.item.version, item.version);
      assert.equal(moved.event?.toBotId, botA.botId);
      assert.equal(moved.event?.toChatId, homeA.chatId);

      // Owner round-trip preserves the number and creates no spurious legacy aliases.
      const owner = yield* reassign({
        itemId: item.itemId,
        expectedVersion: moved.item.version,
        target: { kind: "owner" },
      });
      assert.equal(owner.item.number, 1);
      assert.lengthOf(owner.item.legacyAliases ?? [], 0);
      const roundTripped = yield* reassign({
        itemId: item.itemId,
        expectedVersion: owner.item.version,
        target: { kind: "bot", botId: botA.botId },
      });
      assert.equal(roundTripped.item.botId, botA.botId);
      assert.equal(roundTripped.item.number, 1);
      assert.lengthOf(roundTripped.item.legacyAliases ?? [], 0);
    }),
  ),
);

it.effect(
  "reassigning relative file links only anchors to a single unambiguous workspace root",
  () =>
    withRepository(() =>
      Effect.gen(function* () {
        const repository = yield* BotRepository.BotRepository;
        const database = yield* BotPersistence.BotDatabase;
        const target = yield* repository.createBot({ name: "Target" });
        const moveAndReadLinks = (sourceBotId: string, links: ReadonlyArray<string>) =>
          Effect.gen(function* () {
            const item = yield* repository.createItem({
              botId: sourceBotId,
              title: "Relative links",
            });
            for (const ref of links) {
              yield* repository.linkItemResource({ itemId: item.itemId, kind: "file", ref });
            }
            yield* reassign({
              itemId: item.itemId,
              expectedVersion: 1,
              target: { kind: "bot", botId: target.botId },
            });
            const stored = yield* repository.listItemLinks(item.itemId);
            return new Map(
              stored.filter((link) => link.kind === "file").map((link) => [link.ref, link.ref]),
            );
          });
        const linkRefs = (itemLinks: Map<string, string>) => [...itemLinks.keys()].sort();

        const multi = yield* repository.createBot({
          name: "Multi root",
          projectBindings: [
            { projectId: "p-one", workspaceRoot: "/workspace/one" },
            { projectId: "p-two", workspaceRoot: "/workspace/two" },
          ],
        });
        const multiLinks = yield* moveAndReadLinks(multi.botId, ["./notes/a.md"]);
        assert.deepEqual(linkRefs(multiLinks), ["./notes/a.md"]);

        const empty = yield* repository.createBot({ name: "Empty bindings" });
        const emptyLinks = yield* moveAndReadLinks(empty.botId, ["./notes/b.md"]);
        assert.deepEqual(linkRefs(emptyLinks), ["./notes/b.md"]);

        const single = yield* repository.createBot({
          name: "Single root",
          projectBindings: [{ projectId: "p-root", workspaceRoot: "/workspace/root" }],
        });
        const singleLinks = yield* moveAndReadLinks(single.botId, [
          "./notes/c.md",
          "C:\\repo\\file.ts",
          "\\\\server\\share\\file.ts",
        ]);
        assert.deepEqual(linkRefs(singleLinks), [
          "/workspace/root/notes/c.md",
          "C:\\repo\\file.ts",
          "\\\\server\\share\\file.ts",
        ]);

        // Project-id-only bindings look up projection_projects and stay untouched when absent
        // or ambiguous.
        const projectOnly = yield* repository.createBot({
          name: "Project lookup",
          projectBindings: [{ projectId: "proj-unique" }],
        });
        yield* database.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            Effect.gen(function* () {
              yield* sql`
                CREATE TABLE IF NOT EXISTS projection_projects (
                  project_id TEXT PRIMARY KEY,
                  workspace_root TEXT NOT NULL,
                  deleted_at TEXT
                )
              `;
              yield* sql`
                INSERT INTO projection_projects (project_id, workspace_root, deleted_at)
                VALUES
                  ('proj-unique', '/workspace/from-project', NULL),
                  ('proj-a', '/workspace/project-a', NULL),
                  ('proj-b', '/workspace/project-b', NULL)
              `;
            }),
          ),
        );
        const projectLinks = yield* moveAndReadLinks(projectOnly.botId, ["./src/file.ts"]);
        assert.deepEqual(linkRefs(projectLinks), ["/workspace/from-project/src/file.ts"]);

        const ambiguous = yield* repository.createBot({
          name: "Project ambiguous",
          projectBindings: [{ projectId: "proj-a" }, { projectId: "proj-b" }],
        });
        const ambiguousLinks = yield* moveAndReadLinks(ambiguous.botId, ["./src/other.ts"]);
        assert.deepEqual(linkRefs(ambiguousLinks), ["./src/other.ts"]);
      }),
    ),
);

it.effect("idempotent retries, concurrent version conflicts, numbering and creator replay", () =>
  withRepository(() =>
    Effect.gen(function* () {
      const repository = yield* BotRepository.BotRepository;
      const database = yield* BotPersistence.BotDatabase;
      const botA = yield* repository.createBot({ name: "Alpha" });
      const botB = yield* repository.createBot({ name: "Beta" });
      const itemA = yield* repository.createItem({
        botId: botA.botId,
        title: "Move me",
        clientRequestId: "shared-create",
      });
      const itemB = yield* repository.createItem({
        botId: botB.botId,
        title: "Other work",
        clientRequestId: "shared-create",
      });
      assert.equal(itemA.number, 1);
      assert.equal(itemB.number, 1);

      // Identical clientRequestId + number across A and B coexist; moving A allocates B #2.
      const moved = yield* reassign({
        itemId: itemA.itemId,
        expectedVersion: 1,
        target: { kind: "bot", botId: botB.botId },
        clientRequestId: "reassign-idem",
      });
      assert.equal(moved.item.number, 2);
      assert.isFalse(moved.replayed);

      const replay = yield* reassign({
        itemId: itemA.itemId,
        expectedVersion: 1,
        target: { kind: "bot", botId: botB.botId },
        clientRequestId: "reassign-idem",
      });
      assert.isTrue(replay.replayed);
      assert.equal(replay.event?.eventId, moved.event?.eventId);
      assert.equal(replay.enqueuedActionId, null);
      // No second wake/event/outbox action.
      const counts = yield* database.transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) =>
            sql<{ readonly events: number; readonly actions: number }>`
              SELECT
                (SELECT COUNT(*) FROM item_assignment_events WHERE item_id = ${itemA.itemId}) AS events,
                (SELECT COUNT(*) FROM bot_outbox_actions WHERE item_id = ${itemA.itemId}) AS actions
            `,
        ),
      );
      assert.equal(Number(counts[0]?.events), 1);
      assert.equal(Number(counts[0]?.actions), 1);

      const conflictDigest = yield* Effect.flip(
        reassign({
          itemId: itemA.itemId,
          expectedVersion: 1,
          target: { kind: "bot", botId: botB.botId },
          note: "different payload",
          clientRequestId: "reassign-idem",
        }),
      );
      assert.equal(conflictDigest._tag, "BotIdempotencyConflictError");

      // Concurrent reassigns from two clients both starting at version 1: one wins, one conflicts.
      const raced = yield* Effect.all(
        [
          reassign({
            itemId: itemB.itemId,
            expectedVersion: 1,
            target: { kind: "owner" },
            clientRequestId: "race-1",
          }).pipe(Effect.exit),
          reassign({
            itemId: itemB.itemId,
            expectedVersion: 1,
            target: { kind: "bot", botId: botA.botId },
            clientRequestId: "race-2",
          }).pipe(Effect.exit),
        ],
        { concurrency: "unbounded" },
      );
      const successes = raced.filter(Exit.isSuccess);
      const failures = raced.filter(Exit.isFailure);
      assert.lengthOf(successes, 1);
      assert.lengthOf(failures, 1);

      // Old A create replay returns current ownership (moved to B) and does not duplicate.
      const replayCreate = yield* repository.createItem({
        botId: botA.botId,
        title: "Move me",
        clientRequestId: "shared-create",
      });
      assert.equal(replayCreate.itemId, itemA.itemId);
      assert.equal(replayCreate.botId, botB.botId);
      assert.lengthOf(yield* repository.listItems(botB.botId), 2);

      // Export max #N from A then create on A allocates #(N+1), not #N.
      const thirdA = yield* repository.createItem({
        botId: botA.botId,
        title: "Third on A",
      });
      assert.equal(thirdA.number, 2);
      yield* reassign({
        itemId: thirdA.itemId,
        expectedVersion: 1,
        target: { kind: "bot", botId: botB.botId },
      });
      const nextA = yield* repository.createItem({ botId: botA.botId, title: "Next on A" });
      assert.equal(nextA.number, 3);
    }),
  ),
);

it.effect("ordinary edit after reassign preserves the pending handoff wake", () =>
  withRepository(() =>
    Effect.gen(function* () {
      const repository = yield* BotRepository.BotRepository;
      const database = yield* BotPersistence.BotDatabase;
      const botA = yield* repository.createBot({ name: "Alpha" });
      const botB = yield* repository.createBot({ name: "Beta" });
      const item = yield* repository.createItem({ botId: botA.botId, title: "Title" });
      const moved = yield* reassign({
        itemId: item.itemId,
        expectedVersion: 1,
        target: { kind: "bot", botId: botB.botId },
      });
      const edited = yield* repository.updateItem({
        itemId: item.itemId,
        expectedVersion: moved.item.version,
        title: "Edited title",
      });
      assert.equal(edited.version, moved.item.version + 1);
      const status = yield* database.transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) =>
            sql<{ readonly status: string }>`
              SELECT status FROM bot_outbox_actions WHERE item_id = ${item.itemId}
            `,
        ),
      );
      // Outbox action stays pending (not cancelled by ordinary item edit).
      assert.equal(status[0]?.status, "pending");
      const refreshed = yield* repository.getItem(item.itemId);
      assert.equal(refreshed.assignmentVersion, moved.item.version);
      assert.equal(refreshed.handoffStatus, "waiting_to_notify");
    }),
  ),
);

it.effect("rapid reassign A -> B -> C cancels B's unsent wake and only C notifies", () =>
  withRepository(() =>
    Effect.gen(function* () {
      const repository = yield* BotRepository.BotRepository;
      const database = yield* BotPersistence.BotDatabase;
      const botA = yield* repository.createBot({ name: "Alpha" });
      const botB = yield* repository.createBot({ name: "Beta" });
      const botC = yield* repository.createBot({ name: "Gamma" });
      const item = yield* repository.createItem({ botId: botA.botId, title: "Chain" });
      const first = yield* reassign({
        itemId: item.itemId,
        expectedVersion: 1,
        target: { kind: "bot", botId: botB.botId },
      });
      const second = yield* reassign({
        itemId: item.itemId,
        expectedVersion: first.item.version,
        target: { kind: "bot", botId: botC.botId },
      });
      assert.equal(second.item.botId, botC.botId);
      const rows = yield* database.transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) =>
            sql<{
              readonly action_id: string;
              readonly bot_id: string;
              readonly status: string;
              readonly last_error: string | null;
            }>`
              SELECT action_id, bot_id, status, last_error
              FROM bot_outbox_actions
              WHERE item_id = ${item.itemId}
              ORDER BY action_id ASC
            `,
        ),
      );
      const byAction = new Map(rows.map((row) => [row.action_id, row]));
      assert.equal(byAction.get(`item-reassign:${item.itemId}:2`)?.status, "cancelled");
      assert.equal(
        byAction.get(`item-reassign:${item.itemId}:2`)?.last_error,
        "superseded_by_reassignment",
      );
      assert.equal(byAction.get(`item-reassign:${item.itemId}:3`)?.status, "pending");
      assert.equal(byAction.get(`item-reassign:${item.itemId}:3`)?.bot_id, botC.botId);
      // A -> B -> A does not revive the first A action; new A action has a new version.
      const third = yield* reassign({
        itemId: item.itemId,
        expectedVersion: second.item.version,
        target: { kind: "bot", botId: botA.botId },
      });
      const after = yield* database.transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) =>
            sql<{ readonly action_id: string; readonly status: string }>`
              SELECT action_id, status FROM bot_outbox_actions WHERE item_id = ${item.itemId}
            `,
        ),
      );
      const map = new Map(after.map((row) => [row.action_id, row.status]));
      assert.equal(map.get(`item-reassign:${item.itemId}:2`), "cancelled");
      assert.equal(map.get(`item-reassign:${item.itemId}:3`), "cancelled");
      assert.equal(map.get(`item-reassign:${item.itemId}:${third.item.version}`), "pending");
    }),
  ),
);

it.effect("worker report racing with reassign keeps the comment and wakes the new assignee", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bot-worker-reassign-" });
    const database = BotPersistence.layerBotDatabase(stateDir, BotSchema.BOT_FULL_MIGRATIONS).pipe(
      Layer.provide(NodeServices.layer),
    );
    const repository = BotRepository.layer.pipe(
      Layer.provideMerge(database),
      Layer.provideMerge(envLayer),
    );
    const base = Layer.mergeAll(
      BotService.layer.pipe(Layer.provideMerge(repository)),
      ThreadControlStore.layer.pipe(Layer.provideMerge(repository)),
    );
    const serviceLayer = BotHandoffService.layer.pipe(Layer.provideMerge(base));
    yield* Effect.gen(function* () {
      const repositoryService = yield* BotRepository.BotRepository;
      const db = yield* BotPersistence.BotDatabase;
      const handoff = yield* BotHandoffService.BotHandoffService;
      const botA = yield* repositoryService.createBot({ name: "Alpha" });
      const botB = yield* repositoryService.createBot({ name: "Beta" });
      const homeA = yield* repositoryService.getHomeChat(botA.botId);
      const homeB = yield* repositoryService.getHomeChat(botB.botId);
      const item = yield* repositoryService.createItem({
        botId: botA.botId,
        chatId: homeA.chatId,
        title: "Worker item",
      });
      // Seed worker and bot-managed thread control.
      yield* db.transaction(
        Effect.flatMap(SqlClient.SqlClient, (sql) =>
          Effect.gen(function* () {
            yield* sql`
              INSERT INTO bot_workers (
                worker_id, idempotency_key, bot_id, item_id, chat_id, origin_chat_id,
                worker_environment_id, worker_thread_id, target_environment_id, dispatch_id,
                command_id, command_type, binding_id, outbox_action_id, bot_epoch,
                control_version, dispatch_status, attachments_json, payload_json,
                created_at, updated_at
              ) VALUES (
                'worker-1', 'worker-1', ${botA.botId}, ${item.itemId}, ${homeA.chatId},
                ${homeA.chatId}, ${HOME_ENV}, 'thread-worker-1', ${HOME_ENV}, 'dispatch-1',
                'command-worker-1', 'bot.worker.dispatch', 'binding-worker-1', '', 1, 1,
                'launched', '[]', '{}', ${createdAt}, ${createdAt}
              )
            `;
            yield* sql`
              INSERT INTO bot_thread_control (
                environment_id, thread_id, state, bot_id, binding_id, control_version, updated_at
              ) VALUES (
                ${HOME_ENV}, 'thread-worker-1', 'bot_managed', ${botA.botId},
                'binding-worker-1', 1, ${createdAt}
              )
            `;
          }),
        ),
      );
      const moved = yield* repositoryService.reassignItem({
        itemId: item.itemId,
        expectedVersion: 1,
        target: { kind: "bot", botId: botB.botId },
        callerNamespace: "ws:owner",
        actor: { kind: "owner", id: "ws:owner" },
      });
      const report = yield* handoff.routeWorkerReport({
        botId: botA.botId,
        workerId: "worker-1",
        kind: "completed",
        clientRequestId: "worker-report-race",
        body: "Finished while reassigning",
      });
      assert.isTrue(report.ok);
      if (!report.ok) return;
      assert.equal(report.chatId, homeB.chatId);
      const comments = yield* repositoryService.listItemComments(item.itemId);
      assert.isTrue(comments.some((comment) => comment.body === "Finished while reassigning"));
      const wake = yield* db.transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) =>
            sql<{
              readonly bot_id: string;
              readonly command_type: string;
              readonly payload_json: string;
            }>`
              SELECT bot_id, command_type, payload_json
              FROM bot_outbox_actions
              WHERE command_type = 'worker.report'
            `,
        ),
      );
      assert.lengthOf(wake, 1);
      assert.equal(wake[0]?.bot_id, botB.botId);
      const wakePayload = JSON.parse(wake[0]?.payload_json ?? "{}") as Record<string, unknown>;
      assert.equal(wakePayload["workerBotId"], botA.botId);
      assert.equal(wakePayload["recipientBotId"], botB.botId);
      assert.equal(wakePayload["assignmentVersion"], moved.item.version);

      // Owner-assigned: report saves with activity but wakes no Bot.
      const owner = yield* repositoryService.reassignItem({
        itemId: item.itemId,
        expectedVersion: moved.item.version,
        target: { kind: "owner" },
        callerNamespace: "ws:owner",
        actor: { kind: "owner", id: "ws:owner" },
      });
      yield* db.transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) =>
            sql`
              UPDATE items SET last_activity_at = '2000-01-01T00:00:00.000Z'
              WHERE item_id = ${item.itemId}
            `,
        ),
      );
      const before = yield* repositoryService.getItem(item.itemId);
      const ownerReport = yield* handoff.routeWorkerReport({
        botId: botA.botId,
        workerId: "worker-1",
        kind: "completed",
        clientRequestId: "worker-report-owner",
        body: "Owner is handling it",
      });
      assert.isTrue(ownerReport.ok);
      const after = yield* repositoryService.getItem(item.itemId);
      assert.equal(after.assigneeKind, "owner");
      assert.notEqual(after.lastActivityAt, before.lastActivityAt);
      const wakeAfterOwner = yield* db.transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) =>
            sql<{ readonly count: number }>`
              SELECT COUNT(*) AS count FROM bot_outbox_actions
              WHERE command_type = 'worker.report'
            `,
        ),
      );
      assert.equal(Number(wakeAfterOwner[0]?.count), 1);
      void owner;
    }).pipe(Effect.provide(serviceLayer));
    yield* fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "PR events dedupe and route to the current assignee; missing connector stays pending",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bot-automation-reassign-" });
      const database = BotPersistence.layerBotDatabase(
        stateDir,
        BotSchema.BOT_FULL_MIGRATIONS,
      ).pipe(Layer.provide(NodeServices.layer));
      const repository = BotRepository.layer.pipe(
        Layer.provideMerge(database),
        Layer.provideMerge(envLayer),
      );
      const silentScheduler = Layer.succeed(
        Scheduler.Scheduler,
        Scheduler.Scheduler.of({ register: () => Effect.void }),
      );
      const dispatches: Array<{
        readonly botId: string;
        readonly chatId: string;
        readonly automationId: string;
      }> = [];
      const serviceLayer = BotAutomationService.layerWithOptions({
        dispatch: (input) =>
          Effect.sync(() => {
            dispatches.push({
              botId: input.automation.botId,
              chatId: input.executionChatId,
              automationId: input.automation.automationId,
            });
          }),
      }).pipe(Layer.provideMerge(Layer.merge(repository, silentScheduler)));
      yield* Effect.gen(function* () {
        const repo = yield* BotRepository.BotRepository;
        const service = yield* BotAutomationService.BotAutomationService;
        const botA = yield* repo.createBot({ name: "Alpha" });
        const botB = yield* repo.createBot({ name: "Beta" });
        const homeB = yield* repo.getHomeChat(botB.botId);
        const item = yield* repo.createItem({ botId: botA.botId, title: "Watch PR" });
        yield* service.linkConnectorAccount({
          botId: botA.botId,
          platform: "github",
          externalAccountId: "owner/repo",
        });
        yield* service.linkConnectorAccount({
          botId: botB.botId,
          platform: "github",
          externalAccountId: "owner/repo",
        });
        yield* service.saveAutomation({
          automationId: "pr-watch",
          botId: botA.botId,
          kind: "event",
          name: "PR watch",
          eventSource: "github",
          eventName: "ci_failed",
          timeZone: "UTC",
          config: { wakeBot: true, prompt: "Check PR", itemId: item.itemId },
        });
        const moved = yield* repo.reassignItem({
          itemId: item.itemId,
          expectedVersion: 1,
          target: { kind: "bot", botId: botB.botId },
          callerNamespace: "ws:owner",
          actor: { kind: "owner", id: "ws:owner" },
        });
        const first = yield* service.deliverPrWatchEvent({
          botId: botA.botId,
          prKey: "owner/repo#42",
          headSha: "sha-1",
          eventKind: "ci_failed",
          watchSource: "t3_watch",
          itemId: item.itemId,
        });
        assert.isTrue(first.accepted);
        assert.lengthOf(dispatches, 1);
        assert.equal(dispatches[0]?.botId, botB.botId);
        assert.equal(dispatches[0]?.chatId, homeB.chatId);
        // Duplicate event for same commit is deduped and does not wake again.
        const duplicate = yield* service.deliverPrWatchEvent({
          botId: botA.botId,
          prKey: "owner/repo#42",
          headSha: "sha-1",
          eventKind: "ci_failed",
          watchSource: "webhook",
          itemId: item.itemId,
        });
        assert.isTrue(duplicate.deduplicated);
        assert.lengthOf(dispatches, 1);
        void moved;

        // External Slack event: B has no Slack connector, so keep pending delivery and never redirect.
        yield* service.linkConnectorAccount({
          botId: botA.botId,
          platform: "slack",
          externalAccountId: "T1",
        });
        yield* service.saveAutomation({
          automationId: "slack-watch",
          botId: botA.botId,
          kind: "event",
          name: "Slack watch",
          eventSource: "slack",
          eventName: "mentioned",
          timeZone: "UTC",
          config: { wakeBot: true, prompt: "Answer", itemId: item.itemId },
        });
        const event = yield* service.recordExternalEvent("slack-watch", {
          source: "slack",
          eventId: "evt-1",
          payload: { threadKey: "T1", text: "hello" },
        });
        assert.isTrue(event.accepted);
        assert.lengthOf(dispatches, 1);
        assert.equal(event.run?.deliveryStatus, "pending");
        assert.equal(event.run?.errorCode, "target_connector_missing");
      }).pipe(Effect.provide(serviceLayer));
      yield* fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "deleteBot blocks concrete dependencies and allows deletion after clean reassignment",
  () =>
    withRepository(() =>
      Effect.gen(function* () {
        const repository = yield* BotRepository.BotRepository;
        const database = yield* BotPersistence.BotDatabase;
        const botA = yield* repository.createBot({ name: "Alpha" });
        const botB = yield* repository.createBot({ name: "Beta" });
        const item = yield* repository.createItem({
          botId: botA.botId,
          title: "Owner item",
        });
        yield* reassign({
          itemId: item.itemId,
          expectedVersion: 1,
          target: { kind: "owner" },
        });
        const blockedOwner = yield* Effect.flip(repository.deleteBot(botA.botId));
        assert.equal(blockedOwner._tag, "BotDeleteBlockedError");
        if (blockedOwner._tag === "BotDeleteBlockedError") {
          assert.lengthOf(blockersOfKind(blockedOwner, "owner_item"), 1);
        }

        // Active worker on a reassigned-away/open item also blocks.
        const item2 = yield* repository.createItem({
          botId: botA.botId,
          title: "Worker item",
        });
        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql`
              INSERT INTO bot_workers (
                worker_id, idempotency_key, bot_id, item_id, chat_id, worker_environment_id,
                worker_thread_id, command_id, command_type, binding_id, outbox_action_id,
                bot_epoch, control_version, payload_json, created_at, updated_at
              ) VALUES (
                'worker-delete', 'worker-delete', ${botA.botId}, ${item2.itemId}, 'chat',
                ${HOME_ENV}, 'thread', 'cmd', 'bot.worker.dispatch', 'binding', '', 1, 1,
                '{}', ${createdAt}, ${createdAt}
              )
            `,
          ),
        );
        const blockedWorker = yield* Effect.flip(repository.deleteBot(botA.botId));
        assert.equal(blockedWorker._tag, "BotDeleteBlockedError");
        if (blockedWorker._tag === "BotDeleteBlockedError") {
          assert.lengthOf(blockersOfKind(blockedWorker, "active_worker"), 1);
        }
        // Paired connector account referenced by an active item-bound wait blocks deletion.
        yield* database.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            Effect.gen(function* () {
              yield* sql`
                INSERT INTO connector_accounts (
                  account_id, bot_id, platform, external_account_id, status, created_at, updated_at
                ) VALUES (
                  'account-delete', ${botA.botId}, 'slack', 'ext-delete', 'paired',
                  ${createdAt}, ${createdAt}
                )
              `;
              yield* sql`
                INSERT INTO waits (
                  wait_id, bot_id, item_id, kind, reason, status, metadata_json, created_at,
                  updated_at
                ) VALUES (
                  'wait-delete', ${botA.botId}, ${item2.itemId}, 'external', 'Wait for Slack',
                  'active', '{"platform":"slack"}', ${createdAt}, ${createdAt}
                )
              `;
            }),
          ),
        );
        const blockedConnector = yield* Effect.flip(repository.deleteBot(botA.botId));
        assert.equal(blockedConnector._tag, "BotDeleteBlockedError");
        if (blockedConnector._tag === "BotDeleteBlockedError") {
          assert.lengthOf(blockersOfKind(blockedConnector, "connector_account"), 1);
        }
        yield* database.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            Effect.gen(function* () {
              yield* sql`DELETE FROM waits WHERE wait_id = 'wait-delete'`;
              yield* sql`DELETE FROM connector_accounts WHERE account_id = 'account-delete'`;
            }),
          ),
        );
        // Clean reassign everything to B and clear worker; delete succeeds and history remains.
        yield* reassign({
          itemId: item.itemId,
          expectedVersion: 2,
          target: { kind: "bot", botId: botB.botId },
        });
        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`DELETE FROM bot_workers WHERE worker_id = 'worker-delete'`,
          ),
        );
        assert.isTrue(yield* repository.deleteBot(botA.botId));
        const history = yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{ readonly count: number }>`
              SELECT COUNT(*) AS count FROM item_assignment_events WHERE item_id = ${item.itemId}
            `,
          ),
        );
        assert.isAtLeast(Number(history[0]?.count), 2);
      }),
    ),
);

it.effect(
  "deleteBot blocks active workers on terminal items unless their thread was released or dispatch failed",
  () =>
    withRepository(() =>
      Effect.gen(function* () {
        const repository = yield* BotRepository.BotRepository;
        const database = yield* BotPersistence.BotDatabase;
        yield* database.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) => BotHandoffService.initBotHandoffSchema(sql)),
        );
        const seed = (
          name: string,
          workerId: string,
          dispatchStatus: string,
          controlState: string | null,
        ) =>
          Effect.gen(function* () {
            const bot = yield* repository.createBot({ name });
            const item = yield* repository.createItem({ botId: bot.botId, title: "Finished work" });
            yield* repository.updateItem({
              itemId: item.itemId,
              expectedVersion: 1,
              status: "done",
            });
            yield* database.transaction(
              Effect.flatMap(SqlClient.SqlClient, (sql) =>
                Effect.gen(function* () {
                  yield* sql`
                    INSERT INTO bot_workers (
                      worker_id, idempotency_key, bot_id, item_id, chat_id, origin_chat_id,
                      worker_environment_id, worker_thread_id, target_environment_id, dispatch_id,
                      command_id, command_type, binding_id, outbox_action_id, bot_epoch,
                      control_version, dispatch_status, attachments_json, payload_json,
                      created_at, updated_at
                    ) VALUES (
                      ${workerId}, ${workerId}, ${bot.botId}, ${item.itemId}, 'chat-worker',
                      'chat-worker', ${HOME_ENV}, ${`thread-${workerId}`}, ${HOME_ENV},
                      ${`dispatch-${workerId}`}, ${`cmd-${workerId}`}, 'bot.worker.dispatch',
                      ${`binding-${workerId}`}, '', 1, 1, ${dispatchStatus}, '[]', '{}',
                      ${createdAt}, ${createdAt}
                    )
                  `;
                  if (controlState !== null) {
                    yield* sql`
                      INSERT INTO bot_thread_control (
                        environment_id, thread_id, state, bot_id, binding_id, control_version,
                        updated_at
                      ) VALUES (
                        ${HOME_ENV}, ${`thread-${workerId}`}, ${controlState}, ${bot.botId},
                        ${`binding-${workerId}`}, 1, ${createdAt}
                      )
                    `;
                  }
                }),
              ),
            );
            return bot;
          });

        const active = yield* seed("Active worker", "worker-active", "launched", null);
        const blockedActive = yield* Effect.flip(repository.deleteBot(active.botId));
        assert.equal(blockedActive._tag, "BotDeleteBlockedError");
        if (blockedActive._tag === "BotDeleteBlockedError") {
          assert.lengthOf(blockersOfKind(blockedActive, "active_worker"), 1);
        }

        const released = yield* seed(
          "Released worker",
          "worker-released",
          "launched",
          "user_owned",
        );
        assert.isTrue(yield* repository.deleteBot(released.botId));

        const failed = yield* seed("Failed worker", "worker-failed", "failed", null);
        assert.isTrue(yield* repository.deleteBot(failed.botId));

        const blocked = yield* seed("Blocked worker", "worker-blocked", "blocked", null);
        assert.isTrue(yield* repository.deleteBot(blocked.botId));
      }),
    ),
);

it.effect(
  "deleteBot connector blockers ignore unrelated waits and match Slack account references",
  () =>
    withRepository(() =>
      Effect.gen(function* () {
        const repository = yield* BotRepository.BotRepository;
        const database = yield* BotPersistence.BotDatabase;
        const insertAccount = (botId: string, accountId: string, externalAccountId: string) =>
          database.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql`
                INSERT INTO connector_accounts (
                  account_id, bot_id, platform, external_account_id, status, created_at, updated_at
                ) VALUES (
                  ${accountId}, ${botId}, 'slack', ${externalAccountId}, 'paired',
                  ${createdAt}, ${createdAt}
                )
              `,
            ),
          );
        const insertWait = (
          waitId: string,
          botId: string,
          itemId: string,
          kind: string,
          metadataJson: string,
        ) =>
          database.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql`
                INSERT INTO waits (
                  wait_id, bot_id, item_id, kind, reason, status, metadata_json, created_at,
                  updated_at
                ) VALUES (
                  ${waitId}, ${botId}, ${itemId}, ${kind}, 'Wait', 'active', ${metadataJson},
                  ${createdAt}, ${createdAt}
                )
              `,
            ),
          );

        // A plain decision wait with no connector reference never blocks the paired account.
        const botPlain = yield* repository.createBot({ name: "Plain wait" });
        const itemPlain = yield* repository.createItem({
          botId: botPlain.botId,
          title: "Plain decision",
        });
        yield* insertAccount(botPlain.botId, "account-plain", "ext-plain");
        yield* insertWait(
          "wait-plain",
          botPlain.botId,
          itemPlain.itemId,
          "decision",
          '{"ask":"decision"}',
        );
        assert.isTrue(yield* repository.deleteBot(botPlain.botId));

        // An active wait that references the Slack account blocks deletion with connector_account.
        const botSlack = yield* repository.createBot({ name: "Slack wait" });
        const itemSlack = yield* repository.createItem({
          botId: botSlack.botId,
          title: "Slack wait item",
        });
        yield* insertAccount(botSlack.botId, "account-slack", "ext-slack");
        yield* insertWait(
          "wait-slack",
          botSlack.botId,
          itemSlack.itemId,
          "external",
          '{"platform":"slack"}',
        );
        const blocked = yield* Effect.flip(repository.deleteBot(botSlack.botId));
        assert.equal(blocked._tag, "BotDeleteBlockedError");
        if (blocked._tag === "BotDeleteBlockedError") {
          const connector = blockersOfKind(blocked, "connector_account")[0];
          assert.equal(connector?.platform, "slack");
          assert.equal(connector?.accountId, "account-slack");
        }
      }),
    ),
);

it.effect(
  "backup and restore preserve V12 assignment data and freeze pending reassignment outbox",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectory({ prefix: "t3-bot-reassign-backup-" });
      const stateDir = NodePath.join(root, "state");
      const blobDir = NodePath.join(root, "blobs");
      const backupDir = NodePath.join(root, "backup");
      const restoredDir = NodePath.join(root, "restored");
      yield* fs.makeDirectory(stateDir, { recursive: true });
      yield* fs.makeDirectory(blobDir, { recursive: true });
      yield* Effect.gen(function* () {
        const repository = yield* BotRepository.BotRepository;
        const database = yield* BotPersistence.BotDatabase;
        const botA = yield* repository.createBot({ name: "Alpha" });
        const botB = yield* repository.createBot({ name: "Beta" });
        const item = yield* repository.createItem({ botId: botA.botId, title: "Backed up" });
        yield* reassign({
          itemId: item.itemId,
          expectedVersion: 1,
          target: { kind: "bot", botId: botB.botId },
        });
        yield* BotBackup.createBackup({
          sourceDbPath: database.dbPath ?? NodePath.join(stateDir, "bots.sqlite"),
          blobDir,
          backupDir,
        });
      }).pipe(Effect.provide(repositoryLayer(stateDir)));
      const restored = yield* BotBackup.restoreBackup({
        backupDir,
        targetDbPath: NodePath.join(restoredDir, "bots.sqlite"),
        targetBlobDir: NodePath.join(restoredDir, "home-blobs"),
      });
      assert.equal(restored.manifest.db.schemaVersion, 13);
      assert.isAbove(restored.frozenOutboxCount, 0);
      const db = new NodeSqlite.DatabaseSync(NodePath.join(restoredDir, "bots.sqlite"), {
        readOnly: true,
      });
      try {
        const eventCount = db
          .prepare("SELECT COUNT(*) AS count FROM item_assignment_events")
          .get() as { readonly count: number };
        assert.equal(Number(eventCount.count), 1);
        const itemRow = db
          .prepare("SELECT assignee_kind, created_by_bot_id FROM items LIMIT 1")
          .get() as { readonly assignee_kind: string; readonly created_by_bot_id: string };
        assert.equal(itemRow.assignee_kind, "bot");
        assert.isString(itemRow.created_by_bot_id);
        const outboxRow = db
          .prepare(
            "SELECT status FROM bot_outbox_actions WHERE command_type = 'item.reassign.notify' LIMIT 1",
          )
          .get() as { readonly status: string };
        assert.equal(outboxRow.status, "frozen_unknown");
      } finally {
        db.close();
      }
      yield* fs.remove(root, { recursive: true, force: true }).pipe(Effect.ignore);
    }).pipe(Effect.provide(NodeServices.layer)),
);

// Ensure the shared module's pure helper remains exported for callers/tests.
it("matches the public item reassignment action keys", () => {
  assert.equal(BotItemReassignment.BOT_ITEM_REASSIGN_NOTIFY_COMMAND_TYPE, "item.reassign.notify");
  assert.equal(BotItemReassignment.itemReassignActionKey("item-1", 2), "item.reassign:item-1:2");
  assert.equal(BotItemReassignment.itemReassignActionId("item-1", 2), "item-reassign:item-1:2");
});

it.effect(
  "full MCP bot_item_reassign E2E delivers the handoff prompt to B's target chat and removes it from A's list",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bot-mcp-reassign-e2e-" });
      const sent: Array<ThreadManagementService.ThreadManagementSendInput> = [];
      const threadLayer = Layer.effect(
        ThreadManagementService.ThreadManagementService,
        Effect.gen(function* () {
          const base = yield* ThreadManagementService.ThreadManagementService;
          return ThreadManagementService.ThreadManagementService.of({
            ...base,
            sendToThread: (input) =>
              Effect.gen(function* () {
                sent.push(input);
                const receipts = Option.getOrUndefined(
                  yield* Effect.serviceOption(CommandReceiptStore.CommandReceiptStoreV2),
                );
                if (receipts !== undefined) {
                  yield* receipts
                    .upsert({
                      commandId: input.commandId,
                      threadId: input.threadId,
                      commandType: "message.dispatch",
                      acceptedAt: yield* DateTime.now,
                      resultSequence: 1,
                      status: "accepted",
                      error: null,
                    })
                    .pipe(Effect.ignore);
                }
                return {
                  dispatch: { replayed: false, sequence: 0, storedEvents: [] } as never,
                  message: {
                    id: input.messageId,
                    threadId: input.threadId,
                    runId: "run:e2e",
                  } as never,
                  run: { id: "run:e2e", threadId: input.threadId } as never,
                  turnItem: null,
                  delivery: "queued" as const,
                } satisfies ThreadManagementService.ThreadManagementSendResult;
              }),
          });
        }),
      ).pipe(Layer.provide(McpToolAccessTestkit.liveThreadsLayer));
      const runtimeLayer = BotRuntimeLayer.layerWithOptions({
        stateDir,
        disabled: false,
      }).pipe(
        Layer.provideMerge(envLayer),
        Layer.provideMerge(threadLayer),
        Layer.provideMerge(
          CommandReceiptStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
        ),
        Layer.provideMerge(NodeServices.layer),
        Layer.orDie,
      );
      yield* Effect.gen(function* () {
        const mcp = yield* BotMcpService.BotMcpService;
        const repository = yield* BotRepository.BotRepository;
        const database = yield* BotPersistence.BotDatabase;
        const answer = yield* BotAnswerService.BotAnswerService;
        const botA = yield* repository.createBot({ name: "Alpha" });
        const botB = yield* repository.createBot({ name: "Beta" });
        const homeA = yield* repository.getHomeChat(botA.botId);
        const homeB = yield* repository.getHomeChat(botB.botId);
        const environmentId = EnvironmentId.make(HOME_ENV);
        const providerInstanceId = ProviderInstanceId.make("codex");
        const threadA = ThreadId.make("thread-e2e-a");
        const threadB = ThreadId.make("thread-e2e-b");
        const bind = (botId: string, chatId: string, threadId: ThreadId, session: string) =>
          database.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              Effect.gen(function* () {
                yield* sql`
                  INSERT INTO chat_bindings (
                    chat_id, generation, bot_id, environment_id, thread_id, status,
                    operation_id, is_current, failure_json, created_at, updated_at
                  ) VALUES (
                    ${chatId}, 1, ${botId}, ${HOME_ENV}, ${String(threadId)}, 'ready',
                    NULL, 1, NULL, ${createdAt}, ${createdAt}
                  )
                `;
                yield* BotMcpService.issueBotSessionBindingWithSql(sql, {
                  botId,
                  environmentId,
                  threadId,
                  providerInstanceId,
                  providerSessionId: session,
                  bindingId: `chat:${chatId}:g1`,
                  botEpoch: 1,
                  roleKind: "conversation",
                  controlVersion: 0,
                });
              }),
            ),
          );
        yield* bind(botA.botId, homeA.chatId, threadA, "session-e2e-a");
        yield* bind(botB.botId, homeB.chatId, threadB, "session-e2e-b");
        const scopeA: McpInvocationContext.McpInvocationScope = {
          environmentId,
          requestNamespace: "session-e2e-a",
          thread: { threadId: threadA, providerSessionId: "session-e2e-a", providerInstanceId },
          client: undefined,
          issuedAt: 0,
          capabilities: new Set(["orchestration"]),
        };
        const scopeB: McpInvocationContext.McpInvocationScope = {
          environmentId,
          requestNamespace: "session-e2e-b",
          thread: { threadId: threadB, providerSessionId: "session-e2e-b", providerInstanceId },
          client: undefined,
          issuedAt: 0,
          capabilities: new Set(["orchestration"]),
        };
        const created = yield* mcp.createItem(scopeA, {
          clientRequestId: "e2e-item-create",
          title: "Publish release notes",
          description: "Write and publish release notes for v2.",
          doneMeans: "Notes are live on the docs site.",
          chatId: homeA.chatId,
        });
        const itemId = created.item.itemId;
        yield* repository.linkItemResource({
          itemId,
          kind: "file",
          ref: "./notes/release.md",
        });
        yield* repository.upsertWait({
          waitId: "e2e-wait",
          botId: botA.botId,
          itemId,
          kind: "decision",
          reason: "Which release channel should we announce in?",
        });
        yield* repository.upsertWait({
          waitId: "e2e-wait-resolve",
          botId: botA.botId,
          itemId,
          kind: "decision",
          reason: "Secondary question for the new owner?",
        });
        yield* repository.addItemComment({
          itemId,
          authorKind: "owner",
          body: "Draft is in the notes folder",
        });
        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql`
                INSERT INTO bot_workers (
                  worker_id, idempotency_key, bot_id, item_id, chat_id, origin_chat_id,
                  worker_environment_id, worker_thread_id, target_environment_id, dispatch_id,
                  command_id, command_type, binding_id, outbox_action_id, bot_epoch,
                  control_version, dispatch_status, attachments_json, payload_json,
                  created_at, updated_at
                ) VALUES (
                  'worker-e2e', 'worker-e2e', ${botA.botId}, ${itemId}, ${homeA.chatId},
                  ${homeA.chatId}, ${HOME_ENV}, 'thread-worker-e2e', ${HOME_ENV}, 'dispatch-e2e',
                  'command-e2e', 'bot.worker.dispatch', 'binding-e2e', '', 1, 1,
                  'launched', '[]', '{}', ${createdAt}, ${createdAt}
                )
              `,
          ),
        );
        const reassigned = yield* mcp.reassignItem(scopeA, {
          itemId,
          expectedVersion: created.item.version,
          target: { kind: "bot", botId: botB.botId },
          note: "Please own this release from now on",
          clientRequestId: "e2e-reassign-1",
        });
        assert.equal(reassigned.item.botId, botB.botId);
        assert.equal(reassigned.handoffStatus, "waiting_to_notify");
        assert.isFalse(reassigned.replayed);
        const replay = yield* mcp.reassignItem(scopeA, {
          itemId,
          expectedVersion: created.item.version,
          target: { kind: "bot", botId: botB.botId },
          note: "Please own this release from now on",
          clientRequestId: "e2e-reassign-1",
        });
        assert.isTrue(replay.replayed);
        assert.equal(replay.item.botId, botB.botId);
        assert.lengthOf(yield* repository.listItems(botA.botId), 0);
        assert.lengthOf(yield* repository.listItems(botB.botId), 1);
        // Active item-bound waits follow the item to its new assignee in lists and badges.
        assert.lengthOf(yield* repository.listActiveWaits({ botId: botA.botId }), 0);
        const waitsForB = yield* repository.listActiveWaits({ botId: botB.botId });
        assert.deepEqual(waitsForB.map((wait) => wait.waitId).sort(), [
          "e2e-wait",
          "e2e-wait-resolve",
        ]);
        const bots = yield* BotService.BotService;
        const nowA = yield* bots.getBotNow(botA.botId);
        const nowB = yield* bots.getBotNow(botB.botId);
        assert.equal(nowA.needsYou, 0);
        assert.equal(nowB.needsYou, 2);
        // Old Bot A can neither inspect/resolve nor answer a wait that moved with its item; B can.
        const deniedWaitResolveA = yield* Effect.flip(
          mcp.resolveWait(scopeA, { waitId: "e2e-wait-resolve" }),
        );
        assert.equal(deniedWaitResolveA._tag, "OrchestratorMcpFailure");
        const resolvedWaitB = yield* mcp.resolveWait(scopeB, { waitId: "e2e-wait-resolve" });
        assert.equal(resolvedWaitB.wait.status, "resolved");
        assert.equal((yield* bots.getBotNow(botB.botId)).needsYou, 1);
        yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
        assert.lengthOf(sent, 1);
        const message = sent[0];
        assert.equal(String(message?.threadId), String(threadB));
        const text = message?.text ?? "";
        assert.include(text, "Publish release notes");
        assert.include(text, "Write and publish release notes for v2.");
        assert.include(text, "Notes are live on the docs site.");
        assert.include(text, "Please own this release from now on");
        assert.include(text, "Which release channel should we announce in?");
        assert.include(text, "worker-e2e");
        assert.include(text, "/notes/release.md");
        assert.include(text.toLowerCase(), "check existing progress");
        assert.include(text.toLowerCase(), "do not duplicate in-flight work");
        assert.include(text, "now assigned to you");
        assert.include(text, "bot_item_list");
        assert.include(text, "repeat after a crash");
        assert.include(text, "NO_REPLY");
        const after = yield* repository.getItem(itemId);
        assert.equal(after.handoffStatus, "notified");
        // Answering the moved wait still goes once to A's original run and then notifies B.
        const answered = yield* answer.answerPending({
          callerNamespace: "desktop",
          botId: botA.botId,
          waitId: "e2e-wait",
          clientRequestId: "e2e-answer-moved-wait",
          decision: { kind: "approve" },
        });
        assert.isTrue(answered.applied);
        const answerOutbox = yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{
                readonly action_id: string;
                readonly bot_id: string;
                readonly target_thread_id: string;
              }>`
                SELECT action_id, bot_id, target_thread_id
                FROM bot_outbox_actions
                WHERE item_id = ${itemId}
                  AND action_id LIKE 'answer:e2e-wait:%'
                ORDER BY action_id ASC
              `,
          ),
        );
        assert.lengthOf(answerOutbox, 2);
        const originalDelivery = answerOutbox.find(
          (row) => row.action_id === BotAnswerService.botAnswerActionId("e2e-wait"),
        );
        assert.equal(originalDelivery?.bot_id, botA.botId);
        assert.equal(originalDelivery?.target_thread_id, String(threadA));
        const assigneeDelivery = answerOutbox.find((row) => row.bot_id === botB.botId);
        assert.equal(assigneeDelivery?.target_thread_id, String(threadB));
        assert.isTrue(assigneeDelivery?.action_id.includes("notify_assignee") ?? false);
        // Old Bot A is refused direct writes after reassignment.
        const deniedUpdate = yield* Effect.flip(
          mcp.updateItem(scopeA, { itemId, title: "Hijacked by A" }),
        );
        assert.equal(deniedUpdate._tag, "OrchestratorMcpFailure");
        const deniedComment = yield* Effect.flip(
          mcp.addItemComment(scopeA, {
            itemId,
            clientRequestId: "e2e-denied-comment",
            body: "Hijack",
          }),
        );
        assert.equal(deniedComment._tag, "OrchestratorMcpFailure");
        const deniedReassign = yield* Effect.flip(
          mcp.reassignItem(scopeA, {
            itemId,
            expectedVersion: after.version,
            target: { kind: "owner" },
          }),
        );
        assert.equal(deniedReassign._tag, "OrchestratorMcpFailure");
        const deniedDispatch = yield* Effect.flip(
          mcp.dispatchWorker(scopeA, {
            clientRequestId: "e2e-denied-dispatch",
            itemId,
            chatId: homeB.chatId,
            workerThreadId: ThreadId.make("thread-denied-worker"),
            payload: { prompt: "Hijack" },
          }),
        );
        assert.equal(deniedDispatch._tag, "OrchestratorMcpFailure");
        // Reassigning to owner keeps hosting Bot B read-only too, and preserves a wait bound to the item.
        const ownerWait = yield* mcp.upsertWait(scopeB, {
          waitId: "e2e-owner-wait",
          itemId,
          kind: "decision",
          reason: "Owner should decide this one",
        });
        assert.equal(ownerWait.wait.itemId, itemId);
        const toOwner = yield* mcp.reassignItem(scopeB, {
          itemId,
          expectedVersion: after.version,
          target: { kind: "owner" },
        });
        assert.equal(toOwner.item.assigneeKind, "owner");
        const deniedHostUpdate = yield* Effect.flip(
          mcp.updateItem(scopeB, { itemId, title: "Owner item hijack" }),
        );
        assert.equal(deniedHostUpdate._tag, "OrchestratorMcpFailure");
        const deniedHostComment = yield* Effect.flip(
          mcp.addItemComment(scopeB, {
            itemId,
            clientRequestId: "e2e-denied-owner-comment",
            body: "Hijack",
          }),
        );
        assert.equal(deniedHostComment._tag, "OrchestratorMcpFailure");
        const deniedOwnerResolve = yield* Effect.flip(
          mcp.resolveWait(scopeB, { waitId: "e2e-owner-wait" }),
        );
        assert.equal(deniedOwnerResolve._tag, "OrchestratorMcpFailure");
        const deniedOwnerUpsertWithItem = yield* Effect.flip(
          mcp.upsertWait(scopeB, {
            waitId: "e2e-owner-wait",
            itemId,
            reason: "Hosted bot must not rewrite owner waits",
          }),
        );
        assert.equal(deniedOwnerUpsertWithItem._tag, "OrchestratorMcpFailure");
        const deniedOwnerUpsertWithoutItem = yield* Effect.flip(
          mcp.upsertWait(scopeB, {
            waitId: "e2e-owner-wait",
            reason: "Hosted bot must not rewrite owner waits without itemId",
          }),
        );
        assert.equal(deniedOwnerUpsertWithoutItem._tag, "OrchestratorMcpFailure");
        const intactOwnerWait = yield* repository.getWait("e2e-owner-wait");
        assert.equal(intactOwnerWait.status, "active");
        assert.equal(intactOwnerWait.itemId, itemId);
        assert.equal(intactOwnerWait.reason, "Owner should decide this one");
      }).pipe(Effect.provide(runtimeLayer));
      yield* fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "answering a wait after reassign resolves once, answers original run and notifies current Bot",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bot-answer-reassign-" });
      const database = BotPersistence.layerBotDatabase(
        stateDir,
        BotSchema.BOT_FULL_MIGRATIONS,
      ).pipe(Layer.provide(NodeServices.layer));
      const repository = BotRepository.layer.pipe(
        Layer.provideMerge(database),
        Layer.provideMerge(envLayer),
      );
      const answerLayer = BotAnswerService.layer.pipe(Layer.provideMerge(repository));
      yield* Effect.gen(function* () {
        const repo = yield* BotRepository.BotRepository;
        const answer = yield* BotAnswerService.BotAnswerService;
        const db = yield* BotPersistence.BotDatabase;
        const botA = yield* repo.createBot({ name: "Alpha" });
        const botB = yield* repo.createBot({ name: "Beta" });
        const homeA = yield* repo.getHomeChat(botA.botId);
        const homeB = yield* repo.getHomeChat(botB.botId);
        const threadA = ThreadId.make("thread-answer-a");
        const threadB = ThreadId.make("thread-answer-b");
        yield* db.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            Effect.gen(function* () {
              for (const [chatId, botId, threadId] of [
                [homeA.chatId, botA.botId, threadA],
                [homeB.chatId, botB.botId, threadB],
              ] as const) {
                yield* sql`
                INSERT INTO chat_bindings (
                  chat_id, generation, bot_id, environment_id, thread_id, status,
                  operation_id, is_current, failure_json, created_at, updated_at
                ) VALUES (
                  ${chatId}, 1, ${botId}, ${HOME_ENV}, ${String(threadId)}, 'ready',
                  NULL, 1, NULL, ${createdAt}, ${createdAt}
                )
              `;
              }
            }),
          ),
        );
        const item = yield* repo.createItem({
          botId: botA.botId,
          chatId: homeA.chatId,
          title: "Answer across reassignment",
          status: "needs_you",
        });
        const wait = yield* repo.upsertWait({
          waitId: "wait-answer-reassign",
          botId: botA.botId,
          chatId: homeA.chatId,
          itemId: item.itemId,
          kind: "decision",
          reason: "Proceed?",
        });
        const moved = yield* repo.reassignItem({
          itemId: item.itemId,
          expectedVersion: 1,
          target: { kind: "bot", botId: botB.botId },
          callerNamespace: "ws:owner",
          actor: { kind: "owner", id: "ws:owner" },
        });
        // Cancel the reassignment handoff wake so only answer deliveries remain in the assertion.
        yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql`DELETE FROM bot_outbox_actions WHERE command_type = 'item.reassign.notify'`,
          ),
        );
        const results = yield* Effect.all(
          [
            answer.answerPending({
              callerNamespace: "desktop",
              botId: botA.botId,
              waitId: wait.waitId,
              clientRequestId: "answer-desktop",
              decision: { kind: "approve" },
            }),
            answer.answerPending({
              callerNamespace: "mobile",
              botId: botA.botId,
              waitId: wait.waitId,
              clientRequestId: "answer-mobile",
              decision: { kind: "approve" },
            }),
          ],
          { concurrency: "unbounded" },
        );
        assert.equal(results.filter((result) => result.applied).length, 1);
        assert.equal(results.filter((result) => result.alreadyResolved).length, 1);
        const outbox = yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{
                readonly action_id: string;
                readonly bot_id: string;
                readonly target_thread_id: string;
                readonly command_type: string;
              }>`
              SELECT action_id, bot_id, target_thread_id, command_type
              FROM bot_outbox_actions
              WHERE item_id = ${item.itemId}
              ORDER BY action_id ASC
            `,
          ),
        );
        // Original answer goes once to the original waiting run (A), follow-up to current Bot B.
        assert.lengthOf(outbox, 2);
        const original = outbox.find(
          (row) => row.action_id === BotAnswerService.botAnswerActionId(wait.waitId),
        );
        assert.equal(original?.bot_id, botA.botId);
        assert.equal(original?.target_thread_id, String(threadA));
        const followUp = outbox.find((row) => row.bot_id === botB.botId);
        assert.equal(followUp?.target_thread_id, String(threadB));
        assert.isTrue(followUp?.action_id.includes("notify_assignee"));
        const storedWait = yield* repo.getWait(wait.waitId);
        assert.equal(storedWait.status, "resolved");

        // Owner-assigned item with an originating chat still answers the original waiting run once
        // and never notifies the Bot as assignee.
        const item2 = yield* repo.createItem({
          botId: botB.botId,
          title: "Owner answered",
          status: "needs_you",
        });
        const wait2 = yield* repo.upsertWait({
          waitId: "wait-owner-answer",
          botId: botB.botId,
          chatId: homeB.chatId,
          itemId: item2.itemId,
          kind: "decision",
          reason: "Owner decides",
        });
        yield* repo.reassignItem({
          itemId: item2.itemId,
          expectedVersion: 1,
          target: { kind: "owner" },
          callerNamespace: "ws:owner",
          actor: { kind: "owner", id: "ws:owner" },
        });
        const ownerAnswer = yield* answer.answerPending({
          callerNamespace: "desktop",
          botId: botB.botId,
          waitId: wait2.waitId,
          clientRequestId: "answer-owner-1",
          decision: { kind: "answer", text: "Yes" },
        });
        assert.isTrue(ownerAnswer.applied);
        assert.equal(
          ownerAnswer.deliveryActionId,
          BotAnswerService.botAnswerActionId(wait2.waitId),
        );
        assert.isNull(ownerAnswer.deliveryDeferredReason);
        const ownerOutbox = yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{ readonly action_id: string; readonly bot_id: string }>`
              SELECT action_id, bot_id FROM bot_outbox_actions WHERE item_id = ${item2.itemId}
            `,
          ),
        );
        assert.lengthOf(ownerOutbox, 1);
        assert.equal(ownerOutbox[0]?.action_id, BotAnswerService.botAnswerActionId(wait2.waitId));
        assert.equal(ownerOutbox[0]?.bot_id, botB.botId);
        assert.isFalse(ownerOutbox[0]?.action_id?.includes("notify_assignee") ?? false);
        assert.equal((yield* repo.getWait(wait2.waitId)).status, "resolved");

        // Owner-assigned wait with no originating run/chat defers delivery with assignee_owner.
        const wait3 = yield* repo.upsertWait({
          waitId: "wait-owner-answer-nochat",
          botId: botB.botId,
          itemId: item2.itemId,
          kind: "decision",
          reason: "Owner decides without a chat",
        });
        const ownerNoChatAnswer = yield* answer.answerPending({
          callerNamespace: "desktop",
          botId: botB.botId,
          waitId: wait3.waitId,
          clientRequestId: "answer-owner-2",
          decision: { kind: "answer", text: "No" },
        });
        assert.isTrue(ownerNoChatAnswer.applied);
        assert.isNull(ownerNoChatAnswer.deliveryActionId);
        assert.equal(ownerNoChatAnswer.deliveryDeferredReason, "assignee_owner");
        const ownerOutboxAfter = yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{ readonly action_id: string }>`
              SELECT action_id FROM bot_outbox_actions WHERE item_id = ${item2.itemId}
            `,
          ),
        );
        assert.lengthOf(ownerOutboxAfter, 1);
        assert.equal((yield* repo.getWait(wait3.waitId)).status, "resolved");
        void moved;
      }).pipe(Effect.provide(answerLayer));
      yield* fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "answering a moved wait from the new host delivers once to the original run, notifies the new host and emits wait changes for both bots",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bot-answer-moved-host-" });
      const database = BotPersistence.layerBotDatabase(
        stateDir,
        BotSchema.BOT_FULL_MIGRATIONS,
      ).pipe(Layer.provide(NodeServices.layer));
      const repository = BotRepository.layer.pipe(
        Layer.provideMerge(database),
        Layer.provideMerge(envLayer),
      );
      const answerLayer = BotAnswerService.layer.pipe(Layer.provideMerge(repository));
      yield* Effect.gen(function* () {
        const repo = yield* BotRepository.BotRepository;
        const answer = yield* BotAnswerService.BotAnswerService;
        const db = yield* BotPersistence.BotDatabase;
        const botA = yield* repo.createBot({ name: "Alpha" });
        const botB = yield* repo.createBot({ name: "Beta" });
        const homeA = yield* repo.getHomeChat(botA.botId);
        const homeB = yield* repo.getHomeChat(botB.botId);
        const threadA = ThreadId.make("thread-moved-host-a");
        const threadB = ThreadId.make("thread-moved-host-b");
        yield* db.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            Effect.gen(function* () {
              for (const [chatId, botId, threadId] of [
                [homeA.chatId, botA.botId, threadA],
                [homeB.chatId, botB.botId, threadB],
              ] as const) {
                yield* sql`
                  INSERT INTO chat_bindings (
                    chat_id, generation, bot_id, environment_id, thread_id, status,
                    operation_id, is_current, failure_json, created_at, updated_at
                  ) VALUES (
                    ${chatId}, 1, ${botId}, ${HOME_ENV}, ${String(threadId)}, 'ready',
                    NULL, 1, NULL, ${createdAt}, ${createdAt}
                  )
                `;
              }
            }),
          ),
        );
        const item = yield* repo.createItem({
          botId: botA.botId,
          chatId: homeA.chatId,
          title: "Answer moved wait from B",
          status: "needs_you",
        });
        const wait = yield* repo.upsertWait({
          waitId: "wait-moved-host",
          botId: botA.botId,
          chatId: homeA.chatId,
          itemId: item.itemId,
          kind: "decision",
          reason: "Proceed from the new host?",
        });
        yield* repo.reassignItem({
          itemId: item.itemId,
          expectedVersion: 1,
          target: { kind: "bot", botId: botB.botId },
          callerNamespace: "ws:owner",
          actor: { kind: "owner", id: "ws:owner" },
        });
        yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql`DELETE FROM bot_outbox_actions WHERE command_type = 'item.reassign.notify'`,
          ),
        );
        const answered = yield* answer.answerPending({
          callerNamespace: "desktop",
          botId: botB.botId,
          waitId: wait.waitId,
          clientRequestId: "answer-from-new-host",
          decision: { kind: "approve" },
        });
        assert.isTrue(answered.applied);
        const outbox = yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{
                readonly action_id: string;
                readonly bot_id: string;
                readonly target_thread_id: string;
              }>`
                SELECT action_id, bot_id, target_thread_id
                FROM bot_outbox_actions
                WHERE item_id = ${item.itemId}
                ORDER BY action_id ASC
              `,
          ),
        );
        assert.lengthOf(outbox, 2);
        const original = outbox.find(
          (row) => row.action_id === BotAnswerService.botAnswerActionId(wait.waitId),
        );
        assert.equal(original?.bot_id, botA.botId);
        assert.equal(original?.target_thread_id, String(threadA));
        const followUp = outbox.find((row) => row.bot_id === botB.botId);
        assert.equal(followUp?.target_thread_id, String(threadB));
        assert.isTrue(followUp?.action_id.includes("notify_assignee") ?? false);
        const changes = yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{ readonly bot_id: string }>`
                SELECT DISTINCT bot_id
                FROM bot_changes
                WHERE resource_kind = 'wait' AND resource_id = ${wait.waitId}
              `,
          ),
        );
        assert.deepEqual(changes.map((row) => row.bot_id).sort(), [botA.botId, botB.botId].sort());
        assert.equal((yield* repo.getWait(wait.waitId)).status, "resolved");
      }).pipe(Effect.provide(answerLayer));
      yield* fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("reopening the database preserves a pending reassignment outbox and delivers once", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bot-reassign-reopen-" });
    const ids = yield* Effect.gen(function* () {
      const repository = yield* BotRepository.BotRepository;
      const botA = yield* repository.createBot({ name: "Alpha" });
      const botB = yield* repository.createBot({ name: "Beta" });
      const item = yield* repository.createItem({ botId: botA.botId, title: "Restart me" });
      const moved = yield* repository.reassignItem({
        itemId: item.itemId,
        expectedVersion: 1,
        target: { kind: "bot", botId: botB.botId },
        callerNamespace: "ws:owner",
        actor: { kind: "owner", id: "ws:owner" },
        clientRequestId: "restart-1",
      });
      assert.equal(moved.handoffStatus, "waiting_to_notify");
      return { botA: botA.botId, botB: botB.botId, itemId: item.itemId };
    }).pipe(Effect.provide(repositoryLayer(stateDir)));
    // A fresh process/layer on the same state dir still sees the pending action and replay.
    yield* Effect.gen(function* () {
      const repository = yield* BotRepository.BotRepository;
      const database = yield* BotPersistence.BotDatabase;
      const item = yield* repository.getItem(ids.itemId);
      assert.equal(item.botId, ids.botB);
      assert.equal(item.handoffStatus, "waiting_to_notify");
      const outbox = yield* database.transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) =>
            sql<{ readonly status: string; readonly action_id: string }>`
              SELECT status, action_id FROM bot_outbox_actions WHERE item_id = ${ids.itemId}
            `,
        ),
      );
      assert.lengthOf(outbox, 1);
      assert.equal(outbox[0]?.action_id, `item-reassign:${ids.itemId}:2`);
      assert.equal(outbox[0]?.status, "pending");
      const replay = yield* repository.reassignItem({
        itemId: ids.itemId,
        expectedVersion: 1,
        target: { kind: "bot", botId: ids.botB },
        callerNamespace: "ws:owner",
        actor: { kind: "owner", id: "ws:owner" },
        clientRequestId: "restart-1",
      });
      assert.isTrue(replay.replayed);
      assert.equal(replay.enqueuedActionId, null);
      const after = yield* database.transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) =>
            sql<{ readonly count: number }>`
              SELECT COUNT(*) AS count FROM bot_outbox_actions WHERE item_id = ${ids.itemId}
            `,
        ),
      );
      assert.equal(Number(after[0]?.count), 1);
    }).pipe(Effect.provide(repositoryLayer(stateDir)));
    yield* fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "deleteBot rebinds an independent decision wait to the receiving Bot and answers deliver once",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bot-delete-rebind-wait-" });
      const database = BotPersistence.layerBotDatabase(
        stateDir,
        BotSchema.BOT_FULL_MIGRATIONS,
      ).pipe(Layer.provide(NodeServices.layer));
      const repository = BotRepository.layer.pipe(
        Layer.provideMerge(database),
        Layer.provideMerge(envLayer),
      );
      const answerLayer = BotAnswerService.layer.pipe(Layer.provideMerge(repository));
      yield* Effect.gen(function* () {
        const repo = yield* BotRepository.BotRepository;
        const answer = yield* BotAnswerService.BotAnswerService;
        const db = yield* BotPersistence.BotDatabase;
        const botA = yield* repo.createBot({ name: "Alpha" });
        const botB = yield* repo.createBot({ name: "Beta" });
        const homeB = yield* repo.getHomeChat(botB.botId);
        const threadB = ThreadId.make("thread-delete-rebind-b");
        yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql`
              INSERT INTO chat_bindings (
                chat_id, generation, bot_id, environment_id, thread_id, status,
                operation_id, is_current, failure_json, created_at, updated_at
              ) VALUES (
                ${homeB.chatId}, 1, ${botB.botId}, ${HOME_ENV}, ${String(threadB)}, 'ready',
                NULL, 1, NULL, ${createdAt}, ${createdAt}
              )
            `,
          ),
        );
        const item = yield* repo.createItem({
          botId: botA.botId,
          title: "Independent wait",
          status: "needs_you",
        });
        const wait = yield* repo.upsertWait({
          waitId: "wait-independent-delete",
          botId: botA.botId,
          itemId: item.itemId,
          kind: "decision",
          reason: "Which option?",
        });
        assert.isNull(wait.chatId);
        const toOwner = yield* reassign({
          itemId: item.itemId,
          expectedVersion: 1,
          target: { kind: "owner" },
        });
        const toB = yield* reassign({
          itemId: item.itemId,
          expectedVersion: toOwner.item.version,
          target: { kind: "bot", botId: botB.botId },
        });
        assert.equal(toB.item.botId, botB.botId);
        assert.isTrue(yield* repo.deleteBot(botA.botId));

        const remainingWaits = yield* repo.listActiveWaits({ itemId: item.itemId });
        assert.lengthOf(remainingWaits, 1);
        assert.equal(remainingWaits[0]?.waitId, wait.waitId);
        assert.equal(remainingWaits[0]?.botId, botB.botId);
        assert.equal(remainingWaits[0]?.chatId, homeB.chatId);

        yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql`DELETE FROM bot_outbox_actions WHERE command_type = 'item.reassign.notify'`,
          ),
        );
        const first = yield* answer.answerPending({
          callerNamespace: "desktop",
          botId: botB.botId,
          waitId: wait.waitId,
          clientRequestId: "answer-rebound-once",
          decision: { kind: "approve" },
        });
        assert.isTrue(first.applied);
        assert.equal(first.botId, botB.botId);
        assert.isNull(first.deliveryDeferredReason);
        const deliveries = yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{
                readonly action_id: string;
                readonly bot_id: string;
                readonly target_thread_id: string;
              }>`
                SELECT action_id, bot_id, target_thread_id
                FROM bot_outbox_actions
                WHERE item_id = ${item.itemId}
                ORDER BY action_id ASC
              `,
          ),
        );
        assert.lengthOf(deliveries, 1);
        assert.equal(deliveries[0]?.action_id, BotAnswerService.botAnswerActionId(wait.waitId));
        assert.equal(deliveries[0]?.bot_id, botB.botId);
        assert.equal(deliveries[0]?.target_thread_id, String(threadB));

        const staleVersion = yield* answer.answerPending({
          callerNamespace: "desktop",
          botId: botB.botId,
          waitId: wait.waitId,
          expectedVersion: 1,
          clientRequestId: "answer-stale-version",
          decision: { kind: "approve" },
        });
        assert.isFalse(staleVersion.applied);
        assert.isTrue(staleVersion.alreadyResolved);
        assert.isNull(staleVersion.deliveryActionId);
        const newRequestId = yield* answer.answerPending({
          callerNamespace: "mobile",
          botId: botB.botId,
          waitId: wait.waitId,
          clientRequestId: "answer-stale-retry",
          decision: { kind: "approve" },
        });
        assert.isFalse(newRequestId.applied);
        assert.isTrue(newRequestId.alreadyResolved);
        assert.isNull(newRequestId.deliveryActionId);
        const deletedBotRetry = yield* Effect.flip(
          answer.answerPending({
            callerNamespace: "desktop",
            botId: botA.botId,
            waitId: wait.waitId,
            clientRequestId: "answer-from-deleted-bot",
            decision: { kind: "approve" },
          }),
        );
        assert.equal(deletedBotRetry._tag, "BotAnswerValidationError");
        const deliveriesAfterRetries = yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{ readonly count: number }>`
                SELECT COUNT(*) AS count
                FROM bot_outbox_actions
                WHERE item_id = ${item.itemId}
              `,
          ),
        );
        assert.equal(Number(deliveriesAfterRetries[0]?.count), 1);
      }).pipe(Effect.provide(answerLayer));
      yield* fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "deleteBot rebinds chat-bound owner-action and decision waits to B's open home or side chat",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bot-delete-rebind-chat-waits-" });
      const database = BotPersistence.layerBotDatabase(
        stateDir,
        BotSchema.BOT_FULL_MIGRATIONS,
      ).pipe(Layer.provide(NodeServices.layer));
      const repository = BotRepository.layer.pipe(
        Layer.provideMerge(database),
        Layer.provideMerge(envLayer),
      );
      const answerLayer = BotAnswerService.layer.pipe(Layer.provideMerge(repository));
      yield* Effect.gen(function* () {
        const repo = yield* BotRepository.BotRepository;
        const answer = yield* BotAnswerService.BotAnswerService;
        const db = yield* BotPersistence.BotDatabase;
        const botA = yield* repo.createBot({ name: "Alpha" });
        const botB = yield* repo.createBot({ name: "Beta" });
        const homeA = yield* repo.getHomeChat(botA.botId);
        const homeB = yield* repo.getHomeChat(botB.botId);
        const sideB = yield* repo.createChat({ botId: botB.botId, kind: "side" });
        const threadHomeB = ThreadId.make("thread-rebind-home-b");
        const threadSideB = ThreadId.make("thread-rebind-side-b");
        yield* db.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            Effect.gen(function* () {
              for (const [chatId, threadId] of [
                [homeB.chatId, threadHomeB],
                [sideB.chatId, threadSideB],
              ] as const) {
                yield* sql`
                  INSERT INTO chat_bindings (
                    chat_id, generation, bot_id, environment_id, thread_id, status,
                    operation_id, is_current, failure_json, created_at, updated_at
                  ) VALUES (
                    ${chatId}, 1, ${botB.botId}, ${HOME_ENV}, ${String(threadId)}, 'ready',
                    NULL, 1, NULL, ${createdAt}, ${createdAt}
                  )
                `;
              }
            }),
          ),
        );
        const itemHome = yield* repo.createItem({
          botId: botA.botId,
          chatId: homeA.chatId,
          title: "Chat bound home waits",
          status: "needs_you",
        });
        const ownerActionWait = yield* repo.upsertWait({
          waitId: "wait-chat-owner-action",
          botId: botA.botId,
          chatId: homeA.chatId,
          itemId: itemHome.itemId,
          kind: "owner-action",
          reason: "Rotate the key?",
        });
        const decisionWait = yield* repo.upsertWait({
          waitId: "wait-chat-decision",
          botId: botA.botId,
          chatId: homeA.chatId,
          itemId: itemHome.itemId,
          kind: "decision",
          reason: "Which region?",
        });
        assert.equal(ownerActionWait.chatId, homeA.chatId);
        assert.equal(decisionWait.chatId, homeA.chatId);

        const itemSide = yield* repo.createItem({
          botId: botA.botId,
          chatId: homeA.chatId,
          title: "Chat bound side wait",
          status: "needs_you",
        });
        const sideWait = yield* repo.upsertWait({
          waitId: "wait-chat-side-decision",
          botId: botA.botId,
          chatId: homeA.chatId,
          itemId: itemSide.itemId,
          kind: "decision",
          reason: "Pick the side question?",
        });
        assert.equal(sideWait.chatId, homeA.chatId);

        const movedHome = yield* reassign({
          itemId: itemHome.itemId,
          expectedVersion: 1,
          target: { kind: "bot", botId: botB.botId },
        });
        assert.equal(movedHome.item.chatId, homeB.chatId);
        const movedSide = yield* reassign({
          itemId: itemSide.itemId,
          expectedVersion: 1,
          target: { kind: "bot", botId: botB.botId, chatId: sideB.chatId },
        });
        assert.equal(movedSide.item.chatId, sideB.chatId);

        assert.isTrue(yield* repo.deleteBot(botA.botId));

        const homeWaits = yield* repo.listActiveWaits({
          botId: botB.botId,
          itemId: itemHome.itemId,
        });
        assert.lengthOf(homeWaits, 2);
        for (const wait of homeWaits) {
          assert.equal(wait.botId, botB.botId);
          assert.equal(wait.chatId, homeB.chatId);
        }
        const sideWaits = yield* repo.listActiveWaits({
          botId: botB.botId,
          itemId: itemSide.itemId,
        });
        assert.lengthOf(sideWaits, 1);
        assert.equal(sideWaits[0]?.botId, botB.botId);
        assert.equal(sideWaits[0]?.chatId, sideB.chatId);

        yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql`DELETE FROM bot_outbox_actions WHERE command_type = 'item.reassign.notify'`,
          ),
        );
        const answered = [
          yield* answer.answerPending({
            callerNamespace: "desktop",
            botId: botB.botId,
            waitId: ownerActionWait.waitId,
            clientRequestId: "answer-rebound-owner-action",
            decision: { kind: "approve" },
          }),
          yield* answer.answerPending({
            callerNamespace: "desktop",
            botId: botB.botId,
            waitId: decisionWait.waitId,
            clientRequestId: "answer-rebound-decision",
            decision: { kind: "answer", text: "us-east" },
          }),
          yield* answer.answerPending({
            callerNamespace: "mobile",
            botId: botB.botId,
            waitId: sideWait.waitId,
            clientRequestId: "answer-rebound-side",
            decision: { kind: "approve" },
          }),
        ];
        for (const result of answered) {
          assert.isTrue(result.applied);
          assert.isNull(result.deliveryDeferredReason);
        }
        const duplicate = yield* answer.answerPending({
          callerNamespace: "mobile",
          botId: botB.botId,
          waitId: ownerActionWait.waitId,
          clientRequestId: "answer-rebound-owner-action-duplicate",
          decision: { kind: "approve" },
        });
        assert.isFalse(duplicate.applied);
        assert.isTrue(duplicate.alreadyResolved);
        assert.isNull(duplicate.deliveryActionId);
        const deliveries = yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{
                readonly action_id: string;
                readonly bot_id: string;
                readonly target_thread_id: string;
              }>`
                SELECT action_id, bot_id, target_thread_id
                FROM bot_outbox_actions
                ORDER BY action_id ASC
              `,
          ),
        );
        assert.lengthOf(deliveries, 3);
        const byAction = new Map(deliveries.map((row) => [row.action_id, row]));
        for (const [waitId, threadId] of [
          [ownerActionWait.waitId, threadHomeB],
          [decisionWait.waitId, threadHomeB],
          [sideWait.waitId, threadSideB],
        ] as const) {
          const delivery = byAction.get(BotAnswerService.botAnswerActionId(waitId));
          assert.equal(delivery?.bot_id, botB.botId);
          assert.equal(delivery?.target_thread_id, String(threadId));
        }
      }).pipe(Effect.provide(answerLayer));
      yield* fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "deleteBot blocks run-bound and native-origin waits on reassigned items until resolved",
  () =>
    withRepository(() =>
      Effect.gen(function* () {
        const repository = yield* BotRepository.BotRepository;
        const database = yield* BotPersistence.BotDatabase;
        const botA = yield* repository.createBot({ name: "Alpha" });
        const botB = yield* repository.createBot({ name: "Beta" });
        const homeA = yield* repository.getHomeChat(botA.botId);
        const item = yield* repository.createItem({
          botId: botA.botId,
          chatId: homeA.chatId,
          title: "Run-bound wait",
          status: "needs_you",
        });
        yield* repository.upsertWait({
          waitId: "wait-run-bound",
          botId: botA.botId,
          chatId: homeA.chatId,
          itemId: item.itemId,
          kind: "decision",
          reason: "Which option?",
        });
        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
              INSERT INTO chat_runs (
                run_id, bot_id, chat_id, epoch, status, created_at, updated_at
              ) VALUES (
                'run-wait-bound', ${botA.botId}, ${homeA.chatId}, 1, 'running',
                ${createdAt}, ${createdAt}
              )
            `,
          ),
        );
        yield* repository.upsertWait({
          waitId: "wait-native-origin",
          botId: botA.botId,
          itemId: item.itemId,
          kind: "approval",
          reason: "Approve tool?",
          metadata: {
            origin: {
              environmentId: HOME_ENV,
              threadId: "thread-native-origin",
              runId: "run-native-origin",
              requestId: "req-native-origin",
              version: 1,
            },
          },
        });
        yield* reassign({
          itemId: item.itemId,
          expectedVersion: 1,
          target: { kind: "bot", botId: botB.botId },
        });

        const blocked = yield* Effect.flip(repository.deleteBot(botA.botId));
        assert.equal(blocked._tag, "BotDeleteBlockedError");
        if (blocked._tag === "BotDeleteBlockedError") {
          const waitBlockers = blockersOfKind(blocked, "active_wait");
          assert.lengthOf(waitBlockers, 2);
          const runBound = waitBlockers.find((blocker) => blocker.waitId === "wait-run-bound");
          assert.equal(runBound?.itemId, item.itemId);
          assert.equal(runBound?.itemBotId, botB.botId);
          assert.equal(runBound?.waitKind, "decision");
          assert.equal(
            runBound?.resolution,
            "Resolve or cancel this wait before deleting the original bot.",
          );
          const nativeOrigin = waitBlockers.find(
            (blocker) => blocker.waitId === "wait-native-origin",
          );
          assert.equal(nativeOrigin?.itemId, item.itemId);
          assert.equal(nativeOrigin?.itemBotId, botB.botId);
          assert.include(blocked.message, item.itemId);
          assert.include(blocked.message, "wait-run-bound");
          assert.include(blocked.message, "wait-native-origin");
          assert.include(
            blocked.message,
            "Resolve or cancel this wait before deleting the original bot.",
          );
        }
        assert.equal((yield* repository.getWait("wait-run-bound")).status, "active");
        assert.equal((yield* repository.getWait("wait-native-origin")).status, "active");

        yield* repository.resolveWait({ waitId: "wait-run-bound" });
        yield* repository.resolveWait({ waitId: "wait-native-origin", status: "cancelled" });
        assert.isTrue(yield* repository.deleteBot(botA.botId));
      }),
    ),
);

it.effect(
  "deleteBot blocks active cross-bot PR watches on reassigned items until the watch ends",
  () =>
    withRepository(() =>
      Effect.gen(function* () {
        const repository = yield* BotRepository.BotRepository;
        const database = yield* BotPersistence.BotDatabase;
        const botA = yield* repository.createBot({ name: "Alpha" });
        const botB = yield* repository.createBot({ name: "Beta" });
        const item = yield* repository.createItem({ botId: botA.botId, title: "Watched PR" });
        yield* reassign({
          itemId: item.itemId,
          expectedVersion: 1,
          target: { kind: "bot", botId: botB.botId },
        });
        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql`
                INSERT INTO bot_pr_watches (
                  watch_id, bot_id, item_id, pr_key, head_sha, source, status, wait_id,
                  created_at, updated_at
                ) VALUES (
                  'watch-delete', ${botA.botId}, ${item.itemId}, 'owner/repo#9', 'sha-1',
                  't3_watch', 'active', 'wait-pr-watch-delete', ${createdAt}, ${createdAt}
                )
              `,
          ),
        );
        const blocked = yield* Effect.flip(repository.deleteBot(botA.botId));
        assert.equal(blocked._tag, "BotDeleteBlockedError");
        if (blocked._tag === "BotDeleteBlockedError") {
          const watch = blockersOfKind(blocked, "active_pr_watch")[0];
          assert.equal(watch?.watchId, "watch-delete");
          assert.equal(watch?.itemId, item.itemId);
          assert.equal(watch?.itemBotId, botB.botId);
          assert.equal(watch?.prKey, "owner/repo#9");
          assert.equal(
            watch?.resolution,
            "End or cancel this PR watch before deleting the original bot.",
          );
          assert.include(blocked.message, "watch-delete");
          assert.include(blocked.message, item.itemId);
        }
        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
              UPDATE bot_pr_watches
              SET status = 'merged', ended_at = ${createdAt}, updated_at = ${createdAt}
              WHERE watch_id = 'watch-delete'
            `,
          ),
        );
        assert.isTrue(yield* repository.deleteBot(botA.botId));
      }),
    ),
);

it.effect(
  "deleteBot blocks active cross-bot item-linked automations until paused or archived",
  () =>
    withRepository(() =>
      Effect.gen(function* () {
        const repository = yield* BotRepository.BotRepository;
        const botA = yield* repository.createBot({ name: "Alpha" });
        const botB = yield* repository.createBot({ name: "Beta" });
        const item = yield* repository.createItem({ botId: botA.botId, title: "Automated item" });
        const automationBase = {
          botId: botA.botId,
          kind: "schedule",
          timeZone: "UTC",
        } as const;
        yield* repository.upsertAutomation({
          ...automationBase,
          automationId: "auto-item-wait",
          name: "Wait on item",
          config: { itemId: item.itemId },
        });
        yield* repository.upsertAutomation({
          ...automationBase,
          automationId: "auto-once-wait",
          name: "Once on item",
          config: { once: { itemId: item.itemId } },
        });
        yield* reassign({
          itemId: item.itemId,
          expectedVersion: 1,
          target: { kind: "bot", botId: botB.botId },
        });
        const blocked = yield* Effect.flip(repository.deleteBot(botA.botId));
        assert.equal(blocked._tag, "BotDeleteBlockedError");
        if (blocked._tag === "BotDeleteBlockedError") {
          const automations = blockersOfKind(blocked, "active_item_automation");
          assert.lengthOf(automations, 2);
          const itemAutomation = automations.find(
            (blocker) => blocker.automationId === "auto-item-wait",
          );
          assert.equal(itemAutomation?.itemId, item.itemId);
          assert.equal(itemAutomation?.itemBotId, botB.botId);
          assert.equal(itemAutomation?.automationKind, "schedule");
          assert.equal(itemAutomation?.name, "Wait on item");
          assert.equal(
            itemAutomation?.resolution,
            "Pause, archive, or delete this automation before deleting the original bot.",
          );
          const onceAutomation = automations.find(
            (blocker) => blocker.automationId === "auto-once-wait",
          );
          assert.equal(onceAutomation?.itemId, item.itemId);
          assert.equal(onceAutomation?.name, "Once on item");
          assert.include(blocked.message, "auto-item-wait");
          assert.include(blocked.message, item.itemId);
          assert.include(
            blocked.message,
            "Pause, archive, or delete this automation before deleting the original bot.",
          );
        }
        yield* repository.upsertAutomation({
          ...automationBase,
          automationId: "auto-item-wait",
          name: "Wait on item",
          status: "paused",
          config: { itemId: item.itemId },
        });
        yield* repository.upsertAutomation({
          ...automationBase,
          automationId: "auto-once-wait",
          name: "Once on item",
          status: "archived",
          config: { once: { itemId: item.itemId } },
        });
        assert.isTrue(yield* repository.deleteBot(botA.botId));
      }),
    ),
);

const wrapSqlClientWithCounter = (
  sql: SqlClient.SqlClient,
): {
  readonly sql: SqlClient.SqlClient;
  readonly count: () => number;
  readonly reset: () => void;
} => {
  let queries = 0;
  const wrapped = new Proxy(sql, {
    apply(target, thisArg, argArray) {
      queries += 1;
      return Reflect.apply(
        target as unknown as (...args: ReadonlyArray<unknown>) => unknown,
        thisArg,
        argArray,
      );
    },
  });
  return {
    sql: wrapped,
    count: () => queries,
    reset: () => {
      queries = 0;
    },
  };
};

it.effect(
  "enrichBotItemRowsWithSql batches queries in O(1) SQL statements and matches per-row enrichment",
  () =>
    withRepository(() =>
      Effect.gen(function* () {
        const repository = yield* BotRepository.BotRepository;
        const database = yield* BotPersistence.BotDatabase;
        const botA = yield* repository.createBot({ name: "Alpha" });
        const botB = yield* repository.createBot({ name: "Beta" });
        const botC = yield* repository.createBot({ name: "Gamma" });

        // Mix of plain items, reassigned bot-owned items with varied outbox statuses, owner items,
        // and multi-hop items returning to the original bot.
        for (let i = 0; i < 20; i += 1) {
          yield* repository.createItem({ botId: botA.botId, title: `Plain ${i}` });
        }
        const reassignedPending = yield* repository.createItem({
          botId: botB.botId,
          title: "Pending handoff",
        });
        yield* reassign({
          itemId: reassignedPending.itemId,
          expectedVersion: 1,
          target: { kind: "bot", botId: botA.botId },
        });
        const reassignedCompleted = yield* repository.createItem({
          botId: botB.botId,
          title: "Completed handoff",
        });
        yield* reassign({
          itemId: reassignedCompleted.itemId,
          expectedVersion: 1,
          target: { kind: "bot", botId: botA.botId },
        });
        const reassignedFailed = yield* repository.createItem({
          botId: botB.botId,
          title: "Failed handoff",
        });
        yield* reassign({
          itemId: reassignedFailed.itemId,
          expectedVersion: 1,
          target: { kind: "bot", botId: botA.botId },
        });
        const reassignedMissing = yield* repository.createItem({
          botId: botC.botId,
          title: "Missing outbox handoff",
        });
        yield* reassign({
          itemId: reassignedMissing.itemId,
          expectedVersion: 1,
          target: { kind: "bot", botId: botA.botId },
        });
        const ownerItem = yield* repository.createItem({
          botId: botA.botId,
          title: "Owner assigned",
        });
        yield* reassign({
          itemId: ownerItem.itemId,
          expectedVersion: 1,
          target: { kind: "owner" },
        });
        const roundTrip = yield* repository.createItem({
          botId: botA.botId,
          title: "Round trip",
        });
        const hop1 = yield* reassign({
          itemId: roundTrip.itemId,
          expectedVersion: 1,
          target: { kind: "bot", botId: botB.botId },
        });
        const hop2 = yield* reassign({
          itemId: roundTrip.itemId,
          expectedVersion: hop1.item.version,
          target: { kind: "bot", botId: botC.botId },
        });
        yield* reassign({
          itemId: roundTrip.itemId,
          expectedVersion: hop2.item.version,
          target: { kind: "bot", botId: botA.botId },
        });

        yield* database.transaction(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`
              UPDATE bot_outbox_actions
              SET status = 'completed'
              WHERE idempotency_key = ${BotItemReassignment.itemReassignActionKey(reassignedCompleted.itemId, 1)}
            `;
            yield* sql`
              UPDATE bot_outbox_actions
              SET status = 'rejected', last_error = 'peer_offline'
              WHERE idempotency_key = ${BotItemReassignment.itemReassignActionKey(reassignedFailed.itemId, 1)}
            `;
            yield* sql`
              DELETE FROM bot_outbox_actions
              WHERE idempotency_key = ${BotItemReassignment.itemReassignActionKey(reassignedMissing.itemId, 1)}
            `;

            const rows = yield* sql<BotItemReassignment.BotItemSqlRow>`
              SELECT
                item_id, bot_id, chat_id, number, client_request_id, create_request_json,
                title, description, done_means, status, version, snoozed_until, close_note,
                last_activity_at, created_at, updated_at, closed_at, assignee_kind,
                created_by_bot_id
              FROM items
              WHERE bot_id = ${botA.botId}
              ORDER BY number ASC
            `;
            assert.isAtLeast(rows.length, 26);

            const counted = wrapSqlClientWithCounter(sql);
            assert.deepStrictEqual(
              yield* BotItemReassignment.enrichBotItemRowsWithSql(counted.sql, []),
              [],
            );
            assert.equal(counted.count(), 0);

            const plainRows = rows.filter((row) => row.title.startsWith("Plain "));
            assert.lengthOf(plainRows, 20);
            counted.reset();
            const enrichedPlain = yield* BotItemReassignment.enrichBotItemRowsWithSql(
              counted.sql,
              plainRows,
            );
            assert.lengthOf(enrichedPlain, 20);
            assert.equal(counted.count(), 1, "plain items skip outbox lookup completely");

            counted.reset();
            const batched = yield* BotItemReassignment.enrichBotItemRowsWithSql(counted.sql, rows);
            assert.equal(counted.count(), 2, "26+ mixed rows enrich in exactly 2 queries");

            counted.reset();
            const twoMixed = yield* BotItemReassignment.enrichBotItemRowsWithSql(counted.sql, [
              rows.find((row) => row.item_id === reassignedPending.itemId)!,
              rows.find((row) => row.item_id === reassignedCompleted.itemId)!,
            ]);
            assert.equal(counted.count(), 2, "query count is constant regardless of row count");
            assert.lengthOf(twoMixed, 2);

            const perRow = yield* Effect.forEach(rows, (row) =>
              BotItemReassignment.enrichBotItemRowWithSql(sql, row),
            );
            assert.deepStrictEqual(batched, perRow);

            const roundTripRecord = batched.find((item) => item.itemId === roundTrip.itemId);
            assert.isDefined(roundTripRecord);
            assert.isTrue(
              (roundTripRecord?.legacyAliases ?? []).every(
                (alias) =>
                  alias.botId !== roundTripRecord?.botId ||
                  alias.number !== roundTripRecord?.number,
              ),
            );
          }),
        );
      }),
    ),
);

it.effect("enrichBotItemRowsWithSql chunks batches above 200 items cleanly", () =>
  withRepository(() =>
    Effect.gen(function* () {
      const repository = yield* BotRepository.BotRepository;
      const database = yield* BotPersistence.BotDatabase;
      const botA = yield* repository.createBot({ name: "Bulk" });
      for (let i = 0; i < 205; i += 1) {
        yield* repository.createItem({ botId: botA.botId, title: `Bulk ${i}` });
      }
      yield* database.transaction(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const rows = yield* sql<BotItemReassignment.BotItemSqlRow>`
            SELECT
              item_id, bot_id, chat_id, number, client_request_id, create_request_json,
              title, description, done_means, status, version, snoozed_until, close_note,
              last_activity_at, created_at, updated_at, closed_at, assignee_kind,
              created_by_bot_id
            FROM items
            WHERE bot_id = ${botA.botId}
            ORDER BY number ASC
          `;
          assert.lengthOf(rows, 205);
          const counted = wrapSqlClientWithCounter(sql);
          const enriched = yield* BotItemReassignment.enrichBotItemRowsWithSql(counted.sql, rows);
          assert.lengthOf(enriched, 205);
          assert.equal(counted.count(), 2, "205 plain items split across 2 event chunks");
        }),
      );
    }),
  ),
);
