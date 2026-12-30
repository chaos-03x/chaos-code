// oxlint-disable t3code/no-dom-test-environment -- this focused hook regression test renders in jsdom without loading the browser test stack
// oxlint-disable t3code/require-disposable-render -- the test drives a directly managed React root in jsdom
// @vitest-environment jsdom
import { BotId } from "@t3tools/contracts/botMcp";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  __testing,
  botSummaryFromRecord,
  createInitialBotsControllerState,
  reduceBotsControllerState,
  resetBotsStoreForTest,
  setBotRpcInvokerFactoryForTest,
  useBotsStore,
  type BotRecord,
  type BotRpcInvoker,
  type BotRpcResult,
} from "./useBotsController";

const useBotsControllerWithInput = __testing.useBotsControllerWithInput;
const ENVIRONMENT_ID = EnvironmentId.make("environment:startup-test");
const BOT_ID = BotId.make("bot-1");
const DISCONNECTED_MESSAGE = "The selected environment is not connected.";
const BOT_RECORD: BotRecord = {
  botId: BOT_ID,
  name: "Startup Bot",
  templateId: null,
  status: "active",
  pausedAt: null,
  activeEpoch: 1,
  defaultMachine: null,
  projectBindings: [],
  mascot: null,
  createdAt: "2026-12-22T00:00:00.000Z",
  updatedAt: "2026-12-22T00:00:00.000Z",
};

interface StartupInput {
  isReady: boolean;
  readonly environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
    readonly serverConfig: {
      readonly environment: {
        readonly capabilities: { readonly bots: boolean };
      };
    };
  }>;
  connectedEnvironmentIds: ReadonlyArray<EnvironmentId>;
  primaryEnvironmentId: EnvironmentId | null;
}

function makeBotEnvironment(environmentId: EnvironmentId, label: string) {
  return {
    environmentId,
    label,
    serverConfig: {
      environment: {
        capabilities: { bots: true },
      },
    },
  };
}

function makeStartupInput(): StartupInput {
  return {
    isReady: true,
    environments: [makeBotEnvironment(ENVIRONMENT_ID, "Test Mac")],
    connectedEnvironmentIds: [],
    primaryEnvironmentId: null,
  };
}

type ListResult = BotRpcResult<{ readonly bots: ReadonlyArray<BotRecord> }>;

const LIST_SUCCESS: ListResult = { ok: true, value: { bots: [BOT_RECORD] } };

const roots: Array<Root> = [];
const containers: Array<HTMLElement> = [];

function createContainer(): HTMLElement {
  const container = document.createElement("div");
  document.body.append(container);
  containers.push(container);
  return container;
}

function HookHarness({
  input,
  version,
}: {
  readonly input: StartupInput;
  readonly version: number;
}) {
  useBotsControllerWithInput({
    environments: input.environments,
    isReady: input.isReady,
    primaryEnvironmentId: input.primaryEnvironmentId,
    connectedEnvironmentIds: input.connectedEnvironmentIds,
    machineById: new Map(),
    visibleThreads: [],
  });
  return createElement("span", { "data-version": version });
}

async function drain(): Promise<void> {
  for (let hop = 0; hop < 20; hop += 1) await Promise.resolve();
}

async function renderHarness(root: Root, input: StartupInput, version: number): Promise<void> {
  await act(async () => {
    root.render(createElement(HookHarness, { input, version }));
    await drain();
  });
}

function makeInvoker(
  list: BotRpcInvoker["list"],
  overrides: Readonly<Record<string, unknown>> = {},
): BotRpcInvoker {
  return {
    list,
    nowGet: async () => ({
      ok: true,
      value: { needsYou: 0, working: 0, needs: [], passiveWaits: [] },
    }),
    templatesList: async () => ({ ok: true, value: { templates: [] } }),
    foldersList: async () => ({ ok: true, value: { folders: [] } }),
    changesList: async () => ({
      ok: true,
      value: { latestSeq: 0, changes: [], resetRequired: false, hasMore: false },
    }),
    chatsList: async () => ({ ok: true, value: { chats: [] } }),
    ...overrides,
  } as unknown as BotRpcInvoker;
}

