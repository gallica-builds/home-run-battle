// Canvas 3D renderer: a small perspective projector + painter's-algorithm
// shapes. Dependency-free by design; the pure logic modules (physics,
// pitches, modes, catalog) know nothing about this file, so a future
// Godot/Rust port replaces only this layer and the input glue.

import { FIELD } from "./tuning";
import { zoneToMetres } from "./physics";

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
  /** Ball in zone units + z metres, or null when no pitch is live. */
  pitchBall: { x: number; y: number; z: number } | null;
  flightBall: { x: number; y: number; z: number } | null;
  trail: { x: number; y: number; z: number }[];
  /** 0..1 swing animation, -1 idle. */
  swingT: number;
  /** 0..1 pitcher windup, -1 idle. */
  windupT: number;
  jumbotronText: string;
  particles: Particle[];
  shake: number;
}

type V3 = { x: number; y: number; z: number };

const CROWD: { x: number; y: number; z: number; c: string }[] = (() => {
  const colors = ["#f8fafc", "#fbbf24", "#60a5fa", "#f87171", "#a7f3d0", "#e9d5ff", "#fda4af"];
  const out: { x: number; y: number; z: number; c: string }[] = [];
  let seed = 42;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let i = 0; i < 900; i++) {
    const x = -95 + rnd() * 190;
    const tier = rnd();
    out.push({
      x,
      y: 7 + tier * 24,
      z: 122 - Math.pow(Math.abs(x) / 95, 2) * 34 + tier * 16,
      c: colors[Math.floor(rnd() * colors.length)] ?? "#fff",
    });
  }
  return out;
})();

export class Renderer {
  private ctx: CanvasRenderingContext2D;
  private w = 0;
  private h = 0;
  private camPos: V3 = { x: 0, y: 3.4, z: -10 };
  private camLook: V3 = { x: 0, y: 1.6, z: 24 };
  private reducedMotion = false;
  private lastCamera: CameraMode | null = null;

  constructor(private canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D is not available in this browser.");
    this.ctx = ctx;
    this.reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  }

  resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const rect = this.canvas.getBoundingClientRect();
    this.w = Math.max(320, rect.width);
    this.h = Math.max(420, rect.height);
    this.canvas.width = Math.floor(this.w * dpr);
    this.canvas.height = Math.floor(this.h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  private focal() {
    // Portrait phones get a wider effective FOV so the field fits.
    const aspect = this.w / this.h;
    return this.h * (aspect < 0.8 ? 0.92 : 1.18);
  }

  private project(p: V3, shakeX: number, shakeY: number): { x: number; y: number; s: number; depth: number; rawDepth: number } {
    const fwd = norm(sub(this.camLook, this.camPos));
    const right = norm(cross({ x: 0, y: 1, z: 0 }, fwd));
    const up = cross(fwd, right);
    const d = sub(p, this.camPos);
    const rawDepth = dot(d, fwd);
    const depth = Math.max(0.4, rawDepth);
    const f = this.focal();
    return {
      x: this.w / 2 + (dot(d, right) / depth) * f + shakeX,
      y: this.h * 0.52 - (dot(d, up) / depth) * f + shakeY,
      s: f / depth,
      depth,
      rawDepth,
    };
  }

  private poly(points: V3[], fill: string, shakeX: number, shakeY: number) {
    const ctx = this.ctx;
    const projected = points.map((p) => this.project(p, shakeX, shakeY));
    if (projected.every((q) => q.rawDepth < 0.5)) return; // behind camera
    ctx.beginPath();
    projected.forEach((q, i) => {
      if (i === 0) ctx.moveTo(q.x, q.y); else ctx.lineTo(q.x, q.y);
    });
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  }

  private line(a: V3, b: V3, color: string, widthM: number, shakeX: number, shakeY: number) {
    const pa = this.project(a, shakeX, shakeY);
    const pb = this.project(b, shakeX, shakeY);
    if (pa.rawDepth < 0.5 && pb.rawDepth < 0.5) return;
    const ctx = this.ctx;
    ctx.beginPath();
    ctx.moveTo(pa.x, pa.y);
    ctx.lineTo(pb.x, pb.y);
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.min(7, Math.max(1, widthM * Math.min(pa.s, pb.s)));
    ctx.lineCap = "round";
    ctx.stroke();
  }

  draw(state: SceneState, dt: number) {
    if (this.w === 0) this.resize();
    const ctx = this.ctx;
    this.updateCamera(state, dt);
    const shakeAmp = this.reducedMotion ? 0 : state.shake;
    const shakeX = (Math.random() - 0.5) * shakeAmp;
    const shakeY = (Math.random() - 0.5) * shakeAmp;

    // Night sky
    const sky = ctx.createLinearGradient(0, 0, 0, this.h);
    sky.addColorStop(0, "#071633");
    sky.addColorStop(0.45, "#123a7a");
    sky.addColorStop(0.72, "#2b6cb0");
    sky.addColorStop(1, "#1f7a3d");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, this.w, this.h);

    this.drawStands(state, shakeX, shakeY);
    this.drawField(shakeX, shakeY);
    this.drawPitcher(state, shakeX, shakeY);

    // Ball trail + flight ball
    if (state.trail.length > 1) {
      ctx.beginPath();
      state.trail.forEach((p, i) => {
        const q = this.project(p, shakeX, shakeY);
        if (i === 0) ctx.moveTo(q.x, q.y); else ctx.lineTo(q.x, q.y);
      });
      ctx.strokeStyle = "rgba(255,214,64,0.75)";
      ctx.lineWidth = 3;
      ctx.stroke();
    }

    this.drawBatter(state, shakeX, shakeY);

    if (state.showReticle) this.drawReticle(state, shakeX, shakeY);
    if (state.pitchBall) {
      const m = zoneToMetres(state.pitchBall.x, state.pitchBall.y);
      this.drawBall({ x: m.x, y: m.y, z: state.pitchBall.z }, shakeX, shakeY);
    }
    if (state.flightBall) this.drawBall(state.flightBall, shakeX, shakeY);

    // Particles (confetti / fireworks / dirt)
    for (const p of state.particles) {
      const q = this.project(p, shakeX, shakeY);
      ctx.globalAlpha = Math.max(0, Math.min(1, p.life / p.maxLife));
      ctx.fillStyle = p.color;
      const size = Math.max(1.5, p.size * q.s * 0.06);
      ctx.fillRect(q.x - size / 2, q.y - size / 2, size, size * 0.7);
    }
    ctx.globalAlpha = 1;
  }

