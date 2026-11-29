import type { Margins, Order, OrderRequest, Position } from "@buddy/shared";
import { BrokerError, type Broker, type OrderChanges } from "./types.js";

export type MockScript = "fill" | "partial" | "reject" | "timeout" | "timeout-but-placed";

/** Scripted broker for automated tests. Never talks to a network. */
export class MockBroker implements Broker {
  readonly name = "MOCK" as const;
  placed: Order[] = [];
  calls = 0;
  constructor(public script: MockScript = "fill", public margin: Margins = { available: 1_000_000, used: 0 }, public held: Position[] = []) {}

  async placeOrder(req: OrderRequest): Promise<Order> {
    this.calls++;
    const base: Order = {
      id: `MOCK-${this.calls}`, tag: req.tag, tradingsymbol: req.instrument.tradingsymbol, exchange: req.instrument.exchange,
      side: req.side, quantity: req.quantity, filledQuantity: 0, averagePrice: 0, price: req.price, triggerPrice: req.triggerPrice,
      orderType: req.orderType, product: req.product, status: "COMPLETE", timestamp: new Date(0).toISOString(),
    };
    switch (this.script) {
      case "fill": base.filledQuantity = req.quantity; base.averagePrice = req.price ?? 100; break;
      case "partial": base.status = "PARTIAL"; base.filledQuantity = Math.floor(req.quantity / 2); base.averagePrice = req.price ?? 100; break;
      case "reject": base.status = "REJECTED"; base.statusMessage = "Insufficient funds"; break;
      case "timeout": throw new BrokerError("NETWORK", "Timed out");
      case "timeout-but-placed": base.filledQuantity = req.quantity; this.placed.push(base); throw new BrokerError("NETWORK", "Timed out");
    }
    this.placed.push(base);
    return base;
  }
  async modifyOrder(orderId: string, changes: OrderChanges) {
    const o = this.placed.find((x) => x.id === orderId);
    if (!o) throw new BrokerError("INPUT", "not found");
    Object.assign(o, changes);
    return o;
  }
  async cancelOrder(orderId: string) {
    const o = this.placed.find((x) => x.id === orderId);
    if (!o) throw new BrokerError("INPUT", "not found");
    o.status = "CANCELLED";
    return o;
  }
  async orders() { return this.placed; }
  async positions() { return this.held; }
  async margins() { return this.margin; }
  async orderMargin(req: OrderRequest, ltp: number) { return (req.price ?? ltp) * req.quantity; }
  async findByTag(tag: string) { return this.placed.find((o) => o.tag === tag); }
}
