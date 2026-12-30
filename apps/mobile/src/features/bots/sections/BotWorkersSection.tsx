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
import { View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../../components/ui/ListChoiceRow";
import { ListInputRow } from "../../../components/ui/ListInputRow";
import { ListRow } from "../../../components/ui/ListRow";
import { ListSection } from "../../../components/ui/ListSection";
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
  BotNotice,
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
    <View className="gap-2 px-4 py-3">
      <View className="flex-row items-start gap-3">
        <BotMascot
          botId={String(props.worker.botId)}
          avatarId={props.avatarId}
          mascot={props.mascot ?? null}
          state={workerMascotState}
          activity={workerMascotActivity}
          size={32}
          badge={false}
          testID={`bot-worker-mascot-${String(props.worker.threadId)}`}
        />
        <View className="min-w-0 flex-1 gap-0.5">
          <Text numberOfLines={1} className="font-t3-medium text-foreground">
            {title}
          </Text>
          <Text className="text-xs text-foreground-muted">
            {controlWorkerSummary(props.worker.controlState, gt)} ·{" "}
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
      <View className="gap-4">
        {error !== null ? <BotNotice tone="danger" message={error} /> : null}
        {notice !== null ? <BotNotice message={notice} onDismiss={() => setNotice(null)} /> : null}
        <ListSection
          title={gt`Workers & thread control`}
          separated
          footer={gt`Inspect a thread or hand control between you and the bot`}
        >
          {props.botId === null ? null : (
            <View
              testID="bot-thread-control-main-avatar"
              className="flex-row items-center gap-3 px-4 py-3"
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
              <View className="min-w-0 flex-1">
                <Text numberOfLines={1} className="text-sm font-t3-medium text-foreground">
                  {gt`Main bot`}
                </Text>
                <Text numberOfLines={1} className="text-xs text-foreground-muted">
                  {gt`Coordinator`}
                </Text>
              </View>
            </View>
          )}
          {props.workers.length === 0 ? (
            <Text className="px-4 py-3 text-sm text-foreground-muted">
              {gt`No bot workers are dispatched for this bot yet.`}
            </Text>
          ) : (
            WORKER_CONTROL_BUCKETS.map((bucket) =>
              buckets[bucket].length === 0 ? null : (
                <View key={bucket}>
                  <Text className="px-4 pt-3 text-xs font-t3-medium text-foreground-muted">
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
            )
          )}
        </ListSection>

        <ListSection
          title={gt`Control a thread`}
          separated
          footer={gt`Only threads on ${{ host: hostLabel }} can be inspected or handed off here.`}
        >
          <Text className="px-4 py-2 text-xs text-foreground-muted">
            {gt`Choose a thread to see its control state, or hand it to this bot.`}
          </Text>
          {serverThreads.length > 0 ? (
            <>
              <ListInputRow
                accessibilityLabel={gt`Search available threads`}
                placeholder={gt`Search threads on ${{ host: hostLabel }}`}
                keyboard="verbatim"
                value={threadSearch}
                onChangeText={setThreadSearch}
              />
              {filteredThreads.length === 0 ? (
                <Text className="px-4 py-2 text-xs text-foreground-muted">
                  {gt`No threads on ${{ host: hostLabel }} match your search.`}
                </Text>
              ) : (
                visibleThreads.map((thread) => {
                  const title = thread.title.trim() || gt`Untitled thread`;
                  const selected = String(thread.id) === selectedThreadId;
                  const updated = formatMoment(thread.updatedAt, locale);
                  return (
                    <ListChoiceRow
                      key={String(thread.id)}
                      label={title}
                      description={updated === null ? undefined : gt`Updated ${{ time: updated }}`}
                      selected={selected}
                      onPress={() => {
                        setThreadIdInput(String(thread.id));
                        setError(null);
                        setNotice(null);
                      }}
                    />
                  );
                })
              )}
              {normalizedSearch.length === 0 && serverThreads.length > 6 ? (
                <ListActionRow
                  icon={showAllThreads ? "chevron.up" : "chevron.down"}
                  label={
                    showAllThreads
                      ? gt`Show fewer threads`
                      : gt`Show all ${{ count: String(serverThreads.length) }} threads`
                  }
                  onPress={() => setShowAllThreads((value) => !value)}
                />
              ) : null}
            </>
          ) : (
            <Text className="px-4 py-2 text-xs text-foreground-muted">
              {gt`No threads are listed on ${{ host: hostLabel }} yet. Start or open a thread there, or use the manual thread ID below.`}
            </Text>
          )}
          {selectedTitle === null ? null : (
            <Text className="px-4 py-2 text-xs text-foreground-muted">
              {gt`Selected: ${{ title: selectedTitle }}`}
            </Text>
          )}
          <ListActionRow
            icon="magnifyingglass"
            label={gt`Inspect`}
            loading={busy === "inspect"}
            disabled={busy !== null || selectedThreadId.length === 0}
            onPress={() => void inspect()}
          />
          <ListActionRow
            icon="checkmark"
            label={gt`Hand off`}
            loading={busy === "handoff"}
            disabled={busy !== null || selectedThreadId.length === 0}
            onPress={() => void handOff()}
          />
          {props.control === null ? null : (
            <View className="gap-1 px-4 py-3">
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
        </ListSection>

        <ListSection separated>
          <ListRow
            icon="gearshape"
            label={gt`Manual thread ID`}
            description={gt`Advanced fallback when the thread is not in the list.`}
            detail={manualOpen ? gt`Hide` : gt`Show`}
            onPress={() => setManualOpen((value) => !value)}
          />
          {manualOpen ? (
            <>
              <Text className="px-4 py-2 text-xs text-foreground-muted">
                {gt`Paste the native thread ID from the thread's own details or a support log. Inspect and Hand off use this ID on ${{ host: hostLabel }}.`}
              </Text>
              <ListInputRow
                label={gt`Thread ID`}
                accessibilityLabel={gt`Thread ID for control and handoff`}
                placeholder={gt`Thread ID`}
                keyboard="verbatim"
                value={threadIdInput}
                onChangeText={setThreadIdInput}
              />
            </>
          ) : null}
        </ListSection>
      </View>
    </BotMascotTransferHost>
  );
}
