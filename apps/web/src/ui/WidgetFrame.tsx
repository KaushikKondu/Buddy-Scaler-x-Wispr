import { useRef, useState, type ReactNode } from "react";
import Box from "@mui/material/Box";
import IconButton from "@mui/material/IconButton";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import Paper from "@mui/material/Paper";
import MoreHorizIcon from "@mui/icons-material/MoreHoriz";
import { Eyebrow } from "./Eyebrow";
import { fonts } from "../theme/tokens";

/**
 * Frame for every dashboard panel (an M3 outlined card): an eyebrow title that doubles as the drag handle,
 * an explicit status count ("3 open"), optional header actions, and a panel menu (Auto fit · Fit window ·
 * View details). The body is a CSS size container named `panel`, so contents can adapt to the panel's own
 * width with `@container panel (...)` queries and `cqi` units, not just to the window.
 * `fill` panels (e.g. the conversation) stretch to the frame; others size to their content for Auto fit.
 */
export function WidgetFrame({ title, count, actions, fill, onAutoFit, onFitWindow, onViewDetails, children }: {
  title: string; count?: ReactNode; actions?: ReactNode; fill?: boolean;
  /** Called with the total height in px the panel needs to show all its content. */
  onAutoFit?: (totalPx: number) => void;
  onFitWindow?: () => void;
  onViewDetails?: () => void;
  children: ReactNode;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const head = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const close = () => setAnchor(null);
  const measure = () => (head.current?.offsetHeight ?? 0) + (inner.current?.offsetHeight ?? 0) + 2; // + top/bottom border
  const items: Array<[string, (() => void) | undefined]> = [
    ["Auto fit", onAutoFit && !fill ? () => onAutoFit(measure()) : undefined],
    ["Fit window", onFitWindow],
    ["View details", onViewDetails],
  ];
  const menu = items.filter(([, fn]) => fn);
  return (
    <Paper sx={{ height: "100%", display: "flex", flexDirection: "column", overflow: "hidden" }}>
      <Box ref={head} sx={{ display: "flex", alignItems: "center", gap: 1, pl: 2, pr: 0.5, minHeight: "2.75rem", flex: "none", borderBottom: "1px solid", borderColor: "divider" }}>
        <Box className="widget-drag" sx={{ flex: 1, minWidth: 0, display: "flex", alignItems: "center", gap: 1, cursor: "grab", alignSelf: "stretch", "&:active": { cursor: "grabbing" } }}>
          <Eyebrow color="text.primary" sx={{ whiteSpace: "nowrap" }}>{title}</Eyebrow>
          {count !== undefined && <Box component="span" sx={{ fontFamily: fonts.mono, fontSize: "0.6875rem", color: "text.secondary", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{count}</Box>}
        </Box>
        {actions}
        {menu.length > 0 && (
          <>
            <IconButton aria-label={`${title} panel menu`} onClick={(e) => setAnchor(e.currentTarget)} sx={{ color: "text.secondary" }}><MoreHorizIcon fontSize="small" /></IconButton>
            <Menu anchorEl={anchor} open={anchor !== null} onClose={close} anchorOrigin={{ vertical: "bottom", horizontal: "right" }} transformOrigin={{ vertical: "top", horizontal: "right" }}>
              {menu.map(([label, fn]) => <MenuItem key={label} onClick={() => { close(); fn!(); }}>{label}</MenuItem>)}
            </Menu>
          </>
        )}
      </Box>
      <Box sx={{ flex: 1, minHeight: 0, overflow: fill ? "hidden" : "auto", containerType: "inline-size", containerName: "panel" }}>
        <Box ref={inner} sx={{ height: fill ? "100%" : "auto" }}>{children}</Box>
      </Box>
    </Paper>
  );
}
