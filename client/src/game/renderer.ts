// Three.js WebGL renderer — the presentation layer only.
// Pure logic (physics, pitches, modes, catalog) knows nothing about this
// file, so a future Godot/Rust port replaces only this layer + input glue.
//
// World mapping: logic space is metres with home plate at the origin and
// +z toward centre field, x negative = left field. Three.js space flips z
// (outfield toward -z) so the batting camera sits at +z looking down -z
// with screen-right = right field. `v3()` converts logic -> three.
//
// Art direction: the original Homerun Battle 3D — realistic-proportioned
// stylized players (not chibi), natural night-stadium colours, clean
// arcade HUD handled by the shell.

import * as THREE from "three";
import { FIELD } from "./tuning";
import { wallRadiusAt, zoneToMetres } from "./physics";

export interface Look {
  skin: string; hairStyle: string; hairColor: string; face: string;
  jersey: string; jerseyAccent: string; pants: string; pantsAccent: string;
  cleats: string; glasses: string; eyePatch: string;
  helmet: string; helmetAccent: string; bat: string; batAccent: string;
}

export interface Particle {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  life: number; maxLife: number; color: string; size: number; gravity: number;
}

export type CameraMode = "menu" | "batting" | "flight" | "replay" | "customize";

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
  flightBall: { x: number; y: number; z: number } | null;
  trail: { x: number; y: number; z: number }[];
  /** Seconds since swing start, -1 idle. Contact lands ~0.09 s in. */
  swingT: number;
  /** Seconds since windup start (release at 0.85), -1 idle. */
  pitcherT: number;
  jumbotronText: string;
  particles: Particle[];
  shake: number;
  /** 0..1 impact flashes for board / pole hits. */
  boardFlash: number;
  poleFlash: number;
}

const v3 = (x: number, y: number, z: number) => new THREE.Vector3(x, y, -z);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);
const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);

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

/* ------------------------------------------------------------------ */
/* Humanoid rig: realistic proportions (~1.82 m), jointed for keyframed
   batting / pitching animation. Local space: +z = facing direction.   */
/* ------------------------------------------------------------------ */

interface Limb { joint: THREE.Group; elbow: THREE.Group }
interface Rig {
  group: THREE.Group;
  pelvis: THREE.Group;
  torso: THREE.Group;
  head: THREE.Group;
  armL: Limb; armR: Limb;
  legL: Limb; legR: Limb;
  bat: THREE.Group;
  glove: THREE.Mesh;
  mats: {
    skin: THREE.MeshStandardMaterial; jersey: THREE.MeshStandardMaterial;
    jerseyAccent: THREE.MeshStandardMaterial; pants: THREE.MeshStandardMaterial;
    pantsAccent: THREE.MeshStandardMaterial; cleats: THREE.MeshStandardMaterial;
    hair: THREE.MeshStandardMaterial; helmet: THREE.MeshStandardMaterial;
    helmetAccent: THREE.MeshStandardMaterial; bat: THREE.MeshStandardMaterial;
    batAccent: THREE.MeshStandardMaterial; glove: THREE.MeshStandardMaterial;
    dark: THREE.MeshStandardMaterial;
  };
  hairVariants: Record<string, THREE.Group>;
  helmet: THREE.Group;
  cap: THREE.Group;
  glasses: THREE.Group;
  patch: THREE.Group;
  beard: THREE.Mesh;
  winkEye: THREE.Mesh;
  numberMat: THREE.MeshBasicMaterial;
}

function capsule(r: number, len: number, mat: THREE.Material): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.CapsuleGeometry(r, len, 6, 14), mat);
  m.castShadow = true;
  return m;
}

function limbSegment(r: number, len: number, mat: THREE.Material): { joint: THREE.Group; mesh: THREE.Mesh } {
  const joint = new THREE.Group();
  const mesh = capsule(r, len, mat);
  mesh.position.y = -len / 2;
  joint.add(mesh);
  return { joint, mesh };
}

