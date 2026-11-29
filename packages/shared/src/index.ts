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
  reference?: boolean; // "it", "that", "isko"
  query?: QueryKind;
  confirm?: "YES" | "NO";
  numbers: number[]; // every number seen, for hallucination checks
  repeatedNumber?: boolean;
  source: "RULES" | "CLAUDE";
  raw: string;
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
  stopLoss: number | null;
  target: number | null;
}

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
  confirmationThreshold: number; // order value in rupees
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
  kite: "not configured" | "login required" | "connected";
  claude: "key not set" | "ready";
  market: "demo" | "kite";
  mode: "PAPER" | "LIVE";
  liveAllowed: boolean;
  ipGuard: "not configured" | "match" | "mismatch" | "unknown";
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
  needsConfirm: boolean;
  reason?: string;
}

/** Messages the server sends to the browser over the WebSocket. */
export type ServerMessage =
  | { type: "state"; state: UiState }
  | { type: "transcript"; text: string; source: "voice" | "text" }
  | { type: "reply"; text: string; speak: boolean }
  | { type: "orderCard"; card: OrderCard | null }
  | { type: "positions"; positions: Position[] }
  | { type: "orders"; orders: Order[] }
  | { type: "pnl"; realised: number; unrealised: number; total: number; margins: Margins }
  | { type: "health"; health: HealthStatus }
  | { type: "ticks"; ticks: Record<string, number> }
  | { type: "risk"; settings: RiskSettings; dailyLossUsed: number };

/** Messages the browser sends to the server. */
export type ClientMessage =
  | { type: "text"; text: string; source?: "voice" | "text" }
  | { type: "audio"; wavBase64: string }
  | { type: "confirm" }
  | { type: "cancel" }
  | { type: "mic"; on: boolean }
  | { type: "speaking"; speaking: boolean }
  | { type: "risk:save"; settings: RiskSettings };
