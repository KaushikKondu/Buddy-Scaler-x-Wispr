import type { Margins, Order, OrderRequest, Position } from "@buddy/shared";

export interface OrderChanges {
  quantity?: number;
  price?: number;
  triggerPrice?: number;
}

/** Every execution target (paper, Kite, test mock) implements this; nothing else may place orders. */
export interface Broker {
  readonly name: "PAPER" | "KITE" | "MOCK";
  placeOrder(req: OrderRequest): Promise<Order>;
  modifyOrder(orderId: string, changes: OrderChanges): Promise<Order>;
  cancelOrder(orderId: string): Promise<Order>;
  orders(): Promise<Order[]>;
  positions(): Promise<Position[]>;
  margins(): Promise<Margins>;
  /** Margin this order would block, given current positions. */
  orderMargin(req: OrderRequest, ltp: number): Promise<number>;
  /** Find an order by our idempotency tag (used to reconcile uncertain outcomes). */
  findByTag(tag: string): Promise<Order | undefined>;
}

export class BrokerError extends Error {
  constructor(public code: "MARGIN" | "HOLDING" | "INPUT" | "TOKEN" | "NETWORK" | "RATE_LIMIT" | "UNKNOWN", message: string) {
    super(message);
  }
}
