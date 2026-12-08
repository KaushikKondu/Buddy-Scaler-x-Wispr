export const inr = (n: number) => `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const signed = (n: number) => `${n >= 0 ? "+" : "−"}${inr(Math.abs(n))}`;
export const pnlClass = (n: number) => (n > 0 ? "pos" : n < 0 ? "neg" : "");
import { DEMO, connect, local } from "./socket";

export async function api<T>(path: string, body?: unknown): Promise<T> {
  if (DEMO) { connect(); return (await (await local()!).api(path, body)) as T; }
  const res = await fetch(path, body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `Request failed (${res.status})`);
  return data as T;
}

export { prettySymbol } from "@buddy/shared";

/**
 * Opens the Zerodha login in its own small window (the desktop app turns it into a child window), so the trading
 * screen stays put and the window closes itself after login. Falls back to the same window if popups are blocked.
 */
export function openKiteLogin() {
  const w = window.open("/api/kite/login", "buddy-kite-login", "popup,width=520,height=760");
  if (!w) location.href = "/api/kite/login";
}
