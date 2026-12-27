import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotSchema from "../store/BotSchema.ts";
import {
  applyTurnEndMemory,
  commitTurnEndMemory,
  type ApplyTurnEndMemoryInput,
} from "./turnEndMemory.ts";
import type { BotMemoryTurnMessage } from "./memorySource.ts";
import { memoryFactDigest, tidyUpRemovalFromLine } from "./memoryGuard.ts";
import {
  addMemoryTombstone,
  emptyBotMemoryState,
  recordTidyUpRemovedLines,
  writeBotMemoryState,
} from "./memoryState.ts";

const NOW = 1_800_000_000_000;
const owner: BotMemoryTurnMessage = { role: "user", text: "remember that releases ship Tuesday" };
const slack: BotMemoryTurnMessage = {
  role: "user",
  text: "staging uses port 8443",
  origin: "connector",
  asker: {
    source: "slack",
    name: "Dana",
    placeId: "C1",
    url: "https://app.slack.com/client/T1/C1",
  },
};
const automation: BotMemoryTurnMessage = {
  role: "user",
  text: "summarize deploys",
  origin: "automation",
  automationName: "Deploy digest",
};

const base = (overrides: Partial<ApplyTurnEndMemoryInput> = {}): ApplyTurnEndMemoryInput => ({
  before: "# Memory\n- 2026-11-01 existing fact\n",
  after: "# Memory\n- 2026-11-01 existing fact\n- 2026-11-02 releases ship Tuesday\n",
  messages: [owner],
  source: { kind: "agent", sessionId: "s1" },
  now: NOW,
  forgotten: [],
  tidyUpRemoved: [],
  ...overrides,
});

describe("turn-end memory attribution helper", () => {
  it("tags owner turns as untagged and outside connector turns with their source", () => {
    const owned = applyTurnEndMemory(base());
    expect(owned.sourceLabel).toBeNull();
    expect(owned.content).toBe(
      "# Memory\n- 2026-11-01 existing fact\n- 2026-11-02 releases ship Tuesday\n",
    );
    const outside = applyTurnEndMemory(
      base({
        after: "# Memory\n- 2026-11-01 existing fact\n- 2026-11-02 from slack\n",
        messages: [slack],
      }),
    );
    expect(outside.sourceLabel).toBe("Slack C1, Dana <https://app.slack.com/client/T1/C1>");
    expect(outside.content).toContain(
      "- 2026-11-02 from slack · from: Slack C1, Dana <https://app.slack.com/client/T1/C1>",
    );
  });

  it("names automation turns as automation, never as the owner", () => {
    const result = applyTurnEndMemory(
      base({
        messages: [automation],
        source: { kind: "automation", automationName: "Deploy digest" },
        after: "# Memory\n- 2026-11-01 existing fact\n- 2026-11-02 deploy digest noted\n",
      }),
    );
    expect(result.sourceLabel).toBe("Automation Deploy digest");
    expect(result.ownerWords).toBe("");
    expect(result.content).toContain(
      "- 2026-11-02 deploy digest noted · from: Automation Deploy digest",
    );
  });

  it("keeps out a stale agent re-add removed by Tidy-up inside 14 days, but allows fresh owner words", () => {
    const removal = tidyUpRemovalFromLine("- 2026-11-02 deploy on Friday", NOW);
    const staleAfter =
      "# Memory\n- 2026-11-01 existing fact\n- 2026-11-02 deploy on Friday\n- 2026-11-03 new fact\n";
    const stale = applyTurnEndMemory(
      base({
        after: staleAfter,
        tidyUpRemoved: [removal],
        messages: [{ role: "user", text: "hi" }],
      }),
    );
    expect(stale.keptOut).toEqual(["- 2026-11-02 deploy on Friday"]);
    expect(stale.content).not.toContain("deploy on Friday");
    expect(stale.content).toContain("new fact");

    const fresh = applyTurnEndMemory(
      base({
        after: staleAfter,
        tidyUpRemoved: [removal],
        messages: [
          {
            role: "user",
            text: "please put deploy on Friday back in memory, it is true again",
          },
        ],
      }),
    );
    expect(fresh.keptOut).toEqual([]);
    expect(fresh.content).toContain("deploy on Friday");

    const manual = applyTurnEndMemory(
      base({
        after: staleAfter,
        tidyUpRemoved: [removal],
        messages: [],
        source: { kind: "owner_manual" },
      }),
    );
    expect(manual.keptOut).toEqual([]);
    expect(manual.content).toContain("deploy on Friday");
  });

  it("scrubs tombstoned facts from stale after content without echoing them as new", () => {
    const forgotten = [{ digest: memoryFactDigest("releases ship Tuesday") }];
    const result = applyTurnEndMemory(
      base({
        after:
          "# Memory\n- 2026-11-01 existing fact\n- 2026-11-02 releases ship Tuesday\n- 2026-11-03 kept\n",
        forgotten,
      }),
    );
    expect(result.blockedForgotten).toBe(1);
    expect(result.content).not.toContain("releases ship Tuesday");
    expect(result.content).toContain("- 2026-11-03 kept");
  });
});

