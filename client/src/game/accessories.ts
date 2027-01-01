// Slugger accessories for the authored GLB player.
//
// The GLB ships one cap (brim modelled at eye level), one hairstyle
// and a painted face, so every customization item that is a SHAPE —
// hats, hair, glasses, eye patches, facial hair, expressions — is a
// parametric accessory group attached to the Head bone, sized from
// the model's own head measurements (half-width 0.086 m, crown
// +0.201 m above the head bone, jaw half-width 0.074 at y +0.018
// and chin -0.028 after playerModel.reshapeHead, eyes y +0.078 with
// the face surface at z +0.11..0.13, nose tip z +0.135, forehead
// front z +0.133, face toward +Z). Exactly one hat, one hairstyle,
// one glasses, one patch and one facial-hair group is visible at a
// time, driven by the equipped Look in PlayerModel.setLook; the
// expression itself is painted into the head texture. Dome and
// brim are one joined piece: the brim root is buried inside the
// dome shell and the shade line sits above the brow line.

import * as THREE from "three";
import { patternTexture } from "./textures";
import { brandById, drawBrandMark } from "./brands";
import type { Look } from "./character";

export interface AccessoryRig {
  root: THREE.Group;
  apply(look: Look, isPitcher: boolean): void;
}

const std = (color: string, roughness = 0.7) =>
  new THREE.MeshStandardMaterial({ color, roughness, side: THREE.DoubleSide });

function mesh(
  geo: THREE.BufferGeometry, mat: THREE.Material,
  x = 0, y = 0, z = 0,
): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.castShadow = true;
  m.frustumCulled = false;
  return m;
}

/** Dome shell: sphere cap whose rim sits at `rimY`. */
function dome(r: number, centreY: number, cover: number, mat: THREE.Material): THREE.Mesh {
  const m = mesh(
    new THREE.SphereGeometry(r, 28, 18, 0, Math.PI * 2, 0, Math.PI * cover),
    mat, 0, centreY, 0.016,
  );
  // Skull-matching ellipsoid: the head is narrow (half-width
  // 0.086) but deep, with the forehead bulging to z +0.133. The
  // old near-sphere shell (scale 1.04/0.99/1.14, centred z -0.002)
  // was a balloon at the sides and crown yet still touched the
  // forehead, and its rim sat a full gap above the ear flaps.
  m.scale.set(0.92, 1, 1.23);
  return m;
}

/** Rim band joining dome to brim/ear flaps: one continuous piece,
 *  never a floating shade strip across the forehead. */
function rimBand(r: number, y: number, mat: THREE.Material): THREE.Mesh {
  const m = mesh(new THREE.TorusGeometry(r, 0.011, 10, 36), mat, 0, y, 0.016);
  m.rotation.x = Math.PI / 2;
  m.scale.set(0.92, 1.23, 1);
  return m;
}

/** Elliptical band around the skull (visor, beanie cuff,
 *  headband): a round cylinder centred on the head bone buries
 *  its front inside the forehead (z +0.133) and only shows at
 *  the sides. This ellipse clears the brow all round. */
function skullBand(r: number, h: number, y: number, mat: THREE.Material): THREE.Mesh {
  const m = mesh(new THREE.CylinderGeometry(r, r * 1.03, h, 28, 1, true), mat, 0, y, 0.014);
  m.scale.set(1, 1, 1.3);
  return m;
}

/** Curved shade joined to the dome: flattened ellipsoid, root
 *  buried in the shell, tip tilted down in front of the brow. */
function brim(
  mat: THREE.Material, w = 0.082, len = 0.065, y = 0.122,
  dir: 1 | -1 = 1, centreZ = 0.12,
): THREE.Mesh {
  // Root buried in the dome, tip a real shade's length past the
  // forehead (the old brim poked 13 mm out and read as a white
  // sliver stuck to his face).
  const m = mesh(new THREE.SphereGeometry(1, 24, 12), mat, 0, y, dir * centreZ);
  m.scale.set(w, 0.016, len);
  // Tip tilted up, never down over the eyes.
  m.rotation.x = dir * -0.06;
  return m;
}

