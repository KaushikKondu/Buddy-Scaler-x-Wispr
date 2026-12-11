import { describe, expect, it } from "vitest";
import { shouldSendVadSegment } from "../apps/web/src/ptt.js";

describe("main window mic around a push-to-talk hold", () => {
  it("sends nothing while the talk key is held", () => {
    expect(shouldSendVadSegment({ pttActive: true, pttEndedAt: null, now: 10_000 })).toBe(false);
  });
  it("sends nothing for 1.5 s after the release (the same words, heard twice)", () => {
    expect(shouldSendVadSegment({ pttActive: false, pttEndedAt: 10_000, now: 11_400 })).toBe(false);
    expect(shouldSendVadSegment({ pttActive: false, pttEndedAt: 10_000, now: 11_600 })).toBe(true);
  });
  it("sends normally when push-to-talk hasn't been used", () => {
    expect(shouldSendVadSegment({ pttActive: false, pttEndedAt: null, now: 10_000 })).toBe(true);
  });
});
