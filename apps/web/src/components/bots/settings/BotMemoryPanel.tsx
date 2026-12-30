import type { BotHomeWriteIntentView } from "@t3tools/contracts/rpc";
import type { BotId, BotMemoryPath } from "@t3tools/contracts/botMcp";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import {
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
} from "@t3tools/client-runtime/bots";
import { useGT, useLocale, useMessages } from "gt-react";
import {
  ChevronDownIcon,
  CircleAlertIcon,
  HistoryIcon,
  RefreshCwIcon,
  Undo2Icon,
} from "lucide-react";
import { useEffect, useReducer, useState, type ReactNode } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { randomUUID } from "~/lib/utils";
import { useEnvironmentScope } from "~/state/session";
import { useBotDraftDiscard, useBotDraftRegistration } from "../botDraftGuard";
import {
  BotPanelList,
  BotPanelSection,
  BotSegmentedChoice,
  BotStatusDotText,
} from "../botPanelPrimitives";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../../ui/alert";
import { Button } from "../../ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "../../ui/empty";
import { Spinner } from "../../ui/spinner";
import { Textarea } from "../../ui/textarea";
import {
  createMemoryEditorState,
  reduceMemoryEditorState,
  resolveBotRpcInvoker,
  useBotsStore,
  type BotsControllerState,
} from "../useBotsController";

function confirmAction(message: string): Promise<boolean> {
  return Promise.resolve(requestConfirmDialog(message, { variant: "destructive" })).then(
    (answer) => answer === true,
  );
}

function formatBotTimestamp(iso: string, locale: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(
      date,
    );
  } catch {
    return iso;
  }
}