  private updateCamera(state: SceneState, dt: number) {
    const t = state.time;
    let targetPos: V3;
    let targetLook: V3;
    switch (state.camera) {
      case "menu":
        targetPos = { x: Math.sin(t * 0.12) * 3.2, y: 4.6, z: -15 };
        targetLook = { x: 0, y: 1.7, z: 26 };
        break;
      case "customize":
        targetPos = { x: -1.55, y: 2.0, z: 7.6 };
        targetLook = { x: -1.55, y: -0.4, z: 0 };
        break;
      case "flight": {
        const b = state.flightBall ?? { x: 0, y: 4, z: 40 };
        targetPos = { x: b.x * 0.35, y: 4.5 + b.y * 0.22, z: -8 + Math.min(46, b.z * 0.42) };
        targetLook = { x: b.x, y: Math.max(1.2, b.y), z: b.z };
        break;
      }
      case "replay": {
        const b = state.flightBall ?? { x: 0, y: 3, z: 30 };
        targetPos = { x: -16, y: 3.2, z: Math.max(-4, b.z * 0.45) };
        targetLook = { x: b.x, y: Math.max(1, b.y), z: b.z };
        break;
      }
      default:
        targetPos = { x: 0.4, y: 3.7, z: -11.5 };
        targetLook = { x: 0, y: 1.45, z: 24 };
    }
    // Snap on screen changes (menu/customize/batting) so the camera never
    // lerps through the stadium; flight/replay keep the smooth pan.
    const snap = this.lastCamera !== state.camera &&
      state.camera !== "flight" && state.camera !== "replay";
    this.lastCamera = state.camera;
    const k = snap || this.reducedMotion ? 1 : 1 - Math.pow(0.0018, Math.min(dt, 0.05));
    this.camPos = lerpV(this.camPos, targetPos, k);
    this.camLook = lerpV(this.camLook, targetLook, k);
  }

