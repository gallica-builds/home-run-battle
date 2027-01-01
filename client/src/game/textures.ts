// Canvas-painted textures: chibi faces, kit patterns, field surfaces,
// brand ad panels. Everything is drawn in code — no image assets.

import * as THREE from "three";
import { drawBrandMark, type Brand } from "./brands";

export function canvasTexture(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (ctx) draw(ctx);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}


/* Chibi face expressions, painted per face item into the head
 * wrap texture (see headTexture): big glossy eyes, blush, small
 * mouth — whimsical-render cute. */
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

function mixHex(a: string, b: string, t: number): string {
  const pa = parseInt(a.replace("#", ""), 16);
  const pb = parseInt(b.replace("#", ""), 16);
  const ch = (sh: number) => Math.round(((pa >> sh) & 255) * (1 - t) + ((pb >> sh) & 255) * t);
  return `rgb(${ch(16)},${ch(8)},${ch(0)})`;
}

/** Full head-wrap texture for the GLB face primitive, painted in
 *  the chosen skin tone so face, neck and arms are one colour
 *  (the shipped texture is a fixed peach; tinting it toward a
 *  chosen tone left a cream face on an orange neck). UVs measured
 *  from the model: u 0.5 is the face centre and u wraps the whole
 *  head circumference, so facial features must be drawn wide in
 *  canvas space to occupy the face in 3D (eye centres u 0.5±0.068,
 *  outer eye edge ±0.104 — the previous ±0.042 centres left the
 *  whole face in the middle 40% of the head). v runs crown (0) to
 *  chin (1): brows v 0.43, eyes 0.50, nose 0.68, mouth 0.75. */
const headTexCache = new Map<string, THREE.CanvasTexture>();
export function headTexture(faceId: string, skin: string, hairColor: string): THREE.CanvasTexture {
  const key = `${faceId}|${skin}|${hairColor}`;
  const hit = headTexCache.get(key);
  if (hit) return hit;
  const o = FACE_EXPRS[faceId] ?? FACE_EXPRS["face-calm"] as FaceExpr;
  const tex = canvasTexture(1024, 512, (c) => {
    c.fillStyle = skin;
    c.fillRect(0, 0, 1024, 512);
    // Crown light, fading out well above the jaw so the chin and
    // neck meet in exactly the same tone.
    const light = c.createLinearGradient(0, 0, 0, 300);
    light.addColorStop(0, "rgba(255,255,255,0.10)");
    light.addColorStop(1, "rgba(255,255,255,0)");
    c.fillStyle = light;
    c.fillRect(0, 0, 1024, 300);
    const cx = 512;
    const eyeY = 256;
    const eyeDX = 70;
    const mouthY = 384;
    const lip = mixHex(skin, "#9c4638", 0.62);
    const lipDark = mixHex(skin, "#6e2f26", 0.72);
    if (o.stubble) {
      c.fillStyle = "rgba(35,24,16,0.26)";
      c.beginPath();
      c.ellipse(cx, 416, 138, 84, 0, 0.08 * Math.PI, 0.92 * Math.PI);
      c.ellipse(cx, 394, 106, 54, 0, 0.92 * Math.PI, 0.08 * Math.PI, true);
      c.fill();
    }
    // Jaw shading: one broad, soft shadow under each cheekbone
    // sweeping into the reshaped jaw (playerModel.reshapeHead),
    // plus a chin highlight. Wide and faint on purpose — tight
    // radial spots read as a squiggly line where head meets neck.
    for (const side of [-1, 1]) {
      const jaw = c.createRadialGradient(cx + side * 122, 412, 8, cx + side * 122, 412, 92);
      jaw.addColorStop(0, "rgba(70,38,20,0.16)");
      jaw.addColorStop(1, "rgba(70,38,20,0)");
      c.fillStyle = jaw;
      c.fillRect(cx + side * 122 - 96, 316, 192, 192);
      const cheek = c.createRadialGradient(cx + side * 112, 342, 4, cx + side * 112, 342, 58);
      cheek.addColorStop(0, o.cheeks ? "rgba(235,105,85,0.30)" : "rgba(235,125,95,0.14)");
      cheek.addColorStop(1, "rgba(235,125,95,0)");
      c.fillStyle = cheek;
      c.fillRect(cx + side * 112 - 62, 280, 124, 124);
    }
    const chin = c.createRadialGradient(cx, 458, 4, cx, 458, 54);
    chin.addColorStop(0, "rgba(255,255,255,0.10)");
    chin.addColorStop(1, "rgba(255,255,255,0)");
    c.fillStyle = chin;
    c.fillRect(cx - 58, 404, 116, 108);
    // Eyes: tall glossy ovals with double highlights and lashes.
    for (const side of [-1, 1]) {
      const ex = cx + side * eyeDX;
      const closed = o.eye === "closed" || (o.eye === "wink" && side === 1);
      if (closed) {
        c.strokeStyle = "rgba(40,26,18,0.92)";
        c.lineWidth = 9;
        c.lineCap = "round";
        c.beginPath();
        c.moveTo(ex - 40, eyeY - 4);
        c.quadraticCurveTo(ex, eyeY + 22, ex + 40, eyeY - 4);
        c.stroke();
      } else {
        const h = o.eye === "narrow" ? 21 : o.eye === "wide" ? 37 : 31;
        const w = 37;
        c.beginPath();
        c.ellipse(ex, eyeY, w, h, 0, 0, Math.PI * 2);
        c.fillStyle = "#fffaf2";
        c.fill();
        c.save();
        c.clip();
        const iris = c.createRadialGradient(ex, eyeY + 5, 6, ex, eyeY + 5, 38);
        iris.addColorStop(0, "#5a3a20");
        iris.addColorStop(0.55, "#33200f");
        iris.addColorStop(1, "#160d06");
        c.fillStyle = iris;
        c.beginPath(); c.ellipse(ex, eyeY + 4, 25, h * 0.84, 0, 0, Math.PI * 2); c.fill();
        c.fillStyle = "#0b0603";
        c.beginPath(); c.ellipse(ex, eyeY + 4, 12.5, h * 0.48, 0, 0, Math.PI * 2); c.fill();
        c.fillStyle = "rgba(255,255,255,0.98)";
        c.beginPath(); c.arc(ex + 9, eyeY - h * 0.36, 7.5, 0, Math.PI * 2); c.fill();
        c.fillStyle = "rgba(255,255,255,0.8)";
        c.beginPath(); c.arc(ex - 13, eyeY + h * 0.36, 5.5, 0, Math.PI * 2); c.fill();
        if (o.star) {
          c.fillStyle = "#f5b301";
          c.beginPath();
          for (let k = 0; k < 10; k++) {
            const r = k % 2 === 0 ? 13 : 6;
            const a = (k / 10) * Math.PI * 2 - Math.PI / 2;
            const px = ex - 11 + Math.cos(a) * r;
            const py = eyeY + 13 + Math.sin(a) * r;
            if (k === 0) c.moveTo(px, py); else c.lineTo(px, py);
          }
          c.closePath(); c.fill();
        }
        c.fillStyle = "rgba(90,55,35,0.18)";
        c.fillRect(ex - w, eyeY - h, w * 2, h * 0.4);
        c.restore();
        c.strokeStyle = "rgba(35,22,15,0.95)";
        c.lineWidth = 7.5;
        c.lineCap = "round";
        c.beginPath();
        c.ellipse(ex, eyeY, w, h, 0, Math.PI * 1.08, Math.PI * 1.92);
        c.stroke();
        c.beginPath();
        c.moveTo(ex + side * w * 0.92, eyeY - h * 0.42);
        c.lineTo(ex + side * (w + 9), eyeY - h * 0.58);
        c.stroke();
      }
      // Brow below the helmet rim line, angle per expression.
      const browY = o.brow === "angry" ? 226 : 218;
      const tilt = o.brow === "angry" ? side * 14 : o.brow === "soft" ? side * -5 : side * 3;
      c.fillStyle = mixHex(hairColor.startsWith("#") ? hairColor : "#1c1c22", skin, 0.08);
      c.beginPath();
      c.moveTo(ex - side * 46, browY + tilt);
      c.quadraticCurveTo(ex - side * 8, browY - 13 + tilt * 0.4, ex + side * 48, browY + 4 - tilt * 0.3);
      c.quadraticCurveTo(ex + side * 10, browY + 13, ex - side * 42, browY + 13 + tilt);
      c.closePath();
      c.fill();
    }
    // Nose: soft shadow + nostrils under the geometry bump.
    c.fillStyle = "rgba(80,45,25,0.18)";
    c.beginPath(); c.ellipse(cx, 350, 24, 7, 0, 0, Math.PI * 2); c.fill();
    c.fillStyle = "rgba(70,38,22,0.45)";
    for (const side of [-1, 1]) {
      c.beginPath(); c.ellipse(cx + side * 13, 348, 4.6, 3, 0, 0, Math.PI * 2); c.fill();
    }
    // Mouth per expression — small and cute.
    const lipShape = (smile: number) => {
      c.fillStyle = lip;
      c.beginPath();
      c.moveTo(cx - 58, mouthY - smile * 9);
      c.quadraticCurveTo(cx, mouthY - 13, cx + 58, mouthY - smile * 9);
      c.quadraticCurveTo(cx + 32, mouthY + 17, cx, mouthY + 18);
      c.quadraticCurveTo(cx - 32, mouthY + 17, cx - 58, mouthY - smile * 9);
      c.fill();
      c.strokeStyle = lipDark;
      c.lineWidth = 4.5;
      c.beginPath();
      c.moveTo(cx - 58, mouthY - smile * 9);
      c.quadraticCurveTo(cx, mouthY + 4 - smile * 6, cx + 58, mouthY - smile * 9);
      c.stroke();
    };
    if (o.mouth === "grin") {
      c.fillStyle = "#fffaf0";
      c.beginPath();
      c.moveTo(cx - 66, mouthY - 8);
      c.quadraticCurveTo(cx, mouthY + 34, cx + 66, mouthY - 8);
      c.quadraticCurveTo(cx, mouthY + 4, cx - 66, mouthY - 8);
      c.fill();
      c.strokeStyle = lipDark;
      c.lineWidth = 6.5;
      c.lineCap = "round";
      c.beginPath();
      c.moveTo(cx - 70, mouthY - 10);
      c.quadraticCurveTo(cx, mouthY + 40, cx + 70, mouthY - 10);
      c.stroke();
    } else if (o.mouth === "calm") {
      lipShape(0.6);
    } else if (o.mouth === "flat") {
      lipShape(-0.15);
    } else if (o.mouth === "smirk") {
      c.strokeStyle = lipDark;
      c.lineWidth = 7.5;
      c.lineCap = "round";
      c.beginPath();
      c.moveTo(cx - 56, mouthY + 4);
      c.quadraticCurveTo(cx + 14, mouthY - 4, cx + 60, mouthY - 17);
      c.stroke();
    } else if (o.mouth === "grit") {
      c.fillStyle = "#fffaf0";
      c.beginPath();
      c.roundRect(cx - 60, mouthY - 13, 120, 30, 12);
      c.fill();
      c.strokeStyle = lipDark;
      c.lineWidth = 5.5;
      c.stroke();
      c.strokeStyle = "rgba(120,90,70,0.45)";
      c.lineWidth = 3;
      for (const dx of [-30, 0, 30]) {
        c.beginPath(); c.moveTo(cx + dx, mouthY - 12); c.lineTo(cx + dx, mouthY + 16); c.stroke();
      }
      c.beginPath(); c.moveTo(cx - 60, mouthY + 2); c.lineTo(cx + 60, mouthY + 2); c.stroke();
    } else if (o.mouth === "shout" || o.mouth === "o") {
      const w = o.mouth === "shout" ? 34 : 22;
      const h = o.mouth === "shout" ? 40 : 26;
      c.fillStyle = lip;
      c.beginPath(); c.ellipse(cx, mouthY + 7, w + 7, h + 6, 0, 0, Math.PI * 2); c.fill();
      c.fillStyle = "#571f18";
      c.beginPath(); c.ellipse(cx, mouthY + 7, w, h, 0, 0, Math.PI * 2); c.fill();
      c.fillStyle = "#fffaf0";
      c.beginPath(); c.ellipse(cx, mouthY + 7 - h + 6, w * 0.8, 7, 0, 0, Math.PI); c.fill();
      c.fillStyle = "#d96a7a";
      c.beginPath(); c.ellipse(cx, mouthY + 7 + h - 8, w * 0.64, 9, 0, Math.PI, Math.PI * 2); c.fill();
    } else {
      lipShape(0.85);
      c.fillStyle = "#e0778a";
      c.beginPath();
      c.roundRect(cx - 4, mouthY + 12, 42, 40, 17);
      c.fill();
      c.strokeStyle = "rgba(140,50,60,0.55)";
      c.lineWidth = 3.5;
      c.beginPath(); c.moveTo(cx + 17, mouthY + 18); c.lineTo(cx + 17, mouthY + 42); c.stroke();
    }
  });
  tex.flipY = false;
  tex.wrapS = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  if (headTexCache.size > 24) headTexCache.clear();
  headTexCache.set(key, tex);
  return tex;
}

/* ------------------------------------------------------------------ */
/* Textures                                                            */
/* ------------------------------------------------------------------ */

