// Slugfest Stars — game shell + engine glue.
// Pure logic lives in ./game/* (physics, pitches, modes, tuning) and the
// catalog in server/src/catalog.ts; this file wires input, the frame loop,
// HUD and screens to that logic and to the renderer.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { OneScreen } from "@hatch/space-sdk/client";
import { api, type ApiResponse } from "./api";
import {
  CAREER_OPPONENTS, CATALOG, CATEGORIES, DEFAULT_SLUGGER, DUEL_DIFFICULTIES,
  activeSets, batShapeFor, duelDifficultyById, elementFor, findItem, setOfItem,
  sluggerStats, type CareerOpponent, type Category, type DuelDifficultyId, type Item,
} from "../../server/src/catalog";
import {
  AIM_LIMITS, FIELD, FEEL, ITEM_BALL_HELP, PITCH_LABEL, SCORING, SPECIAL_HINTS, SWING, isItemBall,
  type ModeId, type PitchType, type SpecialHint,
} from "./game/tuning";
import { PITCHERS, nextPitcher, pitcherById, type Pitcher } from "./game/pitchers";
import {
  CRITICAL_RULES, REPLAY_CAMERAS, evaluateCritical, isFinaleCam,
  pickReplayPackage, replayPackageForCamera, replayShotDuration,
  type CriticalVerdict, type ReplayCam, type ReplayPackage,
} from "./game/critical";
import { nextPitch, pitchPosition, type Pitch, type TrainingOptions } from "./game/pitches";
import {
  isHomer, launchFlight, pitchSpeedMph, resolveSwing, stepFlight,
  type FlightState, type SwingResult,
} from "./game/physics";
import { MODE_INFO, applySwing, cpuAtBat, isDuelLike, newModeState, setCalledShot, type Bonus, type ModeState } from "./game/modes";
import { Renderer, sampleSwing, type CameraMode, type Look, type Particle, type SceneState } from "./game/renderer";
import logoUrl from "./assets/logo.webp";
import { CostumeEditor, type CostumeSlot } from "./CostumeEditor";
import type { CustomDesign } from "./game/textures";
import { STADIUMS, stadiumById } from "./game/stadiums";
import { brandById } from "./game/brands";
import * as sfx from "./game/audio";

type Profile = ApiResponse<typeof api, "getProfile">;
type Screen = "menu" | "customize" | "stats" | "game" | "result";
type Phase = "idle" | "windup" | "pitch" | "miss" | "flight" | "replay" | "between";

interface Banner { title: string; sub?: string; tone: "gold" | "red" | "white" }
/** Post-play visual feedback card — shown only after the ball lands /
 *  leaves play, stays until the next pitch. Icons + gauges, not text. */
interface HitCard {
  icon: string; title: string; tone: "gold" | "red" | "white";
  distanceFt: number; exitMph: number; timingMs: number; quality: number;
  points: number; bonuses: Bonus[]; sprayDeg: number;
}
interface Award { gold: number; rank: number }

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Whimsical candy styling per mode (locked UI-render direction). */

const MODE_STYLE: Record<ModeId, { icon: string; candy: string }> = {
  training: { icon: "🎯", candy: "candy-green" },
  classic: { icon: "🏆", candy: "candy-orange" },
  arcade: { icon: "⚾", candy: "candy-red" },
  duel: { icon: "⚔️", candy: "candy-navy" },
  career: { icon: "🪜", candy: "candy-pink" },
  timeattack: { icon: "⏱️", candy: "candy-blue" },
  longball: { icon: "🚀", candy: "candy-purple" },
};
/** Wrap an orbit angle to [-PI, PI] so the slugger editor can rotate
 *  a full 360° forever in either direction (was clamped at ±149°). */
const wrapOrbit = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

function lookFromSlugger(slugger: Record<string, string>): Look {
  const get = (cat: Category) => findItem(slugger[cat] ?? DEFAULT_SLUGGER[cat]);
  const color = (cat: Category, fallback: string) => get(cat)?.color ?? fallback;
  const pattern = (cat: Category) => get(cat)?.pattern ?? "solid";
  return {
    skin: color("skin", "#b97a4e"),
    hairStyle: slugger.hairStyle ?? DEFAULT_SLUGGER.hairStyle,
    hairColor: color("hairColor", "#1c1c22"),
    face: slugger.face ?? DEFAULT_SLUGGER.face,
    jersey: color("jersey", "#f8fafc"),
    jerseyAccent: get("jersey")?.accent ?? "#1d4ed8",
    jerseyPattern: pattern("jersey"),
    pants: color("pants", "#f1f5f9"),
    pantsAccent: get("pants")?.accent ?? color("pants", "#f1f5f9"),
    pantsPattern: pattern("pants"),
    cleats: color("cleats", "#334155"),
    cleatsAccent: get("cleats")?.accent ?? "#f8fafc",
    cleatsPattern: pattern("cleats"),
    glasses: slugger.glasses ?? DEFAULT_SLUGGER.glasses,
    glassesColor: color("glasses", "#111827"),
    eyePatch: slugger.eyePatch ?? DEFAULT_SLUGGER.eyePatch,
    eyePatchColor: color("eyePatch", "#111827"),
    eyePatchAccent: get("eyePatch")?.accent ?? "#f8fafc",
    helmet: color("helmet", "#1d4ed8"),
    helmetAccent: get("helmet")?.accent ?? "#f8fafc",
    helmetPattern: pattern("helmet"),
    bat: color("bat", "#c98a4b"),
    batAccent: get("bat")?.accent ?? "#8a5a2b",
    batPattern: pattern("bat"),
    gloves: color("gloves", "#f8fafc"),
    glovesAccent: get("gloves")?.accent ?? "#1d4ed8",
    glovesPattern: pattern("gloves"),
    wristbands: color("wristbands", "transparent"),
    wristbandsAccent: get("wristbands")?.accent ?? "#f8fafc",
    wristbandsPattern: pattern("wristbands"),
    sleeves: color("sleeves", "#1d4ed8"),
    sleevesAccent: get("sleeves")?.accent ?? "#f8fafc",
    sleevesPattern: pattern("sleeves"),
    tape: color("tape", "#18181b"),
    tapeAccent: get("tape")?.accent ?? "#f8fafc",
    tapePattern: pattern("tape"),
    jerseyDesign: get("jersey")?.name ?? "Slugfest",
    pantsDesign: get("pants")?.name ?? "Slugfest",
    batDesign: get("bat")?.name ?? "Slugfest",
    jerseyCustom: slugger.customJersey,
    pantsCustom: slugger.customPants,
    jerseyNumber: get("jerseyNumber")?.text ?? "7",
    nameplate: get("nameplate")?.text ?? "SLUGGER",
    facialHair: slugger.facialHair ?? DEFAULT_SLUGGER.facialHair,
    helmetStyle: slugger.helmet ?? DEFAULT_SLUGGER.helmet,
    batShape: batShapeFor(slugger.bat),
    bodyW: BODY_SCALE[slugger.body ?? ""]?.[0] ?? 1,
    bodyH: BODY_SCALE[slugger.body ?? ""]?.[1] ?? 1,
    sponsor: get("sponsor")?.brand ?? "",
  };
}

const BODY_SCALE: Record<string, [number, number]> = {
  "body-athletic": [1, 1],
  "body-lean": [0.88, 1.02],
  "body-bulky": [1.22, 1.0],
  "body-tall": [0.96, 1.13],
  "body-compact": [0.94, 0.9],
  "body-heavy": [1.32, 1.03],
  "body-lanky": [0.82, 1.08],
  "body-round": [1.26, 0.94],
};

/** Uniform look for whoever is on the mound (bullpen identity). */
function pitcherLookFrom(pitcher: Pitcher): Look {
  const build: Record<string, [number, number]> = {
    overhand: [1, 1], sidearm: [1.14, 0.96], highkick: [0.94, 1.12],
    knuckle: [0.9, 1.02], stretch: [0.97, 1.0],
  };
  const [bodyW, bodyH] = build[pitcher.delivery] ?? [1, 1];
  return {
    skin: pitcher.skin, hairStyle: "hair-buzz", hairColor: "#14141a", face: "face-focus",
    jersey: pitcher.jersey, jerseyAccent: pitcher.accent, jerseyPattern: "uniform",
    pants: "#e8ecf2", pantsAccent: pitcher.jersey, pantsPattern: "uniform",
    cleats: "#1c1c22", cleatsAccent: pitcher.accent, cleatsPattern: "plain",
    glasses: "glasses-none", glassesColor: "#111827",
    eyePatch: "patch-none", eyePatchColor: "#111827", eyePatchAccent: "#f8fafc",
    helmet: pitcher.jersey, helmetAccent: pitcher.accent, helmetPattern: "plain",
    bat: "#c98a4b", batAccent: "#8a5a2b", batPattern: "woodgrain",
    gloves: pitcher.jersey, glovesAccent: pitcher.accent, glovesPattern: "plain",
    wristbands: "transparent", wristbandsAccent: pitcher.accent, wristbandsPattern: "hoops",
    sleeves: pitcher.jersey, sleevesAccent: pitcher.accent, sleevesPattern: "plain",
    tape: "#18181b", tapeAccent: "#f8fafc", tapePattern: "plain",
    jerseyDesign: "Slugfest", pantsDesign: "Slugfest", batDesign: "Slugfest",
    jerseyNumber: pitcher.number, nameplate: "",
    facialHair: "fh-none", helmetStyle: "helmet-blue", batShape: "bat-wood",
    bodyW, bodyH, sponsor: "",
  };
}

/** CPU slugger look for the PiP: career opponent identity, or a
 *  generic rival kit per duel difficulty. Real uniform pattern. */
function cpuLookFrom(opp: CareerOpponent | null, difficultyId: string): Look {
  const kits: Record<string, [string, string, string]> = {
    rookie: ["#0f766e", "#f8fafc", "#b97a4e"],
    pro: ["#1d4ed8", "#fde68a", "#8a5a3b"],
    allstar: ["#7e22ce", "#f0abfc", "#eec39a"],
    legend: ["#18181b", "#f5c542", "#5a3420"],
  };
  const [jersey, accent, skin] = opp
    ? [opp.jersey, opp.accent, opp.skin]
    : kits[difficultyId] ?? kits.pro as [string, string, string];
  return {
    skin, hairStyle: "hair-buzz", hairColor: "#14141a", face: "face-focus",
    jersey, jerseyAccent: accent, jerseyPattern: "uniform",
    pants: "#e8ecf2", pantsAccent: jersey, pantsPattern: "uniform",
    cleats: "#1c1c22", cleatsAccent: accent, cleatsPattern: "plain",
    glasses: "glasses-none", glassesColor: "#111827",
    eyePatch: "patch-none", eyePatchColor: "#111827", eyePatchAccent: "#f8fafc",
    helmet: jersey, helmetAccent: accent, helmetPattern: "plain",
    bat: "#c98a4b", batAccent: "#8a5a2b", batPattern: "woodgrain",
    gloves: "#f8fafc", glovesAccent: jersey, glovesPattern: "plain",
    wristbands: "transparent", wristbandsAccent: accent, wristbandsPattern: "hoops",
    sleeves: jersey, sleevesAccent: accent, sleevesPattern: "plain",
    tape: "#18181b", tapeAccent: "#f8fafc", tapePattern: "plain",
    jerseyDesign: "Slugfest", pantsDesign: "Slugfest", batDesign: "Slugfest",
    jerseyNumber: opp?.number ?? "99", nameplate: "",
    facialHair: "fh-none", helmetStyle: "helmet-blue", batShape: "bat-wood",
    bodyW: 1, bodyH: 1, sponsor: "",
  };
}

const ELEMENT_BURST: Record<string, string[]> = {
  fire: ["#ff6a1a", "#ffb03a", "#e63946", "#fff3c4"],
  lightning: ["#38bdf8", "#bae6fd", "#fde047", "#ffffff"],
  ice: ["#a5f3fc", "#e0f2fe", "#7dd3fc", "#ffffff"],
  gold: ["#ffd23e", "#f5c542", "#fff3c4", "#ffffff"],
  none: ["#f8fafc", "#ffc61a", "#ffe9a8"],
};

/** Shop swatch glyphs for shape categories (the design is the
 *  geometry, so the swatch shows what kind of piece it is). */
const GEOMETRY_ICON: Partial<Record<Category, string>> = {
  helmet: "🧢", hairStyle: "💇", glasses: "🕶️", eyePatch: "🏴‍☠️",
  face: "😀", facialHair: "🧔", body: "🧍", handedness: "↔️",
  skin: "🎨", hairColor: "🎨",
};

/** Swatch glyph per design so shop previews match their artwork. */
const PATTERN_GLYPH: Record<string, string> = {
  kaiju: "🦖", rocket: "🚀", crown: "👑", anchor: "⚓", tiger: "🐯",
  dragon: "🐉", planet: "🪐", galaxy: "🪐", wavecrest: "🌊", waves: "🌊",
  bamboo: "🎋", bolt: "⚡", lightning: "⚡", neon: "⚡", flames: "🔥",
  lava: "🌋", frost: "❄️", gradient: "🌅", sunburst: "☀️", checker: "🏁",
  camo: "🌿", leopard: "🐆", polka: "⚾", argyle: "💎", plaid: "🪓",
  circuit: "🔌", confetti: "🎉", zebra: "🦓", tiedye: "🌈", bricks: "🧱",
  mesh: "🍯", carbon: "🖤", flag: "⭐", sash: "🎗️", hoops: "🔺",
  stars: "⭐", stripe: "🎗️", houndstooth: "🐾", pinstripe: "⚾",
  uniform: "⚾", woodgrain: "🪵",
};

/** CSS swatch that previews an item's design pattern in the shop. */
function swatchStyle(item: { color: string; accent?: string; pattern?: string; brand?: string; text?: string }): React.CSSProperties {
  const brand = brandById(item.brand);
  if (brand) {
    return { background: `linear-gradient(120deg, ${brand.bg} 62%, ${brand.accent} 62%)` };
  }
  if (item.color === "transparent") {
    return { background: "repeating-linear-gradient(45deg,#334155 0 8px,#1e293b 8px 16px)" };
  }
  const base = item.color;
  const acc = item.accent ?? item.color;
  switch (item.pattern) {
    case "uniform":
      // Real uniform: clean cloth, thin pinstripes.
      return { background: `repeating-linear-gradient(90deg, ${base} 0 9px, ${acc} 9px 11px, ${base} 11px 20px)` };
    case "plain":
      return { background: `linear-gradient(180deg, ${base} 78%, ${acc} 78% 84%, ${base} 84%)` };
    case "pinstripe":
      // Crossed-bats star print swatch: star medallion on the base.
      return { background: `radial-gradient(circle at 50% 50%, ${acc} 0 7px, transparent 8px), conic-gradient(from 20deg at 50% 50%, transparent 0 42deg, ${acc} 42deg 50deg, transparent 50deg 132deg, ${acc} 132deg 140deg, transparent 140deg 222deg, ${acc} 222deg 230deg, transparent 230deg 312deg, ${acc} 312deg 320deg, transparent 320deg), ${base}` };
    case "hoops":
      // Chevron swatch.
      return { background: `linear-gradient(135deg, transparent 46%, ${acc} 46% 62%, transparent 62%), linear-gradient(45deg, transparent 46%, ${acc} 46% 62%, transparent 62%), ${base}`, backgroundSize: "26px 26px" };
    case "sash":
      return { background: `linear-gradient(115deg, ${base} 38%, ${acc} 38% 62%, ${base} 62%)` };
    case "gradient":
      // Sunset disc swatch.
      return { background: `radial-gradient(circle at 50% 68%, ${acc} 0 34%, transparent 35%), linear-gradient(180deg, ${acc}55, ${base} 72%)` };
    case "checker":
      return { background: `repeating-conic-gradient(${acc} 0% 25%, ${base} 0% 50%) 0 0/18px 18px` };
    case "camo":
      return { background: `radial-gradient(circle at 25% 35%, ${acc} 0 22%, transparent 23%), radial-gradient(circle at 72% 62%, ${acc} 0 26%, transparent 27%), radial-gradient(circle at 48% 85%, ${acc} 0 18%, transparent 19%), ${base}` };
    case "flames":
      return { background: `linear-gradient(0deg, ${acc} 0 34%, transparent 62%), repeating-linear-gradient(100deg, transparent 0 9px, ${acc} 9px 15px, transparent 15px 24px), ${base}` };
    case "leopard":
      return { background: `radial-gradient(circle at 30% 40%, transparent 0 5px, ${acc} 6px 8px, transparent 9px), radial-gradient(circle at 68% 66%, transparent 0 5px, ${acc} 6px 8px, transparent 9px), ${base}` };
    case "stars":
      return { background: `radial-gradient(circle at 28% 38%, ${acc} 0 4px, transparent 5px), radial-gradient(circle at 66% 62%, ${acc} 0 5px, transparent 6px), radial-gradient(circle at 84% 26%, ${acc} 0 3px, transparent 4px), ${base}` };
    case "carbon":
      return { background: `repeating-conic-gradient(${acc} 0% 25%, ${base} 0% 50%) 0 0/10px 10px` };
    case "neon":
      return { background: `repeating-linear-gradient(90deg, ${base} 0 12px, ${acc} 12px 16px)`, boxShadow: `inset 0 0 12px ${acc}` };
    case "woodgrain":
      return { background: `repeating-linear-gradient(93deg, ${base} 0 9px, ${acc} 9px 11px, ${base} 11px 20px)` };
    case "flag":
      return { background: `linear-gradient(90deg, ${acc} 0 38%, transparent 38%), repeating-linear-gradient(0deg, ${base} 0 8px, ${acc} 8px 16px)` };
    case "lightning":
      return { background: `linear-gradient(115deg, transparent 42%, ${acc} 42% 52%, transparent 52% 58%, ${acc} 58% 66%, transparent 66%), ${base}` };
    case "stripe":
      // Ribbon + medallion swatch.
      return { background: `radial-gradient(circle at 50% 50%, ${base} 0 9px, ${acc} 10px 13px, transparent 14px), linear-gradient(180deg, ${base} 34%, ${acc} 34% 66%, ${base} 66%)` };
    case "polka":
      return { background: `radial-gradient(circle at 25% 35%, ${acc} 0 18%, transparent 19%), radial-gradient(circle at 72% 70%, ${acc} 0 18%, transparent 19%), ${base}` };
    case "argyle":
      return { background: `repeating-linear-gradient(45deg, ${acc} 0 14px, transparent 14px 28px), repeating-linear-gradient(-45deg, ${acc} 0 14px, transparent 14px 28px), ${base}` };
    case "plaid":
      return { background: `repeating-linear-gradient(90deg, ${acc}99 0 12px, transparent 12px 30px), repeating-linear-gradient(0deg, ${acc}99 0 12px, transparent 12px 30px), ${base}` };
    case "waves":
      return { background: `repeating-radial-gradient(circle at 50% 130%, ${acc} 0 10px, transparent 11px 24px), ${base}` };
    case "circuit":
      return { background: `repeating-linear-gradient(90deg, transparent 0 16px, ${acc} 16px 19px), repeating-linear-gradient(0deg, transparent 0 16px, ${acc} 16px 19px), ${base}` };
    case "confetti":
      return { background: `radial-gradient(circle at 20% 30%, ${acc} 0 8%, transparent 9%), radial-gradient(circle at 75% 60%, ${acc} 0 10%, transparent 11%), radial-gradient(circle at 45% 85%, ${acc} 0 7%, transparent 8%), ${base}` };
    case "zebra":
      return { background: `repeating-linear-gradient(100deg, ${base} 0 14px, ${acc} 14px 26px, ${base} 26px 34px)` };
    case "galaxy":
      return { background: `radial-gradient(circle at 30% 35%, #ffffff 0 3%, transparent 4%), radial-gradient(circle at 70% 65%, ${acc} 0 22%, transparent 42%), radial-gradient(circle at 82% 22%, #ffffff 0 2%, transparent 3%), ${base}` };
    case "tiedye":
      return { background: `repeating-radial-gradient(circle at 50% 50%, ${acc} 0 12px, ${base} 12px 26px)` };
    case "bricks":
      return { background: `repeating-linear-gradient(0deg, transparent 0 14px, ${acc} 14px 17px), repeating-linear-gradient(90deg, transparent 0 24px, ${acc} 24px 27px), ${base}` };
    case "houndstooth":
      return { background: `repeating-conic-gradient(${acc} 0% 25%, ${base} 0% 50%) 0 0/14px 14px` };
    case "mesh":
      return { background: `repeating-linear-gradient(45deg, ${acc}66 0 3px, transparent 3px 12px), repeating-linear-gradient(-45deg, ${acc}66 0 3px, transparent 3px 12px), ${base}` };
    case "sunburst":
      return { background: `repeating-conic-gradient(from -90deg at 50% 115%, ${acc} 0 10deg, ${base} 10deg 22deg)` };
    case "kaiju":
    case "rocket":
    case "crown":
    case "anchor":
    case "tiger":
    case "dragon":
    case "planet":
    case "wavecrest":
    case "bamboo":
      // Emblem medallion swatch, matching the garment artwork.
      return { background: `radial-gradient(circle at 50% 50%, ${acc} 0 26%, transparent 27% 38%, ${acc} 39% 44%, transparent 45%), ${base}` };
    default:
      return { background: `linear-gradient(135deg, ${base} 55%, ${acc} 55%)` };
  }
}

