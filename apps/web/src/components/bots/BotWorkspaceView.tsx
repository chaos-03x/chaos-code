import type {
  BotConnectorPlatform,
  BotId,
  BotMemoryPath,
  BotSummary,
  EnvironmentId,
} from "@t3tools/contracts";
import { mSource, msg, T, useGT } from "gt-react";
import {
  ArrowLeftIcon,
  BotIcon,
  BrainIcon,
  CheckIcon,
  CircleAlertIcon,
  ClockIcon,
  CopyIcon,
  HistoryIcon,
  InboxIcon,
  ListTodoIcon,
  MessagesSquareIcon,
  PauseIcon,
  PlayIcon,
  PlugIcon,
  RefreshCwIcon,
  SendIcon,
  ServerIcon,
  Trash2Icon,
  Undo2Icon,
  UsersIcon,
  WorkflowIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useReducer, useState } from "react";
import { useNavigate } from "@tanstack/react-router";

import { requestConfirmDialog } from "~/confirmDialog";
import { isElectron } from "~/env";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { cn, randomUUID } from "~/lib/utils";
import { buildThreadRouteParams } from "~/threadRoutes";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarInset } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import {
  workerControlStateLabel,
  workerRunStatusLabel,
  workerRunStatusVariant,
} from "./BotWorkerList";
import { BotAvatar } from "./BotTopBar";
import {
  type BotActionTraceView,
  type BotAutomationView,
  type BotChatView,
  type BotConnectorAccountView,
  type BotGroupView,
  type BotMachineOption,
  type BotsControllerState,
  type BotItemView,
  type BotWaitDecision,
  type BotWaitView,
  botChatThreadRef,
  botItemSummaryStatusToServer,
  createMemoryEditorState,
  defaultAutomationTimeZone,
  makeDefaultBotRpcInvoker,
  reduceMemoryEditorState,
  switchPreflightSatisfied,
  useBotsController,
  useBotsStore,
} from "./useBotsController";

type WorkspaceTab = "home" | "items" | "memory" | "extended" | "groups" | "machine";

const TABS: ReadonlyArray<{
  readonly id: WorkspaceTab;
  readonly icon: typeof BotIcon;
}> = [
  { id: "home", icon: BotIcon },
  { id: "items", icon: InboxIcon },
  { id: "memory", icon: BrainIcon },
  { id: "extended", icon: WorkflowIcon },
  { id: "groups", icon: UsersIcon },
  { id: "machine", icon: ServerIcon },
];

function workspaceTabLabel(gt: ReturnType<typeof useGT>, tab: WorkspaceTab): string {
  switch (tab) {
    case "home":
      return gt`Home`;
    case "items":
      return gt`Items & needs`;
    case "memory":
      return gt`Memory & SOUL`;
    case "extended":
      return gt`Automations & connectors`;
    case "groups":
      return gt`Groups`;
    case "machine":
      return gt`Machine & data`;
  }
}

function confirmAction(message: string): Promise<boolean> {
  return Promise.resolve(requestConfirmDialog(message, { variant: "destructive" })).then(
    (answer) => answer === true,
  );
}

function statusBadge(bot: BotSummary) {
  switch (bot.status) {
    case "active":
      return (
        <Badge size="sm" variant="success">
          <T>Active</T>
        </Badge>
      );
    case "paused":
      return (
        <Badge size="sm" variant="warning">
          <T>Paused</T>
        </Badge>
      );
    case "archived":
      return (
        <Badge size="sm" variant="secondary">
          <T>Archived</T>
        </Badge>
      );
  }
}

function chatStatusLabel(gt: ReturnType<typeof useGT>, status: BotChatView["status"]): string {
  switch (status) {
    case "open":
      return gt`Open`;
    case "archived":
      return gt`Archived`;
    case "closed":
      return gt`Closed`;
  }
}

/**
 * The chat's native T3 thread, or the honest state of a thread that does not exist yet. The
 * Bot UI never renders its own composer: a chat is read in the thread the server bound to it.
 */
export function NativeChatThread({
  chat,
  disabled,
  onOpen,
  onRetry,
}: {
  readonly chat: BotChatView;
  readonly disabled: boolean;
  readonly onOpen: () => void;
  readonly onRetry: () => void;
}) {
  const gt = useGT();
  const ref = botChatThreadRef(chat);
  if (ref !== null) {
    return (
      <div className="flex min-w-0 items-center gap-2 rounded-lg border border-border/70 bg-muted/20 px-3 py-2 text-xs">
        <MessagesSquareIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate font-mono text-2xs">{ref.threadId}</span>
        <Button
          type="button"
          size="micro"
          variant="outline"
          disabled={disabled}
          data-testid="bot-chat-open-thread"
          onClick={onOpen}
        >
          {gt`Open thread`}
        </Button>
      </div>
    );
  }
  const state = chat.locationState ?? null;
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-border/70 px-3 py-2 text-xs">
      <span className="text-muted-foreground" data-testid="bot-chat-thread-state">
        {state === "closed"
          ? gt`This chat's native thread is closed.`
          : state === "preparing"
            ? gt`Preparing the native thread…`
            : state === "failed"
              ? gt`The native thread could not start.`
              : gt`No native thread yet.`}
      </span>
      {/* Only an open chat can be prepared: bots.chats.ensureReady rejects a closed one every time. */}
      {chat.status === "open" ? (
        <Button
          type="button"
          size="micro"
          variant="outline"
          disabled={disabled}
          data-testid="bot-chat-thread-retry"
          onClick={onRetry}
        >
          <RefreshCwIcon />
          {gt`Retry`}
        </Button>
      ) : null}
    </div>
  );
}

function UnavailableState({
  message,
  onRetry,
  onBack,
}: {
  message: string;
  onRetry: () => void;
  onBack: () => void;
}) {
  const gt = useGT();
  return (
    <SidebarInset className="h-svh min-h-0 overflow-hidden md:h-dvh">
      <Empty className="flex-1">
        <EmptyHeader className="max-w-md">
          <EmptyTitle>
            <T>Bots are unavailable</T>
          </EmptyTitle>
          <EmptyDescription>{message}</EmptyDescription>
          <div className="mt-4 flex justify-center gap-2">
            <Button size="sm" variant="ghost-muted" onClick={onBack}>
              <ArrowLeftIcon />
              {gt`Back to threads`}
            </Button>
            <Button size="sm" variant="outline" onClick={onRetry}>
              <RefreshCwIcon />
              {gt`Retry`}
            </Button>
          </div>
        </EmptyHeader>
      </Empty>
    </SidebarInset>
  );
}

