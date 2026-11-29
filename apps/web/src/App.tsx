import { useEffect, useState } from "react";
import type { RiskSettings } from "@buddy/shared";
import { useBuddy } from "./store";
import { DEMO, connect } from "./socket";
import { api } from "./format";
import { TopBar } from "./components/TopBar";
import { Conversation } from "./components/Conversation";
import { Portfolio } from "./components/Portfolio";
import { Orders, Positions } from "./components/Tables";
import { Settings } from "./components/Settings";

export function App() {
  const [open, setOpen] = useState(false);
  const [demoRisk, setDemoRisk] = useState<RiskSettings | null>(null);
  const { riskConfigured, set } = useBuddy();

  useEffect(() => {
    connect();
    void api<{ risk: RiskSettings | null; demoRisk: RiskSettings; health: unknown }>("/api/state").then((s) => {
      setDemoRisk(s.demoRisk);
      set({ riskConfigured: s.risk !== null, ...(s.risk ? { risk: s.risk } : {}) });
    }).catch(() => undefined);
  }, [set]);

  return (
    <div className="app">
      <TopBar onSettings={() => setOpen(true)} />
      {DEMO && (
        <div className="banner demo">
          Web demo: Buddy's real parser, risk engine and paper broker running in your browser on simulated prices. Type commands (voice works in the Docker version).
        </div>
      )}
      {!riskConfigured && (
        <div className="banner">
          Set your risk limits before trading — orders are blocked until you do.
          <button onClick={() => setOpen(true)}>Set limits</button>
          {demoRisk && <button className="ghost" onClick={() => void api("/api/risk", demoRisk).then(() => set({ riskConfigured: true, risk: demoRisk }))}>Use demo limits</button>}
        </div>
      )}
      <main className="grid">
        <Conversation />
        <div className="side">
          <Portfolio />
          <Positions />
          <Orders />
        </div>
      </main>
      {open && <Settings onClose={() => setOpen(false)} demoRisk={demoRisk} />}
    </div>
  );
}
