import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterAll, describe, expect, it } from "vite-plus/test";

import {
  CHECKSUMS_FILE,
  METADATA_FILE,
  REPOSITORY,
  REQUIRED_ARTIFACTS,
  REQUIRED_JOBS,
  RELEASE_PLAN_FILE,
  WORKFLOW_NAME,
  WORKFLOW_PATH,
  buildArtifactMetadata,
  desktopUpdateChannel,
  expectedReleaseNames,
  inspectSourceRun,
  isPrereleaseVersion,
  parseChecksums,
  publishStagedRelease,
  sha256FileSync,
  sha512FileBase64Sync,
  stageRelease,
  validateArtifactMetadata,
  validateReleasePlan,
  versionChannel,
} from "./publish-chaos-release.mjs";

const VERSION = "0.2.0-rc.6";
const SHA = "54e9c722ecaec73c391f5f8add416b7cff0764c8";
const RUN_ID = 52195084544;
const SCRIPT_PATH = NodePath.resolve(import.meta.dirname, "publish-chaos-release.mjs");

const tempDirs = [];
const silentLog = { info() {}, warn() {} };

function makeTempDir(prefix = "chaos-publish-test-") {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempDirs) NodeFS.rmSync(dir, { recursive: true, force: true });
});

function makeSource(version = VERSION, overrides = {}) {
  return {
    repository: REPOSITORY,
    version,
    tag: `v${version}`,
    versionChannel: versionChannel(version),
    desktopUpdateChannel: desktopUpdateChannel(version),
    prerelease: isPrereleaseVersion(version),
    run: {
      id: RUN_ID,
      attempt: 1,
      event: "workflow_dispatch",
      ref: "refs/heads/chaos",
      headBranch: "chaos",
      sha: SHA,
      workflowId: 464037536,
      workflowPath: WORKFLOW_PATH,
      url: `https://github.com/${REPOSITORY}/actions/runs/${RUN_ID}`,
      commitMessage: "test commit",
    },
    jobs: REQUIRED_JOBS.map((name) => ({ name })),
    artifacts: Object.entries(REQUIRED_ARTIFACTS).map(([key, name], index) => ({
      key,
      id: 100 + index,
      name,
      size_in_bytes: 100,
      digest: `sha256:${String(index).padStart(64, "0")}`,
      workflow_run: {
        id: RUN_ID,
        head_branch: "chaos",
        head_sha: SHA,
        repository_id: 1,
        head_repository_id: 1,
      },
    })),
    ...overrides,
  };
}

function metadataSourceFor(source) {
  return {
    repository: source.repository,
    workflow: WORKFLOW_PATH,
    workflowName: WORKFLOW_NAME,
    runId: source.run.id,
    runAttempt: source.run.attempt,
    event: source.run.event,
    ref: source.run.ref,
    sha: source.run.sha,
  };
}

function writeFixtureFile(dir, name, contents) {
  NodeFS.mkdirSync(dir, { recursive: true });
  const filePath = NodePath.join(dir, name);
  NodeFS.writeFileSync(filePath, contents);
  const stat = NodeFS.statSync(filePath);
  return { name, path: filePath, size: stat.size, sha256: sha256FileSync(filePath) };
}

function writeArtifactMetadata(dir, source, input) {
  const metadata = buildArtifactMetadata({
    ...input,
    version: input.version ?? source.version,
    source: metadataSourceFor(source),
    files: input.files.map((file) => file.path),
  });
  NodeFS.writeFileSync(NodePath.join(dir, METADATA_FILE), `${JSON.stringify(metadata, null, 2)}\n`);
  return metadata;
}

function manifestFor({ version, files, mainName, extraNames = [] }) {
  const main = files.get(mainName);
  const entries = [
    { name: mainName, file: main },
    ...extraNames.map((name) => ({ name, file: files.get(name) })),
  ];
  const lines = [`version: ${version}`, "files:"];
  for (const entry of entries) {
    lines.push(
      `  - url: ${entry.name}`,
      `    sha512: ${sha512FileBase64Sync(entry.file.path)}`,
      `    size: ${entry.file.size}`,
    );
  }
  lines.push(
    `path: ${mainName}`,
    `sha512: ${sha512FileBase64Sync(main.path)}`,
    "releaseDate: '2026-12-28T00:00:00.000Z'",
  );
  return `${lines.join("\n")}\n`;
}

