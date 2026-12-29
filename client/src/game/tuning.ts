// Tuning constants — pure data, no renderer imports.
// Port note: this is the first file to translate to Rust; everything else
// reads its numbers from here.

export const FIELD = {
  moundZ: 18.4, // metres from home plate
  // Wall profile / height / Jumbotron placement are per-stadium —
  // see stadiums.ts. Board and pole hits are real trajectory
  // intersections with that park's geometry.
} as const;

/** Strike-zone / aim space: x in [-1, 1], y in [0, 1] (0 = knees, 1 = letters). */
export const ZONE = { halfWidthM: 0.46, bottomM: 0.55, topM: 1.35 } as const;

export const SWING = {
  /** Aim-overlap radius (zone units) for any contact at base Contact. */
  contactRadius: 0.78,
  /** Aim-overlap radius for barrelled contact. */
  barrelRadius: 0.36,
  /** Seconds either side of the plate where the bat can still meet the ball. */
  timingWindowSec: 0.20,
  hitStopMs: 55,
  replayMinFt: 430,
  replayStreak: 3,
} as const;

export const SCORING = {
  arcadeOuts: 10,
  classicOuts: 10,
  hrBonusBase: 100, // +100 per consecutive HR, like the original
  jumbotronBonus: 500,
  foulPoleBonus: 300,
  wallBonus: 150, // smacking the outfield wall on the fly
  monsterFt: 500,
  monsterBonus: 500,
  calledShotBonus: 300,
  cycleBonus: 1000,
  /** Carry that counts as out of the park (bonus on top of the homer). */
  outOfParkFt: 450,
  outOfParkBonus: 250,
  duelTarget: 3000,
} as const;

export const FEEL = {
  shakeOnBarrel: 10,
  shakeOnHit: 4,
  vibrateBarrelMs: 60,
  vibrateHitMs: 25,
  slowMoFactor: 0.38,
  /** Batted-ball presentation speed. The scored trajectory is simulated
   *  in real physics time; the animated flight runs this much faster so
   *  a homer cracks off the bat and reaches the wall punchy, like the
   *  original, instead of floating out there. */
  flightTimeScale: 1.5,
} as const;

export type ModeId = "training" | "classic" | "arcade" | "duel";
export type PitchType = "fastball" | "curveball" | "screwball" | "changeup" | "goldball" | "doubleball" | "lifeball";

export const PITCH_LABEL: Record<PitchType, string> = {
  fastball: "Fastball",
  curveball: "Curveball",
  screwball: "Screwball",
  changeup: "Changeup",
  goldball: "Gold ball!",
  doubleball: "Double ball — HR pays double!",
  lifeball: "Life ball — HR wins an out back!",
};
