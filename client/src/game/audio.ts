// Synthesized audio + haptics. No assets: everything is WebAudio.
// Context is created/resumed on first tap so iOS doesn't stay silent.
//
// The crowd is NOT a noise loop with a volume knob. It is layered
// discrete events over a quiet filtered bed:
//   * individual voices — sawtooth glottis through vowel formant
//     filters, each with its own pitch contour, vibrato and pan
//   * individual claps — triple micro-bursts, randomized pitch/pan
//   * whistles, gasps, groans, rhythmic combo clapping
//   * ambient chatter murmur — sparse quiet voices + vendor calls,
//     spectrally wandering so it never sits still like pink noise

let ctx: AudioContext | null = null;
let crowdGain: GainNode | null = null; // quiet bed only
let crowdBus: GainNode | null = null; // all discrete crowd events
let masterBus: GainNode | null = null; // everything, through one limiter
let sharedNoise: AudioBuffer | null = null;
/** Hard voice budgets. The board-hit pile-up (roar + cheer + organ +
 *  fireworks, each spawning dozens of voices, every voice allocating
 *  its own noise buffer) saturated the audio thread: stutter, then
 *  silence. Now buffers are shared and simultaneous voices/claps/SFX
 *  are capped — excess events are dropped, never queued. */
let activeVoices = 0;
let activeClaps = 0;
let activeSfx = 0;
const MAX_VOICES = 22;
const MAX_CLAPS = 26;
const MAX_SFX = 40;
let muted = false;
/** Ambient bed level the crowd settles back to (hushed mid-pitch). */
let crowdBase = 0.016;
/** How full the park is: Training sparse, Classic moderate,
 *  Arcade/Duel full. Scales bed, chatter and eruption size. */
let crowdDensity = 0.7;
let hushed = false;
/** Rotating variant counters so consecutive shots never reuse the
 *  exact same crack / cheer / organ voicing. */
let cheerVariant = 0;
let crackVariant = 0;
let organVariant = 0;

export function setCrowdDensity(d: number) {
  crowdDensity = Math.max(0.04, Math.min(1, d));
  crowdBase = (hushed ? 0.006 : 0.016) * (0.25 + crowdDensity * 0.75);
  if (ctx && crowdGain && !muted) {
    crowdGain.gain.setTargetAtTime(crowdBase, ctx.currentTime, 0.6);
  }
}

export function setMuted(m: boolean) {
  muted = m;
  if (ctx) {
    if (crowdGain) crowdGain.gain.setTargetAtTime(m ? 0 : crowdBase, ctx.currentTime, 0.2);
    if (crowdBus) crowdBus.gain.setTargetAtTime(m ? 0 : 1, ctx.currentTime, 0.1);
  }
}
export const isMuted = () => muted;

export function ensureAudio() {
  if (typeof window === "undefined") return;
  if (ctx && ctx.state === "closed") {
    // Graph died (OS interruption / device switch): rebuild cleanly
    // instead of staying silent for the rest of the session.
    ctx = null; crowdGain = null; crowdBus = null; masterBus = null;
    sharedNoise = null; activeVoices = 0; activeClaps = 0; activeSfx = 0;
  }
  if (!ctx) {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    ctx = new AC();
    ctx.onstatechange = () => {
      // iOS suspends/interrupts on calls, route changes, backgrounding.
      if (ctx && ctx.state !== "running" && ctx.state !== "closed" && !document.hidden) {
        void ctx.resume().catch(() => { /* next tap retries */ });
      }
    };
    startCrowd();
  }
  if (ctx.state !== "running") void ctx.resume().catch(() => { /* next tap retries */ });
}

const rnd = (lo: number, hi: number) => lo + Math.random() * (hi - lo);

/** One shared 2 s noise buffer for every burst/clap/breath — sources
 *  start at a random offset so repeats don't sound cloned. Allocating
 *  a fresh buffer per voice was the main-thread jank. */
