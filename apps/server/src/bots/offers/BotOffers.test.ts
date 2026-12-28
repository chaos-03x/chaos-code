import * as NodeServices from "@effect/platform-node/NodeServices";
import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { assert, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  makeRun,
  makeThread,
  runEvent,
  threadCreatedEvent,
} from "../../../testkit/PersistenceFixtures.ts";
import { makePersistenceLayers } from "../../../testkit/PersistenceLayers.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";

import * as BotService from "../runtime/BotService.ts";
import * as BotConversationService from "../runtime/BotConversationService.ts";
import * as BotRuntimeLayer from "../runtime/BotRuntimeLayer.ts";
import * as BotDatabase from "../persistence/BotDatabase.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotSchema from "../store/BotSchema.ts";
import * as BotOffers from "./BotOffers.ts";
import * as BotOfferStore from "./BotOfferStore.ts";
import { BotOfferConflictError, BotOfferValidationError } from "./BotOfferErrors.ts";

const environmentId = "env-offers";
const localEnvironment = { environmentId, label: "Offer Test Machine" };
const proposerName = "Planner";
const isBotOfferConflictError = Schema.is(BotOfferConflictError);
const isBotOfferValidationError = Schema.is(BotOfferValidationError);

interface OfferDeps {
  readonly database: BotDatabase.BotDatabase["Service"];
  readonly repository: BotRepository.BotRepository["Service"];
  readonly bots: BotService.BotService["Service"];
  readonly conversation: BotConversationService.BotConversationService["Service"];
}

const runtimeLayer = (stateDir: string) =>
  BotRuntimeLayer.layerWithOptions({ stateDir, disabled: false }).pipe(Layer.orDie);

const runWithRuntime = <A, E>(
  stateDir: string,
  effect: Effect.Effect<A, E, BotRuntimeLayer.BotRuntimeServices>,
): Effect.Effect<A, E, FileSystem.FileSystem | Path.Path> =>
  effect.pipe(Effect.provide(runtimeLayer(stateDir)));

const depsFromContext = Effect.gen(function* () {
  const database = yield* BotDatabase.BotDatabase;
  const repository = yield* BotRepository.BotRepository;
  const bots = yield* BotService.BotService;
  const conversation = yield* BotConversationService.BotConversationService;
  return { database, repository, bots, conversation } satisfies OfferDeps;
});

const withOfferRuntime = <A, E>(
  use: (deps: OfferDeps) => Effect.Effect<A, E, BotRuntimeLayer.BotRuntimeServices>,
): Effect.Effect<A, E | PlatformError.PlatformError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* Path.Path;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bot-offers-" });
    return yield* Effect.gen(function* () {
      const deps = yield* depsFromContext;
      return yield* use(deps);
    }).pipe(
      Effect.provide(runtimeLayer(stateDir)),
      Effect.ensuring(
        BotRuntimeLayer.makeBotStateDirWritable(stateDir).pipe(
          Effect.andThen(fs.remove(stateDir, { recursive: true, force: true })),
          Effect.ignore,
        ),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer));

const seedOpenOffer = (
  deps: OfferDeps,
  options: {
    readonly offerId?: string;
    readonly name?: string;
    readonly purpose?: string;
    readonly templateId?: string | null;
    readonly destinationEnvironmentId?: string;
    readonly proposerBotId?: string;
    readonly proposerChatId?: string;
  } = {},
) =>
  Effect.gen(function* () {
    const offerId = options.offerId ?? "bot-offer:test-1";
    const name = options.name ?? "Release Bot";
    const purpose = options.purpose ?? "Watch releases and report risks.";
    const templateId = options.templateId ?? null;
    const destinationEnvironmentId = options.destinationEnvironmentId ?? environmentId;
    const botId = options.proposerBotId ?? "planner-bot";
    const chatId = options.proposerChatId ?? "planner-chat";
    const nowIso = "2026-12-01T00:00:00.000Z";
    const record = BotOffers.buildOpenBotOfferRecord({
      offerId,
      proposer: {
        botId,
        botName: proposerName,
        chatId,
        threadId: "thread-offer-1",
        runId: "run-offer-1",
      },
      proposal: { name, purpose, templateId },
      destination: { environmentId: destinationEnvironmentId, label: "Offer Test Machine" },
      nowIso,
    });
    const payloadDigest = BotOfferStore.botOfferPayloadDigest({
      botId,
      chatId,
      name,
      purpose,
      templateId,
    });
    yield* deps.database.transaction(
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        Effect.gen(function* () {
          yield* BotOfferStore.insertBotOfferWithSql(sql, {
            offerId,
            payloadDigest,
            record,
            nowIso,
          });
          yield* BotOfferStore.appendBotOfferChangeWithSql(sql, {
            offerId,
            botId,
            version: 1,
            createdAt: nowIso,
          });
        }),
      ),
    );
    return record;
  });

