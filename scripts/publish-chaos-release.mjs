#!/usr/bin/env node

import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";
import * as NodeURL from "node:url";

export const REPOSITORY = "chaos-03x/chaos-code";
export const WORKFLOW_PATH = ".github/workflows/chaos-ci.yml";
export const WORKFLOW_NAME = "Chaos CI";
export const METADATA_FILE = "chaos-artifact-metadata.json";
export const CHECKSUMS_FILE = "SHA256SUMS";
export const RELEASE_PLAN_FILE = "release-plan.json";
export const CLI_ARCHIVE_PLATFORM_KEY = "linux-x64";

export const REQUIRED_ARTIFACTS = {
  linux: "chaos-linux-x64-runtime",
  android: "chaos-android-standalone-apk",
  mac: "chaos-desktop-mac-x64",
  win: "chaos-desktop-win-x64",
};

export const REQUIRED_JOBS = [
  "Node 26 Linux server bundle",
  "Android standalone APK",
  "Desktop macOS x64",
  "Desktop Windows x64",
  "Chaos CI Check",
];

const VERSION_PATTERN = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;
const SHA256_PATTERN = /^[0-9a-f]{64}$/u;
const SHA_PATTERN = /^[0-9a-f]{40}$/u;
const SAFE_FILE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/u;
const CHECKSUM_LINE_PATTERN = /^([0-9a-f]{64})  (\S+)$/u;

const CONTENT_TYPES = {
  ".apk": "application/vnd.android.package-archive",
  ".blockmap": "application/octet-stream",
  ".dmg": "application/x-apple-diskimage",
  ".exe": "application/x-msdos-program",
  ".gz": "application/gzip",
  ".json": "application/json",
  ".yml": "text/yaml",
  ".zip": "application/zip",
};

export class PublishError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = "PublishError";
  }
}

function fail(message) {
  throw new PublishError(message);
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseBoolean(value, name) {
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  fail(`${name} must be true or false.`);
}

function readJson(filePath, label = filePath) {
  let text;
  try {
    text = NodeFS.readFileSync(filePath, "utf8");
  } catch (cause) {
    fail(`Could not read ${label}: ${cause.message}`);
  }
  try {
    return JSON.parse(text);
  } catch (cause) {
    fail(`Invalid JSON in ${label}: ${cause.message}`);
  }
}

function writeJson(filePath, value) {
  NodeFS.mkdirSync(NodePath.dirname(filePath), { recursive: true });
  NodeFS.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

function hashFileSync(filePath, algorithm, encoding) {
  const hash = NodeCrypto.createHash(algorithm);
  const descriptor = NodeFS.openSync(filePath, "r");
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    for (;;) {
      const bytesRead = NodeFS.readSync(descriptor, buffer, 0, buffer.length, null);
      if (bytesRead <= 0) break;
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    NodeFS.closeSync(descriptor);
  }
  return hash.digest(encoding);
}

export function sha256FileSync(filePath) {
  return hashFileSync(filePath, "sha256", "hex");
}

export function sha512FileBase64Sync(filePath) {
  return hashFileSync(filePath, "sha512", "base64");
}

function assertSafeFileName(name, label = "file name") {
  if (
    typeof name !== "string" ||
    name.length === 0 ||
    name === "." ||
    name === ".." ||
    !SAFE_FILE_NAME_PATTERN.test(name) ||
    NodePath.basename(name) !== name
  ) {
    fail(`Unsafe ${label}: ${JSON.stringify(name)}`);
  }
  return name;
}

export function assertReleaseVersion(version) {
  if (typeof version !== "string" || !VERSION_PATTERN.test(version)) {
    fail(`Unsupported release version: ${JSON.stringify(version)}`);
  }
  if (/-preview\.\d{8}\.\d+$/u.test(version) || /-pr\./u.test(version)) {
    fail(`Preview version ${version} is not supported by Chaos Publish.`);
  }
  return version;
}

export function versionChannel(version) {
  assertReleaseVersion(version);
  if (/^[0-9]+\.[0-9]+\.[0-9]+-nightly\.\d{8}\.\d+$/u.test(version)) return "nightly";
  return "stable";
}

export function desktopUpdateChannel(version) {
  return versionChannel(version) === "nightly" ? "nightly" : "latest";
}

export function isPrereleaseVersion(version) {
  return version.includes("-") || versionChannel(version) !== "stable";
}

export function cliArchiveFileName(version, platformKey = CLI_ARCHIVE_PLATFORM_KEY) {
  return `chaos-${version}-${platformKey}.${platformKey.startsWith("win32") ? "zip" : "tar.gz"}`;
}

export function expectedReleaseNames(version) {
  assertReleaseVersion(version);
  const updaterChannel = desktopUpdateChannel(version);
  return {
    mac: {
      dmg: `Chaos-${version}-x64.dmg`,
      zip: `Chaos-${version}-x64.zip`,
      manifest: `${updaterChannel}-mac.yml`,
      blockmaps: [`Chaos-${version}-x64.dmg.blockmap`, `Chaos-${version}-x64.zip.blockmap`],
    },
    win: {
      exe: `Chaos-${version}-x64.exe`,
      manifest: `${updaterChannel}.yml`,
      blockmaps: [`Chaos-${version}-x64.exe.blockmap`],
    },
    linux: {
      archive: cliArchiveFileName(version, CLI_ARCHIVE_PLATFORM_KEY),
    },
    android: {
      apk: `Chaos-${version}-android.apk`,
    },
    checksums: CHECKSUMS_FILE,
    metadata: `Chaos-${version}-metadata.json`,
  };
}

export function parseChecksums(text) {
  const checksums = new Map();
  for (const line of text.split(/\r?\n/u)) {
    const match = /^([0-9a-fA-F]{64})\s+\*?(\S.*)$/u.exec(line.trim());
    if (match?.[1] !== undefined && match[2] !== undefined) {
      checksums.set(match[2], match[1].toLowerCase());
    }
  }
  return checksums;
}

function parseChecksumLines(text, label = CHECKSUMS_FILE) {
  const lines = text.split(/\r?\n/u);
  if (lines.at(-1) === "") lines.pop();
  const checksums = new Map();
  for (const [index, line] of lines.entries()) {
    const match = CHECKSUM_LINE_PATTERN.exec(line);
    if (!match) fail(`${label}:${index + 1}: expected '<sha256>  <file>'`);
    const [, digest, name] = match;
    assertSafeFileName(name, `${label} file name`);
    if (checksums.has(name)) fail(`${label}: duplicate entry for ${name}`);
    checksums.set(name, digest);
  }
  return checksums;
}

export function parseUpdateManifest(text, fileName = "update manifest") {
  const top = {};
  let currentList = null;
  let currentItem = null;
  const lines = text.split(/\r?\n/u);
  for (const [index, rawLine] of lines.entries()) {
    if (!rawLine.trim() || rawLine.trimStart().startsWith("#")) continue;
    if (rawLine.includes("\t")) fail(`${fileName}:${index + 1}: tabs are not supported`);
    const indent = rawLine.length - rawLine.trimStart().length;
    const line = rawLine.trim();
    if (indent === 0) {
      const match = /^([A-Za-z0-9_.-]+):(?:[ \t]+(.*))?$/u.exec(line);
      if (!match) fail(`${fileName}:${index + 1}: invalid top-level line`);
      const key = match[1];
      const rest = (match[2] ?? "").trim();
      if (key === "files" || key === "packages") {
        if (rest !== "" && rest !== "[]")
          fail(`${fileName}:${index + 1}: unsupported inline ${key}`);
        top[key] = [];
        currentList = key;
        currentItem = null;
      } else {
        top[key] = parseYamlScalar(rest);
        currentList = null;
        currentItem = null;
      }
      continue;
    }
    if (currentList === null) fail(`${fileName}:${index + 1}: unexpected indentation`);
    if (line.startsWith("- ")) {
      const body = line.slice(2).trim();
      const colon = body.indexOf(":");
      if (colon <= 0) fail(`${fileName}:${index + 1}: invalid list item`);
      currentItem = { [body.slice(0, colon).trim()]: parseYamlScalar(body.slice(colon + 1)) };
      top[currentList].push(currentItem);
      continue;
    }
    if (currentItem === null) fail(`${fileName}:${index + 1}: list property without an item`);
    const colon = line.indexOf(":");
    if (colon <= 0) fail(`${fileName}:${index + 1}: invalid list property`);
    currentItem[line.slice(0, colon).trim()] = parseYamlScalar(line.slice(colon + 1));
  }
  return top;
}

function parseYamlScalar(raw) {
  const value = raw.trim();
  if (value.length === 0) return "";
  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
    return value.slice(1, -1).replaceAll("''", "'");
  }
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    try {
      return JSON.parse(value);
    } catch {
      return value.slice(1, -1);
    }
  }
  if (value === "null" || value === "~") return null;
  if (value === "true") return true;
  if (value === "false") return false;
  if (/^-?[0-9]+$/u.test(value)) return Number(value);
  return value;
}

export function validateUpdateManifest({ text, fileName, version, platform, filesByName }) {
  const manifest = parseUpdateManifest(text, fileName);
  if (manifest.version !== version) {
    fail(`${fileName}: version ${JSON.stringify(manifest.version)} does not match ${version}`);
  }
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
    fail(`${fileName}: files must be a non-empty list`);
  }
  const seen = new Set();
  for (const entry of manifest.files) {
    if (typeof entry !== "object" || entry === null || typeof entry.url !== "string") {
      fail(`${fileName}: every files entry needs a url`);
    }
    assertSafeFileName(entry.url, `${fileName} file url`);
    if (seen.has(entry.url)) fail(`${fileName}: duplicate files entry ${entry.url}`);
    seen.add(entry.url);
    const staged = filesByName.get(entry.url);
    if (!staged) fail(`${fileName} references ${entry.url}, which is not being published`);
    if (typeof entry.sha512 !== "string" || entry.sha512.length === 0) {
      fail(`${fileName}: ${entry.url} is missing sha512`);
    }
    if (sha512FileBase64Sync(staged.path) !== entry.sha512) {
      fail(`${fileName}: sha512 mismatch for ${entry.url}`);
    }
    if (entry.size !== undefined && entry.size !== null && Number(entry.size) !== staged.size) {
      fail(`${fileName}: size mismatch for ${entry.url}`);
    }
  }
  const requiredMain =
    platform === "darwin" ? `Chaos-${version}-x64.zip` : `Chaos-${version}-x64.exe`;
  if (!seen.has(requiredMain)) {
    fail(`${fileName}: missing updater payload ${requiredMain}`);
  }
  if (manifest.path !== undefined && manifest.path !== null) {
    if (typeof manifest.path !== "string") fail(`${fileName}: path must be a string`);
    assertSafeFileName(manifest.path, `${fileName} path`);
    if (manifest.path !== requiredMain) {
      fail(`${fileName}: path ${manifest.path} is not the ${requiredMain} updater payload`);
    }
    const staged = filesByName.get(manifest.path);
    if (!staged) fail(`${fileName}: path ${manifest.path} is not being published`);
    if (manifest.sha512 !== undefined && manifest.sha512 !== null) {
      if (typeof manifest.sha512 !== "string") fail(`${fileName}: sha512 must be a string`);
      if (sha512FileBase64Sync(staged.path) !== manifest.sha512) {
        fail(`${fileName}: top-level sha512 mismatch for ${manifest.path}`);
      }
    }
  }
  return manifest;
}

