import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { buildApp } from "../apps/server/src/app.js";
import { loadConfig } from "../apps/server/src/config.js";

// Every voice command's audio is kept next to the audit log, so a wrong order can be traced to what was said.
describe("voice recordings", () => {
  let dir: string;
  let ctx: Awaited<ReturnType<typeof buildApp>>;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "buddy-voice-")); });
  afterEach(async () => { await ctx.app.close(); rmSync(dir, { recursive: true, force: true }); });
  const start = async () => {
    // No speech-to-text here (no key, no whisper container): the clip is still saved and logged.
    ctx = await buildApp({ config: loadConfig({ BUDDY_DATA_DIR: dir, WHISPER_URL: "http://127.0.0.1:9" } as NodeJS.ProcessEnv), tickMs: 0, whisperHealth: false });
    await ctx.app.ready();
  };

  it("saves each clip and names it in the audit log's stt line", async () => {
    await start();
    await ctx.app.listen({ port: 0, host: "127.0.0.1" });
    const ws = new WebSocket(`ws://127.0.0.1:${(ctx.app.server.address() as AddressInfo).port}/ws`);
    await new Promise((r) => { ws.onopen = r; });
    const wav = Buffer.from("RIFF....WAVEfake-audio-bytes");
    const done = new Promise<void>((resolve) => { ws.onmessage = (m) => { if (JSON.parse(String(m.data)).type === "reply") resolve(); }; });
    ws.send(JSON.stringify({ type: "audio", wavBase64: wav.toString("base64") }));
    await done;
    ws.close();
    const stt = readFileSync(join(dir, "audit.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).find((e) => e.event === "stt");
    expect(stt.data.audio).toMatch(/^\d{4}-\d{2}-\d{2}\/[\d-]+\.wav$/);
    expect(readFileSync(join(dir, "voice", stt.data.audio))).toEqual(wav);
    expect(stt.data).toMatchObject({ heard: null, reason: "unavailable" });
  });

  it("deletes recordings older than 30 days at start-up", async () => {
    mkdirSync(join(dir, "voice", "2020-01-01"), { recursive: true });
    const today = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
    mkdirSync(join(dir, "voice", today), { recursive: true });
    await start();
    expect(existsSync(join(dir, "voice", "2020-01-01"))).toBe(false);
    expect(readdirSync(join(dir, "voice"))).toEqual([today]);
  });
});
