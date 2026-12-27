import type { BotMascotGlazeId, BotMascotShapeId } from "@t3tools/client-runtime/bots";
import type { ImageSourcePropType } from "react-native";

export const BOT_MASCOT_PLUSH_ASSET_SOURCES: Readonly<
  Record<BotMascotShapeId, Readonly<Record<BotMascotGlazeId, ImageSourcePropType>>>
> = {
  cube: {
    ivory: require("../../../assets/mascot-plush/cube-ivory.webp"),
    celadon: require("../../../assets/mascot-plush/cube-celadon.webp"),
    apricot: require("../../../assets/mascot-plush/cube-apricot.webp"),
    sky: require("../../../assets/mascot-plush/cube-sky.webp"),
    lavender: require("../../../assets/mascot-plush/cube-lavender.webp"),
    peach: require("../../../assets/mascot-plush/cube-peach.webp"),
    tangerine: require("../../../assets/mascot-plush/cube-tangerine.webp"),
    obsidian: require("../../../assets/mascot-plush/cube-obsidian.webp"),
  },
  dumpling: {
    ivory: require("../../../assets/mascot-plush/dumpling-ivory.webp"),
    celadon: require("../../../assets/mascot-plush/dumpling-celadon.webp"),
    apricot: require("../../../assets/mascot-plush/dumpling-apricot.webp"),
    sky: require("../../../assets/mascot-plush/dumpling-sky.webp"),
    lavender: require("../../../assets/mascot-plush/dumpling-lavender.webp"),
    peach: require("../../../assets/mascot-plush/dumpling-peach.webp"),
    tangerine: require("../../../assets/mascot-plush/dumpling-tangerine.webp"),
    obsidian: require("../../../assets/mascot-plush/dumpling-obsidian.webp"),
  },
  cloud: {
    ivory: require("../../../assets/mascot-plush/cloud-ivory.webp"),
    celadon: require("../../../assets/mascot-plush/cloud-celadon.webp"),
    apricot: require("../../../assets/mascot-plush/cloud-apricot.webp"),
    sky: require("../../../assets/mascot-plush/cloud-sky.webp"),
    lavender: require("../../../assets/mascot-plush/cloud-lavender.webp"),
    peach: require("../../../assets/mascot-plush/cloud-peach.webp"),
    tangerine: require("../../../assets/mascot-plush/cloud-tangerine.webp"),
    obsidian: require("../../../assets/mascot-plush/cloud-obsidian.webp"),
  },
  drop: {
    ivory: require("../../../assets/mascot-plush/drop-ivory.webp"),
    celadon: require("../../../assets/mascot-plush/drop-celadon.webp"),
    apricot: require("../../../assets/mascot-plush/drop-apricot.webp"),
    sky: require("../../../assets/mascot-plush/drop-sky.webp"),
    lavender: require("../../../assets/mascot-plush/drop-lavender.webp"),
    peach: require("../../../assets/mascot-plush/drop-peach.webp"),
    tangerine: require("../../../assets/mascot-plush/drop-tangerine.webp"),
    obsidian: require("../../../assets/mascot-plush/drop-obsidian.webp"),
  },
  onigiri: {
    ivory: require("../../../assets/mascot-plush/onigiri-ivory.webp"),
    celadon: require("../../../assets/mascot-plush/onigiri-celadon.webp"),
    apricot: require("../../../assets/mascot-plush/onigiri-apricot.webp"),
    sky: require("../../../assets/mascot-plush/onigiri-sky.webp"),
    lavender: require("../../../assets/mascot-plush/onigiri-lavender.webp"),
    peach: require("../../../assets/mascot-plush/onigiri-peach.webp"),
    tangerine: require("../../../assets/mascot-plush/onigiri-tangerine.webp"),
    obsidian: require("../../../assets/mascot-plush/onigiri-obsidian.webp"),
  },
  bear: {
    ivory: require("../../../assets/mascot-plush/bear-ivory.webp"),
    celadon: require("../../../assets/mascot-plush/bear-celadon.webp"),
    apricot: require("../../../assets/mascot-plush/bear-apricot.webp"),
    sky: require("../../../assets/mascot-plush/bear-sky.webp"),
    lavender: require("../../../assets/mascot-plush/bear-lavender.webp"),
    peach: require("../../../assets/mascot-plush/bear-peach.webp"),
    tangerine: require("../../../assets/mascot-plush/bear-tangerine.webp"),
    obsidian: require("../../../assets/mascot-plush/bear-obsidian.webp"),
  },
  poop: {
    ivory: require("../../../assets/mascot-plush/poop-ivory.webp"),
    celadon: require("../../../assets/mascot-plush/poop-celadon.webp"),
    apricot: require("../../../assets/mascot-plush/poop-apricot.webp"),
    sky: require("../../../assets/mascot-plush/poop-sky.webp"),
    lavender: require("../../../assets/mascot-plush/poop-lavender.webp"),
    peach: require("../../../assets/mascot-plush/poop-peach.webp"),
    tangerine: require("../../../assets/mascot-plush/poop-tangerine.webp"),
    obsidian: require("../../../assets/mascot-plush/poop-obsidian.webp"),
  },
};

export function getBotMascotPlushAssetSource(
  shape: BotMascotShapeId,
  glaze: BotMascotGlazeId,
): ImageSourcePropType {
  return BOT_MASCOT_PLUSH_ASSET_SOURCES[shape][glaze];
}