function buildRig(): Rig {
  const mats: Rig["mats"] = {
    skin: std("#b97a4e", 0.62),
    jersey: std("#f8fafc", 0.82),
    jerseyAccent: std("#1d4ed8", 0.7),
    pants: std("#f1f5f9", 0.85),
    pantsAccent: std("#f1f5f9", 0.85),
    cleats: std("#334155", 0.5),
    hair: std("#1c1c22", 0.9),
    helmet: std("#1d4ed8", 0.32, 0.08),
    helmetAccent: std("#f8fafc", 0.4),
    bat: std("#c98a4b", 0.55),
    batAccent: std("#8a5a2b", 0.55),
    glove: std("#7c4a21", 0.85),
    dark: std("#17171c", 0.6),
  };

  const group = new THREE.Group();
  const pelvis = new THREE.Group();
  pelvis.position.y = 0.98;
  group.add(pelvis);

  // Pelvis / belt
  const hips = new THREE.Mesh(new THREE.SphereGeometry(0.165, 20, 14), mats.pants);
  hips.scale.set(1.12, 0.78, 0.82);
  hips.castShadow = true;
  pelvis.add(hips);
  const belt = new THREE.Mesh(new THREE.CylinderGeometry(0.175, 0.185, 0.055, 20), mats.jerseyAccent);
  belt.scale.z = 0.8;
  belt.position.y = 0.075;
  pelvis.add(belt);

  // Torso (jersey) — tapered capsule, slightly flattened
  const torso = new THREE.Group();
  torso.position.y = 0.08;
  pelvis.add(torso);
  const chest = capsule(0.175, 0.3, mats.jersey);
  chest.position.y = 0.26;
  chest.scale.set(1.18, 1, 0.74);
  torso.add(chest);
  const collar = new THREE.Mesh(new THREE.TorusGeometry(0.085, 0.022, 8, 20), mats.jerseyAccent);
  collar.rotation.x = Math.PI / 2;
  collar.position.y = 0.5;
  torso.add(collar);
  // Button placket (front) + number (back)
  const placket = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.4, 0.012), mats.jerseyAccent);
  placket.position.set(0, 0.26, 0.132);
  torso.add(placket);
  const numberMat = new THREE.MeshBasicMaterial({ transparent: true });
  const number = new THREE.Mesh(new THREE.PlaneGeometry(0.24, 0.24), numberMat);
  number.position.set(0, 0.3, -0.136);
  number.rotation.y = Math.PI;
  torso.add(number);

  // Head
  const head = new THREE.Group();
  head.position.y = 0.58;
  torso.add(head);
  const skull = new THREE.Mesh(new THREE.SphereGeometry(0.122, 24, 18), mats.skin);
  skull.scale.set(0.92, 1.08, 0.98);
  skull.position.y = 0.1;
  skull.castShadow = true;
  head.add(skull);
  const jaw = new THREE.Mesh(new THREE.SphereGeometry(0.09, 18, 12), mats.skin);
  jaw.scale.set(0.9, 0.8, 0.95);
  jaw.position.set(0, 0.015, 0.018);
  head.add(jaw);
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.02, 0.045, 10), mats.skin);
  nose.rotation.x = Math.PI / 2;
  nose.position.set(0, 0.075, 0.125);
  head.add(nose);
  for (const side of [-1, 1]) {
    const ear = new THREE.Mesh(new THREE.SphereGeometry(0.028, 10, 8), mats.skin);
    ear.position.set(side * 0.112, 0.09, 0);
    head.add(ear);
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.0135, 10, 8), mats.dark);
    eye.position.set(side * 0.045, 0.115, 0.108);
    eye.name = side < 0 ? "eyeL" : "eyeR";
    head.add(eye);
    const brow = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.009, 0.01), mats.hair);
    brow.position.set(side * 0.047, 0.15, 0.112);
    brow.rotation.z = side * -0.12;
    head.add(brow);
  }
  const mouth = new THREE.Mesh(new THREE.TorusGeometry(0.032, 0.007, 8, 16, Math.PI), std("#7c2d12", 0.7));
  mouth.position.set(0, 0.028, 0.105);
  mouth.rotation.z = Math.PI;
  head.add(mouth);
  const beard = new THREE.Mesh(new THREE.SphereGeometry(0.105, 18, 12), mats.hair);
  beard.scale.set(0.95, 0.95, 0.95);
  beard.position.set(0, -0.01, 0.035);
  beard.visible = false;
  head.add(beard);

  // Hair variants (toggled by look)
  const hairVariants: Record<string, THREE.Group> = {};
  const mkHair = (id: string, build: (g: THREE.Group) => void) => {
    const g = new THREE.Group();
    build(g);
    g.visible = false;
    head.add(g);
    hairVariants[id] = g;
  };
  mkHair("hair-spiky", (g) => {
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.128, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.55), mats.hair);
    cap.position.y = 0.115; cap.scale.set(0.95, 1.05, 1);
    g.add(cap);
    for (let i = -2; i <= 2; i++) {
      const spike = new THREE.Mesh(new THREE.ConeGeometry(0.032, 0.13, 8), mats.hair);
      spike.position.set(i * 0.045, 0.27, -0.01 + Math.abs(i) * -0.012);
      spike.rotation.z = i * -0.22;
      spike.castShadow = true;
      g.add(spike);
    }
  });
  mkHair("hair-buzz", (g) => {
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.126, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.6), mats.hair);
    cap.position.y = 0.108; cap.scale.set(0.94, 1.06, 0.99);
    g.add(cap);
  });
  mkHair("hair-mohawk", (g) => {
    const fin = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.17, 0.24), mats.hair);
    fin.position.set(0, 0.27, -0.01);
    fin.castShadow = true;
    g.add(fin);
  });
  mkHair("hair-long", (g) => {
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.13, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.62), mats.hair);
    cap.position.y = 0.11;
    g.add(cap);
    const back = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.42, 0.07), mats.hair);
    back.position.set(0, -0.08, -0.105);
    back.castShadow = true;
    g.add(back);
    for (const side of [-1, 1]) {
      const sideLock = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.3, 0.08), mats.hair);
      sideLock.position.set(side * 0.115, -0.03, 0.01);
      g.add(sideLock);
    }
  });
  mkHair("hair-afro", (g) => {
    const puff = new THREE.Mesh(new THREE.SphereGeometry(0.185, 20, 16), mats.hair);
    puff.position.y = 0.19;
    puff.castShadow = true;
    g.add(puff);
  });
  mkHair("hair-bald", () => { /* clean shave */ });

  // Batting helmet (shell + ear flap + brim) and pitcher's cap
  const helmet = new THREE.Group();
  const shell = new THREE.Mesh(new THREE.SphereGeometry(0.142, 24, 16, 0, Math.PI * 2, 0, Math.PI * 0.62), mats.helmet);
  shell.position.y = 0.115;
  shell.scale.set(0.96, 1.05, 1.02);
  shell.castShadow = true;
  helmet.add(shell);
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.02, 0.26), mats.helmetAccent);
  stripe.position.set(0, 0.252, -0.005);
  helmet.add(stripe);
  const earFlap = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.025, 16), mats.helmet);
  earFlap.rotation.z = Math.PI / 2;
  earFlap.position.set(-0.125, 0.045, 0.01);
  helmet.add(earFlap);
  const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.014, 16, 1, false, -0.9, 1.8), mats.helmet);
  brim.position.set(0, 0.145, 0.1);
  helmet.add(brim);
  head.add(helmet);

  const cap = new THREE.Group();
  const capShell = new THREE.Mesh(new THREE.SphereGeometry(0.132, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.52), mats.helmet);
  capShell.position.y = 0.112;
  capShell.castShadow = true;
  cap.add(capShell);
  const capBrim = new THREE.Mesh(new THREE.CylinderGeometry(0.105, 0.105, 0.012, 16, 1, false, -0.85, 1.7), mats.helmetAccent);
  capBrim.position.set(0, 0.138, 0.105);
  cap.add(capBrim);
  cap.visible = false;
  head.add(cap);

  // Glasses / shades + eye patch
  const glasses = new THREE.Group();
  const lensMat = std("#111827", 0.25, 0.3);
  for (const side of [-1, 1]) {
    const lens = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.05, 0.014), lensMat);
    lens.position.set(side * 0.048, 0.115, 0.118);
    lens.name = "lens";
    glasses.add(lens);
    const temple = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.012, 0.11), lensMat);
    temple.position.set(side * 0.09, 0.13, 0.06);
    glasses.add(temple);
  }
  const bridge = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.012, 0.012), lensMat);
  bridge.position.set(0, 0.125, 0.118);
  glasses.add(bridge);
  glasses.visible = false;
  head.add(glasses);

  const patch = new THREE.Group();
  const patchDisc = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.042, 0.014, 16), mats.dark);
  patchDisc.rotation.x = Math.PI / 2;
  patchDisc.position.set(0.048, 0.115, 0.115);
  patch.add(patchDisc);
  const strap = new THREE.Mesh(new THREE.TorusGeometry(0.125, 0.008, 6, 24), mats.dark);
  strap.position.y = 0.1;
  strap.rotation.x = Math.PI / 2 - 0.5;
  strap.rotation.y = 0.4;
  patch.add(strap);
  patch.visible = false;
  head.add(patch);

  // Arms: shoulder -> elbow -> hand. Sleeve on upper arm, skin forearm.
  const buildArm = (side: number): Limb => {
    const shoulder = new THREE.Group();
    shoulder.position.set(side * 0.215, 0.44, 0);
    torso.add(shoulder);
    const upper = limbSegment(0.058, 0.24, mats.jersey);
    shoulder.add(upper.joint);
    const sleeveBand = new THREE.Mesh(new THREE.CylinderGeometry(0.064, 0.064, 0.05, 14), mats.jerseyAccent);
    sleeveBand.position.y = -0.2;
    upper.joint.add(sleeveBand);
    const elbow = new THREE.Group();
    elbow.position.y = -0.3;
    upper.joint.add(elbow);
    const fore = limbSegment(0.047, 0.22, mats.skin);
    elbow.add(fore.joint);
    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.052, 14, 10), mats.skin);
    hand.scale.set(0.85, 1.15, 0.9);
    hand.position.y = -0.3;
    hand.castShadow = true;
    fore.joint.add(hand);
    return { joint: shoulder, elbow };
  };
  const armL = buildArm(-1);
  const armR = buildArm(1);

  // Glove on the pitcher's left hand
  const glove = new THREE.Mesh(new THREE.SphereGeometry(0.105, 16, 12), mats.glove);
  glove.scale.set(1, 1.25, 0.62);
  glove.position.set(0, -0.34, 0.03);
  glove.castShadow = true;
  glove.visible = false;
  armL.elbow.add(glove);

  // Legs: hip -> knee -> cleat. Pants thigh + shin, accent stripe.
  const buildLeg = (side: number): Limb => {
    const hip = new THREE.Group();
    hip.position.set(side * 0.105, -0.04, 0);
    pelvis.add(hip);
    const thigh = limbSegment(0.082, 0.34, mats.pants);
    hip.add(thigh.joint);
    const stripeMesh = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.4, 0.02), mats.pantsAccent);
    stripeMesh.position.set(side * 0.082, -0.2, 0);
    thigh.joint.add(stripeMesh);
    const knee = new THREE.Group();
    knee.position.y = -0.44;
    thigh.joint.add(knee);
    const shin = limbSegment(0.062, 0.32, mats.pants);
    knee.add(shin.joint);
    const cleat = new THREE.Mesh(new THREE.BoxGeometry(0.095, 0.06, 0.27), mats.cleats);
    cleat.position.set(0, -0.46, 0.055);
    cleat.castShadow = true;
    shin.joint.add(cleat);
    const sole = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.025, 0.28), mats.dark);
    sole.position.set(0, -0.5, 0.055);
    shin.joint.add(sole);
    return { joint: hip, elbow: knee };
  };
  const legL = buildLeg(-1);
  const legR = buildLeg(1);

  // Bat: lathe profile, knob -> handle -> barrel. Origin at the knob,
  // +y along the barrel so rotations read like a swing plane.
  const bat = new THREE.Group();
  const profile: THREE.Vector2[] = [
    new THREE.Vector2(0.001, 0), new THREE.Vector2(0.032, 0.005),
    new THREE.Vector2(0.02, 0.03), new THREE.Vector2(0.017, 0.3),
    new THREE.Vector2(0.021, 0.52), new THREE.Vector2(0.034, 0.72),
    new THREE.Vector2(0.04, 0.84), new THREE.Vector2(0.036, 0.9),
    new THREE.Vector2(0.001, 0.915),
  ];
  const batMesh = new THREE.Mesh(new THREE.LatheGeometry(profile, 20), mats.bat);
  batMesh.castShadow = true;
  bat.add(batMesh);
  const batBand = new THREE.Mesh(new THREE.CylinderGeometry(0.0415, 0.039, 0.09, 20), mats.batAccent);
  batBand.position.y = 0.78;
  bat.add(batBand);
  const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.0195, 0.0195, 0.24, 12), mats.dark);
  grip.position.y = 0.15;
  bat.add(grip);
  group.add(bat);

  const winkEye = head.getObjectByName("eyeR") as THREE.Mesh;
  return {
    group, pelvis, torso, head, armL, armR, legL, legR, bat, glove,
    mats, hairVariants, helmet, cap, glasses, patch, beard, winkEye, numberMat,
  };
}

