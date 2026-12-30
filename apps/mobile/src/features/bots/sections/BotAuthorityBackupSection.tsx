import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../../components/ui/ListChoiceRow";
import { ListInputRow } from "../../../components/ui/ListInputRow";
import { ListRow } from "../../../components/ui/ListRow";
import { ListRowLayout } from "../../../components/ui/ListRowLayout";
import { ListSection } from "../../../components/ui/ListSection";
import { Sheet } from "../../../components/ui/Sheet";
import { SheetScrollView } from "../../../components/ui/SheetScrollView";
import * as Dialog from "../../../components/ui/Dialog";
import { Menu } from "../../../components/ui/Menu";
import type { MenuAction } from "@react-native-menu/menu";
import { useReportBotDraftDirty } from "../botDraftGuard";
import {
  buildBotPersonalTemplateSavePayload,
  type BotCustomTemplateSaveDraftInput,
} from "../botLogic";
import type { BotCallResult, BotCustomTemplateView, BotRecordView } from "../useMobileBots";
import { BotNotice, errorMessage } from "./botSectionPrimitives";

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
  const [categoryOpen, setCategoryOpen] = useState(false);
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
    <View className="gap-4">
      {props.error ? <BotNotice tone="danger" message={props.error} /> : null}
      {error !== null ? <BotNotice tone="danger" message={error} /> : null}
      {notice !== null ? <BotNotice message={notice} onDismiss={() => setNotice(null)} /> : null}
      <ListSection
        title={gt`New personal template`}
        separated
        footer={
          props.bot === null
            ? gt`Open a saved bot before saving a template.`
            : gt`Only configuration is saved: chats, credentials and machine settings never enter a template.`
        }
      >
        <ListInputRow
          label={gt`Name`}
          accessibilityLabel={gt`Template name`}
          placeholder={gt`Template name`}
          value={templateName}
          onChangeText={(value) => {
            setTemplateName(value);
            setError(null);
          }}
        />
        <ListInputRow
          label={gt`Line`}
          accessibilityLabel={gt`Template description`}
          placeholder={gt`One-line description`}
          value={templateDescription}
          onChangeText={setTemplateDescription}
        />
        <ListRow
          label={gt`Category`}
          detail={templateCategoryLabel(templateCategory, gt)}
          disabled={busy !== null}
          onPress={() => setCategoryOpen(true)}
        />
        <ListActionRow
          icon="checkmark"
          label={gt`Save template`}
          loading={busy === "save"}
          disabled={
            busy !== null ||
            props.memoryLoading === true ||
            templateName.trim().length === 0 ||
            props.onSave === undefined
          }
          onPress={() => void saveTemplate()}
        />
      </ListSection>

      <ListSection title={gt`Saved templates`} separated>
        {props.loading === true && props.templates.length === 0 ? (
          <Text className="px-4 py-3 text-sm text-foreground-muted">
            {gt`Loading personal templates…`}
          </Text>
        ) : props.templates.length === 0 ? (
          <Text className="px-4 py-3 text-sm text-foreground-muted">
            {gt`No personal templates yet. Save one above and it appears in New bot under Personal.`}
          </Text>
        ) : (
          props.templates.map((template) => {
            const category = templateCategoryLabel(template.category, gt);
            const actions: MenuAction[] = [
              {
                id: "delete",
                title: gt`Delete`,
                attributes: { destructive: true, disabled: busy !== null },
              },
            ];
            return (
              <View
                key={template.templateId}
                className="flex-row items-center bg-grouped-card pr-1"
              >
                <View className="min-w-0 flex-1">
                  <ListRowLayout
                    icon="archivebox"
                    label={template.name}
                    description={template.description?.trim() || category}
                  />
                </View>
                {props.onDelete === undefined ? null : (
                  <Menu
                    actions={actions}
                    onPressAction={({ nativeEvent }) => {
                      if (nativeEvent.event === "delete") confirmDeleteTemplate(template);
                    }}
                  >
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={gt`Actions for ${{ name: template.name }}`}
                      className="min-h-11 min-w-11 items-center justify-center active:opacity-70"
                    >
                      <SymbolView
                        name="ellipsis"
                        size={18}
                        tintColorClassName="accent-icon-muted"
                        type="monochrome"
                      />
                    </Pressable>
                  </Menu>
                )}
              </View>
            );
          })
        )}
      </ListSection>

      {categoryOpen ? (
        <Sheet title={gt`Template category`} onClose={() => setCategoryOpen(false)}>
          <SheetScrollView
            accessibilityViewIsModal
            contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, gap: 16 }}
          >
            <ListSection title={gt`Template category`} separated>
              {TEMPLATE_CATEGORIES.map((category) => (
                <ListChoiceRow
                  key={category}
                  label={templateCategoryLabel(category, gt)}
                  selected={templateCategory === category}
                  disabled={busy !== null}
                  onPress={() => {
                    setTemplateCategory(category);
                    setCategoryOpen(false);
                  }}
                />
              ))}
            </ListSection>
          </SheetScrollView>
        </Sheet>
      ) : null}
    </View>
  );
}
