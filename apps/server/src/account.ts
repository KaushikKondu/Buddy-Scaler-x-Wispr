// The Buddy server's link to the accounts backend (apps/accounts). The desktop app has one signed-in user at a
// time; this keeps their session token, loads their settings, paper book and broker logins, and saves changes back.
import type { PaperBook } from "@buddy/broker";
import type { AccountState, AccountUser, RiskSettings, TradingPrefs } from "@buddy/shared";

/** Where the session token is kept: the macOS Keychain in the desktop app, an encrypted file otherwise. */
export interface TokenStore { get(): string | undefined; set(token: string | undefined): void }

export interface BrokerConnectionView { id: string; broker: string; label: string; status: string; apiKey: string | null; staticIps: string[]; hasSecret: boolean; sessionExpiresAt: string | null }
export interface UserSettings { risk: RiskSettings | null; prefs: TradingPrefs; killSwitch: boolean }

export class AccountError extends Error {
  constructor(public status: number, message: string, public code?: string, public email?: string) { super(message); }
}

export class AccountLink {
  private user: AccountUser | null = null;
  private auditQueue: Array<{ event: string; data?: unknown; at: string }> = [];
  private flushing = false;

  constructor(readonly baseUrl: string | undefined, private tokens: TokenStore, private fetchImpl: typeof fetch = fetch) {}

  /** A saved login couldn't be checked because the service was unreachable; resume() is being retried. */
  reconnecting = false;

  get enabled() { return !!this.baseUrl; }
  get signedIn() { return !!this.user; }
  get current() { return this.user; }
  state(): AccountState {
    if (!this.enabled) return { status: "disabled" };
    if (this.user) return { status: "signed_in", user: this.user };
    return this.reconnecting ? { status: "signed_out", reconnecting: true } : { status: "signed_out" };
  }

  private async call<T>(path: string, init: { method?: string; body?: unknown; auth?: boolean } = {}): Promise<T> {
    if (!this.baseUrl) throw new AccountError(400, "Accounts are not set up on this Buddy.");
    const headers: Record<string, string> = {};
    if (init.body !== undefined) headers["content-type"] = "application/json";
    const token = this.tokens.get();
    if (init.auth !== false && token) headers.authorization = `Bearer ${token}`;
    let res: Response;
    try {
      res = await this.fetchImpl(new URL(path, this.baseUrl), { method: init.method ?? (init.body === undefined ? "GET" : "POST"), headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
    } catch {
      throw new AccountError(503, "Can't reach Buddy's account service. Check your internet connection.");
    }
    const text = await res.text();
    const data = text ? (() => { try { return JSON.parse(text); } catch { return { message: text }; } })() : {};
    if (!res.ok) {
      // Session ended, or (older accounts) a session whose email was never verified: back to the login screen.
      const ended = res.status === 401 || (res.status === 403 && (data as { error?: string }).error === "verify_email");
      if (ended && init.auth !== false && path.startsWith("/api/me")) { this.user = null; this.tokens.set(undefined); }
      const d = data as { code?: string; error?: string; email?: string };
      throw new AccountError(res.status, friendly(data, res.status), d.code ?? d.error, typeof d.email === "string" ? d.email : undefined);
    }
    return data as T;
  }

  /** Restores the saved session at start-up. */
  /**
   * Restores the saved session. A 401 means it ended (token dropped). Anything else (offline, service asleep)
   * keeps the token and marks the account `reconnecting`, so the caller can retry instead of logging the user out.
   */
  async resume(): Promise<AccountState> {
    if (!this.enabled || !this.tokens.get()) { this.reconnecting = false; return this.state(); }
    try { await this.refreshUser(); this.reconnecting = false; } catch (e) {
      const status = (e as AccountError).status;
      if (status === 401 || status === 403) { this.tokens.set(undefined); this.reconnecting = false; }
      else this.reconnecting = true;
    }
    return this.state();
  }

  async refreshUser() {
    this.user = await this.call<AccountUser>("/api/me");
    return this.user;
  }

  /** The error for a login whose email isn't verified yet: the app stays on the login screen and shows "check your inbox". */
  static verifyFirst(email: string) {
    return new AccountError(403, `Verify your email to continue. We sent a link to ${email}.`, "verify_email", email);
  }

  private async adopt(token: string | undefined) {
    if (!token) throw new AccountError(500, "The account service didn't return a session.");
    this.tokens.set(token);
    await this.refreshUser();
  }

  /**
   * Creates the account and sends the verification email. It does NOT sign in: there is no session until the
   * email is verified, so the app stays on the login screen ("check your inbox") until then.
   */
  async signUp(username: string, email: string, password: string): Promise<{ verify: string }> {
    const address = email.trim().toLowerCase();
    await this.call("/api/auth/sign-up/email", { body: { username: username.trim().toLowerCase(), email: address, password, name: username.trim() }, auth: false });
    return { verify: address };
  }

  async logIn(login: string, password: string) {
    const r = await this.call<{ token?: string }>("/api/login", { body: { login, password }, auth: false });
    await this.adopt(r.token);
  }

  /** Google sign-in finishes in the browser and comes back as buddy://auth?ott=…; this trades it for a session. */
  async completeGoogle(ott: string) {
    const r = await this.call<{ session?: { token?: string }; token?: string }>("/api/auth/one-time-token/verify", { body: { token: ott }, auth: false });
    await this.adopt(r.session?.token ?? r.token);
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

  async logOut() {
    try { await this.call("/api/auth/sign-out", { body: {} }); } catch { /* the session may already be gone */ }
    this.tokens.set(undefined);
    this.user = null;
  }

  /** A new verification link, before login (the user has no session yet). */
  resendVerification(email: string) { return this.call("/api/resend-verification", { body: { email: email.trim().toLowerCase() }, auth: false }); }
  forgotPassword(email: string) {
    return this.call("/api/auth/request-password-reset", { body: { email: email.trim().toLowerCase(), redirectTo: new URL("/reset-password", this.baseUrl).toString() }, auth: false });
  }
  async setUsername(username: string) {
    await this.call("/api/auth/update-user", { body: { username: username.trim().toLowerCase() } });
    await this.refreshUser();
  }
  async deleteAccount() {
    await this.call("/api/me", { method: "DELETE", body: { confirm: "DELETE" } });
    this.tokens.set(undefined);
    this.user = null;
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
    if (!this.user || this.flushing || !this.auditQueue.length) return;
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
  if (msg) return msg.charAt(0).toUpperCase() + msg.slice(1);
  if (status === 429) return "Too many attempts. Please wait a few minutes and try again.";
  return typeof d?.error === "string" ? d.error : `Request failed (${status}).`;
}
