// Pitcher roster — pure data/logic, no renderer imports.
// The original varied pitchers by channel; here a six-arm bullpen
// rotates through every game: left-handers, a sidearmer, a flamethrower,
// a knuckleballer and a pinpoint veteran. Each arm has its own look,
// delivery, release point, tempo and repertoire, so the read changes
// when the bullpen door opens (every 9 pitches, announced in-game).

import type { PitchType } from "./tuning";

export type Delivery = "overhand" | "sidearm" | "highkick" | "knuckle" | "stretch";

export interface Pitcher {
  id: string;
  name: string;
  /** Throwing hand — lefties mirror the delivery and flip breaking balls. */
  hand: "R" | "L";
  delivery: Delivery;
  /** One-line scouting report shown when he takes the mound. */
  blurb: string;
  /** Weighted repertoire (regular pitches only; item balls are dealt
   *  on top by pitches.ts). Classic still deals fastballs only. */
  repertoire: Partial<Record<PitchType, number>>;
  /** Flight-time divisor: >1 = more velocity, <1 = slower stuff. */
  speedScale: number;
  /** Break magnitude multiplier. */
  breakScale: number;
  /** Target spread in zone units: pinpoint arms live on the edges. */
  spread: number;
  /** Windup tempo multiplier (release timing scales with it). */
  tempo: number;
  /** Release height in zone units (sidearm = low slot). */
  releaseY: number;
  /** Uniform colours for the renderer look. */
  jersey: string;
  accent: string;
  skin: string;
  number: string;
}

export const PITCHERS: Pitcher[] = [
  {
    id: "ace", name: "“Ace” Marino", hand: "R", delivery: "overhand",
    blurb: "Right-handed ace — balanced mix, honest heat",
    repertoire: { fastball: 5, curveball: 2, changeup: 2, slider: 1 },
    speedScale: 1, breakScale: 1, spread: 0.78, tempo: 1, releaseY: 0.82,
    jersey: "#a31f2d", accent: "#f8fafc", skin: "#8a5a3b", number: "34",
  },
  {
    id: "southpaw", name: "“Southpaw” Vale", hand: "L", delivery: "overhand",
    blurb: "Left-hander — breaking balls run the other way",
    repertoire: { fastball: 4, slider: 3, screwball: 2, changeup: 1 },
    speedScale: 0.98, breakScale: 1.08, spread: 0.8, tempo: 1.02, releaseY: 0.8,
    jersey: "#1e40af", accent: "#fde68a", skin: "#c98d64", number: "21",
  },
  {
    id: "sidewinder", name: "“Sidewinder” Okafor", hand: "R", delivery: "sidearm",
    blurb: "Sidearm slot — everything runs and sinks late",
    repertoire: { fastball: 3, slider: 4, screwball: 2, splitter: 1 },
    speedScale: 1.02, breakScale: 1.18, spread: 0.76, tempo: 0.9, releaseY: 0.38,
    jersey: "#14532d", accent: "#f8fafc", skin: "#5d3a22", number: "47",
  },
  {
    id: "flamethrower", name: "“Heat” Delgado", hand: "R", delivery: "highkick",
    blurb: "High leg kick, pure velocity — sit fastball, react late",
    repertoire: { fastball: 7, slider: 2, splitter: 1 },
    speedScale: 1.09, breakScale: 0.9, spread: 0.72, tempo: 1.14, releaseY: 0.86,
    jersey: "#7c2d12", accent: "#fdba74", skin: "#a9714b", number: "99",
  },
  {
    id: "knuckler", name: "“Butterfly” Lindqvist", hand: "R", delivery: "knuckle",
    blurb: "Knuckleballer — slow, floating, no two alike",
    repertoire: { knuckleball: 6, fastball: 2, curveball: 2 },
    speedScale: 0.94, breakScale: 1, spread: 0.7, tempo: 1.1, releaseY: 0.74,
    jersey: "#334155", accent: "#a5f3fc", skin: "#e3b48f", number: "13",
  },
  {
    id: "veteran", name: "“Professor” Chen", hand: "L", delivery: "stretch",
    blurb: "Lefty veteran — pinpoint edges, splitter/changeup chess",
    repertoire: { fastball: 3, splitter: 3, changeup: 3, curveball: 1 },
    speedScale: 0.97, breakScale: 1.05, spread: 0.94, tempo: 0.94, releaseY: 0.78,
    jersey: "#581c87", accent: "#f5d0fe", skin: "#d9a066", number: "8",
  },
];

export const pitcherById = (id: string | undefined): Pitcher =>
  PITCHERS.find((p) => p.id === id) ?? (PITCHERS[0] as Pitcher);

/** Next arm out of the bullpen — never the same pitcher twice in a row. */
export function nextPitcher(currentId: string | undefined): Pitcher {
  const pool = PITCHERS.filter((p) => p.id !== currentId);
  return pool[Math.floor(Math.random() * pool.length)] ?? (PITCHERS[0] as Pitcher);
}

/** Weighted repertoire pick; on a hot streak the arm leans on his
 *  nastiest secondary stuff instead of grooving fastballs. */
export function repertoirePick(pitcher: Pitcher, streak: number): PitchType {
  const entries = Object.entries(pitcher.repertoire) as [PitchType, number][];
  let total = 0;
  const weighted = entries.map(([type, w]) => {
    const weight = streak >= 2 && type !== "fastball" ? w * 1.7 : w;
    total += weight;
    return [type, weight] as const;
  });
  let roll = Math.random() * total;
  for (const [type, weight] of weighted) {
    roll -= weight;
    if (roll <= 0) return type;
  }
  return "fastball";
}
