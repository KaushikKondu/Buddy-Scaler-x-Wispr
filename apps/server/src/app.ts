import Fastify, { type FastifyInstance } from "fastify";
import websocket from "@fastify/websocket";
import fastifyStatic from "@fastify/static";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { WebSocket } from "ws";
import { BUDDY_VERSION, type ClientMessage, type HealthStatus, type Margins, type Order, type Position, type RiskSettings, type ServerMessage, type TradingPrefs } from "@buddy/shared";
import { InstrumentResolver } from "@buddy/nlu";
import { OrderRateLimiter, PaperBroker, rateLimited, type Broker } from "@buddy/broker";
import { loadConfig, type Config } from "./config.js";
import { SecretStore } from "./secrets.js";
import { DemoMarket } from "./market/demo.js";
import type { MarketData } from "./market/types.js";
import { createKite, IpGuard, KiteBroker, KiteMarket, nextKiteExpiry } from "@buddy/brokers";
import { WhisperClient } from "./speech/whisper.js";
import { CloudWhisper } from "./speech/cloud.js";
import { ClaudeFallback } from "./nlu/claude.js";
import { Conversation } from "./conversation.js";
import { registerLocalAuth, type LocalAuth } from "./local-auth.js";
import { AccountError, AccountLink, type TokenStore } from "./account.js";

import { DEMO_RISK } from "@buddy/risk";
export { DEMO_RISK };

export interface AppOptions {
  config?: Config; tickMs?: number; whisperHealth?: boolean; clock?: () => Date;
  /** Desktop app only: require the per-launch secret on /api and /ws (see local-auth.ts). Web mode leaves it unset. */
  localAuth?: LocalAuth;
  /** Where the account session token lives (the desktop app passes the macOS Keychain). Default: encrypted file. */
  tokenStore?: TokenStore;
  /** Called with a URL to open in the system browser (Google sign-in). The desktop app passes shell.openExternal. */
  openExternal?: (url: string) => void;
}

