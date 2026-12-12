import { beforeEach, describe, expect, it } from "vitest";
import type { ServerMessage, TalkKeyName } from "@buddy/shared";
import { TalkKeyController } from "../apps/server/src/talk-key.js";

describe("push-to-talk: hold Left Option alone", () => {
  let now = 0;
  let sent: ServerMessage[];
  let enabled = true;
  let key: TalkKeyName = "leftOption";
  let c: TalkKeyController;
  beforeEach(() => {
    now = 1_000; sent = []; enabled = true; key = "leftOption";
    c = new TalkKeyController({ key: () => key, send: (m) => sent.push(m), now: () => now, enabled: () => enabled });
  });
  const hold = (ms: number) => { c.keyEvent("leftOption", true); now += ms; c.keyEvent("leftOption", false); };

  it("a hold of the talk key broadcasts down, then up, and the pill's audio is then accepted", () => {
    c.keyEvent("leftOption", true);
    expect(sent).toEqual([{ type: "ptt", down: true }]);
    expect(c.active()).toBe(true);
    now += 600; c.keyEvent("leftOption", false);
    expect(sent.at(-1)).toEqual({ type: "ptt", down: false });
    expect(c.active()).toBe(false);
    expect(c.acceptsPillAudio()).toBe(true);
  });

  it("the pill's recording is taken once per hold (a second copy can never become a second order)", () => {
    hold(400);
    expect(c.takePillAudio()).toBe(true);
    expect(c.takePillAudio()).toBe(false);
    expect(c.acceptsPillAudio()).toBe(false);
  });

  it("the pill's cancel button ends the hold with nothing sent, even while the key is still held", () => {
    c.keyEvent("leftOption", true);
    now += 1_000; c.cancelHold();
    expect(sent.at(-1)).toEqual({ type: "ptt", down: false, cancelled: true });
    expect(c.acceptsPillAudio()).toBe(false);
    c.keyEvent("leftOption", false); // letting go afterwards sends nothing more
    expect(sent).toHaveLength(2);
  });

  it("other keys do nothing", () => {
    c.keyEvent("rightOption", true); c.keyEvent("rightOption", false);
    c.keyEvent("leftCommand", true); c.keyEvent("leftCommand", false);
    expect(sent).toEqual([]);
  });

  it("another modifier during the hold cancels it, and its audio is refused", () => {
    c.keyEvent("leftOption", true);
    now += 400; c.keyEvent("leftCommand", true);
    expect(sent.at(-1)).toEqual({ type: "ptt", down: false, cancelled: true });
    expect(c.active()).toBe(false);
    expect(c.acceptsPillAudio()).toBe(false);
    c.keyEvent("leftOption", false); // the release that follows sends nothing more
    expect(sent).toHaveLength(2);
  });

  it("any other key pressed during the hold (Option+arrow while typing) cancels it", () => {
    c.keyEvent("leftOption", true);
    now += 400; c.chord();
    expect(sent.at(-1)).toEqual({ type: "ptt", down: false, cancelled: true });
    expect(c.acceptsPillAudio()).toBe(false);
  });

  it("a tap under 250 ms is cancelled", () => {
    hold(200);
    expect(sent.at(-1)).toEqual({ type: "ptt", down: false, cancelled: true });
    expect(c.acceptsPillAudio()).toBe(false);
  });

  it("a hold over 30 s is cancelled by the tick, and the late release sends nothing", () => {
    c.keyEvent("leftOption", true);
    now += 30_001; c.tick();
    expect(sent.at(-1)).toEqual({ type: "ptt", down: false, cancelled: true });
    c.keyEvent("leftOption", false);
    expect(sent).toHaveLength(2);
  });

  it("the key helper going away mid-hold cancels it", () => {
    c.keyEvent("leftOption", true);
    now += 500; c.helperGone();
    expect(sent.at(-1)).toEqual({ type: "ptt", down: false, cancelled: true });
    expect(c.acceptsPillAudio()).toBe(false);
  });

  it("a hold that starts while Buddy is speaking is a barge-in", () => {
    c.setSpeaking(true);
    c.keyEvent("leftOption", true);
    expect(sent[0]).toEqual({ type: "ptt", down: true, bargeIn: true });
    now += 600; c.keyEvent("leftOption", false);
    expect(c.bargeIn()).toBe(true);
    c.setSpeaking(false);
    now += 2_000; hold(600);
    expect(c.bargeIn()).toBe(false);
  });

  it("blocks the main window's own audio during the hold and for 1.5 s after", () => {
    c.keyEvent("leftOption", true);
    expect(c.blocksOtherAudio()).toBe(true);
    now += 600; c.keyEvent("leftOption", false);
    now += 1_400; expect(c.blocksOtherAudio()).toBe(true);
    now += 200; expect(c.blocksOtherAudio()).toBe(false);
  });

  it("accepts the pill's audio only shortly after a normal release", () => {
    hold(600);
    now += 4_900; expect(c.acceptsPillAudio()).toBe(true);
    now += 200; expect(c.acceptsPillAudio()).toBe(false);
  });

  it("does nothing while disabled (signed out, or the pill is off)", () => {
    enabled = false;
    c.keyEvent("leftOption", true);
    expect(sent).toEqual([]);
    expect(c.active()).toBe(false);
  });

  it("clicking the pill works like holding the key, 30 s cap included", () => {
    c.click(true);
    expect(sent).toEqual([{ type: "ptt", down: true }]);
    now += 800; c.click(false);
    expect(sent.at(-1)).toEqual({ type: "ptt", down: false });
    c.click(true);
    now += 30_001; c.tick();
    expect(sent.at(-1)).toEqual({ type: "ptt", down: false, cancelled: true });
  });

  it("follows the chosen key (per-user setting)", () => {
    key = "rightCommand";
    c.keyEvent("leftOption", true);
    expect(sent).toEqual([]);
    c.keyEvent("rightCommand", true);
    expect(sent).toEqual([{ type: "ptt", down: true }]);
  });
});

