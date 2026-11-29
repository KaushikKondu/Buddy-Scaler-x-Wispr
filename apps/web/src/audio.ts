import type { MicVAD } from "@ricky0123/vad-web";
import { useBuddy } from "./store";
import { DEMO, send } from "./socket";

let vad: MicVAD | null = null;
// Web demo only: the browser's own speech recognition stands in for local Whisper.
type Rec = { lang: string; continuous: boolean; interimResults: boolean; start(): void; stop(): void; abort(): void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null; onend: (() => void) | null };
let rec: Rec | null = null;
let recPaused = false;

function demoMicOn() {
  const s = useBuddy.getState();
  const W = window as unknown as { SpeechRecognition?: new () => Rec; webkitSpeechRecognition?: new () => Rec };
  const SR = W.SpeechRecognition ?? W.webkitSpeechRecognition;
  if (!SR) { s.set({ micError: "This browser has no speech recognition here. Type commands instead, or run the Docker version for full voice." }); return; }
  rec = new SR();
  rec.lang = "en-IN"; rec.continuous = true; rec.interimResults = false;
  rec.onresult = (e) => {
    const r = e.results[e.results.length - 1];
    if (!r?.isFinal || isSpeaking()) return;
    const text = r[0]?.transcript?.trim();
    if (text) send({ type: "text", text, source: "voice" });
  };
  rec.onerror = (e) => {
    if (e.error === "not-allowed" || e.error === "service-not-allowed" || e.error === "audio-capture") {
      rec = null;
      useBuddy.getState().set({ micOn: false, uiState: "idle", micError: "The microphone is blocked in this preview. Type commands below, or run the Docker version for full voice." });
    }
  };
  rec.onend = () => { if (rec && useBuddy.getState().micOn && !recPaused) { try { rec.start(); } catch { /* already started */ } } };
  try { rec.start(); } catch { /* ignore */ }
  s.set({ micOn: true, micError: null, uiState: "listening" });
  send({ type: "mic", on: true });
}
let stream: MediaStream | null = null;
let speakingUntil = 0;

/** Encode 16 kHz mono float samples as a 16-bit PCM WAV file. */
export function encodeWav(samples: Float32Array, sampleRate = 16000): Uint8Array {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const w = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2, true); w(8, "WAVE"); w(12, "fmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, "data");
  v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Uint8Array(buf);
}

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export async function micOn(): Promise<void> {
  if (DEMO) { demoMicOn(); return; }
  const s = useBuddy.getState();
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    s.set({ micError: "Microphone needs localhost or HTTPS. Use text input instead." });
    return;
  }
  try {
    const { MicVAD } = await import("@ricky0123/vad-web");
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    vad = await MicVAD.new({
      stream,
      model: "v5",
      baseAssetPath: "/vad/",
      onnxWASMBasePath: "/vad/",
      positiveSpeechThreshold: 0.6,
      negativeSpeechThreshold: 0.45,
      redemptionFrames: 63, // 2 s of silence (63 x 32 ms frames) ends the utterance, so mid-sentence pauses don't cut it
      minSpeechFrames: 9, // ignore blips shorter than ~300 ms
      preSpeechPadFrames: 10,
      onSpeechStart: () => { if (!isSpeaking()) useBuddy.getState().set({ uiState: "listening" }); },
      onSpeechEnd: (audio: Float32Array) => {
        // Never transcribe while (or right after) Buddy is talking: that would be Buddy's own voice.
        if (isSpeaking() || audio.length > 16000 * 8) return;
        send({ type: "audio", wavBase64: toBase64(encodeWav(audio)) });
      },
    });
    vad.start();
    s.set({ micOn: true, micError: null, uiState: "listening" });
    send({ type: "mic", on: true });
  } catch (e) {
    micOff();
    s.set({ micError: `Microphone unavailable: ${(e as Error).message}. Use text input.` });
  }
}

export function micOff() {
  if (rec) { const r = rec; rec = null; try { r.abort(); } catch { /* ignore */ } }
  vad?.pause();
  vad?.destroy();
  vad = null;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  window.speechSynthesis?.cancel();
  useBuddy.getState().set({ micOn: false, uiState: "idle", speaking: false });
  send({ type: "mic", on: false });
}

function isSpeaking() { return useBuddy.getState().speaking || Date.now() < speakingUntil; }

/** Speak a reply in English. The VAD is paused while speaking and for 300 ms after. */
export function speak(text: string) {
  const synth = window.speechSynthesis;
  if (!synth) return;
  const u = new SpeechSynthesisUtterance(text.replace(/₹/g, "rupees "));
  const voices = synth.getVoices();
  u.voice = voices.find((v) => v.lang === "en-IN") ?? voices.find((v) => v.lang.startsWith("en")) ?? null;
  u.lang = u.voice?.lang ?? "en-IN";
  u.rate = 1.05;
  const s = useBuddy.getState();
  u.onstart = () => { s.set({ speaking: true }); vad?.pause(); if (rec) { recPaused = true; try { rec.abort(); } catch { /* ignore */ } } };
  const done = () => {
    speakingUntil = Date.now() + 300;
    useBuddy.getState().set({ speaking: false });
    setTimeout(() => { if (rec && recPaused) { recPaused = false; try { rec.start(); } catch { /* ignore */ } } if (useBuddy.getState().micOn) { vad?.start(); const st = useBuddy.getState(); if (["responding", "completed", "error"].includes(st.uiState)) st.set({ uiState: "listening" }); } }, 300);
  };
  u.onend = done;
  u.onerror = done;
  synth.speak(u);
}
