// Batting + ball-flight physics — pure logic, no renderer imports.
//
// The model, like the original:
//  * The tapered reticle is the barrel band. Where the ball meets it
//    sets contact quality; vertical edge contact sets launch angle
//    (under the ball = lift, on top = grounder).
//  * Swing timing sets spray direction, exactly as the player reads it
//    from behind the plate: EARLY swing = ball driven to the RIGHT of
//    the park, perfect timing = straight down centre, LATE = LEFT.
//    Early contact is on the right of the band, late on the left,
//    centred timing straight. Just outside the band the ball deflects
//    off the clipped edge (top pops up, bottom chops down, barrel
//    end pulls, handle jams) on real trajectory physics. Power is bat speed/distance. Control does not
//    widen contact here: it reduces aim wobble in the shell.
//  * The outcome is not table-looked-up: the batted ball is simulated
//    (gravity, quadratic drag, backspin lift) and home run / off-the-wall /
//    Jumbotron board hit / foul-pole hit all fall out of where that
//    trajectory actually goes. The animated flight replays the same
//    integration with stadium collisions, so what you see is what scored.

import { RETICLE, SCORING, SWING, ZONE, type PitchType } from "./tuning";
import {
  DEFAULT_STADIUM, FOUL_POLE_HEIGHT_M, GRANDSTAND, ROOF_Y_M, bonusBoards,
  deckHeightAt, floodlights, foulPolePos, grandstandFrontR, grandstandTopR,
  wallRadiusAt,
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
  /** Wall distance in feet at the spray angle, for unified points. */
  wallFt: number;
  /** Feet carried beyond that wall (0 inside the park). */
  beyondWallFt: number;
  /** Contact patch across the reticle: -1 left, 0 centre, +1 right. */
  contactPatch: number;
  /** Launch direction: degrees from centre field, negative = left field. */
  sprayDeg: number;
  /** Launch angle degrees. */
  launchDeg: number;
  /** Exit velocity mph, for the HUD. */
  exitMph: number;
  /** True when the simulated trajectory intersects any bonus board. */
  hitsJumbotron: boolean;
  /** Which board: 0 centre, 1 left, 2 right, -1 none. */
  boardIndex: number;
  /** True when the simulated trajectory smacks a floodlight head. */
  hitsFloodlight: boolean;
  /** Which floodlight (0..3), -1 none. */
  floodlightIndex: number;
  /** Highest point of the flight, feet — set by vertical contact. */
  apexFt: number;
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
  /** Closest fine-margin moment on this flight, if any: the ball
   *  passes within a few metres of the wall top / a board / a
   *  floodlight / a foul pole, so will-it-or-won't-it is genuinely
   *  in doubt until the last moment. Null on a clear-cut flight.
   *  This (and only this) earns the slow-mo ball cam. */
  fineMargin: { kind: "wall" | "board" | "floodlight" | "pole"; gapM: number; atRadialM: number } | null;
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
  if (ms < -85) return "Very early — driven toward the right-field line";
  if (ms < -25) return "Early — driven to right field";
  if (ms > 85) return "Very late — pushed toward the left-field line";
  return "Late — pushed to left field";
}

interface SimOutcome {
  fineMargin: SwingResult["fineMargin"];
  carryM: number;
  apexM: number;
  hitsJumbotron: boolean;
  boardIndex: number;
  hitsFloodlight: boolean;
  floodlightIndex: number;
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
  let boardIndex = -1;
  let hitsFloodlight = false;
  let floodlightIndex = -1;
  let hitsFoulPole = false;
  let hitsWall = false;
  let clearsWall = false;
  let fineMargin: SwingResult["fineMargin"] = null;
  const noteMargin = (kind: "wall" | "board" | "floodlight" | "pole", gapM: number, atRadialM: number) => {
    if (gapM < 4.2 && (!fineMargin || gapM < fineMargin.gapM)) {
      fineMargin = { kind, gapM, atRadialM };
    }
  };
  const { boards, lights } = targetsFor(stadium);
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
    // Fine-margin proximity: how close the flight passes to each
    // will-it-or-won't-it surface (wall top, boards, floodlights,
    // poles), measured along the actual trajectory.
    if (Math.abs(spray) <= 52 && radial > 40) {
      const wallR = wallRadiusAt(spray, stadium);
      const gap = Math.hypot(radial - wallR, f.y - stadium.wallHeightM);
      noteMargin("wall", gap, wallR);
    }
    for (const b of boards) {
      if (Math.abs(f.y - b.y) < 14 && radial > 60) {
        const frontR = grandstandTopR(spray, stadium) + 0.85;
        const along = Math.abs(spray - b.angleDeg) * DEG * radial;
        const gap = Math.hypot(
          Math.max(0, along - b.w / 2),
          Math.max(0, Math.abs(f.y - b.y) - b.h / 2),
          radial - frontR);
        noteMargin("board", gap, frontR);
      }
    }
    for (const l of lights) {
      if (radial > 55 && Math.abs(f.y - l.y) < 16) {
        const gap = Math.hypot(f.x - l.x, f.y - l.y, f.z - l.z)
          - Math.hypot(l.w, l.h) / 2;
        noteMargin("floodlight", gap, Math.hypot(l.x, l.z));
      }
    }
    if (Math.abs(spray) > 34 && radial > 55 && f.y < FOUL_POLE_HEIGHT_M + 4) {
      for (const side of [-1, 1] as const) {
        const pole = foulPolePos(stadium, side);
        const gap = Math.hypot(f.x - pole.x, f.z - pole.z) - 1.15;
        noteMargin("pole", gap, Math.hypot(pole.x, pole.z));
      }
    }
    const hitTarget = targetHit(prev, f, stadium);
    if (hitTarget?.kind === "board") { hitsJumbotron = true; boardIndex = hitTarget.index; break; }
    if (hitTarget?.kind === "floodlight") { hitsFloodlight = true; floodlightIndex = hitTarget.index; break; }
    if (f.y <= 0.1 && f.vy < 0) break;
    if (radial > 175) break;
  }
  // Projected carry: where it would land, even if a board/floodlight
  // stopped it.
  let carryM = Math.hypot(f.x, f.z);
  if (hitsJumbotron || hitsFloodlight) {
    let g = f;
    for (let i = 0; i < 240 * 4 && !(g.y <= 0.1 && g.vy < 0); i++) g = integrate(g, dt);
    carryM = Math.hypot(g.x, g.z);
  }
  return {
    fineMargin,
    carryM, apexM: apex, hitsJumbotron, boardIndex,
    hitsFloodlight, floodlightIndex, hitsFoulPole, hitsWall, clearsWall,
  };
}

export interface TargetHit {
  kind: "board" | "floodlight";
  index: number;
  /** Contact point + outward normal, for a proper bounce. */
  px: number; py: number; pz: number;
  nx: number; ny: number; nz: number;
}

/** Surface response per material: restitution (bounciness) and
 *  tangential friction kept through the bounce. The ball bounces off
 *  EVERYTHING it can touch — boards, floodlights, poles, wall,
 *  fascia, seats, roof, ground — each with its own feel, then rolls
 *  out. Nothing clips, nothing vanishes into geometry. */