export function BotWorkspaceView() {
  const gt = useGT();
  const navigate = useNavigate();
  const controller = useBotsStore((state) => state.controller);
  const bots = useBotsController();
  const [tab, setTab] = useState<WorkspaceTab>("home");
  const [tabBotId, setTabBotId] = useState(controller.selectedBotId);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [copyOpen, setCopyOpen] = useState(false);
  const [copyName, setCopyName] = useState("");
  const [copyIncludeMemory, setCopyIncludeMemory] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [sideChatTitle, setSideChatTitle] = useState("");

  if (tabBotId !== controller.selectedBotId) {
    setTabBotId(controller.selectedBotId);
    setTab("home");
    setCopyOpen(false);
    setCopyError(null);
  }

  const selectedBotId = controller.selectedBotId;
  const environmentId = controller.environmentId;
  const selectedBot = controller.selectedBot;
  const summary = controller.shell.bots.find((bot) => bot.id === selectedBotId) ?? null;
  const areaProps = workspaceAreaProps("bot", 1, gt`Bot workspace`);

  if (selectedBotId === null) return null;

  if (controller.disabled || controller.status === "unavailable") {
    return (
      <div className="contents" data-testid="bot-workspace">
        <UnavailableState
          message={
            controller.error ??
            gt`Bots are disabled or unavailable on this environment. Native threads still work.`
          }
          onRetry={() => void bots.reload()}
          onBack={() => void useBotsStore.getState().selectBot(null)}
        />
      </div>
    );
  }

  if (selectedBot === null) {
    return (
      <SidebarInset {...areaProps} data-testid="bot-workspace" role="main">
        <div className="flex flex-1 items-center justify-center gap-2 text-muted-foreground text-sm">
          <Spinner size="sm" />
          <T>Loading Bot…</T>
        </div>
      </SidebarInset>
    );
  }

  const homeChat = controller.selectedHomeChat;
  const needs = controller.shell.needs.filter((need) => need.botId === selectedBotId);
  const items = controller.shell.items;
  const selectedBotSummary: BotSummary = summary ?? {
    id: selectedBot.botId,
    name: selectedBot.name,
    status: selectedBot.status,
    needsYou: 0,
    working: 0,
    createdAt: selectedBot.createdAt,
    updatedAt: selectedBot.updatedAt,
  };

  const runAction = async (key: string, action: () => Promise<void>) => {
    if (pendingAction !== null) return;
    setPendingAction(key);
    try {
      await action();
    } finally {
      setPendingAction(null);
    }
  };

  const pauseOrResume = () =>
    runAction("toggle-status", async () => {
      const nextStatus = selectedBot.status === "active" ? "paused" : "active";
      const result = await useBotsStore.getState().updateBot({
        botId: selectedBot.botId,
        status: nextStatus,
      });
      if (!result.ok)
        toastManager.add({
          type: "error",
          title: gt`Could not update Bot status`,
          description: result.error.message,
        });
    });

  const removeBot = async () => {
    const confirmed = await confirmAction(
      gt`Delete ${{ name: selectedBot.name }}? This removes its home chat, items, memory and worker bindings.`,
    );
    if (!confirmed) return;
    await runAction("delete", async () => {
      const result = await useBotsStore.getState().deleteBot(selectedBot.botId);
      if (!result.ok) {
        toastManager.add({
          type: "error",
          title: gt`Could not delete Bot`,
          description: result.error.message,
        });
      }
    });
  };

  const submitCopy = async () => {
    const name = copyName.trim();
    if (name.length === 0 || pendingAction !== null) return;
    setCopyError(null);
    setPendingAction("copy");
    try {
      const result = await useBotsStore.getState().copyBot({
        sourceBotId: selectedBot.botId,
        name,
        includeMemory: copyIncludeMemory,
      });
      if (!result.ok) {
        setCopyError(result.error.message);
        return;
      }
      setCopyOpen(false);
      setCopyName("");
      setCopyIncludeMemory(false);
    } finally {
      setPendingAction(null);
    }
  };

  const resetHomeChat = async () => {
    if (homeChat === null) return;
    const confirmed = await confirmAction(
      gt`Start a fresh home chat? The current home chat is archived and remains in history.`,
    );
    if (!confirmed) return;
    await runAction("reset-chat", async () => {
      const chat = await useBotsStore.getState().resetHomeChat(selectedBot.botId, homeChat.chatId);
      if (chat !== null) openNativeThread(chat);
    });
  };

  /**
   * Chats live in native T3 threads, so opening one is a route change into the real composer
   * instead of a second chat surface here. The Bot overlay closes with it.
   */
  const openNativeThread = (chat: BotChatView | null): boolean => {
    const ref = botChatThreadRef(chat);
    if (ref === null) return false;
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
    void useBotsStore.getState().selectBot(null);
    return true;
  };

  const openHomeChatThread = () =>
    runAction("open-home-chat", async () => {
      const chat = await useBotsStore.getState().openHomeChat(selectedBot.botId);
      openNativeThread(chat);
    });

  const openSideChat = async () => {
    const title = sideChatTitle.trim();
    if (title.length === 0 || pendingAction !== null) return;
    await runAction("open-side-chat", async () => {
      const chat = await useBotsStore.getState().openSideChat(selectedBot.botId, title);
      setSideChatTitle("");
      openNativeThread(chat);
    });
  };

  return (
    <SidebarInset
      {...areaProps}
      data-testid="bot-workspace"
      className="h-svh min-h-0 overflow-hidden overscroll-y-none md:h-dvh"
      role="main"
    >
      <WorkspacePageHeader electron={isElectron} className="gap-2">
        <Button
          type="button"
          size="sm"
          variant="ghost-muted"
          aria-label={gt`Back to threads`}
          onClick={() => {
            void useBotsStore.getState().selectBot(null);
          }}
        >
          <ArrowLeftIcon />
          {gt`Threads`}
        </Button>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <BotAvatar bot={selectedBotSummary} className="size-7 rounded-lg text-sm" />
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex min-w-0 items-center gap-2">
              <h1 className="truncate font-semibold text-sm">{selectedBot.name}</h1>
              {statusBadge(selectedBotSummary)}
              {selectedBotSummary.needsYou > 0 ? (
                <Badge size="sm" variant="warning">
                  {gt`${{ count: selectedBotSummary.needsYou }} need you`}
                </Badge>
              ) : null}
              {selectedBotSummary.working > 0 ? (
                <Badge size="sm" variant="secondary">
                  {gt`${{ count: selectedBotSummary.working }} working`}
                </Badge>
              ) : null}
            </div>
            <span className="truncate text-muted-foreground text-xs">
              {selectedBot.defaultMachine
                ? gt`Default machine: ${{ machine: selectedBot.defaultMachine }}`
                : gt`Default machine: server default`}
              {" · "}
              {selectedBot.projectBindings.length > 0
                ? gt`${{ count: selectedBot.projectBindings.length }} project bindings`
                : gt`No project bindings`}
            </span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pendingAction !== null}
            onClick={() => {
              setCopyName(`${selectedBot.name} copy`);
              setCopyIncludeMemory(false);
              setCopyError(null);
              setCopyOpen(true);
            }}
          >
            <CopyIcon />
            {gt`Copy`}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pendingAction !== null}
            onClick={() => void pauseOrResume()}
          >
            {selectedBot.status === "active" ? <PauseIcon /> : <PlayIcon />}
            {selectedBot.status === "active" ? gt`Pause` : gt`Resume`}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost-destructive"
            disabled={pendingAction !== null}
            onClick={() => void removeBot()}
          >
            <Trash2Icon />
            {gt`Delete`}
          </Button>
        </div>
      </WorkspacePageHeader>

      <div className="flex min-h-0 flex-1 flex-col gap-2 px-(--workspace-gutter-start) pr-(--workspace-gutter-end) pb-4">
        <div className="flex flex-wrap gap-1 border-border border-b pb-2">
          {TABS.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(item.id)}
                className={cn(
                  "flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-sm transition-colors",
                  active
                    ? "bg-foreground/[0.08] font-medium text-foreground"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground",
                )}
              >
                <Icon aria-hidden className="size-3.5" />
                {workspaceTabLabel(gt, item.id)}
              </button>
            );
          })}
        </div>

        {controller.notice !== null && tab !== "machine" ? (
          <Alert variant="info" size="compact" data-testid="bot-workspace-notice">
            <CircleAlertIcon />
            <AlertDescription>{controller.notice}</AlertDescription>
            <AlertAction>
              <Button
                type="button"
                size="icon-micro"
                variant="ghost-muted"
                aria-label={gt`Dismiss notice`}
                onClick={() => useBotsStore.getState().setNotice(null)}
              >
                <XIcon />
              </Button>
            </AlertAction>
          </Alert>
        ) : null}

        {controller.status === "error" && controller.error !== null ? (
          <Alert variant="error" size="compact">
            <CircleAlertIcon />
            <AlertDescription>{controller.error}</AlertDescription>
            <AlertAction>
              <Button
                type="button"
                size="micro"
                variant="ghost-muted"
                onClick={() => void bots.reload()}
              >
                <RefreshCwIcon />
                {gt`Retry`}
              </Button>
            </AlertAction>
          </Alert>
        ) : null}

        <ScrollArea className="min-h-0 flex-1" hideScrollbars={false}>
          <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 px-1 pb-8">
            {tab === "home" ? (
              <div className="grid gap-4 md:grid-cols-2">
                <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <MessagesSquareIcon aria-hidden className="size-4 text-muted-foreground" />
                      <h2 className="font-medium text-sm">{gt`Home chat`}</h2>
                    </div>
                    {homeChat ? (
                      <Badge size="sm" variant="secondary">
                        {chatStatusLabel(gt, homeChat.status)}
                      </Badge>
                    ) : null}
                  </div>
                  {homeChat ? (
                    <div className="flex flex-col gap-1 rounded-lg border border-border/70 bg-muted/20 px-3 py-2 text-xs">
                      <span className="font-medium text-foreground">
                        {homeChat.title?.trim() || gt`Home`}
                      </span>
                      <span className="truncate font-mono text-2xs text-muted-foreground">
                        {homeChat.chatId}
                      </span>
                    </div>
                  ) : (
                    <p className="text-muted-foreground text-sm">
                      {controller.status === "loading"
                        ? gt`Loading home chat…`
                        : gt`No home chat loaded.`}
                    </p>
                  )}
                  {homeChat ? (
                    <NativeChatThread
                      chat={homeChat}
                      disabled={pendingAction !== null}
                      onOpen={() => openNativeThread(homeChat)}
                      onRetry={() => void openHomeChatThread()}
                    />
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={pendingAction !== null}
                      onClick={() => void openHomeChatThread()}
                    >
                      <MessagesSquareIcon />
                      {gt`Open home chat`}
                    </Button>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={pendingAction !== null || homeChat === null}
                      onClick={() => void resetHomeChat()}
                    >
                      <RefreshCwIcon />
                      {gt`Reset home chat`}
                    </Button>
                  </div>
                  <p className="text-muted-foreground text-xs">
                    {gt`The home chat lives in a native T3 thread. Resetting archives it and starts a new one; items and memory stay intact.`}
                  </p>
                </section>

                <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <InboxIcon aria-hidden className="size-4 text-muted-foreground" />
                      <h2 className="font-medium text-sm">{gt`Overview`}</h2>
                    </div>
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-label={gt`Refresh Bot`}
                      disabled={controller.busy || pendingAction !== null}
                      onClick={() =>
                        void runAction("refresh", async () => {
                          await useBotsStore.getState().refreshSelectedBot();
                        })
                      }
                    >
                      {controller.busy ? <Spinner size="xs" /> : <RefreshCwIcon />}
                    </Button>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="rounded-lg border border-border/70 bg-muted/20 px-3 py-2">
                      <div className="text-muted-foreground text-xs">{gt`Needs you`}</div>
                      <div className="font-semibold text-lg tabular-nums">
                        {selectedBotSummary.needsYou}
                      </div>
                    </div>
                    <div className="rounded-lg border border-border/70 bg-muted/20 px-3 py-2">
                      <div className="text-muted-foreground text-xs">{gt`Working`}</div>
                      <div className="font-semibold text-lg tabular-nums">
                        {selectedBotSummary.working}
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-col gap-1 text-xs">
                    <span className="font-medium text-foreground">
                      {gt`${{ count: items.length }} inbox items`}
                    </span>
                    {needs.length > 0 ? (
                      <ul className="flex flex-col gap-1">
                        {needs.slice(0, 4).map((need) => (
                          <li
                            key={need.id}
                            className="flex min-w-0 items-center gap-1.5 text-muted-foreground"
                          >
                            <span className="size-1.5 shrink-0 rounded-full bg-warning" />
                            <span className="truncate">{need.title}</span>
                            {need.passive === true ? (
                              <Badge size="sm" variant="secondary">
                                {gt`Waiting`}
                              </Badge>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <span className="text-muted-foreground">
                        {gt`Nothing needs your attention right now.`}
                      </span>
                    )}
                  </div>
                </section>

                <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4 md:col-span-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <MessagesSquareIcon aria-hidden className="size-4 text-muted-foreground" />
                      <h2 className="font-medium text-sm">{gt`Side chats`}</h2>
                    </div>
                    <span className="text-muted-foreground text-xs">
                      {gt`${{ count: controller.sideChats.length }} side chats`}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex w-full max-w-sm min-w-0 flex-1">
                      <Input
                        value={sideChatTitle}
                        disabled={pendingAction !== null}
                        onChange={(event) => setSideChatTitle(event.currentTarget.value)}
                        placeholder={gt`Side chat title`}
                        aria-label={gt`New side chat title`}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            void openSideChat();
                          }
                        }}
                      />
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      disabled={pendingAction !== null || sideChatTitle.trim().length === 0}
                      onClick={() => void openSideChat()}
                    >
                      <MessagesSquareIcon />
                      {gt`Open side chat`}
                    </Button>
                  </div>
                  {controller.sideChats.length === 0 ? (
                    <p className="text-muted-foreground text-xs">
                      {gt`No side chats for this Bot yet.`}
                    </p>
                  ) : (
                    <ul className="flex flex-col gap-1.5">
                      {controller.sideChats.map((chat) => (
                        <li
                          key={chat.chatId}
                          className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-border/70 px-3 py-2 text-xs"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="min-w-0 flex-1 truncate font-medium">
                              {chat.title?.trim() || gt`Side chat`}
                            </span>
                            <Badge
                              size="sm"
                              variant={chat.status === "open" ? "secondary" : "outline"}
                            >
                              {chatStatusLabel(gt, chat.status)}
                            </Badge>
                            {chat.status === "open" ? (
                              <Button
                                type="button"
                                size="micro"
                                variant="ghost-muted"
                                disabled={pendingAction !== null}
                                onClick={() =>
                                  void runAction(`close-side-chat:${chat.chatId}`, async () => {
                                    await useBotsStore
                                      .getState()
                                      .closeSideChat(selectedBot.botId, chat.chatId);
                                  })
                                }
                              >
                                {gt`Close`}
                              </Button>
                            ) : null}
                          </div>
                          <NativeChatThread
                            chat={chat}
                            disabled={pendingAction !== null}
                            onOpen={() => openNativeThread(chat)}
                            onRetry={() =>
                              void runAction(`retry-side-chat:${chat.chatId}`, async () => {
                                const ready = await useBotsStore
                                  .getState()
                                  .ensureChatReady(selectedBot.botId, chat.chatId);
                                if (ready === null) {
                                  toastManager.add({
                                    type: "error",
                                    title: gt`Could not start this side chat`,
                                    description: gt`The server did not report a native thread for it.`,
                                  });
                                  return;
                                }
                                if (!openNativeThread(ready)) {
                                  toastManager.add({
                                    type: "info",
                                    title: gt`Side chat is not ready yet`,
                                    description: gt`The server did not bind a ready native thread yet.`,
                                  });
                                }
                              })
                            }
                          />
                        </li>
                      ))}
                    </ul>
                  )}
                  <p className="text-muted-foreground text-xs">
                    {gt`Side chats are persisted for this Bot. Closing one hands its report to the home chat.`}
                  </p>
                </section>
              </div>
            ) : null}

            {tab === "items" ? (
              <ItemsPanel
                controller={controller}
                botId={selectedBot.botId}
                homeChatId={homeChat?.chatId ?? null}
              />
            ) : null}

            {tab === "memory" ? (
              <MemoryPanel
                key={selectedBot.botId}
                controller={controller}
                botId={selectedBot.botId}
                environmentId={environmentId}
              />
            ) : null}

            {tab === "extended" ? (
              <div className="grid gap-4 md:grid-cols-2">
                <AutomationsPanel controller={controller} botId={selectedBot.botId} />
                <ConnectorsPanel controller={controller} botId={selectedBot.botId} />
                <section className="flex flex-col gap-2 rounded-xl border border-border bg-card p-4 md:col-span-2">
                  <h2 className="font-medium text-sm">{gt`Bot profile`}</h2>
                  <dl className="grid gap-2 text-xs sm:grid-cols-2">
                    <div className="flex gap-2">
                      <dt className="text-muted-foreground">{gt`Bot ID`}</dt>
                      <dd className="truncate font-mono">{selectedBot.botId}</dd>
                    </div>
                    <div className="flex gap-2">
                      <dt className="text-muted-foreground">{gt`Template`}</dt>
                      <dd className="truncate">{selectedBot.templateId ?? gt`Blank`}</dd>
                    </div>
                    <div className="flex gap-2">
                      <dt className="text-muted-foreground">{gt`Active epoch`}</dt>
                      <dd className="tabular-nums">{selectedBot.activeEpoch}</dd>
                    </div>
                    <div className="flex gap-2">
                      <dt className="text-muted-foreground">{gt`Created`}</dt>
                      <dd>{new Date(selectedBot.createdAt).toLocaleString()}</dd>
                    </div>
                  </dl>
                </section>
              </div>
            ) : null}

            {tab === "groups" ? <GroupsPanel controller={controller} /> : null}

            {tab === "machine" ? (
              <div className="flex flex-col gap-4">
                <MachinePanel
                  controller={controller}
                  botId={selectedBot.botId}
                  machines={bots.machines}
                />
                <WorkersPanel controller={controller} botId={selectedBot.botId} />
                <ActionsPanel controller={controller} botId={selectedBot.botId} />
              </div>
            ) : null}
          </div>
        </ScrollArea>
      </div>

      <Dialog
        open={copyOpen}
        onOpenChange={(open) => {
          if (!open && pendingAction === "copy") return;
          setCopyOpen(open);
        }}
      >
        <DialogPopup className="max-w-md">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void submitCopy();
            }}
          >
            <DialogHeader>
              <DialogTitle>{gt`Copy Bot`}</DialogTitle>
              <DialogDescription>
                {gt`Create an independent copy of ${{ name: selectedBot.name }}.`}
              </DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-3 px-6 pb-4">
              {copyError !== null ? (
                <Alert variant="error" size="compact">
                  <AlertDescription>{copyError}</AlertDescription>
                </Alert>
              ) : null}
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="bot-copy-name">{gt`Name`}</Label>
                <Input
                  id="bot-copy-name"
                  value={copyName}
                  disabled={pendingAction === "copy"}
                  onChange={(event) => setCopyName(event.currentTarget.value)}
                  maxLength={64}
                />
              </div>
              <label className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2 text-sm">
                <span>
                  <span className="font-medium">{gt`Include memory`}</span>
                  <span className="block text-muted-foreground text-xs">
                    {gt`Copies SOUL.md and MEMORY.md to the new Bot.`}
                  </span>
                </span>
                <Switch
                  checked={copyIncludeMemory}
                  disabled={pendingAction === "copy"}
                  onCheckedChange={setCopyIncludeMemory}
                />
              </label>
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={pendingAction === "copy"}
                onClick={() => setCopyOpen(false)}
              >
                {gt`Cancel`}
              </Button>
              <Button
                type="submit"
                disabled={pendingAction === "copy" || copyName.trim().length === 0}
              >
                {pendingAction === "copy" ? <Spinner size="xs" /> : <CopyIcon />}
                {gt`Create copy`}
              </Button>
            </DialogFooter>
          </form>
        </DialogPopup>
      </Dialog>
    </SidebarInset>
  );
}

