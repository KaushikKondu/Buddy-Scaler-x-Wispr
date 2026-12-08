import { useState } from "react";
import AppBar from "@mui/material/AppBar";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import IconButton from "@mui/material/IconButton";
import Toolbar from "@mui/material/Toolbar";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import SettingsIcon from "@mui/icons-material/SettingsOutlined";
import HelpIcon from "@mui/icons-material/HelpOutline";
import PersonIcon from "@mui/icons-material/PersonOutline";
import StopIcon from "@mui/icons-material/StopCircleOutlined";
import { BUDDY_VERSION } from "@buddy/shared";
import { useBuddy } from "../store";
import { api } from "../format";
import { DEMO } from "../socket";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { EntityText } from "../ui/EntityText";
import { FreshnessMeter } from "../ui/FreshnessMeter";
import { Tag } from "../ui/Tag";

export function Header({ onSettings, onAccount }: { onSettings: () => void; onAccount?: () => void }) {
  const { health, connected, positions, orders, lastDataAt, killSwitch, set, account } = useBuddy();
  const [askStop, setAskStop] = useState(false);
  const live = health?.mode === "LIVE";
  const source = DEMO ? "Web demo prices" : health?.market === "kite" ? "Kite prices" : "Demo prices";
  const open = positions.filter((p) => p.quantity !== 0).length;
  const working = orders.filter((o) => ["OPEN", "PARTIAL", "TRIGGER_PENDING", "SUBMITTED"].includes(o.status)).length;

  return (
    <AppBar position="sticky" sx={{ zIndex: (t) => t.zIndex.appBar }}>
      <Toolbar sx={{ gap: 1.5, minHeight: { xs: "4rem", sm: "4rem" }, px: { xs: 2, sm: 2 } }}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, flex: "none" }}>
          <Box aria-hidden sx={{ width: "14px", height: "14px", borderRadius: "3px", bgcolor: "primary.main", boxShadow: "0 0 14px rgba(255, 176, 0, 0.45)" }} />
          <Typography variant="h4" component="span" sx={{ fontWeight: 500 }}>Buddy</Typography>
          <EntityText value={BUDDY_VERSION} label={`v${BUDDY_VERSION.split(" ")[0]}`} muted sx={{ fontSize: "0.6875rem", display: { xs: "none", sm: "inline" } }} />
        </Box>
        <Box component="span" data-tour="mode" sx={{ display: "inline-flex" }}><Tag tone={live ? "error" : "accent"}>{live ? "Live" : "Paper"}</Tag></Box>
        {killSwitch && <Tag tone="error" dot>Kill switch on</Tag>}
        <Box sx={{ display: { xs: "none", md: "flex" }, alignItems: "center", gap: 1.5, minWidth: 0 }}>
          <Tag tone={connected ? "ok" : "error"} dot>{connected ? "Connected" : "Reconnecting"}</Tag>
          <FreshnessMeter label={source} updatedAt={lastDataAt} staleAfterMs={6000} />
          <Typography variant="mono" color="text.secondary" sx={{ fontSize: "0.75rem", whiteSpace: "nowrap" }}>
            {open} open position{open === 1 ? "" : "s"} · {working} working order{working === 1 ? "" : "s"}
          </Typography>
        </Box>
        <Box sx={{ flex: 1 }} />
        {!killSwitch && (
          <Button color="inherit" startIcon={<StopIcon />} onClick={() => setAskStop(true)} sx={{ "&:hover": { color: "error.main" }, flex: "none" }}>
            <Box component="span" sx={{ display: { xs: "none", sm: "inline" } }}>Stop trading</Box>
          </Button>
        )}
        <Tooltip title="Take the tour"><IconButton aria-label="Take the tour" onClick={() => set({ tourOpen: true, tourStep: 0 })} sx={{ color: "text.secondary" }}><HelpIcon fontSize="small" /></IconButton></Tooltip>
        {account?.status === "signed_in" && account.syncing && (
          <Box component="span" sx={{ display: { xs: "none", sm: "inline-flex" } }}>
            <Tag tone="neutral" dot title="Buddy opened from this Mac's saved copy and is confirming your login with the account server. Paper trading works; live trading unlocks when it answers.">Syncing account</Tag>
          </Box>
        )}
        {account?.status === "signed_in" && (
          <Button color="inherit" startIcon={<PersonIcon fontSize="small" />} onClick={onAccount} sx={{ color: "text.secondary", flex: "none", textTransform: "none" }}>
            <Box component="span" sx={{ display: { xs: "none", sm: "inline" } }}>{account.user.username ?? account.user.email}</Box>
          </Button>
        )}
        <Tooltip title="Settings"><IconButton aria-label="Settings" onClick={onSettings} sx={{ color: "text.secondary" }}><SettingsIcon fontSize="small" /></IconButton></Tooltip>
      </Toolbar>
      <ConfirmDialog
        open={askStop} onClose={() => setAskStop(false)} title="Stop trading?"
        body="Buddy will refuse every new order until you resume it from the Risk page. Open orders and positions are not touched."
        confirmLabel="Stop trading" tone="error"
        onConfirm={() => void api("/api/killswitch", { on: true }).then(() => set({ killSwitch: true })).catch(() => undefined)}
      />
    </AppBar>
  );
}
