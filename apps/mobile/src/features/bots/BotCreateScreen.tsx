import type { MenuAction } from "@react-native-menu/menu";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  brandStarCMascotAppearance,
  defaultBotMascotAppearance,
  environmentSupportsBots,
  parseBotMascot,
  resolveBotTemplateCopy,
  resolveBotTemplatePreview,
  serializeBotMascot,
  type BotMascotAppearance,
  type BotMascotGlazeId,
  type BotMascotMaterial,
  type BotMascotShapeId,
} from "@t3tools/client-runtime/bots";
import type { BotTemplateSummary } from "@t3tools/contracts/bots";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, View, type TextInputInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListInputRow } from "../../components/ui/ListInputRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { Menu } from "../../components/ui/Menu";
import { Notice } from "../../components/ui/Notice";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SearchField } from "../../components/ui/SearchField";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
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

function CategoryPill(props: {
  readonly label: string;
  readonly selected: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ selected: props.selected }}
      hitSlop={6}
      onPress={props.onPress}
      className={cn(
        "min-h-8 items-center justify-center rounded-full px-3 active:opacity-70",
        props.selected ? "bg-subtle-strong" : "bg-subtle",
      )}
    >
      <Text
        textRole="footnote"
        className={cn(
          props.selected ? "font-t3-bold text-foreground" : "font-t3-medium text-foreground-muted",
        )}
      >
        {props.label}
      </Text>
    </Pressable>
  );
}

function PickerRow(props: {
  readonly label: string;
  readonly value: string;
  readonly actions: MenuAction[];
  readonly onSelect: (actionId: string) => void;
  readonly icon?: "bolt.circle" | "desktopcomputer" | "folder";
  readonly accessibilityLabel?: string;
}) {
  const gt = useGT();
  const content = (
    <ListRowLayout
      icon={props.icon}
      label={props.label}
      detail={props.value}
      accessory={
        <SymbolView
          name="chevron.right"
          size={16}
          tintColorClassName="accent-chevron"
          type="monochrome"
          weight="semibold"
        />
      }
    />
  );
  if (props.actions.length === 0) return content;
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
        className="bg-grouped-card active:opacity-70"
      >
        {content}
      </Pressable>
    </Menu>
  );
}

