// Three.js WebGL renderer — the presentation layer only.
// Pure logic (physics, pitches, modes, catalog) knows nothing about this
// file; this layer only draws what the logic decides.
//
// World mapping: logic space is metres with home plate at the origin and
// +z toward centre field, x negative = left field. Three.js space flips z
// (outfield toward -z). Beyond the infield the stadium shell is compressed
// (see `vis`) — the arcade scale cheat the original used: hero batter in
// the foreground, readable pitcher/boards/crowd, logic distances untouched.
//
// Characters are joint-driven: a pose is joint positions + a bat grip point
// and direction. Hands are placed ON the bat handle by construction and
// elbows/knees are solved with two-bone IK, so the batter is visibly
// gripping the bat in stance, load, contact and follow-through, and the
// barrel sweeps through the tapered reticle at contact.

import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { FIELD, PITCH_BOX, RETICLE } from "./tuning";
import { zoneToMetres } from "./physics";
import {
  DEFAULT_STADIUM, FOUL_POLE_HEIGHT_M, GRANDSTAND, MARKER_ANGLES, ROOF_Y_M,
  bonusBoards, floodlights, foulPolePos, grandstandFrontR, grandstandTopR,
  markerFeet, wallRadiusAt, type StadiumConfig,
} from "./stadiums";
import { BRANDS, brandById, drawBrandMark, type Brand } from "./brands";
import {
  chibiPose, freezeStatic, wristOffsetDir,
  type JointPose, type Look,
} from "./character";
import {
  PlayerModel, loadCrowdFan, loadPlayerTemplate,
  type FanPart, type PlayerTemplate,
} from "./playerModel";
import {
  ballTexture, batTexture, canvasTexture, dirtTexture, drawBrandPanel,
  glowTexture, grassTexture, markerTexture, patternTexture, shadowTexture,
} from "./textures";

export type { Look } from "./character";
import type { Delivery } from "./pitchers";
import type { ReplayCam } from "./critical";

export interface Particle {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  life: number; maxLife: number; color: string; size: number; gravity: number;
  /** Spark-star rotation + spin (rad, rad/s) for the point shader. */
  angle: number; spin: number;
}

// Authored GLB player is 1.88 m; pose targets are authored in that
// model's space, so group scale is ~1 (batter a touch smaller so he
// frames like the hero renders, pitcher full size on the mound).
const BATTER_SCALE = 0.96;
const PITCHER_SCALE = 1.0;
const GROUND_Y = 0.03;
const PODIUM_Y = 0.14;
const MOUND_Y = 0.338;

export type CameraMode =
  | "menu" | "batting" | "flight" | "replay" | "customize" | "grip"
  // Playtest capture framings (pose-freeze frame sequences): batter
  // profile + over-shoulder, pitcher profile + batter's-eye front.
  | "captureBatterSide" | "captureBatterBack"
  | "capturePitcherSide" | "capturePitcherFront"
  | "captureBatterFront" | "captureCrowd" | "captureScale";

export interface SceneState {
  look: Look;
  camera: CameraMode;
  time: number;
  aimX: number; aimY: number; showReticle: boolean;
  /** Ball in zone units + z metres (logic space), or null. */
  pitchBall: { x: number; y: number; z: number } | null;
  /** Windup: the ball rides in the pitcher's throwing hand until
   *  release — never parked floating at the release point. */
  ballInHand: boolean;
  pitchType: string | null;
  /** 0..1 progress of the pitch toward the plate (camera anticipation). */
  pitchT: number;
  /** Where the pitch will cross the plate, zone units (reticle lock colour). */
  targetX: number; targetY: number;
  flightBall: { x: number; y: number; z: number } | null;
  trail: { x: number; y: number; z: number }[];
  /** Seconds since swing start, -1 idle. Contact lands ~0.075 s in. */
  swingT: number;
  /** Seconds since windup start (release at 0.85), -1 idle. */
  pitcherT: number;
  /** Called shot direction for the marker + bat point, or null. */
  calledShot: -1 | 0 | 1 | null;
  pointing: boolean;
  particles: Particle[];
  shake: number;
  /** 0..1 impact flashes for board / pole hits. */
  boardFlash: number;
  /** Which board is flashing: 0 centre, 1 left, 2 right, -1 none. */
  boardFlashIndex: number;
  /** 0..1 impact flash for a floodlight-head hit. */
  floodlightFlash: number;
  /** Which floodlight is flashing (0..3), -1 none. */
  floodlightFlashIndex: number;
  /** Flight camera tracks this ball (critical homers only, after
   *  the director replay). */
  trackBall: boolean;
  /** Ordinary hit: batting camera pans toward the ball so the
   *  landing spot is seen, then holds ~0.5 s before the next pitch. */
  followBall: boolean;
  /** Where the ball touched down (logic metres), for the landing
   *  ring; null until touchdown. */
  /** Touchdown spot — camera settle target only (no ring/ripple). */
  landingSpot: { x: number; y: number; z: number } | null;
  /** Keeper (catcher) behind the plate. gloveX/gloveY in zone
   *  units; catch = mitt recoil envelope; toss unused (-1);
   *  rise 0 = deep crouch, 1 = standing between pitches. */
  keeper: {
    show: boolean; gloveX: number; gloveY: number;
    catch: number; toss: number; rise: number;
  };
  /** CPU slugger PiP (Duel/Career): swingT -1 idle waggle, else
   *  0..1 through his swing; ball flight shown in the mini scene. */
  cpuPip: {
    show: boolean; look: Look; hand: "R" | "L";
    swingT: number;
    /** 0..1 load/coil while his pitch is on its way in. */
    coil: number;
    ball: { kind: "pitch" | "homer" | "hit" | "whiff" | "frozen"; t: number } | null;
  };
  poleFlash: number;
  /** 0..1 contact flash at the plate, scaled by contact quality. */
  contactFlash: number;
  /** Which park to dress (geometry + palette). */
  stadium: StadiumConfig;
  /** Replay director shot index 0..3 within the active package;
   *  -1 when not replaying. */
  replayShot: number;
  /** Camera framing for the current replay shot (critical.ts packages). */
  replayCam: ReplayCam;
  /** Who's on the mound: uniform look, throwing hand, delivery style. */
  pitcherLook: Look;
  pitcherHand: "R" | "L";
  pitcherDelivery: Delivery;
  /** Release height in metres (sidearm slot = low). */
  releaseYM: number;
  /** Seconds since the replay started (real time). */
  replayT: number;
  /** Seconds since the current replay shot cut in. */
  replayShotT: number;
  /** Duration of the current replay shot (finale shots run longer). */
  replayShotDur: number;
  /** Customize preview orbit (radians) + zoom multiplier + pan (m). */
  customizeOrbit: number;
  /** Customize camera polar tilt (radians, clamped in the camera). */
  customizePolar: number;
  customizeZoom: number;
  customizePanX: number;
  customizePanY: number;
  /** Which side of the plate the batter stands on. */
  batterHand: "R" | "L";
  /** Current HR streak — combo tiers ignite the bat. */
  combo: number;
  /** Elemental aura from gear sets / bat design. */
  element: "fire" | "lightning" | "ice" | "gold" | "none";
  /** 0..1 how full the stands are (Training sparse, Arcade/Duel full). */
  crowdDensity: number;
  /** Multi ball: balls barrelled (flight decoys), 1 otherwise. */
  multiCount: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const UP = new THREE.Vector3(0, 1, 0);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);
const easeIn = (t: number) => t * t * t;
const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
const easeInQuart = (t: number) => t * t * t * t;
const easeOutQuint = (t: number) => 1 - Math.pow(1 - t, 5);
const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const smootherstep = (t: number) => { const x = clamp(t, 0, 1); return x * x * x * (x * (x * 6 - 15) + 10); };
const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Logic metres -> three.js, with the outfield compressed toward home so
 *  the stadium reads at arcade scale. Identity inside the infield. */
/** Radial compression curve: slope 1 at home, easing smoothly to
 *  0.74 in the deep outfield. The old piecewise-linear version
 *  (slope 1 inside 7 m, 0.74 outside) dropped the ball's presented
 *  horizontal speed 26% in a single frame at r=7 while vertical
 *  speed was untouched — the arc kinked upward feet higher than
 *  its line, a phantom vertical acceleration. tanh keeps the
 *  derivative continuous everywhere, so presented velocity and
 *  acceleration are smooth through every phase of flight. */
function visRadius(r: number): number {
  return 0.74 * r + 0.26 * 7 * Math.tanh(r / 7);
}

function vis(x: number, y: number, z: number): THREE.Vector3 {
  const r = Math.hypot(x, z);
  // Arcade scale cheat: home plate stays true, the mound pulls in
  // so the pitcher reads, and the shell compresses so the
  // boards/crowd fill the frame like the original instead of
  // shrinking into a distant diorama.
  const scale = r < 1e-6 ? 1 : visRadius(r) / r;
  // Height is NOT compressed: the old y-squash that grew with radius
  // bent the presented arc (ball visibly kinked as it travelled).
  return new THREE.Vector3(x * scale, y, -z * scale);
}

/** Horizontal scale `vis` applies at a logic radius. Fixed-size
 *  structures out there (boards, floodlight heads) must be built at
 *  physics size × this scale, or they render wider than the physics
 *  footprint and the ball visibly clips through their edges. */
function visScale(r: number): number {
  return r < 1e-6 ? 1 : visRadius(r) / r;
}

function std(color: string, roughness = 0.75, metalness = 0): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness });
}

/* ------------------------------------------------------------------ */
/* Poses — joint positions in three.js space. Batter stands left of the
   plate (right-handed), pitcher local to the mound. facing is an angle
   in the XZ plane: 0 = +X (first-base side), -PI/2 = pitcher, +PI/2 =
   camera. The bat is a grip point + direction; hands derive from it.   */
/* ------------------------------------------------------------------ */

/** Anatomical guard on every bat pose: the wrist targets derived from
 *  the grip must sit within a real arm's reach of the shoulders —
 *  neither stretched straight past reach (front arm) nor folded
 *  double against the shoulder (rear arm). Model arm: upper 0.314 +
 *  forearm 0.271; elbow flexion stays roughly 35°–125° inside
 *  [0.34, 0.545]. If a pose violates it, the grip (and with it the
 *  bat and gloves, which anchor to the same point) slides the
 *  minimum distance back inside the limits. This is the fix for the
 *  impossible idle hold: the old grip put the left wrist 0.61 from
 *  its shoulder (past full extension) and the right 0.23 (folded). */
function sanitizePose(p: JointPose): JointPose {
  if (!p.grip || !p.batDir) return p;
  const dir = p.batDir.clone().normalize();
  const facingVec = new THREE.Vector3(Math.cos(p.facing), 0, Math.sin(p.facing));
  const side = new THREE.Vector3(facingVec.z, 0, -facingVec.x);
  const centre = p.chest.clone().add(V(0, 0.04, 0));
  const shoulderL = centre.clone().addScaledVector(side, 0.189);
  const shoulderR = centre.clone().addScaledVector(side, -0.189);
  const wristBack = wristOffsetDir(dir, facingVec.clone().negate()).multiplyScalar(0.072);
  const grip = p.grip.clone();
  let batDir = dir.clone();
  for (let iter = 0; iter < 8; iter++) {
    let moved = false;
    // Lead arm wraps across the front (needs reach, keeps a bend);
    // rear arm is bent tight by design, elbow down. Contact extension
    // is near-straight, so the max is just inside full arm length.
    const leadShoulder = p.lead === "L" ? shoulderL : shoulderR;
    const rearShoulder = p.lead === "L" ? shoulderR : shoulderL;
    const checks: [THREE.Vector3, THREE.Vector3, number][] = [
      [grip.clone().addScaledVector(dir, 0.075).add(wristBack), leadShoulder, 0.26],
      [grip.clone().addScaledVector(dir, 0.19).add(wristBack), rearShoulder, 0.18],
    ];
    for (const [wrist, shoulder, minDist] of checks) {
      const delta = wrist.sub(shoulder);
      const dist = delta.length();
      // 0.56 authored ~= 0.45 in chibi space, just inside the real
      // arm (0.245 + 0.235): the old 0.58 let the lead arm lock
      // dead straight in stance (0.478 of 0.480) — the stiff hold.
      if (dist > 0.56) {
        grip.addScaledVector(delta.normalize(), -(dist - 0.56) * 0.85);
        moved = true;
      } else if (dist < minDist && dist > 1e-4) {
        grip.addScaledVector(delta.normalize(), (minDist - dist) * 0.85);
        moved = true;
      }
    }
    if (!moved) break;
  }
  // Head clearance: the barrel segment must never pass through the
  // head/helmet — idle and present poses had it spearing the skull
  // ("even idle the bat clips the head"), and the follow-through
  // wrap grazed it. Rotate the barrel away from the head sphere
  // (centre ~34 cm above the chest) until it clears, every pose.
  const headCentre = p.chest.clone().add(V(0, 0.34, 0));
  for (let iter = 0; iter < 6; iter++) {
    const toHead = headCentre.clone().sub(grip);
    const along = clamp(toHead.dot(batDir), 0.16, 0.92);
    const closest = grip.clone().addScaledVector(batDir, along);
    const away = closest.sub(headCentre);
    const dist = away.length();
    if (dist >= 0.35 || dist < 1e-4) break;
    batDir = batDir.addScaledVector(away.normalize(), (0.35 - dist) * 1.6).normalize();
  }
  return { ...p, grip, batDir };
}

function pose(p: Partial<JointPose> & Pick<JointPose, "pelvis" | "chest" | "facing" | "footL" | "footR">): JointPose {
  return {
    lead: "L",
    torsoTwist: 0,
    headLook: V(0, 0, -1),
    footYawL: Math.PI, footYawR: Math.PI,
    grip: null, batDir: null,
    handL: V(0, 1, 0), handR: V(0, 1, 0),
    ...p,
  };
}

function mixPose(a: JointPose, b: JointPose, t: number): JointPose {
  const mv = (x: THREE.Vector3, y: THREE.Vector3) => x.clone().lerp(y, t);
  return {
    lead: b.lead,
    pelvis: mv(a.pelvis, b.pelvis),
    chest: mv(a.chest, b.chest),
    facing: lerp(a.facing, b.facing, t),
    torsoTwist: lerp(a.torsoTwist, b.torsoTwist, t),
    headLook: mv(a.headLook, b.headLook),
    footL: mv(a.footL, b.footL),
    footR: mv(a.footR, b.footR),
    footYawL: lerp(a.footYawL, b.footYawL, t),
    footYawR: lerp(a.footYawR, b.footYawR, t),
    grip: a.grip && b.grip ? mv(a.grip, b.grip) : (b.grip ?? a.grip),
    batDir: a.batDir && b.batDir ? mv(a.batDir, b.batDir).normalize() : (b.batDir ?? a.batDir),
    handL: mv(a.handL, b.handL),
    handR: mv(a.handR, b.handR),
    elbowL: a.elbowL && b.elbowL ? mv(a.elbowL, b.elbowL) : (b.elbowL ?? a.elbowL),
    elbowR: a.elbowR && b.elbowR ? mv(a.elbowR, b.elbowR) : (b.elbowR ?? a.elbowR),
    kneeL: a.kneeL && b.kneeL ? mv(a.kneeL, b.kneeL) : (b.kneeL ?? a.kneeL),
    kneeR: a.kneeR && b.kneeR ? mv(a.kneeR, b.kneeR) : (b.kneeR ?? a.kneeR),
  };
}

/** Body and bat on separate clocks: hips fire first, hands/bat lag then
 *  whip through — the kinetic chain that makes a swing read as a swing
 *  instead of a rotating mannequin. */
function mixPoseLag(a: JointPose, b: JointPose, tBody: number, tBat: number): JointPose {
  const p = mixPose(a, b, tBody);
  const mv = (x: THREE.Vector3, y: THREE.Vector3) => x.clone().lerp(y, tBat);
  if (a.grip && b.grip) p.grip = mv(a.grip, b.grip);
  if (a.batDir && b.batDir) p.batDir = mv(a.batDir, b.batDir).normalize();
  p.handL = mv(a.handL, b.handL);
  p.handR = mv(a.handR, b.handR);
  p.headLook = mv(a.headLook, b.headLook);
  return p;
}

// POSE KEYS ARE AUTHORED, THEN COMPRESSED (chibiPose: body y x0.58,
// hands y x0.76, xz x0.82). The old keys ignored that: grip y 1.24
// authored landed 22 cm ABOVE the chest in chibi space — hands up
// beside the ear, barrel at 62 degrees, lead arm locked straight
// (wrist 0.478 from shoulder, arm max 0.480). Keys below are tuned
// against the chibi result: hands at rear-shoulder height in front
// of the chest, barrel ~45 degrees up/back, lead reach ~0.42 and
// rear ~0.26 of 0.480 — both elbows visibly bent, elbows down.
//
// Real batting stance (right-handed, left of the plate): feet about
// shoulder-width apart in the box with toes pointing at the opposite
// box (+x), knees bent in an athletic crouch, hips hinged, chest
// side-on to the pitcher, head turned to him, hands held at rear-
// shoulder height behind the shoulder, elbows relaxed and down, and
// the barrel angled ~45° up and back over the rear shoulder — not
// upright like a flagpole, not a lunge, legs never crossed.
const B_STANCE = pose({
  pelvis: V(-0.98, 0.86, 0.02), chest: V(-0.86, 1.33, -0.01), facing: 0.02, torsoTwist: 0.12,
  footL: V(-1.0, 0, -0.34), footR: V(-0.93, 0, 0.36),
  footYawL: 1.78, footYawR: 1.62,
  // Hands together IN FRONT of the chest at rear-shoulder height:
  // the LEFT (lead) arm wraps across the front of the body to the
  // knob, the RIGHT (rear) arm stays bent with its elbow down —
  // the way a right-handed hitter actually holds the bat. (The old
  // grip sat behind the chest plane, which folded both elbows
  // backward.) Barrel angled up and back over the rear shoulder.
  grip: V(-0.54, 1.12, 0.21), batDir: V(-0.40, 0.72, 0.50),
  headLook: V(0.05, 0.16, -1),
});
// Idle (menu / between pitches): relaxed, bat resting back over the
// rear shoulder, hands low and loose at waist-to-chest height,
// shoulders dropped. Nobody holds a ready stance while waiting.
const B_IDLE = pose({
  pelvis: V(-0.97, 0.87, 0.02), chest: V(-0.87, 1.33, 0.0), facing: 0.32, torsoTwist: 0.1,
  footL: V(-1.0, 0, -0.32), footR: V(-0.93, 0, 0.34),
  footYawL: 1.72, footYawR: 1.58,
  grip: V(-0.53, 1.10, 0.20), batDir: V(-0.42, 0.72, 0.50),
  headLook: V(0.2, 0.14, -1),
});
// Load/coil: hips and shoulders turn in a touch, hands drift back and
// up slightly, front heel lifts, weight sinks into the back leg.
const B_LOAD = pose({
  pelvis: V(-0.99, 0.86, 0.09), chest: V(-0.88, 1.32, 0.06), facing: 0.18, torsoTwist: 0.48,
  footL: V(-1.0, 0.04, -0.31), footR: V(-0.92, 0, 0.35),
  footYawL: 1.78, footYawR: 1.62,
  grip: V(-0.57, 1.16, 0.23), batDir: V(-0.44, 0.72, 0.52),
  headLook: V(0.05, 0.16, -1),
});
// Stride + hip fire: front foot plants toward the pitcher, hips start
// opening while hands and barrel stay back (bat drag).
const B_STRIDE = pose({
  pelvis: V(-0.96, 0.85, 0.0), chest: V(-0.88, 1.28, 0.0), facing: 0.02, torsoTwist: 0.55,
  footL: V(-1.0, 0, -0.52), footR: V(-0.92, 0.01, 0.36),
  footYawL: 1.72, footYawR: 1.78,
  grip: V(-0.56, 1.07, 0.21), batDir: V(-0.50, 0.68, 0.50),
  headLook: V(0.03, 0, -1),
});
// Lag: hips nearly open, torso unwinding, barrel still behind the hands.
const B_LAG = pose({
  pelvis: V(-0.95, 0.86, -0.03), chest: V(-0.85, 1.29, -0.03), facing: -0.55, torsoTwist: 0.34,
  footL: V(-1.0, 0, -0.52), footR: V(-0.91, 0.05, 0.34),
  footYawL: 1.72, footYawR: 2.0,
  grip: V(-0.53, 1.04, 0.15), batDir: V(-0.55, 0.60, 0.46),
  headLook: V(0, 0, -1),
});
// Extension: arms long through the zone just after contact.
const B_EXTEND = pose({
  pelvis: V(-0.93, 0.89, -0.04), chest: V(-0.78, 1.32, -0.05), facing: -1.18, torsoTwist: -0.2,
  footL: V(-1.0, 0, -0.52), footR: V(-0.9, 0.1, 0.32),
  footYawL: 1.7, footYawR: 2.25,
  grip: V(-0.52, 1.01, -0.18), batDir: V(0.24, 0.42, -0.72),
  headLook: V(-0.2, 0.15, -1),
});
// Balanced follow-through: barrel wrapped behind the back, chest to the
// outfield, back foot up on its toe, weight fully transferred.
const B_FOLLOW = pose({
  pelvis: V(-0.92, 0.9, -0.08), chest: V(-0.84, 1.35, -0.1), facing: -1.52, torsoTwist: -0.38,
  footL: V(-1.0, 0, -0.52), footR: V(-0.88, 0.14, 0.26),
  footYawL: 1.7, footYawR: 2.5,
  grip: V(-0.74, 1.13, -0.04), batDir: V(-0.50, 0.54, -0.48),
  headLook: V(-0.45, 0.3, -1),
});
// Customize presentation: the same natural stance opened a touch
// toward the camera so the kit, sponsor patch and grip all read —
// hands at the rear shoulder, barrel up and back, no twisted wrists.
const B_PRESENT = pose({
  pelvis: V(-0.95, 0.84, 0.05), chest: V(-0.9, 1.27, 0.08), facing: 0.85, torsoTwist: 0.08,
  footL: V(-0.8, 0, -0.22), footR: V(-1.1, 0, 0.32),
  footYawL: 0.95, footYawR: 0.8,
  grip: V(-0.56, 1.04, 0.22), batDir: V(-0.46, 0.70, 0.48),
  headLook: V(0.1, 0.05, 1),
});

// Slot: hands drop and drive toward the pitcher, barrel still
// trailing behind them — the intermediate key that spreads the whip
// over two spline spans instead of one 137-degree snap.
const B_SLOT = pose({
  pelvis: V(-0.92, 0.87, -0.05), chest: V(-0.75, 1.28, -0.1), facing: -0.88, torsoTwist: 0.14,
  footL: V(-1.0, 0, -0.52), footR: V(-0.9, 0.07, 0.33),
  footYawL: 1.7, footYawR: 2.1,
  grip: V(-0.55, 0.99, -0.02), batDir: V(-0.12, 0.72, -0.46),
  headLook: V(0, -0.05, -1),
});

/** Contact pose derived from the aim reticle: the barrel's sweet spot
 *  (72 cm up the bat) lands EXACTLY on the reticle centre in the plate
 *  plane — the same point the ball crosses when the reticle is on it —
 *  so bat visibly meets ball with no clipping through it and no
 *  whiffing through empty air beside it. Aim off the ball and the
 *  barrel passes through the reticle instead, missing where you aimed. */
// Wrap: hands sweep across the chest toward the rear shoulder,
// barrel rolling over behind the back — the key that stops the
// spline overshooting the follow-through out in front of the body
// (lead arm locked straight, hands floating toward the pitcher).
const B_WRAP = pose({
  pelvis: V(-0.92, 0.90, -0.06), chest: V(-0.82, 1.34, -0.08), facing: -1.4, torsoTwist: -0.3,
  footL: V(-1.0, 0, -0.52), footR: V(-0.89, 0.12, 0.29),
  footYawL: 1.7, footYawR: 2.4,
  grip: V(-0.66, 1.05, -0.10), batDir: V(-0.38, 0.38, -0.68),
  headLook: V(-0.35, 0.25, -1),
});

// Turn: torso fully unwinding, hands driving out front, barrel
// sweeping through the zone on its arc — the key that spreads the
// slot->contact barrel rotation so it never snaps/clips through.
const B_TURN = pose({
  pelvis: V(-0.92, 0.88, -0.06), chest: V(-0.72, 1.27, -0.13), facing: -1.05, torsoTwist: 0.02,
  footL: V(-1.0, 0, -0.52), footR: V(-0.9, 0.08, 0.33),
  footYawL: 1.7, footYawR: 2.15,
  grip: V(-0.52, 1.0, -0.1), batDir: V(0.42, 0.58, -0.55),
  headLook: V(0, -0.05, -1),
});

function contactPose(aimX: number, aimY: number): JointPose {
  const batDir = V(0.92, (aimY - 0.5) * 0.3, -0.2).normalize();
  // Barrel AXIS sits one ball-radius behind the ball centre (ball
  // crosses at z=-0.40 in three.js space): the barrel surface meets
  // the ball instead of the axis spearing through it.
  const sweet = V(aimX * 0.74, 0.55 + aimY * 0.8, -0.5);
  // Choose the authored grip so the barrel sweet spot (0.72 up the
  // bat, bat group length scale 1.07) lands exactly on the reticle
  // centre in world space — bat visibly meets ball. Pose space is
  // the GLB model's own space; group scale is BATTER_SCALE.
  const gripWorld = sweet.clone().addScaledVector(batDir, -0.72 * 1.07);
  const grip = V(
    gripWorld.x / BATTER_SCALE,
    (gripWorld.y - GROUND_Y) / BATTER_SCALE,
    gripWorld.z / BATTER_SCALE,
  );
  return pose({
    // Hips/chest open toward the pitcher and shift with the aim so
    // both wrists stay inside arm reach at contact — with the old
    // closed chest the rear wrist was 7 cm past full extension and
    // the rear hand visibly detached from the handle.
    pelvis: V(-0.9 + aimX * 0.07, 0.88 + (aimY - 0.5) * 0.035, -0.08),
    chest: V(-0.68 + aimX * 0.16, 1.27 + (aimY - 0.5) * 0.08, -0.16),
    facing: -1.24, torsoTwist: -0.08,
    footL: V(-1.0 + aimX * 0.028, 0, -0.52),
    footR: V(-0.90 + aimX * 0.022, 0.09, 0.32),
    footYawL: 1.7, footYawR: 2.2,
    grip,
    batDir,
    headLook: V(0, -0.1, -1),
  });
}

function pointPose(dir: -1 | 0 | 1): JointPose {
  const p = mixPose(B_STANCE, B_STANCE, 0);
  p.facing = -0.25;
  p.grip = V(-0.56, 1.00, 0.12);
  p.batDir = V(dir * 0.45, 0.35, -0.8).normalize();
  p.headLook = V(dir * 0.6, 0.2, -1);
  return p;
}

/** Swing on a C1 spline, not piecewise eases.
 *
 *  Every joint vector (pelvis, chest, feet, grip, barrel direction)
 *  rides a cubic Hermite spline through the keyframes with
 *  finite-difference tangents, so velocity is CONTINUOUS through
 *  every key — no stopping at each pose, no chord-cutting, and the
 *  spline passes exactly through the contact key at 0.11 s (the old
 *  arc-length Catmull-Rom missed its own keys, and per-segment
 *  smootherstep zeroed the body velocity at every keyframe: that
 *  was the jank, obvious in slow-mo replay).
 *  Body runs on a slightly advanced clock before contact (hips fire
 *  first, kinetic chain) and the hands/bat lag on the true clock;
 *  both clocks meet at contact. The first key is the live stance
 *  (aim offsets included) so the swing starts where the batter
 *  actually is, with no snap. Hands derive from grip+batDir every
 *  frame, stacked on the handle for the whole spline. */
function swingPose(s: number, aimX: number, aimY: number, state: SceneState): JointPose {
  const contact = contactPose(aimX, aimY);
  const stance = stanceWithAim(state, 0);
  const start = stanceWithAim(state, 1);
  const keys: [number, JointPose][] = [
    [0, start],
    [0.03, B_LOAD],
    [0.055, B_STRIDE],
    [0.08, B_LAG],
    [0.09, B_SLOT],
    [0.1, B_TURN],
    [0.11, contact],
    [0.17, B_EXTEND],
    [0.23, B_WRAP],
    [0.3, B_FOLLOW],
    [0.52, B_FOLLOW],
  ];
  if (s >= 1.18) return stance;
  // Return to stance IN REVERSE: after the follow-through hold
  // (0.52), the clock runs backward through the same spline, so the
  // batter unwinds back through wrap, extension, contact, slot and
  // stride exactly the way he came. The old straight interpolation
  // from follow-through to stance took the barrel the SHORT way
  // around — continuing its swing rotation through a full 360 and
  // sweeping it through the body — because the barrel azimuth at
  // follow-through (-136°) is closer to stance (+129°) going
  // forward than back. Retracing guarantees the return path is the
  // swing path (already clip-free, clearance push included), just
  // played backward. The last stretch blends the coiled start pose
  // into the relaxed stance so he settles instead of snapping.
  let eff = s;
  let blendToStance = 0;
  if (s > 0.52) {
    const u = clamp((s - 0.52) / 0.66, 0, 1);
    // Reverse from 0.36, not the 0.3 follow key: the spline's grip
    // only fully arrives at the follow-through position ~0.32-0.36
    // (slow Hermite approach into the key), so reversing from 0.3
    // snapped the hands 11 cm at the start of the return.
    // Longer, smootherstep return: no zoop back to stance. The
    // live idle stance is blended in over the last 38% so arrival
    // has no velocity step.
    eff = 0.36 * (1 - smootherstep(u));
    blendToStance = smootherstep(clamp((u - 0.62) / 0.38, 0, 1));
  }
  const sample = (time: number): JointPose => {
    const tt = clamp(time, 0, 0.52);
    let seg = 0;
    while (seg < keys.length - 2 && tt >= (keys[seg + 1]?.[0] ?? 0)) seg++;
    const [t0, a] = keys[seg] as [number, JointPose];
    const [t1, b] = keys[seg + 1] as [number, JointPose];
    const dtSeg = Math.max(1e-4, t1 - t0);
    const u = clamp((tt - t0) / dtSeg, 0, 1);
    // Neighbours for finite-difference tangents (clamped at ends,
    // with the stance duplicated so the start/end settle smoothly).
    const prev = keys[Math.max(0, seg - 1)] as [number, JointPose];
    const next = keys[Math.min(keys.length - 1, seg + 2)] as [number, JointPose];
    const hermite = (pa: THREE.Vector3, pb: THREE.Vector3, pPrev: THREE.Vector3, pNext: THREE.Vector3) => {
      // Tangents damped to 0.72: full finite-difference tangents
      // overshot unevenly-spaced keys (grip swung 20 cm past the
      // follow-through key, lead arm locking straight).
      const m0 = pb.clone().sub(pPrev).multiplyScalar(0.72 * dtSeg / Math.max(1e-4, t1 - prev[0]));
      const m1 = pNext.clone().sub(pa).multiplyScalar(0.72 * dtSeg / Math.max(1e-4, next[0] - t0));
      const u2 = u * u;
      const u3 = u2 * u;
      return pa.clone().multiplyScalar(2 * u3 - 3 * u2 + 1)
        .addScaledVector(m0, u3 - 2 * u2 + u)
        .addScaledVector(pb, -2 * u3 + 3 * u2)
        .addScaledVector(m1, u3 - u2);
    };
    const hv = (get: (p: JointPose) => THREE.Vector3) =>
      hermite(get(a), get(b), get(prev[1]), get(next[1]));
    const hs = (get: (p: JointPose) => number) => {
      const m0 = (get(b) - get(prev[1])) * (0.72 * dtSeg / Math.max(1e-4, t1 - prev[0]));
      const m1 = (get(next[1]) - get(a)) * (0.72 * dtSeg / Math.max(1e-4, next[0] - t0));
      const u2 = u * u;
      const u3 = u2 * u;
      return (2 * u3 - 3 * u2 + 1) * get(a) + (u3 - 2 * u2 + u) * m0
        + (-2 * u3 + 3 * u2) * get(b) + (u3 - u2) * m1;
    };
    const gripOf = (p: JointPose) => p.grip ?? V(-0.62, 1.06, 0.14);
    const dirOf = (p: JointPose) => (p.batDir ?? V(-0.28, 0.82, 0.42)).clone().normalize();
    const poseOut: JointPose = {
      lead: b.lead,
      pelvis: hv((p) => p.pelvis),
      chest: hv((p) => p.chest),
      facing: hs((p) => p.facing),
      torsoTwist: hs((p) => p.torsoTwist),
      headLook: hv((p) => p.headLook),
      footL: hv((p) => p.footL),
      footR: hv((p) => p.footR),
      footYawL: hs((p) => p.footYawL),
      footYawR: hs((p) => p.footYawR),
      grip: hv(gripOf),
      batDir: hv(dirOf).normalize(),
      handL: hv((p) => p.handL),
      handR: hv((p) => p.handR),
    };
    // Stride foot plants with a small lift arc, never slides in dirt.
    if (seg <= 1) {
      poseOut.footL = poseOut.footL.clone();
      poseOut.footL.y += Math.sin(clamp(tt / 0.055, 0, 1) * Math.PI) * 0.04;
    }
    return poseOut;
  };
  // Kinetic chain: body clock runs ahead of the bat clock into
  // contact (lead peaks mid-swing, zero at start and at contact),
  // then together through extension and the wrap. On the reverse
  // return eff runs backward, so body/bat retrace their exact
  // forward poses, lead included.
  const lead = eff < 0.11 ? Math.sin((eff / 0.11) * Math.PI) * 0.012 : 0;
  const body = sample(eff + lead);
  const bat = sample(eff);
  body.grip = bat.grip;
  body.batDir = bat.batDir;
  body.handL = bat.handL;
  body.handR = bat.handR;
  // Torso clearance: hands/grip never pass through the chest during
  // the arc (right arm clipped the body, worst in test swing).
  // Clearance only through contact/extension, and only 0.27 m: the
  // old 0.43 m radius through the whole follow-through shoved the
  // hands 20+ cm out in front of the chest during the wrap (hands
  // legitimately finish close to the rear shoulder), locking the
  // lead arm straight — half the "bat moving is weird" read.
  if (body.grip && eff > 0.02 && eff < 0.3) {
    const dx = body.grip.x - body.chest.x;
    const dz = body.grip.z - body.chest.z;
    const d = Math.hypot(dx, dz);
    // Hands ride OUTSIDE the turning torso for the whole arc: full
    // clearance through contact/extension, tapering only as the
    // wrap legitimately finishes near the rear shoulder. Keyed on
    // eff so the reverse return gets the identical push.
    const minD = eff < 0.2 ? 0.31 : 0.31 - (eff - 0.2) * 0.7;
    if (d < minD && d > 1e-4) {
      const push = (minD - d) / d;
      body.grip = body.grip.clone();
      body.grip.x += dx * push;
      body.grip.z += dz * push;
      body.handL = body.handL.clone(); body.handL.x += dx * push; body.handL.z += dz * push;
      body.handR = body.handR.clone(); body.handR.x += dx * push; body.handR.z += dz * push;
    }
  }
  // Balanced hold: tiny settle breathing on top of the spline,
  // only while actually holding the follow-through.
  if (s >= 0.3 && s <= 0.52) {
    const settle = Math.exp(-(s - 0.3) * 6) * Math.sin((s - 0.3) * 18);
    body.pelvis.y += Math.sin(s * 5) * 0.005;
    body.chest.y += Math.sin(s * 5) * 0.007;
    if (body.batDir) { body.batDir = body.batDir.clone(); body.batDir.y += settle * 0.025; body.batDir.normalize(); }
    if (body.grip) { body.grip = body.grip.clone(); body.grip.y += settle * 0.007; }
  }
  // End of the reverse return: ease the coiled start pose into the
  // relaxed stance (poses are neighbours, so this short blend
  // cannot swing the barrel through the body).
  if (blendToStance > 0) return mixPose(body, stance, blendToStance);
  return body;
}

