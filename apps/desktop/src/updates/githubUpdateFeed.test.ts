import * as NodeModule from "node:module";

import { GitHubProvider } from "electron-updater/out/providers/GitHubProvider.js";
import { describe, expect, it } from "vite-plus/test";

type ProviderArgs = ConstructorParameters<typeof GitHubProvider>;

// electron-updater's own dependency, which apps/desktop does not declare.
const electronUpdaterRequire = NodeModule.createRequire(
  NodeModule.createRequire(import.meta.url).resolve("electron-updater"),
);
const semver = electronUpdaterRequire("semver") as {
  parse: (version: string) => ProviderArgs[1]["currentVersion"];
};
const { HttpError } = electronUpdaterRequire("builder-util-runtime") as {
  HttpError: new (statusCode: number, message?: string) => Error;
};

const REPO = "/pingdotgg/t3code";
const CHAOS_REPO = "/chaos-03x/chaos-code";
const nightly = (build: number) => `v0.1.10-nightly.20261112.${build}`;

const atomFeed = (tags: ReadonlyArray<string>, repo = REPO) =>
  `<feed xmlns="http://www.w3.org/2005/Atom">${tags
    .map(
      (tag) =>
        `<entry><link rel="alternate" type="text/html" href="https://github.com${repo}/releases/tag/${tag}"/><title>${tag}</title><content type="html">${tag} feed notes</content></entry>`,
    )
    .join("")}</feed>`;

/**
 * The release a nightly install on 4580 is offered when GitHub serves this feed, this `update-feed`
 * pointer, and this newest nightly from the REST API scan.
 */
const offeredRelease = async (
  feedTags: ReadonlyArray<string>,
  pointerTag: string | undefined,
  listedTag?: string | Error,
  manifestError?: Error,
) => {
  let apiScans = 0;
  const request = async ({ path = "" }: { readonly path?: string | null }) => {
    if (path === `${REPO}/releases.atom`) return atomFeed(feedTags);
    if (path === `${REPO}/releases/download/update-feed/nightly.json`) {
      if (pointerTag === undefined) throw new Error("404");
      return JSON.stringify({ tag_name: pointerTag, name: pointerTag, body: "pointer notes" });
    }
    const manifest = /\/releases\/download\/v([^/]+)\/nightly\.yml$/.exec(path ?? "");
    if (manifest && manifestError) throw manifestError;
    if (manifest) return `version: ${manifest[1]}\npath: T3-Code.exe\nsha512: abc\n`;
    apiScans += 1;
    if (listedTag instanceof Error) throw listedTag;
    return JSON.stringify(listedTag ? [{ tag_name: listedTag, body: "API notes" }] : []);
  };
  const provider = new GitHubProvider(
    { provider: "github", owner: "pingdotgg", repo: "t3code" },
    // Only the four fields the provider reads; a real AppUpdater needs Electron.
    {
      allowPrerelease: true,
      channel: "nightly",
      currentVersion: semver.parse("0.1.10-nightly.20261112.4580"),
      fullChangelog: true,
    } as ProviderArgs[1],
    {
      isUseMultipleRangeRequest: false,
      platform: "win32",
      executor: { request },
    } as ProviderArgs[2],
  );
  const { tag, releaseNotes } = await provider.getLatestVersion();
  return { tag, releaseNotes, apiScans };
};

// What filled releases.atom on 2026-11-12: ten tags, none of them a nightly.
const crowdedFeed = Array.from({ length: 10 }, (_, i) => `v0.1.10-preview.20261112.${4550 + i}`);

