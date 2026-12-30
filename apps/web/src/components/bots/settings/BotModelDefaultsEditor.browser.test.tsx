import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { createModelCapabilities } from "@t3tools/shared/model";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

import { render } from "../../../../test/render";
import { deriveProviderInstanceEntries } from "../../../providerInstances";
import { BotModelDefaultsEditor, type BotModelDefaultsEditorProps } from "./BotModelDefaultsEditor";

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
const instanceEntries = deriveProviderInstanceEntries([
  {
    instanceId: codexInstanceId,
    driver: ProviderDriverKind.make("codex"),
    displayName: "Codex",
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [
      {
        slug: "gpt-5.4",
        name: "GPT-5.4",
        isCustom: false,
        capabilities: reasoningCapabilities,
      },
      {
        slug: "plain",
        name: "Plain model",
        isCustom: false,
        capabilities: null,
      },
    ],
    skills: [],
    slashCommands: [],
  },
]);
const modelOptionsByInstance = new Map([
  [
    codexInstanceId,
    [
      { slug: "gpt-5.4", name: "GPT-5.4" },
      { slug: "plain", name: "Plain model" },
    ],
  ],
]);
const gptSelection: ModelSelection = { instanceId: codexInstanceId, model: "gpt-5.4" };
const plainSelection: ModelSelection = { instanceId: codexInstanceId, model: "plain" };

function props(overrides: Partial<BotModelDefaultsEditorProps> = {}): BotModelDefaultsEditorProps {
  return {
    botDefaultModelSelection: null,
    workerDefaultModelSelection: null,
    instanceEntries,
    modelOptionsByInstance,
    editable: true,
    saving: false,
    onSave: vi.fn(),
    ...overrides,
  };
}

it("starts with server default and inherited worker placeholders without saving", async () => {
  const onSave = vi.fn();
  await using screen = await render(<BotModelDefaultsEditor {...props({ onSave })} />);

  await expect.element(screen.getByRole("heading", { name: "Model defaults" })).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "Bot default model" })).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "Worker default model" })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Bot default model: Server default" }))
    .toBeEnabled();
  await expect
    .element(screen.getByRole("button", { name: "Worker default model: Inherit current Bot run" }))
    .toBeEnabled();
  expect(
    [...screen.container.querySelectorAll<HTMLButtonElement>("button")].some(
      (button) => button.textContent?.trim() === "Save model defaults",
    ),
  ).toBe(false);
  expect(onSave).not.toHaveBeenCalled();
});

