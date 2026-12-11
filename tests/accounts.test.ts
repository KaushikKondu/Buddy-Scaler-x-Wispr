import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { brokerConnections } from "@buddy/db";
import { keyRingFrom, newMasterKey, open, seal } from "@buddy/crypto";
import { buildAccountsApp, type AccountsApp } from "../apps/accounts/src/app.js";
import { loadAccountsConfig } from "../apps/accounts/src/config.js";

let dir: string;
let ctx: AccountsApp;
const BASE = "http://localhost:4000";

// Set TEST_DATABASE_URL to run these against a real Postgres server instead of the embedded one.
const TEST_DB = process.env.TEST_DATABASE_URL;
async function start(rateLimit = false) {
  dir = mkdtempSync(join(tmpdir(), "buddy-accounts-"));
  ctx = await buildAccountsApp({ config: loadAccountsConfig({ BUDDY_DATA_DIR: dir, ACCOUNTS_PUBLIC_URL: BASE } as NodeJS.ProcessEnv), inMemoryDb: !TEST_DB, databaseUrl: TEST_DB, rateLimit, logger: false });
  if (TEST_DB) await ctx.db.execute(sql`TRUNCATE users, sessions, accounts, verifications, user_settings, broker_connections, paper_orders, paper_positions, audit_events CASCADE`);
}
beforeEach(async () => { await start(); });
afterEach(async () => { await ctx.app.close(); rmSync(dir, { recursive: true, force: true }); });

const json = (r: { body: string }) => (r.body ? JSON.parse(r.body) : null);
const auth = (token: string) => ({ authorization: `Bearer ${token}` });
/** The 6-digit code in the latest email. */
const lastCode = () => ctx.mailer.outbox.at(-1)!.text.match(/\b(\d{6})\b/)![1]!;

async function signUp(username: string, email = `${username}@example.com`, password = "correct horse battery") {
  const r = await ctx.app.inject({ method: "POST", url: "/api/auth/sign-up/email", payload: { email, password, name: username, username } });
  return { status: r.statusCode, body: json(r), token: (r.headers["set-auth-token"] as string) ?? json(r)?.token };
}
async function verify(email = ctx.mailer.outbox.at(-1)!.to, code = lastCode()) {
  return ctx.app.inject({ method: "POST", url: "/api/verify-email", payload: { email, code } });
}
async function verifiedUser(username: string) {
  const s = await signUp(username);
  await verify();
  const login = await ctx.app.inject({ method: "POST", url: "/api/login", payload: { login: username, password: "correct horse battery" } });
  return json(login).token as string;
}

describe("starts with nothing configured", () => {
  it("embedded database, emails printed to the log, Google hidden", async () => {
    const h = json(await ctx.app.inject({ url: "/api/health" }));
    expect(h).toMatchObject({ server: "ok", database: TEST_DB ? "postgres" : "embedded", google: "key not set" });
    expect(h.email).toMatch(/printed to log/);
    expect((await ctx.app.inject({ url: "/desktop/google" })).statusCode).toBe(404);
  });
  it("generates its secrets once and reuses them", () => {
    const a = loadAccountsConfig({ BUDDY_DATA_DIR: dir } as NodeJS.ProcessEnv);
    const b = loadAccountsConfig({ BUDDY_DATA_DIR: dir } as NodeJS.ProcessEnv);
    expect(a.masterKey).toBe(b.masterKey);
    expect(a.authSecret).toBe(b.authSecret);
  });
});

