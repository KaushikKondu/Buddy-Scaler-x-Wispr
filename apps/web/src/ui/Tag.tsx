import Box from "@mui/material/Box";
import type { SxProps, Theme } from "@mui/material/styles";
import type { ReactNode } from "react";
import type { M3Role } from "../theme/world-tokens";
import { role } from "../theme/theme";
import { fonts, shape } from "../theme/tokens";

export type TagTone = "accent" | "ok" | "warn" | "error" | "info" | "neutral" | "buy" | "sell";

/** M3 container / on-container pairs for each tone. */
const ROLES: Record<TagTone, [bg: M3Role, fg: M3Role]> = {
  accent: ["primaryContainer", "onPrimaryContainer"],
  ok: ["successContainer", "onSuccessContainer"],
  buy: ["successContainer", "onSuccessContainer"],
  warn: ["warningContainer", "onWarningContainer"],
  error: ["errorContainer", "onErrorContainer"],
  sell: ["errorContainer", "onErrorContainer"],
  info: ["infoContainer", "onInfoContainer"],
  neutral: ["surfaceContainerHighest", "onSurfaceVariant"],
};

/** Compact status tag: mono, uppercase, tonal M3 container colours. Use for side, order status, mode and health. */
export function Tag({ tone = "neutral", children, dot, title, sx }: { tone?: TagTone; children: ReactNode; dot?: boolean; title?: string; sx?: SxProps<Theme> }) {
  const [bg, fg] = ROLES[tone];
  return (
    <Box
      component="span"
      title={title}
      sx={[
        {
          display: "inline-flex", alignItems: "center", gap: 0.5, height: "1.25rem", px: 0.75, borderRadius: shape.xs,
          fontFamily: fonts.mono, fontSize: "0.6875rem", fontWeight: 500, letterSpacing: "0.02em", textTransform: "uppercase", whiteSpace: "nowrap",
          lineHeight: 1, verticalAlign: "middle", color: role(fg), bgcolor: role(bg),
        },
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
    >
      {dot && <Box component="i" sx={{ width: "6px", height: "6px", borderRadius: shape.full, bgcolor: "currentColor", flex: "none" }} />}
      {children}
    </Box>
  );
}
