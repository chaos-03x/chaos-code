import metadata from "../../../chaos-upstream.json" with { type: "json" };

export interface ChaosReleaseMetadata {
  readonly chaosVersion: string;
  readonly mobileBuildNumber: number;
  readonly upstreamTag: string;
  readonly upstreamCommit: string;
  readonly migrationHead: number;
  readonly syncedAt: string;
}

export const CHAOS_RELEASE_METADATA: ChaosReleaseMetadata = metadata;
export const CHAOS_VERSION = metadata.chaosVersion;
export const CHAOS_MOBILE_BUILD_NUMBER = metadata.mobileBuildNumber;
export const CHAOS_UPSTREAM_TAG = metadata.upstreamTag;
export const CHAOS_UPSTREAM_COMMIT = metadata.upstreamCommit;
export const CHAOS_UPSTREAM_COMMIT_SHORT = metadata.upstreamCommit.slice(0, 8);
export const CHAOS_MIGRATION_HEAD = metadata.migrationHead;

export function formatChaosUpstreamLabel(): string {
  return `T3 Code ${CHAOS_UPSTREAM_TAG} (${CHAOS_UPSTREAM_COMMIT_SHORT})`;
}
