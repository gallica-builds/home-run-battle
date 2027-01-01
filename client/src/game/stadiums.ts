// Stadium definitions — pure data, no renderer imports.
// Each park has real geometry (wall profile, wall height, foul-pole
// distance, Jumbotron placement) that the physics simulates against, so
// board/pole/monster difficulty genuinely differs per stadium, plus a
// palette the renderer dresses the shell with. Unlock prices live in the
// server catalog (category "stadium"); ids must match there.

export interface StadiumConfig {
  id: string;
  name: string;
  blurb: string;
  /** Outfield wall radius (m) in dead centre. */
  wallCentreM: number;
  /** Outfield wall radius (m) at the foul poles (45°). */
  wallPoleM: number;
  wallHeightM: number;
  /** Centre board: spray angle + size. Its position is derived from
   *  the grandstand geometry below (mounted behind the top row, on
   *  the roof edge) so it never blocks the crowd's view. */
  board: { angleDeg: number; w: number; h: number; depth: number };
  palette: {
    /** The park's whole scene identity — sky, horizon dressing,
     *  flags and glow — not just a palette swap. */
    vibe: "dusk-city" | "harbor-day" | "neon-dome" | "mesa-desert" | "palm-cove" | "aurora-night";
    skyTop: string; skyMid: string; skyLow: string;
    grass: string; grassDark: string;
    wall: string; wallTrim: string;
    stands: string; standsAlt: string; fascia: string;
    hemiIntensity: number; keyIntensity: number; keyColor: string;
    dome: boolean; skyline: boolean; trees: boolean;
  };
}

export const STADIUMS: StadiumConfig[] = [
  {
    id: "stadium-slugger",
    name: "Slugger Park",
    blurb: "Dusk downtown · 330 down the lines, 376 alleys, 405 centre",
    wallCentreM: 123.4,
    wallPoleM: 100.6,
    wallHeightM: 4.2,
    board: { angleDeg: 0, w: 30, h: 13, depth: 2 },
    palette: {
      vibe: "dusk-city",
      skyTop: "#4668c8", skyMid: "#f79d7a", skyLow: "#ffdca8",
      grass: "#43b34f", grassDark: "#2e8f3e",
      wall: "#14532d", wallTrim: "#e8c832",
      stands: "#4d6aa8", standsAlt: "#3f5a94", fascia: "#173a75",
      hemiIntensity: 1.05, keyIntensity: 2.75, keyColor: "#ffd9a0",
      dome: false, skyline: true, trees: false,
    },
  },
  {
    id: "stadium-harbor",
    name: "Harbor Day Park",
    blurb: "Sunny short porch · 315 lines, 357 alleys, 385 centre, low wall",
    wallCentreM: 117.3,
    wallPoleM: 96.0,
    wallHeightM: 3.2,
    board: { angleDeg: -11, w: 26, h: 11, depth: 2 },
    palette: {
      vibe: "harbor-day",
      skyTop: "#1f8fe0", skyMid: "#8fd8ff", skyLow: "#fff3c4",
      grass: "#3cb54f", grassDark: "#2f9a44",
      wall: "#0f5e6b", wallTrim: "#f8fafc",
      stands: "#7d94b8", standsAlt: "#6883ab", fascia: "#14406b",
      hemiIntensity: 1.3, keyIntensity: 3.0, keyColor: "#ffedb8",
      dome: false, skyline: false, trees: false,
    },
  },
  {
    id: "stadium-neon",
    name: "Neon Dome",
    blurb: "Night dome · 340 lines, 386 alleys, 415 centre, high wall",
    wallCentreM: 126.5,
    wallPoleM: 103.6,
    wallHeightM: 4.6,
    board: { angleDeg: 0, w: 34, h: 14, depth: 2 },
    palette: {
      vibe: "neon-dome",
      skyTop: "#0a1230", skyMid: "#1d3468", skyLow: "#7b3fa0",
      grass: "#2b8a4a", grassDark: "#22703c",
      wall: "#1b2a52", wallTrim: "#22d3ee",
      stands: "#232f52", standsAlt: "#1a2442", fascia: "#0b1226",
      hemiIntensity: 0.72, keyIntensity: 2.2, keyColor: "#cfe4ff",
      dome: true, skyline: false, trees: false,
    },
  },
  {
    id: "stadium-mesa",
    name: "Mesa Sunset Park",
    blurb: "Desert dusk · 345 lines, 392 alleys, 422 centre, tall wall",
    wallCentreM: 128.6,
    wallPoleM: 105.2,
    wallHeightM: 5.4,
    board: { angleDeg: 7, w: 30, h: 12, depth: 2 },
    palette: {
      vibe: "mesa-desert",
      skyTop: "#4a2a7a", skyMid: "#e06a7a", skyLow: "#ffc46b",
      grass: "#4a9a44", grassDark: "#3c8438",
      wall: "#7c3f21", wallTrim: "#ffd23e",
      stands: "#8a5a44", standsAlt: "#74482f", fascia: "#4a2417",
      hemiIntensity: 0.9, keyIntensity: 2.7, keyColor: "#ffb36b",
      dome: false, skyline: false, trees: false,
    },
  },
  {
    id: "stadium-palm",
    name: "Palm Cove",
    blurb: "Tropical short porch · 308 lines, 348 alleys, 378 centre",
    wallCentreM: 115.2,
    wallPoleM: 93.9,
    wallHeightM: 2.8,
    board: { angleDeg: 11, w: 25, h: 10.5, depth: 2 },
    palette: {
      vibe: "palm-cove",
      skyTop: "#0e9bb5", skyMid: "#6fe3d8", skyLow: "#fff0b3",
      grass: "#35b95e", grassDark: "#2a9a4e",
      wall: "#0b5563", wallTrim: "#ffd23e",
      stands: "#d9c9a3", standsAlt: "#c2ad7f", fascia: "#0b3d4a",
      hemiIntensity: 1.3, keyIntensity: 3.1, keyColor: "#fff7dc",
      dome: false, skyline: false, trees: true,
    },
  },
  {
    id: "stadium-aurora",
    name: "Aurora Field",
    blurb: "Northern lights over snow peaks · 335 lines, 382 alleys, 410 centre",
    wallCentreM: 125.0,
    wallPoleM: 102.1,
    wallHeightM: 4.0,
    board: { angleDeg: 0, w: 32, h: 13, depth: 2 },
    palette: {
      vibe: "aurora-night",
      skyTop: "#030b24", skyMid: "#0a2a52", skyLow: "#0d3a4a",
      grass: "#27855a", grassDark: "#1f704a",
      wall: "#0d2f3f", wallTrim: "#2ee6a8",
      stands: "#1d3a52", standsAlt: "#152c40", fascia: "#071c2b",
      hemiIntensity: 0.72, keyIntensity: 2.2, keyColor: "#d9fff2",
      dome: false, skyline: false, trees: false,
    },
  },
];