export const SURFACES = {
  board: { restitution: 0.42, friction: 0.78 }, // LED screen face
  floodlight: { restitution: 0.55, friction: 0.7 }, // metal + lamp glass
  pole: { restitution: 0.5, friction: 0.75 }, // steel pole/wing
  wall: { restitution: 0.45, friction: 0.8 }, // padded outfield wall
  fascia: { restitution: 0.4, friction: 0.8 }, // padded grandstand front
  deck: { restitution: 0.27, friction: 0.5 }, // seats: deadens fast
  roof: { restitution: 0.36, friction: 0.62 },
  grass: { restitution: 0.44, friction: 0.68, rollDecel: 2.8 },
  dirt: { restitution: 0.54, friction: 0.74, rollDecel: 2.0 },
  track: { restitution: 0.5, friction: 0.72, rollDecel: 2.3 },
} as const;

/** Reflect velocity about a normal with restitution + friction. */
function bounceVelocity(
  f: FlightState, nx: number, ny: number, nz: number,
  surface: { restitution: number; friction: number },
): { vx: number; vy: number; vz: number } {
  const dot = f.vx * nx + f.vy * ny + f.vz * nz;
  if (dot >= 0) return { vx: f.vx, vy: f.vy, vz: f.vz };
  const tx = f.vx - dot * nx;
  const ty = f.vy - dot * ny;
  const tz = f.vz - dot * nz;
  const rn = -dot * surface.restitution;
  return {
    vx: tx * surface.friction + rn * nx,
    vy: ty * surface.friction + rn * ny,
    vz: tz * surface.friction + rn * nz,
  };
}

interface BoxHit {
  px: number; py: number; pz: number;
  nx: number; ny: number; nz: number;
}

/** Swept segment-vs-box intersection in the target's own frame (boards
 *  and floodlight heads face home plate at an angle). The whole step
 *  segment is tested, not just its endpoint, so a fast ball can never
 *  tunnel/clip through a board between frames — if the visible ball
 *  crosses the visible board face, the bonus registers. The box is
 *  padded by the ball's visual radius so edge grazes count too.
 *  Returns the entry point + face normal so the bounce is physical
 *  (top edge, side edge and face all deflect correctly). */
function segmentBoxHit(
  prev: FlightState, cur: FlightState,
  box: { x: number; y: number; z: number; w: number; h: number; depth: number },
): BoxHit | null {
  const yaw = Math.atan2(box.x, box.z);
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  const local = (f: FlightState) => {
    const dx = f.x - box.x;
    const dz = f.z - box.z;
    return {
      x: dx * cos - dz * sin,
      y: f.y - box.y,
      z: dx * sin + dz * cos,
    };
  };
  const a = local(prev);
  const b = local(cur);
  const pad = 0.28; // ball radius: a graze is a hit
  const half = { x: box.w / 2 + pad, y: box.h / 2 + pad, z: box.depth / 2 + pad };
  let tMin = 0;
  let tMax = 1;
  let hitAxis: "x" | "y" | "z" = "z";
  let hitSign = -1;
  for (const axis of ["x", "y", "z"] as const) {
    const d = b[axis] - a[axis];
    if (Math.abs(d) < 1e-9) {
      if (Math.abs(a[axis]) > half[axis]) return null;
    } else {
      let t1 = (-half[axis] - a[axis]) / d;
      let t2 = (half[axis] - a[axis]) / d;
      let sign = -1;
      if (t1 > t2) { [t1, t2] = [t2, t1]; sign = 1; }
      if (t1 > tMin) { tMin = t1; hitAxis = axis; hitSign = sign; }
      tMax = Math.min(tMax, t2);
      if (tMin > tMax) return null;
    }
  }
  const t = Math.max(0, Math.min(1, tMin));
  const lx = a.x + (b.x - a.x) * t;
  const ly = a.y + (b.y - a.y) * t;
  const lz = a.z + (b.z - a.z) * t;
  const ln = { x: 0, y: 0, z: 0 };
  ln[hitAxis] = hitSign;
  // Local -> world (inverse of the transform above).
  return {
    px: box.x + lx * cos + lz * sin,
    py: box.y + ly,
    pz: box.z - lx * sin + lz * cos,
    nx: ln.x * cos + ln.z * sin,
    ny: ln.y,
    nz: -ln.x * sin + ln.z * cos,
  };
}

// Board/floodlight geometry is static per park — cache it instead of
// allocating fresh lists on every 240 Hz substep.
const targetCache = new WeakMap<StadiumConfig, {
  boards: ReturnType<typeof bonusBoards>;
  lights: ReturnType<typeof floodlights>;
}>();
function targetsFor(stadium: StadiumConfig) {
  let t = targetCache.get(stadium);
  if (!t) {
    t = { boards: bonusBoards(stadium), lights: floodlights(stadium) };
    targetCache.set(stadium, t);
  }
  return t;
}

/** Swept test against a curved arc board: the face follows the
 *  grandstand roof edge (radius = grandstandTopR(angle) + ~1 m), so
 *  the hit test checks the segment against that arc slab — angle
 *  within the board's span, radius within the slab, height within
 *  the board — instead of a flat box whose ends floated off the
 *  stadium curve. Sub-sampled so a fast ball can't tunnel. */
function segmentArcBoardHit(
  prev: FlightState, cur: FlightState,
  b: ReturnType<typeof bonusBoards>[number], stadium: StadiumConfig,
): BoxHit | null {
  // Quick reject: nowhere near this board.
  if (cur.y < b.yBot - 1 || cur.y > b.yTop + 1) return null;
  if (Math.hypot(cur.x - b.x, cur.z - b.z) > b.w / 2 + 4 &&
      Math.hypot(prev.x - b.x, prev.z - b.z) > b.w / 2 + 4) return null;
  const pad = 0.28;
  const steps = 16;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const x = prev.x + (cur.x - prev.x) * t;
    const y = prev.y + (cur.y - prev.y) * t;
    const z = prev.z + (cur.z - prev.z) * t;
    if (y < b.yBot - pad || y > b.yTop + pad) continue;
    const deg = Math.atan2(x, z) / DEG;
    if (Math.abs(deg - b.angleDeg) > b.halfSpanDeg + 0.2) continue;
    const radial = Math.hypot(x, z);
    const frontR = grandstandTopR(deg, stadium) + 0.85;
    if (radial < frontR - pad || radial > frontR + b.depth + pad) continue;
    const rad = deg * DEG;
    // Dropping onto the top edge bounces up; face hits bounce home.
    const topHit = prev.y >= b.yTop && cur.vy < 0 && y > b.yTop - pad;
    return {
      px: x, py: y, pz: z,
      nx: topHit ? 0 : -Math.sin(rad),
      ny: topHit ? 1 : 0,
      nz: topHit ? 0 : -Math.cos(rad),
    };
  }
  return null;
}

function targetHit(prev: FlightState, cur: FlightState, stadium: StadiumConfig): TargetHit | null {
  const { boards, lights } = targetsFor(stadium);
  for (const b of boards) {
    const hit = segmentArcBoardHit(prev, cur, b, stadium);
    if (hit) return { kind: "board", index: b.index, ...hit };
  }
  for (const f of lights) {
    const hit = segmentBoxHit(prev, cur, f);
    if (hit) return { kind: "floodlight", index: f.index, ...hit };
  }
  return null;
}

/** Foul-pole wing box (the fair-side screen), shared by scoring and
 *  flight so the ball bounces off the visible wing, not through it. */
function poleWingBox(stadium: StadiumConfig, side: -1 | 1) {
  const pole = foulPolePos(stadium, side);
  return {
    x: pole.x - side * 0.55,
    y: FOUL_POLE_HEIGHT_M * 0.55,
    z: pole.z - 0.55,
    w: 0.95, h: FOUL_POLE_HEIGHT_M * 0.72, depth: 0.3,
  };
}

