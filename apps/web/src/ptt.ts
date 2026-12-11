// Push-to-talk, main-window side: while the talk key is held (and just after), the main window's own always-on mic
// must not send what the trader says, or one command would be heard twice and could become two orders.

/** The engine ignores the main window's audio for this long after a hold too (TalkKeyController GUARD_MS). */
export const PTT_GUARD_MS = 1_500;

/**
 * Gate for the main window's always-on mic and its text-to-speech around push-to-talk holds. Anything the VAD heard
 * that overlaps a hold, or starts within PTT_GUARD_MS after one, belongs to the pill and is dropped however late it
 * ends; the mic can't restart and Buddy can't start speaking while the key is held.
 */
export class PttGate {
  private held = false;
  private lastDown: number | null = null;
  private endedAt: number | null = null;
  down(now: number) { this.held = true; this.lastDown = now; }
  up(now: number) { this.held = false; this.endedAt = now; }
  isHeld() { return this.held; }
  canResume() { return !this.held; }
  canSpeak() { return !this.held; }
  /** Call when the VAD hears speech start; pass the result to segmentAllowed when it ends. */
  segmentStart(now: number): { start: number } { return { start: now }; }
  segmentAllowed(seg: { start: number }, _now: number): boolean {
    if (this.held) return false;
    if (this.lastDown !== null && this.lastDown >= seg.start) return false; // a hold began while it was being said
    if (this.endedAt !== null && seg.start < this.endedAt + PTT_GUARD_MS) return false; // began during or just after a hold
    return true;
  }
}
