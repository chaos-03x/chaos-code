import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { Button } from "../../../components/ui/Button";
import * as Dialog from "../../../components/ui/Dialog";
import { Notice } from "../../../components/ui/Notice";
import { useWorkspaceEnvironments } from "../../../state/workspace";
import { useReportBotDraftDirty } from "../botDraftGuard";
import {
  botBackupSummary,
  botBackupVerificationSummary,
  botImportApplyReady,
  botImportApplySummary,
  botMachineLabel,
} from "../botLogic";
import type { MobileBotHomeReturn } from "../useMobileBots";
import { BotCard, errorMessage } from "./botSectionPrimitives";

type MaintenanceFlow = "create" | "verify" | "import" | "restore";
type Feedback = {
  readonly flow: MaintenanceFlow;
  readonly tone: "error" | "notice";
  readonly message: string;
};

function importKindLabel(kind: string, gt: ReturnType<typeof useGT>): string {
  switch (kind) {
    case "soul":
      return gt`SOUL`;
    case "memory":
      return gt`Memory`;
    case "memory_topic":
      return gt`Memory topic`;
    case "skill":
      return gt`Skill`;
    case "schedule":
      return gt`Schedule`;
    default: {
      const words = kind.replace(/[._-]+/g, " ").trim();
      return words.length === 0 ? gt`Item` : words;
    }
  }
}

function FlowHeader(props: {
  readonly title: string;
  readonly description: string;
  readonly expanded: boolean;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.title}
      accessibilityState={{ expanded: props.expanded, disabled: props.disabled }}
      disabled={props.disabled}
      onPress={props.onPress}
      className="min-h-11 flex-row items-center gap-3 rounded-xl border border-border-subtle px-3 py-2.5 active:opacity-70"
    >
      <View className="min-w-0 flex-1 gap-0.5">
        <Text className="text-sm font-t3-medium text-foreground">{props.title}</Text>
        <Text className="text-xs text-foreground-muted">{props.description}</Text>
      </View>
      <SymbolView
        name={props.expanded ? "chevron.up" : "chevron.down"}
        size={14}
        tintColorClassName="accent-chevron"
        type="monochrome"
      />
    </Pressable>
  );
}

/**
 * Server-side maintenance on demand: each flow stays collapsed until chosen, so the Backup page
 * keeps personal templates first and never opens three raw path forms at once.
 */
