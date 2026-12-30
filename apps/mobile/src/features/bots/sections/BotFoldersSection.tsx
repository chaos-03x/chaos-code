import type { MenuAction } from "@react-native-menu/menu";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { EmptyState } from "../../../components/ui/EmptyState";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../../components/ui/ListChoiceRow";
import { ListInputRow } from "../../../components/ui/ListInputRow";
import { ListRowLayout } from "../../../components/ui/ListRowLayout";
import { ListSection } from "../../../components/ui/ListSection";
import { ListToggleRow } from "../../../components/ui/ListToggleRow";
import { Menu } from "../../../components/ui/Menu";
import * as Dialog from "../../../components/ui/Dialog";
import { useReportBotDraftDirty } from "../botDraftGuard";
import type {
  BotCallResult,
  BotFolderView,
  BotRecordView,
  MobileBotsReturn,
} from "../useMobileBots";
import { BotNotice, errorMessage, type BotProfileUpdateInput } from "./botSectionPrimitives";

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
  const [creatingFolder, setCreatingFolder] = useState(false);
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
    setCreatingFolder(false);
    setNotice(gt`Folder created.`);
  };

  const cancelCreateFolder = () => {
    if (disabled) return;
    setNewFolderName("");
    setCreatingFolder(false);
    setError(null);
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
    <View className="gap-4">
      {error === null ? null : <BotNotice tone="danger" message={error} />}
      {notice === null ? null : <BotNotice message={notice} onDismiss={() => setNotice(null)} />}
      <ListSection title={gt`Pinning`} separated>
        <ListToggleRow
          icon="person.crop.circle"
          label={gt`Pin this bot`}
          description={gt`Show it first on the bots strip`}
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
      </ListSection>
      <ListSection title={gt`Folder`} separated>
        <ListChoiceRow
          label={gt`No folder`}
          selected={botFolderId === null}
          disabled={disabled}
          onPress={() => void assignFolder(null, "")}
        />
        {props.folders.map((folder) => (
          <ListChoiceRow
            key={folder.folderId}
            label={folder.name}
            selected={botFolderId === folder.folderId}
            disabled={disabled}
            onPress={() => void assignFolder(folder.folderId, folder.name)}
          />
        ))}
      </ListSection>
      {props.folders.length === 0 ? (
        <EmptyState
          variant="plain"
          title={gt`No folders yet`}
          detail={gt`Create a folder to group and pin bots on the bots strip.`}
        />
      ) : null}
      <ListSection title={gt`Manage folders`} separated>
        {props.folders.map((folder) => {
          const actions: MenuAction[] = [
            {
              id: "rename",
              title: gt`Rename`,
              attributes: { disabled: disabled },
            },
            {
              id: "delete",
              title: gt`Delete`,
              attributes: { destructive: true, disabled: disabled },
            },
          ];
          return (
            <View key={folder.folderId} className="flex-row items-center bg-grouped-card pr-1">
              <View className="min-w-0 flex-1">
                <ListRowLayout icon="folder" label={folder.name} />
              </View>
              {busy === `rename:${folder.folderId}` || busy === `delete:${folder.folderId}` ? (
                <Text className="px-3 text-xs text-foreground-muted">{gt`Working…`}</Text>
              ) : null}
              <Menu
                actions={actions}
                onPressAction={({ nativeEvent }) => {
                  if (nativeEvent.event === "rename") renameFolder(folder);
                  if (nativeEvent.event === "delete") removeFolder(folder);
                }}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={gt`Actions for ${{ name: folder.name }}`}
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
            </View>
          );
        })}
        {creatingFolder ? (
          <>
            <ListInputRow
              label={gt`Name`}
              accessibilityLabel={gt`New folder name`}
              placeholder={gt`New folder name`}
              value={newFolderName}
              disabled={disabled}
              onChangeText={setNewFolderName}
            />
            <ListActionRow
              icon="checkmark"
              label={gt`Create`}
              loading={busy === "create-folder"}
              disabled={disabled || newFolderName.trim().length === 0}
              onPress={() => void createFolder()}
            />
            <ListActionRow
              icon="xmark"
              label={gt`Cancel`}
              disabled={disabled}
              onPress={cancelCreateFolder}
            />
          </>
        ) : (
          <ListActionRow
            icon="plus"
            label={gt`New folder`}
            disabled={disabled}
            onPress={() => {
              setError(null);
              setCreatingFolder(true);
            }}
          />
        )}
      </ListSection>
    </View>
  );
}