function installInvoker(
  list: BotRpcInvoker["list"],
  overrides: Readonly<Record<string, unknown>> = {},
): void {
  setBotRpcInvokerFactoryForTest(() => makeInvoker(list, overrides));
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  setBotRpcInvokerFactoryForTest(null);
  resetBotsStoreForTest();
});

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => {
      root.unmount();
    });
  }
  for (const container of containers.splice(0)) container.remove();
  setBotRpcInvokerFactoryForTest(null);
  resetBotsStoreForTest();
  vi.useRealTimers();
  globalThis.IS_REACT_ACT_ENVIRONMENT = false;
});

describe("useBotsController startup", () => {
  it("does not select or load a Bot-capable environment before it connects", async () => {
    const list = vi.fn(async (): Promise<ListResult> => LIST_SUCCESS);
    installInvoker(list);
    const input = makeStartupInput();
    const root = createRoot(createContainer());
    roots.push(root);

    await renderHarness(root, input, 1);

    expect(list).not.toHaveBeenCalled();
    const state = useBotsStore.getState();
    expect(state.controller.environmentId).toBeNull();
    expect(state.controller.status).toBe("idle");
    expect(state.controller.error).toBeNull();
  });

  it("selects and loads the first connected Bot-capable environment without duplicate fetches", async () => {
    const firstLoad = Promise.withResolvers<ListResult>();
    let listCalls = 0;
    const list = vi.fn((): Promise<ListResult> => {
      listCalls += 1;
      return listCalls === 1 ? firstLoad.promise : Promise.resolve(LIST_SUCCESS);
    });
    installInvoker(list);
    const input = makeStartupInput();
    const root = createRoot(createContainer());
    roots.push(root);
    await renderHarness(root, input, 1);
    expect(list).not.toHaveBeenCalled();

    input.connectedEnvironmentIds = [ENVIRONMENT_ID];
    await renderHarness(root, input, 2);

    expect(listCalls).toBe(1);
    expect(useBotsStore.getState().controller.environmentId).toBe(ENVIRONMENT_ID);
    expect(useBotsStore.getState().controller.status).toBe("loading");

    await act(async () => {
      firstLoad.resolve(LIST_SUCCESS);
      await drain();
    });

    const state = useBotsStore.getState();
    expect(state.controller.status).toBe("ready");
    expect(state.controller.error).toBeNull();
    expect(state.controller.shell.bots.map((bot) => String(bot.id))).toContain(String(BOT_ID));
  });

  it("reloads after a reconnect that arrives while an earlier load is still in flight", async () => {
    const secondLoad = Promise.withResolvers<ListResult>();
    let listCalls = 0;
    const list = vi.fn((): Promise<ListResult> => {
      listCalls += 1;
      if (listCalls === 1) return new Promise<ListResult>(() => {});
      if (listCalls === 2) return secondLoad.promise;
      return Promise.resolve(LIST_SUCCESS);
    });
    installInvoker(list);
    const input = makeStartupInput();
    const root = createRoot(createContainer());
    roots.push(root);
    await renderHarness(root, input, 1);

    input.connectedEnvironmentIds = [ENVIRONMENT_ID];
    await renderHarness(root, input, 2);
    expect(listCalls).toBe(1);
    expect(useBotsStore.getState().controller.status).toBe("loading");

    input.connectedEnvironmentIds = [];
    await renderHarness(root, input, 3);
    input.connectedEnvironmentIds = [ENVIRONMENT_ID];
    await renderHarness(root, input, 4);

    expect(listCalls).toBe(2);
    expect(useBotsStore.getState().controller.status).toBe("loading");
    expect(useBotsStore.getState().controller.shell.bots).toEqual([]);

    const freshRecord = { ...BOT_RECORD, name: "Fresh Bot" };
    await act(async () => {
      secondLoad.resolve({ ok: true, value: { bots: [freshRecord] } });
      await drain();
    });
    const state = useBotsStore.getState();
    expect(state.controller.status).toBe("ready");
    expect(state.controller.shell.bots.map((bot) => bot.name)).toEqual(["Fresh Bot"]);
  });

  it("reloads and clears a disconnect error when the selected environment reconnects", async () => {
    const response = Promise.withResolvers<ListResult>();
    const list = vi.fn((): Promise<ListResult> => response.promise);
    installInvoker(list);
    const selected = reduceBotsControllerState(createInitialBotsControllerState(), {
      type: "environment-selected",
      environmentId: ENVIRONMENT_ID,
    });
    const failed = reduceBotsControllerState(selected, {
      type: "load-failed",
      environmentId: ENVIRONMENT_ID,
      failure: { kind: "unavailable", message: DISCONNECTED_MESSAGE },
    });
    useBotsStore.setState({
      botCapableEnvironmentIds: [ENVIRONMENT_ID],
      environmentId: ENVIRONMENT_ID,
      controller: failed,
    });
    const input = makeStartupInput();
    const root = createRoot(createContainer());
    roots.push(root);
    await renderHarness(root, input, 1);
    expect(list).not.toHaveBeenCalled();
    expect(useBotsStore.getState().controller.error).toBe(DISCONNECTED_MESSAGE);

    input.connectedEnvironmentIds = [ENVIRONMENT_ID];
    await renderHarness(root, input, 2);

    expect(list).toHaveBeenCalledTimes(1);
    expect(useBotsStore.getState().controller.status).toBe("loading");

    await act(async () => {
      response.resolve(LIST_SUCCESS);
      await drain();
    });

    const state = useBotsStore.getState();
    expect(state.controller.status).toBe("ready");
    expect(state.controller.error).toBeNull();
    expect(state.controller.shell.bots.map((bot) => String(bot.id))).toContain(String(BOT_ID));
  });

  it("refreshes a reconnected secondary machine instead of reusing its stalled aggregation read", async () => {
    const secondaryEnvironmentId = EnvironmentId.make("environment:startup-secondary");
    const secondaryBotId = BotId.make("bot-secondary");
    const secondaryRecord: BotRecord = {
      ...BOT_RECORD,
      botId: secondaryBotId,
      name: "Secondary Bot",
    };
    const stalledSecondary = new Promise<ListResult>(() => {});
    let secondaryListCalls = 0;
    setBotRpcInvokerFactoryForTest((environmentId) =>
      String(environmentId) === String(secondaryEnvironmentId)
        ? makeInvoker((): Promise<ListResult> => {
            secondaryListCalls += 1;
            return secondaryListCalls === 1
              ? stalledSecondary
              : Promise.resolve({ ok: true, value: { bots: [secondaryRecord] } });
          })
        : makeInvoker(async () => LIST_SUCCESS),
    );
    const input: StartupInput = {
      isReady: true,
      environments: [
        makeBotEnvironment(ENVIRONMENT_ID, "Primary Mac"),
        makeBotEnvironment(secondaryEnvironmentId, "Secondary Mac"),
      ],
      connectedEnvironmentIds: [ENVIRONMENT_ID, secondaryEnvironmentId],
      primaryEnvironmentId: ENVIRONMENT_ID,
    };
    const root = createRoot(createContainer());
    roots.push(root);
    await renderHarness(root, input, 1);
    expect(useBotsStore.getState().controller.environmentId).toBe(ENVIRONMENT_ID);
    expect(secondaryListCalls).toBe(1);

    input.connectedEnvironmentIds = [ENVIRONMENT_ID];
    await renderHarness(root, input, 2);
    expect(secondaryListCalls).toBe(1);

    input.connectedEnvironmentIds = [ENVIRONMENT_ID, secondaryEnvironmentId];
    await renderHarness(root, input, 3);
    await act(async () => {
      await drain();
    });

    expect(secondaryListCalls).toBe(2);
    const state = useBotsStore.getState();
    expect(state.aggregatedLoading).toBe(false);
    expect(
      state.aggregatedBots.find(
        (entry) => String(entry.environmentId) === String(secondaryEnvironmentId),
      )?.bot.name,
    ).toBe("Secondary Bot");
  });

  it("ignores a late pre-disconnect quiet summary refresh after reconnect", async () => {
    const freshRecord: BotRecord = { ...BOT_RECORD, name: "Fresh Bot" };
    const lateQuiet = Promise.withResolvers<ListResult>();
    let listCalls = 0;
    const list = vi.fn((): Promise<ListResult> => {
      listCalls += 1;
      if (listCalls === 1) return Promise.resolve(LIST_SUCCESS);
      if (listCalls === 2) return lateQuiet.promise;
      return Promise.resolve({ ok: true, value: { bots: [freshRecord] } });
    });
    installInvoker(list, {
      changesList: async () => ({
        ok: true,
        value: {
          latestSeq: 1,
          changes: [
            {
              seq: 1,
              resourceKind: "bot",
              resourceId: String(BOT_ID),
              botId: BOT_ID,
              version: 1,
              deleted: false,
              createdAt: "2026-12-22T00:00:00.000Z",
            },
          ],
          resetRequired: false,
          hasMore: false,
        },
      }),
      workspaceGet: async () => ({
        ok: false,
        error: { kind: "unavailable", message: "workspace unavailable in test" },
      }),
    });
    const input = makeStartupInput();
    input.connectedEnvironmentIds = [ENVIRONMENT_ID];
    const root = createRoot(createContainer());
    roots.push(root);
    await renderHarness(root, input, 1);
    expect(listCalls).toBe(1);
    expect(useBotsStore.getState().controller.status).toBe("ready");
    useBotsStore.setState((state) => ({
      controller: reduceBotsControllerState(state.controller, {
        type: "select-bot",
        botId: BOT_ID,
      }),
    }));
    expect(useBotsStore.getState().controller.selectedBotId).toBe(BOT_ID);

    const poll = useBotsStore.getState().pollBotChanges();
    await act(async () => {
      await drain();
    });
    expect(listCalls).toBe(2);

    input.connectedEnvironmentIds = [];
    await renderHarness(root, input, 2);
    input.connectedEnvironmentIds = [ENVIRONMENT_ID];
    await renderHarness(root, input, 3);
    await act(async () => {
      await drain();
    });
    expect(listCalls).toBe(3);
    expect(useBotsStore.getState().controller.shell.bots.map((bot) => bot.name)).toEqual([
      "Fresh Bot",
    ]);
    expect(useBotsStore.getState().controller.selectedBotId).toBe(BOT_ID);

    await act(async () => {
      lateQuiet.resolve({ ok: true, value: { bots: [] } });
      await poll;
      await drain();
    });

    const state = useBotsStore.getState();
    expect(state.controller.environmentId).toBe(ENVIRONMENT_ID);
    expect(state.controller.status).toBe("ready");
    expect(state.controller.shell.bots.map((bot) => bot.name)).toEqual(["Fresh Bot"]);
    expect(state.controller.selectedBotId).toBe(BOT_ID);
    expect(
      state.aggregatedBots.find((entry) => String(entry.environmentId) === String(ENVIRONMENT_ID))
        ?.bot.name,
    ).toBe("Fresh Bot");
  });

  it("serializes concurrent updateBot saves per Bot so profile edits never regress", async () => {
    const firstSave = Promise.withResolvers<void>();
    const secondSave = Promise.withResolvers<void>();
    const updateCalls: Array<Record<string, unknown>> = [];
    let serverRecord = BOT_RECORD;
    installInvoker(async () => LIST_SUCCESS, {
      update: async (input: Record<string, unknown>) => {
        updateCalls.push(input);
        const callIndex = updateCalls.length;
        const base = serverRecord;
        await (callIndex === 1 ? firstSave.promise : secondSave.promise);
        const updated: BotRecord = {
          ...base,
          ...(typeof input.name === "string" ? { name: input.name } : {}),
          ...(typeof input.mascot === "string" ? { mascot: input.mascot } : {}),
        };
        serverRecord = updated;
        return { ok: true, value: { bot: updated } };
      },
    });
    const summary = botSummaryFromRecord(BOT_RECORD);
    const base = createInitialBotsControllerState();
    useBotsStore.setState({
      environmentId: ENVIRONMENT_ID,
      botCapableEnvironmentIds: [ENVIRONMENT_ID],
      controller: {
        ...base,
        environmentId: ENVIRONMENT_ID,
        selectedBotId: BOT_ID,
        selectedBot: BOT_RECORD,
        botRecords: [BOT_RECORD],
        shell: { ...base.shell, bots: [summary] },
      },
      aggregatedBots: [
        { environmentId: ENVIRONMENT_ID, machineLabel: "Test Mac", connected: true, bot: summary },
      ],
    });

    const nameSave = useBotsStore.getState().updateBot({ botId: BOT_ID, name: "Renamed Bot" });
    const mascotSave = useBotsStore.getState().updateBot({ botId: BOT_ID, mascot: "owl" });
    expect(updateCalls).toHaveLength(1);
    expect(updateCalls[0]).toMatchObject({ botId: BOT_ID, name: "Renamed Bot" });

    await act(async () => {
      firstSave.resolve();
      await drain();
    });
    expect(updateCalls).toHaveLength(2);
    expect(updateCalls[1]).toMatchObject({ botId: BOT_ID, mascot: "owl" });

    await act(async () => {
      secondSave.resolve();
      await Promise.all([nameSave, mascotSave]);
      await drain();
    });

    const state = useBotsStore.getState();
    expect(state.controller.selectedBot).toMatchObject({ name: "Renamed Bot", mascot: "owl" });
    expect(
      state.controller.shell.bots.find((bot) => String(bot.id) === String(BOT_ID)),
    ).toMatchObject({ name: "Renamed Bot", mascot: "owl" });
    expect(
      state.aggregatedBots.find((entry) => String(entry.environmentId) === String(ENVIRONMENT_ID))
        ?.bot,
    ).toMatchObject({ name: "Renamed Bot", mascot: "owl" });
  });

  it("skips a queued update and leaves state untouched when the environment changes before it dispatches", async () => {
    const envB = EnvironmentId.make("environment:startup-test-b");
    const staleUpdate = Promise.withResolvers<Awaited<ReturnType<BotRpcInvoker["update"]>>>();
    const updateCalls: Array<Record<string, unknown>> = [];
    installInvoker(async () => LIST_SUCCESS, {
      update: (input: Record<string, unknown>) => {
        updateCalls.push(input);
        return staleUpdate.promise;
      },
    });
    const base = createInitialBotsControllerState();
    const summary = botSummaryFromRecord(BOT_RECORD);
    const recordB: BotRecord = {
      ...BOT_RECORD,
      botId: BotId.make("bot-b"),
      name: "Beta",
    };
    const summaryB = botSummaryFromRecord(recordB);
    useBotsStore.setState({
      environmentId: ENVIRONMENT_ID,
      botCapableEnvironmentIds: [ENVIRONMENT_ID, envB],
      controller: {
        ...base,
        environmentId: ENVIRONMENT_ID,
        selectedBotId: BOT_ID,
        selectedBot: BOT_RECORD,
        botRecords: [BOT_RECORD],
        shell: { ...base.shell, bots: [summary] },
      },
      aggregatedBots: [
        { environmentId: ENVIRONMENT_ID, machineLabel: "Test Mac", connected: true, bot: summary },
      ],
    });

    const rename = useBotsStore.getState().updateBot({ botId: BOT_ID, name: "Renamed" });
    const mascot = useBotsStore.getState().updateBot({ botId: BOT_ID, mascot: "owl" });
    expect(updateCalls).toHaveLength(1);
    expect(updateCalls[0]).toMatchObject({ botId: BOT_ID, name: "Renamed" });

    useBotsStore.setState({
      environmentId: envB,
      controller: {
        ...base,
        environmentId: envB,
        selectedBotId: recordB.botId,
        selectedBot: recordB,
        botRecords: [recordB],
        shell: { ...base.shell, bots: [summaryB] },
      },
      aggregatedBots: [
        { environmentId: ENVIRONMENT_ID, machineLabel: "Test Mac", connected: true, bot: summary },
        { environmentId: envB, machineLabel: "Second Mac", connected: true, bot: summaryB },
      ],
    });

    await act(async () => {
      staleUpdate.resolve({
        ok: true,
        value: { bot: { ...BOT_RECORD, name: "Renamed", mascot: "owl" } },
      });
      await drain();
    });
    const renameResult = await rename;
    const mascotResult = await mascot;
    expect(updateCalls).toHaveLength(1);
    expect(renameResult.ok).toBe(false);
    expect(mascotResult.ok).toBe(false);

    const state = useBotsStore.getState();
    expect(state.controller.environmentId).toBe(envB);
    expect(state.controller.selectedBot?.name).toBe("Beta");
    expect(state.controller.shell.bots.map((bot) => bot.name)).toEqual(["Beta"]);
    expect(state.controller.notice).toBeNull();
    expect(
      state.aggregatedBots.find((entry) => String(entry.environmentId) === String(ENVIRONMENT_ID))
        ?.bot.name,
    ).toBe("Startup Bot");
  });

  it("does not reinsert a deleted Bot from a late update and skips updates queued around delete", async () => {
    const slowUpdate = Promise.withResolvers<Awaited<ReturnType<BotRpcInvoker["update"]>>>();
    const updateCalls: Array<Record<string, unknown>> = [];
    const removeCalls: string[] = [];
    installInvoker(async () => LIST_SUCCESS, {
      update: (input: Record<string, unknown>) => {
        updateCalls.push(input);
        return slowUpdate.promise;
      },
      remove: async (botId: string) => {
        removeCalls.push(botId);
        return { ok: true, value: { botId: BOT_ID, deleted: true } };
      },
    });
    const base = createInitialBotsControllerState();
    const summary = botSummaryFromRecord(BOT_RECORD);
    useBotsStore.setState({
      environmentId: ENVIRONMENT_ID,
      botCapableEnvironmentIds: [ENVIRONMENT_ID],
      controller: {
        ...base,
        environmentId: ENVIRONMENT_ID,
        selectedBotId: BOT_ID,
        selectedBot: BOT_RECORD,
        botRecords: [BOT_RECORD],
        shell: { ...base.shell, bots: [summary] },
      },
      aggregatedBots: [
        { environmentId: ENVIRONMENT_ID, machineLabel: "Test Mac", connected: true, bot: summary },
      ],
    });

    const slow = useBotsStore.getState().updateBot({ botId: BOT_ID, name: "Renamed" });
    const queued = useBotsStore.getState().updateBot({ botId: BOT_ID, mascot: "owl" });
    const deletion = useBotsStore.getState().deleteBot(BOT_ID);
    const afterDelete = useBotsStore.getState().updateBot({ botId: BOT_ID, name: "After delete" });
    expect(updateCalls).toHaveLength(1);
    expect(removeCalls).toHaveLength(0);

    await act(async () => {
      slowUpdate.resolve({ ok: true, value: { bot: { ...BOT_RECORD, name: "Renamed" } } });
      await Promise.all([slow, queued, deletion, afterDelete]);
      await drain();
    });

    const slowResult = await slow;
    const queuedResult = await queued;
    const deletionResult = await deletion;
    const afterDeleteResult = await afterDelete;
    expect(updateCalls).toHaveLength(1);
    expect(removeCalls).toEqual([String(BOT_ID)]);
    expect(slowResult.ok).toBe(false);
    expect(queuedResult.ok).toBe(false);
    expect(deletionResult).toEqual({ ok: true, value: true });
    expect(afterDeleteResult.ok).toBe(false);

    const state = useBotsStore.getState();
    expect(state.controller.selectedBotId).toBeNull();
    expect(state.controller.selectedBot).toBeNull();
    expect(state.controller.botRecords).toEqual([]);
    expect(state.controller.shell.bots).toEqual([]);
    expect(state.aggregatedBots.some((entry) => String(entry.bot.id) === String(BOT_ID))).toBe(
      false,
    );
  });

  it("skips a queued delete after switching environments and leaves no tombstone behind", async () => {
    const envB = EnvironmentId.make("environment:startup-test-b");
    const staleUpdate = Promise.withResolvers<Awaited<ReturnType<BotRpcInvoker["update"]>>>();
    const updateCalls: Array<Record<string, unknown>> = [];
    const remove = vi.fn(async () => ({
      ok: true as const,
      value: { botId: BOT_ID, deleted: true },
    }));
    installInvoker(async () => LIST_SUCCESS, {
      update: (input: Record<string, unknown>) => {
        updateCalls.push(input);
        if (updateCalls.length === 1) return staleUpdate.promise;
        return Promise.resolve({
          ok: true as const,
          value: {
            bot: {
              ...BOT_RECORD,
              name: typeof input.name === "string" ? input.name : BOT_RECORD.name,
            },
          },
        });
      },
      remove,
    });
    const base = createInitialBotsControllerState();
    const summary = botSummaryFromRecord(BOT_RECORD);
    const recordB: BotRecord = {
      ...BOT_RECORD,
      botId: BotId.make("bot-b"),
      name: "Beta",
    };
    const summaryB = botSummaryFromRecord(recordB);
    useBotsStore.setState({
      environmentId: ENVIRONMENT_ID,
      botCapableEnvironmentIds: [ENVIRONMENT_ID, envB],
      controller: {
        ...base,
        environmentId: ENVIRONMENT_ID,
        selectedBotId: BOT_ID,
        selectedBot: BOT_RECORD,
        botRecords: [BOT_RECORD],
        shell: { ...base.shell, bots: [summary] },
      },
      aggregatedBots: [
        { environmentId: ENVIRONMENT_ID, machineLabel: "Test Mac", connected: true, bot: summary },
      ],
    });

    const slow = useBotsStore.getState().updateBot({ botId: BOT_ID, name: "Renamed" });
    const deletion = useBotsStore.getState().deleteBot(BOT_ID);
    expect(updateCalls).toHaveLength(1);
    expect(remove).not.toHaveBeenCalled();

    useBotsStore.setState({
      environmentId: envB,
      controller: {
        ...base,
        environmentId: envB,
        selectedBotId: recordB.botId,
        selectedBot: recordB,
        botRecords: [recordB],
        shell: { ...base.shell, bots: [summaryB] },
      },
      aggregatedBots: [
        { environmentId: ENVIRONMENT_ID, machineLabel: "Test Mac", connected: true, bot: summary },
        { environmentId: envB, machineLabel: "Second Mac", connected: true, bot: summaryB },
      ],
    });

    await act(async () => {
      staleUpdate.resolve({
        ok: true,
        value: { bot: { ...BOT_RECORD, name: "Renamed" } },
      });
      await drain();
    });
    expect(remove).not.toHaveBeenCalled();
    expect(await slow).toMatchObject({ ok: false });
    expect(await deletion).toMatchObject({ ok: false });
    expect(updateCalls).toHaveLength(1);

    useBotsStore.setState({
      environmentId: ENVIRONMENT_ID,
      controller: {
        ...base,
        environmentId: ENVIRONMENT_ID,
        selectedBotId: BOT_ID,
        selectedBot: BOT_RECORD,
        botRecords: [BOT_RECORD],
        shell: { ...base.shell, bots: [summary] },
      },
      aggregatedBots: [
        { environmentId: ENVIRONMENT_ID, machineLabel: "Test Mac", connected: true, bot: summary },
      ],
    });
    const back = useBotsStore.getState().updateBot({
      botId: BOT_ID,
      name: "Back Again",
    });
    await act(async () => {
      await back;
      await drain();
    });
    expect(await back).toMatchObject({ ok: true });
    expect(updateCalls).toHaveLength(2);
    expect(updateCalls[1]).toMatchObject({ botId: BOT_ID, name: "Back Again" });
    expect(useBotsStore.getState().controller.selectedBot?.name).toBe("Back Again");
  });

  it("clears the delete tombstone when remove fails so later updates still dispatch", async () => {
    const updateCalls: Array<Record<string, unknown>> = [];
    const removeCalls: string[] = [];
    installInvoker(async () => LIST_SUCCESS, {
      update: async (input: Record<string, unknown>) => {
        updateCalls.push(input);
        return {
          ok: true as const,
          value: {
            bot: {
              ...BOT_RECORD,
              name: typeof input.name === "string" ? input.name : BOT_RECORD.name,
            },
          },
        };
      },
      remove: async (botId: string) => {
        removeCalls.push(botId);
        return { ok: false as const, error: { kind: "unavailable" as const, message: "Offline" } };
      },
    });
    const base = createInitialBotsControllerState();
    const summary = botSummaryFromRecord(BOT_RECORD);
    useBotsStore.setState({
      environmentId: ENVIRONMENT_ID,
      botCapableEnvironmentIds: [ENVIRONMENT_ID],
      controller: {
        ...base,
        environmentId: ENVIRONMENT_ID,
        selectedBotId: BOT_ID,
        selectedBot: BOT_RECORD,
        botRecords: [BOT_RECORD],
        shell: { ...base.shell, bots: [summary] },
      },
      aggregatedBots: [
        { environmentId: ENVIRONMENT_ID, machineLabel: "Test Mac", connected: true, bot: summary },
      ],
    });

    const deletion = useBotsStore.getState().deleteBot(BOT_ID);
    await act(async () => {
      await deletion;
      await drain();
    });
    expect(removeCalls).toEqual([String(BOT_ID)]);
    expect(await deletion).toMatchObject({ ok: false });

    const update = useBotsStore.getState().updateBot({
      botId: BOT_ID,
      name: "After failed delete",
    });
    await act(async () => {
      await update;
      await drain();
    });
    expect(await update).toMatchObject({ ok: true });
    expect(updateCalls).toHaveLength(1);
    expect(useBotsStore.getState().controller.selectedBot?.name).toBe("After failed delete");
  });

  it("clears the delete tombstone when remove rejects so later updates still dispatch", async () => {
    const updateCalls: Array<Record<string, unknown>> = [];
    const removeCalls: string[] = [];
    installInvoker(async () => LIST_SUCCESS, {
      update: async (input: Record<string, unknown>) => {
        updateCalls.push(input);
        return {
          ok: true as const,
          value: {
            bot: {
              ...BOT_RECORD,
              name: typeof input.name === "string" ? input.name : BOT_RECORD.name,
            },
          },
        };
      },
      remove: async (botId: string) => {
        removeCalls.push(botId);
        throw new Error("Transport dropped");
      },
    });
    const base = createInitialBotsControllerState();
    const summary = botSummaryFromRecord(BOT_RECORD);
    useBotsStore.setState({
      environmentId: ENVIRONMENT_ID,
      botCapableEnvironmentIds: [ENVIRONMENT_ID],
      controller: {
        ...base,
        environmentId: ENVIRONMENT_ID,
        selectedBotId: BOT_ID,
        selectedBot: BOT_RECORD,
        botRecords: [BOT_RECORD],
        shell: { ...base.shell, bots: [summary] },
      },
      aggregatedBots: [
        { environmentId: ENVIRONMENT_ID, machineLabel: "Test Mac", connected: true, bot: summary },
      ],
    });

    await expect(useBotsStore.getState().deleteBot(BOT_ID)).rejects.toThrow("Transport dropped");
    expect(removeCalls).toEqual([String(BOT_ID)]);

    const update = useBotsStore.getState().updateBot({
      botId: BOT_ID,
      name: "After rejected delete",
    });
    await act(async () => {
      await update;
      await drain();
    });
    expect(await update).toMatchObject({ ok: true });
    expect(updateCalls).toHaveLength(1);
    expect(useBotsStore.getState().controller.selectedBot?.name).toBe("After rejected delete");
  });

  it("keeps an in-flight initial load valid when the controller remounts while connected", async () => {
    const initialList = Promise.withResolvers<typeof LIST_SUCCESS>();
    let listCalls = 0;
    installInvoker(async () => {
      listCalls += 1;
      return initialList.promise;
    });
    const input = makeStartupInput();
    input.connectedEnvironmentIds = [ENVIRONMENT_ID];

    const firstRoot = createRoot(createContainer());
    roots.push(firstRoot);
    await renderHarness(firstRoot, input, 1);
    expect(listCalls).toBe(1);
    expect(useBotsStore.getState().controller.status).toBe("loading");

    await act(async () => {
      firstRoot.unmount();
      await drain();
    });

    const secondRoot = createRoot(createContainer());
    roots.push(secondRoot);
    await renderHarness(secondRoot, input, 2);
    expect(listCalls).toBe(1);
    expect(useBotsStore.getState().controller.status).toBe("loading");

    await act(async () => {
      initialList.resolve(LIST_SUCCESS);
      await drain();
    });

    const state = useBotsStore.getState();
    expect(state.controller.environmentId).toBe(ENVIRONMENT_ID);
    expect(state.controller.status).toBe("ready");
    expect(state.controller.shell.bots.map((bot) => bot.id)).toEqual([BOT_ID]);
  });
});
