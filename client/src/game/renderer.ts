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
// barrel sweeps through the aim oval at contact.

import * as THREE from "three";
import { FIELD } from "./tuning";
import { zoneToMetres } from "./physics";
import {
  DEFAULT_STADIUM, FOUL_POLE_HEIGHT_M, GRANDSTAND, MARKER_ANGLES, ROOF_Y_M,
  bonusBoards, floodlights, foulPolePos, grandstandFrontR, grandstandTopR,
  markerFeet, wallRadiusAt, type StadiumConfig,
} from "./stadiums";
import { BRANDS, brandById, drawBrandMark, type Brand } from "./brands";
import type { Delivery } from "./pitchers";
import type { ReplayCam } from "./critical";

export interface Look {
  skin: string; hairStyle: string; hairColor: string; face: string;
  jersey: string; jerseyAccent: string; jerseyPattern: string;
  pants: string; pantsAccent: string; pantsPattern: string;
  cleats: string; cleatsAccent: string; cleatsPattern: string;
  glasses: string; eyePatch: string;
  helmet: string; helmetAccent: string; helmetPattern: string;
  bat: string; batAccent: string; batPattern: string;
  gloves: string; glovesAccent: string; glovesPattern: string;
  wristbands: string; wristbandsAccent: string; wristbandsPattern: string;
  sleeves: string; sleevesAccent: string; sleevesPattern: string;
  tape: string; tapeAccent: string; tapePattern: string;
  jerseyNumber: string; nameplate: string;
  facialHair: string;
  /** Item ids that pick distinct geometry, not just colour. */
  helmetStyle: string; batShape: string;
  /** Body-type render scale (width, height multipliers). */
  bodyW: number; bodyH: number;
  /** Fictional sponsor brand id, or "" for none. */
  sponsor: string;
}

export interface Particle {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  life: number; maxLife: number; color: string; size: number; gravity: number;
}

/** Cute chibi proportions (locked UI-render direction), rebuilt
 *  after the ×2.08-head / crushed-torso version read as Humpty
 *  Dumpty — one egg from helmet to hips with long straight legs.
 *  The fix is separation, not just scale: head ~1/3 of height
 *  (×1.68, slightly wider than tall), a real neck gap, a torso
 *  long enough to read as a jersey (belt + collar break it from
 *  the pants), short legs, stubby arms, chunky shoes and a
 *  chunkier bat. Three cooperating pieces: (1) skeleton segment
 *  lengths remapped in adopt(); (2) Head bone scale (hats, hair,
 *  glasses ride it, so every customization item follows);
 *  (3) pose targets compressed into chibi space in pose()
 *  (chibiPose) so pelvis/chest/grip/feet match the skeleton
 *  while grip wrap, gaze and swing timing carry over unchanged.
 *  Customization bodyW/bodyH multiply on top. */
export const CHIBI_W = 1.02;
export const CHIBI_H = 0.96;
export const CHIBI_HEAD = 1.92;
/** Character base scales (pitcher reads bigger at mound distance). */
const BATTER_BASE = 1.22;
const PITCHER_BASE = 1.48;
/** Sole plane for the batter: the home dirt circle sits at y=0.032,
 *  so soles rest at 0.03 — on the dirt, not sunk into it. The
 *  editor podium top is y=0.14 and the mound top y=0.33. */
const GROUND_Y = 0.03;
const PODIUM_Y = 0.14;
const MOUND_Y = 0.338;
/** Pose-space compression into chibi proportions (see chibiPose). */
const POSE_XZ_BATTER = 0.82;
const POSE_XZ_PITCHER = 0.68;
const POSE_Y_BODY_BATTER = 0.58;
const POSE_Y_BODY_PITCHER = 0.56;
const POSE_Y_HAND = 0.76;
const POSE_Y_FOOT = 0.62;

export type CameraMode = "menu" | "batting" | "flight" | "replay" | "customize" | "grip";

export interface SceneState {
  look: Look;
  camera: CameraMode;
  time: number;
  aimX: number; aimY: number; showReticle: boolean;
  /** Ball in zone units + z metres (logic space), or null. */
  pitchBall: { x: number; y: number; z: number } | null;
  pitchType: string | null;
  /** 0..1 progress of the pitch toward the plate (camera anticipation). */
  pitchT: number;
  /** Where the pitch will cross the plate, zone units (oval lock colour). */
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
  /** Flight camera tracks this ball (edge-of-HR / big moments only);
   *  ordinary hits stay on the batting camera and resolve fast. */
  trackBall: boolean;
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
function vis(x: number, y: number, z: number): THREE.Vector3 {
  const r = Math.hypot(x, z);
  // Arcade scale cheat, stronger than before: home plate stays true, the
  // mound pulls in so the pitcher reads, and the shell compresses so the
  // boards/crowd fill the frame like the original instead of shrinking
  // into a distant diorama.
  const scale = r <= 7 ? 1 : (7 + (r - 7) * 0.74) / r;
  // Height is NOT compressed: the old y-squash that grew with radius
  // bent the presented arc (ball visibly kinked as it travelled).
  return new THREE.Vector3(x * scale, y, -z * scale);
}

/** Horizontal scale `vis` applies at a logic radius. Fixed-size
 *  structures out there (boards, floodlight heads) must be built at
 *  physics size × this scale, or they render wider than the physics
 *  footprint and the ball visibly clips through their edges. */
function visScale(r: number): number {
  return r <= 7 ? 1 : (7 + (r - 7) * 0.74) / r;
}

function std(color: string, roughness = 0.75, metalness = 0): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness });
}

function canvasTexture(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (ctx) draw(ctx);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}


/* Human face, painted into the model's Face_H UV space (front of the
 * head is u=0.5; ~2150 px per metre both axes, eyes at v≈0.49).
 * The old approach pasted oversized 3D cartoon eyes/mouth over the
 * model's own painted face — double features, 5 cm eyeballs, a red
 * open mouth: "not how humans look". One painted face per expression
 * item instead, with human proportions (3 cm almond eyes, 6.4 cm
 * interpupillary distance, brows/nose/lips at anatomical heights)
 * and subtle expression differences. Ears are small 3D geometry. */
interface FaceExpr {
  eye: "open" | "wink" | "closed" | "narrow" | "wide";
  brow: "up" | "flat" | "angry" | "soft";
  mouth: "grin" | "flat" | "smirk" | "grit" | "shout" | "tongue" | "calm" | "o";
  cheeks?: boolean; stubble?: boolean; star?: boolean;
}
const FACE_EXPRS: Record<string, FaceExpr> = {
  "face-grin": { eye: "open", brow: "up", mouth: "grin", cheeks: true },
  "face-focus": { eye: "narrow", brow: "angry", mouth: "flat" },
  "face-wink": { eye: "wink", brow: "up", mouth: "smirk", cheeks: true },
  "face-beard": { eye: "open", brow: "flat", mouth: "calm", stubble: true },
  "face-smirk": { eye: "narrow", brow: "up", mouth: "smirk" },
  "face-grit": { eye: "narrow", brow: "angry", mouth: "grit" },
  "face-calm": { eye: "open", brow: "soft", mouth: "calm" },
  "face-shout": { eye: "wide", brow: "up", mouth: "shout" },
  "face-cheeky": { eye: "wink", brow: "up", mouth: "tongue", cheeks: true },
  "face-sleepy": { eye: "closed", brow: "soft", mouth: "o" },
  "face-determined": { eye: "narrow", brow: "angry", mouth: "grit" },
  "face-starstruck": { eye: "wide", brow: "up", mouth: "grin", cheeks: true, star: true },
};

function shadeHex(hex: string, f: number): string {
  const n = parseInt(hex.replace("#", ""), 16);
  const r = Math.min(255, Math.round(((n >> 16) & 255) * f));
  const g = Math.min(255, Math.round(((n >> 8) & 255) * f));
  const b = Math.min(255, Math.round((n & 255) * f));
  return `rgb(${r},${g},${b})`;
}
function mixHex(a: string, b: string, t: number): string {
  const pa = parseInt(a.replace("#", ""), 16);
  const pb = parseInt(b.replace("#", ""), 16);
  const ch = (sh: number) => Math.round(((pa >> sh) & 255) * (1 - t) + ((pb >> sh) & 255) * t);
  return `rgb(${ch(16)},${ch(8)},${ch(0)})`;
}

function faceTexture(faceId: string, skin: string, hairColor: string): THREE.CanvasTexture {
  const o = FACE_EXPRS[faceId] ?? FACE_EXPRS["face-calm"] as FaceExpr;
  const tex = canvasTexture(1024, 512, (c) => {
    const cx = 512;
    // Chibi face: eyes big and low, mouth small, blush strong —
    // matches the whimsical renders, not human proportions.
    const eyeY = 260;
    const eyeDX = 78;
    const mouthY = 400;
    const lip = mixHex(skin, "#9c4638", 0.62);
    const lipDark = mixHex(skin, "#6e2f26", 0.72);
    const shadow = shadeHex(skin, 0.78);
    // Skin base with gentle form shading: darker jaw/neck and sides,
    // a soft highlight down the centre of the face.
    c.fillStyle = skin;
    c.fillRect(0, 0, 1024, 512);
    const grad = c.createLinearGradient(0, 300, 0, 512);
    grad.addColorStop(0, "rgba(0,0,0,0)");
    grad.addColorStop(1, "rgba(60,30,15,0.20)");
    c.fillStyle = grad;
    c.fillRect(0, 300, 1024, 212);
    for (const side of [-1, 1]) {
      const sideGrad = c.createLinearGradient(cx + side * 120, 0, cx + side * 300, 0);
      sideGrad.addColorStop(0, "rgba(0,0,0,0)");
      sideGrad.addColorStop(1, "rgba(60,30,15,0.16)");
      c.fillStyle = sideGrad;
      c.fillRect(side < 0 ? cx - 300 : cx + 120, 0, 180, 512);
    }
    const glow = c.createRadialGradient(cx, 270, 30, cx, 270, 230);
    glow.addColorStop(0, "rgba(255,240,220,0.13)");
    glow.addColorStop(1, "rgba(255,240,220,0)");
    c.fillStyle = glow;
    c.fillRect(cx - 240, 30, 480, 480);
    if (o.stubble) {
      // Jaw stubble shading for the Beard face item.
      c.fillStyle = "rgba(35,24,16,0.30)";
      c.beginPath();
      c.ellipse(cx, 425, 118, 78, 0, 0.15 * Math.PI, 0.85 * Math.PI);
      c.ellipse(cx, 398, 92, 52, 0, 0.85 * Math.PI, 0.15 * Math.PI, true);
      c.fill();
    }
    // Chibi blush on every face (stronger on cheeky/starstruck).
    {
      for (const side of [-1, 1]) {
        const cheek = c.createRadialGradient(cx + side * 130, 350, 4, cx + side * 130, 350, 64);
        cheek.addColorStop(0, o.cheeks ? "rgba(232,105,85,0.5)" : "rgba(232,120,95,0.32)");
        cheek.addColorStop(1, "rgba(232,120,95,0)");
        c.fillStyle = cheek;
        c.fillRect(cx + side * 130 - 68, 282, 136, 136);
      }
    }
    // Nose: bridge highlight, side shadows, tip + nostrils + alar
    // creases. Painted shading over the model's nose geometry.
    c.strokeStyle = "rgba(255,244,226,0.35)";
    c.lineWidth = 9;
    c.lineCap = "round";
    c.beginPath(); c.moveTo(cx, 296); c.lineTo(cx, 324); c.stroke();
    c.strokeStyle = "rgba(80,45,25,0.20)";
    c.lineWidth = 7;
    for (const side of [-1, 1]) {
      c.beginPath(); c.moveTo(cx + side * 13, 296); c.quadraticCurveTo(cx + side * 16, 318, cx + side * 20, 334); c.stroke();
    }
    c.fillStyle = "rgba(80,45,25,0.16)";
    c.beginPath(); c.ellipse(cx, 344, 26, 9, 0, 0, Math.PI * 2); c.fill();
    c.fillStyle = "rgba(45,24,16,0.72)";
    for (const side of [-1, 1]) {
      c.beginPath(); c.ellipse(cx + side * 11, 341, 5, 3.4, side * 0.35, 0, Math.PI * 2); c.fill();
    }
    c.strokeStyle = "rgba(80,45,25,0.28)";
    c.lineWidth = 4;
    for (const side of [-1, 1]) {
      c.beginPath(); c.arc(cx + side * 24, 334, 12, side < 0 ? 0.4 : Math.PI - 1.5, side < 0 ? 1.7 : Math.PI - 0.4); c.stroke();
    }
    // Philtrum + chin shadow.
    c.strokeStyle = "rgba(80,45,25,0.16)";
    c.lineWidth = 4;
    for (const side of [-1, 1]) {
      c.beginPath(); c.moveTo(cx + side * 8, 354); c.lineTo(cx + side * 9, 374); c.stroke();
    }
    c.fillStyle = "rgba(80,45,25,0.13)";
    c.beginPath(); c.ellipse(cx, 446, 30, 9, 0, 0, Math.PI * 2); c.fill();

    // Eyes: almond whites, iris/pupil/highlight, lash + lid crease.
    for (const side of [-1, 1]) {
      const ex = cx + side * eyeDX;
      const closed = o.eye === "closed" || (o.eye === "wink" && side === 1);
      // Socket shading above the eye.
      c.fillStyle = "rgba(80,45,25,0.10)";
      c.beginPath(); c.ellipse(ex, eyeY - 22, 56, 20, 0, Math.PI, Math.PI * 2); c.fill();
      if (closed) {
        c.strokeStyle = "rgba(40,26,18,0.9)";
        c.lineWidth = 5;
        c.beginPath();
        c.moveTo(ex - 42, eyeY - 2);
        c.quadraticCurveTo(ex, eyeY + 14, ex + 42, eyeY - 2);
        c.stroke();
      } else {
        const h = o.eye === "narrow" ? 15 : o.eye === "wide" ? 31 : 25;
        const w = 55;
        c.beginPath();
        c.moveTo(ex - w, eyeY);
        c.quadraticCurveTo(ex - w * 0.35, eyeY - h * 1.55, ex + w * 0.25, eyeY - h * 1.35);
        c.quadraticCurveTo(ex + w * 0.8, eyeY - h * 0.8, ex + w, eyeY);
        c.quadraticCurveTo(ex + w * 0.4, eyeY + h * 0.95, ex - w * 0.3, eyeY + h * 0.85);
        c.quadraticCurveTo(ex - w * 0.85, eyeY + h * 0.45, ex - w, eyeY);
        c.closePath();
        c.fillStyle = "#f7f3ec";
        c.fill();
        c.save();
        c.clip();
        c.fillStyle = "#3a2617";
        c.beginPath(); c.arc(ex, eyeY - 1, 26, 0, Math.PI * 2); c.fill();
        c.fillStyle = "#120d0a";
        c.beginPath(); c.arc(ex, eyeY - 1, 12.5, 0, Math.PI * 2); c.fill();
        c.fillStyle = "rgba(255,255,255,0.98)";
        c.beginPath(); c.arc(ex + 9, eyeY - 12, 7, 0, Math.PI * 2); c.fill();
        c.fillStyle = "rgba(255,255,255,0.75)";
        c.beginPath(); c.arc(ex - 9, eyeY + 9, 4, 0, Math.PI * 2); c.fill();
        if (o.star) {
          c.fillStyle = "#f5b301";
          c.beginPath();
          for (let k = 0; k < 10; k++) {
            const r = k % 2 === 0 ? 8 : 3.6;
            const a = (k / 10) * Math.PI * 2 - Math.PI / 2;
            const px = ex - 7 + Math.cos(a) * r;
            const py = eyeY + 5 + Math.sin(a) * r;
            if (k === 0) c.moveTo(px, py); else c.lineTo(px, py);
          }
          c.closePath(); c.fill();
        }
        // Upper-lid shadow so the eye sits in its socket.
        c.fillStyle = "rgba(90,55,35,0.18)";
        c.fillRect(ex - w, eyeY - h * 1.7, w * 2, h * 0.75);
        c.restore();
        // Lash line + lower lid + crease.
        c.strokeStyle = "rgba(35,22,15,0.92)";
        c.lineWidth = 8.5;
        c.beginPath();
        c.moveTo(ex - w, eyeY);
        c.quadraticCurveTo(ex - w * 0.35, eyeY - h * 1.55, ex + w * 0.25, eyeY - h * 1.35);
        c.quadraticCurveTo(ex + w * 0.8, eyeY - h * 0.8, ex + w, eyeY);
        c.stroke();
        c.strokeStyle = "rgba(90,55,35,0.45)";
        c.lineWidth = 3;
        c.beginPath();
        c.moveTo(ex - w * 0.8, eyeY + h * 0.55);
        c.quadraticCurveTo(ex, eyeY + h * 1.05, ex + w * 0.85, eyeY + h * 0.4);
        c.stroke();
        c.strokeStyle = "rgba(90,55,35,0.30)";
        c.beginPath();
        c.moveTo(ex - w * 0.85, eyeY - h * 1.9);
        c.quadraticCurveTo(ex, eyeY - h * 2.5, ex + w * 0.9, eyeY - h * 1.8);
        c.stroke();
      }
      // Brow: tapered, following the brow bone; angle per expression.
      const browY = eyeY - (o.brow === "up" ? 66 : o.brow === "angry" ? 54 : 60);
      const tilt = o.brow === "angry" ? side * 13 : o.brow === "soft" ? side * -5 : side * 2;
      c.fillStyle = mixHex(hairColor.startsWith("#") ? hairColor : "#1c1c22", skin, 0.12);
      c.beginPath();
      c.moveTo(ex - side * 46, browY + tilt);
      c.quadraticCurveTo(ex - side * 8, browY - 11 + tilt * 0.4, ex + side * 50, browY + 3 - tilt * 0.3);
      c.quadraticCurveTo(ex + side * 12, browY + 10, ex - side * 42, browY + 11 + tilt);
      c.closePath();
      c.fill();
    }

    // Mouth per expression — lips, not a red cartoon hole.
    const lipShape = (smile: number, openH = 0) => {
      c.fillStyle = lip;
      c.beginPath();
      c.moveTo(cx - 42, mouthY - smile * 10);
      c.quadraticCurveTo(cx - 18, mouthY - 13 - smile * 4, cx, mouthY - 8);
      c.quadraticCurveTo(cx + 18, mouthY - 13 - smile * 4, cx + 42, mouthY - smile * 10);
      c.quadraticCurveTo(cx + 26, mouthY + 13 + openH, cx, mouthY + 15 + openH);
      c.quadraticCurveTo(cx - 26, mouthY + 13 + openH, cx - 42, mouthY - smile * 10);
      c.fill();
      c.strokeStyle = lipDark;
      c.lineWidth = 4;
      c.beginPath();
      c.moveTo(cx - 42, mouthY - smile * 10);
      c.quadraticCurveTo(cx, mouthY + 3 - smile * 7, cx + 42, mouthY - smile * 10);
      c.stroke();
    };
    if (o.mouth === "grin") {
      // Smile with a modest strip of upper teeth.
      c.fillStyle = "#f6f1e7";
      c.beginPath();
      c.moveTo(cx - 38, mouthY - 8);
      c.quadraticCurveTo(cx, mouthY + 20, cx + 38, mouthY - 8);
      c.quadraticCurveTo(cx, mouthY + 2, cx - 38, mouthY - 8);
      c.fill();
      c.strokeStyle = lipDark;
      c.lineWidth = 5;
      c.beginPath();
      c.moveTo(cx - 42, mouthY - 10);
      c.quadraticCurveTo(cx, mouthY + 24, cx + 42, mouthY - 10);
      c.stroke();
      c.strokeStyle = "rgba(120,90,70,0.35)";
      c.lineWidth = 2.5;
      for (const dx of [-24, 0, 24]) {
        c.beginPath(); c.moveTo(cx + dx, mouthY + 1); c.lineTo(cx + dx, mouthY + 11); c.stroke();
      }
    } else if (o.mouth === "calm") {
      lipShape(0.55);
    } else if (o.mouth === "flat") {
      lipShape(-0.15);
    } else if (o.mouth === "smirk") {
      c.fillStyle = lip;
      c.beginPath();
      c.moveTo(cx - 40, mouthY + 2);
      c.quadraticCurveTo(cx + 6, mouthY - 12, cx + 37, mouthY - 16);
      c.quadraticCurveTo(cx + 20, mouthY + 12, cx - 30, mouthY + 13);
      c.quadraticCurveTo(cx - 38, mouthY + 10, cx - 40, mouthY + 2);
      c.fill();
      c.strokeStyle = lipDark;
      c.lineWidth = 4;
      c.beginPath();
      c.moveTo(cx - 40, mouthY + 2);
      c.quadraticCurveTo(cx + 8, mouthY - 2, cx + 37, mouthY - 16);
      c.stroke();
    } else if (o.mouth === "grit") {
      c.fillStyle = "#f2ecdf";
      c.beginPath();
      c.roundRect(cx - 37, mouthY - 11, 74, 24, 9);
      c.fill();
      c.strokeStyle = lipDark;
      c.lineWidth = 5;
      c.stroke();
      c.strokeStyle = "rgba(120,90,70,0.45)";
      c.lineWidth = 2.5;
      for (const dx of [-27, -9, 9, 27]) {
        c.beginPath(); c.moveTo(cx + dx, mouthY - 10); c.lineTo(cx + dx, mouthY + 12); c.stroke();
      }
      c.beginPath(); c.moveTo(cx - 37, mouthY + 1); c.lineTo(cx + 37, mouthY + 1); c.stroke();
    } else if (o.mouth === "shout" || o.mouth === "o") {
      const w = o.mouth === "shout" ? 30 : 20;
      const h = o.mouth === "shout" ? 38 : 26;
      c.fillStyle = lip;
      c.beginPath(); c.ellipse(cx, mouthY + 6, w + 9, h + 8, 0, 0, Math.PI * 2); c.fill();
      c.fillStyle = "#571f18";
      c.beginPath(); c.ellipse(cx, mouthY + 6, w, h, 0, 0, Math.PI * 2); c.fill();
      c.fillStyle = "#f6f1e7";
      c.beginPath(); c.ellipse(cx, mouthY + 6 - h + 7, w * 0.82, 8, 0, 0, Math.PI); c.fill();
      c.fillStyle = "#c65a68";
      c.beginPath(); c.ellipse(cx, mouthY + 6 + h - 9, w * 0.66, 10, 0, Math.PI, Math.PI * 2); c.fill();
    } else {
      // Tongue-out: smile line + a small tongue below it.
      lipShape(0.8);
      c.fillStyle = "#d96a7a";
      c.beginPath();
      c.roundRect(cx - 4, mouthY + 8, 38, 34, 16);
      c.fill();
      c.strokeStyle = "rgba(140,50,60,0.6)";
      c.lineWidth = 3;
      c.beginPath(); c.moveTo(cx + 15, mouthY + 14); c.lineTo(cx + 15, mouthY + 34); c.stroke();
    }
    void shadow;
  });
  // glTF UVs have v=0 at the top of the image.
  tex.flipY = false;
  tex.anisotropy = 8;
  return tex;
}

