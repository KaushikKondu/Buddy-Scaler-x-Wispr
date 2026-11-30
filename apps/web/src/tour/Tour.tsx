import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import IconButton from "@mui/material/IconButton";
import Paper from "@mui/material/Paper";
import Typography from "@mui/material/Typography";
import useMediaQuery from "@mui/material/useMediaQuery";
import CloseIcon from "@mui/icons-material/Close";
import { save, useBuddy } from "../store";
import { useDashboard } from "../dashboard/context";
import { role } from "../theme/theme";
import { fonts, shape } from "../theme/tokens";
import { TOUR, type Baseline } from "./steps";

export const TOUR_KEY = "buddy.tour.v1";
const PAD = 6; // px of breathing room around the highlighted element
const GAP = 12; // px between the highlight and the card

export function tourSeen(): boolean {
  try { return localStorage.getItem(TOUR_KEY) !== null; } catch { return true; } // storage blocked: never nag
}

type Rect = { x: number; y: number; w: number; h: number };
const find = (id?: string) => (id ? document.querySelector<HTMLElement>(`[data-tour="${id}"]`) : null);

/**
 * The onboarding tour. Dims everything but one real element, explains it in a card beside it, and moves on with
 * Next, or, on the two waiting steps, when the trader actually does the thing (sets limits, places a paper order).
 * It never sends commands or orders itself, and it never blocks the page: the trader can use the app throughout.
 */
