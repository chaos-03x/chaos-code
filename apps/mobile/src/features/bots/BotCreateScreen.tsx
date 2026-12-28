import type { MenuAction } from "@react-native-menu/menu";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  brandStarCMascotAppearance,
  defaultBotMascotAppearance,
  environmentSupportsBots,
  filterTemplatesByCategoryAndQuery,
  parseBotMascot,
  serializeBotMascot,
  type BotMascotAppearance,
  type BotMascotGlazeId,
  type BotMascotMaterial,
  type BotMascotShapeId,
} from "@t3tools/client-runtime/bots";
import type { BotTemplateSummary } from "@t3tools/contracts/bots";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { EmptyState } from "../../components/ui/EmptyState";
import { Menu } from "../../components/ui/Menu";
import { Notice } from "../../components/ui/Notice";
import { cn } from "../../lib/cn";
import { buildModelOptions, groupByProvider } from "../../lib/modelOptions";
import { useProjects, useEnvironmentServerConfig, useServerConfigs } from "../../state/entities";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import {
  BOT_TEMPLATE_CATEGORIES,
  botCreateDestination,
  botCreateDisabled,
  botCreateFailureKind,
  botCustomTemplateSummary,
  botMachineLabel,
  botTemplatePrefill,
  botTemplatePreview,
  deviceTimeZone,
  normalizeBotCreateRouteParams,
  type BotTemplateCategoryFilter,
  type BotTemplateSummaryWithPreview,
} from "./botLogic";
import { useBotDraftGuard } from "./botDraftGuard";
import { BotCreateAppearanceSheet, mascotAppearanceSummary } from "./BotCreateAppearance";
import { BotMascot } from "./BotMascot";
import { ChaosBrandMascot } from "./ChaosBrandMascot";
import { useBotFocusAndForeground } from "./useBotFocusAndForeground";
import { useBotTemplates, useMobileBots, useResolvedBotEnvironmentId } from "./useMobileBots";

const MODEL_DEFAULT_ACTION = "model:default";
type CreateMode = "blank" | "templates" | "configure";
type TemplateKind = "builtin" | "custom";

function categoryLabel(category: BotTemplateCategoryFilter, gt: ReturnType<typeof useGT>): string {
  switch (category) {
    case "all":
      return gt`All`;
    case "coding":
      return gt`Coding`;
    case "releases":
      return gt`Releases`;
    case "support":
      return gt`Support`;
    case "planning":
      return gt`Planning`;
    case "ops":
      return gt`Ops`;
    case "personal":
      return gt`Personal`;
  }
}

function PickerRow(props: {
  readonly label: string;
  readonly value: string;
  readonly actions: MenuAction[];
  readonly onSelect: (actionId: string) => void;
  readonly accessibilityLabel?: string;
}) {
  const gt = useGT();
  return (
    <Menu
      actions={props.actions}
      onPressAction={({ nativeEvent }) => props.onSelect(nativeEvent.event)}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={
          props.accessibilityLabel ?? gt`${{ label: props.label }}, ${{ value: props.value }}`
        }
        className="min-h-14 flex-row items-center gap-3 rounded-xl bg-subtle px-3 py-2 active:opacity-70"
      >
        <Text className="shrink-0 text-sm text-foreground-muted">{props.label}</Text>
        <Text
          numberOfLines={1}
          className="min-w-0 flex-1 text-right font-t3-medium text-foreground"
        >
          {props.value}
        </Text>
        <SymbolView
          name="chevron.down"
          size={14}
          tintColorClassName="accent-chevron"
          type="monochrome"
        />
      </Pressable>
    </Menu>
  );
}

export type BotCreateScreenParams = { readonly environmentId?: string };

