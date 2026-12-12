import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Order, OrderRequest, ServerMessage } from "@buddy/shared";
import { InstrumentResolver } from "@buddy/nlu";
import { DEMO_RISK } from "@buddy/risk";
import type { Broker } from "@buddy/broker";
import { buildApp } from "../apps/server/src/app.js";
import { loadConfig } from "../apps/server/src/config.js";
import { Conversation } from "../apps/server/src/conversation.js";
import { DemoMarket } from "../apps/server/src/market/demo.js";
import { CloudWhisper } from "../apps/server/src/speech/cloud.js";

let dir: string;
let ctx: Awaited<ReturnType<typeof buildApp>>;
const say = async (text: string) => ((await ctx.app.inject({ method: "POST", url: "/api/command", payload: { text } })).json() as { replies: string[] }).replies.join(" | ");
const state = async () => (await ctx.app.inject({ url: "/api/state" })).json();

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "buddy-"));
  ctx = await buildApp({ config: loadConfig({ BUDDY_DATA_DIR: dir } as NodeJS.ProcessEnv), tickMs: 0, whisperHealth: false });
  await ctx.app.inject({ method: "POST", url: "/api/risk", payload: DEMO_RISK });
});
afterEach(async () => { await ctx.app.close(); rmSync(dir, { recursive: true, force: true }); });

describe("square off and sell off happen at once", () => {
  it("'sell my nifty call' sells the whole position without asking anything", async () => {
    await say("buy 2 lots nifty 24000 ce");
    const r = await say("sell my nifty call");
    expect(r).toMatch(/^Done\. Sold 150 NIFTY 24000 CE/);
    expect((await state()).positions[0].quantity).toBe(0);
  });
  it("'sell it off', 'square off' and 'book profit' all exit straight away", async () => {
    await say("buy 1 lot nifty 24000 ce");
    expect(await say("sell it off")).toMatch(/Sold 75/);
    await say("buy 10 shares reliance");
    expect(await say("square off reliance")).toMatch(/Sold 10 RELIANCE/);
    await say("buy 10 shares reliance");
    expect(await say("book profit")).toMatch(/Sold 10 RELIANCE/);
  });
  it("'sell 1 lot' of a held position exits just that much", async () => {
    await say("buy 3 lots nifty 24000 ce");
    expect(await say("sell 1 lot nifty call")).toMatch(/Sold 75/);
    expect((await state()).positions[0].quantity).toBe(150);
  });
  it("'square off all' closes every open position together", async () => {
    await say("buy 1 lot nifty 24000 ce");
    await say("buy 10 shares reliance");
    expect(await say("square off all")).toMatch(/Squaring off 2 positions at market/);
    expect((await state()).positions.every((p: { quantity: number }) => p.quantity === 0)).toBe(true);
  });
  it("the kill switch stops new orders but never stops a square-off", async () => {
    await say("buy 10 shares reliance");
    await say("stop trading");
    expect(await say("buy 10 shares reliance")).toMatch(/kill switch/);
    expect(await say("sab nikal do")).toMatch(/Squaring off 1 position/);
  });
  it("selling something you don't hold is still blocked (no naked shorts)", async () => {
    expect(await say("sell 10 shares reliance")).toMatch(/don't hold RELIANCE/);
  });
});

describe("timing", () => {
  it("every reply carries how long it took (speech-to-text plus processing)", async () => {
    const got: ServerMessage[] = [];
    const d = (ctx.conversation as unknown as { d: { send: (m: ServerMessage) => void } }).d;
    const orig = d.send;
    d.send = (m) => { got.push(m); orig(m); };
    await ctx.conversation.handle("buy 1 lot nifty 24000 ce", { sttMs: 420, voice: true });
    d.send = orig;
    const reply = got.find((m): m is Extract<ServerMessage, { type: "reply" }> => m.type === "reply");
    expect(reply?.text).toMatch(/Bought 75/);
    expect(reply?.timing?.sttMs).toBe(420);
    expect(reply?.timing?.totalMs).toBeGreaterThanOrEqual(420);
  });
});

describe("fast path against a live-style broker", () => {
  // A broker like Kite: placing returns at once with SUBMITTED; the fill arrives later as an order update.
  // Reading positions, margins or orders from it during an order would cost an API round trip, so it throws.
  function setup() {
    const market = new DemoMarket(undefined, 42, 0);
    const resolver = new InstrumentResolver(market.instruments());
    const sent: OrderRequest[] = [];
    const replies: string[] = [];
    const nope = () => { throw new Error("no broker reads on the order path"); };
    const broker: Broker = {
      name: "KITE",
      placeOrder: async (req) => { sent.push(req); return { id: "K1", tag: req.tag, tradingsymbol: req.instrument.tradingsymbol, exchange: req.instrument.exchange, side: req.side, quantity: req.quantity, filledQuantity: 0, averagePrice: 0, price: null, triggerPrice: null, orderType: req.orderType, product: req.product, status: "SUBMITTED", timestamp: new Date().toISOString() }; },
      modifyOrder: nope, cancelOrder: nope, orders: nope, positions: nope, margins: nope, orderMargin: nope, findByTag: async () => undefined,
    };
    const conv = new Conversation({
      resolver: () => resolver, market: () => market, broker: () => broker, mode: () => "PAPER", liveGate: async () => null,
      risk: () => DEMO_RISK, killSwitch: { get: () => false, set: () => undefined },
      claude: { ready: false, parse: async () => null },
      send: (m) => { if (m.type === "reply") replies.push(m.text); }, refresh: async () => undefined, audit: () => undefined,
      snapshot: async () => ({ positions: [], orders: [], margins: { available: 1_000_000, used: 0 } }),
      prefs: { get: () => ({}), set: () => undefined }, setRisk: async () => undefined,
    });
    return { conv, sent, replies, market };
  }

  it("places an option buy with one broker call and announces the fill when it arrives", async () => {
    const { conv, sent, replies } = setup();
    await conv.handle("Nifty ka 24000 CE ke 2 lots le lo");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ side: "BUY", quantity: 150, product: "MIS", orderType: "MARKET" });
    expect(replies.at(-1)).toMatch(/^Order sent: buying 2 lots of NIFTY 24000 CE/);
    const filled: Order = { id: "K1", tag: sent[0]!.tag, tradingsymbol: sent[0]!.instrument.tradingsymbol, exchange: "NFO", side: "BUY", quantity: 150, filledQuantity: 150, averagePrice: 182.5, price: null, triggerPrice: null, orderType: "MARKET", product: "MIS", status: "COMPLETE", timestamp: new Date().toISOString() };
    conv.observeOrders([filled]);
    expect(replies.at(-1)).toMatch(/^Filled\. Bought 150 NIFTY 24000 CE .* at ₹182\.50/);
    conv.observeOrders([filled]);
    expect(replies.filter((r) => r.startsWith("Filled"))).toHaveLength(1); // announced once
  });

  it("announces a rejection from the exchange", async () => {
    const { conv, sent, replies } = setup();
    await conv.handle("buy 1 lot nifty 24000 put");
    conv.observeOrders([{ id: "K1", tag: sent[0]!.tag, tradingsymbol: sent[0]!.instrument.tradingsymbol, exchange: "NFO", side: "BUY", quantity: 75, filledQuantity: 0, averagePrice: 0, price: null, triggerPrice: null, orderType: "MARKET", product: "MIS", status: "REJECTED", statusMessage: "Insufficient funds", timestamp: new Date().toISOString() }]);
    expect(replies.at(-1)).toMatch(/rejected: Insufficient funds/);
  });
});

