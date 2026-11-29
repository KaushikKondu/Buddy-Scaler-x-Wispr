import { useBuddy } from "../store";
import { api } from "../format";
import { DEMO } from "../socket";
import { GearIcon, StopIcon } from "./Icons";

export function Header({ onSettings }: { onSettings: () => void }) {
  const { health, connected } = useBuddy();
  const live = health?.mode === "LIVE";
  const source = DEMO ? "Web demo · simulated prices" : health?.market === "kite" ? "Kite · live prices" : "Demo prices";
  return (
    <header className="header">
      <div className="brand">
        <span className="mark" aria-hidden />
        <span className="name">Buddy</span>
      </div>
      <span className={`mode ${live ? "live" : ""}`}>{live ? "Live" : "Paper"}</span>
      <span className="source"><i className={connected ? "on" : ""} />{connected ? source : "Reconnecting…"}</span>
      <div className="spacer" />
      <button className="quiet" onClick={() => void api("/api/killswitch", { on: true })} title="Block all new orders">
        <StopIcon /><span>Stop trading</span>
      </button>
      <button className="icon" onClick={onSettings} aria-label="Settings" title="Settings"><GearIcon /></button>
    </header>
  );
}
