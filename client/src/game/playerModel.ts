// Authored 3D player model (GLB) + bone posing.
//
// Batter and pitcher are the same authored skinned model
// (assets/player.glb — "Baseball Player" by player.dev, CC BY 4.0,
// bat split out and glove modelled in the Blender pipeline,
// art/blender/build_models.py in the repo). The body, kit and face
// are the model file; this module drives its skeleton from the
// game's JointPose targets with two-bone IK (hands stacked on the
// bat handle, elbows travelling through the swing, feet planted),
// applies the equipped Look as kit pattern textures, and attaches
// the shape customization the GLB does not carry (hats, hair,
// glasses, facial hair, expressions, wristbands) from
// accessories.ts. Kit artwork is composed garment print. The GLB's own cap (brim
// modelled at eye level) and hair shell are hidden so the
// accessory versions sit joined and above the brow.

import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { clone as cloneSkinned } from "three/addons/utils/SkeletonUtils.js";
import { wristOffsetDir, type JointPose, type Look } from "./character";
import { buildAccessories, type AccessoryRig } from "./accessories";
import { garmentTexture, headTexture, parseCustomDesign, patternTexture, sleeveTexture } from "./textures";
import { brandById } from "./brands";
import { PLAYER_GLB_B64 } from "../assets/playerGlb";
import { CROWD_FAN_GLB_B64 } from "../assets/crowdFanGlb";

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const UP = new THREE.Vector3(0, 1, 0);

export interface PlayerTemplate {
  body: THREE.Object3D;
  bat: THREE.Mesh | null;
  glove: THREE.Mesh | null;
}

/** GLB bytes ship inside the bundle (assets/*Glb.ts) and parse
 *  from memory. Fetching the .glb asset worked on the share link
 *  but never landed in the Muse web-space iframe — no batter,
 *  pitcher, keeper or crowd, just a floating bat. No network, no
 *  asset URL, no fetch policy: the models are simply there. */
async function loadGlb(b64: string) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new GLTFLoader().parseAsync(bytes.buffer as ArrayBuffer, "");
}

let playerPromise: Promise<PlayerTemplate> | null = null;
export function loadPlayerTemplate(): Promise<PlayerTemplate> {
  if (!playerPromise) {
    playerPromise = loadGlb(PLAYER_GLB_B64).then((gltf) => {
      let bat: THREE.Mesh | null = null;
      let glove: THREE.Mesh | null = null;
      const body = new THREE.Group();
      for (const child of [...gltf.scene.children]) {
        if (child.name === "Bat") bat = child as THREE.Mesh;
        else if (child.name === "Glove") glove = child as THREE.Mesh;
        else body.add(child);
      }
      body.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.castShadow = true;
          o.frustumCulled = false;
        }
      });
      return { body, bat, glove };
    }).catch((err: unknown) => { playerPromise = null; throw err; });
  }
  return playerPromise;
}

export interface FanPart {
  name: string;
  geometry: THREE.BufferGeometry;
  offset: THREE.Vector3;
}

let fanPromise: Promise<FanPart[]> | null = null;
/** Seated crowd fan parts (assets/crowd-fan.glb, modelled in the
 *  Blender pipeline): one geometry per instanced part, arms pivoting
 *  at the shoulder so the crowd shader can raise them. */
export function loadCrowdFan(): Promise<FanPart[]> {
  if (!fanPromise) {
    fanPromise = loadGlb(CROWD_FAN_GLB_B64).then((gltf) => {
      const parts: FanPart[] = [];
      gltf.scene.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          parts.push({
            name: o.name,
            geometry: o.geometry,
            offset: o.position.clone(),
          });
        }
      });
      return parts;
    }).catch((err: unknown) => { fanPromise = null; throw err; });
  }
  return fanPromise;
}

/** Two-bone IK: mid joint (elbow/knee) for root->target. */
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

const ARM_UPPER = 0.314;
const ARM_FORE = 0.271;
const LEG_THIGH = 0.446;
const LEG_SHIN = 0.448;

export class PlayerModel {
  group = new THREE.Group();
  private bones = new Map<string, THREE.Bone>();
  private restDir = new Map<string, THREE.Vector3>();
  private materials = new Map<string, THREE.MeshStandardMaterial>();
  private glove: THREE.Mesh | null = null;
  private accessories: AccessoryRig;
  private wristbands: THREE.Mesh[] = [];
  private wristbandMat = new THREE.MeshStandardMaterial({ roughness: 0.75 });
  private collarMat = new THREE.MeshStandardMaterial({ roughness: 0.8, side: THREE.DoubleSide });
  private beltMat = new THREE.MeshStandardMaterial({ roughness: 0.65 });
  /** "catcher" keeps hands + field glove like a pitcher but wears
   *  the batter-side accessories (backwards cap under the mask). */
  readonly role: "batter" | "pitcher" | "catcher";
  private lookKey = "";
  readonly isPitcher: boolean;

