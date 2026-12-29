// Synthesized audio + haptics. No assets: bat crack, crowd swell, whoosh,
// UI blips are all WebAudio. Context is created/resumed on first tap so
// iOS doesn't stay silent.

let ctx: AudioContext | null = null;
let crowdGain: GainNode | null = null;
let muted = false;

export function setMuted(m: boolean) {
  muted = m;
  if (crowdGain && ctx) crowdGain.gain.setTargetAtTime(m ? 0 : 0.035, ctx.currentTime, 0.2);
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
  if (!ctx || !crowdGain || muted) return;
  const t = ctx.currentTime;
  crowdGain.gain.cancelScheduledValues(t);
  crowdGain.gain.setValueAtTime(crowdGain.gain.value, t);
  crowdGain.gain.linearRampToValueAtTime(big ? 0.16 : 0.08, t + 0.25);
  crowdGain.gain.exponentialRampToValueAtTime(0.035, t + (big ? 3.2 : 1.6));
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

/** The crack — scaled by contact quality. */
export function batCrack(quality: number) {
  burst(1800 + quality * 1400, 1.1, 0.25 + quality * 0.55, 0.14 + quality * 0.1);
  tone(160 + quality * 90, 0.22 + quality * 0.3, 0.16, "triangle", 70);
}

export function swingWhoosh() {
  burst(900, 2.2, 0.10, 0.18);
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
