import {
  detectBotGroupMentionTrigger,
  filterAndRankBotGroupMentionCandidates,
  type BotGroupMentionDraft,
  type BotGroupMentionTrigger,
} from "@t3tools/client-runtime/bots";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import Animated from "react-native-reanimated";

import {
  ComposerEditor,
  type ComposerEditorHandle,
  type ComposerEditorSelection,
} from "../../../components/ComposerEditor";
import { SendActionButton } from "../../../components/ComposerSendButton";
import {
  COMPOSER_BOTTOM_GUTTER,
  ComposerSurface,
  INLINE_EDITOR_MIN_WIDTH,
  useCompactComposerEditor,
  useComposerChrome,
  useComposerTextStyle,
} from "../../../components/ComposerSurface";
import { ComposerActionButton } from "../../../components/ComposerToolbar";
import { Button } from "../../../components/ui/Button";
import { Notice } from "../../../components/ui/Notice";
import { useStableCallback } from "../../../lib/useStableCallback";
import { useComposerTextRole } from "../../settings/appearance/useScaledTextRole";
import {
  ComposerCommandPopover,
  type ComposerCommandItem,
} from "../../threads/ComposerCommandPopover";
import { resolveComposerSendPresentation } from "../../threads/composerSendPresentation";

export interface BotGroupMentionCandidate {
  readonly key: string;
  readonly botId: string;
  readonly mentionKey: string;
  readonly mentionLabel: string;
  readonly name: string;
  readonly machineLabel: string;
  readonly mascot: string | null;
  readonly handle?: string | undefined;
}

const EDITOR_LEADING_INSET = 14;

function clampCursor(text: string, cursor: number): number {
  if (!Number.isFinite(cursor)) return text.length;
  return Math.max(0, Math.min(text.length, Math.floor(cursor)));
}

function useBotGroupMentionComposer(input: {
  readonly draft: BotGroupMentionDraft;
  readonly focused: boolean;
  readonly enabled: boolean;
  readonly candidates: ReadonlyArray<BotGroupMentionCandidate>;
  readonly onChangeText: (text: string) => void;
  readonly onSelectMention: (
    trigger: BotGroupMentionTrigger,
    token: string,
  ) => { readonly draft: BotGroupMentionDraft; readonly cursor: number } | null;
}) {
  const [selection, setSelection] = useState<ComposerEditorSelection>(() => ({
    start: input.draft.text.length,
    end: input.draft.text.length,
  }));
  const [placedSelection, setPlacedSelection] = useState<ComposerEditorSelection | null>(null);
  const lastLocalTextRef = useRef(input.draft.text);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a cleared or externally replaced draft resets the caret and insertion protection
  useEffect(() => {
    if (input.draft.text === lastLocalTextRef.current) return;
    lastLocalTextRef.current = input.draft.text;
    setPlacedSelection(null);
    setSelection({ start: input.draft.text.length, end: input.draft.text.length });
  }, [input.draft.text]);
  const collapsedCursor =
    selection.start === selection.end ? clampCursor(input.draft.text, selection.start) : null;
  const detected =
    collapsedCursor === null || !input.enabled
      ? null
      : detectBotGroupMentionTrigger(input.draft.text, collapsedCursor, input.draft.commits);
  const trigger = input.focused ? detected : null;
  const matches =
    trigger === null ? [] : filterAndRankBotGroupMentionCandidates(input.candidates, trigger.query);

  return {
    // Only an insertion places the native caret; typing keeps the editor's own caret.
    selection: placedSelection ?? undefined,
    trigger,
    matches,
    onChangeText: (text: string) => {
      if (placedSelection !== null) setPlacedSelection(null);
      if (selection.start === selection.end && selection.start >= input.draft.text.length) {
        setSelection({ start: text.length, end: text.length });
      }
      lastLocalTextRef.current = text;
      input.onChangeText(text);
    },
    onSelectionChange: (next: ComposerEditorSelection) => {
      setPlacedSelection(null);
      setSelection({ start: next.start, end: next.end });
    },
    onBlur: () => {
      setPlacedSelection(null);
    },
    select: (candidate: BotGroupMentionCandidate) => {
      if (detected === null) return;
      const selected = input.onSelectMention(detected, candidate.mentionKey);
      if (selected === null) return;
      const caret = { start: selected.cursor, end: selected.cursor };
      lastLocalTextRef.current = selected.draft.text;
      setSelection(caret);
      setPlacedSelection(caret);
    },
  };
}