function noiseBuffer(_seconds = 0): AudioBuffer {
  void _seconds;
  if (!sharedNoise) {
    sharedNoise = ctx!.createBuffer(1, ctx!.sampleRate * 2, ctx!.sampleRate);
    const data = sharedNoise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  return sharedNoise;
}
const noiseOffset = () => Math.random() * 1.4;

/** Stereo placement for a crowd event; falls back gracefully. */
function panOut(pan: number): AudioNode {
  if (!ctx || !crowdBus) return ctx!.destination;
  if (typeof ctx.createStereoPanner === "function") {
    const p = ctx.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    p.connect(crowdBus);
    return p;
  }
  return crowdBus;
}

function startCrowd() {
  if (!ctx) return;
  // One master limiter for crowd AND effects, so a board hit +
  // roar + organ stack compresses instead of clipping/stuttering.
  masterBus = ctx.createGain();
  masterBus.gain.value = 0.9;
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -16;
  comp.ratio.value = 8;
  comp.attack.value = 0.003;
  comp.release.value = 0.24;
  masterBus.connect(comp).connect(ctx.destination);
  crowdBus = ctx.createGain();
  crowdBus.gain.value = muted ? 0 : 1;
  crowdBus.connect(masterBus);

  // The bed: very quiet, spectrally wandering (two detuned bandpasses
  // swept by slow LFOs) — texture under the events, never the sound.
  crowdGain = ctx.createGain();
  crowdGain.gain.value = muted ? 0 : crowdBase;
  crowdGain.connect(crowdBus);
  for (const [freq, rate] of [[520, 0.07], [940, 0.11]] as const) {
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer(3);
    src.loop = true;
    src.playbackRate.value = rnd(0.9, 1.1);
    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.value = freq;
    filter.Q.value = 0.55;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = rate;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = freq * 0.35;
    lfo.connect(lfoGain).connect(filter.frequency);
    src.connect(filter).connect(crowdGain);
    src.start(0, noiseOffset());
    lfo.start();
  }
  // Ambient chatter: sparse individual voices + the odd vendor call.
  setInterval(() => {
    if (!ctx || muted || document.hidden) return;
    if (Math.random() < 0.75 * crowdDensity) {
      voice({
        at: 0, dur: rnd(0.14, 0.4), gain: rnd(0.004, 0.011),
        f0: rnd(95, 240), f1: rnd(95, 240), vowel: pickVowel(), pan: rnd(-0.9, 0.9),
      });
    }
    if (Math.random() < 0.1 * crowdDensity) vendorCall();
  }, 850);
}

const VOWELS = {
  ah: [730, 1090], oh: [570, 840], oo: [300, 870], eh: [530, 1840], ee: [270, 2290],
} as const;
type Vowel = keyof typeof VOWELS;
const pickVowel = (): Vowel => (Object.keys(VOWELS) as Vowel[])[Math.floor(Math.random() * 5)] as Vowel;

interface VoiceOpts {
  at: number; // delay seconds
  dur: number;
  gain: number;
  f0: number; // start pitch Hz
  f1: number; // end pitch Hz
  vowel: Vowel;
  pan: number;
  /** Pitch arc: rise then fall, like a shout. */
  arc?: number;
}

/** One human-ish voice: sawtooth glottis + breath noise through two
 *  formant bandpasses, with vibrato and a shout-shaped envelope. */
function voice(o: VoiceOpts) {
  if (!ctx || muted) return;
  if (activeVoices >= MAX_VOICES) return; // drop, never pile up
  activeVoices += 1;
  const t = ctx.currentTime + o.at;
  const out = panOut(o.pan);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, o.gain), t + Math.min(0.09, o.dur * 0.25));
  g.gain.setValueAtTime(Math.max(0.0002, o.gain), t + o.dur * 0.62);
  g.gain.exponentialRampToValueAtTime(0.0001, t + o.dur);
  g.connect(out);

  const osc = ctx.createOscillator();
  osc.type = "sawtooth";
  osc.frequency.setValueAtTime(o.f0, t);
  if (o.arc) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(50, o.f0 * o.arc), t + o.dur * 0.35);
  }
  osc.frequency.exponentialRampToValueAtTime(Math.max(50, o.f1), t + o.dur);
  // Vibrato, deeper as the shout sustains.
  const vib = ctx.createOscillator();
  vib.frequency.value = rnd(4.5, 6.5);
  const vibGain = ctx.createGain();
  vibGain.gain.setValueAtTime(0, t);
  vibGain.gain.linearRampToValueAtTime(o.f0 * 0.012, t + o.dur * 0.6);
  vib.connect(vibGain).connect(osc.frequency);

  const [fA, fB] = VOWELS[o.vowel];
  for (const [freq, q, level] of [[fA, 7, 1], [fB, 9, 0.55]] as const) {
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = freq * rnd(0.92, 1.08);
    bp.Q.value = q;
    const fg = ctx.createGain();
    fg.gain.value = level;
    osc.connect(bp).connect(fg).connect(g);
  }
  // Breathiness
  const breath = ctx.createBufferSource();
  breath.buffer = noiseBuffer(o.dur + 0.05);
  const bpF = ctx.createBiquadFilter();
  bpF.type = "bandpass";
  bpF.frequency.value = fB;
  bpF.Q.value = 1.2;
  const bg = ctx.createGain();
  bg.gain.value = 0.12;
  breath.connect(bpF).connect(bg).connect(g);

  osc.onended = () => { activeVoices = Math.max(0, activeVoices - 1); };
  osc.start(t); osc.stop(t + o.dur + 0.05);
  vib.start(t); vib.stop(t + o.dur + 0.05);
  breath.start(t, noiseOffset()); breath.stop(t + o.dur + 0.05);
}

