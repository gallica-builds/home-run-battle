// Customization catalog — pure data, no platform imports.
// This file is the single source of truth for the shop: the client renders
// it, the server prices purchases from it. Port note: translates 1:1 to a
// Rust `catalog` module (static slices of structs).
//
// Gear is more than colour: items carry a `pattern` design (pinstripes,
// hoops, sash, gradient, camo, flames, checker, carbon, neon, flag…)
// rendered as a canvas texture on the model, and sponsor deals reference
// the fictional stadium brands (client/src/game/brands.ts) whose patches
// land on the jersey, sleeve, helmet and bat barrel. All prices are Gold
// Balls earned by playing — there are no real-money purchases.

export type Category =
  | "skin" | "hairStyle" | "hairColor" | "face"
  | "jersey" | "pants" | "cleats" | "glasses" | "eyePatch"
  | "helmet" | "bat" | "gloves" | "wristbands" | "sponsor" | "stadium";

export interface Item {
  id: string;
  category: Category;
  name: string;
  price: number; // Gold Balls; 0 = free default
  color: string; // primary render color
  accent?: string;
  /** Design pattern rendered as a texture (see renderer patternTexture). */
  pattern?: string;
  /** Fictional sponsor brand id (sponsor category only). */
  brand?: string;
  power: number; // stat modifiers (equipment only, else 0)
  contact: number;
}

const item = (
  id: string, category: Category, name: string, price: number,
  color: string, accent?: string, power = 0, contact = 0,
  pattern?: string, brand?: string,
): Item => ({ id, category, name, price, color, accent, power, contact, pattern, brand });

