import { useEffect, useRef, useState } from "react";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Chip from "@mui/material/Chip";
import Fab from "@mui/material/Fab";
import IconButton from "@mui/material/IconButton";
import InputBase from "@mui/material/InputBase";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import MicIcon from "@mui/icons-material/Mic";
import MicOffIcon from "@mui/icons-material/MicOffOutlined";
import SendIcon from "@mui/icons-material/ArrowUpward";
import CloseIcon from "@mui/icons-material/Close";
import type { UiState } from "@buddy/shared";
import { bargeInActive, useBuddy } from "../../store";
import { micOff, micOn, stopSpeaking } from "../../audio";
import { send } from "../../socket";
import { inr, prettySymbol } from "../../format";
import { ConsoleCard } from "../../ui/ConsoleCard";
import { EntityText } from "../../ui/EntityText";
import { Eyebrow } from "../../ui/Eyebrow";
import { Tag, type TagTone } from "../../ui/Tag";
import useMediaQuery from "@mui/material/useMediaQuery";
import { layer, role } from "../../theme/theme";
import { TuningDial } from "../../ui/TuningDial";
import { MagicEye } from "../../ui/MagicEye";
import { fonts, shape } from "../../theme/tokens";

export const STATE_LABEL: Record<UiState, string> = {
  idle: "Mic off", listening: "Listening", processing: "Thinking", responding: "Speaking", clarification: "Waiting for you",
  executing: "Placing order", completed: "Done", error: "Needs attention",
};
export const STATE_TONE: Record<UiState, TagTone> = {
  idle: "neutral", listening: "accent", processing: "info", responding: "accent", clarification: "warn", executing: "warn", completed: "ok", error: "error",
};
const EXAMPLES = ["Nifty 24000 CE 2 lots le lo", "Buy Sensex 80000 put", "Sell my Nifty call", "Make that 1 lot instead", "Square off all", "Aaj ka P&L kitna hua?"];
const secs = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);