it("clears one field independently and submits only that nullable field", async () => {
  const onSave = vi.fn();
  const savedBot: ModelSelection = {
    ...gptSelection,
    options: [{ id: "reasoningEffort", value: "high" }],
  };
  await using screen = await render(
    <BotModelDefaultsEditor
      {...props({
        botDefaultModelSelection: savedBot,
        workerDefaultModelSelection: plainSelection,
        onSave,
      })}
    />,
  );

  await userEvent.click(screen.getByRole("button", { name: "Clear bot default model" }));
  await expect
    .element(screen.getByRole("button", { name: "Bot default model: Server default" }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Worker default model: Codex · Plain model" }))
    .toBeVisible();
  await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  expect(onSave).toHaveBeenCalledWith({ botDefaultModelSelection: null });
  expect(onSave.mock.calls[0]?.[0]).not.toHaveProperty("workerDefaultModelSelection");

  await screen.rerender(
    <BotModelDefaultsEditor
      {...props({
        botDefaultModelSelection: null,
        workerDefaultModelSelection: plainSelection,
        onSave,
      })}
    />,
  );
  expect(onSave).toHaveBeenCalledTimes(1);
});

it("clears both fields independently with one auto-save each", async () => {
  const onSave = vi.fn();
  await using screen = await render(
    <BotModelDefaultsEditor
      {...props({
        botDefaultModelSelection: gptSelection,
        workerDefaultModelSelection: plainSelection,
        onSave,
      })}
    />,
  );

  await userEvent.click(screen.getByRole("button", { name: "Clear bot default model" }));
  await expect
    .element(screen.getByRole("button", { name: "Worker default model: Codex · Plain model" }))
    .toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Clear worker default model" }));

  await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
  expect(onSave.mock.calls[0]?.[0]).toEqual({ botDefaultModelSelection: null });
  expect(onSave.mock.calls[1]?.[0]).toEqual({ workerDefaultModelSelection: null });
});

it("picks a worker model from environment context and submits only the worker field", async () => {
  const onSave = vi.fn();
  await using screen = await render(
    <BotModelDefaultsEditor
      {...props({
        botDefaultModelSelection: gptSelection,
        onSave,
      })}
    />,
  );

  await userEvent.click(
    screen.getByRole("button", { name: "Worker default model: Inherit current Bot run" }),
  );
  await page.getByRole("option", { name: /Plain model/ }).click();
  await expect
    .element(screen.getByRole("button", { name: "Worker default model: Codex · Plain model" }))
    .toBeVisible();

  await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  expect(onSave).toHaveBeenCalledWith({
    workerDefaultModelSelection: plainSelection,
  });
  expect(onSave.mock.calls[0]?.[0]).not.toHaveProperty("botDefaultModelSelection");
});

it("changes effort from the selected model capabilities without dropping the model", async () => {
  const onSave = vi.fn();
  await using screen = await render(
    <BotModelDefaultsEditor
      {...props({
        botDefaultModelSelection: gptSelection,
        onSave,
      })}
    />,
  );

  await userEvent.click(screen.getByRole("button", { name: "Low" }));
  await userEvent.click(page.getByRole("menuitemradio", { name: /^High/ }));
  await expect.element(screen.getByRole("button", { name: "High" })).toBeVisible();

  await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  expect(onSave).toHaveBeenCalledWith({
    botDefaultModelSelection: {
      instanceId: codexInstanceId,
      model: "gpt-5.4",
      options: [{ id: "reasoningEffort", value: "high" }],
    },
  });
  expect(onSave.mock.calls[0]?.[0]).not.toHaveProperty("workerDefaultModelSelection");
});

it("preserves and indicates an unknown saved option until the user changes it", async () => {
  const onSave = vi.fn();
  const offlineSelection: ModelSelection = {
    instanceId: ProviderInstanceId.make("offline"),
    model: "legacy-model",
    options: [{ id: "reasoningEffort", value: "high" }],
  };
  await using screen = await render(
    <BotModelDefaultsEditor
      {...props({
        botDefaultModelSelection: offlineSelection,
        onSave,
      })}
    />,
  );

  await expect
    .element(
      screen.getByRole("button", {
        name: "Bot default model: offline · legacy-model (saved, unavailable)",
      }),
    )
    .toBeVisible();
  await expect
    .element(screen.getByTestId("bot-model-defaults-bot-unavailable"))
    .toHaveTextContent(
      "Saved option is unavailable or offline on this environment. It is kept until you change or clear it.",
    );
  expect(onSave).not.toHaveBeenCalled();

  await userEvent.click(
    screen.getByRole("button", {
      name: "Bot default model: offline · legacy-model (saved, unavailable)",
    }),
  );
  await page.getByRole("option", { name: /GPT-5.4/ }).click();
  await expect
    .element(screen.getByRole("button", { name: "Bot default model: Codex · GPT-5.4" }))
    .toBeVisible();

  await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  expect(onSave).toHaveBeenCalledWith({
    botDefaultModelSelection: gptSelection,
  });
  expect(onSave.mock.calls[0]?.[0]).not.toHaveProperty("workerDefaultModelSelection");
});

it("does not save on initial render and shows read-only while saving", async () => {
  const onSave = vi.fn();
  await using screen = await render(
    <BotModelDefaultsEditor
      {...props({
        botDefaultModelSelection: gptSelection,
        saving: true,
        onSave,
      })}
    />,
  );

  expect(onSave).not.toHaveBeenCalled();
  expect(
    [...screen.container.querySelectorAll<HTMLButtonElement>("button")].some(
      (button) => button.textContent?.trim() === "Save model defaults",
    ),
  ).toBe(false);
  await expect
    .element(screen.getByRole("button", { name: "Bot default model: Codex · GPT-5.4" }))
    .toBeDisabled();
  await expect
    .element(screen.getByRole("button", { name: "Clear bot default model" }))
    .toBeDisabled();

  await screen.rerender(
    <BotModelDefaultsEditor
      {...props({
        botDefaultModelSelection: gptSelection,
        editable: false,
        onSave,
      })}
    />,
  );
  await expect
    .element(screen.getByTestId("bot-model-defaults-read-only"))
    .toHaveTextContent("Read only");
  await expect
    .element(screen.getByRole("button", { name: "Bot default model: Codex · GPT-5.4" }))
    .toBeDisabled();
  await expect
    .element(screen.getByRole("button", { name: "Clear bot default model" }))
    .toBeDisabled();
  expect(onSave).not.toHaveBeenCalled();
});

it("adopts changed saved props without saving and disables controls while saving", async () => {
  const onSave = vi.fn();
  await using screen = await render(
    <BotModelDefaultsEditor
      {...props({
        botDefaultModelSelection: gptSelection,
        workerDefaultModelSelection: plainSelection,
        onSave,
      })}
    />,
  );

  await userEvent.click(screen.getByRole("button", { name: "Clear bot default model" }));
  await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  await screen.rerender(
    <BotModelDefaultsEditor
      {...props({
        botDefaultModelSelection: gptSelection,
        workerDefaultModelSelection: plainSelection,
        saving: true,
        onSave,
      })}
    />,
  );
  await expect
    .element(screen.getByRole("button", { name: "Bot default model: Server default" }))
    .toBeDisabled();

  await screen.rerender(
    <BotModelDefaultsEditor
      {...props({
        botDefaultModelSelection: null,
        workerDefaultModelSelection: plainSelection,
        onSave,
      })}
    />,
  );
  await expect
    .element(screen.getByRole("button", { name: "Bot default model: Server default" }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Worker default model: Codex · Plain model" }))
    .toBeVisible();
  expect(onSave).toHaveBeenCalledTimes(1);
});

it("reports draft dirtiness changes until saved props adopt the draft", async () => {
  const onDirtyChange = vi.fn();
  await using screen = await render(
    <BotModelDefaultsEditor
      {...props({
        botDefaultModelSelection: gptSelection,
        onDirtyChange,
      })}
    />,
  );

  await vi.waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));
  await userEvent.click(screen.getByRole("button", { name: "Clear bot default model" }));
  await vi.waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));

  await screen.rerender(
    <BotModelDefaultsEditor
      {...props({
        botDefaultModelSelection: null,
        onDirtyChange,
      })}
    />,
  );
  await vi.waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));
});

