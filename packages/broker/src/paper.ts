import type { Instrument, Margins, Order, OrderRequest, Position, Product } from "@buddy/shared";
import type { Broker, OrderChanges } from "./types.js";

/** The paper book as saved to the user's account (orders + positions + the running day). */
export interface PaperBook {
  orders: Array<{ tag: string; symbol: string; exchange: string; side: "BUY" | "SELL"; quantity: number; orderType: string; product: string; price: number | null; triggerPrice: number | null; status: string; filledQuantity: number; averagePrice: number; createdAt?: string }>;
  /**
   * `realised` is booked today against the entry price (it settles into funds); `dayRef` is the price today's P&L
   * counts from for a position carried from an earlier day (yesterday's close), and `dayRealised` what closing part
   * of it made today against that price.
   */
  positions: Array<{ symbol: string; exchange: string; product: string; quantity: number; averagePrice: number; realised: number; dayRef?: number | null; dayRealised?: number }>;
  /** The trading day (YYYY-MM-DD, starting 09:00 IST) this book belongs to. A book from an earlier day starts a new day when used. */
  day?: string | null;
  /** P&L booked on earlier days, added to the paper funds. */
  carried?: number;
}

interface Pos {
  instrument: Instrument;
  product: Product;
  quantity: number;
  averagePrice: number;
  /** Booked today against the entry price: what settles into funds. */
  realised: number;
  /** For a position carried from an earlier day: yesterday's close, where today's P&L starts. Null if opened today. */
  dayRef: number | null;
  /** Booked today against `dayRef` (or the entry price): today's realised P&L as shown. */
  dayRealised: number;
  /** When the position was opened (from flat). Unknown for a book loaded from the account. */
  openedAt?: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const IST_MS = 5.5 * 3600 * 1000;
/** The IST calendar day, YYYY-MM-DD. */
export const istDay = (d: Date) => new Date(d.getTime() + IST_MS).toISOString().slice(0, 10);
/**
 * The trading day a moment belongs to: a new one starts at 09:00 IST, just before pre-open. Evening and night
 * activity (e.g. practising on demo prices at 2 AM) still belongs to the previous session.
 */
export const tradingDay = (d: Date) => istDay(new Date(d.getTime() - 9 * 3600 * 1000));
/** Intraday (MIS) square-off time in IST minutes, like Zerodha: 15:20 for NSE/BSE cash and F&O, 23:05 for MCX. */
const squareOffMinute = (ins: Instrument) => (ins.exchange === "MCX" ? 23 * 60 + 5 : 15 * 60 + 20);
/** The moment `minute` (IST minutes) on the IST day of `d`, as epoch ms. */
const istAt = (d: Date, minute: number) => Date.parse(`${istDay(d)}T00:00:00Z`) - IST_MS + minute * 60_000;

/**
 * Paper trading: virtual funds, simulated fills at the live (or demo) LTP.
 * Margin figures are approximations for simulation only.
 *
 * Like a real account, each trading day (from 09:00 IST) starts fresh: the order book is empty (orders still pending lapse),
 * today's P&L starts at zero, P&L booked on earlier days stays in the funds, intraday (MIS) positions are squared
 * off at 15:20 (MCX 23:05), and positions carried overnight count today's P&L from yesterday's close.
 */
export class PaperBroker implements Broker {
  readonly name = "PAPER" as const;
  private orderList: Order[] = [];
  private pos = new Map<string, Pos>();
  private seq = 0;
  private listeners: Array<() => void> = [];
  private day: string;
  private carried = 0;

  constructor(
    private ltp: (symbol: string) => number | undefined,
    private instrument: (symbol: string) => Instrument | undefined,
    private startingFunds = 1_000_000,
    private clock: () => Date = () => new Date(),
  ) {
    this.day = tradingDay(clock());
  }

  onChange(fn: () => void) { this.listeners.push(fn); }
  private emit() { this.listeners.forEach((f) => f()); }

  private key(symbol: string, product: Product) { return `${symbol}:${product}`; }

  /** Starts a new trading day and squares off intraday positions when it's time. Cheap; runs before every use. */
  private roll() {
    const now = this.clock();
    let changed = false;
    const today = tradingDay(now);
    if (today !== this.day) { this.newDay(); this.day = today; changed = true; }
    if (this.squareOffIntraday(now)) changed = true;
    if (changed) this.emit();
  }

  private newDay() {
    // Intraday positions still open (Buddy wasn't running at the square-off time) close at the last price.
    for (const p of this.pos.values()) {
      if (p.product === "MIS" && p.quantity !== 0) this.squareOff(p, this.ltp(p.instrument.tradingsymbol) ?? p.averagePrice);
    }
    this.orderList = []; // the order book starts empty each day; orders still pending lapse at the close
    for (const [k, p] of this.pos) {
      this.carried += p.realised; // booked P&L settles into the funds
      p.realised = 0; p.dayRealised = 0;
      if (p.quantity === 0) { this.pos.delete(k); continue; }
      p.dayRef = this.ltp(p.instrument.tradingsymbol) ?? p.dayRef ?? p.averagePrice; // yesterday's close
    }
  }

