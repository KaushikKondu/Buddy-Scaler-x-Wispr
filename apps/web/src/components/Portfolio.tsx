import { useBuddy } from "../store";
import { inr, pnlClass, signed } from "../format";

export function Summary({ onSetLimits, onDemoLimits }: { onSetLimits: () => void; onDemoLimits?: () => void }) {
  const { pnl, risk, dailyLossUsed, riskConfigured } = useBuddy();
  const pct = risk ? Math.min(100, (dailyLossUsed / Math.max(1, risk.dailyLossLimit)) * 100) : 0;
  return (
    <section className="card summary">
      <div className="hero">
        <span>Today's P&L</span>
        <b className={pnlClass(pnl.total)}>{signed(pnl.total)}</b>
        <small>Realised {signed(pnl.realised)} · Unrealised {signed(pnl.unrealised)}</small>
      </div>
      <div className="kv">
        <div><span>Available margin</span><b>{inr(pnl.margins.available)}</b></div>
        <div><span>Used margin</span><b>{inr(pnl.margins.used)}</b></div>
        <div className="loss">
          <span>Daily loss limit</span>
          {riskConfigured && risk ? (
            <><b>{inr(dailyLossUsed)} <small>of {inr(risk.dailyLossLimit)}</small></b><div className="meter"><i style={{ width: `${pct}%` }} className={pct > 80 ? "hot" : ""} /></div></>
          ) : (
            <b className="unset">Not set</b>
          )}
        </div>
      </div>
      {!riskConfigured && (
        <div className="setup">
          <p>Set your risk limits to start trading. Orders are blocked until you do.</p>
          <div>
            {onDemoLimits && <button className="primary" onClick={onDemoLimits}>Use demo limits</button>}
            <button className="ghost" onClick={onSetLimits}>Set my own</button>
          </div>
        </div>
      )}
    </section>
  );
}
