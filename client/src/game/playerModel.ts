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
// glasses, facial hair, expressions, wristbands, sponsor patch,
// back number) from accessories.ts. The GLB's own cap (brim
// modelled at eye level) and hair shell are hidden so the
// accessory versions sit joined and above the brow.

import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { clone as cloneSkinned } from "three/addons/utils/SkeletonUtils.js";
import { wristOffsetDir, type JointPose, type Look } from "./character";
import { buildAccessories, type AccessoryRig } from "./accessories";
import { patternTexture } from "./textures";
import { brandById, drawBrandMark } from "./brands";
import playerGlbUrl from "../assets/player.glb";
import crowdFanGlbUrl from "../assets/crowd-fan.glb";

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const UP = new THREE.Vector3(0, 1, 0);

export interface PlayerTemplate {
  body: THREE.Object3D;
  bat: THREE.Mesh | null;
  glove: THREE.Mesh | null;
}

/** GLB fetch with retries. A single failed/slow fetch used to leave
 *  the menu with a floating bat + gloves and no batter, pitcher or
 *  crowd (the rejected promise was cached forever and the error
 *  swallowed). Retries back off and cache-bust; a final failure
 *  clears the cache so a later call can try again. */
async function loadGlb(url: string) {
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      const src = attempt === 0 ? url : `${url}${url.includes("?") ? "&" : "?"}retry=${attempt}`;
      return await new GLTFLoader().loadAsync(src);
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, Math.min(4000, 350 * 2 ** attempt)));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("Model failed to load");
}

