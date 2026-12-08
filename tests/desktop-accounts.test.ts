// The Buddy server (what the desktop app runs) signed in to a real accounts backend over HTTP.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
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
  await backend.app.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A Buddy server, like one desktop app on one Mac, with its own data folder. */
async function device() {
  const s = await buildApp({ config: loadConfig({ BUDDY_DATA_DIR: tmp(), ACCOUNTS_URL: backendUrl } as NodeJS.ProcessEnv), tickMs: 0, whisperHealth: false });
  servers.push(s);
  return s;
}
const post = async (s: Awaited<ReturnType<typeof buildApp>>, url: string, payload: unknown = {}, headers: Record<string, string> = {}) => {
  const r = await s.app.inject({ method: "POST", url, payload: payload as object, headers });
  return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
};
const get = async (s: Awaited<ReturnType<typeof buildApp>>, url: string) => JSON.parse((await s.app.inject({ url })).body);
const say = async (s: Awaited<ReturnType<typeof buildApp>>, text: string) => (await post(s, "/api/command", { text })).body;
const verifyLatestEmail = async () => {
  const u = new URL(backend.mailer.outbox.at(-1)!.text.match(/https?:\/\/\S+/)![0]);
  await backend.app.inject({ url: u.pathname + u.search });
};
const settle = (ms = 1200) => new Promise((r) => setTimeout(r, ms));

async function signedUpVerified(s: Awaited<ReturnType<typeof buildApp>>, username = "karthik") {
  expect((await post(s, "/api/account/signup", { username, email: `${username}@example.com`, password: "correct horse battery" })).status).toBe(200);
  await verifyLatestEmail();
  const r = await post(s, "/api/account/login", { login: username, password: "correct horse battery" });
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
    await verifyLatestEmail();
    expect((await post(s, "/api/account/login", { login: "karthik", password: "correct horse battery" })).body.status).toBe("signed_in");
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
    await verifyLatestEmail();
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
      return new Response(JSON.stringify({ id: "u1", email: "a@b.c", emailVerified: true, username: "abc", name: "abc" }), { status: 200 });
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