/* ------------------------------------------------------------------ */
/* Textures                                                            */
/* ------------------------------------------------------------------ */

function grassTexture(base = "#2b7038", alt = "#327c40"): THREE.CanvasTexture {
  const tex = canvasTexture(256, 256, (c) => {
    c.fillStyle = base;
    c.fillRect(0, 0, 256, 256);
    c.fillStyle = alt;
    c.fillRect(0, 0, 128, 256);
    let seed = 7;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    for (let i = 0; i < 3200; i++) {
      c.fillStyle = rnd() > 0.5 ? "rgba(255,255,255,0.05)" : "rgba(0,0,0,0.07)";
      c.fillRect(rnd() * 256, rnd() * 256, 2, 2);
    }
  });
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(30, 30);
  return tex;
}

function dirtTexture(): THREE.CanvasTexture {
  const tex = canvasTexture(256, 256, (c) => {
    c.fillStyle = "#a9743f";
    c.fillRect(0, 0, 256, 256);
    let seed = 31;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    for (let i = 0; i < 4200; i++) {
      c.fillStyle = rnd() > 0.5 ? "rgba(255,230,190,0.10)" : "rgba(60,35,10,0.12)";
      c.fillRect(rnd() * 256, rnd() * 256, 2.5, 2.5);
    }
  });
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(8, 8);
  return tex;
}

function ballTexture(): THREE.CanvasTexture {
  return canvasTexture(256, 128, (c) => {
    c.fillStyle = "#f8f7f2";
    c.fillRect(0, 0, 256, 128);
    c.strokeStyle = "#c22f2f";
    c.lineWidth = 3;
    c.setLineDash([6, 5]);
    for (const cx of [64, 192]) {
      c.beginPath();
      c.ellipse(cx, 64, 34, 58, 0, 0, Math.PI * 2);
      c.stroke();
    }
  });
}

function glowTexture(): THREE.CanvasTexture {
  return canvasTexture(128, 128, (c) => {
    const g = c.createRadialGradient(64, 64, 0, 64, 64, 64);
    g.addColorStop(0, "rgba(255,248,214,0.95)");
    g.addColorStop(0.35, "rgba(255,240,190,0.35)");
    g.addColorStop(1, "rgba(255,240,190,0)");
    c.fillStyle = g;
    c.fillRect(0, 0, 128, 128);
  });
}

function shadowTexture(): THREE.CanvasTexture {
  return canvasTexture(128, 128, (c) => {
    const g = c.createRadialGradient(64, 64, 4, 64, 64, 62);
    g.addColorStop(0, "rgba(0,0,0,0.5)");
    g.addColorStop(0.7, "rgba(0,0,0,0.28)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    c.fillStyle = g;
    c.fillRect(0, 0, 128, 128);
  });
}

function markerTexture(text: string): THREE.CanvasTexture {
  return canvasTexture(192, 80, (c) => {
    c.fillStyle = "#0f3d22";
    c.fillRect(0, 0, 192, 80);
    c.strokeStyle = "rgba(248,250,252,0.85)";
    c.lineWidth = 5;
    c.strokeRect(4, 4, 184, 72);
    c.fillStyle = "#f8fafc";
    c.font = "900 52px system-ui, sans-serif";
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillText(text, 96, 44);
  });
}

/** Canvas design pattern for kit/bat/gloves: base + accent in the named
 *  design. Tileable enough for the model's generated UVs; the repeat is
 *  set per material in setLook. */
function patternTexture(pattern: string, base: string, accent: string): THREE.CanvasTexture {
  const tex = canvasTexture(512, 512, (c) => {
    c.fillStyle = base;
    c.fillRect(0, 0, 512, 512);
    c.fillStyle = accent;
    c.strokeStyle = accent;
    let seed = 41;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    switch (pattern) {
      case "pinstripe":
        for (let x = 16; x < 512; x += 64) c.fillRect(x, 0, 7, 512);
        break;
      case "hoops":
        for (let y = 24; y < 512; y += 128) c.fillRect(0, y, 512, 42);
        break;
      case "sash":
        c.save();
        c.translate(256, 256);
        c.rotate(-0.62);
        c.fillRect(-420, -64, 840, 128);
        c.globalAlpha = 0.55;
        c.fillRect(-420, 84, 840, 26);
        c.restore();
        break;
      case "gradient": {
        const g = c.createLinearGradient(0, 0, 0, 512);
        g.addColorStop(0, accent);
        g.addColorStop(0.55, base);
        g.addColorStop(1, base);
        c.fillStyle = g;
        c.fillRect(0, 0, 512, 512);
        c.globalAlpha = 0.35;
        c.fillStyle = accent;
        for (let y = 300; y < 512; y += 54) c.fillRect(0, y, 512, 10);
        break;
      }
      case "checker":
        for (let y = 0; y < 8; y++)
          for (let x = 0; x < 8; x++)
            if ((x + y) % 2 === 0) c.fillRect(x * 64, y * 64, 64, 64);
        break;
      case "camo":
        for (let i = 0; i < 90; i++) {
          c.globalAlpha = 0.5 + rnd() * 0.5;
          c.beginPath();
          c.ellipse(rnd() * 512, rnd() * 512, 26 + rnd() * 58, 16 + rnd() * 34, rnd() * 3, 0, Math.PI * 2);
          c.fill();
        }
        c.globalAlpha = 1;
        break;
      case "flames":
        for (let i = 0; i < 9; i++) {
          const x = i * 64;
          const h = 210 + ((i * 67) % 150);
          c.beginPath();
          c.moveTo(x - 34, 512);
          c.quadraticCurveTo(x - 6, 512 - h * 0.55, x + 16, 512 - h);
          c.quadraticCurveTo(x + 30, 512 - h * 0.5, x + 58, 512);
          c.closePath();
          c.fill();
        }
        c.globalAlpha = 0.65;
        c.fillStyle = "#fde68a";
        for (let i = 0; i < 9; i++) {
          const x = i * 64 + 12;
          const h = 120 + ((i * 53) % 90);
          c.beginPath();
          c.moveTo(x - 18, 512);
          c.quadraticCurveTo(x, 512 - h * 0.6, x + 8, 512 - h);
          c.quadraticCurveTo(x + 20, 512 - h * 0.5, x + 34, 512);
          c.closePath();
          c.fill();
        }
        break;
      case "leopard":
        for (let i = 0; i < 130; i++) {
          const x = rnd() * 512, y = rnd() * 512, r = 12 + rnd() * 20;
          c.lineWidth = 6;
          c.beginPath();
          c.arc(x, y, r, rnd() * 3, rnd() * 3 + 3.6);
          c.stroke();
        }
        break;
      case "stars":
        for (let i = 0; i < 42; i++) {
          const x = rnd() * 512, y = rnd() * 512, r = 13 + rnd() * 17;
          c.beginPath();
          for (let k = 0; k < 10; k++) {
            const rad = k % 2 === 0 ? r : r * 0.45;
            const a = (k / 10) * Math.PI * 2 - Math.PI / 2;
            if (k === 0) c.moveTo(x + Math.cos(a) * rad, y + Math.sin(a) * rad);
            else c.lineTo(x + Math.cos(a) * rad, y + Math.sin(a) * rad);
          }
          c.closePath();
          c.fill();
        }
        break;
      case "carbon":
        for (let y = 0; y < 16; y++)
          for (let x = 0; x < 16; x++) {
            c.globalAlpha = (x + y) % 2 === 0 ? 0.85 : 0.25;
            c.fillRect(x * 32, y * 32, 32, 32);
          }
        c.globalAlpha = 1;
        break;
      case "neon":
        c.shadowColor = accent;
        c.shadowBlur = 26;
        for (let x = 30; x < 512; x += 96) c.fillRect(x, 0, 15, 512);
        c.shadowBlur = 0;
        break;
      case "woodgrain":
        for (let i = 0; i < 46; i++) {
          c.globalAlpha = 0.16 + rnd() * 0.3;
          c.lineWidth = 2 + rnd() * 5;
          const x = rnd() * 512;
          c.beginPath();
          c.moveTo(x, 0);
          c.bezierCurveTo(x + 18, 170, x - 18, 340, x + 8, 512);
          c.stroke();
        }
        c.globalAlpha = 1;
        break;
      case "flag":
        for (let y = 0; y < 512; y += 128) c.fillRect(0, y, 512, 64);
        c.fillRect(0, 0, 220, 256);
        c.fillStyle = base;
        for (let i = 0; i < 20; i++) {
          c.beginPath();
          c.arc(28 + (i % 5) * 42, 32 + Math.floor(i / 5) * 58, 9, 0, Math.PI * 2);
          c.fill();
        }
        break;
      case "lightning":
        for (let i = 0; i < 5; i++) {
          const x = 40 + i * 104;
          c.beginPath();
          c.moveTo(x + 34, 0);
          c.lineTo(x - 26, 280);
          c.lineTo(x + 8, 280);
          c.lineTo(x - 30, 512);
          c.lineTo(x + 62, 210);
          c.lineTo(x + 24, 210);
          c.closePath();
          c.fill();
        }
        break;
      case "stripe":
        c.fillRect(0, 196, 512, 120);
        c.globalAlpha = 0.6;
        c.fillRect(0, 340, 512, 30);
        break;
      case "polka":
        for (let y = 0; y < 6; y++) for (let x = 0; x < 6; x++) {
          c.beginPath(); c.arc(x * 92 + (y % 2 ? 70 : 28), y * 92 + 34, 21, 0, Math.PI * 2); c.fill();
        }
        break;
      case "argyle":
        for (let y = -1; y < 5; y++) for (let x = -1; x < 5; x++) {
          c.save(); c.translate(x * 128 + (y % 2 ? 64 : 0), y * 128); c.rotate(Math.PI / 4);
          c.globalAlpha = (x + y) % 2 === 0 ? 0.95 : 0.45; c.fillRect(-52, -52, 104, 104); c.restore();
        }
        c.globalAlpha = 1;
        break;
      case "plaid":
        c.globalAlpha = 0.55;
        for (let x = 0; x < 512; x += 86) c.fillRect(x, 0, 34, 512);
        for (let y = 0; y < 512; y += 86) c.fillRect(0, y, 512, 34);
        c.globalAlpha = 0.9;
        for (let x = 42; x < 512; x += 86) c.fillRect(x, 0, 6, 512);
        for (let y = 42; y < 512; y += 86) c.fillRect(0, y, 512, 6);
        c.globalAlpha = 1;
        break;
      case "waves":
        c.lineWidth = 26;
        for (let y = 30; y < 560; y += 74) {
          c.beginPath();
          for (let x = 0; x <= 512; x += 16) c.lineTo(x, y + Math.sin((x / 512) * Math.PI * 4 + y) * 20);
          c.stroke();
        }
        break;
      case "circuit":
        c.lineWidth = 7;
        for (let i = 0; i < 26; i++) {
          let x = rnd() * 512, y = rnd() * 512;
          c.beginPath(); c.moveTo(x, y);
          for (let k = 0; k < 4; k++) { if (k % 2) y += (rnd() - 0.5) * 190; else x += (rnd() - 0.5) * 190; c.lineTo(x, y); }
          c.stroke();
          c.beginPath(); c.arc(x, y, 11, 0, Math.PI * 2); c.fill();
        }
        break;
      case "confetti":
        for (let i = 0; i < 240; i++) {
          c.save(); c.translate(rnd() * 512, rnd() * 512); c.rotate(rnd() * 3.2);
          c.globalAlpha = 0.55 + rnd() * 0.45; c.fillRect(-16, -4, 32, 8); c.restore();
        }
        c.globalAlpha = 1;
        break;
      case "zebra":
        for (let i = 0; i < 11; i++) {
          c.beginPath();
          const x = i * 52;
          c.moveTo(x, 0);
          c.bezierCurveTo(x + 34, 150, x - 26, 340, x + 16, 512);
          c.lineTo(x + 42, 512);
          c.bezierCurveTo(x + 4, 340, x + 58, 150, x + 30, 0);
          c.closePath(); c.fill();
        }
        break;
      case "galaxy":
        for (let i = 0; i < 170; i++) {
          c.globalAlpha = 0.35 + rnd() * 0.65;
          c.beginPath(); c.arc(rnd() * 512, rnd() * 512, 1.5 + rnd() * 4.5, 0, Math.PI * 2); c.fill();
        }
        c.globalAlpha = 0.32;
        for (let i = 0; i < 9; i++) {
          const g = c.createRadialGradient(rnd() * 512, rnd() * 512, 4, rnd() * 512, rnd() * 512, 120);
          g.addColorStop(0, accent); g.addColorStop(1, "transparent");
          c.fillStyle = g; c.fillRect(0, 0, 512, 512);
        }
        c.globalAlpha = 1;
        break;
      case "tiedye":
        for (let r = 360; r > 24; r -= 42) {
          c.globalAlpha = 0.5;
          c.beginPath();
          for (let a = 0; a <= Math.PI * 2 + 0.1; a += 0.22) {
            const rr = r + Math.sin(a * 5 + r) * 17;
            const x = 256 + Math.cos(a) * rr, y = 256 + Math.sin(a) * rr * 0.92;
            if (a === 0) c.moveTo(x, y); else c.lineTo(x, y);
          }
          c.closePath(); c.fill();
        }
        c.globalAlpha = 1;
        break;
      case "bricks":
        c.lineWidth = 7;
        for (let y = 0; y <= 512; y += 64) { c.beginPath(); c.moveTo(0, y); c.lineTo(512, y); c.stroke(); }
        for (let row = 0; row < 8; row++)
          for (let x = (row % 2 ? 64 : 0); x <= 512; x += 128) {
            c.beginPath(); c.moveTo(x, row * 64); c.lineTo(x, row * 64 + 64); c.stroke();
          }
        break;
      case "houndstooth":
        for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
          if ((x + y) % 2) continue;
          c.save(); c.translate(x * 64 + 32, y * 64 + 32); c.rotate(Math.PI / 4);
          c.fillRect(-24, -24, 48, 48); c.restore();
          c.beginPath(); c.moveTo(x * 64 + 32, y * 64 + 8); c.lineTo(x * 64 + 58, y * 64 + 40); c.lineTo(x * 64 + 32, y * 64 + 34); c.closePath(); c.fill();
        }
        break;
      case "mesh":
        c.lineWidth = 4; c.globalAlpha = 0.75;
        for (let x = -512; x < 512; x += 34) {
          c.beginPath(); c.moveTo(x, 0); c.lineTo(x + 512, 512); c.stroke();
          c.beginPath(); c.moveTo(x + 512, 0); c.lineTo(x, 512); c.stroke();
        }
        c.globalAlpha = 1;
        break;
      case "sunburst":
        c.save(); c.translate(256, 560);
        for (let i = 0; i < 13; i++) {
          c.save(); c.rotate(-Math.PI / 2 + (i - 6) * 0.17);
          c.globalAlpha = i % 2 ? 0.95 : 0.45; c.fillRect(-17, -640, 34, 640); c.restore();
        }
        c.restore(); c.globalAlpha = 1;
        break;
      default:
        break;
    }
  });
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

/** One fictional-brand ad panel drawn into a rect of a canvas. */
function drawBrandPanel(
  c: CanvasRenderingContext2D, brand: Brand,
  x: number, y: number, w: number, h: number, condense = 1,
) {
  c.save();
  c.fillStyle = brand.bg;
  c.fillRect(x, y, w, h);
  c.strokeStyle = "rgba(255,255,255,0.5)";
  c.lineWidth = Math.max(3, h * 0.035);
  c.strokeRect(x + h * 0.07, y + h * 0.07, w - h * 0.14, h * 0.86);
  const markR = h * 0.3;
  drawBrandMark(c, brand, x + h * 0.52, y + h / 2, markR);
  c.fillStyle = brand.fg;
  c.textAlign = "left";
  c.textBaseline = "middle";
  const tx = x + h * 1.02;
  const avail = (w - h * 1.2) / condense;
  let size = h * 0.42;
  c.font = `900 ${size}px system-ui, sans-serif`;
  while (c.measureText(brand.name).width > avail && size > 12) {
    size -= 3;
    c.font = `900 ${size}px system-ui, sans-serif`;
  }
  c.save();
  c.translate(tx, y + h * 0.38);
  c.scale(condense, 1);
  c.fillText(brand.name, 0, 0);
  c.restore();
  c.globalAlpha = 0.88;
  let tagSize = h * 0.2;
  c.font = `700 ${tagSize}px system-ui, sans-serif`;
  while (c.measureText(brand.tagline).width > avail && tagSize > 9) {
    tagSize -= 2;
    c.font = `700 ${tagSize}px system-ui, sans-serif`;
  }
  c.save();
  c.translate(tx, y + h * 0.72);
  c.scale(condense, 1);
  c.fillText(brand.tagline, 0, 0);
  c.restore();
  c.restore();
}

/* ------------------------------------------------------------------ */
/* Rigged GLB character                                                */
/*                                                                     */
/* "Baseball Player" by vinish.dev (https://vinish.dev/free-3d-models/)*/
/* CC BY 4.0 — recoloured per slugger look. A real 17-bone skinned    */
/* skeleton (Hips/Spine/Chest/Neck/Head, arms, legs) with the bat      */
/* skinned to the right hand. Poses come from the joint-pose system    */
/* below (pelvis/chest/feet/grip targets); two-bone IK on the actual   */
/* bones puts hands on the handle and feet on their marks, so stance,  */
/* swing and windup are procedural animation on a real rig — no        */
/* primitive mannequin parts.                                          */
/* ------------------------------------------------------------------ */

import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { clone as cloneSkeleton } from "three/addons/utils/SkeletonUtils.js";
import baseballPlayerUrl from "../assets/baseball-player.glb";

const UP = new THREE.Vector3(0, 1, 0);
const tmpA = new THREE.Vector3();
const tmpB = new THREE.Vector3();
const tmpC = new THREE.Vector3();
const tmpQ = new THREE.Quaternion();
const tmpQ2 = new THREE.Quaternion();

let glbScenePromise: Promise<THREE.Group> | null = null;
function loadPlayerScene(): Promise<THREE.Group> {
  if (!glbScenePromise) {
    glbScenePromise = fetch(baseballPlayerUrl)
      .then((r) => {
        if (!r.ok) throw new Error(`player model ${r.status}`);
        return r.arrayBuffer();
      })
      .then((buf) => new GLTFLoader().parseAsync(buf, ""))
      .then((gltf) => gltf.scene);
  }
  return glbScenePromise;
}

const BONE_NAMES = [
  "Hips", "Spine", "Chest", "Neck", "Head",
  "UpperArm_L", "LowerArm_L", "Hand_L",
  "UpperArm_R", "LowerArm_R", "Hand_R",
  "UpperLeg_L", "LowerLeg_L", "Foot_L",
  "UpperLeg_R", "LowerLeg_R", "Foot_R",
] as const;
type BoneName = (typeof BONE_NAMES)[number];

/** Direction from palm centre to wrist: perpendicular to the bat,
 *  toward where the elbows hang (down/back). Keeps wrists neutral. */
function wristOffsetDir(batDir: THREE.Vector3): THREE.Vector3 {
  const down = new THREE.Vector3(0, -1, 0);
  const perp = down.addScaledVector(batDir, -down.dot(batDir));
  if (perp.lengthSq() < 1e-5) perp.set(-1, 0, 0);
  return perp.normalize();
}

/** Plane bent to hug a curved surface (jersey torso, sleeve, helmet):
 *  z += bendX*x^2 + bendY*y^2 in geometry space, so patch edges wrap
 *  toward the body instead of floating off it. */
function curvedPlane(w: number, h: number, bendX: number, bendY: number): THREE.PlaneGeometry {
  const geo = new THREE.PlaneGeometry(w, h, 24, 10);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    pos.setZ(i, bendX * x * x + bendY * y * y);
  }
  geo.computeVertexNormals();
  return geo;
}

class GlbCharacter {
  group = new THREE.Group();
  private bones = new Map<BoneName, THREE.Bone>();
  private restHips = new THREE.Vector3(0, 1.01, 0);
  private limbLen = new Map<string, [number, number]>();
  private mats = new Map<string, THREE.MeshStandardMaterial>();
  private accessories = new Map<string, THREE.Group>();
  private numberMat: THREE.MeshStandardMaterial | null = null;
  private sponsorMats: THREE.MeshStandardMaterial[] = [];
  private sponsorMeshes: THREE.Mesh[] = [];
  private wristbandMeshes: THREE.Mesh[] = [];
  private wristbandMat = new THREE.MeshStandardMaterial({ roughness: 0.85 });
  private texCache = new Map<string, THREE.CanvasTexture>();
  ready = false;

  constructor(private isPitcher: boolean) {
    void loadPlayerScene()
      .then((scene) => this.adopt(scene))
      .catch(() => { /* stadium still renders; no mannequin fallback */ });
  }

