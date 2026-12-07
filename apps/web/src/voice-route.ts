// Which speech-to-text the mic uses, and when the browser recogniser must give up. Pure: unit-tested in tests/voice-route.test.ts.

/**
 * "server":      Silero VAD in the page, audio to the engine (local whisper or the OpenAI key).
 * "browser":     the browser's own recogniser (web demo, or a hosted server with no speech-to-text).
 * "unavailable": no way to transcribe. The desktop app (Electron) has no browser recogniser: Chromium's
 *                Web Speech API streams audio to Google with Google's own key, which Electron doesn't have.
 */
export type SpeechRoute = "server" | "browser" | "unavailable";

export function speechRoute(o: { demo: boolean; electron: boolean; health: { whisper: string; openai: string } | null }): SpeechRoute {
  if (o.demo) return "browser";
  const serverHasSpeech = !o.health || o.health.whisper === "ok" || o.health.openai === "ready";
  if (serverHasSpeech) return "server";
  return o.electron ? "unavailable" : "browser";
}

export const isElectron = (userAgent: string) => /\bElectron\//.test(userAgent);

/** After this many errors in a row the recogniser stops instead of restarting forever. */
export const MAX_RECOGNISER_ERRORS = 3;

/**
 * What to do when the browser recogniser reports an error.
 * Normal hiccups ("no-speech", "aborted") restart quietly. Errors that can't fix themselves stop at once,
 * and anything repeating stops after MAX_RECOGNISER_ERRORS, so the mic never loops on a dead service.
 */
export function recogniserErrorAction(error: string, consecutiveErrors: number): "continue" | "stop-blocked" | "stop-unreachable" {
  if (error === "not-allowed" || error === "service-not-allowed" || error === "audio-capture") return "stop-blocked";
  if (error === "network" || error === "language-not-supported") return "stop-unreachable";
  if (error === "no-speech" || error === "aborted") return "continue";
  return consecutiveErrors >= MAX_RECOGNISER_ERRORS ? "stop-unreachable" : "continue";
}
