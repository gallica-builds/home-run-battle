DROP TABLE entries;
--> statement-breakpoint
DROP TABLE entry_details;
--> statement-breakpoint
CREATE TABLE profile (
  id INTEGER PRIMARY KEY,
  gold_balls INTEGER NOT NULL DEFAULT 250,
  rank_points INTEGER NOT NULL DEFAULT 0,
  slugger TEXT NOT NULL DEFAULT '{}',
  unlocks TEXT NOT NULL DEFAULT '[]',
  stats TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL DEFAULT 0
);
