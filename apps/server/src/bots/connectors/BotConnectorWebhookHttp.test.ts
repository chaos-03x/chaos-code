import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import * as BotMaintenanceGateModule from "../core/BotMaintenanceGate.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotSchema from "../store/BotSchema.ts";
import * as BotConnectorWebhookHttp from "./BotConnectorWebhookHttp.ts";
import * as LocalConnectorHostService from "./LocalConnectorHostService.ts";

const withTempDir = <A, E>(
  use: (stateDir: string) => Effect.Effect<A, E | PlatformError.PlatformError>,
): Effect.Effect<A, E | PlatformError.PlatformError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-lark-webhook-" });
    return yield* use(stateDir).pipe(
      Effect.ensuring(fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore)),
    );
  }).pipe(Effect.provide(NodeServices.layer));

const larkEventEnvelope = (eventId: string, token: string) =>
  JSON.stringify({
    schema: "2.0",
    header: {
      event_id: eventId,
      event_type: "im.message.receive_v1",
      token,
      create_time: "1735689600000",
    },
    event: {
      sender: {
        sender_id: { open_id: "ou_user" },
        sender_type: "user",
      },
      message: {
        message_id: `om_${eventId}`,
        chat_id: "oc_hook_1",
        chat_type: "group",
        message_type: "text",
        content: JSON.stringify({ text: "@_user_1 hello" }),
        mentions: [{ key: "@_user_1", id: { open_id: "ou_bot" }, name: "Bot" }],
      },
    },
  });

it.effect(
  "serves the authenticated Lark webhook route with bounded bodies and maintenance gate",
  () =>
    withTempDir((stateDir) =>
      Effect.scoped(
        Effect.gen(function* () {
          const database = BotPersistence.layerBotDatabase(
            stateDir,
            BotSchema.BOT_FULL_MIGRATIONS,
          ).pipe(Layer.provide(NodeServices.layer));
          const repository = BotRepository.layer.pipe(Layer.provideMerge(database));
          const hostLayer = LocalConnectorHostService.layer.pipe(
            Layer.provideMerge(repository),
            Layer.provideMerge(BotMaintenanceGateModule.layerBotMaintenanceGate),
          );
          return yield* Effect.gen(function* () {
            const host = yield* LocalConnectorHostService.LocalConnectorHostService;
            const gate = yield* BotMaintenanceGateModule.BotMaintenanceGate;
            const repo = yield* BotRepository.BotRepository;
            const route = yield* HttpRouter.toHttpEffect(BotConnectorWebhookHttp.layer);

            const bot = yield* repo.createBot({ name: "Lark Webhook Bot" });
            yield* host.connectAccount({
              accountId: "lark-webhook-account",
              botId: bot.botId,
              platform: "lark",
              externalAccountId: "cli_hook_app",
              config: {
                appId: "cli_hook_app",
                appSecret: "hook-app-secret",
                verificationToken: "verify-token",
                botOpenId: "ou_bot",
              },
            });

            const post = (path: string, body: string) =>
              route.pipe(
                Effect.provideService(
                  HttpServerRequest.HttpServerRequest,
                  HttpServerRequest.fromWeb(
                    new Request(`http://localhost${path}`, {
                      method: "POST",
                      headers: { "content-type": "application/json" },
                      body,
                    }),
                  ),
                ),
                Effect.map(HttpServerResponse.toWeb),
              );
            const jsonBody = (response: Response) =>
              Effect.promise(() => response.json() as Promise<unknown>);
            const textBody = (response: Response) => Effect.promise(() => response.text());

            const challenge = yield* post(
              "/bot-connectors/lark/webhook/lark-webhook-account",
              JSON.stringify({
                type: "url_verification",
                challenge: "challenge-abc",
                token: "verify-token",
              }),
            );
            assert.equal(challenge.status, 200);
            assert.equal(challenge.headers.get("cache-control"), "no-store");
            assert.deepEqual(yield* jsonBody(challenge), { challenge: "challenge-abc" });

            const badToken = yield* post(
              "/bot-connectors/lark/webhook/lark-webhook-account",
              JSON.stringify({
                type: "url_verification",
                challenge: "challenge-secret-123",
                token: "wrong-token",
              }),
            );
            assert.isTrue(badToken.status === 401 || badToken.status === 403);
            const badTokenText = yield* textBody(badToken);
            assert.isFalse(badTokenText.includes("challenge-secret-123"));
            assert.isFalse(badTokenText.includes("wrong-token"));
            assert.isFalse(badTokenText.includes("verify-token"));

            const unknown = yield* post(
              "/bot-connectors/lark/webhook/missing-account",
              JSON.stringify({
                type: "url_verification",
                challenge: "challenge-unknown-999",
                token: "verify-token",
              }),
            );
            assert.equal(unknown.status, 404);
            const unknownText = yield* textBody(unknown);
            assert.isFalse(unknownText.includes("challenge-unknown-999"));
            assert.deepEqual(JSON.parse(unknownText), { error: "account_not_found" });

            const accepted = yield* post(
              "/bot-connectors/lark/webhook/lark-webhook-account",
              larkEventEnvelope("evt-hook-1", "verify-token"),
            );
            assert.equal(accepted.status, 200);
            assert.deepEqual(yield* jsonBody(accepted), {
              ok: true,
              disposition: "accepted",
              eventId: "evt-hook-1",
            });

            const duplicate = yield* post(
              "/bot-connectors/lark/webhook/lark-webhook-account",
              larkEventEnvelope("evt-hook-1", "verify-token"),
            );
            assert.equal(duplicate.status, 200);
            assert.deepEqual(yield* jsonBody(duplicate), {
              ok: true,
              disposition: "duplicate",
              eventId: "evt-hook-1",
            });

            const invalidJson = yield* post(
              "/bot-connectors/lark/webhook/lark-webhook-account",
              "{not-json",
            );
            assert.equal(invalidJson.status, 400);
            assert.deepEqual(yield* jsonBody(invalidJson), { error: "invalid_json" });

            const invalidAccount = yield* post(
              "/bot-connectors/lark/webhook/bad!id",
              JSON.stringify({ type: "url_verification", challenge: "x", token: "verify-token" }),
            );
            assert.equal(invalidAccount.status, 400);
            assert.deepEqual(yield* jsonBody(invalidAccount), {
              error: "invalid_account_id",
            });

            const oversized = yield* post(
              "/bot-connectors/lark/webhook/lark-webhook-account",
              JSON.stringify({
                type: "url_verification",
                challenge: "x".repeat(BotConnectorWebhookHttp.BOT_CONNECTOR_WEBHOOK_MAX_BODY_BYTES),
                token: "verify-token",
              }),
            );
            assert.equal(oversized.status, 413);
            assert.deepEqual(yield* jsonBody(oversized), { error: "body_too_large" });

            const blocked = yield* gate.runExclusive(
              post(
                "/bot-connectors/lark/webhook/lark-webhook-account",
                JSON.stringify({
                  type: "url_verification",
                  challenge: "challenge-while-restoring",
                  token: "verify-token",
                }),
              ),
            );
            assert.equal(blocked.status, 503);
            const blockedText = yield* textBody(blocked);
            assert.isFalse(blockedText.includes("challenge-while-restoring"));
            assert.deepEqual(JSON.parse(blockedText), {
              error: "maintenance_restore_in_progress",
            });
          }).pipe(Effect.provide(hostLayer));
        }),
      ),
    ),
);