/** One clap: three staggered micro-bursts (palms never hit once). */
function clap(at: number, gain: number, pan: number) {
  if (!ctx || muted) return;
  if (activeClaps >= MAX_CLAPS) return;
  activeClaps += 1;
  const out = panOut(pan);
  for (let i = 0; i < 3; i++) {
    const t = ctx.currentTime + at + i * rnd(0.008, 0.016);
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer(0.06);
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = rnd(1300, 2400);
    bp.Q.value = 1.1;
    const g = ctx.createGain();
    const level = gain * (i === 0 ? 1 : 0.55 - i * 0.15);
    g.gain.setValueAtTime(level, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
    src.connect(bp).connect(g).connect(out);
    if (i === 0) src.onended = () => { activeClaps = Math.max(0, activeClaps - 1); };
    src.start(t, noiseOffset());
    src.stop(t + 0.07);
  }
}

function whistle(at: number, gain: number, pan: number) {
  if (!ctx || muted) return;
  const t = ctx.currentTime + at;
  const osc = ctx.createOscillator();
  osc.type = "sine";
  const f = rnd(2100, 2800);
  osc.frequency.setValueAtTime(f, t);
  osc.frequency.exponentialRampToValueAtTime(f * rnd(1.12, 1.3), t + 0.16);
  osc.frequency.exponentialRampToValueAtTime(f * 0.94, t + rnd(0.35, 0.55));
  const trill = ctx.createOscillator();
  trill.frequency.value = rnd(24, 34);
  const trillGain = ctx.createGain();
  trillGain.gain.value = 55;
  trill.connect(trillGain).connect(osc.frequency);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.05);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.55);
  osc.connect(g).connect(panOut(pan));
  osc.start(t); osc.stop(t + 0.6);
  trill.start(t); trill.stop(t + 0.6);
}