function makeArtifactsFixture({
  version = VERSION,
  signed = false,
  signedPlatforms = { mac: signed, win: signed },
  omitMacBlockmap = false,
} = {}) {
  const root = makeTempDir();
  const source = makeSource(version);
  const names = expectedReleaseNames(version);
  const dirs = {
    linux: NodePath.join(root, "linux"),
    android: NodePath.join(root, "android"),
    mac: NodePath.join(root, "mac"),
    win: NodePath.join(root, "win"),
  };

  const linuxFile = writeFixtureFile(
    dirs.linux,
    names.linux.archive,
    Buffer.from(`linux archive ${version}`),
  );
  writeArtifactMetadata(dirs.linux, source, {
    artifactName: REQUIRED_ARTIFACTS.linux,
    platform: "linux",
    arch: "x64",
    kind: "cli",
    signed: false,
    verified: false,
    signingKind: "none",
    updaterEnabled: false,
    files: [linuxFile],
  });

  const androidFile = writeFixtureFile(
    dirs.android,
    names.android.apk,
    Buffer.from(`android apk ${version}`),
  );
  writeArtifactMetadata(dirs.android, source, {
    artifactName: REQUIRED_ARTIFACTS.android,
    platform: "android",
    arch: "arm64",
    kind: "android",
    signed: false,
    verified: false,
    signingKind: "debug-keystore",
    updaterEnabled: false,
    files: [androidFile],
  });

  const macDmg = writeFixtureFile(dirs.mac, names.mac.dmg, Buffer.from(`mac dmg ${version}`));
  const macZip = writeFixtureFile(dirs.mac, names.mac.zip, Buffer.from(`mac zip ${version}`));
  const macBlockmaps = omitMacBlockmap
    ? []
    : names.mac.blockmaps.map((name) =>
        writeFixtureFile(dirs.mac, name, Buffer.from(`blockmap ${name}`)),
      );
  const macMainFiles = new Map([
    [names.mac.zip, macZip],
    [names.mac.dmg, macDmg],
  ]);
  const macManifest = writeFixtureFile(
    dirs.mac,
    names.mac.manifest,
    manifestFor({
      version,
      files: macMainFiles,
      mainName: names.mac.zip,
      extraNames: [names.mac.dmg],
    }),
  );
  writeArtifactMetadata(dirs.mac, source, {
    artifactName: REQUIRED_ARTIFACTS.mac,
    platform: "darwin",
    arch: "x64",
    kind: "desktop",
    signed: signedPlatforms.mac,
    verified: signedPlatforms.mac,
    signingKind: signedPlatforms.mac ? "apple-developer-id" : "none",
    updaterEnabled: signedPlatforms.mac,
    files: [macDmg, macZip, ...macBlockmaps, macManifest],
  });

  const winExe = writeFixtureFile(
    dirs.win,
    names.win.exe,
    Buffer.from(`windows installer ${version}`),
  );
  const winBlockmap = writeFixtureFile(
    dirs.win,
    names.win.blockmaps[0],
    Buffer.from(`blockmap ${names.win.blockmaps[0]}`),
  );
  const winManifest = writeFixtureFile(
    dirs.win,
    names.win.manifest,
    manifestFor({
      version,
      files: new Map([[names.win.exe, winExe]]),
      mainName: names.win.exe,
    }),
  );
  writeArtifactMetadata(dirs.win, source, {
    artifactName: REQUIRED_ARTIFACTS.win,
    platform: "win32",
    arch: "x64",
    kind: "desktop",
    signed: signedPlatforms.win,
    verified: signedPlatforms.win,
    signingKind: signedPlatforms.win ? "azure-trusted-signing" : "none",
    updaterEnabled: signedPlatforms.win,
    files: [winExe, winBlockmap, winManifest],
  });

  return { root, dirs, source };
}

function makeInspectApi({
  runOverrides = {},
  workflowOverrides = {},
  branchSha = SHA,
  commitOverrides = {},
  jobs,
  artifacts,
  upstream = JSON.stringify({ chaosVersion: VERSION }),
  tagRef = null,
  gitTags = {},
} = {}) {
  const run = {
    id: RUN_ID,
    run_attempt: 1,
    event: "workflow_dispatch",
    status: "completed",
    conclusion: "success",
    name: WORKFLOW_NAME,
    path: WORKFLOW_PATH,
    workflow_id: 464037536,
    head_branch: "chaos",
    head_sha: SHA,
    html_url: `https://github.com/${REPOSITORY}/actions/runs/${RUN_ID}`,
    repository: { full_name: REPOSITORY, id: 1 },
    head_repository: { full_name: REPOSITORY, id: 1 },
    pull_requests: [],
    ...runOverrides,
  };
  const workflow = {
    id: 464037536,
    name: WORKFLOW_NAME,
    path: WORKFLOW_PATH,
    ...workflowOverrides,
  };
  const jobsList =
    jobs ??
    REQUIRED_JOBS.map((name) => ({
      name,
      status: "completed",
      conclusion: "success",
      head_sha: SHA,
    }));
  const artifactsList =
    artifacts ??
    Object.values(REQUIRED_ARTIFACTS).map((name, index) => ({
      id: 100 + index,
      name,
      size_in_bytes: 100,
      expired: false,
      digest: `sha256:${String(index).padStart(64, "0")}`,
      workflow_run: {
        id: RUN_ID,
        head_branch: "chaos",
        head_sha: SHA,
        repository_id: 1,
        head_repository_id: 1,
      },
    }));
  return {
    async getRun() {
      return run;
    },
    async getWorkflow() {
      return workflow;
    },
    async getBranch() {
      return { name: "chaos", commit: { sha: branchSha } };
    },
    async getCommit() {
      return { sha: SHA, commit: { message: "test commit\n\nbody" }, ...commitOverrides };
    },
    async getContent() {
      return upstream;
    },
    async listJobs() {
      return jobsList;
    },
    async listRunArtifacts() {
      return artifactsList;
    },
    async getRef(_repo, ref) {
      return ref === "tags/v0.2.0-rc.6" ? tagRef : null;
    },
    async getGitTag(_repo, sha) {
      return gitTags[sha];
    },
  };
}

function clone(value) {
  return structuredClone(value);
}

class FakeReleaseApi {
  constructor({
    releases = [],
    tags = {},
    createError = null,
    createErrorAfterCreate = false,
    uploadFailures = 0,
  } = {}) {
    this.releases = clone(releases);
    this.tags = { ...tags };
    this.createError = createError;
    this.createErrorAfterCreate = createErrorAfterCreate;
    this.uploadFailures = uploadFailures;
    this.nextReleaseId = 500;
    this.nextAssetId = 1000;
    this.calls = [];
    this.uploads = [];
    this.deleted = [];
  }

  async getRef(_repo, ref) {
    this.calls.push(["getRef", ref]);
    if (!ref.startsWith("tags/")) return null;
    const tag = ref.slice(5);
    if (this.tags[tag] === undefined) return null;
    return { ref: `refs/tags/${tag}`, object: { type: "commit", sha: this.tags[tag] } };
  }

  async getGitTag() {
    throw new Error("No annotated tags in fake");
  }

