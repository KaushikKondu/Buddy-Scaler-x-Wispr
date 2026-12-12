import { describe, expect, it } from "vitest";
import { accountsUrl, DEFAULT_ACCOUNTS_URL, DESKTOP_PORT, engineEnv, kiteHandBack, oneTimeTokenFrom, whisperArgs, WHISPER_PORT } from "../apps/desktop/src/engine-env.js";
import { loadConfig } from "../apps/server/src/config.js";

describe("desktop engine environment", () => {
  const paths = { dataDir: "/tmp/buddy-user-data", webDist: "/tmp/buddy-web" };

  it("always binds 127.0.0.1, even if the user's environment says otherwise", () => {
    const cfg = loadConfig(engineEnv({ HOST: "0.0.0.0", PORT: "3000" }, paths));
    expect(cfg.HOST).toBe("127.0.0.1");
    expect(cfg.PORT).toBe(DESKTOP_PORT);
  });

  it("uses the fixed port the Kite redirect URL needs, and the app's own data folder", () => {
    const cfg = loadConfig(engineEnv({ BUDDY_DATA_DIR: "./data" }, paths));
    expect(cfg.PUBLIC_URL).toBe("http://127.0.0.1:47321");
    expect(cfg.BUDDY_DATA_DIR).toBe(paths.dataDir);
    expect(cfg.WEB_DIST).toBe(paths.webDist);
  });

  it("starts with no keys: nothing is invented; live trading is available (still gated) unless ALLOW_LIVE=false", () => {
    const cfg = loadConfig(engineEnv({}, paths));
    expect(cfg.KITE_API_KEY).toBeUndefined();
    expect(cfg.ANTHROPIC_API_KEY).toBeUndefined();
    expect(cfg.ALLOW_LIVE).toBe(true);
    expect(loadConfig(engineEnv({ ALLOW_LIVE: "false" }, paths)).ALLOW_LIVE).toBe(false);
  });

  it("points the engine at the bundled local speech-to-text, which is loopback only too", () => {
    const cfg = loadConfig(engineEnv({ WHISPER_URL: "http://whisper:8080" }, paths));
    expect(cfg.WHISPER_URL).toBe(`http://127.0.0.1:${WHISPER_PORT}`);
    const args = whisperArgs("/models/ggml-small-q5_1.bin");
    expect(args[args.indexOf("--host") + 1]).toBe("127.0.0.1");
    expect(args[args.indexOf("--port") + 1]).toBe(String(WHISPER_PORT));
    expect(args[args.indexOf("-m") + 1]).toBe("/models/ggml-small-q5_1.bin");
  });
});

describe("desktop accounts settings", () => {
  const paths = { dataDir: "/d", webDist: "/w" };
  it("picks the accounts URL: env, then config.json, then the build, then Buddy's hosted one; never none", () => {
    expect(accountsUrl({ BUDDY_ACCOUNTS_URL: "https://a.example/x" }, { accountsUrl: "https://b.example" }, "https://c.example")).toBe("https://a.example");
    expect(accountsUrl({}, { accountsUrl: "https://b.example" }, "https://c.example")).toBe("https://b.example");
    expect(accountsUrl({}, null, "https://c.example")).toBe("https://c.example");
    expect(accountsUrl({}, null, "")).toBe(DEFAULT_ACCOUNTS_URL);
    expect(accountsUrl({}, null)).toBe("https://buddy-accounts.onrender.com");
    expect(accountsUrl({ BUDDY_ACCOUNTS_URL: "off" }, null)).toBe(DEFAULT_ACCOUNTS_URL); // login can't be switched off
    expect(accountsUrl({ BUDDY_ACCOUNTS_URL: "http://evil.example" }, null)).toBe(DEFAULT_ACCOUNTS_URL);
    expect(accountsUrl({ BUDDY_ACCOUNTS_URL: "http://localhost:4000" }, null)).toBe("http://localhost:4000");
  });
  it("passes ACCOUNTS_URL to the engine only when set", () => {
    expect(loadConfig(engineEnv({}, { ...paths, accountsUrl: "https://acc.example" })).ACCOUNTS_URL).toBe("https://acc.example");
    expect(engineEnv({}, paths).ACCOUNTS_URL).toBeUndefined();
  });
  it("accepts only buddy://auth?ott=… links", () => {
    expect(oneTimeTokenFrom("buddy://auth?ott=abcDEF123_-xyz")).toBe("abcDEF123_-xyz");
    expect(oneTimeTokenFrom("buddy://auth?ott=a%20b%3Cscript")).toBeNull();
    expect(oneTimeTokenFrom("buddy://other?ott=abcdefgh123")).toBeNull();
    expect(oneTimeTokenFrom("https://auth?ott=abcdefgh123")).toBeNull();
    expect(oneTimeTokenFrom(undefined)).toBeNull();
  });
});

