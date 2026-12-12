/** Positions panel order: open positions (long or short) first, then closed ones; each group keeps the broker's order. */
export function openFirst<T extends { quantity: number }>(positions: readonly T[]): T[] {
  return [...positions.filter((p) => p.quantity !== 0), ...positions.filter((p) => p.quantity === 0)];
}
