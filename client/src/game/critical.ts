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
// (Ordinary homers never replay, however deep — keep playing.)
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
  // No generic long-ball replay: an ordinary homer, however deep,
  // keeps playing fast. Replays are for critical homers only.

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
];

/* ------------------------------------------------------------------ */
/* Replay director packages                                            */
/* ------------------------------------------------------------------ */

/** Camera moves the renderer knows how to shoot around the batter. */
export type ReplayCam =
  | "orbit"        // orbit dolly around the batter through contact
  | "jib"          // jib arm: low behind, rising and swinging round
  | "dugout"       // dugout-rail pan along the base line
  | "centreField"  // reverse angle push-in from behind the pitcher
  | "overShoulder" // tight over-the-shoulder punch-in
  | "lowHero"      // ground-level hero rising past the batter
  | "whipSide" | "boardFinale" | "crowdCut" | "crane" | "poleCam";

export interface ReplayPackage {
  id: string;
  name: string;
  /** Three close-up angles on the same hit, cut in sequence: each
   *  shot re-runs the slow-mo swing into the contact freeze from
   *  its own camera (orbit / jib / dugout / reverse / shoulder /
   *  low hero, all tight on the batter), and the last shot lets
   *  the ball tear away with its trail before play resumes at full
   *  speed. Tap skips the whole thing. */
  cams: [ReplayCam, ReplayCam, ReplayCam];
  /** Seconds from replay start until the package hands back to
   *  play (three shots of ~1.05 s each). */
  contactHold: number;
}

/** Six director packages, rotated so consecutive criticals never
 *  repeat the same sequence. Reasonable variety, not a film
 *  festival. */
export const REPLAY_PACKAGES: ReplayPackage[] = [
  { id: "orbit-dolly", name: "ORBIT DOLLY", cams: ["orbit", "overShoulder", "lowHero"], contactHold: 3.15 },
  { id: "jib-rise", name: "JIB RISE", cams: ["jib", "dugout", "orbit"], contactHold: 3.15 },
  { id: "dugout-pan", name: "DUGOUT PAN", cams: ["dugout", "centreField", "overShoulder"], contactHold: 3.15 },
  { id: "centre-push", name: "CENTRE PUSH", cams: ["centreField", "orbit", "dugout"], contactHold: 3.15 },
  { id: "shoulder-punch", name: "SHOULDER PUNCH", cams: ["overShoulder", "lowHero", "centreField"], contactHold: 3.15 },
  { id: "low-hero", name: "LOW HERO", cams: ["lowHero", "jib", "overShoulder"], contactHold: 3.15 },
];

/** Pick a package, never repeating the previous one. */
export function pickReplayPackage(lastId: string | undefined): ReplayPackage {
  const pool = REPLAY_PACKAGES.filter((p) => p.id !== lastId);
  return pool[Math.floor(Math.random() * pool.length)] ?? (REPLAY_PACKAGES[0] as ReplayPackage);
}