describe("Zerodha login hand-back", () => {
  const O = "http://127.0.0.1:47321";
  it("finishes the login whatever Redirect URL the Kite app has", () => {
    expect(kiteHandBack("https://www.google.com/?action=login&type=login&status=success&request_token=abcDEF123456", O))
      .toBe(`${O}/api/kite/callback?request_token=abcDEF123456&status=success`);
    // The one-time state Buddy sent with the login comes back with it (login-CSRF check in the engine).
    const st = "0123456789abcdef0123456789abcdef";
    expect(kiteHandBack(`https://www.google.com/?status=success&request_token=abcDEF123456&state=${st}`, O))
      .toBe(`${O}/api/kite/callback?request_token=abcDEF123456&status=success&state=${st}`);
    // A missing status is passed on as missing, never turned into "success"; a malformed state is dropped.
    expect(kiteHandBack("https://www.google.com/?request_token=abcDEF123456&state=<x>", O))
      .toBe(`${O}/api/kite/callback?request_token=abcDEF123456&status=`);
    expect(kiteHandBack("http://localhost:3000/api/kite/callback?request_token=abcDEF123456&status=success", O)).toContain(`${O}/api/kite/callback`);
  });
  it("leaves everything else alone", () => {
    expect(kiteHandBack(`${O}/api/kite/callback?request_token=abcDEF123456`, O)).toBeNull(); // already Buddy's
    expect(kiteHandBack("https://kite.zerodha.com/connect/login?v=3&api_key=x", O)).toBeNull();
    expect(kiteHandBack("https://evil.example/?request_token=<script>", O)).toBeNull();
  });
});

import { parseKeyLine } from "../apps/desktop/src/keys.js";
import { pillBounds } from "../apps/desktop/src/pill-layout.js";

describe("push-to-talk key helper protocol", () => {
  it("reads key, chord and permission lines", () => {
    expect(parseKeyLine('{"key":"leftOption","down":true}')).toEqual({ kind: "key", key: "leftOption", down: true });
    expect(parseKeyLine('{"key":"rightCommand","down":false}')).toEqual({ kind: "key", key: "rightCommand", down: false });
    expect(parseKeyLine('{"chord":true}')).toEqual({ kind: "chord" });
    expect(parseKeyLine('{"permission":"denied"}')).toEqual({ kind: "permission", state: "denied" });
    expect(parseKeyLine('{"permission":"granted"}')).toEqual({ kind: "permission", state: "granted" });
  });
  it("ignores anything else", () => {
    for (const l of ["", "not json", '{"key":"capsLock","down":true}', '{"key":"leftOption"}', '{"permission":"maybe"}', "[]", "null"]) expect(parseKeyLine(l), l).toBeNull();
  });
});

describe("floating pill position", () => {
  const work = { x: 0, y: 25, width: 1440, height: 850 };
  const size = { width: 360, height: 140 };
  it("sits bottom-centre, 24 px above the bottom of the work area", () => {
    expect(pillBounds(work, size)).toEqual({ x: 540, y: 25 + 850 - 140 - 24, width: 360, height: 140 });
  });
  it("top: top-centre, 24 px below the top of the work area", () => {
    expect(pillBounds(work, size, "top")).toEqual({ x: 540, y: 25 + 24, width: 360, height: 140 });
  });
  it("left: left-centre, hugging the edge (8 px), like Wispr Flow", () => {
    expect(pillBounds(work, size, "left")).toEqual({ x: 8, y: 25 + 355, width: 360, height: 140 });
  });
  it("right: right-centre, hugging the edge (8 px)", () => {
    expect(pillBounds(work, size, "right")).toEqual({ x: 1440 - 360 - 8, y: 25 + 355, width: 360, height: 140 });
  });
});

import { externalLinkAllowed, INPUT_MONITORING_SETTINGS } from "../apps/desktop/src/engine-env.js";

