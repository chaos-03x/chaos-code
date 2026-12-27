import type { MenuAction } from "@react-native-menu/menu";
import {
  StackActions,
  useIsFocused,
  useNavigation,
  type StaticScreenProps,
} from "@react-navigation/native";
import {
  BOT_MASCOT_GLAZES,
  BOT_MASCOT_MATERIALS,
  BOT_MASCOT_SHAPES,
  defaultBotMascotAppearance,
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
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { AppState, Pressable, ScrollView, View } from "react-native";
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
import { useProjects, useEnvironmentServerConfig } from "../../state/entities";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import {
  BOT_TEMPLATE_CATEGORIES,
  botChatThreadState,
  botCreateDisabled,
  botCustomTemplateSummary,
  botMachineLabel,
  botTemplatePrefill,
  deviceTimeZone,
  normalizeBotCreateRouteParams,
  resolveBotEnvironmentId,
  type BotTemplateCategoryFilter,
} from "./botLogic";
import { BotMascot } from "./BotMascot";
import { ChaosBrandMascot } from "./ChaosBrandMascot";
import { useBotTemplates, useMobileBots } from "./useMobileBots";

const MODEL_DEFAULT_ACTION = "model:default";
const PROJECT_NONE_ACTION = "project:none";

function useFocusAndForeground(): boolean {
  const focused = useIsFocused();
  const [foreground, setForeground] = useState(() => AppState.currentState === "active");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pauses bot polling while the app is backgrounded
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      setForeground(state === "active");
    });
    return () => subscription.remove();
  }, []);
  return focused && foreground;
}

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

function mascotShapeLabel(shape: BotMascotShapeId, gt: ReturnType<typeof useGT>): string {
  switch (shape) {
    case "cube":
      return gt`Mochi Cube`;
    case "dumpling":
      return gt`Dumpling Dome`;
    case "cloud":
      return gt`Cloud Pebble`;
    case "drop":
      return gt`Pudgy Drop`;
    case "onigiri":
      return gt`Chubby Onigiri`;
    case "bear":
      return gt`Bear-Ear Pebble`;
  }
}

function mascotGlazeLabel(glaze: BotMascotGlazeId, gt: ReturnType<typeof useGT>): string {
  switch (glaze) {
    case "ivory":
      return gt`Warm Ivory`;
    case "celadon":
      return gt`Mint Celadon`;
    case "apricot":
      return gt`Butter Apricot`;
    case "sky":
      return gt`Sky Celadon`;
    case "lavender":
      return gt`Soft Lavender`;
    case "peach":
      return gt`Peach Blush`;
    case "tangerine":
      return gt`Tangerine Glaze`;
    case "obsidian":
      return gt`Matte Obsidian`;
  }
}

function mascotMaterialLabel(material: BotMascotMaterial, gt: ReturnType<typeof useGT>): string {
  switch (material) {
    case "ceramic":
      return gt`Ceramic`;
    case "plush":
      return gt`Plush`;
  }
}

function TemplateOption(props: {
  readonly selected: boolean;
  readonly title: string;
  readonly line: string;
  readonly meta: string;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={props.title}
      accessibilityState={{ selected: props.selected }}
      onPress={props.onPress}
      className={
        props.selected
          ? "w-64 flex-row gap-3 rounded-2xl border border-primary bg-subtle p-3 active:opacity-80"
          : "w-64 flex-row gap-3 rounded-2xl border border-border bg-card p-3 active:opacity-80"
      }
    >
      <View className="pt-0.5">
        <SymbolView
          name={props.selected ? "checkmark.circle.fill" : "circle"}
          size={18}
          tintColorClassName={props.selected ? "accent-primary" : "accent-icon-muted"}
        />
      </View>
      <View className="min-w-0 flex-1 gap-1">
        <Text className="font-t3-medium text-foreground">{props.title}</Text>
        {props.line.length > 0 ? (
          <Text className="text-sm leading-snug text-foreground-muted">{props.line}</Text>
        ) : null}
        <Text className="text-xs text-foreground-muted">{props.meta}</Text>
      </View>
    </Pressable>
  );
}