const ITEM_STATUSES = ["planned", "working", "waiting", "needs_you", "done", "canceled"] as const;

function actionTraceChain(action: BotActionTraceView): string {
  return [
    action.operationId ?? "-",
    action.actionId,
    action.commandId ?? "-",
    action.runId ?? "-",
  ].join(" → ");
}

function actionStatusLabel(
  gt: ReturnType<typeof useGT>,
  status: BotActionTraceView["status"],
): string {
  switch (status) {
    case "pending":
      return gt`Pending`;
    case "claimed":
      return gt`Claimed`;
    case "dispatched_unknown":
      return gt`Dispatch unconfirmed`;
    case "accepted":
      return gt`Accepted`;
    case "frozen_unknown":
      return gt`Frozen, unknown`;
    case "completed":
      return gt`Completed`;
    case "cancelled":
      return gt`Canceled`;
    case "rejected":
      return gt`Rejected`;
  }
}

function actionStatusVariant(
  status: BotActionTraceView["status"],
): "secondary" | "warning" | "success" | "error" | "outline" {
  switch (status) {
    case "pending":
    case "claimed":
    case "accepted":
      return "secondary";
    case "dispatched_unknown":
    case "frozen_unknown":
      return "warning";
    case "completed":
      return "success";
    case "cancelled":
      return "outline";
    case "rejected":
      return "error";
  }
}

