import {
  BotRuntimeError,
  BotWsRpcGroup,
  CLIENT_CAPABILITIES_QUERY_PARAM,
  HTTP_USAGE_LIMIT_SOURCES_CAPABILITY,
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
  SETTINGS_SECRET_REFERENCES_CAPABILITY,
  type BotId,
  type BotNeedSummary,
  type BotSummary,
  type BotTemplateCategory,
  type BotTemplateSummary,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import {
  appendClientConnectionParams,
  readClientOwnerParams,
  RemoteEnvironmentAuthorization,
} from "@t3tools/client-runtime/authorization";
import {
  CredentialStore,
  credentialConnectionId,
  EnvironmentNotRegisteredError,
  EnvironmentRegistry,
} from "@t3tools/client-runtime/connection";
import { ClientCapabilities } from "@t3tools/client-runtime/platform";
import {
  applyBotSnapshotUpdate,
  BOT_WS_METHODS,
  buildBotCreateDraft,
  computeGlobalNeedsYouBadge,
  filterTemplatesByCategoryAndQuery,
  sortBotsForHeader,
  type BotCreateDraftInput,
  type BotShellState,
} from "@t3tools/client-runtime/bots";
import { msg, mSource } from "gt-react-native";
import { provideAtomRuntime } from "@t3tools/client-runtime/state/runtime";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";
import { useEffect, useState } from "react";

import { appAtomRegistry } from "../../state/atom-registry";
import {
  botAutomationSummaryFromView,
  botConnectorAccountSummaryFromView,
  botHomeChatFromViews,
  botItemSummaryFromView,
  botSideChatsFromViews,
  botSummaryFromRecord,
  botSoulSeed,
  botWorkerBindingsFromViews,
  botWorkerBindingId,
  botWorkerKey,
  botWorkerStatusFromControlState,
  botWorkerSummaryFromView,
  botCreateInputFromDraft,
  buildBotAutomationUpsertPayload,
  buildBotConnectorConnectPayload,
  buildBotConnectorDisconnectPayload,
  buildBotCreateRequest,
  buildBotHandoffThreadPayload,
  isBotsDisabledError,
  toBotRpcFailure,
  upsertBotAutomationSummary,
  upsertBotAutomationView,
  upsertBotConnectorAccount,
  type BotAutomationDraftInput,
  type BotConnectorAccountSummary,
  type BotConnectorConnectDraftInput,
  type BotItemLike,
  type BotRpcFailure,
  type BotVersionConflict,
} from "./botLogic";

type ConnectionRuntimeModule = typeof import("../../connection/runtime");
let connectionRuntimeModule: Promise<ConnectionRuntimeModule> | null = null;
const loadConnectionRuntime = (): Promise<ConnectionRuntimeModule> =>
  (connectionRuntimeModule ??= import("../../connection/runtime"));

const SOCKET_OPEN_TIMEOUT = "15 seconds";
const SOCKET_PING_TIMEOUT = "15 seconds";

interface MobileBotSocketAuthorization {
  readonly socketUrl: string;
  readonly socketHeaders?: Readonly<Record<string, string>>;
}

const botProtocolLayer = (authorized: MobileBotSocketAuthorization) =>
  Layer.effect(
    RpcClient.Protocol,
    RpcClient.makeProtocolSocket({
      pingTimeout: SOCKET_PING_TIMEOUT,
      retryTransientErrors: false,
      retryPolicy: Schedule.recurs(0),
    }),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.unwrap(
          Effect.map(Socket.WebSocketConstructor, (webSocketConstructor) =>
            Socket.layerWebSocket(authorized.socketUrl, {
              openTimeout: SOCKET_OPEN_TIMEOUT,
              ...(authorized.socketHeaders === undefined
                ? {}
                : { headers: authorized.socketHeaders }),
            }).pipe(
              Layer.provide(Layer.succeed(Socket.WebSocketConstructor, webSocketConstructor)),
            ),
          ),
        ),
        RpcSerialization.layerJson,
      ),
    ),
  );

const openBotRpcClient = Effect.fn("openBotRpcClient")(function* (
  authorized: MobileBotSocketAuthorization,
) {
  const scope = yield* Scope.make("sequential");
  return yield* Effect.gen(function* () {
    const protocolContext = yield* Layer.buildWithScope(botProtocolLayer(authorized), scope);
    const client = yield* RpcClient.make(BotWsRpcGroup).pipe(
      Effect.provide(protocolContext),
      Scope.provide(scope),
    );
    return { rpcClient: client, scope };
  }).pipe(
    Effect.catchCause((cause) =>
      Scope.close(scope, Exit.void).pipe(Effect.ignore, Effect.andThen(Effect.failCause(cause))),
    ),
  );
});

type BotRpcClient = Effect.Success<ReturnType<typeof openBotRpcClient>>["rpcClient"];
type BotGetResult = Effect.Success<ReturnType<BotRpcClient[typeof BOT_WS_METHODS.get]>>;
type BotCreateResult = Effect.Success<ReturnType<BotRpcClient[typeof BOT_WS_METHODS.create]>>;
type BotTemplatesResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.templatesList]>
>;
type BotHomeChatResetResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.homeChatReset]>
>;
type BotSideChatOpenResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.sideChatOpen]>
>;
type BotSideChatCloseResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.sideChatClose]>
>;
type BotItemsResult = Effect.Success<ReturnType<BotRpcClient[typeof BOT_WS_METHODS.itemList]>>;
type BotItemCreateResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.itemCreate]>
>;
type BotItemUpdateResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.itemUpdate]>
>;
type BotItemCommentResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.itemCommentAdd]>
>;
type BotWaitUpsertResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.waitUpsert]>
>;
type BotWaitResolveResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.waitResolve]>
>;
type BotNowResult = Effect.Success<ReturnType<BotRpcClient[typeof BOT_WS_METHODS.nowGet]>>;
type BotHomeFileReadResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.homeFileRead]>
>;
type BotHomeFileWriteResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.homeFileWrite]>
>;
type BotMemoryRevisionsResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.memoryRevisionsList]>
>;
type BotMemoryUndoResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.memoryRevisionUndo]>
>;
type BotThreadControlResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.threadControlGet]>
>;
type BotWorkersListResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.workersList]>
>;
type BotHandoffThreadResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.handoffThread]>
>;
type BotAutomationsListResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.automationsList]>
>;
type BotAutomationUpsertResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.automationsUpsert]>
>;
type BotAutomationPauseResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.automationsPause]>
>;
type BotAutomationResumeResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.automationsResume]>
>;
type BotAutomationRunNowResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.automationsRunNow]>
>;
type BotConnectorsListResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.connectorsList]>
>;
type BotConnectorsConnectResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.connectorsConnect]>
>;
type BotConnectorsDisconnectResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.connectorsDisconnect]>
>;
type BotGroupsListResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.groupsList]>
>;
type BotSwitchStatusResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.switchStatus]>
>;