// Equipment first — bat / hat / top / bottom / shoes / gloves /
// wristbands / sponsor carry the stat boosts; appearance categories
// follow. Stadiums are selected from the main menu, not this tab list.
export const CATEGORIES: { id: Category; label: string }[] = [
  { id: "bat", label: "Bat" },
  { id: "helmet", label: "Hat" },
  { id: "jersey", label: "Jersey" },
  { id: "pants", label: "Pants" },
  { id: "cleats", label: "Shoes" },
  { id: "gloves", label: "Gloves" },
  { id: "wristbands", label: "Wristbands" },
  { id: "sponsor", label: "Sponsor" },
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

  // Jerseys — patterns and designs, small stat nudges
  item("jersey-home", "jersey", "Home whites", 0, "#f8fafc", "#1d4ed8", 0, 1, "pinstripe"),
  item("jersey-navy", "jersey", "Midnight navy", 300, "#1e3a8a", "#f8fafc", 1, 0, "pinstripe"),
  item("jersey-red", "jersey", "Crimson hoops", 300, "#b91c1c", "#f8fafc", 1, 1, "hoops"),
  item("jersey-sash", "jersey", "Diagonal sash", 450, "#f8fafc", "#c81e3a", 1, 1, "sash"),
  item("jersey-teal", "jersey", "Teal wave gradient", 600, "#0f766e", "#fde68a", 2, 1, "gradient"),
  item("jersey-checker", "jersey", "Checkerboard", 750, "#18181b", "#f8fafc", 2, 2, "checker"),
  item("jersey-camo", "jersey", "Camo slugger", 900, "#3f6212", "#1a2e05", 3, 1, "camo"),
  item("jersey-flames", "jersey", "Flame front", 1100, "#18181b", "#f97316", 3, 2, "flames"),
  item("jersey-leopard", "jersey", "Leopard print", 1200, "#d97706", "#451a03", 3, 2, "leopard"),
  item("jersey-sunset", "jersey", "Sunset gradient", 1400, "#7c2d12", "#fbbf24", 3, 3, "gradient"),
  item("jersey-gold", "jersey", "Solid gold", 2500, "#f59e0b", "#78350f", 4, 3, "pinstripe"),

  // Pants — patterns too
  item("pants-white", "pants", "Classic white", 0, "#f1f5f9", "#cbd5e1", 0, 0, "pinstripe"),
  item("pants-grey", "pants", "Road grey", 200, "#94a3b8", "#64748b", 0, 1, "pinstripe"),
  item("pants-black", "pants", "Blackout", 500, "#18181b", "#3f3f46", 1, 1, "solid"),
  item("pants-stripe", "pants", "Gold stripe", 900, "#f8fafc", "#f59e0b", 1, 2, "sash"),
  item("pants-checker", "pants", "Checker legs", 800, "#f8fafc", "#18181b", 2, 1, "checker"),
  item("pants-camo", "pants", "Camo pants", 950, "#365314", "#14240a", 2, 2, "camo"),
  item("pants-gradient", "pants", "Dusk gradient", 1200, "#1e3a8a", "#7c3aed", 2, 3, "gradient"),
  item("pants-flames", "pants", "Flame legs", 1500, "#27272a", "#ef4444", 3, 2, "flames"),

  // Cleats / shoes — designs, not just colours
  item("cleats-basic", "cleats", "Club cleats", 0, "#334155", "#f8fafc", 0, 0, "stripe"),
  item("cleats-red", "cleats", "Speed red", 350, "#dc2626", "#ffffff", 1, 1, "stripe"),
  item("cleats-neon", "cleats", "Neon volt", 700, "#a3e635", "#18181b", 2, 1, "neon"),
  item("cleats-checker", "cleats", "Checker kicks", 850, "#f8fafc", "#18181b", 2, 2, "checker"),
  item("cleats-flames", "cleats", "Flame runners", 1200, "#18181b", "#f97316", 3, 2, "flames"),
  item("cleats-gradient", "cleats", "Aurora gradient", 1400, "#0ea5e9", "#a855f7", 3, 3, "gradient"),
  item("cleats-gold", "cleats", "Golden boots", 1600, "#f59e0b", "#451a03", 3, 2, "stripe"),

  // Batting gloves — wrapped on the handle, designs + grip stats
  item("gloves-team", "gloves", "Team batting gloves", 0, "#f8fafc", "#1d4ed8", 0, 0, "stripe"),
  item("gloves-red", "gloves", "Crimson grip", 300, "#b91c1c", "#f8fafc", 0, 1, "stripe"),
  item("gloves-black", "gloves", "Blackout grip", 550, "#18181b", "#f59e0b", 1, 1, "carbon"),
  item("gloves-neon", "gloves", "Neon grip", 800, "#22d3ee", "#0f172a", 1, 2, "neon"),
  item("gloves-flames", "gloves", "Flame grip", 1100, "#7f1d1d", "#fb923c", 2, 2, "flames"),
  item("gloves-gold", "gloves", "Golden grip", 1800, "#f59e0b", "#78350f", 3, 3, "stripe"),

  // Wristbands
  item("bands-none", "wristbands", "No wristbands", 0, "transparent", undefined, 0, 0, "solid"),
  item("bands-team", "wristbands", "Team bands", 200, "#1d4ed8", "#f8fafc", 0, 1, "hoops"),
  item("bands-red", "wristbands", "Rally red bands", 350, "#dc2626", "#ffffff", 1, 1, "hoops"),
  item("bands-checker", "wristbands", "Checker bands", 600, "#18181b", "#f8fafc", 1, 2, "checker"),
  item("bands-neon", "wristbands", "Neon bands", 750, "#a3e635", "#18181b", 2, 2, "neon"),
  item("bands-gold", "wristbands", "Gold bands", 1300, "#f59e0b", "#451a03", 2, 3, "hoops"),

  // Sponsor deals — fictional brands from the stadium boards. Signing
  // one puts its patch on your chest and sleeve, a sticker on your
  // helmet and its name down the bat barrel.
  item("sponsor-none", "sponsor", "No sponsor", 0, "transparent", undefined, 0, 0),
  item("sponsor-fizzpop", "sponsor", "Fizzpop Cola deal", 400, "#c81e3a", "#ffd23e", 1, 0, undefined, "fizzpop"),
  item("sponsor-crunchos", "sponsor", "Crunchos deal", 400, "#f59e0b", "#c81e3a", 0, 1, undefined, "crunchos"),
  item("sponsor-mangotango", "sponsor", "Mango Tango deal", 650, "#fb923c", "#16a34a", 1, 1, undefined, "mangotango"),
  item("sponsor-orbitgum", "sponsor", "Orbit Gum deal", 650, "#ec4899", "#a5f3fc", 0, 2, undefined, "orbitgum"),
  item("sponsor-kaiju", "sponsor", "Kaiju Ramen deal", 900, "#7f1d1d", "#fbbf24", 2, 1, undefined, "kaiju"),
  item("sponsor-powerpaws", "sponsor", "PowerPaws deal", 900, "#7c3aed", "#fbbf24", 1, 2, undefined, "powerpaws"),
  item("sponsor-skyhop", "sponsor", "Skyhop Air deal", 1200, "#0ea5e9", "#fef08a", 2, 2, undefined, "skyhop"),
  item("sponsor-novamobile", "sponsor", "Nova Mobile deal", 1500, "#123a7a", "#22d3ee", 2, 3, undefined, "novamobile"),
  item("sponsor-veloce", "sponsor", "Veloce deal", 1800, "#111827", "#a3e635", 3, 2, undefined, "veloce"),
  item("sponsor-torq", "sponsor", "Torq Tyres deal", 2100, "#18181b", "#f97316", 4, 2, undefined, "torq"),
  item("sponsor-lumina", "sponsor", "Lumina Bank deal", 2600, "#0f3d2e", "#f5c542", 3, 4, undefined, "lumina"),
  item("sponsor-solaris", "sponsor", "Solaris deal", 3200, "#1e293b", "#f59e0b", 5, 4, undefined, "solaris"),

  // Glasses
  item("glasses-none", "glasses", "None", 0, "transparent"),
  item("glasses-shades", "glasses", "Shades", 400, "#111827"),
  item("glasses-sport", "glasses", "Sport wrap", 650, "#0ea5e9", undefined, 0, 2),
  item("glasses-star", "glasses", "Star shades", 1100, "#f59e0b", undefined, 1, 2),
  // Eye patch
  item("patch-none", "eyePatch", "None", 0, "transparent"),
  item("patch-pirate", "eyePatch", "Pirate patch", 450, "#111827", undefined, 1, 0),
  item("patch-skull", "eyePatch", "Skull patch", 900, "#e2e8f0", "#111827", 2, 1),

  // Hats / helmets — designs with decals
  item("helmet-blue", "helmet", "Team blue helmet", 0, "#1d4ed8", "#f8fafc", 0, 1, "stripe"),
  item("cap-navy", "helmet", "Classic navy cap", 250, "#1e3a8a", "#f8fafc", 0, 2, "stripe"),
  item("cap-red", "helmet", "Rally red cap", 550, "#dc2626", "#ffffff", 1, 2, "stripe"),
  item("helmet-red", "helmet", "Crimson shell", 400, "#b91c1c", "#ffffff", 1, 1, "stripe"),
  item("helmet-checker", "helmet", "Checker dome", 800, "#f8fafc", "#18181b", 2, 2, "checker"),
  item("helmet-stars", "helmet", "Star dome", 950, "#1e3a8a", "#fbbf24", 2, 2, "stars"),
  item("helmet-flame", "helmet", "Flame decal", 1000, "#18181b", "#f97316", 2, 2, "flames"),
  item("helmet-gradient", "helmet", "Sunset dome", 1300, "#7c2d12", "#ec4899", 3, 2, "gradient"),
  item("helmet-gold", "helmet", "Golden dome", 2000, "#f59e0b", "#78350f", 3, 3, "stripe"),

  // Bats — designs down the barrel, the big stat lever like the original
  item("bat-wood", "bat", "Sandlot wood", 0, "#c98a4b", "#8a5a2b", 0, 0, "woodgrain"),
  item("bat-maple", "bat", "Pro maple", 600, "#e0aa6e", "#7c4a21", 2, 1, "woodgrain"),
  item("bat-black", "bat", "Black barrel", 1200, "#27272a", "#f59e0b", 4, 2, "stripe"),
  item("bat-carbon", "bat", "Carbon weave", 1600, "#18181b", "#52525b", 5, 3, "carbon"),
  item("bat-flag", "bat", "Flag barrel", 1900, "#f8fafc", "#c81e3a", 5, 4, "flag"),
  item("bat-flame", "bat", "Flame bat", 2200, "#7f1d1d", "#f97316", 6, 3, "flames"),
  item("bat-neon", "bat", "Neon slugger", 2800, "#0f172a", "#22d3ee", 7, 5, "neon"),
  item("bat-lightning", "bat", "Lightning bat", 3400, "#1e3a8a", "#fde047", 8, 5, "lightning"),
  item("bat-gold", "bat", "Golden slugger", 4000, "#fbbf24", "#92400e", 9, 5, "stripe"),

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
  gloves: "gloves-team",
  wristbands: "bands-none",
  sponsor: "sponsor-none",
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
