import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A stand-in for kiteconnect's KiteTicker. The real one calls process.exit(1) from its own reconnect logic
// (after disconnect(), or once its retries run out), which killed the desktop engine on "Remove" / logout.
const tickers: FakeTicker[] = [];
class FakeTicker {
  handlers = new Map<string, Array<(...a: unknown[]) => void>>();
  autoReconnectCalls: unknown[][] = [];
  connects = 0;
  disconnects = 0;
  constructor() { tickers.push(this); }
  autoReconnect(...a: unknown[]) { this.autoReconnectCalls.push(a); }
  on(ev: string, cb: (...a: unknown[]) => void) { this.handlers.set(ev, [...(this.handlers.get(ev) ?? []), cb]); }
  emit(ev: string) { (this.handlers.get(ev) ?? []).forEach((cb) => cb()); }
  connect() { this.connects++; }
  disconnect() { this.disconnects++; }
  subscribe() {}
  setMode() {}
}
// kiteconnect is installed only under packages/brokers, so mock it by that path.
vi.mock("../packages/brokers/node_modules/kiteconnect", () => ({ KiteConnect: class {}, KiteTicker: FakeTicker }));

const { KiteMarket } = await import("../packages/brokers/src/kite/client.js");

async function started() {
  const m = new KiteMarket({ getInstruments: async () => [] } as never, "key", "token");
  await m.load();
  return { m, t: tickers.at(-1)! };
}

describe("KiteMarket price feed", () => {
  beforeEach(() => { vi.useFakeTimers(); tickers.length = 0; });
  afterEach(() => vi.useRealTimers());

  it("never turns on kiteconnect's own reconnect (it ends in process.exit)", async () => {
    const { m, t } = await started();
    m.stop();
    expect(t.autoReconnectCalls.length).toBeGreaterThan(0);
    expect(t.autoReconnectCalls.every((a) => a[0] === false)).toBe(true);
  });

  it("reconnects a dropped feed itself, with back-off", async () => {
    const { m, t } = await started();
    expect(t.connects).toBe(1);
    t.emit("close"); t.emit("disconnect"); // one drop fires both: one retry, not two
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.connects).toBe(2);
    t.emit("disconnect");
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.connects).toBe(2); // second try waits 2 s
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.connects).toBe(3);
    m.stop();
  });

  it("after stop(), a late close or read timeout never reconnects", async () => {
    const { m, t } = await started();
    t.emit("disconnect"); // a retry is pending…
    m.stop();             // …and stop cancels it
    expect(t.disconnects).toBe(1);
    t.emit("close"); t.emit("disconnect"); // the library's read timer fires after disconnect()
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.connects).toBe(1);
  });
});
