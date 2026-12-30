import { useGT } from "gt-react";
import { CheckIcon, CircleAlertIcon, PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { Alert, AlertDescription } from "../../ui/alert";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { BotMascot } from "../BotMascot";
import { BotPanelList, BotPanelRow, BotStatusDotText } from "../botPanelPrimitives";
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
    <BotPanelList data-testid="bot-group-bot-picker">
      {props.bots.map((bot) => {
        const selected = props.selectedKeys.includes(bot.key);
        return (
          <BotPanelRow
            key={bot.key}
            multiline
            tone={selected ? "primary" : "default"}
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
          </BotPanelRow>
        );
      })}
    </BotPanelList>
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
  const canSubmit = !props.disabled && !props.busy && botId.trim().length > 0;
  const submit = async () => {
    if (!canSubmit) return;
    const trimmedBotId = botId.trim();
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
    <div className="flex flex-col gap-2" data-testid="bot-group-advanced-member">
      <Button
        type="button"
        size="xs-multiline"
        variant="ghost-muted"
        className="self-start"
        aria-expanded={open}
        data-testid="bot-group-advanced-member-toggle"
        onClick={() => setOpen((value) => !value)}
      >
        {gt`Advanced: cross-machine reference`}
      </Button>
      {open ? (
        <div className="flex flex-col gap-2">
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
          <Button
            type="button"
            size="xs"
            variant="secondary"
            className="self-start"
            disabled={!canSubmit}
            data-testid="bot-group-add-member"
            onClick={() => void submit()}
          >
            <PlusIcon aria-hidden />
            {gt`Add member`}
          </Button>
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
    <div
      className="flex min-w-0 flex-wrap items-center gap-2 px-2.5 py-2"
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
          <BotStatusDotText tone="muted">{props.machineLabel}</BotStatusDotText>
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
        <BotStatusDotText tone="muted">{gt`Left`}</BotStatusDotText>
      )}
    </div>
  );
}
