import { useEffect, useState } from "react";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import FormControlLabel from "@mui/material/FormControlLabel";
import IconButton from "@mui/material/IconButton";
import MenuItem from "@mui/material/MenuItem";
import Switch from "@mui/material/Switch";
import Tab from "@mui/material/Tab";
import Tabs from "@mui/material/Tabs";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import CloseIcon from "@mui/icons-material/Close";
import { englishVoices, micOff, micOn, speak } from "../audio";
import { isElectron } from "../voice-route";
import type { PillPosition } from "@buddy/shared";
import { PAUSE, save, useBuddy, type PausePref } from "../store";
import { api, openKiteLogin } from "../format";
import { DEMO } from "../socket";
import { HealthPanel, RiskForm } from "../dashboard/panels/RiskPanels";
import type { SettingsTab } from "../dashboard/context";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { AccountTab, BrokersPanel } from "./Account";
import { EntityText } from "../ui/EntityText";
import { Tag } from "../ui/Tag";

const TABS: Array<[SettingsTab, string]> = [["voice", "Voice"], ["risk", "Risk limits"], ["broker", "Connections"], ["mode", "Trading mode"], ["display", "Display"]];

function Lead({ children }: { children: React.ReactNode }) {
  return <Typography color="text.secondary" variant="body2">{children}</Typography>;
}

function VoiceTab() {
  const { voiceURI, bargeInPref, pausePref, headphones, micOn: micIsOn, set } = useBuddy();
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() => englishVoices());
  useEffect(() => {
    const synth = window.speechSynthesis;
    if (!synth) return;
    const update = () => setVoices(englishVoices());
    synth.addEventListener?.("voiceschanged", update);
    update();
    return () => synth.removeEventListener?.("voiceschanged", update);
  }, []);
  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
      <Lead>Pick the voice Buddy speaks with. Voices marked Premium or Enhanced sound the most natural.</Lead>
      <TextField select label="Voice" value={voiceURI ?? voices[0]?.voiceURI ?? ""} onChange={(e) => { set({ voiceURI: e.target.value }); save("buddy.voice", e.target.value); }}>
        {voices.length === 0 && <MenuItem value="">Default system voice</MenuItem>}
        {voices.map((v) => <MenuItem key={v.voiceURI} value={v.voiceURI}>{v.name} ({v.lang})</MenuItem>)}
      </TextField>
      <Box><Button variant="tonal" onClick={() => speak("Bought 2 lots of Nifty 24000 call at ₹182.50. Your stop loss is at ₹150.", true)}>Preview voice</Button></Box>
      <Lead>On a Mac you can add more natural voices: System Settings → Accessibility → Spoken Content → System voice → Manage Voices, then download an English (India, UK or US) voice marked Premium or Enhanced and reload Buddy.</Lead>
      <TextField select label="Interrupt by voice" value={bargeInPref} onChange={(e) => { const v = e.target.value as "auto" | "on" | "off"; set({ bargeInPref: v }); save("buddy.bargeInPref", v); }}>
        <MenuItem value="auto">Automatic: only with headphones {headphones ? "(headphones detected)" : "(no headphones detected)"}</MenuItem>
        <MenuItem value="on">Always (use with headphones)</MenuItem>
        <MenuItem value="off">Never</MenuItem>
      </TextField>
      <Lead>On laptop speakers the mic can hear Buddy, so interrupting is off unless headphones are connected. You can always click "Stop speaking".</Lead>
      <TextField select label="End of speech" value={pausePref} onChange={(e) => {
        const v = e.target.value as PausePref; set({ pausePref: v }); save("buddy.pausePref", v);
        if (micIsOn) { micOff(); void micOn(); } // the new pause applies when the mic restarts
      }}>
        {(Object.keys(PAUSE) as PausePref[]).map((k) => <MenuItem key={k} value={k}>{PAUSE[k].label}</MenuItem>)}
      </TextField>
      <Lead>How long a silence means you've finished. Shorter is faster; longer lets you pause mid-sentence without being cut off.</Lead>
      {!DEMO && isElectron(navigator.userAgent) && <TalkKeySettings />}
    </Box>
  );
}

/** INPUT_MONITORING_SETTINGS in apps/desktop/src/engine-env.ts: the only settings pane Buddy may open. */
const INPUT_MONITORING = "x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent";

