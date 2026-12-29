// Batting + ball-flight physics — pure logic, no renderer imports.
//
// The model, like the original:
//  * The glowing oval is where the bat barrel passes. Its overlap with the
//    ball at the plate sets contact quality; the vertical offset sets
//    launch angle (under the ball = lift, on top = chopper).
//  * Swing timing sets spray direction, exactly as the player reads it
//    from behind the plate: EARLY swing = ball driven to the RIGHT of
//    the park, perfect timing = straight down centre, LATE = LEFT.
//    All inside the sweet zone; outside the hit zone (oval nowhere near
//    the ball) it is a miss, and fringe contact fouls out of bounds.
//  * Power stat = bat speed, Contact stat = size of the contact window.
//    Together with pitch speed they set exit velocity.
//  * The outcome is not table-looked-up: the batted ball is simulated
//    (gravity, quadratic drag, backspin lift) and home run / off-the-wall /
//    Jumbotron board hit / foul-pole hit all fall out of where that
//    trajectory actually goes. The animated flight replays the same
//    integration with stadium collisions, so what you see is what scored.

import { SCORING, SWING, ZONE, type PitchType } from "./tuning";
import {
  DEFAULT_STADIUM, FOUL_POLE_HEIGHT_M, foulPolePos, wallRadiusAt,
  type StadiumConfig,
} from "./stadiums";

export { wallRadiusAt };
import type { Pitch } from "./pitches";

export type ContactKind =
  | "whiff" | "foul" | "grounder" | "liner" | "deep" | "homer" | "monster";

export interface SwingResult {
  kind: ContactKind;
  /** 0..1 contact quality (1 = perfect barrel). */
  quality: number;
  /** Simulated carry in feet (projected carry for board/wall hits). */
  distanceFt: number;
  /** Launch direction: degrees from centre field, negative = left field. */
  sprayDeg: number;
  /** Launch angle degrees. */
  launchDeg: number;
  /** Exit velocity mph, for the HUD. */
  exitMph: number;
  /** True when the simulated trajectory intersects the Jumbotron box. */
  hitsJumbotron: boolean;
  /** True when the simulated trajectory clips a foul pole (fair ball). */
  hitsFoulPole: boolean;
  /** True when the trajectory strikes the outfield wall on the fly. */
  hitsWall: boolean;
  /** Signed timing in ms (negative = early), for feedback copy. */
  timingMs: number;
  timingLabel: string;
  label: string;
  /** Item-ball type this swing was taken on (double/life/gold). */
  pitchType: PitchType;
  /** Multi ball: how many of the three were barrelled (1 otherwise). */
  multiCount: number;
  /** Target ball struck dead centre. */
  bullseye: boolean;
}

