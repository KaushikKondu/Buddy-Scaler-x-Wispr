import Fastify, { type FastifyInstance } from "fastify";
import websocket from "@fastify/websocket";
import fastifyStatic from "@fastify/static";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { WebSocket } from "ws";
import { BUDDY_VERSION, todayPnl, type ClientMessage, type HealthStatus, type Instrument, type PillPosition, type TalkKeyName, type Margins, type Order, type Position, type RiskSettings, type ServerMessage, type TradingPrefs } from "@buddy/shared";
import { InstrumentResolver } from "@buddy/nlu";
import { BrokerError, indianMarketOpen, OrderRateLimiter, PaperBroker, rateLimited, type Broker } from "@buddy/broker";
import { loadConfig, type Config } from "./config.js";
import { TalkKeyController } from "./talk-key.js";
import { loadTalkSettings, PILL_POSITIONS, saveTalkSettings, TALK_KEYS } from "./talk-settings.js";
import { SecretStore } from "./secrets.js";
import { DemoMarket } from "./market/demo.js";
import type { MarketData } from "./market/types.js";
import { createKite, IpGuard, KiteBroker, KiteMarket, nextKiteExpiry } from "@buddy/brokers";
import { KiteLoginGuard, kiteCallbackProblem, kiteLoginUrl } from "./kite-login.js";
import { WhisperClient } from "./speech/whisper.js";
import { CloudWhisper } from "./speech/cloud.js";
import { ClaudeFallback } from "./nlu/claude.js";
import { Conversation } from "./conversation.js";
import { registerLocalAuth, type LocalAuth } from "./local-auth.js";
import { AccountError, AccountLink, type AccountData, type BrokerConnectionView, type TokenStore } from "./account.js";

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
  /** Kite client factory; tests pass a fake so no request reaches Zerodha. */
  createKite?: typeof createKite;
  /** Kite market-data factory (instrument master + live ticker); tests pass a fake. */
  createKiteMarket?: (kc: ReturnType<typeof createKite>, apiKey: string, accessToken: string) => KiteMarket;
  /** Desktop app: show or hide the floating pill (signed in and turned on in Settings), and which side it sits on. */
  onPill?: (show: boolean, position: PillPosition) => void;
  /** Desktop app: the pill's size changed; its window should match (px). */
  onPillSize?: (width: number, height: number) => void;
}

/** What the desktop main process feeds in from the key helper. */
export interface TalkInput {
  keyEvent(key: TalkKeyName, down: boolean): void;
  chord(): void;
  helperGone(): void;
  permission(p: "granted" | "denied" | "unavailable"): void;
}

