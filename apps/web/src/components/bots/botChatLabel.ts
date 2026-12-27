/** The default native title "Home" is shown as a clear "Home chat" label in Bot surfaces. */
export function botChatDisplayTitle(title: string | null | undefined): string | null {
  const trimmed = title?.trim();
  if (trimmed === undefined || trimmed.length === 0 || trimmed.toLowerCase() === "home") {
    return null;
  }
  return trimmed;
}
