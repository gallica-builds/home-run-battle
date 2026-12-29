// Mode rules & scoring — pure logic, no renderer imports.
// Mirrors the original: Classic 1pt/HR 10 outs, Arcade escalating HR bonus
// with Jumbotron/foul-pole bonuses, Duel race to a points target vs CPU,
// Training endless gentle pitches.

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
  /** Duel only. */
  cpuScore: number;
  cpuStreak: number;
  finished: boolean;
  won: boolean;
  lastPoints: number;
  lastNote: string;
  /** Called shot for the next pitch: -1 left, 0 centre, 1 right, null none. */
  calledShot: -1 | 0 | 1 | null;
  /** HR direction bits for the cycle (1 left, 2 centre, 4 right). */
  cycleMask: number;
}

export function newModeState(mode: ModeId): ModeState {
  return {
    mode, score: 0, outs: 0, streak: 0, homeRuns: 0, swings: 0, hits: 0,
    longestFt: 0, cpuScore: 0, cpuStreak: 0, finished: false, won: false,
    lastPoints: 0, lastNote: "", calledShot: null, cycleMask: 0,
  };
}

const outLimit = (mode: ModeId) =>
  mode === "classic" ? SCORING.classicOuts : SCORING.arcadeOuts;

/** Set (or clear) the called shot for the next pitch. */
export function setCalledShot(state: ModeState, dir: -1 | 0 | 1 | null): ModeState {
  return { ...state, calledShot: dir };
}

/** Apply one resolved swing (or a taken pitch: result = null). */
export function applySwing(state: ModeState, result: SwingResult | null): ModeState {
  const s = { ...state, lastPoints: 0, lastNote: "" };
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
  if (homer && zone !== null) {
    s.cycleMask |= zone === -1 ? 1 : zone === 0 ? 2 : 4;
  }

  if (s.mode === "training") {
    if (homer) { s.homeRuns += 1; s.streak += 1; s.hits += 1; }
    else if (hit) { s.hits += 1; s.streak = 0; }
    else s.streak = 0;
    s.lastNote = homer && call !== null && call === zone
      ? "Called it!"
      : result?.label ?? "Taken pitch";
    return s;
  }

  if (s.mode === "classic") {
    // Derby rules, stated everywhere the player can see them: only a
    // homer counts; anything else — fair hit included — is an out.
    if (homer) {
      s.score += 1;
      s.homeRuns += 1;
      s.hits += 1;
      s.streak += 1;
      s.lastPoints = 1;
      s.lastNote = "Homer — that counts";
    } else {
      s.outs += 1;
      s.streak = 0;
      if (hit) s.hits += 1;
      s.lastNote = hit
        ? "Fair hit, but Classic only counts homers"
        : result?.kind === "foul"
          ? "Foul ball — out in Classic"
          : "No homer — out in Classic";
    }
    if (s.outs >= outLimit(s.mode)) s.finished = true;
    return s;
  }

  // Arcade & Duel share the points model.
  let points = 0;
  if (result && hit) {
    s.hits += 1;
    points = Math.round(result.distanceFt / 2);
    if (homer) {
      s.homeRuns += 1;
      s.streak += 1;
      const bonus = SCORING.hrBonusBase * s.streak;
      points += bonus;
      s.lastNote = `HR bonus +${bonus}`;
      if (result.kind === "monster") {
        points += SCORING.monsterBonus;
        s.lastNote += ` · Monster +${SCORING.monsterBonus}`;
      }
      if (result.hitsJumbotron) {
        points += SCORING.jumbotronBonus;
        s.lastNote += ` · Jumbotron +${SCORING.jumbotronBonus}!`;
      }
      if (result.hitsFoulPole) {
        points += SCORING.foulPoleBonus;
        s.lastNote += ` · Foul pole +${SCORING.foulPoleBonus}!`;
      }
      if (call !== null && call === zone) {
        points += SCORING.calledShotBonus;
        s.lastNote += ` · Called shot +${SCORING.calledShotBonus}!`;
      }
      if (s.cycleMask === 7) {
        points += SCORING.cycleBonus;
        s.lastNote += ` · CYCLE +${SCORING.cycleBonus}!`;
        s.cycleMask = 0;
      }
    } else {
      // Arcade/Duel: a fair hit scores and is NOT an out — only whiffs,
      // fouls and taken pitches cost an out in Arcade. (Classic keeps
      // derby rules: anything that isn't a homer is an out, labelled.)
      // No fielders, no catches: points come from distance plus what
      // the ball hit — the wall pays a bonus on top.
      s.streak = 0;
      if (result.hitsWall) {
        points += SCORING.wallBonus;
        s.lastNote = `Off the wall +${SCORING.wallBonus} · no out`;
      } else {
        s.lastNote = "Fair hit — points banked, no out";
      }
    }
  } else {
    s.streak = 0;
    if (s.mode === "arcade") s.outs += 1;
  }
  s.score += points;
  s.lastPoints = points;

  if (s.mode === "arcade" && s.outs >= outLimit(s.mode)) s.finished = true;
  if (s.mode === "duel" && s.score >= SCORING.duelTarget) {
    s.finished = true;
    s.won = true;
  }
  return s;
}

/** One CPU at-bat in Duel, resolved on a ticker while you hit. */
export function cpuAtBat(state: ModeState, cpuSkill = 0.52): ModeState {
  const s = { ...state };
  if (s.finished || s.mode !== "duel") return s;
  const roll = Math.random();
  if (roll < cpuSkill * 0.55) {
    s.cpuStreak += 1;
    const dist = 380 + Math.random() * 110;
    s.cpuScore += Math.round(dist / 2) + SCORING.hrBonusBase * s.cpuStreak;
  } else if (roll < cpuSkill + 0.2) {
    s.cpuStreak = 0;
    s.cpuScore += Math.round(60 + Math.random() * 140);
  } else {
    s.cpuStreak = 0;
  }
  if (s.cpuScore >= SCORING.duelTarget) {
    s.finished = true;
    s.won = false;
  }
  return s;
}

export const MODE_INFO: Record<ModeId, { name: string; blurb: string; hint: string }> = {
  training: {
    name: "Training",
    blurb: "Gentle pitches, no outs. Learn the oval.",
    hint: "Training: no outs — oval on the ball, tap as it crosses.",
  },
  classic: {
    name: "Classic",
    blurb: "Only homers count — anything else is an out. 10 outs.",
    hint: "Classic: only homers count, anything else is an out.",
  },
  arcade: {
    name: "Arcade",
    blurb: "Every fair hit scores, no out. Combos, calls, cycle.",
    hint: "Arcade: fair hits score with no out — only whiff, foul or taken costs one.",
  },
  duel: {
    name: "Duel vs CPU",
    blurb: `Race the CPU to ${SCORING.duelTarget}. Fair hits score, no outs.`,
    hint: `Duel: first to ${SCORING.duelTarget}. Fair hits score — call your shot for +${SCORING.calledShotBonus}.`,
  },
};
