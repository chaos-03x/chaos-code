import type { BotId } from "@t3tools/contracts/botMcp";
import type { BotSummary } from "@t3tools/contracts/bots";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { filterBotsByQuery } from "@t3tools/client-runtime/bots";
import { T, useGT } from "gt-react";
import { SearchIcon } from "lucide-react";
import { useState } from "react";

import { randomUUID } from "~/lib/utils";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Empty, EmptyHeader, EmptyTitle } from "../ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { BotMascot } from "./BotMascot";
import { BotStatusDotText } from "./botPanelPrimitives";
import type { BotMachineOption, HandoffFormInput } from "./useBotsController";

export interface HandToBotDialogProps {
  readonly open: boolean;
  readonly bots: ReadonlyArray<BotSummary>;
  readonly machines: ReadonlyArray<BotMachineOption>;
  readonly environmentId: EnvironmentId | null;
  readonly sourceThread: HandoffFormInput["sourceThread"];
  readonly sourceThreadTitle: string | null;
  readonly submitting?: boolean | undefined;
  readonly error?: string | null | undefined;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSelectEnvironment: (environmentId: EnvironmentId) => void;
  readonly onCreateBot?: (() => void) | undefined;
  readonly onSubmit: (
    input: HandoffFormInput,
  ) => Promise<{ readonly ok: boolean; readonly error?: string | undefined }>;
}