function applyLook(rig: Rig, look: Look, opts: { pitcher: boolean; front: boolean }) {
  const m = rig.mats;
  const set = (key: keyof Rig["mats"], color: string) => { m[key].color.set(color); };
  set("skin", look.skin);
  set("jersey", look.jersey);
  set("jerseyAccent", look.jerseyAccent);
  set("pants", look.pants);
  set("pantsAccent", look.pantsAccent === look.pants ? look.jerseyAccent : look.pantsAccent);
  set("cleats", look.cleats);
  set("hair", look.hairColor);
  set("helmet", look.helmet);
  set("helmetAccent", look.helmetAccent);
  set("bat", look.bat);
  set("batAccent", look.batAccent);
  for (const [id, g] of Object.entries(rig.hairVariants)) {
    g.visible = id === look.hairStyle && (opts.front || opts.pitcher || look.hairStyle === "hair-long" || look.hairStyle === "hair-afro");
  }
  rig.helmet.visible = !opts.pitcher && !opts.front;
  rig.cap.visible = opts.pitcher;
  rig.glove.visible = opts.pitcher;
  rig.bat.visible = !opts.pitcher;
  rig.glasses.visible = look.glasses !== "glasses-none";
  if (rig.glasses.visible) {
    const lensColor = look.glasses === "glasses-sport" ? "#0ea5e9"
      : look.glasses === "glasses-star" ? "#d97706" : "#111827";
    rig.glasses.traverse((o) => {
      if (o instanceof THREE.Mesh) (o.material as THREE.MeshStandardMaterial).color.set(lensColor);
    });
  }
  rig.patch.visible = look.eyePatch !== "patch-none";
  rig.beard.visible = look.face === "face-beard";
  rig.winkEye.scale.y = look.face === "face-wink" ? 0.15 : 1;
}

/* ------------------------------------------------------------------ */
/* Poses. Batter local space: group rotated so his chest faces screen-
   right (first-base side), left shoulder to the pitcher. A pose is a
   flat record of joint angles; keyframes interpolate with easing.     */
/* ------------------------------------------------------------------ */

interface Pose {
  pelvisY: number; pelvisRotY: number; shiftX: number; shiftZ: number;
  torsoRotY: number; torsoTiltX: number; torsoTiltZ: number; headRotY: number;
  armL: [number, number, number]; armR: [number, number, number]; // shoulderX, shoulderZ, elbowX
  legL: [number, number]; legR: [number, number]; // hipX, kneeX
  batPos: [number, number, number]; batRot: [number, number, number];
}

const STANCE: Pose = {
  pelvisY: 0.94, pelvisRotY: 0.12, shiftX: 0, shiftZ: 0,
  torsoRotY: 0.28, torsoTiltX: 0.14, torsoTiltZ: 0.05, headRotY: -0.55,
  armL: [-1.15, 0.55, -1.5], armR: [-0.55, -0.75, -2.0],
  legL: [-0.18, 0.3], legR: [0.22, 0.38],
  batPos: [0.34, 1.52, -0.3], batRot: [0.5, 0, -0.85],
};
const LOAD: Pose = {
  ...STANCE,
  pelvisY: 0.92, pelvisRotY: 0.3, shiftZ: 0.07,
  torsoRotY: 0.52, headRotY: -0.72,
  armL: [-1.25, 0.62, -1.65], armR: [-0.45, -0.85, -2.15],
  legL: [-0.42, 0.55], legR: [0.3, 0.5],
  batPos: [0.38, 1.58, -0.38], batRot: [0.62, 0, -1.0],
};
const CONTACT: Pose = {
  pelvisY: 0.95, pelvisRotY: -0.55, shiftX: -0.05, shiftZ: -0.1,
  torsoRotY: -0.42, torsoTiltX: 0.2, torsoTiltZ: -0.08, headRotY: -0.25,
  armL: [-1.5, 0.15, -0.25], armR: [-1.35, -0.2, -0.35],
  legL: [-0.08, 0.12], legR: [0.42, 0.62],
  batPos: [0.05, 1.18, 0.42], batRot: [1.45, 0, 0.12],
};
const FOLLOW: Pose = {
  pelvisY: 0.97, pelvisRotY: -0.95, shiftX: -0.08, shiftZ: -0.14,
  torsoRotY: -0.85, torsoTiltX: 0.1, torsoTiltZ: -0.16, headRotY: -0.5,
  armL: [-1.9, 0.7, -1.7], armR: [-1.6, -0.5, -1.9],
  legL: [-0.05, 0.18], legR: [0.55, 0.85],
  batPos: [-0.3, 1.62, -0.32], batRot: [2.2, 0, 0.9],
};
const PRESENT: Pose = {
  pelvisY: 0.98, pelvisRotY: 0, shiftX: 0, shiftZ: 0,
  torsoRotY: 0.06, torsoTiltX: 0.02, torsoTiltZ: 0, headRotY: 0,
  armL: [0.12, 0.22, -0.25], armR: [-0.7, -0.55, -2.3],
  legL: [-0.04, 0.08], legR: [0.06, 0.1],
  batPos: [0.3, 1.34, 0.08], batRot: [0.25, 0, -0.35],
};