describe("links Buddy may open outside the app", () => {
  it("https pages, and exactly the Input Monitoring settings pane", () => {
    expect(externalLinkAllowed("https://zerodha.com")).toBe(true);
    expect(externalLinkAllowed(INPUT_MONITORING_SETTINGS)).toBe(true);
    expect(INPUT_MONITORING_SETTINGS).toBe("x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent");
  });
  it("nothing else (other settings panes, file:, http:, custom schemes)", () => {
    for (const u of ["x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility", "file:///etc/passwd", "http://example.com", "buddy://auth?ott=x", "javascript:alert(1)"]) expect(externalLinkAllowed(u), u).toBe(false);
  });
});

import { repin } from "../apps/desktop/src/pill-layout.js";

describe("the pill stays pinned to its side", () => {
  const work = { x: 0, y: 33, width: 1470, height: 923 };
  it("pushed off its spot (Stage Manager moved it 226 pt right), it goes back to the edge", () => {
    expect(repin({ x: 234, y: 452, width: 27, height: 86 }, work, "left")).toEqual({ x: 8, y: 452, width: 27, height: 86 });
  });
  it("after a size change it is centred on its side again (grows away from the edge)", () => {
    expect(repin({ x: 8, y: 473, width: 160, height: 44 }, work, "left", { width: 27, height: 86 })).toEqual({ x: 8, y: 452, width: 27, height: 86 });
    expect(repin({ x: 655, y: 864, width: 160, height: 44 }, work, "bottom", { width: 360, height: 120 })).toEqual({ x: 555, y: 33 + 923 - 120 - 24, width: 360, height: 120 });
  });
  it("already in place: nothing to do (so pinning never loops)", () => {
    expect(repin({ x: 8, y: 452, width: 27, height: 86 }, work, "left")).toBeNull();
  });
});

import { startKeyHelper } from "../apps/desktop/src/keys.js";
import { chmodSync, mkdtempSync as mkd, writeFileSync as wf } from "node:fs";
import { tmpdir as td } from "node:os";
import { join as pj } from "node:path";

describe("key helper process", () => {
  const script = (body: string) => { const f = pj(mkd(pj(td(), "buddy-keys-")), "helper.sh"); wf(f, `#!/bin/sh\n${body}\n`); chmodSync(f, 0o755); return f; };
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const until = async (pred: () => boolean, ms = 5000) => { const t = Date.now(); while (!pred() && Date.now() - t < ms) await sleep(10); };

  it("restarts a crashing helper a few times, then gives up and says so (Settings shows 'Not running')", async () => {
    let gone = 0, gaveUp = 0, lines = 0;
    const h = startKeyHelper(script('echo \'{"permission":"granted"}\'; exit 1'), () => { lines++; }, () => { gone++; }, { backoffMs: [10, 10], onGiveUp: () => { gaveUp++; } });
    await until(() => gaveUp > 0);
    await sleep(50); // nothing more after giving up
    h.stop();
    expect({ gone, gaveUp, lines }).toEqual({ gone: 3, gaveUp: 1, lines: 3 });
  });

  it("a helper that can't start at all (missing, not executable) also ends in 'Not running'", async () => {
    let gone = 0, gaveUp = 0;
    const h = startKeyHelper("/nonexistent/buddy-keys", () => undefined, () => { gone++; }, { backoffMs: [10], onGiveUp: () => { gaveUp++; } });
    await until(() => gaveUp > 0, 1000);
    h.stop();
    expect({ gone, gaveUp }).toEqual({ gone: 2, gaveUp: 1 });
  });

  it("a helper that ran fine for a while gets its retries back", async () => {
    let gone = 0, gaveUp = 0;
    const h = startKeyHelper(script("sleep 0.08; exit 1"), () => undefined, () => { gone++; }, { backoffMs: [10], healthyMs: 50, onGiveUp: () => { gaveUp++; } });
    await until(() => gone >= 3);
    h.stop();
    expect(gone).toBeGreaterThanOrEqual(3);
    expect(gaveUp).toBe(0);
  });
});

import { WHISPER_MODEL, whisperModelFile } from "../apps/desktop/src/engine-env.js";

describe("speech-to-text model", () => {
  it("is Whisper small (5-bit): large-v3-turbo was about 4x slower on an M2 with no clear accuracy gain", () => {
    expect(WHISPER_MODEL).toBe("small-q5_1");
    expect(whisperModelFile("/app/whisper")).toBe("/app/whisper/models/ggml-small-q5_1.bin");
  });
  it("the build script downloads the same model", async () => {
    const sh = (await import("node:fs")).readFileSync(new URL("../apps/desktop/scripts/build-whisper.sh", import.meta.url), "utf8");
    expect(sh).toMatch(new RegExp(`^MODEL="${WHISPER_MODEL}"$`, "m"));
  });
});