const seedProposer = (deps: OfferDeps) =>
  Effect.gen(function* () {
    const created = yield* deps.bots.createBotBlank({ name: proposerName });
    const offer = yield* seedOpenOffer(deps, {
      proposerBotId: created.bot.botId,
      proposerChatId: created.homeChat.chatId,
    });
    return { bot: created.bot, chat: created.homeChat, offer };
  });

const countRows = (sqlText: string) =>
  Effect.gen(function* () {
    const database = yield* BotDatabase.BotDatabase;
    const rows = yield* database.transaction(
      Effect.flatMap(SqlClient.SqlClient, (sql) => sql.unsafe<{ readonly count: number }>(sqlText)),
    );
    return Number(rows[0]?.count ?? 0);
  });

const confirmation = (
  deps: OfferDeps,
  offerId: string,
  digest: string,
  extra: Partial<Parameters<typeof BotOffers.confirmBotOffer>[1]> = {},
) =>
  BotOffers.confirmBotOffer(deps, {
    offerId,
    expectedPreviewDigest: digest,
    localEnvironment,
    ...extra,
  });

it.effect("preview validates name, template and destination and becomes stale after changes", () =>
  withOfferRuntime((deps) =>
    Effect.gen(function* () {
      const { offer } = yield* seedProposer(deps);
      const offerId = offer.offerId;
      yield* deps.bots.createBotBlank({ name: "Taken Name" });

      const valid = yield* BotOffers.previewBotOffer({
        database: deps.database,
        offerId,
        localEnvironment,
      });
      assert.isTrue(valid.preview.canConfirm);
      assert.isNotNull(valid.preview.previewDigest);
      assert.deepEqual(valid.preview.proposal, {
        name: "Release Bot",
        purpose: "Watch releases and report risks.",
        templateId: null,
      });

      const edited = yield* BotOffers.previewBotOffer({
        database: deps.database,
        offerId,
        name: "Edited Bot",
        purpose: "Ship release notes.",
        localEnvironment,
      });
      assert.deepEqual(edited.preview.proposal, {
        name: "Edited Bot",
        purpose: "Ship release notes.",
        templateId: null,
      });
      assert.notEqual(edited.preview.previewDigest, valid.preview.previewDigest);

      const taken = yield* BotOffers.previewBotOffer({
        database: deps.database,
        offerId,
        name: "Taken Name",
        localEnvironment,
      });
      assert.isFalse(taken.preview.canConfirm);
      assert.isTrue(taken.preview.issues.some((entry) => entry.code === "name_taken"));
      assert.isNotNull(taken.preview.previewDigest);

      const missingTemplate = yield* BotOffers.previewBotOffer({
        database: deps.database,
        offerId,
        localEnvironment,
      });
      assert.isFalse(
        missingTemplate.preview.issues.some((entry) => entry.code === "template_missing"),
      );
      const missingSeed = yield* seedOpenOffer(deps, {
        offerId: "bot-offer:missing-template",
        templateId: "no-such-template",
        proposerBotId: "planner-bot",
        proposerChatId: "planner-chat",
      });
      const missing = yield* BotOffers.previewBotOffer({
        database: deps.database,
        offerId: missingSeed.offerId,
        localEnvironment,
      });
      assert.isFalse(missing.preview.canConfirm);
      assert.isTrue(missing.preview.issues.some((entry) => entry.code === "template_missing"));
      assert.isNull(missing.preview.template);

      yield* seedOpenOffer(deps, {
        offerId: "bot-offer:invalid-template",
        templateId: "custom-invalid",
        proposerBotId: "planner-bot",
        proposerChatId: "planner-chat",
      });
      yield* deps.bots.saveCustomTemplate({
        templateId: "custom-invalid",
        name: "Invalid Custom",
        template: { skills: ["definitely-not-a-skill"] },
      });
      const invalid = yield* BotOffers.previewBotOffer({
        database: deps.database,
        offerId: "bot-offer:invalid-template",
        localEnvironment,
      });
      assert.isTrue(invalid.preview.issues.some((entry) => entry.code === "template_invalid"));

      const wrongDestination = yield* BotOffers.previewBotOffer({
        database: deps.database,
        offerId,
        localEnvironment: { environmentId: "other-env", label: "Other Machine" },
      });
      assert.isFalse(wrongDestination.preview.canConfirm);
      assert.isTrue(
        wrongDestination.preview.issues.some((entry) => entry.code === "destination_unavailable"),
      );

      // A stale preview is refused before any Bot is created.
      const staleDigest = edited.preview.previewDigest!;
      yield* deps.bots.createBotBlank({ name: "Edited Bot" });
      const stale = yield* Effect.flip(
        confirmation(deps, offerId, staleDigest, {
          name: "Edited Bot",
          purpose: "Ship release notes.",
        }),
      );
      assert.isTrue(isBotOfferConflictError(stale) && stale.code === "preview_stale");
      assert.equal(
        yield* countRows("SELECT COUNT(*) AS count FROM bots WHERE name = 'Edited Bot'"),
        1,
      );
      const stillOpen = yield* BotOffers.getBotOffer({ database: deps.database, offerId });
      assert.equal(stillOpen.record.state, "open");

      // Confirming an invalid deterministic preview reports the field instead of creating.
      const missingDigest = missing.preview.previewDigest!;
      const missingConfirm = yield* Effect.flip(
        confirmation(deps, missingSeed.offerId, missingDigest),
      );
      assert.isTrue(
        isBotOfferValidationError(missingConfirm) && missingConfirm.field === "templateId",
      );
      const wrongDestinationConfirm = yield* Effect.flip(
        confirmation(deps, offerId, wrongDestination.preview.previewDigest!, {
          localEnvironment: { environmentId: "other-env", label: "Other Machine" },
        }),
      );
      assert.isTrue(
        isBotOfferConflictError(wrongDestinationConfirm) &&
          wrongDestinationConfirm.code === "destination_unavailable",
      );
    }),
  ),
);

