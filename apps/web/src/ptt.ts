// Push-to-talk, main-window side: while the talk key is held (and just after), the main window's own always-on mic
// must not send what the trader says, or one command would be heard twice and could become two orders.

/** The engine ignores the main window's audio for this long after a hold too (TalkKeyController GUARD_MS). */
export const PTT_GUARD_MS = 1_500;

export function shouldSendVadSegment(p: { pttActive: boolean; pttEndedAt: number | null; now: number }): boolean {
  if (p.pttActive) return false;
  return p.pttEndedAt === null || p.now - p.pttEndedAt >= PTT_GUARD_MS;
}