export type BotRecordView = BotGetResult["bot"];
export type BotChatView = BotGetResult["homeChat"];
export type BotItemView = BotItemsResult["items"][number];
export type BotNowView = BotNowResult;
export type BotWaitView = BotWaitResolveResult["wait"];
export type BotCommentView = BotItemCommentResult["comment"];
export type BotHomeFileView = BotHomeFileReadResult;
export type BotMemoryRevisionView = BotMemoryRevisionsResult["revisions"][number];
export type BotThreadControlView = BotThreadControlResult;
export type BotWorkerView = BotWorkersListResult["workers"][number];
export type BotHandoffResultView = BotHandoffThreadResult;
export type BotAutomationView = BotAutomationsListResult["automations"][number];
export type BotConnectorAccountView = BotConnectorsListResult["accounts"][number];
export type BotGroupView = BotGroupsListResult["groups"][number];
export type BotCoordinatorStateView = NonNullable<BotSwitchStatusResult>;

export type BotCallResult<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly error: BotRpcFailure };

const EMPTY_BOT_SHELL: BotShellState = {
  bots: [],
  chats: [],
  items: [],
  workers: [],
  needs: [],
  automations: [],
};

function withBotProtocolParams(socketUrl: string): string {
  const url = new URL(socketUrl);
  url.searchParams.set(ORCHESTRATION_PROTOCOL_QUERY_PARAM, String(ORCHESTRATION_PROTOCOL_VERSION));
  url.searchParams.set(
    CLIENT_CAPABILITIES_QUERY_PARAM,
    [SETTINGS_SECRET_REFERENCES_CAPABILITY, HTTP_USAGE_LIMIT_SOURCES_CAPABILITY].join(","),
  );
  return url.toString();
}

const freshBotSocketAuthorization = Effect.fn("freshBotSocketAuthorization")(function* (
  environmentId: EnvironmentId,
) {
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  const entry = (yield* SubscriptionRef.get(registry.entries)).get(environmentId);
  if (entry === undefined) {
    return yield* new EnvironmentNotRegisteredError({ environmentId });
  }
  const target = entry.target;
  const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;
  switch (target._tag) {
    case "PrimaryConnectionTarget": {
      const auth = yield* ClientCapabilities.PrimaryEnvironmentAuth;
      const bearerToken = yield* auth.bearerToken;
      if (Option.isNone(bearerToken)) {
        const presentation = yield* ClientCapabilities.ClientPresentation;
        const url = new URL(target.wsBaseUrl);
        if (url.pathname === "" || url.pathname === "/") url.pathname = "/ws";
        appendClientConnectionParams(
          url,
          presentation.metadata,
          "direct",
          yield* readClientOwnerParams,
        );
        return {
          socketUrl: withBotProtocolParams(url.toString()),
          socketHeaders: undefined as Readonly<Record<string, string>> | undefined,
        };
      }
      const authorized = yield* remote.authorizeBearer({
        expectedEnvironmentId: environmentId,
        httpBaseUrl: target.httpBaseUrl,
        wsBaseUrl: target.wsBaseUrl,
        bearerToken: bearerToken.value,
        connectionMethod: "direct",
      });
      return {
        socketUrl: withBotProtocolParams(authorized.socketUrl),
        socketHeaders: authorized.socketHeaders,
      };
    }
    case "BearerConnectionTarget": {
      const profile = Option.getOrUndefined(entry.profile);
      if (profile === undefined || profile._tag !== "BearerConnectionProfile") {
        return yield* new BotRuntimeError({
          message: "The saved connection profile is missing or invalid.",
        });
      }
      if (profile.environmentId !== environmentId) {
        return yield* new BotRuntimeError({
          message: "The saved connection profile belongs to another environment.",
        });
      }
      if (profile.authorization === "t3-connect") {
        const authorized = yield* remote.authorizeDpop({
          expectedEnvironmentId: environmentId,
          directEndpoint: {
            httpBaseUrl: profile.httpBaseUrl,
            wsBaseUrl: profile.wsBaseUrl,
          },
        });
        return {
          socketUrl: withBotProtocolParams(authorized.socketUrl),
          socketHeaders: authorized.socketHeaders,
        };
      }
      const credentials = yield* CredentialStore.ConnectionCredentialStore;
      const credential = yield* credentials.get(credentialConnectionId(target.connectionId));
      if (Option.isNone(credential)) {
        return yield* new BotRuntimeError({
          message: "The saved credential for this environment is missing.",
        });
      }
      const authorized =
        credential.value._tag === "DpopConnectionCredential"
          ? yield* remote.authorizeDirectDpop({
              expectedEnvironmentId: environmentId,
              connectionId: credentialConnectionId(target.connectionId),
              httpBaseUrl: profile.httpBaseUrl,
              wsBaseUrl: profile.wsBaseUrl,
            })
          : yield* remote.authorizeBearer({
              expectedEnvironmentId: environmentId,
              httpBaseUrl: profile.httpBaseUrl,
              wsBaseUrl: profile.wsBaseUrl,
              bearerToken: credential.value.token,
              connectionMethod: "direct",
            });
      return {
        socketUrl: withBotProtocolParams(authorized.socketUrl),
        socketHeaders: authorized.socketHeaders,
      };
    }
    case "RelayConnectionTarget": {
      const authorized = yield* remote.authorizeDpop({
        expectedEnvironmentId: environmentId,
      });
      return {
        socketUrl: withBotProtocolParams(authorized.socketUrl),
        socketHeaders: authorized.socketHeaders,
      };
    }
    case "SshConnectionTarget": {
      return yield* new BotRuntimeError({
        message: "SSH environments cannot send bot requests from this device.",
      });
    }
  }
});

const BOT_RPC_TRANSPORT_FAILURE_TAGS = new Set([
  "RpcClientError",
  "SocketError",
  "SocketReadError",
  "SocketWriteError",
  "SocketOpenError",
  "SocketUpgradeError",
  "SocketCloseError",
  "HttpClientError",
]);