function buildArtifactSource(env = process.env) {
  const repository = env.GITHUB_REPOSITORY?.trim() || REPOSITORY;
  const workflow = env.GITHUB_WORKFLOW?.trim() || WORKFLOW_NAME;
  const runId = Number(env.GITHUB_RUN_ID);
  const runAttempt = Number(env.GITHUB_RUN_ATTEMPT || "1");
  const event = env.GITHUB_EVENT_NAME?.trim() ?? "";
  const ref = env.GITHUB_REF?.trim() ?? "";
  const sha = env.GITHUB_SHA?.trim() ?? "";
  if (!Number.isSafeInteger(runId) || runId <= 0) fail("GITHUB_RUN_ID is required.");
  if (!Number.isSafeInteger(runAttempt) || runAttempt <= 0) fail("GITHUB_RUN_ATTEMPT is invalid.");
  if (!event) fail("GITHUB_EVENT_NAME is required.");
  if (!ref.startsWith("refs/")) fail("GITHUB_REF is required.");
  if (!SHA_PATTERN.test(sha)) fail("GITHUB_SHA is invalid.");
  return {
    repository,
    workflow: WORKFLOW_PATH,
    workflowName: workflow,
    runId,
    runAttempt,
    event,
    ref,
    sha,
  };
}

export function buildArtifactMetadata(input) {
  const version = assertReleaseVersion(input.version);
  const { kind, platform, arch } = input;
  const signed = parseBoolean(input.signed, "signed");
  const verified = parseBoolean(input.verified, "verified");
  if (signed && !verified) fail("Signed artifacts must be verified before metadata is written.");
  if (verified && !signed) fail("Verified artifacts must be signed.");
  const allowedKinds = {
    desktop: new Set(["darwin", "win32"]),
    cli: new Set(["linux"]),
    android: new Set(["android"]),
  };
  if (!allowedKinds[kind]?.has(platform)) {
    fail(`Unsupported artifact platform/kind: ${platform}/${kind}`);
  }
  const expectedSigningKind =
    kind === "desktop"
      ? platform === "darwin"
        ? "apple-developer-id"
        : "azure-trusted-signing"
      : kind === "android"
        ? "debug-keystore"
        : "none";
  const signingKind =
    input.signingKind ??
    (signed ? expectedSigningKind : kind === "android" ? "debug-keystore" : "none");
  if (kind === "desktop") {
    if (signed && signingKind !== expectedSigningKind) {
      fail(`Signed ${platform} artifacts must use signing kind ${expectedSigningKind}.`);
    }
    if (!signed && signingKind !== "none")
      fail(`Unsigned ${platform} artifacts must use signing kind none.`);
  } else if (kind === "android") {
    if (signed || signingKind !== "debug-keystore") {
      fail("Android standalone artifacts are debug-signed for sideloading, not production-signed.");
    }
  } else if (signed || signingKind !== "none") {
    fail("CLI archives are not production code-signed.");
  }
  const productionValid = kind === "desktop" && signed && verified;
  const updaterEnabled = parseBoolean(input.updaterEnabled ?? productionValid, "updater-enabled");
  if (kind !== "desktop" && updaterEnabled)
    fail(`${kind} artifacts cannot enable desktop updater metadata.`);
  if (updaterEnabled !== productionValid) {
    fail("updater-enabled must be true only for signed, verified desktop artifacts.");
  }
  const filePaths = Array.isArray(input.files) ? input.files : [input.files];
  if (
    filePaths.length === 0 ||
    filePaths.some((file) => typeof file !== "string" || file.length === 0)
  ) {
    fail("At least one artifact file is required.");
  }
  const files = filePaths
    .map((filePath) => {
      const name = assertSafeFileName(NodePath.basename(filePath), "artifact file name");
      const stat = NodeFS.statSync(filePath);
      if (!stat.isFile()) fail(`Artifact input is not a file: ${filePath}`);
      return { name, size: stat.size, sha256: sha256FileSync(filePath) };
    })
    .toSorted((left, right) => left.name.localeCompare(right.name));
  const names = new Set(files.map((file) => file.name));
  if (names.size !== files.length) fail("Artifact files must have unique basenames.");
  const source = input.source;
  if (source.repository !== REPOSITORY) fail(`Artifact repository must be ${REPOSITORY}.`);
  if (source.workflow !== WORKFLOW_PATH) fail(`Artifact workflow must be ${WORKFLOW_PATH}.`);
  if (!Number.isSafeInteger(source.runId) || source.runId <= 0) fail("Artifact runId is invalid.");
  if (!Number.isSafeInteger(source.runAttempt) || source.runAttempt <= 0)
    fail("Artifact runAttempt is invalid.");
  if (!source.event) fail("Artifact event is required.");
  if (!source.ref.startsWith("refs/")) fail("Artifact ref is invalid.");
  if (!SHA_PATTERN.test(source.sha)) fail("Artifact sha is invalid.");
  return {
    schemaVersion: 1,
    version,
    source: {
      repository: source.repository,
      workflow: source.workflow,
      runId: source.runId,
      runAttempt: source.runAttempt,
      event: source.event,
      ref: source.ref,
      sha: source.sha,
    },
    artifact: {
      name: input.artifactName,
      platform,
      arch,
      kind,
    },
    signed,
    signing: {
      kind: signingKind,
      verified,
    },
    updater: {
      enabled: updaterEnabled,
      channel: desktopUpdateChannel(version),
      reason: updaterEnabled
        ? null
        : kind === "desktop"
          ? "desktop artifact is not production-signed"
          : null,
    },
    files,
  };
}

export function validateArtifactMetadata(
  metadata,
  { repo, source, artifactName, platform, arch, kind, version },
) {
  if (typeof metadata !== "object" || metadata === null)
    fail("Artifact metadata must be an object.");
  if (metadata.schemaVersion !== 1) fail("Unsupported artifact metadata schemaVersion.");
  if (metadata.version !== version) fail("Artifact metadata version mismatch.");
  const metaSource = metadata.source;
  if (typeof metaSource !== "object" || metaSource === null)
    fail("Artifact metadata source is missing.");
  if (metaSource.repository !== repo) fail("Artifact metadata repository mismatch.");
  if (metaSource.workflow !== WORKFLOW_PATH) fail("Artifact metadata workflow mismatch.");
  if (String(metaSource.runId) !== String(source.run.id)) fail("Artifact metadata runId mismatch.");
  if (Number(metaSource.runAttempt) !== Number(source.run.attempt)) {
    fail("Artifact metadata runAttempt mismatch.");
  }
  if (metaSource.event !== source.run.event) fail("Artifact metadata event mismatch.");
  if (metaSource.ref !== source.run.ref) fail("Artifact metadata ref mismatch.");
  if (metaSource.sha !== source.run.sha) fail("Artifact metadata sha mismatch.");
  if (typeof metadata.artifact !== "object" || metadata.artifact === null)
    fail("Artifact metadata artifact is missing.");
  if (metadata.artifact.name !== artifactName) fail("Artifact metadata artifact name mismatch.");
  if (metadata.artifact.platform !== platform) fail("Artifact metadata platform mismatch.");
  if (metadata.artifact.arch !== arch) fail("Artifact metadata arch mismatch.");
  if (metadata.artifact.kind !== kind) fail("Artifact metadata kind mismatch.");
  if (typeof metadata.signed !== "boolean") fail("Artifact metadata signed flag is invalid.");
  if (typeof metadata.signing !== "object" || metadata.signing === null)
    fail("Artifact metadata signing is missing.");
  if (typeof metadata.signing.kind !== "string" || typeof metadata.signing.verified !== "boolean") {
    fail("Artifact metadata signing fields are invalid.");
  }
  if (typeof metadata.updater !== "object" || metadata.updater === null)
    fail("Artifact metadata updater is missing.");
  if (typeof metadata.updater.enabled !== "boolean")
    fail("Artifact metadata updater.enabled is invalid.");
  if (metadata.signed && !metadata.signing.verified)
    fail("Artifact metadata marks signed without verification.");
  if (metadata.signing.verified && !metadata.signed)
    fail("Artifact metadata marks verified without signing.");
  const expectedSigningKind =
    kind === "desktop"
      ? platform === "darwin"
        ? "apple-developer-id"
        : "azure-trusted-signing"
      : kind === "android"
        ? "debug-keystore"
        : "none";
  if (kind === "desktop") {
    if (metadata.signed && metadata.signing.kind !== expectedSigningKind) {
      fail(`Signed ${platform} metadata must use signing kind ${expectedSigningKind}.`);
    }
    if (!metadata.signed && metadata.signing.kind !== "none") {
      fail(`Unsigned ${platform} metadata must use signing kind none.`);
    }
  } else if (metadata.signed || metadata.signing.verified) {
    fail(`${kind} metadata must not mark production signing.`);
  } else if (metadata.signing.kind !== expectedSigningKind) {
    fail(`${kind} metadata must use signing kind ${expectedSigningKind}.`);
  }
  const productionValid = kind === "desktop" && metadata.signed && metadata.signing.verified;
  if (metadata.updater.enabled !== productionValid) {
    fail("Artifact metadata updater.enabled does not match production signing state.");
  }
  if (!Array.isArray(metadata.files) || metadata.files.length === 0) {
    fail("Artifact metadata files must be a non-empty list.");
  }
  const seen = new Set();
  for (const file of metadata.files) {
    if (typeof file !== "object" || file === null) fail("Artifact metadata file entry is invalid.");
    const name = assertSafeFileName(file.name, "metadata file name");
    if (name === METADATA_FILE) fail("Artifact metadata must not list itself.");
    if (seen.has(name)) fail(`Artifact metadata has duplicate file ${name}`);
    seen.add(name);
    if (!Number.isSafeInteger(file.size) || file.size < 0)
      fail(`Artifact metadata size is invalid for ${name}`);
    if (typeof file.sha256 !== "string" || !SHA256_PATTERN.test(file.sha256)) {
      fail(`Artifact metadata sha256 is invalid for ${name}`);
    }
  }
  return metadata;
}

