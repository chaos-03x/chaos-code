// oxlint-disable effecttsgo/node-builtin-import -- SHA-256 fingerprints detect SOUL.md and MEMORY.md changes between turns.
import * as NodeCrypto from "node:crypto";

import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import { botRulesBlock, buildBotPreamble, quotedBotMemory } from "../catalog/botPreamble.ts";
import { BOT_CREATED_KICKOFF, botTemplate, botTemplateKickoff } from "../catalog/botTemplates.ts";
import {
  makeBotTurnContextReader,
  type BotTurnContextReader,
  type BotTurnContextReaderError,
} from "../context/BotTurnContextReader.ts";
import {
  BOT_TURN_CONTEXT_LIMITS,
  BOT_TURN_CONTEXT_SECTION_IDS,
  buildActiveItemsSection,
  buildActiveWorkersSection,
  buildChatAppsSection,
  buildRecentChatsSection,
  buildSkillsSection,
  emptyBotTurnContextSectionKeys,
  renderBotTurnContextChange,
  renderBotTurnContextSnapshot,
  type BotTurnContextSection,
  type BotTurnContextSectionId,
  type BotTurnContextSectionKeys,
  type BotTurnContextSections,
} from "../context/BotTurnContextSnapshot.ts";
import { filterForgottenLines } from "../memory/memoryGuard.ts";
import * as BotMemoryState from "../memory/memoryState.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotRepository from "../store/BotRepository.ts";

export const BOT_TURN_SOUL_PATH = "SOUL.md";
export const BOT_TURN_MEMORY_PATH = "MEMORY.md";

export type BotTurnFileChange = "SOUL.md" | "MEMORY.md";

export type BotTurnKickoffSource = "template" | "handoff_goal" | "handoff_no_goal" | "blank";

export interface BotTurnKickoff {
  readonly pending: boolean;
  readonly source: BotTurnKickoffSource | string | null;
  readonly templateId?: string | null | undefined;
  readonly goal?: string | null | undefined;
  /** The one-shot "just created, greet" kickoff already happened; keep first-run rules only. */
  readonly greetingDelivered?: boolean | undefined;
}

export interface BotTurnContextInput {
  readonly agent?: string | undefined;
  readonly firstRun?: boolean | undefined;
  readonly homeDirPath?: string | null | undefined;
  readonly machineId?: string | undefined;
  readonly recipientChatId?: string | undefined;
  readonly now?: number | undefined;
}

export interface BotTurnContextBuildInput {
  readonly botId: string;
  readonly sessionId: string;
  readonly isFreshSession: boolean;
  readonly agent?: string | undefined;
  readonly homeDirPath?: string | null | undefined;
  readonly kickoff?: BotTurnKickoff | undefined;
  readonly machineId?: string | undefined;
  readonly recipientChatId?: string | undefined;
  readonly now?: number | undefined;
}

export interface BotTurnContextBuildResult {
  readonly text: string | null;
  readonly preamble: string;
  readonly changeNote: string | null;
  readonly freshSession: boolean;
  readonly compacted: boolean;
  readonly kickoffIncluded: boolean;
  readonly changedPaths: ReadonlyArray<BotTurnFileChange>;
  readonly dynamicSections: ReadonlyArray<BotTurnContextSectionId>;
  /** The session baseline to commit once the provider accepted the turn. */
  readonly tracker: BotTurnContextTracker;
}

export interface BotTurnContextTracker {
  readonly sessionId: string;
  readonly botId: string;
  readonly machineId: string;
  readonly soulDigest: string;
  readonly memoryDigest: string;
  readonly rulesDigest: string;
  readonly compactionGen: number;
  readonly firstRunActive: boolean;
  readonly dynamicKeys: BotTurnContextSectionKeys;
}

