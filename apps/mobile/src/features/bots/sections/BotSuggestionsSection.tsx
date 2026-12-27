import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { safeSuggestionLink, suggestionLinkLabel } from "@t3tools/client-runtime/bots";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Linking, Pressable, View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { Button } from "../../../components/ui/Button";
import { Notice } from "../../../components/ui/Notice";
import { useOpenThread } from "../../threads/thread-inspector-navigation";
import { botChatThreadState } from "../botLogic";
import type { BotChatView, BotSuggestionView, MobileBotHomeReturn } from "../useMobileBots";
import { OrcaSection, errorMessage } from "./botSectionPrimitives";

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
    <OrcaSection title={gt`Suggestions`} count={props.suggestions.length}>
      {started === null ? null : (
        <View className="gap-2 rounded-xl border border-border bg-card p-3">
          <Text className="text-sm font-t3-medium text-foreground">
            {gt`Started "${{ title: started.title }}"`}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Open chat`}
            onPress={() => void openStarted(started.startedThreadId)}
            className="min-h-11 flex-row items-center gap-2 self-start rounded-full bg-secondary px-4 active:opacity-70"
          >
            <SymbolView
              name="bubble.left"
              size={16}
              tintColorClassName="accent-secondary-foreground"
            />
            <Text className="text-sm font-t3-medium text-secondary-foreground">
              {gt`Open chat`}
            </Text>
          </Pressable>
        </View>
      )}
      {props.suggestions.map((suggestion) => {
        const link = safeSuggestionLink(suggestion.link);
        return (
          <View
            key={suggestion.suggestionId}
            className="gap-2 rounded-xl border border-border-subtle p-3"
          >
            <Text className="font-t3-medium text-foreground">{suggestion.title}</Text>
            {suggestion.why.trim().length === 0 ? null : (
              <Text className="text-xs text-foreground-muted">{suggestion.why}</Text>
            )}
            {suggestion.ask.trim().length === 0 ? null : (
              <Text className="text-sm text-foreground">{suggestion.ask}</Text>
            )}
            {link === null ? null : (
              <Pressable
                accessibilityRole="link"
                accessibilityLabel={suggestionLinkLabel(link)}
                onPress={() => {
                  void Linking.openURL(link).catch(() => undefined);
                }}
                className="min-h-11 flex-row items-center gap-2 self-start rounded-full bg-subtle px-3.5 active:opacity-70"
              >
                <SymbolView
                  name="arrow.up.right"
                  size={14}
                  tintColorClassName="accent-icon-muted"
                />
                <Text numberOfLines={1} className="text-sm font-t3-medium text-primary-text">
                  {suggestionLinkLabel(link)}
                </Text>
              </Pressable>
            )}
            <View className="flex-row flex-wrap gap-2">
              <Button
                label={gt`Start`}
                tone="primary"
                loading={busy === `start:${suggestion.suggestionId}`}
                disabled={busy !== null}
                onPress={() => void start(suggestion)}
              />
              <Button
                label={gt`Dismiss`}
                tone="secondary"
                loading={busy === `dismiss:${suggestion.suggestionId}`}
                disabled={busy !== null}
                onPress={() => void dismiss(suggestion.suggestionId)}
              />
            </View>
          </View>
        );
      })}
      {error === null ? null : <Notice tone="danger" message={error} />}
    </OrcaSection>
  );
}