export function grassTexture(base = "#2b7038", alt = "#327c40"): THREE.CanvasTexture {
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

export function dirtTexture(): THREE.CanvasTexture {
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

export function ballTexture(): THREE.CanvasTexture {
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

export function glowTexture(): THREE.CanvasTexture {
  return canvasTexture(128, 128, (c) => {
    const g = c.createRadialGradient(64, 64, 0, 64, 64, 64);
    g.addColorStop(0, "rgba(255,248,214,0.95)");
    g.addColorStop(0.35, "rgba(255,240,190,0.35)");
    g.addColorStop(1, "rgba(255,240,190,0)");
    c.fillStyle = g;
    c.fillRect(0, 0, 128, 128);
  });
}

export function shadowTexture(): THREE.CanvasTexture {
  return canvasTexture(128, 128, (c) => {
    const g = c.createRadialGradient(64, 64, 4, 64, 64, 62);
    g.addColorStop(0, "rgba(0,0,0,0.5)");
    g.addColorStop(0.7, "rgba(0,0,0,0.28)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    c.fillStyle = g;
    c.fillRect(0, 0, 128, 128);
  });
}

export function markerTexture(text: string): THREE.CanvasTexture {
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

/* Motif artwork helpers: outfits carry drawn emblems that match
 * their names (stars, crossed bats, comets, suns), not bare stripes. */
function drawStar(c: CanvasRenderingContext2D, x: number, y: number, r: number, rot = -Math.PI / 2) {
  c.beginPath();
  for (let k = 0; k < 10; k++) {
    const rad = k % 2 === 0 ? r : r * 0.46;
    const a = (k / 10) * Math.PI * 2 + rot;
    if (k === 0) c.moveTo(x + Math.cos(a) * rad, y + Math.sin(a) * rad);
    else c.lineTo(x + Math.cos(a) * rad, y + Math.sin(a) * rad);
  }
  c.closePath(); c.fill();
}
function drawBatGlyph(c: CanvasRenderingContext2D, x: number, y: number, len: number, angle: number) {
  c.save(); c.translate(x, y); c.rotate(angle);
  c.beginPath();
  c.moveTo(-len * 0.035, len * 0.5);
  c.lineTo(-len * 0.03, -len * 0.05);
  c.quadraticCurveTo(-len * 0.11, -len * 0.34, -len * 0.085, -len * 0.48);
  c.quadraticCurveTo(0, -len * 0.56, len * 0.085, -len * 0.48);
  c.quadraticCurveTo(len * 0.11, -len * 0.34, len * 0.03, -len * 0.05);
  c.lineTo(len * 0.035, len * 0.5);
  c.closePath(); c.fill();
  c.fillRect(-len * 0.075, len * 0.47, len * 0.15, len * 0.045);
  c.restore();
}
function drawBallGlyph(c: CanvasRenderingContext2D, x: number, y: number, r: number, seam: string) {
  c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fill();
  c.save();
  c.strokeStyle = seam; c.lineWidth = Math.max(2, r * 0.1);
  c.setLineDash([r * 0.22, r * 0.16]);
  for (const side of [-1, 1]) {
    c.beginPath();
    c.ellipse(x + side * r * 0.62, y, r * 0.42, r * 0.92, 0, 0, Math.PI * 2);
    c.stroke();
  }
  c.restore();
}

/** Canvas design pattern for kit/bat/gloves: base + accent in the named
 *  design. Tileable enough for the model's generated UVs; the repeat is
 *  set per material in setLook. */
export function patternTexture(pattern: string, base: string, accent: string): THREE.CanvasTexture {
  const tex = canvasTexture(512, 512, (c) => {
    c.fillStyle = base;
    c.fillRect(0, 0, 512, 512);
    c.fillStyle = accent;
    c.strokeStyle = accent;
    let seed = 41;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    // Scatter prints are gone: these designs wear one composed
    // emblem medallion, the same artwork as the jersey chest.
    const EMBLEM_TILE = new Set([
      "camo", "leopard", "polka", "confetti", "galaxy", "mesh", "carbon",
      "circuit", "kaiju", "rocket", "crown", "anchor", "tiger", "planet",
      "dragon", "wavecrest", "bamboo", "frost", "lava",
    ]);
    if (EMBLEM_TILE.has(pattern)) {
      const pal = motifPalette(pattern, base, accent);
      c.strokeStyle = pal.main;
      c.lineWidth = 16;
      c.beginPath(); c.arc(256, 256, 196, 0, Math.PI * 2); c.stroke();
      c.strokeStyle = pal.second;
      c.lineWidth = 6;
      c.beginPath(); c.arc(256, 256, 172, 0, Math.PI * 2); c.stroke();
      drawMotif(c, pattern, 256, 256, 0.92, base, accent);
    } else switch (pattern) {
      case "uniform": {
        // A real baseball uniform: clean cloth, thin pinstripes,
        // faint fabric weave and soft shading — no print, no
        // emblems. This is the default home kit.
        const g = c.createLinearGradient(0, 0, 0, 512);
        g.addColorStop(0, "rgba(255,255,255,0.10)");
        g.addColorStop(0.55, "rgba(255,255,255,0)");
        g.addColorStop(1, "rgba(15,23,42,0.07)");
        c.fillStyle = g;
        c.fillRect(0, 0, 512, 512);
        c.globalAlpha = 0.5;
        for (let x = 22; x < 512; x += 46) c.fillRect(x, 0, 3, 512);
        c.globalAlpha = 0.05;
        c.fillStyle = "#0f172a";
        for (let y = 0; y < 512; y += 6) c.fillRect(0, y, 512, 1);
        c.globalAlpha = 1;
        break;
      }
      case "plain": {
        // Clean solid garment: soft shading + one stitched seam
        // line in the accent. Undersleeves, gloves, tape, cleats.
        const g = c.createLinearGradient(0, 0, 512, 512);
        g.addColorStop(0, "rgba(255,255,255,0.14)");
        g.addColorStop(0.5, "rgba(255,255,255,0)");
        g.addColorStop(1, "rgba(0,0,0,0.12)");
        c.fillStyle = g;
        c.fillRect(0, 0, 512, 512);
        c.globalAlpha = 0.55;
        c.fillRect(0, 492, 512, 5);
        c.globalAlpha = 0.3;
        c.fillRect(0, 478, 512, 3);
        c.globalAlpha = 1;
        break;
      }
      case "pinstripe": {
        // Star-and-crossed-bats print over whisper pinlines: the
        // "home whites" artwork, not bare vertical stripes.
        c.globalAlpha = 0.16;
        for (let x = 16; x < 512; x += 64) c.fillRect(x, 0, 4, 512);
        c.globalAlpha = 1;
        for (let row = 0; row < 2; row++) for (let col = 0; col < 2; col++) {
          const cx = 128 + col * 256, cy = 128 + row * 256;
          c.globalAlpha = 0.92;
          drawBatGlyph(c, cx - 34, cy + 6, 150, 0.62);
          drawBatGlyph(c, cx + 34, cy + 6, 150, -0.62);
          c.globalAlpha = 1;
          drawStar(c, cx, cy - 26, 44);
          c.globalAlpha = 0.85;
          drawBallGlyph(c, cx, cy + 58, 21, base);
          c.globalAlpha = 1;
        }
        for (let i = 0; i < 16; i++) {
          c.globalAlpha = 0.5;
          drawStar(c, (i % 4) * 128 + 64, Math.floor(i / 4) * 128 + 64, 13);
        }
        c.globalAlpha = 1;
        break;
      }
      case "hoops": {
        // Chevron bands with star studs (was plain horizontal hoops).
        for (let y = -40; y < 560; y += 128) {
          c.beginPath();
          for (let x = -64; x <= 576; x += 64) {
            const yy = y + ((x / 64) % 2 === 0 ? 0 : 34);
            if (x === -64) c.moveTo(x, yy); else c.lineTo(x, yy);
          }
          for (let x = 576; x >= -64; x -= 64) {
            const yy = y + 44 + ((x / 64) % 2 === 0 ? 0 : 34);
            c.lineTo(x, yy);
          }
          c.closePath(); c.fill();
          for (let x = 64; x < 512; x += 128) {
            c.save(); c.fillStyle = base;
            drawStar(c, x, y + 39, 15);
            c.restore();
          }
        }
        break;
      }
      case "sash": {
        c.save();
        c.translate(256, 256);
        c.rotate(-0.62);
        c.fillRect(-420, -64, 840, 128);
        c.globalAlpha = 0.55;
        c.fillRect(-420, 84, 840, 26);
        c.globalAlpha = 1;
        c.save(); c.fillStyle = base;
        for (let x = -320; x <= 320; x += 128) drawStar(c, x, 0, 34);
        c.restore();
        c.restore();
        break;
      }
      case "gradient": {
        // Sunset disc + rays + birds over the gradient (named art).
        const g = c.createLinearGradient(0, 0, 0, 512);
        g.addColorStop(0, accent);
        g.addColorStop(0.55, base);
        g.addColorStop(1, base);
        c.fillStyle = g;
        c.fillRect(0, 0, 512, 512);
        c.fillStyle = accent;
        c.globalAlpha = 0.5;
        for (let i = 0; i < 12; i++) {
          c.save(); c.translate(256, 330); c.rotate((i / 12) * Math.PI * 2);
          c.fillRect(-9, -330, 18, 190); c.restore();
        }
        c.globalAlpha = 1;
        c.beginPath(); c.arc(256, 330, 118, 0, Math.PI * 2); c.fill();
        c.save(); c.fillStyle = base;
        drawStar(c, 256, 318, 62);
        c.restore();
        c.strokeStyle = accent; c.lineWidth = 7; c.lineCap = "round";
        for (const [bx, by, bs] of [[96, 96, 26], [170, 64, 19], [392, 84, 23], [448, 140, 16]] as const) {
          c.beginPath();
          c.moveTo(bx - bs, by);
          c.quadraticCurveTo(bx - bs * 0.4, by - bs * 0.7, bx, by);
          c.quadraticCurveTo(bx + bs * 0.4, by - bs * 0.7, bx + bs, by);
          c.stroke();
        }
        break;
      }
      case "checker": {
        // Race-flag checks with a star struck into every dark
        // square and a pinline grid — not a bare chessboard.
        for (let y = 0; y < 4; y++)
          for (let x = 0; x < 4; x++)
            if ((x + y) % 2 === 0) c.fillRect(x * 128, y * 128, 128, 128);
        c.save(); c.fillStyle = base;
        for (let y = 0; y < 4; y++)
          for (let x = 0; x < 4; x++)
            if ((x + y) % 2 === 0) drawStar(c, x * 128 + 64, y * 128 + 64, 34);
        c.restore();
        c.globalAlpha = 0.35; c.lineWidth = 3;
        for (let i = 0; i <= 4; i++) {
          c.beginPath(); c.moveTo(i * 128, 0); c.lineTo(i * 128, 512); c.stroke();
          c.beginPath(); c.moveTo(0, i * 128); c.lineTo(512, i * 128); c.stroke();
        }
        c.globalAlpha = 1;
        break;
      }
      case "camo": {
        // Layered camo: big soft blobs, mid blobs in a deepened
        // accent, then twig strokes and star flecks on top.
        for (let i = 0; i < 46; i++) {
          c.globalAlpha = 0.4 + rnd() * 0.35;
          c.beginPath();
          c.ellipse(rnd() * 512, rnd() * 512, 52 + rnd() * 84, 30 + rnd() * 48, rnd() * 3, 0, Math.PI * 2);
          c.fill();
        }
        c.globalAlpha = 1;
        c.save(); c.fillStyle = mixHex(accent.startsWith("#") ? accent : "#1a2e05", "#000000", 0.45);
        for (let i = 0; i < 60; i++) {
          c.globalAlpha = 0.5 + rnd() * 0.5;
          c.beginPath();
          c.ellipse(rnd() * 512, rnd() * 512, 22 + rnd() * 44, 13 + rnd() * 26, rnd() * 3, 0, Math.PI * 2);
          c.fill();
        }
        c.restore();
        c.globalAlpha = 0.8; c.lineWidth = 4; c.lineCap = "round";
        for (let i = 0; i < 26; i++) {
          const x = rnd() * 512, y = rnd() * 512, a = rnd() * Math.PI * 2;
          c.beginPath(); c.moveTo(x, y);
          c.lineTo(x + Math.cos(a) * 44, y + Math.sin(a) * 44);
          c.moveTo(x + Math.cos(a) * 22, y + Math.sin(a) * 22);
          c.lineTo(x + Math.cos(a + 0.8) * 38, y + Math.sin(a + 0.8) * 38);
          c.stroke();
        }
        c.globalAlpha = 0.55;
        for (let i = 0; i < 10; i++) drawStar(c, rnd() * 512, rnd() * 512, 10 + rnd() * 7);
        c.globalAlpha = 1;
        break;
      }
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
      case "leopard": {
        // Rosettes: pale centre, broken dark ring, solid core fleck.
        for (let i = 0; i < 74; i++) {
          const x = rnd() * 512, y = rnd() * 512, r = 17 + rnd() * 24;
          c.save();
          c.globalAlpha = 0.5;
          c.fillStyle = mixHex(base.startsWith("#") ? base : "#d97706", "#ffffff", 0.45);
          c.beginPath(); c.ellipse(x, y, r * 0.82, r * 0.66, rnd() * 3, 0, Math.PI * 2); c.fill();
          c.restore();
          c.lineWidth = 7 + rnd() * 4;
          for (let k = 0; k < 3; k++) {
            const a0 = rnd() * Math.PI * 2;
            c.beginPath();
            c.ellipse(x, y, r, r * 0.78, 0, a0, a0 + 1.1 + rnd() * 0.9);
            c.stroke();
          }
          c.beginPath(); c.arc(x + (rnd() - 0.5) * r, y + (rnd() - 0.5) * r * 0.7, 3.5 + rnd() * 3, 0, Math.PI * 2); c.fill();
        }
        break;
      }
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
      case "neon": {
        // Glowing lightning bolts + nodes, not neon stripes.
        c.shadowColor = accent;
        c.shadowBlur = 24;
        for (let i = 0; i < 4; i++) {
          const x = 64 + i * 128;
          c.beginPath();
          c.moveTo(x + 30, 30);
          c.lineTo(x - 34, 280);
          c.lineTo(x + 2, 280);
          c.lineTo(x - 26, 482);
          c.lineTo(x + 58, 210);
          c.lineTo(x + 20, 210);
          c.closePath(); c.fill();
          c.beginPath(); c.arc(x + 44, 452, 12, 0, Math.PI * 2); c.fill();
        }
        c.shadowBlur = 0;
        break;
      }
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
      case "stripe": {
        // Ribbon banner with star medallion (was a plain band).
        c.fillRect(0, 196, 512, 120);
        c.globalAlpha = 0.6;
        c.fillRect(0, 340, 512, 30);
        c.globalAlpha = 1;
        for (let x = 64; x < 512; x += 128) {
          c.save(); c.fillStyle = base;
          c.beginPath(); c.arc(x, 256, 40, 0, Math.PI * 2); c.fill();
          c.restore();
          drawStar(c, x, 256, 30);
        }
        break;
      }
      case "polka": {
        // Polka party, but the dots are baseballs with seams and
        // star confetti between them.
        for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
          const cx = x * 128 + (y % 2 ? 96 : 32), cy = y * 128 + 64;
          drawBallGlyph(c, cx, cy, 34, base);
          c.globalAlpha = 0.75;
          drawStar(c, cx + 64, cy - 44, 15);
          c.globalAlpha = 1;
        }
        break;
      }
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
      case "waves": {
        // Layered swell: deep band, main crest line, foam dashes.
        for (let y = 16; y < 560; y += 104) {
          c.globalAlpha = 0.32; c.lineWidth = 52;
          c.beginPath();
          for (let x = 0; x <= 512; x += 16) c.lineTo(x, y + 26 + Math.sin((x / 512) * Math.PI * 4 + y) * 22);
          c.stroke();
          c.globalAlpha = 0.95; c.lineWidth = 24;
          c.beginPath();
          for (let x = 0; x <= 512; x += 16) c.lineTo(x, y + Math.sin((x / 512) * Math.PI * 4 + y) * 22);
          c.stroke();
          c.save(); c.strokeStyle = "#ffffff"; c.globalAlpha = 0.85; c.lineWidth = 6;
          c.setLineDash([16, 22]);
          c.beginPath();
          for (let x = 0; x <= 512; x += 16) c.lineTo(x, y - 16 + Math.sin((x / 512) * Math.PI * 4 + y) * 22);
          c.stroke();
          c.restore();
        }
        c.globalAlpha = 1;
        break;
      }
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
      case "zebra": {
        // Tapered, forked zebra stripes with soft shadow edges —
        // animal print, not barcode.
        for (let i = 0; i < 8; i++) {
          const x = i * 72 - 18;
          const w = 30 + ((i * 37) % 16);
          c.globalAlpha = 0.22;
          c.beginPath();
          c.moveTo(x + 6, -10);
          c.bezierCurveTo(x + 44, 150, x - 16, 340, x + 26, 522);
          c.lineTo(x + 26 + w, 522);
          c.bezierCurveTo(x - 16 + w, 340, x + 44 + w, 150, x + 6 + w, -10);
          c.closePath(); c.fill();
          c.globalAlpha = 1;
          c.beginPath();
          c.moveTo(x, -10);
          c.bezierCurveTo(x + 38, 150, x - 22, 340, x + 20, 522);
          c.lineTo(x + 20 + w * 0.72, 522);
          c.bezierCurveTo(x - 22 + w * 0.8, 340, x + 38 + w, 150, x + w, -10);
          c.closePath(); c.fill();
          // Fork: a thin branch stripe splitting off mid-way.
          if (i % 2 === 0) {
            c.beginPath();
            c.moveTo(x + w * 0.5, 210);
            c.quadraticCurveTo(x + w + 30, 300, x + w + 34, 430);
            c.lineTo(x + w + 18, 430);
            c.quadraticCurveTo(x + w + 8, 310, x + w * 0.2, 240);
            c.closePath(); c.fill();
          }
        }
        break;
      }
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
      case "trim": {
        // Two-tone trim + star-and-ball emblem row: a "solid" item
        // is still a designed garment, not a colour swap.
        c.fillRect(0, 0, 512, 54);
        c.fillRect(0, 512 - 54, 512, 54);
        c.globalAlpha = 0.75;
        c.fillRect(0, 68, 512, 10);
        c.fillRect(0, 512 - 78, 512, 10);
        c.globalAlpha = 0.9;
        for (let x = 85; x < 512; x += 170) {
          drawStar(c, x, 256, 52);
          drawBallGlyph(c, x, 256, 20, base);
        }
        c.globalAlpha = 1;
        break;
      }
      case "wavecrest": {
        // Great-wave curl with foam fingers (outfit render set 1).
        for (let row = 0; row < 2; row++) for (let col = 0; col < 2; col++) {
          const cx = 128 + col * 256, cy = 150 + row * 256;
          c.save(); c.translate(cx, cy);
          c.globalAlpha = 0.55;
          c.beginPath(); c.arc(0, 30, 118, Math.PI * 0.95, Math.PI * 2.05); c.lineWidth = 44; c.stroke();
          c.globalAlpha = 0.9;
          c.beginPath(); c.arc(0, 30, 88, Math.PI * 0.9, Math.PI * 2.1); c.lineWidth = 34; c.stroke();
          c.globalAlpha = 1;
          c.beginPath(); c.arc(6, 34, 56, Math.PI * 0.85, Math.PI * 2.15); c.lineWidth = 24; c.stroke();
          // Foam claws spilling off the crest.
          for (let i = 0; i < 7; i++) {
            const a = Math.PI * (1.05 + i * 0.16);
            const fx = Math.cos(a) * 112, fy = 30 + Math.sin(a) * 112;
            c.beginPath();
            c.ellipse(fx, fy, 13 - i, 24, a + Math.PI / 2, 0, Math.PI * 2);
            c.fill();
            c.beginPath(); c.arc(fx + 16, fy + 20, 6, 0, Math.PI * 2); c.fill();
          }
          c.beginPath(); c.arc(6, 34, 30, 0, Math.PI * 2); c.fill();
          c.restore();
        }
        // Sea lines under each curl.
        c.globalAlpha = 0.5; c.lineWidth = 7;
        for (let y = 236; y < 512; y += 128) {
          c.beginPath();
          for (let x = 0; x <= 512; x += 16) c.lineTo(x, y + Math.sin(x / 34) * 7);
          c.stroke();
        }
        c.globalAlpha = 1;
        break;
      }
      case "dragon": {
        // Gold serpent coiling down the garment, scale arcs + head
        // (outfit render set 2).
        const spine: [number, number][] = [];
        for (let i = 0; i <= 40; i++) {
          const t = i / 40;
          spine.push([256 + Math.sin(t * Math.PI * 2.6) * 118, 30 + t * 452]);
        }
        c.lineCap = "round";
        c.globalAlpha = 0.35; c.lineWidth = 64;
        c.beginPath();
        spine.forEach(([x, y], i) => (i === 0 ? c.moveTo(x, y) : c.lineTo(x, y)));
        c.stroke();
        c.globalAlpha = 1; c.lineWidth = 46;
        c.beginPath();
        spine.forEach(([x, y], i) => (i === 0 ? c.moveTo(x, y) : c.lineTo(x, y)));
        c.stroke();
        // Scale arcs along the body.
        c.save(); c.strokeStyle = base; c.globalAlpha = 0.55; c.lineWidth = 4;
        for (let i = 2; i < spine.length - 1; i += 2) {
          const [x, y] = spine[i] as [number, number];
          c.beginPath(); c.arc(x, y, 20, 0.15 * Math.PI, 0.85 * Math.PI); c.stroke();
          c.beginPath(); c.arc(x - 14, y + 8, 13, 0.15 * Math.PI, 0.85 * Math.PI); c.stroke();
          c.beginPath(); c.arc(x + 14, y + 8, 13, 0.15 * Math.PI, 0.85 * Math.PI); c.stroke();
        }
        c.restore();
        // Head: snout, horn, eye, whiskers at the top of the coil.
        const [hx, hy] = spine[0] as [number, number];
        c.beginPath(); c.ellipse(hx + 18, hy - 6, 40, 26, -0.25, 0, Math.PI * 2); c.fill();
        c.beginPath();
        c.moveTo(hx - 8, hy - 26); c.quadraticCurveTo(hx - 34, hy - 58, hx - 58, hy - 52);
        c.quadraticCurveTo(hx - 30, hy - 34, hx + 2, hy - 18); c.closePath(); c.fill();
        c.save(); c.fillStyle = base;
        c.beginPath(); c.arc(hx + 30, hy - 14, 6, 0, Math.PI * 2); c.fill();
        c.restore();
        c.lineWidth = 5;
        for (const s of [-1, 1]) {
          c.beginPath();
          c.moveTo(hx + 52, hy + s * 4);
          c.quadraticCurveTo(hx + 92, hy + s * 16, hx + 108, hy + s * 42);
          c.stroke();
        }
        // Tail flame at the bottom.
        const [tx, ty] = spine[spine.length - 1] as [number, number];
        for (let i = -1; i <= 1; i++) {
          c.beginPath();
          c.moveTo(tx + i * 14 - 9, ty + 6);
          c.quadraticCurveTo(tx + i * 22, ty + 34, tx + i * 30, ty + 58);
          c.quadraticCurveTo(tx + i * 10, ty + 36, tx + i * 14 + 9, ty + 6);
          c.closePath(); c.fill();
        }
        break;
      }
      case "planet": {
        // Ringed planet over a starfield (outfit render set 4).
        for (let i = 0; i < 190; i++) {
          c.globalAlpha = 0.3 + rnd() * 0.7;
          c.beginPath(); c.arc(rnd() * 512, rnd() * 512, 1.4 + rnd() * 3.6, 0, Math.PI * 2); c.fill();
        }
        c.globalAlpha = 1;
        for (let i = 0; i < 7; i++) drawStar(c, rnd() * 512, rnd() * 512, 9 + rnd() * 8);
        const px = 256, py = 248, pr = 104;
        const g = c.createRadialGradient(px - 38, py - 42, 14, px, py, pr);
        g.addColorStop(0, "#f0abfc");
        g.addColorStop(0.55, accent);
        g.addColorStop(1, "#2e1065");
        c.fillStyle = g;
        c.beginPath(); c.arc(px, py, pr, 0, Math.PI * 2); c.fill();
        c.save();
        c.beginPath(); c.arc(px, py, pr, 0, Math.PI * 2); c.clip();
        c.globalAlpha = 0.28; c.fillStyle = "#ffffff";
        for (const [by, bh] of [[-58, 16], [-22, 11], [16, 19], [56, 12]] as const) {
          c.beginPath(); c.ellipse(px, py + by, pr, bh, 0, 0, Math.PI * 2); c.fill();
        }
        c.restore();
        c.globalAlpha = 1;
        // Ring, front half brighter.
        c.strokeStyle = "#f5d0fe";
        for (const [rw, lw, al] of [[168, 15, 0.95], [192, 7, 0.6]] as const) {
          c.globalAlpha = al; c.lineWidth = lw;
          c.beginPath(); c.ellipse(px, py + 8, rw, rw * 0.3, -0.32, 0, Math.PI * 2); c.stroke();
        }
        c.globalAlpha = 1;
        break;
      }
      case "bamboo": {
        // Bamboo stalks + leaves (outfit render set 5).
        for (let s = 0; s < 4; s++) {
          const x = 70 + s * 124 + (s % 2) * 22;
          const w = 30 - (s % 2) * 7;
          c.globalAlpha = 0.92;
          c.fillRect(x - w / 2, -10, w, 532);
          c.save(); c.fillStyle = base; c.globalAlpha = 0.85;
          for (let y = 44 + (s % 3) * 30; y < 512; y += 104) c.fillRect(x - w / 2, y, w, 7);
          c.restore();
          c.globalAlpha = 0.35;
          c.fillRect(x - w / 2 + 4, -10, 6, 532);
          c.globalAlpha = 1;
          // Leaf sprays at the nodes.
          for (let n = 0; n < 3; n++) {
            const ny = 80 + n * 160 + (s % 2) * 46;
            for (let l = 0; l < 5; l++) {
              const dir = l % 2 === 0 ? 1 : -1;
              const a = dir * (0.5 + l * 0.24);
              c.save(); c.translate(x, ny); c.rotate(a);
              c.beginPath();
              c.moveTo(0, 0);
              c.quadraticCurveTo(38, -11, 84, -4);
              c.quadraticCurveTo(38, 7, 0, 0);
              c.fill();
              c.restore();
            }
          }
        }
        break;
      }
      case "bolt": {
        // One huge diagonal bolt splitting the garment (set 6).
        c.save(); c.translate(256, 256); c.rotate(0.42);
        c.globalAlpha = 0.35;
        c.beginPath();
        c.moveTo(56, -330); c.lineTo(-96, 30); c.lineTo(-18, 30);
        c.lineTo(-70, 330); c.lineTo(116, -60); c.lineTo(30, -60);
        c.closePath(); c.fill();
        c.globalAlpha = 1;
        c.beginPath();
        c.moveTo(38, -330); c.lineTo(-72, 22); c.lineTo(-8, 22);
        c.lineTo(-52, 330); c.lineTo(88, -66); c.lineTo(16, -66);
        c.closePath(); c.fill();
        c.restore();
        break;
      }
      case "lava": {
        // Cracked black rock, molten seams (bat render 7).
        c.fillStyle = "#1c0a06";
        c.fillRect(0, 0, 512, 512);
        for (let i = 0; i < 46; i++) {
          c.fillStyle = i % 2 ? "#292524" : "#171210";
          c.beginPath();
          const x = rnd() * 512, y = rnd() * 512, r = 34 + rnd() * 62;
          for (let k = 0; k < 7; k++) {
            const a = (k / 7) * Math.PI * 2 + rnd() * 0.5;
            const rr = r * (0.65 + rnd() * 0.5);
            if (k === 0) c.moveTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
            else c.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
          }
          c.closePath(); c.fill();
        }
        c.strokeStyle = accent; c.lineCap = "round";
        c.shadowColor = "#f97316"; c.shadowBlur = 18;
        for (let i = 0; i < 15; i++) {
          let x = rnd() * 512, y = rnd() * 512;
          c.lineWidth = 3 + rnd() * 6;
          c.beginPath(); c.moveTo(x, y);
          for (let k = 0; k < 5; k++) {
            x += (rnd() - 0.5) * 190; y += (rnd() - 0.5) * 190;
            c.lineTo(x, y);
          }
          c.stroke();
        }
        c.shadowBlur = 0;
        c.fillStyle = "#fde68a";
        for (let i = 0; i < 60; i++) {
          c.globalAlpha = 0.5 + rnd() * 0.5;
          c.beginPath(); c.arc(rnd() * 512, rnd() * 512, 1.6 + rnd() * 3.4, 0, Math.PI * 2); c.fill();
        }
        c.globalAlpha = 1;
        break;
      }
      case "frost": {
        // Ice crystal facets + snowflakes (bat render 8).
        const g = c.createLinearGradient(0, 0, 512, 512);
        g.addColorStop(0, "#e0f2fe");
        g.addColorStop(0.55, base);
        g.addColorStop(1, "#0369a1");
        c.fillStyle = g;
        c.fillRect(0, 0, 512, 512);
        c.strokeStyle = "#ffffff";
        for (let i = 0; i < 26; i++) {
          c.globalAlpha = 0.18 + rnd() * 0.3;
          c.lineWidth = 2 + rnd() * 4;
          const x = rnd() * 512, y = rnd() * 512;
          c.beginPath(); c.moveTo(x, y);
          c.lineTo(x + (rnd() - 0.5) * 300, y + (rnd() - 0.5) * 300);
          c.stroke();
        }
        c.globalAlpha = 0.95;
        c.strokeStyle = accent; c.lineCap = "round";
        const flake = (x: number, y: number, r: number) => {
          c.lineWidth = Math.max(3, r * 0.1);
          for (let k = 0; k < 6; k++) {
            const a = (k / 6) * Math.PI * 2;
            c.beginPath(); c.moveTo(x, y);
            c.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
            c.stroke();
            for (const t of [0.55, 0.8]) {
              const bx = x + Math.cos(a) * r * t, by = y + Math.sin(a) * r * t;
              for (const s of [-1, 1]) {
                c.beginPath(); c.moveTo(bx, by);
                c.lineTo(bx + Math.cos(a + s * 0.8) * r * 0.3, by + Math.sin(a + s * 0.8) * r * 0.3);
                c.stroke();
              }
            }
          }
        };
        flake(128, 128, 62); flake(384, 110, 44); flake(256, 300, 74);
        flake(96, 420, 40); flake(420, 400, 56);
        c.globalAlpha = 1;
        break;
      }
      default:
        break;
    }
    // Fabric finish on every design: woven cross-hatch + a soft
    // top-light falloff, so flat colour areas read as garment
    // cloth instead of painted plastic.
    c.globalAlpha = 0.05;
    c.fillStyle = "#ffffff";
    for (let y = 0; y < 512; y += 4) c.fillRect(0, y, 512, 1.6);
    c.fillStyle = "#000000";
    for (let x = 0; x < 512; x += 4) c.fillRect(x, 0, 1.6, 512);
    c.globalAlpha = 1;
    const sheen = c.createLinearGradient(0, 0, 0, 512);
    sheen.addColorStop(0, "rgba(255,255,255,0.10)");
    sheen.addColorStop(0.45, "rgba(255,255,255,0)");
    sheen.addColorStop(1, "rgba(0,0,0,0.10)");
    c.fillStyle = sheen;
    c.fillRect(0, 0, 512, 512);
  });
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

/** One fictional-brand ad panel drawn into a rect of a canvas. */

/* ------------------------------------------------------------------ */
/* Composed garment artwork. Jerseys and pants are NOT repeating     */
/* tiles and NOT scatter prints: the kit UVs are a cylindrical       */
/* unwrap (front centre u=0.5, back seam u=0/1), so this paints one */
/* designed garment per item — a full-cutout scene, collar and hem   */
/* bands, side panels, a big chest emblem, a sponsor chest print,    */
/* a small front number, and the nameplate + big number printed      */
/* into the back cloth itself. Nothing floats off the torso.         */
/* ------------------------------------------------------------------ */

export interface GarmentPrint {
  kind: "jersey" | "pants";
  pattern: string;
  base: string;
  accent: string;
  /** Seed for the composition only — never printed on the cloth. */
  designName: string;
  nameplate?: string;
  number?: string;
  sponsor?: Brand | null;
  /** Player-painted cutout from the costume editor, if worn. */
  custom?: CustomDesign | null;
}

function luminance(hex: string): number {
  if (!hex.startsWith("#") || hex.length < 7) return 0.5;
  const n = parseInt(hex.slice(1), 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

interface MotifPalette {
  main: string;
  second: string;
  third: string;
  ink: string;
  paper: string;
}

/** Two supporting colours per design so the artwork is a composed
 *  illustration (dragon gold + ember red, planet violet + pink…),
 *  never a single-colour pattern stamp. `main` falls back to a
 *  readable ink/paper when the item accent would vanish on its base. */
function motifPalette(pattern: string, base: string, accent: string): MotifPalette {
  const ink = "#14213d";
  const paper = "#fffaf0";
  const baseLum = luminance(base);
  const accentOk = Math.abs(luminance(accent) - baseLum) > 0.16;
  const main = accentOk ? accent : baseLum > 0.55 ? ink : paper;
  const pair: Record<string, [string, string]> = {
    wavecrest: ["#0b3d5c", "#7dd3fc"],
    waves: ["#0b3d5c", "#a5f3fc"],
    dragon: ["#c81e2b", "#f5c542"],
    planet: ["#f0abfc", "#67e8f9"],
    galaxy: ["#f0abfc", "#67e8f9"],
    bamboo: ["#14532d", "#86c98f"],
    bolt: ["#f5c542", "#14213d"],
    lightning: ["#f5c542", "#38bdf8"],
    neon: ["#f0abfc", "#fde047"],
    flames: ["#fde047", "#c81e2b"],
    lava: ["#fde047", "#7f1d1d"],
    frost: ["#ffffff", "#0369a1"],
    gradient: ["#f4512e", "#7c2d12"],
    sunburst: ["#f4512e", "#f5c542"],
    checker: ["#c81e2b", "#f5c542"],
    camo: ["#2e4a12", "#d9c27a"],
    leopard: ["#451a03", "#fff3d6"],
    polka: ["#c81e2b", "#f5c542"],
    argyle: ["#f5c542", "#fff3d6"],
    plaid: ["#14532d", "#f5c542"],
    circuit: ["#f5c542", "#052e16"],
    confetti: ["#f472b6", "#38bdf8"],
    zebra: ["#c81e2b", "#f5c542"],
    tiedye: ["#ec4899", "#38bdf8"],
    bricks: ["#f5c542", "#fff3d6"],
    mesh: ["#f5c542", "#0c4a6e"],
    carbon: ["#cbd5e1", "#f5c542"],
    flag: ["#1d4ed8", "#f5c542"],
    sash: ["#f5c542", "#14213d"],
    hoops: ["#f5c542", "#14213d"],
    stars: ["#f5c542", "#c81e2b"],
    stripe: ["#f5c542", "#c81e2b"],
    houndstooth: ["#c81e2b", "#f5c542"],
    kaiju: ["#7dd3fc", "#f5c542"],
    rocket: ["#f97316", "#fde047"],
    crown: ["#c81e2b", "#38bdf8"],
    anchor: ["#f5c542", "#0b3d5c"],
    tiger: ["#18181b", "#fff3d6"],
  };
  const [second, third] = pair[pattern] ?? ["#f5c542", "#c81e2b"];
  return { main, second, third, ink, paper };
}

/** Readable print colour + outline for text on the garment base. */
function printColors(base: string, accent: string): { fill: string; outline: string } {
  const pal = motifPalette("", base, accent);
  const fill = pal.main;
  const outline = luminance(fill) > 0.55 ? pal.ink : pal.paper;
  return { fill, outline };
}

function archedText(
  c: CanvasRenderingContext2D, text: string, cx: number, cy: number,
  radius: number, maxWidth: number, fill: string, outline: string,
) {
  const label = text.toUpperCase();
  let size = 96;
  c.font = `900 ${size}px ui-rounded, "SF Pro Rounded", system-ui, sans-serif`;
  while (c.measureText(label).width > maxWidth && size > 26) {
    size -= 4;
    c.font = `900 ${size}px ui-rounded, "SF Pro Rounded", system-ui, sans-serif`;
  }
  const widths = [...label].map((ch) => c.measureText(ch).width);
  const total = widths.reduce((a, b) => a + b, 0);
  let angle = -total / 2 / radius;
  c.textAlign = "center";
  c.textBaseline = "middle";
  [...label].forEach((ch, i) => {
    const w = widths[i] ?? size * 0.6;
    const a = angle + w / 2 / radius;
    c.save();
    c.translate(cx + Math.sin(a) * radius, cy + (1 - Math.cos(a)) * radius);
    c.rotate(a);
    c.lineWidth = Math.max(5, size * 0.15);
    c.strokeStyle = outline;
    c.lineJoin = "round";
    c.strokeText(ch, 0, 0);
    c.fillStyle = fill;
    c.fillText(ch, 0, 0);
    c.restore();
    angle += w / radius;
  });
}

function straightText(
  c: CanvasRenderingContext2D, text: string, cx: number, cy: number,
  size: number, maxWidth: number, fill: string, outline: string,
) {
  const label = text.toUpperCase();
  let s = size;
  c.font = `900 ${s}px ui-rounded, "SF Pro Rounded", system-ui, sans-serif`;
  while (c.measureText(label).width > maxWidth && s > 18) {
    s -= 3;
    c.font = `900 ${s}px ui-rounded, "SF Pro Rounded", system-ui, sans-serif`;
  }
  c.textAlign = "center";
  c.textBaseline = "middle";
  c.lineJoin = "round";
  c.lineWidth = Math.max(4, s * 0.18);
  c.strokeStyle = outline;
  c.strokeText(label, cx, cy);
  c.fillStyle = fill;
  c.fillText(label, cx, cy);
}

/** The design's emblem: one composed illustration per pattern,
 *  drawn in a ~340px box centred on (cx, cy). No random scatter —
 *  every mark is placed, so the artwork reads at game distance and
 *  up close in the editor. */
function drawMotif(
  c: CanvasRenderingContext2D, pattern: string, cx: number, cy: number,
  s: number, base: string, accent: string,
) {
  const pal = motifPalette(pattern, base, accent);
  c.save();
  c.translate(cx, cy);
  c.scale(s, s);
  c.fillStyle = pal.main;
  c.strokeStyle = pal.main;
  c.lineCap = "round";
  c.lineJoin = "round";
  const star = (x: number, y: number, r: number) => drawStar(c, x, y, r);
  const setFill = (col: string) => { c.fillStyle = col; c.strokeStyle = col; };
  switch (pattern) {
    case "wavecrest":
    case "waves": {
      // Great-wave curl: layered arcs, foam fingers, sea lines.
      setFill(pal.second);
      c.beginPath(); c.arc(118, -118, 34, 0, Math.PI * 2); c.fill();
      setFill(pal.third);
      star(118, -118, 18);
      for (let k = 0; k < 4; k++) {
        setFill(k % 2 ? pal.third : pal.main);
        c.globalAlpha = 0.95 - k * 0.14;
        c.beginPath();
        c.arc(-36 + k * 24, 34 - k * 32, 122 - k * 22, Math.PI * 0.95, Math.PI * 2.05);
        c.lineWidth = 27 - k * 3;
        c.stroke();
      }
      c.globalAlpha = 1;
      setFill(pal.paper);
      for (let k = 0; k < 7; k++) {
        const a = Math.PI * (1.02 + k * 0.15);
        c.beginPath();
        c.ellipse(-36 + Math.cos(a) * 128, 34 + Math.sin(a) * 128, 11, 22, a + Math.PI / 2, 0, Math.PI * 2);
        c.fill();
      }
      setFill(pal.main);
      for (const y of [118, 148]) {
        c.lineWidth = 9;
        c.beginPath();
        for (let x = -160; x <= 160; x += 16) c.lineTo(x, y + Math.sin(x / 30) * 8);
        c.stroke();
      }
      break;
    }
    case "dragon": {
      // Coiled dragon around a pearl: body, belly arcs, horned head.
      c.lineWidth = 34;
      c.beginPath(); c.arc(0, 10, 106, Math.PI * 0.12, Math.PI * 1.74); c.stroke();
      c.lineWidth = 26;
      c.beginPath(); c.arc(4, 2, 58, Math.PI * 1.08, Math.PI * 2.88); c.stroke();
      setFill(pal.second);
      c.lineWidth = 7;
      for (let k = 0; k < 9; k++) {
        const a = Math.PI * (0.3 + k * 0.17);
        c.beginPath();
        c.arc(Math.cos(a) * 106, 10 + Math.sin(a) * 106, 17, a + 0.4, a + 2.2);
        c.stroke();
      }
      setFill(pal.main);
      c.beginPath(); c.ellipse(100, -94, 44, 31, 0.5, 0, Math.PI * 2); c.fill();
      c.beginPath();
      c.moveTo(72, -120); c.lineTo(44, -166); c.lineTo(96, -134);
      c.closePath(); c.fill();
      c.beginPath();
      c.moveTo(118, -70); c.lineTo(158, -52); c.lineTo(112, -44);
      c.closePath(); c.fill();
      setFill(pal.paper);
      c.beginPath(); c.arc(112, -102, 8, 0, Math.PI * 2); c.fill();
      setFill(pal.second);
      c.beginPath(); c.arc(0, 2, 27, 0, Math.PI * 2); c.fill();
      setFill(pal.paper);
      star(0, 2, 15);
      break;
    }
    case "planet":
    case "galaxy": {
      setFill(pal.second);
      star(-132, -108, 16); star(136, -88, 13); star(118, 112, 15); star(-124, 96, 11);
      setFill(pal.main);
      c.beginPath(); c.arc(0, 0, 76, 0, Math.PI * 2); c.fill();
      c.save();
      c.beginPath(); c.arc(0, 0, 76, 0, Math.PI * 2); c.clip();
      setFill(pal.second);
      c.globalAlpha = 0.75;
      for (const [by, bh] of [[-44, 15], [-8, 11], [30, 17]] as const) {
        c.beginPath(); c.ellipse(0, by, 76, bh, 0, 0, Math.PI * 2); c.fill();
      }
      c.globalAlpha = 1;
      setFill(pal.third);
      c.beginPath(); c.arc(-26, -24, 16, 0, Math.PI * 2); c.fill();
      c.restore();
      setFill(pal.third);
      c.save();
      c.rotate(-0.32);
      c.beginPath(); c.ellipse(0, 10, 152, 35, 0, 0, Math.PI * 2);
      c.lineWidth = 17; c.stroke();
      c.restore();
      setFill(pal.paper);
      c.beginPath(); c.arc(128, -132, 17, 0, Math.PI * 2); c.fill();
      setFill(base);
      c.beginPath(); c.arc(136, -138, 14, 0, Math.PI * 2); c.fill();
      break;
    }
    case "bamboo": {
      for (const x of [-96, -32, 34, 98]) {
        setFill(pal.main);
        c.fillRect(x - 14, -152, 28, 304);
        setFill(base);
        for (const y of [-98, -8, 84]) c.fillRect(x - 14, y, 28, 8);
        setFill(pal.third);
        c.beginPath(); c.ellipse(x + 42, -120, 46, 13, -0.6, 0, Math.PI * 2); c.fill();
        setFill(pal.second);
        c.beginPath(); c.ellipse(x - 40, -54, 40, 11, 0.55, 0, Math.PI * 2); c.fill();
        setFill(pal.third);
        c.beginPath(); c.ellipse(x + 38, 26, 38, 11, -0.45, 0, Math.PI * 2); c.fill();
      }
      break;
    }
    case "bolt":
    case "lightning":
    case "neon": {
      setFill(pal.second);
      c.beginPath();
      c.moveTo(46, -176); c.lineTo(-82, 30); c.lineTo(-12, 30);
      c.lineTo(-50, 176); c.lineTo(96, -40); c.lineTo(20, -40);
      c.closePath(); c.fill();
      setFill(pal.main);
      c.beginPath();
      c.moveTo(34, -160); c.lineTo(-62, 20); c.lineTo(-4, 20);
      c.lineTo(-38, 158); c.lineTo(78, -34); c.lineTo(12, -34);
      c.closePath(); c.fill();
      setFill(pal.third);
      star(-118, -104, 17); star(122, 96, 15);
      break;
    }
    case "flames":
    case "lava": {
      const flame = (x: number, h: number, w: number, col: string) => {
        setFill(col);
        c.beginPath();
        c.moveTo(x - w, 138);
        c.quadraticCurveTo(x - w * 1.1, 138 - h * 0.55, x, 138 - h);
        c.quadraticCurveTo(x + w * 1.15, 138 - h * 0.5, x + w, 138);
        c.closePath(); c.fill();
      };
      flame(-118, 190, 44, pal.third);
      flame(118, 190, 44, pal.third);
      flame(-62, 250, 50, pal.main);
      flame(62, 250, 50, pal.main);
      flame(0, 300, 56, pal.main);
      flame(0, 196, 34, pal.second);
      flame(-62, 150, 28, pal.second);
      flame(62, 150, 28, pal.second);
      break;
    }
    case "frost": {
      c.lineWidth = 16;
      for (let k = 0; k < 6; k++) {
        const a = (k / 6) * Math.PI * 2;
        setFill(k % 2 ? pal.second : pal.main);
        c.beginPath();
        c.moveTo(0, 0);
        c.lineTo(Math.cos(a) * 142, Math.sin(a) * 142);
        c.stroke();
        for (const d of [74, 110]) {
          for (const side of [-1, 1]) {
            c.beginPath();
            c.moveTo(Math.cos(a) * d, Math.sin(a) * d);
            c.lineTo(
              Math.cos(a) * d + Math.cos(a + side * 0.8) * 40,
              Math.sin(a) * d + Math.sin(a + side * 0.8) * 40,
            );
            c.stroke();
          }
        }
      }
      setFill(pal.paper);
      c.beginPath(); c.arc(0, 0, 24, 0, Math.PI * 2); c.fill();
      setFill(pal.third);
      star(0, 0, 15);
      break;
    }
    case "gradient":
    case "sunburst": {
      for (let k = 0; k < 12; k++) {
        const a = (k / 12) * Math.PI * 2;
        setFill(k % 2 ? pal.second : pal.main);
        c.save(); c.rotate(a);
        c.beginPath();
        c.moveTo(68, -14); c.lineTo(162, 0); c.lineTo(68, 14);
        c.closePath(); c.fill();
        c.restore();
      }
      setFill(pal.main);
      c.beginPath(); c.arc(0, 0, 70, 0, Math.PI * 2); c.fill();
      setFill(pal.second);
      c.beginPath(); c.arc(0, 30, 54, 0, Math.PI); c.fill();
      setFill(pal.paper);
      star(0, -16, 26);
      break;
    }
    case "checker": {
      c.beginPath();
      c.moveTo(-106, -130); c.lineTo(106, -130); c.lineTo(106, 30);
      c.quadraticCurveTo(106, 120, 0, 158);
      c.quadraticCurveTo(-106, 120, -106, 30);
      c.closePath();
      c.save(); c.clip();
      setFill(pal.paper);
      c.fillRect(-106, -130, 212, 288);
      setFill(pal.main);
      for (let r = 0; r < 6; r++) for (let col = 0; col < 5; col++) {
        if ((r + col) % 2 === 0) c.fillRect(-106 + col * 43, -130 + r * 48, 43, 48);
      }
      c.restore();
      setFill(pal.second);
      c.lineWidth = 13;
      c.beginPath();
      c.moveTo(-106, -130); c.lineTo(106, -130); c.lineTo(106, 30);
      c.quadraticCurveTo(106, 120, 0, 158);
      c.quadraticCurveTo(-106, 120, -106, 30);
      c.closePath(); c.stroke();
      star(0, -10, 54);
      setFill(pal.third);
      star(0, -10, 34);
      break;
    }
    case "camo": {
      // Jungle shield: three placed leaves over a star, no blobs.
      setFill(pal.second);
      c.beginPath();
      c.moveTo(-104, -128); c.lineTo(104, -128); c.lineTo(104, 28);
      c.quadraticCurveTo(104, 118, 0, 156);
      c.quadraticCurveTo(-104, 118, -104, 28);
      c.closePath(); c.fill();
      const leaf = (x: number, y: number, len: number, ang: number, col: string) => {
        setFill(col);
        c.save(); c.translate(x, y); c.rotate(ang);
        c.beginPath();
        c.moveTo(0, 0);
        c.quadraticCurveTo(len * 0.45, -len * 0.34, len, 0);
        c.quadraticCurveTo(len * 0.45, len * 0.34, 0, 0);
        c.fill();
        c.restore();
      };
      leaf(-78, -66, 150, 0.5, pal.main);
      leaf(80, -74, 142, Math.PI - 0.45, pal.third);
      leaf(-70, 66, 138, -0.35, pal.third);
      leaf(74, 60, 132, Math.PI + 0.4, pal.main);
      setFill(pal.paper);
      star(0, -4, 52);
      setFill(pal.second);
      star(0, -4, 34);
      break;
    }
    case "leopard": {
      // Rosette ring around a star: placed, symmetrical, no scatter.
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2;
        const x = Math.cos(a) * 108, y = Math.sin(a) * 108;
        setFill(pal.third);
        c.beginPath(); c.arc(x, y, 30, 0, Math.PI * 2); c.fill();
        setFill(pal.second);
        c.lineWidth = 10;
        for (let j = 0; j < 3; j++) {
          const a0 = a + j * 2.1;
          c.beginPath(); c.arc(x, y, 30, a0, a0 + 1.25); c.stroke();
        }
        c.beginPath(); c.arc(x, y, 7, 0, Math.PI * 2); c.fill();
      }
      setFill(pal.second);
      star(0, 0, 58);
      setFill(pal.main);
      star(0, 0, 40);
      break;
    }
    case "polka": {
      // Three baseballs in a triangle with a star: a ballpark emblem.
      const ball = (x: number, y: number, r: number) => {
        setFill(pal.paper);
        drawBallGlyph(c, x, y, r, pal.second);
        setFill(pal.main);
        c.lineWidth = 6;
        c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.stroke();
      };
      setFill(pal.main);
      c.lineWidth = 13;
      c.beginPath(); c.arc(0, 0, 148, 0, Math.PI * 2); c.stroke();
      setFill(pal.third);
      c.lineWidth = 5;
      c.beginPath(); c.arc(0, 0, 128, 0, Math.PI * 2); c.stroke();
      ball(-72, 62, 50);
      ball(72, 62, 50);
      ball(0, -52, 62);
      setFill(pal.third);
      star(0, 52, 36);
      break;
    }
    case "argyle": {
      for (let r = -1; r <= 1; r++) for (let col = -1; col <= 1; col++) {
        setFill((r + col) % 2 === 0 ? pal.main : pal.second);
        c.globalAlpha = (r + col) % 2 === 0 ? 0.95 : 0.8;
        c.beginPath();
        const x = col * 104, y = r * 116;
        c.moveTo(x, y - 72); c.lineTo(x + 60, y); c.lineTo(x, y + 72); c.lineTo(x - 60, y);
        c.closePath(); c.fill();
      }
      c.globalAlpha = 1;
      setFill(pal.paper);
      c.lineWidth = 5;
      c.setLineDash([12, 10]);
      for (const d of [-104, 0, 104]) {
        c.beginPath(); c.moveTo(d - 150, -170); c.lineTo(d + 150, 170); c.stroke();
        c.beginPath(); c.moveTo(d + 150, -170); c.lineTo(d - 150, 170); c.stroke();
      }
      c.setLineDash([]);
      setFill(pal.paper);
      star(0, 0, 46);
      setFill(pal.main);
      star(0, 0, 30);
      break;
    }
    case "plaid": {
      c.globalAlpha = 0.85;
      setFill(pal.main);
      for (const x of [-128, -42, 44, 130]) c.fillRect(x - 18, -162, 36, 324);
      setFill(pal.second);
      for (const y of [-118, -30, 58, 140]) c.fillRect(-172, y - 16, 344, 32);
      c.globalAlpha = 1;
      setFill(pal.third);
      for (const x of [-85, 1, 87]) c.fillRect(x - 3, -162, 6, 324);
      setFill(pal.paper);
      star(0, 0, 56);
      setFill(pal.main);
      star(0, 0, 38);
      break;
    }
    case "circuit": {
      c.lineWidth = 11;
      const traces: [number, number, number, number][] = [
        [-152, -112, -44, -112], [-44, -112, -44, -34], [152, -82, 54, -82],
        [54, -82, 54, 14], [-152, 72, -60, 72], [-60, 72, -60, 142],
        [152, 112, 68, 112], [68, 112, 68, 42],
      ];
      for (const [x1, y1, x2, y2] of traces) {
        setFill(pal.main);
        c.beginPath(); c.moveTo(x1, y1); c.lineTo(x2, y2); c.stroke();
        setFill(pal.second);
        c.beginPath(); c.arc(x1, y1, 13, 0, Math.PI * 2); c.fill();
      }
      setFill(pal.third);
      c.beginPath(); c.roundRect(-52, -52, 104, 104, 16); c.fill();
      setFill(pal.main);
      c.lineWidth = 8;
      c.beginPath(); c.roundRect(-52, -52, 104, 104, 16); c.stroke();
      setFill(pal.second);
      star(0, 0, 34);
      break;
    }
    case "confetti": {
      // Ribbon burst: twelve placed ribbons radiating from a star.
      const cols = [pal.main, pal.second, pal.third, pal.paper];
      for (let k = 0; k < 12; k++) {
        const a = (k / 12) * Math.PI * 2;
        setFill(cols[k % cols.length] as string);
        c.save();
        c.translate(Math.cos(a) * 104, Math.sin(a) * 104);
        c.rotate(a + Math.PI / 2 + (k % 2 ? 0.35 : -0.35));
        c.beginPath(); c.roundRect(-30, -9, 60, 18, 9); c.fill();
        c.restore();
      }
      setFill(pal.main);
      star(0, 0, 62);
      setFill(pal.paper);
      star(0, 0, 40);
      break;
    }
    case "zebra": {
      for (let k = 0; k < 7; k++) {
        const x = -156 + k * 52;
        setFill(pal.main);
        c.beginPath();
        c.moveTo(x, -162);
        c.quadraticCurveTo(x + 30, -60, x - 6, 30);
        c.quadraticCurveTo(x - 30, 110, x + 8, 162);
        c.lineTo(x + 30, 162);
        c.quadraticCurveTo(x, 60, x + 26, -40);
        c.quadraticCurveTo(x + 44, -110, x + 26, -162);
        c.closePath(); c.fill();
      }
      setFill(pal.second);
      star(0, 0, 56);
      setFill(pal.third);
      star(0, 0, 37);
      break;
    }
    case "tiedye": {
      const cols = [pal.main, pal.second, pal.third, "#fde047", "#a855f7"];
      for (let k = 5; k >= 1; k--) {
        setFill(cols[k % cols.length] as string);
        c.beginPath();
        for (let a = 0; a <= Math.PI * 2 + 0.1; a += 0.2) {
          const rr = k * 32 + Math.sin(a * 5 + k * 1.7) * 10;
          const x = Math.cos(a) * rr, y = Math.sin(a) * rr * 0.94;
          if (a === 0) c.moveTo(x, y); else c.lineTo(x, y);
        }
        c.closePath(); c.fill();
      }
      setFill(pal.paper);
      star(0, 0, 42);
      break;
    }
    case "bricks": {
      setFill(pal.main);
      c.lineWidth = 10;
      for (let r = 0; r < 6; r++) {
        const y = -150 + r * 52;
        c.beginPath(); c.moveTo(-172, y); c.lineTo(172, y); c.stroke();
        for (let col = 0; col < 4; col++) {
          const x = -172 + col * 88 + (r % 2) * 44;
          c.beginPath(); c.moveTo(x, y); c.lineTo(x, y + 52); c.stroke();
        }
      }
      setFill(pal.paper);
      star(0, 4, 62);
      setFill(pal.second);
      star(0, 4, 43);
      break;
    }
    case "mesh": {
      // Honeycomb panel with a star at its heart.
      const hex = (x: number, y: number, r: number) => {
        c.beginPath();
        for (let k = 0; k < 6; k++) {
          const a = (k / 6) * Math.PI * 2 + Math.PI / 6;
          if (k === 0) c.moveTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
          else c.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
        }
        c.closePath();
      };
      setFill(pal.main);
      c.lineWidth = 7;
      for (let r = -2; r <= 2; r++) for (let col = -2; col <= 2; col++) {
        hex(col * 66 + (r % 2 ? 33 : 0), r * 58, 36);
        c.stroke();
      }
      setFill(pal.second);
      star(0, 0, 48);
      setFill(pal.paper);
      star(0, 0, 30);
      break;
    }
    case "carbon": {
      setFill(pal.main);
      for (let r = 0; r < 8; r++) for (let col = 0; col < 8; col++) {
        c.globalAlpha = (r + col) % 2 === 0 ? 0.8 : 0.35;
        c.save();
        c.translate(-140 + col * 40, -140 + r * 40);
        c.rotate(Math.PI / 4);
        c.fillRect(-17, -17, 34, 34);
        c.restore();
      }
      c.globalAlpha = 1;
      setFill(pal.second);
      star(0, 0, 58);
      setFill(pal.third);
      star(0, 0, 39);
      break;
    }
    case "flag": {
      for (let k = 0; k < 6; k++) {
        setFill(k % 2 === 0 ? pal.main : pal.paper);
        c.fillRect(-162, -132 + k * 44, 324, 44);
      }
      setFill(pal.second);
      c.fillRect(-162, -132, 150, 132);
      setFill(pal.paper);
      star(-87, -66, 42);
      setFill(pal.third);
      star(-87, -66, 26);
      break;
    }
    case "sash": {
      c.save();
      c.rotate(-0.62);
      setFill(pal.main);
      c.fillRect(-232, -58, 464, 116);
      c.globalAlpha = 0.55;
      c.fillRect(-232, 78, 464, 24);
      c.globalAlpha = 1;
      setFill(pal.second);
      for (const x of [-142, 0, 142]) star(x, 0, 37);
      c.restore();
      break;
    }
    case "hoops": {
      for (let r = 0; r < 3; r++) {
        const y = -118 + r * 104;
        setFill(r === 1 ? pal.second : pal.main);
        c.beginPath();
        c.moveTo(-170, y + 44);
        c.lineTo(0, y - 38);
        c.lineTo(170, y + 44);
        c.lineTo(170, y + 94);
        c.lineTo(0, y + 12);
        c.lineTo(-170, y + 94);
        c.closePath(); c.fill();
      }
      setFill(pal.paper);
      star(0, -8, 44);
      break;
    }
    case "stars": {
      setFill(pal.main);
      star(0, -20, 106);
      setFill(pal.second);
      star(0, -20, 68);
      setFill(pal.main);
      star(-130, 94, 40); star(130, 94, 40);
      star(-120, -120, 30); star(120, -120, 30);
      break;
    }
    case "stripe": {
      setFill(pal.main);
      c.fillRect(-172, -36, 344, 72);
      c.globalAlpha = 0.6;
      c.fillRect(-172, 54, 344, 20);
      c.fillRect(-172, -74, 344, 20);
      c.globalAlpha = 1;
      setFill(pal.paper);
      c.beginPath(); c.arc(0, 0, 52, 0, Math.PI * 2); c.fill();
      setFill(pal.second);
      star(0, 0, 40);
      break;
    }
    case "houndstooth": {
      for (let r = -2; r <= 2; r++) for (let col = -2; col <= 2; col++) {
        if ((r + col) % 2 !== 0) continue;
        setFill(pal.main);
        c.save();
        c.translate(col * 64, r * 64);
        c.rotate(Math.PI / 4);
        c.fillRect(-25, -25, 50, 50);
        c.restore();
        c.beginPath();
        c.moveTo(col * 64, r * 64 - 26);
        c.lineTo(col * 64 + 28, r * 64 + 10);
        c.lineTo(col * 64, r * 64 + 2);
        c.closePath(); c.fill();
      }
      setFill(pal.paper);
      star(0, 0, 52);
      setFill(pal.second);
      star(0, 0, 35);
      break;
    }
    case "kaiju": {
      // Kaiju head over a skyline: dorsal spikes, jaw, glowing eye.
      setFill(pal.second);
      for (const [x, h] of [[-150, 64], [-104, 96], [-58, 56], [58, 72], [104, 104], [148, 60]] as const) {
        c.fillRect(x - 19, 158 - h, 38, h);
      }
      setFill(pal.paper);
      for (const [x, y] of [[-104, 92], [104, 84], [-150, 118], [148, 122]] as const) {
        c.fillRect(x - 5, y, 10, 12);
      }
      setFill(pal.main);
      c.beginPath();
      c.moveTo(-118, 96);
      c.quadraticCurveTo(-132, -30, -66, -92);
      c.quadraticCurveTo(-6, -142, 62, -118);
      c.quadraticCurveTo(138, -92, 146, -28);
      c.quadraticCurveTo(150, 26, 104, 44);
      c.lineTo(118, 92);
      c.quadraticCurveTo(40, 122, -40, 112);
      c.quadraticCurveTo(-96, 108, -118, 96);
      c.closePath(); c.fill();
      setFill(pal.third);
      for (const [x, y, r] of [[-92, -78, 30], [-38, -122, 36], [26, -130, 32], [86, -104, 26]] as const) {
        c.beginPath();
        c.moveTo(x - r, y + 18); c.lineTo(x, y - r); c.lineTo(x + r, y + 18);
        c.closePath(); c.fill();
      }
      setFill(pal.paper);
      for (let k = 0; k < 6; k++) {
        const x = -72 + k * 30;
        c.beginPath();
        c.moveTo(x, 58); c.lineTo(x + 11, 58); c.lineTo(x + 5, 84);
        c.closePath(); c.fill();
      }
      setFill(pal.second);
      c.beginPath(); c.ellipse(58, -52, 17, 11, -0.35, 0, Math.PI * 2); c.fill();
      setFill(pal.ink);
      c.beginPath(); c.arc(62, -52, 5, 0, Math.PI * 2); c.fill();
      break;
    }
    case "rocket": {
      // Comet rocket: body, fins, window, flame, orbit ring.
      setFill(pal.third);
      star(-128, -118, 16); star(132, -84, 13); star(118, 118, 15);
      setFill(pal.main);
      c.save();
      c.rotate(0.6);
      c.beginPath(); c.ellipse(0, 26, 158, 40, 0, 0, Math.PI * 2);
      c.lineWidth = 11; c.stroke();
      c.restore();
      c.save();
      c.rotate(0.6);
      setFill(pal.paper);
      c.beginPath();
      c.moveTo(0, -158);
      c.quadraticCurveTo(52, -96, 46, -6);
      c.lineTo(46, 74);
      c.quadraticCurveTo(0, 96, -46, 74);
      c.lineTo(-46, -6);
      c.quadraticCurveTo(-52, -96, 0, -158);
      c.closePath(); c.fill();
      setFill(pal.main);
      c.beginPath();
      c.moveTo(0, -158);
      c.quadraticCurveTo(40, -108, 45, -58);
      c.lineTo(-45, -58);
      c.quadraticCurveTo(-40, -108, 0, -158);
      c.closePath(); c.fill();
      c.beginPath();
      c.moveTo(-46, 30); c.quadraticCurveTo(-104, 84, -96, 132);
      c.quadraticCurveTo(-62, 108, -46, 92);
      c.closePath(); c.fill();
      c.beginPath();
      c.moveTo(46, 30); c.quadraticCurveTo(104, 84, 96, 132);
      c.quadraticCurveTo(62, 108, 46, 92);
      c.closePath(); c.fill();
      setFill(pal.third);
      c.beginPath(); c.arc(0, -6, 27, 0, Math.PI * 2); c.fill();
      setFill(pal.paper);
      c.beginPath(); c.arc(-8, -14, 9, 0, Math.PI * 2); c.fill();
      setFill(pal.second);
      c.beginPath();
      c.moveTo(-26, 92); c.quadraticCurveTo(0, 176, 26, 92);
      c.quadraticCurveTo(0, 112, -26, 92);
      c.closePath(); c.fill();
      setFill(pal.third);
      c.beginPath();
      c.moveTo(-13, 96); c.quadraticCurveTo(0, 142, 13, 96);
      c.quadraticCurveTo(0, 108, -13, 96);
      c.closePath(); c.fill();
      c.restore();
      break;
    }
    case "crown": {
      setFill(pal.main);
      c.beginPath();
      c.moveTo(-138, 84);
      c.lineTo(-152, -84); c.lineTo(-62, -18); c.lineTo(0, -128);
      c.lineTo(62, -18); c.lineTo(152, -84); c.lineTo(138, 84);
      c.closePath(); c.fill();
      setFill(pal.second);
      for (const [x, y] of [[-152, -96], [0, -142], [152, -96]] as const) {
        c.beginPath(); c.arc(x, y, 21, 0, Math.PI * 2); c.fill();
      }
      c.beginPath(); c.roundRect(-138, 84, 276, 44, 14); c.fill();
      setFill(pal.third);
      c.beginPath(); c.arc(0, 30, 26, 0, Math.PI * 2); c.fill();
      setFill(pal.second);
      c.beginPath(); c.arc(-82, 44, 18, 0, Math.PI * 2); c.fill();
      c.beginPath(); c.arc(82, 44, 18, 0, Math.PI * 2); c.fill();
      setFill(pal.paper);
      star(0, 106, 17);
      star(-82, 106, 13); star(82, 106, 13);
      break;
    }
    case "anchor": {
      setFill(pal.second);
      c.lineWidth = 10;
      for (const y of [118, 148]) {
        c.beginPath();
        for (let x = -160; x <= 160; x += 16) c.lineTo(x, y + Math.sin(x / 30) * 8);
        c.stroke();
      }
      setFill(pal.main);
      c.lineWidth = 30;
      c.beginPath(); c.arc(0, -118, 34, 0, Math.PI * 2); c.stroke();
      c.lineWidth = 34;
      c.beginPath(); c.moveTo(0, -84); c.lineTo(0, 108); c.stroke();
      c.lineWidth = 26;
      c.beginPath(); c.moveTo(-84, -44); c.lineTo(84, -44); c.stroke();
      c.lineWidth = 32;
      c.beginPath(); c.arc(0, 6, 112, Math.PI * 0.08, Math.PI * 0.92); c.stroke();
      setFill(pal.main);
      for (const side of [-1, 1]) {
        c.beginPath();
        c.moveTo(side * 112, 20);
        c.lineTo(side * 152, -34);
        c.lineTo(side * 72, -22);
        c.closePath(); c.fill();
      }
      setFill(pal.third);
      star(0, -118, 18);
      break;
    }
    case "tiger": {
      // Tiger head: ears, face, stripes, muzzle.
      setFill(pal.main);
      for (const side of [-1, 1]) {
        c.beginPath(); c.arc(side * 96, -104, 42, 0, Math.PI * 2); c.fill();
        setFill(pal.third);
        c.beginPath(); c.arc(side * 96, -104, 21, 0, Math.PI * 2); c.fill();
        setFill(pal.main);
      }
      c.beginPath(); c.ellipse(0, 0, 132, 122, 0, 0, Math.PI * 2); c.fill();
      setFill(pal.third);
      c.beginPath(); c.ellipse(0, 62, 74, 52, 0, 0, Math.PI * 2); c.fill();
      setFill(pal.second);
      for (const [x, y, len, ang] of [
        [-118, -30, 52, 0.5], [-124, 22, 48, 0.15], [118, -30, 52, -0.5],
        [124, 22, 48, -0.15], [-44, -112, 44, 1.25], [0, -120, 48, Math.PI / 2],
        [44, -112, 44, 1.9],
      ] as const) {
        c.save(); c.translate(x, y); c.rotate(ang);
        c.beginPath();
        c.moveTo(0, -9); c.lineTo(len, 0); c.lineTo(0, 9);
        c.closePath(); c.fill();
        c.restore();
      }
      for (const side of [-1, 1]) {
        c.beginPath(); c.ellipse(side * 52, -26, 17, 12, side * -0.3, 0, Math.PI * 2); c.fill();
        setFill(pal.paper);
        c.beginPath(); c.arc(side * 57, -30, 5, 0, Math.PI * 2); c.fill();
        setFill(pal.second);
      }
      c.beginPath();
      c.moveTo(-20, 38); c.lineTo(20, 38); c.lineTo(0, 60);
      c.closePath(); c.fill();
      c.lineWidth = 8;
      c.beginPath(); c.moveTo(0, 60); c.lineTo(0, 76); c.stroke();
      c.beginPath(); c.arc(-22, 72, 22, 0.15 * Math.PI, 0.85 * Math.PI); c.stroke();
      c.beginPath(); c.arc(22, 72, 22, 0.15 * Math.PI, 0.85 * Math.PI); c.stroke();
      break;
    }
    default: {
      // uniform / pinstripe / plain / solid / trim / woodgrain:
      // crossed bats, gold star and a baseball — the Slugfest crest.
      setFill(pal.main);
      c.globalAlpha = 0.94;
      drawBatGlyph(c, -54, 18, 256, 0.62);
      drawBatGlyph(c, 54, 18, 256, -0.62);
      c.globalAlpha = 1;
      setFill(pal.second);
      star(0, -56, 68);
      setFill(pal.paper);
      star(0, -56, 44);
      drawBallGlyph(c, 0, 92, 36, pal.third);
      break;
    }
  }
  c.restore();
}

function stitchLine(
  c: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number,
  col: string,
) {
  c.save();
  c.strokeStyle = col;
  c.lineWidth = 4;
  c.setLineDash([13, 10]);
  c.beginPath(); c.moveTo(x1, y1); c.lineTo(x2, y2); c.stroke();
  c.restore();
}

/* ------------------------------------------------------------------ */
/* Flat-cutout outfit system (Animal Crossing style): every outfit  */
/* is one composed artwork painted across the whole cutout — front, */
/* back and sleeves for a jersey, front only for pants — never a    */
/* repeating tile and never the design's name printed on the cloth. */
/* The design speaks for itself. Five fabric materials texture the  */
/* artwork; the costume editor paints the same cutout template and  */
/* it wraps onto the garment exactly where it was drawn.            */
/* ------------------------------------------------------------------ */

export type FabricMaterial = "ribbed" | "mesh" | "satin" | "weave" | "quilted";
export const FABRIC_MATERIALS: { id: FabricMaterial; label: string }[] = [
  { id: "ribbed", label: "Ribbed knit" },
  { id: "mesh", label: "Sport mesh" },
  { id: "satin", label: "Satin sheen" },
  { id: "weave", label: "Cotton weave" },
  { id: "quilted", label: "Quilted stitch" },
];

export function materialForPattern(pattern: string): FabricMaterial {
  switch (pattern) {
    case "mesh": case "carbon": case "circuit": case "neon":
      return "mesh";
    case "gradient": case "sunburst": case "galaxy": case "planet":
    case "rocket": case "crown": case "frost":
      return "satin";
    case "plaid": case "argyle": case "houndstooth": case "camo":
    case "bamboo": case "leopard":
      return "weave";
    case "checker": case "bricks": case "polka": case "confetti":
      return "quilted";
    default:
      return "ribbed";
  }
}

/** Fabric surface over the artwork. Ribbed is the house cloth. */
function drawMaterial(
  c: CanvasRenderingContext2D, material: FabricMaterial,
  x0 = 0, y0 = 0, w = 1024, h = 1024,
) {
  c.save();
  c.beginPath(); c.rect(x0, y0, w, h); c.clip();
  if (material === "ribbed") {
    for (let x = x0; x < x0 + w; x += 9) {
      c.fillStyle = "rgba(10,18,40,0.07)";
      c.fillRect(x, y0, 3, h);
      c.fillStyle = "rgba(255,255,255,0.07)";
      c.fillRect(x + 4, y0, 2, h);
    }
  } else if (material === "mesh") {
    c.fillStyle = "rgba(10,18,40,0.16)";
    for (let y = y0 + 6; y < y0 + h; y += 15)
      for (let x = x0 + 6 + ((y / 15) % 2) * 7; x < x0 + w; x += 15) {
        c.beginPath(); c.arc(x, y, 2.6, 0, Math.PI * 2); c.fill();
      }
  } else if (material === "satin") {
    const g = c.createLinearGradient(x0, y0, x0 + w, y0 + h);
    g.addColorStop(0, "rgba(255,255,255,0.20)");
    g.addColorStop(0.32, "rgba(255,255,255,0.02)");
    g.addColorStop(0.55, "rgba(255,255,255,0.16)");
    g.addColorStop(0.78, "rgba(10,18,40,0.10)");
    g.addColorStop(1, "rgba(255,255,255,0.08)");
    c.fillStyle = g;
    c.fillRect(x0, y0, w, h);
  } else if (material === "weave") {
    c.fillStyle = "rgba(10,18,40,0.07)";
    for (let y = y0; y < y0 + h; y += 6) c.fillRect(x0, y, w, 2);
    c.fillStyle = "rgba(255,255,255,0.07)";
    for (let x = x0; x < x0 + w; x += 6) c.fillRect(x, y0, 2, h);
  } else {
    c.strokeStyle = "rgba(10,18,40,0.14)";
    c.lineWidth = 3;
    c.setLineDash([10, 8]);
    for (let d = -h; d < w + h; d += 92) {
      c.beginPath(); c.moveTo(x0 + d, y0); c.lineTo(x0 + d + h, y0 + h); c.stroke();
      c.beginPath(); c.moveTo(x0 + d + h, y0); c.lineTo(x0 + d, y0 + h); c.stroke();
    }
    c.setLineDash([]);
  }
  c.restore();
}

function seedFrom(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function seededRnd(seed: number): () => number {
  // mulberry32 — always in [0, 1). (An LCG with Math.imul and %
  // goes negative and produced negative arc radii.)
  let s = seed >>> 0 || 1;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Full-cutout scene behind the emblem: one placed composition per
 *  design family, seeded by the item so two designs that share a
 *  family in different colours still compose differently — no
 *  colour-swap repeats. Jersey scenes wrap front, sides and back;
 *  pants scenes are clipped to the front panel only. */
function drawScene(
  c: CanvasRenderingContext2D, pattern: string, base: string,
  accent: string, seed: number, kind: "jersey" | "pants",
) {
  const pal = motifPalette(pattern, base, accent);
  const rnd = seededRnd(seed);
  const flip = rnd() > 0.5 ? -1 : 1;
  c.save();
  if (kind === "pants") {
    // Front panel only: u 0.25–0.75 of the leg unwrap. The back of
    // the pants stays plain cloth — artwork never wraps round.
    c.beginPath(); c.rect(238, 0, 548, 1024); c.clip();
  }
  const fill = (col: string, alpha = 1) => {
    c.fillStyle = col; c.strokeStyle = col; c.globalAlpha = alpha;
  };
  switch (pattern) {
    case "waves": case "wavecrest": case "anchor": {
      fill(pal.second, 0.9);
      c.beginPath(); c.arc(512 + flip * 190, 215, 92, 0, Math.PI * 2); c.fill();
      fill(pal.third, 0.85);
      c.beginPath(); c.arc(512 + flip * 190, 215, 62, 0, Math.PI * 2); c.fill();
      for (let k = 0; k < 4; k++) {
        fill(k % 2 ? pal.third : pal.main, 0.5 + k * 0.13);
        c.beginPath();
        const yBase = 760 + k * 72;
        c.moveTo(-40, 1024);
        for (let x = -40; x <= 1064; x += 32)
          c.lineTo(x, yBase + Math.sin(x / 95 + k * 1.7 + seed % 5) * 30);
        c.lineTo(1064, 1024);
        c.closePath(); c.fill();
      }
      break;
    }
    case "flames": case "lava": {
      for (let k = 0; k < 3; k++) {
        fill(k === 0 ? pal.third : k === 1 ? pal.second : pal.main, 0.55 + k * 0.2);
        c.beginPath();
        c.moveTo(-40, 1024);
        const top = 880 - k * 105;
        for (let x = -40; x <= 1064; x += 46) {
          const spike = top - Math.abs(Math.sin(x / 71 + k * 2.3 + seed % 7)) * 150;
          c.quadraticCurveTo(x + 12, spike, x + 46, top + 26);
        }
        c.lineTo(1064, 1024);
        c.closePath(); c.fill();
      }
      break;
    }
    case "dragon": case "kaiju": {
      // Cloud spirals drifting across the cutout; kaiju adds a
      // city skyline silhouette along the hem.
      c.lineCap = "round";
      for (let i = 0; i < 9; i++) {
        const x = rnd() * 1024, y = 120 + rnd() * 620, r = 34 + rnd() * 58;
        fill(i % 2 ? pal.third : pal.second, 0.4);
        c.lineWidth = 13;
        c.beginPath(); c.arc(x, y, r, rnd() * 3, rnd() * 3 + 4.2); c.stroke();
        c.beginPath(); c.arc(x, y, r * 0.55, rnd() * 3, rnd() * 3 + 4.6); c.stroke();
      }
      if (pattern === "kaiju") {
        fill(pal.ink, 0.82);
        let x = -20;
        while (x < 1044) {
          const bw = 52 + rnd() * 70, bh = 90 + rnd() * 170;
          c.fillRect(x, 1024 - bh, bw, bh);
          x += bw + 6;
        }
        fill(pal.third, 0.95);
        for (let i = 0; i < 46; i++)
          c.fillRect(rnd() * 1024, 850 + rnd() * 150, 9, 12);
      }
      break;
    }
    case "planet": case "galaxy": case "rocket": {
      const g = c.createLinearGradient(0, 0, 0, 1024);
      g.addColorStop(0, "rgba(10,6,40,0.42)");
      g.addColorStop(0.6, "rgba(10,6,40,0.08)");
      g.addColorStop(1, "rgba(10,6,40,0.34)");
      c.globalAlpha = 1; c.fillStyle = g; c.fillRect(0, 0, 1024, 1024);
      for (let i = 0; i < 5; i++) {
        fill(i % 2 ? pal.second : pal.third, 0.2);
        c.beginPath();
        c.ellipse(rnd() * 1024, rnd() * 1024, 130 + rnd() * 190, 52 + rnd() * 80, rnd() * 3, 0, Math.PI * 2);
        c.fill();
      }
      for (let i = 0; i < 90; i++) {
        fill(pal.paper, 0.35 + rnd() * 0.6);
        const r = 2 + rnd() * 5;
        if (rnd() > 0.82) drawStar(c, rnd() * 1024, rnd() * 1024, r * 2.6);
        else { c.beginPath(); c.arc(rnd() * 1024, rnd() * 1024, r, 0, Math.PI * 2); c.fill(); }
      }
      break;
    }
    case "bamboo": {
      for (let i = 0; i < 11; i++) {
        const x = 30 + i * 96 + rnd() * 40;
        fill(i % 2 ? pal.main : pal.third, 0.5);
        c.fillRect(x - 13, -20, 26, 1064);
        fill(base, 0.85);
        for (let y = 90 + rnd() * 60; y < 1024; y += 190) c.fillRect(x - 13, y, 26, 9);
        fill(pal.second, 0.55);
        c.beginPath();
        c.ellipse(x + flip * 52, 140 + rnd() * 640, 56, 15, flip * -0.55, 0, Math.PI * 2);
        c.fill();
      }
      break;
    }
    case "bolt": case "lightning": case "neon": {
      fill(pal.second, 0.34);
      c.beginPath();
      c.moveTo(flip > 0 ? 0 : 1024, 0);
      c.lineTo(flip > 0 ? 640 : 384, 0);
      c.lineTo(flip > 0 ? 300 : 724, 1024);
      c.lineTo(flip > 0 ? 0 : 1024, 1024);
      c.closePath(); c.fill();
      fill(pal.third, 0.8);
      c.lineWidth = 9; c.lineCap = "round";
      for (let i = 0; i < 4; i++) {
        let x = 140 + rnd() * 740, y = 60 + rnd() * 200;
        c.beginPath(); c.moveTo(x, y);
        for (let k = 0; k < 4; k++) { x += (rnd() - 0.5) * 130; y += 130 + rnd() * 90; c.lineTo(x, y); }
        c.stroke();
      }
      break;
    }
    case "gradient": case "sunburst": case "crown": {
      const cx = 512 + flip * (60 + rnd() * 90), cy = 330 + rnd() * 120;
      fill(pal.second, 0.4);
      for (let i = 0; i < 16; i++) {
        c.save(); c.translate(cx, cy); c.rotate((i / 16) * Math.PI * 2 + seed % 3);
        c.beginPath();
        c.moveTo(-16, 0); c.lineTo(16, 0); c.lineTo(44, -760); c.lineTo(-44, -760);
        c.closePath(); c.fill();
        c.restore();
      }
      fill(pal.third, 0.75);
      c.beginPath(); c.arc(cx, cy, 128, 0, Math.PI * 2); c.fill();
      break;
    }
    case "checker": {
      // Race checks as a frame: top and bottom bands, not a tile.
      const sq = 86;
      for (let row = 0; row < 2; row++)
        for (let x = 0; x < 12; x++)
          if ((x + row) % 2 === 0) {
            fill(row ? pal.second : pal.main, 0.92);
            c.fillRect(x * sq, row * sq, sq, sq);
            c.fillRect(x * sq, 1024 - (row + 1) * sq, sq, sq);
          }
      break;
    }
    case "camo": case "leopard": {
      for (let i = 0; i < 42; i++) {
        const x = rnd() * 1024, y = rnd() * 1024;
        const r = 34 + rnd() * 88;
        fill(i % 3 === 0 ? pal.third : i % 3 === 1 ? pal.second : pal.main, 0.5);
        c.beginPath();
        for (let k = 0; k < 7; k++) {
          const a = (k / 7) * Math.PI * 2;
          const rr = r * (0.62 + rnd() * 0.55);
          const px = x + Math.cos(a) * rr, py = y + Math.sin(a) * rr * 0.72;
          if (k === 0) c.moveTo(px, py); else c.quadraticCurveTo(x, y, px, py);
        }
        c.closePath(); c.fill();
      }
      break;
    }
    case "polka": case "confetti": {
      for (let i = 0; i < 40; i++) {
        const x = rnd() * 1024, y = rnd() * 1024, r = 15 + rnd() * 44;
        fill(i % 3 === 0 ? pal.third : i % 3 === 1 ? pal.second : pal.main, 0.62);
        if (pattern === "polka") {
          c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fill();
        } else {
          c.save(); c.translate(x, y); c.rotate(rnd() * 3);
          c.fillRect(-r, -r * 0.32, r * 2, r * 0.64);
          c.restore();
        }
      }
      break;
    }
    case "argyle": case "plaid": case "houndstooth": {
      fill(pal.second, 0.34);
      for (let d = -1024; d < 2048; d += 170) {
        c.save(); c.translate(d, 0); c.rotate(0.62);
        c.fillRect(-34, -300, 68, 1700);
        c.restore();
        c.save(); c.translate(d, 0); c.rotate(-0.62);
        fill(pal.third, 0.26);
        c.fillRect(-22, -300, 44, 1700);
        c.restore();
        fill(pal.second, 0.34);
      }
      break;
    }
    case "zebra": case "tiger": {
      for (let i = 0; i < 13; i++) {
        const y = 30 + i * 82 + rnd() * 30;
        const len = 240 + rnd() * 330;
        fill(i % 2 ? pal.second : pal.main, 0.66);
        for (const side of [-1, 1]) {
          c.beginPath();
          const x0 = side < 0 ? -20 : 1044;
          c.moveTo(x0, y - 21);
          c.quadraticCurveTo(x0 - side * len * 0.55, y + 8, x0 - side * len, y + 30);
          c.quadraticCurveTo(x0 - side * len * 0.5, y + 30, x0, y + 24);
          c.closePath(); c.fill();
        }
      }
      break;
    }
    case "circuit": case "mesh": case "carbon": {
      c.lineCap = "round";
      for (let i = 0; i < 17; i++) {
        let x = rnd() * 1024, y = rnd() * 1024;
        fill(i % 2 ? pal.third : pal.main, 0.55);
        c.lineWidth = 7;
        c.beginPath(); c.moveTo(x, y);
        for (let k = 0; k < 4; k++) {
          if (rnd() > 0.5) x += (rnd() - 0.5) * 360; else y += (rnd() - 0.5) * 360;
          c.lineTo(x, y);
        }
        c.stroke();
        c.beginPath(); c.arc(x, y, 13, 0, Math.PI * 2); c.fill();
      }
      break;
    }
    case "tiedye": {
      const cx = 512 + flip * 130, cy = 470 + rnd() * 140;
      for (let r = 660; r > 60; r -= 74) {
        fill(r % 148 < 74 ? pal.second : pal.third, 0.34);
        c.beginPath();
        for (let k = 0; k <= 26; k++) {
          const a = (k / 26) * Math.PI * 2;
          const rr = r + Math.sin(a * 5 + seed % 6) * 26;
          const px = cx + Math.cos(a) * rr, py = cy + Math.sin(a) * rr;
          if (k === 0) c.moveTo(px, py); else c.lineTo(px, py);
        }
        c.closePath(); c.fill();
      }
      break;
    }
    case "bricks": {
      const bh = 74, bw = 196;
      for (let row = 0; row < 8; row++) {
        const y = 1024 - (row + 1) * bh;
        for (let x = -bw; x < 1024 + bw; x += bw) {
          fill((row + Math.round(x / bw)) % 2 ? pal.second : pal.main, 0.4);
          c.fillRect(x + (row % 2) * bw * 0.5 + 5, y + 5, bw - 10, bh - 10);
        }
      }
      break;
    }
    case "frost": {
      c.lineCap = "round";
      for (let i = 0; i < 26; i++) {
        const x = rnd() * 1024, y = rnd() * 1024, r = 26 + rnd() * 64;
        fill(i % 2 ? pal.paper : pal.third, 0.55);
        c.lineWidth = 6;
        for (let k = 0; k < 6; k++) {
          const a = (k / 6) * Math.PI * 2 + rnd() * 0.4;
          c.beginPath(); c.moveTo(x, y);
          c.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
          c.stroke();
        }
      }
      break;
    }
    case "flag": {
      for (let i = 0; i < 5; i++) {
        fill(i % 2 ? pal.paper : pal.second, 0.8);
        c.fillRect(0, 700 + i * 66, 1024, 66);
      }
      fill(pal.main, 0.92);
      c.fillRect(300, 96, 424, 250);
      fill(pal.paper, 0.95);
      for (let row = 0; row < 4; row++)
        for (let col = 0; col < 6; col++)
          drawStar(c, 345 + col * 68, 140 + row * 58, 17);
      break;
    }
    case "sash": {
      c.save();
      c.translate(512, 512); c.rotate(flip * -0.58);
      fill(pal.main, 0.94);
      c.fillRect(-820, -104, 1640, 208);
      fill(pal.second, 0.9);
      c.fillRect(-820, 126, 1640, 34);
      fill(pal.paper, 0.95);
      for (let x = -640; x <= 640; x += 160) drawStar(c, x, 0, 44);
      c.restore();
      break;
    }
    case "hoops": {
      for (let k = 0; k < 4; k++) {
        const y = 190 + k * 215 + rnd() * 26;
        fill(k % 2 ? pal.second : pal.main, 0.88);
        c.beginPath();
        c.moveTo(-20, y);
        for (let x = -20; x <= 1044; x += 128)
          c.lineTo(x, y + ((x / 128) % 2 === 0 ? 0 : 52));
        for (let x = 1044; x >= -20; x -= 128)
          c.lineTo(x, y + 78 + ((x / 128) % 2 === 0 ? 0 : 52));
        c.closePath(); c.fill();
      }
      break;
    }
    case "stars": case "stripe": {
      fill(pal.second, 0.5);
      c.save();
      c.translate(512, 512); c.rotate(flip * 0.5);
      c.fillRect(-820, -70, 1640, 140);
      c.restore();
      for (let i = 0; i < 22; i++) {
        fill(i % 2 ? pal.third : pal.main, 0.5 + rnd() * 0.45);
        drawStar(c, rnd() * 1024, rnd() * 1024, 17 + rnd() * 42);
      }
      break;
    }
    default: {
      // uniform / pinstripe / plain / solid / trim / woodgrain:
      // whisper pinlines and one diagonal panel, seeded per item.
      fill(pal.main, 0.16);
      for (let x = 26; x < 1024; x += 54) c.fillRect(x, 0, 4, 1024);
      fill(pal.second, 0.2);
      c.beginPath();
      if (flip > 0) { c.moveTo(0, 1024); c.lineTo(430, 1024); c.lineTo(0, 560); }
      else { c.moveTo(1024, 1024); c.lineTo(594, 1024); c.lineTo(1024, 560); }
      c.closePath(); c.fill();
      break;
    }
  }
  c.globalAlpha = 1;
  c.restore();
}

/* ---------------- costume editor design ---------------- */
/* The editor paints a flat cutout template: left half is the back
 * panel, right half the front panel (pants: front only, the back
 * half stays plain). Strokes and motif stamps are stored in
 * template coordinates and wrapped onto the garment UVs exactly
 * where they were drawn — front centre, back at the seam. */

export interface CustomStroke {
  color: string;
  /** Brush width in template units (0..1 of the template width). */
  size: number;
  points: [number, number][];
}
export interface CustomStamp {
  motif: string;
  x: number;
  y: number;
  scale: number;
  color: string;
}
export interface CustomDesign {
  v: 1;
  base: string;
  accent: string;
  material: FabricMaterial;
  frontFill?: string;
  backFill?: string;
  strokes: CustomStroke[];
  stamps: CustomStamp[];
}

export const CUSTOM_MOTIFS = [
  "stars", "wavecrest", "dragon", "planet", "bamboo", "bolt",
  "kaiju", "rocket", "crown", "anchor", "tiger", "flames", "frost",
] as const;

const HEX = /^#[0-9a-fA-F]{6}$/;
export function parseCustomDesign(raw: string | undefined | null): CustomDesign | null {
  if (!raw) return null;
  try {
    const d = JSON.parse(raw) as Partial<CustomDesign>;
    if (d.v !== 1 || !HEX.test(d.base ?? "") || !HEX.test(d.accent ?? "")) return null;
    const material = FABRIC_MATERIALS.some((m) => m.id === d.material)
      ? d.material as FabricMaterial : "ribbed";
    const strokes = (Array.isArray(d.strokes) ? d.strokes : [])
      .slice(0, 240)
      .filter((s) => s && HEX.test(s.color ?? "") && Array.isArray(s.points))
      .map((s) => ({
        color: s.color as string,
        size: Math.max(0.004, Math.min(0.09, Number(s.size) || 0.02)),
        points: (s.points as [number, number][]).slice(0, 400)
          .filter((p) => Array.isArray(p) && p.length === 2)
          .map((p) => [
            Math.max(0, Math.min(1, Number(p[0]) || 0)),
            Math.max(0, Math.min(1, Number(p[1]) || 0)),
          ] as [number, number]),
      }))
      .filter((s) => s.points.length > 0);
    const stamps = (Array.isArray(d.stamps) ? d.stamps : [])
      .slice(0, 40)
      .filter((s) => s && (CUSTOM_MOTIFS as readonly string[]).includes(s.motif ?? ""))
      .map((s) => ({
        motif: s.motif as string,
        x: Math.max(0, Math.min(1, Number(s.x) || 0.5)),
        y: Math.max(0, Math.min(1, Number(s.y) || 0.5)),
        scale: Math.max(0.1, Math.min(1.4, Number(s.scale) || 0.5)),
        color: HEX.test(s.color ?? "") ? s.color as string : d.accent as string,
      }));
    return {
      v: 1,
      base: d.base as string,
      accent: d.accent as string,
      material,
      frontFill: HEX.test(d.frontFill ?? "") ? d.frontFill : undefined,
      backFill: HEX.test(d.backFill ?? "") ? d.backFill : undefined,
      strokes,
      stamps,
    };
  } catch {
    return null;
  }
}

/** Paint the flat cutout template (back left, front right) at any
 *  size. The editor shows this; the garment wraps it. */
export function drawCustomTemplate(
  c: CanvasRenderingContext2D, design: CustomDesign,
  kind: "jersey" | "pants", w: number, h: number,
) {
  c.save();
  c.fillStyle = design.base;
  c.fillRect(0, 0, w, h);
  if (design.backFill && kind === "jersey") {
    c.fillStyle = design.backFill;
    c.fillRect(0, 0, w / 2, h);
  }
  if (design.frontFill) {
    c.fillStyle = design.frontFill;
    c.fillRect(w / 2, 0, w / 2, h);
  }
  c.lineCap = "round";
  c.lineJoin = "round";
  for (const stroke of design.strokes) {
    c.strokeStyle = stroke.color;
    c.fillStyle = stroke.color;
    c.lineWidth = Math.max(1.5, stroke.size * w);
    const pts = stroke.points;
    if (pts.length === 1) {
      const p = pts[0] as [number, number];
      c.beginPath();
      c.arc(p[0] * w, p[1] * h, c.lineWidth / 2, 0, Math.PI * 2);
      c.fill();
      continue;
    }
    c.beginPath();
    pts.forEach((p, i) => {
      if (i === 0) c.moveTo(p[0] * w, p[1] * h);
      else c.lineTo(p[0] * w, p[1] * h);
    });
    c.stroke();
  }
  for (const stamp of design.stamps) {
    drawMotif(c, stamp.motif, stamp.x * w, stamp.y * h,
      stamp.scale * (w / 1024) * 1.6, design.base, stamp.color);
  }
  c.restore();
}

/** Wrap a painted cutout onto the garment UV canvas: front panel
 *  to the front centre, back panel split across the back seam.
 *  Pants wrap the front only — the back stays plain base cloth. */
function drawCustomOnGarment(
  c: CanvasRenderingContext2D, design: CustomDesign,
  kind: "jersey" | "pants",
) {
  const tpl = document.createElement("canvas");
  tpl.width = 1024; tpl.height = 1024;
  const tc = tpl.getContext("2d");
  if (!tc) return;
  drawCustomTemplate(tc, design, kind, 1024, 1024);
  // Front half of the template -> front centre of the unwrap.
  c.drawImage(tpl, 512, 0, 512, 1024, 256, 0, 512, 1024);
  if (kind === "jersey") {
    // Back half -> both sides of the back seam (u 0.75–1.25).
    c.drawImage(tpl, 0, 0, 512, 1024, 768, 0, 512, 1024);
    c.drawImage(tpl, 0, 0, 512, 1024, -256, 0, 512, 1024);
  }
}

/** Sleeve artwork: one emblem on the cloth with a cuff band and
 *  the fabric material — a designed sleeve, not a repeating tile. */
export function sleeveTexture(
  pattern: string, base: string, accent: string, seedText: string,
): THREE.CanvasTexture {
  const tex = canvasTexture(512, 512, (c) => {
    c.fillStyle = base;
    c.fillRect(0, 0, 512, 512);
    drawScene(c, pattern, base, accent, seedFrom(seedText), "jersey");
    drawMotif(c, pattern, 256, 238, 0.52, base, accent);
    drawMaterial(c, materialForPattern(pattern), 0, 0, 512, 512);
    c.fillStyle = accent;
    c.fillRect(0, 452, 512, 60);
    c.fillStyle = "rgba(255,255,255,0.85)";
    c.fillRect(0, 438, 512, 7);
  });
  tex.wrapS = THREE.RepeatWrapping;
  return tex;
}

export function garmentTexture(print: GarmentPrint): THREE.CanvasTexture {
  const { kind, pattern, designName } = print;
  const custom = print.custom ?? null;
  const base = custom?.base ?? print.base;
  const accent = custom?.accent ?? print.accent;
  const material = custom?.material ?? materialForPattern(pattern);
  const seed = seedFrom(`${designName}|${pattern}|${base}|${accent}`);
  const rnd = seededRnd(seed);
  const tex = canvasTexture(1024, 1024, (c) => {
    const pal = motifPalette(pattern, base, accent);
    const printCol = printColors(base, accent);
    c.fillStyle = base;
    c.fillRect(0, 0, 1024, 1024);

    // The artwork fills the whole cutout: a composed scene across
    // front, sides and back (jersey) or the front panel only
    // (pants — the back stays plain), or the player's own painted
    // cutout from the costume editor. No repeating tile, and the
    // design's name is never printed on the cloth.
    if (custom) {
      drawCustomOnGarment(c, custom, kind);
    } else {
      drawScene(c, pattern, base, accent, seed, kind);
    }

    if (kind === "jersey") {
      // Side panels: three cuts, seeded per design so same-family
      // designs do not compose identically. Panels sit clear of
      // the chest emblem (which spans roughly x 330–694).
      const panelStyle = custom ? 2 : Math.floor(rnd() * 3);
      if (panelStyle === 0) {
        c.fillStyle = accent;
        c.globalAlpha = 0.92;
        c.fillRect(228, 0, 56, 1024);
        c.fillRect(740, 0, 56, 1024);
        c.globalAlpha = 1;
        c.fillStyle = "rgba(255,255,255,0.75)";
        c.fillRect(222, 0, 5, 1024);
        c.fillRect(286, 0, 5, 1024);
        c.fillRect(734, 0, 5, 1024);
        c.fillRect(798, 0, 5, 1024);
        c.fillStyle = printColors(accent, base).fill;
        drawStar(c, 256, 560, 24);
        drawStar(c, 768, 560, 24);
      } else if (panelStyle === 1) {
        c.fillStyle = accent;
        c.globalAlpha = 0.9;
        for (const side of [-1, 1]) {
          const cx = side < 0 ? 256 : 768;
          c.beginPath();
          c.moveTo(cx - 44, 0);
          c.lineTo(cx + 44, 0);
          c.lineTo(cx + side * 6, 1024);
          c.lineTo(cx - side * 82, 1024);
          c.closePath(); c.fill();
        }
        c.globalAlpha = 1;
      } else {
        c.fillStyle = accent;
        c.globalAlpha = 0.85;
        c.fillRect(246, 0, 12, 1024);
        c.fillRect(766, 0, 12, 1024);
        c.globalAlpha = 1;
      }
      // Button placket down the chest, clear of the emblem.
      stitchLine(c, 512, 118, 512, 330, printCol.fill);
      stitchLine(c, 512, 800, 512, 946, printCol.fill);
      c.fillStyle = printCol.fill;
      for (const y of [180, 258]) {
        c.beginPath(); c.arc(512, y, 9, 0, Math.PI * 2); c.fill();
      }
      if (!custom) {
        // Big chest emblem, composition seeded per design: offset,
        // scale and facing vary so colour-swap siblings differ.
        const mx = 512 + (rnd() - 0.5) * 64;
        const my = 592 + (rnd() - 0.5) * 44;
        const ms = 0.84 + rnd() * 0.14;
        c.save();
        if (rnd() > 0.5) {
          c.translate(mx * 2, 0);
          c.scale(-1, 1);
        }
        drawMotif(c, pattern, mx, my, ms, base, accent);
        c.restore();
        // Small emblem high on the back, clear of the nameplate.
        drawMotif(c, pattern, 0, 158, 0.3, base, accent);
        drawMotif(c, pattern, 1024, 158, 0.3, base, accent);
      }
      // Fabric material over the artwork, under the print.
      drawMaterial(c, material);
      // Small front number, left chest; sponsor print, right
      // chest. Both clear of the emblem below them.
      if (print.number) {
        straightText(c, print.number, 392, 262, 80, 116, printCol.fill, printCol.outline);
      }
      if (print.sponsor) {
        c.save();
        c.translate(636, 262);
        c.fillStyle = "rgba(255,255,255,0.94)";
        c.beginPath();
        c.roundRect(-56, -44, 112, 88, 15);
        c.fill();
        drawBrandMark(c, print.sponsor, 0, -9, 50);
        c.fillStyle = print.sponsor.bg;
        c.font = "800 18px ui-rounded, system-ui, sans-serif";
        c.textAlign = "center";
        c.textBaseline = "middle";
        c.fillText(print.sponsor.name.toUpperCase(), 0, 29);
        c.restore();
      }
      // Back: nameplate arched over a huge number, printed into
      // the cloth at the seam (both canvas edges, seamless wrap).
      for (const cx of [0, 1024]) {
        if (print.nameplate) {
          archedText(c, print.nameplate, cx, 336, 560, 330, printCol.fill, printCol.outline);
        }
        if (print.number) {
          c.font = "900 352px ui-rounded, \"SF Pro Rounded\", system-ui, sans-serif";
          c.textAlign = "center";
          c.textBaseline = "middle";
          c.lineJoin = "round";
          c.lineWidth = 44;
          c.strokeStyle = printCol.outline;
          c.strokeText(print.number, cx, 632);
          c.lineWidth = 20;
          c.strokeStyle = pal.second;
          c.strokeText(print.number, cx, 632);
          c.fillStyle = printCol.fill;
          c.fillText(print.number, cx, 632);
        }
      }
      // Collar V insert, collar band and hem band with stitching.
      c.fillStyle = accent;
      c.beginPath();
      c.moveTo(452, 44); c.lineTo(572, 44); c.lineTo(512, 142);
      c.closePath(); c.fill();
      c.fillRect(0, 0, 1024, 48);
      c.fillStyle = "rgba(255,255,255,0.85)";
      c.fillRect(0, 54, 1024, 8);
      c.fillStyle = accent;
      c.fillRect(0, 964, 1024, 60);
      c.fillStyle = "rgba(255,255,255,0.85)";
      c.fillRect(0, 948, 1024, 8);
      stitchLine(c, 0, 936, 1024, 936, "rgba(255,255,255,0.65)");
    } else {
      // Pants QA rule: artwork on the FRONT only. Scene and emblem
      // live on the front panel; the back is plain cloth with
      // construction trim (waistband, cuff) and nothing else. No
      // design name anywhere, nothing overlapping the fly or the
      // side stripes.
      if (!custom) {
        const mx = 512 + (rnd() - 0.5) * 36;
        drawMotif(c, pattern, mx, 548, 0.44, base, accent);
      }
      drawMaterial(c, material);
      // Waistband with belt loops.
      c.fillStyle = accent;
      c.fillRect(0, 0, 1024, 72);
      c.fillStyle = "rgba(255,255,255,0.8)";
      c.fillRect(0, 78, 1024, 8);
      c.fillStyle = accent;
      for (const x of [96, 256, 416, 512, 608, 768, 928]) {
        c.fillRect(x - 13, 0, 26, 94);
      }
      stitchLine(c, 0, 104, 1024, 104, printCol.fill);
      // Fly stitching at the front centre, clear of the emblem.
      stitchLine(c, 512, 96, 512, 300, printCol.fill);
      // Plain side stripes (trim, not artwork).
      c.fillStyle = accent;
      c.fillRect(238, 96, 36, 928);
      c.fillRect(750, 96, 36, 928);
      c.fillStyle = "rgba(255,255,255,0.75)";
      c.fillRect(232, 96, 5, 928);
      c.fillRect(276, 96, 5, 928);
      c.fillRect(744, 96, 5, 928);
      c.fillRect(788, 96, 5, 928);
      // Cuff band.
      c.fillStyle = accent;
      c.fillRect(0, 950, 1024, 74);
      c.fillStyle = "rgba(255,255,255,0.85)";
      c.fillRect(0, 934, 1024, 8);
      stitchLine(c, 0, 922, 1024, 922, "rgba(255,255,255,0.65)");
    }
    // Cloth shading: light at the front, falling off to the sides.
    const shade = c.createLinearGradient(0, 0, 1024, 0);
    shade.addColorStop(0, "rgba(10,18,40,0.13)");
    shade.addColorStop(0.25, "rgba(10,18,40,0.03)");
    shade.addColorStop(0.5, "rgba(255,255,255,0.08)");
    shade.addColorStop(0.75, "rgba(10,18,40,0.03)");
    shade.addColorStop(1, "rgba(10,18,40,0.13)");
    c.fillStyle = shade;
    c.fillRect(0, 0, 1024, 1024);
  });
  tex.wrapS = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

/** Bat barrel artwork: full-barrel scene bands and the design's
 *  emblem large on both faces — no name printed on the barrel.
 *  Accent rings and a wrapped handle section. Lathe UVs: u around
 *  the barrel, v along the profile (canvas top = barrel tip). */
export function batTexture(print: {
  pattern: string; base: string; accent: string; designName: string;
  sponsor?: Brand | null;
}): THREE.CanvasTexture {
  const { pattern, base, accent, designName } = print;
  const tex = canvasTexture(1024, 512, (c) => {
    const pal = motifPalette(pattern, base, accent);
    // Barrel base with a lengthwise sheen.
    const g = c.createLinearGradient(0, 0, 0, 340);
    g.addColorStop(0, base);
    g.addColorStop(0.55, base);
    g.addColorStop(1, mixHex(base.startsWith("#") ? base : "#8a5a2b", "#000000", 0.22));
    c.fillStyle = g;
    c.fillRect(0, 0, 1024, 340);
    if (pattern === "woodgrain") {
      c.strokeStyle = accent;
      let seed = 17;
      const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
      for (let i = 0; i < 42; i++) {
        c.globalAlpha = 0.14 + rnd() * 0.26;
        c.lineWidth = 2 + rnd() * 4;
        const x = rnd() * 1024;
        c.beginPath();
        c.moveTo(x, 0);
        c.bezierCurveTo(x + 14, 120, x - 14, 240, x + 6, 340);
        c.stroke();
      }
      c.globalAlpha = 1;
    }
    // Full barrel artwork: diagonal scene bands seeded per design
    // (never the design's name — the artwork speaks for itself),
    // with the emblem large on both faces near the tip.
    const batRnd = seededRnd(seedFrom(`${designName}|${pattern}|${base}`));
    c.save();
    c.beginPath(); c.rect(0, 0, 1024, 340); c.clip();
    for (let i = 0; i < 5; i++) {
      c.fillStyle = i % 2 ? pal.second : pal.third;
      c.globalAlpha = 0.28 + batRnd() * 0.2;
      c.save();
      c.translate(batRnd() * 1024, 170);
      c.rotate(0.7 + batRnd() * 0.5);
      c.fillRect(-46, -420, 92, 840);
      c.restore();
    }
    c.globalAlpha = 1;
    c.restore();
    drawMotif(c, pattern, 256, 152, 0.66, base, accent);
    drawMotif(c, pattern, 768, 152, 0.66, base, accent);
    // Sponsor branding on the quarter face, if signed.
    if (print.sponsor) {
      c.save();
      c.translate(512, 170);
      c.rotate(-Math.PI / 2);
      const brand = print.sponsor;
      c.fillStyle = brand.bg;
      c.beginPath(); c.roundRect(-128, -46, 256, 92, 16); c.fill();
      c.strokeStyle = brand.accent;
      c.lineWidth = 5;
      c.beginPath(); c.roundRect(-120, -38, 240, 76, 12); c.stroke();
      drawBrandMark(c, brand, -76, 0, 34);
      c.fillStyle = brand.fg;
      c.font = "900 40px ui-rounded, system-ui, sans-serif";
      c.textAlign = "left";
      c.textBaseline = "middle";
      c.fillText(brand.name.toUpperCase(), -30, 2);
      c.restore();
    }
    // Accent rings: tip ring + barrel-to-handle band.
    c.fillStyle = accent;
    c.fillRect(0, 14, 1024, 12);
    c.fillStyle = pal.second;
    c.fillRect(0, 30, 1024, 6);
    c.fillStyle = accent;
    c.fillRect(0, 322, 1024, 18);
    // Handle section: darker wrap with grip rings (the tape sleeve
    // covers most of this; the knob end still shows the design).
    c.fillStyle = mixHex(accent.startsWith("#") ? accent : "#5a3a22", "#000000", 0.3);
    c.fillRect(0, 340, 1024, 172);
    c.globalAlpha = 0.35;
    c.fillStyle = "#ffffff";
    for (let y = 356; y < 512; y += 26) c.fillRect(0, y, 1024, 5);
    c.globalAlpha = 1;
  });
  tex.wrapS = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

export function drawBrandPanel(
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

