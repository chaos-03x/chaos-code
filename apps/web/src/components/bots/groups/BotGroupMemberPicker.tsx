import { useGT } from "gt-react";
import { CheckIcon, CircleAlertIcon, PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { Alert, AlertDescription } from "../../ui/alert";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { BotMascot } from "../BotMascot";
import type { BotGroupAccessibleBot } from "./useBotGroupDirectory";

export function BotGroupBotPicker(props: {
  readonly bots: ReadonlyArray<BotGroupAccessibleBot>;
  readonly selectedKeys: ReadonlyArray<string>;
  readonly onToggle: (bot: BotGroupAccessibleBot) => void;
  readonly disabled?: boolean;
  readonly emptyMessage: string;
}) {
  const gt = useGT();
  if (props.bots.length === 0) {
    return (
      <p className="text-muted-foreground text-xs" data-testid="bot-group-bot-picker-empty">
        {props.emptyMessage}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-1" data-testid="bot-group-bot-picker">
      {props.bots.map((bot) => {
        const selected = props.selectedKeys.includes(bot.key);
        return (
          <Button
            key={bot.key}
            type="button"
            size="sm-multiline"
            variant={selected ? "default" : "outline"}
            aria-pressed={selected}
            disabled={props.disabled}
            data-testid={`bot-group-bot-option-${bot.key}`}
            onClick={() => props.onToggle(bot)}
          >
            <span className="flex min-w-0 flex-1 items-center gap-2">
              <BotMascot
                botId={bot.botId}
                name={bot.name}
                mascot={bot.mascot}
                status={bot.status}
                size={20}
              />
              <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
                <span className="max-w-full truncate font-medium">{bot.name}</span>
                <span className="max-w-full truncate text-2xs opacity-75">
                  {bot.machineLabel}
                  {bot.connected ? "" : ` · ${gt`offline`}`}
                </span>
              </span>
              {selected ? <CheckIcon aria-hidden className="size-3.5 shrink-0" /> : null}
            </span>
          </Button>
        );
      })}
    </div>
  );
}

export function BotGroupAdvancedMemberForm(props: {
  readonly disabled: boolean;
  readonly busy: boolean;
  readonly onAdd: (input: {
    readonly botId: string;
    readonly machineId?: string;
    readonly handle?: string;
  }) => Promise<{ readonly ok: boolean; readonly message?: string }>;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [botId, setBotId] = useState("");
  const [machineId, setMachineId] = useState("");
  const [handle, setHandle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    if (props.disabled || props.busy) return;
    const trimmedBotId = botId.trim();
    if (trimmedBotId.length === 0) {
      setError(gt`Enter a Bot ID or choose a named Bot above.`);
      return;
    }
    setError(null);
    const result = await props.onAdd({
      botId: trimmedBotId,
      ...(machineId.trim().length === 0 ? {} : { machineId: machineId.trim() }),
      ...(handle.trim().length === 0 ? {} : { handle: handle.trim() }),
    });
    if (!result.ok) {
      setError(result.message ?? gt`Could not add this member.`);
      return;
    }
    setBotId("");
    setMachineId("");
    setHandle("");
  };
  return (
    <div
      className="flex flex-col gap-2 rounded-lg border border-border/70 p-3"
      data-testid="bot-group-advanced-member"
    >
      <Button
        type="button"
        size="xs-multiline"
        variant="ghost-muted"
        aria-expanded={open}
        data-testid="bot-group-advanced-member-toggle"
        onClick={() => setOpen((value) => !value)}
      >
        {gt`Advanced: cross-machine reference`}
      </Button>
      {open ? (
        <div className="flex flex-col gap-2">
          <p className="text-muted-foreground text-2xs">
            {gt`Add a member by Bot ID when it is not listed above.`}
          </p>
          <Input
            size="compact"
            value={botId}
            disabled={props.disabled || props.busy}
            placeholder={gt`Bot ID`}
            aria-label={gt`Member Bot ID`}
            data-testid="bot-group-add-member-bot-id"
            onChange={(event) => setBotId(event.currentTarget.value)}
          />
          <Input
            size="compact"
            value={machineId}
            disabled={props.disabled || props.busy}
            placeholder={gt`Machine ID (optional)`}
            aria-label={gt`Member machine ID`}
            data-testid="bot-group-add-member-machine-id"
            onChange={(event) => setMachineId(event.currentTarget.value)}
          />
          <Input
            size="compact"
            value={handle}
            disabled={props.disabled || props.busy}
            placeholder={gt`Handle (optional)`}
            aria-label={gt`Member handle`}
            data-testid="bot-group-add-member-handle"
            onChange={(event) => setHandle(event.currentTarget.value)}
          />
          <div>
            <Button
              type="button"
              size="xs"
              disabled={props.disabled || props.busy}
              data-testid="bot-group-add-member"
              onClick={() => void submit()}
            >
              <PlusIcon aria-hidden />
              {gt`Add member`}
            </Button>
          </div>
          {error === null ? null : (
            <Alert variant="error" size="compact" data-testid="bot-group-advanced-member-error">
              <CircleAlertIcon aria-hidden />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
        </div>
      ) : null}
    </div>
  );
}

export function BotGroupMemberRow(props: {
  readonly displayName: string;
  readonly machineLabel: string;
  readonly mentionLabel: string;
  readonly active: boolean;
  readonly botId: string;
  readonly mascot: string | null;
  readonly removing?: boolean;
  readonly disabled?: boolean;
  readonly onRemove?: (() => void) | undefined;
}) {
  const gt = useGT();
  return (
    <li
      className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-border/60 px-2 py-2"
      data-testid={`bot-group-member-${props.botId}-${props.machineLabel}`}
    >
      <BotMascot
        botId={props.botId}
        name={props.displayName}
        mascot={props.mascot}
        status={props.active ? "active" : "archived"}
        size={24}
      />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate font-medium text-xs">{props.displayName}</span>
        <span className="flex min-w-0 max-w-full flex-wrap items-center gap-1">
          <Badge size="sm" variant="outline">
            {props.machineLabel}
          </Badge>
          <span className="max-w-full truncate font-mono text-2xs text-muted-foreground">
            {props.mentionLabel}
          </span>
        </span>
      </span>
      {props.active && props.onRemove !== undefined ? (
        <Button
          type="button"
          size="icon-micro"
          variant="ghost-destructive"
          disabled={props.disabled || props.removing === true}
          aria-label={gt`Remove ${{ name: props.displayName }}`}
          data-testid={`bot-group-member-remove-${props.botId}`}
          onClick={props.onRemove}
        >
          <XIcon aria-hidden />
        </Button>
      ) : (
        <Badge size="sm" variant="secondary">
          {gt`Left`}
        </Badge>
      )}
    </li>
  );
}
