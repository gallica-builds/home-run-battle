// Customization catalog — pure data, no platform imports.
// This file is the single source of truth for the shop: the client renders
// it, the server prices purchases from it. Port note: translates 1:1 to a
// Rust `catalog` module (static slices of structs).

export type Category =
  | "skin" | "hairStyle" | "hairColor" | "face"
  | "jersey" | "pants" | "cleats" | "glasses" | "eyePatch"
  | "helmet" | "bat" | "stadium";

export interface Item {
  id: string;
  category: Category;
  name: string;
  price: number; // Gold Balls; 0 = free default
  color: string; // primary render color
  accent?: string;
  power: number; // stat modifiers (equipment only, else 0)
  contact: number;
}

const item = (
  id: string, category: Category, name: string, price: number,
  color: string, accent?: string, power = 0, contact = 0,
): Item => ({ id, category, name, price, color, accent, power, contact });

// Equipment first — bat / hat / top / bottom / shoes carry the stat
// boosts; appearance categories follow. Stadiums are selected from the
// main menu, not this tab list.
export const CATEGORIES: { id: Category; label: string }[] = [
  { id: "bat", label: "Bat" },
  { id: "helmet", label: "Hat" },
  { id: "jersey", label: "Jersey" },
  { id: "pants", label: "Pants" },
  { id: "cleats", label: "Shoes" },
  { id: "glasses", label: "Glasses" },
  { id: "eyePatch", label: "Eye patch" },
  { id: "skin", label: "Skin" },
  { id: "hairStyle", label: "Hair" },
  { id: "hairColor", label: "Hair colour" },
  { id: "face", label: "Face" },
];

