import type { Instrument } from "@buddy/shared";

export interface MarketData {
  readonly source: "demo" | "kite";
  instruments(): Instrument[];
  ltp(symbol: string): number | undefined;
  /** Ensure live prices flow for these symbols (KiteTicker subscription; no-op for demo). */
  watch(symbols: string[]): void;
  /** One-off price fetch for a symbol that has no tick yet (Kite REST quote). Optional: demo prices always exist. */
  fetchLtp?(symbols: string[]): Promise<void>;
  onTick(cb: (symbol: string, ltp: number) => void): void;
  isOpen(ins: Instrument, now?: Date): boolean;
  stop(): void;
}

/** Indian market hours in IST: NSE/BSE cash and F&O 09:15–15:30, MCX 09:00–23:30, Mon–Fri. */
export function indianMarketOpen(ins: Instrument, now = new Date()): boolean {
  const ist = new Date(now.getTime() + 5.5 * 3600 * 1000);
  const day = ist.getUTCDay();
  if (day === 0 || day === 6) return false;
  const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  if (ins.exchange === "MCX") return mins >= 9 * 60 && mins <= 23 * 60 + 30;
  return mins >= 9 * 60 + 15 && mins <= 15 * 60 + 30;
}