  constructor(
    template: PlayerTemplate, isPitcher: boolean, plain = false,
    role: "batter" | "pitcher" | "catcher" = isPitcher ? "pitcher" : "batter",
  ) {
    this.isPitcher = isPitcher;
    this.role = role;
    const body = cloneSkinned(template.body) as THREE.Object3D;
    this.group.add(body);
    body.traverse((o) => {
      if (o instanceof THREE.Bone) this.bones.set(o.name, o);
      if (o instanceof THREE.Mesh) {
        o.castShadow = true;
        o.frustumCulled = false;
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        const cloned = mats.map((m) => {
          const c = (m as THREE.MeshStandardMaterial).clone();
          if (c.name) this.materials.set(c.name, c);
          return c;
        });
        o.material = Array.isArray(o.material) ? cloned : (cloned[0] as THREE.Material);
      }
    });
    // Rest direction of each bone toward its first child bone — the
    // axis IK aiming rotates from.
    for (const [name, bone] of this.bones) {
      const child = bone.children.find((c) => c instanceof THREE.Bone);
      if (child) this.restDir.set(name, child.position.clone().normalize());
    }
    // Helper-bone deformation layer (shoulder / elbow / forearm
    // twist / finger joints). The shipped GLB has one bone per arm
    // segment and no finger bones, so plain linear-blend skinning
    // collapses the deltoid when the arm rises, pinches the elbow
    // to a crease, twists the whole forearm at the wrist and folds
    // the hand as one slab. Real helper bones are added to every
    // clone's skeleton and a share of the nearby skin weights is
    // moved onto them; pose() then drives each helper at a
    // fraction of its parent joint's rotation, spreading the same
    // motion over several pivots so volume survives the pose.
    // Every PlayerModel gets it: batter, pitcher, keeper and the
    // Duel/Career CPU slugger are all this class.
    this.installHelperBones(body);
    if (isPitcher && template.glove) {
      this.glove = template.glove.clone();
      this.glove.castShadow = true;
      this.glove.frustumCulled = false;
      this.group.add(this.glove);
    }
    // The GLB cap brim sits at eye level detached from its dome and
    // the hair shell fights every hat: hide both, accessories.ts
    // supplies joined, correctly seated replacements.
    for (const name of ["Cap_Navy", "Hair_Brown"]) {
      const m = this.materials.get(name);
      if (m) m.visible = false;
    }
    // plain = fallback construction if the kit split / hand removal
    // ever throws: a visible figure beats an empty plate.
    if (!plain) {
      this.splitKitAtBelt(body);
      this.rewriteGarmentUvs(body);
      // Batter hands collapse into the batting gloves; pitcher and
      // keeper hands are inflated so they read as hands, not sticks.
      this.reshapeHands(body, isPitcher ? 1.32 : 0.06);
    }
    this.reshapeHead(body);
    this.accessories = buildAccessories();
    this.bone("Head").add(this.accessories.root);
    // Name, number and sponsor are printed into the jersey cloth
    // itself (garmentTexture) — no floating cards on the torso.
    // Collar band at the base of the neck: a short conical ring
    // hugging the neck (the old torus poked out front and sides
    // as disconnected arcs where it crossed the jersey — part of
    // the squiggle at the jaw/neck junction).
    const collar = new THREE.Mesh(
      new THREE.CylinderGeometry(0.064, 0.074, 0.034, 36, 1, true), this.collarMat);
    collar.position.set(0, 0.23, 0.004);
    collar.scale.set(1, 1, 0.84);
    collar.castShadow = true;
    collar.frustumCulled = false;
    this.bone("Chest").add(collar);
    // Flat belt band hugging the waist (a torus read as a swim
    // ring): open cylinder + a small front buckle. Jersey cuts at
    // the belt; belt + pants read as one bottom garment.
    const belt = new THREE.Mesh(
      new THREE.CylinderGeometry(0.178, 0.184, 0.058, 36, 1, true),
      this.beltMat);
    belt.position.set(0, 0.145, 0.002);
    belt.scale.set(1, 1, 0.8);
    belt.castShadow = true;
    belt.frustumCulled = false;
    const buckle = new THREE.Mesh(
      new THREE.BoxGeometry(0.072, 0.04, 0.014),
      new THREE.MeshStandardMaterial({ color: "#d4a017", roughness: 0.35, metalness: 0.65 }));
    buckle.position.set(0, 0.145, 0.146);
    buckle.castShadow = true;
    buckle.frustumCulled = false;
    this.bone("Hips").add(belt, buckle);
    // Wristbands are posed onto the forearms each frame.
    for (let i = 0; i < 2; i++) {
      const band = new THREE.Mesh(
        new THREE.TorusGeometry(0.045, 0.017, 10, 22), this.wristbandMat);
      band.castShadow = true;
      band.frustumCulled = false;
      band.visible = false;
      this.wristbands.push(band);
      this.group.add(band);
    }
  }

