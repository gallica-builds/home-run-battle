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

/** The actual area pitches are thrown into. It is deliberately
 *  smaller than the full aim space, especially toward the body, and
 *  is drawn as a thin outline at the plate. */
export const PITCH_BOX = {
  halfWidth: 0.82,
  bottom: 0.14,
  top: 0.86,
} as const;

/** Tapered bat reticle, in zone units. It is the bat's sweet-spot
 *  band: the barrel grows in diameter toward the outer edge, so
 *  the outer (right, for a right-handed batter) edge is the taller
 *  one and the inner edge near the hands is slimmer. The taper is
 *  subtle — each long edge slopes under 2 degrees. Its centre may
 *  travel outside PITCH_BOX only while at least 5% of the
 *  reticle still overlaps the box on that axis — the boundary is
 *  a hard stop on every input (swipe, tilt, mouse, keys), so the
 *  reticle can lean out to cover an edge pitch but never leaves
 *  the box entirely. */
export const RETICLE = {
  width: 0.58,
  innerHeight: 0.232,
  outerHeight: 0.252,
  sweetHalfWidth: 0.14,
} as const;

export const AIM_LIMITS = {
  x: PITCH_BOX.halfWidth + RETICLE.width * 0.45,
  yMin: PITCH_BOX.bottom - RETICLE.outerHeight * 0.45,
  yMax: PITCH_BOX.top + RETICLE.outerHeight * 0.45,
} as const;

export const SWING = {
  /** Legacy names kept for callers that only need a scale reference;
   *  contact itself is the tapered rectangle in physics.ts. */
  contactRadius: RETICLE.width / 2,
  barrelRadius: RETICLE.sweetHalfWidth,
  /** Seconds either side of the plate where the bat can meet the
   *  ball. Timing is the skill: base gear gets a tight ±130 ms,
   *  and Control does not widen it (Control steadies aim wobble). */
  timingWindowSec: 0.13,
  hitStopMs: 55,
  /** Long-HR critical trigger (see critical.ts for the full rule set). */
  replayMinFt: 460,
  /** Combo-milestone critical trigger: streaks 3 / 5 / 7 / 10+. */
  replayStreak: 3,
  /** Perfect-timing critical window: |timing| <= this many ms, barrelled. */
  perfectTimingMs: 25,
  perfectQuality: 0.85,
} as const;

export const SCORING = {
  arcadeOuts: 10,
  classicOuts: 10,
  /** One points economy in every mode: a fair hit inside the park
   *  pays up to 100 by how much of the way to the wall it carried;
   *  a homer starts at 200, then pays 1 point per foot beyond the
   *  wall before combo / called-shot / cycle / target bonuses. */
  inParkMax: 100,
  homeRunBase: 200,
  beyondWallPerFt: 1,
  hrBonusBase: 0,
  jumbotronBonus: 150,
  sideBoardBonus: 100,
  floodlightBonus: 250,
  foulPoleBonus: 100,
  wallBonus: 25,
  monsterFt: 525,
  monsterBonus: 0, // distance beyond the wall already pays for it
  calledShotBonus: 100,
  cycleBonus: 300,
  outOfParkFt: 485,
  outOfParkBonus: 0, // distance beyond the wall already pays for it
  duelTarget: 1200, // Pro default; difficulty ladder in catalog.ts
  timeAttackSec: 60,
  longBallSwings: 10,
  fireBonus: 100,
  bombBonus: 150,
  bombCpuPenalty: 75,
  twisterBonus: 125,
  freezeCpuAtBats: 2,
  heavyBonus: 200,
  heavyCpuPenalty: 100,
  ghostBonus: 125,
  multiPerExtra: 75,
  magnetBonus: 50,
  rocketBonus: 125,
  moonBonus: 75,
  giantBonus: 50,
  tinyBonus: 175,
  bullseyeBonus: 200,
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
  flightTimeScale: 1.32,
} as const;

export type ModeId = "training" | "classic" | "arcade" | "duel" | "career" | "timeattack" | "longball";
export type PitchType =
  | "fastball" | "curveball" | "screwball" | "changeup"
  | "slider" | "splitter" | "knuckleball"
  | "goldball" | "doubleball" | "lifeball"
  | "fireball" | "freezeball" | "twisterball" | "bombball"
  | "heavyball" | "ghostball" | "multiball" | "magnetball"
  | "rocketball" | "moonball" | "giantball" | "tinyball" | "targetball";

/** The sixteen special balls. Everything else is a regular pitch. */
export const ITEM_BALLS: readonly PitchType[] = [
  "goldball", "doubleball", "lifeball",
  "fireball", "freezeball", "twisterball", "bombball",
  "heavyball", "ghostball", "multiball", "magnetball",
  "rocketball", "moonball", "giantball", "tinyball", "targetball",
];
export const isItemBall = (t: PitchType | null | undefined): boolean =>
  t !== null && t !== undefined && ITEM_BALLS.includes(t);

