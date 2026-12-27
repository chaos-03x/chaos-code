import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import * as LocalConnectorHostService from "./LocalConnectorHostService.ts";

/**
 * Lark callbacks are small JSON envelopes; anything larger is refused before parsing. The raw
 * body is kept for signature verification, and callbacks are authenticated by the verification
 * token plus, when configured, the Feishu request signature. Both fail closed.
 */
export const BOT_CONNECTOR_WEBHOOK_MAX_BODY_BYTES = 1024 * 1024;
export const BOT_CONNECTOR_LARK_WEBHOOK_ROUTE = "/bot-connectors/lark/webhook/:accountId";
const ACCOUNT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const NO_STORE = { "cache-control": "no-store" };
const decodeWebhookJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

const json = (status: number, body: Readonly<Record<string, unknown>>) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: NO_STORE });

const handleLarkWebhook = Effect.gen(function* () {
  const params = yield* HttpRouter.params;
  const accountId = params.accountId;
  if (accountId === undefined || !ACCOUNT_ID_PATTERN.test(accountId)) {
    return json(400, { error: "invalid_account_id" });
  }

  const request = yield* HttpServerRequest.HttpServerRequest;
  const body = yield* request.text.pipe(
    Effect.provideService(
      HttpIncomingMessage.MaxBodySize,
      ByteSize.bytes(BOT_CONNECTOR_WEBHOOK_MAX_BODY_BYTES),
    ),
    Effect.result,
  );
  if (Result.isFailure(body)) {
    const reason = body.failure.reason;
    return reason._tag === "RequestParseError" && reason.reason === "BodyTooLarge"
      ? json(413, { error: "body_too_large" })
      : json(400, { error: "invalid_request_body" });
  }
  const rawBody = body.success;
  const decoded = yield* decodeWebhookJson(rawBody).pipe(Effect.result);
  if (Result.isFailure(decoded)) {
    return json(400, { error: "invalid_json" });
  }
  const payload = decoded.success;

  const host = yield* LocalConnectorHostService.LocalConnectorHostService;
  const outcome = yield* host
    .ingestLarkWebhook({
      accountId,
      payload,
      rawBody,
      signatureHeaders: {
        timestamp: request.headers["x-lark-request-timestamp"],
        nonce: request.headers["x-lark-request-nonce"],
        signature: request.headers["x-lark-signature"],
      },
    })
    .pipe(Effect.result);
  if (Result.isFailure(outcome)) {
    const error = outcome.failure;
    if (
      error.operation === "maintenanceGate" ||
      error.detail.includes("maintenance_restore_in_progress")
    ) {
      return json(503, { error: "maintenance_restore_in_progress" });
    }
    if (error.detail.includes("was not found")) {
      return json(404, { error: "account_not_found" });
    }
    yield* Effect.logWarning("Lark connector webhook failed", {
      accountId,
      operation: error.operation,
    });
    return json(500, { error: "connector_webhook_failed" });
  }

  const result = outcome.success;
  if (result.kind === "challenge") {
    return json(200, { challenge: result.challenge });
  }
  if (result.kind === "rejected") {
    if (result.reason === "verification_token_mismatch") {
      return json(401, { error: "invalid_verification_token" });
    }
    if (LocalConnectorHostService.isLarkSignatureRejectionReason(result.reason)) {
      return json(401, { error: "invalid_signature" });
    }
    return json(403, { error: "unsupported_payload" });
  }
  const eventId =
    "message" in result.ingest ? result.ingest.message.eventId : result.ingest.eventKey;
  return json(200, {
    ok: true,
    disposition: result.ingest.disposition,
    eventId,
  });
});

export const layer = HttpRouter.add("POST", BOT_CONNECTOR_LARK_WEBHOOK_ROUTE, handleLarkWebhook);