  private adopt(scene: THREE.Group) {
    const root = cloneSkeleton(scene) as THREE.Group;
    root.traverse((o) => {
      if (o instanceof THREE.SkinnedMesh) {
        o.castShadow = true;
        o.frustumCulled = false;
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        const cloned = mats.map((m) => {
          const c = (m as THREE.MeshStandardMaterial).clone();
          this.mats.set(c.name, c);
          return c;
        });
        o.material = Array.isArray(o.material) ? cloned : (cloned[0] as THREE.Material);
      }
      if ((o as THREE.Bone).isBone && (BONE_NAMES as readonly string[]).includes(o.name)) {
        this.bones.set(o.name as BoneName, o as THREE.Bone);
      }
    });
    this.group.add(root);
    const hips = this.bones.get("Hips");
    if (hips) this.restHips.copy(hips.position);
    // Chibi skeleton remap: shorten every segment (torso, neck,
    // arms, legs) while keeping mesh thickness, so the body reads
    // compact and stubby instead of a squashed adult. Skinning
    // follows the bones, so jersey/pants/sleeves/socks compress
    // along their segments and every customization design survives.
    // Head scales up ×CHIBI_HEAD; accessories ride the Head bone.
    const seg = (name: BoneName, fx: number, fy: number) => {
      const b = this.bones.get(name);
      if (b) b.position.set(b.position.x * fx, b.position.y * fy, b.position.z);
    };
    // Distinct segments: torso and neck keep enough length to read
    // (jersey, then a neck gap, then head); legs shorten the most.
    seg("Spine", 1, 0.72);
    seg("Chest", 1, 0.7);
    seg("Neck", 1, 0.55);
    seg("Head", 1, 0.6);
    for (const side of ["L", "R"] as const) {
      seg(`UpperArm_${side}`, 1.08, 0.72);
      seg(`LowerArm_${side}`, 0.7, 0.7);
      seg(`Hand_${side}`, 0.72, 0.72);
      seg(`UpperLeg_${side}`, 1.12, 1);
      seg(`LowerLeg_${side}`, 1, 0.58);
      seg(`Foot_${side}`, 1, 0.56);
      // Chunky cleats: the shoe is an end bone, so scaling it only
      // fattens the shoe (sole offset in pose() compensates).
      this.bones.get(`Foot_${side}` as BoneName)?.scale.set(1.28, 1.12, 1.38);
    }
    const headBone = this.bones.get("Head");
    if (headBone) headBone.scale.set(CHIBI_HEAD, CHIBI_HEAD * 0.94, CHIBI_HEAD);
    this.group.updateMatrixWorld(true);
    const wp = (n: BoneName) => {
      const v = new THREE.Vector3();
      this.bones.get(n)?.getWorldPosition(v);
      return v;
    };
    // Limb lengths in group-local units (divide out the group scale).
    const inv = 1 / Math.max(0.001, this.group.scale.x);
    const limb = (a: BoneName, b: BoneName, c: BoneName): [number, number] => [
      wp(a).distanceTo(wp(b)) * inv,
      wp(b).distanceTo(wp(c)) * inv,
    ];
    this.limbLen.set("armL", limb("UpperArm_L", "LowerArm_L", "Hand_L"));
    this.limbLen.set("armR", limb("UpperArm_R", "LowerArm_R", "Hand_R"));
    this.limbLen.set("legL", limb("UpperLeg_L", "LowerLeg_L", "Foot_L"));
    this.limbLen.set("legR", limb("UpperLeg_R", "LowerLeg_R", "Foot_R"));
    this.buildAccessories();
    this.ready = true;
    if (this.pendingLook) this.setLook(this.pendingLook.look, this.pendingLook.front);
  }

  private pendingLook: { look: Look; front: boolean } | null = null;

