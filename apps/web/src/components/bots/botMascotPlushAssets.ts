import type { BotMascotGlazeId, BotMascotShapeId } from "@t3tools/client-runtime/bots";

import cubeApricot from "../../assets/mascot-plush/cube-apricot.webp";
import cubeCeladon from "../../assets/mascot-plush/cube-celadon.webp";
import cubeIvory from "../../assets/mascot-plush/cube-ivory.webp";
import cubeLavender from "../../assets/mascot-plush/cube-lavender.webp";
import cubeObsidian from "../../assets/mascot-plush/cube-obsidian.webp";
import cubePeach from "../../assets/mascot-plush/cube-peach.webp";
import cubeSky from "../../assets/mascot-plush/cube-sky.webp";
import cubeTangerine from "../../assets/mascot-plush/cube-tangerine.webp";
import dumplingApricot from "../../assets/mascot-plush/dumpling-apricot.webp";
import dumplingCeladon from "../../assets/mascot-plush/dumpling-celadon.webp";
import dumplingIvory from "../../assets/mascot-plush/dumpling-ivory.webp";
import dumplingLavender from "../../assets/mascot-plush/dumpling-lavender.webp";
import dumplingObsidian from "../../assets/mascot-plush/dumpling-obsidian.webp";
import dumplingPeach from "../../assets/mascot-plush/dumpling-peach.webp";
import dumplingSky from "../../assets/mascot-plush/dumpling-sky.webp";
import dumplingTangerine from "../../assets/mascot-plush/dumpling-tangerine.webp";
import cloudApricot from "../../assets/mascot-plush/cloud-apricot.webp";
import cloudCeladon from "../../assets/mascot-plush/cloud-celadon.webp";
import cloudIvory from "../../assets/mascot-plush/cloud-ivory.webp";
import cloudLavender from "../../assets/mascot-plush/cloud-lavender.webp";
import cloudObsidian from "../../assets/mascot-plush/cloud-obsidian.webp";
import cloudPeach from "../../assets/mascot-plush/cloud-peach.webp";
import cloudSky from "../../assets/mascot-plush/cloud-sky.webp";
import cloudTangerine from "../../assets/mascot-plush/cloud-tangerine.webp";
import dropApricot from "../../assets/mascot-plush/drop-apricot.webp";
import dropCeladon from "../../assets/mascot-plush/drop-celadon.webp";
import dropIvory from "../../assets/mascot-plush/drop-ivory.webp";
import dropLavender from "../../assets/mascot-plush/drop-lavender.webp";
import dropObsidian from "../../assets/mascot-plush/drop-obsidian.webp";
import dropPeach from "../../assets/mascot-plush/drop-peach.webp";
import dropSky from "../../assets/mascot-plush/drop-sky.webp";
import dropTangerine from "../../assets/mascot-plush/drop-tangerine.webp";
import onigiriApricot from "../../assets/mascot-plush/onigiri-apricot.webp";
import onigiriCeladon from "../../assets/mascot-plush/onigiri-celadon.webp";
import onigiriIvory from "../../assets/mascot-plush/onigiri-ivory.webp";
import onigiriLavender from "../../assets/mascot-plush/onigiri-lavender.webp";
import onigiriObsidian from "../../assets/mascot-plush/onigiri-obsidian.webp";
import onigiriPeach from "../../assets/mascot-plush/onigiri-peach.webp";
import onigiriSky from "../../assets/mascot-plush/onigiri-sky.webp";
import onigiriTangerine from "../../assets/mascot-plush/onigiri-tangerine.webp";
import bearApricot from "../../assets/mascot-plush/bear-apricot.webp";
import bearCeladon from "../../assets/mascot-plush/bear-celadon.webp";
import bearIvory from "../../assets/mascot-plush/bear-ivory.webp";
import bearLavender from "../../assets/mascot-plush/bear-lavender.webp";
import bearObsidian from "../../assets/mascot-plush/bear-obsidian.webp";
import bearPeach from "../../assets/mascot-plush/bear-peach.webp";
import bearSky from "../../assets/mascot-plush/bear-sky.webp";
import bearTangerine from "../../assets/mascot-plush/bear-tangerine.webp";
import poopApricot from "../../assets/mascot-plush/poop-apricot.webp";
import poopCeladon from "../../assets/mascot-plush/poop-celadon.webp";
import poopIvory from "../../assets/mascot-plush/poop-ivory.webp";
import poopLavender from "../../assets/mascot-plush/poop-lavender.webp";
import poopObsidian from "../../assets/mascot-plush/poop-obsidian.webp";
import poopPeach from "../../assets/mascot-plush/poop-peach.webp";
import poopSky from "../../assets/mascot-plush/poop-sky.webp";
import poopTangerine from "../../assets/mascot-plush/poop-tangerine.webp";

export const BOT_MASCOT_PLUSH_ASSET_URLS: Readonly<
  Record<BotMascotShapeId, Readonly<Record<BotMascotGlazeId, string>>>
> = {
  cube: {
    ivory: cubeIvory,
    celadon: cubeCeladon,
    apricot: cubeApricot,
    sky: cubeSky,
    lavender: cubeLavender,
    peach: cubePeach,
    tangerine: cubeTangerine,
    obsidian: cubeObsidian,
  },
  dumpling: {
    ivory: dumplingIvory,
    celadon: dumplingCeladon,
    apricot: dumplingApricot,
    sky: dumplingSky,
    lavender: dumplingLavender,
    peach: dumplingPeach,
    tangerine: dumplingTangerine,
    obsidian: dumplingObsidian,
  },
  cloud: {
    ivory: cloudIvory,
    celadon: cloudCeladon,
    apricot: cloudApricot,
    sky: cloudSky,
    lavender: cloudLavender,
    peach: cloudPeach,
    tangerine: cloudTangerine,
    obsidian: cloudObsidian,
  },
  drop: {
    ivory: dropIvory,
    celadon: dropCeladon,
    apricot: dropApricot,
    sky: dropSky,
    lavender: dropLavender,
    peach: dropPeach,
    tangerine: dropTangerine,
    obsidian: dropObsidian,
  },
  onigiri: {
    ivory: onigiriIvory,
    celadon: onigiriCeladon,
    apricot: onigiriApricot,
    sky: onigiriSky,
    lavender: onigiriLavender,
    peach: onigiriPeach,
    tangerine: onigiriTangerine,
    obsidian: onigiriObsidian,
  },
  bear: {
    ivory: bearIvory,
    celadon: bearCeladon,
    apricot: bearApricot,
    sky: bearSky,
    lavender: bearLavender,
    peach: bearPeach,
    tangerine: bearTangerine,
    obsidian: bearObsidian,
  },
  poop: {
    ivory: poopIvory,
    celadon: poopCeladon,
    apricot: poopApricot,
    sky: poopSky,
    lavender: poopLavender,
    peach: poopPeach,
    tangerine: poopTangerine,
    obsidian: poopObsidian,
  },
};

export function getBotMascotPlushAssetUrl(
  shape: BotMascotShapeId,
  glaze: BotMascotGlazeId,
): string {
  return BOT_MASCOT_PLUSH_ASSET_URLS[shape][glaze];
}
