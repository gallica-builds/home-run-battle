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
  | "handedness" | "skin" | "body" | "hairStyle" | "hairColor" | "face" | "facialHair"
  | "jersey" | "jerseyNumber" | "nameplate" | "pants" | "cleats" | "glasses" | "eyePatch"
  | "helmet" | "bat" | "tape" | "gloves" | "wristbands" | "sleeves" | "sponsor" | "stadium";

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
  /** Printed text (jersey number / nameplate categories). */
  text?: string;
  /** Distinct silhouette (bat profile / hat overlay), not just colour. */
  shape?: string;
  power: number; // stat modifiers (equipment only, else 0)
  contact: number;
}

const item = (
  id: string, category: Category, name: string, price: number,
  color: string, accent?: string, power = 0, contact = 0,
  pattern?: string, brand?: string, shape?: string,
): Item => ({ id, category, name, price, color, accent, power, contact, pattern, brand, shape });

// Equipment first — bat / hat / top / bottom / shoes / gloves /
// wristbands / sponsor carry the stat boosts; appearance categories
// follow. Stadiums are selected from the main menu, not this tab list.
export const CATEGORIES: { id: Category; label: string }[] = [
  { id: "handedness", label: "Batting side" },
  { id: "bat", label: "Bat" },
  { id: "tape", label: "Bat tape" },
  { id: "helmet", label: "Hat" },
  { id: "jersey", label: "Jersey" },
  { id: "jerseyNumber", label: "Number" },
  { id: "nameplate", label: "Nameplate" },
  { id: "pants", label: "Pants" },
  { id: "cleats", label: "Shoes" },
  { id: "gloves", label: "Gloves" },
  { id: "wristbands", label: "Wristbands" },
  { id: "sleeves", label: "Sleeves" },
  { id: "sponsor", label: "Sponsor" },
  { id: "glasses", label: "Glasses" },
  { id: "eyePatch", label: "Eye patch" },
  { id: "body", label: "Body" },
  { id: "skin", label: "Skin" },
  { id: "hairStyle", label: "Hair" },
  { id: "hairColor", label: "Hair colour" },
  { id: "face", label: "Face" },
  { id: "facialHair", label: "Facial hair" },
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
  item("hc-pink", "hairColor", "Bubblegum pink", 500, "#ec4899"),
  item("hc-silver", "hairColor", "Silver fox", 600, "#cbd5e1"),
  // Face
  item("face-grin", "face", "Grin", 0, "#f2c79b"),
  item("face-focus", "face", "Locked in", 200, "#f2c79b"),
  item("face-wink", "face", "Wink", 300, "#f2c79b"),
  item("face-beard", "face", "Beard", 400, "#3a2a1c"),

  // Jerseys — patterns and designs, small stat nudges
  item("jersey-home", "jersey", "Home Whites Crest", 0, "#f8fafc", "#1d4ed8", 0, 1, "uniform"),
  item("jersey-navy", "jersey", "Midnight Crossed Bats", 300, "#1e3a8a", "#f8fafc", 1, 0, "pinstripe"),
  item("jersey-red", "jersey", "Crimson Chevron Crest", 300, "#b91c1c", "#f8fafc", 1, 1, "hoops"),
  item("jersey-sash", "jersey", "Star Sash Captain", 450, "#f8fafc", "#c81e3a", 1, 1, "sash"),
  item("jersey-teal", "jersey", "Lagoon Sunset", 600, "#0f766e", "#fde68a", 2, 1, "gradient"),
  item("jersey-checker", "jersey", "Grand Prix Shield", 750, "#18181b", "#f8fafc", 2, 2, "checker"),
  item("jersey-camo", "jersey", "Jungle Shield", 900, "#3f6212", "#1a2e05", 3, 1, "camo"),
  item("jersey-flames", "jersey", "Inferno", 1100, "#18181b", "#f97316", 3, 2, "flames"),
  item("jersey-leopard", "jersey", "Savanna Leopard", 1200, "#d97706", "#451a03", 3, 2, "leopard"),
  item("jersey-sunset", "jersey", "Ember Sunset", 1400, "#7c2d12", "#fbbf24", 3, 3, "sunburst"),
  item("jersey-gold", "jersey", "Midas Star", 2500, "#f59e0b", "#78350f", 4, 3, "stars"),

  // Pants — patterns too
  item("pants-white", "pants", "Home Whites", 0, "#f1f5f9", "#1d4ed8", 0, 0, "uniform"),
  item("pants-grey", "pants", "Road Grey Crest", 200, "#94a3b8", "#1e3a8a", 0, 1, "uniform"),
  item("pants-black", "pants", "Blackout Star", 500, "#18181b", "#3f3f46", 1, 1, "solid"),
  item("pants-stripe", "pants", "Gold Ribbon", 900, "#f8fafc", "#f59e0b", 1, 2, "sash"),
  item("pants-checker", "pants", "Grand Prix Shield", 800, "#f8fafc", "#18181b", 2, 1, "checker"),
  item("pants-camo", "pants", "Jungle Shield", 950, "#365314", "#14240a", 2, 2, "camo"),
  item("pants-gradient", "pants", "Dusk Planet", 1200, "#1e3a8a", "#c4b5fd", 2, 3, "planet"),
  item("pants-flames", "pants", "Inferno", 1500, "#27272a", "#ef4444", 3, 2, "flames"),

  // Cleats / shoes — designs, not just colours
  item("cleats-basic", "cleats", "Club Slugger Cleats", 0, "#1f2937", "#f8fafc", 0, 0, "plain"),
  item("cleats-red", "cleats", "Speed Red Racers", 350, "#dc2626", "#ffffff", 1, 1, "stripe"),
  item("cleats-neon", "cleats", "Neon Volt Racers", 700, "#a3e635", "#18181b", 2, 1, "neon"),
  item("cleats-checker", "cleats", "Grand Prix Kicks", 850, "#f8fafc", "#18181b", 2, 2, "checker"),
  item("cleats-flames", "cleats", "Inferno Runners", 1200, "#18181b", "#f97316", 3, 2, "flames"),
  item("cleats-gradient", "cleats", "Aurora Racers", 1400, "#0ea5e9", "#a5f3fc", 3, 3, "waves"),
  item("cleats-gold", "cleats", "Midas Boots", 1600, "#f59e0b", "#451a03", 3, 2, "stripe"),

  // Batting gloves — wrapped on the handle, designs + grip stats
  item("gloves-team", "gloves", "Slugger Team Grip", 0, "#f8fafc", "#1d4ed8", 0, 0, "plain"),
  item("gloves-red", "gloves", "Crimson Ribbon Grip", 300, "#b91c1c", "#f8fafc", 0, 1, "stripe"),
  item("gloves-black", "gloves", "Carbon Blackout Grip", 550, "#18181b", "#f59e0b", 1, 1, "carbon"),
  item("gloves-neon", "gloves", "Neon Circuit Grip", 800, "#22d3ee", "#0f172a", 1, 2, "neon"),
  item("gloves-flames", "gloves", "Inferno Grip", 1100, "#7f1d1d", "#fb923c", 2, 2, "flames"),
  item("gloves-gold", "gloves", "Midas Ribbon Grip", 1800, "#f59e0b", "#78350f", 3, 3, "stripe"),

  // Wristbands
  item("bands-none", "wristbands", "No wristbands", 0, "transparent", undefined, 0, 0, "solid"),
  item("bands-team", "wristbands", "Slugger Team Bands", 200, "#1d4ed8", "#f8fafc", 0, 1, "hoops"),
  item("bands-red", "wristbands", "Rally Red Bands", 350, "#dc2626", "#ffffff", 1, 1, "hoops"),
  item("bands-checker", "wristbands", "Grand Prix Bands", 600, "#18181b", "#f8fafc", 1, 2, "checker"),
  item("bands-neon", "wristbands", "Neon Volt Bands", 750, "#a3e635", "#18181b", 2, 2, "neon"),
  item("bands-gold", "wristbands", "Midas Bands", 1300, "#f59e0b", "#451a03", 2, 3, "hoops"),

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
  item("helmet-blue", "helmet", "Slugger Blue Shell", 0, "#1d4ed8", "#f8fafc", 0, 1, "plain"),
  item("cap-navy", "helmet", "Classic Navy Star Cap", 250, "#1e3a8a", "#f8fafc", 0, 2, "stripe"),
  item("cap-red", "helmet", "Rally Red Star Cap", 550, "#dc2626", "#ffffff", 1, 2, "stripe"),
  item("helmet-red", "helmet", "Crimson Ribbon Shell", 400, "#b91c1c", "#ffffff", 1, 1, "stripe"),
  item("helmet-checker", "helmet", "Grand Prix Dome", 800, "#f8fafc", "#18181b", 2, 2, "checker"),
  item("helmet-stars", "helmet", "All-Star Dome", 950, "#1e3a8a", "#fbbf24", 2, 2, "stars"),
  item("helmet-flame", "helmet", "Inferno Dome", 1000, "#18181b", "#f97316", 2, 2, "flames"),
  item("helmet-gradient", "helmet", "Ember Sunset Dome", 1300, "#7c2d12", "#ec4899", 3, 2, "gradient"),
  item("helmet-gold", "helmet", "Midas Dome", 2000, "#f59e0b", "#78350f", 3, 3, "stripe"),

  // Bats — designs down the barrel, the big stat lever like the original
  item("bat-wood", "bat", "Sandlot Slugger", 0, "#c98a4b", "#8a5a2b", 0, 0, "woodgrain"),
  item("bat-maple", "bat", "Pro Maple Slugger", 600, "#e0aa6e", "#7c4a21", 2, 1, "woodgrain"),
  item("bat-black", "bat", "Black Barrel Slugger", 1200, "#27272a", "#f59e0b", 4, 2, "stars"),
  item("bat-carbon", "bat", "Carbon Weave Slugger", 1600, "#18181b", "#52525b", 5, 3, "carbon"),
  item("bat-flag", "bat", "Stars and Stripes Slugger", 1900, "#f8fafc", "#c81e3a", 5, 4, "flag"),
  item("bat-flame", "bat", "Inferno Slugger", 2200, "#7f1d1d", "#f97316", 6, 3, "flames"),
  item("bat-neon", "bat", "Neon Circuit Slugger", 2800, "#0f172a", "#22d3ee", 7, 5, "neon"),
  item("bat-lightning", "bat", "Storm Split Slugger", 3400, "#1e3a8a", "#fde047", 8, 5, "lightning"),
  item("bat-gold", "bat", "Midas Slugger", 4000, "#fbbf24", "#92400e", 9, 5, "stars"),


  // ---- Expanded wardrobe: batting side, body, tape, sleeves, numbers,
  // nameplates, facial hair and many more designs per slot. All Gold
  // Balls only; stat nudges keep gear meaningful without pay-to-win.
  item("hand-right", "handedness", "Right-handed batter", 0, "#1d4ed8", "#f8fafc"),
  item("hand-left", "handedness", "Left-handed batter", 0, "#c81e3a", "#f8fafc"),
  // Body types (render scale + stat trade-offs)
  item("body-athletic", "body", "Athletic build", 0, "#334155", "#f8fafc", 0, 0),
  item("body-lean", "body", "Lean & quick", 300, "#0f766e", "#fde68a", -1, 2),
  item("body-bulky", "body", "Powerhouse frame", 600, "#7f1d1d", "#fbbf24", 3, -1),
  item("body-tall", "body", "Tall tower", 500, "#1e3a8a", "#f8fafc", 2, 0),
  item("body-compact", "body", "Compact sparkplug", 400, "#b45309", "#f8fafc", 0, 2),
  item("body-heavy", "body", "Heavy hitter", 900, "#18181b", "#f59e0b", 4, -1),
  // Extra skin tones
  item("skin-6", "skin", "Porcelain", 0, "#f7dcc0"),
  item("skin-7", "skin", "Warm sand", 0, "#eec39a"),
  item("skin-8", "skin", "Olive", 0, "#c99a68"),
  item("skin-9", "skin", "Chestnut", 0, "#96603a"),
  item("skin-10", "skin", "Espresso", 0, "#40240f"),
  // Extra hair styles (accessory meshes in the renderer)
  item("hair-bun", "hairStyle", "Top bun", 350, "#222222"),
  item("hair-ponytail", "hairStyle", "Ponytail", 350, "#222222"),
  item("hair-flattop", "hairStyle", "Flat top", 300, "#222222"),
  item("hair-curly", "hairStyle", "Curly mop", 400, "#222222"),
  item("hair-mullet", "hairStyle", "Mullet", 450, "#222222"),
  item("hair-sidepart", "hairStyle", "Side part", 250, "#222222"),
  item("hair-braids", "hairStyle", "Braids", 550, "#222222"),
  item("hair-fauxhawk", "hairStyle", "Faux hawk", 400, "#222222"),
  // Extra hair colours
  item("hc-auburn", "hairColor", "Auburn", 200, "#7c2d12"),
  item("hc-teal", "hairColor", "Teal", 500, "#0f766e"),
  item("hc-purple", "hairColor", "Violet", 500, "#7c3aed"),
  item("hc-green", "hairColor", "Slime green", 500, "#65a30d"),
  item("hc-orange", "hairColor", "Traffic orange", 450, "#ea580c"),
  item("hc-white", "hairColor", "Platinum white", 600, "#f8fafc"),
  item("hc-rainbow", "hairColor", "Rainbow streaks", 900, "#ec4899"),
  // Faces
  item("face-smirk", "face", "Smirk", 250, "#f2c79b"),
  item("face-grit", "face", "Gritted teeth", 350, "#f2c79b"),
  item("face-calm", "face", "Ice calm", 300, "#f2c79b"),
  item("face-shout", "face", "Battle shout", 450, "#f2c79b"),
  // Facial hair (accessory meshes; colour follows hair colour)
  item("fh-none", "facialHair", "Clean shaven", 0, "transparent"),
  item("fh-stubble", "facialHair", "Stubble", 200, "#3a2a1c"),
  item("fh-moustache", "facialHair", "Moustache", 300, "#3a2a1c"),
  item("fh-goatee", "facialHair", "Goatee", 350, "#3a2a1c"),
  item("fh-fullbeard", "facialHair", "Full beard", 500, "#3a2a1c"),
  item("fh-mutton", "facialHair", "Mutton chops", 550, "#3a2a1c"),
  item("fh-handlebar", "facialHair", "Handlebar", 650, "#3a2a1c"),
  // Jersey numbers + nameplates (printed on the back)
  ...["7", "3", "9", "13", "21", "27", "34", "42", "55", "99", "00", "1"].map((n, i) => ({
    ...item(`num-${n}`, "jerseyNumber", `Number ${n}`, i === 0 ? 0 : 150 + i * 40, "#1d4ed8", "#f8fafc"),
    text: n,
  })),
  ...["SLUGGER", "ACE", "ROCKET", "CAPTAIN", "COMET", "TITAN", "VIPER", "LEGEND", "NO MERCY", "KING"].map((n, i) => ({
    ...item(`name-${n.toLowerCase().replace(/ /g, "-")}`, "nameplate", `“${n}” nameplate`, i === 0 ? 0 : 250 + i * 60, "#c81e3a", "#ffd23e"),
    text: n,
  })),
  // Bat tape / grip designs
  item("tape-classic", "tape", "Classic Slugger Tape", 0, "#18181b", "#f8fafc", 0, 0, "plain"),
  item("tape-red", "tape", "Rally Red Tape", 250, "#dc2626", "#ffffff", 0, 1, "hoops"),
  item("tape-camo", "tape", "Jungle Ambush Tape", 450, "#3f6212", "#1a2e05", 1, 1, "camo"),
  item("tape-neon", "tape", "Neon Circuit Tape", 600, "#22d3ee", "#0f172a", 1, 2, "neon"),
  item("tape-flames", "tape", "Inferno Tape", 750, "#7f1d1d", "#fb923c", 2, 1, "flames"),
  item("tape-checker", "tape", "Grand Prix Tape", 650, "#18181b", "#f8fafc", 1, 2, "checker"),
  item("tape-gold", "tape", "Midas Foil Tape", 1200, "#f59e0b", "#78350f", 2, 2, "stripe"),
  item("tape-rainbow", "tape", "Rainbow Rings Tape", 900, "#7c3aed", "#fbbf24", 1, 3, "tiedye"),
  // Compression sleeves
  item("sleeves-team", "sleeves", "Slugger Team Sleeves", 0, "#1d4ed8", "#f8fafc", 0, 0, "plain"),
  item("sleeves-white", "sleeves", "Clean White Sleeves", 200, "#f8fafc", "#1d4ed8", 0, 1, "solid"),
  item("sleeves-black", "sleeves", "Carbon Blackout Sleeves", 400, "#18181b", "#3f3f46", 1, 1, "carbon"),
  item("sleeves-red", "sleeves", "Crimson Chevron Sleeves", 450, "#b91c1c", "#f8fafc", 1, 1, "hoops"),
  item("sleeves-neon", "sleeves", "Neon Volt Sleeves", 700, "#a3e635", "#18181b", 2, 1, "neon"),
  item("sleeves-flames", "sleeves", "Inferno Sleeves", 900, "#18181b", "#f97316", 2, 2, "flames"),
  item("sleeves-camo", "sleeves", "Jungle Ambush Sleeves", 800, "#3f6212", "#1a2e05", 2, 1, "camo"),
  item("sleeves-checker", "sleeves", "Grand Prix Sleeves", 750, "#f8fafc", "#18181b", 1, 2, "checker"),
  item("sleeves-gradient", "sleeves", "Aurora Sleeves", 1000, "#0ea5e9", "#a5f3fc", 2, 2, "waves"),
  item("sleeves-gold", "sleeves", "Midas Ribbon Sleeves", 1400, "#f59e0b", "#78350f", 3, 2, "stripe"),
  // More jerseys
  item("jersey-green", "jersey", "Emerald Crossed Bats", 350, "#065f46", "#f8fafc", 1, 1, "pinstripe"),
  item("jersey-purple", "jersey", "Royal Star Sash", 500, "#581c87", "#fbbf24", 2, 1, "sash"),
  item("jersey-orange", "jersey", "Blaze Chevron", 550, "#ea580c", "#18181b", 2, 1, "hoops"),
  item("jersey-sky", "jersey", "Sky Rays", 450, "#38bdf8", "#0c4a6e", 1, 2, "sunburst"),
  item("jersey-pink", "jersey", "Bubblegum Chevron", 650, "#ec4899", "#fdf2f8", 2, 2, "hoops"),
  item("jersey-neon", "jersey", "Neon Circuit Bolt", 1300, "#0f172a", "#22d3ee", 3, 3, "neon"),
  item("jersey-stars", "jersey", "All-Star Spangle", 1100, "#1e3a8a", "#fbbf24", 3, 2, "stars"),
  item("jersey-lightning", "jersey", "Storm Split", 1500, "#1e293b", "#fde047", 4, 2, "lightning"),
  item("jersey-carbon", "jersey", "Carbon Weave Pro", 1600, "#18181b", "#52525b", 4, 3, "carbon"),
  item("jersey-flag", "jersey", "Stars and Stripes", 1700, "#f8fafc", "#c81e3a", 4, 3, "flag"),
  // More pants
  item("pants-navy", "pants", "Navy Star", 300, "#1e3a8a", "#f8fafc", 1, 0, "solid"),
  item("pants-red", "pants", "Crimson Ribbon", 450, "#991b1b", "#f8fafc", 1, 1, "stripe"),
  item("pants-neon", "pants", "Neon Circuit", 1100, "#0f172a", "#a3e635", 3, 2, "neon"),
  item("pants-stars", "pants", "All-Star", 1000, "#1e3a8a", "#fbbf24", 2, 2, "stars"),
  item("pants-gold", "pants", "Midas Star", 1800, "#f59e0b", "#78350f", 3, 3, "stars"),
  item("pants-leopard", "pants", "Savanna Leopard", 1300, "#d97706", "#451a03", 3, 2, "leopard"),
  // More shoes
  item("cleats-blue", "cleats", "Royal Racers", 300, "#1d4ed8", "#f8fafc", 1, 0, "stripe"),
  item("cleats-white", "cleats", "Clean White Racers", 400, "#f8fafc", "#cbd5e1", 0, 2, "solid"),
  item("cleats-camo", "cleats", "Jungle Ambush Cleats", 900, "#3f6212", "#1a2e05", 2, 2, "camo"),
  item("cleats-stars", "cleats", "All-Star Runners", 1000, "#1e3a8a", "#fbbf24", 2, 2, "stars"),
  item("cleats-lightning", "cleats", "Storm Split Kicks", 1500, "#1e293b", "#fde047", 4, 2, "lightning"),
  item("cleats-carbon", "cleats", "Carbon Racers", 1600, "#18181b", "#52525b", 3, 3, "carbon"),
  // More hats / helmets
  item("cap-black", "helmet", "Blackout Star Cap", 300, "#18181b", "#f8fafc", 1, 1, "stripe"),
  item("cap-green", "helmet", "Emerald Star Cap", 350, "#065f46", "#f8fafc", 1, 2, "stripe"),
  item("helmet-navy", "helmet", "Navy Ribbon Shell", 450, "#1e3a8a", "#f8fafc", 1, 2, "stripe"),
  item("helmet-neon", "helmet", "Neon Circuit Dome", 1200, "#0f172a", "#22d3ee", 3, 2, "neon"),
  item("helmet-camo", "helmet", "Jungle Ambush Dome", 1000, "#3f6212", "#1a2e05", 2, 2, "camo"),
  item("helmet-lightning", "helmet", "Storm Split Dome", 1500, "#1e293b", "#fde047", 3, 3, "lightning"),
  item("helmet-carbon", "helmet", "Carbon Weave Dome", 1600, "#18181b", "#52525b", 3, 3, "carbon"),
  item("cap-backwards", "helmet", "Backwards Star Cap", 600, "#c81e3a", "#ffd23e", 2, 1, "sash"),
  // More bats
  item("bat-blue", "bat", "Royal Crest Slugger", 900, "#1d4ed8", "#f8fafc", 3, 2, "pinstripe"),
  item("bat-red", "bat", "Crimson Chevron Slugger", 1000, "#b91c1c", "#f8fafc", 4, 1, "hoops"),
  item("bat-camo", "bat", "Jungle Shield Slugger", 2000, "#3f6212", "#1a2e05", 6, 3, "camo"),
  item("bat-checker", "bat", "Grand Prix Slugger", 2100, "#f8fafc", "#18181b", 6, 4, "checker"),
  item("bat-gradient", "bat", "Ember Sunset Slugger", 2600, "#7c2d12", "#fbbf24", 7, 4, "sunburst"),
  item("bat-stars", "bat", "All-Star Slugger", 3000, "#1e3a8a", "#fbbf24", 8, 4, "stars"),
  item("bat-leopard", "bat", "Savanna Leopard Slugger", 3200, "#d97706", "#451a03", 8, 5, "leopard"),
  // More gloves / bands / glasses / patches
  item("gloves-blue", "gloves", "Royal Ribbon Grip", 350, "#1d4ed8", "#f8fafc", 0, 1, "stripe"),
  item("gloves-camo", "gloves", "Jungle Ambush Grip", 850, "#3f6212", "#1a2e05", 1, 2, "camo"),
  item("gloves-checker", "gloves", "Grand Prix Grip", 900, "#f8fafc", "#18181b", 2, 2, "checker"),
  item("bands-blue", "wristbands", "Royal Bands", 250, "#1d4ed8", "#f8fafc", 0, 1, "hoops"),
  item("bands-flames", "wristbands", "Inferno Bands", 850, "#7f1d1d", "#fb923c", 2, 1, "flames"),
  item("bands-camo", "wristbands", "Jungle Ambush Bands", 700, "#3f6212", "#1a2e05", 1, 2, "camo"),
  item("glasses-aviator", "glasses", "Aviators", 550, "#b45309", undefined, 1, 1),
  item("glasses-neon", "glasses", "Neon visor", 850, "#22d3ee", undefined, 1, 3),
  item("glasses-heart", "glasses", "Heart shades", 950, "#ec4899", undefined, 2, 2),
  item("glasses-mono", "glasses", "Monocle", 1200, "#f59e0b", undefined, 2, 3),
  item("patch-star", "eyePatch", "Star patch", 700, "#1e3a8a", "#fbbf24", 2, 1),
  item("patch-flame", "eyePatch", "Flame patch", 850, "#7f1d1d", "#fb923c", 2, 2),
  item("patch-gold", "eyePatch", "Gold patch", 1400, "#f59e0b", "#78350f", 3, 2),


  // ---- Design expansion: distinct patterns + silhouettes per slot.
  // Every entry below is a different DESIGN (polka, argyle, plaid,
  // waves, circuit, confetti, zebra, galaxy, tie-dye, bricks,
  // houndstooth, mesh, sunburst) or a different SHAPE (bat profile,
  // hat overlay, no-hat hairstyle look) — never a bare recolour.
  item("helmet-none", "helmet", "No hat — show the hair", 0, "transparent", undefined, 0, 1, "solid"),
  item("cap-visor", "helmet", "Sun Visor", 500, "#f8fafc", "#c81e3a", 1, 2, "stripe"),
  item("helmet-earflap", "helmet", "Earflap Pro Shell", 900, "#1e3a8a", "#fbbf24", 2, 3, "stripe"),
  item("helmet-mascot", "helmet", "Mascot Ears Shell", 1400, "#ec4899", "#fdf2f8", 3, 2, "polka"),
  item("helmet-polka", "helmet", "Baseball Polka Dome", 850, "#f8fafc", "#c81e3a", 2, 2, "polka"),
  item("helmet-galaxy", "helmet", "Galaxy Dome", 1700, "#1e1b4b", "#a5b4fc", 3, 3, "galaxy"),
  item("cap-argyle", "helmet", "Argyle Club Cap", 700, "#065f46", "#fde68a", 1, 3, "argyle"),
  item("cap-plaid", "helmet", "Lumberjack Plaid Cap", 650, "#7f1d1d", "#f8fafc", 1, 2, "plaid"),
  // Bat silhouettes
  item("bat-torpedo", "bat", "Torpedo Slugger", 2400, "#7c2d12", "#fbbf24", 7, 4, "bolt", undefined, "torpedo"),
  item("bat-axe", "bat", "Axe-Handle Slugger", 2000, "#334155", "#a3e635", 6, 5, "carbon", undefined, "axe"),
  item("bat-fungo", "bat", "Fungo Trainer", 800, "#d6a35c", "#8a5a2b", 2, 6, "woodgrain", undefined, "fungo"),
  item("bat-bottle", "bat", "Nebula Bottle Slugger", 2600, "#581c87", "#f0abfc", 8, 3, "planet", undefined, "bottle"),
  item("bat-skinny", "bat", "Skinny Whip Slugger", 1500, "#0f766e", "#99f6e4", 4, 6, "waves", undefined, "skinny"),
  item("bat-galaxy", "bat", "Galaxy Planet", 3600, "#1e1b4b", "#c4b5fd", 8, 6, "galaxy"),
  item("bat-zebra", "bat", "Zebra Crossing Slugger", 2300, "#f8fafc", "#18181b", 6, 4, "zebra"),
  item("bat-circuit", "bat", "Circuit Board Slugger", 3100, "#052e16", "#4ade80", 7, 6, "circuit"),
  // Jersey designs
  item("jersey-polka", "jersey", "Polka Ballpark", 800, "#fdf2f8", "#db2777", 2, 2, "polka"),
  item("jersey-argyle", "jersey", "Argyle Club Crest", 950, "#14532d", "#fde68a", 2, 3, "argyle"),
  item("jersey-plaid", "jersey", "Lumberjack Plaid", 900, "#7f1d1d", "#f8fafc", 3, 1, "plaid"),
  item("jersey-waves", "jersey", "Ocean Swell", 1050, "#0c4a6e", "#7dd3fc", 2, 3, "waves"),
  item("jersey-circuit", "jersey", "Circuit Board", 1450, "#052e16", "#4ade80", 3, 3, "circuit"),
  item("jersey-confetti", "jersey", "Confetti Burst", 1150, "#312e81", "#fbbf24", 3, 2, "confetti"),
  item("jersey-zebra", "jersey", "Zebra Crossing", 1250, "#f8fafc", "#18181b", 3, 3, "zebra"),
  item("jersey-galaxy", "jersey", "Galaxy Slugger", 1900, "#1e1b4b", "#c4b5fd", 4, 4, "galaxy"),
  item("jersey-tiedye", "jersey", "Tie-Dye Rings", 1100, "#7c3aed", "#fbbf24", 3, 2, "tiedye"),
  item("jersey-bricks", "jersey", "Brick Wall Star", 1000, "#991b1b", "#fecaca", 3, 2, "bricks"),
  item("jersey-sunburst", "jersey", "Sunburst Rays", 1350, "#7c2d12", "#fde047", 4, 2, "sunburst"),
  item("jersey-mesh", "jersey", "Honeycomb Mesh", 700, "#164e63", "#a5f3fc", 1, 3, "mesh"),
  // Pants designs
  item("pants-polka", "pants", "Polka Ballpark", 850, "#1e3a8a", "#f8fafc", 2, 2, "polka"),
  item("pants-plaid", "pants", "Lumberjack Plaid", 950, "#14532d", "#fde68a", 2, 3, "plaid"),
  item("pants-waves", "pants", "Ocean Swell", 1050, "#0c4a6e", "#7dd3fc", 3, 2, "waves"),
  item("pants-zebra", "pants", "Zebra Crossing", 1200, "#f8fafc", "#18181b", 3, 2, "zebra"),
  item("pants-galaxy", "pants", "Galaxy Planet", 1700, "#1e1b4b", "#a5b4fc", 3, 3, "galaxy"),
  item("pants-houndstooth", "pants", "Houndstooth Tailor", 1300, "#f8fafc", "#18181b", 3, 3, "houndstooth"),
  item("pants-confetti", "pants", "Confetti Burst", 1100, "#312e81", "#f472b6", 2, 3, "confetti"),
  // Shoes designs
  item("cleats-polka", "cleats", "Baseball Polka Kicks", 800, "#fdf2f8", "#db2777", 2, 2, "polka"),
  item("cleats-waves", "cleats", "Ocean Swell Runners", 1050, "#0c4a6e", "#38bdf8", 3, 2, "waves"),
  item("cleats-galaxy", "cleats", "Galaxy Racers", 1750, "#1e1b4b", "#c4b5fd", 4, 3, "galaxy"),
  item("cleats-zebra", "cleats", "Zebra Sprinters", 1150, "#f8fafc", "#18181b", 3, 2, "zebra"),
  item("cleats-circuit", "cleats", "Circuit Racers", 1500, "#052e16", "#4ade80", 3, 3, "circuit"),
  item("cleats-sunburst", "cleats", "Sunburst Racers", 1300, "#7c2d12", "#fde047", 4, 2, "sunburst"),
  // Gloves / bands / sleeves / tape designs
  item("gloves-polka", "gloves", "Baseball Polka Grip", 750, "#fdf2f8", "#db2777", 1, 2, "polka"),
  item("gloves-galaxy", "gloves", "Galaxy Grip", 1500, "#1e1b4b", "#c4b5fd", 2, 3, "galaxy"),
  item("gloves-circuit", "gloves", "Circuit Grip", 1250, "#052e16", "#4ade80", 2, 3, "circuit"),
  item("bands-polka", "wristbands", "Baseball Polka Bands", 650, "#f8fafc", "#c81e3a", 1, 2, "polka"),
  item("bands-galaxy", "wristbands", "Galaxy Bands", 1200, "#1e1b4b", "#a5b4fc", 2, 3, "galaxy"),
  item("bands-waves", "wristbands", "Ocean Swell Bands", 800, "#0c4a6e", "#7dd3fc", 2, 2, "waves"),
  item("sleeves-polka", "sleeves", "Baseball Polka Sleeves", 800, "#fdf2f8", "#db2777", 2, 2, "polka"),
  item("sleeves-galaxy", "sleeves", "Galaxy Sleeves", 1500, "#1e1b4b", "#c4b5fd", 3, 3, "galaxy"),
  item("sleeves-circuit", "sleeves", "Circuit Sleeves", 1300, "#052e16", "#4ade80", 3, 3, "circuit"),
  item("sleeves-tiedye", "sleeves", "Tie-Dye Sleeves", 1000, "#7c3aed", "#fbbf24", 2, 2, "tiedye"),
  item("tape-polka", "tape", "Baseball Polka Tape", 600, "#f8fafc", "#c81e3a", 1, 2, "polka"),
  item("tape-galaxy", "tape", "Galaxy Tape", 1100, "#1e1b4b", "#a5b4fc", 2, 2, "galaxy"),
  item("tape-zebra", "tape", "Zebra Tape", 800, "#f8fafc", "#18181b", 1, 3, "zebra"),
  item("tape-circuit", "tape", "Circuit Tape", 950, "#052e16", "#4ade80", 2, 3, "circuit"),
  // Hair / face / body variety
  item("hair-curtains", "hairStyle", "Curtains", 300, "#222222"),
  item("hair-quiff", "hairStyle", "Quiff", 350, "#222222"),
  item("hair-dreads", "hairStyle", "Dreadlocks", 600, "#222222"),
  item("hair-bowl", "hairStyle", "Bowl cut", 250, "#222222"),
  item("hair-waves", "hairStyle", "Waves", 300, "#222222"),
  item("hair-shag", "hairStyle", "Shaggy mop", 400, "#222222"),
  item("face-cheeky", "face", "Cheeky tongue-out", 400, "#f2c79b"),
  item("face-sleepy", "face", "Sleepy calm", 250, "#f2c79b"),
  item("face-determined", "face", "Determined", 300, "#f2c79b"),
  item("face-starstruck", "face", "Starstruck", 500, "#f2c79b"),
  // More hat silhouettes — every one removable via "No hat" above.
  item("hat-beanie", "helmet", "Rally Beanie", 450, "#7c2d12", "#fbbf24", 1, 2, "hoops"),
  item("hat-bucket", "helmet", "Jungle Bucket", 550, "#365314", "#fde68a", 1, 2, "camo"),
  item("hat-cowboy", "helmet", "Mesa Cowboy", 900, "#92400e", "#451a03", 2, 2, "stripe"),
  item("cap-trucker", "helmet", "Mesh Trucker", 500, "#0f766e", "#f8fafc", 1, 3, "mesh"),
  item("hat-headband", "helmet", "Rally Headband", 350, "#c81e3a", "#ffd23e", 1, 2, "hoops"),
  item("body-lanky", "body", "Lanky reach", 450, "#0f766e", "#fde68a", 1, 2),
  item("body-round", "body", "Round powerhouse", 700, "#7c2d12", "#fbbf24", 4, 0),

  // Render sets — designed from generated outfit/bat concept sheets
  // (private repo reference/outfits): each jersey, pants and bat is
  // its own artwork, not a colour swap.
  item("jersey-wavecrest", "jersey", "Great Wave Curl", 1600, "#0f5e6b", "#f0fdfa", 3, 3, "wavecrest"),
  item("pants-wavecrest", "pants", "Great Wave Hem", 1400, "#0f5e6b", "#ccfbf1", 3, 2, "wavecrest"),
  item("bat-wavecrest", "bat", "Great Wave Slugger", 3200, "#0f5e6b", "#f0fdfa", 7, 5, "wavecrest"),
  item("jersey-dragon", "jersey", "Golden Dragon Coil", 2400, "#111111", "#d4a017", 5, 3, "dragon"),
  item("pants-dragon", "pants", "Dragon Tail", 2000, "#111111", "#d4a017", 4, 3, "dragon"),
  item("bat-dragon", "bat", "Dragon Coil Slugger", 4200, "#111111", "#d4a017", 9, 5, "dragon"),
  item("jersey-sunrise", "jersey", "Sunrise Rays", 1500, "#fff7e6", "#f4512e", 3, 3, "sunburst"),
  item("pants-sunrise", "pants", "Sunrise Navy", 1300, "#12275e", "#f4512e", 2, 3, "sunburst"),
  item("bat-sunrise", "bat", "Sunrise Slugger", 3000, "#f3e2c2", "#f4512e", 7, 4, "sunburst"),
  item("jersey-planet", "jersey", "Ringed Planet", 2200, "#3b1470", "#c084fc", 4, 4, "planet"),
  item("pants-planet", "pants", "Starfield", 1800, "#241254", "#e9d5ff", 3, 4, "planet"),
  item("bat-planet", "bat", "Ringed Planet Slugger", 4000, "#2e1065", "#e9d5ff", 8, 6, "planet"),
  item("jersey-bamboo", "jersey", "Bamboo Grove", 1400, "#f8fafc", "#2e7d4f", 2, 4, "bamboo"),
  item("pants-bamboo", "pants", "Sage Bamboo", 1200, "#7fae8d", "#1e5631", 2, 3, "bamboo"),
  item("bat-bamboo", "bat", "Bamboo Stalk Slugger", 2800, "#d9b878", "#2e7d4f", 6, 6, "bamboo", undefined, "bamboo"),
  item("jersey-bolt", "jersey", "Lightning Split", 1700, "#c81e2b", "#ffffff", 4, 3, "bolt"),
  item("pants-bolt", "pants", "Bolt Leg", 1500, "#2b2f36", "#e8321c", 3, 3, "bolt"),
  item("bat-bolt", "bat", "Lightning Split Slugger", 3400, "#a3121f", "#ffffff", 8, 4, "bolt"),
  item("bat-lava", "bat", "Lava Club", 4400, "#1c0a06", "#f97316", 10, 3, "lava", undefined, "club"),
  item("bat-frost", "bat", "Frost Crystal", 4400, "#7dd3fc", "#ffffff", 8, 7, "frost", undefined, "crystal"),


  // Hero artwork sets — each design is a composed emblem (kaiju
  // head, comet rocket, crown, harbour anchor, tiger) carried
  // across jersey, pants, bat, hat and shoes. Names match the art.
  item("jersey-kaiju", "jersey", "Kaiju Rampage", 2100, "#7f1d1d", "#fbbf24", 5, 3, "kaiju"),
  item("pants-kaiju", "pants", "Kaiju Rampage", 1700, "#450a0a", "#fbbf24", 4, 3, "kaiju"),
  item("bat-kaiju", "bat", "Kaiju Rampage Slugger", 4300, "#7f1d1d", "#fbbf24", 10, 4, "kaiju"),
  item("helmet-kaiju", "helmet", "Kaiju Rampage Dome", 1600, "#7f1d1d", "#fbbf24", 3, 3, "kaiju"),
  item("cleats-kaiju", "cleats", "Kaiju Rampage Racers", 1700, "#450a0a", "#fbbf24", 4, 3, "kaiju"),
  item("jersey-rocket", "jersey", "Comet Rocket", 2000, "#172554", "#7dd3fc", 4, 4, "rocket"),
  item("pants-rocket", "pants", "Comet Rocket", 1600, "#1e3a8a", "#7dd3fc", 3, 4, "rocket"),
  item("bat-rocket", "bat", "Comet Rocket Slugger", 4100, "#172554", "#7dd3fc", 9, 5, "rocket"),
  item("helmet-rocket", "helmet", "Comet Rocket Dome", 1500, "#172554", "#7dd3fc", 3, 3, "rocket"),
  item("cleats-rocket", "cleats", "Comet Rocket Racers", 1600, "#1e3a8a", "#f97316", 3, 4, "rocket"),
  item("jersey-crown", "jersey", "Crown Champion", 2300, "#581c87", "#f5c542", 5, 4, "crown"),
  item("pants-crown", "pants", "Crown Champion", 1900, "#3b0764", "#f5c542", 4, 4, "crown"),
  item("bat-crown", "bat", "Crown Champion Slugger", 4500, "#581c87", "#f5c542", 10, 5, "crown"),
  item("helmet-crown", "helmet", "Crown Champion Dome", 1800, "#581c87", "#f5c542", 4, 3, "crown"),
  item("cleats-crown", "cleats", "Crown Champion Racers", 1800, "#3b0764", "#f5c542", 4, 4, "crown"),
  item("jersey-anchor", "jersey", "Harbour Anchor", 1700, "#0f5e6b", "#fef3c7", 4, 4, "anchor"),
  item("pants-anchor", "pants", "Harbour Anchor", 1400, "#164e63", "#fef3c7", 3, 3, "anchor"),
  item("bat-anchor", "bat", "Harbour Anchor Slugger", 3700, "#0f5e6b", "#fef3c7", 8, 5, "anchor"),
  item("helmet-anchor", "helmet", "Harbour Anchor Dome", 1300, "#0f5e6b", "#fef3c7", 3, 3, "anchor"),
  item("cleats-anchor", "cleats", "Harbour Anchor Racers", 1400, "#164e63", "#f5c542", 3, 4, "anchor"),
  item("jersey-tiger", "jersey", "Tiger Claw", 1900, "#ea580c", "#18181b", 5, 3, "tiger"),
  item("pants-tiger", "pants", "Tiger Claw", 1500, "#7c2d12", "#fbbf24", 4, 3, "tiger"),
  item("bat-tiger", "bat", "Tiger Claw Slugger", 4000, "#ea580c", "#18181b", 9, 4, "tiger"),
  item("helmet-tiger", "helmet", "Tiger Claw Dome", 1400, "#ea580c", "#18181b", 3, 3, "tiger"),
  item("cleats-tiger", "cleats", "Tiger Claw Racers", 1500, "#7c2d12", "#fbbf24", 4, 3, "tiger"),

  // Stadiums — unlocked with Gold Balls, selected from the main menu.
  // Geometry/palette live in client/src/game/stadiums.ts (ids must match).
  item("stadium-slugger", "stadium", "Slugger Park", 0, "#14532d", "#e8c832"),
  item("stadium-harbor", "stadium", "Harbor Day Park", 1500, "#0f5e6b", "#f8fafc"),
  item("stadium-neon", "stadium", "Neon Dome", 3000, "#1b2a52", "#22d3ee"),
  item("stadium-mesa", "stadium", "Mesa Sunset Park", 2200, "#7c3f21", "#ffd23e"),
  item("stadium-palm", "stadium", "Palm Cove", 1800, "#0b5563", "#ffd23e"),
  item("stadium-aurora", "stadium", "Aurora Field", 4200, "#0d2f3f", "#2ee6a8"),
];

