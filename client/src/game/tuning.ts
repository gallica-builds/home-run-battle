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
  /** Aim-overlap radius (zone units) for any contact at base Contact.
   *  Deliberately tight: the oval has to actually be on the ball.
   *  Contact upgrades widen it (physics.ts windowScale) — that
   *  leeway is earned with gear, not given away at rookie stats. */
  contactRadius: 0.5,
  /** Aim-overlap radius for barrelled contact. */
  barrelRadius: 0.28,
  /** Seconds either side of the plate where the bat can still meet
   *  the ball at base Contact; Contact gear stretches it. */
  timingWindowSec: 0.2,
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
  hrBonusBase: 100, // +100 per consecutive HR, like the original
  jumbotronBonus: 500,
  sideBoardBonus: 350, // left / right alley boards
  floodlightBonus: 750, // smacking a floodlight head — the jackpot target
  foulPoleBonus: 300,
  wallBonus: 150, // smacking the outfield wall on the fly
  monsterFt: 525,
  monsterBonus: 500,
  calledShotBonus: 300,
  cycleBonus: 1000,
  /** Carry that counts as out of the park (bonus on top of the homer). */
  outOfParkFt: 485,
  outOfParkBonus: 250,
  duelTarget: 2400, // Pro default; difficulty ladder in catalog.ts
  timeAttackSec: 60,
  longBallSwings: 10,
  // Item balls (attack / defend — see modes.ts). Gold/double/life were
  // the self-buffs; fire/bomb attack the Duel CPU, freeze defends,
  // twister is risk/reward. Seven item balls, like the original.
  fireBonus: 300, // + Duel CPU loses this many points
  bombBonus: 500, // + Duel CPU loses 150 and its streak
  bombCpuPenalty: 150,
  twisterBonus: 400,
  freezeCpuAtBats: 2, // Duel CPU at-bats skipped while frozen
  // Special balls, round two. Risk balls pay big, assist balls pay
  // small — the help itself is the reward.
  heavyBonus: 600, // + Duel CPU loses 200 to the shockwave
  heavyCpuPenalty: 200,
  ghostBonus: 400, // vanished mid-pitch, you timed it anyway
  multiPerExtra: 250, // per extra ball barrelled (×2 / ×3)
  magnetBonus: 150,
  rocketBonus: 400, // + Duel CPU streak wiped
  moonBonus: 200,
  giantBonus: 100,
  tinyBonus: 500,
  bullseyeBonus: 600, // target ball dead centre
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
  twisterball: "Twister ball — wild pitch, HR pays +400!",
  bombball: "Bomb ball — HR blows up for +500!",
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
  { type: "fireball", icon: "🔴", text: "Fire (attack) — homer pays +300 and burns 300 off the CPU in Duel." },
  { type: "bombball", icon: "💣", text: "Bomb (attack) — homer pays +500; in Duel the CPU also loses 150 and its streak." },
  { type: "freezeball", icon: "🧊", text: "Freeze (defend) — homer banks a shield: your next whiff/foul/taken costs no out. In Duel it freezes the CPU for 2 at-bats instead." },
  { type: "twisterball", icon: "🌪️", text: "Twister (risk) — breaks wildly late, but a homer pays +400." },
  { type: "heavyball", icon: "🪨", text: "Heavy (risk) — slow iron ball that sinks. Only near-perfect contact carries it, but then it flies forever: homer +600, and in Duel the shockwave knocks 200 off the CPU." },
  { type: "ghostball", icon: "👻", text: "Ghost (risk) — vanishes midway to the plate and reappears late. Trust your timing: homer +400." },
  { type: "multiball", icon: "🔱", text: "Multi ×3 — splits into three balls that converge at the plate. Barrel quality decides how many you crush: +250 per extra ball." },
  { type: "magnetball", icon: "🧲", text: "Magnet (assist) — bends toward your oval as it arrives, forgiving aim errors. Homer +150." },
  { type: "rocketball", icon: "🚀", text: "Rocket (risk) — by far the fastest pitch in the game. Swing early: homer +400 and the CPU's streak is wiped in Duel." },
  { type: "moonball", icon: "🌙", text: "Moon (assist) — floats in slow and high with a huge timing window. Don't swing early: homer +200." },
  { type: "giantball", icon: "🎈", text: "Giant (assist) — a beach ball. Enormous contact window: homer +100." },
  { type: "tinyball", icon: "🔍", text: "Tiny (risk) — a marble with a pinpoint window, but it rockets off the bat: homer +500." },
  { type: "targetball", icon: "🎯", text: "Target — a ringed bullseye ball. Dead-centre contact is a BULLSEYE: +600 on a homer (+300 on any fair hit)." },
];