export function isBotRpcTransportFailure(error: unknown): boolean {
  const visit = (value: unknown, depth: number): boolean => {
    if (depth > 4 || typeof value !== "object" || value === null) return false;
    const record = value as Readonly<Record<string, unknown>>;
    const tag = typeof record._tag === "string" ? record._tag : undefined;
    if (tag !== undefined && BOT_RPC_TRANSPORT_FAILURE_TAGS.has(tag)) return true;
    return visit(record.reason, depth + 1) || visit(record.cause, depth + 1);
  };
  return visit(error, 0);
}

export function normalizeBotRpcSocketUrl(socketUrl: string): string {
  const url = new URL(socketUrl);
  url.searchParams.delete("wsTicket");
  url.searchParams.delete("dpop");
  url.searchParams.sort();
  return url.toString();
}

function socketHeadersKey(headers: Readonly<Record<string, string>> | undefined): string {
  if (headers === undefined) return "";
  return Object.keys(headers)
    .sort()
    .map((key) => `${key}:${headers[key] ?? ""}`)
    .join("\n");
}

export type BotRpcClientPoolResult<A, TFailure> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly error: TFailure };

export interface BotRpcPooledClient<TClient, TScope = unknown> {
  readonly rpcClient: TClient;
  readonly scope?: TScope;
  readonly close: () => Promise<void>;
}

export interface BotRpcResolvedConnection<TConnection> {
  readonly connection: TConnection;
  readonly wsUrl: string;
  readonly authKey?: string;
}

export type BotRpcConnectionResolution<TConnection, TFailure> =
  | ({ readonly ok: true } & BotRpcResolvedConnection<TConnection>)
  | { readonly ok: false; readonly error: TFailure };

export interface BotRpcClientPoolOptions<TConnection, TClient, TFailure, TScope = unknown> {
  readonly resolveConnection: (
    environmentId: EnvironmentId,
  ) => Promise<BotRpcConnectionResolution<TConnection, TFailure>>;
  readonly openClient: (
    environmentId: EnvironmentId,
    connection: TConnection,
  ) => Promise<BotRpcPooledClient<TClient, TScope>>;
  readonly classifyFailure: (error: unknown) => TFailure;
  readonly isTransportFailure: (error: unknown) => boolean;
}

export interface BotRpcClientPool<TClient, TFailure> {
  readonly run: <A>(
    environmentId: EnvironmentId,
    use: (client: TClient) => Promise<A>,
  ) => Promise<BotRpcClientPoolResult<A, TFailure>>;
  readonly dispose: () => Promise<void>;
}

interface PooledBotRpcEntry<TClient, TScope> {
  readonly environmentId: EnvironmentId;
  readonly wsUrl: string;
  readonly authKey: string | undefined;
  readonly scope: TScope | undefined;
  readonly rpcClient: TClient;
  readonly close: () => Promise<void>;
  lastUsedAt: number;
  refCount: number;
  evicted: boolean;
  closed: boolean;
}

interface PendingBotRpcEntry<TClient, TScope> {
  readonly authKey: string | undefined;
  readonly promise: Promise<PooledBotRpcEntry<TClient, TScope>>;
}

export function createBotRpcClientPool<TConnection, TClient, TFailure, TScope = unknown>(
  options: BotRpcClientPoolOptions<TConnection, TClient, TFailure, TScope>,
): BotRpcClientPool<TClient, TFailure> {
  const entries = new Map<EnvironmentId, Map<string, PendingBotRpcEntry<TClient, TScope>>>();

  const removeEntry = (
    environmentId: EnvironmentId,
    wsUrl: string,
    expected: PendingBotRpcEntry<TClient, TScope>,
  ): void => {
    const environmentEntries = entries.get(environmentId);
    if (environmentEntries?.get(wsUrl) !== expected) return;
    environmentEntries.delete(wsUrl);
    if (environmentEntries.size === 0) entries.delete(environmentId);
  };

  const closeEntry = async (entry: PooledBotRpcEntry<TClient, TScope>): Promise<void> => {
    if (entry.closed) return;
    entry.closed = true;
    await entry.close();
  };

  const evict = async (
    environmentId: EnvironmentId,
    wsUrl: string,
    expected: PendingBotRpcEntry<TClient, TScope>,
  ): Promise<void> => {
    removeEntry(environmentId, wsUrl, expected);
    try {
      const entry = await expected.promise;
      entry.evicted = true;
      if (entry.refCount === 0) {
        await closeEntry(entry);
      }
    } catch {
      // A failed open has no live scope to close.
    }
  };

  const run: BotRpcClientPool<TClient, TFailure>["run"] = async (environmentId, use) => {
    let resolved: BotRpcConnectionResolution<TConnection, TFailure>;
    try {
      resolved = await options.resolveConnection(environmentId);
    } catch (error) {
      return { ok: false, error: options.classifyFailure(error) };
    }
    if (!resolved.ok) return { ok: false, error: resolved.error };
    const { connection, wsUrl, authKey } = resolved;

    let environmentEntries = entries.get(environmentId);
    if (environmentEntries === undefined) {
      environmentEntries = new Map();
      entries.set(environmentId, environmentEntries);
    }
    for (const [existingUrl, existingPending] of Array.from(environmentEntries)) {
      if (existingUrl !== wsUrl) {
        void evict(environmentId, existingUrl, existingPending);
      }
    }
    let pending = environmentEntries.get(wsUrl);
    if (pending !== undefined && pending.authKey !== authKey) {
      void evict(environmentId, wsUrl, pending);
      pending = undefined;
    }
    if (pending === undefined) {
      let created!: PendingBotRpcEntry<TClient, TScope>;
      const promise = (async () => {
        const opened = await options.openClient(environmentId, connection);
        let closePromise: Promise<void> | null = null;
        const entry: PooledBotRpcEntry<TClient, TScope> = {
          environmentId,
          wsUrl,
          authKey,
          scope: opened.scope,
          rpcClient: opened.rpcClient,
          lastUsedAt: Date.now(),
          refCount: 0,
          evicted: false,
          closed: false,
          close: () => {
            closePromise ??= Promise.resolve().then(() => opened.close());
            return closePromise;
          },
        };
        if (entries.get(environmentId)?.get(wsUrl) !== created) {
          entry.evicted = true;
          await closeEntry(entry).catch(() => {});
        }
        return entry;
      })();
      created = { authKey, promise };
      environmentEntries.set(wsUrl, created);
      pending = created;
    }

    let entry: PooledBotRpcEntry<TClient, TScope>;
    try {
      entry = await pending.promise;
    } catch (error) {
      removeEntry(environmentId, wsUrl, pending);
      return { ok: false, error: options.classifyFailure(error) };
    }

    entry.refCount += 1;
    try {
      const value = await use(entry.rpcClient);
      return { ok: true, value };
    } catch (error) {
      if (options.isTransportFailure(error)) {
        await evict(environmentId, wsUrl, pending);
      }
      return { ok: false, error: options.classifyFailure(error) };
    } finally {
      entry.refCount -= 1;
      entry.lastUsedAt = Date.now();
      if (entry.evicted && entry.refCount === 0) {
        await closeEntry(entry).catch(() => {});
      }
    }
  };

  const dispose: BotRpcClientPool<TClient, TFailure>["dispose"] = async () => {
    const pendingEntries = Array.from(entries.values()).flatMap((environmentEntries) =>
      Array.from(environmentEntries.values()),
    );
    entries.clear();
    const settled = await Promise.allSettled(pendingEntries.map((pending) => pending.promise));
    const closes: Array<Promise<void>> = [];
    for (const result of settled) {
      if (result.status !== "fulfilled") continue;
      const entry = result.value;
      entry.evicted = true;
      if (entry.refCount === 0 && !entry.closed) {
        closes.push(closeEntry(entry));
      }
    }
    await Promise.allSettled(closes);
  };

  return { run, dispose };
}