export const DEFAULT_SLUGGER: Record<Category, string> = {
  handedness: "hand-right",
  body: "body-athletic",
  facialHair: "fh-none",
  jerseyNumber: "num-7",
  nameplate: "name-slugger",
  tape: "tape-classic",
  sleeves: "sleeves-team",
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

/* Themed gear sets: equip enough matching pieces and the set wakes up —
   bonus Power/Control on top of the pieces, plus a gameplay effect that
   fires in Arcade/Duel (see modes.ts). Full set = extra stats. */
export interface GearSet {
  id: string;
  name: string;
  icon: string;
  items: string[];
  /** Pieces needed to activate the effect. */
  need: number;
  power: number;
  contact: number;
  /** Gameplay effect, shown in the shop and when it fires. */
  effect: string;
}

export const SETS: GearSet[] = [
  {
    id: "flame", name: "Inferno Set", icon: "🔥", need: 3, power: 3, contact: 0,
    items: ["jersey-flames", "pants-flames", "cleats-flames", "gloves-flames", "helmet-flame", "bat-flame", "tape-flames", "sleeves-flames", "bands-flames"],
    effect: "Combo bonus runs hotter",
  },
  {
    id: "gold", name: "Midas Set", icon: "🪙", need: 3, power: 2, contact: 2,
    items: ["jersey-gold", "pants-gold", "cleats-gold", "gloves-gold", "helmet-gold", "bat-gold", "tape-gold", "sleeves-gold", "bands-gold"],
    effect: "+10% points on every scoring hit",
  },
  {
    id: "checker", name: "Checker Set", icon: "🏁", need: 3, power: 0, contact: 3,
    items: ["jersey-checker", "pants-checker", "cleats-checker", "helmet-checker", "bands-checker", "tape-checker", "sleeves-checker", "gloves-checker", "bat-checker"],
    effect: "Called-shot bonus doubled",
  },
  {
    id: "neon", name: "Neon Set", icon: "⚡", need: 3, power: 2, contact: 1,
    items: ["jersey-neon", "pants-neon", "cleats-neon", "gloves-neon", "helmet-neon", "bat-neon", "tape-neon", "sleeves-neon", "bands-neon"],
    effect: "Cycle bonus +150 extra",
  },
  {
    id: "camo", name: "Camo Set", icon: "🌿", need: 3, power: 1, contact: 2,
    items: ["jersey-camo", "pants-camo", "cleats-camo", "helmet-camo", "bat-camo", "tape-camo", "sleeves-camo", "gloves-camo", "bands-camo"],
    effect: "Board, floodlight & pole bonuses +50 extra",
  },
  {
    id: "carbon", name: "Carbon Set", icon: "🖤", need: 3, power: 3, contact: 1,
    items: ["jersey-carbon", "cleats-carbon", "helmet-carbon", "bat-carbon", "sleeves-black", "gloves-black"],
    effect: "Out-of-the-park bonus +75",
  },
  {
    id: "stars", name: "All-Star Set", icon: "⭐", need: 3, power: 1, contact: 3,
    items: ["jersey-stars", "pants-stars", "cleats-stars", "helmet-stars", "bat-stars"],
    effect: "Wall bonus doubled",
  },
  {
    id: "kaiju", name: "Kaiju Set", icon: "🦖", need: 3, power: 4, contact: 0,
    items: ["jersey-kaiju", "pants-kaiju", "bat-kaiju", "helmet-kaiju", "cleats-kaiju"],
    effect: "Board, floodlight & pole bonuses +50 extra",
  },
  {
    id: "rocket", name: "Comet Set", icon: "🚀", need: 3, power: 2, contact: 2,
    items: ["jersey-rocket", "pants-rocket", "bat-rocket", "helmet-rocket", "cleats-rocket"],
    effect: "Out-of-the-park bonus +75",
  },
  {
    id: "crown", name: "Crown Set", icon: "👑", need: 3, power: 2, contact: 2,
    items: ["jersey-crown", "pants-crown", "bat-crown", "helmet-crown", "cleats-crown"],
    effect: "+10% points on every scoring hit",
  },
  {
    id: "anchor", name: "Harbour Set", icon: "⚓", need: 3, power: 1, contact: 3,
    items: ["jersey-anchor", "pants-anchor", "bat-anchor", "helmet-anchor", "cleats-anchor"],
    effect: "Wall bonus doubled",
  },
  {
    id: "tiger", name: "Tiger Set", icon: "🐯", need: 3, power: 3, contact: 1,
    items: ["jersey-tiger", "pants-tiger", "bat-tiger", "helmet-tiger", "cleats-tiger"],
    effect: "Combo bonus runs hotter",
  },
];

export interface SetProgress {
  set: GearSet;
  pieces: number;
  active: boolean;
  full: boolean;
}

export function activeSets(slugger: Record<string, string>): SetProgress[] {
  const equipped = new Set(Object.values(slugger));
  return SETS.map((set) => {
    const pieces = set.items.filter((id) => equipped.has(id)).length;
    return { set, pieces, active: pieces >= set.need, full: pieces >= set.items.length };
  }).filter((p) => p.pieces > 0);
}

export function setOfItem(itemId: string): GearSet | undefined {
  return SETS.find((s) => s.items.includes(itemId));
}

/** Power/Control derived from equipped gear + active set bonuses.
 *  Base 10/10 like a rookie. */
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
  for (const p of activeSets(slugger)) {
    if (p.active) {
      power += p.set.power;
      contact += p.set.contact;
      if (p.full) { power += 2; contact += 2; }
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

/** Elemental aura from equipped gear: an active themed set wins, else
 *  the bat's design carries it. Drives trail/flame/burst colours. */
export type Element = "fire" | "lightning" | "ice" | "gold" | "none";
export function elementFor(slugger: Record<string, string>): Element {
  const active = activeSets(slugger).filter((p) => p.active).map((p) => p.set.id);
  if (active.includes("flame")) return "fire";
  if (active.includes("neon") || active.includes("carbon")) return "lightning";
  if (active.includes("gold")) return "gold";
  const bat = findItem(slugger.bat ?? "");
  if (bat?.pattern === "flames") return "fire";
  if (bat?.pattern === "lightning" || bat?.pattern === "neon") return "lightning";
  if (bat?.pattern === "gradient") return "ice";
  if (bat?.id === "bat-gold") return "gold";
  return "none";
}

/** Bat silhouette for an equipped bat item (shape axis). */
export function batShapeFor(itemId: string | undefined): string {
  const it = itemId ? findItem(itemId) : undefined;
  if (it?.shape) return it.shape;
  switch (itemId) {
    case "bat-carbon": case "bat-neon": case "bat-galaxy": case "bat-circuit": return "skinny";
    case "bat-gold": case "bat-leopard": case "bat-camo": case "bat-stars": return "bottle";
    case "bat-flame": case "bat-lightning": case "bat-red": case "bat-gradient": return "torpedo";
    case "bat-maple": case "bat-flag": case "bat-black": return "axe";
    case "bat-zebra": return "fungo";
    default: return "standard";
  }
}

/* ------------------------------------------------------------------ */
/* Duel difficulties + Career ladder — shared by client (menu, HUD,   */
/* CPU simulation) and server (reward scaling, ladder progression).   */
/* Harder duel = faster pitches, sharper CPU, higher target, and     */
/* Gold Balls / rank scaled to match. Career opponents are named     */
/* CPU sluggers you meet in order; beating the next one unlocks the  */
/* one after.                                                        */
/* ------------------------------------------------------------------ */

export type DuelDifficultyId = "rookie" | "pro" | "allstar" | "legend";

export interface DuelDifficulty {
  id: DuelDifficultyId;
  name: string;
  blurb: string;
  /** Points race target. */
  target: number;
  /** CPU slugger skill 0..1 (homer/hit rates in modes.ts). */
  cpuSkill: number;
  /** Pitch speed multiplier vs the arm's normal stuff. */
  pitchDifficulty: number;
  /** Gold Balls + rank multiplier on the result. */
  rewardMult: number;
}

export const DUEL_DIFFICULTIES: DuelDifficulty[] = [
  { id: "rookie", name: "Rookie", blurb: "Gentle CPU · learn the race", target: 900, cpuSkill: 0.36, pitchDifficulty: 0.96, rewardMult: 0.7 },
  { id: "pro", name: "Pro", blurb: "A real race · honest pitches", target: 1200, cpuSkill: 0.54, pitchDifficulty: 1.06, rewardMult: 1.2 },
  { id: "allstar", name: "All-Star", blurb: "Sharp CPU · heat on the edges", target: 1600, cpuSkill: 0.67, pitchDifficulty: 1.14, rewardMult: 1.9 },
  { id: "legend", name: "Legend", blurb: "Relentless CPU · bring your best gear", target: 2200, cpuSkill: 0.8, pitchDifficulty: 1.22, rewardMult: 3 },
];

export const duelDifficultyById = (id: string | undefined): DuelDifficulty =>
  DUEL_DIFFICULTIES.find((d) => d.id === id) ?? (DUEL_DIFFICULTIES[1] as DuelDifficulty);

export interface CareerOpponent {
  id: string;
  name: string;
  title: string;
  blurb: string;
  hand: "R" | "L";
  target: number;
  cpuSkill: number;
  pitchDifficulty: number;
  /** Gold Balls for a win (before score bonus / first-clear bonus). */
  reward: number;
  jersey: string;
  accent: string;
  skin: string;
  number: string;
}

export const CAREER_OPPONENTS: CareerOpponent[] = [
  { id: "rico", name: "Rico Alvarez", title: "“Rookie”", blurb: "Sandlot kid with a big swing and bigger dreams", hand: "R", target: 800, cpuSkill: 0.34, pitchDifficulty: 0.94, reward: 180, jersey: "#0f766e", accent: "#f8fafc", skin: "#b97a4e", number: "3" },
  { id: "june", name: "June Park", title: "“Sparky”", blurb: "Quick hands, quicker feet — sprays it everywhere", hand: "L", target: 950, cpuSkill: 0.42, pitchDifficulty: 0.98, reward: 260, jersey: "#be185d", accent: "#fde68a", skin: "#eec39a", number: "11" },
  { id: "dan", name: "Dan Osei", title: "“Dinger”", blurb: "All-or-nothing power. When he connects, it goes", hand: "R", target: 1100, cpuSkill: 0.5, pitchDifficulty: 1.02, reward: 360, jersey: "#c2410c", accent: "#f8fafc", skin: "#5a3420", number: "44" },
  { id: "mika", name: "Mika Tanaka", title: "“Moonshot”", blurb: "Launches moonshots with a metronome swing", hand: "L", target: 1250, cpuSkill: 0.57, pitchDifficulty: 1.06, reward: 480, jersey: "#3730a3", accent: "#a5f3fc", skin: "#f2c79b", number: "27" },
  { id: "carla", name: "Carla Reyes", title: "“Captain”", blurb: "Veteran captain — never wastes a swing", hand: "R", target: 1400, cpuSkill: 0.64, pitchDifficulty: 1.1, reward: 640, jersey: "#b91c1c", accent: "#fde68a", skin: "#c98d64", number: "8" },
  { id: "viktor", name: "Viktor Petrov", title: "“The Wall”", blurb: "Built like the outfield wall, hits over it", hand: "R", target: 1550, cpuSkill: 0.7, pitchDifficulty: 1.14, reward: 850, jersey: "#334155", accent: "#f5c542", skin: "#e3b48f", number: "66" },
  { id: "zara", name: "Zara Khan", title: "“Comet”", blurb: "Fastest bat in the league — blink and it's gone", hand: "L", target: 1750, cpuSkill: 0.76, pitchDifficulty: 1.18, reward: 1100, jersey: "#7e22ce", accent: "#f0abfc", skin: "#96603a", number: "19" },
  { id: "solomon", name: "Solomon Adeyemi", title: "“King”", blurb: "Reigning Slugfest champion. The final exam", hand: "R", target: 2000, cpuSkill: 0.83, pitchDifficulty: 1.24, reward: 1600, jersey: "#18181b", accent: "#f5c542", skin: "#40240f", number: "1" },
];
