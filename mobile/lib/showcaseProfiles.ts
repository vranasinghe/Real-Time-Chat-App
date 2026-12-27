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
    require("../assets/profiles/ivy-beach.png"),
    require("../assets/profiles/ivy-beach-dark.png"),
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
  adrian: [require("../assets/profiles/adrian.png")],
  rohan: [require("../assets/profiles/rohan.png")],
  julian: [require("../assets/profiles/julian.png")],
  luca: [require("../assets/profiles/luca.png")],
  kai: [require("../assets/profiles/kai.png")],
  elias: [require("../assets/profiles/elias.png")],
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
  owen: [require("../assets/profiles/owen.png")],
  felix: [require("../assets/profiles/felix.png")],
};

export const SHOWCASE_PROFILES: Profile[] = catalog.map(({ key, photo_files: _photoFiles, ...profile }) => ({
  ...profile,
  id: `demo-showcase-${key}`,
  photos: photos[key].map((photo) => Asset.fromModule(photo).uri),
}));