  async listReleases() {
    this.calls.push(["listReleases"]);
    return clone(this.releases);
  }

  async getRelease(_repo, releaseId) {
    this.calls.push(["getRelease", releaseId]);
    const release = this.releases.find((candidate) => candidate.id === releaseId);
    if (!release) throw Object.assign(new Error("Not found"), { status: 404 });
    return clone(release);
  }

  async createRelease(_repo, fields) {
    this.calls.push(["createRelease", clone(fields)]);
    if (this.createError) {
      if (this.createErrorAfterCreate) {
        const draft = this.#makeRelease(fields);
        this.releases.push(draft);
      }
      const error = new Error("simulated create failure");
      error.status = this.createError;
      throw error;
    }
    const draft = this.#makeRelease(fields);
    this.releases.push(draft);
    return clone(draft);
  }

  #makeRelease(fields) {
    const id = this.nextReleaseId++;
    return {
      id,
      tag_name: fields.tag_name,
      target_commitish: fields.target_commitish,
      name: fields.name,
      body: fields.body,
      draft: fields.draft,
      prerelease: fields.prerelease,
      html_url: `https://github.com/${REPOSITORY}/releases/tag/${fields.tag_name}`,
      upload_url: `https://uploads.example.test/releases/${id}/assets{?name,label}`,
      assets: [],
    };
  }

  async updateRelease(_repo, releaseId, fields) {
    this.calls.push(["updateRelease", releaseId, clone(fields)]);
    const release = this.releases.find((candidate) => candidate.id === releaseId);
    if (!release) throw Object.assign(new Error("Not found"), { status: 404 });
    Object.assign(release, fields);
    if (fields.draft === false && this.tags[release.tag_name] === undefined) {
      this.tags[release.tag_name] = release.target_commitish;
    }
    return clone(release);
  }

  async listReleaseAssets(_repo, releaseId) {
    this.calls.push(["listReleaseAssets", releaseId]);
    const release = this.releases.find((candidate) => candidate.id === releaseId);
    return clone(release?.assets ?? []);
  }

  async deleteReleaseAsset(_repo, assetId) {
    this.calls.push(["deleteReleaseAsset", assetId]);
    this.deleted.push(assetId);
    for (const release of this.releases) {
      const index = release.assets.findIndex((asset) => asset.id === assetId);
      if (index !== -1) {
        release.assets.splice(index, 1);
        return;
      }
    }
  }

  async uploadReleaseAsset(release, { name, filePath, size, contentType }) {
    this.calls.push(["uploadReleaseAsset", name]);
    this.uploads.push(name);
    const target = this.releases.find((candidate) => candidate.id === release.id);
    if (this.uploadFailures > 0) {
      this.uploadFailures -= 1;
      target.assets.push({
        id: this.nextAssetId++,
        name,
        state: "open",
        size: 0,
        digest: null,
        content_type: contentType,
      });
      const error = new Error("simulated upload failure");
      error.status = 500;
      throw error;
    }
    const actualSize = NodeFS.statSync(filePath).size;
    const digest = `sha256:${sha256FileSync(filePath)}`;
    const asset = {
      id: this.nextAssetId++,
      name,
      state: "uploaded",
      size: actualSize === size ? size : actualSize,
      digest,
      content_type: contentType,
    };
    target.assets.push(asset);
    return clone(asset);
  }
}

function makePublishedRelease(plan, stagedDir, { overrides = {}, assets } = {}) {
  const release = {
    id: 700,
    tag_name: plan.tag,
    target_commitish: plan.source.run.sha,
    name: plan.name,
    body: "existing body",
    draft: false,
    prerelease: plan.prerelease,
    html_url: `https://github.com/${REPOSITORY}/releases/tag/${plan.tag}`,
    assets:
      assets ??
      plan.files.map((file, index) => ({
        id: 900 + index,
        name: file.name,
        state: "uploaded",
        size: file.size,
        digest: `sha256:${file.sha256}`,
      })),
    ...overrides,
  };
  return release;
}