describe("GitHubProvider nightly lookup", () => {
  it.each([
    ["other tags fill the feed", crowdedFeed],
    ["the feed's first nightly is an older one", [nightly(4603)]],
  ])("finds the newest nightly at the fixed pointer when %s", async (_case, feedTags) => {
    expect(await offeredRelease(feedTags, nightly(4606))).toEqual({
      tag: nightly(4606),
      releaseNotes: "pointer notes",
      apiScans: 0,
    });
  });

  it("still scans the API when the feed has no nightly and the pointer offers nothing new", async () => {
    expect(await offeredRelease(crowdedFeed, nightly(4580), nightly(4606))).toEqual({
      tag: nightly(4606),
      releaseNotes: "API notes",
      apiScans: 1,
    });
  });

  it.each([
    ["the feed is newer than the pointer", nightly(4603)],
    ["there is no pointer", undefined],
  ])("keeps the feed's nightly when %s", async (_case, pointerTag) => {
    expect(await offeredRelease([nightly(4606)], pointerTag)).toEqual({
      tag: nightly(4606),
      releaseNotes: [{ version: nightly(4606).slice(1), note: `${nightly(4606)} feed notes` }],
      apiScans: 0,
    });
  });

  it("reports why the nightly manifest failed instead of a missing latest manifest", async () => {
    const timeout = new Error("net::ERR_TIMED_OUT");
    await expect(offeredRelease([nightly(4606)], undefined, undefined, timeout)).rejects.toBe(
      timeout,
    );
  });
});

describe("GitHubProvider RC lookup", () => {
  it.each([
    ["latest-mac.yml", "darwin", "rc-mac.yml"],
    ["latest.yml", "win32", "rc.yml"],
    ["latest-linux.yml", "linux", "rc-linux.yml"],
  ] as const)(
    "finds a normal GitHub RC prerelease and falls back to the standard %s manifest",
    async (standardManifest, platform, customChannelFile) => {
      const requests: Array<string> = [];
      let apiScans = 0;
      const request = async ({ path = "" }: { readonly path?: string | null }) => {
        requests.push(path ?? "");
        if (path === `${CHAOS_REPO}/releases.atom`) {
          return atomFeed(["v0.2.0-preview.20261228.1"], CHAOS_REPO);
        }
        if (path === `${CHAOS_REPO}/releases/download/update-feed/rc.json`) {
          throw new HttpError(404, "Not Found");
        }
        if (path === `${CHAOS_REPO}/releases/download/v0.2.0-rc.8/${customChannelFile}`) {
          throw new HttpError(404, "Not Found");
        }
        if (path === `${CHAOS_REPO}/releases/download/v0.2.0-rc.8/${standardManifest}`) {
          return "version: 0.2.0-rc.8\npath: Chaos-0.2.0-rc.8-x64.zip\nsha512: abc\n";
        }
        if ((path ?? "").startsWith(`/repos${CHAOS_REPO}/releases?`)) {
          apiScans += 1;
          return JSON.stringify([
            {
              tag_name: "v0.2.0-rc.8",
              name: "Chaos 0.2.0-rc.8",
              body: "RC API notes",
              draft: false,
            },
          ]);
        }
        throw new Error(`Unexpected GitHub path: ${path}`);
      };
      const provider = new GitHubProvider(
        { provider: "github", owner: "chaos-03x", repo: "chaos-code" },
        {
          allowPrerelease: true,
          channel: "rc",
          currentVersion: semver.parse("0.2.0-rc.7"),
          fullChangelog: true,
        } as ProviderArgs[1],
        {
          isUseMultipleRangeRequest: false,
          platform,
          executor: { request },
        } as ProviderArgs[2],
      );

      const { tag, version, releaseNotes } = await provider.getLatestVersion();
      expect(tag).toBe("v0.2.0-rc.8");
      expect(version).toBe("0.2.0-rc.8");
      expect(releaseNotes).toBe("RC API notes");
      expect(apiScans).toBe(1);
      expect(requests).toContain(
        `${CHAOS_REPO}/releases/download/v0.2.0-rc.8/${customChannelFile}`,
      );
      expect(requests).toContain(`${CHAOS_REPO}/releases/download/v0.2.0-rc.8/${standardManifest}`);
    },
  );
});
