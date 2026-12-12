import Fuse from "fuse.js";
import type { Instrument, ParsedIntent } from "@buddy/shared";

export type Resolution =
  | { kind: "instrument"; instrument: Instrument }
  | { kind: "ask"; slot: string; question: string; options?: Array<{ label: string; value: string }> }
  | { kind: "error"; message: string };

const INDEX_ALIASES: Record<string, string> = {
  nifty: "NIFTY", banknifty: "BANKNIFTY", finnifty: "FINNIFTY", midcpnifty: "MIDCPNIFTY", sensex: "SENSEX", bankex: "BANKEX",
};
const ETF_FOR_INDEX: Record<string, string> = { NIFTY: "NIFTYBEES", BANKNIFTY: "BANKBEES" };
const COMMODITY_ALIASES: Record<string, string> = {
  crude: "CRUDEOIL", "crude oil": "CRUDEOIL", crudeoil: "CRUDEOIL", gold: "GOLD", silver: "SILVER", "natural gas": "NATURALGAS", naturalgas: "NATURALGAS",
};
// Group names that always need a follow-up question.
const GROUPS: Record<string, string[]> = {
  adani: ["ADANIENT", "ADANIPORTS", "ADANIGREEN", "ADANIPOWER"],
  tata: ["TATAMOTORS", "TATASTEEL", "TCS", "TATAPOWER"],
  hdfc: ["HDFCBANK", "HDFCLIFE"],
  bajaj: ["BAJFINANCE", "BAJAJFINSV", "BAJAJ-AUTO"],
  icici: ["ICICIBANK", "ICICIPRULI"],
};
const INDICES = new Set(Object.values(INDEX_ALIASES));
/** "State Bank of India", "ITC Limited": the words left out when comparing names (speech parsing drops them too). */
const NAME_FILLER = new Set(["of", "the", "and", "&", "ltd", "ltd.", "limited", "co", "co."]);
const bareName = (s: string) => s.toLowerCase().split(/\s+/).filter((w) => w && !NAME_FILLER.has(w)).join(" ");
const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7,
  aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function speakDate(iso: string): string {
  const [, m, d] = iso.split("-").map(Number);
  return `${d} ${MONTH_NAMES[(m ?? 1) - 1]}`;
}

/** Looks up instruments only from the broker's instrument master; nothing is hardcoded about lots or symbols. */
export class InstrumentResolver {
  private bySymbol = new Map<string, Instrument>();
  private derivatives = new Map<string, Instrument[]>(); // underlying name -> FUT/CE/PE
  private equities: Instrument[] = [];
  private fuse: Fuse<{ key: string; symbol: string }>;
  private byName = new Map<string, string>(); // bare company name -> symbol

  constructor(instruments: Instrument[], private today: () => string = () => new Date().toISOString().slice(0, 10)) {
    for (const ins of instruments) {
      if (ins.instrumentType === "EQ") {
        if (!this.bySymbol.has(ins.tradingsymbol) || ins.exchange === "NSE") this.bySymbol.set(ins.tradingsymbol, ins);
        this.equities.push(ins);
      } else {
        const list = this.derivatives.get(ins.name) ?? [];
        list.push(ins);
        this.derivatives.set(ins.name, list);
      }
    }
    const keys: Array<{ key: string; symbol: string }> = [];
    for (const e of this.equities) {
      keys.push({ key: e.tradingsymbol.toLowerCase(), symbol: e.tradingsymbol });
      keys.push({ key: e.name.toLowerCase(), symbol: e.tradingsymbol });
      const bare = bareName(e.name);
      if (bare && (!this.byName.has(bare) || e.exchange === "NSE")) this.byName.set(bare, e.tradingsymbol);
    }
    for (const [k, v] of Object.entries({ ...INDEX_ALIASES, ...COMMODITY_ALIASES })) keys.push({ key: k, symbol: v });
    this.fuse = new Fuse(keys, { keys: ["key"], includeScore: true, threshold: 0.35, ignoreLocation: true });
  }