const ARTIFACT_SPECS = [
  {
    key: "linux",
    artifactName: REQUIRED_ARTIFACTS.linux,
    platform: "linux",
    arch: "x64",
    kind: "cli",
    required: (names) => [names.linux.archive],
    allowed: (names) => [names.linux.archive],
  },
  {
    key: "android",
    artifactName: REQUIRED_ARTIFACTS.android,
    platform: "android",
    arch: "arm64",
    kind: "android",
    required: (names) => [names.android.apk],
    allowed: (names) => [names.android.apk],
  },
  {
    key: "mac",
    artifactName: REQUIRED_ARTIFACTS.mac,
    platform: "darwin",
    arch: "x64",
    kind: "desktop",
    required: (names) => [names.mac.dmg, names.mac.zip],
    allowed: (names) => [names.mac.dmg, names.mac.zip, ...names.mac.blockmaps, names.mac.manifest],
  },
  {
    key: "win",
    artifactName: REQUIRED_ARTIFACTS.win,
    platform: "win32",
    arch: "x64",
    kind: "desktop",
    required: (names) => [names.win.exe],
    allowed: (names) => [names.win.exe, ...names.win.blockmaps, names.win.manifest],
  },
];

function collectFilesRecursive(root) {
  if (!NodeFS.existsSync(root)) fail(`Artifact directory not found: ${root}`);
  if (!NodeFS.statSync(root).isDirectory()) fail(`Artifact path is not a directory: ${root}`);
  const result = new Map();
  const stack = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of NodeFS.readdirSync(current, { withFileTypes: true })) {
      const fullPath = NodePath.join(current, entry.name);
      if (entry.isSymbolicLink()) fail(`Artifact contains an unsupported symlink: ${fullPath}`);
      if (entry.isDirectory()) {
        stack.push(fullPath);
        continue;
      }
      if (!entry.isFile()) fail(`Artifact contains an unsupported entry: ${fullPath}`);
      const name = assertSafeFileName(entry.name, "artifact file name");
      if (result.has(name)) fail(`Artifact contains duplicate file name: ${name}`);
      result.set(name, fullPath);
    }
  }
  return result;
}

function inspectSourceArtifact({ dir, spec, repo, source, version }) {
  const allFiles = collectFilesRecursive(dir);
  const metadataPath = allFiles.get(METADATA_FILE);
  if (!metadataPath) fail(`${spec.artifactName} artifact is missing ${METADATA_FILE}.`);
  const metadata = validateArtifactMetadata(
    readJson(metadataPath, `${spec.artifactName}/${METADATA_FILE}`),
    {
      repo,
      source,
      artifactName: spec.artifactName,
      platform: spec.platform,
      arch: spec.arch,
      kind: spec.kind,
      version,
    },
  );
  const payloadPaths = new Map([...allFiles].filter(([name]) => name !== METADATA_FILE));
  const metadataNames = new Set(metadata.files.map((file) => file.name));
  if (metadataNames.size !== payloadPaths.size) {
    fail(`${spec.artifactName} artifact files do not match ${METADATA_FILE}.`);
  }
  const files = new Map();
  for (const expected of metadata.files) {
    const filePath = payloadPaths.get(expected.name);
    if (!filePath) fail(`${spec.artifactName} artifact is missing ${expected.name}.`);
    const stat = NodeFS.statSync(filePath);
    if (!stat.isFile()) fail(`${spec.artifactName} artifact entry is not a file: ${expected.name}`);
    if (stat.size !== expected.size)
      fail(`${spec.artifactName}/${expected.name} size does not match metadata.`);
    const sha256 = sha256FileSync(filePath);
    if (sha256 !== expected.sha256)
      fail(`${spec.artifactName}/${expected.name} sha256 does not match metadata.`);
    files.set(expected.name, { name: expected.name, path: filePath, size: stat.size, sha256 });
  }
  for (const name of payloadPaths.keys()) {
    if (!metadataNames.has(name)) fail(`${spec.artifactName} artifact has unlisted file ${name}.`);
  }
  const names = expectedReleaseNames(version);
  const allowed = new Set(spec.allowed(names));
  for (const name of files.keys()) {
    if (!allowed.has(name)) fail(`${spec.artifactName} artifact has unexpected file ${name}.`);
  }
  for (const name of spec.required(names)) {
    if (!files.has(name)) fail(`${spec.artifactName} artifact is missing ${name}.`);
  }
  return { metadata, files, names };
}

function validateSourceForStaging(source, repo) {
  if (typeof source !== "object" || source === null) fail("Source run description is required.");
  if (source.repository !== repo) fail("Source repository mismatch.");
  if (repo !== REPOSITORY) fail(`Chaos Publish only publishes ${REPOSITORY}.`);
  const version = assertReleaseVersion(source.version);
  if (source.tag !== `v${version}`) fail("Source tag does not match version.");
  if (source.versionChannel !== versionChannel(version))
    fail("Source versionChannel does not match version.");
  if (source.desktopUpdateChannel !== desktopUpdateChannel(version)) {
    fail("Source desktopUpdateChannel does not match version.");
  }
  if (source.prerelease !== isPrereleaseVersion(version))
    fail("Source prerelease flag does not match version.");
  const run = source.run;
  if (typeof run !== "object" || run === null) fail("Source run details are missing.");
  if (!Number.isSafeInteger(run.id) || run.id <= 0) fail("Source run id is invalid.");
  if (!Number.isSafeInteger(run.attempt) || run.attempt <= 0)
    fail("Source run attempt is invalid.");
  if (typeof run.event !== "string" || run.event.length === 0) fail("Source run event is invalid.");
  if (typeof run.ref !== "string" || !run.ref.startsWith("refs/heads/"))
    fail("Source run ref is invalid.");
  if (typeof run.headBranch !== "string" || run.headBranch.length === 0)
    fail("Source head branch is invalid.");
  if (!SHA_PATTERN.test(run.sha)) fail("Source run sha is invalid.");
  if (typeof run.url !== "string" || run.url.length === 0) fail("Source run url is invalid.");
  return version;
}

function validatePlanSource(source, repo, expectedSource) {
  validateSourceForStaging(source, repo);
  if (expectedSource) {
    if (source.repository !== expectedSource.repository) fail("Release plan repository mismatch.");
    if (source.version !== expectedSource.version) fail("Release plan version mismatch.");
    if (source.tag !== expectedSource.tag) fail("Release plan tag mismatch.");
    if (source.versionChannel !== expectedSource.versionChannel)
      fail("Release plan channel mismatch.");
    if (source.desktopUpdateChannel !== expectedSource.desktopUpdateChannel) {
      fail("Release plan updater channel mismatch.");
    }
    if (source.prerelease !== expectedSource.prerelease) fail("Release plan prerelease mismatch.");
    for (const field of ["id", "attempt", "event", "ref", "headBranch", "sha", "url"]) {
      if (source.run[field] !== expectedSource.run[field]) {
        fail(`Release plan source run ${field} mismatch.`);
      }
    }
  }
}