function mixPose(a: Pose, b: Pose, t: number): Pose {
  const m = (x: number, y: number) => lerp(x, y, t);
  const m3 = (x: [number, number, number], y: [number, number, number]): [number, number, number] =>
    [m(x[0], y[0]), m(x[1], y[1]), m(x[2], y[2])];
  const m2 = (x: [number, number], y: [number, number]): [number, number] => [m(x[0], y[0]), m(x[1], y[1])];
  return {
    pelvisY: m(a.pelvisY, b.pelvisY), pelvisRotY: m(a.pelvisRotY, b.pelvisRotY),
    shiftX: m(a.shiftX, b.shiftX), shiftZ: m(a.shiftZ, b.shiftZ),
    torsoRotY: m(a.torsoRotY, b.torsoRotY), torsoTiltX: m(a.torsoTiltX, b.torsoTiltX),
    torsoTiltZ: m(a.torsoTiltZ, b.torsoTiltZ), headRotY: m(a.headRotY, b.headRotY),
    armL: m3(a.armL, b.armL), armR: m3(a.armR, b.armR),
    legL: m2(a.legL, b.legL), legR: m2(a.legR, b.legR),
    batPos: m3(a.batPos, b.batPos), batRot: m3(a.batRot, b.batRot),
  };
}

function applyPose(rig: Rig, p: Pose) {
  rig.pelvis.position.set(p.shiftX, p.pelvisY, p.shiftZ);
  rig.pelvis.rotation.y = p.pelvisRotY;
  rig.torso.rotation.set(p.torsoTiltX, p.torsoRotY, p.torsoTiltZ);
  rig.head.rotation.y = p.headRotY;
  rig.armL.joint.rotation.set(p.armL[0], 0, p.armL[1]);
  rig.armL.elbow.rotation.x = p.armL[2];
  rig.armR.joint.rotation.set(p.armR[0], 0, p.armR[1]);
  rig.armR.elbow.rotation.x = p.armR[2];
  rig.legL.joint.rotation.x = p.legL[0];
  rig.legL.elbow.rotation.x = p.legL[1];
  rig.legR.joint.rotation.x = p.legR[0];
  rig.legR.elbow.rotation.x = p.legR[1];
  rig.bat.position.set(p.batPos[0], p.batPos[1], p.batPos[2]);
  rig.bat.rotation.set(p.batRot[0], p.batRot[1], p.batRot[2]);
}

/** Batter pose for a moment in time. swingT seconds since tap (contact
 *  at 0.09 s, follow-through hold, ease back to stance by ~1.15 s);
 *  coil builds as the pitch approaches. */
function batterPose(state: SceneState): Pose {
  const t = state.time;
  if (state.camera === "customize") {
    const p = { ...PRESENT };
    p.pelvisY += Math.sin(t * 1.8) * 0.008;
    p.batRot = [PRESENT.batRot[0] + Math.sin(t * 1.8) * 0.04, 0, PRESENT.batRot[2]];
    return p;
  }
  if (state.swingT >= 0) {
    const s = state.swingT;
    if (s < 0.09) return mixPose(LOAD, CONTACT, easeInOut(s / 0.09));
    if (s < 0.3) return mixPose(CONTACT, FOLLOW, easeOut((s - 0.09) / 0.21));
    if (s < 0.58) {
      const p = { ...FOLLOW };
      p.pelvisY += Math.sin((s - 0.3) * 6) * 0.006; // settle breathing in the hold
      return p;
    }
    if (s < 1.15) return mixPose(FOLLOW, STANCE, easeInOut((s - 0.58) / 0.57));
    return STANCE;
  }
  // Idle stance: bat waggle + coil as the pitch gets close.
  const coil = state.pitchT > 0 ? clamp((state.pitchT - 0.45) / 0.55, 0, 1) : 0;
  const base = mixPose(STANCE, LOAD, coil * 0.85);
  const waggle = Math.sin(t * 3.4) * 0.05 * (1 - coil);
  base.batRot = [base.batRot[0] + waggle, 0, base.batRot[2] + waggle * 0.7];
  base.pelvisY += Math.sin(t * 2.6) * 0.012;
  base.armR = [base.armR[0] + waggle * 0.5, base.armR[1], base.armR[2]];
  return base;
}

const P_SET: Pose = {
  pelvisY: 0.97, pelvisRotY: 0, shiftX: 0, shiftZ: 0,
  torsoRotY: 0.15, torsoTiltX: 0.16, torsoTiltZ: 0, headRotY: -0.1,
  armL: [-0.85, 0.3, -1.15], armR: [-0.85, -0.3, -1.15],
  legL: [-0.1, 0.16], legR: [0.12, 0.2],
  batPos: [0, 0, 0], batRot: [0, 0, 0],
};
const P_LIFT: Pose = {
  ...P_SET,
  pelvisY: 0.99, pelvisRotY: 0.42, torsoRotY: 0.5, headRotY: -0.45,
  armL: [-0.7, 0.45, -1.3], armR: [0.55, -0.5, -0.4],
  legL: [-1.35, 1.55], legR: [0.05, 0.28],
};
const P_RELEASE: Pose = {
  pelvisY: 0.9, pelvisRotY: -0.5, shiftX: 0, shiftZ: 0.34,
  torsoRotY: -0.45, torsoTiltX: 0.42, torsoTiltZ: 0.14, headRotY: 0.1,
  armL: [-0.4, 0.85, -0.9], armR: [-2.75, -0.25, -0.18],
  legL: [-0.5, 0.3], legR: [0.75, 0.9],
  batPos: [0, 0, 0], batRot: [0, 0, 0],
};
const P_FOLLOW: Pose = {
  ...P_RELEASE,
  pelvisY: 0.88, shiftZ: 0.48, torsoTiltX: 0.58,
  armR: [-0.9, -0.7, -0.5], armL: [-0.2, 0.7, -1.1],
  legR: [1.15, 1.5],
};

function pitcherPose(state: SceneState): Pose {
  const t = state.pitcherT;
  if (t < 0) {
    const p = { ...P_SET };
    p.pelvisY += Math.sin(state.time * 2.1) * 0.01;
    return p;
  }
  if (t < 0.42) return mixPose(P_SET, P_LIFT, easeInOut(t / 0.42));
  if (t < 0.85) return mixPose(P_LIFT, P_RELEASE, easeInOut((t - 0.42) / 0.43));
  if (t < 1.2) return mixPose(P_RELEASE, P_FOLLOW, easeOut((t - 0.85) / 0.35));
  if (t < 1.9) return mixPose(P_FOLLOW, P_SET, easeInOut((t - 1.2) / 0.7));
  return P_SET;
}

/* ------------------------------------------------------------------ */
/* Stadium construction                                                */
/* ------------------------------------------------------------------ */

const AD_COPY: [string, string, string][] = [
  ["HOME RUN BATTLE", "#123a7a", "#ffffff"],
  ["GOLD BALLS", "#8a5a10", "#fff7dd"],
  ["SLUGGER GEAR", "#14532d", "#e7f6ec"],
  ["ARCADE MODE", "#7f1d2d", "#ffe9ec"],
  ["DUEL NIGHTS", "#1e3a5f", "#dbeafe"],
  ["CLASSIC 10 OUTS", "#334155", "#f1f5f9"],
];

function adTexture(copy: [string, string, string]): THREE.CanvasTexture {
  return canvasTexture(512, 128, (c) => {
    c.fillStyle = copy[1];
    c.fillRect(0, 0, 512, 128);
    c.strokeStyle = "rgba(255,255,255,0.35)";
    c.lineWidth = 4;
    c.strokeRect(8, 8, 496, 112);
    c.fillStyle = copy[2];
    c.font = "900 52px system-ui, sans-serif";
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillText(copy[0], 256, 66, 470);
  });
}

