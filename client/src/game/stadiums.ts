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
    blurb: "Dusk downtown · balanced 367 ft centre",
    wallCentreM: 112,
    wallPoleM: 99,
    wallHeightM: 4.2,
    board: { x: 0, y: 17, z: 122, w: 30, h: 13, depth: 2 },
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
    blurb: "Sunny short porch · 341 ft centre, low wall, board in left",
    wallCentreM: 104,
    wallPoleM: 92,
    wallHeightM: 3.2,
    board: { x: -21, y: 14.5, z: 111, w: 26, h: 11, depth: 2 },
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
    blurb: "Night dome · deep 394 ft centre, high wall, board way up",
    wallCentreM: 120,
    wallPoleM: 104,
    wallHeightM: 5.5,
    board: { x: 0, y: 21, z: 132, w: 34, h: 14, depth: 2 },
    palette: {
      skyTop: "#070d24", skyMid: "#16264d", skyLow: "#3b2a63",
      grass: "#256b38", grassDark: "#1d5730",
      wall: "#1b2a52", wallTrim: "#22d3ee",
      stands: "#232f52", standsAlt: "#1a2442", fascia: "#0b1226",
      hemiIntensity: 0.62, keyIntensity: 2.1, keyColor: "#dbeafe",
      dome: true, skyline: false, trees: false,
    },
  },
];

export const DEFAULT_STADIUM: StadiumConfig = STADIUMS[0] as StadiumConfig;

export function stadiumById(id: string | undefined): StadiumConfig {
  return STADIUMS.find((s) => s.id === id) ?? DEFAULT_STADIUM;
}

/** Wall radius (m) at a spray angle: deep centre, short poles, one
 *  continuous curve between them. */
export function wallRadiusAt(sprayDeg: number, stadium: StadiumConfig = DEFAULT_STADIUM): number {
  const t = Math.min(1, Math.abs(sprayDeg) / 45);
  return stadium.wallCentreM - (stadium.wallCentreM - stadium.wallPoleM) * Math.pow(t, 1.8);
}

/** Foul-pole position in logic metres (on the 45° lines). */
export function foulPolePos(stadium: StadiumConfig, side: -1 | 1): { x: number; z: number } {
  const d = stadium.wallPoleM / Math.SQRT2;
  return { x: side * d, z: d };
}

export const FOUL_POLE_HEIGHT_M = 18;
