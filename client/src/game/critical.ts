// Critical shots — pure logic, no renderer imports.
//
// A CRITICAL shot is a home run that earns the full broadcast replay
// treatment (letterbox, multi-angle director, speed ramps, screen
// effects). The trigger rules are explicit and shown in-game
// (How-to-play panel + the ⚡ CRITICAL! callout at contact, which
// names the reason so the player always knows why it fired):
//
//   * Perfect timing — tap within ±25 ms of the plate, barrelled
//     (contact quality ≥ 0.85), and it leaves the yard
//   * Monster shot — 525 ft or more
//   * Out of the park — 485 ft or more
//   * Board hit / off the foul pole
//   * Called shot — you called the third of the park it landed in
//   * Cycle — the homer that completes left + centre + right
//   * Combo milestone — streak reaches 3, 5, 7 or 10+
//   * Down the line — fair homer sprayed beyond 40° (hugging the pole)
//   * Item-ball homer — fire / bomb / twister / double ball taken deep
//   * Long ball — any other homer of 460 ft or more
//
// Tier 1 = one trigger, tier 2 = a headline trigger or two stacked,
// tier 3 = monster/perfect/cycle class. Tier scales the effects
// (shake, fireworks, sting, replay length), never the score.

import { SCORING, SWING, isItemBall, type PitchType } from "./tuning";
import { isHomer, type SwingResult } from "./physics";

export interface CriticalContext {
  /** HR streak AFTER this homer. */
  streak: number;
  /** The called shot matched where it landed. */
  calledShotHit: boolean;
  /** This homer completed the left/centre/right cycle. */
  cycleCompleted: boolean;
}

export interface CriticalVerdict {
  critical: boolean;
  /** 0 = not critical, 1..3 = how big. */
  tier: 0 | 1 | 2 | 3;
  /** Human-readable trigger reasons, biggest first. */
  reasons: string[];
}

const COMBO_MILESTONES = [3, 5, 7, 10];

export function evaluateCritical(
  result: SwingResult | null,
  ctx: CriticalContext,
): CriticalVerdict {
  if (!result || !isHomer(result.kind)) return { critical: false, tier: 0, reasons: [] };
  const reasons: string[] = [];
  let weight = 0;
  const add = (reason: string, w: number) => { reasons.push(reason); weight += w; };

  const perfect =
    Math.abs(result.timingMs) <= SWING.perfectTimingMs &&
    result.quality >= SWING.perfectQuality;
  if (perfect) add(`Perfect timing (${result.timingMs > 0 ? "+" : ""}${result.timingMs} ms)`, 3);
  if (result.kind === "monster" || result.distanceFt >= SCORING.monsterFt) {
    add(`Monster shot · ${result.distanceFt} ft`, 3);
  } else if (result.distanceFt >= SCORING.outOfParkFt) {
    add(`Out of the park · ${result.distanceFt} ft`, 2);
  }
  if (ctx.cycleCompleted) add("Cycle completed ◀ ● ▶", 3);
  if (result.hitsJumbotron) add(result.boardIndex === 0 ? "Off the Jumbotron board" : "Off a side board", 2);
  if (result.hitsFloodlight) add("Off the floodlight!", 3);
  if (result.hitsFoulPole) add("Off the foul pole", 2);
  if (ctx.calledShotHit) add("Called shot", 2);
  if (COMBO_MILESTONES.includes(ctx.streak) || ctx.streak > 10) {
    add(`Combo ×${ctx.streak} milestone`, ctx.streak >= 5 ? 2 : 1);
  }
  if (Math.abs(result.sprayDeg) > 40 && !result.hitsFoulPole) {
    add("Down the line, hugging the pole", 1);
  }
  // Risk/attack special balls earn the replay; assist balls
  // (gold/life/magnet/moon/giant) don't — the help was the reward.
  const assist = ["goldball", "lifeball", "magnetball", "moonball", "giantball"];
  if (isItemBall(result.pitchType) && !assist.includes(result.pitchType)) {
    add(`Special-ball homer (${itemName(result.pitchType)})`, 1);
  }
  if (result.bullseye) add("Bullseye — dead centre", 2);
  if (result.multiCount === 3) add("Triple crush — all three balls", 2);
  if (reasons.length === 0 && result.distanceFt >= SWING.replayMinFt) {
    add(`Long ball · ${result.distanceFt} ft`, 1);
  }

  if (reasons.length === 0) return { critical: false, tier: 0, reasons: [] };
  const tier = (weight >= 3 ? 3 : weight >= 2 ? 2 : 1) as 1 | 2 | 3;
  return { critical: true, tier, reasons };
}

function itemName(t: PitchType): string {
  switch (t) {
    case "fireball": return "fire ball";
    case "bombball": return "bomb ball";
    case "twisterball": return "twister ball";
    case "doubleball": return "double ball";
    case "freezeball": return "freeze ball";
    case "heavyball": return "heavy ball";
    case "ghostball": return "ghost ball";
    case "multiball": return "multi ball";
    case "rocketball": return "rocket ball";
    case "tinyball": return "tiny ball";
    case "targetball": return "target ball";
    default: return "special ball";
  }
}

