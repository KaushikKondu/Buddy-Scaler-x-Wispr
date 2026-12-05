import type { Broker } from "./types.js";

/**
 * Sliding-window limit on orders sent to the broker. Kite rejects more than 10 order requests a second
 * per API key (HTTP 429), which is also SEBI's threshold for retail API orders without an algo ID.
 * Default: 8 in any rolling second, so place + modify + cancel together keep a safety margin.
 * Callers simply await `acquire()`: extra sends wait their turn instead of failing.
 */
export class OrderRateLimiter {
  private sent: number[] = [];
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private max = 8,
    private windowMs = 1000,
    private now: () => number = Date.now,
    private sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  /** Resolves when one more order may be sent. Calls are served strictly in order. */
  acquire(): Promise<void> {
    const turn = this.queue.then(() => this.waitForSlot());
    this.queue = turn.catch(() => undefined);
    return turn;
  }

  private async waitForSlot(): Promise<void> {
    for (;;) {
      const t = this.now();
      this.sent = this.sent.filter((s) => t - s < this.windowMs);
      if (this.sent.length < this.max) { this.sent.push(t); return; }
      await this.sleep(this.sent[0]! + this.windowMs - t);
    }
  }
}

/** The same broker, with every order-changing call (place, modify, cancel) passing through one limiter. */
export function rateLimited<B extends Broker>(broker: B, limiter: OrderRateLimiter): B {
  return new Proxy(broker, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (prop === "placeOrder" || prop === "modifyOrder" || prop === "cancelOrder") {
        return async (...args: unknown[]) => { await limiter.acquire(); return (value as (...a: unknown[]) => unknown).apply(target, args); };
      }
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
