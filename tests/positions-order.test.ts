import { describe, expect, it } from "vitest";
import { openFirst } from "../apps/web/src/dashboard/positions-order.js";

describe("positions panel order", () => {
  const p = (tradingsymbol: string, quantity: number) => ({ tradingsymbol, quantity });
  it("open positions (long or short) come first, then closed ones; each group keeps its order", () => {
    const rows = [p("AXISBANK", 0), p("HDFCBANK", 50), p("NIFTY24500CE", 0), p("NIFTY24500PE", -75), p("RELIANCE", 10)];
    expect(openFirst(rows).map((r) => r.tradingsymbol)).toEqual(["HDFCBANK", "NIFTY24500PE", "RELIANCE", "AXISBANK", "NIFTY24500CE"]);
  });
  it("doesn't change the list it was given", () => {
    const rows = [p("A", 0), p("B", 1)];
    openFirst(rows);
    expect(rows.map((r) => r.tradingsymbol)).toEqual(["A", "B"]);
  });
});
