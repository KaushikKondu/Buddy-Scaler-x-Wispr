import { useEffect, useReducer, useRef, useState } from "react";
import Box from "@mui/material/Box";
import CloseRounded from "@mui/icons-material/CloseRounded";
import CheckRounded from "@mui/icons-material/CheckRounded";
import type { ServerMessage } from "@buddy/shared";
import { role, alphaRole } from "../theme/theme";
import { fonts, shape } from "../theme/tokens";
import { encodeWav, toBase64 } from "../wav";
import { startRecording, type Recording } from "./recorder";
import { initialPill, pillReducer, pillSide, type PillEvent } from "./state";

/** Upright on the left and right of the screen, flat at the top and bottom (set by the desktop app in the URL). */
const { vertical } = pillSide(location.search);

/** Clips shorter than this are taps, not speech (the engine cancels such holds too). */
const MIN_SAMPLES = 16000 * 0.25;

/**
 * The floating pill. Hold the talk key (or click the pill) to speak; Buddy's answer shows here for a few seconds.
 * The window around it is sized to it exactly (transparent window areas would block clicks to the app beneath).
 */
export function Pill() {
  const [state, dispatchAt] = useReducer((s: typeof initialPill, e: PillEvent) => pillReducer(s, e, Date.now()), initialPill);
  const [level, setLevel] = useState(0);
  /** The live mic is on (double-tap): the main window listens and runs each command; the pill shows it and can stop it. */
  const [liveMic, setLiveMic] = useState(false);
  const ws = useRef<WebSocket | null>(null);
  const rec = useRef<Promise<Recording> | null>(null);
  const box = useRef<HTMLDivElement | null>(null);

  // The connection: ptt drives recording; transcript, reply and health drive what the pill shows.
  useEffect(() => {
    let retry = 0;
    let closed = false;
    const connect = () => {
      const sock = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
      ws.current = sock;
      sock.onopen = () => { retry = 0; };
      sock.onclose = () => { if (!closed) setTimeout(connect, Math.min(5000, 500 * 2 ** retry++)); };
      sock.onmessage = (ev) => {
        const m = JSON.parse(ev.data as string) as ServerMessage;
        if (m.type === "ptt") onPtt(m.down, !!m.cancelled);
        else if (m.type === "liveMic") setLiveMic(m.on);
        else if (m.type === "transcript" && m.source === "voice") dispatchAt({ type: "transcript", text: m.text });
        else if (m.type === "reply") dispatchAt({ type: "reply", text: m.text });
        else if (m.type === "health") dispatchAt({ type: "health", mode: m.health.mode });
      };
    };
    connect();
    const tick = setInterval(() => dispatchAt({ type: "tick" }), 500);
    return () => { closed = true; clearInterval(tick); ws.current?.close(); };
  }, []);

  function onPtt(down: boolean, cancelled: boolean) {
    if (down) {
      dispatchAt({ type: "ptt-down" });
      const r = startRecording();
      rec.current = r;
      r.catch((e: Error) => dispatchAt({ type: "mic-error", message: `Microphone unavailable: ${e.message}` }));
      return;
    }
    const r = rec.current;
    rec.current = null;
    dispatchAt(cancelled ? { type: "ptt-cancel" } : { type: "ptt-up" });
    void r?.then((recording) => {
      const samples = recording.stop();
      if (cancelled) return;
      if (samples.length < MIN_SAMPLES) { dispatchAt({ type: "ptt-cancel" }); return; } // too short to be speech
      ws.current?.send(JSON.stringify({ type: "audio", wavBase64: toBase64(encodeWav(samples)), source: "pill" }));
    }).catch(() => undefined);
  }

  // Live level bars while listening.
  useEffect(() => {
    if (state.phase !== "listening") { setLevel(0); return; }
    const t = setInterval(() => { void rec.current?.then((r) => setLevel(r.level())).catch(() => undefined); }, 80);
    return () => clearInterval(t);
  }, [state.phase]);

  // Keep the window the size of the pill.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const report = () => ws.current?.readyState === WebSocket.OPEN && ws.current.send(JSON.stringify({ type: "pillSize", width: el.offsetWidth, height: el.offsetHeight }));
    const ro = new ResizeObserver(report);
    ro.observe(el);
    const t = setInterval(report, 2000); // also once the socket (re)connects
    return () => { ro.disconnect(); clearInterval(t); };
  }, []);

  const talking = state.phase === "listening";
  const send = (m: object) => { if (ws.current?.readyState === WebSocket.OPEN) ws.current.send(JSON.stringify(m)); };
  const click = () => send({ type: "ptt", down: !talking });
  // While listening: ✕ throws the recording away (nothing reaches Buddy), ✓ sends it now, like letting go of the key.
  const cancel = () => send({ type: "ptt", down: false, cancel: true });
  const stopLiveMic = () => send({ type: "liveMic", on: false });
  const on = talking || liveMic;
  const finish = () => send({ type: "ptt", down: false });
  // No transcript or replies on the pill (only "Working…"): what was heard and Buddy's answers are shown in the
  // main window only. In LIVE mode the
  // outline and the grip are red, so a real order is never placed from the pill unknowingly.
  const live = state.mode === "LIVE";
  const accent = live ? role("error") : role("primary");

  return (
    <Box ref={box} onClick={click} title={talking ? "Click to send" : "Hold Left Option to talk, or double-tap it for the live mic. Move the pill in Settings → Voice."}
      sx={{
        display: "inline-flex", flexDirection: vertical ? "column" : "row", alignItems: "center", gap: 0.75,
        p: vertical ? "0.7rem 0.35rem" : "0.35rem 0.7rem",
        borderRadius: shape.full, bgcolor: role("surfaceContainerHigh"), cursor: "pointer", userSelect: "none",
        border: `1px solid ${on || live ? accent : alphaRole("outlineVariant", 60)}`,
        boxShadow: on ? `0 0 18px color-mix(in srgb, ${accent} 35%, transparent)` : "none",
        transition: "border-color 150ms, box-shadow 150ms",
      }}>
      {/* Buddy's amber square (red in LIVE). The pill is pinned to the side chosen in Settings → Voice. */}
      <Box sx={{ width: "0.6rem", height: "0.6rem", borderRadius: shape.xs, bgcolor: accent, flexShrink: 0 }} />
      {talking && <PillButton label="Cancel: nothing is sent" tone="cancel" onPress={cancel}><CloseRounded sx={{ fontSize: "0.9rem" }} /></PillButton>}
      {!talking && liveMic && <PillButton label="Stop listening (live mic off)" tone="cancel" onPress={stopLiveMic}><CloseRounded sx={{ fontSize: "0.9rem" }} /></PillButton>}
      <Wave phase={!talking && liveMic && state.phase !== "processing" ? "live" : state.phase} level={level} vertical={vertical} />
      {talking && <PillButton label="Finish and send" tone="send" onPress={finish}><CheckRounded sx={{ fontSize: "0.9rem" }} /></PillButton>}
      {state.phase === "processing" && !vertical && <Box component="span" sx={{ font: `500 0.75rem ${fonts.mono}`, color: role("onSurfaceVariant"), pr: 0.25 }}>Working…</Box>}
    </Box>
  );
}