export const DEFAULT_STADIUM: StadiumConfig = STADIUMS[0] as StadiumConfig;

/* Grandstand geometry — ONE definition shared by physics and the
 * renderer. The stands follow the outfield wall curve (front row a
 * few metres behind the wall at every angle), four steep tiers, roof
 * rim over the top row. Bonus boards and floodlight heads mount
 * BEHIND the top row on that roof edge — never in front of the crowd
 * blocking their view — so reaching them means carrying the ball
 * well beyond the boundary, deep into/over the seats. */
export const GRANDSTAND = {
  /** Front row offset behind the wall (m), at every spray angle. */
  frontOffsetM: 5,
  tiers: 4,
  tierDepthM: 4.2,
  tierRiseM: 2.6,
  /** First tier base height (m). */
  baseYM: 3.4,
  /** Deck height above a tier's base at its front / back edge.
   *  Scale audit (vs batter 1.70 m crouched / seated fan ~1.05 m):
   *  the old 2.6->3.4 deck rose only ~16 cm per row, so every head
   *  sat buried behind the torso in front and the crowd read as
   *  sparse dots on a flat blue slope. 2.6->4.6 gives ~40 cm of
   *  rise per 0.85 m row — a steep bowl where each row of heads
   *  clears the row in front, like a real grandstand. Roof height
   *  stays ~16.6 m so boards/floodlights keep their difficulty. */
  deckFrontM: 2.6,
  deckBackM: 4.6,
} as const;

/** Roof-rim height (m): just over the top row's heads. */
export const ROOF_Y_M =
  GRANDSTAND.baseYM + (GRANDSTAND.tiers - 1) * GRANDSTAND.tierRiseM +
  GRANDSTAND.deckBackM + 0.8; // 16.6

/** Radius (m) of the grandstand front row at a spray angle. */
export function grandstandFrontR(deg: number, cfg: StadiumConfig): number {
  return wallRadiusAt(deg, cfg) + GRANDSTAND.frontOffsetM;
}

/** Radius (m) of the back of the top row (the roof edge) at an angle. */
export function grandstandTopR(deg: number, cfg: StadiumConfig): number {
  return grandstandFrontR(deg, cfg) + GRANDSTAND.tiers * GRANDSTAND.tierDepthM;
}

/** Seat-deck height (m) at a radius/angle, or null outside the stands
 *  footprint. Physics lands balls in the seats against this surface,
 *  so a deep drive dies where it visually lands — and a ball still
 *  above the deck can travel on to the boards/floodlights behind. */
