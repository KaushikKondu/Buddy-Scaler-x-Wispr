import type { Broker, MarketData } from "@buddy/broker";

/** What the user types for a broker. Secret fields are encrypted by the accounts backend and never listed back. */
export interface CredentialField { key: string; label: string; secret: boolean; required: boolean }

/** A broker session after login, e.g. Kite's daily access token. Kept on the user's device. */
export interface BrokerSession { accessToken: string; expiresAt: number }

/**
 * One adapter per broker. Buddy only talks to brokers through this: the rest of the app sees the same
 * Broker (orders, positions, margins) and MarketData (instruments, prices) whichever broker is connected.
 */
export interface BrokerAdapter {
  id: string;
  name: string;
  /** oauth-redirect: the user logs in on the broker's site, which redirects back to Buddy (Kite). */
  authType: "oauth-redirect" | "api-key-only" | "totp";
  fields: CredentialField[];
  /** Where to send the user to log in. */
  loginUrl(creds: Record<string, string>, state?: string): string;
  /** Turns the broker's redirect back into a session. */
  completeLogin(creds: Record<string, string>, query: Record<string, string | undefined>): Promise<BrokerSession>;
  /** Builds the broker and its live market data from credentials and a session. */
  connect(creds: Record<string, string>, session: BrokerSession): Promise<{ broker: Broker; market: MarketData }>;
}