describe("artifact metadata and staging", () => {
  it("stages an unsigned RC as a manual prerelease without updater metadata", () => {
    const fixture = makeArtifactsFixture({ signed: false });
    const outDir = NodePath.join(makeTempDir(), "staged");
    const plan = stageRelease({
      repo: REPOSITORY,
      source: fixture.source,
      sourceDir: fixture.root,
      outDir,
    });
    const names = expectedReleaseNames(VERSION);
    expect(plan.tag).toBe("v0.2.0-rc.6");
    expect(plan.prerelease).toBe(true);
    expect(plan.makeLatest).toBe("false");
    expect(plan.updater.enabled).toBe(false);
    expect(plan.updater.platforms["darwin-x64"].enabled).toBe(false);
    expect(plan.updater.platforms["win32-x64"].enabled).toBe(false);
    expect(plan.signed).toEqual({ "darwin-x64": false, "win32-x64": false, android: false });
    expect(plan.files.map((file) => file.name).toSorted()).toEqual(
      [
        names.mac.dmg,
        names.mac.zip,
        names.win.exe,
        names.linux.archive,
        names.android.apk,
        CHECKSUMS_FILE,
        names.metadata,
      ].toSorted(),
    );
    expect(
      plan.files.some((file) => file.name.endsWith(".yml") || file.name.endsWith(".blockmap")),
    ).toBe(false);
    expect(NodeFS.existsSync(NodePath.join(outDir, names.mac.manifest))).toBe(false);
    expect(NodeFS.existsSync(NodePath.join(outDir, names.win.manifest))).toBe(false);

    const checksumText = NodeFS.readFileSync(NodePath.join(outDir, CHECKSUMS_FILE), "utf8");
    expect(checksumText).toBe(
      `${sha256FileSync(NodePath.join(outDir, names.linux.archive))}  ${names.linux.archive}\n`,
    );
    const parserRegex = /^([0-9a-fA-F]{64})\s+\*?(\S.*)$/u;
    for (const line of checksumText.trimEnd().split("\n")) {
      expect(parserRegex.exec(line)?.[2]).toBe(names.linux.archive);
    }
    expect(parseChecksums(checksumText).get(names.linux.archive)).toBe(
      sha256FileSync(NodePath.join(outDir, names.linux.archive)),
    );

    const releaseMetadata = JSON.parse(
      NodeFS.readFileSync(NodePath.join(outDir, names.metadata), "utf8"),
    );
    expect(releaseMetadata.version).toBe(VERSION);
    expect(releaseMetadata.updater.enabled).toBe(false);
    expect(releaseMetadata.signed["darwin-x64"]).toBe(false);
    expect(releaseMetadata.updater.platforms["win32-x64"].manifest).toBeNull();
    expect(validateReleasePlan({ repo: REPOSITORY, plan, stagedDir: outDir }).size).toBe(
      plan.files.length,
    );
  });

  it("stages signed verified desktop artifacts with electron-builder updater metadata", () => {
    const fixture = makeArtifactsFixture({ signed: true });
    const outDir = NodePath.join(makeTempDir(), "staged-signed");
    const plan = stageRelease({
      repo: REPOSITORY,
      source: fixture.source,
      sourceDir: fixture.root,
      outDir,
    });
    const names = expectedReleaseNames(VERSION);
    expect(plan.updater.enabled).toBe(true);
    expect(plan.updater.metadataFiles).toEqual(["latest-mac.yml", "latest.yml"]);
    expect(plan.updater.platforms["darwin-x64"]).toMatchObject({
      enabled: true,
      signed: true,
      verified: true,
      manifest: names.mac.manifest,
      blockmaps: names.mac.blockmaps,
    });
    expect(plan.signed).toEqual({ "darwin-x64": true, "win32-x64": true, android: false });
    for (const expected of [
      names.mac.manifest,
      ...names.mac.blockmaps,
      names.win.manifest,
      ...names.win.blockmaps,
    ]) {
      expect(plan.files.some((file) => file.name === expected)).toBe(true);
      expect(NodeFS.existsSync(NodePath.join(outDir, expected))).toBe(true);
    }
  });

  it("derives stable and nightly channels and updater manifest names", () => {
    const stableFixture = makeArtifactsFixture({ version: "0.2.0", signed: true });
    const stableOut = NodePath.join(makeTempDir(), "stable");
    const stablePlan = stageRelease({
      repo: REPOSITORY,
      source: stableFixture.source,
      sourceDir: stableFixture.root,
      outDir: stableOut,
    });
    expect(stablePlan.tag).toBe("v0.2.0");
    expect(stablePlan.prerelease).toBe(false);
    expect(stablePlan.makeLatest).toBe("true");
    expect(stablePlan.updateChannel).toBe("latest");
    expect(stablePlan.updater.metadataFiles).toEqual(["latest-mac.yml", "latest.yml"]);

    const nightlyVersion = "0.3.0-nightly.20261228.1";
    const nightlyFixture = makeArtifactsFixture({ version: nightlyVersion, signed: true });
    const nightlyOut = NodePath.join(makeTempDir(), "nightly");
    const nightlyPlan = stageRelease({
      repo: REPOSITORY,
      source: nightlyFixture.source,
      sourceDir: nightlyFixture.root,
      outDir: nightlyOut,
    });
    expect(nightlyPlan.tag).toBe(`v${nightlyVersion}`);
    expect(nightlyPlan.prerelease).toBe(true);
    expect(nightlyPlan.makeLatest).toBe("false");
    expect(nightlyPlan.updateChannel).toBe("nightly");
    expect(nightlyPlan.updater.metadataFiles).toEqual(["nightly-mac.yml", "nightly.yml"]);
  });

  it("rejects tampered metadata, file bytes, manifests and unexpected source files", () => {
    const tamperedMetadata = makeArtifactsFixture({ signed: false });
    const metadataPath = NodePath.join(tamperedMetadata.dirs.mac, METADATA_FILE);
    const metadata = JSON.parse(NodeFS.readFileSync(metadataPath, "utf8"));
    metadata.files[0].sha256 = "0".repeat(64);
    NodeFS.writeFileSync(metadataPath, JSON.stringify(metadata));
    expect(() =>
      stageRelease({
        repo: REPOSITORY,
        source: tamperedMetadata.source,
        sourceDir: tamperedMetadata.root,
        outDir: NodePath.join(makeTempDir(), "tampered-metadata"),
      }),
    ).toThrow(/sha256 does not match metadata/u);

    const tamperedFile = makeArtifactsFixture({ signed: false });
    const tamperedArchivePath = NodePath.join(
      tamperedFile.dirs.linux,
      expectedReleaseNames(VERSION).linux.archive,
    );
    const tamperedBytes = NodeFS.readFileSync(tamperedArchivePath);
    tamperedBytes[0] ^= 0xff;
    NodeFS.writeFileSync(tamperedArchivePath, tamperedBytes);
    expect(() =>
      stageRelease({
        repo: REPOSITORY,
        source: tamperedFile.source,
        sourceDir: tamperedFile.root,
        outDir: NodePath.join(makeTempDir(), "tampered-file"),
      }),
    ).toThrow(/sha256 does not match metadata/u);

    const missingBlockmap = makeArtifactsFixture({
      signed: true,
      signedPlatforms: { mac: true, win: false },
      omitMacBlockmap: true,
    });
    expect(() =>
      stageRelease({
        repo: REPOSITORY,
        source: missingBlockmap.source,
        sourceDir: missingBlockmap.root,
        outDir: NodePath.join(makeTempDir(), "missing-blockmap"),
      }),
    ).toThrow(/missing .*\.blockmap/u);

    const badManifest = makeArtifactsFixture({ signed: true });
    const manifestPath = NodePath.join(
      badManifest.dirs.win,
      expectedReleaseNames(VERSION).win.manifest,
    );
    NodeFS.writeFileSync(
      manifestPath,
      NodeFS.readFileSync(manifestPath, "utf8").replace(
        /sha512: [^\n]+/u,
        `sha512: ${"A".repeat(88)}`,
      ),
    );
    const badManifestMetadataPath = NodePath.join(badManifest.dirs.win, METADATA_FILE);
    const badManifestMetadata = JSON.parse(NodeFS.readFileSync(badManifestMetadataPath, "utf8"));
    const manifestEntry = badManifestMetadata.files.find(
      (file) => file.name === expectedReleaseNames(VERSION).win.manifest,
    );
    manifestEntry.sha256 = sha256FileSync(manifestPath);
    manifestEntry.size = NodeFS.statSync(manifestPath).size;
    NodeFS.writeFileSync(badManifestMetadataPath, JSON.stringify(badManifestMetadata));
    expect(() =>
      stageRelease({
        repo: REPOSITORY,
        source: badManifest.source,
        sourceDir: badManifest.root,
        outDir: NodePath.join(makeTempDir(), "bad-manifest"),
      }),
    ).toThrow(/sha512 mismatch/u);

    const extraFile = makeArtifactsFixture({ signed: false });
    writeFixtureFile(extraFile.dirs.mac, "builder-debug.yml", "unexpected\n");
    expect(() =>
      stageRelease({
        repo: REPOSITORY,
        source: extraFile.source,
        sourceDir: extraFile.root,
        outDir: NodePath.join(makeTempDir(), "extra-file"),
      }),
    ).toThrow(/files do not match/u);

    const previewSource = {
      ...makeSource(),
      version: "0.2.0-preview.20261228.1",
      tag: "v0.2.0-preview.20261228.1",
    };
    expect(() =>
      stageRelease({
        repo: REPOSITORY,
        source: previewSource,
        sourceDir: makeArtifactsFixture().root,
        outDir: NodePath.join(makeTempDir(), "preview"),
      }),
    ).toThrow(/Preview version/u);
  });

  it("rejects inconsistent signing metadata", () => {
    const source = metadataSourceFor(makeSource());
    const dir = makeTempDir();
    const file = writeFixtureFile(dir, "Chaos-0.2.0-rc.6-x64.exe", "exe");
    const base = {
      version: VERSION,
      artifactName: REQUIRED_ARTIFACTS.win,
      platform: "win32",
      arch: "x64",
      kind: "desktop",
      files: [file.path],
      source,
    };
    expect(() =>
      buildArtifactMetadata({ ...base, signed: true, verified: false, updaterEnabled: true }),
    ).toThrow(/must be verified/u);
    const metadata = buildArtifactMetadata({
      ...base,
      signed: false,
      verified: false,
      updaterEnabled: false,
    });
    const expected = {
      repo: REPOSITORY,
      source: makeSource(),
      artifactName: REQUIRED_ARTIFACTS.win,
      platform: "win32",
      arch: "x64",
      kind: "desktop",
      version: VERSION,
    };
    expect(() =>
      validateArtifactMetadata(
        {
          ...metadata,
          signed: true,
          signing: { kind: "azure-trusted-signing", verified: false },
          updater: { ...metadata.updater, enabled: true },
        },
        expected,
      ),
    ).toThrow(/signed without verification/u);
    expect(() =>
      validateArtifactMetadata(
        {
          ...metadata,
          signed: true,
          signing: { kind: "apple-developer-id", verified: true },
          updater: { ...metadata.updater, enabled: true },
        },
        expected,
      ),
    ).toThrow(/signing kind/u);
    expect(() =>
      validateArtifactMetadata(
        {
          ...metadata,
          source: { ...metadata.source, sha: "e".repeat(40) },
        },
        expected,
      ),
    ).toThrow(/sha mismatch/u);
  });
});

