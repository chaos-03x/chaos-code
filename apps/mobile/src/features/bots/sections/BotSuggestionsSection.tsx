import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { safeSuggestionLink, suggestionLinkLabel } from "@t3tools/client-runtime/bots";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Linking, View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListRowLayout } from "../../../components/ui/ListRowLayout";
import { ListSection } from "../../../components/ui/ListSection";
import { Notice } from "../../../components/ui/Notice";
import { useOpenThread } from "../../threads/thread-inspector-navigation";
import { botChatThreadState } from "../botLogic";
import type { BotChatView, BotSuggestionView, MobileBotHomeReturn } from "../useMobileBots";
import { errorMessage } from "./botSectionPrimitives";

export function SuggestionsSection(props: {
  readonly suggestions: ReadonlyArray<BotSuggestionView>;
  readonly environmentId: EnvironmentId | null;
  readonly homeChat: BotChatView | null;
  readonly onOpenHomeChat: MobileBotHomeReturn["openHomeChat"];
  readonly onAccept: MobileBotHomeReturn["acceptSuggestion"];
  readonly onDismiss: MobileBotHomeReturn["dismissSuggestion"];
}) {
  const gt = useGT();
  const openThread = useOpenThread();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [started, setStarted] = useState<{
    readonly title: string;
    readonly startedThreadId: ThreadId | null;
  } | null>(null);
  if (props.suggestions.length === 0) return null;

  const openStarted = async (startedThreadId: ThreadId | null) => {
    if (startedThreadId !== null && props.environmentId !== null) {
      openThread({
        environmentId: String(props.environmentId),
        threadId: String(startedThreadId),
      });
      return;
    }
    const currentTarget = botChatThreadState(props.homeChat).target;
    if (currentTarget !== null) {
      openThread({
        environmentId: String(currentTarget.environmentId),
        threadId: String(currentTarget.threadId),
      });
      return;
    }
    const result = await props.onOpenHomeChat();
    if (result === null || !result.ok) return;
    const target = botChatThreadState(result.value.chat).target;
    if (target === null) return;
    openThread({
      environmentId: String(target.environmentId),
      threadId: String(target.threadId),
    });
  };

  const start = async (suggestion: BotSuggestionView) => {
    setBusy(`start:${suggestion.suggestionId}`);
    setError(null);
    const result = await props.onAccept(suggestion.suggestionId);
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setStarted({
      title: suggestion.title,
      startedThreadId: result.startedThreadId,
    });
  };

  const dismiss = async (suggestionId: string) => {
    setBusy(`dismiss:${suggestionId}`);
    setError(null);
    const result = await props.onDismiss(suggestionId);
    setBusy(null);
    if (result !== null && !result.ok) setError(errorMessage(result));
  };

  return (
    <View className="gap-2">
      <ListSection
        title={gt`Suggestions`}
        trailing={
          <Text textRole="footnote" className="text-foreground-muted">
            {String(props.suggestions.length)}
          </Text>
        }
        separated
      >
        {started === null ? null : (
          <>
            <ListRowLayout icon="checkmark" label={gt`Started "${{ title: started.title }}"`} />
            <ListActionRow
              icon="bubble.left"
              label={gt`Open chat`}
              onPress={() => void openStarted(started.startedThreadId)}
            />
          </>
        )}
        {props.suggestions.flatMap((suggestion) => {
          const link = safeSuggestionLink(suggestion.link);
          const rows = [
            <ListRowLayout
              key={`title:${suggestion.suggestionId}`}
              label={suggestion.title}
              description={suggestion.why.trim().length === 0 ? undefined : suggestion.why.trim()}
            />,
          ];
          if (suggestion.ask.trim().length > 0) {
            rows.push(
              <ListRowLayout
                key={`ask:${suggestion.suggestionId}`}
                label={suggestion.ask.trim()}
              />,
            );
          }
          if (link !== null) {
            rows.push(
              <ListActionRow
                key={`link:${suggestion.suggestionId}`}
                icon="arrow.up.right"
                label={suggestionLinkLabel(link)}
                onPress={() => {
                  void Linking.openURL(link).catch(() => undefined);
                }}
              />,
            );
          }
          rows.push(
            <ListActionRow
              key={`start:${suggestion.suggestionId}`}
              icon="play"
              label={gt`Start`}
              loading={busy === `start:${suggestion.suggestionId}`}
              disabled={busy !== null}
              onPress={() => void start(suggestion)}
            />,
            <ListActionRow
              key={`dismiss:${suggestion.suggestionId}`}
              icon="xmark"
              label={gt`Dismiss`}
              loading={busy === `dismiss:${suggestion.suggestionId}`}
              disabled={busy !== null}
              onPress={() => void dismiss(suggestion.suggestionId)}
            />,
          );
          return rows;
        })}
      </ListSection>
      {error === null ? null : <Notice tone="danger" message={error} />}
    </View>
  );
}
