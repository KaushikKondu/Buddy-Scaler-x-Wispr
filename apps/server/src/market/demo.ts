import type { Exchange, Instrument } from "@buddy/shared";
import type { MarketData } from "./types.js";

// DEMO DATA ONLY. Used when no Kite key is configured so the app works out of the box.
// Prices are simulated and lot sizes are illustrative; real values always come from Kite's instrument master.

interface Underlying { name: string; spot: number; vol: number }

const EQUITIES: Array<[string, string, number]> = [
  ["RELIANCE", "RELIANCE INDUSTRIES", 1400], ["TCS", "TATA CONSULTANCY SERV", 3500], ["INFY", "INFOSYS", 1600],
  ["HDFCBANK", "HDFC BANK", 1700], ["ICICIBANK", "ICICI BANK", 1300], ["SBIN", "STATE BANK OF INDIA", 800],
  ["ITC", "ITC", 420], ["LT", "LARSEN & TOUBRO", 3600], ["AXISBANK", "AXIS BANK", 1150], ["KOTAKBANK", "KOTAK MAHINDRA BANK", 2000],
  ["MARUTI", "MARUTI SUZUKI INDIA", 12000], ["SUNPHARMA", "SUN PHARMACEUTICAL", 1700], ["WIPRO", "WIPRO", 260],
  ["ADANIENT", "ADANI ENTERPRISES", 2400], ["ADANIPORTS", "ADANI PORTS AND SEZ", 1400], ["ADANIGREEN", "ADANI GREEN ENERGY", 1000],
  ["ADANIPOWER", "ADANI POWER", 600], ["TATAMOTORS", "TATA MOTORS", 700], ["TATASTEEL", "TATA STEEL", 150], ["TATAPOWER", "TATA POWER", 400],
  ["HDFCLIFE", "HDFC LIFE INSURANCE", 700], ["BAJFINANCE", "BAJAJ FINANCE", 900], ["BAJAJFINSV", "BAJAJ FINSERV", 1900],
  ["BAJAJ-AUTO", "BAJAJ AUTO", 8500], ["ICICIPRULI", "ICICI PRU LIFE INSURANCE", 650],
  ["NIFTYBEES", "NIPPON INDIA ETF NIFTY BEES", 270], ["BANKBEES", "NIPPON INDIA ETF BANK BEES", 560],
];

const INDEX_SPECS: Array<{ name: string; spot: number; step: number; lot: number; exchange: Exchange; weekday: number; weekly: boolean }> = [
  { name: "NIFTY", spot: 24000, step: 50, lot: 75, exchange: "NFO", weekday: 2, weekly: true },
  { name: "BANKNIFTY", spot: 52000, step: 100, lot: 35, exchange: "NFO", weekday: 2, weekly: false },
  { name: "SENSEX", spot: 80000, step: 100, lot: 20, exchange: "BFO", weekday: 4, weekly: true },
];

const MON = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

function iso(d: Date) { return d.toISOString().slice(0, 10); }

/** Next n dates on a weekday (0=Sun) on or after today. */
function nextWeekdays(from: Date, weekday: number, n: number): Date[] {
  const out: Date[] = [];
  const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()));
  while (out.length < n) {
    if (d.getUTCDay() === weekday) out.push(new Date(d));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

/** Last given weekday of each of the next n months (monthly expiries). */
function lastWeekdays(from: Date, weekday: number, n: number): Date[] {
  const out: Date[] = [];
  for (let m = 0; out.length < n; m++) {
    const end = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + m + 1, 0));
    while (end.getUTCDay() !== weekday) end.setUTCDate(end.getUTCDate() - 1);
    if (iso(end) >= iso(from)) out.push(end);
  }
  return out;
}

function optionSymbol(name: string, expiry: Date, strike: number, type: "CE" | "PE") {
  return `${name}${String(expiry.getUTCFullYear()).slice(2)}${MON[expiry.getUTCMonth()]}${String(expiry.getUTCDate()).padStart(2, "0")}${strike}${type}`;
}

