import {
  type EnvironmentId,
  type ThreadId,
  ThreadId as ThreadIdSchema,
} from "@t3tools/contracts/baseSchemas";
import {
  botMascotAvatarKey,
  isBotWorkerActiveRunStatus,
  resolveBotMascotState,
  type BotMascotActivity,
  type BotMascotState,
} from "@t3tools/client-runtime/bots";
import { useGT, useLocale } from "gt-react-native";
import { useContext, useMemo, useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { Button } from "../../../components/ui/Button";
import { Notice } from "../../../components/ui/Notice";
import { useDestinationThreadShells } from "../../../state/entities";
import {
  botMachineLabel,
  botMascotWorkerAvatarId,
  botWorkerKey,
  type MobileBotWorkerSummary,
} from "../botLogic";
import { BotMascot, BotMascotCoordinatorContext, BotMascotTransferHost } from "../BotMascot";
import {
  useBotMascotTurnItemActivity,
  type BotThreadControlView,
  type MobileBotHomeReturn,
} from "../useMobileBots";
import {
  BotCard,
  errorMessage,
  formatMoment,
  type WorkspaceEnvironment,
} from "./botSectionPrimitives";
import { BotTechnicalDetails, controlStateDetail } from "./BotDiagnosticsDetails";

type ControlWorkerControlBucket = MobileBotWorkerSummary["controlState"];

const WORKER_CONTROL_BUCKETS: ReadonlyArray<ControlWorkerControlBucket> = [
  "bot_managed",
  "user_taken_over",
  "user_owned",
];

function controlWorkerBucketLabel(
  bucket: ControlWorkerControlBucket,
  gt: ReturnType<typeof useGT>,
): string {
  switch (bucket) {
    case "bot_managed":
      return gt`Bot-managed`;
    case "user_taken_over":
      return gt`Taken over`;
    case "user_owned":
      return gt`User-owned`;
  }
}

function controlWorkerSummary(
  state: ControlWorkerControlBucket,
  gt: ReturnType<typeof useGT>,
): string {
  switch (state) {
    case "bot_managed":
      return gt`Bot manages this thread`;
    case "user_taken_over":
      return gt`You took over this thread`;
    case "user_owned":
      return gt`You own this thread`;
  }
}

function workerRunStatusText(
  status: MobileBotWorkerSummary["status"],
  gt: ReturnType<typeof useGT>,
): string {
  switch (status) {
    case "running":
      return gt`Working`;
    case "waiting":
      return gt`Waiting`;
    case "idle":
      return gt`Idle`;
    case "completed":
      return gt`Done`;
    case "failed":
      return gt`Failed`;
    case "unknown":
      return gt`Status unavailable`;
  }
}

export function ControlWorkerRow(props: {
  readonly worker: MobileBotWorkerSummary;
  readonly avatarId: string;
  readonly mascot?: string | null | undefined;
  readonly workerId: string | null;
  readonly bindingId: string | null;
  readonly busy: boolean;
  readonly onTakeOver: MobileBotHomeReturn["takeOverThread"];
  readonly onHandBack: MobileBotHomeReturn["handBackThread"];
  readonly onStop: MobileBotHomeReturn["stopWorker"];
  readonly onError: (message: string) => void;
}) {
  const gt = useGT();
  const [pending, setPending] = useState<"takeover" | "handback" | "stop" | null>(null);
  const botManaged = props.worker.controlState === "bot_managed";
  const takenOver = props.worker.controlState === "user_taken_over";
  const activeRun = isBotWorkerActiveRunStatus(props.worker.status);
  const workerMascotState = resolveBotMascotState({
    paused: !botManaged,
    failed: botManaged && props.worker.status === "failed",
    working: botManaged && props.worker.status === "running",
    waiting: botManaged && props.worker.status === "waiting",
    done: botManaged && props.worker.status === "completed",
  });
  const preciseActivity = useBotMascotTurnItemActivity({
    environmentId: String(props.worker.environmentId),
    threadId: String(props.worker.threadId),
    runId: props.worker.latestRunId,
  });
  const workerMascotActivity: BotMascotActivity =
    workerMascotState === "working" && preciseActivity !== "focus" ? preciseActivity : "focus";
  const title = props.worker.title?.trim() || gt`Untitled thread`;
  const runStatus = workerRunStatusText(props.worker.status, gt);

  const takeOver = async () => {
    setPending("takeover");
    const result = await props.onTakeOver(props.worker.threadId, props.worker.environmentId);
    if (result !== null && !result.ok) props.onError(errorMessage(result));
    setPending(null);
  };

  const handBack = async () => {
    if (props.bindingId === null) return;
    setPending("handback");
    const result = await props.onHandBack({
      threadId: props.worker.threadId,
      botId: String(props.worker.botId),
      bindingId: props.bindingId,
      expectedVersion: props.worker.controlVersion,
      environmentId: props.worker.environmentId,
    });
    if (result !== null && !result.ok) props.onError(errorMessage(result));
    setPending(null);
  };

  const stop = async () => {
    if (props.workerId === null) return;
    setPending("stop");
    const result = await props.onStop({
      botId: props.worker.botId,
      workerId: props.workerId,
      environmentId: props.worker.environmentId,
      threadId: props.worker.threadId,
    });
    if (result !== null && !result.ok) props.onError(errorMessage(result));
    setPending(null);
  };

  return (
    <View className="gap-2 rounded-xl border border-border-subtle p-3">
      <View className="flex-row items-start gap-2">
        <BotMascot
          botId={String(props.worker.botId)}
          avatarId={props.avatarId}
          mascot={props.mascot ?? null}
          state={workerMascotState}
          activity={workerMascotActivity}
          size={36}
          badge={false}
          testID={`bot-worker-mascot-${String(props.worker.threadId)}`}
        />
        <View className="min-w-0 flex-1">
          <Text numberOfLines={1} className="font-t3-medium text-foreground">
            {title}
          </Text>
          <Text className="text-xs text-foreground-muted">
            {controlWorkerSummary(props.worker.controlState, gt)}
          </Text>
          <Text className="text-xs text-foreground-muted">
            {gt`Run status: ${{ status: runStatus }}`}
          </Text>
        </View>
      </View>
      <View className="flex-row flex-wrap gap-2">
        {botManaged ? (
          <Button
            label={gt`Take over`}
            loading={pending === "takeover"}
            disabled={props.busy || pending !== null}
            onPress={() => void takeOver()}
          />
        ) : takenOver ? (
          <Button
            label={gt`Hand back`}
            loading={pending === "handback"}
            disabled={props.busy || pending !== null || props.bindingId === null}
            onPress={() => void handBack()}
          />
        ) : (
          <Text className="text-xs text-foreground-muted">
            {gt`User-owned thread; no takeover needed.`}
          </Text>
        )}
        {activeRun ? (
          <Button
            label={gt`Stop`}
            tone="danger"
            loading={pending === "stop"}
            disabled={props.busy || pending !== null || props.workerId === null}
            onPress={() => void stop()}
          />
        ) : null}
      </View>
      <BotTechnicalDetails accessibilityLabel={gt`Technical details for ${{ title }}`}>
        <Text selectable className="text-xs text-foreground-muted">
          {gt`Thread ID: ${{ id: String(props.worker.threadId) }}`}
        </Text>
        <Text selectable className="text-xs text-foreground-muted">
          {gt`Machine ID: ${{ id: String(props.worker.environmentId) }}`}
        </Text>
        <Text selectable className="text-xs text-foreground-muted">
          {gt`Bot ID: ${{ id: String(props.worker.botId) }}`}
        </Text>
        <Text selectable className="text-xs text-foreground-muted">
          {gt`Control state: ${{ state: props.worker.controlState }} · Version ${{ version: String(props.worker.controlVersion) }}`}
        </Text>
        <Text selectable className="text-xs text-foreground-muted">
          {gt`Raw run status: ${{ status: props.worker.status }}`}
        </Text>
        {props.worker.latestRunId === null ? null : (
          <Text selectable className="text-xs text-foreground-muted">
            {gt`Latest run ID: ${{ id: props.worker.latestRunId }}`}
          </Text>
        )}
        {props.workerId === null ? null : (
          <Text selectable className="text-xs text-foreground-muted">
            {gt`Worker ID: ${{ id: props.workerId }}`}
          </Text>
        )}
        {props.bindingId === null ? null : (
          <Text selectable className="text-xs text-foreground-muted">
            {gt`Binding ID: ${{ id: props.bindingId }}`}
          </Text>
        )}
      </BotTechnicalDetails>
    </View>
  );
}

export function ThreadControlCard(props: {
  readonly workers: ReadonlyArray<MobileBotWorkerSummary>;
  readonly workerIds: Readonly<Record<string, string>>;
  readonly control: BotThreadControlView | null;
  readonly initialThreadId: ThreadId | null;
  readonly botId: string | null;
  readonly environmentId: EnvironmentId | null;
  readonly environments: ReadonlyArray<WorkspaceEnvironment>;
  readonly mascot?: string | null | undefined;
  readonly mainBotState?: BotMascotState | null | undefined;
  readonly mainBotActivity?: BotMascotActivity | null | undefined;
  readonly onInspect: MobileBotHomeReturn["inspectThreadControl"];
  readonly onTakeOver: MobileBotHomeReturn["takeOverThread"];
  readonly onHandBack: MobileBotHomeReturn["handBackThread"];
  readonly onStop: MobileBotHomeReturn["stopWorker"];
  readonly onHandOff: MobileBotHomeReturn["handOffThread"];
  readonly workerBindingId: MobileBotHomeReturn["workerBindingId"];
}) {
  const gt = useGT();
  const locale = useLocale();
  const availableThreads = useDestinationThreadShells();
  const [threadIdInput, setThreadIdInput] = useState(() =>
    props.initialThreadId === null ? "" : String(props.initialThreadId),
  );
  const [threadSearch, setThreadSearch] = useState("");
  const [showAllThreads, setShowAllThreads] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const currentEnvironmentId = props.environmentId === null ? null : String(props.environmentId);
  const hostLabel = botMachineLabel(props.environments, currentEnvironmentId, gt`this server`);
  const serverThreads = useMemo(() => {
    if (currentEnvironmentId === null) return [];
    return availableThreads
      .filter(
        (thread) =>
          String(thread.environmentId) === currentEnvironmentId && thread.archivedAt === null,
      )
      .slice()
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }, [availableThreads, currentEnvironmentId]);
  const normalizedSearch = threadSearch.trim().toLowerCase();
  const filteredThreads =
    normalizedSearch.length === 0
      ? serverThreads
      : serverThreads.filter((thread) => {
          const title = thread.title.trim() || gt`Untitled thread`;
          return title.toLowerCase().includes(normalizedSearch);
        });
  const visibleThreads =
    normalizedSearch.length > 0 || showAllThreads ? filteredThreads : filteredThreads.slice(0, 6);
  const selectedThreadId = threadIdInput.trim();
  const selectedThread =
    selectedThreadId.length === 0
      ? null
      : (serverThreads.find((thread) => String(thread.id) === selectedThreadId) ?? null);
  const selectedTitle =
    selectedThreadId.length === 0
      ? null
      : selectedThread === null
        ? gt`Selected thread`
        : selectedThread.title.trim() || gt`Untitled thread`;
  const controlThreadId = props.control?.threadId ?? null;
  const controlThread =
    controlThreadId === null
      ? null
      : (serverThreads.find((thread) => String(thread.id) === String(controlThreadId)) ?? null);
  const controlTitle =
    controlThread === null ? null : controlThread.title.trim() || gt`Untitled thread`;
  const buckets = {
    bot_managed: props.workers.filter((worker) => worker.controlState === "bot_managed"),
    user_taken_over: props.workers.filter((worker) => worker.controlState === "user_taken_over"),
    user_owned: props.workers.filter((worker) => worker.controlState === "user_owned"),
  } as const;

  const inspect = async () => {
    const trimmed = threadIdInput.trim();
    if (trimmed.length === 0) {
      setError(gt`Choose a thread or enter a thread ID before inspecting.`);
      return;
    }
    setBusy("inspect");
    setError(null);
    setNotice(null);
    const result = await props.onInspect(ThreadIdSchema.make(trimmed));
    if (result !== null && !result.ok) setError(errorMessage(result));
    setBusy(null);
  };

  const handOff = async () => {
    const trimmed = threadIdInput.trim();
    if (trimmed.length === 0) {
      setError(gt`Choose a thread or enter a thread ID before handing it off.`);
      return;
    }
    if (props.botId === null) {
      setError(gt`Open a saved bot before handing off a thread.`);
      return;
    }
    setBusy("handoff");
    setError(null);
    setNotice(null);
    const result = await props.onHandOff({
      threadId: ThreadIdSchema.make(trimmed),
      botId: props.botId,
    });
    if (result !== null && !result.ok) setError(errorMessage(result));
    if (result !== null && result.ok) {
      setNotice(gt`Handed this thread off to the bot.`);
    }
    setBusy(null);
  };

  const coordinatorLookup = useContext(BotMascotCoordinatorContext);
  const mainAvatarId = props.botId;
  const mainBotSnapshot =
    mainAvatarId !== null &&
    coordinatorLookup?.environmentId !== null &&
    coordinatorLookup?.environmentId !== undefined &&
    coordinatorLookup.snapshot !== null
      ? (coordinatorLookup.snapshot.bots[
          botMascotAvatarKey(coordinatorLookup.environmentId, mainAvatarId)
        ] ?? null)
      : null;
  const mainState: BotMascotState = props.mainBotState ?? mainBotSnapshot?.state ?? "idle";
  const mainActivity: BotMascotActivity =
    props.mainBotActivity ?? mainBotSnapshot?.activity ?? "focus";

  return (
    <BotMascotTransferHost
      snapshot={coordinatorLookup?.snapshot ?? null}
      reducedMotion={coordinatorLookup?.reducedMotion}
      environmentId={coordinatorLookup?.environmentId ?? null}
      resetKey={coordinatorLookup?.hydrateKey}
      testID="bot-thread-control-transfer-host"
    >
      <BotCard
        title={gt`Workers & thread control`}
        subtitle={gt`Inspect a thread or hand control between you and the bot`}
      >
        {props.botId === null ? null : (
          <View
            testID="bot-thread-control-main-avatar"
            className="flex-row items-center gap-2 rounded-xl border border-border-subtle bg-subtle px-2.5 py-2"
          >
            <BotMascot
              botId={props.botId}
              avatarId={props.botId}
              mascot={props.mascot ?? null}
              state={mainState}
              activity={mainActivity}
              size={32}
              badge
              testID="bot-thread-control-main-mascot"
            />
            <View className="min-w-0 flex-1 gap-0.5">
              <Text numberOfLines={1} className="text-xs font-t3-bold text-foreground-muted">
                {gt`Main bot`}
              </Text>
              <Text numberOfLines={1} className="text-xs text-foreground-muted">
                {gt`Coordinator`}
              </Text>
            </View>
          </View>
        )}
        {props.workers.length === 0 ? (
          <Text className="text-sm text-foreground-muted">
            {gt`No bot workers are dispatched for this bot yet.`}
          </Text>
        ) : (
          <View className="gap-2">
            {WORKER_CONTROL_BUCKETS.map((bucket) =>
              buckets[bucket].length === 0 ? null : (
                <View key={bucket} className="gap-1">
                  <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
                    {controlWorkerBucketLabel(bucket, gt)} · {buckets[bucket].length}
                  </Text>
                  {buckets[bucket].map((worker) => {
                    const workerId =
                      props.workerIds[
                        botWorkerKey(String(worker.environmentId), String(worker.threadId))
                      ] ?? null;
                    return (
                      <ControlWorkerRow
                        key={`${String(worker.botId)}:${String(worker.environmentId)}:${String(worker.threadId)}`}
                        worker={worker}
                        avatarId={botMascotWorkerAvatarId(
                          String(worker.environmentId),
                          String(worker.threadId),
                          workerId,
                        )}
                        mascot={props.mascot ?? null}
                        workerId={workerId}
                        bindingId={props.workerBindingId(
                          String(worker.environmentId),
                          String(worker.threadId),
                        )}
                        busy={busy !== null}
                        onTakeOver={props.onTakeOver}
                        onHandBack={props.onHandBack}
                        onStop={props.onStop}
                        onError={setError}
                      />
                    );
                  })}
                </View>
              ),
            )}
          </View>
        )}
        <View className="gap-2">
          <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
            {gt`Control a thread`}
          </Text>
          <Text className="text-xs text-foreground-muted">
            {gt`Only threads on ${{ host: hostLabel }} can be inspected or handed off here.`}
          </Text>
          <Text className="text-xs text-foreground-muted">
            {gt`Choose a thread to see its control state, or hand it to this bot.`}
          </Text>
          {serverThreads.length > 0 ? (
            <>
              <AppTextInput
                accessibilityLabel={gt`Search available threads`}
                placeholder={gt`Search threads on ${{ host: hostLabel }}`}
                autoCapitalize="none"
                autoCorrect={false}
                value={threadSearch}
                onChangeText={setThreadSearch}
                className="min-h-11 py-2"
              />
              {filteredThreads.length === 0 ? (
                <Text className="text-xs text-foreground-muted">
                  {gt`No threads on ${{ host: hostLabel }} match your search.`}
                </Text>
              ) : (
                <View className="gap-1.5">
                  {visibleThreads.map((thread) => {
                    const title = thread.title.trim() || gt`Untitled thread`;
                    const selected = String(thread.id) === selectedThreadId;
                    const updated = formatMoment(thread.updatedAt, locale);
                    return (
                      <Pressable
                        key={String(thread.id)}
                        accessibilityRole="button"
                        accessibilityLabel={gt`Choose thread ${{ title }}`}
                        accessibilityState={{ selected }}
                        onPress={() => {
                          setThreadIdInput(String(thread.id));
                          setError(null);
                          setNotice(null);
                        }}
                        className={
                          selected
                            ? "min-h-11 flex-row items-center gap-2 rounded-xl border border-primary bg-card px-3 py-2 active:opacity-70"
                            : "min-h-11 flex-row items-center gap-2 rounded-xl border border-border-subtle px-3 py-2 active:opacity-70"
                        }
                      >
                        <View className="min-w-0 flex-1 gap-0.5">
                          <Text
                            numberOfLines={1}
                            className="text-sm font-t3-medium text-foreground"
                          >
                            {title}
                          </Text>
                          {updated === null ? null : (
                            <Text className="text-xs text-foreground-muted">
                              {gt`Updated ${{ time: updated }}`}
                            </Text>
                          )}
                        </View>
                        {selected ? (
                          <SymbolView
                            name="checkmark"
                            size={14}
                            tintColorClassName="accent-primary"
                          />
                        ) : null}
                      </Pressable>
                    );
                  })}
                  {normalizedSearch.length === 0 && serverThreads.length > 6 ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={
                        showAllThreads ? gt`Show fewer threads` : gt`Show all threads`
                      }
                      accessibilityState={{ expanded: showAllThreads }}
                      onPress={() => setShowAllThreads((value) => !value)}
                      className="min-h-11 items-center justify-center rounded-xl border border-border-subtle px-3 py-2 active:opacity-70"
                    >
                      <Text className="text-xs font-t3-medium text-foreground">
                        {showAllThreads
                          ? gt`Show fewer threads`
                          : gt`Show all ${{ count: String(serverThreads.length) }} threads`}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              )}
            </>
          ) : (
            <Text className="text-xs text-foreground-muted">
              {gt`No threads are listed on ${{ host: hostLabel }} yet. Start or open a thread there, or use the manual thread ID below.`}
            </Text>
          )}
          {selectedTitle === null ? null : (
            <Text className="text-xs text-foreground-muted">
              {gt`Selected: ${{ title: selectedTitle }}`}
            </Text>
          )}
          <View className="flex-row flex-wrap gap-2">
            <Button
              label={gt`Inspect`}
              loading={busy === "inspect"}
              disabled={busy !== null || selectedThreadId.length === 0}
              onPress={() => void inspect()}
            />
            <Button
              label={gt`Hand off`}
              tone="primary"
              loading={busy === "handoff"}
              disabled={busy !== null || selectedThreadId.length === 0}
              onPress={() => void handOff()}
            />
          </View>
          {error !== null ? <Notice tone="danger" message={error} /> : null}
          {notice !== null ? <Notice message={notice} onDismiss={() => setNotice(null)} /> : null}
          {props.control === null ? null : (
            <View className="gap-2 rounded-xl bg-subtle p-3">
              <Text className="text-sm font-t3-medium text-foreground">
                {props.control.threadId === null
                  ? gt`No thread is controlled yet.`
                  : controlTitle === null
                    ? gt`A thread on the server is controlled.`
                    : gt`Controlled thread: ${{ title: controlTitle }}`}
              </Text>
              <Text className="text-xs text-foreground-muted">
                {controlStateDetail(props.control.state, gt)}
              </Text>
              <BotTechnicalDetails accessibilityLabel={gt`Technical details for controlled thread`}>
                <Text selectable className="text-xs text-foreground-muted">
                  {gt`Thread ID: ${{ id: props.control.threadId === null ? "-" : String(props.control.threadId) }}`}
                </Text>
                <Text selectable className="text-xs text-foreground-muted">
                  {gt`State: ${{ state: props.control.state }} · Version ${{ version: String(props.control.controlVersion) }}`}
                </Text>
                <Text selectable className="text-xs text-foreground-muted">
                  {gt`Environment ID: ${{ id: String(props.control.environmentId) }}`}
                </Text>
                <Text selectable className="text-xs text-foreground-muted">
                  {gt`Bot ID: ${{ id: props.control.botId ?? "-" }}`}
                </Text>
                {props.control.bindingId === null ? null : (
                  <Text selectable className="text-xs text-foreground-muted">
                    {gt`Binding ID: ${{ id: props.control.bindingId }}`}
                  </Text>
                )}
              </BotTechnicalDetails>
            </View>
          )}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Manual thread ID`}
            accessibilityState={{ expanded: manualOpen }}
            onPress={() => setManualOpen((value) => !value)}
            className="min-h-11 flex-row items-center gap-2 rounded-xl border border-border-subtle px-3 py-2 active:opacity-70"
          >
            <View className="min-w-0 flex-1 gap-0.5">
              <Text className="text-xs font-t3-medium text-foreground">{gt`Manual thread ID`}</Text>
              <Text className="text-xs text-foreground-muted">
                {gt`Advanced fallback when the thread is not in the list.`}
              </Text>
            </View>
            <SymbolView
              name={manualOpen ? "chevron.up" : "chevron.down"}
              size={14}
              tintColorClassName="accent-chevron"
              type="monochrome"
            />
          </Pressable>
          {manualOpen ? (
            <View className="gap-2 rounded-xl bg-subtle p-3">
              <Text className="text-xs text-foreground-muted">
                {gt`Paste the native thread ID from the thread's own details or a support log. Inspect and Hand off use this ID on ${{ host: hostLabel }}.`}
              </Text>
              <AppTextInput
                accessibilityLabel={gt`Thread ID for control and handoff`}
                placeholder={gt`Thread ID`}
                autoCapitalize="none"
                autoCorrect={false}
                value={threadIdInput}
                onChangeText={setThreadIdInput}
                className="min-h-11 py-2"
              />
            </View>
          ) : null}
        </View>
      </BotCard>
    </BotMascotTransferHost>
  );
}

/**
 * The one place the owner repairs a bot whose recorded Home changed. The refusal that brought the
 * user here is shown first; both machine ids are required so a re-bind never guesses.
 */
