// Pitch AI — pure logic, no renderer imports. Chooses pitch type, target
// location in the zone, speed, and break; the renderer just animates it.
// The arm on the mound (pitchers.ts) shapes everything: repertoire,
// velocity, break direction (lefties flip it), release point, edges.

import { PITCH_BOX, isItemBall, type ModeId, type PitchType } from "./tuning";
import { PITCHERS, repertoirePick, type Pitcher } from "./pitchers";

export interface Pitch {
  type: PitchType;
  /** Where the ball crosses the plate, zone units. */
  targetX: number;
  targetY: number;
  /** Seconds from release to plate. */
  flightTime: number;
  /** Lateral break in zone units, applied progressively (late break). */
  breakX: number;
  breakY: number;
  /** Release point in zone units (hand + delivery slot). */
  releaseX: number;
  releaseY: number;
  /** Mid-flight wobble amplitude (knuckleball / twister), zone units. */
  wobble: number;
  /** Id of the pitcher who threw it. */
  pitcherId: string;
}

const rand = (lo: number, hi: number) => lo + Math.random() * (hi - lo);
const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(Math.random() * arr.length)] ?? arr[0] as T;

export interface TrainingOptions {
  /** "mixed" or a single pitch type to groove. */
  pitch: PitchType | "mixed";
  /** 0.8 gentle, 1 game speed, 1.18 pro. */
  speed: number;
}

const BASE_FLIGHT: Record<PitchType, number> = {
  fastball: 0.78,
  curveball: 0.92,
  screwball: 0.87,
  changeup: 1.02,
  slider: 0.84,
  splitter: 0.86,
  knuckleball: 1.08,
  goldball: 0.8,
  doubleball: 0.82,
  lifeball: 0.84,
  fireball: 0.8,
  freezeball: 0.86,
  twisterball: 0.9,
  bombball: 0.81,
  heavyball: 0.98, // slow iron, sinks
  ghostball: 0.86,
  multiball: 0.88,
  magnetball: 0.9,
  rocketball: 0.58, // fastest thing in the game
  moonball: 1.32, // floats
  giantball: 0.92,
  tinyball: 0.8,
  targetball: 0.88,
};