export function App() {
  const queryClient = useQueryClient();
  const profileQuery = useQuery({ queryKey: ["profile"], queryFn: () => api.getProfile({}) });
  const profile = profileQuery.data;

  const [screen, setScreen] = useState<Screen>("menu");
  const [category, setCategory] = useState<Category>("bat");
  /** Costume editor: slot being painted + its live draft design. */
  const [costumeSlot, setCostumeSlot] = useState<CostumeSlot | null>(null);
  const [costumeDraft, setCostumeDraft] = useState<CustomDesign | null>(null);
  const costumeDraftRef = useRef<{ slot: CostumeSlot; design: CustomDesign } | null>(null);
  costumeDraftRef.current = costumeSlot && costumeDraft
    ? { slot: costumeSlot, design: costumeDraft } : null;
  /** Item being previewed on the slugger — NOT bought/equipped yet. */
  const [preview, setPreview] = useState<Item | null>(null);
  const previewRef = useRef<Item | null>(null);
  previewRef.current = preview;
  /** Stadium being previewed on the menu before unlock/select. */
  const [previewStadiumId, setPreviewStadiumId] = useState<string | null>(null);
  const [trainingOpts, setTrainingOpts] = useState<TrainingOptions>({ pitch: "mixed", speed: 0.8 });
  const trainingRef = useRef(trainingOpts);
  trainingRef.current = trainingOpts;
  const [hud, setHud] = useState<ModeState | null>(null);
  const [banner, setBanner] = useState<Banner | null>(null);
  const [pitchLabel, setPitchLabel] = useState("");
  const [award, setAward] = useState<Award | null>(null);
  const [notice, setNotice] = useState("");
  const [muted, setMutedState] = useState(false);
  const [tiltOn, setTiltOn] = useState(false);
  const [replaying, setReplaying] = useState(false);
  /** Screen-space contact effect centred on the hit point. */
  const [contactFx, setContactFx] = useState<{ id: number; x: number; y: number } | null>(null);
  const [calledShot, setCalledShotUi] = useState<-1 | 0 | 1 | null>(null);
  const [hitCard, setHitCard] = useState<HitCard | null>(null);
  const [hitCardFading, setHitCardFading] = useState(false);
  /** Animated special-ball telegraph chip (icon + succinct hint). */
  const [specialHint, setSpecialHint] = useState<(SpecialHint & { id: number; type: PitchType }) | null>(null);
  const specialHintRef = useRef(specialHint);
  specialHintRef.current = specialHint;
  const [replayDist, setReplayDist] = useState(0);
  /** Menu sub-panel: mode grid, duel difficulty pick, career ladder. */
  const [menuPanel, setMenuPanel] = useState<"modes" | "duel" | "career">("modes");
  /** CPU PiP label: name + last at-bat result. */
  const [cpuLabel, setCpuLabel] = useState("");
  /** PiP fades away while your batted ball is in flight (replay
   *  included) and returns once it lands — then his at-bat plays
   *  out in full view instead of scoring off-screen. */
  const [pipFaded, setPipFaded] = useState(false);
  const pipFadedRef = useRef(false);
  pipFadedRef.current = pipFaded;
  /** Time Attack countdown (whole seconds, for the HUD chip). */
  const [timeLeftUi, setTimeLeftUi] = useState<number | null>(null);
  const [showHelp, setShowHelp] = useState(false);
  const [pitcherUi, setPitcherUi] = useState<Pitcher>(PITCHERS[0] as Pitcher);
  const [gripUi, setGripUi] = useState(false);
  const [replayInfo, setReplayInfo] = useState<{ name: string; reasons: string[]; tier: number; exitMph: number } | null>(null);
  /** Batter/pitcher models loaded; until then no ghost bat, just a chip. */
  const [modelsReady, setModelsReady] = useState(false);
  // Bonuses ride on the post-play hit card (after the ball lands),
  // not a text stack over the flight.
  const showPopups = useCallback((_bonuses: Bonus[]) => { void _bonuses; }, []);

  // Notices are toasts, not permanent banners. Tilt reset vanishes
  // almost immediately after recentring; confirmations linger a
  // little longer and errors longest.
  useEffect(() => {
    if (!notice) return;
    const ms = notice.startsWith("⟲") ? 1500
      : notice.startsWith("✓") ? 2600
      : 4200;
    const id = window.setTimeout(() => setNotice(""), ms);
    return () => window.clearTimeout(id);
  }, [notice]);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pipCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<Renderer | null>(null);
  const screenRef = useRef<Screen>("menu");
  screenRef.current = screen;
  const profileRef = useRef<Profile | undefined>(undefined);
  profileRef.current = profile;
  const stadium = stadiumById(previewStadiumId ?? profile?.slugger.stadium);
  const stadiumRef = useRef(stadium);
  stadiumRef.current = stadium;

  const engine = useRef({
    phase: "idle" as Phase,
    mode: "arcade" as ModeId,
    state: null as ModeState | null,
    pitch: null as Pitch | null,
    phaseT: 0,
    aimX: 0,
    aimY: 0.5,
    /** Aim target (input) vs displayed aim (aimX/aimY, damped in
     *  the frame loop so pointer/tilt jitter never reaches the
     *  reticle or the swing judgement). */
    aimTX: 0,
    aimTY: 0.5,
    /** Damped input position before Control wobble is applied. */
    aimBaseX: 0,
    aimBaseY: 0.5,
    lastSwingPointerAt: -10000,
    swingT: -1,
    windupT: -1,
    flight: null as FlightState | null,
    trail: [] as { x: number; y: number; z: number }[],
    particles: [] as Particle[],
    shake: 0,
    hitStopUntil: 0,
    lastResult: null as SwingResult | null,
    replayDone: false,
    /** Fine-margin slow-mo ball cam armed for this flight. */
    marginCam: null as { kind: string; atRadialM: number; live: boolean } | null,
    perfectTiming: false,
    replayT: 0,
    replayShot: -1,
    replayShotAt: 0,
    replayLaunched: false,
    recorded: false,
    time: 0,
    pitcherT: -1,
    boardFlash: 0,
    boardFlashIndex: -1,
    floodlightFlash: 0,
    floodlightFlashIndex: -1,
    trackBall: false,
    followBall: false,
    /** Smoothed flight time dilation (no speed jumps at cam cuts). */
    stepScaleCur: 1.45,
    landingSpot: null as { x: number; y: number; z: number } | null,
    touchdownAt: -1,
    betweenDur: 0.34,
    missT: 0,
    /** Missed/taken pitch continuing past the plate (metres):
     *  projectile -> dirt bounce -> backstop -> roll. */
    missBall: null as {
      x: number; y: number; z: number;
      vx: number; vy: number; vz: number; age: number;
      /** Keeper caught it: the ball stays in the mitt. Wild balls
       *  still hit the backstop. */
      caught: boolean; catchAge: number;
    } | null,
    /** Keeper mitt recoil clock (engine time of the catch). */
    keeperCatchAt: -10,
    /** Duel/Career config for this game. */
    pitchDifficulty: 1,
    duelDifficulty: "pro" as DuelDifficultyId,
    careerStage: -1,
    /** Simulated CPU at-bat in flight (PiP): swing clock + the
     *  outcome, applied to the score at his contact moment. */
    /** His at-bat sequence clock (s): pitch in, swing at 0.45,
     *  contact/points at 0.56, ball out. -1 = not running; it
     *  starts only once your ball has landed (afterPlay). */
    cpuSeqT: -1,
    cpuScored: false,
    cpuPending: null as { kind: "homer" | "hit" | "whiff" | "frozen"; points: number } | null,
    /** Time Attack clock hit zero mid-play: finish after the play. */
    timeExpired: false,
    poleFlash: 0,
    standsCheered: false,
    wallCheered: false,
    contactFlash: 0,
    pending: null as SwingResult | null,
    pitchStartAt: 0,
    /** Swing pressed during the windup: contact is judged from the
     *  ball's arc vs when the barrel crosses the plate. */
    earlySwingAt: 0,
    pointUntil: 0,
    customizeOrbit: 0,
    customizePolar: 0,
    customizeZoom: 1,
    customizePanX: 0,
    customizePanY: 0,
    customizeSwingT: -1,
    pendingBonuses: [] as Bonus[],
    /** Points from the current batted ball, held back from the HUD
     *  score until the ball lands — the total must never tick up
     *  mid-flight and steal the anticipation. */
    pendingScore: 0,
    replayFinalePlayed: false,
    pitcher: PITCHERS[0] as Pitcher,
    pitchesThrown: 0,
    windupDur: 0.62,
    critical: null as CriticalVerdict | null,
    replayPackage: null as ReplayPackage | null,
    lastReplayPackageId: "",
    forcedPitch: null as PitchType | null,
    tiltBase: null as { gamma: number; beta: number } | null,
    gripCam: false,
    /** Playtest pose freeze: hold swing/pitcher clocks + camera so
     *  frame sequences can be captured and judged pose by pose. */
    poseFreeze: null as {
      swingT: number; pitcherT: number; camera: CameraMode; time: number;
      /** Frozen batted ball (logic metres) for scale-evidence frames:
       *  ball landing among the crowd at comparable depth. */
      flightBall: { x: number; y: number; z: number } | null;
    } | null,
  });

  const invalidate = useCallback(
    () => queryClient.invalidateQueries({ queryKey: ["profile"] }),
    [queryClient],
  );

  const buy = useMutation({
    mutationFn: (itemId: string) => api.buyItem({ itemId }),
    onSuccess: (_res, itemId) => {
      sfx.coinChime();
      const item = findItem(itemId);
      setNotice(item ? `✓ Bought & equipped ${item.name}` : "✓ Bought & equipped");
      setPreview(null); setPreviewStadiumId(null);
    },
    onError: (e) => setNotice(e instanceof Error ? e.message : "Couldn't buy that."),
    onSettled: invalidate,
  });
  const equip = useMutation({
    mutationFn: (itemId: string) => api.equipItem({ itemId }),
    onSuccess: (_res, itemId) => {
      const item = findItem(itemId);
      setNotice(item ? `✓ Equipped ${item.name}` : "✓ Equipped");
      setPreview(null); setPreviewStadiumId(null);
    },
    onError: (e) => setNotice(e instanceof Error ? e.message : "Couldn't equip that."),
    onSettled: invalidate,
  });
  const saveCustom = useMutation({
    mutationFn: (args: { slot: CostumeSlot; design: string | null }) =>
      api.saveCustomDesign(args),
    onSuccess: (_res, args) => {
      sfx.coinChime();
      setNotice(args.design
        ? `✓ Your ${args.slot} design is on`
        : `✓ Custom ${args.slot} removed`);
      setCostumeSlot(null);
      setCostumeDraft(null);
    },
    onError: (e) => setNotice(e instanceof Error ? e.message : "Couldn't save that design."),
    onSettled: invalidate,
  });
  const record = useMutation({
    mutationFn: (args: Parameters<typeof api.recordGame>[0]) => api.recordGame(args),
    onSuccess: (res) => setAward({ gold: res.goldAwarded, rank: res.rankAwarded }),
    onError: () => setNotice("Game finished, but saving the result failed — Gold Balls may not have landed."),
    onSettled: invalidate,
  });
  const recordRef = useRef(record.mutate);
  recordRef.current = record.mutate;

  // ---- engine helpers -------------------------------------------------
  const syncHud = useCallback(() => {
    const s = engine.current.state;
    // Score shown excludes the ball still in the air; it lands
    // (pendingScore clears) the moment the ball does.
    setHud(s ? { ...s, score: s.score - engine.current.pendingScore } : null);
  }, []);

  const burst = useCallback((x: number, y: number, z: number, colors: string[], n: number, spread = 6, gravity = 5.5) => {
    const e = engine.current;
    // Hard particle cap: stacked bursts were part of the board-hit hitch.
    const count = Math.max(0, Math.min(n, 240 - e.particles.length));
    for (let i = 0; i < count; i++) {
      // White-hot cores mixed through the element colours, fast
      // out and short-lived: a crack of sparks, not floating confetti.
      const life = 0.42 + Math.random() * 0.55 + spread * 0.035;
      e.particles.push({
        x, y, z,
        vx: (Math.random() - 0.5) * spread * 1.7,
        vy: Math.random() * spread * 1.15 + 1.6,
        vz: (Math.random() - 0.5) * spread * 1.7,
        life, maxLife: life,
        color: i % 3 === 0 ? "#ffffff" : (colors[i % colors.length] ?? "#ffc61a"),
        size: 0.85 + Math.random() * 1.5, gravity,
        angle: Math.random() * Math.PI, spin: (Math.random() - 0.5) * 14,
      });
    }
  }, []);

  /** Critical-shot ring burst at the plate — a shockwave of sparks. */
  const ringBurst = useCallback((colors: string[], n: number, x = 0, y = 1.05) => {
    const e = engine.current;
    for (let i = 0; i < n; i++) {
      const ang = (i / n) * Math.PI * 2;
      const life = 0.5 + Math.random() * 0.4;
      e.particles.push({
        x, y, z: 0.3,
        vx: Math.cos(ang) * 5.4, vy: Math.sin(ang) * 3.4 + 1.2, vz: Math.sin(ang) * 2.2,
        life, maxLife: life,
        color: i % 3 === 0 ? "#ffffff" : (colors[i % colors.length] ?? "#ffc61a"),
        size: 1.1 + Math.random() * 1.1, gravity: 2.4,
        angle: ang, spin: (Math.random() - 0.5) * 10,
      });
    }
  }, []);

  const finishGame = useCallback(() => {
    const e = engine.current;
    if (!e.state || e.recorded) return;
    e.pendingScore = 0;
    e.recorded = true;
    e.phase = "idle";
    setReplaying(false);
    const s = e.state;
    recordRef.current({
      mode: s.mode,
      difficulty: s.mode === "duel" ? e.duelDifficulty : undefined,
      careerStage: s.mode === "career" ? e.careerStage : undefined,
      score: s.score,
      homeRuns: s.homeRuns,
      swings: s.swings,
      hits: s.hits,
      longestFt: s.longestFt,
      won: s.won,
    });
    setScreen("result");
    syncHud();
  }, [syncHud]);

  const startPitch = useCallback(() => {
    const e = engine.current;
    if (!e.state) return;
    // Bullpen: a fresh arm every 9 pitches, announced with his
    // scouting report — new hand, delivery, repertoire and release.
    let bullpenNote = "";
    if (e.pitchesThrown > 0 && e.pitchesThrown % 9 === 0) {
      e.pitcher = nextPitcher(e.pitcher.id);
      setPitcherUi(e.pitcher);
      bullpenNote = `Bullpen: ${e.pitcher.name} takes over`;
      sfx.bullpenSting();
    }
    e.pitchesThrown += 1;
    // Solo rounds heat up the longer you are in them: gentle,
    // central pitches first, then more velocity, break, edges and
    // special balls. Duel/Career difficulty is the level you picked.
    const heat = e.mode === "timeattack"
      ? clamp(1 - e.state.timeLeft / SCORING.timeAttackSec, 0, 1)
      : e.mode === "longball"
        ? clamp((e.pitchesThrown - 1) / 9, 0, 1)
        : clamp((e.pitchesThrown - 1) / 34, 0, 1);
    const difficulty = isDuelLike(e.mode) ? e.pitchDifficulty
      : e.mode === "training" ? 1
      : 0.88 + heat * 0.3;
    e.pitch = e.forcedPitch
      ? nextPitch("training", 0, 0, 1, { pitch: e.forcedPitch, speed: 1 }, e.pitcher)
      : nextPitch(e.mode, e.state.outs, e.state.streak, difficulty, trainingRef.current, e.pitcher, heat);
    e.forcedPitch = null;
    e.phase = "windup";
    e.phaseT = 0;
    e.windupT = 0;
    // Time Attack runs a quicker cadence — the clock is the opponent.
    e.windupDur = 0.62 * e.pitcher.tempo * (e.mode === "timeattack" ? 0.72 : 1);
    e.pitcherT = 0;
    e.swingT = -1;
    e.pending = null;
    e.flight = null;
    e.trail = [];
    e.critical = null;
    e.trackBall = false;
    e.followBall = false;
    e.landingSpot = null;
    e.touchdownAt = -1;
    e.boardFlashIndex = -1;
    e.floodlightFlashIndex = -1;
    // Hit feedback is gone before the pitcher even starts his
    // windup — never lingering into the next pitch.
    setHitCard(null);
    setHitCardFading(false);
    setBanner(null);
    e.replayDone = false;
    e.marginCam = null;
    e.earlySwingAt = 0;
    e.replayShot = -1;
    e.replayLaunched = false;
    e.missBall = null;
    const special = isItemBall(e.pitch.type);
    setPitchLabel(special ? PITCH_LABEL[e.pitch.type].split(" — ")[0] as string : "");
    // Telegraph: animated hint chip in the ball's colour, up before
    // the windup even finishes. No screen-edge flash.
    const hint = special ? SPECIAL_HINTS[e.pitch.type] : undefined;
    setSpecialHint(hint ? { ...hint, id: Date.now(), type: e.pitch.type } : null);
    setBanner(special ? null : bullpenNote ? {
      title: bullpenNote,
      sub: `${e.pitcher.hand === "L" ? "Left-handed" : "Right-handed"} · ${e.pitcher.blurb}`,
      tone: "white",
    } : null);
    // The crowd hushes as the pitcher comes set — anticipation.
    sfx.crowdHush(true);
  }, []);

  const afterPlay = useCallback((betweenDur = 1.35) => {
    const e = engine.current;
    if (!e.state) return;
    if (e.mode === "timeattack" && e.timeExpired && !e.state.finished) {
      e.state = { ...e.state, finished: true };
    }
    if (e.state.finished) {
      finishGame();
    } else {
      e.phase = "between";
      e.phaseT = 0;
      e.betweenDur = betweenDur;
      // Your ball has landed: the PiP fades back in and his
      // at-bat plays out now, in full view — pitch in, swing,
      // contact, points. The gap stretches to fit his sequence
      // so the next pitch never interrupts it.
      setPipFaded(false);
      if (e.cpuPending && e.cpuSeqT < 0) {
        e.cpuSeqT = 0;
        e.cpuScored = false;
        e.betweenDur = Math.max(betweenDur, 2.2);
        setCpuLabel(e.cpuPending.kind === "frozen"
          ? `🧊 ${e.state.cpuName} frozen!`
          : `${e.state.cpuName} at bat…`);
      }
    }
    syncHud();
  }, [finishGame, syncHud]);

  /** Build the visual hit card from the resolved play. Called only
   *  once the ball has landed / left play (or the replay finished),
   *  never at contact. */
  const showHitCard = useCallback(() => {
    // The ball has landed / left play (or its flight was skipped):
    // its points join the score now, with the feedback card.
    engine.current.pendingScore = 0;
    setHitCardFading(false);
    const e = engine.current;
    const r = e.lastResult;
    const st = e.state;
    if (!st) return;
    if (!r || r.kind === "whiff") {
      setHitCard({
        icon: r ? "💨" : "👀",
        title: r ? "SWING & MISS" : "TAKEN",
        tone: "red", distanceFt: 0, exitMph: 0,
        timingMs: r?.timingMs ?? 0, quality: 0, points: 0,
        bonuses: st.lastBonuses, sprayDeg: 0,
      });
      return;
    }
    const homer = isHomer(r.kind);
    setHitCard({
      icon: e.critical?.critical ? "⚡"
        : r.hitsFloodlight ? "💡"
        : r.hitsJumbotron ? "📺"
        : r.hitsFoulPole ? "🚩"
        : r.kind === "monster" ? "🦖"
        : homer ? "💥"
        : r.kind === "foul" ? "↩️"
        : r.hitsWall ? "🧱" : "⚾",
      title: e.critical?.critical ? "CRITICAL!" : r.label.replace(/!+$/, "").toUpperCase(),
      tone: homer ? "gold" : r.kind === "foul" ? "red" : "white",
      distanceFt: r.distanceFt,
      exitMph: Math.round(r.exitMph),
      timingMs: r.timingMs,
      quality: r.quality,
      points: st.lastPoints,
      bonuses: e.pendingBonuses.length > 0 ? e.pendingBonuses : st.lastBonuses,
      sprayDeg: r.sprayDeg,
    });
    e.pendingBonuses = [];
  }, []);


  const resolvePlay = useCallback((result: SwingResult | null) => {
    const e = engine.current;
    if (!e.state) return;
    setSpecialHint(null);
    e.state = applySwing(e.state, result);
    e.lastResult = result;
    // Hold this ball's points out of the HUD total until it lands.
    e.pendingScore = result && result.kind !== "whiff" ? e.state.lastPoints : 0;
    if (isDuelLike(e.mode) && !e.state.finished) {
      // Queue the CPU's simulated at-bat. It does NOT run while
      // your ball is in the air (the PiP fades out for the flight
      // and he used to score unseen); afterPlay starts it once
      // your ball lands, and his points land at his visible
      // contact moment in the PiP.
      const before = e.state;
      const after = cpuAtBat(before);
      e.cpuPending = {
        kind: after.cpuLastKind || "whiff",
        points: after.cpuLastPoints,
      };
      e.cpuSeqT = -1;
      e.cpuScored = false;
      // Apply everything except the score now (freeze count etc.);
      // cpuScore + finished land at his contact.
      e.state = { ...after, cpuScore: before.cpuScore, finished: before.finished, won: before.won };
      e.state.cpuLastPoints = after.cpuLastPoints;
      e.state.cpuLastKind = after.cpuLastKind;
      setCpuLabel(`${after.cpuName} up next…`);
    }
    // A batted ball owns the screen: PiP fades away for the
    // flight/replay and returns when it lands (afterPlay).
    if (result && result.kind !== "whiff" && isDuelLike(e.mode)) {
      setPipFaded(true);
    }

    if (result && result.kind !== "whiff") {
      e.flight = launchFlight(result);
      e.standsCheered = false;
      e.wallCheered = false;
      e.trail = [];
      // One small chip, both speeds: pitch in, exit out. No extra
      // HUD furniture over the flight.
      if (e.pitch) {
        setPitchLabel(`${pitchSpeedMph(e.pitch)} mph pitch → ${Math.round(result.exitMph)} mph exit`);
      }
      e.phase = "flight";
      e.phaseT = 0;
      // Foul balls are the one skippable flight; say so. Fair balls
      // are watched until they fall.
      if (result.kind === "foul") {
        setBanner({ title: "FOUL", sub: "tap to skip", tone: "red" });
      }
      const homer = isHomer(result.kind);
      const perfect = Math.abs(result.timingMs) <= SWING.perfectTimingMs && result.quality >= SWING.perfectQuality;
      e.perfectTiming = perfect && homer;
      // Critical shot? Evaluated at contact so the callout, sting and
      // effects fire immediately — the player knows WHY the replay is
      // coming before the ball even lands (rules in critical.ts).
      const critical = evaluateCritical(result, {
        streak: e.state.streak,
        calledShotHit: e.state.lastCalledShotHit,
        cycleCompleted: e.state.lastCycleCompleted,
      });
      e.critical = critical;
      // Fast-paced flow: a critical homer goes straight into the
      // director replay at contact (below), then the ballcam
      // segment. Every other ball pans the batting camera toward
      // the landing spot and holds ~0.5 s there, so the result is
      // seen without a replay. Tap skips each segment.
      e.trackBall = false;
      e.followBall = !critical.critical;
      e.landingSpot = null;
      e.touchdownAt = -1;
      // No ball-follow cam. The normal batting camera twists toward
      // the ball's travel; only a fine-margin flight (wall top /
      // board / floodlight / pole genuinely in doubt) arms the
      // slow-mo ball cam for the last stretch. Criticals get the
      // director replay instead, never both.
      e.marginCam = !critical.critical && result.fineMargin
        ? { kind: result.fineMargin.kind, atRadialM: result.fineMargin.atRadialM, live: false }
        : null;
      e.pendingBonuses = critical.critical
        ? [{ label: "⚡ CRITICAL!", detail: critical.reasons[0] ?? "", points: 0 }, ...e.state.lastBonuses]
        : e.state.lastBonuses;
      const element = elementFor(profileRef.current?.slugger ?? DEFAULT_SLUGGER);
      if (critical.critical) {
        sfx.criticalSting(critical.tier);
        sfx.vibrate(critical.tier >= 3 ? [50, 40, 90] : [40, 30, 60]);
        e.shake = Math.max(e.shake, 6 + critical.tier * 3);
        ringBurst(
          ELEMENT_BURST[element] ?? ["#ffc61a"],
          18 + critical.tier * 8,
        );
      }
      if (homer && isItemBall(result.pitchType)) sfx.itemBallFx(result.pitchType);
      if (result.distanceFt > 330 && !homer) sfx.crowdGasp();
      // No result text at contact: feedback is the visual hit card,
      // after the ball lands. Only a tiny critical chip fires now so
      // the player knows a replay is coming (and why).
      setBanner(critical.critical ? {
        title: "⚡ CRITICAL!",
        sub: critical.reasons[0] ?? "",
        tone: "gold",
      } : null);
      // Crowd reacts to what actually happened: roar for a homer
      // (bigger with the combo), rising cheer for a deep drive or a
      // wall/board/pole hit, groan for a foul.
      sfx.crowdHush(false);
      if (homer) {
        // Sustained roar that keeps going through the flight and
        // banner — bigger for distance, combo, perfect, monster,
        // board/pole. Training stays a sparse practice park.
        const roarLevel = clamp(
          0.68 + (result.distanceFt - 380) / 420 + e.state.streak * 0.07 +
          (perfect ? 0.12 : 0) + (result.kind === "monster" ? 0.14 : 0) +
          (result.hitsJumbotron || result.hitsFloodlight || result.hitsFoulPole ? 0.08 : 0), 0.55, 1);
        if (e.mode === "training") sfx.crowdCheer(0.4, 2.2);
        else sfx.crowdRoar(roarLevel, 4.2 + roarLevel * 1.4);
        burst(0, 24, 118, ELEMENT_BURST[elementFor(profileRef.current?.slugger ?? DEFAULT_SLUGGER)] ?? ["#ffc61a"], 34, 12);
        if (result.kind === "monster" || e.state.streak >= 3) sfx.fireworksPop();
      } else if (result.kind === "foul") {
        sfx.crowdGroan();
      } else if (result.hitsWall) {
        sfx.crowdCheer(0.65);
      } else {
        sfx.crowdCheer(clamp(0.2 + result.distanceFt / 700, 0.2, 0.65));
      }
      if (critical.critical && e.mode !== "training" && !e.replayDone) {
        // Critical shot: director replay RIGHT at the hit, like the
        // original — no ballcam flight first. The replay re-runs
        // the swing slow-mo, then launches the ball through its
        // camera package. Tap skips it.
        e.replayDone = true;
        const pkg = pickReplayPackage(e.lastReplayPackageId, result);
        e.replayPackage = pkg;
        e.lastReplayPackageId = pkg.id;
        setReplayInfo({
          name: pkg.name,
          reasons: critical.reasons,
          tier: critical.tier,
          exitMph: Math.round(result.exitMph),
        });
        e.flight = null;
        e.trail = [];
        e.replayT = 0;
        e.replayShot = 0;
        e.replayShotAt = 0;
        e.replayLaunched = false;
        e.replayFinalePlayed = false;
        setReplayDist(0);
        sfx.crowdSwell(true);
        e.swingT = 0;
        e.phase = "replay";
        e.phaseT = 0;
        setReplaying(true);
      }
    } else {
      sfx.crowdHush(false);
      sfx.crowdGroan();
      setBanner(null);
      e.pendingBonuses = e.state.lastBonuses;
      // Missed / taken: the ball follows its natural course into the
      // mitt and backstop — it never vanishes. Feedback card comes
      // after it settles, then the next pitch.
      e.phase = "miss";
      e.missT = e.phaseT;
      if (e.pitch) {
        // Continue from where the ball ACTUALLY is, at the speed it
        // is actually travelling. The old spawn reset it to the
        // plate at a crawl, so a late swing/take (ball already past
        // the plate) visibly replayed a few frames near the hit
        // point. Now it just follows its arc off screen: through
        // the plate, dirt bounce, backstop, roll.
        const t = clamp(e.phaseT / e.pitch.flightTime, 0, 1.34);
        const pos = pitchPosition(e.pitch, t);
        const ahead = pitchPosition(e.pitch, Math.min(1.4, t + 0.02));
        const dtPos = 0.02 * e.pitch.flightTime;
        e.missBall = {
          x: pos.x * 0.74,
          y: 0.55 + pos.y * 0.8,
          z: FIELD.moundZ * (1 - t) + 0.4 * t,
          vx: ((ahead.x - pos.x) * 0.74) / dtPos,
          vy: ((ahead.y - pos.y) * 0.8) / dtPos,
          vz: (0.4 - FIELD.moundZ) / e.pitch.flightTime,
          age: 0,
          caught: false, catchAge: 0,
        };
        // Taken pitch: the ball already settled into the keeper's
        // mitt during the late-swing grace — spawn it there, not
        // past him at the backstop.
        if (t > 1.02 && Math.abs(e.pitch.targetX) <= 1.15) {
          e.missBall.caught = true;
          e.missBall.catchAge = 0.2;
          e.missBall.x = clamp(e.pitch.targetX * 0.74, -0.55, 0.55);
          e.missBall.y = 0.55 + clamp(e.pitch.targetY, -0.1, 1.1) * 0.8;
          e.missBall.z = -0.38;
          e.missBall.vx = 0; e.missBall.vy = 0; e.missBall.vz = 0;
          e.keeperCatchAt = e.time - 0.2;
        }
      }
      e.phaseT = 0;
    }
    syncHud();
  }, [burst, ringBurst, syncHud]);

  const swing = useCallback((atMs: number = performance.now()) => {
    const e = engine.current;
    sfx.ensureAudio();
    if (screenRef.current !== "game") return;
    if (e.phase === "replay") {
      // The tap that produced the critical hit must never skip its
      // own replay on release/click. After a short grace, tap skips.
      if (e.replayT < 0.75) return;
      // Tap skips the replay, straight to the feedback card.
      e.replayShot = -1;
      e.swingT = -1;
      setReplaying(false);
      setBanner(null);
      showHitCard();
      afterPlay(1.5);
      return;
    }
    if (e.phase === "flight") {
      // Only foul balls are skippable. A fair ball is watched until
      // it falls: tap during fair flight (margin slow-mo included)
      // does nothing.
      if (e.lastResult?.kind !== "foul") return;
      e.flight = null;
      e.replayDone = true;
      e.marginCam = null;
      e.trackBall = false;
      e.followBall = false;
      e.landingSpot = null;
      setBanner(null);
      showHitCard();
      afterPlay(1.1);
      return;
    }
    // Swing anytime, never blocked: between pitches, during the
    // windup, after a miss — the bat always swings. A windup swing
    // is judged when the pitch is released: if the barrel crosses
    // the plate as the ball arrives, that's real contact.
    if (e.phase !== "pitch" || !e.pitch) {
      if (e.swingT >= 0 && e.swingT < 0.35) return; // mid-arc already
      e.swingT = 0;
      sfx.swingWhoosh();
      if (e.phase === "windup") e.earlySwingAt = atMs;
      return;
    }
    if (e.pending) {
      // Result already decided; still let him swing again freely.
      if (e.swingT < 0 || e.swingT > 0.35) { e.swingT = 0; sfx.swingWhoosh(); }
      return;
    }
    if (e.swingT >= 0 && e.swingT < 0.35) return;
    const p = profileRef.current;
    // Timing is measured from the tap (touch taps report their touch-down
    // time, so drag-aim latency doesn't make every swing late), plus half
    // the swing's travel to the contact point.
    const timingSec = (atMs - e.pitchStartAt) / 1000 + 0.07 - e.pitch.flightTime;
    e.swingT = 0;
    sfx.swingWhoosh();
    if (timingSec < -SWING.timingWindowSec * 1.35) {
      // Way early: bat whistles through empty air, ball still
      // coming — swing again when it arrives. Never a dead button.
      return;
    }
    e.pending = resolveSwing({
      aimX: e.aimX,
      aimY: e.aimY,
      timingSec,
      power: p?.power ?? 10,
      contact: p?.contact ?? 12,
      pitch: e.pitch,
      stadium: stadiumRef.current,
    });
    // The result lands when the barrel reaches the plate (~110 ms into
    // the swing) — see the frame loop. Until then the ball keeps coming
    // and meets the bat, instead of teleporting into flight.
  }, [afterPlay, showHitCard]);

  const callShot = useCallback((dir: -1 | 0 | 1) => {
    const e = engine.current;
    if (!e.state) return;
    const next = e.state.calledShot === dir ? null : dir;
    e.state = setCalledShot(e.state, next);
    setCalledShotUi(next);
    if (next !== null && (e.phase === "between" || e.phase === "windup")) {
      e.pointUntil = e.time + 0.75; // batter points the bat at the call
    }
    sfx.ensureAudio();
    sfx.uiBlip();
    syncHud();
  }, [syncHud]);

  const startMode = useCallback((
    mode: ModeId,
    opts?: { difficulty?: DuelDifficultyId; careerStage?: number },
  ) => {
    sfx.ensureAudio();
    sfx.uiBlip();
    setPreview(null);
    setMenuPanel("modes");
    // Stands fill by mode: sparse practice park for Training,
    // moderate Classic, full house for the rest.
    sfx.setCrowdDensity(mode === "training" ? 0.1 : mode === "classic" ? 0.55 : 1);
    const e = engine.current;
    e.mode = mode;
    e.pitcher = PITCHERS[Math.floor(Math.random() * PITCHERS.length)] ?? (PITCHERS[0] as Pitcher);
    e.pitchesThrown = 0;
    e.critical = null;
    setPitcherUi(e.pitcher);
    const slugger = profileRef.current?.slugger ?? DEFAULT_SLUGGER;
    const effects = activeSets(slugger).filter((x) => x.active).map((x) => x.set.id);
    // Duel difficulty / career opponent config (play-again reuses
    // the current config when no fresh pick is passed).
    let duelConfig: Parameters<typeof newModeState>[2];
    if (mode === "duel") {
      e.duelDifficulty = opts?.difficulty ?? e.duelDifficulty;
      const d = duelDifficultyById(e.duelDifficulty);
      e.pitchDifficulty = d.pitchDifficulty;
      duelConfig = {
        target: d.target, cpuName: `CPU · ${d.name}`,
        cpuSkill: d.cpuSkill, difficultyId: d.id,
      };
      setCpuLabel(`CPU · ${d.name} — first to ${d.target}`);
    } else if (mode === "career") {
      e.careerStage = opts?.careerStage ?? Math.max(0, e.careerStage);
      const opp = CAREER_OPPONENTS[e.careerStage] ?? CAREER_OPPONENTS[0] as CareerOpponent;
      e.pitchDifficulty = opp.pitchDifficulty;
      duelConfig = {
        target: opp.target, cpuName: opp.name,
        cpuSkill: opp.cpuSkill, careerStage: e.careerStage,
      };
      setCpuLabel(`${opp.title} ${opp.name} — first to ${opp.target}`);
    }
    e.cpuSeqT = -1;
    e.cpuScored = false;
    e.cpuPending = null;
    setPipFaded(false);
    e.timeExpired = false;
    e.missBall = null;
    setTimeLeftUi(mode === "timeattack" ? SCORING.timeAttackSec : null);
    e.state = newModeState(mode, effects, duelConfig);
    setHitCard(null);
    e.recorded = false;
    e.particles = [];
    e.flight = null;
    e.pending = null;
    e.swingT = -1;
    e.boardFlash = 0;
    e.floodlightFlash = 0;
    e.poleFlash = 0;
    setAward(null);
    setCalledShotUi(null);
    setNotice("");
    setScreen("game");
    syncHud();
    // Let the camera settle into the box, then first pitch.
    e.phase = "between";
    e.phaseT = -0.3;
  }, [syncHud]);

  const exitGame = useCallback(() => {
    const e = engine.current;
    if (e.state && (e.mode === "training" ? e.state.swings > 0 : true) && !e.state.finished) {
      // Leaving early still banks what you earned.
      e.state = { ...e.state, finished: true };
      finishGame();
    } else {
      e.phase = "idle";
      sfx.setCrowdDensity(0.35);
      setScreen("menu");
    }
  }, [finishGame]);

  // ---- frame loop -----------------------------------------------------
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const renderer = new Renderer(canvas, pipCanvasRef.current);
    rendererRef.current = renderer;
    renderer.onModelsReady = () => setModelsReady(true);
    if (renderer.modelsReady) setModelsReady(true);
    renderer.resize();
    const onResize = () => renderer.resize();
    window.addEventListener("resize", onResize);

    let raf = 0;
    let last = performance.now();
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      try {
        const rawDt = Math.min(0.05, (now - last) / 1000);
        last = now;
        const e = engine.current;
        const frozen = now < e.hitStopUntil;
        const dt = frozen ? 0 : rawDt;
        e.time += rawDt;
        e.shake = Math.max(0, e.shake - rawDt * 26);
        // Displayed aim chases the input target with a fast damped
        // follow: pointer/tilt jitter never reaches the reticle,
        // camera parallax or swing judgement, with no laggy feel.
        const aimK = 1 - Math.exp(-rawDt * 18);
        e.aimBaseX += (clamp(e.aimTX, -AIM_LIMITS.x, AIM_LIMITS.x) - e.aimBaseX) * aimK;
        e.aimBaseY += (clamp(e.aimTY, AIM_LIMITS.yMin, AIM_LIMITS.yMax) - e.aimBaseY) * aimK;
        // Control is aim steadiness. Base Control has a smooth,
        // readable wobble on both tilt and swipe; upgrades shrink
        // it toward a locked reticle. It never widens the bat or
        // timing window. Swing judgement uses this displayed aim.
        const control = profileRef.current?.contact ?? 10;
        const wobbleAmp = clamp(0.034 * Math.exp(-(control - 10) * 0.075), 0.006, 0.045);
        const wobbling = screenRef.current === "game" &&
          (e.phase === "between" || e.phase === "windup" || e.phase === "pitch");
        const wt = e.time;
        const wobX = wobbling
          ? (Math.sin(wt * 5.1) * 0.62 + Math.sin(wt * 8.3 + 1.7) * 0.38) * wobbleAmp
          : 0;
        const wobY = wobbling
          ? (Math.cos(wt * 4.3 + 0.6) * 0.65 + Math.sin(wt * 7.1) * 0.35) * wobbleAmp * 0.72
          : 0;
        e.aimX = clamp(e.aimBaseX + wobX, -AIM_LIMITS.x, AIM_LIMITS.x);
        e.aimY = clamp(e.aimBaseY + wobY, AIM_LIMITS.yMin, AIM_LIMITS.yMax);

        // particles always integrate in real time; strong drag so
        // sparks punch out then hang for a beat before dropping
        const drag = Math.exp(-rawDt * 2.6);
        for (const p of e.particles) {
          p.life -= rawDt;
          p.vx *= drag; p.vz *= drag;
          p.vy = p.vy * drag - p.gravity * rawDt;
          p.angle += p.spin * rawDt;
          p.x += p.vx * rawDt; p.y += p.vy * rawDt; p.z += p.vz * rawDt;
          if (p.y < 0.1) { p.y = 0.1; p.vy *= -0.35; }
        }
        let pw = 0;
        for (let pr = 0; pr < e.particles.length; pr++) {
          const pp = e.particles[pr];
          if (pp && pp.life > 0) e.particles[pw++] = pp;
        }
        e.particles.length = pw;
        // Hit-stop freezes the swing/pitcher clocks with the ball:
        // advancing them on rawDt moved the batter through the
        // frozen contact moment (post-hit jank).
        if (e.swingT >= 0 && e.phase !== "replay") {
          e.swingT += dt;
          if (e.swingT > 1.25) e.swingT = -1;
        }
        if (e.pitcherT >= 0) {
          // Pose timeline is tempo-normalised: Heat's high kick takes
          // longer, Sidewinder is quick to the plate.
          e.pitcherT += dt / e.pitcher.tempo;
          if (e.pitcherT > 1.7) e.pitcherT = -1;
        }
        if (e.customizeSwingT >= 0) {
          e.customizeSwingT += rawDt;
          if (e.customizeSwingT > 1.72) e.customizeSwingT = -1;
        }
        if (e.missBall && dt > 0) {
          const b = e.missBall;
          b.age += dt;
          if (b.caught) {
            // Settled in the keeper's mitt. No throw back: the ball
            // stays in the glove and the next pitch brings a fresh
            // one to the mound.
            b.catchAge += dt;
            const gx = clamp((e.pitch?.targetX ?? 0) * 0.74, -0.55, 0.55);
            const gy = 0.55 + clamp(e.pitch?.targetY ?? 0.5, -0.1, 1.1) * 0.8;
            const settle = Math.min(1, dt * 18);
            b.x += (gx - b.x) * settle;
            b.y += (gy - b.y) * settle;
            b.z += (-0.38 - b.z) * settle;
            if (b.catchAge > 1.15) e.missBall = null;
          } else {
            b.vy -= 9.8 * dt;
            b.x += b.vx * dt; b.y += b.vy * dt; b.z += b.vz * dt;
            // Keeper catches anything within his reach behind the
            // plate — missed balls no longer hit the wall and
            // roll back. Only wild ones get past him.
            if (b.vz < 0 && b.z <= -0.38 &&
                Math.abs(b.x) <= 0.85 && b.y >= 0.15 && b.y <= 1.7) {
              b.caught = true;
              b.catchAge = 0;
              b.z = -0.38;
              b.vx = 0; b.vy = 0; b.vz = 0;
              e.keeperCatchAt = e.time;
              sfx.mittPop();
            } else {
              const R = 0.11;
              if (b.y < R) {
                b.y = R;
                if (b.vy < -1.1) {
                  b.vy = -b.vy * 0.42; // dirt bounce
                  b.vx *= 0.82; b.vz *= 0.78;
                  sfx.ballBounce(Math.min(1, Math.abs(b.vy) / 4));
                } else {
                  b.vy = 0; // rolling: friction bleeds speed
                  const fr = Math.max(0, 1 - 2.6 * dt);
                  b.vx *= fr; b.vz *= fr;
                }
              }
              if (b.z < -6.4) { b.z = -6.4; b.vz = Math.abs(b.vz) * 0.32; b.vx *= 0.7; } // backstop net
              if (Math.abs(b.x) > 5.5) { b.x = Math.sign(b.x) * 5.5; b.vx *= -0.3; }
              if (b.age > 3.4) e.missBall = null;
            }
          }
        }
        // CPU simulated at-bat, played out in the PiP after your
        // ball lands: pitch in (0-0.56), swing from 0.45, contact
        // and points at 0.56, ball out to the wall. Nothing scores
        // off-screen any more.
        if (screenRef.current === "game" && e.state && dt > 0) {
          if (e.cpuSeqT >= 0 && e.cpuPending) {
            const prev = e.cpuSeqT;
            e.cpuSeqT += dt;
            const kind = e.cpuPending.kind;
            if (kind !== "frozen" && prev < 0.45 && e.cpuSeqT >= 0.45) {
              sfx.swingWhoosh();
            }
            if (kind !== "frozen" && !e.cpuScored && e.cpuSeqT >= 0.56) {
              e.cpuScored = true;
              if (kind === "homer" || kind === "hit") {
                sfx.batCrack(kind === "homer" ? 0.8 : 0.5, kind);
              } else {
                sfx.mittPop();
              }
              // No points yet: his score lands when his ball does.
              setCpuLabel(kind === "homer"
                ? `💥 ${e.state.cpuName} crushes it…`
                : kind === "hit"
                  ? `⚾ ${e.state.cpuName} puts it in play…`
                  : `💨 ${e.state.cpuName} whiffs`);
            }
            const seqDur = kind === "frozen" ? 1.05
              : kind === "whiff" ? 1.55 : 2.0;
            if (e.cpuSeqT >= seqDur) {
              const pts = e.cpuPending.points;
              if (pts > 0) {
                e.state = { ...e.state, cpuScore: e.state.cpuScore + pts };
                if (e.state.cpuScore >= e.state.target && !e.state.finished) {
                  e.state = { ...e.state, finished: true, won: false };
                }
                setCpuLabel(`${kind === "homer" ? "💥" : "⚾"} ${e.state.cpuName} +${pts}`);
                syncHud();
              }
              e.cpuSeqT = -1;
              e.cpuPending = null;
              // He reached the target on that swing: the result
              // lands after his ball does, not mid-flight.
              if (e.state.finished && !e.recorded) finishGame();
            }
          }
          // Time Attack clock.
          if (e.mode === "timeattack" && !e.state.finished && e.phase !== "idle") {
            e.state.timeLeft -= dt;
            const ceil = Math.max(0, Math.ceil(e.state.timeLeft));
            setTimeLeftUi((prev) => (prev === ceil ? prev : ceil));
            if (e.state.timeLeft <= 0 && !e.timeExpired) {
              e.timeExpired = true;
              setBanner({ title: "⏱ TIME!", tone: "gold" });
              if (e.phase === "between" || e.phase === "windup") {
                e.state = { ...e.state, finished: true };
                finishGame();
              }
            }
          }
        }
        if (e.poseFreeze) {
          e.swingT = e.poseFreeze.swingT;
          e.pitcherT = e.poseFreeze.pitcherT;
          e.time = e.poseFreeze.time;
          e.shake = 0;
        }
        e.boardFlash = Math.max(0, e.boardFlash - rawDt * 1.7);
        e.floodlightFlash = Math.max(0, e.floodlightFlash - rawDt * 1.5);
        e.poleFlash = Math.max(0, e.poleFlash - rawDt * 1.4);
        e.contactFlash = Math.max(0, e.contactFlash - rawDt * 3.4);

        if (screenRef.current === "game" && e.state && dt > 0) {
          e.phaseT += dt;
          switch (e.phase) {
            case "between":
              // Feedback card stays up for this beat, then next pitch.
              if (e.phaseT > e.betweenDur) startPitch();
              break;
            case "idle":
              break;
            case "miss": {
              // Ball continues into the mitt/backstop (scene renders
              // it from missT); card after it settles.
              e.missT += dt;
              if (e.phaseT > 1.15) {
                showHitCard();
                afterPlay(e.mode === "training" ? 1.6 : 1.0);
              }
              break;
            }
            case "windup":
              e.windupT = clamp(e.phaseT / e.windupDur, 0, 1);
              if (e.phaseT >= e.windupDur) {
                e.phase = "pitch";
                e.phaseT = 0;
                e.windupT = -1;
                e.pitchStartAt = now;
                if (e.earlySwingAt > 0 && e.pitch && !e.pending) {
                  // Barrel crossed during the windup: contact from
                  // the ball's arc vs swing timing/position.
                  const timingSec = (e.earlySwingAt - now) / 1000 + 0.07
                    - e.pitch.flightTime;
                  if (Math.abs(timingSec) <= SWING.timingWindowSec * 1.35) {
                    const p = profileRef.current;
                    e.pending = resolveSwing({
                      aimX: e.aimX, aimY: e.aimY, timingSec,
                      power: p?.power ?? 10, contact: p?.contact ?? 12,
                      pitch: e.pitch, stadium: stadiumRef.current,
                    });
                  }
                  e.earlySwingAt = 0;
                }
                if (e.pitch && isItemBall(e.pitch.type)) sfx.specialCue(e.pitch.type);
                if (e.pitch) setPitchLabel(isItemBall(e.pitch.type) ? `${PITCH_LABEL[e.pitch.type].split(" — ")[0]} · ${pitchSpeedMph(e.pitch)} mph` : `${pitchSpeedMph(e.pitch)} mph`);
              }
              break;
            case "pitch": {
              const pending = e.pending;
              // Contact resolves at bat-ball meeting; a whiff resolves
              // when the ball crosses the plate — even if the swing
              // animation already finished (early swing on a slow
              // pitch used to deadlock here: ball frozen at the plate,
              // spinning like a globe, forever).
              if (pending && ((pending.kind !== "whiff" && e.swingT >= 0.11) ||
                  (e.pitch !== null && e.phaseT >= e.pitch.flightTime * 0.99))) {
                e.pending = null;
                if (pending.kind !== "whiff") {
                  sfx.batCrack(Math.max(0.12, pending.quality), pending.kind);
                  e.shake = pending.quality > 0.72 ? FEEL.shakeOnBarrel : FEEL.shakeOnHit;
                  // Contact flash + hit-stop + haptic thump, all scaled
                  // by how well it was barrelled.
                  e.contactFlash = 0.35 + pending.quality * 0.65;
                  if (pending.quality > 0.72) {
                    e.hitStopUntil = performance.now() + SWING.hitStopMs;
                    sfx.vibrate(FEEL.vibrateBarrelMs);
                  } else {
                    sfx.vibrate(FEEL.vibrateHitMs);
                  }
                  // Sparks burst from where bat met ball (the aim
                  // point), scaled by contact quality; a barrelled
                  // hit also throws a shockwave ring.
                  const contactX = e.aimX * 0.74;
                  const contactY = 0.55 + e.aimY * 0.8;
                  const burstCols =
                    ELEMENT_BURST[elementFor(profileRef.current?.slugger ?? DEFAULT_SLUGGER)] ?? ["#ffc61a"];
                  burst(contactX, contactY, 0.3, burstCols,
                    Math.round(12 + pending.quality * 34), 3 + pending.quality * 4.5, 3.2);
                  if (pending.quality > 0.72) {
                    ringBurst(burstCols, Math.round(10 + pending.quality * 12), contactX, contactY);
                  }
                } else {
                  sfx.mittPop();
                }
                setCalledShotUi(null);
                resolvePlay(pending);
              } else if (!pending && e.pitch &&
                  e.phaseT > e.pitch.flightTime + SWING.timingWindowSec) {
                // Taken pitch resolves only after the full late-swing
                // grace: the button never feels disabled while the
                // ball is still hittable past the plate.
                sfx.mittPop();
                setCalledShotUi(null);
                resolvePlay(null);
              }
              break;
            }
            case "flight":
            case "replay": {
              // Replay director timeline (real seconds): close-up slow-mo
              // contact, then quick cuts — side fast-pan, low hero,
              // behind-the-board finale. Tap skips at any point.
              // Tracked balls play at natural speed; ordinary hits
              // resolve ~50% faster so the next pitch comes quickly.
              let stepScale: number = e.trackBall ? FEEL.flightTimeScale : 1.45;
              if (e.phase === "flight" && e.marginCam && e.flight) {
                // Fine-margin moment: well before the ball reaches
                // the wall/board/pole/floodlight, cut to the close
                // ball cam that follows it in at full speed — the
                // anticipation stretch. Slow motion itself engages
                // only for the last 5% of the travel, so the
                // will-it-or-won't-it beat is brief and earned.
                const radial = Math.hypot(e.flight.x, e.flight.z);
                if (!e.marginCam.live && radial > e.marginCam.atRadialM - 38
                    && e.touchdownAt < 0) {
                  e.marginCam.live = true;
                  e.trackBall = true;
                  e.followBall = false;
                  setBanner({
                    title: e.marginCam.kind === "wall" ? "WILL IT CARRY?"
                      : e.marginCam.kind === "pole" ? "OFF THE POLE?"
                      : e.marginCam.kind === "board" ? "OFF THE BOARD?"
                      : "OFF THE FLOODLIGHT?",
                    sub: e.lastResult
                      ? `${Math.round(e.lastResult.exitMph)} mph off the bat`
                      : undefined,
                    tone: "gold",
                  });
                }
                if (e.marginCam.live && e.touchdownAt < 0) {
                  // Slow-mo only in the last 5% of travel: full
                  // speed until radial crosses 95% of the target
                  // distance, then dilate hard to the moment.
                  const slowFrom = e.marginCam.atRadialM * 0.95;
                  if (radial > slowFrom) {
                    const closeness = clamp(
                      (radial - slowFrom) / Math.max(1, e.marginCam.atRadialM - slowFrom), 0, 1);
                    stepScale = 0.62 - closeness * 0.36; // 0.62 -> 0.26
                  }
                }
              }
              if (e.phase === "replay") {
                const pkg = e.replayPackage;
                e.replayT += rawDt;
                // Director replay, three close angles on the same
                // hit: each shot re-runs the slow-mo swing into
                // the contact freeze from its own camera, the
                // contact effect firing at the hit point as each
                // freeze begins. The final angle lets the ball
                // tear away with its trail, then play resumes.
                const cams = pkg?.cams ?? ["orbit", "lowHero", "crane"] as ReplayCam[];
                const durations = cams.map(replayShotDuration);
                let shot = 0;
                let shotStart = 0;
                while (shot < 2 && e.replayT >= shotStart + (durations[shot] ?? 1.15)) {
                  shotStart += durations[shot] ?? 1.15;
                  shot += 1;
                }
                const shotT = e.replayT - shotStart;
                const cam = cams[shot] ?? "orbit";
                const finale = isFinaleCam(cam);
                if (shot !== e.replayShot) {
                  e.replayShot = shot;
                  e.replayShotAt = shotStart;
                  e.replayLaunched = false;
                  e.flight = null;
                  e.trail = [];
                  sfx.swingWhoosh();
                }
                // Contact angles re-run the swing into a freeze.
                // Finale angles cut in at contact, hold briefly,
                // then release near full speed so board/crowd/
                // crane/pole cameras see the ball arrive.
                const CONTACT_AT = finale ? 0.18 : 0.45;
                const FREEZE_END = finale ? 0.34 : 0.8;
                e.swingT = shotT < CONTACT_AT
                  ? 0.11 - (1 - shotT / CONTACT_AT) * 0.08
                  : shotT < FREEZE_END
                    ? 0.11
                    : 0.11 + 0.5 * (1 - Math.exp(-(shotT - FREEZE_END) * 2.2));
                if (!e.replayLaunched && shotT >= CONTACT_AT && e.lastResult) {
                  e.replayLaunched = true;
                  e.flight = launchFlight(e.lastResult);
                  e.trail = [];
                  sfx.batCrack(1, e.lastResult?.kind ?? "homer");
                  if (shot === 0) sfx.crowdGasp();
                  e.shake = Math.max(e.shake, 4);
                  e.contactFlash = 1;
                  const at = rendererRef.current?.contactScreen() ?? { x: 42, y: 56 };
                  setContactFx({ id: Date.now() + shot, x: at.x, y: at.y });
                }
                stepScale = shotT < FREEZE_END ? 0.015
                  : finale ? 0.92
                  : shot === 2 ? 0.42 : 0.1;
                if (e.flight) {
                  const d = Math.round(Math.hypot(e.flight.x, e.flight.z) * 3.281);
                  setReplayDist((prev) => (Math.abs(prev - d) >= 2 ? d : prev));
                }
                if (e.replayT >= (pkg?.contactHold ?? 3.85) && e.lastResult) {
                  // Hand back to play: normal behind-batter camera
                  // twists toward the ball's travel at full speed,
                  // trail drawing behind it.
                  e.phase = "flight";
                  e.phaseT = 0;
                  e.flight = launchFlight(e.lastResult);
                  e.trail = [];
                  e.followBall = true;
                  e.trackBall = false;
                  e.marginCam = null;
                  e.landingSpot = null;
                  e.touchdownAt = -1;
                  e.standsCheered = false;
                  e.wallCheered = false;
                  e.replayShot = -1;
                  setReplaying(false);
                  setBanner(null);
                }
              }
              // Ease time dilation between regimes (ordinary 1.45x,
              // tracked 1x, margin slow-mo): an instant stepScale
              // change is a visible speed jump mid-arc. Replay cuts
              // stay instant — those are director edits, not physics.
              if (e.phase === "flight") {
                const k = 1 - Math.exp(-dt * 7);
                e.stepScaleCur += (stepScale - e.stepScaleCur) * k;
                e.stepScaleCur = clamp(e.stepScaleCur, 0.2, 1.6);
                stepScale = e.stepScaleCur;
              } else {
                e.stepScaleCur = stepScale;
              }
              if (e.flight) {
                e.flight = stepFlight(e.flight, dt * stepScale, stadiumRef.current);
                // Ball trail: record the flight path for the
                // renderer's ribbon. (It went away when this push
                // was dropped — the ribbon was drawing an empty
                // array.) Spacing guard keeps slow-mo/replay freeze
                // from stacking points; cap keeps the tail bounded.
                // Evenly spaced trail points (interpolated along
                // the segment): per-frame pushes made spacing
                // depend on frame rate and ball speed, so the
                // ribbon bunched and stretched — visible jank.
                const lastTrail = e.trail[e.trail.length - 1];
                if (!lastTrail) {
                  e.trail.push({ x: e.flight.x, y: e.flight.y, z: e.flight.z });
                } else {
                  const segLen = Math.hypot(
                    e.flight.x - lastTrail.x,
                    e.flight.y - lastTrail.y,
                    e.flight.z - lastTrail.z);
                  const steps = Math.floor(segLen / 0.55);
                  for (let si = 1; si <= steps; si++) {
                    const u = (si * 0.55) / segLen;
                    e.trail.push({
                      x: lastTrail.x + (e.flight.x - lastTrail.x) * u,
                      y: lastTrail.y + (e.flight.y - lastTrail.y) * u,
                      z: lastTrail.z + (e.flight.z - lastTrail.z) * u,
                    });
                  }
                  if (e.trail.length > 72) e.trail.splice(0, e.trail.length - 72);
                }
                const ev = e.flight.event;
                // A ball can bounce off the seats INTO a board — that
                // thuds physically, but only the scored target hit
                // (direct flight, as simulated) flashes/pays/cheers.
                const scoredBoard = e.lastResult?.hitsJumbotron === true &&
                  e.lastResult.boardIndex === e.flight.eventBoardIndex;
                const scoredFlood = e.lastResult?.hitsFloodlight === true &&
                  e.lastResult.floodlightIndex === e.flight.eventFloodlightIndex;
                if (ev === "board") {
                  // One thud + one cheer + flash on the struck board.
                  // (Stacking organ+roar+fireworks+46 particles here
                  // was the stutter.)
                  sfx.boardThud();
                  if (scoredBoard) {
                    e.boardFlash = 1;
                    e.boardFlashIndex = e.flight.eventBoardIndex;
                    e.shake = Math.max(e.shake, 4);
                    if (e.phase === "flight") sfx.crowdCheer(0.85, 2.2);
                    sfx.vibrate([40, 30, 60]);
                    burst(e.flight.x, e.flight.y, e.flight.z, ["#ffc61a", "#f8fafc", "#60a5fa"], 24, 8);
                  }
                } else if (ev === "floodlight") {
                  sfx.floodlightZap();
                  if (scoredFlood) {
                    e.floodlightFlash = 1;
                    e.floodlightFlashIndex = e.flight.eventFloodlightIndex;
                    e.shake = Math.max(e.shake, 5);
                    if (e.phase === "flight") sfx.crowdCheer(0.95, 2.6);
                    sfx.vibrate([50, 30, 80]);
                    burst(e.flight.x, e.flight.y, e.flight.z, ["#fff3c4", "#ffd23e", "#f8fafc"], 30, 9);
                  }
                } else if (ev === "pole") {
                  sfx.poleClang();
                  if (e.lastResult?.hitsFoulPole) {
                    e.poleFlash = 1;
                    if (e.phase === "flight") sfx.crowdCheer(0.8, 2);
                    sfx.vibrate([30, 20, 50]);
                    burst(e.flight.x, e.flight.y, e.flight.z, ["#facc15", "#f8fafc"], 20, 7);
                  }
                } else if (ev === "wall") {
                  sfx.wallThud();
                  if (e.phase === "flight" && !e.wallCheered) {
                    e.wallCheered = true;
                    sfx.crowdCheer(0.5);
                  }
                  burst(e.flight.x, e.flight.y, e.flight.z, ["#a7f3d0", "#f8fafc"], 12, 5);
                } else if (ev === "stands") {
                  // Ball now bounces/rolls through the seats — cheer
                  // Gold sparks once, not on every seat bounce.
                  if (e.phase === "flight" && !e.standsCheered) {
                    e.standsCheered = true;
                    sfx.crowdCheer(0.7, 2);
                    burst(e.flight.x, e.flight.y + 3, e.flight.z,
                      ["#ffc61a", "#fff3c4", "#f8fafc"], 22, 8, 1.6);
                  }
                }
              }
              // Touchdown: first surface the ball meets (seats,
              // wall, board, turf). No ring/ripple/burst on
              // landing — the camera settle + hold clock only.
              if (e.phase === "flight" && e.flight && e.touchdownAt < 0) {
                const f = e.flight;
                const ev2 = f.event;
                if (f.landed || f.bounces > 0 ||
                    ev2 === "stands" || ev2 === "wall" || ev2 === "board" ||
                    ev2 === "pole" || ev2 === "floodlight" ||
                    (f.vy < 0 && f.y < 0.55 && e.phaseT > 0.35)) {
                  e.touchdownAt = e.phaseT;
                  e.landingSpot = { x: f.x, y: Math.max(0, f.y - 0.2), z: f.z };
                  // Touchdown: the held-back points land with the ball.
                  if (e.pendingScore !== 0) { e.pendingScore = 0; syncHud(); }
                }
              }
              if (e.phase === "flight") {
                const r0 = e.lastResult;
                // Every ball is followed to touchdown, held ~0.5 s
                // on the landing spot, then the next pitch. Caps
                // only guard a ball that never settles.
                const held = e.touchdownAt >= 0 &&
                  e.phaseT - e.touchdownAt >= (e.trackBall ? 0.9 : 0.5);
                const done = !e.flight || held ||
                  e.phaseT > (e.trackBall ? 7.2 : r0?.kind === "foul" ? 3.4 : 5.4);
                if (done) {
                  const r = e.lastResult;
                  const wantsReplay = r !== null && !e.replayDone &&
                    e.mode !== "training" && // Training: no action replay
                    (e.critical?.critical ?? false);
                  if (wantsReplay && r) {
                    e.replayDone = true;
                    const pkg = pickReplayPackage(e.lastReplayPackageId, r);
                    e.replayPackage = pkg;
                    e.lastReplayPackageId = pkg.id;
                    setReplayInfo({
                      name: pkg.name,
                      reasons: e.critical?.reasons ?? [],
                      tier: e.critical?.tier ?? 1,
                      exitMph: Math.round(r.exitMph),
                    });
                    e.flight = null;
                    e.trail = [];
                    e.replayT = 0;
                    e.replayShot = 0;
                    e.replayShotAt = 0;
                    e.replayLaunched = false;
                    e.replayFinalePlayed = false;
                    setReplayDist(0);
                    sfx.swingWhoosh();
                    sfx.crowdSwell(true);
                    e.swingT = 0;
                    e.phase = "replay";
                    e.phaseT = 0;
                    setReplaying(true);
                    setBanner({
                      title: "⚡ REPLAY",
                      sub: pkg.name,
                      tone: "gold",
                    });
                  } else {
                    // Ball has landed / left play: feedback card now.
                    setBanner(null);
                    showHitCard();
                    afterPlay(e.mode === "training" ? 1.2 : e.trackBall ? 1.0 : 0.45);
                  }
                }
              }
              break;
            }
            default:
              break;
          }
        }

        const p = profileRef.current;
        // Preview override: the tapped item shows on the slugger
        // live, before any Gold Balls move. Hair/face previews hide
        // a full helmet so the hairstyle itself is visible.
        const baseSlugger = p?.slugger ?? DEFAULT_SLUGGER;
        const pv = screenRef.current === "customize" ? previewRef.current : null;
        const effectiveSlugger: Record<string, string> = pv
          ? { ...baseSlugger, [pv.category]: pv.id }
          : { ...baseSlugger };
        if (pv?.category === "jersey") delete effectiveSlugger.customJersey;
        if (pv?.category === "pants") delete effectiveSlugger.customPants;
        const draft = costumeDraftRef.current;
        if (draft && screenRef.current === "customize") {
          effectiveSlugger[draft.slot === "jersey" ? "customJersey" : "customPants"] =
            JSON.stringify(draft.design);
        }
        if (pv && ["hairStyle", "hairColor", "face", "facialHair", "glasses", "eyePatch"].includes(pv.category)
            && (effectiveSlugger.helmet ?? "").startsWith("helmet-")
            && effectiveSlugger.helmet !== "helmet-none") {
          effectiveSlugger.helmet = "helmet-none";
        }
        const look = lookFromSlugger(effectiveSlugger);
        const inGame = screenRef.current === "game" || screenRef.current === "result";
        let pitchBall: SceneState["pitchBall"] = null;
        if (inGame && e.phase === "pitch" && e.pitch) {
          const t = clamp(e.phaseT / e.pitch.flightTime, 0, 1.34);
          const pos = pitchPosition(e.pitch, t);
          pitchBall = { x: pos.x, y: pos.y, z: FIELD.moundZ * (1 - t) + 0.4 * t };
          // Past the plate the keeper takes it: the ball settles
          // into his mitt during the late-swing grace instead of
          // sailing to the backstop. Swinging stays unblocked.
          if (t > 1 && Math.abs(e.pitch.targetX) <= 1.15) {
            const k = clamp((t - 1) / 0.09, 0, 1);
            const ease = k * k * (3 - 2 * k);
            pitchBall = {
              x: pitchBall.x + (e.pitch.targetX - pitchBall.x) * ease,
              y: pitchBall.y + (e.pitch.targetY - pitchBall.y) * ease,
              z: pitchBall.z + (-0.38 - pitchBall.z) * ease,
            };
          }
        } else if (inGame && e.missBall && e.phase !== "windup" && e.phase !== "pitch") {
          // Missed/taken ball on its natural course: through the
          // plate, dirt bounce, backstop, roll (integrated above).
          pitchBall = {
            x: e.missBall.x / 0.74,
            y: (e.missBall.y - 0.55) / 0.8,
            z: e.missBall.z,
          };
        } else if (inGame && e.pitch &&
            (e.phase === "windup" || (e.phase === "between" && !e.missBall))) {
          // Placeholder coords only: ballInHand makes the renderer
          // seat the ball in the pitcher's throwing hand instead of
          // parking it floating at the release point. Between
          // pitches he simply holds it at the set.
          pitchBall = { x: e.pitch.releaseX, y: e.pitch.releaseY, z: FIELD.moundZ - 0.4 };
        }
        const s = e.state;
        const scene: SceneState = {
          look,
          camera: e.poseFreeze
            ? e.poseFreeze.camera
            : e.gripCam
            ? "grip"
            : screenRef.current === "customize"
            ? "customize"
            : !inGame
              ? "menu"
              : e.phase === "flight" && e.trackBall
                ? "flight"
                : e.phase === "replay"
                  ? "replay"
                  : "batting",
          time: e.time,
          aimX: e.aimX,
          aimY: e.aimY,
          showReticle: inGame && e.phase !== "flight" && e.phase !== "replay" && e.phase !== "miss",
          pitchBall,
          ballInHand: inGame && (e.phase === "windup" ||
            (e.phase === "between" && !e.missBall)),
          pitchType: e.pitch?.type ?? null,
          pitchT: e.missBall && e.phase !== "pitch" && e.phase !== "windup"
            ? 1 + e.missBall.age * 0.55
            : e.pitch && e.phase === "pitch"
            ? clamp(e.phaseT / e.pitch.flightTime, 0, 1.34)
            : 0,
          targetX: e.pitch?.targetX ?? 0,
          targetY: e.pitch?.targetY ?? 0.5,
          calledShot: s?.calledShot ?? null,
          pointing: e.time < e.pointUntil,
          flightBall: e.poseFreeze?.flightBall
            ?? (e.flight && (e.phase === "flight" || e.phase === "replay")
              ? { x: e.flight.x, y: e.flight.y, z: e.flight.z }
              : null),
          trail: e.poseFreeze?.flightBall
            ? Array.from({ length: 24 }, (_, i) => {
                const t = i / 23;
                const b = e.poseFreeze?.flightBall as { x: number; y: number; z: number };
                return {
                  x: b.x * t,
                  y: 1 + (b.y - 1) * t + Math.sin(t * Math.PI) * 9,
                  z: b.z * t,
                };
              })
            : e.trail,
          swingT: screenRef.current === "customize" ? e.customizeSwingT : e.swingT,
          pitcherT: e.pitcherT,
          boardFlash: e.boardFlash,
          boardFlashIndex: e.boardFlashIndex,
          floodlightFlash: e.floodlightFlash,
          floodlightFlashIndex: e.floodlightFlashIndex,
          trackBall: e.trackBall,
          followBall: e.phase === "flight" && e.followBall,
          landingSpot: e.phase === "flight" ? e.landingSpot : null,
          poleFlash: e.poleFlash,
          contactFlash: e.contactFlash,
          particles: e.particles,
          shake: e.shake,
          stadium: stadiumRef.current,
          replayShot: e.phase === "replay" ? e.replayShot : -1,
          replayCam: e.replayPackage?.cams[Math.max(0, Math.min(2, e.replayShot))] ?? "orbit",
          replayT: e.replayT,
          replayShotT: e.phase === "replay" ? Math.max(0, e.replayT - e.replayShotAt) : 0,
          replayShotDur: replayShotDuration(
            e.replayPackage?.cams[Math.max(0, Math.min(2, e.replayShot))] ?? "orbit"),
          pitcherLook: pitcherLookFrom(e.pitcher),
          pitcherHand: e.pitcher.hand,
          pitcherDelivery: e.pitcher.delivery,
          releaseYM: 0.9 + (e.pitch?.releaseY ?? e.pitcher.releaseY) * 1.5,
          customizeOrbit: e.customizeOrbit,
          customizePolar: e.customizePolar,
          customizeZoom: e.customizeZoom,
          customizePanX: e.customizePanX,
          customizePanY: e.customizePanY,
          batterHand: (effectiveSlugger.handedness === "hand-left" ? "L" : "R") as "R" | "L",
          combo: s?.streak ?? 0,
          element: elementFor(effectiveSlugger),
          crowdDensity: screenRef.current === "game" || screenRef.current === "result"
            ? e.mode === "training" ? 0.18 : e.mode === "classic" ? 0.78 : 1
            : screenRef.current === "customize" ? 0.25 : 0.9,
          multiCount: e.lastResult?.multiCount ?? 1,
          keeper: {
            // Never in the pitch lane: hidden (faded out in the
            // renderer) through windup, pitch and your ball's
            // flight on the batting camera, where he stood
            // dead-centre blocking the incoming ball. He shows
            // for the catch/toss between pitches and on the other
            // cameras (replay director, margin ball cam).
            show: inGame && (e.phase === "miss"
              || (e.phase === "replay"
                && e.replayPackage?.cams[Math.max(0, Math.min(2, e.replayShot))] !== "overShoulder")
              || (e.phase === "flight" && e.trackBall)),
            gloveX: e.pitch && (e.phase === "windup" || e.phase === "pitch" || e.phase === "miss")
              ? e.pitch.targetX : 0,
            gloveY: e.pitch && (e.phase === "windup" || e.phase === "pitch" || e.phase === "miss")
              ? e.pitch.targetY : 0.55,
            catch: clamp((e.time - e.keeperCatchAt) / 0.45, 0, 1),
            toss: -1,
            rise: screenRef.current === "result" ? 0.85
              : e.phase === "flight" || e.phase === "replay" ? 0.45
              : e.phase === "between" ? 0.35
              : e.phase === "miss" && e.missBall?.caught ? 0.18
              : 0,
          },
          cpuPip: {
            show: inGame && isDuelLike(e.mode),
            look: cpuLookFrom(
              e.mode === "career"
                ? CAREER_OPPONENTS[e.careerStage] ?? null
                : null,
              e.duelDifficulty),
            hand: (e.mode === "career"
              ? CAREER_OPPONENTS[e.careerStage]?.hand ?? "R"
              : "R") as "R" | "L",
            swingT: e.cpuSeqT >= 0.45 ? e.cpuSeqT - 0.45 : -1,
            coil: e.cpuSeqT >= 0 && e.cpuPending?.kind !== "frozen"
              ? clamp(e.cpuSeqT / 0.45, 0, 1) : 0,
            ball: e.cpuPending && e.cpuSeqT >= 0
              ? e.cpuPending.kind === "frozen"
                ? { kind: "frozen" as const, t: 0 }
                : e.cpuSeqT < 0.56
                  ? { kind: "pitch" as const, t: clamp(e.cpuSeqT / 0.56, 0, 1) }
                  : { kind: e.cpuPending.kind,
                      t: clamp((e.cpuSeqT - 0.56)
                        / (e.cpuPending.kind === "whiff" ? 0.45 : 1.25), 0, 1) }
              : null,
          },
        };
        renderer.draw(scene, rawDt);
      } catch (err) {
        // Keep the loop alive; surface the error once in the notice line.
        setNotice(err instanceof Error ? err.message : "Renderer hiccup.");
      }
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
      renderer.dispose();
    };
  }, [afterPlay, finishGame, resolvePlay, showPopups, startPitch, syncHud]);

  // ---- input ----------------------------------------------------------
  const pointer = useRef<{ downAt: number; x: number; y: number; sx: number; sy: number; moved: boolean; customize?: boolean } | null>(null);
  /** Customize gestures: 1 finger rotate, 2 fingers pinch-zoom + pan. */
  const touchPts = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ dist: number; cx: number; cy: number } | null>(null);

  const aimFromPointer = useCallback((clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const nx = (clientX - rect.left) / rect.width;
    const ny = (clientY - rect.top) / rect.height;
    engine.current.aimTX = clamp((nx - 0.56) * 2.4, -AIM_LIMITS.x, AIM_LIMITS.x);
    engine.current.aimTY = clamp((0.6 - ny) / 0.29, AIM_LIMITS.yMin, AIM_LIMITS.yMax);
  }, []);

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.code === "Space") {
        ev.preventDefault();
        swing();
      }
      const step = 0.09;
      if (ev.code === "ArrowLeft") engine.current.aimTX = clamp(engine.current.aimTX - step, -AIM_LIMITS.x, AIM_LIMITS.x);
      if (ev.code === "ArrowRight") engine.current.aimTX = clamp(engine.current.aimTX + step, -AIM_LIMITS.x, AIM_LIMITS.x);
      if (ev.code === "ArrowUp") engine.current.aimTY = clamp(engine.current.aimTY + step, AIM_LIMITS.yMin, AIM_LIMITS.yMax);
      if (ev.code === "ArrowDown") engine.current.aimTY = clamp(engine.current.aimTY - step, AIM_LIMITS.yMin, AIM_LIMITS.yMax);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [swing]);

  useEffect(() => {
    if (!tiltOn) return;
    const onTilt = (ev: DeviceOrientationEvent) => {
      if (ev.gamma === null || ev.beta === null) return;
      const e = engine.current;
      if (!e.tiltBase) e.tiltBase = { gamma: ev.gamma, beta: ev.beta };
      // Set the aim target; the frame loop's damped follow makes
      // the reticle glide instead of jittering with sensor noise.
      e.aimTX = clamp((ev.gamma - e.tiltBase.gamma) / 24, -AIM_LIMITS.x, AIM_LIMITS.x);
      e.aimTY = clamp(0.5 + (e.tiltBase.beta - ev.beta) / 34, AIM_LIMITS.yMin, AIM_LIMITS.yMax);
    };
    window.addEventListener("deviceorientation", onTilt);
    return () => window.removeEventListener("deviceorientation", onTilt);
  }, [tiltOn]);

  const enableTilt = useCallback(async () => {
    sfx.ensureAudio();
    const DOE = window.DeviceOrientationEvent as unknown as {
      requestPermission?: () => Promise<string>;
    } | undefined;
    if (DOE?.requestPermission) {
      const res = await DOE.requestPermission().catch(() => "denied");
      if (res !== "granted") {
        setNotice("Tilt permission was declined — drag to aim instead.");
        return;
      }
    }
    engine.current.tiltBase = null; // recalibrate from how you're holding it now
    setTiltOn((v) => !v);
  }, []);

  /** Recalibrate tilt aim from how the phone is held right now and
   *  recentre the reticle — drift correction without toggling tilt off. */
  const resetTilt = useCallback(() => {
    engine.current.tiltBase = null; // next orientation event re-bases
    engine.current.aimX = 0;
    engine.current.aimY = 0.5;
    engine.current.aimBaseX = 0;
    engine.current.aimBaseY = 0.5;
    engine.current.aimTX = 0;
    engine.current.aimTY = 0.5;
    sfx.uiBlip();
    setNotice("⟲ Tilt reset — reticle recentred");
  }, []);

  const toggleMute = useCallback(() => {
    setMutedState((m) => {
      sfx.setMuted(!m);
      return !m;
    });
  }, []);

  useEffect(() => {
    const w = window as unknown as { __hrb?: unknown };
    w.__hrb = {
      start: (mode: ModeId, opts?: { difficulty?: DuelDifficultyId; careerStage?: number }) =>
        startMode(mode, opts),
      swing: () => swing(),
      aimAtPitch: (dy = 0) => {
        const e = engine.current;
        if (e.pitch) {
          e.aimX = e.pitch.targetX; e.aimY = e.pitch.targetY + dy;
          e.aimBaseX = e.aimX; e.aimBaseY = e.aimY;
          e.aimTX = e.aimX; e.aimTY = e.aimY;
        }
      },
      call: (dir: -1 | 0 | 1) => callShot(dir),
      forcePitch: (type: PitchType) => { engine.current.forcedPitch = type; },
      setPitcher: (id: string) => {
        engine.current.pitcher = pitcherById(id);
        setPitcherUi(engine.current.pitcher);
      },
      swingTimed: (ms = 0, dy = 0) => {
        const e = engine.current;
        if (!e.pitch) return;
        e.aimX = e.pitch.targetX;
        e.aimY = e.pitch.targetY + dy;
        e.aimBaseX = e.aimX; e.aimBaseY = e.aimY;
        e.aimTX = e.aimX; e.aimTY = e.aimY;
        swing(e.pitchStartAt + (e.pitch.flightTime - 0.07 + ms / 1000) * 1000);
      },
      swingSamples: (aimX = 0, aimY = 0.5) => sampleSwing(aimX, aimY),
      replayCameras: () => REPLAY_CAMERAS,
      replayTest: (cam: ReplayCam) => {
        const e = engine.current;
        if (!e.lastResult) return false;
        const pkg = replayPackageForCamera(cam);
        e.replayPackage = pkg;
        e.lastReplayPackageId = pkg.id;
        e.replayDone = true;
        e.flight = null;
        e.trail = [];
        e.replayT = 0;
        e.replayShot = 0;
        e.replayShotAt = 0;
        e.replayLaunched = false;
        e.swingT = 0;
        e.phase = "replay";
        e.phaseT = 0;
        setReplayInfo({ name: pkg.name, reasons: [`Camera test: ${cam}`], tier: 1, exitMph: Math.round(e.lastResult.exitMph) });
        setReplaying(true);
        return true;
      },
      previewItem: (id: string) => { const it = findItem(id); if (it) { setCategory(it.category); setPreview(it); setScreen("customize"); } },
      customize: () => setScreen("customize"),
      result: () => {
        const st = newModeState("arcade", []);
        setHud({ ...st, score: 12450, homeRuns: 6, hits: 9, swings: 14, longestFt: 438, finished: true });
        setAward({ gold: 850, rank: 42 });
        setScreen("result");
      },
      stats: () => setScreen("stats"),
      menu: () => setScreen("menu"),
      setView: (zoom = 1, panY = 0, orbit = 0, panX = 0, polar = 0) => {
        engine.current.customizeZoom = zoom;
        engine.current.customizePanY = panY;
        engine.current.customizeOrbit = wrapOrbit(orbit);
        engine.current.customizePanX = panX;
        engine.current.customizePolar = clamp(polar, -0.5, 0.9);
      },
      gripCam: (on = true) => { engine.current.gripCam = on; },
      freezePose: (opts: {
        swingT?: number; pitcherT?: number; camera?: CameraMode; time?: number;
        flightBall?: { x: number; y: number; z: number } | null;
        pitcher?: string;
      } | null) => {
        if (opts?.pitcher) {
          engine.current.pitcher = pitcherById(opts.pitcher);
          setPitcherUi(engine.current.pitcher);
        }
        engine.current.poseFreeze = opts === null ? null : {
          swingT: opts.swingT ?? -1,
          pitcherT: opts.pitcherT ?? -1,
          camera: opts.camera ?? "captureBatterSide",
          time: opts.time ?? 2.4,
          flightBall: opts.flightBall ?? null,
        };
      },
      hint: () => specialHintRef.current,
      perf: () => rendererRef.current?.perf() ?? null,
      quality: (crowd = 1, pixel = 1) =>
        rendererRef.current?.captureQuality(crowd, pixel),
      state: () => ({
        screen: screenRef.current,
        phase: engine.current.phase,
        phaseT: engine.current.phaseT,
        pitch: engine.current.pitch,
        result: engine.current.lastResult,
        flight: engine.current.flight,
        mode: engine.current.state,
        replayShot: engine.current.replayShot,
        replayT: engine.current.replayT,
        replayPackage: engine.current.replayPackage?.id ?? null,
        replayCams: engine.current.replayPackage?.cams ?? [],
        aim: {
          x: engine.current.aimX, y: engine.current.aimY,
          baseX: engine.current.aimBaseX, baseY: engine.current.aimBaseY,
          targetX: engine.current.aimTX, targetY: engine.current.aimTY,
          limits: AIM_LIMITS,
        },
        critical: engine.current.critical,
        pitcher: engine.current.pitcher.id,
        cpu: {
          seqT: engine.current.cpuSeqT,
          pending: engine.current.cpuPending,
          pipFaded: pipFadedRef.current,
        },
        stadium: stadiumRef.current.id,
      }),
    };
  }, [startMode, swing, callShot]);

  const categoryItems = useMemo(() => CATALOG.filter((i) => i.category === category), [category]);
  const stats = profile?.stats;

  return (
    <OneScreen maxWidth="none" className="candy-font bg-gradient-to-b from-[#4668c8] via-[#f79d7a] to-[#2e8f3e] text-white select-none">
      <div className="relative flex h-full flex-col">
        <canvas
          ref={canvasRef}
          aria-label="Slugfest Stars stadium. Drag or move to aim the tapered reticle, tap or press Space to swing."
          className="absolute inset-0 h-full w-full touch-none"
          onPointerMove={(ev) => {
            if (screen === "customize") {
              const pts = touchPts.current;
              if (pts.has(ev.pointerId)) pts.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
              if (pts.size >= 2) {
                // Pinch to zoom, two-finger drag to pan.
                const [a, b] = [...pts.values()] as [{ x: number; y: number }, { x: number; y: number }];
                const dist = Math.hypot(a.x - b.x, a.y - b.y);
                const cx = (a.x + b.x) / 2;
                const cy = (a.y + b.y) / 2;
                if (pinch.current && pinch.current.dist > 0) {
                  engine.current.customizeZoom = clamp(
                    engine.current.customizeZoom * (dist / pinch.current.dist), 0.5, 3);
                  engine.current.customizePanX = clamp(
                    engine.current.customizePanX - (cx - pinch.current.cx) * 0.004, -1.2, 1.2);
                  engine.current.customizePanY = clamp(
                    engine.current.customizePanY + (cy - pinch.current.cy) * 0.004, -1.1, 1.1);
                }
                pinch.current = { dist, cx, cy };
                return;
              }
              if (pointer.current?.customize) {
                // One finger: drag sideways to orbit a full 360°
                // (unrestricted, wraps around), up/down to tilt the
                // camera polar angle within sensible limits. Pan is
                // two-finger drag / the arrow buttons.
                engine.current.customizeOrbit = wrapOrbit(
                  engine.current.customizeOrbit + (ev.clientX - pointer.current.x) * 0.009);
                engine.current.customizePolar = clamp(
                  engine.current.customizePolar + (ev.clientY - pointer.current.y) * 0.004,
                  -0.5, 0.9);
                pointer.current.x = ev.clientX;
                pointer.current.y = ev.clientY;
              }
            } else if (screen === "game" && ev.pointerType === "mouse") {
              aimFromPointer(ev.clientX, ev.clientY);
            } else if (screen === "game" && pointer.current) {
              const rect = ev.currentTarget.getBoundingClientRect();
              // Swipe aim obeys the same hard boundary as every
              // other input: at least 5% of the reticle stays in
              // the pitch box. The old wider clamp let the target
              // park far past the stop, so reversing a swipe had
              // dead travel before the reticle moved back.
              engine.current.aimTX = clamp(
                engine.current.aimTX + ((ev.clientX - pointer.current.x) / rect.width) * 3.6,
                -AIM_LIMITS.x, AIM_LIMITS.x);
              engine.current.aimTY = clamp(
                engine.current.aimTY - ((ev.clientY - pointer.current.y) / rect.height) * 2.6,
                AIM_LIMITS.yMin, AIM_LIMITS.yMax);
              pointer.current.x = ev.clientX;
              pointer.current.y = ev.clientY;
            }
            if (pointer.current && ev.pointerType === "mouse" &&
                Math.hypot(ev.clientX - pointer.current.x, ev.clientY - pointer.current.y) > 14) {
              pointer.current.moved = true;
            }
          }}
          onWheel={(ev) => {
            if (screen === "customize") {
              engine.current.customizeZoom = clamp(
                engine.current.customizeZoom * (ev.deltaY < 0 ? 1.09 : 0.92), 0.5, 3);
            }
          }}
          onPointerDown={(ev) => {
            sfx.ensureAudio();
            if (screen === "customize") {
              touchPts.current.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
              if (touchPts.current.size >= 2) pinch.current = null;
            }
            if (screen === "game" && pointer.current && ev.pointerType !== "mouse") {
              swing(); // second finger taps while the first drags the reticle
              return;
            }
            pointer.current = { downAt: performance.now(), x: ev.clientX, y: ev.clientY, sx: ev.clientX, sy: ev.clientY, moved: false, customize: screen === "customize" };
            if (screen === "game" && ev.pointerType === "mouse") {
              aimFromPointer(ev.clientX, ev.clientY);
              swing();
            }
          }}
          onPointerUp={(ev) => {
            touchPts.current.delete(ev.pointerId);
            if (touchPts.current.size < 2) pinch.current = null;
            const p = pointer.current;
            pointer.current = null;
            if (screen !== "game" || !p || ev.pointerType === "mouse") return;
            // Tap anywhere to swing: generous window so a near-miss
            // tap above the SWING button (or anywhere) still swings,
            // while a deliberate aim-drag (longer/further) doesn't.
            const quickTap = performance.now() - p.downAt < 500 &&
              Math.hypot(ev.clientX - p.sx, ev.clientY - p.sy) < 38;
            if (quickTap) swing(p.downAt);
          }}
          onPointerCancel={(ev) => {
            touchPts.current.delete(ev.pointerId);
            pinch.current = null;
            pointer.current = null;
          }}
        />

        {/* Warm golden-hour grade + soft vignette over the 3D scene,
            under every UI layer — matches the whimsical renders. */}
        <div aria-hidden className="grade-overlay pointer-events-none absolute inset-0 z-[1]" />

        {/* Top bar: identity chips, never over the plate */}
        <header className="pointer-events-none relative z-10 flex items-start justify-between gap-2 px-3 pt-safe">
          <div className="pointer-events-auto flex min-w-0 flex-1 flex-wrap items-center gap-1.5 pt-2">
            <span className="candy-chip candy-chip-gold max-w-full px-2.5 py-1 text-[11px] font-black sm:text-xs">
              ● {profile ? profile.goldBalls.toLocaleString() : "…"} Gold Balls
            </span>
            <span className="candy-chip max-w-full px-2.5 py-1 text-[11px] font-black sm:text-xs">
              {profile ? profile.rank : "Loading…"}
              {profile && <span className="hidden sm:inline"> · {profile.rankPoints} pts</span>}
            </span>
            {profile && (
              <span className="candy-chip hidden px-2.5 py-1 text-[11px] font-black min-[480px]:inline sm:text-xs">
                PWR {profile.power} · CON {profile.contact}
              </span>
            )}
          </div>
          <div className="pointer-events-auto flex gap-2 pt-2">
            <button
              type="button"
              aria-label={muted ? "Unmute sound" : "Mute sound"}
              onClick={toggleMute}
              className="candy-btn candy-navy min-h-10 min-w-10 !rounded-full px-2 text-base"
            >
              {muted ? "🔇" : "🔊"}
            </button>
            {screen === "game" && (
              <button
                type="button"
                aria-label="End game and bank earnings"
                onClick={exitGame}
                className="candy-btn candy-red min-h-10 shrink-0 whitespace-nowrap !rounded-full px-4 text-sm font-black"
              >
                End
              </button>
            )}
          </div>
        </header>

        {/* HUD — one compact arcade score strip, like the original */}
        {screen === "game" && hud && (
          <div className="pointer-events-none relative z-10 px-2">
            <div className="candy-panel candy-navy-panel mx-auto flex max-w-xl flex-wrap items-center justify-center gap-x-2.5 gap-y-1 !rounded-[26px] px-3.5 py-2 landscape:max-w-3xl">
              <span className="text-[10px] font-black tracking-wide text-[#ffc61a]">
                {MODE_INFO[hud.mode].name.toUpperCase()}
              </span>
              <span className="text-lg font-black tabular-nums leading-none"><span aria-hidden className="mr-0.5 text-[#ffd23e]">★</span>
                {hud.mode === "duel" || hud.mode === "career"
                  ? `${hud.score}–${hud.cpuScore}`
                  : hud.score.toLocaleString()}
              </span>
              <span className="text-[10px] font-black tracking-wide text-white/75">
                HR <span className="text-sm text-white">{hud.homeRuns}</span>
              </span>
              {hud.mode === "duel" || hud.mode === "career" ? (
                <span className="text-[10px] font-black tracking-wide text-white/75">
                  FIRST TO {hud.target.toLocaleString()}
                </span>
              ) : hud.mode === "timeattack" ? (
                <span className={`text-[13px] font-black tabular-nums tracking-wide ${(timeLeftUi ?? 99) <= 10 ? "text-[#ff6b6b]" : "text-[#7dff8a]"}`}
                  aria-label={`${timeLeftUi ?? SCORING.timeAttackSec} seconds left`}>
                  ⏱ {timeLeftUi ?? SCORING.timeAttackSec}s
                </span>
              ) : hud.mode === "longball" ? (
                <span className="text-[10px] font-black tracking-wide text-white/75">
                  {hud.swingsLeft} LEFT · {hud.totalFeet.toLocaleString()} FT
                </span>
              ) : hud.mode === "training" ? (
                <span className="text-[10px] font-black tracking-wide text-white/75">NO OUTS</span>
              ) : (
                <span className="flex items-center gap-0.5" aria-label={`${hud.outs} outs`}>
                  <span className="text-[10px] font-black tracking-wide text-white/75">OUTS</span>
                  {Array.from({ length: SCORING.arcadeOuts }, (_, i) => (
                    <span key={i} className={`h-1.5 w-1.5 rounded-full ${i < hud.outs ? "bg-[#e63946]" : "bg-white/35"}`} />
                  ))}
                </span>
              )}
              <span className="text-[10px] font-black tracking-wide text-white/75">
                {hud.streak >= 2 ? "🔥 COMBO" : "STREAK"} <span className="text-sm text-[#ffc61a]">{hud.streak > 0 ? `×${hud.streak}` : "—"}</span>
              </span>
              {pitchLabel && (
                <span className="text-[10px] font-black tabular-nums text-white/90">{pitchLabel}</span>
              )}
            </div>
          </div>
        )}

        {screen === "game" && hud && (hud.mode === "duel" || hud.mode === "career") && (
          <div className="pointer-events-none relative z-10 px-2 pt-1" aria-label={`Race: you ${hud.score}, ${hud.cpuName} ${hud.cpuScore}, first to ${hud.target}`}>
            <div className="candy-panel candy-navy-panel mx-auto max-w-xl !rounded-3xl px-3 py-2">
              <div className="flex items-center gap-2 text-[10px] font-black">
                <span className="w-8 text-[#7dd3fc]">YOU</span>
                <span className="h-2 flex-1 rounded bg-white/15">
                  <span className="block h-2 rounded bg-[#38bdf8] transition-all" style={{ width: `${clamp((hud.score / hud.target) * 100, 0, 100)}%` }} />
                </span>
                <span className="tabular-nums">{hud.score}</span>
              </div>
              <div className="mt-1 flex items-center gap-2 text-[10px] font-black">
                <span className="w-16 truncate text-[#ff6b6b]">{hud.cpuName.replace("CPU · ", "")}</span>
                <span className="h-2 flex-1 rounded bg-white/15">
                  <span className="block h-2 rounded bg-[#e63946] transition-all" style={{ width: `${clamp((hud.cpuScore / hud.target) * 100, 0, 100)}%` }} />
                </span>
                <span className="tabular-nums">{hud.cpuScore}</span>
              </div>
            </div>
          </div>
        )}

        {/* CPU PiP: his own canvas inside a rounded frame (real
            rounded corners via overflow clip). Fades away while
            your batted ball flies, returns once it lands, then
            his at-bat plays out here. Always mounted so the
            renderer keeps its canvas; hidden outside Duel/Career. */}
        <div
          aria-label={`CPU slugger picture in picture: ${cpuLabel}`}
          aria-hidden={!(screen === "game" && hud && (hud.mode === "duel" || hud.mode === "career")) || pipFaded}
          className="pointer-events-none absolute right-3 top-[34%] z-10 w-[min(132px,34vw)] overflow-hidden rounded-[18px] border-[3px] border-white/85 shadow-[0_10px_24px_rgba(8,24,64,0.45)] transition-[opacity,transform] duration-300 ease-out"
          style={{
            aspectRatio: "1.28",
            opacity: screen === "game" && hud && (hud.mode === "duel" || hud.mode === "career") && !pipFaded ? 1 : 0,
            transform: pipFaded ? "translateY(-6px) scale(0.96)" : "none",
            visibility: screen === "game" && hud && (hud.mode === "duel" || hud.mode === "career") ? "visible" : "hidden",
          }}
        >
          <canvas ref={pipCanvasRef} className="absolute inset-0 h-full w-full" aria-hidden />
          <span className="absolute inset-x-0 bottom-0 block truncate bg-[#081f4d]/88 px-1.5 py-0.5 text-center text-[10px] font-black leading-tight text-white">
            {cpuLabel || hud?.cpuName || ""}
          </span>
        </div>

        {screen === "game" && hud && hud.swings === 0 && !replaying && (
          <div className="pointer-events-none relative z-10 mt-1.5 flex justify-center px-3">
            <p className="candy-chip max-w-full px-3.5 py-1.5 text-center text-[11px] font-black leading-snug text-[#ffe9a8]">
              {MODE_INFO[hud.mode].hint}
            </p>
          </div>
        )}

        {screen === "game" && hud && !replaying && (
          <div className="pointer-events-none relative z-10 mt-1 flex justify-center px-3">
            <p className="candy-chip max-w-full px-3 py-1 text-center text-[10px] font-black leading-snug">
              ⚾ {pitcherUi.name} ({pitcherUi.hand === "L" ? "LHP" : "RHP"})
              {hud.shieldOuts > 0 ? ` · 🧊 shield ×${hud.shieldOuts}` : ""}
              {(hud.mode === "duel" || hud.mode === "career") && hud.cpuFrozen > 0 ? ` · 🧊 CPU frozen (${hud.cpuFrozen})` : ""}
            </p>
          </div>
        )}

        {/* Special-ball telegraph: icon + succinct hint, animated in
            the ball's colour, clear of the pitch lane. */}
        {specialHint && screen === "game" && !replaying && (
          <div className="pointer-events-none relative z-10 mt-1.5 flex justify-center px-3" aria-live="polite">
            <p
              key={specialHint.id}
              className="special-hint candy-chip flex max-w-full flex-wrap items-center justify-center gap-1.5 px-3.5 py-1.5 text-center text-[13px] font-black leading-snug"
              style={{ color: specialHint.color, boxShadow: `inset 0 0 0 2px ${specialHint.color}` }}
            >
              <span className={`hint-icon hint-icon-${specialHint.type}`} aria-hidden>{specialHint.icon}</span>
              <span>{specialHint.name} — {specialHint.hint}</span>
            </p>
          </div>
        )}

        {/* Result banner: small and off-centre (top-left under the HUD)
            so it never blocks the ball's flight path. */}
        {contactFx && (
          <div key={contactFx.id} aria-hidden
            className="pointer-events-none absolute z-[15]"
            style={{ left: `${contactFx.x}%`, top: `${contactFx.y}%` }}
            onAnimationEnd={() => setContactFx(null)}>
            <span className="contact-ring" />
            <span className="contact-ring contact-ring-late" />
            <span className="contact-core" />
            <span className="contact-spokes" />
          </div>
        )}
        {banner && screen === "game" && (
          <div className="pointer-events-none absolute left-3 top-[15%] z-10 max-w-[min(62vw,300px)] text-left">
            <div
              className={`${banner.title.startsWith("⚡") ? "critical-banner " : "candy-pop "}announce-title text-[26px] leading-tight sm:text-4xl ${
                banner.tone === "red" ? "announce-title-red" : banner.tone === "white" ? "announce-title-white" : ""
              }`}
            >
              {banner.title}
            </div>
            {banner.sub && (
              <div className="candy-panel candy-navy-panel mt-1.5 whitespace-pre-line !rounded-2xl px-2.5 py-1.5 text-[11px] font-black leading-snug sm:text-xs">
                {banner.sub}
              </div>
            )}
          </div>
        )}


        {/* Hit feedback card: small visual (icon, distance, arc,
            timing needle, contact bar) shown only AFTER the ball
            lands / leaves play, until the next pitch. */}
        {hitCard && screen === "game" && !replaying && (
          <div
            aria-live="polite"
            className={`bonus-pop candy-panel candy-cream pointer-events-none absolute left-3 top-[13%] z-20 w-[min(212px,calc(100vw-24px))] !rounded-[26px] p-3 transition-all duration-700 ${hitCardFading ? "-translate-y-2 opacity-0" : "opacity-100"}`}
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xl leading-none" aria-hidden>{hitCard.icon}</span>
              <span className={`min-w-0 flex-1 text-[13px] font-black leading-tight ${hitCard.tone === "gold" ? "text-[#e07b00]" : hitCard.tone === "red" ? "text-[#e81f36]" : "text-[#123a7d]"}`}>
                {hitCard.title}
              </span>
              {hitCard.points > 0 && (
                <span className="candy-chip candy-chip-gold ml-auto shrink-0 px-2 py-0.5 text-[11px] font-black">
                  +{hitCard.points}
                </span>
              )}
            </div>
            {hitCard.distanceFt > 0 && (
              <>
                <div className="mt-1 flex items-baseline gap-1.5">
                  <span className="text-[30px] font-black tabular-nums leading-none text-[#e81f36]">{hitCard.distanceFt}</span>
                  <span className="text-[11px] font-black text-[#1d7fe0]">FT!</span>
                  <span className="ml-auto text-[11px] font-black tabular-nums text-[#123a7d]/70">{hitCard.exitMph} mph</span>
                </div>
                <svg viewBox="0 0 172 34" className="mt-0.5 h-[30px] w-full" aria-hidden>
                  <path d="M4 31 Q 86 -16 168 31" fill="none" stroke="rgba(18,58,125,0.25)" strokeWidth="2" strokeDasharray="3 4" />
                  <path
                    d={`M4 31 Q ${4 + clamp(hitCard.distanceFt / 560, 0, 1) * 82} ${31 - clamp(hitCard.distanceFt / 560, 0, 1) * 34} ${4 + clamp(hitCard.distanceFt / 560, 0, 1) * 164} 31`}
                    fill="none" stroke="#f59e0b" strokeWidth="3" strokeLinecap="round"
                  />
                  <line x1={4 + (400 / 560) * 164} y1="8" x2={4 + (400 / 560) * 164} y2="31" stroke="#e63946" strokeWidth="2" />
                  <circle cx={4 + clamp(hitCard.distanceFt / 560, 0, 1) * 164} cy="31" r="3.6" fill="#e81f36" stroke="#fff" strokeWidth="1.4" />
                </svg>
              </>
            )}
            {/* Timing needle: early <- perfect -> late */}
            <div className="mt-1" aria-label={`Timing ${hitCard.timingMs} milliseconds`}>
              <div className="relative h-2 rounded-full bg-gradient-to-r from-[#38bdf8] via-[#2e9e4f] to-[#e63946]">
                <span className="absolute left-1/2 top-[-2px] h-3 w-[3px] -translate-x-1/2 rounded bg-white" />
                <span
                  className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-black/60 bg-white shadow"
                  style={{ left: `${clamp(50 + (hitCard.timingMs / 220) * 50, 2, 98)}%` }}
                />
              </div>
              <div className="mt-0.5 flex justify-between text-[8px] font-black text-[#123a7d]/55">
                <span>EARLY</span><span>{hitCard.timingMs > 0 ? "+" : ""}{hitCard.timingMs} ms</span><span>LATE</span>
              </div>
            </div>
            {hitCard.quality > 0 && (
              <div className="mt-1 flex items-center gap-1.5" aria-label={`Contact quality ${Math.round(hitCard.quality * 100)} percent`}>
                <span className="text-[8px] font-black text-[#123a7d]/55">CONTACT</span>
                <span className="h-2 flex-1 rounded-full bg-[#123a7d]/15">
                  <span className="block h-2 rounded-full bg-gradient-to-r from-[#ffc61a] to-[#f97316]" style={{ width: `${clamp(hitCard.quality * 100, 0, 100)}%` }} />
                </span>
                <span className="text-[10px] font-black tabular-nums">{Math.round(hitCard.quality * 100)}%</span>
              </div>
            )}
            {hitCard.bonuses.length > 0 && (
              <div className="mt-1.5 flex flex-wrap gap-1">
                {hitCard.bonuses.map((b, i) => (
                  <span key={`${b.label}-${i}`} className="rounded-full bg-[#123a7d] px-2 py-0.5 text-[9px] font-black leading-snug text-[#ffe9a8]">
                    {b.label}{b.points > 0 ? ` +${b.points}` : ""}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Replay letterbox + REPLAY bug + live distance counter */}
        {replaying && screen === "game" && (
          <>
            <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 z-20 h-[7%] bg-black/92" />
            <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 z-20 h-[7%] bg-black/92" />
            <div className="pointer-events-none absolute left-3 top-[8.5%] z-20 max-w-[86%]">
              <div className="flex flex-wrap items-center gap-2">
                <span className="candy-chip candy-red max-w-full px-3 py-1 text-[11px] font-black leading-snug tracking-widest">
                  ⚡ CRITICAL REPLAY{replayInfo ? ` · ${replayInfo.name}` : ""}
                </span>
                <span className="candy-chip candy-chip-gold px-3 py-1 text-sm font-black tabular-nums">
                  {replayDist} ft{replayInfo ? ` · ${replayInfo.exitMph} mph` : ""}
                </span>
              </div>
              {replayInfo && replayInfo.reasons.length > 0 && (
                <p className="candy-chip mt-1.5 inline-block max-w-full px-3 py-1 text-[11px] font-black leading-snug text-[#ffe9a8]">
                  Why: {replayInfo.reasons.join(" · ")}
                </p>
              )}
            </div>
          </>
        )}

        {screen === "menu" && (
          <div className="pointer-events-none absolute inset-x-0 top-11 z-10 px-4 landscape:inset-x-auto landscape:left-5 landscape:top-14 landscape:text-left">
            <h1 className="text-center landscape:text-left" aria-label="Slugfest Stars">
              <img
                src={logoUrl}
                alt=""
                aria-hidden
                className="logo-plaque candy-pop mx-auto w-[min(62vw,300px)] landscape:mx-0 landscape:w-[300px]"
                draggable={false}
              />
            </h1>
            <p className="candy-chip mx-auto mt-2.5 w-fit max-w-full px-3.5 py-1 text-center text-[11px] font-black leading-snug landscape:hidden">
              🎯 Centre the tapered reticle — timing is everything!
            </p>
            {!modelsReady && (
              <p role="status" className="candy-chip candy-chip-gold mx-auto mt-2.5 w-fit max-w-full px-3.5 py-1 text-center text-[11px] font-black leading-snug landscape:mx-0">
                ⚾ Loading players…
              </p>
            )}
          </div>
        )}

        <div className="relative z-10 mt-auto">
          {notice && (
            <p role="status" className={`candy-panel mx-auto mb-2 w-fit max-w-[calc(100%-24px)] px-4 py-2 text-center text-sm font-black leading-snug ${notice.startsWith("✓") ? "candy-green" : "candy-red"}`}>
              {notice}
            </p>
          )}

          {screen === "menu" && showHelp && (
            <section aria-label="How to play" className="px-3">
              <div className="candy-panel candy-cream mx-auto mb-2 max-h-[62dvh] w-full max-w-xl overflow-y-auto p-4 landscape:max-h-[78dvh] landscape:max-w-3xl">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="candy-ribbon text-lg font-black tracking-wide text-white">✨ HOW TO PLAY</h2>
                  <button
                    type="button"
                    aria-label="Close how to play"
                    onClick={() => setShowHelp(false)}
                    className="candy-btn candy-red min-h-10 !rounded-full px-3.5 text-sm font-black"
                  >
                    ✕ Close
                  </button>
                </div>
                {/* Visual help: live icon/diagram cards, no text wall,
                    nothing that can go stale like a screenshot. */}
                <div className="mt-3 grid grid-cols-3 gap-1.5 text-center">
                  {([
                    ["🎯", "Reticle on ball", "drag · tilt · move"],
                    ["👆", "Tap at plate", "SWING · Space"],
                    ["💥", "Sweet band", "centre = carry"],
                  ] as [string, string, string][]).map(([icon, title, sub]) => (
                    <div key={title} className="candy-card bg-white px-1.5 py-2.5">
                      <span className="block text-2xl leading-none" aria-hidden>{icon}</span>
                      <span className="mt-1 block text-[11px] font-black leading-tight">{title}</span>
                      <span className="block text-[9px] font-bold text-[#123a7d]/60">{sub}</span>
                    </div>
                  ))}
                </div>
                <div className="mt-1.5 flex flex-wrap items-stretch gap-1 text-center text-[10px] font-black" aria-label="Timing steers the ball">
                  <span className="candy-btn candy-blue min-w-[92px] flex-1 !rounded-full px-1 py-1.5 leading-tight">EARLY → right</span>
                  <span className="candy-btn candy-green min-w-[128px] flex-1 !rounded-full px-1 py-1.5 leading-tight">⏱ PERFECT → centre · deep</span>
                  <span className="candy-btn candy-pink min-w-[92px] flex-1 !rounded-full px-1 py-1.5 leading-tight">LATE → left</span>
                </div>
                <div className="mt-1.5 flex flex-wrap gap-1.5 text-[11px] font-black">
                  <span className="rounded-full bg-[#123a7d] px-2.5 py-1 text-white">⬇ Reticle under ball = high fly · centre = line drive · over = grounder</span>
                  <span className="rounded-full bg-[#123a7d] px-2.5 py-1 text-white">↔ Side homers: reticle centred, swing a touch early (right) or late (left) — the alleys are shorter than centre</span>
                  <span className="rounded-full bg-[#123a7d] px-2.5 py-1 text-white">💪 Power = distance · 🎯 Control = steadier aim</span>
                  <span className="rounded-full bg-[#123a7d] px-2.5 py-1 text-white">🌡 Solo rounds heat up as you go: faster, trickier, more special balls</span>
                </div>
                <h3 className="candy-ribbon mt-4 text-[13px] font-black text-white">🏆 MODES</h3>
                <div className="mt-1 grid grid-cols-2 gap-1.5 landscape:grid-cols-4">
                  {([
                    ["🎓 Training", "no outs · pick your pitches"],
                    ["🏟 Classic", "10 outs · only homers keep you alive"],
                    ["🕹 Arcade", "every fair hit scores"],
                    ["⚔️ Duel", "race the CPU · pick a difficulty"],
                    ["🪜 Career", "8 CPU sluggers in order"],
                    ["⏱ Time Attack", `${SCORING.timeAttackSec}s on the clock`],
                    ["🚀 Long Ball", `${SCORING.longBallSwings} swings · points + feet`],
                    ["● Gold Balls", "earned by playing, spent on gear"],
                  ] as [string, string][]).map(([title, sub]) => (
                    <div key={title} className="candy-card bg-white px-2 py-1.5">
                      <span className="block text-[11px] font-black leading-tight">{title}</span>
                      <span className="block text-[9px] font-bold text-[#123a7d]/60">{sub}</span>
                    </div>
                  ))}
                </div>
                <h3 className="candy-ribbon mt-4 text-[13px] font-black text-white">🎯 SPECIAL BALLS</h3>
                <p className="mt-1 text-[10px] font-bold text-[#123a7d]/60">They show up in Arcade, Duel, Career, Time Attack and Long Ball. The hint chip names each one live, and Training lets you practice any of them.</p>
                <div className="mt-1 grid grid-cols-2 gap-1.5 landscape:grid-cols-4">
                  {ITEM_BALL_HELP.map((b) => (
                    <div key={b.type} className="candy-card flex items-center gap-1.5 bg-white px-2 py-1.5">
                      <span className="text-lg leading-none" aria-hidden>{b.icon}</span>
                      <span className="text-[10px] font-bold leading-tight text-[#123a7d]">{b.text}</span>
                    </div>
                  ))}
                </div>
                <h3 className="candy-ribbon mt-4 text-[13px] font-black text-white">🧢 PITCHERS</h3>
                <p className="mt-1 text-[10px] font-bold text-[#123a7d]/60">Six arms, each with his own stuff. A fresh pitcher takes the mound every 9 pitches.</p>
                <div className="mt-1 grid grid-cols-2 gap-1.5 landscape:grid-cols-3">
                  {PITCHERS.map((arm) => (
                    <div key={arm.id} className="candy-card bg-white px-2 py-1.5">
                      <span className="block text-[11px] font-black leading-tight">{arm.hand === "L" ? "🫲" : "🫱"} {arm.name}</span>
                      <span className="block text-[9px] font-bold leading-tight text-[#123a7d]/60">{arm.blurb}</span>
                    </div>
                  ))}
                </div>
                <h3 className="candy-ribbon mt-4 text-[13px] font-black text-white">⭐ SCORING AND TARGETS</h3>
                <div className="mt-1 flex flex-wrap gap-1.5 text-[11px] font-black">
                  <span className="rounded-full bg-[#123a7d] px-2.5 py-1 text-white">Fair hit: up to 100 by carry to the wall</span>
                  <span className="candy-chip candy-chip-gold px-2.5 py-1">Homer: 200 + 1 per ft beyond the wall</span>
                  <span className="rounded-full bg-[#123a7d] px-2.5 py-1 text-white">Combo multiplies the homer</span>
                  <span className="rounded-full bg-[#123a7d] px-2.5 py-1 text-white">👉 Called shot +{SCORING.calledShotBonus} · 🔄 Cycle +{SCORING.cycleBonus}</span>
                  <span className="rounded-full bg-[#123a7d] px-2.5 py-1 text-white">📺 Centre board +{SCORING.jumbotronBonus} · side boards +{SCORING.sideBoardBonus}</span>
                  <span className="candy-chip candy-chip-gold px-2.5 py-1">💡 Floodlight +{SCORING.floodlightBonus}</span>
                  <span className="rounded-full bg-[#123a7d] px-2.5 py-1 text-white">🚩 Foul pole +{SCORING.foulPoleBonus}</span>
                </div>
                <h3 className="candy-ribbon mt-4 text-[13px] font-black text-white">⚡ CRITICAL SHOT</h3>
                <p className="mt-1 text-[10px] font-bold text-[#123a7d]/60">Barrel one perfectly and it earns a slow-motion replay. Tap to skip it.</p>
                <div className="mt-1 flex flex-wrap gap-1.5">
                  {CRITICAL_RULES.map((rule) => (
                    <span key={rule} className="rounded-full bg-[#123a7d] px-2.5 py-1 text-[10px] font-black leading-tight text-white">{rule}</span>
                  ))}
                </div>
                <p className="mt-3 text-[10px] font-bold text-[#123a7d]/60">
                  Player model: “Baseball Player” by player.dev (CC BY 4.0).
                </p>
              </div>
            </section>
          )}

          {screen === "menu" && (
            <section aria-label="Main menu" className="px-3 pb-safe landscape:flex landscape:justify-end landscape:px-5">
              <div className="mx-auto w-full max-w-xl pb-3 landscape:mx-0 landscape:w-[min(600px,54vw)] landscape:max-w-none">
                {menuPanel === "modes" && (
                  <>
                    <button
                      type="button"
                      aria-label={`Career Ladder, ${profile?.stats.careerBeaten ?? 0} of ${CAREER_OPPONENTS.length} sluggers beaten`}
                      onClick={() => { sfx.ensureAudio(); sfx.uiBlip(); setMenuPanel("career"); }}
                      className="candy-btn candy-pink mode-card mb-1.5 flex w-full items-center gap-2.5 px-3 py-2 text-left landscape:py-2.5"
                    >
                      <span aria-hidden className="candy-medallion flex h-11 w-11 shrink-0 items-center justify-center text-[21px] leading-none">🪜</span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-[15px] font-black leading-tight drop-shadow-[0_2px_0_rgba(8,24,64,0.35)] landscape:text-[17px]">
                          Career Ladder
                        </span>
                        <span className="block truncate text-[10.5px] font-bold leading-snug opacity-95">
                          {(profile?.stats.careerBeaten ?? 0) >= CAREER_OPPONENTS.length
                            ? "👑 Champion — replay any slugger"
                            : `Next: ${CAREER_OPPONENTS[profile?.stats.careerBeaten ?? 0]?.title} ${CAREER_OPPONENTS[profile?.stats.careerBeaten ?? 0]?.name} · ${profile?.stats.careerBeaten ?? 0}/${CAREER_OPPONENTS.length} beaten`}
                        </span>
                      </span>
                      <span aria-hidden className="text-lg font-black">▶</span>
                    </button>
                    <div className="grid grid-cols-3 gap-1.5 landscape:gap-2">
                      {(["training", "classic", "arcade", "duel", "timeattack", "longball"] as ModeId[]).map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          aria-label={mode === "duel" ? "Play Duel vs CPU, choose difficulty" : `Play ${MODE_INFO[mode].name}`}
                          onClick={() => {
                            if (mode === "duel") {
                              sfx.ensureAudio(); sfx.uiBlip(); setMenuPanel("duel");
                            } else startMode(mode);
                          }}
                          className={`candy-btn ${MODE_STYLE[mode].candy} mode-card flex flex-col items-center gap-1 px-1 py-2 text-center landscape:py-2.5`}
                        >
                          <span aria-hidden className="candy-medallion flex h-10 w-10 shrink-0 items-center justify-center text-[19px] leading-none landscape:h-12 landscape:w-12 landscape:text-[24px]">
                            {MODE_STYLE[mode].icon}
                          </span>
                          <span className="min-w-0">
                            <span className="block text-[12px] font-black leading-tight drop-shadow-[0_2px_0_rgba(8,24,64,0.35)] landscape:text-[15px]">{MODE_INFO[mode].name}</span>
                            <span className="mt-0.5 hidden text-[10px] font-bold leading-snug opacity-95 landscape:block">
                              {MODE_INFO[mode].blurb}
                            </span>
                          </span>
                        </button>
                      ))}
                    </div>
                  </>
                )}
                {menuPanel === "duel" && (
                  <div className="candy-panel candy-cream p-2.5" role="group" aria-label="Choose duel difficulty">
                    <div className="flex items-center gap-2">
                      <h2 className="candy-ribbon text-[14px] font-black text-white">⚔️ DUEL DIFFICULTY</h2>
                      <button type="button" aria-label="Back to modes"
                        onClick={() => setMenuPanel("modes")}
                        className="candy-btn candy-red ml-auto min-h-9 !rounded-full px-3 text-[12px] font-black">← Back</button>
                    </div>
                    <div className="mt-2 grid grid-cols-2 gap-1.5">
                      {DUEL_DIFFICULTIES.map((d) => (
                        <button
                          key={d.id}
                          type="button"
                          aria-label={`Duel on ${d.name}: first to ${d.target}, rewards ${d.rewardMult} times`}
                          onClick={() => startMode("duel", { difficulty: d.id })}
                          className={`candy-btn mode-card px-2.5 py-2 text-left ${
                            d.id === "rookie" ? "candy-green" : d.id === "pro" ? "candy-blue" : d.id === "allstar" ? "candy-purple" : "candy-red"
                          }`}
                        >
                          <span className="block text-[15px] font-black leading-tight">{d.name}</span>
                          <span className="block text-[10px] font-bold leading-snug opacity-95">{d.blurb}</span>
                          <span className="mt-0.5 block text-[10.5px] font-black leading-snug">
                            First to {d.target.toLocaleString()} · ● rewards ×{d.rewardMult}
                          </span>
                        </button>
                      ))}
                    </div>
                    <p className="mt-1.5 text-center text-[10.5px] font-bold text-[#123a7d]/70">
                      Homers win races — fair hits pay lean. Watch the CPU in the PiP.
                    </p>
                  </div>
                )}
                {menuPanel === "career" && (
                  <div className="candy-panel candy-cream p-2.5" role="group" aria-label="Career ladder opponents">
                    <div className="flex items-center gap-2">
                      <h2 className="candy-ribbon text-[14px] font-black text-white">🪜 CAREER LADDER</h2>
                      <span className="candy-chip px-2 py-0.5 text-[11px] font-black">
                        {profile?.stats.careerBeaten ?? 0}/{CAREER_OPPONENTS.length} beaten
                      </span>
                      <button type="button" aria-label="Back to modes"
                        onClick={() => setMenuPanel("modes")}
                        className="candy-btn candy-red ml-auto min-h-9 !rounded-full px-3 text-[12px] font-black">← Back</button>
                    </div>
                    <div className="mt-2 grid max-h-[38dvh] grid-cols-1 gap-1.5 overflow-y-auto pr-0.5 landscape:max-h-[52dvh] landscape:grid-cols-2">
                      {CAREER_OPPONENTS.map((opp, i) => {
                        const beaten = profile?.stats.careerBeaten ?? 0;
                        const locked = i > beaten;
                        const isNext = i === beaten;
                        return (
                          <button
                            key={opp.id}
                            type="button"
                            disabled={locked}
                            aria-label={locked
                              ? `${opp.name} locked, beat the previous slugger first`
                              : `Duel ${opp.title} ${opp.name}, first to ${opp.target}, win ${opp.reward} Gold Balls${i < beaten ? ", already beaten" : ""}`}
                            onClick={() => startMode("career", { careerStage: i })}
                            className={`candy-btn mode-card flex items-center gap-2 px-2.5 py-1.5 text-left ${
                              locked ? "candy-navy opacity-60" : isNext ? "candy-pink" : "candy-blue"
                            }`}
                          >
                            <span aria-hidden className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-2 border-white/80 text-[13px] font-black"
                              style={{ background: opp.jersey, color: opp.accent }}>
                              {locked ? "🔒" : opp.number}
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-[13px] font-black leading-tight">
                                {i < beaten ? "✓ " : ""}{opp.title} {opp.name}
                              </span>
                              <span className="block truncate text-[9.5px] font-bold leading-snug opacity-95">{opp.blurb}</span>
                            </span>
                            <span className="shrink-0 text-right text-[10px] font-black leading-tight">
                              {locked ? "LOCKED" : <>to {opp.target.toLocaleString()}<br />● {opp.reward.toLocaleString()}</>}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
                <div className="mt-2" role="group" aria-label="Choose stadium">
                  <div className="grid grid-cols-6 gap-1.5 landscape:grid-cols-3 landscape:gap-2">
                    {STADIUMS.map((park) => {
                      const price = findItem(park.id)?.price ?? 0;
                      const owned = price === 0 || (profile?.unlocks.includes(park.id) ?? false);
                      const equippedPark = (profile?.slugger.stadium ?? "stadium-slugger") === park.id;
                      const selected = stadium.id === park.id;
                      const previewing = previewStadiumId === park.id && !equippedPark;
                      return (
                        <button
                          key={park.id}
                          type="button"
                          aria-label={
                            equippedPark
                              ? `${park.name}, selected stadium`
                              : `Preview ${park.name}${owned ? "" : `, unlock for ${price} Gold Balls`}`
                          }
                          aria-pressed={selected}
                          onClick={() => {
                            sfx.ensureAudio();
                            sfx.uiBlip();
                            setPreviewStadiumId(equippedPark ? null : park.id);
                          }}
                          className={`candy-card overflow-hidden p-0 text-left ${
                            selected ? "candy-yellow" : "candy-cream"
                          }`}
                        >
                          <span
                            aria-hidden
                            className="relative block h-14 w-full landscape:h-16"
                            style={{
                              background:
                                // Each park's thumbnail shows its sky:
                                // aurora ribbons, mesa sun, dome glow.
                                (park.palette.vibe === "aurora-night"
                                  ? `linear-gradient(115deg, transparent 18%, rgba(46,230,168,0.75) 34%, rgba(56,182,255,0.55) 46%, transparent 62%),` +
                                    `linear-gradient(100deg, transparent 42%, rgba(167,139,250,0.6) 56%, transparent 72%),` +
                                    `radial-gradient(circle at 82% 16%, rgba(255,255,255,0.95) 0 4%, transparent 9%),`
                                  : park.palette.vibe === "mesa-desert"
                                    ? `radial-gradient(circle at 38% 44%, rgba(255,196,107,0.98) 0 13%, rgba(255,140,60,0.55) 22%, transparent 34%),`
                                    : park.palette.vibe === "neon-dome"
                                      ? `radial-gradient(ellipse 90% 55% at 50% 58%, transparent 58%, rgba(34,211,238,0.8) 62%, rgba(232,121,249,0.65) 68%, transparent 76%),`
                                      : `radial-gradient(circle at 62% 18%, rgba(255,244,200,0.9) 0 6%, transparent 15%),`) +
                                `radial-gradient(circle at 14% 26%, rgba(255,250,230,0.95) 0 3.5%, transparent 9%),` +
                                `radial-gradient(circle at 86% 26%, rgba(255,250,230,0.95) 0 3.5%, transparent 9%),` +
                                `repeating-linear-gradient(90deg, rgba(255,255,255,0.13) 0 7px, transparent 7px 14px) 0 100% / 100% 30% no-repeat,` +
                                `linear-gradient(180deg, ${park.palette.skyTop} 0%, ${park.palette.skyMid} 40%, ${park.palette.skyLow} 52%, ${park.palette.fascia} 53%, ${park.palette.stands} 56%, ${park.palette.standsAlt} 66%, ${park.palette.wall} 70%, ${park.palette.grass} 73%, ${park.palette.grassDark} 100%)`,
                            }}
                          >
                            <span className="absolute inset-x-0 bottom-0 block bg-gradient-to-t from-black/55 to-transparent px-1 pb-0.5 pt-3 text-[8px] font-black leading-[1.05] text-white landscape:text-[9px]">
                              {park.name}
                            </span>
                            {selected && (
                              <span className="absolute right-0.5 top-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-[#22b84f] text-[10px] font-black text-white shadow">✓</span>
                            )}
                            {!owned && (
                              <span className="absolute left-0.5 top-0.5 rounded-full bg-black/55 px-1 py-px text-[8px] font-black text-[#ffd23e]">●{price.toLocaleString()}</span>
                            )}
                            {previewing && (
                              <span className="absolute left-0.5 top-0.5 rounded-full bg-black/55 px-1 py-px text-[8px] font-black text-white">👀</span>
                            )}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <p className="candy-chip mx-auto mt-1.5 hidden w-fit max-w-full px-3 py-0.5 text-center text-[11px] font-black leading-snug landscape:block">
                    {stadium.blurb}
                  </p>
                  {previewStadiumId && previewStadiumId !== (profile?.slugger.stadium ?? "stadium-slugger") && (() => {
                    const park = STADIUMS.find((x) => x.id === previewStadiumId);
                    if (!park) return null;
                    const price = findItem(park.id)?.price ?? 0;
                    const owned = price === 0 || (profile?.unlocks.includes(park.id) ?? false);
                    const afford = (profile?.goldBalls ?? 0) >= price;
                    return (
                      <div className="candy-panel candy-cream mt-1.5 flex flex-wrap items-center gap-2 px-3 py-2" aria-live="polite">
                        <p className="min-w-0 flex-1 text-[12px] font-black leading-snug">
                          👀 Previewing {park.name}
                        </p>
                        <button
                          type="button"
                          aria-label="Cancel stadium preview"
                          onClick={() => setPreviewStadiumId(null)}
                          className="candy-btn candy-red min-h-9 !rounded-full px-3 text-[12px] font-black"
                        >
                          ✕
                        </button>
                        <button
                          type="button"
                          disabled={buy.isPending || equip.isPending || (!owned && !afford)}
                          aria-label={owned ? `Play at ${park.name}` : afford ? `Unlock ${park.name} for ${price} Gold Balls` : `Not enough Gold Balls for ${park.name}`}
                          onClick={() => { if (owned) equip.mutate(park.id); else buy.mutate(park.id); }}
                          className="candy-btn candy-green min-h-10 whitespace-nowrap px-3.5 text-[12px] font-black disabled:opacity-60"
                        >
                          {owned ? "Play here" : afford ? `Unlock ● ${price.toLocaleString()}` : `Need ● ${price.toLocaleString()}`}
                        </button>
                      </div>
                    );
                  })()}
                </div>
                <div className="mt-2 grid grid-cols-4 gap-2">
                  <button
                    type="button"
                    aria-label="Customize your slugger"
                    onClick={() => { sfx.ensureAudio(); engine.current.customizeOrbit = 0; engine.current.customizePolar = 0; engine.current.customizeZoom = 1; engine.current.customizePanX = 0; engine.current.customizePanY = 0; setScreen("customize"); }}
                    className="candy-btn candy-purple min-h-11 px-1 text-[12px] font-black leading-tight"
                  >
                    👕 Slugger
                  </button>
                  <button
                    type="button"
                    aria-label="View your stats"
                    onClick={() => setScreen("stats")}
                    className="candy-btn candy-blue min-h-11 px-1 text-[12px] font-black leading-tight"
                  >
                    📊 Stats
                  </button>
                  <button
                    type="button"
                    aria-label={tiltOn ? "Turn tilt aiming off" : "Turn tilt aiming on"}
                    onClick={enableTilt}
                    className={`candy-btn min-h-11 px-1 text-[12px] font-black leading-tight ${tiltOn ? "candy-green" : "candy-navy"}`}
                  >
                    📱 Tilt {tiltOn ? "on" : "aim"}
                  </button>
                  <button
                    type="button"
                    aria-label="How to play"
                    aria-expanded={showHelp}
                    onClick={() => { sfx.ensureAudio(); sfx.uiBlip(); setShowHelp((v) => !v); }}
                    className={`candy-btn min-h-11 px-1 text-[12px] font-black leading-tight ${showHelp ? "candy-yellow" : "candy-orange"}`}
                  >
                    ❓ Help
                  </button>
                </div>
                {tiltOn && (
                  <button
                    type="button"
                    aria-label="Reset tilt aiming calibration and recentre the reticle"
                    onClick={resetTilt}
                    className="candy-btn candy-yellow mt-2 min-h-11 w-full px-3 text-[13px] font-black leading-tight"
                  >
                    ⟲ Reset tilt aim
                  </button>
                )}

              </div>
            </section>
          )}

          {screen === "game" && (
            <section aria-label="Game controls" className="px-3 pb-safe">
              <div className="mx-auto grid max-w-xl grid-cols-[minmax(0,1fr)_auto] items-end gap-3 pb-3 landscape:max-w-none landscape:px-4">
                <div className="min-w-0">
                  {replaying && (
                    <p className="text-xs font-bold text-white/90 drop-shadow">
                      Replay — tap anywhere to skip
                    </p>
                  )}
                  {hud?.mode === "training" && !replaying && (
                    <div className="candy-panel candy-navy-panel px-3 py-2.5">
                      <p className="text-[11px] font-bold leading-tight text-white/90">
                        Practice park · pick your pitch:
                      </p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <label className="text-[10px] font-black tracking-wider text-[#ffc61a]">
                          PITCH
                          <select
                            aria-label="Training pitch type"
                            value={trainingOpts.pitch}
                            onChange={(ev) => setTrainingOpts((o) => ({ ...o, pitch: ev.target.value as TrainingOptions["pitch"] }))}
                            className="candy-chip ml-1 min-h-9 px-2 text-[12px] font-black"
                          >
                            <option value="mixed">Mixed</option>
                            <option value="fastball">Fastball</option>
                            <option value="curveball">Curveball</option>
                            <option value="screwball">Screwball</option>
                            <option value="changeup">Changeup</option>
                            <option value="slider">Slider</option>
                            <option value="splitter">Splitter</option>
                            <option value="knuckleball">Knuckleball</option>
                            <option value="goldball">🟡 Gold ball</option>
                            <option value="doubleball">🟣 Double ball</option>
                            <option value="lifeball">🟢 Life ball</option>
                            <option value="fireball">🔴 Fire ball</option>
                            <option value="freezeball">🧊 Freeze ball</option>
                            <option value="twisterball">🌪️ Twister ball</option>
                            <option value="bombball">💣 Bomb ball</option>
                            <option value="heavyball">🪨 Heavy ball</option>
                            <option value="ghostball">👻 Ghost ball</option>
                            <option value="multiball">🔱 Multi ball ×3</option>
                            <option value="magnetball">🧲 Magnet ball</option>
                            <option value="rocketball">🚀 Rocket ball</option>
                            <option value="moonball">🌙 Moon ball</option>
                            <option value="giantball">🎈 Giant ball</option>
                            <option value="tinyball">🔍 Tiny ball</option>
                            <option value="targetball">🎯 Target ball</option>
                          </select>
                        </label>
                        <div className="flex gap-1" role="group" aria-label="Training pitch speed">
                          {([[0.8, "Gentle"], [1, "Game"], [1.18, "Pro"]] as const).map(([speed, label]) => (
                            <button
                              key={label}
                              type="button"
                              aria-label={`Training speed ${label}`}
                              aria-pressed={trainingOpts.speed === speed}
                              onClick={() => setTrainingOpts((o) => ({ ...o, speed }))}
                              className={`candy-btn min-h-9 whitespace-nowrap !rounded-full px-2.5 text-[11px] font-black ${
                                trainingOpts.speed === speed ? "candy-yellow" : "candy-navy"
                              }`}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}
                  {tiltOn && !replaying && (
                    <button
                      type="button"
                      aria-label="Reset tilt aiming calibration and recentre the reticle"
                      onClick={resetTilt}
                      className="candy-btn candy-yellow mt-2 min-h-10 px-3 text-[12px] font-black leading-tight"
                    >
                      ⟲ Reset tilt aim
                    </button>
                  )}
                  {hud && (
                  <div className="mt-2 flex flex-wrap items-center gap-1" role="group" aria-label="Called shot">
                    <span className="mr-0.5 text-[11px] font-black tracking-wider text-[#ffc61a] drop-shadow">CALL</span>
                    {([[-1, "◀ Left"], [0, "Centre"], [1, "Right ▶"]] as const).map(([dir, label]) => (
                      <button
                        key={dir}
                        type="button"
                        aria-label={`Call your shot to ${label.replace(/[◀▶ ]/g, "").toLowerCase()} field`}
                        aria-pressed={calledShot === dir}
                        onClick={() => callShot(dir)}
                        className={`candy-btn min-h-10 whitespace-nowrap !rounded-full px-2 text-[10px] font-black ${
                          calledShot === dir ? "candy-yellow" : "candy-navy"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  )}
                  {hud && (
                    <p className="mt-1 text-[11px] font-black text-white/85 drop-shadow">
                      Cycle +{SCORING.cycleBonus}: {hud.cycleMask & 1 ? "◀✓ " : "◀· "}{hud.cycleMask & 2 ? "●✓ " : "●· "}{hud.cycleMask & 4 ? "▶✓" : "▶·"}
                      {hud.streak >= 2 ? ` · COMBO ×${hud.streak}` : ""}
                    </p>
                  )}
                  {hud?.mode === "classic" && (
                    <p className="mt-1 text-[11px] font-black text-white/85 drop-shadow">
                      Classic: anything except a homer costs an out.
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  aria-label="Swing the bat"
                  onPointerDown={(ev) => {
                    ev.preventDefault();
                    engine.current.lastSwingPointerAt = ev.timeStamp;
                    swing(ev.timeStamp);
                  }}
                  onClick={(ev) => {
                    // Pointer-down already swung. The click on
                    // release must not swing again or skip a replay
                    // that started from this same tap. Keyboard and
                    // assistive clicks still work.
                    if (ev.timeStamp - engine.current.lastSwingPointerAt < 700) return;
                    swing(ev.timeStamp);
                  }}
                  className="candy-swing relative min-h-[108px] min-w-[108px] shrink-0 whitespace-nowrap !rounded-full px-3 text-[23px] landscape:min-h-[84px] landscape:min-w-[230px] landscape:px-10 landscape:text-[30px] font-black tracking-wide before:absolute before:-inset-3 before:content-['']"
                >
                  SWING
                  <span aria-hidden className="block text-[15px] leading-none">⚾</span>
                </button>
              </div>
            </section>
          )}

          {screen === "customize" && (() => {
            const equippedId = profile?.slugger[category];
            const selected = preview && preview.category === category
              ? preview
              : categoryItems.find((i) => i.id === equippedId) ?? categoryItems[0];
            const selOwned = selected ? selected.price === 0 || (profile?.unlocks.includes(selected.id) ?? false) : false;
            const selEquipped = selected?.id === equippedId;
            const selAfford = selected ? (profile?.goldBalls ?? 0) >= selected.price : false;
            const equippedItem = findItem(equippedId ?? "");
            const dPower = selected ? selected.power - (equippedItem?.power ?? 0) : 0;
            const dContact = selected ? selected.contact - (equippedItem?.contact ?? 0) : 0;
            const previewStats = preview && profile
              ? sluggerStats({ ...profile.slugger, [preview.category]: preview.id })
              : null;
            const sets = profile
              ? activeSets(preview ? { ...profile.slugger, [preview.category]: preview.id } : profile.slugger)
              : [];
            const designLabel = selected
              ? selected.brand
                ? `${brandById(selected.brand)?.name ?? "Sponsor"} patch + barrel branding`
                : selected.shape
                  ? `${selected.shape} silhouette${selected.pattern ? ` · ${selected.pattern} design` : ""}`
                  : selected.pattern && selected.pattern !== "solid"
                    ? `${selected.pattern} design`
                    : ["hairStyle", "glasses", "eyePatch", "helmet", "facialHair", "face"].includes(selected.category)
                      ? "distinct shape"
                      : "classic finish"
              : "";
            const close = () => {
              setPreview(null); setGripUi(false);
              engine.current.gripCam = false;
              sfx.setCrowdDensity(0.35); setScreen("menu");
            };
            const camBtn = "candy-btn candy-white min-h-9 min-w-9 shrink-0 whitespace-nowrap !rounded-full px-2.5 text-[12px] font-black leading-tight";
            return (
            <section aria-label="Customize your slugger" className="px-2.5 pb-safe landscape:flex landscape:justify-end landscape:px-4">
              {/* Bottom sheet in portrait (slugger owns the top half),
                  right rail in landscape (slugger owns the left).
                  One job per row: header, categories, designs, action. */}
              <div className={`candy-panel candy-cream mx-auto flex w-full max-w-xl flex-col overflow-hidden p-2.5 landscape:mx-0 landscape:max-h-[94dvh] landscape:w-[min(540px,46vw)] landscape:max-w-none ${costumeSlot ? "max-h-[82dvh]" : "max-h-[54dvh]"}`}>
                <div className="flex shrink-0 items-center gap-1.5">
                  <h2 className="candy-ribbon shrink-0 text-[13px] font-black leading-tight text-white">
                    ✨ CUSTOMIZE
                  </h2>
                  {profile && (
                    <span className="flex shrink-0 flex-wrap items-center gap-1" aria-label={`Power ${previewStats?.power ?? profile.power}, control ${previewStats?.contact ?? profile.contact}`}>
                      <span className="candy-chip shrink-0 whitespace-nowrap px-2 py-1 text-[11px] font-black">
                        PWR {previewStats?.power ?? profile.power}
                        {previewStats && previewStats.power !== profile.power && (
                          <span className={previewStats.power > profile.power ? "text-[#7dff8a]" : "text-[#ff9a9a]"}>
                            {" "}{previewStats.power > profile.power ? "+" : ""}{previewStats.power - profile.power}
                          </span>
                        )}
                      </span>
                      <span className="candy-chip shrink-0 whitespace-nowrap px-2 py-1 text-[11px] font-black">
                        CON {previewStats?.contact ?? profile.contact}
                        {previewStats && previewStats.contact !== profile.contact && (
                          <span className={previewStats.contact > profile.contact ? "text-[#7dff8a]" : "text-[#ff9a9a]"}>
                            {" "}{previewStats.contact > profile.contact ? "+" : ""}{previewStats.contact - profile.contact}
                          </span>
                        )}
                      </span>
                    </span>
                  )}
                  <button type="button" aria-label="Done customizing, back to main menu"
                    onClick={close}
                    className="candy-btn candy-yellow ml-auto min-h-9 shrink-0 whitespace-nowrap !rounded-full px-3.5 text-[13px] font-black">
                    ✓ Done
                  </button>
                </div>

                {/* Camera: one compact row, not a nine-button grid. */}
                <div className="mt-2 flex shrink-0 items-center gap-1.5" role="group" aria-label="Camera: rotate, zoom and view presets. You can also drag to orbit and pinch to zoom.">
                  <button type="button" aria-label="Rotate slugger left"
                    onClick={() => { engine.current.customizeOrbit = wrapOrbit(engine.current.customizeOrbit - 0.45); }}
                    className={camBtn}>⟲</button>
                  <button type="button" aria-label="Rotate slugger right"
                    onClick={() => { engine.current.customizeOrbit = wrapOrbit(engine.current.customizeOrbit + 0.45); }}
                    className={camBtn}>⟳</button>
                  <button type="button" aria-label="Zoom out"
                    onClick={() => { engine.current.customizeZoom = clamp(engine.current.customizeZoom * 0.8, 0.5, 3); }}
                    className={camBtn}>−</button>
                  <button type="button" aria-label="Zoom in"
                    onClick={() => { engine.current.customizeZoom = clamp(engine.current.customizeZoom * 1.25, 0.5, 3); }}
                    className={camBtn}>＋</button>
                  <span className="flex-1" />
                  <button type="button" aria-label="Full body view, head to feet"
                    onClick={() => { setGripUi(false); engine.current.gripCam = false; engine.current.customizeOrbit = 0; engine.current.customizePolar = 0; engine.current.customizeZoom = 1; engine.current.customizePanX = 0; engine.current.customizePanY = 0; }}
                    className={camBtn}>Full</button>
                  <button type="button" aria-label="Face and hat close-up view"
                    onClick={() => { setGripUi(false); engine.current.gripCam = false; engine.current.customizeOrbit = 0.42; engine.current.customizePolar = 0; engine.current.customizeZoom = 2.6; engine.current.customizePanX = 0; engine.current.customizePanY = 0; }}
                    className={camBtn}>Face</button>
                  <button type="button"
                    aria-label={gripUi ? "Hide grip close-up" : "Show grip close-up of hands on the bat"}
                    aria-pressed={gripUi}
                    onClick={() => { const on = !gripUi; setGripUi(on); engine.current.gripCam = on; }}
                    className={`candy-btn min-h-9 shrink-0 whitespace-nowrap !rounded-full px-2.5 text-[12px] font-black leading-tight ${gripUi ? "candy-yellow" : "candy-white"}`}>🧤</button>
                  <button type="button" aria-label="Test swing with previewed gear"
                    onClick={() => { sfx.ensureAudio(); sfx.swingWhoosh(); engine.current.customizeSwingT = 0; }}
                    className="candy-btn candy-pink min-h-9 shrink-0 whitespace-nowrap !rounded-full px-2.5 text-[12px] font-black leading-tight">⚾</button>
                </div>

                {/* Category rail: one scrolling row of chips. */}
                <div className="carousel-row -mx-0.5 mt-2 flex shrink-0 gap-1.5 px-0.5 pb-1" role="tablist" aria-label="Customization categories">
                  {CATEGORIES.map((c) => {
                    const count = CATALOG.filter((i) => i.category === c.id).length;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        role="tab"
                        aria-selected={category === c.id}
                        aria-label={`Show ${c.label} options, ${count} designs`}
                        onClick={() => { setCategory(c.id); setPreview(null); setCostumeSlot(null); setCostumeDraft(null); }}
                        className={`candy-btn min-h-10 shrink-0 whitespace-nowrap !rounded-full px-3 text-[12.5px] font-black leading-tight ${
                          category === c.id ? "candy-blue" : "candy-white"
                        }`}
                      >
                        {c.label} <span className="text-[10px] opacity-70">{count}</span>
                      </button>
                    );
                  })}
                </div>

                {sets.length > 0 && (
                  <p className="mt-1 shrink-0 truncate text-[11px] font-black text-[#123a7d]/80" aria-label="Gear set progress">
                    {sets.map(({ set, pieces, active, full }) =>
                      `${set.icon} ${set.name} ${pieces}/${set.items.length}${full ? " FULL" : active ? " ACTIVE" : ""}`).join("  ·  ")}
                  </p>
                )}

                {(category === "jersey" || category === "pants") && !costumeSlot && (
                  <button
                    type="button"
                    aria-label={`Design your own ${category} in the costume editor`}
                    onClick={() => { sfx.ensureAudio(); setPreview(null); setCostumeDraft(null); setCostumeSlot(category); }}
                    className="candy-btn candy-pink mt-2 min-h-11 w-full shrink-0 px-3 text-[13.5px] font-black leading-tight"
                  >
                    🎨 Design your own {category}
                    {profile?.slugger[category === "jersey" ? "customJersey" : "customPants"]
                      ? " · wearing yours ✓" : " — paint the cutout"}
                  </button>
                )}

                {costumeSlot ? (
                  <CostumeEditor
                    slot={costumeSlot}
                    saved={profile?.slugger[costumeSlot === "jersey" ? "customJersey" : "customPants"]}
                    baseColor={findItem(profile?.slugger[costumeSlot] ?? "")?.color ?? "#f8fafc"}
                    accentColor={findItem(profile?.slugger[costumeSlot] ?? "")?.accent ?? "#1d4ed8"}
                    saving={saveCustom.isPending}
                    onDraft={setCostumeDraft}
                    onSave={(design) => saveCustom.mutate({
                      slot: costumeSlot, design: JSON.stringify(design),
                    })}
                    onRemove={() => saveCustom.mutate({ slot: costumeSlot, design: null })}
                    onClose={() => { setCostumeSlot(null); setCostumeDraft(null); }}
                  />
                ) : (<>
                {/* Designs: the only scrolling area. */}
                <div className="mt-1.5 grid min-h-0 flex-1 auto-rows-max grid-cols-3 content-start gap-1.5 overflow-y-auto pb-1 pr-0.5 sm:grid-cols-4 landscape:grid-cols-4" aria-label={`${category} designs, tap to preview`}>
                  {categoryItems.map((item) => {
                    const owned = item.price === 0 || (profile?.unlocks.includes(item.id) ?? false);
                    const equipped = profile?.slugger[item.category] === item.id;
                    const isPreview = preview?.id === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        aria-label={`Preview ${item.name}${equipped ? ", equipped" : owned ? ", owned" : `, ${item.price} Gold Balls`}`}
                        aria-pressed={isPreview}
                        onClick={() => { sfx.ensureAudio(); sfx.uiBlip(); setPreview(item); }}
                        className={`candy-card min-w-0 p-1.5 text-left text-[#123a7d] ${
                          isPreview
                            ? "bg-[#bae6fd] ring-4 ring-[#38bdf8]"
                            : equipped
                              ? "bg-[#ffe9a8] ring-4 ring-[#ffc61a]"
                              : "bg-white"
                        }`}
                      >
                        <span aria-hidden className="relative block h-9 overflow-hidden rounded-lg border border-black/30" style={swatchStyle(item)}>
                          {item.text ? (
                            <span className="absolute inset-0 flex items-center justify-center text-[12px] font-black text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)]">
                              {item.text}
                            </span>
                          ) : GEOMETRY_ICON[item.category] ? (
                            <span className="absolute inset-0 flex items-center justify-center text-[19px] drop-shadow-[0_1px_2px_rgba(0,0,0,0.55)]">
                              {GEOMETRY_ICON[item.category]}
                            </span>
                          ) : item.pattern && PATTERN_GLYPH[item.pattern] ? (
                            <span className="absolute inset-0 flex items-center justify-center text-[19px] drop-shadow-[0_1px_2px_rgba(0,0,0,0.55)]">
                              {PATTERN_GLYPH[item.pattern]}
                            </span>
                          ) : null}
                          {item.shape && (
                            <span className="absolute bottom-0 right-0 rounded-tl bg-black/65 px-1 text-[8px] font-black uppercase text-[#7dd3fc]">
                              {item.shape}
                            </span>
                          )}
                        </span>
                        <span className="mt-1 block min-h-[26px] text-[11.5px] font-black leading-tight">{item.name}</span>
                        <span className="block text-[10px] font-bold leading-tight text-[#123a7d]/70">
                          {equipped ? "Equipped ✓" : owned ? "Owned" : `● ${item.price.toLocaleString()}`}
                          {(item.power !== 0 || item.contact !== 0) &&
                            ` · ${item.power ? `P${item.power > 0 ? "+" : ""}${item.power} ` : ""}${item.contact ? `C${item.contact > 0 ? "+" : ""}${item.contact}` : ""}`}
                          {setOfItem(item.id) ? ` · ${setOfItem(item.id)?.icon}` : ""}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {/* Action bar: selected design + buy/equip, always visible. */}
                {selected && (
                  <div className="mt-2 flex shrink-0 items-center gap-2 border-t-2 border-dashed border-[#123a7d]/15 pt-2" aria-live="polite">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13.5px] font-black leading-tight">
                        {preview && !selEquipped ? "👀 " : ""}{selected.name}
                      </p>
                      <p className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] font-bold leading-snug text-[#123a7d]/70">
                        <span>{designLabel}</span>
                        {(dPower !== 0 || dContact !== 0) && !selEquipped && (
                          <span className="inline-flex shrink-0 flex-wrap gap-1 whitespace-nowrap font-black">
                            {dPower !== 0 && (
                              <span className={dPower > 0 ? "text-[#15803d]" : "text-[#dc2626]"}>
                                {dPower > 0 ? "+" : ""}{dPower} PWR
                              </span>
                            )}
                            {dContact !== 0 && (
                              <span className={dContact > 0 ? "text-[#15803d]" : "text-[#dc2626]"}>
                                {dContact > 0 ? "+" : ""}{dContact} CON
                              </span>
                            )}
                          </span>
                        )}
                        {preview && ["hairStyle", "hairColor", "face", "facialHair", "glasses", "eyePatch"].includes(selected.category) && (
                          <span>· hat hidden for preview</span>
                        )}
                      </p>
                    </div>
                    {preview && !selEquipped && (
                      <button type="button" aria-label="Clear preview"
                        onClick={() => setPreview(null)}
                        className="candy-btn candy-red min-h-10 shrink-0 whitespace-nowrap !rounded-full px-3 text-[12px] font-black">
                        ✕
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={selEquipped || buy.isPending || equip.isPending || (!selOwned && !selAfford)}
                      aria-label={
                        selEquipped
                          ? `${selected.name} is equipped`
                          : selOwned
                            ? `Equip ${selected.name}`
                            : selAfford
                              ? `Buy and equip ${selected.name} for ${selected.price} Gold Balls`
                              : `Not enough Gold Balls for ${selected.name}`
                      }
                      onClick={() => {
                        sfx.ensureAudio();
                        if (selOwned) equip.mutate(selected.id);
                        else buy.mutate(selected.id);
                      }}
                      className={`candy-btn min-h-12 shrink-0 whitespace-nowrap px-4 text-[15px] font-black ${
                        selEquipped || (!selOwned && !selAfford)
                          ? "candy-navy opacity-70"
                          : "candy-green"
                      }`}
                    >
                      {selEquipped
                        ? "Equipped ✓"
                        : selOwned
                          ? "Equip"
                          : selAfford
                            ? `🛒 Buy ● ${selected.price.toLocaleString()}`
                            : `Need ● ${(selected.price - (profile?.goldBalls ?? 0)).toLocaleString()} more`}
                    </button>
                  </div>
                )}
                </>)}
              </div>
            </section>
            );
          })()}

          {screen === "stats" && (
            <section aria-label="Your stats" className="px-3 pb-safe">
              <div className="candy-panel candy-cream mx-auto flex max-h-[68dvh] max-w-xl flex-col overflow-hidden p-3 pb-2">
                <div className="flex shrink-0 items-center justify-between gap-2">
                  <h2 className="candy-ribbon text-base font-black leading-none text-white">⭐ SLUGGER STATS</h2>
                  <button type="button" aria-label="Close stats and back to main menu"
                    onClick={() => setScreen("menu")}
                    className="candy-btn candy-red min-h-9 shrink-0 whitespace-nowrap !rounded-full px-3 text-[12px] font-black">✕ Close</button>
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto pr-0.5">
                {profile && stats ? (
                  <>
                    <p className="mt-2 text-sm font-black text-[#123a7d]/80">
                      {profile.rank} · {profile.rankPoints} rank pts
                      {profile.nextRankAt ? ` · next rank at ${profile.nextRankAt}` : " · top rank!"}
                    </p>
                    <dl className="mt-3 grid grid-cols-2 gap-2 text-center sm:grid-cols-3">
                      {[
                        ["Games", stats.games],
                        ["Home runs", stats.homeRuns],
                        ["Longest", stats.longestFt ? `${stats.longestFt} ft` : "—"],
                        ["Best Arcade", stats.bestArcade],
                        ["Best Classic", stats.bestClassic],
                        ["Best Time Attack", stats.bestTimeAttack],
                        ["Best Long Ball", stats.bestLongBall ? `${stats.bestLongBall.toLocaleString()} pts` : "—"],
                        ["Career ladder", `${stats.careerBeaten}/${CAREER_OPPONENTS.length}`],
                        ["Duel W–L", `${stats.duelWins}–${stats.duelLosses}`],
                        ["Swings", stats.swings],
                        ["Hits", stats.hits],
                        ["Gold earned", stats.goldEarned.toLocaleString()],
                      ].map(([label, value]) => (
                        <div key={label} className="candy-card bg-white px-2 py-3">
                          <dt className="text-[11px] font-black tracking-widest text-[#123a7d]/55">{String(label).toUpperCase()}</dt>
                          <dd className="text-2xl font-black tabular-nums">{value}</dd>
                        </div>
                      ))}
                    </dl>
                    <h3 className="candy-ribbon mt-4 text-[13px] font-black text-white">🏆 ACHIEVEMENTS</h3>
                    <ul className="mt-1.5 grid grid-cols-2 gap-1.5 text-left">
                      {([
                        ["First homer", stats.homeRuns >= 1, `${Math.min(stats.homeRuns, 1)}/1 HR`],
                        ["10 homers", stats.homeRuns >= 10, `${Math.min(stats.homeRuns, 10)}/10 HR`],
                        ["50 homers", stats.homeRuns >= 50, `${Math.min(stats.homeRuns, 50)}/50 HR`],
                        ["400 ft club", stats.longestFt >= 400, stats.longestFt ? `${stats.longestFt} ft best` : "no drive yet"],
                        [`Monster ${SCORING.monsterFt} ft`, stats.longestFt >= SCORING.monsterFt, stats.longestFt ? `${stats.longestFt} ft best` : "no drive yet"],
                        ["Arcade 1,500", stats.bestArcade >= 1500, `${stats.bestArcade.toLocaleString()} best`],
                        ["Classic 1,000", stats.bestClassic >= 1000, `${stats.bestClassic.toLocaleString()} pts best`],
                        ["Duel winner", stats.duelWins >= 1, `${stats.duelWins} wins`],
                        ["Career first win", stats.careerBeaten >= 1, `${stats.careerBeaten}/${CAREER_OPPONENTS.length} beaten`],
                        ["Ladder champion", stats.careerBeaten >= CAREER_OPPONENTS.length, `${stats.careerBeaten}/${CAREER_OPPONENTS.length} beaten`],
                        ["Time Attack 1,200", stats.bestTimeAttack >= 1200, `${stats.bestTimeAttack.toLocaleString()} best`],
                        ["Long Ball 1,500", stats.bestLongBall >= 1500, stats.bestLongBall ? `${stats.bestLongBall.toLocaleString()} pts best` : "no score yet"],
                        ["Gold hoard 5,000", stats.goldEarned >= 5000, `${stats.goldEarned.toLocaleString()} earned`],
                        ["Century of swings", stats.swings >= 100, `${Math.min(stats.swings, 100)}/100 swings`],
                      ] as [string, boolean, string][]).map(([label, done, progress]) => (
                        <li key={label} className={`candy-card px-2.5 py-2 ${done ? "candy-yellow" : "bg-white text-[#123a7d]/70"}`}>
                          <span className="block text-[12px] font-black leading-tight">{done ? "🏆 " : "🔒 "}{label}</span>
                          <span className="block text-[10px] font-bold leading-tight opacity-80">{progress}</span>
                        </li>
                      ))}
                    </ul>
                    {stats.games === 0 && (
                      <p className="mt-3 text-center text-sm font-bold text-[#123a7d]/70">
                        No games banked yet — Arcade is the fastest way to fill this page.
                      </p>
                    )}
                  </>
                ) : (
                  <p className="mt-2 text-sm font-bold text-[#123a7d]/70">Loading…</p>
                )}
                </div>
                {/* Sticky footer: Back always pinned to the bottom. */}
                <div className="sticky bottom-0 shrink-0 border-t-2 border-dashed border-[#123a7d]/20 pt-2">
                  <button type="button" aria-label="Back to main menu"
                    onClick={() => setScreen("menu")}
                    className="candy-btn candy-yellow min-h-11 w-full whitespace-nowrap px-3 text-[13px] font-black">← Back</button>
                </div>
              </div>
            </section>
          )}

          {screen === "result" && hud && (
            <section aria-label="Game result" className="px-3 pb-safe">
              <div className="candy-panel candy-cream candy-pop mx-auto max-h-[72dvh] max-w-xl overflow-y-auto p-4 text-center">
                <h2 className="logo-title text-4xl leading-tight">
                  {hud.mode === "duel"
                    ? hud.won ? "🏆 DUEL WON!" : "CPU TAKES IT"
                    : hud.mode === "career"
                      ? hud.won ? `🏆 BEAT ${hud.cpuName.toUpperCase()}!` : `${hud.cpuName.toUpperCase()} WINS`
                      : hud.mode === "training"
                        ? "TRAINING DONE"
                        : hud.mode === "timeattack"
                          ? "⏱ TIME UP!"
                          : hud.mode === "longball"
                            ? "🚀 LONG BALL DONE"
                            : "GAME OVER"}
                </h2>
                <p className="mt-1 text-lg font-black tabular-nums">
                  {hud.mode === "duel" || hud.mode === "career"
                    ? `You ${hud.score.toLocaleString()} — ${hud.cpuScore.toLocaleString()} ${hud.cpuName}`
                    : hud.mode === "longball"
                      ? `${hud.score.toLocaleString()} points · ${hud.totalFeet.toLocaleString()} total feet`
                      : `${hud.score.toLocaleString()} points`}
                  {hud.longestFt > 0 && ` · longest ${hud.longestFt} ft`}
                </p>
                <p className="mt-1 text-sm font-black text-[#123a7d]/75">
                  {hud.homeRuns} HR · {hud.hits}/{hud.swings} swings connected
                </p>
                {award ? (
                  <p className="candy-chip candy-chip-gold mx-auto mt-2 w-fit px-4 py-1 text-base font-black">
                    +{award.gold} Gold Balls{award.rank ? ` · +${award.rank} rank pts` : ""}
                  </p>
                ) : (
                  <p className="mt-2 text-sm font-bold text-[#123a7d]/70">Banking your earnings…</p>
                )}
                {hud.mode === "career" && hud.won && hud.careerStage + 1 < CAREER_OPPONENTS.length && (
                  <button
                    type="button"
                    aria-label={`Next opponent: ${CAREER_OPPONENTS[hud.careerStage + 1]?.name}`}
                    onClick={() => startMode("career", { careerStage: hud.careerStage + 1 })}
                    className="candy-btn candy-pink mt-3 min-h-12 w-full px-2 py-2 text-[15px] font-black leading-tight"
                  >
                    🪜 Next: {CAREER_OPPONENTS[hud.careerStage + 1]?.title} {CAREER_OPPONENTS[hud.careerStage + 1]?.name} ▶
                  </button>
                )}
                <div className="mt-3 grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    aria-label={`Play ${MODE_INFO[hud.mode].name} again`}
                    onClick={() => startMode(hud.mode)}
                    className="candy-btn candy-green min-h-11 px-2 py-2 text-[13px] font-black leading-tight"
                  >
                    Play again
                  </button>
                  <button
                    type="button"
                    aria-label="Back to main menu"
                    onClick={() => setScreen("menu")}
                    className="candy-btn candy-yellow min-h-11 px-2 py-2 text-[13px] font-black leading-tight"
                  >
                    Main menu
                  </button>
                </div>
                <button
                  type="button"
                  aria-label="Customize your slugger with your Gold Balls"
                  onClick={() => { engine.current.customizeOrbit = 0; engine.current.customizePolar = 0; engine.current.customizeZoom = 1; engine.current.customizePanX = 0; engine.current.customizePanY = 0; setScreen("customize"); }}
                  className="candy-btn candy-purple mt-2 min-h-10 w-full px-2 text-[12px] font-black leading-tight"
                >
                  👕 Spend Gold Balls
                </button>
              </div>
            </section>
          )}
        </div>
      </div>
    </OneScreen>
  );
}