/** Distant vendor: two falling calls, quiet and off to one side. */
function vendorCall() {
  const pan = rnd(-0.85, 0.85);
  const f0 = rnd(300, 420);
  voice({ at: 0, dur: 0.34, gain: 0.012, f0, f1: f0 * 0.82, vowel: "eh", pan, arc: 1.08 });
  voice({ at: 0.42, dur: 0.5, gain: 0.011, f0: f0 * 0.96, f1: f0 * 0.7, vowel: "oh", pan, arc: 1.05 });
}

export function crowdSwell(big: boolean) {
  crowdCheer(big ? 1 : 0.45);
}

/** Anticipation hush while the pitch is on its way; restore after. */
export function crowdHush(h: boolean) {
  hushed = h;
  crowdBase = (h ? 0.006 : 0.016) * (0.25 + crowdDensity * 0.75);
  if (!ctx || !crowdGain || muted) return;
  crowdGain.gain.setTargetAtTime(crowdBase, ctx.currentTime, h ? 0.3 : 0.6);
}

/** Crowd eruption scaled 0..1: a wall of individual shouting voices
 *  (formant swells, staggered entries), claps raining at random pans,
 *  whistles on top. Bigger level = more people, longer roar. */
export function crowdCheer(level: number, sustainSec = 0) {
  if (!ctx || muted) return;
  // Each eruption gets a different character: register, vowel mix
  // and clap density rotate so no two shots sound identical.
  const variant = cheerVariant++ % 4;
  const register = [1, 1.12, 0.9, 1.05][variant] as number;
  const leadVowel: Vowel = (["ah", "oh", "eh", "ah"] as Vowel[])[variant] as Vowel;
  const density = 0.3 + crowdDensity * 0.7;
  const voices = Math.min(16, Math.round((5 + level * 13) * density));
  const span = sustainSec > 0 ? sustainSec : 0.7 + level * 1.9;
  for (let i = 0; i < voices; i++) {
    const female = Math.random() < 0.42;
    const f0 = (female ? rnd(230, 380) : rnd(110, 210)) * register;
    // Sustained roar: voices enter in waves across the whole span,
    // not one burst that dies while the ball is still flying.
    const wave = sustainSec > 0
      ? Math.pow(Math.random(), 0.72) * Math.max(0.2, span - 1.1)
      : Math.random() * (0.06 + level * 0.22);
    voice({
      at: wave,
      dur: rnd(0.8, 1.5) + level * rnd(0.7, 1.9) + (sustainSec > 0 ? rnd(0.4, 1.4) : 0),
      gain: (0.012 + level * 0.02) * rnd(0.6, 1.25),
      f0, f1: f0 * rnd(0.78, 0.95),
      vowel: Math.random() < 0.55 ? leadVowel : pickVowel(),
      pan: rnd(-0.95, 0.95),
      arc: rnd(1.12, 1.35),
    });
  }
  const clapCount = Math.min(24, Math.round((6 + level * 20) * density * (sustainSec > 0 ? 1.4 : 1)));
  for (let i = 0; i < clapCount; i++) {
    clap(Math.pow(Math.random(), 1.25) * span, (0.02 + level * 0.045) * rnd(0.5, 1.2), rnd(-0.95, 0.95));
  }
  if (level > 0.55) {
    const whistles = Math.min(4, Math.round(level * 3 * density) + (sustainSec > 0 ? 2 : 0));
    for (let i = 0; i < whistles; i++) whistle(rnd(0.15, Math.max(0.4, span - 0.4)), 0.016, rnd(-0.9, 0.9));
  }
  // Bed lifts under the eruption and holds for the sustain, then settles.
  if (crowdGain) {
    const t = ctx.currentTime;
    crowdGain.gain.cancelScheduledValues(t);
    crowdGain.gain.setValueAtTime(Math.max(crowdGain.gain.value, crowdBase), t);
    crowdGain.gain.linearRampToValueAtTime(crowdBase + level * 0.032 * density, t + 0.25);
    if (sustainSec > 0) {
      crowdGain.gain.setValueAtTime(crowdBase + level * 0.03 * density, t + Math.max(0.3, sustainSec - 0.8));
    }
    crowdGain.gain.exponentialRampToValueAtTime(
      Math.max(0.004, crowdBase), t + Math.max(1.6 + level * 2.2, sustainSec + 0.9));
  }
}

