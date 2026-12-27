import { type ThreadId, ThreadId as ThreadIdSchema } from "@t3tools/contracts/baseSchemas";
import {
  botMascotAvatarKey,
  botWorkerRunStatusLabel,
  isBotWorkerActiveRunStatus,
  resolveBotMascotState,
  type BotMascotActivity,
  type BotMascotState,
} from "@t3tools/client-runtime/bots";
import { useGT } from "gt-react-native";
import { useContext, useState } from "react";
import { View } from "react-native";

import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { Notice } from "../../../components/ui/Notice";
import { botMascotWorkerAvatarId, botWorkerKey, type MobileBotWorkerSummary } from "../botLogic";
import { BotMascot, BotMascotCoordinatorContext, BotMascotTransferHost } from "../BotMascot";
import {
  useBotMascotTurnItemActivity,
  type BotThreadControlView,
  type MobileBotHomeReturn,
} from "../useMobileBots";
import { BotCard, errorMessage } from "./botSectionPrimitives";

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
  const title =
    props.worker.title?.trim() || gt`Thread ${{ id: String(props.worker.threadId).slice(0, 8) }}`;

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
          <Text selectable className="text-xs text-foreground-muted">
            {gt`${{ botId: String(props.worker.botId) }} · ${{ control: props.worker.controlState }} · v${{ version: String(props.worker.controlVersion) }}`}
          </Text>
          <Text selectable className="text-xs text-foreground-muted">
            {gt`Run status: ${{ status: botWorkerRunStatusLabel(props.worker.status) }}`}
            {props.worker.latestRunId === null
              ? ""
              : gt` · run ${{ runId: props.worker.latestRunId }}`}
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
    </View>
  );
}

export function ThreadControlCard(props: {
  readonly workers: ReadonlyArray<MobileBotWorkerSummary>;
  readonly workerIds: Readonly<Record<string, string>>;
  readonly control: BotThreadControlView | null;
  readonly initialThreadId: ThreadId | null;
  readonly botId: string | null;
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
  const [threadIdInput, setThreadIdInput] = useState(() =>
    props.initialThreadId === null ? "" : String(props.initialThreadId),
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const buckets = {
    bot_managed: props.workers.filter((worker) => worker.controlState === "bot_managed"),
    user_taken_over: props.workers.filter((worker) => worker.controlState === "user_taken_over"),
    user_owned: props.workers.filter((worker) => worker.controlState === "user_owned"),
  } as const;

  const inspect = async () => {
    const trimmed = threadIdInput.trim();
    if (trimmed.length === 0) {
      setError(gt`Enter a thread reference to inspect.`);
      return;
    }
    setBusy("inspect");
    setError(null);
    const result = await props.onInspect(ThreadIdSchema.make(trimmed));
    if (result !== null && !result.ok) setError(errorMessage(result));
    setBusy(null);
  };

  const handOff = async () => {
    const trimmed = threadIdInput.trim();
    if (trimmed.length === 0) {
      setError(gt`Enter a thread reference to hand off.`);
      return;
    }
    if (props.botId === null) {
      setError(gt`Open a saved bot before handing off a thread.`);
      return;
    }
    setBusy("handoff");
    setError(null);
    const result = await props.onHandOff({
      threadId: ThreadIdSchema.make(trimmed),
      botId: props.botId,
    });
    if (result !== null && !result.ok) setError(errorMessage(result));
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
        {error !== null ? <Notice tone="danger" message={error} /> : null}
        <View className="flex-row gap-2">
          <AppTextInput
            accessibilityLabel={gt`Thread reference for control and handoff`}
            placeholder={gt`Thread reference`}
            autoCapitalize="none"
            autoCorrect={false}
            value={threadIdInput}
            onChangeText={setThreadIdInput}
            className="min-h-11 flex-1 py-2"
          />
          <Button
            label={gt`Inspect`}
            loading={busy === "inspect"}
            disabled={busy !== null}
            onPress={() => void inspect()}
          />
          <Button
            label={gt`Hand off`}
            tone="primary"
            loading={busy === "handoff"}
            disabled={busy !== null}
            onPress={() => void handOff()}
          />
        </View>
        {props.control !== null ? (
          <View className="gap-2 rounded-xl bg-subtle p-3">
            <Text className="text-sm font-t3-medium text-foreground">
              {props.control.threadId === null
                ? gt`No thread bound`
                : gt`Thread ${{ id: String(props.control.threadId) }}`}
            </Text>
            <Text selectable className="text-xs text-foreground-muted">
              {gt`${{ state: props.control.state }} · v${{ version: String(props.control.controlVersion) }} · bot ${{ botId: props.control.botId ?? "none" }}`}
            </Text>
          </View>
        ) : null}
      </BotCard>
    </BotMascotTransferHost>
  );
}

/**
 * The one place the owner repairs a bot whose recorded Home changed. The refusal that brought the
 * user here is shown first; both machine ids are required so a re-bind never guesses.
 */