export interface BotTurnContext {
  readonly botId: string;
  readonly sessionId: string;
  readonly preamble: string;
  readonly soul: string | null;
  readonly memory: string | null;
  readonly soulDigest: string;
  readonly memoryDigest: string;
  readonly rulesDigest: string;
  readonly changedPaths: ReadonlyArray<BotTurnFileChange>;
  readonly changeNote: string | null;
  readonly firstRunActive: boolean;
  readonly compactionGen: number;
  readonly dynamicSections: ReadonlyArray<BotTurnContextSectionId>;
}

export interface BotTurnContextServiceOptions {
  readonly reader?: BotTurnContextReader | undefined;
  readonly queryTimeoutMs?: number | undefined;
}

export class BotTurnContextService extends Context.Service<
  BotTurnContextService,
  {
    readonly prepareTurnContext: (
      botId: string,
      sessionId: string,
      input?: BotTurnContextInput,
    ) => Effect.Effect<
      BotTurnContext,
      BotRepository.BotRepositoryError,
      BotRepository.BotRepository
    >;
    readonly buildTurnContext: (
      input: BotTurnContextBuildInput,
    ) => Effect.Effect<BotTurnContextBuildResult, BotRepository.BotRepositoryError>;
    readonly commitTurnContext: (tracker: BotTurnContextTracker) => Effect.Effect<void>;
    readonly markFirstRunCompleted: (sessionId: string) => Effect.Effect<void>;
    readonly markCompacted: (sessionId: string) => Effect.Effect<void>;
  }
>()("t3/bots/runtime/BotTurnContextService") {}

const digest = (value: string | null): string =>
  NodeCrypto.createHash("sha256")
    .update(value === null ? "\u0000null" : `v:${value}`)
    .digest("hex");

const EMPTY_COMPACTED_DIGEST = "";
const TRACKER_LIMIT = 256;

const scopeKey = (botId: string, sessionId: string, machineId: string): string =>
  JSON.stringify([botId, machineId, sessionId]);

const machineOf = (input: { readonly machineId?: string | undefined }): string => {
  const machineId = input.machineId?.trim();
  return machineId === undefined || machineId.length === 0 ? "local" : machineId;
};

const buildChangeNote = (
  changedPaths: ReadonlyArray<BotTurnFileChange>,
  compacted: boolean,
): string | null => {
  const notes: string[] = [];
  if (compacted) {
    notes.push(
      "[Chaos: the conversation was compacted. The instructions and current home files are repeated below; treat this preamble as current.]",
    );
  }
  if (changedPaths.length > 0) {
    notes.push(
      `[Chaos: home files changed since your last turn: ${changedPaths.join(", ")}. The preamble below is current; re-read the changed files before acting.]`,
    );
  }
  return notes.length === 0 ? null : notes.join("\n\n");
};

const composeChangeNote = (
  homeNote: string | null,
  dynamicChange: string | null,
): string | null => {
  const parts = [homeNote, dynamicChange].filter(
    (part): part is string => part !== null && part.trim().length > 0,
  );
  return parts.length === 0 ? null : parts.join("\n\n");
};

const changedHomeContent = (
  changedPaths: ReadonlyArray<BotTurnFileChange>,
  soul: string | null,
  memory: string | null,
): string =>
  [
    changedPaths.includes("SOUL.md") ? `## SOUL.md\n\n${soul?.trim() || "(empty)"}` : null,
    changedPaths.includes("MEMORY.md") ? `## MEMORY.md\n\n${quotedBotMemory(memory)}` : null,
  ]
    .filter((part): part is string => part !== null)
    .join("\n\n");

export const buildBotKickoffText = (kickoff: BotTurnKickoff): string => {
  const goal = kickoff.goal?.trim() ?? "";
  switch (kickoff.source) {
    case "template": {
      const template = kickoff.templateId ? botTemplate(kickoff.templateId) : null;
      return template === null ? BOT_CREATED_KICKOFF : botTemplateKickoff(template);
    }
    case "handoff_goal":
      return goal.length === 0
        ? `${BOT_CREATED_KICKOFF} Your owner handed you this work; ask one short question about what to start on.`
        : `${BOT_CREATED_KICKOFF} Your owner handed you this work. Goal: ${goal}. Continue from the handoff and report the outcome in this chat.`;
    case "handoff_no_goal":
      return `${BOT_CREATED_KICKOFF} Your owner handed you a workspace without a goal; ask one short question about what to start on.`;
    default:
      return BOT_CREATED_KICKOFF;
  }
};

