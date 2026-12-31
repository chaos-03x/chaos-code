// oxlint-disable t3code/no-dom-test-environment -- the standalone mobile editor is exercised in jsdom because the mobile reactTests list is outside this task whitelist
// oxlint-disable t3code/no-mock-soup-in-tests -- React Native, Expo and native Menu modules have no Node implementation; these harnesses map them to DOM elements with real action handlers
// @vitest-environment jsdom
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { createModelCapabilities } from "@t3tools/shared/model";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

import type { ModelOption } from "../../../lib/modelOptions";
import {
  BotModelDefaultsEditor,
  type BotModelDefaultsEditorProps,
  type BotModelDefaultsSaveInput,
} from "./BotModelDefaultsEditor";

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
    useSharedValue: (value: unknown) => ({ value, get: () => value, set: () => {} }),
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

vi.mock("react-native", async () => {
  const React = await import("react");
  type AccessibilityProps = {
    readonly accessibilityRole?: string;
    readonly accessibilityLabel?: string;
    readonly accessibilityState?: {
      readonly disabled?: boolean;
      readonly busy?: boolean;
      readonly selected?: boolean;
      readonly checked?: boolean;
    };
    readonly disabled?: boolean;
    readonly testID?: string;
    readonly className?: string;
  };
  const domAccessibility = (props: AccessibilityProps) => ({
    role: props.accessibilityRole,
    "aria-label": props.accessibilityLabel,
    "aria-disabled":
      props.disabled === true || props.accessibilityState?.disabled === true ? "true" : undefined,
    "aria-busy": props.accessibilityState?.busy === true ? "true" : undefined,
    "aria-selected":
      props.accessibilityState?.selected === undefined
        ? undefined
        : String(props.accessibilityState.selected),
    "aria-checked":
      props.accessibilityState?.checked === undefined
        ? undefined
        : String(props.accessibilityState.checked),
    "data-class": props.className,
  });
  const View = (props: AccessibilityProps & { readonly children?: ReactNode }) =>
    React.createElement(
      "div",
      { "data-testid": props.testID, ...domAccessibility(props) },
      props.children,
    );
  const Pressable = (
    props: AccessibilityProps & {
      readonly children?: ReactNode;
      readonly onPress?: () => void;
    },
  ) =>
    React.createElement(
      "button",
      {
        type: "button",
        "data-testid": props.testID,
        disabled: props.disabled === true,
        ...domAccessibility(props),
        onClick: props.disabled === true ? undefined : props.onPress,
      },
      props.children,
    );
  const Text = (
    props: AccessibilityProps & {
      readonly children?: ReactNode;
      readonly numberOfLines?: number;
    },
  ) =>
    React.createElement(
      "span",
      {
        "data-testid": props.testID,
        role: props.accessibilityRole,
      },
      props.children,
    );
  return {
    Platform: { OS: "ios" },
    Pressable,
    View,
    Text,
    ActivityIndicator: () => null,
    AccessibilityInfo: { announceForAccessibility() {} },
    TextInput: () => null,
    useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
    StyleSheet: {
      create: <T,>(styles: T) => styles,
      flatten: <T,>(style: T) => style,
    },
  };
});

vi.mock("../../../components/ui/Notice", async () => {
  const React = await import("react");
  return {
    Notice: (props: { readonly message: string }) =>
      React.createElement("div", { role: "alert" }, props.message),
  };
});

vi.mock("../../../components/ui/ThemedSwitch", () => ({
  ThemedSwitch: () => null,
}));

vi.mock("../../../components/ui/Sheet", async () => {
  const React = await import("react");
  return {
    Sheet: (props: { readonly title: string; readonly children?: ReactNode }) =>
      React.createElement("div", { "aria-label": props.title }, props.children),
  };
});

vi.mock("../../../components/ui/SheetScrollView", async () => {
  const React = await import("react");
  return {
    SheetScrollView: (props: { readonly children?: ReactNode }) =>
      React.createElement("div", null, props.children),
  };
});

vi.mock("../../../components/ui/AppActivityIndicator", () => ({
  AppActivityIndicator: () => null,
}));

vi.mock("../../../components/ui/AppSymbol", () => ({
  SymbolView: () => null,
}));

