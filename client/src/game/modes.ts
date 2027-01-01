// Mode rules & scoring — pure logic, no renderer imports.
// One points economy in every mode: fair hits inside the park pay
// up to 100 by carry toward the wall; homers pay 200 plus a point
// per foot beyond the wall, then combo/called-shot/cycle/target
// bonuses. Modes differ only in their objective: outs, clock,
// swings, or a race target.

import { SCORING, type ModeId } from "./tuning";
import { isHomer, sprayZone, type SwingResult } from "./physics";

export interface ModeState {
  mode: ModeId;
  score: number;
  outs: number;
  streak: number;
  homeRuns: number;
  swings: number;
  hits: number;
  longestFt: number;
  /** Long Ball display stat; score itself uses unified points. */
  totalFeet: number;
  /** Duel/Career only. */
  cpuScore: number;
  cpuStreak: number;
  /** Duel/Career race target + CPU identity/skill (catalog config). */
  target: number;
  cpuName: string;
  cpuSkill: number;
  difficultyId: string;
  careerStage: number;
  /** What the CPU's last simulated at-bat did (PiP + ticker). */
  cpuLastPoints: number;
  cpuLastKind: "homer" | "hit" | "whiff" | "frozen" | "";
  /** Long Ball: pitches remaining. Time Attack: seconds left. */
  swingsLeft: number;
  timeLeft: number;
  /** Freeze-ball defence: banked shields that eat one out each. */
  shieldOuts: number;
  /** Duel only: CPU at-bats still frozen by a freeze-ball homer. */
  cpuFrozen: number;
  /** Last swing completed the cycle / matched the called shot —
   *  read by the critical-shot evaluator. */
  lastCycleCompleted: boolean;
  lastCalledShotHit: boolean;
  finished: boolean;
  won: boolean;
  lastPoints: number;
  lastNote: string;
  /** Called shot for the next pitch: -1 left, 0 centre, 1 right, null none. */
  calledShot: -1 | 0 | 1 | null;
  /** HR direction bits for the cycle (1 left, 2 centre, 4 right). */
  cycleMask: number;
  /** Active gear-set ids whose gameplay effects fire (see catalog SETS). */
  effects: string[];
  /** Every bonus the last swing earned, for the big popup stack. */
  lastBonuses: Bonus[];
}

export interface Bonus {
  label: string;
  /** Display detail, e.g. "+500" or "HR +1". */
  detail: string;
  points: number;
}

export interface DuelConfig {
  target: number;
  cpuName: string;
  cpuSkill: number;
  difficultyId?: string;
  careerStage?: number;
}

export function newModeState(
  mode: ModeId, effects: string[] = [], duel?: DuelConfig,
): ModeState {
  return {
    mode, score: 0, outs: 0, streak: 0, homeRuns: 0, swings: 0, hits: 0,
    longestFt: 0, totalFeet: 0, cpuScore: 0, cpuStreak: 0, shieldOuts: 0, cpuFrozen: 0,
    target: duel?.target ?? SCORING.duelTarget,
    cpuName: duel?.cpuName ?? "CPU",
    cpuSkill: duel?.cpuSkill ?? 0.54,
    difficultyId: duel?.difficultyId ?? "",
    careerStage: duel?.careerStage ?? -1,
    cpuLastPoints: 0, cpuLastKind: "",
    swingsLeft: SCORING.longBallSwings,
    timeLeft: SCORING.timeAttackSec,
    lastCycleCompleted: false, lastCalledShotHit: false,
    finished: false, won: false,
    lastPoints: 0, lastNote: "", calledShot: null, cycleMask: 0,
    effects, lastBonuses: [],
  };
}

const outLimit = (mode: ModeId) =>
  mode === "classic" ? SCORING.classicOuts : SCORING.arcadeOuts;

/** Duel and Career share the race rules; Career is the ladder. */
export const isDuelLike = (mode: ModeId) => mode === "duel" || mode === "career";

/** Set (or clear) the called shot for the next pitch. */
export function setCalledShot(state: ModeState, dir: -1 | 0 | 1 | null): ModeState {
  return { ...state, calledShot: dir };
}


