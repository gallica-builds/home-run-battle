// Home Run Battle — game shell + engine glue.
// Pure logic lives in ./game/* (physics, pitches, modes, tuning) and the
// catalog in server/src/catalog.ts; this file wires input, the frame loop,
// HUD and screens to that logic and to the renderer. That separation is
// deliberate: the logic modules translate cleanly to Rust for a future
// Godot + GDExtension port.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { OneScreen } from "@hatch/space-sdk/client";
import { api, type ApiResponse } from "./api";
import {
  CATALOG, CATEGORIES, DEFAULT_SLUGGER, activeSets, batShapeFor, elementFor, findItem, setOfItem,
  sluggerStats, type Category, type Item,
} from "../../server/src/catalog";
import {
  FIELD, FEEL, ITEM_BALL_HELP, PITCH_LABEL, SCORING, SPECIAL_HINTS, SWING, isItemBall,
  type ModeId, type PitchType, type SpecialHint,
} from "./game/tuning";
import { PITCHERS, nextPitcher, pitcherById, type Pitcher } from "./game/pitchers";
import {
  CRITICAL_RULES, evaluateCritical, pickReplayPackage,
  type CriticalVerdict, type ReplayFx, type ReplayPackage,
} from "./game/critical";
import { nextPitch, pitchPosition, type Pitch, type TrainingOptions } from "./game/pitches";
import {
  isHomer, launchFlight, pitchSpeedMph, resolveSwing, stepFlight,
  type FlightState, type SwingResult,
} from "./game/physics";
import { MODE_INFO, applySwing, cpuAtBat, newModeState, setCalledShot, type Bonus, type ModeState } from "./game/modes";
import { Renderer, sampleSwing, type Look, type Particle, type SceneState } from "./game/renderer";
import { STADIUMS, stadiumById } from "./game/stadiums";
import { brandById } from "./game/brands";
import * as sfx from "./game/audio";

type Profile = ApiResponse<typeof api, "getProfile">;
type Screen = "menu" | "customize" | "stats" | "game" | "result";
type Phase = "idle" | "windup" | "pitch" | "flight" | "replay" | "between";

interface Banner { title: string; sub: string; tone: "gold" | "red" | "white" }
interface Award { gold: number; rank: number }

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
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
    eyePatch: slugger.eyePatch ?? DEFAULT_SLUGGER.eyePatch,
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
    jersey: pitcher.jersey, jerseyAccent: pitcher.accent, jerseyPattern: "pinstripe",
    pants: "#e8ecf2", pantsAccent: pitcher.jersey, pantsPattern: "pinstripe",
    cleats: "#1c1c22", cleatsAccent: pitcher.accent, cleatsPattern: "stripe",
    glasses: "glasses-none", eyePatch: "patch-none",
    helmet: pitcher.jersey, helmetAccent: pitcher.accent, helmetPattern: "stripe",
    bat: "#c98a4b", batAccent: "#8a5a2b", batPattern: "woodgrain",
    gloves: pitcher.jersey, glovesAccent: pitcher.accent, glovesPattern: "stripe",
    wristbands: "transparent", wristbandsAccent: pitcher.accent, wristbandsPattern: "hoops",
    sleeves: pitcher.jersey, sleevesAccent: pitcher.accent, sleevesPattern: "solid",
    tape: "#18181b", tapeAccent: "#f8fafc", tapePattern: "solid",
    jerseyNumber: pitcher.number, nameplate: "",
    facialHair: "fh-none", helmetStyle: "helmet-blue", batShape: "bat-wood",
    bodyW, bodyH, sponsor: "",
  };
}

