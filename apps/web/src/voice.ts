// Live voice analysis for the tuning dial and the speaker grille: pitch (fundamental frequency) and energy of
// the trader's voice, read from the same microphone stream the VAD uses, plus a pulse for every word Buddy speaks.
// Runs outside React: subscribers read the latest frame on their own animation loop, so nothing re-renders per frame.

export interface VoiceFrame {
  /** Seconds since analysis started (performance clock). */
  t: number;
  /** Fundamental frequency in Hz, or null when the frame is unvoiced or silent. */
  pitch: number | null;
  /** Loudness 0..1 (RMS, gently compressed). */
  energy: number;
}

export const PITCH_MIN = 70;
export const PITCH_MAX = 400;
const HISTORY_S = 3.2;

let ctx: AudioContext | null = null;
let source: MediaStreamAudioSourceNode | null = null;
let analyser: AnalyserNode | null = null;
let raf = 0;
let buf: Float32Array<ArrayBuffer> | null = null;
const history: VoiceFrame[] = [];
let lastPitches: number[] = [];
const wordListeners = new Set<(t: number) => void>();
let lastWordAt = -1;

/** Normalised autocorrelation pitch estimate over a 2x-decimated window; null when not clearly periodic. */
function detectPitch(samples: Float32Array, sampleRate: number): number | null {
  const n = samples.length >> 1;
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = (samples[2 * i]! + samples[2 * i + 1]!) * 0.5;
  const sr = sampleRate / 2;
  const minLag = Math.floor(sr / PITCH_MAX);
  const maxLag = Math.min(n - 1, Math.ceil(sr / PITCH_MIN));
  let energy0 = 0;
  for (let i = 0; i < n; i++) energy0 += x[i]! * x[i]!;
  if (energy0 < 1e-4) return null;
  let best = -1, bestLag = -1;
  const corr = new Float32Array(maxLag + 2);
  for (let lag = minLag; lag <= maxLag; lag++) {
    let c = 0, e = 0;
    for (let i = 0; i < n - lag; i++) { c += x[i]! * x[i + lag]!; e += x[i + lag]! * x[i + lag]!; }
    const r = c / Math.sqrt(energy0 * e + 1e-12);
    corr[lag] = r;
    if (r > best) { best = r; bestLag = lag; }
  }
  if (best < 0.55 || bestLag <= minLag) return null; // not voiced enough to trust
  // Parabolic interpolation around the peak for sub-sample accuracy.
  const a = corr[bestLag - 1] ?? best, b = best, c = corr[bestLag + 1] ?? best;
  const shift = (a - c) / (2 * (a - 2 * b + c) || 1);
  const f = sr / (bestLag + (Number.isFinite(shift) ? shift : 0));
  return f >= PITCH_MIN && f <= PITCH_MAX ? f : null;
}

function tick() {
  raf = requestAnimationFrame(tick);
  if (!analyser || !buf || !ctx) return;
  analyser.getFloatTimeDomainData(buf);
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i]! * buf[i]!;
  const rms = Math.sqrt(sum / buf.length);
  const energy = Math.min(1, Math.pow(rms * 9, 0.7));
  let pitch = energy > 0.08 ? detectPitch(buf, ctx.sampleRate) : null;
  // Median of the last three voiced estimates removes octave jumps without lagging the contour.
  if (pitch !== null) {
    lastPitches = [...lastPitches.slice(-2), pitch];
    pitch = [...lastPitches].sort((p, q) => p - q)[Math.floor(lastPitches.length / 2)]!;
  } else lastPitches = [];
  const t = performance.now() / 1000;
  history.push({ t, pitch, energy });
  while (history.length && t - history[0]!.t > HISTORY_S) history.shift();
}

/** Start analysing a live microphone stream (call once the mic is on). Safe to call repeatedly. */
export function attachVoice(stream: MediaStream) {
  detachVoice();
  try {
    ctx = new AudioContext();
    source = ctx.createMediaStreamSource(stream);
    analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    source.connect(analyser); // analysis only: never routed to the speakers
    buf = new Float32Array(analyser.fftSize);
    // A context created outside a direct user gesture can start suspended; analysis needs it running.
    if (ctx.state === "suspended") void ctx.resume().catch(() => undefined);
    raf = requestAnimationFrame(tick);
  } catch {
    detachVoice();
  }
}

export function detachVoice() {
  cancelAnimationFrame(raf);
  raf = 0;
  try { source?.disconnect(); } catch { /* already gone */ }
  void ctx?.close().catch(() => undefined);
  ctx = null; source = null; analyser = null; buf = null;
  history.length = 0;
  lastPitches = [];
}

/** The last ~3 seconds of frames, oldest first. Read-only. */
export function voiceHistory(): readonly VoiceFrame[] {
  return history;
}

/** The newest frame, or a silent one when the mic is off. */
export function latestVoice(): VoiceFrame {
  return history[history.length - 1] ?? { t: performance.now() / 1000, pitch: null, energy: 0 };
}

/** Buddy's text-to-speech reached a word boundary: the dial and grille pulse with Buddy's own voice. */
export function buddyWord() {
  lastWordAt = performance.now() / 1000;
  wordListeners.forEach((fn) => fn(lastWordAt));
}
export function onBuddyWord(fn: (t: number) => void): () => void {
  wordListeners.add(fn);
  return () => { wordListeners.delete(fn); };
}
/** Seconds since Buddy last spoke a word (Infinity if never). */
export function sinceBuddyWord(): number {
  return lastWordAt < 0 ? Infinity : performance.now() / 1000 - lastWordAt;
}
