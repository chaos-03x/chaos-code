import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotOfferId } from "@t3tools/contracts/botMcp";
import type { BotOfferTemplateView } from "@t3tools/contracts/bots";
import {
  BOT_OFFER_OPERATE_SCOPE,
  BOT_OFFER_READ_SCOPE,
  type BotOfferOpenTarget,
  type BotOfferStore,
  type BotOfferSnapshot,
  resolveBotTemplatePreview,
} from "@t3tools/client-runtime/bots";
import { useAtomValue } from "@effect/atom-react";
import { T, Var, useGT, useMessages } from "gt-react";
import {
  BotIcon,
  CheckIcon,
  CircleAlertIcon,
  ClockIcon,
  PencilIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  ServerIcon,
} from "lucide-react";
import { useEffect, useId, useSyncExternalStore, type ReactNode } from "react";
import { useEnvironmentScope } from "~/state/session";
import { environmentPresentations } from "~/state/presentation";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { WorkLogRow } from "../chat/WorkLog";
import { getBotOfferStore } from "./BotOfferCardRpc";
import { BotStatusDotText } from "./botPanelPrimitives";
import { useBotsStore } from "./useBotsController";

const MAX_DRAFT_NAME_LENGTH = 128;
const MAX_DRAFT_PURPOSE_LENGTH = 2000;
const NO_CONNECTION_PHASE = null;

export interface BotOfferCardProps {
  readonly environmentId: EnvironmentId;
  readonly offerId: BotOfferId;
  /** The legacy plain system_notice row when the offer cannot be loaded or is not permitted. */
  readonly fallback: ReactNode;
  readonly onOpenBot?: ((target: BotOfferOpenTarget) => void) | undefined;
  readonly store?: BotOfferStore | undefined;
}

/** Whether the connection's session grants each Bot offer scope, fail-closed while loading. */
export function useBotOfferScopes(environmentId: EnvironmentId) {
  const canRead = useEnvironmentScope(environmentId, BOT_OFFER_READ_SCOPE);
  const canOperate = useEnvironmentScope(environmentId, BOT_OFFER_OPERATE_SCOPE);
  return { canRead, canOperate };
}

