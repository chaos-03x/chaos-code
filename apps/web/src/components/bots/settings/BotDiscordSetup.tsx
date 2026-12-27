import { useGT } from "gt-react";
import { ChevronDownIcon, PlugIcon } from "lucide-react";

import { Alert, AlertDescription } from "../../ui/alert";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { Spinner } from "../../ui/spinner";
import type { BotConnectorCredentialFields } from "./BotConnectorsPanel";

const DISCORD_REQUIRED_SCOPES = ["bot"] as const;
const DISCORD_REQUIRED_INTENTS = [
  "GUILDS",
  "GUILD_MESSAGES",
  "DIRECT_MESSAGES",
  "MESSAGE_CONTENT",
] as const;
const DISCORD_REQUIRED_PERMISSIONS = [
  "View Channel",
  "Send Messages",
  "Read Message History",
  "Send Messages in Threads",
] as const;

/** Guided local Discord Gateway setup, distinct from remote MCP apps. */
export function BotDiscordSetup({
  credentials,
  accountId,
  displayName,
  pairingCode,
  allowedSenderIds,
  busy,
  onAccountIdChange,
  onDisplayNameChange,
  onPairingCodeChange,
  onAllowedSenderIdsChange,
  onCredentialChange,
  onConnect,
  onReset,
}: {
  readonly credentials: BotConnectorCredentialFields;
  readonly accountId: string;
  readonly displayName: string;
  readonly pairingCode: string;
  readonly allowedSenderIds: string;
  readonly busy: string | null;
  readonly onAccountIdChange: (value: string) => void;
  readonly onDisplayNameChange: (value: string) => void;
  readonly onPairingCodeChange: (value: string) => void;
  readonly onAllowedSenderIdsChange: (value: string) => void;
  readonly onCredentialChange: (key: keyof BotConnectorCredentialFields, value: string) => void;
  readonly onConnect: () => void;
  readonly onReset: () => void;
}) {
  const gt = useGT();
  return (
    <div
      className="flex flex-col gap-3 rounded-lg border border-border/80 bg-background/50 p-3"
      data-testid="bot-discord-setup"
    >
      <Alert variant="info" size="compact" data-testid="bot-discord-local-scope-note">
        <AlertDescription>
          {gt`This local Discord bot connects through the Discord Gateway to receive messages and reply as your Bot. It is separate from remote MCP apps in the catalog.`}
        </AlertDescription>
      </Alert>
      <div className="flex flex-col gap-2 rounded-lg border border-border/70 p-2.5 text-xs">
        <span className="font-medium text-foreground">{gt`Discord bot setup`}</span>
        <ol className="flex list-decimal flex-col gap-1.5 pl-4 text-muted-foreground">
          <li>{gt`Create a Discord application, add a Bot, and copy its bot token.`}</li>
          <li>
            {gt`Enable the privileged`}{" "}
            <code className="font-mono text-foreground">{gt`Message Content Intent`}</code>{" "}
            {gt`in the Developer Portal. The connector identifies with:`}{" "}
            <code className="break-words font-mono text-foreground">
              {DISCORD_REQUIRED_INTENTS.join(", ")}
            </code>
          </li>
          <li>
            {gt`Invite the bot with the scope`}{" "}
            <code className="font-mono text-foreground">{DISCORD_REQUIRED_SCOPES.join(", ")}</code>{" "}
            {gt`and permissions:`}{" "}
            <code className="break-words font-mono text-foreground">
              {DISCORD_REQUIRED_PERMISSIONS.join(", ")}
            </code>
          </li>
          <li>{gt`Paste the bot token below; it is stored write-only.`}</li>
        </ol>
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor="bot-connector-account-id">{gt`Account ID`}</Label>
        <Input
          id="bot-connector-account-id"
          size="compact"
          value={accountId}
          disabled={busy !== null}
          onChange={(event) => onAccountIdChange(event.currentTarget.value)}
          placeholder="my-discord-bot"
          aria-label={gt`Connector account ID`}
          data-testid="bot-connector-account-id"
        />
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor="bot-connector-discord-bot-token">{gt`Bot token`}</Label>
        <Input
          id="bot-connector-discord-bot-token"
          size="compact"
          type="password"
          autoComplete="off"
          value={credentials.botToken}
          disabled={busy !== null}
          onChange={(event) => onCredentialChange("botToken", event.currentTarget.value)}
          placeholder={gt`Discord bot token`}
          data-testid="bot-connector-discord-bot-token"
        />
        <p className="text-muted-foreground text-2xs">
          {gt`The bot token is write-only, never shown again, and cleared after connecting or discarding.`}
        </p>
      </div>
      <details
        className="group rounded-lg border border-border/70 px-2.5 py-1.5 text-xs"
        data-testid="bot-connector-advanced"
      >
        <summary className="flex cursor-pointer list-none items-center gap-1.5 text-muted-foreground [&::-webkit-details-marker]:hidden">
          <span className="min-w-0 flex-1">{gt`Owner, allowlist and advanced options`}</span>
          <ChevronDownIcon
            aria-hidden
            className="size-3.5 shrink-0 transition-transform group-open:rotate-180"
          />
        </summary>
        <div className="mt-2 flex flex-col gap-2">
          <div className="flex flex-col gap-1">
            <Label htmlFor="bot-connector-display-name">{gt`Display name`}</Label>
            <Input
              id="bot-connector-display-name"
              size="compact"
              value={displayName}
              disabled={busy !== null}
              onChange={(event) => onDisplayNameChange(event.currentTarget.value)}
              placeholder={gt`Display name (optional)`}
              data-testid="bot-connector-display-name"
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="bot-connector-pairing-code">{gt`Pairing code`}</Label>
            <Input
              id="bot-connector-pairing-code"
              size="compact"
              value={pairingCode}
              disabled={busy !== null}
              onChange={(event) => onPairingCodeChange(event.currentTarget.value)}
              placeholder={gt`Pairing code (optional)`}
              data-testid="bot-connector-pairing-code"
            />
            <p className="text-muted-foreground text-2xs">
              {gt`The first Discord user who sends this code in direct messages becomes the owner account.`}
            </p>
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="bot-connector-allowed-senders">{gt`Allowed sender IDs`}</Label>
            <Input
              id="bot-connector-allowed-senders"
              size="compact"
              value={allowedSenderIds}
              disabled={busy !== null}
              onChange={(event) => onAllowedSenderIdsChange(event.currentTarget.value)}
              placeholder={gt`Allowed sender IDs (comma separated)`}
              data-testid="bot-connector-allowed-senders"
            />
          </div>
        </div>
      </details>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          disabled={busy !== null || accountId.trim().length === 0}
          data-testid="bot-connector-submit"
          onClick={onConnect}
        >
          {busy === "connect" ? <Spinner size="xs" /> : <PlugIcon />}
          {gt`Connect`}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy !== null}
          data-testid="bot-connector-reset"
          onClick={onReset}
        >
          {gt`Reset`}
        </Button>
      </div>
    </div>
  );
}
