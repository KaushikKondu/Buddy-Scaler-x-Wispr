import { displayName, prettySymbol, todayPnl, type Instrument, type Margins, type Order, type OrderCard, type OrderRequest, type ParsedIntent, type Position, type RiskSettings, type ServerMessage, type Timing, type TraceStage, type TraceStatus, type TradingPrefs, type UiState } from "@buddy/shared";
import { mergeIntent, normalize, parseCommand, type InstrumentResolver, type Resolution } from "@buddy/nlu";
import { evaluateRisk, roundToTick } from "@buddy/risk";
import { BrokerError, type Broker } from "@buddy/broker";
import type { MarketData } from "./market/types.js";

export interface ConversationDeps {
  resolver: () => InstrumentResolver;
  market: () => MarketData;
  broker: () => Broker;
  mode: () => "PAPER" | "LIVE";
  /** Returns a reason when live orders must not go out (session, IP guard, ALLOW_LIVE); null when OK or in paper mode. */
  liveGate: () => Promise<string | null>;
  risk: () => RiskSettings | null;
  killSwitch: { get: () => boolean; set: (on: boolean) => void };
  claude: { ready: boolean; parse: (text: string, ctx: string) => Promise<ParsedIntent | null> };
  send: (m: ServerMessage) => void;
  /** Called after Buddy places, changes or cancels an order: marks the snapshot stale and reloads it. */
  refresh: () => Promise<void>;
  /**
   * In-memory portfolio (positions, orders, margins) kept fresh by websocket order updates and a background
   * refresh. Pre-trade checks read it instead of calling the broker, so placing an order needs one API call.
   */
  snapshot: (maxAgeMs?: number) => Promise<{ positions: Position[]; orders: Order[]; margins: Margins }>;
  audit: (event: string, data: unknown) => void;
  /** Long-term memory: order defaults the trader changed by voice (intraday, market, nearest expiry, 1 lot otherwise). */
  prefs: { get: () => TradingPrefs; set: (p: TradingPrefs) => void };
  /** Save new risk limits (changed by voice, after confirmation when a limit is loosened). */
  setRisk: (r: RiskSettings) => Promise<void>;
  now?: () => number;
}

type Ask = { slot: string; question: string; options?: Array<{ label: string; value: string }> };
// Rule-parsed orders inside your risk limits never wait for a "confirm". Three things do:
// loosening a risk limit, an order the Claude fallback worked out ("order"), and a Claude-parsed
// cancel / modify / square-off-all ("intent"), which is re-run once confirmed.
type Pending =
  | { kind: "risk"; settings: RiskSettings; expires: number; say: string }
  | { kind: "order"; req: OrderRequest; summary: string; preface?: string; exitOf?: number; expires: number }
  | { kind: "intent"; draft: ParsedIntent; expires: number };
const DROPPED: Record<Pending["kind"], string> = {
  risk: "Okay, your limits are unchanged.",
  order: "Okay, I won't place that order.",
  intent: "Okay, I won't do that.",
};
const OPEN_STATES = ["OPEN", "PARTIAL", "TRIGGER_PENDING"];
const FNO_INDICES = ["NIFTY", "BANKNIFTY", "FINNIFTY", "MIDCPNIFTY", "SENSEX", "BANKEX"];

const CONFIRM_WINDOW_MS = 15_000;
const WORKING_MEMORY_MS = 5 * 60_000; // a half-built or blocked order is remembered for 5 minutes
const CONTEXT_MS = 10 * 60_000; // "it", "that", "same" refer back up to 10 minutes
const SLOT_LABEL: Record<string, string> = {
  instrument: "instrument", kind: "ETF, futures or option", optionType: "call or put", expiry: "expiry", strike: "strike",
  product: "intraday or carry", orderType: "market or limit", price: "price", quantity: "quantity", unit: "lots or quantity",
  action: "buy or sell", position: "which position", slTrigger: "stop-loss price",
};
const inr = (n: number) => {
  const r = Math.round(n * 100) / 100;
  return `₹${r.toLocaleString("en-IN", { minimumFractionDigits: Number.isInteger(r) ? 0 : 2, maximumFractionDigits: 2 })}`;
};
let tagSeq = 0;
const newTag = () => `B${Date.now().toString(36)}${(tagSeq++ % 1296).toString(36)}`.slice(0, 20).toUpperCase();

export class Conversation {
  private draft: ParsedIntent | null = null;
  private ask: Ask | null = null;
  private pending: Pending | null = null;
  private verify: { field: "quantity" | "strike" | "price" } | null = null;
  private verified = new Set<string>();
  private uncertain = new Set<number>();
  private busy = false;
  /** True only while re-running a Claude-parsed command the trader has just confirmed. */
  private llmConfirmed = false;
  private ctx: { symbol?: string; orderId?: string; lastAction?: string; at: number } = { at: 0 };
  private now: () => number;
  // Memory layers: (1) working memory = draft/ask; (2) last order attempt; (3) conversation turns; (4) prefs via deps.
  private last: { draft: ParsedIntent; at: number; outcome: "blocked" | "cancelled" | "placed" } | null = null;
  private turns: Array<{ who: "trader" | "buddy"; text: string; at: number }> = [];
  private lastReply = { text: "", at: 0 };
  private touched = 0;
  // Timing of the command being handled (shown in the UI as "heard in … · done in …").
  private t0 = 0;
  private sttMs: number | undefined;
  private stt: "cloud" | "local" | undefined;
  // Orders sent to the broker but not filled yet: Buddy announces the fill (or rejection) when it arrives.
  private tracking = new Map<string, { until: number; summary: string }>();

  constructor(private d: ConversationDeps) { this.now = d.now ?? Date.now; }

  // ---------- output helpers ----------
  private state(s: UiState) { this.d.send({ type: "state", state: s }); }
  /** Display-only breadcrumb for the pipeline diagram. Never affects decisions. */
  private trace(stage: TraceStage, status: TraceStatus, detail?: string) { this.d.send({ type: "trace", stage, status, detail }); }
  private reply(text: string, state: UiState = "responding") {
    const timing: Timing | undefined = this.t0 ? { sttMs: this.sttMs, stt: this.stt, totalMs: Math.max(0, this.now() - this.t0) } : undefined;
    this.d.send({ type: "reply", text, speak: true, timing });
    this.state(state);
    this.d.audit("reply", { text });
    this.remember("buddy", text);
    this.lastReply = { text, at: this.now() };
    this.d.send({ type: "draft", text: this.draft && this.ask ? this.describeDraft(this.draft, this.ask.slot) : null });
  }
  private remember(who: "trader" | "buddy", text: string) {
    this.turns.push({ who, text, at: this.now() });
    if (this.turns.length > 20) this.turns.shift();
  }

  /** The order being built, in plain words, for the on-screen memory chip. */
  describeDraft(d: ParsedIntent, waiting?: string): string {
    const parts: string[] = [];
    if (d.action) parts.push(d.action.charAt(0) + d.action.slice(1).toLowerCase());
    const ins = d.symbol ? this.d.resolver().get(d.symbol) : undefined;
    if (ins) parts.push(displayName(ins));
    else {
      if (d.instrumentText) parts.push(d.instrumentText.toUpperCase());
      if (d.strike !== undefined) parts.push(String(d.strike));
      if (d.optionType) parts.push(d.optionType);
      else if (d.kind === "FUT") parts.push("FUT");
      else if (d.kind === "ETF") parts.push("ETF");
      if (d.expiryText) parts.push(d.expiryText);
    }
    if (d.quantity !== undefined) parts.push(`${d.quantity} ${d.unit === "LOTS" ? (d.quantity === 1 ? "lot" : "lots") : d.unit === "RUPEES" ? "rupees" : "qty"}`);
    if (d.product) parts.push(d.product === "MIS" ? "intraday" : d.product === "CNC" ? "delivery" : "carry forward");
    if (d.orderType) parts.push(d.orderType === "LIMIT" && d.price !== undefined ? `limit ${d.price}` : d.orderType.toLowerCase());
    const head = parts.join(" · ") || "New order";
    return waiting ? `${head} — waiting for ${SLOT_LABEL[waiting] ?? waiting}` : head;
  }
  private repeats = { slot: "", count: 0 };
  private askUser(a: Ask) {
    this.repeats = this.repeats.slot === a.slot ? { slot: a.slot, count: this.repeats.count + 1 } : { slot: a.slot, count: 1 };
    if (this.repeats.count > 3) {
      this.reset(); this.repeats = { slot: "", count: 0 };
      this.reply("Let's start over. Say the whole order, for example: buy 1 lot Nifty 24500 put, intraday, market.", "error");
      return;
    }
    this.ask = a;
    this.reply(a.question, "clarification");
  }
  private reset() { this.draft = null; this.ask = null; this.verify = null; this.verified.clear(); this.uncertain.clear(); this.repeats = { slot: "", count: 0 }; }

  /** Turning the mic off only stops listening. The half-built order and context stay, so the trader can continue by typing. */
  micOff() { /* nothing to clear: capture already stopped in the browser */ }

  get isBusy() { return this.busy; }

