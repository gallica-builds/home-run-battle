import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { eq } from "drizzle-orm";
import * as schema from "./schema";
import { DEFAULT_SLUGGER, findItem, rankFor, sluggerStats } from "./catalog";

const sluggerSchema = z.record(z.string(), z.string());
const statsSchema = z.object({
  games: z.number().int().min(0).default(0),
  swings: z.number().int().min(0).default(0),
  hits: z.number().int().min(0).default(0),
  homeRuns: z.number().int().min(0).default(0),
  longestFt: z.number().min(0).default(0),
  duelWins: z.number().int().min(0).default(0),
  duelLosses: z.number().int().min(0).default(0),
  bestArcade: z.number().int().min(0).default(0),
  bestClassic: z.number().int().min(0).default(0),
  goldEarned: z.number().int().min(0).default(0),
});
type Stats = z.infer<typeof statsSchema>;

const profileResponse = z.object({
  goldBalls: z.number(),
  rankPoints: z.number(),
  rank: z.string(),
  nextRankAt: z.number().nullable(),
  slugger: sluggerSchema,
  unlocks: z.array(z.string()),
  stats: statsSchema,
  power: z.number(),
  contact: z.number(),
});
type ProfileOut = z.infer<typeof profileResponse>;

function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

async function loadProfile(ctx: Ctx): Promise<ProfileOut & { raw: typeof schema.profile.$inferSelect }> {
  const db = ctx.db<typeof schema>();
  let [row] = await db.select().from(schema.profile).where(eq(schema.profile.id, 1));
  if (!row) {
    const [inserted] = await db
      .insert(schema.profile)
      .values({
        id: 1,
        goldBalls: 250,
        rankPoints: 0,
        slugger: JSON.stringify(DEFAULT_SLUGGER),
        unlocks: "[]",
        stats: JSON.stringify(statsSchema.parse({})),
      })
      .returning();
    if (!inserted) throw new Error("Could not create your slugger profile.");
    row = inserted;
  }
  const slugger = { ...DEFAULT_SLUGGER, ...parseJson<Record<string, string>>(row.slugger, {}) };
  const stats = statsSchema.parse({ ...statsSchema.parse({}), ...parseJson<Partial<Stats>>(row.stats, {}) });
  const { power, contact } = sluggerStats(slugger);
  const rank = rankFor(row.rankPoints);
  return {
    raw: row,
    goldBalls: row.goldBalls,
    rankPoints: row.rankPoints,
    rank: rank.name,
    nextRankAt: rank.nextAt,
    slugger,
    unlocks: parseJson<string[]>(row.unlocks, []),
    stats,
    power,
    contact,
  };
}

async function save(ctx: Ctx, patch: Partial<typeof schema.profile.$inferInsert>): Promise<ProfileOut> {
  const db = ctx.db<typeof schema>();
  await loadProfile(ctx); // ensure the row exists
  await db
    .update(schema.profile)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(schema.profile.id, 1));
  ctx.invalidateQueries();
  const { raw: _raw, ...out } = await loadProfile(ctx);
  return out;
}

export const Actions = {
  getProfile: defineAction({
    description: "Loads the slugger profile: Gold Balls, rank, equipped look, unlocks, lifetime stats and Power/Contact.",
    request: z.object({}),
    response: profileResponse,
    async handler(ctx): Promise<ProfileOut> {
      const { raw: _raw, ...out } = await loadProfile(ctx);
      return out;
    },
  }),

  buyItem: defineAction({
    description: "Buys a customization item with Gold Balls earned by playing (no real-money purchases exist) and equips it.",
    request: z.object({ itemId: z.string().min(1).max(64) }),
    response: profileResponse,
    async handler(ctx, args): Promise<ProfileOut> {
      const item = findItem(args.itemId);
      if (!item) throw new Error("That item doesn't exist.");
      const profile = await loadProfile(ctx);
      const owned = item.price === 0 || profile.unlocks.includes(item.id);
      if (!owned && profile.goldBalls < item.price) {
        throw new Error(`Not enough Gold Balls — ${item.name} costs ${item.price}, you have ${profile.goldBalls}. Play a mode to earn more.`);
      }
      const unlocks = owned ? profile.unlocks : [...profile.unlocks, item.id];
      return save(ctx, {
        goldBalls: owned ? profile.goldBalls : profile.goldBalls - item.price,
        unlocks: JSON.stringify(unlocks),
        slugger: JSON.stringify({ ...profile.slugger, [item.category]: item.id }),
      });
    },
  }),

  equipItem: defineAction({
    description: "Equips an already-owned (or free) customization item on the slugger.",
    request: z.object({ itemId: z.string().min(1).max(64) }),
    response: profileResponse,
    async handler(ctx, args): Promise<ProfileOut> {
      const item = findItem(args.itemId);
      if (!item) throw new Error("That item doesn't exist.");
      const profile = await loadProfile(ctx);
      if (item.price > 0 && !profile.unlocks.includes(item.id)) {
        throw new Error("You don't own that yet — buy it with Gold Balls first.");
      }
      return save(ctx, {
        slugger: JSON.stringify({ ...profile.slugger, [item.category]: item.id }),
      });
    },
  }),

  recordGame: defineAction({
    description: "Records a finished game, awards Gold Balls and rank points, and updates lifetime stats.",
    request: z.object({
      mode: z.enum(["training", "classic", "arcade", "duel"]),
      score: z.number().int().min(0).max(100000),
      homeRuns: z.number().int().min(0).max(200),
      swings: z.number().int().min(0).max(500),
      hits: z.number().int().min(0).max(500),
      longestFt: z.number().min(0).max(900),
      won: z.boolean().default(false),
    }),
    response: z.object({
      profile: profileResponse,
      goldAwarded: z.number(),
      rankAwarded: z.number(),
    }),
    async handler(ctx, args) {
      const profile = await loadProfile(ctx);
      // Gold Balls come only from playing. Training pays a token amount so
      // it can't be farmed; Duel wins pay the classic prize.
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
      } else {
        gold = args.won ? 220 + Math.round(args.score / 25) : 40 + Math.round(args.score / 40);
        rank = args.won ? 60 : 12;
      }
      // Sponsor deal pays a per-game appearance bonus in Gold Balls.
      const sponsor = findItem(profile.slugger.sponsor ?? "");
      if (sponsor && sponsor.price > 0 && args.mode !== "training") {
        gold += sponsor.power * 4 + sponsor.contact * 3;
      }
      gold = Math.max(0, Math.min(gold, 1500));
      rank = Math.max(0, Math.min(rank, 300));

      const s = profile.stats;
      const stats: Stats = {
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
        goldEarned: s.goldEarned + gold,
      };
      const updated = await save(ctx, {
        goldBalls: profile.goldBalls + gold,
        rankPoints: profile.rankPoints + rank,
        stats: JSON.stringify(stats),
      });
      return { profile: updated, goldAwarded: gold, rankAwarded: rank };
    },
  }),
} satisfies ActionsModule;