it.effect("confirm creates a blank Bot with the edited name and purpose once", () =>
  withOfferRuntime((deps) =>
    Effect.gen(function* () {
      const { bot: proposer, offer } = yield* seedProposer(deps);
      const preview = yield* BotOffers.previewBotOffer({
        database: deps.database,
        offerId: offer.offerId,
        name: "Edited Release Bot",
        purpose: "Ship release notes.",
        localEnvironment,
      });
      const created = yield* confirmation(deps, offer.offerId, preview.preview.previewDigest!, {
        name: "Edited Release Bot",
        purpose: "Ship release notes.",
        clientRequestId: "human-confirm-1",
      });
      assert.equal(created.outcome, "created");
      assert.equal(created.offer.state, "created");
      assert.equal(created.offer.proposer.botId, proposer.botId);
      assert.isNotNull(created.bot);
      assert.equal(created.bot?.name, "Edited Release Bot");
      assert.equal(created.bot?.templateId, null);
      assert.isNotNull(created.bot?.botId);
      assert.equal(created.offer.createdBotId, created.bot?.botId);
      assert.isTrue(created.offer.createdBotExists);

      const soul = yield* deps.repository.readHomeFile(created.bot!.botId, "SOUL.md");
      assert.equal(soul.content, "## Goal\nShip release notes.");
      const greetingCount = yield* countRows(
        `SELECT COUNT(*) AS count FROM bot_outbox_actions WHERE command_type = 'first.greeting' AND bot_id = '${created.bot!.botId}'`,
      );
      assert.equal(greetingCount, 1);
      const greetingStatus = yield* countRows(
        `SELECT COUNT(*) AS count FROM bots WHERE bot_id = '${created.bot!.botId}' AND kickoff_status = 'pending' AND first_greeting_status = 'pending'`,
      );
      assert.equal(greetingStatus, 1);
      const offerChanges = yield* countRows(
        `SELECT COUNT(*) AS count FROM bot_changes WHERE resource_kind = 'bot_offer' AND resource_id = '${offer.offerId}'`,
      );
      assert.equal(offerChanges, 2);

      const replay = yield* confirmation(deps, offer.offerId, preview.preview.previewDigest!, {
        name: "Edited Release Bot",
        purpose: "Ship release notes.",
        clientRequestId: "human-confirm-2",
      });
      assert.equal(replay.outcome, "replayed");
      assert.equal(replay.bot?.botId, created.bot?.botId);
      assert.equal(replay.offer.state, "created");
      assert.equal(
        yield* countRows("SELECT COUNT(*) AS count FROM bots WHERE name = 'Edited Release Bot'"),
        1,
      );
      assert.equal(
        yield* countRows(
          `SELECT COUNT(*) AS count FROM bot_requests WHERE operation = 'bots.create'`,
        ),
        1,
      );

      const dismissed = yield* BotOffers.dismissBotOffer({
        database: deps.database,
        offerId: offer.offerId,
        clientRequestId: "human-dismiss-after-create",
      });
      assert.equal(dismissed.outcome, "already_created");
      assert.equal(dismissed.offer.state, "created");
    }),
  ),
);

