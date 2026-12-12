import type { ClientMessage, ServerMessage } from "@buddy/shared";
import { useBuddy } from "./store";
import { micOff, micOn, onPtt, speak } from "./audio";

let ws: WebSocket | null = null;
let retry = 0;

export const DEMO = import.meta.env.VITE_DEMO === "1";
type Local = { receive: (m: ClientMessage) => Promise<void>; api: (path: string, body?: unknown) => Promise<unknown> };
let localReady: Promise<Local> | null = null;
/** In the web demo the backend runs in the page instead of behind a WebSocket. */
export function local(): Promise<Local> | null { return localReady; }

export function connect() {
  if (DEMO) {
    if (!localReady) {
      localReady = import("./demo/localServer").then(({ LocalServer }) => new LocalServer(handle));
      void localReady.then(() => useBuddy.getState().set({ connected: true }));
    }
    return;
  }
  if (ws && ws.readyState <= WebSocket.OPEN) return;
  const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;
  ws = new WebSocket(url);
  ws.onopen = () => { retry = 0; useBuddy.getState().set({ connected: true }); };
  ws.onclose = () => {
    useBuddy.getState().set({ connected: false });
    setTimeout(connect, Math.min(5000, 500 * 2 ** retry++));
  };
  ws.onmessage = (ev) => handle(JSON.parse(ev.data as string) as ServerMessage);
}

export function send(msg: ClientMessage) {
  if (DEMO) { void localReady?.then((l) => l.receive(msg)); return; }
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

function handle(m: ServerMessage) {
  const s = useBuddy.getState();
  switch (m.type) {
    case "state":
      // While the mic is on, "idle"-like end states fall back to listening once Buddy stops talking.
      s.set({ uiState: m.state });
      break;
    case "transcript": s.addChat("trader", m.text, m.source); s.set({ trace: {} }); break;
    case "trace": s.set({ trace: { ...s.trace, [m.stage]: { status: m.status, detail: m.detail, at: Date.now() } } }); break;
    case "reply":
      s.addChat("buddy", m.text, undefined, m.timing);
      if (m.speak) speak(m.text);
      break;
    case "orderCard": s.set({ card: m.card }); break;
    case "draft": s.set({ draftText: m.text }); break;
    case "positions": s.set({ positions: m.positions }); break;
    case "orders": s.set({ orders: m.orders }); break;
    case "pnl": s.set({ pnl: { realised: m.realised, unrealised: m.unrealised, total: m.total, margins: m.margins }, lastDataAt: Date.now() }); break;
    case "account": s.set({ account: m.account }); break;
    case "ptt": onPtt(m.down); break;
    // Live mic (double-tap the talk key, or the pill's ✕): this window's always-on mic, switched on or off from anywhere.
    case "liveMic":
      if (m.on && !s.micOn) void micOn().then(() => { if (!useBuddy.getState().micOn) send({ type: "mic", on: false }); });
      else if (!m.on && s.micOn) micOff();
      break;
    case "health": s.set({ health: m.health, lastHealthAt: Date.now(), ...(m.health.killSwitch !== undefined ? { killSwitch: m.health.killSwitch } : {}) }); break;
    case "risk": s.set({ risk: m.settings, dailyLossUsed: m.dailyLossUsed }); break;
    case "ticks": {
      const positions = s.positions.map((p) => {
        const ltp = m.ticks[p.tradingsymbol];
        return ltp === undefined ? p : { ...p, ltp, unrealised: Math.round((ltp - p.averagePrice) * p.quantity * 100) / 100 };
      });
      s.set({ positions, lastDataAt: Date.now() });
      break;
    }
  }
}
