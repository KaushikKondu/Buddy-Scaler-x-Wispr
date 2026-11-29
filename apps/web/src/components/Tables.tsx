import { useBuddy } from "../store";
import { inr, pnlClass, signed } from "../format";

export function Positions() {
  const positions = useBuddy((s) => s.positions);
  return (
    <section className="panel">
      <h3>Positions <small>{positions.filter((p) => p.quantity !== 0).length} open</small></h3>
      <table>
        <thead><tr><th>Instrument</th><th>Product</th><th>Side</th><th className="r">Qty</th><th className="r">Avg</th><th className="r">LTP</th><th className="r">P&L</th><th className="r">SL</th><th className="r">Target</th></tr></thead>
        <tbody>
          {positions.length === 0 && <tr><td colSpan={9} className="muted">No positions yet.</td></tr>}
          {positions.map((p) => {
            const total = p.realised + p.unrealised;
            return (
              <tr key={`${p.tradingsymbol}:${p.product}`} className={p.quantity === 0 ? "closed" : ""}>
                <td>{p.tradingsymbol}<small> {p.exchange}</small></td><td>{p.product}</td>
                <td className={p.quantity > 0 ? "pos" : p.quantity < 0 ? "neg" : "muted"}>{p.quantity > 0 ? "BUY" : p.quantity < 0 ? "SELL" : "—"}</td>
                <td className="r">{p.quantity}</td><td className="r">{inr(p.averagePrice)}</td><td className="r">{inr(p.ltp)}</td>
                <td className={`r ${pnlClass(total)}`}>{signed(total)}</td>
                <td className="r">{p.stopLoss !== null ? inr(p.stopLoss) : "—"}</td><td className="r">{p.target !== null ? inr(p.target) : "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

export function Orders() {
  const orders = useBuddy((s) => s.orders);
  return (
    <section className="panel">
      <h3>Orders <small>broker status</small></h3>
      <table>
        <thead><tr><th>Time</th><th>Order ID</th><th>Instrument</th><th>Side</th><th>Type</th><th className="r">Filled / Qty</th><th className="r">Avg</th><th>Status</th></tr></thead>
        <tbody>
          {orders.length === 0 && <tr><td colSpan={8} className="muted">No orders yet.</td></tr>}
          {orders.map((o) => (
            <tr key={o.id}>
              <td>{new Date(o.timestamp).toLocaleTimeString("en-IN")}</td><td className="mono">{o.id}</td><td>{o.tradingsymbol}</td>
              <td className={o.side === "BUY" ? "pos" : "neg"}>{o.side}</td>
              <td>{o.orderType}{o.price ? ` ${inr(o.price)}` : ""}{o.triggerPrice ? ` trg ${inr(o.triggerPrice)}` : ""}</td>
              <td className="r">{o.filledQuantity} / {o.quantity}</td><td className="r">{o.averagePrice ? inr(o.averagePrice) : "—"}</td>
              <td><span className={`status s-${o.status.toLowerCase()}`} title={o.statusMessage}>{o.status.replace("_", " ")}</span></td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
