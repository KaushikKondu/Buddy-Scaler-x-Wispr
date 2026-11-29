import type { Margins, OrderRequest, Position, RiskSettings } from "@buddy/shared";

/** Example limits for paper trading / demos. Real users set their own in the setup wizard. */
export const DEMO_RISK: RiskSettings = {
  maxOrderValue: 500000, maxQuantity: 5000, maxLots: 10, maxLossPerTrade: 10000, dailyLossLimit: 25000,
  maxOpenPositions: 10, maxMarginUtilisation: 0.8, confirmationThreshold: 100000, restrictedSymbols: [], allowShorting: false,
};

export type Verdict = "EXECUTE" | "CONFIRM" | "BLOCK";

export interface RiskInput {
  order: OrderRequest;
  ltp: number;
  settings: RiskSettings | null;
  positions: Position[];
  margins: Margins;
  requiredMargin: number;
  realisedToday: number;
  unrealisedToday: number;
  killSwitch: boolean;
  marketOpen: boolean;
  /** Facts from the conversation that force a confirmation even inside limits. */
  flags: { fromLLM: boolean; fromContext: boolean; repeatedNumber: boolean; lowConfidence: boolean };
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
 * Deterministic risk check. Same input always gives the same verdict. No LLM is involved.
 * BLOCK beats CONFIRM beats EXECUTE; a confirmation can never override a block.
 */
export function evaluateRisk(input: RiskInput): RiskDecision {
  const { order, settings } = input;
  const price = order.price ?? input.ltp;
  const orderValue = price * order.quantity;
  const blocks: string[] = [];
  const confirms: string[] = [];

  if (input.killSwitch) blocks.push("Trading is stopped by the kill switch.");
  if (!input.marketOpen) blocks.push("The market is closed for this segment.");
  if (!settings) blocks.push("Risk limits are not set yet. Open Risk settings first.");

  if (settings) {
    if (settings.restrictedSymbols.includes(order.instrument.name) || settings.restrictedSymbols.includes(order.instrument.tradingsymbol)) {
      blocks.push(`${order.instrument.tradingsymbol} is on your restricted list.`);
    }
    if (orderValue > settings.maxOrderValue) blocks.push(`Order value ${inr(orderValue)} is above your maximum order value of ${inr(settings.maxOrderValue)}.`);
    if (order.lots !== null && order.lots > settings.maxLots) blocks.push(`${order.lots} lots is above your limit of ${settings.maxLots} lots per order.`);
    if (order.quantity > settings.maxQuantity) blocks.push(`Quantity ${order.quantity} is above your limit of ${settings.maxQuantity}.`);

    const dayPnl = input.realisedToday + input.unrealisedToday;
    if (-dayPnl >= settings.dailyLossLimit) blocks.push(`Daily loss limit of ${inr(settings.dailyLossLimit)} is reached.`);

    const existing = input.positions.find((p) => p.tradingsymbol === order.instrument.tradingsymbol && p.quantity !== 0);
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
    const reducing = order.side === "SELL" && existing !== undefined && existing.quantity > 0;
    if (!reducing) {
      if (input.requiredMargin > input.margins.available) blocks.push(`Insufficient margin: need ${inr(input.requiredMargin)}, available ${inr(input.margins.available)}.`);
      else if (total > 0 && (input.margins.used + input.requiredMargin) / total > settings.maxMarginUtilisation) {
        blocks.push(`This would use ${Math.round(((input.margins.used + input.requiredMargin) / total) * 100)}% of your margin, above your ${Math.round(settings.maxMarginUtilisation * 100)}% limit.`);
      }
    }

    if (order.triggerPrice !== null && order.side === "SELL" && existing && existing.quantity > 0) {
      const lossIfHit = (existing.averagePrice - order.triggerPrice) * order.quantity;
      if (lossIfHit > settings.maxLossPerTrade) blocks.push(`This stop loss risks ${inr(lossIfHit)}, above your max loss per trade of ${inr(settings.maxLossPerTrade)}.`);
    }

    if (orderValue > settings.confirmationThreshold) confirms.push(`This order is ${inr(orderValue)}, above your confirmation threshold of ${inr(settings.confirmationThreshold)}.`);
  }

  if (input.flags.fromLLM) confirms.push("I used the AI fallback to understand this.");
  if (input.flags.fromContext) confirms.push("I filled some details from our earlier conversation.");
  if (input.flags.repeatedNumber) confirms.push("I heard a number repeated.");
  if (input.flags.lowConfidence) confirms.push("Part of what you said was unclear.");

  if (blocks.length) return { verdict: "BLOCK", reasons: blocks, orderValue };
  if (confirms.length) return { verdict: "CONFIRM", reasons: confirms, orderValue };
  return { verdict: "EXECUTE", reasons: [], orderValue };
}
