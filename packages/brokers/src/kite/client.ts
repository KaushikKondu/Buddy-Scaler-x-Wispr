import dns from "node:dns";
import { KiteConnect, KiteTicker } from "kiteconnect";
import type { Connect, Ticker } from "kiteconnect";
import type { Exchange, Instrument, InstrumentType, Margins, Order, OrderRequest, OrderStatus, Position } from "@buddy/shared";
import { BrokerError, indianMarketOpen, type Broker, type MarketData, type OrderChanges } from "@buddy/broker";

// Prefer IPv4 so orders leave from the registered static IPv4 address.
dns.setDefaultResultOrder("ipv4first");

export function createKite(apiKey: string, accessToken?: string): Connect {
  const kc = new KiteConnect({ api_key: apiKey });
  if (accessToken) kc.setAccessToken(accessToken);
  return kc;
}

/** Next 06:00 IST, when Kite access tokens expire. */
export function nextKiteExpiry(now = new Date()): number {
  const ist = new Date(now.getTime() + 5.5 * 3600 * 1000);
  const six = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate(), 6, 0, 0) - 5.5 * 3600 * 1000;
  return six > now.getTime() ? six : six + 86400000;
}

function mapStatus(s: string, filled: number): OrderStatus {
  const u = s.toUpperCase();
  if (u === "COMPLETE") return "COMPLETE";
  if (u === "REJECTED") return "REJECTED";
  if (u === "CANCELLED") return "CANCELLED";
  if (u === "TRIGGER PENDING") return "TRIGGER_PENDING";
  if (u === "OPEN" && filled > 0) return "PARTIAL";
  if (u === "OPEN") return "OPEN";
  return "SUBMITTED";
}

function mapError(e: unknown): BrokerError {
  const err = e as { error_type?: string; message?: string; status?: number };
  const msg = err?.message ?? String(e);
  switch (err?.error_type) {
    case "TokenException": return new BrokerError("TOKEN", "Kite session expired. Please log in again.");
    case "MarginException": return new BrokerError("MARGIN", msg);
    case "HoldingException": return new BrokerError("HOLDING", msg);
    case "InputException": case "OrderException": return new BrokerError("INPUT", msg);
    case "NetworkException": return new BrokerError("NETWORK", msg);
  }
  if (err?.status === 429) return new BrokerError("RATE_LIMIT", "Kite rate limit hit; try again in a moment.");
  return new BrokerError("UNKNOWN", msg);
}

export class KiteMarket implements MarketData {
  readonly source = "kite" as const;
  private list: Instrument[] = [];
  private byToken = new Map<number, string>();
  private bySymbol = new Map<string, Instrument>();
  private prices = new Map<string, number>();
  private listeners: Array<(s: string, p: number) => void> = [];
  private ticker: Ticker | undefined;
  private subscribed = new Set<number>();
  private stopped = false;
  private retries = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  orderUpdate: ((o: unknown) => void) | undefined;

  constructor(private kc: Connect, private apiKey: string, private accessToken: string) {}

  async load() {
    const raw = await this.kc.getInstruments();
    const allowed = new Set(["NSE", "BSE", "NFO", "BFO", "MCX"]);
    this.list = raw.filter((r) => allowed.has(r.exchange) && ["EQ", "FUT", "CE", "PE"].includes(r.instrument_type)).map((r) => ({
      exchange: r.exchange as Exchange, tradingsymbol: r.tradingsymbol, name: r.name || r.tradingsymbol,
      instrumentType: r.instrument_type as InstrumentType,
      expiry: r.expiry ? new Date(r.expiry).toISOString().slice(0, 10) : null,
      strike: r.strike || null, lotSize: Number(r.lot_size) || 1, tickSize: Number(r.tick_size) || 0.05,
      instrumentToken: Number(r.instrument_token),
    }));
    for (const i of this.list) { this.bySymbol.set(i.tradingsymbol, i); this.byToken.set(i.instrumentToken, i.tradingsymbol); }
    const t = new KiteTicker({ api_key: this.apiKey, access_token: this.accessToken });
    // Never let kiteconnect reconnect by itself: once it gives up, or after our own disconnect(), its
    // attemptReconnection() calls process.exit(1) and takes the whole engine down. We reconnect here instead.
    t.autoReconnect(false);
    // "close" as well as "disconnect": the library ignores close events of sockets after its first one.
    t.on("close", () => this.reconnectLater());
    t.on("disconnect", () => this.reconnectLater());
    t.on("ticks", (ticks: Array<{ instrument_token: number; last_price: number }>) => {
      for (const tk of ticks) {
        const sym = this.byToken.get(tk.instrument_token);
        if (!sym) continue;
        this.prices.set(sym, tk.last_price);
        this.listeners.forEach((cb) => cb(sym, tk.last_price));
      }
    });
    t.on("order_update", (o: unknown) => this.orderUpdate?.(o));
    t.on("connect", () => { this.retries = 0; if (this.subscribed.size) { const tokens = [...this.subscribed]; t.subscribe(tokens); t.setMode("ltp", tokens); } });
    t.connect();
    this.ticker = t;
  }

