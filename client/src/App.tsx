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
  CATALOG, CATEGORIES, DEFAULT_SLUGGER, activeSets, elementFor, findItem, setOfItem,
  type Category,
} from "../../server/src/catalog";
import { FIELD, FEEL, SCORING, SWING, type ModeId } from "./game/tuning";
import { nextPitch, pitchPosition, type Pitch } from "./game/pitches";
import {
  isHomer, launchFlight, pitchSpeedMph, resolveSwing, stepFlight,
  type FlightState, type SwingResult,
} from "./game/physics";
import { MODE_INFO, applySwing, cpuAtBat, newModeState, setCalledShot, type Bonus, type ModeState } from "./game/modes";
import { Renderer, type Look, type Particle, type SceneState } from "./game/renderer";
import { STADIUMS, stadiumById } from "./game/stadiums";
import { BRANDS, brandById } from "./game/brands";
import * as sfx from "./game/audio";

type Profile = ApiResponse<typeof api, "getProfile">;
type Screen = "menu" | "customize" | "stats" | "game" | "result";
type Phase = "idle" | "windup" | "pitch" | "flight" | "replay" | "between";

interface Banner { title: string; sub: string; tone: "gold" | "red" | "white" }
interface Award { gold: number; rank: number }

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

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
  const [fx, setFx] = useState<{ id: number; kind: "flash" | "perfect" | "hr" } | null>(null);
  const [replayDist, setReplayDist] = useState(0);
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
  const stadium = stadiumById(profile?.slugger.stadium);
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
    customizeZoom: 1,
    pendingBonuses: [] as Bonus[],
    replayFinalePlayed: false,
    tiltBase: null as { gamma: number; beta: number } | null,
  });

  const invalidate = useCallback(
    () => queryClient.invalidateQueries({ queryKey: ["profile"] }),
    [queryClient],
  );

  const buy = useMutation({
    mutationFn: (itemId: string) => api.buyItem({ itemId }),
    onSuccess: () => { sfx.coinChime(); setNotice(""); },
    onError: (e) => setNotice(e instanceof Error ? e.message : "Couldn't buy that."),
    onSettled: invalidate,
  });
  const equip = useMutation({
    mutationFn: (itemId: string) => api.equipItem({ itemId }),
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
    const difficulty = e.mode === "duel" ? 1.06 : e.mode === "arcade" ? 1 + e.state.outs * 0.012 : 1;
    e.pitch = nextPitch(e.mode, e.state.outs, e.state.streak, difficulty);
    e.phase = "windup";
    e.phaseT = 0;
    e.windupT = 0;
    e.pitcherT = 0;
    e.swingT = -1;
    e.pending = null;
    e.flight = null;
    e.trail = [];
    e.replayDone = false;
    e.replayShot = -1;
    e.replayLaunched = false;
    setPitchLabel("");
    setBanner(null);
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
    e.state = applySwing(e.state, result);
    e.lastResult = result;
    if (e.mode === "duel") e.state = cpuAtBat(e.state);

    if (result && result.kind !== "whiff") {
      e.flight = launchFlight(result);
      e.trail = [];
      e.phase = "flight";
      e.phaseT = 0;
      const homer = isHomer(result.kind);
      const perfect = Math.abs(result.timingMs) <= 25 && result.quality >= 0.85;
      e.perfectTiming = perfect && homer;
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
      e.pendingBonuses = e.state.lastBonuses;
      setFx({ id: Date.now(), kind: perfect && homer ? "perfect" : homer ? "hr" : "flash" });
      if (result.distanceFt > 330 && !homer) sfx.crowdGasp();
      if (homer && e.state.streak >= 2) sfx.crowdRhythm(e.state.streak);
      setBanner({
        title: perfect && homer ? "PERFECT!" : result.label,
        sub: `${result.distanceFt} ft · ${Math.round(result.exitMph)} mph · ${grade} (${result.timingMs > 0 ? "+" : ""}${result.timingMs} ms)${e.state.lastPoints ? ` · +${e.state.lastPoints}` : ""}${combo ? `\n${combo}` : ""}${e.state.lastNote ? `\n${e.state.lastNote}` : ""}${outReason ? `\n${outReason}` : ""}`,
        tone: homer ? "gold" : result.kind === "foul" ? "red" : "white",
      });
      // Crowd reacts to what actually happened: roar for a homer
      // (bigger with the combo), rising cheer for a deep drive or a
      // wall/board/pole hit, groan for a foul.
      sfx.crowdHush(false);
      if (homer) {
        sfx.crowdCheer(clamp(0.75 + e.state.streak * 0.12, 0, 1));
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
      e.phase = "between";
      e.phaseT = -0.16; // brief banner beat, then the next pitch
    }
    if (result?.kind === "foul") showPopups(e.state.lastBonuses);
    syncHud();
  }, [burst, showPopups, syncHud]);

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
    const e = engine.current;
    e.mode = mode;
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
          e.pitcherT += rawDt;
          if (e.pitcherT > 1.7) e.pitcherT = -1;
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
              e.windupT = clamp(e.phaseT / 0.62, 0, 1);
              if (e.phaseT >= 0.62) {
                e.phase = "pitch";
                e.phaseT = 0;
                e.windupT = -1;
                e.pitchStartAt = now;
                if (e.pitch) setPitchLabel(`${pitchSpeedMph(e.pitch)} mph`);
              }
              break;
            case "pitch": {
              const pending = e.pending;
              if (pending && e.swingT >= 0.11 && (pending.kind !== "whiff" || e.swingT >= 0.32 || (e.pitch !== null && e.phaseT >= e.pitch.flightTime * 0.98))) {
                e.pending = null;
                if (pending.kind !== "whiff") {
                  sfx.batCrack(Math.max(0.12, pending.quality));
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
                e.replayT += rawDt;
                // Slow-mo swing through contact and into the wrap.
                e.swingT = Math.min(0.6, e.replayT * 0.22);
                if (!e.replayLaunched && e.replayT >= 0.5 && e.lastResult) {
                  e.replayLaunched = true;
                  e.flight = launchFlight(e.lastResult);
                  e.trail = [];
                  sfx.batCrack(1);
                  sfx.crowdGasp();
                  e.shake = Math.max(e.shake, 4);
                  setFx({ id: Date.now(), kind: "perfect" });
                }
                const z = e.flight?.z ?? 0;
                const nextShot =
                  e.replayT < 1.05 ? 0 : z < 58 ? 1 : z < 92 ? 2 : 3;
                if (nextShot !== e.replayShot) {
                  e.replayShot = nextShot;
                  e.replayShotAt = e.replayT;
                  if (nextShot === 1) sfx.swingWhoosh();
                  if (nextShot === 3 && !e.replayFinalePlayed) {
                    e.replayFinalePlayed = true;
                    sfx.crowdCheer(1);
                    sfx.organSting();
                  }
                }
                // Speed ramps: slow-mo orbit at contact, whip-fast
                // through the pan, slow again as it clears the wall.
                stepScale = e.replayShot === 0 ? FEEL.slowMoFactor
                  : e.replayShot === 1 ? 1.95
                  : e.replayShot === 2 ? 1.5
                  : z > 104 ? 0.42 : 1.05;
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
                  // Ball dies in the seats: roar + slow confetti rain.
                  sfx.crowdCheer(0.85);
                  burst(e.flight.x, e.flight.y + 3, e.flight.z,
                    ["#ffc61a", "#e63946", "#60a5fa", "#a3e635", "#f8fafc"], 55, 8, 1.6);
                }
              }
              if (e.phase === "flight") {
                const done = !e.flight || e.flight.landed || e.phaseT > 4.2;
                if (done) {
                  const r = e.lastResult;
                  const s = e.state;
                  if (e.pendingBonuses.length > 0) { showPopups(e.pendingBonuses); e.pendingBonuses = []; }
                  const wantsReplay = r !== null && isHomer(r.kind) && !e.replayDone &&
                    (e.perfectTiming || r.hitsJumbotron || r.hitsFoulPole || r.kind === "monster" ||
                      r.distanceFt >= SWING.replayMinFt || (s?.streak ?? 0) >= SWING.replayStreak);
                  if (wantsReplay && r) {
                    e.replayDone = true;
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
                      title: e.perfectTiming ? "PERFECT TIMING" : "REPLAY",
                      sub: `${r.distanceFt} ft · ${r.timingMs > 0 ? "+" : ""}${r.timingMs} ms — tap to skip`,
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
                  e.replayT > 4.8;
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
        const look = lookFromSlugger(p?.slugger ?? DEFAULT_SLUGGER);
        const inGame = screenRef.current === "game" || screenRef.current === "result";
        let pitchBall: SceneState["pitchBall"] = null;
        if (inGame && e.phase === "pitch" && e.pitch) {
          const t = clamp(e.phaseT / e.pitch.flightTime, 0, 1.14);
          const pos = pitchPosition(e.pitch, Math.min(t, 1));
          pitchBall = { x: pos.x, y: pos.y, z: FIELD.moundZ * (1 - t) + 0.4 * t };
        } else if (inGame && e.phase === "windup" && e.pitch) {
          pitchBall = { x: e.pitch.releaseX, y: 0.78, z: FIELD.moundZ - 0.4 };
        }
        const s = e.state;
        const scene: SceneState = {
          look,
          camera: screenRef.current === "customize"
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
          swingT: e.swingT,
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
          replayT: e.replayT,
          customizeOrbit: e.customizeOrbit,
          customizeZoom: e.customizeZoom,
          batterHand: (p?.slugger.handedness === "hand-left" ? "L" : "R") as "R" | "L",
          combo: s?.streak ?? 0,
          element: elementFor(p?.slugger ?? DEFAULT_SLUGGER),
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
      swingTimed: (ms = 0, dy = 0) => {
        const e = engine.current;
        if (!e.pitch) return;
        e.aimX = e.pitch.targetX;
        e.aimY = e.pitch.targetY + dy;
        swing(e.pitchStartAt + (e.pitch.flightTime - 0.07 + ms / 1000) * 1000);
      },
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
            if (screen === "customize" && pointer.current?.customize) {
              engine.current.customizeOrbit = clamp(
                engine.current.customizeOrbit + (ev.clientX - pointer.current.x) * 0.008,
                -2.4, 2.4);
              pointer.current.x = ev.clientX;
              pointer.current.y = ev.clientY;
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
                engine.current.customizeZoom * (ev.deltaY < 0 ? 1.09 : 0.92), 0.65, 1.9);
            }
          }}
          onPointerDown={(ev) => {
            sfx.ensureAudio();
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
            const p = pointer.current;
            pointer.current = null;
            if (screen !== "game" || !p || ev.pointerType === "mouse") return;
            const quickTap = performance.now() - p.downAt < 320 &&
              Math.hypot(ev.clientX - p.sx, ev.clientY - p.sy) < 18;
            if (quickTap) swing(p.downAt);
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

        {screen === "game" && hud && hud.swings === 0 && !replaying && (
          <div className="pointer-events-none relative z-10 mt-1.5 flex justify-center px-3">
            <p className="rounded-full bg-black/65 px-3 py-1 text-center text-[11px] font-black text-[#ffe9a8] backdrop-blur">
              {MODE_INFO[hud.mode].hint}
            </p>
          </div>
        )}

        {/* Result banner: small and off-centre (top-left under the HUD)
            so it never blocks the ball's flight path. */}
        {banner && screen === "game" && (
          <div className="pointer-events-none absolute left-3 top-[15%] z-10 max-w-[52%] text-left">
            <div
              className={`text-[22px] font-black italic leading-none tracking-tight drop-shadow-[0_3px_0_rgba(0,0,0,0.6)] sm:text-3xl ${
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
              fx.kind === "perfect" ? "fx-perfect" : fx.kind === "hr" ? "fx-hr" : "fx-flash bg-white"
            }`}
            onAnimationEnd={() => setFx(null)}
          />
        )}
        {fx?.kind === "hr" && screen === "game" && (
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
            <div className="pointer-events-none absolute left-3 top-[8.5%] z-20 flex items-center gap-2">
              <span className="rounded bg-[#e63946] px-2 py-0.5 text-[11px] font-black italic tracking-widest text-white">
                ▶ REPLAY
              </span>
              <span className="rounded bg-black/60 px-2 py-0.5 text-sm font-black tabular-nums text-[#ffc61a] backdrop-blur">
                {replayDist} ft
              </span>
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

          {screen === "menu" && (
            <section aria-label="Main menu" className="px-3 pb-safe">
              <div className="mx-auto max-w-xl pb-3">
                <div className="mb-2" role="group" aria-label="Choose stadium">
                  <div className="grid grid-cols-3 gap-2">
                    {STADIUMS.map((park) => {
                      const price = findItem(park.id)?.price ?? 0;
                      const owned = price === 0 || (profile?.unlocks.includes(park.id) ?? false);
                      const selected = stadium.id === park.id;
                      return (
                        <button
                          key={park.id}
                          type="button"
                          disabled={buy.isPending || equip.isPending}
                          aria-label={
                            selected
                              ? `${park.name}, selected stadium`
                              : owned
                                ? `Play at ${park.name}`
                                : `Unlock ${park.name} for ${price} Gold Balls`
                          }
                          aria-pressed={selected}
                          onClick={() => {
                            sfx.ensureAudio();
                            if (selected) return;
                            if (owned) equip.mutate(park.id);
                            else buy.mutate(park.id);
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
                            {selected
                              ? "Selected ✓"
                              : owned
                                ? "Tap to play here"
                                : `● ${price.toLocaleString()} to unlock`}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <p className="mt-1 text-center text-[11px] font-bold text-white/85 drop-shadow">
                    {stadium.blurb} · poles {Math.round(stadium.wallPoleM * 3.281)} ft
                  </p>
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
                <div className="mt-2 grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    aria-label="Customize your slugger"
                    onClick={() => { sfx.ensureAudio(); engine.current.customizeOrbit = 0; engine.current.customizeZoom = 1; setScreen("customize"); }}
                    className="min-h-10 rounded-2xl bg-black/60 text-sm font-black backdrop-blur active:scale-[0.98]"
                  >
                    👕 Slugger
                  </button>
                  <button
                    type="button"
                    aria-label="View your stats"
                    onClick={() => setScreen("stats")}
                    className="min-h-10 rounded-2xl bg-black/60 text-sm font-black backdrop-blur active:scale-[0.98]"
                  >
                    📊 Stats
                  </button>
                  <button
                    type="button"
                    aria-label={tiltOn ? "Turn tilt aiming off" : "Turn tilt aiming on"}
                    onClick={enableTilt}
                    className={`min-h-10 rounded-2xl text-sm font-black backdrop-blur active:scale-[0.98] ${tiltOn ? "bg-[#2e9e4f]" : "bg-black/60"}`}
                  >
                    📱 Tilt {tiltOn ? "on" : "aim"}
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
                  {(replaying || hud?.mode === "training") && (
                    <p className="text-xs font-bold text-white/90 drop-shadow">
                      {replaying
                        ? "Replay — tap anywhere to skip"
                        : "Oval on the ball, tap as it crosses. Early drives right, perfect goes centre, late pushes left."}
                    </p>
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
                  className="min-h-14 shrink-0 whitespace-nowrap rounded-full bg-[#e63946] px-6 text-xl font-black italic shadow-[0_5px_0_rgba(0,0,0,0.4)] active:translate-y-1 active:shadow-none"
                >
                  SWING
                </button>
              </div>
            </section>
          )}

          {screen === "customize" && (
            <section aria-label="Customize your slugger" className="px-3 pb-safe">
              <div className="mx-auto max-w-xl rounded-3xl bg-[#0b1e3a]/92 p-2.5 shadow-2xl backdrop-blur">
                <div className="flex items-center justify-between">
                  <h2 className="text-lg font-black italic">YOUR SLUGGER</h2>
                  <span className="text-sm font-black text-[#ffc61a]">
                    ● {profile?.goldBalls.toLocaleString() ?? "…"}
                  </span>
                </div>
                {/* Fictional stadium sponsors, same brands as the boards */}
                <div className="mt-2 flex gap-1.5" aria-label="Stadium sponsors">
                  {[0, 1, 2].map((i) => {
                    const brand = BRANDS[(i + category.length) % BRANDS.length] as (typeof BRANDS)[number];
                    return (
                      <div
                        key={brand.id}
                        className="min-w-0 flex-1 rounded-lg px-2 py-1"
                        style={{ background: brand.bg, color: brand.fg }}
                      >
                        <span className="block truncate text-[10px] font-black leading-tight">
                          {brand.name} <span className="font-bold opacity-60">AD</span>
                        </span>
                        <span className="block truncate text-[9px] font-semibold leading-tight opacity-85">
                          {brand.tagline}
                        </span>
                      </div>
                    );
                  })}
                </div>
                <p className="mt-1.5 text-center text-[11px] font-bold text-white/60">
                  Drag to rotate your slugger · scroll to zoom · sign a sponsor to wear its patch
                </p>
                {profile && (
                  <div className="mt-2 grid grid-cols-2 gap-3 text-xs font-bold">
                    <div>
                      POWER {profile.power}
                      <div className="mt-1 h-2.5 rounded bg-white/15">
                        <div className="h-2.5 rounded bg-[#e63946]" style={{ width: `${clamp(profile.power * 3.4, 0, 100)}%` }} />
                      </div>
                    </div>
                    <div>
                      CONTACT {profile.contact}
                      <div className="mt-1 h-2.5 rounded bg-white/15">
                        <div className="h-2.5 rounded bg-[#2e9e4f]" style={{ width: `${clamp(profile.contact * 3.4, 0, 100)}%` }} />
                      </div>
                    </div>
                  </div>
                )}
                {profile && activeSets(profile.slugger).length > 0 && (
                  <div className="mt-2 flex gap-1.5 overflow-x-auto pb-0.5" aria-label="Gear set progress">
                    {activeSets(profile.slugger).map(({ set, pieces, active, full }) => (
                      <div
                        key={set.id}
                        className={`min-w-[132px] shrink-0 rounded-xl px-2 py-1.5 ${
                          active ? "bg-[#ffc61a] text-[#451a03]" : "bg-white/10 text-white"
                        }`}
                      >
                        <span className="block text-[11px] font-black leading-tight">
                          {set.icon} {set.name} {pieces}/{set.items.length}
                          {full ? " · FULL +2/+2" : active ? " · ACTIVE" : ` · ${set.need - pieces} to activate`}
                        </span>
                        <span className="mt-0.5 block text-[10px] font-bold leading-tight opacity-85">
                          +{set.power} PWR +{set.contact} CON · {set.effect}
                        </span>
                        <span className="mt-1 block h-1.5 rounded bg-black/25">
                          <span
                            className={`block h-1.5 rounded ${active ? "bg-[#451a03]" : "bg-[#ffc61a]"}`}
                            style={{ width: `${Math.round((pieces / set.items.length) * 100)}%` }}
                          />
                        </span>
                      </div>
                    ))}
                  </div>
                )}
                <div className="mt-2 flex gap-1.5 overflow-x-auto pb-1" role="tablist" aria-label="Customization categories">
                  {CATEGORIES.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      role="tab"
                      aria-selected={category === c.id}
                      aria-label={`Show ${c.label} options`}
                      onClick={() => setCategory(c.id)}
                      className={`min-h-10 shrink-0 rounded-full px-3 text-sm font-black ${
                        category === c.id ? "bg-[#ffc61a] text-[#451a03]" : "bg-white/12 text-white"
                      }`}
                    >
                      {c.label}
                    </button>
                  ))}
                </div>
                <div className="mt-2 grid max-h-[17vh] grid-cols-2 gap-2 overflow-y-auto pr-1 sm:grid-cols-3">
                  {categoryItems.map((item) => {
                    const owned = item.price === 0 || (profile?.unlocks.includes(item.id) ?? false);
                    const equipped = profile?.slugger[item.category] === item.id;
                    const afford = (profile?.goldBalls ?? 0) >= item.price;
                    const equippedItem = findItem(profile?.slugger[item.category] ?? "");
                    const dPower = item.power - (equippedItem?.power ?? 0);
                    const dContact = item.contact - (equippedItem?.contact ?? 0);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        disabled={buy.isPending || equip.isPending}
                        aria-label={
                          equipped
                            ? `${item.name}, equipped`
                            : owned
                              ? `Equip ${item.name}`
                              : `Buy ${item.name} for ${item.price} Gold Balls`
                        }
                        onClick={() => {
                          sfx.ensureAudio();
                          if (equipped) return;
                          if (owned) equip.mutate(item.id);
                          else buy.mutate(item.id);
                        }}
                        className={`rounded-2xl border-2 p-2.5 text-left active:scale-[0.98] ${
                          equipped ? "border-[#ffc61a] bg-[#ffc61a]/18" : "border-white/15 bg-white/8"
                        } ${!owned && !afford ? "opacity-55" : ""}`}
                      >
                        <span
                          aria-hidden
                          className="block h-9 rounded-xl border border-black/30"
                          style={swatchStyle(item)}
                        />
                        <span className="mt-1.5 block text-sm font-black leading-tight">{item.name}</span>
                        {setOfItem(item.id) && (
                          <span className="mt-0.5 inline-block rounded-full bg-[#ffc61a]/20 px-1.5 py-px text-[10px] font-black text-[#ffc61a]">
                            {setOfItem(item.id)?.icon} {setOfItem(item.id)?.name}
                          </span>
                        )}
                        <span className="block text-xs font-bold text-white/75">
                          {equipped
                            ? "Equipped ✓"
                            : owned
                              ? "Tap to equip"
                              : `● ${item.price.toLocaleString()} Gold Balls`}
                          {(item.power > 0 || item.contact > 0) &&
                            ` · ${item.power ? `PWR +${item.power} ` : ""}${item.contact ? `CON +${item.contact}` : ""}`}
                          {!equipped && (dPower !== 0 || dContact !== 0) &&
                            ` (${dPower > 0 ? "+" : ""}${dPower} PWR, ${dContact > 0 ? "+" : ""}${dContact} CON vs equipped)`}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <p className="mt-1.5 text-center text-[11px] font-semibold text-white/65">
                  Gear changes Power &amp; Contact — match 3 set pieces for special bonuses. Gold Balls only, earned by playing.
                </p>
                <button
                  type="button"
                  aria-label="Back to main menu"
                  onClick={() => setScreen("menu")}
                  className="mt-2 min-h-12 w-full rounded-2xl bg-[#ffc61a] text-lg font-black text-[#451a03] active:scale-[0.99]"
                >
                  Done — back to the plate
                </button>
              </div>
            </section>
          )}

          {screen === "stats" && (
            <section aria-label="Your stats" className="px-3 pb-safe">
              <div className="mx-auto max-w-xl rounded-3xl bg-[#0b1e3a]/92 p-4 shadow-2xl backdrop-blur">
                <h2 className="text-xl font-black italic">SLUGGER STATS</h2>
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
                    {stats.games === 0 && (
                      <p className="mt-3 text-center text-sm font-semibold text-white/75">
                        No games banked yet — Arcade is the fastest way to fill this page.
                      </p>
                    )}
                  </>
                ) : (
                  <p className="mt-2 text-sm font-semibold text-white/75">Loading…</p>
                )}
                <button
                  type="button"
                  aria-label="Back to main menu"
                  onClick={() => setScreen("menu")}
                  className="mt-3 min-h-12 w-full rounded-2xl bg-[#ffc61a] text-lg font-black text-[#451a03] active:scale-[0.99]"
                >
                  Back
                </button>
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
                    className="min-h-13 rounded-2xl bg-[#e63946] py-3 text-lg font-black active:scale-[0.98]"
                  >
                    Play again
                  </button>
                  <button
                    type="button"
                    aria-label="Back to main menu"
                    onClick={() => setScreen("menu")}
                    className="min-h-13 rounded-2xl bg-[#ffc61a] py-3 text-lg font-black text-[#451a03] active:scale-[0.98]"
                  >
                    Main menu
                  </button>
                </div>
                <button
                  type="button"
                  aria-label="Customize your slugger with your Gold Balls"
                  onClick={() => { engine.current.customizeOrbit = 0; engine.current.customizeZoom = 1; setScreen("customize"); }}
                  className="mt-2 min-h-11 w-full rounded-2xl bg-white/12 font-black active:scale-[0.99]"
                >
                  👕 Spend Gold Balls on your slugger
                </button>
              </div>
            </section>
          )}
        </div>
      </div>
    </OneScreen>
  );
}