export function HandToBotDialog({
  open,
  bots,
  machines,
  environmentId,
  sourceThread,
  sourceThreadTitle,
  submitting = false,
  error = null,
  onOpenChange,
  onSelectEnvironment,
  onCreateBot,
  onSubmit,
}: HandToBotDialogProps) {
  const gt = useGT();
  const [wasOpen, setWasOpen] = useState(open);
  const [requestId, setRequestId] = useState(() => randomUUID());
  const [query, setQuery] = useState("");
  const [selectedBotId, setSelectedBotId] = useState<BotId | null>(null);
  const [goal, setGoal] = useState("");
  const [submitError, setSubmitError] = useState<string | null>(null);

  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setRequestId(randomUUID());
      setQuery("");
      setSelectedBotId(null);
      setGoal("");
      setSubmitError(null);
    }
  }

  const visibleBots = filterBotsByQuery(bots, query);
  const selectedBot =
    selectedBotId === null ? null : (bots.find((bot) => bot.id === selectedBotId) ?? null);
  const sourceLabel = sourceThreadTitle?.trim() || gt`Current thread`;
  const sourceRefLabel =
    sourceThread === null
      ? gt`No active thread`
      : `${sourceThread.environmentId} / ${sourceThread.threadId}`;
  const busy = submitting;
  const canSubmit =
    !busy && selectedBot !== null && environmentId !== null && sourceThread !== null;
  const machineItems = machines.map((machine) => ({
    value: machine.environmentId,
    label: machine.label,
  }));
  const selectedMachine = machines.find((machine) => machine.environmentId === environmentId);
  const shownError = submitError ?? error;

  const submit = async () => {
    if (!canSubmit || selectedBot === null) return;
    setSubmitError(null);
    const result = await onSubmit({
      botId: selectedBot.id,
      goal: goal.trim(),
      sourceThread,
      sourceThreadTitle,
      clientRequestId: requestId,
    });
    if (result.ok) {
      onOpenChange(false);
      return;
    }
    setSubmitError(result.error ?? gt`Could not hand this thread to the Bot.`);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && submitting) return;
        onOpenChange(nextOpen);
      }}
    >
      <DialogPopup className="max-w-xl" data-testid="hand-to-bot-dialog">
        <form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <T>Hand to Bot</T>
            </DialogTitle>
          </DialogHeader>
          <DialogPanel>
            {shownError !== null ? (
              <Alert variant="error" size="compact">
                <AlertDescription>{shownError}</AlertDescription>
              </Alert>
            ) : null}

            <div className="flex flex-col gap-1 text-xs">
              <span className="font-medium text-foreground">{sourceLabel}</span>
              <span className="truncate text-muted-foreground">{sourceRefLabel}</span>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="handoff-machine">
                <T>Target environment</T>
              </Label>
              <Select
                items={machineItems}
                value={environmentId}
                onValueChange={(value) => {
                  if (typeof value === "string" && value.length > 0) {
                    setSelectedBotId(null);
                    onSelectEnvironment(value as EnvironmentId);
                  }
                }}
              >
                <SelectTrigger
                  id="handoff-machine"
                  size="sm"
                  variant="ghost"
                  className="w-full"
                  disabled={busy}
                >
                  <EnvironmentMachineIcon
                    kind={selectedMachine?.machine ?? "server"}
                    className="size-3.5 shrink-0"
                  />
                  <SelectValue placeholder={gt`Choose environment`} />
                </SelectTrigger>
                <SelectPopup>
                  {machines.map((machine) => (
                    <SelectItem key={machine.environmentId} value={machine.environmentId}>
                      <EnvironmentMachineIcon kind={machine.machine} className="size-3.5" />
                      {machine.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <Label>
                  <T>Target Bot</T>
                </Label>
                {onCreateBot !== undefined ? (
                  <Button type="button" size="micro" variant="ghost-muted" onClick={onCreateBot}>
                    <T>Create a Bot</T>
                  </Button>
                ) : null}
              </div>
              {bots.length > 4 ? (
                <InputGroup>
                  <InputGroupAddon>
                    <SearchIcon aria-hidden />
                  </InputGroupAddon>
                  <InputGroupInput
                    type="search"
                    size="compact"
                    value={query}
                    onChange={(event) => setQuery(event.currentTarget.value)}
                    placeholder={gt`Search bots`}
                    aria-label={gt`Filter bots`}
                  />
                </InputGroup>
              ) : null}
              {visibleBots.length === 0 ? (
                <Empty size="compact" className="min-h-0" data-testid="hand-to-bot-empty">
                  <EmptyHeader>
                    <EmptyTitle>
                      {bots.length === 0 ? gt`No bots yet` : gt`No matching bots`}
                    </EmptyTitle>
                  </EmptyHeader>
                </Empty>
              ) : (
                <div
                  role="listbox"
                  aria-label={gt`Target Bot`}
                  className="flex max-h-44 flex-col divide-y divide-border/50 overflow-y-auto"
                >
                  {visibleBots.map((bot) => {
                    const selected = selectedBotId === bot.id;
                    return (
                      <Button
                        key={bot.id}
                        type="button"
                        role="option"
                        size="sm-multiline"
                        variant={selected ? "secondary" : "ghost"}
                        aria-selected={selected}
                        onClick={() => setSelectedBotId(bot.id)}
                        className="w-full min-w-0 justify-start text-left"
                      >
                        <BotMascot
                          botId={bot.id}
                          mascot={bot.mascot ?? null}
                          name={bot.name}
                          status={bot.status}
                          needsYou={bot.needsYou}
                          working={bot.working}
                          size={28}
                          className="shrink-0"
                        />
                        <span className="min-w-0 flex-1 truncate text-sm font-medium">
                          {bot.name}
                        </span>
                        {bot.needsYou > 0 ? (
                          <BotStatusDotText tone="warning" className="shrink-0">
                            {bot.needsYou}
                          </BotStatusDotText>
                        ) : null}
                      </Button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="handoff-goal">
                <T>Goal or notes</T>
                <span className="font-normal text-muted-foreground text-xs">({gt`optional`})</span>
              </Label>
              <Textarea
                id="handoff-goal"
                rows={3}
                value={goal}
                disabled={busy}
                onChange={(event) => setGoal(event.currentTarget.value)}
                placeholder={gt`What should the Bot pick up or report back?`}
              />
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              disabled={submitting}
              onClick={() => onOpenChange(false)}
            >
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={!canSubmit} data-testid="handoff-submit">
              {submitting ? <Spinner size="xs" /> : null}
              {submitting ? gt`Handing off…` : gt`Hand to Bot`}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