/** Desktop push-to-talk: the floating pill on/off, the talk key, and the Input Monitoring permission it needs. */
function TalkKeySettings() {
  const permission = useBuddy((s) => s.health?.keysPermission);
  const [pill, setPill] = useState<boolean | null>(null);
  const [position, setPosition] = useState<PillPosition>("bottom");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api<{ pill: boolean; position: PillPosition }>("/api/talk").then((t) => { setPill(t.pill); setPosition(t.position); }).catch((e: Error) => setError(e.message)); }, []);
  const toggle = (on: boolean) => { setPill(on); api("/api/talk", { pill: on }).catch((e: Error) => { setPill(!on); setError(e.message); }); };
  const move = (to: PillPosition) => { const was = position; setPosition(to); api("/api/talk", { position: to }).catch((e: Error) => { setPosition(was); setError(e.message); }); };
  return (
    <>
      <FormControlLabel control={<Switch checked={pill ?? true} disabled={pill === null} onChange={(e) => toggle(e.target.checked)} />} label="Floating pill" />
      <Lead>Hold <b>Left Option</b> on its own, speak, and let go: Buddy hears you from any app, through the pill. <b>Double-tap</b> it for the live mic: Buddy keeps listening and runs each command as soon as you finish saying it, until you tap it once more or click ✕ on the pill. While you hold it, ✕ cancels (nothing is sent) and ✓ sends. Left Option with any other key is typing, and is ignored.</Lead>
      <TextField select label="Pill position" value={position} disabled={pill === null || pill === false} onChange={(e) => move(e.target.value as PillPosition)}>
        <MenuItem value="bottom">Bottom centre</MenuItem>
        <MenuItem value="top">Top centre</MenuItem>
        <MenuItem value="left">Left centre</MenuItem>
        <MenuItem value="right">Right centre</MenuItem>
      </TextField>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
        <Typography variant="body2">Talk key permission</Typography>
        {permission === "granted" ? <Tag tone="ok">Allowed</Tag> : permission === "denied" ? <Tag tone="warn">Not allowed</Tag> : <Tag>Not running</Tag>}
        {permission !== "granted" && <Button variant="tonal" onClick={() => window.open(INPUT_MONITORING)}>Open Input Monitoring settings</Button>}
      </Box>
      {permission !== "granted" && <Lead>macOS asks once to let Buddy notice the talk key (Input Monitoring). Buddy only watches modifier keys, never what you type.</Lead>}
      {error && <Alert severity="error" variant="outlined">{error}</Alert>}
    </>
  );
}

function BrokerTab() {
  const health = useBuddy((s) => s.health);
  const signedIn = useBuddy((s) => s.account?.status === "signed_in");
  // Only the broker's keys are entered here. AI service keys (Anthropic, OpenAI) are Buddy's own and are set on the
  // server (.env / environment), never by users.
  const [keys, setKeys] = useState({ kiteApiKey: "", kiteApiSecret: "" });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const saveKeys = async () => {
    const body = Object.fromEntries(Object.entries(keys).filter(([, v]) => v.trim() !== ""));
    try { await api("/api/keys", body); setKeys({ kiteApiKey: "", kiteApiSecret: "" }); setMsg({ ok: true, text: "Saved. Keys are stored encrypted on the server and never shown again." }); }
    catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  };
  const redirect = `${location.origin}/api/kite/callback`;
  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
      {DEMO ? (
        <Lead>Broker keys can't be added in the web demo. It always runs paper trading on simulated prices. Use the Buddy desktop app to connect Zerodha.</Lead>
      ) : (
        <>
          {signedIn && <BrokersPanel />}
          {!signedIn && <>
            <Lead>Optional. Without a Kite key Buddy runs on demo prices in paper mode.</Lead>
            <TextField label="Kite API key" value={keys.kiteApiKey} onChange={(e) => setKeys({ ...keys, kiteApiKey: e.target.value })} autoComplete="off" />
            <TextField label="Kite API secret" type="password" value={keys.kiteApiSecret} onChange={(e) => setKeys({ ...keys, kiteApiSecret: e.target.value })} autoComplete="off" />
            <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
              <Button variant="contained" onClick={() => void saveKeys()}>Save keys</Button>
              {health?.kite === "connected"
                ? <Button variant="outlined" onClick={() => void api("/api/kite/logout", {}).then(() => setMsg({ ok: true, text: "Logged out of Zerodha. Today's session was revoked." })).catch((e: Error) => setMsg({ ok: false, text: e.message }))}>Log out of Zerodha</Button>
                : <Button variant="outlined" onClick={openKiteLogin} disabled={health?.kite === "not configured"}>Log in to Zerodha</Button>}
              {health?.kiteAccount && <EntityText value={health.kiteAccount.userId} />}
            </Box>
            {msg && <Alert severity={msg.ok ? "success" : "error"} variant="outlined">{msg.text}</Alert>}
          </>}
          {!signedIn && <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
            <Typography variant="body2" color="text.secondary">Kite redirect URL</Typography>
            <EntityText value={redirect} copy />
          </Box>}
        </>
      )}
      <Box sx={{ mx: -1.5 }}><HealthPanel /></Box>
    </Box>
  );
}