describe("Google sign-in for the desktop app", () => {
  it("with keys set, opens Google's consent page with PKCE and Buddy's callback", async () => {
    await ctx.app.close();
    rmSync(dir, { recursive: true, force: true });
    dir = mkdtempSync(join(tmpdir(), "buddy-accounts-"));
    ctx = await buildAccountsApp({ config: loadAccountsConfig({ BUDDY_DATA_DIR: dir, ACCOUNTS_PUBLIC_URL: BASE, GOOGLE_CLIENT_ID: "test-client.apps.googleusercontent.com", GOOGLE_CLIENT_SECRET: "test-secret" } as NodeJS.ProcessEnv), inMemoryDb: true, rateLimit: false, logger: false });
    expect(json(await ctx.app.inject({ url: "/api/health" })).google).toBe("ready");
    const r = await ctx.app.inject({ url: "/desktop/google" });
    expect(r.statusCode).toBe(302);
    const to = new URL(r.headers.location as string);
    expect(to.hostname).toBe("accounts.google.com");
    expect(to.searchParams.get("redirect_uri")).toBe(`${BASE}/api/auth/callback/google`);
    expect(to.searchParams.get("code_challenge_method")).toBe("S256");
    expect(to.searchParams.get("scope")).toContain("email");
    expect(r.headers["set-cookie"]).toBeTruthy(); // state cookie for the callback
  });
  it("hands a finished sign-in back to the app as a one-time token", async () => {
    const t = await verifiedUser("karthik");
    const r = await ctx.app.inject({ url: "/desktop/google/done", headers: auth(t) });
    const ott = r.body.match(/buddy:\/\/auth\?ott=([^&"]+)/)![1]!;
    const v = await ctx.app.inject({ method: "POST", url: "/api/auth/one-time-token/verify", payload: { token: decodeURIComponent(ott) } });
    expect(v.statusCode).toBe(200);
    expect(json(v).user.username).toBe("karthik");
    expect((await ctx.app.inject({ method: "POST", url: "/api/auth/one-time-token/verify", payload: { token: decodeURIComponent(ott) } })).statusCode).not.toBe(200); // single use
  });
});

describe("sign up, verify, log in", () => {
  it("signs up and sends a verification email, but gives no session until the email is verified", async () => {
    const s = await signUp("karthik");
    expect(s.status).toBe(200);
    expect(s.token).toBeFalsy();
    expect(ctx.mailer.outbox.at(-1)).toMatchObject({ to: "karthik@example.com", subject: /^\d{6} is your Buddy code$/ });
    expect(ctx.mailer.outbox.at(-1)!.text).not.toMatch(/https?:\/\//); // a code, never a link
  });
  it("a login before verifying says so (with the address), and can resend the code", async () => {
    await signUp("karthik");
    for (const login of ["karthik", "karthik@example.com"]) {
      const r = await ctx.app.inject({ method: "POST", url: "/api/login", payload: { login, password: "correct horse battery" } });
      expect(r.statusCode).toBe(403);
      expect(json(r)).toMatchObject({ error: "verify_email", email: "karthik@example.com" });
    }
    // a wrong password still gets the generic answer, even for an unverified account
    const bad = await ctx.app.inject({ method: "POST", url: "/api/login", payload: { login: "karthik", password: "nope nope nope" } });
    expect(bad.statusCode).toBe(401);
    const before = ctx.mailer.outbox.length;
    expect((await ctx.app.inject({ method: "POST", url: "/api/resend-verification", payload: { email: "karthik@example.com" } })).statusCode).toBe(200);
    expect(ctx.mailer.outbox.length).toBe(before + 1);
    // unknown address: same answer, nothing sent
    expect((await ctx.app.inject({ method: "POST", url: "/api/resend-verification", payload: { email: "ghost@example.com" } })).statusCode).toBe(200);
    expect(ctx.mailer.outbox.length).toBe(before + 1);
  });
  it("accepts sign-up and login from the desktop app's server (no Origin header) in production mode", async () => {
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      expect((await signUp("prod")).status).toBe(200);
      await verify();
      const r = await ctx.app.inject({ method: "POST", url: "/api/login", payload: { login: "prod", password: "correct horse battery" } });
      expect(r.statusCode).toBe(200);
    } finally { process.env.NODE_ENV = prev; }
  });
  it("rejects bad usernames, short passwords and duplicate emails", async () => {
    expect((await signUp("Bad Name!")).status).toBe(400);
    expect((await ctx.app.inject({ method: "POST", url: "/api/auth/sign-up/email", payload: { email: "x@example.com", password: "short", name: "x", username: "xyz" } })).statusCode).toBe(400);
    await signUp("first", "same@example.com");
    // A second sign-up with a taken email looks the same (no hint that the address has an account) but creates nothing.
    await signUp("second", "same@example.com");
    expect((await ctx.db.query.user.findMany()).filter((u) => u.email === "same@example.com")).toHaveLength(1);
  });
  it("the emailed code verifies the address and signs in at once, with the user's data", async () => {
    await signUp("karthik");
    const r = await verify();
    expect(r.statusCode).toBe(200);
    const body = json(r);
    expect(body.user).toMatchObject({ email: "karthik@example.com", username: "karthik", emailVerified: true });
    expect(body.data).toEqual({ settings: { risk: null, prefs: {}, killSwitch: false }, paper: { orders: [], positions: [], day: null, carried: 0 }, brokers: [], kite: null });
    expect(json(await ctx.app.inject({ url: "/api/me", headers: auth(body.token) })).emailVerified).toBe(true);
  });
  it("a wrong or reused code is refused with one message, and codes run out after 5 tries", async () => {
    await signUp("karthik");
    const code = lastCode();
    const wrong = code === "000000" ? "111111" : "000000";
    const bad = await verify("karthik@example.com", wrong);
    expect(bad.statusCode).toBe(400);
    expect(json(bad).error).toBe("invalid_code");
    expect((await verify("karthik@example.com", "12ab56")).statusCode).toBe(400);
    for (let i = 0; i < 5; i++) await verify("karthik@example.com", wrong);
    expect((await verify("karthik@example.com", code)).statusCode).toBe(400); // used up: ask for a new one
    await ctx.app.inject({ method: "POST", url: "/api/resend-verification", payload: { email: "karthik@example.com" } });
    expect((await verify()).statusCode).toBe(200);
    expect((await verify("karthik@example.com", lastCode())).statusCode).toBe(400); // single use
  });
  it("links from older emails land on a static page that shows nothing from the URL", async () => {
    for (const url of ["/verified?error=x", "/reset-password?token=%3C%2Fscript%3E%3Cscript%3Ealert(1)%3C%2Fscript%3E"]) {
      const r = await ctx.app.inject({ url });
      expect(r.statusCode).toBe(200);
      expect(r.body).toMatch(/Buddy uses codes now/);
      expect(r.body).not.toMatch(/alert|<script/);
    }
  });
  it("logs in with username or email; failures say whether the account or the password is wrong", async () => {
    await signUp("karthik");
    await verify();
    for (const login of ["karthik", "KARTHIK", "karthik@example.com"]) {
      const r = await ctx.app.inject({ method: "POST", url: "/api/login", payload: { login, password: "correct horse battery" } });
      expect(r.statusCode).toBe(200);
      expect(json(r).token).toBeTruthy();
      // one round trip: the login answer carries the user and their data
      expect(json(r).user).toMatchObject({ username: "karthik", emailVerified: true });
      expect(json(r).data.settings).toEqual({ risk: null, prefs: {}, killSwitch: false });
    }
    const bad = await ctx.app.inject({ method: "POST", url: "/api/login", payload: { login: "karthik", password: "nope nope nope" } });
    expect(bad.statusCode).toBe(401);
    expect(json(bad)).toMatchObject({ error: "wrong_password", message: "Incorrect password." });
    const badByEmail = await ctx.app.inject({ method: "POST", url: "/api/login", payload: { login: "karthik@example.com", password: "nope nope nope" } });
    expect(json(badByEmail)).toMatchObject({ error: "wrong_password", message: "Incorrect password." });
    const nobody = await ctx.app.inject({ method: "POST", url: "/api/login", payload: { login: "ghost@example.com", password: "nope nope nope" } });
    expect(nobody.statusCode).toBe(401);
    expect(json(nobody)).toMatchObject({ error: "no_account", message: "No account uses that email. Check it, or sign up." });
    const nobodyByName = await ctx.app.inject({ method: "POST", url: "/api/login", payload: { login: "ghost", password: "nope nope nope" } });
    expect(json(nobodyByName)).toMatchObject({ error: "no_account", message: "No account has that username. Check it, or sign up." });
  });
  it("log out ends the session", async () => {
    const token = await verifiedUser("karthik");
    expect((await ctx.app.inject({ method: "POST", url: "/api/auth/sign-out", headers: auth(token) })).statusCode).toBe(200);
    expect((await ctx.app.inject({ url: "/api/me", headers: auth(token) })).statusCode).toBe(401);
  });
  it("stores passwords as Argon2id hashes", async () => {
    await signUp("karthik");
    const rows = await ctx.db.query.account.findMany();
    expect(rows[0]!.password).toMatch(/^\$argon2id\$/);
  });
});

describe("forgot and reset password", () => {
  const forgot = (email: string) => ctx.app.inject({ method: "POST", url: "/api/forgot-password", payload: { email } });
  const reset = (code: string, password = "a brand new password") => ctx.app.inject({ method: "POST", url: "/api/reset-password", payload: { email: "karthik@example.com", code, password } });
  it("emails a code; the new password works and old sessions end", async () => {
    const old = await verifiedUser("karthik");
    expect((await forgot("karthik@example.com")).statusCode).toBe(200);
    expect(ctx.mailer.outbox.at(-1)!.subject).toMatch(/password reset code/);
    const code = lastCode();
    expect((await reset(code === "000000" ? "111111" : "000000")).statusCode).toBe(400);
    expect((await reset(code, "short")).statusCode).toBe(400);
    expect((await reset(code)).statusCode).toBe(200);
    expect((await ctx.app.inject({ url: "/api/me", headers: auth(old) })).statusCode).toBe(401);
    expect((await ctx.app.inject({ method: "POST", url: "/api/login", payload: { login: "karthik", password: "a brand new password" } })).statusCode).toBe(200);
    expect((await reset(code, "another new password")).statusCode).toBe(400); // single use
  });
  it("doesn't reveal whether an email has an account", async () => {
    const before = ctx.mailer.outbox.length;
    expect((await forgot("nobody@example.com")).statusCode).toBe(200);
    expect(ctx.mailer.outbox.length).toBe(before);
  });
  it("there is no link-based reset any more", async () => {
    await verifiedUser("karthik");
    const before = ctx.mailer.outbox.length;
    await ctx.app.inject({ method: "POST", url: "/api/auth/request-password-reset", payload: { email: "karthik@example.com", redirectTo: `${BASE}/reset-password` } });
    expect(ctx.mailer.outbox.length).toBe(before);
  });
});

describe("per-user data", () => {
  const risk = { maxOrderValue: 500000, maxQuantity: 5000, maxLots: 10, maxLossPerTrade: 10000, dailyLossLimit: 25000, maxOpenPositions: 10, maxMarginUtilisation: 0.8, restrictedSymbols: [], allowShorting: false };
  it("needs a login for every /api/me route", async () => {
    for (const url of ["/api/me", "/api/me/settings", "/api/me/paper", "/api/me/brokers", "/api/me/audit"]) {
      expect((await ctx.app.inject({ url })).statusCode).toBe(401);
    }
  });
  it("saves settings: risk limits, order defaults, kill switch", async () => {
    const t = await verifiedUser("karthik");
    const put = await ctx.app.inject({ method: "PUT", url: "/api/me/settings", headers: auth(t), payload: { risk, prefs: { product: "CARRY" } } });
    expect(put.statusCode).toBe(200);
    expect(json(await ctx.app.inject({ url: "/api/me/settings", headers: auth(t) }))).toEqual({ risk, prefs: { product: "CARRY" }, killSwitch: false });
    expect((await ctx.app.inject({ method: "PUT", url: "/api/me/settings", headers: auth(t), payload: { risk: { ...risk, maxMarginUtilisation: 3 } } })).statusCode).toBe(400);
  });
  it("saves the paper book and resets it on request", async () => {
    const t = await verifiedUser("karthik");
    const order = { tag: "B1", symbol: "NIFTY26DEC0124000CE", exchange: "NFO", side: "BUY", quantity: 75, orderType: "MARKET", product: "MIS", price: null, triggerPrice: null, status: "COMPLETE", filledQuantity: 75, averagePrice: 120.5 };
    const pos = { symbol: "NIFTY26DEC0124000CE", exchange: "NFO", product: "MIS", quantity: 75, averagePrice: 120.5, realised: 0 };
    expect((await ctx.app.inject({ method: "PUT", url: "/api/me/paper", headers: auth(t), payload: { orders: [order], positions: [pos] } })).statusCode).toBe(200);
    const book = json(await ctx.app.inject({ url: "/api/me/paper", headers: auth(t) }));
    expect(book.orders[0]).toMatchObject({ tag: "B1", averagePrice: 120.5 });
    expect(book.positions[0]).toMatchObject({ quantity: 75 });
    expect((await ctx.app.inject({ method: "DELETE", url: "/api/me/paper", headers: auth(t) })).statusCode).toBe(200);
    expect(json(await ctx.app.inject({ url: "/api/me/paper", headers: auth(t) }))).toEqual({ orders: [], positions: [], day: null, carried: 0 });
  });
  it("keeps the paper account's running day and carried P&L, and Reset clears them", async () => {
    const t = await verifiedUser("karthik");
    const pos = { symbol: "NIFTY26DEC0124000CE", exchange: "NFO", product: "NRML", quantity: 75, averagePrice: 120.5, realised: 0, dayRef: 131.25, dayRealised: -40 };
    const put = (payload: object) => ctx.app.inject({ method: "PUT", url: "/api/me/paper", headers: auth(t), payload });
    expect((await put({ orders: [], positions: [pos], day: "2026-12-10", carried: 1500 })).statusCode).toBe(200);
    const book = json(await ctx.app.inject({ url: "/api/me/paper", headers: auth(t) }));
    expect(book).toMatchObject({ day: "2026-12-10", carried: 1500 });
    expect(book.positions[0]).toMatchObject({ dayRef: 131.25, dayRealised: -40 });
    // the login answer carries it too
    const login = json(await ctx.app.inject({ method: "POST", url: "/api/login", payload: { login: "karthik", password: "correct horse battery" } }));
    expect(login.data.paper).toMatchObject({ day: "2026-12-10", carried: 1500 });
    // an app from before days were tracked sends no day: the running day is left as it was
    expect((await put({ orders: [], positions: [] })).statusCode).toBe(200);
    expect(json(await ctx.app.inject({ url: "/api/me/paper", headers: auth(t) }))).toMatchObject({ day: "2026-12-10", carried: 1500 });
    expect((await put({ orders: [], positions: [], day: "10-12-2026" })).statusCode).toBe(400);
    await ctx.app.inject({ method: "DELETE", url: "/api/me/paper", headers: auth(t) });
    expect(json(await ctx.app.inject({ url: "/api/me/paper", headers: auth(t) }))).toMatchObject({ day: null, carried: 0 });
  });
  it("two users never see each other's settings, paper trades, brokers or audit log", async () => {
    const a = await verifiedUser("alice");
    const b = await verifiedUser("bob");
    await ctx.app.inject({ method: "PUT", url: "/api/me/settings", headers: auth(a), payload: { risk } });
    const conn = json(await ctx.app.inject({ method: "PUT", url: "/api/me/brokers/kite", headers: auth(a), payload: { apiKey: "alicekey1234", apiSecret: "alice-secret-value" } }));
    await ctx.app.inject({ method: "POST", url: "/api/me/audit", headers: auth(a), payload: { events: [{ event: "order", data: { symbol: "NIFTY" } }] } });
    expect(json(await ctx.app.inject({ url: "/api/me/settings", headers: auth(b) })).risk).toBeNull();
    expect(json(await ctx.app.inject({ url: "/api/me/brokers", headers: auth(b) }))).toEqual([]);
    expect(json(await ctx.app.inject({ url: "/api/me/audit", headers: auth(b) }))).toEqual([]);
    expect((await ctx.app.inject({ url: `/api/me/brokers/${conn.id}/credentials`, headers: auth(b) })).statusCode).toBe(404);
    expect((await ctx.app.inject({ method: "DELETE", url: `/api/me/brokers/${conn.id}`, headers: auth(b) })).statusCode).toBe(404);
    expect((await ctx.app.inject({ url: `/api/me/brokers/${conn.id}/credentials`, headers: auth(a) })).statusCode).toBe(200);
  });
  it("deleting the account removes everything that belonged to it", async () => {
    const t = await verifiedUser("karthik");
    await ctx.app.inject({ method: "PUT", url: "/api/me/brokers/kite", headers: auth(t), payload: { apiKey: "key12345678", apiSecret: "secret-value" } });
    expect((await ctx.app.inject({ method: "DELETE", url: "/api/me", headers: auth(t), payload: { confirm: "nope" } })).statusCode).toBe(400);
    expect((await ctx.app.inject({ method: "DELETE", url: "/api/me", headers: auth(t), payload: { confirm: "DELETE" } })).statusCode).toBe(200);
    expect(await ctx.db.select().from(brokerConnections)).toHaveLength(0);
    expect((await ctx.app.inject({ url: "/api/me", headers: auth(t) })).statusCode).toBe(401);
  });
});

describe("broker connections (generic, Kite first)", () => {
  it("lists supported brokers with the fields each needs", async () => {
    const list = json(await ctx.app.inject({ url: "/api/brokers" }));
    expect(list[0]).toMatchObject({ id: "kite", name: "Zerodha Kite", authType: "oauth-redirect" });
    expect(list[0].fields.find((f: { key: string }) => f.key === "apiSecret").secret).toBe(true);
  });
  it("needs a signed-in (so verified) user to save broker credentials", async () => {
    await signUp("karthik");
    const r = await ctx.app.inject({ method: "PUT", url: "/api/me/brokers/kite", payload: { apiKey: "k", apiSecret: "s" } });
    expect(r.statusCode).toBe(401);
  });
  it("encrypts the secret, never returns it in lists, and gives it only to the owner's app", async () => {
    const t = await verifiedUser("karthik");
    const saved = json(await ctx.app.inject({ method: "PUT", url: "/api/me/brokers/kite", headers: auth(t), payload: { apiKey: "abcd1234wxyz", apiSecret: "TOP-SECRET-VALUE", staticIps: "203.0.113.10" } }));
    expect(saved).toMatchObject({ broker: "kite", apiKey: "abcd…wxyz", staticIps: ["203.0.113.10"], hasSecret: true, status: "credentials_saved" });
    const listed = (await ctx.app.inject({ url: "/api/me/brokers", headers: auth(t) })).body;
    expect(listed).not.toContain("TOP-SECRET-VALUE");
    expect(listed).not.toContain("abcd1234wxyz");
    const [row] = await ctx.db.select().from(brokerConnections).where(eq(brokerConnections.id, saved.id));
    expect(row!.secretCiphertext).not.toContain("TOP-SECRET-VALUE");
    const creds = json(await ctx.app.inject({ url: `/api/me/brokers/${saved.id}/credentials`, headers: auth(t) }));
    expect(creds).toMatchObject({ apiKey: "abcd1234wxyz", apiSecret: "TOP-SECRET-VALUE", staticIps: ["203.0.113.10"] });
    // updating only the key keeps the stored secret
    await ctx.app.inject({ method: "PUT", url: "/api/me/brokers/kite", headers: auth(t), payload: { apiKey: "newkey123456" } });
    expect(json(await ctx.app.inject({ url: `/api/me/brokers/${saved.id}/credentials`, headers: auth(t) })).apiSecret).toBe("TOP-SECRET-VALUE");
  });
  it("a login and the start-up bootstrap carry the Kite login in one answer, and record that it was read", async () => {
    const t = await verifiedUser("karthik");
    await ctx.app.inject({ method: "PUT", url: "/api/me/brokers/kite", headers: auth(t), payload: { apiKey: "abcd1234wxyz", apiSecret: "TOP-SECRET-VALUE" } });
    const login = json(await ctx.app.inject({ method: "POST", url: "/api/login", payload: { login: "karthik", password: "correct horse battery" } }));
    expect(login.data.kite).toMatchObject({ apiKey: "abcd1234wxyz", apiSecret: "TOP-SECRET-VALUE" });
    expect(login.data.brokers[0]).toMatchObject({ broker: "kite", apiKey: "abcd…wxyz", hasSecret: true });
    const boot = await ctx.app.inject({ url: "/api/me/bootstrap", headers: auth(t) });
    expect(boot.headers["cache-control"]).toBe("no-store");
    expect(json(boot)).toMatchObject({ user: { username: "karthik" }, data: { kite: { apiKey: "abcd1234wxyz" } } });
    expect((await ctx.app.inject({ url: "/api/me/bootstrap" })).statusCode).toBe(401);
    const audit = json(await ctx.app.inject({ url: "/api/me/audit", headers: auth(t) })) as Array<{ event: string }>;
    expect(audit.filter((e) => e.event === "broker_credentials_read").length).toBeGreaterThanOrEqual(2);
  });
  it("records the daily Kite session state reported by the app", async () => {
    const t = await verifiedUser("karthik");
    const saved = json(await ctx.app.inject({ method: "PUT", url: "/api/me/brokers/kite", headers: auth(t), payload: { apiKey: "abcd1234wxyz", apiSecret: "s3cret-value" } }));
    const r = json(await ctx.app.inject({ method: "POST", url: `/api/me/brokers/${saved.id}/status`, headers: auth(t), payload: { status: "connected", sessionExpiresAt: "2026-12-09T00:30:00.000Z" } }));
    expect(r).toMatchObject({ status: "connected" });
    expect(json(await ctx.app.inject({ method: "PUT", url: "/api/me/brokers/kite", headers: auth(t), payload: { staticIps: "not-an-ip" } })).message).toMatch(/IPv4/);
  });
});

describe("security", () => {
  it("refuses changes from other websites", async () => {
    const t = await verifiedUser("karthik");
    const r = await ctx.app.inject({ method: "PUT", url: "/api/me/settings", headers: { ...auth(t), origin: "https://evil.example" }, payload: { prefs: {} } });
    expect(r.statusCode).toBe(403);
  });
  it("rate-limits repeated wrong passwords", async () => {
    await ctx.app.close();
    rmSync(dir, { recursive: true, force: true });
    await start(true);
    await signUp("karthik");
    const codes: number[] = [];
    for (let i = 0; i < 7; i++) codes.push((await ctx.app.inject({ method: "POST", url: "/api/login", remoteAddress: "198.51.100.7", payload: { login: "karthik", password: "wrong password!" } })).statusCode);
    expect(codes).toContain(429);
  });
  it("encryption is bound to its user and connection, and survives key rotation", () => {
    const k1 = newMasterKey();
    const ring1 = keyRingFrom(k1);
    const sealed = seal(ring1, "secret", "buddy:broker:alice:c1");
    expect(open(ring1, sealed, "buddy:broker:alice:c1")).toBe("secret");
    expect(() => open(ring1, sealed, "buddy:broker:bob:c1")).toThrow();
    const ring2 = keyRingFrom(`1:${k1},2:${newMasterKey()}`);
    expect(ring2.current).toBe(2);
    expect(open(ring2, sealed, "buddy:broker:alice:c1")).toBe("secret");
  });
});

describe("database URL", () => {
  it("drops Neon's channel_binding option and keeps sslmode", async () => {
    const { cleanDatabaseUrl } = await import("../packages/db/src/index.js");
    const u = cleanDatabaseUrl("postgresql://u:p@ep-x.aws.neon.tech/neondb?sslmode=require&channel_binding=require");
    expect(cleanDatabaseUrl('"postgresql://u:p@h/db?channel_binding=require"')).toBe("postgresql://u:p@h/db");
    expect(u).toBe("postgresql://u:p@ep-x.aws.neon.tech/neondb?sslmode=require");
  });
});

describe("email via Brevo", () => {
  it("posts to Brevo's API with the verified sender, and logs (doesn't throw) on failure", async () => {
    const { createMailer, parseSender, verifyCode } = await import("../apps/accounts/src/mailer.js");
    expect(parseSender("Buddy <me@gmail.com>")).toEqual({ name: "Buddy", email: "me@gmail.com" });
    expect(parseSender("me@gmail.com")).toEqual({ name: "Buddy", email: "me@gmail.com" });
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const logs: string[] = [];
    let status = 201;
    const fake = (async (url: string, init: RequestInit) => { calls.push({ url, init }); return new Response("{}", { status }); }) as unknown as typeof fetch;
    const cfg = { BREVO_API_KEY: "xkeysib-test", EMAIL_FROM: "Buddy <me@gmail.com>" } as Parameters<typeof createMailer>[0];
    const m = createMailer(cfg, (s) => logs.push(s), fake);
    expect(m.mode).toBe("brevo");
    await m.send(verifyCode("u@example.com", "123456"));
    expect(calls[0]!.url).toBe("https://api.brevo.com/v3/smtp/email");
    expect((calls[0]!.init.headers as Record<string, string>)["api-key"]).toBe("xkeysib-test");
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body).toMatchObject({ sender: { name: "Buddy", email: "me@gmail.com" }, to: [{ email: "u@example.com" }], subject: "123456 is your Buddy code" });
    expect(body.htmlContent).toContain("123456");
    status = 400;
    await m.send(verifyCode("u@example.com", "123456"));
    expect(logs.at(-1)).toContain("Brevo answered 400");
    expect(createMailer({} as Parameters<typeof createMailer>[0], () => {}).mode).toBe("log");
  });
});