/** The home-run roar: a big eruption that KEEPS GOING — first wave
 *  off the bat, second swell as it clears, chant + rhythmic claps
 *  riding over the top, organ riff underneath. Scaled by how far /
 *  how big the moment is (distance, combo, perfect, monster). */
export function crowdRoar(level: number, seconds = 5.2) {
  if (!ctx || muted) return;
  const lvl = Math.max(0.55, Math.min(1, level));
  crowdCheer(lvl, seconds);
  // One second swell timed to the ball clearing the wall. (Three
  // overlapping eruptions + rhythm + organ was the pile-up that
  // choked the audio thread on board hits.)
  setTimeout(() => { if (!muted) crowdCheer(Math.min(1, lvl + 0.06), Math.max(1.4, seconds - 2.4)); }, 1300);
  if (lvl > 0.8) {
    setTimeout(() => { if (!muted) organSting(); }, 520);
  }
}

/** Rhythmic clapping that builds with a combo — the whole park on
 *  the beat, a few voices chanting over it. */
export function crowdRhythm(combo: number) {
  if (!ctx || muted) return;
  const beats = Math.min(10, 4 + combo * 2);
  const interval = 60 / (132 + Math.min(30, combo * 6)); // tempo rises with combo
  for (let b = 0; b < beats; b++) {
    const at = b * interval;
    const hands = 5 + Math.min(6, combo);
    for (let i = 0; i < hands; i++) {
      clap(at + rnd(-0.018, 0.018), 0.03 * rnd(0.6, 1.2), rnd(-0.9, 0.9));
    }
    if (b % 2 === 0) {
      for (let i = 0; i < 2; i++) {
        const f0 = rnd(130, 300);
        voice({
          at, dur: interval * 0.92, gain: 0.014, f0, f1: f0 * 0.9,
          vowel: "oh", pan: rnd(-0.8, 0.8), arc: 1.1,
        });
      }
    }
  }
}

/** Rising gasp as a deep drive carries — breath + "oooh" climbing. */
export function crowdGasp() {
  if (!ctx || muted) return;
  for (let i = 0; i < Math.min(8, Math.round(9 * (0.3 + crowdDensity * 0.7))); i++) {
    const f0 = rnd(140, 320);
    voice({
      at: Math.random() * 0.12, dur: rnd(0.55, 0.9), gain: 0.013 * rnd(0.6, 1.2),
      f0, f1: f0 * rnd(1.18, 1.38), vowel: "oo", pan: rnd(-0.9, 0.9),
    });
  }
}

/** Collective groan for a whiff, foul or taken pitch: voices falling
 *  in pitch, a few disappointed claps dying out. */
export function crowdGroan() {
  if (!ctx || muted) return;
  for (let i = 0; i < Math.min(9, Math.round(11 * (0.3 + crowdDensity * 0.7))); i++) {
    const f0 = rnd(150, 330);
    voice({
      at: Math.random() * 0.14, dur: rnd(0.7, 1.15), gain: 0.015 * rnd(0.6, 1.2),
      f0, f1: f0 * rnd(0.62, 0.78), vowel: Math.random() < 0.6 ? "oh" : "oo",
      pan: rnd(-0.9, 0.9),
    });
  }
  for (let i = 0; i < 5; i++) clap(rnd(0.25, 0.8), 0.016, rnd(-0.8, 0.8));
}

