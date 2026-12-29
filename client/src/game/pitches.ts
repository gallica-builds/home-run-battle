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

export function nextPitch(mode: ModeId, outs: number, streak: number, difficulty = 1): Pitch {
  let type: PitchType = "fastball";
  if (mode === "training") {
    type = pick(["fastball", "fastball", "fastball", "changeup"] as const);
  } else if (mode === "arcade" || mode === "duel") {
    const pool: PitchType[] = ["fastball", "fastball", "curveball", "screwball", "changeup"];
    if (streak >= 2) pool.push("curveball", "screwball");
    type = pick(pool);
    // The original throws continuous gold balls at 9 outs in Classic;
    // in Arcade a gold ball shows up late as a lifeline.
    if (mode === "arcade" && outs >= 8 && Math.random() < 0.35) type = "goldball";
  }
  if (mode === "classic" && outs >= 9) type = "goldball";

  const gentle = mode === "training";
  const spread = gentle ? 0.45 : 0.85;
  const targetX = rand(-spread, spread);
  const targetY = rand(gentle ? 0.3 : 0.08, gentle ? 0.7 : 0.92);

  const base: Record<PitchType, number> = {
    fastball: 0.92,
    curveball: 1.12,
    screwball: 1.05,
    changeup: 1.28,
    goldball: 1.0,
  };
  const flightTime = (base[type] * (gentle ? 1.35 : 1)) / difficulty;

  const breakX =
    type === "curveball" ? rand(0.35, 0.6) * (targetX > 0 ? -1 : 1)
    : type === "screwball" ? rand(-0.55, -0.35) * (targetX > 0 ? -1 : 1)
    : 0;
  const breakY = type === "curveball" ? -rand(0.15, 0.35) : type === "changeup" ? -0.12 : 0;

  return { type, targetX, targetY, flightTime, breakX, breakY, releaseX: rand(-0.08, 0.08) };
}

/** Ball position in zone units at progress t (0 = release, 1 = plate). */
export function pitchPosition(p: Pitch, t: number): { x: number; y: number } {
  // Break arrives late: ease the break in with t^2.2.
  const late = Math.pow(Math.max(0, t), 2.2);
  const startX = p.releaseX;
  const startY = 0.78;
  return {
    x: startX + (p.targetX - p.breakX - startX) * t + p.breakX * late,
    y: startY + (p.targetY - p.breakY - startY) * t + p.breakY * late,
  };
}
