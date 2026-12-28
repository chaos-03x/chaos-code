/**
 * Per-environment cache of native threads owned by Bot home, side and group chats. Normal project
 * lists hide these threads while Bot navigation still opens them by their bound thread ref.
 */
const KNOWN_BOT_THREADS_STORAGE_KEY = "t3code.known-bot-threads.v1";

export interface KnownBotThreadStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface KnownBotThreadChat {
  readonly chatId: string;
  readonly kind: string;
  readonly environmentId?: string | null | undefined;
  readonly threadId?: string | null | undefined;
}

export interface KnownBotThreadRecord {
  readonly environmentId: string;
  readonly threadId: string;
  readonly botId: string;
  readonly homeEnvironmentId: string;
  readonly chatId: string;
  readonly chatKind: "home" | "side" | "group";
}

const HIDDEN_BOT_CHAT_KINDS: ReadonlySet<KnownBotThreadRecord["chatKind"]> = new Set([
  "home",
  "side",
  "group",
]);

const isHiddenBotChatKind = (kind: string): kind is KnownBotThreadRecord["chatKind"] =>
  HIDDEN_BOT_CHAT_KINDS.has(kind as KnownBotThreadRecord["chatKind"]);

export type KnownBotThreadsSnapshot = Readonly<Record<string, KnownBotThreadRecord>>;

const keyOf = (environmentId: string, threadId: string): string => `${environmentId}:${threadId}`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parseRecord = (key: string, value: unknown): KnownBotThreadRecord | null => {
  if (!isRecord(value)) return null;
  const { environmentId, threadId, botId, homeEnvironmentId, chatId, chatKind } = value;
  if (
    typeof environmentId !== "string" ||
    typeof threadId !== "string" ||
    typeof botId !== "string" ||
    typeof homeEnvironmentId !== "string" ||
    typeof chatId !== "string" ||
    typeof chatKind !== "string" ||
    !isHiddenBotChatKind(chatKind) ||
    environmentId.length === 0 ||
    threadId.length === 0 ||
    botId.length === 0 ||
    homeEnvironmentId.length === 0 ||
    chatId.length === 0 ||
    key !== keyOf(environmentId, threadId)
  ) {
    return null;
  }
  return { environmentId, threadId, botId, homeEnvironmentId, chatId, chatKind };
};

const parseSnapshot = (raw: string | null): KnownBotThreadsSnapshot => {
  if (raw === null || raw.trim().length === 0) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    const threads = isRecord(parsed.threads) ? parsed.threads : parsed;
    const result: Record<string, KnownBotThreadRecord> = {};
    for (const [key, value] of Object.entries(threads)) {
      if (key === "version") continue;
      const record = parseRecord(key, value);
      if (record !== null) result[key] = record;
    }
    return result;
  } catch {
    return {};
  }
};

const sameSnapshot = (left: KnownBotThreadsSnapshot, right: KnownBotThreadsSnapshot): boolean => {
  const leftKeys = Object.keys(left);
  if (leftKeys.length !== Object.keys(right).length) return false;
  return leftKeys.every((key) => {
    const a = left[key];
    const b = right[key];
    return (
      a !== undefined &&
      b !== undefined &&
      a.environmentId === b.environmentId &&
      a.threadId === b.threadId &&
      a.botId === b.botId &&
      a.homeEnvironmentId === b.homeEnvironmentId &&
      a.chatId === b.chatId &&
      a.chatKind === b.chatKind
    );
  });
};

let storage: KnownBotThreadStorage | null = null;
let snapshot: KnownBotThreadsSnapshot = {};
const listeners = new Set<() => void>();

const persist = (): void => {
  if (storage === null) return;
  try {
    storage.setItem(
      KNOWN_BOT_THREADS_STORAGE_KEY,
      JSON.stringify({ version: 1, threads: snapshot }),
    );
  } catch {
    // A recognition cache must never break navigation or project lists.
  }
};

const notify = (): void => {
  for (const listener of listeners) listener();
};

const replaceSnapshot = (next: KnownBotThreadsSnapshot): void => {
  if (sameSnapshot(snapshot, next)) return;
  snapshot = next;
  persist();
  notify();
};

export function configureKnownBotThreadStorage(nextStorage: KnownBotThreadStorage): void {
  storage = nextStorage;
  let raw: string | null = null;
  try {
    raw = nextStorage.getItem(KNOWN_BOT_THREADS_STORAGE_KEY);
  } catch {
    raw = null;
  }
  const loaded = parseSnapshot(raw);
  if (!sameSnapshot(snapshot, loaded)) {
    snapshot = loaded;
    notify();
  }
}

export function getKnownBotThreadsSnapshot(): KnownBotThreadsSnapshot {
  return snapshot;
}