  /** Add helper bones to the cloned skeleton and redistribute a
   *  share of the arm/hand skin weights onto them.
   *
   *  Per side: one shoulder helper at the shoulder joint (driven
   *  part-way from chest to upper arm, keeping the deltoid round
   *  when the arm lifts), three elbow helpers straddling the
   *  elbow (driven at 1/4, 1/2 and 3/4 of the bend, so the joint
   *  keeps its thickness instead of creasing), two forearm-twist
   *  helpers along the forearm (driven at 1/3 and 2/3 of the
   *  hand's twist about the forearm axis, so pronation spirals
   *  down the forearm instead of collapsing at the wrist), and
   *  three finger-joint helpers along the hand (driven through a
   *  graded curl, so the grip angle is shared across joints
   *  instead of folding the whole hand).
   *
   *  Weights move only where the surface is actually near the
   *  joint (projection along the segment + radial distance), the
   *  total helper share per vertex is capped so the authored
   *  bones always keep a say, and each vertex keeps its four
   *  strongest influences renormalised. At rest every helper sits
   *  at its bind transform, so the rest pose is unchanged. */
  private installHelperBones(body: THREE.Object3D) {
    const meshes: THREE.SkinnedMesh[] = [];
    body.traverse((o) => {
      if (o instanceof THREE.SkinnedMesh) meshes.push(o);
    });
    if (meshes.length === 0) return;
    this.group.updateMatrixWorld(true);

    interface HelperDef { name: string; parent: string; position: THREE.Vector3 }
    const defs: HelperDef[] = [];
    for (const side of ["L", "R"] as const) {
      const upper = this.bone(`UpperArm_${side}`);
      const lower = this.bone(`LowerArm_${side}`);
      const hand = this.bone(`Hand_${side}`);
      const fingerDir = new THREE.Vector3(
        side === "L" ? 0.643 : -0.643, -0.767, 0).normalize();
      defs.push(
        { name: `ShoulderHelper_${side}`, parent: "Chest",
          position: upper.position.clone() },
        { name: `ElbowHelper1_${side}`, parent: `UpperArm_${side}`,
          position: lower.position.clone().multiplyScalar(0.78) },
        { name: `ElbowHelper2_${side}`, parent: `LowerArm_${side}`,
          position: new THREE.Vector3() },
        { name: `ElbowHelper3_${side}`, parent: `LowerArm_${side}`,
          position: hand.position.clone().multiplyScalar(0.22) },
        { name: `ForearmTwist1_${side}`, parent: `LowerArm_${side}`,
          position: hand.position.clone().multiplyScalar(0.42) },
        { name: `ForearmTwist2_${side}`, parent: `LowerArm_${side}`,
          position: hand.position.clone().multiplyScalar(0.72) },
        { name: `FingerHelper1_${side}`, parent: `Hand_${side}`,
          position: fingerDir.clone().multiplyScalar(0.055) },
        { name: `FingerHelper2_${side}`, parent: `Hand_${side}`,
          position: fingerDir.clone().multiplyScalar(0.105) },
        { name: `FingerHelper3_${side}`, parent: `Hand_${side}`,
          position: fingerDir.clone().multiplyScalar(0.155) },
      );
    }
    const helpers: THREE.Bone[] = [];
    for (const def of defs) {
      const bone = new THREE.Bone();
      bone.name = def.name;
      bone.position.copy(def.position);
      this.bone(def.parent).add(bone);
      this.bones.set(def.name, bone);
      helpers.push(bone);
    }
    this.group.updateMatrixWorld(true);
    // Register the helpers in every skeleton the clone uses, with
    // bind inverses from the rest pose (group is identity here).
    // SkeletonUtils.clone gives every primitive its own Skeleton
    // but they all share ONE boneInverses array object. Pushing
    // helper inverses per skeleton bloats that shared array until
    // its length no longer matches any skeleton's bone count, at
    // which point Skeleton.init() resets every inverse to identity
    // and the whole body ribbons. Give each skeleton its own
    // inverse array: the authored inverses plus the helpers'.
    const helperInverses = helpers.map((h) => h.matrixWorld.clone().invert());
    for (const skeleton of new Set(meshes.map((m) => m.skeleton))) {
      const authoredBones = skeleton.bones.filter((b) => !helpers.includes(b));
      const authoredInverses = skeleton.boneInverses.slice(0, authoredBones.length);
      skeleton.bones = [...authoredBones, ...helpers];
      skeleton.boneInverses = [...authoredInverses, ...helperInverses];
      // Skeleton sized its bone-matrix buffer for the GLB's 17
      // bones at construction; appending helpers without resizing
      // leaves helper-weighted vertices reading past the buffer
      // (the stretched-scarecrow pitcher). init() reallocates the
      // buffer for the full bone count and keeps our inverses.
      skeleton.boneTexture?.dispose();
      skeleton.boneTexture = null;
      skeleton.init();
    }
    // Rest joint positions are fixed for the whole reweight;
    // resolving them per vertex (world-matrix walks) made model
    // construction block the main thread.
    const sideRest = (["L", "R"] as const).map((side) => {
      const fingerDir = new THREE.Vector3(
        side === "L" ? 0.643 : -0.643, -0.767, 0).normalize();
      const wrist = this.localPos(this.bone(`Hand_${side}`));
      return {
        side,
        sign: side === "L" ? 1 : -1,
        shoulder: this.localPos(this.bone(`UpperArm_${side}`)),
        elbow: this.localPos(this.bone(`LowerArm_${side}`)),
        wrist,
        fingerDir,
        fingerTip: wrist.clone().addScaledVector(fingerDir, 0.19),
      };
    });
    const smoothBand = (x: number, centre: number, width: number) => {
      const t = clamp(1 - Math.abs(x - centre) / width, 0, 1);
      return t * t * (3 - 2 * t);
    };
    const segment = (pt: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3) => {
      const ab = b.clone().sub(a);
      const t = pt.clone().sub(a).dot(ab) / Math.max(ab.lengthSq(), 1e-8);
      const closest = a.clone().addScaledVector(ab, clamp(t, 0, 1));
      return { t, radial: pt.distanceTo(closest) };
    };

    for (const mesh of meshes) {
      // Geometry is shared with the template until cloned; never
      // reweight the template's copy.
      const geo = mesh.geometry.clone();
      mesh.geometry = geo;
      const pos = geo.getAttribute("position");
      const skinIndex = geo.getAttribute("skinIndex");
      const skinWeight = geo.getAttribute("skinWeight");
      if (!pos || !skinIndex || !skinWeight) continue;
      const indexByName = new Map<string, number>();
      mesh.skeleton.bones.forEach((b, i) => indexByName.set(b.name, i));
      const pt = new THREE.Vector3();
      for (let v = 0; v < pos.count; v++) {
        pt.fromBufferAttribute(pos, v);
        const weights = new Map<number, number>();
        for (let k = 0; k < 4; k++) {
          const w = skinWeight.getComponent(v, k);
          if (w > 0) {
            const idx = skinIndex.getComponent(v, k);
            weights.set(idx, (weights.get(idx) ?? 0) + w);
          }
        }
        let helperTotal = 0;
        const transfer = (sources: string[], helper: string, fraction: number) => {
          if (fraction <= 0.001) return;
          const helperIdx = indexByName.get(helper);
          if (helperIdx === undefined) return;
          let sourceTotal = 0;
          for (const name of sources) {
            const idx = indexByName.get(name);
            if (idx !== undefined) sourceTotal += weights.get(idx) ?? 0;
          }
          if (sourceTotal <= 0.001) return;
          const amount = Math.min(
            sourceTotal * fraction, Math.max(0, 0.82 - helperTotal));
          if (amount <= 0.0005) return;
          for (const name of sources) {
            const idx = indexByName.get(name);
            if (idx === undefined) continue;
            const w = weights.get(idx) ?? 0;
            if (w > 0) weights.set(idx, w - amount * (w / sourceTotal));
          }
          weights.set(helperIdx, (weights.get(helperIdx) ?? 0) + amount);
          helperTotal += amount;
        };

        for (const { side, sign, shoulder, elbow, wrist, fingerTip } of sideRest) {
          const upperSeg = segment(pt, shoulder, elbow);
          const foreSeg = segment(pt, elbow, wrist);
          // Shoulder: sleeve cap / deltoid surface near the joint.
          if (pt.x * sign > 0.03) {
            transfer(["Chest", `UpperArm_${side}`], `ShoulderHelper_${side}`,
              0.58 * smoothBand(upperSeg.t, 0.13, 0.36) *
                clamp(1 - upperSeg.radial / 0.2, 0, 1));
          }
          // Elbow: signed distance along the arm from the joint.
          const elbowDist = foreSeg.t > 0
            ? foreSeg.t * ARM_FORE
            : (upperSeg.t - 1) * ARM_UPPER;
          const elbowRadial = Math.min(upperSeg.radial, foreSeg.radial);
          const elbowFade = clamp(1 - elbowRadial / 0.16, 0, 1);
          transfer([`UpperArm_${side}`, `LowerArm_${side}`],
            `ElbowHelper1_${side}`,
            0.74 * smoothBand(elbowDist, -0.07, 0.085) * elbowFade);
          transfer([`UpperArm_${side}`, `LowerArm_${side}`],
            `ElbowHelper2_${side}`,
            0.78 * smoothBand(elbowDist, 0, 0.085) * elbowFade);
          transfer([`UpperArm_${side}`, `LowerArm_${side}`],
            `ElbowHelper3_${side}`,
            0.74 * smoothBand(elbowDist, 0.06, 0.085) * elbowFade);
          // Forearm twist: graded along the forearm.
          const foreFade = clamp(1 - foreSeg.radial / 0.13, 0, 1);
          transfer([`LowerArm_${side}`], `ForearmTwist1_${side}`,
            0.64 * smoothBand(foreSeg.t, 0.42, 0.26) * foreFade);
          transfer([`LowerArm_${side}`], `ForearmTwist2_${side}`,
            0.7 * smoothBand(foreSeg.t, 0.72, 0.26) * foreFade);
          // Finger joints: graded along the hand's finger axis.
          const fingerSeg = segment(pt, wrist, fingerTip);
          const fingerDist = fingerSeg.t * 0.19;
          const fingerFade = clamp(1 - fingerSeg.radial / 0.1, 0, 1);
          transfer([`Hand_${side}`], `FingerHelper1_${side}`,
            0.68 * smoothBand(fingerDist, 0.055, 0.06) * fingerFade);
          transfer([`Hand_${side}`], `FingerHelper2_${side}`,
            0.72 * smoothBand(fingerDist, 0.105, 0.06) * fingerFade);
          transfer([`Hand_${side}`], `FingerHelper3_${side}`,
            0.72 * smoothBand(fingerDist, 0.155, 0.06) * fingerFade);
        }

        if (helperTotal <= 0) continue;
        const top = [...weights.entries()]
          .filter(([, w]) => w > 0.0005)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 4);
        const total = top.reduce((sum, [, w]) => sum + w, 0) || 1;
        for (let k = 0; k < 4; k++) {
          const entry = top[k];
          skinIndex.setComponent(v, k, entry ? entry[0] : 0);
          skinWeight.setComponent(v, k, entry ? entry[1] / total : 0);
        }
      }
      skinIndex.needsUpdate = true;
      skinWeight.needsUpdate = true;
    }
  }

  /** The GLB paints the jersey primitive down over the pelvis
   *  (briefs under the belt, rest y 0.88–1.09) and the belt band
   *  itself in the sleeve primitive (core triangles at y≈1.05).
   *  Re-bucket those triangles into a Kit_Bottom mesh wearing the
   *  pants design: the jersey cuts AT the belt and belt + pelvis +
   *  pants read as one bottom garment. No underwear look.
   *
   *  GLTFLoader gives one single-material SkinnedMesh per primitive
   *  (never a material array), so the split runs per primitive and
   *  the below-belt triangles move to a sibling skinned mesh bound
   *  to the same skeleton. The previous array-material version
   *  silently never ran — that was the underwear screenshot. */
  private splitKitAtBelt(body: THREE.Object3D) {
    const grey = this.materials.get("Kit_Grey");
    if (!grey) return;
    const bottom = grey.clone();
    bottom.name = "Kit_Bottom";
    this.materials.set("Kit_Bottom", bottom);
    const meshes: THREE.SkinnedMesh[] = [];
    body.traverse((o) => {
      if (o instanceof THREE.SkinnedMesh && !Array.isArray(o.material)) meshes.push(o);
    });
    for (const o of meshes) {
      const name = (o.material as THREE.MeshStandardMaterial).name;
      if (name !== "Kit_White" && name !== "Kit_Navy") continue;
      const pos = o.geometry.getAttribute("position");
      const index = o.geometry.getIndex();
      if (!pos || !index || !o.parent) continue;
      const above: number[] = [];
      const below: number[] = [];
      for (let i = 0; i + 2 < index.count; i += 3) {
        const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2);
        const cy = (pos.getY(a) + pos.getY(b) + pos.getY(c)) / 3;
        const cx = (pos.getX(a) + pos.getX(b) + pos.getX(c)) / 3;
        // Jersey primitive: everything under the belt top (1.09) is
        // pelvis. Sleeve primitive: only the core belt band moves;
        // the sleeves themselves (side triangles) stay sleeves.
        const isBelow = name === "Kit_White"
          ? cy < 1.09
          : cy < 1.1 && Math.abs(cx) < 0.26;
        (isBelow ? below : above).push(a, b, c);
      }
      if (below.length === 0) continue;
      const topGeo = o.geometry.clone();
      topGeo.clearGroups();
      topGeo.setIndex(above);
      o.geometry = topGeo;
      const bottomGeo = o.geometry.clone();
      bottomGeo.clearGroups();
      bottomGeo.setIndex(below);
      const bottomMesh = new THREE.SkinnedMesh(bottomGeo, bottom);
      bottomMesh.castShadow = true;
      bottomMesh.frustumCulled = false;
      bottomMesh.position.copy(o.position);
      bottomMesh.quaternion.copy(o.quaternion);
      bottomMesh.scale.copy(o.scale);
      bottomMesh.bind(o.skeleton, o.bindMatrix);
      o.parent.add(bottomMesh);
    }
  }

  /** Cylindrical garment UVs from rest position, so jersey and
   *  pants wear one composed artwork (front centre u=0.5, back seam
   *  u=0/1) instead of a repeating tile. Non-indexed geometry lets
   *  back-seam triangles wrap instead of smearing across the print. */
  private rewriteGarmentUvs(body: THREE.Object3D) {
    const meshes: THREE.SkinnedMesh[] = [];
    body.traverse((o) => {
      if (o instanceof THREE.SkinnedMesh && !Array.isArray(o.material)) meshes.push(o);
    });
    for (const o of meshes) {
      const name = (o.material as THREE.MeshStandardMaterial).name;
      const isJersey = name === "Kit_White";
      const isPants = name === "Kit_Grey" || name === "Kit_Bottom";
      if (!isJersey && !isPants) continue;
      const geo = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
      const pos = geo.getAttribute("position");
      const uv = geo.getAttribute("uv");
      if (!pos || !uv) continue;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        if (isJersey) {
          uv.setXY(i,
            0.5 + Math.atan2(x, z) / (Math.PI * 2),
            clamp((y - 1.06) / 0.52, 0, 1));
        } else {
          const cx = Math.abs(x) > 0.03 ? Math.sign(x) * 0.105 : 0;
          uv.setXY(i,
            0.5 + Math.atan2(x - cx, z) / (Math.PI * 2),
            clamp((y - 0.42) / 0.7, 0, 1));
        }
      }
      for (let t = 0; t + 2 < pos.count; t += 3) {
        const us = [uv.getX(t), uv.getX(t + 1), uv.getX(t + 2)];
        if (Math.max(...us) - Math.min(...us) > 0.5) {
          for (let k = 0; k < 3; k++) {
            const u = uv.getX(t + k);
            if (u < 0.5) uv.setX(t + k, u + 1);
          }
        }
      }
      uv.needsUpdate = true;
      o.geometry = geo;
    }
  }

  /** Reshape skin hands around the wrist. Batter: collapse into a
   *  nub hidden inside the batting glove cuff (the sculpted gloves
   *  are the hands). Pitcher/keeper: inflate, because the model's
   *  hands are far too thin next to the ball and mitt. */
  private reshapeHands(body: THREE.Object3D, scale: number) {
    body.updateMatrixWorld(true);
    const wristRest = new Map<string, THREE.Vector3>();
    for (const side of ["L", "R"] as const) {
      wristRest.set(`Hand_${side}`,
        this.bone(`Hand_${side}`).getWorldPosition(new THREE.Vector3()));
    }
    body.traverse((o) => {
      if (!(o instanceof THREE.SkinnedMesh)) return;
      const geo = o.geometry.clone();
      o.geometry = geo;
      const pos = geo.getAttribute("position");
      const skinIndex = geo.getAttribute("skinIndex");
      const skinWeight = geo.getAttribute("skinWeight");
      if (!pos || !skinIndex || !skinWeight) return;
      const handBones = new Map<number, THREE.Vector3>();
      o.skeleton.bones.forEach((b, i) => {
        const w = wristRest.get(b.name);
        if (w) handBones.set(i, w);
      });
      const v = new THREE.Vector3();
      for (let i = 0; i < pos.count; i++) {
        let wrist: THREE.Vector3 | undefined;
        let best = 0.45;
        for (let k = 0; k < 4; k++) {
          const w = handBones.get(skinIndex.getComponent(i, k));
          const weight = skinWeight.getComponent(i, k);
          if (w && weight > best) { best = weight; wrist = w; }
        }
        if (!wrist) continue;
        v.fromBufferAttribute(pos, i);
        v.sub(wrist).multiplyScalar(scale).add(wrist);
        pos.setXYZ(i, v.x, v.y, v.z);
      }
      pos.needsUpdate = true;
      geo.computeVertexNormals();
    });
  }

  /** Give the head a jaw. The GLB head is a plain ellipsoid
   *  (half-width 0.086 at the cheekbones, narrowing smoothly to a
   *  point at the chin, rest y 1.609), so there was no jaw angle
   *  at all — just the egg point intersecting the neck cylinder,
   *  which read as a squiggly seam where the two meshes cross.
   *  Widen the lower head into a jaw profile (half-width ~0.074
   *  at the jaw angle, y 1.67, still 0.064 at y 1.63), push the
   *  chin forward and lift the underside, so the head meets the
   *  neck (half-width 0.058) underneath a clean jaw curve instead
   *  of stabbing into it. Smoothstep interpolation between the
   *  profile knots keeps the surface free of ring steps. */
  private reshapeHead(body: THREE.Object3D) {
    const profile = (knots: [number, number][], y: number): number => {
      const first = knots[0] as [number, number];
      const last = knots[knots.length - 1] as [number, number];
      if (y <= first[0]) return first[1];
      if (y >= last[0]) return last[1];
      for (let i = 0; i + 1 < knots.length; i++) {
        const [y0, v0] = knots[i] as [number, number];
        const [y1, v1] = knots[i + 1] as [number, number];
        if (y <= y1) {
          const t = (y - y0) / (y1 - y0);
          return v0 + (v1 - v0) * (t * t * (3 - 2 * t));
        }
      }
      return last[1];
    };
    const widthKnots: [number, number][] = [
      [1.60, 1.95], [1.615, 1.82], [1.63, 1.52], [1.65, 1.30],
      [1.67, 1.14], [1.69, 1.04], [1.71, 1.0],
    ];
    const depthKnots: [number, number][] = [
      [1.60, 1.28], [1.615, 1.24], [1.63, 1.14], [1.65, 1.07],
      [1.67, 1.02], [1.69, 1.0], [1.71, 1.0],
    ];
    const liftKnots: [number, number][] = [
      [1.60, 0.016], [1.63, 0.011], [1.65, 0.006], [1.67, 0.002],
      [1.69, 0.0],
    ];
    body.traverse((o) => {
      if (!(o instanceof THREE.SkinnedMesh) || Array.isArray(o.material)) return;
      if ((o.material as THREE.MeshStandardMaterial).name !== "Face_H") return;
      const geo = o.geometry.clone();
      const pos = geo.getAttribute("position");
      if (!pos) return;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        if (y >= 1.71) continue;
        pos.setXYZ(
          i,
          x * profile(widthKnots, y),
          y + profile(liftKnots, y),
          0.0127 + (z - 0.0127) * profile(depthKnots, y),
        );
      }
      pos.needsUpdate = true;
      geo.computeVertexNormals();
      geo.computeBoundingSphere();
      o.geometry = geo;
    });
  }

  /** Apply the equipped look: garment artwork, accessory
   *  geometry, wristbands. */
  setLook(look: Look) {
    const key = JSON.stringify(look);
    if (key === this.lookKey) return;
    this.lookKey = key;
    const set = (name: string, color: string) => {
      const m = this.materials.get(name);
      if (m && color && color !== "transparent") m.color.set(color);
    };
    // Design, not just colour: the item pattern becomes the fabric.
    const fabric = (
      name: string, pattern: string, base: string, accent: string,
      rx: number, ry: number,
    ) => {
      const m = this.materials.get(name);
      if (!m || base === "transparent") return;
      m.map?.dispose();
      if (pattern) {
        const tex = patternTexture(
          pattern === "solid" ? "trim" : pattern, base, accent);
        tex.repeat.set(rx, ry);
        m.map = tex;
        m.color.set("#ffffff");
      } else {
        m.map = null;
        m.color.set(base);
      }
      m.needsUpdate = true;
    };
    set("Skin_1", look.skin);
    // Face painted in the exact skin tone (headTexture): the
    // shipped peach texture tinted toward the chosen tone left a
    // cream face on a saturated neck.
    const face = this.materials.get("Face_H");
    if (face) {
      face.map = headTexture(look.face, look.skin, look.hairColor);
      face.color.set("#ffffff");
      face.needsUpdate = true;
    }
    // Jersey and pants wear full-cutout artwork on the cylindrical
    // UVs: scene + chest emblem, sponsor print, name/number in the
    // back cloth — or the player's own painted cutout. Sleeves wear
    // their own emblem artwork, not a tile.
    const garment = (name: string, tex: THREE.Texture) => {
      const m = this.materials.get(name);
      if (!m) return;
      m.map?.dispose();
      m.map = tex;
      m.color.set("#ffffff");
      m.needsUpdate = true;
    };
    garment("Kit_White", garmentTexture({
      kind: "jersey", pattern: look.jerseyPattern, base: look.jersey,
      accent: look.jerseyAccent, designName: look.jerseyDesign,
      nameplate: look.nameplate, number: look.jerseyNumber,
      sponsor: this.role === "batter" ? brandById(look.sponsor) ?? null : null,
      custom: this.role === "batter" ? parseCustomDesign(look.jerseyCustom) : null,
    }));
    garment("Kit_Navy", sleeveTexture(
      look.sleevesPattern, look.sleeves, look.sleevesAccent, look.jerseyDesign));
    const pantsPrint = () => garmentTexture({
      kind: "pants", pattern: look.pantsPattern, base: look.pants,
      accent: look.pantsAccent, designName: look.pantsDesign,
      custom: this.role === "batter" ? parseCustomDesign(look.pantsCustom) : null,
    });
    garment("Kit_Grey", pantsPrint());
    // Belt + pelvis are the same garment as the pants (see
    // splitKitAtBelt): one bottom piece, jersey cut at the belt.
    garment("Kit_Bottom", pantsPrint());
    fabric("Cleat_Black", look.cleatsPattern, look.cleats, look.cleatsAccent, 1, 1);
    set("Sock_Navy", look.jerseyAccent);
    this.collarMat.color.set(look.jerseyAccent);
    this.beltMat.color.set(look.jerseyAccent);
    set("Sole_White", look.cleatsAccent);
    this.accessories.apply(look, this.role === "pitcher");
    // Wristbands.
    const bandsOn = !this.isPitcher && look.wristbands !== "transparent";
    for (const band of this.wristbands) band.visible = bandsOn;
    if (bandsOn) {
      this.wristbandMat.map?.dispose();
      if (look.wristbandsPattern) {
        const tex = patternTexture(
          look.wristbandsPattern === "solid" ? "trim" : look.wristbandsPattern,
          look.wristbands, look.wristbandsAccent);
        tex.repeat.set(3, 1);
        this.wristbandMat.map = tex;
        this.wristbandMat.color.set("#ffffff");
      } else {
        this.wristbandMat.map = null;
        this.wristbandMat.color.set(look.wristbands);
      }
      this.wristbandMat.needsUpdate = true;
    }
  }

  private bone(name: string): THREE.Bone {
    return this.bones.get(name) as THREE.Bone;
  }

  private localPos(bone: THREE.Bone): THREE.Vector3 {
    return this.group.worldToLocal(bone.getWorldPosition(new THREE.Vector3()));
  }

  /** Set a bone's orientation in group-local space (parent chain and
   *  group scale/rotation divided out). */
  private setLocalQuat(bone: THREE.Bone, q: THREE.Quaternion) {
    const groupQ = this.group.getWorldQuaternion(new THREE.Quaternion());
    const parentQ = bone.parent
      ? bone.parent.getWorldQuaternion(new THREE.Quaternion())
      : new THREE.Quaternion();
    const parentLocal = groupQ.clone().invert().multiply(parentQ);
    bone.quaternion.copy(parentLocal.invert().multiply(q));
    bone.updateMatrixWorld(true);
  }

  /** Aim a bone so its child joint lands toward `target` (local). */
  private aim(boneName: string, target: THREE.Vector3) {
    const bone = this.bone(boneName);
    const rest = this.restDir.get(boneName);
    if (!rest) return;
    const from = this.localPos(bone);
    const dir = target.clone().sub(from);
    if (dir.lengthSq() < 1e-8) return;
    dir.normalize();
    const q = new THREE.Quaternion().setFromUnitVectors(rest, dir);
    this.setLocalQuat(bone, q);
  }

  private setBasis(boneName: string, x: THREE.Vector3, y: THREE.Vector3, z: THREE.Vector3) {
    const m = new THREE.Matrix4().makeBasis(x, y, z);
    this.setLocalQuat(this.bone(boneName), new THREE.Quaternion().setFromRotationMatrix(m));
  }

  wristWorld(side: "L" | "R"): { wrist: THREE.Vector3; elbow: THREE.Vector3 } {
    this.group.updateMatrixWorld(true);
    return {
      wrist: this.bone(`Hand_${side}`).getWorldPosition(new THREE.Vector3()),
      elbow: this.bone(`LowerArm_${side}`).getWorldPosition(new THREE.Vector3()),
    };
  }

  /** Group-local orientation of a bone (group transform divided out). */
  private localQuat(bone: THREE.Bone): THREE.Quaternion {
    const groupQ = this.group.getWorldQuaternion(new THREE.Quaternion());
    const worldQ = bone.getWorldQuaternion(new THREE.Quaternion());
    return groupQ.invert().multiply(worldQ);
  }

  /** Drive the helper bones at fractions of their parent joints'
   *  rotations — the same authored pose, with the deformation
   *  spread over intermediate pivots so shoulders stay round,
   *  elbows keep thickness, forearm twist spirals instead of
   *  collapsing at the wrist, and the grip curl is shared across
   *  finger joints. Runs for batter, pitcher, keeper and CPU. */
  private applyHelperBones(
    p: JointPose,
    armL: { wrist: THREE.Vector3; elbow: THREE.Vector3 },
    armR: { wrist: THREE.Vector3; elbow: THREE.Vector3 },
  ) {
    this.group.updateMatrixWorld(true);
    const chestQ = this.localQuat(this.bone("Chest"));
    // Grip curl shared across the finger helpers: firm on the bat,
    // softer for the pitcher's ball hand and the keeper's mitt hand.
    const curl = p.grip ? 0.17 : this.role === "catcher" ? 0.1 : 0.08;
    for (const side of ["L", "R"] as const) {
      const arm = side === "L" ? armL : armR;
      const upperQ = this.localQuat(this.bone(`UpperArm_${side}`));
      const lowerQ = this.localQuat(this.bone(`LowerArm_${side}`));
      const handQ = this.localQuat(this.bone(`Hand_${side}`));
      const set = (name: string, q: THREE.Quaternion) => {
        const helper = this.bones.get(name);
        if (helper) this.setLocalQuat(helper, q);
      };
      // Shoulder helper follows the arm part-way from the chest:
      // the deltoid cap keeps its roundness as the arm rises
      // instead of shearing into the torso or balling up.
      set(`ShoulderHelper_${side}`, chestQ.clone().slerp(upperQ, 0.42));
      // Elbow bend split across three pivots.
      set(`ElbowHelper1_${side}`, upperQ.clone().slerp(lowerQ, 0.25));
      set(`ElbowHelper2_${side}`, upperQ.clone().slerp(lowerQ, 0.5));
      set(`ElbowHelper3_${side}`, upperQ.clone().slerp(lowerQ, 0.75));
      // Forearm twist: only the hand's rotation about the forearm
      // axis, graded 1/3 and 2/3 down the forearm. Swing-twist
      // decomposition of hand-vs-forearm in group space.
      const axis = arm.wrist.clone().sub(arm.elbow);
      if (axis.lengthSq() > 1e-8) {
        axis.normalize();
        const rel = handQ.clone().multiply(lowerQ.clone().invert());
        const s = rel.x * axis.x + rel.y * axis.y + rel.z * axis.z;
        const twist = new THREE.Quaternion(
          axis.x * s, axis.y * s, axis.z * s, rel.w);
        if (twist.lengthSq() < 1e-8) twist.identity();
        else {
          twist.normalize();
          if (twist.w < 0) {
            twist.set(-twist.x, -twist.y, -twist.z, -twist.w);
          }
        }
        set(`ForearmTwist1_${side}`,
          new THREE.Quaternion().slerp(twist, 1 / 3).multiply(lowerQ));
        set(`ForearmTwist2_${side}`,
          new THREE.Quaternion().slerp(twist, 2 / 3).multiply(lowerQ));
      }
      // Finger joints: graded curl about the hand's lateral axis,
      // preserving the grip angle across the whole hand.
      const fingerDir = new THREE.Vector3(
        side === "L" ? 0.643 : -0.643, -0.767, 0).normalize();
      const lateral = new THREE.Vector3()
        .crossVectors(fingerDir, new THREE.Vector3(0, 0, 1)).normalize();
      const fractions = [0.35, 0.65, 1];
      for (let i = 0; i < 3; i++) {
        set(`FingerHelper${i + 1}_${side}`,
          handQ.clone().multiply(new THREE.Quaternion()
            .setFromAxisAngle(lateral, curl * (fractions[i] as number))));
      }
    }
  }

  pose(p: JointPose) {
    const facingVec = new THREE.Vector3(Math.cos(p.facing), 0, Math.sin(p.facing));
    const side = new THREE.Vector3(facingVec.z, 0, -facingVec.x); // character's left
    const spine = p.chest.clone().sub(p.pelvis);
    const spineDir = spine.clone().normalize();

    // Reset skeleton, then place hips.
    for (const bone of this.bones.values()) bone.quaternion.identity();
    const hips = this.bone("Hips");
    hips.position.copy(p.pelvis).addScaledVector(spineDir, 0.02);
    this.group.updateMatrixWorld(true);

    const torsoBasis = (twist: number) => {
      const x = side.clone().applyAxisAngle(spineDir, twist);
      const z = new THREE.Vector3().crossVectors(x, spineDir).normalize();
      const xx = new THREE.Vector3().crossVectors(spineDir, z).normalize();
      return { x: xx, y: spineDir.clone(), z };
    };
    const hipsBasis = torsoBasis(0);
    this.setBasis("Hips", hipsBasis.x, hipsBasis.y, hipsBasis.z);
    const chestBasis = torsoBasis(p.torsoTwist);
    const chestQ = new THREE.Quaternion().setFromRotationMatrix(
      new THREE.Matrix4().makeBasis(chestBasis.x, chestBasis.y, chestBasis.z));
    const hipsQ = new THREE.Quaternion().setFromRotationMatrix(
      new THREE.Matrix4().makeBasis(hipsBasis.x, hipsBasis.y, hipsBasis.z));
    this.setLocalQuat(this.bone("Spine"), hipsQ.clone().slerp(chestQ, 0.45));
    this.setLocalQuat(this.bone("Chest"), chestQ);

    // Head: gaze from headLook, yaw clamped against the chest, pitch
    // clamped so he never stares at the dirt in stance — eyes up on
    // the pitcher, then tracking the ball.
    const look = p.headLook.clone();
    if (look.lengthSq() < 1e-6) look.copy(chestBasis.z);
    look.normalize();
    const lookYaw = Math.atan2(look.x, look.z);
    const torsoYaw = Math.atan2(chestBasis.z.x, chestBasis.z.z);
    let relYaw = lookYaw - torsoYaw;
    while (relYaw > Math.PI) relYaw -= Math.PI * 2;
    while (relYaw < -Math.PI) relYaw += Math.PI * 2;
    relYaw = clamp(relYaw, -1.15, 1.15);
    const pitch = clamp(Math.asin(clamp(look.y, -1, 1)), -0.16, 0.7);
    const headYaw = torsoYaw + relYaw;
    const headFwd = new THREE.Vector3(
      Math.sin(headYaw) * Math.cos(pitch), Math.sin(pitch),
      Math.cos(headYaw) * Math.cos(pitch)).normalize();
    const headX = new THREE.Vector3().crossVectors(UP, headFwd).normalize();
    const headY = new THREE.Vector3().crossVectors(headFwd, headX).normalize();
    const headQ = new THREE.Quaternion().setFromRotationMatrix(
      new THREE.Matrix4().makeBasis(headX, headY, headFwd));
    this.setLocalQuat(this.bone("Neck"), chestQ.clone().slerp(headQ, 0.35));
    this.setLocalQuat(this.bone("Head"), headQ);
    this.group.updateMatrixWorld(true);

    // Legs: knees toward facing (or the authored knee hint — the
    // pitcher's lifted/bent back leg), soles on the foot plane.
    const kneePole = facingVec.clone().add(new THREE.Vector3(0, -0.15, 0));
    const leg = (s: "L" | "R", foot: THREE.Vector3, footYaw: number, hint?: THREE.Vector3) => {
      const hip = this.localPos(this.bone(`UpperLeg_${s}`));
      const ankle = foot.clone().add(new THREE.Vector3(0, 0.10, 0));
      const pole = hint ? hint.clone().sub(hip) : kneePole;
      const { mid: knee, end } = solveTwoBone(hip, ankle, LEG_THIGH, LEG_SHIN, pole);
      this.aim(`UpperLeg_${s}`, knee);
      this.aim(`LowerLeg_${s}`, end);
      const toeDown = foot.y > 0.03 ? -0.45 : 0;
      const fwd = new THREE.Vector3(Math.sin(footYaw), toeDown, Math.cos(footYaw)).normalize();
      const x = new THREE.Vector3().crossVectors(UP, fwd).normalize();
      const y = new THREE.Vector3().crossVectors(fwd, x).normalize();
      this.setBasis(`Foot_${s}`, x, y, fwd);
    };
    leg("L", p.footL, p.footYawL, p.kneeL);
    leg("R", p.footR, p.footYawR, p.kneeR);

    // Arms: hands stacked on the handle for the batter (lead by the
    // knob, rear on top), free targets for the pitcher.
    let handL = p.handL.clone();
    let handR = p.handR.clone();
    if (p.grip && p.batDir) {
      const dir = p.batDir.clone().normalize();
      const palmLead = p.grip.clone().addScaledVector(dir, 0.075);
      const palmRear = p.grip.clone().addScaledVector(dir, 0.19);
      const wristBack = wristOffsetDir(dir, chestBasis.z.clone().negate())
        .multiplyScalar(0.072);
      handL = (p.lead === "L" ? palmLead : palmRear).add(wristBack);
      handR = (p.lead === "L" ? palmRear : palmLead).add(wristBack);
    }
    // Elbow poles travel with the swing. A fixed pole froze the
    // elbow angle read (rigid arms, elbows buried in the ribs):
    // stance tucks both elbows down, the slot drops the rear elbow
    // to the hip, contact drives it forward as the lead arm extends
    // out front, and the wrap lifts the rear elbow up and around.
    // Progress is read off where the grip sits across the body.
    const leadSide = side.clone().multiplyScalar(p.lead === "L" ? 1 : -1);
    let poleL: THREE.Vector3;
    let poleR: THREE.Vector3;
    if (p.grip) {
      const gripRel = p.grip.clone().sub(p.chest);
      const across = gripRel.dot(leadSide); // - rear side, + lead side
      const prog = clamp((across + 0.28) / 0.62, 0, 1);
      const seg = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3) =>
        prog < 0.55
          ? a.clone().lerp(b, prog / 0.55)
          : b.clone().lerp(c, (prog - 0.55) / 0.45);
      const leadPole = seg(
        new THREE.Vector3(0, -1, 0).addScaledVector(leadSide, 0.34).addScaledVector(facingVec, 0.02),
        new THREE.Vector3(0, -0.5, 0).addScaledVector(leadSide, 0.3).addScaledVector(facingVec, 0.8),
        new THREE.Vector3(0, -0.75, 0).addScaledVector(leadSide, 0.18).addScaledVector(facingVec, -0.35),
      );
      const rearPole = seg(
        new THREE.Vector3(0, -1, 0).addScaledVector(leadSide, -0.42).addScaledVector(facingVec, -0.38),
        new THREE.Vector3(0, -0.9, 0).addScaledVector(leadSide, -0.12).addScaledVector(facingVec, 0.55),
        new THREE.Vector3(0, 0.4, 0).addScaledVector(leadSide, 0.6).addScaledVector(facingVec, -0.25),
      );
      poleL = p.lead === "L" ? leadPole : rearPole;
      poleR = p.lead === "L" ? rearPole : leadPole;
    } else {
      const glovePole = new THREE.Vector3(0, -1, 0).addScaledVector(facingVec, 0.5);
      const throwPole = new THREE.Vector3(0, 0.55, 0)
        .addScaledVector(facingVec, -0.75)
        .addScaledVector(side, p.lead === "L" ? -0.35 : 0.35);
      poleL = p.lead === "L" ? glovePole : throwPole;
      poleR = p.lead === "L" ? throwPole : glovePole;
    }
    // Torso clearance: elbows and forearm midpoints stay outside a
    // cylinder around the spine, so arms never clip through the
    // body at any swing phase. The elbow is pushed radially out
    // and re-normalised to upper-arm length, twice.
    const spineA = p.pelvis.clone().add(new THREE.Vector3(0, -0.04, 0));
    const spineB = p.chest.clone().add(new THREE.Vector3(0, 0.22, 0));
    const clearOfTorso = (pt: THREE.Vector3, radius: number): THREE.Vector3 => {
      const ab = spineB.clone().sub(spineA);
      const t = clamp(pt.clone().sub(spineA).dot(ab) / ab.lengthSq(), 0, 1);
      const axisPt = spineA.clone().addScaledVector(ab, t);
      const radial = pt.clone().sub(axisPt);
      radial.y = 0;
      const d = radial.length();
      if (d >= radius || pt.y < spineA.y - 0.06 || pt.y > spineB.y + 0.1) return pt;
      if (d < 1e-4) radial.copy(leadSide);
      return pt.clone().addScaledVector(radial.normalize(), radius - d);
    };
    const arm = (s: "L" | "R", target: THREE.Vector3, pole: THREE.Vector3, hint?: THREE.Vector3) => {
      const shoulder = this.localPos(this.bone(`UpperArm_${s}`));
      // Authored elbow hint (pitcher) wins over the generic pole:
      // the elbow travels where a throwing elbow travels.
      const usePole = hint ? hint.clone().sub(shoulder) : pole;
      let { mid: elbow, end: wrist } =
        solveTwoBone(shoulder, target, ARM_UPPER, ARM_FORE, usePole);
      for (let i = 0; i < 2; i++) {
        elbow = clearOfTorso(elbow, 0.215);
        const midFore = elbow.clone().add(wrist).multiplyScalar(0.5);
        const cleared = clearOfTorso(midFore, 0.2);
        elbow.add(cleared.sub(midFore).multiplyScalar(1.6));
        // Keep the elbow exactly one upper-arm from the shoulder.
        elbow = shoulder.clone().add(
          elbow.sub(shoulder).normalize().multiplyScalar(ARM_UPPER));
      }
      this.aim(`UpperArm_${s}`, elbow);
      this.aim(`LowerArm_${s}`, wrist);
      return { wrist, elbow };
    };
    const armL = arm("L", handL, poleL, p.elbowL);
    const armR = arm("R", handR, poleR, p.elbowR);
    const wristL = armL.wrist;
    const wristR = armR.wrist;

    // Hands. The GLB hand geometry extends along the forearm line
    // continued: in bone-local space the finger direction is the
    // diagonal (±0.643, -0.767, 0), NOT +Y. Aiming +Y along the
    // bat left the skin hand poking out beside the batting glove
    // (the floating-hand screenshots). Map the real finger axis
    // onto the bat for the batter, onto the forearm for the
    // pitcher, palm normal rolled toward the body / the target.
    const orientHand = (
      s: "L" | "R", fingerDir: THREE.Vector3, palmToward: THREE.Vector3,
    ) => {
      const rest = new THREE.Vector3(s === "L" ? 0.643 : -0.643, -0.767, 0).normalize();
      const dir = fingerDir.clone().normalize();
      const q = new THREE.Quaternion().setFromUnitVectors(rest, dir);
      const normal = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
      const want = palmToward.clone()
        .addScaledVector(dir, -palmToward.dot(dir));
      if (want.lengthSq() > 1e-6 && normal.lengthSq() > 1e-6) {
        want.normalize();
        const angle = Math.atan2(
          new THREE.Vector3().crossVectors(normal, want).dot(dir),
          normal.dot(want));
        q.premultiply(new THREE.Quaternion().setFromAxisAngle(dir, angle));
      }
      this.setLocalQuat(this.bone(`Hand_${s}`), q);
    };
    if (p.grip && p.batDir) {
      const dir = p.batDir.clone().normalize();
      const palm = chestBasis.z.clone().negate();
      orientHand("L", dir, palm);
      orientHand("R", dir, palm);
    } else {
      orientHand("L", wristL.clone().sub(armL.elbow), facingVec);
      orientHand("R", wristR.clone().sub(armR.elbow), facingVec);
    }
    this.applyHelperBones(p, armL, armR);
    // Wristbands sit on the forearms, axis along the forearm.
    const bands = [armL, armR];
    for (let i = 0; i < 2; i++) {
      const band = this.wristbands[i];
      const a = bands[i];
      if (!band || !a || !band.visible) continue;
      const foreDir = a.wrist.clone().sub(a.elbow).normalize();
      band.position.copy(a.wrist).addScaledVector(foreDir, -0.05);
      band.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), foreDir);
    }
    if (this.glove) {
      const gloveWrist = p.lead === "L" ? wristL : wristR;
      this.glove.position.copy(gloveWrist)
        .addScaledVector(facingVec, 0.07).add(new THREE.Vector3(0, -0.03, 0));
      const gy = UP.clone().addScaledVector(facingVec, 0.35).normalize();
      const gx = new THREE.Vector3().crossVectors(gy, facingVec).normalize();
      const gz = new THREE.Vector3().crossVectors(gx, gy).normalize();
      this.glove.quaternion.setFromRotationMatrix(
        new THREE.Matrix4().makeBasis(gx, gy, gz));
    }
    this.group.updateMatrixWorld(true);
  }
}
