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

export function newModeState(mode: ModeId, effects: string[] = []): ModeState {
  return {
    mode, score: 0, outs: 0, streak: 0, homeRuns: 0, swings: 0, hits: 0,
    longestFt: 0, cpuScore: 0, cpuStreak: 0, shieldOuts: 0, cpuFrozen: 0,
    lastCycleCompleted: false, lastCalledShotHit: false,
    finished: false, won: false,
    lastPoints: 0, lastNote: "", calledShot: null, cycleMask: 0,
    effects, lastBonuses: [],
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

  if (s.mode === "training") {
    if (homer) { s.homeRuns += 1; s.streak += 1; s.hits += 1; }
    else if (hit) { s.hits += 1; s.streak = 0; }
    else s.streak = 0;
    s.lastNote = homer && call !== null && call === zone
      ? "Called it!"
      : result?.label ?? "Taken pitch";
    if (result && homer) {
      s.lastBonuses.push({ label: "HOME RUN", detail: `${result.distanceFt} ft`, points: 0 });
      if (result.hitsJumbotron) s.lastBonuses.push({ label: "BOARD HIT!", detail: "off the roof-edge board", points: 0 });
      if (result.hitsFloodlight) s.lastBonuses.push({ label: "💡 FLOODLIGHT!", detail: `+${SCORING.floodlightBonus} in Arcade/Duel`, points: 0 });
      if (result.hitsFoulPole) s.lastBonuses.push({ label: "OFF THE POLE!", detail: "fair ball", points: 0 });
      if (result.distanceFt >= SCORING.outOfParkFt) s.lastBonuses.push({ label: "OUT OF THE PARK!", detail: `${result.distanceFt} ft`, points: 0 });
      if (call !== null && call === zone) s.lastBonuses.push({ label: "CALLED SHOT!", detail: "you called it", points: 0 });
      if (result.pitchType === "doubleball") s.lastBonuses.push({ label: "🟣 DOUBLE BALL!", detail: "would pay double in Arcade", points: 0 });
      if (result.pitchType === "lifeball") s.lastBonuses.push({ label: "🟢 LIFE BALL!", detail: "would win an out back", points: 0 });
      if (result.pitchType === "fireball") s.lastBonuses.push({ label: "🔴 FIRE BALL!", detail: `+${SCORING.fireBonus} and CPU −${SCORING.fireBonus} in Duel`, points: 0 });
      if (result.pitchType === "bombball") s.lastBonuses.push({ label: "💣 BOMB BALL!", detail: `+${SCORING.bombBonus} in Arcade/Duel`, points: 0 });
      if (result.pitchType === "twisterball") s.lastBonuses.push({ label: "🌪️ TWISTER BALL!", detail: `tamed it — +${SCORING.twisterBonus} in Arcade/Duel`, points: 0 });
      if (result.pitchType === "freezeball") s.lastBonuses.push({ label: "🧊 FREEZE BALL!", detail: "would bank a shield / freeze the CPU", points: 0 });
      if (result.pitchType === "heavyball") s.lastBonuses.push({ label: "🪨 HEAVY BALL!", detail: `crushed it — +${SCORING.heavyBonus} in Arcade/Duel`, points: 0 });
      if (result.pitchType === "ghostball") s.lastBonuses.push({ label: "👻 GHOST BALL!", detail: `timed the vanish — +${SCORING.ghostBonus} in Arcade/Duel`, points: 0 });
      if (result.pitchType === "multiball") s.lastBonuses.push({ label: `🔱 MULTI ×${result.multiCount}!`, detail: result.multiCount > 1 ? `+${SCORING.multiPerExtra * (result.multiCount - 1)} in Arcade/Duel` : "barrel it cleaner for ×2/×3", points: 0 });
      if (result.pitchType === "magnetball") s.lastBonuses.push({ label: "🧲 MAGNET BALL!", detail: `+${SCORING.magnetBonus} in Arcade/Duel`, points: 0 });
      if (result.pitchType === "rocketball") s.lastBonuses.push({ label: "🚀 ROCKET BALL!", detail: `caught up to it — +${SCORING.rocketBonus} in Arcade/Duel`, points: 0 });
      if (result.pitchType === "moonball") s.lastBonuses.push({ label: "🌙 MOON BALL!", detail: `+${SCORING.moonBonus} in Arcade/Duel`, points: 0 });
      if (result.pitchType === "giantball") s.lastBonuses.push({ label: "🎈 GIANT BALL!", detail: `+${SCORING.giantBonus} in Arcade/Duel`, points: 0 });
      if (result.pitchType === "tinyball") s.lastBonuses.push({ label: "🔍 TINY BALL!", detail: `threaded it — +${SCORING.tinyBonus} in Arcade/Duel`, points: 0 });
      if (result.bullseye) s.lastBonuses.push({ label: "🎯 BULLSEYE!", detail: `dead centre — +${SCORING.bullseyeBonus} in Arcade/Duel`, points: 0 });
    } else if (result?.hitsWall) {
      s.lastBonuses.push({ label: "OFF THE WALL!", detail: `${result.distanceFt} ft`, points: 0 });
    }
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
      if (result) {
        s.lastBonuses.push({ label: result.kind === "monster" ? "MONSTER SHOT!" : "HOME RUN", detail: "HR +1", points: 0 });
        if (result.hitsJumbotron) s.lastBonuses.push({ label: "BOARD HIT!", detail: "counts as a homer", points: 0 });
        if (result.hitsFloodlight) s.lastBonuses.push({ label: "💡 FLOODLIGHT!", detail: "counts as a homer", points: 0 });
        if (result.hitsFoulPole) s.lastBonuses.push({ label: "OFF THE POLE!", detail: "counts as a homer", points: 0 });
        if (result.distanceFt >= SCORING.outOfParkFt) s.lastBonuses.push({ label: "OUT OF THE PARK!", detail: `${result.distanceFt} ft`, points: 0 });
        if (s.streak >= 2) s.lastBonuses.push({ label: `COMBO ×${s.streak}`, detail: "keep it rolling", points: 0 });
      }
    } else {
      if (!shieldEatsOut()) s.outs += 1;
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

  // Arcade & Duel share the points model. Every bonus is itemised in
  // lastBonuses so the popup stack can show exactly what paid out —
  // board, pole, out of the park, cycle, called shot, combo, wall and
  // gear-set effects are never silent.
  let points = 0;
  const fx = (id: string) => s.effects.includes(id);
  const add = (label: string, pts: number) => {
    points += pts;
    s.lastBonuses.push({ label, detail: `+${pts}`, points: pts });
  };
  if (result && hit) {
    s.hits += 1;
    points = Math.round(result.distanceFt / 2);
    s.lastBonuses.push({
      label: homer ? "HOME RUN" : "DISTANCE",
      detail: `${result.distanceFt} ft · +${points}`,
      points,
    });
    if (homer) {
      s.homeRuns += 1;
      s.streak += 1;
      let bonus = SCORING.hrBonusBase * s.streak;
      if (fx("flame") && s.streak >= 2) bonus += 50 * s.streak;
      add(s.streak >= 2 ? `🔥 COMBO ×${s.streak}` : "HR BONUS", bonus);
      if (fx("flame") && s.streak >= 2) {
        s.lastBonuses.push({ label: "🔥 Inferno set", detail: `combo +${50 * s.streak} extra`, points: 0 });
      }
      if (result.kind === "monster") add("MONSTER SHOT!", SCORING.monsterBonus);
      if (result.distanceFt >= SCORING.outOfParkFt) {
        add("OUT OF THE PARK!", SCORING.outOfParkBonus + (fx("carbon") ? 250 : 0));
        if (fx("carbon")) s.lastBonuses.push({ label: "🖤 Carbon set", detail: "+250 extra", points: 0 });
      }
      if (result.hitsJumbotron) {
        add(result.boardIndex === 0 ? "BOARD HIT!" : result.boardIndex === 1 ? "LEFT BOARD!" : "RIGHT BOARD!",
          (result.boardIndex === 0 ? SCORING.jumbotronBonus : SCORING.sideBoardBonus) + (fx("camo") ? 150 : 0));
        if (fx("camo")) s.lastBonuses.push({ label: "🌿 Camo set", detail: "+150 extra", points: 0 });
      }
      if (result.hitsFloodlight) {
        add("💡 OFF THE FLOODLIGHT!", SCORING.floodlightBonus + (fx("camo") ? 150 : 0));
        if (fx("camo")) s.lastBonuses.push({ label: "🌿 Camo set", detail: "+150 extra", points: 0 });
      }
      if (result.hitsFoulPole) {
        add("OFF THE POLE!", SCORING.foulPoleBonus + (fx("camo") ? 150 : 0));
        if (fx("camo")) s.lastBonuses.push({ label: "🌿 Camo set", detail: "+150 extra", points: 0 });
      }
      if (call !== null && call === zone) {
        add("CALLED SHOT!", SCORING.calledShotBonus * (fx("checker") ? 2 : 1));
        if (fx("checker")) s.lastBonuses.push({ label: "🏁 Checker set", detail: "called shot doubled", points: 0 });
      }
      if (s.cycleMask === 7) {
        add("CYCLE! ◀ ● ▶", SCORING.cycleBonus + (fx("neon") ? 500 : 0));
        if (fx("neon")) s.lastBonuses.push({ label: "⚡ Neon set", detail: "+500 extra", points: 0 });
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
        add("OFF THE WALL!", SCORING.wallBonus * (fx("stars") ? 2 : 1));
        if (fx("stars")) s.lastBonuses.push({ label: "⭐ All-Star set", detail: "wall bonus doubled", points: 0 });
        s.lastNote = "Off the wall · no out";
      } else {
        s.lastNote = "Fair hit — points banked, no out";
      }
    }
    if (homer && result.pitchType === "doubleball" && points > 0) {
      s.lastBonuses.push({ label: "🟣 DOUBLE BALL!", detail: `points doubled +${points}`, points });
      points *= 2;
    }
    if (homer && result.pitchType === "lifeball") {
      if (s.mode === "arcade" && s.outs > 0) {
        s.outs -= 1;
        s.lastBonuses.push({ label: "🟢 LIFE BALL!", detail: "out won back", points: 0 });
      } else {
        s.lastBonuses.push({ label: "🟢 LIFE BALL!", detail: "no out to win back", points: 0 });
      }
    }
    // Attack balls: in Duel they hurt the CPU directly, like the
    // original's sabotage items; in Arcade they pay bonus points.
    if (homer && result.pitchType === "fireball") {
      add("🔴 FIRE BALL!", SCORING.fireBonus);
      if (s.mode === "duel" && s.cpuScore > 0) {
        const burned = Math.min(s.cpuScore, SCORING.fireBonus);
        s.cpuScore -= burned;
        s.cpuStreak = 0;
        s.lastBonuses.push({ label: "🔥 CPU SCORCHED", detail: `CPU −${burned}, streak wiped`, points: 0 });
      }
    }
    if (homer && result.pitchType === "bombball") {
      add("💣 BOMB BALL!", SCORING.bombBonus);
      if (s.mode === "duel") {
        const blown = Math.min(s.cpuScore, SCORING.bombCpuPenalty);
        s.cpuScore -= blown;
        s.cpuStreak = 0;
        s.lastBonuses.push({ label: "💥 CPU ROCKED", detail: `CPU −${blown}, streak wiped`, points: 0 });
      }
    }
    if (homer && result.pitchType === "twisterball") {
      add("🌪️ TWISTER TAMED!", SCORING.twisterBonus);
    }
    // Defend ball: freeze banks a shield in Arcade (next out eaten),
    // or freezes the CPU's ticker in Duel.
    if (homer && result.pitchType === "freezeball") {
      if (s.mode === "duel") {
        s.cpuFrozen += SCORING.freezeCpuAtBats;
        s.lastBonuses.push({ label: "🧊 CPU FROZEN!", detail: `CPU sits out ${SCORING.freezeCpuAtBats} at-bats`, points: 0 });
      } else {
        s.shieldOuts = Math.min(2, s.shieldOuts + 1);
        s.lastBonuses.push({ label: "🧊 SHIELD BANKED", detail: "next whiff/foul/taken costs no out", points: 0 });
      }
    }
    // Special balls, round two.
    if (homer && result.pitchType === "heavyball") {
      add("🪨 HEAVY BALL!", SCORING.heavyBonus);
      if (s.mode === "duel" && s.cpuScore > 0) {
        const shocked = Math.min(s.cpuScore, SCORING.heavyCpuPenalty);
        s.cpuScore -= shocked;
        s.lastBonuses.push({ label: "💥 CPU SHOCKWAVE", detail: `CPU −${shocked}`, points: 0 });
      }
    }
    if (homer && result.pitchType === "ghostball") add("👻 GHOST BALL!", SCORING.ghostBonus);
    if (homer && result.pitchType === "multiball" && result.multiCount > 1) {
      add(`🔱 MULTI ×${result.multiCount}!`, SCORING.multiPerExtra * (result.multiCount - 1));
      if (s.mode === "duel" && s.cpuScore > 0) {
        const extra = Math.min(s.cpuScore, 50 * (result.multiCount - 1));
        s.cpuScore -= extra;
        s.lastBonuses.push({ label: "🔱 EXTRA BALLS", detail: `CPU −${extra}`, points: 0 });
      }
    }
    if (homer && result.pitchType === "magnetball") add("🧲 MAGNET BALL!", SCORING.magnetBonus);
    if (homer && result.pitchType === "rocketball") {
      add("🚀 ROCKET BALL!", SCORING.rocketBonus);
      if (s.mode === "duel" && s.cpuStreak > 0) {
        s.cpuStreak = 0;
        s.lastBonuses.push({ label: "🚀 CPU STREAK WIPED", detail: "too fast for them", points: 0 });
      }
    }
    if (homer && result.pitchType === "moonball") add("🌙 MOON BALL!", SCORING.moonBonus);
    if (homer && result.pitchType === "giantball") add("🎈 GIANT BALL!", SCORING.giantBonus);
    if (homer && result.pitchType === "tinyball") add("🔍 TINY BALL!", SCORING.tinyBonus);
    if (result.bullseye) {
      add("🎯 BULLSEYE!", homer ? SCORING.bullseyeBonus : Math.round(SCORING.bullseyeBonus / 2));
    }
    if (fx("gold") && points > 0) {
      const extra = Math.round(points * 0.1);
      points += extra;
      s.lastBonuses.push({ label: "👑 Midas set", detail: `+${extra} (10%)`, points: extra });
    }
    s.lastNote = s.lastBonuses.map((b) => `${b.label} ${b.detail}`).join(" · ");
  } else {
    s.streak = 0;
    if (s.mode === "arcade" && !shieldEatsOut()) s.outs += 1;
    if (s.lastBonuses.length > 0) {
      s.lastNote = s.lastBonuses.map((b) => `${b.label} ${b.detail}`).join(" · ");
    }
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
  // Freeze-ball defence: the CPU's ticker is iced for this at-bat.
  if (s.cpuFrozen > 0) {
    s.cpuFrozen -= 1;
    return s;
  }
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
    blurb: "Gentle pitches · no outs",
    hint: "Training: no outs — oval on the ball, tap as it crosses.",
  },
  classic: {
    name: "Classic",
    blurb: "Homers only · 10 outs",
    hint: "Classic: only homers count, anything else is an out.",
  },
  arcade: {
    name: "Arcade",
    blurb: "Every hit scores · combos",
    hint: "Arcade: fair hits score with no out — only whiff, foul or taken costs one.",
  },
  duel: {
    name: "Duel vs CPU",
    blurb: `Race the CPU to ${SCORING.duelTarget}`,
    hint: `Duel: first to ${SCORING.duelTarget}. Fair hits score — call your shot for +${SCORING.calledShotBonus}.`,
  },
};