  private drawStands(state: SceneState, sx: number, sy: number) {
    const ctx = this.ctx;
    // Stand bowl: stepped tiers
    for (let tier = 0; tier < 4; tier++) {
      const y0 = 5.5 + tier * 6.5;
      const pts: V3[] = [];
      for (let x = -100; x <= 100; x += 10) {
        pts.push({ x, y: y0 + 6.5, z: 126 - Math.pow(Math.abs(x) / 100, 2) * 36 + tier * 5 });
      }
      for (let x = 100; x >= -100; x -= 10) {
        pts.push({ x, y: y0, z: 122 - Math.pow(Math.abs(x) / 100, 2) * 36 + tier * 5 });
      }
      this.poly(pts, tier % 2 ? "#1b2f5e" : "#16264d", sx, sy);
    }
    // Crowd
    for (const c of CROWD) {
      const q = this.project(c, sx, sy);
      if (q.x < -4 || q.x > this.w + 4 || q.y < 0 || q.y > this.h) continue;
      ctx.fillStyle = c.c;
      const r = Math.max(0.8, q.s * 0.16);
      ctx.beginPath();
      ctx.arc(q.x, q.y + Math.sin(state.time * 3 + c.x) * r * 0.5, r, 0, Math.PI * 2);
      ctx.fill();
    }
    // Jumbotron
    const j = FIELD.jumbotron;
    const c = this.project({ x: j.x, y: j.y, z: j.z }, sx, sy);
    const jw = j.w * c.s;
    const jh = j.h * c.s;
    ctx.fillStyle = "#0b1226";
    roundRect(ctx, c.x - jw / 2, c.y - jh / 2, jw, jh, Math.max(3, jw * 0.03));
    ctx.fill();
    ctx.strokeStyle = "#ffc61a";
    ctx.lineWidth = Math.max(1.5, jw * 0.012);
    ctx.stroke();
    ctx.fillStyle = "#ffc61a";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = `900 ${Math.max(9, jh * 0.30)}px system-ui, sans-serif`;
    const lines = state.jumbotronText.split("\n");
    lines.forEach((ln, i) => {
      ctx.fillText(ln, c.x, c.y + (i - (lines.length - 1) / 2) * jh * 0.34, jw * 0.92);
    });
    // Floodlight towers
    for (const lx of [-72, -36, 36, 72]) {
      const base = { x: lx, y: 30, z: 118 - Math.abs(lx) * 0.22 };
      this.line({ ...base, y: 8 }, base, "#334155", 0.5, sx, sy);
      const q = this.project(base, sx, sy);
      const glow = ctx.createRadialGradient(q.x, q.y, 0, q.x, q.y, q.s * 7);
      glow.addColorStop(0, "rgba(255,250,210,0.9)");
      glow.addColorStop(1, "rgba(255,250,210,0)");
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(q.x, q.y, q.s * 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#fffbe6";
      const lw = q.s * 4.4;
      roundRect(ctx, q.x - lw / 2, q.y - lw * 0.16, lw, lw * 0.32, 2);
      ctx.fill();
    }
  }

  private drawField(sx: number, sy: number) {
    // Grass with mowing stripes
    for (let i = 0; i < 14; i++) {
      const z0 = -16 + i * 10;
      const z1 = z0 + 10;
      this.poly(
        [{ x: -105, y: 0, z: z0 }, { x: 105, y: 0, z: z0 }, { x: 105, y: 0, z: z1 }, { x: -105, y: 0, z: z1 }],
        i % 2 ? "#2e9e4f" : "#278a43", sx, sy,
      );
    }
    // Outfield wall with ad boards
    const adColors = ["#1d4ed8", "#b91c1c", "#0f766e", "#7c3aed", "#d97706", "#0369a1"];
    for (let i = 0; i < 12; i++) {
      const x0 = -72 + i * 12;
      const x1 = x0 + 12;
      const zAt = (x: number) => FIELD.wallZ - Math.pow(Math.abs(x) / 78, 2) * 30;
      this.poly(
        [
          { x: x0, y: 0, z: zAt(x0) }, { x: x1, y: 0, z: zAt(x1) },
          { x: x1, y: FIELD.wallHeight, z: zAt(x1) }, { x: x0, y: FIELD.wallHeight, z: zAt(x0) },
        ],
        adColors[i % adColors.length] ?? "#1d4ed8", sx, sy,
      );
    }
    // Warning track
    this.poly(
      [{ x: -78, y: 0.01, z: 84 }, { x: 78, y: 0.01, z: 84 }, { x: 78, y: 0.01, z: 94 }, { x: -78, y: 0.01, z: 94 }],
      "#b45309", sx, sy,
    );
    // Infield dirt diamond + mound + home circle
    this.poly(
      [{ x: 0, y: 0.02, z: -2.5 }, { x: 13, y: 0.02, z: 13 }, { x: 0, y: 0.02, z: 30 }, { x: -13, y: 0.02, z: 13 }],
      "#c98a4b", sx, sy,
    );
    this.disc({ x: 0, y: 0.03, z: FIELD.moundZ }, 2.6, "#d29a5b", sx, sy);
    this.disc({ x: 0, y: 0.03, z: 0 }, 2.2, "#d29a5b", sx, sy);
    // Foul lines + poles
    for (const side of [-1, 1]) {
      this.line({ x: 0, y: 0.04, z: 0 }, { x: side * FIELD.foulPoleX, y: 0.04, z: 88 }, "#f8fafc", 0.14, sx, sy);
      this.line(
        { x: side * FIELD.foulPoleX, y: 0, z: 88 },
        { x: side * FIELD.foulPoleX, y: 17, z: 88 },
        "#facc15", 0.34, sx, sy,
      );
    }
    // Home plate + batter boxes
    this.poly(
      [{ x: -0.35, y: 0.05, z: -0.3 }, { x: 0.35, y: 0.05, z: -0.3 }, { x: 0.35, y: 0.05, z: 0.25 }, { x: 0, y: 0.05, z: 0.55 }, { x: -0.35, y: 0.05, z: 0.25 }],
      "#f8fafc", sx, sy,
    );
    for (const side of [-1, 1]) {
      const x0 = side * 0.75;
      const x1 = side * 1.95;
      this.line({ x: x0, y: 0.04, z: -1.1 }, { x: x1, y: 0.04, z: -1.1 }, "#f8fafc", 0.07, sx, sy);
      this.line({ x: x1, y: 0.04, z: -1.1 }, { x: x1, y: 0.04, z: 1.1 }, "#f8fafc", 0.07, sx, sy);
      this.line({ x: x1, y: 0.04, z: 1.1 }, { x: x0, y: 0.04, z: 1.1 }, "#f8fafc", 0.07, sx, sy);
    }
  }

  private disc(center: V3, r: number, fill: string, sx: number, sy: number) {
    const pts: V3[] = [];
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      pts.push({ x: center.x + Math.cos(a) * r, y: center.y, z: center.z + Math.sin(a) * r });
    }
    this.poly(pts, fill, sx, sy);
  }

