import type { MicVAD } from "@ricky0123/vad-web";
import { encodeWav, toBase64 } from "./wav";
import { bargeInActive, PAUSE, useBuddy } from "./store";
import { DEMO, send } from "./socket";
import { attachVoice, buddyWord, detachVoice } from "./voice";
import { isElectron, recogniserErrorAction, speechRoute } from "./voice-route";
import { PTT_GUARD_MS, PttGate } from "./ptt";

// The engine needs to know when Buddy is speaking: a push-to-talk hold that starts then is a barge-in.
useBuddy.subscribe((s, prev) => { if (s.speaking !== prev.speaking) send({ type: "speaking", speaking: s.speaking }); });

// ---------------------------------------------------------------------------
// Push-to-talk (desktop): the floating pill records while the talk key is held; this window steps aside.
// ---------------------------------------------------------------------------
const ptt = new PttGate();
let pttResume: ReturnType<typeof setTimeout> | undefined;

/** The talk key went down (stop talking, stop listening) or up (listen again shortly after). */
export function onPtt(down: boolean) {
  clearTimeout(pttResume);
  if (down) {
    ptt.down(Date.now());
    stopSpeaking();
    pauseListening();
    return;
  }
  ptt.up(Date.now());
  pttResume = setTimeout(resumeListening, PTT_GUARD_MS);
}

// ---------------------------------------------------------------------------
// Voice output: pick the most natural voice available and speak numbers the way traders say them.
// ---------------------------------------------------------------------------

const NOVELTY = /\b(Albert|Bad News|Bahh|Bells|Boing|Bubbles|Cellos|Good News|Jester|Organ|Superstar|Trinoids|Whisper|Wobble|Zarvox|Fred|Junior|Ralph|Kathy|Grandma|Grandpa|Eddy|Flo|Reed|Rocko|Sandy|Shelley)\b/i;

/** Higher is more human-sounding. Premium/enhanced/neural voices beat the default compact ones. */
export function voiceScore(v: SpeechSynthesisVoice): number {
  if (!v.lang.toLowerCase().startsWith("en")) return -1000;
  let s = 0;
  if (NOVELTY.test(v.name)) s -= 500;
  if (/(premium|enhanced|neural|natural|siri)/i.test(v.name)) s += 60;
  // On-device voices start speaking instantly (the desktop app uses macOS's local Samantha); Chrome's Google
  // voices are streamed from the network and add a noticeable delay before the first word.
  if (v.localService) s += 30;
  if (/google/i.test(v.name)) s += 10;
  if (/microsoft .* online/i.test(v.name)) s += 40;
  if (/compact/i.test(v.name)) s -= 20;
  if (v.lang === "en-IN") s += 15;
  else if (v.lang === "en-GB") s += 5;
  return s;
}

export function englishVoices(): SpeechSynthesisVoice[] {
  const synth = window.speechSynthesis;
  if (!synth) return [];
  return synth.getVoices().filter((v) => voiceScore(v) > -500).sort((a, b) => voiceScore(b) - voiceScore(a));
}

function chosenVoice(): SpeechSynthesisVoice | null {
  const voices = englishVoices();
  const wanted = useBuddy.getState().voiceURI;
  return voices.find((v) => v.voiceURI === wanted) ?? voices[0] ?? null;
}

const crore = 1e7, lakh = 1e5;
function rupeesToWords(n: number): string {
  if (n >= crore) return `${+(n / crore).toFixed(2)} crore rupees`;
  if (n >= lakh) return `${+(n / lakh).toFixed(2)} lakh rupees`;
  return `${+n.toFixed(2)} rupees`;
}

/** Make written replies sound natural: ₹ amounts in lakh/crore, CE/PE as call/put, symbols as words. */
export function speakable(text: string): string {
  return text
    .replace(/₹\s?([\d,]+(?:\.\d+)?)/g, (_, n: string) => rupeesToWords(Number(n.replace(/,/g, ""))))
    .replace(/\bBANKNIFTY\b/g, "Bank Nifty").replace(/\bFINNIFTY\b/g, "Fin Nifty").replace(/\bMIDCPNIFTY\b/g, "Midcap Nifty")
    .replace(/\bCE\b/g, "call").replace(/\bPE\b/g, "put").replace(/\bFUT\b/g, "future").replace(/P&L/g, "P and L")
    .replace(/·/g, ",")
    .replace(/\b([A-Z]{4,})\b/g, (w) => w.charAt(0) + w.slice(1).toLowerCase());
}

