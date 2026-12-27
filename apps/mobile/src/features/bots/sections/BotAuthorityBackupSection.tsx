import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { Button } from "../../../components/ui/Button";
import { Chip } from "../../../components/ui/Chip";
import * as Dialog from "../../../components/ui/Dialog";
import { Notice } from "../../../components/ui/Notice";
import { useReportBotDraftDirty } from "../botDraftGuard";
import {
  botBackupSummary,
  botBackupVerificationSummary,
  botImportApplyReady,
  botImportApplySummary,
  buildBotPersonalTemplateSavePayload,
  type BotCustomTemplateSaveDraftInput,
} from "../botLogic";
import type {
  BotCallResult,
  BotCustomTemplateView,
  BotRecordView,
  MobileBotHomeReturn,
} from "../useMobileBots";
import { BotCard, errorMessage } from "./botSectionPrimitives";

export function BackupAndImportCard(props: {
  readonly manifest: MobileBotHomeReturn["backupManifest"];
  readonly verification: MobileBotHomeReturn["backupVerification"];
  readonly plan: MobileBotHomeReturn["importPlan"];
  readonly applyResult: MobileBotHomeReturn["importApplyResult"];
  readonly onCreate: MobileBotHomeReturn["createBackup"];
  readonly onVerify: MobileBotHomeReturn["verifyBackup"];
  readonly onPlan: MobileBotHomeReturn["planImport"];
  readonly onApply: MobileBotHomeReturn["applyImport"];
  readonly onDraftDirtyChange?: ((dirty: boolean) => void) | undefined;
}) {
  const gt = useGT();
  const [outputDir, setOutputDir] = useState("");
  const [verifyDir, setVerifyDir] = useState("");
  const [sourceDir, setSourceDir] = useState("");
  const [deselectedIds, setDeselectedIds] = useState<ReadonlyArray<string>>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const planItems = props.plan?.items ?? [];
  const selectedIds = planItems
    .filter((item) => !deselectedIds.includes(item.id))
    .map((item) => item.id);
  const dirty =
    outputDir.trim().length > 0 || verifyDir.trim().length > 0 || sourceDir.trim().length > 0;

  useReportBotDraftDirty(dirty, props.onDraftDirtyChange);

  const toggleImportItem = (itemId: string) => {
    setDeselectedIds((current) =>
      current.includes(itemId) ? current.filter((id) => id !== itemId) : [...current, itemId],
    );
  };

  const create = async () => {
    setBusy("create");
    setError(null);
    setNotice(null);
    const result = await props.onCreate(outputDir);
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    const summary = botBackupSummary(result.value);
    setNotice(
      gt`Wrote backup ${{ digest: summary.manifestDigest.slice(0, 12) }} · ${{ blobs: summary.blobCount }} blobs · ${{ bytes: summary.totalBytes }} bytes.`,
    );
  };

  const verify = async () => {
    setBusy("verify");
    setError(null);
    setNotice(null);
    const result = await props.onVerify(verifyDir);
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    const summary = botBackupVerificationSummary(result.value);
    setNotice(
      gt`Verified ${{ digest: summary.manifestDigest.slice(0, 12) }} · ${{ blobs: summary.blobCount }} blobs · schema v${{ schema: summary.schemaVersion }}.`,
    );
  };

  const planImport = async () => {
    setBusy("plan");
    setError(null);
    setNotice(null);
    const result = await props.onPlan({ sourceDir });
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setNotice(gt`Read the import plan; nothing was written.`);
  };

  const applyImport = () => {
    if (!botImportApplyReady(props.plan, sourceDir)) return;
    if (selectedIds.length === 0) return;
    const planSourceDir = props.plan?.sourceDir ?? "";
    const count = selectedIds.length;
    Dialog.confirm({
      title: gt`Apply this import?`,
      message: gt`This writes the selected ${{ count: String(count) }} items from ${{ source: planSourceDir }} into this bot.`,
      confirmText: gt`Import`,
      onConfirm: () => {
        void (async () => {
          setBusy("apply");
          setError(null);
          setNotice(null);
          const result = await props.onApply({
            sourceDir: sourceDir.trim(),
            selectedIds,
          });
          setBusy(null);
          if (result === null) return;
          if (!result.ok) {
            setError(errorMessage(result));
            return;
          }
          const summary = botImportApplySummary(result.value);
          setNotice(
            gt`Imported ${{ imported: summary.appliedCount }} · updated ${{ updated: summary.updatedCount }} · skipped ${{ skipped: summary.skippedCount }}.`,
          );
        })();
      },
    });
  };

  return (
    <BotCard
      title={gt`Backup & import`}
      subtitle={gt`Write and verify a backup, then preview an import before applying it`}
    >
      <View className="gap-2 rounded-xl bg-subtle p-3">
        <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
          {gt`Create backup`}
        </Text>
        <AppTextInput
          accessibilityLabel={gt`Backup output directory`}
          placeholder={gt`Output directory`}
          autoCapitalize="none"
          autoCorrect={false}
          value={outputDir}
          onChangeText={setOutputDir}
        />
        <Button
          label={gt`Create backup`}
          loading={busy === "create"}
          disabled={busy !== null || outputDir.trim().length === 0}
          onPress={() => void create()}
        />
        {props.manifest === null ? null : (
          <Text selectable className="text-xs text-foreground-muted">
            {gt`Manifest ${{ digest: props.manifest.manifestDigest.slice(0, 12) }} · ${{ blobs: props.manifest.blobs.length }} blobs · ${{ bytes: props.manifest.db.bytes }} db bytes`}
          </Text>
        )}
      </View>
      <View className="gap-2 rounded-xl bg-subtle p-3">
        <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
          {gt`Verify backup`}
        </Text>
        <AppTextInput
          accessibilityLabel={gt`Backup directory to verify`}
          placeholder={gt`Backup directory`}
          autoCapitalize="none"
          autoCorrect={false}
          value={verifyDir}
          onChangeText={setVerifyDir}
        />
        <Button
          label={gt`Verify backup`}
          tone="secondary"
          loading={busy === "verify"}
          disabled={busy !== null || verifyDir.trim().length === 0}
          onPress={() => void verify()}
        />
        {props.verification === null ? null : (
          <Text selectable className="text-xs text-foreground-muted">
            {gt`Verified · ${{ digest: props.verification.manifest.manifestDigest.slice(0, 12) }} · ${{ files: props.verification.manifest.blobs.length + 1 }} files · schema v${{ schema: props.verification.manifest.db.schemaVersion }}`}
          </Text>
        )}
      </View>
      <View className="gap-2 rounded-xl bg-subtle p-3">
        <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
          {gt`Import plan`}
        </Text>
        <AppTextInput
          accessibilityLabel={gt`Bot directory to import`}
          placeholder={gt`Source bot directory`}
          autoCapitalize="none"
          autoCorrect={false}
          value={sourceDir}
          onChangeText={setSourceDir}
        />
        <View className="flex-row flex-wrap gap-2">
          <Button
            label={gt`Preview import plan`}
            tone="secondary"
            loading={busy === "plan"}
            disabled={busy !== null || sourceDir.trim().length === 0}
            onPress={() => void planImport()}
          />
          {props.plan === null ? null : (
            <Button
              label={gt`Apply import`}
              loading={busy === "apply"}
              disabled={
                busy !== null ||
                !botImportApplyReady(props.plan, sourceDir) ||
                selectedIds.length === 0
              }
              onPress={() => applyImport()}
            />
          )}
        </View>
        {props.plan === null ? null : (
          <View className="gap-1.5">
            <Text selectable className="text-xs text-foreground-muted">
              {gt`${{ items: props.plan.items.length }} items · ${{ schedules: props.plan.items.filter((item) => item.kind === "schedule").length }} schedules · ${{ excluded: props.plan.excluded.length }} skipped · ${{ warnings: props.plan.warnings.length }} warnings`}
            </Text>
            <Text selectable className="text-xs text-foreground-muted">
              {gt`${{ selected: String(selectedIds.length) }} of ${{ total: String(planItems.length) }} selected`}
            </Text>
            {planItems.map((item) => {
              const included = selectedIds.includes(item.id);
              const itemLabel =
                "sourcePath" in item && typeof item.sourcePath === "string"
                  ? item.sourcePath
                  : "name" in item && typeof item.name === "string"
                    ? item.name
                    : item.id;
              return (
                <Pressable
                  key={item.id}
                  accessibilityRole="button"
                  accessibilityLabel={gt`Import item ${{ id: item.id }}`}
                  accessibilityState={{ selected: included }}
                  onPress={() => toggleImportItem(item.id)}
                  className="min-h-11 flex-row items-center gap-2 rounded-xl border border-border-subtle px-2.5 py-2 active:opacity-70"
                >
                  <View className="size-5 items-center justify-center rounded-md border border-border-strong bg-card">
                    {included ? (
                      <SymbolView name="checkmark" size={12} tintColorClassName="accent-primary" />
                    ) : null}
                  </View>
                  <View className="min-w-0 flex-1">
                    <Text numberOfLines={1} className="text-xs font-t3-medium text-foreground">
                      {itemLabel}
                    </Text>
                    <Text numberOfLines={1} className="text-xs text-foreground-muted">
                      {gt`${{ kind: item.kind }} · ${{ id: item.id }}`}
                    </Text>
                  </View>
                </Pressable>
              );
            })}
            {props.plan.warnings.map((warning) => (
              <Text key={warning} selectable className="text-xs text-foreground-muted">
                {warning}
              </Text>
            ))}
          </View>
        )}
        {props.applyResult === null ? null : (
          <Text selectable className="text-xs text-foreground-muted">
            {gt`Applied ${{ applied: props.applyResult.applied.length }} · skipped ${{ skipped: props.applyResult.skipped.length }} · ${{ warnings: props.applyResult.warnings.length }} warnings`}
          </Text>
        )}
      </View>
      {error !== null ? <Notice tone="danger" message={error} /> : null}
      {notice !== null ? <Notice message={notice} onDismiss={() => setNotice(null)} /> : null}
    </BotCard>
  );
}