it.effect("confirm from a template seeds paused schedules and preserves the template", () =>
  withOfferRuntime((deps) =>
    Effect.gen(function* () {
      const { bot, chat } = yield* seedProposer(deps);
      yield* seedOpenOffer(deps, {
        offerId: "bot-offer:template",
        name: "Dependency Watch",
        templateId: "dependency-updates",
        proposerBotId: bot.botId,
        proposerChatId: chat.chatId,
      });
      const preview = yield* BotOffers.previewBotOffer({
        database: deps.database,
        offerId: "bot-offer:template",
        localEnvironment,
      });
      assert.isTrue(preview.preview.canConfirm);
      assert.equal(preview.preview.template?.templateId, "dependency-updates");
      assert.equal(preview.preview.template?.schedules.length, 1);

      const created = yield* confirmation(
        deps,
        "bot-offer:template",
        preview.preview.previewDigest!,
      );
      assert.equal(created.outcome, "created");
      assert.equal(created.bot?.templateId, "dependency-updates");
      const automations = yield* deps.repository.listAutomations(created.bot!.botId);
      assert.equal(automations.length, 1);
      assert.equal(automations[0]?.enabled, false);
      assert.equal(automations[0]?.status, "paused");
      assert.equal(automations[0]?.timeZone, "UTC");
      const setup = yield* deps.repository.readHomeFile(created.bot!.botId, "template/setup.json");
      assert.include(setup.content ?? "", "dependency-updates");
      const skill = yield* deps.repository.readHomeFile(
        created.bot!.botId,
        "skills/dependency-upgrade/SKILL.md",
      );
      assert.isNotNull(skill.content);
      const activeAutomations = yield* countRows(
        `SELECT COUNT(*) AS count FROM automations WHERE bot_id = '${created.bot!.botId}' AND enabled = 1`,
      );
      assert.equal(activeAutomations, 0);
    }),
  ),
);

it.effect("confirm from a custom template creates its skills, soul and paused schedule", () =>
  withOfferRuntime((deps) =>
    Effect.gen(function* () {
      const { bot, chat } = yield* seedProposer(deps);
      yield* deps.bots.saveCustomTemplate({
        templateId: "custom-offer",
        name: "Custom Offer Template",
        description: "Handles custom offers.",
        template: {
          skills: ["status-brief"],
          soul: "You handle custom offers.",
          schedules: [
            {
              id: "weekly",
              when: "Mondays",
              what: "Weekly offer report",
              rrule: "0 9 * * 1",
              prompt: "Write the weekly report.",
              enabledByDefault: false,
            },
          ],
        },
      });
      yield* seedOpenOffer(deps, {
        offerId: "bot-offer:custom",
        name: "Custom Offer Bot",
        templateId: "custom-offer",
        proposerBotId: bot.botId,
        proposerChatId: chat.chatId,
      });
      const preview = yield* BotOffers.previewBotOffer({
        database: deps.database,
        offerId: "bot-offer:custom",
        localEnvironment,
      });
      assert.isTrue(preview.preview.canConfirm);
      assert.equal(preview.preview.template?.name, "Custom Offer Template");
      const created = yield* confirmation(deps, "bot-offer:custom", preview.preview.previewDigest!);
      assert.equal(created.outcome, "created");
      const soul = yield* deps.repository.readHomeFile(created.bot!.botId, "SOUL.md");
      assert.equal(soul.content, "You handle custom offers.");
      const skill = yield* deps.repository.readHomeFile(
        created.bot!.botId,
        "skills/status-brief/SKILL.md",
      );
      assert.isNotNull(skill.content);
      const automations = yield* deps.repository.listAutomations(created.bot!.botId);
      assert.equal(automations.length, 1);
      assert.equal(automations[0]?.enabled, false);

      // Deleting the template after a preview makes confirmation stale.
      yield* seedOpenOffer(deps, {
        offerId: "bot-offer:custom-stale",
        name: "Second Custom Bot",
        templateId: "custom-offer",
        proposerBotId: bot.botId,
        proposerChatId: chat.chatId,
      });
      const previewBeforeDelete = yield* BotOffers.previewBotOffer({
        database: deps.database,
        offerId: "bot-offer:custom-stale",
        localEnvironment,
      });
      yield* deps.bots.deleteCustomTemplate("custom-offer");
      const afterDelete = yield* Effect.flip(
        confirmation(deps, "bot-offer:custom-stale", previewBeforeDelete.preview.previewDigest!),
      );
      assert.isTrue(isBotOfferConflictError(afterDelete));
      assert.equal(
        yield* countRows("SELECT COUNT(*) AS count FROM bots WHERE name = 'Second Custom Bot'"),
        0,
      );
    }),
  ),
);