  instruments() { return this.list; }
  ltp(symbol: string) { return this.prices.get(symbol); }
  async fetchLtp(symbols: string[]) {
    const keys = symbols.map((s) => this.bySymbol.get(s)).filter(Boolean).map((i) => `${i!.exchange}:${i!.tradingsymbol}`);
    if (!keys.length) return;
    const res = await this.kc.getLTP(keys) as Record<string, { last_price: number }>;
    for (const [k, v] of Object.entries(res)) this.prices.set(k.split(":")[1]!, v.last_price);
  }
  watch(symbols: string[]) {
    const tokens = symbols.map((s) => this.bySymbol.get(s)?.instrumentToken).filter((x): x is number => x !== undefined && !this.subscribed.has(x));
    if (!tokens.length) return;
    tokens.forEach((t) => this.subscribed.add(t));
    this.ticker?.subscribe(tokens);
    this.ticker?.setMode("ltp", tokens);
    void this.fetchLtp(symbols).catch(() => undefined);
  }
  onTick(cb: (s: string, p: number) => void) { this.listeners.push(cb); }
  isOpen(ins: Instrument, now?: Date) { return indianMarketOpen(ins, now); }
  /** Reconnects the price feed with back-off (1 s, 2 s, 4 s … up to 30 s) until it is back or stop() is called. */
  private reconnectLater() {
    if (this.stopped || this.retryTimer || !this.ticker) return;
    const delay = Math.min(30_000, 1000 * 2 ** Math.min(this.retries, 5));
    this.retries++;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      if (!this.stopped) this.ticker?.connect();
    }, delay);
    this.retryTimer.unref?.();
  }
  stop() {
    this.stopped = true;
    clearTimeout(this.retryTimer); this.retryTimer = undefined;
    this.ticker?.autoReconnect(false);
    this.ticker?.disconnect();
  }
}

export class KiteBroker implements Broker {
  readonly name = "KITE" as const;
  constructor(private kc: Connect, private instrument: (s: string) => Instrument | undefined) {}

  private toOrder(o: Awaited<ReturnType<Connect["getOrders"]>>[number]): Order {
    return {
      id: o.order_id, tag: (o as { tag?: string }).tag ?? "", tradingsymbol: o.tradingsymbol, exchange: o.exchange as Exchange,
      side: o.transaction_type as "BUY" | "SELL", quantity: o.quantity, filledQuantity: o.filled_quantity, averagePrice: o.average_price,
      price: o.price || null, triggerPrice: o.trigger_price || null, orderType: o.order_type as Order["orderType"], product: o.product as Order["product"],
      status: mapStatus(o.status, o.filled_quantity), statusMessage: o.status_message ?? undefined,
      timestamp: new Date(o.order_timestamp ?? Date.now()).toISOString(),
    };
  }

