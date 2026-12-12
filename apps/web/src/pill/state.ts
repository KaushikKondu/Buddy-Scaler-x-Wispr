// What the floating pill shows. Pure, so it can be tested without a browser.

/** How long the pill keeps showing the result after Buddy's last reply. */
export const REPLY_SHOWN_MS = 10_000;
/** Longest the pill shows "Working…" with no answer (nothing heard, or the clip was dropped). */
export const PROCESSING_MS = 15_000;

export type PillPhase = "idle" | "listening" | "processing" | "reply" | "error";
export interface PillState {
  phase: PillPhase;
  heard?: string;
  replies: string[];
  error?: string;
  mode: "PAPER" | "LIVE";
  /** When the result stops showing (reply phase). */
  until?: number;
}
export type PillEvent =
  | { type: "ptt-down" } | { type: "ptt-up" } | { type: "ptt-cancel" }
  | { type: "transcript"; text: string } | { type: "reply"; text: string }
  | { type: "mic-error"; message: string } | { type: "health"; mode: "PAPER" | "LIVE" } | { type: "tick" };

export const initialPill: PillState = { phase: "idle", replies: [], mode: "PAPER" };

export function pillReducer(s: PillState, e: PillEvent, now: number): PillState {
  switch (e.type) {
    case "health": return { ...s, mode: e.mode };
    case "ptt-down": return { phase: "listening", replies: [], mode: s.mode };
    case "ptt-cancel": return { phase: "idle", replies: [], mode: s.mode };
    case "ptt-up": return s.phase === "listening" ? { ...s, phase: "processing", until: now + PROCESSING_MS } : s;
    case "mic-error": return { phase: "error", replies: [], mode: s.mode, error: e.message, until: now + REPLY_SHOWN_MS };
    // Only what follows the pill's own command: after a release, until the result stops showing.
    case "transcript": return s.phase === "processing" || s.phase === "reply" ? { ...s, heard: e.text } : s;
    case "reply": return s.phase === "processing" || s.phase === "reply" ? { ...s, phase: "reply", replies: [...s.replies, e.text], until: now + REPLY_SHOWN_MS } : s;
    case "tick": return (s.phase === "reply" || s.phase === "error" || s.phase === "processing") && s.until !== undefined && now > s.until ? { phase: "idle", replies: [], mode: s.mode } : s;
  }
}

export type PillSide = "bottom" | "top" | "left" | "right";
/** The pill page is opened as pill.html?side=…: upright on the left and right, flat at the top and bottom. */
export function pillSide(search: string): { side: PillSide; vertical: boolean } {
  const s = new URLSearchParams(search).get("side");
  const side: PillSide = s === "top" || s === "left" || s === "right" ? s : "bottom";
  return { side, vertical: side === "left" || side === "right" };
}