it.effect("two simultaneous human confirmations create one Bot and both replay cleanly", () =>
  withOfferRuntime((deps) =>
    Effect.gen(function* () {
      const { offer } = yield* seedProposer(deps);
      const preview = yield* BotOffers.previewBotOffer({
        database: deps.database,
        offerId: offer.offerId,
        localEnvironment,
      });
      const digest = preview.preview.previewDigest!;
      const [first, second] = yield* Effect.all(
        [
          confirmation(deps, offer.offerId, digest, { clientRequestId: "race-human-a" }),
          confirmation(deps, offer.offerId, digest, { clientRequestId: "race-human-b" }),
        ],
        { concurrency: "unbounded" },
      );
      assert.deepEqual([first.outcome, second.outcome].toSorted(), ["created", "replayed"]);
      assert.equal(first.bot?.botId, second.bot?.botId);
      assert.equal(first.offer.createdBotId, second.offer.createdBotId);
      assert.equal(first.offer.state, "created");
      assert.equal(second.offer.state, "created");
      assert.equal(
        yield* countRows("SELECT COUNT(*) AS count FROM bots WHERE name = 'Release Bot'"),
        1,
      );
      assert.equal(
        yield* countRows(
          `SELECT COUNT(*) AS count FROM bot_requests WHERE operation = 'bots.create'`,
        ),
        1,
      );
      assert.equal(
        yield* countRows(
          `SELECT COUNT(*) AS count FROM bot_outbox_actions WHERE command_type = 'first.greeting' AND bot_id = '${first.bot!.botId}'`,
        ),
        1,
      );
    }),
  ),
);