export function MaintenanceRestoreCard(props: {
  readonly onVerify: MobileBotHomeReturn["verifyBackup"];
  readonly onRestore: MobileBotHomeReturn["restoreBackup"];
  readonly onDraftDirtyChange?: ((dirty: boolean) => void) | undefined;
}) {
  const gt = useGT();
  const [backupDir, setBackupDir] = useState("");
  const [verified, setVerified] = useState<{
    readonly path: string;
    readonly digest: string;
    readonly blobs: number;
    readonly schemaVersion: number;
  } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const trimmedDir = backupDir.trim();
  const verifiedCurrent = verified !== null && verified.path === trimmedDir;

  useReportBotDraftDirty(trimmedDir.length > 0, props.onDraftDirtyChange);

  const verifyPath = async (): Promise<string | null> => {
    if (trimmedDir.length === 0 || busy !== null) return null;
    setBusy("verify");
    setError(null);
    setNotice(null);
    setVerified(null);
    const result = await props.onVerify(trimmedDir);
    setBusy(null);
    if (result === null) return null;
    if (!result.ok) {
      setError(errorMessage(result));
      return null;
    }
    const summary = botBackupVerificationSummary(result.value);
    setVerified({
      path: trimmedDir,
      digest: summary.manifestDigest,
      blobs: summary.blobCount,
      schemaVersion: summary.schemaVersion,
    });
    setNotice(gt`Backup verified for ${{ path: trimmedDir }}.`);
    return trimmedDir;
  };

  const restore = async (path: string) => {
    setBusy("restore");
    setError(null);
    setNotice(null);
    const result = await props.onRestore(path, true);
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setVerified(null);
    setNotice(
      gt`Restored ${{ backup: result.value.backupId }} · ${{ frozen: result.value.frozenOutboxCount }} frozen outbound actions · rollback at ${{ rollback: result.value.rollbackBackupDir }}`,
    );
  };

  const confirmRestore = (path: string) => {
    if (busy !== null) return;
    Dialog.confirm({
      title: gt`Restore backup from this folder?`,
      message: gt`${{ path }} will replace this server's live bot data. Background ticks pause, a rollback copy is saved, and restored pending outbound actions stay frozen for review. This cannot be undone without the rollback copy.`,
      confirmText: gt`Restore backup`,
      destructive: true,
      onConfirm: () => {
        void restore(path);
      },
    });
  };

  const restorePressed = async () => {
    if (busy !== null || trimmedDir.length === 0) return;
    if (verifiedCurrent && verified !== null) {
      confirmRestore(verified.path);
      return;
    }
    const verifiedPath = await verifyPath();
    if (verifiedPath !== null) confirmRestore(verifiedPath);
  };

  return (
    <BotCard
      title={gt`Restore backup (maintenance mode)`}
      subtitle={gt`Replaces this server's live bot data from a verified backup`}
    >
      <Notice
        message={gt`Pauses background ticks, saves a rollback copy, and freezes restored pending outbound actions for review before anything sends again.`}
      />
      <AppTextInput
        accessibilityLabel={gt`Backup directory to restore`}
        placeholder={gt`Backup directory`}
        autoCapitalize="none"
        autoCorrect={false}
        editable={busy === null}
        value={backupDir}
        onChangeText={(value) => {
          setBackupDir(value);
          setVerified(null);
          setError(null);
          setNotice(null);
        }}
      />
      {verifiedCurrent && verified !== null ? (
        <View className="gap-1 rounded-xl border border-border-subtle bg-subtle p-3">
          <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
            {gt`Verified backup`}
          </Text>
          <Text selectable className="text-xs text-foreground">
            {gt`${{ path: verified.path }} · ${{ digest: verified.digest.slice(0, 12) }} · ${{ blobs: String(verified.blobs) }} blobs · schema v${{ schema: String(verified.schemaVersion) }}`}
          </Text>
        </View>
      ) : (
        <Text className="text-xs text-foreground-muted">
          {gt`Verify this exact folder before restoring it.`}
        </Text>
      )}
      {error !== null ? <Notice tone="danger" message={error} /> : null}
      {notice !== null ? <Notice message={notice} onDismiss={() => setNotice(null)} /> : null}
      <View className="flex-row flex-wrap gap-2">
        <Button
          label={gt`Verify backup folder`}
          accessibilityLabel={gt`Verify backup folder to restore`}
          tone="secondary"
          loading={busy === "verify"}
          disabled={busy !== null || trimmedDir.length === 0}
          onPress={() => void verifyPath()}
        />
        <Button
          label={gt`Restore backup`}
          tone="danger"
          loading={busy === "restore" || busy === "verify"}
          disabled={busy !== null || trimmedDir.length === 0}
          onPress={() => {
            void restorePressed();
          }}
        />
      </View>
    </BotCard>
  );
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
  const categories = ["personal", "ops", "coding", "releases", "support", "planning"] as const;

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
      <View className="flex-row flex-wrap gap-2">
        {categories.map((category) => (
          <Chip
            key={category}
            size="small"
            label={category}
            selected={templateCategory === category}
            disabled={busy !== null}
            onPress={() => setTemplateCategory(category)}
          />
        ))}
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
          {props.templates.map((template) => (
            <View
              key={template.templateId}
              className="min-h-11 flex-row items-center gap-2 rounded-xl border border-border-subtle p-3"
            >
              <View className="min-w-0 flex-1">
                <Text numberOfLines={1} className="font-t3-medium text-foreground">
                  {template.name}
                </Text>
                <Text numberOfLines={2} className="text-xs text-foreground-muted">
                  {template.description?.trim() || template.category || gt`Personal template`}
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
          ))}
        </View>
      )}
      {error !== null ? <Notice tone="danger" message={error} /> : null}
      {notice !== null ? <Notice message={notice} onDismiss={() => setNotice(null)} /> : null}
    </BotCard>
  );
}