async function resolveMobileBotRpcConnection(
  environmentId: EnvironmentId,
): Promise<BotRpcConnectionResolution<MobileBotSocketAuthorization, BotRpcFailure>> {
  const program = Effect.gen(function* () {
    const authorized = yield* freshBotSocketAuthorization(environmentId);
    const socketHeaders = authorized.socketHeaders;
    return {
      ok: true as const,
      connection: {
        socketUrl: authorized.socketUrl,
        ...(socketHeaders === undefined ? {} : { socketHeaders }),
      },
      wsUrl: normalizeBotRpcSocketUrl(authorized.socketUrl),
      authKey: socketHeadersKey(socketHeaders),
    };
  });
  const { connectionAtomRuntime } = await loadConnectionRuntime();
  const exit = await Effect.runPromiseExit(
    provideAtomRuntime(appAtomRegistry, connectionAtomRuntime)(program),
  );
  return Exit.isSuccess(exit)
    ? exit.value
    : { ok: false, error: toBotRpcFailure(Cause.squash(exit.cause)) };
}

async function openMobileBotRpcClient(
  _environmentId: EnvironmentId,
  authorized: MobileBotSocketAuthorization,
): Promise<BotRpcPooledClient<BotRpcClient, Scope.Closeable>> {
  const { connectionAtomRuntime } = await loadConnectionRuntime();
  const exit = await Effect.runPromiseExit(
    provideAtomRuntime(appAtomRegistry, connectionAtomRuntime)(openBotRpcClient(authorized)),
  );
  if (Exit.isFailure(exit)) throw Cause.squash(exit.cause);
  const { rpcClient, scope } = exit.value;
  return {
    rpcClient,
    scope,
    close: async () => {
      await Effect.runPromiseExit(
        provideAtomRuntime(appAtomRegistry, connectionAtomRuntime)(Scope.close(scope, Exit.void)),
      );
    },
  };
}

const mobileBotRpcPool = createBotRpcClientPool<
  MobileBotSocketAuthorization,
  BotRpcClient,
  BotRpcFailure,
  Scope.Closeable
>({
  resolveConnection: resolveMobileBotRpcConnection,
  openClient: openMobileBotRpcClient,
  classifyFailure: toBotRpcFailure,
  isTransportFailure: isBotRpcTransportFailure,
});

function runBotAction<A, E>(
  environmentId: EnvironmentId | null,
  use: (client: BotRpcClient) => Effect.Effect<A, E, never>,
): Promise<BotCallResult<A>> {
  if (environmentId === null) {
    return Promise.resolve({
      ok: false,
      error: {
        message: mSource(msg("No environment is connected.")),
        disabled: false,
        conflict: null,
      },
    });
  }
  return mobileBotRpcPool.run(environmentId, async (client) => {
    const { connectionAtomRuntime } = await loadConnectionRuntime();
    const exit = await Effect.runPromiseExit(
      provideAtomRuntime(appAtomRegistry, connectionAtomRuntime)(use(client)),
    );
    if (Exit.isSuccess(exit)) return exit.value;
    throw Cause.squash(exit.cause);
  });
}

function seedBotSoul(
  environmentId: EnvironmentId | null,
  input: { readonly botId: BotId; readonly goal: string; readonly timeZone: string },
): Promise<BotCallResult<BotHomeFileWriteResult | null>> {
  return runBotAction(environmentId, (client) =>
    Effect.gen(function* () {
      const file = yield* client[BOT_WS_METHODS.homeFileRead]({
        botId: input.botId,
        path: "SOUL.md",
      });
      const content = botSoulSeed({
        existing: file.content,
        goal: input.goal,
        timeZone: input.timeZone,
      });
      if (content === null || content === (file.content ?? "")) return null;
      return yield* client[BOT_WS_METHODS.homeFileWrite]({
        botId: input.botId,
        path: "SOUL.md",
        content,
        baseVersion: file.revision,
      });
    }),
  );
}