export function subscribeKnownBotThreads(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function isKnownBotThread(
  snapshotValue: KnownBotThreadsSnapshot,
  environmentId: string,
  threadId: string,
): boolean {
  return snapshotValue[keyOf(String(environmentId), String(threadId))] !== undefined;
}

export function filterKnownBotThreads<
  T extends { readonly environmentId: string; readonly id: string },
>(threads: ReadonlyArray<T>, snapshotValue: KnownBotThreadsSnapshot = snapshot): ReadonlyArray<T> {
  if (Object.keys(snapshotValue).length === 0) return threads;
  const filtered = threads.filter(
    (thread) => !isKnownBotThread(snapshotValue, thread.environmentId, thread.id),
  );
  return filtered.length === threads.length ? threads : filtered;
}

const recordFromChat = (
  homeEnvironmentId: string,
  botId: string,
  chat: KnownBotThreadChat,
): KnownBotThreadRecord | null => {
  if (!isHiddenBotChatKind(chat.kind)) return null;
  const environmentId = chat.environmentId?.trim() ?? "";
  const threadId = chat.threadId?.trim() ?? "";
  const chatId = chat.chatId.trim();
  if (environmentId.length === 0 || threadId.length === 0 || chatId.length === 0) return null;
  return {
    environmentId,
    threadId,
    botId,
    homeEnvironmentId,
    chatId,
    chatKind: chat.kind,
  };
};

/** Replaces one Bot's hidden home/side threads from an authoritative chat snapshot. */
export function observeKnownBotChats(input: {
  readonly homeEnvironmentId: string;
  readonly botId: string;
  readonly chats: ReadonlyArray<KnownBotThreadChat>;
}): void {
  const homeEnvironmentId = String(input.homeEnvironmentId);
  const botId = String(input.botId);
  const next: Record<string, KnownBotThreadRecord> = {};
  for (const [key, entry] of Object.entries(snapshot)) {
    if (entry.homeEnvironmentId === homeEnvironmentId && entry.botId === botId) continue;
    next[key] = entry;
  }
  for (const chat of input.chats) {
    const record = recordFromChat(homeEnvironmentId, botId, chat);
    if (record !== null) next[keyOf(record.environmentId, record.threadId)] = record;
  }
  replaceSnapshot(next);
}

/**
 * Replaces one Bot's hidden group-chat threads from an authoritative group chat list while leaving
 * its home and side entries intact.
 */
export function observeKnownBotGroupChats(input: {
  readonly homeEnvironmentId: string;
  readonly botId: string;
  readonly chats: ReadonlyArray<KnownBotThreadChat>;
}): void {
  const homeEnvironmentId = String(input.homeEnvironmentId);
  const botId = String(input.botId);
  const next: Record<string, KnownBotThreadRecord> = {};
  for (const [key, entry] of Object.entries(snapshot)) {
    if (
      entry.homeEnvironmentId === homeEnvironmentId &&
      entry.botId === botId &&
      entry.chatKind === "group"
    ) {
      continue;
    }
    next[key] = entry;
  }
  for (const chat of input.chats) {
    if (chat.kind !== "group") continue;
    const record = recordFromChat(homeEnvironmentId, botId, chat);
    if (record !== null) next[keyOf(record.environmentId, record.threadId)] = record;
  }
  replaceSnapshot(next);
}

/** Adds or updates one chat after a create/open/reset/close response. */
export function rememberKnownBotChat(input: {
  readonly homeEnvironmentId: string;
  readonly botId: string;
  readonly chat: KnownBotThreadChat;
}): void {
  const homeEnvironmentId = String(input.homeEnvironmentId);
  const botId = String(input.botId);
  const record = recordFromChat(homeEnvironmentId, botId, input.chat);
  if (record === null) return;
  const next: Record<string, KnownBotThreadRecord> = {};
  for (const [key, entry] of Object.entries(snapshot)) {
    if (
      (entry.homeEnvironmentId === homeEnvironmentId &&
        entry.botId === botId &&
        entry.chatId === record.chatId) ||
      key === keyOf(record.environmentId, record.threadId)
    ) {
      continue;
    }
    next[key] = entry;
  }
  next[keyOf(record.environmentId, record.threadId)] = record;
  replaceSnapshot(next);
}

export function forgetKnownBotThreads(homeEnvironmentId: string, botId: string): void {
  const home = String(homeEnvironmentId);
  const bot = String(botId);
  const next: Record<string, KnownBotThreadRecord> = {};
  for (const [key, entry] of Object.entries(snapshot)) {
    if (entry.homeEnvironmentId === home && entry.botId === bot) continue;
    next[key] = entry;
  }
  replaceSnapshot(next);
}

/** Drops cached threads of bots that a successful authoritative list no longer includes. */
export function reconcileKnownBotIds(
  homeEnvironmentId: string,
  botIds: ReadonlySet<string> | ReadonlyArray<string>,
): void {
  const home = String(homeEnvironmentId);
  const known = botIds instanceof Set ? botIds : new Set(Array.from(botIds, String));
  const next: Record<string, KnownBotThreadRecord> = {};
  for (const [key, entry] of Object.entries(snapshot)) {
    if (entry.homeEnvironmentId === home && !known.has(entry.botId)) continue;
    next[key] = entry;
  }
  replaceSnapshot(next);
}

export function resetKnownBotThreadsForTest(): void {
  try {
    storage?.removeItem?.(KNOWN_BOT_THREADS_STORAGE_KEY);
  } catch {
    // ignore storage failures in tests
  }
  snapshot = {};
  notify();
}
