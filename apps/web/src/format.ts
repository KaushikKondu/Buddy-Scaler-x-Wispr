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

/** Friendlier display for option/future symbols, e.g. NIFTY26DEC0124000CE -> NIFTY 01 Dec 24000 CE. Falls back to the raw symbol. */
export function prettySymbol(sym: string): string {
  const opt = sym.match(/^([A-Z&-]+?)(\d{2})(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)(\d{2})(\d+)(CE|PE)$/);
  if (opt) return `${opt[1]} ${opt[4]} ${opt[3]!.charAt(0)}${opt[3]!.slice(1).toLowerCase()} ${opt[5]} ${opt[6]}`;
  const fut = sym.match(/^([A-Z&-]+?)(\d{2})(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)FUT$/);
  if (fut) return `${fut[1]} ${fut[3]!.charAt(0)}${fut[3]!.slice(1).toLowerCase()} FUT`;
  return sym;
}
