import { displayName, prettySymbol, type Instrument, type Order, type OrderCard, type OrderRequest, type ParsedIntent, type Position, type RiskSettings, type ServerMessage, type TraceStage, type TraceStatus, type TradingPrefs, type UiState } from "@buddy/shared";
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
  refresh: () => Promise<void>;
  audit: (event: string, data: unknown) => void;
  /** Long-term memory: defaults the trader set by voice. */
  prefs: { get: () => TradingPrefs; set: (p: TradingPrefs) => void };
  /** Save new risk limits (changed by voice, after confirmation when a limit is loosened). */
  setRisk: (r: RiskSettings) => Promise<void>;
  now?: () => number;
}

type Ask = { slot: string; question: string; options?: Array<{ label: string; value: string }> };
type Pending =
  | { kind: "place"; req: OrderRequest; ltp: number; card: OrderCard; expires: number; requireQty?: number; say: string; draft: ParsedIntent }
  | { kind: "modify"; orderId: string; changes: { quantity?: number; price?: number; triggerPrice?: number }; expires: number; say: string }
  | { kind: "risk"; settings: RiskSettings; expires: number; say: string };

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
  private verify: { field: "quantity" | "strike" | "price"; stage: "repeat" | "confirm"; value?: number } | null = null;
  private verified = new Set<string>();
  private uncertain = new Set<number>();
  private busy = false;
  private ctx: { symbol?: string; orderId?: string; lastAction?: string; at: number } = { at: 0 };
  private now: () => number;
  // Memory layers: (1) working memory = draft/ask; (2) last order attempt; (3) conversation turns; (4) prefs via deps.
  private last: { draft: ParsedIntent; at: number; outcome: "blocked" | "cancelled" | "placed" } | null = null;
  private turns: Array<{ who: "trader" | "buddy"; text: string; at: number }> = [];
  private lastReply = { text: "", at: 0 };
  private touched = 0;

  constructor(private d: ConversationDeps) { this.now = d.now ?? Date.now; }

  // ---------- output helpers ----------
  private state(s: UiState) { this.d.send({ type: "state", state: s }); }
  /** Display-only breadcrumb for the pipeline diagram. Never affects decisions. */
  private trace(stage: TraceStage, status: TraceStatus, detail?: string) { this.d.send({ type: "trace", stage, status, detail }); }
  private reply(text: string, state: UiState = "responding") {
    this.d.send({ type: "reply", text, speak: true });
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
  async handle(text: string, opts: { uncertainNumbers?: number[]; bargeIn?: boolean; voice?: boolean } = {}): Promise<void> {
    this.d.audit("utterance", { text, bargeIn: opts.bargeIn, voice: opts.voice });
    // Buddy's own voice coming back through the mic (laptop speakers) must never be treated as a command.
    if ((opts.voice || opts.bargeIn) && this.isEcho(text, !!opts.bargeIn)) { this.d.audit("echo_dropped", { text }); this.state("listening"); return; }
    this.remember("trader", text);
    if (this.busy) { this.reply("Still placing your last order. One moment."); return; }
    this.state("processing");
    const norm = normalize(text);
    if (/\b(stop trading|kill switch)\b/.test(norm.text)) {
      this.d.killSwitch.set(true); this.reset(); this.pending = null; this.d.send({ type: "orderCard", card: null });
      this.reply("Kill switch is on. No new orders will be placed until you turn it off on screen.", "completed");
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

    // 1. Waiting for a confirmation?
    if (this.pending) {
      if (now > this.pending.expires) { this.pending = null; this.d.send({ type: "orderCard", card: null }); }
      else if (p.confirm === "YES") {
        if (opts.bargeIn) { this.reply("I was still speaking. Please say confirm again.", "clarification"); return; }
        await this.confirmPending(p); return;
      } else if (p.confirm === "NO" || (p.action === "CANCEL" && !p.instrumentText)) {
        if (this.pending.kind === "place") this.last = { draft: this.pending.draft, at: now, outcome: "cancelled" };
        this.pending = null; this.d.send({ type: "orderCard", card: null }); this.reset();
        this.reply("Cancelled. Nothing was placed. You can change it, for example \"make it 1 lot\".", "completed"); return;
      } else if (this.pending.kind === "place" && this.isCorrection(p)) {
        // "make it 10 shares" while a confirmation is pending: change the pending order instead of starting over.
        const base = this.pending.draft;
        this.pending = null; this.d.send({ type: "orderCard", card: null });
        this.reset(); this.draft = this.applyCorrection(base, p);
        await this.process(); return;
      } else { this.pending = null; this.d.send({ type: "orderCard", card: null }); }
    }

    // 2. Re-asking an uncertain critical value?
    if (this.verify && this.draft) {
      if (this.verify.stage === "repeat") {
        const n = p.numbers[0];
        if (n === undefined) { this.reply(`Please say just the ${this.verify.field}.`, "clarification"); return; }
        this.verify = { ...this.verify, stage: "confirm", value: n };
        this.reply(`I heard ${this.describeValue(this.verify.field, n)}. Is that correct?`, "clarification");
        return;
      }
      if (p.confirm === "YES" && this.verify.value !== undefined && !opts.bargeIn) {
        (this.draft as unknown as Record<string, number>)[this.verify.field] = this.verify.value;
        this.verified.add(this.verify.field); this.verify = null;
        await this.process(); return;
      }
      this.verify = { field: this.verify.field, stage: "repeat" };
      this.reply(`Okay, please repeat the ${this.verify.field}.`, "clarification"); return;
    }

    for (const n of opts.uncertainNumbers ?? []) this.uncertain.add(n);

    // 3. Answering a clarification question, correcting the last attempt, or a new command?
    if (this.draft && this.ask) {
      const answersAction = this.ask.slot === "action" && (p.action === "BUY" || p.action === "SELL");
      const isNew = !answersAction && ((p.action && p.action !== "MODIFY" && (p.instrumentText || p.action === "QUERY")) || false);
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

  /** Long-term memory set by voice: "always intraday", "default market", "clear defaults". */
  private handlePreference(t: string): boolean {
    if (/\b(clear|remove|reset|forget)\b.*\bdefaults?\b/.test(t) || /\bno defaults?\b/.test(t)) {
      this.d.prefs.set({});
      this.reply("Done. I'll ask for product and order type every time.", "completed");
      return true;
    }
    if (!/\b(always|default|hamesha)\b/.test(t)) return false;
    const prefs: TradingPrefs = { ...this.d.prefs.get() };
    const said: string[] = [];
    if (/\b(intraday|mis)\b/.test(t)) { prefs.product = "MIS"; said.push("intraday"); }
    else if (/\b(delivery|carry|nrml|cnc|overnight|positional)\b/.test(t)) { prefs.product = "CARRY"; said.push("delivery or carry forward"); }
    if (/\bmarket\b/.test(t)) { prefs.orderType = "MARKET"; said.push("market orders"); }
    else if (/\blimit\b/.test(t)) { delete prefs.orderType; said.push("asking for a limit price"); }
    if (!said.length) return false;
    this.d.prefs.set(prefs);
    this.reply(`Got it. When you don't say, I'll use ${said.join(" and ")}. Say "clear defaults" to undo.`, "completed");
    return true;
  }

  /** True when the transcript is mostly the sentence Buddy was just speaking (echo from the speakers). */
  private isEcho(text: string, bargeIn: boolean): boolean {
    if (this.now() - this.lastReply.at > 15_000) return false;
    const toks = (t: string) => normalize(t.replace(/['’]/g, "")).tokens;
    const said = toks(this.lastReply.text);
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
      [/confirm|threshold/, "confirmationThreshold", "confirmation threshold"],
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
    const money = ["maxOrderValue", "maxLossPerTrade", "dailyLossLimit", "confirmationThreshold"].includes(key);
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
        const opt = ask.options?.find((o) => t.some((w) => w.length >= 3 && (o.label.toLowerCase().includes(w) || o.value.toLowerCase().includes(w))));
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
    switch (d.action) {
      case "QUERY": return this.answerQuery(d);
      case "CANCEL": return this.cancelFlow();
      case "SET_SL": return this.stopLossFlow(d);
      case "EXIT": return this.exitFlow(d);
      case "MODIFY": return this.modifyFlow(d);
      case "BUY": case "SELL": return this.orderFlow(d);
      default: this.reset(); this.reply("Sorry, I didn't understand that.", "error");
    }
  }

  private async contextSummary(): Promise<string> {
    const pos = (await this.d.broker().positions()).filter((p) => p.quantity !== 0).map((p) => p.tradingsymbol);
    const recent = this.turns.slice(-6).map((t) => `${t.who}: ${t.text}`).join(" / ");
    return `last instrument: ${this.ctx.symbol ?? "none"}; last action: ${this.ctx.lastAction ?? "none"}; open positions: ${pos.join(", ") || "none"}; recent turns: ${recent}`;
  }

  private describeValue(field: string, n: number): string {
    const d = this.draft;
    if (field === "quantity") return `${n} ${d?.unit === "LOTS" ? "lots" : d?.unit === "RUPEES" ? "rupees" : "shares"}${d?.instrumentText ? ` of ${d.instrumentText}` : ""}`;
    if (field === "strike") return `strike ${n}`;
    return `price ${n}`;
  }

  private needsVerification(d: ParsedIntent): "quantity" | "strike" | "price" | null {
    for (const f of ["quantity", "strike", "price"] as const) {
      const v = d[f];
      if (v !== undefined && this.uncertain.has(v) && !this.verified.has(f)) return f;
    }
    return null;
  }

  private async answerQuery(d: ParsedIntent) {
    const b = this.d.broker();
    const [positions, margins] = await Promise.all([b.positions(), b.margins()]);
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
        const open = (await b.orders()).filter((o) => ["OPEN", "PARTIAL", "TRIGGER_PENDING"].includes(o.status));
        return this.reply(open.length ? `You have ${open.length} open order${open.length > 1 ? "s" : ""}.` : "You have no open orders.", "completed");
      }
      default: {
        const total = realised + unrealised;
        return this.reply(`Today's P&L is ${total >= 0 ? "plus" : "minus"} ${inr(Math.abs(total))}: realised ${inr(realised)}, unrealised ${inr(unrealised)}.`, "completed");
      }
    }
  }

  private async cancelFlow() {
    const b = this.d.broker();
    const open = (await b.orders()).filter((o) => ["OPEN", "PARTIAL", "TRIGGER_PENDING"].includes(o.status));
    const target = open.find((o) => o.id === this.ctx.orderId) ?? (open.length === 1 ? open[0] : undefined);
    this.reset();
    if (!target) { this.reply(open.length ? "Which order should I cancel? You have more than one open." : "There is no open order to cancel.", open.length ? "clarification" : "completed"); return; }
    const o = await b.cancelOrder(target.id);
    await this.d.refresh();
    this.reply(o.status === "CANCELLED" ? `Cancelled your ${o.tradingsymbol} order.` : `The order is ${o.status.toLowerCase()} and could not be cancelled.`, "completed");
  }

  /** Finds the position a command refers to: by spoken instrument, by context, or the only open one. */
  private async targetPosition(d: ParsedIntent): Promise<{ pos?: Position; inferred: boolean; ask?: Ask }> {
    const open = (await this.d.broker().positions()).filter((p) => p.quantity !== 0);
    if (d.instrumentText && !d.reference) {
      const m = this.d.resolver().matchUnderlying(d.instrumentText);
      const symbol = "symbol" in m ? m.symbol : undefined;
      let hits = open.filter((p) => symbol && (p.tradingsymbol === symbol || p.tradingsymbol.startsWith(symbol)));
      if (d.optionType) hits = hits.filter((p) => p.tradingsymbol.endsWith(d.optionType!));
      if (d.strike !== undefined) hits = hits.filter((p) => p.tradingsymbol.includes(String(d.strike)));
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

  private async exitFlow(d: ParsedIntent) {
    const t = await this.targetPosition(d);
    if (t.ask) return this.askUser(t.ask);
    if (!t.pos) { this.reset(); return this.reply("I don't see an open position to exit.", "completed"); }
    const ins = this.d.resolver().get(t.pos.tradingsymbol);
    if (!ins) { this.reset(); return this.reply(`I can't find ${t.pos.tradingsymbol} in today's instruments.`, "error"); }
    const fraction = d.fraction ?? 1;
    const lot = ins.lotSize;
    const qty = Math.floor((Math.abs(t.pos.quantity) * fraction) / lot) * lot;
    if (qty <= 0) { this.reset(); return this.reply("That is less than one lot, so there is nothing to exit.", "completed"); }
    if (!d.orderType) return this.askUser({ slot: "orderType", question: "Market or limit?" });
    if (d.orderType === "LIMIT" && d.price === undefined) return this.askUser({ slot: "price", question: "At what price?" });
    const side = t.pos.quantity > 0 ? "SELL" : "BUY";
    await this.prepareOrder(ins, side, qty, t.pos.product, d, t.inferred || d.reference === true);
  }

  private async stopLossFlow(d: ParsedIntent) {
    const t = await this.targetPosition(d);
    if (t.ask) return this.askUser(t.ask);
    if (!t.pos) { this.reset(); return this.reply("I don't see an open position to put a stop loss on.", "completed"); }
    const ins = this.d.resolver().get(t.pos.tradingsymbol)!;
    const raw = d.slToCost ? t.pos.averagePrice : d.slTrigger ?? d.price;
    if (raw === undefined) return this.askUser({ slot: "slTrigger", question: "At what price should the stop loss be?" });
    const side = t.pos.quantity > 0 ? "SELL" : "BUY";
    const trigger = roundToTick(raw, ins.tickSize, side === "SELL" ? "BUY" : "SELL");
    const ltpNow = this.d.market().ltp(ins.tradingsymbol);
    if (ltpNow !== undefined && (side === "SELL" ? trigger >= ltpNow : trigger <= ltpNow)) {
      this.reset();
      return this.reply(`A stop loss at ${inr(trigger)} would trigger immediately; the price is ${inr(ltpNow)}. Please give a price ${side === "SELL" ? "below" : "above"} the market.`, "error");
    }
    const b = this.d.broker();
    const existing = (await b.orders()).find((o) => o.tradingsymbol === ins.tradingsymbol && o.status === "TRIGGER_PENDING");
    this.ctx = { symbol: ins.tradingsymbol, lastAction: "SET_SL", orderId: existing?.id ?? this.ctx.orderId, at: this.now() };
    if (existing) {
      const say = `Move the stop loss on ${ins.tradingsymbol} from ${inr(existing.triggerPrice ?? 0)} to ${inr(trigger)}${d.slToCost ? " (your cost)" : ""}.`;
      return this.queueModify(existing.id, { triggerPrice: trigger }, say, t.inferred);
    }
    const qty = Math.abs(t.pos.quantity);
    await this.prepareOrder(ins, side, qty, t.pos.product, { ...d, orderType: "SL-M", price: undefined }, t.inferred, trigger);
  }

  private async modifyFlow(d: ParsedIntent) {
    const b = this.d.broker();
    if (this.ctx.lastAction === "SET_SL" && (d.price !== undefined || d.slTrigger !== undefined || d.slToCost)) {
      return this.stopLossFlow({ ...d, action: "SET_SL", slTrigger: d.slTrigger ?? d.price, reference: true });
    }
    const last = (await b.orders()).find((o) => o.id === this.ctx.orderId);
    if (!last) { this.reset(); return this.reply("Which order do you mean? I don't have a recent order to change.", "completed"); }
    const ins = this.d.resolver().get(last.tradingsymbol);
    if (!ins) { this.reset(); return this.reply("I can't find that instrument any more.", "error"); }
    let newQty: number | undefined;
    if (d.quantity !== undefined) {
      if (d.unit === "LOTS" || (d.unit === undefined && ins.instrumentType !== "EQ")) newQty = d.quantity * ins.lotSize;
      else newQty = d.quantity;
      if (newQty % ins.lotSize !== 0) { this.reset(); return this.reply(`Quantity must be a multiple of the lot size, ${ins.lotSize}.`, "error"); }
    }
    if (newQty === undefined && d.price === undefined) return this.askUser({ slot: "quantity", question: "What should I change it to?" });
    if (["OPEN", "PARTIAL", "TRIGGER_PENDING"].includes(last.status)) {
      const lotsTxt = newQty !== undefined && ins.instrumentType !== "EQ" ? ` (${newQty / ins.lotSize} lots)` : "";
      const say = `Change your ${last.tradingsymbol} order to ${newQty !== undefined ? `${newQty} quantity${lotsTxt}` : ""}${d.price !== undefined ? ` at ${inr(d.price)}` : ""}.`;
      return this.queueModify(last.id, { quantity: newQty, price: d.price }, say, true);
    }
    if (last.status === "COMPLETE" && newQty !== undefined) {
      const pos = (await b.positions()).find((p) => p.tradingsymbol === last.tradingsymbol && p.quantity !== 0);
      if (!pos) { this.reset(); return this.reply("That position is already closed.", "completed"); }
      const diff = Math.abs(pos.quantity) - newQty;
      if (diff === 0) { this.reset(); return this.reply(`Your position is already ${newQty}.`, "completed"); }
      const side = (pos.quantity > 0) === (diff > 0) ? "SELL" : "BUY";
      this.reply(`That order already filled. I'll ${side === "SELL" ? "sell" : "buy"} ${Math.abs(diff)} at market to bring the position to ${newQty}.`);
      return this.prepareOrder(ins, side, Math.abs(diff), pos.product, { ...d, orderType: "MARKET" }, true);
    }
    this.reset();
    this.reply(`That order is ${last.status.toLowerCase()}, so it can't be changed.`, "completed");
  }

  private async queueModify(orderId: string, changes: { quantity?: number; price?: number; triggerPrice?: number }, say: string, _inferred: boolean) {
    // Context-derived changes always get a confirmation.
    this.pending = { kind: "modify", orderId, changes, expires: this.now() + CONFIRM_WINDOW_MS, say };
    this.reset();
    this.reply(`${say} Say confirm.`, "clarification");
  }

  private async orderFlow(d: ParsedIntent) {
    const resolver = this.d.resolver();
    if (d.instrumentText && d.strike === undefined && d.unit === undefined && d.quantity !== undefined && d.quantity >= 1000 && d.quantity % 50 === 0 && d.kind !== "EQ" && d.kind !== "ETF") {
      const m = resolver.matchUnderlying(d.instrumentText);
      if ("symbol" in m && ["NIFTY", "BANKNIFTY", "FINNIFTY", "MIDCPNIFTY", "SENSEX", "BANKEX"].includes(m.symbol)) {
        d.strike = d.quantity; d.quantity = undefined;
        if (!d.kind) d.kind = "OPT";
      }
    }
    const res: Resolution = resolver.resolve(d);
    this.trace("resolver", res.kind === "ask" ? "ask" : res.kind === "error" ? "error" : "ok", res.kind === "ask" ? res.slot : res.kind === "error" ? "no match" : res.instrument.tradingsymbol);
    if (res.kind === "ask") return this.askUser({ slot: res.slot, question: res.question, options: res.options });
    if (res.kind === "error") { this.reset(); return this.reply(res.message, "error"); }
    const ins = res.instrument;
    const fno = ins.instrumentType !== "EQ";
    this.d.market().watch([ins.tradingsymbol]);

    const prefs = this.d.prefs.get();
    let product = d.product ?? (prefs.product === "MIS" ? "MIS" : prefs.product === "CARRY" ? (fno ? "NRML" : "CNC") : undefined);
    if (product === "CNC" && fno) product = "NRML";
    if (product === "NRML" && !fno) product = "CNC";
    d.symbol = ins.tradingsymbol;
    if (!product) return this.askUser({ slot: "product", question: fno ? "Intraday or carry forward?" : "Intraday or delivery?" });
    d.product = product;
    if (!d.orderType && prefs.orderType) d.orderType = prefs.orderType;
    if (!d.orderType) return this.askUser({ slot: "orderType", question: "Market or limit?" });
    if (d.orderType === "LIMIT" && d.price === undefined) return this.askUser({ slot: "price", question: "At what price?" });
    if (d.quantity === undefined) return this.askUser({ slot: "quantity", question: fno ? "How many lots?" : "How many shares?" });
    let unit = d.unit;
    if (!unit) {
      if (!fno) unit = "SHARES";
      else return this.askUser({ slot: "unit", question: `${d.quantity} lots or ${d.quantity} quantity?` });
    }
    const check = this.needsVerification(d);
    if (check) {
      this.verify = { field: check, stage: "repeat" };
      return this.reply(`I couldn't confidently hear the ${check}. Could you repeat it?`, "clarification");
    }

    const ltp = this.d.market().ltp(ins.tradingsymbol);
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
    await this.prepareOrder(ins, d.action as "BUY" | "SELL", qty, product, d, d.reference === true);
  }

  /** Builds the order, runs the deterministic risk engine, then executes, asks to confirm, or blocks. */
  private async prepareOrder(ins: Instrument, side: "BUY" | "SELL", qty: number, product: OrderRequest["product"], d: ParsedIntent, fromContext: boolean, trigger?: number) {
    const ltp = this.d.market().ltp(ins.tradingsymbol);
    if (ltp === undefined) { this.reset(); return this.reply(`No live price for ${ins.tradingsymbol} right now.`, "error"); }
    const orderType = d.orderType ?? "MARKET";
    const price = orderType === "LIMIT" && d.price !== undefined ? roundToTick(d.price, ins.tickSize, side) : null;
    const req: OrderRequest = {
      instrument: ins, side, quantity: qty, lots: ins.instrumentType === "EQ" ? null : qty / ins.lotSize,
      product, orderType, price, triggerPrice: trigger ?? null, tag: newTag(),
    };
    const b = this.d.broker();
    const [positions, margins, requiredMargin] = await Promise.all([b.positions(), b.margins(), b.orderMargin(req, ltp)]);
    const decision = evaluateRisk({
      order: req, ltp: trigger ?? ltp, settings: this.d.risk(), positions, margins, requiredMargin,
      realisedToday: positions.reduce((a, p) => a + p.realised, 0), unrealisedToday: positions.reduce((a, p) => a + p.unrealised, 0),
      killSwitch: this.d.killSwitch.get(), marketOpen: this.d.market().isOpen(ins),
      flags: { fromLLM: d.source === "CLAUDE", fromContext, repeatedNumber: d.repeatedNumber === true, lowConfidence: false },
    });
    const summary = this.summarise(req, ltp);
    const card: OrderCard = {
      intentId: req.tag, summary, side, tradingsymbol: ins.tradingsymbol, quantity: qty, lots: req.lots, price: req.price, orderType,
      product, value: Math.round(decision.orderValue), needsConfirm: decision.verdict === "CONFIRM", reason: decision.reasons.join(" "),
    };
    this.d.audit("risk", { req: { ...req, instrument: ins.tradingsymbol }, decision });
    const n = decision.reasons.length;
    this.trace("risk", decision.verdict === "BLOCK" ? "block" : decision.verdict === "CONFIRM" ? "confirm" : "ok", `${decision.verdict}${n ? ` · ${n} reason${n === 1 ? "" : "s"}` : ""}`);
    const memory: ParsedIntent = { ...d, symbol: ins.tradingsymbol, product };
    this.reset();
    if (decision.verdict === "BLOCK") {
      this.d.send({ type: "orderCard", card: null });
      this.last = { draft: memory, at: this.now(), outcome: "blocked" };
      const hint = decision.reasons.some((r) => r.includes("maximum order value"))
        ? ` You can change the order, for example "make it 1 lot", or raise the limit: "set max order value to 20 lakh".`
        : ` You can change it, for example "make it 1 lot".`;
      return this.reply(`I can't place this. ${decision.reasons.join(" ")}${hint}`, "error");
    }
    if (decision.verdict === "CONFIRM") {
      const high = decision.reasons.some((r) => r.includes("confirmation threshold"));
      this.pending = { kind: "place", req, ltp, card, expires: this.now() + CONFIRM_WINDOW_MS, requireQty: high ? qty : undefined, say: summary, draft: memory };
      this.d.send({ type: "orderCard", card });
      return this.reply(`${summary} ${decision.reasons.join(" ")} Say ${high ? `confirm ${qty}` : "confirm"}.`, "clarification");
    }
    this.d.send({ type: "orderCard", card });
    this.last = { draft: memory, at: this.now(), outcome: "placed" };
    await this.execute(req, summary);
  }

  private summarise(req: OrderRequest, ltp: number): string {
    const verb = req.orderType === "SL-M" ? "Stop loss:" : req.side === "BUY" ? "Buying" : "Selling";
    const qty = req.lots !== null ? `${req.lots} lot${req.lots === 1 ? "" : "s"} (${req.quantity} quantity)` : `${req.quantity} share${req.quantity === 1 ? "" : "s"}`;
    const how = req.orderType === "SL-M" ? `${req.side === "SELL" ? "sell" : "buy"} at market if price hits ${inr(req.triggerPrice ?? 0)}` : req.orderType === "LIMIT" ? `limit ${inr(req.price ?? 0)}` : `market, now ${inr(ltp)}`;
    const product = req.product === "MIS" ? "intraday" : req.product === "CNC" ? "delivery" : "carry forward";
    return `${verb} ${qty} of ${displayName(req.instrument)}, ${how}, ${product}.`;
  }

  private async confirmPending(p: ParsedIntent) {
    const pend = this.pending!;
    if (pend.kind === "place" && pend.requireQty !== undefined && !p.numbers.includes(pend.requireQty)) {
      this.reply(`Please say confirm ${pend.requireQty}.`, "clarification"); return;
    }
    this.pending = null;
    if (pend.kind === "risk") {
      await this.d.setRisk(pend.settings);
      this.reply("Done. Your risk limits are updated.", "completed");
      return;
    }
    if (pend.kind === "modify") {
      this.busy = true; this.state("executing");
      try {
        const o = await this.d.broker().modifyOrder(pend.orderId, pend.changes);
        this.ctx = { ...this.ctx, orderId: o.id, at: this.now() };
        await this.d.refresh();
        this.reply(`Done. ${o.tradingsymbol} order is now ${o.quantity} quantity${o.triggerPrice ? `, trigger ${inr(o.triggerPrice)}` : o.price ? ` at ${inr(o.price)}` : ""}.`, "completed");
      } catch (e) { this.reply(`Couldn't change the order: ${(e as Error).message}`, "error"); }
      finally { this.busy = false; }
      return;
    }
    // Stale-price guard: if the price moved more than 1% since the read-back, read it again.
    const now = this.d.market().ltp(pend.req.instrument.tradingsymbol) ?? pend.ltp;
    if (pend.req.orderType === "MARKET" && Math.abs(now - pend.ltp) / pend.ltp > 0.01) {
      const summary = this.summarise(pend.req, now);
      this.pending = { ...pend, ltp: now, expires: this.now() + CONFIRM_WINDOW_MS, say: summary };
      this.reply(`The price moved to ${inr(now)}. ${summary} Say confirm again.`, "clarification"); return;
    }
    this.last = { draft: pend.draft, at: this.now(), outcome: "placed" };
    await this.execute(pend.req, pend.say);
  }

  private async execute(req: OrderRequest, summary: string) {
    this.busy = true;
    this.state("executing");
    try {
      if (this.d.mode() === "LIVE") {
        const reason = await this.d.liveGate();
        if (reason) { this.trace("broker", "block", "live gate"); this.reply(`Live order blocked: ${reason}`, "error"); return; }
      }
      const b = this.d.broker();
      let order: Order | undefined;
      try {
        order = await b.placeOrder(req);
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
      await this.d.refresh();
      this.d.send({ type: "orderCard", card: null });
      this.reply(this.describeResult(order, summary), order.status === "REJECTED" ? "error" : "completed");
    } finally {
      this.busy = false;
      this.d.send({ type: "orderCard", card: null });
    }
  }

  private describeResult(o: Order, summary: string): string {
    const verb = o.side === "BUY" ? "Bought" : "Sold";
    const known = this.d.resolver().get(o.tradingsymbol);
    o = { ...o, tradingsymbol: known ? displayName(known) : prettySymbol(o.tradingsymbol) };
    switch (o.status) {
      case "COMPLETE": return `Done. ${verb} ${o.filledQuantity} ${o.tradingsymbol} at ${inr(o.averagePrice)}.`;
      case "PARTIAL": return `Partially filled: ${o.filledQuantity} of ${o.quantity} ${o.tradingsymbol} at ${inr(o.averagePrice)}. The rest is open.`;
      case "OPEN": return `Order placed and open: ${summary}`;
      case "TRIGGER_PENDING": return `Stop loss set for ${o.tradingsymbol} at ${inr(o.triggerPrice ?? 0)}.`;
      case "REJECTED": return `The order was rejected${o.statusMessage ? `: ${o.statusMessage}` : ""}.`;
      case "CANCELLED": return "The order was cancelled.";
      default: return `Order submitted: ${summary} Waiting for the broker.`;
    }
  }

  /** Button presses from the order card. */
  async confirmButton() { if (this.pending) await this.confirmPending({ numbers: this.pending.kind === "place" && this.pending.requireQty ? [this.pending.requireQty] : [], source: "RULES", raw: "button", confirm: "YES" }); }
  /** Whether a confirmation (order or limit change) is waiting, for the on-screen Confirm button. */
  get awaitingConfirm() { return this.pending !== null; }
  cancelButton() {
    if (this.pending) {
      if (this.pending.kind === "place") this.last = { draft: this.pending.draft, at: this.now(), outcome: "cancelled" };
      this.pending = null; this.d.send({ type: "orderCard", card: null }); this.reply("Cancelled. Nothing was placed.", "completed");
    } else if (this.draft) { this.reset(); this.reply("Okay, dropped that order.", "completed"); }
  }
}
