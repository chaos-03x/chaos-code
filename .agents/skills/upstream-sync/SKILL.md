---
name: upstream-sync
description: Track and sync Chaos Code to upstream T3 Code. Use when checking upstream T3 Code releases or migrations, running an isolated trial merge, syncing Chaos to a pinned stable or nightly tag, or verifying post-sync identity and migration invariants.
---

# Upstream sync

`chaos-upstream.json` records the pinned upstream tag, commit, migration head, Chaos version, and mobile build number. `scripts/check-chaos-identity.mjs` is the executable identity and migration invariant gate.

## 1. Check and pin the release

```sh
gh release list --repo pingdotgg/t3code
```

Compare the newest Stable (`vX.Y.Z`) and Nightly (`vX.Y.Z-nightly.*`) releases against `chaos-upstream.json`. Pin one exact tag and its full commit SHA; `main` is not a pin.

```sh
git fetch upstream tag <tag>
git rev-parse <tag>^{commit}
```

Classify risk across all five areas — migrations, contracts exports, Orchestrator/MCP/Provider/Auth, Desktop identity/updates, UI/i18n — naming affected files or `none` for each.

**Done when:** the target tag and 40-char commit SHA are recorded, and all five risk areas have a verdict.

## 2. Create an isolated sibling worktree

From the repo root:

```sh
git worktree add ../chaos-code-sync -b sync/upstream-<tag> chaos
cd ../chaos-code-sync
git merge --no-commit --no-ff <tag>
```

The sibling path keeps `/tmp` and the main worktree clean during triage. The merge preserves history; `chaos` stays append-only and push-safe.

**Done when:** `../chaos-code-sync` is on `sync/upstream-<tag>` with `chaos` as first parent, and the merge is staged in progress.

## 3. Recover blobless partial-clone fetch errors

The clone uses `remote.upstream.promisor=true`, `partialclonefilter=blob:none`, and sparse-checkout `!/.repos/`. If `git merge` aborts with `upload-pack: not our ref <blob>`, inspect the object:

```sh
git ls-tree -r <tag> | grep <blob>
```

No match means `<blob>` is a locally synthesized `merge-ort` result blob sent in the prefetch batch, not a bad tag. Reset and re-run the merge so the materialized loose blob is skipped and missing upstream blobs fetch cleanly:

```sh
git reset --hard chaos && git clean -fd
git merge --no-commit --no-ff <tag>
```

Avoid unguarded `git rev-list --objects` and `git log --find-object`: each missing blob can spawn a tiny promisor pack.

**Done when:** the merge is in progress with every blob materialized and no `not our ref` abort.

## 4. Resolve conflicts in domain order

Resolve every conflict in this order; each domain clears before the next.

1. **Package manifests / deleted barrels.** Clear `package.json` conflicts first, then run `vp install`.
2. **Contracts subpaths.** Keep `@t3tools/contracts` exports (e.g. `./bots`, `./botMcp`) aligned with `packages/contracts/package.json`; migrate root barrel imports to subpaths.
3. **Migrations.** Take `apps/server/src/persistence/Migrations.ts` and numbered `Migrations/*` exact from `<tag>` (`git checkout <tag> -- apps/server/src/persistence/Migrations.ts apps/server/src/persistence/Migrations`). Chaos Bot schema lives in its own `bots.sqlite`.
4. **Server / Orchestration / MCP / Auth seams.** Preserve Bot hooks, the normalized PR watch key, `BotWsRpcGroup`, `~/.chaos-code`, and `com.chaoscode.service`.
5. **Desktop / Scripts.** Preserve `Chaos` identity, the disabled official feed, the `DesktopT3Import` hook, and `scripts/build-desktop-artifact.ts`.
6. **Web / Mobile + i18n.** Take `--theirs` for non-`zh` locales. Merge `zh.json` in three stages: start from upstream `:3`, overlay Chaos-new and Chaos-updated keys from `:2`, and keep mobile's `"d53a4df979f26f57": "Europe/Berlin"`.