it("serializes rapid A -> B -> A edits while B is in flight and settles on A", async () => {
  const pendingSaves: Array<ReturnType<typeof Promise.withResolvers<boolean>>> = [];
  const onSave = vi.fn(() => {
    const deferred = Promise.withResolvers<boolean>();
    pendingSaves.push(deferred);
    return deferred.promise;
  });
  await using screen = await render(
    <BotModelDefaultsEditor
      {...props({
        botDefaultModelSelection: gptSelection,
        onSave,
      })}
    />,
  );
  const botRow = screen.container.querySelector('[data-testid="bot-model-defaults-bot-row"]');

  await userEvent.click(screen.getByRole("button", { name: "Bot default model: Codex · GPT-5.4" }));
  await page.getByRole("option", { name: /Plain model/ }).click();
  await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  expect(onSave).toHaveBeenLastCalledWith({ botDefaultModelSelection: plainSelection });

  await userEvent.click(
    screen.getByRole("button", { name: "Bot default model: Codex · Plain model" }),
  );
  await page.getByRole("option", { name: /GPT-5\.4/ }).click();
  await expect
    .element(screen.getByRole("button", { name: "Bot default model: Codex · GPT-5.4" }))
    .toBeVisible();
  expect(onSave).toHaveBeenCalledTimes(1);
  expect(botRow?.querySelector('[role="status"]')?.textContent ?? "").not.toContain("Saved");

  pendingSaves[0]?.resolve(true);
  await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
  expect(onSave).toHaveBeenLastCalledWith({ botDefaultModelSelection: gptSelection });
  expect(botRow?.querySelector('[role="status"]')?.textContent ?? "").not.toContain("Saved");

  pendingSaves[1]?.resolve(true);
  await vi.waitFor(() =>
    expect(botRow?.querySelector('[role="status"]')?.textContent).toContain("Saved"),
  );
  await expect
    .element(screen.getByRole("button", { name: "Bot default model: Codex · GPT-5.4" }))
    .toBeVisible();
});