function grassTexture(): THREE.CanvasTexture {
  const tex = canvasTexture(256, 256, (c) => {
    c.fillStyle = "#2a7236";
    c.fillRect(0, 0, 256, 256);
    c.fillStyle = "#37934a";
    c.fillRect(0, 0, 256, 128);
    // speckle so the surface doesn't read flat
    let seed = 7;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    for (let i = 0; i < 2600; i++) {
      c.fillStyle = rnd() > 0.5 ? "rgba(255,255,255,0.045)" : "rgba(0,0,0,0.06)";
      c.fillRect(rnd() * 256, rnd() * 256, 2, 2);
    }
  });
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(26, 26);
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

function flatShape(points: [number, number][], y: number, mat: THREE.Material): THREE.Mesh {
  const shape = new THREE.Shape();
  points.forEach(([x, z], i) => {
    if (i === 0) shape.moveTo(x, z); else shape.lineTo(x, z);
  });
  shape.closePath();
  const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shape), mat);
  mesh.rotation.x = Math.PI / 2; // shape XY -> ground XZ (logic z)
  mesh.position.y = y;
  mesh.receiveShadow = true;
  return mesh;
}

/** Arc band on the ground between two radii, logic-space angles. */
function arcBand(r0: number, r1: number, a0: number, a1: number, y: number, mat: THREE.Material, radiusAt?: (deg: number) => number): THREE.Mesh {
  const seg = 48;
  const positions: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i <= seg; i++) {
    const deg = a0 + ((a1 - a0) * i) / seg;
    const rad = (deg * Math.PI) / 180;
    const outer = radiusAt ? radiusAt(deg) : r1;
    const inner = radiusAt ? outer - (r1 - r0) : r0;
    positions.push(Math.sin(rad) * inner, y, -Math.cos(rad) * inner);
    positions.push(Math.sin(rad) * outer, y, -Math.cos(rad) * outer);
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

interface Stadium {
  group: THREE.Group;
  jumbotronCanvas: HTMLCanvasElement;
  jumbotronTexture: THREE.CanvasTexture;
  jumbotronMat: THREE.MeshBasicMaterial;
  poleMats: THREE.MeshStandardMaterial[];
}

function buildStadium(): Stadium {
  const group = new THREE.Group();

  // Sky dome: deep night blue grading to a lighter horizon.
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(420, 24, 14),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        top: { value: new THREE.Color("#0a1e42") },
        mid: { value: new THREE.Color("#1c447e") },
        low: { value: new THREE.Color("#4a7db5") },
      },
      vertexShader: "varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
      fragmentShader: `varying vec3 vP; uniform vec3 top; uniform vec3 mid; uniform vec3 low;
        void main(){ float h = normalize(vP).y;
          vec3 c = h > 0.22 ? mix(mid, top, smoothstep(0.22, 0.75, h)) : mix(low, mid, smoothstep(-0.05, 0.22, h));
          gl_FragColor = vec4(c, 1.0); }`,
    }),
  );
  group.add(sky);

  // Grass
  const grass = new THREE.Mesh(
    new THREE.CircleGeometry(230, 48),
    new THREE.MeshStandardMaterial({ map: grassTexture(), roughness: 1 }),
  );
  grass.rotation.x = -Math.PI / 2;
  grass.position.y = -0.02;
  grass.receiveShadow = true;
  group.add(grass);

  // Warning track along the wall arc
  group.add(arcBand(0, 4.5, -47, 47, 0.015, std("#9a6a42", 1), (deg) => wallRadiusAt(deg) + 0.1));

  // Infield dirt diamond + inner grass
  const dirt = std("#9c6b3f", 1);
  group.add(flatShape([[0, -3.2], [15.5, 12.3], [0, 27.8], [-15.5, 12.3]], 0.02, dirt));
  group.add(flatShape([[0, 1.2], [11.5, 12.7], [0, 24.2], [-11.5, 12.7]], 0.035, std("#2f8340", 1)));
  const mound = new THREE.Mesh(new THREE.CylinderGeometry(2.7, 3.1, 0.42, 28), dirt);
  mound.position.copy(v3(0, 0.12, FIELD.moundZ));
  mound.receiveShadow = true;
  group.add(mound);
  const rubber = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.05, 0.16), std("#f8fafc", 0.8));
  rubber.position.copy(v3(0, 0.35, FIELD.moundZ));
  group.add(rubber);
  const homeCircle = new THREE.Mesh(new THREE.CircleGeometry(1.75, 28), dirt);
  homeCircle.rotation.x = -Math.PI / 2;
  homeCircle.position.y = 0.03;
  homeCircle.receiveShadow = true;
  group.add(homeCircle);

  // Bases + foul lines + batter boxes
  const white = std("#f8fafc", 0.85);
  for (const [bx, bz] of [[12.7, 12.7], [0, 25.4], [-12.7, 12.7]] as [number, number][]) {
    const base = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.09, 0.42), white);
    base.position.copy(v3(bx, 0.06, bz));
    base.rotation.y = Math.PI / 4;
    group.add(base);
  }
  for (const side of [-1, 1]) {
    const lineLen = Math.hypot(FIELD.foulPoleX, FIELD.foulPoleZ);
    const line = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.02, lineLen), white);
    line.position.copy(v3((side * FIELD.foulPoleX) / 2, 0.04, FIELD.foulPoleZ / 2));
    line.rotation.y = side * Math.PI / 4;
    group.add(line);
    // batter box outline
    const boxMat = white;
    const mkBar = (w: number, d: number, x: number, z: number) => {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(w, 0.02, d), boxMat);
      bar.position.copy(v3(x, 0.045, z));
      group.add(bar);
    };
    const x0 = side * 0.72;
    const x1 = side * 2.0;
    mkBar(Math.abs(x1 - x0), 0.07, (x0 + x1) / 2, -1.15);
    mkBar(Math.abs(x1 - x0), 0.07, (x0 + x1) / 2, 1.15);
    mkBar(0.07, 2.3, x1, 0);
  }
  const plate = flatShape([[-0.36, -0.28], [0.36, -0.28], [0.36, 0.22], [0, 0.52], [-0.36, 0.22]], 0.05, white);
  group.add(plate);

  // Outfield wall segments with ad boards + yellow rail
  const wallMat = std("#14532d", 0.85);
  const railMat = std("#e8c832", 0.55);
  const adMats = AD_COPY.map((copy) => new THREE.MeshStandardMaterial({ map: adTexture(copy), roughness: 0.8 }));
  for (let deg = -45; deg < 45; deg += 3) {
    const mid = deg + 1.5;
    const rad = (mid * Math.PI) / 180;
    const r = wallRadiusAt(mid);
    const segLen = (3 * Math.PI) / 180 * r + 0.15;
    const seg = new THREE.Mesh(new THREE.BoxGeometry(segLen, FIELD.wallHeight, 0.5), wallMat);
    seg.position.set(Math.sin(rad) * r, FIELD.wallHeight / 2, -Math.cos(rad) * r);
    seg.rotation.y = -rad;
    group.add(seg);
    const rail = new THREE.Mesh(new THREE.BoxGeometry(segLen, 0.14, 0.56), railMat);
    rail.position.set(Math.sin(rad) * r, FIELD.wallHeight + 0.05, -Math.cos(rad) * r);
    rail.rotation.y = -rad;
    group.add(rail);
    if (Math.round((deg + 45) / 3) % 2 === 0) {
      const ad = new THREE.Mesh(
        new THREE.PlaneGeometry(segLen * 1.92, 2.5),
        adMats[Math.abs(Math.round(deg / 6)) % adMats.length],
      );
      const rr = r - 0.28;
      ad.position.set(Math.sin(rad) * rr, 2.05, -Math.cos(rad) * rr);
      ad.rotation.y = -rad + Math.PI;
      group.add(ad);
    }
  }

  // Foul poles: yellow cylinder + fair-side wing
  const poleMats: THREE.MeshStandardMaterial[] = [];
  for (const side of [-1, 1]) {
    const poleMat = std("#e8c832", 0.45, 0.15);
    poleMat.emissive = new THREE.Color("#e8c832");
    poleMat.emissiveIntensity = 0;
    poleMats.push(poleMat);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.2, FIELD.foulPoleHeight, 14), poleMat);
    pole.position.copy(v3(side * FIELD.foulPoleX, FIELD.foulPoleHeight / 2, FIELD.foulPoleZ));
    pole.castShadow = true;
    group.add(pole);
    const wing = new THREE.Mesh(new THREE.BoxGeometry(0.65, FIELD.foulPoleHeight * 0.72, 0.05), poleMat);
    wing.position.copy(v3(side * (FIELD.foulPoleX - 0.42), FIELD.foulPoleHeight * 0.55, FIELD.foulPoleZ - 0.42));
    wing.rotation.y = side * Math.PI / 4;
    group.add(wing);
  }

  // Grandstand tiers + crowd (instanced) behind the wall
  const concrete = std("#2e4470", 0.95);
  const concrete2 = std("#24365c", 0.95);
  for (let tier = 0; tier < 4; tier++) {
    const r0 = 121 + tier * 7.5;
    const y = 5 + tier * 5.2;
    for (let deg = -57; deg < 57; deg += 4) {
      const mid = deg + 2;
      const rad = (mid * Math.PI) / 180;
      const segLen = (4 * Math.PI) / 180 * r0 + 0.2;
      const seg = new THREE.Mesh(new THREE.BoxGeometry(segLen, 5.4, 8), tier % 2 ? concrete : concrete2);
      seg.position.set(Math.sin(rad) * r0, y, -Math.cos(rad) * r0);
      seg.rotation.y = -rad;
      group.add(seg);
    }
  }
  const crowdCount = 3200;
  const crowd = new THREE.InstancedMesh(
    new THREE.CapsuleGeometry(0.27, 0.5, 3, 8),
    new THREE.MeshStandardMaterial({ roughness: 0.95 }),
    crowdCount,
  );
  const crowdColors = ["#d8dee9", "#b8c4d8", "#8fa3c0", "#c9a86a", "#a65a5a", "#5a7a9a", "#e3e7ee", "#7a8a6a", "#c4b8a8", "#6a6f8a"];
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  let seed = 1234;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let i = 0; i < crowdCount; i++) {
    const deg = -56 + rnd() * 112;
    const rad = (deg * Math.PI) / 180;
    const tier = Math.floor(rnd() * 4);
    const r = 119 + tier * 7.5 + rnd() * 5.5;
    dummy.position.set(Math.sin(rad) * r, 7.6 + tier * 5.2 + rnd() * 1.4, -Math.cos(rad) * r);
    dummy.rotation.y = -rad + Math.PI + (rnd() - 0.5) * 0.4;
    const s = 0.85 + rnd() * 0.35;
    dummy.scale.set(s, s, s);
    dummy.updateMatrix();
    crowd.setMatrixAt(i, dummy.matrix);
    crowd.setColorAt(i, color.set(crowdColors[Math.floor(rnd() * crowdColors.length)] ?? "#d8dee9"));
  }
  group.add(crowd);
  // Roof rim
  for (let deg = -57; deg < 57; deg += 4) {
    const mid = deg + 2;
    const rad = (mid * Math.PI) / 180;
    const segLen = (4 * Math.PI) / 180 * 148 + 0.2;
    const seg = new THREE.Mesh(new THREE.BoxGeometry(segLen, 0.5, 10), std("#16264d", 0.9));
    seg.position.set(Math.sin(rad) * 148, 27.5, -Math.cos(rad) * 148);
    seg.rotation.y = -rad;
    group.add(seg);
  }

  // Jumbotron in left-centre (the board you can hit)
  const j = FIELD.jumbotron;
  const jCanvas = document.createElement("canvas");
  jCanvas.width = 1024; jCanvas.height = 470;
  const jTexture = new THREE.CanvasTexture(jCanvas);
  jTexture.colorSpace = THREE.SRGBColorSpace;
  const jMat = new THREE.MeshBasicMaterial({ map: jTexture });
  const boardGroup = new THREE.Group();
  const frame = new THREE.Mesh(new THREE.BoxGeometry(j.w + 1.6, j.h + 1.6, j.depth), std("#101c38", 0.6, 0.2));
  frame.castShadow = true;
  boardGroup.add(frame);
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(j.w, j.h), jMat);
  screen.position.z = j.depth / 2 + 0.06;
  boardGroup.add(screen);
  for (const side of [-1, 1]) {
    const column = new THREE.Mesh(new THREE.BoxGeometry(1.1, j.y, 1.1), std("#334155", 0.7, 0.3));
    column.position.set(side * (j.w / 2 - 1.5), -j.y / 2, 0);
    boardGroup.add(column);
  }
  boardGroup.position.copy(v3(j.x, j.y, j.z));
  boardGroup.rotation.y = Math.atan2(j.x, j.z); // face home plate
  group.add(boardGroup);

  // Secondary scoreboard, right-centre (static ad)
  const side2 = new THREE.Mesh(
    new THREE.BoxGeometry(17, 7.5, 1.6),
    std("#101c38", 0.6, 0.2),
  );
  side2.position.copy(v3(38, 17.5, 112));
  side2.rotation.y = Math.atan2(38, 112);
  group.add(side2);
  const side2Face = new THREE.Mesh(
    new THREE.PlaneGeometry(15.6, 6.2),
    new THREE.MeshStandardMaterial({ map: adTexture(["SLUGGER STADIUM", "#123a7a", "#ffffff"]), roughness: 0.8 }),
  );
  side2Face.position.copy(v3(38, 17.5, 112));
  side2Face.rotation.y = Math.atan2(38, 112) + Math.PI;
  side2Face.translateZ(-0.86);
  group.add(side2Face);

  // Floodlight towers
  const glow = glowTexture();
  for (const deg of [-52, -26, 26, 52]) {
    const rad = (deg * Math.PI) / 180;
    const r = 138;
    const x = Math.sin(rad) * r;
    const z = -Math.cos(rad) * r;
    const tower = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.55, 34, 8), std("#3b4a63", 0.7, 0.4));
    tower.position.set(x, 17, z);
    group.add(tower);
    const head = new THREE.Mesh(new THREE.BoxGeometry(7.5, 2.6, 0.7), std("#1c2a47", 0.6, 0.3));
    head.position.set(x, 35, z);
    head.rotation.y = -rad;
    group.add(head);
    const lamps = new THREE.Mesh(
      new THREE.PlaneGeometry(7, 2.2),
      new THREE.MeshBasicMaterial({ color: "#fff6d8" }),
    );
    lamps.position.set(x, 35, z);
    lamps.rotation.y = -rad + Math.PI;
    lamps.translateZ(-0.4);
    group.add(lamps);
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glow, transparent: true, opacity: 0.55, depthWrite: false,
    }));
    sprite.position.set(x, 35, z);
    sprite.scale.set(26, 26, 1);
    group.add(sprite);
  }

  return { group, jumbotronCanvas: jCanvas, jumbotronTexture: jTexture, jumbotronMat: jMat, poleMats };
}

