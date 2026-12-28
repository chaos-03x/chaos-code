import { useAtomValue } from "@effect/atom-react";
import {
  BOT_OFFER_OPERATE_SCOPE,
  BOT_OFFER_READ_SCOPE,
  type BotOfferOpenTarget,
  type BotOfferSnapshot,
  type BotOfferStore,
} from "@t3tools/client-runtime/bots";
import type { BotOfferId } from "@t3tools/contracts/botMcp";
import type { BotOfferTemplateView } from "@t3tools/contracts/bots";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useNavigation } from "@react-navigation/native";
import { T, Var, useGT } from "gt-react-native";
import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { View } from "react-native";

import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { Notice } from "../../components/ui/Notice";
import { environmentPresentations } from "../../state/presentation";
import { useEnvironmentScope } from "../../state/session";
import { botHomeRouteTarget } from "../bots/botLogic";
import { useBotFocusAndForeground } from "../bots/useBotFocusAndForeground";
import { useBotChangesSync } from "../bots/useMobileBots";
import { getBotOfferStore } from "./BotOfferCardRpc";

const MAX_DRAFT_NAME_LENGTH = 128;
const MAX_DRAFT_PURPOSE_LENGTH = 2000;
const NO_CONNECTION_PHASE = null;

export interface BotOfferCardProps {
  readonly environmentId: EnvironmentId;
  readonly offerId: BotOfferId;
  /** The legacy plain system_notice row when the offer cannot load or is not permitted. */
  readonly fallback: ReactNode;
  readonly onOpenBot?: ((target: BotOfferOpenTarget) => void) | undefined;
  readonly store?: BotOfferStore | undefined;
}

export function useBotOfferScopes(environmentId: EnvironmentId) {
  const canRead = useEnvironmentScope(environmentId, BOT_OFFER_READ_SCOPE);
  const canOperate = useEnvironmentScope(environmentId, BOT_OFFER_OPERATE_SCOPE);
  return { canRead, canOperate };
}

export function BotOfferCard(props: BotOfferCardProps) {
  const { environmentId, offerId, fallback } = props;
  const { canRead, canOperate } = useBotOfferScopes(environmentId);
  const focused = useBotFocusAndForeground();
  const usesDefaultStore = props.store === undefined;
  useBotChangesSync(environmentId, focused && canRead && usesDefaultStore);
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

  if (!canRead || snapshot.phase === "fallback") return fallback;
  if (snapshot.phase === "loading") {
    return <QuietBotOfferRow loading />;
  }
  if (snapshot.phase === "dismissed") {
    return <QuietBotOfferRow view="dismissed" />;
  }
  if (snapshot.phase === "created") {
    return snapshot.canOpenBot && snapshot.openBot !== null ? (
      <CreatedBotCard snapshot={snapshot} onOpenBot={props.onOpenBot} />
    ) : (
      <QuietBotOfferRow view="deleted" />
    );
  }
  if (snapshot.offer === null) return fallback;
  return <OpenBotOfferCard snapshot={snapshot} controller={controller} canOperate={canOperate} />;
}

function QuietBotOfferRow(props: {
  readonly loading?: boolean | undefined;
  readonly view?: "dismissed" | "deleted" | undefined;
}) {
  return (
    <View className="mb-3 min-h-9 flex-row items-center gap-2 px-1">
      <SymbolView
        name={props.loading === true ? "clock" : "robot"}
        size={13}
        tintColorClassName="accent-foreground-muted"
        type="monochrome"
      />
      <Text className="min-w-0 flex-1 font-sans text-sm text-foreground-muted" numberOfLines={2}>
        {props.loading === true ? (
          <T>Loading Bot suggestion…</T>
        ) : props.view === "dismissed" ? (
          <T>Bot suggestion dismissed</T>
        ) : (
          <T>Bot was created, but it is no longer available</T>
        )}
      </Text>
    </View>
  );
}