export function useMobileBots(environmentId: EnvironmentId | null) {
  const [bots, setBots] = useState<ReadonlyArray<BotSummary>>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [disabled, setDisabled] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the selected environment's bots from its bot RPC
  useEffect(() => {
    if (environmentId === null) return;
    let cancelled = false;
    // oxlint-disable-next-line react/set-state-in-effect -- a new environment starts its bot query immediately
    setLoading(true);
    void runBotAction(environmentId, (client) => client[BOT_WS_METHODS.list]({})).then((result) => {
      if (cancelled) return;
      setLoading(false);
      if (!result.ok) {
        setDisabled(result.error.disabled);
        setError(result.error.message);
        if (result.error.disabled) setBots([]);
        return;
      }
      setDisabled(false);
      setError(null);
      setBots(sortBotsForHeader(result.value.bots.map(botSummaryFromRecord), null));
    });
    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- refreshKey forces a fresh read
  }, [environmentId, refreshKey]);

  const refresh = () => setRefreshKey((key) => key + 1);

  const createBot = async (input: BotCreateDraftInput): Promise<BotCallResult<BotCreateResult>> => {
    const draft = buildBotCreateDraft(input);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.create](botCreateInputFromDraft(draft)),
    );
    if (result.ok) refresh();
    return result;
  };

  const seedBotHome = async (input: {
    readonly botId: BotId;
    readonly goal: string;
    readonly timeZone: string;
  }): Promise<BotCallResult<BotHomeFileWriteResult> | null> => {
    if (input.goal.trim().length === 0 && input.timeZone.trim().length === 0) return null;
    const result = await seedBotSoul(environmentId, input);
    if (!result.ok) return { ok: false, error: result.error };
    if (result.value === null) return null;
    return { ok: true, value: result.value };
  };

  return {
    bots: environmentId === null ? [] : bots,
    loading: environmentId === null ? false : loading,
    error: environmentId === null ? null : error,
    disabled: environmentId === null ? false : disabled,
    refresh,
    createBot,
    seedBotHome,
  };
}

export function useBotTemplates(environmentId: EnvironmentId | null) {
  const [templates, setTemplates] = useState<ReadonlyArray<BotTemplateSummary>>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [disabled, setDisabled] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the environment's bot templates from its bot RPC
  useEffect(() => {
    if (environmentId === null) return;
    let cancelled = false;
    // oxlint-disable-next-line react/set-state-in-effect -- a new environment starts its template query immediately
    setLoading(true);
    void runBotAction(environmentId, (client) => client[BOT_WS_METHODS.templatesList]({})).then(
      (result: BotCallResult<BotTemplatesResult>) => {
        if (cancelled) return;
        setLoading(false);
        if (!result.ok) {
          setDisabled(result.error.disabled);
          setError(result.error.message);
          if (result.error.disabled) setTemplates([]);
          return;
        }
        setDisabled(false);
        setError(null);
        setTemplates(result.value.templates as ReadonlyArray<BotTemplateSummary>);
      },
    );
    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- refreshKey forces a fresh read
  }, [environmentId, refreshKey]);

  const refresh = () => setRefreshKey((key) => key + 1);

  return {
    templates: templates as ReadonlyArray<BotTemplateSummary>,
    visibleTemplates: (category: BotTemplateCategory | "all", query: string) =>
      filterTemplatesByCategoryAndQuery(templates, category, query),
    loading: environmentId === null ? false : loading,
    error: environmentId === null ? null : error,
    disabled: environmentId === null ? false : disabled,
    refresh,
  };
}

const loadBotHomeState = (
  environmentId: EnvironmentId,
  botId: BotId,
): Promise<
  BotCallResult<{
    readonly detail: BotGetResult;
    readonly items: BotItemsResult;
    readonly now: BotNowResult;
    readonly chats: { readonly chats: ReadonlyArray<BotChatView> };
    readonly waits: { readonly waits: ReadonlyArray<BotWaitView> };
    readonly workers: { readonly workers: ReadonlyArray<BotWorkerView> };
    readonly automations: { readonly automations: ReadonlyArray<BotAutomationView> };
    readonly connectors: { readonly accounts: ReadonlyArray<BotConnectorAccountView> };
    readonly groups: { readonly groups: ReadonlyArray<BotGroupView> };
    readonly coordinator: BotCoordinatorStateView | null;
    readonly comments: ReadonlyArray<{
      readonly itemId: string;
      readonly comments: ReadonlyArray<BotCommentView>;
    }>;
  }>
> =>
  runBotAction(environmentId, (client) =>
    Effect.all(
      {
        detail: client[BOT_WS_METHODS.get]({ botId }),
        items: client[BOT_WS_METHODS.itemList]({ botId }),
        now: client[BOT_WS_METHODS.nowGet]({ botId }),
        chats: client[BOT_WS_METHODS.chatsList]({ botId }),
        waits: client[BOT_WS_METHODS.waitsList]({ botId }),
        workers: client[BOT_WS_METHODS.workersList]({ botId }),
        automations: client[BOT_WS_METHODS.automationsList]({ botId }),
        connectors: client[BOT_WS_METHODS.connectorsList]({ botId }),
        groups: client[BOT_WS_METHODS.groupsList]({}),
        coordinator: client[BOT_WS_METHODS.switchStatus]({ botId }),
      },
      { concurrency: "unbounded" },
    ).pipe(
      Effect.flatMap((bundled) =>
        Effect.forEach(
          bundled.items.items,
          (item) =>
            client[BOT_WS_METHODS.itemCommentsList]({ itemId: item.itemId }).pipe(
              Effect.map((result) => ({ itemId: item.itemId, comments: result.comments })),
            ),
          { concurrency: 4 },
        ).pipe(Effect.map((comments) => ({ ...bundled, comments }))),
      ),
    ),
  );

