import type {
  BotActionTraceView,
  BotHomeWriteIntentView,
  BotUndeliveredResultView,
} from "@t3tools/contracts/rpc";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import {
  botActionStatusLabel,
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
  botUndeliveredDeliveryLabel,
  botUndeliveredResultBody,
  botUndeliveredResultStateLabel,
} from "@t3tools/client-runtime/bots";
import { useGT, useLocale, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../../components/ui/AppText";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListInputRow } from "../../../components/ui/ListInputRow";
import { ListRow } from "../../../components/ui/ListRow";
import { ListSection } from "../../../components/ui/ListSection";
import { SegmentedControl } from "../../../components/ui/SegmentedControl";
import * as Dialog from "../../../components/ui/Dialog";
import { useEnvironmentScope } from "../../../state/session";
import { BOT_MEMORY_FILES, botActionTraceChain, type BotMemoryFileName } from "../botLogic";
import type { MobileBotHomeReturn, MobileBotMemoryReturn } from "../useMobileBots";
import { BotNotice, errorMessage, formatMoment } from "./botSectionPrimitives";

function memoryRevisionKindLabel(kind: "write" | "undo", gt: ReturnType<typeof useGT>): string {
  return kind === "undo" ? gt`Undo` : gt`Saved`;
}

function formatRevisionTime(iso: string, locale: string): string {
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

export function MemoryCard(props: {
  readonly path: BotMemoryFileName;
  readonly onPathChange: (path: BotMemoryFileName) => void;
  readonly memory: MobileBotMemoryReturn;
}) {
  const gt = useGT();
  const locale = useLocale();
  const { memory } = props;
  const conflict = memory.conflict;
  const dirty = memory.draft !== (memory.file?.content ?? "");
  const revisionLabel = dirty
    ? gt`Not saved`
    : memory.file === null || memory.file.revision === 0
      ? gt`Not written yet`
      : gt`Revision ${{ revision: String(memory.file.revision) }}`;
  return (
    <View className="gap-4">
      <SegmentedControl
        options={BOT_MEMORY_FILES.map((file) => ({ value: file, label: file }))}
        selected={props.path}
        onSelect={props.onPathChange}
      />
      {memory.error !== null ? <BotNotice tone="danger" message={memory.error} /> : null}
      {conflict !== null ? (
        <ListSection
          separated
          footer={gt`This file changed on another device. Your draft is kept; reload to see the latest file.`}
        >
          <Text className="px-4 py-3 text-sm font-t3-medium text-danger-foreground">
            {gt`Version conflict`}
          </Text>
          <ListActionRow icon="arrow.clockwise" label={gt`Reload file`} onPress={memory.refresh} />
        </ListSection>
      ) : null}
      <ListSection
        title={props.path}
        trailing={<Text className="px-1 text-xs text-foreground-muted">{revisionLabel}</Text>}
        separated
        footer={gt`Saving creates a new revision; restoring an old revision asks first.`}
      >
        {memory.loading && memory.file === null ? (
          <View className="items-center py-6">
            <AppActivityIndicator colorClassName="accent-icon-muted" />
          </View>
        ) : (
          <>
            <ListInputRow
              accessibilityLabel={gt`${{ path: props.path }} content`}
              placeholder=""
              multiline
              value={memory.draft}
              disabled={memory.saving}
              onChangeText={memory.setDraft}
            />
            <ListActionRow
              icon="arrow.clockwise"
              label={gt`Reload`}
              disabled={memory.saving}
              onPress={memory.refresh}
            />
            <ListActionRow
              icon="checkmark"
              label={memory.saving ? gt`Saving…` : gt`Save ${{ path: props.path }}`}
              loading={memory.saving}
              disabled={memory.saving || memory.loading}
              onPress={() => void memory.save(memory.draft)}
            />
          </>
        )}
      </ListSection>
      <ListSection title={gt`Revision history`} separated>
        {memory.revisions.length === 0 ? (
          <Text className="px-4 py-3 text-sm text-foreground-muted">
            {gt`No saved revisions for this file yet.`}
          </Text>
        ) : (
          memory.revisions.map((revision) => (
            <View key={revision.revision} className="flex-row items-center bg-grouped-card pr-1">
              <View className="min-w-0 flex-1 px-4 py-3">
                <Text className="text-sm font-t3-medium text-foreground">
                  {gt`v${{ revision: String(revision.revision) }} · ${{ kind: memoryRevisionKindLabel(revision.kind, gt) }}`}
                </Text>
                <Text className="text-xs text-foreground-muted">
                  {formatRevisionTime(revision.createdAt, locale)}
                  {revision.revertedFromRevision === null
                    ? ""
                    : ` · ${gt`Reverted v${{ revision: String(revision.revertedFromRevision) }}`}`}
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Restore revision ${{ revision: String(revision.revision) }}`}
                disabled={memory.undoingRevision !== null}
                onPress={() => void memory.undo(revision.revision)}
                className="min-h-11 items-center justify-center px-3 active:opacity-70"
              >
                <Text className="text-xs font-t3-medium text-foreground-muted">
                  {memory.undoingRevision === revision.revision ? gt`Restoring…` : gt`Restore`}
                </Text>
              </Pressable>
            </View>
          ))
        )}
      </ListSection>
    </View>
  );
}

export function HomeWriteIntentsCard(props: {
  readonly intents: ReadonlyArray<BotHomeWriteIntentView>;
  readonly closedIntents: ReadonlyArray<BotHomeWriteIntentView>;
  readonly localEnvironmentId: EnvironmentId | null;
  readonly onRetry: MobileBotHomeReturn["retryHomeWriteIntent"];
  readonly onAbandon: MobileBotHomeReturn["abandonHomeWriteIntent"];
  readonly onLoadClosed: MobileBotHomeReturn["loadClosedHomeWriteIntents"];
  readonly onRefresh: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const resolve = useMessages();
  const canOperate = useEnvironmentScope(props.localEnvironmentId, AuthOrchestrationOperateScope);
  const [open, setOpen] = useState(false);
  const [busyIntentId, setBusyIntentId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [closedOpen, setClosedOpen] = useState(false);
  const [closedLoading, setClosedLoading] = useState(false);
  const [closedError, setClosedError] = useState<string | null>(null);

  const loadClosed = async () => {
    setClosedLoading(true);
    setClosedError(null);
    const result = await props.onLoadClosed();
    setClosedLoading(false);
    if (result === null) return;
    if (!result.ok) setClosedError(result.error.message);
  };

  const retry = async (intent: BotHomeWriteIntentView) => {
    if (busyIntentId !== null) return;
    setBusyIntentId(intent.intentId);
    setActionError(null);
    setActionNotice(null);
    const result = await props.onRetry(intent.intentId);
    setBusyIntentId(null);
    if (result === null) return;
    if (!result.ok) {
      setActionError(result.error.message);
      return;
    }
    setActionNotice(botHomeWriteIntentRetryNotice(result.value.intent, resolve));
  };

  const runAbandon = async (intent: BotHomeWriteIntentView) => {
    if (busyIntentId !== null) return;
    setBusyIntentId(intent.intentId);
    setActionError(null);
    setActionNotice(null);
    const result = await props.onAbandon(intent.intentId);
    setBusyIntentId(null);
    if (result === null) return;
    if (!result.ok) {
      setActionError(result.error.message);
      return;
    }
    setActionNotice(botHomeWriteIntentAbandonNotice(result.value.intent, resolve));
  };

  const confirmAbandon = (intent: BotHomeWriteIntentView) => {
    if (busyIntentId !== null) return;
    Dialog.confirm({
      title: botHomeWriteIntentAbandonLabel(resolve),
      message: botHomeWriteIntentAbandonCopy(resolve),
      confirmText: botHomeWriteIntentAbandonLabel(resolve),
      destructive: true,
      onConfirm: () => {
        void runAbandon(intent);
      },
    });
  };

  return (
    <>
      {actionError !== null ? <BotNotice tone="danger" message={actionError} /> : null}
      {actionNotice !== null ? (
        <BotNotice message={actionNotice} onDismiss={() => setActionNotice(null)} />
      ) : null}
      <ListSection
        title={gt`Pending Home writes`}
        trailing={
          <Text className="px-1 text-xs text-foreground-muted">{String(props.intents.length)}</Text>
        }
        separated
      >
        <ListRow
          icon="archivebox"
          label={gt`Pending Home writes`}
          description={gt`Proposed by a tool or another machine; Home has not accepted them yet`}
          detail={open ? gt`Hide` : gt`Show`}
          onPress={() => setOpen((value) => !value)}
        />
        {open ? (
          <>
            <Text className="px-4 py-3 text-xs text-foreground-muted">
              {gt`Retrying reuses the same request id, so Home applies the change at most once.`}
            </Text>
            <ListActionRow
              icon="arrow.clockwise"
              label={gt`Refresh`}
              disabled={busyIntentId !== null}
              onPress={props.onRefresh}
            />
            {props.intents.length === 0 ? (
              <Text className="px-4 py-3 text-sm text-foreground-muted">
                {gt`No pending Home writes.`}
              </Text>
            ) : (
              props.intents.map((intent) => {
                const lastError = botHomeWriteIntentLastErrorBody(intent.lastError);
                const unverified = botHomeWriteIntentUnverifiedCommitNotice(
                  intent.lastError,
                  resolve,
                );
                const busy = busyIntentId === intent.intentId;
                return (
                  <View key={intent.intentId} className="gap-2 px-4 py-3">
                    <Text className="text-sm font-t3-medium text-foreground">
                      {intent.path} · {botHomeWriteIntentStatusLabel(intent.status, resolve)} ·{" "}
                      {botHomeWriteIntentSourceLabel(intent.source, resolve)}
                    </Text>
                    <Text selectable className="font-mono text-xs text-foreground">
                      {intent.content}
                    </Text>
                    <Text selectable className="text-xs text-foreground-muted">
                      {gt`Base version ${{ version: String(intent.baseVersion) }} · Attempts ${{ count: String(intent.attemptCount) }}`}
                    </Text>
                    <Text selectable className="text-xs text-foreground-muted">
                      {gt`Request id: ${{ id: intent.clientRequestId }}`}
                    </Text>
                    <Text selectable className="text-xs text-foreground-muted">
                      {gt`Execution environment: ${{ id: intent.executionEnvironmentId }}`}
                    </Text>
                    {intent.status === "conflict" ? (
                      <BotNotice
                        tone="danger"
                        title={gt`Home was not overwritten`}
                        message={botHomeWriteIntentConflictReasonBody(
                          intent.conflictReason,
                          resolve,
                        )}
                      />
                    ) : null}
                    {lastError !== null ? (
                      <Text selectable className="text-xs text-danger-foreground">
                        {lastError}
                      </Text>
                    ) : null}
                    {unverified !== null ? <BotNotice tone="danger" message={unverified} /> : null}
                    {canOperate ? (
                      <View className="flex-row items-center gap-3">
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={botHomeWriteIntentRetryLabel(resolve)}
                          disabled={busy || busyIntentId !== null || intent.status !== "pending"}
                          onPress={() => void retry(intent)}
                          className="min-h-11 justify-center active:opacity-70"
                        >
                          <Text className="text-sm font-t3-medium text-foreground">
                            {busyIntentId === intent.intentId
                              ? gt`Working…`
                              : botHomeWriteIntentRetryLabel(resolve)}
                          </Text>
                        </Pressable>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={botHomeWriteIntentAbandonLabel(resolve)}
                          disabled={busy || busyIntentId !== null}
                          onPress={() => confirmAbandon(intent)}
                          className="min-h-11 justify-center active:opacity-70"
                        >
                          <Text className="text-sm font-t3-medium text-danger-foreground">
                            {botHomeWriteIntentAbandonLabel(resolve)}
                          </Text>
                        </Pressable>
                      </View>
                    ) : (
                      <Text className="text-xs text-foreground-muted">
                        {gt`Retrying or abandoning a write needs permission to operate this environment.`}
                      </Text>
                    )}
                  </View>
                );
              })
            )}
            <ListRow
              icon="archivebox"
              label={gt`Recently closed`}
              description={gt`Read-only history of committed or stopped Home writes`}
              detail={closedOpen ? gt`Hide` : gt`Show`}
              onPress={() => {
                const next = !closedOpen;
                setClosedOpen(next);
                if (next) void loadClosed();
              }}
            />
            {closedOpen ? (
              <>
                {closedError !== null ? <BotNotice tone="danger" message={closedError} /> : null}
                {closedLoading && props.closedIntents.length === 0 ? (
                  <Text className="px-4 py-3 text-sm text-foreground-muted">
                    {gt`Loading closed Home writes…`}
                  </Text>
                ) : props.closedIntents.length === 0 ? (
                  <Text className="px-4 py-3 text-sm text-foreground-muted">
                    {gt`No closed Home writes.`}
                  </Text>
                ) : (
                  props.closedIntents.map((intent) => {
                    const lastError = botHomeWriteIntentLastErrorBody(intent.lastError);
                    const abandoned = botHomeWriteIntentAbandonReasonNotice(
                      intent.lastError,
                      resolve,
                    );
                    const unverified = botHomeWriteIntentUnverifiedCommitNotice(
                      intent.lastError,
                      resolve,
                    );
                    const committedRevision = botHomeWriteIntentCommittedRevisionLabel(
                      intent.committedRevision,
                      resolve,
                    );
                    return (
                      <View key={intent.intentId} className="gap-1 px-4 py-3">
                        <Text className="text-sm font-t3-medium text-foreground">
                          {intent.path} · {botHomeWriteIntentStatusLabel(intent.status, resolve)}
                        </Text>
                        {committedRevision !== null ? (
                          <Text selectable className="text-xs text-foreground">
                            {committedRevision}
                          </Text>
                        ) : null}
                        <Text selectable className="font-mono text-xs text-foreground">
                          {intent.content}
                        </Text>
                        {abandoned !== null ? (
                          <Text selectable className="text-xs text-foreground-muted">
                            {abandoned}
                          </Text>
                        ) : null}
                        {lastError !== null ? (
                          <Text selectable className="text-xs text-danger-foreground">
                            {lastError}
                          </Text>
                        ) : null}
                        {unverified !== null ? (
                          <BotNotice tone="danger" message={unverified} />
                        ) : null}
                        <Text selectable className="text-xs text-foreground-muted">
                          {gt`Updated: ${{ time: formatMoment(intent.updatedAt, locale) ?? intent.updatedAt }}`}
                        </Text>
                      </View>
                    );
                  })
                )}
              </>
            ) : null}
          </>
        ) : null}
      </ListSection>
    </>
  );
}

export function UndeliveredResultsCard(props: {
  readonly results: ReadonlyArray<BotUndeliveredResultView>;
}) {
  const gt = useGT();
  const locale = useLocale();
  return (
    <ListSection title={gt`Results that never arrived`} separated>
      {props.results.length === 0 ? (
        <Text className="px-4 py-3 text-sm text-foreground-muted">
          {gt`Every finished result reached its chat.`}
        </Text>
      ) : (
        props.results.map((result) => {
          const body = botUndeliveredResultBody(result);
          return (
            <View key={result.outcomeId} className="gap-1 px-4 py-3">
              <Text className="text-sm font-t3-medium text-foreground">
                {botUndeliveredDeliveryLabel(result.deliveryState)} ·{" "}
                {botUndeliveredResultStateLabel(result.resultState)}
              </Text>
              <Text selectable className="text-xs text-foreground-muted">
                {formatMoment(result.updatedAt, locale) ?? result.updatedAt}
              </Text>
              {body === null ? (
                <Text className="text-sm text-foreground-muted">
                  {gt`No result text was kept.`}
                </Text>
              ) : (
                <Text selectable className="text-sm text-foreground">
                  {body}
                </Text>
              )}
              {result.errorCode === null ? null : (
                <Text selectable className="text-xs text-foreground-muted">
                  {result.errorCode}
                </Text>
              )}
            </View>
          );
        })
      )}
    </ListSection>
  );
}

export function ActionsCard(props: {
  readonly actions: ReadonlyArray<BotActionTraceView>;
  readonly onRecheck: MobileBotHomeReturn["recheckAction"];
}) {
  const gt = useGT();
  const locale = useLocale();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const recheck = async (actionId: string) => {
    setBusy(actionId);
    setError(null);
    setNotice(null);
    const result = await props.onRecheck(actionId);
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setNotice(
      result.value.resolved
        ? gt`The action is settled.`
        : gt`The action is still unconfirmed; its target cannot prove what happened.`,
    );
  };

  return (
    <>
      {error !== null ? <BotNotice tone="danger" message={error} /> : null}
      {notice !== null ? <BotNotice message={notice} onDismiss={() => setNotice(null)} /> : null}
      <ListSection title={gt`Actions & recovery`} separated>
        {props.actions.length === 0 ? (
          <Text className="px-4 py-3 text-sm text-foreground-muted">
            {gt`No bot actions are recorded yet.`}
          </Text>
        ) : (
          props.actions.map((action) => (
            <View key={action.actionId} className="gap-1 px-4 py-3">
              <Text className="text-sm font-t3-medium text-foreground">
                {action.commandType} · {botActionStatusLabel(action.status)}
              </Text>
              <Text selectable className="text-xs text-foreground-muted">
                {botActionTraceChain(action)}
              </Text>
              <Text selectable className="text-xs text-foreground-muted">
                {gt`Attempt ${{ attempt: String(action.attemptNumber) }}`}
                {` · ${formatMoment(action.updatedAt, locale) ?? action.updatedAt}`}
              </Text>
              {action.lastError === null ? null : (
                <BotNotice tone="danger" message={action.lastError} />
              )}
              {action.status === "frozen_unknown" ? (
                <ListActionRow
                  icon="arrow.clockwise"
                  label={gt`Recheck`}
                  loading={busy === action.actionId}
                  disabled={busy !== null}
                  onPress={() => void recheck(action.actionId)}
                />
              ) : null}
            </View>
          ))
        )}
      </ListSection>
    </>
  );
}
