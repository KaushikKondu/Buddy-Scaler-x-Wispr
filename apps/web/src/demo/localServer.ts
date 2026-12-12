// Web demo backend: runs Buddy's real conversation engine, parser, resolver, risk engine and
// paper broker inside the browser, on simulated prices. No Kite, Whisper or Claude in this mode.
import { BUDDY_VERSION, todayPnl, type ClientMessage, type HealthStatus, type Margins, type Order, type Position, type RiskSettings, type ServerMessage, type TradingPrefs } from "@buddy/shared";
import { InstrumentResolver } from "@buddy/nlu";
import { PaperBroker } from "@buddy/broker";
import { DEMO_RISK } from "@buddy/risk";
import { DemoMarket } from "../../../server/src/market/demo.js";
import { Conversation } from "../../../server/src/conversation.js";

export class LocalServer {
  private market = new DemoMarket();
  private resolver = new InstrumentResolver(this.market.instruments());
  private paper = new PaperBroker((s) => this.market.ltp(s), (s) => this.resolver.get(s));
  private risk: RiskSettings | null = null;
  private kill = false;
  private prefs: TradingPrefs = {};
  private conv: Conversation;

  constructor(private emit: (m: ServerMessage) => void) {
    this.conv = new Conversation({
      resolver: () => this.resolver, market: () => this.market, broker: () => this.paper, mode: () => "PAPER",
      liveGate: async () => "Live trading isn't available in the web demo.", risk: () => this.risk,
      killSwitch: { get: () => this.kill, set: (on) => { this.kill = on; this.emit({ type: "health", health: this.health() }); } },
      claude: { ready: false, parse: async () => null },
      send: (m) => this.emit(m), refresh: () => this.refresh(), snapshot: () => this.snapshot(), audit: () => undefined,
      prefs: { get: () => this.prefs, set: (p) => { this.prefs = p; } },
      setRisk: async (r) => { this.risk = r; await this.refresh(); },
    });
    this.paper.onChange(() => void this.refresh());
    this.market.onTick((s, p) => this.paper.onTick(s, p));
    setInterval(() => void this.tick(), 1000);
    setTimeout(() => { this.emit({ type: "health", health: this.health() }); void this.refresh(); }, 0);
  }

  health(): HealthStatus {
    return { server: "ok", whisper: "unavailable", openai: "key not set", kite: "not configured", claude: "key not set", market: "demo", mode: "PAPER", liveAllowed: false, ipGuard: "not configured", version: BUDDY_VERSION, killSwitch: this.kill };
  }

  private async snapshot(): Promise<{ positions: Position[]; orders: Order[]; margins: Margins }> {
    const [positions, orders, margins] = await Promise.all([this.paper.positions(), this.paper.orders(), this.paper.margins()]);
    return { positions, orders, margins };
  }

  private async refresh() {
    const { positions, orders, margins } = await this.snapshot();
    this.conv.observeOrders(orders);
    const realised = positions.reduce((a, p) => a + p.realised, 0);
    const unrealised = positions.reduce((a, p) => a + p.unrealised, 0);
    this.market.watch([...positions.map((p) => p.tradingsymbol), ...orders.filter((o) => ["OPEN", "TRIGGER_PENDING", "PARTIAL"].includes(o.status)).map((o) => o.tradingsymbol)]);
    this.emit({ type: "positions", positions });
    this.emit({ type: "orders", orders });
    const today = todayPnl(positions);
    this.emit({ type: "pnl", realised, unrealised, total: today, margins });
    this.emit({ type: "risk", settings: this.risk ?? DEMO_RISK, dailyLossUsed: Math.max(0, -today) });
  }

  private async tick() {
    const positions = await this.paper.positions();
    const ticks: Record<string, number> = {};
    for (const p of positions) { const v = this.market.ltp(p.tradingsymbol); if (v !== undefined) ticks[p.tradingsymbol] = v; }
    if (Object.keys(ticks).length) this.emit({ type: "ticks", ticks });
    await this.refresh();
  }

  async receive(msg: ClientMessage) {
    try {
      switch (msg.type) {
        case "text": {
          const text = msg.text.slice(0, 500);
          this.emit({ type: "transcript", text, source: msg.source ?? "text" });
          this.emit({ type: "trace", stage: "speech", status: "skip", detail: msg.source === "voice" ? "browser speech" : "typed" });
          await this.conv.handle(text, { bargeIn: msg.bargeIn, voice: msg.source === "voice" });
          break;
        }
        case "confirm": await this.conv.confirmButton(); break;
        case "cancel": this.conv.cancelButton(); break;
        case "mic": if (!msg.on) { this.conv.micOff(); this.emit({ type: "state", state: "idle" }); } else this.emit({ type: "state", state: "listening" }); break;
        default: break;
      }
    } catch {
      this.emit({ type: "reply", text: "Something went wrong. Nothing was placed.", speak: true });
      this.emit({ type: "state", state: "error" });
    }
  }

  async api(path: string, body?: unknown): Promise<unknown> {
    switch (path) {
      case "/api/state": {
        const [positions, orders, margins] = await Promise.all([this.paper.positions(), this.paper.orders(), this.paper.margins()]);
        return { health: this.health(), positions, orders, margins, risk: this.risk, demoRisk: DEMO_RISK, killSwitch: this.kill, account: { status: "disabled" } };
      }
      case "/api/risk": {
        const r = body as RiskSettings;
        const nums = [r?.maxOrderValue, r?.maxQuantity, r?.maxLots, r?.maxLossPerTrade, r?.dailyLossLimit, r?.maxOpenPositions, r?.maxMarginUtilisation];
        if (!r || nums.some((n) => typeof n !== "number" || !Number.isFinite(n) || n < 0) || r.maxMarginUtilisation > 1) throw new Error("Every limit must be a non-negative number; margin utilisation between 0 and 1.");
        this.risk = { ...r, restrictedSymbols: (r.restrictedSymbols ?? []).map((s) => s.toUpperCase()), allowShorting: !!r.allowShorting };
        await this.refresh();
        return { ok: true };
      }
      case "/api/killswitch": this.kill = !!(body as { on?: boolean })?.on; this.emit({ type: "health", health: this.health() }); return { killSwitch: this.kill };
      case "/api/mode":
        if ((body as { mode?: string })?.mode === "PAPER") return { mode: "PAPER" };
        throw new Error("Live trading isn't available in the web demo. Run Buddy with Docker and your own Kite key.");
      case "/api/keys": throw new Error("Keys can't be added in the web demo. Run Buddy with Docker to connect Kite or Claude.");
      default: throw new Error("Not available in the web demo.");
    }
  }
}
