// Shared domain types used by the server, the parser, the risk engine and the web UI.

export type Exchange = "NSE" | "BSE" | "NFO" | "BFO" | "MCX";
export type InstrumentType = "EQ" | "FUT" | "CE" | "PE";

export interface Instrument {
  exchange: Exchange;
  tradingsymbol: string;
  name: string; // underlying name, e.g. NIFTY, RELIANCE
  instrumentType: InstrumentType;
  expiry: string | null; // ISO date for derivatives
  strike: number | null;
  lotSize: number;
  tickSize: number;
  instrumentToken: number;
}

export type Side = "BUY" | "SELL";
export type Product = "MIS" | "CNC" | "NRML";
export type OrderType = "MARKET" | "LIMIT" | "SL" | "SL-M";
export type QtyUnit = "SHARES" | "LOTS" | "RUPEES";

export type Action = "BUY" | "SELL" | "MODIFY" | "CANCEL" | "EXIT" | "SET_SL" | "QUERY";
export type QueryKind = "PNL" | "MARGIN" | "POSITIONS" | "ORDERS";

/** What the parser understood from one utterance. Only fields that were actually heard are set. */
export interface ParsedIntent {
  action?: Action;
  instrumentText?: string;
  strike?: number;
  optionType?: "CE" | "PE";
  kind?: "EQ" | "FUT" | "OPT" | "ETF";
  expiryText?: string;
  quantity?: number;
  unit?: QtyUnit;
  price?: number;
  orderType?: OrderType;
  product?: Product;
  slTrigger?: number;
  slToCost?: boolean;
  fraction?: number; // "aadha" = 0.5
  allPositions?: boolean; // "square off all", "sab nikal do"
  allOfInstrument?: boolean; // "nifty ke dono / saari positions square off": every open position in that instrument
  stopLoss?: boolean; // "cancel the stop loss": the command is about the stop-loss order
  reference?: boolean; // "it", "that", "isko", "add" (more of the same)
  /** The instrument wasn't said: Buddy took the last one from the conversation, so the order is read back for "confirm". */
  fromContext?: boolean;
  query?: QueryKind;
  confirm?: "YES" | "NO";
  numbers: number[]; // every number seen, for hallucination checks
  repeatedNumber?: boolean;
  source: "RULES" | "CLAUDE";
  raw: string;
  /** Exact instrument already resolved earlier in the conversation (working memory). */
  symbol?: string;
}

/** Bumped with every change; shown in the UI and /api/health so a stale server or page is obvious. */
export const BUDDY_VERSION = "1.4.0 · 11 Dec 2026";

/**
 * Order defaults, used whenever the trader doesn't say otherwise. Out of the box: intraday, market order,
 * nearest expiry, 1 lot. Changed by voice ("always carry forward", "always ask price").
 */
export interface TradingPrefs { product?: "MIS" | "CARRY"; orderType?: "MARKET" | "ASK" }

/** Built-in defaults, the same ones the Buddy desktop app uses. */
export const ORDER_DEFAULTS = { product: "MIS", orderType: "MARKET", expiry: "nearest", lots: 1 } as const;

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const cap = (m: string) => m.charAt(0) + m.slice(1).toLowerCase();

/** Human name for an instrument: "NIFTY 24000 CE · 1 Dec", "NIFTY Dec FUT", "RELIANCE". */
export function displayName(ins: Instrument): string {
  if (ins.instrumentType === "EQ") return ins.tradingsymbol;
  const d = ins.expiry ? `${Number(ins.expiry.slice(8, 10))} ${cap(MONTHS[Number(ins.expiry.slice(5, 7)) - 1] ?? "")}` : "";
  if (ins.instrumentType === "FUT") return `${ins.name} ${d} FUT`.replace(/\s+/g, " ");
  return `${ins.name} ${ins.strike} ${ins.instrumentType}${d ? ` · ${d}` : ""}`;
}

