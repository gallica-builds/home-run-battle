// Tuning constants — pure data, no renderer imports.
// Port note: this is the first file to translate to Rust; everything else
// reads its numbers from here.

export const FIELD = {
  moundZ: 18.4, // metres from home plate
  wallZ: 118, // centre-field wall
  wallHeight: 4.2,
  foulPoleX: 62,
  jumbotron: { x: -19, y: 22, z: 128, w: 22, h: 12 },
} as const;

/** Strike-zone / aim space: x in [-1, 1], y in [0, 1] (0 = knees, 1 = letters). */
export const ZONE = { halfWidthM: 0.46, bottomM: 0.55, topM: 1.35 } as const;

export const SWING = {
  /** Ball must be within this many metres of the plate (z) to be hittable. */
  reachM: 2.6,
  /** Aim-overlap radius (zone units) for any contact at base Contact. */
  contactRadius: 0.62,
  /** Aim-overlap radius for barrelled contact. */
  barrelRadius: 0.30,
  hitStopMs: 90,
  replayMinFt: 425,
  replayStreak: 3,
} as const;

export const SCORING = {
  arcadeOuts: 10,
  classicOuts: 10,
  hrBonusBase: 100, // +100 per consecutive HR, like the original
  jumbotronBonus: 500,
  foulPoleBonus: 300,
  monsterFt: 500,
  monsterBonus: 500,
  duelTarget: 3000,
} as const;

export const FEEL = {
  shakeOnBarrel: 10,
  shakeOnHit: 4,
  vibrateBarrelMs: 60,
  vibrateHitMs: 25,
  slowMoFactor: 0.32,
} as const;

export type ModeId = "training" | "classic" | "arcade" | "duel";
export type PitchType = "fastball" | "curveball" | "screwball" | "changeup" | "goldball";

export const PITCH_LABEL: Record<PitchType, string> = {
  fastball: "Fastball",
  curveball: "Curveball",
  screwball: "Screwball",
  changeup: "Changeup",
  goldball: "Gold ball!",
};