export async function buildApp(opts: AppOptions = {}): Promise<{ app: FastifyInstance; conversation: Conversation; market: () => MarketData; broker: () => Broker; account: AccountLink; completeGoogle: (ott: string) => Promise<void>; talk: TalkInput }> {
  const cfg = opts.config ?? loadConfig();
  mkdirSync(cfg.BUDDY_DATA_DIR, { recursive: true });
  const secrets = new SecretStore(cfg.BUDDY_DATA_DIR);
  const settingsFile = join(cfg.BUDDY_DATA_DIR, "settings.json");
  const auditFile = join(cfg.BUDDY_DATA_DIR, "audit.log");
  const app = Fastify({ logger: {
    level: process.env.LOG_LEVEL ?? "info",
    redact: ["req.headers.authorization", "req.headers.cookie", "*.apiKey", "*.api_secret", "*.access_token"],
    // Log paths only, never query strings: the Kite callback carries request_token and state in the URL.
    serializers: { req: (req) => ({ method: req.method, url: req.url.split("?")[0], host: req.headers.host, remoteAddress: req.ip }) },
  } });
  const kiteFor = opts.createKite ?? createKite;
  const kiteLogin = new KiteLoginGuard();
  // First thing, before any route: in the desktop app nothing answers without the window's secret.
  if (opts.localAuth) registerLocalAuth(app, opts.localAuth);

  // ---- state ----
  const SYNCING = "Buddy is still confirming your login with the account server. Live trading unlocks as soon as it answers; paper trading works now.";
  // Accounts: with ACCOUNTS_URL set, the signed-in user's settings, paper book and broker logins come from the
  // accounts backend. Without it Buddy is a single local user and keeps them in the data folder, as before.
  const account = new AccountLink(cfg.ACCOUNTS_URL, opts.tokenStore ?? { get: () => secrets.get("ACCOUNT_TOKEN"), set: (t) => secrets.set("ACCOUNT_TOKEN", t) }, fetch,
    // This device's copy of the user's data (encrypted, no broker secrets): a saved login opens Buddy at once.
    { get: () => secrets.get("ACCOUNT_CACHE"), set: (v) => secrets.set("ACCOUNT_CACHE", v) });
  const localSettings = () => { try { return existsSync(settingsFile) ? JSON.parse(readFileSync(settingsFile, "utf8")) : { risk: null }; } catch { return { risk: null }; } };
  let settings: { risk: RiskSettings | null; prefs?: TradingPrefs } = account.enabled ? { risk: null } : localSettings();
  let killSwitch = false;
  // While the account service hasn't confirmed a saved login yet (`syncing`), changes are kept on this device and
  // sent once it has: these flags say which local copies are newer than the service's.
  let settingsChangedWhileSyncing = false;
  let paperChangedWhileSyncing = false;
  const saveSettings = () => {
    if (account.signedIn) {
      if (!account.confirmed) settingsChangedWhileSyncing = true;
      else void account.putSettings({ risk: settings.risk, prefs: settings.prefs ?? {}, killSwitch }).catch((e) => app.log.warn({ err: (e as Error).message }, "Couldn't save settings to the account"));
      cacheAccount();
    } else if (!account.enabled) writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
  };
  let mode: "PAPER" | "LIVE" = "PAPER";
  /** The signed-in user's broker login (from the accounts backend), held in memory only. */
  let brokerCreds: { id: string; apiKey?: string; apiSecret?: string; staticIps: string[] } | null = null;
  let brokerList: BrokerConnectionView[] = [];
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
  /** Real Kite prices while a Zerodha session is open; `market` is whichever of the two is in use. */
  let kiteMarket: MarketData | null = null;
  /**
   * Paper trading uses real Kite prices only while NSE is open. When it's closed (nights, weekends) paper switches
   * to the simulated demo market, so practice works any time. Live always uses Kite (orders then wait for the open).
   * Returns true when the market in use changed.
   */
  function pickMarket(): boolean {
    const nseOpen = indianMarketOpen({ exchange: "NSE" } as Instrument, opts.clock?.() ?? new Date());
    const want = kiteMarket && (mode === "LIVE" || nseOpen) ? kiteMarket : demo;
    if (want === market) return false;
    market = want;
    resolver = new InstrumentResolver(want.instruments());
    return true; // callers bump `gen` (declared further down; this also runs at start-up, before it exists)
  }
  let kiteBroker: Broker | undefined;
  let kiteState: HealthStatus["kite"] = kiteKey() ? "login required" : "not configured";
  const paper = new PaperBroker((s) => market.ltp(s), (s) => resolver.get(s));
  // One limiter per Kite API key, kept across re-logins: at most 8 place/modify/cancel calls in any second.
  const kiteOrderLimiter = new OrderRateLimiter(8, 1000);

  const broker = (): Broker => (mode === "LIVE" && kiteBroker ? kiteBroker : paper);

  // ---- Kite session health (2-E): never show "connected" with a dead token ----
  /** The Zerodha account behind today's session, from Kite's own profile (shown on screen, read back with live orders). */
  let kiteAccount: { userId: string; userName: string } | null = null;
  let kiteConn: ReturnType<typeof createKite> | null = null;
  let kiteExpiryTimer: ReturnType<typeof setTimeout> | undefined;
  // Set once the WebSocket fan-out exists; a session can end before that (e.g. a dead token at start-up).
  let notify: (m: ServerMessage) => void = () => {};

  /** A Kite error that means the session is gone (expired, revoked, logged in elsewhere). */
  const isSessionGone = (e: unknown) => e instanceof BrokerError ? e.code === "TOKEN" : (e as { error_type?: string })?.error_type === "TokenException";

  /** Live broker whose session errors end the session at once, instead of failing order after order. */
  function watchSession(b: Broker): Broker {
    return new Proxy(b, {
      get(t, prop, r) {
        const v = Reflect.get(t, prop, r);
        if (typeof v !== "function") return v;
        return (...args: unknown[]) => {
          const out = (v as (...a: unknown[]) => unknown).apply(t, args);
          if (out instanceof Promise) return out.catch((e) => { if (isSessionGone(e)) void endKiteSession("Zerodha ended the session"); throw e; });
          return out;
        };
      },
    });
  }

  /** Back to paper and demo prices, forget today's token, and tell the trader why. */
  async function endKiteSession(reason: string, opts: { revoke?: boolean } = {}) {
    const token = secrets.get(kiteTokenKey());
    if (opts.revoke && token && kiteConn) {
      // Logging out revokes the token at Zerodha, so a copy of it stops working too. Best effort, 5 s cap.
      await Promise.race([kiteConn.invalidateAccessToken(token).catch(() => false), new Promise((r) => setTimeout(r, 5000))]);
    }
    const wasConnected = kiteState === "connected";
    clearTimeout(kiteExpiryTimer);
    secrets.set(kiteTokenKey(), undefined);
    secrets.set(kiteExpiryKey(), undefined);
    kiteConn = null; kiteAccount = null;
    disconnectKite();
    audit("kite_session_ended", { reason });
    if (brokerCreds) void account.brokerStatus(brokerCreds.id, "login_needed").catch(() => undefined);
    if (wasConnected) {
      gen++;
      notify({ type: "reply", text: `Your Zerodha session has ended (${reason}). Buddy is back on paper trading; log in to Zerodha again to trade live.`, speak: false });
      notify({ type: "health", health: await health() });
    }
  }

  async function connectKite(accessToken: string, expiresAt: number) {
    const key = kiteKey();
    if (!key) return;
    const kc = kiteFor(key, accessToken);
    // Ask Zerodha first: a revoked or expired token fails here, before anything shows as connected.
    const profile = await kc.getProfile();
    const km = opts.createKiteMarket ? opts.createKiteMarket(kc, key, accessToken) : new KiteMarket(kc, key, accessToken);
    await km.load();
    kiteMarket?.stop();
    kiteMarket = km;
    kiteBroker = watchSession(rateLimited(new KiteBroker(kc, (s) => resolver.get(s)), kiteOrderLimiter));
    km.onTick((s, p) => { if (market === km) paper.onTick(s, p); });
    km.orderUpdate = () => { gen++; void refresh().catch(() => undefined); };
    kiteConn = kc;
    kiteAccount = { userId: profile.user_id, userName: profile.user_name };
    kiteState = "connected";
    pickMarket();
    // Kite tokens die at 06:00 IST: end the session then rather than letting orders fail.
    clearTimeout(kiteExpiryTimer);
    kiteExpiryTimer = setTimeout(() => void endKiteSession("it expired at 6:00 AM"), Math.max(0, Math.min(expiresAt - Date.now(), 2 ** 31 - 1)));
    kiteExpiryTimer.unref?.();
  }

  /** Back to demo prices and paper trading, e.g. after logging out or switching account. */
  function disconnectKite() {
    kiteMarket?.stop(); kiteMarket = null;
    kiteBroker = undefined;
    kiteConn = null; kiteAccount = null; clearTimeout(kiteExpiryTimer);
    mode = "PAPER";
    pickMarket();
    kiteState = kiteKey() ? "login required" : "not configured";
  }
  /** Reuse today's Kite session if one is stored and not expired. */
  async function resumeKite() {
    const storedToken = secrets.get(kiteTokenKey());
    const storedExpiry = Number(secrets.get(kiteExpiryKey()) ?? 0);
    if (kiteKey() && storedToken && storedExpiry > Date.now()) {
      try { await connectKite(storedToken, storedExpiry); }
      catch (e) {
        app.log.warn({ err: (e as Error).message }, "Kite session invalid, using demo data");
        // A token Zerodha no longer accepts is useless: forget it so the UI asks for a fresh login.
        if (isSessionGone(e)) { secrets.set(kiteTokenKey(), undefined); secrets.set(kiteExpiryKey(), undefined); }
        kiteState = "login required";
      }
    } else if (storedToken) { secrets.set(kiteTokenKey(), undefined); secrets.set(kiteExpiryKey(), undefined); }
  }
  await resumeKite();

  // ---- websocket fan-out ----
  const clients = new Set<WebSocket>();
  const send = (m: ServerMessage) => { const s = JSON.stringify(m); for (const c of clients) if (c.readyState === 1) c.send(s); };
  notify = send;
  const audit = (event: string, data: unknown) => {
    try { appendFileSync(auditFile, JSON.stringify({ t: new Date().toISOString(), user: account.current?.id, event, data }) + "\n"); } catch { /* best effort */ }
    if (["order", "risk", "claude_fallback", "kill_switch", "mode", "settings"].includes(event)) account.audit(event, data);
  };

  // Every voice command's audio, kept on this device next to the audit log (its "stt" line names the file), so a
  // wrong order can be traced to what was said versus what was heard. Kept 30 days.
  const voiceDir = join(cfg.BUDDY_DATA_DIR, "voice");
  const VOICE_KEEP_DAYS = 30;
  const istDate = (d: Date) => new Date(d.getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
  function saveVoice(wav: Buffer): string | undefined {
    try {
      const now = new Date();
      const day = istDate(now);
      mkdirSync(join(voiceDir, day), { recursive: true });
      const file = `${day}/${now.toISOString().slice(11, 23).replace(/[:.]/g, "-")}.wav`;
      writeFileSync(join(voiceDir, file), wav, { mode: 0o600 });
      return file;
    } catch { return undefined; } // best effort: never holds up a command
  }
  function pruneVoice() {
    try {
      const oldest = istDate(new Date(Date.now() - VOICE_KEEP_DAYS * 86_400_000));
      for (const day of readdirSync(voiceDir)) if (/^\d{4}-\d{2}-\d{2}$/.test(day) && day < oldest) rmSync(join(voiceDir, day), { recursive: true, force: true });
    } catch { /* no recordings yet */ }
  }
  pruneVoice();
  const voicePruneTimer = setInterval(pruneVoice, 6 * 3600 * 1000);
  voicePruneTimer.unref?.();

  const whisper = new WhisperClient(cfg.WHISPER_URL, () => resolver.vocabulary());
  const cloudStt = new CloudWhisper(openaiKey, { baseUrl: cfg.OPENAI_BASE_URL, model: cfg.OPENAI_STT_MODEL, language: process.env.WHISPER_LANGUAGE }, () => resolver.vocabulary());
  let whisperOk = opts.whisperHealth ?? false;
  async function health(): Promise<HealthStatus> {
    return {
      server: "ok", whisper: whisperOk ? "ok" : "unavailable", openai: cloudStt.ready ? "ready" : "key not set", kite: kiteState, kiteAccount: kiteAccount ?? undefined, claude: claude.ready ? "ready" : "key not set",
      market: market.source, mode, liveAllowed: cfg.ALLOW_LIVE, ipGuard: (await ipGuard.check()).status, version: BUDDY_VERSION,
      keysPermission,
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
    const today = todayPnl(positions);
    send({ type: "pnl", realised, unrealised, total: today, margins });
    send({ type: "risk", settings: settings.risk ?? DEMO_RISK, dailyLossUsed: Math.max(0, -today) });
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
    if (importingPaper || !account.signedIn) return;
    if (!account.confirmed) paperChangedWhileSyncing = true;
    clearTimeout(paperTimer);
    paperTimer = setTimeout(() => {
      cacheAccount();
      if (account.confirmed) void account.putPaper(paper.exportBook()).catch((e) => app.log.warn({ err: (e as Error).message }, "Couldn't save paper trades"));
    }, 800);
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
      if (!cfg.ALLOW_LIVE) return "Live trading isn't available in this version of Buddy.";
      if (account.enabled && !account.confirmed) return SYNCING;
      if (kiteState !== "connected" || !kiteBroker) return "Kite is not connected. Please log in to Zerodha.";
      // Static IP is optional: checked only when you've added one (Zerodha itself rejects orders from other IPs).
      const ip = await ipGuard.check(); // cached for a minute and refreshed in the background, so it adds no latency
      if (ip.status === "mismatch" || ip.status === "unknown") return ip.status === "unknown" ? "Couldn't check your public IP against your static IP. Check your internet connection." : `Your public IP${ip.ip ? ` ${ip.ip}` : ""} doesn't match your static IP.`;
      return null;
    },
  });

  onOrders = (orders) => conversation.observeOrders(orders);

  // ---- account: load and clear the signed-in user's data ----
  const credsFrom = (k: AccountData["kite"]) => (k ? { id: k.id, apiKey: k.apiKey, apiSecret: k.apiSecret, staticIps: Array.isArray(k.staticIps) ? k.staticIps : [] } : null);
  async function loadBrokerCreds() {
    brokerCreds = null;
    if (!account.signedIn) return;
    const conns = await account.brokers().catch(() => []);
    brokerList = conns;
    const kite = conns.find((c) => c.broker === "kite");
    if (!kite) { cacheAccount(); return; }
    const c = await account.brokerCredentials(kite.id).catch(() => null);
    if (!c) return;
    brokerCreds = credsFrom({ ...(c as object), id: kite.id } as AccountData["kite"]);
    cacheAccount();
  }
  function applyStaticIps() { ipGuard.setRegistered(brokerCreds?.staticIps.length ? brokerCreds.staticIps : cfg.staticIps); }
  /** Keeps this device's copy of the signed-in user's data current (broker secrets are left out by the link). */
  function cacheAccount() {
    if (!account.signedIn) return;
    account.saveCache({ settings: { risk: settings.risk, prefs: settings.prefs ?? {}, killSwitch }, paper: paper.exportBook(), brokers: brokerList, kite: brokerCreds });
  }
  /**
   * Puts the user's data in place: from a login (fresh from the service) or from this device's copy at start-up.
   * Today's Kite session is checked with Zerodha in the background, so logging in never waits on it.
   */
  function loadUser(data: AccountData) {
    settings = { risk: data.settings.risk, prefs: data.settings.prefs ?? {} };
    killSwitch = !!data.settings.killSwitch;
    importingPaper = true;
    try { paper.importBook(data.paper); } finally { importingPaper = false; }
    brokerList = data.brokers ?? [];
    brokerCreds = credsFrom(data.kite);
    settingsChangedWhileSyncing = false; paperChangedWhileSyncing = false;
    applyStaticIps();
    disconnectKite();
    void resumeKite().then(async () => send({ type: "health", health: await health() })).catch(() => undefined);
  }
  function clearUser() {
    settings = { risk: null };
    killSwitch = false;
    importingPaper = true;
    try { paper.reset(); } finally { importingPaper = false; }
    brokerCreds = null;
    brokerList = [];
    settingsChangedWhileSyncing = false; paperChangedWhileSyncing = false;
    applyStaticIps();
    disconnectKite();
    conversation.cancelButton();
  }
  async function accountChanged() {
    if (account.signedIn) {
      const data = account.takeData();
      if (data) { try { loadUser(data); } catch (e) { app.log.warn({ err: (e as Error).message }, "Couldn't load the account's data"); } }
    } else clearUser();
    gen++;
    send({ type: "account", account: account.state() });
    send({ type: "health", health: await health() });
    await refresh().catch(() => undefined);
  }
  account.onEnded = () => { clearTimeout(resumeTimer); void accountChanged(); };

  /**
   * The service has confirmed a login that started from this device's copy. Whatever changed here meanwhile is
   * sent up; the rest comes from the service (it may have changed on another device). The Kite login (with its
   * secret, which the copy never holds) comes from the service.
   */
  function confirmed() {
    const fresh = account.takeData();
    if (!fresh) return;
    if (settingsChangedWhileSyncing) void account.putSettings({ risk: settings.risk, prefs: settings.prefs ?? {}, killSwitch }).catch(() => undefined);
    else { settings = { risk: fresh.settings.risk, prefs: fresh.settings.prefs ?? {} }; killSwitch = !!fresh.settings.killSwitch; }
    if (paperChangedWhileSyncing) void account.putPaper(paper.exportBook()).catch(() => undefined);
    else { importingPaper = true; try { paper.importBook(fresh.paper); } finally { importingPaper = false; } }
    settingsChangedWhileSyncing = false; paperChangedWhileSyncing = false;
    const sameKite = brokerCreds?.id === fresh.kite?.id && brokerCreds?.apiKey === fresh.kite?.apiKey;
    brokerList = fresh.brokers ?? [];
    brokerCreds = credsFrom(fresh.kite);
    applyStaticIps();
    cacheAccount();
    if (!sameKite) { disconnectKite(); void resumeKite().catch(() => undefined); }
    if (kiteState === "not configured" && kiteKey()) kiteState = "login required";
  }

  // Start-up with a saved login: Buddy opens at once from this device's copy (paper only, `syncing`) while the
  // account service (asleep for up to ~30 s on the free plan) confirms the login in the background. Without a
  // copy it waits up to 4 s, then shows the login screen marked "reconnecting" and keeps trying.
  let resumeTimer: NodeJS.Timeout | undefined;
  let closed = false;
  const resumeLoop = async (attempt = 0): Promise<void> => {
    if (closed) return;
    const fromCopy = account.signedIn && !account.confirmed;
    if (account.signedIn && !fromCopy) return; // the user already logged in by hand
    await account.resume();
    if (closed) return;
    if (account.signedIn && account.confirmed) {
      if (fromCopy) { confirmed(); gen++; send({ type: "account", account: account.state() }); send({ type: "health", health: await health() }); await refresh().catch(() => undefined); }
      else await accountChanged();
      return;
    }
    if (!account.signedIn && fromCopy) return; // the session ended: onEnded has already gone back to the login screen
    // Unreachable: keep trying, every 5 s for ~3 min, then every 30 s while running from the copy.
    if (account.reconnecting && (attempt < 36 || fromCopy)) { resumeTimer = setTimeout(() => void resumeLoop(attempt + 1), attempt < 36 ? 5000 : 30_000); resumeTimer.unref?.(); return; }
    if (account.reconnecting) { account.reconnecting = false; } // give up: the user can log in by hand
    send({ type: "account", account: account.state() });
  };
  if (account.enabled) {
    const copy = account.restoreCached();
    if (copy) {
      loadUser(copy);
      void resumeLoop();
    } else {
      account.wake(); // nothing saved: wake the service now, so it's up by the time the trader has typed
      const first = resumeLoop();
      await Promise.race([first, new Promise((r) => setTimeout(r, 4000).unref())]);
    }
  }
  const auditTimer = setInterval(() => { void account.flushAudit(); }, 3000);
  /** Trading needs a signed-in user when accounts are on. */
  const needsLogin = () => account.enabled && !account.signedIn;

  // ---- push-to-talk (desktop): the key helper's events come in through `talk`, `ptt` goes out to every window ----
  let keysPermission: HealthStatus["keysPermission"] = "unavailable";
  const talkSettings = () => loadTalkSettings(cfg.BUDDY_DATA_DIR, account.current?.id);
  const talkEnabled = () => !needsLogin() && talkSettings().pill;
  const ptt = new TalkKeyController({ key: () => talkSettings().key, send: (m) => send(m), enabled: talkEnabled });
  let pillShown: boolean | undefined;
  let pillPlace: PillPosition | undefined;
  /** Shows or hides the pill as sign-in and the setting change; a hold in progress ends if push-to-talk turns off. */
  const syncPill = () => {
    const want = talkEnabled();
    const place = talkSettings().position;
    if (want !== pillShown || place !== pillPlace) { pillShown = want; pillPlace = place; opts.onPill?.(want, place); }
    if (!want && ptt.active()) ptt.helperGone();
  };
  const talkTimer = setInterval(() => { ptt.tick(); syncPill(); }, 1000);
  talkTimer.unref?.();
  const talk: TalkInput = {
    keyEvent: (key, down) => ptt.keyEvent(key, down),
    chord: () => ptt.chord(),
    helperGone: () => ptt.helperGone(),
    permission: (p) => { keysPermission = p; if (p !== "granted") ptt.helperGone(); },
  };

  // Prices go to the screen from the in-memory tick cache (no broker call). The portfolio itself reloads every
  // 2 s for paper trading (in memory) but only every 15 s against Kite: there, websocket order updates and
  // Buddy's own orders trigger the reloads, like the desktop app, which keeps API calls free for orders.
  const tickMs = opts.tickMs && opts.tickMs > 0 ? Math.max(opts.tickMs, 1000) : 2000;
  let lastRefresh = 0;
  const tickTimer = setInterval(() => {
    // At the open or close, paper trading moves between real Kite prices and the demo market.
    if (pickMarket()) { gen++; void refresh().catch(() => undefined); void health().then((h) => send({ type: "health", health: h })); }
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
  app.addHook("onClose", async () => { clearTimeout(kiteExpiryTimer); clearInterval(tickTimer); clearInterval(healthTimer); clearInterval(ipTimer); clearInterval(auditTimer); clearTimeout(paperTimer); clearTimeout(resumeTimer); clearInterval(voicePruneTimer); clearInterval(talkTimer); closed = true; await account.flushAudit(); kiteMarket?.stop(); demo.stop(); });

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
  // Signed out (accounts on): only the login screen's calls work. Nothing else (risk, mode, kill switch, keys,
  // Kite login) can be changed or started until someone is logged in with a verified email.
  const OPEN_WHEN_SIGNED_OUT = new Set(["/api/health", "/api/state", "/ws"]);
  app.addHook("onRequest", async (req, reply) => {
    if (!needsLogin()) return;
    const path = req.url.split("?")[0] ?? "";
    if (!path.startsWith("/api/") || path.startsWith("/api/account") || OPEN_WHEN_SIGNED_OUT.has(path)) return;
    return reply.code(401).send({ error: "Please log in to Buddy first." });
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
      return reply.code(err.status && err.status < 600 ? err.status : 500).send({ error: err.message, code: err.code, ...(err.email ? { email: err.email } : {}) });
    }
  };
  app.get("/api/account", async () => ({ ...account.state(), google: await account.googleAvailable() }));
  // Sign-up only creates the account and sends the email: the user stays on the login screen until verified.
  app.post("/api/account/signup", accountRoute((b) => account.signUp(b.username ?? "", b.email ?? "", b.password ?? ""), false));
  app.post("/api/account/login", accountRoute((b) => account.logIn(b.login ?? "", b.password ?? "")));
  app.post("/api/account/logout", accountRoute(async () => account.logOut()));
  app.post("/api/account/refresh", accountRoute(async () => { await account.refreshUser(); }));
  app.post("/api/account/verify", accountRoute((b) => account.verifyEmail(b.email ?? "", b.code ?? "")));
  app.post("/api/account/resend", accountRoute(async (b) => { await account.resendVerification(b.email ?? ""); return { ok: true }; }, false));
  app.post("/api/account/forgot", accountRoute(async (b) => { await account.forgotPassword(b.email ?? ""); return { ok: true }; }, false));
  app.post("/api/account/reset", accountRoute(async (b) => { await account.resetPassword(b.email ?? "", b.code ?? "", b.password ?? ""); return { ok: true }; }, false));
  app.post("/api/account/password", accountRoute(async (b) => {
    if ((b.next ?? "").length < 10) throw new AccountError(400, "Your new password needs at least 10 characters.");
    await account.changePassword(b.current ?? "", b.next ?? "");
    return { ok: true };
  }, false));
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
      await endKiteSession("the Zerodha connection was removed", { revoke: true });
      await account.deleteBroker(req.params.id);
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
    if (req.body?.mode === "PAPER") { if (mode !== "PAPER") audit("mode", { mode: "PAPER" }); mode = "PAPER"; pickMarket(); gen++; await refresh(); send({ type: "health", health: await health() }); return { mode }; }
    if (req.body?.mode !== "LIVE") return reply.code(400).send({ error: "mode must be PAPER or LIVE" });
    if (req.body.confirm !== "GO LIVE") return reply.code(400).send({ error: "Type GO LIVE to confirm." });
    if (!cfg.ALLOW_LIVE) return reply.code(403).send({ error: "Live trading isn't available in this version of Buddy. Use the Buddy desktop app to trade live." });
    if (account.enabled && !account.confirmed) return reply.code(403).send({ error: SYNCING });
    if (kiteState !== "connected") return reply.code(403).send({ error: "Connect Zerodha first (Settings → Connections)." });
    if (!settings.risk) return reply.code(403).send({ error: "Set your risk limits first (Settings → Risk limits)." });
    const ip = await ipGuard.check(true);
    if (ip.status === "mismatch") return reply.code(403).send({ error: `Your public IP${ip.ip ? ` ${ip.ip}` : ""} doesn't match your static IP. Fix it in Settings → Connections, or remove it.` });
    if (ip.status === "unknown") return reply.code(403).send({ error: "Couldn't check your public IP against your static IP. Check your internet connection and try again." });
    mode = "LIVE";
    pickMarket();
    audit("mode", { mode });
    gen++;
    await refresh();
    send({ type: "health", health: await health() });
    return { mode };
  });

  // Broker keys only. Buddy's own AI service keys (ANTHROPIC_API_KEY, OPENAI_API_KEY) come from the server's
  // environment / .env and can't be set or changed from the UI.
  app.post<{ Body: { kiteApiKey?: string; kiteApiSecret?: string } }>("/api/keys", async (req) => {
    const b = req.body ?? {};
    if (account.enabled && (b.kiteApiKey || b.kiteApiSecret)) {
      // Signed in: broker logins belong to the account (encrypted there), not to this device.
      if (!account.signedIn) return { error: "Please log in first." };
      await account.saveBroker("kite", { ...(b.kiteApiKey ? { apiKey: b.kiteApiKey.trim() } : {}), ...(b.kiteApiSecret ? { apiSecret: b.kiteApiSecret.trim() } : {}) });
      await loadBrokerCreds(); applyStaticIps();
    } else {
      if (b.kiteApiKey !== undefined) secrets.set("KITE_API_KEY", b.kiteApiKey.trim());
      if (b.kiteApiSecret !== undefined) secrets.set("KITE_API_SECRET", b.kiteApiSecret.trim());
    }
    if (kiteKey() && kiteState === "not configured") kiteState = "login required";
    const h = await health();
    send({ type: "health", health: h });
    return h; // never echoes the keys back
  });

  app.get("/api/kite/login", async (_req, reply) => {
    const key = kiteKey();
    if (account.enabled && !account.confirmed) return reply.code(409).type("text/html").send(`<!DOCTYPE html><meta charset="utf-8"><title>Buddy</title><body style="background:#060708;color:#e9e1cc;font:16px system-ui;padding:2rem">${SYNCING} Close this window and try again in a moment.</body>`);
    if (!key) return reply.code(400).send({ error: "Kite API key not set." });
    return reply.redirect(kiteLoginUrl(key, kiteLogin.start()));
  });

  /**
   * The Zerodha login runs in its own small window (a popup in the browser, a child window in the desktop app).
   * The callback answers with a page that closes that window by itself; opened in the main window instead,
   * it goes back to Buddy. The main window learns the result over the websocket (health update).
   */
  const kiteDone = (ok: boolean, text: string) =>
    `<!doctype html><meta charset="utf-8"><title>Zerodha</title><body style="font-family:system-ui,sans-serif;background:#0b0b0b;color:#eee;display:grid;place-items:center;height:100vh;margin:0">` +
    `<div style="text-align:center;max-width:22rem"><h2 style="color:${ok ? "#7ee2a8" : "#ff8a80"}">${ok ? "Zerodha connected" : "Zerodha login failed"}</h2><p>${text}</p>` +
    `<button onclick="window.opener ? window.close() : location.replace('/')" style="padding:10px 18px;border-radius:999px;border:0;background:#ffb000;font-weight:600;cursor:pointer">${ok ? "Close" : "Back to Buddy"}</button></div>` +
    `<script>${ok ? "setTimeout(function(){ if (window.opener) window.close(); else location.replace('/?kite=connected'); }, 1200);" : ""}</script></body>`;
  app.get<{ Querystring: { request_token?: string; status?: string; state?: string } }>("/api/kite/callback", async (req, reply) => {
    const key = kiteKey(); const secret = kiteSecret(); const token = req.query.request_token;
    // Refuse before anything is sent to Kite: the login must be one this Buddy started (one-time state) and Zerodha
    // must report success (a missing status is not success).
    if (req.query.status !== "success") return reply.code(400).type("text/html").send(kiteDone(false, "The Zerodha login was cancelled or didn't finish. Try again from Buddy."));
    if (!key || !secret || !token) return reply.code(400).type("text/html").send(kiteDone(false, "Buddy is missing your Kite API key or secret, or Zerodha didn't send a login token. Check Settings → Connections."));
    // Missing keys first (nothing is sent to Kite either way, and it's the more useful message), then the one-time state.
    const problem = kiteCallbackProblem(req.query, kiteLogin.consume(req.query.state));
    if (problem) { audit("kite_login_refused", { reason: problem }); return reply.code(400).type("text/html").send(kiteDone(false, problem)); }
    try {
      const session = await kiteFor(key).generateSession(token, secret);
      const expires = nextKiteExpiry();
      // Connect (which checks the token with Zerodha) before storing it: a rejected token is never saved.
      await connectKite(session.access_token, expires);
      secrets.set(kiteTokenKey(), session.access_token);
      secrets.set(kiteExpiryKey(), String(expires));
      audit("kite_login", { userId: kiteAccount?.userId });
      if (brokerCreds) void account.brokerStatus(brokerCreds.id, "connected", expires).catch(() => undefined);
      send({ type: "health", health: await health() });
      return reply.type("text/html").send(kiteDone(true, "You're logged in to Zerodha for today. This window closes by itself."));
    } catch (e) {
      app.log.warn({ err: (e as Error).message }, "Kite login failed");
      return reply.code(400).type("text/html").send(kiteDone(false, "Zerodha didn't accept the login. Check your Kite API secret in Settings → Connections and try again."));
    }
  });

  /** Log out of Zerodha: revoke today's token at Kite, then back to paper. The saved API key and secret stay. */
  app.post("/api/kite/logout", async () => {
    await endKiteSession("you logged out of Zerodha", { revoke: true });
    return { kite: kiteState };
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
            // Push-to-talk: the pill's recording counts only right after a normal release; while the talk key is
            // (or was just) held, the main window's own mic is ignored, so one command never becomes two orders.
            const fromPill = msg.source === "pill";
            if (fromPill ? !ptt.takePillAudio() : ptt.blocksOtherAudio()) { audit("audio_dropped_ptt", { source: msg.source ?? "main" }); break; }
            send({ type: "state", state: "processing" });
            const wav = Buffer.from(msg.wavBase64, "base64");
            if (wav.length > 2_000_000) break;
            const t0 = Date.now();
            // Cloud first (fast), local whisper container as the fallback, like the desktop app.
            const cloudTr = await cloudStt.transcribe(wav);
            const tr = cloudTr ?? (await whisper.transcribe(wav));
            const sttMs = Date.now() - t0;
            const stt = cloudTr ? "cloud" as const : "local" as const;
            audit("stt", { engine: stt, ms: sttMs, bytes: wav.length, audio: saveVoice(wav), heard: tr.ok ? tr.text : null, reason: tr.ok ? undefined : tr.reason, source: msg.source });
            if (!tr.ok) {
              send({ type: "trace", stage: "speech", status: tr.reason === "unavailable" ? "error" : "skip", detail: tr.reason ?? "rejected" });
              if (tr.reason === "unavailable") send({ type: "reply", text: "Speech recognition is unavailable. Please use text input.", speak: false });
              else if (tr.reason !== "no_speech" && tr.reason !== "empty" && tr.reason !== "hallucination") send({ type: "reply", text: "I couldn't hear that clearly. Could you repeat?", speak: true });
              send({ type: "state", state: "listening" });
              break;
            }
            send({ type: "transcript", text: tr.text, source: "voice" });
            await conversation.handle(tr.text, { uncertainNumbers: tr.uncertainNumbers, bargeIn: msg.bargeIn || (fromPill && ptt.bargeIn()), voice: true, sttMs, stt, ptt: fromPill });
            break;
          }
          case "confirm": await conversation.confirmButton(); break;
          case "cancel": conversation.cancelButton(); break;
          case "ptt": if (msg.cancel) ptt.cancelHold(); else ptt.click(!!msg.down); break;
          case "pillSize": {
            const clamp = (n: unknown, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.ceil(Number(n) || 0)));
            opts.onPillSize?.(clamp(msg.width, 24, 480), clamp(msg.height, 24, 240));
            break;
          }
          case "speaking": ptt.setSpeaking(!!msg.speaking); break;
          case "liveMic": ptt.setLiveMic(!!msg.on); break;
          case "mic": ptt.setLiveMic(!!msg.on); if (!msg.on) { conversation.micOff(); send({ type: "state", state: "idle" }); } else send({ type: "state", state: "listening" }); break;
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

  // Push-to-talk settings (per user on this Mac): pill on/off, where it sits, and the talk key.
  app.get("/api/talk", async () => ({ ...talkSettings(), permission: keysPermission }));
  app.post<{ Body: { pill?: unknown; key?: unknown; position?: unknown } }>("/api/talk", async (req, reply) => {
    const cur = talkSettings();
    const { pill, key, position } = req.body ?? {};
    if (pill !== undefined && typeof pill !== "boolean") return reply.code(400).send({ error: "pill must be true or false" });
    if (key !== undefined && !TALK_KEYS.includes(key as TalkKeyName)) return reply.code(400).send({ error: "Unknown talk key" });
    if (position !== undefined && !PILL_POSITIONS.includes(position as PillPosition)) return reply.code(400).send({ error: "position must be bottom, top, left or right" });
    const next = { pill: pill ?? cur.pill, key: (key as TalkKeyName | undefined) ?? cur.key, position: (position as PillPosition | undefined) ?? cur.position };
    saveTalkSettings(cfg.BUDDY_DATA_DIR, account.current?.id, next);
    syncPill();
    return { ...next, permission: keysPermission };
  });
  syncPill();

  return { app, conversation, market: () => market, broker, account, completeGoogle, talk };
}