export function stageRelease({ repo = REPOSITORY, source, sourceDir, outDir }) {
  if (repo !== REPOSITORY) fail(`Chaos Publish only publishes ${REPOSITORY}.`);
  const version = validateSourceForStaging(source, repo);
  const names = expectedReleaseNames(version);
  const inspected = new Map();
  for (const spec of ARTIFACT_SPECS) {
    inspected.set(
      spec.key,
      inspectSourceArtifact({
        dir: NodePath.join(sourceDir, spec.key),
        spec,
        repo,
        source,
        version,
      }),
    );
  }

  const staged = new Map();
  const addStaged = (name, file, role, platform) => {
    assertSafeFileName(name, "release asset name");
    if (staged.has(name)) fail(`Duplicate release asset ${name}.`);
    staged.set(name, {
      name,
      path: file.path,
      size: file.size,
      sha256: file.sha256,
      role,
      platform,
    });
  };
  const macFiles = inspected.get("mac").files;
  const winFiles = inspected.get("win").files;
  addStaged(names.mac.dmg, macFiles.get(names.mac.dmg), "installer", "darwin-x64");
  addStaged(names.mac.zip, macFiles.get(names.mac.zip), "installer", "darwin-x64");
  addStaged(names.win.exe, winFiles.get(names.win.exe), "installer", "win32-x64");
  addStaged(
    names.linux.archive,
    inspected.get("linux").files.get(names.linux.archive),
    "cli-archive",
    "linux-x64",
  );
  addStaged(
    names.android.apk,
    inspected.get("android").files.get(names.android.apk),
    "android",
    "android",
  );

  const updaterPlatforms = {};
  const decideUpdater = (key, platformKey) => {
    const { metadata, files } = inspected.get(key);
    const platformNames = key === "mac" ? names.mac : names.win;
    const manifest = platformNames.manifest;
    const blockmaps = platformNames.blockmaps;
    const enabled =
      metadata.signed === true &&
      metadata.signing.verified === true &&
      metadata.updater.enabled === true;
    if (!enabled) {
      updaterPlatforms[platformKey] = {
        enabled: false,
        signed: metadata.signed === true,
        verified: metadata.signing.verified === true,
        manifest: null,
        blockmaps: [],
        reason: metadata.signed
          ? "desktop signing was not verified"
          : "desktop artifact is not production-signed",
      };
      return;
    }
    for (const required of [manifest, ...blockmaps]) {
      if (!files.has(required)) fail(`Signed ${key} artifact is missing ${required}.`);
    }
    validateUpdateManifest({
      text: NodeFS.readFileSync(files.get(manifest).path, "utf8"),
      fileName: manifest,
      version,
      platform: key === "mac" ? "darwin" : "win32",
      filesByName: files,
    });
    for (const blockmap of blockmaps) {
      addStaged(blockmap, files.get(blockmap), "blockmap", platformKey);
    }
    addStaged(manifest, files.get(manifest), "updater-manifest", platformKey);
    updaterPlatforms[platformKey] = {
      enabled: true,
      signed: true,
      verified: true,
      manifest,
      blockmaps,
      reason: null,
    };
  };
  decideUpdater("mac", "darwin-x64");
  decideUpdater("win", "win32-x64");

  NodeFS.rmSync(outDir, { recursive: true, force: true });
  NodeFS.mkdirSync(outDir, { recursive: true });
  const files = [];
  for (const file of staged.values()) {
    const destination = NodePath.join(outDir, file.name);
    NodeFS.copyFileSync(file.path, destination);
    const stat = NodeFS.statSync(destination);
    const sha256 = sha256FileSync(destination);
    if (stat.size !== file.size || sha256 !== file.sha256) {
      fail(`Staged file ${file.name} does not match its source bytes.`);
    }
    files.push({
      name: file.name,
      size: stat.size,
      sha256,
      role: file.role,
      ...(file.platform ? { platform: file.platform } : {}),
    });
  }

  const cliFiles = files.filter((file) => file.role === "cli-archive");
  if (cliFiles.length === 0) fail("No CLI archives were staged.");
  const checksumText = `${cliFiles.map((file) => `${file.sha256}  ${file.name}`).join("\n")}\n`;
  const checksumPath = NodePath.join(outDir, names.checksums);
  NodeFS.writeFileSync(checksumPath, checksumText);
  const parsedChecksums = parseChecksums(checksumText);
  for (const file of cliFiles) {
    if (parsedChecksums.get(file.name) !== file.sha256) {
      fail(`${CHECKSUMS_FILE} does not match ${file.name}.`);
    }
  }
  files.push({
    name: names.checksums,
    size: NodeFS.statSync(checksumPath).size,
    sha256: sha256FileSync(checksumPath),
    role: "checksums",
  });

  const updaterEnabled = Object.values(updaterPlatforms).some((platform) => platform.enabled);
  const metadataFiles = Object.values(updaterPlatforms)
    .filter((platform) => platform.enabled)
    .map((platform) => platform.manifest)
    .toSorted();
  const metadataDocument = {
    schemaVersion: 1,
    version,
    tag: `v${version}`,
    channel: versionChannel(version),
    updateChannel: desktopUpdateChannel(version),
    prerelease: isPrereleaseVersion(version),
    source: {
      repository: repo,
      workflow: WORKFLOW_PATH,
      runId: source.run.id,
      runAttempt: source.run.attempt,
      event: source.run.event,
      ref: source.run.ref,
      sha: source.run.sha,
      url: source.run.url,
    },
    updater: {
      enabled: updaterEnabled,
      channel: desktopUpdateChannel(version),
      metadataFiles,
      platforms: updaterPlatforms,
    },
    signed: {
      "darwin-x64": inspected.get("mac").metadata.signed === true,
      "win32-x64": inspected.get("win").metadata.signed === true,
      android: false,
    },
    verified: {
      "darwin-x64": inspected.get("mac").metadata.signing.verified === true,
      "win32-x64": inspected.get("win").metadata.signing.verified === true,
      android: false,
    },
    files: files.map((file) => ({ ...file })),
  };
  const metadataPath = NodePath.join(outDir, names.metadata);
  writeJson(metadataPath, metadataDocument);
  files.push({
    name: names.metadata,
    size: NodeFS.statSync(metadataPath).size,
    sha256: sha256FileSync(metadataPath),
    role: "metadata",
  });

  const plan = {
    schemaVersion: 1,
    repository: repo,
    version,
    tag: `v${version}`,
    name: `Chaos ${version}`,
    channel: versionChannel(version),
    updateChannel: desktopUpdateChannel(version),
    prerelease: isPrereleaseVersion(version),
    makeLatest: isPrereleaseVersion(version) ? "false" : "true",
    source,
    updater: metadataDocument.updater,
    signed: metadataDocument.signed,
    verified: metadataDocument.verified,
    files,
  };
  writeJson(NodePath.join(outDir, RELEASE_PLAN_FILE), plan);
  validateReleasePlan({ repo, plan, stagedDir: outDir });
  return plan;
}

function assertPlanBoolean(value, label) {
  if (typeof value !== "boolean") fail(`Release plan ${label} must be a boolean.`);
  return value;
}

