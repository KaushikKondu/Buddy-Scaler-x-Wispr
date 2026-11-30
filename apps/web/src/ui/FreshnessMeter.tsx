import { useEffect, useState } from "react";
import Box from "@mui/material/Box";
import { fonts } from "../theme/tokens";

const ago = (ms: number) => (ms < 1000 ? "now" : ms < 60_000 ? `${Math.floor(ms / 1000)}s ago` : ms < 3_600_000 ? `${Math.floor(ms / 60_000)}m ago` : "over 1h ago");

/** "Prices · 2s ago" with a thin bar that drains as the data ages; turns amber when stale. */
export function FreshnessMeter({ label, updatedAt, staleAfterMs = 5000 }: { label: string; updatedAt: number | null; staleAfterMs?: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const age = updatedAt === null ? Infinity : Math.max(0, now - updatedAt);
  const stale = age > staleAfterMs;
  const left = updatedAt === null ? 0 : Math.max(0, 1 - age / staleAfterMs);
  return (
    <Box
      title={updatedAt === null ? `${label}: no data yet` : `${label} updated ${new Date(updatedAt).toLocaleTimeString("en-IN")}`}
      sx={{ display: "inline-flex", flexDirection: "column", gap: "0.1875rem", fontFamily: fonts.mono, fontSize: "0.6875rem", color: stale ? "warning.main" : "text.secondary", whiteSpace: "nowrap" }}
    >
      <span>{label} · {updatedAt === null ? "waiting" : stale ? `stale · ${ago(age)}` : ago(age)}</span>
      <Box sx={{ height: "0.125rem", borderRadius: "999px", bgcolor: "divider", overflow: "hidden" }}>
        <Box sx={{ height: "100%", width: `${left * 100}%`, bgcolor: stale ? "warning.main" : "primary.main", transition: "width 1s linear" }} />
      </Box>
    </Box>
  );
}
