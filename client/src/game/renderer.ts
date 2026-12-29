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
import { zoneToMetres } from "./physics";
import {
  DEFAULT_STADIUM, FOUL_POLE_HEIGHT_M, foulPolePos, wallRadiusAt,
  type StadiumConfig,
} from "./stadiums";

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
  /** 0..1 contact flash at the plate, scaled by contact quality. */
  contactFlash: number;
  /** Which park to dress (geometry + palette). */
  stadium: StadiumConfig;
  /** Replay director shot: 0 close-up contact, 1 side fast-pan,
   *  2 low hero, 3 behind-the-board finale; -1 when not replaying. */
  replayShot: number;
  /** Seconds since the replay started (real time). */
  replayT: number;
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

/** Bat axis in Hand_R local space, measured from the model's rest pose:
 *  knob at the hand, barrel down-left in A-pose. */
const BAT_LOCAL_DIR = new THREE.Vector3(-0.64, -0.77, 0.02).normalize();

class GlbCharacter {
  group = new THREE.Group();
  private bones = new Map<BoneName, THREE.Bone>();
  private restHips = new THREE.Vector3(0, 1.01, 0);
  private limbLen = new Map<string, [number, number]>();
  private mats = new Map<string, THREE.MeshStandardMaterial>();
  private accessories = new Map<string, THREE.Group>();
  private numberMat: THREE.MeshBasicMaterial | null = null;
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
      for (let i = -2; i <= 2; i++) {
        const spike = new THREE.Mesh(new THREE.ConeGeometry(0.03, 0.13, 8), hairMat);
        spike.position.set(i * 0.042, 0.24, -0.01 - Math.abs(i) * 0.01);
        spike.rotation.z = i * -0.2;
        g.add(spike);
      }
    });
    mk("hair-mohawk", (g) => {
      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.17, 0.24), hairMat);
      fin.position.set(0, 0.26, -0.01);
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
    mk("glasses", (g) => {
      for (const side of [-1, 1]) {
        const lens = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.05, 0.014), darkMat);
        lens.position.set(side * 0.047, 0.1, 0.105);
        g.add(lens);
        const temple = new THREE.Mesh(new THREE.BoxGeometry(0.01, 0.01, 0.1), darkMat);
        temple.position.set(side * 0.088, 0.115, 0.05);
        g.add(temple);
      }
      const bridge = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.01, 0.01), darkMat);
      bridge.position.set(0, 0.11, 0.105);
      g.add(bridge);
    });
    mk("patch", (g) => {
      const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.042, 0.014, 16), darkMat);
      disc.rotation.x = Math.PI / 2;
      disc.position.set(0.047, 0.1, 0.102);
      g.add(disc);
    });
    // Back number, attached to the chest bone.
    const chest = this.bones.get("Chest");
    if (chest) {
      this.numberMat = new THREE.MeshBasicMaterial({ transparent: true });
      const num = new THREE.Mesh(new THREE.PlaneGeometry(0.26, 0.26), this.numberMat);
      num.position.set(0, 0.08, -0.165);
      num.rotation.y = Math.PI;
      chest.add(num);
    }
  }

  setLook(look: Look, front: boolean) {
    if (!this.ready) {
      this.pendingLook = { look, front };
      return;
    }
    const set = (name: string, color: string) => this.mats.get(name)?.color.set(color);
    set("Skin_1", look.skin);
    // Face texture already carries skin tone + features; tint gently.
    const face = this.mats.get("Face_H");
    if (face) face.color.set("#ffffff").lerp(new THREE.Color(look.skin), 0.35);
    set("Hair_Brown", look.hairColor);
    set("__hairAcc", look.hairColor);
    set("Kit_White", look.jersey);
    set("Kit_Navy", look.jerseyAccent);
    set("Kit_Grey", look.pants);
    set("Sock_Navy", look.pantsAccent === look.pants ? look.jerseyAccent : look.pantsAccent);
    set("Cleat_Black", look.cleats);
    set("Cap_Navy", look.helmet);
    set("Bat_Wood", look.bat);
    // The model's skinned bat is hidden: the renderer draws its own bat
    // anchored to the grip point, so the knob sits under the bottom
    // hand and the barrel follows batDir exactly.
    const batMat = this.mats.get("Bat_Wood");
    if (batMat) batMat.visible = false;
    const hairMat = this.mats.get("Hair_Brown");
    if (hairMat) hairMat.visible = look.hairStyle !== "hair-bald";
    for (const [id, g] of this.accessories) {
      if (id === "glasses") g.visible = look.glasses !== "glasses-none";
      else if (id === "patch") g.visible = look.eyePatch !== "patch-none";
      else g.visible = id === look.hairStyle && !this.isPitcher && (front || id === "hair-long");
    }
    if (look.glasses !== "glasses-none") {
      set("__darkAcc", look.glasses === "glasses-sport" ? "#0ea5e9"
        : look.glasses === "glasses-star" ? "#d97706" : "#111827");
    }
    if (this.numberMat) {
      this.numberMat.map?.dispose();
      const text = this.isPitcher ? "34" : "7";
      this.numberMat.map = canvasTexture(128, 128, (c) => {
        c.clearRect(0, 0, 128, 128);
        c.font = "900 92px system-ui, sans-serif";
        c.textAlign = "center";
        c.textBaseline = "middle";
        c.lineWidth = 10;
        c.strokeStyle = "rgba(10,16,32,0.85)";
        c.strokeText(text, 64, 68);
        c.fillStyle = this.isPitcher ? "#f8fafc" : look.jerseyAccent;
        c.fillText(text, 64, 68);
      });
      this.numberMat.needsUpdate = true;
    }
  }

  private bone(n: BoneName): THREE.Bone | undefined {
    return this.bones.get(n);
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
    const targetWorld = this.group.localToWorld(targetLocal.clone());
    const rootWorld = new THREE.Vector3();
    root.getWorldPosition(rootWorld);
    // Elbow/knee position from law of cosines, in group-local space.
    const rootLocal = this.group.worldToLocal(rootWorld.clone());
    tmpA.subVectors(targetLocal, rootLocal);
    const dist = clamp(tmpA.length(), 0.05, l1 + l2 - 0.004);
    const dir = tmpA.normalize();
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

  pose(p: JointPose) {
    if (!this.ready) return;
    // Reset to rest, then pose from targets.
    for (const b of this.bones.values()) b.quaternion.identity();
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
    if (spineBone) spineBone.quaternion.copy(torsoQ(0.3, 0.3));
    if (chestBone) chestBone.quaternion.copy(torsoQ(0.35, 0.3));
    this.group.updateMatrixWorld(true);

    // Head tracks the look direction relative to the torso.
    const neck = this.bone("Neck");
    const head = this.bone("Head");
    const lookYaw = Math.atan2(p.headLook.x, p.headLook.z);
    let relYaw = lookYaw - yaw;
    while (relYaw > Math.PI) relYaw -= Math.PI * 2;
    while (relYaw < -Math.PI) relYaw += Math.PI * 2;
    const headPitch = clamp(-p.headLook.y * 0.45, -0.4, 0.45);
    if (neck) neck.quaternion.setFromEuler(new THREE.Euler(headPitch * 0.4, clamp(relYaw, -1.38, 1.38) * 0.35, 0));
    if (head) head.quaternion.setFromEuler(new THREE.Euler(headPitch * 0.6, clamp(relYaw, -1.38, 1.38) * 0.65, 0));
    this.group.updateMatrixWorld(true);

    // Legs: feet on their marks, knees toward facing.
    const kneePole = facingVec.clone().add(new THREE.Vector3(0, -0.25, 0));
    this.solveLimb("UpperLeg_L", "LowerLeg_L", "Foot_L",
      p.footL.clone().add(new THREE.Vector3(0, 0.09, 0)), kneePole, "legL");
    this.solveLimb("UpperLeg_R", "LowerLeg_R", "Foot_R",
      p.footR.clone().add(new THREE.Vector3(0, 0.09, 0)), kneePole, "legR");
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

    // Arms: hands stacked on the handle the way a right-handed hitter
    // actually holds a bat — LEFT (front) hand at the bottom by the
    // knob, RIGHT (rear) hand directly on top of it, knuckles aligned,
    // no gap and no crossed wrists. (This was reversed before, which
    // twisted both arms into the "who holds like that" pose.)
    let handL = p.handL.clone();
    let handR = p.handR.clone();
    if (p.grip && p.batDir) {
      const dir = p.batDir.clone().normalize();
      handL = p.grip.clone().addScaledVector(dir, 0.065);
      handR = p.grip.clone().addScaledVector(dir, 0.18);
    }
    // Elbows relaxed and down: front elbow tucked toward the ribs,
    // rear elbow hanging naturally behind — never jammed up by the ear
    // or chicken-winged out. Poles are in the facing frame so they
    // stay anatomical through the swing.
    const side = new THREE.Vector3(facingVec.z, 0, -facingVec.x); // toward pitcher side
    const elbowPoleL = new THREE.Vector3(0, -1, 0)
      .addScaledVector(side, 0.4)
      .addScaledVector(facingVec, -0.3);
    const elbowPoleR = new THREE.Vector3(0, -1, 0)
      .addScaledVector(side, -0.35)
      .addScaledVector(facingVec, -0.5);
    this.solveLimb("UpperArm_L", "LowerArm_L", "Hand_L", handL, elbowPoleL, "armL");
    this.solveLimb("UpperArm_R", "LowerArm_R", "Hand_R", handR, elbowPoleR, "armR");

    if (p.grip && p.batDir) {
      // Wrap both hands around the handle: same roll, palms facing
      // each other across the grip, fingers curled over the top.
      const dir = p.batDir.clone().normalize();
      const align = new THREE.Quaternion().setFromUnitVectors(BAT_LOCAL_DIR, dir);
      const groupQ = new THREE.Quaternion();
      this.group.getWorldQuaternion(groupQ);
      const handRBone = this.bone("Hand_R");
      const handLBone = this.bone("Hand_L");
      if (handRBone) {
        const twist = new THREE.Quaternion().setFromAxisAngle(dir, Math.PI * 0.9);
        this.setWorldQuat(handRBone, groupQ.clone().multiply(twist).multiply(align));
      }
      if (handLBone) {
        this.setWorldQuat(handLBone, groupQ.clone().multiply(align));
      }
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

// Real batting stance (right-handed, left of the plate): feet about
// shoulder-width apart in the box with toes pointing at the opposite
// box (+x), knees bent in an athletic crouch, hips hinged, chest
// side-on to the pitcher, head turned to him, hands held at rear-
// shoulder height behind the shoulder, elbows relaxed and down, and
// the barrel angled ~45° up and back over the rear shoulder — not
// upright like a flagpole, not a lunge, legs never crossed.
const B_STANCE = pose({
  pelvis: V(-0.98, 0.82, 0.02), chest: V(-0.87, 1.25, -0.01), facing: 0.0,
  footL: V(-1.0, 0, -0.31), footR: V(-0.93, 0, 0.33),
  footYawL: 1.78, footYawR: 1.62,
  // Hands together at rear-shoulder height, just behind the shoulder
  // and clear of the face; barrel angled back over the rear shoulder
  // at ~40° — the classic ready position, not hands-by-the-ear.
  grip: V(-1.03, 1.13, 0.30), batDir: V(-0.32, 0.60, 0.66),
  headLook: V(0.05, 0, -1),
});
// Load/coil: hips and shoulders turn in a touch, hands drift back and
// up slightly, front heel lifts, weight sinks into the back leg.
const B_LOAD = pose({
  pelvis: V(-0.99, 0.80, 0.06), chest: V(-0.89, 1.23, 0.04), facing: 0.18,
  footL: V(-1.0, 0.04, -0.31), footR: V(-0.92, 0, 0.35),
  footYawL: 1.78, footYawR: 1.62,
  grip: V(-1.08, 1.22, 0.35), batDir: V(-0.38, 0.62, 0.62),
  headLook: V(0.05, 0, -1),
});
// Stride + hip fire: front foot plants toward the pitcher, hips start
// opening while hands and barrel stay back (bat drag).
const B_STRIDE = pose({
  pelvis: V(-0.96, 0.85, -0.02), chest: V(-0.88, 1.28, -0.02), facing: -0.10,
  footL: V(-1.0, 0, -0.52), footR: V(-0.92, 0.01, 0.36),
  footYawL: 1.72, footYawR: 1.78,
  grip: V(-1.07, 1.24, 0.33), batDir: V(-0.46, 0.55, 0.64),
  headLook: V(0.03, 0, -1),
});
// Lag: hips nearly open, torso unwinding, barrel still behind the hands.
const B_LAG = pose({
  pelvis: V(-0.95, 0.86, -0.03), chest: V(-0.85, 1.29, -0.03), facing: -0.45,
  footL: V(-1.0, 0, -0.52), footR: V(-0.91, 0.05, 0.34),
  footYawL: 1.72, footYawR: 2.0,
  grip: V(-1.01, 1.20, 0.27), batDir: V(-0.55, 0.38, 0.74),
  headLook: V(0, 0, -1),
});
// Extension: arms long through the zone just after contact.
const B_EXTEND = pose({
  pelvis: V(-0.93, 0.89, -0.04), chest: V(-0.78, 1.32, -0.05), facing: -1.05,
  footL: V(-1.0, 0, -0.52), footR: V(-0.90, 0.10, 0.32),
  footYawL: 1.7, footYawR: 2.25,
  grip: V(-0.42, 1.22, -0.30), batDir: V(0.35, 0.45, -0.82),
  headLook: V(-0.2, 0.15, -1),
});
// Balanced follow-through: barrel wrapped behind the back, chest to the
// outfield, back foot up on its toe, weight fully transferred.
const B_FOLLOW = pose({
  pelvis: V(-0.92, 0.90, -0.04), chest: V(-0.84, 1.35, -0.05), facing: -1.42,
  footL: V(-1.0, 0, -0.52), footR: V(-0.88, 0.14, 0.26),
  footYawL: 1.7, footYawR: 2.5,
  grip: V(-1.02, 1.40, -0.28), batDir: V(-0.58, 0.30, -0.72),
  headLook: V(-0.45, 0.3, -1),
});
// Customize presentation: the same athletic stance, opened toward the
// camera so the kit reads — feet shoulder-width along the stance line,
// hands at the rear shoulder, barrel up and back at ~45°.
const B_PRESENT = pose({
  pelvis: V(-0.95, 0.84, 0.05), chest: V(-0.91, 1.28, 0.11), facing: 0.92,
  footL: V(-0.69, 0, -0.15), footR: V(-1.21, 0, 0.25),
  footYawL: 0.8, footYawR: 0.65,
  grip: V(-1.16, 1.20, 0.28), batDir: V(-0.42, 0.62, 0.40),
  headLook: V(0.45, 0, 1),
});

/** Contact pose derived from the aim oval, so the barrel's sweet spot
 *  passes through the oval the player is aiming with. */
function contactPose(aimX: number, aimY: number): JointPose {
  return pose({
    pelvis: V(-0.94, 0.88, -0.03), chest: V(-0.80, 1.29, -0.04), facing: -0.82,
    footL: V(-1.0, 0, -0.52), footR: V(-0.90, 0.09, 0.32),
    footYawL: 1.7, footYawR: 2.2,
    grip: V(-0.58 + aimX * 0.45, 0.62 + aimY * 0.62, 0.10),
    batDir: V(0.90, (aimY - 0.5) * 0.35, -0.30),
    headLook: V(0, -0.1, -1),
  });
}

function pointPose(dir: -1 | 0 | 1): JointPose {
  const p = mixPose(B_STANCE, B_STANCE, 0);
  p.facing = -0.25;
  p.grip = V(-0.92, 1.38, 0.18);
  p.batDir = V(dir * 0.5, 0.42, -0.75).normalize();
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
  p.footL.y += tap * 0.02 * calm;
  if (p.grip && p.batDir) {
    p.grip = p.grip.clone();
    p.batDir = p.batDir.clone();
    const wag = t * 3.4;
    p.grip.x += state.aimX * 0.1 + Math.sin(wag) * 0.008 * calm;
    p.grip.y += (state.aimY - 0.5) * 0.2 + Math.cos(wag * 0.9) * 0.009 * calm;
    p.batDir.x += state.aimX * 0.22 + Math.sin(wag) * 0.03 * calm;
    p.batDir.y += (state.aimY - 0.5) * 0.26 + Math.cos(wag) * 0.022 * calm;
    p.batDir.z += Math.cos(wag * 0.9) * 0.025 * calm;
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

function applyJointPose(ch: GlbCharacter, p: JointPose) {
  ch.pose(p);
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

/** Padded outfield wall with integrated ad panels — one texture wrapped
 *  around the curve, sensible baseball ads, trim line along the top. */
function wallTexture(cfg: StadiumConfig): THREE.CanvasTexture {
  const ads: [string, string, string][] = [
    ["SLUGGER GEAR", "#123a7a", "#ffffff"],
    ["GOLD BALLS", "#8a5a10", "#fff7dd"],
    ["HOME RUN BATTLE", "#7f1d2d", "#ffe9ec"],
    ["ARCADE MODE", "#14532d", "#e7f6ec"],
    ["CALLED SHOT +300", "#1e3a5f", "#dbeafe"],
    ["CYCLE +1000", "#334155", "#f1f5f9"],
  ];
  return canvasTexture(4096, 256, (c) => {
    c.fillStyle = cfg.palette.wall;
    c.fillRect(0, 0, 4096, 256);
    // padding seams
    c.fillStyle = "rgba(0,0,0,0.22)";
    for (let x = 0; x <= 4096; x += 128) c.fillRect(x, 0, 3, 256);
    c.fillRect(0, 124, 4096, 3);
    // ad panels, evenly spaced around the curve; text condensed to
    // compensate for the texture stretching around the arc
    const panelW = 4096 / ads.length;
    ads.forEach((ad, i) => {
      const x = i * panelW;
      c.fillStyle = ad[1];
      c.fillRect(x + 16, 92, panelW - 32, 132);
      c.strokeStyle = "rgba(255,255,255,0.45)";
      c.lineWidth = 4;
      c.strokeRect(x + 24, 100, panelW - 48, 116);
      c.fillStyle = ad[2];
      c.textAlign = "center";
      c.textBaseline = "middle";
      let size = 74;
      c.font = `900 ${size}px system-ui, sans-serif`;
      while (c.measureText(ad[0]).width * 0.55 > panelW - 70 && size > 24) {
        size -= 4;
        c.font = `900 ${size}px system-ui, sans-serif`;
      }
      c.save();
      c.translate(x + panelW / 2, 160);
      c.scale(0.55, 1);
      c.fillText(ad[0], 0, 0);
      c.restore();
    });
    // top trim line (the home-run line)
    c.fillStyle = cfg.palette.wallTrim;
    c.fillRect(0, 0, 4096, 14);
    c.fillStyle = "rgba(0,0,0,0.28)";
    c.fillRect(0, 232, 4096, 24);
  });
}

function buildStadium(cfg: StadiumConfig): Stadium {
  const group = new THREE.Group();
  const pal = cfg.palette;
  const baseR = cfg.wallCentreM + 10; // grandstand front radius (logic m)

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
          gl_FragColor = vec4(c, 1.0); }`,
    }),
  );
  group.add(sky);

  const glow = glowTexture();
  if (!pal.dome) {
    const sun = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glow, color: "#ffd9a0", transparent: true, opacity: 0.85, depthWrite: false,
    }));
    sun.position.set(-150, 42, -260);
    sun.scale.set(150, 150, 1);
    group.add(sun);
  }
  let seed = 99;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  if (!pal.dome) {
    const cloudMat = new THREE.MeshBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0.7 });
    for (let i = 0; i < 9; i++) {
      const cloud = new THREE.Mesh(new THREE.SphereGeometry(16 + rnd() * 18, 14, 10), cloudMat);
      const ang = (-70 + rnd() * 140) * (Math.PI / 180);
      cloud.position.set(Math.sin(ang) * 320, 46 + rnd() * 42, -Math.cos(ang) * 320);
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
  rubber.position.copy(vis(0, 0.35, FIELD.moundZ));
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
  for (const deg of [-40, -20, 0, 20, 40]) {
    const rad = (deg * Math.PI) / 180;
    const r = wallRadiusAt(deg, cfg) - 0.16;
    const pos = vis(Math.sin(rad) * r, 0, Math.cos(rad) * r);
    const feet = Math.round(wallRadiusAt(deg, cfg) * 3.281);
    const marker = new THREE.Mesh(
      new THREE.PlaneGeometry(3.4, 1.05),
      new THREE.MeshBasicMaterial({ map: markerTexture(String(feet)) }),
    );
    marker.position.set(pos.x, wallH - 0.62, pos.z);
    marker.rotation.y = -rad;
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

  // ---- Grandstand: curved tiers (front face + deck), fascia lettering,
  // bunting, crowd. Same one-curve treatment as the wall.
  for (let tier = 0; tier < 4; tier++) {
    const r = baseR + tier * 8.5;
    const yBase = 4.4 + tier * 5.2;
    const tierMat = new THREE.MeshStandardMaterial({
      color: tier % 2 ? pal.stands : pal.standsAlt, roughness: 0.95, side: THREE.DoubleSide,
    });
    group.add(curvedBand(-58, 58,
      (deg) => arcPt(deg, r, yBase - 1.2),
      (deg) => arcPt(deg, r, yBase + 3.6),
      tierMat));
    group.add(curvedBand(-58, 58,
      (deg) => arcPt(deg, r, yBase + 3.6),
      (deg) => arcPt(deg, r + 8.5, yBase + 4.8),
      tierMat));
  }
  const fasciaTex = adTexture([cfg.name.toUpperCase(), pal.fascia, "#f5c542"]);
  fasciaTex.wrapS = THREE.RepeatWrapping;
  const fasciaMat = new THREE.MeshStandardMaterial({ map: fasciaTex, roughness: 0.8, side: THREE.DoubleSide });
  group.add(curvedBand(-54, 54,
    (deg) => arcPt(deg, baseR - 0.18, 5.1),
    (deg) => arcPt(deg, baseR - 0.18, 7.3),
    fasciaMat, 6));
  const buntColors = ["#e63946", "#f8fafc", "#1d4ed8"];
  for (let deg = -54; deg < 54; deg += 3) {
    const rad = (deg * Math.PI) / 180;
    const pos = vis(Math.sin(rad) * (baseR - 0.7), 0, Math.cos(rad) * (baseR - 0.7));
    const tri = new THREE.Mesh(
      new THREE.ConeGeometry(1.05, 2.1, 3),
      new THREE.MeshStandardMaterial({
        color: buntColors[Math.abs(Math.round(deg / 3)) % 3], roughness: 0.85, side: THREE.DoubleSide,
      }),
    );
    tri.position.set(pos.x, 4.15, pos.z);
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
    const deg = -57 + rnd() * 114;
    const rad = (deg * Math.PI) / 180;
    const tier = Math.floor(rnd() * 4);
    const r = baseR + 1 + tier * 8.5 + rnd() * 6;
    const pos = vis(Math.sin(rad) * r, 0, Math.cos(rad) * r);
    const y = 7.6 + tier * 5.2 + rnd() * 2.8;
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
  // Roof rim over the top tier
  const roofMat = new THREE.MeshStandardMaterial({ color: pal.fascia, roughness: 0.9, side: THREE.DoubleSide });
  group.add(curvedBand(-58, 58,
    (deg) => arcPt(deg, baseR + 30, 27.6),
    (deg) => arcPt(deg, baseR + 42, 28.6),
    roofMat));
  if (pal.dome) {
    // Neon dome ring + translucent shell sector over the outfield
    const neonMat = new THREE.MeshBasicMaterial({ color: pal.wallTrim, side: THREE.DoubleSide });
    group.add(curvedBand(-62, 62,
      (deg) => arcPt(deg, baseR + 40, 28.4),
      (deg) => arcPt(deg, baseR + 40, 29.1),
      neonMat));
    group.add(curvedBand(-62, 62,
      (deg) => arcPt(deg, baseR + 40, 29.1),
      (deg) => arcPt(deg, baseR + 8, 44),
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

  // Jumbotron — the board you can hit, placed per park
  const j = cfg.board;
  const jCanvas = document.createElement("canvas");
  jCanvas.width = 1024; jCanvas.height = 430;
  const jTexture = new THREE.CanvasTexture(jCanvas);
  jTexture.colorSpace = THREE.SRGBColorSpace;
  const jMat = new THREE.MeshBasicMaterial({ map: jTexture });
  const boardGroup = new THREE.Group();
  const frame = new THREE.Mesh(new THREE.BoxGeometry(j.w + 3, j.h + 1.6, 2), std("#101c38", 0.55, 0.25));
  frame.castShadow = true;
  boardGroup.add(frame);
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(j.w + 1, j.h + 0.4), jMat);
  screen.position.z = 1.06;
  boardGroup.add(screen);
  const colLen = Math.max(2, j.y - j.h / 2);
  for (const side of [-1, 1]) {
    const column = new THREE.Mesh(new THREE.BoxGeometry(1.4, colLen, 1.4), std("#334155", 0.7, 0.3));
    column.position.set(side * (j.w / 2 - 2), -(j.h / 2 + colLen / 2) + 0.8, 0);
    boardGroup.add(column);
  }
  const jPos = vis(j.x, j.y, j.z);
  boardGroup.position.copy(jPos);
  boardGroup.rotation.y = faceHome(j.x, j.z);
  group.add(boardGroup);
  const bulbMat = new THREE.MeshBasicMaterial({ color: "#ffe9a8" });
  for (let i = 0; i < 14; i++) {
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.32, 8, 6), bulbMat);
    bulb.position.set(-(j.w / 2 + 1) + ((j.w + 2) * i) / 13, j.h / 2 + 1.05, 0.6);
    boardGroup.add(bulb);
  }

  // Tree line beyond the wall at the corners (open-air parks)
  if (pal.trees) {
    const treeMat = std("#1d4d2a", 1);
    const trunkMat = std("#4a3421", 1);
    for (let i = 0; i < 26; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const deg = side * (50 + rnd() * 24);
      const rad = (deg * Math.PI) / 180;
      const r = baseR + 4 + rnd() * 22;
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

  // Floodlight towers, lamps facing home
  for (const deg of [-52, -25, 25, 52]) {
    const rad = (deg * Math.PI) / 180;
    const r = baseR + 24;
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
      map: glow, color: "#fff2c8", transparent: true,
      opacity: pal.dome ? 0.8 : 0.52, depthWrite: false,
    }));
    sprite.position.set(pos.x, 37, pos.z);
    sprite.scale.set(44, 44, 1);
    group.add(sprite);
  }

  return { group, jumbotronCanvas: jCanvas, jumbotronTexture: jTexture, poleMats };
}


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
  private batter: GlbCharacter;
  private pitcher: GlbCharacter;
  private stadium: Stadium;
  private ball: THREE.Mesh;
  private flightBallMesh: THREE.Mesh;
  private flightGlow: THREE.Sprite;
  private reticle: THREE.Group;
  private reticleMats: THREE.MeshBasicMaterial[] = [];
  private calledMarker: THREE.Group;
  private ghostBats: THREE.Mesh[] = [];
  private batGroup = new THREE.Group();
  private batBarrelMat = std("#c98a4b", 0.42);
  private batGripMat = std("#8a5a2b", 0.85);
  private contactFlashSprite: THREE.Sprite;
  private podium: THREE.Group;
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

    // Light rig: key with shadows, sky fill, rim. Intensities and key
    // colour follow the selected park's palette (day / dusk / dome).
    this.hemi = new THREE.HemisphereLight("#cfe4ff", "#2e5d33", 0.95);
    this.scene.add(this.hemi);
    const key = new THREE.DirectionalLight("#ffe3b3", 2.6);
    this.keyLight = key;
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

    this.stadium = buildStadium(DEFAULT_STADIUM);
    this.scene.add(this.stadium.group);

    this.batter = new GlbCharacter(false);
    this.batter.group.scale.setScalar(1.04);
    this.scene.add(this.batter.group);
    this.pitcher = new GlbCharacter(true);
    this.pitcher.group.position.copy(vis(0, 0.33, FIELD.moundZ - 1.3));
    this.pitcher.group.scale.setScalar(1.3);
    this.pitcher.setLook(PITCHER_LOOK, true);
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

    // The bat: a lathed profile (knob, slim handle, swelling barrel)
    // anchored to the pose grip point each frame, so the knob sits
    // under the bottom hand and both hands wrap the handle. Barrel
    // and grip-tape colours follow the equipped bat.
    const profile: [number, number][] = [
      [0.001, 0], [0.027, 0.004], [0.027, 0.02], [0.015, 0.038],
      [0.0145, 0.3], [0.017, 0.45], [0.024, 0.62], [0.031, 0.76],
      [0.032, 0.82], [0.025, 0.855], [0.001, 0.865],
    ];
    const batMesh = new THREE.Mesh(
      new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), 20),
      this.batBarrelMat,
    );
    batMesh.castShadow = true;
    const tape = new THREE.Mesh(new THREE.CylinderGeometry(0.0168, 0.0168, 0.3, 14), this.batGripMat);
    tape.position.y = 0.175;
    const tapeRing = new THREE.Mesh(new THREE.TorusGeometry(0.0175, 0.004, 8, 18), this.batGripMat);
    tapeRing.rotation.x = Math.PI / 2;
    tapeRing.position.y = 0.33;
    this.batGroup.add(batMesh, tape, tapeRing);
    this.batGroup.scale.setScalar(1.04);
    this.scene.add(this.batGroup);

    // Contact flash: a hot burst sprite at the plate on bat-ball
    // contact, sized by quality — the visual half of the crack.
    this.contactFlashSprite = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTexture(), color: "#fff3c4", transparent: true, opacity: 0,
      depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    this.contactFlashSprite.position.copy(vis(0, 1.05, 0.35));
    this.contactFlashSprite.visible = false;
    this.scene.add(this.contactFlashSprite);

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
    if (state.stadium.id !== this.stadiumId) {
      this.stadiumId = state.stadium.id;
      this.scene.remove(this.stadium.group);
      this.stadium.group.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.geometry.dispose();
          const mat = o.material as THREE.Material | THREE.Material[];
          if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
          else mat.dispose();
        }
      });
      this.stadium = buildStadium(state.stadium);
      this.scene.add(this.stadium.group);
      this.jumbotronKey = "";
      const pal = state.stadium.palette;
      this.hemi.intensity = pal.hemiIntensity;
      this.keyLight.intensity = pal.keyIntensity;
      this.keyLight.color.set(pal.keyColor);
      this.scene.fog = new THREE.Fog(pal.skyMid, 170, 460);
    }

    const front = state.camera === "customize";
    const key = JSON.stringify(state.look) + (front ? "F" : "B");
    if (key !== this.lookKey) {
      this.lookKey = key;
      this.batter.setLook(state.look, front);
      this.batBarrelMat.color.set(state.look.bat);
      this.batGripMat.color.set(state.look.batAccent);
    }

    this.podium.visible = front;
    this.batter.group.position.y = front ? 0.14 : 0;
    const bPose = batterPose(state);
    applyJointPose(this.batter, bPose);
    applyJointPose(this.pitcher, pitcherPose(state));
    // Anchor the bat to the grip: knob at the grip point, barrel along
    // batDir, hands stacked on the tape above it.
    if (bPose.grip && bPose.batDir) {
      this.batGroup.visible = true;
      this.batGroup.position.copy(bPose.grip).multiplyScalar(1.04);
      this.batGroup.position.y += front ? 0.14 : 0;
      this.batGroup.quaternion.setFromUnitVectors(UP, bPose.batDir.clone().normalize());
    } else {
      this.batGroup.visible = false;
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
    // Barrel ghosts trailing the whip (only through the fast phase)
    this.ghostBats.forEach((ghost, i) => {
      const gt = state.swingT - 0.016 * (i + 1);
      const show = state.swingT > 0.03 && state.swingT < 0.24 && gt > 0.02;
      ghost.visible = show;
      if (!show) return;
      const gp = swingPose(gt, state.aimX, state.aimY, state);
      if (gp.grip && gp.batDir) {
        ghost.position.copy(gp.grip).multiplyScalar(1.04);
        ghost.position.y += front ? 0.14 : 0;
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
    const trail = state.trail.slice(-64);
    if (trail.length > 1) {
      const pts = trail.map((pt) => vis(pt.x, pt.y, pt.z));
      const camPos = this.camera.position;
      pts.forEach((v, i) => {
        const t01 = i / (pts.length - 1); // 0 tail -> 1 head
        const prev = pts[Math.max(0, i - 1)] ?? v;
        const next = pts[Math.min(pts.length - 1, i + 1)] ?? v;
        const dir = next.clone().sub(prev);
        const toCam = camPos.clone().sub(v);
        const side = new THREE.Vector3().crossVectors(dir, toCam);
        if (side.lengthSq() < 1e-8) side.set(0, 1, 0);
        side.normalize();
        // Taper: hair-thin at the tail, soft width at the ball, scaled
        // with distance so it reads the same near and far.
        const dist = clamp(v.distanceTo(camPos) / 55, 0.35, 2.4);
        const w = (0.012 + 0.075 * Math.pow(t01, 1.6)) * dist;
        const fade = Math.pow(t01, 1.8) * 0.9;
        const a = v.clone().addScaledVector(side, w);
        const b = v.clone().addScaledVector(side, -w);
        this.trailPositions.set([a.x, a.y, a.z, b.x, b.y, b.z], i * 6);
        // Warm gold, darkening to invisible at the tail (additive).
        this.trailColors.set([fade, fade * 0.78, fade * 0.3, fade, fade * 0.78, fade * 0.3], i * 6);
      });
      this.trailRibbon.geometry.setDrawRange(0, (pts.length - 1) * 6);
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
        targetPos = V(0.95 + drift, 1.88, portrait ? 7.5 : 6.4);
        targetLook = V(-0.6, -0.62, -12);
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
        if (!this.flightCut && b.z > 30) {
          this.flightCut = true;
          cut = true; // broadcast cut to a side tracking angle
        }
        if (this.flightCut) {
          // Side tracking dolly: camera travels with the ball, fast pan.
          const side = b.x < 0 ? -1 : 1;
          targetPos = V(side * 27, 8.5, ballV.z + 14);
          targetLook = ballV.clone();
        } else {
          targetPos = V(0.6 + b.x * 0.04, 2.35 + b.y * 0.05, 5.4);
          targetLook = ballV.clone().add(V(b.x * 0.1, 1.0, 5));
        }
        break;
      }
      case "replay": {
        // Multi-angle replay director, quick broadcast cuts:
        //  0 close-up on the batter/contact (slow-mo), pan to the ball
        //  1 side tracking dolly — fast pan with the flight
        //  2 low hero angle, ball sails overhead toward the wall
        //  3 behind-the-board finale, ball comes at the camera
        const b = state.flightBall;
        const ballV = b ? vis(b.x, Math.max(0.9, b.y), b.z) : null;
        const side = b && b.x > 2 ? 1 : -1;
        cut = modeChanged || state.replayShot !== this.lastReplayShot;
        switch (state.replayShot) {
          case 1:
            targetPos = V(side * 24, 7.5, (ballV?.z ?? -30) + 12);
            targetLook = ballV ?? V(0, 6, -40);
            break;
          case 2:
            targetPos = V(side * 10, 1.15, -50);
            targetLook = ballV ?? V(0, 10, -70);
            break;
          case 3: {
            const board = state.stadium.board;
            const boardV = vis(board.x, board.y, board.z);
            targetPos = V(boardV.x + 19, Math.max(10, boardV.y - 2), boardV.z - 11);
            targetLook = ballV ?? boardV.clone();
            break;
          }
          default:
            // Close-up: front-side of the plate, batter fills the frame;
            // after contact the look whips after the ball.
            targetPos = V(2.35, 1.5, 2.45);
            targetLook = ballV && state.replayT > 0.62
              ? ballV.clone()
              : V(-0.62, 1.08, -0.1);
        }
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
    this.lastReplayShot = state.camera === "replay" ? state.replayShot : -1;

    const k = cut || this.reducedMotion ? 1 : 1 - Math.pow(0.0001, Math.min(dt, 0.05));
    const lookK = cut || this.reducedMotion ? 1
      : state.camera === "flight" || state.camera === "replay"
        ? 1 - Math.pow(0.000000001, Math.min(dt, 0.05))
        : 1 - Math.pow(0.000001, Math.min(dt, 0.05));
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
