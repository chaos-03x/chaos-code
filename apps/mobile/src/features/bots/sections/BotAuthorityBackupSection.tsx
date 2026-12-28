import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { Chip } from "../../../components/ui/Chip";
import * as Dialog from "../../../components/ui/Dialog";
import { Notice } from "../../../components/ui/Notice";
import { useReportBotDraftDirty } from "../botDraftGuard";
import {
  buildBotPersonalTemplateSavePayload,
  type BotCustomTemplateSaveDraftInput,
} from "../botLogic";
import type { BotCallResult, BotCustomTemplateView, BotRecordView } from "../useMobileBots";
import { BotCard, errorMessage } from "./botSectionPrimitives";

const TEMPLATE_CATEGORIES = [
  "personal",
  "ops",
  "coding",
  "releases",
  "support",
  "planning",
] as const;

function templateCategoryLabel(
  category: string | null | undefined,
  gt: ReturnType<typeof useGT>,
): string {
  switch (category) {
    case "ops":
      return gt`Ops`;
    case "coding":
      return gt`Coding`;
    case "releases":
      return gt`Releases`;
    case "support":
      return gt`Support`;
    case "planning":
      return gt`Planning`;
    case "personal":
      return gt`Personal`;
    default:
      return gt`Personal`;
  }
}

export function PersonalTemplatesCard(props: {
  readonly bot: BotRecordView | null;
  readonly templates: ReadonlyArray<BotCustomTemplateView>;
  readonly loading?: boolean | undefined;
  readonly error?: string | null | undefined;
  readonly soul?: string | null | undefined;
  readonly memory?: string | null | undefined;
  readonly memoryLoading?: boolean | undefined;
  readonly onSave?:
    | ((input: BotCustomTemplateSaveDraftInput) => Promise<BotCallResult<unknown> | null>)
    | undefined;
  readonly onDelete?: ((templateId: string) => Promise<BotCallResult<unknown> | null>) | undefined;
  readonly onRefresh?: (() => void) | undefined;
  readonly onDraftDirtyChange?: ((dirty: boolean) => void) | undefined;
}) {
  const gt = useGT();
  const [templateName, setTemplateName] = useState("");
  const [templateDescription, setTemplateDescription] = useState("");
  const [templateCategory, setTemplateCategory] = useState("personal");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useReportBotDraftDirty(
    templateName.trim().length > 0 || templateDescription.trim().length > 0,
    props.onDraftDirtyChange,
  );

  const saveTemplate = async () => {
    if (props.onSave === undefined) return;
    const payload = buildBotPersonalTemplateSavePayload({
      name: templateName,
      description: templateDescription,
      category: templateCategory,
      mascot: props.bot?.mascot ?? null,
      soul: props.soul,
      memory: props.memory,
    });
    if (!payload.ok) {
      setError(payload.message);
      return;
    }
    setBusy("save");
    setError(null);
    setNotice(null);
    const result = await props.onSave(payload.value);
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setTemplateName("");
    setTemplateDescription("");
    setNotice(gt`Saved the personal template.`);
  };

  const deleteTemplate = async (templateId: string) => {
    if (props.onDelete === undefined) return;
    setBusy(`delete:${templateId}`);
    setError(null);
    setNotice(null);
    const result = await props.onDelete(templateId);
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setNotice(gt`Deleted the personal template.`);
  };

  const confirmDeleteTemplate = (template: BotCustomTemplateView) => {
    if (props.onDelete === undefined) return;
    Dialog.confirm({
      title: gt`Delete template ${{ name: template.name }}?`,
      message: gt`This removes the saved personal template from this server.`,
      confirmText: gt`Delete`,
      destructive: true,
      onConfirm: () => {
        void deleteTemplate(template.templateId);
      },
    });
  };

  return (
    <BotCard
      title={gt`Personal templates`}
      subtitle={gt`Save this bot's duties and memory for new bots to reuse`}
    >
      {props.error ? <Notice tone="danger" message={props.error} /> : null}
      <Text className="text-xs text-foreground-muted">
        {props.bot === null
          ? gt`Open a saved bot before saving a template.`
          : gt`Templates stay portable: chats, credentials and machine config never enter them.`}
      </Text>
      <AppTextInput
        accessibilityLabel={gt`Template name`}
        placeholder={gt`Template name`}
        value={templateName}
        onChangeText={(value) => {
          setTemplateName(value);
          setError(null);
        }}
      />
      <AppTextInput
        accessibilityLabel={gt`Template description`}
        placeholder={gt`One-line description`}
        value={templateDescription}
        onChangeText={setTemplateDescription}
      />
      <View className="gap-1">
        <Text className="text-xs font-t3-medium text-foreground-muted">{gt`Category`}</Text>
        <View className="flex-row flex-wrap gap-2">
          {TEMPLATE_CATEGORIES.map((category) => {
            const label = templateCategoryLabel(category, gt);
            return (
              <Chip
                key={category}
                size="small"
                label={label}
                accessibilityLabel={gt`Category ${{ category: label }}`}
                selected={templateCategory === category}
                disabled={busy !== null}
                onPress={() => setTemplateCategory(category)}
              />
            );
          })}
        </View>
      </View>
      <View className="flex-row flex-wrap gap-2">
        <Button
          label={gt`Save template`}
          accessibilityLabel={gt`Save personal template`}
          icon="plus"
          tone="primary"
          loading={busy === "save"}
          disabled={
            busy !== null ||
            props.memoryLoading === true ||
            templateName.trim().length === 0 ||
            props.onSave === undefined
          }
          onPress={() => void saveTemplate()}
        />
        {props.onRefresh === undefined ? null : (
          <Button
            label={gt`Refresh templates`}
            accessibilityLabel={gt`Refresh personal templates`}
            tone="secondary"
            disabled={busy !== null}
            onPress={props.onRefresh}
          />
        )}
      </View>
      {props.loading === true && props.templates.length === 0 ? (
        <Text className="text-sm text-foreground-muted">{gt`Loading personal templates…`}</Text>
      ) : props.templates.length === 0 ? (
        <Text className="text-sm text-foreground-muted">
          {gt`No personal templates yet. Save one above and it appears in New bot under Personal.`}
        </Text>
      ) : (
        <View className="gap-2">
          {props.templates.map((template) => {
            const category = templateCategoryLabel(template.category, gt);
            return (
              <View
                key={template.templateId}
                className="min-h-11 flex-row items-center gap-2 rounded-xl border border-border-subtle p-3"
              >
                <View className="min-w-0 flex-1">
                  <Text numberOfLines={1} className="font-t3-medium text-foreground">
                    {template.name}
                  </Text>
                  <Text numberOfLines={2} className="text-xs text-foreground-muted">
                    {template.description?.trim() || category}
                  </Text>
                </View>
                {props.onDelete === undefined ? null : (
                  <Button
                    label={gt`Delete`}
                    accessibilityLabel={gt`Delete template ${{ name: template.name }}`}
                    tone="danger"
                    loading={busy === `delete:${template.templateId}`}
                    disabled={busy !== null}
                    onPress={() => confirmDeleteTemplate(template)}
                  />
                )}
              </View>
            );
          })}
        </View>
      )}
      {error !== null ? <Notice tone="danger" message={error} /> : null}
      {notice !== null ? <Notice message={notice} onDismiss={() => setNotice(null)} /> : null}
    </BotCard>
  );
}