/** The single points formula used by player and CPU in all modes. */
export function unifiedHitPoints(
  result: SwingResult,
  streakAfter: number,
  opts: { calledShot?: boolean; cycleCompleted?: boolean; effects?: string[] } = {},
): { points: number; bonuses: Bonus[] } {
  const homer = isHomer(result.kind);
  const fx = (id: string) => (opts.effects ?? []).includes(id);
  const bonuses: Bonus[] = [];
  let points = 0;
  const add = (label: string, pts: number, detail = `+${pts}`) => {
    points += pts;
    bonuses.push({ label, detail, points: pts });
  };
  if (homer) {
    const base = SCORING.homeRunBase + result.beyondWallFt * SCORING.beyondWallPerFt;
    add("HOME RUN", base,
      `${result.distanceFt} ft · 200 + ${result.beyondWallFt} beyond wall`);
    const comboMult = 1 + 0.25 * (Math.min(Math.max(streakAfter, 1), 5) - 1);
    const comboExtra = Math.round(base * (comboMult - 1)) +
      ((fx("flame") || fx("tiger")) && streakAfter >= 2 ? 15 * streakAfter : 0);
    if (comboExtra > 0) {
      add(`🔥 COMBO ×${comboMult.toFixed(2).replace(/0$/, "")}`, comboExtra);
      if (fx("flame") || fx("tiger")) bonuses.push({ label: fx("tiger") ? "🐯 Tiger set" : "🔥 Inferno set", detail: "combo runs hotter", points: 0 });
    }
    if (result.kind === "monster") {
      bonuses.push({ label: "MONSTER SHOT!", detail: `${result.beyondWallFt} ft beyond the wall`, points: 0 });
    }
    if (result.distanceFt >= SCORING.outOfParkFt) {
      if (fx("carbon") || fx("rocket")) add("OUT OF THE PARK!", 75, fx("rocket") ? "+75 · Comet set" : "+75 · Carbon set");
      else bonuses.push({ label: "OUT OF THE PARK!", detail: `${result.distanceFt} ft`, points: 0 });
    }
    if (result.hitsJumbotron) {
      add(result.boardIndex === 0 ? "BOARD HIT!" : result.boardIndex === 1 ? "LEFT BOARD!" : "RIGHT BOARD!",
        (result.boardIndex === 0 ? SCORING.jumbotronBonus : SCORING.sideBoardBonus) + ((fx("camo") || fx("kaiju")) ? 50 : 0));
    }
    if (result.hitsFloodlight) add("💡 OFF THE FLOODLIGHT!", SCORING.floodlightBonus + ((fx("camo") || fx("kaiju")) ? 50 : 0));
    if (result.hitsFoulPole) add("OFF THE POLE!", SCORING.foulPoleBonus + ((fx("camo") || fx("kaiju")) ? 50 : 0));
    if (opts.calledShot) add("CALLED SHOT!", SCORING.calledShotBonus * (fx("checker") ? 2 : 1));
    if (opts.cycleCompleted) add("CYCLE! ◀ ● ▶", SCORING.cycleBonus + (fx("neon") ? 150 : 0));
    const special: Partial<Record<SwingResult["pitchType"], [string, number]>> = {
      fireball: ["🔴 FIRE BALL!", SCORING.fireBonus],
      bombball: ["💣 BOMB BALL!", SCORING.bombBonus],
      twisterball: ["🌪️ TWISTER TAMED!", SCORING.twisterBonus],
      heavyball: ["🪨 HEAVY BALL!", SCORING.heavyBonus],
      ghostball: ["👻 GHOST BALL!", SCORING.ghostBonus],
      magnetball: ["🧲 MAGNET BALL!", SCORING.magnetBonus],
      rocketball: ["🚀 ROCKET BALL!", SCORING.rocketBonus],
      moonball: ["🌙 MOON BALL!", SCORING.moonBonus],
      giantball: ["🎈 GIANT BALL!", SCORING.giantBonus],
      tinyball: ["🔍 TINY BALL!", SCORING.tinyBonus],
    };
    const sp = special[result.pitchType];
    if (sp) add(sp[0], sp[1]);
    if (result.pitchType === "multiball" && result.multiCount > 1) {
      add(`🔱 MULTI ×${result.multiCount}!`, SCORING.multiPerExtra * (result.multiCount - 1));
    }
  } else {
    const fraction = result.wallFt > 0
      ? Math.max(0, Math.min(1, result.distanceFt / result.wallFt)) : 0;
    add("FAIR HIT", Math.round(SCORING.inParkMax * fraction),
      `${result.distanceFt} ft · ${Math.round(fraction * 100)}% to the wall`);
    if (result.hitsWall) add("OFF THE WALL!", SCORING.wallBonus * ((fx("stars") || fx("anchor")) ? 2 : 1));
  }
  if (result.bullseye) {
    add("🎯 BULLSEYE!", homer ? SCORING.bullseyeBonus : Math.round(SCORING.bullseyeBonus / 2));
  }
  if (homer && result.pitchType === "doubleball" && points > 0) {
    bonuses.push({ label: "🟣 DOUBLE BALL!", detail: `points doubled +${points}`, points });
    points *= 2;
  }
  if ((fx("gold") || fx("crown")) && points > 0) {
    const extra = Math.round(points * 0.1);
    points += extra;
    bonuses.push({ label: fx("crown") ? "👑 Crown set" : "🪙 Midas set", detail: `+${extra} (10%)`, points: extra });
  }
  return { points, bonuses };
}