function starGeo(r: number, depth = 0.008): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  for (let k = 0; k < 10; k++) {
    const rad = k % 2 === 0 ? r : r * 0.46;
    const a = (k / 10) * Math.PI * 2 - Math.PI / 2;
    const x = Math.cos(a) * rad;
    const y = Math.sin(a) * rad;
    if (k === 0) shape.moveTo(x, y); else shape.lineTo(x, y);
  }
  shape.closePath();
  return new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false });
}

function heartGeo(r: number): THREE.ExtrudeGeometry {
  const s = new THREE.Shape();
  s.moveTo(0, -r * 0.9);
  s.bezierCurveTo(-r * 1.25, -r * 0.1, -r * 0.72, r * 0.95, 0, r * 0.38);
  s.bezierCurveTo(r * 0.72, r * 0.95, r * 1.25, -r * 0.1, 0, -r * 0.9);
  return new THREE.ExtrudeGeometry(s, { depth: 0.008, bevelEnabled: false });
}

export function buildAccessories(): AccessoryRig {
  const root = new THREE.Group();
  const hatMat = std("#1d4ed8", 0.42);
  const hatAccent = std("#f8fafc", 0.6);
  // Two-tone shade: brims ride the accent colour so even a solid
  // cap/helmet is a designed piece, dome and brim joined.
  const brimMat = std("#f8fafc", 0.5);
  const hairMat = std("#1c1c22", 0.88);
  const darkMat = std("#111827", 0.35);
  const glassesMat = std("#111827", 0.22);
  glassesMat.metalness = 0.25;
  const patchMat = std("#111827", 0.55);
  const patchAccent = std("#f8fafc", 0.55);
  const pinkMat = std("#f472b6", 0.6);
  const goldMat = std("#f59e0b", 0.35);
  goldMat.metalness = 0.45;

  const groups = new Map<string, THREE.Group>();
  const hairTops: THREE.Group[] = [];
  const mk = (id: string, build: (g: THREE.Group) => void): THREE.Group => {
    const g = new THREE.Group();
    build(g);
    g.visible = false;
    root.add(g);
    groups.set(id, g);
    return g;
  };

  /* ---------------- hats ---------------- */
  const capBase = (g: THREE.Group, withBrim = true) => {
    // Rim at ~0.118, brim above the brow (0.098): eyes (0.082)
    // stay clear even with the head tilted down in the stance.
    g.add(dome(0.105, 0.125, 0.52, hatMat));
    g.add(rimBand(0.103, 0.118, hatMat));
    if (withBrim) g.add(brim(brimMat));
    const btn = mesh(new THREE.SphereGeometry(0.015, 12, 8), hatAccent, 0, 0.229, 0.016);
    btn.scale.y = 0.55;
    g.add(btn);
    // Panel seams: two thin arcs over the crown.
    for (const rot of [0.5, -0.5]) {
      const seam = mesh(new THREE.TorusGeometry(0.1055, 0.0022, 6, 28, Math.PI * 0.92), hatAccent, 0, 0.125, 0.016);
      seam.rotation.set(0, rot, Math.PI * 0.04);
      seam.scale.set(0.92, 1, 1.23);
      g.add(seam);
    }
  };
  const helmetBase = (g: THREE.Group) => {
    // Rim at ~0.103, just above the brow; ear flaps overlap the
    // rim band so shell, flap and jaw are one joined piece (the
    // old flap floated a gap below the rim like a headphone).
    g.add(dome(0.11, 0.12, 0.55, hatMat));
    g.add(rimBand(0.107, 0.104, hatMat));
    g.add(brim(brimMat, 0.078, 0.062, 0.112, 1, 0.124));
    // Flush centre ridge, sunk into the shell.
    const ridge = mesh(new THREE.CapsuleGeometry(0.007, 0.1, 4, 10), hatAccent, 0, 0.227, 0.01);
    ridge.rotation.x = Math.PI / 2 - 0.08;
    ridge.scale.y = 0.55;
    g.add(ridge);
    for (const side of [-1, 1]) {
      const ear = mesh(new THREE.SphereGeometry(0.044, 18, 14), hatMat, side * 0.095, 0.06, 0.01);
      ear.scale.set(0.4, 1.08, 1.02);
      g.add(ear);
      const hole = mesh(new THREE.CircleGeometry(0.009, 16), darkMat, side * 0.1128, 0.062, 0.01);
      hole.rotation.y = side * Math.PI / 2;
      g.add(hole);
    }
  };
  mk("hat-cap", capBase);
  mk("hat-helmet", helmetBase);
  mk("hat-earflap", (g) => {
    helmetBase(g);
    const guard = mesh(new THREE.BoxGeometry(0.016, 0.085, 0.1), hatAccent, -0.098, 0.02, 0.03);
    guard.rotation.z = 0.08;
    g.add(guard);
  });
  mk("hat-mascot", (g) => {
    helmetBase(g);
    for (const side of [-1, 1]) {
      const ear = mesh(new THREE.SphereGeometry(0.042, 16, 12), hatAccent, side * 0.07, 0.208, 0.002);
      ear.scale.set(1, 1.15, 0.55);
      const inner = mesh(new THREE.SphereGeometry(0.024, 12, 9), pinkMat, side * 0.07, 0.205, 0.024);
      inner.scale.set(1, 1.15, 0.4);
      g.add(ear, inner);
    }
    const tuft = mesh(new THREE.CapsuleGeometry(0.016, 0.05, 4, 8), hatAccent, 0, 0.23, 0.004);
    tuft.rotation.z = 0.25;
    g.add(tuft);
  });
  mk("hat-backwards", (g) => {
    g.add(dome(0.105, 0.125, 0.52, hatMat));
    g.add(rimBand(0.103, 0.118, hatMat));
    g.add(brim(brimMat, 0.082, 0.062, 0.122, -1, 0.104));
    const strap = mesh(new THREE.BoxGeometry(0.1, 0.026, 0.014), hatAccent, 0, 0.132, 0.132);
    strap.rotation.x = -0.3;
    g.add(strap);
  });
  mk("hat-visor", (g) => {
    g.add(skullBand(0.097, 0.044, 0.142, hatMat), brim(brimMat, 0.084, 0.066, 0.128, 1, 0.122));
  });
  mk("hat-trucker", (g) => {
    // Solid front panels, mesh back (accent, semi-transparent).
    const front = mesh(
      new THREE.SphereGeometry(0.106, 26, 16, -Math.PI * 0.42, Math.PI * 0.84, 0, Math.PI * 0.52),
      hatMat, 0, 0.125, 0.016,
    );
    front.scale.set(0.92, 1, 1.23);
    front.rotation.y = Math.PI / 2;
    const back = dome(0.104, 0.125, 0.52, hatAccent.clone());
    (back.material as THREE.MeshStandardMaterial).transparent = true;
    (back.material as THREE.MeshStandardMaterial).opacity = 0.55;
    g.add(back, front, brim(brimMat));
  });
  mk("hat-beanie", (g) => {
    // Cuff bottom at ~0.108, above the brow.
    g.add(dome(0.107, 0.122, 0.54, hatMat));
    const pom = mesh(new THREE.SphereGeometry(0.029, 14, 10), hatAccent, 0, 0.232, 0.008);
    g.add(skullBand(0.098, 0.04, 0.128, hatAccent), pom);
  });
  mk("hat-bucket", (g) => {
    const crown = mesh(new THREE.CylinderGeometry(0.088, 0.098, 0.09, 26, 1, true), hatMat, 0, 0.178, 0.014);
    crown.scale.set(1, 1, 1.28);
    const top = mesh(new THREE.CircleGeometry(0.088, 26), hatMat, 0, 0.223, 0.014);
    top.rotation.x = -Math.PI / 2;
    top.scale.set(1, 1.28, 1);
    const shade = mesh(new THREE.CylinderGeometry(0.098, 0.142, 0.032, 26, 1, true), hatMat, 0, 0.14, 0.014);
    shade.scale.set(1, 1, 1.28);
    const band = mesh(new THREE.TorusGeometry(0.097, 0.008, 8, 30), hatAccent, 0, 0.156, 0.014);
    band.rotation.x = Math.PI / 2;
    band.scale.set(1, 1.28, 1);
    g.add(crown, top, shade, band);
  });
  mk("hat-cowboy", (g) => {
    const crown = dome(0.102, 0.13, 0.56, hatMat);
    crown.scale.set(0.86, 1.12, 1.16);
    const shade = mesh(new THREE.CylinderGeometry(0.14, 0.152, 0.011, 30), hatMat, 0, 0.138, 0.014);
    shade.scale.set(1, 1, 1.22);
    shade.rotation.x = 0.05;
    const band = mesh(new THREE.TorusGeometry(0.09, 0.011, 8, 30), hatAccent, 0, 0.144, 0.014);
    band.rotation.x = Math.PI / 2;
    band.scale.set(0.95, 1.2, 1);
    g.add(crown, shade, band);
  });
  mk("hat-headband", (g) => {
    const knot = mesh(new THREE.SphereGeometry(0.018, 12, 9), hatAccent, 0.095, 0.142, -0.02);
    const tail = mesh(new THREE.CapsuleGeometry(0.011, 0.07, 4, 8), hatMat, 0.108, 0.082, -0.035);
    tail.rotation.z = 0.35;
    g.add(skullBand(0.097, 0.04, 0.14, hatMat), knot, tail);
  });
  // Sponsor sticker on the dome front.
  const stickerMat = new THREE.MeshStandardMaterial({ roughness: 0.5, transparent: true });
  const sticker = mesh(new THREE.CircleGeometry(0.026, 20), stickerMat, 0, 0.168, 0.132);
  sticker.rotation.x = -0.42;
  sticker.visible = false;
  root.add(sticker);

  /* ---------------- hair ---------------- */
  const shell = (r = 0.098, cover = 0.58, y = 0.11) => {
    // Skull-hugging shell: hairline crosses the forehead at
    // ~0.105, above the brows, and the shell stays inside every
    // closed hat dome so it reads as hair below the rim instead
    // of a black slab poking through the shell.
    return dome(r, y, cover, hairMat);
  };
  const hair = (id: string, build: (g: THREE.Group, top: THREE.Group) => void) => {
    mk(id, (g) => {
      const top = new THREE.Group();
      build(g, top);
      g.add(top);
      hairTops.push(top);
    });
  };
  hair("hair-spiky", (g, top) => {
    g.add(shell());
    for (let i = -3; i <= 3; i++) {
      const tuft = mesh(new THREE.CapsuleGeometry(0.02, 0.045, 4, 8), hairMat,
        i * 0.03, 0.222 - Math.abs(i) * 0.008, -0.02 - Math.abs(i) * 0.006);
      tuft.rotation.set(-0.5, 0, i * -0.16);
      top.add(tuft);
    }
    for (let i = -2; i <= 2; i++) {
      const tuft = mesh(new THREE.CapsuleGeometry(0.018, 0.038, 4, 8), hairMat, i * 0.038, 0.208, 0.04);
      tuft.rotation.set(-0.25, 0, i * -0.12);
      top.add(tuft);
    }
  });
  hair("hair-buzz", (g) => { g.add(shell(0.094, 0.54, 0.112)); });
  hair("hair-bald", () => { /* clean shave: nothing */ });
  hair("hair-mohawk", (g, top) => {
    g.add(shell(0.094, 0.54, 0.112));
    const fin = mesh(new THREE.CapsuleGeometry(0.082, 0.12, 6, 12), hairMat, 0, 0.228, -0.012);
    fin.rotation.x = Math.PI / 2;
    fin.scale.set(0.22, 1, 1.12);
    top.add(fin);
  });
  hair("hair-fauxhawk", (g, top) => {
    g.add(shell());
    const fin = mesh(new THREE.CapsuleGeometry(0.07, 0.1, 6, 12), hairMat, 0, 0.212, -0.012);
    fin.rotation.x = Math.PI / 2;
    fin.scale.set(0.42, 1, 1.05);
    top.add(fin);
  });
  hair("hair-long", (g) => {
    g.add(shell(0.1, 0.6, 0.108));
    const back = mesh(new THREE.CapsuleGeometry(0.082, 0.24, 6, 14), hairMat, 0, 0.02, -0.085);
    back.scale.set(1.05, 1, 0.55);
    g.add(back);
    for (const side of [-1, 1]) {
      const lock = mesh(new THREE.CapsuleGeometry(0.026, 0.16, 4, 10), hairMat, side * 0.088, 0.03, 0.01);
      g.add(lock);
    }
  });
  hair("hair-afro", (_g, top) => {
    const puff = mesh(new THREE.SphereGeometry(0.125, 20, 14), hairMat, 0, 0.165, -0.014);
    puff.scale.set(1.05, 0.92, 1.05);
    top.add(puff);
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      const bump = mesh(new THREE.SphereGeometry(0.045, 10, 8), hairMat,
        Math.cos(a) * 0.1, 0.165 + Math.sin(a * 2) * 0.045, -0.014 + Math.sin(a) * 0.1);
      top.add(bump);
    }
  });
  hair("hair-bun", (g, top) => {
    g.add(shell());
    top.add(mesh(new THREE.SphereGeometry(0.046, 16, 12), hairMat, 0, 0.238, -0.045));
  });
  hair("hair-ponytail", (g) => {
    g.add(shell());
    const tail = mesh(new THREE.CapsuleGeometry(0.034, 0.2, 5, 12), hairMat, 0, 0.06, -0.115);
    tail.rotation.x = 0.32;
    const tie = mesh(new THREE.TorusGeometry(0.036, 0.01, 8, 18), pinkMat, 0, 0.185, -0.088);
    tie.rotation.x = 0.9;
    g.add(tail, tie);
  });
  hair("hair-flattop", (g, top) => {
    g.add(shell(0.096, 0.55, 0.11));
    const slab = mesh(new THREE.BoxGeometry(0.13, 0.055, 0.16), hairMat, 0, 0.215, -0.012);
    top.add(slab);
  });
  hair("hair-curly", (g, top) => {
    g.add(shell(0.1, 0.58, 0.108));
    let seed = 7;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    for (let i = 0; i < 22; i++) {
      const a = rnd() * Math.PI * 2;
      const rr = 0.045 + rnd() * 0.055;
      top.add(mesh(new THREE.SphereGeometry(0.026 + rnd() * 0.014, 10, 8), hairMat,
        Math.cos(a) * rr, 0.185 + rnd() * 0.045 - rr * 0.35, -0.014 + Math.sin(a) * rr));
    }
  });
  hair("hair-mullet", (g) => {
    g.add(shell());
    const back = mesh(new THREE.CapsuleGeometry(0.078, 0.17, 6, 14), hairMat, 0, 0.045, -0.088);
    back.scale.set(1.02, 1, 0.5);
    g.add(back);
  });
  hair("hair-sidepart", (g, top) => {
    const s = shell(0.099, 0.57, 0.109);
    s.rotation.z = 0.1;
    g.add(s);
    const sweep = mesh(new THREE.CapsuleGeometry(0.032, 0.09, 4, 10), hairMat, 0.028, 0.2, 0.045);
    sweep.rotation.set(0.35, 0, 1.25);
    sweep.scale.set(1, 1, 0.6);
    top.add(sweep);
  });
  hair("hair-braids", (g) => {
    g.add(shell(0.1, 0.6, 0.108));
    for (const side of [-1, 1]) {
      for (let i = 0; i < 5; i++) {
        const bead = mesh(new THREE.SphereGeometry(0.024 - i * 0.002, 10, 8), hairMat,
          side * (0.09 + Math.sin(i * 1.4) * 0.008), 0.1 - i * 0.045, 0.005);
        g.add(bead);
      }
      g.add(mesh(new THREE.SphereGeometry(0.013, 10, 8), goldMat, side * 0.09, -0.105, 0.005));
    }
  });
  hair("hair-curtains", (g) => {
    g.add(shell(0.099, 0.58, 0.108));
    for (const side of [-1, 1]) {
      const curtain = mesh(new THREE.CapsuleGeometry(0.03, 0.09, 4, 10), hairMat, side * 0.078, 0.104, 0.056);
      curtain.rotation.z = side * 0.22;
      curtain.scale.set(0.8, 1, 0.55);
      g.add(curtain);
    }
  });
  hair("hair-quiff", (g, top) => {
    g.add(shell());
    const quiff = mesh(new THREE.CapsuleGeometry(0.04, 0.08, 5, 12), hairMat, 0, 0.222, 0.035);
    quiff.rotation.x = -0.7;
    quiff.scale.set(1.25, 1, 0.75);
    top.add(quiff);
  });
  hair("hair-dreads", (g) => {
    g.add(shell(0.1, 0.6, 0.108));
    for (let i = 0; i < 9; i++) {
      const a = (i / 8 - 0.5) * Math.PI * 1.5;
      const lock = mesh(new THREE.CapsuleGeometry(0.016, 0.15, 4, 8), hairMat,
        Math.sin(a) * 0.09, 0.03, -Math.cos(a) * 0.055 - 0.03);
      lock.rotation.z = Math.sin(a) * 0.18;
      g.add(lock);
    }
  });
  hair("hair-bowl", (g) => { g.add(shell(0.102, 0.57, 0.106)); });
  hair("hair-waves", (g, top) => {
    g.add(shell());
    for (let i = 0; i < 4; i++) {
      const wave = mesh(new THREE.TorusGeometry(0.07 - i * 0.008, 0.011, 8, 22, Math.PI), hairMat,
        0, 0.175 + i * 0.012, 0.01 - i * 0.03);
      wave.rotation.set(0.4, 0, 0);
      top.add(wave);
    }
  });
  hair("hair-shag", (g) => {
    g.add(shell(0.102, 0.57, 0.106));
    for (let i = -3; i <= 3; i++) {
      const tuft = mesh(new THREE.CapsuleGeometry(0.02, 0.06, 4, 8), hairMat,
        i * 0.032, 0.112 - Math.abs(i) * 0.008, 0.108 - Math.abs(i) * 0.014);
      tuft.rotation.set(0.35, 0, i * -0.14);
      g.add(tuft);
    }
  });

  /* ---------------- glasses / patch ---------------- */
  const temples = (g: THREE.Group, y = 0.082) => {
    for (const side of [-1, 1]) {
      const arm = mesh(new THREE.CapsuleGeometry(0.0045, 0.11, 3, 8), glassesMat, side * 0.086, y + 0.008, 0.045);
      arm.rotation.x = Math.PI / 2;
      g.add(arm);
    }
  };
  const lensPair = (g: THREE.Group, make: (side: number) => THREE.Mesh) => {
    for (const side of [-1, 1]) {
      const lens = make(side);
      lens.position.x += side * 0.038;
      g.add(lens);
    }
    const bridge = mesh(new THREE.BoxGeometry(0.03, 0.007, 0.008), glassesMat, 0, 0.09, 0.126);
    g.add(bridge);
    temples(g);
  };
  mk("glasses-shades", (g) => lensPair(g, () => {
    const lens = mesh(new THREE.BoxGeometry(0.062, 0.042, 0.01), glassesMat, 0, 0.08, 0.119);
    return lens;
  }));
  mk("glasses-aviator", (g) => lensPair(g, () => {
    const lens = mesh(new THREE.SphereGeometry(0.034, 18, 12), glassesMat, 0, 0.076, 0.117);
    lens.scale.set(0.95, 1.12, 0.28);
    return lens;
  }));
  mk("glasses-sport", (g) => {
    const wrap = mesh(new THREE.CylinderGeometry(0.105, 0.105, 0.045, 24, 1, true, -0.72, 1.44),
      glassesMat, 0, 0.082, 0.014);
    wrap.scale.set(0.92, 1, 1.24);
    wrap.rotation.y = Math.PI / 2 + Math.PI;
    g.add(wrap);
    temples(g);
  });
  mk("glasses-neon", (g) => {
    const visor = mesh(new THREE.CylinderGeometry(0.107, 0.107, 0.052, 24, 1, true, -0.8, 1.6),
      glassesMat, 0, 0.084, 0.014);
    visor.scale.set(0.92, 1, 1.24);
    visor.rotation.y = Math.PI / 2 + Math.PI;
    g.add(visor);
    temples(g);
  });
  mk("glasses-star", (g) => lensPair(g, () => mesh(starGeo(0.04), glassesMat, 0, 0.082, 0.117)));
  mk("glasses-heart", (g) => lensPair(g, () => mesh(heartGeo(0.038), glassesMat, 0, 0.08, 0.117)));
  mk("glasses-mono", (g) => {
    const ring = mesh(new THREE.TorusGeometry(0.036, 0.005, 10, 28), goldMat, 0.038, 0.08, 0.121);
    const lens = mesh(new THREE.CircleGeometry(0.034, 24), glassesMat, 0.038, 0.08, 0.119);
    (lens.material as THREE.MeshStandardMaterial).transparent = true;
    const chain = mesh(new THREE.CapsuleGeometry(0.003, 0.09, 3, 6), goldMat, 0.078, 0.02, 0.085);
    chain.rotation.z = 0.3;
    g.add(ring, lens, chain);
  });
  const patchBase = (g: THREE.Group, emblem?: THREE.Mesh) => {
    const disc = mesh(new THREE.CircleGeometry(0.038, 22), patchMat, 0.038, 0.08, 0.121);
    disc.rotation.y = 0.18;
    const strap = mesh(new THREE.TorusGeometry(0.098, 0.006, 8, 30), patchMat, 0, 0.108, 0.014);
    strap.rotation.set(Math.PI / 2 - 0.32, 0, 0.22);
    strap.scale.set(0.98, 1.3, 1);
    g.add(disc, strap);
    if (emblem) g.add(emblem);
  };
  mk("patch-pirate", (g) => patchBase(g));
  mk("patch-skull", (g) => patchBase(g, mesh(new THREE.SphereGeometry(0.018, 12, 9), patchAccent, 0.038, 0.082, 0.127)));
  mk("patch-star", (g) => patchBase(g, mesh(starGeo(0.02, 0.004), patchAccent, 0.038, 0.08, 0.125)));
  mk("patch-flame", (g) => {
    const flame = mesh(new THREE.ConeGeometry(0.016, 0.04, 12), patchAccent, 0.038, 0.082, 0.127);
    flame.scale.z = 0.4;
    patchBase(g, flame);
  });
  mk("patch-gold", (g) => patchBase(g, mesh(new THREE.TorusGeometry(0.02, 0.005, 8, 22), goldMat, 0.038, 0.08, 0.126)));

  /* ---------------- facial hair ---------------- */
  const beardShell = (r: number, opacity = 1) => {
    const mat = opacity < 1 ? hairMat.clone() : hairMat;
    if (opacity < 1) { mat.transparent = true; mat.opacity = opacity; }
    const m = mesh(
      new THREE.SphereGeometry(r, 24, 14, 0, Math.PI * 2, Math.PI * 0.52, Math.PI * 0.48),
      mat, 0, 0.047, 0.016,
    );
    m.scale.set(0.94, 1.04, 1.1);
    return m;
  };
  const moustache = (g: THREE.Group, curl = false) => {
    for (const side of [-1, 1]) {
      const half = mesh(new THREE.CapsuleGeometry(0.012, 0.052, 4, 10), hairMat, side * 0.033, 0.04, 0.12);
      half.rotation.set(0.2, side * 0.25, Math.PI / 2 + side * 0.35);
      half.scale.set(1, 1, 0.65);
      g.add(half);
      if (curl) g.add(mesh(new THREE.SphereGeometry(0.015, 10, 8), hairMat, side * 0.066, 0.05, 0.11));
    }
  };
  mk("fh-stubble", (g) => g.add(beardShell(0.1, 0.42)));
  mk("fh-moustache", (g) => moustache(g));
  mk("fh-handlebar", (g) => moustache(g, true));
  mk("fh-goatee", (g) => {
    moustache(g);
    const tuft = mesh(new THREE.CapsuleGeometry(0.03, 0.045, 5, 12), hairMat, 0, -0.02, 0.09);
    tuft.scale.set(0.9, 1, 0.6);
    g.add(tuft);
  });
  mk("fh-fullbeard", (g) => { g.add(beardShell(0.104)); moustache(g); });
  mk("fh-mutton", (g) => {
    for (const side of [-1, 1]) {
      const chop = mesh(new THREE.CapsuleGeometry(0.028, 0.075, 5, 12), hairMat, side * 0.084, 0.03, 0.035);
      chop.scale.set(0.55, 1, 0.9);
      g.add(chop);
    }
  });

  /* ---------------- neck ---------------- */
  // No added chin/jaw/eye forms: skin spheres under the jaw read
  // as goitre blobs and 3D eyes sat buried in the face surface
  // as a single dot. The jaw is reshaped into the head geometry
  // itself (playerModel.reshapeHead) and the expression is
  // painted into the head texture; here only a trapezius slope
  // in the exact skin tone
  // joins the model's neck to the shoulders (the old darkened
  // cylinder read as an orange trapezoid under a cream face).
  const skinMat = std("#b97a4e", 0.62);
  const traps = mesh(new THREE.SphereGeometry(1, 20, 14), skinMat, 0, -0.118, -0.008);
  traps.scale.set(0.088, 0.038, 0.058);
  root.add(traps);

  /* ---------------- apply ---------------- */
  let texKey = "";
  const hatGroupFor = (style: string): string => {
    if (style === "helmet-none") return "";
    if (style === "cap-backwards") return "hat-backwards";
    if (style === "cap-visor") return "hat-visor";
    if (style === "cap-trucker") return "hat-trucker";
    if (style === "helmet-earflap") return "hat-earflap";
    if (style === "helmet-mascot") return "hat-mascot";
    if (style === "hat-beanie" || style === "hat-bucket" || style === "hat-cowboy" || style === "hat-headband") return style;
    if (style.startsWith("cap-")) return "hat-cap";
    return "hat-helmet";
  };

  return {
    root,
    apply(look: Look, isPitcher: boolean) {
      const hatStyle = isPitcher ? "cap-team" : look.helmetStyle;
      const hatGroup = hatGroupFor(hatStyle);
      const openHat = hatGroup === "" || hatGroup === "hat-visor" || hatGroup === "hat-headband";
      const hairId = isPitcher ? "hair-buzz" : look.hairStyle;
      for (const [id, g] of groups) {
        g.visible =
          id === hatGroup ||
          id === hairId ||
          (!isPitcher && id === look.glasses) ||
          (!isPitcher && id === look.eyePatch) ||
          (!isPitcher && id === look.facialHair);
      }
      // Hair tops (spikes, mohawk, afro…) only show with an open
      // hat; the shell itself stays put under a closed hat — it
      // is sized inside every dome, so it reads as hair below
      // the rim at the sides and back.
      for (const top of hairTops) top.visible = openHat;
      hairMat.color.set(look.hairColor === "transparent" ? "#1c1c22" : look.hairColor);
      skinMat.color.set(look.skin);
      glassesMat.color.set(look.glassesColor || "#111827");
      glassesMat.transparent = look.glasses === "glasses-neon" || look.glasses === "glasses-sport";
      glassesMat.opacity = glassesMat.transparent ? 0.82 : 1;
      patchMat.color.set(look.eyePatchColor || "#111827");
      patchAccent.color.set(look.eyePatchAccent || "#f8fafc");
      hatAccent.color.set(look.helmetAccent || "#f8fafc");
      brimMat.color.set(look.helmetAccent || "#f8fafc");
      // Hat design: pattern texture on the dome, plain colour for
      // solid/stripe finishes (stripe rides the accent band/seams).
      const key = `${look.helmetPattern}|${look.helmet}|${look.helmetAccent}`;
      if (key !== texKey) {
        texKey = key;
        hatMat.map?.dispose();
        if (look.helmetPattern && look.helmetPattern !== "solid" && look.helmetPattern !== "stripe"
          && look.helmet !== "transparent") {
          const tex = patternTexture(look.helmetPattern, look.helmet, look.helmetAccent);
          tex.repeat.set(2, 1);
          hatMat.map = tex;
          hatMat.color.set("#ffffff");
        } else {
          hatMat.map = null;
          hatMat.color.set(look.helmet === "transparent" ? "#1d4ed8" : look.helmet);
        }
        hatMat.needsUpdate = true;
      }
      // Sponsor sticker on the dome.
      const brand = !isPitcher && hatGroup ? brandById(look.sponsor) : undefined;
      sticker.visible = !!brand;
      if (brand && stickerMat.userData.brand !== brand.id) {
        stickerMat.userData.brand = brand.id;
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 128;
        const c = canvas.getContext("2d");
        if (c) {
          c.fillStyle = brand.bg;
          c.beginPath(); c.arc(64, 64, 62, 0, Math.PI * 2); c.fill();
          c.strokeStyle = brand.accent; c.lineWidth = 6;
          c.beginPath(); c.arc(64, 64, 56, 0, Math.PI * 2); c.stroke();
          drawBrandMark(c, brand, 64, 64, 44);
          stickerMat.map?.dispose();
          stickerMat.map = new THREE.CanvasTexture(canvas);
          stickerMat.needsUpdate = true;
        }
      }
    },
  };
}