  /** Small head attachments so hair/glasses/patch customization survives
   *  on the real model; everything else is material recolour. */
  private buildAccessories() {
    const head = this.bones.get("Head");
    if (!head) return;
    const hairMat = new THREE.MeshStandardMaterial({ color: "#1c1c22", roughness: 0.9 });
    this.mats.set("__hairAcc", hairMat);
    const darkMat = new THREE.MeshStandardMaterial({ color: "#111827", roughness: 0.35 });
    this.mats.set("__darkAcc", darkMat);
    const mk = (id: string, build: (g: THREE.Group) => void) => {
      const g = new THREE.Group();
      build(g);
      g.visible = false;
      head.add(g);
      this.accessories.set(id, g);
    };
    // Head bone origin sits at the skull base; face toward +Z.
    mk("hair-spiky", (g) => {
      // A proper hair cap with short rounded tufts swept back — the
      // old bare cones read as four spikes stabbing through the helmet.
      const cap = new THREE.Mesh(
        new THREE.SphereGeometry(0.128, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.58), hairMat);
      cap.position.set(0, 0.138, -0.012);
      cap.scale.set(1, 0.88, 1.04);
      g.add(cap);
      for (let i = -3; i <= 3; i++) {
        const tuft = new THREE.Mesh(new THREE.CapsuleGeometry(0.021, 0.045, 4, 8), hairMat);
        tuft.position.set(i * 0.032, 0.238 - Math.abs(i) * 0.008, -0.018 - Math.abs(i) * 0.006);
        tuft.rotation.set(-0.5, 0, i * -0.16);
        g.add(tuft);
      }
      for (let i = -2; i <= 2; i++) {
        const tuft = new THREE.Mesh(new THREE.CapsuleGeometry(0.019, 0.04, 4, 8), hairMat);
        tuft.position.set(i * 0.04, 0.222, 0.045);
        tuft.rotation.set(-0.25, 0, i * -0.12);
        g.add(tuft);
      }
    });
    mk("hair-mohawk", (g) => {
      const fin = new THREE.Mesh(new THREE.CapsuleGeometry(0.085, 0.13, 6, 12), hairMat);
      fin.position.set(0, 0.24, -0.01);
      fin.rotation.x = Math.PI / 2;
      fin.scale.set(0.24, 1, 1.15);
      g.add(fin);
    });
    mk("hair-long", (g) => {
      const back = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.42, 0.06), hairMat);
      back.position.set(0, -0.08, -0.115);
      g.add(back);
    });
    mk("hair-afro", (g) => {
      const puff = new THREE.Mesh(new THREE.SphereGeometry(0.17, 18, 14), hairMat);
      puff.position.y = 0.2;
      g.add(puff);
    });
    mk("hair-bun", (g) => {
      const bun = new THREE.Mesh(new THREE.SphereGeometry(0.075, 14, 10), hairMat);
      bun.position.set(0, 0.27, -0.05);
      g.add(bun);
    });
    mk("hair-ponytail", (g) => {
      const tail = new THREE.Mesh(new THREE.CapsuleGeometry(0.045, 0.3, 4, 10), hairMat);
      tail.position.set(0, 0.02, -0.16);
      tail.rotation.x = 0.25;
      g.add(tail);
    });
    mk("hair-flattop", (g) => {
      const top = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.09, 0.21), hairMat);
      top.position.set(0, 0.25, -0.01);
      g.add(top);
    });
    mk("hair-curly", (g) => {
      for (let i = 0; i < 9; i++) {
        const puff = new THREE.Mesh(new THREE.SphereGeometry(0.055, 10, 8), hairMat);
        const a = (i / 9) * Math.PI * 2;
        puff.position.set(Math.cos(a) * 0.085, 0.21 + (i % 3) * 0.025, Math.sin(a) * 0.085 - 0.01);
        g.add(puff);
      }
    });
    mk("hair-mullet", (g) => {
      const back = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.34, 0.055), hairMat);
      back.position.set(0, -0.02, -0.125);
      const top = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.05, 0.19), hairMat);
      top.position.set(0, 0.225, 0);
      g.add(back, top);
    });
    mk("hair-sidepart", (g) => {
      const cap = new THREE.Mesh(new THREE.SphereGeometry(0.125, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.52), hairMat);
      cap.position.set(0.012, 0.145, -0.008);
      cap.scale.set(1, 0.82, 1);
      g.add(cap);
    });
    mk("hair-braids", (g) => {
      for (const side of [-1, 1]) {
        for (let i = 0; i < 4; i++) {
          const bead = new THREE.Mesh(new THREE.SphereGeometry(0.038, 10, 8), hairMat);
          bead.position.set(side * 0.115, 0.1 - i * 0.085, -0.03 + (i % 2) * 0.02);
          g.add(bead);
        }
      }
    });
    mk("hair-fauxhawk", (g) => {
      const cap = new THREE.Mesh(
        new THREE.SphereGeometry(0.126, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.55), hairMat);
      cap.position.set(0, 0.14, -0.01);
      cap.scale.set(1, 0.85, 1.02);
      g.add(cap);
      for (let i = -2; i <= 2; i++) {
        const tuft = new THREE.Mesh(new THREE.CapsuleGeometry(0.024, 0.05, 4, 8), hairMat);
        tuft.position.set(0, 0.252 - Math.abs(i) * 0.01, i * 0.042);
        tuft.rotation.x = i * 0.22;
        tuft.scale.x = 0.72;
        g.add(tuft);
      }
    });
    mk("hair-curtains", (g) => {
      const cap = new THREE.Mesh(
        new THREE.SphereGeometry(0.13, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.6), hairMat);
      cap.position.set(0, 0.132, -0.008);
      cap.scale.set(1.02, 0.92, 1.05);
      g.add(cap);
      for (const side of [-1, 1]) {
        const sweep = new THREE.Mesh(new THREE.CapsuleGeometry(0.032, 0.09, 4, 10), hairMat);
        sweep.position.set(side * 0.062, 0.16, 0.082);
        sweep.rotation.set(0.5, 0, side * 0.55);
        g.add(sweep);
      }
    });
    mk("hair-quiff", (g) => {
      const cap = new THREE.Mesh(
        new THREE.SphereGeometry(0.127, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.56), hairMat);
      cap.position.set(0, 0.14, -0.012);
      cap.scale.set(1, 0.86, 1.03);
      const quiff = new THREE.Mesh(new THREE.CapsuleGeometry(0.045, 0.09, 6, 12), hairMat);
      quiff.position.set(0, 0.255, 0.055);
      quiff.rotation.x = -0.85;
      quiff.scale.set(1.5, 1, 0.8);
      g.add(cap, quiff);
    });
    mk("hair-dreads", (g) => {
      const cap = new THREE.Mesh(
        new THREE.SphereGeometry(0.132, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.58), hairMat);
      cap.position.set(0, 0.136, -0.01);
      cap.scale.set(1.03, 0.9, 1.05);
      g.add(cap);
      for (let i = 0; i < 11; i++) {
        const a = (i / 11) * Math.PI * 2;
        if (Math.sin(a) > 0.72) continue; // keep the face clear
        const lock = new THREE.Mesh(new THREE.CapsuleGeometry(0.017, 0.2, 4, 8), hairMat);
        lock.position.set(Math.cos(a) * 0.112, 0.02, Math.sin(a) * 0.112 - 0.01);
        lock.rotation.set(Math.sin(a) * 0.16, 0, -Math.cos(a) * 0.16);
        g.add(lock);
      }
    });
    mk("hair-bowl", (g) => {
      const cap = new THREE.Mesh(
        new THREE.SphereGeometry(0.134, 20, 14, 0, Math.PI * 2, 0, Math.PI * 0.66), hairMat);
      cap.position.set(0, 0.128, -0.008);
      cap.scale.set(1.02, 0.94, 1.05);
      g.add(cap);
    });
    mk("hair-waves", (g) => {
      const cap = new THREE.Mesh(
        new THREE.SphereGeometry(0.13, 20, 14, 0, Math.PI * 2, 0, Math.PI * 0.6), hairMat);
      cap.position.set(0, 0.134, -0.01);
      cap.scale.set(1.02, 0.9, 1.05);
      g.add(cap);
      for (let i = 0; i < 5; i++) {
        const wave = new THREE.Mesh(new THREE.TorusGeometry(0.085 - i * 0.008, 0.011, 8, 24, Math.PI), hairMat);
        wave.position.set(0, 0.205 - i * 0.012, 0.028 - i * 0.026);
        wave.rotation.set(0.5, 0, 0);
        g.add(wave);
      }
    });
    mk("hair-shag", (g) => {
      const cap = new THREE.Mesh(
        new THREE.SphereGeometry(0.136, 20, 14, 0, Math.PI * 2, 0, Math.PI * 0.72), hairMat);
      cap.position.set(0, 0.122, -0.012);
      cap.scale.set(1.05, 0.98, 1.08);
      g.add(cap);
      for (let i = 0; i < 9; i++) {
        const a = (i / 9) * Math.PI * 2;
        if (Math.sin(a) > 0.8) continue;
        const strand = new THREE.Mesh(new THREE.CapsuleGeometry(0.016, 0.09, 4, 8), hairMat);
        strand.position.set(Math.cos(a) * 0.118, 0.045, Math.sin(a) * 0.118 - 0.01);
        strand.rotation.set(Math.sin(a) * 0.2, 0, -Math.cos(a) * 0.2);
        g.add(strand);
      }
    });
    // Face features are painted into the Face_H texture (see
    // faceTexture) at human proportions. The model head has no ears,
    // so add small ones at the sides of the skull (eye height).
    const skinShade = new THREE.MeshStandardMaterial({ color: "#b97a4e", roughness: 0.7 });
    this.mats.set("__skinShade", skinShade);
    for (const side of [-1, 1]) {
      const ear = new THREE.Mesh(new THREE.SphereGeometry(0.033, 14, 11), skinShade);
      ear.position.set(side * 0.084, 0.072, 0.006);
      ear.scale.set(0.38, 1, 0.62);
      ear.rotation.z = side * -0.07;
      const inner = new THREE.Mesh(new THREE.SphereGeometry(0.019, 12, 9), skinShade);
      inner.position.set(side * 0.092, 0.074, 0.01);
      inner.scale.set(0.3, 0.82, 0.5);
      head.add(ear, inner);
    }
    // Facial hair (colour follows hair colour via __hairAcc)
    const beard = (id: string, build: (g: THREE.Group) => void) => mk(id, build);
    beard("fh-stubble", (g) => {
      const jaw = new THREE.Mesh(new THREE.SphereGeometry(0.105, 14, 10), hairMat);
      jaw.position.set(0, -0.015, 0.035);
      jaw.scale.set(0.92, 0.72, 0.85);
      g.add(jaw);
    });
    beard("fh-moustache", (g) => {
      const mo = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.028, 0.03), hairMat);
      mo.position.set(0, 0.028, 0.108);
      g.add(mo);
    });
    beard("fh-handlebar", (g) => {
      const mo = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.026, 0.03), hairMat);
      mo.position.set(0, 0.03, 0.108);
      g.add(mo);
      for (const side of [-1, 1]) {
        const curl = new THREE.Mesh(new THREE.TorusGeometry(0.026, 0.011, 8, 14), hairMat);
        curl.position.set(side * 0.075, 0.045, 0.105);
        g.add(curl);
      }
    });
    beard("fh-goatee", (g) => {
      const chin = new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.13, 10), hairMat);
      chin.position.set(0, -0.075, 0.085);
      chin.rotation.x = Math.PI;
      const mo = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.024, 0.028), hairMat);
      mo.position.set(0, 0.028, 0.108);
      g.add(chin, mo);
    });
    beard("fh-fullbeard", (g) => {
      const jaw = new THREE.Mesh(new THREE.SphereGeometry(0.12, 16, 12), hairMat);
      jaw.position.set(0, -0.045, 0.04);
      jaw.scale.set(0.95, 1.05, 0.88);
      g.add(jaw);
    });
    beard("fh-mutton", (g) => {
      for (const side of [-1, 1]) {
        const chop = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.16, 0.07), hairMat);
        chop.position.set(side * 0.1, 0.0, 0.045);
        g.add(chop);
      }
    });
    // Eyewear: every item is its own shape (wrap, star, aviator,
    // heart, monocle, visor), tinted per item in setLook.
    const lensPair = (g: THREE.Group, w: number, h: number, y = 0.086, z = 0.124, tilt = 0) => {
      for (const side of [-1, 1]) {
        const lens = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.014), darkMat);
        lens.position.set(side * (w / 2 + 0.008), y, z);
        lens.rotation.y = side * tilt;
        g.add(lens);
        const temple = new THREE.Mesh(new THREE.BoxGeometry(0.01, 0.01, 0.1), darkMat);
        temple.position.set(side * (w + 0.012), y + 0.015, z - 0.055);
        g.add(temple);
      }
      const bridge = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.01, 0.01), darkMat);
      bridge.position.set(0, y + 0.01, z);
      g.add(bridge);
    };
    mk("glasses-shades", (g) => lensPair(g, 0.075, 0.05));
    mk("glasses-sport", (g) => {
      const wrap = new THREE.Mesh(
        new THREE.CylinderGeometry(0.118, 0.118, 0.062, 20, 1, true, -0.95, 1.9), darkMat);
      wrap.position.set(0, 0.086, 0.005);
      wrap.rotation.y = Math.PI / 2 + Math.PI;
      g.add(wrap);
      const strap = new THREE.Mesh(new THREE.TorusGeometry(0.112, 0.012, 8, 24), darkMat);
      strap.position.set(0, 0.1, -0.005);
      strap.rotation.x = Math.PI / 2;
      strap.scale.set(1, 1.05, 1);
      g.add(strap);
    });
    mk("glasses-star", (g) => {
      for (const side of [-1, 1]) {
        const shape = new THREE.Shape();
        for (let k = 0; k < 10; k++) {
          const r = k % 2 === 0 ? 0.052 : 0.024;
          const a = (k / 10) * Math.PI * 2 - Math.PI / 2;
          if (k === 0) shape.moveTo(Math.cos(a) * r, Math.sin(a) * r);
          else shape.lineTo(Math.cos(a) * r, Math.sin(a) * r);
        }
        shape.closePath();
        const star = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: 0.012, bevelEnabled: false }), darkMat);
        star.position.set(side * 0.05, 0.086, 0.116);
        g.add(star);
      }
    });
    mk("glasses-aviator", (g) => {
      for (const side of [-1, 1]) {
        const lens = new THREE.Mesh(new THREE.SphereGeometry(0.042, 14, 10), darkMat);
        lens.position.set(side * 0.047, 0.082, 0.116);
        lens.scale.set(1, 1.18, 0.32);
        g.add(lens);
      }
      const bar = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.008, 0.008), darkMat);
      bar.position.set(0, 0.12, 0.12);
      g.add(bar);
    });
    mk("glasses-heart", (g) => {
      for (const side of [-1, 1]) {
        const shape = new THREE.Shape();
        shape.moveTo(0, -0.04);
        shape.bezierCurveTo(-0.055, 0.005, -0.038, 0.05, 0, 0.026);
        shape.bezierCurveTo(0.038, 0.05, 0.055, 0.005, 0, -0.04);
        const heart = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: 0.012, bevelEnabled: false }), darkMat);
        heart.position.set(side * 0.05, 0.086, 0.116);
        g.add(heart);
      }
    });
    mk("glasses-mono", (g) => {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.04, 0.007, 8, 24), darkMat);
      ring.position.set(0.048, 0.086, 0.122);
      const chain = new THREE.Mesh(new THREE.CylinderGeometry(0.003, 0.003, 0.17, 6), darkMat);
      chain.position.set(0.085, 0.0, 0.085);
      chain.rotation.z = 0.24;
      g.add(ring, chain);
    });
    mk("glasses-neon", (g) => {
      const visor = new THREE.Mesh(new THREE.BoxGeometry(0.185, 0.045, 0.02), darkMat);
      visor.position.set(0, 0.088, 0.12);
      const glowBar = new THREE.Mesh(new THREE.BoxGeometry(0.185, 0.009, 0.022), darkMat);
      glowBar.position.set(0, 0.114, 0.12);
      g.add(visor, glowBar);
    });
    // Eye patches: disc + strap, skull, star, flame, gold medallion.
    const patchBase = (g: THREE.Group, mat: THREE.Material = darkMat) => {
      const strap = new THREE.Mesh(new THREE.TorusGeometry(0.115, 0.008, 8, 26), mat);
      strap.position.set(0, 0.1, -0.005);
      strap.rotation.set(Math.PI / 2 - 0.32, 0, 0.22);
      strap.scale.set(1, 1.06, 1);
      g.add(strap);
    };
    mk("patch-pirate", (g) => {
      patchBase(g);
      const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.044, 0.044, 0.016, 18), darkMat);
      disc.rotation.x = Math.PI / 2;
      disc.position.set(0.047, 0.086, 0.118);
      g.add(disc);
    });
    mk("patch-skull", (g) => {
      patchBase(g);
      const skull = new THREE.Mesh(new THREE.SphereGeometry(0.046, 14, 10), darkMat);
      skull.position.set(0.047, 0.1, 0.1);
      skull.scale.set(1, 1.12, 0.45);
      g.add(skull);
    });
    mk("patch-star", (g) => {
      patchBase(g);
      const shape = new THREE.Shape();
      for (let k = 0; k < 10; k++) {
        const r = k % 2 === 0 ? 0.052 : 0.024;
        const a = (k / 10) * Math.PI * 2 - Math.PI / 2;
        if (k === 0) shape.moveTo(Math.cos(a) * r, Math.sin(a) * r);
        else shape.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      }
      shape.closePath();
      const star = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: 0.014, bevelEnabled: false }), darkMat);
      star.position.set(0.047, 0.086, 0.116);
      g.add(star);
    });
    mk("patch-flame", (g) => {
      patchBase(g);
      const flame = new THREE.Mesh(new THREE.ConeGeometry(0.04, 0.11, 12), darkMat);
      flame.position.set(0.047, 0.1, 0.116);
      flame.scale.z = 0.4;
      flame.rotation.z = -0.18;
      g.add(flame);
    });
    mk("patch-gold", (g) => {
      patchBase(g);
      const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.046, 0.046, 0.02, 22), darkMat);
      disc.rotation.x = Math.PI / 2;
      disc.position.set(0.047, 0.1, 0.1);
      const gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.02), darkMat);
      gem.position.set(0.047, 0.086, 0.134);
      g.add(disc, gem);
    });
    // Hats are OUR geometry now, one attached group per silhouette:
    // dome + brim overlap at the forehead (brim root buried in the
    // dome, shade line well above the eyes). The model's own cap is
    // hidden always — its brim sat at eye level (y≈1.74 on the mesh),
    // covering the eyes and reading as a floating shade.
    // "helmet-none" shows no hat at all, just the hairstyle.
    const hatMat = new THREE.MeshStandardMaterial({ color: "#1d4ed8", roughness: 0.6, side: THREE.DoubleSide });
    this.mats.set("__hatAcc", hatMat);
    const hatAccentMat = new THREE.MeshStandardMaterial({ color: "#f8fafc", roughness: 0.6, side: THREE.DoubleSide });
    this.mats.set("__hatAccent", hatAccentMat);
    // Brim: flattened half-disc whose root overlaps the dome front.
    const brimMesh = (w: number, len: number, y: number, dir: 1 | -1, tilt = 0.1) => {
      const brim = new THREE.Mesh(new THREE.CylinderGeometry(w, w, 0.011, 26, 1, false, 0, Math.PI), hatMat);
      // Local +X is the shade's length axis (rotated to ±Z world);
      // root sits at z=±0.072, buried inside the dome front so the
      // shade grows out of the crown (accent-white read as a floating
      // line across the forehead).
      brim.scale.set(len / w, 1, 1);
      brim.position.set(0, y, dir * 0.072);
      brim.rotation.order = "YXZ";
      brim.rotation.y = dir === 1 ? -Math.PI / 2 : Math.PI / 2;
      brim.rotation.x = dir * tilt;
      return brim;
    };
    const domeMesh = (r: number, y: number, squash = 0.82, cover = 0.62) => {
      const dome = new THREE.Mesh(
        new THREE.SphereGeometry(r, 26, 16, 0, Math.PI * 2, 0, Math.PI * cover), hatMat);
      // Skull centre is z≈+0.02 (face plane z≈0.13, back z≈-0.09);
      // domes centred behind it swallowed the forehead.
      dome.position.set(0, y, 0.018);
      dome.scale.set(0.97, squash, 1.12);
      return dome;
    };
    const buttonMesh = (y: number) => {
      const btn = new THREE.Mesh(new THREE.SphereGeometry(0.016, 12, 8), hatAccentMat);
      btn.position.set(0, y, 0.018);
      btn.scale.y = 0.6;
      return btn;
    };
    // Baseball cap (all cap-* items): crown + curved shade + button.
    mk("hat-cap", (g) => {
      // Rim at y≈0.127 — above the brows (y≈0.10), on the forehead.
      g.add(domeMesh(0.1, 0.142, 0.78, 0.56));
      g.add(brimMesh(0.086, 0.115, 0.13, 1, 0.16));
      g.add(buttonMesh(0.222));
      const band = new THREE.Mesh(new THREE.TorusGeometry(0.094, 0.008, 8, 30), hatAccentMat);
      band.position.set(0, 0.132, 0.018);
      band.rotation.x = Math.PI / 2;
      band.scale.set(0.97, 1.12, 1);
      g.add(band);
    });
    // Batting helmet (helmet-* items): hard shell lower over the
    // ears, short shade, ridge down the middle.
    mk("hat-helmet", (g) => {
      // Shell rim y≈0.105 just above the brows, 8 mm proud of the
      // skull at the sides — a helmet, not a bucket over the head.
      g.add(domeMesh(0.103, 0.136, 0.82, 0.62));
      g.add(brimMesh(0.084, 0.105, 0.12, 1, 0.14));
      const ridge = new THREE.Mesh(new THREE.CapsuleGeometry(0.009, 0.06, 4, 10), hatAccentMat);
      ridge.position.set(0, 0.214, 0.018);
      ridge.rotation.x = Math.PI / 2;
      ridge.scale.set(0.7, 1, 0.55);
      g.add(ridge);
      for (const side of [-1, 1]) {
        const ear = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.044, 0.016, 18), hatMat);
        ear.rotation.z = Math.PI / 2;
        ear.position.set(side * 0.096, 0.072, 0.008);
        g.add(ear);
      }
    });
    mk("hat-earflap", (g) => {
      g.add(domeMesh(0.103, 0.136, 0.82, 0.62));
      g.add(brimMesh(0.084, 0.105, 0.12, 1, 0.14));
      for (const side of [-1, 1]) {
        const flap = new THREE.Mesh(new THREE.CylinderGeometry(0.054, 0.06, 0.018, 18), hatMat);
        flap.rotation.z = Math.PI / 2;
        flap.position.set(side * 0.098, 0.06, 0.006);
        g.add(flap);
      }
      const guard = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.1, 0.11), hatAccentMat);
      guard.position.set(0.104, 0.015, 0.045);
      guard.rotation.z = 0.08;
      g.add(guard);
    });
    mk("hat-backwards", (g) => {
      g.add(domeMesh(0.1, 0.142, 0.78, 0.56));
      g.add(brimMesh(0.086, 0.115, 0.128, -1, -0.06));
      g.add(buttonMesh(0.222));
      const strap = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.03, 0.018), hatAccentMat);
      strap.position.set(0, 0.14, 0.12);
      strap.rotation.x = -0.18;
      g.add(strap);
    });
    mk("hat-visor", (g) => {
      const band = new THREE.Mesh(
        new THREE.CylinderGeometry(0.098, 0.102, 0.05, 26, 1, true), hatMat);
      band.position.set(0, 0.148, 0.018);
      band.scale.set(0.97, 1, 1.12);
      g.add(band);
      g.add(brimMesh(0.088, 0.12, 0.13, 1, 0.16));
    });
    mk("hat-mascot", (g) => {
      g.add(domeMesh(0.103, 0.136, 0.82, 0.62));
      g.add(brimMesh(0.084, 0.105, 0.12, 1, 0.14));
      for (const side of [-1, 1]) {
        const ear = new THREE.Mesh(new THREE.SphereGeometry(0.042, 14, 10), hatAccentMat);
        ear.position.set(side * 0.08, 0.232, 0.01);
        ear.scale.set(1, 1.3, 0.55);
        g.add(ear);
        const inner = new THREE.Mesh(new THREE.SphereGeometry(0.024, 12, 9), hatMat);
        inner.position.set(side * 0.08, 0.232, 0.032);
        inner.scale.set(1, 1.3, 0.4);
        g.add(inner);
      }
      const tuft = new THREE.Mesh(new THREE.CapsuleGeometry(0.018, 0.06, 4, 8), hatAccentMat);
      tuft.position.set(0, 0.258, 0.018);
      tuft.rotation.z = 0.35;
      g.add(tuft);
    });
    mk("hat-beanie", (g) => {
      g.add(domeMesh(0.102, 0.138, 0.84, 0.62));
      const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.104, 0.042, 26, 1, true), hatAccentMat);
      cuff.position.set(0, 0.126, 0.018);
      cuff.scale.set(0.97, 1, 1.12);
      g.add(cuff);
      const pom = new THREE.Mesh(new THREE.SphereGeometry(0.03, 14, 10), hatAccentMat);
      pom.position.set(0, 0.23, 0.018);
      g.add(pom);
    });
    mk("hat-bucket", (g) => {
      const crown = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.1, 0.095, 26, 1, true), hatMat);
      crown.position.set(0, 0.17, 0.018);
      crown.scale.set(0.97, 1, 1.12);
      const top = new THREE.Mesh(new THREE.CircleGeometry(0.09, 26), hatMat);
      top.rotation.x = -Math.PI / 2;
      top.position.set(0, 0.218, 0.018);
      top.scale.set(0.97, 1.12, 1);
      const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.15, 0.04, 26, 1, true), hatMat);
      brim.position.set(0, 0.128, 0.018);
      brim.scale.set(0.97, 1, 1.12);
      const band = new THREE.Mesh(new THREE.TorusGeometry(0.099, 0.009, 8, 30), hatAccentMat);
      band.position.set(0, 0.132, 0.018);
      band.rotation.x = Math.PI / 2;
      band.scale.set(0.97, 1.12, 1);
      g.add(crown, top, brim, band);
    });
    mk("hat-cowboy", (g) => {
      const crown = domeMesh(0.096, 0.15, 0.95, 0.6);
      g.add(crown);
      const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.165, 0.175, 0.011, 30), hatMat);
      brim.position.set(0, 0.136, 0.018);
      brim.scale.set(1, 1, 1.12);
      brim.rotation.x = 0.04;
      const band = new THREE.Mesh(new THREE.TorusGeometry(0.094, 0.012, 8, 30), hatAccentMat);
      band.position.set(0, 0.144, 0.018);
      band.rotation.x = Math.PI / 2;
      band.scale.set(0.97, 1.12, 1);
      g.add(brim, band);
    });
    mk("hat-headband", (g) => {
      const band = new THREE.Mesh(new THREE.CylinderGeometry(0.099, 0.102, 0.04, 26, 1, true), hatMat);
      band.position.set(0, 0.146, 0.018);
      band.scale.set(0.97, 1, 1.12);
      const knot = new THREE.Mesh(new THREE.SphereGeometry(0.019, 12, 9), hatAccentMat);
      knot.position.set(0.092, 0.146, -0.04);
      const tail = new THREE.Mesh(new THREE.CapsuleGeometry(0.011, 0.07, 4, 8), hatMat);
      tail.position.set(0.102, 0.098, -0.052);
      tail.rotation.z = 0.3;
      g.add(band, knot, tail);
    });
    // Hair, facial hair and eyewear were modelled oversized for the
    // old cartoon head; shrink them onto the real skull (half-width
    // 0.086, top y≈0.20, face plane z≈0.13).
    for (const [id, g] of this.accessories) {
      if (id.startsWith("hair-")) { g.scale.set(0.86, 0.93, 0.9); g.position.set(0, 0.014, 0.01); }
      else if (id.startsWith("fh-")) { g.scale.set(0.82, 0.92, 0.9); g.position.set(0, 0.006, 0.008); }
      else if (id.startsWith("glasses-") || id.startsWith("patch-")) {
        g.scale.set(0.88, 0.96, 0.96); g.position.set(0, 0.004, 0.002);
      }
    }
    // Belt + collar: hard visual breaks between jersey/pants and
    // torso/head, so the body reads as segments, not one egg.
    const beltMat = new THREE.MeshStandardMaterial({ color: "#1d4ed8", roughness: 0.7 });
    this.mats.set("__beltAcc", beltMat);
    const hipsBone = this.bones.get("Hips");
    if (hipsBone) {
      const belt = new THREE.Mesh(
        new THREE.CylinderGeometry(0.182, 0.194, 0.078, 24, 1, true), beltMat);
      belt.scale.set(1, 1, 0.76);
      belt.position.y = 0.035;
      hipsBone.add(belt);
      const buckle = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.05, 0.02),
        new THREE.MeshStandardMaterial({ color: "#f5c542", roughness: 0.35, metalness: 0.5 }));
      buckle.position.set(0, 0.035, 0.145);
      hipsBone.add(buckle);
    }
    const chestBoneForCollar = this.bones.get("Chest");
    if (chestBoneForCollar) {
      const collar = new THREE.Mesh(new THREE.TorusGeometry(0.104, 0.03, 10, 24), beltMat);
      collar.rotation.x = Math.PI / 2;
      collar.scale.set(1, 0.8, 1);
      collar.position.y = 0.165;
      chestBoneForCollar.add(collar);
    }
    // Back number + nameplate, curved flush onto the jersey back.
    const chest = this.bones.get("Chest");
    if (chest) {
      this.numberMat = new THREE.MeshStandardMaterial({
        transparent: true, roughness: 0.85, alphaTest: 0.04,
        polygonOffset: true, polygonOffsetFactor: -2,
      });
      const num = new THREE.Mesh(curvedPlane(0.3, 0.28, -1.35, -0.75), this.numberMat);
      // Squash the number onto the chibi torso so name/number stay
      // on the jersey, not over the head/hips.
      num.scale.set(1, 0.72, 1);
      num.position.set(0, 0.015, -0.128);
      num.rotation.y = Math.PI;
      chest.add(num);
      // Sponsor chest patch (front), same bone, curved onto the chest
      // (front surface z≈0.118 at patch height; old plane floated 3 cm).
      const chestPatch = this.sponsorPlane(0.2, 0.08, -1.4);
      chestPatch.scale.set(1, 0.8, 1);
      chestPatch.position.set(0, 0.025, 0.138);
      chest.add(chestPatch);
    }
    // Sponsor sleeve patch on the front (left) upper arm, facing out.
    const upperArmL = this.bones.get("UpperArm_L");
    if (upperArmL) {
      const sleeve = this.sponsorPlane(0.1, 0.065, -3);
      sleeve.scale.setScalar(0.85);
      sleeve.position.set(0.06, -0.09, 0);
      sleeve.rotation.y = Math.PI / 2;
      upperArmL.add(sleeve);
    }
    // Sponsor helmet sticker on the side of the head.
    const sticker = this.sponsorPlane(0.07, 0.045, -4);
    sticker.position.set(0.102, 0.165, 0.018);
    sticker.rotation.y = Math.PI / 2;
    head.add(sticker);
    // Wristbands: short cylinders around each forearm near the wrist.
    for (const side of ["L", "R"] as const) {
      const lower = this.bones.get(`LowerArm_${side}` as BoneName);
      if (!lower) continue;
      // Forearm vector after the chibi segment remap (×0.8).
      const dir = new THREE.Vector3(side === "L" ? 0.139 : -0.139, -0.166, 0);
      const band = new THREE.Mesh(
        new THREE.CylinderGeometry(0.058, 0.061, 0.07, 18), this.wristbandMat);
      band.position.copy(dir.clone().multiplyScalar(0.74));
      band.quaternion.setFromUnitVectors(UP, dir.clone().normalize());
      band.visible = false;
      lower.add(band);
      this.wristbandMeshes.push(band);
    }
  }

  private sponsorPlane(w: number, h: number, bend = -1.4): THREE.Mesh {
    const mat = new THREE.MeshStandardMaterial({
      transparent: true, roughness: 0.85, alphaTest: 0.04,
      polygonOffset: true, polygonOffsetFactor: -2,
    });
    const mesh = new THREE.Mesh(curvedPlane(w, h, bend, 0), mat);
    mesh.visible = false;
    this.sponsorMats.push(mat);
    this.sponsorMeshes.push(mesh);
    return mesh;
  }

  /** Pattern texture on a model material (cached; colour goes white so
   *  the canvas design carries base + accent). */
  private applyPattern(
    matName: string, pattern: string, base: string, accent: string, repeat: number,
  ) {
    const mat = this.mats.get(matName);
    if (!mat) return;
    const key = `${pattern}|${base}|${accent}|${repeat}`;
    let tex = this.texCache.get(key);
    if (!tex) {
      tex = patternTexture(pattern, base, accent);
      tex.repeat.set(repeat, repeat);
      this.texCache.set(key, tex);
    }
    mat.map = tex;
    mat.color.set("#ffffff");
    mat.needsUpdate = true;
  }

  setLook(look: Look, front: boolean) {
    if (!this.ready) {
      this.pendingLook = { look, front };
      return;
    }
    const set = (name: string, color: string) => this.mats.get(name)?.color.set(color);
    set("Skin_1", look.skin);
    // Painted human face for the equipped expression, in the chosen
    // skin tone with brows in the hair colour (pitcher: locked-in).
    const face = this.mats.get("Face_H");
    if (face) {
      const faceId = this.isPitcher ? "face-focus" : look.face;
      const key = `face|${faceId}|${look.skin}|${look.hairColor}`;
      let tex = this.texCache.get(key);
      if (!tex) {
        tex = faceTexture(faceId, look.skin, look.hairColor);
        this.texCache.set(key, tex);
      }
      face.map = tex;
      face.color.set("#ffffff");
      face.needsUpdate = true;
    }
    set("Hair_Brown", look.hairColor);
    set("__hairAcc", look.hairColor);
    // Kit designs are canvas pattern textures on the model's materials
    // (its UVs run large, hence the small repeats); sleeves/socks stay
    // solid accent so the design reads on torso and legs.
    this.applyPattern("Kit_White", look.jerseyPattern, look.jersey, look.jerseyAccent, 0.055);
    // Compression sleeves carry their own design on the sleeve material.
    if (this.isPitcher) {
      set("Kit_Navy", look.jerseyAccent);
      const kitNavy = this.mats.get("Kit_Navy");
      if (kitNavy) { kitNavy.map = null; kitNavy.needsUpdate = true; }
    } else {
      this.applyPattern("Kit_Navy", look.sleevesPattern, look.sleeves, look.sleevesAccent, 0.3);
    }
    this.applyPattern("Kit_Grey", look.pantsPattern, look.pants, look.pantsAccent, 0.085);
    set("Sock_Navy", look.pantsAccent === look.pants ? look.jerseyAccent : look.pantsAccent);
    this.applyPattern("Cleat_Black", look.cleatsPattern, look.cleats, look.cleatsAccent, 0.55);
    this.applyPattern("Cap_Navy", look.helmetPattern, look.helmet, look.helmetAccent, 0.13);
    set("Bat_Wood", look.bat);
    // Wristbands
    const bandsOn = !this.isPitcher && look.wristbands !== "transparent";
    for (const band of this.wristbandMeshes) band.visible = bandsOn;
    if (bandsOn) {
      const key = `band|${look.wristbandsPattern}|${look.wristbands}|${look.wristbandsAccent}`;
      let tex = this.texCache.get(key);
      if (!tex) {
        tex = patternTexture(look.wristbandsPattern, look.wristbands, look.wristbandsAccent);
        tex.repeat.set(3, 1);
        this.texCache.set(key, tex);
      }
      this.wristbandMat.map = tex;
      this.wristbandMat.color.set("#ffffff");
      this.wristbandMat.needsUpdate = true;
    }
    // Sponsor patches: chest, sleeve, helmet sticker.
    const brand = this.isPitcher ? undefined : brandById(look.sponsor);
    for (const mesh of this.sponsorMeshes) mesh.visible = !!brand;
    if (brand) {
      const key = `sponsor|${brand.id}`;
      let tex = this.texCache.get(key);
      if (!tex) {
        tex = canvasTexture(512, 192, (c) => {
          c.clearRect(0, 0, 512, 192);
          drawBrandPanel(c, brand, 4, 4, 504, 184);
        });
        this.texCache.set(key, tex);
      }
      for (const mat of this.sponsorMats) {
        mat.map = tex;
        mat.needsUpdate = true;
      }
    }
    // The model's skinned bat is hidden: the renderer draws its own bat
    // anchored to the grip point, so the knob sits under the bottom
    // hand and the barrel follows batDir exactly.
    const batMat = this.mats.get("Bat_Wood");
    if (batMat) batMat.visible = false;
    // Hair vs hat: our own hat geometry (dome + attached shade)
    // replaces the model's cap, whose brim sat over the eyes.
    // A batting helmet covers the hairstyle completely; caps hide
    // top styles but long/ponytail/mullet/braids/afro/dreads/shag
    // still show under them. No-hat, visor and headband show the
    // full hairstyle — that is how you preview hair in the shop.
    const hat = this.isPitcher ? "cap-team" : look.helmetStyle;
    const fullHelmet = hat.startsWith("helmet-") && hat !== "helmet-none";
    const openHat = hat === "helmet-none" || hat === "cap-visor" || hat === "hat-headband";
    const underCap = ["hair-long", "hair-ponytail", "hair-mullet", "hair-braids", "hair-afro", "hair-dreads", "hair-shag"].includes(look.hairStyle);
    const hairShows = !this.isPitcher && look.hairStyle !== "hair-bald" &&
      (openHat || (!fullHelmet && underCap));
    const hairMat = this.mats.get("Hair_Brown");
    if (hairMat) hairMat.visible = look.hairStyle !== "hair-bald" && !fullHelmet && !this.isPitcher;
    // Model cap always hidden: replaced by attached hat geometry.
    const capMat = this.mats.get("Cap_Navy");
    if (capMat) capMat.visible = false;
    // Hat design texture on the accessory material + accent colour.
    const hatAcc = this.mats.get("__hatAcc");
    if (hatAcc) {
      if (look.helmetPattern === "stripe" || look.helmetPattern === "solid") {
        hatAcc.map = null;
        hatAcc.color.set(look.helmet === "transparent" ? "#1d4ed8" : look.helmet);
      } else {
        const key = `hat|${look.helmetPattern}|${look.helmet}|${look.helmetAccent}`;
        let tex = this.texCache.get(key);
        if (!tex) {
          tex = patternTexture(look.helmetPattern, look.helmet, look.helmetAccent);
          tex.repeat.set(2, 1);
          this.texCache.set(key, tex);
        }
        hatAcc.map = tex;
        hatAcc.color.set("#ffffff");
      }
      hatAcc.needsUpdate = true;
    }
    set("__hatAccent", look.helmetAccent);
    set("__beltAcc", look.jerseyAccent);
    set("__skinShade", look.skin);
    const skinShade = this.mats.get("__skinShade");
    if (skinShade) skinShade.color.multiplyScalar(0.82);
    const hatOverlay = this.isPitcher ? "hat-cap"
      : hat === "helmet-none" ? ""
      : hat === "cap-backwards" ? "hat-backwards"
      : hat === "cap-visor" ? "hat-visor"
      : hat === "helmet-earflap" ? "hat-earflap"
      : hat === "helmet-mascot" ? "hat-mascot"
      : hat === "hat-beanie" ? "hat-beanie"
      : hat === "hat-bucket" ? "hat-bucket"
      : hat === "hat-cowboy" ? "hat-cowboy"
      : hat === "hat-headband" ? "hat-headband"
      : fullHelmet ? "hat-helmet"
      : "hat-cap";
    for (const [id, g] of this.accessories) {
      if (id.startsWith("glasses-")) g.visible = id === look.glasses && !this.isPitcher;
      else if (id.startsWith("patch-")) g.visible = id === look.eyePatch && !this.isPitcher;
      else if (id.startsWith("hat-")) g.visible = id === hatOverlay;
      else if (id.startsWith("fh-")) g.visible = id === look.facialHair && !this.isPitcher;
      else if (id.startsWith("face-")) g.visible = id === (this.isPitcher ? "face-focus" : look.face);
      else g.visible = id === look.hairStyle && hairShows &&
        (front || openHat || underCap);
    }
    const eyewearColor: Record<string, string> = {
      "glasses-shades": "#111827", "glasses-sport": "#0ea5e9",
      "glasses-star": "#d97706", "glasses-aviator": "#b45309",
      "glasses-heart": "#ec4899", "glasses-mono": "#f59e0b",
      "glasses-neon": "#22d3ee",
      "patch-pirate": "#111827", "patch-skull": "#e2e8f0",
      "patch-star": "#1e3a8a", "patch-flame": "#ea580c", "patch-gold": "#f59e0b",
    };
    set("__darkAcc", eyewearColor[look.eyePatch] ?? eyewearColor[look.glasses] ?? "#111827");
    if (this.numberMat) {
      const text = this.isPitcher ? "34" : look.jerseyNumber;
      const name = this.isPitcher ? "" : look.nameplate;
      const fill = this.isPitcher ? "#f8fafc" : look.jerseyAccent;
      const key = `num|${name}|${text}|${fill}`;
      let tex = this.texCache.get(key);
      if (!tex) {
        tex = canvasTexture(512, 512, (c) => {
          c.clearRect(0, 0, 512, 512);
          c.textAlign = "center";
          c.textBaseline = "middle";
          c.lineJoin = "round";
          if (name) {
            // Name arched over the number, like a real jersey.
            c.font = "900 52px system-ui, sans-serif";
            const radius = 430;
            const spread = Math.min(1.15, name.length * 0.145);
            for (let i = 0; i < name.length; i++) {
              const a = name.length === 1 ? 0 : -spread / 2 + (spread * i) / (name.length - 1);
              const x = 256 + Math.sin(a) * radius;
              const y = 512 + 86 - Math.cos(a) * radius;
              c.save();
              c.translate(x, y);
              c.rotate(a);
              c.lineWidth = 10;
              c.strokeStyle = "rgba(10,16,32,0.88)";
              c.strokeText(name[i] as string, 0, 0);
              c.fillStyle = fill;
              c.fillText(name[i] as string, 0, 0);
              c.restore();
            }
          }
          c.font = `900 ${text.length > 1 ? 285 : 330}px system-ui, sans-serif`;
          c.lineWidth = 26;
          c.strokeStyle = "rgba(10,16,32,0.88)";
          const ny = name ? 348 : 262;
          c.strokeText(text, 256, ny);
          c.fillStyle = fill;
          c.fillText(text, 256, ny);
        });
        this.texCache.set(key, tex);
      }
      this.numberMat.map = tex;
      this.numberMat.needsUpdate = true;
    }
  }

  private bone(n: BoneName): THREE.Bone | undefined {
    return this.bones.get(n);
  }

  /** World wrist + elbow, for the glove-to-forearm bridge. */
  wristWorld(side: "L" | "R"): { wrist: THREE.Vector3; elbow: THREE.Vector3 } | null {
    const hand = this.bone(side === "L" ? "Hand_L" : "Hand_R");
    const elbow = this.bone(side === "L" ? "LowerArm_L" : "LowerArm_R");
    if (!hand || !elbow) return null;
    const wrist = new THREE.Vector3();
    const elb = new THREE.Vector3();
    hand.getWorldPosition(wrist);
    elbow.getWorldPosition(elb);
    return { wrist, elbow: elb };
  }

  /** Rotate a bone so its child joint points at a world-space target. */
  private aimBone(bone: THREE.Bone, child: THREE.Bone, targetWorld: THREE.Vector3) {
    bone.updateWorldMatrix(true, false);
    const rootPos = new THREE.Vector3();
    const childPos = new THREE.Vector3();
    bone.getWorldPosition(rootPos);
    child.getWorldPosition(childPos);
    const curDir = childPos.sub(rootPos).normalize();
    const wantDir = targetWorld.clone().sub(rootPos).normalize();
    if (curDir.lengthSq() < 1e-6 || wantDir.lengthSq() < 1e-6) return;
    tmpQ.setFromUnitVectors(curDir, wantDir);
    const boneWorldQ = new THREE.Quaternion();
    bone.getWorldQuaternion(boneWorldQ);
    const newWorldQ = tmpQ.multiply(boneWorldQ);
    const parentWorldQ = new THREE.Quaternion();
    bone.parent?.getWorldQuaternion(parentWorldQ);
    bone.quaternion.copy(parentWorldQ.invert().multiply(newWorldQ));
    bone.updateWorldMatrix(false, true);
  }

  /** Two-bone IK in world space; pole hints where elbow/knee bends. */
  private solveLimb(
    rootName: BoneName, midName: BoneName, endName: BoneName,
    targetLocal: THREE.Vector3, poleDirLocal: THREE.Vector3, lenKey: string,
  ) {
    const root = this.bone(rootName);
    const mid = this.bone(midName);
    const end = this.bone(endName);
    const lens = this.limbLen.get(lenKey);
    if (!root || !mid || !end || !lens) return;
    const [l1, l2] = lens;
    const scale = this.group.scale.x;
    const rootWorld = new THREE.Vector3();
    root.getWorldPosition(rootWorld);
    // Elbow/knee position from law of cosines, in group-local space.
    // The target is clamped INTO the reachable sphere first: aiming
    // the forearm at an out-of-reach target left the hand bone
    // floating short of the handle while the glove capsule rode the
    // bat — the "random hands" detach. Now hand, glove and handle
    // always agree on the same point.
    const rootLocal = this.group.worldToLocal(rootWorld.clone());
    tmpA.subVectors(targetLocal, rootLocal);
    const dist = clamp(tmpA.length(), 0.12, l1 + l2 - 0.006);
    const dir = tmpA.normalize();
    const clampedTarget = rootLocal.clone().addScaledVector(dir, dist);
    const targetWorld = this.group.localToWorld(clampedTarget);
    const a = (l1 * l1 - l2 * l2 + dist * dist) / (2 * dist);
    const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
    tmpB.copy(poleDirLocal).addScaledVector(dir, -poleDirLocal.dot(dir));
    if (tmpB.lengthSq() < 1e-6) tmpB.set(0, -1, 0);
    tmpB.normalize();
    const jointLocal = rootLocal.clone().addScaledVector(dir, a).addScaledVector(tmpB, h);
    const jointWorld = this.group.localToWorld(jointLocal);
    void scale;
    this.aimBone(root, mid, jointWorld);
    this.aimBone(mid, end, targetWorld);
  }

  /** Set a bone's world orientation (converted to local). */
  private setWorldQuat(bone: THREE.Bone, worldQ: THREE.Quaternion) {
    bone.updateWorldMatrix(true, false);
    const parentWorldQ = new THREE.Quaternion();
    bone.parent?.getWorldQuaternion(parentWorldQ);
    bone.quaternion.copy(parentWorldQ.invert().multiply(worldQ));
    bone.updateWorldMatrix(false, true);
  }

  pose(pRaw: JointPose) {
    if (!this.ready) return;
    const p = chibiPose(pRaw, this.isPitcher);
    // Reset to rest, then pose from targets.
    for (const b of this.bones.values()) b.quaternion.identity();
    // Batter's model hands are hidden (collapsed): the sculpted
    // batting gloves on the handle ARE his hands. The flat skin
    // hands used to poke out of the gloves twisted — the "floating
    // gloves / flipped hand" read. Pitcher keeps his hands.
    if (!this.isPitcher) {
      for (const n of ["Hand_L", "Hand_R"] as BoneName[]) {
        const hb = this.bone(n);
        if (hb) hb.scale.setScalar(0.001);
      }
    }
    const hips = this.bone("Hips");
    if (!hips) return;
    hips.position.copy(p.pelvis);

    const facingVec = new THREE.Vector3(Math.cos(p.facing), 0, Math.sin(p.facing));
    const yaw = Math.atan2(facingVec.x, facingVec.z);
    const spine = p.chest.clone().sub(p.pelvis);
    const lean = Math.atan2(spine.clone().setY(0).dot(facingVec), Math.max(0.05, spine.y));
    const roll = Math.atan2(
      spine.clone().setY(0).dot(new THREE.Vector3(facingVec.z, 0, -facingVec.x)),
      Math.max(0.05, spine.y),
    );
    const torsoQ = (pitchShare: number, rollShare: number) =>
      new THREE.Quaternion().setFromEuler(new THREE.Euler(lean * pitchShare, 0, -roll * rollShare));
    hips.quaternion.setFromEuler(new THREE.Euler(0, yaw, 0)).multiply(torsoQ(0.45, 0.5));
    const spineBone = this.bone("Spine");
    const chestBone = this.bone("Chest");
    // Shoulder-hip separation rides on spine+chest yaw.
    if (spineBone) spineBone.quaternion.setFromEuler(
      new THREE.Euler(lean * 0.3, p.torsoTwist * 0.45, -roll * 0.3, "YXZ"));
    if (chestBone) chestBone.quaternion.setFromEuler(
      new THREE.Euler(lean * 0.35, p.torsoTwist * 0.55, -roll * 0.3, "YXZ"));
    this.group.updateMatrixWorld(true);

    // Head tracks the look direction relative to the torso: chin
    // over the front shoulder, gaze at the pitcher, then tracking
    // the ball in. World head yaw = hips yaw + torso twist + neck/
    // head local yaw, so local yaw = lookYaw - yaw - twist. (This
    // was negated, which turned the face AWAY from the target —
    // in the stance he stared back at the catcher/camera instead
    // of at the pitcher.)
    const neck = this.bone("Neck");
    const head = this.bone("Head");
    const lookYaw = Math.atan2(p.headLook.x, p.headLook.z);
    let relYaw = lookYaw - yaw - p.torsoTwist;
    while (relYaw > Math.PI) relYaw -= Math.PI * 2;
    while (relYaw < -Math.PI) relYaw += Math.PI * 2;
    const headPitch = clamp(-p.headLook.y * 0.45, -0.4, 0.45);
    const neckYaw = clamp(relYaw, -1.5, 1.5);
    if (neck) neck.quaternion.setFromEuler(new THREE.Euler(headPitch * 0.4, neckYaw * 0.38, 0));
    if (head) head.quaternion.setFromEuler(new THREE.Euler(headPitch * 0.6, neckYaw * 0.62, 0));
    this.group.updateMatrixWorld(true);

    // Legs: feet on their marks, knees toward facing. The foot
    // bone sits 0.09 above the sole in the model, so a planted
    // foot (y=0) puts the sole exactly on the group ground plane
    // (dirt / podium / mound — see GROUND_Y/PODIUM_Y/MOUND_Y).
    const kneePole = facingVec.clone().add(new THREE.Vector3(0, -0.25, 0));
    this.solveLimb("UpperLeg_L", "LowerLeg_L", "Foot_L",
      p.footL.clone().add(new THREE.Vector3(0, 0.102, 0)), kneePole, "legL");
    this.solveLimb("UpperLeg_R", "LowerLeg_R", "Foot_R",
      p.footR.clone().add(new THREE.Vector3(0, 0.102, 0)), kneePole, "legR");
    for (const [footName, footPos, footYaw] of [
      ["Foot_L", p.footL, p.footYawL],
      ["Foot_R", p.footR, p.footYawR],
    ] as [BoneName, THREE.Vector3, number][]) {
      const foot = this.bone(footName);
      if (!foot) continue;
      const toeDown = footPos.y > 0.03 ? 0.55 : 0;
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(toeDown, footYaw, 0, "YXZ"));
      // Foot yaw is in group space; group has no rotation, scale only.
      const groupQ = new THREE.Quaternion();
      this.group.getWorldQuaternion(groupQ);
      this.setWorldQuat(foot, groupQ.multiply(q));
    }

    // Arms: hands stacked on the handle the way a hitter actually
    // holds a bat — LEAD hand at the bottom by the knob (left hand
    // for a right-handed batter, right hand for a left-handed one),
    // rear hand directly on top of it, knuckles aligned, no gap and
    // no crossed wrists. The lead arm wraps across the FRONT of the
    // body to reach the knob; the rear arm stays bent, elbow down.
    // The IK target is the WRIST, which
    // sits off the handle axis toward the elbows (palm centre on the
    // tape, wrist ~7 cm back) — putting the wrist bone itself on the
    // handle was what folded the rear elbow double and stretched the
    // front arm past its reach into the "not anatomically possible"
    // pose. Palm centres: bottom hand 10 cm up from the knob, top
    // hand one hand-width above it.
    let handL = p.handL.clone();
    let handR = p.handR.clone();
    let palmL: THREE.Vector3 | null = null;
    let palmR: THREE.Vector3 | null = null;
    if (p.grip && p.batDir) {
      const dir = p.batDir.clone().normalize();
      const palmLead = p.grip.clone().addScaledVector(dir, 0.1);
      const palmRear = p.grip.clone().addScaledVector(dir, 0.225);
      palmL = p.lead === "L" ? palmLead : palmRear;
      palmR = p.lead === "L" ? palmRear : palmLead;
      const wristBack = wristOffsetDir(dir).multiplyScalar(0.072);
      handL = palmL.clone().add(wristBack);
      handR = palmR.clone().add(wristBack);
    }
    // Elbows relaxed and down: front elbow pointing down toward the
    // pitcher side, rear elbow down and behind the back — never
    // jammed up by the ear or chicken-winged out. Poles are in the
    // facing frame so they stay anatomical through the swing.
    const side = new THREE.Vector3(facingVec.z, 0, -facingVec.x); // toward pitcher side
    // Lead elbow points down and slightly toward the pitcher (arm
    // wrapped across the front); rear elbow down and behind the back.
    const leadPole = new THREE.Vector3(0, -1, 0)
      .addScaledVector(side, 0.55)
      .addScaledVector(facingVec, -0.15);
    const rearPole = new THREE.Vector3(0, -1, 0)
      .addScaledVector(side, -0.45)
      .addScaledVector(facingVec, -0.55);
    let elbowPoleL = p.lead === "L" ? leadPole : rearPole;
    let elbowPoleR = p.lead === "L" ? rearPole : leadPole;
    if (!p.grip) {
      // Pitcher: glove elbow down and toward the plate, throwing
      // elbow up and back through the arm circle — the generic
      // batter poles folded the throwing arm across the body.
      const glovePole = new THREE.Vector3(0, -1, 0).addScaledVector(facingVec, 0.5);
      const throwPole = new THREE.Vector3(0, 0.55, 0)
        .addScaledVector(facingVec, -0.75)
        .addScaledVector(side, p.lead === "L" ? -0.35 : 0.35);
      elbowPoleL = p.lead === "L" ? glovePole : throwPole;
      elbowPoleR = p.lead === "L" ? throwPole : glovePole;
    }
    this.solveLimb("UpperArm_L", "LowerArm_L", "Hand_L", handL, elbowPoleL, "armL");
    this.solveLimb("UpperArm_R", "LowerArm_R", "Hand_R", handR, elbowPoleR, "armR");

    if (p.grip && p.batDir && palmL && palmR) {
      // Wrap both hands around the handle with neutral wrists: fingers
      // point back toward the body across the handle, palms facing
      // each other along the bat (left palm up-bat, right palm
      // down-bat). The batting-glove capsules drawn on the handle
      // (Renderer) complete the grip read.
      const dir = p.batDir.clone().normalize();
      const groupQ = new THREE.Quaternion();
      this.group.getWorldQuaternion(groupQ);
      const orient = (
        boneName: BoneName, _palm: THREE.Vector3, palmNormal: THREE.Vector3,
        localFinger: THREE.Vector3,
      ) => {
        const bone = this.bone(boneName);
        if (!bone) return;
        // Finger direction from a STABLE reference (the facing frame,
        // which rotates smoothly through the swing). The old
        // palm-to-chest vector flipped sign as the hands crossed the
        // chest plane mid-swing, twisting the hands randomly.
        const fingerRef = facingVec.clone().multiplyScalar(-1).add(new THREE.Vector3(0, -0.4, 0));
        fingerRef.addScaledVector(dir, -fingerRef.dot(dir));
        if (fingerRef.lengthSq() < 1e-5) fingerRef.set(0, -1, 0).addScaledVector(dir, dir.y);
        const finger = fingerRef.normalize();
        const localNormal = new THREE.Vector3(0, 0, -1);
        const localThird = new THREE.Vector3().crossVectors(localFinger, localNormal);
        const worldThird = new THREE.Vector3().crossVectors(finger, palmNormal);
        const localBasis = new THREE.Matrix4().makeBasis(localFinger, localThird, localNormal);
        const worldBasis = new THREE.Matrix4().makeBasis(finger, worldThird, palmNormal);
        const rot = worldBasis.multiply(localBasis.transpose());
        const q = new THREE.Quaternion().setFromRotationMatrix(rot);
        this.setWorldQuat(bone, groupQ.clone().multiply(q));
      };
      // Lead palm faces up-bat, rear palm down-bat (mirrored for LH).
      const leadNormal = dir;
      const rearNormal = dir.clone().negate();
      orient("Hand_L", palmL, p.lead === "L" ? leadNormal : rearNormal,
        new THREE.Vector3(0.64, -0.77, 0).normalize());
      orient("Hand_R", palmR, p.lead === "L" ? rearNormal : leadNormal,
        new THREE.Vector3(-0.64, -0.77, 0).normalize());
    }
    this.group.updateMatrixWorld(true);
    void tmpC;
    void tmpQ2;
  }
}

