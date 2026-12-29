// Synthesized audio + haptics. No assets: bat crack, crowd swell, whoosh,
// UI blips are all WebAudio. Context is created/resumed on first tap so
// iOS doesn't stay silent.

let ctx: AudioContext | null = null;
let crowdGain: GainNode | null = null;
let muted = false;
/** Ambient murmur level the crowd settles back to (hushed mid-pitch). */
let crowdBase = 0.035;

export function setMuted(m: boolean) {
  muted = m;
  if (crowdGain && ctx) crowdGain.gain.setTargetAtTime(m ? 0 : crowdBase, ctx.currentTime, 0.2);
}
export const isMuted = () => muted;

export function ensureAudio() {
  if (typeof window === "undefined") return;
  if (!ctx) {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    ctx = new AC();
    startCrowd();
  }
  if (ctx.state === "suspended") void ctx.resume();
}

function noiseBuffer(seconds: number): AudioBuffer {
  const buffer = ctx!.createBuffer(1, Math.max(1, Math.floor(ctx!.sampleRate * seconds)), ctx!.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  return buffer;
}

function startCrowd() {
  if (!ctx) return;
  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer(3);
  src.loop = true;
  const filter = ctx.createBiquadFilter();
  filter.type = "bandpass";
  filter.frequency.value = 700;
  filter.Q.value = 0.4;
  crowdGain = ctx.createGain();
  crowdGain.gain.value = muted ? 0 : 0.035;
  src.connect(filter).connect(crowdGain).connect(ctx.destination);
  src.start();
  // Slow LFO so the crowd breathes.
  const lfo = ctx.createOscillator();
  lfo.frequency.value = 0.13;
  const lfoGain = ctx.createGain();
  lfoGain.gain.value = 0.012;
  lfo.connect(lfoGain).connect(crowdGain.gain);
  lfo.start();
}

export function crowdSwell(big: boolean) {
  crowdCheer(big ? 1 : 0.45);
}

/** Anticipation hush while the pitch is on its way; restore after. */
export function crowdHush(hushed: boolean) {
  crowdBase = hushed ? 0.011 : 0.035;
  if (!ctx || !crowdGain || muted) return;
  crowdGain.gain.setTargetAtTime(crowdBase, ctx.currentTime, hushed ? 0.35 : 0.6);
}

function claps(count: number, spreadSec: number, gain: number) {
  if (!ctx || muted) return;
  for (let i = 0; i < count; i++) {
    const at = Math.random() * spreadSec;
    setTimeout(() => burst(1500 + Math.random() * 900, 1.6, gain * (0.5 + Math.random() * 0.7), 0.045), at * 1000);
  }
}

/** Crowd reaction scaled 0..1: swell + clapping, longer for big moments. */
export function crowdCheer(level: number) {
  if (!ctx || !crowdGain || muted) return;
  const t = ctx.currentTime;
  const peak = 0.055 + level * 0.13;
  crowdGain.gain.cancelScheduledValues(t);
  crowdGain.gain.setValueAtTime(Math.max(crowdGain.gain.value, crowdBase), t);
  crowdGain.gain.linearRampToValueAtTime(peak, t + 0.18 + level * 0.15);
  crowdGain.gain.exponentialRampToValueAtTime(Math.max(0.012, crowdBase), t + 1.4 + level * 2.4);
  claps(Math.round(4 + level * 26), 0.5 + level * 1.6, 0.05 + level * 0.06);
  if (level > 0.8) {
    // A couple of whistles riding the roar.
    setTimeout(() => tone(2350, 0.035, 0.5, "sine", 2900), 300);
    setTimeout(() => tone(2650, 0.03, 0.4, "sine", 2200), 700);
  }
}

/** Collective "oooh" for a whiff, foul or taken pitch. */
export function crowdGroan() {
  if (!ctx || muted) return;
  burst(420, 0.7, 0.09, 0.85, "lowpass");
  tone(196, 0.05, 0.8, "sawtooth", 130);
  tone(147, 0.04, 0.9, "triangle", 98);
  if (crowdGain) {
    const t = ctx.currentTime;
    crowdGain.gain.cancelScheduledValues(t);
    crowdGain.gain.setValueAtTime(crowdGain.gain.value, t);
    crowdGain.gain.linearRampToValueAtTime(0.055, t + 0.22);
    crowdGain.gain.exponentialRampToValueAtTime(Math.max(0.012, crowdBase), t + 1.5);
  }
}

/** Ballpark organ chord for board hits, combos and called shots. */
export function organSting() {
  if (!ctx || muted) return;
  for (const f of [523.25, 659.25, 783.99, 1046.5]) {
    tone(f, 0.045, 0.85, "triangle");
    tone(f * 2, 0.014, 0.6, "sine");
  }
  setTimeout(() => { for (const f of [587.33, 739.99, 880]) tone(f, 0.04, 0.7, "triangle"); }, 260);
}

function burst(freq: number, q: number, gain: number, decay: number, type: BiquadFilterType = "bandpass") {
  if (!ctx || muted) return;
  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer(decay + 0.05);
  const filter = ctx.createBiquadFilter();
  filter.type = type;
  filter.frequency.value = freq;
  filter.Q.value = q;
  const g = ctx.createGain();
  const t = ctx.currentTime;
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
  src.connect(filter).connect(g).connect(ctx.destination);
  src.start();
  src.stop(t + decay + 0.05);
}

function tone(freq: number, gain: number, decay: number, type: OscillatorType = "sine", slideTo?: number) {
  if (!ctx || muted) return;
  const osc = ctx.createOscillator();
  osc.type = type;
  const t = ctx.currentTime;
  osc.frequency.setValueAtTime(freq, t);
  if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t + decay);
  const g = ctx.createGain();
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
  osc.connect(g).connect(ctx.destination);
  osc.start();
  osc.stop(t + decay + 0.02);
}