  private drawBall(p: V3, sx: number, sy: number) {
    const ctx = this.ctx;
    // Shadow
    const sh = this.project({ x: p.x, y: 0.05, z: p.z }, sx, sy);
    ctx.fillStyle = "rgba(0,0,0,0.30)";
    ctx.beginPath();
    ctx.ellipse(sh.x, sh.y, Math.max(2, sh.s * 0.16), Math.max(1, sh.s * 0.06), 0, 0, Math.PI * 2);
    ctx.fill();
    const q = this.project(p, sx, sy);
    const r = Math.max(2.2, q.s * 0.14);
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(q.x, q.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#dc2626";
    ctx.lineWidth = Math.max(0.8, r * 0.16);
    ctx.beginPath();
    ctx.arc(q.x - r * 0.55, q.y, r * 0.75, -1.1, 1.1);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(q.x + r * 0.55, q.y, r * 0.75, Math.PI - 1.1, Math.PI + 1.1);
    ctx.stroke();
  }

  private drawReticle(state: SceneState, sx: number, sy: number) {
    const ctx = this.ctx;
    const m = zoneToMetres(state.aimX, state.aimY);
    const q = this.project({ x: m.x, y: m.y, z: 0.6 }, sx, sy);
    const pulse = 1 + Math.sin(state.time * 6) * 0.05;
    const rx = q.s * 0.52 * pulse;
    const ry = q.s * 0.34 * pulse;
    ctx.save();
    ctx.shadowColor = "#ffc61a";
    ctx.shadowBlur = 18;
    ctx.strokeStyle = "#ffc61a";
    ctx.lineWidth = Math.max(2.5, q.s * 0.045);
    ctx.beginPath();
    ctx.ellipse(q.x, q.y, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = "rgba(255,255,255,0.9)";
    ctx.lineWidth = Math.max(1.2, q.s * 0.02);
    ctx.beginPath();
    ctx.ellipse(q.x, q.y, rx * 0.62, ry * 0.62, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = "#ffc61a";
    ctx.beginPath();
    ctx.arc(q.x, q.y, Math.max(2, q.s * 0.045), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  private drawPitcher(state: SceneState, sx: number, sy: number) {
    const look: Look = {
      skin: "#b97a4e", hairStyle: "hair-buzz", hairColor: "#1c1c22", face: "face-focus",
      jersey: "#b91c1c", jerseyAccent: "#ffffff", pants: "#f1f5f9", pantsAccent: "#b91c1c",
      cleats: "#18181b", glasses: "glasses-none", eyePatch: "patch-none",
      helmet: "#b91c1c", helmetAccent: "#ffffff", bat: "#c98a4b", batAccent: "#8a5a2b",
    };
    const wind = state.windupT;
    const bob = wind >= 0 ? Math.sin(wind * Math.PI) * 0.16 : Math.sin(state.time * 2.2) * 0.03;
    this.drawSlugger({ x: 0, y: 0.28 + bob, z: FIELD.moundZ }, look, {
      front: true, swingT: -1, time: state.time, pitcher: true, windupT: wind,
    }, sx, sy);
  }

  private drawBatter(state: SceneState, sx: number, sy: number) {
    const front = state.camera === "customize";
    const bob = state.swingT >= 0 ? 0 : Math.sin(state.time * 2.6) * 0.035;
    this.drawSlugger({ x: -1.55, y: bob, z: 0 }, state.look, {
      front, swingT: state.swingT, time: state.time, pitcher: false, windupT: -1,
    }, sx, sy);
  }

  /** Chibi slugger: big head, chunky body, drawn in screen space at a
   *  projected anchor so proportions stay readable at any depth. */
  private drawSlugger(
    anchor: V3, look: Look,
    opts: { front: boolean; swingT: number; time: number; pitcher: boolean; windupT: number },
    sx: number, sy: number,
  ) {
    const ctx = this.ctx;
    const q = this.project(anchor, sx, sy);
    const u = q.s; // pixels per metre
    const H = 1.78 * u;
    const groundY = q.y;
    const cx = q.x;
    const headR = 0.34 * u;
    const hipY = groundY - H * 0.46;
    const shoulderY = groundY - H * 0.74;
    const headY = groundY - H * 0.88;

    // Shadow
    ctx.fillStyle = "rgba(0,0,0,0.28)";
    ctx.beginPath();
    ctx.ellipse(cx, groundY + u * 0.04, u * 0.52, u * 0.13, 0, 0, Math.PI * 2);
    ctx.fill();

    // Legs + cleats
    const legSpread = opts.pitcher && opts.windupT >= 0 ? 0.30 : 0.24;
    for (const side of [-1, 1]) {
      const lift = opts.pitcher && side === -1 && opts.windupT >= 0
        ? Math.sin(opts.windupT * Math.PI) * H * 0.16 : 0;
      ctx.strokeStyle = look.pants;
      ctx.lineWidth = u * 0.21;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(cx + side * u * 0.16, hipY);
      ctx.lineTo(cx + side * u * legSpread, groundY - lift);
      ctx.stroke();
      if (look.pantsAccent && look.pantsAccent !== look.pants) {
        ctx.strokeStyle = look.pantsAccent;
        ctx.lineWidth = u * 0.05;
        ctx.beginPath();
        ctx.moveTo(cx + side * u * 0.24, hipY + u * 0.05);
        ctx.lineTo(cx + side * u * (legSpread + 0.07), groundY - lift);
        ctx.stroke();
      }
      ctx.fillStyle = look.cleats;
      roundRect(ctx, cx + side * u * legSpread - u * 0.15, groundY - lift - u * 0.09, u * 0.34, u * 0.11, u * 0.05);
      ctx.fill();
    }

    // Torso (jersey)
    ctx.fillStyle = look.jersey;
    ctx.beginPath();
    ctx.moveTo(cx - u * 0.34, shoulderY);
    ctx.lineTo(cx + u * 0.34, shoulderY);
    ctx.lineTo(cx + u * 0.27, hipY + u * 0.06);
    ctx.lineTo(cx - u * 0.27, hipY + u * 0.06);
    ctx.closePath();
    ctx.fill();
    // Jersey trim + number on the back
    ctx.fillStyle = look.jerseyAccent;
    ctx.fillRect(cx - u * 0.34, shoulderY, u * 0.68, u * 0.07);
    if (!opts.front) {
      ctx.font = `900 ${u * 0.34}px system-ui, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("7", cx, (shoulderY + hipY) / 2 + u * 0.03);
    } else {
      ctx.fillRect(cx - u * 0.035, shoulderY + u * 0.07, u * 0.07, hipY - shoulderY - u * 0.02);
    }

    // Arms + bat / pitching arm
    const shoulderR = { x: cx + u * 0.32, y: shoulderY + u * 0.06 };
    const shoulderL = { x: cx - u * 0.32, y: shoulderY + u * 0.06 };
    ctx.lineCap = "round";
    if (opts.pitcher) {
      const w = opts.windupT;
      const armAngle = w >= 0 ? -2.4 + w * 3.4 : 0.7 + Math.sin(opts.time * 2.2) * 0.12;
      const hand = {
        x: shoulderR.x + Math.cos(armAngle) * u * 0.52,
        y: shoulderR.y + Math.sin(armAngle) * u * 0.52,
      };
      ctx.strokeStyle = look.jersey;
      ctx.lineWidth = u * 0.17;
      line2(ctx, shoulderR, hand);
      ctx.strokeStyle = look.skin;
      ctx.lineWidth = u * 0.13;
      line2(ctx, hand, { x: hand.x + Math.cos(armAngle) * u * 0.14, y: hand.y + Math.sin(armAngle) * u * 0.14 });
      // Glove hand
      ctx.strokeStyle = look.jersey;
      ctx.lineWidth = u * 0.17;
      line2(ctx, shoulderL, { x: cx - u * 0.42, y: hipY - u * 0.08 });
      ctx.fillStyle = "#8a5a2b";
      ctx.beginPath();
      ctx.arc(cx - u * 0.44, hipY - u * 0.1, u * 0.17, 0, Math.PI * 2);
      ctx.fill();
    } else {
      // Batting grip: hands up by the back shoulder; swing sweeps the bat.
      const swing = opts.swingT;
      const batAngle = swing >= 0
        ? lerp(-2.05, 0.55, easeOutCubic(Math.min(1, swing * 1.25)))
        : -2.05 + Math.sin(opts.time * 2.6) * 0.07;
      const grip = { x: cx + u * 0.40, y: shoulderY - u * 0.10 };
      ctx.strokeStyle = look.jersey;
      ctx.lineWidth = u * 0.17;
      line2(ctx, shoulderR, grip);
      line2(ctx, shoulderL, { x: grip.x - u * 0.07, y: grip.y + u * 0.10 });
      ctx.fillStyle = look.skin;
      ctx.beginPath();
      ctx.arc(grip.x, grip.y, u * 0.11, 0, Math.PI * 2);
      ctx.fill();
      // Bat with barrel + accent band
      const batLen = u * 1.05;
      const tip = { x: grip.x + Math.cos(batAngle) * batLen, y: grip.y + Math.sin(batAngle) * batLen };
      ctx.strokeStyle = look.bat;
      ctx.lineWidth = u * 0.11;
      line2(ctx, grip, tip);
      ctx.strokeStyle = look.batAccent;
      ctx.lineWidth = u * 0.115;
      const band0 = { x: grip.x + Math.cos(batAngle) * batLen * 0.72, y: grip.y + Math.sin(batAngle) * batLen * 0.72 };
      const band1 = { x: grip.x + Math.cos(batAngle) * batLen * 0.9, y: grip.y + Math.sin(batAngle) * batLen * 0.9 };
      line2(ctx, band0, band1);
    }

    // Head
    ctx.fillStyle = look.skin;
    ctx.beginPath();
    ctx.arc(cx, headY, headR, 0, Math.PI * 2);
    ctx.fill();
    // Ears
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.arc(cx + side * headR * 0.96, headY + headR * 0.08, headR * 0.22, 0, Math.PI * 2);
      ctx.fill();
    }

    if (opts.front) this.drawFace(cx, headY, headR, look);
    this.drawHairAndHelmet(cx, headY, headR, look, opts.front, opts.pitcher);
  }

  private drawFace(cx: number, headY: number, r: number, look: Look) {
    const ctx = this.ctx;
    const eyeY = headY - r * 0.08;
    ctx.fillStyle = "#1c1c22";
    const wink = look.face === "face-wink";
    for (const side of [-1, 1]) {
      if (wink && side === 1) {
        ctx.strokeStyle = "#1c1c22";
        ctx.lineWidth = Math.max(1.5, r * 0.09);
        ctx.beginPath();
        ctx.moveTo(cx + side * r * 0.38 - r * 0.16, eyeY);
        ctx.lineTo(cx + side * r * 0.38 + r * 0.16, eyeY);
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.ellipse(cx + side * r * 0.38, eyeY, r * 0.11, r * (look.face === "face-focus" ? 0.09 : 0.16), 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.arc(cx + side * r * 0.38 + r * 0.04, eyeY - r * 0.05, r * 0.04, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#1c1c22";
      }
    }
    // Brows
    ctx.strokeStyle = look.hairColor;
    ctx.lineWidth = Math.max(1.5, r * 0.1);
    ctx.lineCap = "round";
    for (const side of [-1, 1]) {
      const tilt = look.face === "face-focus" ? side * r * 0.12 : 0;
      ctx.beginPath();
      ctx.moveTo(cx + side * r * 0.2, eyeY - r * 0.34 + tilt);
      ctx.lineTo(cx + side * r * 0.56, eyeY - r * 0.38 - tilt);
      ctx.stroke();
    }
    // Mouth / beard
    if (look.face === "face-beard") {
      ctx.fillStyle = look.hairColor;
      ctx.beginPath();
      ctx.arc(cx, headY + r * 0.42, r * 0.72, 0.15 * Math.PI, 0.85 * Math.PI);
      ctx.lineTo(cx, headY + r * 0.95);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      roundRect(ctx, cx - r * 0.26, headY + r * 0.34, r * 0.52, r * 0.16, r * 0.07);
      ctx.fill();
    } else {
      ctx.strokeStyle = "#7c2d12";
      ctx.lineWidth = Math.max(1.5, r * 0.09);
      ctx.beginPath();
      if (look.face === "face-focus") {
        ctx.moveTo(cx - r * 0.2, headY + r * 0.48);
        ctx.lineTo(cx + r * 0.2, headY + r * 0.48);
      } else {
        ctx.arc(cx, headY + r * 0.28, r * 0.34, 0.15 * Math.PI, 0.85 * Math.PI);
      }
      ctx.stroke();
    }
    // Glasses / shades
    if (look.glasses !== "glasses-none") {
      ctx.fillStyle = look.glasses === "glasses-sport" ? "#0ea5e9" : look.glasses === "glasses-star" ? "#f59e0b" : "#111827";
      for (const side of [-1, 1]) {
        roundRect(ctx, cx + side * r * 0.38 - r * 0.27, eyeY - r * 0.2, r * 0.54, r * 0.4, r * 0.12);
        ctx.fill();
      }
      ctx.fillRect(cx - r * 0.14, eyeY - r * 0.12, r * 0.28, r * 0.09);
    }
    // Eye patch
    if (look.eyePatch !== "patch-none") {
      ctx.strokeStyle = "#111827";
      ctx.lineWidth = Math.max(1.5, r * 0.09);
      ctx.beginPath();
      ctx.moveTo(cx - r * 0.85, headY - r * 0.55);
      ctx.lineTo(cx + r * 0.85, headY + r * 0.35);
      ctx.stroke();
      ctx.fillStyle = look.eyePatch === "patch-skull" ? "#e2e8f0" : "#111827";
      ctx.beginPath();
      ctx.arc(cx + r * 0.38, eyeY, r * 0.3, 0, Math.PI * 2);
      ctx.fill();
      if (look.eyePatch === "patch-skull") {
        ctx.fillStyle = "#111827";
        ctx.font = `900 ${r * 0.4}px system-ui, sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("☠", cx + r * 0.38, eyeY);
      }
    }
  }

  private drawHairAndHelmet(
    cx: number, headY: number, r: number, look: Look, front: boolean, pitcher: boolean,
  ) {
    const ctx = this.ctx;
    // Hair peeking out (visible from behind / sides)
    ctx.fillStyle = look.hairColor;
    if (!pitcher && !front && look.hairStyle !== "hair-long") {
      // batting helmet covers the top of the hair
    } else if (look.hairStyle === "hair-long") {
      roundRect(ctx, cx - r * 1.02, headY - r * 0.5, r * 0.34, r * 1.7, r * 0.16);
      ctx.fill();
      roundRect(ctx, cx + r * 0.68, headY - r * 0.5, r * 0.34, r * 1.7, r * 0.16);
      ctx.fill();
      if (!front) {
        roundRect(ctx, cx - r * 0.8, headY - r * 0.2, r * 1.6, r * 1.5, r * 0.3);
        ctx.fill();
      }
    } else if (look.hairStyle === "hair-afro") {
      for (let i = 0; i < 9; i++) {
        const a = Math.PI + (i / 8) * Math.PI;
        ctx.beginPath();
        ctx.arc(cx + Math.cos(a) * r * 0.82, headY + Math.sin(a) * r * 0.72 - r * 0.12, r * 0.42, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (look.hairStyle === "hair-mohawk") {
      ctx.beginPath();
      ctx.moveTo(cx - r * 0.2, headY - r * 0.75);
      ctx.lineTo(cx, headY - r * 1.85);
      ctx.lineTo(cx + r * 0.2, headY - r * 0.75);
      ctx.closePath();
      ctx.fill();
    } else if (look.hairStyle === "hair-spiky") {
      for (let i = -2; i <= 2; i++) {
        ctx.beginPath();
        ctx.moveTo(cx + i * r * 0.34 - r * 0.17, headY - r * 0.72);
        ctx.lineTo(cx + i * r * 0.4, headY - r * 1.42);
        ctx.lineTo(cx + i * r * 0.34 + r * 0.17, headY - r * 0.72);
        ctx.closePath();
        ctx.fill();
      }
    }
    if (pitcher) {
      // Cap instead of helmet
      ctx.fillStyle = look.helmet;
      ctx.beginPath();
      ctx.arc(cx, headY - r * 0.12, r * 1.02, Math.PI, 0);
      ctx.fill();
      roundRect(ctx, cx - r * 0.75, headY - r * 0.24, r * 1.5, r * 0.2, r * 0.09);
      ctx.fill();
      return;
    }
    if (front) return; // slugger screen shows hair/face, helmet comes off
    // Batting helmet shell (sits over hair, ear flap toward pitcher side)
    ctx.fillStyle = look.helmet;
    ctx.beginPath();
    ctx.arc(cx, headY - r * 0.14, r * 1.06, Math.PI * 0.98, Math.PI * 2.02);
    ctx.lineTo(cx + r * 1.06, headY + r * 0.28);
    ctx.lineTo(cx - r * 1.06, headY + r * 0.28);
    ctx.closePath();
    ctx.fill();
    // Ear flap
    ctx.beginPath();
    ctx.arc(cx - r * 0.92, headY + r * 0.3, r * 0.34, 0, Math.PI * 2);
    ctx.fill();
    // Accent stripe / flame
    ctx.strokeStyle = look.helmetAccent;
    ctx.lineWidth = r * 0.2;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.arc(cx, headY - r * 0.14, r * 0.88, Math.PI * 1.25, Math.PI * 1.75);
    ctx.stroke();
    if (front) {
      ctx.fillStyle = look.helmetAccent;
      ctx.font = `900 ${r * 0.5}px system-ui, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("7", cx, headY - r * 0.62);
    }
  }
}

function sub(a: V3, b: V3): V3 { return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }; }
function cross(a: V3, b: V3): V3 {
  return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x };
}
function dot(a: V3, b: V3): number { return a.x * b.x + a.y * b.y + a.z * b.z; }
function norm(a: V3): V3 {
  const len = Math.hypot(a.x, a.y, a.z) || 1;
  return { x: a.x / len, y: a.y / len, z: a.z / len };
}
function lerp(a: number, b: number, t: number) { return a + (b - a) * t; }
function lerpV(a: V3, b: V3, t: number): V3 {
  return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), z: lerp(a.z, b.z, t) };
}
function easeOutCubic(t: number) { return 1 - Math.pow(1 - t, 3); }
function line2(ctx: CanvasRenderingContext2D, a: { x: number; y: number }, b: { x: number; y: number }) {
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
}
function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}