/* ------------------------------------------------------------------ */
/* Poses — joint positions in three.js space. Batter stands left of the
   plate (right-handed), pitcher local to the mound. facing is an angle
   in the XZ plane: 0 = +X (first-base side), -PI/2 = pitcher, +PI/2 =
   camera. The bat is a grip point + direction; hands derive from it.   */
/* ------------------------------------------------------------------ */

interface JointPose {
  /** Lead (bottom/knob) hand: "L" right-handed, "R" left-handed. */
  lead: "L" | "R";
  pelvis: THREE.Vector3;
  chest: THREE.Vector3;
  facing: number;
  /** Shoulder-vs-hip separation (X-factor): + coils shoulders
   *  further than hips, - opens them ahead. */
  torsoTwist: number;
  headLook: THREE.Vector3;
  footL: THREE.Vector3;
  footR: THREE.Vector3;
  footYawL: number;
  footYawR: number;
  grip: THREE.Vector3 | null;
  batDir: THREE.Vector3 | null;
  handL: THREE.Vector3;
  handR: THREE.Vector3;
}

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** Compress an authored pose (adult proportions, the space every
 *  keyframe/spline/sanitize guard was tuned in) into chibi space
 *  matching the remapped skeleton: pelvis/chest drop, stance and
 *  stride narrow around the character anchor, grip/hands drop
 *  less so the barrel still reaches the zone, and foot lifts
 *  shrink. Foot y is clamped at 0 — the swing spline's Hermite
 *  tangents could dip a planted foot below the dirt between keys
 *  ("feet going into the ground"); a planted sole now rests
 *  exactly on the ground plane in every pose and mode. */
function chibiPose(p: JointPose, isPitcher: boolean): JointPose {
  const anchorX = isPitcher ? 0 : Math.sign(p.pelvis.x || -1) * 0.95;
  const xz = isPitcher ? POSE_XZ_PITCHER : POSE_XZ_BATTER;
  const bodyY = isPitcher ? POSE_Y_BODY_PITCHER : POSE_Y_BODY_BATTER;
  const body = (v: THREE.Vector3) =>
    V(anchorX + (v.x - anchorX) * xz, v.y * bodyY, v.z * xz);
  const hand = (v: THREE.Vector3) =>
    V(anchorX + (v.x - anchorX) * xz, v.y * POSE_Y_HAND, v.z * xz);
  const foot = (v: THREE.Vector3) =>
    V(anchorX + (v.x - anchorX) * xz, Math.max(0, v.y) * POSE_Y_FOOT, v.z * xz);
  return {
    ...p,
    pelvis: body(p.pelvis),
    chest: body(p.chest),
    footL: foot(p.footL),
    footR: foot(p.footR),
    grip: p.grip ? hand(p.grip) : null,
    handL: hand(p.handL),
    handR: hand(p.handR),
  };
}

/** Grip point in chibi local space (what pose() uses), so the
 *  renderer anchors bat + gloves exactly where the hands are. */
