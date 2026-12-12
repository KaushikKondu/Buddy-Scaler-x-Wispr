import { describe, expect, it } from "vitest";
import type { Instrument, OrderRequest, RiskSettings } from "@buddy/shared";
import { evaluateRisk, roundToTick } from "@buddy/risk";
import { MockBroker, OrderRateLimiter, PaperBroker, rateLimited } from "@buddy/broker";

const NIFTY_CE: Instrument = { exchange: "NFO", tradingsymbol: "NIFTYTESTCE", name: "NIFTY", instrumentType: "CE", expiry: "2099-01-01", strike: 24000, lotSize: 75, tickSize: 0.05, instrumentToken: 1 };
const RELIANCE: Instrument = { exchange: "NSE", tradingsymbol: "RELIANCE", name: "RELIANCE INDUSTRIES", instrumentType: "EQ", expiry: null, strike: null, lotSize: 1, tickSize: 0.05, instrumentToken: 2 };
const LIMITS: RiskSettings = { maxOrderValue: 200000, maxQuantity: 2000, maxLots: 5, maxLossPerTrade: 5000, dailyLossLimit: 10000, maxOpenPositions: 3, maxMarginUtilisation: 0.9, restrictedSymbols: [], allowShorting: false };
const req = (o: Partial<OrderRequest> = {}): OrderRequest => ({ instrument: NIFTY_CE, side: "BUY", quantity: 75, lots: 1, product: "MIS", orderType: "MARKET", price: null, triggerPrice: null, tag: "T1", ...o });
const base = { ltp: 100, settings: LIMITS, positions: [], margins: { available: 1_000_000, used: 0 }, requiredMargin: 7500, realisedToday: 0, unrealisedToday: 0, killSwitch: false, marketOpen: true };
const longPos = { tradingsymbol: "NIFTYTESTCE", exchange: "NFO" as const, product: "MIS" as const, quantity: 900, averagePrice: 100, ltp: 100, realised: 0, unrealised: 0, stopLoss: null, target: null };

describe("risk engine", () => {
  it("executes a clear order within limits", () => {
    expect(evaluateRisk({ ...base, order: req() }).verdict).toBe("EXECUTE");
  });
  it("executes a large order straight away when it is inside every limit (no confirmation step)", () => {
    const d = evaluateRisk({ ...base, order: req({ quantity: 750, lots: 10 }), settings: { ...LIMITS, maxLots: 20 } });
    expect(d.verdict).toBe("EXECUTE");
  });
  it("blocks a hard limit", () => {
    const d = evaluateRisk({ ...base, order: req({ quantity: 750, lots: 10 }) });
    expect(d.verdict).toBe("BLOCK");
    expect(d.reasons.join(" ")).toContain("10 lots is above your limit of 5 lots");
  });
  it("blocks when no risk limits are configured", () => {
    expect(evaluateRisk({ ...base, settings: null, order: req() }).verdict).toBe("BLOCK");
  });
  it("blocks selling what you don't hold", () => {
    const d = evaluateRisk({ ...base, order: req({ side: "SELL" }) });
    expect(d.verdict).toBe("BLOCK");
    expect(d.reasons[0]).toContain("don't hold");
  });
  it("blocks on kill switch, closed market and daily loss", () => {
    expect(evaluateRisk({ ...base, killSwitch: true, order: req() }).verdict).toBe("BLOCK");
    expect(evaluateRisk({ ...base, marketOpen: false, order: req() }).verdict).toBe("BLOCK");
    expect(evaluateRisk({ ...base, realisedToday: -10000, order: req() }).verdict).toBe("BLOCK");
  });
  it("never blocks closing a position: kill switch, size limits and daily loss limit don't apply to a square-off", () => {
    const exit = req({ side: "SELL", quantity: 900, lots: 12 });
    const d = evaluateRisk({ ...base, positions: [longPos], killSwitch: true, realisedToday: -50000, requiredMargin: 0, order: exit });
    expect(d.verdict).toBe("EXECUTE");
    // ...but selling more than you hold is still a new (short) position and is checked
    expect(evaluateRisk({ ...base, positions: [longPos], order: req({ side: "SELL", quantity: 975, lots: 13 }) }).verdict).toBe("BLOCK");
  });
  it("is deterministic", () => {
    const a = evaluateRisk({ ...base, order: req() });
    const b = evaluateRisk({ ...base, order: req() });
    expect(a).toEqual(b);
  });
  it("rounds prices to tick toward the less aggressive side", () => {
    expect(roundToTick(100.07, 0.05, "BUY")).toBe(100.05);
    expect(roundToTick(100.07, 0.05, "SELL")).toBe(100.1);
  });
});

