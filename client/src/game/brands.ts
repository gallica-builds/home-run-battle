// Fictional stadium sponsors — every brand here is made up for the game.
// The same brands dress the outfield wall, fascia and Jumbotron side
// panels in all three parks, appear as ads in the customize menu, and
// can be signed as a slugger sponsor (chest/sleeve patch, helmet
// sticker, bat-barrel branding). Pure data, no renderer imports.

export interface Brand {
  id: string;
  name: string;
  tagline: string;
  bg: string;
  fg: string;
  accent: string;
  /** Simple canvas-drawn logo mark. */
  mark: "bolt" | "star" | "circle" | "wave" | "diamond" | "sun" | "paw" | "ring";
}

export const BRANDS: Brand[] = [
  { id: "fizzpop", name: "FIZZPOP", tagline: "Cola that pops back", bg: "#c81e3a", fg: "#ffffff", accent: "#ffd23e", mark: "circle" },
  { id: "crunchos", name: "CRUNCHOS", tagline: "Loudest chips in the park", bg: "#f59e0b", fg: "#451a03", accent: "#c81e3a", mark: "star" },
  { id: "novamobile", name: "NOVA MOBILE", tagline: "Signal in every seat", bg: "#123a7a", fg: "#ffffff", accent: "#22d3ee", mark: "ring" },
  { id: "torq", name: "TORQ TYRES", tagline: "Grip it and rip it", bg: "#18181b", fg: "#f8fafc", accent: "#f97316", mark: "ring" },
  { id: "skyhop", name: "SKYHOP AIR", tagline: "Fly past the foul pole", bg: "#0ea5e9", fg: "#ffffff", accent: "#fef08a", mark: "wave" },
  { id: "mangotango", name: "MANGO TANGO", tagline: "Juice with a swing", bg: "#fb923c", fg: "#431407", accent: "#16a34a", mark: "sun" },
  { id: "powerpaws", name: "POWERPAWS", tagline: "Fuel for good boys", bg: "#7c3aed", fg: "#ffffff", accent: "#fbbf24", mark: "paw" },
  { id: "lumina", name: "LUMINA BANK", tagline: "Your gold, guarded", bg: "#0f3d2e", fg: "#fef9c3", accent: "#f5c542", mark: "diamond" },
  { id: "veloce", name: "VELOCE", tagline: "Shoes built for speed", bg: "#111827", fg: "#ffffff", accent: "#a3e635", mark: "bolt" },
  { id: "orbitgum", name: "ORBIT GUM", tagline: "Chew. Swing. Repeat.", bg: "#ec4899", fg: "#ffffff", accent: "#a5f3fc", mark: "circle" },
  { id: "kaiju", name: "KAIJU RAMEN", tagline: "Monster flavour", bg: "#7f1d1d", fg: "#ffe9ec", accent: "#fbbf24", mark: "wave" },
  { id: "solaris", name: "SOLARIS", tagline: "Time for a homer", bg: "#1e293b", fg: "#fde68a", accent: "#f59e0b", mark: "sun" },
];

export function brandById(id: string | undefined): Brand | undefined {
  return BRANDS.find((b) => b.id === id);
}

/** Draw a brand's logo mark centred at (x, y) with radius r. */
export function drawBrandMark(
  c: CanvasRenderingContext2D, brand: Brand, x: number, y: number, r: number,
) {
  c.save();
  c.fillStyle = brand.accent;
  c.strokeStyle = brand.accent;
  c.translate(x, y);
  switch (brand.mark) {
    case "bolt":
      c.beginPath();
      c.moveTo(r * 0.25, -r);
      c.lineTo(-r * 0.55, r * 0.15);
      c.lineTo(-r * 0.05, r * 0.15);
      c.lineTo(-r * 0.25, r);
      c.lineTo(r * 0.55, -r * 0.15);
      c.lineTo(r * 0.05, -r * 0.15);
      c.closePath();
      c.fill();
      break;
    case "star": {
      c.beginPath();
      for (let i = 0; i < 10; i++) {
        const rad = i % 2 === 0 ? r : r * 0.45;
        const a = (i / 10) * Math.PI * 2 - Math.PI / 2;
        if (i === 0) c.moveTo(Math.cos(a) * rad, Math.sin(a) * rad);
        else c.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
      }
      c.closePath();
      c.fill();
      break;
    }
    case "wave":
      c.lineWidth = r * 0.32;
      c.lineCap = "round";
      for (const dy of [-0.42, 0.05, 0.52]) {
        c.beginPath();
        c.moveTo(-r, r * dy);
        c.quadraticCurveTo(-r * 0.4, r * (dy - 0.45), 0, r * dy);
        c.quadraticCurveTo(r * 0.4, r * (dy + 0.45), r, r * dy);
        c.stroke();
      }
      break;
    case "diamond":
      c.beginPath();
      c.moveTo(0, -r);
      c.lineTo(r * 0.75, 0);
      c.lineTo(0, r);
      c.lineTo(-r * 0.75, 0);
      c.closePath();
      c.fill();
      break;
    case "sun":
      c.beginPath();
      c.arc(0, 0, r * 0.52, 0, Math.PI * 2);
      c.fill();
      c.lineWidth = r * 0.2;
      c.lineCap = "round";
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        c.beginPath();
        c.moveTo(Math.cos(a) * r * 0.68, Math.sin(a) * r * 0.68);
        c.lineTo(Math.cos(a) * r, Math.sin(a) * r);
        c.stroke();
      }
      break;
    case "paw":
      c.beginPath();
      c.ellipse(0, r * 0.32, r * 0.58, r * 0.46, 0, 0, Math.PI * 2);
      c.fill();
      for (const [dx, dy] of [[-0.72, -0.28], [-0.26, -0.58], [0.26, -0.58], [0.72, -0.28]] as const) {
        c.beginPath();
        c.ellipse(dx * r, dy * r, r * 0.24, r * 0.32, dx * 0.5, 0, Math.PI * 2);
        c.fill();
      }
      break;
    case "ring":
      c.lineWidth = r * 0.34;
      c.beginPath();
      c.arc(0, 0, r * 0.72, 0, Math.PI * 2);
      c.stroke();
      c.beginPath();
      c.arc(0, 0, r * 0.2, 0, Math.PI * 2);
      c.fill();
      break;
    default:
      c.beginPath();
      c.arc(0, 0, r * 0.85, 0, Math.PI * 2);
      c.fill();
      c.fillStyle = brand.bg;
      c.beginPath();
      c.arc(r * 0.3, -r * 0.3, r * 0.34, 0, Math.PI * 2);
      c.fill();
  }
  c.restore();
}