/** Same idea from a symbol alone (UI tables): handles demo and Kite monthly formats, otherwise returns the symbol. */
export function prettySymbol(sym: string): string {
  const demo = sym.match(/^([A-Z&-]+?)(\d{2})(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)(\d{2})(\d+)(CE|PE)$/);
  if (demo) return `${demo[1]} ${demo[5]} ${demo[6]} · ${Number(demo[4])} ${cap(demo[3]!)}`;
  const monthly = sym.match(/^([A-Z&-]+?)(\d{2})(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)(\d+)(CE|PE)$/);
  if (monthly) return `${monthly[1]} ${monthly[4]} ${monthly[5]} · ${cap(monthly[3]!)}`;
  const fut = sym.match(/^([A-Z&-]+?)(\d{2})(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)FUT$/);
  if (fut) return `${fut[1]} ${cap(fut[3]!)} FUT`;
  return sym;
}

export interface OrderRequest {
  instrument: Instrument;
  side: Side;
  quantity: number; // always in units/shares, never lots
  lots: number | null;
  product: Product;
  orderType: OrderType;
  price: number | null;
  triggerPrice: number | null;
  tag: string;
}

export type OrderStatus = "SUBMITTED" | "OPEN" | "PARTIAL" | "COMPLETE" | "REJECTED" | "CANCELLED" | "TRIGGER_PENDING";

export interface Order {
  id: string;
  tag: string;
  tradingsymbol: string;
  exchange: Exchange;
  side: Side;
  quantity: number;
  filledQuantity: number;
  averagePrice: number;
  price: number | null;
  triggerPrice: number | null;
  orderType: OrderType;
  product: Product;
  status: OrderStatus;
  statusMessage?: string;
  timestamp: string;
}

export interface Position {
  tradingsymbol: string;
  exchange: Exchange;
  product: Product;
  quantity: number; // net, signed
  averagePrice: number;
  ltp: number;
  realised: number;
  unrealised: number;
  /**
   * Today's P&L, counted from yesterday's close for a position carried overnight (Kite's m2m; paper's day figure).
   * When absent, today's P&L is realised + unrealised.
   */
  dayPnl?: number;
  stopLoss: number | null;
  target: number | null;
}

/** Today's P&L across positions: what the daily loss limit and "today's P&L" use. */
export const todayPnl = (positions: Position[]) => positions.reduce((a, p) => a + (p.dayPnl ?? p.realised + p.unrealised), 0);

export interface Margins {
  available: number;
  used: number;
}

export interface RiskSettings {
  maxOrderValue: number;
  maxQuantity: number;
  maxLots: number;
  maxLossPerTrade: number;
  dailyLossLimit: number;
  maxOpenPositions: number;
  maxMarginUtilisation: number; // 0..1
  restrictedSymbols: string[];
  allowShorting: boolean;
}

export type UiState =
  | "idle"
  | "listening"
  | "processing"
  | "responding"
  | "clarification"
  | "executing"
  | "completed"
  | "error";

export interface HealthStatus {
  server: "ok";
  whisper: "ok" | "unavailable";
  /** Cloud speech-to-text (OpenAI Whisper API). Used first when a key is set; the local whisper is the fallback. */
  openai: "key not set" | "ready";
  kite: "not configured" | "login required" | "connected";
  /** The Zerodha account of today's session (from Kite's profile), when connected. */
  kiteAccount?: { userId: string; userName: string };
  claude: "key not set" | "ready";
  market: "demo" | "kite";
  mode: "PAPER" | "LIVE";
  liveAllowed: boolean;
  ipGuard: "not configured" | "match" | "mismatch" | "unknown";
  /** Kill switch state, so every screen stays in sync when it is set by voice. */
  killSwitch?: boolean;
  /** Desktop push-to-talk: macOS Input Monitoring permission for the key helper. */
  keysPermission?: "granted" | "denied" | "unavailable";
  version?: string;
}

export interface OrderCard {
  intentId: string;
  summary: string;
  side: Side;
  tradingsymbol: string;
  quantity: number;
  lots: number | null;
  price: number | null;
  orderType: OrderType;
  product: Product;
  value: number;
  reason?: string;
}

