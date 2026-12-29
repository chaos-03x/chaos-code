import { BotId } from "@t3tools/contracts/botMcp";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { BotHomeWriteIntentView } from "@t3tools/contracts/rpc";
import {
  botHomeWriteIntentAbandonCopy,
  botHomeWriteIntentConflictReasonBody,
} from "@t3tools/client-runtime/bots";
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

vi.hoisted(() => {
  (globalThis as { __DEV__?: boolean }).__DEV__ ??= false;
});

const ENVIRONMENT_ID = EnvironmentId.make("environment:test");
const OTHER_ENVIRONMENT_ID = EnvironmentId.make("environment:other");
const BOT_ID = BotId.make("bot-1");
const THREAD_ID = ThreadId.make("thread-1");

const mocks = vi.hoisted(() => ({
  canOperate: true,
  home: null as unknown,
  botList: null as unknown,
  botTemplates: null as unknown,
  memory: null as unknown,
  environments: [] as ReadonlyArray<unknown>,
  preparedConnection: { _tag: "None" } as unknown,
  threadBotHandoff: {
    bots: [] as ReadonlyArray<unknown>,
    handOffThread: async () => null,
  },
  confirmRequests: [] as Array<{
    readonly title: string;
    readonly message: string;
    readonly confirmText: string;
    readonly destructive?: boolean;
    readonly onConfirm: () => void;
  }>,
  navigations: [] as Array<{ readonly name: string; readonly params: unknown }>,
  preventRemove: { prevented: false },
  turnItemsByThreadKey: {} as Record<string, ReadonlyArray<unknown>>,
  catalogOptions: null as unknown,
  catalogFormOpens: [] as Array<unknown>,
  customUrlOpens: 0,
  threadShells: [] as ReadonlyArray<unknown>,
}));

function threadShellFixtures() {
  return [
    makeThreadShellFixture({
      environmentId: ENVIRONMENT_ID,
      id: ThreadId.make("thread-shell-release"),
      title: "Ship Android release",
      updatedAt: "2026-12-22T00:05:00.000Z",
    }),
    makeThreadShellFixture({
      environmentId: ENVIRONMENT_ID,
      id: ThreadId.make("thread-shell-triage"),
      title: "Triage CI failure",
      updatedAt: "2026-12-22T00:04:00.000Z",
      archivedAt: null,
    }),
    makeThreadShellFixture({
      environmentId: OTHER_ENVIRONMENT_ID,
      id: ThreadId.make("thread-shell-laptop"),
      title: "Laptop-only work",
      updatedAt: "2026-12-22T00:03:00.000Z",
    }),
    makeThreadShellFixture({
      environmentId: ENVIRONMENT_ID,
      id: ThreadId.make("thread-shell-archived"),
      title: "Archived release notes",
      updatedAt: "2026-12-22T00:02:00.000Z",
      archivedAt: "2026-12-22T00:02:30.000Z",
    }),
  ];
}

vi.mock("react-native", async () => {
  const React = await import("react");
  const Slot = React.forwardRef(
    (props: { readonly children?: ReactNode; readonly testID?: string }, ref: React.Ref<unknown>) =>
      React.createElement("div", { ref, "data-testid": props.testID }, props.children),
  );
  const Pressable = ({
    children,
    accessibilityLabel,
    accessibilityRole,
    accessibilityState,
    className,
    disabled,
    onPress,
    testID,
  }: {
    readonly children?: ReactNode;
    readonly accessibilityLabel?: string;
    readonly accessibilityRole?: string;
    readonly accessibilityState?: {
      readonly expanded?: boolean;
      readonly selected?: boolean;
      readonly checked?: boolean;
    };
    readonly className?: string;
    readonly disabled?: boolean;
    readonly onPress?: () => void;
    readonly testID?: string;
  }) =>
    React.createElement(
      "div",
      {
        role: accessibilityRole ?? "button",
        "aria-label": accessibilityLabel,
        "data-class": className,
        "data-testid": testID,
        "aria-expanded":
          accessibilityState?.expanded === undefined
            ? undefined
            : String(accessibilityState.expanded),
        "aria-selected":
          accessibilityState?.selected === undefined
            ? undefined
            : String(accessibilityState.selected),
        "aria-checked":
          accessibilityState?.checked === undefined
            ? undefined
            : String(accessibilityState.checked),
        "aria-disabled": disabled ? "true" : undefined,
        onClick: disabled ? undefined : onPress,
      },
      children,
    );
  return {
    AccessibilityInfo: {
      announceForAccessibility() {},
      isReduceMotionEnabled: async () => false,
      addEventListener: () => ({ remove() {} }),
    },
    Animated: {
      Value: class {
        public value = 1;
        setValue(next: number) {
          this.value = next;
        }
        stopAnimation() {}
        interpolate() {
          return 0;
        }
      },
      View: Slot,
      timing: () => ({ start: () => {}, stop: () => {} }),
      spring: () => ({ start: () => {} }),
    },
    Image: (props: { readonly testID?: string }) =>
      React.createElement("img", { alt: "", "data-testid": props.testID }),
    View: Slot,
    ScrollView: Slot,
    Text: ({ children }: { readonly children?: ReactNode }) =>
      React.createElement("span", null, children),
    Pressable,
    AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
    Linking: { openURL: async () => {} },
    Platform: { OS: "ios" },
    Alert: { alert() {}, prompt() {} },
    StyleSheet: {
      create: <T,>(styles: T) => styles,
      flatten: <T,>(style: T) => style,
    },
  };
});

vi.mock("react-native-svg", async () => {
  const React = await import("react");
  const Slot = ({ children }: { readonly children?: ReactNode }) =>
    React.createElement(React.Fragment, null, children);
  const Leaf = () => null;
  return {
    default: Slot,
    Svg: Slot,
    Circle: Leaf,
    ClipPath: Slot,
    Defs: Slot,
    Ellipse: Leaf,
    G: Slot,
    LinearGradient: Slot,
    Mask: Slot,
    Path: Leaf,
    RadialGradient: Slot,
    Rect: Leaf,
    Stop: Leaf,
  };
});

vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ bottom: 0, top: 0, left: 0, right: 0 }),
}));

vi.mock("expo-clipboard", () => ({ setStringAsync: async () => true }));
vi.mock("../../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock("expo-secure-store", () => {
  const values = new Map<string, string>();
  return {
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    deleteItemAsync: async (key: string) => {
      values.delete(key);
    },
    getItemAsync: async (key: string) => values.get(key) ?? null,
    setItemAsync: async (key: string, value: string) => {
      values.set(key, value);
    },
  };
});

vi.mock("./botMascotPlushAssets", () => ({
  getBotMascotPlushAssetSource: (shape: string, glaze: string) => ({
    uri: `plush:${shape}:${glaze}`,
  }),
}));

vi.mock("./BotMascot", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./BotMascot")>();
  const React = await import("react");
  const BotMascotMock = (props: {
    readonly testID?: string;
    readonly botId?: string | null;
    readonly avatarId?: string | null;
    readonly state?: string;
    readonly activity?: string;
    readonly allowBlush?: boolean;
  }) => {
    const lookup = React.useContext(actual.BotMascotCoordinatorContext);
    const avatarId = props.avatarId ?? props.botId ?? "";
    const snapshot = lookup?.snapshot ?? null;
    const environmentId = lookup?.environmentId ?? null;
    const coordinatorBot =
      environmentId !== null && snapshot !== null && avatarId.length > 0
        ? (snapshot.bots[`${environmentId}:${avatarId}`] ?? null)
        : null;
    const transfer = snapshot?.starTransfer ?? null;
    const celebration = coordinatorBot?.celebration ?? null;
    const handoff = coordinatorBot?.handoff ?? null;
    return React.createElement("div", {
      "data-testid": props.testID ?? "bot-mascot",
      "data-avatar-id": avatarId,
      "data-state": props.state,
      "data-activity": props.activity ?? "focus",
      "data-blush": props.allowBlush === true || celebration !== null ? "true" : "false",
      "data-transfer": transfer === null ? "" : `${transfer.fromBotId}->${transfer.toBotId}`,
      "data-transfer-direction": transfer?.direction ?? "",
      "data-celebration": celebration?.refId ?? "",
      "data-handoff-mode": handoff?.mode ?? "",
      "data-handoff-direction": handoff?.direction ?? "",
      "data-handoff-role": handoff?.role ?? "",
    });
  };
  return {
    ...actual,
    BotMascot: BotMascotMock,
  };
});

vi.mock("../../components/ui/useControlTheme", () => ({
  useControlTheme: () => ({ colorScheme: "light", colors: {} }),
}));

vi.mock("@react-navigation/native", () => ({
  useIsFocused: () => true,
  usePreventRemove: (enabled: boolean) => {
    mocks.preventRemove.prevented = enabled;
  },
  useNavigation: () => ({
    navigate: (name: string, params: unknown) => {
      mocks.navigations.push({ name, params });
    },
    dispatch: () => {},
    goBack: () => {},
  }),
  StackActions: {
    replace: (name: string, params: unknown) => ({ type: "replace", name, params }),
  },
}));

