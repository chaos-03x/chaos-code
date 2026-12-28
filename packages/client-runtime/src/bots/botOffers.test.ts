import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type AuthSessionState,
} from "@t3tools/contracts/auth";
import { EnvironmentId as EnvironmentIdSchema } from "@t3tools/contracts/baseSchemas";
import { BotId, BotOfferId } from "@t3tools/contracts/botMcp";
import {
  BotOfferPreviewView,
  BotOfferView,
  type BotOfferPreviewView as BotOfferPreviewViewType,
  type BotOfferView as BotOfferViewType,
} from "@t3tools/contracts/bots";
import type {
  BotOffersConfirmInput,
  BotOffersConfirmResult,
  BotOffersDismissInput,
  BotOffersDismissResult,
  BotOffersGetInput,
  BotOffersGetResult,
  BotOffersPreviewInput,
  BotOffersPreviewResult,
  BotResourceChangeView,
} from "@t3tools/contracts/rpc";

import {
  BOT_OFFER_CHANGE_RESOURCE_KIND,
  BOT_OFFER_OPERATE_SCOPE,
  BOT_OFFER_READ_SCOPE,
  botOfferAccessForSession,
  botOfferIdFromNotice,
  botOfferIdsFromChanges,
  botOfferRpcCalls,
  botOfferTemplateSchedules,
  classifyBotOfferRpcError,
  createBotOfferStore,
  type BotOfferRpcResult,
  type BotOfferRpcTransport,
} from "./index.ts";

const ENV = EnvironmentIdSchema.make("environment:offer-test");
const OTHER_ENV = EnvironmentIdSchema.make("environment:offer-other");
const OFFER_ID = BotOfferId.make("bot-offer:offer-1");
const OTHER_OFFER_ID = BotOfferId.make("bot-offer:offer-2");
const BOT_ID = BotId.make("bot-created");
const T0 = "2026-12-28T00:00:00.000Z";

const decodeOffer = Schema.decodeUnknownSync(BotOfferView);
const decodePreview = Schema.decodeUnknownSync(BotOfferPreviewView);

const makeOffer = (overrides: Partial<Record<string, unknown>> = {}): BotOfferViewType =>
  decodeOffer({
    offerId: OFFER_ID,
    proposer: {
      botId: BotId.make("bot-proposer"),
      botName: "Triage Bot",
      chatId: "chat-1",
      threadId: "thread-1",
    },
    state: "open",
    proposal: {
      name: "Inbox Helper",
      purpose: "Triage incoming issues every morning.",
      templateId: "inbox",
    },
    destination: { environmentId: ENV, label: "Mac Studio" },
    createdAt: T0,
    updatedAt: T0,
    createdBotId: null,
    createdBotExists: false,
    resolvedAt: null,
    ...overrides,
  });

const makePreview = (overrides: Partial<Record<string, unknown>> = {}): BotOfferPreviewViewType =>
  decodePreview({
    offerId: OFFER_ID,
    state: "open",
    proposal: {
      name: "Inbox Helper",
      purpose: "Triage incoming issues every morning.",
      templateId: "inbox",
    },
    template: {
      templateId: "inbox",
      name: "Inbox Triage",
      line: "Sorts the inbox and drafts replies.",
      firstChat: "Review today's unread issues.",
      needsSetup: "Connect GitHub before the first run.",
      skills: ["issue-triage", "daily-digest"],
      schedules: [{ when: "Weekdays at 09:00", what: "Summarize new issues" }],
    },
    destination: { environmentId: ENV, label: "Mac Studio" },
    issues: [],
    previewDigest: "digest-1",
    canConfirm: true,
    ...overrides,
  });

const ok = <A>(value: A): BotOfferRpcResult<A> => ({ ok: true, value });
const fail = (
  kind:
    | "not_found"
    | "unauthorized"
    | "disabled"
    | "unavailable"
    | "conflict"
    | "validation"
    | "unknown",
  message: string = kind,
  code?: string,
): BotOfferRpcResult<never> => ({
  ok: false,
  error: {
    kind,
    message,
    ...(code === undefined ? {} : { code }),
    ...(kind === "unavailable" ? { outcomeUnknown: true } : {}),
  },
});