export async function buildApp(opts: AppOptions = {}): Promise<{ app: FastifyInstance; conversation: Conversation; market: () => MarketData; broker: () => Broker; account: AccountLink; completeGoogle: (ott: string) => Promise<void> }> {
  const cfg = opts.config ?? loadConfig();
  mkdirSync(cfg.BUDDY_DATA_DIR, { recursive: true });
  const secrets = new SecretStore(cfg.BUDDY_DATA_DIR);
  const settingsFile = join(cfg.BUDDY_DATA_DIR, "settings.json");
  const auditFile = join(cfg.BUDDY_DATA_DIR, "audit.log");
  const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? "info", redact: ["req.headers.authorization", "req.headers.cookie", "*.apiKey", "*.api_secret", "*.access_token"] } });
  // First thing, before any route: in the desktop app nothing answers without the window's secret.
  if (opts.localAuth) registerLocalAuth(app, opts.localAuth);

  // ---- state ----
  // Accounts: with ACCOUNTS_URL set, the signed-in user's settings, paper book and broker logins come from the
  // accounts backend. Without it Buddy is a single local user and keeps them in the data folder, as before.
  const account = new AccountLink(cfg.ACCOUNTS_URL, opts.tokenStore ?? { get: () => secrets.get("ACCOUNT_TOKEN"), set: (t) => secrets.set("ACCOUNT_TOKEN", t) });
  const localSettings = () => { try { return existsSync(settingsFile) ? JSON.parse(readFileSync(settingsFile, "utf8")) : { risk: null }; } catch { return { risk: null }; } };
  let settings: { risk: RiskSettings | null; prefs?: TradingPrefs } = account.enabled ? { risk: null } : localSettings();
  let killSwitch = false;
  const saveSettings = () => {
    if (account.signedIn) void account.putSettings({ risk: settings.risk, prefs: settings.prefs ?? {}, killSwitch }).catch((e) => app.log.warn({ err: (e as Error).message }, "Couldn't save settings to the account"));
    else if (!account.enabled) writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
  };
  let mode: "PAPER" | "LIVE" = "PAPER";
  /** The signed-in user's broker login (from the accounts backend), held in memory only. */
  let brokerCreds: { id: string; apiKey?: string; apiSecret?: string; staticIps: string[] } | null = null;
  const kiteKey = () => (account.enabled ? brokerCreds?.apiKey : cfg.KITE_API_KEY ?? secrets.get("KITE_API_KEY"));
  const kiteSecret = () => (account.enabled ? brokerCreds?.apiSecret : cfg.KITE_API_SECRET ?? secrets.get("KITE_API_SECRET"));
  /** Today's Kite token is stored per user on this device only. */
  const kiteTokenKey = () => (account.current ? `KITE_ACCESS_TOKEN:${account.current.id}` : "KITE_ACCESS_TOKEN");
  const kiteExpiryKey = () => (account.current ? `KITE_TOKEN_EXPIRES:${account.current.id}` : "KITE_TOKEN_EXPIRES");
  const anthropicKey = () => cfg.ANTHROPIC_API_KEY ?? secrets.get("ANTHROPIC_API_KEY");
  const openaiKey = () => cfg.OPENAI_API_KEY ?? secrets.get("OPENAI_API_KEY");
  let claude = new ClaudeFallback(anthropicKey(), cfg.CLAUDE_MODEL);
  const ipGuard = new IpGuard(cfg.staticIps);

  const demo = new DemoMarket(opts.clock, 42, opts.tickMs ?? 1000);
  let market: MarketData = demo;
  let resolver = new InstrumentResolver(market.instruments());
  let kiteBroker: KiteBroker | undefined;
  let kiteState: HealthStatus["kite"] = kiteKey() ? "login required" : "not configured";
  const paper = new PaperBroker((s) => market.ltp(s), (s) => resolver.get(s));
  // One limiter per Kite API key, kept across re-logins: at most 8 place/modify/cancel calls in any second.
  const kiteOrderLimiter = new OrderRateLimiter(8, 1000);

  const broker = (): Broker => (mode === "LIVE" && kiteBroker ? kiteBroker : paper);

  async function connectKite(accessToken: string) {
    const key = kiteKey();
    if (!key) return;
    const kc = createKite(key, accessToken);
    const km = new KiteMarket(kc, key, accessToken);
    await km.load();
    market.stop?.();
    market = km;
    resolver = new InstrumentResolver(km.instruments());
    kiteBroker = rateLimited(new KiteBroker(kc, (s) => resolver.get(s)), kiteOrderLimiter);
    km.onTick((s, p) => paper.onTick(s, p));
    km.orderUpdate = () => { gen++; void refresh().catch(() => undefined); };
    kiteState = "connected";
  }

  /** Back to demo prices and paper trading, e.g. after logging out or switching account. */
  function disconnectKite() {
    if (market !== demo) { market.stop?.(); market = demo; resolver = new InstrumentResolver(demo.instruments()); }
    kiteBroker = undefined;
    mode = "PAPER";
    kiteState = kiteKey() ? "login required" : "not configured";
  }
  /** Reuse today's Kite session if one is stored and not expired. */
  async function resumeKite() {
    const storedToken = secrets.get(kiteTokenKey());
    const storedExpiry = Number(secrets.get(kiteExpiryKey()) ?? 0);
    if (kiteKey() && storedToken && storedExpiry > Date.now()) {
      try { await connectKite(storedToken); } catch (e) { app.log.warn({ err: (e as Error).message }, "Kite session invalid, using demo data"); kiteState = "login required"; }
    }
  }
  await resumeKite();

  // ---- websocket fan-out ----
  const clients = new Set<WebSocket>();
  const send = (m: ServerMessage) => { const s = JSON.stringify(m); for (const c of clients) if (c.readyState === 1) c.send(s); };
  const audit = (event: string, data: unknown) => {
    try { appendFileSync(auditFile, JSON.stringify({ t: new Date().toISOString(), user: account.current?.id, event, data }) + "\n"); } catch { /* best effort */ }
    if (["order", "risk", "claude_fallback", "kill_switch", "mode", "settings"].includes(event)) account.audit(event, data);
  };

  const whisper = new WhisperClient(cfg.WHISPER_URL, () => resolver.vocabulary());
  const cloudStt = new CloudWhisper(openaiKey, { baseUrl: cfg.OPENAI_BASE_URL, model: cfg.OPENAI_STT_MODEL, language: process.env.WHISPER_LANGUAGE }, () => resolver.vocabulary());
  let whisperOk = opts.whisperHealth ?? false;
  async function health(): Promise<HealthStatus> {
    return {
      server: "ok", whisper: whisperOk ? "ok" : "unavailable", openai: cloudStt.ready ? "ready" : "key not set", kite: kiteState, claude: claude.ready ? "ready" : "key not set",
      market: market.source, mode, liveAllowed: cfg.ALLOW_LIVE, ipGuard: (await ipGuard.check()).status, version: BUDDY_VERSION,
    };
  }

  // ---- portfolio snapshot ----
  // Positions, orders and margins kept in memory. Pre-trade checks read this instead of calling the broker, so
  // an order costs one Kite API call. It is reloaded after every order Buddy sends, on every Kite websocket
  // order update, and in the background.
  let snap: { positions: Position[]; orders: Order[]; margins: Margins; at: number; gen: number } | null = null;
  let gen = 0; // bumped when something changes the portfolio; a snapshot from an older generation is stale
  let onOrders: (orders: Order[]) => void = () => undefined;
  async function refresh() {
    const b = broker();
    const startGen = gen;
    const [positions, orders, margins] = await Promise.all([b.positions(), b.orders(), b.margins()]);
    snap = { positions, orders, margins, at: Date.now(), gen: startGen };
    onOrders(orders);
    const realised = positions.reduce((a, p) => a + p.realised, 0);
    const unrealised = positions.reduce((a, p) => a + p.unrealised, 0);
    market.watch([...positions.map((p) => p.tradingsymbol), ...orders.filter((o) => ["OPEN", "TRIGGER_PENDING", "PARTIAL"].includes(o.status)).map((o) => o.tradingsymbol)]);
    send({ type: "positions", positions });
    send({ type: "orders", orders: orders.slice(0, 100) });
    send({ type: "pnl", realised, unrealised, total: realised + unrealised, margins });
    send({ type: "risk", settings: settings.risk ?? DEMO_RISK, dailyLossUsed: Math.max(0, -(realised + unrealised)) });
  }
  const snapshot = async (maxAgeMs = 5000) => {
    if (!snap || snap.gen !== gen || Date.now() - snap.at > maxAgeMs) {
      try { await refresh(); }
      catch (e) { if (!snap || Date.now() - snap.at > 60_000) throw e; } // a brief broker hiccup: use the last good snapshot
    }
    return snap!;
  };
  const afterOrder = () => { gen++; return refresh(); };
  // The paper book is saved to the account shortly after each change (not while it is being loaded).
  let importingPaper = false;
  let paperTimer: ReturnType<typeof setTimeout> | undefined;
  paper.onChange(() => {
    gen++; void refresh().catch(() => undefined);
    if (importingPaper || !account.current?.emailVerified) return;
    clearTimeout(paperTimer);
    paperTimer = setTimeout(() => { void account.putPaper(paper.exportBook()).catch((e) => app.log.warn({ err: (e as Error).message }, "Couldn't save paper trades")); }, 800);
  });
  demo.onTick((s, p) => { if (market === demo) paper.onTick(s, p); });

  const conversation = new Conversation({
    resolver: () => resolver, market: () => market, broker, mode: () => mode, risk: () => settings.risk,
    killSwitch: { get: () => killSwitch, set: (on) => { killSwitch = on; saveSettings(); audit("kill_switch", { on }); void health().then((h) => send({ type: "health", health: h })); } },
    claude: { get ready() { return claude.ready; }, parse: (t, c) => claude.parse(t, c) },
    send, refresh: afterOrder, snapshot, audit,
    prefs: { get: () => settings.prefs ?? {}, set: (p) => { settings.prefs = p; saveSettings(); } },
    setRisk: async (r) => { settings.risk = r; saveSettings(); await refresh(); },
    liveGate: async () => {
      if (mode !== "LIVE") return null;
      if (!cfg.ALLOW_LIVE) return "ALLOW_LIVE is not enabled.";
      if (account.enabled && !account.current?.emailVerified) return "Verify your email before trading live.";
      if (kiteState !== "connected" || !kiteBroker) return "Kite is not connected. Please log in to Zerodha.";
      const ip = await ipGuard.check(); // cached for a minute and refreshed in the background, so it adds no latency
      if (ip.status !== "match") return ip.status === "not configured" ? "No static IP is registered in settings." : `Your public IP${ip.ip ? ` ${ip.ip}` : ""} doesn't match your registered static IP.`;
      return null;
    },
  });

  onOrders = (orders) => conversation.observeOrders(orders);

  // ---- account: load and clear the signed-in user's data ----
  async function loadBrokerCreds() {
    brokerCreds = null;
    if (!account.current?.emailVerified) return;
    const conns = await account.brokers().catch(() => []);
    const kite = conns.find((c) => c.broker === "kite");
    if (!kite) return;
    const c = await account.brokerCredentials(kite.id).catch(() => null);
    if (!c) return;
    brokerCreds = { id: kite.id, apiKey: c.apiKey as string | undefined, apiSecret: c.apiSecret as string | undefined, staticIps: Array.isArray(c.staticIps) ? (c.staticIps as string[]) : [] };
  }
  function applyStaticIps() { ipGuard.setRegistered(brokerCreds?.staticIps.length ? brokerCreds.staticIps : cfg.staticIps); }
  async function loadUser() {
    const s = await account.getSettings();
    settings = { risk: s.risk, prefs: s.prefs ?? {} };
    killSwitch = !!s.killSwitch;
    importingPaper = true;
    try { paper.importBook(await account.getPaper()); } finally { importingPaper = false; }
    await loadBrokerCreds();
    applyStaticIps();
    disconnectKite();
    await resumeKite();
  }
  function clearUser() {
    settings = { risk: null };
    killSwitch = false;
    importingPaper = true;
    try { paper.reset(); } finally { importingPaper = false; }
    brokerCreds = null;
    applyStaticIps();
    disconnectKite();
    conversation.cancelButton();
  }
  async function accountChanged() {
    if (account.signedIn) await loadUser().catch((e) => app.log.warn({ err: (e as Error).message }, "Couldn't load the account's data"));
    else clearUser();
    gen++;
    send({ type: "account", account: account.state() });
    send({ type: "health", health: await health() });
    await refresh().catch(() => undefined);
  }
  if (account.enabled) { await account.resume(); if (account.signedIn) await accountChanged(); }
  const auditTimer = setInterval(() => { void account.flushAudit(); }, 3000);
  /** Trading needs a signed-in user when accounts are on. */
  const needsLogin = () => account.enabled && !account.signedIn;

  // Prices go to the screen from the in-memory tick cache (no broker call). The portfolio itself reloads every
  // 2 s for paper trading (in memory) but only every 15 s against Kite: there, websocket order updates and
  // Buddy's own orders trigger the reloads, like the desktop app, which keeps API calls free for orders.
  const tickMs = opts.tickMs && opts.tickMs > 0 ? Math.max(opts.tickMs, 1000) : 2000;
  let lastRefresh = 0;
  const tickTimer = setInterval(() => {
    const ticks: Record<string, number> = {};
    for (const p of snap?.positions ?? []) { const v = market.ltp(p.tradingsymbol); if (v !== undefined) ticks[p.tradingsymbol] = v; }
    if (Object.keys(ticks).length) send({ type: "ticks", ticks });
    const every = broker().name === "KITE" ? 15_000 : tickMs;
    if (Date.now() - lastRefresh >= every - 50) { lastRefresh = Date.now(); void refresh().catch(() => undefined); }
  }, tickMs);
  // Keep the static-IP check warm while live, so placing an order never waits for it.
  const ipTimer = setInterval(() => { if (mode === "LIVE") void ipGuard.check(true); }, 30_000);
  const healthTimer = setInterval(async () => { whisperOk = await whisper.healthy(); send({ type: "health", health: await health() }); }, 10000);
  if (opts.whisperHealth === undefined) void whisper.healthy().then((ok) => { whisperOk = ok; });
  app.addHook("onClose", async () => { clearInterval(tickTimer); clearInterval(healthTimer); clearInterval(ipTimer); clearInterval(auditTimer); clearTimeout(paperTimer); await account.flushAudit(); market.stop(); demo.stop(); });

  // ---- routes ----
  // Only Buddy's own window may drive it: browsers let any website call localhost and open websockets to it,
  // so requests that change something, and the websocket, are refused from other origins.
  // In the desktop app the window's origin is the engine's own (localAuth); the desktop lock checks it as well.
  const allowedOrigins = new Set([new URL(cfg.PUBLIC_URL).origin, `http://localhost:${cfg.PORT}`, `http://127.0.0.1:${cfg.PORT}`,
    ...(opts.localAuth ? [opts.localAuth.origin] : []),
    ...(cfg.ALLOWED_ORIGINS ?? "").split(",").map((o) => o.trim()).filter(Boolean)]);
  app.addHook("onRequest", async (req, reply) => {
    const origin = req.headers.origin;
    const changes = req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS";
    const upgrade = (req.headers.upgrade ?? "").toLowerCase() === "websocket";
    if ((changes || upgrade) && origin && !allowedOrigins.has(origin)) return reply.code(403).send({ error: "This request didn't come from Buddy." });
  });
  await app.register(websocket);

  app.get("/api/health", async () => health());

  app.get("/api/state", async () => {
    const b = broker();
    const [positions, orders, margins] = await Promise.all([b.positions(), b.orders(), b.margins()]);
    return { health: await health(), positions, orders, margins, risk: settings.risk, demoRisk: DEMO_RISK, killSwitch, prefs: settings.prefs ?? {}, account: account.state() };
  });

  // ---- account routes (the desktop app's login screens call these; the server talks to the accounts backend) ----
  const accountRoute = (fn: (body: Record<string, string>) => Promise<unknown>, changesUser = true) => async (req: { body?: unknown }, reply: { code: (n: number) => { send: (b: unknown) => unknown } }) => {
    try {
      const out = await fn((req.body ?? {}) as Record<string, string>);
      if (changesUser) await accountChanged();
      return out ?? account.state();
    } catch (e) {
      const err = e as AccountError;
      return reply.code(err.status && err.status < 600 ? err.status : 500).send({ error: err.message, code: err.code });
    }
  };
  app.get("/api/account", async () => ({ ...account.state(), google: await account.googleAvailable() }));
  app.post("/api/account/signup", accountRoute((b) => account.signUp(b.username ?? "", b.email ?? "", b.password ?? "")));
  app.post("/api/account/login", accountRoute((b) => account.logIn(b.login ?? "", b.password ?? "")));
  app.post("/api/account/logout", accountRoute(() => account.logOut()));
  app.post("/api/account/refresh", accountRoute(async () => { await account.refreshUser(); }));
  app.post("/api/account/resend", accountRoute(async () => { await account.resendVerification(); return { ok: true }; }, false));
  app.post("/api/account/forgot", accountRoute(async (b) => { await account.forgotPassword(b.email ?? ""); return { ok: true }; }, false));
  app.post("/api/account/username", accountRoute((b) => account.setUsername(b.username ?? "")));
  app.post("/api/account/google", async () => {
    const url = account.googleUrl();
    if (url && opts.openExternal) opts.openExternal(url);
    return { url, opened: !!(url && opts.openExternal) };
  });
  const completeGoogle = async (ott: string) => { await account.completeGoogle(ott); await accountChanged(); };
  app.post("/api/account/ott", accountRoute((b) => account.completeGoogle(b.ott ?? "")));
  app.post("/api/account/delete", accountRoute(async (b) => { if (b.confirm !== "DELETE") throw new AccountError(400, "Type DELETE to confirm."); await account.deleteAccount(); }));
  app.post("/api/account/paper/reset", accountRoute(async () => {
    await account.resetPaper();
    importingPaper = true;
    try { paper.reset(); } finally { importingPaper = false; }
    return { ok: true };
  }, false));
  app.get("/api/account/brokers", async (_req, reply) => {
    if (!account.signedIn) return reply.code(401).send({ error: "Please log in." });
    try { return { catalog: await account.brokerCatalog(), connections: await account.brokers() }; }
    catch (e) { return reply.code((e as AccountError).status ?? 500).send({ error: (e as Error).message }); }
  });
  app.post<{ Params: { broker: string }; Body: Record<string, string> }>("/api/account/brokers/:broker", async (req, reply) => {
    try {
      const view = await account.saveBroker(req.params.broker, req.body ?? {});
      await loadBrokerCreds(); applyStaticIps();
      if (kiteState === "not configured" && kiteKey()) kiteState = "login required";
      send({ type: "health", health: await health() });
      return view;
    } catch (e) { return reply.code((e as AccountError).status ?? 500).send({ error: (e as Error).message }); }
  });
  app.post<{ Params: { id: string } }>("/api/account/brokers/:id/delete", async (req, reply) => {
    try {
      await account.deleteBroker(req.params.id);
      secrets.set(kiteTokenKey(), undefined);
      await loadBrokerCreds(); applyStaticIps(); disconnectKite();
      send({ type: "health", health: await health() });
      return { ok: true };
    } catch (e) { return reply.code((e as AccountError).status ?? 500).send({ error: (e as Error).message }); }
  });

  app.post<{ Body: { text?: string } }>("/api/command", async (req, reply) => {
    if (needsLogin()) return reply.code(401).send({ error: "Please log in to Buddy first." });
    const text = String(req.body?.text ?? "").slice(0, 500);
    const replies: string[] = [];
    const capture = (m: ServerMessage) => { if (m.type === "reply") replies.push(m.text); };
    clients.size; // replies also go to connected browsers
    const orig = send;
    const tee = (m: ServerMessage) => { capture(m); orig(m); };
    (conversation as unknown as { d: { send: typeof send } }).d.send = tee;
    try { send({ type: "transcript", text, source: "text" }); send({ type: "trace", stage: "speech", status: "skip", detail: "typed" }); await conversation.handle(text); } finally { (conversation as unknown as { d: { send: typeof send } }).d.send = orig; }
    return { replies };
  });

  app.post<{ Body: RiskSettings }>("/api/risk", async (req, reply) => {
    const r = req.body;
    const nums = [r?.maxOrderValue, r?.maxQuantity, r?.maxLots, r?.maxLossPerTrade, r?.dailyLossLimit, r?.maxOpenPositions, r?.maxMarginUtilisation];
    if (!r || nums.some((n) => typeof n !== "number" || !Number.isFinite(n) || n < 0) || r.maxMarginUtilisation > 1) return reply.code(400).send({ error: "Every limit must be a non-negative number; margin utilisation between 0 and 1." });
    audit("settings", { risk: true });
    settings.risk = { maxOrderValue: r.maxOrderValue, maxQuantity: r.maxQuantity, maxLots: r.maxLots, maxLossPerTrade: r.maxLossPerTrade, dailyLossLimit: r.dailyLossLimit, maxOpenPositions: r.maxOpenPositions, maxMarginUtilisation: r.maxMarginUtilisation, restrictedSymbols: (r.restrictedSymbols ?? []).map((s) => s.toUpperCase()), allowShorting: !!r.allowShorting };
    saveSettings();
    await refresh();
    return { ok: true };
  });

  app.post<{ Body: { on?: boolean } }>("/api/killswitch", async (req) => { killSwitch = !!req.body?.on; saveSettings(); audit("kill_switch", { on: killSwitch }); send({ type: "health", health: await health() }); return { killSwitch }; });

  app.post<{ Body: { mode?: string; confirm?: string } }>("/api/mode", async (req, reply) => {
    if (req.body?.mode === "PAPER") { mode = "PAPER"; gen++; await refresh(); send({ type: "health", health: await health() }); return { mode }; }
    if (req.body?.mode !== "LIVE") return reply.code(400).send({ error: "mode must be PAPER or LIVE" });
    if (req.body.confirm !== "GO LIVE") return reply.code(400).send({ error: "Type GO LIVE to confirm." });
    if (!cfg.ALLOW_LIVE) return reply.code(403).send({ error: "Live trading is disabled. Set ALLOW_LIVE=true in .env to allow it." });
    if (kiteState !== "connected") return reply.code(403).send({ error: "Log in to Zerodha first." });
    if (!settings.risk) return reply.code(403).send({ error: "Set your risk limits first." });
    if (account.enabled && !account.current?.emailVerified) return reply.code(403).send({ error: "Verify your email before trading live." });
    const ip = await ipGuard.check(true);
    if (ip.status !== "match") return reply.code(403).send({ error: `Static IP check failed (${ip.status}).` });
    mode = "LIVE";
    audit("mode", { mode });
    gen++;
    await refresh();
    send({ type: "health", health: await health() });
    return { mode };
  });

  app.post<{ Body: { kiteApiKey?: string; kiteApiSecret?: string; anthropicApiKey?: string; openaiApiKey?: string } }>("/api/keys", async (req) => {
    const b = req.body ?? {};
    if (b.openaiApiKey !== undefined) secrets.set("OPENAI_API_KEY", b.openaiApiKey.trim());
    if (account.enabled && (b.kiteApiKey || b.kiteApiSecret)) {
      // Signed in: broker logins belong to the account (encrypted there), not to this device.
      if (!account.signedIn) return { error: "Please log in first." };
      await account.saveBroker("kite", { ...(b.kiteApiKey ? { apiKey: b.kiteApiKey.trim() } : {}), ...(b.kiteApiSecret ? { apiSecret: b.kiteApiSecret.trim() } : {}) });
      await loadBrokerCreds(); applyStaticIps();
    } else {
      if (b.kiteApiKey !== undefined) secrets.set("KITE_API_KEY", b.kiteApiKey.trim());
      if (b.kiteApiSecret !== undefined) secrets.set("KITE_API_SECRET", b.kiteApiSecret.trim());
    }
    if (b.anthropicApiKey !== undefined) { secrets.set("ANTHROPIC_API_KEY", b.anthropicApiKey.trim()); claude = new ClaudeFallback(anthropicKey(), cfg.CLAUDE_MODEL); }
    if (kiteKey() && kiteState === "not configured") kiteState = "login required";
    const h = await health();
    send({ type: "health", health: h });
    return h; // never echoes the keys back
  });

  app.get("/api/kite/login", async (_req, reply) => {
    const key = kiteKey();
    if (!key) return reply.code(400).send({ error: "Kite API key not set." });
    return reply.redirect(`https://kite.zerodha.com/connect/login?v=3&api_key=${encodeURIComponent(key)}`);
  });

  app.get<{ Querystring: { request_token?: string; status?: string } }>("/api/kite/callback", async (req, reply) => {
    const key = kiteKey(); const secret = kiteSecret(); const token = req.query.request_token;
    if (!key || !secret || !token) return reply.code(400).type("text/html").send("<p>Missing Kite key, secret or request token.</p><a href='/'>Back to Buddy</a>");
    try {
      const session = await createKite(key).generateSession(token, secret);
      const expires = nextKiteExpiry();
      secrets.set(kiteTokenKey(), session.access_token);
      secrets.set(kiteExpiryKey(), String(expires));
      await connectKite(session.access_token);
      if (brokerCreds) void account.brokerStatus(brokerCreds.id, "connected", expires).catch(() => undefined);
      send({ type: "health", health: await health() });
      return reply.redirect("/?kite=connected");
    } catch (e) {
      app.log.warn({ err: (e as Error).message }, "Kite login failed");
      return reply.code(400).type("text/html").send("<p>Kite login failed. Check your API secret and try again.</p><a href='/'>Back to Buddy</a>");
    }
  });

  app.get("/ws", { websocket: true }, (socket) => {
    clients.add(socket);
    void health().then((h) => socket.send(JSON.stringify({ type: "health", health: h } satisfies ServerMessage)));
    socket.send(JSON.stringify({ type: "account", account: account.state() } satisfies ServerMessage));
    void refresh();
    socket.on("close", () => clients.delete(socket));
    socket.on("message", async (raw: Buffer) => {
      let msg: ClientMessage;
      try { msg = JSON.parse(raw.toString()) as ClientMessage; } catch { return; }
      try {
        switch (msg.type) {
          case "text":
            if (needsLogin()) { send({ type: "reply", text: "Please log in to Buddy first.", speak: false }); break; }
            send({ type: "transcript", text: msg.text.slice(0, 500), source: msg.source ?? "text" });
            send({ type: "trace", stage: "speech", status: "skip", detail: msg.source === "voice" ? "browser speech" : "typed" });
            await conversation.handle(msg.text.slice(0, 500), { bargeIn: msg.bargeIn, voice: msg.source === "voice" });
            break;
          case "audio": {
            if (needsLogin()) { send({ type: "reply", text: "Please log in to Buddy first.", speak: false }); break; }
            send({ type: "state", state: "processing" });
            const wav = Buffer.from(msg.wavBase64, "base64");
            if (wav.length > 2_000_000) break;
            const t0 = Date.now();
            // Cloud first (fast), local whisper container as the fallback, like the desktop app.
            const cloudTr = await cloudStt.transcribe(wav);
            const tr = cloudTr ?? (await whisper.transcribe(wav));
            const sttMs = Date.now() - t0;
            const stt = cloudTr ? "cloud" as const : "local" as const;
            audit("stt", { engine: stt, ms: sttMs, bytes: wav.length });
            if (!tr.ok) {
              send({ type: "trace", stage: "speech", status: tr.reason === "unavailable" ? "error" : "skip", detail: tr.reason ?? "rejected" });
              if (tr.reason === "unavailable") send({ type: "reply", text: "Speech recognition is unavailable. Please use text input.", speak: false });
              else if (tr.reason !== "no_speech" && tr.reason !== "empty" && tr.reason !== "hallucination") send({ type: "reply", text: "I couldn't hear that clearly. Could you repeat?", speak: true });
              send({ type: "state", state: "listening" });
              break;
            }
            send({ type: "transcript", text: tr.text, source: "voice" });
            await conversation.handle(tr.text, { uncertainNumbers: tr.uncertainNumbers, bargeIn: msg.bargeIn, voice: true, sttMs, stt });
            break;
          }
          case "confirm": await conversation.confirmButton(); break;
          case "cancel": conversation.cancelButton(); break;
          case "mic": if (!msg.on) { conversation.micOff(); send({ type: "state", state: "idle" }); } else send({ type: "state", state: "listening" }); break;
        }
      } catch (e) {
        app.log.error(e);
        send({ type: "reply", text: "Something went wrong. Nothing was placed.", speak: true });
        send({ type: "state", state: "error" });
      }
    });
  });

  // ---- web UI ----
  const here = dirname(fileURLToPath(import.meta.url));
  const webDist = cfg.WEB_DIST ?? [resolve(here, "../../web/dist"), resolve(here, "../web/dist"), resolve(process.cwd(), "apps/web/dist")].find((p) => existsSync(join(p, "index.html")));
  if (webDist) {
    await app.register(fastifyStatic, { root: webDist, prefix: "/" });
    app.setNotFoundHandler((req, reply) => (req.url.startsWith("/api") ? reply.code(404).send({ error: "not found" }) : reply.sendFile("index.html")));
  } else {
    app.get("/", async (_r, reply) => reply.type("text/html").send("<h1>Buddy</h1><p>Web UI not built. Run <code>pnpm build</code>.</p>"));
  }

  return { app, conversation, market: () => market, broker, account, completeGoogle };
}