it.effect("confirm and dismiss race to one terminal state", () =>
  withOfferRuntime((deps) =>
    Effect.gen(function* () {
      const { offer } = yield* seedProposer(deps);
      const preview = yield* BotOffers.previewBotOffer({
        database: deps.database,
        offerId: offer.offerId,
        localEnvironment,
      });
      const digest = preview.preview.previewDigest!;
      const [confirmExit, dismissResult] = yield* Effect.all(
        [
          Effect.exit(
            confirmation(deps, offer.offerId, digest, { clientRequestId: "race-confirm" }),
          ),
          BotOffers.dismissBotOffer({
            database: deps.database,
            offerId: offer.offerId,
            clientRequestId: "race-dismiss",
          }),
        ],
        { concurrency: "unbounded" },
      );
      const finalOffer = yield* BotOffers.getBotOffer({
        database: deps.database,
        offerId: offer.offerId,
      });
      const releaseBotCount = yield* countRows(
        "SELECT COUNT(*) AS count FROM bots WHERE name = 'Release Bot'",
      );
      if (finalOffer.record.state === "created") {
        assert.equal(dismissResult.outcome, "already_created");
        assert.equal(dismissResult.offer.state, "created");
        assert.isTrue(confirmExit._tag === "Success");
        if (confirmExit._tag === "Success") {
          assert.equal(confirmExit.value.outcome, "created");
          assert.equal(confirmExit.value.bot?.botId, finalOffer.record.createdBotId);
        }
        assert.equal(releaseBotCount, 1);
      } else {
        assert.equal(finalOffer.record.state, "dismissed");
        assert.equal(finalOffer.createdBotExists, false);
        assert.equal(dismissResult.outcome, "dismissed");
        assert.equal(dismissResult.offer.state, "dismissed");
        assert.isTrue(confirmExit._tag === "Failure");
        if (confirmExit._tag === "Failure") {
          const failed = Cause.squash(confirmExit.cause);
          assert.isTrue(isBotOfferConflictError(failed) && failed.code === "offer_dismissed");
        }
        assert.equal(releaseBotCount, 0);
      }

      // The other order: dismiss wins, and a later confirm fails honestly without a Bot.
      yield* seedOpenOffer(deps, {
        offerId: "bot-offer:dismiss-first",
        name: "Dismissed Bot",
        proposerBotId: "planner-bot",
        proposerChatId: "planner-chat",
      });
      const secondPreview = yield* BotOffers.previewBotOffer({
        database: deps.database,
        offerId: "bot-offer:dismiss-first",
        localEnvironment,
      });
      const dismissed = yield* BotOffers.dismissBotOffer({
        database: deps.database,
        offerId: "bot-offer:dismiss-first",
      });
      assert.equal(dismissed.outcome, "dismissed");
      assert.equal(dismissed.offer.state, "dismissed");
      const again = yield* BotOffers.dismissBotOffer({
        database: deps.database,
        offerId: "bot-offer:dismiss-first",
      });
      assert.equal(again.outcome, "already_dismissed");
      const denied = yield* Effect.flip(
        confirmation(deps, "bot-offer:dismiss-first", secondPreview.preview.previewDigest!),
      );
      assert.isTrue(isBotOfferConflictError(denied) && denied.code === "offer_dismissed");
      assert.equal(
        yield* countRows("SELECT COUNT(*) AS count FROM bots WHERE name = 'Dismissed Bot'"),
        0,
      );
      const terminalPreview = yield* BotOffers.previewBotOffer({
        database: deps.database,
        offerId: "bot-offer:dismiss-first",
        localEnvironment,
      });
      assert.isFalse(terminalPreview.preview.canConfirm);
      assert.isNull(terminalPreview.preview.previewDigest);
      assert.equal(terminalPreview.preview.state, "dismissed");
    }),
  ),
);

it.effect(
  "a failed resolution rolls back the Bot and offer together; retry then succeeds once",
  () =>
    withOfferRuntime((deps) =>
      Effect.gen(function* () {
        const { offer } = yield* seedProposer(deps);
        const preview = yield* BotOffers.previewBotOffer({
          database: deps.database,
          offerId: offer.offerId,
          localEnvironment,
        });
        const digest = preview.preview.previewDigest!;
        const botsBefore = yield* countRows("SELECT COUNT(*) AS count FROM bots");
        const chatsBefore = yield* countRows("SELECT COUNT(*) AS count FROM chats");
        const greetingsBefore = yield* countRows(
          "SELECT COUNT(*) AS count FROM bot_outbox_actions WHERE command_type = 'first.greeting'",
        );

        // Simulate a crash/failure between Bot creation and marking the offer created: the trigger
        // aborts the offer update, so the whole resolution transaction must roll back.
        yield* deps.database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql`
          CREATE TRIGGER offer_update_failure
          BEFORE UPDATE ON bot_requests
          WHEN OLD.operation = 'bot.offers'
          BEGIN
            SELECT RAISE(ABORT, 'simulated crash before offer commit');
          END
        `,
          ),
        );
        const crashed = yield* Effect.exit(
          confirmation(deps, offer.offerId, digest, { clientRequestId: "crash-confirm" }),
        );
        assert.isTrue(crashed._tag === "Failure");
        assert.equal(yield* countRows("SELECT COUNT(*) AS count FROM bots"), botsBefore);
        assert.equal(yield* countRows("SELECT COUNT(*) AS count FROM chats"), chatsBefore);
        assert.equal(
          yield* countRows(
            `SELECT COUNT(*) AS count FROM bot_requests WHERE operation = 'bots.create'`,
          ),
          0,
        );
        assert.equal(
          yield* countRows(
            `SELECT COUNT(*) AS count FROM bot_outbox_actions WHERE command_type = 'first.greeting'`,
          ),
          greetingsBefore,
        );
        const afterCrash = yield* BotOffers.getBotOffer({
          database: deps.database,
          offerId: offer.offerId,
        });
        assert.equal(afterCrash.record.state, "open");

        yield* deps.database.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) => sql`DROP TRIGGER offer_update_failure`),
        );
        const retried = yield* confirmation(deps, offer.offerId, digest, {
          clientRequestId: "crash-confirm",
        });
        assert.equal(retried.outcome, "created");
        assert.equal(retried.offer.state, "created");
        assert.equal(yield* countRows("SELECT COUNT(*) AS count FROM bots"), botsBefore + 1);
        assert.equal(
          yield* countRows(`SELECT COUNT(*) AS count FROM bots WHERE name = 'Release Bot'`),
          1,
        );
        assert.equal(
          yield* countRows(
            `SELECT COUNT(*) AS count FROM bot_requests WHERE operation = 'bots.create'`,
          ),
          1,
        );
      }),
    ),
);

