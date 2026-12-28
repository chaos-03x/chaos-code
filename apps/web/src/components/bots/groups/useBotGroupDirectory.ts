import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useEffect, useState } from "react";

import {
  resolveBotRpcInvoker,
  type BotGroupsCreateRpcInput,
  type BotGroupView,
  useBotsSelector,
  useBotsStore,
} from "../useBotsController";

export interface BotGroupAccessibleBot {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly machineLabel: string;
  readonly connected: boolean;
  readonly botId: string;
  readonly name: string;
  readonly status: string;
  readonly mascot: string | null;
}

export interface BotGroupDirectoryRoom {
  readonly environmentId: EnvironmentId;
  readonly machineLabel: string;
  readonly connected: boolean;
  readonly group: BotGroupView;
}

export function useBotGroupAccessibleResources() {
  const machines = useBotsSelector((state) => state.machines);
  const aggregatedBots = useBotsSelector((state) => state.aggregatedBots);
  const aggregatedLoading = useBotsSelector((state) => state.aggregatedLoading);
  const controllerBots = useBotsSelector((state) => state.controller.shell.bots);
  const controllerEnvironmentId = useBotsSelector((state) => state.controller.environmentId);
  const machineById = new Map(
    machines.map((machine) => [String(machine.environmentId), machine] as const),
  );
  const botOptionsByKey = new Map<string, BotGroupAccessibleBot>();
  for (const entry of aggregatedBots) {
    const key = `${String(entry.environmentId)}\u0000${String(entry.bot.id)}`;
    if (botOptionsByKey.has(key)) continue;
    botOptionsByKey.set(key, {
      key,
      environmentId: entry.environmentId,
      machineLabel: entry.machineLabel,
      connected: entry.connected,
      botId: String(entry.bot.id),
      name: entry.bot.name,
      status: entry.bot.status,
      mascot: entry.bot.mascot ?? null,
    });
  }
  if (controllerEnvironmentId !== null) {
    const machine = machineById.get(String(controllerEnvironmentId));
    for (const bot of controllerBots) {
      const key = `${String(controllerEnvironmentId)}\u0000${String(bot.id)}`;
      if (botOptionsByKey.has(key)) continue;
      botOptionsByKey.set(key, {
        key,
        environmentId: controllerEnvironmentId,
        machineLabel: machine?.label ?? String(controllerEnvironmentId),
        connected: machine?.connected ?? true,
        botId: String(bot.id),
        name: bot.name,
        status: bot.status,
        mascot: bot.mascot ?? null,
      });
    }
  }
  const accessibleBots = [...botOptionsByKey.values()].sort(
    (left, right) =>
      left.name.localeCompare(right.name) ||
      left.machineLabel.localeCompare(right.machineLabel) ||
      left.environmentId.localeCompare(right.environmentId) ||
      left.botId.localeCompare(right.botId),
  );
  return { machines, accessibleBots, aggregatedLoading };
}

export function useBotGroupDirectory() {
  const resources = useBotGroupAccessibleResources();
  const machines = resources.machines;
  const accessibleBots = resources.accessibleBots;
  const aggregatedLoading = resources.aggregatedLoading;
  const botCapableEnvironmentIds = useBotsSelector((state) => state.botCapableEnvironmentIds);
  const [refreshKey, setRefreshKey] = useState(0);
  const [roomsByEnvironment, setRoomsByEnvironment] = useState<
    Readonly<Record<string, ReadonlyArray<BotGroupView>>>
  >({});
  const [loadingByEnvironment, setLoadingByEnvironment] = useState<
    Readonly<Record<string, boolean>>
  >({});
  const [errorsByEnvironment, setErrorsByEnvironment] = useState<
    Readonly<Record<string, string | null>>
  >({});
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads group rooms from every accessible Bot-capable environment
  useEffect(() => {
    const connectedMachines = machines.filter((machine) => machine.connected);
    if (connectedMachines.length === 0) {
      // oxlint-disable-next-line react/set-state-in-effect -- no online machine leaves no room reads to wait for
      setLoadingByEnvironment({});
      return;
    }
    let cancelled = false;
    const loading: Record<string, boolean> = {};
    for (const machine of connectedMachines) loading[String(machine.environmentId)] = true;
    setLoadingByEnvironment(loading);
    for (const machine of connectedMachines) {
      const key = String(machine.environmentId);
      const invoker = resolveBotRpcInvoker(machine.environmentId);
      void invoker.groupsList().then((result) => {
        if (cancelled) return;
        setLoadingByEnvironment((current) => ({ ...current, [key]: false }));
        if (!result.ok) {
          setErrorsByEnvironment((current) => ({ ...current, [key]: result.error.message }));
          return;
        }
        setErrorsByEnvironment((current) => ({ ...current, [key]: null }));
        setRoomsByEnvironment((current) => ({
          ...current,
          [key]: result.value.groups,
        }));
      });
    }
    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- refreshKey forces a fresh read
  }, [machines, refreshKey]);

  const rooms: Array<BotGroupDirectoryRoom> = machines.flatMap((machine) => {
    const roomRows = roomsByEnvironment[String(machine.environmentId)] ?? [];
    return roomRows.map((group) => ({
      environmentId: machine.environmentId,
      machineLabel: machine.label,
      connected: machine.connected,
      group,
    }));
  });
  const anyLoading = Object.values(loadingByEnvironment).some((value) => value === true);
  const hasErrors = Object.values(errorsByEnvironment).some((value) => value !== null);

  const refresh = () => {
    setRefreshKey((current) => current + 1);
    void useBotsStore.getState().loadAggregatedBots();
  };

  const createGroup = async (environmentId: EnvironmentId, input: BotGroupsCreateRpcInput) => {
    const result = await resolveBotRpcInvoker(environmentId).groupsCreate(input);
    if (result.ok) {
      const key = String(environmentId);
      setRoomsByEnvironment((current) => {
        const rows = current[key] ?? [];
        const exists = rows.some((group) => group.id === result.value.group.id);
        return {
          ...current,
          [key]: exists
            ? rows.map((group) => (group.id === result.value.group.id ? result.value.group : group))
            : [...rows, result.value.group],
        };
      });
    }
    return result;
  };

  const createGroupThread = async (
    environmentId: EnvironmentId,
    groupId: string,
    title?: string | null,
  ) => {
    const trimmedTitle = title?.trim() ?? "";
    return resolveBotRpcInvoker(environmentId).groupsThreadNew({
      groupId,
      ...(trimmedTitle.length === 0 ? {} : { title: trimmedTitle }),
    });
  };

  return {
    supported: botCapableEnvironmentIds !== null && botCapableEnvironmentIds.length > 0,
    loading: aggregatedLoading || anyLoading,
    anyLoading,
    hasErrors,
    machines,
    accessibleBots,
    roomsByEnvironment,
    loadingByEnvironment,
    errorsByEnvironment,
    rooms,
    refresh,
    createGroup,
    createGroupThread,
  };
}
