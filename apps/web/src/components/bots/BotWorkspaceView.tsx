import type {
  BotConnectorCredentials,
  BotConnectorPlatform,
  BotFolderId,
  BotFolderView,
  BotHomeWriteIntentView,
  BotId,
  BotMemoryPath,
  BotProactiveKind,
  BotProactiveSettingsView,
  BotSummary,
  EnvironmentId,
} from "@t3tools/contracts";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import {
  botActionStatusLabel,
  botConnectorStatusLabel,
  botGroupDrafts,
  botHomeWriteIntentAbandonCopy,
  botHomeWriteIntentAbandonLabel,
  botHomeWriteIntentAbandonNotice,
  botHomeWriteIntentAbandonReasonNotice,
  botHomeWriteIntentCommittedRevisionLabel,
  botHomeWriteIntentConflictReasonBody,
  botHomeWriteIntentLastErrorBody,
  botHomeWriteIntentRetryLabel,
  botHomeWriteIntentRetryNotice,
  botHomeWriteIntentSourceLabel,
  botHomeWriteIntentStatusLabel,
  botHomeWriteIntentUnverifiedCommitNotice,
  botItemStatusLabel,
  botUndeliveredDeliveryLabel,
  botUndeliveredResultBody,
  botUndeliveredResultStateLabel,
  friendlyTimeZoneLabel,
  humanizeBotSchedule,
  isBotHomeAuthorityMismatchText,
  parseScheduleToPreset,
  recordedHomeMachineIdFromText,
  schedulePresetToCron,
  type BotSchedulePreset,
} from "@t3tools/client-runtime/bots";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  ArrowLeftIcon,
  BrainIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  ClockIcon,
  CopyIcon,
  FolderIcon,
  HistoryIcon,
  InboxIcon,
  LightbulbIcon,
  MessagesSquareIcon,
  PauseIcon,
  PinIcon,
  PlayIcon,
  PlugIcon,
  PlusIcon,
  RefreshCwIcon,
  SendIcon,
  ServerIcon,
  Trash2Icon,
  Undo2Icon,
  UsersIcon,
  WorkflowIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useReducer, useRef, useState, useSyncExternalStore } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { isElectron } from "~/env";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { cn, randomUUID } from "~/lib/utils";
import { useEnvironmentScope } from "~/state/session";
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
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarInset } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { BotMachineSwitcher } from "./BotHomePanel";
import { BotAvatar } from "./BotTopBar";
import {
  type BotActionTraceView,
  type BotAutomationView,
  type BotChatView,
  type BotConnectorAccountView,
  type BotGroupView,
  type BotMachineOption,
  type BotsControllerState,
  type BotRecord,
  type BotWorkspaceSection,
  botChatThreadRef,
  botItemSummaryStatusToServer,
  createMemoryEditorState,
  defaultAutomationTimeZone,
  makeDefaultBotRpcInvoker,
  reduceMemoryEditorState,
  useBotsStore,
} from "./useBotsController";

export { resolveReconfirmTargetMachineId } from "./BotHomePanel";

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
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          {gt`Chat is ready in its thread.`}
        </span>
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
          ? gt`This chat is closed.`
          : state === "preparing"
            ? gt`Preparing this chat…`
            : state === "failed"
              ? gt`This chat could not start.`
              : gt`This chat is not ready yet.`}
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

