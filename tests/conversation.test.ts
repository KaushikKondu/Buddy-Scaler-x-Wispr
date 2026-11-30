import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildApp, DEMO_RISK } from "../apps/server/src/app.js";
import { loadConfig } from "../apps/server/src/config.js";
import { interpretWhisper } from "../apps/server/src/speech/whisper.js";
import { toIntent } from "../apps/server/src/nlu/claude.js";
import type { DemoMarket } from "../apps/server/src/market/demo.js";
import { parseCommand as parseIntent } from "@buddy/nlu";

let dir: string;
let ctx: Awaited<ReturnType<typeof buildApp>>;

async function say(text: string): Promise<string> {
  const res = await ctx.app.inject({ method: "POST", url: "/api/command", payload: { text } });
  return (res.json() as { replies: string[] }).replies.join(" | ");
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "buddy-"));
  ctx = await buildApp({ config: loadConfig({ BUDDY_DATA_DIR: dir } as NodeJS.ProcessEnv), tickMs: 0, whisperHealth: false });
  await ctx.app.inject({ method: "POST", url: "/api/risk", payload: DEMO_RISK });
});
afterEach(async () => { await ctx.app.close(); rmSync(dir, { recursive: true, force: true }); });

describe("starts without any keys", () => {
  it("health reports missing keys as statuses, not errors", async () => {
    const h = (await ctx.app.inject({ url: "/api/health" })).json();
    expect(h).toMatchObject({ server: "ok", kite: "not configured", claude: "key not set", market: "demo", mode: "PAPER", liveAllowed: false });
  });
  it("refuses to switch to live", async () => {
    const r = await ctx.app.inject({ method: "POST", url: "/api/mode", payload: { mode: "LIVE", confirm: "GO LIVE" } });
    expect(r.statusCode).toBe(403);
  });
});