export const CATALOG: Item[] = [
  // Skin
  item("skin-1", "skin", "Fair", 0, "#f2c79b"),
  item("skin-2", "skin", "Golden", 0, "#e0a878"),
  item("skin-3", "skin", "Bronze", 0, "#b97a4e"),
  item("skin-4", "skin", "Deep", 0, "#7c4a2d"),
  item("skin-5", "skin", "Rich", 0, "#5a3420"),
  // Hair style (color is the swatch tint used in menus)
  item("hair-spiky", "hairStyle", "Spiky", 0, "#222222"),
  item("hair-buzz", "hairStyle", "Buzz cut", 150, "#222222"),
  item("hair-mohawk", "hairStyle", "Mohawk", 400, "#222222"),
  item("hair-long", "hairStyle", "Long flow", 400, "#222222"),
  item("hair-afro", "hairStyle", "Afro", 500, "#222222"),
  item("hair-bald", "hairStyle", "Clean shave", 100, "#222222"),
  // Hair colour
  item("hc-black", "hairColor", "Black", 0, "#1c1c22"),
  item("hc-brown", "hairColor", "Brown", 0, "#5a3a22"),
  item("hc-blond", "hairColor", "Blond", 200, "#e8c766"),
  item("hc-red", "hairColor", "Flame red", 300, "#c63b22"),
  item("hc-blue", "hairColor", "Electric blue", 500, "#2563eb"),
  item("hc-pink", "hairColor", "Bubblegum", 500, "#ec4899"),
  item("hc-silver", "hairColor", "Silver fox", 600, "#cbd5e1"),
  // Face
  item("face-grin", "face", "Grin", 0, "#f2c79b"),
  item("face-focus", "face", "Locked in", 200, "#f2c79b"),
  item("face-wink", "face", "Wink", 300, "#f2c79b"),
  item("face-beard", "face", "Beard", 400, "#3a2a1c"),
  // Jerseys — equipment: small stat nudges
  item("jersey-home", "jersey", "Home whites", 0, "#f8fafc", "#1d4ed8", 0, 1),
  item("jersey-navy", "jersey", "Midnight navy", 300, "#1e3a8a", "#f8fafc", 1, 0),
  item("jersey-red", "jersey", "Crimson", 300, "#b91c1c", "#f8fafc", 1, 1),
  item("jersey-teal", "jersey", "Teal wave", 600, "#0f766e", "#fde68a", 2, 1),
  item("jersey-leopard", "jersey", "Leopard print", 1200, "#d97706", "#451a03", 3, 2),
  item("jersey-gold", "jersey", "Solid gold", 2500, "#f59e0b", "#78350f", 4, 3),
  // Pants
  item("pants-white", "pants", "Classic white", 0, "#f1f5f9", undefined, 0, 0),
  item("pants-grey", "pants", "Road grey", 200, "#94a3b8", undefined, 0, 1),
  item("pants-black", "pants", "Blackout", 500, "#18181b", undefined, 1, 1),
  item("pants-stripe", "pants", "Gold stripe", 900, "#f8fafc", "#f59e0b", 1, 2),
  // Cleats
  item("cleats-basic", "cleats", "Club cleats", 0, "#334155", "#f8fafc", 0, 0),
  item("cleats-red", "cleats", "Speed red", 350, "#dc2626", "#ffffff", 1, 1),
  item("cleats-neon", "cleats", "Neon volt", 700, "#a3e635", "#18181b", 2, 1),
  item("cleats-gold", "cleats", "Golden boots", 1600, "#f59e0b", "#451a03", 3, 2),
  // Glasses
  item("glasses-none", "glasses", "None", 0, "transparent"),
  item("glasses-shades", "glasses", "Shades", 400, "#111827"),
  item("glasses-sport", "glasses", "Sport wrap", 650, "#0ea5e9", undefined, 0, 2),
  item("glasses-star", "glasses", "Star shades", 1100, "#f59e0b", undefined, 1, 2),
  // Eye patch
  item("patch-none", "eyePatch", "None", 0, "transparent"),
  item("patch-pirate", "eyePatch", "Pirate patch", 450, "#111827", undefined, 1, 0),
  item("patch-skull", "eyePatch", "Skull patch", 900, "#e2e8f0", "#111827", 2, 1),
  // Hats / helmets — top gear, stat boosts like the rest of the kit
  item("helmet-blue", "helmet", "Team blue helmet", 0, "#1d4ed8", "#f8fafc", 0, 1),
  item("cap-navy", "helmet", "Classic navy cap", 250, "#1e3a8a", "#f8fafc", 0, 2),
  item("cap-red", "helmet", "Rally red cap", 550, "#dc2626", "#ffffff", 1, 2),
  item("helmet-red", "helmet", "Crimson shell", 400, "#b91c1c", "#ffffff", 1, 1),
  item("helmet-flame", "helmet", "Flame decal", 1000, "#18181b", "#f97316", 2, 2),
  item("helmet-gold", "helmet", "Golden dome", 2000, "#f59e0b", "#78350f", 3, 3),
  // Bats — the big stat lever, like the original
  item("bat-wood", "bat", "Sandlot wood", 0, "#c98a4b", "#8a5a2b", 0, 0),
  item("bat-maple", "bat", "Pro maple", 600, "#e0aa6e", "#7c4a21", 2, 1),
  item("bat-black", "bat", "Black barrel", 1200, "#27272a", "#f59e0b", 4, 2),
  item("bat-flame", "bat", "Flame bat", 2200, "#7f1d1d", "#f97316", 6, 3),
  item("bat-gold", "bat", "Golden slugger", 4000, "#fbbf24", "#92400e", 9, 5),
  // Stadiums — unlocked with Gold Balls, selected from the main menu.
  // Geometry/palette live in client/src/game/stadiums.ts (ids must match).
  item("stadium-slugger", "stadium", "Slugger Park", 0, "#14532d", "#e8c832"),
  item("stadium-harbor", "stadium", "Harbor Day Park", 1500, "#0f5e6b", "#f8fafc"),
  item("stadium-neon", "stadium", "Neon Dome", 3000, "#1b2a52", "#22d3ee"),
];

export const DEFAULT_SLUGGER: Record<Category, string> = {
  skin: "skin-3",
  hairStyle: "hair-spiky",
  hairColor: "hc-black",
  face: "face-grin",
  jersey: "jersey-home",
  pants: "pants-white",
  cleats: "cleats-basic",
  glasses: "glasses-none",
  eyePatch: "patch-none",
  helmet: "helmet-blue",
  bat: "bat-wood",
  stadium: "stadium-slugger",
};

export function findItem(id: string): Item | undefined {
  return CATALOG.find((i) => i.id === id);
}

/** Power/Contact derived from equipped gear. Base 10/10 like a rookie. */
export function sluggerStats(slugger: Record<string, string>): { power: number; contact: number } {
  let power = 10;
  let contact = 10;
  for (const id of Object.values(slugger)) {
    const it = findItem(id);
    if (it) {
      power += it.power;
      contact += it.contact;
    }
  }
  return { power, contact };
}

export const RANKS = [
  { name: "Rookie", at: 0 },
  { name: "Slugger", at: 150 },
  { name: "Star", at: 500 },
  { name: "Champion", at: 1200 },
  { name: "Master", at: 2500 },
  { name: "Legend", at: 5000 },
] as const;

export function rankFor(points: number): { name: string; nextAt: number | null } {
  let current: (typeof RANKS)[number] = RANKS[0];
  for (const r of RANKS) if (points >= r.at) current = r;
  const next = RANKS.find((r) => r.at > points);
  return { name: current.name, nextAt: next ? next.at : null };
}
