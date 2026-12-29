// Pitch AI — pure logic, no renderer imports. Chooses pitch type, target
// location in the zone, speed, and break; the renderer just animates it.

import type { ModeId, PitchType } from "./tuning";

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
  /** Release point wobble so the pitcher doesn't look robotic. */
  releaseX: number;
}

const rand = (lo: number, hi: number) => lo + Math.random() * (hi - lo);
const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(Math.random() * arr.length)] ?? arr[0] as T;

export interface TrainingOptions {
  /** "mixed" or a single pitch type to groove. */
  pitch: PitchType | "mixed";
  /** 0.8 gentle, 1 game speed, 1.18 pro. */
  speed: number;
}

export function nextPitch(
  mode: ModeId, outs: number, streak: number, difficulty = 1,
  training?: TrainingOptions,
): Pitch {
  let type: PitchType = "fastball";
  if (mode === "training") {
    // Like the original's Training: pick your pitch and speed.
    type = training && training.pitch !== "mixed"
      ? training.pitch
      : pick(["fastball", "fastball", "fastball", "changeup"] as const);
  } else if (mode === "arcade" || mode === "duel") {
    const pool: PitchType[] = ["fastball", "fastball", "curveball", "screwball", "changeup"];
    if (streak >= 2) pool.push("curveball", "screwball");
    type = pick(pool);
    // Item balls (the original had seven attack/defend types):
    // gold = livelier + easier, double = HR pays double points,
    // life = HR wins an out back. Rare, announced, worth hunting.
    const roll = Math.random();
    if (mode === "arcade" && outs >= 8 && roll < 0.3) type = "goldball";
    else if (roll < 0.055) type = "doubleball";
    else if (roll < 0.1 && (mode === "duel" || outs >= 3)) type = "lifeball";
    else if (roll < 0.135) type = "goldball";
  }
  if (mode === "classic" && outs >= 9) type = "goldball";

  const gentle = mode === "training";
  const spread = gentle ? 0.42 : 0.78;
  const targetX = rand(-spread, spread);
  const targetY = rand(gentle ? 0.32 : 0.12, gentle ? 0.68 : 0.88);

  // Brisk, like the original: readable but no waiting around. The tap
  // window is generous; the cadence is what makes it engaging.
  const base: Record<PitchType, number> = {
    fastball: 0.78,
    curveball: 0.92,
    screwball: 0.87,
    changeup: 1.02,
    goldball: 0.8,
    doubleball: 0.82,
    lifeball: 0.84,
  };
  const speedScale = gentle ? (training?.speed ?? 0.8) : 1;
  const flightTime = base[type] / (difficulty * speedScale);

  const breakX =
    type === "curveball" ? rand(0.35, 0.6) * (targetX > 0 ? -1 : 1)
    : type === "screwball" ? rand(-0.55, -0.35) * (targetX > 0 ? -1 : 1)
    : 0;
  const breakY = type === "curveball" ? -rand(0.15, 0.35) : type === "changeup" ? -0.12 : 0;
  // Item balls fly true and a touch central so they can be hunted.
  const special = type === "goldball" || type === "doubleball" || type === "lifeball";

  return {
    type,
    targetX: special ? targetX * 0.62 : targetX,
    targetY: special ? 0.5 + (targetY - 0.5) * 0.6 : targetY,
    flightTime, breakX: special ? 0 : breakX, breakY: special ? 0 : breakY,
    releaseX: rand(-0.08, 0.08),
  };
}

/** Ball position in zone units at progress t (0 = release, 1 = plate). */
export function pitchPosition(p: Pitch, t: number): { x: number; y: number } {
  // Break arrives late: ease the break in with t^2.2.
  const late = Math.pow(Math.max(0, t), 2.6);
  const startX = p.releaseX;
  const startY = 0.78;
  return {
    x: startX + (p.targetX - p.breakX - startX) * t + p.breakX * late,
    y: startY + (p.targetY - p.breakY - startY) * t + p.breakY * late,
  };
}