describe("source run validation", () => {
  it("accepts an exact successful all-platform Chaos CI run on the trusted branch head", async () => {
    const source = await inspectSourceRun({
      api: makeInspectApi(),
      repo: REPOSITORY,
      runId: String(RUN_ID),
      trustedBranches: ["chaos"],
    });
    expect(source.version).toBe(VERSION);
    expect(source.tag).toBe("v0.2.0-rc.6");
    expect(source.prerelease).toBe(true);
    expect(source.desktopUpdateChannel).toBe("latest");
    expect(source.run).toMatchObject({
      id: RUN_ID,
      attempt: 1,
      event: "workflow_dispatch",
      ref: "refs/heads/chaos",
      headBranch: "chaos",
      sha: SHA,
    });
    expect(source.artifacts.map((artifact) => artifact.name).toSorted()).toEqual(
      Object.values(REQUIRED_ARTIFACTS).toSorted(),
    );
  });

  it.each([
    [
      "fork head repository",
      { runOverrides: { head_repository: { full_name: "attacker/chaos-code", id: 2 } } },
      /fork repository/u,
    ],
    [
      "pull request event",
      { runOverrides: { event: "pull_request" } },
      /event pull_request is not trusted/u,
    ],
    [
      "pull request payload",
      { runOverrides: { pull_requests: [{ number: 1 }] } },
      /belongs to a pull request/u,
    ],
    ["failed run", { runOverrides: { conclusion: "failure" } }, /not a completed successful run/u],
    [
      "unfinished run",
      { runOverrides: { status: "in_progress" } },
      /not a completed successful run/u,
    ],
    [
      "other workflow path",
      { runOverrides: { path: ".github/workflows/ci.yml" } },
      /not the Chaos CI workflow/u,
    ],
    ["workflow id mismatch", { workflowOverrides: { id: 1 } }, /does not match run/u],
    ["untrusted branch", { runOverrides: { head_branch: "main" } }, /branch main is not trusted/u],
    ["branch advanced past run", { branchSha: "a".repeat(40) }, /is not the current head/u],
    [
      "missing required job",
      {
        jobs: REQUIRED_JOBS.slice(1).map((name) => ({
          name,
          status: "completed",
          conclusion: "success",
          head_sha: SHA,
        })),
      },
      /missing required job/u,
    ],
    [
      "skipped required job",
      {
        jobs: REQUIRED_JOBS.map((name) => ({
          name,
          status: "completed",
          conclusion: name === "Desktop Windows x64" ? "skipped" : "success",
          head_sha: SHA,
        })),
      },
      /job Desktop Windows x64 did not succeed/u,
    ],
    [
      "missing artifact",
      {
        artifacts: Object.values(REQUIRED_ARTIFACTS)
          .filter((name) => name !== REQUIRED_ARTIFACTS.mac)
          .map((name, index) => ({
            id: index,
            name,
            size_in_bytes: 100,
            expired: false,
            workflow_run: {
              id: RUN_ID,
              head_branch: "chaos",
              head_sha: SHA,
              repository_id: 1,
              head_repository_id: 1,
            },
          })),
      },
      /must have exactly one chaos-desktop-mac-x64 artifact/u,
    ],
    [
      "expired artifact",
      {
        artifacts: Object.values(REQUIRED_ARTIFACTS).map((name, index) => ({
          id: index,
          name,
          size_in_bytes: 100,
          expired: name === REQUIRED_ARTIFACTS.linux,
          workflow_run: {
            id: RUN_ID,
            head_branch: "chaos",
            head_sha: SHA,
            repository_id: 1,
            head_repository_id: 1,
          },
        })),
      },
      /is expired/u,
    ],
    [
      "artifact from another run",
      {
        artifacts: Object.values(REQUIRED_ARTIFACTS).map((name, index) => ({
          id: index,
          name,
          size_in_bytes: 100,
          expired: false,
          workflow_run: {
            id: 99,
            head_branch: "chaos",
            head_sha: SHA,
            repository_id: 1,
            head_repository_id: 1,
          },
        })),
      },
      /belongs to run 99/u,
    ],
    [
      "preview version",
      { upstream: JSON.stringify({ chaosVersion: "0.2.0-preview.20261228.1" }) },
      /Preview version/u,
    ],
    [
      "existing tag at another commit",
      { tagRef: { ref: "refs/tags/v0.2.0-rc.6", object: { type: "commit", sha: "b".repeat(40) } } },
      /already points/u,
    ],
  ])("rejects %s", async (_caseName, options, pattern) => {
    await expect(
      inspectSourceRun({
        api: makeInspectApi(options),
        repo: REPOSITORY,
        runId: String(RUN_ID),
        trustedBranches: ["chaos"],
      }),
    ).rejects.toThrow(pattern);
  });
});

