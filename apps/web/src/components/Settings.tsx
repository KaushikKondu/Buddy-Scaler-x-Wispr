import { useEffect, useState } from "react";
import { englishVoices, micOff, micOn, speak } from "../audio";
import { PAUSE, save, type PausePref } from "../store";
import type { RiskSettings } from "@buddy/shared";
import { useBuddy } from "../store";
import { api } from "../format";
import { DEMO } from "../socket";
import { BUDDY_VERSION } from "@buddy/shared";
import { CloseIcon } from "./Icons";

const FIELDS: Array<[keyof RiskSettings, string, string]> = [
  ["maxOrderValue", "Maximum order value", "₹"],
  ["maxQuantity", "Maximum quantity per order", "units"],
  ["maxLots", "Maximum lots per order", "lots"],
  ["maxLossPerTrade", "Maximum loss per trade", "₹"],
  ["dailyLossLimit", "Daily loss limit", "₹"],
  ["maxOpenPositions", "Maximum open positions", ""],
  ["maxMarginUtilisation", "Maximum margin utilisation", "0–1"],
];

export function Settings({ onClose, demoRisk }: { onClose: () => void; demoRisk: RiskSettings | null }) {
  const { risk, riskConfigured, health, set } = useBuddy();
  const [tab, setTab] = useState<"risk" | "voice" | "broker" | "mode">(riskConfigured ? "voice" : "risk");
  const { voiceURI, bargeInPref, pausePref, headphones, micOn: micIsOn } = useBuddy();
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() => englishVoices());
  useEffect(() => {
    const synth = window.speechSynthesis;
    if (!synth) return;
    const update = () => setVoices(englishVoices());
    synth.addEventListener?.("voiceschanged", update);
    update();
    return () => synth.removeEventListener?.("voiceschanged", update);
  }, []);
  const [form, setForm] = useState<Record<string, string>>({});
  const [restricted, setRestricted] = useState("");
  const [shorting, setShorting] = useState(false);
  const [keys, setKeys] = useState({ kiteApiKey: "", kiteApiSecret: "", anthropicApiKey: "", openaiApiKey: "" });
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
    try { await api("/api/keys", body); setKeys({ kiteApiKey: "", kiteApiSecret: "", anthropicApiKey: "", openaiApiKey: "" }); setMsg("Saved. Keys are stored encrypted on the server and never shown again."); }
    catch (e) { setMsg((e as Error).message); }
  };
  const setMode = async (mode: "PAPER" | "LIVE") => {
    try { await api("/api/mode", { mode, confirm: goLive }); setMsg(mode === "LIVE" ? "Live trading is ON." : "Back to paper trading."); }
    catch (e) { setMsg((e as Error).message); }
  };

  return (
    <div className="modalbg" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>Settings</h2>
          <button className="icon" onClick={onClose} aria-label="Close"><CloseIcon /></button>
        </div>
        <div className="tabs" role="tablist">
          {(["risk", "voice", "broker", "mode"] as const).map((t) => <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? "active" : ""} onClick={() => { setTab(t); setMsg(null); }}>{t === "risk" ? "Risk limits" : t === "voice" ? "Voice" : t === "broker" ? "Connections" : "Trading mode"}</button>)}
        </div>
        {tab === "voice" && (
          <div className="form">
            <p className="lead">Pick the voice Buddy speaks with. Voices marked Premium or Enhanced sound the most natural.</p>
            <label className="wide"><span>Voice</span>
              <select value={voiceURI ?? voices[0]?.voiceURI ?? ""} onChange={(e) => { set({ voiceURI: e.target.value }); save("buddy.voice", e.target.value); }}>
                {voices.length === 0 && <option value="">Default system voice</option>}
                {voices.map((v) => <option key={v.voiceURI} value={v.voiceURI}>{v.name} ({v.lang})</option>)}
              </select>
            </label>
            <div className="row"><button className="ghost" onClick={() => speak("Bought 2 lots of Nifty 24000 call at ₹182.50. Your stop loss is at ₹150.", true)}>Preview voice</button></div>
            <p className="muted small">On a Mac you can add more natural voices: System Settings → Accessibility → Spoken Content → System voice → Manage Voices, then download an English (India, UK or US) voice marked Premium or Enhanced and reload Buddy.</p>
            <label className="wide"><span>Interrupt by voice</span>
              <select value={bargeInPref} onChange={(e) => { const v = e.target.value as "auto" | "on" | "off"; set({ bargeInPref: v }); save("buddy.bargeInPref", v); }}>
                <option value="auto">Automatic: only with headphones {headphones ? "(headphones detected)" : "(no headphones detected)"}</option>
                <option value="on">Always (use with headphones)</option>
                <option value="off">Never</option>
              </select>
            </label>
            <p className="muted small">On laptop speakers the mic can hear Buddy, so interrupting is off unless headphones are connected. You can always click "Stop speaking".</p>
            <label className="wide"><span>End of speech</span>
              <select value={pausePref} onChange={(e) => {
                const v = e.target.value as PausePref; set({ pausePref: v }); save("buddy.pausePref", v);
                if (micIsOn) { micOff(); void micOn(); } // the new pause applies when the mic restarts
              }}>
                {(Object.keys(PAUSE) as PausePref[]).map((k) => <option key={k} value={k}>{PAUSE[k].label}</option>)}
              </select>
            </label>
            <p className="muted small">How long a silence means you've finished. Shorter is faster; longer lets you pause mid-sentence without being cut off.</p>
          </div>
        )}

        {tab === "risk" && (
          <div className="form">
            <p className="lead">Every order is checked against these limits by plain code, never by AI. Inside your limits an order goes straight out, with no confirmation; one that breaks a limit is blocked. Squaring off is never blocked by these limits.</p>
            <p className="muted small">Order defaults when you don't say: intraday, market order, nearest expiry, 1 lot. Change them by voice, e.g. "always carry forward", "always ask price", "reset defaults".</p>
            {FIELDS.map(([k, label, unit]) => (
              <label key={k}><span>{label}</span><input type="number" step="any" min="0" value={form[k] ?? ""} onChange={(e) => setForm({ ...form, [k]: e.target.value })} /><em>{unit}</em></label>
            ))}
            <label><span>Restricted symbols</span><input value={restricted} onChange={(e) => setRestricted(e.target.value)} placeholder="e.g. ADANIENT, YESBANK" /><em /></label>
            <label className="check"><input type="checkbox" checked={shorting} onChange={(e) => setShorting(e.target.checked)} /> Allow selling what I don't hold (shorting / option writing)</label>
            <div className="row">
              <button className="primary" onClick={() => void saveRisk()} disabled={FIELDS.some(([k]) => form[k] === undefined || form[k] === "")}>Save limits</button>
              {demoRisk && <button className="ghost" onClick={() => void saveRisk(demoRisk)}>Use demo limits (paper only)</button>}
            </div>
          </div>
        )}

        {tab === "broker" && DEMO && (
          <div className="form">
            <p className="lead">Broker keys can't be added in the web demo. It always runs paper trading on simulated prices.</p>
            <ul className="facts">
              <li><span>Market data</span><b>{health?.market === "kite" ? "Kite live" : "Demo (simulated)"}</b></li>
              <li><span>Zerodha Kite</span><b>{health?.kite}</b></li>
              <li><span>Speech-to-text</span><b>{DEMO ? "Browser (demo)" : `${health?.openai === "ready" ? "cloud (fast)" : "cloud: key not set"} · local ${health?.whisper}`}</b></li>
              <li><span>Claude fallback</span><b>{health?.claude}</b></li>
              <li><span>Static IP check</span><b>{health?.ipGuard}</b></li>
              <li><span>Version</span><b>page {BUDDY_VERSION}{health?.version && health.version !== BUDDY_VERSION ? ` · server ${health.version} (reload or rebuild)` : ""}</b></li>
            </ul>

            <p className="muted">Run the Docker version (<code>docker compose up --build</code>) to connect Zerodha Kite, Claude and local Whisper speech-to-text.</p>
          </div>
        )}
        {tab === "broker" && !DEMO && (
          <div className="form">
            <p className="lead">All optional. Without keys Buddy runs on demo prices in paper mode. You can also set these in <code>.env</code>.</p>
            <label><span>Kite API key</span><input value={keys.kiteApiKey} onChange={(e) => setKeys({ ...keys, kiteApiKey: e.target.value })} autoComplete="off" /><em /></label>
            <label><span>Kite API secret</span><input type="password" value={keys.kiteApiSecret} onChange={(e) => setKeys({ ...keys, kiteApiSecret: e.target.value })} autoComplete="off" /><em /></label>
            <label><span>Anthropic API key</span><input type="password" value={keys.anthropicApiKey} onChange={(e) => setKeys({ ...keys, anthropicApiKey: e.target.value })} autoComplete="off" /><em /></label>
            <label><span>OpenAI API key</span><input type="password" value={keys.openaiApiKey} onChange={(e) => setKeys({ ...keys, openaiApiKey: e.target.value })} autoComplete="off" placeholder="fast cloud speech-to-text" /><em /></label>
            <div className="row">
              <button className="primary" onClick={() => void saveKeys()}>Save keys</button>
              <a className={`button ghost ${health?.kite === "not configured" ? "disabled" : ""}`} href="/api/kite/login">Log in to Zerodha</a>
            </div>
            <ul className="facts">
              <li><span>Market data</span><b>{health?.market === "kite" ? "Kite live" : "Demo (simulated)"}</b></li>
              <li><span>Zerodha Kite</span><b>{health?.kite}</b></li>
              <li><span>Speech-to-text</span><b>{DEMO ? "Browser (demo)" : `${health?.openai === "ready" ? "cloud (fast)" : "cloud: key not set"} · local ${health?.whisper}`}</b></li>
              <li><span>Claude fallback</span><b>{health?.claude}</b></li>
              <li><span>Static IP check</span><b>{health?.ipGuard}</b></li>
              <li><span>Version</span><b>page {BUDDY_VERSION}{health?.version && health.version !== BUDDY_VERSION ? ` · server ${health.version} (reload or rebuild)` : ""}</b></li>
            </ul>
            <p className="muted">Kite redirect URL: <code>{location.origin}/api/kite/callback</code></p>
          </div>
        )}

        {tab === "mode" && (
          <div className="form">
            <p className="lead">You are in <b className={health?.mode === "LIVE" ? "neg" : ""}>{health?.mode === "LIVE" ? "live" : "paper"}</b> trading mode.</p>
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
