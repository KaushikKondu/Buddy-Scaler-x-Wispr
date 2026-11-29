import { useEffect, useState } from "react";
import type { RiskSettings } from "@buddy/shared";
import { useBuddy } from "./store";
import { connect } from "./socket";
import { api } from "./format";
import { Header } from "./components/Header";
import { Assistant } from "./components/Assistant";
import { Summary } from "./components/Portfolio";
import { Book } from "./components/Book";
import { Settings } from "./components/Settings";

export function App() {
  const [open, setOpen] = useState(false);
  const [demoRisk, setDemoRisk] = useState<RiskSettings | null>(null);
  const set = useBuddy((s) => s.set);

  useEffect(() => {
    connect();
    void api<{ risk: RiskSettings | null; demoRisk: RiskSettings }>("/api/state").then((s) => {
      setDemoRisk(s.demoRisk);
      set({ riskConfigured: s.risk !== null, ...(s.risk ? { risk: s.risk } : {}) });
    }).catch(() => undefined);
  }, [set]);

  const useDemo = demoRisk ? () => void api("/api/risk", demoRisk).then(() => set({ riskConfigured: true, risk: demoRisk })) : undefined;

  return (
    <div className="app">
      <Header onSettings={() => setOpen(true)} />
      <main className="layout">
        <Assistant />
        <aside className="rail">
          <Summary onSetLimits={() => setOpen(true)} onDemoLimits={useDemo} />
          <Book />
        </aside>
      </main>
      {open && <Settings onClose={() => setOpen(false)} demoRisk={demoRisk} />}
    </div>
  );
}
