// Batting physics — pure logic, no renderer imports.
// Timing + aim overlap decides contact quality; Power/Contact stats scale
// distance and the size of the contact window, exactly the original's model.

import { FIELD, SWING, ZONE, type PitchType } from "./tuning";
import type { Pitch } from "./pitches";

export type ContactKind = "whiff" | "foul" | "grounder" | "liner" | "deep" | "homer" | "monster";

export interface SwingResult {
  kind: ContactKind;
  /** 0..1 contact quality (1 = perfect barrel). */
  quality: number;
  /** Projected carry distance in feet (0 on a whiff). */
  distanceFt: number;
  /** Launch direction: degrees from centre field, negative = left field. */
  sprayDeg: number;
  /** Launch angle degrees. */
  launchDeg: number;
  /** Exit velocity mph, for the HUD. */
  exitMph: number;
  /** True when the trajectory threatens the Jumbotron / a foul pole. */
  hitsJumbotron: boolean;
  hitsFoulPole: boolean;
  label: string;
}

export interface SwingInput {
  aimX: number; // zone units
  aimY: number;
  /** Seconds relative to the ball crossing the plate; negative = early. */
  timingSec: number;
  power: number;
  contact: number;
  pitch: Pitch;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export function resolveSwing(input: SwingInput): SwingResult {
  const { aimX, aimY, timingSec, power, contact, pitch } = input;
  const dx = aimX - pitch.targetX;
  const dy = (aimY - pitch.targetY) * 0.9;
  const aimError = Math.hypot(dx, dy);

  // Contact stat widens the window; gold balls are easier to square up.
  const windowScale = 1 + (contact - 10) * 0.035 + (pitch.type === "goldball" ? 0.35 : 0);
  const contactRadius = SWING.contactRadius * windowScale;
  const timingWindow = 0.16 * windowScale; // seconds either side of the plate

  if (Math.abs(timingSec) > timingWindow || aimError > contactRadius) {
    return {
      kind: "whiff", quality: 0, distanceFt: 0, sprayDeg: 0, launchDeg: 0,
      exitMph: 0, hitsJumbotron: false, hitsFoulPole: false,
      label: Math.abs(timingSec) > timingWindow
        ? (timingSec < 0 ? "Way early!" : "Way late!")
        : "Swing and a miss!",
    };
  }

  const aimScore = clamp(1 - aimError / contactRadius, 0, 1);
  const timingScore = clamp(1 - Math.abs(timingSec) / timingWindow, 0, 1);
  const quality = clamp(aimScore * 0.62 + timingScore * 0.38, 0, 1);

  // Early = pull to left, late = push to right; aim x nudges spray too.
  const sprayDeg = clamp(timingSec * -260 + dx * 26 + (Math.random() - 0.5) * 4, -52, 52);
  // Getting under the ball (aim below it) lifts it; on top of it chops it.
  const launchDeg = clamp(24 - dy * 55 + quality * 8, -6, 48);

  const powerScale = 1 + (power - 10) * 0.022 + (pitch.type === "goldball" ? 0.16 : 0);
  const exitMph = (72 + quality * 42) * powerScale;
  const carry = Math.pow(quality, 1.35) * 470 * powerScale *
    Math.sin(clamp(launchDeg, 4, 45) * Math.PI / 90 * 1.15);
  const distanceFt = Math.round(clamp(carry + (quality > 0.55 ? 40 : 0), 30, 640));

  const fair = Math.abs(sprayDeg) <= 45;
  const wallFt = FIELD.wallZ * 3.281 * (1 - Math.abs(sprayDeg) / 220);
  let kind: ContactKind;
  let label: string;
  if (!fair) {
    kind = "foul"; label = "Foul ball";
  } else if (distanceFt >= 500) {
    kind = "monster"; label = "MONSTER SHOT!";
  } else if (distanceFt >= wallFt && launchDeg > 12) {
    kind = "homer"; label = quality > 0.85 ? "CRUSHED!" : "HOME RUN!";
  } else if (distanceFt >= wallFt * 0.82) {
    kind = "deep"; label = "Off the wall!";
  } else if (launchDeg < 8) {
    kind = "grounder"; label = "Chopped grounder";
  } else {
    kind = "liner"; label = "Base hit!";
  }

  // Bonus targets: trajectory passing near the Jumbotron (left-centre,
  // high) or clipping a foul pole on a homer down the line.
  const hitsJumbotron =
    (kind === "homer" || kind === "monster") &&
    sprayDeg < -14 && sprayDeg > -34 && distanceFt > 430;
  const hitsFoulPole =
    (kind === "homer" || kind === "monster") && Math.abs(Math.abs(sprayDeg) - 43) < 3.5;

  return {
    kind, quality, distanceFt, sprayDeg, launchDeg,
    exitMph: Math.round(exitMph), hitsJumbotron, hitsFoulPole, label,
  };
}

/** Zone units -> metres at the plate, for the renderer. */
export function zoneToMetres(x: number, y: number): { x: number; y: number } {
  return {
    x: x * ZONE.halfWidthM * 2.2,
    y: ZONE.bottomM + y * (ZONE.topM - ZONE.bottomM),
  };
}

export interface FlightState {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  landed: boolean;
}

/** Initial flight from a swing result; renderer integrates with stepFlight. */
export function launchFlight(r: SwingResult): FlightState {
  const speed = 26 + r.quality * 26; // m/s
  const spray = r.sprayDeg * Math.PI / 180;
  const launch = Math.max(2, r.launchDeg) * Math.PI / 180;
  return {
    x: 0, y: 1.0, z: 0.4,
    vx: Math.sin(spray) * Math.cos(launch) * speed,
    vy: Math.sin(launch) * speed,
    vz: Math.cos(spray) * Math.cos(launch) * speed,
    landed: false,
  };
}

export function stepFlight(f: FlightState, dt: number): FlightState {
  if (f.landed) return f;
  const drag = Math.max(0, 1 - 0.11 * dt);
  const next: FlightState = {
    x: f.x + f.vx * dt,
    y: f.y + f.vy * dt,
    z: f.z + f.vz * dt,
    vx: f.vx * drag,
    vy: f.vy * drag - 9.8 * dt,
    vz: f.vz * drag,
    landed: false,
  };
  if (next.y <= 0.12 && next.vy < 0) {
    next.y = 0.12;
    next.landed = true;
  }
  return next;
}

export const isHomer = (k: ContactKind) => k === "homer" || k === "monster";
export type { PitchType };