it("does not loop when saved props advance while an earlier edit is still in flight", async () => {
  const pendingSaves: Array<ReturnType<typeof Promise.withResolvers<boolean>>> = [];
  const onSave = vi.fn(() => {
    const deferred = Promise.withResolvers<boolean>();
    pendingSaves.push(deferred);
    return deferred.promise;
  });
  await using screen = await render(
    <BotModelDefaultsEditor
      {...props({
        botDefaultModelSelection: gptSelection,
        onSave,
      })}
    />,
  );
  const botRow = screen.container.querySelector('[data-testid="bot-model-defaults-bot-row"]');

  await userEvent.click(screen.getByRole("button", { name: "Bot default model: Codex · GPT-5.4" }));
  await page.getByRole("option", { name: /Plain model/ }).click();
  await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  expect(onSave).toHaveBeenLastCalledWith({ botDefaultModelSelection: plainSelection });

  await userEvent.click(
    screen.getByRole("button", { name: "Bot default model: Codex · Plain model" }),
  );
  await page.getByRole("option", { name: /GPT-5\.4/ }).click();
  await expect
    .element(screen.getByRole("button", { name: "Bot default model: Codex · GPT-5.4" }))
    .toBeVisible();
  expect(onSave).toHaveBeenCalledTimes(1);

  pendingSaves[0]?.resolve(true);
  await screen.rerender(
    <BotModelDefaultsEditor
      {...props({
        botDefaultModelSelection: plainSelection,
        onSave,
      })}
    />,
  );
  await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
  expect(onSave).toHaveBeenLastCalledWith({ botDefaultModelSelection: gptSelection });
  await expect
    .element(screen.getByRole("button", { name: "Bot default model: Codex · GPT-5.4" }))
    .toBeVisible();
  expect(botRow?.querySelector('[role="status"]')?.textContent ?? "").not.toContain("Saved");

  pendingSaves[1]?.resolve(true);
  await screen.rerender(
    <BotModelDefaultsEditor
      {...props({
        botDefaultModelSelection: gptSelection,
        onSave,
      })}
    />,
  );
  await vi.waitFor(() =>
    expect(botRow?.querySelector('[role="status"]')?.textContent).toContain("Saved"),
  );
});