const evaluateDynamicSections = (
  sections: BotTurnContextSections,
  previousKeys: BotTurnContextSectionKeys | undefined,
  fresh: boolean,
): {
  readonly initial: ReadonlyArray<BotTurnContextSection>;
  readonly changed: ReadonlyArray<BotTurnContextSection>;
  readonly nextKeys: BotTurnContextSectionKeys;
  readonly deliveredIds: ReadonlyArray<BotTurnContextSectionId>;
} => {
  const nextKeys: Record<BotTurnContextSectionId, string | null> = {
    ...emptyBotTurnContextSectionKeys(),
  };
  const initial: BotTurnContextSection[] = [];
  const changed: BotTurnContextSection[] = [];
  for (const id of BOT_TURN_CONTEXT_SECTION_IDS) {
    const section = sections[id];
    const previous = previousKeys?.[id] ?? null;
    if (section === null) {
      nextKeys[id] = fresh ? null : previous;
      continue;
    }
    nextKeys[id] = section.key;
    if (fresh) {
      initial.push(section);
    } else if (previous !== section.key) {
      changed.push(section);
    }
  }
  return {
    initial,
    changed,
    nextKeys,
    deliveredIds: [...initial, ...changed].map((section) => section.id),
  };
};

const make = Effect.fn("BotTurnContextService.make")(function* (
  options: BotTurnContextServiceOptions = {},
) {
  const repository = yield* BotRepository.BotRepository;
  const reader = options.reader ?? makeBotTurnContextReader({ repository });
  const queryTimeoutMs = options.queryTimeoutMs ?? BOT_TURN_CONTEXT_LIMITS.queryTimeoutMs;
  const trackers = new Map<string, BotTurnContextTracker>();

  const setTracker = (key: string, tracker: BotTurnContextTracker): void => {
    trackers.delete(key);
    trackers.set(key, tracker);
    while (trackers.size > TRACKER_LIMIT) {
      const oldest = trackers.keys().next().value;
      if (oldest === undefined) break;
      trackers.delete(oldest);
    }
  };

  const readForgottenState = Effect.fn("BotTurnContextService.readForgottenState")(function* (
    botId: string,
  ) {
    const database = yield* Effect.serviceOption(BotPersistence.BotDatabase);
    if (Option.isSome(database)) {
      return yield* database.value
        .transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            BotMemoryState.readBotMemoryState(sql, botId),
          ),
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new BotRepository.BotRepositoryStorageError({
                operation: "loadTurnContext",
                cause,
              }),
          ),
        );
    }
    const stateFile = yield* repository.readHomeFile(botId, BotMemoryState.BOT_MEMORY_STATE_PATH);
    if (stateFile.content === null) return BotMemoryState.emptyBotMemoryState();
    return (
      BotMemoryState.decodeBotMemoryState(stateFile.content) ?? BotMemoryState.emptyBotMemoryState()
    );
  });

  const filterHomeContent = (
    content: string | null,
    forgotten: BotMemoryState.BotMemoryState["forgotten"],
  ) => (content === null ? null : filterForgottenLines(content, forgotten).content);

  const loadContext = Effect.fn("BotTurnContextService.loadContext")(function* (botId: string) {
    const bot = yield* repository.getBot(botId);
    const memoryState = yield* readForgottenState(botId);
    const soulFile = yield* repository.readHomeFile(botId, BOT_TURN_SOUL_PATH);
    const memoryFile = yield* repository.readHomeFile(botId, BOT_TURN_MEMORY_PATH);
    return {
      bot,
      soul: filterHomeContent(soulFile.content, memoryState.forgotten),
      memory: filterHomeContent(memoryFile.content, memoryState.forgotten),
    };
  });

  const queryWithTimeout = <A, I>(
    method: ((input: I) => Effect.Effect<A, BotTurnContextReaderError>) | undefined,
    input: I,
  ): Effect.Effect<A | null> => {
    if (method === undefined) return Effect.succeed(null);
    return Effect.suspend(() => method(input)).pipe(
      Effect.timeoutOption(Duration.millis(queryTimeoutMs)),
      Effect.map(Option.getOrNull),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.succeed(null),
      ),
    );
  };

  const loadDynamicSections = Effect.fn("BotTurnContextService.loadDynamicSections")(function* (
    botId: string,
    sessionId: string,
    now: number,
    recipientChatId?: string | undefined,
  ) {
    const [items, workers, recentChats, chatApps, skills] = yield* Effect.all(
      [
        queryWithTimeout(reader.readItems, { botId }),
        queryWithTimeout(reader.readWorkers, { botId }),
        queryWithTimeout(reader.readRecentChats, {
          botId,
          sessionId,
          ...(recipientChatId === undefined ? {} : { recipientChatId }),
          now,
        }),
        queryWithTimeout(reader.readChatApps, { botId }),
        queryWithTimeout(reader.readSkills, { botId }),
      ],
      { concurrency: "unbounded" },
    );
    return {
      activeItems: items === null ? null : buildActiveItemsSection(items),
      activeWorkers: workers === null ? null : buildActiveWorkersSection(workers),
      recentChats:
        recentChats === null
          ? null
          : buildRecentChatsSection(recentChats, recipientChatId ?? sessionId, now),
      chatApps: chatApps === null ? null : buildChatAppsSection(chatApps),
      skills: skills === null ? null : buildSkillsSection(skills),
    } satisfies BotTurnContextSections;
  });

  const prepareTurnContext: BotTurnContextService["Service"]["prepareTurnContext"] = Effect.fn(
    "BotTurnContextService.prepareTurnContext",
  )(function* (botId, sessionId, input = {}) {
    const machineId = machineOf(input);
    const now = input.now ?? (yield* Clock.currentTimeMillis);
    const { bot, soul, memory } = yield* loadContext(botId);
    const dynamicSections = yield* loadDynamicSections(
      botId,
      sessionId,
      now,
      input.recipientChatId,
    );
    const soulDigest = digest(soul);
    const memoryDigest = digest(memory);
    const rulesDigest = digest(botRulesBlock(input.agent));

    const key = scopeKey(botId, sessionId, machineId);
    const existing = trackers.get(key);
    const compacted =
      existing !== undefined &&
      existing.compactionGen > 0 &&
      existing.soulDigest === EMPTY_COMPACTED_DIGEST &&
      existing.memoryDigest === EMPTY_COMPACTED_DIGEST;

    const changedPaths: BotTurnFileChange[] = [];
    if (existing === undefined) {
      // First turn in this session: the full preamble is the baseline, so there is no diff yet.
    } else if (compacted) {
      changedPaths.push(BOT_TURN_SOUL_PATH, BOT_TURN_MEMORY_PATH);
    } else {
      if (existing.soulDigest !== soulDigest) changedPaths.push(BOT_TURN_SOUL_PATH);
      if (existing.memoryDigest !== memoryDigest) changedPaths.push(BOT_TURN_MEMORY_PATH);
    }

    const freshContext = existing === undefined || compacted;
    const dynamic = evaluateDynamicSections(dynamicSections, existing?.dynamicKeys, freshContext);
    const firstRunActive = input.firstRun ?? existing?.firstRunActive ?? true;
    const rulesBlock = botRulesBlock(input.agent);
    const basePreamble = buildBotPreamble(
      {
        name: bot.name,
        agent: input.agent,
        soul,
        memory,
        firstRun: firstRunActive,
        homeDirPath: input.homeDirPath,
      },
      rulesBlock,
    );
    const snapshotText = freshContext ? renderBotTurnContextSnapshot(dynamic.initial) : null;
    const preamble = snapshotText === null ? basePreamble : `${basePreamble}\n\n${snapshotText}`;
    const homeChangeNote = buildChangeNote(changedPaths, compacted);
    const dynamicChangeText = freshContext ? null : renderBotTurnContextChange(dynamic.changed);
    const changeNote = composeChangeNote(homeChangeNote, dynamicChangeText);
    const compactionGen = existing?.compactionGen ?? 0;

    setTracker(key, {
      sessionId,
      botId,
      machineId,
      soulDigest,
      memoryDigest,
      rulesDigest,
      compactionGen,
      firstRunActive,
      dynamicKeys: dynamic.nextKeys,
    });

    return {
      botId,
      sessionId,
      preamble,
      soul,
      memory,
      soulDigest,
      memoryDigest,
      rulesDigest,
      changedPaths,
      changeNote,
      firstRunActive,
      compactionGen,
      dynamicSections: dynamic.deliveredIds,
    } satisfies BotTurnContext;
  });

  const buildTurnContext: BotTurnContextService["Service"]["buildTurnContext"] = Effect.fn(
    "BotTurnContextService.buildTurnContext",
  )(function* (input) {
    const machineId = machineOf(input);
    const now = input.now ?? (yield* Clock.currentTimeMillis);
    const { bot, soul, memory } = yield* loadContext(input.botId);
    const dynamicSections = yield* loadDynamicSections(
      input.botId,
      input.sessionId,
      now,
      input.recipientChatId,
    );
    const soulDigest = digest(soul);
    const memoryDigest = digest(memory);
    const rulesDigest = digest(botRulesBlock(input.agent));

    const key = scopeKey(input.botId, input.sessionId, machineId);
    const existing = trackers.get(key);
    const compacted =
      existing !== undefined &&
      existing.compactionGen > 0 &&
      existing.soulDigest === EMPTY_COMPACTED_DIGEST &&
      existing.memoryDigest === EMPTY_COMPACTED_DIGEST;
    // An unknown session after a restart gets the full identity again rather than a bare turn.
    const freshSession = input.isFreshSession || existing === undefined || compacted;

    const changedPaths: BotTurnFileChange[] = [];
    if (existing === undefined || compacted) {
      // The full preamble is the baseline; a compacted turn repeats it below.
    } else {
      if (existing.soulDigest !== soulDigest) changedPaths.push(BOT_TURN_SOUL_PATH);
      if (existing.memoryDigest !== memoryDigest) changedPaths.push(BOT_TURN_MEMORY_PATH);
    }

    const dynamic = evaluateDynamicSections(dynamicSections, existing?.dynamicKeys, freshSession);
    const firstRunPending = input.kickoff?.pending === true;
    const kickoffPending = firstRunPending && input.kickoff?.greetingDelivered !== true;
    const kickoffText = kickoffPending && input.kickoff ? buildBotKickoffText(input.kickoff) : null;
    const basePreamble = buildBotPreamble(
      {
        name: bot.name,
        agent: input.agent,
        soul,
        memory,
        firstRun: firstRunPending,
        homeDirPath: input.homeDirPath,
      },
      botRulesBlock(input.agent),
    );
    const snapshotText = freshSession ? renderBotTurnContextSnapshot(dynamic.initial) : null;
    const preambleWithSnapshot =
      snapshotText === null ? basePreamble : `${basePreamble}\n\n${snapshotText}`;
    const homeChangeNote = buildChangeNote(changedPaths, compacted);
    const dynamicChangeText = freshSession ? null : renderBotTurnContextChange(dynamic.changed);
    const changeNote = freshSession
      ? homeChangeNote
      : composeChangeNote(homeChangeNote, dynamicChangeText);
    // First-run rules ride every Home turn until the owner's first real turn completes, even
    // when the greeting already established the provider session.
    const firstRunDelta = freshSession
      ? compacted
        ? changeNote
        : null
      : firstRunPending
        ? dynamicChangeText
        : null;
    const parts =
      freshSession || firstRunPending
        ? [kickoffText, firstRunDelta, preambleWithSnapshot]
        : [kickoffText, changeNote, changedHomeContent(changedPaths, soul, memory) || null];
    const text = parts
      .filter((part): part is string => part !== null && part.trim().length > 0)
      .join("\n\n");

    const tracker: BotTurnContextTracker = {
      sessionId: input.sessionId,
      botId: input.botId,
      machineId,
      soulDigest,
      memoryDigest,
      rulesDigest,
      compactionGen: existing?.compactionGen ?? 0,
      firstRunActive: firstRunPending,
      dynamicKeys: dynamic.nextKeys,
    };

    return {
      text: text.length === 0 ? null : text,
      preamble: basePreamble,
      changeNote,
      freshSession,
      compacted,
      kickoffIncluded: kickoffText !== null,
      changedPaths,
      dynamicSections: dynamic.deliveredIds,
      tracker,
    } satisfies BotTurnContextBuildResult;
  });

  /**
   * The provider accepted the turn, so its baseline becomes the delta comparison for the next
   * one. Resolving a turn never commits: a rejected turn must repeat the same context.
   */
  const commitTurnContext: BotTurnContextService["Service"]["commitTurnContext"] = (tracker) =>
    Effect.sync(() => {
      const machineId = tracker.machineId.length > 0 ? tracker.machineId : "local";
      const key = scopeKey(tracker.botId, tracker.sessionId, machineId);
      const existing = trackers.get(key);
      if (existing !== undefined && existing.compactionGen > tracker.compactionGen) {
        setTracker(key, {
          ...tracker,
          machineId,
          soulDigest: EMPTY_COMPACTED_DIGEST,
          memoryDigest: EMPTY_COMPACTED_DIGEST,
          dynamicKeys: emptyBotTurnContextSectionKeys(),
          compactionGen: existing.compactionGen,
        });
        return;
      }
      setTracker(key, { ...tracker, machineId });
    });

  const markFirstRunCompleted: BotTurnContextService["Service"]["markFirstRunCompleted"] = (
    sessionId,
  ) =>
    Effect.sync(() => {
      for (const [key, existing] of trackers) {
        if (existing.sessionId !== sessionId) continue;
        trackers.set(key, { ...existing, firstRunActive: false });
      }
    });

  const markCompacted: BotTurnContextService["Service"]["markCompacted"] = (sessionId) =>
    Effect.sync(() => {
      for (const [key, existing] of trackers) {
        if (existing.sessionId !== sessionId) continue;
        trackers.set(key, {
          ...existing,
          soulDigest: EMPTY_COMPACTED_DIGEST,
          memoryDigest: EMPTY_COMPACTED_DIGEST,
          compactionGen: existing.compactionGen + 1,
          dynamicKeys: emptyBotTurnContextSectionKeys(),
        });
      }
    });

  return BotTurnContextService.of({
    prepareTurnContext,
    buildTurnContext,
    commitTurnContext,
    markFirstRunCompleted,
    markCompacted,
  });
});

// The default layer reads repository-backed items and recent chats. Workers, chat apps and
// skills stay unavailable until runtime wiring supplies makeBotTurnContextReader's callbacks
// through layerWithOptions; unavailable sections are omitted rather than reported as empty.
export const layerWithOptions = (
  options: BotTurnContextServiceOptions = {},
): Layer.Layer<BotTurnContextService, never, BotRepository.BotRepository> =>
  Layer.effect(BotTurnContextService, make(options));

export const layer: Layer.Layer<BotTurnContextService, never, BotRepository.BotRepository> =
  layerWithOptions();