/** Numeric swing audit for playtest hooks: grip/barrel/palm samples
 *  across the spline so hand stacking and reach can be asserted
 *  without eyeballing frames. */
export function sampleSwing(aimX = 0, aimY = 0.5): {
  t: number; grip: number[]; batDir: number[]; palmLead: number[];
  palmRear: number[]; sweet: number[]; leadReach: number; rearReach: number;
  footLY: number; footRY: number;
}[] {
  const state = {
    time: 0, aimX, aimY, batterHand: "R", camera: "batting",
    swingT: -1, pitcherT: -1, pitchT: 0, pointing: false, calledShot: null,
  } as unknown as SceneState;
  const out = [];
  for (let i = 0; i <= 22; i++) {
    const t = (i / 22) * 1.18;
    const p = sanitizePose(swingPose(t, aimX, aimY, state));
    const dir = (p.batDir ?? V(0, 1, 0)).clone().normalize();
    const grip = p.grip ?? V(0, 1, 0);
    const facingVec = V(Math.cos(p.facing), 0, Math.sin(p.facing));
    const side = V(facingVec.z, 0, -facingVec.x);
    const centre = p.chest.clone().add(V(0, 0.04, 0));
    const wristBack = wristOffsetDir(dir, facingVec.clone().negate()).multiplyScalar(0.072);
    const palmLead = grip.clone().addScaledVector(dir, 0.075);
    const palmRear = grip.clone().addScaledVector(dir, 0.19);
    const cp = chibiPose(p, false);
    const sweetWorld = V(
      grip.x * BATTER_SCALE,
      grip.y * BATTER_SCALE + GROUND_Y,
      grip.z * BATTER_SCALE,
    ).addScaledVector(dir, 0.72 * 1.07);
    out.push({
      t: Math.round(t * 1000) / 1000,
      grip: grip.toArray(), batDir: dir.toArray(),
      palmLead: palmLead.toArray(), palmRear: palmRear.toArray(),
      sweet: sweetWorld.toArray(),
      footLY: cp.footL.y, footRY: cp.footR.y,
      leadReach: palmLead.clone().add(wristBack).distanceTo(centre.clone().addScaledVector(side, 0.189)),
      rearReach: palmRear.clone().add(wristBack).distanceTo(centre.clone().addScaledVector(side, -0.189)),
    });
  }
  return out;
}

function batterPoseRaw(state: SceneState): JointPose {
  const t = state.time;
  if (state.camera === "menu") {
    // Relaxed idle: breathing, weight shift, bat resting on the rear
    // shoulder with a slow lazy lift-and-settle, like a hitter
    // waiting on deck — not a frozen ready stance.
    const p = mixPose(B_IDLE, B_IDLE, 0);
    const breathe = Math.sin(t * 1.8);
    p.pelvis.y += breathe * 0.008;
    p.chest.y += breathe * 0.011;
    p.pelvis.z += Math.sin(t * 0.7) * 0.016;
    p.facing += Math.sin(t * 0.7) * 0.035;
    const lift = Math.max(0, Math.sin(t * 0.55)) ** 2;
    if (p.grip && p.batDir) {
      p.grip = p.grip.clone();
      p.batDir = p.batDir.clone();
      p.grip.y += lift * 0.07 + breathe * 0.008;
      p.grip.z -= lift * 0.03;
      p.batDir.y += lift * 0.16;
      p.batDir.z -= lift * 0.1;
      p.batDir.x += Math.sin(t * 1.8) * 0.02;
      p.batDir.normalize();
    }
    return p;
  }
  if (state.camera === "captureBatterFront") {
    return mixPose(B_PRESENT, B_PRESENT, 0);
  }
  if (state.camera === "customize") {
    if (state.swingT >= 0) {
      // Test swing: turn from the present pose into a real stance,
      // swing the full arc, then settle back — no sword-poke snap
      // from front-facing straight into the contact pose.
      const t = state.swingT;
      const present = mixPose(B_PRESENT, B_PRESENT, 0);
      if (t < 0.24) return mixPose(present, stanceWithAim(state, 1), easeInOutCubic(t / 0.24));
      if (t < 1.42) return swingPose(t - 0.24, 0, 0.55, state);
      return mixPose(stanceWithAim(state, 0), present, easeInOutCubic(clamp((t - 1.42) / 0.28, 0, 1)));
    }
    const p = mixPose(B_PRESENT, B_PRESENT, 0);
    const breathe = Math.sin(t * 1.9);
    p.pelvis.y += breathe * 0.008;
    p.chest.y += breathe * 0.011;
    p.facing += Math.sin(t * 0.45) * 0.05; // gentle sway; orbit is the player's drag
    if (p.batDir) { p.batDir = p.batDir.clone(); p.batDir.x += Math.sin(t * 1.9) * 0.02; p.batDir.normalize(); }
    if (p.grip) { p.grip = p.grip.clone(); p.grip.y += breathe * 0.012; }
    return p;
  }
  if (state.swingT >= 0) {
    const p = swingPose(state.swingT, state.aimX, state.aimY, state);
    // After contact the head comes up and tracks the ball flight
    // (also drives the replay gaze — same pose path).
    if (state.flightBall && state.swingT > 0.11) {
      const ball = vis(state.flightBall.x, Math.max(0.9, state.flightBall.y), state.flightBall.z);
      const toBall = ball.sub(V(-1.05, 1.28, 0)).normalize();
      const w = clamp((state.swingT - 0.11) / 0.18, 0, 1);
      p.headLook = p.headLook.clone().lerp(toBall, w).normalize();
    }
    return p;
  }
  if (state.pointing && state.calledShot !== null && state.pitchT === 0) {
    const dir = (state.batterHand === "L" ? -state.calledShot : state.calledShot) as -1 | 0 | 1;
    const p = pointPose(dir);
    p.grip = p.grip ? p.grip.clone() : null;
    if (p.grip) p.grip.y += Math.sin(t * 7) * 0.015; // emphatic jab
    p.pelvis.y += Math.sin(t * 2.4) * 0.008;
    p.chest.y += Math.sin(t * 2.4) * 0.008;
    return p;
  }
  // Coil builds through the windup and as the pitch arrives; the bat
  // visibly tracks the aim reticle (the original's read).
  let coil = 0;
  if (state.pitcherT >= 0 && state.pitcherT < 0.62) coil = easeInOut(state.pitcherT / 0.62) * 0.55;
  if (state.pitchT > 0) coil = 0.55 + clamp((state.pitchT - 0.2) / 0.8, 0, 1) * 0.45;
  const p = stanceWithAim(state, coil);
  // Gaze locked on the pitcher through the windup, then tracking
  // the ball all the way in to the plate — never back at camera.
  if (state.pitchBall) {
    const m = zoneToMetres(state.pitchBall.x, state.pitchBall.y);
    const ball = vis(m.x, m.y, state.pitchBall.z);
    p.headLook = ball.sub(V(-1.05, 1.28, 0)).normalize();
  }
  return p;
}

/** Mirror a right-handed pose into a left-handed one: batter crosses
 *  to the other side of the plate, lead/rear arms and feet swap, so
 *  the RIGHT arm wraps across the front and the LEFT arm stays bent. */
function mirrorPose(p: JointPose): JointPose {
  const mx = (v: THREE.Vector3) => V(-v.x, v.y, v.z);
  return {
    lead: "R",
    pelvis: mx(p.pelvis), chest: mx(p.chest),
    facing: Math.PI - p.facing,
    torsoTwist: -p.torsoTwist,
    headLook: mx(p.headLook),
    footL: mx(p.footR), footR: mx(p.footL),
    footYawL: -p.footYawR, footYawR: -p.footYawL,
    grip: p.grip ? mx(p.grip) : null,
    batDir: p.batDir ? mx(p.batDir) : null,
    handL: mx(p.handR), handR: mx(p.handL),
    elbowL: p.elbowR ? mx(p.elbowR) : undefined,
    elbowR: p.elbowL ? mx(p.elbowL) : undefined,
    kneeL: p.kneeR ? mx(p.kneeR) : undefined,
    kneeR: p.kneeL ? mx(p.kneeL) : undefined,
  };
}

/** Every batter pose passes the anatomical grip guard before it is
 *  posed or the bat/gloves anchor to it. */
function batterPose(state: SceneState): JointPose {
  const raw = batterPoseRaw(state);
  return sanitizePose(state.batterHand === "L" ? mirrorPose(raw) : raw);
}

function stanceWithAim(state: SceneState, coil: number): JointPose {
  const t = state.time;
  const p = mixPose(B_STANCE, B_LOAD, coil);
  const calm = 1 - coil;
  // Ready idle: breathing, weight shift, bat waggle and a subtle
  // athletic knee bend. Pelvis drops/rises over planted feet, so
  // the IK knees visibly flex; it calms as the coil locks but
  // never freezes outright.
  const breathe = Math.sin(t * 2.7);
  const ready = Math.sin(t * 3.15) * 0.5 + Math.sin(t * 1.7 + 0.8) * 0.5;
  const kneeBend = (-0.02 + ready * 0.013) * (0.45 + calm * 0.55);
  // Aim moves the whole batter, not just the bat: inside aim
  // (toward the body, negative x for a right-hander) leans/steps
  // back; outside aim leans/steps toward the plate. Feet move
  // least, chest most, so it reads as weight shift plus a small
  // step rather than sliding. Low aim sinks the hips/knees, high
  // aim rises. MirrorPose flips all of this for left-handers.
  const aimX = clamp(state.aimX, -1.05, 1.05);
  const aimY = clamp(state.aimY, 0, 1);
  const step = aimX * 0.03;
  const lean = aimX * 0.062;
  const sink = (0.5 - aimY) * 0.045;
  p.footL = p.footL.clone();
  p.footR = p.footR.clone();
  p.footL.x += step;
  p.footR.x += step * 0.82;
  p.pelvis.x += lean * 0.78;
  p.pelvis.y += breathe * 0.008 * calm + kneeBend - sink;
  p.pelvis.z += Math.sin(t * 1.35) * 0.016 * calm - aimX * 0.012;
  p.chest.x += lean;
  p.chest.y += breathe * 0.011 * calm + kneeBend * 0.72 +
    (aimY - 0.5) * 0.055;
  p.chest.z += -aimX * 0.018;
  p.facing += Math.sin(t * 1.35) * 0.028 * calm + aimX * 0.045;
  p.torsoTwist += aimX * 0.035;
  const tap = Math.max(0, Math.sin(t * 3.1)) ** 3;
  p.footL.y += tap * 0.018 * calm;
  if (p.grip && p.batDir) {
    p.grip = p.grip.clone();
    p.batDir = p.batDir.clone();
    const wag = t * 3.4;
    p.grip.x += aimX * 0.055 + Math.sin(wag) * 0.008 * calm;
    p.grip.y += (aimY - 0.5) * 0.085 + Math.cos(wag * 0.9) * 0.009 * calm + kneeBend * 0.5;
    p.batDir.x += aimX * 0.11 + Math.sin(wag) * 0.03 * calm;
    p.batDir.y += (aimY - 0.5) * 0.12 + Math.cos(wag) * 0.022 * calm;
    p.batDir.z += Math.cos(wag * 0.9) * 0.025 * calm;
    p.batDir.normalize();
  }
  return p;
}

// Pitcher delivery keys — authored as a RIGHT-hander in model space:
// +z toward the plate, glove/stride side (L) at +x, throwing/pivot
// side (R) at -x, matching the skeleton (UpperArm_L at +x). The old
// keys had every target on the wrong side, so both arms crossed the
// body, and hand/foot targets sat beyond limb reach (arm 0.585 m,
// leg 0.894 m), which locked every elbow and knee straight. Every
// target below is inside reach with a bent joint, and elbow/knee
// hints put the mid-joints where a throwing body's actually go:
// glove elbow down, throwing elbow cocked back at shoulder height,
// stride knee driving forward, back knee bent on the kick.
// Left-handers mirror the whole pose (mirrorPose).
const P_SET = pose({
  pelvis: V(0, 0.94, 0), chest: V(0, 1.40, 0.02), facing: 1.38, torsoTwist: -0.08,
  footL: V(0.17, 0, 0.22), footR: V(-0.15, 0, -0.04),
  footYawL: 0.35, footYawR: 1.35,
  handL: V(0.12, 1.18, 0.32), handR: V(-0.04, 1.18, 0.36),
  elbowL: V(0.37, 0.97, 0.05), elbowR: V(-0.36, 1.00, 0.08),
  kneeL: V(0.20, 0.50, 0.30), kneeR: V(-0.18, 0.50, 0.10),
  headLook: V(0, 0, 1),
});
// Rocker step: small step back with the stride foot, hands drop
// together, weight gathers over the pivot leg.
const P_ROCK = pose({
  pelvis: V(0.02, 0.95, -0.10), chest: V(0.02, 1.41, -0.08), facing: 1.25, torsoTwist: -0.15,
  footL: V(0.20, 0.06, -0.30), footR: V(-0.15, 0, -0.04),
  footYawL: 0.4, footYawR: 1.35,
  handL: V(0.08, 1.04, 0.26), handR: V(-0.02, 1.00, 0.28),
  elbowL: V(0.32, 0.86, 0.02), elbowR: V(-0.34, 0.84, 0.00),
  kneeL: V(0.22, 0.52, -0.08), kneeR: V(-0.18, 0.50, 0.10),
  headLook: V(0, 0, 1),
});
// Leg lift balance: stride thigh up, shin hanging, glove presented
// toward the plate, ball hand broken down behind the hip, chest
// closed (turned toward first base), head still on the target.
const P_LIFT = pose({
  pelvis: V(-0.02, 0.97, -0.02), chest: V(-0.02, 1.43, 0.00), facing: 0.98, torsoTwist: -0.35,
  footL: V(0.30, 0.78, 0.30), footR: V(-0.15, 0, -0.04),
  footYawL: 0.45, footYawR: 1.35,
  handL: V(0.20, 1.30, 0.28), handR: V(-0.26, 1.12, -0.18),
  elbowL: V(0.39, 1.05, 0.07), elbowR: V(-0.38, 1.28, -0.30),
  kneeL: V(0.34, 0.92, 0.42), kneeR: V(-0.17, 0.52, 0.08),
  headLook: V(0, 0, 1),
});
// Hand break: stride leg starts down the mound, throwing arm swings
// down and back on its pendulum, glove arm reaching for the target.
const P_BREAK = pose({
  pelvis: V(0, 0.92, 0.16), chest: V(0, 1.38, 0.22), facing: 1.18, torsoTwist: -0.38,
  footL: V(0.22, 0.42, 0.52), footR: V(-0.15, 0, -0.04),
  footYawL: 0.3, footYawR: 1.3,
  handL: V(0.22, 1.24, 0.40), handR: V(-0.32, 1.02, -0.14),
  elbowL: V(0.41, 1.01, 0.17), elbowR: V(-0.43, 1.17, -0.27),
  kneeL: V(0.28, 0.62, 0.58), kneeR: V(-0.17, 0.52, 0.10),
  headLook: V(0, 0, 1),
});
// Stride foot plant + arm cocked: hips opening, chest still closed,
// throwing elbow at shoulder height with the forearm laid back,
// glove tucked into the chest, front knee bent over the toe.
const P_STRIDE = pose({
  pelvis: V(0, 0.88, 0.40), chest: V(0, 1.34, 0.46), facing: 1.42, torsoTwist: -0.30,
  footL: V(0.15, 0.04, 0.90), footR: V(-0.14, 0.16, -0.12),
  footYawL: 0.18, footYawR: 1.25,
  handL: V(0.14, 1.18, 0.56), handR: V(-0.30, 1.66, -0.02),
  elbowL: V(0.37, 1.07, 0.35), elbowR: V(-0.41, 1.41, 0.01),
  kneeL: V(0.18, 0.48, 0.72), kneeR: V(-0.16, 0.50, 0.16),
  headLook: V(0, -0.05, 1),
});
// Release: chest square to the plate, arm at full extension out
// front and up, front leg braced, back leg driving off the rubber.
const P_RELEASE = pose({
  pelvis: V(0, 0.86, 0.50), chest: V(-0.02, 1.30, 0.66), facing: 1.58, torsoTwist: 0.05,
  footL: V(0.15, 0, 0.96), footR: V(-0.12, 0.30, -0.18),
  footYawL: 0.15, footYawR: 1.15,
  handL: V(0.08, 1.10, 0.60), handR: V(-0.10, 1.80, 0.84),
  elbowL: V(0.33, 1.01, 0.43), elbowR: V(-0.31, 1.55, 0.55),
  kneeL: V(0.18, 0.46, 0.80), kneeR: V(-0.16, 0.52, 0.18),
  headLook: V(0, -0.1, 1),
});
// Follow-through: torso hinged over the braced front leg, throwing
// arm whipped across to the glove-side hip, back leg kicked up
// behind with the knee bent, glove at the chest.
const P_FOLLOW = pose({
  pelvis: V(0.02, 0.87, 0.58), chest: V(0.04, 1.24, 0.82), facing: 1.80, torsoTwist: 0.22,
  footL: V(0.15, 0, 0.96), footR: V(0.02, 0.55, -0.18),
  footYawL: 0.15, footYawR: 1.0,
  handL: V(0.24, 1.02, 0.66), handR: V(0.12, 0.94, 0.74),
  elbowL: V(0.43, 0.95, 0.51), elbowR: V(-0.27, 1.09, 0.59),
  kneeL: V(0.20, 0.46, 0.86), kneeR: V(-0.10, 0.42, 0.22),
  headLook: V(0, 0.05, 1),
});

function pitcherPoseBase(state: SceneState): JointPose {
  const t = state.pitcherT;
  if (t < 0) {
    // Idle life: breathing, weight shift, glove tap, rosin-bag shake.
    const p = mixPose(P_SET, P_SET, 0);
    const time = state.time;
    p.pelvis.y += Math.sin(time * 2.1) * 0.009;
    p.chest.y += Math.sin(time * 2.1) * 0.011;
    p.pelvis.x += Math.sin(time * 0.9) * 0.02;
    p.chest.x += Math.sin(time * 0.9) * 0.02;
    const cycle = time % 7;
    if (cycle < 1.1) {
      // Glove tap: ball hand pats the glove twice.
      const tap = Math.abs(Math.sin(cycle * Math.PI * 2));
      p.handR = p.handR.clone().lerp(V(0.06, 1.24, 0.38), tap * 0.85);
    } else if (cycle > 3.4 && cycle < 4.6) {
      // Rosin: throwing hand drops behind the hip and shakes.
      const k = Math.sin(((cycle - 3.4) / 1.2) * Math.PI);
      p.handR = p.handR.clone().lerp(V(-0.34, 0.86, -0.16), k);
      p.handR.x += Math.sin(time * 22) * 0.02 * k;
    }
    return p;
  }
  if (t < 0.16) return mixPose(P_SET, P_ROCK, easeInOutCubic(t / 0.16));
  if (t < 0.38) return mixPoseLag(P_ROCK, P_LIFT, easeOut((t - 0.16) / 0.22), easeInOut((t - 0.16) / 0.22));
  if (t < 0.46) {
    // Balance hold at the top with a slight sway.
    const p = mixPose(P_LIFT, P_LIFT, 0);
    p.pelvis.x += Math.sin(t * 9) * 0.008;
    p.chest.x += Math.sin(t * 9) * 0.01;
    p.footL = p.footL.clone(); p.footL.y += Math.sin(t * 9) * 0.015;
    return p;
  }
  if (t < 0.53) return mixPoseLag(P_LIFT, P_BREAK, easeInOut((t - 0.46) / 0.07), easeInOut((t - 0.46) / 0.07));
  if (t < 0.585) return mixPoseLag(P_BREAK, P_STRIDE, easeIn((t - 0.53) / 0.055), easeInOut((t - 0.53) / 0.055));
  if (t < 0.62) return mixPoseLag(P_STRIDE, P_RELEASE, easeInQuart((t - 0.585) / 0.035), easeInQuart((t - 0.585) / 0.035));
  if (t < 0.9) return mixPose(P_RELEASE, P_FOLLOW, easeOutQuint((t - 0.62) / 0.28));
  if (t < 1.18) {
    const p = mixPose(P_FOLLOW, P_FOLLOW, 0);
    p.pelvis.y += Math.sin(t * 4) * 0.007;
    p.chest.y += Math.sin(t * 4) * 0.008;
    return p;
  }
  if (t < 1.62) return mixPose(P_FOLLOW, P_SET, easeInOutCubic((t - 1.18) / 0.44));
  return P_SET;
}

/** Delivery identity on top of the base motion, then mirror the
 *  whole thing for left-handers (throwing arm, stride leg and glove
 *  swap sides). Each arm throws differently, in the body, not just
 *  the release point:
 *   - sidearm: low slot, arm sweeping around the hip, torso tilted
 *     toward the glove side, shorter leg lift;
 *   - highkick: knee to the chest, lean back at the top, big
 *     follow-through kick;
 *   - knuckle: upright push, short stride, muted follow-through;
 *   - stretch: compact slide-step, barely any leg lift, quick hands;
 *   - overhand: the base three-quarter delivery.
 *  The release heights in pitchers.ts match these slots. */
function pitcherPose(state: SceneState): JointPose {
  const p = pitcherPoseBase(state);
  const t = state.pitcherT;
  const delivery = state.pitcherDelivery ?? "overhand";
  if (delivery !== "overhand") {
    // Identity is present from the set (0.35) and full by release,
    // fading through the follow-through recovery.
    const phase = t < 0 ? 0 : smoothstep(0.1, 0.62, t);
    const fade = t > 0.95 ? Math.max(0, 1 - (t - 0.95) / 0.55) : 1;
    const k = (0.35 + 0.65 * phase) * fade;
    p.handR = p.handR.clone();
    p.handL = p.handL.clone();
    p.footL = p.footL.clone();
    p.footR = p.footR.clone();
    p.chest = p.chest.clone();
    p.pelvis = p.pelvis.clone();
    if (p.elbowR) p.elbowR = p.elbowR.clone();
    if (p.kneeL) p.kneeL = p.kneeL.clone();
    const liftPhase = t >= 0.16 && t < 0.56
      ? Math.sin(clamp((t - 0.16) / 0.4, 0, 1) * Math.PI) : 0;
    if (delivery === "sidearm") {
      // Low slot: hand and elbow drop to hip height and out to the
      // throwing side, torso tilts over the glove side.
      p.handR.y -= 0.36 * k;
      p.handR.x -= 0.12 * k;
      if (p.elbowR) { p.elbowR.y -= 0.30 * k; p.elbowR.x -= 0.10 * k; }
      p.chest.x += 0.07 * k;
      p.pelvis.y -= 0.04 * k;
      p.footL.y *= 1 - 0.28 * liftPhase;
    } else if (delivery === "highkick") {
      // Knee to the chest at the top, lean back, then drive.
      p.footL.y += 0.24 * liftPhase;
      p.footL.z -= 0.10 * liftPhase;
      if (p.kneeL) { p.kneeL.y += 0.20 * liftPhase; p.kneeL.z -= 0.06 * liftPhase; }
      p.chest.z -= 0.06 * liftPhase;
      p.chest.y += 0.02 * liftPhase;
      p.handR.y += 0.05 * k;
      if (t > 0.62) p.footR.y += 0.12 * k; // bigger back-leg kick
    } else if (delivery === "knuckle") {
      // Upright push: stays tall, short stride, arm pushes the ball
      // out front instead of whipping, follow-through stays home.
      p.chest.y += 0.04 * k;
      p.pelvis.y += 0.02 * k;
      p.handR.y -= 0.17 * k;
      p.handR.z += 0.07 * k;
      if (p.elbowR) p.elbowR.y -= 0.10 * k;
      p.footL.y *= 1 - 0.45 * liftPhase;
      if (t > 0.62) { p.handR.x -= 0.14 * k; p.handR.y += 0.10 * k; p.footR.y -= 0.18 * k; }
    } else if (delivery === "stretch") {
      // Compact slide-step from the stretch: minimal lift, short
      // stride, hands break quick and stay close to the body.
      p.footL.y *= 1 - 0.58 * liftPhase;
      p.pelvis.z *= 1 - 0.3 * k;
      p.chest.z *= 1 - 0.22 * k;
      p.handR.y -= 0.05 * k;
      p.handR.z -= 0.04 * k;
    }
  }
  // Keep the ball hand out of the glove mesh at set / glove-tap:
  // enforce a minimum hand separation, pushing toward the plate.
  if (t >= 0 && t < 0.2) {
    const d = p.handR.distanceTo(p.handL);
    if (d < 0.16) {
      p.handR = p.handR.clone();
      p.handR.z += (0.16 - d) * 0.9;
      p.handR.y += (0.16 - d) * 0.35;
    }
  }
  return state.pitcherHand === "L" ? mirrorPose(p) : p;
}

/** Keeper (catcher) pose: deep crouch behind the plate, glove
 *  presented to the pitch target with a bent elbow, throwing hand
 *  tucked behind the thigh. Authored facing the pitcher (-z
 *  three.js). gloveX/gloveY are zone units; the group itself shifts
 *  with the target so the glove arm never has to reach across the
 *  whole plate. */
function keeperPose(state: SceneState, glove: { x: number; y: number }): JointPose {
  const k = state.keeper;
  const rise = clamp(k.rise, 0, 1);
  const breathe = Math.sin(state.time * 2.4) * 0.006;
  const gm = zoneToMetres(glove.x, glove.y);
  const groupX = (state.batterHand === "L" ? -0.18 : 0.18) + gm.x * 0.35;
  // Glove target in keeper-local authored space: world catch point
  // sits just behind the plate; recoil pulls it into the chest.
  const recoil = Math.sin(clamp(k.catch, 0, 1) * Math.PI) * 0.09;
  // Wrist sits behind the pocket: the ball stops at logic z -0.38
  // (world +0.38), inside the mitt, never past it.
  const gloveHand = V(
    (gm.x - groupX) / 0.94,
    (gm.y - GROUND_Y) / 0.94,
    (0.48 - 1.06) / 0.94 + recoil,
  );
  // Throwing hand stays tucked behind the thigh.
  const throwHand = V(0.3, 0.52, 0.3);
  const throwElbow = V(0.44, 0.62, 0.34);
  const crouch = pose({
    pelvis: V(0, 0.54 + breathe, 0.12), chest: V(0, 0.94 + breathe, -0.08),
    facing: -Math.PI / 2, torsoTwist: 0,
    footL: V(-0.44, 0, -0.06), footR: V(0.44, 0, 0.02),
    footYawL: -2.64, footYawR: 2.64,
    handL: gloveHand, handR: throwHand,
    elbowL: V(gloveHand.x - 0.23, gloveHand.y - 0.29, gloveHand.z + 0.36),
    elbowR: throwElbow,
    kneeL: V(-0.58, 0.42, -0.3), kneeR: V(0.58, 0.42, -0.3),
    headLook: V(glove.x * 0.3, 0.12, -1),
  });
  const stand = pose({
    pelvis: V(0, 0.9, 0.04), chest: V(0, 1.34, 0.0),
    facing: -Math.PI / 2, torsoTwist: 0,
    footL: V(-0.24, 0, -0.02), footR: V(0.24, 0, 0.06),
    footYawL: -2.9, footYawR: 2.9,
    handL: V(-0.34, 0.72, -0.14), handR: throwHand,
    elbowL: V(-0.46, 0.95, 0.05), elbowR: throwElbow,
    kneeL: V(-0.28, 0.48, -0.16), kneeR: V(0.28, 0.48, -0.16),
    headLook: V(0, 0.18, -1),
  });
  const p = mixPose(crouch, stand, rise);
  // Glove stays presented while rising part-way (flight), only
  // drops to his side when fully standing between pitches.
  if (rise < 0.85) p.handL = gloveHand.clone().lerp(p.handL, rise * 0.35);
  return p;
}

/** CPU slugger pose for the PiP: stance waggle, then the same
 *  swing spline the player uses, mirrored for left-handers. */
function cpuPose(state: SceneState): JointPose {
  const fake = {
    time: state.time, aimX: 0, aimY: 0.55,
    batterHand: state.cpuPip.hand,
  } as SceneState;
  const t = state.cpuPip.swingT;
  let p: JointPose;
  if (t < 0) {
    // Idle waggle, coiling up as his pitch comes in so the swing
    // reads as a response to a ball, not a random flail.
    const coil = clamp(state.cpuPip.coil, 0, 1);
    p = stanceWithAim(fake, 0.3 + coil * 0.7
      + Math.sin(state.time * 1.6) * 0.15 * (1 - coil));
  } else if (t < 1.18) {
    p = swingPose(t, 0, 0.55, fake);
  } else {
    p = stanceWithAim(fake, 0);
  }
  return sanitizePose(state.cpuPip.hand === "L" ? mirrorPose(p) : p);
}

function applyJointPose(ch: PlayerModel | null, p: JointPose) {
  ch?.pose(p);
}

/* ------------------------------------------------------------------ */
/* Stadium — dusk, compressed shell, everything facing home plate      */
/* ------------------------------------------------------------------ */

interface BoardScreen {
  canvas: HTMLCanvasElement;
  texture: THREE.CanvasTexture;
  /** Brand currently advertised; rotates randomly on a timer. */
  brandIndex: number;
  nextSwapAt: number;
  lastKey: string;
}

interface Stadium {
  group: THREE.Group;
  /** Sky shader clock (aurora curtains drift on it). */
  skyTime: { value: number };
  /** The three roof-edge boards, centre/left/right — rotating ads. */
  boards: BoardScreen[];
  poleMats: THREE.MeshStandardMaterial[];
  crowdMeshes: { mesh: THREE.InstancedMesh; total: number }[];
  /** Floodlight lamp materials + glow sprites, for hit flash. */
  floodlightMats: THREE.MeshBasicMaterial[];
  floodlightGlows: THREE.Sprite[];
}

function flatShape(points: [number, number][], y: number, mat: THREE.Material): THREE.Mesh {
  const shape = new THREE.Shape();
  points.forEach(([x, z], i) => {
    if (i === 0) shape.moveTo(x, z); else shape.lineTo(x, z);
  });
  shape.closePath();
  const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shape), mat);
  mesh.rotation.x = Math.PI / 2;
  mesh.position.y = y;
  mesh.receiveShadow = true;
  return mesh;
}

