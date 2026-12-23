// oxlint-disable effecttsgo/node-builtin-import -- the two-process experiment spawns a real executor, probes its port, and hashes attachment bytes.
import * as NodeBuffer from "node:buffer";
import * as NodeChildProcess from "node:child_process";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Options from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotSchema from "../store/BotSchema.ts";
import { sha256Hex } from "../sync/BotHomeSnapshot.ts";
import * as Mirror from "./BotChatHistoryMirror.ts";

const BOT_ID = "bot-cross-machine-1";
const EXECUTOR_ENV = "env-E";
const EXECUTOR_THREAD = "thread-E-1";
const FIXED_TIMESTAMP = "2026-01-02T03:04:05.000Z";

const PROMPT_TEXT = "Remember cross-machine code ALPHA-77";
const REPLY_TEXT = "Saved ALPHA-77 so the host can recall it.";
const TOOL_TEXT = "grep -n ALPHA-77 memory/notes.md -> 1: ALPHA-77";
const INTERRUPTED_TEXT = "Writing that down no";
const SPEC_NOTE_TEXT = "spec-note ALPHA-77\r\nkept byte for byte on H\n";

class ExecutorProcessError extends Schema.TaggedError<ExecutorProcessError>()(
  "ExecutorProcessError",
  {
    reason: Schema.String,
  },
) {
  override get message(): string {
    return `Executor process failed: ${this.reason}`;
  }
}

interface CrossMachineEnv {
  readonly root: string;
  readonly hostStateDir: string;
  readonly hostDbPath: string;
  readonly executorStateDir: string;
}

interface ExecutorAttachmentPayload {
  readonly sha256: string;
  readonly base64: string;
}

interface ExecutorBatch {
  readonly events: ReadonlyArray<Mirror.RemoteChatEvent>;
  readonly attachments: ReadonlyArray<ExecutorAttachmentPayload>;
}

interface ExecutorHandle {
  readonly port: number;
  readonly kill: () => Promise<void>;
}

type HostServices =
  | BotRepository.BotRepository
  | Mirror.BotChatHistoryMirror
  | BotPersistence.BotDatabase
  | SqlClient.SqlClient
  | FileSystem.FileSystem
  | Path.Path;

const hostLayer = (env: CrossMachineEnv) => {
  const database = BotPersistence.layerBotDatabaseFromSqlClient({
    stateDir: env.hostStateDir,
    dbPath: env.hostDbPath,
    migrations: BotSchema.BOT_FULL_MIGRATIONS,
  });
  return Layer.mergeAll(
    BotRepository.layer.pipe(Layer.provide(database)),
    Mirror.layer(env.hostStateDir).pipe(Layer.provide(database)),
    database,
  ).pipe(
    Layer.provideMerge(NodeSqliteClient.layer({ filename: env.hostDbPath })),
    Layer.provide(NodeServices.layer),
  );
};

const withCrossMachineEnv = <A, E>(
  use: (env: CrossMachineEnv) => Effect.Effect<A, E, HostServices>,
): Effect.Effect<
  A,
  | E
  | PlatformError.PlatformError
  | BotPersistence.BotDatabaseError
  | BotPersistence.BotDatabaseDisabledError
  | BotPersistence.BotMigrationError
  | SqlError.SqlError,
  never
> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectory({ prefix: "t3-bot-cross-machine-" });
    const env: CrossMachineEnv = {
      root,
      hostStateDir: path.join(root, "host-state"),
      hostDbPath: path.join(root, "host-state", "bots.sqlite"),
      executorStateDir: path.join(root, "executor-state"),
    };
    yield* fs.makeDirectory(path.dirname(env.hostDbPath), { recursive: true });
    return yield* use(env).pipe(
      Effect.provide(hostLayer(env)),
      Effect.ensuring(fs.remove(root, { recursive: true, force: true }).pipe(Effect.ignore)),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

const serverDir = NodePath.resolve(NodePath.dirname(new URL(import.meta.url).pathname), "../../..");

/**
 * Executor E: an isolated Node process with its own data directory and SQLite database. It
 * records the transcript, then serves it from its own disk so the host copies real bytes.
 */
const executorScript = String.raw`
import * as NodeFs from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

const stateDir = process.env.EXECUTOR_STATE_DIR;
const payload = JSON.parse(process.env.EXECUTOR_PAYLOAD);
const attachmentDir = NodePath.join(stateDir, "chat-attachments");
const dbPath = NodePath.join(stateDir, "bots.sqlite");

// Worker threads inherit execArgv, so the executor opens SQLite on the main thread.
const layer = NodeSqliteClient.layer({ filename: dbPath });

await NodeFs.mkdir(attachmentDir, { recursive: true });
for (const attachment of payload.attachments) {
  await NodeFs.writeFile(
    NodePath.join(attachmentDir, attachment.sha256),
    Buffer.from(attachment.base64, "base64"),
    { mode: 0o600 },
  );
}

const writeProgram = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql.unsafe(
    "CREATE TABLE IF NOT EXISTS executor_chat_events (" +
      "origin_event_id TEXT PRIMARY KEY, origin_seq INTEGER NOT NULL, role TEXT NOT NULL, " +
      "command_id TEXT, message_id TEXT, text TEXT NOT NULL, attachments_json TEXT NOT NULL, " +
      "status TEXT NOT NULL, occurred_at TEXT NOT NULL)",
  );
  for (const event of payload.events) {
    yield* sql.unsafe(
      "INSERT INTO executor_chat_events (" +
        "origin_event_id, origin_seq, role, command_id, message_id, text, " +
        "attachments_json, status, occurred_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [
        event.originEventId,
        event.originSeq,
        event.role,
        event.commandId ?? null,
        event.messageId ?? null,
        event.text,
        JSON.stringify(event.attachments ?? []),
        event.status,
        event.occurredAt,
      ],
    );
  }
});

const readProgram = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql.unsafe(
    "SELECT origin_event_id, origin_seq, role, command_id, message_id, text, " +
      "attachments_json, status, occurred_at FROM executor_chat_events " +
      "ORDER BY origin_seq ASC, origin_event_id ASC",
  );
  return rows.map((row) => ({
    originEventId: row.origin_event_id,
    originSeq: Number(row.origin_seq),
    role: row.role,
    commandId: row.command_id,
    messageId: row.message_id,
    text: row.text,
    attachments: JSON.parse(row.attachments_json),
    status: row.status,
    occurredAt: row.occurred_at,
  }));
});

await Effect.runPromise(Effect.provide(writeProgram, layer));

const server = NodeHttp.createServer((request, response) => {
  if (request.url !== "/batch") {
    response.statusCode = 404;
    response.end("not found");
    return;
  }
  Effect.runPromise(Effect.provide(readProgram, layer))
    .then(async (events) => {
      const attachments = [];
      for (const attachment of payload.attachments) {
        const bytes = await NodeFs.readFile(NodePath.join(attachmentDir, attachment.sha256));
        attachments.push({ sha256: attachment.sha256, base64: bytes.toString("base64") });
      }
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ events, attachments }));
    })
    .catch((error) => {
      response.statusCode = 500;
      response.end(String(error && error.stack ? error.stack : error));
    });
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
process.stdout.write(JSON.stringify({ port: address.port }) + "\n");
process.on("SIGTERM", () => {
  server.close();
  process.exit(0);
});
`;

const startExecutor = (
  env: CrossMachineEnv,
  events: ReadonlyArray<Mirror.RemoteChatEvent>,
  attachments: ReadonlyArray<ExecutorAttachmentPayload>,
): Effect.Effect<ExecutorHandle, ExecutorProcessError> =>
  Effect.tryPromise({
    try: () =>
      new Promise<ExecutorHandle>((resolve, reject) => {
        const child = NodeChildProcess.spawn(
          process.execPath,
          ["--experimental-strip-types", "--input-type=module", "-e", executorScript],
          {
            cwd: serverDir,
            env: {
              ...process.env,
              EXECUTOR_STATE_DIR: env.executorStateDir,
              EXECUTOR_PAYLOAD: JSON.stringify({ events, attachments }),
            },
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        const stdout = child.stdout;
        const stderr = child.stderr;
        if (stdout === null || stderr === null) {
          reject(new ExecutorProcessError({ reason: "executor stdio was not piped" }));
          return;
        }
        let stdoutBuffer = "";
        let stderrBuffer = "";
        let settled = false;
        const fail = (reason: string) => {
          if (settled) return;
          settled = true;
          reject(new ExecutorProcessError({ reason }));
        };
        const exited = new Promise<number | null>((resolveExit) => {
          child.once("exit", (code) => resolveExit(code));
        });
        stderr.on("data", (chunk: NodeBuffer.Buffer) => {
          stderrBuffer += chunk.toString();
        });
        child.once("error", (error) => {
          fail(`spawn failed: ${error.message}`);
        });
        void exited.then((code) => {
          fail(`exited with code ${String(code)} before serving. stderr: ${stderrBuffer}`);
        });
        stdout.on("data", (chunk: NodeBuffer.Buffer) => {
          stdoutBuffer += chunk.toString();
          const newlineIndex = stdoutBuffer.indexOf("\n");
          if (settled || newlineIndex === -1) return;
          let port: number;
          try {
            port = Number(
              (JSON.parse(stdoutBuffer.slice(0, newlineIndex)) as { port: number }).port,
            );
          } catch {
            fail(`unreadable readiness line. stderr: ${stderrBuffer}`);
            return;
          }
          settled = true;
          resolve({
            port,
            kill: async () => {
              if (child.exitCode !== null || child.signalCode !== null) return;
              child.kill("SIGTERM");
              await exited;
            },
          });
        });
      }),
    catch: (cause) =>
      new ExecutorProcessError({ reason: cause instanceof Error ? cause.message : String(cause) }),
  });

const fetchExecutorBatch = (port: number): Effect.Effect<ExecutorBatch, ExecutorProcessError> =>
  Effect.tryPromise({
    try: async () => {
      // oxlint-disable-next-line effecttsgo/global-fetch-in-effect -- the executor is a plain Node process, not an Effect HTTP client.
      const response = await fetch(`http://127.0.0.1:${port}/batch`);
      if (!response.ok) {
        throw new Error(`executor responded ${response.status}: ${await response.text()}`);
      }
      return (await response.json()) as ExecutorBatch;
    },
    catch: (cause) =>
      new ExecutorProcessError({ reason: cause instanceof Error ? cause.message : String(cause) }),
  });

const isPortClosed = (port: number): Effect.Effect<boolean, ExecutorProcessError> =>
  Effect.tryPromise({
    try: () =>
      new Promise<boolean>((resolve) => {
        const socket = NodeNet.connect({ host: "127.0.0.1", port });
        socket.once("connect", () => {
          socket.destroy();
          resolve(false);
        });
        socket.once("error", () => {
          resolve(true);
        });
      }),
    catch: (cause) =>
      new ExecutorProcessError({ reason: cause instanceof Error ? cause.message : String(cause) }),
  });

const countHistoryRows = (
  db: BotPersistence.BotDatabase["Service"],
  table: "bot_chat_history_segments" | "bot_chat_history_cursors",
): Effect.Effect<
  number,
  SqlError.SqlError | BotPersistence.BotDatabaseError | BotPersistence.BotDatabaseDisabledError
> =>
  db.transaction(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const rows = yield* sql.unsafe<{ readonly count: number }>(
        `SELECT COUNT(*) AS count FROM ${table}`,
      );
      return Number(rows[0]?.count ?? 0);
    }),
  );

const seedHostBot = Effect.gen(function* () {
  const repository = yield* BotRepository.BotRepository;
  const db = yield* BotPersistence.BotDatabase;
  yield* repository.createBot({ botId: BOT_ID, name: "Cross Machine Bot" });
  const homeChat = yield* repository.getHomeChat(BOT_ID);
  yield* db.transaction(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        INSERT INTO chat_bindings (
          chat_id,
          generation,
          bot_id,
          environment_id,
          thread_id,
          status,
          operation_id,
          is_current,
          failure_json,
          created_at,
          updated_at
        ) VALUES (
          ${homeChat.chatId},
          1,
          ${BOT_ID},
          ${EXECUTOR_ENV},
          ${EXECUTOR_THREAD},
          'ready',
          NULL,
          1,
          NULL,
          ${FIXED_TIMESTAMP},
          ${FIXED_TIMESTAMP}
        )
      `;
    }),
  );
  return homeChat.chatId;
});

const requireCursor = (cursor: Options.Option<Mirror.ChatHistoryCursor>) => {
  assert.isTrue(Options.isSome(cursor));
  return Options.getOrThrow(cursor);
};

it.live(
  "host reads executor chat history, cursor and attachment bytes after the executor is killed and its data directory deleted",
  () =>
    withCrossMachineEnv((env) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const mirror = yield* Mirror.BotChatHistoryMirror;
        const db = yield* BotPersistence.BotDatabase;

        const chatId = yield* seedHostBot;

        const attachmentBytes = new TextEncoder().encode(SPEC_NOTE_TEXT);
        const attachmentSha = sha256Hex(attachmentBytes);
        const attachmentRef: Mirror.RemoteChatAttachmentRef = {
          sha256: attachmentSha,
          bytes: attachmentBytes.byteLength,
          name: "spec-note.txt",
          mimeType: "text/plain",
        };
        const userEvent: Mirror.RemoteChatEvent = {
          originEventId: "evt-E-1",
          originSeq: 1,
          role: "user",
          commandId: "cmd-E-1",
          messageId: "msg-E-1",
          text: PROMPT_TEXT,
          attachments: [attachmentRef],
          status: "complete",
          occurredAt: FIXED_TIMESTAMP,
        };
        const assistantEvent: Mirror.RemoteChatEvent = {
          originEventId: "evt-E-2",
          originSeq: 2,
          role: "assistant",
          commandId: "cmd-E-1",
          messageId: "msg-E-2",
          text: REPLY_TEXT,
          status: "complete",
          occurredAt: FIXED_TIMESTAMP,
        };
        const toolEvent: Mirror.RemoteChatEvent = {
          originEventId: "evt-E-3",
          originSeq: 3,
          role: "tool",
          commandId: "cmd-E-1",
          messageId: "msg-E-3",
          text: TOOL_TEXT,
          status: "complete",
          occurredAt: FIXED_TIMESTAMP,
        };
        const interruptedEvent: Mirror.RemoteChatEvent = {
          originEventId: "evt-E-4",
          originSeq: 4,
          role: "assistant",
          commandId: "cmd-E-1",
          messageId: "msg-E-4",
          text: INTERRUPTED_TEXT,
          status: "interrupted",
          occurredAt: FIXED_TIMESTAMP,
        };
        const recordedByExecutor = [userEvent, assistantEvent, toolEvent, interruptedEvent];
        const scope = {
          chatId: chatId,
          generation: 1,
          environmentId: EXECUTOR_ENV,
          threadId: EXECUTOR_THREAD,
        };

        let executor: ExecutorHandle | null = null;
        yield* Effect.gen(function* () {
          const started = yield* startExecutor(env, recordedByExecutor, [
            {
              sha256: attachmentSha,
              base64: NodeBuffer.Buffer.from(attachmentBytes).toString("base64"),
            },
          ]);
          executor = started;
          const executorDbPath = path.join(env.executorStateDir, "bots.sqlite");
          assert.isTrue(yield* fs.exists(executorDbPath), "executor kept its own database");

          const batch = yield* fetchExecutorBatch(started.port);
          assert.equal(batch.events.length, recordedByExecutor.length);

          const attachments = batch.attachments.map((attachment) => ({
            sha256: attachment.sha256,
            bytes: new Uint8Array(NodeBuffer.Buffer.from(attachment.base64, "base64")),
          }));

          const first = yield* mirror.ingestRemoteEvents({
            ...scope,
            events: batch.events,
            attachments,
          });
          assert.equal(first.inserted, 4);
          assert.equal(first.duplicates, 0);
          assert.equal(first.storedAttachments, 1);
          const firstCursor = requireCursor(first.cursor);
          assert.equal(firstCursor.lastOriginSeq, 3);
          assert.equal(firstCursor.lastOriginEventId, "evt-E-3");

          const replay = yield* mirror.ingestRemoteEvents({
            ...scope,
            events: batch.events,
            attachments,
          });
          assert.equal(replay.inserted, 0);
          assert.equal(replay.duplicates, 4);
          assert.equal(requireCursor(replay.cursor).lastOriginSeq, 3);

          const commandReplay = yield* mirror.ingestRemoteEvents({
            ...scope,
            events: [{ ...userEvent, originEventId: "evt-E-1-resend" }],
            attachments,
          });
          assert.equal(commandReplay.inserted, 0);
          assert.equal(commandReplay.duplicates, 1);

          assert.equal(yield* countHistoryRows(db, "bot_chat_history_segments"), 4);
          assert.equal(yield* countHistoryRows(db, "bot_chat_history_cursors"), 1);

          const executorPort = started.port;
          yield* Effect.promise(() => started.kill());
          executor = null;
          assert.isTrue(yield* isPortClosed(executorPort), "executor port is closed");
          assert.isTrue(
            yield* fs.exists(executorDbPath),
            "executor database existed before deletion",
          );
          yield* fs.remove(env.executorStateDir, { recursive: true, force: true });
          assert.isFalse(
            yield* fs.exists(env.executorStateDir),
            "executor data directory is gone from disk",
          );
          assert.isTrue(
            yield* fs.exists(path.join(env.hostStateDir, "chat-attachments", attachmentSha)),
            "host keeps the attachment bytes in its own state directory",
          );

          const history = yield* mirror.readChatHistory({ chatId: chatId });
          assert.equal(history.length, 4);
          assert.deepStrictEqual(
            history.map((segment) => [segment.generation, segment.originSeq]),
            [
              [1, 1],
              [1, 2],
              [1, 3],
              [1, 4],
            ],
          );
          assert.equal(history[0]?.text, PROMPT_TEXT);
          assert.equal(history[0]?.role, "user");
          assert.equal(history[0]?.commandId, "cmd-E-1");
          assert.equal(history[0]?.status, "complete");
          assert.deepStrictEqual(history[0]?.attachments, [attachmentRef]);
          assert.equal(history[1]?.text, REPLY_TEXT);
          assert.equal(history[1]?.role, "assistant");
          assert.equal(history[2]?.text, TOOL_TEXT);
          assert.equal(history[2]?.role, "tool");
          assert.equal(history[3]?.text, INTERRUPTED_TEXT);
          assert.equal(history[3]?.status, "interrupted");

          const savedBytes = yield* mirror.readAttachmentBlob(attachmentSha);
          assert.deepStrictEqual([...savedBytes], [...attachmentBytes]);
          assert.equal(sha256Hex(savedBytes), attachmentSha);

          const reopened = yield* Effect.gen(function* () {
            const freshMirror = yield* Mirror.BotChatHistoryMirror;
            const freshDb = yield* BotPersistence.BotDatabase;
            return {
              history: yield* freshMirror.readChatHistory({ chatId: chatId }),
              bytes: yield* freshMirror.readAttachmentBlob(attachmentSha),
              cursor: yield* freshMirror.getCursor(scope),
              segments: yield* countHistoryRows(freshDb, "bot_chat_history_segments"),
            };
          }).pipe(Effect.provide(Layer.fresh(hostLayer(env))));

          assert.equal(reopened.segments, 4);
          assert.deepStrictEqual(
            reopened.history.map((segment) => segment.text),
            [PROMPT_TEXT, REPLY_TEXT, TOOL_TEXT, INTERRUPTED_TEXT],
          );
          assert.deepStrictEqual([...reopened.bytes], [...attachmentBytes]);
          assert.equal(requireCursor(reopened.cursor).lastOriginSeq, 3);
        }).pipe(
          Effect.ensuring(
            Effect.promise(async () => {
              const running = executor;
              if (running === null) return;
              await running.kill().catch(() => undefined);
            }),
          ),
        );
      }),
    ),
);

it.effect(
  "splices generations from different executors in order and rejects tampered attachment bytes",
  () =>
    withCrossMachineEnv((_env) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const mirror = yield* Mirror.BotChatHistoryMirror;

        const chatId = yield* seedHostBot;

        const secondGenerationNote = new TextEncoder().encode("generation 2 spec note\n");
        const secondGenerationSha = sha256Hex(secondGenerationNote);

        yield* mirror.ingestRemoteEvents({
          chatId: chatId,
          generation: 1,
          environmentId: "env-E1",
          threadId: "thread-E1-1",
          events: [
            {
              originEventId: "evt-E1-10",
              originSeq: 10,
              role: "user",
              commandId: "cmd-E1-1",
              text: "first generation question",
              status: "complete",
              occurredAt: FIXED_TIMESTAMP,
            },
            {
              originEventId: "evt-E1-11",
              originSeq: 11,
              role: "assistant",
              commandId: "cmd-E1-1",
              text: "first generation answer",
              status: "complete",
              occurredAt: FIXED_TIMESTAMP,
            },
          ],
        });

        // Generation 2 numbers its own environment, so its sequence restarts and leaves gaps
        // where other threads used the numbers in between.
        const secondGeneration = yield* mirror.ingestRemoteEvents({
          chatId: chatId,
          generation: 2,
          environmentId: "env-E2",
          threadId: "thread-E2-1",
          events: [
            {
              originEventId: "evt-E2-1",
              originSeq: 1,
              role: "user",
              commandId: "cmd-E2-1",
              text: "second generation question",
              attachments: [
                { sha256: secondGenerationSha, bytes: secondGenerationNote.byteLength },
              ],
              status: "complete",
              occurredAt: FIXED_TIMESTAMP,
            },
            {
              originEventId: "evt-E2-5",
              originSeq: 5,
              role: "assistant",
              commandId: "cmd-E2-1",
              text: "second generation answer",
              status: "complete",
              occurredAt: FIXED_TIMESTAMP,
            },
          ],
          attachments: [{ sha256: secondGenerationSha, bytes: secondGenerationNote }],
        });
        assert.equal(secondGeneration.inserted, 2);
        assert.equal(requireCursor(secondGeneration.cursor).lastOriginSeq, 5);

        const history = yield* mirror.readChatHistory({ chatId: chatId });
        assert.deepStrictEqual(
          history.map((segment) => [segment.generation, segment.originSeq, segment.text]),
          [
            [1, 10, "first generation question"],
            [1, 11, "first generation answer"],
            [2, 1, "second generation question"],
            [2, 5, "second generation answer"],
          ],
        );

        const generationTwo = yield* mirror.readChatHistory({
          chatId: chatId,
          generation: 2,
        });
        assert.equal(generationTwo.length, 2);
        assert.equal(generationTwo[0]?.environmentId, "env-E2");

        const cursorOne = requireCursor(
          yield* mirror.getCursor({
            chatId: chatId,
            generation: 1,
            environmentId: "env-E1",
            threadId: "thread-E1-1",
          }),
        );
        assert.equal(cursorOne.lastOriginSeq, 11);
        assert.equal(cursorOne.lastOriginEventId, "evt-E1-11");

        const missingCursor = yield* mirror.getCursor({
          chatId: chatId,
          generation: 2,
          environmentId: "env-E1",
          threadId: "thread-E1-1",
        });
        assert.isTrue(Options.isNone(missingCursor));

        // The watermark only follows bytes H actually holds: an event whose attachment has not
        // arrived is saved as interrupted, and a later batch upgrades it without duplicating.
        const lateNote = new TextEncoder().encode("late attachment for generation 2\n");
        const lateNoteSha = sha256Hex(lateNote);
        const lateEvent: Mirror.RemoteChatEvent = {
          originEventId: "evt-E2-7",
          originSeq: 7,
          role: "tool",
          commandId: "cmd-E2-2",
          messageId: "msg-E2-7",
          text: "wrote the late spec note",
          attachments: [{ sha256: lateNoteSha, bytes: lateNote.byteLength, name: "late.txt" }],
          status: "complete",
          occurredAt: FIXED_TIMESTAMP,
        };
        const withoutBytes = yield* mirror.ingestRemoteEvents({
          chatId: chatId,
          generation: 2,
          environmentId: "env-E2",
          threadId: "thread-E2-1",
          events: [lateEvent],
        });
        assert.equal(withoutBytes.inserted, 1);
        assert.equal(requireCursor(withoutBytes.cursor).lastOriginSeq, 5);
        const pendingSegments = yield* mirror.readChatHistory({ chatId: chatId, generation: 2 });
        assert.equal(pendingSegments.at(-1)?.status, "interrupted");

        const withBytes = yield* mirror.ingestRemoteEvents({
          chatId: chatId,
          generation: 2,
          environmentId: "env-E2",
          threadId: "thread-E2-1",
          events: [lateEvent],
          attachments: [{ sha256: lateNoteSha, bytes: lateNote }],
        });
        assert.equal(withBytes.inserted, 0);
        assert.equal(withBytes.upgraded, 1);
        assert.equal(requireCursor(withBytes.cursor).lastOriginSeq, 7);
        const completedSegments = yield* mirror.readChatHistory({ chatId: chatId, generation: 2 });
        assert.equal(completedSegments.length, 3);
        assert.equal(completedSegments.at(-1)?.status, "complete");
        assert.deepStrictEqual([...(yield* mirror.readAttachmentBlob(lateNoteSha))], [...lateNote]);

        const blobPath = path.join(mirror.attachmentDir, secondGenerationSha);
        yield* fs.chmod(blobPath, 0o600);
        yield* fs.writeFile(blobPath, new TextEncoder().encode("tampered bytes\n"));
        const tampered = yield* Effect.flip(mirror.readAttachmentBlob(secondGenerationSha));
        assert.equal(tampered._tag, "BotChatHistoryAttachmentError");

        const mismatched = yield* Effect.flip(
          mirror.ingestRemoteEvents({
            chatId: chatId,
            generation: 2,
            environmentId: "env-E2",
            threadId: "thread-E2-1",
            events: [],
            attachments: [
              {
                sha256: sha256Hex(new TextEncoder().encode("declared digest")),
                bytes: new TextEncoder().encode("actual bytes"),
              },
            ],
          }),
        );
        assert.equal(mismatched._tag, "BotChatHistoryAttachmentError");
      }),
    ),
);

it.effect("halts the cursor before an interrupted segment of the same thread", () =>
  withCrossMachineEnv((_env) =>
    Effect.gen(function* () {
      const mirror = yield* Mirror.BotChatHistoryMirror;
      const chatId = yield* seedHostBot;

      const note = new TextEncoder().encode("gap note\n");
      const noteSha = sha256Hex(note);
      const scope = {
        chatId: chatId,
        generation: 1,
        environmentId: "env-gap",
        threadId: "thread-gap-1",
      };
      const withAttachment: Mirror.RemoteChatEvent = {
        originEventId: "ev-10",
        originSeq: 10,
        role: "tool",
        text: "wrote the gap note",
        attachments: [{ sha256: noteSha, bytes: note.byteLength, name: "gap.txt" }],
        status: "complete",
        occurredAt: FIXED_TIMESTAMP,
      };
      const laterEvent: Mirror.RemoteChatEvent = {
        originEventId: "ev-11",
        originSeq: 11,
        role: "assistant",
        text: "answer after the gap",
        status: "complete",
        occurredAt: FIXED_TIMESTAMP,
      };

      // ev-10's bytes are absent, so it lands interrupted while ev-11 is complete. The
      // watermark must not jump over the message H cannot rebuild yet.
      const withoutBytes = yield* mirror.ingestRemoteEvents({
        ...scope,
        events: [withAttachment, laterEvent],
      });
      assert.equal(withoutBytes.inserted, 2);
      assert.isTrue(
        Options.isNone(withoutBytes.cursor),
        "cursor stays empty while seq 10 is interrupted",
      );
      const pending = yield* mirror.readChatHistory({ chatId: chatId, generation: 1 });
      assert.deepStrictEqual(
        pending.map((segment) => [segment.originSeq, segment.status]),
        [
          [10, "interrupted"],
          [11, "complete"],
        ],
      );

      const withBytes = yield* mirror.ingestRemoteEvents({
        ...scope,
        events: [withAttachment],
        attachments: [{ sha256: noteSha, bytes: note }],
      });
      assert.equal(withBytes.upgraded, 1);
      const cursor = requireCursor(withBytes.cursor);
      assert.equal(cursor.lastOriginSeq, 11);
      assert.equal(cursor.lastOriginEventId, "ev-11");
    }),
  ),
);

it.effect("rejects an attachment byte count that disagrees with the uploaded bytes", () =>
  withCrossMachineEnv((_env) =>
    Effect.gen(function* () {
      const mirror = yield* Mirror.BotChatHistoryMirror;
      const db = yield* BotPersistence.BotDatabase;
      const chatId = yield* seedHostBot;

      const hello = new TextEncoder().encode("hello");
      const helloSha = sha256Hex(hello);
      const scope = {
        chatId: chatId,
        generation: 1,
        environmentId: "env-bytes",
        threadId: "thread-bytes-1",
      };

      const failure = yield* Effect.flip(
        mirror.ingestRemoteEvents({
          ...scope,
          events: [
            {
              originEventId: "ev-12",
              originSeq: 12,
              role: "user",
              text: "hello",
              attachments: [{ sha256: helloSha, bytes: 999999 }],
              status: "complete",
              occurredAt: FIXED_TIMESTAMP,
            },
          ],
          attachments: [{ sha256: helloSha, bytes: hello }],
        }),
      );
      assert.equal(failure._tag, "BotChatHistoryAttachmentError");
      assert.equal(yield* countHistoryRows(db, "bot_chat_history_segments"), 0);
      assert.isTrue(Options.isNone(yield* mirror.getCursor(scope)));
    }),
  ),
);

it.effect("rejects a tampered on-disk blob instead of completing the next segment", () =>
  withCrossMachineEnv((_env) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const mirror = yield* Mirror.BotChatHistoryMirror;
      const chatId = yield* seedHostBot;

      const hello = new TextEncoder().encode("hello");
      const helloSha = sha256Hex(hello);
      const scope = {
        chatId: chatId,
        generation: 1,
        environmentId: "env-tamper",
        threadId: "thread-tamper-1",
      };
      const ref: Mirror.RemoteChatAttachmentRef = { sha256: helloSha, bytes: hello.byteLength };

      const stored = yield* mirror.ingestRemoteEvents({
        ...scope,
        events: [
          {
            originEventId: "ev-12",
            originSeq: 12,
            role: "user",
            text: "hello",
            attachments: [ref],
            status: "complete",
            occurredAt: FIXED_TIMESTAMP,
          },
        ],
        attachments: [{ sha256: helloSha, bytes: hello }],
      });
      assert.equal(requireCursor(stored.cursor).lastOriginSeq, 12);

      const blobPath = path.join(mirror.attachmentDir, helloSha);
      assert.isTrue(yield* fs.exists(blobPath), "host stored the attachment blob");
      yield* fs.chmod(blobPath, 0o600);
      yield* fs.writeFile(blobPath, new TextEncoder().encode("tampered"));

      // ev-13 reuses the address without re-uploading the bytes, so only the on-disk copy
      // backs it. A tampered copy must fail the batch, never complete ev-13 or move the cursor.
      const tampered = yield* Effect.flip(
        mirror.ingestRemoteEvents({
          ...scope,
          events: [
            {
              originEventId: "ev-13",
              originSeq: 13,
              role: "assistant",
              text: "still here?",
              attachments: [ref],
              status: "complete",
              occurredAt: FIXED_TIMESTAMP,
            },
          ],
        }),
      );
      assert.equal(tampered._tag, "BotChatHistoryAttachmentError");

      const history = yield* mirror.readChatHistory({ chatId: chatId, generation: 1 });
      assert.deepStrictEqual(
        history.map((segment) => segment.originEventId),
        ["ev-12"],
      );
      assert.equal(requireCursor(yield* mirror.getCursor(scope)).lastOriginSeq, 12);
    }),
  ),
);

it.effect(
  "backfills previously mirrored history into H's order deterministically and idempotently",
  () =>
    withCrossMachineEnv((_env) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const mirror = yield* Mirror.BotChatHistoryMirror;
        const db = yield* BotPersistence.BotDatabase;
        const chatId = yield* seedHostBot;
        // Legacy mirrored rows: every turn reused originSeq 0 and 1, and nothing placed home_seq.
        const legacy = [
          {
            commandId: "cmd-1",
            suffix: "user",
            originSeq: 0,
            role: "user",
            text: "q1",
            at: "2026-01-01T00:00:00.000Z",
          },
          {
            commandId: "cmd-1",
            suffix: "assistant",
            originSeq: 1,
            role: "assistant",
            text: "a1",
            at: "2026-01-01T00:00:01.000Z",
          },
          {
            commandId: "cmd-2",
            suffix: "user",
            originSeq: 0,
            role: "user",
            text: "q2",
            at: "2026-01-01T00:00:02.000Z",
          },
          {
            commandId: "cmd-2",
            suffix: "assistant",
            originSeq: 1,
            role: "assistant",
            text: "a2",
            at: "2026-01-01T00:00:03.000Z",
          },
        ] as const;
        for (const row of legacy) {
          yield* sql`
            INSERT INTO bot_chat_history_segments (
              chat_id, generation, environment_id, thread_id, origin_event_id, origin_seq, role,
              command_id, message_id, text, attachments_json, status, occurred_at, synced_at
            ) VALUES (
              ${chatId}, 1, 'env-E', 'thread-E', ${`${row.commandId}:${row.suffix}`},
              ${row.originSeq}, ${row.role}, ${row.commandId}, ${`msg-${row.commandId}-${row.suffix}`},
              ${row.text}, '[]', 'complete', ${row.at}, ${row.at}
            )
          `;
        }
        const unplaced = yield* mirror.readChatHistory({ chatId });
        assert.lengthOf(unplaced, 4);
        assert.isTrue(unplaced.every((segment) => segment.homeSeq === null));

        const first = yield* mirror.backfillHomeOrder();
        assert.equal(first.chats, 1);
        assert.equal(first.placed, 4);
        assert.equal(first.skipped, 0);
        const afterFirst = yield* mirror.readChatHistory({ chatId });
        assert.deepEqual(
          afterFirst.map((segment) => [
            segment.text,
            segment.homeSeq,
            segment.homeOrderState,
            segment.homeSeqOrigin,
          ]),
          [
            ["q1", 1, "recovered", "legacy_backfill"],
            ["a1", 2, "recovered", "legacy_backfill"],
            ["q2", 3, "recovered", "legacy_backfill"],
            ["a2", 4, "recovered", "legacy_backfill"],
          ],
        );
        assert.equal(yield* countHistoryRows(db, "bot_chat_history_segments"), 4);

        const second = yield* mirror.backfillHomeOrder();
        assert.equal(second.placed, 0);
        assert.equal(second.skipped, 1);
        const afterSecond = yield* mirror.readChatHistory({ chatId });
        assert.deepEqual(
          afterSecond.map((segment) => [segment.text, segment.homeSeq]),
          afterFirst.map((segment) => [segment.text, segment.homeSeq]),
          "a second run neither duplicates nor renumbers anything",
        );
        assert.equal(yield* countHistoryRows(db, "bot_chat_history_segments"), 4);
      }),
    ),
);

it.effect("appends a late report after history moved on and marks it instead of renumbering", () =>
  withCrossMachineEnv((_env) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const mirror = yield* Mirror.BotChatHistoryMirror;
      const db = yield* BotPersistence.BotDatabase;
      const chatId = yield* seedHostBot;
      const insertSegment = (input: {
        readonly eventId: string;
        readonly role: string;
        readonly text: string;
        readonly occurredAt: string;
      }) =>
        sql`
            INSERT INTO bot_chat_history_segments (
              chat_id, generation, environment_id, thread_id, origin_event_id, origin_seq, role,
              command_id, message_id, text, attachments_json, status, occurred_at, synced_at
            ) VALUES (
              ${chatId}, 1, 'env-E', 'thread-E', ${input.eventId}, 0, ${input.role}, NULL,
              ${`msg-${input.eventId}`}, ${input.text}, '[]', 'complete', ${input.occurredAt},
              ${input.occurredAt}
            )
          `;

      // The current turn is placed first, with a newer instant.
      yield* insertSegment({
        eventId: "evt-current",
        role: "user",
        text: "now",
        occurredAt: "2026-01-01T12:00:00.000Z",
      });
      yield* mirror.backfillHomeOrder();

      // The old machine's report arrives afterwards but describes an earlier turn. The chat's
      // backfill marker is already written, so this exercises the live placement path, which is
      // the only path a late report actually takes.
      yield* insertSegment({
        eventId: "evt-late",
        role: "assistant",
        text: "an answer from hours ago",
        occurredAt: "2026-01-01T09:00:00.000Z",
      });
      yield* sql`
        DELETE FROM bot_chat_history_migrations WHERE chat_id = ${chatId}
      `;
      yield* mirror.backfillHomeOrder();

      const history = yield* mirror.readChatHistory({ chatId });
      // Append-only: the late row keeps the next sequence and nothing is renumbered.
      assert.deepStrictEqual(
        history.map((segment) => [segment.text, segment.homeSeq, segment.homeOrderState]),
        [
          ["now", 1, "recovered"],
          ["an answer from hours ago", 2, "late"],
        ],
      );
      assert.equal(yield* countHistoryRows(db, "bot_chat_history_segments"), 2);
    }),
  ),
);