export function BotCreateScreen({ route }: StaticScreenProps<BotCreateScreenParams | undefined>) {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const params = normalizeBotCreateRouteParams(route.params);
  const environments = useWorkspaceEnvironments();
  const serverConfigs = useServerConfigs();
  const allProjects = useProjects();
  const environmentId = useResolvedBotEnvironmentId(params.environmentId);
  const enabledEnvironments = environments.filter((environment) => environment.isEnabled !== false);
  const anyServerConfigLoaded = enabledEnvironments.some(
    (environment) => serverConfigs.get(environment.environmentId) !== undefined,
  );
  const machineEnvironments = enabledEnvironments.filter((environment) => {
    const config = serverConfigs.get(environment.environmentId);
    if (config === undefined) return !anyServerConfigLoaded;
    return environmentSupportsBots(config.environment.capabilities);
  });
  const [defaultMachine, setDefaultMachine] = useState<string | null>(null);
  const defaultMachineEnvironment =
    defaultMachine === null
      ? undefined
      : machineEnvironments.find(
          (environment) => String(environment.environmentId) === defaultMachine,
        );
  const targetEnvironmentId = defaultMachineEnvironment?.environmentId ?? environmentId;
  const serverConfig = useEnvironmentServerConfig(targetEnvironmentId);
  const projects = allProjects.filter(
    (project) => project.environmentId === targetEnvironmentId && project.archivedAt == null,
  );
  const active = useBotFocusAndForeground();
  const { createBot } = useMobileBots(targetEnvironmentId, active);
  const {
    templates,
    customTemplates,
    loading: templatesLoading,
    error: templatesError,
    disabled: templatesDisabled,
    refresh: refreshTemplates,
  } = useBotTemplates(targetEnvironmentId);

  const [mode, setMode] = useState<CreateMode>("blank");
  const [mascot, setMascot] = useState<string | null>(null);
  const [mascotTouched, setMascotTouched] = useState(false);
  const [appearance, setAppearance] = useState<BotMascotAppearance>(() =>
    defaultBotMascotAppearance("new-bot"),
  );
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [name, setName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  const [purpose, setPurpose] = useState("");
  const [purposeTouched, setPurposeTouched] = useState(false);
  const [modelSelection, setModelSelection] = useState<ModelSelection | null>(null);
  const [projectIds, setProjectIds] = useState<ReadonlyArray<ProjectId>>([]);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);
  const [selectedTemplateKind, setSelectedTemplateKind] = useState<TemplateKind | null>(null);
  const [previewTemplateId, setPreviewTemplateId] = useState<string | null>(null);
  const [previewTemplateKind, setPreviewTemplateKind] = useState<TemplateKind | null>(null);
  const [category, setCategory] = useState<BotTemplateCategoryFilter>("all");
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorUncertain, setErrorUncertain] = useState(false);
  const submittingRef = useRef(false);
  const allowRemoveRef = useRef(false);
  const successReplacedRef = useRef(false);
  const mountedRef = useRef(true);
  const submissionRef = useRef<{ readonly environmentId: EnvironmentId } | null>(null);
  const targetEnvironmentIdRef = useRef<EnvironmentId | null>(targetEnvironmentId);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks this route's mounted lifetime so a late create result cannot navigate after unmount or Back
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      submissionRef.current = null;
      allowRemoveRef.current = false;
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the async scope check aligned with the resolved target environment
  useEffect(() => {
    targetEnvironmentIdRef.current = targetEnvironmentId;
  }, [targetEnvironmentId]);

  const customSummaries: ReadonlyArray<BotTemplateSummary> = (customTemplates ?? []).map(
    botCustomTemplateSummary,
  );
  const allTemplates: ReadonlyArray<BotTemplateSummaryWithPreview> = [
    ...((templates ?? []) as ReadonlyArray<BotTemplateSummaryWithPreview>),
    ...customSummaries,
  ];
  const visibleBuiltinTemplates = filterTemplatesByCategoryAndQuery(
    templates ?? [],
    category,
    query,
  ) as ReadonlyArray<BotTemplateSummaryWithPreview>;
  const visibleCustomTemplates = filterTemplatesByCategoryAndQuery(
    customSummaries,
    category,
    query,
  ) as ReadonlyArray<BotTemplateSummaryWithPreview>;
  const selectedBuiltinTemplate =
    selectedTemplateKind === "builtin" && selectedTemplateId !== null
      ? (allTemplates.find(
          (template) =>
            template.id === selectedTemplateId &&
            (templates ?? []).some((t) => t.id === template.id),
        ) ?? null)
      : null;
  const selectedCustomTemplate =
    selectedTemplateKind === "custom" && selectedTemplateId !== null
      ? (customSummaries.find((template) => template.id === selectedTemplateId) ?? null)
      : null;
  const selectedTemplateName =
    selectedBuiltinTemplate?.name ?? selectedCustomTemplate?.name ?? null;
  const selectedTemplateLine =
    selectedBuiltinTemplate?.line ?? selectedCustomTemplate?.line ?? null;
  const previewBuiltinTemplate =
    previewTemplateKind === "builtin" && previewTemplateId !== null
      ? (((templates ?? []).find((template) => template.id === previewTemplateId) as
          | BotTemplateSummaryWithPreview
          | undefined) ?? null)
      : null;
  const previewCustomTemplate =
    previewTemplateKind === "custom" && previewTemplateId !== null
      ? (customSummaries.find((template) => template.id === previewTemplateId) ?? null)
      : null;

  const modelConfig =
    serverConfig !== null && Array.isArray(serverConfig.providers) ? serverConfig : null;
  const modelOptions = buildModelOptions(modelConfig, null, undefined, projectIds[0] ?? null);
  const modelActions: MenuAction[] = [
    {
      id: MODEL_DEFAULT_ACTION,
      title: gt`Server default`,
      state: modelSelection === null ? ("on" as const) : undefined,
    },
    ...groupByProvider(modelOptions)
      .filter((group) => group.models.length > 0)
      .map((group) => ({
        id: `provider:${group.providerKey}`,
        title: group.providerLabel,
        subactions: group.models.map((option) => ({
          id: `model:${option.key}`,
          title: option.label,
          state:
            modelSelection !== null &&
            modelSelection.instanceId === option.selection.instanceId &&
            modelSelection.model === option.selection.model
              ? ("on" as const)
              : undefined,
        })),
      })),
  ];
  const selectedModel =
    modelSelection === null
      ? null
      : (modelOptions.find(
          (option) =>
            option.selection.instanceId === modelSelection.instanceId &&
            option.selection.model === modelSelection.model,
        ) ?? null);
  const modelLabel = selectedModel?.label ?? modelSelection?.model ?? gt`Server default`;
  const effectiveMachine = targetEnvironmentId === null ? null : String(targetEnvironmentId);
  const machineActions: MenuAction[] = machineEnvironments.map((environment) => ({
    id: String(environment.environmentId),
    title: environment.environmentLabel,
    state: String(environment.environmentId) === effectiveMachine ? ("on" as const) : undefined,
  }));
  const machineLabel = botMachineLabel(environments, effectiveMachine, gt`Unknown machine`);
  const createBlocked = botCreateDisabled({
    name,
    templateId: mode === "configure" ? selectedTemplateId : null,
    creating,
    templatesDisabled,
  });
  const previewState = name.trim().length > 0 ? "greeting" : "idle";
  const avatarSummary = mascotAppearanceSummary(appearance, gt);
  const dirty =
    name.trim().length > 0 ||
    purpose.trim().length > 0 ||
    (mode === "configure" && selectedTemplateId !== null) ||
    mascotTouched ||
    modelSelection !== null ||
    projectIds.length > 0 ||
    defaultMachine !== null;
  const guarded = useBotDraftGuard({
    dirty,
    busy: creating,
    busyTitle: gt`Creating bot`,
    busyMessage: gt`You can leave this screen and check the bot list for the new bot.`,
    message: gt`Your unsaved new bot draft will be lost.`,
    allowRemove: () => {
      if (!allowRemoveRef.current) return false;
      allowRemoveRef.current = false;
      return true;
    },
    onLeaveWhileBusy: () => {
      if (!mountedRef.current || successReplacedRef.current) return false;
      submissionRef.current = null;
      submittingRef.current = false;
      allowRemoveRef.current = false;
      setCreating(false);
      return true;
    },
  });

  const applyMascotAppearance = (next: BotMascotAppearance) => {
    const normalized: BotMascotAppearance = {
      kind: next.kind,
      ...(next.preset === undefined ? {} : { preset: next.preset }),
      shape: next.shape,
      glaze: next.glaze,
    };
    setAppearance(normalized);
    setMascot(serializeBotMascot(normalized));
    setMascotTouched(true);
  };

  const chooseStarC = () => {
    applyMascotAppearance(brandStarCMascotAppearance());
  };

  const chooseMaterial = (kind: BotMascotMaterial) => {
    applyMascotAppearance({ kind, shape: appearance.shape, glaze: appearance.glaze });
  };

  const chooseShape = (shape: BotMascotShapeId) => {
    const kind = appearance.kind === "brand" ? "ceramic" : appearance.kind;
    applyMascotAppearance({ kind, shape, glaze: appearance.glaze });
  };

  const chooseGlaze = (glaze: BotMascotGlazeId) => {
    const kind = appearance.kind === "brand" ? "ceramic" : appearance.kind;
    applyMascotAppearance({ kind, shape: appearance.shape, glaze });
  };

  const applyTemplatePrefill = (template: BotTemplateSummary | null) => {
    const prefill = botTemplatePrefill(template, {
      name: nameTouched,
      mascot: mascotTouched,
      purpose: purposeTouched,
    });
    if (prefill.name !== undefined) setName(prefill.name);
    if (prefill.mascot !== undefined) {
      setMascot(prefill.mascot);
      setAppearance(
        prefill.mascot === null
          ? defaultBotMascotAppearance("new-bot")
          : parseBotMascot(prefill.mascot, prefill.name ?? name ?? "new-bot"),
      );
    }
    if (prefill.purpose !== undefined) setPurpose(prefill.purpose);
  };

  const chooseBlankMode = () => {
    setMode("blank");
    setSelectedTemplateId(null);
    setSelectedTemplateKind(null);
    setPreviewTemplateId(null);
    setPreviewTemplateKind(null);
    setError(null);
    applyTemplatePrefill(null);
  };

  const chooseTemplatesMode = () => {
    setMode("templates");
    setError(null);
  };

  const applyPreviewTemplate = () => {
    if (previewTemplateKind === "builtin" && previewBuiltinTemplate !== null) {
      setSelectedTemplateId(previewBuiltinTemplate.id);
      setSelectedTemplateKind("builtin");
      applyTemplatePrefill(previewBuiltinTemplate);
      setMode("configure");
      return;
    }
    if (previewTemplateKind === "custom" && previewCustomTemplate !== null) {
      setSelectedTemplateId(previewCustomTemplate.id);
      setSelectedTemplateKind("custom");
      applyTemplatePrefill(previewCustomTemplate);
      setMode("configure");
    }
  };

  const backToTemplates = () => {
    setMode("templates");
    setError(null);
  };

  const selectModelAction = (actionId: string) => {
    if (actionId === MODEL_DEFAULT_ACTION) {
      setModelSelection(null);
      return;
    }
    const option = modelOptions.find((candidate) => `model:${candidate.key}` === actionId);
    if (option !== undefined) setModelSelection(option.selection);
  };

  const toggleProject = (projectId: ProjectId) => {
    setProjectIds((current) =>
      current.includes(projectId)
        ? current.filter((candidate) => candidate !== projectId)
        : [...current, projectId],
    );
  };

  const handleCreate = async () => {
    if (targetEnvironmentId === null) {
      setError(gt`Connect an environment before creating a bot.`);
      return;
    }
    if (createBlocked || submittingRef.current) return;
    const submittedEnvironmentId = targetEnvironmentId;
    const submission = { environmentId: submittedEnvironmentId };
    submissionRef.current = submission;
    submittingRef.current = true;
    setCreating(true);
    setError(null);
    setErrorUncertain(false);
    const result = await createBot({
      name: name.trim().length === 0 ? null : name,
      templateId: mode === "configure" ? selectedTemplateId : null,
      mascot: mascotTouched || mascot === null ? serializeBotMascot(appearance) : mascot,
      purpose,
      modelSelection,
      defaultMachine: effectiveMachine,
      projectIds: projectIds.map(String),
      timeZone: deviceTimeZone(),
    });
    if (!mountedRef.current || submissionRef.current !== submission) return;
    submissionRef.current = null;
    const scopeIsCurrent =
      targetEnvironmentIdRef.current === submittedEnvironmentId &&
      (typeof navigation.isFocused !== "function" || navigation.isFocused());
    if (!result.ok) {
      submittingRef.current = false;
      setCreating(false);
      if (!scopeIsCurrent) {
        setErrorUncertain(false);
        setError(result.error.message);
        return;
      }
      const uncertain = botCreateFailureKind(result.error) === "unknown";
      setErrorUncertain(uncertain);
      setError(
        uncertain
          ? gt`Could not confirm whether the bot was created. Check the bots list before trying again; this draft reuses the same request. ${{ message: result.error.message }}`
          : result.error.message,
      );
      return;
    }
    const destination = botCreateDestination({
      botId: result.value.bot.botId,
      environmentId: submittedEnvironmentId,
      homeChat: result.value.homeChat,
    });
    if (!scopeIsCurrent) {
      submittingRef.current = false;
      setCreating(false);
      setErrorUncertain(true);
      setError(
        gt`The bot was created, but this screen changed before it could open. Find it in the bots list.`,
      );
      return;
    }
    // Keep `creating` true until this screen is replaced so a second tap can never create twice.
    // The remove blocker stays armed for Back, so explicitly allow this intentional replace.
    allowRemoveRef.current = true;
    successReplacedRef.current = true;
    navigation.dispatch(
      destination.kind === "thread"
        ? StackActions.replace("Thread", {
            environmentId: String(destination.target.environmentId),
            threadId: String(destination.target.threadId),
          })
        : StackActions.replace("BotHome", {
            botId: String(destination.botId),
            environmentId: String(destination.environmentId),
          }),
    );
  };

  if (targetEnvironmentId === null) {
    return (
      <SettingsScreen title={gt`New bot`}>
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          showsVerticalScrollIndicator={false}
          className="flex-1"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
        >
          <View className="items-center py-6">
            <ChaosBrandMascot size={72} testID="chaos-brand-mascot-empty" />
          </View>
          <EmptyState
            title={gt`No environment connected`}
            detail={gt`Connect to an environment first, then create a bot there.`}
          />
        </ScrollView>
      </SettingsScreen>
    );
  }

  const configureForm = (
    <>
      {error !== null ? (
        <Notice tone={errorUncertain ? "warning" : "danger"} message={error} />
      ) : null}
      {templatesDisabled ? (
        <Notice message={gt`Bots are disabled on this server. Creating a bot is unavailable.`} />
      ) : null}
      <View className="gap-3 rounded-[18px] border border-border bg-card p-4">
        <View className="flex-row items-center gap-3">
          <View className="size-14 items-center justify-center rounded-2xl border border-border-subtle bg-grouped-card">
            <BotMascot
              appearance={appearance}
              state={previewState}
              allowBlush={previewState === "greeting"}
              size={48}
              badge
              accessibilityLabel={gt`Bot mascot preview`}
              testID="bot-create-mascot"
            />
          </View>
          <View className="min-w-0 flex-1 gap-1">
            <Text className="text-xs text-foreground-muted">{gt`Name`}</Text>
            <AppTextInput
              accessibilityLabel={gt`Bot name`}
              placeholder={gt`e.g. Release helper`}
              value={name}
              onChangeText={(value) => {
                setName(value);
                setNameTouched(true);
              }}
              maxLength={64}
            />
          </View>
        </View>
        <Pressable
          testID="bot-create-change-avatar"
          accessibilityRole="button"
          accessibilityLabel={gt`Change avatar`}
          accessibilityHint={avatarSummary}
          onPress={() => setAppearanceOpen(true)}
          className="min-h-11 min-w-11 android:min-h-[48px] flex-row items-center gap-3 rounded-xl bg-subtle px-3 py-2 active:opacity-70"
        >
          <View className="min-w-0 flex-1 gap-0.5">
            <View className="flex-row flex-wrap items-center gap-2">
              <Text className="text-sm font-t3-medium text-foreground">{gt`Change avatar`}</Text>
              <Text className="text-xs text-foreground-muted">{gt`Optional`}</Text>
            </View>
            <Text className="text-xs text-foreground-muted">{avatarSummary}</Text>
          </View>
          <SymbolView
            name="chevron.right"
            size={14}
            tintColorClassName="accent-chevron"
            type="monochrome"
          />
        </Pressable>
        <View className="gap-1">
          <Text className="text-xs text-foreground-muted">{gt`Purpose`}</Text>
          <AppTextInput
            accessibilityLabel={gt`Purpose`}
            placeholder={gt`For example, keeps releases moving and drafts release notes after each ship`}
            value={purpose}
            onChangeText={(value) => {
              setPurpose(value);
              setPurposeTouched(true);
            }}
            multiline
            textAlignVertical="top"
            className="min-h-20"
          />
          <Text className="text-xs text-foreground-muted">
            {gt`What is this bot responsible for? You can change it later.`}
          </Text>
        </View>
        <View className="gap-2">
          <PickerRow
            label={gt`Model`}
            value={modelLabel}
            actions={modelActions}
            onSelect={selectModelAction}
          />
          {machineActions.length >= 2 ? (
            <PickerRow
              label={gt`Run on`}
              value={machineLabel}
              actions={machineActions}
              onSelect={(actionId) => setDefaultMachine(actionId)}
            />
          ) : null}
        </View>
      </View>

      <View className="overflow-hidden rounded-[18px] border border-border bg-card">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Advanced`}
          accessibilityState={{ expanded: showAdvanced }}
          onPress={() => setShowAdvanced((open) => !open)}
          className="min-h-12 flex-row items-center justify-between gap-3 px-4 py-3 active:opacity-70"
        >
          <Text className="font-t3-medium text-foreground">{gt`Advanced`}</Text>
          <SymbolView
            name={showAdvanced ? "chevron.up" : "chevron.down"}
            size={14}
            tintColorClassName="accent-chevron"
            type="monochrome"
          />
        </Pressable>
        {showAdvanced ? (
          <View className="gap-4 border-t border-border-subtle px-4 pb-4 pt-3">
            <View className="gap-1.5">
              <Text className="text-xs text-foreground-muted">{gt`Focus projects (optional)`}</Text>
              <Text className="text-xs text-foreground-muted">
                {gt`Leave empty to work across all projects. Bound projects get priority context and set the default working folder.`}
              </Text>
              {projects.length === 0 ? (
                <Text className="text-xs text-foreground-muted">
                  {gt`No projects available on this environment yet.`}
                </Text>
              ) : (
                <View className="flex-row flex-wrap gap-2">
                  {projects.map((project) => {
                    const checked = projectIds.includes(project.id);
                    return (
                      <Pressable
                        key={String(project.id)}
                        accessibilityRole="checkbox"
                        accessibilityLabel={project.title}
                        accessibilityState={{ checked }}
                        onPress={() => toggleProject(project.id)}
                        className={cn(
                          "max-w-full min-h-11 flex-row items-center gap-1.5 rounded-xl border px-3 py-2 active:opacity-75",
                          checked ? "border-primary bg-subtle" : "border-border-subtle bg-card",
                        )}
                      >
                        <SymbolView
                          name={checked ? "checkmark.circle.fill" : "circle"}
                          size={15}
                          tintColorClassName={checked ? "accent-primary" : "accent-icon-muted"}
                        />
                        <Text
                          numberOfLines={1}
                          className={cn(
                            "shrink text-sm font-t3-medium",
                            checked ? "text-foreground" : "text-foreground-muted",
                          )}
                        >
                          {project.title}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              )}
            </View>
          </View>
        ) : null}
      </View>

      <Button
        label={creating ? gt`Creating bot…` : gt`Create bot`}
        tone="primary"
        fullWidth
        loading={creating}
        disabled={createBlocked}
        onPress={() => {
          void handleCreate();
        }}
      />
    </>
  );

  const previewSection = (() => {
    if (previewBuiltinTemplate !== null) {
      const template = previewBuiltinTemplate;
      const details = botTemplatePreview(template);
      return (
        <View
          testID="bot-template-preview"
          className="gap-3 rounded-[18px] border border-border bg-card p-4"
        >
          <View className="flex-row items-start gap-2.5">
            <BotMascot botId={template.id} mascot={template.mascot} state="idle" size={44} />
            <View className="min-w-0 flex-1 gap-1">
              <View className="min-w-0 flex-row flex-wrap items-center gap-2">
                <Text className="min-w-0 flex-1 text-base font-t3-bold text-foreground">
                  {template.name}
                </Text>
                <Chip size="small" label={categoryLabel(template.category, gt)} />
              </View>
              <Text className="text-xs text-foreground-muted">{template.line}</Text>
            </View>
          </View>
          {details.firstChat !== null ? (
            <View className="gap-1">
              <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
                {gt`First chat`}
              </Text>
              <Text className="rounded-xl border border-border-subtle bg-subtle px-3 py-2 text-xs text-foreground">
                {details.firstChat}
              </Text>
            </View>
          ) : null}
          {details.needsSetup !== null ? (
            <Notice tone="warning" message={gt`Setup needed: ${{ setup: details.needsSetup }}`} />
          ) : null}
          <View className="gap-1">
            <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
              {gt`Skills`}
            </Text>
            {details.skills.length > 0 ? (
              <View className="flex-row flex-wrap gap-2">
                {details.skills.map((skill) => (
                  <Chip key={skill} size="small" label={skill} />
                ))}
              </View>
            ) : (
              <Text className="text-xs text-foreground-muted">{gt`No extra skills.`}</Text>
            )}
          </View>
          <View className="gap-1">
            <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
              {gt`Paused schedules`}
            </Text>
            {details.schedules.length > 0 ? (
              <View className="gap-1.5">
                {details.schedules.map((schedule) => (
                  <View
                    key={`${schedule.when}|${schedule.what}`}
                    className="gap-0.5 rounded-xl border border-border-subtle bg-subtle px-3 py-2"
                  >
                    <Text className="text-xs font-t3-medium text-foreground">{schedule.what}</Text>
                    <Text className="text-xs text-foreground-muted">{schedule.when}</Text>
                  </View>
                ))}
              </View>
            ) : details.scheduleFallbackCount > 0 ? (
              <Text className="text-xs text-foreground-muted">
                {gt`${{ count: String(details.scheduleFallbackCount) }} paused schedules (preview unavailable on this server)`}
              </Text>
            ) : (
              <Text className="text-xs text-foreground-muted">{gt`No schedules.`}</Text>
            )}
          </View>
          <View className="gap-1">
            <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
              {gt`Integrations`}
            </Text>
            {details.integrations.length > 0 ? (
              <View className="flex-row flex-wrap gap-2">
                {details.integrations.map((integration) => (
                  <Chip key={integration} size="small" label={integration} />
                ))}
              </View>
            ) : (
              <Text className="text-xs text-foreground-muted">{gt`No integrations needed.`}</Text>
            )}
          </View>
          <Button
            label={gt`Use template`}
            tone="primary"
            accessibilityLabel={gt`Use ${{ name: template.name }} template`}
            onPress={applyPreviewTemplate}
          />
        </View>
      );
    }
    if (previewCustomTemplate !== null) {
      const template = previewCustomTemplate;
      const details = botTemplatePreview(template);
      return (
        <View
          testID="bot-template-preview"
          className="gap-3 rounded-[18px] border border-border bg-card p-4"
        >
          <View className="flex-row items-start gap-2.5">
            <BotMascot botId={template.id} mascot={template.mascot} state="idle" size={44} />
            <View className="min-w-0 flex-1 gap-1">
              <View className="min-w-0 flex-row flex-wrap items-center gap-2">
                <Text className="min-w-0 flex-1 text-base font-t3-bold text-foreground">
                  {template.name}
                </Text>
                <Chip size="small" label={gt`Personal`} />
              </View>
              {template.line.trim().length > 0 ? (
                <Text className="text-xs text-foreground-muted">{template.line}</Text>
              ) : null}
            </View>
          </View>
          <Text className="text-xs text-foreground-muted">
            {gt`Uses this Bot's saved SOUL, memory, skills and paused schedules. Review it after creating.`}
          </Text>
          {details.skills.length > 0 ? (
            <View className="gap-1">
              <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
                {gt`Skills`}
              </Text>
              <View className="flex-row flex-wrap gap-2">
                {details.skills.map((skill) => (
                  <Chip key={skill} size="small" label={skill} />
                ))}
              </View>
            </View>
          ) : null}
          {details.schedules.length > 0 || details.scheduleFallbackCount > 0 ? (
            <View className="gap-1">
              <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
                {gt`Paused schedules`}
              </Text>
              {details.schedules.length > 0 ? (
                <View className="gap-1.5">
                  {details.schedules.map((schedule) => (
                    <View
                      key={`${schedule.when}|${schedule.what}`}
                      className="gap-0.5 rounded-xl border border-border-subtle bg-subtle px-3 py-2"
                    >
                      <Text className="text-xs font-t3-medium text-foreground">
                        {schedule.what}
                      </Text>
                      <Text className="text-xs text-foreground-muted">{schedule.when}</Text>
                    </View>
                  ))}
                </View>
              ) : (
                <Text className="text-xs text-foreground-muted">
                  {gt`${{ count: String(details.scheduleFallbackCount) }} paused schedules (preview unavailable on this server)`}
                </Text>
              )}
            </View>
          ) : null}
          <Button
            label={gt`Use template`}
            tone="primary"
            accessibilityLabel={gt`Use ${{ name: template.name }} template`}
            onPress={applyPreviewTemplate}
          />
        </View>
      );
    }
    return (
      <View
        testID="bot-template-preview-empty"
        className="items-center justify-center rounded-[18px] border border-dashed border-border px-4 py-8"
      >
        <Text className="text-center text-xs text-foreground-muted">
          {gt`Select a template to preview its skills, paused schedules and integrations.`}
        </Text>
      </View>
    );
  })();

  return (
    <SettingsScreen
      title={gt`New bot`}
      guardBack={guarded}
      refresh={{
        accessibilityLabel: gt`Refresh templates`,
        onPress: refreshTemplates,
        disabled: templatesLoading,
      }}
    >
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-5 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <View className="gap-3">
          <View
            className="flex-row gap-2 border-b border-border-subtle"
            accessibilityRole="tablist"
          >
            <Pressable
              accessibilityRole="tab"
              accessibilityLabel={gt`Blank Bot`}
              accessibilityState={{ selected: mode === "blank" }}
              onPress={chooseBlankMode}
              className={cn(
                "min-h-11 flex-row items-center border-b-2 px-2 active:opacity-70",
                mode === "blank" ? "border-primary" : "border-transparent",
              )}
            >
              <Text
                className={cn(
                  "text-sm font-t3-medium",
                  mode === "blank" ? "text-foreground" : "text-foreground-muted",
                )}
              >
                {gt`Blank Bot`}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="tab"
              accessibilityLabel={gt`Templates`}
              accessibilityState={{ selected: mode !== "blank" }}
              onPress={chooseTemplatesMode}
              className={cn(
                "min-h-11 flex-row items-center border-b-2 px-2 active:opacity-70",
                mode !== "blank" ? "border-primary" : "border-transparent",
              )}
            >
              <Text
                className={cn(
                  "text-sm font-t3-medium",
                  mode !== "blank" ? "text-foreground" : "text-foreground-muted",
                )}
              >
                {gt`Templates`}
              </Text>
            </Pressable>
          </View>
          {mode === "blank" ? (
            <Text className="px-1 text-xs text-foreground-muted">
              {gt`Start with just a name and purpose, without preset skills or schedules.`}
            </Text>
          ) : null}
          {mode === "templates" ? (
            <Text className="px-1 text-xs text-foreground-muted">
              {gt`Preview a template before you use it.`}
            </Text>
          ) : null}
        </View>

        {mode === "blank" ? configureForm : null}

        {mode === "configure" ? (
          <>
            <View className="flex-row items-center justify-between gap-2">
              <Button
                label={gt`Templates`}
                tone="secondary"
                size="compact"
                disabled={creating}
                onPress={backToTemplates}
              />
              <Text className="min-w-0 flex-1 text-right text-xs text-foreground-muted">
                {selectedTemplateName === null
                  ? gt`Configure your Bot before creating it.`
                  : gt`Using ${{ name: selectedTemplateName }}`}
              </Text>
            </View>
            {selectedTemplateLine !== null ? (
              <Text className="px-1 text-xs text-foreground-muted">{selectedTemplateLine}</Text>
            ) : null}
            {configureForm}
          </>
        ) : null}

        {mode === "templates" ? (
          <>
            {error !== null ? (
              <Notice tone={errorUncertain ? "warning" : "danger"} message={error} />
            ) : null}
            {templatesDisabled ? (
              <Notice
                message={gt`Bots are disabled on this server. Creating a bot is unavailable.`}
              />
            ) : null}
            <View className="gap-2">
              <AppTextInput
                accessibilityLabel={gt`Search templates`}
                placeholder={gt`Search templates`}
                value={query}
                onChangeText={setQuery}
                autoCapitalize="none"
                autoCorrect={false}
              />
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ gap: 8, paddingVertical: 2 }}
              >
                {BOT_TEMPLATE_CATEGORIES.map((option) => (
                  <Chip
                    key={option}
                    size="small"
                    label={categoryLabel(option, gt)}
                    selected={category === option}
                    onPress={() => setCategory(option)}
                  />
                ))}
              </ScrollView>
              {templatesLoading && (templates ?? []).length === 0 ? (
                <View className="items-center py-6">
                  <AppActivityIndicator colorClassName="accent-icon-muted" />
                </View>
              ) : templatesError !== null && !templatesDisabled ? (
                <Notice tone="danger" message={templatesError} />
              ) : null}
              {visibleBuiltinTemplates.map((template) => {
                const previewing =
                  previewTemplateKind === "builtin" && previewTemplateId === template.id;
                return (
                  <Pressable
                    key={template.id}
                    testID={`bot-create-template-${template.id}`}
                    accessibilityRole="button"
                    accessibilityLabel={template.name}
                    accessibilityState={{ selected: previewing }}
                    onPress={() => {
                      setPreviewTemplateKind("builtin");
                      setPreviewTemplateId(template.id);
                    }}
                    className={cn(
                      "min-h-14 flex-row items-center gap-3 rounded-xl border px-3 py-2 active:opacity-75",
                      previewing ? "border-primary bg-subtle" : "border-border-subtle bg-card",
                    )}
                  >
                    <BotMascot
                      botId={template.id}
                      mascot={template.mascot}
                      state="idle"
                      size={30}
                    />
                    <View className="min-w-0 flex-1 gap-0.5">
                      <Text numberOfLines={1} className="text-sm font-t3-medium text-foreground">
                        {template.name}
                      </Text>
                      <Text numberOfLines={1} className="text-xs text-foreground-muted">
                        {template.line}
                      </Text>
                    </View>
                  </Pressable>
                );
              })}
              {visibleCustomTemplates.length > 0 ? (
                <Text className="px-1 pt-1 text-xs font-t3-bold uppercase text-foreground-muted">
                  {gt`Personal templates`}
                </Text>
              ) : null}
              {visibleCustomTemplates.map((template) => {
                const previewing =
                  previewTemplateKind === "custom" && previewTemplateId === template.id;
                return (
                  <Pressable
                    key={template.id}
                    testID={`bot-create-custom-template-${template.id}`}
                    accessibilityRole="button"
                    accessibilityLabel={template.name}
                    accessibilityState={{ selected: previewing }}
                    onPress={() => {
                      setPreviewTemplateKind("custom");
                      setPreviewTemplateId(template.id);
                    }}
                    className={cn(
                      "min-h-14 flex-row items-center gap-3 rounded-xl border px-3 py-2 active:opacity-75",
                      previewing ? "border-primary bg-subtle" : "border-border-subtle bg-card",
                    )}
                  >
                    <BotMascot
                      botId={template.id}
                      mascot={template.mascot}
                      state="idle"
                      size={30}
                    />
                    <View className="min-w-0 flex-1 gap-0.5">
                      <Text numberOfLines={1} className="text-sm font-t3-medium text-foreground">
                        {template.name}
                      </Text>
                      {template.line.length > 0 ? (
                        <Text numberOfLines={1} className="text-xs text-foreground-muted">
                          {template.line}
                        </Text>
                      ) : null}
                    </View>
                  </Pressable>
                );
              })}
              {!templatesLoading &&
              visibleBuiltinTemplates.length === 0 &&
              visibleCustomTemplates.length === 0 ? (
                <Text className="px-1 text-sm text-foreground-muted">
                  {gt`No templates match this search.`}
                </Text>
              ) : null}
            </View>
            {previewSection}
          </>
        ) : null}
        {appearanceOpen ? (
          <BotCreateAppearanceSheet
            appearance={appearance}
            previewState={previewState}
            onChooseStarC={chooseStarC}
            onChooseMaterial={chooseMaterial}
            onChooseShape={chooseShape}
            onChooseGlaze={chooseGlaze}
            onClose={() => setAppearanceOpen(false)}
          />
        ) : null}
      </ScrollView>
    </SettingsScreen>
  );
}
