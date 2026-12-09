import { useEffect, useState } from "react";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Checkbox from "@mui/material/Checkbox";
import FormControlLabel from "@mui/material/FormControlLabel";
import InputAdornment from "@mui/material/InputAdornment";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import type { HealthStatus, RiskSettings } from "@buddy/shared";
import { BUDDY_VERSION } from "@buddy/shared";
import { useBuddy } from "../../store";
import { api } from "../../format";
import { DEMO } from "../../socket";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { EntityText } from "../../ui/EntityText";
import { Eyebrow } from "../../ui/Eyebrow";
import { FreshnessMeter } from "../../ui/FreshnessMeter";
import { Tag, type TagTone } from "../../ui/Tag";
import { useDashboard } from "../context";

const FIELDS: Array<[keyof RiskSettings, string, string]> = [
  ["maxOrderValue", "Maximum order value", "₹"],
  ["maxQuantity", "Maximum quantity per order", "units"],
  ["maxLots", "Maximum lots per order", "lots"],
  ["maxLossPerTrade", "Maximum loss per trade", "₹"],
  ["dailyLossLimit", "Daily loss limit", "₹"],
  ["maxOpenPositions", "Maximum open positions", "count"],
  ["maxMarginUtilisation", "Maximum margin utilisation", "0–1"],
];
export const RISK_FIELD_COUNT = FIELDS.length;

/** User-configured risk limits. Checked by plain code on every order, never by AI. */
export function RiskForm() {
  const { risk, riskConfigured, set } = useBuddy();
  const { useDemoLimits } = useDashboard();
  const [form, setForm] = useState<Record<string, string>>({});
  const [restricted, setRestricted] = useState("");
  const [shorting, setShorting] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  // Edits not saved yet. The server re-sends the saved limits every few seconds; while the trader is
  // typing, that must not put the old numbers back.
  const [dirty, setDirty] = useState(false);
  const saved = riskConfigured && risk ? JSON.stringify(risk) : "";

  useEffect(() => {
    if (!saved || dirty) return;
    const r = JSON.parse(saved) as RiskSettings;
    setForm(Object.fromEntries(FIELDS.map(([k]) => [k, String(r[k])])));
    setRestricted(r.restrictedSymbols.join(", "));
    setShorting(r.allowShorting);
  }, [saved, dirty]);

  const edit = (k: string, v: string) => { setDirty(true); setForm((f) => ({ ...f, [k]: v.replace(/[^\d.]/g, "") })); };
  const invalid = FIELDS.find(([k]) => !/^\d*\.?\d+$|^\d+\.?$/.test(form[k] ?? ""));

  const save = async () => {
    if (invalid) { setMsg({ ok: false, text: `Enter a number for ${invalid[1].toLowerCase()}.` }); return; }
    const body: RiskSettings = {
      ...(Object.fromEntries(FIELDS.map(([k]) => [k, Number(form[k])])) as unknown as RiskSettings),
      restrictedSymbols: restricted.split(",").map((s) => s.trim()).filter(Boolean), allowShorting: shorting,
    };
    try { await api("/api/risk", body); set({ riskConfigured: true, risk: body }); setDirty(false); setMsg({ ok: true, text: "Risk limits saved." }); }
    catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  };

  return (
    <Box sx={{ p: 2, display: "flex", flexDirection: "column", gap: 2 }}>
      <Typography variant="body2" color="text.secondary">Every order is checked against these limits by plain code, never by AI. Inside your limits an order goes straight out, with no confirmation; one that breaks a limit is blocked. Squaring off is never blocked by these limits.</Typography>
      <Typography variant="body2" color="text.secondary">Order defaults when you don't say: intraday, market order, nearest expiry, 1 lot. Change them by voice, e.g. "always carry forward", "always ask price", "reset defaults".</Typography>
      <Box sx={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 13rem), 1fr))", gap: 2, pt: 0.5 }}>
        {FIELDS.map(([k, label, unit]) => (
          <TextField
            key={k} label={label} value={form[k] ?? ""} onChange={(e) => edit(k, e.target.value)}
            slotProps={{ htmlInput: { inputMode: "decimal", autoComplete: "off" }, input: { endAdornment: <InputAdornment position="end"><Typography variant="caption" color="text.secondary">{unit}</Typography></InputAdornment> } }}
          />
        ))}
      </Box>
      <TextField label="Restricted symbols" value={restricted} onChange={(e) => { setDirty(true); setRestricted(e.target.value); }} placeholder="e.g. ADANIENT, YESBANK" />
      <FormControlLabel control={<Checkbox size="small" checked={shorting} onChange={(e) => { setDirty(true); setShorting(e.target.checked); }} />} label="Allow selling what I don't hold (shorting / option writing)" />
      <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
        <Button variant="contained" onClick={() => void save()} disabled={FIELDS.some(([k]) => form[k] === undefined || form[k] === "")}>Save limits</Button>
        {useDemoLimits && <Button variant="tonal" onClick={() => { useDemoLimits(); setDirty(false); setMsg({ ok: true, text: "Demo limits applied (paper only)." }); }}>Use demo limits</Button>}
      </Box>
      {msg && <Alert severity={msg.ok ? "success" : "error"} variant="outlined">{msg.text}</Alert>}
    </Box>
  );
}