  /**
   * Intraday positions opened before today's square-off time close at it, like Zerodha's auto square-off.
   * One opened after it (e.g. practising at night on demo prices) is left until the next day starts.
   */
  private squareOffIntraday(now: Date): boolean {
    const wd = new Date(now.getTime() + IST_MS).getUTCDay();
    if (wd === 0 || wd === 6) return false;
    let changed = false;
    for (const p of this.pos.values()) {
      if (p.product !== "MIS" || p.quantity === 0) continue;
      const cutoff = istAt(now, squareOffMinute(p.instrument));
      if (now.getTime() < cutoff || (p.openedAt !== undefined && p.openedAt >= cutoff)) continue;
      const ltp = this.ltp(p.instrument.tradingsymbol);
      if (ltp === undefined) continue;
      this.squareOff(p, ltp);
      changed = true;
    }
    return changed;
  }

  /** Closes a position at `price` with an order in the book marked as Buddy's auto square-off. */
  private squareOff(p: Pos, price: number) {
    for (const o of this.orderList) {
      if (o.tradingsymbol === p.instrument.tradingsymbol && o.product === p.product && (o.status === "OPEN" || o.status === "TRIGGER_PENDING" || o.status === "PARTIAL")) o.status = "CANCELLED";
    }
    const qty = Math.abs(p.quantity);
    const order: Order = {
      id: `PAPER-${++this.seq}`, tag: `SQOFF${this.seq}`, tradingsymbol: p.instrument.tradingsymbol, exchange: p.instrument.exchange,
      side: p.quantity > 0 ? "SELL" : "BUY", quantity: qty, filledQuantity: 0, averagePrice: 0, price: null, triggerPrice: null,
      orderType: "MARKET", product: p.product, status: "OPEN", timestamp: this.clock().toISOString(), statusMessage: "Auto square-off (intraday)",
    };
    this.orderList.push(order);
    this.fill(order, qty, price);
  }

  private marginFor(ins: Instrument, product: Product, qty: number, price: number): number {
    const notional = Math.abs(qty) * price;
    if (ins.instrumentType === "EQ") return product === "MIS" ? notional * 0.2 : notional;
    if ((ins.instrumentType === "CE" || ins.instrumentType === "PE") && qty > 0) return notional; // option buyer pays premium
    return notional * 0.15; // futures / option writing (approximate)
  }

  async margins(): Promise<Margins> {
    this.roll();
    let used = 0;
    let realised = 0;
    for (const p of this.pos.values()) {
      realised += p.realised;
      if (p.quantity !== 0) used += this.marginFor(p.instrument, p.product, p.quantity, p.averagePrice);
    }
    for (const o of this.orderList) {
      if ((o.status === "OPEN") && o.side === "BUY") {
        const ins = this.instrument(o.tradingsymbol);
        if (ins) used += this.marginFor(ins, o.product, o.quantity - o.filledQuantity, o.price ?? 0);
      }
    }
    return { available: round2(this.startingFunds + this.carried + realised - used), used: round2(used) };
  }

  async orderMargin(req: OrderRequest, ltp: number): Promise<number> {
    const p = this.pos.get(this.key(req.instrument.tradingsymbol, req.product));
    const signed = req.side === "BUY" ? req.quantity : -req.quantity;
    if (p && Math.sign(p.quantity) !== Math.sign(signed) && Math.abs(signed) <= Math.abs(p.quantity)) return 0; // reducing
    return round2(this.marginFor(req.instrument, req.product, signed, req.price ?? ltp));
  }

  /** Today's P&L per position: realised today plus the open part's move since today's reference price. */
  async positions(): Promise<Position[]> {
    this.roll();
    const out: Position[] = [];
    for (const p of this.pos.values()) {
      const ltp = this.ltp(p.instrument.tradingsymbol) ?? p.averagePrice;
      const sl = this.orderList.find((o) => o.tradingsymbol === p.instrument.tradingsymbol && o.status === "TRIGGER_PENDING");
      const target = this.orderList.find((o) => o.tradingsymbol === p.instrument.tradingsymbol && o.status === "OPEN" && o.side !== (p.quantity > 0 ? "BUY" : "SELL"));
      const realised = round2(p.dayRealised);
      const unrealised = round2((ltp - (p.dayRef ?? p.averagePrice)) * p.quantity);
      out.push({
        tradingsymbol: p.instrument.tradingsymbol, exchange: p.instrument.exchange, product: p.product,
        quantity: p.quantity, averagePrice: round2(p.averagePrice), ltp,
        realised, unrealised, dayPnl: round2(realised + unrealised),
        stopLoss: sl?.triggerPrice ?? null, target: target?.price ?? null,
      });
    }
    return out;
  }