/* ------------------------------------------------------------------ */
/* Renderer + camera director                                          */
/* ------------------------------------------------------------------ */

const PITCHER_LOOK: Look = {
  skin: "#8a5a3b", hairStyle: "hair-buzz", hairColor: "#14141a", face: "face-focus",
  jersey: "#a31f2d", jerseyAccent: "#f8fafc", pants: "#e8ecf2", pantsAccent: "#a31f2d",
  cleats: "#1c1c22", glasses: "glasses-none", eyePatch: "patch-none",
  helmet: "#a31f2d", helmetAccent: "#f8fafc", bat: "#c98a4b", batAccent: "#8a5a2b",
};

export class Renderer {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private batter: Rig;
  private pitcher: Rig;
  private stadium: Stadium;
  private ball: THREE.Mesh;
  private flightBallMesh: THREE.Mesh;
  private reticle: THREE.Group;
  private reticleMats: THREE.MeshBasicMaterial[] = [];
  private zoneFrame: THREE.LineSegments;
  private trailLine: THREE.Line;
  private trailPositions = new Float32Array(90 * 3);
  private particles: THREE.Points;
  private particlePositions = new Float32Array(500 * 3);
  private particleColors = new Float32Array(500 * 3);
  private camPos = new THREE.Vector3(0, 4, 14);
  private camLook = new THREE.Vector3(0, 1.4, -20);
  private lastCamera: CameraMode | null = null;
  private flightCut = false;
  private lookKey = "";
  private jumbotronKey = "";
  private prevBoardFlash = 0;
  private reducedMotion = false;
  private w = 0;
  private h = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

