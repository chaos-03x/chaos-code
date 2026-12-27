export interface BotSoulSeedInput {
  readonly existing: string | null;
  readonly goal: string;
}

/** Seeds a blank Bot's SOUL.md with its purpose; scheduling keeps its time zone separately. */
export function botSoulSeed(input: BotSoulSeedInput): string | null {
  const goal = input.goal.trim();
  if (goal.length === 0) return null;
  const addition = `## Goal\n${goal}`;
  const existing = (input.existing ?? "").trimEnd();
  return existing.length === 0 ? addition : `${existing}\n\n${addition}`;
}