let playerPromise: Promise<PlayerTemplate> | null = null;
export function loadPlayerTemplate(): Promise<PlayerTemplate> {
  if (!playerPromise) {
    playerPromise = loadGlb(playerGlbUrl).then((gltf) => {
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
    fanPromise = loadGlb(crowdFanGlbUrl).then((gltf) => {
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

/** Plane bent around a cylinder of radius r (edges curl back toward
 *  the body) so chest/back prints hug the torso instead of floating
 *  as flat cards. */
function curvedPlane(w: number, h: number, r: number): THREE.PlaneGeometry {
  const geo = new THREE.PlaneGeometry(w, h, 20, 6);
  const pos = geo.getAttribute("position");
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    pos.setZ(i, -(x * x) / (2 * r));
  }
  geo.computeVertexNormals();
  return geo;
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
  private patchMat = new THREE.MeshStandardMaterial({ roughness: 0.55, transparent: true });
  private backMat = new THREE.MeshStandardMaterial({ roughness: 0.8, transparent: true });
  private patch: THREE.Mesh;
  private backPrint: THREE.Mesh;
  private collarMat = new THREE.MeshStandardMaterial({ roughness: 0.8 });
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
      if (!isPitcher) this.removeBareHands(body);
    }
    this.accessories = buildAccessories();
    this.bone("Head").add(this.accessories.root);
    // Sponsor chest patch + name/number back print ride the chest,
    // curved to the torso ellipse and seated flush on the fabric —
    // printed on the jersey, never a floating card.
    this.patch = new THREE.Mesh(curvedPlane(0.115, 0.08, 0.2), this.patchMat);
    this.patch.position.set(0.088, 0.055, 0.144);
    this.patch.rotation.set(-0.08, 0.38, 0);
    this.patch.frustumCulled = false;
    this.backPrint = new THREE.Mesh(curvedPlane(0.27, 0.23, 0.2), this.backMat);
    this.backPrint.position.set(0, 0.045, -0.143);
    this.backPrint.rotation.y = Math.PI;
    this.backPrint.rotation.x = 0.05;
    this.backPrint.frustumCulled = false;
    for (const m of [this.patchMat, this.backMat]) {
      m.polygonOffset = true;
      m.polygonOffsetFactor = -2;
      m.depthWrite = false;
    }
    this.bone("Chest").add(this.patch, this.backPrint);
    // Jersey collar ring at the base of the neck: separates neck
    // from chest so the head never melts into the torso.
    const collar = new THREE.Mesh(
      new THREE.TorusGeometry(0.072, 0.02, 10, 28), this.collarMat);
    collar.position.set(0, 0.235, 0.005);
    collar.rotation.x = Math.PI / 2 - 0.18;
    collar.scale.set(1, 1.12, 1);
    collar.castShadow = true;
    collar.frustumCulled = false;
    this.bone("Chest").add(collar);
    // Belt ring at the waist in the accent colour: jersey cuts at
    // the belt, belt + pants read as one bottom garment — the
    // finishing piece of a real baseball uniform.
    const belt = new THREE.Mesh(
      new THREE.TorusGeometry(0.185, 0.03, 10, 32), this.beltMat);
    belt.position.set(0, 0.145, 0.005);
    belt.rotation.x = Math.PI / 2;
    belt.scale.set(1, 0.82, 1);
    belt.castShadow = true;
    belt.frustumCulled = false;
    this.bone("Hips").add(belt);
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

  /** Remove the batter's bare skin hands entirely: the sculpted
   *  batting gloves (renderer, anchored to the bat handle) are the
   *  hands now, animated by the same grip spline + wrist bridges.
   *  Skin_1 is one skinned primitive (neck/arms/hands), so hand
   *  vertices (weighted to Hand_L/R) collapse into the wrist nub,
   *  hidden inside the glove cuff. Pitcher keeps his hands: the
   *  throwing hand holds the ball, the other wears the field glove. */
  private removeBareHands(body: THREE.Object3D) {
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
        // Collapse to a nub at the wrist, inside the glove cuff.
        v.sub(wrist).multiplyScalar(0.06).add(wrist);
        pos.setXYZ(i, v.x, v.y, v.z);
      }
      pos.needsUpdate = true;
      geo.computeVertexNormals();
    });
  }

  /** Apply the equipped look: kit pattern textures, accessory
   *  geometry, sponsor patch, back print, wristbands. */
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
    // Painted face tinted toward the chosen skin tone.
    const face = this.materials.get("Face_H");
    if (face) {
      face.color.set("#ffffff").lerp(new THREE.Color(look.skin), 0.45);
    }
    // The GLB's kit UVs run ~16–20 units per metre (u 0–20 around
    // the torso, v 0–14 up it), so a repeat of 3 tiled the artwork
    // ~60×28 — every design collapsed into dense stripes ("meh").
    // These repeats put one artwork tile across ~0.45 m of garment:
    // the emblem reads big on the chest, one tile around a leg.
    fabric("Kit_White", look.jerseyPattern, look.jersey, look.jerseyAccent, 0.14, 0.11);
    fabric("Kit_Navy", look.sleevesPattern, look.sleeves, look.sleevesAccent, 0.2, 0.16);
    fabric("Kit_Grey", look.pantsPattern, look.pants, look.pantsAccent, 0.16, 0.11);
    // Belt + pelvis are the same garment as the pants (see
    // splitKitAtBelt): one bottom piece, jersey cut at the belt.
    fabric("Kit_Bottom", look.pantsPattern, look.pants, look.pantsAccent, 0.16, 0.11);
    fabric("Cleat_Black", look.cleatsPattern, look.cleats, look.cleatsAccent, 0.55, 0.45);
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
    // Sponsor chest patch.
    const brand = this.role === "batter" ? brandById(look.sponsor) : undefined;
    this.patch.visible = !!brand;
    if (brand) {
      const canvas = document.createElement("canvas");
      canvas.width = 256; canvas.height = 176;
      const c = canvas.getContext("2d");
      if (c) {
        c.fillStyle = brand.bg;
        c.beginPath(); c.roundRect(6, 6, 244, 164, 26); c.fill();
        c.strokeStyle = brand.accent; c.lineWidth = 8;
        c.beginPath(); c.roundRect(14, 14, 228, 148, 20); c.stroke();
        drawBrandMark(c, brand, 128, 66, 52);
        c.fillStyle = brand.fg;
        c.font = "900 34px system-ui, sans-serif";
        c.textAlign = "center";
        c.fillText(brand.name.toUpperCase(), 128, 148);
        this.patchMat.map?.dispose();
        this.patchMat.map = new THREE.CanvasTexture(canvas);
        this.patchMat.needsUpdate = true;
      }
    }
    // Name + number on the back.
    {
      const canvas = document.createElement("canvas");
      canvas.width = 384; canvas.height = 328;
      const c = canvas.getContext("2d");
      if (c) {
        c.clearRect(0, 0, 384, 328);
        c.textAlign = "center";
        c.lineJoin = "round";
        if (look.nameplate) {
          c.font = "900 44px system-ui, sans-serif";
          c.strokeStyle = "#ffffff"; c.lineWidth = 10;
          c.strokeText(look.nameplate.toUpperCase(), 192, 58);
          c.fillStyle = look.jerseyAccent;
          c.fillText(look.nameplate.toUpperCase(), 192, 58);
        }
        c.font = "900 210px system-ui, sans-serif";
        c.strokeStyle = "#ffffff"; c.lineWidth = 22;
        c.strokeText(look.jerseyNumber, 192, 292);
        c.fillStyle = look.jerseyAccent;
        c.fillText(look.jerseyNumber, 192, 292);
        this.backMat.map?.dispose();
        const tex = new THREE.CanvasTexture(canvas);
        tex.anisotropy = 4;
        this.backMat.map = tex;
        this.backMat.needsUpdate = true;
      }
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