function OpenCreatedBotButton(props: {
  readonly target: BotOfferOpenTarget;
  readonly label: string;
  readonly accessibilityLabel?: string;
  readonly onOpenBot: BotOfferCardProps["onOpenBot"];
}) {
  if (props.onOpenBot !== undefined) {
    const onOpenBot = props.onOpenBot;
    return (
      <Button
        label={props.label}
        accessibilityLabel={props.accessibilityLabel}
        tone="primary"
        size="compact"
        onPress={() => onOpenBot(props.target)}
      />
    );
  }
  return (
    <NavigateToBotButton
      target={props.target}
      label={props.label}
      accessibilityLabel={props.accessibilityLabel}
    />
  );
}

function NavigateToBotButton(props: {
  readonly target: BotOfferOpenTarget;
  readonly label: string;
  readonly accessibilityLabel?: string;
}) {
  const navigation = useNavigation();
  return (
    <Button
      label={props.label}
      accessibilityLabel={props.accessibilityLabel}
      tone="primary"
      size="compact"
      onPress={() => {
        const route = botHomeRouteTarget(props.target.botId, props.target.environmentId);
        if (route !== null) navigation.navigate("BotHome", route);
      }}
    />
  );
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
  return (
    <View className="mb-3 gap-3 rounded-[20px] border border-border-subtle bg-card-alt p-4">
      <View className="flex-row items-start gap-3">
        <View className="size-9 shrink-0 items-center justify-center rounded-xl bg-subtle">
          <SymbolView
            name="checkmark"
            size={16}
            tintColorClassName="accent-success-foreground"
            type="monochrome"
          />
        </View>
        <View className="min-w-0 flex-1 gap-1">
          <Text className="font-t3-medium text-xs text-success-foreground">
            <T>Bot created</T>
          </Text>
          <Text
            className="font-t3-bold text-base text-foreground"
            numberOfLines={1}
            style={{ writingDirection: "auto" }}
          >
            {offer.proposal.name}
          </Text>
          <Text className="font-sans text-sm leading-5 text-foreground-muted" numberOfLines={2}>
            {offer.proposal.purpose}
          </Text>
          <Text className="font-sans text-xs text-foreground-muted" numberOfLines={1}>
            <T>
              Target host: <Var>{offer.destination.label}</Var>
            </T>
          </Text>
        </View>
        <OpenCreatedBotButton
          target={target}
          label={gt`Open Bot`}
          accessibilityLabel={gt`Open Bot ${{ name: offer.proposal.name }}`}
          onOpenBot={onOpenBot}
        />
      </View>
    </View>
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

  return (
    <View className="mb-3 gap-3 rounded-[20px] border border-border bg-card-alt p-4">
      <View className="flex-row items-start gap-3">
        <View className="size-9 shrink-0 items-center justify-center rounded-xl bg-subtle">
          <SymbolView
            name="robot"
            size={16}
            tintColorClassName="accent-foreground"
            type="monochrome"
          />
        </View>
        <View className="min-w-0 flex-1 gap-0.5">
          <Text className="font-t3-medium text-xs text-foreground-muted">
            <T>New Bot suggestion</T>
          </Text>
          <Text
            className="font-t3-bold text-base text-foreground"
            numberOfLines={1}
            style={{ writingDirection: "auto" }}
          >
            {proposal.name}
          </Text>
          <Text className="font-sans text-xs text-foreground-muted" numberOfLines={1}>
            <T>
              Suggested by <Var>{offer.proposer.botName}</Var>
            </T>
          </Text>
        </View>
      </View>

      {snapshot.editing ? (
        <View className="gap-3">
          <View className="gap-1.5">
            <Text className="font-t3-medium text-xs text-foreground-muted">
              <T>Bot name</T>
            </Text>
            <TextInput
              accessibilityLabel={gt`Bot name`}
              value={snapshot.draft.name}
              maxLength={MAX_DRAFT_NAME_LENGTH}
              editable={!busy && uncertainAction === null}
              onChangeText={(value) => controller.setDraftName(value)}
              autoCorrect={false}
              autoCapitalize="words"
            />
            {issuesForField("name").map((issue) => (
              <Text
                key={`${issue.code}:${issue.field ?? ""}:${issue.message}`}
                accessibilityLiveRegion="polite"
                className="font-sans text-xs text-danger-foreground"
              >
                {issue.message}
              </Text>
            ))}
          </View>
          <View className="gap-1.5">
            <Text className="font-t3-medium text-xs text-foreground-muted">
              <T>Purpose</T>
            </Text>
            <TextInput
              accessibilityLabel={gt`Purpose`}
              value={snapshot.draft.purpose}
              maxLength={MAX_DRAFT_PURPOSE_LENGTH}
              editable={!busy && uncertainAction === null}
              onChangeText={(value) => controller.setDraftPurpose(value)}
              multiline
              textAlignVertical="top"
              className="min-h-24"
            />
            {issuesForField("purpose").map((issue) => (
              <Text
                key={`${issue.code}:${issue.field ?? ""}:${issue.message}`}
                accessibilityLiveRegion="polite"
                className="font-sans text-xs text-danger-foreground"
              >
                {issue.message}
              </Text>
            ))}
          </View>
        </View>
      ) : (
        <View className="gap-1">
          <Text className="font-t3-medium text-xs text-foreground-muted">
            <T>Purpose</T>
          </Text>
          <Text
            selectable
            className="font-sans text-sm leading-5 text-foreground"
            style={{ writingDirection: "auto" }}
          >
            {proposal.purpose}
          </Text>
        </View>
      )}

      <View className="flex-row items-center gap-1.5">
        <SymbolView
          name="server.rack"
          size={13}
          tintColorClassName="accent-foreground-muted"
          type="monochrome"
        />
        <Text className="min-w-0 flex-1 font-sans text-sm text-foreground-muted" numberOfLines={1}>
          <T>
            Target host: <Var>{destination.label}</Var>
          </T>
        </Text>
      </View>

      {template !== null ? <TemplateDetails template={template} /> : null}

      {issues.length > 0 ? (
        <Notice tone="danger" message={issues.map((issue) => issue.message).join("\n")} />
      ) : null}

      {snapshot.previewMismatch ? (
        <Notice
          tone="warning"
          message={gt`The preview changed on the server. Review the latest preview, then create again.`}
        />
      ) : null}

      {uncertainAction !== null ? (
        <View className="gap-2">
          <Notice
            tone="warning"
            message={
              uncertainAction === "confirm"
                ? gt`The connection dropped before we knew whether the Bot was created. Check the current status or retry; a retry keeps the same request.`
                : gt`The connection dropped before we knew whether the suggestion was dismissed. Check the current status or retry; a retry keeps the same request.`
            }
          />
          <View className="flex-row flex-wrap gap-2">
            <Button
              label={gt`Retry`}
              tone="secondary"
              size="compact"
              icon="arrow.clockwise"
              disabled={!canOperate || snapshot.previewPending}
              onPress={() => void controller.retry()}
            />
            <Button
              label={gt`Check status`}
              tone="text"
              size="compact"
              onPress={() => void controller.refresh()}
            />
          </View>
        </View>
      ) : snapshot.error !== null && snapshot.phase === "open" ? (
        <Notice tone="danger" message={snapshot.error.message} />
      ) : null}

      {!canOperate ? (
        <Text className="font-sans text-xs text-foreground-muted">
          <T>View only. This connection cannot create or dismiss Bots.</T>
        </Text>
      ) : null}

      <View className="flex-row flex-wrap items-center gap-2">
        {snapshot.editing ? (
          <>
            <Button
              label={gt`Preview changes`}
              tone="secondary"
              size="compact"
              loading={snapshot.previewPending}
              disabled={pending}
              onPress={() => void controller.previewDraft()}
            />
            <Button
              label={gt`Cancel`}
              tone="text"
              size="compact"
              disabled={pending || snapshot.previewPending}
              onPress={() => void controller.cancelEdit()}
            />
          </>
        ) : null}
        {canOperate ? (
          <Button
            label={pendingAction === "confirm" ? gt`Creating Bot…` : gt`Create Bot`}
            tone="primary"
            size="compact"
            loading={pendingAction === "confirm"}
            disabled={!canConfirm || busy}
            onPress={() => {
              if (canConfirm) void controller.confirm();
            }}
          />
        ) : null}
        {canOperate && !snapshot.editing ? (
          <>
            <Button
              label={gt`Edit`}
              tone="secondary"
              size="compact"
              icon="pencil"
              disabled={pending || snapshot.previewPending}
              onPress={() => controller.startEdit()}
            />
            <Button
              label={pendingAction === "dismiss" ? gt`Dismissing…` : gt`Dismiss`}
              tone="text"
              size="compact"
              accessibilityLabel={gt`Dismiss Bot suggestion`}
              loading={pendingAction === "dismiss"}
              disabled={pending}
              onPress={() => {
                if (!pending && !snapshot.editing) void controller.dismiss();
              }}
            />
          </>
        ) : null}
      </View>
      {!canOperate || canConfirm || snapshot.editing || pending ? null : (
        <Text className="font-sans text-xs text-foreground-muted">
          {snapshot.previewPending || snapshot.loading ? (
            <T>Updating the preview…</T>
          ) : snapshot.previewStale ? (
            <T>Update the preview before creating the Bot.</T>
          ) : preview !== null && preview.issues.length === 0 ? (
            <T>Preview is not ready to confirm yet.</T>
          ) : null}
        </Text>
      )}
    </View>
  );
}

function TemplateDetails({ template }: { readonly template: BotOfferTemplateView }) {
  const gt = useGT();
  const schedules = template.schedules;
  return (
    <View className="gap-2 rounded-2xl border border-border-subtle bg-card p-3">
      <View className="gap-0.5">
        <Text className="font-t3-medium text-xs text-foreground" numberOfLines={1}>
          <T>
            Template: <Var>{template.name}</Var>
          </T>
        </Text>
        {template.line.trim().length > 0 ? (
          <Text className="font-sans text-xs leading-4 text-foreground-muted">{template.line}</Text>
        ) : null}
      </View>
      {template.needsSetup !== null && template.needsSetup.trim().length > 0 ? (
        <Text className="font-sans text-xs leading-4 text-foreground-muted">
          <T>
            Setup needed: <Var>{template.needsSetup}</Var>
          </T>
        </Text>
      ) : null}
      {template.skills.length > 0 ? (
        <View className="gap-1">
          <Text className="font-t3-medium text-xs text-foreground-muted">
            <T>Skills</T>
          </Text>
          <View className="flex-row flex-wrap gap-1.5">
            {template.skills.map((skill) => (
              <Chip key={skill} label={skill} size="small" />
            ))}
          </View>
        </View>
      ) : null}
      {schedules.length > 0 ? (
        <View className="gap-1">
          <Text className="font-t3-medium text-xs text-foreground-muted">
            <T>Paused schedules</T>
          </Text>
          {schedules.map((schedule) => (
            <View
              key={`${schedule.when}:${schedule.what}`}
              className="flex-row flex-wrap items-center gap-1.5"
            >
              <Chip label={gt`Paused`} size="small" />
              <Text className="min-w-0 flex-1 font-sans text-xs text-foreground-muted">
                <T>
                  <Var>{schedule.when}</Var>: <Var>{schedule.what}</Var>
                </T>
              </Text>
            </View>
          ))}
        </View>
      ) : null}
      {template.firstChat !== null && template.firstChat.trim().length > 0 ? (
        <Text className="font-sans text-xs leading-4 text-foreground-muted">
          <T>
            First chat: <Var>{template.firstChat}</Var>
          </T>
        </Text>
      ) : null}
    </View>
  );
}