  // ---------- entry point ----------
  async handle(text: string, opts: { uncertainNumbers?: number[]; bargeIn?: boolean; voice?: boolean; sttMs?: number; stt?: "cloud" | "local"; ptt?: boolean } = {}): Promise<void> {
    this.t0 = this.now() - (opts.sttMs ?? 0);
    this.sttMs = opts.sttMs;
    this.stt = opts.stt;
    try { await this.handleInner(text, opts); } finally { this.t0 = 0; this.sttMs = undefined; this.stt = undefined; }
  }

  private async handleInner(text: string, opts: { uncertainNumbers?: number[]; bargeIn?: boolean; voice?: boolean; ptt?: boolean }): Promise<void> {
    this.d.audit("utterance", { text, bargeIn: opts.bargeIn, voice: opts.voice });
    // Buddy's own voice coming back through the mic (laptop speakers) must never be treated as a command.
    // Push-to-talk stops Buddy's voice at key-down and keeps it quiet during the hold: what the pill recorded is
    // the trader, never Buddy's echo (answering "Did you mean A, or B?" repeats Buddy's words on purpose).
    if ((opts.voice || opts.bargeIn) && !opts.ptt && this.isEcho(text, !!opts.bargeIn)) { this.d.audit("echo_dropped", { text }); this.state("listening"); return; }
    this.remember("trader", text);
    if (this.busy) { this.reply("Still placing your last order. One moment."); return; }
    this.state("processing");
    const norm = normalize(text);
    if (/\b(stop trading|kill switch)\b/.test(norm.text)) {
      this.d.killSwitch.set(true); this.reset(); this.dropPending(); this.d.send({ type: "orderCard", card: null });
      this.reply("Kill switch is on. No new orders until you turn it off on screen. You can still square off.", "completed");
      return;
    }
    if (/\b(go live|live mode|live trading)\b/.test(norm.text)) {
      this.reply("Switching to live trading needs the on-screen confirmation. I can't do it by voice.");
      return;
    }
    if (this.handlePreference(norm.text)) return;
    if (await this.handleLimitChange(norm.text)) return;

    // Forget stale memory.
    const now = this.now();
    if (this.ctx.at && now - this.ctx.at > CONTEXT_MS) this.ctx = { at: 0 };
    if (this.last && now - this.last.at > WORKING_MEMORY_MS) this.last = null;
    if (this.draft && this.touched && now - this.touched > WORKING_MEMORY_MS) this.reset();
    this.touched = now;

    let p = parseCommand(text);
    this.trace("rules", p.action || p.confirm || this.ask || this.pending || this.verify ? "ok" : "skip", p.action ?? (p.confirm ? `confirm ${p.confirm.toLowerCase()}` : this.ask ? `answer · ${this.ask.slot}` : "no action"));
    // "the instrument I already told" etc.: words that name no instrument fall back to what we already know.
    if (p.instrumentText && !this.ask && (this.draft || this.last || this.ctx.symbol || this.pending) && this.d.resolver().isUnknown(p.instrumentText)) {
      delete p.instrumentText;
    }

    // 1. Waiting for "confirm" (a looser risk limit, or something the Claude fallback parsed)?
    if (this.pending) {
      if (now > this.pending.expires) this.dropPending();
      else if (p.confirm === "YES") {
        if (opts.bargeIn) { this.reply("I was still speaking. Please say confirm again.", "clarification"); return; }
        await this.confirmPending(); return;
      } else if (p.confirm === "NO" || (p.action === "CANCEL" && !p.instrumentText)) {
        const kind = this.pending.kind;
        this.dropPending(); this.reset();
        this.reply(DROPPED[kind], "completed"); return;
      } else this.dropPending();
    }

    // 2. A number the speech model wasn't sure about: the trader repeats it once and Buddy carries on.
    if (this.verify && this.draft) {
      const n = p.numbers[0];
      if (n === undefined) { this.reply(`Please say just the ${this.verify.field}.`, "clarification"); return; }
      (this.draft as unknown as Record<string, number>)[this.verify.field] = n;
      this.verified.add(this.verify.field); this.verify = null;
      await this.process(); return;
    }

    for (const n of opts.uncertainNumbers ?? []) this.uncertain.add(n);

    // 3. Answering a clarification question, correcting the last attempt, or a new command?
    if (this.draft && this.ask?.slot === "instrument" && this.ask.options?.length && p.confirm === "YES" && !p.instrumentText) {
      // "yes" to "Did you mean X?" is X; to a choice of several, ask which one.
      const options = this.ask.options;
      if (options.length > 1) { this.askUser({ ...this.ask, question: `Which one: ${options.map((o) => o.label).join(", or ")}?` }); return; }
      p = { ...p, instrumentText: options[0]!.value };
    }
    if (this.draft && this.ask) {
      const answersAction = this.ask.slot === "action" && (p.action === "BUY" || p.action === "SELL");
      // "5 lot aur add kardo" while Buddy waits for an instrument is a new command about the last one, not a name.
      const addsMore = this.ask.slot === "instrument" && p.action === "BUY" && !!p.reference && !p.instrumentText;
      const isNew = !answersAction && ((p.action && p.action !== "MODIFY" && (p.instrumentText || p.action === "QUERY" || addsMore)) || false);
      if (isNew) { this.reset(); this.draft = p; }
      else { p = this.answerSlot(this.ask, p, text); this.ask = null; this.draft = mergeIntent(this.draft, p); }
    } else if (this.last && this.last.outcome !== "placed" && this.isCorrection(p)) {
      // "please one quantity", "instead of 24, 1 lot": fix the order that was just blocked or cancelled.
      const base = this.last.draft;
      this.reset(); this.draft = this.applyCorrection(base, p);
    } else {
      this.reset();
      this.draft = p;
    }

    // 4. Rules didn't understand: try the Claude fallback (if a key is set).
    if (!this.draft.action) {
      const viaClaude = this.d.claude.ready ? await this.d.claude.parse(text, await this.contextSummary()) : null;
      this.trace("claude", !this.d.claude.ready ? "skip" : viaClaude?.action ? "ok" : "error", !this.d.claude.ready ? "key not set" : viaClaude?.action ?? "not understood");
      if (viaClaude?.action) { this.draft = viaClaude; this.d.audit("claude_fallback", viaClaude); }
      else if (this.looksLikeOrder(this.draft)) {
        this.askUser({ slot: "action", question: "Buy or sell?" });
        return;
      } else {
        const missing = this.draft.instrumentText ? "whether to buy or sell" : "the instrument and whether to buy or sell";
        this.reset();
        this.reply(`Sorry, I didn't understand. I heard "${text}". Missing: ${missing}.`, "error");
        return;
      }
    }
    await this.process();
  }

  /**
   * Order defaults. Out of the box Buddy uses intraday, market, nearest expiry and 1 lot without asking.
   * By voice: "always carry forward", "always ask price", "reset defaults".
   */
  private handlePreference(t: string): boolean {
    if (/\b(clear|remove|reset|forget)\b.*\bdefaults?\b/.test(t) || /\bno defaults?\b/.test(t)) {
      this.d.prefs.set({});
      this.reply("Done. Back to the defaults: intraday, market order, nearest expiry, 1 lot.", "completed");
      return true;
    }
    if (!/\b(always|default|hamesha)\b/.test(t)) return false;
    const prefs: TradingPrefs = { ...this.d.prefs.get() };
    const said: string[] = [];
    if (/\b(intraday|mis)\b/.test(t)) { delete prefs.product; said.push("intraday"); }
    else if (/\b(delivery|carry|nrml|cnc|overnight|positional)\b/.test(t)) { prefs.product = "CARRY"; said.push("delivery or carry forward"); }
    if (/\bmarket\b/.test(t)) { delete prefs.orderType; said.push("market orders"); }
    else if (/\b(limit|price)\b/.test(t)) { prefs.orderType = "ASK"; said.push("asking for a limit price"); }
    if (!said.length) return false;
    this.d.prefs.set(prefs);
    this.reply(`Got it. When you don't say, I'll use ${said.join(" and ")}. Say "reset defaults" to undo.`, "completed");
    return true;
  }