let speakingUntil = 0;
function isSpeaking() { return useBuddy.getState().speaking || Date.now() < speakingUntil; }

/** Stop talking immediately (used when the trader interrupts). */
export function stopSpeaking() {
  window.speechSynthesis?.cancel();
  speakingUntil = 0;
  useBuddy.getState().set({ speaking: false });
}

export function speak(text: string, force = false) {
  const synth = window.speechSynthesis;
  if (!synth) return;
  if (!ptt.canSpeak()) return; // the talk key is held: speech would play into the pill's recording (the pill shows replies)
  synth.cancel(); // never queue: the newest reply wins
  const u = new SpeechSynthesisUtterance(speakable(text));
  const voice = chosenVoice();
  u.voice = voice;
  u.lang = voice?.lang ?? "en-IN";
  u.rate = 1.1; // ~200 words a minute, like the desktop app
  u.pitch = 1;
  const barge = bargeInActive() && !force;
  // Mark Buddy as speaking right away (onstart can fire late or not at all) and stop listening unless barge-in is on.
  useBuddy.getState().set({ speaking: true });
  if (!barge) pauseListening();
  u.onstart = () => { useBuddy.getState().set({ speaking: true }); };
  const done = () => {
    // Keep ignoring the mic briefly after speech ends: speakers and the room keep ringing for a moment.
    speakingUntil = Date.now() + (barge ? 0 : 700);
    useBuddy.getState().set({ speaking: false });
    setTimeout(() => {
      resumeListening();
      const st = useBuddy.getState();
      if (st.micOn && ["responding", "completed", "error"].includes(st.uiState)) st.set({ uiState: "listening" });
    }, barge ? 0 : 700);
  };
  u.onboundary = (e) => { if (e.name === "word") buddyWord(); }; // the dial and grille pulse with each word Buddy says
  u.onend = done;
  u.onerror = done;
  synth.speak(u);
}

// ---------------------------------------------------------------------------
// Voice input: Silero VAD + local Whisper (Docker), or the browser recogniser in the web demo.
// With "interrupt by voice" on, the mic stays open while Buddy speaks; starting to talk stops Buddy.
// ---------------------------------------------------------------------------

let vad: MicVAD | null = null;
let stream: MediaStream | null = null;
let startedWhileSpeaking = false;
let segment: { start: number } | null = null;

type Rec = { lang: string; continuous: boolean; interimResults: boolean; start(): void; stop(): void; abort(): void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null; onend: (() => void) | null };
let rec: Rec | null = null;
let recPaused = false;

function pauseListening() {
  vad?.pause();
  if (rec) { recPaused = true; try { rec.abort(); } catch { /* ignore */ } }
}
function resumeListening() {
  if (!useBuddy.getState().micOn) return;
  if (!ptt.canResume()) return; // e.g. stopping Buddy's speech at key-down ends it, and its handler resumes the mic
  vad?.start();
  if (rec && recPaused) { recPaused = false; try { rec.start(); } catch { /* already running */ } }
}

export { encodeWav } from "./wav";

