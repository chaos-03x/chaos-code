// oxlint-disable effecttsgo/node-builtin-import -- The test builds a throwaway WAL database fixture with node:sqlite and filesystem paths.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import {
  importT3UserDataOnFirstRun,
  renderT3ImportPrompt,
  shouldOfferT3Import,
} from "./DesktopT3Import.ts";

const makeFixture = async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "chaos-code-t3-prompt-"));
  const sourceDir = NodePath.join(root, ".t3", "userdata");
  const targetDir = NodePath.join(root, ".chaos-code", "userdata");
  await NodeFSP.mkdir(sourceDir, { recursive: true });
  const database = new NodeSqlite.DatabaseSync(NodePath.join(sourceDir, "statev2.sqlite"));
  database.exec(`
    CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY);
    CREATE TABLE projection_threads (thread_id TEXT PRIMARY KEY);
    INSERT INTO projection_projects VALUES ('p1'), ('p2');
    INSERT INTO projection_threads VALUES ('t1'), ('t2'), ('t3');
  `);
  database.close();
  await NodeFSP.writeFile(NodePath.join(sourceDir, "settings.json"), "{}");
  await NodeFSP.mkdir(NodePath.join(sourceDir, "attachments"), { recursive: true });
  await NodeFSP.writeFile(NodePath.join(sourceDir, "attachments", "a.bin"), "1234");
  return { root, sourceDir, targetDir };
};

const layerPrompt = (input: {
  readonly homeDirectory: string;
  readonly stateDir: string;
  readonly responses: Array<number>;
  readonly dialogs: Array<unknown>;
}) =>
  Layer.mergeAll(
    NodeServices.layer,
    Layer.succeed(HostProcess.Environment, {}),
    Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
      homeDirectory: input.homeDirectory,
      stateDir: input.stateDir,
      isDevelopment: false,
    } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]),
    Layer.succeed(ElectronDialog.ElectronDialog, {
      showMessageBox: (options: unknown) =>
        Effect.sync(() => {
          input.dialogs.push(options);
          return { response: input.responses.shift() ?? 1, checkboxChecked: false };
        }),
    } as unknown as ElectronDialog.ElectronDialog["Service"]),
  );

describe("DesktopT3Import", () => {
  it("only offers the first-run import for a missing target in packaged builds or with the explicit flag", () => {
    assert.isFalse(
      shouldOfferT3Import({
        isDevelopment: true,
        explicitFlag: false,
        targetDatabaseExists: false,
        sourceDatabaseExists: true,
      }),
    );
    assert.isTrue(
      shouldOfferT3Import({
        isDevelopment: true,
        explicitFlag: true,
        targetDatabaseExists: false,
        sourceDatabaseExists: true,
      }),
    );
    assert.isFalse(
      shouldOfferT3Import({
        isDevelopment: false,
        explicitFlag: false,
        targetDatabaseExists: true,
        sourceDatabaseExists: true,
      }),
    );
    assert.isFalse(
      shouldOfferT3Import({
        isDevelopment: false,
        explicitFlag: false,
        targetDatabaseExists: false,
        sourceDatabaseExists: false,
      }),
    );
    assert.isTrue(
      shouldOfferT3Import({
        isDevelopment: false,
        explicitFlag: false,
        targetDatabaseExists: false,
        sourceDatabaseExists: true,
      }),
    );
  });

  it("renders the native prompt with counts, attachment size, and both choices", () => {
    const prompt = renderT3ImportPrompt({
      sourceDir: "/home/alice/.t3/userdata",
      targetDir: "/home/alice/.chaos-code/userdata",
      summary: {
        exists: true,
        projectsCount: 2,
        threadsCount: 3,
        attachmentBytes: 2048,
        hasSettings: true,
        hasKeybindings: false,
        hasThemes: true,
        skippedFiles: [],
      },
    });
    assert.equal(prompt.title, "Import data from T3 Code?");
    assert.include(prompt.message, "Chaos Code");
    assert.include(prompt.detail, "2 projects");
    assert.include(prompt.detail, "3 threads");
    assert.include(prompt.detail, "2.00 KiB");
    assert.include(prompt.detail, "/home/alice/.t3/userdata");
    assert.deepEqual(prompt.buttons, [
      "Import copy from T3 Code (keeps original untouched)",
      "Start fresh",
    ]);
    assert.equal(prompt.defaultId, 0);
    assert.equal(prompt.cancelId, 1);
  });

  it.effect("imports a snapshot on confirmation and stays quiet once the target exists", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(makeFixture);
      try {
        const dialogs: unknown[] = [];
        const responses = [0];
        const layer = layerPrompt({
          homeDirectory: fixture.root,
          stateDir: fixture.targetDir,
          responses,
          dialogs,
        });
        yield* importT3UserDataOnFirstRun().pipe(Effect.provide(layer));
        assert.equal(dialogs.length, 1);
        assert.isTrue(
          yield* Effect.promise(() =>
            NodeFSP.stat(NodePath.join(fixture.targetDir, "statev2.sqlite")).then(
              () => true,
              () => false,
            ),
          ),
        );
        assert.equal(
          yield* Effect.promise(() =>
            NodeFSP.readFile(NodePath.join(fixture.targetDir, "attachments", "a.bin"), "utf8"),
          ),
          "1234",
        );

        const secondDialogs: unknown[] = [];
        yield* importT3UserDataOnFirstRun().pipe(
          Effect.provide(
            layerPrompt({
              homeDirectory: fixture.root,
              stateDir: fixture.targetDir,
              responses: [0],
              dialogs: secondDialogs,
            }),
          ),
        );
        assert.equal(secondDialogs.length, 0);
      } finally {
        yield* Effect.promise(() => NodeFSP.rm(fixture.root, { recursive: true, force: true }));
      }
    }),
  );

  it.effect("reports an import failure and leaves the target without a partial database", () =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "chaos-code-t3-prompt-error-")),
      );
      try {
        const sourceDir = NodePath.join(root, ".t3", "userdata");
        const targetDir = NodePath.join(root, ".chaos-code", "userdata");
        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(sourceDir, { recursive: true });
          await NodeFSP.writeFile(NodePath.join(sourceDir, "statev2.sqlite"), "not a database");
        });
        const dialogs: Array<{
          readonly type?: string;
          readonly title?: string;
          readonly message?: string;
        }> = [];
        yield* importT3UserDataOnFirstRun().pipe(
          Effect.provide(
            layerPrompt({
              homeDirectory: root,
              stateDir: targetDir,
              responses: [0],
              dialogs,
            }),
          ),
        );
        assert.equal(dialogs.length, 2);
        assert.equal(dialogs[0]?.type, "question");
        assert.equal(dialogs[1]?.type, "error");
        assert.include(dialogs[1]?.message ?? "", "start fresh");
        const targetExists = yield* Effect.promise(() =>
          NodeFSP.stat(NodePath.join(targetDir, "statev2.sqlite")).then(
            () => true,
            () => false,
          ),
        );
        assert.isFalse(targetExists);
      } finally {
        yield* Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true }));
      }
    }),
  );
});
