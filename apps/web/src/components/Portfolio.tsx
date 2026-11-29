import { useBuddy } from "../store";
import { inr, pnlClass, signed } from "../format";

export function Portfolio() {
  const { pnl, risk, dailyLossUsed } = useBuddy();
  const lossPct = risk ? Math.min(100, (dailyLossUsed / Math.max(1, risk.dailyLossLimit)) * 100) : 0;
  return (
    <section className="panel portfolio">
      <div className="stat"><span>Total P&L</span><b className={pnlClass(pnl.total)}>{signed(pnl.total)}</b></div>
      <div className="stat"><span>Realised</span><b className={pnlClass(pnl.realised)}>{signed(pnl.realised)}</b></div>
      <div className="stat"><span>Unrealised</span><b className={pnlClass(pnl.unrealised)}>{signed(pnl.unrealised)}</b></div>
      <div className="stat"><span>Available margin</span><b>{inr(pnl.margins.available)}</b></div>
      <div className="stat"><span>Used margin</span><b>{inr(pnl.margins.used)}</b></div>
      <div className="stat wide">
        <span>Daily loss used {risk ? `${inr(dailyLossUsed)} of ${inr(risk.dailyLossLimit)}` : ""}</span>
        <div className="bar"><i style={{ width: `${lossPct}%` }} className={lossPct > 80 ? "hot" : ""} /></div>
      </div>
    </section>
  );
}