function chibiGripLocal(grip: THREE.Vector3, batterHand: "R" | "L"): THREE.Vector3 {
  const anchorX = (batterHand === "L" ? 1 : -1) * 0.95;
  return V(
    anchorX + (grip.x - anchorX) * POSE_XZ_BATTER,
    grip.y * POSE_Y_HAND,
    grip.z * POSE_XZ_BATTER,
  );
}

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
  const wristBack = wristOffsetDir(dir).multiplyScalar(0.072);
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
      [grip.clone().addScaledVector(dir, 0.1).add(wristBack), leadShoulder, 0.22],
      [grip.clone().addScaledVector(dir, 0.225).add(wristBack), rearShoulder, 0.16],
    ];
    for (const [wrist, shoulder, minDist] of checks) {
      const delta = wrist.sub(shoulder);
      const dist = delta.length();
      if (dist > 0.58) {
        grip.addScaledVector(delta.normalize(), -(dist - 0.58) * 0.85);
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

// Real batting stance (right-handed, left of the plate): feet about
// shoulder-width apart in the box with toes pointing at the opposite
// box (+x), knees bent in an athletic crouch, hips hinged, chest
// side-on to the pitcher, head turned to him, hands held at rear-
// shoulder height behind the shoulder, elbows relaxed and down, and
// the barrel angled ~45° up and back over the rear shoulder — not
// upright like a flagpole, not a lunge, legs never crossed.
const B_STANCE = pose({
  pelvis: V(-0.98, 0.82, 0.02), chest: V(-0.87, 1.25, -0.01), facing: 0.02, torsoTwist: 0.12,
  footL: V(-1.0, 0, -0.31), footR: V(-0.93, 0, 0.33),
  footYawL: 1.78, footYawR: 1.62,
  // Hands together IN FRONT of the chest at rear-shoulder height:
  // the LEFT (lead) arm wraps across the front of the body to the
  // knob, the RIGHT (rear) arm stays bent with its elbow down —
  // the way a right-handed hitter actually holds the bat. (The old
  // grip sat behind the chest plane, which folded both elbows
  // backward.) Barrel angled up and back over the rear shoulder.
  grip: V(-0.58, 1.08, 0.18), batDir: V(-0.34, 0.78, 0.48),
  headLook: V(0.05, 0, -1),
});
// Idle (menu / between pitches): relaxed, bat resting back over the
// rear shoulder, hands low and loose at waist-to-chest height,
// shoulders dropped. Nobody holds a ready stance while waiting.
const B_IDLE = pose({
  pelvis: V(-0.97, 0.86, 0.02), chest: V(-0.89, 1.29, 0.0), facing: 0.14, torsoTwist: 0.05,
  footL: V(-1.0, 0, -0.29), footR: V(-0.93, 0, 0.32),
  footYawL: 1.72, footYawR: 1.58,
  grip: V(-0.60, 1.04, 0.16), batDir: V(-0.44, 0.60, 0.58),
  headLook: V(0.15, 0.02, -1),
});
// Load/coil: hips and shoulders turn in a touch, hands drift back and
// up slightly, front heel lifts, weight sinks into the back leg.
const B_LOAD = pose({
  pelvis: V(-0.99, 0.8, 0.09), chest: V(-0.89, 1.23, 0.06), facing: 0.18, torsoTwist: 0.32,
  footL: V(-1.0, 0.04, -0.31), footR: V(-0.92, 0, 0.35),
  footYawL: 1.78, footYawR: 1.62,
  grip: V(-0.60, 1.12, 0.24), batDir: V(-0.40, 0.74, 0.48),
  headLook: V(0.05, 0, -1),
});
// Stride + hip fire: front foot plants toward the pitcher, hips start
// opening while hands and barrel stay back (bat drag).
const B_STRIDE = pose({
  pelvis: V(-0.96, 0.85, 0.0), chest: V(-0.88, 1.28, 0.0), facing: 0.1, torsoTwist: 0.38,
  footL: V(-1.0, 0, -0.52), footR: V(-0.92, 0.01, 0.36),
  footYawL: 1.72, footYawR: 1.78,
  grip: V(-0.62, 1.14, 0.20), batDir: V(-0.50, 0.64, 0.48),
  headLook: V(0.03, 0, -1),
});
// Lag: hips nearly open, torso unwinding, barrel still behind the hands.
const B_LAG = pose({
  pelvis: V(-0.95, 0.86, -0.03), chest: V(-0.85, 1.29, -0.03), facing: -0.45, torsoTwist: 0.18,
  footL: V(-1.0, 0, -0.52), footR: V(-0.91, 0.05, 0.34),
  footYawL: 1.72, footYawR: 2.0,
  grip: V(-0.58, 1.10, 0.12), batDir: V(-0.46, 0.56, 0.48),
  headLook: V(0, 0, -1),
});
// Extension: arms long through the zone just after contact.
const B_EXTEND = pose({
  pelvis: V(-0.93, 0.89, -0.04), chest: V(-0.78, 1.32, -0.05), facing: -1.05, torsoTwist: 0.0,
  footL: V(-1.0, 0, -0.52), footR: V(-0.9, 0.1, 0.32),
  footYawL: 1.7, footYawR: 2.25,
  grip: V(-0.52, 1.14, -0.2), batDir: V(0.22, 0.48, -0.72),
  headLook: V(-0.2, 0.15, -1),
});
// Balanced follow-through: barrel wrapped behind the back, chest to the
// outfield, back foot up on its toe, weight fully transferred.
const B_FOLLOW = pose({
  pelvis: V(-0.92, 0.9, -0.08), chest: V(-0.84, 1.35, -0.1), facing: -1.42, torsoTwist: -0.1,
  footL: V(-1.0, 0, -0.52), footR: V(-0.88, 0.14, 0.26),
  footYawL: 1.7, footYawR: 2.5,
  grip: V(-0.88, 1.3, -0.2), batDir: V(-0.45, 0.42, -0.62),
  headLook: V(-0.45, 0.3, -1),
});
// Customize presentation: the same natural stance opened a touch
// toward the camera so the kit, sponsor patch and grip all read —
// hands at the rear shoulder, barrel up and back, no twisted wrists.
const B_PRESENT = pose({
  pelvis: V(-0.95, 0.84, 0.05), chest: V(-0.9, 1.27, 0.08), facing: 0.85, torsoTwist: 0.08,
  footL: V(-0.8, 0, -0.22), footR: V(-1.1, 0, 0.32),
  footYawL: 0.95, footYawR: 0.8,
  grip: V(-0.42, 0.98, 0.30), batDir: V(-0.58, 0.66, 0.34),
  headLook: V(0.1, 0.05, 1),
});

// Slot: hands drop and drive toward the pitcher, barrel still
// trailing behind them — the intermediate key that spreads the whip
// over two spline spans instead of one 137-degree snap.
const B_SLOT = pose({
  pelvis: V(-0.92, 0.87, -0.05), chest: V(-0.75, 1.28, -0.1), facing: -0.8, torsoTwist: 0.02,
  footL: V(-1.0, 0, -0.52), footR: V(-0.9, 0.07, 0.33),
  footYawL: 1.7, footYawR: 2.1,
  grip: V(-0.64, 1.04, -0.1), batDir: V(-0.05, 0.82, -0.42),
  headLook: V(0, -0.05, -1),
});

/** Contact pose derived from the aim oval: the barrel's sweet spot
 *  (72 cm up the bat) lands EXACTLY on the oval centre in the plate
 *  plane — the same point the ball crosses when the oval is on it —
 *  so bat visibly meets ball with no clipping through it and no
 *  whiffing through empty air beside it. Aim off the ball and the
 *  barrel passes through the oval instead, missing where you aimed. */
function contactPose(aimX: number, aimY: number): JointPose {
  const batDir = V(0.92, (aimY - 0.5) * 0.3, -0.2).normalize();
  // Barrel AXIS sits one ball-radius behind the ball centre (ball
  // crosses at z=-0.40 in three.js space): the barrel surface meets
  // the ball instead of the axis spearing through it.
  const sweet = V(aimX * 0.74, 0.55 + aimY * 0.8, -0.5);
  // Inverse chibi transform: choose the authored grip so that
  // after chibiPose compression + group scale, the barrel sweet
  // spot (0.72 up the bat, bat group length scale 1.07) lands exactly on
  // the oval centre in world space — bat visibly meets ball.
  const gripWorld = sweet.clone().addScaledVector(batDir, -0.72 * 1.07);
  const local = V(
    gripWorld.x / (BATTER_BASE * CHIBI_W),
    (gripWorld.y - GROUND_Y) / (BATTER_BASE * CHIBI_H),
    gripWorld.z / (BATTER_BASE * CHIBI_W),
  );
  const grip = V(
    -0.95 + (local.x + 0.95) / POSE_XZ_BATTER,
    local.y / POSE_Y_HAND,
    local.z / POSE_XZ_BATTER,
  );
  return pose({
    // Hips/chest open toward the pitcher and shift with the aim so
    // both wrists stay inside arm reach at contact — with the old
    // closed chest the rear wrist was 7 cm past full extension and
    // the rear hand visibly detached from the handle.
    pelvis: V(-0.9 + aimX * 0.07, 0.88, -0.08),
    chest: V(-0.68 + aimX * 0.16, 1.27 + (aimY - 0.5) * 0.08, -0.16),
    facing: -1.12, torsoTwist: 0.06,
    footL: V(-1.0, 0, -0.52), footR: V(-0.90, 0.09, 0.32),
    footYawL: 1.7, footYawR: 2.2,
    grip,
    batDir,
    headLook: V(0, -0.1, -1),
  });
}

function pointPose(dir: -1 | 0 | 1): JointPose {
  const p = mixPose(B_STANCE, B_STANCE, 0);
  p.facing = -0.25;
  p.grip = V(-0.68, 1.28, 0.08);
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
    [0.095, B_SLOT],
    [0.11, contact],
    [0.17, B_EXTEND],
    [0.3, B_FOLLOW],
    [0.46, B_FOLLOW],
    [0.62, mixPose(B_FOLLOW, stance, 0.35)],
    [0.88, stance],
  ];
  if (s >= 0.88) return stance;
  const sample = (time: number): JointPose => {
    const tt = clamp(time, 0, 0.88);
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
      const m0 = pb.clone().sub(pPrev).multiplyScalar(dtSeg / Math.max(1e-4, t1 - prev[0]));
      const m1 = pNext.clone().sub(pa).multiplyScalar(dtSeg / Math.max(1e-4, next[0] - t0));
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
      const m0 = (get(b) - get(prev[1])) * (dtSeg / Math.max(1e-4, t1 - prev[0]));
      const m1 = (get(next[1]) - get(a)) * (dtSeg / Math.max(1e-4, next[0] - t0));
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
  // then together through extension and the wrap.
  const lead = s < 0.11 ? Math.sin((s / 0.11) * Math.PI) * 0.012 : 0;
  const body = sample(s + lead);
  const bat = sample(s);
  body.grip = bat.grip;
  body.batDir = bat.batDir;
  body.handL = bat.handL;
  body.handR = bat.handR;
  // Torso clearance: hands/grip never pass through the chest during
  // the arc (right arm clipped the body, worst in test swing).
  if (body.grip && s > 0.02 && s < 0.5) {
    const dx = body.grip.x - body.chest.x;
    const dz = body.grip.z - body.chest.z;
    const d = Math.hypot(dx, dz);
    const minD = 0.43;
    if (d < minD && d > 1e-4) {
      const push = (minD - d) / d;
      body.grip = body.grip.clone();
      body.grip.x += dx * push;
      body.grip.z += dz * push;
      body.handL = body.handL.clone(); body.handL.x += dx * push; body.handL.z += dz * push;
      body.handR = body.handR.clone(); body.handR.x += dx * push; body.handR.z += dz * push;
    }
  }
  // Balanced hold: tiny settle breathing on top of the spline.
  if (s >= 0.3 && s < 0.62) {
    const settle = Math.exp(-(s - 0.3) * 6) * Math.sin((s - 0.3) * 18);
    body.pelvis.y += Math.sin(s * 5) * 0.005;
    body.chest.y += Math.sin(s * 5) * 0.007;
    if (body.batDir) { body.batDir = body.batDir.clone(); body.batDir.y += settle * 0.025; body.batDir.normalize(); }
    if (body.grip) { body.grip = body.grip.clone(); body.grip.y += settle * 0.007; }
  }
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
    const t = (i / 22) * 0.88;
    const p = sanitizePose(swingPose(t, aimX, aimY, state));
    const dir = (p.batDir ?? V(0, 1, 0)).clone().normalize();
    const grip = p.grip ?? V(0, 1, 0);
    const facingVec = V(Math.cos(p.facing), 0, Math.sin(p.facing));
    const side = V(facingVec.z, 0, -facingVec.x);
    const centre = p.chest.clone().add(V(0, 0.04, 0));
    const wristBack = wristOffsetDir(dir).multiplyScalar(0.072);
    const palmLead = grip.clone().addScaledVector(dir, 0.1);
    const palmRear = grip.clone().addScaledVector(dir, 0.225);
    const cp = chibiPose(p, false);
    const gl = chibiGripLocal(grip, "R");
    const sweetWorld = V(
      gl.x * BATTER_BASE * CHIBI_W,
      gl.y * BATTER_BASE * CHIBI_H + GROUND_Y,
      gl.z * BATTER_BASE * CHIBI_W,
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
  if (state.camera === "customize") {
    if (state.swingT >= 0) {
      // Test swing: turn from the present pose into a real stance,
      // swing the full arc, then settle back — no sword-poke snap
      // from front-facing straight into the contact pose.
      const t = state.swingT;
      const present = mixPose(B_PRESENT, B_PRESENT, 0);
      if (t < 0.24) return mixPose(present, stanceWithAim(state, 1), easeInOutCubic(t / 0.24));
      if (t < 1.12) return swingPose(((t - 0.24) / 0.88) * 0.88, 0, 0.55, state);
      return mixPose(stanceWithAim(state, 0), present, easeInOutCubic(clamp((t - 1.12) / 0.28, 0, 1)));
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
  // visibly tracks the aim oval (the original's read).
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
  // Breathing + weight shift + circular bat waggle, all fading as the
  // coil locks in. Front foot taps while waiting.
  const breathe = Math.sin(t * 2.7);
  p.pelvis.y += breathe * 0.009 * calm + Math.sin(t * 1.35) * 0.006;
  p.pelvis.z += Math.sin(t * 1.35) * 0.018 * calm;
  p.chest.y += breathe * 0.012 * calm + (state.aimY - 0.5) * 0.05;
  p.facing += Math.sin(t * 1.35) * 0.03 * calm;
  const tap = Math.max(0, Math.sin(t * 3.1)) ** 3;
  p.footL = p.footL.clone();
  p.footL.y += tap * 0.02 * calm;
  if (p.grip && p.batDir) {
    p.grip = p.grip.clone();
    p.batDir = p.batDir.clone();
    const wag = t * 3.4;
    p.grip.x += state.aimX * 0.06 + Math.sin(wag) * 0.008 * calm;
    p.grip.y += (state.aimY - 0.5) * 0.14 + Math.cos(wag * 0.9) * 0.009 * calm;
    p.batDir.x += state.aimX * 0.16 + Math.sin(wag) * 0.03 * calm;
    p.batDir.y += (state.aimY - 0.5) * 0.2 + Math.cos(wag) * 0.022 * calm;
    p.batDir.z += Math.cos(wag * 0.9) * 0.025 * calm;
    p.batDir.normalize();
  }
  return p;
}

const P_SET = pose({
  pelvis: V(0, 0.93, 0), chest: V(0, 1.39, 0.02), facing: 1.45, torsoTwist: 0,
  footL: V(-0.16, 0, 0.18), footR: V(0.14, 0, -0.05),
  footYawL: 0.15, footYawR: 1.35,
  handL: V(-0.16, 1.24, 0.36), handR: V(0.02, 1.20, 0.38),
  headLook: V(0, 0, 1),
});
// Rocker step: small step back, hands drop together, weight gathers.
const P_ROCK = pose({
  pelvis: V(0.03, 0.95, -0.14), chest: V(0.03, 1.41, -0.12), facing: 1.30, torsoTwist: -0.12,
  footL: V(-0.20, 0.10, -0.28), footR: V(0.14, 0, -0.05),
  footYawL: 0.3, footYawR: 1.35,
  handL: V(-0.12, 1.02, 0.30), handR: V(0.08, 0.98, 0.30),
  headLook: V(0, 0, 1),
});
// Leg lift balance: knee high, glove out front, ball hand hidden behind.
const P_LIFT = pose({
  pelvis: V(0.02, 0.97, -0.04), chest: V(0.02, 1.43, -0.02), facing: 1.02, torsoTwist: -0.4,
  footL: V(-0.24, 0.84, 0.34), footR: V(0.14, 0, -0.05),
  footYawL: 0.45, footYawR: 1.35,
  handL: V(-0.34, 1.38, 0.44), handR: V(0.34, 1.12, -0.34),
  headLook: V(0, 0, 1),
});
// Stride + arm cocked: front leg drives down the mound, throwing arm
// laid back in the L, glove tucked.
const P_STRIDE = pose({
  pelvis: V(0, 0.90, 0.34), chest: V(0, 1.34, 0.46), facing: 1.38, torsoTwist: -0.3,
  footL: V(-0.18, 0.06, 1.12), footR: V(0.15, 0.10, -0.22),
  footYawL: 0.1, footYawR: 1.25,
  handL: V(-0.44, 1.22, 0.62), handR: V(0.42, 1.72, 0.18),
  headLook: V(0, -0.05, 1),
});
const P_RELEASE = pose({
  pelvis: V(0, 0.89, 0.52), chest: V(0, 1.31, 0.76), facing: 1.60, torsoTwist: 0.05,
  footL: V(-0.18, 0, 1.18), footR: V(0.16, 0.28, -0.38),
  footYawL: 0.1, footYawR: 1.2,
  handL: V(-0.2, 1.14, 0.52), handR: V(0.24, 1.96, 1.02),
  headLook: V(0, -0.1, 1),
});
// Follow-through: arm whips across the body, back leg kicks up behind.
const P_FOLLOW = pose({
  pelvis: V(0, 0.88, 0.62), chest: V(-0.06, 1.26, 0.88), facing: 1.82, torsoTwist: 0.25,
  footL: V(-0.18, 0, 1.18), footR: V(0.30, 0.92, -0.58),
  footYawL: 0.1, footYawR: 1.0,
  handL: V(-0.08, 1.02, 0.66), handR: V(-0.34, 0.68, 1.08),
  headLook: V(0, 0.1, 1),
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
      const tap = Math.abs(Math.sin(cycle * Math.PI * 2)) ;
      p.handR = p.handR.clone().lerp(V(-0.14, 1.26, 0.40), tap * 0.85);
    } else if (cycle > 3.4 && cycle < 4.6) {
      // Rosin: hand drops behind and shakes.
      const k = Math.sin(((cycle - 3.4) / 1.2) * Math.PI);
      p.handR = p.handR.clone().lerp(V(0.34, 0.78, -0.18), k);
      p.handR.x += Math.sin(time * 22) * 0.02 * k;
    }
    return p;
  }
  if (t < 0.16) return mixPose(P_SET, P_ROCK, easeInOutCubic(t / 0.16));
  if (t < 0.38) return mixPoseLag(P_ROCK, P_LIFT, easeOut((t - 0.16) / 0.22), easeInOut((t - 0.16) / 0.22));
  if (t < 0.47) {
    // Balance hold at the top with a slight sway.
    const p = mixPose(P_LIFT, P_LIFT, 0);
    p.pelvis.x += Math.sin(t * 9) * 0.008;
    p.chest.x += Math.sin(t * 9) * 0.01;
    p.footL = p.footL.clone(); p.footL.y += Math.sin(t * 9) * 0.015;
    return p;
  }
  if (t < 0.56) return mixPoseLag(P_LIFT, P_STRIDE, easeIn((t - 0.47) / 0.09), easeInOut((t - 0.47) / 0.09));
  if (t < 0.62) return mixPoseLag(P_STRIDE, P_RELEASE, easeInQuart((t - 0.56) / 0.06), easeInQuart((t - 0.56) / 0.06));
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

/** Delivery identity on top of the base motion, then mirror the whole
 *  thing for left-handers (throwing arm, stride leg and glove swap):
 *  sidearm drops the slot, high-kick lifts the knee to the chest,
 *  knuckleball pushes upright with a muted follow-through, stretch
 *  is compact and quick. The release point in pitches.ts matches. */
function pitcherPose(state: SceneState): JointPose {
  const p = pitcherPoseBase(state);
  const t = state.pitcherT;
  const delivery = state.pitcherDelivery ?? "overhand";
  if (t >= 0 && delivery !== "overhand") {
    // How deep into the delivery the identity pose is (0 set, 1 release).
    const k = smoothstep(0.16, 0.62, t) * (t > 0.9 ? Math.max(0, 1 - (t - 0.9) / 0.5) : 1);
    p.handR = p.handR.clone();
    p.handL = p.handL.clone();
    p.footL = p.footL.clone();
    p.chest = p.chest.clone();
    p.pelvis = p.pelvis.clone();
    if (delivery === "sidearm") {
      p.handR.y -= 0.52 * k; // low slot, arm sweeping around the hip
      p.handR.x += 0.2 * k;
      p.chest.x += 0.07 * k; // torso tilts toward the glove side
      p.pelvis.y -= 0.05 * k;
      p.footL.y *= 0.72;
    } else if (delivery === "highkick") {
      const lift = Math.sin(clamp((t - 0.16) / 0.4, 0, 1) * Math.PI);
      p.footL.y += 0.34 * lift; // knee to the chest
      p.footL.z -= 0.08 * lift;
      p.chest.z -= 0.05 * lift; // lean back at the top
      p.handR.y += 0.06 * k;
    } else if (delivery === "knuckle") {
      p.handR.y -= 0.24 * k; // upright push, no whip
      p.handR.z += 0.1 * k;
      p.footL.y *= 0.6;
      p.chest.y += 0.03 * k;
    } else if (delivery === "stretch") {
      p.footL.y *= 0.42; // compact slide-step, quick to the plate
      p.pelvis.z *= 0.55;
      p.handR.y -= 0.08 * k;
    }
  }
  // Keep the ball hand out of the glove mesh at set / glove-tap:
  // enforce a minimum hand separation, pushing toward the plate.
  if (t < 0.2) {
    const d = p.handR.distanceTo(p.handL);
    if (d < 0.18) {
      p.handR = p.handR.clone();
      p.handR.z += (0.18 - d) * 0.9;
      p.handR.y += (0.18 - d) * 0.35;
    }
  }
  return state.pitcherHand === "L" ? mirrorPose(p) : p;
}

function applyJointPose(ch: GlbCharacter, p: JointPose) {
  ch.pose(p);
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

function buildStadium(cfg: StadiumConfig): Stadium {
  const group = new THREE.Group();
  const pal = cfg.palette;
  const baseR = cfg.wallCentreM + GRANDSTAND.frontOffsetM; // centre-field grandstand front (logic m)

  // Sky dome in the park's palette
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(460, 24, 14),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        top: { value: new THREE.Color(pal.skyTop) },
        mid: { value: new THREE.Color(pal.skyMid) },
        low: { value: new THREE.Color(pal.skyLow) },
      },
      vertexShader: "varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
      fragmentShader: `varying vec3 vP; uniform vec3 top; uniform vec3 mid; uniform vec3 low;
        void main(){ float h = normalize(vP).y;
          vec3 c = h > 0.2 ? mix(mid, top, smoothstep(0.2, 0.7, h)) : mix(low, mid, smoothstep(-0.04, 0.2, h));
          float glow = pow(max(0.0, 1.0 - abs(h - 0.03) * 5.0), 2.0);
          c += vec3(1.0, 0.52, 0.22) * glow * ${pal.dome ? "0.05" : "0.22"};
          gl_FragColor = vec4(c, 1.0); }`,
    }),
  );
  group.add(sky);

  const glow = glowTexture();
  if (!pal.dome) {
    const sun = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glow, color: "#ffd9a0", transparent: true, opacity: 0.35,
      depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    sun.position.set(-195, 74, 305);
    sun.scale.set(85, 85, 1);
    group.add(sun);
  }
  let seed = 99;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  if (!pal.dome) {
    const cloudMat = new THREE.MeshBasicMaterial({ color: "#fff1e6", transparent: true, opacity: 0.55, fog: false });
    for (let i = 0; i < 9; i++) {
      const cloud = new THREE.Mesh(new THREE.SphereGeometry(16 + rnd() * 18, 14, 10), cloudMat);
      const ang = (-70 + rnd() * 140) * (Math.PI / 180);
      cloud.position.set(Math.sin(ang) * 320, 52 + rnd() * 46, Math.cos(ang) * 320);
      cloud.scale.y = 0.28;
      group.add(cloud);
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
  const mowLight = new THREE.MeshStandardMaterial({ color: pal.grass, roughness: 1, transparent: true, opacity: 0.42 });
  for (const [r0, r1] of [[34, 46], [58, 70], [82, 94]] as [number, number][]) {
    group.add(arcBand(r0, r1, -48, 48, 0.012, mowLight));
  }
  const mowDark = new THREE.MeshStandardMaterial({ color: pal.grassDark, roughness: 1, transparent: true, opacity: 0.45 });
  for (let deg = -48; deg < 48; deg += 12) {
    if (Math.round((deg + 48) / 12) % 2 === 0) group.add(arcBand(16, cfg.wallCentreM, deg, deg + 12, 0.008, mowDark));
  }
  const dirtMat = new THREE.MeshStandardMaterial({ map: dirtTexture(), roughness: 1 });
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
      group.add(curvedBand(-58, 58,
        (deg) => arcPt(deg, tierR(deg, tier) + off - 0.4, deckY + 0.04),
        (deg) => arcPt(deg, tierR(deg, tier) + off + 0.4, deckY + 0.14),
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
  const buntColors = ["#e63946", "#f8fafc", "#1d4ed8"];
  for (let deg = -54; deg < 54; deg += 3) {
    const rad = (deg * Math.PI) / 180;
    const br = grandstandFrontR(deg, cfg) - 0.7;
    const pos = vis(Math.sin(rad) * br, 0, Math.cos(rad) * br);
    const tri = new THREE.Mesh(
      new THREE.ConeGeometry(0.85, 1.7, 3),
      new THREE.MeshStandardMaterial({
        color: buntColors[Math.abs(Math.round(deg / 3)) % 3], roughness: 0.85, side: THREE.DoubleSide,
      }),
    );
    tri.position.set(pos.x, 3.45, pos.z);
    tri.rotation.set(Math.PI, -rad, 0);
    tri.scale.z = 0.18;
    group.add(tri);
  }
  const crowdCount = 2300;
  const crowd = new THREE.InstancedMesh(
    new THREE.CapsuleGeometry(0.28, 0.48, 2, 6),
    new THREE.MeshStandardMaterial({ roughness: 0.95 }),
    crowdCount,
  );
  const heads = new THREE.InstancedMesh(
    new THREE.SphereGeometry(0.17, 6, 5),
    new THREE.MeshStandardMaterial({ roughness: 0.8 }),
    crowdCount,
  );
  const crowdColors = ["#c8cfd8", "#a8b2c0", "#7e8ea4", "#b09a78", "#8a5f5f", "#5f7488", "#d3d8de", "#77806e", "#b0a494", "#5e6274", "#7d4f54", "#46607a"];
  const skinTones = ["#f2c79b", "#e0a878", "#b97a4e", "#7c4a2d", "#5a3420"];
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  seed = 1234;
  for (let i = 0; i < crowdCount; i++) {
    // Seated in rows on the deck slope — never floating: row offset
    // and deck height come from the same tier geometry as the benches.
    const deg = -57 + rnd() * 114;
    const rad = (deg * Math.PI) / 180;
    const tier = Math.floor(rnd() * GRANDSTAND.tiers);
    const row = Math.floor(rnd() * 5);
    const off = 0.7 + row * 0.85 + (rnd() - 0.5) * 0.25;
    const r = tierR(deg, tier) + off;
    const deckY = tierY(tier) + GRANDSTAND.deckFrontM +
      (off / GRANDSTAND.tierDepthM) * (GRANDSTAND.deckBackM - GRANDSTAND.deckFrontM);
    const pos = vis(Math.sin(rad) * r, 0, Math.cos(rad) * r);
    const sc = 0.92 + rnd() * 0.22;
    dummy.position.set(pos.x, deckY + 0.44 * sc, pos.z);
    dummy.rotation.y = -rad + (rnd() - 0.5) * 0.25;
    dummy.scale.set(sc, sc * 0.86, sc);
    dummy.updateMatrix();
    crowd.setMatrixAt(i, dummy.matrix);
    crowd.setColorAt(i, color.set(crowdColors[Math.floor(rnd() * crowdColors.length)] ?? "#d8dee9"));
    dummy.position.y = deckY + 0.94 * sc;
    dummy.scale.set(sc, sc, sc);
    dummy.updateMatrix();
    heads.setMatrixAt(i, dummy.matrix);
    heads.setColorAt(i, color.set(skinTones[Math.floor(rnd() * skinTones.length)] ?? "#b97a4e"));
  }
  group.add(crowd, heads);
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
  }

  // Skyline silhouettes behind the stands (downtown parks)
  if (pal.skyline) {
    const skylineMat = new THREE.MeshStandardMaterial({
      roughness: 1,
      map: canvasTexture(128, 256, (c) => {
        c.fillStyle = "#33507a";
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
    for (let i = 0; i < 16; i++) {
      const deg = -75 + rnd() * 150;
      const rad = (deg * Math.PI) / 180;
      const r = baseR + 52 + rnd() * 40;
      const hgt = 15 + rnd() * 28;
      const pos = vis(Math.sin(rad) * r, 0, Math.cos(rad) * r);
      const tower = new THREE.Mesh(new THREE.BoxGeometry(10 + rnd() * 14, hgt, 10), skylineMat);
      tower.position.set(pos.x, hgt / 2, pos.z);
      tower.rotation.y = -rad;
      group.add(tower);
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
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.3, 8, 6), bulbMat);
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
      map: glow, color: "#fff2c8", transparent: true,
      opacity: pal.dome ? 0.55 : 0.28, depthWrite: false,
      blending: THREE.AdditiveBlending,
    }));
    sprite.position.copy(vis(f.x, f.y, f.z));
    sprite.scale.set(13, 13, 1);
    floodlightGlows.push(sprite);
    group.add(sprite);
  }

  // ---- Behind home plate: backstop netting + padded ad wall,
  // grandstand with crowd, dugouts, on-deck circles. Every park gets
  // it, so reverse/replay angles and the customize orbit never stare
  // into empty grass behind the batter. Cameras stay INSIDE the net
  // (net at logic r=11.5 behind plate; batting/menu/customize cams
  // sit at r<8), so it never occludes play.
  const crowdSets: { mesh: THREE.InstancedMesh; total: number }[] = [
    { mesh: crowd, total: crowdCount },
    { mesh: heads, total: crowdCount },
  ];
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
        (deg) => arcPt(deg, r + 7.5, yBase + 3.6),
        tierMat));
    }
    group.add(curvedBand(128, 232,
      (deg) => arcPt(deg, 16.7, 4.4),
      (deg) => arcPt(deg, 16.7, 6.1),
      new THREE.MeshStandardMaterial({ map: fasciaTexture(cfg), roughness: 0.8, side: THREE.DoubleSide })));
    const backRoofMat = new THREE.MeshStandardMaterial({ color: pal.fascia, roughness: 0.9, side: THREE.DoubleSide });
    group.add(curvedBand(124, 236,
      (deg) => arcPt(deg, 38, 14.6),
      (deg) => arcPt(deg, 46, 15.6),
      backRoofMat));
    // Crowd behind the plate (thins with mode density like the rest).
    const backCount = 1100;
    const backCrowd = new THREE.InstancedMesh(
      new THREE.CapsuleGeometry(0.28, 0.48, 2, 6),
      new THREE.MeshStandardMaterial({ roughness: 0.95 }),
      backCount,
    );
    const backHeads = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.17, 6, 5),
      new THREE.MeshStandardMaterial({ roughness: 0.8 }),
      backCount,
    );
    seed = 777;
    for (let i = 0; i < backCount; i++) {
      const deg = 128 + rnd() * 104;
      const rad = (deg * Math.PI) / 180;
      const tier = Math.floor(rnd() * 3);
      const row = Math.floor(rnd() * 4);
      const off = 1.0 + row * 1.55 + (rnd() - 0.5) * 0.3;
      const r = 17 + tier * 7.5 + off;
      const deckY = 2.4 + tier * 3.6 + 2.6 + (off / 7.5) * 1.0;
      const pos = vis(Math.sin(rad) * r, 0, Math.cos(rad) * r);
      const sc = 0.92 + rnd() * 0.22;
      dummy.position.set(pos.x, deckY + 0.44 * sc, pos.z);
      dummy.rotation.y = -rad + Math.PI + (rnd() - 0.5) * 0.25;
      dummy.scale.set(sc, sc * 0.86, sc);
      dummy.updateMatrix();
      backCrowd.setMatrixAt(i, dummy.matrix);
      backCrowd.setColorAt(i, color.set(crowdColors[Math.floor(rnd() * crowdColors.length)] ?? "#d8dee9"));
      dummy.position.y = deckY + 0.94 * sc;
      dummy.scale.set(sc, sc, sc);
      dummy.updateMatrix();
      backHeads.setMatrixAt(i, dummy.matrix);
      backHeads.setColorAt(i, color.set(skinTones[Math.floor(rnd() * skinTones.length)] ?? "#b97a4e"));
    }
    group.add(backCrowd, backHeads);
    crowdSets.push({ mesh: backCrowd, total: backCount }, { mesh: backHeads, total: backCount });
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
          group.add(curvedBand(a0, a1,
            (deg) => arcPt(deg, rAt(deg, off - 0.4), yAt(deg) + GRANDSTAND.deckFrontM + (off / GRANDSTAND.tierDepthM) * 0.8 + 0.04),
            (deg) => arcPt(deg, rAt(deg, off + 0.4), yAt(deg) + GRANDSTAND.deckFrontM + (off / GRANDSTAND.tierDepthM) * 0.8 + 0.14),
            benchMat));
        }
      }
      // Fascia + roof rim following the side curve.
      group.add(curvedBand(a0, a1,
        (deg) => arcPt(deg, sideProfile(deg).r - 0.18, lerp(4.1, 4.4, sideProfile(deg).t)),
        (deg) => arcPt(deg, sideProfile(deg).r - 0.18, lerp(6.0, 6.1, sideProfile(deg).t)),
        new THREE.MeshStandardMaterial({ map: fasciaTexture(cfg), roughness: 0.8, side: THREE.DoubleSide })));
      group.add(curvedBand(a0, a1,
        (deg) => arcPt(deg, sideProfile(deg).r + 15.5, lerp(ROOF_Y_M - 0.5, 14.6, sideProfile(deg).t)),
        (deg) => arcPt(deg, sideProfile(deg).r + 22, lerp(ROOF_Y_M + 0.3, 15.6, sideProfile(deg).t)),
        new THREE.MeshStandardMaterial({ color: pal.fascia, roughness: 0.9, side: THREE.DoubleSide })));
    }
    // Side crowd, seated in the same rows.
    const sideCount = 1000;
    const sideCrowd = new THREE.InstancedMesh(
      new THREE.CapsuleGeometry(0.28, 0.48, 2, 6),
      new THREE.MeshStandardMaterial({ roughness: 0.95 }),
      sideCount,
    );
    const sideHeads = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.17, 6, 5),
      new THREE.MeshStandardMaterial({ roughness: 0.8 }),
      sideCount,
    );
    seed = 4242;
    for (let i = 0; i < sideCount; i++) {
      const range = i % 2 === 0 ? [54, 126] : [234, 306];
      const deg = (range[0] as number) + rnd() * ((range[1] as number) - (range[0] as number));
      const rad = (deg * Math.PI) / 180;
      const tier = Math.floor(rnd() * 4);
      const row = Math.floor(rnd() * 4);
      const off = 0.7 + row * 0.9 + (rnd() - 0.5) * 0.25;
      const { t, r: baseSideR } = sideProfile(deg);
      const r = baseSideR + tier * GRANDSTAND.tierDepthM + off;
      const yBase = lerp(GRANDSTAND.baseYM + tier * GRANDSTAND.tierRiseM, 2.4 + Math.min(tier, 2) * 3.6 + (tier === 3 ? 3.2 : 0), t);
      const deckY = yBase + GRANDSTAND.deckFrontM + (off / GRANDSTAND.tierDepthM) * 0.8;
      const pos = vis(Math.sin(rad) * r, 0, Math.cos(rad) * r);
      const sc = 0.92 + rnd() * 0.22;
      dummy.position.set(pos.x, deckY + 0.44 * sc, pos.z);
      dummy.rotation.y = -rad + Math.PI + (rnd() - 0.5) * 0.25;
      dummy.scale.set(sc, sc * 0.86, sc);
      dummy.updateMatrix();
      sideCrowd.setMatrixAt(i, dummy.matrix);
      sideCrowd.setColorAt(i, color.set(crowdColors[Math.floor(rnd() * crowdColors.length)] ?? "#d8dee9"));
      dummy.position.y = deckY + 0.94 * sc;
      dummy.scale.set(sc, sc, sc);
      dummy.updateMatrix();
      sideHeads.setMatrixAt(i, dummy.matrix);
      sideHeads.setColorAt(i, color.set(skinTones[Math.floor(rnd() * skinTones.length)] ?? "#b97a4e"));
    }
    group.add(sideCrowd, sideHeads);
    crowdSets.push({ mesh: sideCrowd, total: sideCount }, { mesh: sideHeads, total: sideCount });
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

  return { group, boards, poleMats, crowdMeshes: crowdSets, floodlightMats, floodlightGlows };
}


