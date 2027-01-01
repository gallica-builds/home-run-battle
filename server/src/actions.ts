import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { eq } from "drizzle-orm";
import * as schema from "./schema";
import { CAREER_OPPONENTS, DEFAULT_SLUGGER, duelDifficultyById, findItem, rankFor, sluggerStats } from "./catalog";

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
  bestTimeAttack: z.number().int().min(0).default(0),
  bestLongBall: z.number().int().min(0).default(0),
  /** Career ladder: how many opponents beaten (next stage index). */
  careerBeaten: z.number().int().min(0).max(64).default(0),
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
      const slugger = { ...profile.slugger, [item.category]: item.id };
      if (item.category === "jersey") delete slugger.customJersey;
      if (item.category === "pants") delete slugger.customPants;
      return save(ctx, {
        goldBalls: owned ? profile.goldBalls : profile.goldBalls - item.price,
        unlocks: JSON.stringify(unlocks),
        slugger: JSON.stringify(slugger),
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
      const slugger = { ...profile.slugger, [item.category]: item.id };
      if (item.category === "jersey") delete slugger.customJersey;
      if (item.category === "pants") delete slugger.customPants;
      return save(ctx, {
        slugger: JSON.stringify(slugger),
      });
    },
  }),

  saveCustomDesign: defineAction({
    description: "Saves (or clears, with design null) the player's own painted jersey or pants design from the costume editor; it wraps onto the garment over the equipped item's stats.",
    request: z.object({
      slot: z.enum(["jersey", "pants"]),
      design: z.string().max(120000).nullable(),
    }),
    response: profileResponse,
    async handler(ctx, args): Promise<ProfileOut> {
      const profile = await loadProfile(ctx);
      const slugger = { ...profile.slugger };
      const key = args.slot === "jersey" ? "customJersey" : "customPants";
      if (args.design === null) {
        delete slugger[key];
      } else {
        // Validate the painted cutout before it is stored: known
        // shape, hex colours, bounded strokes/stamps/points.
        let parsed: unknown;
        try { parsed = JSON.parse(args.design); } catch {
          throw new Error("That design could not be read.");
        }
        const d = parsed as Record<string, unknown>;
        const hex = (v: unknown) => typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v);
        const materials = ["ribbed", "mesh", "satin", "weave", "quilted"];
        if (!d || d.v !== 1 || !hex(d.base) || !hex(d.accent) ||
            !materials.includes(d.material as string) ||
            !Array.isArray(d.strokes) || d.strokes.length > 240 ||
            !Array.isArray(d.stamps) || d.stamps.length > 40) {
          throw new Error("That design could not be read.");
        }
        for (const stroke of d.strokes as Record<string, unknown>[]) {
          if (!stroke || !hex(stroke.color) || !Array.isArray(stroke.points) ||
              stroke.points.length > 400) {
            throw new Error("That design could not be read.");
          }
        }
        slugger[key] = args.design;
      }
      return save(ctx, { slugger: JSON.stringify(slugger) });
    },
  }),

  recordGame: defineAction({
    description: "Records a finished game, awards Gold Balls and rank points, and updates lifetime stats.",
    request: z.object({
      mode: z.enum(["training", "classic", "arcade", "duel", "career", "timeattack", "longball"]),
      difficulty: z.enum(["rookie", "pro", "allstar", "legend"]).optional(),
      careerStage: z.number().int().min(0).max(63).optional(),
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
      // Gold Balls come only from playing. Score now means the
      // same unified points in every mode, so rewards derive from
      // that one economy; mode objectives only add win/difficulty
      // modifiers. Training stays token-capped against farming.
      let gold = 0;
      let rank = 0;
      if (args.mode === "training") {
        gold = Math.min(30, args.homeRuns * 5);
      } else if (args.mode === "career") {
        const stage = args.careerStage ?? -1;
        const opp = CAREER_OPPONENTS[stage];
        const unlocked = stage >= 0 && stage <= profile.stats.careerBeaten;
        if (args.won && opp && unlocked) {
          const firstClear = stage === profile.stats.careerBeaten;
          gold = Math.round((opp.reward + args.score / 8) * (firstClear ? 1.5 : 1));
          rank = 40 + stage * 18 + Math.round(args.score / 60);
        } else {
          gold = 50 + Math.round(args.score / 12);
          rank = 10 + Math.round(args.score / 100);
        }
      } else if (args.mode === "duel") {
        const mult = duelDifficultyById(args.difficulty).rewardMult;
        gold = Math.round(((args.won ? 180 : 35) + args.score / 7) * mult);
        rank = Math.round(((args.won ? 55 : 10) + args.score / 45) * mult);
      } else {
        gold = Math.round(args.score / 6) + args.homeRuns * 8;
        rank = Math.round(args.score / 35);
      }
      // Sponsor deal pays a per-game appearance bonus in Gold Balls.
      const sponsor = findItem(profile.slugger.sponsor ?? "");
      if (sponsor && sponsor.price > 0 && args.mode !== "training") {
        gold += sponsor.power * 4 + sponsor.contact * 3;
      }
      gold = Math.max(0, Math.min(gold, 3000));
      rank = Math.max(0, Math.min(rank, 420));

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
        bestTimeAttack: args.mode === "timeattack" ? Math.max(s.bestTimeAttack, args.score) : s.bestTimeAttack,
        bestLongBall: args.mode === "longball" ? Math.max(s.bestLongBall, args.score) : s.bestLongBall,
        careerBeaten: args.mode === "career" && args.won &&
            (args.careerStage ?? -1) === s.careerBeaten
          ? Math.min(CAREER_OPPONENTS.length, s.careerBeaten + 1)
          : s.careerBeaten,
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
