import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { auditEvents, brokerConnections, openDb, paperAccounts, paperOrders, paperPositions, user, userSettings, type Db } from "@buddy/db";
import { keyRingFrom, mask, open, seal, type KeyRing } from "@buddy/crypto";
import { loadAccountsConfig, type AccountsConfig } from "./config.js";
import { createMailer, type Mailer } from "./mailer.js";
import { createAuth, type Auth } from "./auth.js";
import { BROKERS } from "./brokers.js";

export interface AccountsAppOptions { config?: AccountsConfig; databaseUrl?: string; inMemoryDb?: boolean; rateLimit?: boolean; logger?: boolean }
export interface AccountsApp { app: FastifyInstance; auth: Auth; db: Db; mailer: Mailer; config: AccountsConfig }

type SessionUser = { id: string; email: string; emailVerified: boolean; username?: string | null; name: string };

export async function buildAccountsApp(opts: AccountsAppOptions = {}): Promise<AccountsApp> {
  const cfg = opts.config ?? loadAccountsConfig();
  const app = Fastify({ trustProxy: true, logger: opts.logger === false ? false : { level: process.env.LOG_LEVEL ?? "info", redact: ["req.headers.authorization", "req.headers.cookie"] } });
  const url = opts.databaseUrl ?? cfg.DATABASE_URL;
  const { db, kind, close } = await openDb(url ? { url } : { dataDir: opts.inMemoryDb ? undefined : `${cfg.BUDDY_DATA_DIR}/db` });
  const mailer = createMailer(cfg, (m) => app.log.warn(m));
  const auth = createAuth(db, cfg, mailer, { rateLimit: opts.rateLimit });
  const ring: KeyRing = keyRingFrom(cfg.masterKey);
  app.addHook("onClose", async () => { await close(); });
  if (cfg.generated.length) app.log.warn(`Generated ${cfg.generated.join(" and ")} into the data folder. Set them explicitly for real hosting.`);

  // ---------- helpers ----------
  const headersOf = (req: FastifyRequest) => {
    const h = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) h.set(k, Array.isArray(v) ? v.join(", ") : String(v));
    return h;
  };
  /** Runs a request through Better Auth and returns its answer. */
  async function authFetch(req: FastifyRequest, path: string, body: unknown, method: string): Promise<Response> {
    const headers = headersOf(req);
    // Non-browser clients (the desktop app's local server) send no Origin; browsers from other sites were already
    // refused by the origin hook, so a missing Origin is this service's own client.
    if (!headers.has("origin")) headers.set("origin", new URL(cfg.ACCOUNTS_PUBLIC_URL).origin);
    // Rate limits are per client IP (behind Render's proxy, from X-Forwarded-For via trustProxy).
    headers.set("x-buddy-client-ip", req.ip);
    const init: RequestInit = { method, headers };
    if (method !== "GET" && method !== "HEAD" && body !== undefined) {
      init.body = typeof body === "string" ? body : JSON.stringify(body);
      (init.headers as Headers).set("content-type", "application/json");
      (init.headers as Headers).delete("content-length");
    }
    return auth.handler(new Request(new URL(path, cfg.ACCOUNTS_PUBLIC_URL), init));
  }
  /** Copies Better Auth's answer (status, cookies, auth token header, body) to the reply. */
  async function forward(reply: FastifyReply, res: Response) {
    reply.status(res.status);
    res.headers.forEach((v, k) => { if (k !== "set-cookie" && k !== "content-length" && k !== "content-encoding") reply.header(k, v); });
    const cookies = res.headers.getSetCookie?.() ?? [];
    if (cookies.length) reply.header("set-cookie", cookies);
    return reply.send(await res.text());
  }
  const viaAuth = async (req: FastifyRequest, reply: FastifyReply) => forward(reply, await authFetch(req, req.url, req.body, req.method));
  async function currentUser(req: FastifyRequest): Promise<SessionUser | null> {
    const s = await auth.api.getSession({ headers: headersOf(req) });
    return (s?.user as SessionUser | undefined) ?? null;
  }
  /** Every /api/me route: a signed-in user with a verified email (sessions only exist after verification). */
  const requireUser = () => async (req: FastifyRequest, reply: FastifyReply) => {
    const u = await currentUser(req);
    if (!u) return reply.code(401).send({ error: "not_signed_in", message: "Please log in." });
    if (!u.emailVerified) return reply.code(403).send({ error: "verify_email", message: "Verify your email first. Check your inbox for the link." });
    (req as FastifyRequest & { user: SessionUser }).user = u;
  };
  const me = (req: FastifyRequest) => (req as FastifyRequest & { user: SessionUser }).user;
  const context = (userId: string, connId: string) => `buddy:broker:${userId}:${connId}`;
  const audit = (userId: string, event: string, data?: unknown) => db.insert(auditEvents).values({ id: randomUUID(), userId, event, data: data ?? null });
  const publicUser = (u: SessionUser) => ({ id: u.id, email: u.email, emailVerified: u.emailVerified, username: u.username ?? null, name: u.name });

  /**
   * Everything the app needs after a login, in one answer: settings, paper book, broker connections and the Kite
   * login. The service sleeps on the free plan and each round trip costs ~300 ms, so login is one request, not six.
   */
  /** The user's paper book: orders, positions, and the running day (which trading day, P&L of earlier days). */
  async function paperBook(userId: string) {
    const [orders, positions, [acct]] = await Promise.all([
      db.select().from(paperOrders).where(eq(paperOrders.userId, userId)).orderBy(desc(paperOrders.createdAt)).limit(1000),
      db.select().from(paperPositions).where(eq(paperPositions.userId, userId)),
      db.select().from(paperAccounts).where(eq(paperAccounts.userId, userId)),
    ]);
    return {
      orders: orders.map(({ userId: _u, ...o }) => o), positions: positions.map(({ userId: _u, ...p }) => p),
      day: acct?.day ?? null, carried: acct?.carried ?? 0,
    };
  }
  async function bootstrap(userId: string, ip: string) {
    const [settingsRows, paper, conns] = await Promise.all([
      db.select().from(userSettings).where(eq(userSettings.userId, userId)),
      paperBook(userId),
      db.select().from(brokerConnections).where(eq(brokerConnections.userId, userId)),
    ]);
    const row = settingsRows[0];
    const kite = conns.find((c) => c.broker === "kite");
    let kiteLogin: Record<string, unknown> | null = null;
    if (kite) {
      const secrets = kite.secretCiphertext ? JSON.parse(open(ring, kite.secretCiphertext, context(userId, kite.id))) : {};
      kiteLogin = { id: kite.id, ...(kite.publicConfig as Record<string, unknown>), ...secrets };
      await db.update(brokerConnections).set({ lastUsedAt: new Date() }).where(eq(brokerConnections.id, kite.id));
      await audit(userId, "broker_credentials_read", { broker: kite.broker, label: kite.label, ip });
    }
    return {
      settings: { risk: row?.risk ?? null, prefs: row?.prefs ?? {}, killSwitch: row?.killSwitch ?? false },
      paper,
      brokers: conns.map(view),
      kite: kiteLogin,
    };
  }
  /** A successful sign-in or verification from Better Auth, answered with the session token, user and their data. */
  async function signedIn(req: FastifyRequest, reply: FastifyReply, res: Response) {
    const data = (await res.json()) as { token?: string | null; user?: SessionUser };
    if (!data.token || !data.user) return reply.code(500).send({ error: "no_session", message: "The account service didn't start a session. Try again." });
    reply.header("cache-control", "no-store");
    return { token: data.token, user: publicUser(data.user), data: await bootstrap(data.user.id, req.ip) };
  }
  const emailBody = z.object({ email: z.string().email().max(200) });
  const codeBody = z.object({ email: z.string().email().max(200), code: z.string().regex(/^\d{6}$/) });
  const wrongCode = { error: "invalid_code", message: "That code isn't right, or it has expired. Check the latest email from Buddy, or send a new code." };

  // Origin check: requests that change something must come from the app (no Origin header) or from ACCOUNTS_PUBLIC_URL.
  app.addHook("onRequest", async (req, reply) => {
    if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return;
    const origin = req.headers.origin;
    if (origin && origin !== new URL(cfg.ACCOUNTS_PUBLIC_URL).origin && origin !== "null" && !origin.startsWith(`${cfg.APP_SCHEME}://`)) {
      return reply.code(403).send({ error: "bad_origin" });
    }
  });

  // ---------- health ----------
  app.get("/api/health", async () => ({
    server: "ok", database: kind, email: mailer.mode === "brevo" ? "brevo" : "printed to log (BREVO_API_KEY not set)",
    google: cfg.GOOGLE_CLIENT_ID && cfg.GOOGLE_CLIENT_SECRET ? "ready" : "key not set",
  }));

  // ---------- Better Auth (sign up, sign in, verify email, reset, Google callback, sessions) ----------
  app.route({ method: ["GET", "POST"], url: "/api/auth/*", handler: (req, reply) => viaAuth(req, reply) });

  /** Log in with username or email in one field. */
  app.post("/api/login", async (req, reply) => {
    const b = z.object({ login: z.string().min(1).max(200), password: z.string().min(1).max(200) }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: "invalid", message: "Enter your username or email and password." });
    const { login, password } = b.data;
    const path = login.includes("@") ? "/api/auth/sign-in/email" : "/api/auth/sign-in/username";
    const body = login.includes("@") ? { email: login.trim().toLowerCase(), password } : { username: login.trim().toLowerCase(), password };
    const res = await authFetch(req, path, body, "POST");
    // Right password, email not verified yet (Better Auth checks the password first): say so, with the address,
    // so the app can show "check your inbox" and offer to resend. Safe: only someone with the password gets here.
    if (res.status === 403) {
      const data = (await res.clone().json().catch(() => ({}))) as { code?: string };
      if (data.code === "EMAIL_NOT_VERIFIED") {
        const email = "email" in body ? body.email
          : (await db.select({ email: user.email }).from(user).where(eq(user.username, body.username)).limit(1))[0]?.email;
        return reply.code(403).send({ error: "verify_email", message: "Verify your email to continue. We sent a link to your inbox.", email });
      }
    }
    // Say exactly what is wrong: no such account, or the wrong password. This does reveal whether an account
    // exists (a deliberate choice for clearer messages); Better Auth's rate limit still slows guessing.
    if (res.status === 401 || res.status === 400 || res.status === 403) {
      const [found] = await db.select({ id: user.id }).from(user)
        .where("email" in body ? eq(user.email, body.email as string) : eq(user.username, body.username as string)).limit(1);
      if (!found) {
        // 401, not 404: the app reads any 404 as "account server is outdated".
        return reply.code(401).send("email" in body
          ? { error: "no_account", message: "No account uses that email. Check it, or sign up." }
          : { error: "no_account", message: "No account has that username. Check it, or sign up." });
      }
      return reply.code(401).send({ error: "wrong_password", message: "Incorrect password." });
    }
    if (!res.ok) return forward(reply, res);
    return signedIn(req, reply, res);
  });

  /** Sends a fresh verification code. Always answers ok, so it never reveals whether an account exists. */
  app.post("/api/resend-verification", async (req, reply) => {
    const b = emailBody.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: "invalid", message: "Enter a valid email." });
    const res = await authFetch(req, "/api/auth/email-otp/send-verification-otp", { email: b.data.email.trim().toLowerCase(), type: "email-verification" }, "POST").catch(() => null);
    if (res?.status === 429) return forward(reply, res);
    return { ok: true };
  });

  /** The 6-digit code from the sign-up email: verifies the address and signs in, with the user's data. */
  app.post("/api/verify-email", async (req, reply) => {
    const b = codeBody.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: "invalid", message: "Enter the 6-digit code from the email." });
    const res = await authFetch(req, "/api/auth/email-otp/verify-email", { email: b.data.email.trim().toLowerCase(), otp: b.data.code }, "POST");
    if (res.status === 429) return forward(reply, res);
    if (!res.ok) return reply.code(400).send(wrongCode);
    return signedIn(req, reply, res);
  });

  /** Emails a password reset code. Always answers ok, so it never reveals whether an account exists. */
  app.post("/api/forgot-password", async (req, reply) => {
    const b = emailBody.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: "invalid", message: "Enter a valid email." });
    const res = await authFetch(req, "/api/auth/email-otp/request-password-reset", { email: b.data.email.trim().toLowerCase() }, "POST").catch(() => null);
    if (res?.status === 429) return forward(reply, res);
    return { ok: true };
  });

  /** Sets a new password with the emailed code. Every other session of the account ends. */
  app.post("/api/reset-password", async (req, reply) => {
    const b = codeBody.extend({ password: z.string().min(10).max(128) }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: "invalid", message: "Enter the 6-digit code and a new password of at least 10 characters." });
    const res = await authFetch(req, "/api/auth/email-otp/reset-password", { email: b.data.email.trim().toLowerCase(), otp: b.data.code, password: b.data.password }, "POST");
    if (res.status === 429) return forward(reply, res);
    if (!res.ok) return reply.code(400).send(wrongCode);
    return { ok: true };
  });

  // ---------- Google sign-in for the desktop app ----------
  // The app opens /desktop/google in the system browser (Google refuses embedded windows). After Google, the browser
  // lands on /desktop/google/done, which hands a 3-minute one-time token to the app via buddy://auth?ott=…; the app
  // trades it for a session at /api/auth/one-time-token/verify.
  app.get("/desktop/google", async (req, reply) => {
    if (!cfg.GOOGLE_CLIENT_ID || !cfg.GOOGLE_CLIENT_SECRET) return reply.code(404).type("text/html").send(page("Google sign-in isn't set up", "Ask the admin to set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET."));
    const res = await auth.handler(new Request(new URL("/api/auth/sign-in/social", cfg.ACCOUNTS_PUBLIC_URL), {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "google", callbackURL: `${cfg.ACCOUNTS_PUBLIC_URL}/desktop/google/done`, errorCallbackURL: `${cfg.ACCOUNTS_PUBLIC_URL}/desktop/google/error` }),
    }));
    const data = (await res.json()) as { url?: string };
    const cookies = res.headers.getSetCookie?.() ?? [];
    if (cookies.length) reply.header("set-cookie", cookies);
    return data.url ? reply.redirect(data.url) : reply.code(502).type("text/html").send(page("Couldn't reach Google", "Please try again."));
  });
  app.get("/desktop/google/done", async (req, reply) => {
    const u = await currentUser(req);
    if (!u) return reply.redirect("/desktop/google/error");
    const ott = (await auth.api.generateOneTimeToken({ headers: headersOf(req) })) as { token: string };
    const target = `${cfg.APP_SCHEME}://auth?ott=${encodeURIComponent(ott.token)}${u.username ? "" : "&pickUsername=1"}`;
    const safe = escapeHtml(target); // the token is URL-encoded; escaped again for the HTML attribute
    return reply.type("text/html").send(page("Signed in with Google", "Returning to Buddy. You can close this tab.", { head: `<meta http-equiv="refresh" content="0;url=${safe}">`, html: `<p style="margin-top:1rem"><a href="${safe}">Open Buddy</a></p>` }));
  });
  app.get("/desktop/google/error", async (_req, reply) => reply.type("text/html").send(page("Google sign-in didn't finish", "Close this tab and try again from Buddy.")));

  // ---------- links from older emails (Buddy now sends codes): static pages, nothing from the URL is shown ----------
  app.get("/verified", async (_req, reply) => reply.type("text/html").send(page("Buddy uses codes now", "This link is from an older email. Open Buddy and log in: it sends a 6-digit code to confirm your email.")));
  app.get("/reset-password", async (_req, reply) => reply.type("text/html").send(page("Buddy uses codes now", "This link is from an older email. Open Buddy, choose “Forgot password” and type the code we email you.")));

  // ---------- the signed-in user ----------
  app.get("/api/me", { preHandler: requireUser() }, async (req) => publicUser(me(req)));
  /** The signed-in user and all their data in one answer (start-up with a saved login). */
  app.get("/api/me/bootstrap", { preHandler: requireUser() }, async (req, reply) => {
    reply.header("cache-control", "no-store");
    return { user: publicUser(me(req)), data: await bootstrap(me(req).id, req.ip) };
  });

  app.delete("/api/me", { preHandler: requireUser() }, async (req, reply) => {
    const b = z.object({ confirm: z.literal("DELETE") }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: "confirm", message: 'Type DELETE to confirm.' });
    await db.delete(user).where(eq(user.id, me(req).id)); // cascades to every table
    return { ok: true };
  });

  // ---------- settings: risk limits, order defaults, kill switch ----------
  const riskSchema = z.object({
    maxOrderValue: z.number().nonnegative(), maxQuantity: z.number().nonnegative(), maxLots: z.number().nonnegative(),
    maxLossPerTrade: z.number().nonnegative(), dailyLossLimit: z.number().nonnegative(), maxOpenPositions: z.number().nonnegative(),
    maxMarginUtilisation: z.number().min(0).max(1), restrictedSymbols: z.array(z.string().max(40)).max(200), allowShorting: z.boolean(),
  });
  const prefsSchema = z.object({ product: z.enum(["MIS", "CARRY"]).optional(), orderType: z.enum(["MARKET", "ASK"]).optional() });
  app.get("/api/me/settings", { preHandler: requireUser() }, async (req) => {
    const [row] = await db.select().from(userSettings).where(eq(userSettings.userId, me(req).id));
    return { risk: row?.risk ?? null, prefs: row?.prefs ?? {}, killSwitch: row?.killSwitch ?? false };
  });
  app.put("/api/me/settings", { preHandler: requireUser() }, async (req, reply) => {
    const b = z.object({ risk: riskSchema.nullable().optional(), prefs: prefsSchema.optional(), killSwitch: z.boolean().optional() }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: "invalid", issues: b.error.issues });
    const userId = me(req).id;
    const [cur] = await db.select().from(userSettings).where(eq(userSettings.userId, userId));
    const next = { userId, risk: b.data.risk !== undefined ? b.data.risk : (cur?.risk ?? null), prefs: b.data.prefs ?? cur?.prefs ?? {}, killSwitch: b.data.killSwitch ?? cur?.killSwitch ?? false, updatedAt: new Date() };
    await db.insert(userSettings).values(next).onConflictDoUpdate({ target: userSettings.userId, set: next });
    return { risk: next.risk, prefs: next.prefs, killSwitch: next.killSwitch };
  });

  // ---------- paper trading: saved per user, reset from the UI ----------
  const paperOrder = z.object({
    tag: z.string().max(40), symbol: z.string().max(60), exchange: z.string().max(10), side: z.enum(["BUY", "SELL"]), quantity: z.number().int(),
    orderType: z.string().max(10), product: z.string().max(10), price: z.number().nullable(), triggerPrice: z.number().nullable(),
    status: z.string().max(20), filledQuantity: z.number().int(), averagePrice: z.number(), createdAt: z.string().optional(),
  });
  const paperPosition = z.object({
    symbol: z.string().max(60), exchange: z.string().max(10), product: z.string().max(10), quantity: z.number().int(), averagePrice: z.number(), realised: z.number(),
    dayRef: z.number().nullable().optional(), dayRealised: z.number().optional(),
  });
  app.get("/api/me/paper", { preHandler: requireUser() }, async (req) => paperBook(me(req).id));
  /** The app sends its whole paper book after each change; it replaces what is stored. */
  app.put("/api/me/paper", { preHandler: requireUser() }, async (req, reply) => {
    const b = z.object({
      orders: z.array(paperOrder).max(1000), positions: z.array(paperPosition).max(500),
      // Sent by apps from 1.3.2; older apps leave the running day as it is.
      day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(), carried: z.number().optional(),
    }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: "invalid", issues: b.error.issues });
    const userId = me(req).id;
    await db.transaction(async (tx) => {
      await tx.delete(paperOrders).where(eq(paperOrders.userId, userId));
      await tx.delete(paperPositions).where(eq(paperPositions.userId, userId));
      if (b.data.orders.length) await tx.insert(paperOrders).values(b.data.orders.map((o) => ({ ...o, id: randomUUID(), userId, createdAt: o.createdAt ? new Date(o.createdAt) : new Date() })));
      if (b.data.positions.length) await tx.insert(paperPositions).values(b.data.positions.map((p) => ({ ...p, dayRef: p.dayRef ?? null, dayRealised: p.dayRealised ?? 0, userId })));
      if (b.data.day !== undefined || b.data.carried !== undefined) {
        const acct = { day: b.data.day ?? null, carried: b.data.carried ?? 0, updatedAt: new Date() };
        await tx.insert(paperAccounts).values({ userId, ...acct }).onConflictDoUpdate({ target: paperAccounts.userId, set: acct });
      }
    });
    return { ok: true, orders: b.data.orders.length, positions: b.data.positions.length };
  });
  app.delete("/api/me/paper", { preHandler: requireUser() }, async (req) => {
    const userId = me(req).id;
    await db.delete(paperOrders).where(eq(paperOrders.userId, userId));
    await db.delete(paperPositions).where(eq(paperPositions.userId, userId));
    await db.delete(paperAccounts).where(eq(paperAccounts.userId, userId));
    await audit(userId, "paper_reset");
    return { ok: true };
  });

  // ---------- broker connections (generic; Kite first) ----------
  app.get("/api/brokers", async () => Object.values(BROKERS));

  const view = (c: typeof brokerConnections.$inferSelect) => {
    const pub = c.publicConfig as Record<string, unknown>;
    return {
      id: c.id, broker: c.broker, label: c.label, status: c.status,
      apiKey: typeof pub.apiKey === "string" ? mask(pub.apiKey) : null,
      staticIps: Array.isArray(pub.staticIps) ? pub.staticIps : [],
      hasSecret: !!c.secretCiphertext, sessionExpiresAt: c.sessionExpiresAt, updatedAt: c.updatedAt,
    };
  };
  app.get("/api/me/brokers", { preHandler: requireUser() }, async (req) => {
    const rows = await db.select().from(brokerConnections).where(eq(brokerConnections.userId, me(req).id));
    return rows.map(view);
  });
  /** Adds or updates a broker login. Secret fields are encrypted; the response never contains them. */
  app.put("/api/me/brokers/:broker", { preHandler: requireUser() }, async (req, reply) => {
    const info = BROKERS[(req.params as { broker: string }).broker];
    if (!info) return reply.code(404).send({ error: "unknown_broker" });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const label = typeof body.label === "string" && /^[\w -]{1,40}$/.test(body.label) ? body.label : "default";
    const userId = me(req).id;
    const [existing] = await db.select().from(brokerConnections).where(and(eq(brokerConnections.userId, userId), eq(brokerConnections.broker, info.id), eq(brokerConnections.label, label)));
    const id = existing?.id ?? randomUUID();
    const pub: Record<string, unknown> = { ...((existing?.publicConfig as Record<string, unknown>) ?? {}) };
    const secrets: Record<string, string> = existing?.secretCiphertext ? JSON.parse(open(ring, existing.secretCiphertext, context(userId, id))) : {};
    for (const f of info.fields) {
      const v = body[f.key];
      if (v === undefined || v === "") { if (f.required && !(f.secret ? secrets[f.key] : pub[f.key])) return reply.code(400).send({ error: "missing", message: `${f.label} is required.` }); continue; }
      if (typeof v !== "string" || v.length > 300) return reply.code(400).send({ error: "invalid", message: `${f.label} looks wrong.` });
      if (f.key === "staticIps") {
        const ips = v.split(",").map((s) => s.trim()).filter(Boolean);
        if (ips.some((ip) => !/^\d{1,3}(\.\d{1,3}){3}$/.test(ip))) return reply.code(400).send({ error: "invalid", message: "Static IPs must be IPv4 addresses like 203.0.113.10." });
        pub.staticIps = ips;
      } else if (f.secret) secrets[f.key] = v.trim();
      else pub[f.key] = v.trim();
    }
    const row = {
      id, userId, broker: info.id, label, publicConfig: pub,
      secretCiphertext: Object.keys(secrets).length ? seal(ring, JSON.stringify(secrets), context(userId, id)) : null,
      keyVersion: ring.current, status: existing?.status ?? "credentials_saved", updatedAt: new Date(),
    };
    if (existing) await db.update(brokerConnections).set(row).where(eq(brokerConnections.id, id));
    else await db.insert(brokerConnections).values(row);
    await audit(userId, "broker_saved", { broker: info.id, label });
    const [saved] = await db.select().from(brokerConnections).where(eq(brokerConnections.id, id));
    return view(saved!);
  });
  /** Only the signed-in owner's app gets the decrypted credentials, to log in to the broker from their own Mac. */
  app.get("/api/me/brokers/:id/credentials", { preHandler: requireUser() }, async (req, reply) => {
    const userId = me(req).id;
    const [c] = await db.select().from(brokerConnections).where(and(eq(brokerConnections.id, (req.params as { id: string }).id), eq(brokerConnections.userId, userId)));
    if (!c) return reply.code(404).send({ error: "not_found" });
    const secrets = c.secretCiphertext ? JSON.parse(open(ring, c.secretCiphertext, context(userId, c.id))) : {};
    await db.update(brokerConnections).set({ lastUsedAt: new Date() }).where(eq(brokerConnections.id, c.id));
    await audit(userId, "broker_credentials_read", { broker: c.broker, label: c.label, ip: req.ip });
    reply.header("cache-control", "no-store");
    return { id: c.id, broker: c.broker, label: c.label, ...(c.publicConfig as Record<string, unknown>), ...secrets };
  });
  /** The app reports the broker session state (connected until 6 AM, or login needed). The token itself stays on the Mac. */
  app.post("/api/me/brokers/:id/status", { preHandler: requireUser() }, async (req, reply) => {
    const b = z.object({ status: z.enum(["connected", "login_needed", "credentials_saved"]), sessionExpiresAt: z.string().datetime().nullable().optional() }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: "invalid" });
    const res = await db.update(brokerConnections).set({ status: b.data.status, sessionExpiresAt: b.data.sessionExpiresAt ? new Date(b.data.sessionExpiresAt) : null, updatedAt: new Date() })
      .where(and(eq(brokerConnections.id, (req.params as { id: string }).id), eq(brokerConnections.userId, me(req).id))).returning();
    return res.length ? view(res[0]!) : reply.code(404).send({ error: "not_found" });
  });
  app.delete("/api/me/brokers/:id", { preHandler: requireUser() }, async (req, reply) => {
    const res = await db.delete(brokerConnections).where(and(eq(brokerConnections.id, (req.params as { id: string }).id), eq(brokerConnections.userId, me(req).id))).returning({ id: brokerConnections.id, broker: brokerConnections.broker });
    if (!res.length) return reply.code(404).send({ error: "not_found" });
    await audit(me(req).id, "broker_deleted", { broker: res[0]!.broker });
    return { ok: true };
  });

  // ---------- audit log: the app reports orders, fills and settings changes ----------
  app.post("/api/me/audit", { preHandler: requireUser() }, async (req, reply) => {
    const b = z.object({ events: z.array(z.object({ event: z.string().max(60), data: z.unknown().optional(), at: z.string().datetime().optional() })).min(1).max(100) }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: "invalid" });
    const userId = me(req).id;
    await db.insert(auditEvents).values(b.data.events.map((e) => ({ id: randomUUID(), userId, event: e.event, data: e.data ?? null, at: e.at ? new Date(e.at) : new Date() })));
    return { ok: true, saved: b.data.events.length };
  });
  app.get("/api/me/audit", { preHandler: requireUser() }, async (req) => {
    const limit = Math.min(500, Math.max(1, Number((req.query as { limit?: string }).limit ?? 100)));
    const rows = await db.select().from(auditEvents).where(eq(auditEvents.userId, me(req).id)).orderBy(desc(auditEvents.at)).limit(limit);
    return rows.map(({ userId: _u, ...r }) => r);
  });

  return { app, auth, db, mailer, config: cfg };
}

const escapeHtml = (v: string) => v.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** A small page in Buddy's colours. `title` and `body` are text (escaped); `html` is trusted markup added after. */
function page(title: string, body: string, opts: { head?: string; html?: string } = {}): string {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>${escapeHtml(title)} · Buddy</title>${opts.head ?? ""}` +
    `<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#060708;color:#e9e1cc;font:16px/1.55 -apple-system,"Segoe UI",Helvetica,Arial,sans-serif}` +
    `main{max-width:26rem;padding:2rem}.mark{display:flex;align-items:center;gap:.6rem;font-weight:700;letter-spacing:.02em;margin-bottom:2.5rem}` +
    `.mark i{width:.7rem;height:.7rem;border-radius:2px;background:#ffb000;box-shadow:0 0 14px rgba(255,176,0,.5)}h1{font-size:1.5rem;line-height:1.25;margin:0 0 .75rem;font-weight:600}` +
    `p{margin:0;color:#8a8578}a{color:#ffb000}</style></head>` +
    `<body><main><div class="mark"><i></i>Buddy</div><h1>${escapeHtml(title)}</h1><p>${escapeHtml(body)}</p>${opts.html ?? ""}</main></body></html>`;
}