/* Renderer + camera director                                          */
/* ------------------------------------------------------------------ */

const PITCHER_LOOK: Look = {
  skin: "#8a5a3b", hairStyle: "hair-buzz", hairColor: "#14141a", face: "face-focus",
  jersey: "#a31f2d", jerseyAccent: "#f8fafc", jerseyPattern: "pinstripe",
  pants: "#e8ecf2", pantsAccent: "#a31f2d", pantsPattern: "pinstripe",
  cleats: "#1c1c22", cleatsAccent: "#f8fafc", cleatsPattern: "stripe",
  glasses: "glasses-none", eyePatch: "patch-none",
  helmet: "#a31f2d", helmetAccent: "#f8fafc", helmetPattern: "stripe",
  bat: "#c98a4b", batAccent: "#8a5a2b", batPattern: "woodgrain",
  gloves: "#a31f2d", glovesAccent: "#f8fafc", glovesPattern: "stripe",
  wristbands: "transparent", wristbandsAccent: "#f8fafc", wristbandsPattern: "hoops",
  sleeves: "#a31f2d", sleevesAccent: "#f8fafc", sleevesPattern: "solid",
  tape: "#18181b", tapeAccent: "#f8fafc", tapePattern: "solid",
  jerseyNumber: "34", nameplate: "", facialHair: "fh-none",
  helmetStyle: "helmet-blue", batShape: "bat-wood",
  bodyW: 1, bodyH: 1,
  sponsor: "",
};

/** Bat silhouettes — shape is a real design axis, not just colour:
 *  standard, torpedo (mid-barrel bulge), axe-handle (flared knob),
 *  fungo (long thin), bottle (fat short barrel), skinny (whippy). */
const BAT_PROFILES: Record<string, [number, number][]> = {
  standard: [
    [0.001, 0], [0.027, 0.004], [0.027, 0.02], [0.015, 0.038],
    [0.0145, 0.3], [0.017, 0.45], [0.024, 0.62], [0.031, 0.76],
    [0.032, 0.82], [0.025, 0.855], [0.001, 0.865],
  ],
  torpedo: [
    [0.001, 0], [0.026, 0.004], [0.026, 0.02], [0.0145, 0.038],
    [0.014, 0.28], [0.02, 0.42], [0.033, 0.56], [0.035, 0.66],
    [0.028, 0.78], [0.02, 0.84], [0.001, 0.855],
  ],
  axe: [
    [0.001, 0], [0.02, 0.002], [0.034, 0.018], [0.036, 0.045],
    [0.016, 0.07], [0.0145, 0.3], [0.017, 0.45], [0.024, 0.62],
    [0.031, 0.76], [0.032, 0.82], [0.025, 0.855], [0.001, 0.865],
  ],
  fungo: [
    [0.001, 0], [0.023, 0.004], [0.023, 0.018], [0.013, 0.034],
    [0.0125, 0.42], [0.015, 0.62], [0.02, 0.82], [0.023, 0.94],
    [0.02, 0.985], [0.001, 0.995],
  ],
  bottle: [
    [0.001, 0], [0.028, 0.004], [0.028, 0.02], [0.016, 0.038],
    [0.015, 0.24], [0.024, 0.38], [0.038, 0.52], [0.04, 0.66],
    [0.036, 0.76], [0.026, 0.8], [0.001, 0.81],
  ],
  skinny: [
    [0.001, 0], [0.024, 0.004], [0.024, 0.018], [0.0135, 0.034],
    [0.013, 0.34], [0.015, 0.52], [0.02, 0.7], [0.024, 0.82],
    [0.023, 0.87], [0.017, 0.895], [0.001, 0.905],
  ],
};

const ELEMENT_COLORS = {
  fire: { trail: [1, 0.45, 0.12], glow: "#ff7a2a", flame: "#ff6a1a" },
  lightning: { trail: [0.45, 0.85, 1], glow: "#7dd3fc", flame: "#38bdf8" },
  ice: { trail: [0.65, 0.95, 1], glow: "#bae6fd", flame: "#a5f3fc" },
  gold: { trail: [1, 0.8, 0.25], glow: "#ffd23e", flame: "#f5c542" },
  none: { trail: [1, 0.78, 0.3], glow: "#ffe9a8", flame: "#ff8a3a" },
} as const;

export class Renderer {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private batter: GlbCharacter;
  private pitcher: GlbCharacter;
  private stadium: Stadium;
  private ball: THREE.Mesh;
  private flightBallMesh: THREE.Mesh;
  private flightGlow: THREE.Sprite;
  private reticle: THREE.Group;
  private reticleMats: THREE.MeshBasicMaterial[] = [];
  private calledMarker: THREE.Group;
  private batGroup = new THREE.Group();
  private batFlames: THREE.Sprite[] = [];
  private batterBlob: THREE.Mesh;
  private batBarrelMat = std("#c98a4b", 0.42);
  private batMesh: THREE.Mesh | null = null;
  private batShapeKey = "";
  private batGripMat = std("#8a5a2b", 0.85);
  private gloveMat = new THREE.MeshStandardMaterial({ roughness: 0.8 });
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
  private hemi: THREE.HemisphereLight;
  private keyLight: THREE.DirectionalLight;
  private stadiumId = DEFAULT_STADIUM.id;
  private lastReplayShot = -1;
  private camPos = new THREE.Vector3(0, 3, 10);
  private camLook = new THREE.Vector3(0, 1.3, -16);
  private camBlend: { fromPos: THREE.Vector3; fromLook: THREE.Vector3; t: number } | null = null;
  private lastCamera: CameraMode | null = null;
  private flightCut = false;
  private prevPitcherPose: JointPose | null = null;
  /** Adaptive resolution: EMA of frame interval; steps pixel ratio
   *  down under sustained load, back up when there's headroom. */
  private frameEmaMs = 16;
  private pixelRatioCap = 1.35;
  private perfFrames = 0;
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
  private prevBoardFlash = 0;
  private reducedMotion = false;
  private w = 0;
  private h = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.22;
    this.reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

    this.camera = new THREE.PerspectiveCamera(58, 1, 0.1, 1000);
    this.scene.fog = new THREE.Fog("#f2c99b", 195, 540);

    // Light rig: warm golden-hour key with soft shadows, candy sky
    // fill, pink rim. Intensities and key colour follow the selected
    // park's palette (day / dusk / dome keep the same charm).
    this.hemi = new THREE.HemisphereLight("#ffe7c4", "#3f7a3a", 1.0);
    this.scene.add(this.hemi);
    const key = new THREE.DirectionalLight("#ffd9a0", 2.7);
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
    const rim = new THREE.DirectionalLight("#ffb3c8", 0.95);
    rim.position.set(24, 30, -80);
    this.scene.add(rim);
    const fill = new THREE.DirectionalLight("#ffe9c9", 0.6);
    fill.position.set(26, 16, 36);
    this.scene.add(fill);

    this.stadium = buildStadium(DEFAULT_STADIUM);
    this.scene.add(this.stadium.group);

