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


/* Chibi face expressions, painted per face item onto a curved
 * transparent plane over the procedural skull (see faceTexture):
 * big glossy eyes, blush, small mouth — whimsical-render cute. */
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

/** Painted chibi face on a transparent curved plane over the skull:
 *  big glossy eyes low on the face, strong blush, small mouth —
 *  the whimsical-render look. One texture per expression item. */
export function faceTexture(faceId: string, skin: string, hairColor: string): THREE.CanvasTexture {
  const o = FACE_EXPRS[faceId] ?? FACE_EXPRS["face-calm"] as FaceExpr;
  const tex = canvasTexture(512, 512, (c) => {
    c.clearRect(0, 0, 512, 512);
    const cx = 256;
    const eyeY = 238;
    const eyeDX = 70;
    const mouthY = 372;
    const lip = mixHex(skin, "#9c4638", 0.62);
    const lipDark = mixHex(skin, "#6e2f26", 0.72);
    if (o.stubble) {
      c.fillStyle = "rgba(35,24,16,0.28)";
      c.beginPath();
      c.ellipse(cx, 408, 104, 72, 0, 0.12 * Math.PI, 0.88 * Math.PI);
      c.ellipse(cx, 382, 80, 46, 0, 0.88 * Math.PI, 0.12 * Math.PI, true);
      c.fill();
    }
    // Blush on every face, stronger on cheeky/starstruck.
    for (const side of [-1, 1]) {
      const cheek = c.createRadialGradient(cx + side * 138, 322, 4, cx + side * 138, 322, 62);
      cheek.addColorStop(0, o.cheeks ? "rgba(235,105,85,0.28)" : "rgba(235,125,95,0.12)");
      cheek.addColorStop(1, "rgba(235,125,95,0)");
      c.fillStyle = cheek;
      c.fillRect(cx + side * 138 - 66, 256, 132, 132);
    }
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
        const h = o.eye === "narrow" ? 27 : o.eye === "wide" ? 48 : 40;
        const w = 34;
        c.beginPath();
        c.ellipse(ex, eyeY, w, h, 0, 0, Math.PI * 2);
        c.fillStyle = "#fffaf2";
        c.fill();
        c.save();
        c.clip();
        const iris = c.createRadialGradient(ex, eyeY + 6, 6, ex, eyeY + 6, 40);
        iris.addColorStop(0, "#5a3a20");
        iris.addColorStop(0.55, "#33200f");
        iris.addColorStop(1, "#160d06");
        c.fillStyle = iris;
        c.beginPath(); c.ellipse(ex, eyeY + 4, 23, h * 0.82, 0, 0, Math.PI * 2); c.fill();
        c.fillStyle = "#0b0603";
        c.beginPath(); c.ellipse(ex, eyeY + 4, 11.5, h * 0.46, 0, 0, Math.PI * 2); c.fill();
        c.fillStyle = "rgba(255,255,255,0.98)";
        c.beginPath(); c.arc(ex + 8, eyeY - h * 0.34, 7, 0, Math.PI * 2); c.fill();
        c.fillStyle = "rgba(255,255,255,0.8)";
        c.beginPath(); c.arc(ex - 12, eyeY + h * 0.34, 5.5, 0, Math.PI * 2); c.fill();
        if (o.star) {
          c.fillStyle = "#f5b301";
          c.beginPath();
          for (let k = 0; k < 10; k++) {
            const r = k % 2 === 0 ? 11 : 5;
            const a = (k / 10) * Math.PI * 2 - Math.PI / 2;
            const px = ex - 9 + Math.cos(a) * r;
            const py = eyeY + 12 + Math.sin(a) * r;
            if (k === 0) c.moveTo(px, py); else c.lineTo(px, py);
          }
          c.closePath(); c.fill();
        }
        // Upper-lid shadow.
        c.fillStyle = "rgba(90,55,35,0.20)";
        c.fillRect(ex - w, eyeY - h, w * 2, h * 0.42);
        c.restore();
        // Thick upper lash + flick.
        c.strokeStyle = "rgba(35,22,15,0.95)";
        c.lineWidth = 7;
        c.lineCap = "round";
        c.beginPath();
        c.ellipse(ex, eyeY, w, h, 0, Math.PI * 1.08, Math.PI * 1.92);
        c.stroke();
        c.lineWidth = 7;
        c.beginPath();
        c.moveTo(ex + side * w * 0.92, eyeY - h * 0.42);
        c.lineTo(ex + side * (w + 8), eyeY - h * 0.58);
        c.stroke();
      }
      // Brow, angle per expression.
      const browY = eyeY - (o.brow === "up" ? 76 : o.brow === "angry" ? 62 : 68);
      const tilt = o.brow === "angry" ? side * 16 : o.brow === "soft" ? side * -6 : side * 3;
      c.fillStyle = mixHex(hairColor.startsWith("#") ? hairColor : "#1c1c22", skin, 0.1);
      c.beginPath();
      c.moveTo(ex - side * 48, browY + tilt);
      c.quadraticCurveTo(ex - side * 8, browY - 14 + tilt * 0.4, ex + side * 52, browY + 4 - tilt * 0.3);
      c.quadraticCurveTo(ex + side * 12, browY + 13, ex - side * 44, browY + 14 + tilt);
      c.closePath();
      c.fill();
    }
    // Tiny nose shadow under the nose bump.
    c.fillStyle = "rgba(80,45,25,0.20)";
    c.beginPath(); c.ellipse(cx, 322, 17, 6, 0, 0, Math.PI * 2); c.fill();
    // Mouth per expression — small and cute.
    const lipShape = (smile: number) => {
      c.fillStyle = lip;
      c.beginPath();
      c.moveTo(cx - 34, mouthY - smile * 9);
      c.quadraticCurveTo(cx, mouthY - 12, cx + 34, mouthY - smile * 9);
      c.quadraticCurveTo(cx + 20, mouthY + 15, cx, mouthY + 16);
      c.quadraticCurveTo(cx - 20, mouthY + 15, cx - 34, mouthY - smile * 9);
      c.fill();
      c.strokeStyle = lipDark;
      c.lineWidth = 4;
      c.beginPath();
      c.moveTo(cx - 34, mouthY - smile * 9);
      c.quadraticCurveTo(cx, mouthY + 4 - smile * 6, cx + 34, mouthY - smile * 9);
      c.stroke();
    };
    if (o.mouth === "grin") {
      c.fillStyle = "#fffaf0";
      c.beginPath();
      c.moveTo(cx - 36, mouthY - 8);
      c.quadraticCurveTo(cx, mouthY + 30, cx + 36, mouthY - 8);
      c.quadraticCurveTo(cx, mouthY + 4, cx - 36, mouthY - 8);
      c.fill();
      c.strokeStyle = lipDark;
      c.lineWidth = 6;
      c.lineCap = "round";
      c.beginPath();
      c.moveTo(cx - 40, mouthY - 10);
      c.quadraticCurveTo(cx, mouthY + 36, cx + 40, mouthY - 10);
      c.stroke();
    } else if (o.mouth === "calm") {
      lipShape(0.6);
    } else if (o.mouth === "flat") {
      lipShape(-0.15);
    } else if (o.mouth === "smirk") {
      c.strokeStyle = lipDark;
      c.lineWidth = 7;
      c.lineCap = "round";
      c.beginPath();
      c.moveTo(cx - 32, mouthY + 4);
      c.quadraticCurveTo(cx + 8, mouthY - 4, cx + 34, mouthY - 16);
      c.stroke();
    } else if (o.mouth === "grit") {
      c.fillStyle = "#fffaf0";
      c.beginPath();
      c.roundRect(cx - 34, mouthY - 12, 68, 26, 10);
      c.fill();
      c.strokeStyle = lipDark;
      c.lineWidth = 5;
      c.stroke();
      c.strokeStyle = "rgba(120,90,70,0.45)";
      c.lineWidth = 2.5;
      for (const dx of [-17, 0, 17]) {
        c.beginPath(); c.moveTo(cx + dx, mouthY - 11); c.lineTo(cx + dx, mouthY + 13); c.stroke();
      }
      c.beginPath(); c.moveTo(cx - 34, mouthY + 1); c.lineTo(cx + 34, mouthY + 1); c.stroke();
    } else if (o.mouth === "shout" || o.mouth === "o") {
      const w = o.mouth === "shout" ? 27 : 18;
      const h = o.mouth === "shout" ? 36 : 24;
      c.fillStyle = lip;
      c.beginPath(); c.ellipse(cx, mouthY + 8, w + 8, h + 7, 0, 0, Math.PI * 2); c.fill();
      c.fillStyle = "#571f18";
      c.beginPath(); c.ellipse(cx, mouthY + 8, w, h, 0, 0, Math.PI * 2); c.fill();
      c.fillStyle = "#fffaf0";
      c.beginPath(); c.ellipse(cx, mouthY + 8 - h + 7, w * 0.8, 8, 0, 0, Math.PI); c.fill();
      c.fillStyle = "#d96a7a";
      c.beginPath(); c.ellipse(cx, mouthY + 8 + h - 9, w * 0.64, 10, 0, Math.PI, Math.PI * 2); c.fill();
    } else {
      lipShape(0.85);
      c.fillStyle = "#e0778a";
      c.beginPath();
      c.roundRect(cx - 2, mouthY + 10, 34, 34, 15);
      c.fill();
      c.strokeStyle = "rgba(140,50,60,0.55)";
      c.lineWidth = 3;
      c.beginPath(); c.moveTo(cx + 15, mouthY + 16); c.lineTo(cx + 15, mouthY + 36); c.stroke();
    }
  });
  tex.anisotropy = 8;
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
    switch (pattern) {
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