export function BotOfferCard(props: BotOfferCardProps) {
  const { environmentId, offerId, fallback } = props;
  const { canRead, canOperate } = useBotOfferScopes(environmentId);
  const store = props.store ?? getBotOfferStore();
  const controller = store.controller(environmentId, offerId);
  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  const connectionPhase = useAtomValue(
    environmentPresentations.presentationAtom(environmentId),
    (presentation) => presentation?.connection.phase ?? NO_CONNECTION_PHASE,
  );
  const usesDefaultStore = props.store === undefined;
  const syncTargetsEnvironment = useBotsStore(
    (state) => state.controller.environmentId === environmentId,
  );
  const ownerWindow = useOwnerWindow();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- retains the shared bot changes poller while a Bot offer timeline is mounted
  useEffect(() => {
    if (!usesDefaultStore || !canRead || !syncTargetsEnvironment) return;
    const stop = useBotsStore.getState().startBotChangesSync();
    const pollNow = () => {
      void useBotsStore.getState().pollBotChanges();
    };
    ownerWindow.addEventListener("focus", pollNow);
    ownerWindow.addEventListener("online", pollNow);
    return () => {
      stop();
      ownerWindow.removeEventListener("focus", pollNow);
      ownerWindow.removeEventListener("online", pollNow);
    };
  }, [canRead, ownerWindow, syncTargetsEnvironment, usesDefaultStore]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors this connection's scopes into the shared offer controller
  useEffect(() => {
    controller.setAccess({ canRead, canOperate });
  }, [controller, canRead, canOperate]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches fresh server status when the card mounts or read permission returns
  useEffect(() => {
    if (!canRead) return;
    void controller.refresh();
  }, [controller, canRead]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes authoritative offer state after the environment reconnects
  useEffect(() => {
    if (connectionPhase !== "connected" || !canRead) return;
    void controller.refresh();
  }, [connectionPhase, controller, canRead]);

  if (!canRead) return fallback;
  if (snapshot.phase === "fallback") return fallback;
  if (snapshot.phase === "loading") {
    return (
      <WorkLogRow
        data-v2-item-type="system_notice"
        icon={<Spinner size="sm" tone="muted" />}
        label={
          <span className="text-sm text-muted-foreground">
            <T>Loading Bot suggestion…</T>
          </span>
        }
      />
    );
  }
  if (snapshot.phase === "dismissed") {
    return (
      <WorkLogRow
        data-v2-item-type="system_notice"
        icon={<BotIcon aria-hidden className="size-4 text-icon-muted" />}
        label={
          <span className="text-sm text-muted-foreground">
            <T>Bot suggestion dismissed</T>
          </span>
        }
      />
    );
  }
  if (snapshot.phase === "created") {
    return snapshot.canOpenBot && snapshot.openBot !== null ? (
      <CreatedBotCard snapshot={snapshot} onOpenBot={props.onOpenBot} />
    ) : (
      <WorkLogRow
        data-v2-item-type="system_notice"
        icon={<BotIcon aria-hidden className="size-4 text-icon-muted" />}
        label={
          <span className="text-sm text-muted-foreground">
            <T>Bot was created, but it is no longer available</T>
          </span>
        }
      />
    );
  }
  if (snapshot.offer === null) return fallback;
  return <OpenBotOfferCard snapshot={snapshot} controller={controller} canOperate={canOperate} />;
}

function CreatedBotCard({
  snapshot,
  onOpenBot,
}: {
  readonly snapshot: BotOfferSnapshot;
  readonly onOpenBot: BotOfferCardProps["onOpenBot"];
}) {
  const gt = useGT();
  const offer = snapshot.offer;
  const target = snapshot.openBot;
  if (offer === null || target === null) return null;
  const open = () => {
    if (onOpenBot !== undefined) {
      onOpenBot(target);
      return;
    }
    void useBotsStore.getState().selectBotInEnvironment(target.environmentId, target.botId);
  };
  return (
    <div
      data-v2-item-type="system_notice"
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-success/32 bg-success/4 p-4"
    >
      <div className="flex min-w-0 items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center">
          <CheckIcon aria-hidden className="size-5 text-success-foreground" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <p className="text-xs font-medium text-success-foreground">
            <T>Bot created</T>
          </p>
          <p dir="auto" className="truncate text-sm font-semibold text-foreground">
            {offer.proposal.name}
          </p>
          <p dir="auto" className="line-clamp-2 text-sm text-muted-foreground">
            {offer.proposal.purpose}
          </p>
          <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            <ServerIcon aria-hidden className="size-3.5 shrink-0" />
            <T>
              Target host: <Var>{offer.destination.label}</Var>
            </T>
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          className="shrink-0"
          aria-label={gt`Open Bot ${{ name: offer.proposal.name }}`}
          onClick={open}
        >
          <T>Open Bot</T>
        </Button>
      </div>
    </div>
  );
}

function OpenBotOfferCard({
  snapshot,
  controller,
  canOperate,
}: {
  readonly snapshot: BotOfferSnapshot;
  readonly controller: ReturnType<BotOfferStore["controller"]>;
  readonly canOperate: boolean;
}) {
  const gt = useGT();
  const nameId = useId();
  const purposeId = useId();
  const issuesId = useId();
  const offer = snapshot.offer;
  if (offer === null) return null;
  const preview = snapshot.preview;
  const proposal = preview?.proposal ?? offer.proposal;
  const destination = preview?.destination ?? offer.destination;
  const template = preview?.template ?? null;
  const issues = snapshot.previewStale ? [] : (preview?.issues ?? []);
  const issuesForField = (field: "name" | "purpose") =>
    issues.filter((issue) => issue.field === field);
  const pendingAction = snapshot.pendingAction;
  const uncertainAction = snapshot.uncertainAction;
  const busy = pendingAction !== null;
  const pending = busy || uncertainAction !== null;
  const canConfirm =
    canOperate &&
    !pending &&
    preview !== null &&
    preview.state === "open" &&
    preview.canConfirm &&
    preview.previewDigest !== null &&
    preview.issues.length === 0 &&
    !snapshot.previewStale;

  const confirm = () => {
    if (!canConfirm) return;
    void controller.confirm();
  };
  const dismiss = () => {
    if (!canOperate || pending || snapshot.editing) return;
    void controller.dismiss();
  };

  return (
    <div
      data-v2-item-type="system_notice"
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-border/60 bg-card p-4"
    >
      <div className="flex min-w-0 items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center">
          <BotIcon aria-hidden className="size-5 text-foreground" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="text-xs font-medium text-muted-foreground">
            <T>New Bot suggestion</T>
          </p>
          <p dir="auto" className="truncate text-base font-semibold text-foreground">
            {proposal.name}
          </p>
          <p className="truncate text-xs text-muted-foreground">
            <T>
              Suggested by <Var>{offer.proposer.botName}</Var>
            </T>
          </p>
        </div>
      </div>

      {snapshot.editing ? (
        <div className="flex min-w-0 flex-col gap-3">
          <div className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor={nameId}>
              <T>Bot name</T>
            </Label>
            <Input
              id={nameId}
              value={snapshot.draft.name}
              maxLength={MAX_DRAFT_NAME_LENGTH}
              disabled={busy || uncertainAction !== null}
              aria-invalid={issuesForField("name").length > 0}
              aria-describedby={issues.length > 0 ? issuesId : undefined}
              onChange={(event) => controller.setDraftName(event.currentTarget.value)}
            />
          </div>
          <div className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor={purposeId}>
              <T>Purpose</T>
            </Label>
            <Textarea
              id={purposeId}
              rows={3}
              value={snapshot.draft.purpose}
              maxLength={MAX_DRAFT_PURPOSE_LENGTH}
              disabled={busy || uncertainAction !== null}
              aria-invalid={issuesForField("purpose").length > 0}
              aria-describedby={issues.length > 0 ? issuesId : undefined}
              onChange={(event) => controller.setDraftPurpose(event.currentTarget.value)}
            />
          </div>
        </div>
      ) : (
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-xs font-medium text-muted-foreground">
            <T>Purpose</T>
          </span>
          <p dir="auto" className="whitespace-pre-wrap wrap-anywhere text-sm text-foreground">
            {proposal.purpose}
          </p>
        </div>
      )}

      <p className="flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
        <ServerIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate">
          <T>
            Target host: <Var>{destination.label}</Var>
          </T>
        </span>
      </p>

      {template !== null ? <TemplateDetails template={template} /> : null}

      {issues.length > 0 ? (
        <Alert variant="error" size="compact" id={issuesId}>
          <CircleAlertIcon aria-hidden />
          <AlertDescription>
            <ul className="flex list-disc flex-col gap-0.5 pl-4">
              {issues.map((issue) => (
                <li key={`${issue.code}:${issue.field ?? ""}:${issue.message}`} dir="auto">
                  {issue.message}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}

      {snapshot.previewMismatch ? (
        <Alert variant="warning" size="compact" data-testid="bot-offer-preview-mismatch">
          <CircleAlertIcon aria-hidden />
          <AlertDescription>
            <T>The preview changed on the server. Review the latest preview, then create again.</T>
          </AlertDescription>
        </Alert>
      ) : null}

      {uncertainAction !== null ? (
        <Alert variant="warning" size="compact" data-testid="bot-offer-uncertain">
          <CircleAlertIcon aria-hidden />
          <AlertDescription>
            {uncertainAction === "confirm" ? (
              <T>
                The connection dropped before we knew whether the Bot was created. Check the current
                status or retry; a retry keeps the same request.
              </T>
            ) : (
              <T>
                The connection dropped before we knew whether the suggestion was dismissed. Check
                the current status or retry; a retry keeps the same request.
              </T>
            )}
            <div className="mt-2 flex flex-wrap gap-1.5">
              <Button
                type="button"
                size="xs"
                variant="ghost-muted"
                disabled={!canOperate || snapshot.previewPending}
                onClick={() => void controller.retry()}
              >
                <RotateCcwIcon aria-hidden />
                <T>Retry</T>
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost-muted"
                onClick={() => void controller.refresh()}
              >
                <T>Check status</T>
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      ) : snapshot.error !== null && snapshot.phase === "open" ? (
        <Alert variant="error" size="compact">
          <CircleAlertIcon aria-hidden />
          <AlertDescription dir="auto">{snapshot.error.message}</AlertDescription>
        </Alert>
      ) : null}

      {!canOperate ? (
        <p className="text-xs text-muted-foreground">
          <T>Read-only connection.</T>
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        {snapshot.editing ? (
          <>
            <Button
              type="button"
              size="sm"
              disabled={pending}
              onClick={() => void controller.previewDraft()}
            >
              {snapshot.previewPending ? <Spinner size="xs" /> : <RefreshCwIcon aria-hidden />}
              <T>Preview changes</T>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={pending || snapshot.previewPending}
              onClick={() => void controller.cancelEdit()}
            >
              <T>Cancel</T>
            </Button>
          </>
        ) : null}
        {canOperate ? (
          <Button
            type="button"
            size="sm"
            variant={snapshot.editing ? "secondary" : "default"}
            disabled={!canConfirm || busy}
            onClick={confirm}
          >
            {pendingAction === "confirm" ? <Spinner size="xs" /> : null}
            {pendingAction === "confirm" ? <T>Creating Bot…</T> : <T>Create Bot</T>}
          </Button>
        ) : null}
        {canOperate && !snapshot.editing ? (
          <>
            <Button
              type="button"
              size="sm"
              variant="ghost-muted"
              disabled={pending || snapshot.previewPending}
              onClick={() => controller.startEdit()}
            >
              <PencilIcon aria-hidden />
              <T>Edit</T>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost-muted"
              aria-label={gt`Dismiss Bot suggestion`}
              disabled={pending}
              onClick={dismiss}
            >
              {pendingAction === "dismiss" ? <Spinner size="xs" /> : null}
              {pendingAction === "dismiss" ? <T>Dismissing…</T> : <T>Dismiss</T>}
            </Button>
          </>
        ) : null}
      </div>
      {!canOperate || canConfirm || snapshot.editing || pending ? null : snapshot.previewPending ||
        snapshot.loading ? (
        <p className="text-xs text-muted-foreground">
          <T>Updating the preview…</T>
        </p>
      ) : snapshot.previewStale ? (
        <p className="text-xs text-muted-foreground">
          <T>Update the preview first.</T>
        </p>
      ) : null}
    </div>
  );
}

function TemplateDetails({ template }: { readonly template: BotOfferTemplateView }) {
  const resolve = useMessages();
  const preview = resolveBotTemplatePreview(
    template.templateId,
    {
      name: template.name,
      line: template.line,
      firstChat: template.firstChat,
      needsSetup: template.needsSetup,
      skills: template.skills,
      schedules: template.schedules,
    },
    resolve,
  );
  return (
    <div className="flex min-w-0 flex-col gap-2 border-t border-border/50 pt-2.5">
      <div className="flex min-w-0 flex-col gap-0.5">
        <p className="truncate text-xs font-medium text-foreground">
          <T>
            Template: <Var>{preview.name}</Var>
          </T>
        </p>
        {preview.line.trim().length > 0 ? (
          <p dir="auto" className="text-xs text-muted-foreground">
            {preview.line}
          </p>
        ) : null}
      </div>
      {preview.needsSetup !== null ? (
        <p dir="auto" className="text-xs text-muted-foreground">
          <T>
            Setup needed: <Var>{preview.needsSetup}</Var>
          </T>
        </p>
      ) : null}
      {preview.skills.length > 0 ? (
        <div className="flex min-w-0 flex-col gap-1">
          <p className="text-xs font-medium text-muted-foreground">
            <T>Skills</T>
          </p>
          <div className="flex flex-wrap gap-1">
            {preview.skills.map((skill) => (
              <span
                key={skill.id}
                className="rounded bg-muted/50 px-1.5 py-0.5 text-2xs text-muted-foreground"
              >
                {skill.label}
              </span>
            ))}
          </div>
        </div>
      ) : null}
      {preview.schedules.length > 0 ? (
        <div className="flex min-w-0 flex-col gap-1">
          <p className="flex items-center gap-1 text-xs font-medium text-muted-foreground">
            <ClockIcon aria-hidden className="size-3.5" />
            <T>Paused schedules</T>
          </p>
          <ul className="flex min-w-0 flex-col gap-1">
            {preview.schedules.map((schedule) => (
              <li
                key={schedule.id ?? `${schedule.when}:${schedule.what}`}
                className="flex min-w-0 flex-wrap items-baseline gap-1.5 text-xs text-muted-foreground"
              >
                <BotStatusDotText tone="muted" className="shrink-0">
                  <T>Paused</T>
                </BotStatusDotText>
                <span dir="auto" className="min-w-0">
                  <T>
                    <Var>{schedule.when}</Var>: <Var>{schedule.what}</Var>
                  </T>
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {preview.firstChat !== null ? (
        <p dir="auto" className="text-xs text-muted-foreground">
          <T>
            First chat: <Var>{preview.firstChat}</Var>
          </T>
        </p>
      ) : null}
    </div>
  );
}