export function deckHeightAt(radialM: number, deg: number, cfg: StadiumConfig): number | null {
  const front = grandstandFrontR(deg, cfg);
  const rel = radialM - front;
  if (rel < 0 || rel > GRANDSTAND.tiers * GRANDSTAND.tierDepthM) return null;
  const tier = Math.min(GRANDSTAND.tiers - 1, Math.floor(rel / GRANDSTAND.tierDepthM));
  const frac = (rel - tier * GRANDSTAND.tierDepthM) / GRANDSTAND.tierDepthM;
  return GRANDSTAND.baseYM + tier * GRANDSTAND.tierRiseM +
    GRANDSTAND.deckFrontM + frac * (GRANDSTAND.deckBackM - GRANDSTAND.deckFrontM);
}

export interface BonusBoard {
  /** 0 centre Jumbotron, 1 left-field board, 2 right-field board. */
  index: 0 | 1 | 2;
  label: string;
  angleDeg: number;
  /** Angular half-span: the board is a curved arc segment hugging
   *  the grandstand roof edge, not a flat slab — a flat side board's
   *  inner end sat in front of the roof and its outer end metres
   *  behind it ("misaligned to the stadium edges"). Renderer and
   *  physics both use this arc, so the face follows the stands. */
  halfSpanDeg: number;
  yBot: number; yTop: number;
  x: number; y: number; z: number; w: number; h: number; depth: number;
}

/** Three hittable boards in every park: the centre Jumbotron plus a
 *  board over each alley. All three sit on the roof edge behind the
 *  top row (bottom edge at the roof rim), at the grandstand's back
 *  radius for their angle — the alleys' stands curve in with the
 *  wall, so side boards are a touch closer than centre. Physics and
 *  the renderer both read this one list: what you see is what scores. */
export function bonusBoards(cfg: StadiumConfig): BonusBoard[] {
  const at = (
    index: 0 | 1 | 2, label: string, deg: number,
    w: number, h: number, depth: number,
  ): BonusBoard => {
    const rad = (deg * Math.PI) / 180;
    const r = grandstandTopR(deg, cfg) + 1.2;
    const y = ROOF_Y_M + h / 2 - 1.1;
    return {
      index, label, angleDeg: deg,
      halfSpanDeg: (Math.atan((w / 2) / r) * 180) / Math.PI,
      yBot: y - h / 2, yTop: y + h / 2,
      x: Math.sin(rad) * r,
      y,
      z: Math.cos(rad) * r,
      w, h, depth,
    };
  };
  return [
    at(0, "JUMBOTRON", cfg.board.angleDeg, cfg.board.w, cfg.board.h, cfg.board.depth),
    at(1, "LEFT BOARD", -28, 24, 11.5, 2),
    at(2, "RIGHT BOARD", 28, 24, 11.5, 2),
  ];
}

export interface Floodlight {
  index: number;
  angleDeg: number;
  /** Lamp-head box centre + size, logic metres. */
  x: number; y: number; z: number; w: number; h: number; depth: number;
}

/** Four floodlight towers per park, behind the grandstand roof edge
 *  between/around the boards. The lamp head is a real physics target:
 *  smack it and it pays a jackpot bonus (see tuning). */
export const FLOODLIGHT_ANGLES = [-38, -14, 14, 38] as const;
export function floodlights(cfg: StadiumConfig): Floodlight[] {
  return FLOODLIGHT_ANGLES.map((deg, index) => {
    const rad = (deg * Math.PI) / 180;
    const r = grandstandTopR(deg, cfg) + 4;
    return {
      index, angleDeg: deg,
      x: Math.sin(rad) * r,
      y: ROOF_Y_M + 5.2,
      z: Math.cos(rad) * r,
      w: 10, h: 3.8, depth: 1.4,
    };
  });
}

export function stadiumById(id: string | undefined): StadiumConfig {
  return STADIUMS.find((s) => s.id === id) ?? DEFAULT_STADIUM;
}

/** Wall radius (m) at a spray angle: deep centre, short poles, one
 *  continuous curve between them. The painted distance markers sit at
 *  -45/-22.5/0/+22.5/+45 degrees and read exactly this radius in feet,
 *  so the numbers on the wall are the park's real dimensions (Slugger
 *  Park: 330 lines, 376 alleys, 405 centre) — never decoration. */
export const MARKER_ANGLES = [-45, -22.5, 0, 22.5, 45] as const;
export const markerFeet = (deg: number, stadium: StadiumConfig): number =>
  Math.round(wallRadiusAt(deg, stadium) * 3.281);
export function wallRadiusAt(sprayDeg: number, stadium: StadiumConfig = DEFAULT_STADIUM): number {
  const t = Math.min(1, Math.abs(sprayDeg) / 45);
  return stadium.wallCentreM - (stadium.wallCentreM - stadium.wallPoleM) * Math.pow(t, 1.35);
}

/** Foul-pole position in logic metres (on the 45° lines). */
export function foulPolePos(stadium: StadiumConfig, side: -1 | 1): { x: number; z: number } {
  const d = stadium.wallPoleM / Math.SQRT2;
  return { x: side * d, z: d };
}

export const FOUL_POLE_HEIGHT_M = 18;
