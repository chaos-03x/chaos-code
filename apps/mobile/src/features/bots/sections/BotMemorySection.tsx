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
import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { Button } from "../../../components/ui/Button";
import { Chip } from "../../../components/ui/Chip";
import * as Dialog from "../../../components/ui/Dialog";
import { Notice } from "../../../components/ui/Notice";
import { useEnvironmentScope } from "../../../state/session";
import { BOT_MEMORY_FILES, botActionTraceChain, type BotMemoryFileName } from "../botLogic";
import type { MobileBotHomeReturn, MobileBotMemoryReturn } from "../useMobileBots";
import { BotCard, errorMessage, formatMoment } from "./botSectionPrimitives";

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
  return (
    <BotCard
      title={gt`Memory & SOUL`}
      subtitle={gt`What this bot remembers and how it should behave`}
    >
      <View className="flex-row gap-2">
        {BOT_MEMORY_FILES.map((file) => (
          <Chip
            key={file}
            size="small"
            label={file}
            selected={props.path === file}
            onPress={() => props.onPathChange(file)}
          />
        ))}
      </View>
      {memory.error !== null ? <Notice tone="danger" message={memory.error} /> : null}
      {conflict !== null ? (
        <View className="gap-2 rounded-xl border border-danger-border bg-danger p-3">
          <Text className="text-sm font-t3-medium text-danger-foreground">
            {gt`Version conflict`}
          </Text>
          <Text className="text-xs text-danger-foreground">
            {gt`This file changed on another device. Your draft is kept; reload to see the latest file.`}
          </Text>
          <Button label={gt`Reload file`} tone="secondary" onPress={memory.refresh} />
        </View>
      ) : null}
      {memory.loading && memory.file === null ? (
        <View className="items-center py-4">
          <AppActivityIndicator colorClassName="accent-icon-muted" />
        </View>
      ) : (
        <>
          <AppTextInput
            accessibilityLabel={gt`${{ path: props.path }} content`}
            multiline
            textAlignVertical="top"
            value={memory.draft}
            onChangeText={memory.setDraft}
            className="min-h-40 font-mono text-sm"
          />
          <View className="flex-row flex-wrap items-center gap-2">
            <Button
              label={memory.saving ? gt`Saving…` : gt`Save ${{ path: props.path }}`}
              tone="primary"
              loading={memory.saving}
              disabled={memory.saving || memory.loading}
              onPress={() => void memory.save(memory.draft)}
            />
            <Button
              label={gt`Reload`}
              tone="secondary"
              disabled={memory.saving}
              onPress={memory.refresh}
            />
            <Text className="text-xs text-foreground-muted">
              {memory.file === null || memory.file.revision === 0
                ? gt`Not written yet`
                : gt`Revision ${{ revision: String(memory.file.revision) }}`}
            </Text>
          </View>
        </>
      )}
      <View className="gap-2">
        <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
          {gt`Revision history`}
        </Text>
        {memory.revisions.length === 0 ? (
          <Text className="text-sm text-foreground-muted">
            {gt`No saved revisions for this file yet.`}
          </Text>
        ) : (
          memory.revisions.map((revision) => (
            <View
              key={revision.revision}
              className="flex-row items-center gap-3 rounded-xl border border-border-subtle p-3"
            >
              <View className="min-w-0 flex-1 gap-0.5">
                <Text className="text-sm font-t3-medium text-foreground">
                  {gt`v${{ revision: String(revision.revision) }} · ${{ kind: memoryRevisionKindLabel(revision.kind, gt) }}`}
                </Text>
                <Text className="text-xs text-foreground-muted">
                  {formatRevisionTime(revision.createdAt, locale)}
                </Text>
                {revision.revertedFromRevision !== null ? (
                  <Text className="text-xs text-foreground-muted">
                    {gt`Reverted v${{ revision: String(revision.revertedFromRevision) }}`}
                  </Text>
                ) : null}
              </View>
              <Button
                label={gt`Undo`}
                tone="secondary"
                loading={memory.undoingRevision === revision.revision}
                disabled={memory.undoingRevision !== null}
                onPress={() => void memory.undo(revision.revision)}
              />
            </View>
          ))
        )}
      </View>
    </BotCard>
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

  const toggleClosed = () => {
    const next = !closedOpen;
    setClosedOpen(next);
    if (next) void loadClosed();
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
      // A server refusal (for example, already committed) is shown verbatim.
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
    <BotCard
      title={gt`Pending Home writes`}
      subtitle={gt`Writes proposed from another machine or a tool that Home has not accepted yet`}
    >
      <Text className="text-xs text-foreground-muted">
        {gt`Retrying reuses the same request id, so Home applies the change at most once.`}
      </Text>
      <Button
        label={gt`Refresh`}
        icon="arrow.clockwise"
        tone="secondary"
        disabled={busyIntentId !== null}
        onPress={props.onRefresh}
      />
      {actionError !== null ? <Notice tone="danger" message={actionError} /> : null}
      {actionNotice !== null ? (
        <Notice message={actionNotice} onDismiss={() => setActionNotice(null)} />
      ) : null}
      {props.intents.length === 0 ? (
        <Text className="text-sm text-foreground-muted">{gt`No pending Home writes.`}</Text>
      ) : (
        props.intents.map((intent) => {
          const lastError = botHomeWriteIntentLastErrorBody(intent.lastError);
          const unverified = botHomeWriteIntentUnverifiedCommitNotice(intent.lastError, resolve);
          const busy = busyIntentId === intent.intentId;
          return (
            <View
              key={intent.intentId}
              className="gap-2 rounded-xl border border-border-subtle p-3"
            >
              <View className="flex-row flex-wrap items-center gap-2">
                <Chip size="small" label={intent.path} />
                <Chip size="small" label={botHomeWriteIntentStatusLabel(intent.status, resolve)} />
                <Chip size="small" label={botHomeWriteIntentSourceLabel(intent.source, resolve)} />
              </View>
              <Text
                selectable
                className="rounded-xl bg-subtle p-3 font-mono text-xs text-foreground"
              >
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
                <View className="gap-1 rounded-xl border border-danger-border bg-danger p-3">
                  <Text className="text-sm font-t3-medium text-danger-foreground">
                    {gt`Home was not overwritten`}
                  </Text>
                  <Text className="text-xs text-danger-foreground">
                    {botHomeWriteIntentConflictReasonBody(intent.conflictReason, resolve)}
                  </Text>
                </View>
              ) : null}
              {lastError !== null ? (
                <Text selectable className="text-xs text-danger-foreground">
                  {lastError}
                </Text>
              ) : null}
              {unverified !== null ? <Notice tone="danger" message={unverified} /> : null}
              {canOperate ? (
                <View className="gap-2">
                  <View className="flex-row flex-wrap gap-2">
                    <Button
                      label={botHomeWriteIntentRetryLabel(resolve)}
                      icon="arrow.clockwise"
                      tone="secondary"
                      loading={busy}
                      disabled={busyIntentId !== null || intent.status !== "pending"}
                      onPress={() => void retry(intent)}
                    />
                    <Button
                      label={botHomeWriteIntentAbandonLabel(resolve)}
                      tone="danger"
                      loading={busy}
                      disabled={busyIntentId !== null}
                      onPress={() => confirmAbandon(intent)}
                    />
                  </View>
                  <Text className="text-xs text-foreground-muted">
                    {botHomeWriteIntentAbandonCopy(resolve)}
                  </Text>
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
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Recently closed`}
        accessibilityState={{ expanded: closedOpen }}
        onPress={toggleClosed}
        className="min-h-10 flex-row items-center justify-between gap-2 rounded-xl border border-border-subtle px-3 py-2 active:opacity-70"
      >
        <Text className="font-t3-medium text-foreground">{gt`Recently closed`}</Text>
        {closedLoading ? (
          <AppActivityIndicator colorClassName="accent-icon-muted" />
        ) : (
          <SymbolView
            name={closedOpen ? "chevron.up" : "chevron.down"}
            size={14}
            tintColorClassName="accent-chevron"
            type="monochrome"
          />
        )}
      </Pressable>
      {closedOpen ? (
        <View className="gap-2">
          <Text className="text-xs text-foreground-muted">
            {gt`Read-only history of Home writes that were committed or stopped. Nothing here can be retried or abandoned.`}
          </Text>
          {closedError !== null ? <Notice tone="danger" message={closedError} /> : null}
          {closedLoading && props.closedIntents.length === 0 ? (
            <Text className="text-sm text-foreground-muted">{gt`Loading closed Home writes…`}</Text>
          ) : props.closedIntents.length === 0 ? (
            <Text className="text-sm text-foreground-muted">{gt`No closed Home writes.`}</Text>
          ) : (
            props.closedIntents.map((intent) => {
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
                <View
                  key={intent.intentId}
                  className="gap-2 rounded-xl border border-border-subtle p-3"
                >
                  <View className="flex-row flex-wrap items-center gap-2">
                    <Chip size="small" label={intent.path} />
                    <Chip
                      size="small"
                      label={botHomeWriteIntentStatusLabel(intent.status, resolve)}
                    />
                    <Chip
                      size="small"
                      label={botHomeWriteIntentSourceLabel(intent.source, resolve)}
                    />
                  </View>
                  {committedRevision !== null ? (
                    <Text selectable className="text-xs text-foreground">
                      {committedRevision}
                    </Text>
                  ) : null}
                  <Text
                    selectable
                    className="rounded-xl bg-subtle p-3 font-mono text-xs text-foreground"
                  >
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
                  {unverified !== null ? <Notice tone="danger" message={unverified} /> : null}
                  <Text selectable className="text-xs text-foreground-muted">
                    {gt`Updated: ${{ time: formatMoment(intent.updatedAt, locale) ?? intent.updatedAt }}`}
                  </Text>
                </View>
              );
            })
          )}
        </View>
      ) : null}
    </BotCard>
  );
}

/**
 * Results that finished but never reached their chat. Read-only: `deliveryState` says whether a
 * retry is still owed, or automatic delivery gave up and only a person can decide.
 */
export function UndeliveredResultsCard(props: {
  readonly results: ReadonlyArray<BotUndeliveredResultView>;
}) {
  const gt = useGT();
  const locale = useLocale();
  return (
    <BotCard
      title={gt`Results that never arrived`}
      subtitle={gt`Finished work whose reply did not reach its chat`}
    >
      {props.results.length === 0 ? (
        <Text className="text-sm text-foreground-muted">
          {gt`Every finished result reached its chat.`}
        </Text>
      ) : (
        <View className="gap-2">
          {props.results.map((result) => {
            const body = botUndeliveredResultBody(result);
            return (
              <View
                key={result.outcomeId}
                className="gap-1.5 rounded-xl border border-border-subtle p-3"
              >
                <View className="flex-row flex-wrap items-center gap-2">
                  <Chip
                    size="small"
                    label={botUndeliveredDeliveryLabel(result.deliveryState)}
                    selected={result.deliveryState === "waiting_for_review"}
                  />
                  <Chip size="small" label={botUndeliveredResultStateLabel(result.resultState)} />
                </View>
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
          })}
        </View>
      )}
    </BotCard>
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
    <BotCard title={gt`Actions & recovery`} subtitle={gt`Recent activity and recovery checks`}>
      {props.actions.length === 0 ? (
        <Text className="text-sm text-foreground-muted">
          {gt`No bot actions are recorded yet.`}
        </Text>
      ) : (
        <View className="gap-2">
          {props.actions.map((action) => (
            <View
              key={action.actionId}
              className="gap-2 rounded-xl border border-border-subtle p-3"
            >
              <View className="flex-row items-start gap-2">
                <View className="min-w-0 flex-1 gap-0.5">
                  <Text numberOfLines={1} className="font-t3-medium text-foreground">
                    {action.commandType}
                  </Text>
                  <Text selectable className="text-xs text-foreground-muted">
                    {botActionTraceChain(action)}
                  </Text>
                </View>
                <Chip
                  size="small"
                  label={botActionStatusLabel(action.status)}
                  selected={action.status === "frozen_unknown"}
                />
              </View>
              <Text selectable className="text-xs text-foreground-muted">
                {gt`Attempt ${{ attempt: String(action.attemptNumber) }}`}
                {` · ${formatMoment(action.updatedAt, locale) ?? action.updatedAt}`}
              </Text>
              {action.lastError === null ? null : (
                <Notice tone="danger" message={action.lastError} />
              )}
              {action.status === "frozen_unknown" ? (
                <Button
                  label={gt`Recheck`}
                  icon="arrow.clockwise"
                  loading={busy === action.actionId}
                  disabled={busy !== null}
                  onPress={() => void recheck(action.actionId)}
                />
              ) : null}
            </View>
          ))}
        </View>
      )}
      {error !== null ? <Notice tone="danger" message={error} /> : null}
      {notice !== null ? <Notice message={notice} onDismiss={() => setNotice(null)} /> : null}
    </BotCard>
  );
}