  /** True when the transcript is mostly the sentence Buddy was just speaking (echo from the speakers). */
  private isEcho(text: string, bargeIn: boolean): boolean {
    if (this.now() - this.lastReply.at > 15_000) return false;
    const toks = (t: string) => normalize(t.replace(/['’]/g, "")).tokens;
    // What Buddy quoted back ("I heard \"…\"") are the trader's words, not Buddy's: saying them again is not echo.
    const said = toks(this.lastReply.text.replace(/"[^"]*"|“[^”]*”/g, " "));
    const heard = toks(text);
    if (heard.length === 0) return true;
    const near = (w: string) => said.some((s) => s === w || (w.length >= 4 && s.length >= 4 && s.slice(0, 4) === w.slice(0, 4)));
    const overlap = heard.filter(near).length / heard.length;
    // A short answer like "carry forward" can legitimately repeat words from the question, so only longer
    // phrases count as echo, unless the speech started while Buddy was still talking.
    return bargeIn ? heard.length >= 2 && overlap >= 0.6 : heard.length >= 4 && overlap >= 0.7;
  }

  /** "set max order value to 20 lakh": tighter limits apply at once, looser ones need a confirmation. */
  private async handleLimitChange(t: string): Promise<boolean> {
    if (!/\b(set|change|increase|raise|reduce|lower|decrease|update|make|badha|kam)\b/.test(t) || !/\b(limit|max|maximum|threshold|order value|loss|positions|margin)\b/.test(t)) return false;
    const fields: Array<[RegExp, keyof RiskSettings, string]> = [
      [/order value/, "maxOrderValue", "max order value"],
      [/loss per trade|per trade/, "maxLossPerTrade", "max loss per trade"],
      [/daily loss|day loss/, "dailyLossLimit", "daily loss limit"],
      [/open positions|positions/, "maxOpenPositions", "max open positions"],
      [/margin/, "maxMarginUtilisation", "max margin use"],
      [/\blots?\b/, "maxLots", "max lots per order"],
      [/quantity|qty/, "maxQuantity", "max quantity per order"],
    ];
    const hit = fields.find(([re]) => re.test(t));
    if (!hit) return false;
    const m = t.match(/\bto\s+(\d+(?:\.\d+)?)/) ?? t.match(/(\d+(?:\.\d+)?)\s*$/);
    if (!m) { this.reply(`What should the ${hit[2]} be?`, "clarification"); return true; }
    const current = this.d.risk();
    if (!current) { this.reply("Set your risk limits in Settings first.", "error"); return true; }
    const [, key, label] = hit;
    let value = Number(m[1]);
    if (key === "maxMarginUtilisation" && value > 1) value = value / 100;
    const old = current[key] as number;
    const next: RiskSettings = { ...current, [key]: value };
    const money = ["maxOrderValue", "maxLossPerTrade", "dailyLossLimit"].includes(key);
    const fmt = (n: number) => (money ? inr(n) : key === "maxMarginUtilisation" ? `${Math.round(n * 100)}%` : String(n));
    const say = `Change ${label} from ${fmt(old)} to ${fmt(value)}.`;
    if (value <= old) {
      await this.d.setRisk(next);
      this.reply(`Done. ${label.charAt(0).toUpperCase() + label.slice(1)} is now ${fmt(value)}.`, "completed");
      return true;
    }
    this.pending = { kind: "risk", settings: next, expires: this.now() + CONFIRM_WINDOW_MS, say };
    this.reply(`${say} This loosens a safety limit. Say confirm.`, "clarification");
    return true;
  }

  /** A follow-up that changes details of the current order rather than starting a new one. */
  private isCorrection(p: ParsedIntent): boolean {
    if (p.confirm) return false;
    if (p.action && p.action !== "MODIFY") {
      // "buy 1 lot" right after a blocked buy, with no instrument named, is still a correction.
      if (p.instrumentText) return false;
      if (p.action !== "BUY" && p.action !== "SELL") return false;
    }
    if (p.instrumentText && !this.d.resolver().isUnknown(p.instrumentText)) return false;
    return p.quantity !== undefined || p.unit !== undefined || p.price !== undefined || p.product !== undefined ||
      p.orderType !== undefined || p.expiryText !== undefined || p.strike !== undefined || p.optionType !== undefined;
  }

  /** Apply a correction on top of a remembered order. Changing what the instrument is forgets the resolved symbol. */
  private applyCorrection(base: ParsedIntent, p: ParsedIntent): ParsedIntent {
    const change: ParsedIntent = { ...p };
    delete change.action; delete change.reference;
    const out = mergeIntent(base, change);
    out.action = base.action;
    if (p.strike !== undefined || p.optionType || p.expiryText || p.kind || p.instrumentText) delete out.symbol;
    return out;
  }

  /** A fragment counts as part of an order only if it names a real instrument or has option/strike/unit details. Random chatter does not. */
  private looksLikeOrder(d: ParsedIntent): boolean {
    if (d.optionType || d.strike !== undefined || d.unit === "LOTS" || d.kind) return true;
    if (!d.instrumentText) return false;
    const m = this.d.resolver().matchUnderlying(d.instrumentText);
    return "symbol" in m;
  }

  // ---------- slot answers ----------
  private answerSlot(ask: Ask, p: ParsedIntent, text: string): ParsedIntent {
    const out: ParsedIntent = { ...p };
    if (ask.slot !== "action") delete out.action;
    const t = normalize(text).tokens;
    if (ask.slot !== "instrument" && ask.slot !== "position" && ask.slot !== "action") delete out.instrumentText;
    switch (ask.slot) {
      case "instrument": {
        // The option matching the most of what was said ("Nippon India ETF Bank BeES" is BANK BEES, not the first
        // option with "nippon" in it); a tie is no answer, so the question comes again.
        const score = (o: { label: string; value: string }) => t.filter((w) => w.length >= 3 && (o.label.toLowerCase().includes(w) || o.value.toLowerCase().includes(w))).length;
        const ranked = (ask.options ?? []).map((o) => ({ o, n: score(o) })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n);
        const opt = ranked[0] && (!ranked[1] || ranked[1].n < ranked[0].n) ? ranked[0].o : undefined;
        if (opt) out.instrumentText = opt.value;
        else if (!out.instrumentText) out.instrumentText = t.join(" ");
        if (out.unit === undefined && out.quantity !== undefined && out.quantity >= 1000 && out.quantity % 50 === 0 && out.strike === undefined) out.strike = out.quantity;
        if (out.unit === undefined) delete out.quantity;
        break;
      }
      case "action":
        if (!out.action) {
          if (t.some((w) => ["buy", "kharido", "lelo", "long"].includes(w))) out.action = "BUY";
          else if (t.some((w) => ["sell", "becho", "short"].includes(w))) out.action = "SELL";
        }
        break;
      case "kind":
        if (t.includes("etf")) out.kind = "ETF";
        else if (t.some((w) => w.startsWith("fut"))) out.kind = "FUT";
        else if (t.some((w) => ["option", "options", "call", "put", "ce", "pe"].includes(w))) out.kind = "OPT";
        break;
      case "optionType":
        if (t.some((w) => ["ce", "call", "calls"].includes(w))) out.optionType = "CE";
        else if (t.some((w) => ["pe", "put", "puts"].includes(w))) out.optionType = "PE";
        break;
      case "expiry": {
        const ord = ["first", "pehla", "pehli"].some((w) => t.includes(w)) ? 0 : ["second", "doosra", "dusra", "doosri"].some((w) => t.includes(w)) ? 1 : ["third", "teesra", "teesri"].some((w) => t.includes(w)) ? 2 : -1;
        const byOrd = ord >= 0 ? ask.options?.[ord] : undefined;
        const day = p.numbers.length === 1 ? p.numbers[0] : undefined;
        const byDay = day !== undefined ? ask.options?.find((o) => Number(o.value.slice(8, 10)) === day) : undefined;
        const chosen = byOrd ?? byDay;
        if (chosen) out.expiryText = chosen.label.toLowerCase();
        if (out.unit === undefined) delete out.quantity;
        break;
      }
      case "strike":
        if (out.strike === undefined && p.quantity !== undefined && p.unit === undefined) out.strike = p.quantity;
        if (out.unit === undefined) delete out.quantity;
        break;
      case "orderType":
        if (out.price === undefined && p.quantity !== undefined && p.unit === undefined && !t.includes("market")) { out.price = p.quantity; out.orderType = "LIMIT"; }
        if (t.includes("limit") && out.price === undefined) out.orderType = "LIMIT";
        if (out.unit === undefined) delete out.quantity;
        break;
      case "price":
        if (p.price !== undefined || (p.quantity !== undefined && p.unit === undefined)) { out.price = p.price ?? p.quantity; out.orderType = "LIMIT"; }
        if (out.unit === undefined) delete out.quantity;
        break;
      case "slTrigger":
        if (p.numbers[0] !== undefined) out.slTrigger = p.numbers[0];
        if (t.includes("cost")) out.slToCost = true;
        delete out.quantity; delete out.unit;
        break;
      case "unit":
        if (t.some((w) => w === "lot" || w === "lots")) out.unit = "LOTS";
        else if (t.some((w) => ["quantity", "shares", "share", "units"].includes(w))) out.unit = "SHARES";
        break;
      case "position": {
        const opt = ask.options?.find((o) => t.some((w) => w.length >= 2 && o.label.toLowerCase().includes(w)));
        if (opt) { out.instrumentText = undefined; this.ctx.symbol = opt.value; out.reference = true; }
        break;
      }
    }
    return out;
  }

  // ---------- main processing ----------
  private async process(): Promise<void> {
    const d = this.draft!;
    // Claude-parsed cancel / modify / square-off-all: say what will happen and wait for "confirm".
    // (Claude-parsed buys, sells, exits and stop losses are confirmed in prepareOrder, with the exact order.)
    if (d.source === "CLAUDE" && !this.llmConfirmed && (d.action === "CANCEL" || d.action === "MODIFY" || (d.action === "EXIT" && d.allPositions))) {
      const what = d.action === "CANCEL" ? "Cancel your open order" : d.action === "MODIFY" ? "Change your last order" : "Square off all your positions";
      this.reset();
      this.pending = { kind: "intent", draft: d, expires: this.now() + CONFIRM_WINDOW_MS };
      this.reply(`${what}? Say confirm.`, "clarification");
      return;
    }
    switch (d.action) {
      case "QUERY": return this.answerQuery(d);
      case "CANCEL": return this.cancelFlow(d);
      case "SET_SL": return this.stopLossFlow(d);
      case "EXIT": return d.allPositions ? this.exitAll() : d.allOfInstrument ? this.exitAllOf(d) : this.exitFlow(this.strikeFromNumber(d));
      case "MODIFY": return this.modifyFlow(d);
      case "SELL": {
        // "sell my nifty call", "sell it": selling something you hold is a square-off, done at once.
        if (!d.symbol && (d.instrumentText || d.reference)) {
          const t = await this.targetPosition(d);
          const held = t.pos && t.pos.quantity > 0 ? t.pos : undefined;
          if (held) return this.exitFlow({ ...d, action: "EXIT" }, held);
          if (t.ask) return this.askUser(t.ask); // you hold more than one: which one?
        }
        return this.orderFlow(d);
      }
      case "BUY": return this.orderFlow(await this.fromContext(d));
      default: this.reset(); this.reply("Sorry, I didn't understand that.", "error");
    }
  }

  private async contextSummary(): Promise<string> {
    const pos = (await this.d.snapshot()).positions.filter((p) => p.quantity !== 0).map((p) => p.tradingsymbol);
    const recent = this.turns.slice(-6).map((t) => `${t.who}: ${t.text}`).join(" / ");
    return `last instrument: ${this.ctx.symbol ?? "none"}; last action: ${this.ctx.lastAction ?? "none"}; open positions: ${pos.join(", ") || "none"}; recent turns: ${recent}`;
  }

  private needsVerification(d: ParsedIntent): "quantity" | "strike" | "price" | null {
    for (const f of ["quantity", "strike", "price"] as const) {
      const v = d[f];
      if (v !== undefined && this.uncertain.has(v) && !this.verified.has(f)) return f;
    }
    return null;
  }

  private async answerQuery(d: ParsedIntent) {
    const { positions, orders, margins } = await this.d.snapshot();
    const realised = positions.reduce((a, p) => a + p.realised, 0);
    const unrealised = positions.reduce((a, p) => a + p.unrealised, 0);
    this.reset();
    switch (d.query) {
      case "MARGIN": return this.reply(`Available margin is ${inr(margins.available)}, used ${inr(margins.used)}.`, "completed");
      case "POSITIONS": {
        const open = positions.filter((p) => p.quantity !== 0);
        return this.reply(open.length ? `You have ${open.length} open position${open.length > 1 ? "s" : ""}: ${open.map((p) => `${p.tradingsymbol} ${p.quantity}`).join(", ")}.` : "You have no open positions.", "completed");
      }
      case "ORDERS": {
        const open = orders.filter((o) => OPEN_STATES.includes(o.status));
        return this.reply(open.length ? `You have ${open.length} open order${open.length > 1 ? "s" : ""}.` : "You have no open orders.", "completed");
      }
      default: {
        const total = todayPnl(positions);
        // Live positions carried overnight count today from yesterday's close, so the split may not add up: then say the total only.
        const split = Math.abs(realised + unrealised - total) < 1 ? `: realised ${inr(realised)}, unrealised ${inr(unrealised)}` : "";
        return this.reply(`Today's P&L is ${total >= 0 ? "plus" : "minus"} ${inr(Math.abs(total))}${split}.`, "completed");
      }
    }
  }

  /**
   * Cancels an open order. "Cancel the stop loss" looks only at stop-loss orders. Picks, in order: the instrument
   * named ("cancel the sensex stop loss"), the order just talked about, the only one open; otherwise asks which.
   */
  private async cancelFlow(d?: ParsedIntent) {
    const b = this.d.broker();
    const sl = !!d?.stopLoss;
    let open = (await b.orders()).filter((o) => OPEN_STATES.includes(o.status) && (!sl || o.orderType === "SL-M" || o.orderType === "SL"));
    const named = d?.instrumentText?.split(" ").find((w) => w.length >= 3)?.toUpperCase();
    if (named) { const m = open.filter((o) => o.tradingsymbol.startsWith(named)); if (m.length) open = m; }
    const target = (open.length === 1 ? open[0] : undefined)
      ?? open.find((o) => o.id === this.ctx.orderId)
      ?? (sl && this.ctx.symbol ? open.find((o) => o.tradingsymbol === this.ctx.symbol) : undefined);
    this.reset();
    const what = sl ? "stop loss" : "order";
    if (!target) {
      if (!open.length) { this.reply(`There is no open ${what} to cancel.`, "completed"); return; }
      this.reply(`Which ${what} should I cancel: ${open.map((o) => this.nameOf(o.tradingsymbol)).join(", or ")}?`, "clarification"); return;
    }
    let o: Order;
    try { o = await b.cancelOrder(target.id); }
    catch (e) { this.reply(`I couldn't cancel the ${what} on ${this.nameOf(target.tradingsymbol)}: ${(e as Error).message} Check your open orders.`, "error"); return; }
    void this.d.refresh().catch(() => undefined);
    this.d.audit("order_cancelled", { id: target.id, symbol: target.tradingsymbol, orderType: target.orderType, triggerPrice: target.triggerPrice });
    // A broker that accepted the cancel may still report the order as open for a moment; only a fill is final.
    const done = o.status !== "COMPLETE";
    const name = this.nameOf(target.tradingsymbol);
    this.reply(done ? (target.orderType === "SL-M" || target.orderType === "SL" ? `Cancelled your stop loss on ${name}.` : `Cancelled your ${name} order.`) : `The order on ${name} already filled, so it could not be cancelled.`, "completed");
  }

  /** Finds the position a command refers to: by spoken instrument, by context, or the only open one. */
  /** Open positions in the named instrument, narrowed by call/put, futures and strike when those were said. */
  private matchingPositions(d: ParsedIntent, open: Position[]): Position[] {
    const m = this.d.resolver().matchUnderlying(d.instrumentText ?? "");
    const symbol = "symbol" in m ? m.symbol : undefined;
    let hits = open.filter((p) => symbol && (p.tradingsymbol === symbol || p.tradingsymbol.startsWith(symbol)));
    if (d.optionType) hits = hits.filter((p) => p.tradingsymbol.endsWith(d.optionType!));
    else if (d.kind === "FUT") hits = hits.filter((p) => p.tradingsymbol.endsWith("FUT"));
    else if (d.kind === "OPT") hits = hits.filter((p) => /(CE|PE)$/.test(p.tradingsymbol));
    if (d.strike !== undefined) hits = hits.filter((p) => p.tradingsymbol.includes(String(d.strike)));
    return hits;
  }

  /**
   * "25000, nifty, position square off": for an index, a bare strike-sized number is the strike, not a quantity
   * (the same rule orders use), so it picks the position and never becomes the amount to sell.
   */
  private strikeFromNumber(d: ParsedIntent): ParsedIntent {
    if (!d.instrumentText || d.strike !== undefined || d.unit !== undefined || d.quantity === undefined) return d;
    if (d.quantity < 1000 || d.quantity % 50 !== 0) return d;
    const m = this.d.resolver().matchUnderlying(d.instrumentText);
    if (!("symbol" in m) || !FNO_INDICES.includes(m.symbol)) return d;
    return { ...d, strike: d.quantity, quantity: undefined, kind: d.kind ?? "OPT" };
  }

  /** "nifty ke dono / saari positions square off kar do": every open position in that instrument, at market. */
  private async exitAllOf(d: ParsedIntent) {
    const open = (await this.d.snapshot()).positions.filter((p) => p.quantity !== 0);
    const hits = this.matchingPositions(d, open);
    if (hits.length === 0) { this.reset(); return this.reply(`I don't see an open ${d.instrumentText?.toUpperCase()} position.`, "completed"); }
    if (hits.length === 1) return this.exitFlow({ ...d, allOfInstrument: undefined }, hits[0]);
    return this.exitAll(hits);
  }

  private async targetPosition(d: ParsedIntent): Promise<{ pos?: Position; inferred: boolean; ask?: Ask }> {
    const open = (await this.d.snapshot()).positions.filter((p) => p.quantity !== 0);
    if (d.instrumentText && !d.reference) {
      const hits = this.matchingPositions(d, open);
      if (hits.length === 1) return { pos: hits[0], inferred: false };
      if (hits.length > 1) return { inferred: false, ask: { slot: "position", question: `Which position: ${hits.map((h) => h.tradingsymbol).join(", or ")}?`, options: hits.map((h) => ({ label: h.tradingsymbol, value: h.tradingsymbol })) } };
      return { inferred: false };
    }
    const byCtx = open.find((p) => p.tradingsymbol === this.ctx.symbol);
    if (byCtx) return { pos: byCtx, inferred: true };
    if (open.length === 1) return { pos: open[0], inferred: true };
    if (open.length > 1) return { inferred: true, ask: { slot: "position", question: `Which position: ${open.map((h) => h.tradingsymbol).join(", or ")}?`, options: open.map((h) => ({ label: h.tradingsymbol, value: h.tradingsymbol })) } };
    return { inferred: true };
  }

  /** Square off: market order, no questions, no confirmation. "aadha" exits half (whole lots), a quantity exits that much. */
  private async exitFlow(d: ParsedIntent, known?: Position) {
    let pos = known;
    if (!pos) {
      const t = await this.targetPosition(d);
      if (t.ask) return this.askUser(t.ask);
      pos = t.pos;
    }
    if (!pos) { this.reset(); return this.reply("I don't see an open position to exit.", "completed"); }
    const ins = this.d.resolver().get(pos.tradingsymbol);
    if (!ins) { this.reset(); return this.reply(`I can't find ${pos.tradingsymbol} in today's instruments.`, "error"); }
    const lot = ins.lotSize;
    const held = Math.abs(pos.quantity);
    let qty = Math.floor((held * (d.fraction ?? 1)) / lot) * lot;
    if (d.quantity !== undefined && d.fraction === undefined) {
      const unit = d.unit ?? this.guessUnit(d.quantity, ins);
      if (unit === "LOTS") qty = d.quantity * lot;
      else if (unit === "SHARES") qty = d.quantity;
    }
    if (qty <= 0) { this.reset(); return this.reply("That is less than one lot, so there is nothing to exit.", "completed"); }
    if (d.orderType === "LIMIT" && d.price === undefined) return this.askUser({ slot: "price", question: "At what price?" });
    const side = pos.quantity > 0 ? "SELL" : "BUY";
    // A market square-off clears the position's open orders first; a limit exit (a target) leaves the stop loss in place.
    const limit = d.orderType === "LIMIT";
    await this.prepareOrder(ins, side, qty, pos.product, { ...d, orderType: limit ? "LIMIT" : "MARKET" }, undefined, undefined, limit ? undefined : pos.quantity);
  }

  /**
   * Gets a square-off ready to go out, so no other order on the instrument can fill after the exit and open a new
   * position (the double sell of 10 Dec). Fast in the usual cases:
   * - No open order on the instrument (Buddy's copy of the order book, just read for the risk check and kept current
   *   by the broker's order updates): nothing to do, no extra request.
   * - A stop loss for exactly this exit: it is modified to a market order and becomes the exit itself. One request,
   *   and only one exit order ever exists. If the broker won't modify it, it is cancelled and the exit sent as usual.
   * - Any other open order (a target, a pending entry), whatever its quantity: cancelled first, then the position is
   *   re-read in case something filled meanwhile.
   * Returns the converted stop loss when that is the exit, or why the exit must not be sent.
   */
  private async prepareExit(b: Broker, req: OrderRequest, held: number): Promise<{ cancelled: number; converted?: Order; stop?: string }> {
    const symbol = req.instrument.tradingsymbol;
    const name = this.nameOf(symbol);
    const open = (await this.d.snapshot()).orders.filter((o) => o.tradingsymbol === symbol && OPEN_STATES.includes(o.status));
    if (!open.length) return { cancelled: 0 };
    const isSl = (o: Order) => o.orderType === "SL-M" || o.orderType === "SL";
    const sl = open.find((o) => isSl(o) && o.status === "TRIGGER_PENDING" && o.side === req.side && o.product === req.product && o.quantity - o.filledQuantity === req.quantity);
    const couldnt = (o: Order, e: unknown) => ({ stop: `I couldn't cancel your ${isSl(o) ? "stop loss" : "open order"} on ${name} (${(e as Error).message}), so I didn't square off: it may have just filled, or could still fill after the exit. Check your open orders and position.` });
    const cancel = async (o: Order) => {
      await b.cancelOrder(o.id); // accepted by the broker: it won't fill (one that already filled makes the broker refuse)
      this.d.audit("order_cancelled", { id: o.id, symbol, reason: "square-off", side: o.side, quantity: o.quantity, orderType: o.orderType, triggerPrice: o.triggerPrice });
    };
    let cancelled = 0;
    const others = open.filter((o) => o !== sl);
    for (const o of others) {
      try { await cancel(o); cancelled++; } catch (e) { return { cancelled, ...couldnt(o, e) }; }
    }
    if (others.length) {
      const now = (await b.positions()).find((p) => p.tradingsymbol === symbol && p.product === req.product)?.quantity ?? 0;
      if (now !== held) {
        return { cancelled, stop: now === 0
          ? `Your ${name} position is already closed (an open order filled just now), so I didn't send an exit.`
          : `Your ${name} position changed to ${now} while I was cancelling its open orders, so I didn't send the exit. Say square off again if you still want out.` };
      }
    }
    if (sl) {
      try {
        const converted = await b.modifyOrder(sl.id, { orderType: "MARKET" }, sl);
        this.d.audit("order_converted", { id: sl.id, symbol, from: sl.orderType, to: "MARKET", reason: "square-off", triggerPrice: sl.triggerPrice });
        return { cancelled, converted };
      } catch {
        // The broker wouldn't turn it into a market order (or didn't answer): cancel it, then exit as usual.
        // If the modify did go through after all, the order is no longer cancellable and we stop here.
        try { await cancel(sl); cancelled++; } catch (e) { return { cancelled, ...couldnt(sl, e) }; }
      }
    }
    return { cancelled };
  }

  /** "square off all" / "sab nikal do": one market order per open position, sent together. */
  /** Squares off every open position, or just the given ones ("nifty ke dono positions"). */
  private async exitAll(only?: Position[]) {
    const { positions, margins } = await this.d.snapshot();
    const open = only ?? positions.filter((p) => p.quantity !== 0);
    this.reset();
    if (!open.length) return this.reply("You have no open positions.", "completed");
    if (this.d.mode() === "LIVE") {
      const reason = await this.d.liveGate();
      if (reason) return this.reply(`Live order blocked: ${reason}`, "error");
    }
    const b = this.d.broker();
    const reqs: OrderRequest[] = [];
    const skipped: string[] = [];
    for (const p of open) {
      const ins = this.d.resolver().get(p.tradingsymbol);
      const ltp = ins ? await this.ltpOf(ins) : undefined;
      if (!ins || ltp === undefined) { skipped.push(p.tradingsymbol); continue; }
      const req: OrderRequest = {
        instrument: ins, side: p.quantity > 0 ? "SELL" : "BUY", quantity: Math.abs(p.quantity), lots: ins.instrumentType === "EQ" ? null : Math.abs(p.quantity) / ins.lotSize,
        product: p.product, orderType: "MARKET", price: null, triggerPrice: null, tag: newTag(),
      };
      const decision = this.check(req, ltp, positions, margins, 0);
      if (decision.verdict === "BLOCK") { skipped.push(`${p.tradingsymbol} (${decision.reasons[0]})`); continue; }
      reqs.push(req);
    }
    this.busy = true; this.state("executing");
    try {
      // First deal with each position's open orders (stop losses, targets), so none can fill after its exit.
      // A stop loss for the whole position becomes that position's exit.
      let cancelled = 0;
      const converted: Array<{ r: OrderRequest; o: Order }> = [];
      for (const r of [...reqs]) {
        const held = open.find((p) => p.tradingsymbol === r.instrument.tradingsymbol && p.product === r.product)!.quantity;
        const prep = await this.prepareExit(b, r, held);
        cancelled += prep.cancelled;
        if (prep.stop) { reqs.splice(reqs.indexOf(r), 1); skipped.push(`${r.instrument.tradingsymbol} (${prep.stop})`); }
        else if (prep.converted) { reqs.splice(reqs.indexOf(r), 1); converted.push({ r, o: prep.converted }); }
      }
      // Sent together. The live broker paces them (at most 8 a second, see OrderRateLimiter), so this never
      // trips Kite's 10 orders/second limit. An uncertain outcome is checked in the order book, never resent.
      const send = async (r: OrderRequest): Promise<{ r: OrderRequest; o: Order } | { r: OrderRequest; e: Error }> => {
        try { return { r, o: await b.placeOrder(r) }; }
        catch (e) {
          if (e instanceof BrokerError && (e.code === "NETWORK" || e.code === "UNKNOWN")) {
            const found = await b.findByTag(r.tag).catch(() => undefined);
            if (found) return { r, o: found };
          }
          return { r, e: e as Error };
        }
      };
      const results = [...converted, ...(await Promise.all(reqs.map(send)))];
      let sent = 0;
      for (const res of results) {
        if ("o" in res) { sent++; this.d.audit("order", res.o); if (!this.isFinal(res.o)) this.tracking.set(res.o.id, { until: this.now() + 60_000, summary: this.summarise(res.r, res.o.averagePrice || 0) }); }
        else skipped.push(`${res.r.instrument.tradingsymbol} (${res.e.message})`);
      }
      void this.d.refresh().catch(() => undefined);
      const head = (sent ? `Squaring off ${sent} position${sent > 1 ? "s" : ""} at market.` : "Nothing was squared off.")
        + (cancelled ? ` Cancelled ${cancelled} open order${cancelled > 1 ? "s" : ""} on them first.` : "");
      this.reply(`${head}${skipped.length ? ` Not exited: ${skipped.join(", ")}.` : ""}`, sent ? "completed" : "error");
    } finally { this.busy = false; }
  }

  private async stopLossFlow(d: ParsedIntent) {
    const t = await this.targetPosition(d);
    if (t.ask) return this.askUser(t.ask);
    if (!t.pos) { this.reset(); return this.reply("I don't see an open position to put a stop loss on.", "completed"); }
    const pos = t.pos;
    const ins = this.d.resolver().get(pos.tradingsymbol)!;
    const raw = d.slToCost ? pos.averagePrice : d.slTrigger ?? d.price;
    if (raw === undefined) return this.askUser({ slot: "slTrigger", question: "At what price should the stop loss be?" });
    const side = pos.quantity > 0 ? "SELL" : "BUY";
    const trigger = roundToTick(raw, ins.tickSize, side === "SELL" ? "BUY" : "SELL");
    const ltpNow = await this.ltpOf(ins);
    if (ltpNow !== undefined && (side === "SELL" ? trigger >= ltpNow : trigger <= ltpNow)) {
      this.reset();
      return this.reply(`A stop loss at ${inr(trigger)} would trigger immediately; the price is ${inr(ltpNow)}. Please give a price ${side === "SELL" ? "below" : "above"} the market.`, "error");
    }
    const existing = (await this.d.snapshot()).orders.find((o) => o.tradingsymbol === ins.tradingsymbol && o.status === "TRIGGER_PENDING");
    this.ctx = { symbol: ins.tradingsymbol, lastAction: "SET_SL", orderId: existing?.id ?? this.ctx.orderId, at: this.now() };
    if (existing) {
      const settings = this.d.risk();
      const loss = side === "SELL" ? (pos.averagePrice - trigger) * existing.quantity : (trigger - pos.averagePrice) * existing.quantity;
      if (settings && loss > settings.maxLossPerTrade) {
        this.reset();
        return this.reply(`I can't move it there. That stop loss risks ${inr(loss)}, above your max loss per trade of ${inr(settings.maxLossPerTrade)}.`, "error");
      }
      return this.applyModify(existing, { triggerPrice: trigger });
    }
    await this.prepareOrder(ins, side, Math.abs(pos.quantity), pos.product, { ...d, orderType: "SL-M", price: undefined }, trigger);
  }

  private async modifyFlow(d: ParsedIntent) {
    if (this.ctx.lastAction === "SET_SL" && (d.price !== undefined || d.slTrigger !== undefined || d.slToCost)) {
      return this.stopLossFlow({ ...d, action: "SET_SL", slTrigger: d.slTrigger ?? d.price, reference: true });
    }
    const { orders, positions } = await this.d.snapshot();
    const last = orders.find((o) => o.id === this.ctx.orderId);
    if (!last) { this.reset(); return this.reply("Which order do you mean? I don't have a recent order to change.", "completed"); }
    const ins = this.d.resolver().get(last.tradingsymbol);
    if (!ins) { this.reset(); return this.reply("I can't find that instrument any more.", "error"); }
    let newQty: number | undefined;
    if (d.quantity !== undefined) {
      const unit = d.unit ?? (ins.instrumentType === "EQ" ? "SHARES" : this.guessUnit(d.quantity, ins));
      newQty = unit === "LOTS" ? d.quantity * ins.lotSize : d.quantity;
      if (newQty % ins.lotSize !== 0) { this.reset(); return this.reply(`Quantity must be a multiple of the lot size, ${ins.lotSize}.`, "error"); }
    }
    if (newQty === undefined && d.price === undefined) return this.askUser({ slot: "quantity", question: "What should I change it to?" });
    if (OPEN_STATES.includes(last.status)) {
      const settings = this.d.risk();
      const q = newQty ?? last.quantity;
      const value = (d.price ?? last.price ?? this.d.market().ltp(ins.tradingsymbol) ?? 0) * q;
      const lots = ins.instrumentType === "EQ" ? null : q / ins.lotSize;
      const over = !settings ? "Risk limits are not set yet." : q > settings.maxQuantity ? `Quantity ${q} is above your limit of ${settings.maxQuantity}.`
        : lots !== null && lots > settings.maxLots ? `${lots} lots is above your limit of ${settings.maxLots} lots per order.`
          : value > settings.maxOrderValue ? `Order value ${inr(value)} is above your maximum order value of ${inr(settings.maxOrderValue)}.` : null;
      if (over) { this.reset(); return this.reply(`I can't change it. ${over}`, "error"); }
      return this.applyModify(last, { quantity: newQty, price: d.price });
    }
    if (last.status === "COMPLETE" && newQty !== undefined) {
      const pos = positions.find((p) => p.tradingsymbol === last.tradingsymbol && p.quantity !== 0);
      if (!pos) { this.reset(); return this.reply("That position is already closed.", "completed"); }
      const diff = Math.abs(pos.quantity) - newQty;
      if (diff === 0) { this.reset(); return this.reply(`Your position is already ${newQty}.`, "completed"); }
      const side = (pos.quantity > 0) === (diff > 0) ? "SELL" : "BUY";
      return this.prepareOrder(ins, side, Math.abs(diff), pos.product, { ...d, orderType: "MARKET" }, undefined, `That order already filled, so I'll ${side === "SELL" ? "sell" : "buy"} ${Math.abs(diff)} at market to bring the position to ${newQty}.`);
    }
    this.reset();
    this.reply(`That order is ${last.status.toLowerCase()}, so it can't be changed.`, "completed");
  }

  /** Changes an open order right away (checked against your limits by the caller). */
  private async applyModify(order: Order, changes: { quantity?: number; price?: number; triggerPrice?: number }) {
    this.reset();
    this.busy = true; this.state("executing");
    try {
      const o = await this.d.broker().modifyOrder(order.id, changes);
      this.ctx = { ...this.ctx, orderId: o.id, at: this.now() };
      void this.d.refresh().catch(() => undefined);
      const name = this.nameOf(o.tradingsymbol);
      this.reply(o.orderType === "SL-M" || o.triggerPrice
        ? `Done. Stop loss on ${name} moved to ${inr(o.triggerPrice ?? changes.triggerPrice ?? 0)}.`
        : `Done. ${name} order is now ${o.quantity} quantity${o.price ? ` at ${inr(o.price)}` : ""}.`, "completed");
    } catch (e) { this.reply(`Couldn't change the order: ${(e as Error).message}`, "error"); }
    finally { this.busy = false; }
  }

  /**
   * Lots or quantity when the trader says just a number for F&O (same rule as the Buddy desktop app):
   * below one lot size it means lots ("2" = 2 lots); a whole multiple of the lot size means quantity ("150" = 2 lots of 75).
   */
  private guessUnit(n: number, ins: Instrument): "LOTS" | "SHARES" | undefined {
    if (ins.instrumentType === "EQ") return "SHARES";
    if (n < ins.lotSize) return "LOTS";
    if (n % ins.lotSize === 0) return "SHARES";
    return undefined;
  }

  private async ltpOf(ins: Instrument): Promise<number | undefined> {
    const m = this.d.market();
    let ltp = m.ltp(ins.tradingsymbol);
    if (ltp === undefined && m.fetchLtp) { await m.fetchLtp([ins.tradingsymbol]).catch(() => undefined); ltp = m.ltp(ins.tradingsymbol); }
    return ltp;
  }

  /**
   * "24500 PE mein 5 lot add kar do", "paanch lot add kardo": fill in the instrument from the last trade.
   * You named the option (strike and call/put): only its underlying and expiry come from the last trade, and the
   * order goes through as usual. Nothing named at all: Buddy's guess is the last instrument, read back for "confirm".
   */
  private async fromContext(d: ParsedIntent): Promise<ParsedIntent> {
    if (d.symbol || d.instrumentText) return d;
    const symbol = this.ctx.symbol ?? await this.lastOrderedSymbol();
    if (!symbol) return d;
    const last = this.d.resolver().get(symbol);
    if (!last) return d;
    if (d.strike !== undefined || d.optionType) {
      const lastIsOption = last.instrumentType === "CE" || last.instrumentType === "PE";
      if (!lastIsOption || d.strike === undefined || !d.optionType) return d; // not enough said: ask, don't guess
      const out: ParsedIntent = { ...d, instrumentText: last.name, kind: d.kind ?? "OPT" };
      if (!out.expiryText && last.expiry) out.expiryText = expiryWords(last.expiry); // add to the same position
      return out;
    }
    if (!d.reference) return d;
    return { ...d, symbol: last.tradingsymbol, fromContext: true };
  }

  /** The instrument of today's most recent order in the last 10 minutes: Buddy's short memory survives a restart. */
  private async lastOrderedSymbol(): Promise<string | undefined> {
    const { orders } = await this.d.snapshot();
    const recent = orders
      .filter((o) => o.status !== "REJECTED" && o.status !== "CANCELLED" && this.now() - Date.parse(o.timestamp) < CONTEXT_MS)
      .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
    return recent[0]?.tradingsymbol;
  }

  private async orderFlow(d: ParsedIntent) {
    const resolver = this.d.resolver();
    if (d.instrumentText && d.strike === undefined && d.unit === undefined && d.quantity !== undefined && d.quantity >= 1000 && d.quantity % 50 === 0 && d.kind !== "EQ" && d.kind !== "ETF") {
      const m = resolver.matchUnderlying(d.instrumentText);
      if ("symbol" in m && FNO_INDICES.includes(m.symbol)) {
        d.strike = d.quantity; d.quantity = undefined;
        if (!d.kind) d.kind = "OPT";
      }
    }
    const res: Resolution = resolver.resolve(d); // nearest expiry unless one was named
    this.trace("resolver", res.kind === "ask" ? "ask" : res.kind === "error" ? "error" : "ok", res.kind === "ask" ? res.slot : res.kind === "error" ? "no match" : res.instrument.tradingsymbol);
    if (res.kind === "ask") return this.askUser({ slot: res.slot, question: res.question, options: res.options });
    if (res.kind === "error") { this.reset(); return this.reply(res.message, "error"); }
    const ins = res.instrument;
    const fno = ins.instrumentType !== "EQ";
    this.d.market().watch([ins.tradingsymbol]); // starts the price stream while we finish the order

    // Defaults instead of questions: intraday, market, 1 lot (changeable by voice: "always carry forward").
    const prefs = this.d.prefs.get();
    let product = d.product ?? (prefs.product === "CARRY" ? (fno ? "NRML" : "CNC") : "MIS");
    if (product === "CNC" && fno) product = "NRML";
    if (product === "NRML" && !fno) product = "CNC";
    d.symbol = ins.tradingsymbol;
    d.product = product;
    if (!d.orderType && prefs.orderType !== "ASK") d.orderType = "MARKET";
    if (!d.orderType || (d.orderType === "LIMIT" && d.price === undefined)) return this.askUser({ slot: "price", question: "At what price? Or say market." });
    if (d.quantity === undefined) {
      if (!fno) return this.askUser({ slot: "quantity", question: "How many shares?" });
      // "lots" was heard but not the number: ask. The 1-lot default is only for when no quantity was said at all.
      if (d.unit === "LOTS") return this.askUser({ slot: "quantity", question: "How many lots?" });
      d.quantity = 1; d.unit = "LOTS";
    }
    const unit = d.unit ?? this.guessUnit(d.quantity, ins);
    if (!unit) return this.askUser({ slot: "unit", question: `${d.quantity} lots or ${d.quantity} quantity?` });
    const check = this.needsVerification(d);
    if (check) {
      this.verify = { field: check };
      return this.reply(`I didn't catch the ${check} clearly. Please say it again.`, "clarification");
    }

    const ltp = await this.ltpOf(ins);
    if (ltp === undefined) { this.reset(); return this.reply(`No live price for ${ins.tradingsymbol} right now.`, "error"); }
    const price = d.orderType === "LIMIT" ? d.price! : ltp;
    let qty: number;
    if (unit === "LOTS") qty = d.quantity * ins.lotSize;
    else if (unit === "SHARES") {
      qty = d.quantity;
      if (qty % ins.lotSize !== 0) { this.draft = { ...d, quantity: undefined, unit: undefined }; return this.askUser({ slot: "quantity", question: `Quantity must be a multiple of the lot size, ${ins.lotSize}. How many lots?` }); }
    } else {
      if (ins.instrumentType === "FUT") { this.draft = { ...d, quantity: undefined, unit: undefined }; return this.askUser({ slot: "quantity", question: "For futures, please say the number of lots." }); }
      const per = price * ins.lotSize;
      const units = Math.floor(d.quantity / per);
      if (units <= 0) { this.reset(); return this.reply(`${inr(d.quantity)} isn't enough for one ${fno ? "lot" : "share"}; that costs ${inr(per)}.`, "error"); }
      qty = units * ins.lotSize;
    }
    if (qty <= 0) { this.reset(); return this.reply("Quantity must be more than zero.", "error"); }
    await this.prepareOrder(ins, d.action as "BUY" | "SELL", qty, product, d);
  }

  /** Runs the deterministic risk check on the in-memory snapshot. */
  private check(req: OrderRequest, ltp: number, positions: Position[], margins: Margins, requiredMargin: number) {
    return evaluateRisk({
      order: req, ltp: req.triggerPrice ?? ltp, settings: this.d.risk(), positions, margins, requiredMargin,
      realisedToday: positions.reduce((a, p) => a + p.realised, 0), unrealisedToday: positions.reduce((a, p) => a + p.unrealised, 0),
      dayPnl: todayPnl(positions),
      killSwitch: this.d.killSwitch.get(), marketOpen: this.d.market().isOpen(req.instrument),
    });
  }

  /**
   * Margin the order needs. Option buys and stock orders are worked out locally (premium or price x quantity);
   * only futures and option selling ask the broker. Closing a position needs none.
   */
  private async requiredMargin(req: OrderRequest, ltp: number, positions: Position[]): Promise<number> {
    const existing = positions.find((p) => p.tradingsymbol === req.instrument.tradingsymbol && p.quantity !== 0);
    if (existing && (existing.quantity > 0) !== (req.side === "BUY") && req.quantity <= Math.abs(existing.quantity)) return 0;
    const price = req.price ?? ltp;
    const t = req.instrument.instrumentType;
    if ((t === "CE" || t === "PE") && req.side === "BUY") return price * req.quantity;
    if (t === "EQ" && req.side === "BUY") return price * req.quantity;
    return this.d.broker().orderMargin(req, ltp);
  }

  /** Builds the order, checks it against your limits, then places it straight away or says why it can't. */
  /** `exitOf`: this order squares off a position of that (signed) quantity; its open orders are cancelled first. */
  private async prepareOrder(ins: Instrument, side: "BUY" | "SELL", qty: number, product: OrderRequest["product"], d: ParsedIntent, trigger?: number, preface?: string, exitOf?: number) {
    const ltp = await this.ltpOf(ins);
    if (ltp === undefined) { this.reset(); return this.reply(`No live price for ${ins.tradingsymbol} right now.`, "error"); }
    const orderType = d.orderType ?? "MARKET";
    const price = orderType === "LIMIT" && d.price !== undefined ? roundToTick(d.price, ins.tickSize, side) : null;
    const req: OrderRequest = {
      instrument: ins, side, quantity: qty, lots: ins.instrumentType === "EQ" ? null : qty / ins.lotSize,
      product, orderType, price, triggerPrice: trigger ?? null, tag: newTag(),
    };
    const { positions, margins } = await this.d.snapshot();
    const requiredMargin = await this.requiredMargin(req, ltp, positions);
    const decision = this.check(req, ltp, positions, margins, requiredMargin);
    const summary = this.summarise(req, ltp);
    this.d.audit("risk", { req: { ...req, instrument: ins.tradingsymbol }, decision });
    const n = decision.reasons.length;
    this.trace("risk", decision.verdict === "BLOCK" ? "block" : "ok", `${decision.verdict}${n ? ` · ${n} reason${n === 1 ? "" : "s"}` : ""}`);
    const memory: ParsedIntent = { ...d, symbol: ins.tradingsymbol, product };
    this.reset();
    if (decision.verdict === "BLOCK") {
      this.d.send({ type: "orderCard", card: null });
      this.last = { draft: memory, at: this.now(), outcome: "blocked" };
      // Suggest a smaller order only when size is what blocked it; it doesn't help a closed market,
      // the kill switch, a restricted symbol or the daily loss limit.
      const tooBig = decision.reasons.some((r) => /maximum order value|lots per order|^Quantity \d/.test(r));
      const hint = !tooBig ? ""
        : decision.reasons.some((r) => r.includes("maximum order value"))
          ? ` You can change the order, for example "make it 1 lot", or raise the limit: "set max order value to 20 lakh".`
          : ` You can change it, for example "make it 1 lot".`;
      return this.reply(`I can't place this. ${decision.reasons.join(" ")}${hint}`, "error");
    }
    const card: OrderCard = {
      intentId: req.tag, summary, side, tradingsymbol: ins.tradingsymbol, quantity: qty, lots: req.lots, price: req.price, orderType,
      product, value: Math.round(decision.orderValue),
    };
    this.d.send({ type: "orderCard", card });
    if ((d.source === "CLAUDE" || d.fromContext) && !this.llmConfirmed) {
      // The AI fallback understood this one, not the rules, or Buddy filled in the instrument from the last trade:
      // read the exact order back and wait for "confirm".
      this.pending = { kind: "order", req, summary, preface, exitOf, expires: this.now() + CONFIRM_WINDOW_MS };
      this.last = { draft: memory, at: this.now(), outcome: "cancelled" };
      this.trace("risk", "confirm", d.fromContext ? "instrument from context" : "AI-parsed order");
      this.d.audit("confirm_requested", { tag: req.tag, source: d.fromContext ? "CONTEXT" : "CLAUDE" });
      return this.reply(`${preface ? `${preface} ` : ""}${summary} Say confirm to place it.`, "clarification");
    }
    this.last = { draft: memory, at: this.now(), outcome: "placed" };
    await this.execute(req, summary, preface, exitOf);
  }

  /** Clears a waiting confirmation; an order waiting on screen is taken down too. */
  private dropPending() {
    if (this.pending?.kind === "order") this.d.send({ type: "orderCard", card: null });
    this.pending = null;
  }

  /** Re-runs the risk check on the current snapshot before a confirmed order goes out (limits or prices may have moved). */
  private async recheck(req: OrderRequest): Promise<string | null> {
    const ltp = await this.ltpOf(req.instrument);
    if (ltp === undefined) return `No live price for ${req.instrument.tradingsymbol} right now.`;
    const { positions, margins } = await this.d.snapshot();
    const decision = this.check(req, ltp, positions, margins, await this.requiredMargin(req, ltp, positions));
    this.d.audit("risk", { req: { ...req, instrument: req.instrument.tradingsymbol }, decision, recheck: true });
    return decision.verdict === "BLOCK" ? `I can't place this. ${decision.reasons.join(" ")}` : null;
  }

  private summarise(req: OrderRequest, ltp: number): string {
    const verb = req.orderType === "SL-M" ? "Stop loss:" : req.side === "BUY" ? "Buying" : "Selling";
    const qty = req.lots !== null ? `${req.lots} lot${req.lots === 1 ? "" : "s"} (${req.quantity} quantity)` : `${req.quantity} share${req.quantity === 1 ? "" : "s"}`;
    const how = req.orderType === "SL-M" ? `${req.side === "SELL" ? "sell" : "buy"} at market if price hits ${inr(req.triggerPrice ?? 0)}` : req.orderType === "LIMIT" ? `limit ${inr(req.price ?? 0)}` : ltp ? `market, now ${inr(ltp)}` : "market";
    const product = req.product === "MIS" ? "intraday" : req.product === "CNC" ? "delivery" : "carry forward";
    return `${verb} ${qty} of ${displayName(req.instrument)}, ${how}, ${product}.`;
  }

  private async confirmPending() {
    const pend = this.pending!;
    this.pending = null;
    if (this.now() > pend.expires) {
      if (pend.kind === "order") this.d.send({ type: "orderCard", card: null });
      this.reply("That waited too long, so I dropped it. Please say it again.", "error");
      return;
    }
    if (pend.kind === "risk") {
      await this.d.setRisk(pend.settings);
      this.reply("Done. Your risk limits are updated.", "completed");
      return;
    }
    if (pend.kind === "intent") {
      this.draft = pend.draft;
      this.llmConfirmed = true;
      try { await this.process(); } finally { this.llmConfirmed = false; }
      return;
    }
    const blocked = await this.recheck(pend.req);
    if (blocked) { this.d.send({ type: "orderCard", card: null }); this.reply(blocked, "error"); return; }
    this.d.audit("confirmed", { tag: pend.req.tag });
    if (this.last) this.last.outcome = "placed";
    await this.execute(pend.req, pend.summary, pend.preface, pend.exitOf);
  }

  /** Sends the order once (never resent), then speaks the result. The portfolio reloads in the background. */
  private async execute(req: OrderRequest, summary: string, preface?: string, exitOf?: number) {
    this.busy = true;
    this.state("executing");
    try {
      if (this.d.mode() === "LIVE") {
        const reason = await this.d.liveGate();
        if (reason) { this.trace("broker", "block", "live gate"); this.reply(`Live order blocked: ${reason}`, "error"); return; }
      }
      const b = this.d.broker();
      let order: Order | undefined;
      if (exitOf !== undefined) {
        const prep = await this.prepareExit(b, req, exitOf);
        if (prep.stop) { this.trace("broker", "block", "open orders"); this.reply(prep.stop, "error"); void this.d.refresh().catch(() => undefined); return; }
        const notes = [
          prep.cancelled ? `Cancelled ${prep.cancelled === 1 ? "its open order" : `its ${prep.cancelled} open orders`}.` : "",
          prep.converted ? "Turned your stop loss into the exit." : "",
        ].filter(Boolean).join(" ");
        if (notes) preface = `${preface ? `${preface} ` : ""}${notes}`;
        order = prep.converted;
      }
      try {
        order ??= await b.placeOrder(req);
      } catch (e) {
        if (e instanceof BrokerError && (e.code === "NETWORK" || e.code === "UNKNOWN")) {
          // Outcome uncertain: never resend. Check the order book for our tag.
          order = await b.findByTag(req.tag).catch(() => undefined);
          if (!order) { this.trace("broker", "error", `${b.name} · unreachable`); this.reply("I couldn't reach the broker and the order is not in your order book, so it was not placed. Please try again.", "error"); return; }
        } else {
          this.trace("broker", "error", `${b.name} · refused`);
          this.reply(`The broker refused the order: ${(e as Error).message}`, "error"); return;
        }
      }
      this.d.audit("order", order);
      this.trace("broker", order.status === "REJECTED" ? "error" : "ok", `${b.name} · ${order.status}`);
      this.ctx = { symbol: req.instrument.tradingsymbol, orderId: order.id, lastAction: req.orderType === "SL-M" ? "SET_SL" : req.side, at: this.now() };
      if (!this.isFinal(order)) this.tracking.set(order.id, { until: this.now() + 60_000, summary });
      const text = order.status === "SUBMITTED" && req.orderType === "MARKET" ? `Order sent: ${this.shortSummary(req)}` : this.describeResult(order, summary);
      this.reply(preface ? `${preface} ${text}` : text, order.status === "REJECTED" ? "error" : "completed");
      void this.d.refresh().catch(() => undefined);
    } finally {
      this.busy = false;
      this.d.send({ type: "orderCard", card: null });
    }
  }

  /** "buying 2 lots of NIFTY 24000 CE · 1 Dec." Kept short: the fill is announced right after. */
  private shortSummary(req: OrderRequest): string {
    const qty = req.lots !== null ? `${req.lots} lot${req.lots === 1 ? "" : "s"}` : `${req.quantity} share${req.quantity === 1 ? "" : "s"}`;
    return `${req.side === "BUY" ? "buying" : "selling"} ${qty} of ${displayName(req.instrument)}.`;
  }

  private isFinal(o: Order) { return ["COMPLETE", "REJECTED", "CANCELLED", "TRIGGER_PENDING"].includes(o.status) || (o.status === "OPEN" && o.orderType === "LIMIT"); }

  private nameOf(symbol: string) { const known = this.d.resolver().get(symbol); return known ? displayName(known) : prettySymbol(symbol); }

  private describeResult(o: Order, summary: string): string {
    const verb = o.side === "BUY" ? "Bought" : "Sold";
    const name = this.nameOf(o.tradingsymbol);
    switch (o.status) {
      case "COMPLETE": return `Done. ${verb} ${o.filledQuantity} ${name} at ${inr(o.averagePrice)}.`;
      case "PARTIAL": return `Partially filled: ${o.filledQuantity} of ${o.quantity} ${name} at ${inr(o.averagePrice)}. The rest is open.`;
      case "OPEN": return o.orderType === "LIMIT" ? `Limit order placed: ${summary}` : `Order sent: ${summary}`;
      case "TRIGGER_PENDING": return `Stop loss set for ${name} at ${inr(o.triggerPrice ?? 0)}.`;
      case "REJECTED": return `The order was rejected${o.statusMessage ? `: ${o.statusMessage}` : ""}.`;
      case "CANCELLED": return "The order was cancelled.";
      default: return `Order sent: ${summary}`;
    }
  }

  /**
   * Called with the latest order book (websocket order updates and background refreshes).
   * Announces fills and rejections of orders Buddy sent that weren't final when placed.
   */
  observeOrders(orders: Order[]) {
    if (!this.tracking.size) return;
    const now = this.now();
    for (const [id, t] of this.tracking) {
      const o = orders.find((x) => x.id === id);
      if (!o) { if (now > t.until) this.tracking.delete(id); continue; }
      if (o.status === "COMPLETE" || o.status === "REJECTED" || o.status === "CANCELLED" || o.status === "TRIGGER_PENDING") {
        this.tracking.delete(id);
        const text = o.status === "COMPLETE" ? `Filled. ${o.side === "BUY" ? "Bought" : "Sold"} ${o.filledQuantity} ${this.nameOf(o.tradingsymbol)} at ${inr(o.averagePrice)}.` : this.describeResult(o, t.summary);
        this.reply(text, this.ask ? "clarification" : o.status === "REJECTED" ? "error" : "completed");
      } else if (now > t.until) this.tracking.delete(id);
    }
  }

  /** The on-screen Confirm button (a looser risk limit, or something the Claude fallback parsed). */
  async confirmButton() { if (this.pending && !this.busy) await this.confirmPending(); }
  /** Whether something is waiting for "confirm". */
  get awaitingConfirm() { return this.pending !== null; }
  cancelButton() {
    if (this.pending) { const kind = this.pending.kind; this.dropPending(); this.reset(); this.reply(DROPPED[kind], "completed"); }
    else if (this.draft) { this.reset(); this.reply("Okay, dropped that order.", "completed"); }
  }
}

/** "2026-12-15" -> "15 dec", the way a trader names an expiry. */
function expiryWords(iso: string): string {
  const mon = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"][Number(iso.slice(5, 7)) - 1];
  return `${Number(iso.slice(8, 10))} ${mon}`;
}
