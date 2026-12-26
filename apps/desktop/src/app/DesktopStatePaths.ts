import * as Option from "effect/Option";

export type JoinPath = (first: string, ...segments: string[]) => string;

export const DEFAULT_CHAOS_CODE_HOME_DIR = ".chaos-code";

function normalizeConfiguredBaseDir(
  home: Option.Option<string> | undefined,
): Option.Option<string> {
  if (home === undefined || Option.isNone(home)) {
    return Option.none();
  }
  const trimmed = home.value.trim();
  return trimmed.length > 0 ? Option.some(trimmed) : Option.none();
}

function configuredBaseDir(input: {
  readonly chaosCodeHome?: Option.Option<string> | undefined;
  readonly t3Home?: Option.Option<string> | undefined;
}): Option.Option<string> {
  return Option.orElse(normalizeConfiguredBaseDir(input.chaosCodeHome), () =>
    normalizeConfiguredBaseDir(input.t3Home),
  );
}

export function resolveDesktopBaseDir(input: {
  readonly homeDirectory: string;
  readonly joinPath: JoinPath;
  readonly chaosCodeHome?: Option.Option<string> | undefined;
  readonly t3Home?: Option.Option<string> | undefined;
}): string {
  return Option.getOrElse(configuredBaseDir(input), () =>
    input.joinPath(input.homeDirectory, DEFAULT_CHAOS_CODE_HOME_DIR),
  );
}

export function resolveDesktopStateDir(input: {
  readonly baseDir: string;
  readonly isDevelopment: boolean;
  readonly joinPath: JoinPath;
  readonly chaosCodeHome?: Option.Option<string> | undefined;
  readonly t3Home?: Option.Option<string> | undefined;
}): string {
  const useDevSubdir = input.isDevelopment && Option.isNone(configuredBaseDir(input));
  return input.joinPath(input.baseDir, useDevSubdir ? "dev" : "userdata");
}
