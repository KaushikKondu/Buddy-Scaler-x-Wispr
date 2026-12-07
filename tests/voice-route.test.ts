import { describe, expect, it } from "vitest";
import { isElectron, MAX_RECOGNISER_ERRORS, recogniserErrorAction, speechRoute } from "../apps/web/src/voice-route.js";

const NO_SPEECH = { whisper: "unavailable", openai: "key not set" };

describe("which speech-to-text the mic uses", () => {
  it("uses the engine when it has whisper or an OpenAI key", () => {
    expect(speechRoute({ demo: false, electron: true, health: { whisper: "ok", openai: "key not set" } })).toBe("server");
    expect(speechRoute({ demo: false, electron: true, health: { whisper: "unavailable", openai: "ready" } })).toBe("server");
  });
  it("desktop app with no speech-to-text: unavailable, never the browser recogniser (it can't work in Electron)", () => {
    expect(speechRoute({ demo: false, electron: true, health: NO_SPEECH })).toBe("unavailable");
  });
  it("a normal browser with no server speech-to-text still falls back to the browser recogniser", () => {
    expect(speechRoute({ demo: false, electron: false, health: NO_SPEECH })).toBe("browser");
  });
  it("the web demo always uses the browser recogniser", () => {
    expect(speechRoute({ demo: true, electron: false, health: null })).toBe("browser");
  });
  it("detects Electron from the user agent", () => {
    expect(isElectron("Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/142.0 Electron/45.6.1 Safari/537.36")).toBe(true);
    expect(isElectron("Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/142.0 Safari/537.36")).toBe(false);
  });
});

describe("browser recogniser never loops on a dead service", () => {
  it("stops at once on a network error (what Electron reported several times a second)", () => {
    expect(recogniserErrorAction("network", 1)).toBe("stop-unreachable");
  });
  it("stops at once when the mic is blocked", () => {
    expect(recogniserErrorAction("not-allowed", 1)).toBe("stop-blocked");
  });
  it("keeps going through silence and aborts", () => {
    expect(recogniserErrorAction("no-speech", 10)).toBe("continue");
    expect(recogniserErrorAction("aborted", 10)).toBe("continue");
  });
  it("gives up on any other error once it repeats", () => {
    expect(recogniserErrorAction("bad-grammar", 1)).toBe("continue");
    expect(recogniserErrorAction("bad-grammar", MAX_RECOGNISER_ERRORS)).toBe("stop-unreachable");
  });
});
