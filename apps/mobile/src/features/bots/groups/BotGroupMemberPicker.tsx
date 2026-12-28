import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { Button } from "../../../components/ui/Button";
import { Notice } from "../../../components/ui/Notice";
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
    return <Text className="text-xs text-foreground-muted">{props.emptyMessage}</Text>;
  }
  return (
    <View className="gap-2">
      {props.bots.map((bot) => {
        const selected = props.selectedKeys.includes(bot.key);
        return (
          <Pressable
            key={bot.key}
            accessibilityRole="button"
            accessibilityLabel={`${bot.name}, ${bot.machineLabel}`}
            accessibilityState={{ selected, disabled: Boolean(props.disabled) }}
            disabled={props.disabled}
            onPress={() => props.onToggle(bot)}
            testID={`bot-group-bot-option-${bot.key}`}
            className={`min-h-12 flex-row items-center gap-2 rounded-2xl border px-3 py-2 active:opacity-70 ${
              selected ? "border-primary bg-primary/10" : "border-border-subtle bg-card"
            }`}
          >
            <BotMascot
              botId={bot.botId}
              mascot={bot.mascot}
              state={bot.status === "active" ? "idle" : "paused"}
              size={28}
            />
            <View className="min-w-0 flex-1 gap-0.5">
              <Text numberOfLines={1} className="text-sm font-t3-medium text-foreground">
                {bot.name}
              </Text>
              <Text numberOfLines={1} className="text-xs text-foreground-muted">
                {bot.machineLabel}
                {bot.connected ? "" : ` · ${gt`offline`}`}
              </Text>
            </View>
            {selected ? (
              <SymbolView
                name="checkmark.circle.fill"
                size={16}
                tintColorClassName="accent-icon"
                type="monochrome"
              />
            ) : null}
          </Pressable>
        );
      })}
    </View>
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
    <View className="gap-2 rounded-2xl bg-subtle p-3">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Advanced: cross-machine reference`}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((value) => !value)}
        className="min-h-11 flex-row items-center justify-between gap-2 active:opacity-70"
      >
        <Text className="text-xs font-t3-medium text-foreground">
          {gt`Advanced: cross-machine reference`}
        </Text>
        <SymbolView
          name={open ? "chevron.up" : "chevron.down"}
          size={12}
          tintColorClassName="accent-icon-muted"
          type="monochrome"
        />
      </Pressable>
      {open ? (
        <View className="gap-2">
          <Text className="text-xs text-foreground-muted">
            {gt`Add a member by Bot ID when it is not listed above.`}
          </Text>
          <AppTextInput
            accessibilityLabel={gt`Member Bot ID`}
            placeholder={gt`Bot ID`}
            autoCapitalize="none"
            autoCorrect={false}
            value={botId}
            onChangeText={setBotId}
          />
          <AppTextInput
            accessibilityLabel={gt`Member machine ID`}
            placeholder={gt`Machine ID (optional)`}
            autoCapitalize="none"
            autoCorrect={false}
            value={machineId}
            onChangeText={setMachineId}
          />
          <AppTextInput
            accessibilityLabel={gt`Member handle`}
            placeholder={gt`Handle (optional)`}
            autoCapitalize="none"
            autoCorrect={false}
            value={handle}
            onChangeText={setHandle}
          />
          <Button
            label={gt`Add member`}
            icon="plus"
            tone="secondary"
            loading={props.busy}
            disabled={props.disabled || props.busy}
            onPress={() => void submit()}
          />
          {error === null ? null : <Notice tone="danger" message={error} />}
        </View>
      ) : null}
    </View>
  );
}