/** The conversation: transcript, trade ticket, state, working-memory chip and the mic/text composer. */
export function AssistantPanel() {
  const { chat, uiState, micOn: on, micError, card, speaking, draftText, pnl, risk } = useBuddy();
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const lastTrader = [...chat].reverse().find((c) => c.who === "trader")?.text;
  const lastBuddy = [...chat].reverse().find((c) => c.who === "buddy")?.text;
  const dialLabel = speaking ? "BUDDY" : !on ? "MIC OFF" : uiState === "processing" ? "TUNING" : uiState === "executing" ? "PLACING" : "LISTENING";
  const dialCaption = speaking ? lastBuddy : on ? lastTrader : "Turn the mic on, or type below";
  const bargeIn = bargeInActive();
  const [text, setText] = useState("");
  const feed = useRef<HTMLDivElement>(null);
  const mounted = useRef(false);
  // Jump to the latest message when the panel mounts (e.g. switching pages); scroll smoothly after that.
  useEffect(() => {
    const el = feed.current;
    const smooth = mounted.current;
    mounted.current = true;
    // Wait a frame so a just-arrived ticket has its full height before scrolling to it.
    const id = requestAnimationFrame(() => el?.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" }));
    return () => cancelAnimationFrame(id);
  }, [chat.length, card]);
  const state: UiState = speaking ? "responding" : uiState;
  const submit = (t: string) => { const v = t.trim(); if (v) { send({ type: "text", text: v }); setText(""); } };

  return (
    <Box sx={{ height: "100%", display: "flex", flexDirection: "column" }}>
      <Box ref={feed} sx={{ flex: 1, minHeight: 0, overflowY: "auto", px: 2, py: 1.5, display: "flex", flexDirection: "column", gap: 1 }}>
        {chat.length === 0 ? (
          <Box sx={{ m: "auto", width: "min(100%, 40rem)", textAlign: "center", py: 3 }}>
            <Typography variant="h3" component="h1" gutterBottom>What would you like to trade?</Typography>
            <Typography color="text.secondary" sx={{ mb: 2 }}>Speak or type in English or Hinglish. Unless you say otherwise Buddy uses intraday, market, nearest expiry and 1 lot, and an order inside your risk limits goes out straight away.</Typography>
            <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1, justifyContent: "center" }}>
              {EXAMPLES.map((e) => <Chip key={e} label={e} variant="outlined" onClick={() => submit(e)} sx={{ borderColor: role("outline"), fontSize: "0.875rem", fontWeight: 500 }} />)}
            </Box>
          </Box>
        ) : chat.map((c) => (
          <Box key={c.id} sx={{
            alignSelf: c.who === "trader" ? "flex-end" : "flex-start", maxWidth: "min(85%, 48rem)",
            px: 1.75, py: 1.25, borderRadius: shape.md, border: "1px solid",
            borderBottomRightRadius: c.who === "trader" ? shape.xs : shape.md,
            borderBottomLeftRadius: c.who === "trader" ? shape.md : shape.xs,
            borderColor: role(c.who === "trader" ? "outline" : "outlineVariant"),
            bgcolor: c.who === "trader" ? role("surfaceContainerHigh") : "rgba(6, 7, 8, 0.6)",
          }}>
            <Box sx={{ fontFamily: fonts.mono, fontSize: "0.6875rem", letterSpacing: "0.06em", mb: 0.25, color: c.who === "buddy" ? role("primary") : role("onSurfaceVariant") }}>
              {c.who === "buddy" ? "BUDDY" : `YOU · ${new Date(c.at).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false })}${c.source === "voice" ? " · VOICE" : ""}`}
            </Box>
            <Typography sx={{ fontSize: "0.9375rem" }}>{c.text}</Typography>
            {c.timing && (
              <Box component="span" title="Speech-to-text, then from hearing you to Buddy's answer" sx={{ display: "block", mt: 0.5, fontFamily: fonts.mono, fontSize: "0.6875rem", color: role("onSurfaceVariant") }}>
                {c.timing.sttMs !== undefined ? `heard in ${secs(c.timing.sttMs)}${c.timing.stt ? ` (${c.timing.stt})` : ""} · ` : ""}done in {secs(c.timing.totalMs - (c.timing.sttMs ?? 0))}
              </Box>
            )}
          </Box>
        ))}
        {card && (
          <ConsoleCard
            accent={card.side === "BUY" ? "success.main" : "error.main"}
            sx={{ alignSelf: "stretch", maxWidth: "min(100%, 40rem)" }}
            header={<><Tag tone={card.side === "BUY" ? "buy" : "sell"}>{card.side}</Tag><EntityText value={card.tradingsymbol} label={prettySymbol(card.tradingsymbol)} /></>}
            aside={<Tag tone="ok">within limits</Tag>}
          >
            <Box component="dl" sx={{ m: 0, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(7rem, 1fr))", gap: 1.5 }}>
              {([
                ["Quantity", `${card.quantity}${card.lots !== null ? ` · ${card.lots} lot${card.lots === 1 ? "" : "s"}` : ""}`],
                ["Price", card.orderType === "LIMIT" && card.price !== null ? inr(card.price) : card.orderType === "SL-M" ? "Stop loss" : "Market"],
                ["Product", card.product === "MIS" ? "Intraday" : card.product === "CNC" ? "Delivery" : "Carry forward"],
                ["Value", inr(card.value)],
              ] as const).map(([k, v]) => (
                <Box key={k}><Eyebrow component="dt">{k}</Eyebrow><Box component="dd" sx={{ m: 0, fontFamily: fonts.mono, fontSize: "0.875rem" }}>{v}</Box></Box>
              ))}
            </Box>
            {card.reason && <Typography variant="body2" color="text.secondary" sx={{ mt: 1.5 }}>{card.reason}</Typography>}
            <Typography variant="body2" sx={{ mt: 1.5, color: role("primary") }}>Placing now…</Typography>
          </ConsoleCard>
        )}
      </Box>

      <Box sx={{ flex: "none", px: 2, pb: 1.25, display: "flex", alignItems: "center", gap: 2 }}>
        <Box data-tour="dial" sx={{ flex: 1, minWidth: 0, display: "flex", alignItems: "center", gap: 2 }}>
        <TuningDial state={state} micOn={on} speaking={speaking} reducedMotion={reducedMotion} label={dialLabel} caption={dialCaption} />
        <MagicEye pnl={pnl.total} scale={risk?.dailyLossLimit ?? 25000} />
        </Box>
      </Box>

      <Box sx={{ flex: "none", borderTop: "1px solid", borderColor: "divider", px: 1.5, py: 1, display: "flex", flexDirection: "column", gap: 1 }}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap", minHeight: "1.5rem" }}>
          <Tag tone={STATE_TONE[state]} dot>{STATE_LABEL[state]}</Tag>
          {speaking && <Button size="small" variant="text" onClick={stopSpeaking}>Stop speaking</Button>}
          {speaking && on && bargeIn && <Typography variant="caption" color="text.secondary">or just start talking</Typography>}
          {draftText && (
            <Tooltip title="What Buddy remembers about the order you're building">
              <Box sx={{ ml: "auto", display: "inline-flex", alignItems: "center", gap: 0.5, minWidth: 0, maxWidth: "100%", minHeight: "2rem", pl: 1.5, pr: 0.5, border: "1px dashed", borderColor: "primary.main", borderRadius: shape.sm, fontFamily: fonts.mono, fontSize: "0.75rem" }}>
                <Box component="span" sx={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{draftText}</Box>
                <IconButton size="small" aria-label="Drop this order" onClick={() => send({ type: "cancel" })}><CloseIcon sx={{ fontSize: "16px" }} /></IconButton>
              </Box>
            </Tooltip>
          )}
        </Box>
        {micError && <Typography variant="body2" color="warning.main">{micError}</Typography>}
        <Box component="form" data-tour="composer" onSubmit={(e) => { e.preventDefault(); submit(text); }} sx={{ display: "flex", alignItems: "center", gap: 1 }}>
          <Tooltip title={on ? "Turn microphone off" : "Turn microphone on"}>
            <Fab
              data-tour="mic"
              data-voice-origin
              size="medium" onClick={() => (on ? micOff() : void micOn())} aria-pressed={on} aria-label={on ? "Turn microphone off" : "Turn microphone on"}
              sx={{
                flex: "none", width: "56px", height: "56px", borderRadius: "50%",
                bgcolor: on ? role("primary") : "transparent", color: on ? role("onPrimary") : role("primary"),
                border: "1px solid", borderColor: on ? role("primary") : role("outline"),
                boxShadow: on ? "0 0 0 4px rgba(255, 176, 0, 0.15), 0 0 22px rgba(255, 176, 0, 0.45)" : "none",
                transition: "box-shadow 600ms cubic-bezier(0.16, 1, 0.3, 1), background-color 300ms ease",
                "&:hover": { bgcolor: on ? layer(role("primary"), role("onPrimary"), 8) : "rgba(255, 176, 0, 0.08)" },
              }}
            >
              {on ? <MicIcon /> : <MicOffIcon />}
            </Fab>
          </Tooltip>
          <InputBase
            value={text} onChange={(e) => setText(e.target.value)} placeholder="Type a command…" inputProps={{ "aria-label": "Command" }}
            sx={{ flex: 1, minWidth: 0, height: "56px", px: 2.5, borderRadius: shape.full, bgcolor: role("background"), border: "1px solid", borderColor: role("outlineVariant"), outline: "2px solid transparent", "&.Mui-focused": { borderColor: role("primary"), outlineColor: "rgba(255, 176, 0, 0.18)" } }}
            endAdornment={
              <IconButton type="submit" aria-label="Send" disabled={!text.trim()} sx={{ mr: "-12px", width: "40px", height: "40px", bgcolor: role("primary"), color: role("onPrimary"), "&:hover": { bgcolor: layer(role("primary"), role("onPrimary"), 8) }, "&.Mui-disabled": { bgcolor: "transparent" } }}>
                <SendIcon fontSize="small" />
              </IconButton>
            }
          />
        </Box>
      </Box>
    </Box>
  );
}
