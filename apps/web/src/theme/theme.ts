import { createTheme, type Theme } from "@mui/material/styles";
import type { CSSProperties } from "react";
import { world, type M3Role } from "./world-tokens";
import { fluidRoot, fonts, shape } from "./tokens";

declare module "@mui/material/styles" {
  interface Palette { m3: Record<M3Role, string> }
  interface PaletteOptions { m3?: Record<M3Role, string> }
  interface TypographyVariants { mono: CSSProperties; eyebrow: CSSProperties }
  interface TypographyVariantsOptions { mono?: CSSProperties; eyebrow?: CSSProperties }
}
declare module "@mui/material/Typography" {
  interface TypographyPropsVariantOverrides { mono: true; eyebrow: true }
}
declare module "@mui/material/Button" {
  interface ButtonPropsVariantOverrides { tonal: true }
}

/** A colour role as a CSS variable, so it follows the light/dark scheme. */
export const role = (r: M3Role) => `var(--mui-palette-m3-${r})`;
/** M3 state layer: `on` colour over `base` at the given opacity (hover 8%, focus/pressed 10%). */
export const layer = (base: string, on: string, pct: number) => `color-mix(in srgb, ${base}, ${on} ${pct}%)`;
/** Translucent version of a role (for soft fills and borders). */
export const alphaRole = (r: M3Role, pct: number) => `color-mix(in srgb, ${role(r)} ${pct}%, transparent)`;

const palette = (s: typeof world) => ({
  primary: { main: s.primary, contrastText: s.onPrimary },
  secondary: { main: s.secondary, contrastText: s.onSecondary },
  error: { main: s.error, contrastText: s.onError },
  success: { main: s.success, contrastText: s.onSuccess },
  warning: { main: s.warning, contrastText: s.onWarning },
  info: { main: s.info, contrastText: s.onInfo },
  background: { default: s.surface, paper: s.surfaceContainerLow },
  text: { primary: s.onSurface, secondary: s.onSurfaceVariant, disabled: `color-mix(in srgb, ${s.onSurface} 38%, transparent)` },
  divider: s.outlineVariant,
  action: { hoverOpacity: 0.08, focusOpacity: 0.1, selectedOpacity: 0.1, activatedOpacity: 0.1 },
  m3: { ...s } as Record<M3Role, string>,
});

// M3 type scale (sizes for a 16px root; they scale with the fluid root).
const t = (size: number, line: number, weight = 400, tracking = 0) => ({ fontSize: `${size}rem`, lineHeight: `${line}rem`, fontWeight: weight, letterSpacing: `${tracking}rem` });
const headline = { fontFamily: fonts.heading };