/** The crack — scaled by contact quality: weak contact thuds, a
 *  barrelled ball snaps with a bright transient and barrel ring. */
export function batCrack(quality: number) {
  // Transient snap
  burst(2400 + quality * 2200, 0.9, 0.18 + quality * 0.5, 0.05 + quality * 0.05, "highpass");
  // Wood body
  burst(1500 + quality * 1300, 1.1, 0.22 + quality * 0.5, 0.13 + quality * 0.1);
  tone(150 + quality * 110, 0.2 + quality * 0.32, 0.16, "triangle", 68);
  if (quality > 0.8) {
    // Barrel ring on perfect contact + the ball tearing away
    tone(1180 + quality * 420, 0.07, 0.34, "sine", 900);
    burst(3200, 2.4, 0.07, 0.42);
  }
}

export function swingWhoosh() {
  burst(760, 2.4, 0.11, 0.2);
  burst(1500, 3, 0.05, 0.14);
}

export function mittPop() {
  burst(420, 1.4, 0.22, 0.1, "lowpass");
}

export function uiBlip() {
  tone(880, 0.06, 0.09, "square", 1320);
}

export function coinChime() {
  tone(1320, 0.09, 0.12, "square");
  setTimeout(() => tone(1760, 0.09, 0.22, "square"), 80);
}

export function fireworksPop() {
  burst(300, 0.8, 0.2, 0.5, "lowpass");
  burst(3200, 1, 0.08, 0.7);
}

export function vibrate(pattern: number | number[]) {
  try {
    navigator.vibrate?.(pattern);
  } catch {
    // unsupported — silent
  }
}

/** Ball thudding into the Jumbotron screen + electronic buzz. */
export function boardThud() {
  burst(190, 1.2, 0.55, 0.28, "lowpass");
  tone(98, 0.4, 0.35, "sine", 55);
  tone(1240, 0.07, 0.18, "square", 880);
}

/** Metallic clang off a foul pole. */
export function poleClang() {
  tone(2093, 0.22, 0.7, "triangle");
  tone(2960, 0.14, 0.5, "sine");
  tone(1568, 0.16, 0.85, "triangle");
  burst(3600, 2, 0.1, 0.12);
}

/** Padded-wall thump. */
export function wallThud() {
  burst(240, 1, 0.4, 0.22, "lowpass");
  tone(120, 0.28, 0.25, "sine", 70);
}