vi.mock("../../../components/ui/Menu", async () => {
  const React = await import("react");
  type Action = {
    readonly id: string;
    readonly title: string;
    readonly subtitle?: string;
    readonly state?: string;
    readonly attributes?: { readonly disabled?: boolean };
    readonly subactions?: ReadonlyArray<Action>;
  };
  const renderActions = (
    actions: ReadonlyArray<Action>,
    onPressAction?: (event: { readonly nativeEvent: { readonly event: string } }) => void,
  ): ReactNode[] =>
    actions.flatMap((action) => [
      React.createElement(
        "button",
        {
          key: action.id,
          type: "button",
          "data-menu-action": action.id,
          "aria-label": action.title,
          "data-menu-state": action.state,
          disabled: action.attributes?.disabled === true || action.subactions !== undefined,
          onClick: () =>
            action.subactions === undefined
              ? onPressAction?.({ nativeEvent: { event: action.id } })
              : undefined,
        },
        action.title,
      ),
      ...(action.subactions === undefined ? [] : renderActions(action.subactions, onPressAction)),
    ]);
  return {
    Menu: (props: {
      readonly children?: ReactNode;
      readonly actions?: ReadonlyArray<Action>;
      readonly onPressAction?: (event: {
        readonly nativeEvent: { readonly event: string };
      }) => void;
    }) =>
      React.createElement(
        "div",
        { "data-menu": "true" },
        props.children,
        ...renderActions(props.actions ?? [], props.onPressAction),
      ),
  };
});

const codexInstanceId = ProviderInstanceId.make("codex");
const reasoningCapabilities = createModelCapabilities({
  optionDescriptors: [
    {
      id: "reasoningEffort",
      label: "Reasoning effort",
      type: "select",
      options: [
        { id: "low", label: "Low", isDefault: true },
        { id: "high", label: "High" },
      ],
      currentValue: "low",
    },
  ],
});
const gptSelection: ModelSelection = { instanceId: codexInstanceId, model: "gpt-5.4" };
const plainSelection: ModelSelection = { instanceId: codexInstanceId, model: "plain" };
const modelOptions: ReadonlyArray<ModelOption> = [
  {
    key: "codex:gpt-5.4",
    slug: "gpt-5.4",
    label: "GPT-5.4",
    shortName: "GPT-5.4",
    subtitle: "",
    providerKey: "codex",
    providerLabel: "Codex",
    providerDriver: "codex",
    isDefault: true,
    isLegacy: false,
    capabilities: reasoningCapabilities,
    selection: gptSelection,
  },
  {
    key: "codex:plain",
    slug: "plain",
    label: "Plain model",
    subtitle: "",
    providerKey: "codex",
    providerLabel: "Codex",
    providerDriver: "codex",
    isDefault: false,
    isLegacy: false,
    capabilities: null,
    selection: plainSelection,
  },
];

const roots: Root[] = [];
const elements: HTMLElement[] = [];

const drain = async (): Promise<void> => {
  for (let hop = 0; hop < 24; hop += 1) await Promise.resolve();
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function renderEditor(overrides: Partial<BotModelDefaultsEditorProps> = {}) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  elements.push(container);
  const defaults: BotModelDefaultsEditorProps = {
    botDefaultModelSelection: null,
    workerDefaultModelSelection: null,
    modelOptions,
    editable: true,
    saving: false,
    onSave: vi.fn(),
  };
  let currentProps: BotModelDefaultsEditorProps = { ...defaults, ...overrides };
  const renderElement = () => createElement(BotModelDefaultsEditor, currentProps);
  await act(async () => {
    root.render(renderElement());
    await drain();
  });
  return {
    container,
    rerender: async (next: Partial<BotModelDefaultsEditorProps>) => {
      currentProps = { ...currentProps, ...next };
      await act(async () => {
        root.render(renderElement());
        await drain();
      });
    },
    unmount: async () => {
      await act(async () => {
        root.unmount();
      });
      const index = roots.indexOf(root);
      if (index >= 0) roots.splice(index, 1);
      container.remove();
    },
  };
}

function buttonByLabel(container: HTMLElement, label: string): HTMLButtonElement {
  const target = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.getAttribute("aria-label") === label || button.textContent?.trim() === label,
  );
  if (target === undefined) throw new Error(`Missing button: ${label}`);
  return target;
}

function buttonByLabelPrefix(container: HTMLElement, prefix: string): HTMLButtonElement {
  const target = [...container.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
    button.getAttribute("aria-label")?.startsWith(prefix),
  );
  if (target === undefined) throw new Error(`Missing button starting with: ${prefix}`);
  return target;
}