export function buildDemoInstruments(today = new Date()): { instruments: Instrument[]; underlyings: Map<string, Underlying> } {
  const instruments: Instrument[] = [];
  const underlyings = new Map<string, Underlying>();
  let token = 1000;
  for (const [sym, name, price] of EQUITIES) {
    instruments.push({ exchange: "NSE", tradingsymbol: sym, name, instrumentType: "EQ", expiry: null, strike: null, lotSize: 1, tickSize: 0.05, instrumentToken: token++ });
    underlyings.set(sym, { name: sym, spot: price, vol: 0.0006 });
  }
  for (const spec of INDEX_SPECS) {
    underlyings.set(spec.name, { name: spec.name, spot: spec.spot, vol: 0.0004 });
    const expiries = spec.weekly ? nextWeekdays(today, spec.weekday, 3) : lastWeekdays(today, spec.weekday, 3);
    for (const exp of expiries) {
      for (let k = spec.spot - 30 * spec.step; k <= spec.spot + 30 * spec.step; k += spec.step) {
        for (const type of ["CE", "PE"] as const) {
          instruments.push({ exchange: spec.exchange, tradingsymbol: optionSymbol(spec.name, exp, k, type), name: spec.name, instrumentType: type, expiry: iso(exp), strike: k, lotSize: spec.lot, tickSize: 0.05, instrumentToken: token++ });
        }
      }
    }
    for (const exp of lastWeekdays(today, spec.weekday, 3)) {
      instruments.push({ exchange: spec.exchange, tradingsymbol: `${spec.name}${String(exp.getUTCFullYear()).slice(2)}${MON[exp.getUTCMonth()]}FUT`, name: spec.name, instrumentType: "FUT", expiry: iso(exp), strike: null, lotSize: spec.lot, tickSize: 0.05, instrumentToken: token++ });
    }
  }
  // A stock option chain so stock options can be demoed.
  for (const exp of lastWeekdays(today, 2, 2)) {
    for (let k = 1200; k <= 1600; k += 20) for (const type of ["CE", "PE"] as const) {
      instruments.push({ exchange: "NFO", tradingsymbol: optionSymbol("RELIANCE", exp, k, type), name: "RELIANCE", instrumentType: type, expiry: iso(exp), strike: k, lotSize: 500, tickSize: 0.05, instrumentToken: token++ });
    }
  }
  underlyings.set("CRUDEOIL", { name: "CRUDEOIL", spot: 6000, vol: 0.0008 });
  for (const exp of lastWeekdays(today, 4, 3)) {
    instruments.push({ exchange: "MCX", tradingsymbol: `CRUDEOIL${String(exp.getUTCFullYear()).slice(2)}${MON[exp.getUTCMonth()]}FUT`, name: "CRUDEOIL", instrumentType: "FUT", expiry: iso(exp), strike: null, lotSize: 100, tickSize: 1, instrumentToken: token++ });
  }
  return { instruments, underlyings };
}

/** Rough option premium for the demo: intrinsic value plus a decaying time value. Not a pricing model. */
function demoPremium(spot: number, strike: number, type: "CE" | "PE", daysToExpiry: number): number {
  const intrinsic = Math.max(0, type === "CE" ? spot - strike : strike - spot);
  const atmTime = spot * 0.0045 * Math.sqrt(Math.max(daysToExpiry, 0.2));
  const distance = Math.abs(spot - strike) / (spot * 0.02);
  const time = atmTime * Math.exp(-distance * distance * 0.5);
  return Math.max(0.05, Math.round((intrinsic + time) * 20) / 20);
}

export class DemoMarket implements MarketData {
  readonly source = "demo" as const;
  private list: Instrument[];
  private bySymbol = new Map<string, Instrument>();
  private underlyings: Map<string, Underlying>;
  private listeners: Array<(s: string, p: number) => void> = [];
  private watched = new Set<string>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private seed: number;

  constructor(private clock: () => Date = () => new Date(), seed = 42, tickMs = 1000) {
    const built = buildDemoInstruments(clock());
    this.list = built.instruments;
    this.underlyings = built.underlyings;
    for (const i of this.list) this.bySymbol.set(i.tradingsymbol, i);
    this.seed = seed;
    if (tickMs > 0) this.timer = setInterval(() => this.step(), tickMs);
  }

  private rand() { // deterministic LCG so demos and tests are repeatable
    this.seed = (this.seed * 1664525 + 1013904223) % 4294967296;
    return this.seed / 4294967296;
  }

  step() {
    for (const u of this.underlyings.values()) {
      const shock = (this.rand() - 0.5) * 2 * u.vol;
      u.spot = Math.max(1, u.spot * (1 + shock));
    }
    for (const s of this.watched) {
      const p = this.ltp(s);
      if (p !== undefined) this.listeners.forEach((cb) => cb(s, p));
    }
  }

  /** For tests: set an underlying's spot price directly. */
  setSpot(name: string, spot: number) { const u = this.underlyings.get(name); if (u) u.spot = spot; }

  instruments() { return this.list; }

  ltp(symbol: string): number | undefined {
    const ins = this.bySymbol.get(symbol);
    if (!ins) return undefined;
    const u = this.underlyings.get(ins.name) ?? this.underlyings.get(ins.tradingsymbol);
    if (!u) return undefined;
    const tick = ins.tickSize;
    if (ins.instrumentType === "EQ") return Math.round(Math.round(u.spot / tick) * tick * 100) / 100;
    if (ins.instrumentType === "FUT") return Math.round(Math.round((u.spot * 1.003) / tick) * tick * 100) / 100;
    const days = (Date.parse(ins.expiry!) - this.clock().getTime()) / 86400000 + 0.6;
    return demoPremium(u.spot, ins.strike!, ins.instrumentType, days);
  }

  watch(symbols: string[]) { symbols.forEach((s) => this.watched.add(s)); }
  onTick(cb: (s: string, p: number) => void) { this.listeners.push(cb); }
  isOpen() { return true; } // the demo market never closes so the app can be tried any time
  stop() { if (this.timer) clearInterval(this.timer); }
}
