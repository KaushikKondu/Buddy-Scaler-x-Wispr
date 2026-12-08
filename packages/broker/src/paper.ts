import type { Instrument, Margins, Order, OrderRequest, Position, Product } from "@buddy/shared";
import type { Broker, OrderChanges } from "./types.js";

/** The paper book as saved to the user's account (orders + positions). */
export interface PaperBook {
  orders: Array<{ tag: string; symbol: string; exchange: string; side: "BUY" | "SELL"; quantity: number; orderType: string; product: string; price: number | null; triggerPrice: number | null; status: string; filledQuantity: number; averagePrice: number; createdAt?: string }>;
  positions: Array<{ symbol: string; exchange: string; product: string; quantity: number; averagePrice: number; realised: number }>;
}

interface Pos {
  instrument: Instrument;
  product: Product;
  quantity: number;
  averagePrice: number;
  realised: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Paper trading: virtual funds, simulated fills at the live (or demo) LTP.
 * Margin figures are approximations for simulation only.
 */
export class PaperBroker implements Broker {
  readonly name = "PAPER" as const;
  private orderList: Order[] = [];
  private pos = new Map<string, Pos>();
  private seq = 0;
  private listeners: Array<() => void> = [];

  constructor(
    private ltp: (symbol: string) => number | undefined,
    private instrument: (symbol: string) => Instrument | undefined,
    private startingFunds = 1_000_000,
    private clock: () => Date = () => new Date(),
  ) {}

  onChange(fn: () => void) { this.listeners.push(fn); }
  private emit() { this.listeners.forEach((f) => f()); }

  private key(symbol: string, product: Product) { return `${symbol}:${product}`; }

  private marginFor(ins: Instrument, product: Product, qty: number, price: number): number {
    const notional = Math.abs(qty) * price;
    if (ins.instrumentType === "EQ") return product === "MIS" ? notional * 0.2 : notional;
    if ((ins.instrumentType === "CE" || ins.instrumentType === "PE") && qty > 0) return notional; // option buyer pays premium
    return notional * 0.15; // futures / option writing (approximate)
  }

  async margins(): Promise<Margins> {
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
    return { available: round2(this.startingFunds + realised - used), used: round2(used) };
  }

  async orderMargin(req: OrderRequest, ltp: number): Promise<number> {
    const p = this.pos.get(this.key(req.instrument.tradingsymbol, req.product));
    const signed = req.side === "BUY" ? req.quantity : -req.quantity;
    if (p && Math.sign(p.quantity) !== Math.sign(signed) && Math.abs(signed) <= Math.abs(p.quantity)) return 0; // reducing
    return round2(this.marginFor(req.instrument, req.product, signed, req.price ?? ltp));
  }

  async positions(): Promise<Position[]> {
    const out: Position[] = [];
    for (const p of this.pos.values()) {
      const ltp = this.ltp(p.instrument.tradingsymbol) ?? p.averagePrice;
      const sl = this.orderList.find((o) => o.tradingsymbol === p.instrument.tradingsymbol && o.status === "TRIGGER_PENDING");
      const target = this.orderList.find((o) => o.tradingsymbol === p.instrument.tradingsymbol && o.status === "OPEN" && o.side !== (p.quantity > 0 ? "BUY" : "SELL"));
      out.push({
        tradingsymbol: p.instrument.tradingsymbol, exchange: p.instrument.exchange, product: p.product,
        quantity: p.quantity, averagePrice: round2(p.averagePrice), ltp,
        realised: round2(p.realised), unrealised: round2((ltp - p.averagePrice) * p.quantity),
        stopLoss: sl?.triggerPrice ?? null, target: target?.price ?? null,
      });
    }
    return out;
  }

  async orders(): Promise<Order[]> { return [...this.orderList].reverse(); }

  async findByTag(tag: string) { return this.orderList.find((o) => o.tag === tag); }

  async placeOrder(req: OrderRequest): Promise<Order> {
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
    if (margin > available + (order.status === "SUBMITTED" ? 0 : 0)) {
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
      positions: [...this.pos.values()].map((p) => ({ symbol: p.instrument.tradingsymbol, exchange: p.instrument.exchange, product: p.product, quantity: p.quantity, averagePrice: p.averagePrice, realised: p.realised })),
    };
  }

  /** Replaces the book with one loaded from the user's account (symbols unknown today, e.g. expired, are dropped). */
  importBook(book: PaperBook) {
    this.orderList = [];
    this.pos.clear();
    for (const o of [...book.orders].sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? ""))) {
      this.orderList.push({
        id: `PAPER-${++this.seq}`, tag: o.tag, tradingsymbol: o.symbol, exchange: o.exchange as Order["exchange"], side: o.side, quantity: o.quantity,
        filledQuantity: o.filledQuantity, averagePrice: o.averagePrice, price: o.price, triggerPrice: o.triggerPrice,
        orderType: o.orderType as Order["orderType"], product: o.product as Product, status: o.status as Order["status"], timestamp: o.createdAt ?? this.clock().toISOString(),
      });
    }
    for (const p of book.positions) {
      const ins = this.instrument(p.symbol);
      if (ins) this.pos.set(this.key(p.symbol, p.product as Product), { instrument: ins, product: p.product as Product, quantity: p.quantity, averagePrice: p.averagePrice, realised: p.realised });
    }
    this.emit();
  }

  /** Empties the book (Reset paper account). */
  reset() { this.orderList = []; this.pos.clear(); this.emit(); }

  /** Called on every price tick so resting limit and stop orders can fill. */
  onTick(symbol: string, ltp: number) {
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
    const p = this.pos.get(k) ?? { instrument: ins, product: o.product, quantity: 0, averagePrice: 0, realised: 0 };
    const signed = o.side === "BUY" ? qty : -qty;
    if (p.quantity === 0 || Math.sign(p.quantity) === Math.sign(signed)) {
      p.averagePrice = (p.averagePrice * Math.abs(p.quantity) + price * qty) / (Math.abs(p.quantity) + qty);
      p.quantity += signed;
    } else {
      const closing = Math.min(Math.abs(signed), Math.abs(p.quantity));
      p.realised += (price - p.averagePrice) * closing * Math.sign(p.quantity);
      p.quantity += signed;
      if (Math.abs(signed) > closing) p.averagePrice = price; // flipped
      if (p.quantity === 0) {
        p.averagePrice = 0;
        // A position that is closed no longer needs its stop loss.
        for (const other of this.orderList) {
          if (other.tradingsymbol === o.tradingsymbol && other.id !== o.id && (other.status === "TRIGGER_PENDING")) other.status = "CANCELLED";
        }
      }
    }
    this.pos.set(k, p);
  }
}
