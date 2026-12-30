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
import { Linking, Share, View } from "react-native";
import Svg, { Path, Rect } from "react-native-svg";

import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../../components/ui/ListChoiceRow";
import { ListSection } from "../../../components/ui/ListSection";
import { BotNotice } from "./botSectionPrimitives";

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
      className="self-center overflow-hidden rounded-2xl bg-white p-2"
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
    void Share.share({ message: url }).catch(() => undefined);
  };
  const openManualSetup = () => {
    controller.cancel();
    props.onManualSetup();
  };
  const regionDisabled = snapshot.phase === "starting";

  return (
    <View testID={props.testID ?? "bot-lark-qr-setup"} className="gap-4">
      <ListSection
        title={gt`Choose Feishu or Lark`}
        separated
        footer={gt`Sign in with ${{ service }}. Scan a QR code to create a bot app, or set up manually with app credentials.`}
      >
        <ListChoiceRow
          label={gt`Feishu`}
          selected={snapshot.region === "feishu"}
          disabled={regionDisabled}
          onPress={() => controller.setRegion("feishu")}
        />
        <ListChoiceRow
          label={gt`Lark`}
          selected={snapshot.region === "lark"}
          disabled={regionDisabled}
          onPress={() => controller.setRegion("lark")}
        />
      </ListSection>

      {snapshot.phase === "idle" ? (
        <View className="gap-3" testID="bot-lark-qr-idle">
          <Text className="px-1 text-xs text-foreground-muted">
            {gt`Choose ${{ service }} or the other region, then show a QR code to create and connect a bot app.`}
          </Text>
          <Button
            label={gt`Show QR code`}
            tone="primary"
            fullWidth
            onPress={() => void controller.start()}
          />
        </View>
      ) : null}

      {snapshot.phase === "starting" ? (
        <View testID="bot-lark-qr-starting">
          <Text
            accessibilityLiveRegion="polite"
            testID="bot-lark-qr-status"
            className="px-1 text-foreground-muted text-xs"
          >
            {gt`Creating a QR code for ${{ service }}…`}
          </Text>
        </View>
      ) : null}

      {snapshot.phase === "waiting" && qrUrl !== null ? (
        <View className="gap-4" testID="bot-lark-qr-waiting">
          <ListSection title={gt`QR code`} separated>
            <View className="items-center gap-2 px-4 py-4">
              <LarkQrCode value={qrUrl} label={gt`QR code to connect to ${{ service }}`} />
              <Text
                accessibilityLiveRegion="polite"
                testID="bot-lark-qr-status"
                className="text-center text-foreground-muted text-xs"
              >
                {gt`Scan with ${{ service }} to create the app. Expires in ${{ time: formatLarkQrCountdown(snapshot.remainingSec) }}.`}
              </Text>
            </View>
          </ListSection>

          {snapshot.domainSwitched ? (
            <View testID="bot-lark-qr-domain-switch">
              <BotNotice
                message={gt`The server switched this sign-in to ${{ service }}. Keep scanning or get a new code.`}
              />
            </View>
          ) : null}

          {snapshot.pollFailures > 0 ? (
            <Text
              accessibilityLiveRegion="polite"
              testID="bot-lark-qr-retrying"
              className="px-1 text-warning-foreground text-xs"
            >
              {gt`Could not check the connection. Retrying automatically.`}
            </Text>
          ) : null}

          <ListSection
            title={gt`Sign-in link`}
            separated
            footer={gt`Open the same link on this device, or share it with another device. If the server link is not an official sign-in page, use manual setup instead.`}
          >
            <Text selectable className="px-4 py-3 text-xs text-foreground">
              {qrUrl}
            </Text>
            <ListActionRow
              icon={copied ? "checkmark" : "doc.on.doc"}
              label={copied ? gt`Copied` : gt`Copy link`}
              onPress={() => copyLink(qrUrl)}
            />
            <ListActionRow
              icon="arrow.clockwise"
              label={gt`Share link`}
              onPress={() => shareLink(qrUrl)}
            />
            <ListActionRow
              icon="arrow.clockwise"
              label={gt`Get a new code`}
              onPress={() => void controller.start()}
            />
          </ListSection>

          <Button
            label={gt`Open in ${{ service }}`}
            tone="primary"
            fullWidth
            onPress={() => openLink(qrUrl)}
          />
        </View>
      ) : null}

      {snapshot.phase === "connected" ? (
        <View testID="bot-lark-qr-connected">
          <ListSection
            title={gt`Connected`}
            footer={
              accountLabel === null
                ? gt`The bot app is active and connected.`
                : organization === null
                  ? gt`${{ name: accountLabel }} is active in ${{ service }}.`
                  : gt`${{ name: accountLabel }} from ${{ org: organization }} is active in ${{ service }}.`
            }
          >
            <Text accessibilityLiveRegion="polite" className="px-4 py-3 text-sm text-foreground">
              {gt`${{ name: accountLabel ?? service }} is connected.`}
            </Text>
          </ListSection>
        </View>
      ) : null}

      {snapshot.phase === "pending_enable" ? (
        <View className="gap-3" testID="bot-lark-qr-pending-enable">
          <BotNotice
            tone="warning"
            title={gt`Admin must enable`}
            message={
              organization === null
                ? gt`An organization admin still needs to enable ${{ name: accountLabel ?? service }} in ${{ service }} before anyone can message it. The app is saved, but it is not active until it is enabled.`
                : gt`An admin in ${{ org: organization }} still needs to enable ${{ name: accountLabel ?? service }} in ${{ service }} before anyone can message it. The app is saved, but it is not active until it is enabled.`
            }
          />
        </View>
      ) : null}

      {snapshot.phase === "pending_admin" ? (
        <View className="gap-3" testID="bot-lark-qr-pending-admin">
          <BotNotice
            tone="warning"
            title={gt`Needs approval`}
            message={
              organization === null
                ? gt`An organization admin still needs to approve ${{ name: accountLabel ?? service }} in ${{ service }}. The app is saved, but the bot is not fully available until approval completes.`
                : gt`An admin in ${{ org: organization }} still needs to approve ${{ name: accountLabel ?? service }} in ${{ service }}. The app is saved, but the bot is not fully available until approval completes.`
            }
          />
        </View>
      ) : null}

      {snapshot.phase === "expired" ? (
        <View className="gap-3" testID="bot-lark-qr-expired">
          <BotNotice
            tone="warning"
            message={gt`This QR code expired. Get a new code to try again.`}
          />
          <ListSection>
            <ListActionRow
              icon="arrow.clockwise"
              label={gt`Get a new code`}
              onPress={() => void controller.start()}
            />
          </ListSection>
        </View>
      ) : null}

      {snapshot.phase === "denied" ? (
        <View className="gap-3" testID="bot-lark-qr-denied">
          <BotNotice
            tone="danger"
            title={gt`Sign-in canceled`}
            message={gt`Sign-in was canceled in ${{ service }}. Scan again or set up manually.`}
          />
          <ListSection>
            <ListActionRow
              icon="arrow.clockwise"
              label={gt`Try again`}
              onPress={() => void controller.start()}
            />
          </ListSection>
        </View>
      ) : null}

      {snapshot.phase === "error" ? (
        <View className="gap-3" testID="bot-lark-qr-error">
          <BotNotice
            tone="danger"
            title={
              snapshot.errorCode === "invalid_link"
                ? gt`Invalid sign-in link`
                : gt`Could not connect to ${{ service }}`
            }
            message={
              snapshot.errorCode === "invalid_link"
                ? gt`The server returned a link that is not an official ${{ service }} sign-in page. Use manual setup instead.`
                : snapshot.errorMessage !== null
                  ? gt`Check your connection and try again. ${{ message: snapshot.errorMessage }}`
                  : gt`Check your connection and try again.`
            }
          />
          <ListSection>
            <ListActionRow
              icon="arrow.clockwise"
              label={gt`Try again`}
              onPress={() => void controller.start()}
            />
          </ListSection>
        </View>
      ) : null}

      <ListSection>
        <ListActionRow icon="pencil" label={gt`Set up manually`} onPress={openManualSetup} />
      </ListSection>
    </View>
  );
}
