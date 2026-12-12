import { describe, expect, it } from "vitest";
import { initialPill, pillReducer, pillSide, type PillState } from "../apps/web/src/pill/state.js";

describe("pill display state", () => {
  const run = (events: Parameters<typeof pillReducer>[1][], at = 0, start: PillState = initialPill) =>
    events.reduce((s, e) => pillReducer(s, e, at), start);

  it("listens while the key is down, then processes after release", () => {
    expect(run([{ type: "ptt-down" }]).phase).toBe("listening");
    expect(run([{ type: "ptt-down" }, { type: "ptt-up" }]).phase).toBe("processing");
  });

  it("a cancelled hold goes back to idle and shows nothing heard", () => {
    const s = run([{ type: "ptt-down" }, { type: "ptt-cancel" }]);
    expect(s.phase).toBe("idle");
    expect(s.heard).toBeUndefined();
  });

  it("shows what was heard and Buddy's replies, then returns to idle 10 s after the last reply", () => {
    let s = run([{ type: "ptt-down" }, { type: "ptt-up" }, { type: "transcript", text: "buy 10 shares reliance" }]);
    s = pillReducer(s, { type: "reply", text: "Order sent: buying 10 shares of RELIANCE." }, 1_000);
    expect(s).toMatchObject({ phase: "reply", heard: "buy 10 shares reliance", replies: ["Order sent: buying 10 shares of RELIANCE."] });
    s = pillReducer(s, { type: "reply", text: "Filled. Bought 10 RELIANCE at ₹1,305.40." }, 6_000); // the fill, 5 s later
    expect(s.replies).toHaveLength(2);
    expect(pillReducer(s, { type: "tick" }, 15_000).phase).toBe("reply"); // 9 s after the last reply
    expect(pillReducer(s, { type: "tick" }, 16_001).phase).toBe("idle");
  });

  it("never stays on 'Working…': with no answer (nothing heard, clip dropped) it goes back to idle after 15 s", () => {
    let s = pillReducer(pillReducer(initialPill, { type: "ptt-down" }, 0), { type: "ptt-up" }, 1_000);
    expect(pillReducer(s, { type: "tick" }, 15_900).phase).toBe("processing");
    expect(pillReducer(s, { type: "tick" }, 16_100).phase).toBe("idle");
    s = pillReducer(s, { type: "reply", text: "Bought." }, 14_000); // an answer extends it as usual
    expect(pillReducer(s, { type: "tick" }, 16_100).phase).toBe("reply");
  });

  it("ignores replies that don't follow its own command", () => {
    expect(run([{ type: "reply", text: "Your Zerodha session has ended." }]).phase).toBe("idle");
  });

  it("a mic error shows, and the release that follows doesn't pretend to process", () => {
    let s = run([{ type: "ptt-down" }, { type: "mic-error", message: "Microphone unavailable" }]);
    expect(s).toMatchObject({ phase: "error", error: "Microphone unavailable" });
    s = pillReducer(s, { type: "ptt-up" }, 0);
    expect(s.phase).toBe("error");
  });

  it("always shows the trading mode", () => {
    for (const s of [run([{ type: "health", mode: "LIVE" }]), run([{ type: "health", mode: "LIVE" }, { type: "ptt-down" }])]) expect(s.mode).toBe("LIVE");
  });
});

describe("pill orientation", () => {
  it("stands upright on the left and right, lies flat at the top and bottom", () => {
    expect(pillSide("?side=left")).toEqual({ side: "left", vertical: true });
    expect(pillSide("?side=right")).toEqual({ side: "right", vertical: true });
    expect(pillSide("?side=top")).toEqual({ side: "top", vertical: false });
    expect(pillSide("?side=bottom")).toEqual({ side: "bottom", vertical: false });
  });
  it("anything else is the default: flat at the bottom", () => {
    for (const q of ["", "?side=middle", "?x=1"]) expect(pillSide(q)).toEqual({ side: "bottom", vertical: false });
  });
});
