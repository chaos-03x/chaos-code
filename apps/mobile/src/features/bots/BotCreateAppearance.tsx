import {
  BOT_MASCOT_GLAZES,
  BOT_MASCOT_SHAPES,
  isBrandStarCMascot,
  type BotMascotAppearance,
  type BotMascotGlazeId,
  type BotMascotMaterial,
  type BotMascotShapeId,
} from "@t3tools/client-runtime/bots";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { ListSection } from "../../components/ui/ListSection";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { cn } from "../../lib/cn";
import { BotMascot } from "./BotMascot";

export function mascotShapeLabel(shape: BotMascotShapeId, gt: ReturnType<typeof useGT>): string {
  switch (shape) {
    case "cube":
      return gt`Mochi Cube`;
    case "dumpling":
      return gt`Dumpling Dome`;
    case "cloud":
      return gt`Cloud Pebble`;
    case "drop":
      return gt`Pudgy Drop`;
    case "onigiri":
      return gt`Chubby Onigiri`;
    case "bear":
      return gt`Bear-Ear Pebble`;
    case "poop":
      return gt`Swirl Poop`;
  }
}

export function mascotGlazeLabel(glaze: BotMascotGlazeId, gt: ReturnType<typeof useGT>): string {
  switch (glaze) {
    case "ivory":
      return gt`Warm Ivory`;
    case "celadon":
      return gt`Mint Celadon`;
    case "apricot":
      return gt`Butter Apricot`;
    case "sky":
      return gt`Sky Celadon`;
    case "lavender":
      return gt`Soft Lavender`;
    case "peach":
      return gt`Peach Blush`;
    case "tangerine":
      return gt`Tangerine Glaze`;
    case "obsidian":
      return gt`Matte Obsidian`;
  }
}

export function mascotMaterialLabel(
  material: BotMascotMaterial,
  gt: ReturnType<typeof useGT>,
): string {
  switch (material) {
    case "ceramic":
      return gt`Ceramic`;
    case "plush":
      return gt`Plush`;
  }
}

export function mascotAppearanceSummary(
  appearance: BotMascotAppearance,
  gt: ReturnType<typeof useGT>,
): string {
  if (isBrandStarCMascot(appearance)) return gt`Chaos · Star-C`;
  const material = mascotMaterialLabel(
    appearance.kind === "brand" ? "ceramic" : appearance.kind,
    gt,
  );
  const shape = mascotShapeLabel(appearance.shape, gt);
  const glaze = mascotGlazeLabel(appearance.glaze, gt);
  return gt`${{ material }} · ${{ shape }} · ${{ glaze }}`;
}

const CHOICE_CLASS_NAME = "min-h-14 flex-row items-center gap-2.5 rounded-xl px-3 py-2";
const GRID_ROW_CLASS_NAME = "flex-row gap-2";
const SECTION_LABEL_CLASS_NAME = "px-1 text-xs font-t3-medium text-foreground-muted";

function chunkIntoPairs<T>(items: ReadonlyArray<T>): ReadonlyArray<ReadonlyArray<T>> {
  const rows: Array<ReadonlyArray<T>> = [];
  for (let index = 0; index < items.length; index += 2) {
    rows.push(items.slice(index, index + 2));
  }
  return rows;
}

type AppearanceSelector = "brand" | BotMascotMaterial;