type Check = { label: string; state: "ok" | "todo" | "optional" | "bad"; detail: string; fix?: { label: string; tab: SettingsTab } };

/** What live trading needs, in plain words, with a way to fix each missing piece. */
function liveChecklist(h: ReturnType<typeof useBuddy.getState>["health"], riskSet: boolean): Check[] {
  const ip = h?.ipGuard ?? "not configured";
  return [
    h?.kite === "connected"
      ? { label: "Zerodha connected", state: "ok", detail: "Your Kite session is active for today." }
      : { label: "Connect Zerodha", state: "todo", detail: h?.kite === "login required" ? "Your Kite keys are saved. Log in to Zerodha for today's session." : "Add your Kite API key and secret, then log in to Zerodha.", fix: { label: "Open Connections", tab: "broker" } },
    riskSet
      ? { label: "Risk limits set", state: "ok", detail: "Every order is checked against them." }
      : { label: "Set your risk limits", state: "todo", detail: "Every order is checked against them. You can use the demo limits.", fix: { label: "Open Risk limits", tab: "risk" } },
    ip === "match" ? { label: "Static IP matches", state: "ok", detail: "Your public IP is the static IP you registered." }
      : ip === "mismatch" ? { label: "Static IP doesn't match", state: "bad", detail: "Your public IP isn't the static IP you added. Fix it or remove it.", fix: { label: "Open Connections", tab: "broker" } }
      : ip === "unknown" ? { label: "Couldn't check your IP", state: "bad", detail: "Buddy couldn't read your public IP. Check your internet connection." }
      : { label: "Static IP (optional)", state: "optional", detail: "Add the static IP you registered with Zerodha to have Buddy check it before every live order.", fix: { label: "Add static IP", tab: "broker" } },
  ];
}

function ModeTab({ onTab }: { onTab: (t: SettingsTab) => void }) {
  const health = useBuddy((s) => s.health);
  const riskSet = useBuddy((s) => s.riskConfigured);
  const [goLive, setGoLive] = useState("");
  const [ask, setAsk] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const setMode = async (mode: "PAPER" | "LIVE") => {
    try { await api("/api/mode", { mode, confirm: goLive }); setMsg({ ok: true, text: mode === "LIVE" ? "Live trading is ON." : "Back to paper trading." }); }
    catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  };
  const live = health?.mode === "LIVE";
  const checks = liveChecklist(health, riskSet);
  const blocking = checks.filter((c) => c.state === "todo" || c.state === "bad");
  const ready = !!health?.liveAllowed && blocking.length === 0;
  const why = !health?.liveAllowed ? "Live trading isn't available in this version of Buddy."
    : blocking.length ? `To switch to live: ${blocking.map((c) => c.label.charAt(0).toLowerCase() + c.label.slice(1)).join(", ")}.`
    : goLive !== "GO LIVE" ? "Type GO LIVE above to unlock the button." : null;
  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
        <Typography>You are in</Typography><Tag tone={live ? "error" : "accent"}>{live ? "Live" : "Paper"}</Tag><Typography>trading mode.</Typography>
      </Box>
      <Lead>Paper trading only pretends to place orders. Live trading places real orders in your Zerodha account. It can only be switched on here, never by voice.</Lead>
      {!health?.liveAllowed ? (
        <Alert severity="info" variant="outlined">Live trading isn't available in this version of Buddy (for example the web demo). Use the Buddy desktop app to trade live.</Alert>
      ) : !live && (
        <Box component="ul" sx={{ m: 0, p: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 1 }}>
          {checks.map((c) => (
            <Box component="li" key={c.label} sx={{ display: "flex", alignItems: "center", gap: 1.5, p: 1.25, border: 1, borderColor: "divider", borderRadius: 2 }}>
              <Tag tone={c.state === "ok" ? "ok" : c.state === "bad" ? "error" : c.state === "todo" ? "warn" : "neutral"}>{c.state === "ok" ? "Done" : c.state === "optional" ? "Optional" : c.state === "bad" ? "Fix" : "Needed"}</Tag>
              <Box sx={{ flex: 1 }}>
                <Typography>{c.label}</Typography>
                <Typography variant="body2" color="text.secondary">{c.detail}</Typography>
              </Box>
              {c.fix && c.state !== "ok" && <Button size="small" variant="tonal" onClick={() => onTab(c.fix!.tab)}>{c.fix.label}</Button>}
            </Box>
          ))}
        </Box>
      )}
      {!live && health?.liveAllowed && <TextField label="Type GO LIVE" value={goLive} onChange={(e) => setGoLive(e.target.value)} placeholder="GO LIVE" autoComplete="off" disabled={!ready} />}
      <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap", alignItems: "center" }}>
        {!live && <Button variant="contained" color="error" disabled={!ready || goLive !== "GO LIVE"} onClick={() => setAsk(true)}>Switch to live</Button>}
        {live && <Button variant="contained" onClick={() => void setMode("PAPER")}>Back to paper</Button>}
      </Box>
      {!live && why && <Typography variant="body2" color="text.secondary">{why}</Typography>}
      {msg && <Alert severity={msg.ok ? "success" : "error"} variant="outlined">{msg.text}</Alert>}
      <ConfirmDialog
        open={ask} onClose={() => setAsk(false)} title="Switch to live trading?" tone="error" confirmLabel="Switch to live"
        body={`Orders will go to Zerodha with real money. Every order is still checked against your risk limits${health?.ipGuard === "match" ? ", and your static IP is checked before each one" : ""}.`}
        onConfirm={() => void setMode("LIVE")}
      />
    </Box>
  );
}