/** Ballpark organ chord for board hits, combos and called shots. */
export function organSting() {
  if (!ctx || muted) return;
  // Rotating ballpark riffs — charge, fanfare, walk-up, rally.
  const riffs: number[][][] = [
    [[523.25, 659.25, 783.99, 1046.5], [587.33, 739.99, 880]],
    [[392, 523.25, 659.25], [440, 587.33, 739.99], [523.25, 659.25, 783.99, 1046.5]],
    [[659.25, 783.99, 1046.5], [783.99, 987.77, 1174.66]],
    [[440, 554.37, 659.25, 880], [493.88, 622.25, 739.99, 987.77]],
  ];
  const riff = riffs[organVariant++ % riffs.length] as number[][];
  riff.forEach((chord, i) => {
    setTimeout(() => {
      for (const f of chord) {
        tone(f, 0.042, 0.8, "triangle");
        tone(f * 2, 0.013, 0.55, "sine");
      }
    }, i * 270);
  });
}
function burst(freq: number, q: number, gain: number, decay: number, type: BiquadFilterType = "bandpass") {
  if (!ctx || muted) return;
  if (activeSfx >= MAX_SFX) return;
  activeSfx += 1;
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
  src.connect(filter).connect(g).connect(masterBus ?? ctx.destination);
  src.onended = () => { activeSfx = Math.max(0, activeSfx - 1); };
  src.start(t, noiseOffset());
  src.stop(t + decay + 0.05);
}

function tone(freq: number, gain: number, decay: number, type: OscillatorType = "sine", slideTo?: number) {
  if (!ctx || muted) return;
  if (activeSfx >= MAX_SFX) return;
  activeSfx += 1;
  const osc = ctx.createOscillator();
  osc.type = type;
  const t = ctx.currentTime;
  osc.frequency.setValueAtTime(freq, t);
  if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t + decay);
  const g = ctx.createGain();
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
  osc.connect(g).connect(masterBus ?? ctx.destination);
  osc.onended = () => { activeSfx = Math.max(0, activeSfx - 1); };
  osc.start();
  osc.stop(t + decay + 0.02);
}

/** The crack — scaled by contact quality AND varied per shot:
 *  rotating detune/body so consecutive hits never sound cloned,
 *  foul tips tick, grounders thud, monsters boom. */
export function batCrack(quality: number, kind = "") {
  const variant = crackVariant++ % 5;
  const detune = [1, 1.09, 0.92, 1.16, 0.97][variant] as number;
  const jitter = rnd(0.94, 1.07);
  if (kind === "foul") {
    burst(2900 * detune, 2.2, 0.16, 0.07, "highpass");
    tone(720 * detune, 0.08, 0.1, "triangle", 420);
    return;
  }
  if (kind === "grounder") {
    burst(900 * detune, 1.2, 0.3, 0.12);
    tone(128 * detune, 0.3, 0.18, "triangle", 62);
    return;
  }
  // Transient snap
  burst((2400 + quality * 2200) * detune * jitter, 0.9, 0.18 + quality * 0.5, 0.05 + quality * 0.05, "highpass");
  // Wood body
  burst((1500 + quality * 1300) * detune, 1.1, 0.22 + quality * 0.5, 0.13 + quality * 0.1);
  tone((150 + quality * 110) * detune, 0.2 + quality * 0.32, 0.16, "triangle", 68);
  if (quality > 0.8) {
    // Barrel ring on perfect contact + the ball tearing away
    tone((1180 + quality * 420) * detune, 0.07, 0.34, "sine", 900 * detune);
    burst(3200 * jitter, 2.4, 0.07, 0.42);
  }
  if (kind === "monster") {
    burst(210, 0.8, 0.5, 0.55, "lowpass");
    tone(82, 0.42, 0.5, "sine", 44);
  }
}

export function swingWhoosh() {
  const j = rnd(0.88, 1.14);
  burst(760 * j, 2.4, 0.11, 0.2);
  burst(1500 * j, 3, 0.05, 0.14);
}

export function mittPop() {
  burst(420 * rnd(0.9, 1.12), 1.4, 0.22, 0.1, "lowpass");
}