  get(symbol: string): Instrument | undefined {
    if (this.bySymbol.has(symbol)) return this.bySymbol.get(symbol);
    for (const list of this.derivatives.values()) {
      const f = list.find((i) => i.tradingsymbol === symbol);
      if (f) return f;
    }
    return undefined;
  }

  /** Underlying names known to the resolver (for speech-to-text vocabulary hints). */
  vocabulary(): string[] {
    return [...Object.keys(INDEX_ALIASES), ...this.equities.slice(0, 60).map((e) => e.name.split(" ")[0]!.toLowerCase())];
  }

  /** True when the words name no instrument at all (not even a fuzzy candidate). */
  isUnknown(text: string): boolean {
    const m = this.matchUnderlying(text);
    return "ask" in m && m.ask.kind === "ask" && !m.ask.options;
  }

  /** Map spoken instrument words to an underlying symbol, or a question. */
  matchUnderlying(text: string): { symbol: string } | { ask: Resolution } {
    const q = text.trim().toLowerCase();
    const upper = q.toUpperCase().replace(/\s+/g, "");
    if (this.bySymbol.has(upper) || this.derivatives.has(upper)) return { symbol: upper };
    const words = q.split(/\s+/);
    for (const w of [q, ...words]) {
      if (INDEX_ALIASES[w]) return { symbol: INDEX_ALIASES[w]! };
      if (COMMODITY_ALIASES[w]) return { symbol: COMMODITY_ALIASES[w]! };
    }
    const exact = this.byName.get(bareName(q)); // the company's own name, said in full
    if (exact) return { symbol: exact };
    if (words.length === 1 && GROUPS[q]) {
      const options = GROUPS[q]!.filter((s) => this.bySymbol.has(s) || this.derivatives.has(s)).map((s) => ({ label: this.bySymbol.get(s)?.name ?? s, value: s }));
      return { ask: { kind: "ask", slot: "instrument", question: `Which one: ${options.map((o) => o.label).join(", ")}?`, options } };
    }
    const hits = this.fuse.search(q, { limit: 5 });
    const unique: Array<{ symbol: string; score: number }> = [];
    for (const h of hits) if (!unique.some((u) => u.symbol === h.item.symbol)) unique.push({ symbol: h.item.symbol, score: h.score ?? 1 });
    const best = unique[0];
    if (!best) return { ask: { kind: "ask", slot: "instrument", question: `I couldn't find "${text}". Which instrument did you mean?` } };
    const second = unique[1];
    if (best.score < 0.15 && (!second || second.score - best.score > 0.1)) return { symbol: best.symbol };
    const options = unique.slice(0, 3).map((u) => ({ label: this.bySymbol.get(u.symbol)?.name ?? u.symbol, value: u.symbol }));
    return { ask: { kind: "ask", slot: "instrument", question: `Did you mean ${options.map((o) => o.label).join(", or ")}?`, options } };
  }

  expiries(underlying: string, type: "OPT" | "FUT"): string[] {
    const list = (this.derivatives.get(underlying) ?? []).filter((i) => (type === "FUT" ? i.instrumentType === "FUT" : i.instrumentType !== "FUT"));
    const today = this.today();
    return [...new Set(list.map((i) => i.expiry!).filter((e) => e >= today))].sort();
  }

  strikes(underlying: string, expiry: string, optionType: "CE" | "PE"): number[] {
    return (this.derivatives.get(underlying) ?? [])
      .filter((i) => i.expiry === expiry && i.instrumentType === optionType)
      .map((i) => i.strike!)
      .sort((a, b) => a - b);
  }

  private matchExpiry(text: string, expiries: string[]): string | undefined {
    const t = text.toLowerCase().trim();
    if (t === "this week" || t === "first" || t === "nearest") return expiries[0];
    if (t === "next week" || t === "second") return expiries[1];
    if (t === "third") return expiries[2];
    if (t === "monthly") {
      const first = expiries[0];
      if (!first) return undefined;
      const month = first.slice(0, 7);
      return [...expiries].filter((e) => e.startsWith(month)).pop();
    }
    const m = t.match(/^(\d{1,2})\s+([a-z]+)$/);
    if (m) {
      const day = Number(m[1]);
      const month = MONTHS[m[2]!];
      return expiries.find((e) => Number(e.slice(8, 10)) === day && (!month || Number(e.slice(5, 7)) === month));
    }
    const month = MONTHS[t];
    if (month) return expiries.filter((e) => Number(e.slice(5, 7)) === month).pop();
    return undefined;
  }