    this.camera = new THREE.PerspectiveCamera(55, 1, 0.1, 900);
    this.scene.fog = new THREE.Fog("#1c3a66", 160, 420);

    // Night-stadium light rig: cool ambient, warm key with shadows, rim.
    this.scene.add(new THREE.HemisphereLight("#bcd3f2", "#1e4630", 0.85));
    const key = new THREE.DirectionalLight("#fff2d8", 2.4);
    key.position.set(26, 48, 30);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.left = -16; key.shadow.camera.right = 16;
    key.shadow.camera.top = 26; key.shadow.camera.bottom = -10;
    key.shadow.camera.near = 10; key.shadow.camera.far = 130;
    key.shadow.bias = -0.0004;
    key.target.position.set(0, 0, -10);
    this.scene.add(key, key.target);
    const rim = new THREE.DirectionalLight("#9fc2ff", 0.9);
    rim.position.set(-30, 26, -70);
    this.scene.add(rim);
    const fill = new THREE.DirectionalLight("#ffe9c4", 0.45);
    fill.position.set(-24, 18, 34);
    this.scene.add(fill);

    this.stadium = buildStadium();
    this.scene.add(this.stadium.group);

    this.batter = buildRig();
    this.batter.group.position.set(-1.55, 0, 0);
    this.scene.add(this.batter.group);
    this.pitcher = buildRig();
    this.pitcher.group.position.copy(v3(0, 0.33, FIELD.moundZ));
    applyLook(this.pitcher, PITCHER_LOOK, { pitcher: true, front: true });
    this.setNumber(this.pitcher, "34", "#f8fafc");
    this.scene.add(this.pitcher.group);

    // Balls (pitch + flight share the seam texture)
    const ballMat = new THREE.MeshStandardMaterial({ map: ballTexture(), roughness: 0.45 });
    this.ball = new THREE.Mesh(new THREE.SphereGeometry(0.062, 20, 14), ballMat);
    this.ball.castShadow = true;
    this.ball.visible = false;
    this.scene.add(this.ball);
    this.flightBallMesh = new THREE.Mesh(new THREE.SphereGeometry(0.062, 20, 14), ballMat);
    this.flightBallMesh.castShadow = true;
    this.flightBallMesh.visible = false;
    this.scene.add(this.flightBallMesh);