async function prepareStaged({ version = VERSION, signed = false } = {}) {
  const fixture = makeArtifactsFixture({ version, signed });
  const stagedDir = NodePath.join(makeTempDir(), "staged");
  const plan = stageRelease({
    repo: REPOSITORY,
    source: fixture.source,
    sourceDir: fixture.root,
    outDir: stagedDir,
  });
  return { fixture, source: fixture.source, plan, stagedDir };
}

describe("publishing staged release", () => {
  it("creates a draft, uploads verified assets, then publishes with exact tag and SHA", async () => {
    const { source, plan, stagedDir } = await prepareStaged();
    const api = new FakeReleaseApi();
    const result = await publishStagedRelease({
      api,
      repo: REPOSITORY,
      source,
      stagedDir,
      plan,
      log: silentLog,
      sleep: async () => {},
    });
    expect(result.action).toBe("published");
    const createCall = api.calls.find(([name]) => name === "createRelease");
    expect(createCall[1]).toMatchObject({
      tag_name: plan.tag,
      target_commitish: SHA,
      draft: true,
      prerelease: true,
    });
    expect(api.uploads.toSorted()).toEqual(plan.files.map((file) => file.name).toSorted());
    expect(api.uploads.some((name) => name.endsWith(".yml") || name.endsWith(".blockmap"))).toBe(
      false,
    );
    const publishCall = api.calls.find(
      ([name, _id, fields]) => name === "updateRelease" && fields?.draft === false,
    );
    expect(publishCall[2]).toMatchObject({
      tag_name: plan.tag,
      target_commitish: SHA,
      draft: false,
      prerelease: true,
      make_latest: "false",
    });
    expect(api.tags[plan.tag]).toBe(SHA);
    expect(api.releases).toHaveLength(1);
    expect(api.releases[0].draft).toBe(false);
    expect(api.releases[0].assets).toHaveLength(plan.files.length);
  });

  it("sets make_latest true for stable releases", async () => {
    const { source, plan, stagedDir } = await prepareStaged({ version: "0.2.0", signed: true });
    const api = new FakeReleaseApi();
    await publishStagedRelease({
      api,
      repo: REPOSITORY,
      source,
      stagedDir,
      plan,
      log: silentLog,
      sleep: async () => {},
    });
    const publishCall = api.calls.find(
      ([name, _id, fields]) => name === "updateRelease" && fields?.draft === false,
    );
    expect(publishCall[2]).toMatchObject({
      prerelease: false,
      make_latest: "true",
    });
    expect(api.uploads).toContain("latest-mac.yml");
    expect(api.uploads).toContain("latest.yml");
  });

  it("leaves an already complete public release unchanged", async () => {
    const { source, plan, stagedDir } = await prepareStaged();
    const published = makePublishedRelease(plan, stagedDir);
    const api = new FakeReleaseApi({ releases: [published], tags: { [plan.tag]: SHA } });
    const result = await publishStagedRelease({
      api,
      repo: REPOSITORY,
      source,
      stagedDir,
      plan,
      log: silentLog,
      sleep: async () => {},
    });
    expect(result.action).toBe("unchanged");
    expect(
      api.calls.some(([name]) =>
        ["createRelease", "updateRelease", "deleteReleaseAsset", "uploadReleaseAsset"].includes(
          name,
        ),
      ),
    ).toBe(false);
    expect(api.uploads).toEqual([]);
    expect(api.releases).toEqual([published]);
  });

  it("refuses to modify an incomplete or mismatched public release", async () => {
    const { source, plan, stagedDir } = await prepareStaged();
    const missing = makePublishedRelease(plan, stagedDir, {
      assets: makePublishedRelease(plan, stagedDir).assets.slice(1),
    });
    const apiMissing = new FakeReleaseApi({ releases: [missing], tags: { [plan.tag]: SHA } });
    await expect(
      publishStagedRelease({
        api: apiMissing,
        repo: REPOSITORY,
        source,
        stagedDir,
        plan,
        log: silentLog,
        sleep: async () => {},
      }),
    ).rejects.toThrow(/missing /u);
    expect(
      apiMissing.calls.some(([name]) =>
        ["createRelease", "updateRelease", "deleteReleaseAsset", "uploadReleaseAsset"].includes(
          name,
        ),
      ),
    ).toBe(false);

    const wrongDigest = makePublishedRelease(plan, stagedDir);
    wrongDigest.assets[0].digest = `sha256:${"f".repeat(64)}`;
    const apiWrong = new FakeReleaseApi({ releases: [wrongDigest], tags: { [plan.tag]: SHA } });
    await expect(
      publishStagedRelease({
        api: apiWrong,
        repo: REPOSITORY,
        source,
        stagedDir,
        plan,
        log: silentLog,
        sleep: async () => {},
      }),
    ).rejects.toThrow(/digest mismatch/u);
    expect(
      apiWrong.calls.some(([name]) =>
        ["createRelease", "updateRelease", "deleteReleaseAsset", "uploadReleaseAsset"].includes(
          name,
        ),
      ),
    ).toBe(false);
  });

  it("refuses to move an existing tag", async () => {
    const { source, plan, stagedDir } = await prepareStaged();
    const api = new FakeReleaseApi({ tags: { [plan.tag]: "c".repeat(40) } });
    await expect(
      publishStagedRelease({
        api,
        repo: REPOSITORY,
        source,
        stagedDir,
        plan,
        log: silentLog,
        sleep: async () => {},
      }),
    ).rejects.toThrow(/refusing to move it/u);
    expect(
      api.calls.some(([name]) => name === "createRelease" || name === "uploadReleaseAsset"),
    ).toBe(false);
  });

  it("resumes a draft, reuses matching assets, replaces stale assets and removes extras", async () => {
    const { source, plan, stagedDir } = await prepareStaged();
    const keep = plan.files[0];
    const stale = plan.files[1];
    const draft = {
      id: 600,
      tag_name: plan.tag,
      target_commitish: "d".repeat(40),
      name: "old",
      body: "old",
      draft: true,
      prerelease: false,
      html_url: `https://github.com/${REPOSITORY}/releases/tag/${plan.tag}`,
      upload_url: "https://uploads.example.test/releases/600/assets{?name,label}",
      assets: [
        {
          id: 1,
          name: keep.name,
          state: "uploaded",
          size: keep.size,
          digest: `sha256:${keep.sha256}`,
        },
        {
          id: 2,
          name: stale.name,
          state: "uploaded",
          size: stale.size + 1,
          digest: `sha256:${"0".repeat(64)}`,
        },
        {
          id: 3,
          name: "unexpected-extra.bin",
          state: "uploaded",
          size: 3,
          digest: `sha256:${"1".repeat(64)}`,
        },
      ],
    };
    const api = new FakeReleaseApi({ releases: [draft] });
    const result = await publishStagedRelease({
      api,
      repo: REPOSITORY,
      source,
      stagedDir,
      plan,
      log: silentLog,
      sleep: async () => {},
    });
    expect(result.action).toBe("published");
    expect(api.calls.some(([name]) => name === "createRelease")).toBe(false);
    expect(api.deleted.toSorted()).toEqual([2, 3]);
    expect(api.uploads).not.toContain(keep.name);
    expect(api.uploads).toContain(stale.name);
    expect(api.uploads).toHaveLength(plan.files.length - 1);
    const draftUpdate = api.calls.find(
      ([name, _id, fields]) => name === "updateRelease" && fields?.draft === true,
    );
    expect(draftUpdate[2]).toMatchObject({
      tag_name: plan.tag,
      target_commitish: SHA,
      prerelease: true,
      draft: true,
    });
    expect(api.releases[0].assets).toHaveLength(plan.files.length);
  });

  it("recovers from an ambiguous draft create failure without a duplicate", async () => {
    const { source, plan, stagedDir } = await prepareStaged();
    const api = new FakeReleaseApi({ createError: 500, createErrorAfterCreate: true });
    const result = await publishStagedRelease({
      api,
      repo: REPOSITORY,
      source,
      stagedDir,
      plan,
      log: silentLog,
      sleep: async () => {},
    });
    expect(result.action).toBe("published");
    expect(api.calls.filter(([name]) => name === "createRelease")).toHaveLength(1);
    expect(api.releases).toHaveLength(1);
  });

  it("does not retry a forbidden draft create and explains workflow scope", async () => {
    const { source, plan, stagedDir } = await prepareStaged();
    const api = new FakeReleaseApi({ createError: 403 });
    await expect(
      publishStagedRelease({
        api,
        repo: REPOSITORY,
        source,
        stagedDir,
        plan,
        log: silentLog,
        sleep: async () => {},
      }),
    ).rejects.toThrow(/workflow permission/u);
    expect(api.calls.filter(([name]) => name === "createRelease")).toHaveLength(1);
    expect(api.uploads).toEqual([]);
  });

  it("retries a failed upload after deleting the partial draft asset", async () => {
    const { source, plan, stagedDir } = await prepareStaged();
    const api = new FakeReleaseApi({ uploadFailures: 1 });
    const result = await publishStagedRelease({
      api,
      repo: REPOSITORY,
      source,
      stagedDir,
      plan,
      log: silentLog,
      sleep: async () => {},
    });
    expect(result.action).toBe("published");
    expect(api.uploads[0]).toBe(api.uploads[1]);
    expect(api.deleted).toHaveLength(1);
    expect(api.releases[0].assets).toHaveLength(plan.files.length);
  });

  it("keeps the release as a draft when uploads cannot finish", async () => {
    const { source, plan, stagedDir } = await prepareStaged();
    const api = new FakeReleaseApi({ uploadFailures: 20 });
    await expect(
      publishStagedRelease({
        api,
        repo: REPOSITORY,
        source,
        stagedDir,
        plan,
        log: silentLog,
        sleep: async () => {},
      }),
    ).rejects.toThrow(/Could not upload/u);
    expect(api.releases).toHaveLength(1);
    expect(api.releases[0].draft).toBe(true);
    expect(
      api.calls.some(([name, _id, fields]) => name === "updateRelease" && fields?.draft === false),
    ).toBe(false);
    expect(api.tags[plan.tag]).toBeUndefined();
  });

  it("rejects tampered staged files and plans before touching GitHub", async () => {
    const { source, plan, stagedDir } = await prepareStaged();
    NodeFS.appendFileSync(NodePath.join(stagedDir, plan.files[0].name), "tampered");
    const api = new FakeReleaseApi();
    await expect(
      publishStagedRelease({
        api,
        repo: REPOSITORY,
        source,
        stagedDir,
        plan,
        log: silentLog,
        sleep: async () => {},
      }),
    ).rejects.toThrow(/size does not match the plan|sha256 does not match the plan/u);
    expect(api.calls).toEqual([]);

    const second = await prepareStaged();
    const tamperedPlan = {
      ...second.plan,
      files: [
        ...second.plan.files,
        {
          name: "latest.yml",
          size: 1,
          sha256: "0".repeat(64),
          role: "updater-manifest",
        },
      ],
    };
    expect(() =>
      validateReleasePlan({
        repo: REPOSITORY,
        plan: tamperedPlan,
        stagedDir: second.stagedDir,
        source: second.source,
      }),
    ).toThrow(/missing latest\.yml|unexpected/u);
  });
});

