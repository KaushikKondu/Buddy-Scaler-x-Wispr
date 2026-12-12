import { describe, expect, it } from "vitest";
import { PttGate } from "../apps/web/src/ptt.js";

describe("main window mic gate (one spoken command never becomes two orders)", () => {
  it("the mic may not restart while the talk key is held (e.g. when stopping Buddy's speech ends it)", () => {
    const g = new PttGate();
    g.down(1_000);
    expect(g.canResume()).toBe(false);
    g.up(2_000);
    expect(g.canResume()).toBe(true);
  });
  it("speech that started during a hold is dropped however late it ends (Patient pause, or talking on after release)", () => {
    const g = new PttGate();
    g.down(1_000);
    const seg = g.segmentStart(1_200);
    g.up(2_000);
    expect(g.segmentAllowed(seg, 6_000)).toBe(false);
  });
  it("speech that started within 1.5 s after a release is dropped too", () => {
    const g = new PttGate();
    g.down(1_000); g.up(2_000);
    expect(g.segmentAllowed(g.segmentStart(3_400), 9_000)).toBe(false);
  });
  it("speech that starts well after the hold, or with no hold at all, goes through", () => {
    const g = new PttGate();
    expect(g.segmentAllowed(g.segmentStart(500), 900)).toBe(true);
    g.down(1_000); g.up(2_000);
    expect(g.segmentAllowed(g.segmentStart(3_600), 5_000)).toBe(true);
  });
  it("a segment that started before a hold but ends during it is dropped", () => {
    const g = new PttGate();
    const seg = g.segmentStart(500);
    g.down(1_000);
    expect(g.segmentAllowed(seg, 1_200)).toBe(false);
  });
});

describe("Buddy stays quiet during a hold", () => {
  it("no text-to-speech starts while the talk key is held (it would play into the pill's recording)", () => {
    const g = new PttGate();
    expect(g.canSpeak()).toBe(true);
    g.down(1_000);
    expect(g.canSpeak()).toBe(false);
    g.up(2_000);
    expect(g.canSpeak()).toBe(true);
  });
});
