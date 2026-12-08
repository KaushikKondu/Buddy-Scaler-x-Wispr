import { randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Ties a Kite login callback to a login this Buddy actually started (login-CSRF protection).
 *
 * /api/kite/login makes a random one-time `state` and asks Zerodha to send it back (Kite's `redirect_params`).
 * /api/kite/callback only exchanges the request_token when that state matches, is unused and under 10 minutes
 * old, and Zerodha reports status=success. Otherwise a crafted link could log Buddy in to someone else's
 * Zerodha account, or replay an old login.
 */
export const KITE_LOGIN_TTL_MS = 10 * 60_000;

export class KiteLoginGuard {
  private pending: { state: string; expires: number } | null = null;
  constructor(private now: () => number = Date.now) {}

  /** A fresh state for a new login. Starting again replaces the previous one. */
  start(): string {
    const state = randomBytes(16).toString("hex");
    this.pending = { state, expires: this.now() + KITE_LOGIN_TTL_MS };
    return state;
  }

  /** True once for the matching, unexpired state; the state is used up either way. */
  consume(state: string | undefined): boolean {
    const p = this.pending;
    if (!p || !state) return false;
    this.pending = null;
    if (this.now() > p.expires) return false;
    const a = Buffer.from(state), b = Buffer.from(p.state);
    return a.length === b.length && timingSafeEqual(a, b);
  }
}

/** Zerodha's login page for this API key; `state` comes back on the redirect as a query parameter. */
export function kiteLoginUrl(apiKey: string, state: string): string {
  return `https://kite.zerodha.com/connect/login?v=3&api_key=${encodeURIComponent(apiKey)}&redirect_params=${encodeURIComponent(`state=${state}`)}`;
}

/** Why a callback is refused before anything is sent to Kite, or null to go ahead. */
export function kiteCallbackProblem(q: { request_token?: string; status?: string; state?: string }, stateOk: boolean): string | null {
  if (q.status !== "success") return "Zerodha didn't confirm the login. Please try again.";
  if (!stateOk) return "This login link wasn't started from this Buddy, or it expired. Please log in to Zerodha again from Settings.";
  if (!q.request_token) return "Zerodha didn't send a login token. Please try again.";
  return null;
}