describe("voice-to-order flow (paper, demo market)", () => {
  it("Hinglish equity order with clarifications, executes in English", async () => {
    expect(await say("Reliance ke 10 quantity buy karo")).toMatch(/Intraday or delivery/);
    expect(await say("delivery")).toMatch(/Market or limit/);
    const r = await say("market");
    expect(r).toMatch(/Done\. Bought 10 RELIANCE/);
    const pos = (await ctx.app.inject({ url: "/api/state" })).json().positions;
    expect(pos[0]).toMatchObject({ tradingsymbol: "RELIANCE", quantity: 10, product: "CNC" });
  });

  it("asks for expiry, converts lots with the real lot size", async () => {
    expect(await say("Nifty ka 24000 CE ke 2 lots le lo intraday market")).toMatch(/Which expiry/);
    const r = await say("first");
    expect(r).toMatch(/Bought 150 NIFTY 24000 CE · \d+ \w+/); // 2 lots x 75 from the instrument master
  });

  it("follow-up 'make that 1 lot instead' adjusts the filled position after confirmation", async () => {
    await say("buy 2 lots nifty 24000 ce intraday market this week");
    const r = await say("make that 1 lot instead");
    expect(r).toMatch(/already filled.*sell 75/i);
    expect(r).toMatch(/Say confirm/);
    expect(await say("haan confirm")).toMatch(/Sold 75/);
    const pos = (await ctx.app.inject({ url: "/api/state" })).json().positions;
    expect(pos[0].quantity).toBe(75);
  });

  it("modifies a pending limit order's quantity", async () => {
    await say("buy 2 lots nifty 24000 ce intraday limit 1 this week");
    const r = await say("make that 1 lot instead");
    expect(r).toMatch(/Change your .* order to 75 quantity/);
    expect(await say("confirm")).toMatch(/now 75 quantity/);
  });

  it("stop loss, then 'move it' refers to the stop loss", async () => {
    await say("buy 10 shares reliance intraday market");
    expect(await say("set my stop loss at 1300")).toMatch(/sell at market if price hits ₹1,300.*Say confirm/);
    expect(await say("confirm")).toMatch(/Stop loss set for RELIANCE at ₹1,300/);
    expect(await say("move it to 1310")).toMatch(/Move the stop loss .* to ₹1,310/);
    expect(await say("confirm")).toMatch(/trigger ₹1,310/);
  });

  it("refuses a stop loss that would trigger immediately", async () => {
    await say("buy 10 shares reliance intraday market");
    expect(await say("mera stop loss cost pe move kar do")).toMatch(/would trigger immediately/);
  });

  it("stop loss to cost", async () => {
    await say("buy 10 shares reliance intraday market");
    (ctx.market() as DemoMarket).setSpot("RELIANCE", 1450);
    expect(await say("mera stop loss cost pe move kar do")).toMatch(/Say confirm/);
    expect(await say("haan")).toMatch(/Stop loss set for RELIANCE/);
  });

  it("exit half rounds to whole lots", async () => {
    await say("buy 3 lots nifty 24000 ce intraday market this week");
    expect(await say("aadha nikal do market")).toMatch(/Say confirm/); // context-derived -> confirm
    expect(await say("confirm")).toMatch(/Sold 75/);
  });

  it("orders above the confirmation threshold need 'confirm <qty>'", async () => {
    const r = await say("buy 100 shares reliance delivery market");
    expect(r).toMatch(/confirmation threshold/);
    expect(await say("confirm")).toMatch(/Please say confirm 100/);
    expect(await say("confirm 100")).toMatch(/Bought 100 RELIANCE/);
  });

  it("hard limits block, and confirmation cannot override", async () => {
    const r = await say("buy 20 lots nifty 24000 ce intraday market this week");
    expect(r).toMatch(/can't place this.*above your limit of 10 lots/);
    expect(await say("confirm")).not.toMatch(/Bought/);
  });

  it("never sells what you don't hold", async () => {
    expect(await say("sell 10 shares reliance intraday market")).toMatch(/don't hold RELIANCE/);
  });

  it("ambiguous group names and missing CE/PE are asked, not guessed", async () => {
    expect(await say("buy adani 10 shares")).toMatch(/Which one: ADANI ENTERPRISES/);
    expect(await say("buy nifty 24000 2 lots")).toMatch(/Call or put/);
    expect(await say("buy nifty 2 lots")).toMatch(/ETF, futures or option/);
  });

  it("asks lots or quantity when the unit is ambiguous for F&O", async () => {
    expect(await say("buy nifty 24000 ce 2 intraday market this week")).toMatch(/2 lots or 2 quantity/);
    expect(await say("lots")).toMatch(/Bought 150/);
  });

  it("background chatter never trades", async () => {
    expect(await say("arre yaar chai le aao")).toMatch(/didn't understand/);
    const orders = (await ctx.app.inject({ url: "/api/state" })).json().orders;
    expect(orders).toHaveLength(0);
  });

  it("answers P&L and margin questions in English", async () => {
    expect(await say("aaj ka profit kitna hua?")).toMatch(/Today's P&L is/);
    expect(await say("how much margin do I have")).toMatch(/Available margin is ₹/);
  });

  it("kill switch blocks new orders", async () => {
    await say("Buddy, stop trading");
    expect(await say("buy 10 shares reliance intraday market")).toMatch(/kill switch/);
  });
});

describe("real voice sessions (fragments and mishearings)", () => {
  it("'buy 24500' then 'nifty, putta' becomes a Nifty 24500 put", async () => {
    expect(await say("buy 24500")).toMatch(/Which instrument/);
    expect(await say("nifty, putta")).toMatch(/Which expiry/);
    expect(await say("first")).toMatch(/Intraday or carry forward/);
  });
  it("a fragment with an instrument but no buy/sell asks 'Buy or sell?'", async () => {
    expect(await say("nifty 50 option")).toMatch(/Buy or sell/);
    expect(await say("buy")).toMatch(/Call or put/);
    expect(await say("put")).toMatch(/Which expiry/);
  });
  it("'put 24,500.' on its own asks buy or sell, then continues", async () => {
    expect(await say("put 24,500.")).toMatch(/Buy or sell/);
    expect(await say("buy nifty")).toMatch(/Which expiry/);
  });
  it("turning the mic off keeps the half-built order", async () => {
    expect(await say("buy nifty 24500 option")).toMatch(/Call or put/);
    ctx.conversation.micOff();
    expect(await say("put")).toMatch(/Which expiry/);
  });
  it("stops after asking the same thing three times", async () => {
    expect(await say("buy nifty 2 lots")).toMatch(/ETF, futures or option/);
    await say("one lot");
    await say("hmm");
    expect(await say("okay")).toMatch(/start over/);
  });
  it("random chatter still never becomes an order", async () => {
    expect(await say("arre yaar chai le aao")).toMatch(/didn't understand/);
  });
});

describe("memory layers", () => {
  it("remembers a blocked order so a correction can fix it", async () => {
    await say("buy nifty 24000 ce 24 lots carry forward market");
    expect(await say("first")).toMatch(/can't place this.*make it 1 lot/);
    expect(await say("instead of 24 by 1 lot")).toMatch(/Bought 75 NIFTY 24000 CE/);
  });
  it("'please one quantity' after a block keeps the instrument and asks for a valid lot", async () => {
    await say("buy nifty 24000 ce 24 lots carry forward market");
    await say("first");
    expect(await say("please one quantity")).toMatch(/multiple of the lot size, 75/);
    expect(await say("1 lot")).toMatch(/Bought 75 NIFTY/);
  });
  it("'the instrument I already told' falls back to memory instead of searching for it", async () => {
    await say("buy nifty 24000 ce 24 lots carry forward market");
    await say("first");
    expect(await say("the instrument I already told, instead of 24 by 1 lot")).toMatch(/Bought 75 NIFTY/);
  });
  it("corrects an order that is waiting for confirmation", async () => {
    expect(await say("buy 100 shares reliance delivery market")).toMatch(/Say confirm 100/);
    expect(await say("make it 10 shares")).toMatch(/Bought 10 RELIANCE/);
  });
  it("after cancelling, 'make it 1 lot' re-proposes the same order", async () => {
    expect(await say("buy 10 lots nifty 24000 ce intraday market this week")).toMatch(/confirm/i);
    expect(await say("no")).toMatch(/Cancelled/);
    expect(await say("make it 1 lot")).toMatch(/Bought 75 NIFTY 24000 CE/);
  });
  it("voice defaults (long-term memory) skip questions until cleared", async () => {
    expect(await say("always intraday and market")).toMatch(/intraday and market orders/);
    expect(await say("buy 10 shares reliance")).toMatch(/Bought 10 RELIANCE/);
    await say("clear defaults");
    expect(await say("buy 10 shares reliance")).toMatch(/Intraday or delivery/);
  });
  it("'by' in the middle of a sentence is not 'buy'", () => {
    expect(parseIntent("instead of 24 by 1 lot")).toMatchObject({ action: "MODIFY", quantity: 1, unit: "LOTS" });
  });
});

describe("risk limits by voice", () => {
  it("raising a limit needs a spoken confirmation, then the blocked order can go through", async () => {
    await say("buy nifty futures 1 lot carry forward market");
    expect(await say("first")).toMatch(/set max order value to 20 lakh/);
    expect(await say("change my max order value to 20lakh")).toMatch(/from ₹5,00,000 to ₹20,00,000.*Say confirm/);
    expect(await say("confirm")).toMatch(/risk limits are updated/);
    const st = (await ctx.app.inject({ url: "/api/state" })).json();
    expect(st.risk.maxOrderValue).toBe(2000000);
  });
  it("tightening a limit applies immediately", async () => {
    expect(await say("reduce max lots to 2")).toMatch(/Max lots per order is now 2/);
  });
  it("'set my stop loss at 120' is not mistaken for a limit change", async () => {
    await say("buy 10 shares reliance intraday market");
    expect(await say("set my stop loss at 1300")).toMatch(/Stop loss/);
  });
});

describe("Buddy never acts on its own voice", () => {
  it("drops a transcript of Buddy's last reply heard through the speakers", async () => {
    expect(await say("to 10 lakh.")).toMatch(/didn't understand/);
    await ctx.conversation.handle("sorry, i didnt understand, i heard 210 lack, missing, the instrument and whether to buy or sell.", { voice: true });
    const orders = (await ctx.app.inject({ url: "/api/state" })).json().orders;
    expect(orders).toHaveLength(0);
  });
  it("still accepts short answers that repeat words from the question", async () => {
    expect(await say("buy 10 shares reliance")).toMatch(/Intraday or delivery/);
    await ctx.conversation.handle("delivery", { voice: true });
    expect(await say("market")).toMatch(/Bought 10 RELIANCE/);
  });
});

describe("interrupting (barge-in)", () => {
  it("drops Buddy's own words picked up while it was speaking", async () => {
    expect(await say("buy 10 shares reliance")).toMatch(/Intraday or delivery/);
    const echo = await ctx.app.inject({ method: "POST", url: "/api/command-test", payload: {} });
    expect(echo.statusCode).toBe(404);
    await ctx.conversation.handle("intraday or delivery", { bargeIn: true });
    expect(await say("delivery")).toMatch(/Market or limit/); // the echo did not count as an answer
  });
  it("never accepts a confirmation spoken over Buddy", async () => {
    await say("buy 100 shares reliance delivery market");
    const replies: string[] = [];
    await ctx.conversation.handle("confirm 100", { bargeIn: true });
    expect(await say("confirm 100")).toMatch(/Bought 100 RELIANCE/);
    void replies;
  });
});

describe("speech confidence gate", () => {
  it("rejects hallucinations, silence and low confidence", () => {
    expect(interpretWhisper({ text: "Thank you for watching!" }).ok).toBe(false);
    expect(interpretWhisper({ text: "" }).ok).toBe(false);
    expect(interpretWhisper({ text: "buy nifty", segments: [{ text: "buy nifty", no_speech_prob: 0.9 }] }).ok).toBe(false);
    expect(interpretWhisper({ text: "buy nifty", segments: [{ text: "buy nifty", avg_logprob: -1.5 }] }).ok).toBe(false);
    expect(interpretWhisper({ text: "buy nifty 2 lots", segments: [{ text: "buy nifty 2 lots", avg_logprob: -0.2 }] }).ok).toBe(true);
  });
  it("marks low-probability numbers as uncertain", () => {
    const t = interpretWhisper({ text: "buy 900 reliance", segments: [{ text: "buy 900 reliance", avg_logprob: -0.3, words: [{ word: "900", probability: 0.3 }] }] });
    expect(t.uncertainNumbers).toEqual([900]);
  });
});

describe("Claude fallback guardrail", () => {
  it("rejects numbers the trader never said", () => {
    expect(toIntent({ understood: true, action: "BUY", instrumentText: "nifty", quantity: 50 }, "nifty wala lelo 5 lot")).toBeNull();
    expect(toIntent({ understood: true, action: "BUY", instrumentText: "nifty", quantity: 5, unit: "LOTS" }, "nifty wala lelo 5 lot")).toMatchObject({ source: "CLAUDE", quantity: 5 });
    expect(toIntent({ understood: false }, "hello")).toBeNull();
  });
});

describe("pipeline trace (Flow diagram)", () => {
  async function traced(text: string) {
    const seen: Array<{ stage: string; status: string; detail?: string }> = [];
    const conv = ctx.conversation as unknown as { d: { send: (m: { type: string }) => void } };
    const orig = conv.d.send;
    conv.d.send = (m) => { if (m.type === "trace") seen.push(m as unknown as (typeof seen)[number]); orig(m as never); };
    try { await ctx.conversation.handle(text); } finally { conv.d.send = orig; }
    return seen;
  }
  it("reports each stage's outcome without changing the decision", async () => {
    const t = await traced("buy 100 shares reliance delivery market");
    expect(t.map((x) => x.stage)).toEqual(["rules", "resolver", "risk"]);
    expect(t.find((x) => x.stage === "risk")).toMatchObject({ status: "confirm" });
    const blocked = await traced("buy 20 lots nifty 24000 ce intraday market this week");
    expect(blocked.find((x) => x.stage === "risk")).toMatchObject({ status: "block" });
    expect(blocked.some((x) => x.stage === "broker")).toBe(false);
  });
});