function demoMicOn() {
  const s = useBuddy.getState();
  const W = window as unknown as { SpeechRecognition?: new () => Rec; webkitSpeechRecognition?: new () => Rec };
  const SR = W.SpeechRecognition ?? W.webkitSpeechRecognition;
  if (!SR) { s.set({ micError: "This browser has no speech recognition here. Type commands instead, or run the Docker version for full voice." }); return; }
  rec = new SR();
  rec.lang = "en-IN"; rec.continuous = true; rec.interimResults = false;
  rec.onresult = (e) => {
    const r = e.results[e.results.length - 1];
    if (!r?.isFinal) return;
    const text = r[0]?.transcript?.trim();
    if (!text) return;
    const barge = isSpeaking();
    if (barge && !bargeInActive()) return;
    if (barge) stopSpeaking();
    send({ type: "text", text, source: "voice", bargeIn: barge });
  };
  let errorsInARow = 0;
  rec.onerror = (e) => {
    errorsInARow++;
    const action = recogniserErrorAction(e.error, errorsInARow);
    if (action === "continue") return;
    // Stop for good: otherwise onend restarts it and a dead service loops several times a second.
    const dead = rec; rec = null;
    try { dead?.abort(); } catch { /* ignore */ }
    detachVoice(); stream?.getTracks().forEach((t) => t.stop()); stream = null;
    useBuddy.getState().set({ micOn: false, uiState: "idle", micError: action === "stop-blocked"
      ? "The microphone is blocked in this preview. Type commands below, or run the Docker version for full voice."
      : "Speech recognition isn't reachable here. Type commands below." });
    send({ type: "mic", on: false });
  };
  const heard = rec.onresult;
  rec.onresult = (e) => { errorsInARow = 0; heard?.(e); };
  rec.onend = () => { if (rec && useBuddy.getState().micOn && !recPaused) { try { rec.start(); } catch { /* already started */ } } };
  try { rec.start(); } catch { /* ignore */ }
  // The browser recogniser hides its audio, so open the mic separately just to draw the voice on the dial.
  void navigator.mediaDevices?.getUserMedia?.({ audio: true }).then((st) => { stream = st; attachVoice(st); }).catch(() => undefined);
  s.set({ micOn: true, micError: null, uiState: "listening" });
  send({ type: "mic", on: true });
}

/** Headphones (AirPods, wired, headsets) mean Buddy's voice won't reach the mic, so interrupting by voice is safe. */
async function detectHeadphones() {
  try {
    const devs = await navigator.mediaDevices.enumerateDevices();
    const labels = devs.filter((d) => d.deviceId === "default" || d.kind === "audiooutput").map((d) => d.label).join(" ");
    const outDefault = devs.find((d) => d.kind === "audiooutput" && d.deviceId === "default")?.label ?? "";
    const inDefault = devs.find((d) => d.kind === "audioinput" && d.deviceId === "default")?.label ?? "";
    const re = /airpods|headphone|headset|earphone|earbud|buds|jabra|bose|beats|wh-1000|wf-1000|sennheiser/i;
    useBuddy.getState().set({ headphones: re.test(outDefault) || re.test(inDefault) || (!outDefault && re.test(labels)) });
  } catch { useBuddy.getState().set({ headphones: false }); }
}

export async function micOn(): Promise<void> {
  const route = speechRoute({ demo: DEMO, electron: isElectron(navigator.userAgent), health: useBuddy.getState().health });
  if (route === "unavailable") {
    useBuddy.getState().set({ micOn: false, uiState: "idle", micError: "Voice is unavailable: Buddy's local speech engine isn't running. Restart Buddy to try again; you can type commands meanwhile." });
    return;
  }
  if (route === "browser") { demoMicOn(); return; }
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
      redemptionFrames: PAUSE[useBuddy.getState().pausePref]?.frames ?? 31, // silence that ends the utterance: 1 s unless changed in Voice settings
      minSpeechFrames: 9, // ignore blips shorter than ~300 ms
      preSpeechPadFrames: 10,
      onSpeechStart: () => {
        segment = ptt.segmentStart(Date.now());
        startedWhileSpeaking = isSpeaking();
        if (!startedWhileSpeaking) useBuddy.getState().set({ uiState: "listening" });
      },
      // Fires once the speech has lasted ~300 ms: real talk, not a click. Interrupt Buddy here.
      onSpeechRealStart: () => {
        if (isSpeaking() && bargeInActive()) { stopSpeaking(); useBuddy.getState().set({ uiState: "listening" }); }
      },
      onSpeechEnd: (audio: Float32Array) => {
        const barge = startedWhileSpeaking;
        startedWhileSpeaking = false;
        const seg = segment;
        segment = null;
        if (seg && !ptt.segmentAllowed(seg, Date.now())) return; // said during or right after a hold: the pill has it
        if (audio.length > 16000 * 15) return;
        if ((barge || isSpeaking()) && !bargeInActive()) return; // without barge-in, never transcribe over Buddy
        send({ type: "audio", wavBase64: toBase64(encodeWav(audio)), bargeIn: barge });
      },
    });
    vad.start();
    attachVoice(stream);
    void detectHeadphones();
    navigator.mediaDevices.addEventListener?.("devicechange", () => void detectHeadphones());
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
  detachVoice();
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  stopSpeaking();
  useBuddy.getState().set({ micOn: false, uiState: "idle" });
  send({ type: "mic", on: false });
}
