import { useBuddy } from "../store";
import { api } from "../format";

function Dot({ ok, label, value }: { ok: boolean | null; label: string; value: string }) {
  return <span className="health" title={`${label}: ${value}`}><i className={ok === null ? "dot warn" : ok ? "dot ok" : "dot off"} />{label}<em>{value}</em></span>;
}

export function TopBar({ onSettings }: { onSettings: () => void }) {
  const { health, connected } = useBuddy();
  const live = health?.mode === "LIVE";
  return (
    <header className="topbar">
      <div className="brand"><span className="logo">●</span> Buddy <small>voice trading terminal</small></div>
      <span className={`mode ${live ? "live" : "paper"}`}>{live ? "LIVE TRADING" : "PAPER TRADING"}</span>
      {health && <span className={`source ${health.market}`}>{health.market === "demo" ? "Demo market data" : "Kite live data"}</span>}
      <div className="healthrow">
        <Dot ok={connected} label="Server" value={connected ? "connected" : "reconnecting"} />
        <Dot ok={health ? health.whisper === "ok" : null} label="Speech" value={health?.whisper ?? "…"} />
        <Dot ok={health ? health.kite === "connected" : null} label="Kite" value={health?.kite ?? "…"} />
        <Dot ok={health ? health.claude === "ready" : null} label="Claude" value={health?.claude ?? "…"} />
        <Dot ok={health ? health.ipGuard === "match" : null} label="Static IP" value={health?.ipGuard ?? "…"} />
      </div>
      <button className="ghost" onClick={() => void api("/api/killswitch", { on: true })} title="Stop all new orders">Kill switch</button>
      <button className="ghost" onClick={onSettings}>Settings</button>
    </header>
  );
}
