// The Buddy server's link to the accounts backend (apps/accounts). The desktop app has one signed-in user at a
// time; this keeps their session token, loads their settings, paper book and broker logins, and saves changes back.
//
// Speed: the hosted service sleeps when idle (about 26 s to wake on the free plan) and each request costs ~300 ms.
// So a login is one request that brings back the user's data with it, and a saved login opens Buddy at once from
// this device's copy (`syncing`) while the service confirms it in the background. Until it has, Buddy stays on paper.
import type { PaperBook } from "@buddy/broker";
import type { AccountState, AccountUser, RiskSettings, TradingPrefs } from "@buddy/shared";

/** Where the session token is kept: the macOS Keychain in the desktop app, an encrypted file otherwise. */
export interface TokenStore { get(): string | undefined; set(token: string | undefined): void }
/** This device's copy of the signed-in user's data (encrypted file). Never holds a broker secret. */
export interface CacheStore { get(): string | undefined; set(value: string | undefined): void }

export interface BrokerConnectionView { id: string; broker: string; label: string; status: string; apiKey: string | null; staticIps: string[]; hasSecret: boolean; sessionExpiresAt: string | null }
export interface UserSettings { risk: RiskSettings | null; prefs: TradingPrefs; killSwitch: boolean }
export interface KiteLogin { id: string; apiKey?: string; apiSecret?: string; staticIps?: string[] }
/** Everything Buddy loads for a user, in one answer from the accounts service. */
export interface AccountData { settings: UserSettings; paper: PaperBook; brokers: BrokerConnectionView[]; kite: KiteLogin | null }
interface SessionAnswer { token: string; user: AccountUser; data: AccountData }

export class AccountError extends Error {
  constructor(public status: number, message: string, public code?: string, public email?: string) { super(message); }
}

const SESSION_ENDED = "Your login has ended. Log in again to continue.";
/** The service answered but lacks this app's routes: it runs an older version and needs redeploying. */
const OUTDATED = "Buddy's account server is running an older version than this app, so it can't log you in yet. It needs to be updated.";
/** Longest wait for the account server: enough for the free plan to wake (~30 s, sometimes more), never forever. */
const TIMEOUT_MS = 60_000;

export class AccountLink {
  private user: AccountUser | null = null;
  private auditQueue: Array<{ event: string; data?: unknown; at: string }> = [];
  private flushing = false;
  /** The data that came with the last login or bootstrap; the app takes it with takeData(). */
  private fresh: AccountData | null = null;
  /** The service has confirmed this login since start-up (false while running from this device's copy). */
  confirmed = false;
  /** A saved login couldn't be checked because the service was unreachable; resume() is being retried. */
  reconnecting = false;
  /** Why the last session ended, shown once on the login screen. */
  ended: string | undefined;
  /** Called when the service says the session is over (e.g. password reset elsewhere). */
  onEnded: () => void = () => {};

  constructor(readonly baseUrl: string | undefined, private tokens: TokenStore, private fetchImpl: typeof fetch = fetch, private cache?: CacheStore) {}

  get enabled() { return !!this.baseUrl; }
  get signedIn() { return !!this.user; }
  get current() { return this.user; }
  state(): AccountState {
    if (!this.enabled) return { status: "disabled" };
    if (this.user) return this.confirmed ? { status: "signed_in", user: this.user } : { status: "signed_in", user: this.user, syncing: true };
    return { status: "signed_out", ...(this.reconnecting ? { reconnecting: true } : {}), ...(this.ended ? { ended: this.ended } : {}) };
  }