function PanelAlert({
  variant = "error",
  testId,
  children,
}: {
  readonly variant?: "error" | "warning" | "info";
  readonly testId?: string;
  readonly children: ReactNode;
}) {
  return (
    <Alert variant={variant} size="compact" data-testid={testId}>
      <CircleAlertIcon />
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

export type BotMemoryEditorStatus = "loading" | "needs_load" | "unsaved" | "pending_sync" | "saved";

export function botMemoryEditorStatus(input: {
  readonly loading: boolean;
  readonly baseRevision: number | null;
  readonly dirty: boolean;
  readonly pendingWriteForActiveFile: boolean;
}): BotMemoryEditorStatus {
  if (input.loading) return "loading";
  if (input.baseRevision === null) return "needs_load";
  if (input.dirty) return "unsaved";
  return input.pendingWriteForActiveFile ? "pending_sync" : "saved";
}

export function BotMemoryEditorStatusText({
  path,
  status,
}: {
  readonly path: BotMemoryPath;
  readonly status: BotMemoryEditorStatus;
}) {
  const gt = useGT();
  return (
    <span className="text-muted-foreground text-xs">
      {status === "loading"
        ? gt`Loading ${path}…`
        : status === "needs_load"
          ? gt`Load the file before saving.`
          : status === "unsaved"
            ? gt`Unsaved edits`
            : status === "pending_sync"
              ? gt`No unsaved edits · pending sync`
              : gt`Saved`}
    </span>
  );
}

export function BotMemoryPanel({
  controller,
  botId,
  environmentId,
}: {
  readonly controller: BotsControllerState;
  readonly botId: BotId;
  readonly environmentId: EnvironmentId | null;
}) {
  const gt = useGT();
  const locale = useLocale();
  const [memory, dispatch] = useReducer(
    reduceMemoryEditorState,
    "MEMORY.md" as BotMemoryPath,
    createMemoryEditorState,
  );
  const [reloadToken, setReloadToken] = useState(0);
  const [revisionError, setRevisionError] = useState<string | null>(null);
  const [topicPaths, setTopicPaths] = useState<ReadonlyArray<BotMemoryPath>>([]);
  const memoryPath = memory.path;

  useBotDraftRegistration({ environmentId, botId, kind: "memory", dirty: memory.dirty });
  useBotDraftDiscard(environmentId, botId, () => {
    dispatch({ type: "discard-edits" });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the selected memory file and revision history from the environment RPC
  useEffect(() => {
    if (environmentId === null) return;
    let cancelled = false;
    const attempt = reloadToken;
    const invoker = resolveBotRpcInvoker(environmentId);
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- discovers existing memory/*.md topic files for the file tabs
  useEffect(() => {
    if (environmentId === null) return;
    let cancelled = false;
    void resolveBotRpcInvoker(environmentId)
      .memoryRevisionsList(botId)
      .then((result) => {
        if (cancelled || !result.ok) return;
        const paths = new Set<BotMemoryPath>();
        for (const revision of result.value.revisions) {
          if (revision.path.startsWith("memory/")) paths.add(revision.path);
        }
        setTopicPaths([...paths].sort());
      });
    return () => {
      cancelled = true;
    };
  }, [botId, environmentId]);

  const reloadRevisions = async () => {
    if (environmentId === null) return;
    const result = await resolveBotRpcInvoker(environmentId).memoryRevisionsList(botId, memoryPath);
    if (result.ok) {
      dispatch({ type: "revisions-loaded", revisions: result.value.revisions });
      setRevisionError(null);
      return;
    }
    if (result.error.kind === "disabled") useBotsStore.getState().reportFailure(result.error);
    setRevisionError(result.error.message);
  };

  const saveMemory = async () => {
    if (environmentId === null || memory.baseRevision === null || memory.saving) return;
    const clientRequestId = memory.pendingClientRequestId ?? randomUUID();
    dispatch({ type: "save-started", clientRequestId });
    const result = await resolveBotRpcInvoker(environmentId).homeFileWrite(botId, {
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
    const result = await resolveBotRpcInvoker(environmentId).memoryRevisionUndo(botId, {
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
    if (memory.dirty) dispatch({ type: "discard-edits" });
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

  const paths: Array<{ readonly path: BotMemoryPath; readonly label: string }> = [
    { path: "SOUL.md" as BotMemoryPath, label: gt`SOUL.md` },
    { path: "MEMORY.md" as BotMemoryPath, label: gt`MEMORY.md` },
    { path: "memory/archive.md" as BotMemoryPath, label: gt`memory/archive.md` },
    ...topicPaths.map((path) => ({ path, label: path })),
  ];
  const pendingWriteForActiveFile = controller.homeWriteIntents.some(
    (intent) => intent.path === memory.path && intent.status === "pending",
  );
  const editorStatus = botMemoryEditorStatus({
    loading: memory.loading,
    baseRevision: memory.baseRevision,
    dirty: memory.dirty,
    pendingWriteForActiveFile,
  });

  return (
    <div className="flex flex-col gap-2" data-testid="bot-memory-panel">
      <BotPanelSection
        title={gt`Memory & SOUL`}
        showHeading={false}
        className="flex flex-col gap-3 px-2.5 pb-2"
      >
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <BotSegmentedChoice
            ariaLabel={gt`Memory files`}
            value={memory.path}
            disabled={memory.saving}
            onValueChange={(next) => {
              void selectPath(next);
            }}
            options={paths.map((item) => ({
              value: item.path,
              label: item.label,
              ariaLabel: item.label,
              dataTestId: `bot-memory-file-${item.label}`,
            }))}
          />
          {memory.dirty ? <BotStatusDotText tone="warning">{gt`Unsaved`}</BotStatusDotText> : null}
        </div>

        {memory.conflict !== null ? (
          <Alert variant="error" size="compact" data-testid="bot-memory-conflict">
            <CircleAlertIcon />
            <AlertTitle>{gt`This file changed elsewhere`}</AlertTitle>
            <AlertDescription>
              {gt`Your draft was kept and was not overwritten. Reload the latest version before saving.`}
              <span className="block text-2xs">{memory.conflict.message}</span>
            </AlertDescription>
            <AlertAction>
              <Button
                size="micro"
                variant="ghost-muted"
                disabled={memory.loading || memory.saving}
                onClick={() => void reloadFile()}
              >
                <RefreshCwIcon />
                {gt`Reload latest`}
              </Button>
            </AlertAction>
          </Alert>
        ) : null}

        {memory.error !== null ? <PanelAlert>{memory.error}</PanelAlert> : null}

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
          <BotMemoryEditorStatusText path={memory.path} status={editorStatus} />
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="ghost-muted"
              disabled={memory.loading || memory.saving}
              onClick={() => void reloadFile()}
            >
              <RefreshCwIcon />
              {gt`Reload`}
            </Button>
            <Button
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
      </BotPanelSection>

      <BotHomeWriteIntentsPanel
        controller={controller}
        botId={botId}
        environmentId={environmentId}
      />

      <BotPanelSection
        title={gt`Revision history`}
        actions={
          <>
            <BotStatusDotText tone="muted">{memory.revisions.length}</BotStatusDotText>
            <Button
              size="micro"
              variant="ghost-muted"
              disabled={memory.loading || memory.saving}
              onClick={() => void reloadRevisions()}
            >
              <RefreshCwIcon />
              {gt`Refresh`}
            </Button>
          </>
        }
        className="flex flex-col gap-2"
      >
        {revisionError !== null ? (
          <p className="px-2.5 text-destructive text-xs">{revisionError}</p>
        ) : null}
        {memory.revisions.length === 0 ? (
          memory.loading ? (
            <p className="px-2.5 text-muted-foreground text-sm">{gt`Loading revisions…`}</p>
          ) : (
            <Empty size="compact" className="min-h-0">
              <EmptyHeader>
                <EmptyTitle>{gt`No revisions`}</EmptyTitle>
              </EmptyHeader>
            </Empty>
          )
        ) : (
          <BotPanelList>
            {memory.revisions.toReversed().map((revision) => (
              <li
                key={`${revision.path}:${revision.revision}`}
                data-slot="settings-row"
                className="flex min-w-0 flex-wrap items-center gap-2 px-2.5 py-2 text-xs"
              >
                <BotStatusDotText tone={revision.kind === "undo" ? "warning" : "muted"}>
                  {revision.kind === "undo" ? gt`Restored` : gt`Saved`}
                </BotStatusDotText>
                <span className="font-medium tabular-nums">
                  {gt`Revision ${{ revision: revision.revision }}`}
                </span>
                <span className="min-w-0 flex-1 text-muted-foreground text-2xs">
                  {formatBotTimestamp(revision.createdAt, locale)}
                </span>
                <Button
                  size="micro"
                  variant="ghost-muted"
                  disabled={memory.loading || memory.saving}
                  data-testid={`bot-memory-revert-${revision.revision}`}
                  onClick={() => void restoreRevision(revision.revision)}
                >
                  <Undo2Icon />
                  {gt`Revert`}
                </Button>
              </li>
            ))}
          </BotPanelList>
        )}
      </BotPanelSection>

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

export function BotHomeWriteIntentsPanel({
  controller,
  botId,
  environmentId,
}: {
  readonly controller: BotsControllerState;
  readonly botId: BotId;
  readonly environmentId: EnvironmentId | null;
}) {
  const gt = useGT();
  const locale = useLocale();
  const resolve = useMessages();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const intents = controller.homeWriteIntents;
  const closedIntents = controller.closedHomeWriteIntents;
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyIntentId, setBusyIntentId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [closedLoading, setClosedLoading] = useState(false);
  const [closedError, setClosedError] = useState<string | null>(null);

  const load = async () => {
    if (environmentId === null) return;
    setLoading(true);
    setLoadError(null);
    const result = await useBotsStore.getState().loadHomeWriteIntents(botId);
    setLoading(false);
    if (result !== null) setLoadError(result.ok ? null : result.error.message);
  };

  const loadClosed = async () => {
    if (environmentId === null) return;
    setClosedLoading(true);
    setClosedError(null);
    const result = await useBotsStore.getState().loadClosedHomeWriteIntents(botId);
    setClosedLoading(false);
    if (result !== null) setClosedError(result.ok ? null : result.error.message);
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
        if (result !== null) setLoadError(result.ok ? null : result.error.message);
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

  const refreshFromHome = async (intent: BotHomeWriteIntentView) => {
    if (busyIntentId !== null || environmentId === null) return;
    setBusyIntentId(intent.intentId);
    setActionError(null);
    setActionNotice(null);
    const result = await resolveBotRpcInvoker(environmentId).homeFileRead(botId, intent.path);
    setBusyIntentId(null);
    if (!result.ok) {
      setActionError(result.error.message);
      return;
    }
    setActionNotice(
      gt`Home is at revision ${{ revision: result.value.revision }}. Review the draft and write a new change from the editor instead of resending this stale intent.`,
    );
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
      setActionError(result.error.message);
      return;
    }
    setActionNotice(botHomeWriteIntentAbandonNotice(result.value.intent, resolve));
  };

  const loadErrorNotice =
    loadError === null ? null : (
      <PanelAlert testId="bot-home-write-intents-load-error">{loadError}</PanelAlert>
    );
  const actionNotices = (
    <>
      {actionError !== null ? (
        <PanelAlert testId="bot-home-write-intent-action-error">{actionError}</PanelAlert>
      ) : null}
      {actionNotice !== null ? (
        <PanelAlert variant="info" testId="bot-home-write-intent-action-notice">
          {actionNotice}
        </PanelAlert>
      ) : null}
    </>
  );
  const errorNotices = (
    <>
      {loadErrorNotice}
      {actionNotices}
    </>
  );
  const closedHistory = (
    <details
      data-testid="bot-home-write-intents-closed"
      className="group px-2.5 text-xs"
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
        <p className="text-muted-foreground text-2xs">{gt`Read-only history`}</p>
        {closedError !== null ? (
          <PanelAlert testId="bot-home-write-intents-closed-error">{closedError}</PanelAlert>
        ) : null}
        {closedLoading ? (
          <p className="text-muted-foreground text-2xs">{gt`Loading closed Home writes…`}</p>
        ) : closedIntents.length === 0 ? (
          <p
            className="text-muted-foreground text-2xs"
            data-testid="bot-home-write-intents-closed-empty"
          >
            {gt`No closed Home writes.`}
          </p>
        ) : (
          <BotPanelList>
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
                  data-slot="settings-row"
                  className="flex flex-col gap-2 px-2 py-2 text-xs"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <BotStatusDotText tone="muted" className="font-mono">
                      {intent.path}
                    </BotStatusDotText>
                    <BotStatusDotText
                      tone={intent.status === "committed" ? "success" : "warning"}
                      dot
                    >
                      {botHomeWriteIntentStatusLabel(intent.status, resolve)}
                    </BotStatusDotText>
                    <span className="text-muted-foreground text-2xs">
                      {botHomeWriteIntentSourceLabel(intent.source, resolve)}
                    </span>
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
                    <p
                      className="text-warning-foreground text-2xs"
                      data-testid={`bot-home-write-intent-closed-unverified-${intent.intentId}`}
                    >
                      {unverified}
                    </p>
                  ) : null}
                  <p className="text-muted-foreground text-2xs">
                    {gt`Updated: ${{ time: formatBotTimestamp(intent.updatedAt, locale) }}`}
                  </p>
                </li>
              );
            })}
          </BotPanelList>
        )}
      </div>
    </details>
  );
  if (intents.length === 0) {
    return (
      <>
        {loadErrorNotice}
        <details className="group px-2.5 text-xs" data-testid="bot-home-write-intents">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 py-1.5 text-muted-foreground [&::-webkit-details-marker]:hidden">
            <span className="font-medium text-2xs">
              {gt`Pending Home writes`} · {intents.length}
            </span>
            <span className="min-w-0 flex-1" />
            {loading ? <Spinner size="xs" /> : null}
            <ChevronDownIcon
              aria-hidden
              className="size-3.5 shrink-0 transition-transform group-open:rotate-180"
            />
          </summary>
          <div className="mt-1 flex flex-col gap-2">
            {actionNotices}
            <div className="flex items-center justify-between gap-2">
              <p
                className="text-muted-foreground text-2xs"
                data-testid="bot-home-write-intents-empty"
              >
                {loading ? gt`Loading pending Home writes…` : gt`No pending Home writes.`}
              </p>
              <Button
                size="micro"
                variant="ghost-muted"
                disabled={loading || busyIntentId !== null}
                onClick={() => void load()}
              >
                <RefreshCwIcon />
                {gt`Refresh`}
              </Button>
            </div>
            {closedHistory}
          </div>
        </details>
      </>
    );
  }
  return (
    <BotPanelSection
      data-testid="bot-home-write-intents"
      title={gt`Pending Home writes`}
      actions={
        <>
          <BotStatusDotText tone="warning">{intents.length}</BotStatusDotText>
          <Button
            size="micro"
            variant="ghost-muted"
            disabled={loading || busyIntentId !== null}
            onClick={() => void load()}
          >
            <RefreshCwIcon />
            {gt`Refresh`}
          </Button>
        </>
      }
      className="flex flex-col gap-2"
    >
      {errorNotices}
      <BotPanelList>
        {intents.map((intent) => {
          const lastError = botHomeWriteIntentLastErrorBody(intent.lastError);
          const unverified = botHomeWriteIntentUnverifiedCommitNotice(intent.lastError, resolve);
          const busy = busyIntentId === intent.intentId;
          return (
            <li
              key={intent.intentId}
              data-testid={`bot-home-write-intent-${intent.intentId}`}
              data-slot="settings-row"
              className="flex flex-col gap-2 px-2.5 py-2 text-xs"
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <BotStatusDotText tone="muted" className="font-mono">
                  {intent.path}
                </BotStatusDotText>
                <BotStatusDotText
                  tone={intent.status === "conflict" ? "destructive" : "warning"}
                  dot
                >
                  {botHomeWriteIntentStatusLabel(intent.status, resolve)}
                </BotStatusDotText>
                <span className="text-muted-foreground text-2xs">
                  {botHomeWriteIntentSourceLabel(intent.source, resolve)}
                </span>
                <span className="text-muted-foreground text-2xs">
                  {gt`Attempts: ${{ count: String(intent.attemptCount) }}`}
                </span>
              </div>
              <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/40 p-2 font-mono text-2xs">
                {intent.content}
              </pre>
              {intent.status === "conflict" ? (
                <p
                  className="text-warning-foreground text-2xs"
                  data-testid={`bot-home-write-intent-conflict-${intent.intentId}`}
                >
                  {botHomeWriteIntentConflictReasonBody(intent.conflictReason, resolve)}
                </p>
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
                <p
                  className="text-warning-foreground text-2xs"
                  data-testid={`bot-home-write-intent-unverified-${intent.intentId}`}
                >
                  {unverified}
                </p>
              ) : null}
              {canOperate ? (
                <div className="flex flex-col gap-1.5">
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="ghost-muted"
                      data-testid={`bot-home-write-intent-retry-${intent.intentId}`}
                      disabled={busyIntentId !== null || intent.status !== "pending"}
                      onClick={() => void retryIntent(intent)}
                    >
                      {busy ? <Spinner size="xs" /> : <RefreshCwIcon />}
                      {botHomeWriteIntentRetryLabel(resolve)}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost-muted"
                      data-testid={`bot-home-write-intent-refresh-${intent.intentId}`}
                      disabled={busyIntentId !== null}
                      onClick={() => void refreshFromHome(intent)}
                    >
                      {busy ? <Spinner size="xs" /> : <RefreshCwIcon />}
                      {gt`Refresh from Home`}
                    </Button>
                    <Button
                      size="sm"
                      data-testid={`bot-home-write-intent-abandon-${intent.intentId}`}
                      disabled={busyIntentId !== null}
                      variant="ghost-destructive"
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
      </BotPanelList>
      {closedHistory}
    </BotPanelSection>
  );
}

export const MemoryPanel = BotMemoryPanel;