/** Missed ball thudding into the dirt behind the plate. */
export function ballBounce(strength = 0.5) {
  burst(190 * rnd(0.9, 1.1), 0.5 + strength, 0.16, 0.07 + strength * 0.06, "lowpass");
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
  burst(190 * rnd(0.92, 1.1), 1.2, 0.55, 0.28, "lowpass");
  tone(98, 0.4, 0.35, "sine", 55);
  tone(1240, 0.07, 0.18, "square", 880);
}

/** Ball smacking a floodlight head: metal clang + lamp buzz + sparkle. */
export function floodlightZap() {
  const j = rnd(0.96, 1.05);
  tone(1760 * j, 0.2, 0.6, "triangle");
  tone(2637 * j, 0.16, 0.45, "sine");
  tone(120, 0.3, 0.3, "square", 60); // mains buzz dying
  burst(4200, 2.5, 0.14, 0.16);
  burst(900, 1.4, 0.3, 0.2, "lowpass");
}

/** Metallic clang off a foul pole. */
export function poleClang() {
  const j = rnd(0.96, 1.05);
  tone(2093 * j, 0.22, 0.7, "triangle");
  tone(2960 * j, 0.14, 0.5, "sine");
  tone(1568 * j, 0.16, 0.85, "triangle");
  burst(3600, 2, 0.1, 0.12);
}

/** Padded-wall thump. */
export function wallThud() {
  burst(240, 1, 0.4, 0.22, "lowpass");
  tone(120, 0.28, 0.25, "sine", 70);
}

/** Critical-shot sting — rising synth sweep + sparkle, bigger by tier.
 *  Fires at contact the moment a critical trigger is met, so the
 *  player hears WHY the replay is coming before it starts. */
export function criticalSting(tier: number) {
  if (!ctx || muted) return;
  const base = 660 + tier * 110;
  tone(base, 0.09, 0.5, "sawtooth", base * 2);
  tone(base * 1.5, 0.06, 0.55, "triangle", base * 3);
  setTimeout(() => tone(base * 2, 0.08, 0.4, "square", base * 2.5), 90);
  if (tier >= 2) setTimeout(() => organSting(), 140);
  if (tier >= 3) {
    setTimeout(() => fireworksPop(), 220);
    setTimeout(() => fireworksPop(), 480);
  }
  burst(5200, 1.2, 0.05 + tier * 0.02, 0.5, "highpass");
}