/** The signed-in Buddy account (desktop app). "disabled" = no accounts service configured: single local user. */
export interface AccountUser { id: string; email: string; emailVerified: boolean; username: string | null; name: string }
/**
 * `reconnecting`: a saved login exists but the account service didn't answer yet (e.g. waking up); Buddy keeps retrying.
 * `syncing`: signed in from this device's saved copy while the account service confirms the login (paper only until then).
 * `ended`: why the last session ended (shown once on the login screen).
 */
export type AccountState = { status: "disabled" } | { status: "signed_out"; reconnecting?: boolean; ended?: string } | { status: "signed_in"; user: AccountUser; syncing?: boolean };

/** How long a command took: speech-to-text, and from hearing it to Buddy's answer (order placed, if any). */
export interface Timing { sttMs?: number; stt?: "cloud" | "local"; totalMs: number }

/** Messages the server sends to the browser over the WebSocket. */
export type ServerMessage =
  | { type: "state"; state: UiState }
  | { type: "transcript"; text: string; source: "voice" | "text" }
  | { type: "reply"; text: string; speak: boolean; timing?: Timing }
  | { type: "orderCard"; card: OrderCard | null }
  | { type: "positions"; positions: Position[] }
  | { type: "orders"; orders: Order[] }
  | { type: "pnl"; realised: number; unrealised: number; total: number; margins: Margins }
  | { type: "health"; health: HealthStatus }
  | { type: "ticks"; ticks: Record<string, number> }
  | { type: "risk"; settings: RiskSettings; dailyLossUsed: number }
  /** Working memory made visible: the order being built and what is still missing. */
  | { type: "draft"; text: string | null }
  /** The signed-in account changed (log in, log out, email verified). */
  | { type: "account"; account: AccountState }
  /** One pipeline stage's outcome for the latest command (drives the Flow diagram). Display only. */
  | { type: "trace"; stage: TraceStage; status: TraceStatus; detail?: string }
  /**
   * Push-to-talk (desktop): the talk key went down or up, or the pill was clicked. The pill records while down;
   * the main window pauses its own mic. `cancelled`: discard the recording. `bargeIn`: started while Buddy spoke.
   */
  | { type: "ptt"; down: boolean; cancelled?: boolean; bargeIn?: boolean }
  /** The live mic (double-tap the talk key): the main window's always-on mic, each command run as it is said. */
  | { type: "liveMic"; on: boolean };

/** Modifier keys the desktop key helper reports; one of them is the push-to-talk key. */
/** Where the floating pill sits: the centre of that side of the screen. */
export type PillPosition = "bottom" | "top" | "left" | "right";
export type TalkKeyName = "leftOption" | "rightOption" | "leftCommand" | "rightCommand" | "leftControl" | "rightControl" | "leftShift" | "rightShift" | "fn";

/** Stages a command passes through, in order. */
export const TRACE_STAGES = ["speech", "rules", "claude", "resolver", "risk", "broker"] as const;
export type TraceStage = (typeof TRACE_STAGES)[number];
export type TraceStatus = "ok" | "skip" | "ask" | "confirm" | "block" | "error";

/** Messages the browser sends to the server. */
export type ClientMessage =
  | { type: "text"; text: string; source?: "voice" | "text"; bargeIn?: boolean }
  | { type: "audio"; wavBase64: string; bargeIn?: boolean; source?: "pill" }
  /** The pill was clicked to start or stop talking (works like holding the talk key). */
  | { type: "ptt"; down: boolean; cancel?: boolean }
  /** The pill's ✕ while the live mic is on: switch it off. */
  | { type: "liveMic"; on: boolean }
  /** The pill's visible size in px, so its window can match it (transparent window areas aren't click-through). */
  | { type: "pillSize"; width: number; height: number }
  | { type: "confirm" }
  | { type: "cancel" }
  | { type: "mic"; on: boolean }
  | { type: "speaking"; speaking: boolean }
  | { type: "risk:save"; settings: RiskSettings };