export function useBotHome(environmentId: EnvironmentId | null, botId: BotId | null) {
  const [shell, setShell] = useState<BotShellState>(EMPTY_BOT_SHELL);
  const [bot, setBot] = useState<BotRecordView | null>(null);
  const [homeChat, setHomeChat] = useState<BotChatView | null>(null);
  const [items, setItems] = useState<ReadonlyArray<BotItemView>>([]);
  const [now, setNow] = useState<BotNowView | null>(null);
  const [sideChats, setSideChats] = useState<ReadonlyArray<BotChatView>>([]);
  const [comments, setComments] = useState<Readonly<Record<string, ReadonlyArray<BotCommentView>>>>(
    {},
  );
  const [waits, setWaits] = useState<ReadonlyArray<BotWaitView>>([]);
  const [threadControl, setThreadControl] = useState<BotThreadControlView | null>(null);
  const [workerBindings, setWorkerBindings] = useState<Readonly<Record<string, string>>>({});
  const [automations, setAutomations] = useState<ReadonlyArray<BotAutomationView>>([]);
  const [connectorAccounts, setConnectorAccounts] = useState<
    ReadonlyArray<BotConnectorAccountSummary>
  >([]);
  const [groups, setGroups] = useState<ReadonlyArray<BotGroupView>>([]);
  const [coordinatorStatus, setCoordinatorStatus] = useState<BotCoordinatorStateView | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [disabled, setDisabled] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the bot's live lists from its bot RPCs
  useEffect(() => {
    if (environmentId === null || botId === null) return;
    let cancelled = false;
    // oxlint-disable-next-line react/set-state-in-effect -- a new bot starts its detail query immediately
    setLoading(true);
    void loadBotHomeState(environmentId, botId).then((result) => {
      if (cancelled) return;
      setLoading(false);
      if (!result.ok) {
        setDisabled(result.error.disabled);
        setError(result.error.message);
        return;
      }
      setDisabled(false);
      setError(null);
      setBot(result.value.detail.bot);
      setHomeChat(botHomeChatFromViews(result.value.chats.chats) ?? result.value.detail.homeChat);
      setItems(result.value.items.items);
      setNow(result.value.now);
      setSideChats(botSideChatsFromViews(result.value.chats.chats));
      setWaits(result.value.waits.waits);
      const nextComments: Record<string, ReadonlyArray<BotCommentView>> = {};
      for (const entry of result.value.comments) nextComments[entry.itemId] = entry.comments;
      setComments(nextComments);
      setWorkerBindings(botWorkerBindingsFromViews(result.value.workers.workers));
      setAutomations(result.value.automations.automations);
      setConnectorAccounts(
        result.value.connectors.accounts.map(botConnectorAccountSummaryFromView),
      );
      setGroups(result.value.groups.groups);
      setCoordinatorStatus(result.value.coordinator);
      const summary = botSummaryFromRecord(result.value.detail.bot);
      setShell((current) => {
        let next = applyBotSnapshotUpdate(current, { type: "bot.upsert", bot: summary });
        for (const item of result.value.items.items) {
          next = applyBotSnapshotUpdate(next, {
            type: "item.update",
            item: botItemSummaryFromView(item as BotItemLike),
          });
        }
        return {
          ...next,
          workers: result.value.workers.workers.map(botWorkerSummaryFromView),
          automations: result.value.automations.automations.map(botAutomationSummaryFromView),
        };
      });
    });
    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- refreshKey forces a fresh read
  }, [environmentId, botId, refreshKey]);

  const refresh = () => setRefreshKey((key) => key + 1);

  const refreshNow = async () => {
    if (botId === null) return;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.nowGet]({ botId }),
    );
    if (result.ok) setNow(result.value);
  };

  const openHomeChat = async () => {
    if (botId === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.homeChatOpen]({ botId }),
    );
    if (result.ok) setHomeChat(result.value.chat);
    return result;
  };

  const resetHomeChat = async (): Promise<BotCallResult<BotHomeChatResetResult> | null> => {
    if (botId === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.homeChatReset]({ botId }),
    );
    if (result.ok) setHomeChat(result.value.chat);
    return result;
  };

  const openSideChat = async (
    title: string,
  ): Promise<BotCallResult<BotSideChatOpenResult> | null> => {
    if (botId === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.sideChatOpen]({ botId, title }),
    );
    if (result.ok) {
      const chat = result.value.chat;
      setSideChats((current) =>
        botSideChatsFromViews([
          ...current.filter((candidate) => candidate.chatId !== chat.chatId),
          chat,
        ]),
      );
    }
    return result;
  };

  const closeSideChat = async (
    chatId: string,
  ): Promise<BotCallResult<BotSideChatCloseResult> | null> => {
    if (botId === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.sideChatClose]({ botId, chatId }),
    );
    if (result.ok) {
      const chat = result.value.chat;
      setSideChats((current) =>
        botSideChatsFromViews(
          current.map((candidate) => (candidate.chatId === chat.chatId ? chat : candidate)),
        ),
      );
    }
    return result;
  };

  const createItem = async (input: {
    readonly title: string;
    readonly description?: string | null;
    readonly doneMeans?: string | null;
    readonly status?: BotItemView["status"];
  }): Promise<BotCallResult<BotItemCreateResult> | null> => {
    if (botId === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.itemCreate]({
        botId,
        title: input.title,
        ...(input.description === undefined ? {} : { description: input.description }),
        ...(input.doneMeans === undefined ? {} : { doneMeans: input.doneMeans }),
        ...(input.status === undefined ? {} : { status: input.status }),
      }),
    );
    if (result.ok) {
      const item = result.value.item;
      setItems((current) => {
        const index = current.findIndex((candidate) => candidate.itemId === item.itemId);
        if (index === -1) return [...current, item];
        return current.map((candidate, candidateIndex) =>
          candidateIndex === index ? item : candidate,
        );
      });
      setShell((current) =>
        applyBotSnapshotUpdate(current, {
          type: "item.update",
          item: botItemSummaryFromView(item as BotItemLike),
        }),
      );
      void refreshNow();
    }
    return result;
  };

  const updateItem = async (input: {
    readonly itemId: string;
    readonly expectedVersion?: number;
    readonly title?: string;
    readonly description?: string | null;
    readonly status?: BotItemView["status"];
    readonly closeNote?: string | null;
  }): Promise<BotCallResult<BotItemUpdateResult> | null> => {
    if (botId === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.itemUpdate]({
        itemId: input.itemId,
        ...(input.expectedVersion === undefined ? {} : { expectedVersion: input.expectedVersion }),
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.description === undefined ? {} : { description: input.description }),
        ...(input.status === undefined ? {} : { status: input.status }),
        ...(input.closeNote === undefined ? {} : { closeNote: input.closeNote }),
      }),
    );
    if (result.ok) {
      const item = result.value.item;
      setItems((current) =>
        current.map((candidate) => (candidate.itemId === item.itemId ? item : candidate)),
      );
      setShell((current) =>
        applyBotSnapshotUpdate(current, {
          type: "item.update",
          item: botItemSummaryFromView(item as BotItemLike),
        }),
      );
      void refreshNow();
    }
    return result;
  };

  const addItemComment = async (input: {
    readonly itemId: string;
    readonly body: string;
  }): Promise<BotCallResult<BotItemCommentResult> | null> => {
    if (botId === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.itemCommentAdd]({
        itemId: input.itemId,
        authorKind: "owner",
        body: input.body,
      }),
    );
    if (result.ok) {
      const comment = result.value.comment;
      setComments((current) => ({
        ...current,
        [comment.itemId]: [...(current[comment.itemId] ?? []), comment],
      }));
    }
    return result;
  };

  const upsertWait = async (input: {
    readonly reason: string;
    readonly kind?: string;
    readonly itemId?: string | null;
    readonly chatId?: string | null;
    readonly dueAt?: string | null;
  }): Promise<BotCallResult<BotWaitUpsertResult> | null> => {
    if (botId === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.waitUpsert]({
        botId,
        reason: input.reason,
        ...(input.kind === undefined ? {} : { kind: input.kind }),
        ...(input.itemId === undefined ? {} : { itemId: input.itemId }),
        ...(input.chatId === undefined ? {} : { chatId: input.chatId }),
        ...(input.dueAt === undefined ? {} : { dueAt: input.dueAt }),
      }),
    );
    if (result.ok) {
      const wait = result.value.wait;
      setWaits((current) => {
        const index = current.findIndex((candidate) => candidate.waitId === wait.waitId);
        if (index === -1) return [...current, wait];
        return current.map((candidate, candidateIndex) =>
          candidateIndex === index ? wait : candidate,
        );
      });
      void refreshNow();
    }
    return result;
  };

  const resolveWait = async (input: {
    readonly waitId: string;
    readonly status?: "resolved" | "cancelled" | "expired";
    readonly resolution?: string | null;
  }): Promise<BotCallResult<BotWaitResolveResult> | null> => {
    if (botId === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.waitResolve]({
        waitId: input.waitId,
        ...(input.status === undefined ? {} : { status: input.status }),
        ...(input.resolution === undefined ? {} : { resolution: input.resolution }),
      }),
    );
    if (result.ok) {
      const wait = result.value.wait;
      setWaits((current) =>
        current.map((candidate) => (candidate.waitId === wait.waitId ? wait : candidate)),
      );
      void refreshNow();
    }
    return result;
  };

  const observedNeeds: ReadonlyArray<BotNeedSummary> =
    now === null || botId === null
      ? []
      : now.needs.map((need) => ({
          id: need.key,
          botId,
          kind: need.kind as BotNeedSummary["kind"],
          title: need.title ?? "",
          createdAt: "",
          ...(need.chatId === null ? {} : { chatId: need.chatId }),
        }));
  const needsYouCount = now === null ? 0 : computeGlobalNeedsYouBadge(observedNeeds);

  const applyThreadControl = (control: BotThreadControlView) => {
    setThreadControl(control);
    const bindingId = control.bindingId;
    if (bindingId !== null) {
      const key = botWorkerKey(String(control.environmentId), String(control.threadId));
      setWorkerBindings((current) => ({ ...current, [key]: bindingId }));
    }
    if (control.botId === null) return;
    const worker = {
      botId: control.botId as BotId,
      environmentId: control.environmentId,
      threadId: control.threadId,
      controlState: control.state,
      controlVersion: control.controlVersion,
      status: botWorkerStatusFromControlState(control.state),
    };
    setShell((current) => {
      const exists = current.workers.some(
        (candidate) =>
          candidate.botId === worker.botId &&
          candidate.environmentId === worker.environmentId &&
          candidate.threadId === worker.threadId,
      );
      const seeded = exists ? current : { ...current, workers: [...current.workers, worker] };
      return applyBotSnapshotUpdate(seeded, {
        type: "worker.control",
        botId: worker.botId,
        environmentId: worker.environmentId,
        threadId: worker.threadId,
        controlState: control.state,
        controlVersion: control.controlVersion,
      });
    });
  };

  const inspectThreadControl = async (
    threadId: ThreadId,
    environmentIdOverride?: EnvironmentId,
  ): Promise<BotCallResult<BotThreadControlView> | null> => {
    const target = environmentIdOverride ?? environmentId;
    if (target === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.threadControlGet]({ environmentId: target, threadId }),
    );
    if (result.ok) applyThreadControl(result.value);
    return result;
  };

  const takeOverThread = async (
    threadId: ThreadId,
    environmentIdOverride?: EnvironmentId,
  ): Promise<BotCallResult<BotThreadControlView> | null> => {
    const target = environmentIdOverride ?? environmentId;
    if (target === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.threadControlTakeOver]({ environmentId: target, threadId }),
    );
    if (result.ok) applyThreadControl(result.value);
    return result;
  };

  const handBackThread = async (input: {
    readonly threadId: ThreadId;
    readonly botId: string;
    readonly bindingId: string;
    readonly expectedVersion: number;
    readonly environmentId?: EnvironmentId;
  }): Promise<BotCallResult<BotThreadControlView> | null> => {
    const target = input.environmentId ?? environmentId;
    if (target === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.threadControlHandBack]({
        environmentId: target,
        threadId: input.threadId,
        botId: input.botId,
        bindingId: input.bindingId,
        expectedVersion: input.expectedVersion,
      }),
    );
    if (result.ok) applyThreadControl(result.value);
    return result;
  };

  const handOffThread = async (input: {
    readonly threadId: ThreadId;
    readonly botId: string;
    readonly goal?: string | null;
    readonly targetChatId?: string | null;
  }): Promise<BotCallResult<BotHandoffResultView> | null> => {
    if (environmentId === null) return null;
    const payload = buildBotHandoffThreadPayload({
      botId: input.botId,
      environmentId: String(environmentId),
      threadId: String(input.threadId),
      goal: input.goal ?? null,
      targetChatId: input.targetChatId ?? null,
    });
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.handoffThread]({
        clientRequestId: payload.clientRequestId,
        botId: payload.botId,
        environmentId: payload.environmentId,
        threadId: payload.threadId,
        ...(payload.goal === undefined ? {} : { goal: payload.goal }),
        ...(payload.targetChatId === undefined ? {} : { targetChatId: payload.targetChatId }),
      }),
    );
    if (result.ok) refresh();
    return result;
  };

  const upsertAutomation = async (
    input: BotAutomationDraftInput,
  ): Promise<BotCallResult<BotAutomationUpsertResult> | null> => {
    const payload = buildBotAutomationUpsertPayload(input);
    if (!payload.ok) {
      return {
        ok: false,
        error: { message: payload.message, disabled: false, conflict: null },
      };
    }
    if (botId === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.automationsUpsert](payload.value),
    );
    if (result.ok) {
      setAutomations((current) => upsertBotAutomationView(current, result.value.automation));
      setShell((current) => ({
        ...current,
        automations: upsertBotAutomationSummary(
          current.automations,
          botAutomationSummaryFromView(result.value.automation),
        ),
      }));
    }
    return result;
  };

  const setAutomationEnabled = async (
    automationId: string,
    enabled: boolean,
  ): Promise<BotCallResult<BotAutomationPauseResult | BotAutomationResumeResult> | null> => {
    if (botId === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      enabled
        ? client[BOT_WS_METHODS.automationsResume]({ automationId })
        : client[BOT_WS_METHODS.automationsPause]({ automationId }),
    );
    if (result.ok) {
      setAutomations((current) => upsertBotAutomationView(current, result.value.automation));
      setShell((current) => ({
        ...current,
        automations: upsertBotAutomationSummary(
          current.automations,
          botAutomationSummaryFromView(result.value.automation),
        ),
      }));
    }
    return result;
  };

  const runAutomationNow = async (
    automationId: string,
  ): Promise<BotCallResult<BotAutomationRunNowResult> | null> => {
    if (botId === null) return null;
    return runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.automationsRunNow]({ automationId }),
    );
  };

  const connectConnector = async (
    input: BotConnectorConnectDraftInput,
  ): Promise<BotCallResult<BotConnectorsConnectResult> | null> => {
    const payload = buildBotConnectorConnectPayload(input);
    if (!payload.ok) {
      return {
        ok: false,
        error: { message: payload.message, disabled: false, conflict: null },
      };
    }
    if (botId === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.connectorsConnect](payload.value),
    );
    if (result.ok) {
      setConnectorAccounts((current) =>
        upsertBotConnectorAccount(
          current,
          botConnectorAccountSummaryFromView(result.value.account),
        ),
      );
    }
    return result;
  };

  const disconnectConnector = async (input: {
    readonly platform: string;
    readonly accountId: string;
  }): Promise<BotCallResult<BotConnectorsDisconnectResult> | null> => {
    const payload = buildBotConnectorDisconnectPayload(input);
    if (!payload.ok) {
      return {
        ok: false,
        error: { message: payload.message, disabled: false, conflict: null },
      };
    }
    if (botId === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.connectorsDisconnect](payload.value),
    );
    if (result.ok) {
      setConnectorAccounts((current) =>
        upsertBotConnectorAccount(
          current,
          botConnectorAccountSummaryFromView(result.value.account),
        ),
      );
    }
    return result;
  };

  return {
    bot,
    homeChat,
    items,
    now,
    needsYou: needsYouCount,
    sideChats,
    comments,
    waits,
    threadControl,
    workers: shell.workers,
    automations,
    connectorAccounts,
    groups,
    coordinatorStatus,
    loading: environmentId === null || botId === null ? false : loading,
    error: environmentId === null || botId === null ? null : error,
    disabled: environmentId === null || botId === null ? false : disabled,
    refresh,
    openHomeChat,
    resetHomeChat,
    openSideChat,
    closeSideChat,
    createItem,
    updateItem,
    addItemComment,
    upsertWait,
    resolveWait,
    inspectThreadControl,
    takeOverThread,
    handBackThread,
    handOffThread,
    upsertAutomation,
    setAutomationEnabled,
    runAutomationNow,
    connectConnector,
    disconnectConnector,
    workerBindingId: (environmentIdInput: string, threadIdInput: string) =>
      botWorkerBindingId(workerBindings, environmentIdInput, threadIdInput),
  };
}

