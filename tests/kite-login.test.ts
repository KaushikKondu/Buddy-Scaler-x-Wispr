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

