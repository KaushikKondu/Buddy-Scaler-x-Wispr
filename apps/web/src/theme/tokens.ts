/*
WORLD   All India Radio, after dark: black lacquer, smoked dial glass, valve amber, speaker-grille dots, magic-eye phosphor
SYSTEM  Material Design 3 components and type scale; colour roles hand-set in world-tokens.ts (dark only)
COLOUR  one eleven-step black ramp; valve amber is the only accent; phosphor green / warm red only for money and side
SCALE   fluid: the root font size grows with the viewport, and every size is in rem, so one layout
        reads the same on a 24" and a 32" monitor. Panel contents also respond to their own width (container queries).
TYPE    TT Commons Pro (body) · TT Commons Pro Expanded (display/headline) · JetBrains Mono (identifiers, numbers)
*/

export const fonts = {
  body: `"TT Commons Pro", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif`,
  heading: `"TT Commons Pro Expanded", "TT Commons Pro", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif`,
  mono: `"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace`,
};

/**
 * Root font size: 14px on a 1440px-wide window, 16px at 1920 (24" 1080p), ~18.7px at 2560 (32" 1440p),
 * capped at 20px for 4K at 100% scaling. Everything else is in rem, so the whole UI scales with it.
 */
export const fluidRoot = "clamp(14px, calc(0.42vw + 8px), 20px)";

/** M3 shape scale (corner radius), in rem so corners scale with the UI. */
export const shape = { none: "0", xs: "0.25rem", sm: "0.5rem", md: "0.75rem", lg: "1rem", xl: "1.75rem", full: "999px" } as const;

/**
 * TT Commons Pro is a licensed font: drop the .woff2 files into apps/web/public/fonts/ (see README there).
 * Declared from JS so the build never depends on the files; missing files simply fall back to the system font.
 */
export const fontFaces = [
  ["TT Commons Pro", "TTCommonsPro-Regular", 400],
  ["TT Commons Pro", "TTCommonsPro-Medium", 500],
  ["TT Commons Pro", "TTCommonsPro-DemiBold", 600],
  ["TT Commons Pro Expanded", "TTCommonsProExpanded-DemiBold", 600],
  ["TT Commons Pro Expanded", "TTCommonsProExpanded-Bold", 700],
].map(([family, file, weight]) => ({
  "@font-face": { fontFamily: family, src: `url("${import.meta.env.BASE_URL}fonts/${file}.woff2") format("woff2")`, fontWeight: weight, fontStyle: "normal", fontDisplay: "swap" },
}));
