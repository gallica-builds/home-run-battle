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
  /** Jumbotron box in logic metres (home plate origin, +z to centre). */
  board: { x: number; y: number; z: number; w: number; h: number; depth: number };
  palette: {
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
    board: { x: 0, y: 17, z: 134, w: 30, h: 13, depth: 2 },
    palette: {
      skyTop: "#2456a0", skyMid: "#6fa3d4", skyLow: "#f2cd97",
      grass: "#2f8340", grassDark: "#276e35",
      wall: "#14532d", wallTrim: "#e8c832",
      stands: "#39538a", standsAlt: "#2c4472", fascia: "#10294f",
      hemiIntensity: 0.95, keyIntensity: 2.6, keyColor: "#ffe3b3",
      dome: false, skyline: true, trees: true,
    },
  },
  {
    id: "stadium-harbor",
    name: "Harbor Day Park",
    blurb: "Sunny short porch · 315 lines, 357 alleys, 385 centre, low wall",
    wallCentreM: 117.3,
    wallPoleM: 96.0,
    wallHeightM: 3.2,
    board: { x: -24, y: 14.5, z: 120, w: 26, h: 11, depth: 2 },
    palette: {
      skyTop: "#2f7fd0", skyMid: "#8ec9ee", skyLow: "#eaf6ff",
      grass: "#37984c", grassDark: "#2c7d3e",
      wall: "#0f5e6b", wallTrim: "#f8fafc",
      stands: "#7d94b8", standsAlt: "#6883ab", fascia: "#14406b",
      hemiIntensity: 1.25, keyIntensity: 3.0, keyColor: "#fff4dc",
      dome: false, skyline: false, trees: true,
    },
  },
  {
    id: "stadium-neon",
    name: "Neon Dome",
    blurb: "Night dome · 340 lines, 386 alleys, 415 centre, high wall",
    wallCentreM: 126.5,
    wallPoleM: 103.6,
    wallHeightM: 4.6,
    board: { x: 0, y: 21, z: 140, w: 34, h: 14, depth: 2 },
    palette: {
      skyTop: "#070d24", skyMid: "#16264d", skyLow: "#3b2a63",
      grass: "#256b38", grassDark: "#1d5730",
      wall: "#1b2a52", wallTrim: "#22d3ee",
      stands: "#232f52", standsAlt: "#1a2442", fascia: "#0b1226",
      hemiIntensity: 0.62, keyIntensity: 2.1, keyColor: "#dbeafe",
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
    board: { x: 18, y: 19, z: 141, w: 30, h: 12, depth: 2 },
    palette: {
      skyTop: "#3b2a63", skyMid: "#b3546e", skyLow: "#ffb36b",
      grass: "#3d7a3a", grassDark: "#31652f",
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
    board: { x: 22, y: 13.5, z: 118, w: 25, h: 10.5, depth: 2 },
    palette: {
      skyTop: "#0e7c86", skyMid: "#5fc4c9", skyLow: "#fff3c4",
      grass: "#2e9e57", grassDark: "#25834a",
      wall: "#0b5563", wallTrim: "#ffd23e",
      stands: "#d9c9a3", standsAlt: "#c2ad7f", fascia: "#0b3d4a",
      hemiIntensity: 1.3, keyIntensity: 3.1, keyColor: "#fff7dc",
      dome: false, skyline: false, trees: true,
    },
  },
  {
    id: "stadium-aurora",
    name: "Aurora Field",
    blurb: "Northern night · 335 lines, 382 alleys, 410 centre",
    wallCentreM: 125.0,
    wallPoleM: 102.1,
    wallHeightM: 4.0,
    board: { x: 0, y: 20, z: 138, w: 32, h: 13, depth: 2 },
    palette: {
      skyTop: "#04121f", skyMid: "#0b3550", skyLow: "#2ee6a8",
      grass: "#1f6b46", grassDark: "#185738",
      wall: "#0d2f3f", wallTrim: "#2ee6a8",
      stands: "#1d3a52", standsAlt: "#152c40", fascia: "#071c2b",
      hemiIntensity: 0.72, keyIntensity: 2.2, keyColor: "#d9fff2",
      dome: false, skyline: true, trees: true,
    },
  },
];

export const DEFAULT_STADIUM: StadiumConfig = STADIUMS[0] as StadiumConfig;

export interface BonusBoard {
  /** 0 centre Jumbotron, 1 left-field board, 2 right-field board. */
  index: 0 | 1 | 2;
  label: string;
  x: number; y: number; z: number; w: number; h: number; depth: number;
}

/** Three hittable boards in every park: the centre Jumbotron plus a
 *  bonus board over each alley (like the original's side displays).
 *  Side boards sit lower and a touch closer than centre so a well-
 *  timed drive to the gap can actually reach them; physics and the
 *  renderer both read this one list, so what you see is what scores. */
export function bonusBoards(cfg: StadiumConfig): BonusBoard[] {
  const side = (index: 1 | 2, deg: number): BonusBoard => {
    const rad = (deg * Math.PI) / 180;
    const r = wallRadiusAt(deg, cfg) + 10;
    return {
      index,
      label: deg < 0 ? "LEFT BOARD" : "RIGHT BOARD",
      x: Math.sin(rad) * r,
      y: Math.max(10.5, cfg.board.y - 5.5),
      z: Math.cos(rad) * r,
      w: 24, h: 12, depth: 2,
    };
  };
  return [
    { index: 0, label: "JUMBOTRON", ...cfg.board },
    side(1, -28),
    side(2, 28),
  ];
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