export function validateReleasePlan({ repo, plan, stagedDir, source }) {
  if (repo !== REPOSITORY) fail(`Chaos Publish only publishes ${REPOSITORY}.`);
  if (typeof plan !== "object" || plan === null) fail("Release plan must be an object.");
  if (plan.schemaVersion !== 1) fail("Unsupported release plan schemaVersion.");
  if (plan.repository !== repo) fail("Release plan repository mismatch.");
  const version = assertReleaseVersion(plan.version);
  if (plan.tag !== `v${version}`) fail("Release plan tag mismatch.");
  if (plan.name !== `Chaos ${version}`) fail("Release plan name mismatch.");
  if (plan.channel !== versionChannel(version)) fail("Release plan channel mismatch.");
  if (plan.updateChannel !== desktopUpdateChannel(version))
    fail("Release plan updateChannel mismatch.");
  const prerelease = assertPlanBoolean(plan.prerelease, "prerelease");
  if (prerelease !== isPrereleaseVersion(version)) fail("Release plan prerelease flag mismatch.");
  if (plan.makeLatest !== (prerelease ? "false" : "true"))
    fail("Release plan makeLatest mismatch.");
  validatePlanSource(plan.source, repo, source);

  const names = expectedReleaseNames(version);
  if (typeof plan.updater !== "object" || plan.updater === null)
    fail("Release plan updater is missing.");
  if (plan.updater.channel !== desktopUpdateChannel(version))
    fail("Release plan updater channel mismatch.");
  const platforms = plan.updater.platforms;
  if (typeof platforms !== "object" || platforms === null)
    fail("Release plan updater platforms are missing.");
  const macPlatform = platforms["darwin-x64"];
  const winPlatform = platforms["win32-x64"];
  for (const [platformKey, platform] of [
    ["darwin-x64", macPlatform],
    ["win32-x64", winPlatform],
  ]) {
    if (typeof platform !== "object" || platform === null)
      fail(`Release plan is missing ${platformKey} updater state.`);
    if (typeof platform.enabled !== "boolean")
      fail(`Release plan ${platformKey} updater.enabled is invalid.`);
    if (typeof platform.signed !== "boolean" || typeof platform.verified !== "boolean") {
      fail(`Release plan ${platformKey} signing flags are invalid.`);
    }
    if (platform.enabled && (!platform.signed || !platform.verified)) {
      fail(`Release plan ${platformKey} cannot enable updater metadata without verified signing.`);
    }
    if (!platform.enabled && (platform.signed || platform.verified)) {
      fail(`Release plan ${platformKey} disables updater metadata despite verified signing.`);
    }
  }
  if (typeof plan.signed !== "object" || plan.signed === null)
    fail("Release plan signed flags are missing.");
  if (typeof plan.verified !== "object" || plan.verified === null)
    fail("Release plan verified flags are missing.");
  for (const platformKey of ["darwin-x64", "win32-x64"]) {
    const platform = platforms[platformKey];
    if (
      plan.signed[platformKey] !== platform.signed ||
      plan.verified[platformKey] !== platform.verified
    ) {
      fail(`Release plan ${platformKey} signing flags do not match updater state.`);
    }
  }
  if (plan.signed.android !== false || plan.verified.android !== false) {
    fail("Release plan Android signing flags must be false.");
  }
  const updaterEnabled = macPlatform.enabled || winPlatform.enabled;
  if (plan.updater.enabled !== updaterEnabled) fail("Release plan updater.enabled mismatch.");
  const expectedMetadataFiles = [
    ...(macPlatform.enabled ? [names.mac.manifest] : []),
    ...(winPlatform.enabled ? [names.win.manifest] : []),
  ].toSorted();
  if (
    !Array.isArray(plan.updater.metadataFiles) ||
    plan.updater.metadataFiles.length !== expectedMetadataFiles.length ||
    plan.updater.metadataFiles.some((file, index) => file !== expectedMetadataFiles[index])
  ) {
    fail("Release plan updater.metadataFiles mismatch.");
  }

  if (!Array.isArray(plan.files) || plan.files.length === 0)
    fail("Release plan files must be a non-empty list.");
  const directoryEntries = NodeFS.readdirSync(stagedDir, { withFileTypes: true });
  for (const entry of directoryEntries) {
    if (!entry.isFile()) fail(`Staged release contains a non-file entry: ${entry.name}`);
  }
  const allowedRoles = new Set([
    "installer",
    "cli-archive",
    "android",
    "blockmap",
    "updater-manifest",
    "checksums",
    "metadata",
  ]);
  const files = new Map();
  for (const file of plan.files) {
    if (typeof file !== "object" || file === null) fail("Release plan file entry is invalid.");
    const name = assertSafeFileName(file.name, "release plan file name");
    if (files.has(name)) fail(`Release plan has duplicate file ${name}`);
    if (!allowedRoles.has(file.role))
      fail(`Release plan has unsupported role ${file.role} for ${name}.`);
    if (!Number.isSafeInteger(file.size) || file.size < 0)
      fail(`Release plan size is invalid for ${name}.`);
    if (typeof file.sha256 !== "string" || !SHA256_PATTERN.test(file.sha256)) {
      fail(`Release plan sha256 is invalid for ${name}.`);
    }
    const filePath = NodePath.join(stagedDir, name);
    if (!NodeFS.existsSync(filePath) || !NodeFS.statSync(filePath).isFile()) {
      fail(`Staged release is missing ${name}.`);
    }
    const stat = NodeFS.statSync(filePath);
    if (stat.size !== file.size) fail(`Staged file ${name} size does not match the plan.`);
    const sha256 = sha256FileSync(filePath);
    if (sha256 !== file.sha256) fail(`Staged file ${name} sha256 does not match the plan.`);
    files.set(name, { ...file, path: filePath });
  }
  if (!NodeFS.existsSync(NodePath.join(stagedDir, RELEASE_PLAN_FILE))) {
    fail(`Staged release is missing ${RELEASE_PLAN_FILE}.`);
  }
  const allowedFileNames = new Set([...files.keys(), RELEASE_PLAN_FILE]);
  for (const entry of directoryEntries) {
    if (!allowedFileNames.has(entry.name))
      fail(`Staged release has unexpected file ${entry.name}.`);
  }

  const expectedManual = new Map([
    [names.mac.dmg, "installer"],
    [names.mac.zip, "installer"],
    [names.win.exe, "installer"],
    [names.linux.archive, "cli-archive"],
    [names.android.apk, "android"],
  ]);
  for (const [name, role] of expectedManual) {
    if (!files.has(name)) fail(`Release plan is missing ${name}.`);
    if (files.get(name).role !== role) fail(`Release plan role mismatch for ${name}.`);
  }
  const expectedUpdaterFiles = [];
  if (macPlatform.enabled) {
    if (macPlatform.manifest !== names.mac.manifest) fail("macOS updater manifest name mismatch.");
    if (
      !Array.isArray(macPlatform.blockmaps) ||
      macPlatform.blockmaps.length !== names.mac.blockmaps.length ||
      macPlatform.blockmaps.some((file, index) => file !== names.mac.blockmaps[index])
    ) {
      fail("macOS updater blockmap list mismatch.");
    }
    for (const name of names.mac.blockmaps) {
      expectedUpdaterFiles.push([name, "blockmap"]);
    }
    expectedUpdaterFiles.push([names.mac.manifest, "updater-manifest"]);
  } else if (macPlatform.manifest !== null || macPlatform.blockmaps?.length !== 0) {
    fail("macOS updater metadata must be empty when disabled.");
  }
  if (winPlatform.enabled) {
    if (winPlatform.manifest !== names.win.manifest)
      fail("Windows updater manifest name mismatch.");
    if (
      !Array.isArray(winPlatform.blockmaps) ||
      winPlatform.blockmaps.length !== names.win.blockmaps.length ||
      winPlatform.blockmaps.some((file, index) => file !== names.win.blockmaps[index])
    ) {
      fail("Windows updater blockmap list mismatch.");
    }
    for (const name of names.win.blockmaps) {
      expectedUpdaterFiles.push([name, "blockmap"]);
    }
    expectedUpdaterFiles.push([names.win.manifest, "updater-manifest"]);
  } else if (winPlatform.manifest !== null || winPlatform.blockmaps?.length !== 0) {
    fail("Windows updater metadata must be empty when disabled.");
  }
  for (const [name, role] of expectedUpdaterFiles) {
    if (!files.has(name)) fail(`Release plan is missing updater asset ${name}.`);
    if (files.get(name).role !== role) fail(`Release plan role mismatch for ${name}.`);
  }
  if (!files.has(names.checksums) || files.get(names.checksums).role !== "checksums") {
    fail(`Release plan is missing ${CHECKSUMS_FILE}.`);
  }
  if (!files.has(names.metadata) || files.get(names.metadata).role !== "metadata") {
    fail(`Release plan is missing ${names.metadata}.`);
  }
  const expectedNames = new Set([
    ...expectedManual.keys(),
    ...expectedUpdaterFiles.map(([name]) => name),
    names.checksums,
    names.metadata,
  ]);
  for (const name of files.keys()) {
    if (!expectedNames.has(name)) fail(`Release plan has unexpected asset ${name}.`);
  }
  if (updaterEnabled) {
    if (macPlatform.enabled) {
      validateUpdateManifest({
        text: NodeFS.readFileSync(files.get(names.mac.manifest).path, "utf8"),
        fileName: names.mac.manifest,
        version,
        platform: "darwin",
        filesByName: files,
      });
    }
    if (winPlatform.enabled) {
      validateUpdateManifest({
        text: NodeFS.readFileSync(files.get(names.win.manifest).path, "utf8"),
        fileName: names.win.manifest,
        version,
        platform: "win32",
        filesByName: files,
      });
    }
  } else if (
    [...files.keys()].some((name) => name.endsWith(".yml") || name.endsWith(".blockmap"))
  ) {
    fail("Release plan includes updater metadata while updater is disabled.");
  }

  const checksumText = NodeFS.readFileSync(files.get(names.checksums).path, "utf8");
  const checksumEntries = parseChecksumLines(checksumText);
  const cliFiles = [...files.values()].filter((file) => file.role === "cli-archive");
  if (cliFiles.length === 0) fail("Release plan has no CLI archives.");
  if (checksumEntries.size !== cliFiles.length) {
    fail(`${CHECKSUMS_FILE} must list exactly the CLI archives.`);
  }
  for (const file of cliFiles) {
    if (checksumEntries.get(file.name) !== file.sha256) {
      fail(`${CHECKSUMS_FILE} checksum mismatch for ${file.name}.`);
    }
  }
  if (!checksumEntries.has(names.linux.archive)) {
    fail(`${CHECKSUMS_FILE} is missing ${names.linux.archive}.`);
  }

  const releaseMetadata = readJson(files.get(names.metadata).path, names.metadata);
  if (releaseMetadata.schemaVersion !== 1) fail("Release metadata schemaVersion mismatch.");
  if (releaseMetadata.version !== version || releaseMetadata.tag !== plan.tag) {
    fail("Release metadata version or tag mismatch.");
  }
  if (
    releaseMetadata.channel !== plan.channel ||
    releaseMetadata.updateChannel !== plan.updateChannel
  ) {
    fail("Release metadata channel mismatch.");
  }
  if (releaseMetadata.prerelease !== plan.prerelease) fail("Release metadata prerelease mismatch.");
  if (
    releaseMetadata.source?.repository !== repo ||
    releaseMetadata.source?.workflow !== WORKFLOW_PATH ||
    String(releaseMetadata.source?.runId) !== String(plan.source.run.id) ||
    Number(releaseMetadata.source?.runAttempt) !== Number(plan.source.run.attempt) ||
    releaseMetadata.source?.event !== plan.source.run.event ||
    releaseMetadata.source?.ref !== plan.source.run.ref ||
    releaseMetadata.source?.sha !== plan.source.run.sha ||
    releaseMetadata.source?.url !== plan.source.run.url
  ) {
    fail("Release metadata source mismatch.");
  }
  if (JSON.stringify(releaseMetadata.updater) !== JSON.stringify(plan.updater)) {
    fail("Release metadata updater mismatch.");
  }
  if (
    JSON.stringify(releaseMetadata.signed) !== JSON.stringify(plan.signed) ||
    JSON.stringify(releaseMetadata.verified) !== JSON.stringify(plan.verified)
  ) {
    fail("Release metadata signing flags mismatch.");
  }
  const metadataFiles = plan.files.filter((file) => file.name !== names.metadata);
  if (
    !Array.isArray(releaseMetadata.files) ||
    releaseMetadata.files.length !== metadataFiles.length ||
    releaseMetadata.files.some((file, index) => {
      const planned = metadataFiles[index];
      return (
        file.name !== planned.name ||
        file.size !== planned.size ||
        file.sha256 !== planned.sha256 ||
        file.role !== planned.role
      );
    })
  ) {
    fail("Release metadata file list mismatch.");
  }
  return files;
}