vi.mock("@effect/atom-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@effect/atom-react")>()),
  useAtomValue: () => null,
}));

vi.mock("../../components/ui/AppActivityIndicator", () => ({
  AppActivityIndicator: () => null,
}));

vi.mock("../../components/ui/AppText", async () => {
  const React = await import("react");
  return {
    AppText: ({ children }: { readonly children?: ReactNode }) =>
      React.createElement("span", null, children),
    AppTextInput: (props: {
      readonly accessibilityLabel?: string;
      readonly value?: string;
      readonly onChangeText?: (value: string) => void;
    }) =>
      React.createElement("input", {
        "aria-label": props.accessibilityLabel,
        value: props.value ?? "",
        onChange: (event: { readonly currentTarget: { readonly value: string } }) =>
          props.onChangeText?.(event.currentTarget.value),
      }),
  };
});

vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));

vi.mock("../../components/ui/Button", async () => {
  const React = await import("react");
  const actual = await vi.importActual<typeof import("../../components/ui/Button")>(
    "../../components/ui/Button",
  );
  const minHeightOf = (className: string | undefined): number | undefined => {
    if (className === undefined) return undefined;
    const bracket = /(?:^|\s)min-h-\[(\d+)px\]/.exec(className);
    if (bracket !== null) return Number(bracket[1]);
    if (/(?:^|\s)min-h-10(?:\s|$)/.test(className)) return 40;
    return undefined;
  };
  return {
    Button: (props: {
      readonly label?: string;
      readonly accessibilityLabel?: string;
      readonly disabled?: boolean;
      readonly loading?: boolean;
      readonly onPress?: () => void;
      readonly size?: "default" | "compact";
    }) => {
      const rendered = actual.Button(
        props as unknown as Parameters<typeof actual.Button>[0],
      ) as React.ReactElement<{ readonly className?: string }>;
      const minHeight = minHeightOf(rendered.props.className);
      return React.createElement(
        "button",
        {
          type: "button",
          disabled: Boolean(props.disabled || props.loading),
          "aria-label": props.accessibilityLabel ?? props.label,
          ...(minHeight === undefined ? {} : { style: { minHeight: `${minHeight}px` } }),
          onClick: props.onPress,
        },
        props.label,
      );
    },
  };
});

vi.mock("../../components/ui/Chip", async () => {
  const React = await import("react");
  return {
    Chip: (props: {
      readonly label: string;
      readonly accessibilityLabel?: string;
      readonly selected?: boolean;
      readonly disabled?: boolean;
      readonly onPress?: () => void;
    }) =>
      props.onPress === undefined
        ? React.createElement("span", null, props.label)
        : React.createElement(
            "button",
            {
              type: "button",
              "aria-label": props.accessibilityLabel ?? props.label,
              "aria-pressed": props.selected ? "true" : "false",
              disabled: props.disabled,
              onClick: props.onPress,
            },
            props.label,
          ),
  };
});

vi.mock("../../components/ui/Dialog", () => ({
  confirm: (request: {
    readonly title: string;
    readonly message: string;
    readonly confirmText: string;
    readonly destructive?: boolean;
    readonly onConfirm: () => void;
  }) => {
    mocks.confirmRequests.push(request);
  },
  alert: () => {},
  choose: async () => {},
  prompt: () => {},
  Host: () => null,
}));

vi.mock("../../components/ui/EmptyState", async () => {
  const React = await import("react");
  return {
    EmptyState: ({ title, detail }: { readonly title: string; readonly detail?: string }) =>
      React.createElement("div", null, title, detail ?? null),
  };
});

vi.mock("../../components/ui/Menu", async () => {
  const React = await import("react");
  return {
    Menu: ({ children }: { readonly children?: ReactNode }) =>
      React.createElement("div", null, children),
  };
});

vi.mock("../../components/ui/Notice", async () => {
  const React = await import("react");
  return {
    Notice: ({ message }: { readonly message: string }) =>
      React.createElement("div", { role: "alert" }, message),
  };
});

vi.mock("../../components/ui/Sheet", async () => {
  const React = await import("react");
  return {
    Sheet: (props: { readonly title: string; readonly children?: ReactNode }) =>
      React.createElement("div", { "aria-label": props.title }, props.children),
  };
});

vi.mock("../../components/ui/SheetScrollView", async () => {
  const React = await import("react");
  return {
    SheetScrollView: ({ children }: { readonly children?: ReactNode }) =>
      React.createElement("div", null, children),
  };
});

vi.mock("../../components/ui/ThemedSwitch", () => ({ ThemedSwitch: () => null }));

vi.mock("../../components/ui/AppBar", async () => {
  const React = await import("react");
  return {
    AppBar: (props: {
      readonly actions?: ReadonlyArray<{
        readonly accessibilityLabel: string;
        readonly disabled?: boolean;
        readonly onPress?: () => void;
      }>;
    }) =>
      React.createElement(
        "div",
        { "data-testid": "app-bar" },
        (props.actions ?? []).map((action) =>
          React.createElement(
            "button",
            {
              key: action.accessibilityLabel,
              type: "button",
              "aria-label": action.accessibilityLabel,
              disabled: action.disabled,
              onClick: action.onPress,
            },
            action.accessibilityLabel,
          ),
        ),
      ),
  };
});

vi.mock("../../state/session", () => ({
  useEnvironmentScope: () => mocks.canOperate,
  useEnvironmentScopeDenied: () => false,
  readEnvironmentScope: () => mocks.canOperate,
  usePreparedConnection: () => mocks.preparedConnection,
}));

vi.mock("../settings/McpCatalogSheet", () => ({
  useMcpServerCatalogSheet: (options: { readonly onFormOpenChange?: (open: boolean) => void }) => {
    mocks.catalogOptions = options;
    return {
      openCatalog: () => {},
      openForm: (prefill: unknown) => {
        mocks.catalogFormOpens.push(prefill);
        options.onFormOpenChange?.(true);
      },
      openCustomUrl: () => {
        mocks.customUrlOpens += 1;
        options.onFormOpenChange?.(true);
      },
      sheet: null,
    };
  },
}));

vi.mock("../settings/SettingsToolsRouteScreen", () => ({
  useAddedServerSignIn: () => ({
    added: () => {},
    start: () => {},
    sheet: null,
  }),
}));

vi.mock("../../state/entities", () => ({
  useProjects: () => [],
  useDestinationThreadShells: () => mocks.threadShells,
  useEnvironmentServerConfig: () => ({
    providers: [],
    environment: { capabilities: { bots: true } },
  }),
  useServerConfigs: () => new Map(),
}));

vi.mock("../../state/workspace", () => ({
  useWorkspaceEnvironments: () => mocks.environments,
}));

vi.mock("../../state/use-thread-detail", () => ({
  useQuietVisibleTurnItems: (
    ref: { readonly environmentId?: unknown; readonly threadId?: unknown } | null,
  ) =>
    ref === null || ref === undefined
      ? []
      : (mocks.turnItemsByThreadKey[`${String(ref.environmentId)}:${String(ref.threadId)}`] ?? []),
}));

vi.mock("../../state/server", () => ({
  serverEnvironment: { configValueAtom: () => ({}) },
}));

vi.mock("../../state/shell", () => ({
  shellEnvironment: { openInEditor: {} },
}));

vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => async () => undefined,
}));

vi.mock("../../lib/clock", () => ({
  useNowAfter: () => Date.parse("2026-12-22T00:00:00.000Z"),
}));

vi.mock("../home/useThreadListActions", () => ({
  useThreadListActions: () => ({}),
}));

vi.mock("../layout/AdaptiveWorkspaceLayout", () => ({
  useAdaptiveWorkspaceLayout: () => ({ toggleAuxiliaryPane: () => {} }),
  useWorkspacePaneState: () => ({
    panes: { auxiliaryPaneVisible: false, contentPaneWidth: 0 },
  }),
}));

vi.mock("../layout/workspace/useAndroidWorkspaceNavigation", () => ({
  useWorkspaceBackNavigation: () => () => {},
}));

vi.mock("../threads/ThreadGitControls", () => ({
  useThreadGitMenuDefinition: () => null,
  threadTerminalMenu: () => null,
}));

vi.mock("../threads/CustomSnoozeSheet", () => ({
  CustomSnoozeSheet: () => null,
}));

vi.mock("../threads/use-thread-list-now", () => ({
  useThreadListNow: () => "2026-12-22T00:00:00.000Z",
}));

vi.mock("../threads/thread-inspector-navigation", () => ({
  useOpenThread: () => () => {},
}));

vi.mock("../settings/components/SettingsScreen", async () => {
  const React = await import("react");
  return {
    SettingsScreen: ({ children }: { readonly children?: ReactNode }) =>
      React.createElement("div", null, children),
  };
});

