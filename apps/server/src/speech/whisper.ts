import { normalize } from "@buddy/nlu";

export interface Transcript {
  text: string;
  ok: boolean;
  reason?: "unavailable" | "no_speech" | "low_confidence" | "hallucination" | "empty";
  /** Numbers Whisper was unsure about (low word probability). Critical values among them get re-asked. */
  uncertainNumbers: number[];
}

// Phrases Whisper tends to invent on silence or noise.
const HALLUCINATIONS = [/thank(s| you) for watching/i, /subscribe/i, /^\W*(you|thank you|bye)\W*$/i, /^\s*\[.*\]\s*$/, /amara\.org/i];
export const PRIMER = "Nifty ka 24000 CE 5 lot le lo. Reliance 900 quantity buy karo. Bank Nifty, Sensex, CE, PE, lots, stop loss, square off, intraday, delivery, limit, market, confirm, haan.";

export class WhisperClient {
  constructor(private baseUrl: string, private vocabulary: () => string[] = () => []) {}

  async healthy(): Promise<boolean> {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 1500);
      const res = await fetch(this.baseUrl, { signal: ctrl.signal });
      clearTimeout(t);
      return res.status < 500;
    } catch { return false; }
  }

  async transcribe(wav: Buffer): Promise<Transcript> {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "clip.wav");
    form.append("temperature", "0");
    form.append("temperature_inc", "0");
    form.append("response_format", "verbose_json");
    form.append("language", process.env.WHISPER_LANGUAGE ?? "en");
    form.append("prompt", `${PRIMER} ${this.vocabulary().slice(0, 40).join(", ")}`);
    let body: unknown;
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 20000);
      const res = await fetch(`${this.baseUrl}/inference`, { method: "POST", body: form, signal: ctrl.signal });
      clearTimeout(t);
      if (!res.ok) return { text: "", ok: false, reason: "unavailable", uncertainNumbers: [] };
      body = await res.json();
    } catch {
      return { text: "", ok: false, reason: "unavailable", uncertainNumbers: [] };
    }
    return interpretWhisper(body);
  }
}

interface Seg { text?: string; avg_logprob?: number; no_speech_prob?: number; words?: Array<{ word?: string; probability?: number }>; tokens?: Array<{ text?: string; p?: number }> }

/** Pure function so the confidence gate can be unit-tested without a Whisper server. */
export function interpretWhisper(body: unknown): Transcript {
  const b = body as { text?: string; segments?: Seg[] };
  const text = (b.text ?? b.segments?.map((s) => s.text ?? "").join(" ") ?? "").trim();
  if (!text) return { text, ok: false, reason: "empty", uncertainNumbers: [] };
  if (HALLUCINATIONS.some((re) => re.test(text))) return { text, ok: false, reason: "hallucination", uncertainNumbers: [] };
  const segs = b.segments ?? [];
  if (segs.length && segs.every((s) => (s.no_speech_prob ?? 0) > 0.6)) return { text, ok: false, reason: "no_speech", uncertainNumbers: [] };
  const logprobs = segs.map((s) => s.avg_logprob).filter((x): x is number => typeof x === "number");
  if (logprobs.length && logprobs.reduce((a, c) => a + c, 0) / logprobs.length < -1.0) return { text, ok: false, reason: "low_confidence", uncertainNumbers: [] };
  const uncertain: number[] = [];
  for (const s of segs) {
    const words = s.words ?? s.tokens?.map((t) => ({ word: t.text, probability: t.p })) ?? [];
    for (const w of words) {
      if (!w.word || w.probability === undefined || w.probability >= 0.5) continue;
      for (const n of normalize(w.word).numbers) uncertain.push(n);
    }
  }
  return { text, ok: true, uncertainNumbers: uncertain };
}
