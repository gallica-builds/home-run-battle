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
import { CATALOG, CATEGORIES, DEFAULT_SLUGGER, findItem, type Category } from "../../server/src/catalog";
import { FIELD, FEEL, SCORING, SWING, type ModeId } from "./game/tuning";
import { nextPitch, pitchPosition, type Pitch } from "./game/pitches";
import {
  isHomer, launchFlight, pitchSpeedMph, resolveSwing, stepFlight,
  type FlightState, type SwingResult,
} from "./game/physics";
import { MODE_INFO, applySwing, cpuAtBat, newModeState, setCalledShot, type ModeState } from "./game/modes";
import { Renderer, type Look, type Particle, type SceneState } from "./game/renderer";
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
  return {
    skin: color("skin", "#b97a4e"),
    hairStyle: slugger.hairStyle ?? DEFAULT_SLUGGER.hairStyle,
    hairColor: color("hairColor", "#1c1c22"),
    face: slugger.face ?? DEFAULT_SLUGGER.face,
    jersey: color("jersey", "#f8fafc"),
    jerseyAccent: get("jersey")?.accent ?? "#1d4ed8",
    pants: color("pants", "#f1f5f9"),
    pantsAccent: get("pants")?.accent ?? color("pants", "#f1f5f9"),
    cleats: color("cleats", "#334155"),
    glasses: slugger.glasses ?? DEFAULT_SLUGGER.glasses,
    eyePatch: slugger.eyePatch ?? DEFAULT_SLUGGER.eyePatch,
    helmet: color("helmet", "#1d4ed8"),
    helmetAccent: get("helmet")?.accent ?? "#f8fafc",
    bat: color("bat", "#c98a4b"),
    batAccent: get("bat")?.accent ?? "#8a5a2b",
  };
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

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<Renderer | null>(null);
  const screenRef = useRef<Screen>("menu");
  screenRef.current = screen;
  const profileRef = useRef<Profile | undefined>(undefined);
  profileRef.current = profile;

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
    recorded: false,
    cpuTimer: 0,
    time: 0,
    pitcherT: -1,
    boardFlash: 0,
    poleFlash: 0,
    pending: null as SwingResult | null,
    pitchStartAt: 0,
    pointUntil: 0,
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

  const burst = useCallback((x: number, y: number, z: number, colors: string[], n: number, spread = 6) => {
    const e = engine.current;
    for (let i = 0; i < n; i++) {
      e.particles.push({
        x, y, z,
        vx: (Math.random() - 0.5) * spread,
        vy: Math.random() * spread * 0.9 + 2,
        vz: (Math.random() - 0.5) * spread,
        life: 1.4 + Math.random(), maxLife: 2.2,
        color: colors[i % colors.length] ?? "#ffc61a",
        size: 1 + Math.random() * 1.6, gravity: 5.5,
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
    setPitchLabel("");
    setBanner(null);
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
      const grade = result.quality >= 0.88 ? "Barrelled" : result.quality >= 0.72 ? "Solid contact" : result.quality >= 0.5 ? "Contact" : "Weak contact";
      setBanner({
        title: result.label,
        sub: `${result.distanceFt} ft · ${Math.round(result.exitMph)} mph exit · ${grade} · ${result.timingLabel} (${result.timingMs > 0 ? "+" : ""}${result.timingMs} ms)${e.state.lastPoints ? ` · +${e.state.lastPoints}` : ""}${e.state.lastNote ? `\n${e.state.lastNote}` : ""}`,
        tone: homer ? "gold" : result.kind === "foul" ? "red" : "white",
      });
      if (homer) {
        sfx.crowdSwell(true);
        burst(0, 24, 118, ["#ffc61a", "#e63946", "#60a5fa", "#f8fafc"], 70, 14);
        sfx.fireworksPop();
        if (e.state.streak >= 3) {
          burst(-30, 30, 118, ["#ffc61a", "#ec4899", "#a3e635"], 60, 12);
          setTimeout(() => sfx.fireworksPop(), 350);
        }
      } else {
        sfx.crowdSwell(false);
      }
    } else {
      setBanner({
        title: result ? result.label : "Taken pitch",
        sub: result
          ? `${result.timingLabel} (${result.timingMs > 0 ? "+" : ""}${result.timingMs} ms) — move the oval onto the ball, tap as it crosses the plate`
          : e.state.mode === "classic" || e.state.mode === "arcade"
          ? `Out ${e.state.outs} of ${SCORING.arcadeOuts}`
          : e.state.mode === "duel" ? "CPU is still hitting…" : "Watch it all the way in",
        tone: "red",
      });
      e.phase = "between";
      e.phaseT = -0.55; // linger on the banner a touch longer
    }
    syncHud();
  }, [burst, syncHud]);

  const swing = useCallback((atMs: number = performance.now()) => {
    const e = engine.current;
    sfx.ensureAudio();
    if (screenRef.current !== "game") return;
    if (e.phase === "replay") {
      // Tap skips the replay.
      e.phase = "between";
      e.phaseT = 0;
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
    const timingSec = (atMs - e.pitchStartAt) / 1000 + 0.04 - e.pitch.flightTime;
    e.pending = resolveSwing({
      aimX: e.aimX,
      aimY: e.aimY,
      timingSec,
      power: p?.power ?? 10,
      contact: p?.contact ?? 12,
      pitch: e.pitch,
    });
    // The result lands when the barrel reaches the plate (~75 ms into the
    // swing animation) — see the frame loop. Until then the ball keeps
    // coming and meets the bat, instead of teleporting into flight.
  }, [afterPlay]);

  const callShot = useCallback((dir: -1 | 0 | 1) => {
    const e = engine.current;
    if (!e.state) return;
    const next = e.state.calledShot === dir ? null : dir;
    e.state = setCalledShot(e.state, next);
    setCalledShotUi(next);
    if (next !== null && (e.phase === "between" || e.phase === "windup")) {
      e.pointUntil = e.time + 0.95; // batter points the bat at the call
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
    e.state = newModeState(mode);
    e.recorded = false;
    e.cpuTimer = 0;
    e.particles = [];
    setAward(null);
    setCalledShotUi(null);
    setNotice("");
    setScreen("game");
    syncHud();
    // Let the camera settle into the box, then first pitch.
    e.phase = "between";
    e.phaseT = -0.7;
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
        const dt = frozen ? 0 : rawDt * (e.phase === "replay" ? FEEL.slowMoFactor : 1);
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
        if (e.swingT >= 0) {
          e.swingT += rawDt;
          if (e.swingT > 1.3) e.swingT = -1;
        }
        if (e.pitcherT >= 0) {
          e.pitcherT += rawDt;
          if (e.pitcherT > 2.2) e.pitcherT = -1;
        }
        e.boardFlash = Math.max(0, e.boardFlash - rawDt * 0.9);
        e.poleFlash = Math.max(0, e.poleFlash - rawDt * 1.4);

        if (screenRef.current === "game" && e.state && dt > 0) {
          e.phaseT += dt;
          if (e.mode === "duel" && !e.state.finished) {
            e.cpuTimer += rawDt;
            if (e.cpuTimer > 5.2) {
              e.cpuTimer = 0;
              e.state = cpuAtBat(e.state);
              syncHud();
              if (e.state.finished) finishGame();
            }
          }
          switch (e.phase) {
            case "between":
              if (e.phaseT > 0.75) startPitch();
              break;
            case "windup":
              e.windupT = clamp(e.phaseT / 0.85, 0, 1);
              if (e.phaseT >= 0.85) {
                e.phase = "pitch";
                e.phaseT = 0;
                e.windupT = -1;
                e.pitchStartAt = now;
                if (e.pitch) setPitchLabel(`${pitchSpeedMph(e.pitch)} mph`);
              }
              break;
            case "pitch": {
              const pending = e.pending;
              if (pending && e.swingT >= 0.075 && (pending.kind !== "whiff" || (e.pitch !== null && e.phaseT >= e.pitch.flightTime * 0.98))) {
                e.pending = null;
                if (pending.kind !== "whiff") {
                  sfx.batCrack(Math.max(0.12, pending.quality));
                  e.shake = pending.quality > 0.72 ? FEEL.shakeOnBarrel : FEEL.shakeOnHit;
                  if (pending.quality > 0.72) {
                    e.hitStopUntil = performance.now() + SWING.hitStopMs;
                    sfx.vibrate(FEEL.vibrateBarrelMs);
                  } else {
                    sfx.vibrate(FEEL.vibrateHitMs);
                  }
                  burst(0, 1.05, 0.3, ["#f8fafc", "#ffc61a"], Math.round(6 + pending.quality * 16), 3.5);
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
              if (e.flight) {
                e.flight = stepFlight(e.flight, dt);
                e.trail.push({ x: e.flight.x, y: e.flight.y, z: e.flight.z });
                if (e.trail.length > 90) e.trail.shift();
                const ev = e.flight.event;
                if (ev === "board") {
                  e.boardFlash = 1;
                  e.shake = Math.max(e.shake, 5);
                  sfx.boardThud();
                  sfx.vibrate([40, 30, 60]);
                  burst(e.flight.x, e.flight.y, e.flight.z, ["#ffc61a", "#f8fafc", "#60a5fa"], 46, 9);
                  setBanner({ title: "BOARD HIT!", sub: `Jumbotron bonus +${SCORING.jumbotronBonus}`, tone: "gold" });
                } else if (ev === "pole") {
                  e.poleFlash = 1;
                  sfx.poleClang();
                  sfx.vibrate([30, 20, 50]);
                  burst(e.flight.x, e.flight.y, e.flight.z, ["#facc15", "#f8fafc"], 30, 7);
                  setBanner({ title: "OFF THE POLE!", sub: `Fair ball — pole bonus +${SCORING.foulPoleBonus}`, tone: "gold" });
                } else if (ev === "wall") {
                  sfx.wallThud();
                  burst(e.flight.x, e.flight.y, e.flight.z, ["#a7f3d0", "#f8fafc"], 16, 5);
                } else if (ev === "stands") {
                  sfx.crowdSwell(true);
                }
              }
              const done = !e.flight || e.flight.landed || e.phaseT > 5.2;
              if (done && e.phase === "flight") {
                const r = e.lastResult;
                const s = e.state;
                const wantsReplay = r !== null && isHomer(r.kind) && !e.replayDone &&
                  (r.distanceFt >= SWING.replayMinFt || (s?.streak ?? 0) >= SWING.replayStreak);
                if (wantsReplay && r) {
                  e.replayDone = true;
                  e.flight = launchFlight(r);
                  e.trail = [];
                  e.phase = "replay";
                  e.phaseT = 0;
                  setReplaying(true);
                  setBanner({ title: "SLOW-MO REPLAY", sub: `${r.distanceFt} ft — tap to skip`, tone: "gold" });
                } else {
                  afterPlay();
                }
              } else if (done && e.phase === "replay") {
                setReplaying(false);
                setBanner(null);
                afterPlay();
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
          jumbotronText: s && inGame
            ? `${MODE_INFO[s.mode].name.toUpperCase()}\n${s.mode === "duel" ? `${s.score} — ${s.cpuScore}` : s.score}`
            : "HOME RUN\nBATTLE",
          particles: e.particles,
          shake: e.shake,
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
  }, [afterPlay, finishGame, resolvePlay, startPitch, syncHud]);

  // ---- input ----------------------------------------------------------
  const pointer = useRef<{ downAt: number; x: number; y: number; sx: number; sy: number; moved: boolean } | null>(null);

  const aimFromPointer = useCallback((clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const nx = (clientX - rect.left) / rect.width;
    const ny = (clientY - rect.top) / rect.height;
    engine.current.aimX = clamp((nx - 0.54) * 2.4, -1.15, 1.15);
    engine.current.aimY = clamp((0.63 - ny) / 0.31, -0.12, 1.12);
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
      state: () => ({
        screen: screenRef.current,
        phase: engine.current.phase,
        phaseT: engine.current.phaseT,
        pitch: engine.current.pitch,
        result: engine.current.lastResult,
        flight: engine.current.flight,
        mode: engine.current.state,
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
            if (screen === "game" && ev.pointerType === "mouse") {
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
          onPointerDown={(ev) => {
            sfx.ensureAudio();
            if (screen === "game" && pointer.current && ev.pointerType !== "mouse") {
              swing(); // second finger taps while the first drags the oval
              return;
            }
            pointer.current = { downAt: performance.now(), x: ev.clientX, y: ev.clientY, sx: ev.clientX, sy: ev.clientY, moved: false };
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
            <span className="rounded-full bg-black/55 px-2.5 py-1 text-xs font-black text-[#ffc61a] backdrop-blur sm:text-sm">
              ● {profile ? profile.goldBalls.toLocaleString() : "…"} Gold Balls
            </span>
            <span className="rounded-full bg-black/55 px-2.5 py-1 text-xs font-bold backdrop-blur sm:text-sm">
              {profile ? profile.rank : "Loading…"}
              {profile && <span className="hidden sm:inline"> · {profile.rankPoints} pts</span>}
            </span>
            {profile && (
              <span className="hidden rounded-full bg-black/55 px-2.5 py-1 text-xs font-bold backdrop-blur min-[480px]:inline sm:text-sm">
                PWR {profile.power} · CON {profile.contact}
              </span>
            )}
          </div>
          <div className="pointer-events-auto flex gap-2 pt-2">
            <button
              type="button"
              aria-label={muted ? "Unmute sound" : "Mute sound"}
              onClick={toggleMute}
              className="min-h-11 min-w-11 rounded-full bg-black/55 px-3 text-lg backdrop-blur"
            >
              {muted ? "🔇" : "🔊"}
            </button>
            {screen === "game" && (
              <button
                type="button"
                aria-label="End game and bank earnings"
                onClick={exitGame}
                className="min-h-11 shrink-0 whitespace-nowrap rounded-full bg-black/55 px-4 font-bold backdrop-blur"
              >
                End
              </button>
            )}
          </div>
        </header>

        {/* HUD */}
        {screen === "game" && hud && (
          <div className="pointer-events-none relative z-10 px-3">
            <div className="mx-auto flex max-w-xl items-stretch justify-between gap-2">
              <div className="rounded-2xl bg-black/55 px-4 py-2 text-center backdrop-blur">
                <div className="text-[11px] font-bold tracking-widest text-white/70">
                  {MODE_INFO[hud.mode].name.toUpperCase()}
                </div>
                <div className="text-3xl font-black tabular-nums leading-none">{hud.score}</div>
              </div>
              <div className="flex flex-col items-center justify-center rounded-2xl bg-black/55 px-4 py-2 backdrop-blur">
                {hud.mode === "duel" ? (
                  <>
                    <div className="text-[11px] font-bold tracking-widest text-white/70">FIRST TO {SCORING.duelTarget}</div>
                    <div className="text-lg font-black tabular-nums">
                      YOU {hud.score} — {hud.cpuScore} CPU
                    </div>
                    <div className="mt-1 flex w-44 gap-1" aria-hidden>
                      <div className="h-2 rounded bg-[#ffc61a]" style={{ width: `${clamp((hud.score / SCORING.duelTarget) * 100, 0, 100)}%` }} />
                      <div className="h-2 rounded bg-[#e63946]" style={{ width: `${clamp((hud.cpuScore / SCORING.duelTarget) * 100, 0, 100)}%` }} />
                    </div>
                  </>
                ) : hud.mode === "training" ? (
                  <>
                    <div className="text-[11px] font-bold tracking-widest text-white/70">HOME RUNS</div>
                    <div className="text-lg font-black tabular-nums">{hud.homeRuns}</div>
                  </>
                ) : (
                  <>
                    <div className="text-[11px] font-bold tracking-widest text-white/70">OUTS</div>
                    <div className="flex gap-1 py-1" aria-label={`${hud.outs} outs`}>
                      {Array.from({ length: SCORING.arcadeOuts }, (_, i) => (
                        <span key={i} className={`h-2.5 w-2.5 rounded-full ${i < hud.outs ? "bg-[#e63946]" : "bg-white/35"}`} />
                      ))}
                    </div>
                  </>
                )}
              </div>
              <div className="rounded-2xl bg-black/55 px-4 py-2 text-center backdrop-blur">
                <div className="text-[11px] font-bold tracking-widest text-white/70">STREAK</div>
                <div className="text-3xl font-black tabular-nums leading-none text-[#ffc61a]">
                  {hud.streak > 0 ? `×${hud.streak}` : "—"}
                </div>
              </div>
            </div>
            {pitchLabel && (
              <div className="mt-2 text-center text-sm font-black tracking-wide text-white drop-shadow">
                {pitchLabel}
              </div>
            )}
          </div>
        )}

        {/* Centre banner */}
        {banner && screen === "game" && (
          <div className="pointer-events-none absolute inset-x-0 top-[30%] z-10 px-4 text-center">
            <div
              className={`text-5xl font-black italic tracking-tight drop-shadow-[0_4px_0_rgba(0,0,0,0.55)] sm:text-6xl ${
                banner.tone === "gold" ? "text-[#ffc61a]" : banner.tone === "red" ? "text-[#ff6b6b]" : "text-white"
              }`}
            >
              {banner.title}
            </div>
            {banner.sub && (
              <div className="mt-1 whitespace-pre-line text-base font-bold text-white drop-shadow-[0_2px_0_rgba(0,0,0,0.6)]">
                {banner.sub}
              </div>
            )}
          </div>
        )}

        {screen === "menu" && (
          <div className="pointer-events-none absolute inset-x-0 top-16 z-10 px-4">
            <h1 className="text-center text-4xl font-black italic tracking-tight drop-shadow-[0_4px_0_rgba(0,0,0,0.6)] sm:text-5xl">
              HOME RUN <span className="text-[#ffc61a]">BATTLE</span>
            </h1>
            <p className="mx-auto mt-1 max-w-md text-center text-sm font-bold text-white drop-shadow-[0_2px_0_rgba(0,0,0,0.7)]">
              Oval on the ball, tap as it crosses the plate — centred and on time is a home run.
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
                <div className="grid grid-cols-2 gap-2">
                  {(Object.keys(MODE_INFO) as ModeId[]).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      aria-label={`Play ${MODE_INFO[mode].name}`}
                      onClick={() => startMode(mode)}
                      className={`rounded-2xl px-3.5 py-2 text-left shadow-lg active:scale-[0.98] ${
                        mode === "arcade"
                          ? "bg-[#ffc61a] text-[#451a03]"
                          : mode === "duel"
                            ? "bg-[#e63946] text-white"
                            : "bg-white/92 text-[#0b1e3a]"
                      }`}
                    >
                      <span className="block text-lg font-black leading-tight">{MODE_INFO[mode].name}</span>
                      <span className="mt-0.5 block text-[11px] font-semibold leading-snug opacity-80">
                        {MODE_INFO[mode].blurb}
                      </span>
                    </button>
                  ))}
                </div>
                <div className="mt-2 grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    aria-label="Customize your slugger"
                    onClick={() => { sfx.ensureAudio(); setScreen("customize"); }}
                    className="min-h-12 rounded-2xl bg-black/60 font-black backdrop-blur active:scale-[0.98]"
                  >
                    👕 Slugger
                  </button>
                  <button
                    type="button"
                    aria-label="View your stats"
                    onClick={() => setScreen("stats")}
                    className="min-h-12 rounded-2xl bg-black/60 font-black backdrop-blur active:scale-[0.98]"
                  >
                    📊 Stats
                  </button>
                  <button
                    type="button"
                    aria-label={tiltOn ? "Turn tilt aiming off" : "Turn tilt aiming on"}
                    onClick={enableTilt}
                    className={`min-h-12 rounded-2xl font-black backdrop-blur active:scale-[0.98] ${tiltOn ? "bg-[#2e9e4f]" : "bg-black/60"}`}
                  >
                    📱 Tilt {tiltOn ? "on" : "aim"}
                  </button>
                </div>
                <p className="mt-2 hidden text-center text-xs font-semibold text-white/70 min-[480px]:block">
                  Drag / tilt / move to aim · tap, click or Space to swing · early pulls left, late pushes right · call your shot for +{SCORING.calledShotBonus}
                </p>
              </div>
            </section>
          )}

          {screen === "game" && (
            <section aria-label="Game controls" className="px-3 pb-safe">
              <div className="mx-auto flex max-w-xl items-end justify-between gap-3 pb-3">
                <div className="min-w-0">
                  <p className="text-xs font-bold text-white/90 drop-shadow">
                    {replaying
                      ? "Slow-mo replay — tap anywhere to skip"
                      : "Oval on the ball, tap as it crosses the plate. Early pulls left, late pushes right."}
                  </p>
                  <div className="mt-2 flex items-center gap-1" role="group" aria-label="Called shot">
                    <span className="mr-0.5 text-[11px] font-black tracking-wider text-[#ffc61a] drop-shadow">CALL</span>
                    {([[-1, "◀ Left"], [0, "Centre"], [1, "Right ▶"]] as const).map(([dir, label]) => (
                      <button
                        key={dir}
                        type="button"
                        aria-label={`Call your shot to ${label.replace(/[◀▶ ]/g, "").toLowerCase()} field`}
                        aria-pressed={calledShot === dir}
                        onClick={() => callShot(dir)}
                        className={`min-h-10 whitespace-nowrap rounded-full px-2 text-[11px] font-black backdrop-blur active:scale-95 ${
                          calledShot === dir ? "bg-[#ffc61a] text-[#451a03]" : "bg-black/55 text-white"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  {hud && hud.cycleMask !== 0 && (
                    <p className="mt-1 text-[11px] font-black text-white/85 drop-shadow">
                      Cycle: {hud.cycleMask & 1 ? "◀✓ " : "◀· "}{hud.cycleMask & 2 ? "●✓ " : "●· "}{hud.cycleMask & 4 ? "▶✓" : "▶·"}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  aria-label="Swing the bat"
                  onPointerDown={(ev) => { ev.preventDefault(); swing(); }}
                  className="min-h-20 shrink-0 whitespace-nowrap rounded-full bg-[#e63946] px-7 text-2xl font-black italic shadow-[0_6px_0_rgba(0,0,0,0.4)] active:translate-y-1 active:shadow-none"
                >
                  SWING
                </button>
              </div>
            </section>
          )}

          {screen === "customize" && (
            <section aria-label="Customize your slugger" className="px-3 pb-safe">
              <div className="mx-auto max-w-xl rounded-3xl bg-[#0b1e3a]/92 p-3 shadow-2xl backdrop-blur">
                <div className="flex items-center justify-between">
                  <h2 className="text-xl font-black italic">YOUR SLUGGER</h2>
                  <span className="text-sm font-black text-[#ffc61a]">
                    ● {profile?.goldBalls.toLocaleString() ?? "…"}
                  </span>
                </div>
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
                <div className="mt-3 flex gap-1.5 overflow-x-auto pb-1" role="tablist" aria-label="Customization categories">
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
                <div className="mt-2 grid max-h-[22vh] grid-cols-2 gap-2 overflow-y-auto pr-1 sm:grid-cols-3">
                  {categoryItems.map((item) => {
                    const owned = item.price === 0 || (profile?.unlocks.includes(item.id) ?? false);
                    const equipped = profile?.slugger[item.category] === item.id;
                    const afford = (profile?.goldBalls ?? 0) >= item.price;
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
                          style={{
                            background: item.color === "transparent"
                              ? "repeating-linear-gradient(45deg,#334155 0 8px,#1e293b 8px 16px)"
                              : `linear-gradient(135deg, ${item.color} 55%, ${item.accent ?? item.color} 55%)`,
                          }}
                        />
                        <span className="mt-1.5 block text-sm font-black leading-tight">{item.name}</span>
                        <span className="block text-xs font-bold text-white/75">
                          {equipped
                            ? "Equipped ✓"
                            : owned
                              ? "Tap to equip"
                              : `● ${item.price.toLocaleString()} Gold Balls`}
                          {(item.power > 0 || item.contact > 0) &&
                            ` · ${item.power ? `PWR +${item.power} ` : ""}${item.contact ? `CON +${item.contact}` : ""}`}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <p className="mt-2 text-center text-xs font-semibold text-white/65">
                  Gear changes Power &amp; Contact. Gold Balls come only from playing.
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
                  onClick={() => setScreen("customize")}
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