export function BotPreparingHome() {
  const gt = useGT();
  const navigate = useNavigate();
  const controller = useBotsStore((state) => state.controller);
  const preparingBotId = useBotsStore((state) => state.ui.preparingBotId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const botId = preparingBotId ?? controller.selectedBotId;
  const summary =
    botId === null ? null : (controller.shell.bots.find((bot) => bot.id === botId) ?? null);
  const homeChat = controller.selectedHomeChat;
  const failed = homeChat?.locationState === "failed";

  const retry = async () => {
    if (busy || botId === null) return;
    setBusy(true);
    setError(null);
    const result = await useBotsStore.getState().openBotHomeThread(botId);
    setBusy(false);
    if (result.kind === "ready") {
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(result.threadRef),
      });
    } else if (result.kind === "error") {
      setError(result.message);
    }
  };

  const leave = () => {
    const store = useBotsStore.getState();
    store.clearPreparingBot();
    store.closeWorkspace();
    void store.selectBot(null);
  };

  return (
    <SidebarInset data-testid="bot-preparing-home" role="main" className="h-svh min-h-0">
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <BotAvatar
          bot={summary ?? { name: "Bot", status: "active" }}
          className="size-10 rounded-xl text-base"
        />
        <h1 className="font-semibold text-base">
          {summary !== null ? summary.name : gt`Preparing your Bot`}
        </h1>
        <p className="max-w-sm text-muted-foreground text-sm" data-testid="bot-preparing-status">
          {failed
            ? gt`The Bot's chat could not start. Try again to prepare it.`
            : gt`Preparing your Bot's chat…`}
        </p>
        {error !== null ? (
          <Alert variant="error" size="compact" data-testid="bot-preparing-error">
            <CircleAlertIcon />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        <div className="flex flex-wrap items-center justify-center gap-2">
          <Button
            type="button"
            size="sm"
            disabled={busy || botId === null}
            data-testid="bot-chat-thread-retry"
            onClick={() => void retry()}
          >
            {busy ? <Spinner size="xs" /> : <RefreshCwIcon />}
            {gt`Retry`}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="bot-preparing-settings"
            onClick={() => useBotsStore.getState().openWorkspace()}
          >
            {gt`Open settings`}
          </Button>
          <Button type="button" size="sm" variant="ghost-muted" onClick={leave}>
            <ArrowLeftIcon />
            {gt`Back to threads`}
          </Button>
        </div>
      </div>
    </SidebarInset>
  );
}

const SETTINGS_SECTIONS: ReadonlyArray<BotWorkspaceSection> = [
  "general",
  "memory",
  "automations",
  "connectors",
  "groups",
  "backup",
];

function sectionLabel(gt: ReturnType<typeof useGT>, section: BotWorkspaceSection): string {
  switch (section) {
    case "general":
      return gt`General`;
    case "memory":
      return gt`SOUL & Memory`;
    case "automations":
      return gt`Automations`;
    case "connectors":
      return gt`Connectors`;
    case "groups":
      return gt`Groups`;
    case "backup":
      return gt`Backup & Import`;
  }
}

function soulGoal(content: string | null): string {
  if (content === null || content.length === 0) return "";
  const match = /(?:^|\n)## Goal\n([\s\S]*?)(?=\n## |$)/.exec(content);
  return match?.[1]?.trim() ?? "";
}

function withSoulGoal(existing: string | null, goal: string): string {
  const trimmedGoal = goal.trim();
  const base = existing ?? "";
  const goalPattern = /(^|\n)## Goal\n[\s\S]*?(?=\n## |$)/;
  if (goalPattern.test(base)) {
    const replaced =
      trimmedGoal.length === 0
        ? base.replace(goalPattern, "$1").trim()
        : base.replace(goalPattern, (_match, prefix: string) => `${prefix}## Goal\n${trimmedGoal}`);
    return replaced.replace(/\n{3,}/g, "\n\n").trim();
  }
  if (trimmedGoal.length === 0) return base.trim();
  const trimmedBase = base.trimEnd();
  return trimmedBase.length === 0
    ? `## Goal\n${trimmedGoal}`
    : `${trimmedBase}\n\n## Goal\n${trimmedGoal}`;
}

function GeneralPanel({
  controller,
  bot,
  environmentId,
  pendingAction,
  onPause,
  onCopy,
  onDelete,
}: {
  readonly controller: BotsControllerState;
  readonly bot: BotRecord;
  readonly environmentId: EnvironmentId | null;
  readonly pendingAction: string | null;
  readonly onPause: () => void;
  readonly onCopy: () => void;
  readonly onDelete: () => void;
}) {
  const gt = useGT();
  const [name, setName] = useState(bot.name);
  const [mascot, setMascot] = useState(bot.mascot ?? "");
  const [purpose, setPurpose] = useState("");
  const [soulContent, setSoulContent] = useState<string | null>(null);
  const [soulRevision, setSoulRevision] = useState<number | null>(null);
  const [purposeDirty, setPurposeDirty] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads SOUL.md to show the Bot purpose for editing
  useEffect(() => {
    if (environmentId === null) return;
    let cancelled = false;
    void makeDefaultBotRpcInvoker(environmentId)
      .homeFileRead(bot.botId, "SOUL.md")
      .then((result) => {
        if (cancelled) return;
        if (result.ok) {
          setSoulContent(result.value.content);
          setSoulRevision(result.value.revision);
          setPurpose(soulGoal(result.value.content));
        } else if (result.error.kind === "not_found") {
          setPurpose("");
        } else {
          setError(result.error.message);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [bot.botId, environmentId]);

  const saveDetails = async () => {
    const nextName = name.trim();
    if (nextName.length === 0 || busy !== null || environmentId === null) return;
    setBusy("details");
    setError(null);
    const result = await useBotsStore.getState().updateBot({
      botId: bot.botId,
      name: nextName,
      mascot: mascot.trim().length === 0 ? null : mascot.trim(),
    });
    setBusy(null);
    if (!result.ok) setError(result.error.message);
  };

  const savePurpose = async () => {
    if (environmentId === null || busy !== null || !purposeDirty) return;
    setBusy("purpose");
    setError(null);
    const result = await makeDefaultBotRpcInvoker(environmentId).homeFileWrite(bot.botId, {
      path: "SOUL.md",
      content: withSoulGoal(soulContent, purpose),
      ...(soulRevision === null ? {} : { baseVersion: soulRevision }),
    });
    setBusy(null);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setSoulContent(result.value.content);
    setSoulRevision(result.value.revision);
    setPurposeDirty(false);
  };

  const disabled = pendingAction !== null || busy !== null;

  return (
    <div className="flex flex-col gap-4" data-testid="bot-general-panel">
      <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
        <h2 className="font-medium text-sm">{gt`General`}</h2>
        {error !== null ? (
          <Alert variant="error" size="compact">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        <div className="grid grid-cols-[5rem_minmax(0,1fr)] items-start gap-3">
          <div className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor="bot-general-mascot">{gt`Mascot`}</Label>
            <Input
              id="bot-general-mascot"
              value={mascot}
              disabled={disabled}
              maxLength={4}
              onChange={(event) => setMascot(event.currentTarget.value)}
              placeholder="🦊"
              aria-label={gt`Bot mascot`}
            />
          </div>
          <div className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor="bot-general-name">{gt`Name`}</Label>
            <Input
              id="bot-general-name"
              value={name}
              disabled={disabled}
              maxLength={64}
              onChange={(event) => setName(event.currentTarget.value)}
            />
          </div>
        </div>
        <div>
          <Button
            type="button"
            size="sm"
            disabled={disabled || name.trim().length === 0}
            onClick={() => void saveDetails()}
          >
            {busy === "details" ? <Spinner size="xs" /> : null}
            {gt`Save details`}
          </Button>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="bot-general-purpose">{gt`Purpose`}</Label>
          <Textarea
            id="bot-general-purpose"
            rows={3}
            value={purpose}
            disabled={disabled}
            onChange={(event) => {
              setPurpose(event.currentTarget.value);
              setPurposeDirty(true);
            }}
            placeholder={gt`What is this bot responsible for?`}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled || !purposeDirty}
            onClick={() => void savePurpose()}
          >
            {busy === "purpose" ? <Spinner size="xs" /> : null}
            {gt`Save purpose`}
          </Button>
        </div>
      </section>

      <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
        <h2 className="font-medium text-sm">{gt`Bot actions`}</h2>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={onPause}>
            {bot.status === "active" ? <PauseIcon /> : <PlayIcon />}
            {bot.status === "active" ? gt`Pause` : gt`Resume`}
          </Button>
          <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={onCopy}>
            <CopyIcon />
            {gt`Copy`}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost-destructive"
            disabled={disabled}
            onClick={onDelete}
          >
            <Trash2Icon />
            {gt`Delete`}
          </Button>
        </div>
      </section>

      <BotOrganizationPanel controller={controller} bot={bot} disabled={disabled} />
    </div>
  );
}

function BotOrganizationPanel({
  controller,
  bot,
  disabled,
}: {
  readonly controller: BotsControllerState;
  readonly bot: BotRecord;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  const [newFolderName, setNewFolderName] = useState("");
  const [renamingId, setRenamingId] = useState<BotFolderId | null>(null);
  const [renameText, setRenameText] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const isBusy = busy !== null || disabled;
  const folders = controller.folders;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads persisted Bot folders from the environment RPC when the panel mounts
  useEffect(() => {
    void useBotsStore.getState().loadFolders();
  }, []);

  const createFolder = async () => {
    const name = newFolderName.trim();
    if (name.length === 0 || isBusy) return;
    setBusy("create-folder");
    setError(null);
    const result = await useBotsStore.getState().upsertFolder({
      name,
      position: folders.length,
    });
    setBusy(null);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setNewFolderName("");
  };

  const renameFolder = async (folder: BotFolderView) => {
    const name = renameText.trim();
    if (name.length === 0 || isBusy) return;
    setBusy(`rename:${folder.folderId}`);
    setError(null);
    const result = await useBotsStore.getState().upsertFolder({
      folderId: folder.folderId,
      name,
    });
    setBusy(null);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setRenamingId(null);
    setRenameText("");
  };

  const deleteFolder = async (folder: BotFolderView) => {
    if (isBusy) return;
    const confirmed = await confirmAction(
      gt`Delete the folder ${{ name: folder.name }}? Bots in it stay, without a folder.`,
    );
    if (!confirmed) return;
    setBusy(`delete:${folder.folderId}`);
    setError(null);
    const result = await useBotsStore.getState().deleteFolder(folder.folderId);
    setBusy(null);
    if (!result.ok) setError(result.error.message);
  };

  const setPinned = async (pinned: boolean) => {
    if (isBusy) return;
    setBusy("pin");
    setError(null);
    const result = await useBotsStore.getState().updateBot({ botId: bot.botId, pinned });
    setBusy(null);
    if (!result.ok) setError(result.error.message);
  };

  const setFolder = async (folderId: BotFolderId | null) => {
    if (isBusy) return;
    setBusy("folder");
    setError(null);
    const result = await useBotsStore.getState().updateBot({ botId: bot.botId, folderId });
    setBusy(null);
    if (!result.ok) setError(result.error.message);
  };

  const folderItems = [
    { value: "", label: gt`No folder` },
    ...folders.map((folder) => ({ value: folder.folderId, label: folder.name })),
  ];
  const pinned = bot.pinned === true;

  return (
    <section
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
      data-testid="bot-folders-panel"
    >
      <div className="flex items-center gap-2">
        <FolderIcon aria-hidden className="size-4 text-muted-foreground" />
        <h2 className="font-medium text-sm">{gt`Folders & pinning`}</h2>
      </div>
      {error !== null ? (
        <Alert variant="error" size="compact">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant={pinned ? "default" : "outline"}
          aria-pressed={pinned}
          disabled={isBusy}
          data-testid="bot-pin-toggle"
          onClick={() => void setPinned(!pinned)}
        >
          <PinIcon />
          {pinned ? gt`Pinned` : gt`Pin`}
        </Button>
        <Select
          items={folderItems}
          value={bot.folderId ?? ""}
          onValueChange={(value) => {
            if (typeof value !== "string") return;
            void setFolder(value.length === 0 ? null : (value as BotFolderId));
          }}
        >
          <SelectTrigger
            size="sm"
            aria-label={gt`Bot folder`}
            data-testid="bot-bot-folder-select"
            className="min-w-40"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            {folderItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
      <div className="flex flex-col gap-1.5">
        {folders.length === 0 ? (
          <p className="text-muted-foreground text-xs">{gt`No folders yet.`}</p>
        ) : (
          <ul className="flex flex-col divide-y divide-border/50">
            {folders.map((folder) => {
              const renaming = renamingId === folder.folderId;
              return (
                <li
                  key={folder.folderId}
                  data-testid={`bot-folder-row-${folder.folderId}`}
                  className="flex min-w-0 flex-wrap items-center gap-2 py-1.5 text-xs"
                >
                  {renaming ? (
                    <>
                      <Input
                        size="compact"
                        value={renameText}
                        disabled={isBusy}
                        onChange={(event) => setRenameText(event.currentTarget.value)}
                        placeholder={gt`Folder name`}
                        aria-label={gt`Folder name`}
                        data-testid={`bot-folder-rename-input-${folder.folderId}`}
                      />
                      <Button
                        type="button"
                        size="micro"
                        variant="outline"
                        disabled={isBusy || renameText.trim().length === 0}
                        onClick={() => void renameFolder(folder)}
                      >
                        {gt`Save`}
                      </Button>
                      <Button
                        type="button"
                        size="micro"
                        variant="ghost-muted"
                        disabled={isBusy}
                        onClick={() => {
                          setRenamingId(null);
                          setRenameText("");
                        }}
                      >
                        {gt`Cancel`}
                      </Button>
                    </>
                  ) : (
                    <>
                      <span className="min-w-0 flex-1 truncate font-medium">{folder.name}</span>
                      <Button
                        type="button"
                        size="micro"
                        variant="ghost-muted"
                        disabled={isBusy}
                        data-testid={`bot-folder-rename-${folder.folderId}`}
                        onClick={() => {
                          setRenamingId(folder.folderId);
                          setRenameText(folder.name);
                        }}
                      >
                        {gt`Rename`}
                      </Button>
                      <Button
                        type="button"
                        size="micro"
                        variant="ghost-destructive"
                        disabled={isBusy}
                        data-testid={`bot-folder-delete-${folder.folderId}`}
                        onClick={() => void deleteFolder(folder)}
                      >
                        <Trash2Icon />
                        {gt`Delete`}
                      </Button>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          size="compact"
          value={newFolderName}
          disabled={isBusy}
          onChange={(event) => setNewFolderName(event.currentTarget.value)}
          placeholder={gt`New folder name`}
          aria-label={gt`New folder name`}
          data-testid="bot-folder-new-name"
          className="min-w-40 flex-1"
        />
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={isBusy || newFolderName.trim().length === 0}
          data-testid="bot-folder-create"
          onClick={() => void createFolder()}
        >
          <PlusIcon />
          {gt`Create folder`}
        </Button>
      </div>
    </section>
  );
}

export function botWorkspacePanelKeys(botId: BotId) {
  return {
    general: `general:${botId}`,
    memory: `memory:${botId}`,
    automations: `automations:${botId}`,
    connectors: `connectors:${botId}`,
    groups: `groups:${botId}`,
    backup: `backup:${botId}`,
    undelivered: `undelivered:${botId}`,
    homeAuthority: `home-authority:${botId}`,
    diagnostics: `diagnostics:${botId}`,
  };
}

export function BotWorkspacePanels({
  controller,
  bot,
  environmentId,
  activeSection,
  pendingAction,
  machines,
  onPause,
  onCopy,
  onDelete,
  onReload,
}: {
  readonly controller: BotsControllerState;
  readonly bot: BotRecord;
  readonly environmentId: EnvironmentId | null;
  readonly activeSection: BotWorkspaceSection;
  readonly pendingAction: string | null;
  readonly machines: ReadonlyArray<BotMachineOption>;
  readonly onPause: () => void;
  readonly onCopy: () => void;
  readonly onDelete: () => void;
  readonly onReload: () => Promise<void>;
}) {
  const keys = botWorkspacePanelKeys(bot.botId);
  return (
    <>
      {activeSection === "general" ? (
        <GeneralPanel
          key={keys.general}
          controller={controller}
          bot={bot}
          environmentId={environmentId}
          pendingAction={pendingAction}
          onPause={onPause}
          onCopy={onCopy}
          onDelete={onDelete}
        />
      ) : null}
      {activeSection === "memory" ? (
        <MemoryPanel
          key={keys.memory}
          controller={controller}
          botId={bot.botId}
          environmentId={environmentId}
        />
      ) : null}
      {activeSection === "automations" ? (
        <AutomationsPanel key={keys.automations} controller={controller} botId={bot.botId} />
      ) : null}
      {activeSection === "connectors" ? (
        <ConnectorsPanel key={keys.connectors} controller={controller} botId={bot.botId} />
      ) : null}
      {activeSection === "groups" ? (
        <GroupsPanel key={keys.groups} controller={controller} />
      ) : null}
      {activeSection === "backup" ? (
        <BackupImportPanel
          key={keys.backup}
          controller={controller}
          botId={bot.botId}
          onReload={onReload}
        />
      ) : null}
      <UndeliveredResultsPanel key={keys.undelivered} controller={controller} />
      <HomeAuthorityPanel
        key={keys.homeAuthority}
        controller={controller}
        botId={bot.botId}
        environmentId={environmentId}
        machines={machines}
      />
      <DiagnosticsDisclosure key={keys.diagnostics} controller={controller} botId={bot.botId} />
    </>
  );
}

export function BotWorkspaceView() {
  const gt = useGT();
  const controller = useBotsStore((state) => state.controller);
  const ui = useBotsStore((state) => state.ui);
  const machines = useBotsStore((state) => state.machines);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [copyOpen, setCopyOpen] = useState(false);
  const [copyName, setCopyName] = useState("");
  const [copyIncludeMemory, setCopyIncludeMemory] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);

  if (ui.preparingBotId !== null && !ui.workspaceOpen) {
    return <BotPreparingHome />;
  }

  const selectedBotId = controller.selectedBotId;
  const environmentId = controller.environmentId;
  const selectedBot = controller.selectedBot;
  const summary = controller.shell.bots.find((bot) => bot.id === selectedBotId) ?? null;
  const areaProps = workspaceAreaProps("bot", 1, gt`Bot settings`);

  if (selectedBotId === null) return null;
  if (controller.disabled || controller.status === "unavailable") {
    return (
      <SidebarInset {...areaProps} data-testid="bot-workspace" role="main">
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
          <h2 className="font-medium text-sm">{gt`Bots unavailable`}</h2>
          <p className="max-w-md text-muted-foreground text-xs">
            {controller.error ??
              gt`Bots are disabled or unavailable on this environment. Native threads still work.`}
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void useBotsStore.getState().closeWorkspace()}
          >
            <ArrowLeftIcon />
            {gt`Back`}
          </Button>
        </div>
      </SidebarInset>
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

  const selectedBotSummary: BotSummary = summary ?? {
    id: selectedBot.botId,
    name: selectedBot.name,
    status: selectedBot.status,
    needsYou: 0,
    working: 0,
    createdAt: selectedBot.createdAt,
    updatedAt: selectedBot.updatedAt,
  };
  const activeSection = ui.workspaceSection;

  const runAction = async (key: string, action: () => Promise<void>) => {
    if (pendingAction !== null) return;
    setPendingAction(key);
    await action().finally(() => {
      setPendingAction(null);
    });
  };

  const pauseOrResume = () =>
    runAction("toggle-status", async () => {
      const nextStatus = selectedBot.status === "active" ? "paused" : "active";
      const result = await useBotsStore.getState().updateBot({
        botId: selectedBot.botId,
        status: nextStatus,
      });
      if (!result.ok) {
        toastManager.add({
          type: "error",
          title: gt`Could not update Bot status`,
          description: result.error.message,
        });
      }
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
        return;
      }
      useBotsStore.getState().closeWorkspace();
    });
  };

  const openCopyDialog = () => {
    setCopyName(`${selectedBot.name} copy`);
    setCopyIncludeMemory(false);
    setCopyError(null);
    setCopyOpen(true);
  };

  const submitCopy = async () => {
    const name = copyName.trim();
    if (name.length === 0 || pendingAction !== null) return;
    setCopyError(null);
    setPendingAction("copy");
    await useBotsStore
      .getState()
      .copyBot({
        sourceBotId: selectedBot.botId,
        name,
        includeMemory: copyIncludeMemory,
      })
      .then((result) => {
        if (!result.ok) {
          setCopyError(result.error.message);
          return;
        }
        setCopyOpen(false);
        setCopyName("");
        setCopyIncludeMemory(false);
      })
      .finally(() => {
        setPendingAction(null);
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
          aria-label={gt`Back to Bot`}
          data-testid="bot-workspace-back"
          onClick={() => {
            const store = useBotsStore.getState();
            store.closeWorkspace();
            store.clearPreparingBot();
          }}
        >
          <ArrowLeftIcon />
          {gt`Back`}
        </Button>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <BotAvatar bot={selectedBotSummary} className="size-7 rounded-lg text-sm" />
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex min-w-0 items-center gap-2">
              <h1 className="truncate font-semibold text-sm">{selectedBot.name}</h1>
              {statusBadge(selectedBotSummary)}
            </div>
            <span className="truncate text-muted-foreground text-xs">
              {selectedBot.projectBindings.length > 0
                ? gt`${{ count: selectedBot.projectBindings.length }} projects`
                : gt`No projects yet`}
            </span>
          </div>
        </div>
      </WorkspacePageHeader>

      <div className="flex min-h-0 flex-1 flex-col gap-2 px-(--workspace-gutter-start) pr-(--workspace-gutter-end) pb-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-border border-b pb-2">
          <div
            role="tablist"
            aria-label={gt`Bot settings sections`}
            className="flex flex-wrap gap-1"
          >
            {SETTINGS_SECTIONS.map((section) => {
              const active = activeSection === section;
              return (
                <button
                  key={section}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => useBotsStore.getState().setWorkspaceSection(section)}
                  className={cn(
                    "flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-sm transition-colors",
                    active
                      ? "bg-foreground/[0.08] font-medium text-foreground"
                      : "text-muted-foreground hover:bg-accent hover:text-foreground",
                  )}
                >
                  {sectionLabel(gt, section)}
                </button>
              );
            })}
          </div>
          <div className="min-w-0">
            <BotMachineSwitcher
              controller={controller}
              botId={selectedBot.botId}
              machines={machines}
              compact
            />
          </div>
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
                onClick={() => void useBotsStore.getState().reload()}
              >
                <RefreshCwIcon />
                {gt`Retry`}
              </Button>
            </AlertAction>
          </Alert>
        ) : null}

        <ScrollArea className="min-h-0 flex-1" hideScrollbars={false}>
          <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 px-1 pb-8">
            <BotWorkspacePanels
              controller={controller}
              bot={selectedBot}
              environmentId={environmentId}
              activeSection={activeSection}
              pendingAction={pendingAction}
              machines={machines}
              onPause={() => void pauseOrResume()}
              onCopy={openCopyDialog}
              onDelete={() => void removeBot()}
              onReload={async () => {
                await useBotsStore.getState().reload();
                const selected = useBotsStore.getState().controller.selectedBotId;
                if (selected !== null) await useBotsStore.getState().refreshSelectedBot();
              }}
            />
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
  return (
    <section
      data-testid="bot-machine-panel"
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex items-center gap-2">
        <ServerIcon aria-hidden className="size-4 text-muted-foreground" />
        <h2 className="font-medium text-sm">{gt`Run on`}</h2>
      </div>
      <BotMachineSwitcher controller={controller} botId={botId} machines={machines} />
      {controller.notice !== null ? (
        <Alert variant="info" size="compact" data-testid="bot-machine-notice">
          <AlertDescription>{controller.notice}</AlertDescription>
        </Alert>
      ) : null}
    </section>
  );
}

function actionTraceChain(action: BotActionTraceView): string {
  return [
    action.operationId ?? "-",
    action.actionId,
    action.commandId ?? "-",
    action.runId ?? "-",
  ].join(" → ");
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
    await useBotsStore
      .getState()
      .recheckAction(botId, actionId)
      .then((result) => {
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        setNotice(
          result.value.resolved
            ? gt`The machine confirmed this action settled.`
            : gt`The machine still cannot prove what happened to this action.`,
        );
      })
      .finally(() => {
        setBusy(null);
      });
  };

  return (
    <section data-testid="bot-actions-panel" className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <HistoryIcon aria-hidden className="size-4 text-muted-foreground" />
        <h3 className="font-medium text-xs">{gt`Actions & Recovery`}</h3>
        <Badge size="sm" variant="secondary">
          {controller.actions.length}
        </Badge>
      </div>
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
        <p className="text-muted-foreground text-xs">{gt`No actions recorded yet.`}</p>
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
                  {botActionStatusLabel(action.status)}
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

/** Structured Home id wins over parsing a mismatch sentence, which may name a different machine. */
export function preferredRecordedHomeMachineId(input: {
  readonly recordedHomeMachineId?: string | null | undefined;
  readonly mismatchText?: string | null | undefined;
  readonly reboundHomeMachineId?: string | null | undefined;
  readonly activeMachineId?: string | null | undefined;
}): string {
  const recorded = input.recordedHomeMachineId?.trim();
  if (recorded !== undefined && recorded.length > 0) return recorded;
  return (
    recordedHomeMachineIdFromText(input.mismatchText ?? null) ??
    input.reboundHomeMachineId ??
    input.activeMachineId ??
    ""
  );
}

/**
 * The one place the owner repairs a bot whose recorded Home changed: the refusal that brought the
 * user here is shown first, and both machine ids are required so a re-bind never guesses.
 */
function HomeAuthorityPanel({
  controller,
  botId,
  environmentId,
  machines,
}: {
  readonly controller: BotsControllerState;
  readonly botId: BotId;
  readonly environmentId: EnvironmentId | null;
  readonly machines: ReadonlyArray<BotMachineOption>;
}) {
  const gt = useGT();
  const canRebind = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const mismatchText = [controller.error, controller.notice].find(
    (text): text is string => text !== null && isBotHomeAuthorityMismatchText(text),
  );
  const recorded = preferredRecordedHomeMachineId({
    recordedHomeMachineId: controller.coordinatorState?.recordedHomeMachineId,
    mismatchText,
    reboundHomeMachineId: controller.homeAuthorityRebind?.homeMachineId,
    activeMachineId: controller.coordinatorState?.activeMachineId,
  });
  const [draftExpected, setDraftExpected] = useState("");
  // A refusal that arrives after mount still prefills the field, which stays editable.
  const expectedHomeMachineId = draftExpected.length === 0 ? recorded : draftExpected;
  const [homeMachineId, setHomeMachineId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const last = controller.homeAuthorityRebind;
  const machineItems = machines.map((machine) => ({
    value: machine.environmentId,
    label: machine.connected ? machine.label : `${machine.label} (${gt`offline`})`,
  }));

  const rebind = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    await useBotsStore
      .getState()
      .rebindHomeAuthority({
        botId: String(botId),
        expectedHomeMachineId,
        homeMachineId,
      })
      .then((result) => {
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        setHomeMachineId("");
        setNotice(
          gt`Home moved from ${{ from: result.value.previousHomeMachineId ?? "-" }} to ${{ to: result.value.homeMachineId }}.`,
        );
      })
      .finally(() => {
        setBusy(false);
      });
  };

  return (
    <section
      data-testid="bot-home-authority-panel"
      className="flex flex-col gap-2 rounded-lg border border-border/80 bg-background/50 p-3 text-xs"
    >
      <div className="flex items-center gap-2">
        <ServerIcon aria-hidden className="size-3.5 text-muted-foreground" />
        <h4 className="font-medium text-xs">{gt`Home authority`}</h4>
      </div>
      <p className="text-muted-foreground text-2xs">
        {gt`Only the machine recorded as this bot's Home may write its Home files. After a reinstall, a re-pairing or a restored profile, that record can name a machine that no longer exists. Re-bind it here to the machine that should own this bot.`}
      </p>
      {mismatchText !== null ? (
        <Alert variant="error" size="compact" data-testid="bot-home-authority-mismatch">
          <CircleAlertIcon />
          <AlertDescription>{mismatchText}</AlertDescription>
        </Alert>
      ) : null}
      {canRebind ? (
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex min-w-40 flex-1 flex-col gap-1">
            <Label htmlFor="bot-home-authority-expected">{gt`Recorded Home today`}</Label>
            <Input
              id="bot-home-authority-expected"
              value={expectedHomeMachineId}
              disabled={busy}
              onChange={(event) => setDraftExpected(event.currentTarget.value)}
              placeholder={gt`Environment id recorded today`}
            />
          </div>
          <div className="flex min-w-40 flex-1 flex-col gap-1">
            <Label>{gt`New Home`}</Label>
            <Select
              items={machineItems}
              value={homeMachineId.length === 0 ? null : homeMachineId}
              onValueChange={(value) => {
                if (typeof value === "string") setHomeMachineId(value);
              }}
            >
              <SelectTrigger
                size="sm"
                data-testid="bot-home-authority-target"
                aria-label={gt`New Home machine`}
                disabled={busy || machineItems.length === 0}
              >
                <SelectValue placeholder={gt`Choose a machine`} />
              </SelectTrigger>
              <SelectPopup align="start" alignItemWithTrigger={false}>
                {machines.map((machine) => (
                  <SelectItem
                    key={machine.environmentId}
                    value={machine.environmentId}
                    disabled={!machine.connected}
                  >
                    <span className="min-w-0 flex-1 truncate">{machine.label}</span>
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="bot-home-authority-rebind"
            disabled={
              busy || homeMachineId.length === 0 || expectedHomeMachineId.trim().length === 0
            }
            onClick={() => void rebind()}
          >
            {busy ? <Spinner size="xs" /> : <ServerIcon />}
            {gt`Re-bind Home`}
          </Button>
        </div>
      ) : (
        <p className="text-muted-foreground text-2xs">
          {gt`Re-binding a Home needs permission to operate this environment.`}
        </p>
      )}
      {error !== null ? (
        <Alert variant="error" size="compact">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {notice !== null ? (
        <Alert variant="info" size="compact" data-testid="bot-home-authority-notice">
          <AlertDescription>{notice}</AlertDescription>
        </Alert>
      ) : null}
      {last === null ? null : (
        <p data-testid="bot-home-authority-last" className="text-muted-foreground text-2xs">
          {gt`Last re-bind: ${{ from: last.previousHomeMachineId ?? "-" }} → ${{ to: last.homeMachineId }}. ${{ count: String(last.reboundPreparations) }} prepared switches updated.`}
        </p>
      )}
    </section>
  );
}

/**
 * Results that finished but never reached their chat. Read-only: the view says whether delivery
 * is still owed, or gave up and needs a person, so nobody hunts the original chat for a reply.
 */
function UndeliveredResultsPanel({ controller }: { readonly controller: BotsControllerState }) {
  const gt = useGT();
  const results = controller.undeliveredResults;
  return (
    <section
      data-testid="bot-undelivered-results"
      className="flex flex-col gap-2 rounded-lg border border-border/80 bg-background/50 p-3 text-xs"
    >
      <div className="flex items-center gap-2">
        <InboxIcon aria-hidden className="size-3.5 text-muted-foreground" />
        <h4 className="font-medium text-xs">{gt`Results that never arrived`}</h4>
        <Badge size="sm" variant="secondary">
          {results.length}
        </Badge>
      </div>
      {results.length === 0 ? (
        <p className="text-muted-foreground text-2xs">
          {gt`Every finished result reached its chat.`}
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {results.map((result) => {
            const body = botUndeliveredResultBody(result);
            return (
              <li
                key={result.outcomeId}
                data-testid={`bot-undelivered-${result.outcomeId}`}
                className="flex flex-col gap-1.5 rounded-md border border-border/70 bg-card/60 p-2.5"
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge size="sm" variant={result.deliveryState === "owed" ? "warning" : "error"}>
                    {botUndeliveredDeliveryLabel(result.deliveryState)}
                  </Badge>
                  <Badge size="sm" variant="outline">
                    {botUndeliveredResultStateLabel(result.resultState)}
                  </Badge>
                  <span className="text-muted-foreground text-2xs">
                    {new Date(result.updatedAt).toLocaleString()}
                  </span>
                </div>
                {body === null ? (
                  <p className="text-muted-foreground text-2xs">{gt`No result text was kept.`}</p>
                ) : (
                  <p className="whitespace-pre-wrap break-words">{body}</p>
                )}
                {result.errorCode === null ? null : (
                  <p className="font-mono text-2xs text-muted-foreground">{result.errorCode}</p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function DiagnosticsDisclosure({
  controller,
  botId,
}: {
  readonly controller: BotsControllerState;
  readonly botId: BotId;
}) {
  const gt = useGT();
  const selectedBot = controller.selectedBot;
  return (
    <details
      data-testid="bot-diagnostics"
      className="group rounded-xl border border-border bg-card px-3 py-2 text-xs"
    >
      <summary className="flex cursor-pointer list-none items-center gap-1.5 font-medium text-muted-foreground [&::-webkit-details-marker]:hidden">
        <ServerIcon aria-hidden className="size-3.5" />
        <span className="min-w-0 flex-1">{gt`Diagnostics`}</span>
        <ChevronDownIcon
          aria-hidden
          className="size-3.5 shrink-0 transition-transform group-open:rotate-180"
        />
      </summary>
      <div className="mt-3 flex flex-col gap-3">
        <dl className="grid gap-1.5 text-2xs sm:grid-cols-2">
          <div className="flex min-w-0 gap-1.5">
            <dt className="text-muted-foreground">{gt`Bot ID`}</dt>
            <dd className="truncate font-mono">{botId}</dd>
          </div>
          <div className="flex min-w-0 gap-1.5">
            <dt className="text-muted-foreground">{gt`Template`}</dt>
            <dd className="truncate">{selectedBot?.templateId ?? gt`Blank`}</dd>
          </div>
          <div className="flex min-w-0 gap-1.5">
            <dt className="text-muted-foreground">{gt`Epoch`}</dt>
            <dd className="tabular-nums">
              {controller.coordinatorState?.activeEpoch ?? selectedBot?.activeEpoch ?? "-"}
            </dd>
          </div>
          <div className="flex min-w-0 gap-1.5">
            <dt className="text-muted-foreground">{gt`Created`}</dt>
            <dd>{selectedBot === null ? "-" : new Date(selectedBot.createdAt).toLocaleString()}</dd>
          </div>
          <div className="flex min-w-0 gap-1.5 sm:col-span-2">
            <dt className="text-muted-foreground">{gt`Backup manifest digest`}</dt>
            <dd className="truncate font-mono">
              {controller.backupManifest?.manifestDigest ?? "-"}
            </dd>
          </div>
          {controller.backupVerification !== null ? (
            <div className="flex min-w-0 gap-1.5 sm:col-span-2">
              <dt className="text-muted-foreground">{gt`Verified backup path`}</dt>
              <dd className="truncate font-mono">{controller.backupVerification.dbPath}</dd>
            </div>
          ) : null}
        </dl>
        <ActionsPanel controller={controller} botId={botId} />
      </div>
    </details>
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
  const [newTitle, setNewTitle] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [newDoneMeans, setNewDoneMeans] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const items = controller.shell.items;

  const createItem = () => {
    const title = newTitle.trim();
    if (title.length === 0 || busy !== null) return;
    setBusy("create");
    void useBotsStore
      .getState()
      .createItem(botId, {
        title,
        description: newDescription.trim().length > 0 ? newDescription.trim() : null,
        doneMeans: newDoneMeans.trim().length > 0 ? newDoneMeans.trim() : null,
        status: "planned",
        chatId: homeChatId,
      })
      .finally(() => {
        setNewTitle("");
        setNewDescription("");
        setNewDoneMeans("");
        setBusy(null);
      });
  };

  return (
    <div className="flex flex-col gap-4" data-testid="bot-items-panel">
      <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
        <div className="flex items-center gap-2">
          <InboxIcon aria-hidden className="size-4 text-muted-foreground" />
          <h2 className="font-medium text-sm">{gt`Work items`}</h2>
          <Badge size="sm" variant="secondary">
            {controller.shell.items.length}
          </Badge>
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
        {items.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {gt`No work items yet. Create one above or ask the Bot to track work.`}
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {items.map((item) => {
              const serverStatus =
                controller.serverItemStatusById[item.id] ??
                botItemSummaryStatusToServer(item.status);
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
                      </div>
                    </div>
                    <Badge size="sm" variant="outline">
                      {botItemStatusLabel(serverStatus)}
                    </Badge>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

function HomeWriteIntentsPanel({
  controller,
  botId,
  environmentId,
}: {
  readonly controller: BotsControllerState;
  readonly botId: BotId;
  readonly environmentId: EnvironmentId | null;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const intents = controller.homeWriteIntents;
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyIntentId, setBusyIntentId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [closedLoading, setClosedLoading] = useState(false);
  const [closedError, setClosedError] = useState<string | null>(null);
  const closedIntents = controller.closedHomeWriteIntents;

  const load = async () => {
    if (environmentId === null) return;
    setLoading(true);
    setLoadError(null);
    const result = await useBotsStore.getState().loadHomeWriteIntents(botId);
    setLoading(false);
    if (result === null) return;
    setLoadError(result.ok ? null : result.error.message);
  };

  const loadClosed = async () => {
    if (environmentId === null) return;
    setClosedLoading(true);
    setClosedError(null);
    const result = await useBotsStore.getState().loadClosedHomeWriteIntents(botId);
    setClosedLoading(false);
    if (result === null) return;
    setClosedError(result.ok ? null : result.error.message);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads pending Home write intents for the selected Bot
  useEffect(() => {
    if (environmentId === null) return;
    let cancelled = false;
    void useBotsStore
      .getState()
      .loadHomeWriteIntents(botId)
      .then((result) => {
        if (cancelled) return;
        setLoading(false);
        if (result === null) return;
        setLoadError(result.ok ? null : result.error.message);
      });
    return () => {
      cancelled = true;
    };
  }, [botId, environmentId]);

  const retryIntent = async (intent: BotHomeWriteIntentView) => {
    if (busyIntentId !== null) return;
    setBusyIntentId(intent.intentId);
    setActionError(null);
    setActionNotice(null);
    const result = await useBotsStore.getState().retryHomeWriteIntent({
      botId,
      intentId: intent.intentId,
    });
    setBusyIntentId(null);
    if (!result.ok) {
      setActionError(result.error.message);
      return;
    }
    setActionNotice(botHomeWriteIntentRetryNotice(result.value.intent, resolve));
  };

  const abandonIntent = async (intent: BotHomeWriteIntentView) => {
    if (busyIntentId !== null) return;
    const confirmed = await confirmAction(
      `${botHomeWriteIntentAbandonLabel(resolve)}\n\n${botHomeWriteIntentAbandonCopy(resolve)}`,
    );
    if (!confirmed) return;
    setBusyIntentId(intent.intentId);
    setActionError(null);
    setActionNotice(null);
    const result = await useBotsStore.getState().abandonHomeWriteIntent({
      botId,
      intentId: intent.intentId,
    });
    setBusyIntentId(null);
    if (!result.ok) {
      // A server refusal (for example, already committed) is shown verbatim.
      setActionError(result.error.message);
      return;
    }
    setActionNotice(botHomeWriteIntentAbandonNotice(result.value.intent, resolve));
  };

  return (
    <section
      data-testid="bot-home-write-intents"
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ClockIcon aria-hidden className="size-4 text-muted-foreground" />
          <h2 className="font-medium text-sm">{gt`Pending Home writes`}</h2>
          <Badge size="sm" variant="secondary">
            {intents.length}
          </Badge>
        </div>
        <Button
          type="button"
          size="micro"
          variant="ghost-muted"
          disabled={loading || busyIntentId !== null}
          onClick={() => void load()}
        >
          <RefreshCwIcon />
          {gt`Refresh`}
        </Button>
      </div>
      <p className="text-muted-foreground text-xs">
        {gt`Writes proposed from another machine or a tool that Home has not accepted yet. Retrying reuses the same request id, so Home applies the change at most once.`}
      </p>
      {loadError !== null ? (
        <Alert variant="error" size="compact" data-testid="bot-home-write-intents-load-error">
          <CircleAlertIcon />
          <AlertDescription>{loadError}</AlertDescription>
          <AlertAction>
            <Button
              type="button"
              size="micro"
              variant="outline"
              disabled={loading || busyIntentId !== null}
              onClick={() => void load()}
            >
              <RefreshCwIcon />
              {gt`Retry`}
            </Button>
          </AlertAction>
        </Alert>
      ) : null}
      {actionError !== null ? (
        <Alert variant="error" size="compact" data-testid="bot-home-write-intent-action-error">
          <CircleAlertIcon />
          <AlertDescription>{actionError}</AlertDescription>
        </Alert>
      ) : null}
      {actionNotice !== null ? (
        <Alert variant="info" size="compact" data-testid="bot-home-write-intent-action-notice">
          <AlertDescription>{actionNotice}</AlertDescription>
        </Alert>
      ) : null}
      {intents.length === 0 ? (
        <p className="text-muted-foreground text-xs" data-testid="bot-home-write-intents-empty">
          {loading ? gt`Loading pending Home writes…` : gt`No pending Home writes.`}
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {intents.map((intent) => {
            const lastError = botHomeWriteIntentLastErrorBody(intent.lastError);
            const unverified = botHomeWriteIntentUnverifiedCommitNotice(intent.lastError, resolve);
            const busy = busyIntentId === intent.intentId;
            return (
              <li
                key={intent.intentId}
                data-testid={`bot-home-write-intent-${intent.intentId}`}
                className="flex flex-col gap-2 rounded-lg border border-border/80 bg-background/50 p-3 text-xs"
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge size="sm" variant="outline">
                    {intent.path}
                  </Badge>
                  <Badge size="sm" variant={intent.status === "conflict" ? "error" : "warning"}>
                    {botHomeWriteIntentStatusLabel(intent.status, resolve)}
                  </Badge>
                  <Badge size="sm" variant="secondary">
                    {botHomeWriteIntentSourceLabel(intent.source, resolve)}
                  </Badge>
                  <span className="text-muted-foreground text-2xs">
                    {gt`Attempts: ${{ count: String(intent.attemptCount) }}`}
                  </span>
                </div>
                <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/40 p-2 font-mono text-2xs">
                  {intent.content}
                </pre>
                <dl className="grid grid-cols-1 gap-1 text-2xs sm:grid-cols-2">
                  <div className="flex gap-1">
                    <dt className="text-muted-foreground">{gt`Base version`}</dt>
                    <dd className="font-mono">{intent.baseVersion}</dd>
                  </div>
                  <div className="flex min-w-0 gap-1">
                    <dt className="text-muted-foreground">{gt`Request id`}</dt>
                    <dd className="min-w-0 break-all font-mono">{intent.clientRequestId}</dd>
                  </div>
                  <div className="flex min-w-0 gap-1">
                    <dt className="text-muted-foreground">{gt`Execution environment`}</dt>
                    <dd className="min-w-0 break-all font-mono">{intent.executionEnvironmentId}</dd>
                  </div>
                  <div className="flex gap-1">
                    <dt className="text-muted-foreground">{gt`Updated`}</dt>
                    <dd>{new Date(intent.updatedAt).toLocaleString()}</dd>
                  </div>
                </dl>
                {intent.status === "conflict" ? (
                  <Alert
                    variant="warning"
                    size="compact"
                    data-testid={`bot-home-write-intent-conflict-${intent.intentId}`}
                  >
                    <CircleAlertIcon />
                    <AlertDescription>
                      {botHomeWriteIntentConflictReasonBody(intent.conflictReason, resolve)}
                    </AlertDescription>
                  </Alert>
                ) : null}
                {lastError !== null ? (
                  <p
                    className="whitespace-pre-wrap break-words text-destructive text-2xs"
                    data-testid={`bot-home-write-intent-last-error-${intent.intentId}`}
                  >
                    {lastError}
                  </p>
                ) : null}
                {unverified !== null ? (
                  <Alert
                    variant="warning"
                    size="compact"
                    data-testid={`bot-home-write-intent-unverified-${intent.intentId}`}
                  >
                    <CircleAlertIcon />
                    <AlertDescription>{unverified}</AlertDescription>
                  </Alert>
                ) : null}
                {canOperate ? (
                  <div className="flex flex-col gap-1.5">
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid={`bot-home-write-intent-retry-${intent.intentId}`}
                        disabled={busyIntentId !== null || intent.status !== "pending"}
                        onClick={() => void retryIntent(intent)}
                      >
                        {busy ? <Spinner size="xs" /> : <RefreshCwIcon />}
                        {botHomeWriteIntentRetryLabel(resolve)}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        data-testid={`bot-home-write-intent-abandon-${intent.intentId}`}
                        disabled={busyIntentId !== null}
                        onClick={() => void abandonIntent(intent)}
                      >
                        {busy ? <Spinner size="xs" /> : null}
                        {botHomeWriteIntentAbandonLabel(resolve)}
                      </Button>
                    </div>
                    <p className="text-muted-foreground text-2xs">
                      {botHomeWriteIntentAbandonCopy(resolve)}
                    </p>
                  </div>
                ) : (
                  <p className="text-muted-foreground text-2xs">
                    {gt`Retrying or abandoning a write needs permission to operate this environment.`}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <details
        key={botId}
        data-testid="bot-home-write-intents-closed"
        className="group rounded-lg border border-border/70 px-3 py-2 text-xs"
        onToggle={(event) => {
          if (event.currentTarget.open) void loadClosed();
        }}
      >
        <summary className="flex cursor-pointer list-none items-center gap-1.5 text-muted-foreground [&::-webkit-details-marker]:hidden">
          <HistoryIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 font-medium">{gt`Recently closed`}</span>
          {closedLoading ? <Spinner size="xs" /> : null}
          <ChevronDownIcon
            aria-hidden
            className="size-3.5 shrink-0 transition-transform group-open:rotate-180"
          />
        </summary>
        <div className="mt-2 flex flex-col gap-2">
          <p className="text-muted-foreground text-2xs">
            {gt`Read-only history of Home writes that were committed or stopped. Nothing here can be retried or abandoned.`}
          </p>
          {closedError !== null ? (
            <Alert variant="error" size="compact" data-testid="bot-home-write-intents-closed-error">
              <CircleAlertIcon />
              <AlertDescription>{closedError}</AlertDescription>
              <AlertAction>
                <Button
                  type="button"
                  size="micro"
                  variant="outline"
                  disabled={closedLoading}
                  onClick={() => void loadClosed()}
                >
                  <RefreshCwIcon />
                  {gt`Refresh`}
                </Button>
              </AlertAction>
            </Alert>
          ) : null}
          {closedLoading && closedIntents.length === 0 ? (
            <p className="text-muted-foreground text-2xs">{gt`Loading closed Home writes…`}</p>
          ) : closedIntents.length === 0 ? (
            <p
              className="text-muted-foreground text-2xs"
              data-testid="bot-home-write-intents-closed-empty"
            >
              {gt`No closed Home writes.`}
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {closedIntents.map((intent) => {
                const lastError = botHomeWriteIntentLastErrorBody(intent.lastError);
                const abandoned = botHomeWriteIntentAbandonReasonNotice(intent.lastError, resolve);
                const unverified = botHomeWriteIntentUnverifiedCommitNotice(
                  intent.lastError,
                  resolve,
                );
                const committedRevision = botHomeWriteIntentCommittedRevisionLabel(
                  intent.committedRevision,
                  resolve,
                );
                return (
                  <li
                    key={intent.intentId}
                    data-testid={`bot-home-write-intent-closed-${intent.intentId}`}
                    className="flex flex-col gap-2 rounded-lg border border-border/80 bg-background/50 p-3 text-xs"
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge size="sm" variant="outline">
                        {intent.path}
                      </Badge>
                      <Badge
                        size="sm"
                        variant={intent.status === "committed" ? "success" : "warning"}
                      >
                        {botHomeWriteIntentStatusLabel(intent.status, resolve)}
                      </Badge>
                      <Badge size="sm" variant="secondary">
                        {botHomeWriteIntentSourceLabel(intent.source, resolve)}
                      </Badge>
                    </div>
                    {committedRevision !== null ? (
                      <p
                        className="text-2xs"
                        data-testid={`bot-home-write-intent-committed-revision-${intent.intentId}`}
                      >
                        {committedRevision}
                      </p>
                    ) : null}
                    <pre className="max-h-28 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/40 p-2 font-mono text-2xs">
                      {intent.content}
                    </pre>
                    {abandoned !== null ? (
                      <p
                        className="text-muted-foreground text-2xs"
                        data-testid={`bot-home-write-intent-abandoned-${intent.intentId}`}
                      >
                        {abandoned}
                      </p>
                    ) : null}
                    {lastError !== null ? (
                      <p
                        className="whitespace-pre-wrap break-words text-destructive text-2xs"
                        data-testid={`bot-home-write-intent-closed-last-error-${intent.intentId}`}
                      >
                        {lastError}
                      </p>
                    ) : null}
                    {unverified !== null ? (
                      <Alert
                        variant="warning"
                        size="compact"
                        data-testid={`bot-home-write-intent-closed-unverified-${intent.intentId}`}
                      >
                        <CircleAlertIcon />
                        <AlertDescription>{unverified}</AlertDescription>
                      </Alert>
                    ) : null}
                    <p className="text-muted-foreground text-2xs">
                      {gt`Updated: ${{ time: new Date(intent.updatedAt).toLocaleString() }}`}
                    </p>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </details>
    </section>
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

  const reloadFile = async () => {
    if (memory.loading || memory.saving) return;
    if (memory.dirty) {
      const confirmed = await confirmAction(gt`Discard unsaved changes to ${memory.path}?`);
      if (!confirmed) return;
    }
    setRevisionError(null);
    dispatch({ type: "load-started" });
    setReloadToken((value) => value + 1);
  };

  const selectPath = async (item: BotMemoryPath) => {
    if (memory.path === item || memory.saving) return;
    if (memory.dirty) {
      const confirmed = await confirmAction(
        gt`Discard unsaved changes to ${memory.path} before switching to ${item}?`,
      );
      if (!confirmed) return;
    }
    dispatch({ type: "path-selected", path: item });
  };

  const restoreRevision = async (revision: number) => {
    if (memory.loading || memory.saving) return;
    const confirmed = await confirmAction(
      gt`Restore revision #${{ revision }} of ${memory.path}? This replaces the saved file content.`,
    );
    if (!confirmed) return;
    await undoRevision(revision);
  };

  const paths: ReadonlyArray<BotMemoryPath> = ["MEMORY.md", "SOUL.md"];

  return (
    <div className="flex flex-col gap-4" data-testid="bot-memory-panel">
      <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <BrainIcon aria-hidden className="size-4 text-muted-foreground" />
            <h2 className="font-medium text-sm">{gt`SOUL & Memory`}</h2>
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
                onClick={() => void selectPath(item)}
              >
                {item}
              </Button>
            ))}
          </div>
        </div>
        <p className="text-muted-foreground text-xs">
          {gt`MEMORY.md stores durable facts and decisions. SOUL.md describes the Bot's role and working style.`}
        </p>

        {memory.conflict !== null ? (
          <Alert variant="error" size="compact" data-testid="bot-memory-conflict">
            <CircleAlertIcon />
            <AlertTitle>{gt`This file changed elsewhere`}</AlertTitle>
            <AlertDescription>
              <span>
                {gt`Your draft was kept and was not overwritten. Reload the latest version before saving.`}
              </span>
              <span className="text-2xs">{memory.conflict.message}</span>
            </AlertDescription>
            <AlertAction>
              <Button
                type="button"
                size="micro"
                variant="outline"
                disabled={memory.loading || memory.saving}
                onClick={() => void reloadFile()}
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
              <Button
                type="button"
                size="micro"
                variant="ghost-muted"
                onClick={() => void reloadFile()}
              >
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
                  : gt`Saved`}
          </span>
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={memory.loading || memory.saving}
              onClick={() => void reloadFile()}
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

      <HomeWriteIntentsPanel controller={controller} botId={botId} environmentId={environmentId} />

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
            {memory.loading ? gt`Loading revisions…` : gt`No revisions for ${memory.path} yet.`}
          </p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {memory.revisions.toReversed().map((revision) => (
              <li
                key={`${revision.path}:${revision.revision}`}
                className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-border/70 px-3 py-2 text-xs"
              >
                <Badge size="sm" variant={revision.kind === "undo" ? "warning" : "secondary"}>
                  {revision.kind === "undo" ? gt`Restored` : gt`Saved`}
                </Badge>
                <span className="font-medium tabular-nums">
                  {gt`Revision ${{ revision: revision.revision }}`}
                </span>
                {revision.revertedFromRevision !== null ? (
                  <span className="text-muted-foreground">
                    {gt`from #${{ from: revision.revertedFromRevision }}`}
                  </span>
                ) : null}
                <span className="min-w-0 flex-1 text-muted-foreground text-2xs">
                  {new Date(revision.createdAt).toLocaleString()}
                </span>
                <Button
                  type="button"
                  size="micro"
                  variant="outline"
                  disabled={memory.loading || memory.saving}
                  onClick={() => void restoreRevision(revision.revision)}
                >
                  <Undo2Icon />
                  {gt`Restore`}
                </Button>
              </li>
            ))}
          </ul>
        )}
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

const WEEKDAY_CHIP_ORDER: ReadonlyArray<number> = [1, 2, 3, 4, 5, 6, 0];

const ALL_SCHEDULE_KINDS: ReadonlyArray<BotSchedulePreset["kind"]> = [
  "daily",
  "weekdays",
  "weekly",
  "hourly",
  "event",
  "once",
  "custom",
];

/** Proactive passes only run on cron/RRULE, never on an event trigger or a one-shot instant. */
const RECURRING_SCHEDULE_KINDS: ReadonlyArray<BotSchedulePreset["kind"]> = [
  "daily",
  "weekdays",
  "weekly",
  "hourly",
  "custom",
];

/** The server evaluates proactive schedules in UTC, whatever zone the Bot otherwise runs in. */
const PROACTIVE_SCHEDULE_TIME_ZONE = "UTC";

const EVENT_PRESET_SOURCES = ["pr.changed", "pr.approved", "ci.failed"] as const;

function formatTimeInputValue(hour: number, minute: number): string {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function weekdayShortLabel(gt: ReturnType<typeof useGT>, day: number): string {
  switch (day) {
    case 0:
      return gt`Sun`;
    case 1:
      return gt`Mon`;
    case 2:
      return gt`Tue`;
    case 3:
      return gt`Wed`;
    case 4:
      return gt`Thu`;
    case 5:
      return gt`Fri`;
    default:
      return gt`Sat`;
  }
}

function scheduleKindLabel(gt: ReturnType<typeof useGT>, kind: BotSchedulePreset["kind"]): string {
  switch (kind) {
    case "daily":
      return gt`Daily`;
    case "weekdays":
      return gt`Weekdays`;
    case "weekly":
      return gt`Weekly`;
    case "hourly":
      return gt`Every N hours`;
    case "event":
      return gt`Event`;
    case "once":
      return gt`Once`;
    case "custom":
      return gt`Custom`;
  }
}

function presetHourMinute(preset: BotSchedulePreset): {
  readonly hour: number;
  readonly minute: number;
} {
  switch (preset.kind) {
    case "daily":
    case "weekdays":
    case "weekly":
      return { hour: preset.hour, minute: preset.minute };
    default:
      return { hour: 9, minute: 0 };
  }
}

function withHourMinute(
  preset: BotSchedulePreset,
  hour: number,
  minute: number,
): BotSchedulePreset {
  switch (preset.kind) {
    case "daily":
    case "weekdays":
    case "weekly":
      return { ...preset, hour, minute };
    default:
      return { kind: "daily", hour, minute };
  }
}

function presetForKind(
  kind: BotSchedulePreset["kind"],
  current: BotSchedulePreset,
): BotSchedulePreset {
  const time = presetHourMinute(current);
  switch (kind) {
    case "daily":
      return { kind: "daily", hour: time.hour, minute: time.minute };
    case "weekdays":
      return { kind: "weekdays", hour: time.hour, minute: time.minute };
    case "weekly":
      return {
        kind: "weekly",
        days: current.kind === "weekly" && current.days.length > 0 ? [...current.days] : [1],
        hour: time.hour,
        minute: time.minute,
      };
    case "hourly":
      return { kind: "hourly", everyHours: current.kind === "hourly" ? current.everyHours : 2 };
    case "event":
      return {
        kind: "event",
        eventSource:
          current.kind === "event" && current.eventSource.length > 0
            ? current.eventSource
            : "pr.changed",
      };
    case "once":
      return {
        kind: "once",
        runAtIso:
          current.kind === "once" && current.runAtIso.length > 0
            ? current.runAtIso
            : new Date(Date.now() + 3_600_000).toISOString(),
      };
    case "custom":
      return {
        kind: "custom",
        expression: current.kind === "custom" ? current.expression : "0 9 * * *",
      };
  }
}

function isoToDateTimeLocal(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function dateTimeLocalToIso(value: string): string | null {
  if (value.trim().length === 0) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function parseAllowedSchedulePreset(
  raw: string,
  kinds: ReadonlyArray<BotSchedulePreset["kind"]>,
): BotSchedulePreset {
  const parsed = parseScheduleToPreset(raw);
  if (kinds.includes(parsed.kind)) return parsed;
  return { kind: "custom", expression: raw.trim() };
}

function ScheduleEditor({
  value,
  timeZone = "",
  defaultTimeZone,
  testIdPrefix,
  disabled = false,
  kinds = ALL_SCHEDULE_KINDS,
  onChange,
  onTimeZoneChange,
}: {
  readonly value: string;
  readonly timeZone?: string;
  readonly defaultTimeZone: string;
  readonly testIdPrefix: string;
  readonly disabled?: boolean;
  readonly kinds?: ReadonlyArray<BotSchedulePreset["kind"]>;
  readonly onChange: (schedule: string) => void;
  readonly onTimeZoneChange?: (timeZone: string) => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState<BotSchedulePreset>(() =>
    parseAllowedSchedulePreset(value, kinds),
  );
  const [rawDraft, setRawDraft] = useState(value);
  const lastEmittedRef = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- adopts schedule values loaded or saved outside the editor without remounting it
  useEffect(() => {
    if (value === lastEmittedRef.current) {
      setRawDraft(value);
      return;
    }
    lastEmittedRef.current = null;
    setDraft(parseAllowedSchedulePreset(value, kinds));
    setRawDraft(value);
  }, [value, kinds]);
  const update = (next: BotSchedulePreset) => {
    setDraft(next);
    try {
      const serialized = schedulePresetToCron(next);
      lastEmittedRef.current = serialized;
      onChange(serialized);
    } catch {
      // An incomplete draft (empty event name) serializes once it is filled in.
    }
  };
  const commitRawExpression = () => {
    const parsed = parseAllowedSchedulePreset(rawDraft, kinds);
    if (parsed.kind !== "custom") {
      update(parsed);
      return;
    }
    const expression = rawDraft.trim();
    setDraft({ kind: "custom", expression });
    setRawDraft(expression);
    lastEmittedRef.current = expression;
    onChange(expression);
  };
  const time = presetHourMinute(draft);
  const eventPresetValue =
    draft.kind === "event" &&
    (EVENT_PRESET_SOURCES as ReadonlyArray<string>).includes(draft.eventSource)
      ? draft.eventSource
      : "custom";
  const eventPresetItems = [
    { value: "pr.changed", label: gt`When a PR changes` },
    { value: "pr.approved", label: gt`When a PR is approved` },
    { value: "ci.failed", label: gt`When CI fails` },
    { value: "custom", label: gt`Custom event` },
  ];

  return (
    <div className="flex flex-col gap-2" data-testid={`${testIdPrefix}-editor`}>
      <div className="flex flex-wrap gap-1" role="group" aria-label={gt`Schedule preset`}>
        {kinds.map((kind) => (
          <Button
            key={kind}
            type="button"
            size="micro"
            variant={draft.kind === kind ? "default" : "outline"}
            aria-pressed={draft.kind === kind}
            data-testid={`${testIdPrefix}-preset-${kind}`}
            disabled={disabled}
            onClick={() => {
              if (kind !== draft.kind) update(presetForKind(kind, draft));
            }}
          >
            {scheduleKindLabel(gt, kind)}
          </Button>
        ))}
      </div>

      {draft.kind === "daily" || draft.kind === "weekdays" || draft.kind === "weekly" ? (
        <div className="flex flex-wrap items-center gap-2">
          <Label htmlFor={`${testIdPrefix}-time`}>{gt`At`}</Label>
          <Input
            nativeInput
            id={`${testIdPrefix}-time`}
            type="time"
            size="compact"
            className="w-24"
            value={formatTimeInputValue(time.hour, time.minute)}
            disabled={disabled}
            aria-label={gt`Time`}
            data-testid={`${testIdPrefix}-time`}
            onChange={(event) => {
              const match = /^(\d{2}):(\d{2})/.exec(event.currentTarget.value);
              if (match === null) return;
              const hour = Number(match[1]);
              const minute = Number(match[2]);
              if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return;
              update(withHourMinute(draft, hour, minute));
            }}
          />
          {onTimeZoneChange === undefined ? (
            <span
              className="rounded border border-border/70 px-1.5 py-0.5 text-2xs text-muted-foreground"
              data-testid={`${testIdPrefix}-utc`}
            >
              {gt`UTC`}
            </span>
          ) : null}
        </div>
      ) : null}

      {draft.kind === "weekly" ? (
        <div className="flex flex-wrap gap-1" role="group" aria-label={gt`Days`}>
          {WEEKDAY_CHIP_ORDER.map((day) => {
            const selected = draft.days.includes(day);
            const lastSelected = selected && draft.days.length <= 1;
            return (
              <Button
                key={day}
                type="button"
                size="sm"
                variant={selected ? "default" : "outline"}
                aria-pressed={selected}
                title={lastSelected ? gt`At least one day is required` : undefined}
                data-testid={`${testIdPrefix}-day-${day}`}
                disabled={disabled || lastSelected}
                onClick={() => {
                  if (lastSelected) return;
                  const days = selected
                    ? draft.days.filter((entry) => entry !== day)
                    : [...draft.days, day].sort((left, right) => left - right);
                  update({ ...draft, days });
                }}
              >
                {weekdayShortLabel(gt, day)}
              </Button>
            );
          })}
        </div>
      ) : null}

      {draft.kind === "hourly" ? (
        <div className="flex items-center gap-2">
          <Label htmlFor={`${testIdPrefix}-every-hours`}>{gt`Every`}</Label>
          <Input
            id={`${testIdPrefix}-every-hours`}
            type="number"
            min={1}
            max={23}
            size="compact"
            className="w-18"
            value={draft.everyHours}
            disabled={disabled}
            aria-label={gt`Hours between runs`}
            data-testid={`${testIdPrefix}-every-hours`}
            onChange={(event) => {
              const everyHours = Number(event.currentTarget.value);
              if (!Number.isInteger(everyHours) || everyHours < 1 || everyHours > 23) return;
              update({ ...draft, everyHours });
            }}
          />
          <span className="text-muted-foreground text-xs">{gt`hours`}</span>
        </div>
      ) : null}

      {draft.kind === "event" ? (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${testIdPrefix}-event-preset`}>{gt`When this happens`}</Label>
          <Select
            items={eventPresetItems}
            value={eventPresetValue}
            onValueChange={(next) => {
              if (typeof next !== "string" || next.length === 0) return;
              if (next === "custom") {
                update({
                  kind: "event",
                  eventSource: (EVENT_PRESET_SOURCES as ReadonlyArray<string>).includes(
                    draft.eventSource,
                  )
                    ? ""
                    : draft.eventSource,
                });
                return;
              }
              update({ kind: "event", eventSource: next });
            }}
          >
            <SelectTrigger
              id={`${testIdPrefix}-event-preset`}
              size="sm"
              aria-label={gt`Event trigger`}
              data-testid={`${testIdPrefix}-event-preset`}
            >
              <SelectValue placeholder={gt`Choose an event`} />
            </SelectTrigger>
            <SelectPopup>
              {eventPresetItems.map((item) => (
                <SelectItem
                  key={item.value}
                  value={item.value}
                  data-testid={`${testIdPrefix}-event-option-${item.value}`}
                >
                  {item.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          {eventPresetValue === "custom" ? (
            <Input
              id={`${testIdPrefix}-event`}
              size="compact"
              value={draft.eventSource}
              disabled={disabled}
              placeholder={gt`Custom event name`}
              aria-label={gt`Custom event name`}
              data-testid={`${testIdPrefix}-event`}
              onChange={(event) =>
                update({ kind: "event", eventSource: event.currentTarget.value })
              }
            />
          ) : null}
        </div>
      ) : null}

      {draft.kind === "once" ? (
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${testIdPrefix}-once`}>{gt`When`}</Label>
          <Input
            nativeInput
            id={`${testIdPrefix}-once`}
            type="datetime-local"
            size="compact"
            value={isoToDateTimeLocal(draft.runAtIso)}
            disabled={disabled}
            data-testid={`${testIdPrefix}-once`}
            onChange={(event) => {
              const iso = dateTimeLocalToIso(event.currentTarget.value);
              if (iso !== null) update({ kind: "once", runAtIso: iso });
            }}
          />
        </div>
      ) : null}

      <p className="text-muted-foreground text-2xs" data-testid={`${testIdPrefix}-summary`}>
        {humanizeBotSchedule(value, timeZone)}
      </p>

      <details
        className="group rounded-lg border border-border/70 px-2.5 py-1.5 text-xs"
        data-testid={`${testIdPrefix}-advanced`}
      >
        <summary className="flex cursor-pointer list-none items-center gap-1.5 text-muted-foreground [&::-webkit-details-marker]:hidden">
          <span className="min-w-0 flex-1">{gt`Advanced`}</span>
          <ChevronDownIcon
            aria-hidden
            className="size-3.5 shrink-0 transition-transform group-open:rotate-180"
          />
        </summary>
        <div className="mt-2 flex flex-col gap-2">
          <div className="flex flex-col gap-1">
            <Label htmlFor={`${testIdPrefix}-raw`}>{gt`Custom schedule`}</Label>
            <Input
              id={`${testIdPrefix}-raw`}
              size="compact"
              font="mono"
              value={rawDraft}
              disabled={disabled}
              placeholder="0 9 * * *"
              data-testid={`${testIdPrefix}-custom`}
              onChange={(event) => {
                const next = event.currentTarget.value;
                setRawDraft(next);
                lastEmittedRef.current = next;
                onChange(next);
              }}
              onBlur={commitRawExpression}
            />
          </div>
          {onTimeZoneChange === undefined ? null : (
            <div className="flex flex-col gap-1">
              <Label htmlFor={`${testIdPrefix}-timezone`}>{gt`Time zone`}</Label>
              <Input
                id={`${testIdPrefix}-timezone`}
                size="compact"
                value={timeZone}
                disabled={disabled}
                placeholder={defaultTimeZone}
                data-testid={`${testIdPrefix}-timezone`}
                onChange={(event) => onTimeZoneChange(event.currentTarget.value)}
              />
            </div>
          )}
        </div>
      </details>
    </div>
  );
}

function ProactivePanel({
  controller,
  botId,
}: {
  readonly controller: BotsControllerState;
  readonly botId: BotId;
}) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads persisted proactive settings when the panel mounts
  useEffect(() => {
    void useBotsStore.getState().loadProactiveSettings(botId);
  }, [botId]);
  const settings =
    controller.proactive !== null && controller.proactive.botId === botId
      ? controller.proactive
      : null;
  return (
    <ProactiveSettingsEditor
      key={botId}
      controller={controller}
      botId={botId}
      settings={settings}
    />
  );
}

function ProactiveSettingsEditor({
  controller,
  botId,
  settings,
}: {
  readonly controller: BotsControllerState;
  readonly botId: BotId;
  readonly settings: BotProactiveSettingsView | null;
}) {
  const gt = useGT();
  const [lookEnabled, setLookEnabled] = useState(settings?.lookAround.enabled ?? false);
  const [lookSchedule, setLookSchedule] = useState(settings?.lookAround.schedule ?? "0 9 * * *");
  const [lookFocus, setLookFocus] = useState(settings?.lookAround.focus ?? "");
  const [tidyEnabled, setTidyEnabled] = useState(settings?.tidyUp.enabled ?? false);
  const [tidySchedule, setTidySchedule] = useState(settings?.tidyUp.schedule ?? "0 3 * * *");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmingUndo, setConfirmingUndo] = useState(false);
  const [syncedSettings, setSyncedSettings] = useState(settings);
  const schedulesValid = lookSchedule.trim().length > 0 && tidySchedule.trim().length > 0;

  if (settings !== syncedSettings) {
    setSyncedSettings(settings);
    if (settings !== null) {
      setLookEnabled(settings.lookAround.enabled);
      setLookSchedule(settings.lookAround.schedule);
      setLookFocus(settings.lookAround.focus);
      setTidyEnabled(settings.tidyUp.enabled);
      setTidySchedule(settings.tidyUp.schedule);
      setDirty(false);
    }
  }

  const persistDraft = async (): Promise<boolean> => {
    const result = await useBotsStore.getState().saveProactiveSettings(botId, {
      lookAround: {
        enabled: lookEnabled,
        schedule: lookSchedule.trim(),
        focus: lookFocus.trim(),
      },
      tidyUp: { enabled: tidyEnabled, schedule: tidySchedule.trim() },
    });
    if (!result.ok) {
      setError(result.error.message);
      return false;
    }
    setDirty(false);
    return true;
  };

  const save = async () => {
    if (busy !== null || !dirty || !schedulesValid) return;
    setBusy("save");
    setError(null);
    setNotice(null);
    const saved = await persistDraft();
    setBusy(null);
    if (saved) setNotice(gt`Saved proactive settings.`);
  };

  const runNow = async (kind: BotProactiveKind) => {
    if (busy !== null || (dirty && !schedulesValid)) return;
    setBusy(kind);
    setError(null);
    setNotice(null);
    const hadDirtyDraft = dirty;
    if (hadDirtyDraft) {
      const saved = await persistDraft();
      if (!saved) {
        setBusy(null);
        return;
      }
    }
    const result = await useBotsStore.getState().runProactiveNow(botId, kind);
    setBusy(null);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    if (kind === "look_around") {
      setNotice(hadDirtyDraft ? gt`Saved and looking around...` : gt`Looking around...`);
      return;
    }
    setConfirmingUndo(false);
    setNotice(hadDirtyDraft ? gt`Saved and tidying memory...` : gt`Tidying memory...`);
  };

  const undoRevisionId = controller.lastTidyRevisionId;
  const undoTidy = async () => {
    if (busy !== null || undoRevisionId === null) return;
    setBusy("undo-tidy");
    setError(null);
    setNotice(null);
    const result = await useBotsStore.getState().undoTidyUp(botId, undoRevisionId);
    setBusy(null);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setConfirmingUndo(false);
    setNotice(gt`Memory tidy undone.`);
  };

  return (
    <section
      data-testid="bot-proactive-panel"
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex items-center gap-2">
        <LightbulbIcon aria-hidden className="size-4 text-muted-foreground" />
        <h2 className="font-medium text-sm">{gt`Proactive`}</h2>
      </div>
      <p className="text-muted-foreground text-xs">
        {gt`Let this Bot look around for useful next steps and keep its memory tidy on a schedule.`}
      </p>
      {error !== null ? (
        <Alert variant="error" size="compact" data-testid="bot-proactive-error">
          <CircleAlertIcon />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {notice !== null ? (
        <p className="text-muted-foreground text-xs" data-testid="bot-proactive-notice">
          {notice}
        </p>
      ) : null}

      <div className="flex flex-col gap-3 rounded-lg border border-border/80 bg-background/50 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <ClockIcon aria-hidden className="size-3.5 text-muted-foreground" />
              <h3 className="font-medium text-xs">{gt`Look Around`}</h3>
            </div>
            <p className="text-muted-foreground text-2xs">
              {gt`Checks in and suggests useful work when something is worth doing.`}
            </p>
          </div>
          <Switch
            checked={lookEnabled}
            disabled={busy !== null}
            aria-label={gt`Enable Look Around`}
            data-testid="bot-proactive-look-toggle"
            onCheckedChange={(checked) => {
              setLookEnabled(checked);
              setDirty(true);
            }}
          />
        </div>
        <ScheduleEditor
          key={`look:${botId}`}
          value={lookSchedule}
          timeZone={PROACTIVE_SCHEDULE_TIME_ZONE}
          defaultTimeZone={PROACTIVE_SCHEDULE_TIME_ZONE}
          kinds={RECURRING_SCHEDULE_KINDS}
          testIdPrefix="bot-proactive-look-schedule"
          disabled={busy !== null}
          onChange={(schedule) => {
            setLookSchedule(schedule);
            setDirty(true);
          }}
        />
        <div className="flex flex-col gap-1">
          <Label htmlFor="bot-proactive-look-focus">{gt`What should it watch for?`}</Label>
          <Textarea
            id="bot-proactive-look-focus"
            rows={2}
            value={lookFocus}
            disabled={busy !== null}
            data-testid="bot-proactive-look-focus"
            onChange={(event) => {
              setLookFocus(event.currentTarget.value);
              setDirty(true);
            }}
            placeholder={gt`Optional focus, such as release risks or stale follow-ups`}
          />
        </div>
        <div>
          <Button
            type="button"
            size="micro"
            variant="outline"
            disabled={busy !== null || (dirty && !schedulesValid)}
            data-testid="bot-proactive-look-now"
            onClick={() => void runNow("look_around")}
          >
            {busy === "look_around" ? <Spinner size="xs" /> : <PlayIcon />}
            {gt`Look now`}
          </Button>
        </div>
      </div>

      <div className="flex flex-col gap-3 rounded-lg border border-border/80 bg-background/50 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <BrainIcon aria-hidden className="size-3.5 text-muted-foreground" />
              <h3 className="font-medium text-xs">{gt`Memory Upkeep`}</h3>
            </div>
            <p className="text-muted-foreground text-2xs">
              {gt`Tidies duplicated or stale notes in memory so the Bot stays sharp.`}
            </p>
          </div>
          <Switch
            checked={tidyEnabled}
            disabled={busy !== null}
            aria-label={gt`Enable Memory Upkeep`}
            data-testid="bot-proactive-tidy-toggle"
            onCheckedChange={(checked) => {
              setTidyEnabled(checked);
              setDirty(true);
            }}
          />
        </div>
        <ScheduleEditor
          key={`tidy:${botId}`}
          value={tidySchedule}
          timeZone={PROACTIVE_SCHEDULE_TIME_ZONE}
          defaultTimeZone={PROACTIVE_SCHEDULE_TIME_ZONE}
          kinds={RECURRING_SCHEDULE_KINDS}
          testIdPrefix="bot-proactive-tidy-schedule"
          disabled={busy !== null}
          onChange={(schedule) => {
            setTidySchedule(schedule);
            setDirty(true);
          }}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="micro"
            variant="outline"
            disabled={busy !== null || (dirty && !schedulesValid)}
            data-testid="bot-proactive-tidy-now"
            onClick={() => void runNow("tidy_up")}
          >
            {busy === "tidy_up" ? <Spinner size="xs" /> : <PlayIcon />}
            {gt`Tidy now`}
          </Button>
          {undoRevisionId !== null ? (
            <Button
              type="button"
              size="micro"
              variant="ghost-muted"
              disabled={busy !== null}
              data-testid="bot-proactive-undo-tidy"
              onClick={() => setConfirmingUndo(true)}
            >
              {busy === "undo-tidy" ? <Spinner size="xs" /> : <Undo2Icon />}
              {gt`Undo last tidy`}
            </Button>
          ) : null}
        </div>
        {undoRevisionId !== null && confirmingUndo ? (
          <div
            className="flex flex-col gap-2 rounded-lg border border-warning/40 bg-warning/10 p-2.5 text-xs"
            data-testid="bot-proactive-undo-confirm"
          >
            <p className="text-warning-foreground">
              {gt`Restore MEMORY.md and demoted topic files from before the last tidy?`}
            </p>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                size="micro"
                variant="outline"
                disabled={busy !== null}
                data-testid="bot-proactive-undo-confirm-button"
                onClick={() => void undoTidy()}
              >
                {busy === "undo-tidy" ? <Spinner size="xs" /> : <Undo2Icon />}
                {gt`Confirm undo`}
              </Button>
              <Button
                type="button"
                size="micro"
                variant="ghost-muted"
                disabled={busy !== null}
                data-testid="bot-proactive-undo-cancel"
                onClick={() => setConfirmingUndo(false)}
              >
                {gt`Cancel`}
              </Button>
            </div>
          </div>
        ) : null}
      </div>

      <div>
        <Button
          type="button"
          size="sm"
          disabled={busy !== null || !dirty || !schedulesValid}
          data-testid="bot-proactive-save"
          onClick={() => void save()}
        >
          {busy === "save" ? <Spinner size="xs" /> : null}
          {gt`Save proactive settings`}
        </Button>
      </div>
    </section>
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

function automationStatusLabel(
  gt: ReturnType<typeof useGT>,
  status: BotAutomationView["status"],
): string {
  switch (status) {
    case "active":
      return gt`Active`;
    case "paused":
      return gt`Paused`;
    case "archived":
      return gt`Archived`;
  }
}

function automationRunStatusLabel(gt: ReturnType<typeof useGT>, status: string): string {
  switch (status) {
    case "pending":
      return gt`Pending`;
    case "dispatching":
    case "dispatched":
      return gt`Running`;
    case "completed":
      return gt`Completed`;
    case "cancelled":
      return gt`Canceled`;
    default:
      return status.startsWith("skipped") ? gt`Skipped` : gt`Needs attention`;
  }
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
    await action().finally(() => {
      setBusy(null);
    });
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
    setSchedule(
      automation.schedule ??
        (automation.eventSource
          ? `event:${automation.eventSource}`
          : automation.onceAt
            ? `once:${automation.onceAt}`
            : ""),
    );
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
    <div className="flex flex-col gap-4">
      <ProactivePanel controller={controller} botId={botId} />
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
              const scheduleValue =
                automation.schedule ??
                (automation.eventSource
                  ? `event:${automation.eventSource}`
                  : automation.onceAt
                    ? `once:${automation.onceAt}`
                    : "");
              const zoneLabel = friendlyTimeZoneLabel(automation.timeZone);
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
                      {automationStatusLabel(gt, automation.status)}
                    </Badge>
                  </div>
                  <span
                    data-testid={`bot-automation-schedule-label-${automation.automationId}`}
                    className="truncate text-2xs text-muted-foreground"
                  >
                    {humanizeBotSchedule(scheduleValue, automation.timeZone, {
                      includeTimeZone: false,
                    })}
                    {zoneLabel.length > 0 ? ` · ${zoneLabel}` : ""}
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
                        {automationRunStatusLabel(gt, lastRun.status)}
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
          <ScheduleEditor
            key={editingId ?? "new"}
            value={schedule}
            timeZone={timeZone}
            defaultTimeZone={defaultAutomationTimeZone()}
            testIdPrefix="bot-automation-schedule"
            disabled={busy !== null}
            onChange={setSchedule}
            onTimeZoneChange={setTimeZone}
          />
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
    </div>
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

function connectorPlatformLabel(
  gt: ReturnType<typeof useGT>,
  platform: BotConnectorPlatform,
): string {
  switch (platform) {
    case "telegram":
      return gt`Telegram`;
    case "lark":
      return gt`Lark`;
  }
}

export interface BotConnectorCredentialFields {
  readonly botToken: string;
  readonly apiBaseUrl: string;
  readonly appId: string;
  readonly appSecret: string;
  readonly verificationToken: string;
  readonly signingSecret: string;
}

export const EMPTY_BOT_CONNECTOR_CREDENTIAL_FIELDS: BotConnectorCredentialFields = {
  botToken: "",
  apiBaseUrl: "",
  appId: "",
  appSecret: "",
  verificationToken: "",
  signingSecret: "",
};

/** Maps the form's secret fields to the write-only credentials payload; blank fields are omitted. */
export function buildBotConnectorCredentials(
  platform: BotConnectorPlatform,
  fields: BotConnectorCredentialFields,
): BotConnectorCredentials | undefined {
  const trim = (value: string) => value.trim();
  if (platform === "telegram") {
    const botToken = trim(fields.botToken);
    const apiBaseUrl = trim(fields.apiBaseUrl);
    if (botToken.length === 0 && apiBaseUrl.length === 0) return undefined;
    return {
      ...(botToken.length === 0 ? {} : { botToken }),
      ...(apiBaseUrl.length === 0 ? {} : { apiBaseUrl }),
    };
  }
  const appId = trim(fields.appId);
  const appSecret = trim(fields.appSecret);
  const verificationToken = trim(fields.verificationToken);
  const signingSecret = trim(fields.signingSecret);
  if (
    appId.length === 0 &&
    appSecret.length === 0 &&
    verificationToken.length === 0 &&
    signingSecret.length === 0
  ) {
    return undefined;
  }
  return {
    ...(appId.length === 0 ? {} : { appId }),
    ...(appSecret.length === 0 ? {} : { appSecret }),
    ...(verificationToken.length === 0 ? {} : { verificationToken }),
    ...(signingSecret.length === 0 ? {} : { signingSecret }),
  };
}

/** Keeps non-secret form fields (appId, base URL) but wipes every write-only secret. */
export function clearBotConnectorSecretFields(
  fields: BotConnectorCredentialFields,
): BotConnectorCredentialFields {
  return {
    ...fields,
    botToken: "",
    appSecret: "",
    verificationToken: "",
    signingSecret: "",
  };
}

export function larkWebhookPath(accountId: string): string {
  const trimmed = accountId.trim();
  if (trimmed.length === 0) return "";
  return `/bot-connectors/lark/webhook/${encodeURIComponent(trimmed)}`;
}

export function larkWebhookUrl(accountId: string, origin: string): string {
  const path = larkWebhookPath(accountId);
  if (path.length === 0) return "";
  const base = origin.trim().replace(/\/+$/, "");
  return base.length === 0 ? path : `${base}${path}`;
}

export function ConnectorsPanel({
  controller,
  botId,
}: {
  readonly controller: BotsControllerState;
  readonly botId: BotId;
}) {
  const gt = useGT();
  const { copyToClipboard, isCopied: webhookCopied } = useCopyToClipboard({ timeout: 2000 });
  const [platform, setPlatform] = useState<BotConnectorPlatform>("telegram");
  const [accountId, setAccountId] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [pairingCode, setPairingCode] = useState("");
  const [allowedSenderIds, setAllowedSenderIds] = useState("");
  const [credentials, setCredentials] = useState<BotConnectorCredentialFields>(
    EMPTY_BOT_CONNECTOR_CREDENTIAL_FIELDS,
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [appIdMissing, setAppIdMissing] = useState(false);
  const [appSecretMissing, setAppSecretMissing] = useState(false);
  const [verificationMissing, setVerificationMissing] = useState(false);
  const connectorScopeKey = `${botId}:${controller.environmentId ?? ""}`;
  const [syncedConnectorScopeKey, setSyncedConnectorScopeKey] = useState(connectorScopeKey);

  if (connectorScopeKey !== syncedConnectorScopeKey) {
    setSyncedConnectorScopeKey(connectorScopeKey);
    setAccountId("");
    setDisplayName("");
    setPairingCode("");
    setAllowedSenderIds("");
    setCredentials(EMPTY_BOT_CONNECTOR_CREDENTIAL_FIELDS);
    setError(null);
    setAppIdMissing(false);
    setAppSecretMissing(false);
    setVerificationMissing(false);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads persisted connector accounts from the environment RPC when the panel mounts
  useEffect(() => {
    void useBotsStore.getState().loadConnectors(botId);
  }, [botId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears write-only secrets from memory when the connector panel unmounts
  useEffect(() => {
    return () => setCredentials(EMPTY_BOT_CONNECTOR_CREDENTIAL_FIELDS);
  }, []);

  const updateCredential = (key: keyof BotConnectorCredentialFields, value: string) => {
    setCredentials((current) => ({ ...current, [key]: value }));
    const filled = value.trim().length > 0;
    if (key === "appId" && filled) setAppIdMissing(false);
    if (key === "appSecret" && filled) setAppSecretMissing(false);
    if (key === "verificationToken" && filled) setVerificationMissing(false);
  };

  const clearSecretFields = () => {
    setCredentials((current) => clearBotConnectorSecretFields(current));
  };

  const resetForm = () => {
    setAccountId("");
    setDisplayName("");
    setPairingCode("");
    setAllowedSenderIds("");
    setCredentials(EMPTY_BOT_CONNECTOR_CREDENTIAL_FIELDS);
    setError(null);
    setAppIdMissing(false);
    setAppSecretMissing(false);
    setVerificationMissing(false);
  };

  const connect = async () => {
    const nextAccountId = accountId.trim();
    if (busy !== null) return;
    if (nextAccountId.length === 0) {
      setError(gt`Account ID is required.`);
      return;
    }
    if (platform === "lark") {
      const missingAppId = credentials.appId.trim().length === 0;
      const missingAppSecret = credentials.appSecret.trim().length === 0;
      const missingVerification = credentials.verificationToken.trim().length === 0;
      if (missingAppId || missingAppSecret || missingVerification) {
        setAppIdMissing(missingAppId);
        setAppSecretMissing(missingAppSecret);
        setVerificationMissing(missingVerification);
        setError(gt`App ID, App secret and verification token are required for Lark.`);
        return;
      }
    }
    setAppIdMissing(false);
    setAppSecretMissing(false);
    setVerificationMissing(false);
    const senderIds = allowedSenderIds
      .split(",")
      .map((value) => value.trim())
      .filter((value) => value.length > 0);
    const nextCredentials = buildBotConnectorCredentials(platform, credentials);
    setBusy("connect");
    setError(null);
    await useBotsStore
      .getState()
      .connectConnector(botId, {
        platform,
        accountId: nextAccountId,
        ...(displayName.trim().length === 0 ? {} : { displayName: displayName.trim() }),
        ...(pairingCode.trim().length === 0 ? {} : { pairingCode: pairingCode.trim() }),
        ...(senderIds.length === 0 ? {} : { allowedSenderIds: senderIds }),
        ...(nextCredentials === undefined ? {} : { credentials: nextCredentials }),
      })
      .then((result) => {
        if (!result.ok) {
          // Keep every field so a typo can be fixed without retyping the secrets.
          setError(result.error.message);
          return;
        }
        resetForm();
      })
      .finally(() => {
        setBusy(null);
      });
  };

  const webhookOrigin = typeof window === "undefined" ? "" : window.location.origin;
  const larkWebhook = platform === "lark" ? larkWebhookUrl(accountId, webhookOrigin) : "";

  const disconnect = async (account: BotConnectorAccountView) => {
    if (busy !== null) return;
    const confirmed = await confirmAction(
      gt`Disconnect ${{ account: account.displayName || account.externalAccountId }}? This stops messages from this account.`,
    );
    if (!confirmed) return;
    setBusy(`disconnect:${account.accountId}`);
    setError(null);
    const result = await useBotsStore
      .getState()
      .disconnectConnector(account.platform, account.accountId);
    if (!result.ok) setError(result.error.message);
    setBusy(null);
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
        <Alert variant="error" size="compact" data-testid="bot-connector-error">
          <CircleAlertIcon />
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
                  {connectorPlatformLabel(gt, account.platform)}
                </span>
              </div>
              <Badge size="sm" variant={connectorStatusVariant(account.status)}>
                {botConnectorStatusLabel(account.status)}
              </Badge>
              {account.status === "paired" || account.status === "configured" ? (
                <Button
                  type="button"
                  size="micro"
                  variant="outline"
                  disabled={busy !== null}
                  onClick={() => void disconnect(account)}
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
            if (value !== "telegram" && value !== "lark") return;
            if (value !== platform) {
              clearSecretFields();
              setAppIdMissing(false);
              setAppSecretMissing(false);
              setVerificationMissing(false);
            }
            setPlatform(value);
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
        <div className="flex flex-col gap-1">
          <Label htmlFor="bot-connector-account-id">{gt`Account ID`}</Label>
          <Input
            id="bot-connector-account-id"
            size="compact"
            value={accountId}
            disabled={busy !== null}
            onChange={(event) => setAccountId(event.currentTarget.value)}
            placeholder="my-lark-bot"
            aria-label={gt`Connector account ID`}
            data-testid="bot-connector-account-id"
          />
          <p className="text-muted-foreground text-2xs">
            {gt`Short label used in the webhook URL path.`}
          </p>
        </div>

        {platform === "telegram" ? (
          <div className="flex flex-col gap-1">
            <Label htmlFor="bot-connector-token">{gt`Bot token`}</Label>
            <Input
              id="bot-connector-token"
              size="compact"
              type="password"
              autoComplete="off"
              value={credentials.botToken}
              disabled={busy !== null}
              onChange={(event) => updateCredential("botToken", event.currentTarget.value)}
              placeholder={gt`Paste bot token`}
              data-testid="bot-connector-token"
            />
            <p className="text-muted-foreground text-2xs">
              {gt`Create a bot with @BotFather and paste its token here.`}
            </p>
          </div>
        ) : (
          <>
            <div className="flex flex-col gap-1">
              <Label htmlFor="bot-connector-lark-app-id">
                {gt`App ID`}
                <span aria-hidden className="text-destructive">
                  *
                </span>
              </Label>
              <Input
                id="bot-connector-lark-app-id"
                size="compact"
                required
                aria-required="true"
                aria-invalid={appIdMissing || undefined}
                value={credentials.appId}
                disabled={busy !== null}
                onChange={(event) => updateCredential("appId", event.currentTarget.value)}
                placeholder={gt`App ID`}
                data-testid="bot-connector-lark-app-id"
              />
              {appIdMissing ? (
                <p
                  role="alert"
                  className="text-destructive text-2xs"
                  data-testid="bot-connector-lark-app-id-error"
                >
                  {gt`App ID is required for Lark.`}
                </p>
              ) : null}
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="bot-connector-lark-app-secret">
                {gt`App secret`}
                <span aria-hidden className="text-destructive">
                  *
                </span>
              </Label>
              <Input
                id="bot-connector-lark-app-secret"
                size="compact"
                type="password"
                autoComplete="off"
                required
                aria-required="true"
                aria-invalid={appSecretMissing || undefined}
                value={credentials.appSecret}
                disabled={busy !== null}
                onChange={(event) => updateCredential("appSecret", event.currentTarget.value)}
                placeholder={gt`App secret`}
                data-testid="bot-connector-lark-app-secret"
              />
              {appSecretMissing ? (
                <p
                  role="alert"
                  className="text-destructive text-2xs"
                  data-testid="bot-connector-lark-app-secret-error"
                >
                  {gt`App secret is required for Lark.`}
                </p>
              ) : null}
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="bot-connector-lark-verification">
                {gt`Verification token`}
                <span aria-hidden className="text-destructive">
                  *
                </span>
              </Label>
              <Input
                id="bot-connector-lark-verification"
                size="compact"
                type="password"
                autoComplete="off"
                required
                aria-required="true"
                aria-invalid={verificationMissing || undefined}
                value={credentials.verificationToken}
                disabled={busy !== null}
                onChange={(event) =>
                  updateCredential("verificationToken", event.currentTarget.value)
                }
                placeholder={gt`Verification token`}
                data-testid="bot-connector-lark-verification"
              />
              {verificationMissing ? (
                <p
                  role="alert"
                  className="text-destructive text-2xs"
                  data-testid="bot-connector-lark-verification-error"
                >
                  {gt`Verification token is required for Lark.`}
                </p>
              ) : null}
            </div>
          </>
        )}

        {platform === "lark" && larkWebhook.length > 0 ? (
          <div className="flex flex-col gap-1" data-testid="bot-connector-lark-webhook">
            <Label htmlFor="bot-connector-webhook-hint">{gt`Lark webhook URL`}</Label>
            <div className="flex min-w-0 items-center gap-1.5">
              <Input
                id="bot-connector-webhook-hint"
                size="compact"
                font="mono"
                readOnly
                value={larkWebhook}
                aria-label={gt`Lark webhook URL`}
                data-testid="bot-connector-webhook-hint"
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy !== null}
                data-testid="bot-connector-copy-webhook"
                onClick={() => copyToClipboard(larkWebhook, undefined)}
              >
                {webhookCopied ? <CheckIcon /> : <CopyIcon />}
                {webhookCopied ? gt`Copied` : gt`Copy`}
              </Button>
            </div>
          </div>
        ) : null}

        <details
          className="group rounded-lg border border-border/70 px-2.5 py-1.5 text-xs"
          data-testid="bot-connector-advanced"
        >
          <summary className="flex cursor-pointer list-none items-center gap-1.5 text-muted-foreground [&::-webkit-details-marker]:hidden">
            <span className="min-w-0 flex-1">{gt`Advanced`}</span>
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
                onChange={(event) => setDisplayName(event.currentTarget.value)}
                placeholder={gt`Display name (optional)`}
                aria-label={gt`Connector display name`}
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
                onChange={(event) => setPairingCode(event.currentTarget.value)}
                placeholder={gt`Pairing code (optional)`}
                aria-label={gt`Connector pairing code`}
                data-testid="bot-connector-pairing-code"
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="bot-connector-allowed-senders">{gt`Allowed sender IDs`}</Label>
              <Input
                id="bot-connector-allowed-senders"
                size="compact"
                value={allowedSenderIds}
                disabled={busy !== null}
                onChange={(event) => setAllowedSenderIds(event.currentTarget.value)}
                placeholder={gt`Allowed sender IDs (comma separated)`}
                aria-label={gt`Connector allowed sender IDs`}
                data-testid="bot-connector-allowed-senders"
              />
            </div>
            {platform === "telegram" ? (
              <div className="flex flex-col gap-1">
                <Label htmlFor="bot-connector-api-base">{gt`API base URL`}</Label>
                <Input
                  id="bot-connector-api-base"
                  size="compact"
                  value={credentials.apiBaseUrl}
                  disabled={busy !== null}
                  onChange={(event) => updateCredential("apiBaseUrl", event.currentTarget.value)}
                  placeholder={gt`Optional API base URL`}
                  data-testid="bot-connector-api-base"
                />
              </div>
            ) : (
              <div className="flex flex-col gap-1">
                <Label htmlFor="bot-connector-lark-signing">{gt`Signing secret`}</Label>
                <Input
                  id="bot-connector-lark-signing"
                  size="compact"
                  type="password"
                  autoComplete="off"
                  value={credentials.signingSecret}
                  disabled={busy !== null}
                  onChange={(event) => updateCredential("signingSecret", event.currentTarget.value)}
                  placeholder={gt`Signing secret (optional)`}
                  data-testid="bot-connector-lark-signing"
                />
              </div>
            )}
          </div>
        </details>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            disabled={busy !== null || accountId.trim().length === 0}
            data-testid="bot-connector-submit"
            onClick={() => void connect()}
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
            onClick={resetForm}
          >
            {gt`Reset`}
          </Button>
        </div>
      </div>
    </section>
  );
}

function groupReplyModeLabel(
  gt: ReturnType<typeof useGT>,
  group: BotGroupView,
  bots: ReadonlyArray<BotSummary>,
): string {
  const replyMode = group.replyMode;
  switch (replyMode.kind) {
    case "mentions":
      return gt`Mentions only`;
    case "all":
      return gt`Everyone`;
    case "bot": {
      const bot = bots.find((candidate) => candidate.id === replyMode.botId);
      return bot ? gt`Only ${bot.name}` : gt`One Bot`;
    }
  }
}

function groupMessageSenderLabel(
  gt: ReturnType<typeof useGT>,
  message: BotsControllerState["groupMessages"][number],
  bots: ReadonlyArray<BotSummary>,
): string {
  if (message.senderKind === "user") return gt`You`;
  const bot = message.senderBotId
    ? bots.find((candidate) => candidate.id === message.senderBotId)
    : undefined;
  return bot?.name ?? gt`Bot`;
}

export function GroupsPanel({ controller }: { readonly controller: BotsControllerState }) {
  const gt = useGT();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [memberBotIds, setMemberBotIds] = useState<ReadonlyArray<string>>([]);
  const [threadTitle, setThreadTitle] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads persisted Bot groups from the environment RPC when the panel mounts
  useEffect(() => {
    void useBotsStore.getState().loadGroups();
  }, []);

  const selectedGroupId = controller.selectedGroupId;
  const selectedGroup =
    selectedGroupId === null
      ? null
      : (controller.groups.find((group) => group.id === selectedGroupId) ?? null);
  const selectedThreadId = controller.selectedGroupThreadId;
  const groupThreads = controller.groupThreads.filter(
    (thread) => selectedGroupId !== null && thread.groupId === selectedGroupId,
  );
  const draftScope =
    controller.environmentId === null || selectedGroup === null || selectedThreadId === null
      ? null
      : {
          environmentId: controller.environmentId,
          groupId: selectedGroup.id,
          threadId: selectedThreadId,
        };
  const messageText = useSyncExternalStore(
    botGroupDrafts.subscribe,
    () => botGroupDrafts.get(draftScope),
    () => "",
  );
  const setMessageText = (text: string) => {
    if (draftScope !== null) botGroupDrafts.set(draftScope, text);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls newer messages for the selected group thread while it stays open
  useEffect(() => {
    if (selectedGroupId === null || selectedThreadId === null) return;
    const timer = window.setInterval(() => {
      void useBotsStore.getState().pollGroupMessages();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [selectedGroupId, selectedThreadId]);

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
      .then(async (result) => {
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        setName("");
        setDescription("");
        setMemberBotIds([]);
        await useBotsStore.getState().selectGroup(result.value.id);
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
      .then(async (result) => {
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        setThreadTitle("");
        await useBotsStore.getState().selectGroupThread(selectedGroup.id, result.value.id);
      })
      .finally(() => setBusy(null));
  };

  const sendMessage = () => {
    if (selectedGroup === null || selectedThreadId === null || draftScope === null || busy !== null)
      return;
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
        // The room that was sent from, even if another room opened while the send was in flight.
        botGroupDrafts.clear(draftScope);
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

  const messages = controller.groupMessages;
  const loadOlder = () => {
    if (busy !== null) return;
    setBusy("older");
    void useBotsStore
      .getState()
      .loadOlderGroupMessages()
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
                data-testid={`bot-group-${group.id}`}
                onClick={() => void useBotsStore.getState().selectGroup(group.id)}
                className={cn(
                  "flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-xs",
                  selectedGroupId === group.id
                    ? "border-foreground/25 bg-foreground/[0.05]"
                    : "border-border/80 hover:bg-accent/40",
                )}
              >
                <span className="min-w-0 flex-1 truncate font-medium">{group.name}</span>
                <Badge size="sm" variant="outline">
                  {groupReplyModeLabel(gt, group, controller.shell.bots)}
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
                  onClick={() =>
                    void useBotsStore.getState().selectGroupThread(selectedGroup.id, thread.id)
                  }
                >
                  {thread.title}
                </Button>
              ))}
            </div>
          ) : (
            <p className="text-muted-foreground text-xs">{gt`No threads yet.`}</p>
          )}
          {controller.groupThreadsNextCursor !== null &&
          controller.groupThreadsGroupId === selectedGroup.id ? (
            <div>
              <Button
                type="button"
                size="micro"
                variant="ghost-muted"
                disabled={busy !== null}
                data-testid="bot-group-load-more-threads"
                onClick={() => {
                  const cursor = controller.groupThreadsNextCursor;
                  if (cursor === null) return;
                  void useBotsStore
                    .getState()
                    .loadGroupThreads(selectedGroup.id, { cursor, append: true });
                }}
              >
                {gt`Load more threads`}
              </Button>
            </div>
          ) : null}

          {selectedThreadId !== null ? (
            <div className="flex flex-col gap-2">
              {controller.groupMessagesHasMoreOlder && messages.length > 0 ? (
                <div>
                  <Button
                    type="button"
                    size="micro"
                    variant="ghost-muted"
                    disabled={busy !== null}
                    data-testid="bot-group-load-older-messages"
                    onClick={loadOlder}
                  >
                    {gt`Load older messages`}
                  </Button>
                </div>
              ) : null}
              <ul
                data-testid="bot-group-messages"
                className="flex flex-col gap-1.5 rounded-md border border-border/60 p-2"
              >
                {messages.length === 0 ? (
                  <li className="text-muted-foreground text-xs">{gt`No messages yet.`}</li>
                ) : (
                  messages.map((message) => (
                    <li
                      key={message.id}
                      data-testid={`bot-group-message-${message.id}`}
                      className="flex flex-col gap-0.5 text-xs"
                    >
                      <span className="font-medium text-foreground">
                        {groupMessageSenderLabel(gt, message, controller.shell.bots)}
                      </span>
                      <span className="whitespace-pre-wrap text-muted-foreground">
                        {message.text}
                      </span>
                    </li>
                  ))
                )}
              </ul>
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

          {controller.groupRunStop !== null &&
          controller.groupRunStop.groupId === selectedGroup.id ? (
            <p className="text-muted-foreground text-2xs">
              {gt`Stopped ${{ count: controller.groupRunStop.cancelledTurns }} active turns.`}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

export function BackupImportPanel({
  controller,
  botId,
  onReload,
}: {
  readonly controller: BotsControllerState;
  readonly botId: BotId;
  readonly onReload: () => Promise<void>;
}) {
  const gt = useGT();
  const [outputDir, setOutputDir] = useState("");
  const [backupDir, setBackupDir] = useState("");
  const [restoreConfirmed, setRestoreConfirmed] = useState(false);
  const [sourceDir, setSourceDir] = useState("");
  const [importBotId, setImportBotId] = useState<BotId | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = (key: string, action: () => Promise<void>) => {
    if (busy !== null) return;
    setBusy(key);
    setError(null);
    void action().finally(() => setBusy(null));
  };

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
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      await onReload();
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

  const importBotItems = controller.shell.bots.map((bot) => ({
    value: bot.id,
    label: bot.name,
  }));
  const selectedImportBotId = importBotId ?? botId;

  return (
    <div className="flex flex-col gap-4" data-testid="bot-backup-panel">
      {error !== null ? (
        <Alert variant="error" size="compact">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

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
          <p className="text-muted-foreground text-xs" data-testid="bot-backup-manifest">
            {gt`Backup created.`}
          </p>
        ) : null}
        {controller.backupVerification !== null ? (
          <p className="text-muted-foreground text-xs" data-testid="bot-backup-verification">
            {gt`Backup verified.`}
          </p>
        ) : null}
        <div className="flex flex-col gap-2 rounded-lg border border-border/80 bg-background/50 p-3">
          <h3 className="font-medium text-xs">{gt`Restore backup`}</h3>
          <p className="text-muted-foreground text-2xs" data-testid="bot-backup-restore-notice">
            {gt`Pauses background work, saves a rollback copy, and holds restored outbound actions for review before anything can send again.`}
          </p>
          <label className="flex cursor-pointer items-start gap-2 text-xs">
            <Checkbox
              checked={restoreConfirmed}
              onCheckedChange={(checked) => setRestoreConfirmed(checked)}
            />
            <span>{gt`I understand this replaces live Bot data with the verified backup.`}</span>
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
            <p className="text-muted-foreground text-xs" data-testid="bot-backup-restore-result">
              {gt`Backup restored.`}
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
            <ul className="flex flex-col gap-1">
              {controller.importPlan.items.slice(0, 12).map((item) => (
                <li key={item.id} className="truncate text-muted-foreground">
                  {item.kind}: {item.sourcePath}
                </li>
              ))}
            </ul>
            {controller.importPlan.excluded.slice(0, 6).map((item) => (
              <span key={item.path} className="truncate text-muted-foreground">
                {gt`Excluded`}: {item.path}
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
