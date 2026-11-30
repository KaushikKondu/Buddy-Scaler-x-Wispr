import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import LinearProgress from "@mui/material/LinearProgress";
import Typography from "@mui/material/Typography";
import { useBuddy } from "../../store";
import { inr, signed } from "../../format";
import { Eyebrow } from "../../ui/Eyebrow";
import { Tag } from "../../ui/Tag";
import { pnlColor, useDashboard } from "../context";
import { role } from "../../theme/theme";
import { fonts, shape } from "../../theme/tokens";

/** Mono figure. `size` is any CSS length; hero figures use `cqi` so they grow with the panel's width. */
const Mono = ({ children, size = "0.875rem", color }: { children: React.ReactNode; size?: string; color?: string }) => (
  <Box component="span" sx={{ fontFamily: fonts.mono, fontSize: size, color, fontWeight: 500, display: "inline-block", lineHeight: 1.2 }}>{children}</Box>
);
const HERO = "clamp(1.5rem, 7cqi, 3.25rem)";
const SUB_HERO = "clamp(1.25rem, 5cqi, 2.5rem)";

/** Prompt shown wherever orders are blocked because no risk limits exist yet. */
export function SetLimitsPrompt() {
  const { useDemoLimits, goToPage } = useDashboard();
  return (
    <Box sx={{ p: 2, borderRadius: shape.md, bgcolor: role("warningContainer"), color: role("onWarningContainer"), display: "flex", flexDirection: "column", gap: 1.5 }}>
      <Typography variant="body2">Set your risk limits to start trading. Orders are blocked until you do.</Typography>
      <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
        {useDemoLimits && <Button variant="contained" data-tour="demo-limits" onClick={useDemoLimits}>Use demo limits</Button>}
        <Button variant="tonal" onClick={() => goToPage("risk")}>Set my own</Button>
      </Box>
    </Box>
  );
}

/** Today's P&L (total, realised, unrealised) and margin, from broker data only. */
export function PnlPanel() {
  const { pnl, riskConfigured } = useBuddy();
  return (
    <Box sx={{ p: 2, display: "flex", flexDirection: "column", gap: 2 }}>
      <Box>
        <Eyebrow>Today's P&amp;L</Eyebrow>
        <Box sx={{ textShadow: pnl.total > 0 ? "0 0 24px rgba(54, 208, 122, 0.3)" : pnl.total < 0 ? "0 0 24px rgba(255, 77, 77, 0.3)" : "none", transition: "text-shadow 900ms ease" }}>
          <Mono size={HERO} color={pnlColor(pnl.total)}>{signed(pnl.total)}</Mono>
        </Box>
      </Box>
      <Box sx={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(8rem, 1fr))", gap: 1.5 }}>
        {([["Realised", signed(pnl.realised), pnlColor(pnl.realised)], ["Unrealised", signed(pnl.unrealised), pnlColor(pnl.unrealised)],
          ["Available margin", inr(pnl.margins.available), undefined], ["Used margin", inr(pnl.margins.used), undefined]] as const).map(([k, v, c]) => (
          <Box key={k}><Eyebrow>{k}</Eyebrow><Mono color={c}>{v}</Mono></Box>
        ))}
      </Box>
      {!riskConfigured && <SetLimitsPrompt />}
    </Box>
  );
}

/** Daily loss used against the limit, with what is left. */
export function DailyLossPanel() {
  const { risk, riskConfigured, dailyLossUsed } = useBuddy();
  if (!riskConfigured || !risk) return <Box sx={{ p: 2 }}><SetLimitsPrompt /></Box>;
  const pct = Math.min(100, (dailyLossUsed / Math.max(1, risk.dailyLossLimit)) * 100);
  const left = Math.max(0, risk.dailyLossLimit - dailyLossUsed);
  const tone = pct >= 100 ? "error" : pct > 80 ? "warning" : "primary";
  return (
    <Box sx={{ p: 2, display: "flex", flexDirection: "column", gap: 1.25 }}>
      <Box sx={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 1, flexWrap: "wrap" }}>
        <Box><Eyebrow>Left today</Eyebrow><Mono size={SUB_HERO} color={pct >= 100 ? "error.main" : undefined}>{inr(left)}</Mono></Box>
        {pct >= 100 ? <Tag tone="error">limit reached</Tag> : pct > 80 ? <Tag tone="warn">near limit</Tag> : <Tag tone="ok">within limit</Tag>}
      </Box>
      <LinearProgress variant="determinate" value={pct} color={tone} />
      <Typography variant="body2" color="text.secondary"><Mono size="0.75rem">{inr(dailyLossUsed)}</Mono> used of <Mono size="0.75rem">{inr(risk.dailyLossLimit)}</Mono> · {Math.round(pct)}%</Typography>
    </Box>
  );
}
