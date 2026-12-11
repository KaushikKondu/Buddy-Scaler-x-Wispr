import { useEffect, useReducer, useRef, useState } from "react";
import Box from "@mui/material/Box";
import type { ServerMessage } from "@buddy/shared";
import { role, alphaRole } from "../theme/theme";
import { fonts, shape } from "../theme/tokens";
import { Tag } from "../ui/Tag";
import { encodeWav, toBase64 } from "../wav";
import { startRecording, type Recording } from "./recorder";
import { initialPill, pillReducer, type PillEvent } from "./state";

/** Clips shorter than this are taps, not speech (the engine cancels such holds too). */
const MIN_SAMPLES = 16000 * 0.25;

/**
 * The floating pill. Hold the talk key (or click the pill) to speak; Buddy's answer shows here for a few seconds.
 * The window around it is sized to it exactly (transparent window areas would block clicks to the app beneath).
 */
export function Pill() {
  const [state, dispatchAt] = useReducer((s: typeof initialPill, e: PillEvent) => pillReducer(s, e, Date.now()), initialPill);
  const [level, setLevel] = useState(0);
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
  const click = () => ws.current?.send(JSON.stringify({ type: "ptt", down: !talking }));
  const live = state.mode === "LIVE";

  return (
    <Box ref={box} onClick={click} title={talking ? "Click to send" : "Hold Left Option, or click, to talk to Buddy. Drag the amber square to move."}
      sx={{
        display: "inline-flex", flexDirection: "column", gap: 0.5, maxWidth: "26rem", p: "0.4rem 0.75rem",
        borderRadius: state.phase === "reply" || state.phase === "error" ? shape.lg : shape.full,
        bgcolor: role("surfaceContainerHigh"), color: role("onSurface"), cursor: "pointer", userSelect: "none",
        border: `1px solid ${talking ? role("primary") : alphaRole("outlineVariant", 60)}`,
        boxShadow: talking ? `0 0 18px ${alphaRole("primary", 35)}` : "none", transition: "border-color 150ms, box-shadow 150ms",
      }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 0.75 }}>
        {/* The grip: drag here to move the pill (a drag area takes no clicks, so it is kept apart from click-to-talk). */}
        <Box title="Drag to move" onClick={(e) => e.stopPropagation()}
          sx={{ WebkitAppRegion: "drag", cursor: "grab", p: "0.3rem", m: "-0.3rem", flexShrink: 0, display: "flex" }}>
          <Box sx={{ width: "0.7rem", height: "0.7rem", borderRadius: shape.xs, bgcolor: role("primary") }} />
        </Box>
        {talking ? <Bars level={level} />
          : state.phase === "processing" ? <Box component="span" sx={{ font: `500 0.8rem ${fonts.mono}`, color: role("onSurfaceVariant") }}>Working…</Box>
          : null}
        <Tag tone={live ? "error" : "neutral"}>{state.mode}</Tag>
      </Box>
      {state.phase === "reply" && (
        <Box sx={{ display: "flex", flexDirection: "column", gap: 0.25, pb: 0.25 }}>
          {state.heard && <Box sx={{ font: `400 0.75rem ${fonts.mono}`, color: role("onSurfaceVariant") }}>“{state.heard}”</Box>}
          {state.replies.slice(-2).map((r, i) => <Box key={i} sx={{ fontSize: "0.85rem", lineHeight: 1.35 }}>{r}</Box>)}
        </Box>
      )}
      {state.phase === "error" && <Box sx={{ fontSize: "0.8rem", color: role("error"), pb: 0.25 }}>{state.error}</Box>}
    </Box>
  );
}

/** Five amber bars following the mic level. */
function Bars({ level }: { level: number }) {
  const shape5 = [0.5, 0.8, 1, 0.8, 0.5];
  return (
    <Box sx={{ display: "flex", alignItems: "center", gap: "3px", height: "1rem" }}>
      {shape5.map((k, i) => (
        <Box key={i} sx={{ width: "3px", borderRadius: "2px", bgcolor: role("primary"), height: `${Math.max(15, Math.round(level * k * 100))}%`, transition: "height 80ms linear" }} />
      ))}
    </Box>
  );
}