async function press(container: HTMLElement, label: string): Promise<void> {
  const target = buttonByLabel(container, label);
  await act(async () => {
    target.click();
    await drain();
  });
}

async function pressPrefix(container: HTMLElement, prefix: string): Promise<void> {
  const target = buttonByLabelPrefix(container, prefix);
  await act(async () => {
    target.click();
    await drain();
  });
}

async function openPicker(container: HTMLElement, field: "bot" | "worker"): Promise<void> {
  await pressPrefix(container, field === "bot" ? "Bot default model" : "Worker default model");
}

async function closePicker(container: HTMLElement): Promise<void> {
  await press(container, "Done");
}

async function flush(): Promise<void> {
  await act(async () => {
    await drain();
  });
}

describe("BotModelDefaultsEditor mobile surface", () => {
  it("renders labeled defaults with server default and inherited worker placeholders without saving", async () => {
    const onSave = vi.fn();
    const { container, rerender } = await renderEditor({ onSave });

    expect(container.textContent).toContain("Model defaults");
    expect(container.textContent).toContain("Bot default model");
    expect(container.textContent).toContain("Worker default model");
    expect(buttonByLabel(container, "Bot default model, Server default").disabled).toBe(false);
    expect(buttonByLabel(container, "Worker default model, Inherit current Bot run").disabled).toBe(
      false,
    );
    expect(container.textContent).not.toContain("Save model defaults");
    expect(onSave).not.toHaveBeenCalled();

    await rerender({
      botDefaultModelSelection: gptSelection,
      workerDefaultModelSelection: plainSelection,
    });
    expect(buttonByLabel(container, "Bot default model, Codex · GPT-5.4")).toBeTruthy();
    expect(buttonByLabel(container, "Worker default model, Codex · Plain model")).toBeTruthy();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("clears one field independently and submits only that nullable field", async () => {
    const onSave = vi.fn<(input: BotModelDefaultsSaveInput) => Promise<boolean>>(async () => true);
    const savedBot: ModelSelection = {
      ...gptSelection,
      options: [{ id: "reasoningEffort", value: "high" }],
    };
    const { container, rerender } = await renderEditor({
      botDefaultModelSelection: savedBot,
      workerDefaultModelSelection: plainSelection,
      onSave,
    });

    await openPicker(container, "bot");
    await press(container, "Clear selection");
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith({ botDefaultModelSelection: null });
    expect(onSave.mock.calls[0]?.[0]).not.toHaveProperty("workerDefaultModelSelection");
    expect(buttonByLabel(container, "Bot default model, Server default")).toBeTruthy();
    await closePicker(container);

    await rerender({ botDefaultModelSelection: null });
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("clears both fields independently and submits both nullable keys", async () => {
    const onSave = vi.fn<(input: BotModelDefaultsSaveInput) => Promise<boolean>>(async () => true);
    const { container } = await renderEditor({
      botDefaultModelSelection: gptSelection,
      workerDefaultModelSelection: plainSelection,
      onSave,
    });

    await openPicker(container, "bot");
    await press(container, "Clear selection");
    await closePicker(container);
    expect(buttonByLabel(container, "Bot default model, Server default")).toBeTruthy();
    expect(buttonByLabel(container, "Worker default model, Codex · Plain model")).toBeTruthy();

    await openPicker(container, "worker");
    await press(container, "Clear selection");
    await closePicker(container);

    expect(onSave).toHaveBeenCalledTimes(2);
    expect(onSave).toHaveBeenNthCalledWith(1, { botDefaultModelSelection: null });
    expect(onSave).toHaveBeenNthCalledWith(2, { workerDefaultModelSelection: null });
  });

  it("picks a worker model from environment options and submits only the worker field", async () => {
    const onSave = vi.fn<(input: BotModelDefaultsSaveInput) => Promise<boolean>>(async () => true);
    const { container } = await renderEditor({
      botDefaultModelSelection: gptSelection,
      onSave,
    });

    await openPicker(container, "worker");
    await press(container, "Codex · Plain model");
    expect(buttonByLabel(container, "Worker default model, Codex · Plain model")).toBeTruthy();
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith({ workerDefaultModelSelection: plainSelection });
    expect(onSave.mock.calls[0]?.[0]).not.toHaveProperty("botDefaultModelSelection");
  });

  it("keeps saved options when the same model is picked again", async () => {
    const onSave = vi.fn<(input: BotModelDefaultsSaveInput) => Promise<boolean>>(async () => true);
    const savedBot: ModelSelection = {
      ...gptSelection,
      options: [{ id: "reasoningEffort", value: "high" }],
    };
    const { container } = await renderEditor({
      botDefaultModelSelection: savedBot,
      onSave,
    });

    await openPicker(container, "bot");
    expect(container.textContent).toContain("Reasoning effort");
    expect(buttonByLabel(container, "High")).toBeTruthy();
    expect(buttonByLabel(container, "Codex · GPT-5.4").getAttribute("aria-checked")).toBe("true");
    await press(container, "Codex · GPT-5.4");
    expect(buttonByLabel(container, "Codex · GPT-5.4").getAttribute("aria-checked")).toBe("true");
    expect(buttonByLabel(container, "High").getAttribute("aria-checked")).toBe("true");
    expect(onSave).not.toHaveBeenCalled();
  });

  it("changes effort from the selected model capabilities without dropping the model", async () => {
    const onSave = vi.fn<(input: BotModelDefaultsSaveInput) => Promise<boolean>>(async () => true);
    const { container } = await renderEditor({
      botDefaultModelSelection: gptSelection,
      onSave,
    });

    await openPicker(container, "bot");
    expect(container.textContent).toContain("Reasoning effort");
    expect(buttonByLabel(container, "Low").getAttribute("aria-checked")).toBe("true");
    await press(container, "High");
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith({
      botDefaultModelSelection: {
        instanceId: codexInstanceId,
        model: "gpt-5.4",
        options: [{ id: "reasoningEffort", value: "high" }],
      },
    });
    expect(onSave.mock.calls[0]?.[0]).not.toHaveProperty("workerDefaultModelSelection");
  });

  it("preserves and indicates an unknown saved option, then replaces or clears it", async () => {
    const onSave = vi.fn<(input: BotModelDefaultsSaveInput) => Promise<boolean>>(async () => true);
    const offlineSelection: ModelSelection = {
      instanceId: ProviderInstanceId.make("offline"),
      model: "legacy-model",
      options: [{ id: "reasoningEffort", value: "high" }],
    };
    const first = await renderEditor({
      botDefaultModelSelection: offlineSelection,
      onSave,
    });

    expect(
      buttonByLabel(
        first.container,
        "Bot default model, offline · legacy-model (saved, unavailable)",
      ),
    ).toBeTruthy();
    await openPicker(first.container, "bot");
    expect(first.container.textContent).toContain(
      "Saved option is unavailable or offline on this environment. It is kept until you change or clear it.",
    );
    expect(buttonByLabel(first.container, "legacy-model").getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(onSave).not.toHaveBeenCalled();
    await press(first.container, "Codex · GPT-5.4");
    expect(buttonByLabel(first.container, "Bot default model, Codex · GPT-5.4")).toBeTruthy();
    expect(onSave).toHaveBeenCalledWith({ botDefaultModelSelection: gptSelection });
    await first.unmount();

    const clearSave = vi.fn(async () => true);
    const second = await renderEditor({
      botDefaultModelSelection: offlineSelection,
      onSave: clearSave,
    });
    await openPicker(second.container, "bot");
    await press(second.container, "Clear selection");
    expect(buttonByLabel(second.container, "Bot default model, Server default")).toBeTruthy();
    expect(clearSave).toHaveBeenCalledWith({ botDefaultModelSelection: null });
  });

  it("disables controls in read-only and saving states without saving on initial render", async () => {
    const onSave = vi.fn();
    const { container, rerender } = await renderEditor({
      botDefaultModelSelection: gptSelection,
      workerDefaultModelSelection: plainSelection,
      editable: false,
      onSave,
    });

    expect(
      container.querySelector('[data-testid="bot-model-defaults-read-only"]')?.textContent,
    ).toBe("Read only");
    expect(buttonByLabel(container, "Bot default model, Codex · GPT-5.4").disabled).toBe(true);
    expect(buttonByLabel(container, "Worker default model, Codex · Plain model").disabled).toBe(
      true,
    );
    expect(container.querySelector('button[aria-label="Server default"]')).toBeNull();
    expect(onSave).not.toHaveBeenCalled();

    await rerender({ editable: true, saving: true });
    expect(buttonByLabel(container, "Bot default model, Codex · GPT-5.4").disabled).toBe(true);
    expect(buttonByLabel(container, "Worker default model, Codex · Plain model").disabled).toBe(
      true,
    );
    expect(onSave).not.toHaveBeenCalled();
    await rerender({ editable: true, saving: false });
    expect(buttonByLabel(container, "Bot default model, Codex · GPT-5.4").disabled).toBe(false);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("keeps a dirty draft while saving and adopts saved props when the parent updates", async () => {
    const pending = deferred<boolean>();
    const onSave = vi.fn(() => pending.promise);
    const { container, rerender } = await renderEditor({
      botDefaultModelSelection: gptSelection,
      workerDefaultModelSelection: plainSelection,
      onSave,
    });

    await openPicker(container, "bot");
    await press(container, "Codex · Plain model");
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(
      container.querySelector('[data-testid="bot-model-defaults-bot-status"]')?.textContent,
    ).toContain("Saving…");

    await rerender({ saving: true });
    expect(buttonByLabel(container, "Bot default model, Codex · Plain model").disabled).toBe(true);

    await act(async () => {
      pending.resolve(true);
      await pending.promise;
      await drain();
    });
    await rerender({ botDefaultModelSelection: plainSelection, saving: false });
    expect(buttonByLabel(container, "Bot default model, Codex · Plain model")).toBeTruthy();
    expect(buttonByLabel(container, "Worker default model, Codex · Plain model")).toBeTruthy();
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("reports draft dirtiness changes until saved props adopt the draft", async () => {
    const onDirtyChange = vi.fn();
    const onSave = vi.fn<(input: BotModelDefaultsSaveInput) => Promise<boolean>>(async () => true);
    const { container, rerender } = await renderEditor({
      botDefaultModelSelection: gptSelection,
      onSave,
      onDirtyChange,
    });

    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    await openPicker(container, "bot");
    await press(container, "Codex · Plain model");
    await flush();
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);

    await closePicker(container);
    await rerender({ botDefaultModelSelection: plainSelection });
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  });

  it("keeps the draft stable across unchanged prop renders without a render loop", async () => {
    const pending = deferred<boolean>();
    const onSave = vi.fn(() => pending.promise);
    const { container, rerender } = await renderEditor({
      botDefaultModelSelection: gptSelection,
      onSave,
    });

    await openPicker(container, "bot");
    await press(container, "Codex · Plain model");
    expect(onSave).toHaveBeenCalledTimes(1);
    await rerender({});
    await rerender({});
    await rerender({});
    expect(buttonByLabel(container, "Bot default model, Codex · Plain model")).toBeTruthy();
    expect(onSave).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve(true);
      await pending.promise;
      await drain();
    });
    await rerender({});
    expect(buttonByLabel(container, "Bot default model, Codex · Plain model")).toBeTruthy();
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("keeps Not saved and Try again after A -> B -> A when the final A write fails", async () => {
    const first = deferred<boolean>();
    const onSave = vi
      .fn()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(async () => false)
      .mockImplementationOnce(async () => true);
    const { container } = await renderEditor({
      botDefaultModelSelection: gptSelection,
      onSave,
    });

    await openPicker(container, "bot");
    await press(container, "Codex · Plain model");
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith({ botDefaultModelSelection: plainSelection });
    await press(container, "Codex · GPT-5.4");
    expect(onSave).toHaveBeenCalledTimes(1);

    await act(async () => {
      first.resolve(true);
      await first.promise;
      await drain();
    });
    expect(onSave).toHaveBeenCalledTimes(2);
    expect(onSave).toHaveBeenLastCalledWith({ botDefaultModelSelection: gptSelection });
    expect(buttonByLabel(container, "Bot default model, Codex · GPT-5.4")).toBeTruthy();
    const status = () => container.querySelector('[data-testid="bot-model-defaults-bot-status"]');
    expect(status()?.textContent).toContain("Not saved");
    expect(status()?.textContent).toContain("Try again");
    expect(container.textContent).not.toContain("Saved");

    await press(container, "Not saved · Try again");
    expect(onSave).toHaveBeenCalledTimes(3);
    expect(onSave).toHaveBeenLastCalledWith({ botDefaultModelSelection: gptSelection });
  });
});