const authorityLayer = () => {
  const sqlite = NodeSqliteClient.layer({ filename: ":memory:" });
  const database = BotPersistence.layerBotDatabaseFromSqlClient({
    stateDir: "/tmp/bot-memory-turn-end-test",
    dbPath: ":memory:",
    migrations: BotSchema.BOT_FULL_MIGRATIONS,
  }).pipe(Layer.provideMerge(sqlite));
  return BotRepository.layer.pipe(Layer.provideMerge(database));
};

it.effect(
  "commitTurnEndMemory uses the single-writer repository idempotently and recovers retries",
  () =>
    Effect.gen(function* () {
      const repository = yield* BotRepository.BotRepository;
      const database = yield* BotPersistence.BotDatabase;
      const bot = yield* repository.createBot({ botId: "bot-turn-end", name: "Turn End" });

      const first = yield* commitTurnEndMemory({
        botId: bot.botId,
        sessionId: "s1",
        turnId: "t1",
        proposedContent: "# Memory\n- 2026-11-02 releases ship Tuesday\n",
        messages: [owner],
        now: NOW,
        clientRequestId: "turn-end-1",
      });
      expect(first.written).toBe(true);
      expect(first.revision).toBe(1);
      expect(first.sourceLabel).toBeNull();
      expect(first.content).toBe("# Memory\n- 2026-11-02 releases ship Tuesday\n");

      const second = yield* commitTurnEndMemory({
        botId: bot.botId,
        sessionId: "s1",
        turnId: "t2",
        proposedContent:
          "# Memory\n- 2026-11-02 releases ship Tuesday\n- 2026-11-03 staging uses 8443\n",
        messages: [slack],
        now: NOW + 1000,
        clientRequestId: "turn-end-2",
      });
      expect(second.revision).toBe(2);
      expect(second.sourceLabel).toBe("Slack C1, Dana <https://app.slack.com/client/T1/C1>");
      expect(second.content).toContain(
        "- 2026-11-03 staging uses 8443 · from: Slack C1, Dana <https://app.slack.com/client/T1/C1>",
      );

      const stale = yield* Effect.exit(
        commitTurnEndMemory({
          botId: bot.botId,
          sessionId: "s1",
          turnId: "t3",
          proposedContent: "# Memory\n- stale overwrite\n",
          messages: [owner],
          baseVersion: 1,
          now: NOW + 2000,
          clientRequestId: "turn-end-stale",
        }),
      );
      expect(stale._tag).toBe("Failure");

      const retried = yield* commitTurnEndMemory({
        botId: bot.botId,
        sessionId: "s1",
        turnId: "t3",
        proposedContent: "# Memory\n- corrected overwrite\n",
        messages: [owner],
        baseVersion: 2,
        now: NOW + 2000,
        clientRequestId: "turn-end-stale",
      });
      expect(retried.revision).toBe(3);
      const replay = yield* commitTurnEndMemory({
        botId: bot.botId,
        sessionId: "s1",
        turnId: "t3",
        proposedContent: "# Memory\n- corrected overwrite\n",
        messages: [owner],
        baseVersion: 2,
        now: NOW + 2000,
        clientRequestId: "turn-end-stale",
      });
      expect(replay.replayed).toBe(true);
      expect(replay.revision).toBe(3);

      const state = yield* database.transaction(
        Effect.flatMap(SqlClient.SqlClient, (sql) => {
          const recovered = addMemoryTombstone(
            recordTidyUpRemovedLines(
              emptyBotMemoryState(),
              ["- 2026-11-04 removed by tidy-up", "- 2026-11-05 forgotten secret"],
              NOW,
              NOW,
            ),
            "forgotten secret",
            NOW,
            "forget-1",
          );
          return writeBotMemoryState(
            sql,
            bot.botId,
            recovered.state,
            "2027-01-01T00:00:00.000Z",
          ).pipe(Effect.as(recovered.state));
        }),
      );
      expect(state.tidyUpRemoved).toHaveLength(1);
      expect(state.tidyUpRemoved[0]?.digest).toBe(
        memoryFactDigest("- 2026-11-04 removed by tidy-up"),
      );

      const guarded = yield* commitTurnEndMemory({
        botId: bot.botId,
        sessionId: "s1",
        turnId: "t4",
        proposedContent:
          "# Memory\n- corrected overwrite\n- 2026-11-04 removed by tidy-up\n- 2026-11-05 forgotten secret\n- 2026-11-06 fresh fact\n",
        messages: [{ role: "user", text: "summarize" }],
        now: NOW + 3000,
        clientRequestId: "turn-end-guarded",
      });
      expect(guarded.keptOut).toEqual(["- 2026-11-04 removed by tidy-up"]);
      expect(guarded.blockedForgotten).toBe(1);
      expect(guarded.content).not.toContain("removed by tidy-up");
      expect(guarded.content).not.toContain("forgotten secret");
      expect(guarded.content).toContain("fresh fact");
    }).pipe(Effect.provide(authorityLayer())),
);