it("does not let an intermediate B prop overwrite A after A commits locally", async () => {
  const pendingSaves: Array<ReturnType<typeof Promise.withResolvers<boolean>>> = [];
  const onSave = vi.fn(() => {
    const deferred = Promise.withResolvers<boolean>();
    pendingSaves.push(deferred);
    return deferred.promise;
  });
  const onDirtyChange = vi.fn();
  await using screen = await render(
    <BotModelDefaultsEditor
      {...props({
        botDefaultModelSelection: gptSelection,
        onSave,
        onDirtyChange,
      })}
    />,
  );

  await userEvent.click(screen.getByRole("button", { name: "Bot default model: Codex · GPT-5.4" }));
  await page.getByRole("option", { name: /Plain model/ }).click();
  await expect
    .element(screen.getByRole("button", { name: "Bot default model: Codex · Plain model" }))
    .toBeVisible();
  await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));

  await screen.rerender(
    <BotModelDefaultsEditor
      {...props({
        botDefaultModelSelection: plainSelection,
        onSave,
        onDirtyChange,
      })}
    />,
  );

  await userEvent.click(
    screen.getByRole("button", { name: "Bot default model: Codex · Plain model" }),
  );
  await page.getByRole("option", { name: /GPT-5\.4/ }).click();
  await expect
    .element(screen.getByRole("button", { name: "Bot default model: Codex · GPT-5.4" }))
    .toBeVisible();
  expect(onSave).toHaveBeenCalledTimes(1);

  pendingSaves[0]?.resolve(true);
  await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
  expect(onSave).toHaveBeenLastCalledWith({ botDefaultModelSelection: gptSelection });
  await screen.rerender(
    <BotModelDefaultsEditor
      {...props({
        botDefaultModelSelection: plainSelection,
        onSave,
        onDirtyChange,
      })}
    />,
  );
  pendingSaves[1]?.resolve(true);
  await expect
    .element(screen.getByRole("button", { name: "Bot default model: Codex · GPT-5.4" }))
    .toBeVisible();
  await vi.waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));

  await screen.rerender(
    <BotModelDefaultsEditor
      {...props({
        botDefaultModelSelection: plainSelection,
        onSave,
        onDirtyChange,
      })}
    />,
  );
  await expect
    .element(screen.getByRole("button", { name: "Bot default model: Codex · GPT-5.4" }))
    .toBeVisible();
  expect(onSave).toHaveBeenCalledTimes(2);
  await vi.waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));

  await screen.rerender(
    <BotModelDefaultsEditor
      {...props({
        botDefaultModelSelection: gptSelection,
        onSave,
        onDirtyChange,
      })}
    />,
  );
  await expect
    .element(screen.getByRole("button", { name: "Bot default model: Codex · GPT-5.4" }))
    .toBeVisible();
  await vi.waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));
});

it("keeps a failed A visible and retryable after B commits while A is queued", async () => {
  const pendingSaves: Array<ReturnType<typeof Promise.withResolvers<boolean>>> = [];
  const onSave = vi.fn(() => {
    const deferred = Promise.withResolvers<boolean>();
    pendingSaves.push(deferred);
    return deferred.promise;
  });
  const onDirtyChange = vi.fn();
  await using screen = await render(
    <BotModelDefaultsEditor
      {...props({
        botDefaultModelSelection: gptSelection,
        onSave,
        onDirtyChange,
      })}
    />,
  );
  const botRow = screen.container.querySelector('[data-testid="bot-model-defaults-bot-row"]');

  await userEvent.click(screen.getByRole("button", { name: "Bot default model: Codex · GPT-5.4" }));
  await page.getByRole("option", { name: /Plain model/ }).click();
  await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  await userEvent.click(
    screen.getByRole("button", { name: "Bot default model: Codex · Plain model" }),
  );
  await page.getByRole("option", { name: /GPT-5\.4/ }).click();

  pendingSaves[0]?.resolve(true);
  await screen.rerender(
    <BotModelDefaultsEditor
      {...props({
        botDefaultModelSelection: plainSelection,
        onSave,
        onDirtyChange,
      })}
    />,
  );
  await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
  expect(onSave).toHaveBeenLastCalledWith({ botDefaultModelSelection: gptSelection });

  pendingSaves[1]?.resolve(false);
  await vi.waitFor(() =>
    expect(botRow?.querySelector('[role="status"]')?.textContent).toContain("Not saved"),
  );
  expect(botRow?.querySelector('[role="status"]')?.textContent).not.toContain("Saved");
  await expect
    .element(screen.getByRole("button", { name: "Bot default model: Codex · GPT-5.4" }))
    .toBeVisible();
  await vi.waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));

  const retryButton = [...(botRow?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
    (button) => button.textContent?.trim() === "Try again",
  );
  expect(retryButton).not.toBeUndefined();
  await userEvent.click(retryButton!);
  await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(3));
  expect(onSave).toHaveBeenLastCalledWith({ botDefaultModelSelection: gptSelection });
  pendingSaves[2]?.resolve(true);
  await screen.rerender(
    <BotModelDefaultsEditor
      {...props({
        botDefaultModelSelection: gptSelection,
        onSave,
        onDirtyChange,
      })}
    />,
  );
  await vi.waitFor(() =>
    expect(botRow?.querySelector('[role="status"]')?.textContent).toContain("Saved"),
  );
  await vi.waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));
});