    // Glowing aim oval — the original's illuminated ellipse at the plate.
    this.reticle = new THREE.Group();
    const ringMat = new THREE.MeshBasicMaterial({ color: "#ffd23e", transparent: true, opacity: 0.95 });
    const innerMat = new THREE.MeshBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0.85 });
    this.reticleMats = [ringMat, innerMat];
    const outer = new THREE.Mesh(new THREE.TorusGeometry(0.44, 0.028, 10, 48), ringMat);
    outer.scale.y = 0.7;
    const inner = new THREE.Mesh(new THREE.TorusGeometry(0.27, 0.014, 8, 40), innerMat);
    inner.scale.y = 0.7;
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.035, 12, 8), ringMat);
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTexture(), color: "#ffd23e", transparent: true, opacity: 0.4, depthWrite: false,
    }));
    halo.scale.set(1.7, 1.25, 1);
    this.reticle.add(outer, inner, dot, halo);
    this.scene.add(this.reticle);

    // Faint strike-zone frame behind the oval
    const zw = 0.62; const zBot = 0.5; const zTop = 1.42;
    const pts = [
      new THREE.Vector3(-zw, zBot, 0), new THREE.Vector3(zw, zBot, 0),
      new THREE.Vector3(zw, zBot, 0), new THREE.Vector3(zw, zTop, 0),
      new THREE.Vector3(zw, zTop, 0), new THREE.Vector3(-zw, zTop, 0),
      new THREE.Vector3(-zw, zTop, 0), new THREE.Vector3(-zw, zBot, 0),
    ];
    this.zoneFrame = new THREE.LineSegments(
      new THREE.BufferGeometry().setFromPoints(pts),
      new THREE.LineBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0.14 }),
    );
    this.zoneFrame.position.z = -0.62;
    this.scene.add(this.zoneFrame);

    // Flight trail
    const trailGeo = new THREE.BufferGeometry();
    trailGeo.setAttribute("position", new THREE.BufferAttribute(this.trailPositions, 3));
    this.trailLine = new THREE.Line(trailGeo, new THREE.LineBasicMaterial({
      color: "#ffd23e", transparent: true, opacity: 0.6,
    }));
    this.trailLine.frustumCulled = false;
    this.scene.add(this.trailLine);

    // Particles
    const pGeo = new THREE.BufferGeometry();
    pGeo.setAttribute("position", new THREE.BufferAttribute(this.particlePositions, 3));
    pGeo.setAttribute("color", new THREE.BufferAttribute(this.particleColors, 3));
    this.particles = new THREE.Points(pGeo, new THREE.PointsMaterial({
      size: 0.32, map: glowTexture(), vertexColors: true,
      transparent: true, opacity: 0.95, depthWrite: false, sizeAttenuation: true,
    }));
    this.particles.frustumCulled = false;
    this.scene.add(this.particles);
  }

  private setNumber(rig: Rig, text: string, color: string) {
    rig.numberMat.map = canvasTexture(128, 128, (c) => {
      c.clearRect(0, 0, 128, 128);
      c.fillStyle = color;
      c.font = "900 92px system-ui, sans-serif";
      c.textAlign = "center";
      c.textBaseline = "middle";
      c.fillText(text, 64, 68);
    });
    rig.numberMat.needsUpdate = true;
  }

  resize() {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.w = Math.max(320, rect.width);
    this.h = Math.max(420, rect.height);
    this.renderer.setPixelRatio(Math.min(1.75, window.devicePixelRatio || 1));
    this.renderer.setSize(this.w, this.h, false);
    this.camera.aspect = this.w / this.h;
    this.camera.fov = this.camera.aspect < 0.75 ? 64 : this.camera.aspect < 1.1 ? 58 : 50;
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

    // Look / customization
    const front = state.camera === "customize";
    const key = JSON.stringify(state.look) + (front ? "F" : "B");
    if (key !== this.lookKey) {
      this.lookKey = key;
      applyLook(this.batter, state.look, { pitcher: false, front });
      this.setNumber(this.batter, "7", state.look.jerseyAccent);
    }

    // Batter: side-on stance in game, presentation turn in customize.
    this.batter.group.rotation.y = front
      ? 0.55 + Math.sin(state.time * 0.45) * 0.22
      : Math.PI / 2 - 0.18;
    applyPose(this.batter, batterPose(state));
    applyPose(this.pitcher, pitcherPose(state));

    // Jumbotron content + board-hit flash
    if (state.jumbotronText !== this.jumbotronKey || state.boardFlash > 0.02 || this.prevBoardFlash > 0.02) {
      this.jumbotronKey = state.jumbotronText;
      this.drawJumbotron(state.jumbotronText, state.boardFlash);
    }
    this.prevBoardFlash = state.boardFlash;
    for (const m of this.stadium.poleMats) m.emissiveIntensity = state.poleFlash * 1.6;

    // Pitch ball with spin that reads the pitch type
    if (state.pitchBall) {
      const m = zoneToMetres(state.pitchBall.x, state.pitchBall.y);
      this.ball.visible = true;
      this.ball.position.copy(v3(m.x, m.y, state.pitchBall.z));
      const spin = dt * (state.pitchType === "curveball" ? 26 : state.pitchType === "screwball" ? -24 : 34);
      this.ball.rotation.x += spin;
      this.ball.rotation.z += spin * 0.35;
      const gold = state.pitchType === "goldball";
      (this.ball.material as THREE.MeshStandardMaterial).emissive.set(gold ? "#b8860b" : "#000000");
      (this.ball.material as THREE.MeshStandardMaterial).emissiveIntensity = gold ? 0.85 : 0;
    } else {
      this.ball.visible = false;
    }

    // Flight ball + trail
    if (state.flightBall) {
      this.flightBallMesh.visible = true;
      this.flightBallMesh.position.copy(v3(state.flightBall.x, state.flightBall.y, state.flightBall.z));
      this.flightBallMesh.rotation.x -= dt * 18;
    } else {
      this.flightBallMesh.visible = false;
    }
    const trail = state.trail.slice(-90);
    trail.forEach((p, i) => {
      const v = v3(p.x, p.y, p.z);
      this.trailPositions[i * 3] = v.x;
      this.trailPositions[i * 3 + 1] = v.y;
      this.trailPositions[i * 3 + 2] = v.z;
    });
    this.trailLine.geometry.setDrawRange(0, trail.length);
    (this.trailLine.geometry.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
    this.trailLine.visible = trail.length > 1;

    // Reticle oval
    this.reticle.visible = state.showReticle;
    this.zoneFrame.visible = state.showReticle;
    if (state.showReticle) {
      const m = zoneToMetres(state.aimX, state.aimY);
      this.reticle.position.copy(v3(m.x, m.y, 0.6));
      const pulse = 0.88 + Math.sin(state.time * 6) * 0.04;
      this.reticle.scale.set(pulse, pulse, 1);
      const locked = state.pitchBall !== null &&
        Math.hypot(state.aimX - state.pitchBall.x, state.aimY - state.pitchBall.y) < 0.3;
      this.reticleMats[0]?.color.set(locked ? "#7CFC66" : "#ffd23e");
    }

    // Particles
    const parts = state.particles.slice(0, 500);
    const col = new THREE.Color();
    parts.forEach((p, i) => {
      const v = v3(p.x, p.y, p.z);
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

  private drawJumbotron(text: string, flash: number) {
    const canvas = this.stadium.jumbotronCanvas;
    const c = canvas.getContext("2d");
    if (!c) return;
    const flashOn = flash > 0.25 && Math.floor(flash * 10) % 2 === 0;
    c.fillStyle = flashOn ? "#f5b301" : "#0a1830";
    c.fillRect(0, 0, canvas.width, canvas.height);
    c.strokeStyle = flashOn ? "#0a1830" : "#f5b301";
    c.lineWidth = 10;
    c.strokeRect(14, 14, canvas.width - 28, canvas.height - 28);
    c.fillStyle = flashOn ? "#0a1830" : "#ffd23e";
    c.textAlign = "center";
    c.textBaseline = "middle";
    const lines = text.split("\n");
    lines.forEach((ln, i) => {
      c.font = `900 ${i === 0 ? 118 : 150}px system-ui, sans-serif`;
      c.fillText(ln, canvas.width / 2, canvas.height / 2 + (i - (lines.length - 1) / 2) * 165, canvas.width - 90);
    });
    this.stadium.jumbotronTexture.needsUpdate = true;
  }

  private updateCamera(state: SceneState, dt: number) {
    const t = state.time;
    let targetPos: THREE.Vector3;
    let targetLook: THREE.Vector3;
    let cut = false;
    const modeChanged = this.lastCamera !== state.camera;

    switch (state.camera) {
      case "menu": {
        const a = Math.sin(t * 0.1) * 0.22;
        targetPos = new THREE.Vector3(2.4 + Math.sin(a) * 3, 2.5, 8.6);
        targetLook = new THREE.Vector3(-0.7, 1.25, -16);
        break;
      }
      case "customize": {
        targetPos = new THREE.Vector3(0.7, 1.55, 5.6);
        targetLook = new THREE.Vector3(-1.55, 0.62, 0);
        cut = modeChanged;
        break;
      }
      case "flight": {
        const b = state.flightBall ?? { x: 0, y: 4, z: 40 };
        const ballV = v3(b.x, Math.max(1.1, b.y), b.z);
        if (!this.flightCut && b.z > 62) {
          // Broadcast cut to a side tracking angle for deep balls.
          this.flightCut = true;
          cut = true;
        }
        if (this.flightCut) {
          const side = b.x < 0 ? -1 : 1;
          targetPos = new THREE.Vector3(side * 34, 8.5, -58);
          targetLook = ballV.clone();
        } else {
          // Home-plate pan: camera stays put, pans/tilts with a lead so
          // the ball rides off-centre instead of dead-centre chase.
          targetPos = new THREE.Vector3(0.35 + b.x * 0.05, 2.7 + b.y * 0.06, 7.6);
          targetLook = ballV.clone().add(new THREE.Vector3(b.x * 0.12, 1.2, 6));
        }
        break;
      }
      case "replay": {
        const b = state.flightBall ?? { x: 0, y: 3, z: 30 };
        targetPos = new THREE.Vector3(13.5, 2.1, 5.5);
        targetLook = v3(b.x, Math.max(0.9, b.y), b.z);
        cut = modeChanged; // hard cut into the replay angle, never a swoop
        break;
      }
      default: {
        // Batting: stable behind-plate framing, subtle push-in as the
        // pitch arrives + aim parallax.
        const push = state.pitchT > 0 ? state.pitchT * 0.55 : 0;
        targetPos = new THREE.Vector3(
          0.35 + state.aimX * 0.2,
          2.32 + (state.aimY - 0.5) * 0.16,
          7.3 - push,
        );
        targetLook = new THREE.Vector3(-0.45 + state.aimX * 0.3, 1.15, -17);
        cut = modeChanged && this.lastCamera !== "flight" && this.lastCamera !== "replay";
        if (modeChanged) this.flightCut = false;
      }
    }
    if (state.camera !== "flight" && modeChanged) this.flightCut = false;
    this.lastCamera = state.camera;

    const k = cut || this.reducedMotion ? 1 : 1 - Math.pow(0.0001, Math.min(dt, 0.05));
    const lookK = cut || this.reducedMotion ? 1 : 1 - Math.pow(0.000001, Math.min(dt, 0.05));
    this.camPos.lerp(targetPos, state.camera === "flight" && !cut ? Math.min(1, k * 0.55) : k);
    this.camLook.lerp(targetLook, lookK);

    this.camera.position.copy(this.camPos);
    if (state.shake > 0 && !this.reducedMotion) {
      const amp = state.shake * 0.006;
      this.camera.position.x += (Math.random() - 0.5) * amp;
      this.camera.position.y += (Math.random() - 0.5) * amp;
    }
    this.camera.lookAt(this.camLook);
  }
}
