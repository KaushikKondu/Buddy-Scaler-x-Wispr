import Box from "@mui/material/Box";
import Paper from "@mui/material/Paper";
import type { SxProps, Theme } from "@mui/material/styles";
import type { ReactNode } from "react";
import { role } from "../theme/theme";
import { fonts, shape } from "../theme/tokens";

/**
 * M3 outlined card with a mono header strip, like a line on a terminal: used for the trade ticket and
 * pipeline nodes. `accent` tints the whole hairline frame (e.g. buy/sell side); never a one-sided bar.
 */
export function ConsoleCard({ header, aside, children, accent, sx }: {
  header?: ReactNode; aside?: ReactNode; children?: ReactNode;
  accent?: "primary.main" | "success.main" | "error.main" | "warning.main" | "info.main" | "divider";
  sx?: SxProps<Theme>;
}) {
  return (
    <Paper sx={[{ overflow: "hidden", borderRadius: shape.md, bgcolor: role("surfaceContainer"), borderColor: accent && accent !== "divider" ? `color-mix(in srgb, var(--mui-palette-${accent.replace(".main", "")}-main) 45%, transparent)` : undefined }, ...(Array.isArray(sx) ? sx : [sx])]}>
      {(header || aside) && (
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, px: 1.5, py: 0.75, bgcolor: role("surfaceContainerHigh"), borderBottom: "1px solid", borderColor: "divider", fontFamily: fonts.mono, fontSize: "0.75rem", minHeight: "2rem" }}>
          <Box sx={{ flex: 1, minWidth: 0, display: "flex", alignItems: "center", gap: 1, overflow: "hidden" }}>{header}</Box>
          {aside}
        </Box>
      )}
      {children !== undefined && <Box sx={{ px: 1.5, py: 1.25 }}>{children}</Box>}
    </Paper>
  );
}
