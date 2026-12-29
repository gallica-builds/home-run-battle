// Three.js WebGL renderer — the presentation layer only.
// Pure logic (physics, pitches, modes, catalog) knows nothing about this
// file, so a future Godot/Rust port replaces only this layer + input glue.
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
  jumbotronText: string;
  particles: Particle[];
  shake: number;
  /** 0..1 impact flashes for board / pole hits. */
  boardFlash: number;
  poleFlash: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);
const easeIn = (t: number) => t * t * t;
const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
const easeInQuart = (t: number) => t * t * t * t;
const easeOutQuint = (t: number) => 1 - Math.pow(1 - t, 5);
const easeOutBack = (t: number, s = 1.4) => 1 + (s + 1) * Math.pow(t - 1, 3) + s * Math.pow(t - 1, 2);
const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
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
  const yScale = 1 - 0.06 * smoothstep(20, 100, r);
  return new THREE.Vector3(x * scale, y * yScale, -z * scale);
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

/* ------------------------------------------------------------------ */
/* Textures                                                            */
/* ------------------------------------------------------------------ */

function grassTexture(): THREE.CanvasTexture {
  const tex = canvasTexture(256, 256, (c) => {
    c.fillStyle = "#2b7038";
    c.fillRect(0, 0, 256, 256);
    c.fillStyle = "#327c40";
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

function jerseyTexture(base: string, accent: string): THREE.CanvasTexture {
  return canvasTexture(256, 256, (c) => {
    c.fillStyle = base;
    c.fillRect(0, 0, 256, 256);
    c.globalAlpha = 0.2;
    c.fillStyle = accent;
    for (let x = 8; x < 256; x += 24) c.fillRect(x, 0, 3, 256);
    c.globalAlpha = 0.9;
    c.fillRect(0, 196, 256, 10); // waist stripe
    c.globalAlpha = 1;
    // cloth folds: soft vertical light/shadow bands so the jersey reads
    // as fabric over a torso, not painted plastic
    for (let x = 0; x < 256; x += 18) {
      const fg = c.createLinearGradient(x, 0, x + 18, 0);
      fg.addColorStop(0, "rgba(0,0,0,0.07)");
      fg.addColorStop(0.45, "rgba(255,255,255,0.05)");
      fg.addColorStop(1, "rgba(0,0,0,0.05)");
      c.fillStyle = fg;
      c.fillRect(x, 0, 18, 256);
    }
    const g = c.createLinearGradient(0, 0, 0, 256);
    g.addColorStop(0, "rgba(255,255,255,0.10)");
    g.addColorStop(1, "rgba(0,0,0,0.12)");
    c.fillStyle = g;
    c.fillRect(0, 0, 256, 256);
  });
}

function pantsTexture(base: string, accent: string): THREE.CanvasTexture {
  return canvasTexture(256, 256, (c) => {
    c.fillStyle = base;
    c.fillRect(0, 0, 256, 256);
    c.globalAlpha = 0.15;
    c.fillStyle = accent;
    for (let x = 8; x < 256; x += 24) c.fillRect(x, 0, 3, 256);
    c.globalAlpha = 0.9;
    c.fillRect(0, 226, 256, 12); // stirrup band at the ankle
    c.globalAlpha = 1;
    for (let x = 0; x < 256; x += 20) {
      const fg = c.createLinearGradient(x, 0, x + 20, 0);
      fg.addColorStop(0, "rgba(0,0,0,0.06)");
      fg.addColorStop(0.5, "rgba(255,255,255,0.04)");
      fg.addColorStop(1, "rgba(0,0,0,0.05)");
      c.fillStyle = fg;
      c.fillRect(x, 0, 20, 256);
    }
    const g = c.createLinearGradient(0, 0, 0, 256);
    g.addColorStop(0, "rgba(255,255,255,0.08)");
    g.addColorStop(1, "rgba(0,0,0,0.14)");
    c.fillStyle = g;
    c.fillRect(0, 0, 256, 256);
  });
}

function batTexture(base: string, accent: string): THREE.CanvasTexture {
  return canvasTexture(128, 256, (c) => {
    c.fillStyle = base;
    c.fillRect(0, 0, 128, 256);
    let seed = 13;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    c.strokeStyle = accent;
    for (let i = 0; i < 26; i++) {
      c.globalAlpha = 0.12 + rnd() * 0.2;
      c.lineWidth = 1 + rnd() * 2;
      const x = rnd() * 128;
      c.beginPath();
      c.moveTo(x, 0);
      c.bezierCurveTo(x + 6, 80, x - 6, 170, x + 3, 256);
      c.stroke();
    }
    c.globalAlpha = 1;
  });
}

const AD_COPY: [string, string, string][] = [
  ["HOME RUN BATTLE", "#123a7a", "#ffffff"],
  ["GOLD BALLS", "#8a5a10", "#fff7dd"],
  ["SLUGGER GEAR", "#14532d", "#e7f6ec"],
  ["ARCADE MODE", "#7f1d2d", "#ffe9ec"],
  ["CALLED SHOT +300", "#1e3a5f", "#dbeafe"],
  ["CYCLE +1000", "#334155", "#f1f5f9"],
];

function adTexture(copy: [string, string, string]): THREE.CanvasTexture {
  return canvasTexture(512, 128, (c) => {
    c.fillStyle = copy[1];
    c.fillRect(0, 0, 512, 128);
    c.strokeStyle = "rgba(255,255,255,0.4)";
    c.lineWidth = 4;
    c.strokeRect(8, 8, 496, 112);
    c.fillStyle = copy[2];
    let size = 58;
    c.font = `900 ${size}px system-ui, sans-serif`;
    while (c.measureText(copy[0]).width > 452 && size > 20) {
      size -= 4;
      c.font = `900 ${size}px system-ui, sans-serif`;
    }
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillText(copy[0], 256, 68, 470);
  });
}

function markerTexture(text: string): THREE.CanvasTexture {
  return canvasTexture(192, 80, (c) => {
    c.fillStyle = "#0f3d22";
    c.fillRect(0, 0, 192, 80);
    c.fillStyle = "#f8fafc";
    c.font = "900 52px system-ui, sans-serif";
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillText(text, 96, 44);
  });
}

/* ------------------------------------------------------------------ */
/* Joint-driven humanoid rig                                           */
/* ------------------------------------------------------------------ */

interface Rig {
  group: THREE.Group;
  torso: THREE.Group;
  pelvisMesh: THREE.Group;
  head: THREE.Group;
  seg: Record<string, THREE.Mesh>;
  jointBall: Record<string, THREE.Mesh>;
  handL: THREE.Group;
  handR: THREE.Group;
  cleatL: THREE.Mesh;
  cleatR: THREE.Mesh;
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

const UP = new THREE.Vector3(0, 1, 0);
const tmpA = new THREE.Vector3();
const tmpB = new THREE.Vector3();
const tmpC = new THREE.Vector3();

function segmentMesh(r0: number, r1: number, mat: THREE.Material, bulge = 0.16, depth = 0.86): THREE.Mesh {
  // Sculpted limb: a lathe profile that swells where muscle/cloth sits and
  // tapers into the joint, with an elliptical cross-section. A plain
  // cylinder is exactly what made the old figure read as a mannequin.
  const pts: THREE.Vector2[] = [];
  const N = 12;
  for (let i = 0; i <= N; i++) {
    const t = i / N; // 0 at root joint, 1 at far joint
    const base = r0 + (r1 - r0) * t;
    const swell = 1 + bulge * Math.sin(Math.pow(t, 0.8) * Math.PI);
    const cap = Math.min(1, Math.min(t, 1 - t) * 7 + 0.35);
    pts.push(new THREE.Vector2(Math.max(0.004, base * swell * cap), t - 0.5));
  }
  const m = new THREE.Mesh(new THREE.LatheGeometry(pts, 18), mat);
  m.castShadow = true;
  m.userData.depth = depth;
  return m;
}

/** Stretch a unit cylinder between two joint points. */
function setSeg(mesh: THREE.Mesh, a: THREE.Vector3, b: THREE.Vector3) {
  tmpA.subVectors(b, a);
  const len = Math.max(0.001, tmpA.length());
  mesh.position.copy(a).addScaledVector(tmpA, 0.5);
  mesh.scale.set(1, len, (mesh.userData.depth as number | undefined) ?? 1);
  mesh.quaternion.setFromUnitVectors(UP, tmpA.normalize());
}

/** Two-bone IK: elbow/knee position for shoulder->hand with a bend hint. */
function solveJoint(
  root: THREE.Vector3, target: THREE.Vector3, l1: number, l2: number,
  hint: THREE.Vector3, out: THREE.Vector3,
) {
  tmpB.subVectors(target, root);
  const d = clamp(tmpB.length(), 0.05, l1 + l2 - 0.005);
  const dir = tmpB.normalize();
  const a = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
  tmpC.copy(hint).addScaledVector(dir, -hint.dot(dir));
  if (tmpC.lengthSq() < 1e-6) tmpC.set(0, -1, 0).addScaledVector(dir, dir.y);
  tmpC.normalize();
  out.copy(root).addScaledVector(dir, a).addScaledVector(tmpC, h);
}

function buildRig(): Rig {
  const mats: Rig["mats"] = {
    skin: std("#b97a4e", 0.55),
    jersey: std("#f8fafc", 0.8),
    jerseyAccent: std("#1d4ed8", 0.7),
    pants: std("#f1f5f9", 0.85),
    pantsAccent: std("#1d4ed8", 0.8),
    cleats: std("#334155", 0.45),
    hair: std("#1c1c22", 0.9),
    helmet: std("#1d4ed8", 0.16, 0.22),
    helmetAccent: std("#f8fafc", 0.4),
    bat: std("#c98a4b", 0.5),
    batAccent: std("#8a5a2b", 0.55),
    glove: std("#f8fafc", 0.7),
    dark: std("#17171c", 0.6),
  };
  const group = new THREE.Group();

  // Torso group: local +Y up the spine, +Z facing. Built once, re-posed
  // every frame from pelvis/chest/facing.
  const torso = new THREE.Group();
  group.add(torso);
  const torsoProfile: [number, number][] = [
    [0.02, -0.06], [0.155, -0.04], [0.168, 0.04], [0.158, 0.14],
    [0.175, 0.26], [0.198, 0.38], [0.205, 0.46], [0.185, 0.53],
    [0.13, 0.585], [0.07, 0.61], [0.02, 0.62],
  ];
  const chestMesh = new THREE.Mesh(
    new THREE.LatheGeometry(torsoProfile.map(([r, y]) => new THREE.Vector2(r, y)), 26),
    mats.jersey,
  );
  chestMesh.scale.set(1.22, 1, 0.75);
  chestMesh.castShadow = true;
  torso.add(chestMesh);
  // Trapezius/shoulder yoke and chest mass under the jersey
  const yoke = new THREE.Mesh(new THREE.SphereGeometry(0.19, 20, 14), mats.jersey);
  yoke.scale.set(1.5, 0.52, 0.82);
  yoke.position.y = 0.52;
  yoke.castShadow = true;
  torso.add(yoke);
  for (const side of [-1, 1]) {
    const pec = new THREE.Mesh(new THREE.SphereGeometry(0.095, 16, 12), mats.jersey);
    pec.scale.set(1.05, 0.82, 0.55);
    pec.position.set(side * 0.098, 0.40, 0.115);
    torso.add(pec);
    const lat = new THREE.Mesh(new THREE.SphereGeometry(0.1, 16, 12), mats.jersey);
    lat.scale.set(0.62, 1.25, 0.72);
    lat.position.set(side * 0.20, 0.34, -0.045);
    torso.add(lat);
  }
  // Loose jersey skirt flaring over the belt, like the original's kit
  const skirt = new THREE.Mesh(
    new THREE.CylinderGeometry(0.18, 0.2, 0.15, 24, 1, true),
    mats.jersey,
  );
  skirt.scale.set(1.22, 1, 0.78);
  skirt.position.y = 0.015;
  skirt.castShadow = true;
  torso.add(skirt);
  const collar = new THREE.Mesh(new THREE.TorusGeometry(0.09, 0.024, 8, 20), mats.jerseyAccent);
  collar.rotation.x = Math.PI / 2;
  collar.position.y = 0.55;
  torso.add(collar);
  const placket = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.4, 0.012), mats.jerseyAccent);
  placket.position.set(0, 0.3, 0.148);
  torso.add(placket);
  const chestLogo = new THREE.Mesh(new THREE.CircleGeometry(0.055, 20), mats.jerseyAccent);
  chestLogo.position.set(0.1, 0.42, 0.15);
  torso.add(chestLogo);
  const numberMat = new THREE.MeshBasicMaterial({ transparent: true });
  const number = new THREE.Mesh(new THREE.PlaneGeometry(0.27, 0.27), numberMat);
  number.position.set(0, 0.34, -0.152);
  number.rotation.y = Math.PI;
  torso.add(number);
  for (const side of [-1, 1]) {
    const pad = new THREE.Mesh(new THREE.SphereGeometry(0.088, 16, 12), mats.jersey);
    pad.scale.set(1.05, 0.9, 1.0);
    pad.position.set(side * 0.235, 0.505, 0);
    pad.castShadow = true;
    torso.add(pad);
    const sleeveBand = new THREE.Mesh(new THREE.TorusGeometry(0.078, 0.018, 8, 18), mats.jerseyAccent);
    sleeveBand.position.set(side * 0.285, 0.435, 0);
    sleeveBand.rotation.z = side * 0.55;
    torso.add(sleeveBand);
  }
  const waist = new THREE.Mesh(new THREE.CylinderGeometry(0.155, 0.175, 0.2, 20), mats.jersey);
  waist.scale.z = 0.8;
  waist.position.y = 0.08;
  waist.castShadow = true;
  torso.add(waist);
  const belt = new THREE.Mesh(new THREE.CylinderGeometry(0.178, 0.188, 0.055, 20), mats.jerseyAccent);
  belt.scale.z = 0.8;
  belt.position.y = -0.045;
  torso.add(belt);

  const pelvisMesh = new THREE.Group();
  const pelvisCore = new THREE.Mesh(new THREE.SphereGeometry(0.165, 22, 16), mats.pants);
  pelvisCore.scale.set(1.18, 0.86, 0.88);
  pelvisCore.castShadow = true;
  pelvisMesh.add(pelvisCore);
  for (const side of [-1, 1]) {
    const buttock = new THREE.Mesh(new THREE.SphereGeometry(0.098, 16, 12), mats.pants);
    buttock.scale.set(0.95, 1.05, 0.9);
    buttock.position.set(side * 0.088, -0.045, -0.085);
    buttock.castShadow = true;
    pelvisMesh.add(buttock);
    const hipBone = new THREE.Mesh(new THREE.SphereGeometry(0.075, 14, 10), mats.pants);
    hipBone.scale.set(0.8, 1.1, 1.0);
    hipBone.position.set(side * 0.175, -0.01, 0.01);
    pelvisMesh.add(hipBone);
  }
  group.add(pelvisMesh);

  // Head (local +Z facing)
  const head = new THREE.Group();
  group.add(head);
  const skull = new THREE.Mesh(new THREE.SphereGeometry(0.121, 26, 20), mats.skin);
  skull.scale.set(0.9, 1.1, 0.99);
  skull.position.set(0, 0.035, -0.008);
  skull.castShadow = true;
  head.add(skull);
  const faceMass = new THREE.Mesh(new THREE.SphereGeometry(0.104, 22, 16), mats.skin);
  faceMass.scale.set(0.88, 1.02, 0.82);
  faceMass.position.set(0, -0.018, 0.038);
  head.add(faceMass);
  for (const side of [-1, 1]) {
    const cheek = new THREE.Mesh(new THREE.SphereGeometry(0.042, 14, 10), mats.skin);
    cheek.scale.set(1, 0.78, 0.72);
    cheek.position.set(side * 0.062, -0.032, 0.082);
    head.add(cheek);
    const temple = new THREE.Mesh(new THREE.SphereGeometry(0.05, 14, 10), mats.skin);
    temple.scale.set(0.62, 1, 0.9);
    temple.position.set(side * 0.096, 0.045, 0.02);
    head.add(temple);
  }
  const jaw = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.082, 0.11, 18), mats.skin);
  jaw.scale.set(1, 1, 0.92);
  jaw.position.set(0, -0.098, 0.028);
  head.add(jaw);
  const chin = new THREE.Mesh(new THREE.SphereGeometry(0.04, 14, 10), mats.skin);
  chin.scale.set(1.05, 0.72, 0.9);
  chin.position.set(0, -0.142, 0.055);
  head.add(chin);
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.021, 0.055, 10), mats.skin);
  nose.rotation.x = Math.PI / 2 - 0.18;
  nose.position.set(0, -0.012, 0.128);
  head.add(nose);
  const noseBridge = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.055, 0.02), mats.skin);
  noseBridge.position.set(0, 0.028, 0.116);
  noseBridge.rotation.x = -0.22;
  head.add(noseBridge);
  for (const side of [-1, 1]) {
    const ear = new THREE.Mesh(new THREE.SphereGeometry(0.028, 10, 8), mats.skin);
    ear.position.set(side * 0.114, 0.01, 0);
    head.add(ear);
    const eyeWhite = new THREE.Mesh(new THREE.SphereGeometry(0.02, 12, 8), std("#ffffff", 0.35));
    eyeWhite.scale.set(1.25, 0.82, 0.5);
    eyeWhite.position.set(side * 0.046, 0.032, 0.108);
    head.add(eyeWhite);
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.0115, 10, 8), mats.dark);
    eye.scale.set(1, 1.15, 0.6);
    eye.position.set(side * 0.046, 0.032, 0.117);
    eye.name = side < 0 ? "eyeL" : "eyeR";
    head.add(eye);
    const lid = new THREE.Mesh(new THREE.TorusGeometry(0.023, 0.006, 6, 14, Math.PI), mats.skin);
    lid.scale.set(1.2, 0.8, 1);
    lid.position.set(side * 0.046, 0.04, 0.114);
    head.add(lid);
    const brow = new THREE.Mesh(new THREE.BoxGeometry(0.052, 0.013, 0.012), mats.hair);
    brow.position.set(side * 0.048, 0.07, 0.114);
    brow.rotation.z = side * -0.16;
    head.add(brow);
  }
  const mouth = new THREE.Mesh(new THREE.TorusGeometry(0.033, 0.0075, 8, 16, Math.PI), std("#7c2d12", 0.7));
  mouth.position.set(0, -0.082, 0.1);
  mouth.rotation.z = Math.PI;
  head.add(mouth);
  const beard = new THREE.Mesh(new THREE.SphereGeometry(0.106, 18, 12), mats.hair);
  beard.scale.set(0.95, 0.95, 0.95);
  beard.position.set(0, -0.105, 0.04);
  beard.visible = false;
  head.add(beard);

  const hairVariants: Record<string, THREE.Group> = {};
  const mkHair = (id: string, build: (g: THREE.Group) => void) => {
    const g = new THREE.Group();
    build(g);
    g.visible = false;
    head.add(g);
    hairVariants[id] = g;
  };
  mkHair("hair-spiky", (g) => {
    const capM = new THREE.Mesh(new THREE.SphereGeometry(0.13, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.55), mats.hair);
    capM.position.y = 0.035; capM.scale.set(0.95, 1.05, 1);
    g.add(capM);
    for (let i = -2; i <= 2; i++) {
      const spike = new THREE.Mesh(new THREE.ConeGeometry(0.033, 0.14, 8), mats.hair);
      spike.position.set(i * 0.046, 0.19, -0.01 - Math.abs(i) * 0.012);
      spike.rotation.z = i * -0.22;
      spike.castShadow = true;
      g.add(spike);
    }
  });
  mkHair("hair-buzz", (g) => {
    const capM = new THREE.Mesh(new THREE.SphereGeometry(0.128, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.6), mats.hair);
    capM.position.y = 0.028; capM.scale.set(0.94, 1.06, 0.99);
    g.add(capM);
  });
  mkHair("hair-mohawk", (g) => {
    const fin = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.18, 0.25), mats.hair);
    fin.position.set(0, 0.19, -0.01);
    fin.castShadow = true;
    g.add(fin);
  });
  mkHair("hair-long", (g) => {
    const capM = new THREE.Mesh(new THREE.SphereGeometry(0.132, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.62), mats.hair);
    capM.position.y = 0.03;
    g.add(capM);
    const back = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.44, 0.07), mats.hair);
    back.position.set(0, -0.16, -0.108);
    back.castShadow = true;
    g.add(back);
    for (const side of [-1, 1]) {
      const lock = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.32, 0.08), mats.hair);
      lock.position.set(side * 0.117, -0.11, 0.01);
      g.add(lock);
    }
  });
  mkHair("hair-afro", (g) => {
    const puff = new THREE.Mesh(new THREE.SphereGeometry(0.188, 20, 16), mats.hair);
    puff.position.y = 0.11;
    puff.castShadow = true;
    g.add(puff);
  });
  mkHair("hair-bald", () => { /* clean shave */ });

  const helmet = new THREE.Group();
  const shell = new THREE.Mesh(new THREE.SphereGeometry(0.137, 24, 16, 0, Math.PI * 2, 0, Math.PI * 0.62), mats.helmet);
  shell.position.y = 0.035;
  shell.scale.set(0.97, 1.06, 1.03);
  shell.castShadow = true;
  helmet.add(shell);
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.046, 0.02, 0.27), mats.helmetAccent);
  stripe.position.set(0, 0.175, -0.005);
  helmet.add(stripe);
  const earFlap = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.024, 16), mats.helmet);
  earFlap.rotation.z = Math.PI / 2;
  earFlap.position.set(-0.128, -0.035, 0.01);
  helmet.add(earFlap);
  const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.102, 0.102, 0.014, 16, 1, false, -0.9, 1.8), mats.helmet);
  brim.position.set(0, 0.065, 0.102);
  helmet.add(brim);
  const helmetLogo = new THREE.Mesh(new THREE.CircleGeometry(0.038, 18), mats.helmetAccent);
  helmetLogo.position.set(0, 0.115, 0.138);
  helmetLogo.rotation.x = -0.35;
  helmet.add(helmetLogo);
  head.add(helmet);

  const cap = new THREE.Group();
  const capShell = new THREE.Mesh(new THREE.SphereGeometry(0.134, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.52), mats.helmet);
  capShell.position.y = 0.032;
  capShell.castShadow = true;
  cap.add(capShell);
  const capBrim = new THREE.Mesh(new THREE.CylinderGeometry(0.108, 0.108, 0.012, 16, 1, false, -0.85, 1.7), mats.helmetAccent);
  capBrim.position.set(0, 0.058, 0.108);
  cap.add(capBrim);
  cap.visible = false;
  head.add(cap);

  const glasses = new THREE.Group();
  const lensMat = std("#111827", 0.25, 0.3);
  for (const side of [-1, 1]) {
    const lens = new THREE.Mesh(new THREE.BoxGeometry(0.078, 0.052, 0.014), lensMat);
    lens.position.set(side * 0.049, 0.035, 0.12);
    glasses.add(lens);
    const temple = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.012, 0.11), lensMat);
    temple.position.set(side * 0.092, 0.05, 0.06);
    glasses.add(temple);
  }
  const bridge = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.012, 0.012), lensMat);
  bridge.position.set(0, 0.045, 0.12);
  glasses.add(bridge);
  glasses.visible = false;
  head.add(glasses);

  const patch = new THREE.Group();
  const patchDisc = new THREE.Mesh(new THREE.CylinderGeometry(0.043, 0.043, 0.014, 16), mats.dark);
  patchDisc.rotation.x = Math.PI / 2;
  patchDisc.position.set(0.049, 0.035, 0.117);
  patch.add(patchDisc);
  const strap = new THREE.Mesh(new THREE.TorusGeometry(0.127, 0.008, 6, 24), mats.dark);
  strap.position.y = 0.02;
  strap.rotation.x = Math.PI / 2 - 0.5;
  strap.rotation.y = 0.4;
  patch.add(strap);
  patch.visible = false;
  head.add(patch);

  // Limb segments + joint balls (shoulders/elbows/hips/knees/ankles)
  const seg: Record<string, THREE.Mesh> = {
    upperArmL: segmentMesh(0.057, 0.045, mats.skin, 0.2, 0.88),
    upperArmR: segmentMesh(0.057, 0.045, mats.skin, 0.2, 0.88),
    foreArmL: segmentMesh(0.045, 0.034, mats.skin, 0.18, 0.86),
    foreArmR: segmentMesh(0.045, 0.034, mats.skin, 0.18, 0.86),
    thighL: segmentMesh(0.09, 0.064, mats.pants, 0.13, 0.9),
    thighR: segmentMesh(0.09, 0.064, mats.pants, 0.13, 0.9),
    shinL: segmentMesh(0.059, 0.043, mats.pants, 0.22, 0.88),
    shinR: segmentMesh(0.059, 0.043, mats.pants, 0.22, 0.88),
    sockL: segmentMesh(0.05, 0.044, mats.pantsAccent, 0.08, 0.9),
    sockR: segmentMesh(0.05, 0.044, mats.pantsAccent, 0.08, 0.9),
    // Short jersey sleeves: flared cloth over the upper arm
    cuffL: segmentMesh(0.075, 0.08, mats.jersey, 0.08, 0.92),
    cuffR: segmentMesh(0.075, 0.08, mats.jersey, 0.08, 0.92),
    wristL: segmentMesh(0.047, 0.045, mats.jerseyAccent, 0.05, 0.92),
    wristR: segmentMesh(0.047, 0.045, mats.jerseyAccent, 0.05, 0.92),
    guardL: segmentMesh(0.074, 0.066, mats.jerseyAccent, 0.06, 0.8),
    neck: segmentMesh(0.068, 0.058, mats.skin, 0.1, 0.9),
  };
  for (const m of Object.values(seg)) group.add(m);
  const jointBall: Record<string, THREE.Mesh> = {};
  const ballDefs: [string, number, THREE.Material][] = [
    ["shoulderL", 0.072, mats.jersey], ["shoulderR", 0.072, mats.jersey],
    ["elbowL", 0.046, mats.skin], ["elbowR", 0.046, mats.skin],
    ["hipL", 0.088, mats.pants], ["hipR", 0.088, mats.pants],
    ["kneeL", 0.064, mats.pants], ["kneeR", 0.064, mats.pants],
  ];
  for (const [name, r, mat] of ballDefs) {
    const b = new THREE.Mesh(new THREE.SphereGeometry(r, 14, 10), mat);
    b.castShadow = true;
    group.add(b);
    jointBall[name] = b;
  }

  const mkHand = (mirror: number) => {
    const hand = new THREE.Group();
    const palm = new THREE.Mesh(new THREE.SphereGeometry(0.052, 16, 12), mats.glove);
    palm.scale.set(0.92, 1.25, 0.98);
    palm.position.set(mirror * 0.018, 0, -0.012);
    palm.castShadow = true;
    hand.add(palm);
    // Four fingers curled around the handle + thumb across the front.
    for (let i = 0; i < 4; i++) {
      const finger = new THREE.Mesh(
        new THREE.TorusGeometry(0.031, 0.0125 - i * 0.0008, 8, 18, Math.PI * 1.55),
        mats.glove,
      );
      finger.rotation.x = Math.PI / 2;
      finger.rotation.z = mirror * 0.5;
      finger.position.y = -0.036 + i * 0.024;
      finger.castShadow = true;
      hand.add(finger);
    }
    const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(0.013, 0.045, 4, 10), mats.glove);
    thumb.position.set(mirror * -0.032, 0.01, 0.03);
    thumb.rotation.z = mirror * 0.7;
    thumb.rotation.x = 0.5;
    hand.add(thumb);
    const knuckle = new THREE.Mesh(new THREE.SphereGeometry(0.045, 14, 10), mats.glove);
    knuckle.scale.set(1, 0.75, 0.9);
    knuckle.position.set(mirror * 0.01, 0.052, 0.008);
    hand.add(knuckle);
    group.add(hand);
    return hand;
  };
  const handL = mkHand(-1);
  const handR = mkHand(1);

  const glove = new THREE.Mesh(new THREE.SphereGeometry(0.11, 16, 12), std("#7c4a21", 0.85));
  glove.scale.set(1, 1.28, 0.62);
  glove.castShadow = true;
  glove.visible = false;
  group.add(glove);

  const mkCleat = () => {
    const g = new THREE.Group();
    const shoe = new THREE.Mesh(new THREE.BoxGeometry(0.112, 0.075, 0.29), mats.cleats);
    shoe.position.set(0, 0.052, 0.045);
    shoe.castShadow = true;
    g.add(shoe);
    const toe = new THREE.Mesh(new THREE.SphereGeometry(0.058, 14, 10), mats.cleats);
    toe.scale.set(0.98, 0.66, 1.25);
    toe.position.set(0, 0.045, 0.195);
    g.add(toe);
    const toeCap = new THREE.Mesh(new THREE.SphereGeometry(0.05, 14, 10), mats.pantsAccent);
    toeCap.scale.set(0.95, 0.55, 0.8);
    toeCap.position.set(0, 0.062, 0.21);
    g.add(toeCap);
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.058, 0.066, 0.11, 14), mats.cleats);
    collar.position.set(0, 0.125, -0.015);
    collar.castShadow = true;
    g.add(collar);
    const heel = new THREE.Mesh(new THREE.BoxGeometry(0.104, 0.09, 0.07), mats.cleats);
    heel.position.set(0, 0.06, -0.085);
    g.add(heel);
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.116, 0.022, 0.2), mats.pantsAccent);
    stripe.position.set(0, 0.07, 0.04);
    g.add(stripe);
    const sole = new THREE.Mesh(new THREE.BoxGeometry(0.118, 0.03, 0.305), mats.dark);
    sole.position.set(0, 0.014, 0.05);
    g.add(sole);
    group.add(g);
    return g;
  };
  const cleatL = mkCleat() as unknown as THREE.Mesh;
  const cleatR = mkCleat() as unknown as THREE.Mesh;

  // Bat: lathe profile, origin at the knob, +Y along the barrel.
  const bat = new THREE.Group();
  const profile: THREE.Vector2[] = [
    new THREE.Vector2(0.001, 0), new THREE.Vector2(0.037, 0.005),
    new THREE.Vector2(0.023, 0.03), new THREE.Vector2(0.0195, 0.3),
    new THREE.Vector2(0.024, 0.52), new THREE.Vector2(0.04, 0.72),
    new THREE.Vector2(0.047, 0.84), new THREE.Vector2(0.042, 0.9),
    new THREE.Vector2(0.001, 0.915),
  ];
  const batMesh = new THREE.Mesh(new THREE.LatheGeometry(profile, 20), mats.bat);
  batMesh.castShadow = true;
  bat.add(batMesh);
  const batBand = new THREE.Mesh(new THREE.CylinderGeometry(0.0485, 0.046, 0.09, 20), mats.batAccent);
  batBand.position.y = 0.78;
  bat.add(batBand);
  const gripTape = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.27, 12), mats.dark);
  gripTape.position.y = 0.165;
  bat.add(gripTape);
  for (let i = 0; i < 5; i++) {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.0225, 0.0035, 6, 16), mats.batAccent);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.06 + i * 0.05;
    bat.add(ring);
  }
  group.add(bat);

  const winkEye = head.getObjectByName("eyeR") as THREE.Mesh;
  return {
    group, torso, pelvisMesh, head, seg, jointBall, handL, handR,
    cleatL, cleatR, bat, glove, mats, hairVariants, helmet, cap,
    glasses, patch, beard, winkEye, numberMat,
  };
}

