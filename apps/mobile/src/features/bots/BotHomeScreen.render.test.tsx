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
  memory: null as unknown,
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
}));

vi.mock("react-native", async () => {
  const React = await import("react");
  const Slot = ({ children }: { readonly children?: ReactNode }) =>
    React.createElement("div", null, children);
  const Pressable = ({
    children,
    accessibilityLabel,
    accessibilityRole,
    accessibilityState,
    disabled,
    onPress,
  }: {
    readonly children?: ReactNode;
    readonly accessibilityLabel?: string;
    readonly accessibilityRole?: string;
    readonly accessibilityState?: { readonly expanded?: boolean };
    readonly disabled?: boolean;
    readonly onPress?: () => void;
  }) =>
    React.createElement(
      "div",
      {
        role: accessibilityRole ?? "button",
        "aria-label": accessibilityLabel,
        "aria-expanded":
          accessibilityState?.expanded === undefined
            ? undefined
            : String(accessibilityState.expanded),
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
      },
      View: Slot,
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

vi.mock("./botMascotPlushAssets", () => ({
  getBotMascotPlushAssetSource: (shape: string, glaze: string) => ({
    uri: `plush:${shape}:${glaze}`,
  }),
}));

vi.mock("./BotMascot", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./BotMascot")>();
  const React = await import("react");
  return {
    ...actual,
    BotMascot: (props: {
      readonly testID?: string;
      readonly state?: string;
      readonly activity?: string;
      readonly allowBlush?: boolean;
    }) =>
      React.createElement("div", {
        "data-testid": props.testID ?? "bot-mascot",
        "data-state": props.state,
        "data-activity": props.activity ?? "focus",
        "data-blush": props.allowBlush === true ? "true" : "false",
      }),
  };
});

vi.mock("../../components/ui/useControlTheme", () => ({
  useControlTheme: () => ({ colorScheme: "light", colors: {} }),
}));

vi.mock("@react-navigation/native", () => ({
  useIsFocused: () => true,
  useNavigation: () => ({
    navigate: (name: string, params: unknown) => {
      mocks.navigations.push({ name, params });
    },
  }),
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
    Chip: ({ label }: { readonly label: string }) => React.createElement("span", null, label),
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
  usePreparedConnection: () => ({ _tag: "None" }),
}));

vi.mock("../../state/entities", () => ({
  useProjects: () => [],
  useEnvironmentServerConfig: () => ({
    providers: [],
    environment: { capabilities: { bots: true } },
  }),
  useServerConfigs: () => new Map(),
}));

vi.mock("../../state/workspace", () => ({
  useWorkspaceEnvironments: () => [],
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

vi.mock("./useMobileBots", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./useMobileBots")>();
  return {
    ...actual,
    useBotHome: () => mocks.home,
    useMobileBots: () => mocks.botList,
    useBotMemory: () => mocks.memory,
    useThreadBotHomeTarget: () => null,
    useThreadBotHandoff: () => mocks.threadBotHandoff,
  };
});

import { BotHomeScreen } from "./BotHomeScreen";
import { ThreadHeader } from "../threads/ThreadHeader";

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

function configureBotHomeMocks(input: {
  readonly canOperate: boolean;
  readonly intents?: ReadonlyArray<BotHomeWriteIntentView>;
  readonly closedIntents?: ReadonlyArray<BotHomeWriteIntentView>;
}) {
  mocks.canOperate = input.canOperate;
  mocks.confirmRequests = [];
  mocks.navigations = [];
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

async function mountBotHome() {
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
  try {
    await act(async () => {
      root.render(
        createElement(BotHomeScreen, {
          route: {
            key: "BotHome",
            name: "BotHome",
            params: { botId: String(BOT_ID), environmentId: String(ENVIRONMENT_ID) },
          },
        } as unknown as Parameters<typeof BotHomeScreen>[0]),
      );
    });
    const settingsToggle = host.querySelector('[aria-label="Settings & Diagnostics"]');
    expect(settingsToggle).not.toBeNull();
    await act(async () => {
      (settingsToggle as HTMLElement).click();
    });
    return { host, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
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
    const mounted = await mountBotHome();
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
    const mounted = await mountBotHome();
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
    const mounted = await mountBotHome();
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

      const worker = running.host.querySelector(`[data-testid="bot-worker-mascot-${THREAD_ID}"]`);
      expect(worker?.getAttribute("data-state")).toBe("working");
      expect(worker?.getAttribute("data-activity")).toBe("focus");
      expect(worker?.getAttribute("data-blush")).toBe("false");

      const takenOver = running.host.querySelector(
        `[data-testid="bot-worker-mascot-${unknownThread}"]`,
      );
      expect(takenOver?.getAttribute("data-state")).toBe("paused");
      expect(takenOver?.getAttribute("data-blush")).toBe("false");

      const takenOverFailed = running.host.querySelector(
        `[data-testid="bot-worker-mascot-${takenOverFailedThread}"]`,
      );
      expect(takenOverFailed?.getAttribute("data-state")).toBe("paused");
      expect(takenOverFailed?.getAttribute("data-blush")).toBe("false");
    } finally {
      await running.cleanup();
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
      const worker = failed.host.querySelector(`[data-testid="bot-worker-mascot-${THREAD_ID}"]`);
      expect(worker?.getAttribute("data-state")).toBe("failed");
      expect(worker?.getAttribute("data-activity")).toBe("focus");
      expect(worker?.getAttribute("data-blush")).toBe("false");
    } finally {
      await failed.cleanup();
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
    const mounted = await mountBotHome();
    try {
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