/** The trigger list, verbatim for the How-to-play panel. */
export const CRITICAL_RULES: string[] = [
  `Perfect timing — tap within ±${SWING.perfectTimingMs} ms of the plate, barrelled, and homer`,
  `Monster shot (${SCORING.monsterFt} ft+) or out of the park (${SCORING.outOfParkFt} ft+)`,
  "Off a bonus board (centre / left / right), a floodlight, or the foul pole",
  "A called shot that lands where you called it",
  "The homer that completes the cycle (left + centre + right)",
  "Combo milestones — streak reaches ×3, ×5, ×7 or ×10",
  "Down the line — a fair homer hugging the foul pole",
  "A risk/attack special-ball homer (fire, bomb, twister, double, heavy, ghost, multi, rocket, tiny, target) — assist balls don't count",
  "A bullseye on the target ball, or a triple crush on the multi ball",
  `Any other long ball of ${SWING.replayMinFt} ft or more`,
];

/* ------------------------------------------------------------------ */
/* Replay director packages                                            */
/* ------------------------------------------------------------------ */

/** Camera framings the renderer knows how to shoot. */
export type ReplayCam =
  | "orbit"        // close orbit dolly around the batter through contact
  | "whipSide"     // side tracking dolly, fast pan with the flight
  | "lowHero"      // ground-level hero, ball sails overhead
  | "boardFinale"  // behind/above the board as it clears or smacks it
  | "dugout"       // dugout-rail angle along the base line
  | "crowdCut"     // inside the stands, ball arriving over the crowd
  | "centreField"  // reverse angle from behind the pitcher
  | "crane"        // high crane swoop following the arc
  | "overShoulder" // tight over-the-shoulder from behind the plate
  | "poleCam";     // parked by the foul pole, looking along the wall

export type ReplayFx = "flash" | "perfect" | "hr" | "critical" | "fire" | "ice" | "electric";

export interface ReplayShot {
  cam: ReplayCam;
  /** Flight-time multiplier for this shot (the speed ramp). */
  speed: number;
  /** Screen-space effect fired on the cut into this shot. */
  fx: ReplayFx;
}

export interface ReplayPackage {
  id: string;
  name: string;
  /** Seconds the contact shot holds before the first cut. */
  contactHold: number;
  shots: [ReplayShot, ReplayShot, ReplayShot, ReplayShot];
}

/** Six director packages. One is picked per critical shot, never the
 *  same twice in a row, so consecutive replays feel different:
 *  different angles, different speed ramps, different screen effects. */
export const REPLAY_PACKAGES: ReplayPackage[] = [
  {
    id: "orbit-whip", name: "ORBIT WHIP", contactHold: 1.05,
    shots: [
      { cam: "orbit", speed: 0.38, fx: "perfect" },
      { cam: "whipSide", speed: 1.95, fx: "flash" },
      { cam: "lowHero", speed: 1.5, fx: "hr" },
      { cam: "boardFinale", speed: 0.5, fx: "critical" },
    ],
  },
  {
    id: "low-hero", name: "LOW HERO", contactHold: 0.85,
    shots: [
      { cam: "dugout", speed: 0.3, fx: "critical" },
      { cam: "lowHero", speed: 2.2, fx: "flash" },
      { cam: "crane", speed: 1.1, fx: "hr" },
      { cam: "crowdCut", speed: 0.42, fx: "critical" },
    ],
  },
  {
    id: "broadcast", name: "BROADCAST", contactHold: 0.95,
    shots: [
      { cam: "centreField", speed: 0.45, fx: "flash" },
      { cam: "whipSide", speed: 1.7, fx: "hr" },
      { cam: "crane", speed: 0.9, fx: "flash" },
      { cam: "boardFinale", speed: 0.38, fx: "perfect" },
    ],
  },
  {
    id: "dugout", name: "DUGOUT", contactHold: 0.8,
    shots: [
      { cam: "dugout", speed: 0.55, fx: "hr" },
      { cam: "overShoulder", speed: 2.4, fx: "flash" },
      { cam: "whipSide", speed: 1.3, fx: "critical" },
      { cam: "crowdCut", speed: 0.5, fx: "hr" },
    ],
  },
  {
    id: "sky-crane", name: "SKY CRANE", contactHold: 0.9,
    shots: [
      { cam: "crane", speed: 0.35, fx: "electric" },
      { cam: "lowHero", speed: 1.9, fx: "flash" },
      { cam: "poleCam", speed: 1.2, fx: "hr" },
      { cam: "crowdCut", speed: 0.45, fx: "critical" },
    ],
  },
  {
    id: "freeze-frame", name: "FREEZE FRAME", contactHold: 1.25,
    shots: [
      { cam: "orbit", speed: 0.14, fx: "perfect" },
      { cam: "overShoulder", speed: 2.6, fx: "electric" },
      { cam: "poleCam", speed: 0.8, fx: "flash" },
      { cam: "boardFinale", speed: 0.34, fx: "critical" },
    ],
  },
];

/** Pick a package, never repeating the previous one. */
export function pickReplayPackage(lastId: string | undefined): ReplayPackage {
  const pool = REPLAY_PACKAGES.filter((p) => p.id !== lastId);
  return pool[Math.floor(Math.random() * pool.length)] ?? (REPLAY_PACKAGES[0] as ReplayPackage);
}
