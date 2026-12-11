import type { Margins, OrderRequest, Position, RiskSettings } from "@buddy/shared";

/** Example limits for paper trading / demos. Real users set their own in the setup wizard. */
export const DEMO_RISK: RiskSettings = {
  maxOrderValue: 500000, maxQuantity: 5000, maxLots: 10, maxLossPerTrade: 10000, dailyLossLimit: 25000,
  maxOpenPositions: 10, maxMarginUtilisation: 0.8, restrictedSymbols: [], allowShorting: false,
};

/** Inside every limit the order goes straight out; outside any limit it is blocked. There is no "ask first". */
export type Verdict = "EXECUTE" | "BLOCK";

export interface RiskInput {
  order: OrderRequest;
  ltp: number;
  settings: RiskSettings | null;
  positions: Position[];
  margins: Margins;
  requiredMargin: number;
  realisedToday: number;
  unrealisedToday: number;
  /** Today's P&L when the broker gives it (counts carried positions from yesterday's close); else realised + unrealised. */
  dayPnl?: number;
  killSwitch: boolean;
  marketOpen: boolean;
}

export interface RiskDecision {
  verdict: Verdict;
  reasons: string[];
  orderValue: number;
}

const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

/** Round a price to the instrument tick, toward the less aggressive side (lower for buys, higher for sells). */
export function roundToTick(price: number, tick: number, side: "BUY" | "SELL"): number {
  const steps = price / tick;
  const rounded = side === "BUY" ? Math.floor(steps + 1e-9) * tick : Math.ceil(steps - 1e-9) * tick;
  return Math.round(rounded * 100) / 100;
}

/**
 * Deterministic risk check. Same input always gives the same verdict. No LLM and no network call is involved,
 * so it adds no latency: positions and margins come from Buddy's in-memory snapshot.
 */
export function evaluateRisk(input: RiskInput): RiskDecision {
  const { order, settings } = input;
  const price = order.price ?? input.ltp;
  const orderValue = price * order.quantity;
  const blocks: string[] = [];

  const existing = input.positions.find((p) => p.tradingsymbol === order.instrument.tradingsymbol && p.quantity !== 0);
  // An order that only closes (part of) an open position: allowed under the kill switch, needs no margin.
  const reducing = existing !== undefined && (existing.quantity > 0) !== (order.side === "BUY") && order.quantity <= Math.abs(existing.quantity);

  if (input.killSwitch && !reducing) blocks.push("Trading is stopped by the kill switch. You can still square off.");
  if (!input.marketOpen) blocks.push("The market is closed right now. Try again when it opens.");
  if (!settings && !reducing) blocks.push("Risk limits are not set yet. Open Risk settings first.");

  // Closing a position is never held back by limits meant for opening risk (size, daily loss, open positions).
  if (settings && reducing) {
    if (order.triggerPrice !== null && existing) {
      const lossIfHit = (existing.quantity > 0 ? existing.averagePrice - order.triggerPrice : order.triggerPrice - existing.averagePrice) * order.quantity;
      if (lossIfHit > settings.maxLossPerTrade) blocks.push(`This stop loss risks ${inr(lossIfHit)}, above your max loss per trade of ${inr(settings.maxLossPerTrade)}.`);
    }
  } else if (settings) {
    if (settings.restrictedSymbols.includes(order.instrument.name) || settings.restrictedSymbols.includes(order.instrument.tradingsymbol)) {
      blocks.push(`${order.instrument.tradingsymbol} is on your restricted list.`);
    }
    if (orderValue > settings.maxOrderValue) blocks.push(`Order value ${inr(orderValue)} is above your maximum order value of ${inr(settings.maxOrderValue)}.`);
    if (order.lots !== null && order.lots > settings.maxLots) blocks.push(`${order.lots} lots is above your limit of ${settings.maxLots} lots per order.`);
    if (order.quantity > settings.maxQuantity) blocks.push(`Quantity ${order.quantity} is above your limit of ${settings.maxQuantity}.`);

    const dayPnl = input.dayPnl ?? input.realisedToday + input.unrealisedToday;
    if (-dayPnl >= settings.dailyLossLimit) blocks.push(`Daily loss limit of ${inr(settings.dailyLossLimit)} is reached.`);

    const opensNew = !existing;
    const openCount = input.positions.filter((p) => p.quantity !== 0).length;
    if (opensNew && order.side === "BUY" && openCount >= settings.maxOpenPositions) blocks.push(`You already have ${openCount} open positions, your maximum.`);

    if (order.side === "SELL") {
      const held = existing && existing.quantity > 0 ? existing.quantity : 0;
      if (!settings.allowShorting && order.quantity > held) {
        blocks.push(held === 0 ? `You don't hold ${order.instrument.tradingsymbol}, and shorting is off.` : `You hold only ${held} of ${order.instrument.tradingsymbol}.`);
      }
    }

    const total = input.margins.available + input.margins.used;
    if (input.requiredMargin > input.margins.available) blocks.push(`Insufficient margin: need ${inr(input.requiredMargin)}, available ${inr(input.margins.available)}.`);
    else if (total > 0 && (input.margins.used + input.requiredMargin) / total > settings.maxMarginUtilisation) {
      blocks.push(`This would use ${Math.round(((input.margins.used + input.requiredMargin) / total) * 100)}% of your margin, above your ${Math.round(settings.maxMarginUtilisation * 100)}% limit.`);
    }
  }

  if (blocks.length) return { verdict: "BLOCK", reasons: blocks, orderValue };
  return { verdict: "EXECUTE", reasons: [], orderValue };
}
