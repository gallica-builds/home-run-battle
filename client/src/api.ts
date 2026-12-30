// Typed RPC client. Types come straight from `server/src/actions.ts` — no
// codegen. `createActionClient` returns a proxy that POSTs `{action, args}`
// to `./actions` and returns the typed response.
//
// Standalone fallback (GitHub Pages build): when the actions endpoint is
// unreachable, the same four operations run against a localStorage-backed
// profile, mirroring the server rules in `server/src/actions.ts` exactly
// (starting Gold Balls, prices, awards, sponsor bonus). Inside the Muse
// space the endpoint answers, so the server profile is always used there.
// Mode is decided once, by the first getProfile probe; after that,
// legitimate server errors (e.g. not enough Gold Balls) are never masked
// by falling back.

import type { Actions } from "../../server/src/actions";
import { createActionClient } from "@hatch/space-sdk/client";
import {
  CAREER_OPPONENTS, DEFAULT_SLUGGER, duelDifficultyById,
  findItem, rankFor, sluggerStats,
} from "../../server/src/catalog";

const remote = createActionClient<typeof Actions>();

export type { ApiRequest, ApiResponse } from "@hatch/space-sdk/client";

type Profile = Awaited<ReturnType<typeof remote.getProfile>>;
type RecordArgs = Parameters<typeof remote.recordGame>[0];
type RecordResult = Awaited<ReturnType<typeof remote.recordGame>>;
type Stats = Profile["stats"];

const STORAGE_KEY = "home-run-battle-profile-v1";

interface LocalState {
  goldBalls: number;
  rankPoints: number;
  slugger: Record<string, string>;
  unlocks: string[];
  stats: Stats;
}

const emptyStats = (): Stats => ({
  games: 0, swings: 0, hits: 0, homeRuns: 0, longestFt: 0,
  duelWins: 0, duelLosses: 0, bestArcade: 0, bestClassic: 0,
  bestTimeAttack: 0, bestLongBall: 0, careerBeaten: 0, goldEarned: 0,
});

function loadLocal(): LocalState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<LocalState>;
      return {
        goldBalls: parsed.goldBalls ?? 250,
        rankPoints: parsed.rankPoints ?? 0,
        slugger: { ...DEFAULT_SLUGGER, ...(parsed.slugger ?? {}) },
        unlocks: parsed.unlocks ?? [],
        stats: { ...emptyStats(), ...(parsed.stats ?? {}) },
      };
    }
  } catch {
    // Corrupt/blocked storage: start fresh in memory.
  }
  return {
    goldBalls: 250,
    rankPoints: 0,
    slugger: { ...DEFAULT_SLUGGER },
    unlocks: [],
    stats: emptyStats(),
  };
}

function saveLocal(state: LocalState): Profile {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Storage full/blocked: profile lives for this session only.
  }
  const { power, contact } = sluggerStats(state.slugger);
  const rank = rankFor(state.rankPoints);
  return {
    goldBalls: state.goldBalls,
    rankPoints: state.rankPoints,
    rank: rank.name,
    nextRankAt: rank.nextAt,
    slugger: state.slugger,
    unlocks: state.unlocks,
    stats: state.stats,
    power,
    contact,
  };
}