export function useBotMemory(
  environmentId: EnvironmentId | null,
  botId: BotId | null,
  path: string,
) {
  const [file, setFile] = useState<BotHomeFileView | null>(null);
  const [draft, setDraft] = useState("");
  const [revisions, setRevisions] = useState<ReadonlyArray<BotMemoryRevisionView>>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [undoingRevision, setUndoingRevision] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<BotVersionConflict | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the selected bot memory file and its revisions
  useEffect(() => {
    if (environmentId === null || botId === null) return;
    let cancelled = false;
    // oxlint-disable-next-line react/set-state-in-effect -- a new file starts its read and clears the prior conflict
    setLoading(true);
    setConflict(null);
    void runBotAction(environmentId, (client) =>
      Effect.all(
        {
          file: client[BOT_WS_METHODS.homeFileRead]({ botId, path }),
          revisions: client[BOT_WS_METHODS.memoryRevisionsList]({ botId, path }),
        },
        { concurrency: "unbounded" },
      ),
    ).then((result) => {
      if (cancelled) return;
      setLoading(false);
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      setError(null);
      setFile(result.value.file);
      setDraft(result.value.file.content ?? "");
      setRevisions(result.value.revisions.revisions);
    });
    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- refreshKey forces a fresh read
  }, [environmentId, botId, path, refreshKey]);

  const refresh = () => setRefreshKey((key) => key + 1);

  const save = async (content: string): Promise<BotCallResult<BotHomeFileWriteResult> | null> => {
    if (environmentId === null || botId === null) return null;
    setSaving(true);
    setConflict(null);
    setError(null);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.homeFileWrite]({
        botId,
        path,
        content,
        ...(file === null ? {} : { baseVersion: file.revision }),
      }),
    );
    setSaving(false);
    if (!result.ok) {
      setError(result.error.message);
      if (result.error.conflict !== null) setConflict(result.error.conflict);
      return result;
    }
    const written = result.value;
    setFile({
      botId: written.botId,
      path: written.path,
      revision: written.revision,
      content: written.content,
      updatedAt: written.createdAt,
    });
    setDraft(written.content);
    setRefreshKey((key) => key + 1);
    return result;
  };

  const undo = async (revision: number): Promise<BotCallResult<BotMemoryUndoResult> | null> => {
    if (environmentId === null || botId === null) return null;
    setUndoingRevision(revision);
    setError(null);
    setConflict(null);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.memoryRevisionUndo]({ botId, revision }),
    );
    setUndoingRevision(null);
    if (!result.ok) {
      setError(result.error.message);
      if (result.error.conflict !== null) setConflict(result.error.conflict);
      return result;
    }
    if (result.value.path === path) {
      setDraft(result.value.content);
      setFile({
        botId: result.value.botId,
        path: result.value.path,
        revision: result.value.revision,
        content: result.value.content,
        updatedAt: result.value.createdAt,
      });
    }
    setRefreshKey((key) => key + 1);
    return result;
  };

  return {
    file,
    draft,
    setDraft,
    revisions,
    loading,
    saving,
    undoingRevision,
    error,
    conflict,
    refresh,
    save,
    undo,
  };
}

export type MobileBotHomeReturn = ReturnType<typeof useBotHome>;
export type MobileBotMemoryReturn = ReturnType<typeof useBotMemory>;
export { isBotsDisabledError, buildBotCreateRequest };