function arcBand(r0: number, r1: number, a0: number, a1: number, y: number, mat: THREE.Material, radiusAt?: (deg: number) => number): THREE.Mesh {
  const seg = 56;
  const positions: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i <= seg; i++) {
    const deg = a0 + ((a1 - a0) * i) / seg;
    const rad = (deg * Math.PI) / 180;
    const outer = radiusAt ? radiusAt(deg) : r1;
    const inner = radiusAt ? outer - (r1 - r0) : r0;
    const pi = vis(Math.sin(rad) * inner, y, Math.cos(rad) * inner);
    const po = vis(Math.sin(rad) * outer, y, Math.cos(rad) * outer);
    positions.push(pi.x, y, pi.z, po.x, y, po.z);
    if (i < seg) {
      const a = i * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  return mesh;
}

/** Rotation.y so a plane's +Z normal points back at home plate. */
const faceHome = (logicX: number, logicZ: number) => Math.atan2(-logicX, logicZ);


/** Smooth curved ribbon between two arc curves — the outfield wall and
 *  grandstand are ONE continuous curve each, not arranged slabs. Points
 *  are sampled every degree in logic space and compressed with the
 *  shell, so the curve the player sees is the curve physics uses. */
function curvedBand(
  a0: number, a1: number,
  pointA: (deg: number) => THREE.Vector3,
  pointB: (deg: number) => THREE.Vector3,
  mat: THREE.Material,
  uRepeat = 1,
): THREE.Mesh {
  const seg = Math.max(24, Math.round(Math.abs(a1 - a0)));
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i <= seg; i++) {
    const deg = a0 + ((a1 - a0) * i) / seg;
    const pa = pointA(deg);
    const pb = pointB(deg);
    positions.push(pa.x, pa.y, pa.z, pb.x, pb.y, pb.z);
    uvs.push((i / seg) * uRepeat, 0, (i / seg) * uRepeat, 1);
    if (i < seg) {
      const a = i * 2;
      indices.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  return mesh;
}

const arcPt = (deg: number, r: number, y: number): THREE.Vector3 => {
  const rad = (deg * Math.PI) / 180;
  const v = vis(Math.sin(rad) * r, y, Math.cos(rad) * r);
  return new THREE.Vector3(v.x, y, v.z);
};

/** Padded outfield wall with integrated fictional-brand ad panels —
 *  one texture wrapped around the curve, trim line along the top.
 *  Every brand is made up (see brands.ts); panels rotate per park so
 *  each stadium has its own sponsor mix. */
function wallTexture(cfg: StadiumConfig): THREE.CanvasTexture {
  const offset = [...cfg.id].reduce((a, ch) => a + ch.charCodeAt(0), 0) % 9;
  const ads = Array.from({ length: 8 }, (_, i) => BRANDS[(i + offset) % BRANDS.length] as Brand);
  return canvasTexture(4096, 256, (c) => {
    c.fillStyle = cfg.palette.wall;
    c.fillRect(0, 0, 4096, 256);
    // padding seams
    c.fillStyle = "rgba(0,0,0,0.22)";
    for (let x = 0; x <= 4096; x += 128) c.fillRect(x, 0, 3, 256);
    c.fillRect(0, 124, 4096, 3);
    // Brand panels evenly spaced around the curve; text condensed to
    // compensate for the texture stretching around the arc.
    const panelW = 4096 / ads.length;
    ads.forEach((brand, i) => {
      drawBrandPanel(c, brand, i * panelW + 14, 78, panelW - 28, 146, 0.58);
    });
    // top trim line (the home-run line)
    c.fillStyle = cfg.palette.wallTrim;
    c.fillRect(0, 0, 4096, 14);
    c.fillStyle = "rgba(0,0,0,0.28)";
    c.fillRect(0, 232, 4096, 24);
  });
}

/** Grandstand fascia: alternating fictional-brand panels with the
 *  park's own name in the middle, wrapped around the curve. */
function fasciaTexture(cfg: StadiumConfig): THREE.CanvasTexture {
  const offset = [...cfg.id].reduce((a, ch) => a + ch.charCodeAt(0), 0) % 7;
  return canvasTexture(4096, 256, (c) => {
    c.fillStyle = cfg.palette.fascia;
    c.fillRect(0, 0, 4096, 256);
    const panels = 7;
    const panelW = 4096 / panels;
    for (let i = 0; i < panels; i++) {
      const x = i * panelW;
      if (i === 3) {
        c.fillStyle = cfg.palette.fascia;
        c.fillRect(x + 10, 26, panelW - 20, 204);
        c.strokeStyle = "#f5c542";
        c.lineWidth = 6;
        c.strokeRect(x + 22, 38, panelW - 44, 180);
        c.fillStyle = "#f5c542";
        c.textAlign = "center";
        c.textBaseline = "middle";
        let size = 92;
        c.font = `900 ${size}px system-ui, sans-serif`;
        while (c.measureText(cfg.name.toUpperCase()).width * 0.58 > panelW - 80 && size > 24) {
          size -= 4;
          c.font = `900 ${size}px system-ui, sans-serif`;
        }
        c.save();
        c.translate(x + panelW / 2, 128);
        c.scale(0.58, 1);
        c.fillText(cfg.name.toUpperCase(), 0, 0);
        c.restore();
      } else {
        const brand = BRANDS[(i + offset) % BRANDS.length] as Brand;
        drawBrandPanel(c, brand, x + 10, 26, panelW - 20, 204, 0.58);
      }
    }
  });
}

/* ------------------------------------------------------------------ */
/* Crowd: authored seated fans (crowd-fan.glb, seated height         */
/* ~1.32 m, head Ø~0.31 m — true scale next to the 1.88 m player;    */
/* the old 1.05 m code crowd read as tiny blobs), instanced per part.*/
/* A vertex shader                                                   */
/* animates them: idle sway, a travelling Mexican wave (phase from   */
/* seat angle), and a cheer/jump burst driven by uExcite on hits.    */
/* ------------------------------------------------------------------ */
const CROWD_UNIFORMS = {
  uTime: { value: 0 },
  uExcite: { value: 0 },
};
interface CrowdPerson {
  x: number; y: number; z: number; rotY: number; scale: number;
  /** Seat angle / 360 — the wave travels around the bowl. */
  phase: number;
  shirt: string; accent: string; skin: string; cap: string; pants: string;
  armSkin: boolean; hasCap: boolean;
  /** Build variety: width/height multipliers on the fan model. */
  width: number; height: number;
}
/** One merged fan geometry (all parts in a single instanced mesh):
 *  per-vertex part id + arm pivot, per-instance colours. The old
 *  per-part instancing was 6 parts x 3 stands = 18 draw calls and
 *  ~2.9M triangles of standard-material shading; merged + Lambert +
 *  a far LOD without arms keeps the same bowl at a fraction of the
 *  cost, and the saved budget buys detail: two-tone shirts, cap vs
 *  hair, varied builds, foam fingers and signs in the near stands. */
function mergedFanGeometry(full: boolean): THREE.BufferGeometry {
  const parts = (fanParts ?? []).filter((fp) =>
    full || (fp.name !== "ArmL" && fp.name !== "ArmR"));
  const partId: Record<string, number> = {
    Torso: 0, Head: 1, Cap: 2, Lap: 3, ArmL: 4, ArmR: 4,
  };
  let vTotal = 0;
  let iTotal = 0;
  for (const fp of parts) {
    vTotal += fp.geometry.attributes.position?.count ?? 0;
    iTotal += fp.geometry.index?.count ?? 0;
  }
  const pos = new Float32Array(vTotal * 3);
  const nor = new Float32Array(vTotal * 3);
  const part = new Float32Array(vTotal);
  const side = new Float32Array(vTotal);
  const pivot = new Float32Array(vTotal * 3);
  const idx = new Uint32Array(iTotal);
  let vOff = 0;
  let iOff = 0;
  for (const fp of parts) {
    const g = fp.geometry;
    const p = g.attributes.position as THREE.BufferAttribute;
    const n = g.attributes.normal as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i) + fp.offset.x;
      const y = p.getY(i) + fp.offset.y;
      const z = p.getZ(i) + fp.offset.z;
      pos.set([x, y, z], (vOff + i) * 3);
      nor.set([n.getX(i), n.getY(i), n.getZ(i)], (vOff + i) * 3);
      // Torso chest stripe + collar ride the accent colour.
      let pid = partId[fp.name] ?? 0;
      if (fp.name === "Torso" && ((y > 0.5 && y < 0.63) || y > 0.87)) pid = 5;
      part[vOff + i] = pid;
      side[vOff + i] = fp.name === "ArmL" ? -1 : fp.name === "ArmR" ? 1 : 0;
      pivot.set([fp.offset.x, fp.offset.y, fp.offset.z], (vOff + i) * 3);
    }
    const gi = g.index as THREE.BufferAttribute;
    for (let i = 0; i < gi.count; i++) idx[iOff + i] = gi.getX(i) + vOff;
    vOff += p.count;
    iOff += gi.count;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
  geo.setAttribute("aPart", new THREE.BufferAttribute(part, 1));
  geo.setAttribute("aSide", new THREE.BufferAttribute(side, 1));
  geo.setAttribute("aPivot", new THREE.BufferAttribute(pivot, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  return geo;
}

function crowdMaterial(): THREE.MeshLambertMaterial {
  const mat = new THREE.MeshLambertMaterial();
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = CROWD_UNIFORMS.uTime;
    shader.uniforms.uExcite = CROWD_UNIFORMS.uExcite;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>
        uniform float uTime; uniform float uExcite;
        attribute float aPart; attribute float aSide;
        attribute vec3 aPivot;
        attribute vec3 aShirt; attribute vec3 aAccent;
        attribute vec3 aSkin; attribute vec3 aCap; attribute vec3 aPants;
        attribute vec3 aFlags;
        varying vec3 vCrowdColor;`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
        float phase = aFlags.x;
        float hash = fract(sin(phase * 127.1) * 43758.5453);
        float wave = pow(max(0.0, sin(uTime * 0.85 - phase * 6.28318)), 6.0);
        float cheer = uExcite * (0.5 + 0.5 * sin(uTime * 9.0 + hash * 40.0));
        if (aPart > 1.5 && aPart < 2.5 && aFlags.z < 0.5) {
          // No cap: the cap shell flattens into hair.
          transformed = mix(vec3(0.0, 1.08, 0.0), transformed, 0.8);
          transformed.z = min(transformed.z, 0.15);
        }
        if (abs(aSide) > 0.5) {
          float raise = clamp(0.14 + wave * 1.9 + cheer * 2.1
            + 0.1 * sin(uTime * 2.3 + hash * 40.0), 0.0, 2.75);
          float ca = cos(aSide * raise); float sa = sin(aSide * raise);
          vec3 rel = transformed - aPivot;
          rel.xy = mat2(ca, sa, -sa, ca) * rel.xy;
          rel.z += sin(raise) * 0.06;
          transformed = aPivot + rel;
        }
        transformed.y += wave * 0.09 + cheer * 0.13
          + sin(uTime * 2.2 + hash * 40.0) * 0.012;
        vCrowdColor =
          aPart < 0.5 ? aShirt :
          aPart < 1.5 ? aSkin :
          aPart < 2.5 ? aCap :
          aPart < 3.5 ? aPants :
          aPart < 4.5 ? (aFlags.y > 0.5 ? aSkin : aShirt) : aAccent;`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
        varying vec3 vCrowdColor;`)
      .replace("#include <color_fragment>", `#include <color_fragment>
        diffuseColor.rgb *= vCrowdColor;`);
  };
  mat.customProgramCacheKey = () => "crowd-person-merged";
  return mat;
}

let fanParts: FanPart[] | null = null;
let fanLoading = false;
const fanWaiters: (() => void)[] = [];
function ensureFanParts() {
  if (fanParts || fanLoading) return;
  fanLoading = true;
  loadCrowdFan().then((parts) => {
    fanParts = parts;
    for (const w of fanWaiters.splice(0)) w();
  }).catch(() => {
    // Keep the waiters and try again: a failed fan fetch used to
    // leave empty stands for the whole session.
    fanLoading = false;
    setTimeout(ensureFanParts, 4000);
  });
}

/** Instanced crowd from the authored crowd-fan.glb (seated height
 *  ~1.32 m at scale 1, true scale next to the 1.88 m player).
 *  Near fans get the full merged fan; far fans drop the arms (the
 *  wave still bobs the body). Near stands also get foam fingers
 *  and signs on a shuffled subset. Parts load async; the meshes
 *  register into the stadium when they arrive. */
function makeCrowd(
  people: CrowdPerson[],
  register: (sets: { mesh: THREE.InstancedMesh; total: number }[]) => void,
) {
  ensureFanParts();
  const build = () => {
    if (!fanParts) return;
    const near = people.filter((p) => Math.hypot(p.x, p.z) < 74);
    const far = people.filter((p) => Math.hypot(p.x, p.z) >= 74);
    const sets: { mesh: THREE.InstancedMesh; total: number }[] = [];
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    const crowdMesh = (group: CrowdPerson[], full: boolean) => {
      if (group.length === 0) return;
      const geo = mergedFanGeometry(full);
      const n = group.length;
      const cols = {
        aShirt: new Float32Array(n * 3), aAccent: new Float32Array(n * 3),
        aSkin: new Float32Array(n * 3), aCap: new Float32Array(n * 3),
        aPants: new Float32Array(n * 3), aFlags: new Float32Array(n * 3),
      };
      const mesh = new THREE.InstancedMesh(geo, crowdMaterial(), n);
      group.forEach((person, i) => {
        dummy.position.set(person.x, person.y, person.z);
        dummy.rotation.set(0, person.rotY, 0);
        dummy.scale.set(
          person.scale * person.width, person.scale * person.height,
          person.scale);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        const put = (arr: Float32Array, hex: string) => {
          color.set(hex);
          arr.set([color.r, color.g, color.b], i * 3);
        };
        put(cols.aShirt, person.shirt);
        put(cols.aAccent, person.accent);
        put(cols.aSkin, person.skin);
        put(cols.aCap, person.cap);
        put(cols.aPants, person.pants);
        cols.aFlags.set(
          [person.phase, person.armSkin ? 1 : 0, person.hasCap ? 1 : 0], i * 3);
      });
      for (const [name, arr] of Object.entries(cols)) {
        geo.setAttribute(name, new THREE.InstancedBufferAttribute(arr, 3));
      }
      mesh.instanceMatrix.needsUpdate = true;
      mesh.frustumCulled = false;
      sets.push({ mesh, total: n });
    };
    crowdMesh(near, true);
    crowdMesh(far, false);
    // Foam fingers + signs: near-stand detail, one instanced mesh
    // each, bobbing with the wave phase of their owner.
    const foamOwners = near.filter((_, i) => i % 13 === 0);
    if (foamOwners.length > 0) {
      const palm = new THREE.BoxGeometry(0.17, 0.24, 0.055);
      const finger = new THREE.BoxGeometry(0.075, 0.24, 0.055);
      finger.translate(0.03, 0.22, 0);
      const thumb = new THREE.BoxGeometry(0.06, 0.13, 0.055);
      thumb.translate(-0.11, 0.02, 0);
      const geo = mergeGeometries([palm, finger, thumb]) as THREE.BufferGeometry;
      const phases = new Float32Array(foamOwners.length);
      const mesh = new THREE.InstancedMesh(
        geo, new THREE.MeshLambertMaterial(), foamOwners.length);
      const foamCols = ["#ffc61a", "#e63946", "#38b6ff", "#ff7ad9", "#5ee06e"];
      foamOwners.forEach((person, i) => {
        const sideOff = 0.34 * person.scale;
        dummy.position.set(
          person.x + Math.cos(person.rotY) * sideOff,
          person.y + 1.42 * person.scale,
          person.z - Math.sin(person.rotY) * sideOff);
        dummy.rotation.set(-0.15, person.rotY, 0.18);
        dummy.scale.setScalar(person.scale);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        mesh.setColorAt(i, color.set(foamCols[i % foamCols.length] as string));
        phases[i] = person.phase;
      });
      geo.setAttribute("aPhase", new THREE.InstancedBufferAttribute(phases, 1));
      bobMaterial(mesh.material as THREE.MeshLambertMaterial);
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.frustumCulled = false;
      sets.push({ mesh, total: foamOwners.length });
    }
    const signOwners = near.filter((_, i) => i % 29 === 7);
    if (signOwners.length > 0) {
      const tex = canvasTexture(256, 160, (c) => {
        c.fillStyle = "#fffaf0";
        c.fillRect(0, 0, 256, 160);
        c.strokeStyle = "#0b2a5e"; c.lineWidth = 10;
        c.strokeRect(6, 6, 244, 148);
        c.fillStyle = "#e0321c";
        c.font = "900 52px system-ui, sans-serif";
        c.textAlign = "center";
        c.fillText("GO!", 128, 66);
        c.fillStyle = "#0b2a5e";
        c.font = "900 34px system-ui, sans-serif";
        c.fillText("SLUGGERS", 128, 118);
      });
      const geo = new THREE.PlaneGeometry(0.62, 0.39);
      const phases = new Float32Array(signOwners.length);
      const mesh = new THREE.InstancedMesh(
        geo,
        new THREE.MeshLambertMaterial({ map: tex, side: THREE.DoubleSide }),
        signOwners.length);
      signOwners.forEach((person, i) => {
        dummy.position.set(
          person.x, person.y + 1.58 * person.scale, person.z);
        dummy.rotation.set(-0.1, person.rotY, 0);
        dummy.scale.setScalar(person.scale);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        phases[i] = person.phase;
      });
      geo.setAttribute("aPhase", new THREE.InstancedBufferAttribute(phases, 1));
      bobMaterial(mesh.material as THREE.MeshLambertMaterial);
      mesh.instanceMatrix.needsUpdate = true;
      mesh.frustumCulled = false;
      sets.push({ mesh, total: signOwners.length });
    }
    register(sets);
  };
  if (fanParts) build();
  else fanWaiters.push(build);
}

/** Wave/cheer bob for foam fingers and signs (aPhase per instance). */
function bobMaterial(mat: THREE.MeshLambertMaterial) {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = CROWD_UNIFORMS.uTime;
    shader.uniforms.uExcite = CROWD_UNIFORMS.uExcite;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>
        uniform float uTime; uniform float uExcite;
        attribute float aPhase;`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
        float hash = fract(sin(aPhase * 127.1) * 43758.5453);
        float wave = pow(max(0.0, sin(uTime * 0.85 - aPhase * 6.28318)), 6.0);
        transformed.y += wave * 0.16 + uExcite * 0.12
          + sin(uTime * 2.6 + hash * 40.0) * 0.03;
        transformed.x += sin(uTime * 2.1 + hash * 40.0) * 0.02;`);
  };
  mat.customProgramCacheKey = () => "crowd-bob";
}

function buildStadium(cfg: StadiumConfig): Stadium {
  const group = new THREE.Group();
  const pal = cfg.palette;
  const baseR = cfg.wallCentreM + GRANDSTAND.frontOffsetM; // centre-field grandstand front (logic m)

  // Sky dome: each park gets its own sky, not a recolour. Aurora
  // Field gets animated northern-lights curtains + stars, Mesa a
  // huge low sun, Harbor/Palm a high bright sun, Slugger the dusk
  // pink band, the Dome a dark violet interior glow.
  const vibeCode = {
    "dusk-city": 0, "harbor-day": 1, "neon-dome": 2,
    "mesa-desert": 3, "palm-cove": 4, "aurora-night": 5,
  }[pal.vibe];
  const skyTime = { value: 0 };
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(460, 32, 18),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        top: { value: new THREE.Color(pal.skyTop) },
        mid: { value: new THREE.Color(pal.skyMid) },
        low: { value: new THREE.Color(pal.skyLow) },
        uTime: skyTime,
        uVibe: { value: vibeCode },
      },
      vertexShader: "varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
      fragmentShader: `
        varying vec3 vP;
        uniform vec3 top; uniform vec3 mid; uniform vec3 low;
        uniform float uTime; uniform float uVibe;
        float hash(vec3 p) {
          return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453);
        }
        void main() {
          vec3 d = normalize(vP);
          float h = d.y;
          vec3 c = h > 0.10
            ? mix(mid, top, smoothstep(0.10, 0.48, h))
            : mix(low, mid, smoothstep(-0.02, 0.10, h));
          float az = atan(d.x, -d.z);
          if (uVibe < 0.5) {
            // Slugger Park: dusk pink band + low warm sun.
            float pink = pow(max(0.0, 1.0 - abs(h - 0.16) * 4.2), 2.0);
            c = mix(c, vec3(0.99, 0.62, 0.62), pink * 0.38);
            float glow = pow(max(0.0, 1.0 - abs(h - 0.035) * 5.0), 2.0);
            c += vec3(1.0, 0.52, 0.22) * glow * 0.30;
            float sun = pow(max(0.0, dot(d, normalize(vec3(-0.28, 0.10, -1.0)))), 18.0);
            c += vec3(1.0, 0.66, 0.34) * sun * 0.55;
          } else if (uVibe < 1.5 || (uVibe > 3.5 && uVibe < 4.5)) {
            // Harbor / Palm: high bright sun, white horizon haze.
            vec3 sunDir = normalize(uVibe < 1.5 ? vec3(0.45, 0.62, -1.0) : vec3(-0.35, 0.55, -1.0));
            float sun = pow(max(0.0, dot(d, sunDir)), 90.0);
            c += vec3(1.0, 0.96, 0.82) * sun * 0.9;
            float halo = pow(max(0.0, dot(d, sunDir)), 6.0);
            c += vec3(1.0, 0.94, 0.75) * halo * 0.18;
            c = mix(c, vec3(0.98, 0.99, 1.0), pow(max(0.0, 1.0 - abs(h - 0.02) * 6.0), 2.0) * 0.35);
          } else if (uVibe < 2.5) {
            // Neon Dome interior: violet horizon glow, faint ceiling sheen.
            float glow = pow(max(0.0, 1.0 - abs(h - 0.06) * 4.0), 2.0);
            c += vec3(0.45, 0.2, 0.75) * glow * 0.5;
            c += vec3(0.1, 0.35, 0.6) * smoothstep(0.35, 0.9, h) * 0.25;
          } else if (uVibe < 3.5) {
            // Mesa: enormous low sun disc + burnt-orange horizon.
            vec3 sunDir = normalize(vec3(-0.22, 0.055, -1.0));
            float disc = smoothstep(0.9955, 0.9975, dot(d, sunDir));
            c = mix(c, vec3(1.0, 0.72, 0.32), disc * 0.95);
            float glow = pow(max(0.0, dot(d, sunDir)), 5.0);
            c += vec3(1.0, 0.45, 0.15) * glow * 0.45;
            float band = pow(max(0.0, 1.0 - abs(h - 0.22) * 5.0), 2.0);
            c = mix(c, vec3(0.85, 0.38, 0.42), band * 0.3);
          } else {
            // Aurora Field: starfield + two drifting northern-lights
            // curtains, green at the hem through teal to violet,
            // with vertical ray striations. The curtains wave on
            // uTime and span the outfield sky.
            vec3 cell = floor(d * 160.0);
            float star = step(0.997, hash(cell)) * smoothstep(0.03, 0.25, h);
            c += vec3(0.9, 0.95, 1.0) * star * (0.55 + 0.45 * sin(uTime * 2.0 + hash(cell + 7.0) * 40.0));
            for (int i = 0; i < 2; i++) {
              float fi = float(i);
              float wave = sin(az * (2.0 + fi) + uTime * (0.07 + fi * 0.045) + fi * 2.1)
                + 0.45 * sin(az * 5.0 - uTime * 0.11 + fi);
              float centre = 0.34 + fi * 0.17 + wave * 0.055;
              float width = 0.10 + fi * 0.05;
              float band = exp(-pow((h - centre) / width, 2.0));
              float rays = 0.72 + 0.28 * sin(az * 70.0 + wave * 6.0 + uTime * 0.35);
              float hem = smoothstep(centre - width * 1.6, centre - width * 0.2, h);
              vec3 aur = mix(vec3(0.1, 1.0, 0.55), vec3(0.1, 0.85, 0.9),
                clamp((h - centre) / width * 0.5 + 0.5, 0.0, 1.0));
              aur = mix(aur, vec3(0.55, 0.3, 1.0),
                clamp((h - centre) / width - 0.4, 0.0, 1.0) * 0.7);
              float fade = smoothstep(1.9, 0.7, abs(az)) * smoothstep(-0.02, 0.1, h);
              c += aur * band * rays * hem * fade * (i == 0 ? 0.85 : 0.5);
            }
            float horizonGlow = pow(max(0.0, 1.0 - abs(h - 0.03) * 7.0), 2.0);
            c += vec3(0.05, 0.5, 0.4) * horizonGlow * 0.35;
          }
          gl_FragColor = vec4(c, 1.0);
        }`,
    }),
  );
  group.add(sky);

  const glow = glowTexture();
  let seed = 99;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  if (pal.vibe === "aurora-night") {
    // Pale moon high over right field; no sun, no sunset clouds.
    const moon = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glow, color: "#e8f4ff", transparent: true, opacity: 0.95,
      depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    }));
    moon.position.set(190, 210, -320);
    moon.scale.set(46, 46, 1);
    group.add(moon);
    const moonCore = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glow, color: "#ffffff", transparent: true, opacity: 1,
      depthWrite: false, fog: false,
    }));
    moonCore.position.copy(moon.position);
    moonCore.scale.set(17, 17, 1);
    group.add(moonCore);
  } else if (!pal.dome) {
    const sunCfg = {
      "dusk-city": { pos: [-150, 66, -330], scale: 85, color: "#ffd9a0", opacity: 0.35 },
      "harbor-day": { pos: [170, 230, -330], scale: 95, color: "#fff6d8", opacity: 0.55 },
      "mesa-desert": { pos: [-80, 26, -350], scale: 150, color: "#ffb36b", opacity: 0.6 },
      "palm-cove": { pos: [-140, 205, -330], scale: 100, color: "#fffbe8", opacity: 0.55 },
    }[pal.vibe as "dusk-city" | "harbor-day" | "mesa-desert" | "palm-cove"];
    if (sunCfg) {
      const sun = new THREE.Sprite(new THREE.SpriteMaterial({
        map: glow, color: sunCfg.color, transparent: true, opacity: sunCfg.opacity,
        depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
      }));
      sun.position.set(sunCfg.pos[0] as number, sunCfg.pos[1] as number, sunCfg.pos[2] as number);
      sun.scale.set(sunCfg.scale, sunCfg.scale, 1);
      group.add(sun);
    }
    // Clouds in each park's own weather: pink dusk puffs, white
    // harbour cumulus, thin mesa bands, fat tropical towers.
    const cloudCfg = {
      "dusk-city": { cols: ["#ffd9c9", "#ffb8a8", "#fff1e2", "#f7a8b8"], n: 42, y: 52, ySpread: 95, flat: 0.3, opacity: 0.5 },
      "harbor-day": { cols: ["#ffffff", "#f2f9ff", "#e8f4ff"], n: 26, y: 110, ySpread: 70, flat: 0.3, opacity: 0.5 },
      "mesa-desert": { cols: ["#ffb8a8", "#ff9d8a", "#ffd9c9"], n: 22, y: 70, ySpread: 60, flat: 0.16, opacity: 0.45 },
      "palm-cove": { cols: ["#ffffff", "#fff8ec", "#e6fff8"], n: 32, y: 95, ySpread: 85, flat: 0.38, opacity: 0.55 },
    }[pal.vibe as "dusk-city" | "harbor-day" | "mesa-desert" | "palm-cove"];
    if (cloudCfg) {
      for (let i = 0; i < cloudCfg.n; i++) {
        const ang = (-68 + rnd() * 136) * (Math.PI / 180);
        const r = 300 + rnd() * 90;
        const sp = new THREE.Sprite(new THREE.SpriteMaterial({
          map: glow, color: cloudCfg.cols[Math.floor(rnd() * cloudCfg.cols.length)] as string,
          transparent: true, opacity: cloudCfg.opacity * (0.65 + rnd() * 0.5),
          depthWrite: false, fog: false,
        }));
        sp.position.set(Math.sin(ang) * r, cloudCfg.y + rnd() * cloudCfg.ySpread, -Math.cos(ang) * r);
        const w = 70 + rnd() * 95;
        sp.scale.set(w, w * cloudCfg.flat, 1);
        group.add(sp);
      }
    }
  }

  // Grass + mow arcs + warning track (track follows the wall curve)
  const grass = new THREE.Mesh(
    new THREE.CircleGeometry(240, 48),
    new THREE.MeshStandardMaterial({ map: grassTexture(pal.grass, pal.grassDark), roughness: 1 }),
  );
  grass.rotation.x = -Math.PI / 2;
  grass.position.y = -0.02;
  grass.receiveShadow = true;
  group.add(grass);
  // Bold mow pattern: alternating light wedges radiating from home
  // crossed by concentric arcs — the striped outfield in the renders.
  const mowLight = new THREE.MeshStandardMaterial({ color: "#5cc75e", roughness: 1, transparent: true, opacity: 0.5 });
  const mowDark = new THREE.MeshStandardMaterial({ color: pal.grassDark, roughness: 1, transparent: true, opacity: 0.62 });
  for (let deg = -54; deg < 54; deg += 9) {
    const even = Math.round((deg + 54) / 9) % 2 === 0;
    group.add(arcBand(13, cfg.wallCentreM + 2, deg, deg + 9, even ? 0.009 : 0.011, even ? mowDark : mowLight));
  }
  for (const [r0, r1] of [[30, 42], [54, 66], [78, 90], [102, 114]] as [number, number][]) {
    group.add(arcBand(r0, r1, -54, 54, 0.013, mowLight));
  }
  const dirtMat = new THREE.MeshStandardMaterial({ map: dirtTexture(), color: "#e2ac7c", roughness: 1 });
  group.add(arcBand(0, 4.2, -50, 50, 0.018, dirtMat, (deg) => wallRadiusAt(deg, cfg) + 0.1));

  // Infield
  group.add(flatShape([[0, -3.2], [15.5, 12.3], [0, 27.8], [-15.5, 12.3]], 0.02, dirtMat));
  group.add(flatShape([[0, 1.2], [11.5, 12.7], [0, 24.2], [-11.5, 12.7]], 0.035, std(pal.grass, 1)));
  const mound = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 2.7, 0.42, 28), dirtMat);
  mound.position.copy(vis(0, 0.12, FIELD.moundZ));
  mound.receiveShadow = true;
  group.add(mound);
  const rubber = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.05, 0.16), std("#f8fafc", 0.8));
  rubber.position.copy(vis(0, 0.325, FIELD.moundZ));
  group.add(rubber);
  group.add(flatShape([[-2.7, -3.4], [2.7, -3.4], [1.9, 1.5], [-1.9, 1.5]], 0.026, dirtMat));
  const homeCircle = new THREE.Mesh(new THREE.CircleGeometry(1.08, 32), dirtMat);
  homeCircle.rotation.x = -Math.PI / 2;
  homeCircle.position.y = 0.032;
  homeCircle.receiveShadow = true;
  group.add(homeCircle);
  group.add(flatShape([[-17, 9.6], [17, 9.6], [14.5, 15.2], [-14.5, 15.2]], 0.022, dirtMat));

  const white = std("#f8fafc", 0.85);
  for (const [bx, bz] of [[12.7, 12.7], [0, 25.4], [-12.7, 12.7]] as [number, number][]) {
    const base = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.09, 0.42), white);
    base.position.copy(vis(bx, 0.06, bz));
    base.rotation.y = Math.PI / 4;
    group.add(base);
  }
  for (const side of [-1, 1] as const) {
    const pole = foulPolePos(cfg, side);
    const poleVis = vis(pole.x, 0, pole.z);
    const lineLen = Math.hypot(poleVis.x, poleVis.z);
    const line = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.02, lineLen), white);
    line.position.set(poleVis.x / 2, 0.03, poleVis.z / 2);
    line.rotation.y = side * Math.PI / 4;
    group.add(line);
    const mkBar = (w: number, d: number, x: number, z: number) => {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(w, 0.02, d), white);
      bar.position.copy(vis(x, 0.032, z));
      group.add(bar);
    };
    const x0 = side * 0.55;
    const x1 = side * 1.45;
    mkBar(Math.abs(x1 - x0), 0.07, (x0 + x1) / 2, -1.05);
    mkBar(Math.abs(x1 - x0), 0.07, (x0 + x1) / 2, 1.05);
    mkBar(0.07, 2.1, x1, 0);
    mkBar(0.07, 2.1, x0, 0);
  }
  group.add(flatShape([[-0.36, -0.28], [0.36, -0.28], [0.36, 0.22], [0, 0.52], [-0.36, 0.22]], 0.038, white));

  // ---- Outfield wall: ONE smooth padded curve at the physics radius,
  // consistent height, integrated ads, trim cap, true distance markers.
  const wallH = cfg.wallHeightM;
  const wallMat = new THREE.MeshStandardMaterial({
    map: wallTexture(cfg), roughness: 0.85, side: THREE.DoubleSide,
  });
  group.add(curvedBand(-52, 52,
    (deg) => arcPt(deg, wallRadiusAt(deg, cfg), 0),
    (deg) => arcPt(deg, wallRadiusAt(deg, cfg), wallH),
    wallMat));
  const capMat = new THREE.MeshStandardMaterial({ color: pal.wallTrim, roughness: 0.5, side: THREE.DoubleSide });
  group.add(curvedBand(-52, 52,
    (deg) => arcPt(deg, wallRadiusAt(deg, cfg) - 0.06, wallH),
    (deg) => arcPt(deg, wallRadiusAt(deg, cfg) + 0.6, wallH + 0.05),
    capMat));
  const wallBackMat = new THREE.MeshStandardMaterial({ color: pal.fascia, roughness: 0.95, side: THREE.DoubleSide });
  group.add(curvedBand(-52, 52,
    (deg) => arcPt(deg, wallRadiusAt(deg, cfg) + 0.6, 0),
    (deg) => arcPt(deg, wallRadiusAt(deg, cfg) + 0.6, wallH + 0.05),
    wallBackMat));
  // Solid apron/foundation filling the hollow trench between the
  // wall back and the grandstand front in every park. The sloped
  // top runs from the wall cap to the fascia base; the vertical
  // foundation closes the front, so the stands sit on structure
  // instead of floating over a gap. Physics supportsAt mirrors
  // this exact slope.
  const apronMat = new THREE.MeshStandardMaterial({
    color: pal.standsAlt, roughness: 0.96, side: THREE.DoubleSide,
  });
  const apronTrimMat = new THREE.MeshStandardMaterial({
    color: pal.wallTrim, roughness: 0.65, side: THREE.DoubleSide,
  });
  group.add(curvedBand(-58, 58,
    (deg) => arcPt(deg, wallRadiusAt(deg, cfg) + 0.55, wallH + 0.02),
    (deg) => arcPt(deg, grandstandFrontR(deg, cfg) - 0.18, 4.18),
    apronMat));
  group.add(curvedBand(-58, 58,
    (deg) => arcPt(deg, grandstandFrontR(deg, cfg) - 0.18, 0),
    (deg) => arcPt(deg, grandstandFrontR(deg, cfg) - 0.18, 4.18),
    apronMat));
  group.add(curvedBand(-58, 58,
    (deg) => arcPt(deg, grandstandFrontR(deg, cfg) - 0.24, 4.12),
    (deg) => arcPt(deg, grandstandFrontR(deg, cfg) - 0.1, 4.24),
    apronTrimMat));
  // Distance markers flush on the curve, labelled with the park's real
  // distances at those angles.
  // Markers at the foul poles (±45°), the alleys (±22.5°) and centre,
  // reading the park's true radius in feet at that exact spot.
  for (const deg of MARKER_ANGLES) {
    // Curved ribbon hugging the wall arc — a flat plane's edges sat
    // BEHIND the curved wall surface and clipped into it. The ribbon
    // follows wallRadiusAt at every sampled angle, offset just inside
    // the padding, so it can never intersect the wall or the ads.
    const feet = markerFeet(deg, cfg);
    const halfSpan = 1.9; // degrees of arc (~3.4 m at the wall)
    const marker = curvedBand(deg - halfSpan, deg + halfSpan,
      (d) => arcPt(d, wallRadiusAt(d, cfg) - 0.14, wallH - 1.18),
      (d) => arcPt(d, wallRadiusAt(d, cfg) - 0.14, wallH - 0.22),
      new THREE.MeshBasicMaterial({ map: markerTexture(String(feet)), side: THREE.DoubleSide }));
    group.add(marker);
  }

  // Painted emblem in centre-field grass
  const emblem = new THREE.Mesh(
    new THREE.CircleGeometry(7.5, 36),
    new THREE.MeshBasicMaterial({
      map: canvasTexture(256, 256, (c) => {
        c.clearRect(0, 0, 256, 256);
        c.strokeStyle = "rgba(255,214,64,0.85)";
        c.lineWidth = 9;
        c.beginPath(); c.arc(128, 128, 104, 0, Math.PI * 2); c.stroke();
        c.fillStyle = "rgba(255,255,255,0.9)";
        c.font = "900 92px system-ui, sans-serif";
        c.textAlign = "center"; c.textBaseline = "middle";
        c.fillText("HR", 128, 132);
      }),
      transparent: true, opacity: 0.5, depthWrite: false,
    }),
  );
  emblem.rotation.x = -Math.PI / 2;
  const emblemPos = vis(0, 0, cfg.wallCentreM * 0.7);
  emblem.position.set(emblemPos.x, 0.03, emblemPos.z);
  group.add(emblem);

  // Foul poles on the lines at the wall, with fair-side wings
  const poleMats: THREE.MeshStandardMaterial[] = [];
  for (const side of [-1, 1] as const) {
    const poleMat = std("#e8c832", 0.45, 0.15);
    poleMat.emissive = new THREE.Color("#e8c832");
    poleMat.emissiveIntensity = 0;
    poleMats.push(poleMat);
    const pole = foulPolePos(cfg, side);
    const pos = vis(pole.x, 0, pole.z);
    const poleMesh = new THREE.Mesh(
      new THREE.CylinderGeometry(0.2, 0.24, FOUL_POLE_HEIGHT_M, 14), poleMat);
    poleMesh.position.set(pos.x, FOUL_POLE_HEIGHT_M / 2, pos.z);
    poleMesh.castShadow = true;
    group.add(poleMesh);
    const wing = new THREE.Mesh(
      new THREE.BoxGeometry(0.85, FOUL_POLE_HEIGHT_M * 0.72, 0.06), poleMat);
    const wingPos = vis(pole.x - side * 0.55, 0, pole.z - 0.55);
    wing.position.set(wingPos.x, FOUL_POLE_HEIGHT_M * 0.55, wingPos.z);
    wing.rotation.y = side * Math.PI / 4;
    group.add(wing);
  }

  // ---- Grandstand: four steep curved tiers following the wall
  // curve (front row just behind the wall at every angle), fascia
  // lettering, bunting, crowd, roof rim over the top row. Geometry
  // comes from stadiums.ts GRANDSTAND — the same numbers physics
  // lands balls in the seats with, and boards/floodlights mount on
  // the roof edge behind the top row.
  const tierR = (deg: number, tier: number) =>
    grandstandFrontR(deg, cfg) + tier * GRANDSTAND.tierDepthM;
  const tierY = (tier: number) => GRANDSTAND.baseYM + tier * GRANDSTAND.tierRiseM;
  for (let tier = 0; tier < GRANDSTAND.tiers; tier++) {
    const yBase = tierY(tier);
    const tierMat = new THREE.MeshStandardMaterial({
      color: tier % 2 ? pal.stands : pal.standsAlt, roughness: 0.95, side: THREE.DoubleSide,
    });
    group.add(curvedBand(-58, 58,
      (deg) => arcPt(deg, tierR(deg, tier), yBase - 1),
      (deg) => arcPt(deg, tierR(deg, tier), yBase + GRANDSTAND.deckFrontM),
      tierMat));
    group.add(curvedBand(-58, 58,
      (deg) => arcPt(deg, tierR(deg, tier), yBase + GRANDSTAND.deckFrontM),
      (deg) => arcPt(deg, tierR(deg, tier) + GRANDSTAND.tierDepthM, yBase + GRANDSTAND.deckBackM),
      tierMat));
    // Seat benches: one strip per crowd row, on the deck slope, so
    // every spectator visibly sits IN the stands.
    const benchMat = new THREE.MeshStandardMaterial({
      color: pal.fascia, roughness: 0.9, side: THREE.DoubleSide,
    });
    for (let row = 0; row < 5; row++) {
      const off = 0.7 + row * 0.85;
      const deckY = yBase + GRANDSTAND.deckFrontM +
        (off / GRANDSTAND.tierDepthM) * (GRANDSTAND.deckBackM - GRANDSTAND.deckFrontM);
      // Seat cushion strip + backrest ribbon behind it, so each row
      // reads as a row of seats, not a painted stripe on a slope.
      group.add(curvedBand(-58, 58,
        (deg) => arcPt(deg, tierR(deg, tier) + off - 0.42, deckY + 0.03),
        (deg) => arcPt(deg, tierR(deg, tier) + off + 0.34, deckY + 0.13),
        benchMat));
      group.add(curvedBand(-58, 58,
        (deg) => arcPt(deg, tierR(deg, tier) + off + 0.34, deckY + 0.1),
        (deg) => arcPt(deg, tierR(deg, tier) + off + 0.46, deckY + 0.58),
        benchMat));
    }
  }
  const fasciaMat = new THREE.MeshStandardMaterial({
    map: fasciaTexture(cfg), roughness: 0.8, side: THREE.DoubleSide,
  });
  group.add(curvedBand(-54, 54,
    (deg) => arcPt(deg, grandstandFrontR(deg, cfg) - 0.18, 4.1),
    (deg) => arcPt(deg, grandstandFrontR(deg, cfg) - 0.18, 6.0),
    fasciaMat));
  const buntColors = {
    "dusk-city": ["#e63946", "#f8fafc", "#1d4ed8"],
    "harbor-day": ["#0f5e6b", "#f8fafc", "#e63946"],
    "neon-dome": ["#22d3ee", "#e879f9", "#a78bfa"],
    "mesa-desert": ["#c2410c", "#f59e0b", "#7c3f21"],
    "palm-cove": ["#ff6b4a", "#ffd23e", "#0e9bb5"],
    "aurora-night": ["#2ee6a8", "#38b6ff", "#a78bfa"],
  }[pal.vibe];
  for (let deg = -54; deg < 54; deg += 3) {
    const rad = (deg * Math.PI) / 180;
    const br = grandstandFrontR(deg, cfg) - 0.42;
    const pos = vis(Math.sin(rad) * br, 0, Math.cos(rad) * br);
    const tri = new THREE.Mesh(
      new THREE.ConeGeometry(0.48, 0.95, 3),
      new THREE.MeshStandardMaterial({
        color: buntColors[Math.abs(Math.round(deg / 3)) % 3], roughness: 0.85, side: THREE.DoubleSide,
      }),
    );
    tri.position.set(pos.x, 5.02, pos.z);
    tri.rotation.set(Math.PI, -rad, 0);
    tri.scale.z = 0.18;
    group.add(tri);
  }
  // Seating is a GRID, not a scatter: every row filled seat by seat
  // (~0.69 m apart in presented space, aisle gaps every 19 degrees),
  // then shuffled so crowd-density thinning (mesh.count prefix)
  // still empties the bowl evenly. The old 2000 random fans over
  // 20 rows x ~260 m of arc meant one person every ~2.5 m — sparse
  // dots on empty tiers, the "crowd is tiny" read.
  const shufflePeople = (arr: CrowdPerson[]): CrowdPerson[] => {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      const tmp = arr[i] as CrowdPerson;
      arr[i] = arr[j] as CrowdPerson;
      arr[j] = tmp;
    }
    return arr;
  };
  const crowdColors = ["#e63946", "#f8fafc", "#1d7fe0", "#ffc61a", "#ff7ad9", "#22b84f", "#ff8a3a", "#7c5cd6", "#38b6ff", "#f2f4f8", "#e81f36", "#2b5cab", "#ffd9a0", "#5ee0c8"];
  const skinTones = ["#f2c79b", "#e0a878", "#b97a4e", "#7c4a2d", "#5a3420"];
  const capColors = ["#1d4ed8", "#c81e3a", "#0f766e", "#f59e0b", "#1c1c22", "#f8fafc", "#7c3aed"];
  const hairColors = ["#1c1c22", "#3a2415", "#6b4423", "#b08a4f", "#d9d9d9"];
  const pantsColors = ["#2b3a52", "#3f4a5a", "#6b5a43", "#24304a", "#7a7f88"];
  const pick = (arr: string[]) => arr[Math.floor(rnd() * arr.length)] as string;
  const person = (
    pos: THREE.Vector3, deckY: number, rotY: number, deg: number,
  ): CrowdPerson => {
    const shirt = pick(crowdColors);
    const hasCap = rnd() < 0.55;
    return {
      x: pos.x, y: deckY + 0.12, z: pos.z, rotY,
      scale: rnd() < 0.08 ? 0.78 + rnd() * 0.08 : 0.98 + rnd() * 0.2,
      phase: deg / 360,
      shirt,
      // Two-tone shirts on about half the bowl; the rest solid.
      accent: rnd() < 0.5 ? pick(crowdColors) : shirt,
      skin: pick(skinTones),
      cap: hasCap ? pick(capColors) : pick(hairColors),
      pants: pick(pantsColors), armSkin: rnd() < 0.55, hasCap,
      width: 0.88 + rnd() * 0.32, height: 0.92 + rnd() * 0.16,
    };
  };
  seed = 1234;
  const outfieldPeople: CrowdPerson[] = [];
  for (let tier = 0; tier < GRANDSTAND.tiers; tier++) {
    for (let row = 0; row < 5; row++) {
      const off = 0.7 + row * 0.85;
      const deckY = tierY(tier) + GRANDSTAND.deckFrontM +
        (off / GRANDSTAND.tierDepthM) * (GRANDSTAND.deckBackM - GRANDSTAND.deckFrontM);
      let deg = -57 + (row % 2) * 0.22;
      while (deg < 57) {
        const r = tierR(deg, tier) + off;
        const aisle = Math.abs(((deg + 9.5) % 19 + 19) % 19 - 9.5) < 0.55;
        if (!aisle) {
          const jd = deg + (rnd() - 0.5) * 0.12;
          const rad = (jd * Math.PI) / 180;
          const pos = vis(Math.sin(rad) * r, 0, Math.cos(rad) * r);
          outfieldPeople.push(person(pos, deckY, -rad + (rnd() - 0.5) * 0.14, jd));
        }
        deg += (1.12 / r) * 57.2958;
      }
    }
  }
  const crowdSets: { mesh: THREE.InstancedMesh; total: number }[] = [];
  shufflePeople(outfieldPeople);
  makeCrowd(outfieldPeople, (sets) => {
    for (const set of sets) { group.add(set.mesh); crowdSets.push(set); }
  });
  // Pennant flags flying along the roof edge + warm string lights
  // tracing the fascia — festival dressing from the renders.
  {
    const flagCols = {
      "dusk-city": ["#1d7fe0", "#ffc61a", "#e63946", "#f8fafc", "#ff7ad9"],
      "harbor-day": ["#0f5e6b", "#f8fafc", "#e63946", "#38b6ff", "#ffd23e"],
      "neon-dome": ["#22d3ee", "#e879f9", "#a78bfa", "#f472b6", "#38b6ff"],
      "mesa-desert": ["#c2410c", "#f59e0b", "#b91c1c", "#fde68a", "#7c3f21"],
      "palm-cove": ["#ff6b4a", "#ffd23e", "#0e9bb5", "#ff7ad9", "#5ee0c8"],
      "aurora-night": ["#2ee6a8", "#38b6ff", "#a78bfa", "#e8f4ff", "#2ee6a8"],
    }[pal.vibe];
    const flagShape = new THREE.Shape();
    flagShape.moveTo(0, 0); flagShape.lineTo(2.6, -0.55); flagShape.lineTo(0, -1.15); flagShape.closePath();
    const flagInst = new THREE.InstancedMesh(new THREE.ShapeGeometry(flagShape),
      new THREE.MeshStandardMaterial({ roughness: 0.85, side: THREE.DoubleSide }), 13);
    const poleInst = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.09, 0.11, 5.6, 8),
      std("#2b3a52", 0.6, 0.4), 13);
    const fd = new THREE.Object3D();
    const fc = new THREE.Color();
    let fi = 0;
    for (let deg = -54; deg <= 54; deg += 9) {
      const rad = (deg * Math.PI) / 180;
      const r = grandstandTopR(deg, cfg) + 3.2;
      const pos = vis(Math.sin(rad) * r, 0, Math.cos(rad) * r);
      fd.position.set(pos.x, ROOF_Y_M + 2.4, pos.z);
      fd.rotation.set(0, 0, 0);
      fd.updateMatrix();
      poleInst.setMatrixAt(fi, fd.matrix);
      fd.position.set(pos.x, ROOF_Y_M + 5.1, pos.z);
      fd.rotation.set(0, -rad + 0.5, 0);
      fd.updateMatrix();
      flagInst.setMatrixAt(fi, fd.matrix);
      flagInst.setColorAt(fi, fc.set(flagCols[Math.abs(Math.round(deg / 9)) % flagCols.length] as string));
      fi++;
    }
    group.add(flagInst, poleInst);
    const bulbGeo = new THREE.SphereGeometry(0.11, 8, 6);
    const bulbInst = new THREE.InstancedMesh(bulbGeo, new THREE.MeshBasicMaterial({ color: "#ffe9a8" }), 90);
    const bd = new THREE.Object3D();
    for (let i = 0; i < 90; i++) {
      const deg = -56 + (i / 89) * 112;
      const rad = (deg * Math.PI) / 180;
      const r = grandstandFrontR(deg, cfg) - 0.55;
      const pos = vis(Math.sin(rad) * r, 0, Math.cos(rad) * r);
      bd.position.set(pos.x, 6.35 - Math.abs(Math.sin(i * 1.7)) * 0.35, pos.z);
      bd.updateMatrix();
      bulbInst.setMatrixAt(i, bd.matrix);
    }
    group.add(bulbInst);
  }
  // Roof rim over the top row — boards mount on this edge, behind
  // every seat, so they never block the crowd's view of the field.
  const roofMat = new THREE.MeshStandardMaterial({ color: pal.fascia, roughness: 0.9, side: THREE.DoubleSide });
  group.add(curvedBand(-58, 58,
    (deg) => arcPt(deg, grandstandTopR(deg, cfg) - 1.5, ROOF_Y_M - 0.5),
    (deg) => arcPt(deg, grandstandTopR(deg, cfg) + 6, ROOF_Y_M + 0.3),
    roofMat));
  if (pal.dome) {
    // Neon dome ring + translucent shell sector over the outfield.
    // Shell base sits behind the boards/floodlights (topR + 12) and
    // rises steeply enough that they are INSIDE the dome; physics
    // bounces monster shots off this exact sloped surface.
    const neonMat = new THREE.MeshBasicMaterial({ color: pal.wallTrim, side: THREE.DoubleSide });
    group.add(curvedBand(-62, 62,
      (deg) => arcPt(deg, grandstandTopR(deg, cfg) + 12, ROOF_Y_M + 0.2),
      (deg) => arcPt(deg, grandstandTopR(deg, cfg) + 12, ROOF_Y_M + 0.9),
      neonMat));
    group.add(curvedBand(-62, 62,
      (deg) => arcPt(deg, grandstandTopR(deg, cfg) + 12, ROOF_Y_M + 0.9),
      (deg) => arcPt(deg, grandstandTopR(deg, cfg) - 6, ROOF_Y_M + 23.2),
      new THREE.MeshStandardMaterial({
        color: "#8fb6ff", roughness: 0.4, transparent: true, opacity: 0.16,
        side: THREE.DoubleSide, depthWrite: false,
      })));
    // Neon latitude rings + ribs tracing the shell, cyan and
    // magenta alternating — the dome reads as a lit structure,
    // not a grey bubble.
    const ringCols = ["#22d3ee", "#e879f9", "#22d3ee", "#a78bfa"];
    for (let i = 0; i < 4; i++) {
      const t = 0.22 + i * 0.24;
      const rOff = 12 - 18 * t;
      const y = ROOF_Y_M + 0.9 + 22.3 * t;
      group.add(curvedBand(-62, 62,
        (deg) => arcPt(deg, grandstandTopR(deg, cfg) + rOff, y - 0.22),
        (deg) => arcPt(deg, grandstandTopR(deg, cfg) + rOff, y + 0.22),
        new THREE.MeshBasicMaterial({ color: ringCols[i], side: THREE.DoubleSide })));
    }
    for (let deg = -60; deg <= 60; deg += 12) {
      const ribMat = new THREE.MeshBasicMaterial({
        color: deg % 24 === 0 ? "#e879f9" : "#22d3ee", side: THREE.DoubleSide,
      });
      group.add(curvedBand(deg - 0.35, deg + 0.35,
        (d) => arcPt(d, grandstandTopR(d, cfg) + 12, ROOF_Y_M + 0.9),
        (d) => arcPt(d, grandstandTopR(d, cfg) - 6, ROOF_Y_M + 23.2),
        ribMat, 2));
    }
  }

  // Skyline silhouettes behind the stands (downtown parks)
  if (pal.skyline) {
    const skylineMat = new THREE.MeshStandardMaterial({
      roughness: 1,
      map: canvasTexture(128, 256, (c) => {
        c.fillStyle = "#5d74a8";
        c.fillRect(0, 0, 128, 256);
        let sd = 55;
        const r2 = () => { sd = (sd * 1103515245 + 12345) % 2147483648; return sd / 2147483648; };
        for (let y = 10; y < 246; y += 16) {
          for (let x = 8; x < 118; x += 14) {
            c.fillStyle = r2() > 0.45 ? "rgba(255,224,150,0.9)" : "rgba(20,36,64,0.9)";
            c.fillRect(x, y, 8, 10);
          }
        }
      }),
    });
    for (let i = 0; i < 18; i++) {
      const deg = -78 + rnd() * 156;
      const rad = (deg * Math.PI) / 180;
      const r = baseR + 78 + rnd() * 55;
      const hgt = 17 + rnd() * 24;
      const pos = vis(Math.sin(rad) * r, 0, Math.cos(rad) * r);
      const tower = new THREE.Mesh(new THREE.BoxGeometry(10 + rnd() * 14, hgt, 10), skylineMat);
      tower.position.set(pos.x, hgt / 2, pos.z);
      tower.rotation.y = -rad;
      group.add(tower);
    }
  }

  // Horizon dressing per park — the silhouette beyond the stands
  // is each place's identity: downtown towers (skyline above),
  // harbour water + lighthouse + sails, red mesa buttes + cacti,
  // palm-fringed ocean, snow peaks + pine forest under the aurora.
  // The old build gave every open park the same purple ridges and
  // palms, so parks differed only by palette.
  {
    const ridge = (z: number, hBase: number, color: string, seedOff: number) => {
      const shape = new THREE.Shape();
      shape.moveTo(-360, 0);
      let sd = seedOff;
      const r2 = () => { sd = (sd * 1103515245 + 12345) % 2147483648; return sd / 2147483648; };
      for (let x = -360; x <= 360; x += 57) {
        shape.lineTo(x + 28, hBase + r2() * hBase * 0.75);
        shape.lineTo(x + 57, hBase * (0.5 + r2() * 0.35));
      }
      shape.lineTo(360, 0);
      shape.closePath();
      const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shape),
        new THREE.MeshBasicMaterial({ color, fog: false }));
      mesh.position.set(0, 0, z);
      group.add(mesh);
      return shape;
    };
    const sea = (color: string, sparkle: string) => {
      const water = new THREE.Mesh(new THREE.PlaneGeometry(760, 190),
        new THREE.MeshBasicMaterial({ color, fog: false }));
      water.rotation.x = -Math.PI / 2;
      water.position.set(0, -0.4, -300);
      group.add(water);
      for (let i = 0; i < 26; i++) {
        const strip = new THREE.Mesh(new THREE.PlaneGeometry(14 + rnd() * 30, 0.9),
          new THREE.MeshBasicMaterial({ color: sparkle, transparent: true, opacity: 0.5, fog: false }));
        strip.rotation.x = -Math.PI / 2;
        strip.position.set(-300 + rnd() * 600, -0.3, -225 - rnd() * 130);
        group.add(strip);
      }
    };
    const palmTree = (px: number, pz: number, lean: number, hgt = 13) => {
      const palm = new THREE.Group();
      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.55, hgt, 8), std("#6b4a2f", 1));
      trunk.position.y = hgt / 2;
      trunk.rotation.z = lean;
      palm.add(trunk);
      const topX = -Math.sin(lean) * hgt;
      const frondMat = std("#1e7a3c", 0.95);
      frondMat.side = THREE.DoubleSide;
      for (let f = 0; f < 7; f++) {
        const frond = new THREE.Mesh(new THREE.ConeGeometry(0.55, 6.4, 5), frondMat);
        const a = (f / 7) * Math.PI * 2;
        frond.position.set(topX + Math.cos(a) * 2.4, hgt + 0.6, Math.sin(a) * 2.4);
        frond.rotation.set(Math.sin(a) * 1.15, 0, -Math.cos(a) * 1.15);
        frond.scale.z = 0.22;
        palm.add(frond);
      }
      palm.position.set(px, 0, pz);
      group.add(palm);
    };
    if (pal.vibe === "dusk-city") {
      ridge(-335, 30, "#8d6aa8", 31337);
      ridge(-292, 18, "#6d5494", 2718);
    } else if (pal.vibe === "harbor-day") {
      sea("#1b7fb8", "#bfe8ff");
      // Lighthouse on the left-field point, striped, lamp lit.
      const light = new THREE.Group();
      for (let i = 0; i < 4; i++) {
        const seg = new THREE.Mesh(
          new THREE.CylinderGeometry(3.4 - i * 0.45, 3.85 - i * 0.45, 7, 14),
          std(i % 2 ? "#f8fafc" : "#d92c14", 0.8));
        seg.position.y = 3.5 + i * 7;
        light.add(seg);
      }
      const lampRoom = new THREE.Mesh(new THREE.CylinderGeometry(2.1, 2.1, 3.4, 10), std("#1c2a47", 0.6));
      lampRoom.position.y = 29.5;
      const lampGlow = new THREE.Sprite(new THREE.SpriteMaterial({
        map: glow, color: "#fff2c8", transparent: true, opacity: 0.85,
        depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
      }));
      lampGlow.scale.set(26, 26, 1);
      lampGlow.position.y = 29.5;
      light.add(lampRoom, lampGlow);
      light.position.set(-178, 0, -238);
      light.scale.setScalar(1.55);
      group.add(light);
      // Sailboats drifting on the harbour.
      for (const [bx, bz, bs] of [[-118, -240, 1.7], [36, -262, 2.1], [148, -234, 1.45], [232, -268, 1.8]] as [number, number, number][]) {
        const boat = new THREE.Group();
        const hull = new THREE.Mesh(new THREE.BoxGeometry(11, 1.8, 2.6), std("#274b73", 0.8));
        hull.position.y = 0.9;
        const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 15, 6), std("#5a4632", 0.9));
        mast.position.y = 8.5;
        const sailShape = new THREE.Shape();
        sailShape.moveTo(0, 0); sailShape.lineTo(0, 13.5); sailShape.lineTo(6.8, 0.6); sailShape.closePath();
        const sail = new THREE.Mesh(new THREE.ShapeGeometry(sailShape),
          new THREE.MeshBasicMaterial({ color: "#ffffff", side: THREE.DoubleSide, fog: false }));
        sail.position.set(0.2, 1.8, 0);
        const jibShape = new THREE.Shape();
        jibShape.moveTo(0, 0); jibShape.lineTo(0, 11); jibShape.lineTo(-5.2, 0.6); jibShape.closePath();
        const jib = new THREE.Mesh(new THREE.ShapeGeometry(jibShape),
          new THREE.MeshBasicMaterial({ color: "#ffe9a8", side: THREE.DoubleSide, fog: false }));
        jib.position.set(-0.2, 1.8, 0);
        boat.add(hull, mast, sail, jib);
        boat.position.set(bx, 0, bz);
        boat.scale.setScalar(bs);
        group.add(boat);
      }
      // Gulls wheeling over the water.
      const gullMat = new THREE.MeshBasicMaterial({ color: "#ffffff", fog: false });
      for (let i = 0; i < 9; i++) {
        const gull = new THREE.Group();
        for (const side of [-1, 1] as const) {
          const wing = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.16, 0.5), gullMat);
          wing.position.x = side * 1.25;
          wing.rotation.z = side * 0.42;
          gull.add(wing);
        }
        gull.position.set(-220 + rnd() * 440, 62 + rnd() * 55, -250 - rnd() * 60);
        group.add(gull);
      }
    } else if (pal.vibe === "mesa-desert") {
      // Flat-topped red buttes in two hazy layers.
      const butte = (cx: number, w: number, hgt: number, z: number, color: string) => {
        const shape = new THREE.Shape();
        shape.moveTo(cx - w / 2, 0);
        shape.lineTo(cx - w * 0.34, hgt * 0.72);
        shape.lineTo(cx - w * 0.3, hgt);
        shape.lineTo(cx + w * 0.3, hgt);
        shape.lineTo(cx + w * 0.36, hgt * 0.66);
        shape.lineTo(cx + w / 2, 0);
        shape.closePath();
        const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shape),
          new THREE.MeshBasicMaterial({ color, fog: false }));
        mesh.position.z = z;
        group.add(mesh);
      };
      butte(-215, 230, 72, -338, "#6e3446");
      butte(60, 300, 88, -345, "#63303f");
      butte(275, 190, 62, -332, "#6e3446");
      butte(-150, 190, 50, -282, "#5f2d1e");
      butte(190, 230, 56, -288, "#6b351f");
      // Saguaros beyond the corners.
      const cactusMat = std("#1e6b3c", 0.95);
      for (const [px, pz, ph] of [[-96, -66, 8.5], [98, -62, 7.5], [-78, -92, 6.5], [80, -96, 9]] as [number, number, number][]) {
        const cactus = new THREE.Group();
        const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.65, ph, 9), cactusMat);
        trunk.position.y = ph / 2;
        cactus.add(trunk);
        for (const side of [-1, 1] as const) {
          const armH = ph * (0.32 + rnd() * 0.14);
          const elbow = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 1.7, 8), cactusMat);
          elbow.rotation.z = Math.PI / 2;
          elbow.position.set(side * 1.15, ph * 0.52, 0);
          const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.38, armH, 8), cactusMat);
          arm.position.set(side * 1.95, ph * 0.52 + armH / 2, 0);
          cactus.add(elbow, arm);
        }
        cactus.position.set(px, 0, pz);
        group.add(cactus);
      }
    } else if (pal.vibe === "palm-cove") {
      sea("#0e9bb5", "#d8fff4");
      palmTree(-88, -62, 0.16); palmTree(90, -60, -0.15);
      palmTree(-70, -84, 0.08, 15); palmTree(72, -86, -0.08, 15);
      palmTree(-112, -44, 0.2, 11); palmTree(114, -42, -0.2, 11);
      palmTree(-52, -104, 0.05, 16); palmTree(54, -106, -0.05, 16);
      // Beach umbrellas dotted beyond the wall.
      const umbCols = ["#ff6b4a", "#ffd23e", "#38b6ff", "#ff7ad9"];
      for (let i = 0; i < 8; i++) {
        const side = i % 2 === 0 ? -1 : 1;
        const ux = side * (62 + rnd() * 55);
        const uz = -52 - rnd() * 46;
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 3.4, 6), std("#f8fafc", 0.8));
        pole.position.set(ux, 1.7, uz);
        const canopy = new THREE.Mesh(new THREE.ConeGeometry(2.7, 1.1, 10),
          std(umbCols[i % umbCols.length] as string, 0.85));
        canopy.position.set(ux, 3.6, uz);
        group.add(pole, canopy);
      }
    } else if (pal.vibe === "aurora-night") {
      // Snow peaks: dark blue-grey ridges with pale caps, then a
      // pine forest silhouette in front of them.
      ridge(-340, 52, "#274a6b", 4242);
      ridge(-296, 34, "#16283f", 1717);
      const capMat = new THREE.MeshBasicMaterial({ color: "#b9d4ee", fog: false });
      for (const [cx, cy, cw] of [[-240, 60, 40], [-90, 74, 48], [70, 66, 44], [225, 56, 38]] as [number, number, number][]) {
        const capShape = new THREE.Shape();
        capShape.moveTo(cx - cw / 2, cy - 13);
        capShape.lineTo(cx, cy + 9);
        capShape.lineTo(cx + cw / 2, cy - 13);
        capShape.lineTo(cx + cw * 0.18, cy - 7);
        capShape.lineTo(cx, cy - 12);
        capShape.lineTo(cx - cw * 0.18, cy - 7);
        capShape.closePath();
        const cap = new THREE.Mesh(new THREE.ShapeGeometry(capShape), capMat);
        cap.position.z = -338;
        group.add(cap);
      }
      const pineMat = std("#0d2b26", 1);
      const pineTrunk = std("#2b1d12", 1);
      for (let i = 0; i < 46; i++) {
        const side = i % 2 === 0 ? -1 : 1;
        const deg = side * (46 + rnd() * 34);
        const rad = (deg * Math.PI) / 180;
        const r = grandstandTopR(deg, cfg) + 10 + rnd() * 34;
        const pos = vis(Math.sin(rad) * r, 0, Math.cos(rad) * r);
        const hgt = 8 + rnd() * 7;
        const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.42, hgt * 0.3, 6), pineTrunk);
        trunk.position.set(pos.x, hgt * 0.15, pos.z);
        group.add(trunk);
        for (let tier = 0; tier < 3; tier++) {
          const cone = new THREE.Mesh(
            new THREE.ConeGeometry((2.5 - tier * 0.62) * (hgt / 11), hgt * 0.42, 8), pineMat);
          cone.position.set(pos.x, hgt * (0.42 + tier * 0.24), pos.z);
          group.add(cone);
        }
      }
    }
  }

  // ---- Bonus boards: centre Jumbotron + both alleys, mounted on
  // the roof edge BEHIND the top row. Each loops fictional-brand ads
  // in random order (no bonus-value text on the boards — the hit
  // card itemises the payout). Built at exact physics size × the
  // shell-compression scale, so the visible face IS the hitbox: a
  // ball that touches it always registers, never clips through.
  const boards: BoardScreen[] = [];
  const bulbMat = new THREE.MeshBasicMaterial({ color: "#ffe9a8" });
  bonusBoards(cfg).forEach((b, bi) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1024; canvas.height = 448;
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 4;
    const brandIndex = (bi * 4 + Math.floor(rnd() * BRANDS.length)) % BRANDS.length;
    boards.push({
      canvas, texture, brandIndex,
      nextSwapAt: 2.5 + rnd() * 4 + bi * 1.7,
      lastKey: "",
    });
    // Curved arc segment hugging the roof edge: every point of the
    // board sits at grandstandTopR(angle) + a small offset, so the
    // bottom edge, struts and bulbs all follow the stadium curve.
    // (The old flat slab's inner end sat in front of the roof and
    // its outer end metres behind it — visibly misaligned, worst
    // on the side boards.) Physics tests the same arc slab.
    const a0 = b.angleDeg - b.halfSpanDeg;
    const a1 = b.angleDeg + b.halfSpanDeg;
    const frameMat = std("#101c38", 0.55, 0.25);
    frameMat.side = THREE.DoubleSide;
    // Backing frame, slightly larger than the screen on every side.
    group.add(curvedBand(a0 - 0.35, a1 + 0.35,
      (deg) => arcPt(deg, grandstandTopR(deg, cfg) + 1.55, b.yBot - 0.18),
      (deg) => arcPt(deg, grandstandTopR(deg, cfg) + 1.55, b.yTop + 0.18),
      frameMat));
    // Screen face on the physics front surface.
    const screenMat = new THREE.MeshBasicMaterial({ map: texture, side: THREE.DoubleSide });
    group.add(curvedBand(a0 + 0.3, a1 - 0.3,
      (deg) => arcPt(deg, grandstandTopR(deg, cfg) + 1.05, b.yBot + 0.35),
      (deg) => arcPt(deg, grandstandTopR(deg, cfg) + 1.05, b.yTop - 0.35),
      screenMat));
    // Top/bottom rails wrapping the arc (horizontal strips).
    for (const railY of [b.yBot - 0.18, b.yTop + 0.18]) {
      group.add(curvedBand(a0 - 0.35, a1 + 0.35,
        (deg) => arcPt(deg, grandstandTopR(deg, cfg) + 0.8, railY),
        (deg) => arcPt(deg, grandstandTopR(deg, cfg) + 1.7, railY),
        frameMat));
    }
    // Side caps closing the arc ends, tangent to the curve there.
    for (const endDeg of [a0, a1]) {
      const rad = (endDeg * Math.PI) / 180;
      const r = grandstandTopR(endDeg, cfg) + 1.25;
      const cap = new THREE.Mesh(new THREE.BoxGeometry(0.55, b.h + 0.36, 1.1), frameMat);
      const pos = vis(Math.sin(rad) * r, b.y, Math.cos(rad) * r);
      cap.position.copy(pos);
      cap.rotation.y = faceHome(Math.sin(rad) * r, Math.cos(rad) * r);
      cap.scale.set(visScale(r), 1, visScale(r));
      cap.castShadow = true;
      group.add(cap);
    }
    // Struts from the roof rim up to the board back, planted on the
    // rim at their own angle — mounted, not floating off the edge.
    const strutMat = std("#334155", 0.7, 0.3);
    for (const frac of [-0.78, -0.28, 0.28, 0.78]) {
      const deg = b.angleDeg + frac * b.halfSpanDeg;
      const foot = arcPt(deg, grandstandTopR(deg, cfg) - 0.6, ROOF_Y_M - 0.25);
      const top = arcPt(deg, grandstandTopR(deg, cfg) + 1.5, b.yBot + 0.7);
      const axis = top.clone().sub(foot);
      const len = Math.max(0.4, axis.length());
      const strut = new THREE.Mesh(new THREE.BoxGeometry(0.85, len, 0.85), strutMat);
      strut.position.copy(foot.clone().add(top).multiplyScalar(0.5));
      strut.quaternion.setFromUnitVectors(UP, axis.normalize());
      strut.castShadow = true;
      group.add(strut);
    }
    // Bulbs following the top arc.
    const bulbCount = Math.max(8, Math.round(b.w / 2.4));
    for (let i = 0; i < bulbCount; i++) {
      const deg = a0 + ((a1 - a0) * i) / (bulbCount - 1);
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.19, 8, 6), bulbMat);
      bulb.position.copy(arcPt(deg, grandstandTopR(deg, cfg) + 1.05, b.yTop + 0.62));
      group.add(bulb);
    }
  });

  // Tree line beyond the wall at the corners (open-air parks)
  if (pal.trees) {
    const treeMat = std("#1d4d2a", 1);
    const trunkMat = std("#4a3421", 1);
    for (let i = 0; i < 26; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const deg = side * (50 + rnd() * 24);
      const rad = (deg * Math.PI) / 180;
      const r = grandstandTopR(deg, cfg) + 6 + rnd() * 22;
      const pos = vis(Math.sin(rad) * r, 0, Math.cos(rad) * r);
      const hgt = 7 + rnd() * 6;
      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.5, hgt * 0.45, 7), trunkMat);
      trunk.position.set(pos.x, hgt * 0.22, pos.z);
      group.add(trunk);
      const canopy = new THREE.Mesh(new THREE.SphereGeometry(2.6 + rnd() * 1.8, 12, 9), treeMat);
      canopy.position.set(pos.x, hgt * 0.45 + 2.2, pos.z);
      canopy.scale.y = 1.25;
      group.add(canopy);
    }
  }

  // ---- Floodlights: four towers behind the roof edge, lamp heads
  // facing home, glowing in every park (day games too — they read as
  // stadium furniture and as targets). Head box = exact physics
  // target × shell scale, same as the boards.
  const floodlightMats: THREE.MeshBasicMaterial[] = [];
  const floodlightGlows: THREE.Sprite[] = [];
  const lampTexture = canvasTexture(512, 192, (c) => {
    c.fillStyle = "#16233f";
    c.fillRect(0, 0, 512, 192);
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 8; col++) {
        const x = 36 + col * 63;
        const y = 34 + row * 62;
        const grad = c.createRadialGradient(x, y, 2, x, y, 26);
        grad.addColorStop(0, "#ffffff");
        grad.addColorStop(0.45, "#fff3c4");
        grad.addColorStop(1, "rgba(255,214,120,0.15)");
        c.fillStyle = grad;
        c.beginPath(); c.arc(x, y, 26, 0, Math.PI * 2); c.fill();
      }
    }
  });
  for (const f of floodlights(cfg)) {
    const r = Math.hypot(f.x, f.z);
    const scale = visScale(r);
    const pos = vis(f.x, 0, f.z);
    const towerMat = std("#3b4a63", 0.7, 0.4);
    const tower = new THREE.Mesh(
      new THREE.CylinderGeometry(0.38, 0.7, f.y, 8), towerMat);
    tower.position.set(pos.x, f.y / 2, pos.z);
    tower.castShadow = true;
    group.add(tower);
    // Cross braces so it reads as a lattice tower, not a pole.
    for (const braceY of [f.y * 0.38, f.y * 0.68]) {
      const brace = new THREE.Mesh(new THREE.BoxGeometry(3.4 * scale, 0.22, 0.22), towerMat);
      brace.position.set(pos.x, braceY, pos.z);
      brace.rotation.y = faceHome(f.x, f.z);
      group.add(brace);
    }
    const head = new THREE.Group();
    const headBox = new THREE.Mesh(
      new THREE.BoxGeometry(f.w, f.h, f.depth), std("#1c2a47", 0.6, 0.3));
    headBox.castShadow = true;
    const lampMat = new THREE.MeshBasicMaterial({ map: lampTexture });
    floodlightMats.push(lampMat);
    const lamps = new THREE.Mesh(
      new THREE.PlaneGeometry(f.w - 0.5, f.h - 0.5), lampMat);
    lamps.position.z = f.depth / 2 + 0.04;
    head.add(headBox, lamps);
    head.scale.set(scale, 1, scale);
    head.position.copy(vis(f.x, f.y, f.z));
    head.rotation.y = faceHome(f.x, f.z);
    group.add(head);
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glow,
      color: pal.vibe === "aurora-night" ? "#c8ffe8"
        : pal.vibe === "neon-dome" ? "#a5f3fc" : "#fff2c8",
      transparent: true,
      opacity: pal.dome || pal.vibe === "aurora-night" ? 0.55 : 0.28,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }));
    sprite.position.copy(vis(f.x, f.y, f.z));
    sprite.scale.set(8.5, 8.5, 1);
    floodlightGlows.push(sprite);
    group.add(sprite);
  }

  // ---- Behind home plate: backstop netting + padded ad wall,
  // grandstand with crowd, dugouts, on-deck circles. Every park gets
  // it, so reverse/replay angles and the customize orbit never stare
  // into empty grass behind the batter. Cameras stay INSIDE the net
  // (net at logic r=11.5 behind plate; batting/menu/customize cams
  // sit at r<8), so it never occludes play.
  // (crowdSets declared with the grandstand above; async GLB crowd
  // registers into it when the fan model arrives)
  {
    // Padded backstop wall with fictional-brand ads + park name.
    const backWallTex = canvasTexture(4096, 256, (c) => {
      c.fillStyle = pal.wall;
      c.fillRect(0, 0, 4096, 256);
      const offset = [...cfg.id].reduce((a, ch) => a + ch.charCodeAt(0), 0) % 8;
      for (let i = 0; i < 6; i++) {
        const brand = BRANDS[(i + offset) % BRANDS.length] as Brand;
        drawBrandPanel(c, brand, i * (4096 / 6) + 14, 42, 4096 / 6 - 28, 172, 0.62);
      }
      c.fillStyle = pal.wallTrim;
      c.fillRect(0, 0, 4096, 16);
    });
    group.add(curvedBand(126, 234,
      (deg) => arcPt(deg, 10.8, 0),
      (deg) => arcPt(deg, 10.8, 1.15),
      new THREE.MeshStandardMaterial({ map: backWallTex, roughness: 0.85, side: THREE.DoubleSide })));
    // Netting: fine grid, alpha-tested so it reads as net, not glass.
    const netTex = canvasTexture(256, 256, (c) => {
      c.clearRect(0, 0, 256, 256);
      c.strokeStyle = "rgba(220,232,245,0.85)";
      c.lineWidth = 2;
      for (let i = 0; i <= 256; i += 16) {
        c.beginPath(); c.moveTo(i, 0); c.lineTo(i, 256); c.stroke();
        c.beginPath(); c.moveTo(0, i); c.lineTo(256, i); c.stroke();
      }
    });
    netTex.wrapS = netTex.wrapT = THREE.RepeatWrapping;
    const netMat = new THREE.MeshBasicMaterial({
      map: netTex, transparent: true, opacity: 0.5, alphaTest: 0.08,
      side: THREE.DoubleSide, depthWrite: false,
    });
    group.add(curvedBand(138, 222,
      (deg) => arcPt(deg, 11.5, 1.1),
      (deg) => arcPt(deg, 11.5, 7.4),
      netMat, 46));
    // Angled side wings toward the dugouts, a touch lower.
    for (const [a0, a1] of [[118, 138], [222, 242]] as [number, number][]) {
      group.add(curvedBand(a0, a1,
        (deg) => arcPt(deg, 11.5, 1.1),
        (deg) => arcPt(deg, 11.5, 5.2),
        netMat, 12));
    }
    // Net posts + top cable.
    const postMat = std("#2b3a52", 0.6, 0.4);
    for (const deg of [138, 159, 180, 201, 222]) {
      const pos = arcPt(deg, 11.5, 0);
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, 7.6, 10), postMat);
      post.position.set(pos.x, 3.8, pos.z);
      post.castShadow = true;
      group.add(post);
    }
    group.add(curvedBand(138, 222,
      (deg) => arcPt(deg, 11.5, 7.38),
      (deg) => arcPt(deg, 11.5, 7.5),
      postMat));
    // Grandstand behind the plate: three curved tiers + fascia with
    // the park name and brand panels, facing the field.
    for (let tier = 0; tier < 3; tier++) {
      const r = 17 + tier * 7.5;
      const yBase = 2.4 + tier * 3.6;
      const tierMat = new THREE.MeshStandardMaterial({
        color: tier % 2 ? pal.stands : pal.standsAlt, roughness: 0.95, side: THREE.DoubleSide,
      });
      group.add(curvedBand(124, 236,
        (deg) => arcPt(deg, r, yBase - 1),
        (deg) => arcPt(deg, r, yBase + 2.6),
        tierMat));
      group.add(curvedBand(124, 236,
        (deg) => arcPt(deg, r, yBase + 2.6),
        (deg) => arcPt(deg, r + 7.5, yBase + 5.0),
        tierMat));
      const benchMat = new THREE.MeshStandardMaterial({
        color: pal.fascia, roughness: 0.9, side: THREE.DoubleSide,
      });
      for (let row = 0; row < 5; row++) {
        const off = 0.9 + row * 1.35;
        const deckY = yBase + 2.6 + (off / 7.5) * 2.4;
        group.add(curvedBand(124, 236,
          (deg) => arcPt(deg, r + off - 0.45, deckY + 0.03),
          (deg) => arcPt(deg, r + off + 0.36, deckY + 0.13),
          benchMat));
        group.add(curvedBand(124, 236,
          (deg) => arcPt(deg, r + off + 0.36, deckY + 0.1),
          (deg) => arcPt(deg, r + off + 0.5, deckY + 0.58),
          benchMat));
      }
    }
    group.add(curvedBand(128, 232,
      (deg) => arcPt(deg, 16.7, 4.4),
      (deg) => arcPt(deg, 16.7, 6.1),
      new THREE.MeshStandardMaterial({ map: fasciaTexture(cfg), roughness: 0.8, side: THREE.DoubleSide })));
    const backRoofMat = new THREE.MeshStandardMaterial({ color: pal.fascia, roughness: 0.9, side: THREE.DoubleSide });
    group.add(curvedBand(124, 236,
      (deg) => arcPt(deg, 38, 15.4),
      (deg) => arcPt(deg, 46, 16.4),
      backRoofMat));
    // Crowd behind the plate: same seat grid, fans facing the field.
    seed = 777;
    const backPeople: CrowdPerson[] = [];
    for (let tier = 0; tier < 3; tier++) {
      for (let row = 0; row < 5; row++) {
        const off = 0.9 + row * 1.35;
        const r = 17 + tier * 7.5 + off;
        const deckY = 2.4 + tier * 3.6 + 2.6 + (off / 7.5) * 2.4;
        let deg = 129 + (row % 2) * 0.5;
        while (deg < 231) {
          const aisle = Math.abs(((deg - 180 + 13) % 26 + 26) % 26 - 13) < 1.1;
          if (!aisle) {
            const jd = deg + (rnd() - 0.5) * 0.3;
            const rad = (jd * Math.PI) / 180;
            const pos = vis(Math.sin(rad) * r, 0, Math.cos(rad) * r);
            backPeople.push(person(pos, deckY, -rad + (rnd() - 0.5) * 0.14, jd));
          }
          deg += (0.85 / r) * 57.2958;
        }
      }
    }
    shufflePeople(backPeople);
    makeCrowd(backPeople, (sets) => {
      for (const set of sets) { group.add(set.mesh); crowdSets.push(set); }
    });
    // Dugouts down both lines: roof, bench, railing, brand board.
    for (const side of [-1, 1] as const) {
      const dug = new THREE.Group();
      const dugPos = vis(side * 18.5, 0, 5.5);
      dug.position.set(dugPos.x, 0, dugPos.z);
      dug.rotation.y = -side * 2.18; // opening faces the diamond
      const shellMat = new THREE.MeshStandardMaterial({ color: pal.fascia, roughness: 0.9 });
      const floor = new THREE.Mesh(new THREE.BoxGeometry(8.5, 0.3, 2.6), std("#8a8f98", 0.95));
      floor.position.y = 0.15;
      const back = new THREE.Mesh(new THREE.BoxGeometry(8.5, 2.5, 0.25), shellMat);
      back.position.set(0, 1.25, -1.2);
      const roof = new THREE.Mesh(new THREE.BoxGeometry(8.9, 0.18, 3.1), shellMat);
      roof.position.set(0, 2.62, -0.1);
      roof.rotation.x = 0.1;
      roof.castShadow = true;
      const bench = new THREE.Mesh(new THREE.BoxGeometry(7.6, 0.12, 0.5), std("#7a5a38", 0.85));
      bench.position.set(0, 0.62, -0.75);
      const rail = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 8.5, 8), postMat);
      rail.rotation.z = Math.PI / 2;
      rail.position.set(0, 1.05, 1.25);
      dug.add(floor, back, roof, bench, rail);
      for (let i = -4; i <= 4; i++) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 1.05, 6), postMat);
        post.position.set(i, 0.52, 1.25);
        dug.add(post);
        const helmet = new THREE.Mesh(
          new THREE.SphereGeometry(0.17, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.55),
          std(i % 2 ? "#1d4ed8" : "#c81e3a", 0.45));
        helmet.position.set(i * 0.92, 0.72, -0.75);
        dug.add(helmet);
      }
      const brand = BRANDS[(side === 1 ? 2 : 5)] as Brand;
      const adTex = canvasTexture(1024, 192, (c) => {
        drawBrandPanel(c, brand, 6, 6, 1012, 180);
      });
      const ad = new THREE.Mesh(new THREE.PlaneGeometry(7.8, 1.45),
        new THREE.MeshBasicMaterial({ map: adTex }));
      ad.position.set(0, 1.85, 1.32);
      ad.rotation.x = -0.06;
      dug.add(ad);
      group.add(dug);
    }
    // On-deck circles with a spare bat + helmet, both sides.
    for (const side of [-1, 1] as const) {
      const pos = vis(side * 6.8, 0, -2.6);
      const circle = new THREE.Mesh(new THREE.CircleGeometry(1.05, 30), dirtMat);
      circle.rotation.x = -Math.PI / 2;
      circle.position.set(pos.x, 0.045, pos.z);
      circle.receiveShadow = true;
      const ring = new THREE.Mesh(new THREE.TorusGeometry(1.02, 0.035, 8, 40), white);
      ring.rotation.x = Math.PI / 2;
      ring.position.set(pos.x, 0.05, pos.z);
      const spareBat = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.034, 0.86, 10), std("#c98a4b", 0.5));
      spareBat.position.set(pos.x + side * 0.45, 0.07, pos.z + 0.3);
      spareBat.rotation.set(Math.PI / 2, 0, side * 0.7);
      const helmet = new THREE.Mesh(
        new THREE.SphereGeometry(0.19, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.55),
        std(side === 1 ? "#c81e3a" : "#1d4ed8", 0.45));
      helmet.position.set(pos.x - side * 0.4, 0.06, pos.z - 0.25);
      group.add(circle, ring, spareBat, helmet);
    }
  }

  // ---- Side bowl: stands down both foul lines connecting the
  // outfield grandstand to the behind-plate tiers, so the stadium is
  // one whole enclosure — no hollow/empty sides behind the batter.
  // Radius/height ease from outfield scale to behind-plate scale.
  {
    const sideProfile = (deg: number) => {
      const a = Math.min(deg, 360 - deg); // 52 outfield -> 128 behind plate
      const t = clamp((a - 52) / 76, 0, 1);
      return {
        t,
        r: 17 + (grandstandFrontR(52, cfg) - 17) * Math.pow(1 - t, 3.2),
      };
    };
    for (const [a0, a1] of [[52, 128], [232, 308]] as [number, number][]) {
      for (let tier = 0; tier < 4; tier++) {
        const tierMat = new THREE.MeshStandardMaterial({
          color: tier % 2 ? pal.stands : pal.standsAlt, roughness: 0.95, side: THREE.DoubleSide,
        });
        const yAt = (deg: number) => {
          const { t } = sideProfile(deg);
          return lerp(GRANDSTAND.baseYM + tier * GRANDSTAND.tierRiseM, 2.4 + Math.min(tier, 2) * 3.6 + (tier === 3 ? 3.2 : 0), t);
        };
        const rAt = (deg: number, off: number) =>
          sideProfile(deg).r + tier * GRANDSTAND.tierDepthM + off;
        group.add(curvedBand(a0, a1,
          (deg) => arcPt(deg, rAt(deg, 0), yAt(deg) - 1),
          (deg) => arcPt(deg, rAt(deg, 0), yAt(deg) + GRANDSTAND.deckFrontM),
          tierMat));
        group.add(curvedBand(a0, a1,
          (deg) => arcPt(deg, rAt(deg, 0), yAt(deg) + GRANDSTAND.deckFrontM),
          (deg) => arcPt(deg, rAt(deg, GRANDSTAND.tierDepthM), yAt(deg) + GRANDSTAND.deckBackM),
          tierMat));
        const benchMat = new THREE.MeshStandardMaterial({
          color: pal.fascia, roughness: 0.9, side: THREE.DoubleSide,
        });
        for (let row = 0; row < 4; row++) {
          const off = 0.7 + row * 0.9;
          const slopeY = (deg: number) => yAt(deg) + GRANDSTAND.deckFrontM +
            (off / GRANDSTAND.tierDepthM) * (GRANDSTAND.deckBackM - GRANDSTAND.deckFrontM);
          group.add(curvedBand(a0, a1,
            (deg) => arcPt(deg, rAt(deg, off - 0.42), slopeY(deg) + 0.03),
            (deg) => arcPt(deg, rAt(deg, off + 0.34), slopeY(deg) + 0.13),
            benchMat));
          group.add(curvedBand(a0, a1,
            (deg) => arcPt(deg, rAt(deg, off + 0.34), slopeY(deg) + 0.1),
            (deg) => arcPt(deg, rAt(deg, off + 0.46), slopeY(deg) + 0.58),
            benchMat));
        }
      }
      // Fascia + roof rim following the side curve.
      group.add(curvedBand(a0, a1,
        (deg) => arcPt(deg, sideProfile(deg).r - 0.18, lerp(4.1, 4.4, sideProfile(deg).t)),
        (deg) => arcPt(deg, sideProfile(deg).r - 0.18, lerp(6.0, 6.1, sideProfile(deg).t)),
        new THREE.MeshStandardMaterial({ map: fasciaTexture(cfg), roughness: 0.8, side: THREE.DoubleSide })));
      group.add(curvedBand(a0, a1,
        (deg) => arcPt(deg, sideProfile(deg).r + 15.5, lerp(ROOF_Y_M - 0.5, 15.4, sideProfile(deg).t)),
        (deg) => arcPt(deg, sideProfile(deg).r + 22, lerp(ROOF_Y_M + 0.3, 16.4, sideProfile(deg).t)),
        new THREE.MeshStandardMaterial({ color: pal.fascia, roughness: 0.9, side: THREE.DoubleSide })));
    }
    // Side crowd: seat grid down both lines, facing the field.
    seed = 4242;
    const sidePeople: CrowdPerson[] = [];
    for (const [a0, a1] of [[54, 126], [234, 306]] as [number, number][]) {
      for (let tier = 0; tier < 4; tier++) {
        for (let row = 0; row < 4; row++) {
          const off = 0.7 + row * 0.9;
          let deg = a0 + (row % 2) * 0.4;
          while (deg < a1) {
            const { t, r: baseSideR } = sideProfile(deg);
            const r = baseSideR + tier * GRANDSTAND.tierDepthM + off;
            const aisle = Math.abs(((deg % 24) + 24) % 24 - 12) < 0.8;
            if (!aisle) {
              const yBase = lerp(GRANDSTAND.baseYM + tier * GRANDSTAND.tierRiseM,
                2.4 + Math.min(tier, 2) * 3.6 + (tier === 3 ? 3.2 : 0), t);
              const deckY = yBase + GRANDSTAND.deckFrontM +
                (off / GRANDSTAND.tierDepthM) * (GRANDSTAND.deckBackM - GRANDSTAND.deckFrontM);
              const jd = deg + (rnd() - 0.5) * 0.2;
              const rad = (jd * Math.PI) / 180;
              const pos = vis(Math.sin(rad) * r, 0, Math.cos(rad) * r);
              sidePeople.push(person(pos, deckY, -rad + (rnd() - 0.5) * 0.14, jd));
            }
            deg += (1.05 / Math.max(14, r)) * 57.2958;
          }
        }
      }
    }
    shufflePeople(sidePeople);
    makeCrowd(sidePeople, (sets) => {
      for (const set of sets) { group.add(set.mesh); crowdSets.push(set); }
    });
    // Foul-territory padded walls from each dugout out to the pole.
    for (const side of [-1, 1] as const) {
      const pole = foulPolePos(cfg, side);
      const from = vis(side * 21, 0, 1.5);
      const to = vis(pole.x, 0, pole.z);
      const len = Math.hypot(to.x - from.x, to.z - from.z);
      const wall = new THREE.Mesh(
        new THREE.BoxGeometry(0.35, 1.15, len),
        new THREE.MeshStandardMaterial({ color: pal.wall, roughness: 0.85 }),
      );
      wall.position.set((from.x + to.x) / 2, 0.58, (from.z + to.z) / 2);
      wall.rotation.y = Math.atan2(to.x - from.x, to.z - from.z);
      const trim = new THREE.Mesh(
        new THREE.BoxGeometry(0.45, 0.09, len),
        new THREE.MeshStandardMaterial({ color: pal.wallTrim, roughness: 0.5 }),
      );
      trim.position.set(wall.position.x, 1.2, wall.position.z);
      trim.rotation.y = wall.rotation.y;
      group.add(wall, trim);
    }
  }

  // Static merge: hundreds of small dressing meshes (bunting,
  // benches, bulbs, dugouts, trees) collapse into one mesh per
  // material. Dynamic pieces stay out: boards (rotating ads),
  // foul poles + floodlight lamps (hit flash), instanced crowd,
  // sprites and the sky shader.
  {
    group.updateMatrixWorld(true);
    const dynamicMats = new Set<THREE.Material>([
      ...poleMats, ...floodlightMats,
    ]);
    const boardTextures = new Set(boards.map((b) => b.texture));
    const buckets = new Map<string, {
      mat: THREE.Material; geos: THREE.BufferGeometry[];
      meshes: THREE.Mesh[]; receive: boolean; cast: boolean;
    }>();
    group.traverse((o) => {
      if (!(o instanceof THREE.Mesh) || o instanceof THREE.InstancedMesh) return;
      const mat = o.material as THREE.Material;
      if (Array.isArray(mat) || dynamicMats.has(mat)) return;
      const stdMat = mat as THREE.MeshStandardMaterial;
      if (stdMat.map && boardTextures.has(stdMat.map as THREE.CanvasTexture)) return;
      if ((mat as THREE.ShaderMaterial).isShaderMaterial) return;
      const key = [
        mat.type, stdMat.color?.getHexString() ?? "",
        stdMat.map?.uuid ?? "", stdMat.roughness ?? "",
        stdMat.metalness ?? "", stdMat.emissive?.getHexString() ?? "",
        mat.transparent ? "t" : "", mat.opacity, mat.side,
        (mat as THREE.MeshBasicMaterial).blending ?? "",
      ].join("|");
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = { mat, geos: [], meshes: [], receive: false, cast: false };
        buckets.set(key, bucket);
      }
      const geo = o.geometry.clone();
      for (const name of Object.keys(geo.attributes)) {
        if (name !== "position" && name !== "normal" && name !== "uv") {
          geo.deleteAttribute(name);
        }
      }
      if (!geo.attributes.uv) {
        const count = geo.attributes.position?.count ?? 0;
        geo.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(count * 2), 2));
      }
      if (!geo.index) {
        const count = geo.attributes.position?.count ?? 0;
        geo.setIndex(Array.from({ length: count }, (_, i) => i));
      }
      geo.applyMatrix4(o.matrixWorld);
      bucket.geos.push(geo);
      bucket.meshes.push(o);
      bucket.receive = bucket.receive || o.receiveShadow;
      bucket.cast = bucket.cast || o.castShadow;
    });
    for (const bucket of buckets.values()) {
      if (bucket.meshes.length < 2) continue;
      const merged = mergeGeometries(bucket.geos, false);
      if (!merged) continue;
      const mesh = new THREE.Mesh(merged, bucket.mat);
      mesh.receiveShadow = bucket.receive;
      mesh.castShadow = bucket.cast;
      mesh.frustumCulled = false;
      for (const old of bucket.meshes) old.parent?.remove(old);
      group.add(mesh);
    }
  }

  return { group, skyTime, boards, poleMats, crowdMeshes: crowdSets, floodlightMats, floodlightGlows };
}


/* Renderer + camera director                                          */
/* ------------------------------------------------------------------ */

const PITCHER_LOOK: Look = {
  skin: "#8a5a3b", hairStyle: "hair-buzz", hairColor: "#14141a", face: "face-focus",
  jersey: "#a31f2d", jerseyAccent: "#f8fafc", jerseyPattern: "uniform",
  pants: "#e8ecf2", pantsAccent: "#a31f2d", pantsPattern: "uniform",
  cleats: "#1c1c22", cleatsAccent: "#f8fafc", cleatsPattern: "plain",
  glasses: "glasses-none", glassesColor: "#111827",
  eyePatch: "patch-none", eyePatchColor: "#111827", eyePatchAccent: "#f8fafc",
  helmet: "#a31f2d", helmetAccent: "#f8fafc", helmetPattern: "plain",
  bat: "#c98a4b", batAccent: "#8a5a2b", batPattern: "woodgrain",
  gloves: "#a31f2d", glovesAccent: "#f8fafc", glovesPattern: "plain",
  wristbands: "transparent", wristbandsAccent: "#f8fafc", wristbandsPattern: "hoops",
  sleeves: "#a31f2d", sleevesAccent: "#f8fafc", sleevesPattern: "plain",
  tape: "#18181b", tapeAccent: "#f8fafc", tapePattern: "plain",
  jerseyDesign: "Slugfest", pantsDesign: "Slugfest", batDesign: "Slugfest",
  jerseyNumber: "34", nameplate: "", facialHair: "fh-none",
  helmetStyle: "helmet-blue", batShape: "bat-wood",
  bodyW: 1, bodyH: 1,
  sponsor: "",
};


/** The keeper behind the plate: navy home uniform, backwards cap
 *  under the mask, chest protector + shin guards drawn in-scene. */
const KEEPER_LOOK: Look = {
  skin: "#96603a", hairStyle: "hair-buzz", hairColor: "#14141a", face: "face-focus",
  jersey: "#1e3a8a", jerseyAccent: "#f8fafc", jerseyPattern: "uniform",
  pants: "#e8ecf2", pantsAccent: "#1e3a8a", pantsPattern: "uniform",
  cleats: "#1c1c22", cleatsAccent: "#f8fafc", cleatsPattern: "plain",
  glasses: "glasses-none", glassesColor: "#111827",
  eyePatch: "patch-none", eyePatchColor: "#111827", eyePatchAccent: "#f8fafc",
  helmet: "#1e3a8a", helmetAccent: "#f8fafc", helmetPattern: "plain",
  bat: "#c98a4b", batAccent: "#8a5a2b", batPattern: "woodgrain",
  gloves: "#7c4a21", glovesAccent: "#f8fafc", glovesPattern: "plain",
  wristbands: "transparent", wristbandsAccent: "#f8fafc", wristbandsPattern: "hoops",
  sleeves: "#1e3a8a", sleevesAccent: "#f8fafc", sleevesPattern: "plain",
  tape: "#18181b", tapeAccent: "#f8fafc", tapePattern: "plain",
  jerseyDesign: "Slugfest", pantsDesign: "Slugfest", batDesign: "Slugfest",
  jerseyNumber: "2", nameplate: "", facialHair: "fh-none",
  helmetStyle: "cap-backwards", batShape: "bat-wood",
  bodyW: 1.04, bodyH: 0.97,
  sponsor: "",
};

const ELEMENT_COLORS = {
  fire: { trail: [1, 0.45, 0.12], glow: "#ff7a2a", flame: "#ff6a1a" },
  lightning: { trail: [0.45, 0.85, 1], glow: "#7dd3fc", flame: "#38bdf8" },
  ice: { trail: [0.65, 0.95, 1], glow: "#bae6fd", flame: "#a5f3fc" },
  gold: { trail: [1, 0.8, 0.25], glow: "#ffd23e", flame: "#f5c542" },
  none: { trail: [1, 0.78, 0.3], glow: "#ffe9a8", flame: "#ff8a3a" },
} as const;

export class Renderer {
  /** True once batter + pitcher models are in the scene. Until
   *  then the bat/gloves stay hidden (no floating ghost bat) and
   *  the shell shows a loading chip. */
  modelsReady = false;
  onModelsReady: (() => void) | null = null;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private batter: PlayerModel | null = null;
  private pitcher: PlayerModel | null = null;
  private keeper: PlayerModel | null = null;
  private keeperMask: THREE.Group | null = null;
  private keeperProtector: THREE.Group | null = null;
  private keeperShins: THREE.Mesh[] = [];
  private prevKeeperPose: JointPose | null = null;
  private keeperGlove = { x: 0, y: 0.55 };
  /** Keeper fade 0..1: he is never rendered in the pitch lane
   *  (batting camera, windup/pitch/flight) — he fades in for the
   *  catch/toss and on the other cameras (replay, margin cam). */
  private keeperFade = 0;
  private keeperMats: { mat: THREE.Material; opacity: number;
    transparent: boolean; depthWrite: boolean }[] = [];
  private keeperMeshes: THREE.Mesh[] = [];
  /** CPU slugger PiP mini-scene (Duel/Career split-screen). */
  private cpuModel: PlayerModel | null = null;
  private cpuBat = new THREE.Group();
  private cpuScene: THREE.Scene | null = null;
  private cpuCamera: THREE.PerspectiveCamera | null = null;
  private cpuBall: THREE.Mesh | null = null;
  private cpuBallGlow: THREE.Sprite | null = null;
  /** Dedicated PiP renderer on its own small canvas: the HTML
   *  frame clips it with border-radius + overflow hidden (a
   *  scissored rect on the main canvas could never round its
   *  corners) and CSS opacity fades it out during your flight. */
  private pipRenderer: THREE.WebGLRenderer | null = null;
  private cpuLookKey = "";
  private prevCpuPose: JointPose | null = null;
  private prevBatterPose: JointPose | null = null;
  private prevFlightPos: THREE.Vector3 | null = null;
  private camVel = new THREE.Vector3();
  private lookVel = new THREE.Vector3();
  private landBlend = 0;
  private scaleLineup: THREE.Group | null = null;
  private stadium: Stadium;
  private ball: THREE.Mesh;
  private flightBallMesh: THREE.Mesh;
  private flightGlow: THREE.Sprite;
  private reticle: THREE.Group;
  private pitchBox: THREE.Group;
  private reticleMats: { color: THREE.Color }[] = [];
  private calledMarker: THREE.Group;
  private batGroup = new THREE.Group();
  private batFlames: THREE.Sprite[] = [];
  private batterBlob: THREE.Mesh;
  private batBarrelMat = std("#c98a4b", 0.42);
  private batGripMat = std("#8a5a2b", 0.85);
  private batAuthored: THREE.Mesh | null = null;
  private batShapes = new Map<string, THREE.Mesh>();
  private tapeWrap: THREE.Mesh | null = null;
  private gloveAccentMat = new THREE.MeshStandardMaterial({ roughness: 0.75 });
  private gloveSolidMat = new THREE.MeshStandardMaterial({ roughness: 0.82 });
  private gloveShadeMat = new THREE.MeshStandardMaterial({ roughness: 0.88 });
  private pitchGlow: THREE.Sprite;
  private decoyBalls: THREE.Mesh[] = [];
  private targetRing: THREE.Group;
  private gloveBridges: THREE.Mesh[] = [];
  private gripWorld = new THREE.Vector3(-0.65, 1.1, 0.15);
  private gripDir = new THREE.Vector3(-0.3, 0.85, 0.4);
  private contactFlashSprite: THREE.Sprite;
  private podium: THREE.Group;
  private backdrop: THREE.Mesh;
  private trailRibbon: THREE.Mesh;
  private trailPositions = new Float32Array(64 * 2 * 3);
  private trailColors = new Float32Array(64 * 2 * 3);
  private particles: THREE.Points;
  private particlePositions = new Float32Array(500 * 3);
  private particleColors = new Float32Array(500 * 3);
  private particleSizes = new Float32Array(500);
  private particleAlphas = new Float32Array(500);
  private particleAngles = new Float32Array(500);
  private hemi: THREE.HemisphereLight;
  private keyLight: THREE.DirectionalLight;
  private stadiumId = DEFAULT_STADIUM.id;
  private lastReplayShot = -1;
  private camPos = new THREE.Vector3(0, 3, 10);
  private crowdExcite = 0;
  private camLook = new THREE.Vector3(0, 1.3, -16);
  private camBlend: { fromPos: THREE.Vector3; fromLook: THREE.Vector3; t: number } | null = null;
  private lastCamera: CameraMode | null = null;
  private prevPitcherPose: JointPose | null = null;
  /** Last in-hand ball position (world): the pitch blends out of
   *  the hand from exactly here, so release has no teleport. */
  private handBallPos: THREE.Vector3 | null = null;
  /** Adaptive resolution: EMA of frame interval; steps pixel ratio
   *  down under sustained load, back up when there's headroom. */
  private frameEmaMs = 16;
  /** Adaptive crowd factor (1 = full bowl): thins instanced fans on
   *  slow GPUs / software rendering so frame rate survives the
   *  denser seat grid; recovers when headroom returns. */
  // Start near-full on capable GPUs; adaptive scaling thins the
  // bowl / resolution only under sustained load and recovers when
  // headroom returns. (Thresholds are vsync-aware: at 60 Hz the
  // frame interval can never read below ~16.7 ms, so the old
  // "<13.5 ms to recover" rule meant quality never came back.)
  private crowdScale = 0.85;
  private weakGpu = false;
  private pixelRatioCap = 1.6;
  private perfCooldown = 0;
  private flightZoom = 0;
  private perfFrames = 0;
  /** Playtest capture: pin crowd density / resolution so frame
   *  sequences judge full quality even on software WebGL. */
  captureQuality(crowdScale: number, pixelRatioCap: number) {
    this.crowdScale = crowdScale;
    this.pixelRatioCap = pixelRatioCap;
    this.renderer.setPixelRatio(
      Math.min(pixelRatioCap, window.devicePixelRatio || 1));
    if (this.w > 0) this.renderer.setSize(this.w, this.h, false);
  }
  perf() {
    const info = this.renderer.info;
    return {
      drawCalls: info.render.calls,
      triangles: info.render.triangles,
      geometries: info.memory.geometries,
      textures: info.memory.textures,
      programs: info.programs?.length ?? 0,
      pixelRatio: this.renderer.getPixelRatio(),
      frameMsAvg: Math.round(this.frameEmaMs * 10) / 10,
      fps: Math.round(1000 / Math.max(1, this.frameEmaMs)),
    };
  }
  private lookKey = "";
  private pitcherLookKey = "";
  private reducedMotion = false;
  private w = 0;
  private h = 0;

  constructor(canvas: HTMLCanvasElement, pipCanvas?: HTMLCanvasElement | null) {
    // Probe the GPU on a throwaway context first: MSAA is very
    // expensive on software renderers, so weak GPUs skip it.
    let weakGpu = false;
    try {
      const probe = document.createElement("canvas").getContext("webgl2");
      const ext = probe?.getExtension("WEBGL_debug_renderer_info");
      const gpu = probe && ext
        ? String(probe.getParameter(ext.UNMASKED_RENDERER_WEBGL) ?? "")
        : "";
      weakGpu = !probe || /swiftshader|llvmpipe|software|basic render/i.test(gpu);
      probe?.getExtension("WEBGL_lose_context")?.loseContext();
    } catch { /* assume capable */ }
    this.weakGpu = weakGpu;
    this.renderer = new THREE.WebGLRenderer({
      canvas, antialias: !weakGpu, powerPreference: "high-performance",
    });
    // Weak/software GPUs (SwiftShader, llvmpipe, old integrated):
    // start at reduced pixel ratio + thinner crowd + no shadow map
    // so the game loads and plays instead of chugging at 2 fps.
    // The adaptive crowd/pixel-ratio scaling recovers quality if
    // frame headroom appears.
    if (this.weakGpu) {
      this.pixelRatioCap = 0.85;
      this.crowdScale = 0.2;
    }
    this.renderer.shadowMap.enabled = !this.weakGpu;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.3;
    this.reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

    if (pipCanvas) {
      try {
        this.pipRenderer = new THREE.WebGLRenderer({
          canvas: pipCanvas, antialias: !weakGpu,
          powerPreference: "high-performance",
        });
        this.pipRenderer.setPixelRatio(
          Math.min(2, window.devicePixelRatio || 1));
        this.pipRenderer.setSize(264, 206, false);
        this.pipRenderer.toneMapping = THREE.ACESFilmicToneMapping;
        this.pipRenderer.toneMappingExposure = 1.3;
      } catch { this.pipRenderer = null; }
    }
    this.camera = new THREE.PerspectiveCamera(58, 1, 0.1, 1000);
    this.scene.fog = new THREE.Fog("#f7c489", 230, 640);

    // Light rig: warm golden-hour key with soft shadows, candy sky
    // fill, pink rim. Intensities and key colour follow the selected
    // park's palette (day / dusk / dome keep the same charm).
    this.hemi = new THREE.HemisphereLight("#ffd9c4", "#2f6b35", 1.12);
    this.scene.add(this.hemi);
    const key = new THREE.DirectionalLight("#ffc98a", 3.0);
    this.keyLight = key;
    key.position.set(-46, 34, 30);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.left = -16; key.shadow.camera.right = 16;
    key.shadow.camera.top = 28; key.shadow.camera.bottom = -10;
    key.shadow.camera.near = 10; key.shadow.camera.far = 140;
    key.shadow.bias = -0.0004;
    key.target.position.set(0, 0, -12);
    this.scene.add(key, key.target);
    const rim = new THREE.DirectionalLight("#ff9ec4", 1.15);
    rim.position.set(24, 30, -80);
    this.scene.add(rim);
    const fill = new THREE.DirectionalLight("#bcd8ff", 0.55);
    fill.position.set(26, 16, 36);
    this.scene.add(fill);

    this.stadium = buildStadium(DEFAULT_STADIUM);
    freezeStatic(this.stadium.group);
    this.scene.add(this.stadium.group);

    // Authored GLB player for batter + pitcher (same model, kit
    // recoloured per look). Loads async from the bundled asset;
    // characters appear as soon as it lands (~100 ms local).
    const loadPlayers = () => loadPlayerTemplate().then((template) => {
      // Construction fallback: if the kit split / hand removal ever
      // throws on a model variant, rebuild plain rather than leave
      // an empty plate with a floating bat.
      const build = (isPitcher: boolean, role?: "batter" | "pitcher" | "catcher") => {
        try { return new PlayerModel(template, isPitcher, false, role); }
        catch { return new PlayerModel(template, isPitcher, true, role); }
      };
      this.batter = build(false);
      this.batter.group.position.y = GROUND_Y;
      this.batter.group.scale.setScalar(BATTER_SCALE);
      this.scene.add(this.batter.group);
      this.pitcher = build(true);
      this.pitcher.group.position.copy(vis(0, MOUND_Y, FIELD.moundZ - 1.3));
      this.pitcher.group.scale.setScalar(PITCHER_SCALE);
      this.pitcher.setLook(PITCHER_LOOK);
      this.scene.add(this.pitcher.group);
      // Keeper behind the plate: same authored model, catcher role
      // (hands + field glove kept, backwards cap under the mask).
      this.keeper = build(true, "catcher");
      this.keeper.group.position.set(0.18, GROUND_Y, 1.06);
      this.keeper.group.scale.setScalar(0.94);
      this.keeper.setLook(KEEPER_LOOK);
      this.scene.add(this.keeper.group);
      this.buildKeeperGear();
      this.collectKeeperMaterials();
      this.buildCpuPip(template, build);
      if (template.bat) {
        const batMesh = template.bat.clone();
        batMesh.castShadow = true;
        batMesh.frustumCulled = false;
        const mats = Array.isArray(batMesh.material) ? batMesh.material : [batMesh.material];
        batMesh.material = mats.map((m) => {
          const c = (m as THREE.MeshStandardMaterial).clone();
          this.batBarrelMat = c;
          return c;
        }) as THREE.Material[];
        if (batMesh.material.length === 1) batMesh.material = batMesh.material[0] as THREE.Material;
        this.batAuthored = batMesh;
        this.batGroup.add(batMesh);
        for (const shapeMesh of this.batShapes.values()) {
          shapeMesh.material = this.batBarrelMat;
        }
      }
      try { this.buildScaleLineup(template); } catch { /* capture-only */ }
      // Force look re-apply now that the models exist.
      this.lookKey = "";
      this.pitcherLookKey = "";
      this.modelsReady = true;
      this.onModelsReady?.();
    }).catch(() => {
      // loadGlb already retried with backoff; keep trying on a slow
      // cadence instead of an empty stadium for the whole session.
      setTimeout(loadPlayers, 5000);
    });
    loadPlayers();

    // Contact shadow blobs (ground the figures even where the shadow
    // map is soft)
    const blobMat = new THREE.MeshBasicMaterial({
      map: shadowTexture(), transparent: true, depthWrite: false,
    });
    const batterBlob = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 2.2), blobMat);
    batterBlob.rotation.x = -Math.PI / 2;
    // Just above the dirt circle (0.032), below the soles (0.03
    // group plane + shoe) so it grounds without clipping shoes.
    batterBlob.position.set(-1.08, 0.036, 0.05);
    this.batterBlob = batterBlob;
    this.scene.add(batterBlob);
    const pitcherBlob = new THREE.Mesh(new THREE.PlaneGeometry(2.0, 2.0), blobMat);
    pitcherBlob.rotation.x = -Math.PI / 2;
    const moundPos = vis(0, 0, FIELD.moundZ);
    pitcherBlob.position.set(moundPos.x, 0.334, moundPos.z + 0.45);
    this.scene.add(pitcherBlob);

    // Customize podium
    this.podium = new THREE.Group();
    const baseDisc = new THREE.Mesh(new THREE.CylinderGeometry(1.42, 1.52, 0.1, 36), std("#ffffff", 0.55, 0.05));
    baseDisc.position.y = 0.05;
    baseDisc.receiveShadow = true;
    this.podium.add(baseDisc);
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.3, 0.14, 36), std("#eef4ff", 0.35, 0.05));
    disc.position.y = 0.07;
    disc.receiveShadow = true;
    this.podium.add(disc);
    const rimMat = std("#38e0ff", 0.3, 0.1); rimMat.emissive = new THREE.Color("#1db9e0"); rimMat.emissiveIntensity = 1.4;
    const rimRing = new THREE.Mesh(new THREE.TorusGeometry(1.15, 0.04, 10, 48), rimMat);
    rimRing.rotation.x = Math.PI / 2;
    rimRing.position.y = 0.14;
    this.podium.add(rimRing);
    this.podium.position.set(-0.95, 0, 0.05);
    this.podium.visible = false;
    this.scene.add(this.podium);

    // Customize studio backdrop: dark sponsor wall behind the slugger
    // so kit designs and patches read cleanly (and the fictional
    // brands get another board). Fades out as the player orbits
    // around the side.
    const backdropTex = canvasTexture(2048, 896, (c) => {
      const g = c.createLinearGradient(0, 0, 0, 896);
      g.addColorStop(0, "#2b3a8f");
      g.addColorStop(0.42, "#7a4a9e");
      g.addColorStop(0.68, "#f79d7a");
      g.addColorStop(0.82, "#3a2a5e");
      g.addColorStop(1, "#1d7a3c");
      c.fillStyle = g;
      c.fillRect(0, 0, 2048, 896);
      // Stadium bokeh: floodlight glows + crowd sparkle band
      let sd2 = 99;
      const r3 = () => { sd2 = (sd2 * 1103515245 + 12345) % 2147483648; return sd2 / 2147483648; };
      for (let i = 0; i < 260; i++) {
        const bx = r3() * 2048;
        const by = 380 + r3() * 300;
        const br = 3 + r3() * 16;
        c.fillStyle = `rgba(255,${200 + Math.floor(r3() * 55)},${140 + Math.floor(r3() * 80)},${0.12 + r3() * 0.4})`;
        c.beginPath(); c.arc(bx, by, br, 0, Math.PI * 2); c.fill();
      }
      for (const fx of [240, 1024, 1808]) {
        const fg = c.createRadialGradient(fx, 190, 8, fx, 190, 260);
        fg.addColorStop(0, "rgba(255,246,220,0.95)");
        fg.addColorStop(0.25, "rgba(255,220,160,0.45)");
        fg.addColorStop(1, "rgba(255,220,160,0)");
        c.fillStyle = fg;
        c.fillRect(fx - 280, 0, 560, 470);
      }
      // Confetti flecks
      const confCols = ["#ff7ad9", "#38b6ff", "#ffc61a", "#5ee06e", "#f8fafc"];
      for (let i = 0; i < 90; i++) {
        c.save();
        c.translate(r3() * 2048, r3() * 560);
        c.rotate(r3() * Math.PI);
        c.fillStyle = confCols[Math.floor(r3() * confCols.length)] as string;
        c.globalAlpha = 0.5 + r3() * 0.5;
        c.fillRect(-9, -3, 18, 6);
        c.restore();
      }
      c.globalAlpha = 1;
      c.strokeStyle = "rgba(245,197,66,0.5)";
      c.lineWidth = 6;
      for (let i = 0; i < 4; i++) {
        c.beginPath();
        c.arc(1024, 980, 420 + i * 150, Math.PI * 1.15, Math.PI * 1.85);
        c.stroke();
      }
      const brands = [BRANDS[0], BRANDS[2], BRANDS[4], BRANDS[9]] as Brand[];
      brands.forEach((brand, i) => {
        drawBrandPanel(c, brand, 60 + i * 492, 56, 452, 150);
      });
      const brands2 = [BRANDS[1], BRANDS[6], BRANDS[10], BRANDS[7]] as Brand[];
      brands2.forEach((brand, i) => {
        drawBrandPanel(c, brand, 60 + i * 492, 690, 452, 150);
      });
    });
    this.backdrop = new THREE.Mesh(
      new THREE.PlaneGeometry(17, 7.4),
      new THREE.MeshBasicMaterial({ map: backdropTex, fog: false, toneMapped: false, color: "#ffffff" }),
    );
    this.backdrop.position.set(-0.9, 2.85, -7.6);
    this.backdrop.visible = false;
    this.scene.add(this.backdrop);

    // Balls
    const ballMat = new THREE.MeshStandardMaterial({ map: ballTexture(), roughness: 0.45 });
    this.ball = new THREE.Mesh(new THREE.SphereGeometry(0.062, 20, 14), ballMat);
    this.ball.castShadow = true;
    this.ball.visible = false;
    this.scene.add(this.ball);
    this.flightBallMesh = new THREE.Mesh(new THREE.SphereGeometry(0.062, 20, 14), ballMat.clone());
    this.flightBallMesh.castShadow = true;
    this.flightBallMesh.visible = false;
    this.scene.add(this.flightBallMesh);
    this.flightGlow = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTexture(), color: "#ffe9a8", transparent: true, opacity: 0.75, depthWrite: false,
    }));
    this.flightGlow.scale.set(1.1, 1.1, 1);
    this.flightGlow.visible = false;
    this.scene.add(this.flightGlow);
    // Special-ball pitch glow + multi-ball decoys + target ring.
    this.pitchGlow = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTexture(), color: "#ffd23e", transparent: true, opacity: 0.8, depthWrite: false,
    }));
    this.pitchGlow.visible = false;
    this.scene.add(this.pitchGlow);
    for (let i = 0; i < 2; i++) {
      const decoy = new THREE.Mesh(
        new THREE.SphereGeometry(0.062, 18, 12),
        new THREE.MeshStandardMaterial({ roughness: 0.4, emissive: "#0f766e", emissiveIntensity: 0.9, color: "#99f6e4" }),
      );
      decoy.visible = false;
      this.scene.add(decoy);
      this.decoyBalls.push(decoy);
    }
    this.targetRing = new THREE.Group();
    const targetRingMat = new THREE.MeshBasicMaterial({ color: "#ef4444", transparent: true, opacity: 0.95 });
    const ringWhite = new THREE.MeshBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0.9 });
    const outerRing = new THREE.Mesh(new THREE.TorusGeometry(0.17, 0.016, 8, 36), targetRingMat);
    const innerRing = new THREE.Mesh(new THREE.TorusGeometry(0.095, 0.012, 8, 30), ringWhite);
    this.targetRing.add(outerRing, innerRing);
    for (const rot of [0, Math.PI / 2]) {
      const tick = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.018, 0.01), targetRingMat);
      tick.rotation.z = rot;
      this.targetRing.add(tick);
    }
    this.targetRing.visible = false;
    this.scene.add(this.targetRing);

    // Tapered bat reticle: the outer (barrel) edge a touch taller
    // than the inner edge, like the bat growing toward its end —
    // under 2 degrees per long edge, properly rounded sides.
    // Dimensions come from the same RETICLE constants physics
    // resolves contact against.
    this.reticle = new THREE.Group();
    const ringMat = new THREE.MeshBasicMaterial({ color: "#fff6d8", transparent: true, opacity: 0.96 });
    const innerMat = new THREE.MeshBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0.72 });
    const fillMat = new THREE.MeshBasicMaterial({
      color: "#ffc61a", transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide,
    });
    this.reticleMats = [ringMat, innerMat, fillMat];
    // Zone x converts at 0.74 m per unit everywhere the ball and
    // reticle centre are placed (zoneToMetres). The reticle and
    // pitch box used 0.46, so the drawn reticle was ~60% of its
    // true contact width and could sit wholly outside the drawn
    // box while physics still had 10% of it inside.
    const rw = RETICLE.width * 0.74; // zone x -> metres
    const rInner = RETICLE.innerHeight * 0.8; // zone y -> metres
    const rOuter = RETICLE.outerHeight * 0.8;
    const corner = 0.07;
    const shape = new THREE.Shape();
    shape.moveTo(-rw / 2 + corner, -rInner / 2);
    shape.lineTo(rw / 2 - corner, -rOuter / 2);
    shape.quadraticCurveTo(rw / 2 + 0.012, -rOuter / 2 + 0.01, rw / 2 + 0.012, 0);
    shape.quadraticCurveTo(rw / 2 + 0.012, rOuter / 2 - 0.01, rw / 2 - corner, rOuter / 2);
    shape.lineTo(-rw / 2 + corner, rInner / 2);
    shape.quadraticCurveTo(-rw / 2 - 0.012, rInner / 2 - 0.01, -rw / 2 - 0.012, 0);
    shape.quadraticCurveTo(-rw / 2 - 0.012, -rInner / 2 + 0.01, -rw / 2 + corner, -rInner / 2);
    const reticleFill = new THREE.Mesh(new THREE.ShapeGeometry(shape), fillMat);
    reticleFill.position.z = -0.012;
    const outlinePts = shape.getPoints(36).map((pt) => new THREE.Vector3(pt.x, pt.y, 0));
    const outline = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints(outlinePts),
      new THREE.LineBasicMaterial({ color: "#fff6d8", transparent: true, opacity: 0.98 }),
    );
    this.reticleMats.push(outline.material as THREE.LineBasicMaterial);
    // Centre sweet band + edge ticks: early right, late left,
    // apt timing through the middle.
    const sweetW = RETICLE.sweetHalfWidth * 2 * 0.74;
    const sweetH = (rInner + rOuter) / 2;
    const sweet = new THREE.Mesh(
      new THREE.PlaneGeometry(sweetW, sweetH),
      new THREE.MeshBasicMaterial({
        color: "#ffffff", transparent: true, opacity: 0.16,
        depthWrite: false, side: THREE.DoubleSide,
      }),
    );
    sweet.position.z = -0.006;
    const tickGeo = new THREE.BoxGeometry(0.008, sweetH * 0.72, 0.004);
    const tickL = new THREE.Mesh(tickGeo, innerMat);
    tickL.position.x = -sweetW / 2;
    const tickR = new THREE.Mesh(tickGeo, innerMat);
    tickR.position.x = sweetW / 2;
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.014, 12, 8), ringMat);
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTexture(), color: "#ffd23e", transparent: true, opacity: 0.18, depthWrite: false,
    }));
    halo.scale.set(0.74, 0.36, 1);
    halo.position.z = -0.03;
    this.reticle.add(reticleFill, sweet, outline, tickL, tickR, dot, halo);
    this.scene.add(this.reticle);

    // Fixed pitch box: thin, subtle, design-matched outline showing
    // exactly where pitches can cross. It never moves with aim.
    this.pitchBox = new THREE.Group();
    const boxW = PITCH_BOX.halfWidth * 2 * 0.74;
    const boxH = (PITCH_BOX.top - PITCH_BOX.bottom) * 0.8;
    const boxMat = new THREE.LineBasicMaterial({
      color: "#ffe9a8", transparent: true, opacity: 0.42, depthWrite: false,
    });
    const boxOutline = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(-boxW / 2, -boxH / 2, 0),
        new THREE.Vector3(boxW / 2, -boxH / 2, 0),
        new THREE.Vector3(boxW / 2, boxH / 2, 0),
        new THREE.Vector3(-boxW / 2, boxH / 2, 0),
      ]),
      boxMat,
    );
    this.pitchBox.add(boxOutline);
    const cornerMat = new THREE.MeshBasicMaterial({
      color: "#ffc61a", transparent: true, opacity: 0.72, depthWrite: false,
    });
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        const h = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.008, 0.004), cornerMat);
        h.position.set(sx * (boxW / 2 - 0.037), sy * boxH / 2, 0.002);
        const v = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.075, 0.004), cornerMat);
        v.position.set(sx * boxW / 2, sy * (boxH / 2 - 0.037), 0.002);
        this.pitchBox.add(h, v);
      }
    }
    const boxCentreY = 0.55 + ((PITCH_BOX.bottom + PITCH_BOX.top) / 2) * 0.8;
    this.pitchBox.position.copy(vis(0, boxCentreY, 0.68));
    this.scene.add(this.pitchBox);

    // The bat is the authored GLB prop split from the player model
    // (added to batGroup when the model loads), anchored to the pose
    // grip point each frame so the knob sits under the bottom hand
    // and both hands wrap the handle. Barrel design follows the
    // equipped bat via applyBatDesign.
    // Batting gloves sculpted around the handle in bat space, so
    // the grip rides the bat exactly in every pose. Bat-local frame, set every frame in
    // draw(): +Y up the bat, +Z toward the wrists/body. Each hand:
    // palm pad against the tape on the wrist side, four fingers
    // curled around the FRONT of the handle (segmented tubes hugging
    // the circumference, fingertips tucking back toward the palm),
    // thumb wrapping the opposite way across the front, cuff running
    // back to the wrist so glove meets forearm with no gap. Lead
    // (bottom) and rear (top) hands curl in opposite directions —
    // palms facing each other along the bat, thumbs pointing at
    // each other — stacked with no gap and no intersection.
    const HAND_R = 0.0275; // finger centreline radius around handle
    const buildHand = (cy: number, lead: boolean) => {
      const hand = new THREE.Group();
      const curl = lead ? 1 : -1; // opposite curl per hand
      // Palm / back-of-hand pad on the wrist side of the tape.
      const palm = new THREE.Mesh(new THREE.SphereGeometry(1, 18, 14), this.gloveSolidMat);
      palm.scale.set(0.037, 0.05, 0.018);
      palm.position.set(curl * 0.008, cy, 0.028);
      palm.castShadow = true;
      hand.add(palm);
      // Thenar (thumb mound) bulge.
      const mound = new THREE.Mesh(new THREE.SphereGeometry(1, 14, 10), this.gloveSolidMat);
      mound.scale.set(0.03, 0.042, 0.026);
      mound.position.set(-curl * 0.026, cy + (lead ? 0.032 : -0.032), 0.026);
      hand.add(mound);
      // Four fingers, side by side along the bat, index nearest the
      // thumb. Each is a tube following an arc around the handle:
      // knuckle on the wrist side, wrapping the front (-Z), tip
      // tucking back toward the palm on the far side.
      const fingerR = [0.0105, 0.011, 0.0105, 0.009]; // index..pinky
      for (let f = 0; f < 4; f++) {
        const fy = cy + (lead ? 1 : -1) * (0.037 - f * 0.0245);
        const pts: THREE.Vector3[] = [];
        const a0 = 0.5; // knuckle angle from +Z toward curl side
        const a1 = Math.PI * 1.72; // tip tucked past the front
        for (let i = 0; i <= 10; i++) {
          const a = a0 + (a1 - a0) * (i / 10);
          pts.push(new THREE.Vector3(
            Math.sin(a) * HAND_R * curl, fy, Math.cos(a) * HAND_R));
        }
        const tube = new THREE.Mesh(
          new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 20, fingerR[f] as number, 10),
          this.gloveSolidMat);
        tube.castShadow = true;
        hand.add(tube);
        // Knuckle + joint bumps so segments read at a glance.
        for (const t of [0, 0.38, 0.7]) {
          const a = a0 + (a1 - a0) * t;
          const joint = new THREE.Mesh(
            new THREE.SphereGeometry((fingerR[f] as number) * 1.08, 10, 8), this.gloveShadeMat);
          joint.position.set(Math.sin(a) * HAND_R * curl, fy, Math.cos(a) * HAND_R);
          hand.add(joint);
        }
        // Fingertip in the accent colour.
        const tipA = a1;
        const tip = new THREE.Mesh(
          new THREE.SphereGeometry((fingerR[f] as number) * 0.95, 10, 8), this.gloveAccentMat);
        tip.position.set(Math.sin(tipA) * HAND_R * curl, fy, Math.cos(tipA) * HAND_R);
        hand.add(tip);
      }
      // Thumb: thicker, wraps the OPPOSITE way across the front,
      // sitting on the edge nearest the other hand, drifting toward
      // the fingers as it crosses.
      const thumbPts: THREE.Vector3[] = [];
      const ty = cy + (lead ? 0.058 : -0.058);
      for (let i = 0; i <= 8; i++) {
        const t = i / 8;
        const a = -0.35 - t * Math.PI * 1.05;
        thumbPts.push(new THREE.Vector3(
          Math.sin(a) * (HAND_R + 0.004) * curl,
          ty + (lead ? -1 : 1) * t * 0.03,
          Math.cos(a) * (HAND_R + 0.004)));
      }
      const thumb = new THREE.Mesh(
        new THREE.TubeGeometry(new THREE.CatmullRomCurve3(thumbPts), 16, 0.013, 10),
        this.gloveAccentMat);
      thumb.castShadow = true;
      hand.add(thumb);
      const thumbTip = new THREE.Mesh(new THREE.SphereGeometry(0.0115, 10, 8), this.gloveAccentMat);
      thumbTip.position.copy(thumbPts[thumbPts.length - 1] as THREE.Vector3);
      hand.add(thumbTip);
      // Cuff from palm back to the wrist (+Z), bridging to forearm.
      // Slim cuff in the glove's own colour, aligned with the wrist
      // direction (+Z, back toward the forearm). The old fat accent-
      // coloured cylinder read as a bucket tilted 90° off the handle.
      const cuff = new THREE.Mesh(
        new THREE.CylinderGeometry(0.03, 0.034, 0.07, 16), this.gloveSolidMat);
      cuff.rotation.x = Math.PI / 2 - 0.12;
      cuff.position.set(0, cy - 0.006, 0.06);
      hand.add(cuff);
      const strap = new THREE.Mesh(
        new THREE.TorusGeometry(0.033, 0.006, 8, 20), this.gloveAccentMat);
      strap.position.set(0, cy - 0.013, 0.088);
      strap.rotation.x = 0.18;
      hand.add(strap);
      return hand;
    };
    this.batGroup.add(buildHand(0.075, true)); // lead, right above the knob
    this.batGroup.add(buildHand(0.19, false)); // rear, stacked on top
    // Tape wrap: a real sleeve over the handle (the tape item used
    // to texture a material no mesh used, so tape was invisible).
    this.tapeWrap = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0195, 0.0205, 0.31, 18), this.batGripMat);
    this.tapeWrap.position.y = 0.145;
    this.tapeWrap.castShadow = true;
    this.batGroup.add(this.tapeWrap);
    // Bat silhouettes: shape items swap the whole profile, not
    // just the barrel tint. Lathe profiles (radius, height) with
    // the grip zone shared so hands/tape always wrap the handle;
    // "standard" keeps the authored GLB bat.
    const profiles: Record<string, [number, number][]> = {
      torpedo: [[0.001, 0], [0.027, 0.004], [0.027, 0.02], [0.0155, 0.045],
        [0.0155, 0.3], [0.026, 0.42], [0.043, 0.54], [0.04, 0.66],
        [0.028, 0.8], [0.012, 0.855], [0.001, 0.86]],
      axe: [[0.001, 0], [0.036, 0.002], [0.034, 0.028], [0.017, 0.06],
        [0.017, 0.32], [0.024, 0.46], [0.037, 0.6], [0.037, 0.82],
        [0.03, 0.855], [0.001, 0.86]],
      fungo: [[0.001, 0], [0.022, 0.004], [0.013, 0.04], [0.013, 0.5],
        [0.018, 0.68], [0.025, 0.84], [0.023, 0.93], [0.001, 0.95]],
      bottle: [[0.001, 0], [0.028, 0.004], [0.016, 0.045], [0.016, 0.3],
        [0.03, 0.44], [0.051, 0.56], [0.051, 0.78], [0.036, 0.845],
        [0.001, 0.86]],
      skinny: [[0.001, 0], [0.02, 0.004], [0.0125, 0.04], [0.0125, 0.42],
        [0.019, 0.62], [0.027, 0.78], [0.024, 0.88], [0.001, 0.9]],
      // Segmented bamboo stalk: node ridges up the barrel.
      bamboo: [[0.001, 0], [0.026, 0.004], [0.016, 0.045], [0.016, 0.28],
        [0.021, 0.3], [0.021, 0.325], [0.027, 0.36], [0.027, 0.46],
        [0.033, 0.485], [0.033, 0.51], [0.037, 0.55], [0.037, 0.66],
        [0.043, 0.685], [0.043, 0.71], [0.044, 0.76], [0.04, 0.845],
        [0.001, 0.86]],
      // Faceted ice crystal: pointed tip, 8-sided lathe below.
      crystal: [[0.001, 0], [0.024, 0.004], [0.014, 0.045], [0.014, 0.34],
        [0.022, 0.5], [0.036, 0.66], [0.04, 0.78], [0.026, 0.88],
        [0.001, 0.94]],
      // Knobbly lava club: fat irregular barrel.
      club: [[0.001, 0], [0.03, 0.004], [0.018, 0.045], [0.018, 0.26],
        [0.03, 0.38], [0.047, 0.48], [0.052, 0.6], [0.048, 0.72],
        [0.052, 0.8], [0.04, 0.86], [0.001, 0.88]],
    };
    for (const [shape, pts] of Object.entries(profiles)) {
      const geo = new THREE.LatheGeometry(
        pts.map(([r, y]) => new THREE.Vector2(r, y)),
        shape === "crystal" ? 8 : 26);
      const mesh = new THREE.Mesh(geo, this.batBarrelMat);
      if (shape === "axe") mesh.scale.z = 0.8; // oval barrel
      mesh.castShadow = true;
      mesh.frustumCulled = false;
      mesh.visible = false;
      this.batShapes.set(shape, mesh);
      this.batGroup.add(mesh);
    }
    this.batGroup.scale.set(1.07, 1.07, 1.07);
    this.scene.add(this.batGroup);
    // Glove-to-wrist bridges: tapered cuffs stretched every frame
    // from each sculpted glove's palm to the actual wrist/forearm,
    // so a glove can NEVER float detached from the arm, in any pose.
    for (let i = 0; i < 2; i++) {
      const bridge = new THREE.Mesh(
        new THREE.CylinderGeometry(0.035, 0.041, 1, 14), this.gloveSolidMat);
      bridge.castShadow = true;
      bridge.visible = false;
      this.scene.add(bridge);
      this.gloveBridges.push(bridge);
    }
    // Combo/element flame aura: additive sprites riding the barrel,
    // ignited by streak tiers (subtle at ×2, roaring at ×5+).
    for (let i = 0; i < 5; i++) {
      const flame = new THREE.Sprite(new THREE.SpriteMaterial({
        map: glowTexture(), color: "#ff8a3a", transparent: true, opacity: 0,
        depthWrite: false, blending: THREE.AdditiveBlending,
      }));
      flame.position.y = 0.42 + i * 0.11;
      flame.visible = false;
      this.batGroup.add(flame);
      this.batFlames.push(flame);
    }

    // Contact flash: a hot burst sprite at the plate on bat-ball
    // contact, sized by quality — the visual half of the crack.
    this.contactFlashSprite = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTexture(), color: "#fff3c4", transparent: true, opacity: 0,
      depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    this.contactFlashSprite.position.copy(vis(0, 1.05, 0.35));
    this.contactFlashSprite.visible = false;
    this.scene.add(this.contactFlashSprite);


    // Called-shot marker: pulsing gold ring over the called third.
    this.calledMarker = new THREE.Group();
    const markerMat = new THREE.MeshBasicMaterial({ color: "#ffd23e", transparent: true, opacity: 0.95 });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(3.4, 0.22, 10, 44), markerMat);
    this.calledMarker.add(ring);
    const arrow = new THREE.Mesh(new THREE.ConeGeometry(1.1, 2.2, 4), markerMat);
    arrow.rotation.x = Math.PI;
    arrow.position.y = -5.2;
    this.calledMarker.add(arrow);
    const markerGlow = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTexture(), color: "#ffd23e", transparent: true, opacity: 0.5, depthWrite: false,
    }));
    markerGlow.scale.set(8, 8, 1);
    this.calledMarker.add(markerGlow);
    this.calledMarker.visible = false;
    this.scene.add(this.calledMarker);

    // Flight trail: one tapered, fading ribbon facing the camera —
    // a clean streak behind the ball, no dotted artifacts.
    const trailGeo = new THREE.BufferGeometry();
    trailGeo.setAttribute("position", new THREE.BufferAttribute(this.trailPositions, 3));
    trailGeo.setAttribute("color", new THREE.BufferAttribute(this.trailColors, 3));
    const trailIdx: number[] = [];
    for (let i = 0; i < 63; i++) {
      const a = i * 2;
      trailIdx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    trailGeo.setIndex(trailIdx);
    this.trailRibbon = new THREE.Mesh(trailGeo, new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, opacity: 0.85,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
    }));
    this.trailRibbon.frustumCulled = false;
    this.scene.add(this.trailRibbon);

    // Particles: additive four-point star sparks with per-particle
    // size/alpha/rotation. The old soft-glow points all shared one
    // size, ignored each particle's size, and dimmed toward black
    // as they aged — muddy drifting blobs instead of a crack of
    // sparks off the bat.
    const sparkTex = canvasTexture(128, 128, (c) => {
      c.clearRect(0, 0, 128, 128);
      const core = c.createRadialGradient(64, 64, 0, 64, 64, 30);
      core.addColorStop(0, "rgba(255,255,255,1)");
      core.addColorStop(0.35, "rgba(255,255,255,0.85)");
      core.addColorStop(1, "rgba(255,255,255,0)");
      c.fillStyle = core;
      c.fillRect(0, 0, 128, 128);
      c.globalCompositeOperation = "lighter";
      for (const rot of [0, Math.PI / 2]) {
        c.save();
        c.translate(64, 64);
        c.rotate(rot);
        const spike = c.createLinearGradient(-62, 0, 62, 0);
        spike.addColorStop(0, "rgba(255,255,255,0)");
        spike.addColorStop(0.5, "rgba(255,255,255,0.95)");
        spike.addColorStop(1, "rgba(255,255,255,0)");
        c.fillStyle = spike;
        c.beginPath();
        c.moveTo(-62, 0); c.lineTo(0, -5); c.lineTo(62, 0); c.lineTo(0, 5);
        c.closePath(); c.fill();
        c.restore();
      }
    });
    const pGeo = new THREE.BufferGeometry();
    pGeo.setAttribute("position", new THREE.BufferAttribute(this.particlePositions, 3));
    pGeo.setAttribute("color", new THREE.BufferAttribute(this.particleColors, 3));
    pGeo.setAttribute("aSize", new THREE.BufferAttribute(this.particleSizes, 1));
    pGeo.setAttribute("aAlpha", new THREE.BufferAttribute(this.particleAlphas, 1));
    pGeo.setAttribute("aAngle", new THREE.BufferAttribute(this.particleAngles, 1));
    this.particles = new THREE.Points(pGeo, new THREE.ShaderMaterial({
      uniforms: { map: { value: sparkTex } },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: `
        attribute float aSize; attribute float aAlpha; attribute float aAngle;
        varying vec3 vColor; varying float vAlpha; varying float vAngle;
        void main() {
          vColor = color; vAlpha = aAlpha; vAngle = aAngle;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = clamp(aSize * 130.0 / max(1.0, -mv.z), 1.5, 56.0);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        uniform sampler2D map;
        varying vec3 vColor; varying float vAlpha; varying float vAngle;
        void main() {
          vec2 uv = gl_PointCoord - 0.5;
          float ca = cos(vAngle), sa = sin(vAngle);
          uv = mat2(ca, -sa, sa, ca) * uv + 0.5;
          vec4 tex = texture2D(map, uv);
          gl_FragColor = vec4(vColor * 1.25, tex.a * vAlpha);
        }`,
      vertexColors: true,
    }));
    this.particles.frustumCulled = false;
    this.scene.add(this.particles);
  }

  /** Catcher gear: wire mask, chest protector, shin guards —
   *  positioned from the keeper pose every frame in draw(). */
  private buildKeeperGear() {
    if (!this.keeper) return;
    const navy = std("#1e3a8a", 0.7);
    const steel = std("#cbd5e1", 0.35);
    const mask = new THREE.Group();
    const frame = new THREE.Mesh(new THREE.TorusGeometry(0.155, 0.016, 8, 28), steel);
    frame.scale.set(0.88, 1.12, 1);
    mask.add(frame);
    for (const bx of [-0.07, 0, 0.07]) {
      const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.3, 6), steel);
      bar.position.set(bx, 0, -0.012);
      mask.add(bar);
    }
    for (const by of [-0.08, 0.02, 0.11]) {
      const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.26, 6), steel);
      bar.rotation.z = Math.PI / 2;
      bar.position.set(0, by, -0.012);
      mask.add(bar);
    }
    const throat = new THREE.Mesh(new THREE.SphereGeometry(1, 14, 10), navy);
    throat.scale.set(0.11, 0.13, 0.045);
    throat.position.set(0, -0.22, 0.01);
    mask.add(throat);
    mask.traverse((o) => { o.frustumCulled = false; });
    this.keeperMask = mask;
    this.keeper.group.add(mask);
    const protector = new THREE.Group();
    const chestPad = new THREE.Mesh(new THREE.SphereGeometry(1, 18, 14), navy);
    chestPad.scale.set(0.27, 0.34, 0.11);
    chestPad.castShadow = true;
    protector.add(chestPad);
    const bellyPad = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), navy);
    bellyPad.scale.set(0.23, 0.24, 0.1);
    bellyPad.position.set(0, -0.34, 0.015);
    protector.add(bellyPad);
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.52, 0.02), std("#f8fafc", 0.7));
    stripe.position.set(0, -0.1, -0.1);
    protector.add(stripe);
    protector.traverse((o) => { o.frustumCulled = false; });
    this.keeperProtector = protector;
    this.keeper.group.add(protector);
    for (let i = 0; i < 2; i++) {
      const shin = new THREE.Mesh(new THREE.SphereGeometry(1, 14, 10), navy);
      shin.scale.set(0.11, 0.26, 0.07);
      shin.castShadow = true;
      shin.frustumCulled = false;
      this.keeperShins.push(shin);
      this.keeper.group.add(shin);
    }
  }

  /** Clone every keeper material (the field glove shares the
   *  template's with the pitcher) and record base opacity so the
   *  keeper can fade in/out without touching anyone else. */
  private collectKeeperMaterials() {
    if (!this.keeper) return;
    const clones = new Map<THREE.Material, THREE.Material>();
    this.keeper.group.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      this.keeperMeshes.push(o);
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      const replaced = mats.map((m): THREE.Material => {
        const existing = clones.get(m);
        if (existing) return existing;
        const c = m.clone();
        clones.set(m, c);
        this.keeperMats.push({
          mat: c, opacity: c.opacity,
          transparent: c.transparent, depthWrite: c.depthWrite,
        });
        return c;
      });
      o.material = Array.isArray(o.material) ? replaced : (replaced[0] as THREE.Material);
    });
    this.keeper.group.visible = false;
  }

  /** CPU PiP: a tiny second scene — the simulated slugger at his
   *  own plate, rendered into a scissored corner of the canvas
   *  during Duel/Career. Same authored model + bat, mini field. */
  private buildCpuPip(
    template: PlayerTemplate,
    build: (isPitcher: boolean, role?: "batter" | "pitcher" | "catcher") => PlayerModel,
  ) {
    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#8ec9ee");
    scene.fog = new THREE.Fog("#bfe3f7", 26, 70);
    scene.add(new THREE.HemisphereLight("#fff2dd", "#2f6b35", 1.15));
    const sun = new THREE.DirectionalLight("#ffd9a0", 2.6);
    sun.position.set(-8, 12, 6);
    scene.add(sun);
    const grass = new THREE.Mesh(
      new THREE.CircleGeometry(46, 36), std("#3f9e4d", 0.95));
    grass.rotation.x = -Math.PI / 2;
    grass.position.set(0, -0.02, -18);
    scene.add(grass);
    const dirt = new THREE.Mesh(
      new THREE.CircleGeometry(2.6, 28), std("#b5793f", 0.95));
    dirt.rotation.x = -Math.PI / 2;
    dirt.position.set(0, 0.0, 0.4);
    scene.add(dirt);
    const plate = new THREE.Mesh(
      new THREE.BoxGeometry(0.44, 0.03, 0.44), std("#f8fafc", 0.6));
    plate.position.set(0, 0.015, 0);
    scene.add(plate);
    const mound = new THREE.Mesh(
      new THREE.CylinderGeometry(1.5, 2.1, 0.34, 24), std("#a96f38", 0.95));
    mound.position.set(0, 0.1, -17.1);
    scene.add(mound);
    const wall = new THREE.Mesh(
      new THREE.BoxGeometry(64, 4.6, 1), std("#14532d", 0.9));
    wall.position.set(0, 2.3, -42);
    scene.add(wall);
    const board = new THREE.Mesh(
      new THREE.BoxGeometry(15, 2.6, 0.6), std("#0e2f6e", 0.8));
    board.position.set(0, 6.2, -43);
    scene.add(board);
    for (const sx of [-1, 1]) {
      const pole = new THREE.Mesh(
        new THREE.CylinderGeometry(0.09, 0.09, 15, 8), std("#f5c542", 0.6));
      pole.position.set(sx * 21, 7.5, -36);
      scene.add(pole);
    }
    this.cpuModel = build(false);
    this.cpuModel.group.position.y = GROUND_Y;
    this.cpuModel.group.scale.setScalar(BATTER_SCALE);
    scene.add(this.cpuModel.group);
    if (template.bat) {
      const bat = template.bat.clone();
      bat.frustumCulled = false;
      this.cpuBat.add(bat);
    }
    // Batting gloves on the handle (batter construction removes
    // the sculpted hands; simple mitt spheres read at PiP size).
    const gloveMat = std("#f8fafc", 0.8);
    for (const gy of [0.075, 0.19]) {
      const hand = new THREE.Mesh(new THREE.SphereGeometry(0.05, 12, 10), gloveMat);
      hand.scale.set(0.9, 1.25, 0.9);
      hand.position.set(0, gy, 0.02);
      hand.frustumCulled = false;
      this.cpuBat.add(hand);
    }
    this.cpuBat.scale.setScalar(1.07);
    scene.add(this.cpuBat);
    // Oversized ball + glow: at PiP size a true-scale ball is a
    // 2px dot and his hit never reads. This one tracks visually
    // from the mound, off the bat, and out to the wall.
    const ball = new THREE.Mesh(
      new THREE.SphereGeometry(0.09, 16, 12),
      new THREE.MeshStandardMaterial({ map: ballTexture(), roughness: 0.45 }));
    ball.visible = false;
    ball.frustumCulled = false;
    this.cpuBall = ball;
    scene.add(ball);
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTexture(), color: "#fff3c4", transparent: true,
      opacity: 0.85, depthWrite: false,
    }));
    glow.scale.setScalar(0.55);
    glow.visible = false;
    this.cpuBallGlow = glow;
    scene.add(glow);
    this.cpuScene = scene;
    this.cpuCamera = new THREE.PerspectiveCamera(46, 1.28, 0.1, 140);
  }

  /** Scale-evidence lineup (captureScale camera, playtest hook):
   *  every model side by side at true relative scale with a metre
   *  ruler — batter, pitcher, seated crowd fans on a bench, real
   *  ball vs flight ball, bat, glove. This is the screenshot that
   *  proves crowd/ball/player scale against each other. */
  private buildScaleLineup(template: PlayerTemplate) {
    const g = new THREE.Group();
    g.position.set(0, 0, -5.2);
    g.visible = false;
    const label = (text: string, x: number, y: number) => {
      const tex = canvasTexture(512, 96, (c) => {
        c.fillStyle = "rgba(8,24,64,0.88)";
        c.beginPath(); c.roundRect(6, 6, 500, 84, 20); c.fill();
        c.fillStyle = "#ffffff";
        c.font = "900 40px system-ui, sans-serif";
        c.textAlign = "center"; c.textBaseline = "middle";
        c.fillText(text, 256, 50);
      });
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({
        map: tex, transparent: true, depthWrite: false }));
      sp.scale.set(1.5, 0.28, 1);
      sp.position.set(x, y, 0.4);
      g.add(sp);
    };
    // metre ruler
    const rulerMat = std("#f8fafc", 0.6);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 2.2, 8), rulerMat);
    pole.position.set(-3.4, 1.1, 0);
    g.add(pole);
    for (let i = 0; i <= 4; i++) {
      const tick = new THREE.Mesh(
        new THREE.BoxGeometry(i % 2 ? 0.18 : 0.3, 0.025, 0.025),
        std(i % 2 ? "#f8fafc" : "#ffc61a", 0.6));
      tick.position.set(-3.4 + (i % 2 ? 0.09 : 0.15), i * 0.5, 0);
      g.add(tick);
      label(`${(i * 0.5).toFixed(1)}m`, -3.95, i * 0.5 + 0.02);
    }
    const batter = new PlayerModel(template, false);
    batter.group.scale.setScalar(BATTER_SCALE);
    batter.group.position.set(-1.35, 0, 0);
    batter.pose(B_STANCE);
    g.add(batter.group);
    if (template.bat && B_STANCE.grip && B_STANCE.batDir) {
      const bat = template.bat.clone();
      bat.position.copy(B_STANCE.grip).multiplyScalar(BATTER_SCALE)
        .add(batter.group.position);
      bat.quaternion.setFromUnitVectors(
        new THREE.Vector3(0, 1, 0), B_STANCE.batDir.clone().normalize());
      g.add(bat);
    }
    label("BATTER 1.88m", -2.3, 2.25);
    const pitcher = new PlayerModel(template, true);
    pitcher.group.scale.setScalar(PITCHER_SCALE);
    pitcher.group.position.set(-0.75, 0, 0);
    pitcher.setLook(PITCHER_LOOK);
    pitcher.pose(P_SET);
    g.add(pitcher.group);
    label("PITCHER", -0.75, 2.25);
    // bench + seated fans (authored fan parts, coloured)
    const bench = new THREE.Mesh(
      new THREE.BoxGeometry(2.6, 0.12, 0.55), std("#2b5cab", 0.85));
    bench.position.set(1.15, 0.42, -0.1);
    g.add(bench);
    const benchBack = new THREE.Mesh(
      new THREE.BoxGeometry(2.6, 0.5, 0.1), std("#2b5cab", 0.85));
    benchBack.position.set(1.15, 0.72, -0.42);
    g.add(benchBack);
    label("FAN seated 1.32m", 1.15, 2.25);
    loadCrowdFan().then((parts) => {
      const shirtCols = ["#e63946", "#ffc61a", "#1d7fe0"];
      const skinCols = ["#b97a4e", "#f2c79b", "#7c4a2d"];
      for (let f = 0; f < 3; f++) {
        for (const part of parts) {
          const col = part.name === "Head" ? skinCols[f]
            : part.name === "Lap" ? "#2b3a52"
            : part.name === "Cap" ? "#0f766e" : shirtCols[f];
          const mesh = new THREE.Mesh(part.geometry, std(col as string, 0.9));
          mesh.position.set(0.35 + f * 0.8 + part.offset.x, 0.48 + part.offset.y, part.offset.z);
          mesh.castShadow = true;
          g.add(mesh);
        }
      }
    }).catch(() => {});
    // balls: real Ø74mm vs in-game flight ball Ø124mm, on tees
    const ballMat = new THREE.MeshStandardMaterial({ map: ballTexture(), roughness: 0.45 });
    const real = new THREE.Mesh(new THREE.SphereGeometry(0.037, 20, 14), ballMat);
    real.position.set(2.75, 0.55, 0);
    const flight = new THREE.Mesh(new THREE.SphereGeometry(0.062, 20, 14), ballMat);
    flight.position.set(3.15, 0.55, 0);
    g.add(real, flight);
    label("BALL 74mm / game", 2.95, 1.05);
    if (template.bat) {
      const bat = template.bat.clone();
      bat.position.set(3.65, 0, 0);
      g.add(bat);
      label("BAT 86cm", 3.65, 1.15);
    }
    if (template.glove) {
      const glove = template.glove.clone();
      glove.position.set(4.15, 0.35, 0);
      g.add(glove);
      label("GLOVE", 4.15, 1.05);
    }
    this.scaleLineup = g;
    this.scene.add(g);
  }


  /** Contact point projected to screen % — the screen-space
   *  contact effect is centred exactly where bat met ball. */
  contactScreen(): { x: number; y: number } {
    const v = vis(0, 1.05, 0.35).project(this.camera);
    return {
      x: clamp((v.x * 0.5 + 0.5) * 100, 4, 96),
      y: clamp((-v.y * 0.5 + 0.5) * 100, 4, 96),
    };
  }

  resize() {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.w = Math.max(300, rect.width);
    this.h = Math.max(300, rect.height);
    this.renderer.setPixelRatio(Math.min(this.pixelRatioCap, window.devicePixelRatio || 1));
    this.renderer.setSize(this.w, this.h, false);
    this.camera.aspect = this.w / this.h;
    // Landscape/desktop: full-viewport framing, not a portrait cut-out.
    this.camera.fov = this.camera.aspect < 0.75 ? 67
      : this.camera.aspect < 1.1 ? 56
      : this.camera.aspect < 1.8 ? 50 : 46;
    this.camera.updateProjectionMatrix();
  }

  dispose() {
    this.scene.traverse((o) => {
      if (o instanceof THREE.Mesh || o instanceof THREE.Line || o instanceof THREE.Points) {
        o.geometry.dispose();
        const mat = o.material as THREE.Material | THREE.Material[];
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else mat.dispose();
      }
    });
    this.renderer.dispose();
    if (this.cpuScene) {
      this.cpuScene.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.geometry.dispose();
          const mat = o.material as THREE.Material | THREE.Material[];
          if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
          else mat.dispose();
        }
      });
    }
    this.pipRenderer?.dispose();
  }

  draw(state: SceneState, dt: number) {
    if (this.w === 0) this.resize();
    if (dt > 0) {
      // Adaptive quality, reworked after the sudden-resolution-drop
      // report: the old probe stepped pixel ratio down 0.22 every
      // 24 frames to a 0.5 floor (a sixth of an iPhone's native
      // linear resolution — abysmal) and recovery was gated on the
      // crowd being full, so it stuck there. Now: crowd thins
      // FIRST, resolution only under sustained distress, in small
      // steps, never below CSS pixels on a real GPU, and it climbs
      // back whenever there's headroom. Samples cap at 34 ms so a
      // single hitch (board redraw, GC) can't crater the average.
      this.frameEmaMs = this.frameEmaMs * 0.94 + Math.min(dt * 1000, 34) * 0.06;
      if (++this.perfFrames >= 45) {
        this.perfFrames = 0;
        const dpr = window.devicePixelRatio || 1;
        const floor = this.weakGpu ? 0.75 : 1.0;
        const ceil = Math.min(2, dpr);
        if (this.perfCooldown > 0) this.perfCooldown--;
        if (this.frameEmaMs > 26 && this.crowdScale > 0.25) {
          this.crowdScale = Math.max(0.25, this.crowdScale * 0.7);
        } else if (this.frameEmaMs > 29 && this.pixelRatioCap > floor
          && this.perfCooldown === 0) {
          this.pixelRatioCap = Math.max(floor, this.pixelRatioCap - 0.12);
          this.renderer.setPixelRatio(Math.min(this.pixelRatioCap, dpr));
          this.renderer.setSize(this.w, this.h, false);
          this.perfCooldown = 4; // ~3 s before any further step
        } else if (this.frameEmaMs < 19.5) {
          if (this.crowdScale < 1) {
            this.crowdScale = Math.min(1, this.crowdScale * 1.35);
          } else if (this.pixelRatioCap < ceil && this.perfCooldown === 0) {
            this.pixelRatioCap = Math.min(ceil, this.pixelRatioCap + 0.1);
            this.renderer.setPixelRatio(Math.min(this.pixelRatioCap, dpr));
            this.renderer.setSize(this.w, this.h, false);
            this.perfCooldown = 2;
          }
        }
      }
    }
    if (state.stadium.id !== this.stadiumId) {
      this.stadiumId = state.stadium.id;
      this.scene.remove(this.stadium.group);
      this.stadium.group.traverse((o) => {
        if (o instanceof THREE.InstancedMesh) o.dispose();
        if (o instanceof THREE.Mesh) {
          o.geometry.dispose();
          const mat = o.material as THREE.Material | THREE.Material[];
          const mats = Array.isArray(mat) ? mat : [mat];
          for (const m of mats) {
            const map = (m as THREE.MeshStandardMaterial).map;
            if (map) map.dispose();
            m.dispose();
          }
        }
      });
      this.stadium = buildStadium(state.stadium);
      freezeStatic(this.stadium.group);
      this.scene.add(this.stadium.group);
      const pal = state.stadium.palette;
      this.hemi.intensity = pal.hemiIntensity;
      this.keyLight.intensity = pal.keyIntensity;
      this.keyLight.color.set(pal.keyColor);
      this.scene.fog = new THREE.Fog(
        pal.vibe === "aurora-night" ? "#0a2e3e"
          : pal.dome ? pal.skyMid : pal.skyLow, 195, 540);
    }
    this.stadium.skyTime.value = state.time;

    const front = state.camera === "customize";
    const key = Object.values(state.look).join("|") + (front ? "F" : "B");
    if (key !== this.lookKey) {
      this.lookKey = key;
      this.batter?.setLook(state.look);
      const tapeTex = patternTexture(
        state.look.tapePattern === "solid" ? "trim" : state.look.tapePattern,
        state.look.tape, state.look.tapeAccent);
      tapeTex.repeat.set(2, 1);
      this.batGripMat.map?.dispose();
      this.batGripMat.map = tapeTex;
      this.batGripMat.color.set("#ffffff");
      this.batGripMat.needsUpdate = true;
      this.applyBatDesign(state.look);
      // Bat shape items swap the silhouette; standard keeps the
      // authored GLB bat.
      const shape = state.look.batShape;
      if (this.batAuthored) this.batAuthored.visible = !this.batShapes.has(shape);
      for (const [id, mesh] of this.batShapes) mesh.visible = id === shape;
      // Glove design texture on the sculpted gloves themselves
      // (it used to land on a material no glove mesh used).
      const gloveBase = state.look.gloves === "transparent" ? "#f8fafc" : state.look.gloves;
      this.gloveSolidMat.map?.dispose();
      if (state.look.glovesPattern) {
        const gloveTex = patternTexture(
          state.look.glovesPattern === "solid" ? "trim" : state.look.glovesPattern,
          gloveBase, state.look.glovesAccent);
        gloveTex.repeat.set(2, 1);
        this.gloveSolidMat.map = gloveTex;
        this.gloveSolidMat.color.set("#ffffff");
      } else {
        this.gloveSolidMat.map = null;
        this.gloveSolidMat.color.set(gloveBase);
      }
      this.gloveSolidMat.needsUpdate = true;
      this.gloveAccentMat.color.set(state.look.glovesAccent);
      this.gloveShadeMat.color.set(state.look.gloves === "transparent" ? "#cbd5e1" : state.look.gloves)
        .multiplyScalar(0.68);
      this.gloveAccentMat.needsUpdate = true;
    }

    // Crowd density by mode: Training is a sparse practice park,
    // Classic moderate, Arcade/Duel a full house. Instances were
    // scattered randomly, so showing a prefix thins evenly.
    for (const set of this.stadium.crowdMeshes) {
      set.mesh.count = Math.round(
        set.total * clamp(state.crowdDensity, 0, 1) * this.crowdScale);
    }
    // Crowd life: shader wave always travels; cheer/jump bursts on
    // contact, board hits and hot combos, decaying smoothly.
    CROWD_UNIFORMS.uTime.value = state.time;
    const exciteTarget = clamp(
      state.contactFlash * 1.2 + state.boardFlash + (state.combo >= 3 ? 0.45 : state.combo >= 2 ? 0.25 : 0),
      0, 1);
    this.crowdExcite += (exciteTarget - this.crowdExcite) * Math.min(1, dt * 5 + 0.02);
    CROWD_UNIFORMS.uExcite.value = this.crowdExcite;
    const sideSign = state.batterHand === "L" ? 1 : -1;
    this.podium.visible = front;
    this.podium.position.x = sideSign * 0.95;
    this.backdrop.visible = front && Math.abs(Math.atan2(Math.sin(state.customizeOrbit), Math.cos(state.customizeOrbit))) < 0.85;
    this.backdrop.position.x = sideSign * 0.9;
    this.batterBlob.position.x = sideSign * 1.08;
    this.batterBlob.position.y = front ? PODIUM_Y + 0.0015 : 0.036;
    this.batterBlob.scale.setScalar(front ? 0.82 : 1);
    // Soles rest exactly on the podium top in the editor and on
    // the home dirt in play — never sunk, never floating.
    if (this.batter) {
      this.batter.group.position.y = front ? PODIUM_Y : GROUND_Y;
      this.batter.group.scale.set(
        BATTER_SCALE * state.look.bodyW,
        BATTER_SCALE * state.look.bodyH,
        BATTER_SCALE * state.look.bodyW);
      this.batter.group.visible = state.camera !== "captureScale";
    }
    if (this.pitcher) this.pitcher.group.visible = state.camera !== "captureScale";
    if (this.scaleLineup) this.scaleLineup.visible = state.camera === "captureScale";
    // Bat flame aura by combo tier + element colour.
    const tier = state.combo >= 5 ? 3 : state.combo >= 3 ? 2 : state.combo >= 2 ? 1 : 0;
    const elem = ELEMENT_COLORS[state.element];
    const flicker = 0.85 + Math.sin(state.time * 23) * 0.15 + Math.sin(state.time * 37) * 0.08;
    this.batFlames.forEach((flame, i) => {
      const on = (state.camera === "batting" || state.camera === "flight" || state.camera === "replay") && (tier > 0 || state.element !== "none");
      flame.visible = on;
      if (!on) return;
      const base = tier === 0 ? 0.16 : 0.24 + tier * 0.17;
      const sc = base * flicker * (1 - i * 0.1);
      flame.scale.set(sc, sc * 1.5, 1);
      const mat = flame.material as THREE.SpriteMaterial;
      mat.color.set(elem.flame);
      mat.opacity = (tier === 0 ? 0.22 : 0.34 + tier * 0.16) * (1 - i * 0.13);
      flame.position.x = Math.sin(state.time * 17 + i * 1.7) * 0.02 * (tier + 1);
    });
    // Batter temporal smoothing (the pitcher already had it; the
    // batter didn't, which read as post-hit jank): critically
    // damped follow, near-transparent through the swing itself so
    // the barrel still meets the ball, softer on the return and
    // in stance so keyframe joins and waggle never step.
    const bTarget = batterPose(state);
    if (!this.prevBatterPose || dt <= 0) {
      this.prevBatterPose = bTarget;
    } else {
      const rate = state.swingT >= 0 && state.swingT < 0.3 ? 90
        : state.swingT >= 0.52 ? 13
        : state.swingT >= 0.3 ? 30
        : state.camera === "menu" || state.camera === "customize" ? 18
        : 20;
      const k = 1 - Math.exp(-Math.min(dt, 0.05) * rate);
      this.prevBatterPose = sanitizePose(mixPose(this.prevBatterPose, bTarget, k));
    }
    const bPose = this.prevBatterPose;
    applyJointPose(this.batter, bPose);
    // Bullpen identity: uniform + build follow whoever is on the mound.
    const pKey = Object.values(state.pitcherLook).join("|");
    if (pKey !== this.pitcherLookKey) {
      this.pitcherLookKey = pKey;
      this.pitcher?.setLook(state.pitcherLook);
      this.pitcher?.group.scale.set(
        PITCHER_SCALE * state.pitcherLook.bodyW,
        PITCHER_SCALE * state.pitcherLook.bodyH,
        PITCHER_SCALE * state.pitcherLook.bodyW);
    }
    // Temporal smoothing: piecewise keyframe joins had velocity
    // discontinuities (janky delivery). Critically-damped follow —
    // fast through release so the whip stays, soft at set/idle.
    const targetPose = pitcherPose(state);
    if (!this.prevPitcherPose) {
      this.prevPitcherPose = targetPose;
    } else {
      const rate = state.pitcherT >= 0.47 && state.pitcherT < 0.95 ? 34 : 15;
      const k = 1 - Math.exp(-Math.max(dt, 1 / 240) * rate);
      this.prevPitcherPose = mixPose(this.prevPitcherPose, targetPose, k);
    }
    applyJointPose(this.pitcher, this.prevPitcherPose);
    // Keeper behind the plate: glove tracks the pitch target with
    // damped follow, body shifts with it, gear rides the pose.
    if (this.keeper) {
      // Fade, never pop: out before the pitch comes in (he was
      // standing dead-centre in the pitch lane, blocking the ball),
      // back in for the catch/toss and on replay/margin cameras.
      const want = state.keeper.show && state.camera !== "captureScale" ? 1 : 0;
      const step = Math.min(Math.max(dt, 1 / 240), 0.05)
        / (want > this.keeperFade ? 0.22 : 0.15);
      this.keeperFade += clamp(want - this.keeperFade, -step, step);
      const fade = clamp(this.keeperFade, 0, 1);
      const show = fade > 0.02;
      this.keeper.group.visible = show;
      if (show) {
        for (const k of this.keeperMats) {
          k.mat.opacity = k.opacity * fade;
          k.mat.transparent = k.transparent || fade < 0.999;
          k.mat.depthWrite = fade > 0.6 ? k.depthWrite : false;
        }
        for (const mesh of this.keeperMeshes) mesh.castShadow = fade > 0.5;
        const gk = 1 - Math.exp(-Math.min(Math.max(dt, 1 / 240), 0.05) * 16);
        this.keeperGlove.x += (state.keeper.gloveX - this.keeperGlove.x) * gk;
        this.keeperGlove.y += (state.keeper.gloveY - this.keeperGlove.y) * gk;
        const kTarget = keeperPose(state, this.keeperGlove);
        if (!this.prevKeeperPose || dt <= 0) {
          this.prevKeeperPose = kTarget;
        } else {
          const rate = 20;
          const kk = 1 - Math.exp(-Math.min(dt, 0.05) * rate);
          this.prevKeeperPose = mixPose(this.prevKeeperPose, kTarget, kk);
        }
        const kp = this.prevKeeperPose;
        applyJointPose(this.keeper, kp);
        const gm = zoneToMetres(this.keeperGlove.x, this.keeperGlove.y);
        this.keeper.group.position.set(
          (state.batterHand === "L" ? -0.18 : 0.18) + gm.x * 0.35,
          GROUND_Y, 1.06);
        const lean = Math.atan2(kp.chest.z - kp.pelvis.z, Math.max(0.2, kp.chest.y - kp.pelvis.y));
        if (this.keeperMask) {
          this.keeperMask.position.set(
            kp.chest.x, kp.chest.y + 0.38, kp.chest.z - 0.2);
          this.keeperMask.rotation.x = lean * 0.75;
        }
        if (this.keeperProtector) {
          this.keeperProtector.position.set(
            kp.chest.x, kp.chest.y - 0.04, kp.chest.z - 0.21);
          this.keeperProtector.rotation.x = lean * 0.8;
        }
        this.keeperShins.forEach((shin, i) => {
          const knee = i === 0 ? kp.kneeL : kp.kneeR;
          const foot = i === 0 ? kp.footL : kp.footR;
          if (knee) {
            shin.position.set(
              (knee.x + foot.x) / 2, (knee.y + foot.y) / 2 + 0.04,
              (knee.z + foot.z) / 2 - 0.1);
            shin.rotation.x = lean * 0.35;
          }
        });
      }
    }
    // Anchor the bat to the grip: knob at the grip point, barrel along
    // batDir, hands stacked on the tape above it.
    if (bPose.grip && bPose.batDir && this.batter) {
      this.batGroup.visible = true;
      // Grip world must use the same body scale as the character
      // group, or gloves drift off the wrists for non-athletic builds.
      this.batGroup.position.set(
        bPose.grip.x * BATTER_SCALE * state.look.bodyW,
        bPose.grip.y * BATTER_SCALE * state.look.bodyH + (front ? PODIUM_Y : GROUND_Y),
        bPose.grip.z * BATTER_SCALE * state.look.bodyW,
      );
      // Full basis, not just up-vector alignment: +Y up the bat,
      // +Z toward the wrists (palm side), so the sculpted fingers
      // always wrap the front of the handle and thumbs oppose —
      // a bare setFromUnitVectors left the roll arbitrary, which is
      // what flipped the hands.
      const dir = bPose.batDir.clone().normalize();
      const wristSide = wristOffsetDir(dir, V(-Math.cos(bPose.facing), 0, -Math.sin(bPose.facing)));
      const xAxis = new THREE.Vector3().crossVectors(dir, wristSide).normalize();
      const zAxis = new THREE.Vector3().crossVectors(xAxis, dir).normalize();
      const basis = new THREE.Matrix4().makeBasis(xAxis, dir, zAxis);
      this.batGroup.quaternion.setFromRotationMatrix(basis);
      this.gripWorld.copy(this.batGroup.position);
      this.gripDir.copy(dir);
      // Stretch each cuff bridge glove-palm -> wrist (lead glove to
      // lead wrist), overlapping both ends so there is never a gap.
      const leadSide = bPose.lead;
      const rearSide = leadSide === "L" ? "R" : "L";
      const palmLocalY = [0.075, 0.19];
      const sides = [leadSide, rearSide] as ("L" | "R")[];
      this.gloveBridges.forEach((bridge, i) => {
        const w = this.batter?.wristWorld(sides[i] as "L" | "R");
        if (!w) { bridge.visible = false; return; }
        const palm = new THREE.Vector3(0, palmLocalY[i] as number, 0.045)
          .applyMatrix4(new THREE.Matrix4().compose(
            this.batGroup.position, this.batGroup.quaternion,
            new THREE.Vector3(1.07, 1.07, 1.07)));
        const forearm = w.wrist.clone().lerp(w.elbow, 0.22);
        const mid = palm.clone().add(forearm).multiplyScalar(0.5);
        const axis = forearm.clone().sub(palm);
        const len = Math.max(0.03, axis.length());
        bridge.visible = true;
        bridge.position.copy(mid);
        bridge.scale.set(1, len + 0.02, 1);
        bridge.quaternion.setFromUnitVectors(UP, axis.normalize());
      });
    } else {
      this.batGroup.visible = false;
      for (const b of this.gloveBridges) b.visible = false;
    }
    // Contact flash burst at the plate.
    if (state.contactFlash > 0.02) {
      const f = state.contactFlash;
      this.contactFlashSprite.visible = true;
      const s = 0.7 + (1 - f) * 2.1;
      this.contactFlashSprite.scale.set(s, s, 1);
      (this.contactFlashSprite.material as THREE.SpriteMaterial).opacity = f * 0.95;
    } else {
      this.contactFlashSprite.visible = false;
    }
    // No swing ghost/outline echoes: they rendered through the
    // body and, in the editor, ahead of the real bat ("some weird
    // outline moves first and then it clips through everything").
    // The bat itself, chunky and fast, carries the swing read.

    // Boards loop brand ads in random order, each on its own timer.
    // A board canvas is redrawn ONLY when its ad swaps or its hit
    // flash toggles — redrawing every frame was the board-hit stutter.
    this.stadium.boards.forEach((board, bi) => {
      if (state.time >= board.nextSwapAt) {
        let next = Math.floor(Math.random() * BRANDS.length);
        if (next === board.brandIndex) next = (next + 1) % BRANDS.length;
        board.brandIndex = next;
        board.nextSwapAt = state.time + 3.5 + Math.random() * 3.5;
      }
      const flashOn = state.boardFlashIndex === bi &&
        state.boardFlash > 0.25 && Math.floor(state.boardFlash * 10) % 2 === 0;
      const key = `${board.brandIndex}|${flashOn ? 1 : 0}`;
      if (key !== board.lastKey) {
        board.lastKey = key;
        this.drawBoardAd(board, flashOn);
      }
    });
    // Floodlight hit flash: struck head strobes + glow flares.
    this.stadium.floodlightMats.forEach((mat, fi) => {
      const active = state.floodlightFlashIndex === fi && state.floodlightFlash > 0.05;
      const on = active && Math.floor(state.floodlightFlash * 12) % 2 === 0;
      mat.color.set(on ? "#ffd23e" : "#ffffff");
      const glowSprite = this.stadium.floodlightGlows[fi];
      if (glowSprite) {
        const base = state.stadium.palette.dome ? 0.55 : 0.28;
        const m = glowSprite.material as THREE.SpriteMaterial;
        m.opacity = active ? Math.min(1, base + state.floodlightFlash * 0.8) : base;
        const gs = active ? 8.5 + state.floodlightFlash * 14 : 8.5;
        glowSprite.scale.set(gs, gs, 1);
      }
    });
    for (const m of this.stadium.poleMats) m.emissiveIntensity = state.poleFlash * 1.6;

    // Pitch ball: leaves the pitcher's hand high, settles to the zone,
    // grows as it approaches so it reads like the original's.
    // Special balls each read at a glance: colour + glow + scale +
    // behaviour (ghost vanishes midway, multi splits in three,
    // magnet bends toward the reticle, target wears its ring).
    const itemStyle: Record<string, [string, string]> = {
      goldball: ["#b8860b", "#fde68a"],
      doubleball: ["#7c3aed", "#ddd6fe"],
      lifeball: ["#16a34a", "#bbf7d0"],
      fireball: ["#ea580c", "#fed7aa"],
      freezeball: ["#0284c7", "#bae6fd"],
      twisterball: ["#c026d3", "#f5d0fe"],
      bombball: ["#dc2626", "#1f2937"],
      heavyball: ["#78350f", "#44403c"],
      ghostball: ["#7c3aed", "#ede9fe"],
      multiball: ["#0f766e", "#99f6e4"],
      magnetball: ["#be123c", "#fecdd3"],
      rocketball: ["#c2410c", "#ffedd5"],
      moonball: ["#a16207", "#fef9c3"],
      giantball: ["#db2777", "#fbcfe8"],
      tinyball: ["#0369a1", "#e0f2fe"],
      targetball: ["#b91c1c", "#ffffff"],
    };
    if (state.pitchBall) {
      // Magnet ball visibly bends toward the reticle late.
      let bx = state.pitchBall.x;
      let by = state.pitchBall.y;
      if (state.pitchType === "magnetball") {
        const bend = Math.pow(state.pitchT, 2) * 0.45;
        bx = lerp(bx, state.aimX, bend);
        by = lerp(by, state.aimY, bend);
      }
      const m = zoneToMetres(bx, by);
      this.ball.visible = true;
      const pos = vis(m.x, m.y, state.pitchBall.z);
      const settle = smoothstep(0, 0.45, state.pitchT);
      pos.y = lerp(state.releaseYM || 2.25, pos.y, settle);
      if (state.ballInHand && this.pitcher) {
        // In the throwing hand through the whole delivery: seated
        // just past the wrist along the forearm line, where the
        // fingers wrap it. It leaves from here at release.
        const { wrist, elbow } = this.pitcher.wristWorld(state.pitcherHand);
        const fore = wrist.clone().sub(elbow).normalize();
        pos.copy(wrist).addScaledVector(fore, 0.085);
        this.handBallPos = pos.clone();
      } else if (this.handBallPos && state.pitchT < 0.1) {
        // First frames after release: blend from the hand's actual
        // release point onto the pitch trajectory — no floating
        // start, no snap to a pre-parked spot.
        pos.lerpVectors(this.handBallPos, pos, smoothstep(0, 0.1, state.pitchT));
      } else if (state.pitchT >= 0.1) {
        this.handBallPos = null;
      }
      this.ball.position.copy(pos);
      const sizeMul =
        state.pitchType === "giantball" ? 2.35
        : state.pitchType === "tinyball" ? 0.52
        : state.pitchType === "heavyball" ? 1.38
        : state.pitchType === "moonball" ? 1.28
        : state.pitchType === "rocketball" ? 0.9
        : 1;
      // Past the plate the ball keeps travelling (bounce/roll):
      // it shrinks only slightly with distance, never drops dead.
      // Scale audit: base ball Ø0.124 m (chibi-hero size, ~1/4 of
      // the batter's head width). At the plate it read Ø0.22 m —
      // 2.6x the barrel diameter. Cap the approach growth so it
      // crosses at ~Ø0.17 m: still readable, no longer a melon.
      const s = (0.85 + Math.min(state.pitchT, 1) * 0.55) * sizeMul *
        clamp(1 - Math.max(0, state.pitchT - 1) * 0.22, 0.78, 1);
      this.ball.scale.set(s, s, s);
      // Spin reads the pitch: curves/sliders bite sideways, the
      // knuckleball barely rotates, the twister corkscrews, heavy
      // iron lumbers, moon barely turns, rocket blurs.
      const spinRate =
        state.pitchType === "curveball" ? 26
        : state.pitchType === "slider" ? -30
        : state.pitchType === "screwball" ? -24
        : state.pitchType === "knuckleball" ? 3
        : state.pitchType === "twisterball" ? 44
        : state.pitchType === "splitter" ? 18
        : state.pitchType === "heavyball" ? 7
        : state.pitchType === "moonball" ? 4
        : state.pitchType === "rocketball" ? 60
        : state.pitchType === "ghostball" ? 12
        : 34;
      // Spin only while actually in flight: still in the glove at
      // windup, decaying into the mitt after the plate — never a
      // globe spinning on the spot.
      const spinAmt = smoothstep(0.02, 0.14, state.pitchT) *
        (state.pitchT <= 1 ? 1 : clamp(1.7 - (state.pitchT - 1) * 0.8, 0.25, 1));
      const spin = dt * spinRate * spinAmt;
      this.ball.rotation.x += spin;
      this.ball.rotation.z += spin * (state.pitchType === "twisterball" ? 0.9 : 0.35);
      const mat = this.ball.material as THREE.MeshStandardMaterial;
      const style = state.pitchType ? itemStyle[state.pitchType] : undefined;
      mat.emissive.set(style?.[0] ?? "#000000");
      // Bomb pulses like it's ticking; target throbs; ghost fades.
      mat.emissiveIntensity = !style ? 0
        : state.pitchType === "bombball" ? 0.7 + Math.abs(Math.sin(state.time * 9)) * 0.9
        : state.pitchType === "targetball" ? 0.7 + Math.abs(Math.sin(state.time * 7)) * 0.7
        : 0.95;
      mat.color.set(style?.[1] ?? "#ffffff");
      // Ghost ball: solid, then VANISHES midway, reappears late —
      // the hint said trust your timing.
      const t = state.pitchT;
      const ghostAlpha = state.pitchType !== "ghostball" ? 1
        : t < 0.36 ? 1
        : t < 0.46 ? 1 - (t - 0.36) / 0.1 * 0.94
        : t < 0.74 ? 0.06
        : t < 0.84 ? 0.06 + (t - 0.74) / 0.1 * 0.94
        : 1;
      mat.transparent = ghostAlpha < 1;
      mat.opacity = ghostAlpha;
      // Coloured glow halo for every special ball.
      const glowCol: Record<string, string> = {
        goldball: "#ffd23e", doubleball: "#a78bfa", lifeball: "#4ade80",
        fireball: "#ff6a1a", freezeball: "#7dd3fc", twisterball: "#e879f9",
        bombball: "#f87171", heavyball: "#fbbf24", ghostball: "#c4b5fd",
        multiball: "#2dd4bf", magnetball: "#fb7185", rocketball: "#f97316",
        moonball: "#fde68a", giantball: "#f472b6", tinyball: "#38bdf8",
        targetball: "#ef4444",
      };
      const gc = state.pitchType ? glowCol[state.pitchType] : undefined;
      this.pitchGlow.visible = !!gc && !state.ballInHand;
      if (gc) {
        const gm = this.pitchGlow.material as THREE.SpriteMaterial;
        gm.color.set(gc);
        gm.opacity = (state.pitchType === "rocketball" ? 0.95 : 0.75) * ghostAlpha;
        this.pitchGlow.position.copy(pos);
        const gs = (0.34 + t * 0.5) * sizeMul *
          (state.pitchType === "moonball" ? 1.7 : state.pitchType === "rocketball" ? 1.35 : 1);
        this.pitchGlow.scale.set(gs, gs, 1);
      }
      // Multi ball splits into three after release, converging back
      // at the plate so one barrelled swing can crush all three.
      const split = state.pitchType === "multiball"
        ? Math.sin(Math.PI * clamp((t - 0.18) / 0.82, 0, 1)) : 0;
      this.decoyBalls.forEach((decoy, i) => {
        decoy.visible = split > 0.03;
        if (!decoy.visible) return;
        const side = i === 0 ? -1 : 1;
        decoy.position.set(
          pos.x + side * 0.34 * split,
          pos.y + (i === 0 ? 0.16 : -0.13) * split,
          pos.z + 0.1 * split);
        const ds = s * 0.92;
        decoy.scale.set(ds, ds, ds);
        decoy.rotation.x += dt * 22;
      });
      // Target ball wears its bullseye ring, facing the camera.
      this.targetRing.visible = state.pitchType === "targetball" && !state.ballInHand;
      if (this.targetRing.visible) {
        this.targetRing.position.copy(pos);
        this.targetRing.lookAt(this.camera.position);
        const rs = (0.55 + t * 0.85) * (1 + Math.sin(state.time * 7) * 0.07);
        this.targetRing.scale.set(rs, rs, 1);
        this.targetRing.rotation.z += dt * 0.9;
      }
    } else {
      this.ball.visible = false;
      this.pitchGlow.visible = false;
      this.targetRing.visible = false;
      if (!state.flightBall) for (const d of this.decoyBalls) d.visible = false;
    }

    // Flight ball + glow + trail
    if (state.flightBall) {
      const pos = vis(state.flightBall.x, state.flightBall.y, state.flightBall.z);
      this.flightBallMesh.visible = true;
      this.flightBallMesh.position.copy(pos);
      const sizeMul =
        state.pitchType === "giantball" ? 2.1
        : state.pitchType === "tinyball" ? 0.55
        : state.pitchType === "heavyball" ? 1.35
        : state.pitchType === "moonball" ? 1.25
        : 1;
      // THE scale bug: flight scale GREW with distance (1.85 ->
      // 3.45), so a deep ball rendered Ø0.43 m — twice a crowd
      // head, half a seated fan. A real ball only shrinks as it
      // travels: start at contact size, decay toward true size.
      const s = (1.42 - 0.47 * clamp(state.flightBall.z / 90, 0, 1)) * sizeMul;
      this.flightBallMesh.scale.set(s, s, s);
      // Spin tied to distance travelled, not wall-clock: slow-mo
      // and replay speed ramps keep the same rotation per metre
      // instead of the ball spinning on the spot.
      if (this.prevFlightPos) {
        this.flightBallMesh.rotation.x -= pos.distanceTo(this.prevFlightPos) * 2.4;
      }
      this.prevFlightPos = pos.clone();
      this.flightGlow.visible = true;
      // Multi crush: the extra balls fly out alongside, fanning apart.
      this.decoyBalls.forEach((decoy, i) => {
        const show = state.pitchType === "multiball" && state.multiCount > i + 1;
        decoy.visible = show;
        if (!show) return;
        const side = i === 0 ? -1 : 1;
        const fan = clamp(state.flightBall!.z / 55, 0, 1);
        decoy.position.set(
          pos.x + side * (0.5 + fan * 3.2),
          pos.y + (i === 0 ? 0.4 : -0.3) * (0.4 + fan),
          pos.z - fan * 2.5);
        decoy.scale.set(s * 0.92, s * 0.92, s * 0.92);
        decoy.rotation.x -= dt * 16;
      });
      // Item-ball homers fly in their own colour; otherwise the
      // gear element owns the trail/glow.
      const itemGlow: Record<string, string> = {
        goldball: "#ffd23e", doubleball: "#a78bfa", lifeball: "#4ade80",
        fireball: "#ff6a1a", freezeball: "#7dd3fc",
        twisterball: "#e879f9", bombball: "#f87171",
        heavyball: "#fbbf24", ghostball: "#c4b5fd", multiball: "#2dd4bf",
        magnetball: "#fb7185", rocketball: "#f97316", moonball: "#fde68a",
        giantball: "#f472b6", tinyball: "#38bdf8", targetball: "#ef4444",
      };
      (this.flightGlow.material as THREE.SpriteMaterial).color.set(
        (state.pitchType ? itemGlow[state.pitchType] : undefined) ??
        ELEMENT_COLORS[state.element].glow);
      this.flightGlow.position.copy(pos);
      const gs = 0.55 + clamp(state.flightBall.z / 60, 0, 0.55);
      this.flightGlow.scale.set(gs, gs, 1);
    } else {
      this.flightBallMesh.visible = false;
      this.prevFlightPos = null;
      this.flightGlow.visible = false;
      if (!state.pitchBall) for (const d of this.decoyBalls) d.visible = false;
    }
    const trail = state.trail.slice(-64);
    if (trail.length > 2) {
      // Stable ribbon: points are smoothed (3-tap) and the ribbon's
      // side vector is parallel-transported along the path instead of
      // recomputed from dir x toCam each point — that cross product
      // flipped sign when the ball flew near the camera axis, which
      // was the flicker right at the ball, worst in replays. The
      // ribbon also stops short of the ball and tapers at the head.
      const raw = trail.map((pt) => vis(pt.x, pt.y, pt.z));
      const pts = raw.map((v, i) => {
        const a = raw[Math.max(0, i - 1)] ?? v;
        const b = raw[Math.min(raw.length - 1, i + 1)] ?? v;
        return v.clone().multiplyScalar(0.5).addScaledVector(a, 0.25).addScaledVector(b, 0.25);
      });
      const camPos = this.camera.position;
      let side = new THREE.Vector3(0, 1, 0);
      const n = pts.length;
      pts.forEach((v, i) => {
        const t01 = i / (n - 1); // 0 tail -> 1 head
        const prev = pts[Math.max(0, i - 1)] ?? v;
        const next = pts[Math.min(n - 1, i + 1)] ?? v;
        const dir = next.clone().sub(prev);
        if (dir.lengthSq() > 1e-8) {
          dir.normalize();
          // Transport: remove the along-path component, keep direction.
          side = side.clone().addScaledVector(dir, -side.dot(dir));
          if (side.lengthSq() < 1e-6) {
            side = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 1, 0));
            if (side.lengthSq() < 1e-6) side.set(1, 0, 0);
          }
          side.normalize();
          // Blend toward camera-facing only where it's well-defined,
          // so the ribbon reads wide without ever flipping.
          const toCam = camPos.clone().sub(v);
          const facing = new THREE.Vector3().crossVectors(dir, toCam);
          if (facing.lengthSq() > 0.04 * toCam.lengthSq()) {
            facing.normalize();
            if (facing.dot(side) < 0) facing.negate();
            side.lerp(facing, 0.35).normalize();
          }
        }
        const dist = clamp(v.distanceTo(camPos) / 55, 0.35, 2.2);
        // Taper at BOTH ends: hair at tail, soft at head, pinching
        // closed before the ball so no hard edge sits on it.
        const headPinch = 1 - smoothstep(0.86, 1, t01) * 0.85;
        const w = (0.01 + 0.07 * Math.pow(t01, 1.6)) * dist * headPinch;
        const fade = Math.pow(t01, 1.7) * 0.85 * (1 - smoothstep(0.9, 1, t01) * 0.55);
        const a = v.clone().addScaledVector(side, w);
        const b = v.clone().addScaledVector(side, -w);
        this.trailPositions.set([a.x, a.y, a.z, b.x, b.y, b.z], i * 6);
        const tc = ELEMENT_COLORS[state.element].trail;
        this.trailColors.set(
          [fade * tc[0], fade * tc[1], fade * tc[2], fade * tc[0], fade * tc[1], fade * tc[2]],
          i * 6,
        );
      });
      this.trailRibbon.geometry.setDrawRange(0, (n - 1) * 6);
      (this.trailRibbon.geometry.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
      (this.trailRibbon.geometry.getAttribute("color") as THREE.BufferAttribute).needsUpdate = true;
      this.trailRibbon.visible = true;
    } else {
      this.trailRibbon.visible = false;
    }

    // Tapered reticle: gold, green when centred on the pitch.
    // The fixed pitch box shares its visibility.
    this.reticle.visible = state.showReticle;
    this.pitchBox.visible = state.showReticle;
    if (state.showReticle) {
      const m = zoneToMetres(state.aimX, state.aimY);
      this.reticle.position.copy(vis(m.x, m.y, 0.55));
      const pulse = 0.985 + Math.sin(state.time * 6) * 0.015;
      // Mirror taper for a left-handed batter: inner edge stays
      // toward the player, outer barrel edge away.
      this.reticle.scale.set((state.batterHand === "L" ? -1 : 1) * pulse, pulse, 1);
      const dist = Math.hypot(state.aimX - state.targetX, state.aimY - state.targetY);
      const locked = state.pitchT > 0.4 && dist < 0.16;
      const close = state.pitchT > 0.4 && dist < 0.32;
      const col = locked ? "#7dff8a" : close ? "#ffe45c" : "#ffc61a";
      this.reticleMats[0]?.color.set(col);
      this.reticleMats[2]?.color.set(col);
      this.reticleMats[3]?.color.set(col);
    }
    // Called-shot marker over the called third of the park
    if (state.calledShot !== null && (state.camera === "batting" || state.camera === "flight")) {
      const deg = state.calledShot * 27;
      const rad = (deg * Math.PI) / 180;
      const r = wallRadiusAt(deg, state.stadium) + 6;
      const pos = vis(Math.sin(rad) * r, 0, Math.cos(rad) * r);
      this.calledMarker.visible = true;
      this.calledMarker.position.set(pos.x, 11.5 + Math.sin(state.time * 3) * 0.5, pos.z);
      this.calledMarker.rotation.y = -rad;
      const pulse = 1 + Math.sin(state.time * 5) * 0.08;
      this.calledMarker.scale.set(pulse, pulse, 1);
    } else {
      this.calledMarker.visible = false;
    }

    // Particles (logic coords, compressed with the shell). Colour
    // stays hot; alpha and size carry the fade, so sparks shrink
    // and vanish instead of dimming into grey blobs.
    const parts = state.particles.slice(0, 500);
    const col = new THREE.Color();
    parts.forEach((p, i) => {
      const v = vis(p.x, p.y, p.z);
      this.particlePositions[i * 3] = v.x;
      this.particlePositions[i * 3 + 1] = v.y;
      this.particlePositions[i * 3 + 2] = v.z;
      col.set(p.color);
      this.particleColors[i * 3] = col.r;
      this.particleColors[i * 3 + 1] = col.g;
      this.particleColors[i * 3 + 2] = col.b;
      const frac = clamp(p.life / p.maxLife, 0, 1);
      this.particleSizes[i] = p.size * (0.3 + 0.7 * frac);
      this.particleAlphas[i] = Math.min(1, frac * 2.4);
      this.particleAngles[i] = p.angle;
    });
    this.particles.geometry.setDrawRange(0, parts.length);
    for (const name of ["position", "color", "aSize", "aAlpha", "aAngle"]) {
      (this.particles.geometry.getAttribute(name) as THREE.BufferAttribute).needsUpdate = true;
    }

    this.updateCamera(state, dt);
    this.renderer.render(this.scene, this.camera);
    this.drawCpuPip(state, dt);
  }

  /** Duel/Career PiP: the CPU slugger's simulated at-bat on its
   *  own small canvas inside the rounded HTML frame (right 12px,
   *  top 34%, w min(132px,34vw), aspect 1.28). */
  private drawCpuPip(state: SceneState, dt: number) {
    if (!state.cpuPip.show || !this.cpuScene || !this.cpuCamera || !this.cpuModel) return;
    const key = Object.values(state.cpuPip.look).join("|");
    if (key !== this.cpuLookKey) {
      this.cpuLookKey = key;
      this.cpuModel.setLook(state.cpuPip.look);
    }
    const target = cpuPose(state);
    if (!this.prevCpuPose || dt <= 0) {
      this.prevCpuPose = target;
    } else {
      const rate = state.cpuPip.swingT >= 0 && state.cpuPip.swingT < 0.3 ? 80 : 26;
      const k = 1 - Math.exp(-Math.min(dt, 0.05) * rate);
      this.prevCpuPose = sanitizePose(mixPose(this.prevCpuPose, target, k));
    }
    const p = this.prevCpuPose;
    applyJointPose(this.cpuModel, p);
    if (p.grip && p.batDir) {
      this.cpuBat.visible = true;
      this.cpuBat.position.set(
        p.grip.x * BATTER_SCALE,
        p.grip.y * BATTER_SCALE + GROUND_Y,
        p.grip.z * BATTER_SCALE);
      const dir = p.batDir.clone().normalize();
      const wristSide = wristOffsetDir(dir, V(-Math.cos(p.facing), 0, -Math.sin(p.facing)));
      const xAxis = new THREE.Vector3().crossVectors(dir, wristSide).normalize();
      const zAxis = new THREE.Vector3().crossVectors(xAxis, dir).normalize();
      this.cpuBat.quaternion.setFromRotationMatrix(
        new THREE.Matrix4().makeBasis(xAxis, dir, zAxis));
    } else {
      this.cpuBat.visible = false;
    }
    // His at-bat, readable end to end: pitch comes in from the
    // mound, he swings at it, and the ball either tears out to
    // the wall (camera pans with it) or pops into the mitt on a
    // whiff. Points land at contact, while you can see why.
    let flightT = -1;
    if (this.cpuBall) {
      const b = state.cpuPip.ball;
      this.cpuBall.visible = !!b;
      if (this.cpuBallGlow) this.cpuBallGlow.visible = !!b;
      if (b) {
        const t = clamp(b.t, 0, 1);
        const dirSign = state.cpuPip.hand === "L" ? -1 : 1;
        if (b.kind === "pitch") {
          // Incoming: mound to plate, growing as it arrives.
          const e = t * t * (3 - 2 * t) * 0.35 + t * 0.65;
          this.cpuBall.position.set(0, 1.7 - e * 0.62, -16.6 + e * 16.25);
          this.cpuBall.scale.setScalar(0.85 + e * 0.75);
        } else if (b.kind === "homer" || b.kind === "hit") {
          flightT = t;
          const depth = b.kind === "homer" ? 40 : 22;
          const peak = b.kind === "homer" ? 11 : 5;
          this.cpuBall.position.set(
            dirSign * t * (b.kind === "homer" ? 5.5 : 3.2),
            1.08 + Math.sin(Math.min(1, t * 1.12) * Math.PI * 0.62) * peak
              - Math.max(0, t - 0.82) * 14,
            -0.35 - t * depth);
          this.cpuBall.scale.setScalar(1.6 - t * 0.75);
        } else if (b.kind === "whiff") {
          // Past the bat, into the mitt behind the plate.
          this.cpuBall.position.set(0, 1.08 - t * 0.18, -0.35 + t * 1.05);
          this.cpuBall.scale.setScalar(1.6 - t * 0.35);
        } else {
          this.cpuBall.position.set(0, 1.55, -16.9);
          this.cpuBall.scale.setScalar(1.1);
        }
        this.cpuBall.rotation.x -= dt * 16;
        if (this.cpuBallGlow) {
          this.cpuBallGlow.position.copy(this.cpuBall.position);
          this.cpuBallGlow.scale.setScalar(
            0.5 * this.cpuBall.scale.x
            * (b.kind === "homer" || b.kind === "hit" ? 1.5 : 1));
        }
      }
    }
    const hs = state.cpuPip.hand === "L" ? -1 : 1;
    this.cpuCamera.position.set(hs * 0.95, 1.68, 5.0);
    const look = V(-hs * 0.3, 0.82, -8);
    if (flightT >= 0 && this.cpuBall) {
      // Pan up and out with his drive so the landing reads, then
      // settle back to the plate for the next at-bat.
      const k = smoothstep(0.04, 0.4, flightT)
        * (1 - smoothstep(0.92, 1, flightT) * 0.55);
      look.lerp(V(
        this.cpuBall.position.x * 0.62,
        Math.max(1.1, this.cpuBall.position.y * 0.62),
        this.cpuBall.position.z * 0.72), k);
      this.cpuCamera.position.y += k * 0.85;
    }
    this.cpuCamera.lookAt(look);
    this.cpuCamera.aspect = 1.28;
    this.cpuCamera.updateProjectionMatrix();
    if (this.pipRenderer) {
      // Own canvas inside the rounded HTML frame — real rounded
      // corners, CSS fade, no square scissor rect on the stadium.
      this.pipRenderer.render(this.cpuScene, this.cpuCamera);
    } else {
      const pw = Math.min(132, this.w * 0.34);
      const ph = pw / 1.28;
      const px = this.w - pw - 12;
      const py = this.h - (this.h * 0.34 + ph);
      this.renderer.setScissorTest(true);
      this.renderer.setViewport(px, py, pw, ph);
      this.renderer.setScissor(px, py, pw, ph);
      this.renderer.render(this.cpuScene, this.cpuCamera);
      this.renderer.setScissorTest(false);
      this.renderer.setViewport(0, 0, this.w, this.h);
    }
  }

  /** Bat barrel artwork: the design's emblem near the tip and its
   *  name branded down the barrel on both faces, sponsor branding
   *  on the quarter face (batTexture in textures.ts). */
  private applyBatDesign(look: Look) {
    const tex = batTexture({
      pattern: look.batPattern, base: look.bat, accent: look.batAccent,
      designName: look.batDesign, sponsor: brandById(look.sponsor) ?? null,
    });
    this.batBarrelMat.map?.dispose();
    this.batBarrelMat.map = tex;
    this.batBarrelMat.color.set("#ffffff");
    this.batBarrelMat.needsUpdate = true;
  }

  /** One board's current brand ad, full-bleed. No bonus text — the
   *  boards are billboards; the payout shows on the hit card. */
  private drawBoardAd(board: BoardScreen, flashOn: boolean) {
    const canvas = board.canvas;
    const c = canvas.getContext("2d");
    if (!c) return;
    const brand = BRANDS[board.brandIndex % BRANDS.length] as Brand;
    if (flashOn) {
      c.fillStyle = "#f5b301";
      c.fillRect(0, 0, canvas.width, canvas.height);
      c.strokeStyle = "#0a1830";
      c.lineWidth = 16;
      c.strokeRect(18, 18, canvas.width - 36, canvas.height - 36);
      drawBrandMark(c, brand, canvas.width / 2, canvas.height / 2, 120);
      board.texture.needsUpdate = true;
      return;
    }
    c.fillStyle = "#0a1830";
    c.fillRect(0, 0, canvas.width, canvas.height);
    c.fillStyle = brand.bg;
    c.fillRect(26, 22, canvas.width - 52, canvas.height - 44);
    // Diagonal accent sweep behind the copy.
    c.save();
    c.globalAlpha = 0.22;
    c.fillStyle = brand.accent;
    c.beginPath();
    c.moveTo(canvas.width * 0.52, canvas.height);
    c.lineTo(canvas.width * 0.78, 0);
    c.lineTo(canvas.width, 0);
    c.lineTo(canvas.width, canvas.height);
    c.closePath();
    c.fill();
    c.restore();
    c.strokeStyle = "rgba(255,255,255,0.55)";
    c.lineWidth = 8;
    c.strokeRect(16, 16, canvas.width - 32, canvas.height - 32);
    drawBrandMark(c, brand, 190, canvas.height / 2, 118);
    c.fillStyle = brand.fg;
    c.textAlign = "left";
    c.textBaseline = "middle";
    const tx = 350;
    const avail = canvas.width - tx - 48;
    let size = 150;
    c.font = `900 ${size}px system-ui, sans-serif`;
    while (c.measureText(brand.name).width > avail && size > 40) {
      size -= 6;
      c.font = `900 ${size}px system-ui, sans-serif`;
    }
    c.fillText(brand.name, tx, canvas.height / 2 - 62);
    c.globalAlpha = 0.92;
    let tagSize = 64;
    c.font = `700 ${tagSize}px system-ui, sans-serif`;
    while (c.measureText(brand.tagline).width > avail && tagSize > 24) {
      tagSize -= 4;
      c.font = `700 ${tagSize}px system-ui, sans-serif`;
    }
    c.fillText(brand.tagline, tx, canvas.height / 2 + 78);
    c.globalAlpha = 1;
    board.texture.needsUpdate = true;
  }

  private updateCamera(state: SceneState, dt: number) {
    const t = state.time;
    let targetPos: THREE.Vector3;
    let targetLook: THREE.Vector3;
    let cut = false;
    const modeChanged = this.lastCamera !== state.camera;
    const portrait = this.camera.aspect < 0.85;
    const bs = state.batterHand === "L" ? 1 : -1; // batter side sign

    switch (state.camera) {
      case "captureBatterSide": {
        // True profile from the first-base side: stance, hands,
        // elbows, stride and follow-through judged in one plane.
        targetPos = V(-bs * 1.85, 1.22, 0.5);
        targetLook = V(bs * 1.02, 0.92, 0.05);
        cut = modeChanged;
        break;
      }
      case "captureBatterBack": {
        // Over-the-shoulder hero framing, pulled back to full body.
        targetPos = V(-bs * 0.3, 1.58, 3.65);
        targetLook = V(bs * 0.55, 0.78, -6);
        cut = modeChanged;
        break;
      }
      case "capturePitcherSide": {
        const mound = vis(0, 0, FIELD.moundZ - 1.3);
        targetPos = V(3.3, 1.66, mound.z + 0.6);
        targetLook = V(0, 1.28, mound.z);
        cut = modeChanged;
        break;
      }
      case "capturePitcherFront": {
        const mound = vis(0, 0, FIELD.moundZ - 1.3);
        targetPos = V(0.95, 1.8, mound.z + 3.9);
        targetLook = V(0, 1.3, mound.z);
        cut = modeChanged;
        break;
      }
      case "captureBatterFront": {
        targetPos = V(bs * 0.55, 1.35, 3.1);
        targetLook = V(bs * 0.95, 0.95, 0);
        cut = modeChanged;
        break;
      }
      case "captureScale": {
        // Model lineup at z=-7: batter, pitcher, fans, balls, bat,
        // glove + metre ruler, all at true relative scale.
        targetPos = V(0.2, 1.15, 2.4);
        targetLook = V(0.2, 1.0, -5.2);
        cut = modeChanged;
        break;
      }
      case "captureCrowd": {
        // Inside the outfield stands: people scale + wave/cheer read.
        const c = vis(-14, 0, 52);
        targetPos = V(c.x + 7, 10.5, c.z + 13);
        targetLook = V(c.x, 8.2, c.z);
        cut = modeChanged;
        break;
      }
      case "grip": {
        // Playtest close-up: parked off the front shoulder, looking
        // straight at both hands stacked on the handle so finger
        // wrap / thumb opposition / wrist neutrality can be judged.
        const g = this.gripWorld.clone().addScaledVector(this.gripDir, 0.17);
        targetPos = g.clone().add(V(-bs * 0.55, 0.16, 0.85));
        // Look BELOW the hands so they ride in the top half of the
        // frame, clear of the shop panel covering the bottom.
        targetLook = g.clone().add(V(0, -0.36, 0));
        cut = modeChanged;
        break;
      }
      case "menu": {
        // Hero batter upper-left, fully clear of the menu panel below:
        // camera right + pitched down lifts him into the top half.
        const drift = Math.sin(t * 0.12) * 0.2;
        // Landscape: hero left, menu panel right — camera shifts so
        // the slugger clears the panel instead of hiding behind it.
        targetPos = V(-bs * (portrait ? 0.55 : 0.95) + drift, portrait ? 1.66 : 1.6, portrait ? 4.7 : 5.2);
        targetLook = V(bs * (portrait ? 0.55 : 0.85), portrait ? -0.15 : -0.05, -12);
        break;
      }
      case "customize": {
        // Full slugger, head to cleats, in the TOP of the frame —
        // clear of the shop panel pinned below. Pulled back and
        // looking down past him so feet + bat tip fit above the
        // panel at phone aspect (the old framing buried his legs
        // behind the panel). Orbit + zoom + pan are the player's.
        const zoom = clamp(state.customizeZoom, 0.5, 3);
        // Azimuth is unrestricted — drag all the way around (360°)
        // to see the name/number on his back. Polar tilt is clamped
        // so you can't go under the floor or directly overhead.
        const ang = state.customizeOrbit;
        const polar = clamp(state.customizePolar, -0.5, 0.9);
        const cx = bs * 0.92;
        const dist = (portrait ? 4.7 : 4.2) / zoom;
        const ox = (-bs * 0.24) * dist;
        const oz = Math.sqrt(Math.max(0.5, dist * dist - ox * ox));
        const panX = clamp(state.customizePanX, -1.2, 1.2);
        const panY = clamp(state.customizePanY, -1.1, 1.1);
        // Zoom-aware pitch: full-body framing looks down past him so
        // head-to-cleats fits above the shop panel; zooming in (Face
        // preset) levels the camera at head height instead of
        // staring down at the crown.
        const zoomK = clamp((zoom - 1) / 1.6, 0, 1);
        // Portrait: the shop panel owns the bottom half, so the
        // zoomed framing must lift the head clear of it — the old
        // increments parked the eyes at the panel edge with the
        // jaw hidden behind it in the Face preset.
        const lookY = (portrait ? -0.42 + zoomK * 1.62 : 0.5 + zoomK * 1.85) + panY;
        const camY = 1.45 + zoomK * (portrait ? 0.38 : 0.55) + panY + Math.sin(polar) * dist * 0.72;
        const horiz = Math.cos(polar);
        // Landscape: controls own the right half, so frame the
        // slugger in the left half by looking right of him.
        const frameShift = portrait ? 0 : 0.85 / zoom;
        targetPos = V(
          cx + frameShift + (ox * Math.cos(ang) + oz * Math.sin(ang)) * horiz + panX,
          camY,
          (-ox * Math.sin(ang) + oz * Math.cos(ang)) * horiz,
        );
        targetLook = V(cx + frameShift + panX, lookY, 0);
        cut = modeChanged;
        break;
      }
      case "flight": {
        // Tight-margin ball cam ONLY (App arms it when the wall /
        // board / pole / floodlight is genuinely in doubt): a close
        // chase camera riding behind-side of the ball as it closes
        // in, lens punched in, so the gap between ball and wall
        // fills the frame and the anticipation builds. The wall,
        // boards and crowd stay behind the ball in frame — never
        // the old sky-void follow.
        const b = state.flightBall ?? { x: 0, y: 4, z: 40 };
        const ballV = vis(b.x, Math.max(1.1, b.y), b.z);
        const side = b.x >= 0 ? 1 : -1;
        // Offset shrinks as the ball nears the target: wide enough
        // to read the arc early, tight on the ball at the moment.
        const close = clamp((Math.hypot(b.x, b.z) - 55) / 55, 0, 1);
        targetPos = ballV.clone().add(V(
          side * (7.5 - close * 2.6),
          2.6 - close * 0.9,
          10.5 - close * 3.2,
        ));
        // Look just past the ball toward its target so both the
        // ball and the wall/board edge it is judging against are
        // in frame together.
        targetLook = ballV.clone().add(V(-side * 0.8, -0.5, -3.2));
        this.flightZoom = 0.3 + close * 0.38;
        break;
      }
      case "replay": {
        // Critical-shot director: the active package (critical.ts)
        // picks the framing for each shot, so consecutive replays cut
        // differently — orbit, dugout, centre-field reverse, crane,
        // pole cam, crowd cut — with per-shot speed ramps in App.
        const b = state.flightBall;
        const ballV = b ? vis(b.x, Math.max(0.9, b.y), b.z) : null;
        const side = b && b.x > 2 ? 1 : -1;
        cut = modeChanged || state.replayShot !== this.lastReplayShot;
        const boards = bonusBoards(state.stadium);
        const board = (boards[state.boardFlashIndex >= 0 ? state.boardFlashIndex : 0] ??
          boards[0]) as { x: number; y: number; z: number };
        const boardV = vis(board.x, board.y, board.z);
        switch (state.replayCam) {
          case "whipSide":
            // Elevated behind-plate pan travelling with the ball —
            // wall and crowd always behind it, never sky void.
            targetPos = V(
              side * 7 + (ballV ? ballV.x * 0.22 : 0),
              9.5 + (ballV ? Math.min(4, ballV.y * 0.12) : 0),
              8.2 + (ballV ? ballV.z * 0.16 : 0),
            );
            targetLook = ballV
              ? ballV.clone().add(V(0, -1.4, 0))
              : V(0, 6, -40);
            break;
          case "lowHero": {
            // Ground-level hero, tight: camera at the dirt beside
            // the box rising past the batter through contact, bat
            // and ball huge against the grandstand.
            const rise = clamp(state.replayShotT / Math.max(0.01, state.replayShotDur), 0, 1);
            targetPos = V(bs * (3.6 - rise * 1.1), 0.42 + rise * 1.15, -3.1 + rise * 1.3);
            targetLook = ballV && state.replayShotT > state.replayShotDur * 0.68
              ? ballV.clone()
              : V(bs * 0.5, 1.05, -0.15);
            break;
          }
          case "jib": {
            // Jib arm: starts low behind the catcher, rises and
            // swings around the batter's front through the freeze.
            const sweep = clamp(state.replayShotT / Math.max(0.01, state.replayShotDur), 0, 1);
            const ang = (0.55 - sweep * 1.5) * -bs;
            const radius = 3.1 - sweep * 0.7;
            targetPos = V(
              bs * 0.7 + Math.sin(ang) * radius,
              0.65 + sweep * 1.9,
              Math.cos(ang) * radius,
            );
            targetLook = ballV && state.replayShotT > state.replayShotDur * 0.68
              ? ballV.clone()
              : V(bs * 0.55, 1.0, -0.1);
            break;
          }
          case "boardFinale": {
            // Behind/above the board as it clears or smacks it.
            const drift = Math.sin(state.replayT * 0.9) * 3;
            // Field side of the board, offset wide: the old spot sat
            // BEHIND the board, so the frame itself blocked the ball.
            targetPos = V(boardV.x + side * 17 + drift, Math.max(12, boardV.y + 3), boardV.z + 20);
            targetLook = ballV ?? boardV.clone();
            break;
          }
          case "crowdCut": {
            // Inside the stands on the spray side: crowd in the
            // foreground, ball arriving over their heads.
            const spraySide = b && b.x !== 0 ? Math.sign(b.x) : side;
            const drift = Math.sin(state.replayT * 0.7) * 2;
            // Field side of the stands: the old spot sat inside the
            // grandstand volume, so tiers/roof filled the frame.
            targetPos = V(
              spraySide * 34 + drift + (ballV ? ballV.x * 0.12 : 0),
              13.5,
              -58 + (ballV ? ballV.z * 0.12 : 0),
            );
            targetLook = ballV ?? V(0, 8, -60);
            break;
          }
          case "dugout": {
            // Dugout rail, close: batter in tight profile at
            // contact, slow push along the line, then the look
            // chases the ball out.
            const push = clamp(state.replayShotT / Math.max(0.01, state.replayShotDur), 0, 1);
            targetPos = V(-bs * (5.6 - push * 1.2), 1.65, -2.4 + push * 0.8);
            targetLook = ballV && state.replayShotT > state.replayShotDur * 0.68
              ? ballV.clone()
              : V(bs * 0.6, 0.98, -0.3);
            break;
          }
          case "centreField": {
            // Reverse angle from just in front of the mound, tight
            // on the batter: swing coming at camera, ball launched
            // back overhead. Slow push-in through the freeze.
            const push = clamp(state.replayShotT / Math.max(0.01, state.replayShotDur), 0, 1);
            targetPos = V(2.7 - push * 0.7, 2.75 - push * 0.45, -13.6 + push * 2.4);
            targetLook = ballV && state.replayShotT > state.replayShotDur * 0.72
              ? ballV.clone()
              : V(bs * 0.55, 0.98, 0);
            break;
          }
          case "crane": {
            // High crane swoop: starts above the plate looking down
            // the arc, descending as the ball carries.
            const sweep = clamp(state.replayShotT / Math.max(0.01, state.replayShotDur), 0, 1);
            targetPos = V(
              side * (8 + sweep * 16),
              17 - sweep * 7,
              7 - sweep * 42,
            );
            targetLook = ballV ?? V(bs * 0.6, 1.1, -2);
            break;
          }
          case "overShoulder": {
            // Tight over-the-shoulder from behind the plate — the
            // player's own view, punched right in on hands, bat
            // and ball, then the ball tears away.
            const push = clamp(state.replayShotT / Math.max(0.01, state.replayShotDur), 0, 1);
            targetPos = V(bs * (0.95 - push * 0.2), 1.92 - push * 0.18, 2.35 - push * 0.45);
            targetLook = ballV && state.replayShotT > state.replayShotDur * 0.55
              ? ballV.clone()
              : V(bs * 0.25, 1.02, -1.6);
            break;
          }
          case "poleCam": {
            // Parked by the foul pole on the spray side, looking
            // back along the wall as the ball passes.
            const poleSide = (b && b.x < 0 ? -1 : 1) as -1 | 1;
            const pole = foulPolePos(state.stadium, poleSide);
            const poleV = vis(pole.x, 7, pole.z);
            targetPos = V(poleV.x - poleSide * 6, 6.5, poleV.z + 9);
            targetLook = ballV ?? V(0, 9, -55);
            break;
          }
          default: {
            // Orbit dolly, close: camera sweeps around the batter
            // through the slow-mo swing, pushing in tight as the
            // barrel arrives; after the freeze the look follows
            // the ball away.
            const sweep = clamp(state.replayShotT / Math.max(0.01, state.replayShotDur), 0, 1);
            const ang = (0.8 - sweep * 1.35) * -bs;
            const radius = 2.7 - sweep * 0.85;
            targetPos = V(
              bs * 0.8 + Math.sin(ang) * radius,
              1.18 + sweep * 0.42,
              Math.cos(ang) * radius,
            );
            targetLook = ballV && state.replayShotT > state.replayShotDur * 0.68
              ? ballV.clone()
              : V(bs * 0.55, 0.95, -0.1);
            break;
          }
        }
        break;
      }
      default: {
        // Batting: hero batter left foreground, pitcher + reticle readable,
        // subtle push-in as the pitch arrives, aim parallax.
        const push = state.pitchT > 0 ? state.pitchT * 0.3 : 0;
        // Over-the-shoulder hero framing (render): camera close
        // behind-right of the batter so he looms left-foreground,
        // plate bottom-centre, pitcher + reticle centre-frame, sky
        // and grandstand filling the top.
        targetPos = V(
          -bs * (portrait ? 0.45 : 0.6) + state.aimX * 0.1,
          (portrait ? 1.5 : 1.58) + (state.aimY - 0.5) * 0.1,
          (portrait ? 4.5 : 4.35) - push,
        );
        targetLook = V(bs * (portrait ? 0.2 : 0.3) + state.aimX * 0.2, portrait ? 0.72 : 0.6, -15);
        if (state.followBall && state.flightBall) {
          // Ordinary hit: the batting camera turns with the ball
          // and settles on the landing spot, so the result is seen
          // without a replay. Pan amount follows ball travel; the
          // look leads the ball slightly and drops to the turf /
          // seats as it comes down. Smoothing below does the ease.
          const b = state.flightBall;
          const ballV = vis(b.x, Math.max(0.7, b.y), b.z);
          const k = smoothstep(2, 46, Math.hypot(b.x, b.z));
          const landV = state.landingSpot
            ? vis(state.landingSpot.x, Math.max(0.7, state.landingSpot.y), state.landingSpot.z)
            : ballV;
          targetPos = V(
            clamp(ballV.x * 0.2, -8, 8) * k - bs * 0.45 * (1 - k),
            1.5 + k * (2.6 + clamp(b.y, 0, 30) * 0.1),
            4.5 + k * 3.2,
          );
          // Landing settle blends in over ~0.35 s instead of
          // snapping the look target at touchdown (a visible jerk
          // right where the eye is resting).
          this.landBlend += ((state.landingSpot ? 1 : 0) - this.landBlend) *
            Math.min(1, dt * 4.5);
          targetLook = targetLook.lerp(
            landV.clone().add(V(0, -0.8 * k, 0)),
            Math.max(k, this.landBlend * 0.92));
        }
        if (!state.followBall) this.landBlend = 0;
        cut = modeChanged && this.lastCamera !== "flight" && this.lastCamera !== "replay";
      }
    }
    this.lastCamera = state.camera;
    this.lastReplayShot = state.camera === "replay" ? state.replayShot : -1;

    // Collision guard: never below the turf, never beyond the
    // backstop net (z>8.6 three.js = behind the net), never out
    // in the grandstand shell.
    targetPos.y = Math.max(0.55, targetPos.y);
    targetPos.z = Math.min(8.6, targetPos.z);
    const horiz = Math.hypot(targetPos.x, targetPos.z);
    if (horiz > 112) {
      targetPos.x *= 112 / horiz;
      targetPos.z *= 112 / horiz;
    }
    if (cut && !this.reducedMotion && (state.camera === "replay" || state.camera === "flight")
        && this.camPos.distanceTo(targetPos) > 0.5) {
      // Director cut as a fast 0.22 s whip-blend instead of a hard
      // teleport: reads as a broadcast cut, never a jarring snap
      // mid-swing. Other mode changes still cut instantly.
      this.camBlend = { fromPos: this.camPos.clone(), fromLook: this.camLook.clone(), t: 0 };
    } else if (cut) {
      this.camBlend = null;
    }
    if (this.camBlend) {
      this.camBlend.t += dt / 0.22;
      const bt = smootherstep(clamp(this.camBlend.t, 0, 1));
      this.camPos.lerpVectors(this.camBlend.fromPos, targetPos, bt);
      this.camLook.lerpVectors(this.camBlend.fromLook, targetLook, bt);
      this.camVel.set(0, 0, 0);
      this.lookVel.set(0, 0, 0);
      if (this.camBlend.t >= 1) this.camBlend = null;
    } else if (cut || this.reducedMotion || dt <= 0) {
      this.camPos.copy(targetPos);
      this.camLook.copy(targetLook);
      this.camVel.set(0, 0, 0);
      this.lookVel.set(0, 0, 0);
    } else {
      // Critically damped springs for position and look (exact
      // integration, frame-rate independent): velocity is
      // continuous through target changes — pitch push-in, the
      // post-hit pan, landing settle, replay handback — where the
      // old exponential lerp changed speed abruptly at every
      // retarget and read as jank. The margin chase runs stiffer
      // so it keeps up with the ball.
      const omega = state.camera === "flight" ? 15
        : state.camera === "replay" ? 11
        : state.camera === "menu" || state.camera === "customize" ? 9
        : 7.5;
      const spring = (
        pos: THREE.Vector3, vel: THREE.Vector3,
        target: THREE.Vector3, w: number,
      ) => {
        const d = Math.min(dt, 0.05);
        const f = 1 + 2 * d * w;
        const oo = w * w;
        const hoo = d * oo;
        const hhoo = d * hoo;
        const detInv = 1 / (f + hhoo);
        for (const ax of ["x", "y", "z"] as const) {
          const cur = pos[ax];
          const tgt = target[ax];
          const v = vel[ax];
          pos[ax] = (f * cur + d * v + hhoo * tgt) * detInv;
          vel[ax] = (v + hoo * (tgt - cur)) * detInv;
        }
      };
      spring(this.camPos, this.camVel, targetPos, omega);
      spring(this.camLook, this.lookVel, targetLook, omega * 1.35);
    }

    // Lens: base FOV by aspect; the margin chase cam zooms in hard
    // (set in the flight case), replay close-ups punch in ~25%,
    // both easing back out on exit.
    const baseFov = this.camera.aspect < 0.75 ? 67
      : this.camera.aspect < 1.1 ? 56
      : this.camera.aspect < 1.8 ? 50 : 46;
    if (state.camera === "replay") {
      this.flightZoom += (0.26 - this.flightZoom) * Math.min(1, dt * 4);
    } else if (state.camera !== "flight") {
      this.flightZoom = Math.max(0, this.flightZoom - dt * 2.2);
    }
    const wantFov = baseFov * (1 - 0.4 * this.flightZoom);
    if (Math.abs(this.camera.fov - wantFov) > 0.05) {
      this.camera.fov += (wantFov - this.camera.fov) * Math.min(1, dt * 5);
      this.camera.updateProjectionMatrix();
    }
    this.camera.position.copy(this.camPos);
    if (state.shake > 0 && !this.reducedMotion) {
      // Smooth sinusoidal shake, not per-frame random: random
      // offsets at 60 Hz read as jitter, not impact.
      const amp = state.shake * 0.008;
      this.camera.position.x += Math.sin(t * 61) * amp + Math.sin(t * 37 + 1.3) * amp * 0.6;
      this.camera.position.y += Math.cos(t * 53 + 0.7) * amp + Math.sin(t * 43) * amp * 0.6;
    }
    this.camera.lookAt(this.camLook);
  }
}