const local = {
  async getProfile(): Promise<Profile> {
    return saveLocal(loadLocal());
  },

  async buyItem(args: { itemId: string }): Promise<Profile> {
    const item = findItem(args.itemId);
    if (!item) throw new Error("That item doesn't exist.");
    const state = loadLocal();
    const owned = item.price === 0 || state.unlocks.includes(item.id);
    if (!owned && state.goldBalls < item.price) {
      throw new Error(`Not enough Gold Balls — ${item.name} costs ${item.price}, you have ${state.goldBalls}. Play a mode to earn more.`);
    }
    if (!owned) {
      state.goldBalls -= item.price;
      state.unlocks = [...state.unlocks, item.id];
    }
    state.slugger = { ...state.slugger, [item.category]: item.id };
    return saveLocal(state);
  },

  async equipItem(args: { itemId: string }): Promise<Profile> {
    const item = findItem(args.itemId);
    if (!item) throw new Error("That item doesn't exist.");
    const state = loadLocal();
    if (item.price > 0 && !state.unlocks.includes(item.id)) {
      throw new Error("You don't own that yet — buy it with Gold Balls first.");
    }
    state.slugger = { ...state.slugger, [item.category]: item.id };
    return saveLocal(state);
  },

  async recordGame(args: RecordArgs): Promise<RecordResult> {
    const state = loadLocal();
    let gold = 0;
    let rank = 0;
    if (args.mode === "training") {
      gold = Math.min(30, args.homeRuns * 5);
    } else if (args.mode === "classic") {
      gold = args.score * 25 + args.homeRuns * 10;
      rank = args.score * 6;
    } else if (args.mode === "arcade") {
      gold = Math.round(args.score / 12) + args.homeRuns * 8;
      rank = Math.round(args.score / 60);
    } else if (args.mode === "timeattack") {
      gold = Math.round(args.score / 14) + args.homeRuns * 6;
      rank = Math.round(args.score / 70);
    } else if (args.mode === "longball") {
      gold = Math.round(args.score / 18) + args.homeRuns * 8;
      rank = Math.round(args.score / 90);
    } else if (args.mode === "career") {
      const stage = args.careerStage ?? -1;
      const opp = CAREER_OPPONENTS[stage];
      const unlocked = stage >= 0 && stage <= state.stats.careerBeaten;
      if (args.won && opp && unlocked) {
        const firstClear = stage === state.stats.careerBeaten;
        gold = Math.round((opp.reward + args.score / 30) * (firstClear ? 1.5 : 1));
        rank = 40 + stage * 18;
      } else {
        gold = 50 + Math.round(args.score / 50);
        rank = 10;
      }
    } else {
      const mult = duelDifficultyById(args.difficulty).rewardMult;
      gold = Math.round((args.won ? 220 + args.score / 25 : 40 + args.score / 40) * mult);
      rank = Math.round((args.won ? 60 : 12) * mult);
    }
    const sponsor = findItem(state.slugger.sponsor ?? "");
    if (sponsor && sponsor.price > 0 && args.mode !== "training") {
      gold += sponsor.power * 4 + sponsor.contact * 3;
    }
    gold = Math.max(0, Math.min(gold, 3000));
    rank = Math.max(0, Math.min(rank, 420));

    const s = state.stats;
    state.stats = {
      ...s,
      games: s.games + (args.mode === "training" ? 0 : 1),
      swings: s.swings + args.swings,
      hits: s.hits + args.hits,
      homeRuns: s.homeRuns + args.homeRuns,
      longestFt: Math.max(s.longestFt, Math.round(args.longestFt)),
      duelWins: s.duelWins + (args.mode === "duel" && args.won ? 1 : 0),
      duelLosses: s.duelLosses + (args.mode === "duel" && !args.won ? 1 : 0),
      bestArcade: args.mode === "arcade" ? Math.max(s.bestArcade, args.score) : s.bestArcade,
      bestClassic: args.mode === "classic" ? Math.max(s.bestClassic, args.score) : s.bestClassic,
      bestTimeAttack: args.mode === "timeattack" ? Math.max(s.bestTimeAttack, args.score) : s.bestTimeAttack,
      bestLongBall: args.mode === "longball" ? Math.max(s.bestLongBall, args.score) : s.bestLongBall,
      careerBeaten: args.mode === "career" && args.won
          && (args.careerStage ?? -1) === s.careerBeaten
        ? Math.min(CAREER_OPPONENTS.length, s.careerBeaten + 1)
        : s.careerBeaten,
      goldEarned: s.goldEarned + gold,
    };
    state.goldBalls += gold;
    state.rankPoints += rank;
    return { profile: saveLocal(state), goldAwarded: gold, rankAwarded: rank };
  },
};

let mode: "unknown" | "remote" | "local" = "unknown";
let probe: Promise<void> | null = null;

function ensureMode(): Promise<void> {
  if (mode !== "unknown") return Promise.resolve();
  probe ??= remote
    .getProfile({})
    .then(() => {
      mode = "remote";
    })
    .catch(() => {
      mode = "local";
    });
  return probe;
}

export const api = {
  async getProfile(args: Record<string, never>): Promise<Profile> {
    if (mode === "local") return local.getProfile();
    try {
      const profile = await remote.getProfile(args);
      mode = "remote";
      return profile;
    } catch {
      mode = "local";
      return local.getProfile();
    }
  },
  async buyItem(args: { itemId: string }): Promise<Profile> {
    await ensureMode();
    return mode === "local" ? local.buyItem(args) : remote.buyItem(args);
  },
  async equipItem(args: { itemId: string }): Promise<Profile> {
    await ensureMode();
    return mode === "local" ? local.equipItem(args) : remote.equipItem(args);
  },
  async recordGame(args: RecordArgs): Promise<RecordResult> {
    await ensureMode();
    return mode === "local" ? local.recordGame(args) : remote.recordGame(args);
  },
};