export function renderReleaseBody(plan) {
  const version = plan.version;
  const names = expectedReleaseNames(version);
  const mac = plan.updater.platforms["darwin-x64"];
  const win = plan.updater.platforms["win32-x64"];
  const lines = [
    `Chaos ${version} release assets built from ${plan.source.run.sha} by [Chaos CI run #${plan.source.run.id}](${plan.source.run.url}).`,
  ];
  if (plan.prerelease) {
    lines.push(
      "",
      "> [!WARNING]",
      `> This is a pre-release (${version}). Stable update channels do not offer prereleases.`,
    );
  }
  lines.push(
    "",
    "## Packages",
    "",
    `- macOS Intel (x64): \`${names.mac.dmg}\`, \`${names.mac.zip}\``,
    `- Windows (x64): \`${names.win.exe}\``,
    `- Linux CLI runtime (x64): \`${names.linux.archive}\``,
    `- Android (arm64, sideload): \`${names.android.apk}\` (debug-signed, not a Play Store build)`,
    "",
    "## Checksums",
    "",
    `\`${CHECKSUMS_FILE}\` lists SHA-256 checksums for the CLI archive in the exact format used by \`chaos update\` and the installers.`,
    "",
    "## Automatic updates",
    "",
  );
  if (!mac.enabled && !win.enabled) {
    lines.push(
      "No desktop updater metadata is published for this release. The desktop packages are not production-signed and verified, so install them manually.",
    );
  } else {
    lines.push(
      `- macOS: ${mac.enabled ? `\`${mac.manifest}\`` : "manual install only"}`,
      `- Windows: ${win.enabled ? `\`${win.manifest}\`` : "manual install only"}`,
    );
  }
  return lines.join("\n");
}

export function createGitHubClient({
  token,
  apiBaseUrl = process.env.GITHUB_API_URL || "https://api.github.com",
  fetchImpl = globalThis.fetch,
  sleep = defaultSleep,
} = {}) {
  if (typeof token !== "string" || token.length === 0) fail("A GitHub token is required.");
  if (typeof fetchImpl !== "function") fail("A fetch implementation is required.");
  const baseUrl = apiBaseUrl.replace(/\/+$/u, "");
  const repoPath = (repo) =>
    `/repos/${repo
      .split("/")
      .map((part) => encodeURIComponent(part))
      .join("/")}`;

  async function request(
    method,
    pathOrUrl,
    { body, allow404 = false, retry = 3, timeoutMs = 60_000, headers = {} } = {},
  ) {
    const url =
      pathOrUrl.startsWith("http://") || pathOrUrl.startsWith("https://")
        ? pathOrUrl
        : `${baseUrl}${pathOrUrl.startsWith("/") ? "" : "/"}${pathOrUrl}`;
    for (let attempt = 1; attempt <= retry + 1; attempt++) {
      try {
        const requestHeaders = {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "User-Agent": "chaos-release-publisher",
          "X-GitHub-Api-Version": "2022-11-28",
          ...headers,
        };
        const init = {
          method,
          headers: requestHeaders,
          signal: AbortSignal.timeout(timeoutMs),
        };
        if (body !== undefined) {
          requestHeaders["Content-Type"] = "application/json";
          init.body = JSON.stringify(body);
        }
        const response = await fetchImpl(url, init);
        if (response.status >= 500 && attempt <= retry) {
          await sleep(attempt * 1000);
          continue;
        }
        if (allow404 && response.status === 404) return null;
        const text = await response.text();
        if (!response.ok) {
          let message = text.slice(0, 500);
          try {
            const parsed = JSON.parse(text);
            if (typeof parsed?.message === "string") message = parsed.message;
          } catch {
            // Non-JSON error body.
          }
          const error = new PublishError(
            `GitHub ${method} ${pathOrUrl} failed with HTTP ${response.status}: ${message}`,
          );
          error.status = response.status;
          throw error;
        }
        if (response.status === 204 || text.length === 0) return null;
        try {
          return JSON.parse(text);
        } catch (cause) {
          fail(`GitHub ${method} ${pathOrUrl} returned invalid JSON: ${cause.message}`);
        }
      } catch (error) {
        if (
          error instanceof PublishError &&
          typeof error.status === "number" &&
          error.status < 500
        ) {
          throw error;
        }
        if (attempt > retry) {
          if (error instanceof PublishError) throw error;
          throw new PublishError(`GitHub ${method} ${pathOrUrl} request failed: ${error.message}`, {
            cause: error,
          });
        }
        await sleep(attempt * 1000);
      }
    }
    fail(`GitHub ${method} ${pathOrUrl} failed after retries.`);
  }

  async function paginate(path, selectItems) {
    const results = [];
    for (let page = 1; page <= 100; page++) {
      const separator = path.includes("?") ? "&" : "?";
      const data = await request("GET", `${path}${separator}per_page=100&page=${page}`);
      const items = selectItems(data);
      results.push(...items);
      if (items.length < 100) break;
    }
    return results;
  }

  return {
    async getWorkflow(repo) {
      return request("GET", `${repoPath(repo)}/actions/workflows/chaos-ci.yml`);
    },
    async getRun(repo, runId) {
      return request("GET", `${repoPath(repo)}/actions/runs/${encodeURIComponent(String(runId))}`);
    },
    async getBranch(repo, branch) {
      return request("GET", `${repoPath(repo)}/branches/${encodeURIComponent(branch)}`);
    },
    async getCommit(repo, sha) {
      return request("GET", `${repoPath(repo)}/commits/${encodeURIComponent(sha)}`);
    },
    async getContent(repo, filePath, ref) {
      const encodedPath = filePath
        .split("/")
        .map((part) => encodeURIComponent(part))
        .join("/");
      const data = await request(
        "GET",
        `${repoPath(repo)}/contents/${encodedPath}?ref=${encodeURIComponent(ref)}`,
        { allow404: true },
      );
      if (data === null) return null;
      if (data.type !== "file" || typeof data.content !== "string") {
        fail(`GitHub contents response for ${filePath} is not a file.`);
      }
      return Buffer.from(data.content.replace(/\s+/gu, ""), "base64").toString("utf8");
    },
    async listJobs(repo, runId) {
      return paginate(
        `${repoPath(repo)}/actions/runs/${encodeURIComponent(String(runId))}/jobs`,
        (data) => {
          if (!Array.isArray(data?.jobs)) fail("GitHub jobs response has an unexpected shape.");
          return data.jobs;
        },
      );
    },
    async listRunArtifacts(repo, runId) {
      return paginate(
        `${repoPath(repo)}/actions/runs/${encodeURIComponent(String(runId))}/artifacts`,
        (data) => {
          if (!Array.isArray(data?.artifacts))
            fail("GitHub artifacts response has an unexpected shape.");
          return data.artifacts;
        },
      );
    },
    async getRef(repo, ref) {
      const encodedRef = ref
        .split("/")
        .map((part) => encodeURIComponent(part))
        .join("/");
      return request("GET", `${repoPath(repo)}/git/ref/${encodedRef}`, { allow404: true });
    },
    async getGitTag(repo, sha) {
      return request("GET", `${repoPath(repo)}/git/tags/${encodeURIComponent(sha)}`);
    },
    async listReleases(repo) {
      return paginate(`${repoPath(repo)}/releases`, (data) => {
        if (!Array.isArray(data)) fail("GitHub releases response has an unexpected shape.");
        return data;
      });
    },
    async getRelease(repo, releaseId) {
      return request("GET", `${repoPath(repo)}/releases/${encodeURIComponent(String(releaseId))}`);
    },
    async createRelease(repo, fields) {
      return request("POST", `${repoPath(repo)}/releases`, { body: fields, retry: 0 });
    },
    async updateRelease(repo, releaseId, fields) {
      return request(
        "PATCH",
        `${repoPath(repo)}/releases/${encodeURIComponent(String(releaseId))}`,
        {
          body: fields,
        },
      );
    },
    async listReleaseAssets(repo, releaseId) {
      return paginate(
        `${repoPath(repo)}/releases/${encodeURIComponent(String(releaseId))}/assets`,
        (data) => {
          if (!Array.isArray(data)) fail("GitHub release assets response has an unexpected shape.");
          return data;
        },
      );
    },
    async deleteReleaseAsset(repo, assetId) {
      await request(
        "DELETE",
        `${repoPath(repo)}/releases/assets/${encodeURIComponent(String(assetId))}`,
        {
          allow404: true,
        },
      );
    },
    async uploadReleaseAsset(release, { name, filePath, size, contentType }) {
      if (typeof release?.upload_url !== "string" || release.upload_url.length === 0) {
        fail("Release has no upload_url.");
      }
      const uploadUrl = new URL(release.upload_url.replace(/\{.*$/u, ""));
      uploadUrl.searchParams.set("name", name);
      const response = await fetchImpl(uploadUrl, {
        method: "POST",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "Content-Length": String(size),
          "Content-Type": contentType,
          "User-Agent": "chaos-release-publisher",
          "X-GitHub-Api-Version": "2022-11-28",
        },
        body: NodeStream.Readable.toWeb(NodeFS.createReadStream(filePath)),
        duplex: "half",
        signal: AbortSignal.timeout(5 * 60_000),
      });
      const text = await response.text();
      if (response.status !== 201) {
        const error = new PublishError(
          `Upload of ${name} failed with HTTP ${response.status}: ${text.slice(0, 500)}`,
        );
        error.status = response.status;
        throw error;
      }
      try {
        return JSON.parse(text);
      } catch (cause) {
        fail(`Upload of ${name} returned invalid JSON: ${cause.message}`);
      }
    },
  };
}

export async function resolveRefCommit(api, repo, ref) {
  if (
    typeof ref !== "object" ||
    ref === null ||
    typeof ref.object !== "object" ||
    ref.object === null
  ) {
    fail("Git ref has no object.");
  }
  let current = ref.object;
  for (let depth = 0; depth < 5; depth++) {
    if (current.type === "commit") {
      if (!SHA_PATTERN.test(current.sha)) fail("Commit ref has an invalid sha.");
      return current.sha;
    }
    if (current.type === "tag") {
      const tag = await api.getGitTag(repo, current.sha);
      if (typeof tag?.object !== "object" || tag.object === null) {
        fail(`Annotated tag ${current.sha} has no object.`);
      }
      current = tag.object;
      continue;
    }
    fail(`Unsupported Git ref object type: ${String(current.type)}`);
  }
  fail("Git tag object chain is too deep.");
}

export async function resolveTagCommit(api, repo, tag) {
  const ref = await api.getRef(repo, `tags/${tag}`);
  if (!ref) return null;
  if (ref.ref !== `refs/tags/${tag}`)
    fail(`Git ref ${ref.ref ?? "unknown"} is not refs/tags/${tag}.`);
  return resolveRefCommit(api, repo, ref);
}

export async function inspectSourceRun({ api, repo, runId, trustedBranches = ["chaos"] }) {
  if (repo !== REPOSITORY) fail(`Chaos Publish only publishes ${REPOSITORY}.`);
  if (!/^[0-9]+$/u.test(String(runId))) fail("ci_run_id must be a numeric workflow run ID.");
  if (!Array.isArray(trustedBranches) || trustedBranches.length === 0) {
    fail("At least one trusted branch is required.");
  }
  const run = await api.getRun(repo, runId);
  if (typeof run !== "object" || run === null) fail(`Chaos CI run ${runId} was not found.`);
  if (run.repository?.full_name !== repo) {
    fail(`Run ${runId} belongs to ${run.repository?.full_name ?? "unknown"}, not ${repo}.`);
  }
  if (run.head_repository?.full_name !== repo) {
    fail(
      `Run ${runId} was built from fork repository ${run.head_repository?.full_name ?? "unknown"}.`,
    );
  }
  if (run.path !== WORKFLOW_PATH || run.name !== WORKFLOW_NAME) {
    fail(
      `Run ${runId} is not the Chaos CI workflow (${run.path ?? "unknown"} / ${run.name ?? "unknown"}).`,
    );
  }
  const workflow = await api.getWorkflow(repo);
  if (
    typeof workflow !== "object" ||
    workflow === null ||
    String(workflow.id) !== String(run.workflow_id) ||
    workflow.path !== WORKFLOW_PATH ||
    workflow.name !== WORKFLOW_NAME
  ) {
    fail(`Workflow ${WORKFLOW_PATH} does not match run ${runId}.`);
  }
  if (run.event !== "push" && run.event !== "workflow_dispatch") {
    fail(
      `Run ${runId} event ${run.event} is not trusted; pull request outputs are never publishable.`,
    );
  }
  if (Array.isArray(run.pull_requests) && run.pull_requests.length > 0) {
    fail(`Run ${runId} belongs to a pull request.`);
  }
  if (run.status !== "completed" || run.conclusion !== "success") {
    fail(`Run ${runId} is not a completed successful run (${run.status}/${run.conclusion}).`);
  }
  if (!trustedBranches.includes(run.head_branch)) {
    fail(`Run ${runId} branch ${run.head_branch} is not trusted.`);
  }
  if (typeof run.head_sha !== "string" || !SHA_PATTERN.test(run.head_sha)) {
    fail(`Run ${runId} has an invalid head sha.`);
  }
  const branch = await api.getBranch(repo, run.head_branch);
  if (branch?.commit?.sha !== run.head_sha) {
    fail(
      `Run ${runId} head ${run.head_sha} is not the current head of ${run.head_branch} (${branch?.commit?.sha ?? "unknown"}).`,
    );
  }
  const commit = await api.getCommit(repo, run.head_sha);
  if (commit?.sha !== run.head_sha) fail(`Commit ${run.head_sha} was not found.`);
  const jobs = await api.listJobs(repo, runId);
  for (const requiredJob of REQUIRED_JOBS) {
    const matching = jobs.filter((job) => job.name === requiredJob);
    if (matching.length !== 1) fail(`Run ${runId} is missing required job ${requiredJob}.`);
    const job = matching[0];
    if (job.status !== "completed" || job.conclusion !== "success") {
      fail(`Run ${runId} job ${requiredJob} did not succeed (${job.status}/${job.conclusion}).`);
    }
    if (job.head_sha !== undefined && job.head_sha !== run.head_sha) {
      fail(`Run ${runId} job ${requiredJob} head sha mismatch.`);
    }
  }
  const artifacts = await api.listRunArtifacts(repo, runId);
  const requiredArtifacts = [];
  for (const [key, artifactName] of Object.entries(REQUIRED_ARTIFACTS)) {
    const matching = artifacts.filter((artifact) => artifact.name === artifactName);
    if (matching.length !== 1) {
      fail(
        `Run ${runId} must have exactly one ${artifactName} artifact (found ${matching.length}).`,
      );
    }
    const artifact = matching[0];
    if (artifact.expired === true) fail(`Artifact ${artifactName} from run ${runId} is expired.`);
    if (!(Number(artifact.size_in_bytes) > 0))
      fail(`Artifact ${artifactName} from run ${runId} is empty.`);
    const artifactRun = artifact.workflow_run;
    if (typeof artifactRun !== "object" || artifactRun === null) {
      fail(`Artifact ${artifactName} has no workflow_run provenance.`);
    }
    if (String(artifactRun.id) !== String(runId)) {
      fail(`Artifact ${artifactName} belongs to run ${artifactRun.id}, not ${runId}.`);
    }
    if (artifactRun.head_sha !== run.head_sha) {
      fail(`Artifact ${artifactName} head sha mismatch.`);
    }
    if (artifactRun.head_branch !== run.head_branch) {
      fail(`Artifact ${artifactName} head branch mismatch.`);
    }
    if (
      artifactRun.repository_id !== undefined &&
      run.repository?.id !== undefined &&
      artifactRun.repository_id !== run.repository.id
    ) {
      fail(`Artifact ${artifactName} repository id mismatch.`);
    }
    if (
      artifactRun.head_repository_id !== undefined &&
      run.head_repository?.id !== undefined &&
      artifactRun.head_repository_id !== run.head_repository.id
    ) {
      fail(`Artifact ${artifactName} head repository id mismatch.`);
    }
    requiredArtifacts.push({
      key,
      id: artifact.id,
      name: artifact.name,
      size_in_bytes: artifact.size_in_bytes,
      digest: artifact.digest ?? null,
      workflow_run: {
        id: artifactRun.id,
        head_branch: artifactRun.head_branch,
        head_sha: artifactRun.head_sha,
        repository_id: artifactRun.repository_id,
        head_repository_id: artifactRun.head_repository_id,
      },
    });
  }
  const upstreamText = await api.getContent(repo, "chaos-upstream.json", run.head_sha);
  if (upstreamText === null) fail(`chaos-upstream.json was not found at ${run.head_sha}.`);
  let upstream;
  try {
    upstream = JSON.parse(upstreamText);
  } catch (cause) {
    fail(`chaos-upstream.json at ${run.head_sha} is invalid JSON: ${cause.message}`);
  }
  const version = assertReleaseVersion(upstream?.chaosVersion);
  const tag = `v${version}`;
  const existingTagCommit = await resolveTagCommit(api, repo, tag);
  if (existingTagCommit !== null && existingTagCommit !== run.head_sha) {
    fail(`Tag ${tag} already points to ${existingTagCommit}, not ${run.head_sha}.`);
  }
  return {
    repository: repo,
    version,
    tag,
    versionChannel: versionChannel(version),
    desktopUpdateChannel: desktopUpdateChannel(version),
    prerelease: isPrereleaseVersion(version),
    run: {
      id: run.id,
      attempt: run.run_attempt,
      event: run.event,
      ref: `refs/heads/${run.head_branch}`,
      headBranch: run.head_branch,
      sha: run.head_sha,
      workflowId: run.workflow_id,
      workflowPath: WORKFLOW_PATH,
      url: run.html_url,
      commitMessage:
        typeof commit.commit?.message === "string" ? commit.commit.message.split("\n")[0] : "",
    },
    jobs: REQUIRED_JOBS.map((name) => ({ name })),
    artifacts: requiredArtifacts,
  };
}

function contentTypeFor(fileName) {
  if (fileName === CHECKSUMS_FILE) return "text/plain";
  return CONTENT_TYPES[NodePath.extname(fileName).toLowerCase()] ?? "application/octet-stream";
}

async function createDraftReleaseSafe({ api, repo, plan, source, log, sleep }) {
  const fields = {
    tag_name: plan.tag,
    target_commitish: source.run.sha,
    name: plan.name,
    body: renderReleaseBody(plan),
    prerelease: plan.prerelease,
    draft: true,
  };
  try {
    return await api.createRelease(repo, fields);
  } catch (error) {
    const status = typeof error?.status === "number" ? error.status : undefined;
    if (status !== undefined && status < 500) {
      const hint =
        status === 403 || status === 404
          ? " GitHub requires workflow permission when the source commit is not a current branch head; use a token with workflow scope or keep the source branch unchanged."
          : "";
      throw new PublishError(
        `Could not create draft release ${plan.tag}: ${error.message}${hint}`,
        {
          cause: error,
        },
      );
    }
    log.warn(`GitHub may not have created draft ${plan.tag}: ${error.message}`);
    for (let attempt = 1; attempt <= 6; attempt++) {
      await sleep(5000);
      const releases = (await api.listReleases(repo)).filter(
        (release) => release.tag_name === plan.tag,
      );
      if (releases.length > 1) fail(`Multiple releases exist for ${plan.tag}.`);
      const found = releases[0];
      if (found?.draft) return found;
      if (found) {
        fail(`${plan.tag} is already public. Run publish again to verify it.`, { cause: error });
      }
    }
    throw new PublishError(
      `GitHub did not confirm draft creation for ${plan.tag}: ${error.message}`,
      {
        cause: error,
      },
    );
  }
}

async function uploadDraftAssetWithRetry({ api, repo, release, stagedDir, file, log, sleep }) {
  const attempts = 4;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      if (attempt > 1) {
        const assets = await api.listReleaseAssets(repo, release.id);
        for (const asset of assets.filter((candidate) => candidate.name === file.name)) {
          await api.deleteReleaseAsset(repo, asset.id);
        }
      }
      const asset = await api.uploadReleaseAsset(release, {
        name: file.name,
        filePath: NodePath.join(stagedDir, file.name),
        size: file.size,
        contentType: contentTypeFor(file.name),
      });
      if (
        !asset ||
        asset.state !== "uploaded" ||
        asset.size !== file.size ||
        (asset.digest != null && asset.digest !== `sha256:${file.sha256}`)
      ) {
        fail(
          `GitHub stored ${asset?.size ?? "unknown"} of ${file.size} bytes for ${file.name} (${asset?.state ?? "unknown"}).`,
        );
      }
      log.info(`Uploaded ${file.name}`);
      return asset;
    } catch (error) {
      if (attempt === attempts) {
        throw new PublishError(`Could not upload ${file.name}: ${error.message}`, { cause: error });
      }
      log.warn(`Upload of ${file.name} failed, retrying: ${error.message}`);
      await sleep(attempt * 2000);
    }
  }
}

async function syncDraftAssets({ api, repo, release, stagedDir, plan, log, sleep }) {
  const expected = new Map(plan.files.map((file) => [file.name, file]));
  const matches = (asset) => {
    const want = expected.get(asset.name);
    return (
      want !== undefined &&
      asset.state === "uploaded" &&
      asset.size === want.size &&
      (asset.digest == null || asset.digest === `sha256:${want.sha256}`)
    );
  };
  let existing = await api.listReleaseAssets(repo, release.id);
  for (const asset of existing) {
    if (!matches(asset)) {
      log.info(`Deleting draft asset ${asset.name} (${asset.state})`);
      await api.deleteReleaseAsset(repo, asset.id);
    }
  }
  existing = await api.listReleaseAssets(repo, release.id);
  const kept = new Set(existing.filter(matches).map((asset) => asset.name));
  for (const file of plan.files) {
    if (kept.has(file.name)) {
      log.info(`Reusing draft asset ${file.name}`);
      continue;
    }
    await uploadDraftAssetWithRetry({ api, repo, release, stagedDir, file, log, sleep });
  }
}

async function readValidatedAssets({ api, repo, releaseId, plan, allowPoll, sleep }) {
  const expected = new Map(plan.files.map((file) => [file.name, file]));
  const attempts = allowPoll ? 6 : 1;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const assets = await api.listReleaseAssets(repo, releaseId);
    const byName = new Map();
    let problem = null;
    for (const asset of assets) {
      if (byName.has(asset.name)) {
        problem = `duplicate asset ${asset.name}`;
        break;
      }
      byName.set(asset.name, asset);
    }
    if (problem === null) {
      for (const [name, want] of expected) {
        const asset = byName.get(name);
        if (!asset) {
          problem = `missing ${name}`;
          break;
        }
        if (asset.state !== "uploaded") {
          problem = `${name} is ${asset.state}`;
          break;
        }
        if (asset.size !== want.size) {
          problem = `${name} size ${asset.size} != ${want.size}`;
          break;
        }
        if (asset.digest != null && asset.digest !== `sha256:${want.sha256}`) {
          problem = `${name} digest mismatch`;
          break;
        }
      }
    }
    if (problem === null) {
      const extras = assets.filter((asset) => !expected.has(asset.name)).map((asset) => asset.name);
      if (extras.length > 0) problem = `unexpected assets ${extras.join(", ")}`;
    }
    if (problem === null) return assets;
    if (attempt === attempts) fail(`Release ${plan.tag} assets are incomplete: ${problem}.`);
    await sleep(2000);
  }
  fail(`Release ${plan.tag} assets could not be verified.`);
}

async function verifyPublishedRelease({ api, repo, release, source, plan, sleep }) {
  if (release.draft !== false) fail(`Release ${plan.tag} is still a draft.`);
  if (release.prerelease !== plan.prerelease) fail(`Release ${plan.tag} prerelease flag mismatch.`);
  if (release.tag_name !== plan.tag) fail(`Release tag mismatch: ${release.tag_name}.`);
  const tagCommit = await resolveTagCommit(api, repo, plan.tag);
  if (tagCommit !== source.run.sha) {
    fail(`Tag ${plan.tag} points to ${tagCommit ?? "nothing"}, not ${source.run.sha}.`);
  }
  await readValidatedAssets({
    api,
    repo,
    releaseId: release.id,
    plan,
    allowPoll: false,
    sleep,
  });
}

export async function publishStagedRelease({
  api,
  repo,
  source,
  stagedDir,
  plan,
  log = console,
  sleep = defaultSleep,
}) {
  if (repo !== REPOSITORY) fail(`Chaos Publish only publishes ${REPOSITORY}.`);
  if (source?.repository !== repo) fail("Source repository mismatch.");
  const files = validateReleasePlan({ repo, plan, stagedDir, source });
  const existingTagCommit = await resolveTagCommit(api, repo, plan.tag);
  if (existingTagCommit !== null && existingTagCommit !== source.run.sha) {
    fail(
      `Tag ${plan.tag} already points to ${existingTagCommit}, not ${source.run.sha}; refusing to move it.`,
    );
  }
  const releases = (await api.listReleases(repo)).filter(
    (release) => release.tag_name === plan.tag,
  );
  if (releases.length > 1) fail(`Multiple releases exist for ${plan.tag}.`);
  let release = releases[0];
  if (release && release.draft === false) {
    await verifyPublishedRelease({ api, repo, release, source, plan, sleep });
    log.info(`${plan.tag} was already public and is unchanged.`);
    return { action: "unchanged", release };
  }
  if (release) {
    log.info(`Reusing draft release ${release.id} for ${plan.tag}.`);
    release = await api.updateRelease(repo, release.id, {
      tag_name: plan.tag,
      target_commitish: source.run.sha,
      name: plan.name,
      body: renderReleaseBody(plan),
      prerelease: plan.prerelease,
      draft: true,
    });
  } else {
    release = await createDraftReleaseSafe({ api, repo, plan, source, log, sleep });
  }
  if (!release?.id) fail(`Draft release ${plan.tag} has no id.`);
  await syncDraftAssets({ api, repo, release, stagedDir, plan, log, sleep });
  await readValidatedAssets({
    api,
    repo,
    releaseId: release.id,
    plan,
    allowPoll: true,
    sleep,
  });
  const published = await api.updateRelease(repo, release.id, {
    tag_name: plan.tag,
    target_commitish: source.run.sha,
    name: plan.name,
    body: renderReleaseBody(plan),
    prerelease: plan.prerelease,
    draft: false,
    make_latest: plan.makeLatest,
  });
  const fresh = await api.getRelease(repo, published.id ?? release.id);
  await verifyPublishedRelease({
    api,
    repo,
    release: fresh ?? published,
    source,
    plan,
    sleep,
  });
  log.info(`Published ${plan.tag} with ${files.size} verified assets.`);
  return { action: "published", release: fresh ?? published };
}

function parseCliArgs(argv) {
  const [command, ...rest] = argv;
  const flags = { _: [] };
  const multi = new Set(["files", "trusted-branch"]);
  for (let index = 0; index < rest.length; index++) {
    const arg = rest[index];
    if (!arg.startsWith("--")) {
      flags._.push(arg);
      continue;
    }
    const equals = arg.indexOf("=");
    const key = equals === -1 ? arg.slice(2) : arg.slice(2, equals);
    let value;
    if (equals !== -1) value = arg.slice(equals + 1);
    else if (index + 1 < rest.length && !rest[index + 1].startsWith("--")) value = rest[++index];
    else value = true;
    if (multi.has(key)) {
      flags[key] ??= [];
      flags[key].push(value);
    } else {
      flags[key] = value;
    }
  }
  return { command, flags };
}

function requireFlag(flags, name) {
  const value = flags[name];
  if (typeof value !== "string" || value.length === 0) fail(`--${name} is required.`);
  return value;
}

function appendGithubOutputs(values) {
  const outputPath = process.env.GITHUB_OUTPUT;
  if (!outputPath) return;
  const lines = Object.entries(values)
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([key, value]) => `${key}=${String(value)}`);
  if (lines.length > 0) NodeFS.appendFileSync(outputPath, `${lines.join("\n")}\n`);
}

function tokenFromEnv(tokenEnv) {
  const token = process.env[tokenEnv];
  if (typeof token !== "string" || token.length === 0) {
    fail(`Environment variable ${tokenEnv} must contain a GitHub token.`);
  }
  return token;
}

function runWriteMetadata(flags) {
  const output = requireFlag(flags, "output");
  const source = buildArtifactSource(process.env);
  if (flags.repository && flags.repository !== source.repository) {
    fail("--repository does not match GITHUB_REPOSITORY.");
  }
  const files = Array.isArray(flags.files) ? flags.files : flags.files ? [flags.files] : [];
  const metadata = buildArtifactMetadata({
    version: requireFlag(flags, "version"),
    artifactName: requireFlag(flags, "artifact-name"),
    platform: requireFlag(flags, "platform"),
    arch: requireFlag(flags, "arch"),
    kind: requireFlag(flags, "kind"),
    signed: parseBoolean(flags.signed ?? "false", "--signed"),
    verified: parseBoolean(flags.verified ?? "false", "--verified"),
    signingKind: flags["signing-kind"],
    updaterEnabled:
      flags["updater-enabled"] === undefined
        ? undefined
        : parseBoolean(flags["updater-enabled"], "--updater-enabled"),
    files,
    source,
  });
  writeJson(output, metadata);
  console.log(
    `Wrote ${output} for ${metadata.artifact.name} (${metadata.files.length} files, signed=${metadata.signed}).`,
  );
}

async function runInspectRun(flags) {
  const repo = requireFlag(flags, "repo");
  const runId = requireFlag(flags, "run-id");
  const out = requireFlag(flags, "out");
  const tokenEnv = typeof flags["token-env"] === "string" ? flags["token-env"] : "GH_TOKEN";
  const trustedBranches =
    Array.isArray(flags["trusted-branch"]) && flags["trusted-branch"].length > 0
      ? flags["trusted-branch"]
      : ["chaos"];
  const api = createGitHubClient({
    token: tokenFromEnv(tokenEnv),
    apiBaseUrl:
      typeof flags["github-api-url"] === "string"
        ? flags["github-api-url"]
        : process.env.GITHUB_API_URL,
  });
  const source = await inspectSourceRun({ api, repo, runId, trustedBranches });
  writeJson(out, source);
  appendGithubOutputs({
    version: source.version,
    tag: source.tag,
    sha: source.run.sha,
    prerelease: source.prerelease,
    updater_channel: source.desktopUpdateChannel,
  });
  console.log(
    `Verified Chaos CI run ${source.run.id} (${source.run.sha}) for ${source.tag}: prerelease=${source.prerelease}, updater=${source.desktopUpdateChannel}.`,
  );
}

function runStage(flags) {
  const sourcePath = requireFlag(flags, "source");
  const sourceDir = requireFlag(flags, "source-dir");
  const outDir = requireFlag(flags, "out-dir");
  const source = readJson(sourcePath, sourcePath);
  const repo = typeof flags.repo === "string" ? flags.repo : source.repository;
  const plan = stageRelease({ repo, source, sourceDir, outDir });
  appendGithubOutputs({
    tag: plan.tag,
    version: plan.version,
    prerelease: plan.prerelease,
    updater_enabled: plan.updater.enabled,
    files_count: plan.files.length,
  });
  console.log(
    `Staged ${plan.files.length} assets for ${plan.tag} in ${outDir} (updater=${plan.updater.enabled}).`,
  );
}

async function runPublish(flags) {
  const repo = requireFlag(flags, "repo");
  const stagedDir = requireFlag(flags, "staged-dir");
  const planPath =
    typeof flags.plan === "string" ? flags.plan : NodePath.join(stagedDir, RELEASE_PLAN_FILE);
  const plan = readJson(planPath, planPath);
  if (flags["dry-run"] === true) {
    const files = validateReleasePlan({ repo, plan, stagedDir });
    console.log(
      JSON.stringify(
        {
          action: "dry-run",
          tag: plan.tag,
          version: plan.version,
          prerelease: plan.prerelease,
          makeLatest: plan.makeLatest,
          updaterEnabled: plan.updater.enabled,
          files: plan.files.map((file) => ({
            name: file.name,
            size: file.size,
            sha256: file.sha256,
            role: file.role,
          })),
          verifiedFiles: files.size,
        },
        null,
        2,
      ),
    );
    return;
  }
  const runId = requireFlag(flags, "run-id");
  const tokenEnv = typeof flags["token-env"] === "string" ? flags["token-env"] : "GH_TOKEN";
  const trustedBranches =
    Array.isArray(flags["trusted-branch"]) && flags["trusted-branch"].length > 0
      ? flags["trusted-branch"]
      : ["chaos"];
  const api = createGitHubClient({
    token: tokenFromEnv(tokenEnv),
    apiBaseUrl:
      typeof flags["github-api-url"] === "string"
        ? flags["github-api-url"]
        : process.env.GITHUB_API_URL,
  });
  const source = await inspectSourceRun({ api, repo, runId, trustedBranches });
  const result = await publishStagedRelease({ api, repo, source, stagedDir, plan });
  console.log(
    JSON.stringify(
      {
        action: result.action,
        tag: plan.tag,
        url: result.release?.html_url ?? null,
        releaseId: result.release?.id ?? null,
      },
      null,
      2,
    ),
  );
}

export async function main(argv = process.argv.slice(2)) {
  const { command, flags } = parseCliArgs(argv);
  switch (command) {
    case "write-metadata":
      runWriteMetadata(flags);
      return;
    case "inspect-run":
      await runInspectRun(flags);
      return;
    case "stage":
      runStage(flags);
      return;
    case "publish":
      await runPublish(flags);
      return;
    default:
      fail("Usage: publish-chaos-release.mjs <write-metadata|inspect-run|stage|publish> [options]");
  }
}

if (
  process.argv[1] &&
  NodeURL.pathToFileURL(NodePath.resolve(process.argv[1])).href === import.meta.url
) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