/** Apply one resolved swing (or a taken pitch: result = null). */
export function applySwing(state: ModeState, result: SwingResult | null): ModeState {
  const s = { ...state, lastPoints: 0, lastNote: "", lastBonuses: [] as Bonus[] };
  if (s.finished) return s;
  if (result) {
    s.swings += 1;
    s.longestFt = Math.max(s.longestFt, result.distanceFt);
  }

  const homer = result !== null && isHomer(result.kind);
  const hit = result !== null && result.kind !== "whiff" && result.kind !== "foul";

  const call = s.calledShot;
  s.calledShot = null; // a call lasts one pitch
  const zone = result ? sprayZone(result.sprayDeg) : null;
  s.lastCalledShotHit = homer && call !== null && call === zone;
  s.lastCycleCompleted = false;
  if (homer && zone !== null) {
    const before = s.cycleMask;
    s.cycleMask |= zone === -1 ? 1 : zone === 0 ? 2 : 4;
    s.lastCycleCompleted = before !== 7 && s.cycleMask === 7;
  }
  // Freeze-ball shield: a banked shield eats the out a whiff, foul or
  // taken pitch would cost (Arcade/Classic). The swing still counts,
  // the streak still dies — only the out is defended.
  const shieldEatsOut = (): boolean => {
    if (s.shieldOuts > 0 && (s.mode === "arcade" || s.mode === "classic")) {
      s.shieldOuts -= 1;
      s.lastBonuses.push({ label: "🧊 SHIELD!", detail: "freeze shield ate the out", points: 0 });
      return true;
    }
    return false;
  };

  const bankUnified = () => {
    if (!result || !hit) return 0;
    const scored = unifiedHitPoints(result, s.streak, {
      calledShot: s.lastCalledShotHit,
      cycleCompleted: s.lastCycleCompleted,
      effects: s.effects,
    });
    s.score += scored.points;
    s.lastPoints = scored.points;
    s.lastBonuses.push(...scored.bonuses);
    if (s.lastCycleCompleted) s.cycleMask = 0;
    return scored.points;
  };

  if (s.mode === "training") {
    if (homer) { s.homeRuns += 1; s.streak += 1; s.hits += 1; }
    else if (hit) { s.hits += 1; s.streak = 0; }
    else s.streak = 0;
    bankUnified();
    s.lastNote = homer && call !== null && call === zone
      ? "Called it!"
      : result?.label ?? "Taken pitch";
    return s;
  }

  if (s.mode === "classic") {
    // Classic keeps derby outs, but points are the same economy as
    // every other mode. A fair non-homer banks its in-park points
    // and still costs the out; only a homer avoids it.
    if (homer) {
      s.homeRuns += 1;
      s.hits += 1;
      s.streak += 1;
      bankUnified();
      s.lastNote = "Homer — no out";
      if (result?.pitchType === "lifeball" && s.outs > 0) {
        s.outs -= 1;
        s.lastBonuses.push({ label: "🟢 LIFE BALL!", detail: "out won back", points: 0 });
      }
      if (result?.pitchType === "freezeball") {
        s.shieldOuts = Math.min(2, s.shieldOuts + 1);
        s.lastBonuses.push({ label: "🧊 SHIELD BANKED", detail: "next non-homer costs no out", points: 0 });
      }
    } else {
      if (hit) {
        s.hits += 1;
        s.streak = 0;
        bankUnified();
      } else {
        s.streak = 0;
      }
      if (!shieldEatsOut()) s.outs += 1;
      s.lastNote = hit
        ? "Fair hit points banked · out in Classic"
        : result?.kind === "foul"
          ? "Foul ball — out in Classic"
          : "No homer — out in Classic";
    }
    if (s.outs >= outLimit(s.mode)) s.finished = true;
    return s;
  }

  if (s.mode === "longball") {
    // Long Ball objective is still distance over 10 swings, shown
    // as total feet, while score uses the same points as elsewhere.
    s.swingsLeft = Math.max(0, s.swingsLeft - 1);
    if (!result) s.swings += 1;
    if (result && hit) {
      s.hits += 1;
      s.totalFeet += result.distanceFt;
      if (homer) { s.homeRuns += 1; s.streak += 1; } else s.streak = 0;
      const points = bankUnified();
      s.lastNote = `+${points} pts · ${s.totalFeet} total ft · ${s.swingsLeft} swings left`;
    } else {
      s.streak = 0;
      s.lastNote = result?.kind === "foul"
        ? `Foul — swing wasted · ${s.swingsLeft} left`
        : `No distance · ${s.swingsLeft} swings left`;
    }
    if (s.swingsLeft <= 0) s.finished = true;
    return s;
  }

  // Arcade, Time Attack, Duel and Career use the same bankUnified
  // points as Training/Classic/Long Ball. Only mode effects differ:
  // outs, clock seconds, shields and CPU sabotage.
  let points = 0;
  if (result && hit) {
    s.hits += 1;
    if (homer) {
      s.homeRuns += 1;
      s.streak += 1;
    } else {
      s.streak = 0;
    }
    points = bankUnified();
    if (homer && result.pitchType === "lifeball") {
      if (s.mode === "arcade" && s.outs > 0) {
        s.outs -= 1;
        s.lastBonuses.push({ label: "🟢 LIFE BALL!", detail: "out won back", points: 0 });
      } else if (s.mode === "timeattack") {
        s.timeLeft += 3;
        s.lastBonuses.push({ label: "🟢 LIFE BALL!", detail: "+3 seconds", points: 0 });
      } else if (isDuelLike(s.mode)) {
        points += 75;
        s.score += 75;
        s.lastPoints = points;
        s.lastBonuses.push({ label: "🟢 LIFE BALL!", detail: "+75", points: 75 });
      } else {
        s.lastBonuses.push({ label: "🟢 LIFE BALL!", detail: "no out to win back", points: 0 });
      }
    }
    if (homer && result.pitchType === "fireball" && isDuelLike(s.mode) && s.cpuScore > 0) {
      const burned = Math.min(s.cpuScore, SCORING.fireBonus);
      s.cpuScore -= burned;
      s.cpuStreak = 0;
      s.lastBonuses.push({ label: "🔥 CPU SCORCHED", detail: `CPU −${burned}, streak wiped`, points: 0 });
    }
    if (homer && result.pitchType === "bombball" && isDuelLike(s.mode)) {
      const blown = Math.min(s.cpuScore, SCORING.bombCpuPenalty);
      s.cpuScore -= blown;
      s.cpuStreak = 0;
      s.lastBonuses.push({ label: "💥 CPU ROCKED", detail: `CPU −${blown}, streak wiped`, points: 0 });
    }
    if (homer && result.pitchType === "freezeball") {
      if (isDuelLike(s.mode)) {
        s.cpuFrozen += SCORING.freezeCpuAtBats;
        s.lastBonuses.push({ label: "🧊 CPU FROZEN!", detail: `CPU sits out ${SCORING.freezeCpuAtBats} at-bats`, points: 0 });
      } else if (s.mode === "timeattack") {
        s.timeLeft += 2;
        s.lastBonuses.push({ label: "🧊 FREEZE BALL!", detail: "+2 seconds", points: 0 });
      } else {
        s.shieldOuts = Math.min(2, s.shieldOuts + 1);
        s.lastBonuses.push({ label: "🧊 SHIELD BANKED", detail: "next whiff/foul/taken costs no out", points: 0 });
      }
    }
    if (homer && result.pitchType === "heavyball" && isDuelLike(s.mode) && s.cpuScore > 0) {
      const shocked = Math.min(s.cpuScore, SCORING.heavyCpuPenalty);
      s.cpuScore -= shocked;
      s.lastBonuses.push({ label: "💥 CPU SHOCKWAVE", detail: `CPU −${shocked}`, points: 0 });
    }
    if (homer && result.pitchType === "multiball" && result.multiCount > 1 &&
        isDuelLike(s.mode) && s.cpuScore > 0) {
      const extra = Math.min(s.cpuScore, 25 * (result.multiCount - 1));
      s.cpuScore -= extra;
      s.lastBonuses.push({ label: "🔱 EXTRA BALLS", detail: `CPU −${extra}`, points: 0 });
    }
    if (homer && result.pitchType === "rocketball" && isDuelLike(s.mode) && s.cpuStreak > 0) {
      s.cpuStreak = 0;
      s.lastBonuses.push({ label: "🚀 CPU STREAK WIPED", detail: "too fast for them", points: 0 });
    }
    s.lastNote = s.lastBonuses.map((b) => `${b.label} ${b.detail}`).join(" · ");
  } else {
    s.streak = 0;
    if (s.mode === "arcade" && !shieldEatsOut()) s.outs += 1;
    if (s.lastBonuses.length > 0) {
      s.lastNote = s.lastBonuses.map((b) => `${b.label} ${b.detail}`).join(" · ");
    }
  }
  if (!(result && hit)) s.lastPoints = points;

  if (s.mode === "arcade" && s.outs >= outLimit(s.mode)) s.finished = true;
  if (isDuelLike(s.mode) && s.score >= s.target) {
    s.finished = true;
    s.won = true;
  }
  return s;
}