export interface SwingInput {
  aimX: number; // zone units
  aimY: number;
  stadium?: StadiumConfig;
  /** Seconds relative to the ball crossing the plate; negative = early. */
  timingSec: number;
  power: number;
  contact: number;
  pitch: Pitch;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const DEG = Math.PI / 180;
const FT_PER_M = 3.281;

export function timingLabelFor(timingSec: number): string {
  const ms = timingSec * 1000;
  if (Math.abs(ms) <= 25) return "Perfect timing";
  if (ms < -110) return "Very early — driven toward the right-field line";
  if (ms < -25) return "Early — driven to right field";
  if (ms > 110) return "Very late — pushed toward the left-field line";
  return "Late — pushed to left field";
}

interface SimOutcome {
  carryM: number;
  apexM: number;
  hitsJumbotron: boolean;
  hitsFoulPole: boolean;
  hitsWall: boolean;
  clearsWall: boolean;
}

/** Integrate a batted ball until it lands / hits board / pole / wall.
 *  Used at swing resolution so scoring matches the animated flight. */
function simulate(exitMph: number, launchDeg: number, sprayDeg: number, stadium: StadiumConfig): SimOutcome {
  let f = launchFrom(exitMph, launchDeg, sprayDeg);
  let apex = f.y;
  let hitsJumbotron = false;
  let hitsFoulPole = false;
  let hitsWall = false;
  let clearsWall = false;
  const dt = 1 / 240;
  for (let i = 0; i < 240 * 9; i++) {
    const prev = f;
    f = integrate(f, dt);
    apex = Math.max(apex, f.y);
    const spray = Math.atan2(f.x, f.z) / DEG;
    const radial = Math.hypot(f.x, f.z);
    if (Math.abs(spray) <= 45.5 && f.z > 10) {
      const wallR = wallRadiusAt(spray, stadium);
      const prevRadial = Math.hypot(prev.x, prev.z);
      if (prevRadial < wallR && radial >= wallR) {
        if (f.y > stadium.wallHeightM) clearsWall = true;
        else hitsWall = true;
      }
    }
    if (poleHit(f, stadium)) hitsFoulPole = true;
    if (boardHit(f, stadium)) { hitsJumbotron = true; break; }
    if (f.y <= 0.1 && f.vy < 0) break;
    if (radial > 175) break;
  }
  // Projected carry: where it would land, even if the board stopped it.
  let carryM = Math.hypot(f.x, f.z);
  if (hitsJumbotron) {
    let g = f;
    for (let i = 0; i < 240 * 4 && !(g.y <= 0.1 && g.vy < 0); i++) g = integrate(g, dt);
    carryM = Math.hypot(g.x, g.z);
  }
  return { carryM, apexM: apex, hitsJumbotron, hitsFoulPole, hitsWall, clearsWall };
}

function boardHit(f: FlightState, stadium: StadiumConfig): boolean {
  const j = stadium.board;
  return (
    Math.abs(f.x - j.x) <= j.w / 2 &&
    Math.abs(f.y - j.y) <= j.h / 2 &&
    Math.abs(f.z - j.z) <= j.depth / 2 + 0.6
  );
}

function poleHit(f: FlightState, stadium: StadiumConfig): boolean {
  if (f.y > FOUL_POLE_HEIGHT_M || f.y < 0) return false;
  for (const side of [-1, 1] as const) {
    const pole = foulPolePos(stadium, side);
    const dx = f.x - pole.x;
    const dz = f.z - pole.z;
    if (dx * dx + dz * dz <= 1.15 * 1.15) return true;
  }
  return false;
}

export function resolveSwing(input: SwingInput): SwingResult {
  const { aimX, aimY, timingSec, power, contact, pitch } = input;
  const stadium = input.stadium ?? DEFAULT_STADIUM;
  const rawDx = aimX - pitch.targetX; // oval vs ball, horizontal
  const rawDy = aimY - pitch.targetY; // oval vs ball, vertical
  // Magnet ball bends to the bat: aim error is forgiven by nearly half.
  const pull = pitch.type === "magnetball" ? 0.55 : 1;
  const dx = rawDx * pull;
  const dy = rawDy * pull;
  const aimError = Math.hypot(dx, dy * 0.92);
  const bullseye = pitch.type === "targetball" &&
    Math.hypot(rawDx, rawDy * 0.92) <= 0.2;

  // Contact stat widens both windows; special balls bend the window:
  // assists (giant/moon/gold) are easy to square up, risk balls
  // (tiny/rocket/heavy/ghost) shrink it.
  const itemWindow =
    pitch.type === "giantball" ? 0.42
    : pitch.type === "goldball" ? 0.35
    : pitch.type === "moonball" ? 0.28
    : pitch.type === "freezeball" ? 0.24
    : pitch.type === "doubleball" || pitch.type === "lifeball" ||
      pitch.type === "fireball" || pitch.type === "bombball" ? 0.18
    : pitch.type === "multiball" ? 0.12
    : pitch.type === "magnetball" ? 0.1
    : pitch.type === "targetball" ? 0.08
    : pitch.type === "ghostball" ? -0.04
    : pitch.type === "heavyball" ? -0.06
    : pitch.type === "twisterball" ? -0.1
    : pitch.type === "rocketball" ? -0.14
    : pitch.type === "tinyball" ? -0.24
    : 0;
  const windowScale = 1 + (contact - 10) * 0.03 + itemWindow;
  const contactRadius = SWING.contactRadius * windowScale;
  const timingWindow = SWING.timingWindowSec * windowScale;
  const timingMs = Math.round(timingSec * 1000);
  const timingLabel = timingLabelFor(timingSec);

  const whiff = (label: string): SwingResult => ({
    kind: "whiff", quality: 0, distanceFt: 0, sprayDeg: 0, launchDeg: 0,
    exitMph: 0, hitsJumbotron: false, hitsFoulPole: false, hitsWall: false,
    timingMs, timingLabel, label, pitchType: pitch.type,
    multiCount: 1, bullseye: false,
  });

  if (Math.abs(timingSec) > timingWindow) {
    return whiff(timingSec < 0 ? "Way early!" : "Way late!");
  }
  if (aimError > contactRadius * 1.45) {
    // Oval nowhere near the ball: clean miss.
    return whiff("Swing and a miss!");
  }
  if (aimError > contactRadius) {
    // Fringe of the hit zone: the bat just clips it and the ball
    // squirts out of bounds — a foul, sprayed to the side the timing
    // was heading (early = right, late = left).
    const side = timingSec <= 0 ? 1 : -1;
    return {
      kind: "foul", quality: 0.08, distanceFt: 95,
      sprayDeg: side * (52 + Math.random() * 10), launchDeg: 18,
      exitMph: 58, hitsJumbotron: false, hitsFoulPole: false,
      hitsWall: false, timingMs, timingLabel, pitchType: pitch.type,
      multiCount: 1, bullseye: false,
      label: "Foul — clipped it out of bounds",
    };
  }

  // Contact quality: oval overlap dominates, timing sharpens it. Derby
  // tuning, like the original: a centred oval + on-time tap is a home run
  // with rookie gear, decent contact still threatens the wall, and only
  // edge-of-the-oval contact dies on the track. (The previous curve had a
  // cliff: 0.2 zone-units of aim error turned a 406 ft homer into 257 ft.)
  const aimScore = clamp(1 - 0.78 * Math.pow(aimError / contactRadius, 1.5), 0, 1);
  const timingScore = clamp(1 - 0.62 * (Math.abs(timingSec) / timingWindow), 0, 1);
  const quality = clamp(aimScore * 0.62 + timingScore * 0.38, 0, 1);

  // Spray: timing is the steering wheel, from the batter's/camera's
  // point of view — EARLY drives it RIGHT (+spray), perfect timing is
  // straight down centre, LATE pushes it LEFT. ~255°/s of timing
  // error, so 100 ms early sends it ~26° toward right field and
  // 175 ms early threatens the right-field pole; the oval's
  // horizontal offset and pitch location nudge it further.
  const sprayDeg = clamp(
    -timingSec * 255 + dx * 12 - pitch.targetX * 6 + (Math.random() - 0.5) * 2.5,
    -68, 68,
  );
  // Launch: oval under the ball (dy < 0) lifts it; on top (dy > 0) chops
  // it down. Weak contact exaggerates both into pop-ups and dribblers.
  const launchDeg = clamp(
    25 - dy * 40 + (quality - 0.6) * 6 + (Math.random() - 0.5) * 2,
    -6, 50,
  );

  // Exit velocity: bat speed from Power, pitch speed adds a little,
  // quality is the multiplier that matters. Gold ball = livelier.
  const pitchMph = pitchSpeedMph(pitch);
  const batSpeedMph = 69.5 + (power - 10) * 0.55;
  const itemExit =
    pitch.type === "heavyball"
      // Iron: only near-perfect contact carries it — then it flies
      // forever. Anything less and it dies off the bat.
      ? (quality >= 0.8 ? 13 : quality >= 0.62 ? 2 : -11)
    : pitch.type === "tinyball" ? (quality >= 0.75 ? 10 : 2)
    : pitch.type === "rocketball" ? (quality >= 0.7 ? 9 : 3)
    : pitch.type === "goldball" ? 7
    : pitch.type === "ghostball" ? 6
    : pitch.type === "targetball" ? (bullseye ? 6 : 2)
    : pitch.type === "fireball" ? 5
    : pitch.type === "bombball" ? 4
    : pitch.type === "twisterball" ? 4
    : pitch.type === "doubleball" || pitch.type === "lifeball" ||
      pitch.type === "freezeball" || pitch.type === "multiball" ||
      pitch.type === "giantball" ? 3
    : pitch.type === "magnetball" ? 2
    : pitch.type === "moonball" ? -2 // floaty, but you had all day
    : 0;
  // Multi ball: barrel quality decides how many of the three you crush.
  const multiCount = pitch.type === "multiball"
    ? (quality >= 0.88 ? 3 : quality >= 0.68 ? 2 : 1)
    : 1;
  const maxExit = batSpeedMph * 1.29 + pitchMph * 0.16 + itemExit;
  const exitMph = clamp(48 + Math.pow(quality, 1.05) * (maxExit - 48), 30, 120);

  const sim = simulate(exitMph, launchDeg, sprayDeg, stadium);
  const distanceFt = Math.round(clamp(sim.carryM * FT_PER_M, 8, 640));
  const fair = Math.abs(sprayDeg) <= 45 || sim.hitsFoulPole;

  let kind: ContactKind;
  let label: string;
  if (!fair) {
    kind = "foul";
    label = quality < 0.22 ? "Foul tip" : "Foul ball";
  } else if (sim.hitsJumbotron) {
    kind = distanceFt >= SCORING.monsterFt ? "monster" : "homer";
    label = "OFF THE BOARD!";
  } else if (sim.hitsFoulPole) {
    kind = "homer";
    label = "OFF THE POLE!";
  } else if (sim.clearsWall) {
    kind = distanceFt >= SCORING.monsterFt ? "monster" : "homer";
    label = kind === "monster" ? "MONSTER SHOT!" : quality > 0.85 ? "CRUSHED!" : "HOME RUN!";
  } else if (sim.hitsWall) {
    kind = "deep";
    label = "Off the wall!";
  } else if (launchDeg < 7) {
    kind = "grounder";
    label = quality < 0.3 ? "Dribbler" : "Chopped grounder";
  } else if (launchDeg > 42 && distanceFt < 240) {
    kind = "liner";
    label = "Sky-high pop-up";
  } else if (distanceFt > 300) {
    // No fielders, no catches: a deep drive simply scores on its
    // distance (and on whatever it hits on the way).
    kind = "deep";
    label = "Deep drive!";
  } else {
    kind = "liner";
    label = "Base hit!";
  }

  if (bullseye && (kind === "homer" || kind === "monster")) label = "🎯 BULLSEYE!";
  else if (pitch.type === "multiball" && multiCount === 3 &&
    (kind === "homer" || kind === "monster")) label = "🔱 TRIPLE CRUSH!";
  else if (pitch.type === "heavyball" && (kind === "homer" || kind === "monster")) {
    label = "🪨 HEAVY — CRUSHED!";
  }

  return {
    kind, quality, distanceFt, sprayDeg, launchDeg,
    // Exact (unrounded) so the animated flight retraces the scored
    // simulation precisely — board/pole edges are centimetre-sensitive.
    exitMph,
    hitsJumbotron: sim.hitsJumbotron,
    hitsFoulPole: sim.hitsFoulPole,
    hitsWall: sim.hitsWall,
    timingMs, timingLabel, label, pitchType: pitch.type,
    multiCount, bullseye,
  };
}

/** Display pitch speed: arcade flight times mapped to believable mph. */
export function pitchSpeedMph(pitch: Pitch): number {
  return Math.round(clamp(90 * (0.80 / pitch.flightTime), 62, 104));
}

/** Zone units -> metres at the plate, for the renderer. */
export function zoneToMetres(x: number, y: number): { x: number; y: number } {
  return {
    x: x * 0.74,
    y: ZONE.bottomM + y * (ZONE.topM - ZONE.bottomM),
  };
}

export type FlightEvent = "board" | "pole" | "wall" | "ground" | "stands" | null;

export interface FlightState {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  landed: boolean;
  /** Collision that happened during the last step (consumed by the shell
   *  for sound/banner/particles; cleared on the next step). */
  event: FlightEvent;
  bounces: number;
}

function launchFrom(exitMph: number, launchDeg: number, sprayDeg: number): FlightState {
  const speed = exitMph * 0.44704; // mph -> m/s
  const spray = sprayDeg * DEG;
  const launch = Math.max(-6, launchDeg) * DEG;
  return {
    x: 0, y: 1.0, z: 0.4,
    vx: Math.sin(spray) * Math.cos(launch) * speed,
    vy: Math.sin(launch) * speed,
    vz: Math.cos(spray) * Math.cos(launch) * speed,
    landed: false, event: null, bounces: 0,
  };
}

/** Initial flight from a swing result; renderer integrates with stepFlight. */
export function launchFlight(r: SwingResult): FlightState {
  return launchFrom(r.exitMph, r.launchDeg, r.sprayDeg);
}

/** One integration step: gravity + quadratic drag + backspin lift. */
function integrate(f: FlightState, dt: number): FlightState {
  const speed = Math.hypot(f.vx, f.vy, f.vz);
  const dragK = 0.0054; // tuned so 100 mph @ 28° carries ~405 ft
  const liftK = 0.002; // backspin Magnus lift, fades with speed
  const ax = -dragK * speed * f.vx;
  const ay = -9.81 - dragK * speed * f.vy + liftK * speed * Math.hypot(f.vx, f.vz);
  const az = -dragK * speed * f.vz;
  return {
    ...f,
    x: f.x + f.vx * dt,
    y: f.y + f.vy * dt,
    z: f.z + f.vz * dt,
    vx: f.vx + ax * dt,
    vy: f.vy + ay * dt,
    vz: f.vz + az * dt,
    event: null,
  };
}

/**
 * Advance the animated flight with stadium collisions:
 * ground bounce/roll, outfield wall, Jumbotron board, foul poles,
 * and the stands beyond the wall. Sub-stepped so fast balls can't
 * tunnel through the board or a pole.
 */
export function stepFlight(f: FlightState, dt: number, stadium: StadiumConfig = DEFAULT_STADIUM): FlightState {
  if (f.landed) return { ...f, event: null };
  let cur: FlightState = { ...f, event: null };
  // First collision this step wins; sub-step integration would otherwise
  // clear the event before the shell can read it.
  let stepEvent: FlightEvent = null;
  const steps = Math.max(1, Math.ceil(dt / (1 / 240)));
  const h = dt / steps;
  for (let i = 0; i < steps; i++) {
    const prev = cur;
    cur = integrate(cur, h);
    const radial = Math.hypot(cur.x, cur.z);
    const spray = Math.atan2(cur.x, cur.z) / DEG;

    // Foul pole: cylinder on each foul line. Clang + deflect fair.
    if (poleHit(cur, stadium) && cur.bounces < 6) {
      for (const side of [-1, 1] as const) {
        const pole = foulPolePos(stadium, side);
        const dx = cur.x - pole.x;
        const dz = cur.z - pole.z;
        const d = Math.hypot(dx, dz);
        if (d <= 1.15 && d > 0.0001) {
          const nx = dx / d;
          const nz = dz / d;
          const dot = cur.vx * nx + cur.vz * nz;
          cur = {
            ...cur,
            x: pole.x + nx * 1.2,
            z: pole.z + nz * 1.2,
            vx: (cur.vx - 2 * dot * nx) * 0.45,
            vz: (cur.vz - 2 * dot * nz) * 0.45,
            vy: cur.vy * 0.7,
            event: "pole",
            bounces: cur.bounces + 1,
          };
        }
      }
      stepEvent = stepEvent ?? cur.event;
      continue;
    }

    // Jumbotron board: AABB, ball thuds off the screen face.
    if (boardHit(cur, stadium) && prev.z <= stadium.board.z + stadium.board.depth / 2) {
      const j = stadium.board;
      cur = {
        ...cur,
        z: j.z - j.depth / 2 - 0.2,
        vz: -Math.abs(cur.vz) * 0.38,
        vx: cur.vx * 0.6,
        vy: Math.min(cur.vy, 0) * 0.5,
        event: "board",
        bounces: cur.bounces + 1,
      };
      stepEvent = stepEvent ?? cur.event;
      continue;
    }

    // Outfield wall: radial boundary, only below the top rail.
    if (Math.abs(spray) <= 46 && cur.z > 10 && cur.y < stadium.wallHeightM) {
      const wallR = wallRadiusAt(spray, stadium);
      const prevRadial = Math.hypot(prev.x, prev.z);
      if (prevRadial < wallR && radial >= wallR) {
        const nx = cur.x / radial;
        const nz = cur.z / radial;
        const dot = cur.vx * nx + cur.vz * nz;
        cur = {
          ...cur,
          x: nx * (wallR - 0.25),
          z: nz * (wallR - 0.25),
          vx: (cur.vx - 2 * dot * nx) * 0.5,
          vz: (cur.vz - 2 * dot * nz) * 0.5,
          vy: cur.vy * 0.65,
          event: "wall",
          bounces: cur.bounces + 1,
        };
        stepEvent = stepEvent ?? cur.event;
        continue;
      }
    }

    // Stands: balls that clear the wall die in the seats.
    if (Math.abs(spray) <= 58 && radial > wallRadiusAt(spray, stadium) + 17 && cur.y < 30) {
      return { ...cur, landed: true, event: stepEvent ?? "stands", vx: 0, vy: 0, vz: 0 };
    }

    // Ground: bounce with restitution + friction, then roll out.
    if (cur.y <= 0.12 && cur.vy < 0) {
      const impact = -cur.vy;
      if (impact < 2.2) {
        const roll = Math.max(0, 1 - 2.6 * h);
        cur = { ...cur, y: 0.12, vy: 0, vx: cur.vx * roll, vz: cur.vz * roll };
        if (Math.hypot(cur.vx, cur.vz) < 0.7) {
          return { ...cur, landed: true, event: stepEvent ?? cur.event ?? "ground" };
        }
      } else {
        cur = {
          ...cur,
          y: 0.12,
          vy: impact * 0.46,
          vx: cur.vx * 0.72,
          vz: cur.vz * 0.72,
          event: cur.bounces === 0 ? "ground" : cur.event,
          bounces: cur.bounces + 1,
        };
      }
    }
    if (cur.event && !stepEvent) stepEvent = cur.event;
    if (radial > 185) return { ...cur, landed: true, event: stepEvent };
  }
  return { ...cur, event: stepEvent };
}

/** Which third of the park a spray angle lands in: -1 left, 0 centre, 1 right. */
export function sprayZone(sprayDeg: number): -1 | 0 | 1 {
  return sprayDeg < -16 ? -1 : sprayDeg > 16 ? 1 : 0;
}

export const isHomer = (k: ContactKind) => k === "homer" || k === "monster";
export type { PitchType };
