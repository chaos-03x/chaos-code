import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotId } from "@t3tools/contracts/botMcp";
import {
  createLarkQrSetupController,
  formatLarkQrCountdown,
  larkQrAccountLabel,
  larkQrAccountOrganization,
  type LarkQrAccountResolved,
  type LarkQrSetupCallbacks,
} from "@t3tools/client-runtime/bots";
import type { LarkRegion } from "@t3tools/contracts/bots";
import { qrCodePath } from "@t3tools/client-runtime/qr-code-path";
import * as Clipboard from "expo-clipboard";
import { useGT } from "gt-react-native";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Linking, Platform, Pressable, Share, View } from "react-native";
import Svg, { Path, Rect } from "react-native-svg";

import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { cn } from "../../../lib/cn";

export interface BotLarkQrSetupProps extends LarkQrSetupCallbacks {
  readonly botId: BotId;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly botName?: string | undefined;
  readonly accountId?: string | undefined;
  readonly displayName?: string | null | undefined;
  readonly botDesc?: string | undefined;
  readonly initialRegion?: LarkRegion | undefined;
  readonly active?: boolean | undefined;
  /** Switches to the host's manual app-credential form after cancelling the active QR session. */
  readonly onManualSetup: () => void;
  readonly onAccountResolved?: LarkQrAccountResolved | undefined;
  readonly testID?: string | undefined;
}

function LarkQrCode(props: { readonly value: string; readonly label: string }) {
  const { path, size } = qrCodePath(props.value, "M", 2);
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={props.label}
      testID="bot-lark-qr-code"
      className="overflow-hidden rounded-2xl bg-white p-2"
    >
      <Svg width={208} height={208} viewBox={`0 0 ${size} ${size}`}>
        <Rect width={size} height={size} fill="#fff" />
        <Path d={path} fill="#000" />
      </Svg>
    </View>
  );
}

/** Feishu/Lark QR setup surface with host-injected start, poll and cancel RPC callbacks. */
export function BotLarkQrSetup(props: BotLarkQrSetupProps) {
  const scopeKey = [
    String(props.botId),
    String(props.environmentId ?? ""),
    props.initialRegion ?? "feishu",
    props.accountId ?? "",
    props.displayName ?? "",
    props.botName ?? "",
    props.botDesc ?? "",
  ].join(":");
  return <BotLarkQrSetupScoped key={scopeKey} {...props} />;
}

