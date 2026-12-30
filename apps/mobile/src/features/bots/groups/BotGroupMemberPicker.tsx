import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../../components/ui/ListChoiceRow";
import { ListInputRow } from "../../../components/ui/ListInputRow";
import { ListRow } from "../../../components/ui/ListRow";
import { ListRowLayout } from "../../../components/ui/ListRowLayout";
import { ListSection } from "../../../components/ui/ListSection";
import { BotMascot } from "../BotMascot";

export interface MobileBotGroupBotOption {
  readonly key: string;
  readonly environmentId: string;
  readonly machineLabel: string;
  readonly connected: boolean;
  readonly botId: string;
  readonly name: string;
  readonly status: string;
  readonly mascot: string | null | undefined;
}

export function BotGroupBotPicker(props: {
  readonly bots: ReadonlyArray<MobileBotGroupBotOption>;
  readonly selectedKeys: ReadonlyArray<string>;
  readonly onToggle: (bot: MobileBotGroupBotOption) => void;
  readonly disabled?: boolean;
  readonly emptyMessage: string;
}) {
  const gt = useGT();
  if (props.bots.length === 0) {
    return <ListRowLayout label={props.emptyMessage} />;
  }
  return (
    <>
      {props.bots.map((bot, index) => (
        <ListChoiceRow
          key={bot.key}
          multiple
          label={bot.name}
          description={`${bot.machineLabel}${bot.connected ? "" : ` · ${gt`offline`}`}`}
          leading={
            <BotMascot
              botId={bot.botId}
              mascot={bot.mascot}
              state={bot.status === "active" ? "idle" : "paused"}
              size={24}
              badge={false}
            />
          }
          selected={props.selectedKeys.includes(bot.key)}
          disabled={Boolean(props.disabled)}
          separated={index > 0}
          onPress={() => props.onToggle(bot)}
        />
      ))}
    </>
  );
}

export function BotGroupAdvancedMemberForm(props: {
  readonly disabled: boolean;
  readonly busy: boolean;
  readonly onAdd: (input: {
    readonly botId: string;
    readonly machineId?: string;
    readonly handle?: string;
  }) => Promise<{ readonly ok: boolean; readonly message?: string }>;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [botId, setBotId] = useState("");
  const [machineId, setMachineId] = useState("");
  const [handle, setHandle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    if (props.disabled || props.busy) return;
    const trimmedBotId = botId.trim();
    if (trimmedBotId.length === 0) {
      setError(gt`Enter a Bot ID or choose a named Bot above.`);
      return;
    }
    setError(null);
    const result = await props.onAdd({
      botId: trimmedBotId,
      ...(machineId.trim().length === 0 ? {} : { machineId: machineId.trim() }),
      ...(handle.trim().length === 0 ? {} : { handle: handle.trim() }),
    });
    if (!result.ok) {
      setError(result.message ?? gt`Could not add this member.`);
      return;
    }
    setBotId("");
    setMachineId("");
    setHandle("");
  };
  return (
    <ListSection separated>
      <ListRow
        icon="link"
        label={gt`Advanced: cross-machine reference`}
        description={gt`Add a member by Bot ID when it is not listed above.`}
        onPress={() => setOpen((value) => !value)}
      />
      {open ? (
        <>
          <ListInputRow
            label={gt`Bot ID`}
            keyboard="verbatim"
            placeholder={gt`Bot ID`}
            value={botId}
            onChangeText={setBotId}
          />
          <ListInputRow
            label={gt`Machine`}
            keyboard="verbatim"
            placeholder={gt`Machine ID (optional)`}
            value={machineId}
            onChangeText={setMachineId}
          />
          <ListInputRow
            label={gt`Handle`}
            keyboard="verbatim"
            placeholder={gt`Handle (optional)`}
            value={handle}
            onChangeText={setHandle}
          />
          <ListActionRow
            icon="plus"
            label={gt`Add member`}
            loading={props.busy}
            disabled={props.disabled || props.busy}
            onPress={() => void submit()}
          />
          {error === null ? null : (
            <View className="px-4 pb-3">
              <Text
                textRole="footnote"
                accessibilityRole="alert"
                className="text-danger-foreground"
              >
                {error}
              </Text>
            </View>
          )}
        </>
      ) : null}
    </ListSection>
  );
}
