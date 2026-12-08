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
import { PAUSE, save, useBuddy, type PausePref } from "../store";
import { api } from "../format";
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
    </Box>
  );
}

function BrokerTab() {
  const health = useBuddy((s) => s.health);
  const signedIn = useBuddy((s) => s.account?.status === "signed_in");
  const [keys, setKeys] = useState({ kiteApiKey: "", kiteApiSecret: "", anthropicApiKey: "", openaiApiKey: "" });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const saveKeys = async () => {
    const body = Object.fromEntries(Object.entries(keys).filter(([, v]) => v.trim() !== ""));
    try { await api("/api/keys", body); setKeys({ kiteApiKey: "", kiteApiSecret: "", anthropicApiKey: "", openaiApiKey: "" }); setMsg({ ok: true, text: "Saved. Keys are stored encrypted on the server and never shown again." }); }
    catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  };
  const redirect = `${location.origin}/api/kite/callback`;
  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
      {DEMO ? (
        <Lead>Broker keys can't be added in the web demo. It always runs paper trading on simulated prices. Run the Docker version (<code>docker compose up --build</code>) to connect Zerodha Kite, Claude and local Whisper speech-to-text.</Lead>
      ) : (
        <>
          {signedIn && <BrokersPanel />}
          <Lead>{signedIn ? "Optional keys kept on this computer:" : "All optional. Without keys Buddy runs on demo prices in paper mode. You can also set these in "}{!signedIn && <code>.env</code>}{!signedIn && "."}</Lead>
          {!signedIn && <TextField label="Kite API key" value={keys.kiteApiKey} onChange={(e) => setKeys({ ...keys, kiteApiKey: e.target.value })} autoComplete="off" />}
          {!signedIn && <TextField label="Kite API secret" type="password" value={keys.kiteApiSecret} onChange={(e) => setKeys({ ...keys, kiteApiSecret: e.target.value })} autoComplete="off" />}
          <TextField label="Anthropic API key" type="password" value={keys.anthropicApiKey} onChange={(e) => setKeys({ ...keys, anthropicApiKey: e.target.value })} autoComplete="off" />
          <TextField label="OpenAI API key" type="password" value={keys.openaiApiKey} onChange={(e) => setKeys({ ...keys, openaiApiKey: e.target.value })} autoComplete="off" placeholder="fast cloud speech-to-text" />
          <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
            <Button variant="contained" onClick={() => void saveKeys()}>Save keys</Button>
            {!signedIn && <Button variant="outlined" href="/api/kite/login" disabled={health?.kite === "not configured"}>Log in to Zerodha</Button>}
          </Box>
          {msg && <Alert severity={msg.ok ? "success" : "error"} variant="outlined">{msg.text}</Alert>}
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

function ModeTab() {
  const health = useBuddy((s) => s.health);
  const [goLive, setGoLive] = useState("");
  const [ask, setAsk] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const setMode = async (mode: "PAPER" | "LIVE") => {
    try { await api("/api/mode", { mode, confirm: goLive }); setMsg({ ok: true, text: mode === "LIVE" ? "Live trading is ON." : "Back to paper trading." }); }
    catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  };
  const live = health?.mode === "LIVE";
  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
        <Typography>You are in</Typography><Tag tone={live ? "error" : "accent"}>{live ? "Live" : "Paper"}</Tag><Typography>trading mode.</Typography>
      </Box>
      <Lead>Live trading needs <code>ALLOW_LIVE=true</code>, a Zerodha login, a matching static IP and your risk limits. It can never be switched on by voice.</Lead>
      <TextField label="Type GO LIVE" value={goLive} onChange={(e) => setGoLive(e.target.value)} placeholder="GO LIVE" autoComplete="off" />
      <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
        <Button variant="contained" color="error" disabled={goLive !== "GO LIVE" || !health?.liveAllowed} onClick={() => setAsk(true)}>Switch to live</Button>
        <Button variant="tonal" onClick={() => void setMode("PAPER")}>Back to paper</Button>
      </Box>
      {!health?.liveAllowed && <Lead>Live trading is disabled on this server (ALLOW_LIVE is not true).</Lead>}
      {msg && <Alert severity={msg.ok ? "success" : "error"} variant="outlined">{msg.text}</Alert>}
      <ConfirmDialog
        open={ask} onClose={() => setAsk(false)} title="Switch to live trading?" tone="error" confirmLabel="Switch to live"
        body="Orders will go to Zerodha with real money. Every order is still checked against your risk limits, and the static IP is checked before each one."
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
        {tab === "mode" && <ModeTab />}
        {tab === "display" && <DisplayTab onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}