describe("cloud speech-to-text (OpenAI-compatible)", () => {
  let server: Server;
  let status = 200;
  let calls = 0;
  let seen: { auth?: string; url?: string } = {};
  beforeEach(async () => {
    calls = 0; status = 200;
    server = createServer((req, res) => {
      calls++;
      seen = { auth: req.headers.authorization, url: req.url };
      req.resume();
      req.on("end", () => {
        res.statusCode = status;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(status === 200 ? { text: "Nifty 24000 CE 2 lots le lo", segments: [{ text: "Nifty 24000 CE 2 lots le lo", avg_logprob: -0.2, no_speech_prob: 0.01 }] } : { error: "nope" }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  });
  afterEach(() => new Promise<void>((r) => server.close(() => r())));
  const url = () => `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  const wav = Buffer.from("RIFF0000WAVEfmt ");

  it("is skipped when no key is set (local whisper is used)", async () => {
    const c = new CloudWhisper(() => undefined, { baseUrl: url(), model: "whisper-1" });
    expect(c.ready).toBe(false);
    expect(await c.transcribe(wav)).toBeNull();
    expect(calls).toBe(0);
  });
  it("transcribes through the API when a key is set", async () => {
    const c = new CloudWhisper(() => "sk-test", { baseUrl: url(), model: "whisper-1" });
    const t = await c.transcribe(wav);
    expect(t).toMatchObject({ ok: true, text: "Nifty 24000 CE 2 lots le lo" });
    expect(seen).toMatchObject({ auth: "Bearer sk-test", url: "/v1/audio/transcriptions" });
  });
  it("falls back (returns null) on an auth error and stops calling with that key", async () => {
    status = 401;
    const c = new CloudWhisper(() => "sk-bad", { baseUrl: url(), model: "whisper-1" });
    expect(await c.transcribe(wav)).toBeNull();
    expect(await c.transcribe(wav)).toBeNull();
    expect(calls).toBe(1);
  });
  it("health reports the cloud speech key as a status, not an error", async () => {
    const h = (await ctx.app.inject({ url: "/api/health" })).json();
    expect(h.openai).toBe("key not set");
  });
});

describe("squaring off never leaves an order that could fill after the exit", () => {
  const orders = async () => (await state()).orders as Array<{ tradingsymbol: string; status: string; orderType: string; side: string }>;
  const pos = async (sym: string) => ((await state()).positions as Array<{ tradingsymbol: string; quantity: number }>).find((p) => p.tradingsymbol === sym)?.quantity ?? 0;
  const stillOpen = async () => (await orders()).filter((o) => ["OPEN", "TRIGGER_PENDING", "PARTIAL"].includes(o.status));

  it("a stop loss for the whole position becomes the exit: one order, nothing left to fire", async () => {
    await say("buy 10 shares reliance");
    expect(await say("set my stop loss at 1300")).toMatch(/Stop loss set/);
    const r = await say("square off reliance");
    expect(r).toMatch(/Turned your stop loss into the exit\. .*Sold 10 RELIANCE/);
    expect(await pos("RELIANCE")).toBe(0);
    const os = await orders();
    expect(os.filter((o) => o.side === "SELL")).toHaveLength(1); // the stop loss itself was the exit
    expect(os.find((o) => o.side === "SELL")!.status).toBe("COMPLETE");
    expect(await stillOpen()).toEqual([]);
  });

  it("if the broker won't convert the stop loss, it is cancelled first, then the exit goes", async () => {
    await say("buy 10 shares reliance");
    await say("set my stop loss at 1300");
    ctx.broker().modifyOrder = async () => { throw new Error("modification not allowed"); };
    expect(await say("square off reliance")).toMatch(/Cancelled its open order\. .*Sold 10 RELIANCE/);
    expect(await pos("RELIANCE")).toBe(0);
    expect((await orders()).find((o) => o.orderType === "SL-M")!.status).toBe("CANCELLED");
  });

  it("doesn't exit when the stop loss can be neither converted nor cancelled: it may have filled", async () => {
    await say("buy 10 shares reliance");
    await say("set my stop loss at 1300");
    ctx.broker().modifyOrder = async () => { throw new Error("modification not allowed"); };
    ctx.broker().cancelOrder = async () => { throw new Error("network down"); };
    expect(await say("square off reliance")).toMatch(/couldn't cancel your stop loss on .*RELIANCE.*network down.*didn't square off/i);
    expect(await pos("RELIANCE")).toBe(10);
  });

  it("a target is cancelled and the stop loss becomes the exit", async () => {
    await say("buy 10 shares reliance");
    await say("set my stop loss at 1300");
    await say("sell 10 shares reliance at 2000 limit"); // a target
    expect(await say("square off reliance")).toMatch(/Cancelled its open order\. Turned your stop loss into the exit\./);
    expect(await pos("RELIANCE")).toBe(0);
    expect(await stillOpen()).toEqual([]);
  });

  it("'square off all' does the same for every position", async () => {
    await say("buy 10 shares reliance");
    await say("set my stop loss at 1300");
    await say("buy 1 lot nifty 24000 ce");
    expect(await say("square off all")).toMatch(/Squaring off 2 positions at market\./);
    expect(((await state()).positions as Array<{ quantity: number }>).every((p) => p.quantity === 0)).toBe(true);
    expect(await stillOpen()).toEqual([]);
  });

  it("a limit exit (a target) leaves the stop loss in place", async () => {
    await say("buy 10 shares reliance");
    await say("set my stop loss at 1300");
    await say("sell 10 shares reliance at 2000 limit");
    const os = await orders();
    expect(os.find((o) => o.orderType === "SL-M")!.status).toBe("TRIGGER_PENDING");
    expect(os.find((o) => o.orderType === "LIMIT")!.status).toBe("OPEN");
  });

  it("with no open orders, the exit goes straight out: no cancel, no conversion", async () => {
    await say("buy 10 shares reliance");
    let calls = 0;
    const b = ctx.broker();
    const cancel = b.cancelOrder.bind(b), modify = b.modifyOrder.bind(b);
    b.cancelOrder = async (...a) => { calls++; return cancel(...a); };
    b.modifyOrder = async (...a) => { calls++; return modify(...a); };
    expect(await say("square off reliance")).toMatch(/^Done\. Sold 10 RELIANCE/);
    expect(calls).toBe(0);
  });
});