function poleHit(f: FlightState, stadium: StadiumConfig): boolean {
  if (f.y > FOUL_POLE_HEIGHT_M || f.y < 0) return false;
  for (const side of [-1, 1] as const) {
    const pole = foulPolePos(stadium, side);
    const dx = f.x - pole.x;
    const dz = f.z - pole.z;
    if (dx * dx + dz * dz <= 1.15 * 1.15) return true;
    if (segmentBoxHit(f, f, poleWingBox(stadium, side))) return true;
  }
  return false;
}

export function resolveSwing(input: SwingInput): SwingResult {
  const { aimX, aimY, timingSec, power, pitch } = input;
  // Control is intentionally not read here. It steadies the aim
  // reticle (less wobble in App.tsx); it does not enlarge the bat,
  // widen the timing window, or add distance. Power does distance.
  const stadium = input.stadium ?? DEFAULT_STADIUM;
  const rawDx = aimX - pitch.targetX; // reticle centre vs ball, horizontal
  const rawDy = aimY - pitch.targetY; // reticle centre vs ball, vertical
  const pull = pitch.type === "magnetball" ? 0.55 : 1;
  const dx = rawDx * pull;
  const dy = rawDy * pull;
  const bullseye = pitch.type === "targetball" &&
    Math.abs(rawDx) <= 0.09 && Math.abs(rawDy) <= 0.07;

  // Special balls bend the effective barrel a little; ordinary gear
  // does not. Assists are easier to square, risk balls tighter.
  const itemScale =
    pitch.type === "giantball" ? 1.45
    : pitch.type === "goldball" ? 1.28
    : pitch.type === "moonball" ? 1.22
    : pitch.type === "freezeball" ? 1.16
    : pitch.type === "doubleball" || pitch.type === "lifeball" ||
      pitch.type === "fireball" || pitch.type === "bombball" ? 1.1
    : pitch.type === "multiball" || pitch.type === "magnetball" ? 1.06
    : pitch.type === "targetball" ? 1.03
    : pitch.type === "ghostball" ? 0.94
    : pitch.type === "heavyball" ? 0.92
    : pitch.type === "twisterball" ? 0.88
    : pitch.type === "rocketball" ? 0.84
    : pitch.type === "tinyball" ? 0.68
    : 1;
  const timingWindow = SWING.timingWindowSec * clamp(itemScale, 0.78, 1.3);
  const timingMs = Math.round(timingSec * 1000);
  const timingLabel = timingLabelFor(timingSec);
  // Where timing puts contact across the band: early = right (+1),
  // apt = centre (0), late = left (-1).
  const timingPatch = clamp(-timingSec / timingWindow, -1, 1);
  // Alignment shifts the patch the other way: reticle right of the
  // ball means the ball meets the left/inner part of the band.
  // The alignment term is strong enough that where the ball meets
  // the band genuinely steers spray — side homers were near
  // impossible when only extreme timing could reach the alleys.
  const contactPatch = clamp(timingPatch - dx / (RETICLE.width / 2) * 0.72, -1, 1);

  const empty = {
    wallFt: Math.round(wallRadiusAt(0, stadium) * FT_PER_M),
    beyondWallFt: 0,
    contactPatch,
  };
  const whiff = (label: string): SwingResult => ({
    kind: "whiff", quality: 0, distanceFt: 0, ...empty,
    sprayDeg: 0, launchDeg: 0,
    exitMph: 0, hitsJumbotron: false, boardIndex: -1,
    hitsFloodlight: false, floodlightIndex: -1, apexFt: 0,
    hitsFoulPole: false, hitsWall: false,
    timingMs, timingLabel, label, pitchType: pitch.type,
    multiCount: 1, bullseye: false, fineMargin: null,
  });

  if (Math.abs(timingSec) > timingWindow) {
    return whiff(timingSec < 0 ? "Way early!" : "Way late!");
  }

  // Tapered rectangle contact. Height grows from the slimmer inner
  // edge to the taller outer (barrel) edge; dx is reticle-minus-
  // ball, so the ball's position across the reticle is -dx.
  const halfW = (RETICLE.width / 2) * itemScale;
  const across = clamp((-dx / halfW + 1) / 2, 0, 1); // 0 inner, 1 outer
  const heightHere = (RETICLE.innerHeight +
    (RETICLE.outerHeight - RETICLE.innerHeight) * across) * itemScale;
  const halfH = heightHere / 2;
  const normX = Math.abs(dx) / halfW;
  const normY = Math.abs(dy) / halfH;
  const inBand = normX <= 1 && normY <= 1;
  // Edge contact: with the timing right, a ball just outside the
  // band still meets the bat — it deflects off whichever edge it
  // clipped (top edge pops it up, bottom edge chops it down, the
  // barrel end pulls it down the line, the handle side jams it
  // the other way) and flies on real trajectory physics below.
  // Only a ball well clear of the band, or past a corner, misses.
  const fringe = normX <= 1.45 && normY <= 1.7 &&
    !(normX > 1.22 && normY > 1.22);
  if (!fringe) return whiff("Swing and a miss!");
  const edgeOut = Math.max(normX - 1, normY - 1, 0);
  // Which edge: ball right of the reticle (dx < 0) is the barrel
  // end; ball above it (dy < 0) clipped the top edge.
  const ballSideX = dx < 0 ? 1 : -1;
  const topEdge = !inBand && normY > 1 && dy < 0;
  const bottomEdge = !inBand && normY > 1 && dy > 0;
  const endEdge = !inBand && normY <= 1 && ballSideX > 0;
  const handleEdge = !inBand && normY <= 1 && ballSideX < 0;
  const edgeLabel = topEdge ? "Off the top edge!"
    : bottomEdge ? "Chopped off the bottom edge"
    : endEdge ? "Off the end of the bat!"
    : handleEdge ? "Jammed off the handle"
    : null;

  // Timing is the main quality lever, then centred alignment, then
  // vertical edge. A centred reticle swung at the edge of the timing
  // window is only a weak edge contact; apt timing in the sweet band
  // is what makes the magical carry.
  const timingScore = clamp(1 - 0.68 * Math.pow(Math.abs(timingSec) / timingWindow, 1.35), 0, 1);
  const alignScore = clamp(1 - 0.62 * Math.pow(normX, 1.6), 0, 1);
  const verticalScore = clamp(1 - 0.38 * Math.pow(normY, 1.7), 0, 1);
  const sweetBonus = Math.abs(dx) <= RETICLE.sweetHalfWidth && normY <= 0.55
    ? 0.07 : 0;
  const bandQuality = clamp(
    timingScore * 0.5 + alignScore * 0.32 + verticalScore * 0.18 + sweetBonus,
    0, 1,
  );
  // Edge contact is weak by nature, but apt timing still gets
  // something on it — a dribbler, a pop-up or a ball down the line
  // that can drop fair, never a canned foul.
  const quality = inBand ? bandQuality
    : clamp(0.16 + timingScore * 0.2 - edgeOut * 0.42, 0.04, 0.38);

  // Spray follows the contact patch: early/right, centred/straight,
  // late/left. Alignment nudges the same patch, so the read is one
  // coherent band rather than two competing systems.
  const lateFactor = clamp((timingSec - 0.055) / 0.085, 0, 1);
  const centred = Math.abs(timingSec) <= 0.025 && normX < 0.45 && normY < 0.6;
  let sprayDeg = clamp(
    contactPatch * 40 - pitch.targetX * 3
      + (Math.random() - 0.5) * (centred ? 0.7 : 2.4)
      + (Math.random() - 0.5) * 8 * lateFactor,
    -68, 68,
  );
  // Vertical edge decides height: reticle under the ball (dy < 0)
  // lifts it; reticle over the ball (dy > 0) chops a grounder.
  // Early contact lifts; late contact drops only gently — the old
  // symmetric drop killed left-field homers long before the
  // mirrored early swing stopped carrying to right.
  let launchDeg = clamp(
    27 - dy * 84 - (timingSec > 0 ? timingSec * 26 : timingSec * 52)
      + (quality - 0.62) * 5
      + (Math.random() - 0.5) * 1.6
      + (Math.random() - 0.5) * 7 * lateFactor,
    -7, 57,
  );
  if (!inBand) {
    // Deflection off the clipped edge. How far outside the band
    // the ball was sets how violent the deflection is; timing
    // still bends the spray through the contact patch.
    const scatter = (Math.random() - 0.5) * 7;
    if (topEdge) {
      // Under it: pops up and back, drifting toward the side the
      // ball clipped. A slight clip can still drop in fair.
      launchDeg = clamp(38 + (normY - 1) * 34 + scatter, 30, 64);
      sprayDeg = clamp(contactPatch * 30 +
        (normX > 1 ? ballSideX * (14 + (normX - 1) * 30) : 0) + scatter,
        -72, 72);
    } else if (bottomEdge) {
      // On top of it: chopped down into the dirt, sprayed by the
      // patch and the side it clipped.
      launchDeg = clamp(7 - (normY - 1) * 22 + scatter * 0.5, -9, 14);
      sprayDeg = clamp(contactPatch * 32 +
        (normX > 1 ? ballSideX * (16 + (normX - 1) * 32) : 0) + scatter,
        -72, 72);
    } else if (endEdge) {
      // Off the barrel end: pulled hard toward that line, height
      // from where it met the end (above centre lifts, below
      // centre chops).
      sprayDeg = clamp(33 + (normX - 1) * 42 + contactPatch * 8 + scatter, 18, 74);
      launchDeg = clamp(19 - dy * 46 + scatter * 0.6, -4, 44);
    } else if (handleEdge) {
      // Jammed on the handle side: squirts the other way, usually
      // popped up weakly.
      sprayDeg = clamp(-(33 + (normX - 1) * 42) + contactPatch * 8 + scatter, -74, -18);
      launchDeg = clamp(24 - dy * 40 + scatter * 0.6, 2, 50);
    }
  }

  const pitchMph = pitchSpeedMph(pitch);
  // Power purely buys bat speed, and therefore distance, but only
  // through timing/quality: a badly timed swing still dies, while
  // extra Power can carry a slightly imperfect one.
  const batSpeedMph = 71.6 + (power - 10) * 0.95;
  const itemExit =
    pitch.type === "heavyball"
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
    : pitch.type === "moonball" ? -2
    : 0;
  const multiCount = pitch.type === "multiball"
    ? (quality >= 0.88 ? 3 : quality >= 0.68 ? 2 : 1)
    : 1;
  const maxExit = batSpeedMph * 1.24 + pitchMph * 0.13 + itemExit;
  const timingBoost =
    (Math.abs(timingSec) <= 0.025 ? 3.2
      : Math.abs(timingSec) <= 0.05 ? 2.1
      : Math.abs(timingSec) <= 0.085 ? 0.6
      : Math.abs(timingSec) >= 0.115 ? -2.4 : 0) * alignScore;
  // Intentional alley timing keeps some carry if the reticle was
  // centred; it no longer rescues a merely early/late swing.
  const alleyBoost =
    Math.abs(timingSec) >= 0.045 && Math.abs(timingSec) <= 0.115 && alignScore > 0.8
      ? 3.5 : 0;
  const exitMph = clamp(
    (42 + Math.pow(quality, 1.22) * (maxExit - 42) + timingBoost + alleyBoost) *
      (inBand ? 1 : 0.84 - edgeOut * 0.22),
    28, 130,
  );

  const sim = simulate(exitMph, launchDeg, sprayDeg, stadium);
  const distanceFt = Math.round(clamp(sim.carryM * FT_PER_M, 8, 640));
  const wallFt = Math.round(wallRadiusAt(sprayDeg, stadium) * FT_PER_M);
  const beyondWallFt = Math.max(0, distanceFt - wallFt);
  const fair = Math.abs(sprayDeg) <= 45 || sim.hitsFoulPole;

  let kind: ContactKind;
  let label: string;
  if (!fair) {
    kind = "foul";
    label = quality < 0.22 ? "Foul tip" : "Foul ball";
  } else if (sim.hitsFloodlight) {
    kind = distanceFt >= SCORING.monsterFt ? "monster" : "homer";
    label = "OFF THE FLOODLIGHT!";
  } else if (sim.hitsJumbotron) {
    kind = distanceFt >= SCORING.monsterFt ? "monster" : "homer";
    label = sim.boardIndex === 0 ? "OFF THE BOARD!" : sim.boardIndex === 1 ? "OFF THE LEFT BOARD!" : "OFF THE RIGHT BOARD!";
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
  } else if (launchDeg > 46 && distanceFt < 240) {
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

  if (edgeLabel && kind !== "homer" && kind !== "monster") label = edgeLabel;
  if (bullseye && (kind === "homer" || kind === "monster")) label = "🎯 BULLSEYE!";
  else if (pitch.type === "multiball" && multiCount === 3 &&
    (kind === "homer" || kind === "monster")) label = "🔱 TRIPLE CRUSH!";
  else if (pitch.type === "heavyball" && (kind === "homer" || kind === "monster")) {
    label = "🪨 HEAVY — CRUSHED!";
  }

  return {
    kind, quality, distanceFt, wallFt, beyondWallFt, contactPatch,
    sprayDeg, launchDeg,
    // Exact (unrounded) so the animated flight retraces the scored
    // simulation precisely — board/pole edges are centimetre-sensitive.
    exitMph,
    hitsJumbotron: sim.hitsJumbotron,
    boardIndex: sim.boardIndex,
    hitsFloodlight: sim.hitsFloodlight,
    floodlightIndex: sim.floodlightIndex,
    apexFt: Math.round(sim.apexM * FT_PER_M),
    hitsFoulPole: sim.hitsFoulPole,
    hitsWall: sim.hitsWall,
    timingMs, timingLabel, label, pitchType: pitch.type,
    multiCount, bullseye, fineMargin: sim.fineMargin,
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

export type FlightEvent = "board" | "floodlight" | "pole" | "wall" | "ground" | "stands" | null;

export interface FlightState {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  landed: boolean;
  /** Collision that happened during the last step (consumed by the shell
   *  for sound/banner/particles; cleared on the next step). */
  event: FlightEvent;
  /** Board struck this step (0 centre, 1 left, 2 right), else -1. */
  eventBoardIndex: number;
  /** Floodlight struck this step (0..3), else -1. */
  eventFloodlightIndex: number;
  bounces: number;
  /** True while rolling on a support surface (ground/deck/roof). */
  rolling: boolean;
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
    landed: false, event: null, eventBoardIndex: -1, eventFloodlightIndex: -1, bounces: 0,
    rolling: false,
  };
}

/** Initial flight from a swing result; renderer integrates with stepFlight. */
export function launchFlight(r: SwingResult): FlightState {
  return launchFrom(r.exitMph, r.launchDeg, r.sprayDeg);
}

/** One integration step: gravity + quadratic drag + backspin lift. */
function integrate(f: FlightState, dt: number): FlightState {
  const speed = Math.hypot(f.vx, f.vy, f.vz);
  const dragK = 0.00485; // tuned so 100 mph @ 28° carries ~425 ft
  const liftK = 0.0021; // backspin Magnus lift, fades with speed
  const ax = -dragK * speed * f.vx;
  const ay = -9.81 - dragK * speed * f.vy + liftK * speed * Math.hypot(f.vx, f.vz);
  const az = -dragK * speed * f.vz;
  const vx = f.vx + ax * dt;
  const vy = f.vy + ay * dt;
  const vz = f.vz + az * dt;
  return {
    ...f,
    // Trapezoidal position update: exact under constant
    // acceleration, so vertical motion never gains/loses energy
    // to the integrator (explicit Euler lagged vy by a step).
    x: f.x + (f.vx + vx) * 0.5 * dt,
    y: f.y + (f.vy + vy) * 0.5 * dt,
    z: f.z + (f.vz + vz) * 0.5 * dt,
    vx, vy, vz,
    event: null,
    eventBoardIndex: -1,
    eventFloodlightIndex: -1,
  };
}

/* ------------------------------------------------------------------ */
/* Stadium collision: the ball bounces off EVERYTHING it can touch —  */
/* boards, floodlight heads + masts, foul poles + wings, outfield     */
/* wall (both faces + top cap), grandstand fascia, tier risers, seat  */
/* decks, roof (top + underside), side/behind-plate stands, backstop  */
/* net, foul-territory walls, dugouts, mound, pitcher, bases and the  */
/* ground — each surface with its own restitution/friction from      */
/* SURFACES, then rolls out with surface deceleration. Nothing clips  */
/* through geometry and nothing freezes mid-air in the seats.         */
/* ------------------------------------------------------------------ */

const BALL_R = 0.18;
type Surface = { restitution: number; friction: number; rollDecel?: number };

interface Support {
  /** Surface height (ball centre rests at y + BALL_R). */
  y: number;
  surface: Surface;
  event: FlightEvent;
  /** dy/dr: positive = rises away from home, so a rolling ball
   *  accelerates back toward the field. */
  slope: number;
  kind: "ground" | "deck" | "roof" | "cap" | "dugout" | "mound";
}

const lerpN = (a: number, b: number, t: number) => a + (b - a) * t;

/** Side-bowl profile, mirroring the renderer: radius eases from
 *  outfield-grandstand scale at 52° to behind-plate scale at 128°. */
function sideProfile(absDeg: number, cfg: StadiumConfig): { t: number; r: number } {
  const t = clamp((absDeg - 52) / 76, 0, 1);
  return { t, r: 17 + (grandstandFrontR(52, cfg) - 17) * Math.pow(1 - t, 3.2) };
}

function groundSupport(x: number, z: number, stadium: StadiumConfig): Support {
  const radial = Math.hypot(x, z);
  const spray = Math.atan2(x, z) / DEG;
  let surface: Surface = SURFACES.grass;
  if (Math.abs(spray) <= 54 && radial > wallRadiusAt(spray, stadium) - 6.5) {
    surface = SURFACES.track; // warning track
  } else if (
    radial < 4.4 || Math.hypot(x, z - 18.4) < 3.1 ||
    (z > -3.4 && z < 27.8 && Math.abs(Math.abs(x) - z) < 2.2) ||
    (Math.abs(x) < 17 && z > 9.6 && z < 15.2)
  ) {
    surface = SURFACES.dirt; // home circle, mound, basepaths, infield skin
  }
  return { y: 0, surface, event: "ground", slope: 0, kind: "ground" };
}

const DUGOUTS = [-1, 1].map((side) => {
  const cx = side * 18.5;
  const cz = 5.5;
  const r = Math.hypot(cx, cz);
  // Long axis tangent to the diamond, opening facing the field.
  const tx = -cz / r;
  const tz = cx / r;
  return {
    ax: cx - tx * 4.25, az: cz - tz * 4.25,
    bx: cx + tx * 4.25, bz: cz + tz * 4.25,
  };
});

function segmentDist(
  x: number, z: number, ax: number, az: number, bx: number, bz: number,
): { d: number; px: number; pz: number } {
  const abx = bx - ax;
  const abz = bz - az;
  const t = clamp(((x - ax) * abx + (z - az) * abz) / Math.max(1e-9, abx * abx + abz * abz), 0, 1);
  const px = ax + abx * t;
  const pz = az + abz * t;
  return { d: Math.hypot(x - px, z - pz), px, pz };
}

/** Every horizontal surface under a point, highest last. The caller
 *  picks the one the ball actually crossed from above. */
function supportsAt(x: number, z: number, stadium: StadiumConfig): Support[] {
  const out: Support[] = [groundSupport(x, z, stadium)];
  const radial = Math.hypot(x, z);
  const spray = Math.atan2(x, z) / DEG;
  const absSpray = Math.abs(spray);

  if (Math.hypot(x, z - 18.4) < 2.45) {
    out.push({ y: 0.33, surface: SURFACES.dirt, event: "ground", slope: 0, kind: "mound" });
  }
  for (const [bx, bz] of [[12.7, 12.7], [0, 25.4], [-12.7, 12.7]] as const) {
    if (Math.hypot(x - bx, z - bz) < 0.32) {
      out.push({ y: 0.11, surface: SURFACES.dirt, event: "ground", slope: 0, kind: "mound" });
    }
  }
  for (const d of DUGOUTS) {
    if (segmentDist(x, z, d.ax, d.az, d.bx, d.bz).d < 1.5) {
      out.push({ y: 2.71, surface: SURFACES.fascia, event: "wall", slope: 0, kind: "dugout" });
    }
  }
  // Outfield wall top cap.
  if (absSpray <= 52) {
    const wallR = wallRadiusAt(spray, stadium);
    if (radial > wallR - 0.12 && radial < wallR + 0.68) {
      out.push({
        y: stadium.wallHeightM + 0.05, surface: SURFACES.wall,
        event: "wall", slope: 0, kind: "cap",
      });
    }
  }
  // Solid apron between wall back and grandstand front (renderer
  // buildStadium draws the same slope): balls bounce on it instead
  // of falling into the old hollow trench.
  if (absSpray <= 58) {
    const wallR = wallRadiusAt(spray, stadium);
    const frontR = grandstandFrontR(spray, stadium) - 0.18;
    const apronR0 = wallR + 0.55;
    if (radial >= apronR0 && radial <= frontR) {
      const frac = (radial - apronR0) / Math.max(0.01, frontR - apronR0);
      const y0 = stadium.wallHeightM + 0.02;
      const y1 = 4.18;
      out.push({
        y: y0 + (y1 - y0) * frac,
        surface: SURFACES.deck,
        event: "stands",
        slope: (y1 - y0) / Math.max(0.01, frontR - apronR0),
        kind: "deck",
      });
    }
  }
  // Outfield grandstand deck + roof.
  if (absSpray <= 58) {
    const deckY = deckHeightAt(radial, spray, stadium);
    if (deckY !== null) {
      out.push({ y: deckY, surface: SURFACES.deck, event: "stands", slope: 0.48, kind: "deck" });
    }
    const topR = grandstandTopR(spray, stadium);
    if (radial > topR - 1.5 && radial < topR + 6) {
      const frac = (radial - (topR - 1.5)) / 7.5;
      out.push({
        y: ROOF_Y_M - 0.5 + frac * 0.8, surface: SURFACES.roof,
        event: "stands", slope: 0.11, kind: "roof",
      });
    }
  }
  // Side bowl deck + roof (foul territory).
  if (absSpray > 50 && absSpray < 132) {
    const { t, r: baseR } = sideProfile(absSpray, stadium);
    const rel = radial - baseR;
    if (rel >= 0 && rel <= GRANDSTAND.tiers * GRANDSTAND.tierDepthM) {
      const tier = Math.min(GRANDSTAND.tiers - 1, Math.floor(rel / GRANDSTAND.tierDepthM));
      const frac = (rel - tier * GRANDSTAND.tierDepthM) / GRANDSTAND.tierDepthM;
      const yBase = lerpN(
        GRANDSTAND.baseYM + tier * GRANDSTAND.tierRiseM,
        2.4 + Math.min(tier, 2) * 3.6 + (tier === 3 ? 3.2 : 0), t,
      );
      out.push({
        y: yBase + GRANDSTAND.deckFrontM +
          frac * (GRANDSTAND.deckBackM - GRANDSTAND.deckFrontM),
        surface: SURFACES.deck, event: "stands", slope: 0.48, kind: "deck",
      });
    }
    if (radial > baseR + 15.5 && radial < baseR + 22) {
      const frac = (radial - (baseR + 15.5)) / 6.5;
      out.push({
        y: lerpN(ROOF_Y_M - 0.5, 15.4, t) + frac * lerpN(0.8, 1.0, t),
        surface: SURFACES.roof, event: "stands", slope: 0.13, kind: "roof",
      });
    }
  }
  // Behind-plate tiers + roof.
  if (absSpray >= 118) {
    if (radial >= 17 && radial <= 39.5) {
      const tier = Math.min(2, Math.floor((radial - 17) / 7.5));
      const frac = clamp((radial - 17 - tier * 7.5) / 7.5, 0, 1);
      out.push({
        y: 2.4 + tier * 3.6 + 2.6 + frac * 2.4,
        surface: SURFACES.deck, event: "stands", slope: 0.32, kind: "deck",
      });
    }
    if (radial > 38 && radial < 46) {
      out.push({
        y: 15.4 + ((radial - 38) / 8) * 1.0,
        surface: SURFACES.roof, event: "stands", slope: 0.13, kind: "roof",
      });
    }
  }
  return out;
}

/** Outer edge of the bowl at an angle — beyond it (and dropping) the
 *  ball has left the park and play ends out of sight. */
function bowlOuterR(absSpray: number, spray: number, stadium: StadiumConfig): number {
  if (absSpray <= 58) return grandstandTopR(spray, stadium) + 6;
  if (absSpray < 132) return sideProfile(absSpray, stadium).r + 22;
  return 46;
}

interface Collision {
  state: FlightState;
  event: FlightEvent;
  boardIndex: number;
  floodlightIndex: number;
}

const collide = (
  state: FlightState, event: FlightEvent,
  boardIndex = -1, floodlightIndex = -1,
): Collision => ({ state: { ...state, rolling: false, bounces: state.bounces + 1 }, event, boardIndex, floodlightIndex });

/** Vertical curved surface (wall / fascia / riser / net): crossing
 *  its radius in either direction, within its height band, bounces. */
function arcCollision(
  prev: FlightState, cur: FlightState,
  radiusAt: (sprayDeg: number) => number,
  yLo: number, yHi: number, surface: Surface, event: FlightEvent,
  sprayOk: (absSpray: number) => boolean,
): Collision | null {
  const spray = Math.atan2(cur.x, cur.z) / DEG;
  if (!sprayOk(Math.abs(spray))) return null;
  const prevSpray = Math.atan2(prev.x, prev.z) / DEG;
  const prevRadial = Math.hypot(prev.x, prev.z);
  const radial = Math.hypot(cur.x, cur.z);
  if (radial < 0.001) return null;
  const dPrev = prevRadial - radiusAt(prevSpray);
  const dCur = radial - radiusAt(spray);
  if (dPrev === 0 || dCur === 0 || Math.sign(dPrev) === Math.sign(dCur)) return null;
  const t = Math.abs(dPrev) / (Math.abs(dPrev) + Math.abs(dCur));
  const yCross = prev.y + (cur.y - prev.y) * t;
  if (yCross < yLo - BALL_R || yCross > yHi + BALL_R * 0.4) return null;
  const outward = dCur > 0;
  const rx = cur.x / radial;
  const rz = cur.z / radial;
  const nx = outward ? -rx : rx;
  const nz = outward ? -rz : rz;
  if (cur.vx * nx + cur.vz * nz >= 0) return null; // already separating
  const r = radiusAt(spray) + (outward ? -(BALL_R + 0.02) : BALL_R + 0.02);
  const v = bounceVelocity(cur, nx, 0, nz, surface);
  return collide({ ...cur, x: rx * r, y: yCross, z: rz * r, ...v }, event);
}

/** Straight vertical wall segment (foul-territory wall, dugout face). */
function segmentCollision(
  prev: FlightState, cur: FlightState,
  ax: number, az: number, bx: number, bz: number,
  halfThick: number, height: number, surface: Surface, event: FlightEvent,
): Collision | null {
  if (cur.y > height + BALL_R) return null;
  if (prev.y >= height + BALL_R - 0.05 && cur.vy < 0) return null; // landing on top
  const { d, px, pz } = segmentDist(cur.x, cur.z, ax, az, bx, bz);
  if (d >= halfThick + BALL_R) return null;
  let nx = cur.x - px;
  let nz = cur.z - pz;
  const len = Math.hypot(nx, nz);
  if (len < 0.001) {
    // Dead centre: push back the way it came.
    const pd = segmentDist(prev.x, prev.z, ax, az, bx, bz);
    nx = prev.x - pd.px;
    nz = prev.z - pd.pz;
    const pl = Math.max(0.001, Math.hypot(nx, nz));
    nx /= pl; nz /= pl;
  } else {
    nx /= len; nz /= len;
  }
  if (cur.vx * nx + cur.vz * nz >= 0 && d > halfThick) return null;
  const v = bounceVelocity(cur, nx, 0, nz, surface);
  return collide({
    ...cur,
    x: px + nx * (halfThick + BALL_R + 0.01),
    z: pz + nz * (halfThick + BALL_R + 0.01),
    ...v,
  }, event);
}

/** Vertical cylinder (foul pole, floodlight mast, pitcher, mound side). */
function cylinderCollision(
  prev: FlightState, cur: FlightState,
  cx: number, cz: number, radius: number, height: number,
  surface: Surface, event: FlightEvent,
): Collision | null {
  if (cur.y > height + BALL_R || cur.y < -BALL_R) return null;
  if (prev.y >= height + BALL_R - 0.05 && cur.vy < 0) return null; // landing on top
  const dx = cur.x - cx;
  const dz = cur.z - cz;
  const d = Math.hypot(dx, dz);
  if (d >= radius + BALL_R) return null;
  let nx = dx;
  let nz = dz;
  if (d < 0.001) {
    nx = prev.x - cx;
    nz = prev.z - cz;
    const pl = Math.max(0.001, Math.hypot(nx, nz));
    nx /= pl; nz /= pl;
  } else {
    nx /= d; nz /= d;
  }
  if (cur.vx * nx + cur.vz * nz >= 0 && d > radius) return null;
  const v = bounceVelocity(cur, nx, 0, nz, surface);
  return collide({
    ...cur,
    x: cx + nx * (radius + BALL_R + 0.01),
    z: cz + nz * (radius + BALL_R + 0.01),
    ...v,
  }, event);
}

/** Landing on (or under) a horizontal support: bounce if the impact
 *  is lively, otherwise settle into a roll. */
function supportCollision(
  prev: FlightState, cur: FlightState, stadium: StadiumConfig,
): Collision | null {
  const supports = supportsAt(cur.x, cur.z, stadium);
  // Roof/dugout underside: rising into it bonks back down.
  for (const s of supports) {
    if ((s.kind === "roof" || s.kind === "dugout") && cur.vy > 0 &&
      prev.y <= s.y - BALL_R && cur.y > s.y - BALL_R) {
      const v = bounceVelocity(cur, 0, -1, 0, s.surface);
      return collide({ ...cur, y: s.y - BALL_R - 0.02, ...v }, s.event);
    }
  }
  if (cur.vy > 0.5) return null;
  let best: Support | null = null;
  for (const s of supports) {
    if (prev.y >= s.y + BALL_R - 0.1 && cur.y <= s.y + BALL_R) {
      if (!best || s.y > best.y) best = s;
    }
  }
  if (!best) return null;
  const impact = -cur.vy;
  const radial = Math.max(0.001, Math.hypot(cur.x, cur.z));
  // Surface normal tilts toward home on a deck/roof slope.
  const tilt = best.slope;
  const inv = 1 / Math.hypot(tilt, 1);
  const nx = (-cur.x / radial) * tilt * inv;
  const nz = (-cur.z / radial) * tilt * inv;
  const ny = inv;
  const settleImpact =
    best.kind === "deck" ? 3.0 : best.kind === "roof" ? 2.4 : 2.0;
  if (impact > settleImpact) {
    const v = bounceVelocity(cur, nx, ny, nz, best.surface);
    return collide({ ...cur, y: best.y + BALL_R, ...v }, best.event);
  }
  // Settle into a roll: kill the vertical, scrub a little speed.
  return {
    state: {
      ...cur, y: best.y + BALL_R, vy: 0,
      vx: cur.vx * 0.92, vz: cur.vz * 0.92, rolling: true,
    },
    event: best.event, boardIndex: -1, floodlightIndex: -1,
  };
}

/** One rolling substep on the current support. Returns null when the
 *  ball rolls off an edge and should fall under gravity instead. */
function rollStep(cur: FlightState, h: number, stadium: StadiumConfig): FlightState | null {
  const supports = supportsAt(cur.x, cur.z, stadium);
  let support: Support | null = null;
  for (const s of supports) {
    if (s.y + BALL_R <= cur.y + 0.35 && (!support || s.y > support.y)) support = s;
  }
  if (!support || cur.y > support.y + BALL_R + 0.35) return null;

  const radial = Math.max(0.001, Math.hypot(cur.x, cur.z));
  const rx = cur.x / radial;
  const rz = cur.z / radial;
  // Slope pulls a deck/roof roller back toward the field.
  let vx = cur.vx - rx * support.slope * 9.81 * h;
  let vz = cur.vz - rz * support.slope * 9.81 * h;
  // Seats grab the ball: deck roll resistance beats the slope pull,
  // so a roller settles among the seats instead of trundling down
  // every tier. Roof rollers likewise die out on the rim.
  const decel = support.surface.rollDecel ??
    (support.kind === "deck" ? 2.6 : support.kind === "roof" ? 1.8 : 2.4);
  const speed = Math.hypot(vx, vz);
  const slopeAccel = support.slope * 9.81;
  if (speed < 0.55 && slopeAccel <= decel) {
    return { ...cur, vx: 0, vy: 0, vz: 0, y: support.y + BALL_R, landed: true, rolling: false };
  }
  if (speed > 0.001) {
    const ns = Math.max(0, speed - decel * h);
    vx *= ns / speed;
    vz *= ns / speed;
  }
  const nx = cur.x + vx * h;
  const nz = cur.z + vz * h;
  const nextSupports = supportsAt(nx, nz, stadium);
  let next: Support | null = null;
  for (const s of nextSupports) {
    if (s.y + BALL_R <= cur.y + 0.35 && (!next || s.y > next.y)) next = s;
  }
  if (!next || next.y < support.y - 0.45) {
    // Rolled off a tier edge / deck front / wall cap: fall.
    return { ...cur, x: nx, z: nz, vx, vy: 0, vz, rolling: false };
  }
  if (next.y > support.y + 0.3) {
    // Rolled into a tier riser: bounce back down the deck.
    const v = bounceVelocity({ ...cur, vx, vz }, -rx, 0, -rz, SURFACES.deck);
    return { ...cur, ...v, vy: Math.abs(v.vy) + 0.6, rolling: false, bounces: cur.bounces + 1 };
  }
  return { ...cur, x: nx, z: nz, y: next.y + BALL_R, vx, vy: 0, vz, rolling: true };
}

/**
 * Advance the animated flight with full stadium collisions (see the
 * banner above). Sub-stepped at 240 Hz so fast balls can't tunnel
 * through boards, poles or walls; scored target hits and animated
 * deflections come from the same swept tests.
 */
export function stepFlight(f: FlightState, dt: number, stadium: StadiumConfig = DEFAULT_STADIUM): FlightState {
  if (f.landed) return { ...f, event: null, eventBoardIndex: -1, eventFloodlightIndex: -1 };
  let cur: FlightState = { ...f, event: null, eventBoardIndex: -1, eventFloodlightIndex: -1 };
  // First collision this step wins the feedback slot, except that a
  // board/floodlight/pole clang outranks a ground/wall thud.
  let stepEvent: FlightEvent = null;
  let stepBoardIndex = -1;
  let stepFloodlightIndex = -1;
  const record = (c: Collision) => {
    const rank = (e: FlightEvent) =>
      e === "board" || e === "floodlight" ? 3 : e === "pole" ? 2 : e ? 1 : 0;
    if (rank(c.event) > rank(stepEvent)) {
      stepEvent = c.event;
      stepBoardIndex = c.boardIndex;
      stepFloodlightIndex = c.floodlightIndex;
    }
  };
  const steps = Math.max(1, Math.ceil(dt / (1 / 240)));
  const h = dt / steps;

  for (let i = 0; i < steps; i++) {
    const prev = cur;
    if (cur.rolling) {
      const rolled = rollStep(cur, h, stadium);
      cur = rolled ?? integrate({ ...cur, rolling: false }, h);
      if (cur.landed) break;
    } else {
      cur = integrate(cur, h);
    }
    const spray = Math.atan2(cur.x, cur.z) / DEG;
    const absSpray = Math.abs(spray);
    const radial = Math.hypot(cur.x, cur.z);

    // 1) Bonus boards + floodlight heads: swept box, physical bounce
    //    off whichever face (front/top/side) was struck.
    const hitTarget = targetHit(prev, cur, stadium);
    if (hitTarget) {
      const surface = hitTarget.kind === "board" ? SURFACES.board : SURFACES.floodlight;
      const v = bounceVelocity(cur, hitTarget.nx, hitTarget.ny, hitTarget.nz, surface);
      const c = collide({
        ...cur,
        x: hitTarget.px + hitTarget.nx * (BALL_R + 0.03),
        y: hitTarget.py + hitTarget.ny * (BALL_R + 0.03),
        z: hitTarget.pz + hitTarget.nz * (BALL_R + 0.03),
        ...v,
      }, hitTarget.kind,
      hitTarget.kind === "board" ? hitTarget.index : -1,
      hitTarget.kind === "floodlight" ? hitTarget.index : -1);
      cur = c.state;
      record(c);
      continue;
    }

    // 2) Foul poles + wings, floodlight masts, pitcher, mound side.
    let c: Collision | null = null;
    for (const side of [-1, 1] as const) {
      const wing = segmentBoxHit(prev, cur, poleWingBox(stadium, side));
      if (wing) {
        const v = bounceVelocity(cur, wing.nx, wing.ny, wing.nz, SURFACES.pole);
        c = collide({
          ...cur,
          x: wing.px + wing.nx * (BALL_R + 0.03),
          y: wing.py + wing.ny * (BALL_R + 0.03),
          z: wing.pz + wing.nz * (BALL_R + 0.03),
          ...v,
        }, "pole");
        break;
      }
      const pole = foulPolePos(stadium, side);
      c = cylinderCollision(prev, cur, pole.x, pole.z, 0.85, FOUL_POLE_HEIGHT_M, SURFACES.pole, "pole");
      if (c) break;
    }
    if (!c) {
      for (const light of targetsFor(stadium).lights) {
        c = cylinderCollision(
          prev, cur, light.x, light.z, 0.55,
          light.y - light.h / 2, SURFACES.pole, "pole",
        );
        if (c) break;
      }
    }
    if (!c) c = cylinderCollision(prev, cur, 0, 17.1, 0.48, 2.05, SURFACES.deck, "wall");
    if (!c && cur.y < 0.33 + BALL_R) {
      c = cylinderCollision(prev, cur, 0, 18.4, 2.45, 0.33, SURFACES.dirt, "ground");
    }
    if (c) { cur = c.state; record(c); continue; }

    // 3) Straight walls: foul-territory walls + dugout faces.
    for (const side of [-1, 1] as const) {
      const pole = foulPolePos(stadium, side);
      c = segmentCollision(
        prev, cur, side * 21, 1.5, pole.x, pole.z,
        0.18, 1.15, SURFACES.wall, "wall",
      );
      if (c) break;
    }
    if (!c) {
      for (const d of DUGOUTS) {
        c = segmentCollision(prev, cur, d.ax, d.az, d.bx, d.bz, 1.5, 2.71, SURFACES.fascia, "wall");
        if (c) break;
      }
    }
    if (c) { cur = c.state; record(c); continue; }

    // 4) Curved vertical surfaces.
    const arcs: Collision | null =
      // Outfield wall, both faces, below the top rail.
      arcCollision(prev, cur, (deg) => wallRadiusAt(deg, stadium),
        0, stadium.wallHeightM, SURFACES.wall, "wall", (a) => a <= 52) ??
      // Grandstand front (fascia + under-stand face).
      arcCollision(prev, cur, (deg) => grandstandFrontR(deg, stadium),
        0, GRANDSTAND.baseYM + GRANDSTAND.deckFrontM, SURFACES.fascia, "wall", (a) => a <= 58) ??
      // Tier risers.
      [1, 2, 3].reduce<Collision | null>((found, tier) => found ??
        arcCollision(prev, cur,
          (deg) => grandstandFrontR(deg, stadium) + tier * GRANDSTAND.tierDepthM,
          GRANDSTAND.baseYM + (tier - 1) * GRANDSTAND.tierRiseM + GRANDSTAND.deckBackM,
          GRANDSTAND.baseYM + tier * GRANDSTAND.tierRiseM + GRANDSTAND.deckFrontM,
          SURFACES.deck, "stands", (a) => a <= 58), null) ??
      // Roof front edge.
      arcCollision(prev, cur, (deg) => grandstandTopR(deg, stadium) - 1.5,
        ROOF_Y_M - 0.9, ROOF_Y_M - 0.3, SURFACES.roof, "stands", (a) => a <= 58) ??
      // Side-bowl front + risers + roof edge.
      arcCollision(prev, cur, (deg) => sideProfile(Math.abs(deg), stadium).r,
        0, 6.1, SURFACES.fascia, "wall", (a) => a > 50 && a < 132) ??
      [1, 2, 3].reduce<Collision | null>((found, tier) => found ??
        arcCollision(prev, cur,
          (deg) => sideProfile(Math.abs(deg), stadium).r + tier * GRANDSTAND.tierDepthM,
          5.5 + tier * 2.6, 8.6 + tier * 2.9,
          SURFACES.deck, "stands", (a) => a > 50 && a < 132), null) ??
      arcCollision(prev, cur, (deg) => sideProfile(Math.abs(deg), stadium).r + 15.5,
        13.8, 16.4, SURFACES.roof, "stands", (a) => a > 50 && a < 132) ??
      // Behind-plate front + fascia.
      arcCollision(prev, cur, () => 17, 0, 5.0, SURFACES.fascia, "wall", (a) => a >= 118) ??
      arcCollision(prev, cur, () => 16.7, 4.4, 6.1, SURFACES.fascia, "wall", (a) => a >= 118) ??
      // Backstop padded wall + netting (deadens the ball).
      arcCollision(prev, cur, () => 10.8, 0, 1.15, SURFACES.fascia, "wall", (a) => a >= 112) ??
      arcCollision(prev, cur, () => 11.5, 1.1, 7.4, SURFACES.deck, "wall", (a) => a >= 112);
    if (arcs) { cur = arcs.state; record(arcs); continue; }

    // 5) Dome shell (Neon Dome): sloped translucent roof over the
    //    outfield — a monster shot bonks off it back into the park.
    if (stadium.palette.dome && absSpray <= 62 && cur.y > ROOF_Y_M + 0.9) {
      const topR = grandstandTopR(spray, stadium);
      const shellR = (y: number) =>
        topR + 12 - (y - (ROOF_Y_M + 0.9)) * 0.81;
      const dPrev = Math.hypot(prev.x, prev.z) - shellR(prev.y);
      const dCur = radial - shellR(cur.y);
      if (dPrev < 0 && dCur >= 0) {
        const rx = radial > 0.001 ? cur.x / radial : 0;
        const rz = radial > 0.001 ? cur.z / radial : 1;
        const inv = 1 / Math.hypot(1, 0.81);
        const v = bounceVelocity(cur, -rx * inv, -0.81 * inv, -rz * inv, SURFACES.roof);
        c = collide({ ...cur, ...v }, "stands");
        cur = c.state;
        record(c);
        continue;
      }
    }

    // 6) Horizontal supports: bounce or settle into a roll.
    if (!cur.rolling) {
      const s = supportCollision(prev, cur, stadium);
      if (s) { cur = s.state; record(s); continue; }
    }

    // Left the bowl and dropping out of sight behind it: play ends.
    if (radial > bowlOuterR(absSpray, spray, stadium) + 3 &&
      cur.y < ROOF_Y_M && cur.vy < 0) {
      cur = { ...cur, landed: true, rolling: false, vx: 0, vy: 0, vz: 0 };
      break;
    }
    if (radial > 195 || cur.bounces > 80) {
      cur = { ...cur, landed: true, rolling: false };
      break;
    }
  }
  return { ...cur, event: stepEvent, eventBoardIndex: stepBoardIndex, eventFloodlightIndex: stepFloodlightIndex };
}

/** Which third of the park a spray angle lands in: -1 left, 0 centre, 1 right. */
export function sprayZone(sprayDeg: number): -1 | 0 | 1 {
  return sprayDeg < -16 ? -1 : sprayDeg > 16 ? 1 : 0;
}

export const isHomer = (k: ContactKind) => k === "homer" || k === "monster";
export type { PitchType };
