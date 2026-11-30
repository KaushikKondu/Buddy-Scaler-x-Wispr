// The speaker grille behind the panels: Buddy's cabinet. Dots sit on the dashboard grid's cell corners (the
// grille is the layout's armature) and their size snaps to a fixed five-step ramp, so brightness always means
// something: the trader's voice sends amber ripples out from the mic, Buddy's spoken words send ivory ripples
// from the dial, and the whole cabinet warms green or red with today's P&L.
import { useEffect, useRef } from "react";
import Box from "@mui/material/Box";
import { useBuddy } from "../../store";
import { latestVoice, onBuddyWord } from "../../voice";

const RADIUS = [0.9, 1.2, 1.6, 2.1, 2.7]; // px, fixed ramp
const ALPHA = [0.09, 0.2, 0.36, 0.56, 0.85];
const FAMILY = { idle: "233,225,204", voice: "255,176,0", buddy: "233,225,204", up: "54,208,122", down: "255,77,77" } as const;
type Family = keyof typeof FAMILY;
interface Ring { x: number; y: number; t0: number; strength: number; family: "voice" | "buddy" }
const SPEED = 520, BAND = 70, LIFE = 1.6;

const center = (sel: string) => {
  const el = document.querySelector(sel);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
};

/** P&L ambience: 0..1 strength and sign, scaled against the daily loss limit (or ₹25,000 when unset). */
function pnlTone(total: number, limit: number | undefined) {
  const mag = Math.min(1, Math.abs(total) / Math.max(1, limit ?? 25000));
  return { sign: Math.sign(total) as -1 | 0 | 1, level: total === 0 ? 0 : 0.5 + 0.5 * Math.sqrt(mag) };
}

export function Grille({ animate }: { animate: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const total = useBuddy((s) => s.pnl.total);
  const limit = useBuddy((s) => s.risk?.dailyLossLimit);
  const tone = pnlTone(total, limit);
  const toneRef = useRef(tone);
  toneRef.current = tone;

  useEffect(() => {
    const el = canvas.current;
    const g = el?.getContext("2d");
    if (!el || !g) return;
    const rings: Ring[] = [];
    let raf = 0, lastEmit = 0, dirty = true;
    const off = onBuddyWord((t) => {
      if (!animate) return;
      const c = center("[data-dial]");
      if (c) rings.push({ ...c, t0: t, strength: 0.75, family: "buddy" });
      dirty = true;
    });
    const unsub = useBuddy.subscribe((s, p) => { if (s.grid !== p.grid || s.pnl.total !== p.pnl.total) dirty = true; });
    const resize = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      el.width = Math.round(window.innerWidth * dpr); el.height = Math.round(window.innerHeight * dpr);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      dirty = true;
    };
    window.addEventListener("resize", resize);
    resize();

    const frame = () => {
      raf = requestAnimationFrame(frame);
      const now = performance.now() / 1000;
      // Voice energy emits rings from the mic while the trader speaks.
      if (animate) {
        const v = latestVoice();
        if (v.energy > 0.14 && now - v.t < 0.1 && now - lastEmit > 0.11) {
          const c = center("[data-voice-origin]");
          if (c) { rings.push({ ...c, t0: now, strength: Math.min(1, v.energy * 1.3), family: "voice" }); lastEmit = now; }
        }
      }
      for (let i = rings.length - 1; i >= 0; i--) if (now - rings[i]!.t0 > LIFE) rings.splice(i, 1);
      if (!dirty && rings.length === 0) return;
      dirty = rings.length > 0;

      const w = window.innerWidth, h = window.innerHeight;
      g.clearRect(0, 0, w, h);
      const grid = useBuddy.getState().grid;
      const px = grid?.pitchX ?? 88, py = grid?.pitchY ?? 44;
      const sx = px / Math.max(1, Math.round(px / 22)), sy = py / Math.max(1, Math.round(py / 22));
      const ox = ((grid?.left ?? 0) % sx + sx) % sx, oy = ((grid?.top ?? 0) % sy + sy) % sy;
      const t = toneRef.current;
      const tint: Family = t.sign > 0 ? "up" : t.sign < 0 ? "down" : "idle";
      // Bucket dots by (family, level) so each frame is at most 15 fills.
      const buckets = new Map<string, Path2D>();
      const add = (fam: Family, lvl: number, x: number, y: number) => {
        const key = `${fam}${lvl}`;
        let p = buckets.get(key);
        if (!p) { p = new Path2D(); buckets.set(key, p); }
        const r = RADIUS[lvl]!;
        p.moveTo(x + r, y);
        p.arc(x, y, r, 0, Math.PI * 2);
      };
      for (let y = oy; y < h + sy; y += sy) {
        // P&L warmth rises from the bottom of the cabinet, like a valve heating up.
        const warm = t.level * Math.max(0, (y / h) * 1.25 - 0.25);
        for (let x = ox; x < w + sx; x += sx) {
          let ring = 0, fam: Family = "idle";
          for (const rg of rings) {
            const age = now - rg.t0;
            const d = Math.abs(Math.hypot(x - rg.x, y - rg.y) - age * SPEED);
            if (d < BAND) {
              const v = rg.strength * (1 - age / LIFE) * (1 - d / BAND);
              if (v > ring) { ring = v; fam = rg.family; }
            }
          }
          const val = Math.max(ring, warm * 0.7);
          if (ring < warm * 0.7) fam = tint;
          const lvl = Math.min(4, Math.floor(val * 5));
          add(val > 0.05 ? fam : "idle", lvl, x, y);
        }
      }
      for (const [key, path] of buckets) {
        const fam = key.slice(0, -1) as Family, lvl = Number(key.slice(-1));
        g.fillStyle = `rgba(${FAMILY[fam]},${fam === "idle" ? ALPHA[0]! * 0.9 : ALPHA[lvl]!})`;
        g.fill(path);
      }
    };
    raf = requestAnimationFrame(frame);
    return () => { cancelAnimationFrame(raf); window.removeEventListener("resize", resize); off(); unsub(); };
  }, [animate]);

  // Cabinet glow: two fixed layers cross-fade with the P&L sign; strength follows its size.
  const glow = (rgb: string, on: boolean) => ({
    position: "fixed" as const, inset: 0, pointerEvents: "none" as const, zIndex: 0,
    background: `radial-gradient(130% 75% at 50% 118%, rgba(${rgb},0.32), transparent 72%), radial-gradient(70% 70% at 100% 35%, rgba(${rgb},0.12), transparent 70%), radial-gradient(60% 60% at 0% 20%, rgba(${rgb},0.06), transparent 70%)`,
    opacity: on ? tone.level : 0, transition: "opacity 1.2s cubic-bezier(0.16, 1, 0.3, 1)",
  });
  return (
    <>
      <Box aria-hidden sx={glow(FAMILY.up, tone.sign > 0)} />
      <Box aria-hidden sx={glow(FAMILY.down, tone.sign < 0)} />
      <canvas ref={canvas} aria-hidden style={{ position: "fixed", inset: 0, width: "100vw", height: "100vh", zIndex: 0, pointerEvents: "none" }} />
    </>
  );
}