/** Item-ball homer effects — each ball sounds like what it does. */
export function itemBallFx(kind: string) {
  if (!ctx || muted) return;
  switch (kind) {
    case "fireball":
      burst(700, 0.7, 0.32, 0.7, "lowpass"); // whoosh of flame
      tone(220, 0.14, 0.6, "sawtooth", 880);
      break;
    case "bombball":
      burst(120, 0.6, 0.65, 0.9, "lowpass"); // deep boom
      tone(64, 0.5, 0.9, "sine", 32);
      setTimeout(() => burst(2800, 1, 0.12, 0.5, "highpass"), 60);
      break;
    case "freezeball":
      tone(1568, 0.08, 0.7, "sine", 2349); // ice shimmer up
      tone(2093, 0.06, 0.8, "triangle", 3136);
      burst(6400, 2, 0.05, 0.6, "highpass");
      break;
    case "twisterball":
      burst(480, 3, 0.2, 0.8); // swirling wind band
      tone(392, 0.07, 0.7, "triangle", 1175);
      break;
    case "doubleball":
      coinChime();
      setTimeout(() => coinChime(), 130);
      break;
    case "lifeball":
      tone(523.25, 0.08, 0.4, "triangle");
      setTimeout(() => tone(783.99, 0.08, 0.5, "triangle"), 120);
      break;
    case "heavyball":
      burst(90, 0.6, 0.7, 0.95, "lowpass"); // iron clang-boom
      tone(58, 0.6, 0.95, "sine", 30);
      tone(1244, 0.18, 0.4, "triangle", 932);
      break;
    case "ghostball":
      tone(1174, 0.1, 0.7, "sine", 587); // spooky slide down…
      setTimeout(() => tone(1568, 0.08, 0.8, "sine", 2349), 110); // …and back
      break;
    case "multiball":
      coinChime();
      setTimeout(() => coinChime(), 100);
      setTimeout(() => coinChime(), 200);
      break;
    case "magnetball":
      tone(330, 0.12, 0.6, "sawtooth", 990); // zap pull
      burst(2400, 2, 0.08, 0.4, "highpass");
      break;
    case "rocketball":
      burst(900, 0.8, 0.4, 0.85, "lowpass"); // launch roar
      tone(196, 0.16, 0.7, "sawtooth", 1568);
      break;
    case "moonball":
      tone(784, 0.1, 0.9, "sine", 1046); // dreamy float
      setTimeout(() => tone(1046, 0.08, 1, "triangle", 1318), 140);
      break;
    case "giantball":
      burst(300, 1, 0.3, 0.7, "lowpass"); // beach-ball boing
      tone(262, 0.14, 0.5, "triangle", 523);
      break;
    case "tinyball":
      tone(2093, 0.06, 0.35, "square", 3136); // pinpoint ping
      setTimeout(() => coinChime(), 90);
      break;
    case "targetball":
      tone(1568, 0.07, 0.5, "square"); // bullseye ding-ding
      setTimeout(() => tone(2093, 0.07, 0.65, "square"), 90);
      setTimeout(() => tone(2637, 0.07, 0.8, "square"), 180);
      break;
    default:
      break;
  }
}

/** Release cue for a special ball — a short signature sound as it
 *  leaves the hand, paired with the hint chip, so ears learn the
 *  roster too. Quiet: it must not mask the pitch read. */
export function specialCue(kind: string) {
  if (!ctx || muted) return;
  switch (kind) {
    case "heavyball": tone(82, 0.14, 0.45, "sine", 55); break;
    case "ghostball": tone(1318, 0.08, 0.55, "sine", 880); break;
    case "multiball":
      tone(988, 0.06, 0.3, "triangle");
      setTimeout(() => tone(1318, 0.06, 0.3, "triangle"), 70);
      setTimeout(() => tone(1760, 0.06, 0.35, "triangle"), 140);
      break;
    case "magnetball": tone(440, 0.1, 0.4, "sawtooth", 880); break;
    case "rocketball": burst(1400, 1.2, 0.16, 0.5); break;
    case "moonball": tone(659, 0.09, 0.8, "sine", 784); break;
    case "giantball": tone(196, 0.12, 0.5, "triangle", 262); break;
    case "tinyball": tone(2637, 0.05, 0.25, "square"); break;
    case "targetball":
      tone(1568, 0.06, 0.3, "square");
      setTimeout(() => tone(1568, 0.06, 0.3, "square"), 110);
      break;
    case "goldball": coinChime(); break;
    case "bombball": tone(98, 0.12, 0.4, "sine", 65); break;
    case "freezeball": tone(2093, 0.06, 0.5, "sine", 2637); break;
    case "fireball": burst(800, 0.8, 0.18, 0.45, "lowpass"); break;
    case "twisterball": burst(520, 3, 0.22, 0.5); break;
    case "doubleball":
      tone(1318, 0.06, 0.3, "square");
      setTimeout(() => tone(1318, 0.06, 0.3, "square"), 90);
      break;
    case "lifeball": tone(784, 0.08, 0.45, "triangle"); break;
    default: break;
  }
}

/** Bullpen change — short organ walk-up for the new arm. */
export function bullpenSting() {
  if (!ctx || muted) return;
  [392, 523.25, 659.25].forEach((f, i) => {
    setTimeout(() => tone(f, 0.05, 0.45, "triangle"), i * 150);
  });
}
