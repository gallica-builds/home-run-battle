// Original procedural chibi character + its pose contract.
// No external model or skeleton asset: lathed/capsule/tube forms
// posed by two-bone IK from joint targets (see ChibiCharacter).

import * as THREE from "three";
import { brandById } from "./brands";
import { canvasTexture, drawBrandPanel, faceTexture, patternTexture } from "./textures";

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export interface Look {
  skin: string; hairStyle: string; hairColor: string; face: string;
  jersey: string; jerseyAccent: string; jerseyPattern: string;
  pants: string; pantsAccent: string; pantsPattern: string;
  cleats: string; cleatsAccent: string; cleatsPattern: string;
  glasses: string; glassesColor: string;
  eyePatch: string; eyePatchColor: string; eyePatchAccent: string;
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


/** Cute chibi proportions (locked whimsical-render direction),
 *  designed into the procedural character below: head ~1/3 of
 *  height, neck gap, jersey torso, belt break, short legs,
 *  chunky cleats. Pose targets authored in adult space are
 *  compressed into chibi space in chibiPose() so grip wrap, gaze
 *  and swing timing carry over unchanged. Customization
 *  bodyW/bodyH multiply on top. */
export const CHIBI_W = 1.06;
export const CHIBI_H = 1.02;
/** Character base scales (pitcher reads bigger at mound distance). */
/** Sole plane for the batter: the home dirt circle sits at y=0.032,
 *  so soles rest at 0.03 — on the dirt, not sunk into it. The
 *  editor podium top is y=0.14 and the mound top y=0.33. */
/** Pose-space compression into chibi proportions (see chibiPose). */
export const POSE_XZ_BATTER = 0.82;
const POSE_XZ_PITCHER = 0.68;
const POSE_Y_BODY_BATTER = 0.58;
const POSE_Y_BODY_PITCHER = 0.56;
export const POSE_Y_HAND = 0.76;
const POSE_Y_FOOT = 0.62;

export interface JointPose {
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
  /** Optional authored mid-joint hints (pitcher delivery): where
   *  the elbow/knee should sit, so two-bone IK bends the limb the
   *  way a human joint actually bends instead of a fixed pole
   *  locking it straight. Batter poses leave these unset. */
  elbowL?: THREE.Vector3;
  elbowR?: THREE.Vector3;
  kneeL?: THREE.Vector3;
  kneeR?: THREE.Vector3;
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
export function chibiPose(p: JointPose, isPitcher: boolean): JointPose {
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
    elbowL: p.elbowL ? hand(p.elbowL) : undefined,
    elbowR: p.elbowR ? hand(p.elbowR) : undefined,
    kneeL: p.kneeL ? foot(p.kneeL) : undefined,
    kneeR: p.kneeR ? foot(p.kneeR) : undefined,
  };
}

/** Grip point in chibi local space (what pose() uses), so the
 *  renderer anchors bat + gloves exactly where the hands are. */
export function chibiGripLocal(grip: THREE.Vector3, batterHand: "R" | "L"): THREE.Vector3 {
  const anchorX = (batterHand === "L" ? 1 : -1) * 0.95;
  return V(
    anchorX + (grip.x - anchorX) * POSE_XZ_BATTER,
    grip.y * POSE_Y_HAND,
    grip.z * POSE_XZ_BATTER,
  );
}


/* ------------------------------------------------------------------ */
/* Original procedural chibi character                                 */
/*                                                                     */
/* Built entirely from lathed / capsule / tube forms in code — no      */
/* external model, no skeleton asset, nothing to credit. Proportions   */
/* are designed, not squashed: head ~1/3 of height, a real neck gap,   */
/* a jersey torso broken from the pants by belt + collar + placket,    */
/* short legs and chunky cleats. Poses arrive as joint targets         */
/* (pelvis/chest/feet/grip); two-bone IK places elbows/knees and the   */
/* limb segments stretch between joints, so hands stay stacked on      */
/* the bat handle and feet stay planted in every animation.            */
/* ------------------------------------------------------------------ */

const UP = new THREE.Vector3(0, 1, 0);

/** Direction from palm centre to wrist: perpendicular to the bat,
 *  toward where the elbows hang (down/back). Keeps wrists neutral. */
export function wristOffsetDir(batDir: THREE.Vector3, back?: THREE.Vector3): THREE.Vector3 {
  // Wrist sits toward the body and slightly down from the palm —
  // the direction the forearm actually arrives from — not straight
  // down, which bent the hand 90 degrees off the forearm.
  const dir = new THREE.Vector3(0, -0.55, 0);
  if (back) dir.addScaledVector(back, 0.9);
  const perp = dir.addScaledVector(batDir, -dir.dot(batDir));
  if (perp.lengthSq() < 1e-5) perp.set(-1, 0, 0);
  return perp.normalize();
}

/** Plane bent to hug a curved surface (jersey torso, face, helmet):
 *  z += bendX*x^2 + bendY*y^2 in geometry space, so patch edges wrap
 *  toward the body instead of floating off it. */
export function curvedPlane(w: number, h: number, bendX: number, bendY: number): THREE.PlaneGeometry {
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

/** Unit capsule (radius 0.5, total height 2) stretched between two
 *  joints by setSegment — one shared geometry for every limb. */
/** Static scenery never moves: freeze local matrices so the frame
 *  loop skips recomputing hundreds of stadium transforms. Sprites
 *  (floodlight glows) stay live — they pulse on hits. */
export function freezeStatic(root: THREE.Object3D) {
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    if (!(o instanceof THREE.Sprite)) o.matrixAutoUpdate = false;
  });
}

