// Pose contract for the authored GLB player (playerModel.ts):
// the Look an equipped slugger wears, joint targets poses are
// authored in, and the chibi-space compression applied to them.

import * as THREE from "three";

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
  /** Display names of the equipped designs. They seed the artwork
   *  composition only — names are never printed on the cloth. */
  jerseyDesign: string; pantsDesign: string; batDesign: string;
  /** Player-painted cutout designs (costume editor JSON), if worn. */
  jerseyCustom?: string; pantsCustom?: string;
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

/** Static scenery never moves: freeze local matrices so the frame
 *  loop skips recomputing hundreds of stadium transforms. Sprites
 *  (floodlight glows) stay live — they pulse on hits. */
export function freezeStatic(root: THREE.Object3D) {
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    if (!(o instanceof THREE.Sprite)) o.matrixAutoUpdate = false;
  });
}