describe("CLI interfaces", () => {
  it("writes artifact metadata from GitHub Actions environment", () => {
    const dir = makeTempDir();
    const file = writeFixtureFile(dir, `Chaos-${VERSION}-android.apk`, Buffer.from("apk bytes"));
    const output = NodePath.join(dir, METADATA_FILE);
    NodeChildProcess.execFileSync(
      process.execPath,
      [
        SCRIPT_PATH,
        "write-metadata",
        "--output",
        output,
        "--artifact-name",
        REQUIRED_ARTIFACTS.android,
        "--platform",
        "android",
        "--arch",
        "arm64",
        "--kind",
        "android",
        "--version",
        VERSION,
        "--signed",
        "false",
        "--verified",
        "false",
        "--signing-kind",
        "debug-keystore",
        "--updater-enabled",
        "false",
        "--files",
        file.path,
      ],
      {
        env: {
          ...process.env,
          GITHUB_REPOSITORY: REPOSITORY,
          GITHUB_RUN_ID: String(RUN_ID),
          GITHUB_RUN_ATTEMPT: "1",
          GITHUB_EVENT_NAME: "workflow_dispatch",
          GITHUB_REF: "refs/heads/chaos",
          GITHUB_SHA: SHA,
        },
        stdio: "pipe",
      },
    );
    const metadata = JSON.parse(NodeFS.readFileSync(output, "utf8"));
    expect(metadata.artifact).toEqual({
      name: REQUIRED_ARTIFACTS.android,
      platform: "android",
      arch: "arm64",
      kind: "android",
    });
    expect(metadata.signed).toBe(false);
    expect(metadata.signing).toEqual({ kind: "debug-keystore", verified: false });
    expect(metadata.updater.enabled).toBe(false);
    expect(metadata.files).toEqual([{ name: file.name, size: file.size, sha256: file.sha256 }]);
  });

  it("dry-runs a staged release without a token or network calls", async () => {
    const { plan, stagedDir } = await prepareStaged();
    const output = NodeChildProcess.execFileSync(
      process.execPath,
      [
        SCRIPT_PATH,
        "publish",
        "--repo",
        REPOSITORY,
        "--staged-dir",
        stagedDir,
        "--plan",
        NodePath.join(stagedDir, RELEASE_PLAN_FILE),
        "--dry-run",
      ],
      {
        env: { ...process.env, GH_TOKEN: "" },
        encoding: "utf8",
      },
    );
    const result = JSON.parse(output);
    expect(result.action).toBe("dry-run");
    expect(result.tag).toBe(plan.tag);
    expect(result.verifiedFiles).toBe(plan.files.length);
    expect(result.updaterEnabled).toBe(false);
    expect(result.files.map((file) => file.name)).toEqual(plan.files.map((file) => file.name));
  });
});
