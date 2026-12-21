import type { BotId, BotSummary, EnvironmentId } from "@t3tools/contracts";
import { filterBotsByQuery } from "@t3tools/client-runtime/bots";
import { T, useGT } from "gt-react";
import { CircleAlertIcon, InboxIcon, MessagesSquareIcon, SearchIcon } from "lucide-react";
import { useState } from "react";

import { cn, randomUUID } from "~/lib/utils";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { BotAvatar } from "./BotTopBar";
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
  const [mode, setMode] = useState<"item" | "side_chat">("item");
  const [goal, setGoal] = useState("");
  const [submitError, setSubmitError] = useState<string | null>(null);

  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setRequestId(randomUUID());
      setQuery("");
      setSelectedBotId(null);
      setMode("item");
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
  const canSubmit = !busy && selectedBot !== null && environmentId !== null;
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
      mode,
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
            <DialogDescription>
              <T>
                Ask a Bot to follow up on this thread. Choose whether the request becomes an inbox
                item or opens a side chat.
              </T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            {shownError !== null ? (
              <Alert variant="error" size="compact">
                <AlertDescription>{shownError}</AlertDescription>
              </Alert>
            ) : null}

            <Alert variant="warning" size="compact" data-testid="handoff-rpc-warning">
              <CircleAlertIcon />
              <AlertTitle>
                <T>Thread control handoff is not connected yet</T>
              </AlertTitle>
              <AlertDescription>
                <T>
                  The current WS RPCs can add a Bot item or open a side chat, but they do not expose
                  the handoff that transfers Thread Control. This request records the source thread
                  for follow-up without taking over the thread.
                </T>
              </AlertDescription>
            </Alert>

            <div className="flex flex-col gap-1 rounded-lg border border-border/70 bg-muted/25 px-3 py-2 text-xs">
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
                <SelectTrigger id="handoff-machine" className="w-full" disabled={busy}>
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
                <div className="flex h-7 items-center gap-1.5 rounded-md border border-input bg-background px-2 text-muted-foreground focus-within:ring-1 focus-within:ring-ring/70 focus-within:ring-inset">
                  <SearchIcon aria-hidden className="size-3.5 shrink-0" />
                  <Input
                    nativeInput
                    type="search"
                    size="compact"
                    value={query}
                    onChange={(event) => setQuery(event.currentTarget.value)}
                    placeholder={gt`Search bots`}
                    aria-label={gt`Filter bots`}
                  />
                </div>
              ) : null}
              {visibleBots.length === 0 ? (
                <p className="rounded-md border border-dashed border-border px-3 py-4 text-center text-muted-foreground text-xs">
                  {bots.length === 0 ? (
                    <T>No bots on this environment yet. Create one first.</T>
                  ) : (
                    <T>No bots match this filter.</T>
                  )}
                </p>
              ) : (
                <div
                  role="listbox"
                  aria-label={gt`Target Bot`}
                  className="flex max-h-44 flex-col gap-1 overflow-y-auto rounded-lg border border-border p-1.5"
                >
                  {visibleBots.map((bot) => {
                    const selected = selectedBotId === bot.id;
                    return (
                      <button
                        key={bot.id}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        onClick={() => setSelectedBotId(bot.id)}
                        className={cn(
                          "flex min-w-0 items-center gap-2 rounded-md border px-2 py-1.5 text-left transition-colors",
                          selected
                            ? "border-foreground/25 bg-foreground/[0.06]"
                            : "border-transparent hover:bg-accent/50",
                        )}
                      >
                        <BotAvatar bot={bot} />
                        <span className="min-w-0 flex-1 truncate text-sm font-medium">
                          {bot.name}
                        </span>
                        {bot.needsYou > 0 ? (
                          <span className="rounded-sm bg-warning/16 px-1 text-3xs text-warning-foreground">
                            {bot.needsYou}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="flex flex-col gap-1.5">
              <Label>
                <T>Delivery</T>
              </Label>
              <div
                role="radiogroup"
                aria-label={gt`Delivery mode`}
                className="grid gap-2 sm:grid-cols-2"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={mode === "item"}
                  onClick={() => setMode("item")}
                  className={cn(
                    "flex min-w-0 items-start gap-2 rounded-lg border p-2.5 text-left transition-colors",
                    mode === "item"
                      ? "border-foreground/25 bg-foreground/[0.05]"
                      : "border-border hover:bg-accent/40",
                  )}
                >
                  <InboxIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-sm font-medium">
                      <T>Add to Bot inbox</T>
                    </span>
                    <span className="text-muted-foreground text-xs">
                      <T>Idempotent item with the source thread reference.</T>
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={mode === "side_chat"}
                  onClick={() => setMode("side_chat")}
                  className={cn(
                    "flex min-w-0 items-start gap-2 rounded-lg border p-2.5 text-left transition-colors",
                    mode === "side_chat"
                      ? "border-foreground/25 bg-foreground/[0.05]"
                      : "border-border hover:bg-accent/40",
                  )}
                >
                  <MessagesSquareIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-sm font-medium">
                      <T>Open a side chat</T>
                    </span>
                    <span className="text-muted-foreground text-xs">
                      <T>
                        Opens a separate Bot chat. The side-chat open RPC has no idempotency key
                        yet, so a retry can create another chat.
                      </T>
                    </span>
                  </span>
                </button>
              </div>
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
              variant="outline"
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