/** A small round button on the pill (✕ / ✓). It never starts or stops talking by itself through the pill's own click. */
function PillButton({ label, tone, onPress, children }: { label: string; tone: "cancel" | "send"; onPress: () => void; children: React.ReactNode }) {
  return (
    <Box component="button" type="button" title={label} aria-label={label}
      onClick={(e: React.MouseEvent) => { e.stopPropagation(); onPress(); }}
      sx={{
        width: "1.5rem", height: "1.5rem", flexShrink: 0, display: "grid", placeItems: "center", p: 0, cursor: "pointer",
        border: "none", borderRadius: shape.full, transition: "background-color 120ms",
        bgcolor: tone === "send" ? role("primary") : role("surfaceContainerHighest"),
        color: tone === "send" ? role("onPrimary") : role("onSurfaceVariant"),
        "&:hover": { bgcolor: tone === "send" ? alphaRole("primary", 85) : alphaRole("onSurface", 16) },
      }}>
      {children}
    </Box>
  );
}

/** Relative height of each bar: tallest in the middle, like a voice. */
const ENVELOPE = [0.35, 0.55, 0.75, 0.9, 1, 0.9, 0.75, 0.55, 0.35];

/**
 * The voice wave. Listening: the bars follow the mic. Working: they ripple. Idle: low and still. A microphone
 * problem: red for a moment.
 */
function Wave({ phase, level, vertical }: { phase: string; level: number; vertical: boolean }) {
  const listening = phase === "listening";
  const working = phase === "processing";
  const liveMic = phase === "live"; // a slow ripple: listening all the time, each command runs as it is said
  const color = phase === "error" ? role("error") : listening || working || liveMic ? role("primary") : alphaRole("onSurfaceVariant", 45);
  // Upright pill: the bars lie sideways and grow in width; flat pill: they stand and grow in height.
  const extent = (k: number) => listening ? `${Math.max(14, Math.round(Math.min(1, level * 1.4) * k * 100))}%` : working ? `${Math.round(k * 70)}%` : "14%";
  const axis = vertical ? "X" : "Y";
  return (
    <Box sx={{
      display: "flex", flexDirection: vertical ? "column" : "row", alignItems: "center", gap: "3px",
      ...(vertical ? { width: "1.1rem" } : { height: "1.1rem" }),
      [`@keyframes buddyRipple${axis}`]: { "0%, 100%": { transform: `scale${axis}(0.35)` }, "50%": { transform: `scale${axis}(1)` } },
    }}>
      {ENVELOPE.map((k, i) => (
        <Box key={i} sx={{
          borderRadius: "2px", bgcolor: color,
          ...(vertical ? { height: "3px", width: extent(k), transition: "width 80ms linear, background-color 150ms" }
            : { width: "3px", height: extent(k), transition: "height 80ms linear, background-color 150ms" }),
          animation: working ? `buddyRipple${axis} 900ms ease-in-out ${i * 80}ms infinite`
            : liveMic ? `buddyRipple${axis} 1800ms ease-in-out ${i * 140}ms infinite` : "none",
        }} />
      ))}
    </Box>
  );
}