vi.mock("./groups/BotGroupRoomView", () => ({ BotGroupRoomView: () => null }));

vi.mock("./useMobileBots", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./useMobileBots")>();
  const emptyTemplates = {
    templates: [],
    customTemplates: [],
    loading: false,
    error: null,
    disabled: false,
    refresh: () => {},
    saveTemplate: async () => null,
    deleteTemplate: async () => null,
  };
  return {
    ...actual,
    useBotHome: () => mocks.home,
    useMobileBots: () => mocks.botList,
    useBotMemory: () => mocks.memory,
    useBotTemplates: () => mocks.botTemplates ?? emptyTemplates,
    useThreadBotHomeTarget: () => null,
    useThreadBotHandoff: () => mocks.threadBotHandoff,
  };
});

import { BotHomeScreen } from "./BotHomeScreen";
import { BotSectionScreen } from "./BotSettingsScreen";
import { ThreadHeader } from "../threads/ThreadHeader";
import { makeThreadShellFixture } from "../../test-fixtures";

function writeIntent(overrides: Partial<BotHomeWriteIntentView> = {}): BotHomeWriteIntentView {
  return {
    intentId: "intent-pending",
    botId: BOT_ID,
    path: "MEMORY.md",
    baseVersion: 2,
    content: "pending memory",
    clientRequestId: "req-pending",
    status: "pending",
    source: "mcp",
    attemptCount: 1,
    conflictReason: null,
    lastError: null,
    committedRevision: null,
    executionEnvironmentId: ENVIRONMENT_ID,
    executionEpoch: 1,
    createdAt: "2026-12-22T00:00:00.000Z",
    updatedAt: "2026-12-22T00:00:00.000Z",
    committedAt: null,
    ...overrides,
  };
}

function botHomeFixture(overrides: Record<string, unknown> = {}) {
  const noop = () => {};
  const asyncNoop = async () => null;
  return {
    abandonHomeWriteIntent: asyncNoop,
    acceptSuggestion: asyncNoop,
    actions: [],
    addItemComment: asyncNoop,
    answerWait: asyncNoop,
    applyImport: asyncNoop,
    automations: [],
    backupManifest: null,
    backupVerification: null,
    bot: {
      botId: BOT_ID,
      name: "Alpha",
      templateId: null,
      status: "active",
      pausedAt: null,
      activeEpoch: 1,
      defaultMachine: null,
      projectBindings: [],
      mascot: null,
      createdAt: "2026-12-22T00:00:00.000Z",
      updatedAt: "2026-12-22T00:00:00.000Z",
    },
    cancelSwitch: asyncNoop,
    closeSideChat: asyncNoop,
    closedHomeWriteIntents: [],
    comments: {},
    connectConnector: asyncNoop,
    connectorAccounts: [],
    startLarkQr: asyncNoop,
    pollLarkQr: asyncNoop,
    cancelLarkQr: asyncNoop,
    setupTelegramBot: undefined,
    coordinatorStatus: null,
    createBackup: asyncNoop,
    createGroup: asyncNoop,
    createGroupThread: asyncNoop,
    createItem: asyncNoop,
    disabled: false,
    disconnectConnector: asyncNoop,
    dismissSuggestion: asyncNoop,
    ensureChatReady: asyncNoop,
    error: null,
    groupMessages: [],
    groupMessagesError: null,
    groupMessagesHasMoreOlder: false,
    groupMessagesLoading: false,
    groupRunStop: null,
    groupThreads: [],
    groupThreadsCursor: null,
    groupThreadsError: null,
    groupThreadsLoading: false,
    groups: [],
    handBackThread: asyncNoop,
    handOffThread: asyncNoop,
    homeAuthorityRebind: null,
    homeChat: null,
    homeWriteIntents: [],
    importApplyResult: null,
    importPlan: null,
    inspectThreadControl: asyncNoop,
    items: [],
    lastTidyRevisionId: null,
    loadClosedHomeWriteIntents: asyncNoop,
    loadEarlierGroupMessages: asyncNoop,
    loadMoreGroupThreads: asyncNoop,
    loading: false,
    moveBot: asyncNoop,
    needsYou: 0,
    now: null,
    openHomeChat: asyncNoop,
    openSideChat: asyncNoop,
    planImport: asyncNoop,
    proactive: null,
    rebindHomeAuthority: asyncNoop,
    recheckAction: asyncNoop,
    reconfirmCoordinator: asyncNoop,
    refresh: noop,
    resetHomeChat: asyncNoop,
    restoreBackup: asyncNoop,
    retryHomeWriteIntent: asyncNoop,
    runAutomationNow: asyncNoop,
    runProactiveNow: asyncNoop,
    saveProactive: asyncNoop,
    selectGroup: noop,
    selectGroupThread: noop,
    selectedGroupId: null,
    selectedGroupThreadId: null,
    sendGroupMessage: asyncNoop,
    setAutomationEnabled: asyncNoop,
    setBotStatus: asyncNoop,
    sideChats: [],
    stopGroupRun: asyncNoop,
    stopWorker: asyncNoop,
    suggestions: [],
    takeOverThread: asyncNoop,
    threadControl: null,
    undeliveredResults: [],
    undoLastTidy: asyncNoop,
    updateBotProfile: asyncNoop,
    updateItem: asyncNoop,
    upsertAutomation: asyncNoop,
    verifyBackup: asyncNoop,
    waits: [],
    workerBindingId: () => null,
    workerIds: {},
    workers: [],
    ...overrides,
  };
}

function botActionFixture(overrides: Record<string, unknown> = {}) {
  return {
    actionId: "action-1",
    operationId: "operation-1",
    stepKey: "deliver",
    commandType: "worker.dispatch",
    commandId: "command-1",
    runId: null,
    targetEnvironmentId: String(ENVIRONMENT_ID),
    targetThreadId: String(THREAD_ID),
    status: "accepted",
    attemptNumber: 1,
    lastError: null,
    createdAt: "2026-12-22T00:00:01.000Z",
    updatedAt: "2026-12-22T00:00:01.000Z",
    ...overrides,
  };
}

function botChatFixture() {
  return {
    chatId: "chat-home",
    botId: String(BOT_ID),
    kind: "home",
    title: "Home",
    status: "open",
    parentChatId: null,
    createdEpoch: 1,
    environmentId: ENVIRONMENT_ID,
    threadId: THREAD_ID,
    locationState: "ready",
    createdAt: "2026-12-22T00:00:00.000Z",
    updatedAt: "2026-12-22T00:00:00.000Z",
    archivedAt: null,
    closedAt: null,
  };
}

function configureBotHomeMocks(input: {
  readonly canOperate: boolean;
  readonly intents?: ReadonlyArray<BotHomeWriteIntentView>;
  readonly closedIntents?: ReadonlyArray<BotHomeWriteIntentView>;
}) {
  mocks.canOperate = input.canOperate;
  mocks.confirmRequests = [];
  mocks.navigations = [];
  mocks.preventRemove.prevented = false;
  mocks.turnItemsByThreadKey = {};
  mocks.catalogOptions = null;
  mocks.catalogFormOpens = [];
  mocks.customUrlOpens = 0;
  mocks.threadShells = threadShellFixtures();
  mocks.home = botHomeFixture({
    homeWriteIntents: input.intents ?? [],
    closedHomeWriteIntents: input.closedIntents ?? [],
  });
  mocks.botList = {
    bots: [],
    folders: [],
    refresh: () => {},
    upsertFolder: async () => null,
    deleteFolder: async () => null,
  };
  mocks.botTemplates = {
    templates: [],
    customTemplates: [],
    loading: false,
    error: null,
    disabled: false,
    refresh: () => {},
    saveTemplate: async () => null,
    deleteTemplate: async () => null,
  };
  mocks.environments = [
    {
      environmentId: ENVIRONMENT_ID,
      environmentLabel: "Studio Mac",
      isEnabled: true,
      connectionState: "connected",
    },
    {
      environmentId: OTHER_ENVIRONMENT_ID,
      environmentLabel: "Laptop",
      isEnabled: true,
      connectionState: "connected",
    },
  ];
  mocks.preparedConnection = { _tag: "None" };
  mocks.memory = {
    file: null,
    draft: "",
    setDraft: () => {},
    revisions: [],
    loading: false,
    saving: false,
    undoingRevision: null,
    error: null,
    conflict: null,
    refresh: () => {},
    save: async () => null,
    undo: async () => null,
  };
  mocks.threadBotHandoff = {
    bots: [],
    handOffThread: async () => null,
  };
}