describe("paper broker", () => {
  const prices: Record<string, number> = { NIFTYTESTCE: 100, RELIANCE: 1400 };
  const make = () => new PaperBroker((s) => prices[s], (s) => (s === "RELIANCE" ? RELIANCE : s === "NIFTYTESTCE" ? NIFTY_CE : undefined), 1_000_000);

  it("fills market orders at LTP and tracks P&L", async () => {
    const b = make();
    const o = await b.placeOrder(req({ tag: "A" }));
    expect(o.status).toBe("COMPLETE");
    expect(o.averagePrice).toBe(100);
    prices.NIFTYTESTCE = 110;
    const [p] = await b.positions();
    expect(p).toMatchObject({ quantity: 75, unrealised: 750 });
    prices.NIFTYTESTCE = 100;
  });
  it("is idempotent on the same tag (no duplicate orders)", async () => {
    const b = make();
    await b.placeOrder(req({ tag: "DUP" }));
    await b.placeOrder(req({ tag: "DUP" }));
    expect((await b.orders()).length).toBe(1);
    expect((await b.positions())[0]!.quantity).toBe(75);
  });
  it("rests limit orders until price crosses, and supports modify", async () => {
    const b = make();
    const o = await b.placeOrder(req({ tag: "L", orderType: "LIMIT", price: 90 }));
    expect(o.status).toBe("OPEN");
    const m = await b.modifyOrder(o.id, { quantity: 150 });
    expect(m.quantity).toBe(150);
    b.onTick("NIFTYTESTCE", 89);
    expect((await b.orders())[0]!.status).toBe("COMPLETE");
  });
  it("triggers stop-loss orders", async () => {
    const b = make();
    await b.placeOrder(req({ tag: "B" }));
    const sl = await b.placeOrder(req({ tag: "S", side: "SELL", orderType: "SL-M", triggerPrice: 95 }));
    expect(sl.status).toBe("TRIGGER_PENDING");
    expect((await b.positions())[0]!.stopLoss).toBe(95);
    prices.NIFTYTESTCE = 94;
    b.onTick("NIFTYTESTCE", 94);
    const [p] = await b.positions();
    expect(p!.quantity).toBe(0);
    expect(p!.realised).toBe(-450);
    prices.NIFTYTESTCE = 100;
  });
  it("rejects orders beyond available funds", async () => {
    const b = new PaperBroker((s) => prices[s], () => RELIANCE, 1000);
    const o = await b.placeOrder(req({ instrument: RELIANCE, quantity: 10, lots: null, product: "CNC", tag: "R" }));
    expect(o.status).toBe("REJECTED");
  });
});

