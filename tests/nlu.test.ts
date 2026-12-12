import { describe, expect, it } from "vitest";
import { normalize, parseCommand, devanagariToLatin } from "@buddy/nlu";

describe("normalize", () => {
  it.each([
    ["24,000", [24000]],
    ["twenty four thousand five hundred", [24500]],
    ["twenty four five hundred", [24500]],
    ["ek lakh", [100000]],
    ["5k", [5000]],
    ["dedh hazaar", [1500]],
    ["dhai sau", [250]],
    ["do lots", [2]],
    ["paanch lot", [5]],
    ["saadhe teen hazaar", [3500]],
    ["fifty fifty shares", [50]],
  ])("%s -> %j", (input, expected) => {
    expect(normalize(input).numbers).toEqual(expected);
  });

  it("does not read the verb 'do' as the number 2", () => {
    expect(normalize("exit kar do").numbers).toEqual([]);
  });

  it("flags repeated numbers", () => {
    expect(normalize("50 50 quantity").repeatedNumber).toBe(true);
  });

  it("fixes common mishearings", () => {
    expect(normalize("by reliance").tokens[0]).toBe("buy");
    expect(normalize("cell nifty").tokens[0]).toBe("sell");
  });
});

describe("devanagari", () => {
  it("converts common trading words", () => {
    expect(devanagariToLatin("निफ्टी कॉल ले लो")).toBe("nifty call le lo");
  });
});

describe("parseCommand", () => {
  it("Hinglish equity buy in shares", () => {
    const p = parseCommand("Buddy, Reliance ke 900 quantity buy karo");
    expect(p).toMatchObject({ action: "BUY", instrumentText: "reliance", quantity: 900, unit: "SHARES" });
  });
  it("Hinglish option buy in lots", () => {
    expect(parseCommand("Nifty ka 24,000 CE ke 10 lots le lo")).toMatchObject({ action: "BUY", instrumentText: "nifty", strike: 24000, optionType: "CE", quantity: 10, unit: "LOTS" });
  });
  it("English option buy", () => {
    expect(parseCommand("buy 10 lots of nifty 24000 call")).toMatchObject({ action: "BUY", strike: 24000, optionType: "CE", quantity: 10, unit: "LOTS" });
  });
  it("quantity is never confused with lots", () => {
    expect(parseCommand("buy 75 quantity nifty 24000 ce").unit).toBe("SHARES");
    expect(parseCommand("buy 1 lot nifty 24000 ce").unit).toBe("LOTS");
  });
  it("follow-up modify", () => {
    expect(parseCommand("make that 5 lots instead")).toMatchObject({ action: "MODIFY", reference: true, quantity: 5, unit: "LOTS" });
  });
  it("stop loss to cost", () => {
    expect(parseCommand("mera stop loss cost pe move kar do")).toMatchObject({ action: "SET_SL", slToCost: true });
  });
  it("stop loss at a price, then move it", () => {
    expect(parseCommand("set my stop loss at 120")).toMatchObject({ action: "SET_SL", slTrigger: 120 });
    expect(parseCommand("move it to 110")).toMatchObject({ action: "MODIFY", reference: true, price: 110 });
  });
  it("exit half", () => {
    expect(parseCommand("is position ka aadha quantity exit kar do")).toMatchObject({ action: "EXIT", fraction: 0.5 });
  });
  it("queries", () => {
    expect(parseCommand("aaj ka profit kitna hua?")).toMatchObject({ action: "QUERY", query: "PNL" });
    const m = parseCommand("how much margin do I have available");
    expect(m).toMatchObject({ action: "QUERY", query: "MARGIN" });
    expect(m.instrumentText).toBeUndefined();
  });
  it("'pe' after a strike means put", () => {
    expect(parseCommand("sell nifty 24000 pe 2 lots")).toMatchObject({ action: "SELL", strike: 24000, optionType: "PE", quantity: 2, unit: "LOTS" });
  });
  it("'pe' after a price means at", () => {
    expect(parseCommand("buy reliance 10 shares 1400 pe")).toMatchObject({ price: 1400, orderType: "LIMIT" });
  });
  it("rupee amounts", () => {
    expect(parseCommand("buy reliance 5000 rupees worth")).toMatchObject({ quantity: 5000, unit: "RUPEES" });
  });
  it("limit, product and repeated number", () => {
    expect(parseCommand("buy infy 50 50 shares limit 1600 intraday")).toMatchObject({ quantity: 50, price: 1600, orderType: "LIMIT", product: "MIS", repeatedNumber: true });
  });
  it("Devanagari input", () => {
    expect(parseCommand("निफ्टी 24000 कॉल दो लॉट ले लो")).toMatchObject({ action: "BUY", instrumentText: "nifty", strike: 24000, optionType: "CE", quantity: 2, unit: "LOTS" });
  });
  it("confirmations", () => {
    expect(parseCommand("haan confirm").confirm).toBe("YES");
    expect(parseCommand("nahi").confirm).toBe("NO");
  });
  it("background chatter has no action", () => {
    expect(parseCommand("arre chai le aao yaar").action).toBeUndefined();
    expect(parseCommand("what time is the meeting").action).toBeUndefined();
  });
});

describe("mishearings from a live session (10 Dec)", () => {
  it("'cancel the stop loss' cancels the stop loss, it doesn't set one", () => {
    for (const t of ["cancel the stop loss order", "stop loss cancel kar do", "SL hata do", "remove my stop loss"]) {
      expect(parseCommand(t), t).toMatchObject({ action: "CANCEL", stopLoss: true });
    }
    expect(parseCommand("set my stop loss at 1300")).toMatchObject({ action: "SET_SL", slTrigger: 1300 });
  });
  it("'paan shlot' is five lots", () => {
    expect(parseCommand("sensex 84500 ke paan shlot kharid lo. Put.")).toMatchObject({ action: "BUY", strike: 84500, optionType: "PE", quantity: 5, unit: "LOTS", instrumentText: "sensex" });
  });
  it("run-together 'putke' and 'kharidlo', and 'foot' after a strike", () => {
    expect(parseCommand("sensex 84400 putke, 5 lots, kharid, lo.")).toMatchObject({ action: "BUY", strike: 84400, optionType: "PE", quantity: 5, unit: "LOTS" });
    expect(parseCommand("sensex 84400 foot ke 5 lot kharidlo.")).toMatchObject({ action: "BUY", strike: 84400, optionType: "PE", quantity: 5, unit: "LOTS" });
  });
  it("'lots' heard without a number leaves the quantity open (to be asked), never 1", () => {
    const p = parseCommand("sensex 84500 ke chhey shlot kharid lo put");
    expect(p).toMatchObject({ action: "BUY", unit: "LOTS" });
    expect(p.quantity).toBeUndefined();
  });
});