  private async call<T>(path: string, init: { method?: string; body?: unknown; auth?: boolean } = {}): Promise<T> {
    if (!this.baseUrl) throw new AccountError(400, "Accounts are not set up on this Buddy.");
    const headers: Record<string, string> = {};
    if (init.body !== undefined) headers["content-type"] = "application/json";
    const token = this.tokens.get();
    if (init.auth !== false && token) headers.authorization = `Bearer ${token}`;
    let res: Response;
    try {
      res = await this.fetchImpl(new URL(path, this.baseUrl), { method: init.method ?? (init.body === undefined ? "GET" : "POST"), headers, body: init.body === undefined ? undefined : JSON.stringify(init.body), signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (e) {
      if ((e as Error).name === "TimeoutError") throw new AccountError(504, "Buddy's account server didn't answer in time. Try again in a moment.");
      throw new AccountError(503, "Can't reach Buddy's account server. Check your internet connection.");
    }
    const text = await res.text();
    const data = text ? (() => { try { return JSON.parse(text); } catch { return { message: text }; } })() : {};
    if (res.status === 404) throw new AccountError(404, OUTDATED);
    if (!res.ok) {
      // Session ended, or (older accounts) a session whose email was never verified: back to the login screen.
      const ended = res.status === 401 || (res.status === 403 && (data as { error?: string }).error === "verify_email");
      if (ended && init.auth !== false && path.startsWith("/api/me") && this.user) { this.forget(SESSION_ENDED); this.onEnded(); }
      const d = data as { code?: string; error?: string; email?: string };
      throw new AccountError(res.status, friendly(data, res.status), d.code ?? d.error, typeof d.email === "string" ? d.email : undefined);
    }
    return data as T;
  }

  /** Signed out on this device: token, user and the local copy are dropped. */
  private forget(reason?: string) {
    this.user = null;
    this.fresh = null;
    this.confirmed = false;
    this.tokens.set(undefined);
    this.cache?.set(undefined);
    this.ended = reason;
  }

  private adopt(answer: { user: AccountUser; data: AccountData }) {
    this.user = answer.user;
    this.fresh = answer.data;
    this.confirmed = true;
    this.reconnecting = false;
    this.ended = undefined;
    this.saveCache(answer.data);
  }
  private session(r: SessionAnswer) {
    if (!r?.token) throw new AccountError(500, "The account server didn't start a session. Try again.");
    this.tokens.set(r.token);
    this.adopt(r);
  }

  /** The data from the latest login or bootstrap, once (null if already taken or none). */
  takeData(): AccountData | null { const d = this.fresh; this.fresh = null; return d; }

  // ---- this device's copy ----
  /** Keeps a copy of the user's data on this device so the next start opens at once. Broker secrets are left out. */
  saveCache(data: AccountData | null) {
    if (!this.cache || !this.user || !data) return;
    const kite = data.kite ? { id: data.kite.id, apiKey: data.kite.apiKey, staticIps: data.kite.staticIps } : null;
    try { this.cache.set(JSON.stringify({ user: this.user, data: { ...data, kite } })); } catch { /* best effort */ }
  }
  /**
   * Start-up with a saved login: signs in from this device's copy at once (`syncing`), so the trader isn't held up
   * while the service wakes. Returns the cached data, or null when there is no usable copy.
   */
  restoreCached(): AccountData | null {
    if (!this.enabled || !this.cache || !this.tokens.get()) return null;
    try {
      const c = JSON.parse(this.cache.get() ?? "null") as { user?: AccountUser; data?: AccountData } | null;
      if (!c?.user?.id || !c.data) return null;
      this.user = c.user;
      this.confirmed = false;
      return c.data;
    } catch { return null; }
  }

  /**
   * Confirms the saved session with the service. A 401 means it ended (signed out, with the reason). Unreachable
   * (offline, service asleep, 5xx) keeps the token and marks the account `reconnecting`, so the caller retries; any
   * other answer (an outdated server's 404) keeps the token but stops, with the reason.
   */
  async resume(): Promise<AccountState> {
    if (!this.enabled || !this.tokens.get()) { this.reconnecting = false; return this.state(); }
    try { await this.bootstrap(); } catch (e) {
      const status = (e as AccountError).status;
      if (status === 401 || status === 403) { if (this.tokens.get()) this.forget(this.user ? SESSION_ENDED : undefined); this.reconnecting = false; }
      // Only "can't reach it" (asleep, offline, 5xx) is worth retrying. Any other answer won't change by waiting:
      // stop, keep the token (it works again once the server is fixed) and say why.
      else if (status >= 500) this.reconnecting = true;
      else { this.reconnecting = false; this.ended = (e as Error).message; }
    }
    return this.state();
  }

  /** The signed-in user and all their data, in one request. */
  async bootstrap() {
    this.adopt(await this.call<{ user: AccountUser; data: AccountData }>("/api/me/bootstrap"));
    return this.user!;
  }
  refreshUser() { return this.bootstrap(); }

  /** Wakes the hosted service (it sleeps when idle) so it's ready by the time the trader has typed. */
  wake() {
    if (!this.baseUrl) return;
    void this.fetchImpl(new URL("/api/health", this.baseUrl)).then((r) => r.body?.cancel()).catch(() => undefined);
  }

  /** The error for a login whose email isn't verified yet: the app stays on the login screen and asks for the code. */
  static verifyFirst(email: string) {
    return new AccountError(403, `Confirm your email to continue. We sent a code to ${email}.`, "verify_email", email);
  }

  /** Creates the account and emails a 6-digit code. No session until the code is entered (verifyEmail). */
  async signUp(username: string, email: string, password: string): Promise<{ verify: string }> {
    const address = email.trim().toLowerCase();
    await this.call("/api/auth/sign-up/email", { body: { username: username.trim().toLowerCase(), email: address, password, name: username.trim() }, auth: false });
    return { verify: address };
  }

  /** Username or email and password: one request returns the session and the user's data. */
  async logIn(login: string, password: string) {
    this.session(await this.call<SessionAnswer>("/api/login", { body: { login, password }, auth: false }));
  }

  /** The code from the sign-up email: verifies the address and signs in, in one request. */
  async verifyEmail(email: string, code: string) {
    this.session(await this.call<SessionAnswer>("/api/verify-email", { body: { email: email.trim().toLowerCase(), code: code.trim() }, auth: false }));
  }

  /** Google sign-in finishes in the browser and comes back as buddy://auth?ott=…; this trades it for a session. */
  async completeGoogle(ott: string) {
    const r = await this.call<{ session?: { token?: string }; token?: string }>("/api/auth/one-time-token/verify", { body: { token: ott }, auth: false });
    const token = r.session?.token ?? r.token;
    if (!token) throw new AccountError(500, "The account server didn't start a session. Try again.");
    this.tokens.set(token);
    await this.bootstrap();
  }

  private google: Promise<boolean> | null = null;
  /** Whether the backend has Google sign-in set up (asked once; a failed check is retried next time). */
  googleAvailable(): Promise<boolean> {
    if (!this.baseUrl) return Promise.resolve(false);
    this.google ??= this.fetchImpl(new URL("/api/health", this.baseUrl))
      .then(async (r) => r.ok && (await r.json() as { google?: string }).google === "ready")
      .catch(() => { this.google = null; return false; });
    return this.google;
  }
  googleUrl() { return this.baseUrl ? new URL("/desktop/google", this.baseUrl).toString() : null; }

  /**
   * Logs out on this Mac at once (token, user and local copy gone), then ends the session on the server in the
   * background. Waiting for the server first made logout hang while the free plan woke up.
   */
  logOut() {
    const token = this.tokens.get();
    this.forget();
    if (!token || !this.baseUrl) return;
    void this.fetchImpl(new URL("/api/auth/sign-out", this.baseUrl), {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: "{}", signal: AbortSignal.timeout(TIMEOUT_MS),
    }).then((r) => r.body?.cancel()).catch(() => undefined); // best effort: an unrevoked session still expires on its own
  }

  /** A new verification code, before login (the user has no session yet). */
  resendVerification(email: string) { return this.call("/api/resend-verification", { body: { email: email.trim().toLowerCase() }, auth: false }); }
  /** Emails a password reset code. */
  forgotPassword(email: string) { return this.call("/api/forgot-password", { body: { email: email.trim().toLowerCase() }, auth: false }); }
  /** Sets a new password with the emailed code. The trader then logs in with it. */
  resetPassword(email: string, code: string, password: string) {
    return this.call("/api/reset-password", { body: { email: email.trim().toLowerCase(), code: code.trim(), password }, auth: false });
  }
  /** Signed in: changes the password and ends every other session. */
  async changePassword(currentPassword: string, newPassword: string) {
    const r = await this.call<{ token?: string | null }>("/api/auth/change-password", { body: { currentPassword, newPassword, revokeOtherSessions: true } });
    if (r.token) this.tokens.set(r.token); // this device gets a fresh session
  }
  async setUsername(username: string) {
    await this.call("/api/auth/update-user", { body: { username: username.trim().toLowerCase() } });
    await this.bootstrap();
  }
  async deleteAccount() {
    await this.call("/api/me", { method: "DELETE", body: { confirm: "DELETE" } });
    this.forget();
  }

  // ---- per-user data ----
  getSettings() { return this.call<UserSettings>("/api/me/settings"); }
  putSettings(s: Partial<UserSettings>) { return this.call<UserSettings>("/api/me/settings", { method: "PUT", body: s }); }
  getPaper() { return this.call<PaperBook>("/api/me/paper"); }
  putPaper(book: PaperBook) { return this.call("/api/me/paper", { method: "PUT", body: book }); }
  resetPaper() { return this.call("/api/me/paper", { method: "DELETE" }); }
  brokerCatalog() { return this.call<unknown[]>("/api/brokers", { auth: false }); }
  brokers() { return this.call<BrokerConnectionView[]>("/api/me/brokers"); }
  saveBroker(broker: string, fields: Record<string, string>) { return this.call<BrokerConnectionView>(`/api/me/brokers/${encodeURIComponent(broker)}`, { method: "PUT", body: fields }); }
  brokerCredentials(id: string) { return this.call<Record<string, unknown>>(`/api/me/brokers/${encodeURIComponent(id)}/credentials`); }
  brokerStatus(id: string, status: "connected" | "login_needed" | "credentials_saved", sessionExpiresAt?: number) {
    return this.call(`/api/me/brokers/${encodeURIComponent(id)}/status`, { body: { status, sessionExpiresAt: sessionExpiresAt ? new Date(sessionExpiresAt).toISOString() : null } });
  }
  deleteBroker(id: string) { return this.call(`/api/me/brokers/${encodeURIComponent(id)}`, { method: "DELETE" }); }

  /** Orders, fills and settings changes go to the account's audit log in small batches. */
  audit(event: string, data?: unknown) {
    if (!this.user) return;
    this.auditQueue.push({ event, data, at: new Date().toISOString() });
    if (this.auditQueue.length > 500) this.auditQueue.splice(0, this.auditQueue.length - 500);
  }
  async flushAudit() {
    if (!this.user || !this.confirmed || this.flushing || !this.auditQueue.length) return;
    this.flushing = true;
    const batch = this.auditQueue.splice(0, 100);
    try { await this.call("/api/me/audit", { body: { events: batch } }); }
    catch { this.auditQueue.unshift(...batch); }
    finally { this.flushing = false; }
  }
}

function friendly(data: unknown, status: number): string {
  const d = data as { message?: string; error?: string | { message?: string } };
  const msg = typeof d?.message === "string" ? d.message : typeof d?.error === "object" ? d.error?.message : undefined;
  if (status === 429) return "Too many attempts. Wait a few minutes, then try again.";
  if (msg) return msg.charAt(0).toUpperCase() + msg.slice(1);
  return typeof d?.error === "string" ? d.error : `Request failed (${status}).`;
}