describe("order rate limit (Kite: 10 orders/second per API key)", () => {
  /** A fake clock: sleep() advances time instantly, so the limiter runs without real waits. */
  const fakeClock = () => {
    let t = 1_000_000;
    return { now: () => t, sleep: async (ms: number) => { t += Math.max(ms, 1); } };
  };
  const maxInAnySecond = (times: number[]) => Math.max(...times.map((t0) => times.filter((t) => t >= t0 && t - t0 < 1000).length));

  it("never lets more than 8 orders out in any rolling second, and keeps their order", async () => {
    const c = fakeClock();
    const limiter = new OrderRateLimiter(8, 1000, c.now, c.sleep);
    const sentAt: number[] = []; const seq: number[] = [];
    await Promise.all(Array.from({ length: 20 }, (_, i) => limiter.acquire().then(() => { sentAt.push(c.now()); seq.push(i); })));
    expect(sentAt).toHaveLength(20);
    expect(maxInAnySecond(sentAt)).toBeLessThanOrEqual(8);
    expect(seq).toEqual([...seq].sort((a, b) => a - b));
  });

  it("place, modify and cancel share one limit; reads are not limited", async () => {
    const c = fakeClock();
    const mock = new MockBroker("fill");
    const b = rateLimited(mock, new OrderRateLimiter(8, 1000, c.now, c.sleep));
    const sentAt: number[] = [];
    const placed = await Promise.all(Array.from({ length: 6 }, (_, i) => b.placeOrder(req({ tag: `R${i}` })).then((o) => { sentAt.push(c.now()); return o; })));
    await Promise.all(placed.slice(0, 3).map((o) => b.cancelOrder(o.id).then(() => sentAt.push(c.now()))));
    expect(maxInAnySecond(sentAt)).toBeLessThanOrEqual(8);
    expect(sentAt.length).toBe(9);
    const before = c.now();
    for (let i = 0; i < 20; i++) await b.orders();
    expect(c.now()).toBe(before);
    expect(b.name).toBe("MOCK");
    expect(await b.findByTag("R0")).toBeDefined();
  });

  it("an order whose send timed out but did go through is found by its tag, not resent", async () => {
    const mock = new MockBroker("timeout-but-placed");
    const b = rateLimited(mock, new OrderRateLimiter());
    await expect(b.placeOrder(req({ tag: "TBP1" }))).rejects.toThrow(/Timed out/);
    expect(await b.findByTag("TBP1")).toMatchObject({ tag: "TBP1" });
    expect(mock.calls).toBe(1);
  });
});