const ELEMENT_BURST: Record<string, string[]> = {
  fire: ["#ff6a1a", "#ffb03a", "#e63946", "#fff3c4"],
  lightning: ["#38bdf8", "#bae6fd", "#fde047", "#ffffff"],
  ice: ["#a5f3fc", "#e0f2fe", "#7dd3fc", "#ffffff"],
  gold: ["#ffd23e", "#f5c542", "#fff3c4", "#ffffff"],
  none: ["#f8fafc", "#ffc61a", "#ffe9a8"],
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
    case "pinstripe":
      return { background: `repeating-linear-gradient(90deg, ${base} 0 13px, ${acc} 13px 15px)` };
    case "hoops":
      return { background: `repeating-linear-gradient(0deg, ${base} 0 13px, ${acc} 13px 21px)` };
    case "sash":
      return { background: `linear-gradient(115deg, ${base} 38%, ${acc} 38% 62%, ${base} 62%)` };
    case "gradient":
      return { background: `linear-gradient(180deg, ${acc}, ${base} 70%)` };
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
      return { background: `linear-gradient(180deg, ${base} 36%, ${acc} 36% 64%, ${base} 64%)` };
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
  const [calledShot, setCalledShotUi] = useState<-1 | 0 | 1 | null>(null);
  const [popups, setPopups] = useState<Bonus[]>([]);
  const [fx, setFx] = useState<{ id: number; kind: ReplayFx | string } | null>(null);
  /** Animated special-ball telegraph chip (icon + succinct hint). */
  const [specialHint, setSpecialHint] = useState<(SpecialHint & { id: number; type: PitchType }) | null>(null);
  const specialHintRef = useRef(specialHint);
  specialHintRef.current = specialHint;
  const [replayDist, setReplayDist] = useState(0);
  const [showHelp, setShowHelp] = useState(false);
  const [pitcherUi, setPitcherUi] = useState<Pitcher>(PITCHERS[0] as Pitcher);
  const [gripUi, setGripUi] = useState(false);
  const [replayInfo, setReplayInfo] = useState<{ name: string; reasons: string[]; tier: number } | null>(null);
  const popupTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showPopups = useCallback((bonuses: Bonus[]) => {
    if (bonuses.length === 0) return;
    setPopups(bonuses);
    if (popupTimer.current) clearTimeout(popupTimer.current);
    popupTimer.current = setTimeout(() => setPopups([]), 2600);
  }, []);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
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
    swingT: -1,
    windupT: -1,
    flight: null as FlightState | null,
    trail: [] as { x: number; y: number; z: number }[],
    particles: [] as Particle[],
    shake: 0,
    hitStopUntil: 0,
    lastResult: null as SwingResult | null,
    replayDone: false,
    perfectTiming: false,
    replayT: 0,
    replayShot: -1,
    replayShotAt: 0,
    replayLaunched: false,
    recorded: false,
    time: 0,
    pitcherT: -1,
    boardFlash: 0,
    poleFlash: 0,
    contactFlash: 0,
    pending: null as SwingResult | null,
    pitchStartAt: 0,
    pointUntil: 0,
    customizeOrbit: 0,
    customizePolar: 0,
    customizeZoom: 1,
    customizePanX: 0,
    customizePanY: 0,
    customizeSwingT: -1,
    pendingBonuses: [] as Bonus[],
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
  });

  const invalidate = useCallback(
    () => queryClient.invalidateQueries({ queryKey: ["profile"] }),
    [queryClient],
  );

  const buy = useMutation({
    mutationFn: (itemId: string) => api.buyItem({ itemId }),
    onSuccess: () => { sfx.coinChime(); setNotice(""); setPreview(null); setPreviewStadiumId(null); },
    onError: (e) => setNotice(e instanceof Error ? e.message : "Couldn't buy that."),
    onSettled: invalidate,
  });
  const equip = useMutation({
    mutationFn: (itemId: string) => api.equipItem({ itemId }),
    onSuccess: () => { setPreview(null); setPreviewStadiumId(null); },
    onError: (e) => setNotice(e instanceof Error ? e.message : "Couldn't equip that."),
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
    setHud(s ? { ...s } : null);
  }, []);

  const burst = useCallback((x: number, y: number, z: number, colors: string[], n: number, spread = 6, gravity = 5.5) => {
    const e = engine.current;
    for (let i = 0; i < n; i++) {
      e.particles.push({
        x, y, z,
        vx: (Math.random() - 0.5) * spread,
        vy: Math.random() * spread * 0.9 + 2,
        vz: (Math.random() - 0.5) * spread,
        life: 1.4 + Math.random(), maxLife: 2.2,
        color: colors[i % colors.length] ?? "#ffc61a",
        size: 1 + Math.random() * 1.6, gravity,
      });
    }
  }, []);

  /** Critical-shot ring burst at the plate — a shockwave of sparks. */
  const ringBurst = useCallback((colors: string[], n: number) => {
    const e = engine.current;
    for (let i = 0; i < n; i++) {
      const ang = (i / n) * Math.PI * 2;
      e.particles.push({
        x: 0, y: 1.05, z: 0.3,
        vx: Math.cos(ang) * 4.6, vy: Math.sin(ang) * 2.6 + 1.6, vz: Math.sin(ang) * 4.6,
        life: 0.9 + Math.random() * 0.5, maxLife: 1.4,
        color: colors[i % colors.length] ?? "#ffc61a",
        size: 1.4 + Math.random(), gravity: 2.4,
      });
    }
  }, []);

  const finishGame = useCallback(() => {
    const e = engine.current;
    if (!e.state || e.recorded) return;
    e.recorded = true;
    e.phase = "idle";
    setReplaying(false);
    const s = e.state;
    recordRef.current({
      mode: s.mode,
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
    const difficulty = e.mode === "duel" ? 1.06 : e.mode === "arcade" ? 1 + e.state.outs * 0.012 : 1;
    e.pitch = e.forcedPitch
      ? nextPitch("training", 0, 0, 1, { pitch: e.forcedPitch, speed: 1 }, e.pitcher)
      : nextPitch(e.mode, e.state.outs, e.state.streak, difficulty, trainingRef.current, e.pitcher);
    e.forcedPitch = null;
    e.phase = "windup";
    e.phaseT = 0;
    e.windupT = 0;
    e.windupDur = 0.62 * e.pitcher.tempo;
    e.pitcherT = 0;
    e.swingT = -1;
    e.pending = null;
    e.flight = null;
    e.trail = [];
    e.critical = null;
    e.replayDone = false;
    e.replayShot = -1;
    e.replayLaunched = false;
    const special = isItemBall(e.pitch.type);
    setPitchLabel(special ? PITCH_LABEL[e.pitch.type].split(" — ")[0] as string : "");
    // Telegraph: animated hint chip + screen-edge effect in the
    // ball's colour, up before the windup even finishes.
    const hint = special ? SPECIAL_HINTS[e.pitch.type] : undefined;
    setSpecialHint(hint ? { ...hint, id: Date.now(), type: e.pitch.type } : null);
    if (special) setFx({ id: Date.now(), kind: `ball-${e.pitch.type}` });
    setBanner(special ? null : bullpenNote ? {
      title: bullpenNote,
      sub: `${e.pitcher.hand === "L" ? "Left-handed" : "Right-handed"} · ${e.pitcher.blurb}`,
      tone: "white",
    } : null);
    // The crowd hushes as the pitcher comes set — anticipation.
    sfx.crowdHush(true);
  }, []);

  const afterPlay = useCallback(() => {
    const e = engine.current;
    if (!e.state) return;
    if (e.state.finished) {
      finishGame();
    } else {
      e.phase = "between";
      e.phaseT = 0;
    }
    syncHud();
  }, [finishGame, syncHud]);

  const resolvePlay = useCallback((result: SwingResult | null) => {
    const e = engine.current;
    if (!e.state) return;
    setSpecialHint(null);
    e.state = applySwing(e.state, result);
    e.lastResult = result;
    if (e.mode === "duel") e.state = cpuAtBat(e.state);

    if (result && result.kind !== "whiff") {
      e.flight = launchFlight(result);
      e.trail = [];
      e.phase = "flight";
      e.phaseT = 0;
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
      const grade = perfect ? "PERFECT TIMING" : result.quality >= 0.88 ? "Barrelled" : result.quality >= 0.72 ? "Solid contact" : result.quality >= 0.5 ? "Contact" : "Weak contact";
      // Why an out happened, always explicit — derby rules confuse
      // otherwise: in Classic anything that isn't a homer is an out;
      // in Arcade only whiff/foul/taken cost an out.
      const outReason =
        e.state.mode === "classic" && !homer
          ? result.kind === "foul"
            ? `Foul ball — out ${e.state.outs} of ${SCORING.classicOuts}`
            : `Not a homer — out ${e.state.outs} of ${SCORING.classicOuts} in Classic`
          : e.state.mode === "arcade" && result.kind === "foul"
            ? `Foul ball — out ${e.state.outs} of ${SCORING.arcadeOuts}`
            : "";
      const combo = homer && e.state.streak >= 2 ? `COMBO ×${e.state.streak} · bat ignited — next HR bonus grows` : "";
      e.pendingBonuses = critical.critical
        ? [{ label: "⚡ CRITICAL!", detail: critical.reasons.join(" · "), points: 0 }, ...e.state.lastBonuses]
        : e.state.lastBonuses;
      const element = elementFor(profileRef.current?.slugger ?? DEFAULT_SLUGGER);
      setFx({
        id: Date.now(),
        kind: homer && isItemBall(result.pitchType) ? `ball-${result.pitchType}`
          : result.pitchType === "fireball" && homer ? "fire"
          : result.pitchType === "freezeball" && homer ? "ice"
          : critical.critical ? (critical.tier >= 2 ? "critical" : "perfect")
          : perfect && homer ? "perfect"
          : homer ? (element === "fire" ? "fire" : element === "ice" ? "ice" : element === "lightning" ? "electric" : "hr")
          : "flash",
      });
      if (critical.critical) {
        sfx.criticalSting(critical.tier);
        sfx.vibrate(critical.tier >= 3 ? [50, 40, 90] : [40, 30, 60]);
        e.shake = Math.max(e.shake, 6 + critical.tier * 3);
        ringBurst(
          ELEMENT_BURST[element] ?? ["#ffc61a"],
          26 + critical.tier * 14,
        );
      }
      if (homer && isItemBall(result.pitchType)) sfx.itemBallFx(result.pitchType);
      if (result.distanceFt > 330 && !homer) sfx.crowdGasp();
      if (homer && e.state.streak >= 2) sfx.crowdRhythm(e.state.streak);
      setBanner({
        title: critical.critical ? "⚡ CRITICAL!" : perfect && homer ? "PERFECT!" : result.label,
        sub: `${critical.critical ? `${critical.reasons.join(" · ")}\n` : ""}${result.distanceFt} ft · ${Math.round(result.exitMph)} mph · ${grade} (${result.timingMs > 0 ? "+" : ""}${result.timingMs} ms)${e.state.lastPoints ? ` · +${e.state.lastPoints}` : ""}${combo ? `\n${combo}` : ""}${e.state.lastNote ? `\n${e.state.lastNote}` : ""}${outReason ? `\n${outReason}` : ""}`,
        tone: homer ? "gold" : result.kind === "foul" ? "red" : "white",
      });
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
          (result.hitsJumbotron || result.hitsFoulPole ? 0.08 : 0), 0.55, 1);
        if (e.mode === "training") sfx.crowdCheer(0.4, 2.2);
        else sfx.crowdRoar(roarLevel, 4.6 + roarLevel * 1.8);
        burst(0, 24, 118, ELEMENT_BURST[elementFor(profileRef.current?.slugger ?? DEFAULT_SLUGGER)] ?? ["#ffc61a"], 70, 14);
        sfx.fireworksPop();
        if (result.hitsJumbotron || result.hitsFoulPole || e.state.streak >= 2) sfx.organSting();
        if (e.state.streak >= 3) {
          burst(-30, 30, 118, ["#ffc61a", "#ec4899", "#a3e635"], 60, 12);
          setTimeout(() => sfx.fireworksPop(), 350);
        }
      } else if (result.kind === "foul") {
        sfx.crowdGroan();
      } else if (result.hitsWall) {
        sfx.crowdCheer(0.65);
      } else {
        sfx.crowdCheer(clamp(0.2 + result.distanceFt / 700, 0.2, 0.65));
      }
    } else {
      sfx.crowdHush(false);
      sfx.crowdGroan();
      const countsOut = e.state.mode === "classic" || e.state.mode === "arcade";
      const outLimit = e.state.mode === "classic" ? SCORING.classicOuts : SCORING.arcadeOuts;
      setBanner({
        title: result ? result.label : "Taken pitch",
        sub: result
          ? `${result.timingLabel} (${result.timingMs > 0 ? "+" : ""}${result.timingMs} ms)${countsOut ? ` — swing and a miss, out ${e.state.outs} of ${outLimit}` : ""}`
          : countsOut
            ? `No swing — taken pitch counts as out ${e.state.outs} of ${outLimit}`
            : e.state.mode === "duel" ? "CPU is still hitting…" : "Watch it all the way in",
        tone: "red",
      });
      if (e.state.lastBonuses.length > 0) showPopups(e.state.lastBonuses);
      e.phase = "between";
      e.phaseT = -0.16; // brief banner beat, then the next pitch
    }
    if (result?.kind === "foul") showPopups(e.state.lastBonuses);
    syncHud();
  }, [burst, ringBurst, showPopups, syncHud]);

  const swing = useCallback((atMs: number = performance.now()) => {
    const e = engine.current;
    sfx.ensureAudio();
    if (screenRef.current !== "game") return;
    if (e.phase === "replay") {
      // Tap skips the replay.
      e.phase = "between";
      e.phaseT = 0;
      e.swingT = -1;
      e.replayShot = -1;
      setReplaying(false);
      setBanner(null);
      afterPlay();
      return;
    }
    if (e.phase !== "pitch" || !e.pitch || e.swingT >= 0 || e.pending) return;
    e.swingT = 0;
    sfx.swingWhoosh();
    const p = profileRef.current;
    // Timing is measured from the tap (touch taps report their touch-down
    // time, so drag-aim latency doesn't make every swing late), plus half
    // the swing's travel to the contact point.
    const timingSec = (atMs - e.pitchStartAt) / 1000 + 0.07 - e.pitch.flightTime;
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
  }, [afterPlay]);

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

  const startMode = useCallback((mode: ModeId) => {
    sfx.ensureAudio();
    sfx.uiBlip();
    setPreview(null);
    // Stands fill by mode: sparse practice park for Training,
    // moderate Classic, full house Arcade/Duel.
    sfx.setCrowdDensity(mode === "training" ? 0.1 : mode === "classic" ? 0.55 : 1);
    const e = engine.current;
    e.mode = mode;
    e.pitcher = PITCHERS[Math.floor(Math.random() * PITCHERS.length)] ?? (PITCHERS[0] as Pitcher);
    e.pitchesThrown = 0;
    e.critical = null;
    setPitcherUi(e.pitcher);
    const slugger = profileRef.current?.slugger ?? DEFAULT_SLUGGER;
    const effects = activeSets(slugger).filter((x) => x.active).map((x) => x.set.id);
    e.state = newModeState(mode, effects);
    setPopups([]);
    e.recorded = false;
    e.particles = [];
    e.flight = null;
    e.pending = null;
    e.swingT = -1;
    e.boardFlash = 0;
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
    const renderer = new Renderer(canvas);
    rendererRef.current = renderer;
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

        // particles always integrate in real time
        for (const p of e.particles) {
          p.life -= rawDt;
          p.vy -= p.gravity * rawDt;
          p.x += p.vx * rawDt; p.y += p.vy * rawDt; p.z += p.vz * rawDt;
          if (p.y < 0.1) { p.y = 0.1; p.vy *= -0.35; }
        }
        e.particles = e.particles.filter((p) => p.life > 0);
        if (e.swingT >= 0 && e.phase !== "replay") {
          e.swingT += rawDt;
          if (e.swingT > 0.95) e.swingT = -1;
        }
        if (e.pitcherT >= 0) {
          // Pose timeline is tempo-normalised: Heat's high kick takes
          // longer, Sidewinder is quick to the plate.
          e.pitcherT += rawDt / e.pitcher.tempo;
          if (e.pitcherT > 1.7) e.pitcherT = -1;
        }
        if (e.customizeSwingT >= 0) {
          e.customizeSwingT += rawDt;
          if (e.customizeSwingT > 0.95) e.customizeSwingT = -1;
        }
        e.boardFlash = Math.max(0, e.boardFlash - rawDt * 1.7);
        e.poleFlash = Math.max(0, e.poleFlash - rawDt * 1.4);
        e.contactFlash = Math.max(0, e.contactFlash - rawDt * 3.4);

        if (screenRef.current === "game" && e.state && dt > 0) {
          e.phaseT += dt;
          switch (e.phase) {
            case "between":
              if (e.phaseT > 0.34) startPitch();
              break;
            case "windup":
              e.windupT = clamp(e.phaseT / e.windupDur, 0, 1);
              if (e.phaseT >= e.windupDur) {
                e.phase = "pitch";
                e.phaseT = 0;
                e.windupT = -1;
                e.pitchStartAt = now;
                if (e.pitch && isItemBall(e.pitch.type)) sfx.specialCue(e.pitch.type);
                if (e.pitch) setPitchLabel(isItemBall(e.pitch.type) ? `${PITCH_LABEL[e.pitch.type].split(" — ")[0]} · ${pitchSpeedMph(e.pitch)} mph` : `${pitchSpeedMph(e.pitch)} mph`);
              }
              break;
            case "pitch": {
              const pending = e.pending;
              if (pending && e.swingT >= 0.11 && (pending.kind !== "whiff" || e.swingT >= 0.32 || (e.pitch !== null && e.phaseT >= e.pitch.flightTime * 0.98))) {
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
                  burst(0, 1.05, 0.3,
                    ELEMENT_BURST[elementFor(profileRef.current?.slugger ?? DEFAULT_SLUGGER)] ?? ["#ffc61a"],
                    Math.round(8 + pending.quality * 30), 2.5 + pending.quality * 3.5, 3.2);
                } else {
                  sfx.mittPop();
                }
                setCalledShotUi(null);
                resolvePlay(pending);
              } else if (!pending && e.pitch && e.phaseT > e.pitch.flightTime * 1.14) {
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
              let stepScale: number = FEEL.flightTimeScale;
              if (e.phase === "replay") {
                const pkg = e.replayPackage;
                e.replayT += rawDt;
                // Slow-mo swing: constant rate into contact at
                // replayT=0.5 (swingT 0.11), then an exponential
                // settle into the follow-through with matched
                // derivative at contact — no freeze, no snap.
                e.swingT = e.replayT < 0.5
                  ? e.replayT * 0.22
                  : 0.11 + 0.45 * (1 - Math.exp(-(e.replayT - 0.5) * 0.49));
                if (!e.replayLaunched && e.replayT >= 0.5 && e.lastResult) {
                  e.replayLaunched = true;
                  e.flight = launchFlight(e.lastResult);
                  e.trail = [];
                  sfx.batCrack(1, e.lastResult?.kind ?? "homer");
                  sfx.crowdGasp();
                  e.shake = Math.max(e.shake, 4);
                  setFx({ id: Date.now(), kind: pkg?.shots[0].fx ?? "perfect" });
                }
                const z = e.flight?.z ?? 0;
                const contactHold = pkg?.contactHold ?? 1.05;
                const nextShot =
                  e.replayT < contactHold ? 0 : z < 58 ? 1 : z < 92 ? 2 : 3;
                if (nextShot !== e.replayShot) {
                  e.replayShot = nextShot;
                  e.replayShotAt = e.replayT;
                  // Each cut fires its package's screen effect.
                  const shotFx = pkg?.shots[nextShot]?.fx;
                  if (shotFx) setFx({ id: Date.now(), kind: shotFx });
                  if (nextShot === 1) sfx.swingWhoosh();
                  if (nextShot === 3 && !e.replayFinalePlayed) {
                    e.replayFinalePlayed = true;
                    sfx.crowdRoar(0.95, 3.6);
                  }
                }
                // Speed ramp from the package: freeze-frame contact,
                // whip-fast pan, slow again as it clears the wall —
                // the exact curve differs per package.
                stepScale = pkg?.shots[e.replayShot]?.speed ?? FEEL.slowMoFactor;
                if (e.replayShot === 3 && z > 104) stepScale = Math.min(stepScale, 0.42);
                if (e.flight) {
                  const d = Math.round(Math.hypot(e.flight.x, e.flight.z) * 3.281);
                  setReplayDist((prev) => (Math.abs(prev - d) >= 2 ? d : prev));
                }
              }
              if (e.flight) {
                e.flight = stepFlight(e.flight, dt * stepScale, stadiumRef.current);
                const lastTrail = e.trail[e.trail.length - 1];
                if (!lastTrail || Math.hypot(e.flight.x - lastTrail.x, e.flight.y - lastTrail.y, e.flight.z - lastTrail.z) > 1.6) {
                  e.trail.push({ x: e.flight.x, y: e.flight.y, z: e.flight.z });
                  if (e.trail.length > 40) e.trail.shift();
                }
                const ev = e.flight.event;
                if (ev === "board") {
                  e.boardFlash = 1;
                  e.shake = Math.max(e.shake, 5);
                  sfx.boardThud();
                  sfx.crowdCheer(1);
                  sfx.organSting();
                  sfx.vibrate([40, 30, 60]);
                  burst(e.flight.x, e.flight.y, e.flight.z, ["#ffc61a", "#f8fafc", "#60a5fa"], 46, 9);
                  if (e.phase === "flight") {
                    setBanner({ title: "BOARD HIT!", sub: `Jumbotron bonus +${SCORING.jumbotronBonus}`, tone: "gold" });
                    showPopups(e.pendingBonuses);
                    e.pendingBonuses = [];
                  }
                } else if (ev === "pole") {
                  e.poleFlash = 1;
                  sfx.poleClang();
                  sfx.crowdCheer(0.9);
                  sfx.vibrate([30, 20, 50]);
                  burst(e.flight.x, e.flight.y, e.flight.z, ["#facc15", "#f8fafc"], 30, 7);
                  if (e.phase === "flight") {
                    setBanner({ title: "OFF THE POLE!", sub: `Fair ball — pole bonus +${SCORING.foulPoleBonus}`, tone: "gold" });
                    showPopups(e.pendingBonuses);
                    e.pendingBonuses = [];
                  }
                } else if (ev === "wall") {
                  if (e.phase === "flight") { showPopups(e.pendingBonuses); e.pendingBonuses = []; }
                  sfx.wallThud();
                  sfx.crowdCheer(0.55);
                  burst(e.flight.x, e.flight.y, e.flight.z, ["#a7f3d0", "#f8fafc"], 16, 5);
                } else if (ev === "stands") {
                  if (e.phase === "flight") { showPopups(e.pendingBonuses); e.pendingBonuses = []; }
                  // Ball dies in the seats: second swell + confetti.
                  if (e.phase === "flight") sfx.crowdCheer(0.85, 2.6);
                  burst(e.flight.x, e.flight.y + 3, e.flight.z,
                    ["#ffc61a", "#e63946", "#60a5fa", "#a3e635", "#f8fafc"], 55, 8, 1.6);
                }
              }
              if (e.phase === "flight") {
                const done = !e.flight || e.flight.landed || e.phaseT > 4.2;
                if (done) {
                  const r = e.lastResult;
                  if (e.pendingBonuses.length > 0) { showPopups(e.pendingBonuses); e.pendingBonuses = []; }
                  const wantsReplay = r !== null && !e.replayDone &&
                    (e.critical?.critical ?? false);
                  if (wantsReplay && r) {
                    e.replayDone = true;
                    const pkg = pickReplayPackage(e.lastReplayPackageId);
                    e.replayPackage = pkg;
                    e.lastReplayPackageId = pkg.id;
                    setReplayInfo({
                      name: pkg.name,
                      reasons: e.critical?.reasons ?? [],
                      tier: e.critical?.tier ?? 1,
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
                      title: "⚡ CRITICAL REPLAY",
                      sub: `${e.critical?.reasons.join(" · ") ?? ""}\n${pkg.name} director · ${r.distanceFt} ft — tap to skip`,
                      tone: "gold",
                    });
                  } else {
                    afterPlay();
                  }
                }
              } else {
                const landed = e.flight?.landed ?? false;
                const done =
                  (landed && e.replayT - e.replayShotAt > 0.55) ||
                  e.replayT > 4.8 + (e.critical?.tier ?? 1) * 0.35;
                if (done) {
                  e.swingT = -1;
                  e.replayShot = -1;
                  setReplaying(false);
                  setBanner(null);
                  afterPlay();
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
          : baseSlugger;
        if (pv && ["hairStyle", "hairColor", "face", "facialHair", "glasses", "eyePatch"].includes(pv.category)
            && (effectiveSlugger.helmet ?? "").startsWith("helmet-")
            && effectiveSlugger.helmet !== "helmet-none") {
          effectiveSlugger.helmet = "helmet-none";
        }
        const look = lookFromSlugger(effectiveSlugger);
        const inGame = screenRef.current === "game" || screenRef.current === "result";
        let pitchBall: SceneState["pitchBall"] = null;
        if (inGame && e.phase === "pitch" && e.pitch) {
          const t = clamp(e.phaseT / e.pitch.flightTime, 0, 1.14);
          const pos = pitchPosition(e.pitch, Math.min(t, 1));
          pitchBall = { x: pos.x, y: pos.y, z: FIELD.moundZ * (1 - t) + 0.4 * t };
        } else if (inGame && e.phase === "windup" && e.pitch) {
          pitchBall = { x: e.pitch.releaseX, y: e.pitch.releaseY, z: FIELD.moundZ - 0.4 };
        }
        const s = e.state;
        const scene: SceneState = {
          look,
          camera: e.gripCam
            ? "grip"
            : screenRef.current === "customize"
            ? "customize"
            : !inGame
              ? "menu"
              : e.phase === "flight"
                ? "flight"
                : e.phase === "replay"
                  ? "replay"
                  : "batting",
          time: e.time,
          aimX: e.aimX,
          aimY: e.aimY,
          showReticle: inGame && e.phase !== "flight" && e.phase !== "replay",
          pitchBall,
          pitchType: e.pitch?.type ?? null,
          pitchT: e.phase === "pitch" && e.pitch ? clamp(e.phaseT / e.pitch.flightTime, 0, 1) : 0,
          targetX: e.pitch?.targetX ?? 0,
          targetY: e.pitch?.targetY ?? 0.5,
          calledShot: s?.calledShot ?? null,
          pointing: e.time < e.pointUntil,
          flightBall: e.flight && (e.phase === "flight" || e.phase === "replay")
            ? { x: e.flight.x, y: e.flight.y, z: e.flight.z }
            : null,
          trail: e.trail,
          swingT: screenRef.current === "customize" ? e.customizeSwingT : e.swingT,
          pitcherT: e.pitcherT,
          boardFlash: e.boardFlash,
          poleFlash: e.poleFlash,
          contactFlash: e.contactFlash,
          jumbotronText: s && inGame
            ? `${MODE_INFO[s.mode].name.toUpperCase()}\n${s.mode === "duel" ? `${s.score} — ${s.cpuScore}` : s.score}`
            : "HOME RUN\nBATTLE",
          particles: e.particles,
          shake: e.shake,
          stadium: stadiumRef.current,
          replayShot: e.phase === "replay" ? e.replayShot : -1,
          replayCam: e.replayPackage?.shots[Math.max(0, e.replayShot)]?.cam ?? "orbit",
          replayT: e.replayT,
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
            ? e.mode === "training" ? 0.1 : e.mode === "classic" ? 0.55 : 1
            : screenRef.current === "customize" ? 0.16 : 0.38,
          multiCount: e.lastResult?.multiCount ?? 1,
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
    engine.current.aimX = clamp((nx - 0.56) * 2.4, -1.15, 1.15);
    engine.current.aimY = clamp((0.6 - ny) / 0.29, -0.12, 1.12);
  }, []);

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.code === "Space") {
        ev.preventDefault();
        swing();
      }
      const step = 0.09;
      if (ev.code === "ArrowLeft") engine.current.aimX = clamp(engine.current.aimX - step, -1.2, 1.2);
      if (ev.code === "ArrowRight") engine.current.aimX = clamp(engine.current.aimX + step, -1.2, 1.2);
      if (ev.code === "ArrowUp") engine.current.aimY = clamp(engine.current.aimY + step, -0.15, 1.15);
      if (ev.code === "ArrowDown") engine.current.aimY = clamp(engine.current.aimY - step, -0.15, 1.15);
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
      // Smooth toward the tilt target so the oval glides, not jitters.
      const tx = clamp((ev.gamma - e.tiltBase.gamma) / 24, -1.2, 1.2);
      const ty = clamp(0.5 + (e.tiltBase.beta - ev.beta) / 34, -0.15, 1.15);
      e.aimX += (tx - e.aimX) * 0.35;
      e.aimY += (ty - e.aimY) * 0.35;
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

  const toggleMute = useCallback(() => {
    setMutedState((m) => {
      sfx.setMuted(!m);
      return !m;
    });
  }, []);

  useEffect(() => {
    const w = window as unknown as { __hrb?: unknown };
    w.__hrb = {
      start: (mode: ModeId) => startMode(mode),
      swing: () => swing(),
      aimAtPitch: (dy = 0) => {
        const e = engine.current;
        if (e.pitch) { e.aimX = e.pitch.targetX; e.aimY = e.pitch.targetY + dy; }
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
        swing(e.pitchStartAt + (e.pitch.flightTime - 0.07 + ms / 1000) * 1000);
      },
      swingSamples: (aimX = 0, aimY = 0.5) => sampleSwing(aimX, aimY),
      previewItem: (id: string) => { const it = findItem(id); if (it) { setCategory(it.category); setPreview(it); setScreen("customize"); } },
      customize: () => setScreen("customize"),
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
      hint: () => specialHintRef.current,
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
        critical: engine.current.critical,
        pitcher: engine.current.pitcher.id,
        stadium: stadiumRef.current.id,
      }),
    };
  }, [startMode, swing, callShot]);

  const categoryItems = useMemo(() => CATALOG.filter((i) => i.category === category), [category]);
  const stats = profile?.stats;

  return (
    <OneScreen className="bg-[#071633] text-white select-none">
      <div className="relative flex h-full flex-col">
        <canvas
          ref={canvasRef}
          aria-label="Home Run Battle stadium. Drag or move to aim the oval, tap or press Space to swing."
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
              engine.current.aimX = clamp(
                engine.current.aimX + ((ev.clientX - pointer.current.x) / rect.width) * 3.6, -1.15, 1.15);
              engine.current.aimY = clamp(
                engine.current.aimY - ((ev.clientY - pointer.current.y) / rect.height) * 2.6, -0.12, 1.12);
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
              swing(); // second finger taps while the first drags the oval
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

        {/* Top bar: identity chips, never over the plate */}
        <header className="pointer-events-none relative z-10 flex items-start justify-between gap-2 px-3 pt-safe">
          <div className="pointer-events-auto flex min-w-0 flex-1 flex-wrap items-center gap-1.5 pt-2">
            <span className="rounded-full bg-black/55 px-2 py-0.5 text-[11px] font-black text-[#ffc61a] backdrop-blur sm:text-xs">
              ● {profile ? profile.goldBalls.toLocaleString() : "…"} Gold Balls
            </span>
            <span className="rounded-full bg-black/55 px-2 py-0.5 text-[11px] font-bold backdrop-blur sm:text-xs">
              {profile ? profile.rank : "Loading…"}
              {profile && <span className="hidden sm:inline"> · {profile.rankPoints} pts</span>}
            </span>
            {profile && (
              <span className="hidden rounded-full bg-black/55 px-2 py-0.5 text-[11px] font-bold backdrop-blur min-[480px]:inline sm:text-xs">
                PWR {profile.power} · CON {profile.contact}
              </span>
            )}
          </div>
          <div className="pointer-events-auto flex gap-2 pt-2">
            <button
              type="button"
              aria-label={muted ? "Unmute sound" : "Mute sound"}
              onClick={toggleMute}
              className="min-h-9 min-w-9 rounded-full bg-black/55 px-2 text-base backdrop-blur"
            >
              {muted ? "🔇" : "🔊"}
            </button>
            {screen === "game" && (
              <button
                type="button"
                aria-label="End game and bank earnings"
                onClick={exitGame}
                className="min-h-9 shrink-0 whitespace-nowrap rounded-full bg-black/55 px-3 text-sm font-bold backdrop-blur"
              >
                End
              </button>
            )}
          </div>
        </header>

        {/* HUD — one compact arcade score strip, like the original */}
        {screen === "game" && hud && (
          <div className="pointer-events-none relative z-10 px-2">
            <div className="mx-auto flex max-w-xl flex-nowrap items-center justify-between gap-1.5 whitespace-nowrap rounded-xl bg-black/72 px-2.5 py-1.5 shadow-lg backdrop-blur">
              <span className="text-[10px] font-black tracking-wide text-[#ffc61a]">
                {MODE_INFO[hud.mode].name.toUpperCase()}
              </span>
              <span className="text-lg font-black tabular-nums leading-none">
                {hud.mode === "duel" ? `${hud.score}–${hud.cpuScore}` : hud.score}
              </span>
              <span className="text-[10px] font-black tracking-wide text-white/75">
                HR <span className="text-sm text-white">{hud.homeRuns}</span>
              </span>
              {hud.mode === "duel" ? (
                <span className="text-[10px] font-black tracking-wide text-white/75">
                  FIRST TO {SCORING.duelTarget}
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

        {screen === "game" && hud?.mode === "duel" && (
          <div className="pointer-events-none relative z-10 px-2 pt-1" aria-label={`Duel race: you ${hud.score}, CPU ${hud.cpuScore}, first to ${SCORING.duelTarget}`}>
            <div className="mx-auto max-w-xl rounded-xl bg-black/60 px-2.5 py-1.5 backdrop-blur">
              <div className="flex items-center gap-2 text-[10px] font-black">
                <span className="w-8 text-[#7dd3fc]">YOU</span>
                <span className="h-2 flex-1 rounded bg-white/15">
                  <span className="block h-2 rounded bg-[#38bdf8] transition-all" style={{ width: `${clamp((hud.score / SCORING.duelTarget) * 100, 0, 100)}%` }} />
                </span>
                <span className="tabular-nums">{hud.score}</span>
              </div>
              <div className="mt-1 flex items-center gap-2 text-[10px] font-black">
                <span className="w-8 text-[#ff6b6b]">CPU</span>
                <span className="h-2 flex-1 rounded bg-white/15">
                  <span className="block h-2 rounded bg-[#e63946] transition-all" style={{ width: `${clamp((hud.cpuScore / SCORING.duelTarget) * 100, 0, 100)}%` }} />
                </span>
                <span className="tabular-nums">{hud.cpuScore}</span>
              </div>
            </div>
          </div>
        )}

        {screen === "game" && hud && hud.swings === 0 && !replaying && (
          <div className="pointer-events-none relative z-10 mt-1.5 flex justify-center px-3">
            <p className="rounded-full bg-black/65 px-3 py-1 text-center text-[11px] font-black text-[#ffe9a8] backdrop-blur">
              {MODE_INFO[hud.mode].hint}
            </p>
          </div>
        )}

        {screen === "game" && hud && !replaying && (
          <div className="pointer-events-none relative z-10 mt-1 flex justify-center px-3">
            <p className="rounded-full bg-black/55 px-3 py-0.5 text-center text-[10px] font-black text-white/85 backdrop-blur">
              ⚾ {pitcherUi.name} ({pitcherUi.hand === "L" ? "LHP" : "RHP"})
              {hud.shieldOuts > 0 ? ` · 🧊 shield ×${hud.shieldOuts}` : ""}
              {hud.mode === "duel" && hud.cpuFrozen > 0 ? ` · 🧊 CPU frozen (${hud.cpuFrozen})` : ""}
            </p>
          </div>
        )}

        {/* Special-ball telegraph: icon + succinct hint, animated in
            the ball's colour, clear of the pitch lane. */}
        {specialHint && screen === "game" && !replaying && (
          <div className="pointer-events-none relative z-10 mt-1.5 flex justify-center px-3" aria-live="polite">
            <p
              key={specialHint.id}
              className="special-hint flex items-center gap-1.5 rounded-full bg-black/72 px-3 py-1 text-[13px] font-black backdrop-blur"
              style={{ color: specialHint.color, boxShadow: `inset 0 0 0 2px ${specialHint.color}` }}
            >
              <span className={`hint-icon hint-icon-${specialHint.type}`} aria-hidden>{specialHint.icon}</span>
              <span>{specialHint.name} — {specialHint.hint}</span>
            </p>
          </div>
        )}

        {/* Result banner: small and off-centre (top-left under the HUD)
            so it never blocks the ball's flight path. */}
        {banner && screen === "game" && (
          <div className="pointer-events-none absolute left-3 top-[15%] z-10 max-w-[52%] text-left">
            <div
              className={`${banner.title.startsWith("⚡") ? "critical-banner " : ""}text-[22px] font-black italic leading-none tracking-tight drop-shadow-[0_3px_0_rgba(0,0,0,0.6)] sm:text-3xl ${
                banner.tone === "gold" ? "text-[#ffc61a]" : banner.tone === "red" ? "text-[#ff6b6b]" : "text-white"
              }`}
            >
              {banner.title}
            </div>
            {banner.sub && (
              <div className="mt-1 whitespace-pre-line rounded-lg bg-black/45 px-2 py-1 text-[11px] font-bold leading-snug text-white backdrop-blur-sm sm:text-xs">
                {banner.sub}
              </div>
            )}
          </div>
        )}

        {/* Screenspace juice: impact flash / perfect chromatic edge /
            HR vignette + speed lines. Never blocks the ball. */}
        {fx && screen === "game" && (
          <div
            key={fx.id}
            aria-hidden
            className={`pointer-events-none absolute inset-0 z-20 ${
              fx.kind.startsWith("ball-") ? `fx-${fx.kind}`
              : fx.kind === "perfect" ? "fx-perfect"
              : fx.kind === "hr" ? "fx-hr"
              : fx.kind === "critical" ? "fx-critical"
              : fx.kind === "fire" ? "fx-fire"
              : fx.kind === "ice" ? "fx-ice"
              : fx.kind === "electric" ? "fx-electric"
              : "fx-flash bg-white"
            }`}
            onAnimationEnd={() => setFx(null)}
          />
        )}
        {(fx?.kind === "hr" || fx?.kind === "critical") && screen === "game" && (
          <div key={`sl-${fx.id}`} aria-hidden className="speed-lines pointer-events-none absolute inset-0 z-20" />
        )}

        {/* Bonus popup stack: every bonus, big and obvious, stacked
            down the right edge clear of the ball's flight. */}
        {popups.length > 0 && screen === "game" && (
          <div aria-live="polite" className="pointer-events-none absolute right-2 top-[19%] z-20 flex w-[46%] max-w-[230px] flex-col items-end gap-1.5">
            {popups.map((b, i) => (
              <div
                key={`${b.label}-${i}`}
                className="bonus-pop rounded-xl bg-black/68 px-2.5 py-1.5 text-right shadow-lg backdrop-blur"
                style={{ animationDelay: `${i * 0.13}s` }}
              >
                <span className="block text-[15px] font-black italic leading-none text-[#ffc61a] drop-shadow">
                  {b.label}
                </span>
                <span className="mt-0.5 block text-[13px] font-black leading-none text-white">
                  {b.detail}
                </span>
              </div>
            ))}
          </div>
        )}

        {/* Replay letterbox + REPLAY bug + live distance counter */}
        {replaying && screen === "game" && (
          <>
            <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 z-20 h-[7%] bg-black/92" />
            <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 z-20 h-[7%] bg-black/92" />
            <div className="pointer-events-none absolute left-3 top-[8.5%] z-20 max-w-[86%]">
              <div className="flex items-center gap-2">
                <span className="rounded bg-[#e63946] px-2 py-0.5 text-[11px] font-black italic tracking-widest text-white">
                  ⚡ CRITICAL REPLAY{replayInfo ? ` · ${replayInfo.name}` : ""}
                </span>
                <span className="rounded bg-black/60 px-2 py-0.5 text-sm font-black tabular-nums text-[#ffc61a] backdrop-blur">
                  {replayDist} ft
                </span>
              </div>
              {replayInfo && replayInfo.reasons.length > 0 && (
                <p className="mt-1 inline-block rounded bg-black/55 px-2 py-0.5 text-[11px] font-black text-[#ffe9a8] backdrop-blur">
                  Why: {replayInfo.reasons.join(" · ")}
                </p>
              )}
            </div>
          </>
        )}

        {screen === "menu" && (
          <div className="pointer-events-none absolute inset-x-0 top-12 z-10 px-4">
            <h1 className="text-center text-[34px] font-black italic leading-none tracking-tight drop-shadow-[0_4px_0_rgba(0,0,0,0.6)] sm:text-5xl">
              HOME RUN <span className="text-[#ffc61a]">BATTLE</span>
            </h1>
            <p className="mx-auto mt-1 max-w-md text-center text-xs font-bold text-white drop-shadow-[0_2px_0_rgba(0,0,0,0.7)]">
              Tilt or drag the oval onto the ball — tap as it crosses the plate.
            </p>
          </div>
        )}

        <div className="relative z-10 mt-auto">
          {notice && (
            <p role="status" className="mx-3 mb-2 rounded-xl bg-[#7f1d1d]/90 px-4 py-2 text-center text-sm font-semibold">
              {notice}
            </p>
          )}

          {screen === "menu" && showHelp && (
            <section aria-label="How to play" className="px-3">
              <div className="mx-auto mb-2 max-h-[54vh] max-w-xl overflow-y-auto rounded-3xl bg-[#0b1e3a]/95 p-4 shadow-2xl backdrop-blur">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-lg font-black italic">HOW TO PLAY</h2>
                  <button
                    type="button"
                    aria-label="Close how to play"
                    onClick={() => setShowHelp(false)}
                    className="min-h-9 rounded-xl bg-white/15 px-3 text-sm font-black active:scale-95"
                  >
                    ✕ Close
                  </button>
                </div>
                <h3 className="mt-3 text-sm font-black text-[#ffc61a]">⚾ Hitting</h3>
                <p className="mt-1 text-[13px] font-semibold leading-snug text-white/85">
                  Drag / tilt / move to put the glowing oval on the ball, tap (or SWING / Space)
                  as it crosses the plate. Timing steers it: <b>early → right field</b>,{" "}
                  <b>perfect → straight centre</b>, <b>late → left field</b>. Closer to the sweet
                  spot = longer carry. Outside the hit zone you miss or foul it off.
                </p>
                <h3 className="mt-3 text-sm font-black text-[#ffc61a]">⚡ Critical shots — when do they trigger?</h3>
                <p className="mt-1 text-[13px] font-semibold leading-snug text-white/85">
                  A homer is <b>CRITICAL</b> — full multi-angle slow-mo replay, sting, fireworks —
                  when any of these happen. The ⚡ CRITICAL! callout at contact names the reason:
                </p>
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-[13px] font-semibold leading-snug text-white/85">
                  {CRITICAL_RULES.map((rule) => <li key={rule}>{rule}</li>)}
                </ul>
                <p className="mt-1 text-[13px] font-semibold leading-snug text-white/85">
                  Six replay directors rotate (Orbit Whip, Low Hero, Broadcast, Dugout,
                  Sky Crane, Freeze Frame) — different angles, speed ramps and effects each
                  time, never the same twice in a row. Tap to skip.
                </p>
                <h3 className="mt-3 text-sm font-black text-[#ffc61a]">🎯 Special balls — all 16 (Arcade / Duel, practice any in Training)</h3>
                <p className="mt-1 text-[13px] font-semibold leading-snug text-white/85">
                  Every special ball announces itself during the windup: coloured screen edge,
                  animated hint chip, signature sound. Read the hint, hunt the ball.
                </p>
                <ul className="mt-1 space-y-0.5 text-[13px] font-semibold leading-snug text-white/85">
                  {ITEM_BALL_HELP.map((b) => (
                    <li key={b.type}>{b.icon} {b.text}</li>
                  ))}
                </ul>
                <h3 className="mt-3 text-sm font-black text-[#ffc61a]">🧢 Pitchers</h3>
                <p className="mt-1 text-[13px] font-semibold leading-snug text-white/85">
                  Six arms rotate out of the bullpen every 9 pitches — left-handers whose
                  breaking balls run the other way, a sidearmer, a high-kick flamethrower,
                  a knuckleballer and a pinpoint veteran. Watch the scouting report when
                  the bullpen door opens.
                </p>
                <ul className="mt-1 space-y-0.5 text-[13px] font-semibold leading-snug text-white/85">
                  {PITCHERS.map((arm) => (
                    <li key={arm.id}>
                      <b>{arm.name}</b> ({arm.hand === "L" ? "LHP" : "RHP"}) — {arm.blurb}
                    </li>
                  ))}
                </ul>
                <h3 className="mt-3 text-sm font-black text-[#ffc61a]">🏆 Modes &amp; outs</h3>
                <p className="mt-1 text-[13px] font-semibold leading-snug text-white/85">
                  Classic: only homers count, anything else is an out (10 outs, gold balls at 9).
                  Arcade: every fair hit scores, only whiff / foul / taken costs an out.
                  Duel: race the CPU to {SCORING.duelTarget} — attack balls hurt the CPU,
                  freeze balls ice its ticker. Call your shot for +{SCORING.calledShotBonus},
                  complete the cycle for +{SCORING.cycleBonus}. Gold Balls are earned only
                  by playing — no purchases, ever.
                </p>
              </div>
            </section>
          )}

          {screen === "menu" && (
            <section aria-label="Main menu" className="px-3 pb-safe">
              <div className="mx-auto max-w-xl pb-3">
                <div className="mb-2" role="group" aria-label="Choose stadium">
                  <div className="grid grid-cols-3 gap-2">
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
                          className={`rounded-2xl px-2 py-1.5 text-left shadow-lg backdrop-blur active:scale-[0.98] ${
                            selected
                              ? "bg-[#ffc61a] text-[#451a03]"
                              : "bg-black/60 text-white"
                          }`}
                        >
                          <span className="block whitespace-nowrap text-[10px] font-black leading-tight">
                            {park.name}
                          </span>
                          <span className="mt-0.5 block text-[10px] font-bold leading-tight opacity-85">
                            {equippedPark
                              ? "Selected ✓"
                              : previewing
                                ? "👀 Previewing"
                                : owned
                                  ? "Tap to preview"
                                  : `● ${price.toLocaleString()} · tap to preview`}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <p className="mt-1 text-center text-[11px] font-bold text-white/85 drop-shadow">
                    {stadium.blurb} · poles {Math.round(stadium.wallPoleM * 3.281)} ft
                  </p>
                  {previewStadiumId && previewStadiumId !== (profile?.slugger.stadium ?? "stadium-slugger") && (() => {
                    const park = STADIUMS.find((x) => x.id === previewStadiumId);
                    if (!park) return null;
                    const price = findItem(park.id)?.price ?? 0;
                    const owned = price === 0 || (profile?.unlocks.includes(park.id) ?? false);
                    const afford = (profile?.goldBalls ?? 0) >= price;
                    return (
                      <div className="mt-1.5 flex items-center gap-2 rounded-2xl bg-black/65 px-3 py-2 backdrop-blur" aria-live="polite">
                        <p className="min-w-0 flex-1 truncate text-[12px] font-black">
                          👀 Previewing {park.name}
                        </p>
                        <button
                          type="button"
                          aria-label="Cancel stadium preview"
                          onClick={() => setPreviewStadiumId(null)}
                          className="min-h-9 rounded-xl bg-white/15 px-2.5 text-[12px] font-black active:scale-95"
                        >
                          ✕
                        </button>
                        <button
                          type="button"
                          disabled={buy.isPending || equip.isPending || (!owned && !afford)}
                          aria-label={owned ? `Play at ${park.name}` : afford ? `Unlock ${park.name} for ${price} Gold Balls` : `Not enough Gold Balls for ${park.name}`}
                          onClick={() => { if (owned) equip.mutate(park.id); else buy.mutate(park.id); }}
                          className="min-h-9 whitespace-nowrap rounded-xl bg-[#ffc61a] px-3 text-[12px] font-black text-[#451a03] active:scale-[0.98] disabled:opacity-50"
                        >
                          {owned ? "Play here" : afford ? `Unlock ● ${price.toLocaleString()}` : `Need ● ${price.toLocaleString()}`}
                        </button>
                      </div>
                    );
                  })()}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {(Object.keys(MODE_INFO) as ModeId[]).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      aria-label={`Play ${MODE_INFO[mode].name}`}
                      onClick={() => startMode(mode)}
                      className={`rounded-2xl px-3 py-1.5 text-left shadow-lg active:scale-[0.98] ${
                        mode === "arcade"
                          ? "bg-[#ffc61a] text-[#451a03]"
                          : mode === "duel"
                            ? "bg-[#e63946] text-white"
                            : "bg-white/92 text-[#0b1e3a]"
                      }`}
                    >
                      <span className="block text-base font-black leading-tight">{MODE_INFO[mode].name}</span>
                      <span className="mt-0.5 block text-[10px] font-semibold leading-snug opacity-80">
                        {MODE_INFO[mode].blurb}
                      </span>
                    </button>
                  ))}
                </div>
                <div className="mt-2 grid grid-cols-4 gap-2">
                  <button
                    type="button"
                    aria-label="Customize your slugger"
                    onClick={() => { sfx.ensureAudio(); engine.current.customizeOrbit = 0; engine.current.customizePolar = 0; engine.current.customizeZoom = 1; engine.current.customizePanX = 0; engine.current.customizePanY = 0; setScreen("customize"); }}
                    className="min-h-9 whitespace-nowrap rounded-xl bg-black/60 px-1 text-[12px] font-black backdrop-blur active:scale-[0.98]"
                  >
                    👕 Slugger
                  </button>
                  <button
                    type="button"
                    aria-label="View your stats"
                    onClick={() => setScreen("stats")}
                    className="min-h-9 whitespace-nowrap rounded-xl bg-black/60 px-1 text-[12px] font-black backdrop-blur active:scale-[0.98]"
                  >
                    📊 Stats
                  </button>
                  <button
                    type="button"
                    aria-label={tiltOn ? "Turn tilt aiming off" : "Turn tilt aiming on"}
                    onClick={enableTilt}
                    className={`min-h-9 whitespace-nowrap rounded-xl px-1 text-[12px] font-black backdrop-blur active:scale-[0.98] ${tiltOn ? "bg-[#2e9e4f]" : "bg-black/60"}`}
                  >
                    📱 Tilt {tiltOn ? "on" : "aim"}
                  </button>
                  <button
                    type="button"
                    aria-label="How to play, critical shots and item balls"
                    aria-expanded={showHelp}
                    onClick={() => { sfx.ensureAudio(); sfx.uiBlip(); setShowHelp((v) => !v); }}
                    className={`min-h-9 whitespace-nowrap rounded-xl px-1 text-[12px] font-black backdrop-blur active:scale-[0.98] ${showHelp ? "bg-[#ffc61a] text-[#451a03]" : "bg-black/60"}`}
                  >
                    ❓ Help
                  </button>
                </div>
                <p className="mt-2 hidden text-center text-xs font-semibold text-white/70 min-[480px]:block">
                  Drag / tilt / move to aim · tap, click or Space to swing · early drives right, perfect centre, late pushes left · call your shot for +{SCORING.calledShotBonus}
                </p>
                <p className="mt-1 text-center text-[10px] font-medium text-white/45">
                  Player model: “Baseball Player” by vinish.dev, CC BY 4.0 (recoloured)
                </p>
              </div>
            </section>
          )}

          {screen === "game" && (
            <section aria-label="Game controls" className="px-3 pb-safe">
              <div className="mx-auto flex max-w-xl items-end justify-between gap-3 pb-3">
                <div className="min-w-0">
                  {replaying && (
                    <p className="text-xs font-bold text-white/90 drop-shadow">
                      Replay — tap anywhere to skip
                    </p>
                  )}
                  {hud?.mode === "training" && !replaying && (
                    <div className="rounded-2xl bg-black/55 px-2.5 py-2 backdrop-blur">
                      <p className="text-[11px] font-bold leading-tight text-white/90">
                        Practice park — sparse crowd, no outs. Pick your pitch:
                      </p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <label className="text-[10px] font-black tracking-wider text-[#ffc61a]">
                          PITCH
                          <select
                            aria-label="Training pitch type"
                            value={trainingOpts.pitch}
                            onChange={(ev) => setTrainingOpts((o) => ({ ...o, pitch: ev.target.value as TrainingOptions["pitch"] }))}
                            className="ml-1 min-h-9 rounded-lg bg-white/15 px-1.5 text-[12px] font-black text-white"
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
                              className={`min-h-9 rounded-full px-2 text-[11px] font-black active:scale-95 ${
                                trainingOpts.speed === speed ? "bg-[#ffc61a] text-[#451a03]" : "bg-white/15 text-white"
                              }`}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}
                  {hud?.mode !== "classic" && (
                  <div className="mt-2 flex items-center gap-1" role="group" aria-label="Called shot">
                    <span className="mr-0.5 text-[11px] font-black tracking-wider text-[#ffc61a] drop-shadow">CALL</span>
                    {([[-1, "◀ Left"], [0, "Centre"], [1, "Right ▶"]] as const).map(([dir, label]) => (
                      <button
                        key={dir}
                        type="button"
                        aria-label={`Call your shot to ${label.replace(/[◀▶ ]/g, "").toLowerCase()} field`}
                        aria-pressed={calledShot === dir}
                        onClick={() => callShot(dir)}
                        className={`min-h-9 whitespace-nowrap rounded-full px-2 text-[11px] font-black backdrop-blur active:scale-95 ${
                          calledShot === dir ? "bg-[#ffc61a] text-[#451a03]" : "bg-black/55 text-white"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  )}
                  {hud && (hud.mode === "arcade" || hud.mode === "duel") && (
                    <p className="mt-1 text-[11px] font-black text-white/85 drop-shadow">
                      Cycle +{SCORING.cycleBonus}: {hud.cycleMask & 1 ? "◀✓ " : "◀· "}{hud.cycleMask & 2 ? "●✓ " : "●· "}{hud.cycleMask & 4 ? "▶✓" : "▶·"}
                      {hud.streak >= 2 ? ` · COMBO ×${hud.streak}` : ""}
                    </p>
                  )}
                  {hud?.mode === "classic" && (
                    <p className="mt-1 text-[11px] font-black text-white/85 drop-shadow">
                      Classic: only homers count — anything else is an out.
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  aria-label="Swing the bat"
                  onPointerDown={(ev) => { ev.preventDefault(); swing(); }}
                  className="relative min-h-[76px] shrink-0 whitespace-nowrap rounded-full bg-[#e63946] px-9 text-2xl font-black italic shadow-[0_6px_0_rgba(0,0,0,0.4)] before:absolute before:-inset-x-5 before:-bottom-4 before:-top-14 before:content-[''] active:translate-y-1 active:shadow-none"
                >
                  SWING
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
            const designLabel = selected
              ? selected.brand
                ? `${brandById(selected.brand)?.name ?? "Sponsor"} patch + barrel branding`
                : selected.shape
                  ? `${selected.shape} silhouette${selected.pattern ? ` · ${selected.pattern} design` : ""}`
                  : selected.pattern && selected.pattern !== "solid"
                    ? `${selected.pattern} design`
                    : selected.category === "hairStyle" || selected.category === "glasses" || selected.category === "eyePatch" || selected.category === "helmet"
                      ? "distinct shape"
                      : "classic finish"
              : "";
            return (
            <section aria-label="Customize your slugger" className="px-3 pb-safe">
              <div className="mx-auto flex max-h-[56dvh] max-w-xl flex-col overflow-hidden rounded-3xl bg-[#0b1e3a]/94 p-2.5 pb-2 shadow-2xl backdrop-blur">
                <div className="flex shrink-0 items-center justify-between gap-2">
                  <h2 className="min-w-0 truncate text-sm font-black italic leading-none">
                    YOUR SLUGGER
                    <span className="ml-2 align-middle text-[10px] font-bold not-italic text-white/60">
                      {CATEGORIES.length} cats · {CATALOG.length - 3} designs
                    </span>
                  </h2>
                  <span className="shrink-0 whitespace-nowrap text-[13px] font-black text-[#ffc61a]">
                    ● {profile?.goldBalls.toLocaleString() ?? "…"}
                  </span>
                  <button
                    type="button"
                    aria-label="Close slugger editor and back to main menu"
                    onClick={() => { setPreview(null); setGripUi(false); engine.current.gripCam = false; sfx.setCrowdDensity(0.35); setScreen("menu"); }}
                    className="min-h-8 shrink-0 whitespace-nowrap rounded-full bg-white/15 px-2.5 text-[12px] font-black active:scale-95"
                  >
                    ✕ Close
                  </button>
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto pr-0.5">
                {profile && (
                  <div className="mt-1.5 flex items-center gap-3 text-[11px] font-black">
                    <span className="flex flex-1 items-center gap-1.5">
                      PWR {previewStats ? previewStats.power : profile.power}
                      {previewStats && previewStats.power !== profile.power && (
                        <span className={previewStats.power > profile.power ? "text-[#7dff8a]" : "text-[#ff6b6b]"}>
                          ({previewStats.power > profile.power ? "+" : ""}{previewStats.power - profile.power})
                        </span>
                      )}
                      <span className="h-2 flex-1 rounded bg-white/15">
                        <span className="block h-2 rounded bg-[#e63946]" style={{ width: `${clamp((previewStats?.power ?? profile.power) * 3.4, 0, 100)}%` }} />
                      </span>
                    </span>
                    <span className="flex flex-1 items-center gap-1.5">
                      CON {previewStats ? previewStats.contact : profile.contact}
                      {previewStats && previewStats.contact !== profile.contact && (
                        <span className={previewStats.contact > profile.contact ? "text-[#7dff8a]" : "text-[#ff6b6b]"}>
                          ({previewStats.contact > profile.contact ? "+" : ""}{previewStats.contact - profile.contact})
                        </span>
                      )}
                      <span className="h-2 flex-1 rounded bg-white/15">
                        <span className="block h-2 rounded bg-[#2e9e4f]" style={{ width: `${clamp((previewStats?.contact ?? profile.contact) * 3.4, 0, 100)}%` }} />
                      </span>
                    </span>
                  </div>
                )}
                {profile && activeSets(preview ? { ...profile.slugger, [preview.category]: preview.id } : profile.slugger).length > 0 && (
                  <div className="mt-1.5 flex gap-1.5 overflow-x-auto pb-0.5" aria-label="Gear set progress">
                    {activeSets(preview ? { ...profile.slugger, [preview.category]: preview.id } : profile.slugger).map(({ set, pieces, active, full }) => (
                      <div
                        key={set.id}
                        className={`shrink-0 rounded-lg px-2 py-1 text-[10px] font-black leading-tight ${
                          active ? "bg-[#ffc61a] text-[#451a03]" : "bg-white/10 text-white"
                        }`}
                      >
                        {set.icon} {set.name} {pieces}/{set.items.length}
                        {full ? " FULL" : active ? " ACTIVE" : ` · ${set.need - pieces} to go`}
                        <span className="font-bold opacity-80"> · {set.effect}</span>
                      </div>
                    ))}
                  </div>
                )}
                <div className="mt-1.5 flex gap-1.5 overflow-x-auto pb-1" role="tablist" aria-label="Customization categories">
                  {CATEGORIES.map((c) => {
                    const count = CATALOG.filter((i) => i.category === c.id).length;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        role="tab"
                        aria-selected={category === c.id}
                        aria-label={`Show ${c.label} options, ${count} designs`}
                        onClick={() => { setCategory(c.id); setPreview(null); }}
                        className={`min-h-8 shrink-0 whitespace-nowrap rounded-full px-2.5 text-[12px] font-black ${
                          category === c.id ? "bg-[#ffc61a] text-[#451a03]" : "bg-white/12 text-white"
                        }`}
                      >
                        {c.label} <span className="text-[10px] opacity-70">{count}</span>
                      </button>
                    );
                  })}
                </div>
                <div className="mt-1 grid grid-cols-3 gap-1.5 pr-0.5" aria-label={`${category} designs, tap to preview`}>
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
                        className={`rounded-xl border-2 p-1.5 text-left active:scale-[0.98] ${
                          isPreview
                            ? "border-[#7dd3fc] bg-[#7dd3fc]/20"
                            : equipped
                              ? "border-[#ffc61a] bg-[#ffc61a]/18"
                              : "border-white/15 bg-white/8"
                        }`}
                      >
                        <span aria-hidden className="relative block h-7 overflow-hidden rounded-lg border border-black/30" style={swatchStyle(item)}>
                          {item.text && (
                            <span className="absolute inset-0 flex items-center justify-center text-[11px] font-black text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)]">
                              {item.text}
                            </span>
                          )}
                          {item.shape && (
                            <span className="absolute bottom-0 right-0 rounded-tl bg-black/65 px-1 text-[8px] font-black uppercase text-[#7dd3fc]">
                              {item.shape}
                            </span>
                          )}
                        </span>
                        <span className="mt-1 block truncate text-[11px] font-black leading-tight">{item.name}</span>
                        <span className="block truncate text-[10px] font-bold leading-tight text-white/75">
                          {equipped ? "Equipped ✓" : owned ? "Owned" : `● ${item.price.toLocaleString()}`}
                          {(item.power !== 0 || item.contact !== 0) &&
                            ` · ${item.power ? `P${item.power > 0 ? "+" : ""}${item.power} ` : ""}${item.contact ? `C${item.contact > 0 ? "+" : ""}${item.contact}` : ""}`}
                          {setOfItem(item.id) ? ` · ${setOfItem(item.id)?.icon}` : ""}
                        </span>
                      </button>
                    );
                  })}
                </div>
                {/* Preview footer: tap = preview on the slugger.
                    Buying / equipping is a separate, explicit tap. */}
                {selected && (
                  <div className="mt-1.5 flex items-center gap-2 rounded-2xl bg-white/10 px-2.5 py-2" aria-live="polite">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] font-black leading-tight">
                        {preview && !selEquipped ? "👀 Previewing: " : ""}{selected.name}
                      </p>
                      <p className="truncate text-[11px] font-bold leading-tight text-white/75">
                        {designLabel}
                        {(dPower !== 0 || dContact !== 0) && !selEquipped &&
                          ` · ${dPower > 0 ? "+" : ""}${dPower} PWR ${dContact > 0 ? "+" : ""}${dContact} CON vs equipped`}
                        {preview && ["hairStyle", "hairColor", "face", "facialHair", "glasses", "eyePatch"].includes(selected.category) &&
                          " · hat hidden for preview"}
                      </p>
                    </div>
                    {preview && !selEquipped && (
                      <button
                        type="button"
                        aria-label="Clear preview"
                        onClick={() => setPreview(null)}
                        className="min-h-9 shrink-0 whitespace-nowrap rounded-xl bg-white/15 px-2.5 text-[12px] font-black active:scale-95"
                      >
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
                      className={`min-h-9 shrink-0 whitespace-nowrap rounded-xl px-3 text-[12px] font-black active:scale-[0.98] ${
                        selEquipped
                          ? "bg-white/15 text-white/70"
                          : !selOwned && !selAfford
                            ? "bg-white/15 text-white/50"
                            : "bg-[#ffc61a] text-[#451a03]"
                      }`}
                    >
                      {selEquipped
                        ? "Equipped ✓"
                        : selOwned
                          ? "Equip"
                          : selAfford
                            ? `Buy ● ${selected.price.toLocaleString()}`
                            : `Need ● ${selected.price.toLocaleString()}`}
                    </button>
                  </div>
                )}
                </div>
                {/* Sticky action bar: always pinned to the panel
                    bottom — Done can never scroll or slide off. */}
                <div className="sticky bottom-0 shrink-0 border-t border-white/12 bg-[#0b1e3a] pt-1.5">
                  <div className="flex items-center gap-1" role="group" aria-label="Slugger view controls: rotate, zoom, pan">
                    <button type="button" aria-label="Rotate slugger left"
                      onClick={() => { engine.current.customizeOrbit = wrapOrbit(engine.current.customizeOrbit - 0.45); }}
                      className="min-h-8 shrink-0 whitespace-nowrap rounded-lg bg-white/12 px-2 text-[12px] font-black active:scale-95">⟲</button>
                    <button type="button" aria-label="Rotate slugger right"
                      onClick={() => { engine.current.customizeOrbit = wrapOrbit(engine.current.customizeOrbit + 0.45); }}
                      className="min-h-8 shrink-0 whitespace-nowrap rounded-lg bg-white/12 px-2 text-[12px] font-black active:scale-95">⟳</button>
                    <button type="button" aria-label="Zoom out"
                      onClick={() => { engine.current.customizeZoom = clamp(engine.current.customizeZoom * 0.8, 0.5, 3); }}
                      className="min-h-8 shrink-0 whitespace-nowrap rounded-lg bg-white/12 px-2 text-[12px] font-black active:scale-95">−</button>
                    <button type="button" aria-label="Zoom in"
                      onClick={() => { engine.current.customizeZoom = clamp(engine.current.customizeZoom * 1.25, 0.5, 3); }}
                      className="min-h-8 shrink-0 whitespace-nowrap rounded-lg bg-white/12 px-2 text-[12px] font-black active:scale-95">＋</button>
                    <button type="button" aria-label="Pan view up"
                      onClick={() => { engine.current.customizePanY = clamp(engine.current.customizePanY + 0.18, -1.1, 1.1); }}
                      className="min-h-8 shrink-0 whitespace-nowrap rounded-lg bg-white/12 px-2 text-[12px] font-black active:scale-95">↑</button>
                    <button type="button" aria-label="Pan view down"
                      onClick={() => { engine.current.customizePanY = clamp(engine.current.customizePanY - 0.18, -1.1, 1.1); }}
                      className="min-h-8 shrink-0 whitespace-nowrap rounded-lg bg-white/12 px-2 text-[12px] font-black active:scale-95">↓</button>
                    <button type="button" aria-label="Full body view, head to feet"
                      onClick={() => { setGripUi(false); engine.current.gripCam = false; engine.current.customizeOrbit = 0; engine.current.customizePolar = 0; engine.current.customizeZoom = 1; engine.current.customizePanX = 0; engine.current.customizePanY = 0; }}
                      className="min-h-8 shrink-0 whitespace-nowrap rounded-lg bg-white/12 px-2 text-[11px] font-black active:scale-95">Full</button>
                    <button type="button" aria-label="Face and hat close-up view"
                      onClick={() => { setGripUi(false); engine.current.gripCam = false; engine.current.customizeOrbit = 0; engine.current.customizePolar = 0; engine.current.customizeZoom = 2.6; engine.current.customizePanX = 0; engine.current.customizePanY = 0; }}
                      className="min-h-8 shrink-0 whitespace-nowrap rounded-lg bg-white/12 px-2 text-[11px] font-black active:scale-95">Face</button>
                    <button type="button"
                      aria-label={gripUi ? "Hide grip close-up" : "Show grip close-up of hands on the bat"}
                      aria-pressed={gripUi}
                      onClick={() => { const on = !gripUi; setGripUi(on); engine.current.gripCam = on; }}
                      className={`min-h-8 shrink-0 whitespace-nowrap rounded-lg px-2 text-[11px] font-black active:scale-95 ${gripUi ? "bg-[#ffc61a] text-[#451a03]" : "bg-white/12"}`}>🧤 Grip</button>
                  </div>
                  <div className="mt-1.5 flex items-center gap-1.5">
                    <button type="button" aria-label="Test swing with previewed gear"
                      onClick={() => { sfx.ensureAudio(); sfx.swingWhoosh(); engine.current.customizeSwingT = 0; }}
                      className="min-h-10 min-w-0 flex-1 whitespace-nowrap rounded-xl bg-[#e63946] px-2 text-[12px] font-black italic active:scale-[0.98]">⚾ Test swing</button>
                    <button type="button" aria-label="Done, back to main menu"
                      onClick={() => { setPreview(null); setGripUi(false); engine.current.gripCam = false; sfx.setCrowdDensity(0.35); setScreen("menu"); }}
                      className="min-h-10 min-w-0 flex-1 whitespace-nowrap rounded-xl bg-[#ffc61a] px-2 text-[12px] font-black text-[#451a03] active:scale-[0.98]">✓ Done</button>
                  </div>
                  <p className="mt-1 truncate text-center text-[10px] font-semibold leading-tight text-white/55">
                    Tap to preview · drag to orbit 360° · pinch zoom · 2-finger pan
                  </p>
                </div>
              </div>
            </section>
            );
          })()}

          {screen === "stats" && (
            <section aria-label="Your stats" className="px-3 pb-safe">
              <div className="mx-auto flex max-h-[68dvh] max-w-xl flex-col overflow-hidden rounded-3xl bg-[#0b1e3a]/94 p-3 pb-2 shadow-2xl backdrop-blur">
                <div className="flex shrink-0 items-center justify-between gap-2">
                  <h2 className="text-base font-black italic leading-none">SLUGGER STATS</h2>
                  <button type="button" aria-label="Close stats and back to main menu"
                    onClick={() => setScreen("menu")}
                    className="min-h-8 shrink-0 whitespace-nowrap rounded-full bg-white/15 px-2.5 text-[12px] font-black active:scale-95">✕ Close</button>
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto pr-0.5">
                {profile && stats ? (
                  <>
                    <p className="mt-1 text-sm font-bold text-white/80">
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
                        ["Duel W–L", `${stats.duelWins}–${stats.duelLosses}`],
                        ["Swings", stats.swings],
                        ["Hits", stats.hits],
                        ["Gold earned", stats.goldEarned.toLocaleString()],
                      ].map(([label, value]) => (
                        <div key={label} className="rounded-2xl bg-white/8 px-2 py-3">
                          <dt className="text-[11px] font-bold tracking-widest text-white/65">{String(label).toUpperCase()}</dt>
                          <dd className="text-2xl font-black tabular-nums">{value}</dd>
                        </div>
                      ))}
                    </dl>
                    <h3 className="mt-4 text-sm font-black italic">ACHIEVEMENTS</h3>
                    <ul className="mt-1.5 grid grid-cols-2 gap-1.5 text-left">
                      {([
                        ["First homer", stats.homeRuns >= 1, `${Math.min(stats.homeRuns, 1)}/1 HR`],
                        ["10 homers", stats.homeRuns >= 10, `${Math.min(stats.homeRuns, 10)}/10 HR`],
                        ["50 homers", stats.homeRuns >= 50, `${Math.min(stats.homeRuns, 50)}/50 HR`],
                        ["400 ft club", stats.longestFt >= 400, stats.longestFt ? `${stats.longestFt} ft best` : "no drive yet"],
                        ["Monster 500 ft", stats.longestFt >= 500, stats.longestFt ? `${stats.longestFt} ft best` : "no drive yet"],
                        ["Arcade 3,000", stats.bestArcade >= 3000, `${stats.bestArcade.toLocaleString()} best`],
                        ["Classic 10 HR", stats.bestClassic >= 10, `${stats.bestClassic} best`],
                        ["Duel winner", stats.duelWins >= 1, `${stats.duelWins} wins`],
                        ["Gold hoard 5,000", stats.goldEarned >= 5000, `${stats.goldEarned.toLocaleString()} earned`],
                        ["Century of swings", stats.swings >= 100, `${Math.min(stats.swings, 100)}/100 swings`],
                      ] as [string, boolean, string][]).map(([label, done, progress]) => (
                        <li key={label} className={`rounded-xl px-2.5 py-2 ${done ? "bg-[#ffc61a] text-[#451a03]" : "bg-white/8 text-white/75"}`}>
                          <span className="block text-[12px] font-black leading-tight">{done ? "🏆 " : "🔒 "}{label}</span>
                          <span className="block text-[10px] font-bold leading-tight opacity-80">{progress}</span>
                        </li>
                      ))}
                    </ul>
                    {stats.games === 0 && (
                      <p className="mt-3 text-center text-sm font-semibold text-white/75">
                        No games banked yet — Arcade is the fastest way to fill this page.
                      </p>
                    )}
                  </>
                ) : (
                  <p className="mt-2 text-sm font-semibold text-white/75">Loading…</p>
                )}
                </div>
                {/* Sticky footer: Back always pinned to the bottom. */}
                <div className="sticky bottom-0 shrink-0 border-t border-white/12 bg-[#0b1e3a] pt-2">
                  <button type="button" aria-label="Back to main menu"
                    onClick={() => setScreen("menu")}
                    className="min-h-10 w-full whitespace-nowrap rounded-xl bg-[#ffc61a] px-3 text-[13px] font-black text-[#451a03] active:scale-[0.99]">← Back</button>
                </div>
              </div>
            </section>
          )}

          {screen === "result" && hud && (
            <section aria-label="Game result" className="px-3 pb-safe">
              <div className="mx-auto max-w-xl rounded-3xl bg-[#0b1e3a]/92 p-4 text-center shadow-2xl backdrop-blur">
                <h2 className="text-3xl font-black italic">
                  {hud.mode === "duel"
                    ? hud.won ? "🏆 DUEL WON!" : "CPU TAKES IT"
                    : hud.mode === "training"
                      ? "TRAINING DONE"
                      : "GAME OVER"}
                </h2>
                <p className="mt-1 text-lg font-black tabular-nums">
                  {hud.mode === "classic"
                    ? `${hud.score} home runs`
                    : hud.mode === "duel"
                      ? `You ${hud.score} — ${hud.cpuScore} CPU`
                      : `${hud.score.toLocaleString()} points`}
                  {hud.longestFt > 0 && ` · longest ${hud.longestFt} ft`}
                </p>
                <p className="mt-1 text-sm font-bold text-white/80">
                  {hud.homeRuns} HR · {hud.hits}/{hud.swings} swings connected
                </p>
                {award ? (
                  <p className="mt-2 text-base font-black text-[#ffc61a]">
                    +{award.gold} Gold Balls{award.rank ? ` · +${award.rank} rank pts` : ""}
                  </p>
                ) : (
                  <p className="mt-2 text-sm font-semibold text-white/70">Banking your earnings…</p>
                )}
                <div className="mt-3 grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    aria-label={`Play ${MODE_INFO[hud.mode].name} again`}
                    onClick={() => startMode(hud.mode)}
                    className="min-h-10 whitespace-nowrap rounded-xl bg-[#e63946] px-2 py-2 text-[13px] font-black active:scale-[0.98]"
                  >
                    Play again
                  </button>
                  <button
                    type="button"
                    aria-label="Back to main menu"
                    onClick={() => setScreen("menu")}
                    className="min-h-10 whitespace-nowrap rounded-xl bg-[#ffc61a] px-2 py-2 text-[13px] font-black text-[#451a03] active:scale-[0.98]"
                  >
                    Main menu
                  </button>
                </div>
                <button
                  type="button"
                  aria-label="Customize your slugger with your Gold Balls"
                  onClick={() => { engine.current.customizeOrbit = 0; engine.current.customizePolar = 0; engine.current.customizeZoom = 1; engine.current.customizePanX = 0; engine.current.customizePanY = 0; setScreen("customize"); }}
                  className="mt-2 min-h-9 w-full whitespace-nowrap rounded-xl bg-white/12 px-2 text-[12px] font-black active:scale-[0.99]"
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
