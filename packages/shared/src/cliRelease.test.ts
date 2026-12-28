import { describe, expect, it } from "vite-plus/test";

import {
  classifyCliReleaseSource,
  cliArchiveFileName,
  cliArchiveTarCommand,
  CLI_RELEASE_DEFAULT_BASE_URL,
  CLI_RELEASES_PAGE_URL,
  cliReleaseAssetUrl,
  desktopDownloadPage,
  isOfficialUpstreamReleaseRepository,
  newestCliReleaseVersion,
  parseChecksums,
} from "./cliRelease.ts";

describe("cliRelease", () => {
  it("points releases at the Chaos repository", () => {
    expect(CLI_RELEASES_PAGE_URL).toBe("https://github.com/chaos-03x/chaos-code/releases");
    expect(CLI_RELEASE_DEFAULT_BASE_URL).toBe(
      "https://github.com/chaos-03x/chaos-code/releases/download",
    );
    expect(cliReleaseAssetUrl("0.2.0-rc.7", "chaos-0.2.0-rc.7-linux-x64.tar.gz")).toBe(
      "https://github.com/chaos-03x/chaos-code/releases/download/v0.2.0-rc.7/chaos-0.2.0-rc.7-linux-x64.tar.gz",
    );
    expect(desktopDownloadPage("latest")).toBe("https://github.com/chaos-03x/chaos-code/releases");
    expect(desktopDownloadPage("nightly")).toBe("https://github.com/chaos-03x/chaos-code/releases");
    expect(cliArchiveFileName("1.2.3", "linux-x64")).toBe("chaos-1.2.3-linux-x64.tar.gz");
    expect(cliArchiveFileName("1.2.3", "win32-x64")).toBe("chaos-1.2.3-win32-x64.zip");
  });

  it("accepts HTTPS mirrors and rejects insecure or official upstream release sources", () => {
    expect(classifyCliReleaseSource("https://mirror.example/t3code")).toBeNull();
    expect(classifyCliReleaseSource("https://mirror.example:8443/releases/download")).toBeNull();
    expect(classifyCliReleaseSource("http://mirror.example/t3code")).toBe("insecure");
    expect(classifyCliReleaseSource("not a url")).toBe("invalid");
    expect(classifyCliReleaseSource("https://github.com/pingdotgg/t3code/releases/download")).toBe(
      "upstream",
    );
    expect(classifyCliReleaseSource("https://api.github.com/repos/pingdotgg/t3code/releases")).toBe(
      "upstream",
    );
    expect(isOfficialUpstreamReleaseRepository("pingdotgg/t3code")).toBe(true);
    expect(isOfficialUpstreamReleaseRepository("chaos-03x/chaos-code")).toBe(false);
    expect(isOfficialUpstreamReleaseRepository("chaos-labs/chaos-code")).toBe(false);
  });

  it("parses sha256sum output including binary-mode markers", () => {
    const checksums = parseChecksums(
      [
        `${"a".repeat(64)}  t3-1.2.3-linux-x64.tar.gz`,
        `${"B".repeat(64)} *t3-1.2.3-win32-x64.zip`,
        "not a checksum line",
        "",
      ].join("\n"),
    );
    expect(checksums.get("t3-1.2.3-linux-x64.tar.gz")).toBe("a".repeat(64));
    expect(checksums.get("t3-1.2.3-win32-x64.zip")).toBe("b".repeat(64));
    expect(checksums.size).toBe(2);
  });

  it("extracts with the System32 bsdtar on Windows and plain tar elsewhere", () => {
    expect(cliArchiveTarCommand("linux", {})).toBe("tar");
    expect(cliArchiveTarCommand("win32", { SystemRoot: "D:\\Win" })).toBe(
      "D:\\Win\\System32\\tar.exe",
    );
    expect(cliArchiveTarCommand("win32", {})).toBe("C:\\Windows\\System32\\tar.exe");
  });

  it("picks the newest non-draft release on the requested channel", () => {
    const releases = [
      { tag_name: "v1.2.4-preview.20260912.9", draft: true },
      { tag_name: "v1.2.4-preview.20260912.8" },
      { tag_name: "v1.2.4-nightly.20260912.7" },
      { tag_name: "desktop-preview" },
      { tag_name: "v1.2.3" },
      { tag_name: "v1.2.3-nightly.20260911.2" },
    ];
    expect(newestCliReleaseVersion(releases, "preview")).toBe("1.2.4-preview.20260912.8");
    expect(newestCliReleaseVersion(releases, "preview", { includeDrafts: true })).toBe(
      "1.2.4-preview.20260912.9",
    );
    expect(newestCliReleaseVersion(releases, "nightly")).toBe("1.2.4-nightly.20260912.7");
    expect(newestCliReleaseVersion(releases, "stable")).toBe("1.2.3");
    expect(newestCliReleaseVersion([{ tag_name: "v1.2.3" }], "preview")).toBeUndefined();
    expect(
      newestCliReleaseVersion(
        [{ tag_name: "v0.2.0-rc.6" }, { tag_name: "v0.2.0-rc.7" }, { tag_name: "v0.1.9" }],
        "stable",
      ),
    ).toBe("0.2.0-rc.7");
  });
});