/** One simulated CPU at-bat in Duel/Career. Resolved while the
 *  player's ball is in flight; the PiP screen shows the CPU slugger
 *  swing and the outcome lands at his contact moment. Skill drives
 *  homer/hit rates and carry; scoring uses the same 100-point
 *  in-park / 200-plus-beyond-wall formula as the player. */
export function cpuAtBat(state: ModeState): ModeState {
  const s = { ...state };
  if (s.finished || !isDuelLike(s.mode)) return s;
  // Freeze-ball defence: the CPU's at-bat is iced.
  if (s.cpuFrozen > 0) {
    s.cpuFrozen -= 1;
    s.cpuLastPoints = 0;
    s.cpuLastKind = "frozen";
    return s;
  }
  const skill = Math.min(0.92, Math.max(0.1, s.cpuSkill));
  const roll = Math.random();
  const homerRate = skill * 0.52;
  const hitRate = homerRate + 0.16 + skill * 0.14;
  if (roll < homerRate) {
    s.cpuStreak += 1;
    const dist = 392 + skill * 55 + Math.random() * 80;
    const wallFt = 390;
    const base = SCORING.homeRunBase + Math.max(0, dist - wallFt);
    const comboMult = 1 + 0.25 * (Math.min(s.cpuStreak, 5) - 1);
    s.cpuLastPoints = Math.round(base * comboMult);
    s.cpuLastKind = "homer";
  } else if (roll < hitRate) {
    s.cpuStreak = 0;
    const dist = 150 + Math.random() * 220;
    s.cpuLastPoints = Math.round(SCORING.inParkMax * Math.min(1, dist / 390));
    s.cpuLastKind = "hit";
  } else {
    s.cpuStreak = 0;
    s.cpuLastPoints = 0;
    s.cpuLastKind = "whiff";
  }
  s.cpuScore += s.cpuLastPoints;
  if (s.cpuScore >= s.target) {
    s.finished = true;
    s.won = false;
  }
  return s;
}