export function BotServerMaintenanceCard(props: {
  readonly environmentId: EnvironmentId | null;
  readonly manifest: MobileBotHomeReturn["backupManifest"];
  readonly verification: MobileBotHomeReturn["backupVerification"];
  readonly plan: MobileBotHomeReturn["importPlan"];
  readonly applyResult: MobileBotHomeReturn["importApplyResult"];
  readonly onCreate: MobileBotHomeReturn["createBackup"];
  readonly onVerify: MobileBotHomeReturn["verifyBackup"];
  readonly onPlan: MobileBotHomeReturn["planImport"];
  readonly onApply: MobileBotHomeReturn["applyImport"];
  readonly onRestore: MobileBotHomeReturn["restoreBackup"];
  readonly onDraftDirtyChange?: ((dirty: boolean) => void) | undefined;
}) {
  const gt = useGT();
  const environments = useWorkspaceEnvironments();
  const hostLabel = botMachineLabel(
    environments,
    props.environmentId === null ? null : String(props.environmentId),
    gt`this server`,
  );
  const [activeFlow, setActiveFlow] = useState<MaintenanceFlow | null>(null);
  const [outputDir, setOutputDir] = useState("");
  const [verifyDir, setVerifyDir] = useState("");
  const [sourceDir, setSourceDir] = useState("");
  const [deselectedIds, setDeselectedIds] = useState<ReadonlyArray<string>>([]);
  const [restoreDir, setRestoreDir] = useState("");
  const [restoreVerified, setRestoreVerified] = useState<{
    readonly path: string;
    readonly digest: string;
    readonly blobs: number;
    readonly schemaVersion: number;
  } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const planItems = props.plan?.items ?? [];
  const selectedIds = planItems
    .filter((item) => !deselectedIds.includes(item.id))
    .map((item) => item.id);
  const trimmedRestoreDir = restoreDir.trim();
  const verifiedCurrent = restoreVerified !== null && restoreVerified.path === trimmedRestoreDir;
  const dirty =
    outputDir.trim().length > 0 ||
    verifyDir.trim().length > 0 ||
    sourceDir.trim().length > 0 ||
    restoreDir.trim().length > 0;

  useReportBotDraftDirty(dirty, props.onDraftDirtyChange);

  const toggleImportItem = (itemId: string) => {
    setDeselectedIds((current) =>
      current.includes(itemId) ? current.filter((id) => id !== itemId) : [...current, itemId],
    );
  };

  const toggleFlow = (flow: MaintenanceFlow) => {
    setActiveFlow((current) => (current === flow ? null : flow));
    setFeedback(null);
  };

  const create = async () => {
    setBusy("create");
    setFeedback(null);
    const result = await props.onCreate(outputDir);
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setFeedback({ flow: "create", tone: "error", message: errorMessage(result) });
      return;
    }
    const summary = botBackupSummary(result.value);
    setFeedback({
      flow: "create",
      tone: "notice",
      message: gt`Wrote backup ${{ digest: summary.manifestDigest.slice(0, 12) }} · ${{ blobs: summary.blobCount }} blobs · ${{ bytes: summary.totalBytes }} bytes.`,
    });
  };

  const verify = async () => {
    setBusy("verify");
    setFeedback(null);
    const result = await props.onVerify(verifyDir);
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setFeedback({ flow: "verify", tone: "error", message: errorMessage(result) });
      return;
    }
    const summary = botBackupVerificationSummary(result.value);
    setFeedback({
      flow: "verify",
      tone: "notice",
      message: gt`Verified ${{ digest: summary.manifestDigest.slice(0, 12) }} · ${{ blobs: summary.blobCount }} blobs · schema v${{ schema: summary.schemaVersion }}.`,
    });
  };

  const planImport = async () => {
    setBusy("plan");
    setFeedback(null);
    const result = await props.onPlan({ sourceDir });
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setFeedback({ flow: "import", tone: "error", message: errorMessage(result) });
      return;
    }
    setFeedback({
      flow: "import",
      tone: "notice",
      message: gt`Read the import plan; nothing was written.`,
    });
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
          setFeedback(null);
          const result = await props.onApply({
            sourceDir: sourceDir.trim(),
            selectedIds,
          });
          setBusy(null);
          if (result === null) return;
          if (!result.ok) {
            setFeedback({ flow: "import", tone: "error", message: errorMessage(result) });
            return;
          }
          const summary = botImportApplySummary(result.value);
          setFeedback({
            flow: "import",
            tone: "notice",
            message: gt`Imported ${{ imported: summary.appliedCount }} · updated ${{ updated: summary.updatedCount }} · skipped ${{ skipped: summary.skippedCount }}.`,
          });
        })();
      },
    });
  };

  const restoreVerify = async (): Promise<string | null> => {
    if (trimmedRestoreDir.length === 0 || busy !== null) return null;
    setBusy("restore-verify");
    setFeedback(null);
    setRestoreVerified(null);
    const result = await props.onVerify(trimmedRestoreDir);
    setBusy(null);
    if (result === null) return null;
    if (!result.ok) {
      setFeedback({ flow: "restore", tone: "error", message: errorMessage(result) });
      return null;
    }
    const summary = botBackupVerificationSummary(result.value);
    setRestoreVerified({
      path: trimmedRestoreDir,
      digest: summary.manifestDigest,
      blobs: summary.blobCount,
      schemaVersion: summary.schemaVersion,
    });
    setFeedback({
      flow: "restore",
      tone: "notice",
      message: gt`Backup verified for ${{ path: trimmedRestoreDir }}.`,
    });
    return trimmedRestoreDir;
  };

  const restore = async (path: string) => {
    setBusy("restore");
    setFeedback(null);
    const result = await props.onRestore(path, true);
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setFeedback({ flow: "restore", tone: "error", message: errorMessage(result) });
      return;
    }
    setRestoreVerified(null);
    setFeedback({
      flow: "restore",
      tone: "notice",
      message: gt`Restored from ${{ path }}. ${{ frozen: String(result.value.frozenOutboxCount) }} frozen outbound actions wait for review. Rollback copy saved at ${{ rollback: result.value.rollbackBackupDir }}.`,
    });
  };

  const confirmRestore = (path: string) => {
    if (busy !== null) return;
    Dialog.confirm({
      title: gt`Restore backup from this folder?`,
      message: gt`${{ path }} will replace this server's live bot data. Background ticks pause, a rollback copy is saved, and restored pending outbound actions remain frozen for review. This cannot be undone without the rollback copy.`,
      confirmText: gt`Restore backup`,
      destructive: true,
      onConfirm: () => {
        void restore(path);
      },
    });
  };

  const restorePressed = async () => {
    if (busy !== null || trimmedRestoreDir.length === 0) return;
    if (verifiedCurrent && restoreVerified !== null) {
      confirmRestore(restoreVerified.path);
      return;
    }
    const verifiedPath = await restoreVerify();
    if (verifiedPath !== null) confirmRestore(verifiedPath);
  };

  const renderFeedback = (flow: MaintenanceFlow) => {
    if (feedback === null || feedback.flow !== flow) return null;
    if (feedback.tone === "error") {
      return <Notice tone="danger" message={feedback.message} />;
    }
    return (
      <Notice
        message={feedback.message}
        onDismiss={() => {
          setFeedback(null);
        }}
      />
    );
  };

  return (
    <BotCard
      title={gt`Server backup & restore`}
      subtitle={gt`Maintenance flows that run on ${{ host: hostLabel }}`}
    >
      <Text className="text-xs text-foreground-muted">
        {gt`Folder paths below are on ${{ host: hostLabel }}, not on this phone.`}
      </Text>
      <View className="gap-2">
        <FlowHeader
          title={gt`Create a backup`}
          description={gt`Save this bot's database and files to a folder on ${{ host: hostLabel }}.`}
          expanded={activeFlow === "create"}
          disabled={busy !== null}
          onPress={() => toggleFlow("create")}
        />
        {activeFlow === "create" ? (
          <View className="gap-2 rounded-xl bg-subtle p-3">
            <AppTextInput
              accessibilityLabel={gt`Backup output directory`}
              placeholder={gt`Backup folder path`}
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
            {renderFeedback("create")}
          </View>
        ) : null}

        <FlowHeader
          title={gt`Verify a backup`}
          description={gt`Check that a backup folder on ${{ host: hostLabel }} is complete and undamaged.`}
          expanded={activeFlow === "verify"}
          disabled={busy !== null}
          onPress={() => toggleFlow("verify")}
        />
        {activeFlow === "verify" ? (
          <View className="gap-2 rounded-xl bg-subtle p-3">
            <AppTextInput
              accessibilityLabel={gt`Backup directory to verify`}
              placeholder={gt`Backup folder path`}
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
            {renderFeedback("verify")}
          </View>
        ) : null}

        <FlowHeader
          title={gt`Import from another bot`}
          description={gt`Preview and choose items from another bot folder on ${{ host: hostLabel }}.`}
          expanded={activeFlow === "import"}
          disabled={busy !== null}
          onPress={() => toggleFlow("import")}
        />
        {activeFlow === "import" ? (
          <View className="gap-2 rounded-xl bg-subtle p-3">
            <AppTextInput
              accessibilityLabel={gt`Bot directory to import`}
              placeholder={gt`Source bot folder path`}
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
                {planItems.map((item, index) => {
                  const included = selectedIds.includes(item.id);
                  const itemKind = importKindLabel(item.kind, gt);
                  const itemLabel =
                    "sourcePath" in item && typeof item.sourcePath === "string"
                      ? item.sourcePath
                      : "name" in item && typeof item.name === "string"
                        ? item.name
                        : itemKind;
                  return (
                    <Pressable
                      key={item.id}
                      accessibilityRole="button"
                      accessibilityLabel={gt`Import item ${{ label: itemLabel }} ${{ index: String(index + 1) }}`}
                      accessibilityState={{ selected: included }}
                      onPress={() => toggleImportItem(item.id)}
                      className="min-h-11 flex-row items-center gap-2 rounded-xl border border-border-subtle px-2.5 py-2 active:opacity-70"
                    >
                      <View className="size-5 items-center justify-center rounded-md border border-border-strong bg-card">
                        {included ? (
                          <SymbolView
                            name="checkmark"
                            size={12}
                            tintColorClassName="accent-primary"
                          />
                        ) : null}
                      </View>
                      <View className="min-w-0 flex-1">
                        <Text numberOfLines={1} className="text-xs font-t3-medium text-foreground">
                          {itemLabel}
                        </Text>
                        <Text numberOfLines={1} className="text-xs text-foreground-muted">
                          {itemKind}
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
            {renderFeedback("import")}
          </View>
        ) : null}

        <FlowHeader
          title={gt`Restore backup (maintenance mode)`}
          description={gt`Replaces this bot's live data on ${{ host: hostLabel }} with a verified backup.`}
          expanded={activeFlow === "restore"}
          disabled={busy !== null}
          onPress={() => toggleFlow("restore")}
        />
        {activeFlow === "restore" ? (
          <View className="gap-2 rounded-xl bg-subtle p-3">
            <Notice
              message={gt`Pauses background ticks, saves a rollback copy, and freezes restored pending outbound actions for review before anything sends again.`}
            />
            <AppTextInput
              accessibilityLabel={gt`Backup directory to restore`}
              placeholder={gt`Backup folder path`}
              autoCapitalize="none"
              autoCorrect={false}
              editable={busy === null}
              value={restoreDir}
              onChangeText={(value) => {
                setRestoreDir(value);
                setRestoreVerified(null);
                setFeedback(null);
              }}
            />
            {verifiedCurrent && restoreVerified !== null ? (
              <View className="gap-1 rounded-xl border border-border-subtle bg-card p-3">
                <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
                  {gt`Verified backup`}
                </Text>
                <Text selectable className="text-xs text-foreground">
                  {gt`${{ path: restoreVerified.path }} · ${{ digest: restoreVerified.digest.slice(0, 12) }} · ${{ blobs: String(restoreVerified.blobs) }} blobs · schema v${{ schema: String(restoreVerified.schemaVersion) }}`}
                </Text>
              </View>
            ) : (
              <Text className="text-xs text-foreground-muted">
                {gt`Verify this exact folder before restoring it.`}
              </Text>
            )}
            <View className="flex-row flex-wrap gap-2">
              <Button
                label={gt`Verify backup folder`}
                accessibilityLabel={gt`Verify backup folder to restore`}
                tone="secondary"
                loading={busy === "restore-verify"}
                disabled={busy !== null || trimmedRestoreDir.length === 0}
                onPress={() => void restoreVerify()}
              />
              <Button
                label={gt`Restore backup`}
                tone="danger"
                loading={busy === "restore" || busy === "restore-verify"}
                disabled={busy !== null || trimmedRestoreDir.length === 0}
                onPress={() => {
                  void restorePressed();
                }}
              />
            </View>
            {renderFeedback("restore")}
          </View>
        ) : null}
      </View>
    </BotCard>
  );
}