  resolve(intent: ParsedIntent): Resolution {
    if (intent.symbol) { const known = this.get(intent.symbol); if (known) return { kind: "instrument", instrument: known }; }
    if (!intent.instrumentText) return { kind: "ask", slot: "instrument", question: "Which instrument?" };
    const matched = this.matchUnderlying(intent.instrumentText);
    if ("ask" in matched) return matched.ask;
    const underlying = matched.symbol;
    const isIndex = INDICES.has(underlying);
    const hasDerivs = this.derivatives.has(underlying);
    let kind = intent.kind;
    if (!kind && (intent.optionType || intent.strike !== undefined)) kind = "OPT";
    if (!kind && !this.bySymbol.has(underlying) && hasDerivs && !isIndex) kind = "FUT"; // commodities
    if (!kind && isIndex) {
      return { kind: "ask", slot: "kind", question: `${underlying}: ETF, futures or option?`, options: [
        { label: "ETF", value: "ETF" }, { label: "Futures", value: "FUT" }, { label: "Option", value: "OPT" }] };
    }
    if (kind === "ETF") {
      const etf = ETF_FOR_INDEX[underlying] ?? underlying;
      const ins = this.bySymbol.get(etf);
      return ins ? { kind: "instrument", instrument: ins } : { kind: "error", message: `I couldn't find an ETF for ${underlying}.` };
    }
    if (!kind || kind === "EQ") {
      const ins = this.bySymbol.get(underlying);
      return ins ? { kind: "instrument", instrument: ins } : { kind: "error", message: `${underlying} isn't available as a stock.` };
    }
    const expiries = this.expiries(underlying, kind === "FUT" ? "FUT" : "OPT");
    if (expiries.length === 0) return { kind: "error", message: `No ${kind === "FUT" ? "futures" : "options"} found for ${underlying}.` };
    if (kind === "OPT" && !intent.optionType) return { kind: "ask", slot: "optionType", question: "Call or put?", options: [{ label: "Call", value: "CE" }, { label: "Put", value: "PE" }] };
    const nextThree = expiries.slice(0, 3);
    const expiryOptions = nextThree.map((e) => ({ label: speakDate(e), value: e }));
    // Nearest expiry unless the trader names one ("next week", "monthly", "30 December").
    const expiry = intent.expiryText ? this.matchExpiry(intent.expiryText, expiries) : expiries[0];
    if (!expiry) return { kind: "ask", slot: "expiry", question: `I don't see an expiry on ${intent.expiryText ?? "that date"}. Which one: ${expiryOptions.map((o) => o.label).join(", ")}?`, options: expiryOptions };
    if (kind === "FUT") {
      const fut = this.derivatives.get(underlying)!.find((i) => i.instrumentType === "FUT" && i.expiry === expiry);
      return fut ? { kind: "instrument", instrument: fut } : { kind: "error", message: "That future isn't listed." };
    }
    if (intent.strike === undefined) return { kind: "ask", slot: "strike", question: "Which strike?" };
    const opt = this.derivatives.get(underlying)!.find((i) => i.instrumentType === intent.optionType && i.expiry === expiry && i.strike === intent.strike);
    if (opt) return { kind: "instrument", instrument: opt };
    const strikes = this.strikes(underlying, expiry, intent.optionType!);
    const nearest = [...strikes].sort((a, b) => Math.abs(a - intent.strike!) - Math.abs(b - intent.strike!)).slice(0, 3).sort((a, b) => a - b);
    return { kind: "ask", slot: "strike", question: `${underlying} has no ${intent.strike} strike for ${speakDate(expiry)}. Nearest: ${nearest.join(", ")}. Which strike?` };
  }
}
