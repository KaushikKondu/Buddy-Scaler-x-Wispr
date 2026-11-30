import Box from "@mui/material/Box";
import Tooltip from "@mui/material/Tooltip";
import type { SxProps, Theme } from "@mui/material/styles";
import type { ReactNode } from "react";
import { CopyButton } from "./CopyButton";
import { fonts } from "../theme/tokens";

/**
 * An identifier (instrument, order id, tag, version) in mono. Shows a friendly label with the raw value
 * in a tooltip, and optionally a copy button for the raw value.
 */
export function EntityText({ value, label, copy, muted, sx }: { value: string; label?: ReactNode; copy?: boolean; muted?: boolean; sx?: SxProps<Theme> }) {
  const text = (
    <Box component="span" sx={[{ fontFamily: fonts.mono, fontSize: "0.8125rem", color: muted ? "text.secondary" : "text.primary", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }, ...(Array.isArray(sx) ? sx : [sx])]}>
      {label ?? value}
    </Box>
  );
  return (
    <Box component="span" sx={{ display: "inline-flex", alignItems: "center", gap: 0.25, minWidth: 0, maxWidth: "100%" }}>
      {label !== undefined && label !== value ? <Tooltip title={value}>{text}</Tooltip> : text}
      {copy && <CopyButton value={value} label={`Copy ${value}`} />}
    </Box>
  );
}
