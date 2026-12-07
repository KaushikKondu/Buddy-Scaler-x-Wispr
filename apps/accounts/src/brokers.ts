// What each supported broker needs from the user. The accounts backend stores these generically: fields marked
// secret are encrypted, the rest are kept plain. A new broker is a new entry here (and an adapter in the app).
export interface BrokerField { key: string; label: string; secret: boolean; required: boolean }
export interface BrokerInfo { id: string; name: string; authType: "oauth-redirect" | "api-key-only" | "totp"; fields: BrokerField[]; sessionNote: string }

export const BROKERS: Record<string, BrokerInfo> = {
  kite: {
    id: "kite",
    name: "Zerodha Kite",
    authType: "oauth-redirect",
    fields: [
      { key: "apiKey", label: "API key", secret: false, required: true },
      { key: "apiSecret", label: "API secret", secret: true, required: true },
      { key: "staticIps", label: "Registered static IPs (comma-separated)", secret: false, required: false },
    ],
    sessionNote: "Log in to Zerodha once a day; the session ends at 6 AM IST.",
  },
};
