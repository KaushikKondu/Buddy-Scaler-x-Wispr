import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { ServerMessage } from "@buddy/shared";
import { DEMO_RISK } from "@buddy/risk";
import { buildApp } from "../apps/server/src/app.js";
import { loadConfig } from "../apps/server/src/config.js";
import { toIntent } from "../apps/server/src/nlu/claude.js";
import { loadTalkSettings, saveTalkSettings } from "../apps/server/src/talk-settings.js";

// The engine's side of the desktop push-to-talk: key events in, `ptt` broadcasts out, the duplicate guard, the
// pill's audio through the normal voice pipeline. A fake whisper server stands in for speech-to-text.
describe("push-to-talk in the engine", () => {
  let dir: string;
  let ctx: Awaited<ReturnType<typeof buildApp>>;
  let whisper: Server;
  let heard = "buy 10 shares reliance";
  let pills: boolean[];
  let places: string[];
  let sizes: Array<[number, number]>;
  let ws: WebSocket;
  let got: ServerMessage[];
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const audit = () => readFileSync(join(dir, "audit.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { event: string; data: Record<string, unknown> });
  const send = (m: object) => ws.send(JSON.stringify(m));
  const wav = Buffer.from("RIFF....WAVEclip").toString("base64");
  const waitFor = async (pred: () => boolean, ms = 3000) => { const t = Date.now(); while (!pred()) { if (Date.now() - t > ms) throw new Error("timed out"); await sleep(20); } };
  const hold = async () => { ctx.talk.keyEvent("leftOption", true); await sleep(300); ctx.talk.keyEvent("leftOption", false); };

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "buddy-ptt-"));
    whisper = createServer((_req, res) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ text: heard })); });
    await new Promise<void>((r) => whisper.listen(0, "127.0.0.1", r));
    pills = []; sizes = []; places = []; heard = "buy 10 shares reliance";
    ctx = await buildApp({
      config: loadConfig({ BUDDY_DATA_DIR: dir, WHISPER_URL: `http://127.0.0.1:${(whisper.address() as AddressInfo).port}` } as NodeJS.ProcessEnv),
      tickMs: 0, whisperHealth: true, onPill: (show, position) => { pills.push(show); places.push(position); }, onPillSize: (w, h) => sizes.push([w, h]),
    });
    await ctx.app.inject({ method: "POST", url: "/api/risk", payload: DEMO_RISK });
    await ctx.app.listen({ port: 0, host: "127.0.0.1" });
    got = [];
    ws = new WebSocket(`ws://127.0.0.1:${(ctx.app.server.address() as AddressInfo).port}/ws`);
    ws.onmessage = (m) => got.push(JSON.parse(String(m.data)) as ServerMessage);
    await new Promise((r) => { ws.onopen = r; });
  });
  afterEach(async () => { ws.close(); await ctx.app.close(); whisper.close(); rmSync(dir, { recursive: true, force: true }); });

  it("broadcasts the talk key going down and up", async () => {
    await hold();
    await waitFor(() => got.some((m) => m.type === "ptt" && !m.down));
    expect(got.filter((m) => m.type === "ptt")).toEqual([{ type: "ptt", down: true }, { type: "ptt", down: false }]);
  });

  it("drops the main window's own audio during a hold (no double order)", async () => {
    ctx.talk.keyEvent("leftOption", true);
    await waitFor(() => got.some((m) => m.type === "ptt"));
    send({ type: "audio", wavBase64: wav });
    await waitFor(() => audit().some((e) => e.event === "audio_dropped_ptt"));
    expect(audit().some((e) => e.event === "stt")).toBe(false);
  });

  it("runs the pill's audio after a normal release, through the normal pipeline", async () => {
    await hold();
    send({ type: "audio", wavBase64: wav, source: "pill" });
    await waitFor(() => got.some((m) => m.type === "reply" && /Bought 10 RELIANCE/.test(m.text)));
    expect(audit().find((e) => e.event === "stt")!.data.source).toBe("pill");
  });

  it("takes only one recording per hold", async () => {
    await hold();
    send({ type: "audio", wavBase64: wav, source: "pill" });
    send({ type: "audio", wavBase64: wav, source: "pill" });
    await waitFor(() => audit().some((e) => e.event === "audio_dropped_ptt"));
    await waitFor(() => got.some((m) => m.type === "reply" && /Bought 10 RELIANCE/.test(m.text)));
    expect(audit().filter((e) => e.event === "stt")).toHaveLength(1);
  });

  it("refuses the pill's audio for a hold that was cancelled (Option+arrow while typing)", async () => {
    ctx.talk.keyEvent("leftOption", true);
    await sleep(300);
    ctx.talk.chord();
    send({ type: "audio", wavBase64: wav, source: "pill" });
    await waitFor(() => audit().some((e) => e.event === "audio_dropped_ptt"));
    expect(audit().some((e) => e.event === "stt")).toBe(false);
  });

  it("a 'confirm' said with the talk key while Buddy was speaking is a barge-in, so it is refused", async () => {
    ctx.conversation["d"].claude = { ready: true, parse: async (text: string) => toIntent({ understood: true, action: "BUY", instrumentText: "reliance", quantity: 10, unit: "SHARES" }, text) };
    send({ type: "text", text: "reliance ke 10 wale chahiye bhai" }); // only the AI understands this: it waits for "confirm"
    await waitFor(() => got.some((m) => m.type === "reply" && /Say confirm/.test(m.text)));
    send({ type: "speaking", speaking: true });
    await sleep(50);
    heard = "confirm";
    await hold();
    send({ type: "audio", wavBase64: wav, source: "pill" });
    await waitFor(() => got.some((m) => m.type === "reply" && /I was still speaking/.test(m.text)));
  });

  it("a short command said with the talk key over Buddy's reply is not mistaken for echo", async () => {
    await hold();
    send({ type: "audio", wavBase64: wav, source: "pill" });
    await waitFor(() => got.some((m) => m.type === "reply" && /Bought 10 RELIANCE/.test(m.text)));
    send({ type: "speaking", speaking: true });
    await sleep(50);
    heard = "sell 10 reliance";
    await sleep(1600); // past the duplicate guard
    await hold();
    send({ type: "audio", wavBase64: wav, source: "pill" });
    await waitFor(() => got.some((m) => m.type === "reply" && /Sold 10 RELIANCE/.test(m.text)));
    expect(audit().some((e) => e.event === "echo_dropped")).toBe(false);
  });

  it("answering Buddy's 'Did you mean A, or B?' with one of the names is never taken for echo", async () => {
    send({ type: "text", text: "buy 10 shares of nippon" });
    await waitFor(() => got.some((m) => m.type === "reply" && /Did you mean .*BANK BEES/.test(m.text)));
    heard = "Nippon India ETF Bank BeES";
    await hold();
    send({ type: "audio", wavBase64: wav, source: "pill" });
    await waitFor(() => got.some((m) => m.type === "reply" && /Bought 10 BANKBEES/.test(m.text)));
    expect(audit().some((e) => e.event === "echo_dropped")).toBe(false);
  });

  it("the pill's ✕ cancels: the hold ends as cancelled and its recording is refused", async () => {
    ctx.talk.keyEvent("leftOption", true);
    await sleep(300);
    send({ type: "ptt", down: false, cancel: true });
    await waitFor(() => got.some((m) => m.type === "ptt" && m.cancelled));
    send({ type: "audio", wavBase64: wav, source: "pill" });
    await waitFor(() => audit().some((e) => e.event === "audio_dropped_ptt"));
    expect(audit().some((e) => e.event === "stt")).toBe(false);
  });

  it("live mic: double-tap tells every window, the pill's ✕ turns it off, the main window's mic switch is mirrored", async () => {
    ctx.talk.keyEvent("leftOption", true); await sleep(50); ctx.talk.keyEvent("leftOption", false);
    await sleep(100);
    ctx.talk.keyEvent("leftOption", true); await sleep(50); ctx.talk.keyEvent("leftOption", false);
    await waitFor(() => got.some((m) => m.type === "liveMic" && m.on));
    send({ type: "liveMic", on: false });
    await waitFor(() => got.some((m) => m.type === "liveMic" && !m.on));
    send({ type: "mic", on: true });
    await waitFor(() => got.filter((m) => m.type === "liveMic" && m.on).length === 2);
  });

  it("the pill can be turned off: it is hidden and the key does nothing", async () => {
    await waitFor(() => pills.length > 0);
    expect(pills.at(-1)).toBe(true);
    expect((await ctx.app.inject({ method: "POST", url: "/api/talk", payload: { pill: false } })).statusCode).toBe(200);
    expect(pills.at(-1)).toBe(false);
    ctx.talk.keyEvent("leftOption", true);
    await sleep(100);
    expect(got.some((m) => m.type === "ptt")).toBe(false);
    expect((await ctx.app.inject({ url: "/api/talk" })).json()).toMatchObject({ key: "leftOption", pill: false });
  });

  it("passes the pill's size to the window, kept within sane bounds", async () => {
    send({ type: "pillSize", width: 212.4, height: 48 });
    send({ type: "pillSize", width: 5000, height: -3 });
    await waitFor(() => sizes.length === 2);
    expect(sizes).toEqual([[213, 48], [480, 24]]);
  });

  it("the pill's place is a setting: bottom by default, and changing it moves the pill at once", async () => {
    await waitFor(() => pills.length > 0);
    expect(places.at(-1)).toBe("bottom");
    for (const side of ["left", "top", "right", "bottom"]) {
      expect((await ctx.app.inject({ method: "POST", url: "/api/talk", payload: { position: side } })).statusCode).toBe(200);
      expect(places.at(-1)).toBe(side);
      expect(pills.at(-1)).toBe(true);
    }
    expect((await ctx.app.inject({ url: "/api/talk" })).json()).toMatchObject({ position: "bottom" });
    expect((await ctx.app.inject({ method: "POST", url: "/api/talk", payload: { position: "middle" } })).statusCode).toBe(400);
  });

  it("reports the Input Monitoring permission in health", async () => {
    ctx.talk.permission("denied");
    expect((await ctx.app.inject({ url: "/api/health" })).json().keysPermission).toBe("denied");
  });
});

describe("talk settings are per user on this Mac", () => {
  it("defaults to Left Option with the pill on at the bottom, and keeps each user's own choice", () => {
    const dir = mkdtempSync(join(tmpdir(), "buddy-talk-"));
    expect(loadTalkSettings(dir, "alice")).toEqual({ key: "leftOption", pill: true, position: "bottom" });
    saveTalkSettings(dir, "alice", { key: "rightCommand", pill: false, position: "left" });
    expect(loadTalkSettings(dir, "alice")).toEqual({ key: "rightCommand", pill: false, position: "left" });
    expect(loadTalkSettings(dir, "bob")).toEqual({ key: "leftOption", pill: true, position: "bottom" });
    rmSync(dir, { recursive: true, force: true });
  });
});
