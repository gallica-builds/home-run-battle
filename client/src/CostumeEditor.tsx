// Costume editor — Animal Crossing style flat-cutout painting.
// You paint the flat pattern piece (back panel left, front panel
// right; pants front only) and it wraps onto the garment exactly
// where you drew it. Tools: brush, panel fill, motif stamps,
// eraser, five fabric materials. The slugger behind the sheet
// wears the draft live.

import { useCallback, useEffect, useRef, useState } from "react";
import {
  CUSTOM_MOTIFS, FABRIC_MATERIALS, drawCustomTemplate, parseCustomDesign,
  type CustomDesign, type FabricMaterial,
} from "./game/textures";

export type CostumeSlot = "jersey" | "pants";

const PALETTE = [
  "#f8fafc", "#18181b", "#c81e3a", "#f97316", "#ffc61a", "#22b84f",
  "#0f766e", "#38b6ff", "#1d4ed8", "#7c3aed", "#ec4899", "#7c4a21",
  "#f5c542", "#a5f3fc", "#fda4af", "#14532d",
];
const MOTIF_ICON: Record<string, string> = {
  stars: "⭐", wavecrest: "🌊", dragon: "🐉", planet: "🪐",
  bamboo: "🎋", bolt: "⚡", kaiju: "🦖", rocket: "🚀", crown: "👑",
  anchor: "⚓", tiger: "🐯", flames: "🔥", frost: "❄️",
};
type Tool = "brush" | "fill" | "stamp" | "eraser";

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