function TemplateList(props: {
  readonly templates: ReadonlyArray<BotTemplateSummary>;
  readonly selectedTemplateId: string | null;
  readonly onSelect: (templateId: string | null) => void;
}) {
  const gt = useGT();
  const blankSelected = props.selectedTemplateId === null;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={{ gap: 8, paddingVertical: 2 }}
    >
      <TemplateOption
        selected={blankSelected}
        title={gt`Blank bot`}
        line={gt`Start with just a name and purpose, without preset skills or schedules.`}
        meta={gt`No skills or schedules`}
        onPress={() => props.onSelect(null)}
      />
      {props.templates.map((template) => (
        <TemplateOption
          key={template.id}
          selected={props.selectedTemplateId === template.id}
          title={template.name}
          line={template.line}
          meta={
            template.scheduleCount > 0
              ? gt`${{ skills: String(template.skills.length) }} skills · ${{ schedules: String(template.scheduleCount) }} paused schedules`
              : gt`${{ skills: String(template.skills.length) }} skills`
          }
          onPress={() => props.onSelect(template.id)}
        />
      ))}
    </ScrollView>
  );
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
  const allProjects = useProjects();
  const environmentId = resolveBotEnvironmentId({
    selectedEnvironmentId: params.environmentId,
    environments,
  });
  const serverConfig = useEnvironmentServerConfig(environmentId);
  const projects = allProjects.filter(
    (project) => project.environmentId === environmentId && project.archivedAt == null,
  );
  const active = useFocusAndForeground();
  const { createBot } = useMobileBots(environmentId, active);
  const {
    templates,
    customTemplates,
    loading: templatesLoading,
    error: templatesError,
    disabled: templatesDisabled,
    refresh: refreshTemplates,
  } = useBotTemplates(environmentId);

  const [mascot, setMascot] = useState<string | null>(null);
  const [mascotTouched, setMascotTouched] = useState(false);
  const [pressedShape, setPressedShape] = useState<BotMascotShapeId | null>(null);
  const [appearance, setAppearance] = useState<BotMascotAppearance>(() =>
    defaultBotMascotAppearance("new-bot"),
  );
  const [name, setName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  const [purpose, setPurpose] = useState("");
  const [purposeTouched, setPurposeTouched] = useState(false);
  const [modelSelection, setModelSelection] = useState<ModelSelection | null>(null);
  const [defaultMachine, setDefaultMachine] = useState<string | null>(null);
  const [projectId, setProjectId] = useState<ProjectId | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [timeZone, setTimeZone] = useState(() => deviceTimeZone());
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [category, setCategory] = useState<BotTemplateCategoryFilter>("all");
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const customSummaries = (customTemplates ?? []).map(botCustomTemplateSummary);
  const allTemplates: ReadonlyArray<BotTemplateSummary> = [
    ...(templates ?? []),
    ...customSummaries,
  ];
  const visibleTemplates =
    category === "personal"
      ? [
          ...filterTemplatesByCategoryAndQuery(templates ?? [], "personal", query),
          ...filterTemplatesByCategoryAndQuery(customSummaries, "all", query),
        ]
      : filterTemplatesByCategoryAndQuery(allTemplates, category, query);
  const modelConfig =
    serverConfig !== null && Array.isArray(serverConfig.providers) ? serverConfig : null;
  const modelOptions = buildModelOptions(modelConfig, null, undefined, projectId);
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
  const effectiveMachine =
    defaultMachine ?? (environmentId === null ? null : String(environmentId));
  const machineActions: MenuAction[] = environments
    .filter((environment) => environment.isEnabled !== false)
    .map((environment) => ({
      id: String(environment.environmentId),
      title: environment.environmentLabel,
      state: String(environment.environmentId) === effectiveMachine ? ("on" as const) : undefined,
    }));
  const machineLabel = botMachineLabel(environments, effectiveMachine, gt`Unknown machine`);
  const projectActions: MenuAction[] = [
    {
      id: PROJECT_NONE_ACTION,
      title: gt`No project`,
      state: projectId === null ? ("on" as const) : undefined,
    },
    ...projects.map((project) => ({
      id: String(project.id),
      title: project.title,
      state: project.id === projectId ? ("on" as const) : undefined,
    })),
  ];
  const selectedProject = projects.find((project) => project.id === projectId) ?? null;
  const createBlocked = botCreateDisabled({ name, templateId, creating, templatesDisabled });
  const previewState = name.trim().length > 0 ? "greeting" : "idle";

  const applyMascotAppearance = (next: BotMascotAppearance) => {
    const normalized: BotMascotAppearance = {
      kind: next.kind,
      shape: next.shape,
      glaze: next.glaze,
    };
    setAppearance(normalized);
    setMascot(serializeBotMascot(normalized));
    setMascotTouched(true);
  };

  const chooseMaterial = (kind: BotMascotMaterial) => {
    applyMascotAppearance({ ...appearance, kind });
  };

  const chooseShape = (shape: BotMascotShapeId) => {
    applyMascotAppearance({ ...appearance, shape });
  };

  const chooseGlaze = (glaze: BotMascotGlazeId) => {
    applyMascotAppearance({ ...appearance, glaze });
  };

  const selectTemplate = (nextTemplateId: string | null) => {
    setTemplateId(nextTemplateId);
    const nextTemplate =
      nextTemplateId === null
        ? null
        : (allTemplates.find((candidate) => candidate.id === nextTemplateId) ?? null);
    const prefill = botTemplatePrefill(nextTemplate, {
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

  const selectModelAction = (actionId: string) => {
    if (actionId === MODEL_DEFAULT_ACTION) {
      setModelSelection(null);
      return;
    }
    const option = modelOptions.find((candidate) => `model:${candidate.key}` === actionId);
    if (option !== undefined) setModelSelection(option.selection);
  };

  const selectProjectAction = (actionId: string) => {
    if (actionId === PROJECT_NONE_ACTION) {
      setProjectId(null);
      return;
    }
    const project = projects.find((candidate) => String(candidate.id) === actionId);
    if (project !== undefined) setProjectId(project.id);
  };

  const handleCreate = async () => {
    if (environmentId === null) {
      setError(gt`Connect an environment before creating a bot.`);
      return;
    }
    if (createBlocked) return;
    setCreating(true);
    setError(null);
    const result = await createBot({
      name: name.trim().length === 0 ? null : name,
      templateId,
      mascot: mascotTouched || mascot === null ? serializeBotMascot(appearance) : mascot,
      purpose,
      modelSelection,
      defaultMachine: effectiveMachine,
      projectIds: projectId === null ? [] : [String(projectId)],
      timeZone,
    });
    if (!result.ok) {
      setCreating(false);
      setError(result.error.message);
      return;
    }
    const created = result.value.bot;
    const target = botChatThreadState(result.value.homeChat).target;
    setCreating(false);
    // The bot's native thread is already bound, so the user lands in T3's own chat screen.
    navigation.dispatch(
      target === null
        ? StackActions.replace("BotHome", {
            botId: String(created.botId),
            environmentId: String(environmentId),
          })
        : StackActions.replace("Thread", {
            environmentId: String(target.environmentId),
            threadId: String(target.threadId),
          }),
    );
  };

  if (environmentId === null) {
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

  return (
    <SettingsScreen
      title={gt`New bot`}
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
        {error !== null ? <Notice tone="danger" message={error} /> : null}
        {templatesDisabled ? (
          <Notice message={gt`Bots are disabled on this server. Creating a bot is unavailable.`} />
        ) : null}

        <View className="gap-2">
          <Text className="px-1 text-sm font-t3-bold text-foreground">{gt`Template`}</Text>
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
          {templatesLoading && templates.length === 0 ? (
            <View className="items-center py-6">
              <AppActivityIndicator colorClassName="accent-icon-muted" />
            </View>
          ) : templatesError !== null && !templatesDisabled ? (
            <Notice tone="danger" message={templatesError} />
          ) : null}
          <TemplateList
            templates={visibleTemplates}
            selectedTemplateId={templateId}
            onSelect={selectTemplate}
          />
          {!templatesLoading && visibleTemplates.length === 0 ? (
            <Text className="px-1 text-sm text-foreground-muted">
              {gt`No templates match this search.`}
            </Text>
          ) : null}
        </View>

        <View className="gap-3 rounded-[18px] border border-border bg-card p-4">
          <View className="flex-row items-center gap-3">
            <View className="size-[76px] items-center justify-center rounded-2xl bg-subtle">
              <BotMascot
                appearance={appearance}
                state={previewState}
                allowBlush={previewState === "greeting"}
                size={68}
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
          <View className="gap-2">
            <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
              {gt`Mascot material`}
            </Text>
            <Text className="text-xs text-foreground-muted">
              {gt`Pick a material, silhouette and glaze.`}
            </Text>
            <View className="flex-row gap-2">
              {BOT_MASCOT_MATERIALS.map((material) => {
                const selected = appearance.kind === material;
                const label = mascotMaterialLabel(material, gt);
                return (
                  <Pressable
                    key={material}
                    accessibilityRole="radio"
                    accessibilityLabel={label}
                    accessibilityState={{ selected }}
                    onPress={() => chooseMaterial(material)}
                    className={cn(
                      "min-h-11 min-w-11 flex-1 items-center justify-center rounded-xl border px-3 py-2 active:opacity-75",
                      selected ? "border-primary bg-subtle" : "border-border-subtle bg-card",
                    )}
                  >
                    <Text
                      className={cn(
                        "text-sm font-t3-medium",
                        selected ? "text-foreground" : "text-foreground-muted",
                      )}
                    >
                      {label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <View className="flex-row flex-wrap gap-2">
              {BOT_MASCOT_SHAPES.map((shape) => {
                const selected = appearance.shape === shape.id;
                const label = mascotShapeLabel(shape.id, gt);
                return (
                  <Pressable
                    key={shape.id}
                    accessibilityRole="radio"
                    accessibilityLabel={label}
                    accessibilityState={{ selected }}
                    onPress={() => chooseShape(shape.id)}
                    onPressIn={() => setPressedShape(shape.id)}
                    onPressOut={() =>
                      setPressedShape((current) => (current === shape.id ? null : current))
                    }
                    className={cn(
                      "min-h-11 min-w-11 flex-1 basis-[30%] items-center justify-center gap-0.5 rounded-xl border px-1 py-1.5 active:opacity-75",
                      selected ? "border-primary bg-subtle" : "border-border-subtle bg-card",
                    )}
                  >
                    <BotMascot
                      appearance={{ ...appearance, shape: shape.id }}
                      state="idle"
                      pressed={pressedShape === shape.id}
                      size={30}
                      badge={false}
                    />
                    <Text
                      numberOfLines={1}
                      className={cn(
                        "text-[10px] font-t3-medium",
                        selected ? "text-foreground" : "text-foreground-muted",
                      )}
                    >
                      {label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <View className="flex-row flex-wrap gap-2">
              {BOT_MASCOT_GLAZES.map((glaze) => {
                const selected = appearance.glaze === glaze.id;
                const label = mascotGlazeLabel(glaze.id, gt);
                return (
                  <Pressable
                    key={glaze.id}
                    accessibilityRole="radio"
                    accessibilityLabel={label}
                    accessibilityState={{ selected }}
                    onPress={() => chooseGlaze(glaze.id)}
                    className={cn(
                      "min-h-11 min-w-11 flex-1 basis-[22%] flex-row items-center justify-center gap-1.5 rounded-xl border px-1.5 py-1.5 active:opacity-75",
                      selected ? "border-primary bg-subtle" : "border-border-subtle bg-card",
                    )}
                  >
                    <View
                      className="size-3.5 rounded-full border border-border-subtle"
                      style={{ backgroundColor: glaze.hex }}
                    />
                    <Text
                      numberOfLines={1}
                      className={cn(
                        "min-w-0 flex-1 text-[10px] font-t3-medium",
                        selected ? "text-foreground" : "text-foreground-muted",
                      )}
                    >
                      {label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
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
            <PickerRow
              label={gt`Run on`}
              value={machineLabel}
              actions={machineActions}
              onSelect={(actionId) => setDefaultMachine(actionId)}
            />
            <PickerRow
              label={gt`Project`}
              value={selectedProject?.title ?? gt`No project`}
              actions={projectActions}
              onSelect={selectProjectAction}
            />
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
            <View className="gap-1.5 border-t border-border-subtle px-4 pb-4 pt-3">
              <Text className="text-xs text-foreground-muted">{gt`Time zone`}</Text>
              <AppTextInput
                accessibilityLabel={gt`Bot time zone`}
                placeholder="UTC"
                autoCapitalize="none"
                autoCorrect={false}
                value={timeZone}
                onChangeText={setTimeZone}
              />
              <Text className="text-xs text-foreground-muted">
                {gt`Detected from this device. Change it only if this bot should follow another time zone.`}
              </Text>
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
      </ScrollView>
    </SettingsScreen>
  );
}
