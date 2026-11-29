import { useEffect, useState } from "react";
import type { RiskSettings } from "@buddy/shared";
import { useBuddy } from "../store";
import { api } from "../format";
import { DEMO } from "../socket";

const FIELDS: Array<[keyof RiskSettings, string, string]> = [
  ["maxOrderValue", "Maximum order value", "₹"],
  ["maxQuantity", "Maximum quantity per order", "units"],
  ["maxLots", "Maximum lots per order", "lots"],
  ["maxLossPerTrade", "Maximum loss per trade", "₹"],
  ["dailyLossLimit", "Daily loss limit", "₹"],
  ["maxOpenPositions", "Maximum open positions", ""],
  ["maxMarginUtilisation", "Maximum margin utilisation", "0–1"],
  ["confirmationThreshold", "Confirm orders above", "₹"],
];

export function Settings({ onClose, demoRisk }: { onClose: () => void; demoRisk: RiskSettings | null }) {
  const { risk, riskConfigured, health, set } = useBuddy();
  const [tab, setTab] = useState<"risk" | "broker" | "mode">(riskConfigured ? "broker" : "risk");
  const [form, setForm] = useState<Record<string, string>>({});
  const [restricted, setRestricted] = useState("");
  const [shorting, setShorting] = useState(false);
  const [keys, setKeys] = useState({ kiteApiKey: "", kiteApiSecret: "", anthropicApiKey: "" });
  const [goLive, setGoLive] = useState("");
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    if (riskConfigured && risk) {
      setForm(Object.fromEntries(FIELDS.map(([k]) => [k, String(risk[k])])));
      setRestricted(risk.restrictedSymbols.join(", "));
      setShorting(risk.allowShorting);
    }
  }, [riskConfigured, risk]);

  const saveRisk = async (r?: RiskSettings) => {
    const body: RiskSettings = r ?? {
      ...(Object.fromEntries(FIELDS.map(([k]) => [k, Number(form[k])])) as unknown as RiskSettings),
      restrictedSymbols: restricted.split(",").map((s) => s.trim()).filter(Boolean), allowShorting: shorting,
    };
    try { await api("/api/risk", body); set({ riskConfigured: true, risk: body }); setMsg("Risk limits saved."); }
    catch (e) { setMsg((e as Error).message); }
  };
  const saveKeys = async () => {
    const body = Object.fromEntries(Object.entries(keys).filter(([, v]) => v.trim() !== ""));
    try { await api("/api/keys", body); setKeys({ kiteApiKey: "", kiteApiSecret: "", anthropicApiKey: "" }); setMsg("Saved. Keys are stored encrypted on the server and never shown again."); }
    catch (e) { setMsg((e as Error).message); }
  };
  const setMode = async (mode: "PAPER" | "LIVE") => {
    try { await api("/api/mode", { mode, confirm: goLive }); setMsg(mode === "LIVE" ? "Live trading is ON." : "Back to paper trading."); }
    catch (e) { setMsg((e as Error).message); }
  };

  return (
    <div className="modalbg" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modalhead">
          <h2>Settings</h2>
          <div className="tabs">
            {(["risk", "broker", "mode"] as const).map((t) => <button key={t} className={tab === t ? "active" : ""} onClick={() => { setTab(t); setMsg(null); }}>{t === "risk" ? "Risk limits" : t === "broker" ? "Broker & keys" : "Trading mode"}</button>)}
          </div>
          <button className="ghost" onClick={onClose}>Close</button>
        </div>

        {tab === "risk" && (
          <div className="form">
            <p className="muted">Every order is checked against these limits by plain code, never by AI. Orders that break a limit are blocked.</p>
            {FIELDS.map(([k, label, unit]) => (
              <label key={k}><span>{label}</span><input type="number" step="any" min="0" value={form[k] ?? ""} onChange={(e) => setForm({ ...form, [k]: e.target.value })} /><em>{unit}</em></label>
            ))}
            <label><span>Restricted symbols</span><input value={restricted} onChange={(e) => setRestricted(e.target.value)} placeholder="e.g. ADANIENT, YESBANK" /><em /></label>
            <label className="check"><input type="checkbox" checked={shorting} onChange={(e) => setShorting(e.target.checked)} /> Allow selling what I don't hold (shorting / option writing)</label>
            <div className="row">
              <button onClick={() => void saveRisk()} disabled={FIELDS.some(([k]) => form[k] === undefined || form[k] === "")}>Save limits</button>
              {demoRisk && <button className="ghost" onClick={() => void saveRisk(demoRisk)}>Use demo limits (paper only)</button>}
            </div>
          </div>
        )}

        {tab === "broker" && DEMO && (
          <div className="form">
            <p>Broker keys can't be added in the web demo. It always runs paper trading on simulated prices.</p>
            <p className="muted">Run the Docker version (<code>docker compose up --build</code>) to connect Zerodha Kite, Claude and local Whisper speech-to-text.</p>
          </div>
        )}
        {tab === "broker" && !DEMO && (
          <div className="form">
            <p className="muted">All optional. Without keys Buddy runs on demo market data in paper mode. You can also set these in <code>.env</code>.</p>
            <label><span>Kite API key</span><input value={keys.kiteApiKey} onChange={(e) => setKeys({ ...keys, kiteApiKey: e.target.value })} autoComplete="off" /><em /></label>
            <label><span>Kite API secret</span><input type="password" value={keys.kiteApiSecret} onChange={(e) => setKeys({ ...keys, kiteApiSecret: e.target.value })} autoComplete="off" /><em /></label>
            <label><span>Anthropic API key</span><input type="password" value={keys.anthropicApiKey} onChange={(e) => setKeys({ ...keys, anthropicApiKey: e.target.value })} autoComplete="off" /><em /></label>
            <div className="row">
              <button onClick={() => void saveKeys()}>Save keys</button>
              <a className={`button ghost ${health?.kite === "not configured" ? "disabled" : ""}`} href="/api/kite/login">Log in to Zerodha</a>
            </div>
            <ul className="facts">
              <li>Kite: <b>{health?.kite}</b> · market data: <b>{health?.market}</b></li>
              <li>Claude fallback: <b>{health?.claude}</b></li>
              <li>Static IP check: <b>{health?.ipGuard}</b> (set <code>REGISTERED_STATIC_IPS</code> in .env)</li>
              <li>Kite redirect URL: <code>{location.origin}/api/kite/callback</code></li>
            </ul>
          </div>
        )}

        {tab === "mode" && (
          <div className="form">
            <p>Current mode: <b className={health?.mode === "LIVE" ? "neg" : "pos"}>{health?.mode}</b></p>
            <p className="muted">Live trading needs <code>ALLOW_LIVE=true</code>, a Zerodha login, a matching static IP and your risk limits. It can never be switched on by voice.</p>
            <label><span>Type GO LIVE</span><input value={goLive} onChange={(e) => setGoLive(e.target.value)} placeholder="GO LIVE" /><em /></label>
            <div className="row">
              <button className="danger" disabled={goLive !== "GO LIVE" || !health?.liveAllowed} onClick={() => void setMode("LIVE")}>Switch to LIVE</button>
              <button className="ghost" onClick={() => void setMode("PAPER")}>Back to PAPER</button>
            </div>
            {!health?.liveAllowed && <p className="muted">Live trading is disabled on this server (ALLOW_LIVE is not true).</p>}
          </div>
        )}
        {msg && <div className="notice">{msg}</div>}
      </div>
    </div>
  );
}