export const MODE_INFO: Record<ModeId, { name: string; blurb: string; hint: string }> = {
  training: {
    name: "Training",
    blurb: "Gentle pitches · no outs",
    hint: "Training: no outs. Put the tapered reticle on the ball and time the centre.",
  },
  classic: {
    name: "Classic",
    blurb: "10 outs · homers keep you alive",
    hint: "Classic: points are the same everywhere, but anything except a homer costs an out.",
  },
  arcade: {
    name: "Arcade",
    blurb: "Every hit scores · combos",
    hint: "Arcade: fair hits score with no out — only whiff, foul or taken costs one.",
  },
  duel: {
    name: "Duel vs CPU",
    blurb: "Pick a difficulty · race the CPU",
    hint: "Duel: race the CPU to the target. Watch his at-bats in the PiP.",
  },
  career: {
    name: "Career Ladder",
    blurb: "8 CPU sluggers · beat them in order",
    hint: "Career: beat the next slugger to unlock the one after.",
  },
  timeattack: {
    name: "Time Attack",
    blurb: `${SCORING.timeAttackSec} seconds · every hit scores`,
    hint: "Time Attack: no outs, just the clock — swing fast, homers pay.",
  },
  longball: {
    name: "Long Ball",
    blurb: `${SCORING.longBallSwings} swings · points + total feet`,
    hint: "Long Ball: 10 swings, points plus total feet.",
  },
};