export function BotCreateAppearanceSheet(props: {
  readonly appearance: BotMascotAppearance;
  readonly previewState: "greeting" | "idle";
  readonly onChooseStarC: () => void;
  readonly onChooseMaterial: (material: BotMascotMaterial) => void;
  readonly onChooseShape: (shape: BotMascotShapeId) => void;
  readonly onChooseGlaze: (glaze: BotMascotGlazeId) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [pressedShape, setPressedShape] = useState<BotMascotShapeId | null>(null);
  const isStarCSelected = isBrandStarCMascot(props.appearance);
  const shapePreviewKind =
    isStarCSelected || props.appearance.kind === "brand" ? "ceramic" : props.appearance.kind;
  const summary = mascotAppearanceSummary(props.appearance, gt);
  const selectedMaterial: AppearanceSelector = isStarCSelected
    ? "brand"
    : props.appearance.kind === "brand"
      ? "ceramic"
      : props.appearance.kind;

  return (
    <Sheet title={gt`Change avatar`} fullHeight onClose={props.onClose}>
      <SheetScrollView
        accessibilityViewIsModal
        onAccessibilityEscape={props.onClose}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, gap: 16 }}
      >
        <ListSection>
          <View className="min-h-18 flex-row items-center gap-3 px-4 py-3">
            <View className="size-16 items-center justify-center">
              <BotMascot
                appearance={props.appearance}
                state={props.previewState}
                allowBlush={props.previewState === "greeting"}
                size={56}
                badge
                accessibilityLabel={gt`Bot mascot preview`}
                testID="bot-create-mascot-editor-preview"
              />
            </View>
            <View className="min-w-0 flex-1 gap-1">
              <Text textRole="body" className="text-foreground">
                {summary}
              </Text>
              <Text textRole="footnote" className="text-foreground-muted">
                {isStarCSelected
                  ? gt`Official Chaos brand mascot`
                  : gt`Pick a material, silhouette and glaze.`}
              </Text>
            </View>
          </View>
        </ListSection>

        <View className="gap-2">
          <Text accessibilityRole="header" className={SECTION_LABEL_CLASS_NAME}>
            {gt`Mascot`}
          </Text>
          <SegmentedControl<AppearanceSelector>
            options={[
              { value: "brand", label: gt`Chaos · Star-C` },
              { value: "ceramic", label: gt`Ceramic` },
              { value: "plush", label: gt`Plush` },
            ]}
            selected={selectedMaterial}
            onSelect={(material) => {
              if (material === "brand") props.onChooseStarC();
              else props.onChooseMaterial(material);
            }}
          />
          {isStarCSelected ? (
            <Text textRole="footnote" className="px-1 text-foreground-muted">
              {gt`Chaos · Star-C needs no shape or color choices.`}
            </Text>
          ) : null}
        </View>

        {isStarCSelected ? null : (
          <>
            <View className="gap-2">
              <Text accessibilityRole="header" className={SECTION_LABEL_CLASS_NAME}>
                {gt`Shape`}
              </Text>
              <View accessibilityRole="radiogroup" accessibilityLabel={gt`Shape`} className="gap-2">
                {chunkIntoPairs(BOT_MASCOT_SHAPES).map((row) => (
                  <View
                    key={row.map((shape) => shape.id).join("-")}
                    className={GRID_ROW_CLASS_NAME}
                  >
                    {row.map((shape) => {
                      const selected = props.appearance.shape === shape.id;
                      const label = mascotShapeLabel(shape.id, gt);
                      return (
                        <Pressable
                          key={shape.id}
                          testID={`bot-create-mascot-shape-${shape.id}`}
                          accessibilityRole="radio"
                          accessibilityLabel={label}
                          accessibilityState={{ selected }}
                          onPress={() => props.onChooseShape(shape.id)}
                          onPressIn={() => setPressedShape(shape.id)}
                          onPressOut={() =>
                            setPressedShape((current) => (current === shape.id ? null : current))
                          }
                          className={cn(
                            "flex-1",
                            CHOICE_CLASS_NAME,
                            selected ? "bg-subtle-strong" : "bg-grouped-card",
                          )}
                        >
                          <View className="shrink-0 items-center justify-center">
                            <BotMascot
                              appearance={{
                                kind: shapePreviewKind,
                                shape: shape.id,
                                glaze: props.appearance.glaze,
                              }}
                              state="idle"
                              pressed={pressedShape === shape.id}
                              size={32}
                              badge={false}
                            />
                          </View>
                          <Text
                            textRole="footnote"
                            className={cn(
                              "min-w-0 flex-1 leading-4",
                              selected
                                ? "font-t3-bold text-foreground"
                                : "font-t3-medium text-foreground-muted",
                            )}
                          >
                            {label}
                          </Text>
                          {selected ? (
                            <SymbolView
                              name="checkmark"
                              size={15}
                              tintColorClassName="accent-foreground"
                              type="monochrome"
                              weight="semibold"
                            />
                          ) : null}
                        </Pressable>
                      );
                    })}
                    {row.length === 1 ? <View className="flex-1" /> : null}
                  </View>
                ))}
              </View>
            </View>

            <View className="gap-2">
              <Text accessibilityRole="header" className={SECTION_LABEL_CLASS_NAME}>
                {gt`Color`}
              </Text>
              <View accessibilityRole="radiogroup" accessibilityLabel={gt`Color`} className="gap-2">
                {chunkIntoPairs(BOT_MASCOT_GLAZES).map((row) => (
                  <View
                    key={row.map((glaze) => glaze.id).join("-")}
                    className={GRID_ROW_CLASS_NAME}
                  >
                    {row.map((glaze) => {
                      const selected = props.appearance.glaze === glaze.id;
                      const label = mascotGlazeLabel(glaze.id, gt);
                      return (
                        <Pressable
                          key={glaze.id}
                          testID={`bot-create-mascot-glaze-${glaze.id}`}
                          accessibilityRole="radio"
                          accessibilityLabel={label}
                          accessibilityState={{ selected }}
                          onPress={() => props.onChooseGlaze(glaze.id)}
                          className={cn(
                            "flex-1",
                            CHOICE_CLASS_NAME,
                            selected ? "bg-subtle-strong" : "bg-grouped-card",
                          )}
                        >
                          <View
                            className="size-5 shrink-0 rounded-full border border-border-subtle"
                            style={{ backgroundColor: glaze.hex }}
                          />
                          <Text
                            textRole="footnote"
                            className={cn(
                              "min-w-0 flex-1 leading-4",
                              selected
                                ? "font-t3-bold text-foreground"
                                : "font-t3-medium text-foreground-muted",
                            )}
                          >
                            {label}
                          </Text>
                          {selected ? (
                            <SymbolView
                              name="checkmark"
                              size={15}
                              tintColorClassName="accent-foreground"
                              type="monochrome"
                              weight="semibold"
                            />
                          ) : null}
                        </Pressable>
                      );
                    })}
                    {row.length === 1 ? <View className="flex-1" /> : null}
                  </View>
                ))}
              </View>
            </View>
          </>
        )}

        <Button label={gt`Done`} tone="primary" fullWidth onPress={props.onClose} />
      </SheetScrollView>
    </Sheet>
  );
}