type Fact = [label: string, value: string, tone: TagTone];
export function healthFacts(h: HealthStatus | null): Fact[] {
  if (!h) return [];
  return [
    ["Market data", h.market === "kite" ? "Kite live" : "Demo", h.market === "kite" ? "ok" : "neutral"],
    ["Zerodha Kite", h.kite === "connected" && h.kiteAccount ? `connected · ${h.kiteAccount.userId}` : h.kite, h.kite === "connected" ? "ok" : h.kite === "login required" ? "warn" : "neutral"],
    ["Speech-to-text", DEMO ? "browser" : h.openai === "ready" ? "cloud (fast)" : `local ${h.whisper}`, DEMO ? "neutral" : h.openai === "ready" || h.whisper === "ok" ? "ok" : "error"],
    ["Static IP check", h.ipGuard === "not configured" ? "optional · not added" : h.ipGuard, h.ipGuard === "match" ? "ok" : h.ipGuard === "mismatch" || h.ipGuard === "unknown" ? "error" : "neutral"],
    ["Live trading", h.liveAllowed ? "available" : "not available here", h.liveAllowed ? "warn" : "neutral"],
  ];
}
/** "4 of 6 ok" */
export function useHealthCount() {
  const facts = healthFacts(useBuddy((s) => s.health));
  if (!facts.length) return "waiting";
  const n = (tones: TagTone[]) => facts.filter((f) => tones.includes(f[2])).length;
  const parts = [[n(["ok"]), "ok"], [n(["warn", "error"]), "need attention"], [n(["neutral"]), "off"]] as const;
  return parts.filter(([c]) => c > 0).map(([c, l]) => `${c} ${c === 1 && l === "need attention" ? "needs attention" : l}`).join(" · ");
}

/** Connections, versions and the kill switch. */
export function HealthPanel() {
  const { health, connected, lastHealthAt, killSwitch, set } = useBuddy();
  const [ask, setAsk] = useState<"stop" | "resume" | null>(null);
  const toggle = async (on: boolean) => { try { await api("/api/killswitch", { on }); set({ killSwitch: on }); } catch { /* status shows via health */ } };
  return (
    <Box sx={{ p: 2, display: "flex", flexDirection: "column", gap: 1.5 }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
        <Tag tone={connected ? "ok" : "error"} dot>{connected ? "connected" : "reconnecting"}</Tag>
        <Tag tone={health?.mode === "LIVE" ? "error" : "accent"}>{health?.mode === "LIVE" ? "Live" : "Paper"}</Tag>
        <Box sx={{ ml: "auto" }}><FreshnessMeter label="Health" updatedAt={lastHealthAt} staleAfterMs={15000} /></Box>
      </Box>
      <Box component="dl" sx={{ m: 0, display: "grid", gridTemplateColumns: "1fr auto", rowGap: 1, columnGap: 2, alignItems: "center" }}>
        {healthFacts(health).map(([k, v, tone]) => (
          <Box key={k} sx={{ display: "contents" }}>
            <Typography component="dt" variant="body2" color="text.secondary">{k}</Typography>
            <Box component="dd" sx={{ m: 0, justifySelf: "end" }}><Tag tone={tone}>{v}</Tag></Box>
          </Box>
        ))}
        <Typography component="dt" variant="body2" color="text.secondary">Version</Typography>
        <Box component="dd" sx={{ m: 0, justifySelf: "end" }}>
          <EntityText value={BUDDY_VERSION} label={`v${BUDDY_VERSION.split(" ")[0]}${health?.version && health.version !== BUDDY_VERSION ? " · server differs, reload" : ""}`} muted />
        </Box>
      </Box>
      <Box data-tour="kill-switch" sx={{ borderTop: "1px solid", borderColor: "divider", pt: 1.5, display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
        <Box sx={{ flex: 1, minWidth: "10rem" }}>
          <Eyebrow>Kill switch</Eyebrow>
          <Typography variant="body2" color="text.secondary">{killSwitch ? "On: no new orders will be placed." : "Off: orders go through your limits."}</Typography>
        </Box>
        {killSwitch
          ? <Button variant="outlined" onClick={() => setAsk("resume")}>Resume trading</Button>
          : <Button variant="contained" color="error" onClick={() => setAsk("stop")}>Stop trading</Button>}
      </Box>
      <ConfirmDialog
        open={ask !== null} onClose={() => setAsk(null)}
        title={ask === "stop" ? "Stop trading?" : "Resume trading?"}
        body={ask === "stop" ? "Buddy will refuse every new order until you resume. Open orders and positions are not touched." : "Buddy will accept new orders again, still checked against your risk limits."}
        confirmLabel={ask === "stop" ? "Stop trading" : "Resume trading"} tone={ask === "stop" ? "error" : "primary"}
        onConfirm={() => void toggle(ask === "stop")}
      />
    </Box>
  );
}