describe("live mic: double-tap the talk key, Buddy keeps listening and runs each command", () => {
  let now = 0;
  let sent: ServerMessage[];
  let c: TalkKeyController;
  const tap = () => { c.keyEvent("leftOption", true); now += 100; c.keyEvent("leftOption", false); };
  const doubleTap = () => { tap(); now += 150; tap(); };
  const live = () => sent.filter((m) => m.type === "liveMic");
  beforeEach(() => { now = 0; sent = []; c = new TalkKeyController({ key: () => "leftOption", send: (m) => sent.push(m), now: () => now }); });

  it("two quick taps turn the live mic on; it stays on (no time limit) and no push-to-talk hold is left open", () => {
    doubleTap();
    expect(live()).toEqual([{ type: "liveMic", on: true }]);
    expect(c.active()).toBe(false);
    expect(c.liveMicOn()).toBe(true);
    now += 30 * 60_000; c.tick();
    expect(c.liveMicOn()).toBe(true);
  });

  it("one tap turns it off", () => {
    doubleTap(); now += 5_000; tap();
    expect(live().at(-1)).toEqual({ type: "liveMic", on: false });
    expect(c.liveMicOn()).toBe(false);
  });

  it("holding the key while it is on is still push-to-talk, and the live mic stays on", () => {
    doubleTap(); now += 5_000;
    c.keyEvent("leftOption", true); now += 2_000; c.keyEvent("leftOption", false);
    expect(sent.at(-1)).toEqual({ type: "ptt", down: false });
    expect(c.liveMicOn()).toBe(true);
  });

  it("the main window's own mic switch keeps it in step (the pill shows it), without echoing changes back", () => {
    c.setLiveMic(true); c.setLiveMic(true);
    expect(live()).toEqual([{ type: "liveMic", on: true }]);
    c.setLiveMic(false);
    expect(live().at(-1)).toEqual({ type: "liveMic", on: false });
  });

  it("taps too far apart are just two taps", () => {
    tap(); now += 600; tap();
    expect(live()).toEqual([]);
  });

  it("a tap then a hold is ordinary push-to-talk", () => {
    tap(); now += 150;
    c.keyEvent("leftOption", true); now += 2_000; c.keyEvent("leftOption", false);
    expect(sent.at(-1)).toEqual({ type: "ptt", down: false });
    expect(live()).toEqual([]);
  });
});
