import type { ParsedIntent } from "@buddy/shared";

/** Merge a follow-up answer into the draft intent. Fields heard in the answer win. */
export function mergeIntent(base: ParsedIntent, update: ParsedIntent): ParsedIntent {
  const out: ParsedIntent = { ...base };
  for (const [k, v] of Object.entries(update)) {
    if (v === undefined || k === "numbers" || k === "raw" || k === "source" || k === "confirm") continue;
    (out as unknown as Record<string, unknown>)[k] = v;
  }
  out.numbers = [...base.numbers, ...update.numbers];
  out.raw = `${base.raw} | ${update.raw}`;
  out.source = base.source === "CLAUDE" || update.source === "CLAUDE" ? "CLAUDE" : "RULES";
  return out;
}

/**
 * Guardrail for the LLM fallback: every number the model returns must have been said by the trader.
 * Prevents an invented quantity, strike or price from ever reaching an order.
 */
export function numbersAreGrounded(intent: ParsedIntent, spokenNumbers: number[]): boolean {
  const spoken = new Set(spokenNumbers);
  const fields = [intent.quantity, intent.strike, intent.price, intent.slTrigger];
  return fields.every((n) => n === undefined || spoken.has(n));
}
