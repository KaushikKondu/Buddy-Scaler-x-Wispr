import type { Instrument } from "@buddy/shared";
import type { BrokerAdapter } from "../adapter.js";
import { createKite, KiteBroker, KiteMarket, nextKiteExpiry } from "./client.js";

export { createKite, KiteBroker, KiteMarket, nextKiteExpiry } from "./client.js";

/** Zerodha Kite Connect: the user's own API key and secret; a daily login that ends at 6 AM IST. */
export function kiteAdapter(resolve: () => (symbol: string) => Instrument | undefined = () => () => undefined): BrokerAdapter {
  return {
    id: "kite",
    name: "Zerodha Kite",
    authType: "oauth-redirect",
    fields: [
      { key: "apiKey", label: "API key", secret: false, required: true },
      { key: "apiSecret", label: "API secret", secret: true, required: true },
      { key: "staticIps", label: "Registered static IPs (comma-separated)", secret: false, required: false },
    ],
    loginUrl: (creds, state) =>
      `https://kite.zerodha.com/connect/login?v=3&api_key=${encodeURIComponent(creds.apiKey ?? "")}${state ? `&redirect_params=${encodeURIComponent(`state=${state}`)}` : ""}`,
    async completeLogin(creds, query) {
      if (!creds.apiKey || !creds.apiSecret) throw new Error("Kite API key and secret are needed.");
      if (!query.request_token) throw new Error("Kite didn't return a request token.");
      const session = await createKite(creds.apiKey).generateSession(query.request_token, creds.apiSecret);
      return { accessToken: session.access_token, expiresAt: nextKiteExpiry() };
    },
    async connect(creds, session) {
      const kc = createKite(creds.apiKey!, session.accessToken);
      const market = new KiteMarket(kc, creds.apiKey!, session.accessToken);
      await market.load();
      return { broker: new KiteBroker(kc, (s) => resolve()(s)), market };
    },
  };
}
