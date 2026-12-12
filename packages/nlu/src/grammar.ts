import type { Action, OrderType, ParsedIntent, Product, QueryKind, QtyUnit } from "@buddy/shared";
import { normalize } from "./normalize.js";

const BUY = new Set(["buy", "kharido", "kharid", "kharidna", "lelo", "lena", "long", "purchase", "add"]);
const SELL = new Set(["sell", "becho", "bech", "bechna", "short"]);
const EXIT = new Set(["exit", "nikalo", "nikal", "close", "squareoff"]);
const CANCEL = new Set(["cancel", "hatao", "remove", "delete"]);
// "hata do" alone is too vague to cancel by rule ("woh wala hata do" goes to the AI and waits for confirm);
// next to "stop loss" it is clear.
const HATA = new Set(["hata", "hatado"]);
const MODIFY = new Set(["make", "change", "modify", "instead", "move", "badlo", "update", "jagah", "replace", "correction"]);
const REFERENCE = new Set(["it", "that", "isko", "usko", "isse", "use", "ise", "same", "wahi", "wohi", "previous", "pichla", "pehle"]);
const YES = new Set(["yes", "haan", "ha", "han", "confirm", "confirmed", "ok", "okay", "correct", "sahi", "yep", "yeah"]);
const NO = new Set(["no", "nahi", "nahin", "nope", "mat", "galat", "wrong"]);

const UNIT_WORDS: Record<string, QtyUnit> = {
  lot: "LOTS", lots: "LOTS", quantity: "SHARES", shares: "SHARES", share: "SHARES", units: "SHARES", unit: "SHARES",
  rupees: "RUPEES", rupee: "RUPEES", rs: "RUPEES", rupaye: "RUPEES", rupay: "RUPEES", worth: "RUPEES",
};
const PRODUCTS: Record<string, Product> = {
  intraday: "MIS", mis: "MIS", delivery: "CNC", cnc: "CNC", carry: "NRML", nrml: "NRML", overnight: "NRML", positional: "NRML", normal: "NRML",
};
const QUERIES: Record<string, QueryKind> = {
  pnl: "PNL", profit: "PNL", munafa: "PNL", nuksan: "PNL", margin: "MARGIN", funds: "MARGIN", fund: "MARGIN", balance: "MARGIN",
  positions: "POSITIONS", orders: "ORDERS", order_book: "ORDERS",
};
const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7,
  aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};
const PRICE_BEFORE = new Set(["limit", "at", "price", "rate", "par"]);
const FILLERS = new Set([
  "buddy", "hey", "hi", "please", "plz", "ka", "ki", "ke", "ko", "wala", "wali", "wale", "karo", "kar", "kardo", "do", "de", "dena",
  "dijiye", "of", "the", "a", "an", "for", "me", "mera", "meri", "mere", "my", "i", "want", "to", "hai", "hain", "ho", "chahiye",
  "se", "aur", "or", "more", "and", "in", "mein", "main", "is", "us", "ye", "yeh", "mujhe", "lo", "le", "na", "abhi", "now", "order", "place",
  "kitna", "kitne", "hua", "aaj", "today", "how", "much", "what", "whats", "s", "my", "total", "overall", "available", "kya", "batao",
  "tell", "show", "check", "dikhao", "with", "on", "by", "put_order", "trade", "lagao", "laga", "stock", "shares_of", "price", "market",
  "limit", "rate", "at", "par", "pe_at", "sl", "cost", "stop", "loss", "half", "aadha", "aadhi", "all", "poora", "pura", "sab", "ek",
  "option", "options", "future", "futures", "fut", "etf", "expiry", "weekly", "monthly", "week", "next", "this", "current",
  "instead", "make", "change", "modify", "move", "update", "badlo", "set", "lagado", "rakho", "rakh", "tak", "till",
  "have", "has", "got", "many", "left", "bacha", "remaining", "karna", "money", "mere_paas", "paas", "kar_do",
  "instrument", "already", "told", "said", "bola", "bataya", "maine", "jo", "tha", "thi", "wala", "one_more", "again", "phir", "se",
  "jagah", "replace", "correction", "sorry", "no", "i", "meant", "mean", "matlab", "actually", "just", "only", "sirf",
  "everything", "saare", "sare", "saari", "sabhi", "dono", "donon", "both", "position", "off", "immediately", "fast", "jaldi", "turant",
]);
const ALL_WORDS = ["all", "sab", "sabhi", "saare", "sare", "saari", "everything"];
/** "dono", "both": with an instrument, every position in it (without one they say nothing about how many). */
const BOTH_WORDS = ["dono", "donon", "both"];

function isNum(t: string | undefined): t is string {
  return t !== undefined && /^\d+(\.\d+)?$/.test(t);
}

/**
 * Deterministic parser: turns one transcript into a ParsedIntent. It only sets fields it actually heard.
 */