function BotLarkQrSetupScoped(props: BotLarkQrSetupProps) {
  const gt = useGT();
  const [controller] = useState(() =>
    createLarkQrSetupController({
      botId: props.botId,
      ...(props.environmentId === undefined ? {} : { environmentId: props.environmentId }),
      ...(props.initialRegion === undefined ? {} : { initialRegion: props.initialRegion }),
      ...(props.accountId === undefined ? {} : { accountId: props.accountId }),
      ...(props.displayName === undefined ? {} : { displayName: props.displayName }),
      ...(props.botName === undefined ? {} : { botName: props.botName }),
      ...(props.botDesc === undefined ? {} : { botDesc: props.botDesc }),
      startQr: props.startQr,
      pollQr: props.pollQr,
      cancelQr: props.cancelQr,
      ...(props.onAccountResolved === undefined
        ? {}
        : { onAccountResolved: props.onAccountResolved }),
    }),
  );
  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps host RPC callbacks in step with the mounted controller
  useEffect(() => {
    controller.setHandlers({
      startQr: props.startQr,
      pollQr: props.pollQr,
      cancelQr: props.cancelQr,
      ...(props.onAccountResolved === undefined
        ? {}
        : { onAccountResolved: props.onAccountResolved }),
    });
  }, [controller, props.startQr, props.pollQr, props.cancelQr, props.onAccountResolved]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels the active server QR session when the screen becomes inactive
  useEffect(() => {
    if (props.active === false) controller.cancel();
  }, [controller, props.active]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops QR polling and cancels the active server session when the component leaves
  useEffect(() => () => controller.stop(), [controller]);

  const service = snapshot.region === "feishu" ? gt`Feishu` : gt`Lark`;
  const account = snapshot.account;
  const accountLabel = account === null ? null : larkQrAccountLabel(account);
  const organization = account === null ? null : larkQrAccountOrganization(account);
  const qrUrl = snapshot.phase === "waiting" ? snapshot.qrUrl : null;
  const copied = qrUrl !== null && copiedUrl === qrUrl;

  const openLink = (url: string) => {
    void Linking.openURL(url).catch(() => undefined);
  };
  const copyLink = (url: string) => {
    void Clipboard.setStringAsync(url).then(
      () => setCopiedUrl(url),
      () => undefined,
    );
  };
  const shareLink = (url: string) => {
    void Share.share(Platform.OS === "ios" ? { url } : { message: url }).catch(() => undefined);
  };
  const openManualSetup = () => {
    controller.cancel();
    props.onManualSetup();
  };
  const regionDisabled = snapshot.phase === "starting";

  return (
    <View
      testID={props.testID ?? "bot-lark-qr-setup"}
      className="gap-3 rounded-[18px] border border-border bg-card p-4"
    >
      <View className="gap-0.5">
        <Text className="text-base font-t3-bold text-foreground">{gt`Set up Feishu or Lark`}</Text>
        <Text className="text-foreground-muted text-xs">
          {gt`Scan a QR code to create a bot app, or set up manually with app credentials.`}
        </Text>
      </View>

      <View className="gap-1.5">
        <Text className="font-t3-medium text-foreground-muted text-xs">
          {gt`Choose Feishu or Lark`}
        </Text>
        <View className="flex-row gap-2">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Feishu`}
            accessibilityState={{
              selected: snapshot.region === "feishu",
              disabled: regionDisabled,
            }}
            disabled={regionDisabled}
            onPress={() => controller.setRegion("feishu")}
            testID="bot-lark-qr-region-feishu"
            className={cn(
              "min-h-11 flex-1 items-center justify-center rounded-full border px-3 active:opacity-75",
              snapshot.region === "feishu"
                ? "border-primary bg-subtle"
                : "border-border-subtle bg-card",
              regionDisabled && "opacity-50",
            )}
          >
            <Text className="font-t3-medium text-foreground text-sm">{gt`Feishu`}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Lark`}
            accessibilityState={{ selected: snapshot.region === "lark", disabled: regionDisabled }}
            disabled={regionDisabled}
            onPress={() => controller.setRegion("lark")}
            testID="bot-lark-qr-region-lark"
            className={cn(
              "min-h-11 flex-1 items-center justify-center rounded-full border px-3 active:opacity-75",
              snapshot.region === "lark"
                ? "border-primary bg-subtle"
                : "border-border-subtle bg-card",
              regionDisabled && "opacity-50",
            )}
          >
            <Text className="font-t3-medium text-foreground text-sm">{gt`Lark`}</Text>
          </Pressable>
        </View>
        <Text testID="bot-lark-qr-service" className="text-foreground-muted text-xs">
          {gt`Sign in with ${{ service }}.`}
        </Text>
      </View>

      {snapshot.phase === "idle" ? (
        <View className="gap-2" testID="bot-lark-qr-idle">
          <Text className="text-foreground-muted text-xs">
            {gt`Choose ${{ service }} or the other region, then show a QR code to create and connect a bot app.`}
          </Text>
          <Button label={gt`Show QR code`} tone="primary" onPress={() => void controller.start()} />
        </View>
      ) : null}

      {snapshot.phase === "starting" ? (
        <View testID="bot-lark-qr-starting">
          <Text
            accessibilityLiveRegion="polite"
            testID="bot-lark-qr-status"
            className="text-foreground-muted text-xs"
          >
            {gt`Creating a QR code for ${{ service }}…`}
          </Text>
        </View>
      ) : null}

      {snapshot.phase === "waiting" && qrUrl !== null ? (
        <View className="gap-3" testID="bot-lark-qr-waiting">
          <View className="items-center gap-2">
            <LarkQrCode value={qrUrl} label={gt`QR code to connect to ${{ service }}`} />
            <Text
              accessibilityLiveRegion="polite"
              testID="bot-lark-qr-status"
              className="text-center text-foreground-muted text-xs"
            >
              {gt`Scan with ${{ service }} to create the app. Expires in ${{ time: formatLarkQrCountdown(snapshot.remainingSec) }}.`}
            </Text>
          </View>

          {snapshot.domainSwitched ? (
            <View
              className="rounded-2xl border border-border-subtle bg-subtle p-3"
              testID="bot-lark-qr-domain-switch"
            >
              <Text accessibilityLiveRegion="polite" className="text-foreground text-xs">
                {gt`The server switched this sign-in to ${{ service }}. Keep scanning or get a new code.`}
              </Text>
            </View>
          ) : null}

          {snapshot.pollFailures > 0 ? (
            <Text
              accessibilityLiveRegion="polite"
              testID="bot-lark-qr-retrying"
              className="text-warning-foreground text-xs"
            >
              {gt`Could not check the connection. Retrying automatically.`}
            </Text>
          ) : null}

          <View className="gap-1.5 rounded-2xl border border-border-subtle bg-subtle p-3">
            <Text className="font-t3-bold text-foreground-muted text-xs">
              {gt`Sign-in link`.toUpperCase()}
            </Text>
            <Text selectable className="text-foreground text-xs">
              {qrUrl}
            </Text>
            <Text className="text-foreground-muted text-xs">
              {gt`Open the same link on this device, or share it with another device.`}
            </Text>
          </View>

          <View className="gap-2">
            <Button
              label={gt`Open in ${{ service }}`}
              tone="primary"
              onPress={() => openLink(qrUrl)}
            />
            <View className="flex-row gap-2">
              <View className="flex-1">
                <Button
                  label={copied ? gt`Copied` : gt`Copy link`}
                  fullWidth
                  onPress={() => copyLink(qrUrl)}
                />
              </View>
              <View className="flex-1">
                <Button label={gt`Share link`} fullWidth onPress={() => shareLink(qrUrl)} />
              </View>
            </View>
            <Button
              label={gt`Get a new code`}
              tone="text"
              onPress={() => void controller.start()}
            />
          </View>
        </View>
      ) : null}

      {snapshot.phase === "connected" ? (
        <View
          className="gap-2 rounded-2xl border border-border bg-subtle p-3"
          testID="bot-lark-qr-connected"
        >
          <View className="flex-row items-center gap-2">
            <View className="rounded-full bg-primary px-2.5 py-0.5">
              <Text className="font-t3-bold text-primary-foreground text-xs">{gt`Connected`}</Text>
            </View>
            {accountLabel === null ? null : (
              <Text className="text-foreground font-t3-medium text-sm">{accountLabel}</Text>
            )}
          </View>
          <Text accessibilityLiveRegion="polite" className="text-foreground-muted text-xs">
            {accountLabel === null
              ? gt`The bot app is active and connected.`
              : organization === null
                ? gt`${{ name: accountLabel }} is active in ${{ service }}.`
                : gt`${{ name: accountLabel }} from ${{ org: organization }} is active in ${{ service }}.`}
          </Text>
        </View>
      ) : null}

      {snapshot.phase === "pending_enable" ? (
        <View
          className="gap-2 rounded-2xl border border-warning-border bg-warning p-3"
          testID="bot-lark-qr-pending-enable"
        >
          <View className="flex-row items-center gap-2">
            <Text className="font-t3-bold text-warning-foreground text-xs">{gt`Needs enable`}</Text>
            {accountLabel === null ? null : (
              <Text className="text-warning-foreground text-sm font-t3-medium">{accountLabel}</Text>
            )}
          </View>
          <Text accessibilityLiveRegion="polite" className="text-warning-foreground text-xs">
            {organization === null
              ? gt`An organization admin still needs to enable ${{ name: accountLabel ?? service }} in ${{ service }} before anyone can message it.`
              : gt`An admin in ${{ org: organization }} still needs to enable ${{ name: accountLabel ?? service }} in ${{ service }} before anyone can message it.`}
          </Text>
          <Text className="text-warning-foreground/80 text-xs">
            {gt`The app is saved, but it is not active until it is enabled.`}
          </Text>
        </View>
      ) : null}

      {snapshot.phase === "pending_admin" ? (
        <View
          className="gap-2 rounded-2xl border border-warning-border bg-warning p-3"
          testID="bot-lark-qr-pending-admin"
        >
          <View className="flex-row items-center gap-2">
            <Text className="font-t3-bold text-warning-foreground text-xs">
              {gt`Needs admin approval`}
            </Text>
            {accountLabel === null ? null : (
              <Text className="text-warning-foreground text-sm font-t3-medium">{accountLabel}</Text>
            )}
          </View>
          <Text accessibilityLiveRegion="polite" className="text-warning-foreground text-xs">
            {organization === null
              ? gt`An organization admin still needs to approve ${{ name: accountLabel ?? service }} in ${{ service }}.`
              : gt`An admin in ${{ org: organization }} still needs to approve ${{ name: accountLabel ?? service }} in ${{ service }}.`}
          </Text>
          <Text className="text-warning-foreground/80 text-xs">
            {gt`The app is saved, but the bot is not fully available until approval completes.`}
          </Text>
        </View>
      ) : null}

      {snapshot.phase === "expired" ? (
        <View
          className="gap-2 rounded-2xl border border-warning-border bg-warning p-3"
          testID="bot-lark-qr-expired"
        >
          <Text accessibilityLiveRegion="polite" className="text-warning-foreground text-xs">
            {gt`This QR code expired. Get a new code to try again.`}
          </Text>
          <Button
            label={gt`Get a new code`}
            tone="secondary"
            onPress={() => void controller.start()}
          />
        </View>
      ) : null}

      {snapshot.phase === "denied" ? (
        <View
          className="gap-2 rounded-2xl border border-danger-border bg-danger p-3"
          testID="bot-lark-qr-denied"
        >
          <Text accessibilityRole="alert" className="font-t3-medium text-danger-foreground text-sm">
            {gt`Sign-in canceled`}
          </Text>
          <Text className="text-danger-foreground text-xs">
            {gt`Sign-in was canceled in ${{ service }}. Scan again or set up manually.`}
          </Text>
          <Button label={gt`Try again`} tone="secondary" onPress={() => void controller.start()} />
        </View>
      ) : null}

      {snapshot.phase === "error" ? (
        <View
          className="gap-2 rounded-2xl border border-danger-border bg-danger p-3"
          testID="bot-lark-qr-error"
        >
          <Text accessibilityRole="alert" className="font-t3-medium text-danger-foreground text-sm">
            {snapshot.errorCode === "invalid_link"
              ? gt`Invalid sign-in link`
              : gt`Could not connect to ${{ service }}`}
          </Text>
          <Text className="text-danger-foreground text-xs">
            {snapshot.errorCode === "invalid_link"
              ? gt`The server returned a link that is not an official ${{ service }} sign-in page. Use manual setup instead.`
              : gt`Check your connection and try again.`}
          </Text>
          {snapshot.errorCode !== "invalid_link" && snapshot.errorMessage !== null ? (
            <Text selectable className="text-danger-foreground text-xs">
              {snapshot.errorMessage}
            </Text>
          ) : null}
          <Button label={gt`Try again`} tone="secondary" onPress={() => void controller.start()} />
        </View>
      ) : null}

      <View className="border-t border-border-subtle pt-3">
        <Button label={gt`Set up manually`} tone="text" size="compact" onPress={openManualSetup} />
      </View>
    </View>
  );
}