    this.batter = new GlbCharacter(false);
    this.batter.group.position.y = GROUND_Y;
    this.batter.group.scale.set(BATTER_BASE * CHIBI_W, BATTER_BASE * CHIBI_H, BATTER_BASE * CHIBI_W);
    this.scene.add(this.batter.group);
    this.pitcher = new GlbCharacter(true);
    this.pitcher.group.position.copy(vis(0, MOUND_Y, FIELD.moundZ - 1.3));
    this.pitcher.group.scale.set(PITCHER_BASE * CHIBI_W, PITCHER_BASE * CHIBI_H, PITCHER_BASE * CHIBI_W);
    this.pitcher.setLook(PITCHER_LOOK, true);
    this.scene.add(this.pitcher.group);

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
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.3, 0.14, 36), std("#1d7fe0", 0.42, 0.08));
    disc.position.y = 0.07;
    disc.receiveShadow = true;
    this.podium.add(disc);
    const rimRing = new THREE.Mesh(new THREE.TorusGeometry(1.15, 0.04, 10, 48), std("#ffd23e", 0.35, 0.3));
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
      g.addColorStop(0, "#1d7fe0");
      g.addColorStop(0.55, "#155bb5");
      g.addColorStop(1, "#0e3a86");
      c.fillStyle = g;
      c.fillRect(0, 0, 2048, 896);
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

    // The glowing aim oval — big illuminated ellipse, no square frame.
    this.reticle = new THREE.Group();
    const ringMat = new THREE.MeshBasicMaterial({ color: "#fff6d8", transparent: true, opacity: 0.92 });
    const innerMat = new THREE.MeshBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0.55 });
    const fillMat = new THREE.MeshBasicMaterial({
      color: "#ffeeb8", transparent: true, opacity: 0.17, depthWrite: false, side: THREE.DoubleSide,
    });
    this.reticleMats = [ringMat, innerMat, fillMat];
    const outer = new THREE.Mesh(new THREE.TorusGeometry(0.235, 0.013, 10, 56), ringMat);
    outer.scale.set(1.32, 0.78, 1);
    const inner = new THREE.Mesh(new THREE.TorusGeometry(0.13, 0.008, 8, 48), innerMat);
    inner.scale.set(1.32, 0.78, 1);
    const discFill = new THREE.Mesh(new THREE.CircleGeometry(0.235, 40), fillMat);
    discFill.scale.set(1.32, 0.78, 1);
    discFill.position.z = -0.02;
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.026, 12, 8), ringMat);
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTexture(), color: "#ffd23e", transparent: true, opacity: 0.32, depthWrite: false,
    }));
    halo.scale.set(1.15, 0.78, 1);
    const zoneFrame = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.PlaneGeometry(0.92, 0.8)),
      new THREE.LineBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0.22 }),
    );
    zoneFrame.position.z = -0.06;
    this.reticle.add(zoneFrame, outer, inner, discFill, dot, halo);
    this.scene.add(this.reticle);

    // The bat: a lathed profile (knob, slim handle, swelling barrel)
    // anchored to the pose grip point each frame, so the knob sits
    // under the bottom hand and both hands wrap the handle. Barrel
    // and grip-tape colours follow the equipped bat.
    const batMesh = new THREE.Mesh(
      new THREE.LatheGeometry((BAT_PROFILES.standard as [number, number][]).map(([r, y]) => new THREE.Vector2(r, y)), 20),
      this.batBarrelMat,
    );
    batMesh.castShadow = true;
    this.batMesh = batMesh;
    const tape = new THREE.Mesh(new THREE.CylinderGeometry(0.0168, 0.0168, 0.3, 14), this.batGripMat);
    tape.position.y = 0.175;
    const tapeRing = new THREE.Mesh(new THREE.TorusGeometry(0.0175, 0.004, 8, 18), this.batGripMat);
    tapeRing.rotation.x = Math.PI / 2;
    tapeRing.position.y = 0.33;
    this.batGroup.add(batMesh, tape, tapeRing);
    // Batting gloves sculpted around the handle (the GLB has no
    // finger bones, so the grip is modelled here in bat space and
    // rides the bat exactly). Bat-local frame, set every frame in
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
    this.batGroup.add(buildHand(0.1, true)); // lead, by the knob
    this.batGroup.add(buildHand(0.225, false)); // rear, stacked on top
    this.batGroup.scale.set(1.32, 1.07, 1.32);
    this.scene.add(this.batGroup);
    // Glove-to-wrist bridges: tapered cuffs stretched every frame
    // from each sculpted glove's palm to the actual wrist/forearm,
    // so a glove can NEVER float detached from the arm, in any pose.
    for (let i = 0; i < 2; i++) {
      const bridge = new THREE.Mesh(
        new THREE.CylinderGeometry(0.027, 0.033, 1, 14), this.gloveSolidMat);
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
    markerGlow.scale.set(13, 13, 1);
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

    // Particles
    const pGeo = new THREE.BufferGeometry();
    pGeo.setAttribute("position", new THREE.BufferAttribute(this.particlePositions, 3));
    pGeo.setAttribute("color", new THREE.BufferAttribute(this.particleColors, 3));
    this.particles = new THREE.Points(pGeo, new THREE.PointsMaterial({
      size: 0.4, map: glowTexture(), vertexColors: true,
      transparent: true, opacity: 0.95, depthWrite: false, sizeAttenuation: true,
    }));
    this.particles.frustumCulled = false;
    this.scene.add(this.particles);
  }

  resize() {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.w = Math.max(300, rect.width);
    this.h = Math.max(300, rect.height);
    this.renderer.setPixelRatio(Math.min(this.pixelRatioCap, window.devicePixelRatio || 1));
    this.renderer.setSize(this.w, this.h, false);
    this.camera.aspect = this.w / this.h;
    // Landscape/desktop: full-viewport framing, not a portrait cut-out.
    this.camera.fov = this.camera.aspect < 0.75 ? 60
      : this.camera.aspect < 1.1 ? 52
      : this.camera.aspect < 1.8 ? 48 : 44;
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
  }

  draw(state: SceneState, dt: number) {
    if (this.w === 0) this.resize();
    if (dt > 0 && dt < 0.25) {
      this.frameEmaMs = this.frameEmaMs * 0.95 + dt * 1000 * 0.05;
      if (++this.perfFrames >= 90) {
        this.perfFrames = 0;
        const dpr = window.devicePixelRatio || 1;
        if (this.frameEmaMs > 24 && this.pixelRatioCap > 0.8) {
          this.pixelRatioCap = Math.max(0.8, this.pixelRatioCap - 0.18);
          this.renderer.setPixelRatio(Math.min(this.pixelRatioCap, dpr));
          this.renderer.setSize(this.w, this.h, false);
        } else if (this.frameEmaMs < 13.5 && this.pixelRatioCap < 1.35) {
          this.pixelRatioCap = Math.min(1.35, this.pixelRatioCap + 0.12);
          this.renderer.setPixelRatio(Math.min(this.pixelRatioCap, dpr));
          this.renderer.setSize(this.w, this.h, false);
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
      this.scene.add(this.stadium.group);
      const pal = state.stadium.palette;
      this.hemi.intensity = pal.hemiIntensity;
      this.keyLight.intensity = pal.keyIntensity;
      this.keyLight.color.set(pal.keyColor);
      this.scene.fog = new THREE.Fog(pal.dome ? pal.skyMid : pal.skyLow, 195, 540);
    }

    const front = state.camera === "customize";
    const key = Object.values(state.look).join("|") + (front ? "F" : "B");
    if (key !== this.lookKey) {
      this.lookKey = key;
      this.batter.setLook(state.look, front);
      const tapeTex = patternTexture(state.look.tapePattern, state.look.tape, state.look.tapeAccent);
      tapeTex.repeat.set(2, 1);
      this.batGripMat.map?.dispose();
      this.batGripMat.map = tapeTex;
      this.batGripMat.color.set("#ffffff");
      this.batGripMat.needsUpdate = true;
      this.applyBatDesign(state.look);
      if (state.look.batShape !== this.batShapeKey && this.batMesh) {
        this.batShapeKey = state.look.batShape;
        const profile = BAT_PROFILES[state.look.batShape] ?? BAT_PROFILES.standard as [number, number][];
        this.batMesh.geometry.dispose();
        this.batMesh.geometry = new THREE.LatheGeometry(
          profile.map(([r, y]) => new THREE.Vector2(r, y)), 20);
      }
      const gloveTex = patternTexture(
        state.look.glovesPattern, state.look.gloves, state.look.glovesAccent);
      gloveTex.repeat.set(2, 1);
      this.gloveMat.map?.dispose();
      this.gloveMat.map = gloveTex;
      this.gloveMat.color.set("#ffffff");
      this.gloveMat.needsUpdate = true;
      this.gloveAccentMat.color.set(state.look.glovesAccent);
      this.gloveSolidMat.color.set(state.look.gloves === "transparent" ? "#f8fafc" : state.look.gloves);
      this.gloveShadeMat.color.set(state.look.gloves === "transparent" ? "#cbd5e1" : state.look.gloves)
        .multiplyScalar(0.68);
      this.gloveAccentMat.needsUpdate = true;
    }

    // Crowd density by mode: Training is a sparse practice park,
    // Classic moderate, Arcade/Duel a full house. Instances were
    // scattered randomly, so showing a prefix thins evenly.
    for (const set of this.stadium.crowdMeshes) {
      set.mesh.count = Math.round(set.total * clamp(state.crowdDensity, 0, 1));
    }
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
    this.batter.group.position.y = front ? PODIUM_Y : GROUND_Y;
    this.batter.group.scale.set(BATTER_BASE * CHIBI_W * state.look.bodyW, BATTER_BASE * CHIBI_H * state.look.bodyH, BATTER_BASE * CHIBI_W * state.look.bodyW);
    // Bat flame aura by combo tier + element colour.
    const tier = state.combo >= 5 ? 3 : state.combo >= 3 ? 2 : state.combo >= 2 ? 1 : 0;
    const elem = ELEMENT_COLORS[state.element];
    const flicker = 0.85 + Math.sin(state.time * 23) * 0.15 + Math.sin(state.time * 37) * 0.08;
    this.batFlames.forEach((flame, i) => {
      const on = state.camera !== "grip" && (tier > 0 || state.element !== "none");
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
    const bPose = batterPose(state);
    applyJointPose(this.batter, bPose);
    // Bullpen identity: uniform + build follow whoever is on the mound.
    const pKey = Object.values(state.pitcherLook).join("|");
    if (pKey !== this.pitcherLookKey) {
      this.pitcherLookKey = pKey;
      this.pitcher.setLook(state.pitcherLook, true);
      this.pitcher.group.scale.set(
        PITCHER_BASE * CHIBI_W * state.pitcherLook.bodyW,
        PITCHER_BASE * CHIBI_H * state.pitcherLook.bodyH,
        PITCHER_BASE * CHIBI_W * state.pitcherLook.bodyW);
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
    // Anchor the bat to the grip: knob at the grip point, barrel along
    // batDir, hands stacked on the tape above it.
    if (bPose.grip && bPose.batDir) {
      this.batGroup.visible = true;
      // Grip world must use the same body scale as the character
      // group, or gloves drift off the wrists for non-athletic builds.
      const gl = chibiGripLocal(bPose.grip, state.batterHand);
      this.batGroup.position.set(
        gl.x * BATTER_BASE * CHIBI_W * state.look.bodyW,
        gl.y * BATTER_BASE * CHIBI_H * state.look.bodyH + (front ? PODIUM_Y : GROUND_Y),
        gl.z * BATTER_BASE * CHIBI_W * state.look.bodyW,
      );
      // Full basis, not just up-vector alignment: +Y up the bat,
      // +Z toward the wrists (palm side), so the sculpted fingers
      // always wrap the front of the handle and thumbs oppose —
      // a bare setFromUnitVectors left the roll arbitrary, which is
      // what flipped the hands.
      const dir = bPose.batDir.clone().normalize();
      const wristSide = wristOffsetDir(dir);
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
      const palmLocalY = [0.1, 0.225];
      const sides = [leadSide, rearSide] as ("L" | "R")[];
      this.gloveBridges.forEach((bridge, i) => {
        const w = this.batter.wristWorld(sides[i] as "L" | "R");
        if (!w) { bridge.visible = false; return; }
        const palm = new THREE.Vector3(0, palmLocalY[i] as number, 0.045)
          .applyMatrix4(new THREE.Matrix4().compose(
            this.batGroup.position, this.batGroup.quaternion,
            new THREE.Vector3(1.32, 1.07, 1.32)));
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
    this.prevBoardFlash = state.boardFlash;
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
        const gs = active ? 13 + state.floodlightFlash * 20 : 13;
        glowSprite.scale.set(gs, gs, 1);
      }
    });
    for (const m of this.stadium.poleMats) m.emissiveIntensity = state.poleFlash * 1.6;

    // Pitch ball: leaves the pitcher's hand high, settles to the zone,
    // grows as it approaches so it reads like the original's.
    // Special balls each read at a glance: colour + glow + scale +
    // behaviour (ghost vanishes midway, multi splits in three,
    // magnet bends toward the oval, target wears its ring).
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
      // Magnet ball visibly bends toward the aim oval late.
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
      this.ball.position.copy(pos);
      const sizeMul =
        state.pitchType === "giantball" ? 2.35
        : state.pitchType === "tinyball" ? 0.52
        : state.pitchType === "heavyball" ? 1.38
        : state.pitchType === "moonball" ? 1.28
        : state.pitchType === "rocketball" ? 0.9
        : 1;
      const s = (0.9 + Math.min(state.pitchT, 1) * 0.85) * sizeMul *
        clamp(1 - Math.max(0, state.pitchT - 1) * 1.6, 0.55, 1);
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
        clamp(1.18 - state.pitchT, 0, 1);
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
      this.pitchGlow.visible = !!gc;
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
      this.targetRing.visible = state.pitchType === "targetball";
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
      const s = (1.85 + clamp(state.flightBall.z / 60, 0, 1.6)) * sizeMul;
      this.flightBallMesh.scale.set(s, s, s);
      this.flightBallMesh.rotation.x -= dt * 18;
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
      const gs = 0.9 + clamp(state.flightBall.z / 45, 0, 2.2);
      this.flightGlow.scale.set(gs, gs, 1);
    } else {
      this.flightBallMesh.visible = false;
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

    // Aim oval: gold, green when it covers where the pitch will cross.
    this.reticle.visible = state.showReticle;
    if (state.showReticle) {
      const m = zoneToMetres(state.aimX, state.aimY);
      this.reticle.position.copy(vis(m.x, m.y, 0.55)); // floats in the strike-zone plane, in the air
      const pulse = 0.94 + Math.sin(state.time * 6) * 0.045;
      this.reticle.scale.set(pulse, pulse, 1);
      const dist = Math.hypot(state.aimX - state.targetX, state.aimY - state.targetY);
      const locked = state.pitchT > 0.4 && dist < 0.3;
      const close = state.pitchT > 0.4 && dist < 0.55;
      const col = locked ? "#7dff8a" : close ? "#e8ff9a" : "#fff6d8";
      this.reticleMats[0]?.color.set(col);
      this.reticleMats[2]?.color.set(col);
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

    // Particles (logic coords, compressed with the shell)
    const parts = state.particles.slice(0, 500);
    const col = new THREE.Color();
    parts.forEach((p, i) => {
      const v = vis(p.x, p.y, p.z);
      this.particlePositions[i * 3] = v.x;
      this.particlePositions[i * 3 + 1] = v.y;
      this.particlePositions[i * 3 + 2] = v.z;
      col.set(p.color).multiplyScalar(clamp(p.life / p.maxLife, 0, 1));
      this.particleColors[i * 3] = col.r;
      this.particleColors[i * 3 + 1] = col.g;
      this.particleColors[i * 3 + 2] = col.b;
    });
    this.particles.geometry.setDrawRange(0, parts.length);
    (this.particles.geometry.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
    (this.particles.geometry.getAttribute("color") as THREE.BufferAttribute).needsUpdate = true;

    this.updateCamera(state, dt);
    this.renderer.render(this.scene, this.camera);
  }

  /** Bat barrel design texture: pattern down the barrel plus the
   *  sponsor's name branded along it. Lathe UVs: u around the barrel,
   *  v along the profile (canvas top = barrel tip). */
  private applyBatDesign(look: Look) {
    const brand = brandById(look.sponsor);
    const tex = canvasTexture(1024, 512, (c) => {
      // handle / knob end (canvas bottom)
      c.fillStyle = look.batAccent;
      c.fillRect(0, 512 * 0.62, 1024, 512 * 0.38);
      // barrel design (canvas top ~62%)
      const pat = patternTexture(look.batPattern, look.bat, look.batAccent);
      const patCanvas = pat.image as HTMLCanvasElement;
      c.drawImage(patCanvas, 0, 0, 1024, 512 * 0.62);
      pat.dispose();
      // design band where barrel meets handle
      c.fillStyle = look.batAccent;
      c.fillRect(0, 512 * 0.58, 1024, 14);
      if (brand) {
        // Sponsor branding along the barrel, readable from the
        // batting camera side.
        c.save();
        c.translate(512, 512 * 0.3);
        c.rotate(-Math.PI / 2);
        c.fillStyle = brand.bg;
        const label = `${brand.name}`;
        c.font = "900 64px system-ui, sans-serif";
        const w = c.measureText(label).width + 90;
        c.fillRect(-w / 2, -52, w, 104);
        c.strokeStyle = brand.accent;
        c.lineWidth = 5;
        c.strokeRect(-w / 2 + 7, -45, w - 14, 90);
        drawBrandMark(c, brand, -w / 2 + 52, 0, 34);
        c.fillStyle = brand.fg;
        c.textAlign = "left";
        c.textBaseline = "middle";
        c.fillText(label, -w / 2 + 98, 2);
        c.restore();
      }
    });
    tex.wrapS = THREE.RepeatWrapping;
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
    c.fillStyle = brand.bg;
    c.fillRect(0, 0, canvas.width, canvas.height);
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
        targetPos = V(-bs * (portrait ? 0.95 : 0.9) + drift, 1.8, portrait ? 6.8 : 8.6);
        targetLook = V(bs * (portrait ? 0.6 : 0.35), -0.55, -12);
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
        const dist = (portrait ? 5.4 : 4.6) / zoom;
        const ox = (-bs * 0.24) * dist;
        const oz = Math.sqrt(Math.max(0.5, dist * dist - ox * ox));
        const panX = clamp(state.customizePanX, -1.2, 1.2);
        const panY = clamp(state.customizePanY, -1.1, 1.1);
        // Zoom-aware pitch: full-body framing looks down past him so
        // head-to-cleats fits above the shop panel; zooming in (Face
        // preset) levels the camera at head height instead of
        // staring down at the crown.
        const zoomK = clamp((zoom - 1) / 1.6, 0, 1);
        const lookY = (portrait ? -0.52 : 0.42) + zoomK * 1.3 + panY;
        const camY = 1.45 + zoomK * 0.35 + panY + Math.sin(polar) * dist * 0.72;
        const horiz = Math.cos(polar);
        targetPos = V(
          cx + (ox * Math.cos(ang) + oz * Math.sin(ang)) * horiz + panX,
          camY,
          (-ox * Math.sin(ang) + oz * Math.cos(ang)) * horiz,
        );
        targetLook = V(cx + panX, lookY, 0);
        cut = modeChanged;
        break;
      }
      case "flight": {
        // Tracked balls only (edge-of-HR / big moments — App decides).
        // ONE continuous dolly from behind the plate out to a side
        // tracking angle, blended by ball distance: no mid-flight cut
        // (the old z>30 broadcast cut + mismatched look/pos smoothing
        // is what kinked the apparent arc).
        const b = state.flightBall ?? { x: 0, y: 4, z: 40 };
        const ballV = vis(b.x, Math.max(1.1, b.y), b.z);
        const k = smoothstep(6, 62, b.z);
        const side = b.x < 0 ? -1 : 1;
        const homePos = V(0.6 + b.x * 0.03, 2.4 + b.y * 0.04, 5.4);
        const sidePos = V(side * 26, 8.5 + b.y * 0.12, ballV.z + 15);
        targetPos = homePos.lerp(sidePos, k);
        targetLook = ballV.clone().add(V(0, 0.4 * (1 - k), 4 * (1 - k)));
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
        const board = bonusBoards(state.stadium)[0] as { x: number; y: number; z: number };
        const boardV = vis(board.x, board.y, board.z);
        switch (state.replayCam) {
          case "whipSide":
            // Side tracking dolly — fast pan travelling with the ball.
            targetPos = V(side * 24, 7.5, (ballV?.z ?? -30) + 12);
            targetLook = ballV ?? V(0, 6, -40);
            break;
          case "lowHero":
            // Ground-level hero: ball sails overhead toward the wall.
            targetPos = V(side * 9, 1.5, -44);
            targetLook = ballV ?? V(0, 10, -70);
            break;
          case "boardFinale": {
            // Behind/above the board as it clears or smacks it.
            const drift = Math.sin(state.replayT * 0.9) * 3;
            // Field side of the board, offset wide: the old spot sat
            // BEHIND the board, so the frame itself blocked the ball.
            targetPos = V(boardV.x + side * 20 + drift, Math.max(12, boardV.y + 3), boardV.z + 22);
            targetLook = ballV ?? boardV.clone();
            break;
          }
          case "crowdCut": {
            // Inside the stands on the spray side: crowd in the
            // foreground, ball arriving over their heads.
            const spraySide = b && b.x !== 0 ? Math.sign(b.x) : side;
            const drift = Math.sin(state.replayT * 0.7) * 2;
            targetPos = V(spraySide * 30 + drift, 12.5, boardV.z + 10);
            targetLook = ballV ?? V(0, 8, -60);
            break;
          }
          case "dugout":
            // Dugout rail along the base line: batter in profile at
            // contact, then the look chases the ball out.
            targetPos = V(-bs * 11, 2.3, -4.2);
            targetLook = ballV && state.replayT > 0.55
              ? ballV.clone()
              : V(bs * 0.7, 0.92, -0.5);
            break;
          case "centreField":
            // Reverse broadcast angle from behind the pitcher: swing
            // coming at camera, ball launched back overhead.
            targetPos = V(5.6, 4.4, -29);
            targetLook = ballV && state.replayT > 0.7
              ? ballV.clone()
              : V(bs * 0.6, 0.95, 0);
            break;
          case "crane": {
            // High crane swoop: starts above the plate looking down
            // the arc, descending as the ball carries.
            const sweep = clamp(state.replayT / 2.6, 0, 1);
            targetPos = V(
              side * (8 + sweep * 16),
              17 - sweep * 7,
              7 - sweep * 42,
            );
            targetLook = ballV ?? V(bs * 0.6, 1.1, -2);
            break;
          }
          case "overShoulder":
            // Tight over-the-shoulder from behind the plate — the
            // player's own view, punched in, ball tearing away.
            targetPos = V(bs * 1.15, 2.05, 2.9);
            targetLook = ballV ?? V(0, 2.2, -30);
            break;
          case "poleCam": {
            // Parked by the foul pole on the spray side, looking
            // back along the wall as the ball passes.
            const pole = foulPolePos(state.stadium, side as -1 | 1);
            const poleV = vis(pole.x, 7, pole.z);
            targetPos = V(poleV.x - side * 6, 6.5, poleV.z + 9);
            targetLook = ballV ?? V(0, 9, -55);
            break;
          }
          default: {
            // Orbit dolly: camera sweeps around the batter through
            // the slow-mo swing, pushing in as the barrel arrives;
            // after contact the look whip-pans after the ball.
            const sweep = clamp(state.replayT / 1.05, 0, 1);
            const ang = (0.85 - sweep * 1.15) * -bs;
            const radius = 3.6 - sweep * 1.05;
            targetPos = V(
              bs * 0.85 + Math.sin(ang) * radius,
              1.2 + sweep * 0.35,
              Math.cos(ang) * radius,
            );
            targetLook = ballV && state.replayT > 0.62
              ? ballV.clone()
              : V(bs * 0.55, 0.9, -0.1);
            break;
          }
        }
        break;
      }
      default: {
        // Batting: hero batter left foreground, pitcher + oval readable,
        // subtle push-in as the pitch arrives, aim parallax.
        const push = state.pitchT > 0 ? state.pitchT * 0.32 : 0;
        targetPos = V(
          bs * 0.12 + state.aimX * 0.1,
          1.52 + (state.aimY - 0.5) * 0.1,
          (portrait ? 5.35 : 4.7) - push,
        );
        targetLook = V(bs * 0.52 + state.aimX * 0.2, 0.24, -15);
        cut = modeChanged && this.lastCamera !== "flight" && this.lastCamera !== "replay";
        if (modeChanged) this.flightCut = false;
      }
    }
    if (state.camera !== "flight" && modeChanged) this.flightCut = false;
    this.lastCamera = state.camera;
    this.lastReplayShot = state.camera === "replay" ? state.replayShot : -1;

    // Collision guard: never below the turf, never beyond the
    // backstop net (z>8.6 three.js = behind the net), never out
    // in the grandstand shell.
    targetPos.y = Math.max(0.55, targetPos.y);
    targetPos.z = Math.min(8.6, targetPos.z);
    const horiz = Math.hypot(targetPos.x, targetPos.z);
    if (horiz > 78) {
      targetPos.x *= 78 / horiz;
      targetPos.z *= 78 / horiz;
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
      if (this.camBlend.t >= 1) this.camBlend = null;
    } else {
      const k = cut || this.reducedMotion ? 1 : 1 - Math.pow(0.0001, Math.min(dt, 0.05));
      // Look and position smooth at matched rates in flight/replay:
      // a look that snaps while the position lags bends the ball's
      // apparent path.
      const lookK = cut || this.reducedMotion ? 1
        : state.camera === "flight" || state.camera === "replay"
          ? 1 - Math.pow(0.000001, Math.min(dt, 0.05))
          : 1 - Math.pow(0.000001, Math.min(dt, 0.05));
      this.camPos.lerp(targetPos, k);
      this.camLook.lerp(targetLook, lookK);
    }

    this.camera.position.copy(this.camPos);
    if (state.shake > 0 && !this.reducedMotion) {
      const amp = state.shake * 0.006;
      this.camera.position.x += (Math.random() - 0.5) * amp;
      this.camera.position.y += (Math.random() - 0.5) * amp;
    }
    this.camera.lookAt(this.camLook);
  }
}
