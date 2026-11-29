import { useState } from "react";
import { useBuddy } from "../store";
import { inr, pnlClass, prettySymbol, signed } from "../format";

const STATUS: Record<string, string> = { COMPLETE: "Filled", OPEN: "Open", PARTIAL: "Partial", TRIGGER_PENDING: "Trigger pending", REJECTED: "Rejected", CANCELLED: "Cancelled", SUBMITTED: "Submitted" };

export function Book() {
  const { positions, orders } = useBuddy();
  const [tab, setTab] = useState<"positions" | "orders">("positions");
  const open = positions.filter((p) => p.quantity !== 0).length;
  return (
    <section className="card book">
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === "positions"} className={tab === "positions" ? "active" : ""} onClick={() => setTab("positions")}>Positions <span>{open}</span></button>
        <button role="tab" aria-selected={tab === "orders"} className={tab === "orders" ? "active" : ""} onClick={() => setTab("orders")}>Orders <span>{orders.length}</span></button>
      </div>
      {tab === "positions" ? (
        positions.length === 0 ? <p className="empty">No positions yet. Your trades will show up here.</p> : (
          <table>
            <thead><tr><th>Instrument</th><th className="r">Qty</th><th className="r">Avg · LTP</th><th className="r">P&L</th></tr></thead>
            <tbody>
              {positions.map((p) => {
                const total = p.realised + p.unrealised;
                return (
                  <tr key={`${p.tradingsymbol}:${p.product}`} className={p.quantity === 0 ? "closed" : ""}>
                    <td className="name"><b title={p.tradingsymbol}>{prettySymbol(p.tradingsymbol).split(" · ")[0]}</b><small>{prettySymbol(p.tradingsymbol).split(" · ")[1] ? `${prettySymbol(p.tradingsymbol).split(" · ")[1]} · ` : ""}{p.exchange} · {p.product === "MIS" ? "Intraday" : p.product === "CNC" ? "Delivery" : "Carry"}{p.stopLoss !== null && <> · <span className="sl">SL {inr(p.stopLoss)}</span></>}</small></td>
                    <td className="r">{p.quantity}</td>
                    <td className="r">{inr(p.averagePrice)}<small>{inr(p.ltp)}</small></td>
                    <td className={`r strong ${pnlClass(total)}`}>{signed(total)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )
      ) : (
        orders.length === 0 ? <p className="empty">No orders yet.</p> : (
          <table>
            <thead><tr><th>Instrument</th><th className="r">Filled</th><th className="r">Price</th><th>Status</th></tr></thead>
            <tbody>
              {orders.map((o) => (
                <tr key={o.id}>
                  <td className="name"><b><span className={`tag ${o.side.toLowerCase()}`}>{o.side}</span> <span title={o.tradingsymbol}>{prettySymbol(o.tradingsymbol)}</span></b><small>{new Date(o.timestamp).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", second: "2-digit" })} · {o.orderType} · {o.id}</small></td>
                  <td className="r">{o.filledQuantity}/{o.quantity}</td>
                  <td className="r">{o.averagePrice ? inr(o.averagePrice) : o.price ? inr(o.price) : o.triggerPrice ? inr(o.triggerPrice) : "—"}</td>
                  <td><span className={`chip s-${o.status.toLowerCase()}`} title={o.statusMessage}>{STATUS[o.status] ?? o.status}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        )
      )}
    </section>
  );
}