export function CostumeEditor(props: {
  slot: CostumeSlot;
  /** Saved design JSON for this slot, if any. */
  saved: string | undefined;
  /** Colours of the equipped item, as the starting cloth. */
  baseColor: string;
  accentColor: string;
  saving: boolean;
  onDraft: (design: CustomDesign) => void;
  onSave: (design: CustomDesign) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const { slot } = props;
  const [design, setDesign] = useState<CustomDesign>(() =>
    parseCustomDesign(props.saved) ?? {
      v: 1,
      base: /^#[0-9a-fA-F]{6}$/.test(props.baseColor) ? props.baseColor : "#f8fafc",
      accent: /^#[0-9a-fA-F]{6}$/.test(props.accentColor) ? props.accentColor : "#1d4ed8",
      material: "ribbed",
      strokes: [],
      stamps: [],
    });
  const [tool, setTool] = useState<Tool>("brush");
  const [color, setColor] = useState("#c81e3a");
  const [brush, setBrush] = useState(0.028);
  const [motif, setMotif] = useState<string>("stars");
  const history = useRef<CustomDesign[]>([]);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const painting = useRef(false);
  const designRef = useRef(design);
  designRef.current = design;

  const apply = useCallback((next: CustomDesign, record = true) => {
    if (record) {
      history.current.push(designRef.current);
      if (history.current.length > 40) history.current.shift();
    }
    setDesign(next);
    props.onDraft(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Paint the cutout + guides whenever the design changes.
  useEffect(() => {
    const canvas = canvasRef.current;
    const c = canvas?.getContext("2d");
    if (!canvas || !c) return;
    const w = canvas.width, h = canvas.height;
    c.clearRect(0, 0, w, h);
    drawCustomTemplate(c, design, slot, w, h);
    // Cutout guides: panel seam, collar/waist curve, hem, and the
    // torso/leg silhouette the artwork wraps around.
    c.save();
    c.strokeStyle = "rgba(18,48,95,0.55)";
    c.lineWidth = 2.5;
    c.setLineDash([9, 7]);
    c.beginPath(); c.moveTo(w / 2, 0); c.lineTo(w / 2, h); c.stroke();
    c.setLineDash([]);
    c.strokeStyle = "rgba(18,48,95,0.8)";
    c.lineWidth = 3.5;
    for (const cx of [w * 0.25, w * 0.75]) {
      if (slot === "jersey") {
        // Torso silhouette with sleeve wings.
        c.beginPath();
        c.moveTo(cx - w * 0.085, h * 0.045);
        c.quadraticCurveTo(cx, h * 0.11, cx + w * 0.085, h * 0.045);
        c.lineTo(cx + w * 0.205, h * 0.13);
        c.lineTo(cx + w * 0.175, h * 0.3);
        c.lineTo(cx + w * 0.145, h * 0.27);
        c.lineTo(cx + w * 0.145, h * 0.955);
        c.lineTo(cx - w * 0.145, h * 0.955);
        c.lineTo(cx - w * 0.145, h * 0.27);
        c.lineTo(cx - w * 0.175, h * 0.3);
        c.lineTo(cx - w * 0.205, h * 0.13);
        c.closePath(); c.stroke();
      } else {
        // One leg front (mirrored to both legs); back stays plain.
        c.beginPath();
        c.moveTo(cx - w * 0.15, h * 0.04);
        c.lineTo(cx + w * 0.15, h * 0.04);
        c.lineTo(cx + w * 0.125, h * 0.955);
        c.lineTo(cx - w * 0.125, h * 0.955);
        c.closePath(); c.stroke();
      }
    }
    if (slot === "pants") {
      // Back panel locked: plain cloth, hatched.
      c.fillStyle = "rgba(18,48,95,0.34)";
      c.fillRect(0, 0, w / 2, h);
      c.strokeStyle = "rgba(255,255,255,0.35)";
      c.lineWidth = 2;
      for (let d = -h; d < w / 2; d += 34) {
        c.beginPath(); c.moveTo(d, h); c.lineTo(d + h, 0); c.stroke();
      }
    }
    c.fillStyle = "rgba(18,48,95,0.92)";
    c.font = "900 25px ui-rounded, system-ui, sans-serif";
    c.textAlign = "center";
    c.fillText(slot === "pants" ? "BACK · PLAIN" : "BACK", w * 0.25, 34);
    c.fillText("FRONT", w * 0.75, 34);
    c.restore();
  }, [design, slot]);

  const posOf = (ev: React.PointerEvent): [number, number] => {
    const rect = (ev.currentTarget as HTMLCanvasElement).getBoundingClientRect();
    return [
      clamp01((ev.clientX - rect.left) / rect.width),
      clamp01((ev.clientY - rect.top) / rect.height),
    ];
  };

  const onDown = (ev: React.PointerEvent) => {
    ev.preventDefault();
    (ev.currentTarget as HTMLCanvasElement).setPointerCapture(ev.pointerId);
    const [x, y] = posOf(ev);
    const d = designRef.current;
    if (slot === "pants" && x < 0.5) return; // back stays plain
    if (tool === "fill") {
      apply(x < 0.5
        ? { ...d, backFill: color }
        : { ...d, frontFill: color });
      return;
    }
    if (tool === "stamp") {
      apply({
        ...d,
        stamps: [...d.stamps.slice(-39), { motif, x, y, scale: 0.55, color }],
      });
      return;
    }
    painting.current = true;
    const strokeColor = tool === "eraser"
      ? (x < 0.5 ? d.backFill ?? d.base : d.frontFill ?? d.base)
      : color;
    apply({
      ...d,
      strokes: [...d.strokes.slice(-239), {
        color: strokeColor,
        size: tool === "eraser" ? brush * 1.7 : brush,
        points: [[x, y]],
      }],
    });
  };

  const onMove = (ev: React.PointerEvent) => {
    if (!painting.current) return;
    const [x, y] = posOf(ev);
    if (slot === "pants" && x < 0.5) return;
    const d = designRef.current;
    const strokes = [...d.strokes];
    const last = strokes[strokes.length - 1];
    if (!last || last.points.length >= 400) return;
    const prev = last.points[last.points.length - 1] as [number, number];
    if (Math.hypot(x - prev[0], y - prev[1]) < 0.004) return;
    strokes[strokes.length - 1] = { ...last, points: [...last.points, [x, y]] };
    const next = { ...d, strokes };
    setDesign(next);
    props.onDraft(next);
  };

  const toolBtn = (t: Tool, label: string, icon: string) => (
    <button
      type="button"
      aria-label={label}
      aria-pressed={tool === t}
      onClick={() => setTool(t)}
      className={`candy-btn min-h-10 shrink-0 whitespace-nowrap !rounded-full px-3 text-[12px] font-black ${
        tool === t ? "candy-blue" : "candy-white"}`}
    >
      {icon} {label}
    </button>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col" aria-label={`Costume editor for your ${slot}`}>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        <h3 className="candy-ribbon text-[13px] font-black leading-tight text-white">
          🎨 DESIGN YOUR {slot === "jersey" ? "JERSEY" : "PANTS"}
        </h3>
        <span className="text-[11px] font-bold leading-tight text-[#123a7d]/75">
          Paint the flat cutout — it wraps on exactly where you draw.
          {slot === "pants" ? " Pants art goes on the front only." : ""}
        </span>
      </div>

      <div className="mt-2 flex min-h-0 flex-1 gap-2">
        <canvas
          ref={canvasRef}
          width={640}
          height={640}
          aria-label={`Flat ${slot} cutout to paint. Left half is the back, right half is the front.`}
          className="aspect-square h-full max-h-full min-w-0 flex-1 touch-none rounded-2xl border-2 border-[#123a7d]/30 bg-white"
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={() => { painting.current = false; }}
          onPointerCancel={() => { painting.current = false; }}
        />
        <div className="flex w-[104px] shrink-0 flex-col gap-1.5 overflow-y-auto pr-0.5">
          {toolBtn("brush", "Brush", "🖌️")}
          {toolBtn("fill", "Fill panel", "🪣")}
          {toolBtn("stamp", "Stamp", "⭐")}
          {toolBtn("eraser", "Eraser", "🧽")}
          <label className="text-[10px] font-black uppercase tracking-wide text-[#123a7d]/70">
            Brush size
            <input
              type="range" min={0.008} max={0.07} step={0.004} value={brush}
              aria-label="Brush size"
              onChange={(e) => setBrush(Number(e.target.value))}
              className="w-full"
            />
          </label>
          <button
            type="button" aria-label="Undo last stroke"
            onClick={() => {
              const prev = history.current.pop();
              if (prev) { setDesign(prev); props.onDraft(prev); }
            }}
            className="candy-btn candy-white min-h-9 whitespace-nowrap !rounded-full px-2 text-[12px] font-black"
          >
            ↩ Undo
          </button>
          <button
            type="button" aria-label="Clear all painting"
            onClick={() => apply({ ...designRef.current, strokes: [], stamps: [], frontFill: undefined, backFill: undefined })}
            className="candy-btn candy-white min-h-9 whitespace-nowrap !rounded-full px-2 text-[12px] font-black"
          >
            Clear paint
          </button>
        </div>
      </div>

      {/* Palette */}
      <div className="mt-2 flex shrink-0 flex-wrap items-center gap-1.5" role="group" aria-label="Paint colours">
        {PALETTE.map((col) => (
          <button
            key={col}
            type="button"
            aria-label={`Paint colour ${col}`}
            aria-pressed={color === col}
            onClick={() => setColor(col)}
            className={`h-8 w-8 shrink-0 rounded-full border-2 ${color === col ? "border-[#123a7d] ring-2 ring-[#38bdf8]" : "border-black/25"}`}
            style={{ background: col }}
          />
        ))}
        <label className="flex items-center gap-1 text-[11px] font-black text-[#123a7d]">
          Custom
          <input
            type="color" value={color} aria-label="Custom paint colour"
            onChange={(e) => setColor(e.target.value)}
            className="h-8 w-10 cursor-pointer rounded-lg border border-black/25 bg-white"
          />
        </label>
        <label className="flex items-center gap-1 text-[11px] font-black text-[#123a7d]">
          Cloth
          <input
            type="color" value={design.base} aria-label="Base cloth colour"
            onChange={(e) => apply({ ...designRef.current, base: e.target.value }, false)}
            className="h-8 w-10 cursor-pointer rounded-lg border border-black/25 bg-white"
          />
        </label>
      </div>

      {/* Stamps + material */}
      <div className="carousel-row mt-1.5 flex shrink-0 items-center gap-1.5 pb-0.5" role="group" aria-label="Motif stamps">
        <span className="shrink-0 text-[10px] font-black uppercase tracking-wide text-[#123a7d]/70">Stamp</span>
        {CUSTOM_MOTIFS.map((m) => (
          <button
            key={m}
            type="button"
            aria-label={`Stamp motif ${m}`}
            aria-pressed={motif === m && tool === "stamp"}
            onClick={() => { setMotif(m); setTool("stamp"); }}
            className={`candy-btn min-h-9 min-w-9 shrink-0 !rounded-full px-2 text-[15px] ${
              motif === m && tool === "stamp" ? "candy-blue" : "candy-white"}`}
          >
            {MOTIF_ICON[m] ?? "⭐"}
          </button>
        ))}
      </div>
      <div className="carousel-row mt-1 flex shrink-0 items-center gap-1.5 pb-0.5" role="group" aria-label="Fabric material">
        <span className="shrink-0 text-[10px] font-black uppercase tracking-wide text-[#123a7d]/70">Fabric</span>
        {FABRIC_MATERIALS.map((m) => (
          <button
            key={m.id}
            type="button"
            aria-label={`Fabric material ${m.label}`}
            aria-pressed={design.material === m.id}
            onClick={() => apply({ ...designRef.current, material: m.id as FabricMaterial }, false)}
            className={`candy-btn min-h-9 shrink-0 whitespace-nowrap !rounded-full px-2.5 text-[11.5px] font-black ${
              design.material === m.id ? "candy-blue" : "candy-white"}`}
          >
            {m.label}
          </button>
        ))}
      </div>

      <div className="mt-2 flex shrink-0 items-center gap-2 border-t-2 border-dashed border-[#123a7d]/15 pt-2">
        <button
          type="button" aria-label="Close costume editor without saving"
          onClick={props.onClose}
          className="candy-btn candy-white min-h-11 shrink-0 whitespace-nowrap !rounded-full px-3.5 text-[13px] font-black"
        >
          ✕ Close
        </button>
        {props.saved && (
          <button
            type="button" aria-label={`Remove my custom ${slot} design`}
            onClick={props.onRemove}
            className="candy-btn candy-red min-h-11 shrink-0 whitespace-nowrap !rounded-full px-3.5 text-[13px] font-black"
          >
            Remove mine
          </button>
        )}
        <button
          type="button"
          aria-label={`Save and wear my custom ${slot} design`}
          disabled={props.saving}
          onClick={() => props.onSave(designRef.current)}
          className="candy-btn candy-green min-h-12 flex-1 whitespace-nowrap px-4 text-[15px] font-black"
        >
          {props.saving ? "Saving…" : "✓ Save & wear"}
        </button>
      </div>
    </div>
  );
}
