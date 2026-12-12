import type { ServerMessage, TalkKeyName } from "@buddy/shared";

/** A hold shorter than this is an accidental tap: cancelled. */
export const MIN_HOLD_MS = 250;
/** A hold (or click-started recording) longer than this is a stuck key or a forgotten click: cancelled. */
export const MAX_HOLD_MS = 30_000;
/** After a hold, the main window's own mic may still deliver the same speech: dropped for this long. */
export const GUARD_MS = 1_500;
/** The pill's recording arrives shortly after the release; later than this it isn't for this hold. */
export const PILL_AUDIO_MS = 5_000;
/** Two taps this close together (release to press) switch the live mic on, like Wispr Flow's hands-free mode. */
export const DOUBLE_TAP_MS = 400;

type Hold = { startedAt: number; bargeIn: boolean; secondTap?: boolean };

/**
 * Push-to-talk state for the desktop app, kept in the engine. The key helper reports modifier keys; only a hold of
 * the chosen talk key on its own is push-to-talk. Anything else during the hold (another modifier, any other key,
 * the helper going away, a hold too short or too long) cancels it, and a cancelled hold's audio is refused.
 */
export class TalkKeyController {
  private hold: Hold | null = null;
  private lastTapAt = -Infinity;
  /** The live mic (the main window's always-on mic): each command runs as soon as it is said, until switched off. */
  private liveMic = false;
  private endedAt = -Infinity;
  private lastOk = false;
  private lastBargeIn = false;
  private speaking = false;
  private readonly now: () => number;

  constructor(private o: { key: () => TalkKeyName; send: (m: ServerMessage) => void; now?: () => number; enabled?: () => boolean }) {
    this.now = o.now ?? Date.now;
  }

  /**
   * The talk key: hold = push-to-talk (also while the live mic is on). Double-tap = live mic on; one tap = off.
   */
  keyEvent(key: TalkKeyName, down: boolean) {
    if (key === this.o.key()) { down ? this.talkKeyDown() : this.talkKeyUp(); return; }
    if (down && this.hold) this.cancel(); // a chord: the talk key isn't held alone
  }
  chord() { if (this.hold) this.cancel(); }
  /** The live mic changed (double-tap, the pill's ✕, or the main window's mic switch): every window is told once. */
  setLiveMic(on: boolean) {
    if (on === this.liveMic) return;
    if (on && this.o.enabled && !this.o.enabled()) return;
    this.liveMic = on;
    this.o.send({ type: "liveMic", on });
  }
  liveMicOn() { return this.liveMic; }
  click(down: boolean) { down ? this.start() : this.finish(); }
  helperGone() { if (this.hold) this.cancel(); }
  /** The pill's ✕: drop this hold; nothing is sent, even if the key is still held (its release then does nothing). */
  cancelHold() { if (this.hold) this.cancel(); }
  setSpeaking(speaking: boolean) { this.speaking = speaking; }
  tick() { if (this.hold && this.now() - this.hold.startedAt > MAX_HOLD_MS) this.cancel(); }

  active() { return this.hold !== null; }
  blocksOtherAudio() { return this.hold !== null || this.now() - this.endedAt < GUARD_MS; }
  acceptsPillAudio() { return this.hold === null && this.lastOk && this.now() - this.endedAt < PILL_AUDIO_MS; }
  /** Accepts the pill's recording for the last hold once: a second copy (resend, second pill page) is refused. */
  takePillAudio() { const ok = this.acceptsPillAudio(); this.lastOk = false; return ok; }
  bargeIn() { return this.lastBargeIn; }

  private talkKeyDown() {
    const secondTap = !this.liveMic && this.now() - this.lastTapAt < DOUBLE_TAP_MS;
    this.lastTapAt = -Infinity;
    this.start(); // a tap or a hold? Known only at the release
    if (this.hold && secondTap) this.hold.secondTap = true;
  }
  private talkKeyUp() {
    const h = this.hold;
    if (!h) return;
    if (this.now() - h.startedAt < MIN_HOLD_MS) {
      this.cancel();
      if (h.secondTap) this.setLiveMic(true); // double-tap: live mic on
      else if (this.liveMic) this.setLiveMic(false); // one tap while it is on: off
      else this.lastTapAt = this.now();
      return;
    }
    this.finish(); // a hold, even right after a tap: push-to-talk
  }
  private start() {
    if (this.hold || (this.o.enabled && !this.o.enabled())) return;
    this.hold = { startedAt: this.now(), bargeIn: this.speaking };
    this.lastBargeIn = this.speaking;
    this.o.send(this.speaking ? { type: "ptt", down: true, bargeIn: true } : { type: "ptt", down: true });
  }
  private finish() {
    if (!this.hold) return;
    if (this.now() - this.hold.startedAt < MIN_HOLD_MS) { this.cancel(); return; }
    this.end(true);
    this.o.send({ type: "ptt", down: false });
  }
  private cancel() {
    this.end(false);
    this.o.send({ type: "ptt", down: false, cancelled: true });
  }
  private end(ok: boolean) {
    this.hold = null;
    this.endedAt = this.now();
    this.lastOk = ok;
  }
}