const flush = async (): Promise<void> => {
  for (let hop = 0; hop < 30; hop += 1) await Promise.resolve();
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

interface Calls {
  readonly get: BotOffersGetInput[];
  readonly preview: BotOffersPreviewInput[];
  readonly confirm: BotOffersConfirmInput[];
  readonly dismiss: BotOffersDismissInput[];
}

function setup(
  handlers: Partial<{
    get: (input: BotOffersGetInput) => Promise<BotOfferRpcResult<BotOffersGetResult>>;
    preview: (input: BotOffersPreviewInput) => Promise<BotOfferRpcResult<BotOffersPreviewResult>>;
    confirm: (input: BotOffersConfirmInput) => Promise<BotOfferRpcResult<BotOffersConfirmResult>>;
    dismiss: (input: BotOffersDismissInput) => Promise<BotOfferRpcResult<BotOffersDismissResult>>;
  }> = {},
  options: { readonly read?: boolean; readonly operate?: boolean } = {},
) {
  const calls: Calls = { get: [], preview: [], confirm: [], dismiss: [] };
  let request = 0;
  const transport: BotOfferRpcTransport = {
    get: async (_environmentId, input) => {
      calls.get.push(input);
      return handlers.get?.(input) ?? ok({ offer: makeOffer() });
    },
    preview: async (_environmentId, input) => {
      calls.preview.push(input);
      return handlers.preview?.(input) ?? ok({ preview: makePreview() });
    },
    confirm: async (_environmentId, input) => {
      calls.confirm.push(input);
      return (
        handlers.confirm?.(input) ??
        ok({
          offer: makeOffer({ state: "created", createdBotId: BOT_ID, createdBotExists: true }),
          outcome: "created" as const,
          bot: null,
          homeChat: null,
        })
      );
    },
    dismiss: async (_environmentId, input) => {
      calls.dismiss.push(input);
      return (
        handlers.dismiss?.(input) ??
        ok({
          offer: makeOffer({ state: "dismissed" }),
          outcome: "dismissed" as const,
        })
      );
    },
  };
  const store = createBotOfferStore({ transport, createId: () => `request-${++request}` });
  const controller = store.controller(ENV, OFFER_ID);
  controller.setAccess({ canRead: options.read ?? true, canOperate: options.operate ?? true });
  return { calls, store, controller, transport };
}

async function loaded(handlers: Parameters<typeof setup>[0] = {}) {
  const result = setup(handlers);
  await result.controller.refresh();
  await flush();
  return result;
}

describe("Bot creation offer client state", () => {
  it("decodes only the typed system_notice.botOffer pointer and keeps legacy notices normal", () => {
    expect(
      botOfferIdFromNotice({
        type: "system_notice",
        botOffer: { offerId: "bot-offer:offer-1" },
      }),
    ).toBe("bot-offer:offer-1");
    expect(botOfferIdFromNotice({ type: "system_notice" })).toBeNull();
    expect(
      botOfferIdFromNotice({
        type: "system_notice",
        message:
          "Triage Bot suggests a new Bot, Helper: sorts mail. Nothing is created until you confirm it.",
      } as never),
    ).toBeNull();
    expect(
      botOfferIdFromNotice({ type: "system_notice", botOffer: { offerId: "   " } }),
    ).toBeNull();
    expect(botOfferIdFromNotice({ type: "assistant_message" })).toBeNull();
  });

  it("fails closed without read permission and requires read for operate", () => {
    expect(botOfferAccessForSession(null)).toEqual({ canRead: false, canOperate: false });
    const session = (permissions: ReadonlyArray<string>): AuthSessionState =>
      ({
        authenticated: true,
        permissions,
        scopes: permissions,
        auth: {},
      }) as unknown as AuthSessionState;
    expect(botOfferAccessForSession(session([]))).toEqual({
      canRead: false,
      canOperate: false,
    });
    expect(botOfferAccessForSession(session([AuthOrchestrationReadScope]))).toEqual({
      canRead: true,
      canOperate: false,
    });
    expect(botOfferAccessForSession(session([AuthOrchestrationOperateScope]))).toEqual({
      canRead: false,
      canOperate: false,
    });
    expect(
      botOfferAccessForSession(
        session([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]),
      ),
    ).toEqual({ canRead: true, canOperate: true });
    expect(BOT_OFFER_READ_SCOPE).toBe("orchestration:read");
    expect(BOT_OFFER_OPERATE_SCOPE).toBe("orchestration:operate");
  });

  it("reads the offer and its authoritative preview, keeping template details for renderers", async () => {
    const { calls, controller } = await loaded();
    const snapshot = controller.getSnapshot();
    expect(calls.get).toEqual([{ offerId: OFFER_ID }]);
    expect(calls.preview).toEqual([
      {
        offerId: OFFER_ID,
        name: "Inbox Helper",
        purpose: "Triage incoming issues every morning.",
      },
    ]);
    expect(snapshot.phase).toBe("open");
    expect(snapshot.preview).toMatchObject({
      previewDigest: "digest-1",
      canConfirm: true,
      destination: { label: "Mac Studio" },
      template: {
        name: "Inbox Triage",
        needsSetup: "Connect GitHub before the first run.",
        skills: ["issue-triage", "daily-digest"],
      },
    });
    expect(botOfferTemplateSchedules(snapshot.preview?.template ?? null)).toEqual([
      { when: "Weekdays at 09:00", what: "Summarize new issues" },
    ]);
    expect(snapshot.previewStale).toBe(false);
    expect(snapshot.canOperate).toBe(true);
  });

  it("creates once from the current preview digest and exposes the exact destination and bot id", async () => {
    const { calls, controller } = await loaded();
    await controller.confirm();
    expect(calls.confirm).toHaveLength(1);
    expect(calls.confirm[0]).toMatchObject({
      offerId: OFFER_ID,
      expectedPreviewDigest: "digest-1",
      name: "Inbox Helper",
      purpose: "Triage incoming issues every morning.",
      clientRequestId: "request-1",
    });
    const snapshot = controller.getSnapshot();
    expect(snapshot.phase).toBe("created");
    expect(snapshot.canOpenBot).toBe(true);
    expect(snapshot.openBot).toEqual({ environmentId: ENV, botId: BOT_ID });
    // A second click after the terminal state does not send another confirm.
    await controller.confirm();
    expect(calls.confirm).toHaveLength(1);
  });

  it("treats a replayed created offer whose bot was deleted as quiet with no open action", async () => {
    const { calls, controller } = setup({
      confirm: async () =>
        ok({
          offer: makeOffer({
            state: "created",
            createdBotId: BOT_ID,
            createdBotExists: false,
          }),
          outcome: "replayed",
          bot: null,
          homeChat: null,
        }),
    });
    await controller.refresh();
    await flush();
    await controller.confirm();
    expect(calls.confirm).toHaveLength(1);
    const snapshot = controller.getSnapshot();
    expect(snapshot.phase).toBe("created");
    expect(snapshot.canOpenBot).toBe(false);
    expect(snapshot.openBot).toBeNull();

    // A fresh read from another device says created but the bot no longer exists.
    const readDeleted = setup({
      get: async () =>
        ok({
          offer: makeOffer({
            state: "created",
            createdBotId: BOT_ID,
            createdBotExists: false,
          }),
        }),
    });
    await readDeleted.controller.refresh();
    expect(readDeleted.controller.getSnapshot().phase).toBe("created");
    expect(readDeleted.controller.getSnapshot().canOpenBot).toBe(false);
    expect(readDeleted.controller.getSnapshot().openBot).toBeNull();
  });

  it("dismisses quietly and keeps created/exit state from an already-created dismissal", async () => {
    const dismissed = setup();
    await dismissed.controller.refresh();
    await flush();
    await dismissed.controller.dismiss();
    expect(dismissed.calls.dismiss[0]).toMatchObject({
      offerId: OFFER_ID,
      clientRequestId: "request-1",
    });
    expect(dismissed.controller.getSnapshot().phase).toBe("dismissed");
    expect(dismissed.controller.getSnapshot().canOpenBot).toBe(false);

    const alreadyCreated = setup({
      dismiss: async () =>
        ok({
          offer: makeOffer({
            state: "created",
            createdBotId: BOT_ID,
            createdBotExists: true,
          }),
          outcome: "already_created",
        }),
    });
    await alreadyCreated.controller.refresh();
    await flush();
    await alreadyCreated.controller.dismiss();
    expect(alreadyCreated.controller.getSnapshot().phase).toBe("created");
    expect(alreadyCreated.controller.getSnapshot().openBot).toEqual({
      environmentId: ENV,
      botId: BOT_ID,
    });
  });

  it("edits only name and purpose, previews the draft and ignores stale preview replies", async () => {
    const firstPreview = deferred<BotOfferRpcResult<BotOffersPreviewResult>>();
    const secondPreview = deferred<BotOfferRpcResult<BotOffersPreviewResult>>();
    let previewCall = 0;
    const { calls, controller } = setup({
      preview: async () => {
        previewCall += 1;
        if (previewCall === 1) return ok({ preview: makePreview() });
        if (previewCall === 2) return firstPreview.promise;
        return secondPreview.promise;
      },
    });
    await controller.refresh();
    await flush();
    controller.startEdit();
    expect(controller.getSnapshot().editing).toBe(true);
    controller.setDraftName("Daily Helper");
    controller.setDraftPurpose("Review pull requests.");
    expect(controller.getSnapshot().draft).toEqual({
      name: "Daily Helper",
      purpose: "Review pull requests.",
    });
    expect(controller.getSnapshot().previewStale).toBe(true);
    // Create waits for a fresh preview of the edited draft.
    await controller.confirm();
    expect(calls.confirm).toHaveLength(0);

    const first = controller.previewDraft();
    controller.setDraftName("Daily Helper 2");
    const second = controller.previewDraft();
    firstPreview.resolve(
      ok({
        preview: makePreview({
          proposal: {
            name: "Daily Helper",
            purpose: "Review pull requests.",
            templateId: "inbox",
          },
          previewDigest: "digest-old",
        }),
      }),
    );
    await first;
    expect(controller.getSnapshot().preview?.previewDigest).toBe("digest-1");
    expect(controller.getSnapshot().previewStale).toBe(true);
    secondPreview.resolve(
      ok({
        preview: makePreview({
          proposal: {
            name: "Daily Helper 2",
            purpose: "Review pull requests.",
            templateId: "inbox",
          },
          previewDigest: "digest-new",
        }),
      }),
    );
    await second;
    expect(controller.getSnapshot().preview?.previewDigest).toBe("digest-new");
    expect(controller.getSnapshot().previewStale).toBe(false);
    await controller.confirm();
    expect(calls.confirm[0]).toMatchObject({
      expectedPreviewDigest: "digest-new",
      name: "Daily Helper 2",
      purpose: "Review pull requests.",
    });
  });

  it("cancels edits back to fresh server state and ignores an in-flight preview", async () => {
    const stalePreview = deferred<BotOfferRpcResult<BotOffersPreviewResult>>();
    let previewCall = 0;
    const { calls, controller } = setup({
      preview: async () => {
        previewCall += 1;
        if (previewCall === 1) return ok({ preview: makePreview() });
        if (previewCall === 2) return stalePreview.promise;
        return ok({
          preview: makePreview({
            proposal: {
              name: "Inbox Helper",
              purpose: "Fresh server purpose.",
              templateId: "inbox",
            },
            previewDigest: "digest-fresh",
          }),
        });
      },
    });
    await controller.refresh();
    await flush();
    controller.startEdit();
    controller.setDraftName("Unsaved");
    const pendingPreview = controller.previewDraft();
    await controller.cancelEdit();
    stalePreview.resolve(
      ok({
        preview: makePreview({
          proposal: {
            name: "Unsaved",
            purpose: "Triage incoming issues every morning.",
            templateId: "inbox",
          },
          previewDigest: "digest-unsaved",
        }),
      }),
    );
    await pendingPreview;
    const snapshot = controller.getSnapshot();
    expect(snapshot.editing).toBe(false);
    expect(snapshot.draft.name).toBe("Inbox Helper");
    expect(snapshot.preview?.proposal.purpose).toBe("Fresh server purpose.");
    expect(snapshot.preview?.previewDigest).toBe("digest-fresh");
    expect(calls.get.length).toBeGreaterThanOrEqual(2);
  });

  it("refreshes on a stale preview conflict and retries with the same command identity", async () => {
    let confirmCall = 0;
    let previewCall = 0;
    const { calls, controller } = setup({
      preview: async (input) => {
        previewCall += 1;
        return ok({
          preview: makePreview({
            proposal: {
              name: input.name ?? "Inbox Helper",
              purpose: input.purpose ?? "Triage incoming issues every morning.",
              templateId: "inbox",
            },
            previewDigest: previewCall === 1 ? "digest-1" : "digest-fresh",
          }),
        });
      },
      confirm: async () => {
        confirmCall += 1;
        if (confirmCall === 1) {
          return fail("conflict", "Preview changed", "preview_stale");
        }
        return ok({
          offer: makeOffer({ state: "created", createdBotId: BOT_ID, createdBotExists: true }),
          outcome: "created",
          bot: null,
          homeChat: null,
        });
      },
    });
    await controller.refresh();
    await flush();
    controller.startEdit();
    controller.setDraftName("Edited Name");
    await controller.previewDraft();
    await controller.confirm();
    expect(controller.getSnapshot().previewMismatch).toBe(true);
    expect(controller.getSnapshot().preview?.previewDigest).toBe("digest-fresh");
    expect(controller.getSnapshot().draft.name).toBe("Edited Name");
    expect(calls.confirm).toHaveLength(1);
    await controller.confirm();
    expect(calls.confirm).toHaveLength(2);
    expect(calls.confirm[1]?.expectedPreviewDigest).toBe("digest-fresh");
    expect(calls.confirm[1]?.clientRequestId).toBe(calls.confirm[0]?.clientRequestId);
    expect(controller.getSnapshot().phase).toBe("created");
  });

  it("keeps the preview blocked when the server reports issues", async () => {
    const { calls, controller } = setup({
      preview: async (input) =>
        ok({
          preview: makePreview({
            proposal: {
              name: input.name ?? "Inbox Helper",
              purpose: input.purpose ?? "Triage incoming issues every morning.",
              templateId: "inbox",
            },
            issues: [
              {
                code: "name_taken",
                field: "name",
                message: "A Bot named Inbox Helper already exists.",
              },
            ],
            canConfirm: false,
            previewDigest: "digest-taken",
          }),
        }),
    });
    await controller.refresh();
    await flush();
    await controller.confirm();
    expect(calls.confirm).toHaveLength(0);
    expect(controller.getSnapshot().preview?.issues[0]?.code).toBe("name_taken");
  });

  it("renders read-only without write controls or mutation RPCs", async () => {
    const { calls, controller } = setup({}, { read: true, operate: false });
    await controller.refresh();
    await flush();
    expect(controller.getSnapshot().phase).toBe("open");
    expect(controller.getSnapshot().canRead).toBe(true);
    expect(controller.getSnapshot().canOperate).toBe(false);
    controller.startEdit();
    controller.setDraftName("Should not edit");
    await controller.previewDraft();
    await controller.confirm();
    await controller.dismiss();
    expect(controller.getSnapshot().editing).toBe(false);
    expect(controller.getSnapshot().draft.name).toBe("Inbox Helper");
    expect(calls.confirm).toHaveLength(0);
    expect(calls.dismiss).toHaveLength(0);
    expect(calls.preview).toHaveLength(1);
  });

  it("falls back to a plain notice without read permission or when the offer cannot load", async () => {
    const noRead = setup({}, { read: false, operate: false });
    await noRead.controller.refresh();
    expect(noRead.controller.getSnapshot().phase).toBe("fallback");
    expect(noRead.calls.get).toHaveLength(0);

    for (const kind of ["not_found", "unauthorized", "disabled", "unknown"] as const) {
      const { controller } = setup({
        get: async () => fail(kind),
      });
      await controller.refresh();
      expect(controller.getSnapshot().phase).toBe("fallback");
    }
    const unavailable = setup({ get: async () => fail("unavailable") });
    await unavailable.controller.refresh();
    expect(unavailable.controller.getSnapshot().phase).toBe("fallback");

    const previewDenied = setup({
      preview: async () => fail("unauthorized"),
    });
    await previewDenied.controller.refresh();
    await flush();
    expect(previewDenied.controller.getSnapshot().phase).toBe("fallback");
  });

  it("marks an uncertain confirm and retries with the same command identity after a fresh preview", async () => {
    let confirmCall = 0;
    let previewCall = 0;
    const { calls, controller } = setup({
      preview: async (input) => {
        previewCall += 1;
        return ok({
          preview: makePreview({
            proposal: {
              name: input.name ?? "Inbox Helper",
              purpose: input.purpose ?? "Triage incoming issues every morning.",
              templateId: "inbox",
            },
            previewDigest: `digest-${previewCall}`,
          }),
        });
      },
      confirm: async () => {
        confirmCall += 1;
        if (confirmCall === 1) return fail("unavailable", "connection dropped");
        return ok({
          offer: makeOffer({ state: "created", createdBotId: BOT_ID, createdBotExists: true }),
          outcome: "created",
          bot: null,
          homeChat: null,
        });
      },
    });
    await controller.refresh();
    await flush();
    await controller.confirm();
    let snapshot = controller.getSnapshot();
    expect(snapshot.phase).toBe("open");
    expect(snapshot.pendingAction).toBeNull();
    expect(snapshot.uncertainAction).toBe("confirm");
    expect(snapshot.error?.outcomeUnknown).toBe(true);
    await controller.retry();
    expect(calls.preview.length).toBe(2);
    expect(calls.confirm).toHaveLength(2);
    expect(calls.confirm[1]?.clientRequestId).toBe(calls.confirm[0]?.clientRequestId);
    expect(calls.confirm[1]?.expectedPreviewDigest).toBe("digest-2");
    snapshot = controller.getSnapshot();
    expect(snapshot.phase).toBe("created");
    expect(snapshot.uncertainAction).toBeNull();
  });

  it("uses a fresh server read on reconnect while uncertain and keeps the same command identity", async () => {
    let getCall = 0;
    let confirmCall = 0;
    const { calls, controller } = setup({
      get: async () => {
        getCall += 1;
        return ok({
          offer: makeOffer(
            getCall >= 2 ? { state: "created", createdBotId: BOT_ID, createdBotExists: true } : {},
          ),
        });
      },
      confirm: async () => {
        confirmCall += 1;
        if (confirmCall === 1) return fail("unavailable", "socket closed");
        return ok({
          offer: makeOffer({ state: "created", createdBotId: BOT_ID, createdBotExists: true }),
          outcome: "created",
          bot: null,
          homeChat: null,
        });
      },
    });
    await controller.refresh();
    await flush();
    await controller.confirm();
    expect(controller.getSnapshot().uncertainAction).toBe("confirm");
    await controller.refresh();
    await flush();
    // Reconnect reports the Bot was already created; the card resolves without another confirm.
    expect(controller.getSnapshot().phase).toBe("created");
    expect(controller.getSnapshot().uncertainAction).toBeNull();
    expect(calls.confirm).toHaveLength(1);
  });

  it("refreshes an open offer on reconnect while uncertain and preserves the draft for retry", async () => {
    let getCall = 0;
    let confirmCall = 0;
    const { calls, controller } = setup({
      get: async () => {
        getCall += 1;
        return ok({ offer: makeOffer() });
      },
      preview: async (input) =>
        ok({
          preview: makePreview({
            proposal: {
              name: input.name ?? "Inbox Helper",
              purpose: input.purpose ?? "Triage incoming issues every morning.",
              templateId: "inbox",
            },
            previewDigest: `digest-${getCall}`,
          }),
        }),
      confirm: async () => {
        confirmCall += 1;
        if (confirmCall === 1) return fail("unavailable", "socket closed");
        return ok({
          offer: makeOffer({ state: "created", createdBotId: BOT_ID, createdBotExists: true }),
          outcome: "created",
          bot: null,
          homeChat: null,
        });
      },
    });
    await controller.refresh();
    await flush();
    controller.startEdit();
    controller.setDraftName("Edited Name");
    await controller.previewDraft();
    await controller.confirm();
    expect(controller.getSnapshot().uncertainAction).toBe("confirm");
    await controller.refresh();
    await flush();
    expect(controller.getSnapshot().uncertainAction).toBe("confirm");
    expect(controller.getSnapshot().draft.name).toBe("Edited Name");
    await controller.retry();
    expect(calls.confirm).toHaveLength(2);
    expect(calls.confirm[1]?.clientRequestId).toBe(calls.confirm[0]?.clientRequestId);
    expect(calls.confirm[1]?.name).toBe("Edited Name");
  });

  it("retries an uncertain dismiss with the same request id and resolves already created", async () => {
    let dismissCall = 0;
    const { calls, controller } = setup({
      dismiss: async () => {
        dismissCall += 1;
        if (dismissCall === 1) return fail("unavailable", "offline");
        return ok({
          offer: makeOffer({
            state: "created",
            createdBotId: BOT_ID,
            createdBotExists: false,
          }),
          outcome: "already_created",
        });
      },
    });
    await controller.refresh();
    await flush();
    await controller.dismiss();
    expect(controller.getSnapshot().uncertainAction).toBe("dismiss");
    await controller.retry();
    expect(calls.dismiss).toHaveLength(2);
    expect(calls.dismiss[1]?.clientRequestId).toBe(calls.dismiss[0]?.clientRequestId);
    expect(controller.getSnapshot().phase).toBe("created");
    expect(controller.getSnapshot().canOpenBot).toBe(false);
  });

  it("ignores a stale open read after a newer terminal response and disposes old controllers", async () => {
    const slowGet = deferred<BotOfferRpcResult<BotOffersGetResult>>();
    let getCall = 0;
    const { controller } = setup({
      get: async () => {
        getCall += 1;
        return getCall === 2 ? slowGet.promise : ok({ offer: makeOffer() });
      },
    });
    await controller.refresh();
    await flush();
    const staleRefresh = controller.refresh();
    await controller.dismiss().catch(() => {});
    // While the dismiss was pending the second get was not allowed to apply; settle it after.
    slowGet.resolve(ok({ offer: makeOffer() }));
    await staleRefresh;
    expect(controller.getSnapshot().phase).toBe("dismissed");

    const otherSlow = deferred<BotOfferRpcResult<BotOffersGetResult>>();
    const second = setup({
      get: async () => otherSlow.promise,
    });
    const pending = second.controller.refresh();
    expect(second.controller.getSnapshot().loading).toBe(true);
    second.store.reset(ENV, OFFER_ID);
    otherSlow.resolve(ok({ offer: makeOffer() }));
    await pending;
    expect(second.controller.getSnapshot().phase).toBe("loading");

    const firstGet = deferred<BotOfferRpcResult<BotOffersGetResult>>();
    const secondGet = deferred<BotOfferRpcResult<BotOffersGetResult>>();
    let newestGet = 0;
    const newer = setup({
      get: async () => {
        newestGet += 1;
        return newestGet === 1 ? firstGet.promise : secondGet.promise;
      },
    });
    const firstRefresh = newer.controller.refresh();
    const secondRefresh = newer.controller.refresh();
    secondGet.resolve(ok({ offer: makeOffer() }));
    await secondRefresh;
    await flush();
    expect(newer.controller.getSnapshot().phase).toBe("open");
    // The earlier read answers created late; it belongs to an older request and must not win.
    firstGet.resolve(
      ok({
        offer: makeOffer({ state: "created", createdBotId: BOT_ID, createdBotExists: true }),
      }),
    );
    await firstRefresh;
    expect(newer.controller.getSnapshot().phase).toBe("open");

    const envScopedStore = createBotOfferStore({
      transport: setup().transport,
      createId: () => "shared",
    });
    expect(envScopedStore.controller(ENV, OFFER_ID)).toBe(envScopedStore.controller(ENV, OFFER_ID));
    expect(envScopedStore.controller(ENV, OFFER_ID)).not.toBe(
      envScopedStore.controller(OTHER_ENV, OFFER_ID),
    );
    expect(envScopedStore.controller(ENV, OFFER_ID)).not.toBe(
      envScopedStore.controller(ENV, OTHER_OFFER_ID),
    );
  });

  it("updates terminal state from a fresh read on another device and handles preview state changes", async () => {
    let previewCall = 0;
    let getCall = 0;
    const { controller } = setup({
      get: async () => {
        getCall += 1;
        return ok({
          offer: makeOffer(
            getCall >= 2
              ? {
                  state: "dismissed",
                  resolvedAt: T0,
                }
              : {},
          ),
        });
      },
      preview: async () => {
        previewCall += 1;
        return ok({
          preview: makePreview(
            previewCall >= 2 ? { state: "dismissed", previewDigest: null, canConfirm: false } : {},
          ),
        });
      },
    });
    await controller.refresh();
    await flush();
    await controller.refresh();
    await flush();
    expect(controller.getSnapshot().phase).toBe("dismissed");

    // A preview that returns dismissed rides the same path and follows with a fresh get.
    const another = setup({
      get: async () => ok({ offer: makeOffer({ state: "dismissed" }) }),
      preview: async () =>
        ok({
          preview: makePreview({ state: "dismissed", previewDigest: null, canConfirm: false }),
        }),
    });
    await another.controller.refresh();
    await flush();
    await flush();
    expect(another.controller.getSnapshot().phase).toBe("dismissed");
  });

  it("feeds bot_offer changes only into the matching environment and offer while keeping local edits", async () => {
    const change = (input: {
      readonly seq?: number;
      readonly resourceKind?: string;
      readonly resourceId?: string;
      readonly version?: number;
    }): BotResourceChangeView => ({
      seq: input.seq ?? 1,
      resourceKind: input.resourceKind ?? BOT_OFFER_CHANGE_RESOURCE_KIND,
      resourceId: input.resourceId ?? String(OFFER_ID),
      botId: BotId.make("bot-proposer"),
      version: input.version ?? 1,
      deleted: false,
      createdAt: T0,
    });
    expect(
      botOfferIdsFromChanges([
        change({ resourceKind: "bot", resourceId: String(OFFER_ID) }),
        change({ resourceId: String(OFFER_ID) }),
        change({ resourceId: String(OTHER_OFFER_ID) }),
        change({ resourceId: String(OFFER_ID) }),
        change({ resourceId: "   " }),
      ]),
    ).toEqual([OFFER_ID, OTHER_OFFER_ID]);

    const gets: Array<{
      readonly environmentId: string;
      readonly offerId: string;
      readonly state: string;
    }> = [];
    let envOfferState: "open" | "dismissed" = "open";
    let otherEnvOfferState: "open" | "created" = "open";
    let previewNames: string[] = [];
    const transport: BotOfferRpcTransport = {
      get: async (environmentId, input) => {
        const state =
          String(environmentId) === String(OTHER_ENV) ? otherEnvOfferState : envOfferState;
        gets.push({ environmentId: String(environmentId), offerId: String(input.offerId), state });
        return ok({
          offer: makeOffer({
            offerId: input.offerId,
            state,
            destination: { environmentId, label: "Mac Studio" },
            ...(state === "created"
              ? { createdBotId: BOT_ID, createdBotExists: true, resolvedAt: T0 }
              : {}),
            ...(state === "dismissed" ? { resolvedAt: T0 } : {}),
          }),
        });
      },
      preview: async (_environmentId, input) => {
        const name = input.name ?? "Inbox Helper";
        previewNames.push(name);
        return ok({
          preview: makePreview({
            offerId: input.offerId,
            proposal: {
              name,
              purpose: input.purpose ?? "Triage incoming issues every morning.",
              templateId: "inbox",
            },
          }),
        });
      },
      confirm: async () => fail("unknown"),
      dismiss: async (_environmentId, input) =>
        ok({
          offer: makeOffer({ offerId: input.offerId, state: "dismissed" }),
          outcome: "dismissed",
        }),
    };
    const store = createBotOfferStore({ transport, createId: () => "request-1" });
    const matching = store.controller(ENV, OFFER_ID);
    const otherOffer = store.controller(ENV, OTHER_OFFER_ID);
    const otherEnvironment = store.controller(OTHER_ENV, OFFER_ID);
    for (const controller of [matching, otherOffer, otherEnvironment]) {
      controller.setAccess({ canRead: true, canOperate: true });
      await controller.refresh();
    }
    await flush();
    expect(gets).toHaveLength(3);

    gets.length = 0;
    previewNames = [];
    matching.startEdit();
    matching.setDraftName("Local edit");
    await store.applyChanges(ENV, [
      change({ seq: 1, resourceKind: "bot", resourceId: String(OFFER_ID) }),
      change({ seq: 2, resourceId: "bot-offer:unknown" }),
    ]);
    expect(gets).toEqual([]);

    await store.applyChanges(ENV, [
      change({ seq: 3, resourceId: String(OTHER_OFFER_ID), version: 1 }),
      change({ seq: 4, resourceId: String(OTHER_OFFER_ID), version: 2 }),
    ]);
    await flush();
    expect(gets).toEqual([
      { environmentId: String(ENV), offerId: String(OTHER_OFFER_ID), state: "open" },
    ]);
    expect(matching.getSnapshot().draft.name).toBe("Local edit");

    previewNames = [];
    await store.applyChanges(ENV, [change({ seq: 5, resourceId: String(OFFER_ID), version: 3 })]);
    await flush();
    expect(gets).toHaveLength(2);
    expect(gets[1]).toEqual({
      environmentId: String(ENV),
      offerId: String(OFFER_ID),
      state: "open",
    });
    expect(matching.getSnapshot().phase).toBe("open");
    expect(matching.getSnapshot().editing).toBe(true);
    expect(matching.getSnapshot().draft.name).toBe("Local edit");
    expect(previewNames).toEqual(["Local edit"]);

    envOfferState = "dismissed";
    await store.applyChanges(ENV, [change({ seq: 6, resourceId: String(OFFER_ID), version: 4 })]);
    await flush();
    expect(matching.getSnapshot().phase).toBe("dismissed");
    expect(matching.getSnapshot().editing).toBe(false);
    const terminalGets = gets.length;
    await store.applyChanges(ENV, [change({ seq: 7, resourceId: String(OFFER_ID), version: 5 })]);
    expect(gets).toHaveLength(terminalGets);
    expect(gets.every((entry) => entry.environmentId === String(ENV))).toBe(true);

    otherEnvOfferState = "created";
    await store.applyChanges(OTHER_ENV, [
      change({ seq: 8, resourceId: String(OFFER_ID), version: 5 }),
    ]);
    await flush();
    expect(gets.at(-1)?.environmentId).toBe(String(OTHER_ENV));
    expect(otherEnvironment.getSnapshot().phase).toBe("created");
    expect(otherEnvironment.getSnapshot().openBot).toEqual({
      environmentId: OTHER_ENV,
      botId: BOT_ID,
    });
  });

  it("classifies tagged server and transport failures and exposes typed client calls", async () => {
    expect(
      classifyBotOfferRpcError({
        _tag: "BotConflictError",
        code: "preview_stale",
        message: "Preview changed",
      }),
    ).toMatchObject({ kind: "conflict", code: "preview_stale" });
    expect(
      classifyBotOfferRpcError({ _tag: "BotNotFoundError", message: "missing" }),
    ).toMatchObject({ kind: "not_found" });
    expect(
      classifyBotOfferRpcError({ _tag: "BotValidationError", message: "invalid" }),
    ).toMatchObject({ kind: "validation" });
    expect(
      classifyBotOfferRpcError({ _tag: "BotRuntimeError", message: "disabled" }),
    ).toMatchObject({ kind: "disabled" });
    expect(
      classifyBotOfferRpcError({ _tag: "EnvironmentAuthorizationError", message: "denied" }),
    ).toMatchObject({ kind: "unauthorized" });
    expect(
      classifyBotOfferRpcError({
        _tag: "RpcClientError",
        reason: { _tag: "SocketReadError", cause: "closed" },
      }),
    ).toMatchObject({ kind: "unavailable", outcomeUnknown: true });
    expect(
      classifyBotOfferRpcError(new Error("The selected environment is not connected.")),
    ).toMatchObject({
      kind: "unavailable",
      outcomeUnknown: true,
    });
    expect(
      "get" in botOfferRpcCalls &&
        "preview" in botOfferRpcCalls &&
        "confirm" in botOfferRpcCalls &&
        "dismiss" in botOfferRpcCalls,
    ).toBe(true);
  });
});