// Authored limb profiles: lathed tubes with real muscle taper —
// deltoid swell into elbow, calf bulge into ankle — so limbs read
// sculpted, never as uniform capsules. Radius factor vs length,
// a(-1) -> b(+1); setSegment scales x/z by diameter, y by length.
const SEGMENT_PROFILES: Record<string, [number, number][]> = {
  neck: [[0.02,-1],[0.4,-0.9],[0.44,-0.3],[0.42,0.4],[0.38,0.9],[0.02,1]],
  upperArm: [[0.34,-1],[0.46,-0.9],[0.52,-0.62],[0.5,-0.25],[0.44,0.25],[0.39,0.75],[0.36,0.94],[0.34,1]],
  foreArm: [[0.33,-1],[0.42,-0.9],[0.45,-0.55],[0.42,-0.1],[0.37,0.45],[0.32,0.85],[0.29,0.95],[0.27,1]],
  thigh: [[0.38,-1],[0.5,-0.9],[0.53,-0.55],[0.5,-0.1],[0.45,0.4],[0.4,0.8],[0.37,0.95],[0.35,1]],
  shin: [[0.34,-1],[0.42,-0.9],[0.46,-0.6],[0.44,-0.25],[0.38,0.3],[0.32,0.75],[0.29,0.94],[0.27,1]],
};
const segmentGeoCache = new Map<string, THREE.LatheGeometry>();
function segmentGeo(kind: string): THREE.LatheGeometry {
  let g = segmentGeoCache.get(kind);
  if (!g) {
    const pts = (SEGMENT_PROFILES[kind] ?? SEGMENT_PROFILES.neck as [number, number][])
      .map(([r, y]) => new THREE.Vector2(r, y));
    g = new THREE.LatheGeometry(pts, 20);
    segmentGeoCache.set(kind, g);
  }
  return g;
}
function segmentMesh(mat: THREE.Material, kind: string): THREE.Mesh {
  const m = new THREE.Mesh(segmentGeo(kind), mat);
  m.castShadow = true;
  m.frustumCulled = false;
  return m;
}
const segDir = new THREE.Vector3();
function setSegment(mesh: THREE.Mesh, a: THREE.Vector3, b: THREE.Vector3, r: number) {
  segDir.subVectors(b, a);
  const len = Math.max(0.02, segDir.length());
  mesh.position.copy(a).addScaledVector(segDir, 0.5);
  mesh.quaternion.setFromUnitVectors(UP, segDir.normalize());
  mesh.scale.set(r * 2, len / 2, r * 2);
}

/** Two-bone IK: returns the mid joint (elbow/knee) and the target
 *  clamped into reach, so a limb never stretches past its length
 *  or folds double. */
function solveTwoBone(
  root: THREE.Vector3, target: THREE.Vector3,
  l1: number, l2: number, pole: THREE.Vector3,
): { mid: THREE.Vector3; end: THREE.Vector3 } {
  const to = target.clone().sub(root);
  const dist = clamp(to.length(), Math.abs(l1 - l2) + 0.02, l1 + l2 - 0.004);
  const dir = to.lengthSq() > 1e-8 ? to.normalize() : new THREE.Vector3(0, -1, 0);
  const end = root.clone().addScaledVector(dir, dist);
  const a = (l1 * l1 - l2 * l2 + dist * dist) / (2 * dist);
  const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
  const bend = pole.clone().addScaledVector(dir, -pole.dot(dir));
  if (bend.lengthSq() < 1e-6) bend.set(0, -1, 0);
  bend.normalize();
  const mid = root.clone().addScaledVector(dir, a).addScaledVector(bend, h);
  return { mid, end };
}

export class ChibiCharacter {
  group = new THREE.Group();
  private mats = new Map<string, THREE.MeshStandardMaterial>();
  private accessories = new Map<string, THREE.Group>();
  private numberMat: THREE.MeshStandardMaterial | null = null;
  private sponsorMats: THREE.MeshStandardMaterial[] = [];
  private sponsorMeshes: THREE.Mesh[] = [];
  private wristbandMeshes: THREE.Mesh[] = [];
  private wristbandMat = new THREE.MeshStandardMaterial({ roughness: 0.85 });
  private texCache = new Map<string, THREE.CanvasTexture>();
  private faceMat = new THREE.MeshStandardMaterial({
    transparent: true, roughness: 0.65, alphaTest: 0.03,
    polygonOffset: true, polygonOffsetFactor: -2,
  });
  private torsoGroup = new THREE.Group();
  private headGroup = new THREE.Group();
  private accessoryRoot = new THREE.Group();
  private fringe = new THREE.Group();
  private seg = new Map<string, THREE.Mesh>();
  private joint = new Map<string, THREE.Mesh>();
  private shoeL = new THREE.Group();
  private shoeR = new THREE.Group();
  private handMeshL: THREE.Mesh;
  private handMeshR: THREE.Mesh;
  private mitt = new THREE.Group();
  private earMeshes: THREE.Mesh[] = [];
  private wristLocal: Record<"L" | "R", THREE.Vector3> = {
    L: new THREE.Vector3(), R: new THREE.Vector3(),
  };
  private elbowLocal: Record<"L" | "R", THREE.Vector3> = {
    L: new THREE.Vector3(), R: new THREE.Vector3(),
  };