async function mountScreen(create: () => ReturnType<typeof createElement>) {
  const reactGlobal = globalThis as typeof globalThis & {
    IS_REACT_ACT_ENVIRONMENT?: boolean;
  };
  const previousAct = reactGlobal.IS_REACT_ACT_ENVIRONMENT;
  reactGlobal.IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const cleanup = async () => {
    try {
      await act(async () => root.unmount());
    } finally {
      host.remove();
      reactGlobal.IS_REACT_ACT_ENVIRONMENT = previousAct;
    }
  };
  const renderScreen = async () => {
    await act(async () => {
      root.render(create());
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });
  };
  try {
    await act(async () => {
      root.render(create());
    });
    await act(async () => {
      await Promise.resolve();
    });
    return { host, cleanup, rerender: renderScreen };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

async function mountBotHome() {
  return mountScreen(() =>
    createElement(BotHomeScreen, {
      route: {
        key: "BotHome",
        name: "BotHome",
        params: { botId: String(BOT_ID), environmentId: String(ENVIRONMENT_ID) },
      },
    } as unknown as Parameters<typeof BotHomeScreen>[0]),
  );
}

async function mountBotSection(section: string, extra: Record<string, unknown> = {}) {
  return mountScreen(() =>
    createElement(BotSectionScreen, {
      route: {
        key: "BotSection",
        name: "BotSection",
        params: {
          botId: String(BOT_ID),
          environmentId: String(ENVIRONMENT_ID),
          section,
          ...extra,
        },
      },
    } as unknown as Parameters<typeof BotSectionScreen>[0]),
  );
}

function homeWriteIntentsCard(host: HTMLElement): HTMLElement {
  const heading = [...host.querySelectorAll("span")].find(
    (element) => element.textContent === "Pending Home writes",
  );
  expect(heading).toBeDefined();
  const card = heading!.parentElement?.parentElement;
  expect(card).not.toBeNull();
  return card!;
}

function rowContaining(container: HTMLElement, text: string, stopAt: HTMLElement): HTMLElement {
  const content = [...container.querySelectorAll("span")].find(
    (element) => element.textContent === text,
  );
  expect(content).toBeDefined();
  let node = content!.parentElement;
  while (node !== null && node !== stopAt && node.parentElement !== stopAt) {
    node = node.parentElement;
  }
  expect(node).not.toBeNull();
  expect(node).not.toBe(stopAt);
  return node!;
}

function buttonsWithText(root: ParentNode, label: string): HTMLButtonElement[] {
  return [...root.querySelectorAll("button")].filter(
    (button) => button.textContent === label,
  ) as HTMLButtonElement[];
}

function profileAppearanceCard(host: HTMLElement): HTMLElement {
  const heading = [...host.querySelectorAll("span")].find(
    (element) => element.textContent === "Profile",
  );
  expect(heading).toBeDefined();
  const card = heading!.parentElement?.parentElement;
  expect(card).not.toBeNull();
  return card!;
}

async function changeInput(target: Element | null | undefined, value: string) {
  expect(target).toBeDefined();
  const input = target as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function clickElement(target: Element | null | undefined) {
  expect(target).toBeDefined();
  await act(async () => {
    (target as HTMLElement).click();
    for (let index = 0; index < 6; index += 1) await Promise.resolve();
  });
}

function expectNoUndoPromise(copy: string) {
  expect(copy).toContain("only stops retries");
  expect(copy).not.toMatch(/\b(restore|revert|roll back)\b/i);
  expect(copy.replace(/cannot change or undo/gi, "")).not.toMatch(/\bundo\b/i);
  expect(copy).not.toMatch(/\b(can|will|to)\s+(undo|restore|revert|roll back)\b/i);
}

describe("mobile Bot Home write intents render", () => {
  it("renders pending and conflict Home writes with retry disabled on conflict and a read-only closed history", async () => {
    configureBotHomeMocks({
      canOperate: true,
      intents: [
        writeIntent(),
        writeIntent({
          intentId: "intent-conflict",
          content: "conflict memory",
          status: "conflict",
          conflictReason: "Version conflict: latest revision is 3.",
        }),
      ],
      closedIntents: [
        writeIntent({
          intentId: "intent-committed",
          content: "committed memory",
          status: "committed",
          committedRevision: 4,
        }),
        writeIntent({
          intentId: "intent-rejected",
          content: "rejected memory",
          status: "rejected",
          lastError:
            "abandoned_by_owner: not needed; commit status could not be verified (提交状态未能核实): timeout",
        }),
      ],
    });
    const mounted = await mountBotSection("advanced");
    try {
      const card = homeWriteIntentsCard(mounted.host);
      expect(card.textContent).toContain("Pending Home writes");

      const pendingRow = rowContaining(card, "pending memory", card);
      const pendingRetry = buttonsWithText(pendingRow, "Retry");
      const pendingAbandon = buttonsWithText(pendingRow, "Abandon change");
      expect(pendingRetry).toHaveLength(1);
      expect(pendingRetry[0]!.disabled).toBe(false);
      expect(pendingAbandon).toHaveLength(1);
      expect(pendingAbandon[0]!.disabled).toBe(false);
      expect(pendingRow.querySelectorAll("button")).toHaveLength(2);
      expect(pendingRow.textContent).toContain(botHomeWriteIntentAbandonCopy());
      expectNoUndoPromise(botHomeWriteIntentAbandonCopy());
      expect(pendingRow.textContent).not.toMatch(/\b(overwrite|force|replace)\b/i);

      const conflictRow = rowContaining(card, "conflict memory", card);
      const conflictRetry = buttonsWithText(conflictRow, "Retry");
      const conflictAbandon = buttonsWithText(conflictRow, "Abandon change");
      expect(conflictRetry).toHaveLength(1);
      expect(conflictRetry[0]!.disabled).toBe(true);
      expect(conflictAbandon).toHaveLength(1);
      expect(conflictAbandon[0]!.disabled).toBe(false);
      expect(conflictRow.textContent).toContain(
        botHomeWriteIntentConflictReasonBody("Version conflict: latest revision is 3."),
      );
      expect(conflictRow.querySelectorAll("button")).toHaveLength(2);
      expect(conflictRow.textContent).not.toContain("Overwrite Home");
      expect(conflictRow.textContent).not.toMatch(/\b(overwrite|force|replace)\b/i);

      await act(async () => {
        pendingAbandon[0]!.click();
      });
      expect(mocks.confirmRequests).toHaveLength(1);
      const confirmation = mocks.confirmRequests[0]!;
      expect(confirmation.title).toBe("Abandon change");
      expect(confirmation.message).toBe(botHomeWriteIntentAbandonCopy());
      expectNoUndoPromise(confirmation.message);

      const closedToggle = card.querySelector('[aria-label="Recently closed"]');
      expect(closedToggle).not.toBeNull();
      await act(async () => {
        (closedToggle as HTMLElement).click();
      });
      const closedRegion = closedToggle!.nextElementSibling as HTMLElement | null;
      expect(closedRegion).not.toBeNull();
      expect(closedRegion!.textContent).toContain("Read-only history of Home writes");
      expect(closedRegion!.querySelectorAll("button")).toHaveLength(0);
      expect(buttonsWithText(closedRegion!, "Retry")).toHaveLength(0);
      expect(buttonsWithText(closedRegion!, "Abandon change")).toHaveLength(0);

      const committedRow = rowContaining(closedRegion!, "committed memory", closedRegion!);
      expect(committedRow.textContent).toContain("Committed to Home at revision 4.");
      expect(committedRow.querySelectorAll("button")).toHaveLength(0);

      const rejectedRow = rowContaining(closedRegion!, "rejected memory", closedRegion!);
      expect(rejectedRow.textContent).toContain(
        "Commit status could not be verified. Check Home before writing again; this change may already be there.",
      );
      expect(rejectedRow.textContent).toContain("提交状态未能核实");
      expect(rejectedRow.textContent).toContain("You stopped retrying this write.");
      expect(rejectedRow.querySelectorAll("button")).toHaveLength(0);
    } finally {
      await mounted.cleanup();
    }
  });

  it("renders pending Home writes read-only without operate permission", async () => {
    configureBotHomeMocks({
      canOperate: false,
      intents: [
        writeIntent(),
        writeIntent({
          intentId: "intent-conflict",
          content: "conflict memory",
          status: "conflict",
          conflictReason: "Version conflict: latest revision is 3.",
        }),
      ],
      closedIntents: [
        writeIntent({
          intentId: "intent-committed",
          content: "committed memory",
          status: "committed",
          committedRevision: 4,
        }),
      ],
    });
    const mounted = await mountBotSection("advanced");
    try {
      const card = homeWriteIntentsCard(mounted.host);
      expect(card.textContent).toContain("Pending Home writes");
      expect(card.textContent).toContain("Refresh");
      for (const content of ["pending memory", "conflict memory"]) {
        const row = rowContaining(card, content, card);
        expect(row.textContent).toContain(
          "Retrying or abandoning a write needs permission to operate this environment.",
        );
        expect(row.querySelectorAll("button")).toHaveLength(0);
        expect(buttonsWithText(row, "Retry")).toHaveLength(0);
        expect(buttonsWithText(row, "Abandon change")).toHaveLength(0);
      }
      expect(mocks.confirmRequests).toHaveLength(0);
    } finally {
      await mounted.cleanup();
    }
  });
});

describe("mobile chat header bot entry render", () => {
  it("renders the bot workspace entry only for a permitted bot thread in the same environment", () => {
    const gitControls = {
      environmentId: ENVIRONMENT_ID,
      threadId: THREAD_ID,
      currentBranch: null,
      gitStatus: null,
      gitOperationLabel: null,
      onPull: async () => {},
      onRunAction: async () => null,
      canOpenTerminal: false,
      canOperateTerminal: false,
      canOpenFiles: false,
      projectScripts: [],
      terminalSessions: [],
      onOpenTerminal: () => {},
      onOpenNewTerminal: () => {},
      onRunProjectScript: async () => {},
    };
    const renderHeader = (options: {
      readonly canOperate: boolean;
      readonly botHomeTarget: {
        readonly botId: string;
        readonly environmentId?: string;
      } | null;
    }): string => {
      mocks.canOperate = options.canOperate;
      return renderToStaticMarkup(
        createElement(ThreadHeader, {
          title: "Thread",
          subtitle: "",
          gitControls,
          hasThreadCwd: false,
          cwd: null,
          inspectorMode: null,
          onOpenFilesInspector: () => {},
          botHomeTarget: options.botHomeTarget,
        }),
      );
    };
    const ownTarget = { botId: String(BOT_ID), environmentId: String(ENVIRONMENT_ID) };

    const permitted = renderHeader({ canOperate: true, botHomeTarget: ownTarget });
    expect(permitted).toContain('data-testid="app-bar"');
    expect(permitted).toContain('aria-label="Open bot workspace"');
    expect(permitted).toContain(">Open bot workspace</button>");

    expect(renderHeader({ canOperate: false, botHomeTarget: ownTarget })).not.toContain(
      "Open bot workspace",
    );
    expect(renderHeader({ canOperate: true, botHomeTarget: null })).not.toContain(
      "Open bot workspace",
    );
    expect(
      renderHeader({
        canOperate: true,
        botHomeTarget: {
          botId: String(BOT_ID),
          environmentId: String(OTHER_ENVIRONMENT_ID),
        },
      }),
    ).not.toContain("Open bot workspace");
  });

  it("shows Hand to Bot on an unbound native thread when active bots exist", () => {
    mocks.canOperate = true;
    mocks.threadBotHandoff = {
      bots: [
        {
          id: BOT_ID,
          name: "Alpha",
          status: "active",
          needsYou: 0,
          working: 0,
          createdAt: "2026-12-22T00:00:00.000Z",
          updatedAt: "2026-12-22T00:00:00.000Z",
        },
      ],
      handOffThread: async () => null,
    };
    const html = renderToStaticMarkup(
      createElement(ThreadHeader, {
        title: "Thread",
        subtitle: "",
        gitControls: {
          environmentId: ENVIRONMENT_ID,
          threadId: THREAD_ID,
          currentBranch: null,
          gitStatus: null,
          gitOperationLabel: null,
          onPull: async () => {},
          onRunAction: async () => null,
          canOpenTerminal: false,
          canOperateTerminal: false,
          canOpenFiles: false,
          projectScripts: [],
          terminalSessions: [],
          onOpenTerminal: () => {},
          onOpenNewTerminal: () => {},
          onRunProjectScript: async () => {},
        },
        hasThreadCwd: false,
        cwd: null,
        inspectorMode: null,
        onOpenFilesInspector: () => {},
        botHomeTarget: null,
      }),
    );
    expect(html).toContain('aria-label="Hand to Bot"');
    expect(html).not.toContain('aria-label="Open bot workspace"');
  });
});

describe("mobile worker stop and Home authority render", () => {
  it("renders a 44pt Stop button on an active worker row and invokes stopWorker", async () => {
    configureBotHomeMocks({ canOperate: true });
    const stopWorker = vi.fn(async () => ({
      ok: true as const,
      value: {
        stopped: true,
        workerId: "worker-1",
        threadId: THREAD_ID,
        runId: "run-1",
        status: "interrupted" as const,
      },
    }));
    mocks.home = botHomeFixture({
      stopWorker,
      workerIds: { [`${ENVIRONMENT_ID}:${THREAD_ID}`]: "worker-1" },
      workers: [
        {
          botId: BOT_ID,
          environmentId: ENVIRONMENT_ID,
          threadId: THREAD_ID,
          title: "Active worker",
          controlState: "bot_managed",
          controlVersion: 1,
          status: "running",
          latestRunId: "run-1",
        },
      ],
    });
    const mounted = await mountBotSection("advanced");
    try {
      const stopButton = mounted.host.querySelector('button[aria-label="Stop"]');
      expect(stopButton).not.toBeNull();
      expect(stopButton!.textContent).toBe("Stop");
      const minHeight = Number.parseFloat((stopButton as HTMLButtonElement).style.minHeight);
      expect(minHeight).toBeGreaterThanOrEqual(44);
      await act(async () => {
        (stopButton as HTMLButtonElement).click();
      });
      expect(stopWorker).toHaveBeenCalledWith({
        botId: BOT_ID,
        workerId: "worker-1",
        environmentId: ENVIRONMENT_ID,
        threadId: THREAD_ID,
      });
    } finally {
      await mounted.cleanup();
    }
  });

  it("separates main bot and worker mascot inputs without celebrating taken-over or unknown runs", async () => {
    configureBotHomeMocks({ canOperate: true });
    const unknownThread = ThreadId.make("thread-unknown");
    const takenOverFailedThread = ThreadId.make("thread-taken-failed");
    mocks.home = botHomeFixture({
      now: { needsYou: 0, working: 1, needs: [], passiveWaits: [] },
      workers: [
        {
          botId: BOT_ID,
          environmentId: ENVIRONMENT_ID,
          threadId: THREAD_ID,
          title: "Running worker",
          controlState: "bot_managed",
          controlVersion: 1,
          status: "running",
          latestRunId: "run-1",
        },
        {
          botId: BOT_ID,
          environmentId: ENVIRONMENT_ID,
          threadId: unknownThread,
          title: "Taken over unknown worker",
          controlState: "user_taken_over",
          controlVersion: 2,
          status: "unknown",
          latestRunId: "run-2",
        },
        {
          botId: BOT_ID,
          environmentId: ENVIRONMENT_ID,
          threadId: takenOverFailedThread,
          title: "Taken over failed worker",
          controlState: "user_taken_over",
          controlVersion: 3,
          status: "failed",
          latestRunId: "run-3",
        },
      ],
    });
    const running = await mountBotHome();
    try {
      const main = running.host.querySelector('[data-testid="bot-home-mascot"]');
      expect(main?.getAttribute("data-state")).toBe("working");
      expect(main?.getAttribute("data-activity")).toBe("dispatching");
      expect(main?.getAttribute("data-blush")).toBe("false");

      const worker = running.host.querySelector(
        `[data-testid="bot-home-worker-mascot-${THREAD_ID}"]`,
      );
      expect(worker?.getAttribute("data-state")).toBe("working");
      expect(worker?.getAttribute("data-activity")).toBe("focus");
      expect(worker?.getAttribute("data-blush")).toBe("false");
    } finally {
      await running.cleanup();
    }

    const advanced = await mountBotSection("advanced");
    try {
      const takenOver = advanced.host.querySelector(
        `[data-testid="bot-worker-mascot-${unknownThread}"]`,
      );
      expect(takenOver?.getAttribute("data-state")).toBe("paused");
      expect(takenOver?.getAttribute("data-blush")).toBe("false");

      const takenOverFailed = advanced.host.querySelector(
        `[data-testid="bot-worker-mascot-${takenOverFailedThread}"]`,
      );
      expect(takenOverFailed?.getAttribute("data-state")).toBe("paused");
      expect(takenOverFailed?.getAttribute("data-blush")).toBe("false");
    } finally {
      await advanced.cleanup();
    }

    configureBotHomeMocks({ canOperate: true });
    mocks.home = botHomeFixture({
      workers: [
        {
          botId: BOT_ID,
          environmentId: ENVIRONMENT_ID,
          threadId: THREAD_ID,
          title: "Failed worker",
          controlState: "bot_managed",
          controlVersion: 1,
          status: "failed",
          latestRunId: "run-4",
        },
      ],
    });
    const failed = await mountBotHome();
    try {
      const main = failed.host.querySelector('[data-testid="bot-home-mascot"]');
      expect(main?.getAttribute("data-state")).toBe("failed");
      expect(main?.getAttribute("data-activity")).toBe("focus");
      expect(main?.getAttribute("data-blush")).toBe("false");
    } finally {
      await failed.cleanup();
    }
    const failedAdvanced = await mountBotSection("advanced");
    try {
      const worker = failedAdvanced.host.querySelector(
        `[data-testid="bot-worker-mascot-${THREAD_ID}"]`,
      );
      expect(worker?.getAttribute("data-state")).toBe("failed");
      expect(worker?.getAttribute("data-activity")).toBe("focus");
      expect(worker?.getAttribute("data-blush")).toBe("false");
    } finally {
      await failedAdvanced.cleanup();
    }
  });

  it("prefills the recorded Home field from structured recordedHomeMachineId", async () => {
    configureBotHomeMocks({ canOperate: true });
    mocks.home = botHomeFixture({
      coordinatorStatus: {
        botId: BOT_ID,
        activeMachineId: "machine-active",
        activeEpoch: 1,
        status: "active",
        pendingSwitchId: null,
        recordedHomeMachineId: "machine-recorded",
        updatedAt: "2026-12-22T00:00:00.000Z",
      },
      error:
        "Bot bot-1 is homed on machine-old; bot.homeFile.write may only rewrite its Home on machine-old.",
    });
    const mounted = await mountBotSection("advanced");
    try {
      expect(mounted.host.querySelector('input[aria-label="Recorded Home machine id"]')).toBeNull();
      await clickElement(
        mounted.host.querySelector('[aria-label="Technical details for Home authority"]'),
      );
      const input = mounted.host.querySelector(
        'input[aria-label="Recorded Home machine id"]',
      ) as HTMLInputElement | null;
      expect(input).not.toBeNull();
      expect(input!.value).toBe("machine-recorded");
    } finally {
      await mounted.cleanup();
    }
  });
});

describe("mobile Bot Home profile and appearance render", () => {
  it("renders the Profile & Appearance card and preserves brand:star-c when only the name changes", async () => {
    const updateBotProfile = vi.fn(async () => ({ ok: true as const, value: {} }));
    configureBotHomeMocks({ canOperate: true });
    mocks.home = botHomeFixture({
      bot: { ...botHomeFixture().bot, name: "Alpha", mascot: "brand:star-c" },
      updateBotProfile,
    });
    const mounted = await mountBotSection("general");
    try {
      const card = profileAppearanceCard(mounted.host);
      expect(card.textContent).toContain("Profile");
      const starC = card.querySelector('[data-testid="bot-settings-mascot-star-c"]');
      expect(starC).not.toBeNull();
      expect(starC?.getAttribute("aria-label")).toBe("Chaos · Star-C");
      expect(starC?.getAttribute("aria-selected")).toBe("true");
      expect(starC?.getAttribute("data-class")).toContain("min-h-11");
      expect(starC?.getAttribute("data-class")).toContain("min-w-11");

      const nameInput = card.querySelector('input[aria-label="Name"]');
      expect(nameInput).not.toBeNull();
      expect((nameInput as HTMLInputElement).value).toBe("Alpha");
      await changeInput(nameInput, "Alpha Renamed");
      const save = buttonsWithText(card, "Save changes")[0];
      expect(save).toBeDefined();
      await clickElement(save);
      expect(updateBotProfile).toHaveBeenLastCalledWith({
        name: "Alpha Renamed",
        mascot: "brand:star-c",
      });
    } finally {
      await mounted.cleanup();
    }
  });

  it("preserves custom emoji mascots when only the name is edited", async () => {
    const updateBotProfile = vi.fn(async () => ({ ok: true as const, value: {} }));
    configureBotHomeMocks({ canOperate: true });
    mocks.home = botHomeFixture({
      bot: { ...botHomeFixture().bot, name: "Alpha", mascot: "🦊" },
      updateBotProfile,
    });
    const mounted = await mountBotSection("general");
    try {
      const card = profileAppearanceCard(mounted.host);
      await changeInput(card.querySelector('input[aria-label="Name"]'), "Fox");
      await clickElement(buttonsWithText(card, "Save changes")[0]);
      expect(updateBotProfile).toHaveBeenLastCalledWith({ name: "Fox", mascot: "🦊" });
    } finally {
      await mounted.cleanup();
    }
  });

  it("round-trips Star-C -> Ceramic -> Star-C cleanly in Settings", async () => {
    const updateBotProfile = vi.fn(async () => ({ ok: true as const, value: {} }));
    configureBotHomeMocks({ canOperate: true });
    mocks.home = botHomeFixture({
      bot: { ...botHomeFixture().bot, name: "Alpha", mascot: "brand:star-c" },
      updateBotProfile,
    });
    const mounted = await mountBotSection("general");
    try {
      const card = profileAppearanceCard(mounted.host);
      const starC = () => card.querySelector('[data-testid="bot-settings-mascot-star-c"]');
      const ceramic = () =>
        card.querySelector('[data-testid="bot-settings-mascot-material-ceramic"]');
      expect(starC()?.getAttribute("aria-selected")).toBe("true");
      await clickElement(ceramic());
      expect(starC()?.getAttribute("aria-selected")).toBe("false");
      expect(ceramic()?.getAttribute("aria-selected")).toBe("true");
      await clickElement(buttonsWithText(card, "Save changes")[0]);
      expect(updateBotProfile).toHaveBeenLastCalledWith({
        name: "Alpha",
        mascot: expect.stringMatching(/^ceramic:/),
      });

      await clickElement(starC());
      expect(starC()?.getAttribute("aria-selected")).toBe("true");
      expect(ceramic()?.getAttribute("aria-selected")).toBe("false");
      await clickElement(buttonsWithText(card, "Save changes")[0]);
      expect(updateBotProfile).toHaveBeenLastCalledWith({
        name: "Alpha",
        mascot: "brand:star-c",
      });
    } finally {
      await mounted.cleanup();
    }
  });
});

describe("mobile Bot Home coordinator and turn activity wiring", () => {
  it("attributes concurrent Worker A/B out-of-order reports strictly without cross-attribution", async () => {
    configureBotHomeMocks({ canOperate: true });
    const threadB = ThreadId.make("thread-b");
    const workerA = {
      botId: BOT_ID,
      environmentId: ENVIRONMENT_ID,
      threadId: THREAD_ID,
      title: "Worker A",
      controlState: "bot_managed",
      controlVersion: 1,
      status: "running",
      latestRunId: "run-a",
    };
    const workerB = {
      botId: BOT_ID,
      environmentId: ENVIRONMENT_ID,
      threadId: threadB,
      title: "Worker B",
      controlState: "bot_managed",
      controlVersion: 1,
      status: "running",
      latestRunId: "run-b",
    };
    const workerIds = {
      [`${String(ENVIRONMENT_ID)}:${String(THREAD_ID)}`]: "worker-a",
      [`${String(ENVIRONMENT_ID)}:${String(threadB)}`]: "worker-b",
    };
    const dispatchA = botActionFixture({
      actionId: "dispatch-a",
      workerId: "worker-a",
      delegationId: "delegation-a",
      itemId: "item-a",
      updatedAt: "2026-12-22T00:00:01.000Z",
    });
    const dispatchB = botActionFixture({
      actionId: "dispatch-b",
      workerId: "worker-b",
      delegationId: "delegation-b",
      itemId: "item-b",
      updatedAt: "2026-12-22T00:00:02.000Z",
    });
    const baseHome = botHomeFixture({
      workers: [workerA, workerB],
      workerIds,
      actions: [dispatchA, dispatchB],
      now: { needsYou: 0, working: 2, needs: [], passiveWaits: [] },
    });
    mocks.home = baseHome;
    const mounted = await mountBotHome();
    try {
      expect(
        mounted.host
          .querySelector('[data-testid="bot-home-mascot"]')
          ?.getAttribute("data-transfer"),
      ).toBe("");

      const reportB = botActionFixture({
        actionId: "report-b",
        commandType: "worker.report",
        status: "accepted",
        workerId: "worker-b",
        delegationId: "delegation-b",
        itemId: "item-b",
        reportKind: "completed",
        reportConfirmed: true,
        updatedAt: "2026-12-22T00:00:04.000Z",
      });
      const reportA = botActionFixture({
        actionId: "report-a",
        commandType: "worker.report",
        status: "accepted",
        workerId: "worker-a",
        delegationId: "delegation-a",
        itemId: "item-a",
        reportKind: "completed",
        reportConfirmed: true,
        updatedAt: "2026-12-22T00:00:03.000Z",
      });
      mocks.home = { ...baseHome, actions: [dispatchA, dispatchB, reportB, reportA] };
      await mounted.rerender();

      const main = mounted.host.querySelector('[data-testid="bot-home-mascot"]');
      expect(main?.getAttribute("data-transfer")).toBe("worker:worker-b->bot-1");
      expect(main?.getAttribute("data-transfer-direction")).toBe("to-main");
      expect(main?.getAttribute("data-celebration")).toBe("delegation:delegation-b");
      expect(main?.getAttribute("data-handoff-mode")).toBe("transfer");
      expect(main?.getAttribute("data-handoff-role")).toBe("receiver");

      const workerBAvatar = mounted.host.querySelector(
        `[data-testid="bot-home-worker-mascot-${String(threadB)}"]`,
      );
      const workerAAvatar = mounted.host.querySelector(
        `[data-testid="bot-home-worker-mascot-${String(THREAD_ID)}"]`,
      );
      expect(workerBAvatar?.getAttribute("data-handoff-mode")).toBe("transfer");
      expect(workerBAvatar?.getAttribute("data-handoff-role")).toBe("sender");
      expect(workerBAvatar?.getAttribute("data-handoff-direction")).toBe("to-main");
      expect(workerAAvatar?.getAttribute("data-handoff-mode")).toBe("");
      expect(workerAAvatar?.getAttribute("data-handoff-role")).toBe("");
    } finally {
      await mounted.cleanup();
    }
  });

  it("maps real subscribed turn items to searching, editing, running and reading with needs-you and paused preemption", async () => {
    configureBotHomeMocks({ canOperate: true });
    const threadSearch = ThreadId.make("thread-search");
    const threadEdit = ThreadId.make("thread-edit");
    const threadRun = ThreadId.make("thread-run");
    const threadRead = ThreadId.make("thread-read");
    const workers = [
      { threadId: threadSearch, title: "Search worker" },
      { threadId: threadEdit, title: "Edit worker" },
      { threadId: threadRun, title: "Run worker" },
      { threadId: threadRead, title: "Read worker" },
    ].map((entry) => ({
      botId: BOT_ID,
      environmentId: ENVIRONMENT_ID,
      threadId: entry.threadId,
      title: entry.title,
      controlState: "bot_managed",
      controlVersion: 1,
      status: "running",
      latestRunId: "run-1",
    }));
    const workerIds = Object.fromEntries(
      workers.map((worker) => [
        `${String(ENVIRONMENT_ID)}:${String(worker.threadId)}`,
        `worker-${String(worker.threadId)}`,
      ]),
    );
    mocks.turnItemsByThreadKey[`${String(ENVIRONMENT_ID)}:${String(THREAD_ID)}`] = [
      { item: { type: "file_change", status: "running", runId: "run-main" } },
    ];
    mocks.turnItemsByThreadKey[`${String(ENVIRONMENT_ID)}:${String(threadSearch)}`] = [
      { item: { type: "file_search", status: "running", runId: "run-1" } },
    ];
    mocks.turnItemsByThreadKey[`${String(ENVIRONMENT_ID)}:${String(threadEdit)}`] = [
      { item: { type: "file_change", status: "pending", runId: "run-1" } },
    ];
    mocks.turnItemsByThreadKey[`${String(ENVIRONMENT_ID)}:${String(threadRun)}`] = [
      { item: { type: "command_execution", status: "running", runId: "run-1" } },
    ];
    mocks.turnItemsByThreadKey[`${String(ENVIRONMENT_ID)}:${String(threadRead)}`] = [
      { item: { type: "dynamic_tool", toolName: "Read", status: "waiting", runId: "run-1" } },
    ];
    const workingHome = botHomeFixture({
      homeChat: botChatFixture(),
      workers,
      workerIds,
      now: { needsYou: 0, working: 1, needs: [], passiveWaits: [] },
    });
    mocks.home = workingHome;
    const mounted = await mountBotHome();
    try {
      expect(
        mounted.host
          .querySelector('[data-testid="bot-home-mascot"]')
          ?.getAttribute("data-activity"),
      ).toBe("editing");
      expect(
        mounted.host
          .querySelector(`[data-testid="bot-home-worker-mascot-${String(threadSearch)}"]`)
          ?.getAttribute("data-activity"),
      ).toBe("searching");
      expect(
        mounted.host
          .querySelector(`[data-testid="bot-home-worker-mascot-${String(threadEdit)}"]`)
          ?.getAttribute("data-activity"),
      ).toBe("editing");
      expect(
        mounted.host
          .querySelector(`[data-testid="bot-home-worker-mascot-${String(threadRun)}"]`)
          ?.getAttribute("data-activity"),
      ).toBe("running");
      expect(
        mounted.host
          .querySelector(`[data-testid="bot-home-worker-mascot-${String(threadRead)}"]`)
          ?.getAttribute("data-activity"),
      ).toBe("reading");
    } finally {
      await mounted.cleanup();
    }

    mocks.home = { ...workingHome, needsYou: 1 };
    const needsYou = await mountBotHome();
    try {
      const main = needsYou.host.querySelector('[data-testid="bot-home-mascot"]');
      expect(main?.getAttribute("data-state")).toBe("needs-you");
      expect(main?.getAttribute("data-activity")).toBe("focus");
    } finally {
      await needsYou.cleanup();
    }

    mocks.home = {
      ...workingHome,
      bot: { ...workingHome.bot, status: "paused" },
    };
    const paused = await mountBotHome();
    try {
      const main = paused.host.querySelector('[data-testid="bot-home-mascot"]');
      expect(main?.getAttribute("data-state")).toBe("paused");
      expect(main?.getAttribute("data-activity")).toBe("focus");
    } finally {
      await paused.cleanup();
    }
  });

  it("renders quiet completed or reported worker rows from confirmed reports, never as running", async () => {
    configureBotHomeMocks({ canOperate: true });
    const workerIds = {
      [`${String(ENVIRONMENT_ID)}:${String(THREAD_ID)}`]: "worker-a",
    };
    const worker = {
      botId: BOT_ID,
      environmentId: ENVIRONMENT_ID,
      threadId: THREAD_ID,
      title: "Reported worker",
      controlState: "bot_managed",
      controlVersion: 1,
      status: "completed",
      latestRunId: "run-a",
    };
    const dispatch = botActionFixture({
      actionId: "dispatch-a",
      workerId: "worker-a",
      delegationId: "delegation-a",
      itemId: "item-a",
      updatedAt: "2026-12-22T00:00:01.000Z",
    });
    const report = botActionFixture({
      actionId: "report-a",
      commandType: "worker.report",
      status: "accepted",
      workerId: "worker-a",
      delegationId: "delegation-a",
      itemId: "item-a",
      reportKind: "completed",
      reportConfirmed: true,
      updatedAt: "2026-12-22T00:00:03.000Z",
    });
    mocks.home = botHomeFixture({
      workers: [worker],
      workerIds,
      actions: [dispatch, report],
      now: { needsYou: 0, working: 0, needs: [], passiveWaits: [] },
    });
    const mounted = await mountBotHome();
    try {
      expect(mounted.host.textContent).toContain("Recent reports");
      const row = mounted.host.querySelector(
        `[data-testid="bot-home-recent-report-${String(THREAD_ID)}"]`,
      );
      expect(row).not.toBeNull();
      expect(row?.textContent).toContain("Completed");
      const avatar = mounted.host.querySelector(
        `[data-testid="bot-home-recent-report-mascot-${String(THREAD_ID)}"]`,
      );
      expect(avatar?.getAttribute("data-state")).toBe("done");
      expect(avatar?.getAttribute("data-state")).not.toBe("working");
    } finally {
      await mounted.cleanup();
    }
  });
});

describe("mobile Bot connectors and GitHub PR watch placement", () => {
  it("renders the unified Add app catalog with local connectors, remote templates and Custom URL", async () => {
    configureBotHomeMocks({ canOperate: true });
    const mounted = await mountBotSection("connectors");
    try {
      expect(mounted.host.textContent).toContain("Connectors");
      expect(mounted.host.textContent).toContain("Add app");
      expect(mounted.host.textContent).toContain(
        "Environment scope: every agent in Studio Mac gets this server.",
      );
      expect(mounted.host.textContent).toContain("shared by server name and address");
      expect(mounted.host.querySelector('[aria-label="Telegram"]')).not.toBeNull();
      expect(mounted.host.querySelector('[aria-label="Lark"]')).not.toBeNull();
      expect(mounted.host.querySelector('[aria-label="GitHub"]')).not.toBeNull();
      expect(mounted.host.querySelector('[data-testid="bot-app-vercel"]')).not.toBeNull();
      expect(mounted.host.querySelector('[data-testid="bot-app-custom-url"]')).not.toBeNull();
      expect(mounted.host.querySelector('[data-testid="bot-connector-app-slack"]')).not.toBeNull();
      expect(
        mounted.host.querySelector('[data-testid="bot-connector-app-discord"]'),
      ).not.toBeNull();
      expect(mounted.host.textContent).toContain("Slack Socket Mode");
      expect(mounted.host.textContent).toContain("Discord Gateway");
      expect(mounted.host.querySelector('[data-testid="bot-app-slack"]')).not.toBeNull();
      expect(mounted.host.textContent).toContain("Chat connectors");
      expect(mounted.host.textContent).toContain("Coding");
      expect(mounted.host.textContent).not.toContain("GitHub PR Watch");
      expect(mounted.host.textContent).not.toContain("PR watch");
      expect(mounted.host.textContent).not.toContain("QR");
      expect(mounted.host.querySelector('input[aria-label="Telegram bot token"]')).toBeNull();
      await clickElement(mounted.host.querySelector('[aria-label="Telegram"]'));
      expect(mounted.host.querySelector('[data-testid="bot-telegram-walkthrough"]')).not.toBeNull();
      expect(mounted.host.textContent).toContain("@BotFather");
      expect(mounted.host.textContent).toContain("/newbot");
      expect(mounted.host.querySelector('input[aria-label="Telegram bot token"]')).toBeNull();
      await clickElement(buttonsWithText(mounted.host, "I have the token")[0]);
      expect(mounted.host.querySelector('input[aria-label="Telegram bot token"]')).not.toBeNull();
      await clickElement(mounted.host.querySelector('[aria-label="All apps"]'));
      await clickElement(mounted.host.querySelector('[aria-label="Lark"]'));
      expect(mounted.host.querySelector('[data-testid="bot-lark-qr-setup"]')).not.toBeNull();
      expect(mounted.host.textContent).toContain("Set up Feishu or Lark");
      expect(mounted.host.querySelector('input[aria-label="Lark App ID"]')).toBeNull();
      expect(mounted.host.querySelector('[data-testid="bot-app-catalog"]')).toBeNull();
      await clickElement(buttonsWithText(mounted.host, "Set up manually")[0]);
      expect(mounted.host.querySelector('input[aria-label="Lark App ID"]')).not.toBeNull();
      await clickElement(mounted.host.querySelector('[data-testid="bot-lark-mode-webhook"]'));
      expect(
        mounted.host.querySelector('input[aria-label="Lark verification token"]'),
      ).not.toBeNull();
    } finally {
      await mounted.cleanup();
    }
  });

  it("searches and filters apps and opens native MCP prefill for templates and Custom URL", async () => {
    configureBotHomeMocks({ canOperate: true });
    const mounted = await mountBotSection("connectors");
    try {
      expect(mocks.catalogOptions).toMatchObject({
        scope: { kind: "environment", label: "Studio Mac" },
        environmentIds: [ENVIRONMENT_ID],
      });
      const search = () =>
        mounted.host.querySelector<HTMLInputElement>('input[aria-label="Search apps"]');
      await changeInput(search(), "sentry");
      expect(mounted.host.querySelector('[aria-label="Sentry"]')).not.toBeNull();
      expect(mounted.host.querySelector('[aria-label="Datadog"]')).toBeNull();
      expect(mounted.host.querySelector('[aria-label="Telegram"]')).toBeNull();
      expect(mounted.host.querySelector('[aria-label="Custom URL"]')).toBeNull();
      await changeInput(search(), "");
      await clickElement(mounted.host.querySelector('[aria-label="Chat connectors"]'));
      expect(mounted.host.querySelector('[aria-label="Telegram"]')).not.toBeNull();
      expect(mounted.host.querySelector('[aria-label="Sentry"]')).toBeNull();
      await clickElement(mounted.host.querySelector('[aria-label="All"]'));
      await clickElement(mounted.host.querySelector('[aria-label="Linear"]'));
      expect(mocks.catalogFormOpens.at(-1)).toMatchObject({
        entry: { id: "linear" },
        variables: {},
      });
      await clickElement(mounted.host.querySelector('[aria-label="Datadog"]'));
      expect(mounted.host.textContent).toContain("Datadog site");
      expect(mounted.host.textContent).toContain("https://mcp.datadoghq.com/v1/mcp");
      await clickElement(mounted.host.querySelector('[aria-label="EU1 · Europe"]'));
      expect(mounted.host.textContent).toContain("https://mcp.datadoghq.eu/v1/mcp");
      await clickElement(buttonsWithText(mounted.host, "Continue")[0]);
      expect(mocks.catalogFormOpens.at(-1)).toMatchObject({
        entry: { id: "datadog" },
        variables: { site: "datadoghq.eu" },
      });
      await clickElement(mounted.host.querySelector('[aria-label="Custom URL"]'));
      expect(mocks.customUrlOpens).toBe(1);
    } finally {
      await mounted.cleanup();
    }
  });

  it("rehomes the PR watch list and editor behind an on-demand Automations trigger without double listing", async () => {
    configureBotHomeMocks({ canOperate: true });
    const existingWatch = {
      automationId: "auto-pr",
      botId: String(BOT_ID),
      name: "PR watch: existing/repo",
      description: null,
      schedule: "event:github",
      eventSource: "github",
      timeZone: "UTC",
      enabled: true,
      status: "active",
      config: { prompt: "Watch existing/repo" },
      nextRunAt: null,
      lastRunAt: null,
    };
    const morningDigest = {
      automationId: "automation-1",
      botId: String(BOT_ID),
      name: "Morning digest",
      description: null,
      schedule: "0 9 * * *",
      eventSource: null,
      timeZone: "UTC",
      enabled: true,
      status: "active",
      config: { prompt: "Summarize" },
      nextRunAt: null,
      lastRunAt: null,
    };
    const upsertAutomation = vi.fn(async () => ({
      ok: true as const,
      value: { automation: existingWatch },
    }));
    const deleteAutomation = vi.fn(async () => ({
      ok: true as const,
      value: { automationId: "auto-pr", deleted: true },
    }));
    mocks.home = botHomeFixture({
      automations: [morningDigest, existingWatch],
      upsertAutomation,
      deleteAutomation,
      coordinatorStatus: { activeEpoch: 3 },
    });
    const mounted = await mountBotSection("automations");
    try {
      expect(mounted.host.textContent).toContain("Morning digest");
      expect(mounted.host.textContent).not.toContain("PR watch: existing/repo");
      const showTrigger = mounted.host.querySelector('[aria-label="Show GitHub PR watch"]');
      expect(showTrigger).not.toBeNull();
      expect(showTrigger?.getAttribute("aria-expanded")).toBe("false");

      await clickElement(showTrigger);
      const hideTrigger = mounted.host.querySelector('[aria-label="Hide GitHub PR watch"]');
      expect(hideTrigger).not.toBeNull();
      expect(hideTrigger?.getAttribute("aria-expanded")).toBe("true");
      expect(mounted.host.textContent).toContain("PR watch: existing/repo");
      expect(mounted.host.textContent?.split("PR watch: existing/repo")).toHaveLength(2);

      await changeInput(mounted.host.querySelector('input[aria-label="Repository"]'), "owner/repo");
      await changeInput(
        mounted.host.querySelector('input[aria-label="Branch or baseline (optional)"]'),
        "main",
      );
      await clickElement(mounted.host.querySelector('[aria-label="PR approved"]'));
      await clickElement(buttonsWithText(mounted.host, "Add PR watch")[0]);
      expect(upsertAutomation).toHaveBeenCalledWith({
        botId: String(BOT_ID),
        title: "PR watch: owner/repo",
        prompt:
          "Watch owner/repo on main for pr.approved and report when something needs attention.",
        schedule: "event:github",
        timeZone: expect.any(String),
        status: "active",
      });

      await clickElement(buttonsWithText(mounted.host, "Remove")[0]);
      expect(mocks.confirmRequests.at(-1)?.title).toBe("Remove PR watch: existing/repo?");
      expect(mocks.confirmRequests.at(-1)?.destructive).toBe(true);
      await act(async () => {
        mocks.confirmRequests.at(-1)?.onConfirm();
        await Promise.resolve();
      });
      expect(deleteAutomation).toHaveBeenCalledWith("auto-pr", 3);
    } finally {
      await mounted.cleanup();
    }
  });

  it("guards unsaved GitHub PR watch drafts under Automations", async () => {
    configureBotHomeMocks({ canOperate: true });
    const mounted = await mountBotSection("automations");
    try {
      expect(mocks.preventRemove.prevented).toBe(false);
      await clickElement(mounted.host.querySelector('[aria-label="Show GitHub PR watch"]'));
      expect(mocks.preventRemove.prevented).toBe(false);
      await changeInput(mounted.host.querySelector('input[aria-label="Repository"]'), "owner/repo");
      expect(mocks.preventRemove.prevented).toBe(true);
      await clickElement(mounted.host.querySelector('[aria-label="Hide GitHub PR watch"]'));
      expect(mocks.preventRemove.prevented).toBe(false);
    } finally {
      await mounted.cleanup();
    }
  });
});

describe("mobile Bot Home created/preparing render", () => {
  it("shows the created Bot and its preparing Home chat with Retry", async () => {
    configureBotHomeMocks({ canOperate: true });
    mocks.home = botHomeFixture({
      bot: { ...botHomeFixture().bot, name: "MyBrain" },
      homeChat: {
        ...botChatFixture(),
        environmentId: null,
        threadId: null,
        locationState: "preparing",
      },
    });
    const mounted = await mountBotHome();
    try {
      expect(mounted.host.textContent).toContain("MyBrain");
      expect(mounted.host.textContent).toContain("Home");
      expect(mounted.host.textContent).toContain("Starting…");
      const retry = buttonsWithText(mounted.host, "Retry");
      expect(retry).toHaveLength(1);
      expect(retry[0]?.disabled).toBe(false);
    } finally {
      await mounted.cleanup();
    }
  });
});
