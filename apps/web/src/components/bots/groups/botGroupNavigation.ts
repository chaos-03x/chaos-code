export interface BotGroupRouteSearch {
  readonly environmentId?: string;
  readonly groupId?: string;
  readonly topicId?: string;
  readonly create?: boolean;
}

export interface BotGroupNavigationTarget {
  readonly environmentId?: string | null | undefined;
  readonly groupId?: string | null | undefined;
  readonly topicId?: string | null | undefined;
  readonly create?: boolean | undefined;
}

const cleanSearchText = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
};

export function validateBotGroupRouteSearch(raw: Record<string, unknown>): BotGroupRouteSearch {
  const environmentId = cleanSearchText(raw.environmentId);
  const groupId = cleanSearchText(raw.groupId);
  const topicId = cleanSearchText(raw.topicId);
  return {
    ...(environmentId === undefined ? {} : { environmentId }),
    ...(groupId === undefined ? {} : { groupId }),
    ...(topicId === undefined ? {} : { topicId }),
    ...(raw.create === true || raw.create === "1" || raw.create === "true" ? { create: true } : {}),
  };
}

export function botGroupRouteSearch(target: BotGroupNavigationTarget): BotGroupRouteSearch {
  const environmentId = cleanSearchText(target.environmentId);
  const groupId = cleanSearchText(target.groupId);
  const topicId = cleanSearchText(target.topicId);
  return {
    ...(environmentId === undefined ? {} : { environmentId }),
    ...(groupId === undefined || environmentId === undefined ? {} : { groupId }),
    ...(topicId === undefined || groupId === undefined || environmentId === undefined
      ? {}
      : { topicId }),
    ...(target.create === true ? { create: true } : {}),
  };
}

let groupNavigator: ((target: BotGroupNavigationTarget) => void) | null = null;

export function setBotGroupNavigator(
  navigator: ((target: BotGroupNavigationTarget) => void) | null,
): void {
  groupNavigator = navigator;
}

/** Opens the shared Group chats destination when the app shell has registered its router. */
export function openBotGroup(target: BotGroupNavigationTarget): boolean {
  if (groupNavigator === null) return false;
  groupNavigator(target);
  return true;
}