export function WorkersPanel({
  controller,
  botId,
}: {
  readonly controller: BotsControllerState;
  readonly botId: BotId;
}) {
  const gt = useGT();
  const workers = controller.shell.workers.filter((worker) => worker.botId === botId);
  return (
    <section
      data-testid="bot-workers-panel"
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex items-center gap-2">
        <ServerIcon aria-hidden className="size-4 text-muted-foreground" />
        <h2 className="font-medium text-sm">{gt`Workers`}</h2>
        <Badge size="sm" variant="secondary">
          {workers.length}
        </Badge>
      </div>
      <p className="text-muted-foreground text-xs">
        {gt`Run status comes from the thread's native run; control state says who drives the thread. They are shown separately.`}
      </p>
      {workers.length === 0 ? (
        <p className="text-muted-foreground text-sm">{gt`No workers recorded for this Bot yet.`}</p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {workers.map((worker) => {
            const run = controller.workerRuns[`${worker.environmentId}:${worker.threadId}`];
            const runStatus = run?.runStatus ?? "unknown";
            const latestRunId = run?.latestRunId ?? null;
            const title = worker.title?.trim() || gt`Thread ${{ id: worker.threadId.slice(0, 8) }}`;
            return (
              <li
                key={`${worker.botId}:${worker.environmentId}:${worker.threadId}`}
                data-testid={`bot-worker-${worker.threadId}`}
                className="flex flex-col gap-1.5 rounded-lg border border-border/70 px-3 py-2 text-xs"
              >
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span className="min-w-0 flex-1 truncate font-medium">{title}</span>
                  <Badge
                    size="sm"
                    variant={workerRunStatusVariant(runStatus)}
                    data-testid={`bot-worker-run-status-${worker.threadId}`}
                  >
                    {gt`Run: ${{ status: workerRunStatusLabel(gt, runStatus) }}`}
                  </Badge>
                  <Badge
                    size="sm"
                    variant="outline"
                    data-testid={`bot-worker-control-state-${worker.threadId}`}
                  >
                    {gt`Control: ${{ state: workerControlStateLabel(gt, worker.controlState) }}`}
                  </Badge>
                </div>
                <div className="flex min-w-0 flex-wrap items-center gap-2 text-muted-foreground text-2xs">
                  <span className="truncate">
                    {worker.environmentId} · {worker.threadId}
                  </span>
                  <span
                    className="truncate font-mono"
                    data-testid={`bot-worker-latest-run-${worker.threadId}`}
                  >
                    {latestRunId === null
                      ? gt`Latest run: none`
                      : gt`Latest run: ${{ runId: latestRunId }}`}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function ActionsPanel({
  controller,
  botId,
}: {
  readonly controller: BotsControllerState;
  readonly botId: BotId;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const recheck = async (actionId: string) => {
    if (busy !== null) return;
    setBusy(actionId);
    setNotice(null);
    setError(null);
    try {
      const result = await useBotsStore.getState().recheckAction(botId, actionId);
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      setNotice(
        result.value.resolved
          ? gt`The target confirmed this action settled.`
          : gt`The target still cannot prove what happened to this action.`,
      );
    } finally {
      setBusy(null);
    }
  };

  return (
    <section
      data-testid="bot-actions-panel"
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex items-center gap-2">
        <HistoryIcon aria-hidden className="size-4 text-muted-foreground" />
        <h2 className="font-medium text-sm">{gt`Actions & Recovery`}</h2>
        <Badge size="sm" variant="secondary">
          {controller.actions.length}
        </Badge>
      </div>
      <p className="text-muted-foreground text-xs">
        {gt`Operation → action → command → run. Frozen actions need a target receipt recheck.`}
      </p>
      {error !== null ? (
        <Alert variant="error" size="compact">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {notice !== null ? (
        <Alert variant="info" size="compact" data-testid="bot-action-recheck-notice">
          <AlertDescription>{notice}</AlertDescription>
          <AlertAction>
            <Button
              type="button"
              size="icon-micro"
              variant="ghost-muted"
              aria-label={gt`Dismiss notice`}
              onClick={() => setNotice(null)}
            >
              <XIcon />
            </Button>
          </AlertAction>
        </Alert>
      ) : null}
      {controller.actions.length === 0 ? (
        <p className="text-muted-foreground text-sm">{gt`No Bot actions are recorded yet.`}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {controller.actions.map((action) => (
            <li
              key={action.actionId}
              data-testid={`bot-action-${action.actionId}`}
              className="flex flex-col gap-2 rounded-lg border border-border/80 bg-background/50 p-3 text-xs"
            >
              <div className="flex flex-wrap items-start gap-2">
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="truncate font-medium">{action.commandType}</span>
                  <span
                    data-testid="bot-action-trace-chain"
                    className="wrap-break-word font-mono text-2xs text-muted-foreground"
                  >
                    {actionTraceChain(action)}
                  </span>
                </div>
                <Badge size="sm" variant={actionStatusVariant(action.status)}>
                  {actionStatusLabel(gt, action.status)}
                </Badge>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-muted-foreground text-2xs">
                <span data-testid="bot-action-target" className="truncate font-mono">
                  {action.targetEnvironmentId}
                  {action.targetThreadId === null ? "" : ` · ${action.targetThreadId}`}
                </span>
                <span>{gt`Attempt ${{ attempt: action.attemptNumber }}`}</span>
                <span>{new Date(action.updatedAt).toLocaleString()}</span>
              </div>
              {action.lastError !== null ? (
                <p data-testid="bot-action-error" className="text-destructive text-xs">
                  {action.lastError}
                </p>
              ) : null}
              {action.status === "frozen_unknown" ? (
                <div>
                  <Button
                    type="button"
                    size="micro"
                    variant="outline"
                    disabled={busy !== null}
                    data-testid={`bot-action-recheck-${action.actionId}`}
                    onClick={() => void recheck(action.actionId)}
                  >
                    {busy === action.actionId ? <Spinner size="xs" /> : <RefreshCwIcon />}
                    {gt`Recheck target receipt`}
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function itemStatusLabel(gt: ReturnType<typeof useGT>, status: string): string {
  switch (status) {
    case "planned":
      return gt`Planned`;
    case "working":
      return gt`Working`;
    case "waiting":
      return gt`Waiting`;
    case "needs_you":
      return gt`Needs you`;
    case "done":
      return gt`Done`;
    case "canceled":
    case "cancelled":
      return gt`Canceled`;
    default:
      return status;
  }
}

function itemStatusVariant(
  status: string,
): "default" | "secondary" | "warning" | "success" | "error" | "outline" {
  switch (status) {
    case "working":
      return "secondary";
    case "waiting":
      return "outline";
    case "needs_you":
      return "warning";
    case "done":
      return "success";
    case "canceled":
    case "cancelled":
      return "secondary";
    default:
      return "outline";
  }
}

function InputFilter({
  value,
  onChange,
  placeholder,
  label,
}: {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly placeholder: string;
  readonly label: string;
}) {
  return (
    <div className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-input bg-background px-2 text-muted-foreground focus-within:ring-1 focus-within:ring-ring/70 focus-within:ring-inset">
      <ListTodoIcon aria-hidden className="size-3.5 shrink-0" />
      <input
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
        placeholder={placeholder}
        aria-label={label}
        className="h-7 min-w-0 flex-1 bg-transparent p-0 text-xs text-foreground outline-none placeholder:text-muted-foreground"
      />
    </div>
  );
}

export function ItemsPanel({
  controller,
  botId,
  homeChatId,
}: {
  readonly controller: BotsControllerState;
  readonly botId: BotId;
  readonly homeChatId: string | null;
}) {
  const gt = useGT();
  const [itemQuery, setItemQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [newTitle, setNewTitle] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [newDoneMeans, setNewDoneMeans] = useState("");
  const [commentItemId, setCommentItemId] = useState<string | null>(null);
  const [commentBody, setCommentBody] = useState("");
  const [waitReason, setWaitReason] = useState("");
  const [waitKind, setWaitKind] = useState("decision");
  const [resolvingWaitId, setResolvingWaitId] = useState<string | null>(null);
  const [resolutionText, setResolutionText] = useState("");
  const [answeringWaitId, setAnsweringWaitId] = useState<string | null>(null);
  const [answerText, setAnswerText] = useState("");
  const [answerNotice, setAnswerNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const queryWords = itemQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const items = controller.shell.items.filter((item) => {
    if (statusFilter !== "all") {
      const serverStatus =
        controller.serverItemStatusById[item.id] ?? botItemSummaryStatusToServer(item.status);
      if (serverStatus !== statusFilter) return false;
    }
    if (queryWords.length === 0) return true;
    const haystack = [
      item.title,
      item.description ?? "",
      item.doneMeans ?? "",
      item.id,
      item.closeNote ?? "",
    ]
      .join(" ")
      .toLowerCase();
    return queryWords.every((word) => haystack.includes(word));
  });
  const needs = controller.shell.needs.filter((need) => need.botId === botId);

  const perform = async (key: string, action: () => Promise<void>) => {
    if (busy !== null) return;
    setBusy(key);
    try {
      await action();
    } finally {
      setBusy(null);
    }
  };

  const createItem = () => {
    const title = newTitle.trim();
    if (title.length === 0 || busy !== null) return;
    void perform("create-item", async () => {
      await useBotsStore.getState().createItem(botId, {
        title,
        description: newDescription.trim().length > 0 ? newDescription.trim() : null,
        doneMeans: newDoneMeans.trim().length > 0 ? newDoneMeans.trim() : null,
        status: "planned",
        chatId: homeChatId,
      });
      setNewTitle("");
      setNewDescription("");
      setNewDoneMeans("");
    });
  };

  const addComment = (itemId: string) => {
    const body = commentBody.trim();
    if (body.length === 0 || busy !== null) return;
    void perform(`comment:${itemId}`, async () => {
      await useBotsStore.getState().addComment(itemId, body);
      setCommentBody("");
      setCommentItemId(null);
    });
  };

  const createWait = () => {
    const reason = waitReason.trim();
    if (reason.length === 0 || busy !== null) return;
    void perform("create-wait", async () => {
      await useBotsStore.getState().upsertWait(botId, {
        reason,
        kind: waitKind,
        itemId: null,
        chatId: homeChatId,
      });
      setWaitReason("");
    });
  };

  const answerWaitFor = (wait: BotWaitView, decision: BotWaitDecision) => {
    if (busy !== null) return;
    const expectedVersion = controller.waitVersions[wait.waitId];
    void perform(`answer-wait:${wait.waitId}:${decision.kind}`, async () => {
      setAnswerNotice(null);
      const result = await useBotsStore
        .getState()
        .answerWait(botId, wait.waitId, decision, expectedVersion);
      if (!result.ok) {
        toastManager.add({
          type: "error",
          title: gt`Could not answer this wait`,
          description: result.error.message,
        });
        return;
      }
      setAnsweringWaitId(null);
      setAnswerText("");
      if (result.value.outcome === "already_resolved") {
        setAnswerNotice(gt`Already answered. The latest waits were refreshed.`);
        return;
      }
      if (result.value.notice !== undefined && result.value.notice !== null) {
        setAnswerNotice(result.value.notice);
        return;
      }
      setAnswerNotice(
        result.value.outcome === "replayed"
          ? gt`Decision already recorded.`
          : gt`Decision recorded.`,
      );
    });
  };

  return (
    <div className="flex flex-col gap-4" data-testid="bot-items-panel">
      <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ListTodoIcon aria-hidden className="size-4 text-muted-foreground" />
            <h2 className="font-medium text-sm">{gt`Inbox items`}</h2>
            <Badge size="sm" variant="secondary">
              {controller.shell.items.length}
            </Badge>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <InputFilter
              value={itemQuery}
              onChange={setItemQuery}
              placeholder={gt`Filter items`}
              label={gt`Filter items`}
            />
            <div className="flex gap-1">
              <button
                type="button"
                aria-pressed={statusFilter === "all"}
                onClick={() => setStatusFilter("all")}
                className={cn(
                  "h-7 rounded-md border px-2 text-xs",
                  statusFilter === "all"
                    ? "border-foreground/20 bg-foreground/[0.08]"
                    : "border-transparent text-muted-foreground hover:bg-accent",
                )}
              >
                {gt`All`}
              </button>
              {ITEM_STATUSES.map((status) => (
                <button
                  key={status}
                  type="button"
                  aria-pressed={statusFilter === status}
                  onClick={() => setStatusFilter(status)}
                  className={cn(
                    "h-7 rounded-md border px-2 text-xs",
                    statusFilter === status
                      ? "border-foreground/20 bg-foreground/[0.08]"
                      : "border-transparent text-muted-foreground hover:bg-accent",
                  )}
                >
                  {itemStatusLabel(gt, status)}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="grid gap-2 rounded-lg border border-dashed border-border p-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1 sm:col-span-2">
            <Label htmlFor="bot-item-title">{gt`New item`}</Label>
            <Input
              id="bot-item-title"
              value={newTitle}
              disabled={busy !== null}
              onChange={(event) => setNewTitle(event.currentTarget.value)}
              placeholder={gt`What should the Bot track?`}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  createItem();
                }
              }}
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="bot-item-done">{gt`Done means`}</Label>
            <Input
              id="bot-item-done"
              value={newDoneMeans}
              disabled={busy !== null}
              onChange={(event) => setNewDoneMeans(event.currentTarget.value)}
              placeholder={gt`Optional completion condition`}
            />
          </div>
          <div className="flex flex-col gap-1 sm:col-span-2">
            <Label htmlFor="bot-item-description">{gt`Description`}</Label>
            <Textarea
              id="bot-item-description"
              rows={2}
              value={newDescription}
              disabled={busy !== null}
              onChange={(event) => setNewDescription(event.currentTarget.value)}
              placeholder={gt`Optional context or acceptance notes`}
            />
          </div>
          <div className="sm:col-span-2">
            <Button
              type="button"
              size="sm"
              disabled={busy !== null || newTitle.trim().length === 0}
              onClick={createItem}
            >
              <SendIcon />
              {gt`Create item`}
            </Button>
          </div>
        </div>

        {controller.shell.items.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {gt`No inbox items yet. Create one above or ask the Bot to track work.`}
          </p>
        ) : items.length === 0 ? (
          <p className="text-muted-foreground text-sm">{gt`No items match these filters.`}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {items.map((item) => {
              const serverStatus =
                controller.serverItemStatusById[item.id] ??
                botItemSummaryStatusToServer(item.status);
              const comments = controller.comments.filter((comment) => comment.itemId === item.id);
              const openComment = commentItemId === item.id;
              return (
                <li
                  key={item.id}
                  data-testid={`bot-item-${item.id}`}
                  className="flex flex-col gap-2 rounded-lg border border-border/80 bg-background/50 p-3"
                >
                  <div className="flex flex-wrap items-start gap-2">
                    <div className="flex min-w-0 flex-1 items-start gap-2">
                      <span className="mt-0.5 font-mono text-muted-foreground text-xs">
                        #{item.number}
                      </span>
                      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="wrap-break-word font-medium text-sm">{item.title}</span>
                        {item.description ? (
                          <span className="whitespace-pre-wrap text-muted-foreground text-xs">
                            {item.description}
                          </span>
                        ) : null}
                        {item.doneMeans ? (
                          <span className="text-muted-foreground text-xs">
                            <span className="font-medium text-foreground">{gt`Done means:`}</span>{" "}
                            {item.doneMeans}
                          </span>
                        ) : null}
                        {item.closeNote ? (
                          <span className="text-muted-foreground text-xs">
                            <span className="font-medium text-foreground">{gt`Close note:`}</span>{" "}
                            {item.closeNote}
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <Badge size="sm" variant={itemStatusVariant(serverStatus)}>
                      {itemStatusLabel(gt, serverStatus)}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {ITEM_STATUSES.map((status) => (
                      <Button
                        key={status}
                        type="button"
                        size="micro"
                        variant={serverStatus === status ? "default" : "outline"}
                        disabled={busy !== null || serverStatus === status}
                        onClick={() =>
                          void perform(`item-status:${item.id}:${status}`, async () => {
                            await useBotsStore.getState().updateItem(item.id, {
                              status: status as BotItemView["status"],
                              expectedVersion: item.version,
                            });
                          })
                        }
                      >
                        {itemStatusLabel(gt, status)}
                      </Button>
                    ))}
                    <Button
                      type="button"
                      size="micro"
                      variant="ghost-muted"
                      onClick={() => {
                        setCommentItemId(openComment ? null : item.id);
                        setCommentBody("");
                      }}
                    >
                      {gt`Comments`} ({comments.length})
                    </Button>
                  </div>
                  {comments.length > 0 ? (
                    <ul className="flex flex-col gap-1 rounded-md bg-muted/30 px-2 py-1.5">
                      {comments.map((comment) => (
                        <li key={comment.commentId} className="text-xs">
                          <span className="font-medium">{comment.authorKind}</span>
                          {": "}
                          <span className="text-muted-foreground">{comment.body}</span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {openComment ? (
                    <div className="flex items-end gap-2">
                      <Textarea
                        rows={2}
                        value={commentBody}
                        disabled={busy !== null}
                        onChange={(event) => setCommentBody(event.currentTarget.value)}
                        placeholder={gt`Add a comment for the Bot or worker`}
                        aria-label={gt`Comment body`}
                      />
                      <Button
                        type="button"
                        size="sm"
                        disabled={busy !== null || commentBody.trim().length === 0}
                        onClick={() => addComment(item.id)}
                      >
                        <SendIcon />
                        {gt`Add`}
                      </Button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
        <p className="text-muted-foreground text-2xs">
          {gt`Comments load from persisted item history.`}
        </p>
      </section>

      <div className="grid gap-4 md:grid-cols-2">
        <section className="flex flex-col gap-2 rounded-xl border border-border bg-card p-4">
          <div className="flex items-center gap-2">
            <CircleAlertIcon aria-hidden className="size-4 text-muted-foreground" />
            <h2 className="font-medium text-sm">{gt`Needs you`}</h2>
            <Badge size="sm" variant="warning">
              {needs.filter((need) => need.passive !== true).length}
            </Badge>
          </div>
          <p className="text-muted-foreground text-xs">
            {gt`From bots.now.get. Passive external waits are shown separately and never count toward the badge.`}
          </p>
          {needs.length === 0 ? (
            <p className="text-muted-foreground text-sm">{gt`No active needs for this Bot.`}</p>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {needs.map((need) => (
                <li
                  key={need.id}
                  className="flex min-w-0 items-start gap-2 rounded-md border border-border/70 px-2.5 py-2 text-xs"
                >
                  <span className="mt-1 size-1.5 shrink-0 rounded-full bg-warning" />
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{need.title}</span>
                    <span className="text-muted-foreground">{need.kind}</span>
                  </span>
                  {need.passive === true ? (
                    <Badge size="sm" variant="secondary">
                      {gt`Passive wait`}
                    </Badge>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="flex flex-col gap-2 rounded-xl border border-border bg-card p-4">
          <div className="flex items-center gap-2">
            <ClockIcon aria-hidden className="size-4 text-muted-foreground" />
            <h2 className="font-medium text-sm">{gt`Waits`}</h2>
            <Badge size="sm" variant="secondary">
              {controller.waits.length}
            </Badge>
          </div>
          <p className="text-muted-foreground text-xs">
            {gt`Active waits load from persisted Bot waits.`}
          </p>
          <div className="flex flex-wrap items-end gap-2">
            <div className="flex min-w-40 flex-1 flex-col gap-1">
              <Label htmlFor="bot-wait-reason">{gt`New wait reason`}</Label>
              <Input
                id="bot-wait-reason"
                value={waitReason}
                disabled={busy !== null}
                onChange={(event) => setWaitReason(event.currentTarget.value)}
                placeholder={gt`What are we waiting for?`}
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="bot-wait-kind">{gt`Kind`}</Label>
              <Select
                items={[
                  { value: "decision", label: gt`Decision` },
                  { value: "approval", label: gt`Approval` },
                  { value: "waiting_chat", label: gt`Waiting chat` },
                  { value: "owner_action", label: gt`Owner action` },
                ]}
                value={waitKind}
                onValueChange={(value) => {
                  if (typeof value === "string") setWaitKind(value);
                }}
              >
                <SelectTrigger id="bot-wait-kind" size="sm" className="w-32">
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="decision">{gt`Decision`}</SelectItem>
                  <SelectItem value="approval">{gt`Approval`}</SelectItem>
                  <SelectItem value="waiting_chat">{gt`Waiting chat`}</SelectItem>
                  <SelectItem value="owner_action">{gt`Owner action`}</SelectItem>
                </SelectPopup>
              </Select>
            </div>
            <Button
              type="button"
              size="sm"
              disabled={busy !== null || waitReason.trim().length === 0}
              onClick={createWait}
            >
              {gt`Add wait`}
            </Button>
          </div>
          {answerNotice !== null ? (
            <Alert variant="info" size="compact" data-testid="bot-wait-answer-notice">
              <AlertDescription>{answerNotice}</AlertDescription>
              <AlertAction>
                <Button
                  type="button"
                  size="icon-micro"
                  variant="ghost-muted"
                  aria-label={gt`Dismiss notice`}
                  onClick={() => setAnswerNotice(null)}
                >
                  <XIcon />
                </Button>
              </AlertAction>
            </Alert>
          ) : null}
          {controller.waits.length === 0 ? (
            <p className="text-muted-foreground text-sm">{gt`No active waits for this Bot.`}</p>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {controller.waits.map((wait) => (
                <li
                  key={wait.waitId}
                  data-testid={`bot-wait-${wait.waitId}`}
                  className="flex flex-col gap-1.5 rounded-md border border-border/70 px-2.5 py-2 text-xs"
                >
                  <div className="flex min-w-0 items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <span className="block font-medium">{wait.reason}</span>
                      <span className="text-muted-foreground">
                        {wait.kind}
                        {wait.resolution ? ` · ${wait.resolution}` : ""}
                      </span>
                    </div>
                    <Badge
                      size="sm"
                      variant={
                        wait.status === "active"
                          ? "warning"
                          : wait.status === "resolved"
                            ? "success"
                            : "secondary"
                      }
                    >
                      {wait.status}
                    </Badge>
                  </div>
                  {wait.status === "active" ? (
                    <div className="flex flex-col gap-2">
                      <div className="flex flex-wrap gap-1.5">
                        <Button
                          type="button"
                          size="micro"
                          variant="outline"
                          disabled={busy !== null}
                          onClick={() => answerWaitFor(wait, { kind: "approve" })}
                        >
                          <CheckIcon />
                          {gt`Approve`}
                        </Button>
                        <Button
                          type="button"
                          size="micro"
                          variant="outline"
                          disabled={busy !== null}
                          onClick={() => answerWaitFor(wait, { kind: "reject" })}
                        >
                          <XIcon />
                          {gt`Reject`}
                        </Button>
                        <Button
                          type="button"
                          size="micro"
                          variant="ghost-muted"
                          disabled={busy !== null}
                          onClick={() => {
                            setAnsweringWaitId(
                              answeringWaitId === wait.waitId ? null : wait.waitId,
                            );
                            setAnswerText("");
                          }}
                        >
                          {gt`Answer`}
                        </Button>
                        <Button
                          type="button"
                          size="micro"
                          variant="outline"
                          disabled={busy !== null}
                          onClick={() => {
                            setResolvingWaitId(wait.waitId);
                            setResolutionText("");
                          }}
                        >
                          {gt`Resolve`}
                        </Button>
                        <Button
                          type="button"
                          size="micro"
                          variant="ghost-muted"
                          disabled={busy !== null}
                          onClick={() =>
                            void perform(`cancel-wait:${wait.waitId}`, async () => {
                              await useBotsStore
                                .getState()
                                .resolveWait(wait.waitId, undefined, "cancelled");
                            })
                          }
                        >
                          {gt`Cancel`}
                        </Button>
                      </div>
                      {answeringWaitId === wait.waitId ? (
                        <div className="flex items-end gap-2">
                          <Input
                            value={answerText}
                            disabled={busy !== null}
                            onChange={(event) => setAnswerText(event.currentTarget.value)}
                            placeholder={gt`Answer the Bot`}
                            aria-label={gt`Wait answer`}
                            onKeyDown={(event) => {
                              if (event.key !== "Enter") return;
                              event.preventDefault();
                              const text = answerText.trim();
                              if (text.length > 0) answerWaitFor(wait, { kind: "answer", text });
                            }}
                          />
                          <Button
                            type="button"
                            size="sm"
                            disabled={busy !== null || answerText.trim().length === 0}
                            onClick={() => {
                              const text = answerText.trim();
                              if (text.length > 0) answerWaitFor(wait, { kind: "answer", text });
                            }}
                          >
                            <SendIcon />
                            {gt`Send answer`}
                          </Button>
                        </div>
                      ) : null}
                      {resolvingWaitId === wait.waitId ? (
                        <div className="flex items-end gap-2">
                          <Input
                            value={resolutionText}
                            disabled={busy !== null}
                            onChange={(event) => setResolutionText(event.currentTarget.value)}
                            placeholder={gt`Resolution note`}
                            aria-label={gt`Wait resolution`}
                          />
                          <Button
                            type="button"
                            size="sm"
                            disabled={busy !== null}
                            onClick={() =>
                              void perform(`resolve-wait:${wait.waitId}`, async () => {
                                await useBotsStore
                                  .getState()
                                  .resolveWait(
                                    wait.waitId,
                                    resolutionText.trim() || undefined,
                                    "resolved",
                                  );
                                setResolvingWaitId(null);
                                setResolutionText("");
                              })
                            }
                          >
                            {gt`Resolve`}
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

export function MemoryPanel({
  controller,
  botId,
  environmentId,
}: {
  readonly controller: BotsControllerState;
  readonly botId: BotId;
  readonly environmentId: EnvironmentId | null;
}) {
  const gt = useGT();
  const [memory, dispatch] = useReducer(
    reduceMemoryEditorState,
    "MEMORY.md" as BotMemoryPath,
    createMemoryEditorState,
  );
  const [reloadToken, setReloadToken] = useState(0);
  const [revisionError, setRevisionError] = useState<string | null>(null);
  const memoryPath = memory.path;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the selected memory file and revision history from the environment RPC
  useEffect(() => {
    if (environmentId === null) return;
    let cancelled = false;
    const attempt = reloadToken;
    const invoker = makeDefaultBotRpcInvoker(environmentId);
    dispatch({ type: "load-started" });
    void Promise.all([
      invoker.homeFileRead(botId, memoryPath),
      invoker.memoryRevisionsList(botId, memoryPath),
    ]).then(([fileResult, revisionsResult]) => {
      if (cancelled || attempt !== reloadToken) return;
      if (!fileResult.ok) {
        if (fileResult.error.kind === "disabled") {
          useBotsStore.getState().reportFailure(fileResult.error);
        }
        dispatch({ type: "load-failed", failure: fileResult.error });
        return;
      }
      dispatch({
        type: "load-succeeded",
        content: fileResult.value.content,
        revision: fileResult.value.revision,
        ...(revisionsResult.ok ? { revisions: revisionsResult.value.revisions } : {}),
      });
      if (revisionsResult.ok) {
        setRevisionError(null);
      } else {
        if (revisionsResult.error.kind === "disabled") {
          useBotsStore.getState().reportFailure(revisionsResult.error);
        }
        setRevisionError(revisionsResult.error.message);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [botId, environmentId, memoryPath, reloadToken]);

  const reloadRevisions = async () => {
    if (environmentId === null) return;
    const result = await makeDefaultBotRpcInvoker(environmentId).memoryRevisionsList(
      botId,
      memoryPath,
    );
    if (result.ok) {
      dispatch({ type: "revisions-loaded", revisions: result.value.revisions });
      setRevisionError(null);
    } else {
      if (result.error.kind === "disabled") useBotsStore.getState().reportFailure(result.error);
      setRevisionError(result.error.message);
    }
  };

  const saveMemory = async () => {
    if (environmentId === null || memory.baseRevision === null || memory.saving) return;
    const clientRequestId = memory.pendingClientRequestId ?? randomUUID();
    dispatch({ type: "save-started", clientRequestId });
    const result = await makeDefaultBotRpcInvoker(environmentId).homeFileWrite(botId, {
      path: memory.path,
      content: memory.content,
      baseVersion: memory.baseRevision,
      clientRequestId,
    });
    if (!result.ok) {
      if (result.error.kind === "disabled") useBotsStore.getState().reportFailure(result.error);
      dispatch({ type: "save-failed", failure: result.error });
      return;
    }
    dispatch({
      type: "save-succeeded",
      revision: result.value.revision,
      content: result.value.content,
    });
    await reloadRevisions();
  };

  const undoRevision = async (revision: number) => {
    if (environmentId === null || memory.saving) return;
    dispatch({ type: "undo-started" });
    const result = await makeDefaultBotRpcInvoker(environmentId).memoryRevisionUndo(botId, {
      revision,
      clientRequestId: randomUUID(),
    });
    if (!result.ok) {
      if (result.error.kind === "disabled") useBotsStore.getState().reportFailure(result.error);
      dispatch({ type: "save-failed", failure: result.error });
      return;
    }
    dispatch({
      type: "undo-succeeded",
      revision: result.value.revision,
      content: result.value.content,
    });
    await reloadRevisions();
  };

  const retryLoad = () => {
    setRevisionError(null);
    setReloadToken((value) => value + 1);
  };

  const paths: ReadonlyArray<BotMemoryPath> = ["MEMORY.md", "SOUL.md"];

  return (
    <div className="flex flex-col gap-4" data-testid="bot-memory-panel">
      <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <BrainIcon aria-hidden className="size-4 text-muted-foreground" />
            <h2 className="font-medium text-sm">{gt`Memory & SOUL`}</h2>
            {memory.baseRevision !== null ? (
              <Badge size="sm" variant="secondary">
                {gt`Revision ${{ revision: memory.baseRevision }}`}
              </Badge>
            ) : null}
            {memory.dirty ? (
              <Badge size="sm" variant="warning">
                {gt`Unsaved`}
              </Badge>
            ) : null}
          </div>
          <div className="flex gap-1">
            {paths.map((item) => (
              <Button
                key={item}
                type="button"
                size="micro"
                variant={memory.path === item ? "default" : "outline"}
                disabled={memory.saving}
                onClick={() => dispatch({ type: "path-selected", path: item })}
              >
                {item}
              </Button>
            ))}
          </div>
        </div>
        <p className="text-muted-foreground text-xs">
          {gt`MEMORY.md stores durable facts and decisions. SOUL.md describes the Bot's role and working style. Writes use baseVersion and report conflicts instead of overwriting newer content.`}
        </p>

        {memory.conflict !== null ? (
          <Alert variant="error" size="compact" data-testid="bot-memory-conflict">
            <CircleAlertIcon />
            <AlertTitle>{gt`Version conflict`}</AlertTitle>
            <AlertDescription>
              <span>
                {gt`The server has a newer revision; your draft was kept and not overwritten.`}
              </span>
              {memory.conflict.expectedVersion !== undefined ||
              memory.conflict.actualVersion !== undefined ? (
                <span className="font-mono text-2xs">
                  {gt`baseVersion ${{ expected: memory.conflict.expectedVersion ?? "?" }} · server revision ${{ actual: memory.conflict.actualVersion ?? "?" }}`}
                </span>
              ) : null}
              <span className="text-2xs">{memory.conflict.message}</span>
            </AlertDescription>
            <AlertAction>
              <Button
                type="button"
                size="micro"
                variant="outline"
                disabled={memory.loading || memory.saving}
                onClick={() => {
                  dispatch({ type: "load-started" });
                  setReloadToken((value) => value + 1);
                }}
              >
                <RefreshCwIcon />
                {gt`Reload latest`}
              </Button>
            </AlertAction>
          </Alert>
        ) : null}

        {memory.error !== null ? (
          <Alert variant="error" size="compact">
            <CircleAlertIcon />
            <AlertDescription>{memory.error}</AlertDescription>
            <AlertAction>
              <Button type="button" size="micro" variant="ghost-muted" onClick={retryLoad}>
                <RefreshCwIcon />
                {gt`Retry`}
              </Button>
            </AlertAction>
          </Alert>
        ) : null}

        <Textarea
          value={memory.content}
          rows={14}
          disabled={memory.loading || memory.saving}
          onChange={(event) => dispatch({ type: "edited", content: event.currentTarget.value })}
          placeholder={
            memory.loading ? gt`Loading ${memory.path}…` : gt`Write ${memory.path} content here`
          }
          aria-label={memory.path}
        />

        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-muted-foreground text-xs">
            {memory.loading
              ? gt`Loading ${memory.path}…`
              : memory.baseRevision === null
                ? gt`Load the file before saving.`
                : memory.dirty
                  ? gt`Unsaved edits`
                  : gt`Saved revision ${{ revision: memory.baseRevision }}`}
          </span>
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={memory.loading || memory.saving}
              onClick={() => {
                dispatch({ type: "load-started" });
                setReloadToken((value) => value + 1);
              }}
            >
              <RefreshCwIcon />
              {gt`Reload`}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={
                memory.loading || memory.saving || !memory.dirty || memory.baseRevision === null
              }
              onClick={() => void saveMemory()}
            >
              {memory.saving ? <Spinner size="xs" /> : null}
              {gt`Save changes`}
            </Button>
          </div>
        </div>
      </section>

      <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <HistoryIcon aria-hidden className="size-4 text-muted-foreground" />
            <h2 className="font-medium text-sm">{gt`Revision history`}</h2>
            <Badge size="sm" variant="secondary">
              {memory.revisions.length}
            </Badge>
          </div>
          <Button
            type="button"
            size="micro"
            variant="ghost-muted"
            disabled={memory.loading || memory.saving}
            onClick={() => void reloadRevisions()}
          >
            <RefreshCwIcon />
            {gt`Refresh`}
          </Button>
        </div>
        {revisionError !== null ? (
          <p className="text-destructive text-xs">{revisionError}</p>
        ) : null}
        {memory.revisions.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {memory.loading
              ? gt`Loading revisions…`
              : gt`No memory revisions for ${memory.path} yet.`}
          </p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {memory.revisions.toReversed().map((revision) => (
              <li
                key={`${revision.path}:${revision.revision}`}
                className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-border/70 px-3 py-2 text-xs"
              >
                <Badge size="sm" variant={revision.kind === "undo" ? "warning" : "secondary"}>
                  {revision.kind === "undo" ? gt`Undo` : gt`Write`}
                </Badge>
                <span className="font-medium tabular-nums">
                  {gt`Revision ${{ revision: revision.revision }}`}
                </span>
                {revision.revertedFromRevision !== null ? (
                  <span className="text-muted-foreground">
                    {gt`from #${{ from: revision.revertedFromRevision }}`}
                  </span>
                ) : null}
                <span className="min-w-0 flex-1 truncate font-mono text-2xs text-muted-foreground">
                  {revision.digest.slice(0, 12)}
                </span>
                <span className="text-muted-foreground">
                  {new Date(revision.createdAt).toLocaleString()}
                </span>
                <Button
                  type="button"
                  size="micro"
                  variant="outline"
                  disabled={memory.loading || memory.saving}
                  onClick={() => void undoRevision(revision.revision)}
                >
                  <Undo2Icon />
                  {gt`Undo`}
                </Button>
              </li>
            ))}
          </ul>
        )}
        <p className="text-muted-foreground text-2xs">
          {gt`Undo creates a new revision that restores the selected version; history stays auditable.`}
        </p>
      </section>

      {controller.disabled ? (
        <Alert variant="warning" size="compact">
          <AlertDescription>
            {gt`Bots are disabled on this environment; memory edits are unavailable.`}
          </AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}

function automationPromptText(automation: BotAutomationView): string {
  const prompt = automation.config.prompt;
  return typeof prompt === "string" ? prompt : "";
}

function automationDeliveryTarget(automation: BotAutomationView): string {
  const resultsTo = automation.config.resultsTo;
  if (resultsTo === "none") return "none";
  const deliveryChatId = automation.config.deliveryChatId;
  if (typeof deliveryChatId === "string" && deliveryChatId.length > 0) return deliveryChatId;
  return resultsTo === "chat" ? "home" : "";
}

function automationStatusVariant(
  status: BotAutomationView["status"],
): "success" | "warning" | "secondary" {
  if (status === "active") return "success";
  if (status === "paused") return "warning";
  return "secondary";
}

export function AutomationsPanel({
  controller,
  botId,
}: {
  readonly controller: BotsControllerState;
  readonly botId: BotId;
}) {
  const gt = useGT();
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [schedule, setSchedule] = useState("");
  const [timeZone, setTimeZone] = useState(defaultAutomationTimeZone);
  const [deliveryTarget, setDeliveryTarget] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads persisted automations from the environment RPC when the panel mounts
  useEffect(() => {
    void useBotsStore.getState().loadAutomations(botId);
  }, [botId]);

  const perform = async (key: string, action: () => Promise<void>) => {
    if (busy !== null) return;
    setBusy(key);
    setError(null);
    try {
      await action();
    } finally {
      setBusy(null);
    }
  };

  const resetForm = () => {
    setEditingId(null);
    setTitle("");
    setPrompt("");
    setSchedule("");
    setTimeZone(defaultAutomationTimeZone());
    setDeliveryTarget("");
  };

  const startEditing = (automation: BotAutomationView) => {
    setEditingId(automation.automationId);
    setTitle(automation.name);
    setPrompt(automationPromptText(automation));
    setSchedule(automation.schedule ?? "");
    setTimeZone(automation.timeZone);
    setDeliveryTarget(automationDeliveryTarget(automation));
    setError(null);
  };

  const submit = () => {
    const nextTitle = title.trim();
    const nextPrompt = prompt.trim();
    const nextSchedule = schedule.trim();
    const nextTimeZone = timeZone.trim();
    if (
      nextTitle.length === 0 ||
      nextPrompt.length === 0 ||
      nextSchedule.length === 0 ||
      nextTimeZone.length === 0
    ) {
      return;
    }
    void perform("upsert", async () => {
      const result = await useBotsStore.getState().upsertAutomation(botId, {
        ...(editingId === null ? {} : { automationId: editingId }),
        title: nextTitle,
        prompt: nextPrompt,
        schedule: nextSchedule,
        timeZone: nextTimeZone,
        ...(deliveryTarget.length === 0 ? {} : { deliveryTarget }),
      });
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      resetForm();
    });
  };

  const toggle = (automation: BotAutomationView) => {
    void perform(`toggle:${automation.automationId}`, async () => {
      const result = automation.enabled
        ? await useBotsStore.getState().pauseAutomation(automation.automationId)
        : await useBotsStore.getState().resumeAutomation(automation.automationId);
      if (!result.ok) setError(result.error.message);
    });
  };

  const runNow = (automationId: string) => {
    void perform(`run:${automationId}`, async () => {
      const result = await useBotsStore.getState().runAutomationNow(automationId);
      if (!result.ok) setError(result.error.message);
    });
  };

  const deliveryItems = [
    { value: "", label: gt`Default chat` },
    { value: "home", label: gt`Home chat` },
    { value: "none", label: gt`No delivery` },
  ];

  return (
    <section
      data-testid="bot-automations-panel"
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <WorkflowIcon aria-hidden className="size-4 text-muted-foreground" />
          <h2 className="font-medium text-sm">{gt`Automations`}</h2>
          <Badge size="sm" variant="secondary">
            {controller.automations.length}
          </Badge>
        </div>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Refresh automations`}
          disabled={busy !== null}
          onClick={() => void useBotsStore.getState().loadAutomations(botId)}
        >
          <RefreshCwIcon />
        </Button>
      </div>

      {error !== null ? (
        <Alert variant="error" size="compact">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      {controller.automations.length === 0 ? (
        <p className="text-muted-foreground text-sm">{gt`No automations yet.`}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {controller.automations.map((automation) => {
            const lastRun =
              controller.automationRuns.find(
                (run) => run.automationId === automation.automationId,
              ) ?? null;
            const promptText = automationPromptText(automation);
            return (
              <li
                key={automation.automationId}
                data-testid={`bot-automation-${automation.automationId}`}
                className="flex flex-col gap-2 rounded-lg border border-border/80 bg-background/50 p-3"
              >
                <div className="flex flex-wrap items-start gap-2">
                  <span className="min-w-0 flex-1 truncate font-medium text-sm">
                    {automation.name}
                  </span>
                  <Badge size="sm" variant={automationStatusVariant(automation.status)}>
                    {automation.status}
                  </Badge>
                </div>
                <span className="truncate text-2xs text-muted-foreground">
                  {automation.schedule ?? gt`No schedule`} · {automation.timeZone}
                </span>
                {promptText.length > 0 ? (
                  <p className="line-clamp-2 text-muted-foreground text-xs">{promptText}</p>
                ) : null}
                <div className="flex flex-wrap items-center gap-2 text-2xs text-muted-foreground">
                  <span>
                    {automation.nextRunAt === null
                      ? gt`No next run`
                      : gt`Next: ${new Date(automation.nextRunAt).toLocaleString()}`}
                  </span>
                  {lastRun !== null ? (
                    <Badge size="sm" variant="outline">
                      {lastRun.status}
                    </Badge>
                  ) : null}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <Button
                    type="button"
                    size="micro"
                    variant="outline"
                    disabled={busy !== null}
                    onClick={() => toggle(automation)}
                  >
                    {automation.enabled ? <PauseIcon /> : <PlayIcon />}
                    {automation.enabled ? gt`Pause` : gt`Resume`}
                  </Button>
                  <Button
                    type="button"
                    size="micro"
                    variant="outline"
                    disabled={busy !== null}
                    onClick={() => runNow(automation.automationId)}
                  >
                    <PlayIcon />
                    {gt`Run now`}
                  </Button>
                  <Button
                    type="button"
                    size="micro"
                    variant="ghost-muted"
                    disabled={busy !== null}
                    onClick={() => startEditing(automation)}
                  >
                    {gt`Edit`}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <div className="flex flex-col gap-2 rounded-lg border border-dashed border-border p-3">
        <span className="font-medium text-xs">
          {editingId === null ? gt`New automation` : gt`Edit automation`}
        </span>
        <Input
          value={title}
          disabled={busy !== null}
          onChange={(event) => setTitle(event.currentTarget.value)}
          placeholder={gt`Automation title`}
          aria-label={gt`Automation title`}
        />
        <div className="grid gap-2 sm:grid-cols-2">
          <Input
            value={schedule}
            disabled={busy !== null}
            onChange={(event) => setSchedule(event.currentTarget.value)}
            placeholder={gt`Schedule (iCal RRULE)`}
            aria-label={gt`Automation schedule`}
          />
          <Input
            value={timeZone}
            disabled={busy !== null}
            onChange={(event) => setTimeZone(event.currentTarget.value)}
            placeholder={gt`America/New_York`}
            aria-label={gt`Automation time zone`}
          />
        </div>
        <Select
          items={deliveryItems}
          value={deliveryTarget}
          onValueChange={(value) => {
            if (typeof value === "string") setDeliveryTarget(value);
          }}
        >
          <SelectTrigger size="sm" aria-label={gt`Automation delivery`}>
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            {deliveryItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        <Textarea
          rows={2}
          value={prompt}
          disabled={busy !== null}
          onChange={(event) => setPrompt(event.currentTarget.value)}
          placeholder={gt`Prompt for the Bot`}
          aria-label={gt`Automation prompt`}
        />
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            disabled={
              busy !== null ||
              title.trim().length === 0 ||
              prompt.trim().length === 0 ||
              schedule.trim().length === 0 ||
              timeZone.trim().length === 0
            }
            onClick={submit}
          >
            {busy === "upsert" ? <Spinner size="xs" /> : <WorkflowIcon />}
            {editingId === null ? gt`Create automation` : gt`Update automation`}
          </Button>
          {editingId !== null ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy !== null}
              onClick={resetForm}
            >
              {gt`Cancel`}
            </Button>
          ) : null}
        </div>
      </div>
    </section>
  );
}

function connectorStatusVariant(
  status: BotConnectorAccountView["status"],
): "success" | "secondary" | "error" {
  switch (status) {
    case "paired":
      return "success";
    case "configured":
    case "disconnected":
    case "revoked":
      return "secondary";
    case "error":
      return "error";
  }
}

export function ConnectorsPanel({
  controller,
  botId,
}: {
  readonly controller: BotsControllerState;
  readonly botId: BotId;
}) {
  const gt = useGT();
  const [platform, setPlatform] = useState<BotConnectorPlatform>("telegram");
  const [accountId, setAccountId] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [pairingCode, setPairingCode] = useState("");
  const [allowedSenderIds, setAllowedSenderIds] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads persisted connector accounts from the environment RPC when the panel mounts
  useEffect(() => {
    void useBotsStore.getState().loadConnectors(botId);
  }, [botId]);

  const connect = () => {
    const nextAccountId = accountId.trim();
    if (nextAccountId.length === 0 || busy !== null) return;
    const senderIds = allowedSenderIds
      .split(",")
      .map((value) => value.trim())
      .filter((value) => value.length > 0);
    setBusy("connect");
    setError(null);
    void useBotsStore
      .getState()
      .connectConnector(botId, {
        platform,
        accountId: nextAccountId,
        ...(displayName.trim().length === 0 ? {} : { displayName: displayName.trim() }),
        ...(pairingCode.trim().length === 0 ? {} : { pairingCode: pairingCode.trim() }),
        ...(senderIds.length === 0 ? {} : { allowedSenderIds: senderIds }),
      })
      .then((result) => {
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        setAccountId("");
        setDisplayName("");
        setPairingCode("");
        setAllowedSenderIds("");
      })
      .finally(() => setBusy(null));
  };

  const disconnect = (account: BotConnectorAccountView) => {
    if (busy !== null) return;
    setBusy(`disconnect:${account.accountId}`);
    setError(null);
    void useBotsStore
      .getState()
      .disconnectConnector(account.platform, account.accountId)
      .then((result) => {
        if (!result.ok) setError(result.error.message);
      })
      .finally(() => setBusy(null));
  };

  const platformItems = [
    { value: "telegram", label: gt`Telegram` },
    { value: "lark", label: gt`Lark` },
  ];

  return (
    <section
      data-testid="bot-connectors-panel"
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <PlugIcon aria-hidden className="size-4 text-muted-foreground" />
          <h2 className="font-medium text-sm">{gt`Connectors`}</h2>
          <Badge size="sm" variant="secondary">
            {controller.connectors.length}
          </Badge>
        </div>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Refresh connectors`}
          disabled={busy !== null}
          onClick={() => void useBotsStore.getState().loadConnectors(botId)}
        >
          <RefreshCwIcon />
        </Button>
      </div>

      {error !== null ? (
        <Alert variant="error" size="compact">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      {controller.connectors.length === 0 ? (
        <p className="text-muted-foreground text-sm">{gt`No connector accounts yet.`}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {controller.connectors.map((account) => (
            <li
              key={account.accountId}
              data-testid={`bot-connector-${account.accountId}`}
              className="flex flex-wrap items-center gap-2 rounded-lg border border-border/80 bg-background/50 p-3 text-xs"
            >
              <div className="min-w-0 flex-1">
                <span className="block truncate font-medium">
                  {account.displayName || account.externalAccountId}
                </span>
                <span className="block truncate text-muted-foreground">
                  {account.platform} · {account.accountId}
                </span>
              </div>
              <Badge size="sm" variant={connectorStatusVariant(account.status)}>
                {account.status}
              </Badge>
              {account.status === "paired" || account.status === "configured" ? (
                <Button
                  type="button"
                  size="micro"
                  variant="outline"
                  disabled={busy !== null}
                  onClick={() => disconnect(account)}
                >
                  {gt`Disconnect`}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-col gap-2 rounded-lg border border-dashed border-border p-3">
        <span className="font-medium text-xs">{gt`Connect account`}</span>
        <Select
          items={platformItems}
          value={platform}
          onValueChange={(value) => {
            if (value === "telegram" || value === "lark") setPlatform(value);
          }}
        >
          <SelectTrigger size="sm" aria-label={gt`Connector platform`}>
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            {platformItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        <Input
          value={accountId}
          disabled={busy !== null}
          onChange={(event) => setAccountId(event.currentTarget.value)}
          placeholder={gt`Account ID`}
          aria-label={gt`Connector account ID`}
        />
        <Input
          value={displayName}
          disabled={busy !== null}
          onChange={(event) => setDisplayName(event.currentTarget.value)}
          placeholder={gt`Display name (optional)`}
          aria-label={gt`Connector display name`}
        />
        <div className="grid gap-2 sm:grid-cols-2">
          <Input
            value={pairingCode}
            disabled={busy !== null}
            onChange={(event) => setPairingCode(event.currentTarget.value)}
            placeholder={gt`Pairing code (optional)`}
            aria-label={gt`Connector pairing code`}
          />
          <Input
            value={allowedSenderIds}
            disabled={busy !== null}
            onChange={(event) => setAllowedSenderIds(event.currentTarget.value)}
            placeholder={gt`Allowed sender IDs (comma separated)`}
            aria-label={gt`Connector allowed sender IDs`}
          />
        </div>
        <Button
          type="button"
          size="sm"
          disabled={busy !== null || accountId.trim().length === 0}
          onClick={connect}
        >
          {busy === "connect" ? <Spinner size="xs" /> : <PlugIcon />}
          {gt`Connect`}
        </Button>
      </div>
    </section>
  );
}

export function GroupsPanel({ controller }: { readonly controller: BotsControllerState }) {
  const gt = useGT();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [memberBotIds, setMemberBotIds] = useState<ReadonlyArray<string>>([]);
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [threadTitle, setThreadTitle] = useState("");
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [messageText, setMessageText] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads persisted Bot groups from the environment RPC when the panel mounts
  useEffect(() => {
    void useBotsStore.getState().loadGroups();
  }, []);

  const selectedGroup: BotGroupView | null =
    selectedGroupId === null
      ? null
      : (controller.groups.find((group) => group.id === selectedGroupId) ?? null);
  const groupThreads = controller.groupThreads.filter(
    (thread) => thread.groupId === selectedGroupId,
  );

  const toggleMember = (botId: BotId) => {
    setMemberBotIds((current) =>
      current.includes(botId) ? current.filter((id) => id !== botId) : [...current, botId],
    );
  };

  const createGroup = () => {
    const nextName = name.trim();
    if (nextName.length === 0 || memberBotIds.length === 0 || busy !== null) return;
    setBusy("group");
    setError(null);
    void useBotsStore
      .getState()
      .createGroup({
        name: nextName,
        memberBotIds,
        ...(description.trim().length === 0 ? {} : { description: description.trim() }),
      })
      .then((result) => {
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        setName("");
        setDescription("");
        setMemberBotIds([]);
        setSelectedGroupId(result.value.id);
      })
      .finally(() => setBusy(null));
  };

  const newThread = () => {
    if (selectedGroup === null || busy !== null) return;
    setBusy("thread");
    setError(null);
    void useBotsStore
      .getState()
      .createGroupThread({
        groupId: selectedGroup.id,
        ...(threadTitle.trim().length === 0 ? {} : { title: threadTitle.trim() }),
      })
      .then((result) => {
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        setThreadTitle("");
        setSelectedThreadId(result.value.id);
      })
      .finally(() => setBusy(null));
  };

  const sendMessage = () => {
    if (selectedGroup === null || selectedThreadId === null || busy !== null) return;
    const text = messageText.trim();
    if (text.length === 0) return;
    setBusy("message");
    setError(null);
    void useBotsStore
      .getState()
      .sendGroupMessage({
        groupId: selectedGroup.id,
        threadId: selectedThreadId,
        text,
      })
      .then((result) => {
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        setMessageText("");
      })
      .finally(() => setBusy(null));
  };

  const stopRun = () => {
    if (selectedGroup === null || selectedThreadId === null || busy !== null) return;
    setBusy("stop");
    setError(null);
    void useBotsStore
      .getState()
      .stopGroupRun({ groupId: selectedGroup.id, threadId: selectedThreadId })
      .then((result) => {
        if (!result.ok) setError(result.error.message);
      })
      .finally(() => setBusy(null));
  };

  return (
    <section
      data-testid="bot-groups-panel"
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <UsersIcon aria-hidden className="size-4 text-muted-foreground" />
          <h2 className="font-medium text-sm">{gt`Groups`}</h2>
          <Badge size="sm" variant="secondary">
            {controller.groups.length}
          </Badge>
        </div>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Refresh groups`}
          disabled={busy !== null}
          onClick={() => void useBotsStore.getState().loadGroups()}
        >
          <RefreshCwIcon />
        </Button>
      </div>

      {error !== null ? (
        <Alert variant="error" size="compact">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      <div className="flex flex-col gap-2 rounded-lg border border-dashed border-border p-3">
        <span className="font-medium text-xs">{gt`New group`}</span>
        <div className="grid gap-2 sm:grid-cols-2">
          <Input
            value={name}
            disabled={busy !== null}
            onChange={(event) => setName(event.currentTarget.value)}
            placeholder={gt`Group name`}
            aria-label={gt`Group name`}
          />
          <Input
            value={description}
            disabled={busy !== null}
            onChange={(event) => setDescription(event.currentTarget.value)}
            placeholder={gt`Description (optional)`}
            aria-label={gt`Group description`}
          />
        </div>
        <div className="flex flex-wrap gap-1.5">
          {controller.shell.bots.map((bot) => {
            const selected = memberBotIds.includes(bot.id);
            return (
              <Button
                key={bot.id}
                type="button"
                size="micro"
                variant={selected ? "default" : "outline"}
                disabled={busy !== null}
                aria-pressed={selected}
                onClick={() => toggleMember(bot.id)}
              >
                {bot.name}
              </Button>
            );
          })}
        </div>
        <Button
          type="button"
          size="sm"
          disabled={busy !== null || name.trim().length === 0 || memberBotIds.length === 0}
          onClick={createGroup}
        >
          {gt`Create group`}
        </Button>
      </div>

      {controller.groups.length === 0 ? (
        <p className="text-muted-foreground text-sm">{gt`No groups yet.`}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {controller.groups.map((group) => (
            <li key={group.id}>
              <button
                type="button"
                aria-pressed={selectedGroupId === group.id}
                onClick={() => {
                  setSelectedGroupId(group.id);
                  setSelectedThreadId(null);
                }}
                className={cn(
                  "flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-xs",
                  selectedGroupId === group.id
                    ? "border-foreground/25 bg-foreground/[0.05]"
                    : "border-border/80 hover:bg-accent/40",
                )}
              >
                <span className="min-w-0 flex-1 truncate font-medium">{group.name}</span>
                <Badge size="sm" variant="outline">
                  {group.replyMode.kind}
                </Badge>
              </button>
            </li>
          ))}
        </ul>
      )}

      {selectedGroup !== null ? (
        <div className="flex flex-col gap-3 rounded-lg border border-border/80 p-3">
          <span className="font-medium text-sm">{selectedGroup.name}</span>
          <div className="flex flex-wrap gap-2">
            <Input
              value={threadTitle}
              disabled={busy !== null}
              onChange={(event) => setThreadTitle(event.currentTarget.value)}
              placeholder={gt`Thread title (optional)`}
              aria-label={gt`Group thread title`}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy !== null}
              onClick={newThread}
            >
              {gt`New thread`}
            </Button>
          </div>

          {groupThreads.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {groupThreads.map((thread) => (
                <Button
                  key={thread.id}
                  type="button"
                  size="micro"
                  variant={selectedThreadId === thread.id ? "default" : "outline"}
                  onClick={() => setSelectedThreadId(thread.id)}
                >
                  {thread.title}
                </Button>
              ))}
            </div>
          ) : (
            <p className="text-muted-foreground text-xs">{gt`No threads yet.`}</p>
          )}

          {selectedThreadId !== null ? (
            <div className="flex flex-col gap-2">
              <Textarea
                rows={2}
                value={messageText}
                disabled={busy !== null}
                onChange={(event) => setMessageText(event.currentTarget.value)}
                placeholder={gt`Message text`}
                aria-label={gt`Group message text`}
              />
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={busy !== null || messageText.trim().length === 0}
                  onClick={sendMessage}
                >
                  <SendIcon />
                  {gt`Send message`}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy !== null}
                  onClick={stopRun}
                >
                  {gt`Stop run`}
                </Button>
              </div>
            </div>
          ) : null}

          {controller.groupRoutes.slice(0, 6).map((route) => (
            <p
              key={route.message.id}
              className="rounded-md border border-border/70 px-2 py-1.5 text-2xs"
            >
              <span className="font-medium">{route.message.senderKind}</span>: {route.message.text}
            </p>
          ))}

          {controller.groupRunStop !== null &&
          controller.groupRunStop.groupId === selectedGroup.id ? (
            <p className="text-muted-foreground text-2xs">
              {gt`Cancelled turns: ${{ count: controller.groupRunStop.cancelledTurns }}`}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

const RECONFIRM_SENTINEL_MACHINE_IDS = new Set(["restore-pending", "revoked-superseded"]);

/** Reconfirmation always targets a real environment, never a recovery sentinel. */
export const resolveReconfirmTargetMachineId = (input: {
  readonly activeMachineId: string;
  readonly localEnvironmentId: EnvironmentId | null;
  readonly selectedTargetEnvironmentId: string;
}): EnvironmentId | null => {
  const active = input.activeMachineId.trim();
  if (!RECONFIRM_SENTINEL_MACHINE_IDS.has(active)) {
    return active.length === 0 ? null : (active as EnvironmentId);
  }
  const selected = input.selectedTargetEnvironmentId.trim();
  if (selected.length > 0 && !RECONFIRM_SENTINEL_MACHINE_IDS.has(selected)) {
    return selected as EnvironmentId;
  }
  if (input.localEnvironmentId !== null && String(input.localEnvironmentId).trim().length > 0) {
    return input.localEnvironmentId;
  }
  return null;
};

export function MachinePanel({
  controller,
  botId,
  machines,
}: {
  readonly controller: BotsControllerState;
  readonly botId: BotId;
  readonly machines: ReadonlyArray<BotMachineOption>;
}) {
  const gt = useGT();
  const [targetEnvironmentId, setTargetEnvironmentId] = useState(
    machines.find((machine) => machine.environmentId !== controller.environmentId)?.environmentId ??
      machines[0]?.environmentId ??
      controller.environmentId ??
      "",
  );
  const [outputDir, setOutputDir] = useState("");
  const [backupDir, setBackupDir] = useState("");
  const [restoreConfirmed, setRestoreConfirmed] = useState(false);
  const [sourceDir, setSourceDir] = useState("");
  const [importBotId, setImportBotId] = useState<BotId | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the selected Bot coordinator state from the environment RPC
  useEffect(() => {
    void useBotsStore.getState().loadSwitchStatus(botId);
  }, [botId]);

  const run = (key: string, action: () => Promise<void>) => {
    if (busy !== null) return;
    setBusy(key);
    setError(null);
    void action().finally(() => setBusy(null));
  };

  const preflight = () => {
    if (targetEnvironmentId.length === 0) return;
    run("preflight", async () => {
      const result = await useBotsStore.getState().runSwitchPreflight({
        botId,
        targetEnvironmentId: targetEnvironmentId as EnvironmentId,
      });
      if (!result.ok) setError(result.error.message);
    });
  };

  const move = () => {
    if (targetEnvironmentId.length === 0) return;
    run("move", async () => {
      const coordinatorState = useBotsStore.getState().controller.coordinatorState;
      const result = await useBotsStore.getState().moveBot(botId, {
        targetEnvironmentId: targetEnvironmentId as EnvironmentId,
        expectedEpoch: coordinatorState?.activeEpoch ?? null,
      });
      if (!result.ok) setError(result.error.message);
    });
  };

  const cancel = (switchId: string) => {
    if (switchId.length === 0) return;
    run("cancel", async () => {
      const result = await useBotsStore.getState().cancelSwitch(botId, switchId);
      if (!result.ok) setError(result.error.message);
    });
  };

  const reconfirm = () => {
    const coordinatorState = useBotsStore.getState().controller.coordinatorState;
    if (coordinatorState === null || coordinatorState.status !== "recovering") return;
    const reconfirmTarget = resolveReconfirmTargetMachineId({
      activeMachineId: coordinatorState.activeMachineId,
      localEnvironmentId: controller.environmentId,
      selectedTargetEnvironmentId: targetEnvironmentId,
    });
    if (reconfirmTarget === null) {
      setError(mSource(msg("Select the real machine to reconfirm this Bot.")));
      return;
    }
    if (
      RECONFIRM_SENTINEL_MACHINE_IDS.has(coordinatorState.activeMachineId) &&
      !switchPreflightSatisfied(
        useBotsStore.getState().controller.switchPreflight,
        String(reconfirmTarget),
        botId,
      )
    ) {
      return;
    }
    run("reconfirm", async () => {
      const result = await useBotsStore.getState().reconfirmCoordinator(botId, {
        targetEnvironmentId: reconfirmTarget,
        expectedEpoch: coordinatorState.activeEpoch,
      });
      if (!result.ok) setError(result.error.message);
    });
  };

  const coordinatorState = controller.coordinatorState;
  const reconfirmTargetMachineId =
    coordinatorState === null
      ? null
      : resolveReconfirmTargetMachineId({
          activeMachineId: coordinatorState.activeMachineId,
          localEnvironmentId: controller.environmentId,
          selectedTargetEnvironmentId: targetEnvironmentId,
        });
  const pendingSwitchId =
    coordinatorState?.status === "paused_switching" ? coordinatorState.pendingSwitchId : null;
  const canCancel = coordinatorState?.status === "paused_switching" && pendingSwitchId !== null;
  const isRecovering = coordinatorState?.status === "recovering";
  const canReconfirm =
    coordinatorState !== null &&
    coordinatorState.status === "recovering" &&
    reconfirmTargetMachineId !== null &&
    (!RECONFIRM_SENTINEL_MACHINE_IDS.has(coordinatorState.activeMachineId) ||
      switchPreflightSatisfied(
        controller.switchPreflight,
        String(reconfirmTargetMachineId),
        botId,
      ));
  const canMove =
    coordinatorState?.status === "active" &&
    targetEnvironmentId.length > 0 &&
    targetEnvironmentId !== coordinatorState.activeMachineId &&
    switchPreflightSatisfied(controller.switchPreflight, targetEnvironmentId, botId);

  const createBackup = () => {
    if (outputDir.trim().length === 0) return;
    run("backup", async () => {
      const result = await useBotsStore.getState().createBackup(outputDir.trim());
      if (!result.ok) setError(result.error.message);
    });
  };

  const verifyBackup = () => {
    if (backupDir.trim().length === 0) return;
    run("verify", async () => {
      const result = await useBotsStore.getState().verifyBackup(backupDir.trim());
      if (!result.ok) setError(result.error.message);
    });
  };

  const restoreBackup = () => {
    if (backupDir.trim().length === 0 || !restoreConfirmed) return;
    run("restore", async () => {
      const result = await useBotsStore
        .getState()
        .restoreBackup(backupDir.trim(), restoreConfirmed);
      if (!result.ok) setError(result.error.message);
    });
  };

  const previewImport = () => {
    if (sourceDir.trim().length === 0) return;
    run("plan", async () => {
      const result = await useBotsStore.getState().planImport(sourceDir.trim());
      if (!result.ok) setError(result.error.message);
    });
  };

  const applyImport = () => {
    const plan = controller.importPlan;
    if (plan === null || busy !== null) return;
    run("apply", async () => {
      const result = await useBotsStore.getState().applyImport({
        sourceDir: plan.sourceDir,
        botId: importBotId ?? botId,
        dryRun: false,
      });
      if (!result.ok) setError(result.error.message);
    });
  };

  const targetItems = machines.map((machine) => ({
    value: machine.environmentId,
    label: machine.label,
  }));
  const importBotItems = controller.shell.bots.map((bot) => ({
    value: bot.id,
    label: bot.name,
  }));
  const selectedImportBotId = importBotId ?? botId;

  return (
    <div className="flex flex-col gap-4" data-testid="bot-machine-panel">
      {error !== null ? (
        <Alert variant="error" size="compact">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      {controller.notice !== null ? (
        <Alert variant="info" size="compact" data-testid="bot-machine-notice">
          <CircleAlertIcon />
          <AlertDescription>{controller.notice}</AlertDescription>
          <AlertAction>
            <Button
              type="button"
              size="icon-micro"
              variant="ghost-muted"
              aria-label={gt`Dismiss notice`}
              onClick={() => useBotsStore.getState().setNotice(null)}
            >
              <XIcon />
            </Button>
          </AlertAction>
        </Alert>
      ) : null}

      <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ServerIcon aria-hidden className="size-4 text-muted-foreground" />
            <h2 className="font-medium text-sm">{gt`Machine switch`}</h2>
          </div>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`Refresh coordinator state`}
            disabled={busy !== null}
            onClick={() => void useBotsStore.getState().loadSwitchStatus(botId)}
          >
            <RefreshCwIcon />
          </Button>
        </div>

        {controller.coordinatorState === null ? (
          <p className="text-muted-foreground text-xs">
            {gt`No coordinator registered for this Bot.`}
          </p>
        ) : (
          <dl className="grid gap-1 text-xs sm:grid-cols-2">
            <div className="flex gap-2">
              <dt className="text-muted-foreground">{gt`Active machine`}</dt>
              <dd className="truncate font-mono">{controller.coordinatorState.activeMachineId}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="text-muted-foreground">{gt`Epoch`}</dt>
              <dd className="tabular-nums">{controller.coordinatorState.activeEpoch}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="text-muted-foreground">{gt`Status`}</dt>
              <dd>{controller.coordinatorState.status}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="text-muted-foreground">{gt`Pending switch`}</dt>
              <dd className="truncate font-mono">
                {controller.coordinatorState.pendingSwitchId ?? "-"}
              </dd>
            </div>
          </dl>
        )}

        <div className="grid gap-2 sm:grid-cols-2">
          {machines.length > 0 ? (
            <Select
              items={targetItems}
              value={targetEnvironmentId}
              onValueChange={(value) => {
                if (typeof value === "string") setTargetEnvironmentId(value);
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`Target machine`}>
                <SelectValue placeholder={gt`Target machine`} />
              </SelectTrigger>
              <SelectPopup>
                {targetItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : (
            <Input
              value={targetEnvironmentId}
              disabled={busy !== null}
              onChange={(event) => setTargetEnvironmentId(event.currentTarget.value)}
              placeholder={gt`Target environment ID`}
              aria-label={gt`Target environment ID`}
            />
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy !== null || targetEnvironmentId.length === 0}
            onClick={preflight}
          >
            {gt`Run preflight`}
          </Button>
          <Button
            type="button"
            size="sm"
            data-testid="bot-switch-move"
            disabled={busy !== null || !canMove}
            onClick={move}
          >
            {busy === "move" ? <Spinner size="xs" /> : null}
            {gt`Move Bot`}
          </Button>
          {canCancel && pendingSwitchId !== null ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="bot-switch-cancel"
              disabled={busy !== null}
              onClick={() => cancel(pendingSwitchId)}
            >
              {busy === "cancel" ? <Spinner size="xs" /> : null}
              {gt`Cancel switch`}
            </Button>
          ) : null}
          {coordinatorState !== null && coordinatorState.status === "recovering" ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="bot-switch-reconfirm"
              disabled={busy !== null || !canReconfirm}
              onClick={reconfirm}
            >
              {busy === "reconfirm" ? <Spinner size="xs" /> : null}
              {gt`Reconfirm coordinator`}
            </Button>
          ) : null}
        </div>

        {controller.switchPreflight !== null ? (
          <p className="text-muted-foreground text-xs" data-testid="bot-switch-preflight">
            {gt`Preflight ${{ status: controller.switchPreflight.ok ? "ok" : "failed" }} for ${{ target: controller.switchPreflight.targetMachineId }}`}
          </p>
        ) : null}

        {!canMove && targetEnvironmentId.length > 0 ? (
          <p className="text-muted-foreground text-2xs" data-testid="bot-switch-move-gate">
            {gt`Run a passing preflight for this target before moving the Bot.`}
          </p>
        ) : null}

        {isRecovering ? (
          <p className="text-muted-foreground text-2xs" data-testid="bot-switch-recovering">
            {gt`Delivery stays paused until the target machine reconfirms this Bot.`}
          </p>
        ) : null}
      </section>

      <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
        <div className="flex items-center gap-2">
          <HistoryIcon aria-hidden className="size-4 text-muted-foreground" />
          <h2 className="font-medium text-sm">{gt`Backup & verify`}</h2>
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          <Input
            value={outputDir}
            disabled={busy !== null}
            onChange={(event) => setOutputDir(event.currentTarget.value)}
            placeholder={gt`Backup output directory`}
            aria-label={gt`Backup output directory`}
          />
          <Input
            value={backupDir}
            disabled={busy !== null}
            onChange={(event) => setBackupDir(event.currentTarget.value)}
            placeholder={gt`Backup directory to verify`}
            aria-label={gt`Backup directory to verify`}
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            disabled={busy !== null || outputDir.trim().length === 0}
            onClick={createBackup}
          >
            {busy === "backup" ? <Spinner size="xs" /> : null}
            {gt`Create backup`}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy !== null || backupDir.trim().length === 0}
            onClick={verifyBackup}
          >
            {busy === "verify" ? <Spinner size="xs" /> : null}
            {gt`Verify backup`}
          </Button>
        </div>
        {controller.backupManifest !== null ? (
          <p
            className="truncate font-mono text-2xs text-muted-foreground"
            data-testid="bot-backup-manifest"
          >
            {controller.backupManifest.format} · {controller.backupManifest.manifestDigest} ·{" "}
            {controller.backupManifest.db.bytes} bytes
          </p>
        ) : null}
        {controller.backupVerification !== null ? (
          <p
            className="truncate font-mono text-2xs text-muted-foreground"
            data-testid="bot-backup-verification"
          >
            {gt`Verified`}: {controller.backupVerification.dbPath}
          </p>
        ) : null}
        <div className="flex flex-col gap-2 rounded-lg border border-border/80 bg-background/50 p-3">
          <h3 className="font-medium text-xs">{gt`Restore backup (maintenance mode)`}</h3>
          <p className="text-muted-foreground text-2xs" data-testid="bot-backup-restore-notice">
            {gt`Pauses background ticks, saves a rollback copy, and freezes restored pending outbound actions for review before anything can send again.`}
          </p>
          <label className="flex cursor-pointer items-start gap-2 text-xs">
            <Checkbox
              checked={restoreConfirmed}
              onCheckedChange={(checked) => setRestoreConfirmed(checked)}
            />
            <span>
              {gt`I understand this replaces live bot data with the verified backup directory.`}
            </span>
          </label>
          <div>
            <Button
              type="button"
              size="sm"
              variant="destructive-outline"
              disabled={busy !== null || backupDir.trim().length === 0 || !restoreConfirmed}
              onClick={restoreBackup}
            >
              {busy === "restore" ? <Spinner size="xs" /> : null}
              {gt`Restore backup`}
            </Button>
          </div>
          {controller.backupRestoreResult !== null ? (
            <p
              className="truncate font-mono text-2xs text-muted-foreground"
              data-testid="bot-backup-restore-result"
            >
              {gt`Restored ${{ backup: controller.backupRestoreResult.backupId }} · ${{ frozen: controller.backupRestoreResult.frozenOutboxCount }} frozen outbound actions · rollback at ${{ rollback: controller.backupRestoreResult.rollbackBackupDir }}`}
            </p>
          ) : null}
        </div>
      </section>

      <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
        <div className="flex items-center gap-2">
          <InboxIcon aria-hidden className="size-4 text-muted-foreground" />
          <h2 className="font-medium text-sm">{gt`Read-only import`}</h2>
        </div>
        <div className="flex flex-wrap gap-2">
          <Input
            value={sourceDir}
            disabled={busy !== null}
            onChange={(event) => setSourceDir(event.currentTarget.value)}
            placeholder={gt`Import source directory`}
            aria-label={gt`Import source directory`}
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy !== null || sourceDir.trim().length === 0}
            onClick={previewImport}
          >
            {busy === "plan" ? <Spinner size="xs" /> : null}
            {gt`Preview import plan`}
          </Button>
        </div>
        {controller.importPlan !== null ? (
          <div className="flex flex-col gap-1 text-xs" data-testid="bot-import-plan">
            <span className="font-medium">
              {gt`${{ count: controller.importPlan.items.length }} items · ${{ excluded: controller.importPlan.excluded.length }} excluded`}
            </span>
            <span className="truncate font-mono text-2xs text-muted-foreground">
              {controller.importPlan.sourceDir}
            </span>
            <ul className="flex flex-col gap-1">
              {controller.importPlan.items.slice(0, 12).map((item) => (
                <li key={item.id} className="truncate text-muted-foreground">
                  {item.kind}: {item.sourcePath}
                </li>
              ))}
            </ul>
            {controller.importPlan.excluded.slice(0, 6).map((item) => (
              <span key={item.path} className="truncate text-muted-foreground">
                {gt`Excluded`}: {item.path} ({item.category})
              </span>
            ))}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <Select
            items={importBotItems}
            value={selectedImportBotId}
            onValueChange={(value) => {
              if (typeof value === "string") setImportBotId(value as BotId);
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Import target Bot`}>
              <SelectValue />
            </SelectTrigger>
            <SelectPopup>
              {importBotItems.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          <Button
            type="button"
            size="sm"
            disabled={
              busy !== null ||
              controller.importPlan === null ||
              controller.importPlan.sourceDir !== sourceDir.trim()
            }
            onClick={applyImport}
          >
            {busy === "apply" ? <Spinner size="xs" /> : null}
            {gt`Apply import`}
          </Button>
        </div>
        {controller.importApplyResult !== null ? (
          <p className="text-muted-foreground text-xs" data-testid="bot-import-applied">
            {gt`Applied ${{ applied: controller.importApplyResult.applied.length }} · skipped ${{ skipped: controller.importApplyResult.skipped.length }}`}
          </p>
        ) : null}
      </section>
    </div>
  );
}
