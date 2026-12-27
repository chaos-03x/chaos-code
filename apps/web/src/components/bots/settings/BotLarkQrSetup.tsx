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
import { useGT } from "gt-react";
import {
  CheckIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  ClockIcon,
  CopyIcon,
  ExternalLinkIcon,
  InfoIcon,
  QrCodeIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { cn } from "~/lib/utils";
import { Alert, AlertDescription, AlertTitle } from "../../ui/alert";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { QRCodeSvg } from "../../ui/qr-code";
import { Spinner } from "../../ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "../../ui/toggle-group";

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
  readonly className?: string | undefined;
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
  const { copyToClipboard, isCopied } = useCopyToClipboard({ timeout: 2000 });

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
  const openManualSetup = () => {
    controller.cancel();
    props.onManualSetup();
  };

  return (
    <section
      data-testid="bot-lark-qr-setup"
      data-phase={snapshot.phase}
      data-region={snapshot.region}
      aria-busy={snapshot.phase === "starting" || undefined}
      className={cn(
        "flex flex-col gap-3 rounded-lg border border-border/80 bg-background/50 p-3",
        props.className,
      )}
    >
      <div className="flex items-start gap-2.5">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
          <QrCodeIcon aria-hidden className="size-4" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h3 className="font-medium text-sm">{gt`Set up Feishu or Lark`}</h3>
          <p className="text-muted-foreground text-2xs">
            {gt`Scan a QR code to create a bot app, or set up manually with app credentials.`}
          </p>
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-muted-foreground text-2xs">{gt`Choose Feishu or Lark`}</span>
        <ToggleGroup
          aria-label={gt`Choose Feishu or Lark`}
          value={[snapshot.region]}
          onValueChange={(values) => {
            const next = values[0];
            if (next === "feishu" || next === "lark") controller.setRegion(next);
          }}
        >
          <ToggleGroupItem
            value="feishu"
            disabled={snapshot.phase === "starting"}
            data-testid="bot-lark-qr-region-feishu"
          >
            {gt`Feishu`}
          </ToggleGroupItem>
          <ToggleGroupItem
            value="lark"
            disabled={snapshot.phase === "starting"}
            data-testid="bot-lark-qr-region-lark"
          >
            {gt`Lark`}
          </ToggleGroupItem>
        </ToggleGroup>
        <span className="text-muted-foreground text-2xs" data-testid="bot-lark-qr-service">
          {gt`Sign in with ${{ service }}.`}
        </span>
      </div>

      {snapshot.phase === "idle" ? (
        <div className="flex flex-col gap-2" data-testid="bot-lark-qr-idle">
          <p className="text-muted-foreground text-xs">
            {gt`Choose ${{ service }} or the other region, then show a QR code to create and connect a bot app.`}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              data-testid="bot-lark-qr-start"
              onClick={() => void controller.start()}
            >
              <QrCodeIcon />
              {gt`Show QR code`}
            </Button>
          </div>
        </div>
      ) : null}

      {snapshot.phase === "starting" ? (
        <div
          role="status"
          aria-live="polite"
          className="flex items-center gap-2 text-muted-foreground text-xs"
          data-testid="bot-lark-qr-status"
        >
          <Spinner size="xs" />
          <span>{gt`Creating a QR code for ${{ service }}…`}</span>
        </div>
      ) : null}

      {snapshot.phase === "waiting" && qrUrl !== null ? (
        <div className="flex flex-col gap-3" data-testid="bot-lark-qr-waiting">
          <div className="flex flex-col items-center gap-2">
            <div className="rounded-lg bg-white p-2" data-testid="bot-lark-qr-code">
              <QRCodeSvg
                value={qrUrl}
                size={184}
                level="M"
                marginSize={1}
                title={gt`QR code to connect to ${{ service }}`}
              />
            </div>
            <p
              role="status"
              aria-live="polite"
              className="text-center text-muted-foreground text-xs"
              data-testid="bot-lark-qr-status"
            >
              {gt`Scan with ${{ service }} to create the app. Expires in ${{ time: formatLarkQrCountdown(snapshot.remainingSec) }}.`}
            </p>
          </div>

          {snapshot.domainSwitched ? (
            <Alert variant="info" size="compact" data-testid="bot-lark-qr-domain-switch">
              <InfoIcon />
              <AlertDescription>
                {gt`The server switched this sign-in to ${{ service }}. Keep scanning or get a new code.`}
              </AlertDescription>
            </Alert>
          ) : null}

          {snapshot.pollFailures > 0 ? (
            <p role="status" className="text-warning text-2xs" data-testid="bot-lark-qr-retrying">
              {gt`Could not check the connection. Retrying automatically.`}
            </p>
          ) : null}

          <div className="flex flex-col gap-1">
            <Label htmlFor="bot-lark-qr-link">{gt`Sign-in link`}</Label>
            <Input
              id="bot-lark-qr-link"
              size="compact"
              font="mono"
              readOnly
              value={qrUrl}
              aria-label={gt`Sign-in link`}
              data-testid="bot-lark-qr-link"
            />
            <p className="text-muted-foreground text-2xs">
              {gt`Scan the QR code in ${{ service }} or open the same link on this device.`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              render={<a href={qrUrl} target="_blank" rel="noopener noreferrer" />}
              data-testid="bot-lark-qr-open"
            >
              <ExternalLinkIcon />
              {gt`Open in browser`}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="bot-lark-qr-copy"
              onClick={() => copyToClipboard(qrUrl, undefined)}
            >
              {isCopied ? <CheckIcon /> : <CopyIcon />}
              {isCopied ? gt`Copied` : gt`Copy link`}
            </Button>
            <Button
              type="button"
              variant="ghost-muted"
              size="sm"
              data-testid="bot-lark-qr-new"
              onClick={() => void controller.start()}
            >
              <RefreshCwIcon />
              {gt`Get a new code`}
            </Button>
          </div>
        </div>
      ) : null}

      {snapshot.phase === "connected" ? (
        <Alert variant="success" size="compact" role="status" data-testid="bot-lark-qr-connected">
          <CircleCheckIcon />
          <AlertTitle>{gt`Connected`}</AlertTitle>
          <AlertDescription>
            {accountLabel === null
              ? gt`The bot app is active and connected.`
              : organization === null
                ? gt`${{ name: accountLabel }} is active in ${{ service }}.`
                : gt`${{ name: accountLabel }} from ${{ org: organization }} is active in ${{ service }}.`}
          </AlertDescription>
        </Alert>
      ) : null}

      {snapshot.phase === "pending_enable" ? (
        <Alert
          variant="warning"
          size="compact"
          role="status"
          data-testid="bot-lark-qr-pending-enable"
        >
          <TriangleAlertIcon />
          <AlertTitle>{gt`Needs enable`}</AlertTitle>
          <AlertDescription>
            {organization === null
              ? gt`An organization admin still needs to enable ${{ name: accountLabel ?? service }} in ${{ service }} before anyone can message it.`
              : gt`An admin in ${{ org: organization }} still needs to enable ${{ name: accountLabel ?? service }} in ${{ service }} before anyone can message it.`}
            <span className="text-2xs">
              {gt`The app is saved, but it is not active until it is enabled.`}
            </span>
          </AlertDescription>
        </Alert>
      ) : null}

      {snapshot.phase === "pending_admin" ? (
        <Alert
          variant="warning"
          size="compact"
          role="status"
          data-testid="bot-lark-qr-pending-admin"
        >
          <TriangleAlertIcon />
          <AlertTitle>{gt`Needs admin approval`}</AlertTitle>
          <AlertDescription>
            {organization === null
              ? gt`An organization admin still needs to approve ${{ name: accountLabel ?? service }} in ${{ service }}.`
              : gt`An admin in ${{ org: organization }} still needs to approve ${{ name: accountLabel ?? service }} in ${{ service }}.`}
            <span className="text-2xs">
              {gt`The app is saved, but the bot is not fully available until approval completes.`}
            </span>
          </AlertDescription>
        </Alert>
      ) : null}

      {snapshot.phase === "expired" ? (
        <div className="flex flex-col gap-2" data-testid="bot-lark-qr-expired">
          <Alert variant="warning" size="compact" role="status">
            <ClockIcon />
            <AlertDescription>
              {gt`This QR code expired. Get a new code to try again.`}
            </AlertDescription>
          </Alert>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              data-testid="bot-lark-qr-new"
              onClick={() => void controller.start()}
            >
              <RefreshCwIcon />
              {gt`Get a new code`}
            </Button>
          </div>
        </div>
      ) : null}

      {snapshot.phase === "denied" ? (
        <div className="flex flex-col gap-2" data-testid="bot-lark-qr-denied">
          <Alert variant="error" size="compact">
            <CircleAlertIcon />
            <AlertTitle>{gt`Sign-in canceled`}</AlertTitle>
            <AlertDescription>
              {gt`Sign-in was canceled in ${{ service }}. Scan again or set up manually.`}
            </AlertDescription>
          </Alert>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              data-testid="bot-lark-qr-retry"
              onClick={() => void controller.start()}
            >
              <RefreshCwIcon />
              {gt`Try again`}
            </Button>
          </div>
        </div>
      ) : null}

      {snapshot.phase === "error" ? (
        <div className="flex flex-col gap-2" data-testid="bot-lark-qr-error">
          <Alert variant="error" size="compact">
            <CircleAlertIcon />
            <AlertTitle>
              {snapshot.errorCode === "invalid_link"
                ? gt`Invalid sign-in link`
                : gt`Could not connect to ${{ service }}`}
            </AlertTitle>
            <AlertDescription>
              {snapshot.errorCode === "invalid_link" ? (
                gt`The server returned a link that is not an official ${{ service }} sign-in page. Use manual setup instead.`
              ) : (
                <>
                  <span>{gt`Check your connection and try again.`}</span>
                  {snapshot.errorMessage === null ? null : (
                    <span className="break-words text-2xs">{snapshot.errorMessage}</span>
                  )}
                </>
              )}
            </AlertDescription>
          </Alert>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              data-testid="bot-lark-qr-retry"
              onClick={() => void controller.start()}
            >
              <RefreshCwIcon />
              {gt`Try again`}
            </Button>
          </div>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2 border-border/60 border-t pt-2">
        <Button
          type="button"
          size="micro"
          variant="ghost-muted"
          data-testid="bot-lark-qr-manual"
          onClick={openManualSetup}
        >
          {gt`Set up manually`}
        </Button>
      </div>
    </section>
  );
}
