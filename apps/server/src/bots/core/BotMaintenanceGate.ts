// oxlint-disable effecttsgo/deterministic-keys -- The tag must stay `t3/bots/runtime/BotRuntimeLayer/BotMaintenanceGate` so this leaf resolves the gate BotRuntimeLayer already provides.
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";

export const MAX_CONCURRENT_OPS = 1024;

export interface BotMaintenanceGateShape {
  readonly active: Effect.Effect<boolean>;
  readonly isPendingOrActive: Effect.Effect<boolean>;
  readonly runExclusive: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  /** Runs background work only when no maintenance restore is pending or running. */
  readonly runBackground: <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<Option.Option<A>, E, R>;
  /** Runs write work only when no maintenance restore is pending or running. */
  readonly runWrite: <A, E, EBlocked, R>(
    effect: Effect.Effect<A, E, R>,
    onBlocked: () => EBlocked,
  ) => Effect.Effect<A, E | EBlocked, R>;
}

/**
 * Serializes maintenance restores with background ticks and writes. A restore holds the gate
 * for its whole run; work that would overlap it is skipped or rejected instead of racing the
 * database swap.
 */
export class BotMaintenanceGate extends Context.Service<
  BotMaintenanceGate,
  BotMaintenanceGateShape
>()("t3/bots/runtime/BotRuntimeLayer/BotMaintenanceGate") {}

export const layerBotMaintenanceGate: Layer.Layer<BotMaintenanceGate> = Layer.effect(
  BotMaintenanceGate,
  Effect.gen(function* () {
    const permits = yield* Semaphore.make(MAX_CONCURRENT_OPS);
    const active = yield* Ref.make(false);
    const pending = yield* Ref.make(0);
    const isPendingOrActive = Effect.gen(function* () {
      return (yield* Ref.get(active)) || (yield* Ref.get(pending)) > 0;
    });
    const runExclusive = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.acquireUseRelease(
        Ref.update(pending, (count) => count + 1),
        () =>
          Effect.acquireUseRelease(
            permits.take(MAX_CONCURRENT_OPS),
            () =>
              Effect.acquireUseRelease(
                Ref.set(active, true),
                () => effect,
                () => Ref.set(active, false),
              ),
            () => permits.release(MAX_CONCURRENT_OPS),
          ),
        () => Ref.update(pending, (count) => count - 1),
      );
    const runBackground = Effect.fn("BotMaintenanceGate.runBackground")(function* <A, E, R>(
      effect: Effect.Effect<A, E, R>,
    ) {
      if ((yield* Ref.get(pending)) > 0 || (yield* Ref.get(active))) {
        return Option.none<A>();
      }
      const acquired = yield* permits.takeIfAvailable(1);
      if (!acquired) return Option.none<A>();
      return yield* Effect.ensuring(effect.pipe(Effect.asSome), permits.release(1));
    });
    const runWrite = Effect.fn("BotMaintenanceGate.runWrite")(function* <A, E, EBlocked, R>(
      effect: Effect.Effect<A, E, R>,
      onBlocked: () => EBlocked,
    ) {
      if ((yield* Ref.get(pending)) > 0 || (yield* Ref.get(active))) {
        return yield* Effect.fail(onBlocked());
      }
      const acquired = yield* permits.takeIfAvailable(1);
      if (!acquired) return yield* Effect.fail(onBlocked());
      return yield* Effect.ensuring(effect, permits.release(1));
    });
    return BotMaintenanceGate.of({
      active: Ref.get(active),
      isPendingOrActive,
      runExclusive,
      runBackground,
      runWrite,
    });
  }),
);
