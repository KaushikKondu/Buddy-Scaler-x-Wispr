import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildApp } from "../apps/server/src/app.js";
import { loadConfig } from "../apps/server/src/config.js";
import { KITE_LOGIN_TTL_MS, KiteLoginGuard, kiteCallbackProblem, kiteLoginUrl } from "../apps/server/src/kite-login.js";

describe("Kite login guard (unit)", () => {
  it("accepts the matching state once, then never again", () => {
    const g = new KiteLoginGuard();
    const s = g.start();
    expect(s).toMatch(/^[0-9a-f]{32}$/);
    expect(g.consume(s)).toBe(true);
    expect(g.consume(s)).toBe(false); // replay
  });
  it("refuses a wrong, missing or expired state, and uses it up", () => {
    let t = 0; const g = new KiteLoginGuard(() => t);
    const s = g.start();
    expect(g.consume("f".repeat(32))).toBe(false);
    expect(g.consume(s)).toBe(false); // a wrong guess burns the pending login
    expect(g.consume(undefined)).toBe(false);
    const s2 = g.start(); t += KITE_LOGIN_TTL_MS + 1;
    expect(g.consume(s2)).toBe(false);
  });
  it("starting a new login replaces the previous one", () => {
    const g = new KiteLoginGuard();
    const first = g.start(); const second = g.start();
    expect(g.consume(first)).toBe(false);
    expect(g.consume(second)).toBe(false); // already used up by the failed attempt above
  });
  it("asks Zerodha to send the state back", () => {
    const url = new URL(kiteLoginUrl("key123", "abc"));
    expect(url.origin).toBe("https://kite.zerodha.com");
    expect(url.searchParams.get("api_key")).toBe("key123");
    expect(url.searchParams.get("redirect_params")).toBe("state=abc");
  });
  it("needs status=success, a valid state and a token", () => {
    expect(kiteCallbackProblem({ status: "success", request_token: "t" }, true)).toBeNull();
    expect(kiteCallbackProblem({ status: "cancelled", request_token: "t" }, true)).toMatch(/didn't confirm/);
    expect(kiteCallbackProblem({ request_token: "t" }, true)).toMatch(/didn't confirm/);
    expect(kiteCallbackProblem({ status: "success", request_token: "t" }, false)).toMatch(/wasn't started from this Buddy/);
    expect(kiteCallbackProblem({ status: "success" }, true)).toMatch(/didn't send a login token/);
  });
});

describe("Kite login through the server (fake Kite, nothing reaches Zerodha)", () => {
  let dir: string;
  let ctx: Awaited<ReturnType<typeof buildApp>>;
  let exchanges: Array<{ token: string; secret: string }>;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "buddy-kite-"));
    exchanges = [];
    const fakeKite = (() => ({
      generateSession: async (token: string, secret: string) => { exchanges.push({ token, secret }); return { access_token: "fake-access-token" }; },
    })) as unknown as NonNullable<Parameters<typeof buildApp>[0]>["createKite"];
    ctx = await buildApp({
      config: loadConfig({ BUDDY_DATA_DIR: dir, KITE_API_KEY: "key123", KITE_API_SECRET: "sec456" } as NodeJS.ProcessEnv),
      tickMs: 0, whisperHealth: false, createKite: fakeKite,
    });
  });
  afterEach(async () => { await ctx.app.close(); rmSync(dir, { recursive: true, force: true }); });

  const startLogin = async () => {
    const r = await ctx.app.inject({ url: "/api/kite/login" });
    expect(r.statusCode).toBe(302);
    const redirect = new URL(r.headers.location as string);
    return new URLSearchParams(redirect.searchParams.get("redirect_params") ?? "").get("state") ?? "";
  };
  const callback = (q: Record<string, string>) => ctx.app.inject({ url: `/api/kite/callback?${new URLSearchParams(q)}` });

  it("refuses a callback this Buddy never started (login CSRF), without contacting Kite", async () => {
    const r = await callback({ request_token: "attacker-token", status: "success" });
    expect(r.statusCode).toBe(400);
    expect(r.body).toMatch(/wasn't started from this Buddy/);
    expect(exchanges).toHaveLength(0);
  });

  it("refuses when Zerodha didn't report success", async () => {
    const state = await startLogin();
    expect((await callback({ request_token: "t", status: "cancelled", state })).statusCode).toBe(400);
    expect(exchanges).toHaveLength(0);
  });

  it("refuses a forged state", async () => {
    await startLogin();
    expect((await callback({ request_token: "t", status: "success", state: "0".repeat(32) })).statusCode).toBe(400);
    expect(exchanges).toHaveLength(0);
  });

  it("a genuine login reaches Kite exactly once; replaying it is refused", async () => {
    const state = await startLogin();
    await callback({ request_token: "real-token", status: "success", state });
    expect(exchanges).toEqual([{ token: "real-token", secret: "sec456" }]);
    const replay = await callback({ request_token: "real-token", status: "success", state });
    expect(replay.statusCode).toBe(400);
    expect(exchanges).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 2-E: token health. A fake Zerodha records every call; Buddy's demo market stands in for Kite's live feed.
// ---------------------------------------------------------------------------------------------------------------
import { vi } from "vitest";
import { DemoMarket } from "../apps/server/src/market/demo.js";

type FakeZerodha = { revoked: string[]; profileCalls: number; tokenValid: (t: string) => boolean };

function fakeZerodha(z: FakeZerodha) {
  const createKite = ((_key: string, accessToken?: string) => ({
    generateSession: async () => ({ access_token: "tok-1" }),
    getProfile: async () => {
      z.profileCalls++;
      if (!accessToken || !z.tokenValid(accessToken)) throw Object.assign(new Error("Incorrect `api_key` or `access_token`."), { error_type: "TokenException" });
      return { user_id: "AB1234", user_name: "Test Trader" };
    },
    invalidateAccessToken: async (t: string) => { z.revoked.push(t); return true; },
  })) as unknown as NonNullable<Parameters<typeof buildApp>[0]>["createKite"];
  const createKiteMarket = (() => Object.assign(new DemoMarket(undefined, 7, 0), { load: async () => {}, onTick: () => {}, orderUpdate: undefined })) as unknown as NonNullable<Parameters<typeof buildApp>[0]>["createKiteMarket"];
  return { createKite, createKiteMarket };
}

describe("Kite session health (fake Zerodha)", () => {
  let dir: string;
  let z: FakeZerodha;
  const apps: Array<Awaited<ReturnType<typeof buildApp>>> = [];
  const start = async () => {
    const a = await buildApp({ config: loadConfig({ BUDDY_DATA_DIR: dir, KITE_API_KEY: "key123", KITE_API_SECRET: "sec456" } as NodeJS.ProcessEnv), tickMs: 0, whisperHealth: false, ...fakeZerodha(z) });
    apps.push(a); return a;
  };
  const health = async (a: Awaited<ReturnType<typeof buildApp>>) => (await a.app.inject({ url: "/api/health" })).json();
  const logIn = async (a: Awaited<ReturnType<typeof buildApp>>) => {
    const r = await a.app.inject({ url: "/api/kite/login" });
    const state = new URLSearchParams(new URL(r.headers.location as string).searchParams.get("redirect_params") ?? "").get("state") ?? "";
    return a.app.inject({ url: `/api/kite/callback?${new URLSearchParams({ request_token: "rt", status: "success", state })}` });
  };

  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "buddy-kite-health-")); z = { revoked: [], profileCalls: 0, tokenValid: () => true }; });
  afterEach(async () => { vi.useRealTimers(); for (const a of apps.splice(0)) await a.app.close(); rmSync(dir, { recursive: true, force: true }); });

  it("checks the token with Zerodha at login and shows which account is connected", async () => {
    const a = await start();
    expect((await logIn(a)).statusCode).toBe(200); // PR #10: a page that closes the login window
    const h = await health(a);
    expect(h.kite).toBe("connected");
    expect(h.kiteAccount).toEqual({ userId: "AB1234", userName: "Test Trader" });
    expect(z.profileCalls).toBe(1);
  });

  it("a token Zerodha rejects at login is never saved", async () => {
    z.tokenValid = () => false;
    const a = await start();
    expect((await logIn(a)).statusCode).toBe(400);
    expect((await health(a)).kite).toBe("login required");
    await a.app.close(); apps.length = 0;
    z.tokenValid = () => true; z.profileCalls = 0;
    const b = await start();
    expect((await health(b)).kite).toBe("login required");
    expect(z.profileCalls).toBe(0); // nothing stored to resume
  });

  it("resumes today's session after a restart, re-checking it with Zerodha", async () => {
    await logIn(await start());
    await apps[0]!.app.close(); apps.length = 0;
    const b = await start();
    expect((await health(b)).kite).toBe("connected");
    expect(z.profileCalls).toBe(2);
  });

  it("a token revoked elsewhere is caught at start-up and forgotten", async () => {
    await logIn(await start());
    await apps[0]!.app.close(); apps.length = 0;
    z.tokenValid = () => false; // e.g. logged in again from another app with the same API key
    const b = await start();
    expect((await health(b)).kite).toBe("login required");
    await b.app.close(); apps.length = 0;
    z.tokenValid = () => true; z.profileCalls = 0;
    const c = await start();
    expect((await health(c)).kite).toBe("login required");
    expect(z.profileCalls).toBe(0); // the dead token was deleted
  });

  it("logging out revokes the token at Zerodha and goes back to paper", async () => {
    const a = await start();
    await logIn(a);
    const r = await a.app.inject({ method: "POST", url: "/api/kite/logout" });
    expect(r.json()).toEqual({ kite: "login required" });
    expect(z.revoked).toEqual(["tok-1"]);
    const h = await health(a);
    expect(h.mode).toBe("PAPER");
    expect(h.kiteAccount).toBeUndefined();
  });

  it("the session ends by itself at 06:00 IST", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(new Date("2026-12-08T10:00:00+05:30"));
    const a = await start();
    await logIn(a);
    expect((await health(a)).kite).toBe("connected");
    await vi.advanceTimersByTimeAsync(20 * 3600_000 - 60_000); // 05:59 IST next morning: still valid
    expect((await health(a)).kite).toBe("connected");
    await vi.advanceTimersByTimeAsync(2 * 60_000); // 06:01 IST
    expect((await health(a)).kite).toBe("login required");
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Paper trading with Zerodha connected: real Kite prices while NSE is open, the demo market when it's closed.
// ---------------------------------------------------------------------------------------------------------------
import { DEMO_RISK } from "../apps/server/src/app.js";

describe("paper trading outside market hours (fake Zerodha)", () => {
  let dir: string;
  let a: Awaited<ReturnType<typeof buildApp>>;
  let now: Date;
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "buddy-paper-hours-"));
    now = new Date("2026-12-09T21:00:00Z"); // Thursday 02:30 IST: NSE closed
    const z: FakeZerodha = { revoked: [], profileCalls: 0, tokenValid: () => true };
    const { createKite } = fakeZerodha(z);
    // A stand-in for Kite's feed that says it is Kite, and (like the real one) is closed at night.
    const createKiteMarket = (() => Object.assign(new DemoMarket(undefined, 7, 0), {
      source: "kite", load: async () => {}, onTick: () => {}, orderUpdate: undefined,
      isOpen: () => now.getUTCHours() >= 4 && now.getUTCHours() < 10,
    })) as unknown as NonNullable<Parameters<typeof buildApp>[0]>["createKiteMarket"];
    a = await buildApp({ config: loadConfig({ BUDDY_DATA_DIR: dir, KITE_API_KEY: "key123", KITE_API_SECRET: "sec456" } as NodeJS.ProcessEnv),
      tickMs: 0, whisperHealth: false, clock: () => now, createKite, createKiteMarket });
    await a.app.inject({ method: "POST", url: "/api/risk", payload: DEMO_RISK });
    const r = await a.app.inject({ url: "/api/kite/login" });
    const state = new URLSearchParams(new URL(r.headers.location as string).searchParams.get("redirect_params") ?? "").get("state") ?? "";
    await a.app.inject({ url: `/api/kite/callback?${new URLSearchParams({ request_token: "rt", status: "success", state })}` });
  });
  afterEach(async () => { await a.app.close(); rmSync(dir, { recursive: true, force: true }); });
  const health = async () => (await a.app.inject({ url: "/api/health" })).json();
  const say = async (text: string) => ((await a.app.inject({ method: "POST", url: "/api/command", payload: { text } })).json().replies as string[]).join(" ");

  it("uses the demo market while NSE is closed, so a paper order still fills", async () => {
    expect(await health()).toMatchObject({ kite: "connected", mode: "PAPER", market: "demo" });
    expect(await say("buy 1 lot nifty 24000 ce market")).toMatch(/Bought 75 NIFTY 24000 CE/);
    expect(a.broker().name).toBe("PAPER");
  });

  it("switches paper back to real Kite prices once NSE is open", async () => {
    now = new Date("2026-12-10T04:30:00Z"); // Thursday 10:00 IST
    await a.app.inject({ method: "POST", url: "/api/mode", payload: { mode: "PAPER" } });
    expect(await health()).toMatchObject({ kite: "connected", mode: "PAPER", market: "kite" });
    expect(a.broker().name).toBe("PAPER");
  });
});