  async orders(): Promise<Order[]> { this.roll(); return [...this.orderList].reverse(); }

  async findByTag(tag: string) { return this.orderList.find((o) => o.tag === tag); }

  async placeOrder(req: OrderRequest): Promise<Order> {
    this.roll();
    const dup = await this.findByTag(req.tag);
    if (dup) return dup; // idempotent: the same intent is never placed twice
    const order: Order = {
      id: `PAPER-${++this.seq}`, tag: req.tag, tradingsymbol: req.instrument.tradingsymbol, exchange: req.instrument.exchange,
      side: req.side, quantity: req.quantity, filledQuantity: 0, averagePrice: 0, price: req.price, triggerPrice: req.triggerPrice,
      orderType: req.orderType, product: req.product, status: "SUBMITTED", timestamp: this.clock().toISOString(),
    };
    this.orderList.push(order);
    const ltp = this.ltp(req.instrument.tradingsymbol);
    if (ltp === undefined) { order.status = "REJECTED"; order.statusMessage = "No price available"; this.emit(); return { ...order }; }
    const margin = await this.orderMargin(req, ltp);
    const { available } = await this.margins();
    if (margin > available) {
      order.status = "REJECTED"; order.statusMessage = "Insufficient funds"; this.emit(); return { ...order };
    }
    if (req.orderType === "SL" || req.orderType === "SL-M") order.status = "TRIGGER_PENDING";
    else order.status = "OPEN";
    this.tryFill(order, ltp);
    this.emit();
    return { ...order };
  }

  async modifyOrder(orderId: string, changes: OrderChanges): Promise<Order> {
    const o = this.orderList.find((x) => x.id === orderId);
    if (!o) throw new Error(`Order ${orderId} not found`);
    if (o.status !== "OPEN" && o.status !== "TRIGGER_PENDING" && o.status !== "PARTIAL") throw new Error(`Order ${orderId} is ${o.status} and cannot be modified`);
    if (changes.quantity !== undefined) o.quantity = Math.max(changes.quantity, o.filledQuantity);
    if (changes.price !== undefined) o.price = changes.price;
    if (changes.triggerPrice !== undefined) o.triggerPrice = changes.triggerPrice;
    if (changes.orderType === "MARKET") { o.orderType = "MARKET"; o.price = null; o.triggerPrice = null; if (o.status === "TRIGGER_PENDING") o.status = "OPEN"; }
    const ltp = this.ltp(o.tradingsymbol);
    if (ltp !== undefined) this.tryFill(o, ltp);
    this.emit();
    return { ...o };
  }

  async cancelOrder(orderId: string): Promise<Order> {
    const o = this.orderList.find((x) => x.id === orderId);
    if (!o) throw new Error(`Order ${orderId} not found`);
    if (o.status === "OPEN" || o.status === "TRIGGER_PENDING" || o.status === "PARTIAL") o.status = "CANCELLED";
    this.emit();
    return { ...o };
  }

  /** The whole book, to save to the user's account. */
  exportBook(): PaperBook {
    return {
      orders: this.orderList.map((o) => ({
        tag: o.tag, symbol: o.tradingsymbol, exchange: o.exchange, side: o.side, quantity: o.quantity, orderType: o.orderType, product: o.product,
        price: o.price, triggerPrice: o.triggerPrice, status: o.status, filledQuantity: o.filledQuantity, averagePrice: o.averagePrice, createdAt: o.timestamp,
      })),
      positions: [...this.pos.values()].map((p) => ({
        symbol: p.instrument.tradingsymbol, exchange: p.instrument.exchange, product: p.product, quantity: p.quantity, averagePrice: p.averagePrice,
        realised: p.realised, dayRef: p.dayRef, dayRealised: p.dayRealised,
      })),
      day: this.day,
      carried: round2(this.carried),
    };
  }

