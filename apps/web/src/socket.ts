import type { ClientMessage, ServerMessage } from "@buddy/shared";
import { useBuddy } from "./store";
import { speak } from "./audio";

let ws: WebSocket | null = null;
let retry = 0;

export function connect() {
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
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

function handle(m: ServerMessage) {
  const s = useBuddy.getState();
  switch (m.type) {
    case "state":
      // While the mic is on, "idle"-like end states fall back to listening once Buddy stops talking.
      s.set({ uiState: m.state });
      break;
    case "transcript": s.addChat("trader", m.text, m.source); break;
    case "reply":
      s.addChat("buddy", m.text);
      if (m.speak) speak(m.text);
      break;
    case "orderCard": s.set({ card: m.card }); break;
    case "positions": s.set({ positions: m.positions }); break;
    case "orders": s.set({ orders: m.orders }); break;
    case "pnl": s.set({ pnl: { realised: m.realised, unrealised: m.unrealised, total: m.total, margins: m.margins } }); break;
    case "health": s.set({ health: m.health }); break;
    case "risk": s.set({ risk: m.settings, dailyLossUsed: m.dailyLossUsed }); break;
    case "ticks": {
      const positions = s.positions.map((p) => {
        const ltp = m.ticks[p.tradingsymbol];
        return ltp === undefined ? p : { ...p, ltp, unrealised: Math.round((ltp - p.averagePrice) * p.quantity * 100) / 100 };
      });
      s.set({ positions });
      break;
    }
  }
}