function TemplatePreviewSheet(props: {
  readonly template: BotTemplateSummaryWithPreview;
  readonly personal: boolean;
  readonly category: BotTemplateCategoryFilter;
  readonly onClose: () => void;
  readonly onUse: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const details = botTemplatePreview(props.template);
  const preview = resolveBotTemplatePreview(
    props.template.id,
    {
      name: props.template.name,
      line: props.template.line,
      firstChat: details.firstChat,
      needsSetup: details.needsSetup,
      skills: details.skills,
      schedules: details.schedules,
    },
    m,
  );
  const copy = props.personal ? null : resolveBotTemplateCopy(props.template.id, m);
  const events = copy?.events ?? [];

  return (
    <Sheet title={preview.name} fullHeight onClose={props.onClose}>
      <View className="flex-1">
        <SheetScrollView
          className="flex-1"
          contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, gap: 14 }}
        >
          <View testID="bot-template-preview" className="gap-4">
            <ListSection
              footer={
                props.personal
                  ? gt`Uses this Bot's saved SOUL, memory, skills and paused schedules. Review it after creating.`
                  : undefined
              }
            >
              <View className="min-h-18 flex-row items-start gap-3 px-4 py-3">
                <BotMascot
                  botId={props.template.id}
                  mascot={props.template.mascot}
                  state="idle"
                  size={40}
                  badge={false}
                />
                <View className="min-w-0 flex-1 gap-1">
                  <View className="flex-row flex-wrap items-center gap-2">
                    <Text textRole="body" className="min-w-0 flex-1 text-foreground">
                      {preview.name}
                    </Text>
                    <Text textRole="footnote" className="text-foreground-muted">
                      {props.personal ? gt`Personal` : categoryLabel(props.category, gt)}
                    </Text>
                  </View>
                  {preview.line.trim().length > 0 ? (
                    <Text textRole="footnote" className="text-foreground-muted">
                      {preview.line}
                    </Text>
                  ) : null}
                </View>
              </View>
            </ListSection>

            {preview.firstChat !== null ? (
              <ListSection title={gt`First chat`}>
                <View className="px-4 py-3">
                  <Text textRole="footnote" className="text-foreground">
                    {preview.firstChat}
                  </Text>
                </View>
              </ListSection>
            ) : null}

            {preview.needsSetup !== null ? (
              <Notice tone="warning" message={gt`Setup needed: ${{ setup: preview.needsSetup }}`} />
            ) : null}

            <ListSection
              title={gt`Trigger events`}
              trailing={
                events.length > 0 ? (
                  <Text textRole="footnote" className="text-foreground-muted">
                    {String(events.length)}
                  </Text>
                ) : undefined
              }
              separated
            >
              {events.length > 0 ? (
                events.map((event) => (
                  <ListRowLayout key={event.id} icon="bolt.circle" label={event.name} />
                ))
              ) : (
                <ListRowLayout label={gt`No event triggers`} />
              )}
            </ListSection>

            <ListSection title={gt`Skills`} separated>
              {preview.skills.length > 0 ? (
                preview.skills.map((skill) => (
                  <ListRowLayout key={skill.id} icon="bolt.circle" label={skill.label} />
                ))
              ) : (
                <ListRowLayout label={gt`No extra skills`} />
              )}
            </ListSection>

            <ListSection title={gt`Integrations`} separated>
              {details.integrations.length > 0 ? (
                details.integrations.map((integration) => (
                  <ListRowLayout key={integration} icon="link" label={integration} />
                ))
              ) : (
                <ListRowLayout label={gt`No integrations needed`} />
              )}
            </ListSection>

            <ListSection
              title={gt`Paused schedules`}
              trailing={
                preview.schedules.length > 0 ? (
                  <Text textRole="footnote" className="text-foreground-muted">
                    {String(preview.schedules.length)}
                  </Text>
                ) : undefined
              }
              footer={gt`Schedules stay paused until you enable them.`}
              separated
            >
              {preview.schedules.length > 0 ? (
                preview.schedules.map((schedule) => (
                  <ListRowLayout
                    key={schedule.id ?? `${schedule.when}|${schedule.what}`}
                    icon="clock"
                    label={schedule.what}
                    description={schedule.when}
                  />
                ))
              ) : details.scheduleFallbackCount > 0 ? (
                <ListRowLayout
                  label={gt`${{ count: String(details.scheduleFallbackCount) }} paused schedules (preview unavailable on this server)`}
                />
              ) : (
                <ListRowLayout label={gt`No schedules`} />
              )}
            </ListSection>
          </View>
        </SheetScrollView>
        <View
          className="border-t border-border-subtle bg-sheet-solid px-4 pt-3"
          style={{ paddingBottom: Math.max(insets.bottom, 16) }}
        >
          <Button
            label={gt`Use template`}
            accessibilityLabel={gt`Use ${{ name: preview.name }} template`}
            tone="primary"
            fullWidth
            onPress={props.onUse}
          />
        </View>
      </View>
    </Sheet>
  );
}

export type BotCreateScreenParams = { readonly environmentId?: string };