export function nextPitch(
  mode: ModeId, outs: number, streak: number, difficulty = 1,
  training?: TrainingOptions,
  pitcher: Pitcher = PITCHERS[0] as Pitcher,
  /** Solo-mode heat, 0 at the first pitch to 1 deep in the round:
   *  gentle, central, mostly-fastball stuff early; velocity, break,
   *  edges and special balls all build as the round goes on.
   *  Duel/Career pass 1: their difficulty comes from the level. */
  heat = 1,
): Pitch {
  const solo = mode === "classic" || mode === "arcade" ||
    mode === "timeattack" || mode === "longball";
  const h = solo ? Math.max(0, Math.min(1, heat)) : 1;
  let type: PitchType = "fastball";
  if (mode === "training") {
    // Like the original's Training: pick your pitch and speed.
    type = training && training.pitch !== "mixed"
      ? training.pitch
      : pick(["fastball", "fastball", "fastball", "changeup"] as const);
  } else if (mode === "arcade" || mode === "duel" || mode === "career" || mode === "timeattack" || mode === "longball") {
    type = repertoirePick(pitcher, streak);
    // Early in a solo round the arm mostly grooves fastballs and
    // changeups; his breaking stuff joins as the heat builds.
    if (solo && type !== "fastball" && type !== "changeup" &&
        Math.random() > 0.18 + 0.82 * h) {
      type = Math.random() < 0.72 ? "fastball" : "changeup";
    }
    // Special balls — sixteen of them. Attack (fire/bomb/heavy/
    // rocket), defend (freeze), buffs (gold/double/life), assists
    // (magnet/moon/giant) and risk/reward (twister/ghost/multi/
    // tiny/target). Announced with a hint chip + screen effect
    // during the windup, worth hunting. Conditions keep each one
    // meaningful when it lands.
    // Special balls are rare early in a solo round and common
    // late; the nastiest trick balls only show once it heats up.
    const specialScale = solo ? 0.22 + 1.35 * h : 1;
    const roll = Math.random() / specialScale;
    if (mode === "arcade" && outs >= 8 && roll < 0.3) type = "goldball";
    else if (roll < 0.035) type = "doubleball";
    else if (roll < 0.065 && (mode !== "arcade" || outs >= 3)) type = "lifeball";
    else if (roll < 0.09) type = "fireball";
    else if (roll < 0.11 && (mode !== "arcade" || outs >= 2)) type = "freezeball";
    else if (roll < 0.125) type = "bombball";
    else if (roll < 0.14) type = "twisterball";
    else if (roll < 0.16) type = "heavyball";
    else if (roll < 0.18) type = "ghostball";
    else if (roll < 0.2) type = "multiball";
    else if (roll < 0.215) type = "magnetball";
    else if (roll < 0.23) type = "rocketball";
    else if (roll < 0.245) type = "moonball";
    else if (roll < 0.26) type = "giantball";
    else if (roll < 0.275) type = "tinyball";
    else if (roll < 0.29) type = "targetball";
    else if (roll < 0.315) type = "goldball";
  }
  if (solo && h < 0.35 &&
      (type === "twisterball" || type === "rocketball" || type === "tinyball" ||
       type === "ghostball" || type === "heavyball")) {
    type = "goldball";
  }
  // Classic is the original's derby: fastballs only, gold at 9 outs.
  if (mode === "classic") type = outs >= 9 ? "goldball" : "fastball";

  const gentle = mode === "training";
  const special = isItemBall(type);
  const spread = gentle ? 0.42
    : Math.min(pitcher.spread, PITCH_BOX.halfWidth - 0.03) * (solo ? 0.52 + 0.48 * h : 1);
  let targetX = rand(-spread, spread);
  const yLo = gentle ? 0.32 : PITCH_BOX.bottom + 0.03;
  const yHi = gentle ? 0.68 : PITCH_BOX.top - 0.03;
  let targetY = rand(yLo, yHi);
  if (solo) targetY = 0.5 + (targetY - 0.5) * (0.55 + 0.45 * h);
  // Item balls fly true and a touch central so they can be hunted —
  // except the twister, which is supposed to be a fight.
  if (special && type !== "twisterball") {
    targetX *= 0.62;
    targetY = 0.5 + (targetY - 0.5) * 0.6;
  }

  // Brisk, like the original: readable but no waiting around. The tap
  // window is generous; the cadence is what makes it engaging. The
  // arm's velocity scales it (Heat is quicker, Butterfly floats).
  const speedScale = gentle ? (training?.speed ?? 0.8) : pitcher.speedScale;
  const flightTime = BASE_FLIGHT[type] / (difficulty * speedScale);

  // Break: glove-side stuff (curve/slider) runs away from the arm side,
  // arm-side stuff (screwball) runs toward it — so a left-hander's
  // breaking balls mirror a right-hander's. Splitter/changeup drop.
  // Zone +x is the glove side for a right-hander facing the plate
  // (his throwing hand is at -x, screen-left from behind the plate),
  // so the arm side sign is negative for R, positive for L — the
  // release point below sits on the actual throwing hand.
  const armSide = pitcher.hand === "R" ? -1 : 1;
  const bs = pitcher.breakScale * (solo ? 0.4 + 0.6 * h : 1);
  let breakX = 0;
  let breakY = 0;
  let wobble = 0;
  switch (type) {
    case "curveball":
      breakX = -armSide * rand(0.35, 0.6) * bs;
      breakY = -rand(0.15, 0.35) * bs;
      break;
    case "slider":
      breakX = -armSide * rand(0.28, 0.45) * bs; // sharper, later than the curve
      breakY = -rand(0.05, 0.14) * bs;
      break;
    case "screwball":
      breakX = armSide * rand(0.35, 0.55) * bs;
      break;
    case "splitter":
      breakY = -rand(0.34, 0.5) * bs; // falls off the table late
      breakX = armSide * rand(0.04, 0.12) * bs;
      break;
    case "changeup":
      breakY = -0.12;
      breakX = armSide * rand(0.05, 0.14) * bs;
      break;
    case "knuckleball":
      wobble = rand(0.14, 0.24); // floats, darts, no two alike
      breakY = -rand(0.05, 0.2);
      break;
    case "twisterball":
      // Wild late break either way plus a wobble — defend yourself.
      breakX = (Math.random() < 0.5 ? -1 : 1) * rand(0.55, 0.85);
      breakY = -rand(0.2, 0.42);
      wobble = 0.1;
      break;
    case "heavyball":
      breakY = -0.18; // iron sinks on the way in
      break;
    case "moonball":
      breakY = 0.14; // floats up, hangs
      break;
    case "magnetball":
      breakX = -targetX * 0.35; // curves back toward centre / the reticle
      break;
    default:
      break;
  }
  const breakySpecial = type === "twisterball" || type === "heavyball" ||
    type === "moonball" || type === "magnetball";
  if (special && !breakySpecial) { breakX = 0; breakY = 0; wobble = 0; }

  return {
    type,
    targetX,
    targetY,
    flightTime, breakX, breakY, wobble,
    releaseX: armSide * rand(0.18, 0.3),
    releaseY: pitcher.releaseY + rand(-0.03, 0.03),
    pitcherId: pitcher.id,
  };
}

/** Ball position in zone units at progress t (0 = release, 1 = plate). */
export function pitchPosition(p: Pitch, t: number): { x: number; y: number } {
  // Break arrives late: ease the break in with t^2.6. Sliders and
  // splitters break even later than curves.
  const latePower = p.type === "slider" || p.type === "splitter" ? 3.4 : 2.6;
  const late = Math.pow(Math.max(0, t), latePower);
  const startX = p.releaseX;
  const startY = p.releaseY;
  // Knuckle/twister wobble: grows mid-flight, settles at the plate so
  // the target the physics resolves against stays honest.
  const wob = p.wobble > 0
    ? Math.sin(t * 17 + p.releaseX * 40) * p.wobble * Math.sin(Math.PI * Math.min(1, t))
    : 0;
  const wobY = p.wobble > 0
    ? Math.cos(t * 13 + p.releaseY * 30) * p.wobble * 0.55 * Math.sin(Math.PI * Math.min(1, t))
    : 0;
  return {
    x: startX + (p.targetX - p.breakX - startX) * t + p.breakX * late + wob,
    y: startY + (p.targetY - p.breakY - startY) * t + p.breakY * late + wobY,
  };
}
