import {
  BOT_MASCOT_GLAZES,
  BOT_MASCOT_MATERIALS,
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
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { cn } from "../../lib/cn";
import { BotMascot } from "./BotMascot";
import { ChaosBrandMascot } from "./ChaosBrandMascot";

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

const CHOICE_CLASS_NAME =
  "min-h-11 min-w-11 android:min-h-[48px] android:min-w-[48px] rounded-xl border active:opacity-75";
const GRID_ROW_CLASS_NAME = "flex-row flex-wrap justify-between gap-y-2";
const GRID_CELL_CLASS_NAME = "w-[48%]";
const SECTION_LABEL_CLASS_NAME = "px-1 text-xs font-t3-medium text-foreground-muted";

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

  return (
    <Sheet title={gt`Change avatar`} onClose={props.onClose}>
      <SheetScrollView
        accessibilityViewIsModal
        onAccessibilityEscape={props.onClose}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, gap: 16 }}
      >
        <View className="flex-row items-center gap-3 rounded-[18px] border border-border bg-card p-3">
          <View className="size-16 items-center justify-center rounded-2xl border border-border-subtle bg-grouped-card">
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
            <Text className="text-sm font-t3-medium text-foreground">{summary}</Text>
            <Text className="text-xs text-foreground-muted">
              {isStarCSelected
                ? gt`Official Chaos brand mascot`
                : gt`Pick a material, silhouette and glaze.`}
            </Text>
          </View>
        </View>

        <View className="gap-2">
          <Text
            accessibilityRole="header"
            className="px-1 text-xs font-t3-bold uppercase text-foreground-muted"
          >
            {gt`Mascot`}
          </Text>
          <Pressable
            testID="bot-create-mascot-star-c"
            accessibilityRole="radio"
            accessibilityLabel={gt`Chaos · Star-C`}
            accessibilityState={{ selected: isStarCSelected }}
            onPress={props.onChooseStarC}
            className={cn(
              CHOICE_CLASS_NAME,
              "flex-row items-center gap-3 px-3 py-2",
              isStarCSelected ? "border-primary bg-subtle" : "border-border-subtle bg-card",
            )}
          >
            <View className="size-10 shrink-0 items-center justify-center rounded-xl border border-border-subtle bg-grouped-card">
              <ChaosBrandMascot size={32} />
            </View>
            <View className="min-w-0 flex-1">
              <Text
                className={cn(
                  "text-sm font-t3-medium",
                  isStarCSelected ? "text-foreground" : "text-foreground-muted",
                )}
              >
                {gt`Chaos · Star-C`}
              </Text>
              <Text className="text-xs text-foreground-muted">
                {gt`Official Chaos brand mascot`}
              </Text>
            </View>
            <SymbolView
              name={isStarCSelected ? "checkmark.circle.fill" : "circle"}
              size={16}
              tintColorClassName={isStarCSelected ? "accent-primary" : "accent-icon-muted"}
            />
          </Pressable>
        </View>

        <View className="gap-2">
          <View className="gap-1 px-1">
            <Text
              accessibilityRole="header"
              className="text-xs font-t3-bold uppercase text-foreground-muted"
            >
              {gt`Custom appearance`}
            </Text>
            <Text className="text-xs text-foreground-muted">
              {gt`Pick a material, silhouette and glaze.`}
            </Text>
          </View>

          <Text accessibilityRole="header" className={SECTION_LABEL_CLASS_NAME}>
            {gt`Mascot material`}
          </Text>
          <View
            accessibilityRole="radiogroup"
            accessibilityLabel={gt`Mascot material`}
            className={GRID_ROW_CLASS_NAME}
          >
            {BOT_MASCOT_MATERIALS.map((material) => {
              const selected = !isStarCSelected && props.appearance.kind === material;
              const label = mascotMaterialLabel(material, gt);
              return (
                <Pressable
                  key={material}
                  testID={`bot-create-mascot-material-${material}`}
                  accessibilityRole="radio"
                  accessibilityLabel={label}
                  accessibilityState={{ selected }}
                  onPress={() => props.onChooseMaterial(material)}
                  className={cn(
                    CHOICE_CLASS_NAME,
                    GRID_CELL_CLASS_NAME,
                    "items-center justify-center px-3 py-2",
                    selected ? "border-primary bg-subtle" : "border-border-subtle bg-card",
                  )}
                >
                  <Text
                    className={cn(
                      "text-sm font-t3-medium",
                      selected ? "text-foreground" : "text-foreground-muted",
                    )}
                  >
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <Text accessibilityRole="header" className={SECTION_LABEL_CLASS_NAME}>
            {gt`Shape`}
          </Text>
          <View
            accessibilityRole="radiogroup"
            accessibilityLabel={gt`Shape`}
            className={GRID_ROW_CLASS_NAME}
          >
            {BOT_MASCOT_SHAPES.map((shape) => {
              const selected = !isStarCSelected && props.appearance.shape === shape.id;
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
                    CHOICE_CLASS_NAME,
                    GRID_CELL_CLASS_NAME,
                    "flex-row items-center gap-2 px-2 py-2",
                    selected ? "border-primary bg-subtle" : "border-border-subtle bg-card",
                  )}
                >
                  <View
                    className={cn(
                      "shrink-0 items-center justify-center rounded-lg",
                      shapePreviewKind === "plush" &&
                        "border border-border-subtle bg-grouped-card p-0.5",
                    )}
                  >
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
                    className={cn(
                      "min-w-0 flex-1 text-xs font-t3-medium leading-4",
                      selected ? "text-foreground" : "text-foreground-muted",
                    )}
                  >
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <Text accessibilityRole="header" className={SECTION_LABEL_CLASS_NAME}>
            {gt`Color`}
          </Text>
          <View
            accessibilityRole="radiogroup"
            accessibilityLabel={gt`Color`}
            className={GRID_ROW_CLASS_NAME}
          >
            {BOT_MASCOT_GLAZES.map((glaze) => {
              const selected = !isStarCSelected && props.appearance.glaze === glaze.id;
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
                    CHOICE_CLASS_NAME,
                    GRID_CELL_CLASS_NAME,
                    "flex-row items-center gap-2 px-2.5 py-2",
                    selected ? "border-primary bg-subtle" : "border-border-subtle bg-card",
                  )}
                >
                  <View
                    className="size-5 shrink-0 rounded-full border border-border-subtle"
                    style={{ backgroundColor: glaze.hex }}
                  />
                  <Text
                    className={cn(
                      "min-w-0 flex-1 text-xs font-t3-medium leading-4",
                      selected ? "text-foreground" : "text-foreground-muted",
                    )}
                  >
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <Button label={gt`Done`} tone="primary" fullWidth onPress={props.onClose} />
      </SheetScrollView>
    </Sheet>
  );
}
