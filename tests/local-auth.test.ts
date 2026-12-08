import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildApp } from "../apps/server/src/app.js";
import { loadConfig } from "../apps/server/src/config.js";
import { DESKTOP_COOKIE } from "../apps/server/src/local-auth.js";
import { desktopToken, engineEnv } from "../apps/desktop/src/engine-env.js";
import { createRequire } from "node:module";

// The `ws` client the server already depends on (lets the test send Cookie/Origin headers like a browser window would).
const fromServer = createRequire(new URL("../apps/server/package.json", import.meta.url));
const WsClient = createRequire(fromServer.resolve("@fastify/websocket"))("ws") as typeof import("ws").default;

const TOKEN = "a".repeat(64);
const ORIGIN = "http://127.0.0.1:47321";
const HOST = "127.0.0.1:47321";
const OURS = { host: HOST, cookie: `other=1; ${DESKTOP_COOKIE}=${TOKEN}` };

let dir: string;
let ctx: Awaited<ReturnType<typeof buildApp>>;
const env = () => loadConfig({ BUDDY_DATA_DIR: dir } as NodeJS.ProcessEnv);

describe("desktop lock: only Buddy's own window can use the engine", () => {
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "buddy-lock-"));
    ctx = await buildApp({ config: env(), tickMs: 0, whisperHealth: false, localAuth: { token: TOKEN, origin: ORIGIN } });
    await ctx.app.ready();
  });
  afterEach(async () => { await ctx.app.close(); rmSync(dir, { recursive: true, force: true }); });

  it("refuses API calls without the window's secret (any other program, any web page)", async () => {
    for (const url of ["/api/state", "/api/health"]) {
      expect((await ctx.app.inject({ url, headers: { host: HOST } })).statusCode).toBe(401);
    }
    const order = await ctx.app.inject({ method: "POST", url: "/api/command", headers: { host: HOST }, payload: { text: "buy 10 shares reliance" } });
    expect(order.statusCode).toBe(401);
    const live = await ctx.app.inject({ method: "POST", url: "/api/mode", headers: { host: HOST }, payload: { mode: "LIVE", confirm: "GO LIVE" } });
    expect(live.statusCode).toBe(401);
  });

  it("refuses a wrong secret", async () => {
    const r = await ctx.app.inject({ url: "/api/state", headers: { host: HOST, cookie: `${DESKTOP_COOKIE}=${"b".repeat(64)}` } });
    expect(r.statusCode).toBe(401);
  });

  it("accepts Buddy's window: right host, right secret, own origin", async () => {
    expect((await ctx.app.inject({ url: "/api/state", headers: OURS })).statusCode).toBe(200);
    const r = await ctx.app.inject({ method: "POST", url: "/api/command", headers: { ...OURS, origin: ORIGIN }, payload: { text: "what is my pnl" } });
    expect(r.statusCode).toBe(200);
  });

  it("refuses another site even with the secret (wrong Origin)", async () => {
    const r = await ctx.app.inject({ method: "POST", url: "/api/command", headers: { ...OURS, origin: "https://evil.example" }, payload: { text: "buy 10 shares reliance" } });
    expect(r.statusCode).toBe(403);
  });

  it("refuses DNS rebinding (a hostname pointing at 127.0.0.1), even for the UI", async () => {
    for (const url of ["/api/state", "/"]) {
      expect((await ctx.app.inject({ url, headers: { ...OURS, host: "evil.example:47321" } })).statusCode).toBe(403);
    }
  });

  it("serves the UI without the secret (it holds no data)", async () => {
    const r = await ctx.app.inject({ url: "/", headers: { host: HOST } });
    expect([200, 304]).toContain(r.statusCode);
  });

  it("WebSocket (real socket): refused without the secret or from another origin, opens for Buddy's window", async () => {
    // A real listener and client: the fastify injectWS helper answers 400 for this app even without the lock.
    const port = 47391;
    const app = await buildApp({ config: env(), tickMs: 0, whisperHealth: false, localAuth: { token: TOKEN, origin: `http://127.0.0.1:${port}` } });
    await app.app.listen({ host: "127.0.0.1", port });
    const tryWs = (headers: Record<string, string>) => new Promise<string>((resolve) => {
      const ws = new WsClient(`ws://127.0.0.1:${port}/ws`, { headers });
      ws.on("open", () => { ws.terminate(); resolve("open"); });
      // ws leaves the socket open after a refused upgrade when this listener exists: close it ourselves.
      ws.on("unexpected-response", (req: { destroy: () => void }, res: { statusCode: number }) => { req.destroy(); resolve(String(res.statusCode)); });
      ws.on("error", () => resolve("error"));
      setTimeout(() => { ws.terminate(); resolve("timeout"); }, 3000);
    });
    try {
      const own = `http://127.0.0.1:${port}`;
      expect(await tryWs({ origin: own })).toBe("401");
      expect(await tryWs({ origin: "https://evil.example", cookie: `${DESKTOP_COOKIE}=${TOKEN}` })).toBe("403");
      expect(await tryWs({ origin: own, cookie: `${DESKTOP_COOKIE}=${TOKEN}` })).toBe("open");
    } finally { await app.app.close(); }
  });
});

describe("web mode is unchanged (no desktop lock)", () => {
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "buddy-web-"));
    ctx = await buildApp({ config: env(), tickMs: 0, whisperHealth: false });
  });
  afterEach(async () => { await ctx.app.close(); rmSync(dir, { recursive: true, force: true }); });

  it("API works without any cookie", async () => {
    expect((await ctx.app.inject({ url: "/api/state" })).statusCode).toBe(200);
  });
});

describe("the per-launch secret", () => {
  it("is random unless a well-formed one is supplied for scripted checks", () => {
    expect(desktopToken({}, () => "r".repeat(64))).toBe("r".repeat(64));
    expect(desktopToken({ BUDDY_DESKTOP_TOKEN: "short" }, () => "r".repeat(64))).toBe("r".repeat(64));
    expect(desktopToken({ BUDDY_DESKTOP_TOKEN: "c".repeat(64) }, () => "r".repeat(64))).toBe("c".repeat(64));
  });
  it("is never passed to the engine in its environment", () => {
    const e = engineEnv({ BUDDY_DESKTOP_TOKEN: "c".repeat(64), PATH: "/bin" }, { dataDir: "/d", webDist: "/w" });
    expect(e.BUDDY_DESKTOP_TOKEN).toBeUndefined();
    expect(e.PATH).toBe("/bin");
  });
});

describe("Zerodha login window", () => {
  let d: string;
  let c: Awaited<ReturnType<typeof buildApp>>;
  beforeEach(async () => {
    d = mkdtempSync(join(tmpdir(), "buddy-kite-"));
    c = await buildApp({ config: loadConfig({ BUDDY_DATA_DIR: d } as NodeJS.ProcessEnv), tickMs: 0, whisperHealth: false, localAuth: { token: TOKEN, origin: ORIGIN } });
    await c.app.ready();
  });
  afterEach(async () => { await c.app.close(); rmSync(d, { recursive: true, force: true }); });

  it("the callback answers with a page that closes the login window (cancelled or missing keys explained)", async () => {
    const cancelled = await c.app.inject({ url: "/api/kite/callback?status=cancelled", headers: OURS });
    expect(cancelled.statusCode).toBe(400);
    expect(cancelled.body).toContain("Zerodha login failed");
    expect(cancelled.body).toContain("window.close()");
    const noKeys = await c.app.inject({ url: "/api/kite/callback?status=success&request_token=abc", headers: OURS });
    expect(noKeys.body).toContain("Settings → Connections");
  });
});