it("saves back to the old value after the saved prop changes externally", async () => {
  const onSave = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await using screen = await render(
    <BotModelDefaultsEditor
      {...props({
        botDefaultModelSelection: gptSelection,
        onSave,
      })}
    />,
  );
  const botRow = screen.container.querySelector('[data-testid="bot-model-defaults-bot-row"]');

  await screen.rerender(
    <BotModelDefaultsEditor
      {...props({
        botDefaultModelSelection: plainSelection,
        onSave,
      })}
    />,
  );
  await expect
    .element(screen.getByRole("button", { name: "Bot default model: Codex · Plain model" }))
    .toBeVisible();

  await userEvent.click(
    screen.getByRole("button", { name: "Bot default model: Codex · Plain model" }),
  );
  await page.getByRole("option", { name: /GPT-5\.4/ }).click();
  await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  expect(onSave).toHaveBeenLastCalledWith({ botDefaultModelSelection: gptSelection });
  await vi.waitFor(() =>
    expect(botRow?.querySelector('[role="status"]')?.textContent).toContain("Not saved"),
  );

  const retryButton = [...(botRow?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
    (button) => button.textContent?.trim() === "Try again",
  );
  expect(retryButton).not.toBeUndefined();
  await userEvent.click(retryButton!);
  await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
  expect(onSave).toHaveBeenLastCalledWith({ botDefaultModelSelection: gptSelection });
  await screen.rerender(
    <BotModelDefaultsEditor
      {...props({
        botDefaultModelSelection: gptSelection,
        onSave,
      })}
    />,
  );
  await vi.waitFor(() =>
    expect(botRow?.querySelector('[role="status"]')?.textContent).toContain("Saved"),
  );
});

it("sends a new save for B after A -> B -> A commits while the parent still publishes intermediate B props", async () => {
  const pendingSaves: Array<ReturnType<typeof Promise.withResolvers<boolean>>> = [];
  const onSave = vi.fn(() => {
    const deferred = Promise.withResolvers<boolean>();
    pendingSaves.push(deferred);
    return deferred.promise;
  });
  await using screen = await render(
    <BotModelDefaultsEditor
      {...props({
        botDefaultModelSelection: gptSelection,
        onSave,
      })}
    />,
  );
  const botRow = screen.container.querySelector('[data-testid="bot-model-defaults-bot-row"]');

  await userEvent.click(screen.getByRole("button", { name: "Bot default model: Codex · GPT-5.4" }));
  await page.getByRole("option", { name: /Plain model/ }).click();
  await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  expect(onSave).toHaveBeenLastCalledWith({ botDefaultModelSelection: plainSelection });

  await screen.rerender(
    <BotModelDefaultsEditor
      {...props({
        botDefaultModelSelection: plainSelection,
        onSave,
      })}
    />,
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Bot default model: Codex · Plain model" }),
  );
  await page.getByRole("option", { name: /GPT-5\.4/ }).click();
  expect(onSave).toHaveBeenCalledTimes(1);

  pendingSaves[0]?.resolve(true);
  await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
  expect(onSave).toHaveBeenLastCalledWith({ botDefaultModelSelection: gptSelection });
  await screen.rerender(
    <BotModelDefaultsEditor
      {...props({
        botDefaultModelSelection: plainSelection,
        onSave,
      })}
    />,
  );
  pendingSaves[1]?.resolve(true);
  await vi.waitFor(() =>
    expect(botRow?.querySelector('[role="status"]')?.textContent).toContain("Saved"),
  );
  await expect
    .element(screen.getByRole("button", { name: "Bot default model: Codex · GPT-5.4" }))
    .toBeVisible();

  await userEvent.click(screen.getByRole("button", { name: "Bot default model: Codex · GPT-5.4" }));
  await page.getByRole("option", { name: /Plain model/ }).click();
  await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(3));
  expect(onSave).toHaveBeenLastCalledWith({ botDefaultModelSelection: plainSelection });
  pendingSaves[2]?.resolve(true);
});