export const theme = createTheme({
  // Black is the world, not a mode: one dark scheme, no light variant.
  cssVariables: { colorSchemeSelector: '[data-theme="%s"]' },
  colorSchemes: { dark: { palette: palette(world) } },
  defaultColorScheme: "dark",
  spacing: (f: number) => `${0.5 * f}rem`,
  shape: { borderRadius: 4 },
  typography: {
    fontFamily: fonts.body,
    htmlFontSize: 16,
    h1: { ...headline, ...t(2, 2.5) },               // headline large
    h2: { ...headline, ...t(1.75, 2.25) },           // headline medium
    h3: { ...headline, ...t(1.5, 2) },               // headline small
    h4: { ...t(1.375, 1.75) },                       // title large
    h5: { ...t(1, 1.5, 500, 0.009) },                // title medium
    h6: { ...t(0.875, 1.25, 500, 0.006) },           // title small
    subtitle1: { ...t(1, 1.5, 500, 0.009) },
    subtitle2: { ...t(0.875, 1.25, 500, 0.006) },
    body1: { ...t(1, 1.5, 400, 0.031) },             // body large
    body2: { ...t(0.875, 1.25, 400, 0.016) },        // body medium
    caption: { ...t(0.75, 1, 400, 0.025) },          // body small
    button: { ...t(0.875, 1.25, 500, 0.006), textTransform: "none" }, // label large
    overline: { ...t(0.75, 1, 500, 0.031), textTransform: "none" },   // label medium
    eyebrow: { fontFamily: fonts.heading, ...t(0.6875, 1, 600, 0.05), textTransform: "uppercase" }, // label small, expanded
    mono: { fontFamily: fonts.mono, fontSize: "0.8125rem", lineHeight: "1.25rem", fontFeatureSettings: '"tnum" 1, "zero" 1' },
  },
  components: {
    MuiCssBaseline: {
      styleOverrides: {
        html: { fontSize: fluidRoot, colorScheme: "dark", backgroundColor: world.background },
        body: { fontFeatureSettings: '"tnum" 1', backgroundColor: world.background, caretColor: world.primary },
        // Browser surfaces carry the world too: selection, caret, focus and scrollbars.
        "::selection": { backgroundColor: "rgba(255, 176, 0, 0.32)", color: world.onSurface },
        ":focus-visible": { outline: `2px solid ${world.primary}`, outlineOffset: "2px" },
        "*": { scrollbarWidth: "thin", scrollbarColor: `${world.outline} transparent` },
        "*::-webkit-scrollbar": { width: "8px", height: "8px" },
        "*::-webkit-scrollbar-thumb": { backgroundColor: world.outline, borderRadius: "8px", border: `2px solid ${world.surfaceContainerLow}` },
        "*::-webkit-scrollbar-track": { background: "transparent" },
        "code, kbd": { fontFamily: fonts.mono, fontSize: "0.85em" },
      },
    },
    MuiTypography: { defaultProps: { variantMapping: { eyebrow: "div", mono: "span" } } },
    // Cards and panels: M3 outlined card on a low surface container.
    MuiPaper: {
      defaultProps: { elevation: 0 },
      // Smoked-glass panels: near-opaque so text stays crisp over the grille behind them.
      styleOverrides: { root: { backgroundImage: "none", backgroundColor: "rgba(14, 16, 19, 0.94)", border: `1px solid ${role("outlineVariant")}`, borderRadius: shape.md } },
    },
    MuiAppBar: {
      defaultProps: { elevation: 0, color: "inherit" },
      styleOverrides: { root: { backgroundColor: "rgba(6, 7, 8, 0.92)", borderWidth: "0 0 1px 0", borderRadius: 0, backdropFilter: "blur(6px)" } },
    },
    // Buttons: M3 common buttons (filled = contained, outlined, text, tonal).
    MuiButton: {
      defaultProps: { disableElevation: true },
      styleOverrides: {
        root: { borderRadius: shape.full, minHeight: "2.5rem", paddingInline: "1.5rem", boxShadow: "none" },
        text: { paddingInline: "0.75rem" },
        sizeSmall: { minHeight: "2rem", paddingInline: "1rem" },
      },
      variants: [
        { props: { variant: "contained", color: "primary" }, style: { backgroundColor: role("primary"), color: role("onPrimary"), "&:hover": { backgroundColor: layer(role("primary"), role("onPrimary"), 8), boxShadow: "none" } } },
        { props: { variant: "contained", color: "error" }, style: { backgroundColor: role("error"), color: role("onError"), "&:hover": { backgroundColor: layer(role("error"), role("onError"), 8), boxShadow: "none" } } },
        { props: { variant: "outlined" }, style: { borderColor: role("outlineVariant"), color: role("onSurface"), "&:hover": { borderColor: role("outline"), backgroundColor: alphaRole("onSurface", 6) } } },
        { props: { variant: "tonal" }, style: { backgroundColor: role("secondaryContainer"), color: role("onSecondaryContainer"), "&:hover": { backgroundColor: layer(role("secondaryContainer"), role("onSecondaryContainer"), 8) } } },
        { props: { variant: "text", color: "inherit" }, style: { color: role("onSurfaceVariant") } },
      ],
    },
    // Icons and icon controls keep M3's fixed pixel sizes: only text and layout follow the fluid root.
    MuiSvgIcon: { styleOverrides: { fontSizeSmall: { fontSize: "20px" }, fontSizeMedium: { fontSize: "24px" }, fontSizeLarge: { fontSize: "35px" } } },
    MuiIconButton: { styleOverrides: { root: { borderRadius: shape.full, padding: "8px" }, sizeSmall: { padding: "4px" } } },
    MuiFab: {
      defaultProps: { disableRipple: false },
      styleOverrides: { root: { borderRadius: shape.lg, boxShadow: "none", "&:active": { boxShadow: "none" } } },
    },
    MuiChip: { styleOverrides: { root: { borderRadius: shape.sm, height: "2rem" } } },
    // Primary tabs: 3px rounded indicator, title-small labels.
    MuiTabs: { styleOverrides: { root: { minHeight: "3rem" }, indicator: { height: "0.1875rem", borderRadius: "0.1875rem 0.1875rem 0 0" } } },
    MuiTab: {
      styleOverrides: {
        root: { minHeight: "3rem", minWidth: "5.5rem", padding: "0.75rem 1rem", textTransform: "none", fontSize: "0.875rem", lineHeight: "1.25rem", fontWeight: 500, color: role("onSurfaceVariant"), "&.Mui-selected": { color: role("primary") } },
      },
    },
    MuiTableCell: {
      styleOverrides: {
        root: { borderColor: role("outlineVariant"), padding: "0.5rem 0.75rem" },
        head: ({ theme }: { theme: Theme }) => ({ ...theme.typography.eyebrow, color: role("onSurfaceVariant"), whiteSpace: "nowrap", backgroundColor: role("surfaceContainerLow") }),
      },
    },
    // Dialogs: extra-large corners on surface container high, headline small titles.
    MuiDialog: { styleOverrides: { paper: { borderRadius: shape.xl, backgroundColor: role("surfaceContainerHigh"), border: "none" }, paperFullScreen: { borderRadius: 0 } } },
    MuiDialogTitle: { styleOverrides: { root: { padding: "1.5rem 1.5rem 1rem" } } },
    MuiDialogActions: { styleOverrides: { root: { padding: "0 1.5rem 1.5rem", gap: "0.5rem" } } },
    MuiMenu: { styleOverrides: { paper: { borderRadius: shape.xs, backgroundColor: role("surfaceContainer"), border: "none", minWidth: "7rem", boxShadow: "0 1px 2px rgb(0 0 0 / .3), 0 2px 6px 2px rgb(0 0 0 / .15)" } } },
    MuiMenuItem: { styleOverrides: { root: { minHeight: "3rem", fontSize: "0.875rem", fontWeight: 500, paddingInline: "0.75rem" } } },
    MuiTooltip: { defaultProps: { enterDelay: 400 }, styleOverrides: { tooltip: { backgroundColor: role("inverseSurface"), color: role("inverseOnSurface"), borderRadius: shape.xs, fontSize: "0.75rem", lineHeight: "1rem", padding: "0.25rem 0.5rem" } } },
    MuiTextField: { defaultProps: { size: "small" } },
    MuiOutlinedInput: { styleOverrides: { root: { borderRadius: shape.xs }, notchedOutline: { borderColor: role("outline") } } },
    MuiInputBase: { styleOverrides: { root: { fontSize: "1rem" } } },
    MuiLinearProgress: { styleOverrides: { root: { height: "0.25rem", borderRadius: shape.full, backgroundColor: role("secondaryContainer") }, bar: { borderRadius: shape.full } } },
    MuiAlert: { styleOverrides: { root: { borderRadius: shape.sm } } },
    // Segmented buttons.
    MuiToggleButtonGroup: { styleOverrides: { root: { borderRadius: shape.full } } },
    MuiToggleButton: {
      styleOverrides: {
        root: {
          minHeight: "2.5rem", paddingInline: "1rem", textTransform: "none", fontWeight: 500, borderColor: role("outline"), color: role("onSurface"),
          "&:first-of-type": { borderRadius: `${shape.full} 0 0 ${shape.full}` }, "&:last-of-type": { borderRadius: `0 ${shape.full} ${shape.full} 0` },
          "&.Mui-selected": { backgroundColor: role("secondaryContainer"), color: role("onSecondaryContainer"), "&:hover": { backgroundColor: layer(role("secondaryContainer"), role("onSecondaryContainer"), 8) } },
        },
      },
    },
    // M3 switch: 52×32 track, thumb grows when on.
    MuiSwitch: {
      styleOverrides: {
        root: { width: "52px", height: "32px", padding: 0, margin: "0 12px 0 8px" },
        switchBase: {
          padding: "8px", color: role("outline"),
          "&.Mui-checked": { transform: "translateX(20px)", color: role("onPrimary"), "& + .MuiSwitch-track": { backgroundColor: role("primary"), borderColor: role("primary"), opacity: 1 }, "& .MuiSwitch-thumb": { width: "24px", height: "24px", margin: "-4px" } },
        },
        thumb: { width: "16px", height: "16px", boxShadow: "none" },
        track: { borderRadius: shape.full, backgroundColor: role("surfaceContainerHighest"), border: `2px solid ${role("outline")}`, opacity: 1, boxSizing: "border-box" },
      },
    },
  },
});