  /** Replaces the book with one loaded from the user's account (symbols unknown today, e.g. expired, are dropped). */
  importBook(book: PaperBook) {
    this.orderList = [];
    this.pos.clear();
    const orders = [...book.orders].sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? ""));
    for (const o of orders) {
      this.orderList.push({
        id: `PAPER-${++this.seq}`, tag: o.tag, tradingsymbol: o.symbol, exchange: o.exchange as Order["exchange"], side: o.side, quantity: o.quantity,
        filledQuantity: o.filledQuantity, averagePrice: o.averagePrice, price: o.price, triggerPrice: o.triggerPrice,
        orderType: o.orderType as Order["orderType"], product: o.product as Product, status: o.status as Order["status"], timestamp: o.createdAt ?? this.clock().toISOString(),
      });
    }
    for (const p of book.positions) {
      const ins = this.instrument(p.symbol);
      if (ins) {
        this.pos.set(this.key(p.symbol, p.product as Product), {
          instrument: ins, product: p.product as Product, quantity: p.quantity, averagePrice: p.averagePrice,
          // A book saved before days were tracked has no day figures: today's realised is then the booked one.
          realised: p.realised, dayRef: p.dayRef ?? null, dayRealised: p.dayRealised ?? p.realised,
        });
      }
    }
    this.carried = book.carried ?? 0;
    // A book saved before days were tracked belongs to the day of its last order (all of it is history now).
    const last = orders.at(-1)?.createdAt;
    this.day = book.day ?? (last ? tradingDay(new Date(last)) : tradingDay(this.clock()));
    this.emit();
  }

  /** Empties the book and the carried P&L (Reset paper account). */
  reset() { this.orderList = []; this.pos.clear(); this.carried = 0; this.day = tradingDay(this.clock()); this.emit(); }

  /** Called on every price tick so resting limit and stop orders can fill. */
  onTick(symbol: string, ltp: number) {
    this.roll();
    let changed = false;
    for (const o of this.orderList) {
      if (o.tradingsymbol !== symbol) continue;
      if (o.status === "OPEN" || o.status === "TRIGGER_PENDING" || o.status === "PARTIAL") changed = this.tryFill(o, ltp) || changed;
    }
    if (changed) this.emit();
  }

  private tryFill(o: Order, ltp: number): boolean {
    if (o.status === "TRIGGER_PENDING") {
      const hit = o.side === "SELL" ? ltp <= (o.triggerPrice ?? -Infinity) : ltp >= (o.triggerPrice ?? Infinity);
      if (!hit) return false;
      o.status = "OPEN";
      if (o.orderType === "SL-M") { this.fill(o, o.quantity - o.filledQuantity, ltp); return true; }
    }
    const marketable = o.orderType === "MARKET" || o.orderType === "SL-M" ||
      (o.side === "BUY" ? ltp <= (o.price ?? 0) : ltp >= (o.price ?? Infinity));
    if (!marketable) return false;
    const fillPrice = o.orderType === "MARKET" || o.orderType === "SL-M" ? ltp : (o.price ?? ltp);
    this.fill(o, o.quantity - o.filledQuantity, fillPrice);
    return true;
  }

  private fill(o: Order, qty: number, price: number) {
    if (qty <= 0) return;
    const ins = this.instrument(o.tradingsymbol);
    if (!ins) return;
    const prevFilled = o.filledQuantity;
    o.averagePrice = round2((o.averagePrice * prevFilled + price * qty) / (prevFilled + qty));
    o.filledQuantity += qty;
    o.status = o.filledQuantity >= o.quantity ? "COMPLETE" : "PARTIAL";

    const k = this.key(o.tradingsymbol, o.product);
    const p = this.pos.get(k) ?? { instrument: ins, product: o.product, quantity: 0, averagePrice: 0, realised: 0, dayRef: null, dayRealised: 0 };
    const signed = o.side === "BUY" ? qty : -qty;
    if (p.quantity === 0 || Math.sign(p.quantity) === Math.sign(signed)) {
      if (p.quantity === 0) { p.openedAt = this.clock().getTime(); p.dayRef = null; }
      // Adding to a carried position: the added part counts from today's fill price.
      if (p.dayRef !== null) p.dayRef = (p.dayRef * Math.abs(p.quantity) + price * qty) / (Math.abs(p.quantity) + qty);
      p.averagePrice = (p.averagePrice * Math.abs(p.quantity) + price * qty) / (Math.abs(p.quantity) + qty);
      p.quantity += signed;
    } else {
      const closing = Math.min(Math.abs(signed), Math.abs(p.quantity));
      p.realised += (price - p.averagePrice) * closing * Math.sign(p.quantity);
      p.dayRealised += (price - (p.dayRef ?? p.averagePrice)) * closing * Math.sign(p.quantity);
      p.quantity += signed;
      if (Math.abs(signed) > closing) { p.averagePrice = price; p.dayRef = null; p.openedAt = this.clock().getTime(); } // flipped
      if (p.quantity === 0) {
        p.averagePrice = 0; p.dayRef = null;
        // A position that is closed no longer needs its stop loss.
        for (const other of this.orderList) {
          if (other.tradingsymbol === o.tradingsymbol && other.id !== o.id && (other.status === "TRIGGER_PENDING")) other.status = "CANCELLED";
        }
      }
    }
    this.pos.set(k, p);
  }
}