describe("paper broker: each trading day starts fresh, like a real account", () => {
  // IST wall-clock time on a given date, as a Date. 2026-12-09 is a Wednesday.
  const ist = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+05:30`);
  const setup = (start: Date, funds = 1_000_000) => {
    let now = start;
    const prices: Record<string, number> = { NIFTYTESTCE: 100, RELIANCE: 1400 };
    const b = new PaperBroker((s) => prices[s], (s) => (s === "RELIANCE" ? RELIANCE : s === "NIFTYTESTCE" ? NIFTY_CE : undefined), funds, () => now);
    return { b, prices, at: (d: Date) => { now = d; } };
  };
  const pnl = async (b: PaperBroker) => (await b.positions()).reduce((a, p) => a + (p.dayPnl ?? 0), 0);

  it("a new day empties the order book, zeroes today's P&L and keeps booked P&L in the funds", async () => {
    const { b, prices, at } = setup(ist("2026-12-09", "10:00"));
    await b.placeOrder(req({ tag: "B", product: "NRML" }));
    prices.NIFTYTESTCE = 120;
    await b.placeOrder(req({ tag: "S", side: "SELL", product: "NRML" })); // +1,500 booked
    await b.placeOrder(req({ tag: "L", orderType: "LIMIT", price: 50, product: "NRML" })); // still pending at the close
    expect(await pnl(b)).toBe(1500);
    expect((await b.orders()).length).toBe(3);

    at(ist("2026-12-10", "09:30"));
    expect(await b.orders()).toEqual([]); // the pending limit lapsed with the old day
    expect(await b.positions()).toEqual([]); // the closed position is gone
    expect(await pnl(b)).toBe(0);
    expect((await b.margins()).available).toBe(1_001_500); // ₹10L + yesterday's ₹1,500
  });

  it("night practice belongs to the evening's session; the day turns at 09:00 IST", async () => {
    const { b, at } = setup(ist("2026-12-09", "22:00"));
    await b.placeOrder(req({ tag: "N1", product: "NRML" }));
    at(ist("2026-12-10", "02:30"));
    await b.placeOrder(req({ tag: "N2", product: "NRML" }));
    expect((await b.orders()).length).toBe(2); // still the same session after midnight
    at(ist("2026-12-10", "09:00"));
    expect((await b.orders()).length).toBe(0);
  });

  it("an overnight position counts today's P&L from yesterday's close, and funds stay exact", async () => {
    const { b, prices, at } = setup(ist("2026-12-09", "10:00"));
    await b.placeOrder(req({ tag: "B", product: "NRML" })); // long 75 @ 100
    prices.NIFTYTESTCE = 110; // the close
    at(ist("2026-12-10", "09:15"));
    expect(await pnl(b)).toBe(0); // yesterday's +750 isn't today's
    prices.NIFTYTESTCE = 104;
    expect(await pnl(b)).toBe(-450); // down 6 from the close
    const [p] = await b.positions();
    expect(p).toMatchObject({ averagePrice: 100, quantity: 75 }); // entry price unchanged
    await b.placeOrder(req({ tag: "S", side: "SELL", product: "NRML" }));
    expect(await pnl(b)).toBe(-450);
    at(ist("2026-12-11", "09:15"));
    expect((await b.margins()).available).toBe(1_000_300); // bought 100, sold 104: +300 overall
  });

  it("squares off intraday positions at 15:20 with an order in the book, but not ones opened after it", async () => {
    const { b, prices, at } = setup(ist("2026-12-09", "11:00"));
    await b.placeOrder(req({ tag: "M", product: "MIS" }));
    await b.placeOrder(req({ tag: "SL", side: "SELL", orderType: "SL-M", triggerPrice: 80, product: "MIS" }));
    prices.NIFTYTESTCE = 108;
    at(ist("2026-12-09", "15:19"));
    expect((await b.positions())[0]!.quantity).toBe(75);
    at(ist("2026-12-09", "15:20"));
    const [p] = await b.positions();
    expect(p).toMatchObject({ quantity: 0, realised: 600 });
    const orders = await b.orders();
    expect(orders[0]).toMatchObject({ side: "SELL", quantity: 75, status: "COMPLETE", statusMessage: "Auto square-off (intraday)" });
    expect(orders.find((o) => o.tag === "SL")!.status).toBe("CANCELLED");

    at(ist("2026-12-09", "21:00")); // practising at night on demo prices
    await b.placeOrder(req({ tag: "N", product: "MIS" }));
    at(ist("2026-12-09", "23:00"));
    expect((await b.positions()).find((x) => x.quantity !== 0)).toBeTruthy(); // left open tonight
    at(ist("2026-12-10", "09:00"));
    expect((await b.positions()).filter((x) => x.quantity !== 0)).toEqual([]); // closed when the new day starts
  });

  it("keeps the running day through a save and load, and rolls a book saved on an earlier day", async () => {
    const first = setup(ist("2026-12-09", "10:00"));
    await first.b.placeOrder(req({ tag: "B", product: "NRML" }));
    first.prices.NIFTYTESTCE = 120;
    await first.b.placeOrder(req({ tag: "S", side: "SELL", product: "NRML" }));
    const book = first.b.exportBook();
    expect(book).toMatchObject({ day: "2026-12-09", carried: 0 });

    const same = setup(ist("2026-12-09", "14:00"));
    same.b.importBook(book);
    expect((await same.b.orders()).length).toBe(2); // same day: nothing lost

    const next = setup(ist("2026-12-10", "10:00"));
    next.b.importBook(book);
    expect(await next.b.orders()).toEqual([]);
    expect(next.b.exportBook()).toMatchObject({ day: "2026-12-10", carried: 1500 });

    // A book saved before days were tracked (no day, no carried) belongs to the day of its last order.
    const old = setup(ist("2026-12-10", "10:00"));
    old.b.importBook({ orders: book.orders, positions: book.positions });
    expect(await old.b.orders()).toEqual([]);
    expect((await old.b.margins()).available).toBe(1_001_500);
  });

  it("the daily loss limit uses today's P&L when the broker gives it", () => {
    const yesterdayLoss = { ...longPos, product: "NRML" as const, unrealised: -20000, dayPnl: -500 };
    expect(evaluateRisk({ ...base, positions: [yesterdayLoss], unrealisedToday: -20000, dayPnl: -500, order: req() }).verdict).toBe("EXECUTE");
    expect(evaluateRisk({ ...base, positions: [yesterdayLoss], dayPnl: -12000, order: req() }).verdict).toBe("BLOCK");
  });
});
