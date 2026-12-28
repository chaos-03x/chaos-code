// oxlint-disable t3code/no-dom-test-environment -- the standalone mobile editor is exercised in jsdom because the mobile reactTests list is outside this task whitelist
// oxlint-disable t3code/no-mock-soup-in-tests -- React Native, Expo and native Menu modules have no Node implementation; these harnesses map them to DOM elements with real action handlers
// @vitest-environment jsdom
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { createModelCapabilities } from "@t3tools/shared/model";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { ModelOption } from "../../../lib/modelOptions";
import { BotModelDefaultsEditor, type BotModelDefaultsEditorProps } from "./BotModelDefaultsEditor";

vi.mock("react-native", async () => {
  const React = await import("react");
  type AccessibilityProps = {
    readonly accessibilityRole?: string;
    readonly accessibilityLabel?: string;
    readonly accessibilityState?: {
      readonly disabled?: boolean;
      readonly busy?: boolean;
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
    TextInput: () => null,
    StyleSheet: {
      create: <T,>(styles: T) => styles,
      flatten: <T,>(style: T) => style,
    },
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
const reactGlobal = globalThis as typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT?: boolean;
};

const drain = async (): Promise<void> => {
  for (let hop = 0; hop < 8; hop += 1) await Promise.resolve();
};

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

async function press(container: HTMLElement, label: string): Promise<void> {
  const target = buttonByLabel(container, label);
  await act(async () => {
    target.click();
    await drain();
  });
}

async function pressMenuAction(
  container: HTMLElement,
  rowField: "bot" | "worker",
  actionId: string,
): Promise<void> {
  const row = container.querySelector<HTMLElement>(
    `[data-testid="bot-model-defaults-${rowField}-row"]`,
  );
  const target = row?.querySelector<HTMLButtonElement>(`[data-menu-action="${actionId}"]`);
  if (target === null || target === undefined) {
    throw new Error(`Missing menu action ${actionId} for ${rowField}`);
  }
  await act(async () => {
    target.click();
    await drain();
  });
}

beforeEach(() => {
  reactGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => {
      root.unmount();
    });
  }
  for (const element of elements.splice(0)) element.remove();
  reactGlobal.IS_REACT_ACT_ENVIRONMENT = false;
});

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
    expect(buttonByLabel(container, "Save model defaults").disabled).toBe(true);
    expect(onSave).not.toHaveBeenCalled();

    await rerender({
      botDefaultModelSelection: gptSelection,
      workerDefaultModelSelection: plainSelection,
    });
    expect(buttonByLabel(container, "Bot default model, Codex · GPT-5.4")).toBeTruthy();
    expect(buttonByLabel(container, "Worker default model, Codex · Plain model")).toBeTruthy();
    expect(buttonByLabel(container, "Save model defaults").disabled).toBe(true);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("clears one field independently and submits only that nullable field", async () => {
    const onSave = vi.fn();
    const savedBot: ModelSelection = {
      ...gptSelection,
      options: [{ id: "reasoningEffort", value: "high" }],
    };
    const { container, rerender } = await renderEditor({
      botDefaultModelSelection: savedBot,
      workerDefaultModelSelection: plainSelection,
      onSave,
    });

    await press(container, "Clear bot default model");
    expect(buttonByLabel(container, "Bot default model, Server default")).toBeTruthy();
    expect(buttonByLabel(container, "Worker default model, Codex · Plain model")).toBeTruthy();
    const save = buttonByLabel(container, "Save model defaults");
    expect(save.disabled).toBe(false);

    await press(container, "Save model defaults");
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith({ botDefaultModelSelection: null });
    expect(onSave.mock.calls[0]?.[0]).not.toHaveProperty("workerDefaultModelSelection");

    await rerender({ botDefaultModelSelection: null });
    expect(buttonByLabel(container, "Save model defaults").disabled).toBe(true);
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("clears both fields independently and submits both nullable keys", async () => {
    const onSave = vi.fn();
    const { container } = await renderEditor({
      botDefaultModelSelection: gptSelection,
      workerDefaultModelSelection: plainSelection,
      onSave,
    });

    await press(container, "Clear bot default model");
    expect(buttonByLabel(container, "Worker default model, Codex · Plain model")).toBeTruthy();
    await press(container, "Clear worker default model");
    await press(container, "Save model defaults");

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith({
      botDefaultModelSelection: null,
      workerDefaultModelSelection: null,
    });
  });

  it("picks a worker model from environment options and submits only the worker field", async () => {
    const onSave = vi.fn();
    const { container } = await renderEditor({
      botDefaultModelSelection: gptSelection,
      onSave,
    });

    await pressMenuAction(container, "worker", "model:codex:plain");
    expect(buttonByLabel(container, "Worker default model, Codex · Plain model")).toBeTruthy();
    await press(container, "Save model defaults");

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith({ workerDefaultModelSelection: plainSelection });
    expect(onSave.mock.calls[0]?.[0]).not.toHaveProperty("botDefaultModelSelection");
  });

  it("keeps saved options when the same model is picked again", async () => {
    const onSave = vi.fn();
    const savedBot: ModelSelection = {
      ...gptSelection,
      options: [{ id: "reasoningEffort", value: "high" }],
    };
    const { container } = await renderEditor({
      botDefaultModelSelection: savedBot,
      onSave,
    });

    await pressMenuAction(container, "bot", "model:codex:gpt-5.4");
    expect(buttonByLabel(container, "Reasoning effort, High")).toBeTruthy();
    expect(buttonByLabel(container, "Save model defaults").disabled).toBe(true);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("changes effort from the selected model capabilities without dropping the model", async () => {
    const onSave = vi.fn();
    const { container } = await renderEditor({
      botDefaultModelSelection: gptSelection,
      onSave,
    });

    expect(buttonByLabel(container, "Reasoning effort, Low")).toBeTruthy();
    await pressMenuAction(container, "bot", "high");
    expect(buttonByLabel(container, "Reasoning effort, High")).toBeTruthy();
    await press(container, "Save model defaults");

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
    const onSave = vi.fn();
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
    expect(
      first.container.querySelector('[data-testid="bot-model-defaults-bot-unavailable"]')
        ?.textContent,
    ).toContain("unavailable or offline");
    expect(buttonByLabel(first.container, "Save model defaults").disabled).toBe(true);
    expect(onSave).not.toHaveBeenCalled();
    await pressMenuAction(first.container, "bot", "model:codex:gpt-5.4");
    expect(buttonByLabel(first.container, "Bot default model, Codex · GPT-5.4")).toBeTruthy();
    await press(first.container, "Save model defaults");
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith({ botDefaultModelSelection: gptSelection });
    await first.unmount();

    const clearSave = vi.fn();
    const second = await renderEditor({
      botDefaultModelSelection: offlineSelection,
      onSave: clearSave,
    });
    await press(second.container, "Clear bot default model");
    expect(buttonByLabel(second.container, "Bot default model, Server default")).toBeTruthy();
    await press(second.container, "Save model defaults");
    expect(clearSave).toHaveBeenCalledTimes(1);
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
    expect(buttonByLabel(container, "Clear bot default model").disabled).toBe(true);
    expect(buttonByLabel(container, "Clear worker default model").disabled).toBe(true);
    expect(buttonByLabel(container, "Save model defaults").disabled).toBe(true);
    expect(container.querySelectorAll("[data-menu-action]")).toHaveLength(0);
    expect(onSave).not.toHaveBeenCalled();

    await rerender({ editable: true, saving: true });
    const savingButton = buttonByLabel(container, "Saving…");
    expect(savingButton.disabled).toBe(true);
    expect(savingButton.getAttribute("aria-busy")).toBe("true");
    expect(buttonByLabel(container, "Bot default model, Codex · GPT-5.4").disabled).toBe(true);
    expect(buttonByLabel(container, "Clear bot default model").disabled).toBe(true);
    expect(container.querySelectorAll("[data-menu-action]")).toHaveLength(0);
    expect(onSave).not.toHaveBeenCalled();
    await rerender({ editable: true, saving: false });
    expect(buttonByLabel(container, "Save model defaults").disabled).toBe(true);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("keeps a dirty draft while saving and adopts saved props when the parent updates", async () => {
    const onSave = vi.fn();
    const { container, rerender } = await renderEditor({
      botDefaultModelSelection: gptSelection,
      workerDefaultModelSelection: plainSelection,
      onSave,
    });

    await press(container, "Clear bot default model");
    expect(buttonByLabel(container, "Save model defaults").disabled).toBe(false);
    await rerender({ saving: true });
    const savingButton = buttonByLabel(container, "Saving…");
    expect(savingButton.disabled).toBe(true);
    await act(async () => {
      savingButton.click();
      await drain();
    });
    expect(onSave).not.toHaveBeenCalled();

    await rerender({ botDefaultModelSelection: null, saving: false });
    expect(buttonByLabel(container, "Bot default model, Server default")).toBeTruthy();
    expect(buttonByLabel(container, "Worker default model, Codex · Plain model")).toBeTruthy();
    expect(buttonByLabel(container, "Save model defaults").disabled).toBe(true);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("reports draft dirtiness changes until saved props adopt the draft", async () => {
    const onDirtyChange = vi.fn();
    const { container, rerender } = await renderEditor({
      botDefaultModelSelection: gptSelection,
      onDirtyChange,
    });

    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    await press(container, "Clear bot default model");
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);

    await rerender({ botDefaultModelSelection: null });
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  });
});
