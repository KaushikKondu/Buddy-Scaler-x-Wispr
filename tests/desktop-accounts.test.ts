// The Buddy server (what the desktop app runs) signed in to a real accounts backend over HTTP.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createServer, type Server } from "node:http";
import { buildAccountsApp, type AccountsApp } from "../apps/accounts/src/app.js";
import { loadAccountsConfig } from "../apps/accounts/src/config.js";
import { buildApp, DEMO_RISK } from "../apps/server/src/app.js";
import { loadConfig } from "../apps/server/src/config.js";

let dirs: string[] = [];
let backend: AccountsApp;
let backendUrl: string;
const servers: Array<Awaited<ReturnType<typeof buildApp>>> = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "buddy-desk-")); dirs.push(d); return d; };

beforeEach(async () => {
  const dir = tmp();
  // Email links must point at the real port, so the backend learns its URL after it starts listening.
  backend = await buildAccountsApp({ config: loadAccountsConfig({ BUDDY_DATA_DIR: dir, ACCOUNTS_PUBLIC_URL: "http://127.0.0.1:1" } as NodeJS.ProcessEnv), inMemoryDb: true, rateLimit: false, logger: false });
  await backend.app.listen({ port: 0, host: "127.0.0.1" });
  backendUrl = `http://127.0.0.1:${(backend.app.server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  for (const s of servers.splice(0)) await s.app.close();
  for (const p of proxies.splice(0)) { p.closeAllConnections(); await new Promise((ok) => p.close(ok)); }
  await backend.app.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A Buddy server, like one desktop app on one Mac, with its own data folder (or a given one: the same Mac again). */
async function device(opts: { dir?: string; url?: string; live?: boolean; onPill?: (show: boolean) => void } = {}) {
  const env = { BUDDY_DATA_DIR: opts.dir ?? tmp(), ACCOUNTS_URL: opts.url ?? backendUrl, ...(opts.live ? { ALLOW_LIVE: "true" } : {}) };
  const s = await buildApp({ config: loadConfig(env as NodeJS.ProcessEnv), tickMs: 0, whisperHealth: false, onPill: opts.onPill });
  servers.push(s);
  return s;
}

/** The accounts service behind a switch: `down` drops every connection, like the free plan asleep or no internet. */
const proxies: Server[] = [];
async function switchable() {
  const state: { up: boolean; hang?: boolean } = { up: true };
  const srv = createServer(async (req, res) => {
    if (state.hang) return; // waking up: the connection is accepted but nothing answers for a long time
    if (!state.up) { req.socket.destroy(); return; }
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !["host", "connection", "content-length"].includes(k))) as Record<string, string>;
    const r = await fetch(backendUrl + req.url, { method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined });
    res.writeHead(r.status, { "content-type": r.headers.get("content-type") ?? "application/json" });
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
  proxies.push(srv);
  return { url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, state };
}
const post = async (s: Awaited<ReturnType<typeof buildApp>>, url: string, payload: unknown = {}, headers: Record<string, string> = {}) => {
  const r = await s.app.inject({ method: "POST", url, payload: payload as object, headers });
  return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
};
const get = async (s: Awaited<ReturnType<typeof buildApp>>, url: string) => JSON.parse((await s.app.inject({ url })).body);
const say = async (s: Awaited<ReturnType<typeof buildApp>>, text: string) => (await post(s, "/api/command", { text })).body;
/** The latest email's address and 6-digit code. */
const latestCode = () => { const m = backend.mailer.outbox.at(-1)!; return { email: m.to, code: m.text.match(/\b(\d{6})\b/)![1]! }; };
const settle = (ms = 1200) => new Promise((r) => setTimeout(r, ms));

async function signedUpVerified(s: Awaited<ReturnType<typeof buildApp>>, username = "karthik") {
  expect((await post(s, "/api/account/signup", { username, email: `${username}@example.com`, password: "correct horse battery" })).status).toBe(200);
  // The code from the email signs straight in: no second login.
  const r = await post(s, "/api/account/verify", latestCode());
  expect(r.body).toMatchObject({ status: "signed_in", user: { emailVerified: true } });
}

describe("desktop app with accounts", () => {
  it("asks for a login before any trading", async () => {
    const s = await device();
    expect(await get(s, "/api/account")).toMatchObject({ status: "signed_out" });
    expect((await post(s, "/api/command", { text: "buy 1 lot nifty 24000 ce" })).status).toBe(401);
  });

  it("signs up through the app, verifies, and keeps risk limits and paper trades in the account", async () => {
    const s = await device();
    const r = await post(s, "/api/account/signup", { username: "karthik", email: "karthik@example.com", password: "correct horse battery" });
    // Sign-up doesn't let anyone in: still on the login screen until the email is verified.
    expect(r.body).toEqual({ verify: "karthik@example.com" });
    expect((await get(s, "/api/account")).status).toBe("signed_out");
    expect((await post(s, "/api/command", { text: "what is my pnl" })).status).toBe(401);
    const early = await post(s, "/api/account/login", { login: "karthik", password: "correct horse battery" });
    expect(early.status).toBe(403);
    expect(early.body).toMatchObject({ code: "verify_email", email: "karthik@example.com" });
    expect((await post(s, "/api/account/resend", { email: "karthik@example.com" })).status).toBe(200);
    const wrong = await post(s, "/api/account/verify", { email: "karthik@example.com", code: latestCode().code === "000000" ? "111111" : "000000" });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error).toMatch(/code isn't right/);
    expect((await post(s, "/api/account/verify", latestCode())).body.status).toBe("signed_in");
    expect((await post(s, "/api/risk", DEMO_RISK)).status).toBe(200);
    expect(await say(s, "buy 2 lots nifty 24000 ce")).toMatchObject({ replies: [expect.stringMatching(/Bought 150 NIFTY 24000 CE/)] });
    await settle();

    // A second Mac: same account, fresh data folder.
    const other = await device();
    expect((await post(other, "/api/account/login", { login: "karthik@example.com", password: "correct horse battery" })).body.status).toBe("signed_in");
    const st = await get(other, "/api/state");
    expect(st.risk).toEqual(DEMO_RISK);
    expect(st.positions[0]).toMatchObject({ quantity: 150 });
    expect(st.orders[0]).toMatchObject({ status: "COMPLETE", filledQuantity: 150 });
  });

  it("logging out clears the screen; the next user sees only their own data", async () => {
    const s = await device();
    await signedUpVerified(s, "alice");
    await post(s, "/api/risk", DEMO_RISK);
    await say(s, "buy 1 lot nifty 24000 ce");
    await settle();
    expect((await post(s, "/api/account/logout")).body.status).toBe("signed_out");
    const st = await get(s, "/api/state");
    expect(st.risk).toBeNull();
    expect(st.positions).toEqual([]);
    await signedUpVerified(s, "bob");
    const bob = await get(s, "/api/state");
    expect(bob.positions).toEqual([]);
    expect(bob.risk).toBeNull();
  });

  it("resets the paper account in the app and in the account", async () => {
    const s = await device();
    await signedUpVerified(s);
    await post(s, "/api/risk", DEMO_RISK);
    await say(s, "buy 1 lot nifty 24000 ce");
    await settle();
    expect((await post(s, "/api/account/paper/reset")).status).toBe(200);
    expect((await get(s, "/api/state")).positions).toEqual([]);
    const other = await device();
    await post(other, "/api/account/login", { login: "karthik", password: "correct horse battery" });
    expect((await get(other, "/api/state")).orders).toEqual([]);
  });

  it("saves the Kite login to the account (encrypted there) and picks it up on another Mac", async () => {
    const s = await device();
    await signedUpVerified(s);
    const saved = await post(s, "/api/account/brokers/kite", { apiKey: "abcd1234wxyz", apiSecret: "TOP-SECRET", staticIps: "203.0.113.10" });
    expect(saved.body).toMatchObject({ broker: "kite", apiKey: "abcd…wxyz", hasSecret: true });
    expect(JSON.stringify(saved.body)).not.toContain("TOP-SECRET");
    expect((await get(s, "/api/health")).kite).toBe("login required");
    const list = await get(s, "/api/account/brokers");
    expect(list.catalog[0]).toMatchObject({ id: "kite" });
    expect(JSON.stringify(list)).not.toContain("TOP-SECRET");
    const other = await device();
    await post(other, "/api/account/login", { login: "karthik", password: "correct horse battery" });
    expect((await get(other, "/api/health")).kite).toBe("login required");
    expect((await other.app.inject({ url: "/api/kite/login" })).headers.location).toContain("api_key=abcd1234wxyz");
  });

  it("finishes a Google sign-in handed back to the app", async () => {
    const s = await device();
    await post(s, "/api/account/signup", { username: "karthik", email: "karthik@example.com", password: "correct horse battery" });
    await backend.app.inject({ method: "POST", url: "/api/verify-email", payload: latestCode() });
    const token = (await backend.app.inject({ method: "POST", url: "/api/login", payload: { login: "karthik", password: "correct horse battery" } })).json().token;
    const done = await backend.app.inject({ url: "/desktop/google/done", headers: { authorization: `Bearer ${token}` } });
    const ott = decodeURIComponent(done.body.match(/buddy:\/\/auth\?ott=([^&"]+)/)![1]!);
    await post(s, "/api/account/logout");
    await s.completeGoogle(ott);
    expect((await get(s, "/api/account")).status).toBe("signed_in");
  });

  it("refuses commands from other websites and from websockets they open", async () => {
    const s = await device();
    await signedUpVerified(s);
    expect((await post(s, "/api/risk", DEMO_RISK, { origin: "https://evil.example" })).status).toBe(403);
    const ws = await s.app.inject({ url: "/ws", headers: { origin: "https://evil.example", upgrade: "websocket", connection: "Upgrade", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", "sec-websocket-version": "13" } });
    expect(ws.statusCode).toBe(403);
    expect((await post(s, "/api/risk", DEMO_RISK, { origin: "http://127.0.0.1:3000" })).status).toBe(200);
  });

  it("an unverified account can't get in at all, so there's nothing to trade with", async () => {
    const s = await device();
    await post(s, "/api/account/signup", { username: "karthik", email: "karthik@example.com", password: "correct horse battery" });
    expect((await post(s, "/api/risk", DEMO_RISK)).status).toBe(401);
    expect((await post(s, "/api/mode", { mode: "LIVE", confirm: "GO LIVE" })).status).toBe(401);
  });

  it("users can't set Buddy's own AI keys (Anthropic, OpenAI): those only come from the server's environment", async () => {
    const s = await device();
    await signedUpVerified(s);
    await post(s, "/api/keys", { anthropicApiKey: "sk-ant-user-supplied", openaiApiKey: "sk-user-supplied" });
    const h = await get(s, "/api/health");
    expect(h.claude).toBe("key not set");
    expect(h.openai).not.toBe("ready");
  });

  it("sends orders to the account's audit log", async () => {
    const s = await device();
    await signedUpVerified(s);
    await post(s, "/api/risk", DEMO_RISK);
    await say(s, "buy 1 lot nifty 24000 ce");
    await settle(3500);
    const token = (await backend.app.inject({ method: "POST", url: "/api/login", payload: { login: "karthik", password: "correct horse battery" } })).json().token;
    const log = (await backend.app.inject({ url: "/api/me/audit", headers: { authorization: `Bearer ${token}` } })).json() as Array<{ event: string }>;
    expect(log.map((e) => e.event)).toContain("order");
  });
});

describe("saved login when the account service is asleep", () => {
  it("keeps the token and reconnects instead of logging out; a 401 ends it", async () => {
    const { AccountLink } = await import("../apps/server/src/account.js");
    let token: string | undefined = "saved";
    const store = { get: () => token, set: (t: string | undefined) => { token = t; } };
    let mode: "down" | "up" | "expired" = "down";
    const fake = (async () => {
      if (mode === "down") throw new Error("ECONNREFUSED");
      if (mode === "expired") return new Response(JSON.stringify({ message: "Unauthorized" }), { status: 401 });
      const data = { settings: { risk: null, prefs: {}, killSwitch: false }, paper: { orders: [], positions: [] }, brokers: [], kite: null };
      return new Response(JSON.stringify({ user: { id: "u1", email: "a@b.c", emailVerified: true, username: "abc", name: "abc" }, data }), { status: 200 });
    }) as typeof fetch;
    const link = new AccountLink("https://acc.example", store, fake);
    expect(await link.resume()).toEqual({ status: "signed_out", reconnecting: true });
    expect(token).toBe("saved");
    mode = "up";
    expect((await link.resume()).status).toBe("signed_in");
    mode = "expired";
    const fresh = new AccountLink("https://acc.example", store, fake);
    expect(await fresh.resume()).toEqual({ status: "signed_out" });
    expect(token).toBeUndefined();
  });
});

describe("saved login when the account server is an older version", () => {
  it("says the server needs updating instead of 'waking up', and keeps the token", async () => {
    const { AccountLink } = await import("../apps/server/src/account.js");
    let token: string | undefined = "saved";
    const store = { get: () => token, set: (t: string | undefined) => { token = t; } };
    const old = (async () => new Response(JSON.stringify({ message: "Route GET:/api/me/bootstrap not found" }), { status: 404 })) as typeof fetch;
    const state = await new AccountLink("https://acc.example", store, old).resume();
    expect(state).toMatchObject({ status: "signed_out" });
    expect(state).not.toHaveProperty("reconnecting");
    expect((state as { ended?: string }).ended).toMatch(/older version/);
    expect(token).toBe("saved");
    await expect(new AccountLink("https://acc.example", store, old).logIn("a", "b")).rejects.toThrow(/older version/);
  });
});

describe("opening Buddy with a saved login (the account service sleeps on the free plan)", () => {
  it("opens at once from this Mac's copy, paper only, and unlocks live trading when the service confirms", async () => {
    const acc = await switchable();
    const dir = tmp();
    const first = await device({ dir, url: acc.url });
    await signedUpVerified(first);
    await post(first, "/api/risk", DEMO_RISK);
    await say(first, "buy 1 lot nifty 24000 ce");
    await settle();
    await first.app.close(); servers.splice(servers.indexOf(first), 1);

    acc.state.up = false; // asleep
    const t0 = Date.now();
    const s = await device({ dir, url: acc.url, live: true });
    expect(Date.now() - t0).toBeLessThan(3000); // no waiting on the service
    const a = await get(s, "/api/account");
    expect(a).toMatchObject({ status: "signed_in", syncing: true, user: { username: "karthik" } });
    const st = await get(s, "/api/state");
    expect(st.risk).toEqual(DEMO_RISK);
    expect(st.positions).toHaveLength(1);
    // Paper trading works; live trading waits for the service.
    expect((await post(s, "/api/mode", { mode: "LIVE", confirm: "GO LIVE" })).body.error).toMatch(/still confirming your login/);
    // A change made meanwhile is kept, and sent to the account once the service answers.
    await post(s, "/api/risk", { ...DEMO_RISK, maxLots: 3 });

    acc.state.up = true; // awake
    await settle(6000);
    expect(await get(s, "/api/account")).toMatchObject({ status: "signed_in", user: { username: "karthik" } });
    expect((await get(s, "/api/account")).syncing).toBeUndefined();
    const token = (await backend.app.inject({ method: "POST", url: "/api/login", payload: { login: "karthik", password: "correct horse battery" } })).json().token;
    const saved = (await backend.app.inject({ url: "/api/me/settings", headers: { authorization: `Bearer ${token}` } })).json();
    expect(saved.risk.maxLots).toBe(3);
    expect((await post(s, "/api/mode", { mode: "LIVE", confirm: "GO LIVE" })).body.error).toMatch(/Connect Zerodha first/);
  }, 20_000);

  it("a login that ended elsewhere (password reset) goes back to the login screen and says why", async () => {
    const dir = tmp();
    const first = await device({ dir });
    await signedUpVerified(first);
    await first.app.close(); servers.splice(servers.indexOf(first), 1);
    await backend.app.inject({ method: "POST", url: "/api/forgot-password", payload: { email: "karthik@example.com" } });
    await backend.app.inject({ method: "POST", url: "/api/reset-password", payload: { ...latestCode(), password: "a brand new password" } });
    const s = await device({ dir });
    await settle(1500);
    expect(await get(s, "/api/account")).toMatchObject({ status: "signed_out", ended: expect.stringMatching(/login has ended/) });
    expect((await post(s, "/api/command", { text: "what is my pnl" })).status).toBe(401);
  });

  it("this Mac's copy never holds the Kite API secret", async () => {
    const dir = tmp();
    const s = await device({ dir });
    await signedUpVerified(s);
    await post(s, "/api/account/brokers/kite", { apiKey: "abcd1234wxyz", apiSecret: "TOP-SECRET" });
    const { SecretStore } = await import("../apps/server/src/secrets.js");
    const copy = new SecretStore(dir).get("ACCOUNT_CACHE")!;
    expect(copy).toContain("abcd1234wxyz");
    expect(copy).not.toContain("TOP-SECRET");
  });

  it("resets a forgotten password with the emailed code, then logs in", async () => {
    const s = await device();
    await signedUpVerified(s);
    await post(s, "/api/account/logout");
    expect((await post(s, "/api/account/forgot", { email: "karthik@example.com" })).status).toBe(200);
    expect((await post(s, "/api/account/reset", { ...latestCode(), password: "a brand new password" })).status).toBe(200);
    expect((await post(s, "/api/account/login", { login: "karthik", password: "a brand new password" })).body.status).toBe("signed_in");
  });

  it("changes the password while signed in and stays signed in on this Mac", async () => {
    const s = await device();
    await signedUpVerified(s);
    expect((await post(s, "/api/account/password", { current: "wrong password!!", next: "a brand new password" })).status).toBe(400);
    expect((await post(s, "/api/account/password", { current: "correct horse battery", next: "short" })).status).toBe(400);
    expect((await post(s, "/api/account/password", { current: "correct horse battery", next: "a brand new password" })).status).toBe(200);
    expect((await post(s, "/api/account/refresh")).body.status).toBe("signed_in");
  });
});

describe("logging out", () => {
  it("is immediate even while the account server is asleep, and the saved login is gone", async () => {
    const acc = await switchable();
    const dir = tmp();
    const s = await device({ dir, url: acc.url });
    await signedUpVerified(s);
    acc.state.hang = true; // Render's free plan, waking up
    const t0 = Date.now();
    const out = await post(s, "/api/account/logout");
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(out.body.status).toBe("signed_out");
    expect((await post(s, "/api/command", { text: "what is my pnl" })).status).toBe(401);
    await s.app.close(); servers.splice(servers.indexOf(s), 1);
    acc.state.hang = false;
    const again = await device({ dir, url: acc.url });
    expect((await get(again, "/api/account")).status).toBe("signed_out"); // no saved login or copy left behind
  }, 15_000);
});

describe("push-to-talk follows sign-in", () => {
  it("no pill while signed out; signing out mid-hold cancels the hold and the key then does nothing", async () => {
    const pills: boolean[] = [];
    const s = await device({ onPill: (show) => pills.push(show) });
    expect(pills).toEqual([false]);
    await signedUpVerified(s);
    await s.app.listen({ port: 0, host: "127.0.0.1" });
    const got: Array<{ type: string; down?: boolean; cancelled?: boolean }> = [];
    const ws = new WebSocket(`ws://127.0.0.1:${(s.app.server.address() as AddressInfo).port}/ws`);
    ws.onmessage = (m) => got.push(JSON.parse(String(m.data)));
    await new Promise((r) => { ws.onopen = r; });
    await settle();
    expect(pills.at(-1)).toBe(true);
    s.talk.keyEvent("leftOption", true);
    await settle(100);
    expect(got.filter((m) => m.type === "ptt")).toEqual([{ type: "ptt", down: true }]);
    await post(s, "/api/account/logout");
    await settle();
    expect(got.filter((m) => m.type === "ptt").at(-1)).toEqual({ type: "ptt", down: false, cancelled: true });
    expect(pills.at(-1)).toBe(false);
    s.talk.keyEvent("leftOption", false);
    s.talk.keyEvent("leftOption", true);
    await settle(100);
    expect(got.filter((m) => m.type === "ptt")).toHaveLength(2);
    ws.close();
  });
});
