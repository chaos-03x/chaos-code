import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { ConnectorAccountRecord } from "../connectors/LocalConnectorHostService.ts";
import type { WorkerWithControl } from "../handoff/BotHandoffService.ts";
import type * as BotRepository from "../store/BotRepository.ts";
import type {
  BotTurnContextChat,
  BotTurnContextChatApp,
  BotTurnContextItem,
  BotTurnContextItemStatus,
  BotTurnContextSkill,
  BotTurnContextWorker,
} from "./BotTurnContextSnapshot.ts";

export class BotTurnContextReaderError extends Schema.TaggedError<BotTurnContextReaderError>()(
  "BotTurnContextReaderError",
  {
    operation: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Bot turn context reader ${this.operation} failed.`;
  }
}

export interface BotTurnContextReader {
  readonly readItems?: (input: {
    readonly botId: string;
  }) => Effect.Effect<ReadonlyArray<BotTurnContextItem>, BotTurnContextReaderError>;
  readonly readWorkers?: (input: {
    readonly botId: string;
  }) => Effect.Effect<ReadonlyArray<BotTurnContextWorker>, BotTurnContextReaderError>;
  readonly readRecentChats?: (input: {
    readonly botId: string;
    readonly sessionId: string;
    /** The chat receiving this turn; it must never appear as one of the bot's other chats. */
    readonly recipientChatId?: string | undefined;
    readonly now: number;
  }) => Effect.Effect<ReadonlyArray<BotTurnContextChat>, BotTurnContextReaderError>;
  readonly readChatApps?: (input: {
    readonly botId: string;
  }) => Effect.Effect<ReadonlyArray<BotTurnContextChatApp>, BotTurnContextReaderError>;
  readonly readSkills?: (input: {
    readonly botId: string;
  }) => Effect.Effect<ReadonlyArray<BotTurnContextSkill | string>, BotTurnContextReaderError>;
}

export interface BotTurnContextReaderSources<E = never> {
  readonly repository: Pick<BotRepository.BotRepository["Service"], "listItems" | "listChats">;
  readonly listWorkers?: (botId: string) => Effect.Effect<ReadonlyArray<WorkerWithControl>, E>;
  readonly listChatAccounts?: (
    botId: string,
  ) => Effect.Effect<ReadonlyArray<ConnectorAccountRecord>, E>;
  readonly listSkills?: (
    botId: string,
  ) => Effect.Effect<ReadonlyArray<BotTurnContextSkill | string>, E>;
}

const activeItemStatus = (status: BotRepository.ItemStatus): BotTurnContextItemStatus | null => {
  switch (status) {
    case "planned":
    case "working":
    case "waiting":
    case "needs_you":
      return status;
    default:
      return null;
  }
};

export const makeBotTurnContextReader = <E>(
  sources: BotTurnContextReaderSources<E>,
): BotTurnContextReader => {
  const readItems: NonNullable<BotTurnContextReader["readItems"]> = Effect.fn(
    "BotTurnContextReader.readItems",
  )(function* ({ botId }) {
    const items = yield* sources.repository
      .listItems(botId)
      .pipe(
        Effect.mapError(
          (cause) => new BotTurnContextReaderError({ operation: "readItems", cause }),
        ),
      );
    return items.flatMap((item) => {
      const status = activeItemStatus(item.status);
      return status === null ? [] : [{ number: item.number, title: item.title, status }];
    });
  });

  const readRecentChats: NonNullable<BotTurnContextReader["readRecentChats"]> = Effect.fn(
    "BotTurnContextReader.readRecentChats",
  )(function* ({ botId, sessionId, recipientChatId }) {
    const chats = yield* sources.repository
      .listChats(botId)
      .pipe(
        Effect.mapError(
          (cause) => new BotTurnContextReaderError({ operation: "readRecentChats", cause }),
        ),
      );
    return chats.flatMap((chat) => {
      const metadataSessionId = chat.metadata["sessionId"];
      if (
        chat.chatId === sessionId ||
        (recipientChatId !== undefined && chat.chatId === recipientChatId) ||
        (typeof metadataSessionId === "string" &&
          (metadataSessionId === sessionId || metadataSessionId === recipientChatId)) ||
        chat.kind === "automation" ||
        chat.metadata["hidden"] === true ||
        chat.metadata["proactiveKind"] !== undefined
      ) {
        return [];
      }
      return [
        {
          chatId: chat.chatId,
          kind: chat.kind,
          title: chat.title,
          status: chat.status,
          updatedAt: chat.updatedAt,
        },
      ];
    });
  });

  const { listWorkers, listChatAccounts, listSkills } = sources;

  const readWorkers =
    listWorkers === undefined
      ? undefined
      : Effect.fn("BotTurnContextReader.readWorkers")(function* ({
          botId,
        }: {
          readonly botId: string;
        }) {
          const workers = yield* listWorkers(botId).pipe(
            Effect.mapError(
              (cause) => new BotTurnContextReaderError({ operation: "readWorkers", cause }),
            ),
          );
          return workers.flatMap((worker) => {
            if (worker.control.state === "user_owned" || worker.dispatchStatus === "failed") {
              return [];
            }
            const state =
              worker.control.state === "user_taken_over"
                ? "taken over by user"
                : worker.dispatchStatus === "launched"
                  ? "working"
                  : worker.dispatchStatus === "planned"
                    ? "planned"
                    : worker.dispatchStatus === "blocked"
                      ? "blocked"
                      : worker.dispatchStatus === "unknown_outcome"
                        ? "state unknown"
                        : "working";
            return [{ workerId: worker.workerId, itemId: worker.itemId, state }];
          });
        });

  const readChatApps =
    listChatAccounts === undefined
      ? undefined
      : Effect.fn("BotTurnContextReader.readChatApps")(function* ({
          botId,
        }: {
          readonly botId: string;
        }) {
          const accounts = yield* listChatAccounts(botId).pipe(
            Effect.mapError(
              (cause) => new BotTurnContextReaderError({ operation: "readChatApps", cause }),
            ),
          );
          return accounts.flatMap((account) =>
            account.status === "paired"
              ? [{ platform: account.platform, name: account.displayName, status: account.status }]
              : [],
          );
        });

  const readSkills =
    listSkills === undefined
      ? undefined
      : Effect.fn("BotTurnContextReader.readSkills")(function* ({
          botId,
        }: {
          readonly botId: string;
        }) {
          return yield* listSkills(botId).pipe(
            Effect.mapError(
              (cause) => new BotTurnContextReaderError({ operation: "readSkills", cause }),
            ),
          );
        });

  return {
    readItems,
    readRecentChats,
    ...(readWorkers === undefined ? {} : { readWorkers }),
    ...(readChatApps === undefined ? {} : { readChatApps }),
    ...(readSkills === undefined ? {} : { readSkills }),
  };
};
