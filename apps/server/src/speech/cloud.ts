import { interpretWhisper, PRIMER, type Transcript } from "./whisper.js";

/**
 * Cloud speech-to-text through the OpenAI transcription API (whisper-1 by default), as the Buddy desktop app does.
 * Roughly 0.3–0.5 s per command versus seconds for whisper.cpp on CPU inside Docker. Optional: without a key, or
 * when the API fails, Buddy falls back to the local whisper container. Any OpenAI-compatible endpoint works
 * (OPENAI_BASE_URL), e.g. Groq's whisper-large-v3-turbo.
 */
export class CloudWhisper {
  private off: { until: number; key: string } | null = null;

  constructor(
    private key: () => string | undefined,
    private opts: { baseUrl: string; model: string; language?: string; timeoutMs?: number } ,
    private vocabulary: () => string[] = () => [],
  ) {}

  get ready(): boolean { return !!this.key(); }

  /** Returns null when the cloud can't be used right now, so the caller falls back to local Whisper. */
  async transcribe(wav: Buffer): Promise<Transcript | null> {
    const key = this.key();
    if (!key) return null;
    // Like the desktop app: after an auth or quota error, stop trying for a while instead of paying the latency every time.
    if (this.off && this.off.key === key && Date.now() < this.off.until) return null;
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "clip.wav");
    form.append("model", this.opts.model);
    form.append("response_format", "verbose_json");
    form.append("temperature", "0");
    form.append("language", this.opts.language ?? "en");
    form.append("prompt", `${PRIMER} ${this.vocabulary().slice(0, 40).join(", ")}`);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.opts.timeoutMs ?? 6000);
    try {
      const res = await fetch(`${this.opts.baseUrl.replace(/\/$/, "")}/audio/transcriptions`, {
        method: "POST", headers: { Authorization: `Bearer ${key}` }, body: form, signal: ctrl.signal,
      });
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) this.off = { key, until: Number.POSITIVE_INFINITY };
        else if (res.status === 429) this.off = { key, until: Date.now() + 60_000 };
        return null;
      }
      return interpretWhisper(await res.json());
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}