export function parseCommand(input: string): ParsedIntent {
  const norm = normalize(input);
  const t = norm.tokens;
  const intent: ParsedIntent = { numbers: norm.numbers, source: "RULES", raw: input };
  if (norm.repeatedNumber) intent.repeatedNumber = true;
  const used = new Set<number>();
  const mark = (...idx: number[]) => idx.forEach((i) => used.add(i));

  const has = (set: Set<string>) => t.some((w) => set.has(w));
  const hasOption = t.some((w) => ["ce", "call", "calls", "pe", "put", "puts"].includes(w));

  // --- confirmations (only meaningful when the conversation is waiting for one) ---
  if (t.length <= 3 && has(YES)) intent.confirm = "YES";
  if (t.length <= 3 && has(NO) && !intent.confirm) intent.confirm = "NO";

  // --- action ---
  let action: Action | undefined;
  const slIdx = t.indexOf("sl");
  // "cancel the stop loss", "SL hata do": cancel the stop-loss order, not set one.
  if (slIdx >= 0 && (has(CANCEL) || has(HATA))) { action = "CANCEL"; intent.stopLoss = true; }
  else if (slIdx >= 0 || (t.includes("cost") && (has(MODIFY) || t.includes("move")))) action = "SET_SL";
  else if (has(CANCEL)) action = "CANCEL";
  else if (has(EXIT)) action = "EXIT";
  else if (has(BUY)) action = "BUY";
  else if (has(SELL)) action = "SELL";
  else if (has(MODIFY)) action = "MODIFY";
  if (action) intent.action = action;
  if (has(REFERENCE) || t.includes("instead")) intent.reference = true;
  // "5 lot add kar do": buy more of what you are trading.
  if (action === "BUY" && t.includes("add")) intent.reference = true;
  if (t.some((w) => ["half", "aadha", "aadhi"].includes(w))) intent.fraction = 0.5;
  if (t.some((w) => ["all", "poora", "pura", "sab"].includes(w)) && action === "EXIT") intent.fraction = 1;
  if (action === "SET_SL" && t.includes("cost")) intent.slToCost = true;

  // --- query ---
  for (const w of t) {
    const q = QUERIES[w];
    if (q && !action) { intent.action = "QUERY"; intent.query = q; break; }
  }
  if (!intent.action && t.includes("loss") && !t.includes("stop")) { intent.action = "QUERY"; intent.query = "PNL"; }

  // --- product / order type / option type / kind ---
  t.forEach((w, i) => {
    const p = PRODUCTS[w];
    if (p) { intent.product = p; mark(i); }
    if (w === "forward" && t[i - 1] === "carry") mark(i);
    if (w === "market") { intent.orderType = "MARKET"; mark(i); }
    if (w === "ce" || w === "call" || w === "calls") { intent.optionType = "CE"; intent.kind = "OPT"; mark(i); }
    if ((w === "put" || w === "puts")) { intent.optionType = "PE"; intent.kind = "OPT"; mark(i); }
    if (w === "fut" || w === "future" || w === "futures") { intent.kind = "FUT"; mark(i); }
    if (w === "etf") { intent.kind = "ETF"; mark(i); }
    if (w === "option" || w === "options") { intent.kind = intent.kind ?? "OPT"; mark(i); }
  });

  // "pe" is both "put" and Hinglish "at". After a strike-like number with no CE present it means put.
  t.forEach((w, i) => {
    if (w !== "pe") return;
    const prev = t[i - 1];
    const sharesSaid = t.some((x) => UNIT_WORDS[x] === "SHARES" || UNIT_WORDS[x] === "RUPEES") && !t.some((x) => x === "lot" || x === "lots");
    const strikeLike = isNum(prev) && Number(prev) >= 1000 && Number(prev) % 50 === 0 && !sharesSaid;
    if (strikeLike && intent.optionType !== "CE" && !t.slice(i + 1).some(isNum)) {
      intent.optionType = "PE"; intent.kind = "OPT"; mark(i); used.add(i - 1); intent.strike = Number(prev);
    } else if (strikeLike && intent.optionType !== "CE" && t.slice(i + 1, i + 4).some((x) => x in UNIT_WORDS)) {
      intent.optionType = "PE"; intent.kind = "OPT"; mark(i); used.add(i - 1); intent.strike = Number(prev);
    } else {
      mark(i); // treat as "at"
    }
  });

  // --- expiry: "<day> <month>" or "<month> <day>" ---
  t.forEach((w, i) => {
    const m = MONTHS[w];
    if (!m) return;
    if (isNum(t[i - 1]) && Number(t[i - 1]) <= 31) { intent.expiryText = `${t[i - 1]} ${w}`; mark(i, i - 1); }
    else if (isNum(t[i + 1]) && Number(t[i + 1]) <= 31) { intent.expiryText = `${t[i + 1]} ${w}`; mark(i, i + 1); }
    else { intent.expiryText = w; mark(i); }
  });
  if (t.includes("next") && t.includes("week")) intent.expiryText = "next week";
  else if (t.includes("this") && t.includes("week")) intent.expiryText = "this week";
  else if (t.includes("monthly")) intent.expiryText = intent.expiryText ?? "monthly";

  // --- numbers ---
  t.forEach((w, i) => {
    if (!isNum(w) || used.has(i)) return;
    const n = Number(w);
    const next = t[i + 1];
    const next2 = t[i + 2];
    const prev = t[i - 1];
    const prev2 = t[i - 2];
    const unit = next ? UNIT_WORDS[next] : undefined;
    const unitAfterFiller = next && FILLERS.has(next) && next2 ? UNIT_WORDS[next2] : undefined;
    if (prev === "rupees" || prev === "rs") { intent.quantity = n; intent.unit = "RUPEES"; mark(i, i - 1); return; }
    if (unit) { intent.quantity = n; intent.unit = unit; mark(i, i + 1); return; }
    if (unitAfterFiller && unitAfterFiller !== "RUPEES") { intent.quantity = n; intent.unit = unitAfterFiller; mark(i, i + 2); return; }
    if (slIdx >= 0 && i > slIdx && i - slIdx <= 4 && intent.slTrigger === undefined && !intent.slToCost) { intent.slTrigger = n; mark(i); return; }
    if ((prev && PRICE_BEFORE.has(prev)) || (prev2 && PRICE_BEFORE.has(prev2) && prev && FILLERS.has(prev))) {
      if (intent.action === "MODIFY" || intent.action === "SET_SL") { intent.price = n; mark(i); return; }
      intent.price = n; intent.orderType = "LIMIT"; mark(i); return;
    }
    if (next === "pe" || next === "par") { intent.price = n; if (intent.action !== "SET_SL" && intent.action !== "MODIFY") intent.orderType = "LIMIT"; mark(i, i + 1); return; }
    const adjacentOption = ["ce", "call", "calls", "pe", "put", "puts"].includes(next ?? "") || ["ce", "call", "pe", "put"].includes(prev ?? "");
    if (adjacentOption || (hasOption && intent.strike === undefined && n >= 100 && n % 50 === 0)) {
      if (intent.strike === undefined) { intent.strike = n; mark(i); return; }
    }
  });
  // Leftover numbers: a bare quantity with no unit (the conversation asks for the unit).
  t.forEach((w, i) => {
    if (!isNum(w) || used.has(i)) return;
    const n = Number(w);
    if (intent.action === "MODIFY" && intent.reference && intent.price === undefined && intent.quantity === undefined && t[i - 1] === "to") {
      intent.price = n; mark(i); return;
    }
    if (intent.action === "SET_SL" && intent.slTrigger === undefined && !intent.slToCost) { intent.slTrigger = n; mark(i); return; }
    if (intent.quantity !== undefined && intent.strike === undefined && n >= 1000 && n % 50 === 0 && intent.unit !== "RUPEES") { intent.strike = n; mark(i); return; }
    if (intent.quantity === undefined) { intent.quantity = n; mark(i); return; }
  });

  // --- instrument text: what remains after removing keywords and fillers ---
  const keywordSets = [BUY, SELL, EXIT, CANCEL, HATA, MODIFY, REFERENCE, YES, NO];
  const words = t.filter((w, i) => {
    if (used.has(i) || isNum(w)) return false;
    if (FILLERS.has(w)) return false;
    if (keywordSets.some((s) => s.has(w))) return false;
    if (w in UNIT_WORDS || w in PRODUCTS || w in QUERIES || w in MONTHS) return false;
    if (["ce", "pe", "call", "put", "calls", "puts", "forward", "loss", "pnl", "week", "quantity"].includes(w)) return false;
    return true;
  });
  if (words.length > 0) intent.instrumentText = words.join(" ");
  // "lots" was said but no number was understood (e.g. a misheard "paanch"): ask, never fall back to 1 lot.
  if (intent.quantity === undefined && intent.unit === undefined && t.some((w) => w === "lot" || w === "lots")) intent.unit = "LOTS";
  // "square off all", "sab nikal do": every open position, not just the last one.
  if (intent.action === "EXIT" && !intent.instrumentText && !intent.reference && t.some((w) => ALL_WORDS.includes(w))) intent.allPositions = true;
  if (intent.action === "EXIT" && intent.instrumentText && !intent.reference && t.some((w) => ALL_WORDS.includes(w) || BOTH_WORDS.includes(w))) intent.allOfInstrument = true;

  if (intent.orderType === undefined && intent.price !== undefined && intent.action !== "SET_SL" && intent.action !== "MODIFY") intent.orderType = "LIMIT";
  return intent;
}

export type { OrderType };
