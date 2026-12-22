import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { filterTemplatesByCategoryAndQuery } from "@t3tools/client-runtime/bots";
import type { BotTemplateSummary } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { EmptyState } from "../../components/ui/EmptyState";
import { Notice } from "../../components/ui/Notice";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { useWorkspaceEnvironments } from "../../state/workspace";
import {
  BOT_TEMPLATE_CATEGORIES,
  botChatThreadState,
  deviceTimeZone,
  normalizeBotCreateRouteParams,
  resolveBotEnvironmentId,
  type BotTemplateCategoryFilter,
} from "./botLogic";
import { useBotTemplates, useMobileBots } from "./useMobileBots";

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
          ? "flex-row gap-3 rounded-2xl border-2 border-primary bg-subtle p-3 active:opacity-80"
          : "flex-row gap-3 rounded-2xl border border-border bg-card p-3 active:opacity-80"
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
    <View className="gap-2">
      <TemplateOption
        selected={blankSelected}
        title={gt`Blank bot`}
        line={gt`Start with a name and a goal; add templates later.`}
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
    </View>
  );
}

export type BotCreateScreenParams = { readonly environmentId?: string };

export function BotCreateScreen({ route }: StaticScreenProps<BotCreateScreenParams | undefined>) {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const params = normalizeBotCreateRouteParams(route.params);
  const environments = useWorkspaceEnvironments();
  const environmentId = resolveBotEnvironmentId({
    selectedEnvironmentId: params.environmentId,
    environments,
  });
  const { createBot } = useMobileBots(environmentId);
  const {
    templates,
    loading: templatesLoading,
    error: templatesError,
    disabled: templatesDisabled,
    refresh: refreshTemplates,
  } = useBotTemplates(environmentId);

  const [name, setName] = useState("");
  const [goal, setGoal] = useState("");
  const [timeZone, setTimeZone] = useState(() => deviceTimeZone());
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [category, setCategory] = useState<BotTemplateCategoryFilter>("all");
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const visibleTemplates = filterTemplatesByCategoryAndQuery(templates, category, query);

  const handleCreate = async () => {
    if (environmentId === null) {
      setError(gt`Connect an environment before creating a bot.`);
      return;
    }
    setCreating(true);
    setError(null);
    const result = await createBot({
      name: name.trim().length === 0 ? null : name,
      templateId,
      goal,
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

        <View className="gap-2 rounded-[18px] border border-border bg-card p-4">
          <Text className="text-sm font-t3-bold text-foreground">{gt`Basics`}</Text>
          <Text className="text-xs text-foreground-muted">{gt`Name`}</Text>
          <AppTextInput
            accessibilityLabel={gt`Bot name`}
            placeholder={gt`New bot`}
            value={name}
            onChangeText={setName}
            maxLength={64}
          />
          <Text className="text-xs text-foreground-muted">{gt`Goal`}</Text>
          <AppTextInput
            accessibilityLabel={gt`Bot goal`}
            placeholder={gt`What should this bot look after?`}
            value={goal}
            onChangeText={setGoal}
            multiline
            textAlignVertical="top"
            className="min-h-20"
          />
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
            {gt`Goal and time zone are saved when the bot is created.`}
          </Text>
        </View>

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
            onSelect={setTemplateId}
          />
          {!templatesLoading && visibleTemplates.length === 0 ? (
            <Text className="px-1 text-sm text-foreground-muted">
              {gt`No templates match this search.`}
            </Text>
          ) : null}
        </View>

        <Button
          label={creating ? gt`Creating bot…` : gt`Create bot`}
          tone="primary"
          fullWidth
          loading={creating}
          disabled={creating || templatesDisabled}
          onPress={() => {
            void handleCreate();
          }}
        />
      </ScrollView>
    </SettingsScreen>
  );
}
