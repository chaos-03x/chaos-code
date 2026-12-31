import { useGT, useMessages } from "gt-react-native";
import { useNavigation } from "@react-navigation/native";
import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";
import { View } from "react-native";
import { atomCommandFailureMessage } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  threadTitleSnoozes,
  threadTitleActions,
  threadTitleDeadline,
} from "@t3tools/client-runtime/state/thread-list";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { BotSummary } from "@t3tools/contracts/bots";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import * as Dialog from "../../components/ui/Dialog";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListInputRow } from "../../components/ui/ListInputRow";
import { ListSection } from "../../components/ui/ListSection";
import { Notice } from "../../components/ui/Notice";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { serverEnvironment } from "../../state/server";
import { shellEnvironment } from "../../state/shell";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  useEnvironmentScopeDenied,
} from "../../state/session";
import { useNowAfter } from "../../lib/clock";
import { useThreadListActions } from "../home/useThreadListActions";
import { CustomSnoozeSheet } from "./CustomSnoozeSheet";
import { useThreadListNow } from "./use-thread-list-now";
import { useAtomCommand } from "../../state/use-atom-command";

import { AppBar } from "../../components/ui/AppBar";
import type { AppBarAction, AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/AdaptiveWorkspaceLayout";
import type { ThreadInspectorMode } from "./thread-inspector-navigation";
import { useWorkspaceBackNavigation } from "../layout/workspace/useAndroidWorkspaceNavigation";
import {
  threadTerminalMenu,
  useThreadGitMenuDefinition,
  type ThreadGitControlsProps,
} from "./ThreadGitControls";
import type { BotHomeRouteTarget } from "../bots/botLogic";
import { botHomeRouteTarget } from "../bots/botLogic";
import { useThreadBotHandoff } from "../bots/useMobileBots";
import { useThreadServersMenu } from "./useThreadServersMenu";

export function ThreadHeader(props: {
  readonly thread?: EnvironmentThreadShell;
  readonly title: string;
  readonly subtitle: string;
  readonly subtitleAccent?: boolean;
  readonly gitControls: ThreadGitControlsProps;
  readonly activityMenu?: AppBarMenu | null;
  readonly onReturnToThread?: () => void;
  readonly draft?: boolean;
  readonly hasThreadCwd: boolean;
  readonly cwd: string | null;
  readonly inspectorMode: ThreadInspectorMode | null;
  readonly onOpenFilesInspector: () => void;
  /** Present only when the thread is bound to a bot the viewer may operate. */
  readonly botHomeTarget?: BotHomeRouteTarget | null;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const m = useMessages();
  const goBack = useWorkspaceBackNavigation();
  const { toggleAuxiliaryPane } = useAdaptiveWorkspaceLayout();
  const { panes } = useWorkspacePaneState();
  const gitMenu = useThreadGitMenuDefinition(props.gitControls);
  const terminalMenu = threadTerminalMenu(props.gitControls, m);
  const environmentId = EnvironmentId.make(String(props.gitControls.environmentId));
  const serversMenu = useThreadServersMenu(
    {
      environmentId,
      threadId: ThreadId.make(props.gitControls.threadId),
    },
    terminalMenu !== null,
  );
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const denied = useEnvironmentScopeDenied(environmentId, AuthOrchestrationOperateScope);
  const thread = !denied && serverConfig ? props.thread : undefined;
  const triage = useThreadListActions();
  const [customFor, setCustomFor] = useState<string | null>(null);
  const listNow = useThreadListNow(thread ? [thread] : []);
  const gateNow = useNowAfter(threadTitleDeadline(thread ?? null));
  const now = new Date(Math.max(Date.parse(listNow), gateNow)).toISOString();
  const menu = thread && threadTitleActions(thread, now);
  const snoozeKey = thread && menu?.snooze ? `${environmentId}:${thread.id}` : null;
  const handoffThreadIdText = String(props.gitControls.threadId ?? "").trim();
  const handoffThreadKey =
    props.draft !== true && handoffThreadIdText.length > 0
      ? `${String(environmentId)}:${handoffThreadIdText}`
      : null;
  const [handoffFor, setHandoffFor] = useState<string | null>(null);
  if (customFor !== null && customFor !== snoozeKey) setCustomFor(null);
  if (handoffFor !== null && handoffFor !== handoffThreadKey) setHandoffFor(null);
  const titleMenu: AppBarMenuItem[] = [];
  if (thread && menu && serverConfig) {
    const pin = menu.pin;
    titleMenu.push({
      id: pin,
      ...(pin === "pinThread"
        ? { title: gt({ context: "verb, thread action" })`Pin`, icon: "pin" }
        : { title: gt({ context: "verb, thread action" })`Unpin`, icon: "pin.slash" }),
      onPress: () => void triage[pin](thread),
    });
    if (snoozeKey) {
      const date = new Date(now);
      const choices = threadTitleSnoozes(date, serverConfig.settings.snoozePresets, m);
      titleMenu.push({
        id: `${snoozeKey}:${date.toDateString()}`,
        title: gt`Snooze until`,
        icon: "clock",
        items: [
          ...choices.map(({ pick, ...item }) => ({
            ...item,
            onPress: () => {
              const until = pick();
              if (until) void triage.snoozeThread(thread, until);
              else
                Dialog.alert(
                  gt`Could not snooze thread`,
                  gt`That snooze time has passed. Choose another time.`,
                );
            },
          })),
          {
            id: "custom",
            title: gt({ context: "custom snooze time" })`Custom…`,
            onPress: () => setCustomFor(snoozeKey),
          },
        ],
      });
    }
    const id = menu.primary;
    const settle = { title: gt({ context: "verb, thread action" })`Settle`, icon: "checkmark" };
    const action =
      id === "unsnoozeThread"
        ? { title: gt`Wake thread`, icon: "clock" }
        : id === "unsettleThread"
          ? {
              title: gt({ context: "verb, thread action" })`Un-settle`,
              icon: "arrow.uturn.backward",
            }
          : settle;
    titleMenu.push({ id, ...action, onPress: () => void triage[id](thread) });
    if (menu.settleSnoozed) {
      titleMenu.push({
        id: "settleThread",
        ...settle,
        onPress: () => void triage.settleThread(thread),
      });
    }
  }
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canHandToBot = canOperate && props.botHomeTarget == null && handoffThreadKey !== null;
  const threadHandoff = useThreadBotHandoff(environmentId, canHandToBot);
  const handoffThreadId =
    handoffThreadIdText.length > 0 ? ThreadId.make(handoffThreadIdText) : null;
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const filesVisible = props.inspectorMode === "files" && panes.auxiliaryPaneVisible;
  const actions: AppBarAction[] = [];
  const botHomeTarget =
    props.botHomeTarget != null &&
    canOperate &&
    props.botHomeTarget.environmentId === String(environmentId)
      ? props.botHomeTarget
      : null;
  if (botHomeTarget !== null) {
    const botEnvironmentId = String(environmentId);
    actions.push({
      accessibilityLabel: gt`Open bot workspace`,
      icon: "robot",
      onPress: () => navigation.navigate("BotHome", botHomeTarget),
    });
    actions.push({
      accessibilityLabel: gt`Bot settings`,
      icon: "gearshape",
      onPress: () =>
        navigation.navigate("BotSettings", {
          botId: botHomeTarget.botId,
          environmentId: botEnvironmentId,
        }),
    });
  }
  if (canHandToBot && handoffThreadKey !== null && threadHandoff.bots.length > 0) {
    actions.push({
      accessibilityLabel: gt`Hand to Bot`,
      icon: "robot",
      onPress: () => setHandoffFor(handoffThreadKey),
    });
  }
  if (props.hasThreadCwd) {
    actions.push({
      accessibilityLabel: filesVisible ? gt`Close files` : gt`Open files`,
      icon: "folder",
      selected: filesVisible,
      disabled: !props.gitControls.canOpenFiles,
      separateBackground: false,
      ...(botHomeTarget !== null ? { overflowOnly: true } : {}),
      onPress: filesVisible ? toggleAuxiliaryPane : props.onOpenFilesInspector,
    });
  }
  if (props.cwd && serverConfig?.availableEditors.includes("devin")) {
    actions.push({
      accessibilityLabel: gt`Open in ${{ editor: "Devin" }}`,
      icon: "desktopcomputer",
      subtitle: serverConfig.environment.label,
      overflowOnly: true,
      disabled: !canOperate,
      onPress: async () => {
        if (!props.cwd || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
          return;
        const result = await openInEditor({
          environmentId,
          input: { cwd: props.cwd, editor: "devin" },
        });
        if (AsyncResult.isFailure(result)) {
          Dialog.alert(gt`Open in ${{ editor: "Devin" }}`, atomCommandFailureMessage(result, m));
        }
      },
    });
  }
  const threadMenu =
    gitMenu && props.activityMenu
      ? { ...gitMenu, items: [...props.activityMenu.items, ...gitMenu.items] }
      : (gitMenu ?? props.activityMenu);
  const menus = [
    threadMenu,
    terminalMenu && serversMenu
      ? { ...terminalMenu, items: [...terminalMenu.items, serversMenu] }
      : terminalMenu,
  ].filter((menu): menu is AppBarMenu => menu != null);

  const bar = (
    <AppBar
      title={props.title}
      titleMenu={{ items: titleMenu, paneWidth: panes.contentPaneWidth }}
      subtitle={props.subtitle}
      subtitleAccent={props.subtitleAccent}
      onBackToList={goBack}
      backInSplitView={
        props.onReturnToThread
          ? {
              accessibilityLabel: gt`Return to chat`,
              icon: "chevron.left",
              onPress: props.onReturnToThread,
            }
          : undefined
      }
      actions={actions}
      menus={menus}
      hideBottomBorder
    />
  );
  const showCustomSnooze = customFor !== null && customFor === snoozeKey;
  const handoffSheet =
    handoffThreadKey !== null &&
    handoffFor === handoffThreadKey &&
    handoffThreadId !== null &&
    threadHandoff.bots.length > 0 ? (
      <BotHandoffSheet
        environmentId={environmentId}
        threadId={handoffThreadId}
        bots={threadHandoff.bots}
        onHandOff={threadHandoff.handOffThread}
        onClose={() => setHandoffFor(null)}
        onHandedOff={(bot) => {
          setHandoffFor(null);
          const target = botHomeRouteTarget(bot.id, environmentId);
          if (target !== null) navigation.navigate("BotHome", target);
        }}
      />
    ) : null;

  if (handoffSheet === null && (!thread || !showCustomSnooze)) return bar;
  return (
    <>
      {bar}
      {thread && showCustomSnooze ? (
        <View style={{ position: "absolute", top: 0, left: 0, right: 0, height: 1 }}>
          <CustomSnoozeSheet
            onClose={() => setCustomFor(null)}
            onSnooze={(until) => void triage.snoozeThread(thread, until)}
          />
        </View>
      ) : null}
      {handoffSheet}
    </>
  );
}

function BotHandoffSheet(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly bots: ReadonlyArray<BotSummary>;
  readonly onHandOff: ReturnType<typeof useThreadBotHandoff>["handOffThread"];
  readonly onClose: () => void;
  readonly onHandedOff: (bot: BotSummary) => void;
}) {
  const gt = useGT();
  const [selectedBotId, setSelectedBotId] = useState<string | null>(() =>
    props.bots[0] === undefined ? null : String(props.bots[0].id),
  );
  const [goal, setGoal] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const selectedBot = props.bots.find((bot) => String(bot.id) === selectedBotId) ?? null;

  const submit = async () => {
    if (submitting || selectedBot === null) return;
    setSubmitting(true);
    setError(null);
    const trimmedGoal = goal.trim();
    const result = await props.onHandOff({
      threadId: props.threadId,
      botId: selectedBot.id,
      ...(trimmedGoal.length === 0 ? {} : { goal: trimmedGoal }),
    });
    setSubmitting(false);
    if (result === null) return;
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    props.onHandedOff(selectedBot);
  };

  return (
    <Sheet title={gt`Hand to Bot`} onClose={props.onClose} dismissDisabled={submitting}>
      <SheetScrollView
        keyboardShouldPersistTaps="always"
        contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 12, gap: 16 }}
      >
        <Text className="text-sm text-foreground-muted">
          {gt`Choose a Bot to take over this thread.`}
        </Text>
        <ListSection separated>
          {props.bots.map((bot) => {
            const selected = String(bot.id) === selectedBotId;
            return (
              <ListChoiceRow
                key={String(bot.id)}
                label={bot.name}
                selected={selected}
                disabled={submitting}
                onPress={() => {
                  setSelectedBotId(String(bot.id));
                  setError(null);
                }}
              />
            );
          })}
        </ListSection>
        <ListSection>
          <ListInputRow
            label={gt`Goal`}
            accessibilityLabel={gt`Goal (optional)`}
            placeholder={gt`What should the Bot do?`}
            value={goal}
            disabled={submitting}
            multiline
            onChangeText={(next) => {
              setGoal(next);
              setError(null);
            }}
          />
        </ListSection>
        {error !== null ? <Notice tone="danger" message={error} /> : null}
        <Button
          label={submitting ? gt`Handing off…` : gt`Hand to Bot`}
          tone="primary"
          fullWidth
          loading={submitting}
          disabled={submitting || selectedBot === null}
          onPress={() => void submit()}
        />
      </SheetScrollView>
    </Sheet>
  );
}