function applyLook(rig: Rig, look: Look, opts: { pitcher: boolean; front: boolean }) {
  const m = rig.mats;
  const set = (key: keyof Rig["mats"], color: string) => { m[key].color.set(color); };
  set("skin", look.skin);
  set("jerseyAccent", look.jerseyAccent);
  set("pants", look.pants);
  set("pantsAccent", look.pantsAccent === look.pants ? look.jerseyAccent : look.pantsAccent);
  set("cleats", look.cleats);
  set("hair", look.hairColor);
  set("helmet", look.helmet);
  set("helmetAccent", look.helmetAccent);
  set("batAccent", look.batAccent);
  set("glove", opts.pitcher ? look.skin : "#f8fafc");
  // Textured jersey + bat, regenerated when the look changes.
  m.jersey.color.set("#ffffff");
  m.jersey.map?.dispose();
  m.jersey.map = jerseyTexture(look.jersey, look.jerseyAccent);
  m.jersey.needsUpdate = true;
  m.pants.color.set("#ffffff");
  m.pants.map?.dispose();
  m.pants.map = pantsTexture(look.pants, look.pantsAccent === look.pants ? look.jerseyAccent : look.pantsAccent);
  m.pants.needsUpdate = true;
  m.bat.color.set("#ffffff");
  m.bat.map?.dispose();
  m.bat.map = batTexture(look.bat, look.batAccent);
  m.bat.needsUpdate = true;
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
/* Poses — joint positions in three.js space. Batter stands left of the
   plate (right-handed), pitcher local to the mound. facing is an angle
   in the XZ plane: 0 = +X (first-base side), -PI/2 = pitcher, +PI/2 =
   camera. The bat is a grip point + direction; hands derive from it.   */
/* ------------------------------------------------------------------ */

interface JointPose {
  pelvis: THREE.Vector3;
  chest: THREE.Vector3;
  facing: number;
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

function pose(p: Partial<JointPose> & Pick<JointPose, "pelvis" | "chest" | "facing" | "footL" | "footR">): JointPose {
  return {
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
    pelvis: mv(a.pelvis, b.pelvis),
    chest: mv(a.chest, b.chest),
    facing: lerp(a.facing, b.facing, t),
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

// Athletic stance: knees bent, weight centred, hands back at shoulder
// height, barrel angled back over the rear shoulder.
const B_STANCE = pose({
  pelvis: V(-0.98, 0.735, 0.10), chest: V(-0.90, 1.215, 0.03), facing: 0.42,
  footL: V(-1.10, 0, -0.44), footR: V(-0.82, 0, 0.54),
  footYawL: Math.PI - 0.12, footYawR: Math.PI + 0.38,
  grip: V(-0.74, 1.34, 0.34), batDir: V(-0.49, 0.80, 0.22),
  headLook: V(0.12, 0, -1),
});
// Load/coil: hips and shoulders turn in, hands drift back, front heel
// lifts, weight sinks into the back leg.
const B_LOAD = pose({
  pelvis: V(-1.0, 0.715, 0.17), chest: V(-0.93, 1.20, 0.11), facing: 0.66,
  footL: V(-1.10, 0.06, -0.44), footR: V(-0.81, 0, 0.58),
  footYawL: Math.PI - 0.12, footYawR: Math.PI + 0.38,
  grip: V(-0.80, 1.40, 0.42), batDir: V(-0.57, 0.73, 0.24),
  headLook: V(0.12, 0, -1),
});
// Stride + hip fire: front foot plants toward the pitcher, hips start
// opening while hands and barrel still lag behind (bat drag).
const B_STRIDE = pose({
  pelvis: V(-0.97, 0.79, 0.03), chest: V(-0.88, 1.26, 0.0), facing: 0.10,
  footL: V(-1.09, 0, -0.58), footR: V(-0.84, 0.02, 0.60),
  footYawL: Math.PI - 0.08, footYawR: Math.PI + 0.55,
  grip: V(-0.86, 1.38, 0.40), batDir: V(-0.66, 0.52, 0.42),
  headLook: V(0.08, 0, -1),
});
// Lag: hips nearly open, torso unwinding, barrel still behind the hands.
const B_LAG = pose({
  pelvis: V(-0.96, 0.81, -0.01), chest: V(-0.82, 1.27, -0.03), facing: -0.34,
  footL: V(-1.09, 0, -0.58), footR: V(-0.83, 0.06, 0.58),
  footYawL: Math.PI - 0.08, footYawR: Math.PI + 0.75,
  grip: V(-0.84, 1.24, 0.34), batDir: V(-0.42, 0.34, 0.84),
  headLook: V(0, 0, -1),
});
// Extension: arms long through the zone just after contact.
const B_EXTEND = pose({
  pelvis: V(-0.94, 0.85, -0.04), chest: V(-0.76, 1.30, -0.07), facing: -0.98,
  footL: V(-1.09, 0, -0.58), footR: V(-0.82, 0.11, 0.55),
  footYawL: Math.PI - 0.05, footYawR: Math.PI + 0.95,
  grip: V(-0.48, 1.20, -0.26), batDir: V(0.40, 0.54, -0.74),
  headLook: V(-0.2, 0.15, -1),
});
// Balanced follow-through: barrel wrapped behind the back, chest to the
// outfield, back foot up on its toe, weight fully transferred.
const B_FOLLOW = pose({
  pelvis: V(-0.93, 0.87, -0.05), chest: V(-0.82, 1.34, -0.07), facing: -1.40,
  footL: V(-1.09, 0, -0.58), footR: V(-0.78, 0.15, 0.48),
  footYawL: Math.PI - 0.05, footYawR: Math.PI + 1.2,
  grip: V(-1.08, 1.42, -0.32), batDir: V(-0.64, 0.26, -0.72),
  headLook: V(-0.45, 0.3, -1),
});
const B_PRESENT = pose({
  pelvis: V(-0.95, 0.88, 0.05), chest: V(-0.95, 1.34, 0.05), facing: 1.12,
  footL: V(-1.15, 0, -0.14), footR: V(-0.75, 0, 0.28),
  footYawL: 0.45, footYawR: 0.85,
  grip: V(-0.60, 1.16, 0.44), batDir: V(0.16, 0.96, 0.14),
  headLook: V(0.35, 0, 1),
});

/** Contact pose derived from the aim oval, so the barrel's sweet spot
 *  passes through the oval the player is aiming with. */
function contactPose(aimX: number, aimY: number): JointPose {
  return pose({
    pelvis: V(-0.95, 0.83, -0.01), chest: V(-0.71, 1.24, -0.04), facing: -0.74,
    footL: V(-1.09, 0, -0.58), footR: V(-0.83, 0.10, 0.57),
    footYawL: Math.PI - 0.06, footYawR: Math.PI + 0.9,
    grip: V(-0.60 + aimX * 0.5, 0.56 + aimY * 0.68, 0.18),
    batDir: V(0.90, (aimY - 0.5) * 0.35, -0.30),
    headLook: V(0, -0.1, -1),
  });
}

function pointPose(dir: -1 | 0 | 1): JointPose {
  const p = mixPose(B_STANCE, B_STANCE, 0);
  p.facing = 0.1;
  p.grip = V(-0.80, 1.42, 0.02);
  p.batDir = V(dir * 0.55, 0.48, -0.72).normalize();
  p.headLook = V(dir * 0.6, 0.2, -1);
  return p;
}

/** Swing phases on separate body/bat clocks. Contact at 0.11 s: stride +
 *  hip fire -> lag -> whip to contact -> extension -> wrap -> short
 *  balanced hold -> quick eased return. The original is snappy: no floaty
 *  easing, no lingering mannequin hold. */
function swingPose(s: number, aimX: number, aimY: number, state: SceneState): JointPose {
  const contact = contactPose(aimX, aimY);
  if (s < 0.04) {
    const t = s / 0.04;
    return mixPoseLag(B_LOAD, B_STRIDE, easeOut(t), easeIn(t) * 0.5);
  }
  if (s < 0.075) {
    const t = (s - 0.04) / 0.035;
    return mixPoseLag(B_STRIDE, B_LAG, easeOut(t), easeInQuart(t) * 0.75);
  }
  if (s < 0.11) {
    const t = (s - 0.075) / 0.035;
    return mixPoseLag(B_LAG, contact, easeOutQuint(t), easeInQuart(t));
  }
  if (s < 0.185) {
    const t = (s - 0.11) / 0.075;
    return mixPoseLag(contact, B_EXTEND, easeOutQuint(t), easeOut(t));
  }
  if (s < 0.34) {
    const t = (s - 0.185) / 0.155;
    return mixPoseLag(B_EXTEND, B_FOLLOW, easeOutBack(t, 0.6), easeOutBack(t, 1.0));
  }
  if (s < 0.54) {
    const p = mixPose(B_FOLLOW, B_FOLLOW, 0);
    const settle = Math.exp(-(s - 0.34) * 7) * Math.sin((s - 0.34) * 20);
    p.pelvis.y += Math.sin(s * 5) * 0.006;
    p.chest.y += Math.sin(s * 5) * 0.008;
    if (p.batDir) { p.batDir = p.batDir.clone(); p.batDir.y += settle * 0.045; p.batDir.normalize(); }
    if (p.grip) { p.grip = p.grip.clone(); p.grip.y += settle * 0.01; }
    return p;
  }
  if (s < 0.88) {
    const t = (s - 0.54) / 0.34;
    const p = mixPoseLag(B_FOLLOW, stanceWithAim(state, 0), easeInOutCubic(t), easeInOut(t));
    const over = Math.sin(t * Math.PI) * (1 - t) * 0.016;
    p.pelvis.y -= over;
    return p;
  }
  return stanceWithAim(state, 0);
}

function batterPose(state: SceneState): JointPose {
  const t = state.time;
  if (state.camera === "customize") {
    const p = mixPose(B_PRESENT, B_PRESENT, 0);
    const breathe = Math.sin(t * 1.9);
    p.pelvis.y += breathe * 0.008;
    p.chest.y += breathe * 0.011;
    p.facing += Math.sin(t * 0.45) * 0.10; // slow turntable sway
    if (p.batDir) { p.batDir = p.batDir.clone(); p.batDir.x += Math.sin(t * 1.9) * 0.035; p.batDir.normalize(); }
    if (p.grip) { p.grip = p.grip.clone(); p.grip.y += breathe * 0.012; }
    return p;
  }
  if (state.swingT >= 0) return swingPose(state.swingT, state.aimX, state.aimY, state);
  if (state.pointing && state.calledShot !== null && state.pitchT === 0) {
    const p = pointPose(state.calledShot);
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
  return stanceWithAim(state, coil);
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
  p.footL.y += tap * 0.045 * calm;
  if (p.grip && p.batDir) {
    p.grip = p.grip.clone();
    p.batDir = p.batDir.clone();
    const wag = t * 4.6;
    p.grip.x += state.aimX * 0.13 + Math.sin(wag) * 0.014 * calm;
    p.grip.y += (state.aimY - 0.5) * 0.3 + Math.cos(wag * 0.9) * 0.016 * calm;
    p.batDir.x += state.aimX * 0.3 + Math.sin(wag) * 0.06 * calm;
    p.batDir.y += (state.aimY - 0.5) * 0.38 + Math.cos(wag) * 0.045 * calm;
    p.batDir.z += Math.cos(wag * 0.9) * 0.05 * calm;
    p.batDir.normalize();
  }
  return p;
}

const P_SET = pose({
  pelvis: V(0, 0.93, 0), chest: V(0, 1.39, 0.02), facing: 1.45,
  footL: V(-0.16, 0, 0.18), footR: V(0.14, 0, -0.05),
  footYawL: 0.15, footYawR: 1.35,
  handL: V(-0.16, 1.24, 0.36), handR: V(0.02, 1.20, 0.38),
  headLook: V(0, 0, 1),
});
// Rocker step: small step back, hands drop together, weight gathers.
const P_ROCK = pose({
  pelvis: V(0.03, 0.95, -0.14), chest: V(0.03, 1.41, -0.12), facing: 1.30,
  footL: V(-0.20, 0.10, -0.28), footR: V(0.14, 0, -0.05),
  footYawL: 0.3, footYawR: 1.35,
  handL: V(-0.12, 1.02, 0.30), handR: V(0.08, 0.98, 0.30),
  headLook: V(0, 0, 1),
});
// Leg lift balance: knee high, glove out front, ball hand hidden behind.
const P_LIFT = pose({
  pelvis: V(0.02, 0.97, -0.04), chest: V(0.02, 1.43, -0.02), facing: 1.02,
  footL: V(-0.24, 0.84, 0.34), footR: V(0.14, 0, -0.05),
  footYawL: 0.45, footYawR: 1.35,
  handL: V(-0.34, 1.38, 0.44), handR: V(0.34, 1.12, -0.34),
  headLook: V(0, 0, 1),
});
// Stride + arm cocked: front leg drives down the mound, throwing arm
// laid back in the L, glove tucked.
const P_STRIDE = pose({
  pelvis: V(0, 0.90, 0.34), chest: V(0, 1.34, 0.46), facing: 1.38,
  footL: V(-0.18, 0.06, 1.12), footR: V(0.15, 0.10, -0.22),
  footYawL: 0.1, footYawR: 1.25,
  handL: V(-0.44, 1.22, 0.62), handR: V(0.42, 1.72, 0.18),
  headLook: V(0, -0.05, 1),
});
const P_RELEASE = pose({
  pelvis: V(0, 0.89, 0.52), chest: V(0, 1.31, 0.76), facing: 1.60,
  footL: V(-0.18, 0, 1.18), footR: V(0.16, 0.28, -0.38),
  footYawL: 0.1, footYawR: 1.2,
  handL: V(-0.42, 1.12, 0.58), handR: V(0.24, 1.96, 1.02),
  headLook: V(0, -0.1, 1),
});
// Follow-through: arm whips across the body, back leg kicks up behind.
const P_FOLLOW = pose({
  pelvis: V(0, 0.88, 0.62), chest: V(-0.06, 1.26, 0.88), facing: 1.82,
  footL: V(-0.18, 0, 1.18), footR: V(0.30, 0.92, -0.58),
  footYawL: 0.1, footYawR: 1.0,
  handL: V(-0.46, 1.02, 0.62), handR: V(-0.34, 0.68, 1.08),
  headLook: V(0, 0.1, 1),
});

function pitcherPose(state: SceneState): JointPose {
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

/** Pose a rig from joint positions. Hands on the bat handle by
 *  construction when the pose carries a grip; elbows/knees via IK. */
function applyJointPose(rig: Rig, p: JointPose, isPitcher: boolean) {
  const facingVec = V(Math.cos(p.facing), 0, Math.sin(p.facing));
  const spine = p.chest.clone().sub(p.pelvis).normalize();
  const sideL = V(facingVec.z, 0, -facingVec.x); // toward pitcher for batter
  const xAxis = new THREE.Vector3().crossVectors(spine, facingVec).normalize();
  const zAxis = new THREE.Vector3().crossVectors(xAxis, spine).normalize();
  const basis = new THREE.Matrix4().makeBasis(xAxis, spine, zAxis);
  rig.torso.quaternion.setFromRotationMatrix(basis);
  rig.torso.position.copy(p.pelvis).addScaledVector(spine, 0.04);
  rig.pelvisMesh.position.copy(p.pelvis);
  rig.pelvisMesh.quaternion.setFromRotationMatrix(basis);

  const headPos = p.chest.clone().addScaledVector(spine, 0.36).addScaledVector(facingVec, 0.02);
  rig.head.position.copy(headPos);
  rig.head.rotation.set(0.06, Math.atan2(p.headLook.x, p.headLook.z), 0);
  const neckBase = p.chest.clone().addScaledVector(spine, 0.2);
  const neckSeg = rig.seg.neck;
  if (neckSeg) setSeg(neckSeg, neckBase, headPos.clone().add(V(0, -0.08, 0)));

  const shoulderL = p.chest.clone().addScaledVector(sideL, 0.235).addScaledVector(spine, 0.15);
  const shoulderR = p.chest.clone().addScaledVector(sideL, -0.235).addScaledVector(spine, 0.15);
  const hipL = p.pelvis.clone().addScaledVector(sideL, 0.115);
  const hipR = p.pelvis.clone().addScaledVector(sideL, -0.115);

  // Hands: on the handle (bottom hand right, top hand left) or explicit.
  let handL = p.handL.clone();
  let handR = p.handR.clone();
  if (p.grip && p.batDir) {
    const dir = p.batDir.clone().normalize();
    handR = p.grip.clone().addScaledVector(dir, 0.07);
    handL = p.grip.clone().addScaledVector(dir, 0.19);
    rig.bat.position.copy(p.grip);
    rig.bat.quaternion.setFromUnitVectors(UP, dir);
    rig.handL.quaternion.copy(rig.bat.quaternion);
    rig.handR.quaternion.copy(rig.bat.quaternion);
  }
  rig.handL.position.copy(handL);
  rig.handR.position.copy(handR);
  if (isPitcher) {
    rig.glove.position.copy(handL).add(V(0, 0.03, 0.05));
    rig.glove.rotation.y = p.facing - Math.PI / 2;
  }

  // Elbows hang down and slightly back/out — the loaded, natural arm
  // carriage of the original stance, never chicken-winged at the camera.
  const elbowHintL = V(0.15, -1, 0.35);
  const elbowHintR = V(-0.55, -1, 0.45);
  const elbowL = new THREE.Vector3();
  const elbowR = new THREE.Vector3();
  solveJoint(shoulderL, handL, 0.33, 0.37, elbowHintL, elbowL);
  solveJoint(shoulderR, handR, 0.33, 0.37, elbowHintR, elbowR);

  const ankleL = p.footL.clone().add(V(0, 0.09, 0));
  const ankleR = p.footR.clone().add(V(0, 0.09, 0));
  const kneeHint = facingVec.clone().add(V(0, -0.15, 0));
  const kneeL = new THREE.Vector3();
  const kneeR = new THREE.Vector3();
  solveJoint(hipL, ankleL, 0.46, 0.46, kneeHint, kneeL);
  solveJoint(hipR, ankleR, 0.46, 0.46, kneeHint, kneeR);

  const seg = rig.seg;
  const jb = rig.jointBall;
  const put = (m: THREE.Mesh | undefined, a: THREE.Vector3, b: THREE.Vector3) => { if (m) setSeg(m, a, b); };
  const ball = (m: THREE.Mesh | undefined, a: THREE.Vector3) => { if (m) m.position.copy(a); };
  put(seg.upperArmL, shoulderL, elbowL);
  put(seg.upperArmR, shoulderR, elbowR);
  put(seg.foreArmL, elbowL, handL);
  put(seg.foreArmR, elbowR, handR);
  put(seg.thighL, hipL, kneeL);
  put(seg.thighR, hipR, kneeR);
  const shinEndL = kneeL.clone().lerp(ankleL, 0.58);
  const shinEndR = kneeR.clone().lerp(ankleR, 0.58);
  put(seg.shinL, kneeL, shinEndL);
  put(seg.shinR, kneeR, shinEndR);
  put(seg.sockL, shinEndL, ankleL);
  put(seg.sockR, shinEndR, ankleR);
  put(seg.cuffL, shoulderL.clone().lerp(elbowL, 0.02), shoulderL.clone().lerp(elbowL, 0.6));
  put(seg.cuffR, shoulderR.clone().lerp(elbowR, 0.02), shoulderR.clone().lerp(elbowR, 0.6));
  put(seg.wristL, elbowL.clone().lerp(handL, 0.78), elbowL.clone().lerp(handL, 0.94));
  put(seg.wristR, elbowR.clone().lerp(handR, 0.78), elbowR.clone().lerp(handR, 0.94));
  if (seg.guardL) seg.guardL.visible = !isPitcher;
  put(seg.guardL, kneeL.clone().lerp(ankleL, 0.1), kneeL.clone().lerp(ankleL, 0.5));
  ball(jb.shoulderL, shoulderL);
  ball(jb.shoulderR, shoulderR);
  ball(jb.elbowL, elbowL);
  ball(jb.elbowR, elbowR);
  ball(jb.hipL, hipL);
  ball(jb.hipR, hipR);
  ball(jb.kneeL, kneeL);
  ball(jb.kneeR, kneeR);

  rig.cleatL.position.copy(p.footL);
  rig.cleatL.rotation.y = p.footYawL;
  rig.cleatR.position.copy(p.footR);
  rig.cleatR.rotation.y = p.footYawR;
}

/* ------------------------------------------------------------------ */
/* Stadium — dusk, compressed shell, everything facing home plate      */
/* ------------------------------------------------------------------ */

interface Stadium {
  group: THREE.Group;
  jumbotronCanvas: HTMLCanvasElement;
  jumbotronTexture: THREE.CanvasTexture;
  poleMats: THREE.MeshStandardMaterial[];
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

function buildStadium(): Stadium {
  const group = new THREE.Group();

  // Dusk sky dome
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(460, 24, 14),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        top: { value: new THREE.Color("#2456a0") },
        mid: { value: new THREE.Color("#6fa3d4") },
        low: { value: new THREE.Color("#f2cd97") },
      },
      vertexShader: "varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
      fragmentShader: `varying vec3 vP; uniform vec3 top; uniform vec3 mid; uniform vec3 low;
        void main(){ float h = normalize(vP).y;
          vec3 c = h > 0.2 ? mix(mid, top, smoothstep(0.2, 0.7, h)) : mix(low, mid, smoothstep(-0.04, 0.2, h));
          gl_FragColor = vec4(c, 1.0); }`,
    }),
  );
  group.add(sky);

  // Low sun glow + clouds
  const glow = glowTexture();
  const sun = new THREE.Sprite(new THREE.SpriteMaterial({
    map: glow, color: "#ffd9a0", transparent: true, opacity: 0.85, depthWrite: false,
  }));
  sun.position.set(-150, 42, -260);
  sun.scale.set(150, 150, 1);
  group.add(sun);
  const cloudMat = new THREE.MeshBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0.7 });
  let seed = 99;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let i = 0; i < 9; i++) {
    const cloud = new THREE.Mesh(new THREE.SphereGeometry(16 + rnd() * 18, 14, 10), cloudMat);
    const ang = (-70 + rnd() * 140) * (Math.PI / 180);
    cloud.position.set(Math.sin(ang) * 320, 46 + rnd() * 42, -Math.cos(ang) * 320);
    cloud.scale.y = 0.28;
    group.add(cloud);
  }

  // Grass + mow arcs + warning track
  const grass = new THREE.Mesh(
    new THREE.CircleGeometry(240, 48),
    new THREE.MeshStandardMaterial({ map: grassTexture(), roughness: 1 }),
  );
  grass.rotation.x = -Math.PI / 2;
  grass.position.y = -0.02;
  grass.receiveShadow = true;
  group.add(grass);
  const mowLight = new THREE.MeshStandardMaterial({ color: "#3f9a52", roughness: 1, transparent: true, opacity: 0.42 });
  for (const [r0, r1] of [[34, 46], [58, 70], [82, 94]] as [number, number][]) {
    group.add(arcBand(r0, r1, -48, 48, 0.012, mowLight));
  }
  const mowDark = new THREE.MeshStandardMaterial({ color: "#276e35", roughness: 1, transparent: true, opacity: 0.45 });
  for (let deg = -48; deg < 48; deg += 12) {
    if (Math.round((deg + 48) / 12) % 2 === 0) group.add(arcBand(16, 112, deg, deg + 12, 0.008, mowDark));
  }
  const dirtMat = new THREE.MeshStandardMaterial({ map: dirtTexture(), roughness: 1 });
  group.add(arcBand(0, 4.2, -47, 47, 0.018, dirtMat, (deg) => wallRadiusAt(deg) + 0.1));

  // Infield
  group.add(flatShape([[0, -3.2], [15.5, 12.3], [0, 27.8], [-15.5, 12.3]], 0.02, dirtMat));
  group.add(flatShape([[0, 1.2], [11.5, 12.7], [0, 24.2], [-11.5, 12.7]], 0.035, std("#2f8340", 1)));
  const mound = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 2.7, 0.42, 28), dirtMat);
  mound.position.copy(vis(0, 0.12, FIELD.moundZ));
  mound.receiveShadow = true;
  group.add(mound);
  const rubber = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.05, 0.16), std("#f8fafc", 0.8));
  rubber.position.copy(vis(0, 0.35, FIELD.moundZ));
  group.add(rubber);
  group.add(flatShape([[-2.7, -3.4], [2.7, -3.4], [1.9, 1.5], [-1.9, 1.5]], 0.026, dirtMat));
  const homeCircle = new THREE.Mesh(new THREE.CircleGeometry(1.08, 32), dirtMat);
  homeCircle.rotation.x = -Math.PI / 2;
  homeCircle.position.y = 0.032;
  homeCircle.receiveShadow = true;
  group.add(homeCircle);
  // Basepath dirt band across the infield, as in the reference frames
  group.add(flatShape([[-17, 9.6], [17, 9.6], [14.5, 15.2], [-14.5, 15.2]], 0.022, dirtMat));

  const white = std("#f8fafc", 0.85);
  for (const [bx, bz] of [[12.7, 12.7], [0, 25.4], [-12.7, 12.7]] as [number, number][]) {
    const base = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.09, 0.42), white);
    base.position.copy(vis(bx, 0.06, bz));
    base.rotation.y = Math.PI / 4;
    group.add(base);
  }
  for (const side of [-1, 1]) {
    const poleVis = vis(side * FIELD.foulPoleX, 0, FIELD.foulPoleZ);
    const lineLen = Math.hypot(poleVis.x, poleVis.z);
    const line = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.02, lineLen), white);
    line.position.set(poleVis.x / 2, 0.04, poleVis.z / 2);
    line.rotation.y = side * Math.PI / 4;
    group.add(line);
    const mkBar = (w: number, d: number, x: number, z: number) => {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(w, 0.02, d), white);
      bar.position.copy(vis(x, 0.045, z));
      group.add(bar);
    };
    const x0 = side * 0.55;
    const x1 = side * 1.45;
    mkBar(Math.abs(x1 - x0), 0.07, (x0 + x1) / 2, -1.05);
    mkBar(Math.abs(x1 - x0), 0.07, (x0 + x1) / 2, 1.05);
    mkBar(0.07, 2.1, x1, 0);
    mkBar(0.07, 2.1, x0, 0);
  }
  group.add(flatShape([[-0.36, -0.28], [0.36, -0.28], [0.36, 0.22], [0, 0.52], [-0.36, 0.22]], 0.05, white));

  // Outfield wall + ad boards + distance markers (all facing home)
  const wallMat = std("#14532d", 0.85);
  const railMat = std("#e8c832", 0.5);
  const adMats = AD_COPY.map((copy) => new THREE.MeshStandardMaterial({ map: adTexture(copy), roughness: 0.75 }));
  for (let deg = -45; deg < 45; deg += 5) {
    const mid = deg + 2.5;
    const rad = (mid * Math.PI) / 180;
    const r = wallRadiusAt(mid);
    const segLen = ((5 * Math.PI) / 180) * r * 0.8 + 0.15;
    const pos = vis(Math.sin(rad) * r, 0, Math.cos(rad) * r);
    const seg = new THREE.Mesh(new THREE.BoxGeometry(segLen, 4.6, 0.5), wallMat);
    seg.position.set(pos.x, 2.3, pos.z);
    seg.rotation.y = -rad;
    group.add(seg);
    const rail = new THREE.Mesh(new THREE.BoxGeometry(segLen, 0.16, 0.58), railMat);
    rail.position.set(pos.x, 4.68, pos.z);
    rail.rotation.y = -rad;
    group.add(rail);
    if (Math.round((deg + 45) / 5) % 2 === 0) {
      const adPos = vis(Math.sin(rad) * (r - 0.45), 0, Math.cos(rad) * (r - 0.45));
      const ad = new THREE.Mesh(
        new THREE.PlaneGeometry(segLen * 1.92, 3.5),
        adMats[Math.abs(Math.round(deg / 10)) % adMats.length],
      );
      ad.position.set(adPos.x, 2.05, adPos.z);
      ad.rotation.y = -rad;
      group.add(ad);
    }
  }
  const markers: [number, string][] = [[-40, "325"], [-20, "375"], [0, "405"], [20, "375"], [40, "325"]];
  for (const [deg, text] of markers) {
    const rad = (deg * Math.PI) / 180;
    const r = wallRadiusAt(deg) - 0.45;
    const pos = vis(Math.sin(rad) * r, 0, Math.cos(rad) * r);
    const marker = new THREE.Mesh(
      new THREE.PlaneGeometry(4.6, 1.9),
      new THREE.MeshBasicMaterial({ map: markerTexture(text) }),
    );
    marker.position.set(pos.x, 3.85, pos.z);
    marker.rotation.y = -rad;
    group.add(marker);
  }

  // Foul poles
  const poleMats: THREE.MeshStandardMaterial[] = [];
  for (const side of [-1, 1]) {
    const poleMat = std("#e8c832", 0.45, 0.15);
    poleMat.emissive = new THREE.Color("#e8c832");
    poleMat.emissiveIntensity = 0;
    poleMats.push(poleMat);
    const pos = vis(side * FIELD.foulPoleX, 0, FIELD.foulPoleZ);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.24, FIELD.foulPoleHeight, 14), poleMat);
    pole.position.set(pos.x, FIELD.foulPoleHeight / 2, pos.z);
    pole.castShadow = true;
    group.add(pole);
    const wing = new THREE.Mesh(new THREE.BoxGeometry(0.8, FIELD.foulPoleHeight * 0.72, 0.06), poleMat);
    const wingPos = vis(side * (FIELD.foulPoleX - 0.55), 0, FIELD.foulPoleZ - 0.55);
    wing.position.set(wingPos.x, FIELD.foulPoleHeight * 0.55, wingPos.z);
    wing.rotation.y = side * Math.PI / 4;
    group.add(wing);
  }

  // Grandstand tiers + fascia + crowd with heads
  const concrete = std("#39538a", 0.95);
  const concrete2 = std("#2c4472", 0.95);
  for (let tier = 0; tier < 4; tier++) {
    const r0 = 120 + tier * 8.5;
    const y = 5.5 + tier * 5.4;
    for (let deg = -58; deg < 58; deg += 8) {
      const mid = deg + 4;
      const rad = (mid * Math.PI) / 180;
      const segLen = ((8 * Math.PI) / 180) * r0 * 0.8 + 0.2;
      const pos = vis(Math.sin(rad) * r0, 0, Math.cos(rad) * r0);
      const seg = new THREE.Mesh(new THREE.BoxGeometry(segLen, 5.8, 7.5), tier % 2 ? concrete : concrete2);
      seg.position.set(pos.x, y, pos.z);
      seg.rotation.y = -rad;
      group.add(seg);
    }
    // fascia band with lettering on the lowest tier
    if (tier === 0) {
      for (let deg = -48; deg < 48; deg += 12) {
        const mid = deg + 6;
        const rad = (mid * Math.PI) / 180;
        const pos = vis(Math.sin(rad) * 116.5, 0, Math.cos(rad) * 116.5);
        const fascia = new THREE.Mesh(
          new THREE.PlaneGeometry(15, 2.2),
          new THREE.MeshStandardMaterial({ map: adTexture(["SLUGGER STADIUM", "#10294f", "#f5c542"]), roughness: 0.8 }),
        );
        fascia.position.set(pos.x, 6.4, pos.z);
        fascia.rotation.y = -rad;
        group.add(fascia);
      }
    }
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
    const deg = -57 + rnd() * 114;
    const rad = (deg * Math.PI) / 180;
    const tier = Math.floor(rnd() * 4);
    const r = 118 + tier * 8.5 + rnd() * 6;
    const pos = vis(Math.sin(rad) * r, 0, Math.cos(rad) * r);
    const y = 7.9 + tier * 5.4 + rnd() * 3.1;
    dummy.position.set(pos.x, y, pos.z);
    dummy.rotation.y = -rad + (rnd() - 0.5) * 0.4;
    const s = 1.0 + rnd() * 0.4;
    dummy.scale.set(s, s, s);
    dummy.updateMatrix();
    crowd.setMatrixAt(i, dummy.matrix);
    crowd.setColorAt(i, color.set(crowdColors[Math.floor(rnd() * crowdColors.length)] ?? "#d8dee9"));
    dummy.position.y = y + 0.5 * s;
    dummy.updateMatrix();
    heads.setMatrixAt(i, dummy.matrix);
    heads.setColorAt(i, color.set(skinTones[Math.floor(rnd() * skinTones.length)] ?? "#b97a4e"));
  }
  group.add(crowd, heads);
  for (let deg = -58; deg < 58; deg += 8) {
    const mid = deg + 4;
    const rad = (mid * Math.PI) / 180;
    const segLen = ((8 * Math.PI) / 180) * 152 * 0.8 + 0.2;
    const pos = vis(Math.sin(rad) * 152, 0, Math.cos(rad) * 152);
    const seg = new THREE.Mesh(new THREE.BoxGeometry(segLen, 0.6, 10), std("#1a3260", 0.9));
    seg.position.set(pos.x, 28.5, pos.z);
    seg.rotation.y = -rad;
    group.add(seg);
  }

  // Skyline silhouettes behind the stands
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
    const r = 168 + rnd() * 42;
    const hgt = 15 + rnd() * 28;
    const pos = vis(Math.sin(rad) * r, 0, Math.cos(rad) * r);
    const tower = new THREE.Mesh(new THREE.BoxGeometry(10 + rnd() * 14, hgt, 10), skylineMat);
    tower.position.set(pos.x, hgt / 2, pos.z);
    tower.rotation.y = -rad;
    group.add(tower);
  }

  // Jumbotron — big centre-field board (the one you can hit)
  const j = FIELD.jumbotron;
  const jCanvas = document.createElement("canvas");
  jCanvas.width = 1024; jCanvas.height = 430;
  const jTexture = new THREE.CanvasTexture(jCanvas);
  jTexture.colorSpace = THREE.SRGBColorSpace;
  const jMat = new THREE.MeshBasicMaterial({ map: jTexture });
  const boardGroup = new THREE.Group();
  const frame = new THREE.Mesh(new THREE.BoxGeometry(33, 14, 2), std("#101c38", 0.55, 0.25));
  frame.castShadow = true;
  boardGroup.add(frame);
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(31, 12.4), jMat);
  screen.position.z = 1.06;
  boardGroup.add(screen);
  for (const side of [-1, 1]) {
    const column = new THREE.Mesh(new THREE.BoxGeometry(1.4, 17, 1.4), std("#334155", 0.7, 0.3));
    column.position.set(side * 13, -13, 0);
    boardGroup.add(column);
  }
  const jPos = vis(j.x, j.y, j.z);
  boardGroup.position.copy(jPos);
  boardGroup.rotation.y = faceHome(j.x, j.z);
  group.add(boardGroup);

  // Tree line beyond the wall at the corners (concept density)
  const treeMat = std("#1d4d2a", 1);
  const trunkMat = std("#4a3421", 1);
  for (let i = 0; i < 26; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const deg = side * (47 + rnd() * 26);
    const rad = (deg * Math.PI) / 180;
    const r = 118 + rnd() * 26;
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
  // Bulb row around the jumbotron frame
  const bulbMat = new THREE.MeshBasicMaterial({ color: "#ffe9a8" });
  for (let i = 0; i < 14; i++) {
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.32, 8, 6), bulbMat);
    bulb.position.set(-16 + (32 * i) / 13, 7.35, 0.6);
    boardGroup.add(bulb);
  }

  // Side scoreboards, facing home
  for (const side of [-1, 1]) {
    const lx = side * 52;
    const lz = 97;
    const pos = vis(lx, 16.5, lz);
    const rotY = faceHome(lx, lz);
    const box = new THREE.Mesh(new THREE.BoxGeometry(21.5, 9, 1.6), std("#101c38", 0.6, 0.2));
    box.position.copy(pos);
    box.rotation.y = rotY;
    group.add(box);
    const face = new THREE.Mesh(
      new THREE.PlaneGeometry(20.1, 7.8),
      new THREE.MeshStandardMaterial({
        map: adTexture(side < 0 ? ["DUEL NIGHTS", "#7f1d2d", "#ffe9ec"] : ["ARCADE MODE", "#14532d", "#e7f6ec"]),
        roughness: 0.8,
      }),
    );
    const normal = V(Math.sin(rotY), 0, Math.cos(rotY));
    face.position.copy(pos).addScaledVector(normal, 0.86);
    face.rotation.y = rotY;
    group.add(face);
    const post = new THREE.Mesh(new THREE.BoxGeometry(1.3, 13, 1.3), std("#334155", 0.7, 0.3));
    post.position.set(pos.x, 6, pos.z);
    group.add(post);
  }

  // Floodlight towers, lamps facing home
  for (const deg of [-52, -25, 25, 52]) {
    const rad = (deg * Math.PI) / 180;
    const r = 142;
    const lx = Math.sin(rad) * r;
    const lz = Math.cos(rad) * r;
    const pos = vis(lx, 0, lz);
    const tower = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.65, 36, 8), std("#3b4a63", 0.7, 0.4));
    tower.position.set(pos.x, 18, pos.z);
    group.add(tower);
    const headBox = new THREE.Mesh(new THREE.BoxGeometry(8.5, 3, 0.8), std("#1c2a47", 0.6, 0.3));
    headBox.position.set(pos.x, 37, pos.z);
    headBox.rotation.y = -rad;
    group.add(headBox);
    const lamps = new THREE.Mesh(
      new THREE.PlaneGeometry(8, 2.5),
      new THREE.MeshBasicMaterial({ color: "#ffe9b8" }),
    );
    const normal = V(Math.sin(-rad), 0, Math.cos(-rad));
    lamps.position.set(pos.x, 37, pos.z).addScaledVector(normal, 0.46);
    lamps.rotation.y = -rad;
    group.add(lamps);
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glow, color: "#fff2c8", transparent: true, opacity: 0.52, depthWrite: false,
    }));
    sprite.position.set(pos.x, 37, pos.z);
    sprite.scale.set(44, 44, 1);
    group.add(sprite);
  }

  return { group, jumbotronCanvas: jCanvas, jumbotronTexture: jTexture, poleMats };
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
  private flightGlow: THREE.Sprite;
  private reticle: THREE.Group;
  private reticleMats: THREE.MeshBasicMaterial[] = [];
  private calledMarker: THREE.Group;
  private ghostBats: THREE.Mesh[] = [];
  private podium: THREE.Group;
  private trailLine: THREE.Line;
  private trailPoints: THREE.Points;
  private trailPositions = new Float32Array(90 * 3);
  private particles: THREE.Points;
  private particlePositions = new Float32Array(500 * 3);
  private particleColors = new Float32Array(500 * 3);
  private camPos = new THREE.Vector3(0, 3, 10);
  private camLook = new THREE.Vector3(0, 1.3, -16);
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
    this.renderer.toneMappingExposure = 1.15;
    this.reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

    this.camera = new THREE.PerspectiveCamera(58, 1, 0.1, 1000);
    this.scene.fog = new THREE.Fog("#9db8d4", 170, 460);

    // Dusk light rig: warm low sun key with shadows, cool sky fill, rim.
    this.scene.add(new THREE.HemisphereLight("#cfe4ff", "#2e5d33", 0.95));
    const key = new THREE.DirectionalLight("#ffe3b3", 2.6);
    key.position.set(-38, 52, 28);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.left = -16; key.shadow.camera.right = 16;
    key.shadow.camera.top = 28; key.shadow.camera.bottom = -10;
    key.shadow.camera.near = 10; key.shadow.camera.far = 140;
    key.shadow.bias = -0.0004;
    key.target.position.set(0, 0, -12);
    this.scene.add(key, key.target);
    const rim = new THREE.DirectionalLight("#8fb6ff", 0.85);
    rim.position.set(24, 30, -80);
    this.scene.add(rim);
    const fill = new THREE.DirectionalLight("#fff0d8", 0.5);
    fill.position.set(26, 16, 36);
    this.scene.add(fill);

    this.stadium = buildStadium();
    this.scene.add(this.stadium.group);

    this.batter = buildRig();
    this.batter.group.scale.setScalar(1.08);
    this.scene.add(this.batter.group);
    this.pitcher = buildRig();
    this.pitcher.group.position.copy(vis(0, 0.33, FIELD.moundZ - 1.3));
    this.pitcher.group.scale.setScalar(1.34);
    applyLook(this.pitcher, PITCHER_LOOK, { pitcher: true, front: true });
    this.setNumber(this.pitcher, "34", "#f8fafc");
    this.scene.add(this.pitcher.group);

    // Contact shadow blobs (ground the figures even where the shadow
    // map is soft)
    const blobMat = new THREE.MeshBasicMaterial({
      map: shadowTexture(), transparent: true, depthWrite: false,
    });
    const batterBlob = new THREE.Mesh(new THREE.PlaneGeometry(1.9, 1.9), blobMat);
    batterBlob.rotation.x = -Math.PI / 2;
    batterBlob.position.set(-0.95, 0.055, 0.05);
    this.scene.add(batterBlob);
    const pitcherBlob = new THREE.Mesh(new THREE.PlaneGeometry(1.7, 1.7), blobMat);
    pitcherBlob.rotation.x = -Math.PI / 2;
    const moundPos = vis(0, 0, FIELD.moundZ);
    pitcherBlob.position.set(moundPos.x, 0.36, moundPos.z);
    this.scene.add(pitcherBlob);

    // Customize podium
    this.podium = new THREE.Group();
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.3, 0.14, 36), std("#10294f", 0.5, 0.2));
    disc.position.y = 0.07;
    disc.receiveShadow = true;
    this.podium.add(disc);
    const rimRing = new THREE.Mesh(new THREE.TorusGeometry(1.15, 0.035, 10, 48), std("#f5c542", 0.35, 0.4));
    rimRing.rotation.x = Math.PI / 2;
    rimRing.position.y = 0.14;
    this.podium.add(rimRing);
    this.podium.position.set(-0.95, 0, 0.05);
    this.podium.visible = false;
    this.scene.add(this.podium);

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

    // Swing motion ghosts: translucent barrel echoes that make the whip
    // read as speed instead of a slow rotating prop.
    for (let i = 0; i < 4; i++) {
      const ghost = new THREE.Mesh(
        new THREE.CylinderGeometry(0.012, 0.045, 0.92, 10),
        new THREE.MeshBasicMaterial({
          color: "#ffe9a8", transparent: true, opacity: 0, depthWrite: false,
        }),
      );
      ghost.geometry.translate(0, 0.46, 0);
      ghost.visible = false;
      this.scene.add(ghost);
      this.ghostBats.push(ghost);
    }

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

    // Flight trail: line + glowing points so it reads at distance
    const trailGeo = new THREE.BufferGeometry();
    trailGeo.setAttribute("position", new THREE.BufferAttribute(this.trailPositions, 3));
    this.trailLine = new THREE.Line(trailGeo, new THREE.LineBasicMaterial({
      color: "#ffd23e", transparent: true, opacity: 0.65,
    }));
    this.trailLine.frustumCulled = false;
    this.scene.add(this.trailLine);
    const trailPtsGeo = new THREE.BufferGeometry();
    trailPtsGeo.setAttribute("position", new THREE.BufferAttribute(this.trailPositions, 3));
    this.trailPoints = new THREE.Points(trailPtsGeo, new THREE.PointsMaterial({
      size: 0.55, map: glowTexture(), color: "#ffe9a8",
      transparent: true, opacity: 0.8, depthWrite: false, sizeAttenuation: true,
    }));
    this.trailPoints.frustumCulled = false;
    this.scene.add(this.trailPoints);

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

  private setNumber(rig: Rig, text: string, color: string) {
    rig.numberMat.map?.dispose();
    rig.numberMat.map = canvasTexture(128, 128, (c) => {
      c.clearRect(0, 0, 128, 128);
      c.font = "900 92px system-ui, sans-serif";
      c.textAlign = "center";
      c.textBaseline = "middle";
      c.lineWidth = 10;
      c.strokeStyle = "rgba(10,16,32,0.85)";
      c.strokeText(text, 64, 68);
      c.fillStyle = color;
      c.fillText(text, 64, 68);
    });
    rig.numberMat.needsUpdate = true;
  }

  resize() {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.w = Math.max(320, rect.width);
    this.h = Math.max(420, rect.height);
    this.renderer.setPixelRatio(Math.min(1.15, window.devicePixelRatio || 1));
    this.renderer.setSize(this.w, this.h, false);
    this.camera.aspect = this.w / this.h;
    this.camera.fov = this.camera.aspect < 0.75 ? 60 : this.camera.aspect < 1.1 ? 52 : 45;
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

    const front = state.camera === "customize";
    const key = JSON.stringify(state.look) + (front ? "F" : "B");
    if (key !== this.lookKey) {
      this.lookKey = key;
      applyLook(this.batter, state.look, { pitcher: false, front });
      this.setNumber(this.batter, "7", state.look.jerseyAccent);
    }

    this.podium.visible = front;
    this.batter.group.position.y = front ? 0.14 : 0;
    applyJointPose(this.batter, batterPose(state), false);
    applyJointPose(this.pitcher, pitcherPose(state), true);
    // Barrel ghosts trailing the whip (only through the fast phase)
    this.ghostBats.forEach((ghost, i) => {
      const gt = state.swingT - 0.016 * (i + 1);
      const show = state.swingT > 0.03 && state.swingT < 0.24 && gt > 0.02;
      ghost.visible = show;
      if (!show) return;
      const gp = swingPose(gt, state.aimX, state.aimY, state);
      if (gp.grip && gp.batDir) {
        ghost.position.copy(gp.grip).multiplyScalar(1.08);
        ghost.quaternion.setFromUnitVectors(UP, gp.batDir.clone().normalize());
      }
      (ghost.material as THREE.MeshBasicMaterial).opacity = 0.34 - i * 0.075;
    });

    if (state.jumbotronText !== this.jumbotronKey || state.boardFlash > 0.02 || this.prevBoardFlash > 0.02) {
      this.jumbotronKey = state.jumbotronText;
      this.drawJumbotron(state.jumbotronText, state.boardFlash);
    }
    this.prevBoardFlash = state.boardFlash;
    for (const m of this.stadium.poleMats) m.emissiveIntensity = state.poleFlash * 1.6;

    // Pitch ball: leaves the pitcher's hand high, settles to the zone,
    // grows as it approaches so it reads like the original's.
    if (state.pitchBall) {
      const m = zoneToMetres(state.pitchBall.x, state.pitchBall.y);
      this.ball.visible = true;
      const pos = vis(m.x, m.y, state.pitchBall.z);
      const settle = smoothstep(0, 0.45, state.pitchT);
      pos.y = lerp(2.25, pos.y, settle);
      this.ball.position.copy(pos);
      const s = 0.95 + state.pitchT * 1.15;
      this.ball.scale.set(s, s, s);
      const spin = dt * (state.pitchType === "curveball" ? 26 : state.pitchType === "screwball" ? -24 : 34);
      this.ball.rotation.x += spin;
      this.ball.rotation.z += spin * 0.35;
      const gold = state.pitchType === "goldball";
      const mat = this.ball.material as THREE.MeshStandardMaterial;
      mat.emissive.set(gold ? "#b8860b" : "#000000");
      mat.emissiveIntensity = gold ? 0.9 : 0;
    } else {
      this.ball.visible = false;
    }

    // Flight ball + glow + trail
    if (state.flightBall) {
      const pos = vis(state.flightBall.x, state.flightBall.y, state.flightBall.z);
      this.flightBallMesh.visible = true;
      this.flightBallMesh.position.copy(pos);
      const s = 2.1 + clamp(state.flightBall.z / 60, 0, 1.6);
      this.flightBallMesh.scale.set(s, s, s);
      this.flightBallMesh.rotation.x -= dt * 18;
      this.flightGlow.visible = true;
      this.flightGlow.position.copy(pos);
      const gs = 0.9 + clamp(state.flightBall.z / 45, 0, 2.2);
      this.flightGlow.scale.set(gs, gs, 1);
    } else {
      this.flightBallMesh.visible = false;
      this.flightGlow.visible = false;
    }
    const trail = state.trail.slice(-90);
    trail.forEach((p, i) => {
      const v = vis(p.x, p.y, p.z);
      this.trailPositions[i * 3] = v.x;
      this.trailPositions[i * 3 + 1] = v.y;
      this.trailPositions[i * 3 + 2] = v.z;
    });
    this.trailLine.geometry.setDrawRange(0, trail.length);
    (this.trailLine.geometry.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
    this.trailLine.visible = trail.length > 1;
    this.trailPoints.geometry.setDrawRange(0, trail.length);
    (this.trailPoints.geometry.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
    this.trailPoints.visible = trail.length > 1;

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
      const r = wallRadiusAt(deg) + 6;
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
    // Orange fan motif echoing the reference centre board
    if (!flashOn) {
      c.strokeStyle = "#ff7a1a";
      c.lineWidth = 13;
      for (let i = 0; i < 4; i++) {
        c.beginPath();
        c.arc(canvas.width / 2, canvas.height * 0.78, 92 + i * 52, Math.PI * 1.18, Math.PI * 1.82);
        c.stroke();
      }
      c.fillStyle = "rgba(255,122,26,0.16)";
      c.fillRect(40, 40, 150, canvas.height - 80);
      c.fillRect(canvas.width - 190, 40, 150, canvas.height - 80);
    }
    c.fillStyle = flashOn ? "#0a1830" : "#ffd23e";
    c.textAlign = "center";
    c.textBaseline = "middle";
    const lines = text.split("\n");
    lines.forEach((ln, i) => {
      c.font = `900 ${i === 0 ? 104 : 138}px system-ui, sans-serif`;
      c.fillText(ln, canvas.width / 2, canvas.height / 2 + (i - (lines.length - 1) / 2) * 150, canvas.width - 90);
    });
    this.stadium.jumbotronTexture.needsUpdate = true;
  }

  private updateCamera(state: SceneState, dt: number) {
    const t = state.time;
    let targetPos: THREE.Vector3;
    let targetLook: THREE.Vector3;
    let cut = false;
    const modeChanged = this.lastCamera !== state.camera;
    const portrait = this.camera.aspect < 0.85;

    switch (state.camera) {
      case "menu": {
        // Hero batter upper-left, fully clear of the menu panel below:
        // camera right + pitched down lifts him into the top half.
        const drift = Math.sin(t * 0.12) * 0.2;
        targetPos = V(0.25 + drift, 1.62, portrait ? 5.5 : 5.6);
        targetLook = V(-0.42, -0.32, -12);
        break;
      }
      case "customize": {
        targetPos = V(0.28, 1.42, portrait ? 4.7 : 4.3);
        targetLook = V(-0.88, 0.55, 0);
        cut = modeChanged;
        break;
      }
      case "flight": {
        const b = state.flightBall ?? { x: 0, y: 4, z: 40 };
        const ballV = vis(b.x, Math.max(1.1, b.y), b.z);
        if (!this.flightCut && b.z > 44) {
          this.flightCut = true;
          cut = true; // broadcast cut to a side tracking angle
        }
        if (this.flightCut) {
          const side = b.x < 0 ? -1 : 1;
          targetPos = V(side * 30, 9, -46);
          targetLook = ballV.clone();
        } else {
          targetPos = V(0.6 + b.x * 0.04, 2.35 + b.y * 0.05, 5.4);
          targetLook = ballV.clone().add(V(b.x * 0.1, 1.0, 5));
        }
        break;
      }
      case "replay": {
        const b = state.flightBall ?? { x: 0, y: 3, z: 30 };
        targetPos = V(11.5, 2.3, 5.2);
        targetLook = vis(b.x, Math.max(0.9, b.y), b.z);
        cut = modeChanged; // hard cut into the replay angle
        break;
      }
      default: {
        // Batting: hero batter left foreground, pitcher + oval readable,
        // subtle push-in as the pitch arrives, aim parallax.
        const push = state.pitchT > 0 ? state.pitchT * 0.32 : 0;
        targetPos = V(
          -0.12 + state.aimX * 0.1,
          1.62 + (state.aimY - 0.5) * 0.1,
          (portrait ? 5.7 : 5.4) - push,
        );
        targetLook = V(-0.52 + state.aimX * 0.2, 0.3, -15);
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
