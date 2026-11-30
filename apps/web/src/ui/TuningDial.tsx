import { useEffect, useRef } from "react";
import Box from "@mui/material/Box";
import type { UiState } from "@buddy/shared";
import { latestVoice, onBuddyWord, PITCH_MAX, PITCH_MIN, voiceHistory } from "../voice";
import { world } from "../theme/world-tokens";
import { fonts } from "../theme/tokens";

const HISTORY_S = 2;
const LABELS = [80, 100, 150, 200, 300, 400];
const logMin = Math.log(PITCH_MIN), logMax = Math.log(PITCH_MAX);
const AMBER = "255,176,0";
const IVORY = "233,225,204";

/**
 * The tuning dial: a smoked-glass band with a log-frequency scale. While the trader speaks, their live pitch
 * contour draws upward as a glowing amber trace (newest at the scale, older above, fading); the needle rides
 * the current pitch. While Buddy thinks the needle sweeps as if tuning; each word Buddy speaks leaves an ivory
 * tick. With the mic off the needle parks. Purely visual: it never affects what is heard or ordered.
 */
export function TuningDial({ state, micOn, speaking, reducedMotion, label, caption }: {
  state: UiState; micOn: boolean; speaking: boolean; reducedMotion: boolean;
  /** Short state word shown in amber, e.g. LISTENING. */ label: string;
  /** What was heard or said, quoted after the label. */ caption?: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const live = useRef({ state, micOn, speaking, reducedMotion });
  live.current = { state, micOn, speaking, reducedMotion };

  useEffect(() => {
    const el = canvas.current;
    const g = el?.getContext("2d");
    if (!el || !g) return;
    let raf = 0;
    let needle = 0; // 0..1 across the scale, eased
    const words: number[] = [];
    const off = onBuddyWord((t) => { words.push(t); if (words.length > 40) words.shift(); });
    const size = { w: 0, h: 0, dpr: 1 };
    const fit = () => {
      const r = el.getBoundingClientRect();
      size.dpr = Math.min(2, window.devicePixelRatio || 1);
      size.w = r.width; size.h = r.height;
      el.width = Math.round(r.width * size.dpr); el.height = Math.round(r.height * size.dpr);
    };
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    fit();

    const draw = () => {
      raf = requestAnimationFrame(draw);
      const { w, h, dpr } = size;
      if (!w || !h) return;
      const { state: st, micOn: on, speaking: talking, reducedMotion: still } = live.current;
      const now = performance.now() / 1000;
      const padX = 20, padR = 40, scaleY = h - 30, top = 14;
      const span = w - padX - padR;
      const xOf = (f: number) => padX + ((Math.log(f) - logMin) / (logMax - logMin)) * span;
      const yOf = (age: number) => scaleY - 6 - (age / HISTORY_S) * (scaleY - 6 - top);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);

      // Scale: minor ticks every 10 Hz, labelled majors, in ivory print.
      g.fillStyle = `rgba(${IVORY},0.35)`;
      for (let f = 70; f <= 400; f += f < 200 ? 10 : 25) g.fillRect(Math.round(xOf(f)), scaleY, 1, 5);
      g.fillStyle = `rgba(${IVORY},0.85)`;
      g.font = `500 10px ${fonts.mono}`;
      g.textAlign = "center";
      for (const f of LABELS) {
        const x = Math.round(xOf(f));
        g.fillRect(x, scaleY - 4, 1, 11);
        g.fillText(String(f), x, scaleY + 20);
      }
      g.textAlign = "right";
      g.fillStyle = `rgba(${IVORY},0.45)`;
      g.fillText("Hz", w - 4, scaleY + 20);
      g.fillStyle = world.outlineVariant;
      g.fillRect(padX, scaleY + 6, span, 1);

      // The trader's pitch contour: connected voiced frames, brighter and thicker when newer and louder.
      const hist = voiceHistory();
      g.lineCap = "round"; g.lineJoin = "round";
      g.shadowColor = `rgba(${AMBER},0.9)`;
      g.shadowBlur = 10;
      for (let i = 1; i < hist.length; i++) {
        const a = hist[i - 1]!, b = hist[i]!;
        if (a.pitch === null || b.pitch === null || b.t - a.t > 0.09) continue;
        const age = now - b.t;
        if (age > HISTORY_S) continue;
        const fade = 1 - age / HISTORY_S;
        g.strokeStyle = `rgba(${AMBER},${(0.15 + 0.85 * fade).toFixed(3)})`;
        g.lineWidth = 1.2 + 2.2 * b.energy * fade;
        g.beginPath();
        g.moveTo(xOf(a.pitch), yOf(now - a.t));
        g.lineTo(xOf(b.pitch), yOf(age));
        g.stroke();
      }
      g.shadowBlur = 0;

      // Buddy's words: ivory ticks rising from the scale centre band as Buddy speaks.
      g.fillStyle = `rgba(${IVORY},0.9)`;
      for (const t of words) {
        const age = now - t;
        if (age > HISTORY_S) continue;
        const x = xOf(150 + 60 * Math.sin(t * 7.3));
        g.globalAlpha = 1 - age / HISTORY_S;
        g.fillRect(x - 6, yOf(age), 12, 2);
      }
      g.globalAlpha = 1;

      // Needle: follows the voice, sweeps while thinking, parks when off.
      const v = latestVoice();
      let target: number;
      if (!on && !talking) target = 0;
      else if (st === "processing" || st === "executing") target = still ? 0.5 : 0.5 + 0.42 * Math.sin(now * 1.6);
      else if (talking) target = (xOf(150 + 60 * Math.sin(now * 3.1)) - padX) / span;
      else if (v.pitch !== null && now - v.t < 0.12) target = (xOf(v.pitch) - padX) / span;
      else target = needle;
      needle += (target - needle) * (still ? 1 : 0.18);
      const nx = padX + needle * span;
      const lit = on || talking;
      g.shadowColor = `rgba(${AMBER},1)`;
      g.shadowBlur = lit ? 12 : 0;
      g.fillStyle = lit ? `rgba(${AMBER},1)` : `rgba(${IVORY},0.25)`;
      g.fillRect(Math.round(nx) - 0.75, top + 18, 1.5, scaleY - top - 8);
      g.beginPath();
      g.arc(nx, scaleY - 6, lit ? 3.5 : 2.5, 0, Math.PI * 2);
      g.fill();
      g.shadowBlur = 0;
      // Live readout of the needle's frequency while a voice is on the dial.
      if (lit && (talking || (v.pitch !== null && now - v.t < 0.4))) {
        const hz = Math.exp(logMin + needle * (logMax - logMin));
        g.font = `500 10px ${fonts.mono}`;
        g.textAlign = "right";
        g.fillStyle = `rgba(${AMBER},0.95)`;
        g.fillText(`${Math.round(hz)} Hz`, w - 12, top + 4);
      }
    };
    raf = requestAnimationFrame(draw);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); off(); };
  }, []);

  return (
    <Box
      data-dial
      sx={{
        position: "relative", flex: 1, minWidth: 0, height: "7.5rem", borderRadius: "0.5rem", overflow: "hidden",
        border: "1px solid", borderColor: world.surfaceContainerHighest,
        background: `linear-gradient(180deg, rgba(${AMBER},0.035), transparent 40%), linear-gradient(180deg, #0a0b0d, #050607)`,
        boxShadow: `inset 0 1px 0 rgba(${IVORY},0.06), inset 0 -20px 40px rgba(0,0,0,0.6), inset 0 0 60px rgba(${AMBER},0.05)`,
        // Dial glass sheen.
        "&::after": { content: '""', position: "absolute", inset: 0, pointerEvents: "none", background: `linear-gradient(100deg, transparent 30%, rgba(${IVORY},0.045) 42%, transparent 52%)` },
      }}
    >
      <canvas ref={canvas} aria-hidden style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }} />
      <Box sx={{ position: "absolute", left: "0.875rem", right: "5rem", top: "0.5rem", display: "flex", alignItems: "baseline", gap: 1, minWidth: 0, pointerEvents: "none" }}>
        <Box component="span" sx={{ flex: "none", fontFamily: fonts.mono, fontSize: "0.6875rem", fontWeight: 500, letterSpacing: "0.1em", color: micOn || speaking ? world.primary : world.onSurfaceVariant, textShadow: micOn || speaking ? `0 0 8px rgba(${AMBER},0.5)` : "none" }}>{label}</Box>
        {caption && <Box component="span" sx={{ fontSize: "0.8125rem", color: world.onSurface, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>“{caption}”</Box>}
      </Box>
    </Box>
  );
}
