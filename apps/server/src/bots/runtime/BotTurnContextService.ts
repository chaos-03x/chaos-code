// oxlint-disable effecttsgo/node-builtin-import -- SHA-256 fingerprints detect SOUL.md and MEMORY.md changes between turns.
import * as NodeCrypto from "node:crypto";

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { botRulesBlock, buildBotPreamble } from "../catalog/botPreamble.ts";
import * as BotRepository from "../store/BotRepository.ts";

export const BOT_TURN_SOUL_PATH = "SOUL.md";
export const BOT_TURN_MEMORY_PATH = "MEMORY.md";

export type BotTurnFileChange = "SOUL.md" | "MEMORY.md";

export interface BotTurnContextInput {
  readonly agent?: string | undefined;
  readonly firstRun?: boolean | undefined;
}

export interface BotTurnContextTracker {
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

const make = Effect.gen(function* () {
  const repository = yield* BotRepository.BotRepository;
  const trackers = new Map<string, BotTurnContextTracker>();

  const prepareTurnContext: BotTurnContextService["Service"]["prepareTurnContext"] = Effect.fn(
    "BotTurnContextService.prepareTurnContext",
  )(function* (botId, sessionId, input = {}) {
    const bot = yield* repository.getBot(botId);
    const soulFile = yield* repository.readHomeFile(botId, BOT_TURN_SOUL_PATH);
    const memoryFile = yield* repository.readHomeFile(botId, BOT_TURN_MEMORY_PATH);
    const soul = soulFile.content;
    const memory = memoryFile.content;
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
      },
      rulesBlock,
    );
    const changeNote = buildChangeNote(changedPaths, compacted);
    const compactionGen = existing?.compactionGen ?? 0;

    trackers.set(sessionId, {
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
    markFirstRunCompleted,
    markCompacted,
  });
});

export const layer: Layer.Layer<BotTurnContextService, never, BotRepository.BotRepository> =
  Layer.effect(BotTurnContextService, make);
