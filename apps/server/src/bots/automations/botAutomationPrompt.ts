// Native automation turns keep the owner's prompt first. User automations also get a compact
// footer so the bot can pause that exact rule and report completion.

const INTERNAL_AUTOMATION_PREFIXES = ["auto-pr-watch:", "look-around:", "tidy-up:"] as const;

const isInternalAutomation = (automationId: string): boolean =>
  INTERNAL_AUTOMATION_PREFIXES.some((prefix) => automationId.startsWith(prefix));

export function formatAutomationTurnPrompt(automation: {
  readonly automationId: string;
  readonly name: string;
  readonly config: Record<string, unknown>;
}): string {
  const trimmedPrompt =
    typeof automation.config.prompt === "string" ? automation.config.prompt.trim() : "";
  const prompt = trimmedPrompt.length > 0 ? trimmedPrompt : automation.name;
  if (isInternalAutomation(automation.automationId)) {
    return prompt;
  }
  return `${prompt}\n\n[Chaos automation metadata] automationId: ${automation.automationId}. When this automation is finished, call \`bot_automation_pause\` with this automationId and post a final summary.`;
}
