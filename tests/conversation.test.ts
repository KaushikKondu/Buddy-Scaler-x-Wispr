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

const state = async () => (await ctx.app.inject({ url: "/api/state" })).json();

describe("voice-to-order flow (paper, demo market)", () => {
  it("Hinglish equity order goes straight through with the defaults: intraday, market, no confirmation", async () => {
    const r = await say("Reliance ke 10 quantity buy karo");
    expect(r).toMatch(/^Done\. Bought 10 RELIANCE/);
    expect(r).not.toMatch(/confirm|Intraday or delivery|Market or limit/i);
    expect((await state()).positions[0]).toMatchObject({ tradingsymbol: "RELIANCE", quantity: 10, product: "MIS" });
  });

  it("picks the nearest expiry and converts lots with the real lot size", async () => {
    const r = await say("Nifty ka 24000 CE ke 2 lots le lo");
    expect(r).toMatch(/Bought 150 NIFTY 24000 CE · \d+ \w+/); // 2 lots x 75 from the instrument master
    const nearest = ctx.conversation["d"].resolver().expiries("NIFTY", "OPT")[0];
    const sym: string = (await state()).positions[0].tradingsymbol;
    expect(ctx.conversation["d"].resolver().get(sym)?.expiry).toBe(nearest);
  });

  it("defaults to 1 lot when no quantity is said, like the desktop app", async () => {
    expect(await say("buy nifty 24000 call")).toMatch(/Bought 75 NIFTY 24000 CE/);
  });

  it("a named expiry still wins over the default", async () => {
    await say("buy nifty 24000 ce next week");
    const [, second] = ctx.conversation["d"].resolver().expiries("NIFTY", "OPT");
    const sym: string = (await state()).positions[0].tradingsymbol;
    expect(ctx.conversation["d"].resolver().get(sym)?.expiry).toBe(second);
  });

  it("follow-up 'make that 1 lot instead' adjusts the filled position at once", async () => {
    await say("buy 2 lots nifty 24000 ce");
    const r = await say("make that 1 lot instead");
    expect(r).toMatch(/already filled.*sell 75.*Sold 75/i);
    expect((await state()).positions[0].quantity).toBe(75);
  });

  it("modifies an open limit order's quantity at once", async () => {
    await say("buy 2 lots nifty 24000 ce limit 1");
    expect(await say("make that 1 lot instead")).toMatch(/order is now 75 quantity/);
  });

  it("stop loss, then 'move it' moves the stop loss, no confirmations", async () => {
    await say("buy 10 shares reliance");
    expect(await say("set my stop loss at 1300")).toMatch(/Stop loss set for RELIANCE at ₹1,300/);
    expect(await say("move it to 1310")).toMatch(/Stop loss on RELIANCE moved to ₹1,310/);
  });

  it("refuses a stop loss that would trigger immediately", async () => {
    await say("buy 10 shares reliance intraday market");
    expect(await say("mera stop loss cost pe move kar do")).toMatch(/would trigger immediately/);
  });

  it("stop loss to cost", async () => {
    await say("buy 10 shares reliance intraday market");
    (ctx.market() as DemoMarket).setSpot("RELIANCE", 1450);
    expect(await say("mera stop loss cost pe move kar do")).toMatch(/Stop loss set for RELIANCE/);
  });

  it("exit half rounds to whole lots, at market, without asking", async () => {
    await say("buy 3 lots nifty 24000 ce");
    expect(await say("aadha nikal do")).toMatch(/Sold 75/);
  });

  it("large orders inside the limits go straight through", async () => {
    expect(await say("buy 100 shares reliance delivery")).toMatch(/Bought 100 RELIANCE/);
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

  it("a bare number is lots below the lot size and quantity at a multiple of it", async () => {
    expect(await say("buy nifty 24000 ce 2")).toMatch(/Bought 150/);
    expect(await say("buy nifty 24000 ce 150")).toMatch(/Bought 150/);
    expect(await say("buy nifty 24000 ce 100")).toMatch(/100 lots or 100 quantity/);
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
    expect(await say("nifty, putta")).toMatch(/Bought 75 NIFTY 24500 PE/);
  });
  it("a fragment with an instrument but no buy/sell asks 'Buy or sell?'", async () => {
    expect(await say("nifty 50 option")).toMatch(/Buy or sell/);
    expect(await say("buy")).toMatch(/Call or put/);
    expect(await say("put")).toMatch(/Which strike/);
    expect(await say("24500")).toMatch(/Bought 75 NIFTY 24500 PE/);
  });
  it("'put 24,500.' on its own asks buy or sell, then continues", async () => {
    expect(await say("put 24,500.")).toMatch(/Buy or sell/);
    expect(await say("buy nifty")).toMatch(/Bought 75 NIFTY 24500 PE/);
  });
  it("turning the mic off keeps the half-built order", async () => {
    expect(await say("buy nifty 24500 option")).toMatch(/Call or put/);
    ctx.conversation.micOff();
    expect(await say("put")).toMatch(/Bought 75 NIFTY 24500 PE/);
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
    expect(await say("buy nifty 24000 ce 24 lots carry forward market")).toMatch(/can't place this.*make it 1 lot/);
    expect(await say("instead of 24 by 1 lot")).toMatch(/Bought 75 NIFTY 24000 CE/);
  });
  it("a closed market just says so, without suggesting a smaller order", async () => {
    (ctx.market() as DemoMarket).isOpen = () => false;
    const r = await say("buy nifty 24000 ce 1 lot market");
    expect(r).toMatch(/market is closed right now\. Try again when it opens\./);
    expect(r).not.toMatch(/1 lot|tomorrow/);
  });
  it("'please one quantity' after a block keeps the instrument and asks for a valid lot", async () => {
    await say("buy nifty 24000 ce 24 lots carry forward market");
    expect(await say("please one quantity")).toMatch(/multiple of the lot size, 75/);
    expect(await say("1 lot")).toMatch(/Bought 75 NIFTY/);
  });
  it("'the instrument I already told' falls back to memory instead of searching for it", async () => {
    await say("buy nifty 24000 ce 24 lots carry forward market");
    expect(await say("the instrument I already told, instead of 24 by 1 lot")).toMatch(/Bought 75 NIFTY/);
  });
  it("voice defaults (long-term memory) change the built-in defaults until reset", async () => {
    expect(await say("always carry forward")).toMatch(/delivery or carry forward/);
    expect(await say("buy 10 shares reliance")).toMatch(/Bought 10 RELIANCE/);
    expect((await state()).positions[0].product).toBe("CNC");
    expect(await say("always ask price")).toMatch(/asking for a limit price/);
    expect(await say("buy 10 shares infy")).toMatch(/At what price/);
    expect(await say("reset defaults")).toMatch(/intraday, market order, nearest expiry, 1 lot/);
    expect(await say("buy 10 shares tcs")).toMatch(/Bought 10 TCS/);
    expect((await state()).positions.find((p: { tradingsymbol: string }) => p.tradingsymbol === "TCS").product).toBe("MIS");
  });
  it("'by' in the middle of a sentence is not 'buy'", () => {
    expect(parseIntent("instead of 24 by 1 lot")).toMatchObject({ action: "MODIFY", quantity: 1, unit: "LOTS" });
  });
});

describe("risk limits by voice", () => {
  it("raising a limit needs a spoken confirmation, then the blocked order can go through", async () => {
    expect(await say("buy nifty futures 1 lot carry forward market")).toMatch(/set max order value to 20 lakh/);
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
    expect(await say("buy reliance")).toMatch(/How many shares/);
    await ctx.conversation.handle("10 shares", { voice: true });
    expect((await state()).positions[0]).toMatchObject({ tradingsymbol: "RELIANCE", quantity: 10 });
  });
});

describe("interrupting (barge-in)", () => {
  it("drops Buddy's own words picked up while it was speaking", async () => {
    expect(await say("buy reliance")).toMatch(/How many shares/);
    await ctx.conversation.handle("how many shares", { bargeIn: true });
    expect((await state()).orders).toHaveLength(0); // the echo did not count as an answer
    expect(await say("10")).toMatch(/Bought 10 RELIANCE/);
  });
  it("never accepts a confirmation spoken over Buddy (loosening a risk limit)", async () => {
    expect(await say("change my max order value to 20lakh")).toMatch(/Say confirm/);
    const replies: string[] = [];
    const d = ctx.conversation["d"]; const orig = d.send;
    d.send = (m) => { if (m.type === "reply") replies.push(m.text); orig(m); };
    await ctx.conversation.handle("confirm", { bargeIn: true });
    d.send = orig;
    expect(replies.join(" ")).toMatch(/still speaking/);
    expect(await say("confirm")).toMatch(/risk limits are updated/);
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

describe("Claude-parsed commands always wait for confirm", () => {
  /** Makes the Claude fallback "understand" the next unparseable command as `fields`. */
  const claudeSays = (fields: Record<string, unknown>) => {
    ctx.conversation["d"].claude = { ready: true, parse: async (text: string) => toIntent({ understood: true, ...fields }, text) };
  };
  const BUY_RELIANCE = { action: "BUY", instrumentText: "reliance", quantity: 10, unit: "SHARES" };

  it("reads the order back and places nothing until 'confirm'", async () => {
    claudeSays(BUY_RELIANCE);
    expect(await say("reliance ke 10 wale chahiye bhai")).toMatch(/10 shares of RELIANCE.*Say confirm to place it/);
    expect((await state()).orders).toHaveLength(0);
    expect(await say("confirm")).toMatch(/Bought 10 RELIANCE/);
    expect((await state()).positions[0]).toMatchObject({ tradingsymbol: "RELIANCE", quantity: 10 });
  });

  it("'no' drops it and nothing is placed", async () => {
    claudeSays(BUY_RELIANCE);
    expect(await say("reliance ke 10 wale chahiye bhai")).toMatch(/Say confirm/);
    expect(await say("no")).toMatch(/won't place that order/);
    expect(await say("confirm")).not.toMatch(/Bought/);
    expect((await state()).orders).toHaveLength(0);
  });

  it("a confirm after the 15 s window is refused", async () => {
    claudeSays(BUY_RELIANCE);
    await say("reliance ke 10 wale chahiye bhai");
    const conv = ctx.conversation as unknown as { now: () => number };
    const real = conv.now; const later = real() + 16_000;
    conv.now = () => later;
    try { expect(await say("confirm")).not.toMatch(/Bought/); } finally { conv.now = real; }
    expect((await state()).orders).toHaveLength(0);
  });

  it("the on-screen Confirm button works too, and re-checks risk first", async () => {
    claudeSays(BUY_RELIANCE);
    await say("reliance ke 10 wale chahiye bhai");
    await ctx.conversation.confirmButton();
    expect((await state()).positions[0]).toMatchObject({ tradingsymbol: "RELIANCE", quantity: 10 });
  });

  it("a Claude-parsed exit reads back the exact order and waits for confirm", async () => {
    await say("buy 10 shares reliance");
    claudeSays({ action: "EXIT", instrumentText: "reliance" });
    expect(await say("reliance wala band kar do yaar")).toMatch(/Selling 10 shares of RELIANCE.*Say confirm/);
    expect((await state()).positions[0].quantity).toBe(10);
    await say("confirm");
    expect((await state()).positions[0].quantity).toBe(0);
  });

  it("a Claude-parsed cancel waits for confirm, then cancels", async () => {
    expect(await say("buy 10 shares reliance limit 1")).toMatch(/Limit order placed/);
    claudeSays({ action: "CANCEL" });
    expect(await say("woh wala hata do yaar")).toMatch(/Cancel your open order\? Say confirm/);
    expect((await state()).orders[0].status).toBe("OPEN");
    expect(await say("confirm")).toMatch(/Cancelled your RELIANCE order/);
  });

  it("rule-parsed orders stay instant", async () => {
    claudeSays(BUY_RELIANCE);
    expect(await say("buy 10 shares reliance")).toMatch(/^Done\. Bought 10 RELIANCE/);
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
    expect(t.map((x) => x.stage)).toEqual(["rules", "resolver", "risk", "broker"]);
    expect(t.find((x) => x.stage === "risk")).toMatchObject({ status: "ok" });
    expect(t.find((x) => x.stage === "broker")).toMatchObject({ status: "ok" });
    const blocked = await traced("buy 20 lots nifty 24000 ce intraday market this week");
    expect(blocked.find((x) => x.stage === "risk")).toMatchObject({ status: "block" });
    expect(blocked.some((x) => x.stage === "broker")).toBe(false);
  });
});

describe("fixes from the live session of 10 Dec", () => {
  it("'cancel the stop loss order' cancels the stop loss and keeps the position", async () => {
    await say("buy 10 shares reliance");
    expect(await say("set my stop loss at 1300")).toMatch(/Stop loss set/);
    expect(await say("cancel the stop loss order")).toMatch(/Cancelled your stop loss on RELIANCE/);
    const s = (await ctx.app.inject({ url: "/api/state" })).json();
    expect(s.orders.find((o: { orderType: string }) => o.orderType === "SL-M").status).toBe("CANCELLED");
    expect(s.positions.find((p: { tradingsymbol: string }) => p.tradingsymbol === "RELIANCE").quantity).toBe(10);
  });
  it("'lots' heard without a number asks how many instead of buying 1 lot", async () => {
    expect(await say("buy nifty 24000 ce shlot")).toMatch(/How many lots\?/);
    expect(await say("2")).toMatch(/Bought 150 NIFTY 24000 CE/);
  });
});

describe("follow-ups use the trade you were just talking about", () => {
  it("'24500 PE mein 5 lot add kar do' after a NIFTY trade: you named the option, so it goes straight through", async () => {
    expect(await say("Nifty ka 24500 PE ke 1 lot le lo")).toMatch(/Bought 75 NIFTY 24500 PE/);
    expect(await say("24500 PE mein 5 lot add kar do")).toMatch(/^Done\. Bought 375 NIFTY 24500 PE/);
  });

  it("the same with speech-to-text slips: '24500 put, 5 slot, add kardo'", async () => {
    await say("Nifty ka 24500 PE ke 1 lot le lo");
    expect(await say("24500 put, 5 slot, add kardo.")).toMatch(/^Done\. Bought 375 NIFTY 24500 PE/);
  });

  it("adds to the same expiry as the last trade, not just the nearest", async () => {
    const expiries = ctx.conversation["d"].resolver().expiries("NIFTY", "OPT");
    const second = expiries[1]!;
    const day = Number(second.slice(8, 10));
    const mon = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"][Number(second.slice(5, 7)) - 1];
    expect(await say(`buy nifty 24500 put ${day} ${mon} expiry 1 lot`)).toMatch(/Bought 75 NIFTY 24500 PE/);
    await say("24500 PE mein 2 lot add kar do");
    const syms: string[] = (await state()).positions.map((p: { tradingsymbol: string }) => p.tradingsymbol);
    expect(new Set(syms).size).toBe(1);
    expect(ctx.conversation["d"].resolver().get(syms[0]!)?.expiry).toBe(second);
  });

  it("'paanch lot add kardo' names no instrument: Buddy reads back its guess and waits for confirm", async () => {
    await say("Nifty ka 24500 PE ke 1 lot le lo");
    const r = await say("paanch lot add kardo");
    expect(r).toMatch(/Buying 5 lots \(375 quantity\) of NIFTY 24500 PE.*Say confirm to place it/);
    expect((await state()).orders).toHaveLength(1);
    expect(await say("confirm")).toMatch(/Bought 375 NIFTY 24500 PE/);
  });

  it("'patch lot, add kardo' is heard as paanch lot", async () => {
    await say("Nifty ka 24500 PE ke 1 lot le lo");
    expect(await say("patch lot, add kardo")).toMatch(/5 lots \(375 quantity\) of NIFTY 24500 PE.*Say confirm/);
  });

  it("with no earlier trade, 'add' asks for the instrument instead of guessing (never 'Adani')", async () => {
    const r = await say("5 lot add kardo");
    expect(r).toMatch(/Which instrument/);
    expect(r).not.toMatch(/ADANI/);
  });
});

describe("answers to Buddy's own questions", () => {
  it("the exact company name resolves without a 'Did you mean'", async () => {
    expect(await say("Buy 30 shares of state bank of india")).toMatch(/^Done\. Bought 30 SBIN/);
  });

  it("'yes' to a single 'Did you mean X?' picks X", async () => {
    expect(await say("buy 5 shares of hdfc bnk")).toMatch(/Did you mean HDFC BANK\?$/);
    expect(await say("yes, correct, confirmed")).toMatch(/Bought 5 HDFCBANK/);
  });

  it("naming one of the choices picks the one that matches best, not the first that shares a word", async () => {
    expect(await say("buy 10 shares of nippon")).toMatch(/Did you mean NIPPON INDIA ETF NIFTY BEES, or NIPPON INDIA ETF BANK BEES/);
    expect(await say("Nippon India ETF Bank BeES")).toMatch(/Bought 10 BANKBEES/);
  });

  it("'yes' to a choice of several asks which one instead of searching for 'yes'", async () => {
    const r = await say("buy 10 shares of nippon");
    expect(r).toMatch(/Did you mean .*, or /);
    expect(await say("yes")).toMatch(/Which one/);
  });

  it("repeating your command after Buddy quoted it back is not echo (main window mic)", async () => {
    await ctx.conversation.handle("my 10 shares of tyrewala", { voice: true }); // Buddy: Sorry … I heard "my 10 shares of tyrewala" … buy or sell
    await ctx.conversation.handle("buy 10 shares of reliance", { voice: true });
    expect((await state()).positions[0]).toMatchObject({ tradingsymbol: "RELIANCE", quantity: 10 });
  });
});

describe("follow-ups, as said in the 12 Dec afternoon session", () => {
  const forget = () => { ctx.conversation["ctx"] = { at: 0 }; }; // what a restart of Buddy does to its short memory

  it("'Square of all the positions' squares off (speech-to-text wrote 'of')", async () => {
    await say("buy nifty 24500 put 5 lots");
    expect(await say("Square of All the positions")).toMatch(/Squaring off 1 position/);
  });

  it("after a restart, '24500 call' still means NIFTY: today's last order says so", async () => {
    await say("buy nifty 24500 put 5 lots");
    await say("Sare position square off karo.");
    forget();
    expect(await say("buy 10 lots of 24500 call")).toMatch(/^Done\. Bought 750 NIFTY 24500 CE/);
  });

  it("'5 lot add or kardo' (aur heard as 'or'): reads back the last instrument, no Adani or Tata", async () => {
    expect(await say("buy 10 lots of nifty 24500 call")).toMatch(/Bought 750 NIFTY 24500 CE/);
    const r = await say("5 lot add or kardo.");
    expect(r).toMatch(/5 lots \(375 quantity\) of NIFTY 24500 CE.*Say confirm/);
    expect(r).not.toMatch(/ADANI|TATA/);
  });

  it("'5 lot aur add kardo' said while Buddy waits for an instrument is a new command, not a name", async () => {
    expect(await say("buy 10 lots of nifty 24500 call")).toMatch(/Bought 750 NIFTY 24500 CE/);
    expect(await say("buy 5 lots of tyrewala")).toMatch(/Which instrument|couldn't find/);
    expect(await say("5 lot aur add kardo.")).toMatch(/5 lots \(375 quantity\) of NIFTY 24500 CE.*Say confirm/);
  });
});

describe("square off every position in one instrument", () => {
  const open = async () => ((await state()).positions as Array<{ tradingsymbol: string; quantity: number }>).filter((p) => p.quantity !== 0).map((p) => p.tradingsymbol).sort();
  const setup = async () => {
    expect(await say("buy nifty 25000 call 2 lots")).toMatch(/Bought 150 NIFTY 25000 CE/);
    expect(await say("buy nifty 24600 call 2 lots")).toMatch(/Bought 150 NIFTY 24600 CE/);
    expect(await say("buy 10 shares of reliance")).toMatch(/Bought 10 RELIANCE/);
  };
  for (const said of [
    "Nifty ke dono positions square off kar do",
    "Nifty ke saari positions square off kar do",
    "Nifty ke all positions square off kar do",
    "nifty ka 2 no position square off kar do.", // speech-to-text wrote "dono" as "2 no"
    "square off both nifty positions",
  ]) {
    it(`"${said}" closes both NIFTY positions and nothing else`, async () => {
      await setup();
      expect(await say(said)).toMatch(/Squaring off 2 positions/);
      expect(await open()).toEqual(["RELIANCE"]);
    });
  }

  it("'25000, nifty, position square off kardo' closes the 25000 one (a strike-sized number is the strike)", async () => {
    await setup();
    expect(await say("25000, nifty, position square off kardo.")).toMatch(/Sold 150 NIFTY 25000 CE/);
    expect((await open()).filter((s) => s.startsWith("NIFTY"))).toHaveLength(1);
  });

  it("'square off all' with no instrument still closes everything", async () => {
    await setup();
    expect(await say("sare position square off karo")).toMatch(/Squaring off 3 positions/);
  });
});