it.effect(
  "confirmed offers survive a restart, stay terminal after Bot deletion and create no new jobs",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bot-offers-restart-" });
      yield* Effect.gen(function* () {
        yield* runWithRuntime(
          stateDir,
          Effect.gen(function* () {
            const deps = yield* depsFromContext;
            const { offer } = yield* seedProposer(deps);
            const migrationsBefore = yield* countRows(
              "SELECT COUNT(*) AS count FROM bot_schema_migrations",
            );
            const preview = yield* BotOffers.previewBotOffer({
              database: deps.database,
              offerId: offer.offerId,
              localEnvironment,
            });
            const created = yield* confirmation(
              deps,
              offer.offerId,
              preview.preview.previewDigest!,
              { clientRequestId: "restart-confirm" },
            );
            assert.equal(created.outcome, "created");
            const migrationsAfter = yield* countRows(
              "SELECT COUNT(*) AS count FROM bot_schema_migrations",
            );
            assert.equal(migrationsAfter, migrationsBefore);
          }),
        );

        yield* runWithRuntime(
          stateDir,
          Effect.gen(function* () {
            const deps = yield* depsFromContext;
            const persisted = yield* BotOffers.getBotOffer({
              database: deps.database,
              offerId: "bot-offer:test-1",
            });
            assert.equal(persisted.record.state, "created");
            assert.isTrue(persisted.createdBotExists);
            assert.isNotNull(persisted.record.createdBotId);
            const preview = yield* BotOffers.previewBotOffer({
              database: deps.database,
              offerId: "bot-offer:test-1",
              localEnvironment,
            });
            assert.equal(preview.preview.state, "created");
            assert.isFalse(preview.preview.canConfirm);
            assert.isNull(preview.preview.previewDigest);
            const replay = yield* confirmation(deps, "bot-offer:test-1", "unused-digest");
            assert.equal(replay.outcome, "replayed");
            assert.equal(replay.bot?.botId, persisted.record.createdBotId);
            assert.equal(
              yield* countRows("SELECT COUNT(*) AS count FROM bots WHERE name = 'Release Bot'"),
              1,
            );
            assert.equal(
              yield* countRows(
                `SELECT COUNT(*) AS count FROM bot_outbox_actions WHERE command_type = 'first.greeting' AND bot_id = '${persisted.record.createdBotId}'`,
              ),
              1,
            );

            yield* deps.repository.deleteBot(persisted.record.createdBotId!);
            const deleted = yield* BotOffers.getBotOffer({
              database: deps.database,
              offerId: "bot-offer:test-1",
            });
            assert.equal(deleted.record.state, "created");
            assert.isFalse(deleted.createdBotExists);
            const afterDeleteConfirm = yield* confirmation(
              deps,
              "bot-offer:test-1",
              "unused-digest",
            );
            assert.equal(afterDeleteConfirm.outcome, "replayed");
            assert.isNull(afterDeleteConfirm.bot);
            assert.equal(afterDeleteConfirm.offer.state, "created");
            assert.isFalse(afterDeleteConfirm.offer.createdBotExists);
            assert.equal(
              yield* countRows("SELECT COUNT(*) AS count FROM bots WHERE name = 'Release Bot'"),
              0,
            );
            assert.equal(
              yield* countRows(
                `SELECT COUNT(*) AS count FROM bot_outbox_actions WHERE command_type = 'first.greeting' AND status = 'pending' AND bot_id = '${persisted.record.createdBotId}'`,
              ),
              0,
            );
            const dismiss = yield* BotOffers.dismissBotOffer({
              database: deps.database,
              offerId: "bot-offer:test-1",
            });
            assert.equal(dismiss.outcome, "already_created");
            assert.equal(dismiss.offer.state, "created");
          }),
        );
      }).pipe(
        Effect.ensuring(
          BotRuntimeLayer.makeBotStateDirWritable(stateDir).pipe(
            Effect.andThen(fs.remove(stateDir, { recursive: true, force: true })),
            Effect.ignore,
          ),
        ),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("unknown offers and destination mismatches fail honestly", () =>
  withOfferRuntime((deps) =>
    Effect.gen(function* () {
      const { offer } = yield* seedProposer(deps);
      const getMissing = yield* Effect.flip(
        BotOffers.getBotOffer({ database: deps.database, offerId: "missing-offer" }),
      );
      assert.equal(getMissing._tag, "BotOfferNotFoundError");
      const seedMismatch = yield* seedOpenOffer(deps, {
        offerId: "bot-offer:mismatch",
        name: "Mismatch Bot",
        destinationEnvironmentId: "env-other",
        proposerBotId: "planner-bot",
        proposerChatId: "planner-chat",
      });
      const preview = yield* BotOffers.previewBotOffer({
        database: deps.database,
        offerId: seedMismatch.offerId,
        localEnvironment,
      });
      assert.isFalse(preview.preview.canConfirm);
      assert.isTrue(
        preview.preview.issues.some((entry) => entry.code === "destination_unavailable"),
      );
      const denied = yield* Effect.flip(
        confirmation(deps, seedMismatch.offerId, preview.preview.previewDigest!),
      );
      assert.isTrue(isBotOfferConflictError(denied) && denied.code === "destination_unavailable");
      // Existing offer remains open after denied confirm, and migrations remain untouched.
      const unchanged = yield* BotOffers.getBotOffer({
        database: deps.database,
        offerId: seedMismatch.offerId,
      });
      assert.equal(unchanged.record.state, "open");
      assert.equal(
        yield* countRows("SELECT COUNT(*) AS count FROM bot_schema_migrations"),
        BotSchema.BOT_FULL_MIGRATIONS.length,
      );
      assert.isNotNull(offer);
    }),
  ),
);

it.effect(
  "notice persists in the real projection store as a system_notice with the Bot offer pointer",
  () => {
    const { layerAll } = makePersistenceLayers();
    return Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const now = DateTime.makeUnsafe("2026-12-02T00:00:00.000Z");
      const threadId = ThreadId.make("thread-offer-store");
      yield* eventSink.write({
        events: [threadCreatedEvent("event:thread:offer-store", makeThread(threadId, now))],
      });
      yield* eventSink.write({
        events: [
          runEvent(
            "event:run:offer-store",
            "run.created",
            makeRun(threadId, RunId.make("run-offer-store"), now),
          ),
        ],
      });
      const record = BotOffers.buildOpenBotOfferRecord({
        offerId: "bot-offer:stored-1",
        proposer: {
          botId: "planner-bot",
          botName: "Planner",
          chatId: "planner-chat",
          threadId: String(threadId),
          runId: "run-offer-store",
        },
        proposal: { name: "Release Bot", purpose: "Watch releases.", templateId: null },
        destination: { environmentId, label: "Offer Test Machine" },
        nowIso: DateTime.formatIso(now),
      });
      assert.equal(
        yield* BotOffers.ensureBotOfferNotice({ eventSink, projections, record }),
        "written",
      );
      assert.equal(
        yield* BotOffers.ensureBotOfferNotice({ eventSink, projections, record }),
        "already_present",
      );
      const item = yield* projections.getTurnItem({
        threadId,
        itemId: BotOffers.botOfferNoticeItemId(record.offerId),
      });
      assert.isNotNull(item);
      assert.equal(item?.type, "system_notice");
      if (item?.type === "system_notice") {
        assert.equal(item.botOffer?.offerId, record.offerId);
        assert.include(item.message, "Planner suggests a new Bot, Release Bot:");
      }
      const records = yield* projections.getThreadRecords(threadId, ["turnItems"]);
      assert.equal(records.turnItems.filter((entry) => entry.type === "system_notice").length, 1);
    }).pipe(Effect.provide(layerAll));
  },
);
