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