  constructor(private isPitcher: boolean) {
    const mkMat = (name: string, color: string, roughness = 0.78) => {
      const m = new THREE.MeshStandardMaterial({ color, roughness });
      this.mats.set(name, m);
      return m;
    };
    const skin = mkMat("Skin_1", "#b97a4e", 0.42);
    mkMat("__skinShade", "#9c6540", 0.68);
    mkMat("__hairAcc", "#1c1c22", 0.9);
    mkMat("__darkAcc", "#111827", 0.35);
    const hat = mkMat("__hatAcc", "#1d4ed8", 0.16); hat.metalness = 0.12;
    hat.side = THREE.DoubleSide;
    const hatAccent = mkMat("__hatAccent", "#f8fafc", 0.6);
    hatAccent.side = THREE.DoubleSide;
    mkMat("__beltAcc", "#1d4ed8", 0.7);
    const jersey = mkMat("Kit_White", "#f8fafc", 0.58);
    const sleeves = mkMat("Kit_Navy", "#1d4ed8", 0.85);
    const pants = mkMat("Kit_Grey", "#e5e7eb", 0.85);
    const sock = mkMat("Sock_Navy", "#1d4ed8", 0.9);
    const cleats = mkMat("Cleat_Black", "#111827", 0.38);

    // Torso: lathed jersey — narrow waist, broad chest, shoulder
    // roll — squashed front-to-back so it reads as a body, not a tube.
    const profile: [number, number][] = [
      [0.001, -0.06], [0.13, -0.055], [0.168, -0.01], [0.178, 0.05],
      [0.176, 0.12], [0.19, 0.2], [0.196, 0.26], [0.172, 0.315],
      [0.118, 0.35], [0.055, 0.365], [0.001, 0.37],
    ];
    const torso = new THREE.Mesh(
      new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), 30),
      jersey);
    torso.scale.set(1, 1, 0.74);
    torso.castShadow = true;
    this.torsoGroup.add(torso);
    // Pelvis / pants seat under the belt.
    const pelvisProfile: [number, number][] = [
      [0.001, -0.155], [0.1, -0.148], [0.152, -0.118], [0.176, -0.07],
      [0.182, -0.02], [0.176, 0.025], [0.15, 0.055], [0.001, 0.065],
    ];
    const pelvisMesh = new THREE.Mesh(
      new THREE.LatheGeometry(pelvisProfile.map(([r, y]) => new THREE.Vector2(r, y)), 28), pants);
    pelvisMesh.scale.set(1, 1, 0.78);
    pelvisMesh.position.y = -0.01;
    pelvisMesh.castShadow = true;
    this.torsoGroup.add(pelvisMesh);
    this.group.add(this.torsoGroup);

    // Head: one lathed skull profile — chin, jaw taper, cheek
    // width, forehead, crown — squashed front-to-back. A single
    // authored form, not stacked spheres. Painted face rides a
    // curved plane on the front; hair fringe peeks under headwear.
    const skullProfile: [number, number][] = [
      [0.001, -0.208], [0.062, -0.2], [0.112, -0.172], [0.148, -0.125],
      [0.17, -0.065], [0.179, -0.005], [0.178, 0.055], [0.166, 0.115],
      [0.14, 0.162], [0.098, 0.193], [0.048, 0.21], [0.001, 0.216],
    ];
    const skull = new THREE.Mesh(
      new THREE.LatheGeometry(skullProfile.map(([r, y]) => new THREE.Vector2(r, y)), 36), skin);
    skull.scale.set(1, 1, 0.93);
    skull.castShadow = true;
    const nose = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12),
      this.mats.get("__skinShade") as THREE.MeshStandardMaterial);
    nose.scale.set(0.024, 0.03, 0.028);
    nose.position.set(0, -0.03, 0.162);
    const face = new THREE.Mesh(curvedPlane(0.335, 0.335, -2.0, -0.5), this.faceMat);
    face.position.set(0, -0.012, 0.163);
    // Fringe tufts across the forehead + sideburns, hair-coloured.
    const fringeMat = this.mats.get("__hairAcc") as THREE.MeshStandardMaterial;
    for (let i = -2; i <= 2; i++) {
      const tuft = new THREE.Mesh(new THREE.CapsuleGeometry(0.026, 0.045, 4, 10), fringeMat);
      tuft.position.set(i * 0.052, 0.108 - Math.abs(i) * 0.012, 0.142 - Math.abs(i) * 0.016);
      tuft.rotation.set(0.5, 0, i * -0.28);
      tuft.scale.set(1, 1, 0.62);
      this.fringe.add(tuft);
    }
    for (const side of [-1, 1]) {
      const burn = new THREE.Mesh(new THREE.CapsuleGeometry(0.024, 0.07, 4, 10), fringeMat);
      burn.position.set(side * 0.163, 0.015, 0.045);
      burn.scale.set(0.6, 1, 1);
      this.fringe.add(burn);
    }
    this.headGroup.scale.setScalar(0.94);
    this.headGroup.add(this.fringe);
    this.headGroup.add(skull, nose, face);
    // Accessories were authored around a skull-base origin; scale
    // them onto this skull and drop the root to the jaw line.
    this.accessoryRoot.scale.setScalar(1.78);
    this.accessoryRoot.position.set(0, -0.148, -0.012);
    this.headGroup.add(this.accessoryRoot);
    this.group.add(this.headGroup);

    // Limb segments + joint spheres.
    const segDefs: [string, THREE.MeshStandardMaterial, string][] = [
      ["neck", skin, "neck"],
      // Arm chain: skin upper arm shoulder->elbow, jersey sleeve cap
      // over its top half, compression-sleeve forearm elbow->wrist.
      // Every segment runs joint to joint, so the elbow sphere sits
      // ON the chain — never a detached ball beside the torso.
      ["upperArmL", skin, "upperArm"], ["upperArmR", skin, "upperArm"],
      ["sleeveL", jersey, "upperArm"], ["sleeveR", jersey, "upperArm"],
      ["foreArmL", skin, "foreArm"], ["foreArmR", skin, "foreArm"],
      ["compSleeveL", sleeves, "foreArm"], ["compSleeveR", sleeves, "foreArm"],
      ["thighL", pants, "thigh"], ["thighR", pants, "thigh"],
      ["shinL", pants, "shin"], ["shinR", pants, "shin"],
      ["sockL", sock, "shin"], ["sockR", sock, "shin"],
    ];
    for (const [name, mat, kind] of segDefs) {
      const m = segmentMesh(mat, kind);
      this.seg.set(name, m);
      this.group.add(m);
    }
    const jointDefs: [string, THREE.MeshStandardMaterial][] = [
      ["shoulderL", jersey], ["shoulderR", jersey],
      ["elbowL", skin], ["elbowR", skin],
      ["kneeL", pants], ["kneeR", pants],
      ["hipL", pants], ["hipR", pants],
    ];
    for (const [name, mat] of jointDefs) {
      const m = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 14), mat);
      m.castShadow = true;
      m.frustumCulled = false;
      this.joint.set(name, m);
      this.group.add(m);
    }

    // Chunky cleats: sole, upper, toe cap, heel — toe toward +Z.
    const buildShoe = (g: THREE.Group) => {
      // Extruded side profile: heel counter, ankle collar, tongue
      // slope, toe spring — a real shoe silhouette with bevelled
      // edges, toe toward +Z, sole flat on y=0.
      const prof = new THREE.Shape();
      prof.moveTo(-0.105, 0.012);
      prof.lineTo(0.128, 0.012);
      prof.quadraticCurveTo(0.152, 0.014, 0.148, 0.042);
      prof.quadraticCurveTo(0.142, 0.07, 0.1, 0.082);
      prof.quadraticCurveTo(0.045, 0.096, 0.012, 0.118);
      prof.quadraticCurveTo(-0.012, 0.132, -0.038, 0.13);
      prof.quadraticCurveTo(-0.07, 0.128, -0.082, 0.104);
      prof.quadraticCurveTo(-0.104, 0.07, -0.105, 0.012);
      const upperGeo = new THREE.ExtrudeGeometry(prof, {
        depth: 0.096, bevelEnabled: true, bevelThickness: 0.016,
        bevelSize: 0.015, bevelSegments: 3, curveSegments: 10,
      });
      upperGeo.translate(0, 0, -0.048);
      upperGeo.rotateY(-Math.PI / 2);
      const upper = new THREE.Mesh(upperGeo, cleats);
      upper.castShadow = true;
      const soleShape = new THREE.Shape();
      soleShape.moveTo(-0.112, 0);
      soleShape.lineTo(0.136, 0);
      soleShape.quadraticCurveTo(0.158, 0.002, 0.154, 0.02);
      soleShape.lineTo(-0.108, 0.02);
      soleShape.quadraticCurveTo(-0.116, 0.01, -0.112, 0);
      const soleGeo = new THREE.ExtrudeGeometry(soleShape, {
        depth: 0.104, bevelEnabled: true, bevelThickness: 0.014,
        bevelSize: 0.013, bevelSegments: 2, curveSegments: 8,
      });
      soleGeo.translate(0, 0, -0.052);
      soleGeo.rotateY(-Math.PI / 2);
      const sole = new THREE.Mesh(soleGeo,
        new THREE.MeshStandardMaterial({ color: "#f8fafc", roughness: 0.55 }));
      g.add(sole, upper);
      for (let i = 0; i < 3; i++) {
        const lace = new THREE.Mesh(new THREE.TorusGeometry(0.038, 0.0065, 8, 18),
          new THREE.MeshStandardMaterial({ color: "#f8fafc", roughness: 0.8 }));
        lace.position.set(0, 0.104 - i * 0.011, 0.02 + i * 0.03);
        lace.rotation.x = Math.PI / 2 - 0.42;
        lace.scale.set(1, 0.6, 1);
        g.add(lace);
      }
      this.group.add(g);
    };
    buildShoe(this.shoeL);
    buildShoe(this.shoeR);

    // Hands: pitcher's are skin spheres (+ a real mitt on the glove
    // hand); the batter's hands ARE the sculpted batting gloves on
    // the handle, so his skin hands stay hidden.
    this.handMeshL = new THREE.Mesh(new THREE.SphereGeometry(0.047, 18, 14), skin);
    this.handMeshR = new THREE.Mesh(new THREE.SphereGeometry(0.047, 18, 14), skin);
    this.handMeshL.scale.set(0.88, 1.12, 0.95);
    this.handMeshR.scale.set(0.88, 1.12, 0.95);
    this.handMeshL.castShadow = this.handMeshR.castShadow = true;
    this.handMeshL.visible = this.handMeshR.visible = isPitcher;
    this.group.add(this.handMeshL, this.handMeshR);
    if (isPitcher) {
      const leather = new THREE.MeshStandardMaterial({ color: "#8a4b21", roughness: 0.72 });
      const leatherDark = new THREE.MeshStandardMaterial({ color: "#5f3011", roughness: 0.8 });
      const pocket = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 18), leather);
      pocket.scale.set(0.082, 0.1, 0.046);
      pocket.castShadow = true;
      const web = new THREE.Mesh(new THREE.SphereGeometry(1, 18, 12), leatherDark);
      web.scale.set(0.062, 0.085, 0.03);
      web.position.set(0.055, 0.055, 0.012);
      this.mitt.add(pocket, web);
      for (let i = 0; i < 4; i++) {
        const finger = new THREE.Mesh(new THREE.CapsuleGeometry(0.021, 0.075, 4, 10), leather);
        finger.position.set(-0.058 + i * 0.038, 0.128, 0.004);
        finger.rotation.z = (i - 1.5) * -0.14;
        finger.castShadow = true;
        this.mitt.add(finger);
      }
      const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(0.024, 0.07, 4, 10), leather);
      thumb.position.set(-0.098, 0.01, 0.01);
      thumb.rotation.z = 0.7;
      this.mitt.add(thumb);
      this.group.add(this.mitt);
    }

    this.buildAccessories();
    // Accessory shapes are static in head space; only the head
    // moves. Bake local matrices first, then freeze them.
    this.accessoryRoot.updateMatrixWorld(true);
    this.accessoryRoot.traverse((o) => { o.matrixAutoUpdate = false; });
  }

  private buildAccessories() {
    const head = this.accessoryRoot;
    const hairMat = this.mats.get("__hairAcc") as THREE.MeshStandardMaterial;
    const darkMat = this.mats.get("__darkAcc") as THREE.MeshStandardMaterial;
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
    const skinShade = this.mats.get("__skinShade") as THREE.MeshStandardMaterial;
    for (const side of [-1, 1]) {
      const ear = new THREE.Mesh(new THREE.SphereGeometry(0.052, 16, 12), skinShade);
      ear.position.set(side * 0.172, -0.012, 0.004);
      ear.scale.set(0.42, 1, 0.66);
      ear.rotation.z = side * -0.08;
      ear.castShadow = true;
      const inner = new THREE.Mesh(new THREE.SphereGeometry(0.03, 12, 9), skinShade);
      inner.position.set(side * 0.186, -0.01, 0.012);
      inner.scale.set(0.3, 0.82, 0.52);
      this.earMeshes.push(ear, inner);
      this.headGroup.add(ear, inner);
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
    const hatMat = this.mats.get("__hatAcc") as THREE.MeshStandardMaterial;
    const hatAccentMat = this.mats.get("__hatAccent") as THREE.MeshStandardMaterial;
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
      g.add(domeMesh(0.103, 0.148, 0.82, 0.62));
      g.add(brimMesh(0.084, 0.105, 0.132, 1, 0.14));
      const ridge = new THREE.Mesh(new THREE.CapsuleGeometry(0.009, 0.06, 4, 10), hatAccentMat);
      ridge.position.set(0, 0.214, 0.018);
      ridge.rotation.x = Math.PI / 2;
      ridge.scale.set(0.7, 1, 0.55);
      g.add(ridge);
      for (const side of [-1, 1]) {
        const ear = new THREE.Mesh(new THREE.SphereGeometry(0.042, 18, 14), hatMat);
        ear.scale.set(0.34, 1, 1);
        ear.position.set(side * 0.098, 0.078, 0.008);
        g.add(ear);
        const hole = new THREE.Mesh(new THREE.CircleGeometry(0.017, 18),
          new THREE.MeshStandardMaterial({ color: "#0a1830", roughness: 0.9 }));
        hole.position.set(side * 0.113, 0.078, 0.008);
        hole.rotation.y = side * Math.PI / 2;
        g.add(hole);
      }
    });
    mk("hat-earflap", (g) => {
      g.add(domeMesh(0.103, 0.148, 0.82, 0.62));
      g.add(brimMesh(0.084, 0.105, 0.132, 1, 0.14));
      for (const side of [-1, 1]) {
        const flap = new THREE.Mesh(new THREE.SphereGeometry(0.054, 18, 14), hatMat);
        flap.scale.set(0.34, 1.08, 1);
        flap.position.set(side * 0.098, 0.064, 0.006);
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
      g.add(domeMesh(0.103, 0.148, 0.82, 0.62));
      g.add(brimMesh(0.084, 0.105, 0.132, 1, 0.14));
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
    // Hair, facial hair and eyewear sit slightly proud of the
    // skull so they never z-fight the face plane.
    for (const [id, g] of this.accessories) {
      if (id.startsWith("hair-")) { g.scale.set(0.86, 0.93, 0.9); g.position.set(0, 0.014, 0.01); }
      else if (id.startsWith("fh-")) { g.scale.set(0.82, 0.92, 0.9); g.position.set(0, 0.006, 0.008); }
      else if (id.startsWith("glasses-") || id.startsWith("patch-")) {
        g.scale.set(0.88, 0.96, 0.96); g.position.set(0, 0.004, 0.002);
      }
    }
    // Belt + collar + placket: hard visual breaks between
    // jersey/pants and torso/head — segments, not one egg.
    const beltMat = this.mats.get("__beltAcc") as THREE.MeshStandardMaterial;
    const belt = new THREE.Mesh(
      new THREE.CylinderGeometry(0.182, 0.192, 0.062, 28, 1, true), beltMat);
    belt.scale.set(1, 1, 0.76);
    belt.position.y = 0.045;
    belt.castShadow = true;
    const buckle = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.052, 0.022),
      new THREE.MeshStandardMaterial({ color: "#f5c542", roughness: 0.32, metalness: 0.55 }));
    buckle.position.set(0, 0.045, 0.142);
    const collar = new THREE.Mesh(new THREE.TorusGeometry(0.108, 0.03, 12, 28), beltMat);
    collar.rotation.x = Math.PI / 2;
    collar.scale.set(1, 0.8, 1);
    collar.position.y = 0.335;
    collar.castShadow = true;
    const placket = new THREE.Mesh(new THREE.BoxGeometry(0.034, 0.25, 0.014), beltMat);
    placket.position.set(0, 0.185, 0.141);
    placket.rotation.x = -0.06;
    this.torsoGroup.add(belt, buckle, collar, placket);
    for (let i = 0; i < 3; i++) {
      const btn = new THREE.Mesh(new THREE.SphereGeometry(0.011, 10, 8),
        new THREE.MeshStandardMaterial({ color: "#f8fafc", roughness: 0.4 }));
      btn.position.set(0, 0.27 - i * 0.075, 0.152);
      this.torsoGroup.add(btn);
    }
    // Back number + nameplate, curved flush onto the jersey back.
    this.numberMat = new THREE.MeshStandardMaterial({
      transparent: true, roughness: 0.85, alphaTest: 0.04,
      polygonOffset: true, polygonOffsetFactor: -2,
    });
    const num = new THREE.Mesh(curvedPlane(0.27, 0.25, -1.5, -0.8), this.numberMat);
    num.position.set(0, 0.19, -0.137);
    num.rotation.y = Math.PI;
    this.torsoGroup.add(num);
    // Sponsor patches: chest, side, helmet sticker.
    const chestPatch = this.sponsorPlane(0.2, 0.08, -1.5);
    chestPatch.position.set(0, 0.245, 0.146);
    this.torsoGroup.add(chestPatch);
    const sticker = this.sponsorPlane(0.07, 0.045, -4);
    sticker.position.set(0.102, 0.165, 0.018);
    sticker.rotation.y = Math.PI / 2;
    head.add(sticker);
    // Wristbands ride the forearms as dynamic segments (pose()).
    for (let i = 0; i < 2; i++) {
      const band = segmentMesh(this.wristbandMat, "foreArm");
      band.visible = false;
      this.group.add(band);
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

  /** Pattern texture on a kit material (cached; colour goes white so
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
    const set = (name: string, color: string) => this.mats.get(name)?.color.set(color);
    set("Skin_1", look.skin);
    // Painted chibi face for the equipped expression, brows in the
    // hair colour (pitcher: locked-in focus face).
    {
      const faceId = this.isPitcher ? "face-focus" : look.face;
      const key = `face|${faceId}|${look.skin}|${look.hairColor}`;
      let tex = this.texCache.get(key);
      if (!tex) {
        tex = faceTexture(faceId, look.skin, look.hairColor);
        this.texCache.set(key, tex);
      }
      this.faceMat.map = tex;
      this.faceMat.needsUpdate = true;
    }
    set("__hairAcc", look.hairColor);
    // Kit designs are canvas pattern textures on the procedural
    // jersey/pants/sleeve/cleat surfaces.
    this.applyPattern("Kit_White", look.jerseyPattern, look.jersey, look.jerseyAccent, 1.6);
    // Compression sleeves carry their own design on the sleeve material.
    if (this.isPitcher) {
      set("Kit_Navy", look.jerseyAccent);
      const kitNavy = this.mats.get("Kit_Navy");
      if (kitNavy) { kitNavy.map = null; kitNavy.needsUpdate = true; }
    } else {
      this.applyPattern("Kit_Navy", look.sleevesPattern, look.sleeves, look.sleevesAccent, 1.2);
    }
    this.applyPattern("Kit_Grey", look.pantsPattern, look.pants, look.pantsAccent, 1.4);
    set("Sock_Navy", look.pantsAccent === look.pants ? look.jerseyAccent : look.pantsAccent);
    this.applyPattern("Cleat_Black", look.cleatsPattern, look.cleats, look.cleatsAccent, 1.1);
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
    // Hair vs hat visibility:
    // A batting helmet covers the hairstyle completely; caps hide
    // top styles but long/ponytail/mullet/braids/afro/dreads/shag
    // still show under them. No-hat, visor and headband show the
    // full hairstyle — that is how you preview hair in the shop.
    const hat = this.isPitcher ? "cap-team" : look.helmetStyle;
    const fullHelmet = hat.startsWith("helmet-") && hat !== "helmet-none";
    const openHat = hat === "helmet-none" || hat === "cap-visor" || hat === "hat-headband";
    const underCap = ["hair-long", "hair-ponytail", "hair-mullet", "hair-braids", "hair-afro", "hair-dreads", "hair-shag"].includes(look.hairStyle);
    this.fringe.visible = look.hairStyle !== "hair-bald" && !fullHelmet;
    for (const ear of this.earMeshes) ear.visible = !fullHelmet;
    const hairShows = !this.isPitcher && look.hairStyle !== "hair-bald" &&
      (openHat || (!fullHelmet && underCap));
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


  /** World wrist + elbow, for the glove-to-forearm bridge. */
  wristWorld(side: "L" | "R"): { wrist: THREE.Vector3; elbow: THREE.Vector3 } {
    this.group.updateMatrixWorld(true);
    return {
      wrist: this.group.localToWorld(this.wristLocal[side].clone()),
      elbow: this.group.localToWorld(this.elbowLocal[side].clone()),
    };
  }

  pose(pRaw: JointPose) {
    const p = chibiPose(pRaw, this.isPitcher);
    const facingVec = new THREE.Vector3(Math.cos(p.facing), 0, Math.sin(p.facing));
    const side = new THREE.Vector3(facingVec.z, 0, -facingVec.x);
    const spine = p.chest.clone().sub(p.pelvis);
    const spineDir = spine.clone().normalize();
    const spineLen = Math.max(0.12, spine.length());

    // Torso frame: +X to the character's left, +Y up the spine,
    // +Z out of the chest. Twist rotates chest/shoulders/head
    // against the hips (X-factor) without moving the pelvis.
    const torsoBasis = (twist: number) => {
      const x = side.clone().applyAxisAngle(spineDir, twist);
      const z = new THREE.Vector3().crossVectors(x, spineDir).normalize();
      const xx = new THREE.Vector3().crossVectors(spineDir, z).normalize();
      return { x: xx, y: spineDir, z };
    };
    const hipsBasis = torsoBasis(0);
    this.torsoGroup.position.copy(p.pelvis);
    this.torsoGroup.quaternion.setFromRotationMatrix(
      new THREE.Matrix4().makeBasis(hipsBasis.x, hipsBasis.y, hipsBasis.z));
    this.torsoGroup.scale.set(1, spineLen / 0.3, 1);
    const chestBasis = torsoBasis(p.torsoTwist);
    const chestFront = chestBasis.z;

    // Head on a short neck above the chest; gaze clamped relative
    // to the twisted torso so it never spins through the body.
    const neckBase = p.chest.clone().addScaledVector(spineDir, 0.055);
    const headCentre = p.chest.clone()
      .addScaledVector(spineDir, 0.315)
      .addScaledVector(chestFront, 0.012);
    const neck = this.seg.get("neck") as THREE.Mesh;
    setSegment(neck, neckBase, headCentre.clone().addScaledVector(spineDir, -0.1), 0.058);
    const lookYaw = Math.atan2(p.headLook.x, p.headLook.z);
    const torsoYaw = Math.atan2(chestFront.x, chestFront.z);
    let relYaw = lookYaw - torsoYaw;
    while (relYaw > Math.PI) relYaw -= Math.PI * 2;
    while (relYaw < -Math.PI) relYaw += Math.PI * 2;
    relYaw = clamp(relYaw, -1.25, 1.25);
    const headPitch = clamp(-p.headLook.y * 0.42, -0.38, 0.42)
      + Math.atan2(spine.clone().setY(0).dot(facingVec), Math.max(0.05, spine.y)) * 0.35;
    this.headGroup.position.copy(headCentre);
    this.headGroup.quaternion.setFromEuler(
      new THREE.Euler(headPitch, torsoYaw + relYaw, clamp(relYaw * -0.06, -0.08, 0.08), "YXZ"));

    // Legs: short and chunky, knees toward facing, soles planted
    // exactly on the pose foot plane (dirt / podium / mound).
    const kneePole = facingVec.clone().add(new THREE.Vector3(0, -0.2, 0));
    const leg = (
      sign: 1 | -1, foot: THREE.Vector3, footYaw: number,
      thigh: string, shin: string, sockName: string,
      kneeName: string, hipName: string, shoe: THREE.Group,
    ) => {
      const hip = p.pelvis.clone()
        .addScaledVector(hipsBasis.x, sign * 0.102)
        .addScaledVector(spineDir, -0.045);
      const ankle = foot.clone().add(new THREE.Vector3(0, 0.085, 0));
      const { mid: knee, end } = solveTwoBone(hip, ankle, 0.295, 0.275, kneePole);
      setSegment(this.seg.get(thigh) as THREE.Mesh, hip, knee, 0.089);
      const sockTop = knee.clone().lerp(end, 0.68);
      setSegment(this.seg.get(shin) as THREE.Mesh, knee, sockTop, 0.067);
      setSegment(this.seg.get(sockName) as THREE.Mesh, sockTop, end, 0.056);
      const hipJoint = this.joint.get(hipName) as THREE.Mesh;
      hipJoint.position.copy(hip);
      hipJoint.scale.setScalar(0.098);
      const kneeJoint = this.joint.get(kneeName) as THREE.Mesh;
      kneeJoint.position.copy(knee);
      kneeJoint.scale.setScalar(0.072);
      shoe.position.copy(foot);
      const toeDown = foot.y > 0.03 ? 0.5 : 0;
      shoe.quaternion.setFromEuler(new THREE.Euler(toeDown, footYaw, 0, "YXZ"));
    };
    leg(1, p.footL, p.footYawL, "thighL", "shinL", "sockL", "kneeL", "hipL", this.shoeL);
    leg(-1, p.footR, p.footYawR, "thighR", "shinR", "sockR", "kneeR", "hipR", this.shoeR);

    // Arms: hands stacked on the handle (lead by the knob, rear on
    // top), wrists offset toward the elbows so the grip is neutral.
    let handL = p.handL.clone();
    let handR = p.handR.clone();
    if (p.grip && p.batDir) {
      const dir = p.batDir.clone().normalize();
      // Palm centres low on the tape: lead hand right above the knob
      // (knob protrudes ~2 cm, not a dangling 6 cm), rear stacked on top.
      const palmLead = p.grip.clone().addScaledVector(dir, 0.075);
      const palmRear = p.grip.clone().addScaledVector(dir, 0.19);
      const wristBack = wristOffsetDir(dir, chestFront.clone().negate()).multiplyScalar(0.072);
      handL = (p.lead === "L" ? palmLead : palmRear).add(wristBack);
      handR = (p.lead === "L" ? palmRear : palmLead).add(wristBack);
    }
    // Lead elbow hangs down, slightly toward the pitcher; rear
    // elbow points down-and-back off the ribs — a real stance.
    const leadPole = new THREE.Vector3(0, -1, 0)
      .addScaledVector(side, 0.38).addScaledVector(facingVec, 0.12);
    const rearPole = new THREE.Vector3(0, -1, 0)
      .addScaledVector(side, -0.48).addScaledVector(facingVec, -0.3);
    let elbowPoleL = p.lead === "L" ? leadPole : rearPole;
    let elbowPoleR = p.lead === "L" ? rearPole : leadPole;
    if (!p.grip) {
      const glovePole = new THREE.Vector3(0, -1, 0).addScaledVector(facingVec, 0.5);
      const throwPole = new THREE.Vector3(0, 0.55, 0)
        .addScaledVector(facingVec, -0.75)
        .addScaledVector(side, p.lead === "L" ? -0.35 : 0.35);
      elbowPoleL = p.lead === "L" ? glovePole : throwPole;
      elbowPoleR = p.lead === "L" ? throwPole : glovePole;
    }
    const arm = (
      sign: 1 | -1, target: THREE.Vector3, pole: THREE.Vector3,
      upper: string, sleeve: string, fore: string,
      shoulderName: string, elbowName: string,
      sideKey: "L" | "R", bandIndex: number,
    ) => {
      const shoulder = p.chest.clone()
        .addScaledVector(chestBasis.x, sign * 0.176)
        .addScaledVector(spineDir, 0.035);
      const { mid: elbow, end: wrist } = solveTwoBone(shoulder, target, 0.245, 0.235, pole);
      // Full two-bone chain, joint to joint: skin upper arm
      // shoulder->elbow, jersey sleeve cap over its top half,
      // forearm elbow->wrist. The old build ran the forearm from
      // mid-upper-arm straight to the wrist, so the elbow sphere
      // floated off the limb as a detached ball.
      setSegment(this.seg.get(upper) as THREE.Mesh, shoulder, elbow, 0.058);
      const sleeveEnd = shoulder.clone().lerp(elbow, 0.8);
      setSegment(this.seg.get(sleeve) as THREE.Mesh, shoulder, sleeveEnd, 0.078);
      setSegment(this.seg.get(fore) as THREE.Mesh, elbow, wrist, 0.046);
      const comp = this.seg.get(sideKey === "L" ? "compSleeveL" : "compSleeveR") as THREE.Mesh;
      setSegment(comp, elbow.clone().lerp(wrist, 0.04), elbow.clone().lerp(wrist, 0.46), 0.052);
      const sh = this.joint.get(shoulderName) as THREE.Mesh;
      sh.position.copy(shoulder);
      sh.scale.setScalar(0.079);
      const el = this.joint.get(elbowName) as THREE.Mesh;
      el.position.copy(elbow);
      el.scale.setScalar(0.04);
      this.wristLocal[sideKey].copy(wrist);
      this.elbowLocal[sideKey].copy(elbow);
      const band = this.wristbandMeshes[bandIndex];
      if (band && band.visible) {
        const b0 = elbow.clone().lerp(wrist, 0.58);
        const b1 = elbow.clone().lerp(wrist, 0.9);
        setSegment(band, b0, b1, 0.056);
      }
      return wrist;
    };
    const wristL = arm(1, handL, elbowPoleL, "upperArmL", "sleeveL", "foreArmL", "shoulderL", "elbowL", "L", 0);
    const wristR = arm(-1, handR, elbowPoleR, "upperArmR", "sleeveR", "foreArmR", "shoulderR", "elbowR", "R", 1);
    if (this.isPitcher) {
      // Hands sit just past the wrist along the forearm line, so
      // forearm -> wrist -> hand reads as one chain in the delivery.
      const handAt = (wrist: THREE.Vector3, sideKey: "L" | "R") =>
        wrist.clone().addScaledVector(
          wrist.clone().sub(this.elbowLocal[sideKey]).normalize(), 0.035);
      this.handMeshL.position.copy(handAt(wristL, "L"));
      this.handMeshR.position.copy(handAt(wristR, "R"));
      const gloveWrist = p.lead === "L" ? wristL : wristR;
      this.mitt.position.copy(gloveWrist).addScaledVector(facingVec, 0.055).add(new THREE.Vector3(0, -0.02, 0));
      this.mitt.quaternion.setFromEuler(
        new THREE.Euler(-0.25, Math.atan2(facingVec.x, facingVec.z), p.lead === "L" ? 0.15 : -0.15, "YXZ"));
    }
    this.group.updateMatrixWorld(true);
  }
}

