import type {
  ServerPrepareTriageInput,
  ServerPrepareTriageResult,
  ServerPrepareTriageError,
} from "@t3tools/contracts/server";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export const CHAOS_TRIAGE_REFUSAL_MESSAGE =
  "Chaos Code is an unofficial fork of T3 Code, so triage cannot file issues against pingdotgg/t3code. Report problems in the Chaos Code repository instead.";

/** Refuses upstream T3 Code triage in Chaos so fork issues are never filed to pingdotgg/t3code. */
export class TriageService extends Context.Service<
  TriageService,
  {
    readonly prepare: (
      input: ServerPrepareTriageInput,
    ) => Effect.Effect<ServerPrepareTriageResult, ServerPrepareTriageError>;
    /** Waits for the background removal of earlier builds' clones. */
    readonly drain: Effect.Effect<void>;
  }
>()("t3/triage/TriageService") {}

/** Picks the release tag for `version`, or `main` when the build has no tag. */
export const pickSourceRef = (lsRemoteOutput: string, version: string) => {
  const commits = new Map(
    lsRemoteOutput
      .split("\n")
      .map((line) => line.trim().split("\t"))
      .filter((fields): fields is [string, string] => fields.length === 2)
      .map(([commit, ref]) => [ref, commit]),
  );
  const tag = `v${version}`;
  // Annotated tags list the tag object first and the commit as `^{}`.
  const tagCommit = commits.get(`refs/tags/${tag}^{}`) ?? commits.get(`refs/tags/${tag}`);
  if (tagCommit !== undefined) return { ref: tag, commit: tagCommit };
  const mainCommit = commits.get("refs/heads/main");
  return mainCommit === undefined ? undefined : { ref: "main", commit: mainCommit };
};

const make = Effect.sync(() =>
  TriageService.of({
    prepare: Effect.fn("TriageService.prepare")(() =>
      Effect.succeed({ prompt: CHAOS_TRIAGE_REFUSAL_MESSAGE }),
    ),
    drain: Effect.void,
  }),
);

export const layer = Layer.effect(TriageService, make);