export function Tour() {
  const open = useBuddy((s) => s.tourOpen);
  const index = useBuddy((s) => s.tourStep);
  const live = useBuddy((s) => s.health?.mode === "LIVE");
  const set = useBuddy((s) => s.set);
  const { goToPage } = useDashboard();
  const phone = useMediaQuery("(max-width: 600px)");
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const [rect, setRect] = useState<Rect | null>(null);
  const [cardH, setCardH] = useState(0);
  const [done, setDone] = useState(false); // waiting step satisfied
  const baseline = useRef<Baseline>({ orders: 0 });
  const card = useRef<HTMLDivElement>(null);
  const dir = useRef(1);

  const step = TOUR[Math.min(index, TOUR.length - 1)]!;
  const waiting = !!step.waitFor && !(live && step.liveBody);

  const close = useCallback(() => { save(TOUR_KEY, "done"); set({ tourOpen: false, tourStep: 0 }); }, [set]);
  const go = useCallback((to: number) => {
    dir.current = to >= index ? 1 : -1;
    if (to >= TOUR.length) return close();
    set({ tourStep: Math.max(0, to) });
  }, [index, close, set]);

  // Entering a step: skip it if already satisfied, switch to its page, capture the baseline, focus the card.
  useEffect(() => {
    if (!open) return;
    const s = useBuddy.getState();
    if (step.skipIf?.(s)) { go(index + dir.current); return; }
    if (step.page) goToPage(step.page);
    baseline.current = { orders: s.orders.length };
    setDone(false);
    const t = setTimeout(() => {
      // On phones the card is a bottom sheet, so centre the target to keep it clear of the sheet.
      find(step.target)?.scrollIntoView({ block: phone ? "center" : "nearest", inline: "nearest", behavior: reduced ? "auto" : "smooth" });
      // The order step hands focus to the text box so the trader can just type; every other step focuses the card.
      if (step.id === "first-order" && !live) find("composer")?.querySelector("input")?.focus();
      else card.current?.focus();
    }, 120);
    return () => clearTimeout(t);
  }, [open, index]); // eslint-disable-line react-hooks/exhaustive-deps

  // Waiting steps move on by themselves once the real event happens.
  useEffect(() => {
    if (!open || !waiting) return;
    const check = (s: ReturnType<typeof useBuddy.getState>) => {
      if (step.waitFor!(s, baseline.current)) { setDone(true); return true; }
      return false;
    };
    if (check(useBuddy.getState())) return;
    return useBuddy.subscribe((s) => { check(s); });
  }, [open, index, waiting]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => go(index + 1), 1100);
    return () => clearTimeout(t);
  }, [done]); // eslint-disable-line react-hooks/exhaustive-deps

  // Track the target every frame while open: panels can be dragged, resized or scrolled under the tour.
  useLayoutEffect(() => {
    if (!open) return;
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const el = find(step.target);
      const r = el?.getBoundingClientRect();
      const next = r && r.width > 0 ? { x: r.left - PAD, y: r.top - PAD, w: r.width + PAD * 2, h: r.height + PAD * 2 } : null;
      setRect((prev) => (prev && next && prev.x === next.x && prev.y === next.y && prev.w === next.w && prev.h === next.h) || (!prev && !next) ? prev : next);
      const ch = card.current?.offsetHeight ?? 0;
      setCardH((prev) => (prev === ch ? prev : ch));
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [open, index, step.target]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
      const inCard = card.current?.contains(document.activeElement);
      if (inCard && e.key === "ArrowRight" && !waiting) go(index + 1);
      if (inCard && e.key === "ArrowLeft" && index > 0) go(index - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, index, waiting, close, go]);

  if (!open) return null;

  // Card placement: below the target if it fits, else above, else beside; centred when there is no target.
  const vw = window.innerWidth, vh = window.innerHeight;
  const cardW = Math.min(368, vw - 32);
  let pos: { left: number; top: number } | null = null;
  if (!phone) {
    if (!rect) pos = { left: (vw - cardW) / 2, top: Math.max(16, (vh - cardH) / 2) };
    else {
      const left = Math.min(Math.max(16, rect.x + rect.w / 2 - cardW / 2), vw - cardW - 16);
      if (rect.y + rect.h + GAP + cardH < vh - 16) pos = { left, top: rect.y + rect.h + GAP };
      else if (rect.y - GAP - cardH > 16) pos = { left, top: rect.y - GAP - cardH };
      else {
        const top = Math.min(Math.max(16, rect.y + rect.h / 2 - cardH / 2), vh - cardH - 16);
        pos = rect.x - GAP - cardW > 16 ? { left: rect.x - GAP - cardW, top } : { left: Math.min(rect.x + rect.w + GAP, vw - cardW - 16), top };
      }
    }
  }
  const ease = reduced ? "none" : "all 260ms cubic-bezier(0.16, 1, 0.3, 1)";
  const body = live && step.liveBody ? step.liveBody : step.body;
  const last = index === TOUR.length - 1;

  return (
    <>
      {/* Dim everything except the target. pointer-events: none keeps the whole app usable during the tour. */}
      <Box
        aria-hidden
        sx={{
          position: "fixed", zIndex: 1400, pointerEvents: "none", transition: ease,
          ...(rect
            ? { left: rect.x, top: rect.y, width: rect.w, height: rect.h, borderRadius: shape.md, border: "1px solid", borderColor: role("primary"), boxShadow: "0 0 0 9999px rgba(3, 4, 5, 0.66), 0 0 24px rgba(255, 176, 0, 0.25)" }
            : { inset: 0, background: "rgba(3, 4, 5, 0.66)" }),
        }}
      />
      <Paper
        ref={card}
        role="dialog"
        aria-modal="false"
        aria-labelledby="tour-title"
        aria-describedby="tour-body"
        tabIndex={-1}
        sx={{
          position: "fixed", zIndex: 1401, outline: "none", transition: ease,
          bgcolor: role("surfaceContainerHigh"), borderColor: role("outline"), borderRadius: shape.lg,
          boxShadow: "0 8px 32px rgba(0, 0, 0, 0.55)", p: 2.25, display: "flex", flexDirection: "column", gap: 1.25,
          ...(phone ? { left: 12, right: 12, bottom: 12 } : { width: cardW, left: pos!.left, top: pos!.top }),
        }}
      >
        <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
          <Box component="span" sx={{ fontFamily: fonts.mono, fontSize: "0.6875rem", letterSpacing: "0.08em", color: role("primary") }}>
            {index + 1} / {TOUR.length}
          </Box>
          <Box sx={{ flex: 1 }} />
          <IconButton size="small" aria-label="Skip tour" onClick={close} sx={{ color: role("onSurfaceVariant") }}><CloseIcon fontSize="small" /></IconButton>
        </Box>
        <Typography id="tour-title" variant="h5" component="h2">{step.title}</Typography>
        <Typography id="tour-body" variant="body2" sx={{ color: role("onSurfaceVariant") }}>{body}</Typography>
        {waiting && (
          <Box role="status" sx={{ display: "flex", alignItems: "flex-start", gap: 1, p: 1.25, borderRadius: shape.sm, bgcolor: done ? role("successContainer") : role("primaryContainer"), color: done ? role("onSuccessContainer") : role("onPrimaryContainer") }}>
            <Box component="i" sx={{
              flex: "none", mt: "5px", width: "8px", height: "8px", borderRadius: "50%", bgcolor: "currentColor",
              animation: done || reduced ? "none" : "tourPulse 1.4s ease-in-out infinite",
              "@keyframes tourPulse": { "0%, 100%": { opacity: 1 }, "50%": { opacity: 0.3 } },
            }} />
            <Typography variant="body2">{done ? "Done. Moving on…" : step.waitHint}</Typography>
          </Box>
        )}
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, mt: 0.5 }}>
          {index > 0 && <Button variant="text" onClick={() => go(index - 1)}>Back</Button>}
          <Box sx={{ flex: 1 }} />
          {waiting && !done && <Button variant="text" onClick={() => go(index + 1)}>Skip this step</Button>}
          {!waiting && <Button variant="contained" onClick={() => go(index + 1)}>{last ? "Start trading" : index === 0 ? "Show me" : "Next"}</Button>}
        </Box>
      </Paper>
    </>
  );
}