export const PITCH_LABEL: Record<PitchType, string> = {
  fastball: "Fastball",
  curveball: "Curveball",
  screwball: "Screwball",
  changeup: "Changeup",
  slider: "Slider",
  splitter: "Splitter",
  knuckleball: "Knuckleball",
  goldball: "Gold ball!",
  doubleball: "Double ball — HR pays double!",
  lifeball: "Life ball — HR wins an out back!",
  fireball: "Fire ball — HR scorches the CPU!",
  freezeball: "Freeze ball — HR shields you!",
  twisterball: "Twister ball — wild pitch, HR pays +125!",
  bombball: "Bomb ball — HR blows up for +150!",
  heavyball: "Heavy ball — crush it or it dies!",
  ghostball: "Ghost ball — vanishes midway!",
  multiball: "Multi ball — three balls, barrel them!",
  magnetball: "Magnet ball — bends to your bat!",
  rocketball: "Rocket ball — swing early!",
  moonball: "Moon ball — wait… wait…",
  giantball: "Giant ball — easy target!",
  tinyball: "Tiny ball — thread the needle!",
  targetball: "Target ball — dead centre pays!",
};

/** Succinct telegraph for every special ball: icon + 2–4 word hint +
 *  colour. Shown as an animated chip + screen-edge effect during the
 *  windup and pitch, so the player reads the ball before it arrives. */
export interface SpecialHint { icon: string; name: string; hint: string; color: string }
export const SPECIAL_HINTS: Partial<Record<PitchType, SpecialHint>> = {
  goldball: { icon: "🟡", name: "GOLD", hint: "livelier — hunt it!", color: "#ffd23e" },
  doubleball: { icon: "🟣", name: "DOUBLE", hint: "homer pays ×2!", color: "#a78bfa" },
  lifeball: { icon: "🟢", name: "LIFE", hint: "win an out back!", color: "#4ade80" },
  fireball: { icon: "🔴", name: "FIRE", hint: "scorch the CPU!", color: "#ff6a1a" },
  freezeball: { icon: "🧊", name: "FREEZE", hint: "bank a shield!", color: "#7dd3fc" },
  twisterball: { icon: "🌪️", name: "TWISTER", hint: "wild late break!", color: "#e879f9" },
  bombball: { icon: "💣", name: "BOMB", hint: "blow it up!", color: "#f87171" },
  heavyball: { icon: "🪨", name: "HEAVY", hint: "crush it — perfect only!", color: "#fbbf24" },
  ghostball: { icon: "👻", name: "GHOST", hint: "vanishes — trust timing!", color: "#c4b5fd" },
  multiball: { icon: "🔱", name: "MULTI ×3", hint: "barrel all three!", color: "#2dd4bf" },
  magnetball: { icon: "🧲", name: "MAGNET", hint: "bends to your bat!", color: "#fb7185" },
  rocketball: { icon: "🚀", name: "ROCKET", hint: "swing early — fast!", color: "#f97316" },
  moonball: { icon: "🌙", name: "MOON", hint: "wait… wait… now!", color: "#fde68a" },
  giantball: { icon: "🎈", name: "GIANT", hint: "easy target — launch it!", color: "#f472b6" },
  tinyball: { icon: "🔍", name: "TINY", hint: "thread the needle!", color: "#38bdf8" },
  targetball: { icon: "🎯", name: "TARGET", hint: "dead centre pays big!", color: "#ef4444" },
};

/** One-line help for every item ball (How-to-play panel). */
export const ITEM_BALL_HELP: { type: PitchType; icon: string; text: string }[] = [
  { type: "goldball", icon: "🟡", text: "Gold — livelier and easier to square up. Classic deals them at 9 outs." },
  { type: "doubleball", icon: "🟣", text: "Double — a homer pays double points." },
  { type: "lifeball", icon: "🟢", text: "Life — a homer wins an out back (Arcade)." },
  { type: "fireball", icon: "🔴", text: "Fire (attack) — homer pays +100 and burns 100 off the CPU in Duel." },
  { type: "bombball", icon: "💣", text: "Bomb (attack) — homer pays +150; in Duel the CPU also loses 75 and its streak." },
  { type: "freezeball", icon: "🧊", text: "Freeze (defend) — homer banks a shield: your next whiff/foul/taken costs no out. In Duel it freezes the CPU for 2 at-bats instead." },
  { type: "twisterball", icon: "🌪️", text: "Twister (risk) — breaks wildly late, but a homer pays +125." },
  { type: "heavyball", icon: "🪨", text: "Heavy (risk) — slow iron ball that sinks. Only near-perfect contact carries it, but then it flies forever: homer +75, and in Duel the shockwave knocks 100 off the CPU." },
  { type: "ghostball", icon: "👻", text: "Ghost (risk) — vanishes midway to the plate and reappears late. Trust your timing: homer +125." },
  { type: "multiball", icon: "🔱", text: "Multi ×3 — splits into three balls that converge at the plate. Barrel quality decides how many you crush: +75 per extra ball." },
  { type: "magnetball", icon: "🧲", text: "Magnet (assist) — bends toward your reticle as it arrives, forgiving aim errors. Homer +50." },
  { type: "rocketball", icon: "🚀", text: "Rocket (risk) — by far the fastest pitch in the game. Swing early: homer +125 and the CPU's streak is wiped in Duel." },
  { type: "moonball", icon: "🌙", text: "Moon (assist) — floats in slow and high with a huge timing window. Don't swing early: homer +75." },
  { type: "giantball", icon: "🎈", text: "Giant (assist) — a beach ball. Enormous contact window: homer +50." },
  { type: "tinyball", icon: "🔍", text: "Tiny (risk) — a marble with a pinpoint window, but it rockets off the bat: homer +175." },
  { type: "targetball", icon: "🎯", text: "Target — a ringed bullseye ball. Dead-centre contact is a BULLSEYE: +200 on a homer (+100 on any fair hit)." },
];
