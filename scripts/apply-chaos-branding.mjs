#!/usr/bin/env node
/**
 * Rewrites user-visible T3 copy to Chaos. Idempotent: run it after a merge from upstream, then
 * `node scripts/check-chaos-identity.mjs`.
 *
 *   node scripts/apply-chaos-branding.mjs           # write changes
 *   node scripts/apply-chaos-branding.mjs --check   # report files that would change, exit 1
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { isCopyFile, listTrackedFiles, rebrandText } from "./lib/chaos-branding.mjs";

const repoRoot = NodePath.dirname(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)));
const checkOnly = process.argv.includes("--check");

let changed = 0;
for (const path of listTrackedFiles(repoRoot).filter(isCopyFile)) {
  const absolutePath = NodePath.join(repoRoot, path);
  if (!NodeFS.existsSync(absolutePath)) continue;
  const text = NodeFS.readFileSync(absolutePath, "utf8");
  const rebranded = rebrandText(text, path);
  if (rebranded === text) continue;
  changed += 1;
  if (checkOnly) {
    console.log(`would rebrand ${path}`);
  } else {
    NodeFS.writeFileSync(absolutePath, rebranded);
    console.log(`rebranded ${path}`);
  }
}

if (checkOnly) {
  console.log(`apply-chaos-branding --check: ${changed} file(s) would change.`);
  if (changed > 0) process.exitCode = 1;
} else {
  console.log(`apply-chaos-branding: ${changed} file(s) changed.`);
}
