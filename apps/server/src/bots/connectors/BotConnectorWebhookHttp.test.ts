// oxlint-disable effecttsgo/node-builtin-import -- webhook signatures are computed with real SHA-256 over the exact request bytes.
import * as NodeCrypto from "node:crypto";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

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

const larkWebhookSignature = (
  timestamp: string,
  nonce: string,
  signingSecret: string,
  rawBody: string,
): string =>
  NodeCrypto.createHash("sha256")
    .update(`${timestamp}${nonce}${signingSecret}${rawBody}`, "utf8")
    .digest("hex");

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

it.effect("rejects unsigned, stale, and replayed Feishu callbacks with 401", () =>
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
        const signingSecret = "signed-webhook-secret";
        return yield* Effect.gen(function* () {
          const host = yield* LocalConnectorHostService.LocalConnectorHostService;
          const repo = yield* BotRepository.BotRepository;
          const route = yield* HttpRouter.toHttpEffect(BotConnectorWebhookHttp.layer);

          const bot = yield* repo.createBot({ name: "Lark Signed Webhook Bot" });
          yield* host.connectAccount({
            accountId: "lark-signed-account",
            botId: bot.botId,
            platform: "lark",
            externalAccountId: "cli_signed_app",
            config: {
              appId: "cli_signed_app",
              appSecret: "signed-app-secret",
              verificationToken: "signed-verify-token",
              signingSecret,
              botOpenId: "ou_bot",
            },
          });

          const post = (body: string, headers: Readonly<Record<string, string>> = {}) =>
            route.pipe(
              Effect.provideService(
                HttpServerRequest.HttpServerRequest,
                HttpServerRequest.fromWeb(
                  new Request("http://localhost/bot-connectors/lark/webhook/lark-signed-account", {
                    method: "POST",
                    headers: { "content-type": "application/json", ...headers },
                    body,
                  }),
                ),
              ),
              Effect.map(HttpServerResponse.toWeb),
            );
          const jsonBody = (response: Response) =>
            Effect.promise(() => response.json() as Promise<unknown>);
          const textBody = (response: Response) => Effect.promise(() => response.text());

          const acceptedBody = larkEventEnvelope("evt-signed-1", "signed-verify-token");
          // The verifier reads the Effect clock, so sign against the instant it will check.
          const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
          const timestamp = String(Math.floor(nowMs / 1_000));
          const staleTimestamp = String(Math.floor(nowMs / 1_000) - 3_600);
          const signed = (body: string, nonce: string, at: string) => ({
            "x-lark-request-timestamp": at,
            "x-lark-request-nonce": nonce,
            "x-lark-signature": larkWebhookSignature(at, nonce, signingSecret, body),
          });

          const accepted = yield* post(
            acceptedBody,
            signed(acceptedBody, "webhook-nonce-1", timestamp),
          );
          assert.equal(accepted.status, 200);
          assert.deepEqual(yield* jsonBody(accepted), {
            ok: true,
            disposition: "accepted",
            eventId: "evt-signed-1",
          });

          const replayBody = larkEventEnvelope("evt-signed-2", "signed-verify-token");
          const replayed = yield* post(
            replayBody,
            signed(replayBody, "webhook-nonce-1", timestamp),
          );
          assert.equal(replayed.status, 401);

          const unsignedBody = larkEventEnvelope("evt-signed-3", "signed-verify-token");
          const missing = yield* post(unsignedBody);
          assert.equal(missing.status, 401);
          const missingText = yield* textBody(missing);
          assert.deepEqual(JSON.parse(missingText), { error: "invalid_signature" });

          const staleBody = larkEventEnvelope("evt-signed-4", "signed-verify-token");
          const stale = yield* post(
            staleBody,
            signed(staleBody, "webhook-nonce-4", staleTimestamp),
          );
          assert.equal(stale.status, 401);

          const forgedBody = larkEventEnvelope("evt-signed-5", "signed-verify-token");
          const forged = yield* post(forgedBody, {
            "x-lark-request-timestamp": timestamp,
            "x-lark-request-nonce": "webhook-nonce-5",
            "x-lark-signature": "0".repeat(64),
          });
          assert.equal(forged.status, 401);

          const rejectedTexts = [
            missingText,
            yield* textBody(replayed),
            yield* textBody(stale),
            yield* textBody(forged),
          ];
          for (const text of rejectedTexts) {
            assert.isFalse(text.includes(signingSecret));
            assert.isFalse(text.includes("signed-verify-token"));
            assert.isFalse(text.includes("evt-signed"));
          }
        }).pipe(Effect.provide(hostLayer));
      }),
    ),
  ),
);

it.effect(
  "keeps legacy webhook fail-closed for long-connection accounts without a verification token",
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
            const repo = yield* BotRepository.BotRepository;
            const route = yield* HttpRouter.toHttpEffect(BotConnectorWebhookHttp.layer);
            const bot = yield* repo.createBot({ name: "Lark Long Connection Bot" });
            const account = yield* host.connectAccount({
              accountId: "lark-long-webhook-account",
              botId: bot.botId,
              platform: "lark",
              externalAccountId: "cli_0123456789abcdef",
              region: "feishu",
              connectionMode: "long_connection",
              config: {
                appId: "cli_0123456789abcdef",
                appSecret: "long-account-secret",
              },
            });
            assert.equal(account.status, "paired");
            assert.equal(account.lark?.connectionMode, "long_connection");
            assert.equal(account.lark?.region, "feishu");
            assert.equal(account.lark?.wsState, "disconnected");
            assert.isUndefined(account.config["appSecret"]);

            const post = (body: string) =>
              route.pipe(
                Effect.provideService(
                  HttpServerRequest.HttpServerRequest,
                  HttpServerRequest.fromWeb(
                    new Request(
                      "http://localhost/bot-connectors/lark/webhook/lark-long-webhook-account",
                      {
                        method: "POST",
                        headers: { "content-type": "application/json" },
                        body,
                      },
                    ),
                  ),
                ),
                Effect.map(HttpServerResponse.toWeb),
              );
            const textBody = (response: Response) => Effect.promise(() => response.text());

            const challengeBody = JSON.stringify({
              type: "url_verification",
              challenge: "long-challenge-secret",
              token: "anything",
            });
            const challenge = yield* post(challengeBody);
            assert.equal(challenge.status, 401);
            const challengeText = yield* textBody(challenge);
            assert.deepEqual(JSON.parse(challengeText), { error: "invalid_verification_token" });
            assert.isFalse(challengeText.includes("long-challenge-secret"));
            assert.isFalse(challengeText.includes("long-account-secret"));

            const event = yield* post(
              larkEventEnvelope("evt-long-unverified", "long-account-secret"),
            );
            assert.equal(event.status, 401);
            const eventText = yield* textBody(event);
            assert.deepEqual(JSON.parse(eventText), { error: "invalid_verification_token" });
            assert.isFalse(eventText.includes("long-account-secret"));
            const inbound = yield* host.listInboundEvents({ accountId: account.accountId });
            assert.equal(inbound.length, 0);
          }).pipe(Effect.provide(hostLayer));
        }),
      ),
    ),
);