**Done when:** `git status` lists zero unmerged paths, and each domain's seam check above holds.

## 5. Pass post-sync gates

Update `chaos-upstream.json` with `upstreamTag`, `upstreamCommit`, `migrationHead`, and `syncedAt`; for a release, bump `chaosVersion` and `mobileBuildNumber` and keep the four manifest versions (`apps/server`, `apps/desktop`, `apps/web`, `packages/contracts`) equal to `chaosVersion`. The fork's CLI is `chaos` (`t3` remains the internal package and MCP key). Then run the branding pass and identity check, followed by these pre-push CI-regression gates:

1. **Branding + identity:** `node scripts/apply-chaos-branding.mjs`, then `node scripts/check-chaos-identity.mjs` (zero violations, zero stale exceptions).
2. **Cross-platform test-diff scan:** check added test/spec lines in the upstream merge for upstream-only identity assertions that a macOS run cannot catch:

   ```sh
   git diff <old-upstream>..<new-upstream> -- '**/*.test.*' '**/*.spec.*' | grep -E '^\+.*(t3code\.service|com\.t3tools|t3code-dev://|t3code://|T3 Code|~/.t3)'
   ```

3. **Full Desktop suite:** run `pnpm --dir apps/desktop exec vp test run` whenever Desktop or `apps/desktop/vite.config.ts` changed.

Run `i18n:generate` per app, format only the translation catalogs, check catalogs, and run targeted per-package tests:

```sh
pnpm --dir apps/web run i18n:generate
pnpm --dir apps/desktop run i18n:generate
pnpm --dir apps/mobile run i18n:generate
vp fmt apps/web/src/i18n/translations apps/desktop/src/i18n/translations apps/mobile/src/i18n/translations
pnpm run i18n:check
pnpm --dir packages/client-runtime exec vp test run src/bots/
pnpm --dir apps/desktop exec vp test run src/app/DesktopT3Import.test.ts src/app/DesktopEnvironment.test.ts src/app/DesktopAppIdentity.test.ts src/updates/DesktopUpdates.test.ts
pnpm --dir apps/server exec vp test run src/persistence/ImportFromT3.test.ts src/cloud/selfUpdate.test.ts src/cloud/bootService.test.ts
pnpm --dir apps/web exec vitest run src/reactCompilerCoverage.test.ts src/components/bots/bots.test.ts
pnpm --dir apps/mobile exec vp test run app.config.test.ts src/features/bots/
```

The web and mobile runs include `reactCompilerCoverage`. Commit the raw multi-thousand-file merge with `--no-verify` only after every Chaos-touched file passes `vp run check`; commit follow-up fixes normally with hooks enabled.

**Done when:** zero anchored conflict markers, zero `@t3tools/contracts` root barrel imports, `Migrations` byte-identical to `<tag>`, the three pre-push gates pass, `check-chaos-identity.mjs` exits 0, i18n check is clean, and all targeted suites pass.

## 6. Publish one SHA and roll back in pairs

Fast-forward `chaos`, push, and trigger `chaos-ci.yml` via `workflow_dispatch` on that commit so all four artifacts share one SHA:

```sh
git switch chaos
git merge --ff-only sync/upstream-<tag>
git push origin chaos
gh workflow run chaos-ci.yml --ref chaos -f run_all_tests=true -f build_targets=all
```

Pair every binary rollback with the matching pre-upgrade database backup; an upgraded database stays with its newer binary.

**Done when:** `origin/chaos` points at the final commit, the workflow run builds all four artifacts from that SHA, and any rollback names both the binary and its paired database snapshot.

## 7. Clean up

Once the merge is on `chaos` and pushed:

```sh
git worktree remove ../chaos-code-sync
git branch -d sync/upstream-<tag>
```

**Done when:** `git worktree list` shows only the main checkout, the temporary branch is deleted, and the main worktree is clean.
