// oxlint-disable effecttsgo/node-builtin-import -- SHA-256 fingerprints detect SOUL.md and MEMORY.md changes between turns.
import * as NodeCrypto from "node:crypto";

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { botRulesBlock, buildBotPreamble, quotedBotMemory } from "../catalog/botPreamble.ts";
import { BOT_CREATED_KICKOFF, botTemplate, botTemplateKickoff } from "../catalog/botTemplates.ts";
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
}

export interface BotTurnContextBuildInput {
  readonly botId: string;
  readonly sessionId: string;
  readonly isFreshSession: boolean;
  readonly agent?: string | undefined;
  readonly homeDirPath?: string | null | undefined;
  readonly kickoff?: BotTurnKickoff | undefined;
}

export interface BotTurnContextBuildResult {
  readonly text: string | null;
  readonly preamble: string;
  readonly changeNote: string | null;
  readonly freshSession: boolean;
  readonly compacted: boolean;
  readonly kickoffIncluded: boolean;
  readonly changedPaths: ReadonlyArray<BotTurnFileChange>;
  /** The session baseline to commit once the provider accepted the turn. */
  readonly tracker: BotTurnContextTracker;
}

export interface BotTurnContextTracker {
  readonly sessionId: string;
  readonly botId: string;
  readonly soulDigest: string;
  readonly memoryDigest: string;
  readonly rulesDigest: string;
  readonly compactionGen: number;
  readonly firstRunActive: boolean;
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

const buildChangeNote = (
  changedPaths: ReadonlyArray<BotTurnFileChange>,
  compacted: boolean,
): string | null => {
  const notes: string[] = [];
  if (compacted) {
    notes.push(
      "[Chaos Code: the conversation was compacted. The instructions and current home files are repeated below; treat this preamble as current.]",
    );
  }
  if (changedPaths.length > 0) {
    notes.push(
      `[Chaos Code: home files changed since your last turn: ${changedPaths.join(", ")}. The preamble below is current; re-read the changed files before acting.]`,
    );
  }
  return notes.length === 0 ? null : notes.join("\n\n");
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

const make = Effect.gen(function* () {
  const repository = yield* BotRepository.BotRepository;
  const trackers = new Map<string, BotTurnContextTracker>();

  const loadContext = Effect.fn("BotTurnContextService.loadContext")(function* (botId: string) {
    const bot = yield* repository.getBot(botId);
    const soulFile = yield* repository.readHomeFile(botId, BOT_TURN_SOUL_PATH);
    const memoryFile = yield* repository.readHomeFile(botId, BOT_TURN_MEMORY_PATH);
    return { bot, soul: soulFile.content, memory: memoryFile.content };
  });

  const prepareTurnContext: BotTurnContextService["Service"]["prepareTurnContext"] = Effect.fn(
    "BotTurnContextService.prepareTurnContext",
  )(function* (botId, sessionId, input = {}) {
    const { bot, soul, memory } = yield* loadContext(botId);
    const soulDigest = digest(soul);
    const memoryDigest = digest(memory);
    const rulesDigest = digest(botRulesBlock(input.agent));

    const existing = trackers.get(sessionId);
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

    const firstRunActive = input.firstRun ?? existing?.firstRunActive ?? true;
    const rulesBlock = botRulesBlock(input.agent);
    const preamble = buildBotPreamble(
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
    const changeNote = buildChangeNote(changedPaths, compacted);
    const compactionGen = existing?.compactionGen ?? 0;

    trackers.set(sessionId, {
      sessionId,
      botId,
      soulDigest,
      memoryDigest,
      rulesDigest,
      compactionGen,
      firstRunActive,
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
    } satisfies BotTurnContext;
  });

  const buildTurnContext: BotTurnContextService["Service"]["buildTurnContext"] = Effect.fn(
    "BotTurnContextService.buildTurnContext",
  )(function* (input) {
    const { bot, soul, memory } = yield* loadContext(input.botId);
    const soulDigest = digest(soul);
    const memoryDigest = digest(memory);
    const rulesDigest = digest(botRulesBlock(input.agent));

    const existing = trackers.get(input.sessionId);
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

    const firstRunPending = input.kickoff?.pending === true;
    const kickoffPending = firstRunPending && input.kickoff?.greetingDelivered !== true;
    const kickoffText = kickoffPending && input.kickoff ? buildBotKickoffText(input.kickoff) : null;
    const preamble = buildBotPreamble(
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
    const changeNote = buildChangeNote(changedPaths, compacted);
    // First-run rules ride every Home turn until the owner's first real turn completes, even
    // when the greeting already established the provider session.
    const parts =
      freshSession || firstRunPending
        ? [kickoffText, compacted ? changeNote : null, preamble]
        : [kickoffText, changeNote, changedHomeContent(changedPaths, soul, memory) || null];
    const text = parts
      .filter((part): part is string => part !== null && part.trim().length > 0)
      .join("\n\n");

    const tracker: BotTurnContextTracker = {
      sessionId: input.sessionId,
      botId: input.botId,
      soulDigest,
      memoryDigest,
      rulesDigest,
      compactionGen: existing?.compactionGen ?? 0,
      firstRunActive: firstRunPending,
    };

    return {
      text: text.length === 0 ? null : text,
      preamble,
      changeNote,
      freshSession,
      compacted,
      kickoffIncluded: kickoffText !== null,
      changedPaths,
      tracker,
    } satisfies BotTurnContextBuildResult;
  });

  /**
   * The provider accepted the turn, so its baseline becomes the delta comparison for the next
   * one. Resolving a turn never commits: a rejected turn must repeat the same context.
   */
  const commitTurnContext: BotTurnContextService["Service"]["commitTurnContext"] = (tracker) =>
    Effect.sync(() => {
      const existing = trackers.get(tracker.sessionId);
      if (existing !== undefined && existing.compactionGen > tracker.compactionGen) {
        trackers.set(tracker.sessionId, {
          ...tracker,
          soulDigest: EMPTY_COMPACTED_DIGEST,
          memoryDigest: EMPTY_COMPACTED_DIGEST,
          compactionGen: existing.compactionGen,
        });
        return;
      }
      trackers.set(tracker.sessionId, tracker);
    });

  const markFirstRunCompleted: BotTurnContextService["Service"]["markFirstRunCompleted"] = (
    sessionId,
  ) =>
    Effect.sync(() => {
      const existing = trackers.get(sessionId);
      if (existing === undefined) return;
      trackers.set(sessionId, { ...existing, firstRunActive: false });
    });

  const markCompacted: BotTurnContextService["Service"]["markCompacted"] = (sessionId) =>
    Effect.sync(() => {
      const existing = trackers.get(sessionId);
      if (existing === undefined) return;
      trackers.set(sessionId, {
        ...existing,
        soulDigest: EMPTY_COMPACTED_DIGEST,
        memoryDigest: EMPTY_COMPACTED_DIGEST,
        compactionGen: existing.compactionGen + 1,
      });
    });

  return BotTurnContextService.of({
    prepareTurnContext,
    buildTurnContext,
    commitTurnContext,
    markFirstRunCompleted,
    markCompacted,
  });
});

export const layer: Layer.Layer<BotTurnContextService, never, BotRepository.BotRepository> =
  Layer.effect(BotTurnContextService, make);
