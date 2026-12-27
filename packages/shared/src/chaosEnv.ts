/**
 * Chaos documents its environment variables as `CHAOS_CODE_*`, while the
 * code keeps upstream's `T3CODE_*` names. Entry points call this before
 * anything reads the environment: every `CHAOS_CODE_<NAME>` is copied to
 * `T3CODE_<NAME>`, and wins when both are set.
 */
const CHAOS_CODE_ENV_PREFIX = "CHAOS_CODE_";
const T3CODE_ENV_PREFIX = "T3CODE_";

export function applyChaosEnvAliases<Env extends Record<string, string | undefined>>(
  env: Env,
): Env {
  for (const [name, value] of Object.entries(env)) {
    if (!name.startsWith(CHAOS_CODE_ENV_PREFIX) || value === undefined) continue;
    (env as Record<string, string | undefined>)[
      `${T3CODE_ENV_PREFIX}${name.slice(CHAOS_CODE_ENV_PREFIX.length)}`
    ] = value;
  }
  return env;
}
