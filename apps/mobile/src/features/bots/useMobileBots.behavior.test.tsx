/* oxlint-disable t3code/no-mock-soup-in-tests -- behavior tests reuse the lightweight React Native render harness from BotHomeScreen.render.test.tsx, whose allowlist entry is outside this task's file scope */
import { BotFolderId, type BotSummary, type BotTemplateSummary } from "@t3tools/contracts/bots";
import { BotId, BotOfferId } from "@t3tools/contracts/botMcp";
import { BotRuntimeError, type BotHomeWriteIntentView } from "@t3tools/contracts/rpc";
import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  botActionStatusLabel,
  botConnectorStatusLabel,
  botGroupDrafts,
  botWaitKindLabel,
  filterKnownBotThreads,
  friendlyTimeZoneLabel,
  getKnownBotThreadsSnapshot,
  humanizeBotSchedule,
  isKnownBotThread,
  resetKnownBotThreadsForTest,
} from "@t3tools/client-runtime/bots";
import { act, createElement, useEffect, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const ENVIRONMENT_ID = EnvironmentId.make("environment:test");
const OTHER_ENVIRONMENT_ID = EnvironmentId.make("environment:other");
const BOT_ID = BotId.make("bot-1");
const THREAD_ID = ThreadId.make("thread-1");
const SNAPSHOT_TIMESTAMP = "2026-12-22T00:00:00.000Z";

type Handler = (payload: unknown, environmentId: string) => unknown;

const mocks = vi.hoisted(() => {
  const state = {
    canOperate: true,
    useRealHooks: false,
    home: null as unknown,
    botList: null as unknown,
    aggregatedBotList: null as unknown,
    mobileBotsEnvironmentIds: [] as Array<EnvironmentId | null>,
    botTemplatesEnvironmentIds: [] as Array<EnvironmentId | null>,
    serverConfigByEnvironment: {} as Record<string, unknown>,
    botMemory: null as unknown,
    botTemplates: null as unknown,
    threadHandoff: {
      bots: [] as ReadonlyArray<unknown>,
      handOffThread: async () => null,
    },
    resolveHomeTarget: async (
      _environmentId: unknown,
      _botId: unknown,
    ): Promise<{
      readonly ok: true;
      readonly value: {
        readonly environmentId: EnvironmentId;
        readonly threadId: ThreadId;
      } | null;
    }> => ({
      ok: true,
      value: null,
    }),
    environments: [] as ReadonlyArray<unknown>,
    projects: [] as ReadonlyArray<unknown>,
    serverConfig: {
      providers: [],
      environment: { capabilities: { bots: true } },
    } as unknown,
    preparedConnection: { _tag: "None" } as unknown,
    navigations: [] as Array<{ readonly name: string; readonly params: unknown }>,
    dispatches: [] as Array<unknown>,
    navigationRoutes: [{ name: "Home" }] as Array<{
      readonly name: string;
      readonly params?: unknown;
    }>,
    navigationFocused: true,
    visitedNavigationActions: new WeakSet<object>(),
    navigation: null as null | {
      readonly navigate: (name: string, params: unknown) => void;
      readonly dispatch: (action: unknown) => void;
      readonly goBack: () => void;
      readonly canGoBack: () => boolean;
      readonly isFocused: () => boolean;
      readonly getState: () => unknown;
    },
    threadOpens: [] as Array<unknown>,
    confirmRequests: [] as Array<{
      readonly title: string;
      readonly message: string;
      readonly confirmText: string;
      readonly destructive?: boolean;
      readonly onConfirm: () => void;
    }>,
    alertRequests: [] as Array<{
      readonly title: string;
      readonly message?: string;
      readonly buttons?: ReadonlyArray<{
        readonly text?: string;
        readonly style?: string;
        readonly onPress?: () => void;
      }>;
    }>,
    preventRemove: null as null | {
      readonly prevented: boolean;
      readonly callback: (event: { readonly data: { readonly action: unknown } }) => void;
    },
    promptRequests: [] as Array<{
      readonly title: string;
      readonly initialValue?: string;
      readonly onConfirm: (value: string) => void;
    }>,
    clipboardWrites: [] as string[],
    clipboardFails: false,
    catalogOptions: null as unknown,
    catalogPrefills: [] as Array<unknown>,
    customUrlOpens: 0,
    scrollCalls: [] as Array<{
      readonly type: "end" | "to";
      readonly animated: boolean;
      readonly y?: number;
    }>,
    threadShells: [] as ReadonlyArray<unknown>,
    calls: [] as Array<{
      readonly method: string;
      readonly payload: unknown;
      readonly environmentId: string;
    }>,
    handlers: new Map<string, Handler>(),
    flushEditorInput: null as
      | null
      | ((input: {
          readonly value?: string;
          readonly onChangeText?: (value: string) => void;
        }) => boolean | Promise<boolean>),
    turnItemsByThreadKey: {} as Record<string, ReadonlyArray<unknown>>,
    openThread: (target: unknown) => {
      state.threadOpens.push(target);
    },
  };
  return state;
});

function resetRpc() {
  mocks.calls = [];
  mocks.handlers = new Map();
}

function setHandler(method: string, handler: Handler) {
  mocks.handlers.set(method, handler);
}

function callsFor(method: string) {
  return mocks.calls.filter((call) => call.method === method);
}

vi.mock("uniwind", () => ({
  useResolveClassNames: () => ({}),
  withUniwind: (component: unknown) => component,
}));

vi.mock("react-native-gesture-handler", async () => {
  const React = await import("react");
  const Slot = (props: { readonly children?: ReactNode }) =>
    React.createElement(React.Fragment, null, props.children);
  const gesture = {
    manualActivation: () => gesture,
    enabled: () => gesture,
    cancelsTouchesInView: () => gesture,
    runOnJS: () => gesture,
    onBegin: () => gesture,
    onFinalize: () => gesture,
  };
  return {
    GestureDetector: Slot,
    Gesture: { Hover: () => gesture, Pan: () => gesture, Native: () => gesture },
    PointerType: { MOUSE: "mouse", STYLUS: "stylus", TOUCH: "touch" },
    useNativeGesture: () => gesture,
    usePanGesture: () => gesture,
  };
});

vi.mock("react-native", async () => {
  const React = await import("react");
  const Slot = React.forwardRef(
    (
      props: {
        readonly children?: ReactNode;
        readonly className?: string;
        readonly testID?: string;
        readonly style?: unknown;
      },
      ref: React.Ref<unknown>,
    ) =>
      React.createElement(
        "div",
        {
          ref,
          "data-class": props.className,
          "data-testid": props.testID,
          "data-style": props.style === undefined ? undefined : JSON.stringify(props.style),
        },
        props.children,
      ),
  );
  type ScrollNode = HTMLDivElement & {
    __emitContentSizeChange?: (width: number, height: number) => void;
    __emitScroll?: (event: {
      readonly nativeEvent: {
        readonly contentOffset: { readonly x: number; readonly y: number };
        readonly contentSize: { readonly width: number; readonly height: number };
        readonly layoutMeasurement: { readonly width: number; readonly height: number };
      };
    }) => void;
  };
  const ScrollView = React.forwardRef(
    (
      props: {
        readonly children?: ReactNode;
        readonly className?: string;
        readonly testID?: string;
        readonly horizontal?: boolean;
        readonly contentContainerStyle?: unknown;
        readonly keyboardDismissMode?: string;
        readonly maintainVisibleContentPosition?: unknown;
        readonly onContentSizeChange?: (width: number, height: number) => void;
        readonly onScroll?: (event: {
          readonly nativeEvent: {
            readonly contentOffset: { readonly x: number; readonly y: number };
            readonly contentSize: { readonly width: number; readonly height: number };
            readonly layoutMeasurement: { readonly width: number; readonly height: number };
          };
        }) => void;
      },
      ref: React.Ref<unknown>,
    ) => {
      React.useImperativeHandle(ref, () => ({
        scrollToEnd: (options?: { readonly animated?: boolean }) => {
          mocks.scrollCalls.push({ type: "end", animated: options?.animated === true });
        },
        scrollTo: (options?: { readonly animated?: boolean; readonly y?: number }) => {
          mocks.scrollCalls.push({
            type: "to",
            animated: options?.animated === true,
            ...(options?.y === undefined ? {} : { y: options.y }),
          });
        },
      }));
      return React.createElement(
        "div",
        {
          ref: (node: HTMLDivElement | null) => {
            if (node === null) return;
            const scrollNode = node as ScrollNode;
            scrollNode.__emitContentSizeChange = props.onContentSizeChange;
            scrollNode.__emitScroll = props.onScroll;
          },
          "data-testid": props.testID,
          "data-class": props.className,
          "data-horizontal": props.horizontal === true ? "true" : undefined,
          "data-content-style":
            props.contentContainerStyle === undefined
              ? undefined
              : JSON.stringify(props.contentContainerStyle),
          "data-keyboard-dismiss-mode": props.keyboardDismissMode,
          "data-maintain-visible":
            props.maintainVisibleContentPosition === undefined ? undefined : "true",
        },
        props.children,
      );
    },
  );
  const Pressable = ({
    children,
    accessibilityLabel,
    accessibilityRole,
    accessibilityState,
    disabled,
    onPress,
    className,
    style,
    testID,
  }: {
    readonly children?: ReactNode;
    readonly accessibilityLabel?: string;
    readonly accessibilityRole?: string;
    readonly accessibilityState?: {
      readonly expanded?: boolean;
      readonly selected?: boolean;
      readonly checked?: boolean;
      readonly disabled?: boolean;
      readonly busy?: boolean;
    };
    readonly disabled?: boolean;
    readonly onPress?: () => void;
    readonly className?: string;
    readonly style?: unknown;
    readonly testID?: string;
  }) =>
    React.createElement(
      "div",
      {
        role: accessibilityRole ?? "button",
        tabIndex: 0,
        "aria-label": accessibilityLabel,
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
        "aria-busy":
          accessibilityState?.busy === undefined ? undefined : String(accessibilityState.busy),
        "data-class": className,
        style,
        onClick: disabled ? undefined : onPress,
      },
      children,
    );
  const TextInput = React.forwardRef(
    (
      props: {
        readonly accessibilityLabel?: string;
        readonly placeholder?: string;
        readonly value?: string;
        readonly onChangeText?: (value: string) => void;
        readonly onSubmitEditing?: (event?: unknown) => void;
        readonly editable?: boolean;
        readonly autoFocus?: boolean;
        readonly testID?: string;
        readonly className?: string;
      },
      ref: React.Ref<unknown>,
    ) => {
      const inputRef = React.useRef<HTMLInputElement | null>(null);
      React.useImperativeHandle(ref, () => ({
        focus: () => inputRef.current?.focus(),
        blur: () => inputRef.current?.blur(),
      }));
      return (
        <input
          ref={inputRef}
          autoFocus={props.autoFocus}
          aria-label={props.accessibilityLabel}
          data-testid={props.testID}
          data-class={props.className}
          placeholder={props.placeholder}
          value={props.value ?? ""}
          readOnly={props.editable === false}
          onChange={(event) => props.onChangeText?.(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") props.onSubmitEditing?.();
          }}
        />
      );
    },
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
    Image: (props: { readonly testID?: string; readonly source?: unknown }) =>
      React.createElement("img", {
        alt: "",
        "data-testid": props.testID,
        "data-source": JSON.stringify(props.source),
      }),
    View: Slot,
    ScrollView,
    TextInput,
    Text: ({ children }: { readonly children?: ReactNode }) =>
      React.createElement("span", null, children),
    Pressable,
    AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
    Linking: {
      openURL: async (url: string) => {
        (globalThis as { __openedUrls?: string[] }).__openedUrls ??= [];
        (globalThis as { __openedUrls?: string[] }).__openedUrls!.push(url);
      },
    },
    Platform: { OS: "ios" },
    ActivityIndicator: () => null,
    useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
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
  const SvgSlot = ({
    children,
    testID,
  }: {
    readonly children?: ReactNode;
    readonly testID?: string;
  }) => React.createElement("svg", { "data-testid": testID }, children);
  const Leaf = () => null;
  return {
    default: SvgSlot,
    Svg: SvgSlot,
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

vi.mock("react-native-keyboard-controller", async () => {
  const React = await import("react");
  return {
    KeyboardAvoidingView: (props: {
      readonly children?: ReactNode;
      readonly testID?: string;
      readonly className?: string;
      readonly behavior?: string;
      readonly automaticOffset?: boolean;
    }) =>
      React.createElement(
        "div",
        {
          "data-testid": props.testID,
          "data-class": props.className,
          "data-behavior": props.behavior,
          "data-automatic-offset": props.automaticOffset === true ? "true" : undefined,
        },
        props.children,
      ),
    useKeyboardState: (selector: (state: { isVisible: boolean; height: number }) => unknown) =>
      selector({ isVisible: false, height: 0 }),
  };
});

vi.mock("../../components/ui/GlassSurface", async () => {
  const React = await import("react");
  return {
    GlassSurface: (props: { readonly children?: ReactNode }) =>
      React.createElement("div", { "data-testid": "glass-surface" }, props.children),
  };
});

vi.mock("../../components/ui/useBarInset", () => ({
  usePreventHeaderMinimization: () => {},
}));

vi.mock("../../components/ProviderIcon", () => ({ ProviderIcon: () => null }));
vi.mock("../../components/PierreEntryIcon", () => ({ PierreEntryIcon: () => null }));

vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({
    appearance: { baseFontSize: 16 },
    fontFamilies: { regular: "System", medium: "System", semibold: "System", bold: "System" },
    monoFontFamily: "monospace",
    themeAppearance: "light",
    themeVariables: {},
  }),
}));

vi.mock("react-native-reanimated", async () => {
  const React = await import("react");
  const AnimatedView = React.forwardRef(
    (
      props: {
        readonly children?: ReactNode;
        readonly testID?: string;
        readonly className?: string;
        readonly style?: unknown;
      },
      ref: React.Ref<unknown>,
    ) =>
      React.createElement(
        "div",
        {
          ref,
          "data-testid": props.testID,
          "data-class": props.className,
          "data-style": props.style === undefined ? undefined : JSON.stringify(props.style),
        },
        props.children,
      ),
  );
  return {
    __esModule: true,
    default: { View: AnimatedView, createAnimatedComponent: (component: unknown) => component },
    View: AnimatedView,
    createAnimatedComponent: (component: unknown) => component,
    useReducedMotion: () => false,
    useSharedValue: (value: unknown) => ({
      value,
      get: () => value,
      set: () => {},
    }),
    useAnimatedStyle: (factory: () => unknown) => factory(),
    useAnimatedReaction: () => {},
    useDerivedValue: (factory: () => unknown) => ({ value: factory() }),
    withTiming: (value: unknown) => value,
    ReduceMotion: { System: "system" },
    FadeIn: {
      duration: () => ({
        duration: () => ({ reduceMotion: () => ({}) }),
        reduceMotion: () => ({}),
      }),
    },
  };
});

vi.mock("../../components/ComposerSurface", async () => {
  const React = await import("react");
  return {
    COMPOSER_BOTTOM_GUTTER: 6,
    COMPOSER_TRANSITION_DURATION_MS: 220,
    INLINE_EDITOR_MIN_WIDTH: "40%",
    ComposerSurface: (props: { readonly children?: ReactNode; readonly style?: unknown }) =>
      React.createElement(
        "div",
        {
          "data-testid": "composer-surface",
          "data-style": props.style === undefined ? undefined : JSON.stringify(props.style),
        },
        props.children,
      ),
    useComposerChrome: () => ({
      usesLargeControls: false,
      controlSize: "regular",
      borderRadius: 27,
      paddingVertical: 2,
    }),
    useCompactComposerEditor: () => ({
      isExpanded: false,
      rowHeight: { get: () => 44, set: () => {} },
      containerStyle: { height: 44 },
      editorStyle: { flex: 1 },
      toolbarControlsEntering: undefined,
      onRowLayout: () => {},
      onEditorLayout: () => {},
      editorProps: {
        singleLineCentered: false,
        scrollEnabled: true,
        contentInsetVertical: 6,
        onContentSizeChange: () => {},
        style: { flex: 1 },
      },
    }),
    useComposerBottomInset: () => 0,
    useComposerTextStyle: (text: { readonly fontSize: number; readonly lineHeight: number }) => ({
      ...text,
      color: "#000000",
    }),
  };
});

vi.mock("../../components/ComposerEditor", async () => {
  const React = await import("react");
  const ComposerEditorMock = React.forwardRef(
    (
      props: {
        readonly value?: string;
        readonly placeholder?: string;
        readonly selection?: { readonly start: number; readonly end: number };
        readonly readOnly?: boolean;
        readonly editable?: boolean;
        readonly onChangeText?: (value: string) => void;
        readonly onSelectionChange?: (selection: {
          readonly start: number;
          readonly end: number;
        }) => void;
        readonly onFocus?: () => void;
        readonly onBlur?: () => void;
      },
      ref: React.Ref<unknown>,
    ) => {
      const [input, setInput] = React.useState<HTMLInputElement | null>(null);
      React.useImperativeHandle(
        ref,
        () => ({
          focus: () => input?.focus(),
          blur: () => input?.blur(),
          setSelection: (selection: { readonly start: number; readonly end: number }) =>
            input?.setSelectionRange(selection.start, selection.end),
          flushPendingInput: async () =>
            mocks.flushEditorInput === null ? true : await mocks.flushEditorInput(props),
        }),
        [input, props],
      );
      React.useEffect(() => {
        if (input !== null && props.selection !== undefined) {
          input.setSelectionRange(props.selection.start, props.selection.end);
        }
      }, [input, props.selection]);
      return React.createElement("input", {
        ref: (node: HTMLInputElement | null) => {
          setInput(node);
          if (node === null) return;
          const next = node as HTMLInputElement & {
            __emitSelectionChange?: typeof props.onSelectionChange;
          };
          next.__emitSelectionChange = props.onSelectionChange;
        },
        "data-composer-editor": "true",
        placeholder: props.placeholder,
        value: props.value ?? "",
        readOnly: props.readOnly === true || props.editable === false,
        onFocus: props.onFocus,
        onBlur: props.onBlur,
        onChange: (event: { readonly currentTarget: { readonly value: string } }) =>
          props.onChangeText?.(event.currentTarget.value),
      });
    },
  );
  return { ComposerEditor: ComposerEditorMock };
});

vi.mock("../../native/SelectableMarkdownText", async () => {
  const React = await import("react");
  return {
    SelectableMarkdownText: (props: { readonly markdown: string }) =>
      React.createElement("span", { "data-selectable-markdown": "true" }, props.markdown),
  };
});

vi.mock("../files/FileMarkdownPreview", () => ({
  useMarkdownPreviewStyles: () => ({
    nativeTextStyle: {
      color: "#000000",
      strongColor: "#000000",
      mutedColor: "#555555",
      linkColor: "#0000ff",
      inlineCodeColor: "#000000",
      codeColor: "#000000",
      codeBackgroundColor: "#eeeeee",
      codeBlockBackgroundColor: "#eeeeee",
      fileTextColor: "#000000",
      quoteMarkerColor: "#999999",
      dividerColor: "#dddddd",
      fontSize: 16,
      lineHeight: 23,
      fontFamily: "System",
      headingFontFamily: "System",
      boldFontFamily: "System",
      monoFontFamily: "monospace",
    },
  }),
}));

vi.mock("expo-clipboard", () => ({
  setStringAsync: async (value: string) => {
    if (mocks.clipboardFails) throw new Error("clipboard unavailable");
    mocks.clipboardWrites.push(value);
    return true;
  },
}));

vi.mock("expo-haptics", () => ({
  impactAsync: async () => {},
  selectionAsync: async () => {},
  ImpactFeedbackStyle: { Light: "light" },
}));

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

vi.mock("../../components/ui/useControlTheme", () => ({
  useControlTheme: () => ({ colorScheme: "light", colors: {} }),
}));

vi.mock("./botMascotPlushAssets", () => ({
  getBotMascotPlushAssetSource: (shape: string, glaze: string) => ({
    uri: `plush:${shape}:${glaze}`,
  }),
}));

vi.mock("@react-navigation/native", () => {
  const visitAction = (action: unknown) => {
    if (typeof action === "object" && action !== null) {
      mocks.visitedNavigationActions.add(action);
    }
  };
  const applyAction = (action: unknown) => {
    const record = action as {
      readonly type?: string;
      readonly name?: string;
      readonly params?: unknown;
    };
    if (record.type === "replace" && typeof record.name === "string") {
      const next = { name: record.name, params: record.params };
      if (mocks.navigationRoutes.length === 0) {
        mocks.navigationRoutes = [next];
      } else {
        mocks.navigationRoutes = [...mocks.navigationRoutes.slice(0, -1), next];
      }
      return;
    }
    if (record.type === "GO_BACK" && mocks.navigationRoutes.length > 1) {
      mocks.navigationRoutes = mocks.navigationRoutes.slice(0, -1);
    }
  };
  const dispatch = (action: unknown) => {
    const visitable = typeof action === "object" && action !== null;
    if (
      mocks.preventRemove?.prevented === true &&
      visitable &&
      !mocks.visitedNavigationActions.has(action)
    ) {
      // React Navigation stamps the action as visited before emitting `beforeRemove`; a
      // callback that dispatches `data.action` (Discard changes, Leave anyway, or an
      // intentional post-success replace) then bypasses the same guard once.
      visitAction(action);
      mocks.preventRemove.callback({ data: { action } });
      return;
    }
    if (visitable) mocks.visitedNavigationActions.delete(action);
    mocks.dispatches.push(action);
    applyAction(action);
  };
  const navigation = {
    navigate: (name: string, params: unknown) => {
      mocks.navigations.push({ name, params });
    },
    dispatch,
    goBack: () => {
      dispatch({ type: "GO_BACK" });
    },
    canGoBack: () => mocks.navigationRoutes.length > 1,
    isFocused: () => mocks.navigationFocused,
    getState: () => ({
      index: Math.max(0, mocks.navigationRoutes.length - 1),
      routes: mocks.navigationRoutes,
    }),
  };
  mocks.navigation = navigation;
  return {
    useIsFocused: () => mocks.navigationFocused,
    useRoute: () => ({ name: "Settings" }),
    usePreventRemove: (
      prevented: boolean,
      callback: (event: { readonly data: { readonly action: unknown } }) => void,
    ) => {
      mocks.preventRemove = {
        prevented,
        callback: (event) => {
          visitAction(event.data.action);
          callback(event);
        },
      };
    },
    useNavigation: () => navigation,
    StackActions: {
      replace: (name: string, params: unknown) => ({ type: "replace", name, params }),
    },
  };
});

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
    PLAIN_INPUT_CLASS_NAME: "",
    PLAIN_INPUT_LINE_STYLE: undefined,
    AppText: ({ children }: { readonly children?: ReactNode }) =>
      React.createElement("span", null, children),
    AppTextInput: (props: {
      readonly accessibilityLabel?: string;
      readonly placeholder?: string;
      readonly value?: string;
      readonly onChangeText?: (value: string) => void;
      readonly secureTextEntry?: boolean;
      readonly editable?: boolean;
      readonly onBlur?: () => void;
      readonly onEndEditing?: (event: { readonly nativeEvent: { readonly text: string } }) => void;
      readonly onSubmitEditing?: (event: {
        readonly nativeEvent: { readonly text: string };
      }) => void;
      readonly multiline?: boolean;
      readonly valid?: boolean;
    }) =>
      React.createElement("input", {
        "aria-label": props.accessibilityLabel,
        "data-valid": props.valid === false ? "false" : undefined,
        "data-multiline": props.multiline === true ? "true" : undefined,
        placeholder: props.placeholder,
        value: props.value ?? "",
        type: props.secureTextEntry ? "password" : "text",
        readOnly: props.editable === false,
        onBlur: () => {
          props.onBlur?.();
          props.onEndEditing?.({ nativeEvent: { text: props.value ?? "" } });
        },
        onChange: (event: { readonly currentTarget: { readonly value: string } }) =>
          props.onChangeText?.(event.currentTarget.value),
        onKeyDown: (event: {
          readonly key: string;
          readonly currentTarget: { readonly value: string };
        }) => {
          if (event.key === "Enter") {
            props.onSubmitEditing?.({ nativeEvent: { text: event.currentTarget.value } });
          }
        },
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
    if (/(?:^|\s)min-h-11(?:\s|$)/.test(className)) return 44;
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
      readonly tone?: string;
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
          "data-size": props.size ?? "default",
          "data-tone": props.tone ?? "secondary",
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
      React.createElement(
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
  alert: (
    title: string,
    message?: string,
    buttons?: ReadonlyArray<{
      readonly text?: string;
      readonly style?: string;
      readonly onPress?: () => void;
    }>,
  ) => {
    mocks.alertRequests.push({ title, message, buttons });
  },
  choose: async () => {},
  prompt: (request: {
    readonly title: string;
    readonly initialValue?: string;
    readonly onConfirm: (value: string) => void;
  }) => {
    mocks.promptRequests.push(request);
  },
  Host: () => null,
}));

vi.mock("../../components/ui/EmptyState", async () => {
  const React = await import("react");
  return {
    EmptyState: ({
      title,
      detail,
      actionLabel,
      onAction,
      action,
    }: {
      readonly title: string;
      readonly detail?: string;
      readonly actionLabel?: string;
      readonly onAction?: () => void;
      readonly action?: ReactNode;
    }) =>
      React.createElement(
        "div",
        null,
        title,
        detail ?? null,
        action ?? null,
        actionLabel === undefined
          ? null
          : React.createElement(
              "button",
              { type: "button", "aria-label": actionLabel, onClick: onAction },
              actionLabel,
            ),
      ),
  };
});

vi.mock("../../components/ui/ListSection", async () => {
  const React = await import("react");
  return {
    ListSection: (props: {
      readonly title?: string;
      readonly titleIcon?: ReactNode;
      readonly trailing?: ReactNode;
      readonly children?: ReactNode;
      readonly footer?: string;
      readonly problem?: string;
    }) =>
      React.createElement(
        "div",
        { "data-class": "gap-2 rounded-[18px]" },
        props.title === undefined
          ? null
          : React.createElement(
              "div",
              { "data-class": "flex-row items-center justify-between gap-3" },
              React.createElement("span", null, props.title),
              props.trailing ?? null,
            ),
        props.trailing !== undefined && props.title === undefined ? props.trailing : null,
        props.children,
        props.problem === undefined
          ? null
          : React.createElement("span", { role: "alert" }, props.problem),
        props.footer === undefined
          ? null
          : React.createElement("span", { "data-list-footer": "true" }, props.footer),
      ),
  };
});

vi.mock("../../components/ui/Menu", async () => {
  const React = await import("react");
  return {
    Menu: (props: {
      readonly children?: ReactNode;
      readonly actions?: ReadonlyArray<{ readonly id: string; readonly title: string }>;
      readonly onPressAction?: (input: {
        readonly nativeEvent: { readonly event: string };
      }) => void;
    }) =>
      React.createElement(
        "div",
        null,
        props.children,
        ...(props.actions ?? []).map((action) =>
          React.createElement(
            "button",
            {
              key: action.id,
              type: "button",
              "data-menu-action": action.id,
              "aria-label": action.title,
              onClick: () => props.onPressAction?.({ nativeEvent: { event: action.id } }),
            },
            action.title,
          ),
        ),
      ),
  };
});

vi.mock("../../components/ui/Notice", async () => {
  const React = await import("react");
  return {
    Notice: ({
      title,
      message,
      onDismiss,
    }: {
      readonly title?: string;
      readonly message: string;
      readonly onDismiss?: () => void;
    }) =>
      React.createElement(
        "div",
        { role: "alert" },
        title === undefined ? message : `${title} ${message}`,
        onDismiss === undefined
          ? null
          : React.createElement("button", { type: "button", onClick: onDismiss }, "Dismiss"),
      ),
  };
});

vi.mock("../../components/ui/SegmentedControl", async () => {
  const React = await import("react");
  return {
    SegmentedControl: (props: {
      readonly options: ReadonlyArray<{
        readonly value: string | number;
        readonly label: string;
        readonly accessibilityLabel?: string;
      }>;
      readonly selected: string | number;
      readonly onSelect: (value: string | number) => void;
    }) =>
      React.createElement(
        "div",
        { role: "tablist" },
        props.options.map((option) =>
          React.createElement(
            "button",
            {
              key: String(option.value),
              type: "button",
              "aria-label": option.accessibilityLabel ?? option.label,
              "aria-selected": String(option.value === props.selected),
              onClick: () => props.onSelect(option.value),
            },
            option.label,
          ),
        ),
      ),
  };
});

vi.mock("../../components/ui/ScreenScrollView", async () => {
  const React = await import("react");
  return {
    ScreenScrollView: (props: {
      readonly children?: ReactNode;
      readonly testID?: string;
      readonly contentContainerStyle?: unknown;
      readonly onScrollBeginDrag?: () => void;
      readonly onMomentumScrollBegin?: () => void;
    }) =>
      React.createElement(
        "div",
        {
          "data-testid": props.testID,
          "data-content-style":
            props.contentContainerStyle === undefined
              ? undefined
              : JSON.stringify(props.contentContainerStyle),
        },
        props.children,
      ),
  };
});

vi.mock("../../components/ui/Sheet", async () => {
  const React = await import("react");
  return {
    Sheet: (props: {
      readonly title: string;
      readonly open?: boolean;
      readonly dismissDisabled?: boolean;
      readonly onClose?: () => void;
      readonly onCloseRequest?: () => void;
      readonly children?: ReactNode;
    }) => {
      const open = props.open !== false;
      const onCloseRef = React.useRef(props.onClose);
      onCloseRef.current = props.onClose;
      const wasOpen = React.useRef(open);
      React.useEffect(() => {
        if (!open) {
          if (wasOpen.current) {
            wasOpen.current = false;
            onCloseRef.current?.();
          }
          return;
        }
        wasOpen.current = true;
        return () => {
          if (!wasOpen.current) return;
          wasOpen.current = false;
          onCloseRef.current?.();
        };
      }, [open]);
      if (!open) return null;
      return React.createElement(
        "div",
        {
          "aria-label": props.title,
          "data-dismiss-disabled": props.dismissDisabled ? "true" : "false",
        },
        React.createElement(
          "button",
          {
            type: "button",
            "aria-label": `Close ${props.title}`,
            disabled: props.dismissDisabled === true,
            onClick: () => {
              if (props.dismissDisabled) return;
              if (props.onCloseRequest !== undefined) props.onCloseRequest();
              else props.onClose?.();
            },
          },
          `Close ${props.title}`,
        ),
        props.children,
      );
    },
  };
});

vi.mock("../../components/ui/SheetScrollView", async () => {
  const React = await import("react");
  return {
    SheetScrollView: ({ children }: { readonly children?: ReactNode }) =>
      React.createElement("div", null, children),
  };
});

vi.mock("../../components/ui/ThemedSwitch", async () => {
  const React = await import("react");
  return {
    ThemedSwitch: (props: {
      readonly accessibilityLabel?: string;
      readonly value: boolean;
      readonly disabled?: boolean;
      readonly onValueChange: (value: boolean) => void;
    }) =>
      React.createElement(
        "button",
        {
          type: "button",
          role: "switch",
          "aria-label": props.accessibilityLabel,
          "aria-checked": props.value ? "true" : "false",
          disabled: props.disabled,
          onClick: () => props.onValueChange(!props.value),
        },
        props.value ? "on" : "off",
      ),
  };
});

vi.mock("../../components/ui/AppBar", async () => {
  const React = await import("react");
  return {
    AppBar: (props: {
      readonly title?: string;
      readonly subtitle?: string;
      readonly actions?: ReadonlyArray<{
        readonly accessibilityLabel: string;
        readonly disabled?: boolean;
        readonly onPress?: () => void;
      }>;
    }) =>
      React.createElement(
        "div",
        { "data-testid": "app-bar" },
        props.title === undefined
          ? null
          : React.createElement("span", { "data-testid": "app-bar-title" }, props.title),
        props.subtitle === undefined
          ? null
          : React.createElement("span", { "data-testid": "app-bar-subtitle" }, props.subtitle),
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

vi.mock("../../state/entities", () => ({
  useProjects: () => mocks.projects,
  useDestinationThreadShells: () => mocks.threadShells,
  useEnvironmentServerConfig: (environmentId: EnvironmentId | null) => {
    if (environmentId === null) return null;
    const override = mocks.serverConfigByEnvironment[String(environmentId)];
    return override === undefined ? mocks.serverConfig : override;
  },
  useServerConfigs: () =>
    new Map(
      (mocks.environments as ReadonlyArray<{ readonly environmentId: EnvironmentId }>).flatMap(
        (environment) => {
          const override = mocks.serverConfigByEnvironment[String(environment.environmentId)];
          const config = override === undefined ? mocks.serverConfig : override;
          return config === null || config === undefined
            ? []
            : [[environment.environmentId, config] as const];
        },
      ),
    ),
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
  useNowAfter: () => Date.parse(SNAPSHOT_TIMESTAMP),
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
  useThreadListNow: () => SNAPSHOT_TIMESTAMP,
}));

vi.mock("../threads/thread-inspector-navigation", () => ({
  useOpenThread: () => mocks.openThread,
}));

vi.mock("../settings/components/SettingsScreen", async () => {
  const React = await import("react");
  type MenuItem = {
    readonly id: string;
    readonly title?: string;
    readonly disabled?: boolean;
    readonly onPress?: () => void;
    readonly items?: ReadonlyArray<MenuItem>;
  };
  const renderMenuItem = (item: MenuItem): ReactNode[] => [
    React.createElement(
      "button",
      {
        key: item.id,
        type: "button",
        "aria-label": item.title,
        disabled: item.disabled,
        onClick: item.onPress,
      },
      item.title ?? "",
    ),
    ...(item.items ?? []).flatMap(renderMenuItem),
  ];
  return {
    SettingsScreen: ({
      title,
      actions = [],
      menus = [],
      refresh,
      children,
    }: {
      readonly title?: string;
      readonly actions?: ReadonlyArray<{
        readonly accessibilityLabel: string;
        readonly disabled?: boolean;
        readonly onPress?: () => void;
      }>;
      readonly menus?: ReadonlyArray<{
        readonly title: string;
        readonly items: ReadonlyArray<MenuItem>;
      }>;
      readonly refresh?: {
        readonly accessibilityLabel: string;
        readonly disabled?: boolean;
        readonly onPress?: () => void;
      };
      readonly children?: ReactNode;
    }) =>
      React.createElement(
        "div",
        { "data-screen-title": title },
        title === undefined
          ? null
          : React.createElement("span", { "data-testid": "screen-title" }, title),
        refresh === undefined
          ? null
          : React.createElement(
              "button",
              {
                key: refresh.accessibilityLabel,
                type: "button",
                "aria-label": refresh.accessibilityLabel,
                disabled: refresh.disabled,
                onClick: refresh.onPress,
              },
              refresh.accessibilityLabel,
            ),
        actions.map((action) =>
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
        menus.flatMap((menu) => [
          React.createElement(
            "button",
            {
              key: menu.title,
              type: "button",
              "aria-label": menu.title,
            },
            menu.title,
          ),
          ...menu.items.flatMap(renderMenuItem),
        ]),
        children,
      ),
  };
});

vi.mock("../../connection/runtime", () => ({
  connectionAtomRuntime: {},
}));

vi.mock("../settings/McpCatalogSheet", () => ({
  useMcpServerCatalogSheet: (options: { readonly onFormOpenChange?: (open: boolean) => void }) => {
    mocks.catalogOptions = options;
    return {
      openCatalog: () => {},
      openForm: (prefill: unknown) => {
        mocks.catalogPrefills.push(prefill);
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

vi.mock("@t3tools/client-runtime/state/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/client-runtime/state/runtime")>()),
  provideAtomRuntime:
    () =>
    <A, E>(effect: A) =>
      effect as unknown as E,
}));

vi.mock("@t3tools/client-runtime/bots", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@t3tools/client-runtime/bots")>();
  return {
    ...actual,
    createBotRpcClientPool: (config: {
      readonly classifyFailure: (error: unknown) => unknown;
    }) => ({
      run: async (environmentId: EnvironmentId, use: (client: unknown) => Promise<unknown>) => {
        const Effect = await import("effect/Effect");
        const invoke = async (method: string, payload: unknown) => {
          mocks.calls.push({
            method,
            payload,
            environmentId: String(environmentId),
          });
          const handler = mocks.handlers.get(method);
          if (handler === undefined) throw new Error(`Unhandled bot RPC: ${method}`);
          return await handler(payload, String(environmentId));
        };
        const client = new Proxy(
          {},
          {
            get: (_target, property) => (payload: unknown) =>
              Effect.tryPromise({
                try: () => invoke(String(property), payload),
                catch: (error) => error as BotRuntimeError,
              }),
          },
        );
        try {
          const value = await use(client);
          return { ok: true, value };
        } catch (error) {
          return { ok: false, error: config.classifyFailure(error) };
        }
      },
      dispose: async () => {},
    }),
  };
});

vi.mock("./useMobileBots", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./useMobileBots")>();
  return {
    ...actual,
    useBotHome: (...args: Parameters<typeof actual.useBotHome>) =>
      mocks.useRealHooks ? actual.useBotHome(...args) : mocks.home,
    useMobileBots: (...args: Parameters<typeof actual.useMobileBots>) => {
      mocks.mobileBotsEnvironmentIds.push(args[0] ?? null);
      return mocks.useRealHooks ? actual.useMobileBots(...args) : mocks.botList;
    },
    useMobileAggregatedBots: (...args: Parameters<typeof actual.useMobileAggregatedBots>) =>
      mocks.useRealHooks ? actual.useMobileAggregatedBots(...args) : mocks.aggregatedBotList,
    useBotMemory: (...args: Parameters<typeof actual.useBotMemory>) =>
      mocks.useRealHooks ? actual.useBotMemory(...args) : mocks.botMemory,
    useBotTemplates: (...args: Parameters<typeof actual.useBotTemplates>) => {
      mocks.botTemplatesEnvironmentIds.push(args[0] ?? null);
      return mocks.useRealHooks ? actual.useBotTemplates(...args) : mocks.botTemplates;
    },
    useThreadBotHandoff: (...args: Parameters<typeof actual.useThreadBotHandoff>) =>
      mocks.useRealHooks ? actual.useThreadBotHandoff(...args) : mocks.threadHandoff,
    resolveBotHomeThreadTarget: (...args: Parameters<typeof actual.resolveBotHomeThreadTarget>) =>
      mocks.useRealHooks
        ? actual.resolveBotHomeThreadTarget(...args)
        : mocks.resolveHomeTarget(args[0], args[1]),
  };
});

import { BotCreateScreen } from "./BotCreateScreen";
import { BotHomeScreen } from "./BotHomeScreen";
import { BotSectionScreen, BotSettingsScreen } from "./BotSettingsScreen";
import { BotStrip } from "./BotStrip";
import { BotGroupDirectoryContent } from "./groups/BotGroupDirectoryContent";
import { BotGroupRoomView } from "./groups/BotGroupRoomView";
import { BotProfileSection } from "./sections/BotProfileSection";
import { botCreateFailureKind, defaultAutomationTimeZone, deviceTimeZone } from "./botLogic";
import { makeThreadShellFixture } from "../../test-fixtures";
import { getBotOfferStore as getThreadBotOfferStore } from "../threads/BotOfferCardRpc";
import { useBotFocusAndForeground } from "./useBotFocusAndForeground";
import {
  useBotChangesSync,
  useBotGroupWorkspace,
  useBotHome,
  useBotTemplates,
  useMobileBots,
  useThreadBotHomeTarget,
} from "./useMobileBots";

function makeChat(
  environmentId: EnvironmentId = ENVIRONMENT_ID,
  overrides: Record<string, unknown> = {},
) {
  return {
    chatId: "chat-home",
    botId: String(BOT_ID),
    kind: "home",
    title: "Home",
    status: "open",
    parentChatId: null,
    createdEpoch: 1,
    environmentId,
    threadId: THREAD_ID,
    locationState: "ready",
    createdAt: SNAPSHOT_TIMESTAMP,
    updatedAt: SNAPSHOT_TIMESTAMP,
    archivedAt: null,
    closedAt: null,
    ...overrides,
  };
}

function itemView(overrides: Record<string, unknown> = {}) {
  return {
    itemId: "item-1",
    botId: String(BOT_ID),
    chatId: "chat-home",
    number: 1,
    title: "Ship fix",
    description: null,
    doneMeans: null,
    status: "working",
    version: 1,
    snoozedUntil: null,
    closeNote: null,
    lastActivityAt: SNAPSHOT_TIMESTAMP,
    createdAt: SNAPSHOT_TIMESTAMP,
    updatedAt: SNAPSHOT_TIMESTAMP,
    closedAt: null,
    assigneeKind: "bot",
    assignmentVersion: 0,
    handoffStatus: "none",
    handoffError: null,
    legacyAliases: [],
    ...overrides,
  };
}

function assignmentEventView(overrides: Record<string, unknown> = {}) {
  return {
    eventId: "event-1",
    itemId: "item-1",
    versionAfter: 1,
    fromBotId: "bot-a",
    fromBotName: "Alpha",
    fromAssigneeKind: "bot",
    fromChatId: "chat-home",
    fromNumber: 1,
    toBotId: "bot-b",
    toBotName: "Beta",
    toAssigneeKind: "bot",
    toChatId: "chat-b-home",
    toNumber: 1,
    actorKind: "owner",
    actorId: "owner",
    note: "Please take over",
    createdAt: SNAPSHOT_TIMESTAMP,
    ...overrides,
  };
}

function commentView(overrides: Record<string, unknown> = {}) {
  return {
    commentId: "comment-1",
    itemId: "item-1",
    authorKind: "owner",
    authorId: "owner",
    body: "Keep the context",
    createdAt: SNAPSHOT_TIMESTAMP,
    ...overrides,
  };
}

function workspaceSnapshot(environmentId: EnvironmentId, overrides: Record<string, unknown> = {}) {
  const homeChat = makeChat(environmentId);
  return {
    bot: {
      botId: String(BOT_ID),
      name: "Alpha",
      templateId: null,
      status: "active",
      pausedAt: null,
      activeEpoch: 1,
      defaultMachine: null,
      projectBindings: [],
      mascot: null,
      createdAt: SNAPSHOT_TIMESTAMP,
      updatedAt: SNAPSHOT_TIMESTAMP,
    },
    homeChat,
    chats: [homeChat],
    items: [],
    itemCommentsByItemId: {},
    waits: [],
    workers: [],
    now: { needsYou: 0, working: 0, needs: [], passiveWaits: [] },
    automations: [],
    connectors: [],
    groups: [],
    switchStatus: null,
    changeSeq: 1,
    actions: [],
    undeliveredResults: [],
    ...overrides,
  };
}

function proactiveSettings(environmentId: EnvironmentId, overrides: Record<string, unknown> = {}) {
  return {
    botId: BOT_ID,
    lookAround: { enabled: true, schedule: "0 9 * * *", focus: "PRs and reviews" },
    tidyUp: { enabled: true, schedule: "0 3 * * *" },
    lastTidyRevisionId: null,
    updatedAt: SNAPSHOT_TIMESTAMP,
    environmentId,
    ...overrides,
  };
}

function actionTrace(
  environmentId: EnvironmentId = ENVIRONMENT_ID,
  overrides: Record<string, unknown> = {},
) {
  return {
    actionId: "action-1",
    operationId: "operation-1",
    stepKey: "deliver",
    commandType: "thread.send",
    commandId: "command-1",
    runId: "run-1",
    targetEnvironmentId: String(environmentId),
    targetThreadId: String(THREAD_ID),
    status: "frozen_unknown",
    attemptNumber: 2,
    lastError: "The target did not acknowledge the command.",
    createdAt: SNAPSHOT_TIMESTAMP,
    updatedAt: SNAPSHOT_TIMESTAMP,
    ...overrides,
  };
}

function suggestionView(overrides: Record<string, unknown> = {}) {
  return {
    suggestionId: "s1",
    botId: String(BOT_ID),
    runId: null,
    title: "Inspect failing build",
    why: "The last CI run failed",
    ask: "Want me to check the log?",
    link: "https://www.example.com/docs",
    source: "look_around",
    status: "open",
    createdAt: SNAPSHOT_TIMESTAMP,
    resolvedAt: null,
    ...overrides,
  };
}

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
    createdAt: SNAPSHOT_TIMESTAMP,
    updatedAt: SNAPSHOT_TIMESTAMP,
    committedAt: null,
    ...overrides,
  };
}

function manifestView(overrides: Record<string, unknown> = {}) {
  return {
    format: "t3-bot-backup",
    manifestVersion: 1,
    createdAt: SNAPSHOT_TIMESTAMP,
    db: { path: "statev2.sqlite", sha256: "a".repeat(64), bytes: 4096, schemaVersion: 12 },
    blobs: [
      { sha256: "b".repeat(64), bytes: 10 },
      { sha256: "c".repeat(64), bytes: 20 },
    ],
    manifestDigest: "d".repeat(64),
    ...overrides,
  };
}

function verificationView(manifest = manifestView()) {
  return { backupDir: "/backups/one", manifest, dbPath: "/backups/one/statev2.sqlite" };
}

function importPlanView(overrides: Record<string, unknown> = {}) {
  return {
    sourceDir: "/bots/alpha",
    scannedAt: SNAPSHOT_TIMESTAMP,
    items: [{ id: "soul", kind: "soul" }],
    excluded: [],
    warnings: [],
    ...overrides,
  };
}

function importApplyResultView(overrides: Record<string, unknown> = {}) {
  return {
    botId: String(BOT_ID),
    applied: [{ id: "soul", kind: "soul", status: "imported" }],
    skipped: [],
    warnings: [],
    ...overrides,
  };
}

function switchRecord(overrides: Record<string, unknown> = {}) {
  return {
    switchId: "switch-1",
    botId: BOT_ID,
    fromMachineId: "environment:a",
    toMachineId: "environment:b",
    expectedEpoch: 3,
    newEpoch: null,
    sourceOffline: false,
    status: "initiated",
    inFlightActions: [],
    snapshotDigest: null,
    createdAt: SNAPSHOT_TIMESTAMP,
    updatedAt: SNAPSHOT_TIMESTAMP,
    ...overrides,
  };
}

function coordinatorState(overrides: Record<string, unknown> = {}) {
  return {
    botId: BOT_ID,
    activeMachineId: String(ENVIRONMENT_ID),
    activeEpoch: 1,
    status: "active",
    pendingSwitchId: null,
    recordedHomeMachineId: null,
    updatedAt: SNAPSHOT_TIMESTAMP,
    ...overrides,
  };
}

function groupThreadView(overrides: Record<string, unknown> = {}) {
  return {
    id: "thread-1",
    groupId: "group-1",
    title: "Ship it",
    createdAt: SNAPSHOT_TIMESTAMP,
    updatedAt: SNAPSHOT_TIMESTAMP,
    ...overrides,
  };
}

function groupMessageView(sequence: number, overrides: Record<string, unknown> = {}) {
  return {
    id: `m-${sequence}`,
    groupId: "group-1",
    threadId: "thread-1",
    sequence,
    senderKind: "user",
    senderBotId: null,
    text: `Message ${sequence}`,
    scope: "group_room",
    mentions: [],
    mentionedAll: false,
    targets: [],
    loopStopped: false,
    hopDepth: 0,
    nextHopDepth: 0,
    turnGeneration: 0,
    clientRequestId: `req-${sequence}`,
    createdAt: SNAPSHOT_TIMESTAMP,
    ...overrides,
  };
}

function groupView(overrides: Record<string, unknown> = {}) {
  return {
    id: "group-1",
    name: "Release room",
    replyMode: { kind: "mentions" },
    scope: "group_room",
    createdAt: SNAPSHOT_TIMESTAMP,
    updatedAt: SNAPSHOT_TIMESTAMP,
    ...overrides,
  };
}

function workerView(environmentId: EnvironmentId, overrides: Record<string, unknown> = {}) {
  return {
    workerId: "worker-1",
    idempotencyKey: "worker-key-1",
    botId: BOT_ID,
    itemId: null,
    chatId: "chat-home",
    workerEnvironmentId: environmentId,
    workerThreadId: THREAD_ID,
    commandId: "command-1",
    commandType: "thread.send",
    bindingId: "binding-1",
    outboxActionId: null,
    botEpoch: 1,
    controlVersion: 1,
    payload: {},
    createdAt: SNAPSHOT_TIMESTAMP,
    updatedAt: SNAPSHOT_TIMESTAMP,
    control: {
      environmentId,
      threadId: THREAD_ID,
      botId: BOT_ID,
      bindingId: "binding-1",
      state: "bot_managed",
      controlVersion: 1,
      updatedAt: SNAPSHOT_TIMESTAMP,
    },
    runStatus: "running",
    latestRunId: "run-7",
    ...overrides,
  };
}

function installDefaultHomeHandlers(environmentId: EnvironmentId) {
  setHandler("bots.workspace.get", () => workspaceSnapshot(environmentId));
  setHandler("bots.suggestions.list", () => ({ suggestions: [] }));
  setHandler("bots.proactive.get", () => proactiveSettings(environmentId));
  setHandler("bots.homeWriteIntents.list", () => ({ intents: [] }));
  setHandler("bots.changes.list", () => ({
    latestSeq: 1,
    changes: [],
    resetRequired: false,
  }));
  setHandler("bots.groups.threads.list", () => ({ threads: [], nextCursor: null }));
  setHandler("bots.groups.messages.list", () => ({
    messages: [],
    hasMore: false,
    hasMoreOlder: false,
    hasMoreNewer: false,
    nextAfterSequence: 0,
    latestSequence: 0,
  }));
}

type Mounted = {
  readonly host: HTMLElement;
  readonly flush: () => Promise<void>;
  readonly rerender: (element: ReactNode) => Promise<void>;
  readonly unmount: () => Promise<void>;
};

const mountedCleanups: Array<() => Promise<void>> = [];
let environmentCounter = 0;

function nextEnvironmentId(): EnvironmentId {
  environmentCounter += 1;
  return EnvironmentId.make(`environment:behavior-${environmentCounter}`);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks() {
  await act(async () => {
    for (let index = 0; index < 12; index += 1) await Promise.resolve();
  });
}

async function actCall<T>(fn: () => Promise<T>): Promise<T> {
  let result!: T;
  await act(async () => {
    result = await fn();
  });
  await flushMicrotasks();
  return result;
}

async function mount(element: ReactNode): Promise<Mounted> {
  const reactGlobal = globalThis as typeof globalThis & {
    IS_REACT_ACT_ENVIRONMENT?: boolean;
  };
  reactGlobal.IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let cleanedUp = false;
  const cleanup = async () => {
    if (cleanedUp) return;
    cleanedUp = true;
    await act(async () => root.unmount());
    host.remove();
  };
  mountedCleanups.push(cleanup);
  await act(async () => {
    root.render(element);
  });
  await flushMicrotasks();
  return {
    host,
    flush: flushMicrotasks,
    rerender: async (next) => {
      await act(async () => {
        root.render(next);
      });
      await flushMicrotasks();
    },
    unmount: cleanup,
  };
}

async function click(target: Element | null | undefined) {
  expect(target).toBeDefined();
  await act(async () => {
    (target as HTMLElement).click();
  });
  await flushMicrotasks();
}

async function changeInput(target: Element | null | undefined, value: string) {
  expect(target).toBeDefined();
  const input = target as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await flushMicrotasks();
}

async function emitContentSize(target: Element | null | undefined, width: number, height: number) {
  expect(target).toBeDefined();
  const emit = (
    target as Element & {
      readonly __emitContentSizeChange?: (width: number, height: number) => void;
    }
  ).__emitContentSizeChange;
  expect(emit).toBeDefined();
  await act(async () => {
    emit?.(width, height);
  });
  await flushMicrotasks();
}

async function emitScroll(
  target: Element | null | undefined,
  input: {
    readonly y: number;
    readonly contentHeight: number;
    readonly viewportHeight: number;
  },
) {
  expect(target).toBeDefined();
  const emit = (
    target as Element & {
      readonly __emitScroll?: (event: {
        readonly nativeEvent: {
          readonly contentOffset: { readonly x: number; readonly y: number };
          readonly contentSize: { readonly width: number; readonly height: number };
          readonly layoutMeasurement: { readonly width: number; readonly height: number };
        };
      }) => void;
    }
  ).__emitScroll;
  expect(emit).toBeDefined();
  await act(async () => {
    emit?.({
      nativeEvent: {
        contentOffset: { x: 0, y: input.y },
        contentSize: { width: 320, height: input.contentHeight },
        layoutMeasurement: { width: 320, height: input.viewportHeight },
      },
    });
  });
  await flushMicrotasks();
}

async function focusEditor(target: Element | null | undefined) {
  expect(target).toBeDefined();
  await act(async () => {
    (target as HTMLElement).focus();
  });
  await flushMicrotasks();
}

async function blurEditor(target: Element | null | undefined) {
  expect(target).toBeDefined();
  await act(async () => {
    const element = target as HTMLElement;
    element.focus?.();
    element.blur();
  });
  await flushMicrotasks();
}

async function selectInputRange(target: Element | null | undefined, start: number, end: number) {
  expect(target).toBeDefined();
  const emit = (
    target as Element & {
      readonly __emitSelectionChange?: (selection: {
        readonly start: number;
        readonly end: number;
      }) => void;
    }
  ).__emitSelectionChange;
  expect(emit).toBeDefined();
  await act(async () => {
    emit?.({ start, end });
  });
  await flushMicrotasks();
}

function groupMessageInput(root: ParentNode): HTMLInputElement | null {
  return root.querySelector(
    'input[placeholder="Message the group chat"]',
  ) as HTMLInputElement | null;
}

function allInteractive(root: ParentNode): HTMLElement[] {
  return [
    ...root.querySelectorAll(
      'button, [role="button"], [role="switch"], [role="radio"], [role="tab"], [role="checkbox"]',
    ),
  ] as HTMLElement[];
}

function byLabel(root: ParentNode, label: string): HTMLElement {
  const match = allInteractive(root).find(
    (element) => element.getAttribute("aria-label") === label,
  );
  expect(match, `control with aria-label "${label}"`).toBeDefined();
  return match!;
}

function byLabelPrefix(root: ParentNode, prefix: string): HTMLElement {
  const match = allInteractive(root).find((element) =>
    element.getAttribute("aria-label")?.startsWith(prefix),
  );
  expect(match, `control with aria-label starting with "${prefix}"`).toBeDefined();
  return match!;
}

function byText(root: ParentNode, text: string): HTMLElement {
  const match = allInteractive(root).find((element) => element.textContent?.trim() === text);
  expect(match, `control with text "${text}"`).toBeDefined();
  return match!;
}

function buttonsByText(root: ParentNode, text: string): HTMLElement[] {
  return allInteractive(root).filter((element) => element.textContent?.trim() === text);
}

function isDisabledControl(element: HTMLElement): boolean {
  return element.hasAttribute("disabled") || element.getAttribute("aria-disabled") === "true";
}

afterEach(async () => {
  while (mountedCleanups.length > 0) {
    const cleanup = mountedCleanups.pop()!;
    await cleanup();
  }
  vi.useRealTimers();
  mocks.useRealHooks = false;
  mocks.canOperate = true;
  mocks.home = null;
  mocks.botList = null;
  mocks.aggregatedBotList = null;
  mocks.mobileBotsEnvironmentIds = [];
  mocks.botTemplatesEnvironmentIds = [];
  mocks.serverConfigByEnvironment = {};
  mocks.botMemory = null;
  mocks.botTemplates = null;
  mocks.resolveHomeTarget = async () => ({ ok: true as const, value: null });
  mocks.navigations = [];
  mocks.dispatches = [];
  mocks.navigationRoutes = [{ name: "Home" }];
  mocks.navigationFocused = true;
  mocks.visitedNavigationActions = new WeakSet<object>();
  mocks.threadOpens = [];
  mocks.confirmRequests = [];
  mocks.alertRequests = [];
  mocks.preventRemove = null;
  mocks.promptRequests = [];
  mocks.clipboardWrites = [];
  mocks.clipboardFails = false;
  mocks.catalogOptions = null;
  mocks.catalogPrefills = [];
  mocks.customUrlOpens = 0;
  mocks.flushEditorInput = null;
  mocks.scrollCalls = [];
  mocks.threadShells = [];
  mocks.environments = [];
  mocks.projects = [];
  mocks.serverConfig = {
    providers: [],
    environment: { capabilities: { bots: true } },
  };
  mocks.preparedConnection = { _tag: "None" };
  (globalThis as { __openedUrls?: string[] }).__openedUrls = [];
  getThreadBotOfferStore().reset();
  resetRpc();
  for (const scope of [
    { environmentId: String(ENVIRONMENT_ID), groupId: "group-1", threadId: "thread-1" },
    { environmentId: String(ENVIRONMENT_ID), groupId: "group-room-a", threadId: "thread-a1" },
    { environmentId: String(ENVIRONMENT_ID), groupId: "group-room-a", threadId: "thread-a2" },
    { environmentId: String(ENVIRONMENT_ID), groupId: "group-room-b", threadId: "thread-b1" },
    {
      environmentId: String(OTHER_ENVIRONMENT_ID),
      groupId: "group-room-a",
      threadId: "thread-a1",
    },
  ]) {
    botGroupDrafts.clear(scope);
  }
});

let latestHome: ReturnType<typeof useBotHome> | null = null;
let latestHomeRaw: ReturnType<typeof useBotHome> | null = null;
let latestList: ReturnType<typeof useMobileBots> | null = null;
let latestTemplates: ReturnType<typeof useBotTemplates> | null = null;
let latestThreadTarget: ReturnType<typeof useThreadBotHomeTarget> | null = null;

const UNWRAPPED_HOOK_METHODS = new Set([
  "cancelSwitch",
  "moveBot",
  "loadEarlierGroupMessages",
  "sendGroupMessage",
]);

function wrapHookValue<T extends object>(value: T): T {
  return new Proxy(value, {
    get(target, property, receiver) {
      const member = Reflect.get(target, property, receiver);
      if (typeof member !== "function") return member;
      return (...args: unknown[]) => {
        if (UNWRAPPED_HOOK_METHODS.has(String(property))) {
          return member.apply(target, args);
        }
        return act(async () => {
          const result = await member.apply(target, args);
          for (let index = 0; index < 12; index += 1) await Promise.resolve();
          return result;
        });
      };
    },
  });
}

function HomeProbe(props: { readonly environmentId: EnvironmentId; readonly botId: BotId }) {
  const home = useBotHome(props.environmentId, props.botId);
  useEffect(() => {
    latestHomeRaw = home;
    latestHome = wrapHookValue(home);
  });
  return null;
}

function ListProbe(props: { readonly environmentId: EnvironmentId }) {
  const list = useMobileBots(props.environmentId, true);
  useEffect(() => {
    latestList = wrapHookValue(list);
  });
  return null;
}

function GroupWorkspaceProbe(props: { readonly environmentId: EnvironmentId }) {
  useBotGroupWorkspace({
    environmentId: props.environmentId,
    groupId: "group-1",
    threadId: "thread-1",
    active: true,
  });
  return null;
}

function BotChangesSyncProbe(props: { readonly environmentId: EnvironmentId }) {
  const focused = useBotFocusAndForeground();
  useBotChangesSync(props.environmentId, focused);
  return null;
}

function TemplatesProbe(props: { readonly environmentId: EnvironmentId }) {
  const templates = useBotTemplates(props.environmentId);
  useEffect(() => {
    latestTemplates = wrapHookValue(templates);
  });
  return null;
}

function ThreadTargetProbe(props: {
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | null;
  readonly canOperate?: boolean;
  readonly active?: boolean;
}) {
  const target = useThreadBotHomeTarget(
    props.environmentId,
    props.threadId,
    props.canOperate ?? true,
    props.active ?? true,
  );
  useEffect(() => {
    latestThreadTarget = target;
  });
  return null;
}

async function mountHome(environmentId: EnvironmentId, botId: BotId = BOT_ID) {
  mocks.canOperate = true;
  mocks.useRealHooks = true;
  latestHome = null;
  latestHomeRaw = null;
  return mount(createElement(HomeProbe, { environmentId, botId }));
}

describe("useBotHome RPC behavior", () => {
  it("hydrates the whole workspace snapshot and its auxiliary reads", async () => {
    const environmentId = nextEnvironmentId();
    installDefaultHomeHandlers(environmentId);
    const sideChat = makeChat(environmentId, {
      chatId: "chat-side",
      kind: "side",
      title: "Side",
      threadId: ThreadId.make("thread-side"),
    });
    const action = actionTrace(environmentId, {
      itemId: "item-1",
      workerId: "worker-1",
      delegationId: "delegation-1",
      reportKind: "completed",
      reportConfirmed: true,
    });
    const wait = {
      waitId: "wait-1",
      botId: BOT_ID,
      kind: "approval",
      status: "active",
      version: 1,
      resolution: null,
      resolvedAt: null,
      decision: null,
    };
    setHandler("bots.workspace.get", () =>
      workspaceSnapshot(environmentId, {
        actions: [action],
        chats: [makeChat(environmentId), sideChat],
        groups: [groupView()],
        waits: [wait],
        workers: [workerView(environmentId)],
        now: {
          needsYou: 1,
          working: 2,
          needs: [{ key: "wait:wait-1", kind: "approval", title: "Approve?", chatId: null }],
          passiveWaits: [],
        },
        automations: [
          {
            automationId: "automation-1",
            botId: String(BOT_ID),
            name: "Morning digest",
            description: null,
            schedule: "0 9 * * *",
            timeZone: "UTC",
            enabled: true,
            status: "active",
            config: { prompt: "Summarize" },
            nextRunAt: SNAPSHOT_TIMESTAMP,
            lastRunAt: null,
          },
        ],
        connectors: [
          {
            accountId: "telegram-1",
            botId: String(BOT_ID),
            platform: "telegram",
            externalAccountId: "tg-42",
            displayName: "  ",
            status: "paired",
            updatedAt: SNAPSHOT_TIMESTAMP,
          },
        ],
        undeliveredResults: [
          {
            outcomeId: "outcome-1",
            consumerKind: "chat",
            resultState: "success",
            deliveryState: "owed",
            finalText: "Done",
            errorCode: null,
            errorMessage: null,
            settledAt: SNAPSHOT_TIMESTAMP,
            updatedAt: SNAPSHOT_TIMESTAMP,
          },
        ],
        switchStatus: coordinatorState({ activeEpoch: 4 }),
        changeSeq: 12,
      }),
    );
    setHandler("bots.suggestions.list", () => ({
      suggestions: [
        suggestionView({ suggestionId: "s1", status: "open" }),
        suggestionView({ suggestionId: "s2", status: "accepted" }),
      ],
    }));
    setHandler("bots.proactive.get", () =>
      proactiveSettings(environmentId, { lastTidyRevisionId: 5 }),
    );
    setHandler("bots.homeWriteIntents.list", () => ({
      intents: [
        writeIntent(),
        writeIntent({ intentId: "intent-conflict", status: "conflict" }),
        writeIntent({ intentId: "intent-committed", status: "committed" }),
        writeIntent({ intentId: "intent-rejected", status: "rejected" }),
      ],
    }));

    await mountHome(environmentId);
    await flushMicrotasks();

    expect(callsFor("bots.workspace.get")[0]?.payload).toEqual({
      botId: BOT_ID,
      includeAllItems: true,
    });
    expect(callsFor("bots.suggestions.list")[0]?.payload).toEqual({
      botId: BOT_ID,
      status: "open",
    });
    expect(callsFor("bots.proactive.get")[0]?.payload).toEqual({ botId: BOT_ID });
    expect(callsFor("bots.homeWriteIntents.list")[0]?.payload).toEqual({ botId: BOT_ID });
    expect(latestHome?.bot?.name).toBe("Alpha");
    expect(latestHome?.sideChats.map((chat) => chat.chatId)).toEqual(["chat-side"]);
    expect(latestHome?.actions.map((row) => row.actionId)).toEqual(["action-1"]);
    expect(latestHome?.actions[0]).toMatchObject({
      itemId: "item-1",
      workerId: "worker-1",
      delegationId: "delegation-1",
      reportKind: "completed",
      reportConfirmed: true,
    });
    expect(latestHome?.workers).toHaveLength(1);
    expect(latestHome?.workers[0]).toMatchObject({
      status: "running",
      latestRunId: "run-7",
    });
    expect(latestHome?.workerIds[`${String(environmentId)}:${String(THREAD_ID)}`]).toBe("worker-1");
    expect(latestHome?.selectedGroupId).toBe("group-1");
    expect(latestHome?.waits).toHaveLength(1);
    expect(latestHome?.now?.working).toBe(2);
    expect(latestHome?.automations).toHaveLength(1);
    expect(latestHome?.connectorAccounts[0]?.displayName).toBe("tg-42");
    expect(latestHome?.undeliveredResults).toHaveLength(1);
    expect(latestHome?.coordinatorStatus?.activeEpoch).toBe(4);
    expect(latestHome?.suggestions.map((row) => row.suggestionId)).toEqual(["s1"]);
    expect(latestHome?.lastTidyRevisionId).toBe(5);
    expect(latestHome?.homeWriteIntents.map((row) => row.intentId)).toEqual([
      "intent-pending",
      "intent-conflict",
    ]);
  });

  it("answers a wait with a retry-stable request id, acknowledges success, and updates the row", async () => {
    const environmentId = nextEnvironmentId();
    installDefaultHomeHandlers(environmentId);
    const wait = {
      waitId: "wait-1",
      botId: BOT_ID,
      kind: "approval",
      status: "active",
      version: 1,
      resolution: null,
      resolvedAt: null,
      decision: null,
    };
    setHandler("bots.workspace.get", () => workspaceSnapshot(environmentId, { waits: [wait] }));
    let waiter = 0;
    setHandler("bots.waits.answer", (payload) => {
      waiter += 1;
      if (waiter === 1) throw new Error("offline");
      const input = payload as {
        readonly clientRequestId: string;
        readonly decision: { readonly kind: string; readonly text?: string };
        readonly expectedVersion?: number;
      };
      if (input.clientRequestId.length === 0) throw new Error("missing request id");
      if (input.expectedVersion !== 3) throw new Error("expected version was not sent");
      return {
        outcome: "applied",
        wait: {
          ...wait,
          status: "resolved",
          version: 2,
          resolution: input.decision.text ?? input.decision.kind,
          resolvedAt: SNAPSHOT_TIMESTAMP,
          decision: input.decision,
        },
        deliveryActionId: null,
        deliveryDeferredReason: null,
      };
    });

    await mountHome(environmentId);
    const input = {
      waitId: "wait-1",
      decision: { kind: "answer" as const, text: "  Ship it " },
      expectedVersion: 3,
    };
    const first = await latestHome!.answerWait(input);
    await flushMicrotasks();
    const second = await latestHome!.answerWait(input);
    await flushMicrotasks();
    expect(first).toMatchObject({ ok: false });
    expect(second).toMatchObject({ ok: true });
    const payloads = callsFor("bots.waits.answer").map(
      (call) => call.payload as { readonly clientRequestId: string },
    );
    expect(payloads).toHaveLength(2);
    expect(payloads[0]?.clientRequestId).toBe(payloads[1]?.clientRequestId);
    expect(payloads[0]).toMatchObject({
      botId: BOT_ID,
      waitId: "wait-1",
      expectedVersion: 3,
      decision: { kind: "answer", text: "Ship it" },
    });
    expect(latestHome?.waits[0]).toMatchObject({
      waitId: "wait-1",
      status: "resolved",
      version: 2,
    });

    await latestHome!.answerWait(input);
    await flushMicrotasks();
    const afterAck = callsFor("bots.waits.answer").map(
      (call) => call.payload as { readonly clientRequestId: string },
    );
    expect(afterAck).toHaveLength(3);
    expect(afterAck[2]?.clientRequestId).not.toBe(afterAck[1]?.clientRequestId);

    const invalid = await latestHome!.answerWait({
      waitId: "wait-1",
      decision: { kind: "answer", text: "   " },
    });
    expect(invalid).toMatchObject({ ok: false });
    expect(callsFor("bots.waits.answer")).toHaveLength(3);
  });

  it("rechecks an action, upserts the trace and refreshes the workspace", async () => {
    const environmentId = nextEnvironmentId();
    installDefaultHomeHandlers(environmentId);
    let rechecked = false;
    setHandler("bots.workspace.get", () =>
      workspaceSnapshot(environmentId, {
        actions: [
          actionTrace(environmentId, { status: rechecked ? "completed" : "frozen_unknown" }),
        ],
      }),
    );
    setHandler("bots.actions.recheck", () => {
      rechecked = true;
      return { action: actionTrace(environmentId, { status: "completed" }), resolved: true };
    });

    await mountHome(environmentId);
    const before = callsFor("bots.workspace.get").length;
    const result = await latestHome!.recheckAction(" action-1 ");
    await flushMicrotasks();
    expect(result).toMatchObject({ ok: true });
    expect(callsFor("bots.actions.recheck")[0]?.payload).toEqual({
      botId: BOT_ID,
      actionId: "action-1",
    });
    expect(callsFor("bots.workspace.get").length).toBeGreaterThan(before);
    expect(latestHome?.actions[0]?.status).toBe("completed");
  });

  it("ensures a failed side chat is ready and refreshes its side-chat row", async () => {
    const environmentId = nextEnvironmentId();
    installDefaultHomeHandlers(environmentId);
    const failedSide = makeChat(environmentId, {
      chatId: "chat-side",
      kind: "side",
      title: "Side",
      threadId: null,
      environmentId: null,
      locationState: "failed",
    });
    setHandler("bots.workspace.get", () =>
      workspaceSnapshot(environmentId, { chats: [makeChat(environmentId), failedSide] }),
    );
    setHandler("bots.chats.ensureReady", () => ({
      chat: makeChat(environmentId, {
        chatId: "chat-side",
        kind: "side",
        title: "Side",
        threadId: ThreadId.make("thread-side"),
        locationState: "ready",
      }),
    }));

    await mountHome(environmentId);
    const result = await latestHome!.ensureChatReady(" chat-side ");
    await flushMicrotasks();
    expect(result).toMatchObject({ ok: true });
    expect(callsFor("bots.chats.ensureReady")[0]?.payload).toEqual({
      botId: BOT_ID,
      chatId: "chat-side",
    });
    expect(latestHome?.sideChats[0]).toMatchObject({
      chatId: "chat-side",
      locationState: "ready",
      threadId: ThreadId.make("thread-side"),
    });

    const invalid = await latestHome!.ensureChatReady(" ");
    expect(invalid).toMatchObject({ ok: false });
    expect(callsFor("bots.chats.ensureReady")).toHaveLength(1);
  });

  it("drops a delayed cancelSwitch reply after another Bot is selected and applies a current one", async () => {
    const environmentId = nextEnvironmentId();
    const otherBotId = BotId.make("bot-2");
    installDefaultHomeHandlers(environmentId);
    let otherCoordinator = coordinatorState({ botId: otherBotId, activeEpoch: 2 });
    setHandler("bots.workspace.get", (payload) =>
      workspaceSnapshot(environmentId, {
        bot: {
          ...workspaceSnapshot(environmentId).bot,
          botId: String((payload as { readonly botId: BotId }).botId),
        },
        switchStatus:
          (payload as { readonly botId: BotId }).botId === BOT_ID
            ? coordinatorState({ activeEpoch: 1 })
            : otherCoordinator,
      }),
    );
    const cancelGate = deferred<ReturnType<typeof switchRecord>>();
    setHandler("bots.switch.cancel", () => cancelGate.promise);

    const mounted = await mountHome(environmentId, BOT_ID);
    const pendingCancel = latestHome!.cancelSwitch("switch-1");
    await flushMicrotasks();
    expect(callsFor("bots.switch.cancel")[0]?.payload).toEqual({
      botId: BOT_ID,
      switchId: "switch-1",
    });

    await mounted.rerender(createElement(HomeProbe, { environmentId, botId: otherBotId }));
    await flushMicrotasks();
    expect(latestHome?.coordinatorStatus?.activeEpoch).toBe(2);

    await act(async () => {
      cancelGate.resolve(
        switchRecord({
          botId: BOT_ID,
          status: "failed",
          newEpoch: null,
        }),
      );
      await pendingCancel;
    });
    await flushMicrotasks();
    expect(latestHome?.coordinatorStatus?.activeEpoch).toBe(2);
    expect(latestHome?.switchGate.switch).toBeNull();

    setHandler("bots.switch.cancel", () => {
      otherCoordinator = coordinatorState({
        botId: otherBotId,
        activeMachineId: String(environmentId),
        activeEpoch: 2,
        status: "paused_switching",
        pendingSwitchId: "switch-b",
      });
      return switchRecord({
        botId: otherBotId,
        switchId: "switch-b",
        fromMachineId: String(environmentId),
        toMachineId: "environment:target",
        expectedEpoch: 2,
        status: "initiated",
      });
    });
    await actCall(() => latestHome!.cancelSwitch("switch-b"));
    expect(latestHome?.switchGate.switch?.switchId).toBe("switch-b");
    expect(latestHome?.coordinatorStatus?.status).toBe("paused_switching");
  });

  it("moves a Bot in one switchMove call with replay keys and guard-scoped completion", async () => {
    const environmentId = nextEnvironmentId();
    installDefaultHomeHandlers(environmentId);
    setHandler("bots.workspace.get", () =>
      workspaceSnapshot(environmentId, {
        switchStatus: coordinatorState({ activeEpoch: 3, activeMachineId: String(environmentId) }),
      }),
    );
    let attempt = 0;
    setHandler("bots.switch.move", (payload) => {
      attempt += 1;
      if (attempt === 1) throw new Error("offline");
      return {
        replayed: false,
        botId: BOT_ID,
        switchId: `switch-${attempt}`,
        fromMachineId: String(environmentId),
        toMachineId: String(
          (payload as { readonly targetEnvironmentId: string }).targetEnvironmentId,
        ),
        expectedEpoch: 3,
        newEpoch: 4,
        snapshotDigest: "digest",
        materializedDir: "/bots/alpha",
        verifiedFiles: 2,
        revokedSource: false,
        state: coordinatorState({
          activeMachineId: String(
            (payload as { readonly targetEnvironmentId: string }).targetEnvironmentId,
          ),
          activeEpoch: 4,
          status: "active",
        }),
      };
    });

    await mountHome(environmentId);
    const first = await actCall(() =>
      latestHome!.moveBot({
        targetEnvironmentId: " environment:b ",
        sourceOffline: true,
      }),
    );
    expect(first).toMatchObject({ ok: false });
    const second = await actCall(() =>
      latestHome!.moveBot({
        targetEnvironmentId: " environment:b ",
        sourceOffline: true,
      }),
    );
    expect(second).toMatchObject({ ok: true });
    const third = await actCall(() =>
      latestHome!.moveBot({
        targetEnvironmentId: " environment:b ",
        sourceOffline: true,
      }),
    );
    expect(third).toMatchObject({ ok: true });
    const payloads = callsFor("bots.switch.move").map(
      (call) => call.payload as { readonly clientRequestId: string },
    );
    expect(payloads).toHaveLength(3);
    expect(payloads[0]).toMatchObject({
      botId: BOT_ID,
      targetEnvironmentId: EnvironmentId.make("environment:b"),
      expectedEpoch: 3,
      sourceOffline: true,
    });
    expect(payloads[0]?.clientRequestId).toBe(payloads[1]?.clientRequestId);
    expect(payloads[2]?.clientRequestId).not.toBe(payloads[1]?.clientRequestId);
    expect(callsFor("bots.switch.preflight")).toHaveLength(0);
  });

  it("sends a stable switchId with a sourceOffline move and replays the same request key", async () => {
    const environmentId = nextEnvironmentId();
    installDefaultHomeHandlers(environmentId);
    setHandler("bots.workspace.get", () =>
      workspaceSnapshot(environmentId, {
        switchStatus: coordinatorState({ activeEpoch: 3, activeMachineId: String(environmentId) }),
      }),
    );
    let attempt = 0;
    setHandler("bots.switch.move", (payload) => {
      attempt += 1;
      if (attempt === 1) throw new Error("offline");
      return {
        replayed: false,
        botId: BOT_ID,
        switchId: (payload as { readonly switchId: string }).switchId,
        fromMachineId: String(environmentId),
        toMachineId: "environment:b",
        expectedEpoch: 3,
        newEpoch: 4,
        snapshotDigest: "digest",
        materializedDir: "/bots/alpha",
        verifiedFiles: 2,
        revokedSource: false,
        state: coordinatorState({ activeMachineId: "environment:b", activeEpoch: 4 }),
      };
    });
    await mountHome(environmentId);
    const first = await actCall(() =>
      latestHome!.moveBot({
        targetEnvironmentId: "environment:b",
        sourceOffline: true,
        switchId: "switch-stable-1",
      }),
    );
    expect(first).toMatchObject({ ok: false });
    const second = await actCall(() =>
      latestHome!.moveBot({
        targetEnvironmentId: "environment:b",
        sourceOffline: true,
        switchId: "switch-stable-1",
      }),
    );
    expect(second).toMatchObject({ ok: true });
    const payloads = callsFor("bots.switch.move").map(
      (call) =>
        call.payload as {
          readonly clientRequestId: string;
          readonly switchId?: string;
          readonly sourceOffline?: boolean;
        },
    );
    expect(payloads).toHaveLength(2);
    expect(payloads[0]?.switchId).toBe("switch-stable-1");
    expect(payloads[1]?.switchId).toBe("switch-stable-1");
    expect(payloads[0]?.sourceOffline).toBe(true);
    expect(payloads[1]?.clientRequestId).toBe(payloads[0]?.clientRequestId);
  });

  it("does not clear a newly selected Bot's chats when a delayed move settles", async () => {
    const environmentId = nextEnvironmentId();
    const otherBotId = BotId.make("bot-2");
    installDefaultHomeHandlers(environmentId);
    setHandler("bots.workspace.get", (payload) =>
      workspaceSnapshot(environmentId, {
        bot: {
          ...workspaceSnapshot(environmentId).bot,
          botId: String((payload as { readonly botId: BotId }).botId),
        },
        homeChat:
          (payload as { readonly botId: BotId }).botId === BOT_ID
            ? makeChat(environmentId)
            : makeChat(environmentId, {
                chatId: "chat-other",
                botId: otherBotId,
                threadId: ThreadId.make("thread-other"),
              }),
        chats:
          (payload as { readonly botId: BotId }).botId === BOT_ID
            ? [makeChat(environmentId)]
            : [
                makeChat(environmentId, {
                  chatId: "chat-other",
                  botId: otherBotId,
                  threadId: ThreadId.make("thread-other"),
                }),
              ],
      }),
    );
    const moveGate = deferred<Record<string, unknown>>();
    setHandler("bots.switch.move", () => moveGate.promise);

    const mounted = await mountHome(environmentId, BOT_ID);
    const pendingMove = latestHome!.moveBot({ targetEnvironmentId: "environment:b" });
    await flushMicrotasks();
    await mounted.rerender(createElement(HomeProbe, { environmentId, botId: otherBotId }));
    await flushMicrotasks();
    expect(latestHome?.homeChat?.chatId).toBe("chat-other");

    await act(async () => {
      moveGate.resolve({
        replayed: false,
        botId: BOT_ID,
        switchId: "switch-1",
        fromMachineId: String(environmentId),
        toMachineId: "environment:b",
        expectedEpoch: 1,
        newEpoch: 2,
        snapshotDigest: "digest",
        materializedDir: "/bots/alpha",
        verifiedFiles: 2,
        revokedSource: false,
        state: coordinatorState({
          activeMachineId: "environment:b",
          activeEpoch: 2,
          status: "active",
        }),
      });
      await pendingMove;
    });
    await flushMicrotasks();
    expect(latestHome?.homeChat?.chatId).toBe("chat-other");
  });

  it("resolves recovery sentinels and drives preflight, initiate, commit and reconfirm RPCs", async () => {
    const environmentId = nextEnvironmentId();
    installDefaultHomeHandlers(environmentId);
    let liveStatus = coordinatorState({
      activeMachineId: String(environmentId),
      activeEpoch: 1,
      status: "paused_switching",
      pendingSwitchId: "switch-0",
    });
    setHandler("bots.workspace.get", () =>
      workspaceSnapshot(environmentId, {
        switchStatus: liveStatus,
      }),
    );
    setHandler("bots.switch.preflight", () => ({
      ok: true,
      botId: String(BOT_ID),
      targetMachineId: "environment:b",
      requiredTools: ["git"],
      checkedAt: SNAPSHOT_TIMESTAMP,
    }));
    setHandler("bots.switch.initiate", () => {
      liveStatus = coordinatorState({
        activeMachineId: String(environmentId),
        activeEpoch: 1,
        status: "paused_switching",
        pendingSwitchId: "switch-1",
      });
      return switchRecord({
        switchId: "switch-1",
        fromMachineId: String(environmentId),
        toMachineId: "environment:b",
        expectedEpoch: 1,
        status: "initiated",
      });
    });
    setHandler("bots.switch.commit", () => {
      liveStatus = coordinatorState({
        activeMachineId: "environment:b",
        activeEpoch: 2,
        status: "recovering",
        pendingSwitchId: "switch-1",
      });
      return switchRecord({
        switchId: "switch-1",
        fromMachineId: String(environmentId),
        toMachineId: "environment:b",
        expectedEpoch: 1,
        newEpoch: 2,
        status: "committed",
      });
    });
    setHandler("bots.switch.reconfirm", (payload) => {
      liveStatus = coordinatorState({
        activeMachineId: String(
          (payload as { readonly targetEnvironmentId: string }).targetEnvironmentId,
        ),
        activeEpoch: 2,
        status: "active",
      });
      return liveStatus;
    });

    await mountHome(environmentId);
    const blocked = await latestHome!.initiateSwitch({
      targetEnvironmentId: "environment:b",
      expectedEpoch: 1,
    });
    expect(blocked).toMatchObject({ ok: false });
    expect(callsFor("bots.switch.initiate")).toHaveLength(0);

    await latestHome!.runSwitchPreflight(" environment:b ");
    await flushMicrotasks();
    expect(callsFor("bots.switch.preflight")[0]?.payload).toEqual({
      botId: BOT_ID,
      targetEnvironmentId: EnvironmentId.make("environment:b"),
    });
    expect(latestHome?.switchGate.preflight?.targetEnvironmentId).toBe("environment:b");

    await latestHome!.initiateSwitch({
      targetEnvironmentId: "environment:b",
      expectedEpoch: 1,
    });
    await flushMicrotasks();
    expect(callsFor("bots.switch.initiate")[0]?.payload).toEqual({
      botId: BOT_ID,
      targetEnvironmentId: EnvironmentId.make("environment:b"),
    });
    expect(latestHome?.coordinatorStatus?.status).toBe("paused_switching");
    expect(latestHome?.switchGate.switch?.switchId).toBe("switch-1");

    await latestHome!.commitSwitch(" switch-1 ");
    await flushMicrotasks();
    expect(callsFor("bots.switch.commit")[0]?.payload).toEqual({ switchId: "switch-1" });
    expect(latestHome?.coordinatorStatus).toMatchObject({
      activeMachineId: "environment:b",
      activeEpoch: 2,
      status: "recovering",
      pendingSwitchId: "switch-1",
    });

    await latestHome!.reconfirmCoordinator();
    await flushMicrotasks();
    expect(callsFor("bots.switch.reconfirm")[0]?.payload).toEqual({
      botId: BOT_ID,
      targetEnvironmentId: EnvironmentId.make("environment:b"),
      expectedEpoch: 2,
    });
    expect(latestHome?.coordinatorStatus?.status).toBe("active");
    expect(latestHome?.switchGate.switch).toBeNull();

    await latestHome!.reconfirmCoordinator("restore-pending");
    await flushMicrotasks();
    expect(callsFor("bots.switch.reconfirm")[1]?.payload).toEqual({
      botId: BOT_ID,
      targetEnvironmentId: EnvironmentId.make(String(environmentId)),
      expectedEpoch: 2,
    });
  });

  it("requires maintenance confirmation before restoring and wires backup/import RPCs", async () => {
    const environmentId = nextEnvironmentId();
    installDefaultHomeHandlers(environmentId);
    const manifest = manifestView();
    const verification = verificationView(manifest);
    const plan = importPlanView();
    const applyResult = importApplyResultView();
    setHandler("bots.backup.restore", () => ({
      restored: true,
      backupId: "backup-1",
      schemaVersion: 12,
      blobCount: 2,
      frozenOutboxCount: 1,
      rollbackBackupDir: "/backups/rollback",
      requiresCoordinatorReconfirm: true,
    }));
    setHandler("bots.backup.create", () => manifest);
    setHandler("bots.backup.verify", () => verification);
    setHandler("bots.import.plan", () => plan);
    setHandler("bots.import.apply", () => applyResult);

    await mountHome(environmentId);
    const refused = await latestHome!.restoreBackup("/backups/one", false);
    expect(refused).toMatchObject({ ok: false });
    expect(callsFor("bots.backup.restore")).toHaveLength(0);

    const beforeRefresh = callsFor("bots.workspace.get").length;
    const restored = await latestHome!.restoreBackup("/backups/one", true);
    await flushMicrotasks();
    expect(restored).toMatchObject({ ok: true });
    expect(callsFor("bots.backup.restore")[0]?.payload).toEqual({
      backupDir: "/backups/one",
      confirmMaintenanceRestore: true,
    });
    expect(callsFor("bots.workspace.get").length).toBeGreaterThan(beforeRefresh);

    await latestHome!.createBackup(" /backups/one ");
    await flushMicrotasks();
    expect(callsFor("bots.backup.create")[0]?.payload).toEqual({ outputDir: "/backups/one" });
    expect(latestHome?.backupManifest).toEqual(manifest);

    await latestHome!.verifyBackup(" /backups/one ");
    await flushMicrotasks();
    expect(callsFor("bots.backup.verify")[0]?.payload).toEqual({ backupDir: "/backups/one" });
    expect(latestHome?.backupVerification).toEqual(verification);

    await latestHome!.planImport({ sourceDir: " /bots/alpha " });
    await flushMicrotasks();
    expect(callsFor("bots.import.plan")[0]?.payload).toEqual({ sourceDir: "/bots/alpha" });
    expect(latestHome?.importPlan).toEqual(plan);

    await latestHome!.applyImport({ sourceDir: " /bots/alpha " });
    await flushMicrotasks();
    expect(callsFor("bots.import.apply")[0]?.payload).toEqual({
      sourceDir: "/bots/alpha",
      botId: BOT_ID,
    });
    expect(latestHome?.importApplyResult).toEqual(applyResult);

    const invalid = await latestHome!.createBackup(" ");
    expect(invalid).toMatchObject({ ok: false });
    expect(callsFor("bots.backup.create")).toHaveLength(1);
  });

  it("paginates group threads and earlier messages and guards stale scope replies", async () => {
    const environmentId = nextEnvironmentId();
    installDefaultHomeHandlers(environmentId);
    setHandler("bots.workspace.get", () =>
      workspaceSnapshot(environmentId, { groups: [groupView()] }),
    );
    setHandler("bots.groups.threads.list", (payload) => {
      const input = payload as { readonly groupId: string; readonly cursor?: string };
      if (input.groupId === "group-2")
        return {
          threads: [groupThreadView({ id: "thread-g2", groupId: "group-2" })],
          nextCursor: null,
        };
      if (input.cursor === "cursor-1") {
        return {
          threads: [groupThreadView({ id: "thread-4", title: "Later thread" })],
          nextCursor: null,
        };
      }
      return {
        threads: [
          groupThreadView({ id: "thread-1", title: "Ship it" }),
          groupThreadView({ id: "thread-2", title: "Plan it" }),
        ],
        nextCursor: "cursor-1",
      };
    });
    let heldEarlier: ReturnType<typeof deferred<Record<string, unknown>>> | null = null;
    setHandler("bots.groups.messages.list", (payload) => {
      const input = payload as {
        readonly groupId: string;
        readonly threadId: string;
        readonly beforeSequence?: number;
      };
      if (input.beforeSequence !== undefined) {
        if (heldEarlier !== null) return heldEarlier.promise;
        return {
          messages: [groupMessageView(3), groupMessageView(4)],
          hasMore: false,
          hasMoreOlder: false,
          hasMoreNewer: false,
          nextAfterSequence: 4,
          latestSequence: 6,
        };
      }
      if (input.groupId === "group-2") {
        return {
          messages: [],
          hasMore: false,
          hasMoreOlder: false,
          hasMoreNewer: false,
          nextAfterSequence: 0,
          latestSequence: 0,
        };
      }
      return {
        messages: [groupMessageView(5), groupMessageView(6)],
        hasMore: false,
        hasMoreOlder: true,
        hasMoreNewer: false,
        nextAfterSequence: 6,
        latestSequence: 6,
      };
    });

    await mountHome(environmentId);
    await flushMicrotasks();
    await flushMicrotasks();

    expect(callsFor("bots.groups.threads.list")[0]?.payload).toEqual({ groupId: "group-1" });
    expect(callsFor("bots.groups.messages.list")[0]?.payload).toEqual({
      groupId: "group-1",
      threadId: "thread-1",
    });
    expect(latestHome?.groupThreads.map((thread) => thread.id)).toEqual(["thread-1", "thread-2"]);
    expect(latestHome?.groupThreadsCursor).toBe("cursor-1");
    expect(latestHome?.selectedGroupThreadId).toBe("thread-1");
    expect(latestHome?.groupMessages.map((message) => message.sequence)).toEqual([5, 6]);
    expect(latestHome?.groupMessagesHasMoreOlder).toBe(true);
    expect(latestHome?.groupMessagesAfterSequence).toBe(6);

    await latestHome!.loadMoreGroupThreads();
    await flushMicrotasks();
    expect(callsFor("bots.groups.threads.list")[1]?.payload).toEqual({
      groupId: "group-1",
      cursor: "cursor-1",
    });
    expect(latestHome?.groupThreads.map((thread) => thread.id)).toEqual([
      "thread-1",
      "thread-2",
      "thread-4",
    ]);
    expect(latestHome?.groupThreadsCursor).toBeNull();

    await actCall(() => latestHome!.loadEarlierGroupMessages());
    expect(callsFor("bots.groups.messages.list")[1]?.payload).toEqual({
      groupId: "group-1",
      threadId: "thread-1",
      beforeSequence: 5,
    });
    expect(latestHome?.groupMessages.map((message) => message.sequence)).toEqual([3, 4, 5, 6]);
    expect(latestHome?.groupMessagesHasMoreOlder).toBe(false);

    heldEarlier = deferred<Record<string, unknown>>();
    let staleEarlier!: Promise<void>;
    await act(async () => {
      staleEarlier = latestHome!.loadEarlierGroupMessages();
      await Promise.resolve();
    });
    await flushMicrotasks();
    await latestHome!.selectGroup("group-2");
    await flushMicrotasks();
    await flushMicrotasks();
    await act(async () => {
      heldEarlier!.resolve({
        messages: [groupMessageView(1), groupMessageView(2)],
        hasMore: false,
        hasMoreOlder: false,
        hasMoreNewer: false,
        nextAfterSequence: 2,
        latestSequence: 6,
      });
      await staleEarlier;
    });
    await flushMicrotasks();
    expect(latestHome?.selectedGroupId).toBe("group-2");
    expect(latestHome?.groupMessages).toEqual([]);
  });

  it("drains group poll pages using nextAfterSequence and keeps one in-flight send per intent", async () => {
    vi.useFakeTimers();
    const environmentId = nextEnvironmentId();
    installDefaultHomeHandlers(environmentId);
    setHandler("bots.workspace.get", () =>
      workspaceSnapshot(environmentId, { groups: [groupView()] }),
    );
    setHandler("bots.groups.threads.list", () => ({
      threads: [groupThreadView()],
      nextCursor: null,
    }));
    setHandler("bots.groups.messages.list", (payload) => {
      const input = payload as {
        readonly afterSequence?: number;
        readonly beforeSequence?: number;
      };
      if (input.afterSequence === 6) {
        return {
          messages: [groupMessageView(7)],
          hasMore: true,
          hasMoreOlder: false,
          hasMoreNewer: true,
          nextAfterSequence: 7,
          latestSequence: 99,
        };
      }
      if (input.afterSequence === 7) {
        return {
          messages: [groupMessageView(8)],
          hasMore: false,
          hasMoreOlder: false,
          hasMoreNewer: false,
          nextAfterSequence: 8,
          latestSequence: 99,
        };
      }
      return {
        messages: [groupMessageView(5), groupMessageView(6)],
        hasMore: false,
        hasMoreOlder: false,
        hasMoreNewer: false,
        nextAfterSequence: 6,
        latestSequence: 6,
      };
    });

    await mountHome(environmentId);
    await flushMicrotasks();
    await flushMicrotasks();
    expect(latestHome?.groupMessages.map((row) => row.sequence)).toEqual([5, 6]);
    expect(latestHome?.groupMessagesAfterSequence).toBe(6);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500);
    });
    await flushMicrotasks();
    const polls = callsFor("bots.groups.messages.list").slice(1);
    expect(
      polls.map((call) => (call.payload as { readonly afterSequence?: number }).afterSequence),
    ).toEqual([6, 7]);
    expect(latestHome?.groupMessages.map((row) => row.sequence)).toEqual([5, 6, 7, 8]);
    expect(latestHome?.groupMessagesAfterSequence).toBe(8);

    vi.useRealTimers();

    const sendGate = deferred<Record<string, unknown>>();
    setHandler("bots.groups.message.send", () => sendGate.promise);
    const input = { groupId: "group-1", threadId: "thread-1", text: " Check build " };
    const home = latestHome!;
    const first = home.sendGroupMessage(input);
    const second = home.sendGroupMessage(input);
    await flushMicrotasks();
    expect(callsFor("bots.groups.message.send")).toHaveLength(1);
    let firstResult!: Awaited<ReturnType<typeof home.sendGroupMessage>>;
    let secondResult!: Awaited<ReturnType<typeof home.sendGroupMessage>>;
    await act(async () => {
      sendGate.resolve({
        message: groupMessageView(9, { text: "Check build" }),
        replayed: false,
        targets: [],
        hopDepth: 0,
        nextHopDepth: 0,
        turnGeneration: 0,
      });
      [firstResult, secondResult] = await Promise.all([first, second]);
    });
    await flushMicrotasks();
    expect(firstResult).toMatchObject({ ok: true });
    expect(secondResult).toMatchObject({ ok: true });
    const sentPayloads = callsFor("bots.groups.message.send").map(
      (call) =>
        call.payload as {
          readonly clientRequestId: string;
          readonly senderKind: string;
          readonly senderId: string;
        },
    );
    expect(sentPayloads[0]).toMatchObject({
      groupId: "group-1",
      threadId: "thread-1",
      senderKind: "user",
      senderId: "user",
      text: "Check build",
    });
    expect(sentPayloads[0]?.clientRequestId.length).toBeGreaterThan(0);

    setHandler("bots.groups.message.send", () => ({
      message: groupMessageView(10, { text: "Check build" }),
      replayed: true,
      targets: [],
      hopDepth: 0,
      nextHopDepth: 0,
      turnGeneration: 0,
    }));
    await actCall(() => latestHome!.sendGroupMessage(input));
    const afterAck = callsFor("bots.groups.message.send").map(
      (call) => call.payload as { readonly clientRequestId: string },
    );
    expect(afterAck).toHaveLength(2);
    expect(afterAck[1]?.clientRequestId).not.toBe(afterAck[0]?.clientRequestId);

    let retryAttempt = 0;
    setHandler("bots.groups.message.send", () => {
      retryAttempt += 1;
      if (retryAttempt === 1) throw new Error("offline");
      return {
        message: groupMessageView(11, { text: "Retry me" }),
        replayed: false,
        targets: [],
        hopDepth: 0,
        nextHopDepth: 0,
        turnGeneration: 0,
      };
    });
    const retryInput = { groupId: "group-1", threadId: "thread-1", text: "Retry me" };
    const retryFirst = await actCall(() => latestHome!.sendGroupMessage(retryInput));
    const retrySecond = await actCall(() => latestHome!.sendGroupMessage(retryInput));
    expect(retryFirst).toMatchObject({ ok: false });
    expect(retrySecond).toMatchObject({ ok: true });
    const retryPayloads = callsFor("bots.groups.message.send").map(
      (call) => call.payload as { readonly clientRequestId: string; readonly text: string },
    );
    const retryFirstPayload = retryPayloads.find((payload) => payload.text === "Retry me");
    expect(retryPayloads.filter((payload) => payload.text === "Retry me")).toHaveLength(2);
    expect(retryPayloads.filter((payload) => payload.text === "Retry me")[0]?.clientRequestId).toBe(
      retryPayloads.filter((payload) => payload.text === "Retry me")[1]?.clientRequestId,
    );
    expect(retryFirstPayload?.clientRequestId.length).toBeGreaterThan(0);
  });

  it("creates groups and threads, stops group runs, and only sends as the owner", async () => {
    const environmentId = nextEnvironmentId();
    installDefaultHomeHandlers(environmentId);
    let liveGroups: ReadonlyArray<Record<string, unknown>> = [];
    setHandler("bots.workspace.get", () =>
      workspaceSnapshot(environmentId, { groups: liveGroups }),
    );
    setHandler("bots.groups.create", () => {
      liveGroups = [groupView()];
      return { group: groupView() };
    });
    setHandler("bots.groups.thread.new", () => ({
      thread: groupThreadView({ id: "thread-new", title: "Ship it" }),
    }));
    setHandler("bots.groups.run.stop", () => ({
      groupId: "group-1",
      threadId: "thread-1",
      turnGeneration: 2,
      cancelledTurns: 1,
    }));

    await mountHome(environmentId);
    await latestHome!.createGroup({
      name: " Release room ",
      memberBotIds: [` ${BOT_ID} `, "bot-2", BOT_ID, " "],
    });
    await flushMicrotasks();
    expect(callsFor("bots.groups.create")[0]?.payload).toEqual({
      name: "Release room",
      memberBotIds: [String(BOT_ID), "bot-2"],
    });
    expect(latestHome?.groups.map((group) => group.id)).toEqual(["group-1"]);
    expect(latestHome?.selectedGroupId).toBe("group-1");

    await latestHome!.createGroupThread({ groupId: "group-1", title: " Ship it " });
    await flushMicrotasks();
    expect(callsFor("bots.groups.thread.new")[0]?.payload).toEqual({
      groupId: "group-1",
      title: "Ship it",
    });
    expect(latestHome?.groupThreads.map((thread) => thread.id)).toContain("thread-new");
    expect(latestHome?.selectedGroupThreadId).toBe("thread-new");

    await latestHome!.stopGroupRun({ groupId: "group-1", threadId: "thread-new" });
    await flushMicrotasks();
    expect(callsFor("bots.groups.run.stop")[0]?.payload).toEqual({
      groupId: "group-1",
      threadId: "thread-new",
    });
    expect(latestHome?.groupRunStop).toMatchObject({
      groupId: "group-1",
      threadId: "thread-1",
      cancelledTurns: 1,
    });
  });

  it("accepts and dismisses suggestions, tracks the tidy revision, and saves proactive settings", async () => {
    const environmentId = nextEnvironmentId();
    installDefaultHomeHandlers(environmentId);
    let liveSuggestions = [
      suggestionView({ suggestionId: "s1" }),
      suggestionView({ suggestionId: "s2" }),
    ];
    setHandler("bots.suggestions.list", () => ({ suggestions: liveSuggestions }));
    setHandler("bots.suggestions.accept", () => {
      liveSuggestions = liveSuggestions.filter((row) => row.suggestionId !== "s1");
      return {
        suggestion: suggestionView({ suggestionId: "s1", status: "accepted" }),
        startedThreadId: THREAD_ID,
        startedRunId: RunId.make("run-1"),
      };
    });
    setHandler("bots.suggestions.dismiss", () => {
      liveSuggestions = liveSuggestions.filter((row) => row.suggestionId !== "s2");
      return {
        suggestion: suggestionView({ suggestionId: "s2", status: "dismissed" }),
      };
    });
    let serverTidyRevisionId: number | null = 5;
    setHandler("bots.proactive.get", () =>
      proactiveSettings(environmentId, { lastTidyRevisionId: serverTidyRevisionId }),
    );
    let runCalls = 0;
    setHandler("bots.proactive.runNow", (payload) => {
      runCalls += 1;
      const kind = (payload as { readonly kind: string }).kind;
      if (kind === "look_around") {
        return { run: { trigger: "look-around", context: { revision: 99, changed: true } } };
      }
      if (runCalls === 1) {
        serverTidyRevisionId = 9;
        return { run: { trigger: "tidy-up", context: { revision: 9, changed: true } } };
      }
      serverTidyRevisionId = null;
      return { run: { trigger: "tidy-up", context: { revision: 9, unchanged: true } } };
    });
    setHandler("bots.proactive.save", () => {
      serverTidyRevisionId = 8;
      return proactiveSettings(environmentId, {
        lastTidyRevisionId: 8,
        lookAround: { enabled: true, schedule: "0 10 * * *", focus: "Docs" },
      });
    });
    setHandler("bots.tidyUp.undo", () => {
      serverTidyRevisionId = null;
      return {
        botId: BOT_ID,
        path: "MEMORY.md",
        revision: 8,
        content: "restored",
        revertedFromRevision: 9,
        createdAt: SNAPSHOT_TIMESTAMP,
        replayed: false,
      };
    });

    await mountHome(environmentId);
    expect(latestHome?.lastTidyRevisionId).toBe(5);
    expect(latestHome?.suggestions.map((row) => row.suggestionId)).toEqual(["s1", "s2"]);

    const accepted = await latestHome!.acceptSuggestion("s1");
    await flushMicrotasks();
    expect(accepted).toEqual({
      ok: true,
      startedThreadId: THREAD_ID,
      startedRunId: RunId.make("run-1"),
    });
    expect(callsFor("bots.suggestions.accept")[0]?.payload).toEqual({ suggestionId: "s1" });
    expect(latestHome?.suggestions.map((row) => row.suggestionId)).toEqual(["s2"]);

    await latestHome!.dismissSuggestion("s2");
    await flushMicrotasks();
    expect(callsFor("bots.suggestions.dismiss")[0]?.payload).toEqual({ suggestionId: "s2" });
    expect(latestHome?.suggestions).toEqual([]);

    await latestHome!.runProactiveNow("tidy_up");
    await flushMicrotasks();
    expect(latestHome?.lastTidyRevisionId).toBe(9);
    await latestHome!.runProactiveNow("tidy_up");
    await flushMicrotasks();
    expect(latestHome?.lastTidyRevisionId).toBeNull();
    await latestHome!.runProactiveNow("look_around");
    await flushMicrotasks();
    expect(latestHome?.lastTidyRevisionId).toBeNull();
    expect(callsFor("bots.proactive.runNow").map((call) => call.payload)).toEqual([
      { botId: BOT_ID, kind: "tidy_up" },
      { botId: BOT_ID, kind: "tidy_up" },
      { botId: BOT_ID, kind: "look_around" },
    ]);

    await latestHome!.saveProactive({
      lookAround: { enabled: true, schedule: " 0 10 * * * ", focus: " Docs " },
    });
    await flushMicrotasks();
    expect(callsFor("bots.proactive.save")[0]?.payload).toEqual({
      botId: BOT_ID,
      lookAround: { enabled: true, schedule: "0 10 * * *", focus: "Docs" },
    });
    expect(latestHome?.lastTidyRevisionId).toBe(8);
    expect(latestHome?.proactive?.lookAround.focus).toBe("Docs");

    const beforeRefresh = callsFor("bots.workspace.get").length;
    await latestHome!.undoLastTidy();
    await flushMicrotasks();
    expect(callsFor("bots.tidyUp.undo")[0]?.payload).toEqual({
      botId: BOT_ID,
      revisionId: 8,
    });
    expect(latestHome?.lastTidyRevisionId).toBeNull();
    expect(callsFor("bots.workspace.get").length).toBeGreaterThan(beforeRefresh);

    const missingUndo = await latestHome!.undoLastTidy();
    expect(missingUndo).toMatchObject({ ok: false });
    expect(callsFor("bots.tidyUp.undo")).toHaveLength(1);
  });

  it("retries and abandons Home writes, loads closed history, and re-binds Home authority", async () => {
    const environmentId = nextEnvironmentId();
    installDefaultHomeHandlers(environmentId);
    setHandler("bots.homeWriteIntents.list", (payload) => {
      const includeClosed = (payload as { readonly includeClosed?: boolean }).includeClosed;
      if (includeClosed === true) {
        return {
          intents: [
            writeIntent({ intentId: "intent-committed", status: "committed" }),
            writeIntent({ intentId: "intent-rejected", status: "rejected" }),
            writeIntent(),
          ],
        };
      }
      return {
        intents: [
          writeIntent(),
          writeIntent({ intentId: "intent-conflict", status: "conflict" }),
          writeIntent({ intentId: "intent-committed", status: "committed" }),
        ],
      };
    });
    setHandler("bots.homeWriteIntent.retry", () => ({
      intent: writeIntent({ intentId: "intent-pending", status: "conflict" }),
    }));
    setHandler("bots.homeWriteIntent.abandon", () => ({
      intent: writeIntent({ intentId: "intent-conflict", status: "rejected" }),
    }));
    setHandler("bots.homeAuthority.rebind", () => ({
      botId: BOT_ID,
      previousHomeMachineId: "machine-old",
      homeMachineId: "machine-new",
      reboundPreparations: 1,
    }));

    await mountHome(environmentId);
    expect(latestHome?.homeWriteIntents.map((row) => row.intentId)).toEqual([
      "intent-pending",
      "intent-conflict",
    ]);

    await latestHome!.retryHomeWriteIntent("intent-pending");
    await flushMicrotasks();
    expect(callsFor("bots.homeWriteIntent.retry")[0]?.payload).toEqual({
      botId: BOT_ID,
      intentId: "intent-pending",
    });
    expect(latestHome?.homeWriteIntents[0]).toMatchObject({
      intentId: "intent-pending",
      status: "conflict",
    });

    await latestHome!.abandonHomeWriteIntent("intent-conflict");
    await flushMicrotasks();
    expect(callsFor("bots.homeWriteIntent.abandon")[0]?.payload).toEqual({
      botId: BOT_ID,
      intentId: "intent-conflict",
    });
    expect(latestHome?.homeWriteIntents.map((row) => row.intentId)).toEqual(["intent-pending"]);

    await latestHome!.loadClosedHomeWriteIntents();
    await flushMicrotasks();
    expect(callsFor("bots.homeWriteIntents.list").at(-1)?.payload).toEqual({
      botId: BOT_ID,
      includeClosed: true,
    });
    expect(latestHome?.closedHomeWriteIntents.map((row) => row.intentId)).toEqual([
      "intent-committed",
      "intent-rejected",
    ]);

    const rebound = await latestHome!.rebindHomeAuthority({
      expectedHomeMachineId: " machine-old ",
      homeMachineId: " machine-new ",
    });
    await flushMicrotasks();
    expect(rebound).toMatchObject({ ok: true });
    expect(callsFor("bots.homeAuthority.rebind")[0]?.payload).toEqual({
      botId: BOT_ID,
      expectedHomeMachineId: "machine-old",
      homeMachineId: "machine-new",
    });
    expect(latestHome?.homeAuthorityRebind).toMatchObject({
      previousHomeMachineId: "machine-old",
      homeMachineId: "machine-new",
    });

    const invalid = await latestHome!.rebindHomeAuthority({
      expectedHomeMachineId: "machine-new",
      homeMachineId: "machine-new",
    });
    expect(invalid).toMatchObject({ ok: false });
    expect(callsFor("bots.homeAuthority.rebind")).toHaveLength(1);
  });

  it("clears every per-bot scratch state when the bot changes", async () => {
    const environmentId = nextEnvironmentId();
    installDefaultHomeHandlers(environmentId);
    const manifest = manifestView();
    setHandler("bots.workspace.get", (payload) => {
      const botId = String((payload as { readonly botId: BotId }).botId);
      if (botId === String(BOT_ID)) {
        return workspaceSnapshot(environmentId, {
          actions: [actionTrace(environmentId)],
          chats: [
            makeChat(environmentId),
            makeChat(environmentId, {
              chatId: "chat-side",
              kind: "side",
              title: "Side",
              threadId: ThreadId.make("thread-side"),
            }),
          ],
          groups: [groupView()],
          items: [
            {
              itemId: "item-1",
              botId: BOT_ID,
              chatId: "chat-home",
              number: 1,
              title: "Ship fix",
              status: "working",
              version: 1,
              lastActivityAt: SNAPSHOT_TIMESTAMP,
              createdAt: SNAPSHOT_TIMESTAMP,
              updatedAt: SNAPSHOT_TIMESTAMP,
              closedAt: null,
            },
          ],
          waits: [
            {
              waitId: "wait-1",
              botId: BOT_ID,
              kind: "approval",
              status: "active",
              version: 1,
              resolution: null,
              resolvedAt: null,
              decision: null,
            },
          ],
          workers: [workerView(environmentId)],
          now: {
            needsYou: 1,
            working: 1,
            needs: [{ key: "wait:wait-1", kind: "approval", title: "Approve?", chatId: null }],
            passiveWaits: [],
          },
          automations: [],
          connectors: [],
          switchStatus: coordinatorState({
            pendingSwitchId: "switch-1",
            status: "paused_switching",
          }),
        });
      }
      return deferred<Record<string, unknown>>().promise;
    });
    setHandler("bots.suggestions.list", () => ({ suggestions: [suggestionView()] }));
    setHandler("bots.proactive.get", () =>
      proactiveSettings(environmentId, { lastTidyRevisionId: 5 }),
    );
    setHandler("bots.homeWriteIntents.list", () => ({ intents: [writeIntent()] }));
    setHandler("bots.backup.create", () => manifest);
    setHandler("bots.backup.verify", () => verificationView(manifest));
    setHandler("bots.import.plan", () => importPlanView());
    setHandler("bots.import.apply", () => importApplyResultView());
    setHandler("bots.switch.preflight", () => ({
      ok: true,
      botId: String(BOT_ID),
      targetMachineId: "environment:b",
      requiredTools: [],
      checkedAt: SNAPSHOT_TIMESTAMP,
    }));

    const mounted = await mountHome(environmentId, BOT_ID);
    await flushMicrotasks();
    await latestHome!.createBackup("/backups/one");
    await latestHome!.verifyBackup("/backups/one");
    await latestHome!.planImport({ sourceDir: "/bots/alpha" });
    await latestHome!.runSwitchPreflight("environment:b");
    await flushMicrotasks();
    expect(latestHome?.backupManifest).not.toBeNull();
    expect(latestHome?.backupVerification).not.toBeNull();
    expect(latestHome?.importPlan).not.toBeNull();
    expect(latestHome?.switchGate.preflight).not.toBeNull();
    expect(latestHome?.groups).toHaveLength(1);

    await mounted.rerender(createElement(HomeProbe, { environmentId, botId: BotId.make("bot-2") }));
    await flushMicrotasks();
    expect(latestHome?.bot).toBeNull();
    expect(latestHome?.homeChat).toBeNull();
    expect(latestHome?.sideChats).toEqual([]);
    expect(latestHome?.items).toEqual([]);
    expect(latestHome?.now).toBeNull();
    expect(latestHome?.waits).toEqual([]);
    expect(latestHome?.workers).toEqual([]);
    expect(latestHome?.actions).toEqual([]);
    expect(latestHome?.automations).toEqual([]);
    expect(latestHome?.connectorAccounts).toEqual([]);
    expect(latestHome?.suggestions).toEqual([]);
    expect(latestHome?.proactive).toBeNull();
    expect(latestHome?.lastTidyRevisionId).toBeNull();
    expect(latestHome?.groups).toEqual([]);
    expect(latestHome?.coordinatorStatus).toBeNull();
    expect(latestHome?.selectedGroupId).toBeNull();
    expect(latestHome?.selectedGroupThreadId).toBeNull();
    expect(latestHome?.groupThreads).toEqual([]);
    expect(latestHome?.groupThreadsCursor).toBeNull();
    expect(latestHome?.groupMessages).toEqual([]);
    expect(latestHome?.groupMessagesHasMoreOlder).toBe(false);
    expect(latestHome?.groupMessagesAfterSequence).toBe(0);
    expect(latestHome?.groupRunStop).toBeNull();
    expect(latestHome?.backupManifest).toBeNull();
    expect(latestHome?.backupVerification).toBeNull();
    expect(latestHome?.importPlan).toBeNull();
    expect(latestHome?.importApplyResult).toBeNull();
    expect(latestHome?.homeAuthorityRebind).toBeNull();
    expect(latestHome?.switchGate).toEqual({ preflight: null, switch: null });
  });
});

describe("known Bot group chat thread cache", () => {
  it("eagerly hides group-backed execution threads from plain mobile thread lists", async () => {
    resetKnownBotThreadsForTest();
    try {
      mocks.useRealHooks = true;
      const environmentId = nextEnvironmentId();
      const groupThreadId = ThreadId.make("thread-group-eager");
      setHandler("bots.summaries.list", () => ({
        summaries: [
          {
            bot: {
              botId: String(BOT_ID),
              name: "Alpha",
              status: "active",
              templateId: null,
              mascot: null,
              createdAt: SNAPSHOT_TIMESTAMP,
              updatedAt: SNAPSHOT_TIMESTAMP,
            },
            now: { needsYou: 0, working: 0, needs: [], passiveWaits: [] },
          },
        ],
      }));
      setHandler("bots.folders.list", () => ({ folders: [] }));
      setHandler("bots.changes.list", () => ({
        latestSeq: 0,
        changes: [],
        resetRequired: false,
      }));
      setHandler("bots.chats.list", (payload) => {
        if ((payload as { readonly kind?: string }).kind !== "group") return { chats: [] };
        return {
          chats: [
            {
              chatId: "chat-group",
              botId: String(BOT_ID),
              kind: "group",
              title: "Group",
              status: "open",
              parentChatId: null,
              createdEpoch: 1,
              environmentId,
              threadId: groupThreadId,
              locationState: "ready",
              createdAt: SNAPSHOT_TIMESTAMP,
              updatedAt: SNAPSHOT_TIMESTAMP,
              archivedAt: null,
              closedAt: null,
            },
          ],
        };
      });
      const mounted = await mount(createElement(ListProbe, { environmentId }));
      await flushMicrotasks();
      await flushMicrotasks();
      expect(
        callsFor("bots.chats.list").some(
          (call) => (call.payload as { readonly kind?: string }).kind === "group",
        ),
      ).toBe(true);
      expect(
        isKnownBotThread(
          getKnownBotThreadsSnapshot(),
          String(environmentId),
          String(groupThreadId),
        ),
      ).toBe(true);
      expect(
        filterKnownBotThreads([
          { environmentId: String(environmentId), id: String(groupThreadId) },
          { environmentId: String(environmentId), id: "thread-normal" },
        ]).map((thread) => thread.id),
      ).toEqual(["thread-normal"]);
      await mounted.unmount();
    } finally {
      resetKnownBotThreadsForTest();
    }
  });

  it("refreshes the hidden group-thread cache when a room poll receives a reply", async () => {
    resetKnownBotThreadsForTest();
    vi.useFakeTimers();
    try {
      const environmentId = nextEnvironmentId();
      const replyThreadId = ThreadId.make("thread-group-reply");
      let polled = false;
      setHandler("bots.groups.list", () => ({
        groups: [
          groupView({
            id: "group-1",
            members: [
              {
                groupId: "group-1",
                botId: String(BOT_ID),
                machineId: "local",
                handle: "Alpha",
                sessionId: null,
                mentionKey: "@alpha",
                active: true,
                joinedAt: SNAPSHOT_TIMESTAMP,
                leftAt: null,
              },
            ],
            memberBotIds: [BOT_ID],
          }),
        ],
      }));
      setHandler("bots.groups.threads.list", () => ({
        threads: [groupThreadView({ id: "thread-1", groupId: "group-1" })],
        nextCursor: null,
      }));
      setHandler("bots.groups.members.list", () => ({
        members: [
          {
            groupId: "group-1",
            botId: String(BOT_ID),
            machineId: "local",
            handle: "Alpha",
            sessionId: null,
            mentionKey: "@alpha",
            active: true,
            joinedAt: SNAPSHOT_TIMESTAMP,
            leftAt: null,
          },
        ],
      }));
      setHandler("bots.groups.messages.list", (payload) => {
        const input = payload as { readonly afterSequence?: number };
        if (input.afterSequence === undefined) {
          return {
            messages: [],
            hasMore: false,
            hasMoreOlder: false,
            hasMoreNewer: false,
            nextAfterSequence: 0,
            latestSequence: 0,
          };
        }
        polled = true;
        return {
          messages: [
            groupMessageView(1, {
              groupId: "group-1",
              threadId: "thread-1",
              text: "Reply from Alpha",
              senderKind: "bot",
              senderBotId: String(BOT_ID),
              targets: [],
            }),
          ],
          hasMore: false,
          hasMoreOlder: false,
          hasMoreNewer: false,
          nextAfterSequence: 1,
          latestSequence: 1,
        };
      });
      setHandler("bots.chats.list", (payload) => {
        if ((payload as { readonly kind?: string }).kind !== "group") return { chats: [] };
        return {
          chats: [
            {
              chatId: "chat-group-reply",
              botId: String(BOT_ID),
              kind: "group",
              title: "Group reply",
              status: "open",
              parentChatId: null,
              createdEpoch: 1,
              environmentId,
              threadId: replyThreadId,
              locationState: "ready",
              createdAt: SNAPSHOT_TIMESTAMP,
              updatedAt: SNAPSHOT_TIMESTAMP,
              archivedAt: null,
              closedAt: null,
            },
          ],
        };
      });
      const mounted = await mount(createElement(GroupWorkspaceProbe, { environmentId }));
      await flushMicrotasks();
      await flushMicrotasks();
      expect(polled).toBe(false);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2500);
      });
      await flushMicrotasks();
      await flushMicrotasks();
      expect(polled).toBe(true);
      expect(
        callsFor("bots.chats.list").some(
          (call) =>
            (call.payload as { readonly kind?: string }).kind === "group" &&
            (call.payload as { readonly botId?: string }).botId === String(BOT_ID),
        ),
      ).toBe(true);
      expect(
        isKnownBotThread(
          getKnownBotThreadsSnapshot(),
          String(environmentId),
          String(replyThreadId),
        ),
      ).toBe(true);
      await mounted.unmount();
    } finally {
      vi.useRealTimers();
      resetKnownBotThreadsForTest();
    }
  });
});

describe("useMobileBots and thread target hooks behavior", () => {
  it("keeps loading while a stale list answer arrives and only clears on the current environment", async () => {
    mocks.useRealHooks = true;
    const envA = nextEnvironmentId();
    const envB = nextEnvironmentId();
    const listGateA = deferred<Record<string, unknown>>();
    const listGateB = deferred<Record<string, unknown>>();
    setHandler("bots.summaries.list", (payload, environmentId) =>
      environmentId === String(envA) ? listGateA.promise : listGateB.promise,
    );
    setHandler("bots.folders.list", () => ({ folders: [] }));
    setHandler("bots.changes.list", () => ({
      latestSeq: 0,
      changes: [],
      resetRequired: false,
    }));

    const mounted = await mount(createElement(ListProbe, { environmentId: envA }));
    expect(latestList?.loading).toBe(true);
    expect(callsFor("bots.summaries.list")).toHaveLength(1);
    expect(callsFor("bots.summaries.list")[0]?.payload).toEqual({});
    expect(callsFor("bots.list")).toHaveLength(0);

    await mounted.rerender(createElement(ListProbe, { environmentId: envB }));
    expect(callsFor("bots.summaries.list")).toHaveLength(2);
    expect(latestList?.loading).toBe(true);

    listGateA.resolve({
      summaries: [
        {
          bot: {
            botId: "stale-bot",
            name: "Stale",
            status: "active",
            templateId: null,
            mascot: null,
            createdAt: SNAPSHOT_TIMESTAMP,
            updatedAt: SNAPSHOT_TIMESTAMP,
          },
          now: { needsYou: 9, working: 9, needs: [], passiveWaits: [] },
        },
      ],
    });
    await flushMicrotasks();
    expect(latestList?.loading).toBe(true);
    expect(latestList?.bots).toEqual([]);

    listGateB.resolve({
      summaries: [
        {
          bot: {
            botId: "bot-b",
            name: "Beta",
            status: "active",
            templateId: null,
            mascot: null,
            createdAt: SNAPSHOT_TIMESTAMP,
            updatedAt: SNAPSHOT_TIMESTAMP,
          },
          now: { needsYou: 4, working: 5, needs: [], passiveWaits: [] },
        },
      ],
    });
    await flushMicrotasks();
    expect(latestList?.loading).toBe(false);
    expect(latestList?.bots.map((bot) => bot.name)).toEqual(["Beta"]);
    expect(latestList?.bots[0]).toMatchObject({ needsYou: 4, working: 5 });
  });

  it("loads summaries with counts and sorted folders, and surfaces disabled runtime errors", async () => {
    mocks.useRealHooks = true;
    const environmentId = nextEnvironmentId();
    setHandler("bots.summaries.list", () => ({
      summaries: [
        {
          bot: {
            botId: "bot-stream",
            name: "Stream",
            status: "active",
            templateId: null,
            mascot: null,
            createdAt: SNAPSHOT_TIMESTAMP,
            updatedAt: SNAPSHOT_TIMESTAMP,
          },
          now: { needsYou: 1, working: 2, needs: [], passiveWaits: [] },
        },
        {
          bot: {
            botId: "bot-pinned",
            name: "Pinned",
            status: "active",
            templateId: null,
            mascot: null,
            createdAt: SNAPSHOT_TIMESTAMP,
            updatedAt: SNAPSHOT_TIMESTAMP,
          },
          now: { needsYou: 3, working: 4, needs: [], passiveWaits: [] },
        },
      ],
    }));
    setHandler("bots.folders.list", () => ({
      folders: [
        { folderId: "f-later", name: "Later", position: 2, collapsed: false },
        { folderId: "f-early", name: "Early", position: 0, collapsed: false },
      ],
    }));
    setHandler("bots.changes.list", () => ({
      latestSeq: 0,
      changes: [],
      resetRequired: false,
    }));

    await mount(createElement(ListProbe, { environmentId }));
    expect(latestList?.bots.map((bot) => bot.name)).toEqual(["Stream", "Pinned"]);
    expect(latestList?.bots[0]).toMatchObject({ needsYou: 1, working: 2 });
    expect(latestList?.folders.map((folder) => folder.name)).toEqual(["Early", "Later"]);
    expect(callsFor("bots.list")).toHaveLength(0);

    const disabledEnv = nextEnvironmentId();
    setHandler("bots.summaries.list", (_payload, env) => {
      if (env === String(disabledEnv)) {
        throw new BotRuntimeError({ message: "Bot persistence is disabled." });
      }
      return { summaries: [] };
    });
    const mounted = await mount(createElement(ListProbe, { environmentId: disabledEnv }));
    await mounted.flush();
    expect(latestList?.disabled).toBe(true);
    expect(latestList?.error).toBe("Bot persistence is disabled.");
    expect(latestList?.bots).toEqual([]);
  });

  it("re-binds thread ownership through bots.thread.resolve and ignores stale or unpermitted answers", async () => {
    const environmentId = nextEnvironmentId();
    const threadOne = ThreadId.make("thread-one");
    const threadTwo = ThreadId.make("thread-two");
    const firstGate = deferred<Record<string, unknown>>();
    setHandler("bots.thread.resolve", (payload) => {
      const threadId = (payload as { readonly threadId: string }).threadId;
      if (threadId === String(threadOne)) return firstGate.promise;
      return {
        match: { botId: "bot-2", chatId: "chat-home", kind: "home" },
      };
    });

    const mounted = await mount(
      createElement(ThreadTargetProbe, {
        environmentId,
        threadId: threadOne,
        canOperate: true,
      }),
    );
    expect(callsFor("bots.thread.resolve")[0]?.payload).toEqual({ threadId: threadOne });
    expect(latestThreadTarget).toBeNull();

    await mounted.rerender(
      createElement(ThreadTargetProbe, {
        environmentId,
        threadId: threadTwo,
        canOperate: true,
      }),
    );
    expect(callsFor("bots.thread.resolve")[1]?.payload).toEqual({ threadId: threadTwo });
    expect(latestThreadTarget).toEqual({ botId: "bot-2", environmentId: String(environmentId) });

    firstGate.resolve({ match: { botId: "bot-1", chatId: "chat-home", kind: "home" } });
    await flushMicrotasks();
    expect(latestThreadTarget).toEqual({ botId: "bot-2", environmentId: String(environmentId) });

    const callsBeforeDenied = callsFor("bots.thread.resolve").length;
    await mounted.rerender(
      createElement(ThreadTargetProbe, {
        environmentId,
        threadId: ThreadId.make("thread-three"),
        canOperate: false,
      }),
    );
    expect(callsFor("bots.thread.resolve")).toHaveLength(callsBeforeDenied);
    expect(latestThreadTarget).toBeNull();
  });
});

function BothProbe(props: { readonly environmentId: EnvironmentId; readonly botId: BotId }) {
  const home = useBotHome(props.environmentId, props.botId);
  const list = useMobileBots(props.environmentId, true);
  useEffect(() => {
    latestHome = wrapHookValue(home);
    latestList = wrapHookValue(list);
  });
  return null;
}

describe("folder, profile, connector and automation RPC behavior", () => {
  it("wires folder, profile, connector and automation mutations through their RPCs", async () => {
    const environmentId = nextEnvironmentId();
    installDefaultHomeHandlers(environmentId);
    mocks.useRealHooks = true;
    let liveFolders = [{ folderId: "f-old", name: "Old", position: 0, collapsed: false }];
    let profilePatch: Record<string, unknown> = {};
    setHandler("bots.workspace.get", (payload) =>
      workspaceSnapshot(environmentId, {
        bot: {
          ...workspaceSnapshot(environmentId).bot,
          botId: String((payload as { readonly botId: BotId }).botId),
          ...profilePatch,
        },
      }),
    );
    setHandler("bots.summaries.list", () => ({ summaries: [] }));
    setHandler("bots.folders.list", () => ({ folders: liveFolders }));
    setHandler("bots.folders.upsert", (payload) => {
      const input = payload as { readonly folderId?: string; readonly name: string };
      const saved = {
        folderId: input.folderId ?? "f-new",
        name: input.name,
        position: 1,
        collapsed: false,
      };
      liveFolders = [...liveFolders.filter((folder) => folder.folderId !== saved.folderId), saved];
      return { folder: saved };
    });
    setHandler("bots.folders.delete", (payload) => {
      const folderId = (payload as { readonly folderId: string }).folderId;
      liveFolders = liveFolders.filter((folder) => folder.folderId !== folderId);
      return { folderId, deleted: true };
    });
    setHandler("bots.update", (payload) => {
      const input = payload as Record<string, unknown>;
      profilePatch = {
        pinned: input.pinned,
        folderId: input.folderId ?? null,
        position: input.position ?? null,
      };
      return {
        bot: {
          ...workspaceSnapshot(environmentId).bot,
          botId: String((input as { readonly botId: BotId }).botId),
          ...profilePatch,
        },
      };
    });
    setHandler("bots.connectors.connect", (payload) => {
      const input = payload as { readonly accountId: string; readonly platform: string };
      return {
        account: {
          accountId: input.accountId,
          botId: BOT_ID,
          platform: input.platform,
          externalAccountId: "ext-1",
          displayName: null,
          status: "paired",
          updatedAt: SNAPSHOT_TIMESTAMP,
        },
      };
    });
    setHandler("bots.connectors.disconnect", (payload) => {
      const input = payload as { readonly accountId: string; readonly platform: string };
      return {
        account: {
          accountId: input.accountId,
          botId: BOT_ID,
          platform: input.platform,
          externalAccountId: "ext-1",
          displayName: "Release bot",
          status: "revoked",
          updatedAt: SNAPSHOT_TIMESTAMP,
        },
      };
    });
    const automation = {
      automationId: "automation-1",
      botId: String(BOT_ID),
      name: "Digest",
      description: null,
      schedule: "0 9 * * *",
      timeZone: "Asia/Shanghai",
      enabled: true,
      status: "active",
      config: { prompt: "Summarize" },
      nextRunAt: SNAPSHOT_TIMESTAMP,
      lastRunAt: null,
    };
    setHandler("bots.automations.upsert", () => ({ automation }));
    setHandler("bots.automations.pause", () => ({
      automation: { ...automation, enabled: false, status: "paused" },
    }));
    setHandler("bots.automations.resume", () => ({ automation }));
    setHandler("bots.automations.runNow", () => ({ ok: true }));

    await mount(createElement(BothProbe, { environmentId, botId: BOT_ID }));
    await flushMicrotasks();

    await latestList!.upsertFolder({ name: " Focus " });
    await flushMicrotasks();
    expect(callsFor("bots.folders.upsert")[0]?.payload).toEqual({ name: "Focus" });
    expect(latestList?.folders.map((folder) => folder.folderId)).toEqual(["f-old", "f-new"]);
    await latestList!.deleteFolder(" f-new ");
    await flushMicrotasks();
    expect(callsFor("bots.folders.delete")[0]?.payload).toEqual({ folderId: "f-new" });
    expect(latestList?.folders.map((folder) => folder.folderId)).toEqual(["f-old"]);

    await latestHome!.updateBotProfile({ pinned: true, folderId: " f-old ", position: 2 });
    await flushMicrotasks();
    expect(callsFor("bots.update")[0]?.payload).toEqual({
      botId: BOT_ID,
      pinned: true,
      folderId: "f-old",
      position: 2,
    });
    expect(latestHome?.bot).toMatchObject({ pinned: true, folderId: "f-old", position: 2 });

    await latestHome!.updateBotProfile({ name: "Alpha", mascot: "brand:star-c" });
    await flushMicrotasks();
    expect(callsFor("bots.update")[1]?.payload).toEqual({
      botId: BOT_ID,
      name: "Alpha",
      mascot: "brand:star-c",
    });

    await latestHome!.connectConnector({
      botId: String(BOT_ID),
      platform: " Telegram ",
      accountId: " acct-1 ",
      credentials: { botToken: " tok " },
    });
    await flushMicrotasks();
    expect(callsFor("bots.connectors.connect")[0]?.payload).toEqual({
      botId: BOT_ID,
      platform: "telegram",
      accountId: "acct-1",
      credentials: { botToken: "tok" },
    });
    expect(latestHome?.connectorAccounts[0]).toMatchObject({
      accountId: "acct-1",
      displayName: "ext-1",
      status: "paired",
    });
    await latestHome!.disconnectConnector({ platform: "telegram", accountId: " acct-1 " });
    await flushMicrotasks();
    expect(callsFor("bots.connectors.disconnect")[0]?.payload).toEqual({
      platform: "telegram",
      accountId: "acct-1",
    });
    expect(latestHome?.connectorAccounts[0]).toMatchObject({ status: "revoked" });

    await latestHome!.upsertAutomation({
      botId: String(BOT_ID),
      title: " Digest ",
      prompt: " Summarize ",
      schedule: " 0 9 * * * ",
      timeZone: "Asia/Shanghai",
    });
    await flushMicrotasks();
    expect(callsFor("bots.automations.upsert")[0]?.payload).toEqual({
      botId: BOT_ID,
      title: "Digest",
      prompt: "Summarize",
      schedule: "0 9 * * *",
      timeZone: "Asia/Shanghai",
    });
    expect(latestHome?.automations.map((row) => row.automationId)).toEqual(["automation-1"]);
    await latestHome!.setAutomationEnabled("automation-1", false);
    await latestHome!.setAutomationEnabled("automation-1", true);
    await latestHome!.runAutomationNow("automation-1");
    expect(callsFor("bots.automations.pause")[0]?.payload).toEqual({
      automationId: "automation-1",
    });
    expect(callsFor("bots.automations.resume")[0]?.payload).toEqual({
      automationId: "automation-1",
    });
    expect(callsFor("bots.automations.runNow")[0]?.payload).toEqual({
      automationId: "automation-1",
    });
  });

  it("loads item assignment detail through bots.items.get and propagates events and aliases", async () => {
    const environmentId = nextEnvironmentId();
    installDefaultHomeHandlers(environmentId);
    const baseItem = itemView({
      version: 2,
      assigneeKind: "bot",
      assignmentVersion: 1,
      handoffStatus: "waiting_to_notify",
      legacyAliases: [],
    });
    setHandler("bots.workspace.get", () => workspaceSnapshot(environmentId, { items: [baseItem] }));
    const event = assignmentEventView({ note: "Context is in the side chat" });
    const movedItem = itemView({
      ...baseItem,
      legacyAliases: [{ botId: "bot-a", botName: "Planner", number: 4 }],
    });
    setHandler("bots.items.get", () => ({
      item: movedItem,
      movedFrom: null,
      assignmentEvents: [event],
    }));

    await mountHome(environmentId);
    await flushMicrotasks();
    expect(latestHome?.items[0]).toMatchObject({
      assigneeKind: "bot",
      assignmentVersion: 1,
      handoffStatus: "waiting_to_notify",
    });

    const result = await latestHome!.getItem({ itemId: "item-1" });
    await flushMicrotasks();
    expect(result).toMatchObject({ ok: true });
    expect(callsFor("bots.items.get")[0]?.payload).toEqual({ itemId: "item-1" });
    expect(latestHome?.items[0]).toMatchObject({
      assigneeKind: "bot",
      assignmentVersion: 1,
      handoffStatus: "waiting_to_notify",
      handoffError: null,
      legacyAliases: [{ botId: "bot-a", botName: "Planner", number: 4 }],
      assignmentEvents: [event],
    });

    await latestHome!.getItem({ botId: BOT_ID, number: 4 });
    await flushMicrotasks();
    expect(callsFor("bots.items.get")[1]?.payload).toEqual({ botId: BOT_ID, number: 4 });
  });

  it("reassigns with a retry-stable clientRequestId and refreshes the workspace and summaries", async () => {
    const environmentId = nextEnvironmentId();
    installDefaultHomeHandlers(environmentId);
    const initialItem = itemView({
      version: 2,
      assigneeKind: "bot",
      assignmentVersion: 1,
      handoffStatus: "notified",
    });
    let reassigned = false;
    setHandler("bots.workspace.get", () => {
      const item = reassigned
        ? itemView({
            ...initialItem,
            version: 3,
            assigneeKind: "owner",
            assignmentVersion: 2,
            handoffStatus: "none",
          })
        : initialItem;
      return workspaceSnapshot(environmentId, { items: [item] });
    });
    let workspaceCalls = 0;
    const originalWorkspaceHandler = mocks.handlers.get("bots.workspace.get")!;
    setHandler("bots.workspace.get", (payload, envId) => {
      workspaceCalls += 1;
      return originalWorkspaceHandler(payload, envId);
    });
    let summaryCalls = 0;
    setHandler("bots.summaries.list", () => {
      summaryCalls += 1;
      return { summaries: [] };
    });
    setHandler("bots.folders.list", () => ({ folders: [] }));
    const reassignPayloads: Array<Record<string, unknown>> = [];
    let attempts = 0;
    setHandler("bots.items.reassign", (payload) => {
      reassignPayloads.push(payload as Record<string, unknown>);
      attempts += 1;
      if (attempts === 1) throw new Error("offline");
      reassigned = true;
      const event = assignmentEventView({
        versionAfter: 3,
        toBotId: String(BOT_ID),
        toBotName: "Alpha",
        toAssigneeKind: "owner",
        toChatId: "chat-home",
        toNumber: 1,
      });
      return {
        item: itemView({
          ...initialItem,
          version: 3,
          assigneeKind: "owner",
          assignmentVersion: 2,
          handoffStatus: "none",
          handoffError: null,
          assignmentEvents: [event],
        }),
        event,
        unchanged: false,
        replayed: false,
        handoffStatus: "none",
        handoffError: null,
      };
    });

    const mountedHome = await mountHome(environmentId);
    const mountedList = await mount(createElement(ListProbe, { environmentId }));
    await flushMicrotasks();
    expect(workspaceCalls).toBe(1);
    expect(summaryCalls).toBe(1);

    const input = {
      itemId: "item-1",
      expectedVersion: 2,
      target: { kind: "bot" as const, botId: "bot-2", chatId: "chat-side" },
      note: "  Please take over  ",
    };
    const failed = await latestHome!.reassignItem(input);
    expect(failed).toMatchObject({ ok: false });
    const succeeded = await latestHome!.reassignItem(input);
    await flushMicrotasks();

    expect(succeeded).toMatchObject({
      ok: true,
      value: { handoffStatus: "none", handoffError: null },
    });
    expect(reassignPayloads).toHaveLength(2);
    expect(reassignPayloads[0]?.clientRequestId).toEqual(reassignPayloads[1]?.clientRequestId);
    expect(reassignPayloads[1]).toEqual({
      itemId: "item-1",
      expectedVersion: 2,
      target: { kind: "bot", botId: "bot-2", chatId: "chat-side" },
      note: "Please take over",
      clientRequestId: reassignPayloads[0]?.clientRequestId,
    });
    expect(workspaceCalls).toBeGreaterThan(1);
    expect(summaryCalls).toBeGreaterThan(1);
    expect(latestHome?.items[0]).toMatchObject({
      assigneeKind: "owner",
      assignmentVersion: 2,
      handoffStatus: "none",
      handoffError: null,
    });
    expect(latestHome?.items[0]?.assignmentEvents).toHaveLength(1);
    await mountedList.unmount();
    await mountedHome.unmount();
  });

  it("removes a reassigned-away item and its comments immediately while the workspace refresh stays pending", async () => {
    const environmentId = nextEnvironmentId();
    const betaId = BotId.make("bot-2");
    installDefaultHomeHandlers(environmentId);
    const initialItem = itemView({
      itemId: "item-1",
      botId: String(BOT_ID),
      version: 2,
      assigneeKind: "bot",
      assignmentVersion: 1,
      handoffStatus: "none",
    });
    const refreshGate = deferred<Record<string, unknown>>();
    let workspaceCalls = 0;
    setHandler("bots.workspace.get", () => {
      workspaceCalls += 1;
      if (workspaceCalls === 1) {
        return workspaceSnapshot(environmentId, {
          items: [initialItem],
          itemCommentsByItemId: { "item-1": [commentView()] },
        });
      }
      return refreshGate.promise;
    });
    setHandler("bots.items.reassign", () => ({
      item: itemView({
        ...initialItem,
        botId: String(betaId),
        version: 3,
        assignmentVersion: 2,
      }),
      event: assignmentEventView({
        versionAfter: 3,
        fromBotId: String(BOT_ID),
        fromBotName: "Alpha",
        toBotId: String(betaId),
        toBotName: "Beta",
      }),
      unchanged: false,
      replayed: false,
      handoffStatus: "none",
      handoffError: null,
    }));

    await mountHome(environmentId);
    await flushMicrotasks();
    expect(latestHome?.items.map((item) => item.itemId)).toEqual(["item-1"]);
    expect(latestHome?.comments["item-1"]).toHaveLength(1);

    const result = await latestHome!.reassignItem({
      itemId: "item-1",
      expectedVersion: 2,
      target: { kind: "bot", botId: betaId },
    });
    expect(result).toMatchObject({ ok: true });
    await flushMicrotasks();
    expect(workspaceCalls).toBe(2);
    expect(latestHome?.items).toEqual([]);
    expect(latestHome?.comments).toEqual({});

    refreshGate.resolve(workspaceSnapshot(environmentId));
    await flushMicrotasks();
  });

  it("removes a reassigned-away item and its comments even when the workspace refresh fails", async () => {
    const environmentId = nextEnvironmentId();
    const betaId = BotId.make("bot-2");
    installDefaultHomeHandlers(environmentId);
    const initialItem = itemView({
      itemId: "item-1",
      botId: String(BOT_ID),
      version: 2,
      assigneeKind: "bot",
      assignmentVersion: 1,
      handoffStatus: "none",
    });
    let workspaceCalls = 0;
    setHandler("bots.workspace.get", () => {
      workspaceCalls += 1;
      if (workspaceCalls === 1) {
        return workspaceSnapshot(environmentId, {
          items: [initialItem],
          itemCommentsByItemId: { "item-1": [commentView()] },
        });
      }
      throw new Error("refresh failed");
    });
    setHandler("bots.items.reassign", () => ({
      item: itemView({
        ...initialItem,
        botId: String(betaId),
        version: 3,
        assignmentVersion: 2,
      }),
      event: assignmentEventView({
        versionAfter: 3,
        fromBotId: String(BOT_ID),
        fromBotName: "Alpha",
        toBotId: String(betaId),
        toBotName: "Beta",
      }),
      unchanged: false,
      replayed: false,
      handoffStatus: "none",
      handoffError: null,
    }));

    await mountHome(environmentId);
    await flushMicrotasks();
    expect(latestHome?.items).toHaveLength(1);

    const result = await latestHome!.reassignItem({
      itemId: "item-1",
      expectedVersion: 2,
      target: { kind: "bot", botId: betaId },
    });
    expect(result).toMatchObject({ ok: true });
    await flushMicrotasks();
    expect(workspaceCalls).toBe(2);
    expect(latestHome?.items).toEqual([]);
    expect(latestHome?.comments).toEqual({});
  });

  it("ignores a late reassign response after switching to another Bot", async () => {
    const environmentId = nextEnvironmentId();
    const betaId = BotId.make("bot-2");
    installDefaultHomeHandlers(environmentId);
    const alphaItem = itemView({
      itemId: "item-1",
      botId: String(BOT_ID),
      title: "Ship fix",
      version: 2,
      assigneeKind: "bot",
      assignmentVersion: 1,
      handoffStatus: "none",
    });
    const betaItem = itemView({
      itemId: "item-1",
      botId: String(betaId),
      title: "Updated on Beta",
      version: 4,
      assigneeKind: "bot",
      assignmentVersion: 2,
      handoffStatus: "notified",
    });
    const alphaSnapshot = workspaceSnapshot(environmentId, {
      items: [alphaItem],
      itemCommentsByItemId: { "item-1": [commentView({ commentId: "comment-alpha" })] },
    });
    const betaSnapshot = workspaceSnapshot(environmentId, {
      bot: { ...workspaceSnapshot(environmentId).bot, botId: String(betaId), name: "Beta" },
      homeChat: makeChat(environmentId, { chatId: "chat-b-home", botId: betaId }),
      chats: [makeChat(environmentId, { chatId: "chat-b-home", botId: betaId })],
      items: [betaItem],
      itemCommentsByItemId: { "item-1": [commentView({ commentId: "comment-beta" })] },
    });
    setHandler("bots.workspace.get", (payload) =>
      (payload as { readonly botId: BotId }).botId === BOT_ID ? alphaSnapshot : betaSnapshot,
    );
    const reassignGate = deferred<Record<string, unknown>>();
    setHandler("bots.items.reassign", () => reassignGate.promise);

    const mounted = await mountHome(environmentId, BOT_ID);
    expect(latestHome?.items).toHaveLength(1);
    let pendingReassign!: Promise<unknown>;
    await act(async () => {
      pendingReassign = latestHomeRaw!.reassignItem({
        itemId: "item-1",
        expectedVersion: 2,
        target: { kind: "bot", botId: betaId },
      });
      await Promise.resolve();
    });
    await flushMicrotasks();

    await mounted.rerender(createElement(HomeProbe, { environmentId, botId: betaId }));
    await flushMicrotasks();
    expect(latestHome?.bot?.name).toBe("Beta");
    expect(latestHome?.items.map((item) => item.title)).toEqual(["Updated on Beta"]);
    expect(latestHome?.comments["item-1"]?.[0]?.commentId).toBe("comment-beta");

    await act(async () => {
      reassignGate.resolve({
        item: itemView({
          ...alphaItem,
          botId: String(betaId),
          version: 3,
          assignmentVersion: 2,
        }),
        event: assignmentEventView({
          versionAfter: 3,
          fromBotId: String(BOT_ID),
          fromBotName: "Alpha",
          toBotId: String(betaId),
          toBotName: "Beta",
        }),
        unchanged: false,
        replayed: false,
        handoffStatus: "notified",
        handoffError: null,
      });
      await pendingReassign;
    });
    await flushMicrotasks();

    expect(latestHome?.items.map((item) => item.title)).toEqual(["Updated on Beta"]);
    expect(latestHome?.comments["item-1"]?.[0]?.commentId).toBe("comment-beta");
    expect(
      callsFor("bots.workspace.get").filter(
        (call) => (call.payload as { readonly botId?: BotId }).botId === betaId,
      ),
    ).toHaveLength(1);
  });

  it("ignores a late getItem response after switching environments", async () => {
    const envA = nextEnvironmentId();
    const envB = nextEnvironmentId();
    installDefaultHomeHandlers(envA);
    setHandler("bots.proactive.get", () => proactiveSettings(envB));
    const envAItem = itemView({
      itemId: "item-1",
      botId: String(BOT_ID),
      title: "Alpha item",
      version: 2,
    });
    const envBItem = itemView({
      itemId: "item-1",
      botId: String(BOT_ID),
      title: "Environment B item",
      version: 5,
    });
    const snapshotA = workspaceSnapshot(envA, {
      items: [envAItem],
      itemCommentsByItemId: { "item-1": [commentView({ commentId: "comment-env-a" })] },
    });
    const snapshotB = workspaceSnapshot(envB, {
      items: [envBItem],
      itemCommentsByItemId: { "item-1": [commentView({ commentId: "comment-env-b" })] },
    });
    setHandler("bots.workspace.get", (_payload, environmentId) =>
      environmentId === String(envB) ? snapshotB : snapshotA,
    );
    const getItemGate = deferred<Record<string, unknown>>();
    setHandler("bots.items.get", () => getItemGate.promise);

    const mounted = await mountHome(envA);
    expect(latestHome?.items[0]?.title).toBe("Alpha item");
    let pendingGet!: Promise<unknown>;
    await act(async () => {
      pendingGet = latestHomeRaw!.getItem({ itemId: "item-1" });
      await Promise.resolve();
    });
    await flushMicrotasks();
    expect(callsFor("bots.items.get")[0]?.environmentId).toBe(String(envA));

    await mounted.rerender(createElement(HomeProbe, { environmentId: envB, botId: BOT_ID }));
    await flushMicrotasks();
    expect(latestHome?.items[0]?.title).toBe("Environment B item");
    expect(latestHome?.comments["item-1"]?.[0]?.commentId).toBe("comment-env-b");

    await act(async () => {
      getItemGate.resolve({
        item: itemView({
          itemId: "item-1",
          botId: "bot-2",
          title: "Moved item",
          version: 3,
          assignmentVersion: 1,
          handoffStatus: "none",
        }),
        movedFrom: null,
        assignmentEvents: [assignmentEventView({ versionAfter: 3 })],
      });
      await pendingGet;
    });
    await flushMicrotasks();

    expect(latestHome?.items.map((item) => item.title)).toEqual(["Environment B item"]);
    expect(latestHome?.comments["item-1"]?.[0]?.commentId).toBe("comment-env-b");
  });

  it("returns only open home and side chats for a reassign target", async () => {
    const environmentId = nextEnvironmentId();
    installDefaultHomeHandlers(environmentId);
    setHandler("bots.chats.list", (payload) => {
      expect(payload).toEqual({ botId: BotId.make("bot-2"), status: "open" });
      return {
        chats: [
          makeChat(environmentId, { chatId: "chat-b-home", botId: BotId.make("bot-2") }),
          makeChat(environmentId, {
            chatId: "chat-side",
            botId: BotId.make("bot-2"),
            kind: "side",
            title: "Release notes",
          }),
          makeChat(environmentId, {
            chatId: "chat-external",
            botId: BotId.make("bot-2"),
            kind: "external",
            title: "External topic",
          }),
          makeChat(environmentId, {
            chatId: "chat-group",
            botId: BotId.make("bot-2"),
            kind: "group",
            title: "Group room",
          }),
          makeChat(environmentId, {
            chatId: "chat-closed-side",
            botId: BotId.make("bot-2"),
            kind: "side",
            status: "closed",
          }),
          makeChat(environmentId, {
            chatId: "chat-archived-side",
            botId: BotId.make("bot-2"),
            kind: "side",
            status: "archived",
          }),
        ],
      };
    });
    await mountHome(environmentId);
    await flushMicrotasks();
    const result = await latestHome!.loadReassignTargetChats(" bot-2 ");
    expect(result).toMatchObject({
      ok: true,
      value: {
        chats: [
          { chatId: "chat-b-home", kind: "home", status: "open" },
          { chatId: "chat-side", kind: "side", status: "open" },
        ],
      },
    });
    expect(result?.ok ? result.value.chats.map((chat) => chat.chatId) : []).toEqual([
      "chat-b-home",
      "chat-side",
    ]);
  });
});

function makeBotSummary(overrides: Partial<BotSummary> = {}): BotSummary {
  return {
    id: BOT_ID,
    name: "Alpha",
    status: "active",
    needsYou: 0,
    working: 0,
    createdAt: SNAPSHOT_TIMESTAMP,
    updatedAt: SNAPSHOT_TIMESTAMP,
    ...overrides,
  };
}

function makeSummaryView(bot: BotSummary) {
  return {
    bot: {
      botId: String(bot.id),
      name: bot.name,
      status: bot.status,
      templateId: bot.templateId ?? null,
      mascot: bot.mascot ?? null,
      createdAt: bot.createdAt,
      updatedAt: bot.updatedAt,
    },
    now: {
      needsYou: bot.needsYou,
      working: bot.working,
      needs: [],
      passiveWaits: [],
    },
  };
}

function makeTemplate(overrides: Partial<BotTemplateSummary> = {}): BotTemplateSummary {
  return {
    id: "dependency-updates",
    category: "coding",
    name: "Dependency updates",
    line: "Keeps dependencies current",
    mascot: "fox",
    skills: ["dependency-upgrade"],
    connectors: ["github"],
    scheduleCount: 1,
    ...overrides,
  };
}

function botListFixture(overrides: Record<string, unknown> = {}) {
  return {
    bots: [],
    folders: [],
    loading: false,
    error: null,
    disabled: false,
    refresh: () => {},
    createBot: async () => null,
    upsertFolder: async () => null,
    deleteFolder: async () => null,
    handOffThread: async () => null,
    ...overrides,
  };
}

function botTemplatesFixture(templates: ReadonlyArray<BotTemplateSummary>) {
  return {
    templates,
    customTemplates: [],
    loading: false,
    error: null,
    disabled: false,
    refresh: () => {},
    saveTemplate: async () => null,
    deleteTemplate: async () => null,
    visibleTemplates: () => templates,
  };
}

function botMemoryFixture(overrides: Record<string, unknown> = {}) {
  return {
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
      pinned: false,
      folderId: null,
      position: null,
      createdAt: SNAPSHOT_TIMESTAMP,
      updatedAt: SNAPSHOT_TIMESTAMP,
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
    getItem: asyncNoop,
    loadReassignTargetChats: asyncNoop,
    reassignItem: asyncNoop,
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
    getWebhook: asyncNoop,
    createWebhook: asyncNoop,
    rotateWebhook: asyncNoop,
    updateWebhookSignature: asyncNoop,
    deleteWebhook: asyncNoop,
    webhooks: {},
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

function defaultEnvironments() {
  return [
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
}

function buildAggregatedBotListFixture(input: {
  readonly botList?: Record<string, unknown>;
  readonly environments: ReadonlyArray<unknown>;
}) {
  const botList = input.botList ?? {};
  const environments = input.environments as ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly environmentLabel: string;
    readonly isEnabled?: boolean;
    readonly connectionState: string;
  }>;
  const target =
    environments.find((environment) => environment.environmentId === ENVIRONMENT_ID) ??
    environments[0];
  const targetConfig =
    target === undefined
      ? mocks.serverConfig
      : (mocks.serverConfigByEnvironment[String(target.environmentId)] ?? mocks.serverConfig);
  const capabilities =
    targetConfig === null || typeof targetConfig !== "object"
      ? undefined
      : (
          targetConfig as {
            readonly environment?: {
              readonly capabilities?: { readonly bots?: boolean };
            };
          }
        ).environment?.capabilities;
  const supported =
    target !== undefined && target.isEnabled !== false && capabilities?.bots === true;
  const bots = (botList.bots as ReadonlyArray<BotSummary> | undefined) ?? [];
  const entries =
    supported && target !== undefined
      ? bots.map((bot) => ({
          environmentId: target.environmentId,
          machineLabel: target.environmentLabel,
          connected: target.connectionState === "connected",
          bot,
        }))
      : [];
  return {
    supported,
    entries,
    bots: supported ? bots : [],
    folders: botList.folders ?? [],
    loading: botList.loading ?? false,
    error: botList.error ?? null,
    disabled: botList.disabled ?? false,
    refresh: botList.refresh ?? (() => {}),
    targetEnvironmentIds: supported && target !== undefined ? [target.environmentId] : [],
    defaultCreateEnvironmentId: supported && target !== undefined ? target.environmentId : null,
  };
}

function defaultThreadShells() {
  return [
    makeThreadShellFixture({
      environmentId: ENVIRONMENT_ID,
      id: ThreadId.make("thread-shell-release"),
      title: "Ship Android release",
      updatedAt: "2026-12-22T00:09:00.000Z",
    }),
    makeThreadShellFixture({
      environmentId: ENVIRONMENT_ID,
      id: ThreadId.make("thread-shell-triage"),
      title: "Triage CI failure",
      updatedAt: "2026-12-22T00:08:00.000Z",
    }),
    makeThreadShellFixture({
      environmentId: ENVIRONMENT_ID,
      id: ThreadId.make("thread-shell-backup"),
      title: "Review backup restore",
      updatedAt: "2026-12-22T00:07:00.000Z",
    }),
    makeThreadShellFixture({
      environmentId: ENVIRONMENT_ID,
      id: ThreadId.make("thread-shell-connectors"),
      title: "Check connector status",
      updatedAt: "2026-12-22T00:06:00.000Z",
    }),
    makeThreadShellFixture({
      environmentId: ENVIRONMENT_ID,
      id: ThreadId.make("thread-shell-untitled"),
      title: "   ",
      updatedAt: "2026-12-22T00:05:00.000Z",
    }),
    makeThreadShellFixture({
      environmentId: ENVIRONMENT_ID,
      id: ThreadId.make("thread-shell-automation"),
      title: "Tune automation schedule",
      updatedAt: "2026-12-22T00:04:00.000Z",
    }),
    makeThreadShellFixture({
      environmentId: ENVIRONMENT_ID,
      id: ThreadId.make("thread-shell-mascot"),
      title: "Polish bot mascot",
      updatedAt: "2026-12-22T00:03:00.000Z",
    }),
    makeThreadShellFixture({
      environmentId: OTHER_ENVIRONMENT_ID,
      id: ThreadId.make("thread-shell-laptop"),
      title: "Laptop-only work",
      updatedAt: "2026-12-22T00:02:00.000Z",
    }),
    makeThreadShellFixture({
      environmentId: ENVIRONMENT_ID,
      id: ThreadId.make("thread-shell-archived"),
      title: "Archived release notes",
      updatedAt: "2026-12-22T00:01:00.000Z",
      archivedAt: "2026-12-22T00:01:30.000Z",
    }),
  ];
}

function configureComponentMocks(
  input: {
    readonly home?: Record<string, unknown>;
    readonly botList?: Record<string, unknown>;
    readonly aggregatedBotList?: Record<string, unknown>;
    readonly botMemory?: Record<string, unknown>;
    readonly templates?: ReadonlyArray<BotTemplateSummary>;
    readonly canOperate?: boolean;
    readonly environments?: ReadonlyArray<unknown>;
    readonly preparedConnection?: unknown;
    readonly serverConfig?: unknown;
    readonly serverConfigByEnvironment?: Record<string, unknown>;
    readonly threadShells?: ReadonlyArray<unknown>;
  } = {},
) {
  mocks.useRealHooks = false;
  mocks.canOperate = input.canOperate ?? true;
  mocks.home = botHomeFixture(input.home);
  mocks.botList = botListFixture(input.botList);
  mocks.botMemory = botMemoryFixture(input.botMemory);
  mocks.botTemplates = botTemplatesFixture(input.templates ?? [makeTemplate()]);
  mocks.environments = input.environments ?? defaultEnvironments();
  mocks.threadShells = input.threadShells ?? defaultThreadShells();
  mocks.preparedConnection = input.preparedConnection ?? { _tag: "None" };
  mocks.projects = [];
  mocks.serverConfig = input.serverConfig ?? {
    providers: [],
    environment: { capabilities: { bots: true } },
  };
  mocks.serverConfigByEnvironment = input.serverConfigByEnvironment ?? {};
  mocks.mobileBotsEnvironmentIds = [];
  mocks.botTemplatesEnvironmentIds = [];
  mocks.aggregatedBotList = {
    ...buildAggregatedBotListFixture({
      botList: input.botList,
      environments: mocks.environments,
    }),
    ...input.aggregatedBotList,
  };
}

function inputByLabel(root: ParentNode, label: string): HTMLInputElement | null {
  return root.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement | null;
}

function inputByLabelPrefix(root: ParentNode, prefix: string): HTMLInputElement {
  const match = [...root.querySelectorAll("input")].find((input) =>
    input.getAttribute("aria-label")?.startsWith(prefix),
  ) as HTMLInputElement | undefined;
  expect(match, `input with aria-label starting with "${prefix}"`).toBeDefined();
  return match!;
}

function rowForText(
  root: ParentNode,
  text: string,
  options: { readonly minButtons?: number; readonly mustContain?: string } = {},
): HTMLElement {
  const span = [...root.querySelectorAll("span")].find((element) => element.textContent === text);
  expect(span, `text "${text}"`).toBeDefined();
  const minButtons = options.minButtons ?? 1;
  let node = span!.parentElement;
  while (node !== null && node !== root) {
    const enoughButtons = allInteractive(node).length >= minButtons;
    const hasRequiredText =
      options.mustContain === undefined || (node.textContent ?? "").includes(options.mustContain);
    if (enoughButtons && hasRequiredText) return node;
    node = node.parentElement;
  }
  throw new Error(`No row container found for "${text}"`);
}

function ancestorWithClass(root: ParentNode, text: string, classFragment: string): HTMLElement {
  const spans = [...root.querySelectorAll("span")].filter(
    (element) => element.textContent === text,
  );
  expect(spans.length, `text "${text}"`).toBeGreaterThan(0);
  for (const span of spans) {
    let node = span.parentElement;
    while (node !== null) {
      if (
        node instanceof HTMLElement &&
        (node.getAttribute("data-class") ?? "").includes(classFragment)
      ) {
        return node;
      }
      node = node.parentElement;
    }
  }
  throw new Error(`No container with class "${classFragment}" found for "${text}"`);
}

function cardForText(root: ParentNode, text: string): HTMLElement {
  return ancestorWithClass(root, text, "rounded-[18px]");
}

async function mountBotHome() {
  return mount(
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
  return mount(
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

async function mountBotSettings() {
  return mount(
    createElement(BotSettingsScreen, {
      route: {
        key: "BotSettings",
        name: "BotSettings",
        params: { botId: String(BOT_ID), environmentId: String(ENVIRONMENT_ID) },
      },
    } as unknown as Parameters<typeof BotSettingsScreen>[0]),
  );
}

describe("bot create transport recovery", () => {
  it("reloads the authoritative list and reuses the same create request id after an unknown failure", async () => {
    mocks.useRealHooks = true;
    const environmentId = nextEnvironmentId();
    setHandler("bots.summaries.list", () => ({ summaries: [] }));
    setHandler("bots.folders.list", () => ({ folders: [] }));
    setHandler("bots.changes.list", () => ({
      latestSeq: 0,
      changes: [],
      resetRequired: false,
    }));
    const payloads: Array<{ readonly clientRequestId?: string }> = [];
    setHandler("bots.create", (payload) => {
      payloads.push(payload as { readonly clientRequestId?: string });
      if (payloads.length === 1) {
        throw { _tag: "RpcClientError", cause: { _tag: "SocketError" } };
      }
      return {
        bot: workspaceSnapshot(environmentId).bot,
        homeChat: makeChat(environmentId),
        skills: [],
      };
    });

    await mount(createElement(ListProbe, { environmentId }));
    await flushMicrotasks();
    const input = {
      name: "Recovered bot",
      templateId: null,
      purpose: "",
      mascot: null,
      defaultMachine: String(environmentId),
      projectIds: [],
      timeZone: deviceTimeZone(),
    };
    const first = await latestList!.createBot(input);
    await flushMicrotasks();
    expect(first).toMatchObject({ ok: false });
    expect(first.ok ? null : botCreateFailureKind(first.error)).toBe("unknown");
    expect(callsFor("bots.summaries.list").length).toBeGreaterThanOrEqual(2);

    const second = await latestList!.createBot(input);
    await flushMicrotasks();
    expect(second).toMatchObject({ ok: true });
    expect(payloads).toHaveLength(2);
    expect(payloads[0]?.clientRequestId).toBeTruthy();
    expect(payloads[1]?.clientRequestId).toBe(payloads[0]?.clientRequestId);
    expect(callsFor("bots.summaries.list").length).toBeGreaterThanOrEqual(3);
  });
});

describe("mobile bots strip render behavior", () => {
  it("opens a bound thread directly and falls back to BotHome for unbound and info actions", async () => {
    const alpha = makeBotSummary({
      id: BotId.make("bot-alpha"),
      name: "Alpha",
      folderId: BotFolderId.make("f-work"),
    });
    const beta = makeBotSummary({
      id: BotId.make("bot-beta"),
      name: "Beta",
      folderId: BotFolderId.make("f-other"),
    });
    configureComponentMocks({
      botList: {
        bots: [alpha, beta],
        folders: [
          { folderId: "f-work", name: "Work", position: 0, collapsed: false },
          { folderId: "f-other", name: "Other", position: 1, collapsed: false },
        ],
      },
    });
    mocks.resolveHomeTarget = async (_environmentId, botId) =>
      String(botId) === "bot-alpha"
        ? {
            ok: true as const,
            value: {
              environmentId: OTHER_ENVIRONMENT_ID,
              threadId: ThreadId.make("thread-alpha"),
            },
          }
        : { ok: true as const, value: null };

    const mounted = await mount(createElement(BotStrip, { environmentId: ENVIRONMENT_ID }));
    expect(mounted.host.textContent).toContain("Alpha");
    expect(mounted.host.textContent).toContain("Beta");
    expect(byLabel(mounted.host, "All")).toBeDefined();
    expect(byLabel(mounted.host, "Work")).toBeDefined();

    await click(byLabel(mounted.host, "Alpha"));
    expect(mocks.threadOpens).toEqual([
      { environmentId: String(OTHER_ENVIRONMENT_ID), threadId: "thread-alpha" },
    ]);
    expect(mocks.navigations).toEqual([]);

    await click(byLabel(mounted.host, "Beta"));
    expect(mocks.navigations).toEqual([
      { name: "BotHome", params: { botId: "bot-beta", environmentId: String(ENVIRONMENT_ID) } },
    ]);

    await click(byLabel(mounted.host, "Work"));
    expect(mounted.host.textContent).toContain("Alpha");
    expect(mounted.host.textContent).not.toContain("Beta");
    await click(byLabel(mounted.host, "All"));
    expect(mounted.host.textContent).toContain("Beta");
  });

  it("hides folder pills without folders and gives strip controls 44pt targets", async () => {
    configureComponentMocks({
      botList: { bots: [makeBotSummary()], folders: [] },
    });
    mocks.resolveHomeTarget = async () => ({ ok: true as const, value: null });
    const mounted = await mount(createElement(BotStrip, { environmentId: ENVIRONMENT_ID }));
    expect(
      allInteractive(mounted.host).some((element) => element.getAttribute("aria-label") === "All"),
    ).toBe(false);
    expect(byLabel(mounted.host, "Alpha").getAttribute("data-class")).toContain("min-h-11");
    expect(byLabel(mounted.host, "Bots").getAttribute("data-class")).toContain("min-h-11");
    expect(byLabel(mounted.host, "Group chats").getAttribute("data-class")).toContain("min-h-12");

    configureComponentMocks({ botList: { bots: [], folders: [] } });
    const empty = await mount(createElement(BotStrip, { environmentId: ENVIRONMENT_ID }));
    expect(byLabel(empty.host, "Create your first bot").getAttribute("data-class")).toContain(
      "min-h-11",
    );
    expect(empty.host.querySelector('[data-testid="chaos-brand-mascot-empty"]')).not.toBeNull();
  });

  it("keeps Group chats reachable when Bots is collapsed without a Home thread/group segmented control", async () => {
    configureComponentMocks({
      botList: { bots: [makeBotSummary({ name: "Alpha" })], folders: [] },
    });
    const mounted = await mount(createElement(BotStrip, { environmentId: ENVIRONMENT_ID }));
    expect(byLabel(mounted.host, "Bots").getAttribute("aria-expanded")).toBe("true");
    expect(mounted.host.textContent).toContain("Alpha");

    await click(byLabel(mounted.host, "Bots"));
    expect(byLabel(mounted.host, "Bots").getAttribute("aria-expanded")).toBe("false");
    expect(mounted.host.textContent).not.toContain("Alpha");
    expect(byLabel(mounted.host, "Group chats")).toBeDefined();
    expect(mounted.host.querySelector('[role="tablist"]')).toBeNull();
    expect(
      allInteractive(mounted.host).some(
        (element) => element.getAttribute("aria-label") === "Threads",
      ),
    ).toBe(false);

    await click(byLabel(mounted.host, "Group chats"));
    expect(mocks.navigations.at(-1)).toEqual({
      name: "BotGroups",
      params: { environmentId: String(ENVIRONMENT_ID) },
    });
  });

  it("aggregates bots across all Bot-capable Chaos environments and opens each on its own environment", async () => {
    mocks.useRealHooks = true;
    const envA = nextEnvironmentId();
    const envB = nextEnvironmentId();
    const officialEnv = nextEnvironmentId();
    mocks.environments = [
      {
        environmentId: envA,
        environmentLabel: "Studio Mac",
        isEnabled: true,
        connectionState: "connected",
      },
      {
        environmentId: officialEnv,
        environmentLabel: "Official Server",
        isEnabled: true,
        connectionState: "connected",
      },
      {
        environmentId: envB,
        environmentLabel: "Laptop",
        isEnabled: true,
        connectionState: "connected",
      },
    ];
    mocks.serverConfigByEnvironment = {
      [String(envA)]: { providers: [], environment: { capabilities: { bots: true } } },
      [String(officialEnv)]: { providers: [], environment: { capabilities: {} } },
      [String(envB)]: { providers: [], environment: { capabilities: { bots: true } } },
    };
    setHandler("bots.summaries.list", (_payload, environmentId) => {
      if (environmentId === String(envA)) {
        return {
          summaries: [
            makeSummaryView(makeBotSummary({ id: BotId.make("bot-alpha"), name: "Alpha" })),
            makeSummaryView(
              makeBotSummary({
                id: BotId.make("bot-shared"),
                name: "Shared",
                updatedAt: "2026-12-20T00:00:00.000Z",
              }),
            ),
          ],
        };
      }
      if (environmentId === String(envB)) {
        return {
          summaries: [
            makeSummaryView(makeBotSummary({ id: BotId.make("bot-beta"), name: "Beta" })),
            makeSummaryView(
              makeBotSummary({
                id: BotId.make("bot-shared"),
                name: "Shared",
                updatedAt: "2026-12-25T00:00:00.000Z",
              }),
            ),
          ],
        };
      }
      throw new Error(`Unexpected bot summaries read for ${environmentId}`);
    });
    setHandler("bots.folders.list", () => ({ folders: [] }));
    setHandler("bots.changes.list", () => ({
      latestSeq: 0,
      changes: [],
      resetRequired: false,
    }));
    setHandler("bots.get", (payload, environmentId) => {
      const botId = (payload as { readonly botId: BotId }).botId;
      const envId = EnvironmentId.make(environmentId);
      if (String(botId) === "bot-beta") {
        return {
          homeChat: makeChat(envId, {
            botId,
            environmentId: null,
            threadId: null,
            locationState: "preparing",
          }),
        };
      }
      return {
        homeChat: makeChat(envId, {
          botId,
          threadId: ThreadId.make(`thread-${String(botId)}`),
        }),
      };
    });

    const mounted = await mount(createElement(BotStrip, { environmentId: null }));
    await mounted.flush();
    const summaryCalls = callsFor("bots.summaries.list");
    expect(summaryCalls.map((call) => call.environmentId).sort()).toEqual(
      [String(envA), String(envB)].sort(),
    );
    expect(summaryCalls.some((call) => call.environmentId === String(officialEnv))).toBe(false);
    expect(mounted.host.textContent).toContain("Alpha");
    expect(mounted.host.textContent).toContain("Beta");
    expect(mounted.host.textContent).toContain("Shared");
    expect(mounted.host.textContent).not.toContain("Official Server");
    expect(
      allInteractive(mounted.host).filter(
        (element) => element.getAttribute("aria-label") === "Shared",
      ),
    ).toHaveLength(1);

    await click(byLabel(mounted.host, "Alpha"));
    expect(mocks.threadOpens.at(-1)).toEqual({
      environmentId: String(envA),
      threadId: "thread-bot-alpha",
    });
    await click(byLabel(mounted.host, "Beta"));
    expect(mocks.navigations.at(-1)).toEqual({
      name: "BotHome",
      params: { botId: "bot-beta", environmentId: String(envB) },
    });
    await click(byLabel(mounted.host, "Shared"));
    expect(mocks.threadOpens.at(-1)).toEqual({
      environmentId: String(envB),
      threadId: "thread-bot-shared",
    });
    await click(byLabel(mounted.host, "New bot"));
    expect(mocks.navigations.at(-1)).toEqual({
      name: "BotCreate",
      params: { environmentId: String(envA) },
    });
  });

  it("keeps single-machine BotStrip chips clean without a machine label", async () => {
    mocks.useRealHooks = true;
    const envA = nextEnvironmentId();
    mocks.environments = [
      {
        environmentId: envA,
        environmentLabel: "Studio Mac",
        isEnabled: true,
        connectionState: "connected",
      },
    ];
    mocks.serverConfigByEnvironment = {
      [String(envA)]: { providers: [], environment: { capabilities: { bots: true } } },
    };
    setHandler("bots.summaries.list", () => ({
      summaries: [makeSummaryView(makeBotSummary({ id: BotId.make("bot-alpha"), name: "Alpha" }))],
    }));
    setHandler("bots.folders.list", () => ({ folders: [] }));
    setHandler("bots.changes.list", () => ({
      latestSeq: 0,
      changes: [],
      resetRequired: false,
    }));

    const mounted = await mount(createElement(BotStrip, { environmentId: null }));
    await mounted.flush();
    expect(mounted.host.textContent).toContain("Alpha");
    expect(mounted.host.textContent).not.toContain("Studio Mac");
  });
});

describe("BotCreateScreen render behavior", () => {
  it("starts blank and previews a categorized template before explicit Use without a time zone field", async () => {
    const createBot = vi.fn(async () => ({
      ok: true as const,
      value: {
        bot: workspaceSnapshot(ENVIRONMENT_ID).bot,
        homeChat: makeChat(ENVIRONMENT_ID),
      },
    }));
    configureComponentMocks({
      botList: { createBot },
      templates: [
        makeTemplate({
          firstChat: "Asks which repos to cover, then reviews open pull requests.",
          skills: ["dependency-upgrade", "pr-review"],
          connectors: ["github", "linear"],
          scheduleCount: 2,
          schedules: [
            { when: "Mondays at 9 AM", what: "Weekly dependency report" },
            { when: "Fridays at 4 PM", what: "Friday release check" },
          ],
          needsSetup: "Connect GitHub before it can open pull requests.",
        } as Partial<BotTemplateSummary>),
      ],
    });
    const mounted = await mount(
      createElement(BotCreateScreen, {
        route: {
          key: "BotCreate",
          name: "BotCreate",
          params: { environmentId: String(ENVIRONMENT_ID) },
        },
      } as unknown as Parameters<typeof BotCreateScreen>[0]),
    );

    // Blank is the default path and needs no template choice.
    expect(byLabel(mounted.host, "Blank Bot").getAttribute("aria-selected")).toBe("true");
    expect(mounted.host.textContent).toContain("Purpose");
    expect(inputByLabel(mounted.host, "Purpose")?.getAttribute("placeholder")).toBe(
      "For example, keeps releases moving and drafts release notes after each ship",
    );
    expect(mounted.host.textContent).toContain(
      "A custom emoji takes precedence over the avatar. You can change these later.",
    );
    expect(mounted.host.textContent).toContain("Model & host");
    expect(mounted.host.textContent).toContain("Host");
    expect(rowForText(mounted.host, "Host", { mustContain: "Studio Mac" })).toBeDefined();
    expect(byLabelPrefix(mounted.host, "Avatar")).toBeDefined();
    expect(inputByLabel(mounted.host, "Custom emoji")?.getAttribute("placeholder")).toContain(
      "Optional emoji",
    );
    expect(mounted.host.textContent).not.toContain("Mascot material");
    expect(mounted.host.textContent).not.toContain("Chaos · Star-C");
    expect(mounted.host.textContent).not.toContain("Focus projects (optional)");
    expect(mounted.host.textContent).not.toContain("Time zone");
    expect(inputByLabel(mounted.host, "Search templates")).toBeNull();
    expect(inputByLabel(mounted.host, "Bot time zone")).toBeNull();
    expect(
      allInteractive(mounted.host).some(
        (element) => element.getAttribute("aria-label") === "Advanced",
      ),
    ).toBe(false);

    const createButton = byText(mounted.host, "Create bot");
    expect(isDisabledControl(createButton)).toBe(true);
    await changeInput(inputByLabel(mounted.host, "Bot name"), "Mine");
    expect(isDisabledControl(byText(mounted.host, "Create bot"))).toBe(false);

    // Templates live behind their own tab with search, categories and a preview before Use.
    await click(byLabel(mounted.host, "Templates"));
    const searchInput = inputByLabel(mounted.host, "Search templates");
    expect(searchInput).not.toBeNull();
    expect(inputByLabel(mounted.host, "Bot name")).toBeNull();
    expect(buttonsByText(mounted.host, "Create bot")).toHaveLength(0);
    await changeInput(searchInput, "dependency");
    expect(byLabelPrefix(mounted.host, "Dependency updates")).toBeDefined();
    await changeInput(searchInput, "no-such-template");
    expect(mounted.host.textContent).toContain("No templates match this search.");
    await changeInput(searchInput, "");
    await click(byLabel(mounted.host, "Coding"));
    await click(byLabelPrefix(mounted.host, "Dependency updates"));

    const preview = mounted.host.querySelector(
      '[data-testid="bot-template-preview"]',
    ) as HTMLElement;
    expect(preview).not.toBeNull();
    expect(preview.textContent).toContain(
      "Checks for outdated and vulnerable packages and proposes upgrades.",
    );
    expect(preview.textContent).toContain(
      "Lists outdated and vulnerable packages in a repo you pick, most urgent first. After you agree, an agent opens one pull request per group.",
    );
    expect(preview.textContent).not.toContain("Setup needed:");
    expect(preview.textContent).toContain("Dependency upgrade");
    expect(preview.textContent).toContain("GitHub");
    expect(preview.textContent).toContain("Linear");
    expect(preview.textContent).toContain("New advisories and major versions");
    expect(preview.textContent).toContain("Mondays at 9 AM");
    // Preview alone must not change the form or select the template.
    expect(inputByLabel(mounted.host, "Bot name")).toBeNull();

    await click(byLabel(mounted.host, "Use Dependency updates template"));
    expect(inputByLabel(mounted.host, "Bot name")?.value).toBe("Mine");
    expect(inputByLabel(mounted.host, "Purpose")?.value).toBe("Keeps dependencies current");
    expect(mounted.host.textContent).toContain("Applied template: Dependency updates");

    await click(byText(mounted.host, "Create bot"));
    await mounted.flush();
    expect(createBot).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Mine",
        templateId: "dependency-updates",
        mascot: "fox",
        purpose: "Keeps dependencies current",
        defaultMachine: String(ENVIRONMENT_ID),
        projectIds: [],
        timeZone: deviceTimeZone(),
        modelSelection: null,
      }),
    );
    expect(mocks.dispatches.at(-1)).toEqual({
      type: "replace",
      name: "Thread",
      params: { environmentId: String(ENVIRONMENT_ID), threadId: String(THREAD_ID) },
    });
  });

  it("keeps appearance behind Change avatar with regular grids, readable color names and preserved drafts", async () => {
    configureComponentMocks();
    const mounted = await mount(
      createElement(BotCreateScreen, {
        route: {
          key: "BotCreate",
          name: "BotCreate",
          params: { environmentId: String(ENVIRONMENT_ID) },
        },
      } as unknown as Parameters<typeof BotCreateScreen>[0]),
    );
    const nameInput = inputByLabel(mounted.host, "Bot name")!;
    const purposeInput = inputByLabel(mounted.host, "Purpose")!;
    expect(
      Boolean(nameInput.compareDocumentPosition(purposeInput) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);
    expect(
      Boolean(
        purposeInput.compareDocumentPosition(byText(mounted.host, "Create bot")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);
    expect(mounted.host.textContent).not.toContain("Mascot material");
    expect(mounted.host.textContent).not.toContain("Chaos · Star-C");

    await changeInput(nameInput, "Draft name");
    await changeInput(purposeInput, "Draft purpose");
    await click(byLabelPrefix(mounted.host, "Avatar"));
    expect(mounted.host.textContent).toContain("Pick a material, silhouette and glaze.");
    expect(byLabel(mounted.host, "Ceramic").getAttribute("aria-selected")).toBe("true");
    expect(byLabel(mounted.host, "Chaos · Star-C").getAttribute("aria-selected")).toBe("false");

    const gridLabels = [
      "Mochi Cube",
      "Dumpling Dome",
      "Cloud Pebble",
      "Pudgy Drop",
      "Chubby Onigiri",
      "Bear-Ear Pebble",
      "Swirl Poop",
      "Warm Ivory",
      "Mint Celadon",
      "Butter Apricot",
      "Sky Celadon",
      "Soft Lavender",
      "Peach Blush",
      "Tangerine Glaze",
      "Matte Obsidian",
    ];
    for (const label of gridLabels) {
      const control = byLabel(mounted.host, label);
      expect(control.getAttribute("role")).toBe("radio");
      expect(control.textContent?.trim()).toBe(label);
      expect(control.getAttribute("data-class")).toContain("min-h-14");
    }
    for (const label of ["Chaos · Star-C", "Ceramic", "Plush"]) {
      const control = byLabel(mounted.host, label);
      expect(control.textContent?.trim()).toBe(label);
      expect(control.getAttribute("aria-selected")).toMatch(/true|false/);
    }

    await click(byLabel(mounted.host, "Plush"));
    await click(byLabel(mounted.host, "Cloud Pebble"));
    await click(byLabel(mounted.host, "Tangerine Glaze"));
    await click(byText(mounted.host, "Done"));
    expect(mounted.host.textContent).not.toContain("Pick a material, silhouette and glaze.");
    expect(mounted.host.textContent).toContain("Plush · Cloud Pebble · Tangerine Glaze");
    expect(inputByLabel(mounted.host, "Bot name")?.value).toBe("Draft name");
    expect(inputByLabel(mounted.host, "Purpose")?.value).toBe("Draft purpose");

    await click(byLabelPrefix(mounted.host, "Avatar"));
    expect(byLabel(mounted.host, "Plush").getAttribute("aria-selected")).toBe("true");
    expect(byLabel(mounted.host, "Cloud Pebble").getAttribute("aria-selected")).toBe("true");
    expect(byLabel(mounted.host, "Tangerine Glaze").getAttribute("aria-selected")).toBe("true");
    expect(byLabel(mounted.host, "Ceramic").getAttribute("aria-selected")).toBe("false");
    await click(byText(mounted.host, "Done"));
    expect(inputByLabel(mounted.host, "Bot name")?.value).toBe("Draft name");
    expect(inputByLabel(mounted.host, "Purpose")?.value).toBe("Draft purpose");
  });

  it("previews old-host templates without new optional fields and shows the paused schedule fallback", async () => {
    configureComponentMocks({
      templates: [makeTemplate({ id: "legacy-template", name: "Dependency updates" })],
    });
    const mounted = await mount(
      createElement(BotCreateScreen, {
        route: {
          key: "BotCreate",
          name: "BotCreate",
          params: { environmentId: String(ENVIRONMENT_ID) },
        },
      } as unknown as Parameters<typeof BotCreateScreen>[0]),
    );
    await click(byLabel(mounted.host, "Templates"));
    await click(byLabelPrefix(mounted.host, "Dependency updates"));
    const preview = mounted.host.querySelector(
      '[data-testid="bot-template-preview"]',
    ) as HTMLElement;
    expect(preview.textContent).toContain(
      "1 paused schedules (preview unavailable on this server)",
    );
    expect(preview.textContent).toContain("dependency-upgrade");
    expect(preview.textContent).toContain("GitHub");
    expect(preview.textContent).not.toContain("Setup needed:");
    expect(preview.textContent).not.toContain("First chat");
  });

  it("creates only once and lands on Bot Home when the new chat is still warming", async () => {
    const createBot = vi.fn(async () => ({
      ok: true as const,
      value: {
        bot: workspaceSnapshot(ENVIRONMENT_ID).bot,
        homeChat: makeChat(ENVIRONMENT_ID, {
          environmentId: null,
          threadId: null,
          locationState: "preparing",
        }),
      },
    }));
    configureComponentMocks({ botList: { createBot } });
    const mounted = await mount(
      createElement(BotCreateScreen, {
        route: {
          key: "BotCreate",
          name: "BotCreate",
          params: { environmentId: String(ENVIRONMENT_ID) },
        },
      } as unknown as Parameters<typeof BotCreateScreen>[0]),
    );
    await changeInput(inputByLabel(mounted.host, "Bot name"), "Warm bot");
    const createButton = byText(mounted.host, "Create bot");
    await click(createButton);
    await click(createButton);
    await mounted.flush();
    expect(createBot).toHaveBeenCalledTimes(1);
    expect(mocks.dispatches.at(-1)).toEqual({
      type: "replace",
      name: "BotHome",
      params: { botId: String(BOT_ID), environmentId: String(ENVIRONMENT_ID) },
    });
  });

  it("submits brand:star-c from the pinned Chaos · Star-C preset without a time zone input", async () => {
    const createBot = vi.fn(async () => ({
      ok: true as const,
      value: {
        bot: workspaceSnapshot(ENVIRONMENT_ID).bot,
        homeChat: makeChat(ENVIRONMENT_ID),
      },
    }));
    configureComponentMocks({ botList: { createBot } });
    const mounted = await mount(
      createElement(BotCreateScreen, {
        route: {
          key: "BotCreate",
          name: "BotCreate",
          params: { environmentId: String(ENVIRONMENT_ID) },
        },
      } as unknown as Parameters<typeof BotCreateScreen>[0]),
    );

    expect(mounted.host.textContent).not.toContain("Pick a material, silhouette and glaze.");
    expect(byLabelPrefix(mounted.host, "Avatar")).toBeDefined();
    await click(byLabelPrefix(mounted.host, "Avatar"));
    expect(mounted.host.textContent).toContain("Mascot");
    expect(mounted.host.textContent).toContain("Pick a material, silhouette and glaze.");
    expect(byLabel(mounted.host, "Ceramic").getAttribute("aria-selected")).toBe("true");
    expect(byLabel(mounted.host, "Chaos · Star-C").getAttribute("aria-selected")).toBe("false");

    await click(byLabel(mounted.host, "Chaos · Star-C"));
    expect(byLabel(mounted.host, "Chaos · Star-C").getAttribute("aria-selected")).toBe("true");
    expect(byLabel(mounted.host, "Ceramic").getAttribute("aria-selected")).toBe("false");
    expect(mounted.host.textContent).toContain("Official Chaos brand mascot");
    expect(
      allInteractive(mounted.host).some(
        (element) => element.getAttribute("aria-label") === "Cloud Pebble",
      ),
    ).toBe(false);

    await click(byLabel(mounted.host, "Plush"));
    expect(byLabel(mounted.host, "Chaos · Star-C").getAttribute("aria-selected")).toBe("false");
    expect(byLabel(mounted.host, "Plush").getAttribute("aria-selected")).toBe("true");
    await click(byLabel(mounted.host, "Cloud Pebble"));
    expect(byLabel(mounted.host, "Cloud Pebble").getAttribute("aria-selected")).toBe("true");

    await click(byLabel(mounted.host, "Chaos · Star-C"));
    expect(byLabel(mounted.host, "Chaos · Star-C").getAttribute("aria-selected")).toBe("true");
    await click(byText(mounted.host, "Done"));
    expect(mounted.host.textContent).not.toContain("Pick a material, silhouette and glaze.");
    expect(mounted.host.textContent).toContain("Chaos · Star-C");

    await click(byLabelPrefix(mounted.host, "Avatar"));
    expect(byLabel(mounted.host, "Chaos · Star-C").getAttribute("aria-selected")).toBe("true");
    await click(byText(mounted.host, "Done"));

    await changeInput(inputByLabel(mounted.host, "Bot name"), "Star bot");
    expect(rowForText(mounted.host, "Watched projects")).toBeDefined();
    expect(mounted.host.textContent).not.toContain("Time zone");
    expect(inputByLabel(mounted.host, "Bot time zone")).toBeNull();

    await click(byText(mounted.host, "Create bot"));
    await mounted.flush();
    expect(createBot).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Star bot",
        mascot: "brand:star-c",
        timeZone: deviceTimeZone(),
      }),
    );
  });

  it("filters machine choices to Bot-capable servers and targets the selected machine", async () => {
    const createBot = vi.fn(async () => ({
      ok: true as const,
      value: {
        bot: workspaceSnapshot(ENVIRONMENT_ID).bot,
        homeChat: makeChat(ENVIRONMENT_ID),
      },
    }));
    const officialEnv = EnvironmentId.make("environment:official");
    const disabledEnv = EnvironmentId.make("environment:disabled-bots");
    configureComponentMocks({
      botList: { createBot },
      environments: [
        {
          environmentId: ENVIRONMENT_ID,
          environmentLabel: "Studio Mac",
          isEnabled: true,
          connectionState: "connected",
        },
        {
          environmentId: officialEnv,
          environmentLabel: "Official Server",
          isEnabled: true,
          connectionState: "connected",
        },
        {
          environmentId: OTHER_ENVIRONMENT_ID,
          environmentLabel: "Laptop",
          isEnabled: true,
          connectionState: "disconnected",
        },
        {
          environmentId: disabledEnv,
          environmentLabel: "Disabled Mac",
          isEnabled: false,
          connectionState: "connected",
        },
      ],
      serverConfigByEnvironment: {
        [String(ENVIRONMENT_ID)]: {
          providers: [],
          environment: { capabilities: { bots: true } },
        },
        [String(officialEnv)]: { providers: [], environment: { capabilities: {} } },
        [String(OTHER_ENVIRONMENT_ID)]: {
          providers: [],
          environment: { capabilities: { bots: true } },
        },
        [String(disabledEnv)]: {
          providers: [],
          environment: { capabilities: { bots: true } },
        },
      },
    });
    const mounted = await mount(
      createElement(BotCreateScreen, {
        route: {
          key: "BotCreate",
          name: "BotCreate",
          params: { environmentId: String(ENVIRONMENT_ID) },
        },
      } as unknown as Parameters<typeof BotCreateScreen>[0]),
    );

    expect(rowForText(mounted.host, "Host", { mustContain: "Studio Mac" })).toBeDefined();
    expect(mounted.host.textContent).toContain("Laptop");
    expect(mounted.host.textContent).not.toContain("Official Server");
    expect(mounted.host.textContent).not.toContain("Disabled Mac");
    expect(mocks.mobileBotsEnvironmentIds.at(-1)).toBe(ENVIRONMENT_ID);
    expect(mocks.botTemplatesEnvironmentIds.at(-1)).toBe(ENVIRONMENT_ID);

    await click(byText(mounted.host, "Laptop"));
    expect(rowForText(mounted.host, "Host", { mustContain: "Laptop" })).toBeDefined();
    expect(mocks.mobileBotsEnvironmentIds.at(-1)).toBe(OTHER_ENVIRONMENT_ID);
    expect(mocks.botTemplatesEnvironmentIds.at(-1)).toBe(OTHER_ENVIRONMENT_ID);

    await changeInput(inputByLabel(mounted.host, "Bot name"), "Remote bot");
    await click(byText(mounted.host, "Create bot"));
    await mounted.flush();
    expect(createBot).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Remote bot",
        defaultMachine: String(OTHER_ENVIRONMENT_ID),
      }),
    );
  });

  it("hides the machine row when only one Bot-capable environment exists", async () => {
    const createBot = vi.fn(async () => ({
      ok: true as const,
      value: {
        bot: workspaceSnapshot(ENVIRONMENT_ID).bot,
        homeChat: makeChat(ENVIRONMENT_ID),
      },
    }));
    const officialEnv = EnvironmentId.make("environment:official");
    configureComponentMocks({
      botList: { createBot },
      environments: [
        {
          environmentId: ENVIRONMENT_ID,
          environmentLabel: "Studio Mac",
          isEnabled: true,
          connectionState: "connected",
        },
        {
          environmentId: officialEnv,
          environmentLabel: "Official Server",
          isEnabled: true,
          connectionState: "connected",
        },
      ],
      serverConfigByEnvironment: {
        [String(ENVIRONMENT_ID)]: {
          providers: [],
          environment: { capabilities: { bots: true } },
        },
        [String(officialEnv)]: { providers: [], environment: { capabilities: {} } },
      },
    });
    const mounted = await mount(
      createElement(BotCreateScreen, {
        route: {
          key: "BotCreate",
          name: "BotCreate",
          params: { environmentId: String(ENVIRONMENT_ID) },
        },
      } as unknown as Parameters<typeof BotCreateScreen>[0]),
    );

    expect(rowForText(mounted.host, "Host", { mustContain: "Studio Mac" })).toBeDefined();
    expect(mounted.host.textContent).not.toContain("Official Server");
    expect(mocks.mobileBotsEnvironmentIds.at(-1)).toBe(ENVIRONMENT_ID);
    expect(mocks.botTemplatesEnvironmentIds.at(-1)).toBe(ENVIRONMENT_ID);

    await changeInput(inputByLabel(mounted.host, "Bot name"), "Local bot");
    await click(byText(mounted.host, "Create bot"));
    await mounted.flush();
    expect(createBot).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Local bot",
        defaultMachine: String(ENVIRONMENT_ID),
      }),
    );
  });

  it("keeps Back usable while create is pending and drops a late success after leaving", async () => {
    const pending = deferred<{
      readonly ok: true;
      readonly value: {
        readonly bot: ReturnType<typeof workspaceSnapshot>["bot"];
        readonly homeChat: ReturnType<typeof makeChat>;
      };
    }>();
    const createBot = vi.fn(() => pending.promise);
    configureComponentMocks({ botList: { createBot } });
    mocks.navigationRoutes = [
      { name: "Home" },
      { name: "BotCreate", params: { environmentId: String(ENVIRONMENT_ID) } },
    ];
    const mounted = await mount(
      createElement(BotCreateScreen, {
        route: {
          key: "BotCreate",
          name: "BotCreate",
          params: { environmentId: String(ENVIRONMENT_ID) },
        },
      } as unknown as Parameters<typeof BotCreateScreen>[0]),
    );
    await changeInput(inputByLabel(mounted.host, "Bot name"), "Stalled bot");
    await click(byText(mounted.host, "Create bot"));
    expect(createBot).toHaveBeenCalledTimes(1);
    expect(byText(mounted.host, "Creating bot…")).toBeDefined();
    expect(mocks.alertRequests).toHaveLength(0);

    await act(async () => {
      mocks.navigation?.goBack();
    });
    await flushMicrotasks();
    expect(mocks.navigationRoutes.map((route) => route.name)).toEqual(["Home", "BotCreate"]);
    const busyDialog = mocks.alertRequests.at(-1);
    expect(busyDialog?.title).toBe("Creating bot");
    expect(busyDialog?.message).toBe(
      "You can leave this screen and check the bot list for the new bot.",
    );
    expect(busyDialog?.buttons?.map((button) => button.text)).toEqual(["Stay", "Leave anyway"]);
    expect(busyDialog?.buttons?.[0]?.style).toBe("cancel");
    expect(busyDialog?.buttons?.[1]?.style).toBe("destructive");

    await act(async () => {
      mocks.navigation?.goBack();
    });
    await flushMicrotasks();
    const leave = mocks.alertRequests
      .at(-1)
      ?.buttons?.find((button) => button.text === "Leave anyway");
    await act(async () => {
      leave?.onPress?.();
    });
    await flushMicrotasks();
    expect(mocks.navigationRoutes.map((route) => route.name)).toEqual(["Home"]);
    expect(mocks.dispatches).toContainEqual({ type: "GO_BACK" });
    const dispatchCountAfterLeave = mocks.dispatches.length;

    await act(async () => {
      pending.resolve({
        ok: true,
        value: {
          bot: workspaceSnapshot(ENVIRONMENT_ID).bot,
          homeChat: makeChat(ENVIRONMENT_ID),
        },
      });
      await pending.promise;
    });
    await flushMicrotasks();
    expect(mocks.dispatches).toHaveLength(dispatchCountAfterLeave);
    expect(mocks.navigationRoutes.map((route) => route.name)).toEqual(["Home"]);
    expect(byText(mounted.host, "Create bot")).toBeDefined();
  });

  it("ignores Leave anyway from a busy dialog that outlived a successful replace", async () => {
    const pending = deferred<{
      readonly ok: true;
      readonly value: {
        readonly bot: ReturnType<typeof workspaceSnapshot>["bot"];
        readonly homeChat: ReturnType<typeof makeChat>;
      };
    }>();
    const createBot = vi.fn(() => pending.promise);
    configureComponentMocks({ botList: { createBot } });
    mocks.navigationRoutes = [
      { name: "Home" },
      { name: "BotCreate", params: { environmentId: String(ENVIRONMENT_ID) } },
    ];
    const mounted = await mount(
      createElement(BotCreateScreen, {
        route: {
          key: "BotCreate",
          name: "BotCreate",
          params: { environmentId: String(ENVIRONMENT_ID) },
        },
      } as unknown as Parameters<typeof BotCreateScreen>[0]),
    );
    await changeInput(inputByLabel(mounted.host, "Bot name"), "Racing bot");
    await click(byText(mounted.host, "Create bot"));
    await act(async () => {
      mocks.navigation?.goBack();
    });
    await flushMicrotasks();
    const leave = mocks.alertRequests
      .at(-1)
      ?.buttons?.find((button) => button.text === "Leave anyway");
    expect(leave).toBeDefined();

    await act(async () => {
      pending.resolve({
        ok: true,
        value: {
          bot: workspaceSnapshot(ENVIRONMENT_ID).bot,
          homeChat: makeChat(ENVIRONMENT_ID),
        },
      });
      await pending.promise;
    });
    await flushMicrotasks();
    expect(mocks.navigationRoutes).toEqual([
      { name: "Home" },
      {
        name: "Thread",
        params: { environmentId: String(ENVIRONMENT_ID), threadId: String(THREAD_ID) },
      },
    ]);
    const dispatchCountAfterReplace = mocks.dispatches.length;

    await act(async () => {
      leave?.onPress?.();
    });
    await flushMicrotasks();
    expect(mocks.dispatches).toHaveLength(dispatchCountAfterReplace);
    expect(mocks.navigationRoutes).toEqual([
      { name: "Home" },
      {
        name: "Thread",
        params: { environmentId: String(ENVIRONMENT_ID), threadId: String(THREAD_ID) },
      },
    ]);
  });

  it("lands on Bot Home with the created bot and preparing chat when the Home thread is not ready", async () => {
    const createBot = vi.fn(async () => ({
      ok: true as const,
      value: {
        bot: workspaceSnapshot(ENVIRONMENT_ID).bot,
        homeChat: makeChat(ENVIRONMENT_ID, {
          environmentId: null,
          threadId: null,
          locationState: "preparing",
        }),
      },
    }));
    configureComponentMocks({ botList: { createBot } });
    mocks.navigationRoutes = [
      { name: "Home" },
      { name: "BotCreate", params: { environmentId: String(ENVIRONMENT_ID) } },
    ];
    const mounted = await mount(
      createElement(BotCreateScreen, {
        route: {
          key: "BotCreate",
          name: "BotCreate",
          params: { environmentId: String(ENVIRONMENT_ID) },
        },
      } as unknown as Parameters<typeof BotCreateScreen>[0]),
    );
    await changeInput(inputByLabel(mounted.host, "Bot name"), "Slow chat bot");
    await click(byText(mounted.host, "Create bot"));
    await mounted.flush();
    expect(mocks.alertRequests).toHaveLength(0);
    expect(mocks.navigationRoutes).toEqual([
      { name: "Home" },
      {
        name: "BotHome",
        params: { botId: String(BOT_ID), environmentId: String(ENVIRONMENT_ID) },
      },
    ]);
  });

  it("never navigates from a late create success after the scope changes or the route loses focus", async () => {
    const pending = deferred<{
      readonly ok: true;
      readonly value: {
        readonly bot: ReturnType<typeof workspaceSnapshot>["bot"];
        readonly homeChat: ReturnType<typeof makeChat>;
      };
    }>();
    const createBot = vi.fn(() => pending.promise);
    configureComponentMocks({ botList: { createBot } });
    mocks.navigationRoutes = [
      { name: "Home" },
      { name: "BotCreate", params: { environmentId: String(ENVIRONMENT_ID) } },
    ];
    const mounted = await mount(
      createElement(BotCreateScreen, {
        route: {
          key: "BotCreate",
          name: "BotCreate",
          params: { environmentId: String(ENVIRONMENT_ID) },
        },
      } as unknown as Parameters<typeof BotCreateScreen>[0]),
    );
    await changeInput(inputByLabel(mounted.host, "Bot name"), "Scoped bot");
    await click(byText(mounted.host, "Create bot"));
    await mounted.rerender(
      createElement(BotCreateScreen, {
        route: {
          key: "BotCreate",
          name: "BotCreate",
          params: { environmentId: String(OTHER_ENVIRONMENT_ID) },
        },
      } as unknown as Parameters<typeof BotCreateScreen>[0]),
    );
    await act(async () => {
      pending.resolve({
        ok: true,
        value: {
          bot: workspaceSnapshot(ENVIRONMENT_ID).bot,
          homeChat: makeChat(ENVIRONMENT_ID),
        },
      });
      await pending.promise;
    });
    await mounted.flush();
    expect(mocks.dispatches).not.toContainEqual(expect.objectContaining({ name: "Thread" }));
    expect(mocks.navigationRoutes.map((route) => route.name)).toEqual(["Home", "BotCreate"]);
    expect(mounted.host.textContent).toContain(
      "The bot was created, but this screen changed before it could open. Find it in the bots list.",
    );

    const blurred = deferred<{
      readonly ok: true;
      readonly value: {
        readonly bot: ReturnType<typeof workspaceSnapshot>["bot"];
        readonly homeChat: ReturnType<typeof makeChat>;
      };
    }>();
    const blurredCreate = vi.fn(() => blurred.promise);
    configureComponentMocks({ botList: { createBot: blurredCreate } });
    mocks.navigationRoutes = [
      { name: "Home" },
      { name: "BotCreate", params: { environmentId: String(ENVIRONMENT_ID) } },
    ];
    const blurredMount = await mount(
      createElement(BotCreateScreen, {
        route: {
          key: "BotCreate",
          name: "BotCreate",
          params: { environmentId: String(ENVIRONMENT_ID) },
        },
      } as unknown as Parameters<typeof BotCreateScreen>[0]),
    );
    await changeInput(inputByLabel(blurredMount.host, "Bot name"), "Blurred bot");
    await click(byText(blurredMount.host, "Create bot"));
    mocks.navigationFocused = false;
    await act(async () => {
      blurred.resolve({
        ok: true,
        value: {
          bot: workspaceSnapshot(ENVIRONMENT_ID).bot,
          homeChat: makeChat(ENVIRONMENT_ID),
        },
      });
      await blurred.promise;
    });
    await blurredMount.flush();
    expect(mocks.dispatches).toHaveLength(0);
    expect(blurredMount.host.textContent).toContain(
      "The bot was created, but this screen changed before it could open. Find it in the bots list.",
    );
  });

  it("drops a late create success after unmount", async () => {
    const pending = deferred<{
      readonly ok: true;
      readonly value: {
        readonly bot: ReturnType<typeof workspaceSnapshot>["bot"];
        readonly homeChat: ReturnType<typeof makeChat>;
      };
    }>();
    const createBot = vi.fn(() => pending.promise);
    configureComponentMocks({ botList: { createBot } });
    const mounted = await mount(
      createElement(BotCreateScreen, {
        route: {
          key: "BotCreate",
          name: "BotCreate",
          params: { environmentId: String(ENVIRONMENT_ID) },
        },
      } as unknown as Parameters<typeof BotCreateScreen>[0]),
    );
    await changeInput(inputByLabel(mounted.host, "Bot name"), "Unmounted bot");
    await click(byText(mounted.host, "Create bot"));
    await mounted.unmount();
    await act(async () => {
      pending.resolve({
        ok: true,
        value: {
          bot: workspaceSnapshot(ENVIRONMENT_ID).bot,
          homeChat: makeChat(ENVIRONMENT_ID),
        },
      });
      await pending.promise;
    });
    await flushMicrotasks();
    expect(mocks.dispatches).toHaveLength(0);
    expect(mocks.alertRequests).toHaveLength(0);
  });

  it("distinguishes an unconfirmed offline create from a rejected create and retries after checking", async () => {
    const created = {
      ok: true as const,
      value: {
        bot: workspaceSnapshot(ENVIRONMENT_ID).bot,
        homeChat: makeChat(ENVIRONMENT_ID),
      },
    };
    const createBot = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false as const,
        error: {
          message: "The bot request failed.",
          disabled: false,
          conflict: null,
          cause: { _tag: "RpcClientError", cause: { _tag: "SocketError" } },
        },
      })
      .mockResolvedValueOnce(created);
    configureComponentMocks({ botList: { createBot } });
    mocks.navigationRoutes = [
      { name: "Home" },
      { name: "BotCreate", params: { environmentId: String(ENVIRONMENT_ID) } },
    ];
    const mounted = await mount(
      createElement(BotCreateScreen, {
        route: {
          key: "BotCreate",
          name: "BotCreate",
          params: { environmentId: String(ENVIRONMENT_ID) },
        },
      } as unknown as Parameters<typeof BotCreateScreen>[0]),
    );
    await changeInput(inputByLabel(mounted.host, "Bot name"), "Offline bot");
    await click(byText(mounted.host, "Create bot"));
    await mounted.flush();
    expect(createBot).toHaveBeenCalledTimes(1);
    expect(mounted.host.textContent).toContain(
      "Could not confirm whether the bot was created. Check the bots list before trying again; this draft reuses the same request.",
    );
    expect(isDisabledControl(byText(mounted.host, "Create bot"))).toBe(false);
    expect(mocks.dispatches).toHaveLength(0);

    await click(byText(mounted.host, "Create bot"));
    await mounted.flush();
    expect(createBot).toHaveBeenCalledTimes(2);
    expect(createBot.mock.calls[1]?.[0]).toEqual(createBot.mock.calls[0]?.[0]);
    expect(mocks.navigationRoutes.at(-1)).toEqual({
      name: "Thread",
      params: { environmentId: String(ENVIRONMENT_ID), threadId: String(THREAD_ID) },
    });
    expect(mocks.alertRequests).toHaveLength(0);

    await mounted.unmount();
    const rejectedCreate = vi.fn(async () => ({
      ok: false as const,
      error: {
        message: "That name is not allowed.",
        disabled: false,
        conflict: null,
        cause: { _tag: "BotValidationError" },
      },
    }));
    configureComponentMocks({ botList: { createBot: rejectedCreate } });
    mocks.navigationRoutes = [{ name: "Home" }];
    mocks.dispatches = [];
    const rejected = await mount(
      createElement(BotCreateScreen, {
        route: {
          key: "BotCreate",
          name: "BotCreate",
          params: { environmentId: String(ENVIRONMENT_ID) },
        },
      } as unknown as Parameters<typeof BotCreateScreen>[0]),
    );
    await changeInput(inputByLabel(rejected.host, "Bot name"), "Rejected bot");
    await click(byText(rejected.host, "Create bot"));
    await rejected.flush();
    expect(rejectedCreate).toHaveBeenCalledTimes(1);
    expect(rejected.host.textContent).toContain("That name is not allowed.");
    expect(rejected.host.textContent).not.toContain("Could not confirm");
    expect(isDisabledControl(byText(rejected.host, "Create bot"))).toBe(false);
    expect(mocks.dispatches).toHaveLength(0);
  });
});

describe("BotHomeScreen render behavior", () => {
  it("renders plain labels and branches approval waits into Approve/Reject", async () => {
    const approvalWait = {
      waitId: "wait-approval",
      botId: BOT_ID,
      kind: "approval",
      reason: "Approve deploy?",
      status: "active",
      version: 1,
      resolution: null,
      resolvedAt: null,
      decision: null,
    };
    const decisionWait = {
      waitId: "wait-decision",
      botId: BOT_ID,
      kind: "decision",
      reason: "Which rollout?",
      status: "active",
      version: 1,
      resolution: null,
      resolvedAt: null,
      decision: null,
    };
    const answerWait = vi.fn(async () => ({
      ok: true as const,
      value: {
        outcome: "applied",
        wait: { ...approvalWait, status: "resolved", version: 2 },
        deliveryActionId: null,
        deliveryDeferredReason: null,
      },
    }));
    configureComponentMocks({
      home: {
        answerWait,
        waits: [approvalWait, decisionWait],
        now: {
          needsYou: 2,
          working: 1,
          needs: [
            { key: "wait:wait-approval", kind: "approval", title: "Approve deploy?", chatId: null },
            { key: "wait:wait-decision", kind: "decision", title: "Which rollout?", chatId: null },
          ],
          passiveWaits: [],
        },
      },
    });
    const mounted = await mountBotHome();
    expect(mounted.host.textContent).toContain("Needs you");
    expect(mounted.host.textContent).toContain("Chats & group chats");
    expect(byLabel(mounted.host, "Bot settings")).toBeDefined();
    expect(byLabel(mounted.host, "Run on, Studio Mac")).toBeDefined();

    const approvalRow = rowForText(mounted.host, "Approve deploy?", { minButtons: 1 });
    expect(buttonsByText(approvalRow, "Review")).toHaveLength(1);
    expect(buttonsByText(approvalRow, "Approve")).toHaveLength(0);
    expect(buttonsByText(approvalRow, "Reject")).toHaveLength(0);
    await click(buttonsByText(approvalRow, "Review")[0]);
    const expandedApprovalRow = rowForText(mounted.host, "Approve deploy?", { minButtons: 3 });
    expect(buttonsByText(expandedApprovalRow, "Approve")).toHaveLength(1);
    expect(buttonsByText(expandedApprovalRow, "Reject")).toHaveLength(1);
    expect(buttonsByText(expandedApprovalRow, "Answer")).toHaveLength(0);
    expect(expandedApprovalRow.querySelector("input")).toBeNull();

    const decisionRow = rowForText(mounted.host, "Which rollout?", { minButtons: 1 });
    expect(buttonsByText(decisionRow, "Answer")).toHaveLength(1);
    expect(buttonsByText(decisionRow, "Approve")).toHaveLength(0);
    expect(buttonsByText(decisionRow, "Reject")).toHaveLength(0);

    await click(buttonsByText(expandedApprovalRow, "Approve")[0]);
    expect(answerWait).toHaveBeenCalledWith({
      waitId: "wait-approval",
      decision: { kind: "approve" },
      expectedVersion: 1,
    });

    await click(buttonsByText(decisionRow, "Answer")[0]);
    const expandedDecisionRow = rowForText(mounted.host, "Which rollout?", { minButtons: 3 });
    const answerInput = inputByLabelPrefix(expandedDecisionRow, "Answer ");
    expect(answerInput).not.toBeNull();
    await changeInput(answerInput, "Ship v2");
    await click(buttonsByText(expandedDecisionRow, "Send answer")[0]);
    expect(answerWait).toHaveBeenLastCalledWith({
      waitId: "wait-decision",
      decision: { kind: "answer", text: "Ship v2" },
      expectedVersion: 1,
    });
  });

  it("resolves recovery sentinels, confirms or cancels switches, and moves with worker warning", async () => {
    const reconfirmCoordinator = vi.fn(async () => null);
    const cancelSwitch = vi.fn(async () => null);
    const moveBot = vi.fn(async () => null);
    const setBotStatus = vi.fn(async () => null);
    configureComponentMocks({
      home: {
        reconfirmCoordinator,
        cancelSwitch,
        moveBot,
        setBotStatus,
        coordinatorStatus: coordinatorState({
          activeMachineId: "restore-pending",
          activeEpoch: 2,
          status: "recovering",
          pendingSwitchId: "switch-1",
        }),
      },
    });
    const recovering = await mountBotHome();
    expect(recovering.host.textContent).toContain("Studio Mac");
    expect(recovering.host.textContent).toContain(
      "Confirm this bot on Studio Mac before replies resume.",
    );
    expect(buttonsByText(recovering.host, "Preflight")).toHaveLength(0);
    expect(buttonsByText(recovering.host, "Initiate switch")).toHaveLength(0);
    expect(buttonsByText(recovering.host, "Commit switch")).toHaveLength(0);
    await click(byText(recovering.host, "Confirm on Studio Mac"));
    expect(reconfirmCoordinator).toHaveBeenCalledWith(String(ENVIRONMENT_ID));
    await click(byLabel(recovering.host, "More actions"));
    await click(byText(recovering.host, "Pause"));
    expect(setBotStatus).toHaveBeenCalledWith("paused");

    configureComponentMocks({
      home: {
        cancelSwitch,
        setBotStatus,
        bot: {
          ...botHomeFixture().bot,
          status: "paused",
        },
        coordinatorStatus: coordinatorState({
          activeMachineId: String(ENVIRONMENT_ID),
          activeEpoch: 1,
          status: "paused_switching",
          pendingSwitchId: "switch-1",
        }),
      },
    });
    const paused = await mountBotHome();
    expect(paused.host.textContent).toContain(
      "A machine move is paused. Cancel it to keep using this bot.",
    );
    await click(byText(paused.host, "Cancel switch"));
    expect(cancelSwitch).toHaveBeenCalledWith("switch-1");
    await click(byLabel(paused.host, "More actions"));
    await click(byText(paused.host, "Resume"));
    expect(setBotStatus).toHaveBeenCalledWith("active");

    configureComponentMocks({
      home: {
        moveBot,
        workers: [
          {
            botId: BOT_ID,
            environmentId: ENVIRONMENT_ID,
            threadId: THREAD_ID,
            controlState: "bot_managed",
            controlVersion: 1,
            status: "running",
            latestRunId: "run-1",
          },
        ],
        coordinatorStatus: coordinatorState({
          activeMachineId: String(ENVIRONMENT_ID),
          activeEpoch: 1,
          status: "active",
        }),
      },
    });
    const active = await mountBotHome();
    expect(active.host.textContent).not.toContain(
      "1 active workers may be interrupted when you move this bot.",
    );
    await click(byLabel(active.host, "Run on, Studio Mac"));
    expect(active.host.textContent).toContain(
      "1 active workers may be interrupted when you move this bot.",
    );
    await click(byLabel(active.host, "Laptop"));
    expect(moveBot).not.toHaveBeenCalled();
    expect(mocks.confirmRequests).toHaveLength(1);
    expect(mocks.confirmRequests[0]?.title).toBe("Move this bot?");
    expect(mocks.confirmRequests[0]?.message).toContain("active workers may be interrupted");
    await act(async () => {
      mocks.confirmRequests[0]?.onConfirm();
    });
    await flushMicrotasks();
    expect(moveBot).toHaveBeenCalledWith({
      targetEnvironmentId: String(OTHER_ENVIRONMENT_ID),
      expectedEpoch: 1,
    });
  });

  it("opens backup, verify, import and restore flows on demand and verifies the exact restore path before confirmation", async () => {
    const restoreBackup = vi.fn(async () => ({
      ok: true as const,
      value: {
        restored: true,
        backupId: "backup-1",
        schemaVersion: 12,
        blobCount: 2,
        frozenOutboxCount: 1,
        rollbackBackupDir: "/backups/rollback",
        requiresCoordinatorReconfirm: true,
      },
    }));
    const createBackup = vi.fn(async () => ({ ok: true as const, value: manifestView() }));
    const verifyBackup = vi.fn(async () => ({
      ok: true as const,
      value: verificationView(),
    }));
    const planImport = vi.fn(async () => ({ ok: true as const, value: importPlanView() }));
    const applyImport = vi.fn(async () => ({
      ok: true as const,
      value: importApplyResultView(),
    }));
    configureComponentMocks({
      home: {
        restoreBackup,
        createBackup,
        verifyBackup,
        planImport,
        applyImport,
        importPlan: importPlanView(),
      },
    });
    const mounted = await mountBotSection("backup");
    const maintenanceCard = mounted.host;
    expect(mounted.host.textContent).toContain(
      "Folder paths below are on Studio Mac, not on this phone.",
    );
    expect(maintenanceCard.textContent).toContain("Runs on Studio Mac.");
    for (const header of [
      "Create a backup",
      "Verify a backup",
      "Import from another bot",
      "Restore backup (maintenance mode)",
    ]) {
      expect(byLabelPrefix(maintenanceCard, header)).toBeDefined();
    }
    expect(inputByLabel(maintenanceCard, "Backup output directory")).toBeNull();
    expect(inputByLabel(maintenanceCard, "Backup directory to verify")).toBeNull();
    expect(inputByLabel(maintenanceCard, "Bot directory to import")).toBeNull();
    expect(inputByLabel(maintenanceCard, "Backup directory to restore")).toBeNull();

    await click(byLabelPrefix(maintenanceCard, "Create a backup"));
    expect(inputByLabel(maintenanceCard, "Backup output directory")).not.toBeNull();
    expect(isDisabledControl(byText(maintenanceCard, "Create backup"))).toBe(true);
    await changeInput(inputByLabel(maintenanceCard, "Backup output directory"), "/backups/one");
    await click(byText(maintenanceCard, "Create backup"));
    expect(createBackup).toHaveBeenCalledWith("/backups/one");
    expect(maintenanceCard.textContent).toContain(
      "Wrote backup dddddddddddd · 2 blobs · 4126 bytes.",
    );

    await click(byLabelPrefix(maintenanceCard, "Verify a backup"));
    expect(inputByLabel(maintenanceCard, "Backup output directory")).toBeNull();
    expect(isDisabledControl(byText(maintenanceCard, "Verify backup"))).toBe(true);
    await changeInput(inputByLabel(maintenanceCard, "Backup directory to verify"), "/backups/one");
    await click(byText(maintenanceCard, "Verify backup"));
    expect(verifyBackup).toHaveBeenCalledWith("/backups/one");
    expect(maintenanceCard.textContent).toContain("Verified dddddddddddd · 2 blobs · schema v12.");

    await click(byLabelPrefix(maintenanceCard, "Import from another bot"));
    const importInput = inputByLabel(maintenanceCard, "Bot directory to import");
    expect(isDisabledControl(byText(maintenanceCard, "Preview import plan"))).toBe(true);
    await changeInput(importInput, "/bots/beta");
    await click(byText(maintenanceCard, "Preview import plan"));
    expect(planImport).toHaveBeenCalledWith({ sourceDir: "/bots/beta" });
    expect(isDisabledControl(byText(maintenanceCard, "Apply import"))).toBe(true);
    expect(maintenanceCard.textContent).toContain("Read the import plan; nothing was written.");
    expect(maintenanceCard.textContent).toContain("1 of 1 selected");
    expect(byLabel(maintenanceCard, "SOUL")).toBeDefined();
    await changeInput(importInput, "/bots/alpha");
    expect(isDisabledControl(byText(maintenanceCard, "Apply import"))).toBe(false);
    const importItem = byLabel(maintenanceCard, "SOUL");
    await click(importItem);
    expect(isDisabledControl(byText(maintenanceCard, "Apply import"))).toBe(true);
    await click(importItem);
    expect(isDisabledControl(byText(maintenanceCard, "Apply import"))).toBe(false);
    await click(byText(maintenanceCard, "Apply import"));
    expect(mocks.confirmRequests.at(-1)?.title).toBe("Apply this import?");
    expect(mocks.confirmRequests.at(-1)?.message).toContain("/bots/alpha");
    await act(async () => {
      mocks.confirmRequests.at(-1)?.onConfirm();
    });
    await flushMicrotasks();
    expect(applyImport).toHaveBeenCalledWith({
      sourceDir: "/bots/alpha",
      selectedIds: ["soul"],
    });
    expect(maintenanceCard.textContent).toContain("Imported 1 · updated 0 · skipped 0.");

    const confirmCountBeforeRestore = mocks.confirmRequests.length;
    await click(byLabelPrefix(maintenanceCard, "Restore backup (maintenance mode)"));
    expect(maintenanceCard.textContent).toContain(
      "Pauses background ticks, saves a rollback copy, and freezes restored pending outbound actions for review before anything sends again.",
    );
    expect(maintenanceCard.textContent).toContain("Verify this exact folder before restoring it.");
    const restoreInput = inputByLabel(maintenanceCard, "Backup directory to restore");
    expect(isDisabledControl(byText(maintenanceCard, "Restore backup"))).toBe(true);
    expect(isDisabledControl(byText(maintenanceCard, "Verify backup folder"))).toBe(true);
    await changeInput(restoreInput, "/backups/one");
    expect(isDisabledControl(byText(maintenanceCard, "Restore backup"))).toBe(false);
    await click(byText(maintenanceCard, "Restore backup"));
    expect(verifyBackup).toHaveBeenLastCalledWith("/backups/one");
    expect(restoreBackup).not.toHaveBeenCalled();
    expect(mocks.confirmRequests.at(-1)?.title).toBe("Restore backup from this folder?");
    expect(mocks.confirmRequests.at(-1)?.message).toContain("/backups/one");
    expect(mocks.confirmRequests.at(-1)?.message).toContain(
      "This cannot be undone without the rollback copy.",
    );
    expect(mocks.confirmRequests.at(-1)?.destructive).toBe(true);
    expect(mocks.confirmRequests.at(-1)?.confirmText).toBe("Restore backup");
    expect(maintenanceCard.textContent).toContain("Verified backup");
    expect(maintenanceCard.textContent).toContain(
      "/backups/one · dddddddddddd · 2 blobs · schema v12",
    );
    await act(async () => {
      mocks.confirmRequests.at(-1)?.onConfirm();
    });
    await flushMicrotasks();
    expect(restoreBackup).toHaveBeenCalledWith("/backups/one", true);
    expect(maintenanceCard.textContent).toContain("Restored from /backups/one.");
    expect(maintenanceCard.textContent).toContain("1 frozen outbound actions wait for review.");
    expect(maintenanceCard.textContent).toContain("Rollback copy saved at /backups/rollback.");

    await changeInput(restoreInput, "/backups/two");
    expect(maintenanceCard.textContent).toContain("Verify this exact folder before restoring it.");
    expect(maintenanceCard.textContent).not.toContain("Verified backup");
    await click(byText(maintenanceCard, "Verify backup folder"));
    expect(verifyBackup).toHaveBeenLastCalledWith("/backups/two");
    expect(maintenanceCard.textContent).toContain("Backup verified for /backups/two.");
    expect(maintenanceCard.textContent).toContain("Verified backup");
    expect(maintenanceCard.textContent).toContain(
      "/backups/two · dddddddddddd · 2 blobs · schema v12",
    );
    await changeInput(restoreInput, "/backups/one");
    expect(maintenanceCard.textContent).toContain("Verify this exact folder before restoring it.");
    expect(maintenanceCard.textContent).not.toContain("Verified backup");
    await click(byText(maintenanceCard, "Restore backup"));
    expect(verifyBackup).toHaveBeenLastCalledWith("/backups/one");
    expect(mocks.confirmRequests).toHaveLength(confirmCountBeforeRestore + 2);
    expect(mocks.confirmRequests.at(-1)?.message).toContain("/backups/one");
    await act(async () => {
      mocks.confirmRequests.at(-1)?.onConfirm();
    });
    await flushMicrotasks();
    expect(restoreBackup).toHaveBeenLastCalledWith("/backups/one", true);
  });

  it("starts and dismisses suggestions with Open chat and safe external links", async () => {
    const acceptSuggestion = vi.fn(async () => ({
      ok: true as const,
      startedThreadId: THREAD_ID,
      startedRunId: RunId.make("run-1"),
    }));
    const dismissSuggestion = vi.fn(async () => null);
    configureComponentMocks({
      home: {
        acceptSuggestion,
        dismissSuggestion,
        suggestions: [suggestionView()],
        homeChat: makeChat(ENVIRONMENT_ID),
      },
    });
    const mounted = await mountBotHome();
    expect(mounted.host.textContent).toContain("Suggestions");
    expect(mounted.host.textContent).toContain("Inspect failing build");
    expect(mounted.host.textContent).toContain("The last CI run failed");
    expect(mounted.host.textContent).toContain("Want me to check the log?");

    const startButton = byText(mounted.host, "Start");
    const dismissButton = byText(mounted.host, "Dismiss");
    expect(startButton.querySelector('[data-class*="min-h-14"]')).not.toBeNull();
    expect(dismissButton.querySelector('[data-class*="min-h-14"]')).not.toBeNull();

    const link = byText(mounted.host, "Open example.com");
    await click(link);
    expect((globalThis as { __openedUrls?: string[] }).__openedUrls).toEqual([
      "https://www.example.com/docs",
    ]);

    await click(startButton);
    expect(acceptSuggestion).toHaveBeenCalledWith("s1");
    expect(mounted.host.textContent).toContain('Started "Inspect failing build"');
    const openChat = byLabel(mounted.host, "Open chat");
    expect(openChat.querySelector('[data-class*="min-h-14"]')).not.toBeNull();
    await click(openChat);
    expect(mocks.threadOpens).toEqual([
      { environmentId: String(ENVIRONMENT_ID), threadId: String(THREAD_ID) },
    ]);

    await click(byText(mounted.host, "Dismiss"));
    expect(dismissSuggestion).toHaveBeenCalledWith("s1");
  });

  it("keeps proactive schedules on demand, gates Save on dirty state, previews UTC, confirms undo and keeps weekly day selected", async () => {
    const saveProactive = vi.fn(async () => ({
      ok: true as const,
      value: proactiveSettings(ENVIRONMENT_ID, { lastTidyRevisionId: 7 }),
    }));
    const runProactiveNow = vi.fn(async () => ({
      ok: true as const,
      value: { run: { trigger: "look-around", context: {} } },
    }));
    const undoLastTidy = vi.fn(async () => ({
      ok: true as const,
      value: {
        botId: BOT_ID,
        path: "MEMORY.md",
        revision: 7,
        content: "restored",
        revertedFromRevision: 8,
        createdAt: SNAPSHOT_TIMESTAMP,
        replayed: false,
      },
    }));
    configureComponentMocks({
      home: {
        saveProactive,
        runProactiveNow,
        undoLastTidy,
        proactive: proactiveSettings(ENVIRONMENT_ID, { lastTidyRevisionId: 7 }),
        lastTidyRevisionId: 7,
      },
    });
    const mounted = await mountBotSection("automations");
    const proactiveCard = cardForText(mounted.host, "Look Around & Memory Upkeep");
    expect(proactiveCard.textContent).toContain("Look Around");
    expect(proactiveCard.textContent).toContain("Memory Upkeep");
    expect(proactiveCard.textContent).toContain("Every day at 9:00 AM UTC");
    expect(proactiveCard.textContent).toContain("Every day at 3:00 AM UTC");
    expect(buttonsByText(proactiveCard, "Event")).toHaveLength(0);
    expect(buttonsByText(proactiveCard, "Once")).toHaveLength(0);
    const saveButtons = () =>
      allInteractive(proactiveCard).filter(
        (element) => element.getAttribute("aria-label") === "Save settings",
      );
    expect(saveButtons()).toHaveLength(1);
    expect(isDisabledControl(saveButtons()[0]!)).toBe(true);
    const focusInput = inputByLabel(proactiveCard, "Look Around focus");
    expect(focusInput).not.toBeNull();

    await click(byText(proactiveCard, "Look now"));
    expect(runProactiveNow).toHaveBeenCalledWith("look_around");
    await click(byText(proactiveCard, "Tidy now"));
    expect(runProactiveNow).toHaveBeenCalledWith("tidy_up");

    await changeInput(focusInput, " Docs ");
    expect(isDisabledControl(saveButtons()[0]!)).toBe(false);
    await click(saveButtons()[0]!);
    expect(saveProactive).toHaveBeenCalledWith({
      lookAround: { enabled: true, schedule: "0 9 * * *", focus: "Docs" },
    });
    expect(mounted.host.textContent).toContain("Look Around saved.");

    await changeInput(focusInput, "PRs and reviews");
    expect(isDisabledControl(saveButtons()[0]!)).toBe(true);
    const tidySwitch = byLabel(proactiveCard, "Memory Upkeep");
    expect(tidySwitch.getAttribute("role")).toBe("switch");
    await click(tidySwitch);
    expect(proactiveCard.textContent).not.toContain("Tidy now");
    expect(isDisabledControl(saveButtons()[0]!)).toBe(false);
    await click(saveButtons()[0]!);
    expect(saveProactive).toHaveBeenLastCalledWith({
      tidyUp: { enabled: false, schedule: "0 3 * * *" },
    });
    expect(mounted.host.textContent).toContain("Memory Upkeep saved.");

    await click(byText(proactiveCard, "Undo last tidy"));
    expect(mocks.confirmRequests.at(-1)?.title).toBe("Undo last tidy?");
    await act(async () => {
      mocks.confirmRequests.at(-1)?.onConfirm();
    });
    await flushMicrotasks();
    expect(undoLastTidy).toHaveBeenCalled();

    await click(byLabelPrefix(proactiveCard, "Frequency"));
    const frequencySheet = mounted.host.querySelector<HTMLElement>(
      '[aria-label="Choose frequency"]',
    );
    expect(frequencySheet).not.toBeNull();
    await click(byLabel(frequencySheet!, "Weekly"));
    await click(byLabelPrefix(proactiveCard, "Time"));
    const timeSheet = mounted.host.querySelector<HTMLElement>('[aria-label="Choose time"]');
    expect(timeSheet).not.toBeNull();
    expect(isDisabledControl(byLabel(timeSheet!, "Mon"))).toBe(true);
    await click(byLabel(timeSheet!, "Tue"));
    expect(isDisabledControl(byLabel(timeSheet!, "Mon"))).toBe(false);
    await click(byLabel(timeSheet!, "Mon"));
    expect(isDisabledControl(byLabel(timeSheet!, "Tue"))).toBe(true);
    expect(byLabel(timeSheet!, "Mon").getAttribute("aria-checked")).toBe("false");
    expect(byLabel(timeSheet!, "Tue").getAttribute("aria-checked")).toBe("true");
  });

  it("walks through BotFather, keeps Telegram secrets write-only and preserves legacy Lark setup", async () => {
    let attempts = 0;
    const connectConnector = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) {
        return {
          ok: false as const,
          error: { message: "Bad token", disabled: false, conflict: null },
        };
      }
      return { ok: true as const, value: { account: null } };
    });
    const disconnectConnector = vi.fn(async () => null);
    configureComponentMocks({
      home: {
        connectConnector,
        disconnectConnector,
        connectorAccounts: [
          {
            accountId: "telegram-1",
            botId: BOT_ID,
            platform: "telegram",
            externalAccountId: "tg-42",
            displayName: "Release bot",
            status: "paired",
            updatedAt: SNAPSHOT_TIMESTAMP,
          },
          {
            accountId: "lark-1",
            botId: BOT_ID,
            platform: "lark",
            externalAccountId: "lark-42",
            displayName: "  ",
            status: "revoked",
            updatedAt: SNAPSHOT_TIMESTAMP,
          },
        ],
      },
      preparedConnection: { _tag: "Some", value: { httpBaseUrl: "https://host.test" } },
    });
    const mounted = await mountBotSection("connectors");
    expect(mounted.host.textContent).not.toContain("GitHub PR Watch");
    expect(mounted.host.textContent).toContain("Add app");
    expect(mounted.host.textContent).toContain("Connected");
    expect(mounted.host.textContent).toContain("Release bot");
    expect(mounted.host.textContent).toContain("Telegram · Connected");
    expect(mounted.host.textContent).not.toContain("lark-42");
    expect(mounted.host.textContent).not.toContain("QR");

    const pairedRow = rowForText(mounted.host, "Release bot", {
      mustContain: "Telegram · Connected",
    });
    expect(buttonsByText(pairedRow, "Disconnect")).toHaveLength(1);
    const accountMenu = byLabel(mounted.host, "More actions for Release bot");
    expect(accountMenu.getAttribute("data-class")).toContain("min-h-11");
    expect(accountMenu.getAttribute("data-class")).toContain("min-w-11");

    await click(buttonsByText(pairedRow, "Disconnect")[0]);
    expect(mocks.confirmRequests.at(-1)?.title).toBe("Disconnect Release bot?");
    await act(async () => {
      mocks.confirmRequests.at(-1)?.onConfirm();
    });
    await flushMicrotasks();
    expect(disconnectConnector).toHaveBeenCalledWith({
      platform: "telegram",
      accountId: "telegram-1",
    });

    await click(byLabel(mounted.host, "Add app"));
    await click(byLabelPrefix(mounted.host, "Telegram"));
    expect(mounted.host.querySelector('[data-testid="bot-telegram-walkthrough"]')).not.toBeNull();
    expect(mounted.host.textContent).toContain("@BotFather");
    expect(inputByLabel(mounted.host, "Telegram bot token")).toBeNull();

    await click(byText(mounted.host, "I have the token"));
    expect(mounted.host.textContent).toContain("Paste the token from @BotFather");
    const tokenInput = inputByLabel(mounted.host, "Telegram bot token");
    expect(tokenInput?.type).toBe("password");
    expect(isDisabledControl(byText(mounted.host, "Connect"))).toBe(true);
    expect(
      Number.parseFloat((byText(mounted.host, "Connect") as HTMLElement).style.minHeight),
    ).toBeGreaterThanOrEqual(44);
    await changeInput(inputByLabel(mounted.host, "Connector account ID"), "acct-1");
    await changeInput(tokenInput, "123:abc");
    await click(byText(mounted.host, "Connect"));
    expect(connectConnector).toHaveBeenCalledWith(
      expect.objectContaining({
        botId: String(BOT_ID),
        platform: "telegram",
        accountId: "acct-1",
        credentials: { botToken: "123:abc" },
      }),
    );
    expect(mounted.host.textContent).toContain("Bad token");
    expect(inputByLabel(mounted.host, "Telegram bot token")?.value).toBe("123:abc");

    await click(byText(mounted.host, "Connect"));
    await flushMicrotasks();
    expect(mounted.host.textContent).toContain("Pair your Telegram account");
    expect(mounted.host.textContent).toContain("Without a pairing code or allowed sender IDs");
    expect(inputByLabel(mounted.host, "Telegram bot token")).toBeNull();
    expect(inputByLabel(mounted.host, "Connector account ID")).toBeNull();
    expect(mounted.host.textContent).not.toContain("123:abc");
    await click(byText(mounted.host, "Done"));
    expect(mounted.host.querySelector('[data-testid="bot-telegram-connect"]')).toBeNull();
    expect(byLabel(mounted.host, "Add app")).toBeDefined();

    await click(byLabel(mounted.host, "Add app"));
    await click(byLabelPrefix(mounted.host, "Lark"));
    expect(mounted.host.querySelector('[data-testid="bot-lark-qr-setup"]')).not.toBeNull();
    expect(inputByLabel(mounted.host, "Lark App ID")).toBeNull();
    await click(byText(mounted.host, "Set up manually"));
    const manual = () => {
      const node = mounted.host.querySelector<HTMLElement>('[data-testid="bot-lark-manual-setup"]');
      expect(node).not.toBeNull();
      return node!;
    };
    await click(byLabel(manual(), "Webhook (legacy)"));
    expect(inputByLabel(manual(), "Lark App ID")?.type).toBe("text");
    expect(inputByLabel(manual(), "Lark App secret")?.type).toBe("password");
    expect(inputByLabel(manual(), "Lark verification token")?.type).toBe("password");
    expect(inputByLabel(manual(), "Lark App ID")?.placeholder).toBe("App ID (required)");
    expect(inputByLabel(manual(), "Lark App secret")?.placeholder).toBe("App secret (required)");
    expect(inputByLabel(manual(), "Lark verification token")?.placeholder).toBe(
      "Verification token (required)",
    );
    expect(inputByLabel(manual(), "Connector display name")).toBeNull();
    expect(inputByLabel(manual(), "Lark signing secret")).toBeNull();
    expect(manual().textContent).not.toContain("Lark webhook URL");

    await click(byLabel(manual(), "Advanced"));
    expect(inputByLabel(manual(), "Connector display name")).not.toBeNull();
    expect(inputByLabel(manual(), "Pairing code")).not.toBeNull();
    expect(inputByLabel(manual(), "Allowed sender IDs")).not.toBeNull();
    expect(inputByLabel(manual(), "Lark signing secret")?.type).toBe("password");

    await changeInput(inputByLabel(manual(), "Connector account ID"), "main lark/bot");
    expect(manual().textContent).toContain(
      "https://host.test/bot-connectors/lark/webhook/main%20lark%2Fbot",
    );
    await click(byLabel(manual(), "Copy webhook URL"));
    expect(mocks.clipboardWrites).toContain(
      "https://host.test/bot-connectors/lark/webhook/main%20lark%2Fbot",
    );
    expect(byLabel(manual(), "Copied")).toBeDefined();
    expect(manual().textContent).toContain("Copied");

    const beforeValidation = connectConnector.mock.calls.length;
    await click(byText(manual(), "Connect"));
    expect(manual().textContent).toContain("Enter the Lark app ID.");
    expect(manual().textContent).toContain("Enter the Lark app secret.");
    expect(manual().textContent).toContain("Enter the Lark verification token.");
    expect(connectConnector).toHaveBeenCalledTimes(beforeValidation);
  });

  it("wires the mobile app catalog to environment-scoped native MCP prefill and pairing codes", async () => {
    const connectConnector = vi.fn(async () => ({
      ok: true as const,
      value: { account: null },
    }));
    configureComponentMocks({ home: { connectConnector } });
    const mounted = await mountBotSection("connectors");
    expect(mocks.catalogOptions).toMatchObject({
      scope: { kind: "environment", label: "Studio Mac" },
      environmentIds: [ENVIRONMENT_ID],
    });
    await click(byLabel(mounted.host, "Add app"));
    expect(mounted.host.querySelector('[data-testid="bot-app-catalog"]')).not.toBeNull();
    expect(mounted.host.textContent).toContain(
      "Environment scope: every agent in Studio Mac gets this server.",
    );
    expect(mounted.host.textContent).toContain("shared by server name and address");
    expect(byLabelPrefix(mounted.host, "GitHub")).toBeDefined();
    expect(byLabelPrefix(mounted.host, "Vercel")).toBeDefined();
    expect(byLabelPrefix(mounted.host, "Custom URL")).toBeDefined();
    expect(byLabelPrefix(mounted.host, "Slack Socket Mode")).toBeDefined();
    expect(byLabelPrefix(mounted.host, "Discord Gateway")).toBeDefined();
    expect(mounted.host.textContent).not.toContain("PR watch");

    await changeInput(inputByLabel(mounted.host, "Search apps"), "sentry");
    expect(byLabelPrefix(mounted.host, "Sentry")).toBeDefined();
    expect(
      allInteractive(mounted.host).some((element) =>
        element.getAttribute("aria-label")?.startsWith("Datadog"),
      ),
    ).toBe(false);
    expect(
      allInteractive(mounted.host).some((element) =>
        element.getAttribute("aria-label")?.startsWith("Telegram"),
      ),
    ).toBe(false);
    expect(
      allInteractive(mounted.host).some((element) =>
        element.getAttribute("aria-label")?.startsWith("Custom URL"),
      ),
    ).toBe(false);
    await changeInput(inputByLabel(mounted.host, "Search apps"), "");
    await click(byLabel(mounted.host, "Chat connectors"));
    expect(byLabelPrefix(mounted.host, "Telegram")).toBeDefined();
    expect(
      allInteractive(mounted.host).some((element) =>
        element.getAttribute("aria-label")?.startsWith("Sentry"),
      ),
    ).toBe(false);
    await click(byLabel(mounted.host, "All"));

    await click(byLabelPrefix(mounted.host, "Datadog"));
    expect(mounted.host.textContent).toContain("Datadog site");
    expect(mounted.host.textContent).toContain("https://mcp.datadoghq.com/v1/mcp");
    await click(byLabel(mounted.host, "EU1 · Europe"));
    expect(mounted.host.textContent).toContain("https://mcp.datadoghq.eu/v1/mcp");
    await click(byText(mounted.host, "Continue"));
    expect(mocks.catalogPrefills.at(-1)).toMatchObject({
      entry: { id: "datadog" },
      variables: { site: "datadoghq.eu" },
    });
    await click(byLabel(mounted.host, "Add app"));
    await click(byLabelPrefix(mounted.host, "Linear"));
    expect(mocks.catalogPrefills.at(-1)).toMatchObject({
      entry: { id: "linear" },
      variables: {},
    });
    await click(byLabel(mounted.host, "Add app"));
    await click(byLabelPrefix(mounted.host, "Custom URL"));
    expect(mocks.customUrlOpens).toBe(1);

    await click(byLabel(mounted.host, "Add app"));
    await click(byLabelPrefix(mounted.host, "Telegram"));
    expect(mounted.host.textContent).toContain("Create your Telegram bot");
    await click(byText(mounted.host, "I have the token"));
    await changeInput(inputByLabel(mounted.host, "Connector account ID"), "tg-1");
    await changeInput(inputByLabel(mounted.host, "Telegram bot token"), "123:secret");
    await click(byLabel(mounted.host, "Advanced"));
    await changeInput(inputByLabel(mounted.host, "Pairing code"), "PAIR-77");
    await changeInput(inputByLabel(mounted.host, "Allowed sender IDs"), "42, 99");
    await click(byText(mounted.host, "Connect"));
    await flushMicrotasks();
    expect(connectConnector).toHaveBeenCalledWith(
      expect.objectContaining({
        platform: "telegram",
        accountId: "tg-1",
        pairingCode: "PAIR-77",
        allowedSenderIds: ["42", "99"],
        credentials: { botToken: "123:secret" },
      }),
    );
    expect(mounted.host.textContent).toContain("Pair your Telegram account");
    expect(mounted.host.textContent).toContain("PAIR-77");
    expect(mounted.host.textContent).toContain("42, 99");
    expect(mounted.host.textContent).toContain("first Telegram account");
    expect(mounted.host.textContent).not.toContain("123:secret");
  });

  it("offers Home authority re-bind with the structured recorded Home id", async () => {
    const rebindHomeAuthority = vi.fn(async () => ({
      ok: true as const,
      value: {
        botId: BOT_ID,
        previousHomeMachineId: "machine-old",
        homeMachineId: String(OTHER_ENVIRONMENT_ID),
        reboundPreparations: 1,
      },
    }));
    const mismatch =
      "Bot bot-1 is homed on machine-old; bot.homeFile.write may only rewrite its Home on machine-old.";
    configureComponentMocks({
      home: {
        rebindHomeAuthority,
        error: mismatch,
        coordinatorStatus: coordinatorState({ recordedHomeMachineId: "machine-recorded" }),
      },
    });
    const mounted = await mountBotSection("advanced");
    const authorityCard = cardForText(mounted.host, "Home authority");
    expect(mounted.host.textContent).toContain(mismatch);
    expect(authorityCard.textContent).not.toContain("machine-recorded");
    expect(inputByLabel(authorityCard, "Recorded Home machine id")).toBeNull();
    await click(byLabel(authorityCard, "Technical details for Home authority"));
    expect(inputByLabel(authorityCard, "Recorded Home machine id")?.value).toBe("machine-recorded");
    await click(byText(authorityCard, "Laptop"));
    expect(isDisabledControl(byText(authorityCard, "Re-bind Home"))).toBe(false);
    await click(byText(authorityCard, "Re-bind Home"));
    expect(rebindHomeAuthority).toHaveBeenCalledWith({
      expectedHomeMachineId: "machine-recorded",
      homeMachineId: String(OTHER_ENVIRONMENT_ID),
    });
    expect(mounted.host.textContent).toContain("Home moved from Unknown machine to Laptop.");

    configureComponentMocks({
      canOperate: false,
      home: {
        error: mismatch,
        coordinatorStatus: coordinatorState({ recordedHomeMachineId: "machine-recorded" }),
      },
    });
    const readOnly = await mountBotSection("advanced");
    expect(readOnly.host.textContent).toContain(
      "Re-binding a Home needs permission to operate this environment.",
    );
    const readOnlyAuthority = cardForText(readOnly.host, "Home authority");
    expect(inputByLabel(readOnlyAuthority, "Recorded Home machine id")).toBeNull();
    await click(byLabel(readOnlyAuthority, "Technical details for Home authority"));
    expect(readOnlyAuthority.textContent).toContain("Recorded Home machine ID: machine-recorded");
    expect(inputByLabel(readOnlyAuthority, "Recorded Home machine id")).toBeNull();
  });

  it("creates a group chat from named Bots on their hosts and retries only the General topic", async () => {
    const alpha = makeBotSummary();
    const beta = makeBotSummary({ id: BotId.make("bot-2"), name: "Beta" });
    configureComponentMocks({
      environments: defaultEnvironments(),
      aggregatedBotList: {
        supported: true,
        entries: [
          {
            environmentId: ENVIRONMENT_ID,
            machineLabel: "Studio Mac",
            connected: true,
            bot: alpha,
          },
          {
            environmentId: OTHER_ENVIRONMENT_ID,
            machineLabel: "Laptop",
            connected: true,
            bot: beta,
          },
        ],
        targetEnvironmentIds: [ENVIRONMENT_ID, OTHER_ENVIRONMENT_ID],
      },
    });
    setHandler("bots.summaries.list", (_payload, environmentId) => ({
      summaries:
        environmentId === String(ENVIRONMENT_ID)
          ? [makeSummaryView(alpha)]
          : environmentId === String(OTHER_ENVIRONMENT_ID)
            ? [makeSummaryView(beta)]
            : [],
    }));
    setHandler("bots.folders.list", () => ({ folders: [] }));
    setHandler("bots.changes.list", () => ({
      latestSeq: 0,
      changes: [],
      resetRequired: false,
    }));
    setHandler("bots.groups.list", (_payload, environmentId) => ({
      groups: environmentId === String(ENVIRONMENT_ID) ? [groupView()] : [],
    }));
    const createInputs: unknown[] = [];
    const topicInputs: unknown[] = [];
    let topicAttempt = 0;
    setHandler("bots.groups.create", (payload) => {
      createInputs.push(payload);
      return { group: groupView({ id: "group-new", name: "Ops room" }) };
    });
    setHandler("bots.groups.thread.new", (payload) => {
      topicAttempt += 1;
      topicInputs.push(payload);
      if (topicAttempt === 1) throw new Error("offline");
      return {
        thread: groupThreadView({ id: "thread-general", groupId: "group-new", title: "General" }),
      };
    });
    const onOpenRoom = vi.fn();
    const mounted = await mount(
      createElement(BotGroupDirectoryContent, {
        environmentId: ENVIRONMENT_ID,
        active: true,
        onOpenRoom,
      }),
    );
    expect(mounted.host.textContent).toContain("Release room");
    expect(mounted.host.textContent).not.toContain("As bot");
    expect(mounted.host.textContent).not.toContain("Group chats");
    await click(byText(mounted.host, "New group chat"));
    expect(inputByLabel(mounted.host, "Group chat name")).not.toBeNull();
    expect(byLabel(mounted.host, "Alpha")).toBeDefined();
    expect(byLabel(mounted.host, "Beta")).toBeDefined();
    expect(mounted.host.textContent).toContain("Studio Mac");
    expect(mounted.host.textContent).toContain("Laptop");
    await changeInput(inputByLabel(mounted.host, "Group chat name"), "Ops room");
    await click(byLabel(mounted.host, "Alpha"));
    await click(byLabel(mounted.host, "Beta"));
    await click(byText(mounted.host, "Create group chat"));
    expect(createInputs).toHaveLength(1);
    const firstCreate = createInputs[0] as {
      readonly id?: string;
      readonly initialTopicTitle?: string;
    };
    expect(typeof firstCreate.id).toBe("string");
    expect(firstCreate.id?.length).toBeGreaterThan(0);
    expect(createInputs[0]).toMatchObject({
      name: "Ops room",
      initialTopicTitle: "General",
      members: [
        { botId: String(BOT_ID), machineId: "local", handle: "Alpha" },
        { botId: "bot-2", machineId: String(OTHER_ENVIRONMENT_ID), handle: "Beta" },
      ],
    });
    expect(topicInputs).toEqual([{ groupId: "group-new", title: "General" }]);
    expect(mounted.host.textContent).toContain(
      "Ops room was created, but the General topic could not start",
    );
    expect(mounted.host.textContent).toContain(
      "The group chat already exists. Retrying starts only its General topic.",
    );
    await click(byText(mounted.host, "Start topic"));
    expect(createInputs).toHaveLength(1);
    expect(topicInputs).toEqual([
      { groupId: "group-new", title: "General" },
      { groupId: "group-new", title: "General" },
    ]);
    expect(onOpenRoom).toHaveBeenCalledWith({
      environmentId: String(ENVIRONMENT_ID),
      groupId: "group-new",
      topicId: "thread-general",
    });
  });

  it("opens a room at its atomic initial topic and reuses the same create intent id after failure", async () => {
    const alpha = makeBotSummary();
    configureComponentMocks({
      environments: defaultEnvironments(),
      aggregatedBotList: {
        supported: true,
        entries: [
          {
            environmentId: ENVIRONMENT_ID,
            machineLabel: "Studio Mac",
            connected: true,
            bot: alpha,
          },
        ],
        targetEnvironmentIds: [ENVIRONMENT_ID],
      },
    });
    setHandler("bots.summaries.list", () => ({
      summaries: [makeSummaryView(alpha)],
    }));
    setHandler("bots.folders.list", () => ({ folders: [] }));
    setHandler("bots.changes.list", () => ({
      latestSeq: 0,
      changes: [],
      resetRequired: false,
    }));
    setHandler("bots.groups.list", () => ({ groups: [] }));
    const createInputs: unknown[] = [];
    setHandler("bots.groups.create", (payload) => {
      createInputs.push(payload);
      if (createInputs.length === 1) throw new Error("offline");
      return {
        group: groupView({ id: "group-atomic", name: "Ops room" }),
        initialThread: groupThreadView({
          id: "thread-general",
          groupId: "group-atomic",
          title: "General",
        }),
      };
    });
    const topicInputs: unknown[] = [];
    setHandler("bots.groups.thread.new", (payload) => {
      topicInputs.push(payload);
      return { thread: groupThreadView({ id: "thread-legacy" }) };
    });
    const onOpenRoom = vi.fn();
    const mounted = await mount(
      createElement(BotGroupDirectoryContent, {
        environmentId: ENVIRONMENT_ID,
        active: true,
        onOpenRoom,
      }),
    );
    await click(byText(mounted.host, "New group chat"));
    await changeInput(inputByLabel(mounted.host, "Group chat name"), "Ops room");
    await click(byLabel(mounted.host, "Alpha"));
    await click(byText(mounted.host, "Create group chat"));
    expect(createInputs).toHaveLength(1);
    const firstIntent = createInputs[0] as {
      readonly id?: string;
      readonly initialTopicTitle?: string;
    };
    expect(typeof firstIntent.id).toBe("string");
    expect(firstIntent.id?.length).toBeGreaterThan(0);
    expect(firstIntent.initialTopicTitle).toBe("General");
    expect(inputByLabel(mounted.host, "Group chat name")?.value).toBe("Ops room");
    await click(byText(mounted.host, "Create group chat"));
    expect(createInputs).toHaveLength(2);
    expect((createInputs[1] as { readonly id?: string }).id).toBe(firstIntent.id);
    expect((createInputs[1] as { readonly initialTopicTitle?: string }).initialTopicTitle).toBe(
      "General",
    );
    expect(topicInputs).toEqual([]);
    expect(onOpenRoom).toHaveBeenCalledWith({
      environmentId: String(ENVIRONMENT_ID),
      groupId: "group-atomic",
      topicId: "thread-general",
    });
  });

  it("renders the room header, mentions-only composer, paging, stop and management behind the header", async () => {
    const member = {
      groupId: "group-1",
      botId: String(BOT_ID),
      machineId: "local",
      handle: "Alpha",
      sessionId: null,
      mentionKey: "@ops-alpha",
      active: true,
      joinedAt: SNAPSHOT_TIMESTAMP,
      leftAt: null,
    };
    setHandler("bots.groups.list", () => ({ groups: [groupView()] }));
    setHandler("bots.groups.threads.list", (payload) => {
      const input = payload as { readonly groupId: string; readonly cursor?: string };
      if (input.cursor === "cursor-1") {
        return {
          threads: [groupThreadView({ id: "thread-next", title: "Next topic" })],
          nextCursor: null,
        };
      }
      return { threads: [groupThreadView()], nextCursor: "cursor-1" };
    });
    setHandler("bots.groups.members.list", () => ({ members: [member] }));
    setHandler("bots.groups.messages.list", (payload) => {
      const input = payload as { readonly beforeSequence?: number };
      if (input.beforeSequence !== undefined) {
        return {
          messages: [groupMessageView(3, { text: "Older message" })],
          hasMore: true,
          hasMoreOlder: false,
          hasMoreNewer: false,
          nextAfterSequence: 5,
          latestSequence: 5,
        };
      }
      return {
        messages: [groupMessageView(5, { text: "Message 5", targets: [] })],
        hasMore: true,
        hasMoreOlder: true,
        hasMoreNewer: false,
        nextAfterSequence: 5,
        latestSequence: 5,
      };
    });
    const sendInputs: unknown[] = [];
    setHandler("bots.groups.message.send", (payload) => {
      sendInputs.push(payload);
      return {
        message: groupMessageView(6, { text: "Hi all", targets: ["@ops-alpha"] }),
        replayed: false,
        targets: ["@ops-alpha"],
        hopDepth: 0,
        nextHopDepth: 1,
        loopStopped: false,
        turnGeneration: 1,
      };
    });
    const stopInputs: unknown[] = [];
    setHandler("bots.groups.run.stop", (payload) => {
      stopInputs.push(payload);
      const input = payload as { readonly groupId: string; readonly threadId: string };
      return {
        groupId: input.groupId,
        threadId: input.threadId,
        turnGeneration: 2,
        cancelledTurns: 1,
      };
    });
    const topicInputs: unknown[] = [];
    setHandler("bots.groups.thread.new", (payload) => {
      topicInputs.push(payload);
      return {
        thread: groupThreadView({
          id: "thread-next",
          groupId: "group-1",
          title: (payload as { readonly title?: string }).title ?? "General",
        }),
      };
    });
    const addedMembers: unknown[] = [];
    setHandler("bots.groups.members.add", (payload) => {
      addedMembers.push(payload);
      return {
        member: {
          ...member,
          botId: "bot-2",
          handle: "Beta",
          mentionKey: "@ops-beta",
        },
      };
    });
    setHandler("bots.chats.list", () => ({ chats: [] }));
    configureComponentMocks({
      botList: {
        bots: [makeBotSummary(), makeBotSummary({ id: BotId.make("bot-2"), name: "Beta" })],
      },
    });
    setHandler("bots.summaries.list", (_payload, environmentId) => ({
      summaries:
        environmentId === String(ENVIRONMENT_ID)
          ? [
              makeSummaryView(makeBotSummary()),
              makeSummaryView(makeBotSummary({ id: BotId.make("bot-2"), name: "Beta" })),
            ]
          : [],
    }));
    setHandler("bots.folders.list", () => ({ folders: [] }));
    setHandler("bots.changes.list", () => ({
      latestSeq: 0,
      changes: [],
      resetRequired: false,
    }));
    const onSelectTopic = vi.fn();
    const mounted = await mount(
      createElement(BotGroupRoomView, {
        environmentId: ENVIRONMENT_ID,
        groupId: "group-1",
        requestedThreadId: null,
        active: true,
        onBack: () => {},
        onSelectTopic,
      }),
    );
    await mounted.flush();
    expect(mounted.host.textContent).toContain("Release room");
    expect(mounted.host.textContent).toContain("Studio Mac · Ship it");
    expect(mounted.host.textContent).toContain("Message 5");
    expect(mounted.host.textContent).not.toContain("Group messages always come from you.");
    expect(mounted.host.textContent).not.toContain("As bot");
    expect(mounted.host.querySelector('[aria-label="Stop replies"]')).toBeNull();

    await focusEditor(groupMessageInput(mounted.host));
    await changeInput(groupMessageInput(mounted.host), "Hi @");
    expect(byLabel(mounted.host, "Mention Alpha")).toBeDefined();
    await click(byLabel(mounted.host, "Mention Alpha"));
    expect(groupMessageInput(mounted.host)?.value).toBe("Hi @ops-alpha ");
    expect(groupMessageInput(mounted.host)?.selectionStart).toBe("Hi @ops-alpha ".length);
    expect(mounted.host.querySelector('[data-testid="bot-group-mentions"]')).toBeNull();

    await click(byText(mounted.host, "More topics"));
    expect(callsFor("bots.groups.threads.list").at(-1)?.payload).toEqual({
      groupId: "group-1",
      cursor: "cursor-1",
    });
    expect(mounted.host.textContent).toContain("Next topic");
    await click(byText(mounted.host, "Load earlier"));
    expect(callsFor("bots.groups.messages.list").at(-1)?.payload).toEqual({
      groupId: "group-1",
      threadId: "thread-1",
      beforeSequence: 5,
    });
    expect(mounted.host.textContent).toContain("Older message");

    expect(mounted.host.textContent).not.toContain("Members");
    await click(byLabel(mounted.host, "Manage room"));
    expect(mounted.host.textContent).toContain("Members");
    expect(mounted.host.textContent).toContain("1 active members");
    expect(mounted.host.textContent).toContain("Add bot");
    expect(mounted.host.textContent).toContain("Topics");
    await click(byLabel(mounted.host, "Beta"));
    await click(byText(mounted.host, "Add member"));
    expect(addedMembers).toEqual([
      { groupId: "group-1", botId: "bot-2", machineId: "local", handle: "Beta" },
    ]);
    await changeInput(inputByLabel(mounted.host, "New topic title"), "Next");
    await click(byText(mounted.host, "Create topic"));
    expect(topicInputs).toEqual([{ groupId: "group-1", title: "Next" }]);
    expect(onSelectTopic).toHaveBeenLastCalledWith("thread-next");

    await changeInput(groupMessageInput(mounted.host), "Hi @ops-alpha please");
    await click(byLabel(mounted.host, "Send"));
    expect(sendInputs).toEqual([
      {
        groupId: "group-1",
        threadId: "thread-1",
        senderKind: "user",
        senderId: "user",
        text: "Hi @ops-alpha please",
        clientRequestId: expect.any(String),
      },
    ]);
    expect(sendInputs[0]).not.toHaveProperty("senderBotId");
    expect(groupMessageInput(mounted.host)?.value).toBe("");
    expect(mounted.host.querySelector('[aria-label="Stop replies"]')).not.toBeNull();
    await click(byLabel(mounted.host, "Stop replies"));
    expect(stopInputs).toEqual([{ groupId: "group-1", threadId: "thread-1" }]);
    expect(mounted.host.querySelector('[aria-label="Stop replies"]')).toBeNull();
  });

  it("confirms before deleting a group topic and falls back to the next topic or the empty room", async () => {
    setHandler("bots.groups.list", () => ({ groups: [groupView()] }));
    setHandler("bots.groups.threads.list", () => ({
      threads: [
        groupThreadView({ id: "thread-1", groupId: "group-1", title: "Ship it" }),
        groupThreadView({ id: "thread-2", groupId: "group-1", title: "Plan it" }),
      ],
      nextCursor: null,
    }));
    setHandler("bots.groups.members.list", () => ({
      members: [
        {
          groupId: "group-1",
          botId: String(BOT_ID),
          machineId: "local",
          handle: "Alpha",
          sessionId: null,
          mentionKey: "@ops-alpha",
          active: true,
          joinedAt: SNAPSHOT_TIMESTAMP,
          leftAt: null,
        },
      ],
    }));
    setHandler("bots.groups.messages.list", () => ({
      messages: [],
      hasMore: false,
      hasMoreOlder: false,
      hasMoreNewer: false,
      nextAfterSequence: 0,
      latestSequence: 0,
    }));
    const deleteInputs: unknown[] = [];
    setHandler("bots.groups.thread.delete", (payload) => {
      deleteInputs.push(payload);
      const input = payload as { readonly groupId: string; readonly threadId: string };
      return {
        groupId: input.groupId,
        threadId: input.threadId,
        deleted: true,
      };
    });
    setHandler("bots.chats.list", () => ({ chats: [] }));
    configureComponentMocks({ botList: { bots: [makeBotSummary()] } });
    const onSelectTopic = vi.fn();
    const props = {
      environmentId: ENVIRONMENT_ID,
      groupId: "group-1",
      requestedThreadId: "thread-1",
      active: true,
      onBack: () => {},
      onSelectTopic,
    };
    const mounted = await mount(createElement(BotGroupRoomView, props));
    await mounted.flush();
    expect(mounted.host.textContent).toContain("Studio Mac · Ship it");

    await click(byLabel(mounted.host, "Manage room"));
    const deleteFirst = mounted.host.querySelector(
      '[data-testid="bot-group-topic-delete-thread-1"]',
    );
    expect(deleteFirst).not.toBeNull();
    await click(deleteFirst);
    const firstConfirm = mocks.alertRequests.at(-1);
    expect(firstConfirm?.title).toBe("Delete topic?");
    expect(firstConfirm?.message).toBe(
      "Ship it and its messages will be deleted. Active replies in this topic will stop.",
    );
    expect(firstConfirm?.buttons?.map((button) => button.text)).toEqual(["Cancel", "Delete"]);
    expect(firstConfirm?.buttons?.[0]?.style).toBe("cancel");
    expect(firstConfirm?.buttons?.[1]?.style).toBe("destructive");
    expect(deleteInputs).toEqual([]);

    const confirmDelete = async () => {
      const confirm = mocks.alertRequests.at(-1);
      const deleteButton = confirm?.buttons?.find((button) => button.text === "Delete");
      expect(deleteButton?.onPress).toBeTypeOf("function");
      await act(async () => {
        deleteButton?.onPress?.();
      });
      await mounted.flush();
    };

    await confirmDelete();
    expect(deleteInputs).toEqual([{ groupId: "group-1", threadId: "thread-1" }]);
    expect(onSelectTopic).toHaveBeenCalledWith("thread-2");
    expect(
      mounted.host.querySelector('[data-testid="bot-group-topic-delete-thread-1"]'),
    ).toBeNull();
    expect(mounted.host.textContent).toContain("Studio Mac · Plan it");

    await mounted.rerender(
      createElement(BotGroupRoomView, { ...props, requestedThreadId: "thread-2" }),
    );
    await mounted.flush();
    const deleteSecond = mounted.host.querySelector(
      '[data-testid="bot-group-topic-delete-thread-2"]',
    );
    expect(deleteSecond).not.toBeNull();
    await click(deleteSecond);
    const lastConfirm = mocks.alertRequests.at(-1);
    expect(lastConfirm?.title).toBe("Delete topic?");
    expect(lastConfirm?.message).toBe(
      "Plan it and its messages will be deleted. Active replies in this topic will stop.",
    );
    await confirmDelete();
    expect(deleteInputs).toEqual([
      { groupId: "group-1", threadId: "thread-1" },
      { groupId: "group-1", threadId: "thread-2" },
    ]);
    expect(onSelectTopic).toHaveBeenLastCalledWith(null);
    expect(
      mounted.host.querySelector('[data-testid="bot-group-topic-delete-thread-2"]'),
    ).toBeNull();
    expect(mounted.host.textContent).toContain("No topics yet");
    expect(mounted.host.textContent).toContain("Start topic");
  });

  it("refetches page one and keeps More topics after deleting the last loaded topic", async () => {
    setHandler("bots.groups.list", () => ({ groups: [groupView()] }));
    let threadsCalls = 0;
    setHandler("bots.groups.threads.list", () => {
      threadsCalls += 1;
      return threadsCalls === 1
        ? {
            threads: [groupThreadView({ id: "thread-1", groupId: "group-1", title: "Ship it" })],
            nextCursor: "cursor-1",
          }
        : {
            threads: [groupThreadView({ id: "thread-2", groupId: "group-1", title: "Plan it" })],
            nextCursor: "cursor-1",
          };
    });
    setHandler("bots.groups.members.list", () => ({
      members: [
        {
          groupId: "group-1",
          botId: String(BOT_ID),
          machineId: "local",
          handle: "Alpha",
          sessionId: null,
          mentionKey: "@ops-alpha",
          active: true,
          joinedAt: SNAPSHOT_TIMESTAMP,
          leftAt: null,
        },
      ],
    }));
    setHandler("bots.groups.messages.list", () => ({
      messages: [],
      hasMore: false,
      hasMoreOlder: false,
      hasMoreNewer: false,
      nextAfterSequence: 0,
      latestSequence: 0,
    }));
    const deleteInputs: unknown[] = [];
    setHandler("bots.groups.thread.delete", (payload) => {
      deleteInputs.push(payload);
      const input = payload as { readonly groupId: string; readonly threadId: string };
      return { groupId: input.groupId, threadId: input.threadId, deleted: true };
    });
    setHandler("bots.chats.list", () => ({ chats: [] }));
    configureComponentMocks({ botList: { bots: [makeBotSummary()] } });
    const onSelectTopic = vi.fn();
    const mounted = await mount(
      createElement(BotGroupRoomView, {
        environmentId: ENVIRONMENT_ID,
        groupId: "group-1",
        requestedThreadId: "thread-1",
        active: true,
        onBack: () => {},
        onSelectTopic,
      }),
    );
    await mounted.flush();
    await click(byLabel(mounted.host, "Manage room"));
    await click(mounted.host.querySelector('[data-testid="bot-group-topic-delete-thread-1"]'));
    const confirm = mocks.alertRequests.at(-1);
    const deleteButton = confirm?.buttons?.find((button) => button.text === "Delete");
    await act(async () => {
      deleteButton?.onPress?.();
    });
    await mounted.flush();
    expect(deleteInputs).toEqual([{ groupId: "group-1", threadId: "thread-1" }]);
    expect(threadsCalls).toBe(2);
    expect(callsFor("bots.groups.threads.list").at(-1)?.payload).toEqual({
      groupId: "group-1",
      limit: 30,
    });
    expect(onSelectTopic).toHaveBeenCalledWith("thread-2");
    expect(mounted.host.textContent).not.toContain("No topics yet.");
    expect(mounted.host.textContent).not.toContain("Start topic");
    expect(mounted.host.textContent).toContain("Plan it");
    expect(mounted.host.textContent).toContain("More topics");
  });

  it("shows a retry state instead of the empty room when the delete refetch fails", async () => {
    setHandler("bots.groups.list", () => ({ groups: [groupView()] }));
    let threadsCalls = 0;
    setHandler("bots.groups.threads.list", () => {
      threadsCalls += 1;
      if (threadsCalls === 1) {
        return {
          threads: [groupThreadView({ id: "thread-1", groupId: "group-1", title: "Ship it" })],
          nextCursor: "cursor-1",
        };
      }
      if (threadsCalls === 2) throw new Error("Topics temporarily unavailable");
      return {
        threads: [groupThreadView({ id: "thread-2", groupId: "group-1", title: "Plan it" })],
        nextCursor: null,
      };
    });
    setHandler("bots.groups.members.list", () => ({ members: [] }));
    setHandler("bots.groups.messages.list", () => ({
      messages: [],
      hasMore: false,
      hasMoreOlder: false,
      hasMoreNewer: false,
      nextAfterSequence: 0,
      latestSequence: 0,
    }));
    setHandler("bots.groups.thread.delete", (payload) => {
      const input = payload as { readonly groupId: string; readonly threadId: string };
      return { groupId: input.groupId, threadId: input.threadId, deleted: true };
    });
    setHandler("bots.chats.list", () => ({ chats: [] }));
    configureComponentMocks({ botList: { bots: [makeBotSummary()] } });
    const mounted = await mount(
      createElement(BotGroupRoomView, {
        environmentId: ENVIRONMENT_ID,
        groupId: "group-1",
        requestedThreadId: "thread-1",
        active: true,
        onBack: () => {},
        onSelectTopic: () => {},
      }),
    );
    await mounted.flush();
    await click(byLabel(mounted.host, "Manage room"));
    await click(mounted.host.querySelector('[data-testid="bot-group-topic-delete-thread-1"]'));
    const confirm = mocks.alertRequests.at(-1);
    const deleteButton = confirm?.buttons?.find((button) => button.text === "Delete");
    await act(async () => {
      deleteButton?.onPress?.();
    });
    await mounted.flush();
    expect(threadsCalls).toBe(2);
    expect(mounted.host.textContent).toContain("Topics temporarily unavailable");
    expect(mounted.host.textContent).not.toContain("Start topic");
    await click(byText(mounted.host, "Retry"));
    await mounted.flush();
    expect(threadsCalls).toBe(3);
    expect(mounted.host.textContent).toContain("Plan it");
    expect(mounted.host.textContent).not.toContain("Topics temporarily unavailable");
  });

  it("refreshes topics, clears stale messages, and preserves the draft when another client deletes the topic", async () => {
    vi.useFakeTimers();
    try {
      setHandler("bots.groups.list", () => ({ groups: [groupView()] }));
      let deleted = false;
      let threadsCalls = 0;
      setHandler("bots.groups.threads.list", () => {
        threadsCalls += 1;
        return {
          threads: deleted
            ? [groupThreadView({ id: "thread-2", groupId: "group-1", title: "Plan it" })]
            : [
                groupThreadView({ id: "thread-1", groupId: "group-1", title: "Ship it" }),
                groupThreadView({ id: "thread-2", groupId: "group-1", title: "Plan it" }),
              ],
          nextCursor: null,
        };
      });
      setHandler("bots.groups.members.list", () => ({
        members: [
          {
            groupId: "group-1",
            botId: String(BOT_ID),
            machineId: "local",
            handle: "Alpha",
            sessionId: null,
            mentionKey: "@ops-alpha",
            active: true,
            joinedAt: SNAPSHOT_TIMESTAMP,
            leftAt: null,
          },
        ],
      }));
      setHandler("bots.groups.messages.list", (payload) => {
        const input = payload as { readonly afterSequence?: number };
        if (input.afterSequence === undefined) {
          return {
            messages: [
              groupMessageView(1, {
                id: "stale-message",
                groupId: "group-1",
                threadId: "thread-1",
                text: "Stale message",
              }),
            ],
            hasMore: false,
            hasMoreOlder: false,
            hasMoreNewer: false,
            nextAfterSequence: 1,
            latestSequence: 1,
          };
        }
        if (deleted) {
          throw Object.assign(
            new Error("Bot group thread thread-1 was not found in group group-1."),
            { _tag: "BotNotFoundError" },
          );
        }
        return {
          messages: [],
          hasMore: false,
          hasMoreOlder: false,
          hasMoreNewer: false,
          nextAfterSequence: input.afterSequence,
          latestSequence: input.afterSequence,
        };
      });
      const sendCalls: unknown[] = [];
      setHandler("bots.groups.message.send", (payload) => {
        sendCalls.push(payload);
        const input = payload as { readonly text: string };
        return {
          message: groupMessageView(6, { text: input.text, targets: [] }),
          replayed: false,
          targets: [],
          hopDepth: 0,
          nextHopDepth: 0,
          loopStopped: false,
          turnGeneration: 0,
        };
      });
      setHandler("bots.chats.list", () => ({ chats: [] }));
      configureComponentMocks({ botList: { bots: [makeBotSummary()] } });
      const onSelectTopic = vi.fn();
      const mounted = await mount(
        createElement(BotGroupRoomView, {
          environmentId: ENVIRONMENT_ID,
          groupId: "group-1",
          requestedThreadId: "thread-1",
          active: true,
          onBack: () => {},
          onSelectTopic,
        }),
      );
      await mounted.flush();
      expect(mounted.host.textContent).toContain("Stale message");
      await changeInput(groupMessageInput(mounted.host), "Keep this draft");
      deleted = true;
      const threadsBefore = threadsCalls;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2500);
      });
      await mounted.flush();
      expect(threadsCalls).toBeGreaterThan(threadsBefore);
      expect(mounted.host.textContent).not.toContain("Stale message");
      expect(mounted.host.textContent).toContain("Topic not found");
      expect(onSelectTopic).not.toHaveBeenCalled();
      expect(sendCalls).toHaveLength(0);
      expect(
        botGroupDrafts.getDraft({
          environmentId: String(ENVIRONMENT_ID),
          groupId: "group-1",
          threadId: "thread-1",
        }).text,
      ).toBe("Keep this draft");
      const openButton = [...mounted.host.querySelectorAll("button")].find((button) =>
        button.textContent?.includes("Plan it"),
      );
      expect(openButton).toBeDefined();
      await act(async () => {
        openButton?.click();
      });
      await mounted.flush();
      expect(onSelectTopic).toHaveBeenCalledWith("thread-2");
      expect(sendCalls).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("updates the room list when another topic is selected during an in-flight delete", async () => {
    setHandler("bots.groups.list", () => ({ groups: [groupView()] }));
    setHandler("bots.groups.threads.list", () => ({
      threads: [
        groupThreadView({ id: "thread-1", groupId: "group-1", title: "Ship it" }),
        groupThreadView({ id: "thread-2", groupId: "group-1", title: "Plan it" }),
      ],
      nextCursor: null,
    }));
    setHandler("bots.groups.members.list", () => ({ members: [] }));
    setHandler("bots.groups.messages.list", () => ({
      messages: [],
      hasMore: false,
      hasMoreOlder: false,
      hasMoreNewer: false,
      nextAfterSequence: 0,
      latestSequence: 0,
    }));
    const deleteGate = deferred<Record<string, unknown>>();
    setHandler("bots.groups.thread.delete", () => deleteGate.promise);
    setHandler("bots.chats.list", () => ({ chats: [] }));
    configureComponentMocks({ botList: { bots: [makeBotSummary()] } });
    const onSelectTopic = vi.fn();
    const props = {
      environmentId: ENVIRONMENT_ID,
      groupId: "group-1",
      active: true,
      onBack: () => {},
      onSelectTopic,
    };
    const mounted = await mount(
      createElement(BotGroupRoomView, { ...props, requestedThreadId: "thread-1" }),
    );
    await mounted.flush();
    await click(byLabel(mounted.host, "Manage room"));
    await click(mounted.host.querySelector('[data-testid="bot-group-topic-delete-thread-1"]'));
    const confirm = mocks.alertRequests.at(-1);
    const deleteButton = confirm?.buttons?.find((button) => button.text === "Delete");
    await act(async () => {
      deleteButton?.onPress?.();
    });
    await mounted.flush();
    await mounted.rerender(
      createElement(BotGroupRoomView, { ...props, requestedThreadId: "thread-2" }),
    );
    await mounted.flush();
    deleteGate.resolve({ groupId: "group-1", threadId: "thread-1", deleted: true });
    await mounted.flush();
    expect(onSelectTopic).not.toHaveBeenCalled();
    expect(
      mounted.host.querySelector('[data-testid="bot-group-topic-delete-thread-1"]'),
    ).toBeNull();
    expect(
      mounted.host.querySelector('[data-testid="bot-group-topic-delete-thread-2"]'),
    ).not.toBeNull();
    expect(mounted.host.textContent).toContain("Plan it");
    expect(mounted.host.textContent).not.toContain("Topic not found");
  });

  it("drops a stale delete result after the room switches to another environment", async () => {
    const otherGroup = groupView({ id: "group-1", name: "Other Room" });
    setHandler("bots.groups.list", (_payload, environmentId) => ({
      groups: [environmentId === String(OTHER_ENVIRONMENT_ID) ? otherGroup : groupView()],
    }));
    setHandler("bots.groups.threads.list", (_payload, environmentId) => ({
      threads:
        environmentId === String(OTHER_ENVIRONMENT_ID)
          ? [
              groupThreadView({
                id: "thread-1",
                groupId: "group-1",
                title: "Other General",
              }),
            ]
          : [groupThreadView({ id: "thread-1", groupId: "group-1", title: "Ship it" })],
      nextCursor: null,
    }));
    setHandler("bots.groups.members.list", () => ({ members: [] }));
    setHandler("bots.groups.messages.list", () => ({
      messages: [],
      hasMore: false,
      hasMoreOlder: false,
      hasMoreNewer: false,
      nextAfterSequence: 0,
      latestSequence: 0,
    }));
    const deleteGate = deferred<Record<string, unknown>>();
    setHandler("bots.groups.thread.delete", () => deleteGate.promise);
    setHandler("bots.chats.list", () => ({ chats: [] }));
    configureComponentMocks({ botList: { bots: [makeBotSummary()] } });
    const onSelectTopic = vi.fn();
    const props = {
      groupId: "group-1",
      requestedThreadId: "thread-1",
      active: true,
      onBack: () => {},
      onSelectTopic,
    };
    const mounted = await mount(
      createElement(BotGroupRoomView, { ...props, environmentId: ENVIRONMENT_ID }),
    );
    await mounted.flush();
    await click(byLabel(mounted.host, "Manage room"));
    await click(mounted.host.querySelector('[data-testid="bot-group-topic-delete-thread-1"]'));
    const confirm = mocks.alertRequests.at(-1);
    const deleteButton = confirm?.buttons?.find((button) => button.text === "Delete");
    await act(async () => {
      deleteButton?.onPress?.();
    });
    await mounted.flush();
    await mounted.rerender(
      createElement(BotGroupRoomView, { ...props, environmentId: OTHER_ENVIRONMENT_ID }),
    );
    await mounted.flush();
    expect(mounted.host.textContent).toContain("Other Room");
    expect(mounted.host.textContent).toContain("Other General");
    deleteGate.resolve({ groupId: "group-1", threadId: "thread-1", deleted: true });
    await mounted.flush();
    expect(onSelectTopic).not.toHaveBeenCalled();
    expect(mounted.host.textContent).toContain("Other Room");
    expect(mounted.host.textContent).toContain("Other General");
    expect(mounted.host.textContent).not.toContain("No topics yet");
    expect(mounted.host.textContent).not.toContain("Topic not found");
  });

  it("types @ to filter named members, inserts routable mentions at the caret, and dismisses naturally", async () => {
    const memberFor = (botId: string, handle: string, mentionKey: string) => ({
      groupId: "group-room-a",
      botId,
      handle,
      machineId: "local",
      sessionId: null,
      mentionKey,
      active: true,
      joinedAt: SNAPSHOT_TIMESTAMP,
      leftAt: null,
    });
    configureComponentMocks({
      botList: {
        bots: [
          makeBotSummary({ name: "Alpha" }),
          makeBotSummary({ id: BotId.make("bot-2"), name: "Beta" }),
          makeBotSummary({ id: BotId.make("bot-3"), name: "Release Bot" }),
          makeBotSummary({ id: BotId.make("bot-4"), name: "Gamma" }),
        ],
      },
    });
    setHandler("bots.groups.list", () => ({
      groups: [
        groupView({
          id: "group-room-a",
          name: "Room A",
          members: [
            memberFor(String(BOT_ID), "Alpha", "@ops-alpha"),
            memberFor("bot-2", "Beta", "@ops-beta"),
            memberFor("bot-3", "Release Bot", "@release-bot"),
            memberFor("bot-4", "Gamma", "@Gamma"),
          ],
        }),
      ],
    }));
    setHandler("bots.groups.threads.list", () => ({
      threads: [groupThreadView({ id: "thread-a1", groupId: "group-room-a", title: "Planning" })],
      nextCursor: null,
    }));
    setHandler("bots.groups.members.list", () => ({
      members: [
        memberFor(String(BOT_ID), "Alpha", "@ops-alpha"),
        memberFor("bot-2", "Beta", "@ops-beta"),
        memberFor("bot-3", "Release Bot", "@release-bot"),
        memberFor("bot-4", "Gamma", "@Gamma"),
      ],
    }));
    setHandler("bots.groups.messages.list", () => ({
      messages: [
        groupMessageView(5, {
          id: "m-5",
          groupId: "group-room-a",
          threadId: "thread-a1",
          text: "Message 5",
          targets: [],
        }),
      ],
      hasMore: false,
      hasMoreOlder: false,
      hasMoreNewer: false,
      nextAfterSequence: 5,
      latestSequence: 5,
    }));
    const sendInputs: unknown[] = [];
    setHandler("bots.groups.message.send", (payload) => {
      sendInputs.push(payload);
      return {
        message: groupMessageView(6, {
          id: "m-6",
          groupId: "group-room-a",
          threadId: "thread-a1",
          text: "Hi @ops-alpha there",
          targets: [],
        }),
        replayed: false,
        targets: [],
        hopDepth: 0,
        nextHopDepth: 0,
        loopStopped: false,
        turnGeneration: 0,
      };
    });
    setHandler("bots.chats.list", () => ({ chats: [] }));
    const mounted = await mount(
      createElement(BotGroupRoomView, {
        environmentId: ENVIRONMENT_ID,
        groupId: "group-room-a",
        requestedThreadId: "thread-a1",
        active: true,
        onBack: () => {},
        onSelectTopic: () => {},
      }),
    );
    await mounted.flush();
    expect(mounted.host.textContent).toContain("Studio Mac · Planning");
    const messageInput = () => groupMessageInput(mounted.host);
    await focusEditor(messageInput());

    await changeInput(messageInput(), "Please @");
    expect(byLabel(mounted.host, "Mention Alpha")).toBeDefined();
    expect(byLabel(mounted.host, "Mention Beta")).toBeDefined();
    expect(mounted.host.textContent).toContain("@Alpha");
    expect(mounted.host.textContent).toContain("@Beta");
    await changeInput(messageInput(), "Please @be");
    expect(mounted.host.querySelector('[aria-label="Mention Alpha"]')).toBeNull();
    expect(byLabel(mounted.host, "Mention Beta")).toBeDefined();
    await click(byLabel(mounted.host, "Mention Beta"));
    expect(messageInput()?.value).toBe("Please @ops-beta ");
    expect(messageInput()?.selectionStart).toBe("Please @ops-beta ".length);
    expect(mounted.host.querySelector('[data-testid="bot-group-mentions"]')).toBeNull();
    await changeInput(messageInput(), "Please @ops-beta hello");
    expect(mounted.host.querySelector('[data-testid="bot-group-mentions"]')).toBeNull();
    await changeInput(messageInput(), "Please @ops-beta hello @Ga");
    expect(byLabel(mounted.host, "Mention Gamma")).toBeDefined();
    await click(byLabel(mounted.host, "Mention Gamma"));
    expect(messageInput()?.value).toBe("Please @ops-beta hello @Gamma ");
    expect(messageInput()?.selectionStart).toBe("Please @ops-beta hello @Gamma ".length);
    expect(mounted.host.querySelector('[data-testid="bot-group-mentions"]')).toBeNull();
    // "Gamma bot-4" would match the selected member's handle and id without commit protection.
    await changeInput(messageInput(), "Please @ops-beta hello @Gamma bot-4");
    expect(mounted.host.querySelector('[data-testid="bot-group-mentions"]')).toBeNull();
    await changeInput(messageInput(), "Please @ops-beta hello @Gamma bot-4 @");
    expect(byLabel(mounted.host, "Mention Alpha")).toBeDefined();

    await changeInput(messageInput(), "Please @Release B");
    expect(byLabel(mounted.host, "Mention Release Bot")).toBeDefined();
    expect(mounted.host.querySelector('[aria-label="Mention Alpha"]')).toBeNull();
    await click(byLabel(mounted.host, "Mention Release Bot"));
    expect(messageInput()?.value).toBe("Please @release-bot ");
    expect(messageInput()?.selectionStart).toBe("Please @release-bot ".length);

    await changeInput(messageInput(), "Please @zzz");
    expect(mounted.host.querySelector('[data-testid="bot-group-mentions"]')).not.toBeNull();

    await changeInput(messageInput(), "Hello @");
    expect(byLabel(mounted.host, "Mention Alpha")).toBeDefined();
    await changeInput(messageInput(), "Hello @ ");
    expect(mounted.host.querySelector('[data-testid="bot-group-mentions"]')).toBeNull();

    await changeInput(messageInput(), "Hello @Al");
    expect(byLabel(mounted.host, "Mention Alpha")).toBeDefined();
    await selectInputRange(messageInput(), 0, 0);
    expect(mounted.host.querySelector('[data-testid="bot-group-mentions"]')).toBeNull();
    await selectInputRange(messageInput(), "Hello @Al".length, "Hello @Al".length);
    expect(byLabel(mounted.host, "Mention Alpha")).toBeDefined();
    await changeInput(messageInput(), "Hello @Alp");
    expect(byLabel(mounted.host, "Mention Alpha")).toBeDefined();

    await changeInput(messageInput(), "Hi @Al there");
    await selectInputRange(messageInput(), 6, 6);
    expect(mounted.host.querySelector('[data-testid="bot-group-mentions"]')).not.toBeNull();
    expect(mounted.host.querySelector('[aria-label="Mention Beta"]')).toBeNull();
    await click(byLabel(mounted.host, "Mention Alpha"));
    expect(messageInput()?.value).toBe("Hi @ops-alpha there");
    expect(messageInput()?.selectionStart).toBe("Hi @ops-alpha ".length);
    expect(mounted.host.querySelector('[data-testid="bot-group-mentions"]')).toBeNull();
    await changeInput(messageInput(), "Hi @ops-alpha friend there");
    expect(mounted.host.querySelector('[data-testid="bot-group-mentions"]')).toBeNull();
    await changeInput(messageInput(), "Hi @ops-alpha there");
    expect(mounted.host.querySelector('[data-testid="bot-group-mentions"]')).toBeNull();
    await click(byLabel(mounted.host, "Send"));
    expect(sendInputs).toEqual([
      {
        groupId: "group-room-a",
        threadId: "thread-a1",
        senderKind: "user",
        senderId: "user",
        text: "Hi @ops-alpha there",
        clientRequestId: expect.any(String),
      },
    ]);
    expect(messageInput()?.value).toBe("");
  });

  it("closes the native picker on editor blur and still selects a tapped candidate", async () => {
    const memberFor = (botId: string, handle: string, mentionKey: string) => ({
      groupId: "group-room-a",
      botId,
      handle,
      machineId: "local",
      sessionId: null,
      mentionKey,
      active: true,
      joinedAt: SNAPSHOT_TIMESTAMP,
      leftAt: null,
    });
    configureComponentMocks({
      botList: { bots: [makeBotSummary({ name: "Alpha" })] },
    });
    setHandler("bots.groups.list", () => ({
      groups: [
        groupView({
          id: "group-room-a",
          name: "Room A",
          members: [memberFor(String(BOT_ID), "Alpha", "@ops-alpha")],
        }),
      ],
    }));
    setHandler("bots.groups.threads.list", () => ({
      threads: [groupThreadView({ id: "thread-a1", groupId: "group-room-a", title: "Planning" })],
      nextCursor: null,
    }));
    setHandler("bots.groups.members.list", () => ({
      members: [memberFor(String(BOT_ID), "Alpha", "@ops-alpha")],
    }));
    setHandler("bots.groups.messages.list", () => ({
      messages: [],
      hasMore: false,
      hasMoreOlder: false,
      hasMoreNewer: false,
      nextAfterSequence: 0,
      latestSequence: 0,
    }));
    setHandler("bots.chats.list", () => ({ chats: [] }));
    const mounted = await mount(
      createElement(BotGroupRoomView, {
        environmentId: ENVIRONMENT_ID,
        groupId: "group-room-a",
        requestedThreadId: "thread-a1",
        active: true,
        onBack: () => {},
        onSelectTopic: () => {},
      }),
    );
    await mounted.flush();
    const input = groupMessageInput(mounted.host)!;
    await focusEditor(input);
    await changeInput(input, "Hi @Al");
    expect(byLabel(mounted.host, "Mention Alpha")).toBeDefined();
    await click(byLabel(mounted.host, "Mention Alpha"));
    expect(input.value).toBe("Hi @ops-alpha ");
    expect(input.selectionStart).toBe("Hi @ops-alpha ".length);
    expect(mounted.host.querySelector('[data-testid="bot-group-mentions"]')).toBeNull();

    await changeInput(input, "Again @Al");
    expect(mounted.host.querySelector('[data-testid="bot-group-mentions"]')).not.toBeNull();
    await blurEditor(input);
    expect(mounted.host.querySelector('[data-testid="bot-group-mentions"]')).toBeNull();
    expect(input.value).toBe("Again @Al");

    await focusEditor(input);
    expect(byLabel(mounted.host, "Mention Alpha")).toBeDefined();
    await click(byLabel(mounted.host, "Mention Alpha"));
    expect(input.value).toBe("Again @ops-alpha ");
    expect(mounted.host.querySelector('[data-testid="bot-group-mentions"]')).toBeNull();
    await blurEditor(input);
  });

  it("restores committed mentions across topic switches, separates punctuation, and opens fresh @ mentions", async () => {
    const memberFor = (botId: string, handle: string, mentionKey: string) => ({
      groupId: "group-room-a",
      botId,
      handle,
      machineId: "local",
      sessionId: null,
      mentionKey,
      active: true,
      joinedAt: SNAPSHOT_TIMESTAMP,
      leftAt: null,
    });
    configureComponentMocks({
      botList: {
        bots: [
          makeBotSummary({ name: "Alpha" }),
          makeBotSummary({ id: BotId.make("bot-2"), name: "Beta" }),
        ],
      },
    });
    setHandler("bots.groups.list", () => ({
      groups: [
        groupView({
          id: "group-room-a",
          name: "Room A",
          members: [
            memberFor(String(BOT_ID), "Alpha", "@Alpha"),
            memberFor("bot-2", "Beta", "@Beta"),
          ],
        }),
      ],
    }));
    setHandler("bots.groups.threads.list", () => ({
      threads: [
        groupThreadView({ id: "thread-a1", groupId: "group-room-a", title: "Planning" }),
        groupThreadView({ id: "thread-a2", groupId: "group-room-a", title: "Next" }),
      ],
      nextCursor: null,
    }));
    setHandler("bots.groups.members.list", () => ({
      members: [memberFor(String(BOT_ID), "Alpha", "@Alpha"), memberFor("bot-2", "Beta", "@Beta")],
    }));
    setHandler("bots.groups.messages.list", () => ({
      messages: [],
      hasMore: false,
      hasMoreOlder: false,
      hasMoreNewer: false,
      nextAfterSequence: 0,
      latestSequence: 0,
    }));
    setHandler("bots.chats.list", () => ({ chats: [] }));
    const props = {
      environmentId: ENVIRONMENT_ID,
      groupId: "group-room-a",
      active: true,
      onBack: () => {},
      onSelectTopic: () => {},
    };
    const mounted = await mount(
      createElement(BotGroupRoomView, { ...props, requestedThreadId: "thread-a1" }),
    );
    await mounted.flush();
    const input = () => groupMessageInput(mounted.host)!;
    await focusEditor(input());
    await changeInput(input(), "@");
    await click(byLabel(mounted.host, "Mention Alpha"));
    expect(input().value).toBe("@Alpha ");
    await changeInput(input(), `@Alpha ${String(BOT_ID)}`);
    expect(input().value).toBe(`@Alpha ${String(BOT_ID)}`);
    expect(mounted.host.querySelector('[data-testid="bot-group-mentions"]')).toBeNull();

    await mounted.rerender(
      createElement(BotGroupRoomView, { ...props, requestedThreadId: "thread-a2" }),
    );
    await mounted.flush();
    expect(input().value).toBe("");
    await focusEditor(input());
    await changeInput(input(), "Second topic draft");
    expect(input().value).toBe("Second topic draft");

    await mounted.rerender(
      createElement(BotGroupRoomView, { ...props, requestedThreadId: "thread-a1" }),
    );
    await mounted.flush();
    expect(input().value).toBe(`@Alpha ${String(BOT_ID)}`);
    expect(mounted.host.querySelector('[data-testid="bot-group-mentions"]')).toBeNull();
    await focusEditor(input());
    expect(mounted.host.querySelector('[data-testid="bot-group-mentions"]')).toBeNull();

    await changeInput(input(), `${input().value} @`);
    expect(byLabel(mounted.host, "Mention Beta")).toBeDefined();
    await changeInput(input(), "Ping @Be(ops)");
    await selectInputRange(input(), 8, 8);
    expect(byLabel(mounted.host, "Mention Beta")).toBeDefined();
    await click(byLabel(mounted.host, "Mention Beta"));
    expect(input().value).toBe("Ping @Beta (ops)");
    expect(input().selectionStart).toBe("Ping @Beta ".length);
    expect(mounted.host.querySelector('[data-testid="bot-group-mentions"]')).toBeNull();

    await changeInput(input(), 'Ping @Al"quoted"');
    await selectInputRange(input(), 8, 8);
    await click(byLabel(mounted.host, "Mention Alpha"));
    expect(input().value).toBe('Ping @Alpha "quoted"');
    expect(input().selectionStart).toBe("Ping @Alpha ".length);

    await mounted.rerender(
      createElement(BotGroupRoomView, { ...props, requestedThreadId: "thread-a2" }),
    );
    await mounted.flush();
    expect(input().value).toBe("Second topic draft");
    await mounted.rerender(
      createElement(BotGroupRoomView, { ...props, requestedThreadId: "thread-a1" }),
    );
    await mounted.flush();
    expect(input().value).toBe('Ping @Alpha "quoted"');

    await focusEditor(input());
    await changeInput(input(), "请@Be(ops)");
    await selectInputRange(input(), 4, 4);
    expect(byLabel(mounted.host, "Mention Beta")).toBeDefined();
    await click(byLabel(mounted.host, "Mention Beta"));
    expect(input().value).toBe("请 @Beta (ops)");
    expect(input().selectionStart).toBe("请 @Beta ".length);
  });

  it("sends the native draft committed by flushPendingInput before the next render", async () => {
    setHandler("bots.groups.list", () => ({ groups: [groupView()] }));
    setHandler("bots.groups.threads.list", () => ({
      threads: [groupThreadView()],
      nextCursor: null,
    }));
    setHandler("bots.groups.members.list", () => ({ members: [] }));
    setHandler("bots.groups.messages.list", () => ({
      messages: [groupMessageView(5, { text: "Message 5", targets: [] })],
      hasMore: false,
      hasMoreOlder: false,
      hasMoreNewer: false,
      nextAfterSequence: 5,
      latestSequence: 5,
    }));
    const sendTexts: string[] = [];
    setHandler("bots.groups.message.send", (payload) => {
      const input = payload as { readonly text: string };
      sendTexts.push(input.text);
      return {
        message: groupMessageView(6, { text: input.text, targets: [] }),
        replayed: false,
        targets: [],
        hopDepth: 0,
        nextHopDepth: 0,
        loopStopped: false,
        turnGeneration: 0,
      };
    });
    setHandler("bots.chats.list", () => ({ chats: [] }));
    configureComponentMocks({ botList: { bots: [makeBotSummary()] } });
    const originalSubscribe = botGroupDrafts.subscribe;
    let holdStoreNotifications = false;
    const heldListeners = new Set<() => void>();
    botGroupDrafts.subscribe = (listener) => {
      const gated = () => {
        if (holdStoreNotifications) {
          heldListeners.add(listener);
          return;
        }
        listener();
      };
      return originalSubscribe(gated);
    };
    try {
      const mounted = await mount(
        createElement(BotGroupRoomView, {
          environmentId: ENVIRONMENT_ID,
          groupId: "group-1",
          requestedThreadId: "thread-1",
          active: true,
          onBack: () => {},
          onSelectTopic: () => {},
        }),
      );
      await mounted.flush();
      await changeInput(groupMessageInput(mounted.host), "Rendered draft");
      holdStoreNotifications = true;
      mocks.flushEditorInput = ({ onChangeText }) => {
        onChangeText?.("Final native draft");
        return Promise.resolve(true);
      };
      await act(async () => {
        byLabel(mounted.host, "Send").click();
      });
      await mounted.flush();
      holdStoreNotifications = false;
      await act(async () => {
        for (const listener of heldListeners) listener();
        heldListeners.clear();
      });
      await mounted.flush();
      expect(sendTexts).toEqual(["Final native draft"]);
      expect(groupMessageInput(mounted.host)?.value).toBe("");
    } finally {
      botGroupDrafts.subscribe = originalSubscribe;
    }
  });

  it("keeps a later draft edit when the sent text clears and joins a double tap", async () => {
    setHandler("bots.groups.list", () => ({ groups: [groupView()] }));
    setHandler("bots.groups.threads.list", () => ({
      threads: [groupThreadView()],
      nextCursor: null,
    }));
    setHandler("bots.groups.members.list", () => ({ members: [] }));
    setHandler("bots.groups.messages.list", () => ({
      messages: [groupMessageView(5, { text: "Message 5", targets: [] })],
      hasMore: false,
      hasMoreOlder: false,
      hasMoreNewer: false,
      nextAfterSequence: 5,
      latestSequence: 5,
    }));
    const sendDeferred = deferred<Record<string, unknown>>();
    let sendCalls = 0;
    setHandler("bots.groups.message.send", (payload) => {
      sendCalls += 1;
      void payload;
      return sendDeferred.promise;
    });
    setHandler("bots.chats.list", () => ({ chats: [] }));
    configureComponentMocks({ botList: { bots: [makeBotSummary()] } });
    const mounted = await mount(
      createElement(BotGroupRoomView, {
        environmentId: ENVIRONMENT_ID,
        groupId: "group-1",
        requestedThreadId: "thread-1",
        active: true,
        onBack: () => {},
        onSelectTopic: () => {},
      }),
    );
    await mounted.flush();
    await changeInput(groupMessageInput(mounted.host), "Initial draft");
    await act(async () => {
      const send = byLabel(mounted.host, "Send");
      send.click();
      send.click();
    });
    await mounted.flush();
    expect(sendCalls).toBe(1);
    botGroupDrafts.setText(
      { environmentId: ENVIRONMENT_ID, groupId: "group-1", threadId: "thread-1" },
      "Later edit",
    );
    sendDeferred.resolve({
      message: groupMessageView(6, { text: "Initial draft", targets: [] }),
      replayed: false,
      targets: [],
      hopDepth: 0,
      nextHopDepth: 0,
      loopStopped: false,
      turnGeneration: 0,
    });
    await mounted.flush();
    expect(groupMessageInput(mounted.host)?.value).toBe("Later edit");
  });

  it("clears the send lock and drops a stale failure after switching topics", async () => {
    setHandler("bots.groups.list", () => ({ groups: [groupView()] }));
    setHandler("bots.groups.threads.list", () => ({
      threads: [groupThreadView(), groupThreadView({ id: "thread-2", title: "Next topic" })],
      nextCursor: null,
    }));
    setHandler("bots.groups.members.list", () => ({ members: [] }));
    setHandler("bots.groups.messages.list", () => ({
      messages: [],
      hasMore: false,
      hasMoreOlder: false,
      hasMoreNewer: false,
      nextAfterSequence: 0,
      latestSequence: 0,
    }));
    const sendOne = deferred<Record<string, unknown>>();
    const sentThreads: string[] = [];
    setHandler("bots.groups.message.send", (payload) => {
      const threadId = (payload as { readonly threadId: string }).threadId;
      sentThreads.push(threadId);
      if (threadId === "thread-1") return sendOne.promise;
      return {
        message: groupMessageView(1, { threadId, text: "Topic two send", targets: [] }),
        replayed: false,
        targets: [],
        hopDepth: 0,
        nextHopDepth: 0,
        loopStopped: false,
        turnGeneration: 0,
      };
    });
    setHandler("bots.chats.list", () => ({ chats: [] }));
    configureComponentMocks({ botList: { bots: [makeBotSummary()] } });
    const props = {
      environmentId: ENVIRONMENT_ID,
      groupId: "group-1",
      active: true,
      onBack: () => {},
      onSelectTopic: () => {},
    };
    const mounted = await mount(
      createElement(BotGroupRoomView, { ...props, requestedThreadId: "thread-1" }),
    );
    await mounted.flush();
    await changeInput(groupMessageInput(mounted.host), "Topic one send");
    await act(async () => {
      byLabel(mounted.host, "Send").click();
    });
    await mounted.flush();
    expect(sentThreads).toEqual(["thread-1"]);

    await mounted.rerender(
      createElement(BotGroupRoomView, { ...props, requestedThreadId: "thread-2" }),
    );
    await mounted.flush();
    await changeInput(groupMessageInput(mounted.host), "Topic two send");
    await act(async () => {
      byLabel(mounted.host, "Send").click();
    });
    await mounted.flush();
    expect(sentThreads).toEqual(["thread-1", "thread-2"]);

    sendOne.reject(new Error("Topic one failed"));
    await mounted.flush();
    expect(mounted.host.textContent).not.toContain("Topic one failed");
  });

  it("joins identical-text send across A -> B -> A and applies the message on return", async () => {
    setHandler("bots.groups.list", () => ({ groups: [groupView()] }));
    setHandler("bots.groups.threads.list", () => ({
      threads: [groupThreadView()],
      nextCursor: null,
    }));
    setHandler("bots.groups.members.list", () => ({ members: [] }));
    setHandler("bots.groups.messages.list", () => ({
      messages: [],
      hasMore: false,
      hasMoreOlder: false,
      hasMoreNewer: false,
      nextAfterSequence: 0,
      latestSequence: 0,
    }));
    const sendGate = deferred<Record<string, unknown>>();
    let sendCalls = 0;
    setHandler("bots.groups.message.send", () => {
      sendCalls += 1;
      return sendGate.promise;
    });
    setHandler("bots.chats.list", () => ({ chats: [] }));
    configureComponentMocks({ botList: { bots: [makeBotSummary()] } });
    const otherEnvironmentId = EnvironmentId.make("env-other");
    const props = {
      groupId: "group-1",
      requestedThreadId: "thread-1",
      active: true,
      onBack: () => {},
      onSelectTopic: () => {},
    };
    const mounted = await mount(
      createElement(BotGroupRoomView, { ...props, environmentId: ENVIRONMENT_ID }),
    );
    await mounted.flush();
    await changeInput(groupMessageInput(mounted.host), "Same text");
    await act(async () => {
      byLabel(mounted.host, "Send").click();
    });
    await mounted.flush();
    expect(sendCalls).toBe(1);

    await mounted.rerender(
      createElement(BotGroupRoomView, { ...props, environmentId: otherEnvironmentId }),
    );
    await mounted.flush();
    await mounted.rerender(
      createElement(BotGroupRoomView, { ...props, environmentId: ENVIRONMENT_ID }),
    );
    await mounted.flush();
    await changeInput(groupMessageInput(mounted.host), "Same text");
    await act(async () => {
      byLabel(mounted.host, "Send").click();
    });
    await mounted.flush();
    expect(sendCalls).toBe(1);

    sendGate.resolve({
      message: groupMessageView(7, { text: "Same text", targets: [] }),
      replayed: false,
      targets: [],
      hopDepth: 0,
      nextHopDepth: 0,
      loopStopped: false,
      turnGeneration: 0,
    });
    await mounted.flush();
    expect(mounted.host.textContent).toContain("Same text");
  });

  it("follows the latest messages initially, holds position while reading earlier, preserves paging, and resets on topic switch", async () => {
    setHandler("bots.groups.list", () => ({ groups: [groupView()] }));
    setHandler("bots.groups.threads.list", () => ({
      threads: [groupThreadView(), groupThreadView({ id: "thread-2", title: "Next topic" })],
      nextCursor: null,
    }));
    setHandler("bots.groups.members.list", () => ({
      members: [
        {
          groupId: "group-1",
          botId: String(BOT_ID),
          machineId: "local",
          handle: "Alpha",
          sessionId: null,
          mentionKey: "@alpha",
          active: true,
          joinedAt: SNAPSHOT_TIMESTAMP,
          leftAt: null,
        },
      ],
    }));
    setHandler("bots.groups.messages.list", (payload) => {
      const input = payload as { readonly threadId: string; readonly beforeSequence?: number };
      if (input.threadId === "thread-2") {
        return {
          messages: [
            groupMessageView(1, {
              id: "m-t2",
              groupId: "group-1",
              threadId: "thread-2",
              text: "Other topic message",
              targets: [],
            }),
          ],
          hasMore: false,
          hasMoreOlder: false,
          hasMoreNewer: false,
          nextAfterSequence: 1,
          latestSequence: 1,
        };
      }
      if (input.beforeSequence !== undefined) {
        return {
          messages: [
            groupMessageView(3, {
              id: "m-3",
              groupId: "group-1",
              threadId: "thread-1",
              text: "Older message",
            }),
          ],
          hasMore: false,
          hasMoreOlder: false,
          hasMoreNewer: false,
          nextAfterSequence: 5,
          latestSequence: 5,
        };
      }
      return {
        messages: [
          groupMessageView(5, {
            id: "m-5",
            groupId: "group-1",
            threadId: "thread-1",
            text: "Message 5",
          }),
        ],
        hasMore: true,
        hasMoreOlder: true,
        hasMoreNewer: false,
        nextAfterSequence: 5,
        latestSequence: 5,
      };
    });
    setHandler("bots.chats.list", () => ({ chats: [] }));
    configureComponentMocks({ botList: { bots: [makeBotSummary()] } });
    const onSelectTopic = vi.fn();
    const props = {
      environmentId: ENVIRONMENT_ID,
      groupId: "group-1",
      active: true,
      onBack: () => {},
      onSelectTopic,
    };
    const mounted = await mount(
      createElement(BotGroupRoomView, { ...props, requestedThreadId: null }),
    );
    await mounted.flush();
    expect(mounted.host.textContent).toContain("Message 5");
    const messageFeed = () => mounted.host.querySelector('[data-testid="bot-group-messages"]');
    expect(mocks.scrollCalls).toEqual([]);
    await emitContentSize(messageFeed(), 320, 1200);
    expect(mocks.scrollCalls).toEqual([{ type: "end", animated: false }]);

    mocks.scrollCalls = [];
    await emitScroll(messageFeed(), { y: 0, contentHeight: 1200, viewportHeight: 500 });
    await emitContentSize(messageFeed(), 320, 1360);
    expect(mocks.scrollCalls).toEqual([]);

    await click(byText(mounted.host, "Load earlier"));
    expect(mounted.host.textContent).toContain("Older message");
    await emitContentSize(messageFeed(), 320, 1760);
    expect(mocks.scrollCalls).toEqual([]);

    await emitScroll(messageFeed(), { y: 1260, contentHeight: 1760, viewportHeight: 500 });
    await emitContentSize(messageFeed(), 320, 1900);
    expect(mocks.scrollCalls).toEqual([{ type: "end", animated: false }]);

    mocks.scrollCalls = [];
    await click(byText(mounted.host, "Next topic"));
    expect(onSelectTopic).toHaveBeenLastCalledWith("thread-2");
    await mounted.rerender(
      createElement(BotGroupRoomView, { ...props, requestedThreadId: "thread-2" }),
    );
    await mounted.flush();
    expect(mounted.host.textContent).toContain("Other topic message");
    await emitContentSize(messageFeed(), 320, 600);
    expect(mocks.scrollCalls).toEqual([{ type: "end", animated: false }]);
  });

  it("leaves an existing empty room unchanged until Start topic is pressed", async () => {
    setHandler("bots.groups.list", () => ({ groups: [groupView()] }));
    setHandler("bots.groups.threads.list", () => ({ threads: [], nextCursor: null }));
    setHandler("bots.groups.members.list", () => ({ members: [] }));
    setHandler("bots.groups.messages.list", () => ({
      messages: [],
      hasMore: false,
      hasMoreOlder: false,
      hasMoreNewer: false,
      nextAfterSequence: 0,
      latestSequence: 0,
    }));
    const topicInputs: unknown[] = [];
    let topicAttempt = 0;
    setHandler("bots.groups.thread.new", (payload) => {
      topicAttempt += 1;
      topicInputs.push(payload);
      if (topicAttempt === 1) throw new Error("offline");
      return { thread: groupThreadView({ id: "thread-general", title: "General" }) };
    });
    configureComponentMocks({ botList: { bots: [makeBotSummary()] } });
    const onSelectTopic = vi.fn();
    const mounted = await mount(
      createElement(BotGroupRoomView, {
        environmentId: ENVIRONMENT_ID,
        groupId: "group-1",
        requestedThreadId: null,
        active: true,
        onBack: () => {},
        onSelectTopic,
      }),
    );
    expect(callsFor("bots.groups.thread.new")).toHaveLength(0);
    expect(mounted.host.textContent).toContain("No topics yet");
    expect(mounted.host.textContent).toContain(
      "Existing rooms stay unchanged until you start one.",
    );
    expect(groupMessageInput(mounted.host)).toBeNull();
    await click(byText(mounted.host, "Start topic"));
    expect(topicInputs).toEqual([{ groupId: "group-1", title: "General" }]);
    expect(mounted.host.textContent).toContain("offline");
    await click(byText(mounted.host, "Start topic"));
    expect(topicInputs).toEqual([
      { groupId: "group-1", title: "General" },
      { groupId: "group-1", title: "General" },
    ]);
    expect(onSelectTopic).toHaveBeenCalledWith("thread-general");
    expect(groupMessageInput(mounted.host)).not.toBeNull();
  });

  it("inserts authoritative mention keys only into the selected environment, room and topic draft", async () => {
    const memberFor = (groupId: string, mentionKey: string) => ({
      groupId,
      botId: String(BOT_ID),
      machineId: "local",
      handle: "Alpha",
      sessionId: null,
      mentionKey,
      active: true,
      joinedAt: SNAPSHOT_TIMESTAMP,
      leftAt: null,
    });
    const roomAGroup = groupView({
      id: "group-room-a",
      name: "Room A",
      members: [memberFor("group-room-a", "@ops-alpha")],
      memberBotIds: [BOT_ID],
    });
    const roomBGroup = groupView({
      id: "group-room-b",
      name: "Room B",
      members: [memberFor("group-room-b", "@ops-beta")],
      memberBotIds: [BOT_ID],
    });
    const threadFor = (groupId: string, threadId: string) =>
      groupThreadView({ id: threadId, groupId, title: threadId });
    setHandler("bots.groups.list", (_payload, environmentId) => ({
      groups: environmentId === String(ENVIRONMENT_ID) ? [roomAGroup, roomBGroup] : [roomAGroup],
    }));
    setHandler("bots.groups.threads.list", (payload) => {
      const groupId = (payload as { readonly groupId: string }).groupId;
      if (groupId === "group-room-a") {
        return {
          threads: [threadFor(groupId, "thread-a1"), threadFor(groupId, "thread-a2")],
          nextCursor: null,
        };
      }
      return { threads: [threadFor(groupId, "thread-b1")], nextCursor: null };
    });
    setHandler("bots.groups.members.list", (payload) => {
      const groupId = (payload as { readonly groupId: string }).groupId;
      return {
        members: [memberFor(groupId, groupId === "group-room-a" ? "@ops-alpha" : "@ops-beta")],
      };
    });
    setHandler("bots.groups.messages.list", () => ({
      messages: [],
      hasMore: false,
      hasMoreOlder: false,
      hasMoreNewer: false,
      nextAfterSequence: 0,
      latestSequence: 0,
    }));
    const mountRoom = async (input: {
      readonly environmentId: EnvironmentId;
      readonly groupId: string;
      readonly threadId: string;
    }) => {
      configureComponentMocks({
        botList: { bots: [makeBotSummary({ name: "Alpha" })] },
      });
      const mounted = await mount(
        createElement(BotGroupRoomView, {
          environmentId: input.environmentId,
          groupId: input.groupId,
          requestedThreadId: input.threadId,
          active: true,
          onBack: () => {},
          onSelectTopic: () => {},
        }),
      );
      await mounted.flush();
      return mounted;
    };

    const roomATopicOne = await mountRoom({
      environmentId: ENVIRONMENT_ID,
      groupId: "group-room-a",
      threadId: "thread-a1",
    });
    expect(groupMessageInput(roomATopicOne.host)?.value).toBe("");
    await focusEditor(groupMessageInput(roomATopicOne.host));
    await changeInput(groupMessageInput(roomATopicOne.host), "@");
    await click(byLabel(roomATopicOne.host, "Mention Alpha"));
    expect(groupMessageInput(roomATopicOne.host)?.value).toBe("@ops-alpha ");
    await roomATopicOne.unmount();

    const roomATopicTwo = await mountRoom({
      environmentId: ENVIRONMENT_ID,
      groupId: "group-room-a",
      threadId: "thread-a2",
    });
    expect(groupMessageInput(roomATopicTwo.host)?.value).toBe("");
    await focusEditor(groupMessageInput(roomATopicTwo.host));
    await changeInput(groupMessageInput(roomATopicTwo.host), "@");
    await click(byLabel(roomATopicTwo.host, "Mention Alpha"));
    expect(groupMessageInput(roomATopicTwo.host)?.value).toBe("@ops-alpha ");
    await roomATopicTwo.unmount();

    const roomB = await mountRoom({
      environmentId: ENVIRONMENT_ID,
      groupId: "group-room-b",
      threadId: "thread-b1",
    });
    expect(groupMessageInput(roomB.host)?.value).toBe("");
    await focusEditor(groupMessageInput(roomB.host));
    await changeInput(groupMessageInput(roomB.host), "@");
    await click(byLabel(roomB.host, "Mention Alpha"));
    expect(groupMessageInput(roomB.host)?.value).toBe("@ops-beta ");
    await roomB.unmount();

    const otherEnvironment = await mountRoom({
      environmentId: OTHER_ENVIRONMENT_ID,
      groupId: "group-room-a",
      threadId: "thread-a1",
    });
    expect(groupMessageInput(otherEnvironment.host)?.value).toBe("");
    await focusEditor(groupMessageInput(otherEnvironment.host));
    await changeInput(groupMessageInput(otherEnvironment.host), "@");
    await click(byLabel(otherEnvironment.host, "Mention Alpha"));
    expect(groupMessageInput(otherEnvironment.host)?.value).toBe("@ops-alpha ");
    await otherEnvironment.unmount();

    const restored = await mountRoom({
      environmentId: ENVIRONMENT_ID,
      groupId: "group-room-a",
      threadId: "thread-a1",
    });
    expect(groupMessageInput(restored.host)?.value).toBe("@ops-alpha ");
  });

  it("hides Stop without pending replies and preserves a failed draft for idempotent retry", async () => {
    let attempts = 0;
    setHandler("bots.groups.list", () => ({ groups: [groupView()] }));
    setHandler("bots.groups.threads.list", () => ({
      threads: [groupThreadView()],
      nextCursor: null,
    }));
    setHandler("bots.groups.members.list", () => ({
      members: [
        {
          groupId: "group-1",
          botId: String(BOT_ID),
          machineId: "local",
          handle: "Alpha",
          sessionId: null,
          mentionKey: "@alpha",
          active: true,
          joinedAt: SNAPSHOT_TIMESTAMP,
          leftAt: null,
        },
      ],
    }));
    setHandler("bots.groups.messages.list", () => ({
      messages: [groupMessageView(5, { text: "Message 5", targets: [] })],
      hasMore: false,
      hasMoreOlder: false,
      hasMoreNewer: false,
      nextAfterSequence: 5,
      latestSequence: 5,
    }));
    setHandler("bots.groups.message.send", () => {
      attempts += 1;
      if (attempts === 1) throw new Error("offline");
      return {
        message: groupMessageView(6, { text: "Retry me", targets: [] }),
        replayed: false,
        targets: [],
        hopDepth: 0,
        nextHopDepth: 0,
        loopStopped: false,
        turnGeneration: 0,
      };
    });
    setHandler("bots.chats.list", () => ({ chats: [] }));
    configureComponentMocks({ botList: { bots: [makeBotSummary()] } });
    const mounted = await mount(
      createElement(BotGroupRoomView, {
        environmentId: ENVIRONMENT_ID,
        groupId: "group-1",
        requestedThreadId: "thread-1",
        active: true,
        onBack: () => {},
        onSelectTopic: () => {},
      }),
    );
    await mounted.flush();
    expect(mounted.host.querySelector('[aria-label="Stop replies"]')).toBeNull();
    await changeInput(groupMessageInput(mounted.host), "Retry me");
    await click(byLabel(mounted.host, "Send"));
    await mounted.flush();
    expect(attempts).toBe(1);
    expect(groupMessageInput(mounted.host)?.value).toBe("Retry me");
    expect(mounted.host.textContent).toContain("offline");
    await click(byText(mounted.host, "Retry sending"));
    await mounted.flush();
    expect(attempts).toBe(2);
    const sent = callsFor("bots.groups.message.send").map(
      (call) => call.payload as { readonly clientRequestId: string; readonly text: string },
    );
    expect(sent).toHaveLength(2);
    expect(sent[0]?.clientRequestId).toBe(sent[1]?.clientRequestId);
    expect(groupMessageInput(mounted.host)?.value).toBe("");
  });

  it("renders automation rows with zone labels, once schedules and curated time zones", async () => {
    const zone = "America/Los_Angeles";
    const zoneLabel = friendlyTimeZoneLabel(zone);
    const automation = {
      automationId: "automation-1",
      botId: String(BOT_ID),
      name: "Morning digest",
      description: null,
      schedule: "0 9 * * *",
      timeZone: zone,
      enabled: true,
      status: "active",
      config: { prompt: "Summarize" },
      nextRunAt: SNAPSHOT_TIMESTAMP,
      lastRunAt: null,
    };
    const onceAt = "2026-12-25T09:00:00.000Z";
    const onceAutomation = {
      automationId: "automation-2",
      botId: String(BOT_ID),
      name: "Ship once",
      description: null,
      schedule: null,
      eventSource: null,
      onceAt,
      timeZone: "UTC",
      enabled: true,
      status: "active",
      config: { prompt: "Ship it" },
      nextRunAt: SNAPSHOT_TIMESTAMP,
      lastRunAt: null,
    };
    configureComponentMocks({
      home: { automations: [automation, onceAutomation] },
    });
    const mounted = await mountBotSection("automations");
    const automationsCard = cardForText(mounted.host, "Automations");
    const digestRow = rowForText(automationsCard, "Morning digest", { minButtons: 3 });
    expect(digestRow.textContent).toContain("Every day at 9:00 AM");
    expect(digestRow.textContent).toContain(zoneLabel);
    expect(digestRow.textContent?.split(zoneLabel)).toHaveLength(2);
    expect(digestRow.textContent).not.toContain(zone);

    const onceRow = rowForText(automationsCard, "Ship once", { minButtons: 3 });
    expect(onceRow.textContent).toContain(
      humanizeBotSchedule(`once:${onceAt}`, "UTC", { includeTimeZone: false }),
    );
    expect(onceRow.querySelector('[aria-label="Edit"]')).not.toBeNull();
    await click(onceRow.querySelector('[aria-label="Edit"]'));
    expect(mounted.host.textContent).toContain("Runs once");

    const detectedLabel = friendlyTimeZoneLabel(defaultAutomationTimeZone());
    expect(buttonsByText(mounted.host, detectedLabel).length).toBeGreaterThan(0);
    const timeZoneCard = cardForText(mounted.host, "Time zone");
    await click(byLabel(timeZoneCard, "Custom"));
    const customInput = inputByLabel(timeZoneCard, "Automation custom time zone");
    expect(customInput).not.toBeNull();
    await changeInput(customInput, "Not/AZone");
    expect(mounted.host.textContent).toContain("Enter a valid IANA time zone, such as UTC.");
  });

  it("renders folder filters, pin/folder settings, the folder-add disclosure and 44pt folder actions", async () => {
    const updateBotProfile = vi.fn(async () => ({
      ok: true as const,
      value: { bot: botHomeFixture().bot },
    }));
    const upsertFolder = vi.fn(async () => ({ ok: true as const, value: {} }));
    const deleteFolder = vi.fn(async () => null);
    configureComponentMocks({
      home: { updateBotProfile },
      botList: {
        bots: [makeBotSummary({ folderId: BotFolderId.make("f-work") })],
        folders: [
          { folderId: "f-work", name: "Work", position: 0, collapsed: false },
          { folderId: "f-personal", name: "Personal", position: 1, collapsed: false },
        ],
        upsertFolder,
        deleteFolder,
      },
    });
    const mounted = await mountBotSection("organization");
    const foldersCard = () => mounted.host;
    expect(foldersCard().textContent).toContain("Pinning");
    expect(foldersCard().textContent).toContain("Pin this bot");
    expect(foldersCard().textContent).toContain("No folder");
    expect(foldersCard().textContent).toContain("Manage folders");
    expect(foldersCard().textContent).toContain("Work");
    expect(foldersCard().textContent).toContain("Personal");
    expect(inputByLabel(foldersCard(), "New folder name")).toBeNull();

    const pinSwitch = byLabel(foldersCard(), "Pin this bot");
    expect(pinSwitch.getAttribute("role")).toBe("switch");
    await click(pinSwitch);
    expect(updateBotProfile).toHaveBeenCalledWith({ pinned: true });

    const newFolderButton = () => byText(foldersCard(), "New folder");
    expect(newFolderButton().querySelector('[data-class*="min-h-14"]')).not.toBeNull();
    await click(newFolderButton());
    expect(inputByLabel(foldersCard(), "New folder name")).not.toBeNull();
    for (const label of ["Create", "Cancel"]) {
      const button = byText(foldersCard(), label);
      expect(button.querySelector('[data-class*="min-h-14"]')).not.toBeNull();
    }
    await click(byText(foldersCard(), "Cancel"));
    expect(inputByLabel(foldersCard(), "New folder name")).toBeNull();
    expect(upsertFolder).not.toHaveBeenCalled();

    await click(newFolderButton());
    expect(inputByLabel(foldersCard(), "New folder name")).not.toBeNull();
    await changeInput(inputByLabel(foldersCard(), "New folder name"), "Ops");
    await click(byText(foldersCard(), "Create"));
    expect(upsertFolder).toHaveBeenCalledWith({ name: "Ops" });
    expect(inputByLabel(foldersCard(), "New folder name")).toBeNull();
    expect(foldersCard().textContent).toContain("Folder created.");

    await click(byLabel(foldersCard(), "Work"));
    expect(updateBotProfile).toHaveBeenLastCalledWith({ folderId: "f-work" });
    await click(byLabel(foldersCard(), "No folder"));
    expect(updateBotProfile).toHaveBeenLastCalledWith({ folderId: null });

    for (const name of ["Work", "Personal"]) {
      const trigger = byLabel(foldersCard(), `Actions for ${name}`);
      expect(trigger.getAttribute("data-class")).toContain("min-h-11");
      expect(trigger.getAttribute("data-class")).toContain("min-w-11");
    }
    for (const label of ["Rename", "Delete"]) {
      expect(byText(foldersCard(), label)).toBeDefined();
    }

    await click(byText(foldersCard(), "Rename"));
    expect(mocks.promptRequests.at(-1)?.title).toBe("Rename folder");
    await act(async () => {
      mocks.promptRequests.at(-1)?.onConfirm(" Focus ");
    });
    await flushMicrotasks();
    expect(upsertFolder).toHaveBeenLastCalledWith({ folderId: "f-work", name: "Focus" });

    await click(byText(foldersCard(), "Delete"));
    expect(mocks.confirmRequests.at(-1)?.title).toBe("Delete Work?");
    await act(async () => {
      mocks.confirmRequests.at(-1)?.onConfirm();
    });
    await flushMicrotasks();
    expect(deleteFolder).toHaveBeenCalledWith("f-work");
  });

  it("renders shared plain-language status labels and action recheck wiring", async () => {
    const recheckAction = vi.fn(async () => null);
    const item = {
      itemId: "item-1",
      botId: BOT_ID,
      chatId: "chat-home",
      number: 1,
      title: "Ship fix",
      status: "working",
      version: 1,
      lastActivityAt: SNAPSHOT_TIMESTAMP,
      createdAt: SNAPSHOT_TIMESTAMP,
      updatedAt: SNAPSHOT_TIMESTAMP,
      closedAt: null,
    };
    configureComponentMocks({
      home: {
        recheckAction,
        items: [item],
        connectorAccounts: [
          {
            accountId: "telegram-1",
            botId: BOT_ID,
            platform: "telegram",
            externalAccountId: "tg-42",
            displayName: "Release bot",
            status: "paired",
            updatedAt: SNAPSHOT_TIMESTAMP,
          },
        ],
        actions: [actionTrace(ENVIRONMENT_ID)],
        waits: [
          {
            waitId: "wait-approval",
            botId: BOT_ID,
            kind: "approval",
            status: "active",
            version: 1,
            resolution: null,
            resolvedAt: null,
            decision: null,
          },
        ],
        now: {
          needsYou: 1,
          working: 1,
          needs: [{ key: "wait:wait-approval", kind: "approval", title: "Approve?", chatId: null }],
          passiveWaits: [],
        },
      },
    });
    const home = await mountBotHome();
    expect(home.host.textContent).toContain(botWaitKindLabel("approval"));
    const mounted = await mountBotSection("advanced");
    expect(mounted.host.textContent).toContain(botActionStatusLabel("frozen_unknown"));
    const recheck = byText(mounted.host, "Recheck");
    await click(recheck);
    expect(recheckAction).toHaveBeenCalledWith("action-1");
    const connectors = await mountBotSection("connectors");
    expect(connectors.host.textContent).toContain(botConnectorStatusLabel("paired"));
    await click(byLabel(connectors.host, "Release bot"));
    expect(connectors.host.textContent).toContain(botConnectorStatusLabel("paired"));
  });

  it("declutters the header, shows primary Home chat and Work wording, auto-hides empty sections, and keeps the idle cue calm", async () => {
    configureComponentMocks({ home: { homeChat: null, groups: [] } });
    const mounted = await mountBotHome();
    expect(mounted.host.textContent).toContain("Alpha");
    expect(mounted.host.textContent).toContain("Studio Mac");
    expect(mounted.host.textContent).toContain("Idle");
    expect(byLabel(mounted.host, "Run on, Studio Mac")).toBeDefined();
    expect(byLabel(mounted.host, "Bot settings")).toBeDefined();
    expect(byLabel(mounted.host, "More actions")).toBeDefined();
    expect(mounted.host.textContent).toContain("Home chat");
    expect(mounted.host.textContent).toContain("Not ready");
    expect(byLabelPrefix(mounted.host, "Home chat")).toBeDefined();
    expect(mounted.host.textContent).not.toContain("Needs you");
    expect(mounted.host.textContent).not.toContain("In progress");
    expect(mounted.host.textContent).not.toContain("Waiting");
    expect(mounted.host.textContent).not.toContain("Suggestions");
    expect(mounted.host.textContent).not.toContain("All quiet right now.");
    expect(mounted.host.textContent).toContain("Work");
    expect(mounted.host.textContent).toContain("No active work.");
    expect(mounted.host.textContent).toContain("Add work item");
    expect(mounted.host.textContent).not.toContain("Project");
    expect(mounted.host.textContent).toContain("Chats & group chats");
    expect(mounted.host.textContent).toContain("Manage");
    expect(mounted.host.textContent).toContain("Connect chat apps and services");
    expect(mounted.host.querySelectorAll('[role="tablist"], [role="tab"]')).toHaveLength(0);
    expect(mounted.host.querySelectorAll('[data-tone="primary"]')).toHaveLength(0);
    expect(
      allInteractive(mounted.host).some(
        (element) => element.getAttribute("aria-label") === "Groups",
      ),
    ).toBe(false);
    await click(byLabel(mounted.host, "Run on, Studio Mac"));
    expect(mounted.host.querySelector('[aria-label="Switch machine"]')).not.toBeNull();
    expect(byLabel(mounted.host, "Laptop")).toBeDefined();
  });

  it("opens a non-wait need through the row and its single Open action", async () => {
    configureComponentMocks({
      home: {
        homeChat: makeChat(ENVIRONMENT_ID),
        now: {
          needsYou: 1,
          working: 0,
          needs: [{ key: "item:item-1", kind: "decision", title: "Pick rollout", chatId: null }],
          passiveWaits: [],
        },
      },
    });
    const mounted = await mountBotHome();
    expect(mounted.host.textContent).toContain("Needs you");
    expect(mounted.host.textContent).toContain("Pick rollout");
    expect(mounted.host.textContent).toContain(botWaitKindLabel("decision"));
    const openButton = byText(mounted.host, "Open");
    expect(Number.parseFloat((openButton as HTMLElement).style.minHeight)).toBeGreaterThanOrEqual(
      44,
    );
    await click(openButton);
    expect(mocks.threadOpens).toEqual([
      { environmentId: String(ENVIRONMENT_ID), threadId: String(THREAD_ID) },
    ]);
  });

  it("renders unified In progress rows with cross-machine metadata and a 44pt Stop", async () => {
    const remoteThread = ThreadId.make("thread-remote");
    const stopWorker = vi.fn(async () => ({
      ok: true as const,
      value: {
        stopped: true,
        workerId: "worker-1",
        threadId: THREAD_ID,
        runId: RunId.make("run-1"),
        status: "interrupted" as const,
      },
    }));
    configureComponentMocks({
      home: {
        stopWorker,
        workerIds: {
          [`${String(ENVIRONMENT_ID)}:${String(THREAD_ID)}`]: "worker-1",
          [`${String(OTHER_ENVIRONMENT_ID)}:${String(remoteThread)}`]: "worker-2",
        },
        workers: [
          {
            botId: BOT_ID,
            environmentId: ENVIRONMENT_ID,
            threadId: THREAD_ID,
            title: "Fix login regression",
            controlState: "bot_managed",
            controlVersion: 1,
            status: "running",
            latestRunId: "run-1",
          },
          {
            botId: BOT_ID,
            environmentId: OTHER_ENVIRONMENT_ID,
            threadId: remoteThread,
            title: "Check payment timeout",
            controlState: "bot_managed",
            controlVersion: 1,
            status: "running",
            latestRunId: "run-2",
          },
        ],
        coordinatorStatus: coordinatorState({
          activeMachineId: String(ENVIRONMENT_ID),
          activeEpoch: 1,
          status: "active",
        }),
        now: {
          needsYou: 0,
          working: 2,
          needs: [],
          passiveWaits: [{ key: "wait:pr", label: "PR #421 · Waiting for CI", chatId: null }],
        },
      },
    });
    const mounted = await mountBotHome();
    expect(mounted.host.textContent).toContain("2 in progress");
    expect(mounted.host.textContent).toContain("Fix login regression");
    expect(mounted.host.textContent).toContain("Check payment timeout");
    expect(mounted.host.textContent).toContain("Worker · Laptop");
    expect(mounted.host.textContent).not.toContain("Bot · Studio Mac");
    expect(mounted.host.textContent).not.toContain("Running");
    expect(mounted.host.textContent).toContain("PR #421 · Waiting for CI");
    expect(mounted.host.textContent).not.toContain("Waiting on event");
    const stopButton = byLabel(mounted.host, "Stop Fix login regression");
    expect(stopButton.getAttribute("data-class")).toContain("min-h-11");
    expect(stopButton.getAttribute("data-class")).toContain("min-w-11");
    await click(stopButton);
    expect(stopWorker).toHaveBeenCalledWith({
      botId: BOT_ID,
      workerId: "worker-1",
      environmentId: ENVIRONMENT_ID,
      threadId: THREAD_ID,
    });
    await click(byLabel(mounted.host, "Open Fix login regression, Working"));
    expect(mocks.threadOpens).toContainEqual({
      environmentId: String(ENVIRONMENT_ID),
      threadId: String(THREAD_ID),
    });
  });

  it("opens the primary Home chat and unifies Chats with side chat, archived history, reset confirmation, and rooms", async () => {
    const homeChat = makeChat(ENVIRONMENT_ID);
    const sideChat = makeChat(ENVIRONMENT_ID, {
      chatId: "chat-side",
      kind: "side",
      title: "Release notes",
      threadId: ThreadId.make("thread-side"),
    });
    const loadChatHistory = vi.fn(async () => null);
    const resetHomeChat = vi.fn(async () => null);
    const openSideChat = vi.fn(async () => ({
      ok: true as const,
      value: { chat: sideChat },
    }));
    const closeSideChat = vi.fn(async () => null);
    const ensureChatReady = vi.fn(async () => null);
    configureComponentMocks({
      home: {
        homeChat,
        sideChats: [sideChat],
        chatHistoryChatId: homeChat.chatId,
        chatHistory: [
          {
            chatId: homeChat.chatId,
            generation: 1,
            environmentId: ENVIRONMENT_ID,
            threadId: THREAD_ID,
            originEventId: "event-1",
            originSeq: 1,
            role: "assistant",
            source: "home",
            commandId: null,
            messageId: null,
            text: "Earlier reply",
            attachments: [],
            status: "complete",
            occurredAt: SNAPSHOT_TIMESTAMP,
            syncedAt: SNAPSHOT_TIMESTAMP,
            homeSeq: 1,
            homeOrderState: "assigned",
            homeSeqOrigin: "arrival",
          },
        ],
        chatHistoryLoading: false,
        chatHistoryError: null,
        loadChatHistory,
        resetHomeChat,
        openSideChat,
        closeSideChat,
        ensureChatReady,
        groups: [groupView()],
      },
    });
    const mounted = await mountBotHome();
    expect(mounted.host.textContent).toContain("Home chat");
    expect(mounted.host.textContent).toContain("Ready");
    await click(byLabelPrefix(mounted.host, "Home chat"));
    expect(mocks.threadOpens).toContainEqual({
      environmentId: String(ENVIRONMENT_ID),
      threadId: String(THREAD_ID),
    });
    expect(mounted.host.textContent).toContain("Chats & group chats");
    expect(mounted.host.textContent).toContain("Release notes");
    expect(mounted.host.textContent).toContain("Release room");
    expect(mounted.host.textContent).toContain("Group chat");
    await click(byLabelPrefix(mounted.host, "Release room"));
    expect(mocks.navigations.at(-1)).toEqual({
      name: "BotGroupRoom",
      params: {
        environmentId: String(ENVIRONMENT_ID),
        groupId: "group-1",
      },
    });

    await click(byLabel(mounted.host, "Reset home chat"));
    expect(mocks.confirmRequests.at(-1)?.title).toBe("Reset home chat?");
    expect(mocks.confirmRequests.at(-1)?.destructive).toBe(true);
    await act(async () => {
      mocks.confirmRequests.at(-1)?.onConfirm();
    });
    await flushMicrotasks();
    expect(resetHomeChat).toHaveBeenCalled();

    await click(byLabel(mounted.host, "New side chat"));
    await changeInput(inputByLabel(mounted.host, "Side chat title"), "Release notes");
    await click(byText(mounted.host, "Start"));
    expect(openSideChat).toHaveBeenCalledWith("Release notes");
    expect(inputByLabel(mounted.host, "Side chat title")).toBeNull();
  });

  it("shows only rooms the current Bot actively belongs to on Home while management lists every room", async () => {
    const member = (groupId: string, overrides: Record<string, unknown> = {}) => ({
      groupId,
      botId: String(BOT_ID),
      machineId: String(ENVIRONMENT_ID),
      handle: "Alpha",
      sessionId: null,
      mentionKey: "@alpha",
      active: true,
      joinedAt: SNAPSHOT_TIMESTAMP,
      leftAt: null,
      ...overrides,
    });
    const allGroups = [
      groupView({
        id: "group-legacy-member",
        name: "Legacy member room",
        memberBotIds: [BOT_ID],
      }),
      groupView({
        id: "group-non-member",
        name: "Other bots room",
        memberBotIds: [BotId.make("bot-2")],
      }),
      groupView({
        id: "group-active-local",
        name: "Local active room",
        members: [member("group-active-local")],
        memberBotIds: [BOT_ID],
      }),
      groupView({
        id: "group-remote-member",
        name: "Remote machine room",
        members: [member("group-remote-member", { machineId: String(OTHER_ENVIRONMENT_ID) })],
        memberBotIds: [BOT_ID],
      }),
      groupView({
        id: "group-former-member",
        name: "Former member room",
        members: [member("group-former-member", { active: false })],
        memberBotIds: [],
      }),
      groupView({
        id: "group-local-alias",
        name: "Local alias room",
        members: [member("group-local-alias", { machineId: "local" })],
        memberBotIds: [BOT_ID],
      }),
      groupView({
        id: "group-unknown-membership",
        name: "Membership not listed room",
      }),
    ];
    configureComponentMocks({ home: { groups: allGroups } });
    const home = await mountBotHome();
    expect(home.host.textContent).toContain("Legacy member room");
    expect(home.host.textContent).toContain("Local active room");
    expect(home.host.textContent).toContain("Local alias room");
    expect(home.host.textContent).toContain("Membership not listed room");
    expect(home.host.textContent).not.toContain("Other bots room");
    expect(home.host.textContent).not.toContain("Remote machine room");
    expect(home.host.textContent).not.toContain("Former member room");
    await home.unmount();

    setHandler("bots.groups.list", (_payload, environmentId) => ({
      groups: environmentId === String(ENVIRONMENT_ID) ? allGroups : [],
    }));
    const management = await mountBotSection("groups");
    await management.flush();
    expect(management.host.querySelector('[data-screen-title="Group chats"]')).not.toBeNull();
    expect(management.host.textContent).toContain("Legacy member room");
    expect(management.host.textContent).toContain("Other bots room");
    expect(management.host.textContent).toContain("Local active room");
    expect(management.host.textContent).toContain("Remote machine room");
    expect(management.host.textContent).toContain("Former member room");
  });

  it("keeps the work item flow available from the calm idle cue", async () => {
    const createItem = vi.fn(async () => ({ ok: true as const, value: { item: {} } }));
    configureComponentMocks({ home: { createItem } });
    const mounted = await mountBotHome();
    await click(byText(mounted.host, "Add work item"));
    const sheet = mounted.host.querySelector('[aria-label="New item"]');
    expect(sheet).not.toBeNull();
    await changeInput(inputByLabel(mounted.host, "Item title"), "Ship v2.4.1");
    await changeInput(inputByLabel(mounted.host, "Done means"), "Notes published");
    const addItem = byText(sheet!, "Add item");
    await click(addItem);
    expect(createItem).toHaveBeenCalledWith({
      title: "Ship v2.4.1",
      doneMeans: "Notes published",
    });
  });

  it("hides diagnostics behind Technical details and picks real-name threads for control and handoff", async () => {
    const inspectThreadControl = vi.fn(async () => null);
    const handOffThread = vi.fn(async () => null);
    const worker = {
      botId: BOT_ID,
      environmentId: ENVIRONMENT_ID,
      threadId: THREAD_ID,
      title: "Release worker",
      controlState: "bot_managed",
      controlVersion: 1,
      status: "running",
      latestRunId: "run-1",
    };
    configureComponentMocks({
      home: {
        inspectThreadControl,
        handOffThread,
        workers: [worker],
        workerIds: { [`${String(ENVIRONMENT_ID)}:${String(THREAD_ID)}`]: "worker-1" },
        actions: [actionTrace(ENVIRONMENT_ID, { targetThreadId: String(THREAD_ID) })],
      },
    });
    const mounted = await mountBotSection("advanced");
    try {
      const actionsCard = cardForText(mounted.host, "Actions & recovery");
      expect(actionsCard.textContent).toContain("thread.send");
      expect(actionsCard.textContent).toContain("Frozen, unknown");
      expect(actionsCard.textContent).toContain("operation-1 → action-1 → command-1 → run-1");
      expect(actionsCard.textContent).toContain("The target did not acknowledge the command.");
      expect(actionsCard.textContent).not.toContain(String(ENVIRONMENT_ID));
      expect(byText(actionsCard, "Recheck")).toBeDefined();

      const workersCard = cardForText(mounted.host, "Workers & thread control");
      expect(workersCard.textContent).toContain("Release worker");
      expect(workersCard.textContent).toContain("Bot manages this thread");
      expect(workersCard.textContent).toContain("Run status: Working");
      expect(workersCard.textContent).not.toContain("worker-1");
      expect(workersCard.textContent).not.toContain(`Thread ID: ${String(THREAD_ID)}`);
      await click(byLabel(workersCard, "Technical details for Release worker"));
      expect(workersCard.textContent).toContain(`Thread ID: ${String(THREAD_ID)}`);
      expect(workersCard.textContent).toContain("Worker ID: worker-1");

      const threadCard = cardForText(mounted.host, "Control a thread");
      expect(threadCard.textContent).toContain("Ship Android release");
      expect(threadCard.textContent).toContain("Triage CI failure");
      expect(threadCard.textContent).toContain("Untitled thread");
      expect(threadCard.textContent).not.toContain("Laptop-only work");
      expect(threadCard.textContent).not.toContain("Archived release notes");
      expect(threadCard.textContent).not.toContain("thread-shell-release");
      expect(threadCard.textContent).not.toContain("Polish bot mascot");
      await click(byLabel(threadCard, "Show all 7 threads"));
      expect(threadCard.textContent).toContain("Polish bot mascot");
      await click(byLabel(threadCard, "Show fewer threads"));
      expect(threadCard.textContent).not.toContain("Polish bot mascot");

      await changeInput(inputByLabel(threadCard, "Search available threads"), "triage");
      expect(threadCard.textContent).toContain("Triage CI failure");
      expect(threadCard.textContent).not.toContain("Ship Android release");
      await click(byLabel(threadCard, "Triage CI failure"));
      expect(threadCard.textContent).toContain("Selected: Triage CI failure");
      expect(isDisabledControl(byLabel(threadCard, "Inspect"))).toBe(false);
      await click(byLabel(threadCard, "Inspect"));
      expect(inspectThreadControl).toHaveBeenCalledWith(ThreadId.make("thread-shell-triage"));
      await click(byLabel(threadCard, "Hand off"));
      expect(handOffThread).toHaveBeenCalledWith({
        threadId: ThreadId.make("thread-shell-triage"),
        botId: String(BOT_ID),
      });

      expect(inputByLabel(mounted.host, "Thread ID for control and handoff")).toBeNull();
      await click(byLabelPrefix(mounted.host, "Manual thread ID"));
      const manualInput = inputByLabel(mounted.host, "Thread ID for control and handoff");
      expect(manualInput?.value).toBe("thread-shell-triage");
      await changeInput(manualInput, "manual-thread-id");
      expect(mounted.host.textContent).toContain("Selected: Selected thread");
    } finally {
      await mounted.unmount();
    }
  });

  it("shows Assigned to me for owner items and loads assignment detail on expand", async () => {
    const getItem = vi.fn(async () => null);
    configureComponentMocks({
      home: {
        items: [itemView({ assigneeKind: "owner", handoffStatus: "none" })],
        getItem,
      },
      botList: { bots: [makeBotSummary()] },
    });
    const mounted = await mountBotHome();
    await click(byLabel(mounted.host, "Open Ship fix"));
    await flushMicrotasks();
    expect(getItem).toHaveBeenCalledWith({ itemId: "item-1" });
    expect(mounted.host.textContent).toContain("Assignee");
    expect(mounted.host.textContent).toContain("Assigned to me");
  });

  it("reassigns a bot item to Me from the Assignee sheet", async () => {
    const reassignItem = vi.fn(async () => ({
      ok: true as const,
      value: {
        item: itemView({ assigneeKind: "owner", version: 3, assignmentVersion: 2 }),
        event: null,
        unchanged: false,
        replayed: false,
        handoffStatus: "none" as const,
        handoffError: null,
      },
    }));
    configureComponentMocks({
      home: {
        items: [itemView({ assigneeKind: "bot", version: 2 })],
        reassignItem,
      },
      botList: {
        bots: [
          makeBotSummary(),
          makeBotSummary({ id: BotId.make("bot-2"), name: "Beta" }),
          makeBotSummary({ id: BotId.make("bot-3"), name: "Paused", status: "paused" }),
          makeBotSummary({ id: BotId.make("bot-4"), name: "Archived", status: "archived" }),
        ],
      },
    });
    const mounted = await mountBotHome();
    await click(byLabel(mounted.host, "Open Ship fix"));
    expect(mounted.host.textContent).toContain("Alpha");
    await click(byLabelPrefix(mounted.host, "Assignee"));
    const sheet = mounted.host.querySelector('[aria-label="Reassign item"]');
    expect(sheet).not.toBeNull();
    expect(sheet!.textContent).toContain("Me");
    expect(sheet!.textContent).toContain("Beta");
    expect(sheet!.textContent).not.toContain("Paused");
    expect(sheet!.textContent).not.toContain("Archived");
    await click(byLabel(sheet!, "Me"));
    await click(byLabel(sheet!, "Reassign"));
    expect(reassignItem).toHaveBeenCalledWith({
      itemId: "item-1",
      expectedVersion: 2,
      target: { kind: "owner" },
    });
    expect(mounted.host.querySelector('[aria-label="Reassign item"]')).toBeNull();
  });

  it("reassigns A to B with a handoff note and only open home or side target chats", async () => {
    const betaId = BotId.make("bot-2");
    const loadReassignTargetChats = vi.fn(async (targetBotId: string) => {
      expect(targetBotId).toBe("bot-2");
      return {
        ok: true as const,
        value: {
          chats: [
            makeChat(ENVIRONMENT_ID, {
              chatId: "chat-b-home",
              botId: betaId,
              kind: "home",
              title: "Beta home",
              status: "open",
            }),
            makeChat(ENVIRONMENT_ID, {
              chatId: "chat-side",
              botId: betaId,
              kind: "side",
              title: "Release notes",
              status: "open",
            }),
            makeChat(ENVIRONMENT_ID, {
              chatId: "chat-external",
              botId: betaId,
              kind: "external",
              title: "External topic",
              status: "open",
            }),
            makeChat(ENVIRONMENT_ID, {
              chatId: "chat-group",
              botId: betaId,
              kind: "group",
              title: "Group room",
              status: "open",
            }),
            makeChat(ENVIRONMENT_ID, {
              chatId: "chat-closed-side",
              botId: betaId,
              kind: "side",
              title: "Closed side",
              status: "closed",
            }),
            makeChat(ENVIRONMENT_ID, {
              chatId: "chat-archived-side",
              botId: betaId,
              kind: "side",
              title: "Archived side",
              status: "archived",
            }),
          ],
        },
      };
    });
    const reassignItem = vi.fn(async () => null);
    configureComponentMocks({
      home: {
        items: [itemView({ assigneeKind: "bot", version: 3 })],
        loadReassignTargetChats,
        reassignItem,
      },
      botList: {
        bots: [
          makeBotSummary(),
          makeBotSummary({ id: betaId, name: "Beta" }),
          makeBotSummary({ id: BotId.make("bot-3"), name: "Paused", status: "paused" }),
        ],
      },
    });
    const mounted = await mountBotHome();
    await click(byLabel(mounted.host, "Open Ship fix"));
    await click(byLabelPrefix(mounted.host, "Assignee"));
    const sheet = mounted.host.querySelector('[aria-label="Reassign item"]');
    expect(sheet).not.toBeNull();
    expect(sheet!.textContent).not.toContain("Paused");
    await click(byLabel(sheet!, "Beta"));
    await changeInput(inputByLabel(mounted.host, "Handoff note"), "Please take over");
    await click(byLabel(sheet!, "Target chat"));
    await flushMicrotasks();
    expect(loadReassignTargetChats).toHaveBeenCalledWith("bot-2");
    expect(sheet!.textContent).toContain("Beta home");
    expect(sheet!.textContent).toContain("Release notes");
    expect(sheet!.textContent).not.toContain("External topic");
    expect(sheet!.textContent).not.toContain("Group room");
    expect(sheet!.textContent).not.toContain("Closed side");
    expect(sheet!.textContent).not.toContain("Archived side");
    await click(byLabel(sheet!, "Release notes"));
    await click(byLabel(sheet!, "Reassign"));
    expect(reassignItem).toHaveBeenCalledWith({
      itemId: "item-1",
      expectedVersion: 3,
      target: { kind: "bot", botId: "bot-2", chatId: "chat-side" },
      note: "Please take over",
    });
  });

  it("renders localized handoff notification status text and handoff errors", async () => {
    configureComponentMocks({
      home: {
        items: [
          itemView({
            itemId: "item-1",
            title: "Waiting item",
            handoffStatus: "waiting_to_notify",
          }),
          itemView({ itemId: "item-2", title: "Second item", handoffStatus: "notified" }),
          itemView({
            itemId: "item-3",
            title: "Pending item",
            handoffStatus: "pending_delivery",
            handoffError: "handoff_action_missing",
          }),
        ],
      },
      botList: { bots: [makeBotSummary()] },
    });
    const mounted = await mountBotHome();
    await click(byLabel(mounted.host, "Open Waiting item"));
    await click(byLabel(mounted.host, "Open Second item"));
    await click(byLabel(mounted.host, "Open Pending item"));
    const text = mounted.host.textContent ?? "";
    expect(text).toContain("Reassigned, waiting to notify");
    expect(text).toContain("Notified");
    expect(text).toContain("Notification pending");
    expect(text).toContain("handoff_action_missing");
  });

  it("renders assignment events timeline and legacy alias in item detail", async () => {
    const event = assignmentEventView({ note: "Carry over context" });
    const getItem = vi.fn(async () => ({
      ok: true as const,
      value: { item: itemView(), movedFrom: null, assignmentEvents: [event] },
    }));
    configureComponentMocks({
      home: {
        items: [
          itemView({
            legacyAliases: [{ botId: "bot-a", botName: "Planner", number: 4 }],
          }),
        ],
        getItem,
      },
      botList: {
        bots: [makeBotSummary(), makeBotSummary({ id: BotId.make("bot-b"), name: "Beta" })],
      },
    });
    const mounted = await mountBotHome();
    await click(byLabel(mounted.host, "Open Ship fix"));
    await flushMicrotasks();
    expect(getItem).toHaveBeenCalledWith({ itemId: "item-1" });
    const text = mounted.host.textContent ?? "";
    expect(text).toContain("From Planner#4");
    expect(text).toContain("Reassigned from Alpha to Beta");
    expect(text).toContain("Carry over context");
  });

  it("shows concrete reassign blocker errors inline and keeps the sheet open", async () => {
    const blocker = "Target bot Beta is paused; resume it before assigning work to it.";
    const reassignItem = vi.fn(async () => ({
      ok: false as const,
      error: {
        message: blocker,
        disabled: false,
        conflict: { code: "target_bot_paused", message: blocker },
      },
    }));
    configureComponentMocks({
      home: { items: [itemView({ assigneeKind: "bot", version: 2 })], reassignItem },
      botList: {
        bots: [makeBotSummary(), makeBotSummary({ id: BotId.make("bot-2"), name: "Beta" })],
      },
    });
    const mounted = await mountBotHome();
    await click(byLabel(mounted.host, "Open Ship fix"));
    await click(byLabelPrefix(mounted.host, "Assignee"));
    const sheet = mounted.host.querySelector('[aria-label="Reassign item"]');
    expect(sheet).not.toBeNull();
    await click(byLabel(sheet!, "Beta"));
    await click(byLabel(sheet!, "Reassign"));
    expect(mounted.host.textContent).toContain(
      "The target Bot is paused. Resume it before assigning work to it.",
    );
    expect(mounted.host.textContent).not.toContain("Target bot Beta is paused");
    expect(mounted.host.querySelector('[aria-label="Reassign item"]')).not.toBeNull();
  });

  it("surfaces delete_blocked dependency details when deleting a bot", async () => {
    const blocker =
      "Bot bot-1 cannot be deleted until these dependencies are migrated or ended: owner item #1 (item-1, working).";
    const deleteBot = vi.fn(async () => ({
      ok: false as const,
      error: {
        message: blocker,
        disabled: false,
        conflict: { code: "delete_blocked", message: blocker },
      },
    }));
    configureComponentMocks({ home: { deleteBot } });
    const mounted = await mountBotHome();
    await click(byLabel(mounted.host, "More actions"));
    await click(byText(mounted.host, "Delete"));
    expect(mocks.confirmRequests).toHaveLength(1);
    await act(async () => {
      mocks.confirmRequests[0]?.onConfirm();
    });
    await flushMicrotasks();
    expect(deleteBot).toHaveBeenCalled();
    expect(mounted.host.textContent).toContain(blocker);
  });
});

describe("batch 2 native mobile bot UX", () => {
  it("renders operational Bot Home, native directory and dedicated section navigation", async () => {
    configureComponentMocks({
      home: {
        homeChat: makeChat(ENVIRONMENT_ID),
        groups: [groupView()],
        connectorAccounts: [
          {
            accountId: "telegram-1",
            botId: BOT_ID,
            platform: "telegram",
            externalAccountId: "tg-42",
            displayName: "Release bot",
            status: "paired",
            updatedAt: SNAPSHOT_TIMESTAMP,
          },
        ],
      },
      botList: { bots: [makeBotSummary()] },
    });
    const home = await mountBotHome();
    expect(home.host.textContent).toContain("Alpha");
    expect(home.host.textContent).toContain("Studio Mac");
    expect(home.host.textContent).toContain("Chats & group chats");
    expect(home.host.textContent).toContain("Release room");
    expect(home.host.textContent).toContain("Manage");
    expect(home.host.textContent).toContain("1 connected");
    expect(home.host.querySelector('[aria-label="Settings & Diagnostics"]')).toBeNull();

    await click(byLabel(home.host, "Bot settings"));
    expect(mocks.navigations.at(-1)).toEqual({
      name: "BotSettings",
      params: { botId: String(BOT_ID), environmentId: String(ENVIRONMENT_ID) },
    });
    await click(byLabelPrefix(home.host, "Connectors"));
    expect(mocks.navigations.at(-1)).toEqual({
      name: "BotSection",
      params: {
        botId: String(BOT_ID),
        environmentId: String(ENVIRONMENT_ID),
        section: "connectors",
      },
    });

    const directory = await mountBotSettings();
    for (const label of [
      "General",
      "Organization",
      "Machine",
      "Memory & SOUL",
      "Automations",
      "Connectors",
      "Group chats",
      "Backup & Templates",
      "Advanced",
    ]) {
      expect(byLabelPrefix(directory.host, label)).toBeDefined();
    }
    expect(directory.host.textContent).toContain("Pinning and folders");
    expect(directory.host.textContent).toContain("Work");
    await click(byLabelPrefix(directory.host, "Advanced"));
    expect(mocks.navigations.at(-1)).toEqual({
      name: "BotSection",
      params: {
        botId: String(BOT_ID),
        environmentId: String(ENVIRONMENT_ID),
        section: "advanced",
      },
    });
  });

  it("shows human-readable machines and moves without exposing raw machine ids", async () => {
    const moveBot = vi.fn(async () => null);
    configureComponentMocks({
      home: {
        moveBot,
        coordinatorStatus: coordinatorState({
          activeMachineId: String(ENVIRONMENT_ID),
          activeEpoch: 2,
          status: "active",
        }),
      },
    });
    const mounted = await mountBotSection("machine");
    expect(mounted.host.textContent).toContain("Studio Mac");
    expect(mounted.host.textContent).not.toContain(String(ENVIRONMENT_ID));
    await click(byLabelPrefix(mounted.host, "Run on"));
    expect(mounted.host.textContent).toContain("Current machine");
    await click(byLabel(mounted.host, "Laptop"));
    expect(moveBot).toHaveBeenCalledWith({
      targetEnvironmentId: String(OTHER_ENVIRONMENT_ID),
      expectedEpoch: 2,
    });
  });

  it("shows the native offline takeover sheet and confirms with sourceOffline plus a stable switch id", async () => {
    const moveBot = vi.fn(async () => null);
    const runSwitchPreflight = vi.fn(async () => ({
      ok: true as const,
      value: {
        ok: true,
        botId: String(BOT_ID),
        targetMachineId: String(OTHER_ENVIRONMENT_ID),
        requiredTools: [],
        checkedAt: SNAPSHOT_TIMESTAMP,
        sourceReachability: "unreachable" as const,
        homeReachable: true,
        lastConfirmedAt: SNAPSHOT_TIMESTAMP,
        unresolvedActions: [
          {
            actionId: "action-a",
            botId: String(BOT_ID),
            source: "inflight" as const,
            machineId: String(ENVIRONMENT_ID),
            epoch: 2,
            description: "send chat reply",
            status: "unknown",
            outcome: "unknown",
            commandId: null,
            recordedAt: SNAPSHOT_TIMESTAMP,
          },
        ],
        sourceBoundWorkers: [
          {
            workerId: "worker-from-a",
            botId: String(BOT_ID),
            workerEnvironmentId: String(ENVIRONMENT_ID),
            workerThreadId: String(THREAD_ID),
            title: null,
            status: "running",
            runStatus: "running",
            controlState: "bot_managed",
            itemId: "item-1",
            updatedAt: SNAPSHOT_TIMESTAMP,
          },
        ],
      },
    }));
    configureComponentMocks({
      home: {
        moveBot,
        runSwitchPreflight,
        coordinatorStatus: coordinatorState({
          activeMachineId: String(ENVIRONMENT_ID),
          activeEpoch: 2,
          status: "active",
        }),
      },
    });
    const mounted = await mountBotSection("machine");
    await click(byLabelPrefix(mounted.host, "Run on"));
    await click(byLabel(mounted.host, "Laptop"));
    await flushMicrotasks();
    expect(runSwitchPreflight).toHaveBeenCalledWith(String(OTHER_ENVIRONMENT_ID));
    expect(mounted.host.textContent).toContain("Continue from last saved progress");
    expect(mounted.host.textContent).toContain("send chat reply");
    expect(mounted.host.textContent).toContain("worker-from-a");
    expect(moveBot).not.toHaveBeenCalled();
    await click(buttonsByText(mounted.host, "Continue from last saved progress")[0]);
    await flushMicrotasks();
    expect(moveBot).toHaveBeenCalledWith({
      targetEnvironmentId: String(OTHER_ENVIRONMENT_ID),
      expectedEpoch: 2,
      sourceOffline: true,
      switchId: expect.any(String),
    });
  });

  it("refuses an offline takeover when Home is offline and never shows the takeover sheet", async () => {
    const moveBot = vi.fn(async () => null);
    const runSwitchPreflight = vi.fn(async () => ({
      ok: true as const,
      value: {
        ok: false,
        botId: String(BOT_ID),
        targetMachineId: String(OTHER_ENVIRONMENT_ID),
        requiredTools: [],
        checkedAt: SNAPSHOT_TIMESTAMP,
        sourceReachability: "unreachable" as const,
        homeReachable: false,
        lastConfirmedAt: null,
        unresolvedActions: [],
        sourceBoundWorkers: [],
      },
    }));
    configureComponentMocks({
      home: {
        moveBot,
        runSwitchPreflight,
        coordinatorStatus: coordinatorState({
          activeMachineId: String(ENVIRONMENT_ID),
          activeEpoch: 2,
          status: "active",
        }),
      },
    });
    const mounted = await mountBotSection("machine");
    await click(byLabelPrefix(mounted.host, "Run on"));
    await click(byLabel(mounted.host, "Laptop"));
    await flushMicrotasks();
    expect(mounted.host.textContent).toContain("Home machine is offline; cannot switch right now");
    expect(mounted.host.textContent).not.toContain("Continue from last saved progress");
    expect(moveBot).not.toHaveBeenCalled();
  });

  it("asks before leaving a connector app setup with a dirty draft", async () => {
    configureComponentMocks();
    const mounted = await mountBotSection("connectors");
    await click(byLabel(mounted.host, "Add app"));
    await click(byLabelPrefix(mounted.host, "Telegram"));
    await click(byText(mounted.host, "I have the token"));
    await changeInput(inputByLabel(mounted.host, "Connector account ID"), "draft-account");
    await click(byLabel(mounted.host, "Close Telegram"));
    expect(mocks.confirmRequests.at(-1)?.title).toBe("Discard unsaved connector setup?");
    expect(mocks.confirmRequests.at(-1)?.destructive).toBe(true);
    expect(mocks.confirmRequests.at(-1)?.message).toContain("Telegram");
    await act(async () => {
      mocks.confirmRequests.at(-1)?.onConfirm();
    });
    await flushMicrotasks();
    expect(inputByLabel(mounted.host, "Connector account ID")).toBeNull();
    expect(byLabel(mounted.host, "Add app")).toBeDefined();

    await click(byLabel(mounted.host, "Add app"));
    await click(byLabelPrefix(mounted.host, "Lark"));
    expect(mounted.host.querySelector('[data-testid="bot-lark-qr-setup"]')).not.toBeNull();
    await click(buttonsByText(mounted.host, "Set up manually")[0]);
    expect(inputByLabel(mounted.host, "Lark App ID")).not.toBeNull();
    expect(inputByLabel(mounted.host, "Connector account ID")?.value).toBe("");
  });

  it("auto-saves avatar, name and purpose independently and keeps a purpose conflict draft", async () => {
    const updateBotProfile = vi.fn(async () => ({
      ok: true as const,
      value: { bot: { ...botHomeFixture().bot, name: "Beta" } },
    }));
    const save = vi.fn(async () => ({
      ok: false as const,
      error: {
        message: "Version conflict",
        disabled: false,
        conflict: {
          code: "version_conflict",
          expectedVersion: 3,
          actualVersion: 4,
          message: "Version conflict",
        },
      },
    }));
    const refresh = vi.fn();
    configureComponentMocks({
      home: { updateBotProfile },
      botMemory: {
        file: {
          botId: BOT_ID,
          path: "SOUL.md",
          revision: 3,
          content: "# Soul\n\n## Goal\nOld purpose",
          updatedAt: SNAPSHOT_TIMESTAMP,
        },
        draft: "# Soul\n\n## Goal\nOld purpose",
        save,
        refresh,
      },
    });
    const mounted = await mountBotSection("general");
    const card = cardForText(mounted.host, "Profile");
    expect(inputByLabel(card, "Purpose")?.value).toBe("Old purpose");
    const nameInput = inputByLabel(card, "Name");
    await changeInput(nameInput, "Beta");
    await blurEditor(nameInput);
    await mounted.flush();
    expect(updateBotProfile).toHaveBeenCalledWith({ name: "Beta" });

    const purposeInput = inputByLabel(card, "Purpose");
    await changeInput(purposeInput, "New purpose");
    await blurEditor(purposeInput);
    await mounted.flush();
    expect(save).toHaveBeenCalledWith("# Soul\n\n## Goal\nNew purpose");
    expect(mounted.host.textContent).toContain("Version conflict");
    expect(inputByLabel(card, "Purpose")?.value).toBe("New purpose");
    await click(byText(mounted.host, "Reload latest"));
    expect(refresh).toHaveBeenCalled();
  });

  it("waits for SOUL.md to load before enabling purpose edits and saves only after the baseline arrives", async () => {
    const save = vi.fn(async (content: string) => ({
      ok: true as const,
      value: {
        botId: BOT_ID,
        path: "SOUL.md",
        revision: 4,
        content,
        createdAt: SNAPSHOT_TIMESTAMP,
        replayed: false,
      },
    }));
    configureComponentMocks({
      botMemory: {
        file: null,
        error: null,
        loading: true,
        save,
      },
    });
    const renderProfile = () =>
      createElement(BotProfileSection, {
        environmentId: ENVIRONMENT_ID,
        botId: BOT_ID,
        active: true,
      });
    const mounted = await mount(renderProfile());
    const card = cardForText(mounted.host, "Profile");
    const loadingPurpose = inputByLabel(card, "Purpose");
    expect(loadingPurpose).not.toBeNull();
    expect(loadingPurpose?.readOnly).toBe(true);
    expect(loadingPurpose?.value).toBe("");
    await changeInput(loadingPurpose, "Draft before load");
    await blurEditor(loadingPurpose);
    await mounted.flush();
    expect(inputByLabel(card, "Purpose")?.value).toBe("");
    expect(save).not.toHaveBeenCalled();

    mocks.botMemory = botMemoryFixture({
      file: {
        botId: BOT_ID,
        path: "SOUL.md",
        revision: 3,
        content: "# Soul\n\n## Goal\nLoaded purpose",
        updatedAt: SNAPSHOT_TIMESTAMP,
      },
      draft: "# Soul\n\n## Goal\nLoaded purpose",
      save,
    });
    await mounted.rerender(renderProfile());
    const loadedCard = cardForText(mounted.host, "Profile");
    const loadedPurpose = inputByLabel(loadedCard, "Purpose");
    expect(loadedPurpose?.readOnly).toBe(false);
    expect(loadedPurpose?.value).toBe("Loaded purpose");
    expect(save).not.toHaveBeenCalled();

    await changeInput(loadedPurpose, "Updated purpose");
    await blurEditor(loadedPurpose);
    await mounted.flush();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith("# Soul\n\n## Goal\nUpdated purpose");
  });

  it("shows automation summaries first and opens the editor and run history on demand", async () => {
    const automation = {
      automationId: "automation-1",
      botId: String(BOT_ID),
      name: "Morning digest",
      description: null,
      schedule: "0 9 * * *",
      timeZone: "UTC",
      enabled: true,
      status: "active",
      config: { prompt: "Summarize" },
      nextRunAt: SNAPSHOT_TIMESTAMP,
      lastRunAt: null,
    };
    const run = {
      runId: "run-1",
      automationId: "automation-1",
      botId: BOT_ID,
      trigger: "manual",
      status: "dispatched",
      createdAt: SNAPSHOT_TIMESTAMP,
      errorMessage: null,
    };
    const loadAutomationRuns = vi.fn(async () => ({ ok: true as const, value: { runs: [run] } }));
    configureComponentMocks({
      home: { automations: [automation], automationRuns: [run], loadAutomationRuns },
    });
    const mounted = await mountBotSection("automations");
    expect(mounted.host.textContent).toContain("Morning digest");
    expect(inputByLabel(mounted.host, "Automation title")).toBeNull();
    expect(mounted.host.textContent).not.toContain("dispatched");

    await click(byLabelPrefix(mounted.host, "Run history"));
    expect(loadAutomationRuns).toHaveBeenCalledWith({});
    expect(mounted.host.textContent).toContain("dispatched");

    await click(byText(mounted.host, "New automation"));
    expect(inputByLabel(mounted.host, "Automation title")).not.toBeNull();
    await click(byText(mounted.host, "Cancel"));
    expect(inputByLabel(mounted.host, "Automation title")).toBeNull();
    await click(byText(mounted.host, "Edit"));
    expect(inputByLabel(mounted.host, "Automation title")?.value).toBe("Morning digest");
  });

  it("adds and removes GitHub PR watches from Automations", async () => {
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
    const upsertAutomation = vi.fn(async () => ({
      ok: true as const,
      value: { automation: existingWatch },
    }));
    const deleteAutomation = vi.fn(async () => ({
      ok: true as const,
      value: { automationId: "auto-pr", deleted: true },
    }));
    configureComponentMocks({
      home: {
        automations: [existingWatch],
        upsertAutomation,
        deleteAutomation,
        coordinatorStatus: coordinatorState({ activeEpoch: 3 }),
      },
    });
    const mounted = await mountBotSection("automations");
    expect(mounted.host.textContent).toContain("GitHub PR Watch");
    expect(mounted.host.textContent).toContain("existing/repo");
    await click(byText(mounted.host, "Add repo"));
    await changeInput(inputByLabel(mounted.host, "Repository"), "owner/repo");
    await changeInput(inputByLabel(mounted.host, "Branch or baseline (optional)"), "main");
    await click(byLabelPrefix(mounted.host, "Event"));
    await click(byLabel(mounted.host, "PR approved"));
    await click(byText(mounted.host, "Add watch"));
    await mounted.flush();
    expect(upsertAutomation).toHaveBeenCalledWith({
      botId: String(BOT_ID),
      automationId: null,
      title: "PR watch: owner/repo",
      prompt: "Watch owner/repo on main for pr.approved and report when something needs attention.",
      schedule: "event:github",
      timeZone: defaultAutomationTimeZone(),
      status: "active",
    });

    await click(byText(mounted.host, "Remove"));
    expect(mocks.confirmRequests.at(-1)?.title).toBe("Remove PR watch: existing/repo?");
    expect(mocks.confirmRequests.at(-1)?.destructive).toBe(true);
    await act(async () => {
      mocks.confirmRequests.at(-1)?.onConfirm();
    });
    await flushMicrotasks();
    expect(deleteAutomation).toHaveBeenCalledWith("auto-pr", 3);
  });

  it("guards dirty Bot create and section drafts against back navigation", async () => {
    configureComponentMocks();
    const mounted = await mount(
      createElement(BotCreateScreen, {
        route: {
          key: "BotCreate",
          name: "BotCreate",
          params: { environmentId: String(ENVIRONMENT_ID) },
        },
      } as unknown as Parameters<typeof BotCreateScreen>[0]),
    );
    expect(mocks.preventRemove?.prevented).toBe(false);
    await changeInput(inputByLabel(mounted.host, "Bot name"), "Draft bot");
    expect(mocks.preventRemove?.prevented).toBe(true);
    await click(byLabel(mounted.host, "Templates"));
    expect(mocks.preventRemove?.prevented).toBe(true);
    const action = { type: "GO_BACK" };
    await act(async () => {
      mocks.preventRemove?.callback({ data: { action } });
    });
    expect(mocks.alertRequests.at(-1)?.title).toBe("Discard changes?");
    const discard = mocks.alertRequests
      .at(-1)
      ?.buttons?.find((button) => button.text === "Discard changes");
    expect(discard?.style).toBe("destructive");
    await act(async () => {
      discard?.onPress?.();
    });
    expect(mocks.dispatches).toContainEqual(action);
  });

  it("keeps wait-only busy guard behavior for editors without leave-while-busy opt-in", async () => {
    const pendingSave = deferred<{
      readonly ok: true;
      readonly value: { readonly bot: { readonly name: string } };
    }>();
    const updateBotProfile = vi.fn(() => pendingSave.promise);
    configureComponentMocks({ home: { updateBotProfile } });
    mocks.navigationRoutes = [
      { name: "Home" },
      { name: "BotSection", params: { section: "general" } },
    ];
    const profile = await mountBotSection("general");
    const nameInput = inputByLabel(profile.host, "Name");
    await changeInput(nameInput, "Draft name");
    await blurEditor(nameInput);
    await flushMicrotasks();
    expect(updateBotProfile).toHaveBeenCalledTimes(1);
    expect(profile.host.textContent).toContain("Saving…");

    await act(async () => {
      mocks.navigation?.goBack();
    });
    await flushMicrotasks();
    expect(mocks.navigationRoutes.map((route) => route.name)).toEqual(["Home", "BotSection"]);
    const busyDialog = mocks.alertRequests.at(-1);
    expect(busyDialog?.title).toBe("Saving changes");
    expect(busyDialog?.message).toBe("Wait for the save to finish before leaving.");
    expect(busyDialog?.buttons).toBeUndefined();
  });

  it("guards unsaved section drafts across profile, organization, memory, automations, connectors, groups and backup", async () => {
    configureComponentMocks();
    const profile = await mountBotSection("general");
    expect(mocks.preventRemove?.prevented).toBe(false);
    await changeInput(inputByLabel(profile.host, "Name"), "Draft name");
    expect(mocks.preventRemove?.prevented).toBe(true);

    const organization = await mountBotSection("organization");
    expect(mocks.preventRemove?.prevented).toBe(false);
    expect(inputByLabel(organization.host, "New folder name")).toBeNull();
    await click(byText(organization.host, "New folder"));
    await changeInput(inputByLabel(organization.host, "New folder name"), "Draft folder");
    expect(mocks.preventRemove?.prevented).toBe(true);

    mocks.botMemory = botMemoryFixture({
      file: {
        botId: BOT_ID,
        path: "SOUL.md",
        revision: 1,
        content: "Saved soul",
        updatedAt: SNAPSHOT_TIMESTAMP,
      },
      draft: "Unsaved soul",
    });
    await mountBotSection("memory");
    expect(mocks.preventRemove?.prevented).toBe(true);

    const automations = await mountBotSection("automations");
    expect(mocks.preventRemove?.prevented).toBe(false);
    await click(byText(automations.host, "New automation"));
    await changeInput(inputByLabel(automations.host, "Automation title"), "Draft automation");
    expect(mocks.preventRemove?.prevented).toBe(true);

    const connectors = await mountBotSection("connectors");
    expect(mocks.preventRemove?.prevented).toBe(false);
    await click(byLabel(connectors.host, "Add app"));
    await click(byLabelPrefix(connectors.host, "Telegram"));
    await click(byText(connectors.host, "I have the token"));
    await changeInput(inputByLabel(connectors.host, "Connector account ID"), "draft-account");
    expect(mocks.preventRemove?.prevented).toBe(true);

    setHandler("bots.groups.list", () => ({ groups: [] }));
    const groups = await mountBotSection("groups");
    expect(mocks.preventRemove?.prevented).toBe(false);
    await click(byText(groups.host, "New group chat"));
    await changeInput(inputByLabel(groups.host, "Group chat name"), "Draft room");
    expect(mocks.preventRemove?.prevented).toBe(true);

    const backup = await mountBotSection("backup");
    expect(mocks.preventRemove?.prevented).toBe(false);
    await changeInput(inputByLabel(backup.host, "Template name"), "Draft template");
    expect(mocks.preventRemove?.prevented).toBe(true);
    await changeInput(inputByLabel(backup.host, "Template name"), "");
    expect(mocks.preventRemove?.prevented).toBe(false);
    expect(inputByLabel(backup.host, "Backup directory to restore")).toBeNull();
    await click(byLabelPrefix(backup.host, "Restore backup (maintenance mode)"));
    await changeInput(inputByLabel(backup.host, "Backup directory to restore"), "/backups/draft");
    expect(mocks.preventRemove?.prevented).toBe(true);
  });
});

describe("A5-1 mobile bot RPC wiring and capability gating", () => {
  it("wires automation runs, group membership, group create members, chat history and selective import", async () => {
    const environmentId = nextEnvironmentId();
    installDefaultHomeHandlers(environmentId);
    const botMember = {
      groupId: "group-1",
      botId: String(BOT_ID),
      machineId: String(environmentId),
      handle: "Alpha",
      sessionId: null,
      mentionKey: "@alpha",
      active: true,
      joinedAt: SNAPSHOT_TIMESTAMP,
      leftAt: null,
    };
    const addedMember = {
      ...botMember,
      botId: "bot-2",
      machineId: "environment:remote",
      handle: "Beta",
      mentionKey: "@beta",
    };
    const automation = {
      automationId: "automation-1",
      botId: String(BOT_ID),
      name: "Morning digest",
      description: null,
      schedule: "0 9 * * *",
      timeZone: "UTC",
      enabled: true,
      status: "active",
      config: { prompt: "Summarize" },
      nextRunAt: SNAPSHOT_TIMESTAMP,
      lastRunAt: null,
    };
    const run = {
      runId: "run-1",
      automationId: "automation-1",
      botId: BOT_ID,
      trigger: "manual",
      dedupeKey: "run-1",
      status: "dispatched",
      scheduledFor: null,
      executionChatId: null,
      deliveryChatId: null,
      targetDestination: null,
      wakeBot: false,
      modelWoken: false,
      deliveryStatus: "not_applicable",
      itemId: null,
      context: {},
      eventSource: null,
      eventId: null,
      prKey: null,
      headSha: null,
      eventKind: null,
      errorCode: null,
      errorMessage: null,
      resultNote: null,
      epoch: 1,
      createdAt: SNAPSHOT_TIMESTAMP,
      updatedAt: SNAPSHOT_TIMESTAMP,
      startedAt: null,
      dispatchedAt: null,
      finishedAt: null,
    };
    const segment = {
      chatId: "chat-home",
      generation: 1,
      environmentId,
      threadId: THREAD_ID,
      originEventId: "event-1",
      originSeq: 1,
      role: "assistant",
      source: "home",
      commandId: null,
      messageId: null,
      text: "Hello from history",
      attachments: [],
      status: "complete",
      occurredAt: SNAPSHOT_TIMESTAMP,
      syncedAt: SNAPSHOT_TIMESTAMP,
      homeSeq: 1,
      homeOrderState: "assigned",
      homeSeqOrigin: "arrival",
    };
    let liveGroups: ReadonlyArray<Record<string, unknown>> = [
      groupView({ members: [botMember], memberBotIds: [BOT_ID] }),
    ];
    setHandler("bots.workspace.get", () =>
      workspaceSnapshot(environmentId, {
        automations: [automation],
        groups: liveGroups,
      }),
    );
    setHandler("bots.automations.listRuns", () => ({ runs: [run] }));
    setHandler("bots.automations.delete", () => ({
      automationId: "automation-1",
      deleted: true,
    }));
    setHandler("bots.automations.cancelRun", (payload) => ({
      run: {
        ...run,
        status: "cancelled",
        resultNote: `cancelled ${(payload as { readonly runId: string }).runId}`,
      },
    }));
    setHandler("bots.groups.members.list", () => ({ members: [botMember] }));
    setHandler("bots.groups.members.add", () => ({ member: addedMember }));
    setHandler("bots.groups.members.remove", () => ({
      groupId: "group-1",
      botId: "bot-2",
      removed: true,
      member: { ...addedMember, active: false },
    }));
    setHandler("bots.groups.create", () => {
      const created = groupView({ id: "group-2", name: "Ops", members: [addedMember] });
      liveGroups = [created];
      return { group: created };
    });
    setHandler("bots.chats.history", () => ({ chatId: "chat-home", segments: [segment] }));
    setHandler("bots.import.plan", () => importPlanView());
    setHandler("bots.import.apply", () => importApplyResultView());

    await mountHome(environmentId);
    await flushMicrotasks();
    expect(latestHome?.automationRuns.map((row) => row.runId)).toEqual(["run-1"]);
    expect(callsFor("bots.automations.listRuns")[0]?.payload).toEqual({ botId: BOT_ID });
    expect(latestHome?.groupMembers.map((row) => row.botId)).toEqual([String(BOT_ID)]);

    await latestHome!.loadAutomationRuns({ automationId: "automation-1", limit: 3 });
    expect(callsFor("bots.automations.listRuns").at(-1)?.payload).toEqual({
      botId: BOT_ID,
      automationId: "automation-1",
      limit: 3,
    });
    await latestHome!.cancelAutomationRun("run-1");
    expect(callsFor("bots.automations.cancelRun")[0]?.payload).toEqual({ runId: "run-1" });
    expect(latestHome?.automationRuns[0]?.status).toBe("cancelled");
    await latestHome!.deleteAutomation("automation-1");
    expect(callsFor("bots.automations.delete")[0]?.payload).toEqual({
      automationId: "automation-1",
    });
    expect(latestHome?.automations).toEqual([]);

    await latestHome!.addGroupMember({
      botId: "bot-2",
      machineId: " environment:remote ",
      handle: " Beta ",
    });
    expect(callsFor("bots.groups.members.add")[0]?.payload).toEqual({
      groupId: "group-1",
      botId: "bot-2",
      machineId: "environment:remote",
      handle: "Beta",
    });
    expect(latestHome?.groupMembers.map((row) => row.botId)).toContain("bot-2");
    await latestHome!.removeGroupMember({ botId: "bot-2", machineId: "environment:remote" });
    expect(callsFor("bots.groups.members.remove")[0]?.payload).toEqual({
      groupId: "group-1",
      botId: "bot-2",
      machineId: "environment:remote",
    });
    expect(latestHome?.groupMembers.map((row) => [row.botId, row.active])).toEqual([
      [String(BOT_ID), true],
      ["bot-2", false],
    ]);

    await latestHome!.createGroup({
      name: "Ops",
      memberBotIds: [],
      members: [{ botId: "bot-2", machineId: "environment:remote", handle: "Beta" }],
    });
    expect(callsFor("bots.groups.create")[0]?.payload).toEqual({
      name: "Ops",
      memberBotIds: [],
      members: [{ botId: "bot-2", machineId: "environment:remote", handle: "Beta" }],
    });
    expect(latestHome?.selectedGroupId).toBe("group-2");

    await latestHome!.loadChatHistory({ chatId: "chat-home", limit: 5 });
    expect(callsFor("bots.chats.history")[0]?.payload).toEqual({
      botId: BOT_ID,
      chatId: "chat-home",
      limit: 5,
    });
    expect(latestHome?.chatHistory.map((row) => row.text)).toEqual(["Hello from history"]);
    expect(latestHome?.chatHistories["chat-home"]?.length).toBe(1);

    await latestHome!.planImport({ sourceDir: "/bots/alpha" });
    await latestHome!.applyImport({
      sourceDir: "/bots/alpha",
      selectedIds: [" soul ", "soul", "memory"],
    });
    expect(callsFor("bots.import.apply")[0]?.payload).toEqual({
      sourceDir: "/bots/alpha",
      botId: BOT_ID,
      selectedIds: ["soul", "memory"],
    });
  });

  it("loads personal templates, saves and deletes them, and gates unsupported servers", async () => {
    mocks.useRealHooks = true;
    const environmentId = nextEnvironmentId();
    const customTemplate = {
      templateId: "tpl-custom-1",
      name: "Release checklist",
      description: "Checks the release",
      category: "releases",
      mascot: "ceramic:cube:ivory",
      template: { soul: "Check releases", skills: ["release-check"], schedules: [] },
      createdAt: SNAPSHOT_TIMESTAMP,
      updatedAt: SNAPSHOT_TIMESTAMP,
    };
    setHandler("bots.templates.list", () => ({ templates: [makeTemplate()] }));
    setHandler("bots.templates.listCustom", () => ({ templates: [customTemplate] }));
    setHandler("bots.templates.save", (payload) => ({
      template: {
        ...customTemplate,
        templateId: "tpl-saved",
        name: (payload as { readonly name: string }).name,
      },
    }));
    setHandler("bots.templates.delete", (payload) => ({
      templateId: (payload as { readonly templateId: string }).templateId,
      deleted: true,
    }));

    await mount(createElement(TemplatesProbe, { environmentId }));
    expect(callsFor("bots.templates.listCustom")).toHaveLength(1);
    expect(latestTemplates?.customTemplates.map((row) => row.templateId)).toEqual(["tpl-custom-1"]);
    await latestTemplates!.saveTemplate({
      name: " My template ",
      description: " A description ",
      category: "personal",
      mascot: "ceramic:cube:ivory",
      template: { soul: "hi" },
    });
    expect(callsFor("bots.templates.save")[0]?.payload).toEqual({
      name: "My template",
      description: "A description",
      category: "personal",
      mascot: "ceramic:cube:ivory",
      template: { soul: "hi" },
    });
    expect(latestTemplates?.customTemplates.map((row) => row.templateId)).toContain("tpl-saved");
    await latestTemplates!.deleteTemplate("tpl-saved");
    expect(callsFor("bots.templates.delete")[0]?.payload).toEqual({ templateId: "tpl-saved" });
    expect(latestTemplates?.customTemplates.map((row) => row.templateId)).toEqual(["tpl-custom-1"]);

    const unsupportedEnv = nextEnvironmentId();
    mocks.serverConfig = { environment: { capabilities: { bots: false } } };
    const before = mocks.calls.length;
    await mount(createElement(TemplatesProbe, { environmentId: unsupportedEnv }));
    await flushMicrotasks();
    expect(mocks.calls.slice(before).filter((call) => call.method.startsWith("bots."))).toEqual([]);
    expect(latestTemplates?.disabled).toBe(true);
  });

  it("hides the bots strip and skips bot queries when capabilities.bots is false", async () => {
    configureComponentMocks({
      botList: { bots: [makeBotSummary()], folders: [] },
      serverConfig: { environment: { capabilities: { bots: false } } },
    });
    const mounted = await mount(createElement(BotStrip, { environmentId: ENVIRONMENT_ID }));
    expect(mounted.host.textContent ?? "").not.toContain("Bots");
    expect(mounted.host.textContent ?? "").not.toContain("Alpha");

    mocks.useRealHooks = true;
    const environmentId = nextEnvironmentId();
    setHandler("bots.summaries.list", () => ({ summaries: [] }));
    setHandler("bots.folders.list", () => ({ folders: [] }));
    await mount(createElement(ListProbe, { environmentId }));
    await flushMicrotasks();
    expect(callsFor("bots.summaries.list")).toHaveLength(0);
    expect(latestList?.disabled).toBe(true);
  });

  it("renders the material picker on BotCreateScreen, lists personal templates and saves plush:<shape>:<glaze>", async () => {
    const createBot = vi.fn(async () => ({
      ok: true as const,
      value: {
        bot: workspaceSnapshot(ENVIRONMENT_ID).bot,
        homeChat: makeChat(ENVIRONMENT_ID),
      },
    }));
    configureComponentMocks({ botList: { createBot }, templates: [makeTemplate()] });
    mocks.botTemplates = {
      ...(mocks.botTemplates as Record<string, unknown>),
      customTemplates: [
        {
          templateId: "tpl-custom-1",
          name: "Release checklist",
          description: "Checks the release",
          category: "personal",
          mascot: "ceramic:cube:ivory",
          template: { soul: "Check releases" },
          createdAt: SNAPSHOT_TIMESTAMP,
          updatedAt: SNAPSHOT_TIMESTAMP,
        },
      ],
    };
    const mounted = await mount(
      createElement(BotCreateScreen, {
        route: {
          key: "BotCreate",
          name: "BotCreate",
          params: { environmentId: String(ENVIRONMENT_ID) },
        },
      } as unknown as Parameters<typeof BotCreateScreen>[0]),
    );
    expect(mounted.host.textContent).not.toContain("Pick a material, silhouette and glaze.");
    expect(mounted.host.textContent).toContain("Ceramic");
    await click(byLabelPrefix(mounted.host, "Avatar"));
    expect(mounted.host.textContent).toContain("Pick a material, silhouette and glaze.");
    expect(byLabel(mounted.host, "Ceramic").getAttribute("aria-selected")).toBe("true");
    await click(byText(mounted.host, "Done"));
    await click(byLabel(mounted.host, "Templates"));
    expect(mounted.host.textContent).toContain("Release checklist");
    await click(byLabelPrefix(mounted.host, "Release checklist"));
    await click(byLabel(mounted.host, "Use Release checklist template"));
    await click(byLabelPrefix(mounted.host, "Avatar"));
    const plush = byLabel(mounted.host, "Plush");
    expect(plush.textContent?.trim()).toBe("Plush");
    await click(plush);
    expect(byLabel(mounted.host, "Plush").getAttribute("aria-selected")).toBe("true");
    expect(byLabel(mounted.host, "Cloud Pebble").getAttribute("data-class")).toContain("min-h-14");
    expect(byLabel(mounted.host, "Mint Celadon").getAttribute("data-class")).toContain("min-h-14");
    await click(byLabel(mounted.host, "Cloud Pebble"));
    await click(byLabel(mounted.host, "Mint Celadon"));
    await click(byLabel(mounted.host, "Warm Ivory"));
    await click(byLabel(mounted.host, "Mint Celadon"));
    const shapeTarget = byLabel(mounted.host, "Cloud Pebble");
    expect(shapeTarget.getAttribute("data-class")).toContain("min-h-14");
    await click(byText(mounted.host, "Done"));
    await changeInput(inputByLabel(mounted.host, "Bot name"), "Nova");
    await click(byText(mounted.host, "Create bot"));
    await mounted.flush();
    expect(createBot).toHaveBeenCalledWith(
      expect.objectContaining({ templateId: "tpl-custom-1", mascot: "plush:cloud:celadon" }),
    );
  });

  it("keeps custom emoji template mascots until the user explicitly edits the mascot", async () => {
    const createBot = vi.fn(async () => ({
      ok: true as const,
      value: {
        bot: workspaceSnapshot(ENVIRONMENT_ID).bot,
        homeChat: makeChat(ENVIRONMENT_ID),
      },
    }));
    configureComponentMocks({
      botList: { createBot },
      templates: [makeTemplate({ mascot: "🦊" })],
    });
    const mounted = await mount(
      createElement(BotCreateScreen, {
        route: {
          key: "BotCreate",
          name: "BotCreate",
          params: { environmentId: String(ENVIRONMENT_ID) },
        },
      } as unknown as Parameters<typeof BotCreateScreen>[0]),
    );
    await click(byLabel(mounted.host, "Templates"));
    await click(byLabelPrefix(mounted.host, "Dependency updates"));
    await click(byLabel(mounted.host, "Use Dependency updates template"));
    await click(byLabelPrefix(mounted.host, "Avatar"));
    expect(mounted.host.textContent).toContain("Pick a material, silhouette and glaze.");
    await click(byText(mounted.host, "Done"));
    expect(mounted.host.textContent).not.toContain("Pick a material, silhouette and glaze.");
    await changeInput(inputByLabel(mounted.host, "Bot name"), "Emoji bot");
    await click(byText(mounted.host, "Create bot"));
    await mounted.flush();
    expect(createBot).toHaveBeenLastCalledWith(expect.objectContaining({ mascot: "🦊" }));

    createBot.mockClear();
    configureComponentMocks({
      botList: { createBot },
      templates: [makeTemplate({ mascot: "🦊" })],
    });
    const edited = await mount(
      createElement(BotCreateScreen, {
        route: {
          key: "BotCreate",
          name: "BotCreate",
          params: { environmentId: String(ENVIRONMENT_ID) },
        },
      } as unknown as Parameters<typeof BotCreateScreen>[0]),
    );
    await click(byLabel(edited.host, "Templates"));
    await click(byLabelPrefix(edited.host, "Dependency updates"));
    await click(byLabel(edited.host, "Use Dependency updates template"));
    await click(byLabelPrefix(edited.host, "Avatar"));
    await click(byLabel(edited.host, "Plush"));
    await click(byLabel(edited.host, "Cloud Pebble"));
    await click(byLabel(edited.host, "Mint Celadon"));
    await click(byText(edited.host, "Done"));
    await click(byText(edited.host, "Create bot"));
    await edited.flush();
    expect(createBot).toHaveBeenLastCalledWith(
      expect.objectContaining({ mascot: "plush:cloud:celadon" }),
    );
  });

  it("saves brand:star-c from Settings through bots.update", async () => {
    resetRpc();
    const environmentId = nextEnvironmentId();
    installDefaultHomeHandlers(environmentId);
    configureComponentMocks({ canOperate: true });
    mocks.useRealHooks = true;
    setHandler("bots.summaries.list", () => ({ summaries: [] }));
    setHandler("bots.folders.list", () => ({ folders: [] }));
    setHandler("bots.templates.list", () => ({ templates: [] }));
    setHandler("bots.templates.listCustom", () => ({ templates: [] }));
    setHandler("bots.homeFile.read", (payload) => ({
      botId: BOT_ID,
      path: (payload as { readonly path: string }).path,
      revision: 1,
      content: "",
      updatedAt: SNAPSHOT_TIMESTAMP,
    }));
    setHandler("bots.memoryRevisions.list", () => ({ revisions: [] }));
    setHandler("bots.automations.listRuns", () => ({ runs: [] }));
    setHandler("bots.update", (payload) => {
      const input = payload as { readonly botId: BotId; readonly mascot?: string | null };
      return {
        bot: {
          ...workspaceSnapshot(environmentId).bot,
          botId: String(input.botId),
          mascot: input.mascot ?? null,
        },
      };
    });
    const mounted = await mount(
      createElement(BotSectionScreen, {
        route: {
          key: "BotSection",
          name: "BotSection",
          params: {
            botId: String(BOT_ID),
            environmentId: String(environmentId),
            section: "general",
          },
        },
      } as unknown as Parameters<typeof BotSectionScreen>[0]),
    );
    await mounted.flush();
    const card = cardForText(mounted.host, "Profile");
    await click(byLabelPrefix(card, "Avatar"));
    expect(mounted.host.textContent).toContain("Pick a material, silhouette and glaze.");
    const starC = byLabel(mounted.host, "Chaos · Star-C");
    expect(starC.getAttribute("aria-selected")).toBe("false");
    await click(starC);
    expect(byLabel(mounted.host, "Chaos · Star-C").getAttribute("aria-selected")).toBe("true");
    await click(byText(mounted.host, "Done"));
    await mounted.flush();
    await flushMicrotasks();
    expect(callsFor("bots.update")[0]?.payload).toEqual({
      botId: BOT_ID,
      mascot: "brand:star-c",
    });
  });

  it("renders personal template saving in Bot Home settings", async () => {
    configureComponentMocks({ home: { bot: botHomeFixture().bot } });
    const saveTemplate = vi.fn(async () => ({
      ok: true as const,
      value: { template: null },
    }));
    mocks.botTemplates = {
      ...(mocks.botTemplates as Record<string, unknown>),
      saveTemplate,
    };
    const mounted = await mountBotSection("backup");
    expect(mounted.host.textContent).toContain("New personal template");
    expect(mounted.host.textContent).toContain("Saved templates");
    await changeInput(inputByLabel(mounted.host, "Template name"), "My bot");
    await click(byLabel(mounted.host, "Save template"));
    await mounted.flush();
    expect(saveTemplate).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "My bot",
        category: "personal",
        template: expect.objectContaining({ skills: [], schedules: [] }),
      }),
    );
  });
});

describe("batch 3 mobile IM connector wiring", () => {
  it("wires typed Lark QR actions to the selected environment and cancels on scope change", async () => {
    const environmentId = nextEnvironmentId();
    const otherEnvironmentId = nextEnvironmentId();
    installDefaultHomeHandlers(environmentId);
    installDefaultHomeHandlers(otherEnvironmentId);
    mocks.useRealHooks = true;
    let pollStatus: "pending" | "pending_enable" = "pending";
    const qrAccount = {
      accountId: "lark-qr-1",
      botId: String(BOT_ID),
      platform: "lark",
      externalAccountId: "cli_qr_1",
      displayName: "QR Lark",
      status: "paired",
      config: {},
      lark: {
        region: "feishu",
        connectionMode: "long_connection",
        wsState: "disconnected",
        appEnabled: false,
        groupMsgStatus: "pending_admin",
      },
      createdAt: SNAPSHOT_TIMESTAMP,
      updatedAt: SNAPSHOT_TIMESTAMP,
      revokedAt: null,
    };
    setHandler("bots.connectors.lark.startQr", (payload) => {
      const input = payload as { readonly region: string };
      return {
        sessionId: "qr-session-1",
        verificationUriComplete:
          "https://accounts.feishu.cn/oauth/v1/app/registration?user_code=ABCD-EFGH",
        intervalSec: 1,
        expiresAt: 1_700_000_060_000,
        expiresInSec: 60,
        region: input.region,
      };
    });
    setHandler("bots.connectors.lark.pollQr", () =>
      pollStatus === "pending"
        ? { status: "pending", region: "feishu", nextIntervalSec: 1 }
        : { status: "pending_enable", account: qrAccount },
    );
    setHandler("bots.connectors.lark.cancelQr", () => ({ cancelled: true }));
    setHandler("bots.connectors.telegram.setup", (payload) => {
      const input = payload as {
        readonly botToken: string;
        readonly deleteExistingWebhook?: boolean;
      };
      return input.deleteExistingWebhook === true
        ? {
            status: "ready",
            bot: { id: "42", username: "my_telegram_bot" },
            webhook: { url: "" },
            deletedExistingWebhook: true,
          }
        : {
            status: "webhook_conflict",
            bot: { id: "42", username: "my_telegram_bot" },
            webhookUrl: "https://old.example.test/hook",
          };
    });

    const mounted = await mount(createElement(BothProbe, { environmentId, botId: BOT_ID }));
    await flushMicrotasks();

    const started = await latestHome!.startLarkQr({
      botId: BOT_ID,
      region: "lark",
      accountId: "lark-1",
      displayName: "Team bot",
      botName: "Alpha",
      botDesc: "Ask Alpha",
    });
    expect(started).toMatchObject({
      ok: true,
      value: { sessionId: "qr-session-1", region: "lark" },
    });
    expect(callsFor("bots.connectors.lark.startQr")[0]).toMatchObject({
      environmentId: String(environmentId),
      payload: {
        botId: BOT_ID,
        region: "lark",
        accountId: "lark-1",
        displayName: "Team bot",
        botName: "Alpha",
        botDesc: "Ask Alpha",
      },
    });
    const pending = await latestHome!.pollLarkQr({ sessionId: "qr-session-1" });
    expect(pending).toMatchObject({ ok: true, value: { status: "pending" } });
    pollStatus = "pending_enable";
    const settled = await latestHome!.pollLarkQr({ sessionId: "qr-session-1" });
    expect(settled).toMatchObject({ ok: true, value: { status: "pending_enable" } });
    expect(latestHome?.connectorAccounts).toContainEqual(
      expect.objectContaining({ accountId: "lark-qr-1", status: "paired" }),
    );
    expect(latestHome?.connectorAccounts[0]?.lark).toMatchObject({
      connectionMode: "long_connection",
      appEnabled: false,
    });

    await latestHome!.startLarkQr({ botId: BOT_ID, region: "feishu", botName: "Alpha" });
    await mounted.rerender(
      createElement(BothProbe, { environmentId: otherEnvironmentId, botId: BOT_ID }),
    );
    await flushMicrotasks();
    expect(callsFor("bots.connectors.lark.cancelQr")).toContainEqual(
      expect.objectContaining({
        environmentId: String(environmentId),
        payload: { sessionId: "qr-session-1" },
      }),
    );

    const conflict = await latestHome!.setupTelegramBot({ botToken: "tg-token" });
    expect(conflict).toMatchObject({ ok: true, value: { status: "webhook_conflict" } });
    expect(callsFor("bots.connectors.telegram.setup")[0]?.payload).toEqual({
      botToken: "tg-token",
    });
    const ready = await latestHome!.setupTelegramBot({
      botToken: "tg-token",
      deleteExistingWebhook: true,
    });
    expect(ready).toMatchObject({ ok: true, value: { status: "ready" } });
    expect(callsFor("bots.connectors.telegram.setup")[1]?.payload).toEqual({
      botToken: "tg-token",
      deleteExistingWebhook: true,
    });
    expect(callsFor("bots.connectors.telegram.setup")[0]?.payload).not.toHaveProperty(
      "deleteExistingWebhook",
    );
  });

  it("walks through Lark QR, manual long connection, legacy webhook and secret disposal", async () => {
    const connectConnector = vi.fn(async () => ({
      ok: true as const,
      value: { account: null },
    }));
    const startLarkQr = vi.fn(async () => ({
      ok: true as const,
      value: {
        sessionId: "ui-qr-session",
        verificationUriComplete:
          "https://accounts.feishu.cn/oauth/v1/app/registration?user_code=ABCD-EFGH",
        intervalSec: 1,
        expiresAt: 1_700_000_060_000,
        expiresInSec: 60,
        region: "feishu" as const,
      },
    }));
    const cancelLarkQr = vi.fn(async () => ({ ok: true as const, value: { cancelled: true } }));
    configureComponentMocks({
      home: {
        connectConnector,
        startLarkQr,
        pollLarkQr: async () => ({
          ok: true as const,
          value: { status: "pending", region: "feishu", nextIntervalSec: 1 },
        }),
        cancelLarkQr,
      },
      preparedConnection: { _tag: "Some", value: { httpBaseUrl: "https://host.test" } },
    });
    const mounted = await mountBotSection("connectors");
    await click(byLabel(mounted.host, "Add app"));
    await click(byLabelPrefix(mounted.host, "Lark"));
    expect(mounted.host.querySelector('[data-testid="bot-lark-qr-setup"]')).not.toBeNull();
    expect(mounted.host.textContent).toContain("Choose Feishu or Lark");
    await click(buttonsByText(mounted.host, "Show QR code")[0]);
    await flushMicrotasks();
    expect(startLarkQr).toHaveBeenCalledWith(
      expect.objectContaining({ botId: String(BOT_ID), region: "feishu", botName: "Alpha" }),
    );
    expect(mounted.host.querySelector('[data-testid="bot-lark-qr-waiting"]')).not.toBeNull();
    await click(buttonsByText(mounted.host, "Set up manually")[0]);
    expect(cancelLarkQr).toHaveBeenCalledWith({ sessionId: "ui-qr-session" });
    const manual = () => {
      const node = mounted.host.querySelector<HTMLElement>('[data-testid="bot-lark-manual-setup"]');
      expect(node).not.toBeNull();
      return node!;
    };
    expect(inputByLabel(manual(), "Lark App ID")).not.toBeNull();
    expect(inputByLabel(manual(), "Lark verification token")).toBeNull();

    await click(byLabel(manual(), "Lark"));
    await changeInput(inputByLabel(manual(), "Connector account ID"), "lark-long");
    await changeInput(inputByLabel(manual(), "Lark App ID"), "cli_lark_123");
    await changeInput(inputByLabel(manual(), "Lark App secret"), "lark-app-secret");
    await click(byText(manual(), "Connect"));
    await flushMicrotasks();
    expect(connectConnector).toHaveBeenCalledWith({
      botId: String(BOT_ID),
      platform: "lark",
      region: "lark",
      connectionMode: "long_connection",
      accountId: "lark-long",
      displayName: "",
      pairingCode: "",
      allowedSenderIds: [],
      credentials: { appId: "cli_lark_123", appSecret: "lark-app-secret" },
    });
    expect(inputByLabel(manual(), "Lark App secret")?.value).toBe("");

    await click(byLabel(manual(), "Webhook (legacy)"));
    expect(inputByLabel(manual(), "Lark verification token")).not.toBeNull();
    await changeInput(inputByLabel(manual(), "Connector account ID"), "lark-hook");
    await changeInput(inputByLabel(manual(), "Lark App ID"), "cli_hook_123");
    await changeInput(inputByLabel(manual(), "Lark App secret"), "hook-secret");
    await changeInput(inputByLabel(manual(), "Lark verification token"), "verify-token");
    await click(byLabel(manual(), "Advanced"));
    await changeInput(inputByLabel(manual(), "Lark signing secret"), "signing-secret");
    expect(manual().textContent).toContain(
      "https://host.test/bot-connectors/lark/webhook/lark-hook",
    );
    await click(byText(manual(), "Connect"));
    await flushMicrotasks();
    expect(connectConnector).toHaveBeenLastCalledWith({
      botId: String(BOT_ID),
      platform: "lark",
      region: "lark",
      connectionMode: "webhook",
      accountId: "lark-hook",
      displayName: "",
      pairingCode: "",
      allowedSenderIds: [],
      credentials: {
        appId: "cli_hook_123",
        appSecret: "hook-secret",
        verificationToken: "verify-token",
        signingSecret: "signing-secret",
      },
    });

    await changeInput(inputByLabel(manual(), "Lark App secret"), "discard-secret");
    await click(byLabel(mounted.host, "Close Lark"));
    expect(mocks.confirmRequests.at(-1)?.title).toBe("Discard unsaved connector setup?");
    await act(async () => {
      mocks.confirmRequests.at(-1)?.onConfirm();
    });
    await flushMicrotasks();
    await click(byLabel(mounted.host, "Add app"));
    await click(byLabelPrefix(mounted.host, "Lark"));
    await click(buttonsByText(mounted.host, "Set up manually")[0]);
    expect(inputByLabel(manual(), "Lark App secret")?.value).toBe("");
    expect(inputByLabel(manual(), "Lark verification token")).toBeNull();
  });

  it("adds guided Slack and Discord setup with write-only secrets and Telegram webhook opt-in", async () => {
    const connectConnector = vi.fn(async (input: Record<string, unknown>) => ({
      ok: true as const,
      value: {
        account: {
          accountId: String(input.accountId),
          platform: String(input.platform),
          externalAccountId: String(input.accountId),
          displayName: null,
          status: "paired",
          updatedAt: SNAPSHOT_TIMESTAMP,
        },
      },
    }));
    const setupTelegramBot = vi.fn(
      async (input: { readonly botToken: string; readonly deleteExistingWebhook?: boolean }) =>
        input.deleteExistingWebhook === true
          ? {
              ok: true as const,
              value: {
                status: "ready" as const,
                bot: { id: "42", username: "my_telegram_bot" },
                webhook: { url: "" },
                deletedExistingWebhook: true,
              },
            }
          : {
              ok: true as const,
              value: {
                status: "webhook_conflict" as const,
                bot: { id: "42", username: "my_telegram_bot" },
                webhookUrl: "https://old.example.test/hook",
              },
            },
    );
    configureComponentMocks({
      home: { connectConnector, setupTelegramBot },
      preparedConnection: { _tag: "Some", value: { httpBaseUrl: "https://host.test" } },
    });
    const mounted = await mountBotSection("connectors");
    await click(byLabel(mounted.host, "Add app"));
    await click(byLabelPrefix(mounted.host, "Slack Socket Mode"));
    expect(mounted.host.textContent).toContain("Slack Socket Mode");
    expect(mounted.host.textContent).toContain("connections:write");
    expect(mounted.host.textContent).toContain("app_mentions:read");
    expect(mounted.host.textContent).toContain("message.im");
    expect(mounted.host.textContent).toContain("separate from the remote Slack MCP app");
    await changeInput(inputByLabel(mounted.host, "Connector account ID"), "slack-local");
    await changeInput(inputByLabel(mounted.host, "Slack app-level token"), "xapp-write-only");
    await changeInput(inputByLabel(mounted.host, "Slack bot token"), "xoxb-write-only");
    await click(byText(mounted.host, "Connect"));
    await flushMicrotasks();
    expect(connectConnector).toHaveBeenCalledWith({
      botId: String(BOT_ID),
      platform: "slack",
      accountId: "slack-local",
      displayName: "",
      pairingCode: "",
      allowedSenderIds: [],
      credentials: {
        appToken: "xapp-write-only",
        botToken: "xoxb-write-only",
        botUserId: "",
        botUsername: "",
      },
    });
    expect(mounted.host.textContent).toContain("Slack Socket Mode account connected");
    expect(mounted.host.textContent).not.toContain("xapp-write-only");
    await click(byText(mounted.host, "Done"));
    await click(byLabel(mounted.host, "Add app"));
    await click(byLabelPrefix(mounted.host, "Discord Gateway"));
    expect(mounted.host.textContent).toContain("Message Content Intent");
    expect(mounted.host.textContent).toContain("GUILDS");
    expect(mounted.host.textContent).toContain("Send Messages in Threads");
    await changeInput(inputByLabel(mounted.host, "Connector account ID"), "discord-local");
    await changeInput(inputByLabel(mounted.host, "Discord bot token"), "discord-write-only");
    await click(byText(mounted.host, "Connect"));
    await flushMicrotasks();
    expect(connectConnector).toHaveBeenLastCalledWith({
      botId: String(BOT_ID),
      platform: "discord",
      accountId: "discord-local",
      displayName: "",
      pairingCode: "",
      allowedSenderIds: [],
      credentials: { botToken: "discord-write-only" },
    });
    expect(mounted.host.textContent).not.toContain("discord-write-only");
    await click(byText(mounted.host, "Done"));

    await click(byLabel(mounted.host, "Add app"));
    await click(byLabelPrefix(mounted.host, "Telegram"));
    await click(byText(mounted.host, "I have the token"));
    await changeInput(inputByLabel(mounted.host, "Connector account ID"), "tg-validate");
    await changeInput(inputByLabel(mounted.host, "Telegram bot token"), "tg-write-only");
    const callsBefore = connectConnector.mock.calls.length;
    await click(byText(mounted.host, "Connect"));
    await flushMicrotasks();
    expect(setupTelegramBot).toHaveBeenCalledWith({ botToken: "tg-write-only" });
    expect(connectConnector).toHaveBeenCalledTimes(callsBefore);
    expect(mounted.host.textContent).toContain("https://old.example.test/hook");
    await click(byText(mounted.host, "Delete existing webhook and connect"));
    await flushMicrotasks();
    expect(setupTelegramBot).toHaveBeenLastCalledWith({
      botToken: "tg-write-only",
      deleteExistingWebhook: true,
    });
    expect(connectConnector).toHaveBeenLastCalledWith(
      expect.objectContaining({
        platform: "telegram",
        accountId: "tg-validate",
        credentials: { botToken: "tg-write-only" },
      }),
    );
  });

  it("falls back to normal Telegram connect when setup validation is unavailable", async () => {
    const connectConnector = vi.fn(async () => ({
      ok: true as const,
      value: { account: null },
    }));
    const setupTelegramBot = vi.fn(async () => ({
      ok: false as const,
      error: { message: "Unknown method: bots.connectors.telegram.setup" },
    }));
    configureComponentMocks({ home: { connectConnector, setupTelegramBot } });
    const mounted = await mountBotSection("connectors");
    await click(byLabel(mounted.host, "Add app"));
    await click(byLabelPrefix(mounted.host, "Telegram"));
    await click(byText(mounted.host, "I have the token"));
    await changeInput(inputByLabel(mounted.host, "Connector account ID"), "tg-old");
    await changeInput(inputByLabel(mounted.host, "Telegram bot token"), "old-host-token");
    await click(byText(mounted.host, "Connect"));
    await flushMicrotasks();
    expect(setupTelegramBot).toHaveBeenCalledWith({ botToken: "old-host-token" });
    expect(connectConnector).not.toHaveBeenCalled();
    expect(mounted.host.textContent).toContain("This host cannot validate the token");
    await click(byText(mounted.host, "Connect without validating"));
    await flushMicrotasks();
    expect(connectConnector).toHaveBeenCalledWith(
      expect.objectContaining({
        platform: "telegram",
        accountId: "tg-old",
        credentials: { botToken: "old-host-token" },
      }),
    );
  });
});

describe("batch 3 mobile connector status rendering", () => {
  it("renders pending Lark and runtime Slack/Discord states instead of false Connected labels", async () => {
    configureComponentMocks({
      home: {
        connectorAccounts: [
          {
            accountId: "lark-pending",
            botId: BOT_ID,
            platform: "lark",
            displayName: "Pending Lark",
            externalAccountId: "cli_pending",
            status: "paired",
            lark: {
              region: "feishu",
              connectionMode: "long_connection",
              wsState: "connected",
              appEnabled: false,
              groupMsgStatus: "pending_admin",
            },
            updatedAt: SNAPSHOT_TIMESTAMP,
          },
          {
            accountId: "slack-retry",
            botId: BOT_ID,
            platform: "slack",
            displayName: "Retry Slack",
            externalAccountId: "slack-retry",
            status: "paired",
            slack: {
              state: "reconnecting",
              reconnectAttempts: 2,
              nextRetryDelayMs: 4_000,
              lastError: "socket closed",
              appTokenConfigured: true,
              botTokenConfigured: true,
            },
            config: { ownerExternalId: "UOWNER", allowedSenderIds: ["U1"] },
            updatedAt: SNAPSHOT_TIMESTAMP,
          },
          {
            accountId: "discord-old",
            botId: BOT_ID,
            platform: "discord",
            displayName: "Old Discord",
            externalAccountId: "discord-old",
            status: "paired",
            updatedAt: SNAPSHOT_TIMESTAMP,
          },
        ],
      },
    });
    const mounted = await mountBotSection("connectors");
    expect(mounted.host.textContent).toContain("Pending Lark");
    expect(mounted.host.textContent).toContain("Lark · Needs enable");
    expect(mounted.host.textContent).toContain("Live connection: Connected");
    expect(mounted.host.textContent).toContain("Retry Slack");
    expect(mounted.host.textContent).toContain("Slack Socket Mode · Reconnecting");
    expect(mounted.host.textContent).toContain("Reconnect attempts: 2");
    expect(mounted.host.textContent).toContain("Owner paired: UOWNER");
    expect(mounted.host.textContent).toContain("Old Discord");
    expect(mounted.host.textContent).toContain("Discord Gateway · Status unavailable");
    expect(mounted.host.textContent).toContain("Last error: socket closed");
    expect(mounted.host.textContent).not.toContain("Lark · Connected");
    await click(byLabel(mounted.host, "Retry Slack"));
    expect(mounted.host.textContent).toContain("Slack app setup");
  });
});

describe("F4 generic Bot webhook mobile UI and hook wiring", () => {
  const automationId = "automation-webhook";
  const webhookView = (overrides: Record<string, unknown> = {}) => ({
    hookId: "bwh_1",
    botId: String(BOT_ID),
    automationId,
    chatId: null,
    enabled: true,
    url: null,
    localPath: "/api/hooks/bwh_1/token-1",
    reachability: "local_only",
    reachabilityNote:
      "No relay hook address is configured for this environment, so only callers that can reach this machine locally can use this path.",
    hmacEnabled: false,
    createdAt: SNAPSHOT_TIMESTAMP,
    updatedAt: SNAPSHOT_TIMESTAMP,
    rotatedAt: null,
    ...overrides,
  });
  const webhookAutomation = (overrides: Record<string, unknown> = {}) => ({
    automationId,
    botId: String(BOT_ID),
    name: "Incoming hook",
    description: null,
    schedule: "event:webhook",
    eventSource: "webhook",
    timeZone: "UTC",
    enabled: true,
    status: "active",
    config: { prompt: "Handle incoming hook" },
    nextRunAt: null,
    lastRunAt: null,
    ...overrides,
  });

  it("wires all five webhook RPCs, guards responses and keeps the one-time secret out of home state", async () => {
    const environmentId = nextEnvironmentId();
    installDefaultHomeHandlers(environmentId);
    const created = webhookView();
    const rotated = webhookView({
      localPath: "/api/hooks/bwh_1/token-2",
      rotatedAt: SNAPSHOT_TIMESTAMP,
    });
    const enabled = webhookView({ localPath: rotated.localPath, hmacEnabled: true });
    const disabled = webhookView({ localPath: rotated.localPath, hmacEnabled: false });
    let hmacCalls = 0;
    setHandler("bots.webhooks.get", () => ({ webhook: null }));
    setHandler("bots.webhooks.create", () => ({ webhook: created }));
    setHandler("bots.webhooks.rotate", () => ({ webhook: rotated }));
    setHandler("bots.webhooks.signature.update", (payload) => {
      hmacCalls += 1;
      const input = payload as { readonly hmacEnabled: boolean; readonly rotateSecret?: boolean };
      if (!input.hmacEnabled) return { webhook: disabled };
      return {
        webhook: enabled,
        hmacSecret: input.rotateSecret === true ? "rotated-secret-once" : "first-secret-once",
      };
    });
    setHandler("bots.webhooks.delete", () => ({ automationId, deleted: true }));

    await mountHome(environmentId);
    await flushMicrotasks();

    await latestHome!.getWebhook(automationId);
    expect(callsFor("bots.webhooks.get")[0]?.payload).toEqual({ botId: BOT_ID, automationId });
    expect(latestHome?.webhooks[automationId]).toBeNull();

    const createdResult = await latestHome!.createWebhook({ automationId });
    expect(callsFor("bots.webhooks.create")[0]?.payload).toEqual({
      botId: BOT_ID,
      automationId,
    });
    expect(createdResult).toMatchObject({ ok: true });
    expect(latestHome?.webhooks[automationId]).toMatchObject({
      hookId: "bwh_1",
      localPath: created.localPath,
      reachability: "local_only",
    });

    await latestHome!.rotateWebhook({ automationId });
    expect(callsFor("bots.webhooks.rotate")[0]?.payload).toEqual({
      botId: BOT_ID,
      automationId,
    });
    expect(latestHome?.webhooks[automationId]?.localPath).toBe(rotated.localPath);

    const enabledResult = await latestHome!.updateWebhookSignature({
      automationId,
      hmacEnabled: true,
    });
    expect(callsFor("bots.webhooks.signature.update")[0]?.payload).toEqual({
      botId: BOT_ID,
      automationId,
      hmacEnabled: true,
    });
    expect(enabledResult).toMatchObject({
      ok: true,
      value: { hmacSecret: "first-secret-once" },
    });
    expect(JSON.stringify(latestHome?.webhooks)).not.toContain("first-secret-once");
    expect(latestHome?.webhooks[automationId]).toMatchObject({ hmacEnabled: true });

    await latestHome!.updateWebhookSignature({
      automationId,
      hmacEnabled: true,
      rotateSecret: true,
    });
    expect(callsFor("bots.webhooks.signature.update")[1]?.payload).toEqual({
      botId: BOT_ID,
      automationId,
      hmacEnabled: true,
      rotateSecret: true,
    });
    await latestHome!.updateWebhookSignature({ automationId, hmacEnabled: false });
    expect(callsFor("bots.webhooks.signature.update")[2]?.payload).toEqual({
      botId: BOT_ID,
      automationId,
      hmacEnabled: false,
    });
    expect(hmacCalls).toBe(3);

    await latestHome!.deleteWebhook({ automationId });
    expect(callsFor("bots.webhooks.delete")[0]?.payload).toEqual({
      botId: BOT_ID,
      automationId,
    });
    expect(latestHome?.webhooks[automationId]).toBeNull();
  });

  it("drops a delayed webhook response after another Bot is selected", async () => {
    const environmentId = nextEnvironmentId();
    const betaId = BotId.make("bot-2");
    installDefaultHomeHandlers(environmentId);
    setHandler("bots.workspace.get", (payload) => {
      const target = (payload as { readonly botId: BotId }).botId;
      return workspaceSnapshot(environmentId, {
        bot: {
          ...workspaceSnapshot(environmentId).bot,
          botId: String(target),
          name: target === BOT_ID ? "Alpha" : "Beta",
        },
      });
    });
    const gate = deferred<{ readonly webhook: ReturnType<typeof webhookView> }>();
    setHandler("bots.webhooks.get", () => gate.promise);

    const mounted = await mountHome(environmentId, BOT_ID);
    await flushMicrotasks();
    let pendingGet!: Promise<unknown>;
    await act(async () => {
      pendingGet = latestHomeRaw!.getWebhook(automationId);
      await Promise.resolve();
    });
    await flushMicrotasks();
    expect(callsFor("bots.webhooks.get")[0]?.payload).toEqual({
      botId: BOT_ID,
      automationId,
    });

    await mounted.rerender(createElement(HomeProbe, { environmentId, botId: betaId }));
    await flushMicrotasks();
    expect(latestHome?.bot?.name).toBe("Beta");

    await act(async () => {
      gate.resolve({ webhook: webhookView({ botId: String(BOT_ID) }) });
      await pendingGet;
    });
    await flushMicrotasks();
    expect(latestHome?.webhooks[automationId]).toBeUndefined();
  });

  it("drops webhook state and discards a late getWebhook response after deleting the automation", async () => {
    const environmentId = nextEnvironmentId();
    installDefaultHomeHandlers(environmentId);
    const gate = deferred<{ readonly webhook: ReturnType<typeof webhookView> }>();
    let getCalls = 0;
    setHandler("bots.webhooks.get", () => {
      getCalls += 1;
      if (getCalls === 1) return { webhook: webhookView() };
      return gate.promise;
    });
    setHandler("bots.automations.delete", () => ({ automationId, deleted: true }));

    await mountHome(environmentId);
    await flushMicrotasks();
    await latestHome!.getWebhook(automationId);
    expect(latestHome?.webhooks[automationId]).toMatchObject({ hookId: "bwh_1" });

    let pendingGet!: Promise<unknown>;
    await act(async () => {
      pendingGet = latestHomeRaw!.getWebhook(automationId);
      await Promise.resolve();
    });
    await flushMicrotasks();
    expect(callsFor("bots.webhooks.get")).toHaveLength(2);

    await latestHome!.deleteAutomation(automationId);
    expect(callsFor("bots.automations.delete")[0]?.payload).toEqual({ automationId });
    expect(Object.prototype.hasOwnProperty.call(latestHome?.webhooks ?? {}, automationId)).toBe(
      false,
    );

    await act(async () => {
      gate.resolve({ webhook: webhookView({ localPath: "/api/hooks/bwh_1/token-late" }) });
      await pendingGet;
    });
    await flushMicrotasks();
    expect(Object.prototype.hasOwnProperty.call(latestHome?.webhooks ?? {}, automationId)).toBe(
      false,
    );
    expect(latestHome?.webhooks[automationId]).toBeUndefined();
  });

  it("creates and loads a webhook URL, explains local-only reachability and copies it", async () => {
    const getWebhook = vi.fn(async () => ({
      ok: true as const,
      value: { webhook: null },
    }));
    const createWebhook = vi.fn(async () => ({
      ok: true as const,
      value: { webhook: webhookView() },
    }));
    configureComponentMocks({
      home: {
        automations: [webhookAutomation()],
        getWebhook,
        createWebhook,
      },
    });
    const mounted = await mountBotSection("automations");
    expect(mounted.host.textContent).toContain("Webhook");

    await click(byLabelPrefix(mounted.host, "Webhook"));
    await mounted.flush();
    expect(getWebhook).toHaveBeenCalledWith({ automationId });
    expect(mounted.host.textContent).toContain("Create webhook URL");
    expect(mounted.host.textContent).not.toContain("/api/hooks/bwh_1/token-1");

    await click(byLabelPrefix(mounted.host, "Create webhook URL"));
    await mounted.flush();
    expect(createWebhook).toHaveBeenCalledWith({ automationId });
    expect(mounted.host.textContent).toContain("/api/hooks/bwh_1/token-1");
    expect(mounted.host.textContent).toContain("Local network only");
    expect(mounted.host.textContent).toContain(
      "No relay hook address is configured for this environment",
    );

    await click(byLabelPrefix(mounted.host, "Copy webhook URL"));
    expect(mocks.clipboardWrites).toContain("/api/hooks/bwh_1/token-1");
    expect(byLabelPrefix(mounted.host, "Copied")).toBeDefined();
  });

  it("enables, rotates and disables HMAC signing with a one-time secret that clears after dismissal", async () => {
    let current = webhookView();
    const getWebhook = vi.fn(async () => ({
      ok: true as const,
      value: { webhook: current },
    }));
    const updateWebhookSignature = vi.fn(
      async (input: { readonly hmacEnabled: boolean; readonly rotateSecret?: boolean }) => {
        if (!input.hmacEnabled) {
          current = webhookView({ hmacEnabled: false });
          return { ok: true as const, value: { webhook: current } };
        }
        current = webhookView({ hmacEnabled: true });
        return {
          ok: true as const,
          value: {
            webhook: current,
            hmacSecret: input.rotateSecret === true ? "second-once-secret" : "first-once-secret",
          },
        };
      },
    );
    configureComponentMocks({
      home: {
        automations: [webhookAutomation()],
        getWebhook,
        updateWebhookSignature,
      },
    });
    const mounted = await mountBotSection("automations");
    await click(byLabelPrefix(mounted.host, "Webhook"));
    await mounted.flush();

    const signingSwitch = () => byLabel(mounted.host, "HMAC-SHA256 signing");
    expect(signingSwitch().getAttribute("aria-checked")).toBe("false");
    await click(signingSwitch());
    expect(updateWebhookSignature).toHaveBeenLastCalledWith({
      automationId,
      hmacEnabled: true,
    });
    expect(signingSwitch().getAttribute("aria-checked")).toBe("true");
    expect(mounted.host.textContent).toContain("Signing secret shown once");
    expect(mounted.host.textContent).toContain("first-once-secret");

    await click(byLabelPrefix(mounted.host, "Copy signing secret"));
    expect(mocks.clipboardWrites).toContain("first-once-secret");
    expect(byLabelPrefix(mounted.host, "Copied")).toBeDefined();

    await click(byText(mounted.host, "Dismiss"));
    expect(mounted.host.textContent).not.toContain("first-once-secret");
    expect(mounted.host.textContent).not.toContain("Signing secret shown once");

    await click(byLabelPrefix(mounted.host, "Rotate signing secret"));
    expect(updateWebhookSignature).toHaveBeenLastCalledWith({
      automationId,
      hmacEnabled: true,
      rotateSecret: true,
    });
    expect(mounted.host.textContent).toContain("second-once-secret");
    await click(byLabel(mounted.host, "Close Webhook"));
    await mounted.flush();

    await click(byLabelPrefix(mounted.host, "Webhook"));
    await mounted.flush();
    expect(getWebhook).toHaveBeenCalledTimes(2);
    expect(mounted.host.textContent).not.toContain("second-once-secret");
    expect(signingSwitch().getAttribute("aria-checked")).toBe("true");

    await click(signingSwitch());
    expect(updateWebhookSignature).toHaveBeenLastCalledWith({
      automationId,
      hmacEnabled: false,
    });
    expect(signingSwitch().getAttribute("aria-checked")).toBe("false");
  });

  it("rotates the webhook URL and deletes the webhook after confirmation", async () => {
    const initial = webhookView();
    const rotated = webhookView({
      localPath: "/api/hooks/bwh_1/token-rotated",
      rotatedAt: SNAPSHOT_TIMESTAMP,
    });
    const getWebhook = vi.fn(async () => ({
      ok: true as const,
      value: { webhook: initial },
    }));
    const rotateWebhook = vi.fn(async () => ({
      ok: true as const,
      value: { webhook: rotated },
    }));
    const deleteWebhook = vi.fn(async () => ({
      ok: true as const,
      value: { automationId, deleted: true },
    }));
    configureComponentMocks({
      home: {
        automations: [webhookAutomation()],
        getWebhook,
        rotateWebhook,
        deleteWebhook,
      },
    });
    const mounted = await mountBotSection("automations");
    await click(byLabelPrefix(mounted.host, "Webhook"));
    await mounted.flush();
    expect(mounted.host.textContent).toContain("/api/hooks/bwh_1/token-1");

    await click(byLabelPrefix(mounted.host, "Rotate URL"));
    expect(mocks.confirmRequests.at(-1)?.title).toBe("Rotate webhook URL?");
    expect(mocks.confirmRequests.at(-1)?.message).toBe(
      "The current URL stops working immediately.",
    );
    expect(rotateWebhook).not.toHaveBeenCalled();
    expect(mounted.host.textContent).toContain("/api/hooks/bwh_1/token-1");

    await click(byLabelPrefix(mounted.host, "Rotate URL"));
    await act(async () => {
      mocks.confirmRequests.at(-1)?.onConfirm();
      await Promise.resolve();
    });
    await flushMicrotasks();
    expect(rotateWebhook).toHaveBeenCalledWith({ automationId });
    expect(mounted.host.textContent).toContain("/api/hooks/bwh_1/token-rotated");
    expect(mounted.host.textContent).not.toContain("/api/hooks/bwh_1/token-1");

    await click(byLabelPrefix(mounted.host, "Delete webhook"));
    expect(mocks.confirmRequests.at(-1)?.title).toBe("Delete webhook?");
    expect(mocks.confirmRequests.at(-1)?.destructive).toBe(true);
    await act(async () => {
      mocks.confirmRequests.at(-1)?.onConfirm();
      await Promise.resolve();
    });
    await flushMicrotasks();
    expect(deleteWebhook).toHaveBeenCalledWith({ automationId });
    expect(mounted.host.textContent).toContain("Deleted the webhook.");
    expect(mounted.host.textContent).toContain("Create webhook URL");
  });

  it("wires webhook callbacks and cached webhook state explicitly from the automations page", async () => {
    const hookModule = await import("./useMobileBots");
    expect("publishMobileBotHomeWebhookActions" in hookModule).toBe(false);
    expect("mobileBotHomeWebhookActionsForBot" in hookModule).toBe(false);

    const pendingGet = deferred<{
      readonly ok: true;
      readonly value: { readonly webhook: null };
    }>();
    const getWebhook = vi.fn(async () => pendingGet.promise);
    const createWebhook = vi.fn(async () => ({
      ok: true as const,
      value: { webhook: webhookView() },
    }));
    configureComponentMocks({
      home: {
        automations: [webhookAutomation()],
        webhooks: { [automationId]: webhookView() },
        getWebhook,
        createWebhook,
      },
    });
    const mounted = await mountBotSection("automations");
    await click(byLabelPrefix(mounted.host, "Webhook"));
    expect(getWebhook).toHaveBeenCalledWith({ automationId });
    expect(mounted.host.textContent).toContain("/api/hooks/bwh_1/token-1");

    await act(async () => {
      pendingGet.resolve({ ok: true, value: { webhook: null } });
      await Promise.resolve();
    });
    await mounted.flush();
    expect(mounted.host.textContent).toContain("Create webhook URL");

    await click(byLabelPrefix(mounted.host, "Create webhook URL"));
    expect(createWebhook).toHaveBeenCalledWith({ automationId });
    expect(mounted.host.textContent).toContain("/api/hooks/bwh_1/token-1");
  });

  it("blocks dismissing the webhook sheet while a webhook request is in flight", async () => {
    const rotateGate = deferred<{
      readonly ok: true;
      readonly value: { readonly webhook: ReturnType<typeof webhookView> };
    }>();
    const getWebhook = vi.fn(async () => ({
      ok: true as const,
      value: { webhook: webhookView() },
    }));
    const rotateWebhook = vi.fn(async () => rotateGate.promise);
    configureComponentMocks({
      home: {
        automations: [webhookAutomation()],
        getWebhook,
        rotateWebhook,
      },
    });
    const mounted = await mountBotSection("automations");
    await click(byLabelPrefix(mounted.host, "Webhook"));
    await mounted.flush();
    const sheet = () => mounted.host.querySelector<HTMLElement>("[data-dismiss-disabled]");
    expect(sheet()?.getAttribute("data-dismiss-disabled")).toBe("false");

    await click(byLabelPrefix(mounted.host, "Rotate URL"));
    await act(async () => {
      mocks.confirmRequests.at(-1)?.onConfirm();
      await Promise.resolve();
    });
    await flushMicrotasks();
    expect(rotateWebhook).toHaveBeenCalledWith({ automationId });
    expect(sheet()?.getAttribute("data-dismiss-disabled")).toBe("true");

    await click(byLabel(mounted.host, "Close Webhook"));
    expect(sheet()).not.toBeNull();

    await act(async () => {
      rotateGate.resolve({
        ok: true,
        value: {
          webhook: webhookView({
            localPath: "/api/hooks/bwh_1/token-rotated",
            rotatedAt: SNAPSHOT_TIMESTAMP,
          }),
        },
      });
      await Promise.resolve();
    });
    await flushMicrotasks();
    expect(sheet()?.getAttribute("data-dismiss-disabled")).toBe("false");
    expect(mounted.host.textContent).toContain("/api/hooks/bwh_1/token-rotated");

    await click(byLabel(mounted.host, "Close Webhook"));
    await mounted.flush();
    expect(sheet()).toBeNull();
  });

  it("shows a visible error when copying the webhook URL or one-time secret fails", async () => {
    const getWebhook = vi.fn(async () => ({
      ok: true as const,
      value: { webhook: webhookView() },
    }));
    const updateWebhookSignature = vi.fn(async () => ({
      ok: true as const,
      value: {
        webhook: webhookView({ hmacEnabled: true }),
        hmacSecret: "secret-once",
      },
    }));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      mocks.clipboardFails = true;
      configureComponentMocks({
        home: {
          automations: [webhookAutomation()],
          getWebhook,
          updateWebhookSignature,
        },
      });
      const mounted = await mountBotSection("automations");
      await click(byLabelPrefix(mounted.host, "Webhook"));
      await mounted.flush();
      await click(byLabelPrefix(mounted.host, "Copy webhook URL"));
      expect(mounted.host.textContent).toContain(
        "Could not copy to clipboard. Copy the value manually.",
      );
      expect(mounted.host.textContent).not.toContain("Copied");

      await mounted.unmount();
      mocks.clipboardWrites = [];
      const secretMounted = await mountBotSection("automations");
      await click(byLabelPrefix(secretMounted.host, "Webhook"));
      await secretMounted.flush();
      await click(byLabel(secretMounted.host, "HMAC-SHA256 signing"));
      expect(secretMounted.host.textContent).toContain("secret-once");
      expect(secretMounted.host.textContent).not.toContain("Could not copy");
      await click(byLabelPrefix(secretMounted.host, "Copy signing secret"));
      expect(secretMounted.host.textContent).toContain(
        "Could not copy to clipboard. Copy the value manually.",
      );
      expect(mocks.clipboardWrites).toEqual([]);
    } finally {
      errorSpy.mockRestore();
      mocks.clipboardFails = false;
    }
  });
});

describe("mobile Bot offer shared runner and change sync behavior", () => {
  it("routes offer RPCs through the shared mobile runner and refreshes only focused matching bot_offer changes", async () => {
    const environmentId = nextEnvironmentId();
    const otherEnvironmentId = nextEnvironmentId();
    const offerId = BotOfferId.make("bot-offer:mobile-1");
    const otherOfferId = BotOfferId.make("bot-offer:mobile-2");
    const offerOf = (
      offerIdValue: string,
      state: "open" | "dismissed",
      environmentIdValue: string,
    ) => ({
      offerId: offerIdValue,
      proposer: {
        botId: String(BOT_ID),
        botName: "Triage Bot",
        chatId: "chat-1",
        threadId: String(THREAD_ID),
      },
      state,
      proposal: {
        name: "Inbox Helper",
        purpose: "Triage incoming issues every morning.",
        templateId: "inbox",
      },
      destination: { environmentId: environmentIdValue, label: "Mac Studio" },
      createdAt: SNAPSHOT_TIMESTAMP,
      updatedAt: SNAPSHOT_TIMESTAMP,
      createdBotId: null,
      createdBotExists: false,
      resolvedAt: state === "dismissed" ? SNAPSHOT_TIMESTAMP : null,
    });
    let matchingState: "open" | "dismissed" = "open";
    const gets: Array<{ readonly environmentId: string; readonly offerId: string }> = [];
    const previewNames: string[] = [];
    setHandler("bots.offers.get", (payload, env) => {
      const input = payload as { readonly offerId: string };
      gets.push({ environmentId: env, offerId: input.offerId });
      const state =
        env === String(environmentId) && input.offerId === String(offerId) ? matchingState : "open";
      return { offer: offerOf(input.offerId, state, env) };
    });
    setHandler("bots.offers.preview", (payload) => {
      const input = payload as {
        readonly offerId: string;
        readonly name?: string;
        readonly purpose?: string;
      };
      previewNames.push(input.name ?? "Inbox Helper");
      return {
        preview: {
          offerId: input.offerId,
          state: "open",
          proposal: {
            name: input.name ?? "Inbox Helper",
            purpose: input.purpose ?? "Triage incoming issues every morning.",
            templateId: "inbox",
          },
          template: null,
          destination: { environmentId: String(environmentId), label: "Mac Studio" },
          issues: [],
          previewDigest: "digest-1",
          canConfirm: true,
        },
      };
    });
    const store = getThreadBotOfferStore();
    const matching = store.controller(environmentId, offerId);
    const otherOffer = store.controller(environmentId, otherOfferId);
    const otherEnvironment = store.controller(otherEnvironmentId, offerId);
    for (const controller of [matching, otherOffer, otherEnvironment]) {
      controller.setAccess({ canRead: true, canOperate: true });
      await actCall(() => controller.refresh());
    }
    expect(callsFor("bots.offers.get")).toHaveLength(3);
    expect(callsFor("bots.offers.get").map((call) => call.environmentId)).toEqual([
      String(environmentId),
      String(environmentId),
      String(otherEnvironmentId),
    ]);
    expect(matching.getSnapshot().phase).toBe("open");
    expect(previewNames).toEqual(["Inbox Helper", "Inbox Helper", "Inbox Helper"]);

    const getsBeforeChanges = callsFor("bots.offers.get").length;
    matching.startEdit();
    matching.setDraftName("Local edit");
    setHandler("bots.changes.list", (payload) => {
      const input = payload as { readonly sinceSeq: number };
      if (input.sinceSeq === 0) {
        return {
          latestSeq: 1,
          changes: [
            {
              seq: 1,
              resourceKind: "bot_offer",
              resourceId: String(offerId),
              botId: String(BOT_ID),
              version: 1,
              deleted: false,
              createdAt: SNAPSHOT_TIMESTAMP,
            },
          ],
          resetRequired: false,
        };
      }
      if (input.sinceSeq === 1) {
        return {
          latestSeq: 2,
          changes: [
            {
              seq: 2,
              resourceKind: "bot_offer",
              resourceId: String(offerId),
              botId: String(BOT_ID),
              version: 2,
              deleted: false,
              createdAt: SNAPSHOT_TIMESTAMP,
            },
          ],
          resetRequired: false,
        };
      }
      return { latestSeq: 2, changes: [], resetRequired: false };
    });
    mocks.navigationFocused = false;
    const blurred = await mount(createElement(BotChangesSyncProbe, { environmentId }));
    expect(callsFor("bots.changes.list")).toHaveLength(0);
    await blurred.unmount();

    mocks.navigationFocused = true;
    previewNames.length = 0;
    const first = await mount(createElement(BotChangesSyncProbe, { environmentId }));
    await first.flush();
    expect(callsFor("bots.changes.list")[0]?.payload).toMatchObject({ sinceSeq: 0 });
    expect(callsFor("bots.offers.get")).toHaveLength(getsBeforeChanges + 1);
    expect(callsFor("bots.offers.get").at(-1)).toMatchObject({
      environmentId: String(environmentId),
      payload: { offerId },
    });
    expect(matching.getSnapshot().phase).toBe("open");
    expect(matching.getSnapshot().editing).toBe(true);
    expect(matching.getSnapshot().draft.name).toBe("Local edit");
    expect(previewNames).toEqual(["Local edit"]);
    expect(callsFor("bots.summaries.list")).toHaveLength(0);
    expect(callsFor("bots.workspace.get")).toHaveLength(0);
    await first.unmount();

    matchingState = "dismissed";
    const second = await mount(createElement(BotChangesSyncProbe, { environmentId }));
    await second.flush();
    expect(callsFor("bots.changes.list")[1]?.payload).toMatchObject({ sinceSeq: 1 });
    expect(callsFor("bots.offers.get")).toHaveLength(getsBeforeChanges + 2);
    expect(callsFor("bots.offers.get").at(-1)).toMatchObject({
      environmentId: String(environmentId),
      payload: { offerId },
    });
    expect(matching.getSnapshot().phase).toBe("dismissed");
    expect(otherOffer.getSnapshot().phase).toBe("open");
    expect(otherEnvironment.getSnapshot().phase).toBe("open");
    expect(gets.filter((entry) => entry.offerId === String(otherOfferId))).toHaveLength(1);
    expect(gets.filter((entry) => entry.environmentId === String(otherEnvironmentId))).toHaveLength(
      1,
    );
    await second.unmount();
  });
});
