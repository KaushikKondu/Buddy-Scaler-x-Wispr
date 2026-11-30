import Box from "@mui/material/Box";
import Tooltip from "@mui/material/Tooltip";
import { world } from "../theme/world-tokens";
import { fonts } from "../theme/tokens";

// Let the wedge angle animate smoothly (a registered custom property interpolates; an unregistered one jumps).
try {
  (CSS as unknown as { registerProperty?: (p: object) => void }).registerProperty?.({ name: "--eye-gap", syntax: "<angle>", inherits: false, initialValue: "150deg" });
} catch { /* already registered or unsupported: the eye just snaps */ }

const compact = (n: number) => {
  const a = Math.abs(n);
  const s = a >= 1e7 ? `${(a / 1e7).toFixed(2)}Cr` : a >= 1e5 ? `${(a / 1e5).toFixed(2)}L` : a >= 1e3 ? `${(a / 1e3).toFixed(1)}K` : a.toFixed(0);
  return `${n > 0 ? "+" : n < 0 ? "−" : ""}₹${s}`;
};

/**
 * The magic eye: a valve radio's tuning indicator, here reading today's P&L. The dark wedge closes as the
 * P&L grows against the daily loss limit (a strong signal "locks" the eye); phosphor green when up, warm red
 * when down, dim when flat. Fixed pixel size: it is an instrument, not text.
 */
export function MagicEye({ pnl, scale }: { pnl: number; scale: number }) {
  const mag = Math.min(1, Math.abs(pnl) / Math.max(1, scale));
  const gap = 150 * (1 - Math.sqrt(mag)) + 8; // degrees of dark wedge
  const hue = pnl > 0 ? world.success : pnl < 0 ? world.error : "#1f6b43";
  const glow = pnl > 0 ? "54,208,122" : pnl < 0 ? "255,77,77" : "54,208,122";
  return (
    <Tooltip title={`Today's P&L ${compact(pnl)} · ${Math.round(mag * 100)}% of your daily loss limit`}>
      <Box sx={{ flex: "none", display: "flex", flexDirection: "column", alignItems: "center", gap: "6px" }} role="img" aria-label={`Today's P&L ${compact(pnl)}`}>
        <Box
          sx={{
            width: "64px", height: "64px", borderRadius: "50%", position: "relative", border: "1px solid", borderColor: world.outline,
            "--eye-gap": `${gap}deg`, transition: "--eye-gap 900ms cubic-bezier(0.16, 1, 0.3, 1), box-shadow 900ms ease",
            background: `radial-gradient(circle, #050607 0 9px, transparent 10px),
              conic-gradient(from calc(var(--eye-gap) / -2), #07120c 0 var(--eye-gap), ${hue} calc(var(--eye-gap) + 6deg), color-mix(in srgb, ${hue} 55%, #000) 180deg, ${hue} calc(360deg - 6deg), #07120c 360deg)`,
            boxShadow: `0 0 ${8 + 22 * mag}px rgba(${glow},${(0.12 + 0.3 * mag).toFixed(2)}), inset 0 0 12px rgba(0,0,0,0.7)`,
            opacity: pnl === 0 ? 0.55 : 1,
          } as object}
        />
        <Box component="span" sx={{ fontFamily: fonts.mono, fontSize: "10px", letterSpacing: "0.1em", color: pnl > 0 ? world.success : pnl < 0 ? world.error : world.onSurfaceVariant }}>
          {compact(pnl)}
        </Box>
      </Box>
    </Tooltip>
  );
}
