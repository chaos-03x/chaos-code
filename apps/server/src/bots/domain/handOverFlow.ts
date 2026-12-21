/**
 * Pure T3 Thread handover rollback state machine.
 *
 * Source: stablyai/orca @ fd496e64a (MIT)
 * Ported from src/shared/bots/hand-over-workspace.ts, adapted to T3 Thread granularity.
 */

export const LINEAGE_PARENT_CHANGED = "lineage_parent_changed";

export type HandOverPlacement = "restored" | "moved-since" | "left";

export type HandOverThreadOutcome =
  | { ok: true; sessionId: string }
  /** `stage` failed. After a refused notice, `placement` says where the Thread is: put back,
   *  left where the owner moved it since, or left under the bot because putting it back failed. */
  | {
      ok: false;
      stage: "move";
      error: unknown;
    }
  | {
      ok: false;
      stage: "notify";
      error: unknown;
      placement: HandOverPlacement;
    };

export type HandOverOutcome = HandOverThreadOutcome;

export type OwnerReader = () => string | Promise<string>;

export type HandOverThreadSteps = {
  /** Moves the T3 Thread under the bot. */
  move: () => Promise<void>;
  /** Tells the bot in its Thread and resolves to the continuation session id. */
  notify: () => Promise<string>;
  /** Puts the Thread back where it was. */
  restore: () => Promise<void>;
  /** Current Thread owner/claim, compared before and after the move to detect concurrent user action. */
  currentOwner: OwnerReader;
};

/** The owning store refused a conditional move back: the owner moved the Thread since. */
export function movedSince(error: unknown): boolean {
  if (error instanceof Error) {
    return (
      error.message.includes(LINEAGE_PARENT_CHANGED) ||
      (error as { code?: unknown }).code === LINEAGE_PARENT_CHANGED
    );
  }
  if (typeof error === "object" && error !== null) {
    const record = error as { message?: unknown; code?: unknown; reason?: unknown };
    return (
      record.code === LINEAGE_PARENT_CHANGED ||
      record.reason === LINEAGE_PARENT_CHANGED ||
      (typeof record.message === "string" && record.message.includes(LINEAGE_PARENT_CHANGED))
    );
  }
  return false;
}

/**
 * Moves the Thread, then tells the bot. A bot that cannot take it leaves no half-done handover:
 * the Thread goes back where it was, unless the owner changed concurrently, in which case the
 * newer user action is never overwritten.
 */
export async function handOverThread(steps: HandOverThreadSteps): Promise<HandOverThreadOutcome> {
  const ownerBefore = await steps.currentOwner();
  try {
    await steps.move();
  } catch (error) {
    return { ok: false, stage: "move", error };
  }
  try {
    return { ok: true, sessionId: await steps.notify() };
  } catch (error) {
    let ownerNow: string;
    try {
      ownerNow = await steps.currentOwner();
    } catch {
      // Cannot prove the owner is unchanged, so never restore over a possible newer action.
      return { ok: false, stage: "notify", error, placement: "moved-since" };
    }
    if (ownerNow !== ownerBefore) {
      return { ok: false, stage: "notify", error, placement: "moved-since" };
    }
    try {
      await steps.restore();
      return { ok: false, stage: "notify", error, placement: "restored" };
    } catch (restoreError) {
      return {
        ok: false,
        stage: "notify",
        error,
        placement: movedSince(restoreError) ? "moved-since" : "left",
      };
    }
  }
}

export const handOverFlow = handOverThread;