export function BotGroupComposer(props: {
  readonly draft: BotGroupMentionDraft;
  readonly onChangeText: (text: string) => BotGroupMentionDraft;
  readonly onSelectMention: (
    trigger: BotGroupMentionTrigger,
    token: string,
  ) => { readonly draft: BotGroupMentionDraft; readonly cursor: number } | null;
  readonly onSend: () => void;
  readonly sending: boolean;
  readonly onStop: () => void;
  readonly stopping: boolean;
  readonly repliesActive: boolean;
  readonly sendError: string | null;
  readonly members: ReadonlyArray<BotGroupMentionCandidate>;
  readonly bottomInset: number;
}) {
  const gt = useGT();
  const editorRef = useRef<ComposerEditorHandle>(null);
  const bodyText = useComposerTextRole();
  const textStyle = useComposerTextStyle(bodyText);
  const chrome = useComposerChrome();
  const [focused, setFocused] = useState(false);
  const compactEditor = useCompactComposerEditor(
    bodyText,
    props.draft.text.length > 0 || props.sendError !== null,
    focused,
  );
  const mentions = useBotGroupMentionComposer({
    draft: props.draft,
    focused,
    enabled: !props.sending,
    candidates: props.members,
    onChangeText: props.onChangeText,
    onSelectMention: props.onSelectMention,
  });
  const sendPresentation = resolveComposerSendPresentation({
    editingQueuedMessage: false,
    running: false,
    canSteer: false,
    followUpBehavior: "queue",
    deliveryDeferred: false,
  });
  const canSend = !props.sending && props.draft.text.trim().length > 0;
  const submit = useStableCallback(() => {
    // The room reads the flushed draft from the shared store; a render may not have run yet.
    props.onSend();
  });
  const send = async () => {
    const pending = editorRef.current?.flushPendingInput();
    if (pending !== undefined) {
      const ready = await pending.catch(() => false);
      if (!ready) return;
    }
    submit();
  };
  const mentionItems: ComposerCommandItem[] = mentions.matches.map((candidate) => ({
    id: candidate.key,
    type: "bot-member",
    label: candidate.mentionLabel,
    description: candidate.machineLabel,
    accessibilityLabel: gt`Mention ${{ name: candidate.name }}`,
  }));

  return (
    <View
      className="shrink-0 gap-2"
      style={{ paddingBottom: props.bottomInset + COMPOSER_BOTTOM_GUTTER, paddingTop: 6 }}
      testID="bot-group-composer"
    >
      {mentions.trigger === null ? null : (
        <View className="mx-3" testID="bot-group-mentions">
          <ComposerCommandPopover
            items={mentionItems}
            triggerKind="path"
            isLoading={false}
            onSelect={(item) => {
              const candidate = mentions.matches.find((entry) => entry.key === item.id);
              if (candidate !== undefined) mentions.select(candidate);
            }}
          />
        </View>
      )}
      {props.sendError !== null ? (
        <View className="mx-3 gap-1 rounded-2xl border border-border-subtle bg-card p-3">
          <Notice tone="danger" message={props.sendError} />
          <Button
            label={gt`Retry sending`}
            tone="secondary"
            size="compact"
            loading={props.sending}
            disabled={!canSend}
            onPress={() => void send()}
          />
        </View>
      ) : null}
      <View className="px-3">
        <ComposerSurface
          animateLayout={false}
          style={{
            borderRadius: chrome.borderRadius,
            borderCurve: "circular",
            overflow: "hidden",
            paddingVertical: chrome.paddingVertical,
          }}
        >
          <View onLayout={compactEditor.onRowLayout}>
            <View className="flex-row items-end">
              <View style={{ width: EDITOR_LEADING_INSET - 8 }} />
              <Animated.View
                className="min-w-0 flex-1"
                onLayout={compactEditor.onEditorLayout}
                style={[
                  { minWidth: compactEditor.isExpanded ? 0 : INLINE_EDITOR_MIN_WIDTH },
                  compactEditor.containerStyle,
                  compactEditor.isExpanded ? { flex: 0, width: 0 } : undefined,
                ]}
              />
              {/* TalkBack orders siblings by position; outside this row the editor reads after Send. */}
              <Animated.View style={compactEditor.editorStyle}>
                <ComposerEditor
                  ref={editorRef}
                  value={props.draft.text}
                  selection={mentions.selection}
                  readOnly={props.sending}
                  placeholder={gt`Message the group chat`}
                  onChangeText={mentions.onChangeText}
                  onSelectionChange={mentions.onSelectionChange}
                  onFocus={() => setFocused(true)}
                  onBlur={() => {
                    setFocused(false);
                    mentions.onBlur();
                  }}
                  onSubmit={send}
                  submitTitle={sendPresentation.label}
                  textStyle={textStyle}
                  {...compactEditor.editorProps}
                />
              </Animated.View>
              <View
                className="min-w-0 shrink flex-row items-center"
                style={
                  compactEditor.isExpanded ? { flex: 1, justifyContent: "flex-end" } : undefined
                }
              >
                {props.repliesActive ? (
                  <ComposerActionButton
                    size={chrome.controlSize}
                    accessibilityLabel={props.stopping ? gt`Stopping…` : gt`Stop replies`}
                    icon="stop.fill"
                    variant="danger"
                    disabled={props.stopping}
                    onPress={props.onStop}
                  />
                ) : null}
                <SendActionButton
                  size={chrome.controlSize}
                  accessibilityLabel={props.sending ? gt`Sending…` : sendPresentation.label}
                  presentation={sendPresentation}
                  disabled={!canSend}
                  onSend={() => void send()}
                />
              </View>
            </View>
          </View>
        </ComposerSurface>
      </View>
    </View>
  );
}