export function BotCreateScreen({ route }: StaticScreenProps<BotCreateScreenParams | undefined>) {
  const gt = useGT();
  const m = useMessages();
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
  const [customEmoji, setCustomEmoji] = useState("");
  const [appearance, setAppearance] = useState<BotMascotAppearance>(() =>
    defaultBotMascotAppearance("new-bot"),
  );
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [name, setName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  const [purpose, setPurpose] = useState("");
  const [purposeTouched, setPurposeTouched] = useState(false);
  const [modelSelection, setModelSelection] = useState<ModelSelection | null>(null);
  const [projectIds, setProjectIds] = useState<ReadonlyArray<ProjectId>>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);
  const [selectedTemplateKind, setSelectedTemplateKind] = useState<TemplateKind | null>(null);
  const [previewTemplateId, setPreviewTemplateId] = useState<string | null>(null);
  const [previewTemplateKind, setPreviewTemplateKind] = useState<TemplateKind | null>(null);
  const [category, setCategory] = useState<BotTemplateCategoryFilter>("all");
  const [query, setQuery] = useState("");
  const searchRef = useRef<TextInputInstance | null>(null);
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
  const normalizeTemplate = (template: BotTemplateSummaryWithPreview) => {
    const details = botTemplatePreview(template);
    const preview = resolveBotTemplatePreview(
      template.id,
      {
        name: template.name,
        line: template.line,
        firstChat: details.firstChat,
        needsSetup: details.needsSetup,
        skills: details.skills,
        schedules: details.schedules,
      },
      m,
    );
    return { template, preview };
  };
  const queryText = query.trim().toLowerCase();
  const builtinEntries = ((templates ?? []) as ReadonlyArray<BotTemplateSummaryWithPreview>)
    .map(normalizeTemplate)
    .filter(({ template, preview }) => {
      if (category !== "all" && template.category !== category) return false;
      if (queryText.length === 0) return true;
      return [preview.name, preview.line, preview.firstChat ?? "", template.id].some((value) =>
        value.toLowerCase().includes(queryText),
      );
    });
  const customEntries = (customSummaries as ReadonlyArray<BotTemplateSummaryWithPreview>)
    .map(normalizeTemplate)
    .filter(({ template, preview }) => {
      if (category !== "all" && template.category !== category) return false;
      if (queryText.length === 0) return true;
      return [preview.name, preview.line, preview.firstChat ?? "", template.id].some((value) =>
        value.toLowerCase().includes(queryText),
      );
    });
  const selectedBuiltinTemplate =
    selectedTemplateKind === "builtin" && selectedTemplateId !== null
      ? (builtinEntries.find(({ template }) => template.id === selectedTemplateId)?.template ??
        null)
      : null;
  const selectedCustomTemplate =
    selectedTemplateKind === "custom" && selectedTemplateId !== null
      ? (customEntries.find(({ template }) => template.id === selectedTemplateId)?.template ?? null)
      : null;
  const selectedTemplateName =
    selectedBuiltinTemplate?.name ?? selectedCustomTemplate?.name ?? null;
  const selectedTemplateLine =
    selectedBuiltinTemplate?.line ?? selectedCustomTemplate?.line ?? null;
  const previewBuiltinTemplate =
    previewTemplateKind === "builtin" && previewTemplateId !== null
      ? (builtinEntries.find(({ template }) => template.id === previewTemplateId)?.template ?? null)
      : null;
  const previewCustomTemplate =
    previewTemplateKind === "custom" && previewTemplateId !== null
      ? (customEntries.find(({ template }) => template.id === previewTemplateId)?.template ?? null)
      : null;
  const previewTemplate =
    previewBuiltinTemplate !== null
      ? {
          template: previewBuiltinTemplate,
          personal: false,
          category: previewBuiltinTemplate.category as BotTemplateCategoryFilter,
        }
      : previewCustomTemplate !== null
        ? {
            template: previewCustomTemplate,
            personal: true,
            category: "personal" as BotTemplateCategoryFilter,
          }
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
  const trimmedCustomEmoji = customEmoji.trim();
  const previewMascot =
    trimmedCustomEmoji.length > 0 ? customEmoji : serializeBotMascot(appearance);
  const avatarSummary =
    trimmedCustomEmoji.length > 0 ? gt`Custom emoji` : mascotAppearanceSummary(appearance, gt);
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
    setCustomEmoji("");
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
      if (prefill.mascot === null) {
        setAppearance(defaultBotMascotAppearance("new-bot"));
        setCustomEmoji("");
      } else {
        const parsed = parseBotMascot(prefill.mascot, prefill.name ?? name ?? "new-bot");
        setAppearance(parsed);
        setCustomEmoji(parsed.customEmoji ?? "");
      }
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

  const closePreview = () => {
    setPreviewTemplateId(null);
    setPreviewTemplateKind(null);
  };

  const applyPreviewTemplate = () => {
    if (previewTemplateKind === "builtin" && previewBuiltinTemplate !== null) {
      setSelectedTemplateId(previewBuiltinTemplate.id);
      setSelectedTemplateKind("builtin");
      applyTemplatePrefill(previewBuiltinTemplate);
      closePreview();
      setMode("configure");
      return;
    }
    if (previewTemplateKind === "custom" && previewCustomTemplate !== null) {
      setSelectedTemplateId(previewCustomTemplate.id);
      setSelectedTemplateKind("custom");
      applyTemplatePrefill(previewCustomTemplate);
      closePreview();
      setMode("configure");
    }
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
    const serializedAppearance = serializeBotMascot(appearance);
    const mascotPayload =
      trimmedCustomEmoji.length > 0
        ? trimmedCustomEmoji
        : mascotTouched || mascot === null
          ? serializedAppearance
          : mascot;
    const result = await createBot({
      name: name.trim().length === 0 ? null : name,
      templateId: mode === "configure" ? selectedTemplateId : null,
      mascot: mascotPayload,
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
        <ScreenScrollView
          contentInsetAdjustmentBehavior="automatic"
          showsVerticalScrollIndicator={false}
          className="flex-1"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 24) + 40 }}
        >
          <View className="items-center py-6">
            <ChaosBrandMascot size={72} testID="chaos-brand-mascot-empty" />
          </View>
          <EmptyState
            title={gt`No environment connected`}
            detail={gt`Connect to an environment first, then create a bot there.`}
            variant="plain"
          />
        </ScreenScrollView>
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
      {selectedTemplateName !== null ? (
        <ListSection>
          <View className="min-h-14 flex-row items-center gap-3 px-4 py-2.5">
            <SymbolView
              name="bolt.circle"
              size={18}
              tintColorClassName="accent-icon-muted"
              type="monochrome"
            />
            <View className="min-w-0 flex-1 gap-0.5">
              <Text textRole="body" className="text-foreground">
                {gt`Applied template: ${{ name: selectedTemplateName }}`}
              </Text>
              {selectedTemplateLine !== null && selectedTemplateLine.trim().length > 0 ? (
                <Text textRole="footnote" className="text-foreground-muted">
                  {selectedTemplateLine}
                </Text>
              ) : null}
            </View>
          </View>
        </ListSection>
      ) : null}

      <ListSection
        title={gt`Basics`}
        footer={gt`A custom emoji takes precedence over the avatar. You can change these later.`}
        separated
      >
        <View testID="bot-create-change-avatar">
          <ListRow
            leading={
              <BotMascot
                mascot={previewMascot}
                state={previewState}
                allowBlush={previewState === "greeting"}
                size={28}
                badge={false}
                accessibilityLabel={gt`Bot mascot preview`}
                testID="bot-create-mascot"
              />
            }
            label={gt`Avatar`}
            detail={avatarSummary}
            onPress={() => setAppearanceOpen(true)}
          />
        </View>
        <ListInputRow
          label={gt`Name`}
          accessibilityLabel={gt`Bot name`}
          placeholder={gt`e.g. Release helper`}
          value={name}
          onChangeText={(value) => {
            setName(value.slice(0, 64));
            setNameTouched(true);
          }}
        />
        <ListInputRow
          label={gt`Custom emoji`}
          placeholder={gt`Optional emoji`}
          value={customEmoji}
          onChangeText={(value) => {
            const next = value.slice(0, 32);
            setCustomEmoji(next);
            setMascotTouched(true);
            const trimmed = next.trim();
            setMascot(trimmed.length === 0 ? serializeBotMascot(appearance) : next);
          }}
        />
        <ListInputRow
          label={gt`Purpose`}
          placeholder={gt`For example, keeps releases moving and drafts release notes after each ship`}
          value={purpose}
          multiline
          onChangeText={(value) => {
            setPurpose(value);
            setPurposeTouched(true);
          }}
        />
      </ListSection>

      <ListSection
        title={gt`Model & host`}
        footer={gt`Leave empty to work across all projects. Bound projects get priority context and set the default working folder.`}
        separated
      >
        <PickerRow
          icon="bolt.circle"
          label={gt`Model`}
          value={modelLabel}
          actions={modelActions}
          onSelect={selectModelAction}
        />
        <PickerRow
          icon="desktopcomputer"
          label={gt`Host`}
          value={machineLabel}
          actions={machineActions}
          onSelect={(actionId) => setDefaultMachine(actionId)}
        />
        <ListRow
          icon="folder"
          label={gt`Watched projects`}
          detail={projectIds.length > 0 ? String(projectIds.length) : gt`All`}
          onPress={() => setProjectsOpen(true)}
        />
      </ListSection>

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
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-4 px-4 pt-3"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 24) + 40 }}
      >
        <SegmentedControl<"blank" | "templates">
          options={[
            { value: "blank", label: gt`Blank Bot` },
            { value: "templates", label: gt`Templates` },
          ]}
          selected={mode === "blank" ? "blank" : "templates"}
          onSelect={(value) => {
            if (value === "blank") chooseBlankMode();
            else chooseTemplatesMode();
          }}
        />

        {mode === "blank" || mode === "configure" ? configureForm : null}

        {mode === "templates" ? (
          <View className="gap-4">
            {error !== null ? (
              <Notice tone={errorUncertain ? "warning" : "danger"} message={error} />
            ) : null}
            {templatesDisabled ? (
              <Notice
                message={gt`Bots are disabled on this server. Creating a bot is unavailable.`}
              />
            ) : null}
            <View className="gap-2">
              <SearchField
                inputRef={searchRef}
                autoFocus={false}
                accessibilityLabel={gt`Search templates`}
                clearAccessibilityLabel={gt`Clear search`}
                placeholder={gt`Search templates`}
                value={query}
                onChangeText={setQuery}
              />
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ gap: 6, paddingVertical: 2 }}
              >
                {BOT_TEMPLATE_CATEGORIES.map((option) => (
                  <CategoryPill
                    key={option}
                    label={categoryLabel(option, gt)}
                    selected={category === option}
                    onPress={() => setCategory(option)}
                  />
                ))}
              </ScrollView>
            </View>
            {templatesLoading && (templates ?? []).length === 0 ? (
              <View className="items-center py-6">
                <AppActivityIndicator colorClassName="accent-icon-muted" />
              </View>
            ) : templatesError !== null && !templatesDisabled ? (
              <Notice tone="danger" message={templatesError} />
            ) : null}
            {builtinEntries.length > 0 ? (
              <ListSection
                title={gt`Built-in templates`}
                trailing={
                  <Text textRole="footnote" className="text-foreground-muted">
                    {String(builtinEntries.length)}
                  </Text>
                }
                separated
              >
                {builtinEntries.map(({ template, preview }) => (
                  <ListRow
                    key={template.id}
                    leading={
                      <BotMascot
                        botId={template.id}
                        mascot={template.mascot}
                        state="idle"
                        size={24}
                        badge={false}
                      />
                    }
                    label={preview.name}
                    description={preview.line}
                    onPress={() => {
                      setPreviewTemplateKind("builtin");
                      setPreviewTemplateId(template.id);
                    }}
                  />
                ))}
              </ListSection>
            ) : null}
            {customEntries.length > 0 ? (
              <ListSection title={gt`Personal templates`} separated>
                {customEntries.map(({ template, preview }) => (
                  <ListRow
                    key={template.id}
                    leading={
                      <BotMascot
                        botId={template.id}
                        mascot={template.mascot}
                        state="idle"
                        size={24}
                        badge={false}
                      />
                    }
                    label={preview.name}
                    description={preview.line.trim().length > 0 ? preview.line : gt`Personal`}
                    onPress={() => {
                      setPreviewTemplateKind("custom");
                      setPreviewTemplateId(template.id);
                    }}
                  />
                ))}
              </ListSection>
            ) : null}
            {!templatesLoading &&
            !templatesDisabled &&
            builtinEntries.length === 0 &&
            customEntries.length === 0 ? (
              <EmptyState
                title={gt`No templates match this search.`}
                detail={gt`Try another search or category.`}
                variant="plain"
              />
            ) : null}
            <Text textRole="footnote" className="px-4 text-foreground-muted">
              {gt`Template schedules start paused until you enable them.`}
            </Text>
          </View>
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
        {projectsOpen ? (
          <Sheet title={gt`Watched projects`} onClose={() => setProjectsOpen(false)}>
            <SheetScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12 }}>
              <ListSection
                footer={gt`Leave empty to work across all projects. Bound projects get priority context and set the default working folder.`}
                separated
              >
                {projects.length === 0 ? (
                  <ListRowLayout label={gt`No projects available on this environment yet.`} />
                ) : (
                  projects.map((project) => {
                    const checked = projectIds.includes(project.id);
                    return (
                      <ListChoiceRow
                        key={String(project.id)}
                        multiple
                        label={project.title}
                        selected={checked}
                        onPress={() => toggleProject(project.id)}
                      />
                    );
                  })
                )}
              </ListSection>
            </SheetScrollView>
          </Sheet>
        ) : null}
        {previewTemplate !== null ? (
          <TemplatePreviewSheet
            template={previewTemplate.template}
            personal={previewTemplate.personal}
            category={previewTemplate.category}
            onClose={closePreview}
            onUse={applyPreviewTemplate}
          />
        ) : null}
      </ScreenScrollView>
    </SettingsScreen>
  );
}