  async placeOrder(req: OrderRequest): Promise<Order> {
    try {
      const res = await this.kc.placeOrder("regular", {
        exchange: req.instrument.exchange, tradingsymbol: req.instrument.tradingsymbol, transaction_type: req.side,
        quantity: req.quantity, product: req.product, order_type: req.orderType, validity: "DAY",
        price: req.orderType === "LIMIT" || req.orderType === "SL" ? req.price ?? undefined : undefined,
        trigger_price: req.triggerPrice ?? undefined, tag: req.tag,
        ...(req.orderType === "MARKET" || req.orderType === "SL-M" ? { market_protection: -1 } : {}),
      } as Parameters<Connect["placeOrder"]>[1]);
      // Fire and return: no order-history round trip. The fill or rejection arrives over the Kite websocket
      // (order_update) and Buddy announces it then.
      return { id: res.order_id, tag: req.tag, tradingsymbol: req.instrument.tradingsymbol, exchange: req.instrument.exchange, side: req.side, quantity: req.quantity, filledQuantity: 0, averagePrice: 0, price: req.price, triggerPrice: req.triggerPrice, orderType: req.orderType, product: req.product, status: "SUBMITTED", timestamp: new Date().toISOString() };
    } catch (e) { throw mapError(e); }
  }

  async modifyOrder(orderId: string, changes: OrderChanges, known?: Order): Promise<Order> {
    try {
      await this.kc.modifyOrder("regular", orderId, {
        quantity: changes.quantity, price: changes.price, trigger_price: changes.triggerPrice,
        ...(changes.orderType === "MARKET" ? { order_type: "MARKET", market_protection: -1 } : {}),
      } as Parameters<Connect["modifyOrder"]>[2]);
      // A market conversion is answered at once, like a new order: its fill arrives over the order updates.
      if (changes.orderType === "MARKET" && known) return { ...known, orderType: "MARKET", price: null, triggerPrice: null, status: "SUBMITTED" };
      const h = await this.kc.getOrderHistory(orderId);
      return this.toOrder(h[h.length - 1]!);
    } catch (e) { throw mapError(e); }
  }

  async cancelOrder(orderId: string): Promise<Order> {
    try {
      await this.kc.cancelOrder("regular", orderId);
      const h = await this.kc.getOrderHistory(orderId);
      return this.toOrder(h[h.length - 1]!);
    } catch (e) { throw mapError(e); }
  }

  async orders() {
    try { return (await this.kc.getOrders()).map((o) => this.toOrder(o)).reverse(); } catch (e) { throw mapError(e); }
  }

  async positions(): Promise<Position[]> {
    try {
      const { net } = await this.kc.getPositions();
      const orders = await this.orders();
      return net.map((p) => {
        const sl = orders.find((o) => o.tradingsymbol === p.tradingsymbol && o.status === "TRIGGER_PENDING");
        return {
          tradingsymbol: p.tradingsymbol, exchange: p.exchange as Exchange, product: p.product as Position["product"], quantity: p.quantity,
          averagePrice: p.average_price, ltp: p.last_price, realised: p.realised, unrealised: p.unrealised,
          dayPnl: p.m2m, // today's P&L: an overnight position counts from yesterday's close
          stopLoss: sl?.triggerPrice ?? null, target: null,
        };
      });
    } catch (e) { throw mapError(e); }
  }

  async margins(): Promise<Margins> {
    try {
      const m = await this.kc.getMargins();
      const eq = m.equity as unknown as { net: number; utilised: { debits: number } } | undefined;
      return { available: eq?.net ?? 0, used: eq?.utilised?.debits ?? 0 };
    } catch (e) { throw mapError(e); }
  }

  async orderMargin(req: OrderRequest, ltp: number): Promise<number> {
    try {
      const res = await this.kc.orderMargins([{
        exchange: req.instrument.exchange, tradingsymbol: req.instrument.tradingsymbol, transaction_type: req.side, variety: "regular",
        product: req.product, order_type: req.orderType, quantity: req.quantity, price: req.price ?? ltp, trigger_price: req.triggerPrice ?? 0,
      } as unknown as Parameters<Connect["orderMargins"]>[0][number]]);
      return (res[0] as unknown as { total: number })?.total ?? 0;
    } catch (e) { throw mapError(e); }
  }

  async findByTag(tag: string) { return (await this.orders()).find((o) => o.tag === tag); }
}
