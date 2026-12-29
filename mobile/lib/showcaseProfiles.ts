import { Asset } from "expo-asset";
import type { Profile } from "./types";
import catalog from "../assets/profiles/catalog.json";

// Static requires let Metro package every photo for web, Android, and iOS,
// including the offline demo with no API server or remote image host.
const photos: Record<string, number[]> = {
  maya: [
    require("../assets/profiles/maya.png"),
    require("../assets/profiles/maya-terrace.png"),
  ],
  isla: [
    require("../assets/profiles/isla.png"),
    require("../assets/profiles/isla-tram.png"),
  ],
  amara: [
    require("../assets/profiles/amara.png"),
    require("../assets/profiles/amara-elegant.png"),
    require("../assets/profiles/amara-lifestyle.png"),
    require("../assets/profiles/amara-ceramics.png"),
  ],
  hana: [
    require("../assets/profiles/hana.png"),
    require("../assets/profiles/hana-concert.png"),
  ],
  sofia: [
    require("../assets/profiles/sofia.png"),
    require("../assets/profiles/sofia-studio.png"),
  ],
  naomi: [
    require("../assets/profiles/naomi.png"),
    require("../assets/profiles/naomi-rehearsal.png"),
  ],
  ivy: [
    require("../assets/profiles/ivy.png"),
    require("../assets/profiles/ivy-boardwalk.png"),
    require("../assets/profiles/ivy-tennis.png"),
  ],
  claire: [
    require("../assets/profiles/claire.png"),
    require("../assets/profiles/claire-museum.png"),
  ],
  sadie: [
    require("../assets/profiles/sadie.png"),
    require("../assets/profiles/sadie-market.png"),
    require("../assets/profiles/sadie-volleyball.png"),
  ],
  brooke: [
    require("../assets/profiles/brooke.png"),
    require("../assets/profiles/brooke-station.png"),
  ],
  adrian: [require("../assets/profiles/adrian.png"), require("../assets/profiles/adrian-lifestyle.webp")],
  rohan: [
    require("../assets/profiles/rohan.png"),
    require("../assets/profiles/rohan-cafe.png"),
  ],
  julian: [require("../assets/profiles/julian.png"), require("../assets/profiles/julian-lifestyle.webp")],
  luca: [
    require("../assets/profiles/luca.png"),
    require("../assets/profiles/luca-beach.png"),
  ],
  kai: [require("../assets/profiles/kai.png"), require("../assets/profiles/kai-lifestyle.webp")],
  elias: [
    require("../assets/profiles/elias.png"),
    require("../assets/profiles/elias-tennis.png"),
  ],
  freya: [
    require("../assets/profiles/freya.png"),
    require("../assets/profiles/freya-burgundy.png"),
    require("../assets/profiles/freya-bookshop.png"),
    require("../assets/profiles/freya-track.png"),
  ],
  margot: [
    require("../assets/profiles/margot.png"),
    require("../assets/profiles/margot-blazer.png"),
    require("../assets/profiles/margot-hotel.png"),
    require("../assets/profiles/margot-climbing.png"),
  ],
  sienna: [
    require("../assets/profiles/sienna.png"),
    require("../assets/profiles/sienna-denim.png"),
    require("../assets/profiles/sienna-diner.png"),
  ],
  bianca: [
    require("../assets/profiles/bianca.png"),
    require("../assets/profiles/bianca-sage.png"),
    require("../assets/profiles/bianca-cinema.png"),
  ],
  owen: [require("../assets/profiles/owen.png"), require("../assets/profiles/owen-lifestyle.webp")],
  felix: [
    require("../assets/profiles/felix.png"),
    require("../assets/profiles/felix-bookstore.png"),
  ],
  anika: [require("../assets/profiles/anika.webp"), require("../assets/profiles/anika-lifestyle.webp")],
  diya: [require("../assets/profiles/diya.webp"), require("../assets/profiles/diya-lifestyle.webp")],
  nisha: [require("../assets/profiles/nisha.webp"), require("../assets/profiles/nisha-lifestyle.webp")],
  meera: [require("../assets/profiles/meera.webp"), require("../assets/profiles/meera-lifestyle.webp")],
  kavya: [require("../assets/profiles/kavya.webp"), require("../assets/profiles/kavya-lifestyle.webp")],
  zara: [require("../assets/profiles/zara.webp"), require("../assets/profiles/zara-lifestyle.webp")],
  aisha: [require("../assets/profiles/aisha.webp"), require("../assets/profiles/aisha-lifestyle.webp")],
  nadia: [require("../assets/profiles/nadia.webp"), require("../assets/profiles/nadia-lifestyle.webp")],
  priya: [require("../assets/profiles/priya.webp"), require("../assets/profiles/priya-lifestyle.webp")],
  yuna: [require("../assets/profiles/yuna.webp"), require("../assets/profiles/yuna-lifestyle.webp")],
  elise: [require("../assets/profiles/elise.webp"), require("../assets/profiles/elise-lifestyle.webp")],
  ethan: [require("../assets/profiles/ethan.webp"), require("../assets/profiles/ethan-lifestyle.webp")],
  noah: [require("../assets/profiles/noah.webp"), require("../assets/profiles/noah-lifestyle.webp")],
  arjun: [require("../assets/profiles/arjun.webp"), require("../assets/profiles/arjun-lifestyle.webp")],
  theo: [require("../assets/profiles/theo.webp"), require("../assets/profiles/theo-lifestyle.webp")],
  kenji: [require("../assets/profiles/kenji.webp"), require("../assets/profiles/kenji-lifestyle.webp")],
  daniel: [require("../assets/profiles/daniel.webp"), require("../assets/profiles/daniel-lifestyle.webp")],
  amir: [require("../assets/profiles/amir.webp"), require("../assets/profiles/amir-lifestyle.webp")],
};

export const SHOWCASE_PROFILES: Profile[] = catalog.map(({ key, photo_files: _photoFiles, ...profile }) => ({
  ...profile,
  id: `demo-showcase-${key}`,
  photos: photos[key].map((photo) => Asset.fromModule(photo).uri),
}));
