import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// Single-player profile: slugger look, Gold Balls, unlocks, lifetime stats.
// slugger/unlocks/stats are JSON documents validated in actions.ts.
export const profile = sqliteTable("profile", {
  id: integer("id").primaryKey(),
  goldBalls: integer("gold_balls").notNull().default(250),
  rankPoints: integer("rank_points").notNull().default(0),
  slugger: text("slugger").notNull().default("{}"),
  unlocks: text("unlocks").notNull().default("[]"),
  stats: text("stats").notNull().default("{}"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
