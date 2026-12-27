import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import * as Dialog from "../../../components/ui/Dialog";
import { Notice } from "../../../components/ui/Notice";
import { useReportBotDraftDirty } from "../botDraftGuard";
import type {
  BotCallResult,
  BotFolderView,
  BotRecordView,
  MobileBotsReturn,
} from "../useMobileBots";
import {
  BotCard,
  BotPill,
  ToggleRow,
  errorMessage,
  type BotProfileUpdateInput,
} from "./botSectionPrimitives";

export function FoldersCard(props: {
  readonly bot: BotRecordView;
  readonly folders: ReadonlyArray<BotFolderView>;
  readonly onUpdateProfile: (
    input: BotProfileUpdateInput,
  ) => Promise<BotCallResult<unknown> | null>;
  readonly onUpsertFolder: MobileBotsReturn["upsertFolder"];
  readonly onDeleteFolder: MobileBotsReturn["deleteFolder"];
  readonly onDraftDirtyChange?: ((dirty: boolean) => void) | undefined;
}) {
  const gt = useGT();
  const [newFolderName, setNewFolderName] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const pinned = props.bot.pinned === true;
  const botFolderId = props.bot.folderId ?? null;
  const disabled = busy !== null;

  useReportBotDraftDirty(newFolderName.trim().length > 0, props.onDraftDirtyChange);

  const updateProfile = async (
    key: string,
    input: BotProfileUpdateInput,
    successNotice: string,
  ) => {
    setBusy(key);
    setError(null);
    setNotice(null);
    const result = await props.onUpdateProfile(input);
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setNotice(successNotice);
  };

  const assignFolder = async (folderId: string | null, folderName: string) => {
    await updateProfile(
      `folder:${folderId ?? "none"}`,
      { folderId },
      folderId === null ? gt`Removed from its folder.` : gt`Moved to ${{ name: folderName }}.`,
    );
  };

  const createFolder = async () => {
    const name = newFolderName.trim();
    if (name.length === 0) return;
    setBusy("create-folder");
    setError(null);
    setNotice(null);
    const result = await props.onUpsertFolder({ name });
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setNewFolderName("");
    setNotice(gt`Folder created.`);
  };

  const renameFolder = (folder: BotFolderView) => {
    Dialog.prompt({
      title: gt`Rename folder`,
      initialValue: folder.name,
      confirmText: gt`Save`,
      onConfirm: (value) => {
        const name = value.trim();
        if (name.length === 0 || name === folder.name) return;
        void (async () => {
          setBusy(`rename:${folder.folderId}`);
          setError(null);
          setNotice(null);
          const result = await props.onUpsertFolder({ folderId: folder.folderId, name });
          setBusy(null);
          if (result === null) return;
          if (!result.ok) {
            setError(errorMessage(result));
            return;
          }
          setNotice(gt`Folder renamed.`);
        })();
      },
    });
  };

  const removeFolder = (folder: BotFolderView) => {
    Dialog.confirm({
      title: gt`Delete ${{ name: folder.name }}?`,
      message: gt`Bots in this folder move back to all bots.`,
      confirmText: gt`Delete`,
      destructive: true,
      onConfirm: () => {
        void (async () => {
          setBusy(`delete:${folder.folderId}`);
          setError(null);
          setNotice(null);
          const result = await props.onDeleteFolder(folder.folderId);
          setBusy(null);
          if (result !== null && !result.ok) setError(errorMessage(result));
        })();
      },
    });
  };

  return (
    <BotCard title={gt`Folders & pinning`} subtitle={gt`Group and pin bots on the bots strip`}>
      <ToggleRow
        label={gt`Pin this bot`}
        subtitle={gt`Show it first on the bots strip`}
        value={pinned}
        disabled={disabled}
        onValueChange={(value) => {
          void updateProfile(
            "pin",
            { pinned: value },
            value ? gt`Pinned to the top.` : gt`Unpinned.`,
          );
        }}
      />
      <View className="gap-1.5">
        <Text className="text-xs font-t3-bold uppercase text-foreground-muted">{gt`Folder`}</Text>
        <View className="flex-row flex-wrap gap-2">
          <BotPill
            label={gt`No folder`}
            selected={botFolderId === null}
            disabled={disabled}
            onPress={() => void assignFolder(null, "")}
          />
          {props.folders.map((folder) => (
            <BotPill
              key={folder.folderId}
              label={folder.name}
              selected={botFolderId === folder.folderId}
              disabled={disabled}
              onPress={() => void assignFolder(folder.folderId, folder.name)}
            />
          ))}
        </View>
      </View>
      <View className="gap-2">
        <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
          {gt`Manage folders`}
        </Text>
        <View className="flex-row items-center gap-2">
          <AppTextInput
            accessibilityLabel={gt`New folder name`}
            placeholder={gt`New folder name`}
            value={newFolderName}
            onChangeText={setNewFolderName}
            className="min-w-0 flex-1"
          />
          <Button
            label={gt`Add`}
            loading={busy === "create-folder"}
            disabled={disabled || newFolderName.trim().length === 0}
            onPress={() => void createFolder()}
          />
        </View>
        {props.folders.length === 0 ? (
          <Text className="text-xs text-foreground-muted">{gt`No folders yet.`}</Text>
        ) : (
          props.folders.map((folder) => (
            <View
              key={folder.folderId}
              className="flex-row items-center gap-2 rounded-xl border border-border-subtle p-3"
            >
              <Text numberOfLines={1} className="min-w-0 flex-1 font-t3-medium text-foreground">
                {folder.name}
              </Text>
              <Button
                label={gt`Rename`}
                tone="secondary"
                disabled={disabled}
                onPress={() => renameFolder(folder)}
              />
              <Button
                label={gt`Delete`}
                accessibilityLabel={gt`Delete folder ${{ name: folder.name }}`}
                tone="danger"
                disabled={disabled}
                onPress={() => removeFolder(folder)}
              />
            </View>
          ))
        )}
      </View>
      {error === null ? null : <Notice tone="danger" message={error} />}
      {notice === null ? null : <Notice message={notice} onDismiss={() => setNotice(null)} />}
    </BotCard>
  );
}
