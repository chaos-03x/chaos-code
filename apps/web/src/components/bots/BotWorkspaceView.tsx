import type { BotId, BotMemoryPath, BotSummary, EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { T } from "gt-react";
import {
  ArrowLeftIcon,
  BotIcon,
  BrainIcon,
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
  Trash2Icon,
  Undo2Icon,
  WorkflowIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useReducer, useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { isElectron } from "~/env";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { cn, randomUUID } from "~/lib/utils";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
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
import { BotAvatar } from "./BotTopBar";
import {
  type BotChatView,
  type BotsControllerState,
  type BotItemView,
  botItemSummaryStatusToServer,
  createMemoryEditorState,
  makeDefaultBotRpcInvoker,
  reduceMemoryEditorState,
  useBotsController,
  useBotsStore,
} from "./useBotsController";

type WorkspaceTab = "home" | "items" | "memory" | "extended";

const TABS: ReadonlyArray<{
  readonly id: WorkspaceTab;
  readonly icon: typeof BotIcon;
}> = [
  { id: "home", icon: BotIcon },
  { id: "items", icon: InboxIcon },
  { id: "memory", icon: BrainIcon },
  { id: "extended", icon: WorkflowIcon },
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
      await useBotsStore.getState().resetHomeChat(selectedBot.botId, homeChat.chatId);
    });
  };

  const openSideChat = async () => {
    const title = sideChatTitle.trim();
    if (title.length === 0 || pendingAction !== null) return;
    await runAction("open-side-chat", async () => {
      await useBotsStore.getState().openSideChat(selectedBot.botId, title);
      setSideChatTitle("");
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

        {controller.notice !== null ? (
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
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={pendingAction !== null}
                      onClick={() =>
                        void runAction("open-home-chat", async () => {
                          await useBotsStore.getState().openHomeChat(selectedBot.botId);
                        })
                      }
                    >
                      <MessagesSquareIcon />
                      {gt`Open home chat`}
                    </Button>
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
                    {gt`Resetting archives the current home chat and starts a new one; items and memory stay intact.`}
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
                      {gt`${{ count: controller.sideChats.length }} in this session`}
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
                      {gt`No side chats opened in this session. The current WS RPCs do not expose a cross-session side-chat list yet.`}
                    </p>
                  ) : (
                    <ul className="flex flex-col gap-1.5">
                      {controller.sideChats.map((chat) => (
                        <li
                          key={chat.chatId}
                          className="flex min-w-0 items-center gap-2 rounded-lg border border-border/70 px-3 py-2 text-xs"
                        >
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
                        </li>
                      ))}
                    </ul>
                  )}
                  <p className="text-muted-foreground text-xs">
                    {gt`Side chats opened here are tracked for this browser session. Closing one asks the server to hand over its report to the home chat.`}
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
                <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
                  <div className="flex items-center gap-2">
                    <WorkflowIcon aria-hidden className="size-4 text-muted-foreground" />
                    <h2 className="font-medium text-sm">{gt`Automations`}</h2>
                  </div>
                  <div
                    data-testid="bot-automations-unavailable"
                    className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border px-4 py-8 text-center"
                  >
                    <ClockIcon aria-hidden className="size-5 text-muted-foreground/70" />
                    <p className="font-medium text-sm">{gt`Not yet connected on WS RPC`}</p>
                    <p className="max-w-sm text-muted-foreground text-xs">
                      {gt`Scheduled runs, event triggers, enable/pause controls and run history will appear here once automation RPCs are wired. No mock schedules are shown.`}
                    </p>
                  </div>
                </section>
                <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
                  <div className="flex items-center gap-2">
                    <PlugIcon aria-hidden className="size-4 text-muted-foreground" />
                    <h2 className="font-medium text-sm">{gt`Connectors`}</h2>
                  </div>
                  <div
                    data-testid="bot-connectors-unavailable"
                    className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border px-4 py-8 text-center"
                  >
                    <PlugIcon aria-hidden className="size-5 text-muted-foreground/70" />
                    <p className="font-medium text-sm">{gt`Not yet connected on WS RPC`}</p>
                    <p className="max-w-sm text-muted-foreground text-xs">
                      {gt`Telegram, Lark and other connector sign-in status will appear here once connector RPCs are wired. No placeholder accounts are shown.`}
                    </p>
                  </div>
                </section>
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
          {gt`Comments show what was added in this session; the current WS RPCs expose comment add but not a comment list read.`}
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
            {gt`Active and resolved waits touched in this session. The WS surface exposes waits.upsert and waits.resolve, but not a full wait history read.`}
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
          {controller.waits.length === 0 ? (
            <p className="text-muted-foreground text-sm">{gt`No waits recorded in this session.`}</p>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {controller.waits.map((wait) => (
                <li
                  key={wait.waitId}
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
                    resolvingWaitId === wait.waitId ? (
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
                    ) : (
                      <div className="flex gap-1.5">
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
                    )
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
