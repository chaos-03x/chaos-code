import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const branding = vi.hoisted(() => ({ APP_VERSION: "0.0.34" }));
vi.mock("./branding", () => branding);
import { manualServerUpdateCommand, resolveVersionMismatch } from "./versionSkew";

const MISMATCH_HINT =
  "Version mismatch. Try syncing the client and server to the same Chaos version.";

describe("versionSkew", () => {
  it("updates only the proven install and safely quotes its paths", () => {
    expect(manualServerUpdateCommand("0.0.45", { kind: "npm-global", prefix: "/opt/node" })).toBe(
      "npm install --global --prefix '/opt/node' t3@0.0.45",
    );
    expect(
      manualServerUpdateCommand("0.0.45", { kind: "npm-global", prefix: "/opt/maria's node" }),
    ).toBe("npm install --global --prefix '/opt/maria'\\''s node' t3@0.0.45");
    expect(
      manualServerUpdateCommand("0.0.45", {
        kind: "t3-launcher",
        launcher: "t3",
        baseDir: "/home/u/.t3",
      }),
    ).toBe("'t3' update --base-dir '/home/u/.t3' 0.0.45");
    expect(
      manualServerUpdateCommand("0.0.45", {
        kind: "t3-launcher",
        launcher: "/opt/maria's bin/t3",
        baseDir: "/data/t3 home",
      }),
    ).toBe("'/opt/maria'\\''s bin/t3' update --base-dir '/data/t3 home' 0.0.45");
  });
  beforeEach(() => {
    branding.APP_VERSION = "0.0.34";
  });

  it("returns a mismatch when the server is behind the client", () => {
    expect(resolveVersionMismatch("0.0.33")).toEqual({
      clientVersion: "0.0.34",
      serverVersion: "0.0.33",
      hint: MISMATCH_HINT,
    });
  });

  it("does not warn when the server is ahead of the client", () => {
    expect(resolveVersionMismatch("0.0.35")).toBeNull();
    expect(resolveVersionMismatch("9.9.9")).toBeNull();
  });

  it.each(["0.0.34-nightly.20260823.1124"])(
    "warns when nightly server %s is behind a nightly client on the same release",
    (serverVersion) => {
      branding.APP_VERSION = "0.0.34-nightly.20260824.1125";

      expect(resolveVersionMismatch(serverVersion)).toEqual({
        clientVersion: "0.0.34-nightly.20260824.1125",
        serverVersion,
        hint: MISMATCH_HINT,
      });
    },
  );

  it("warns when a newer same-core Chaos RC client faces an older RC server", () => {
    branding.APP_VERSION = "0.2.0-rc.7";

    expect(resolveVersionMismatch("0.2.0-rc.6")).toEqual({
      clientVersion: "0.2.0-rc.7",
      serverVersion: "0.2.0-rc.6",
      hint: MISMATCH_HINT,
    });
    expect(resolveVersionMismatch("0.2.0-rc.7")).toBeNull();
    expect(resolveVersionMismatch("0.2.0")).toBeNull();
    expect(resolveVersionMismatch("0.2.0-rc.8")).toBeNull();
  });

  it("warns when a stable client faces an older same-core RC server and vice versa", () => {
    branding.APP_VERSION = "0.2.0";

    expect(resolveVersionMismatch("0.2.0-rc.6")).toEqual({
      clientVersion: "0.2.0",
      serverVersion: "0.2.0-rc.6",
      hint: MISMATCH_HINT,
    });

    branding.APP_VERSION = "0.2.0-rc.6";
    expect(resolveVersionMismatch("0.2.0")).toBeNull();
  });

  it("keeps stable and nightly hosts on the same core unrelated", () => {
    branding.APP_VERSION = "0.2.0";
    expect(resolveVersionMismatch("0.2.0-nightly.20261228.1")).toBeNull();

    branding.APP_VERSION = "0.2.0-nightly.20261228.1";
    expect(resolveVersionMismatch("0.2.0")).toBeNull();
  });
});