function DisplayTab({ onClose }: { onClose: () => void }) {
  const { background, set } = useBuddy();
  const reduced = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
      <FormControlLabel
        control={<Switch checked={background} onChange={(e) => { set({ background: e.target.checked }); save("buddy.grille", e.target.checked); }} />}
        label="Speaker grille background"
      />
      <Lead>
        The dots behind the panels glow green or red with today's P&amp;L and ripple when you or Buddy speak.
        {reduced ? " Your system asks for reduced motion, so the grille stays still and only changes colour." : ""}
      </Lead>
      <Box sx={{ borderTop: "1px solid", borderColor: "divider", pt: 2, display: "flex", alignItems: "center", gap: 2, flexWrap: "wrap" }}>
        <Box sx={{ flex: 1, minWidth: "12rem" }}>
          <Typography variant="subtitle2">Guided tour</Typography>
          <Lead>A two-minute walk through Buddy, including your first paper order.</Lead>
        </Box>
        <Button variant="tonal" onClick={() => { onClose(); set({ tourOpen: true, tourStep: 0 }); }}>Replay tour</Button>
      </Box>
    </Box>
  );
}

export function Settings({ open, tab, onTab, onClose }: { open: boolean; tab: SettingsTab; onTab: (t: SettingsTab) => void; onClose: () => void }) {
  const signedIn = useBuddy((s) => s.account?.status === "signed_in");
  const tabs: Array<[SettingsTab, string]> = signedIn ? [["account", "Account"], ...TABS] : TABS;
  return (
    <Dialog open={open} onClose={onClose} maxWidth={false} fullWidth scroll="paper" slotProps={{ paper: { sx: { width: "min(56rem, calc(100% - 2rem))" } } }}>
      <DialogTitle variant="h3" sx={{ display: "flex", alignItems: "center", pr: 1 }}>
        <Box sx={{ flex: 1 }}>Settings</Box>
        <IconButton aria-label="Close" onClick={onClose}><CloseIcon /></IconButton>
      </DialogTitle>
      <Box sx={{ px: 3, borderBottom: "1px solid", borderColor: "divider" }}>
        <Tabs value={tab} onChange={(_, v: SettingsTab) => onTab(v)} variant="scrollable" allowScrollButtonsMobile>
          {tabs.map(([v, label]) => <Tab key={v} value={v} label={label} />)}
        </Tabs>
      </Box>
      <DialogContent sx={{ minHeight: "min(24rem, 60vh)" }}>
        {tab === "account" && <AccountTab onClose={onClose} />}
        {tab === "voice" && <VoiceTab />}
        {tab === "risk" && <Box sx={{ mx: -1.5 }}><RiskForm /></Box>}
        {tab === "broker" && <BrokerTab />}
        {tab === "mode" && <ModeTab onTab={onTab} />}
        {tab === "display" && <DisplayTab onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}