it("keeps a failed A retryable and dirty when B fails and intermediate B props arrive", async () => {
  const pendingSaves: Array<ReturnType<typeof Promise.withResolvers<boolean>>> = [];
  const onSave = vi.fn(() => {
    const deferred = Promise.withResolvers<boolean>();
    pendingSaves.push(deferred);
    return deferred.promise;
  });
  const onDirtyChange = vi.fn();
  await using screen = await render(
    <BotModelDefaultsEditor
      {...props({
        botDefaultModelSelection: gptSelection,
        onSave,
        onDirtyChange,
      })}
    />,
  );
  const botRow = screen.container.querySelector('[data-testid="bot-model-defaults-bot-row"]');

  await userEvent.click(screen.getByRole("button", { name: "Bot default model: Codex · GPT-5.4" }));
  await page.getByRole("option", { name: /Plain model/ }).click();
  await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  expect(onSave).toHaveBeenLastCalledWith({ botDefaultModelSelection: plainSelection });
  await userEvent.click(
    screen.getByRole("button", { name: "Bot default model: Codex · Plain model" }),
  );
  await page.getByRole("option", { name: /GPT-5\.4/ }).click();
  await expect
    .element(screen.getByRole("button", { name: "Bot default model: Codex · GPT-5.4" }))
    .toBeVisible();
  expect(onSave).toHaveBeenCalledTimes(1);

  await screen.rerender(
    <BotModelDefaultsEditor
      {...props({
        botDefaultModelSelection: plainSelection,
        onSave,
        onDirtyChange,
      })}
    />,
  );
  pendingSaves[0]?.resolve(false);
  await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
  expect(onSave).toHaveBeenLastCalledWith({ botDefaultModelSelection: gptSelection });
  pendingSaves[1]?.resolve(false);
  await vi.waitFor(() =>
    expect(botRow?.querySelector('[role="status"]')?.textContent).toContain("Not saved"),
  );
  await vi.waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));
  await expect
    .element(screen.getByRole("button", { name: "Bot default model: Codex · GPT-5.4" }))
    .toBeVisible();

  await screen.rerender(
    <BotModelDefaultsEditor
      {...props({
        botDefaultModelSelection: plainSelection,
        onSave,
        onDirtyChange,
      })}
    />,
  );
  expect(botRow?.querySelector('[role="status"]')?.textContent).toContain("Not saved");
  expect(botRow?.querySelector('[role="status"]')?.textContent).not.toContain("Saved");
  await screen.rerender(
    <BotModelDefaultsEditor
      {...props({
        botDefaultModelSelection: gptSelection,
        onSave,
        onDirtyChange,
      })}
    />,
  );
  await vi.waitFor(() =>
    expect(botRow?.querySelector('[role="status"]')?.textContent).toContain("Not saved"),
  );
  await vi.waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));
  await expect
    .element(screen.getByRole("button", { name: "Bot default model: Codex · GPT-5.4" }))
    .toBeVisible();

  const retryButton = [...(botRow?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
    (button) => button.textContent?.trim() === "Try again",
  );
  expect(retryButton).not.toBeUndefined();
  await userEvent.click(retryButton!);
  await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(3));
  expect(onSave).toHaveBeenLastCalledWith({ botDefaultModelSelection: gptSelection });
  pendingSaves[2]?.resolve(true);
  await screen.rerender(
    <BotModelDefaultsEditor
      {...props({
        botDefaultModelSelection: gptSelection,
        onSave,
        onDirtyChange,
      })}
    />,
  );
  await vi.waitFor(() =>
    expect(botRow?.querySelector('[role="status"]')?.textContent).toContain("Saved"),
  );
  await vi.waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));
});
