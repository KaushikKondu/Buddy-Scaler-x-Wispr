import Box from "@mui/material/Box";
import { keyframes } from "@mui/material/styles";
import { role } from "../../theme/theme";
import { world } from "../../theme/world-tokens";

/** The steps from a new account to trading, in order: the stations on Buddy's dial. */
export const STATIONS = ["Your account", "Confirm email", "Connect Zerodha", "Trading"] as const;

const at = (i: number) => `${((i + 0.5) / STATIONS.length) * 100}%`;

const sweep = keyframes`
  0% { left: 6%; }
  100% { left: 94%; }
`;

/**
 * The radio's dial glass across the login screen. The amber needle rests on the step the trader is on and glides
 * to the next one; while Buddy waits for its account server (it sleeps when idle) the needle sweeps the band, as a
 * valve set does while it warms up and searches for a station. With reduced motion the needle stays put.
 */
export function TuningScale({ step, searching, reducedMotion }: { step: number; searching: boolean; reducedMotion: boolean }) {
  const sweepNow = searching && !reducedMotion;
  return (
    <Box sx={{ position: "relative", borderBlock: "1px solid", borderColor: "divider", bgcolor: role("surfaceContainerLow"), px: { xs: 2, sm: 4 } }}>
      <Box sx={{ position: "relative", height: "5.25rem", maxWidth: "72rem", mx: "auto" }}>
        {/* the printed scale, hanging from the top of the glass: fine ticks every 1/80th, longer every 1/16th */}
        <Box aria-hidden sx={{
          position: "absolute", insetInline: 0, top: 0, height: "0.625rem",
          backgroundImage: `repeating-linear-gradient(to right, color-mix(in srgb, ${world.onSurface} 22%, transparent) 0 1px, transparent 1px calc(100% / 80))`,
        }} />
        <Box aria-hidden sx={{
          position: "absolute", insetInline: 0, top: 0, height: "1rem",
          backgroundImage: `repeating-linear-gradient(to right, color-mix(in srgb, ${world.onSurface} 30%, transparent) 0 1px, transparent 1px calc(100% / 16))`,
        }} />
        {/* a long tick at each station, ivory once reached */}
        {STATIONS.map((_, i) => (
          <Box key={i} aria-hidden sx={{ position: "absolute", left: at(i), top: 0, width: "1px", ml: "-0.5px", height: "1.75rem", bgcolor: i <= step ? role("onSurface") : role("outline"), transition: "background-color 600ms ease" }} />
        ))}

        {/* the stations, as the list of steps (the needle is decoration; this is what assistive tech reads) */}
        <Box component="ol" aria-label="Steps" sx={{ m: 0, p: 0, listStyle: "none" }}>
          {STATIONS.map((name, i) => (
            <Box component="li" key={name} aria-current={i === step ? "step" : undefined} sx={{
              position: "absolute", left: at(i), top: "2.5rem", transform: "translateX(-50%)", whiteSpace: "nowrap",
              fontSize: { xs: "0.75rem", sm: "0.875rem" }, lineHeight: 1.4, fontWeight: i === step ? 600 : 400,
              color: i === step ? "text.primary" : i < step ? "text.secondary" : role("outline"),
              transition: "color 600ms ease",
              display: { xs: i === step ? "block" : "none", sm: "block" },
            }}>{name}</Box>
          ))}
        </Box>

        {/* the needle */}
        <Box aria-hidden sx={{
          position: "absolute", top: 0, height: "2.125rem", width: "2px", ml: "-1px", borderRadius: "0 0 1px 1px",
          bgcolor: "primary.main", boxShadow: "0 0 10px rgba(255, 176, 0, 0.75), 0 0 28px rgba(255, 176, 0, 0.3)",
          left: at(step),
          transition: "left 900ms cubic-bezier(0.16, 1, 0.3, 1)",
          animation: sweepNow ? `${sweep} 2.6s ease-in-out infinite alternate` : "none",
        }} />
      </Box>
    </Box>
  );
}
