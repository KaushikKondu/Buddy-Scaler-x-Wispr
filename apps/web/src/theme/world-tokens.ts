/**
 * "All India Radio, after dark": Buddy is the valve set on the shelf at night.
 * One eleven-step black ramp carries every neutral, surface and hairline; valve amber is the only accent;
 * magic-eye phosphor green and a warm red are reserved for money and side. Roles keep Material Design 3
 * names so components stay on the M3 vocabulary.
 */
export const ramp = [
  "#060708", // k0  ground: black lacquer
  "#0a0b0d", // k1
  "#0e1013", // k2  panel
  "#13161a", // k3
  "#191c21", // k4
  "#20242a", // k5  hairline
  "#2a2f36", // k6
  "#3b4048", // k7  outline
  "#5c5f63", // k8
  "#8a8578", // k9  muted print
  "#e9e1cc", // k10 ivory print
] as const;

const k = (i: number) => ramp[i]!;

export const world = {
  // neutrals
  background: k(0), onBackground: k(10),
  surface: k(0), surfaceDim: k(0), surfaceBright: k(6),
  surfaceContainerLowest: k(0), surfaceContainerLow: k(2), surfaceContainer: k(3), surfaceContainerHigh: k(4), surfaceContainerHighest: k(5),
  onSurface: k(10), onSurfaceVariant: k(9),
  outline: k(7), outlineVariant: k(5),
  inverseSurface: k(10), inverseOnSurface: k(0),
  // valve amber: the voice, the accent, attention
  primary: "#ffb000", onPrimary: "#140d00", primaryContainer: "#3a2800", onPrimaryContainer: "#ffd27a",
  secondary: k(9), onSecondary: k(0), secondaryContainer: k(4), onSecondaryContainer: k(10),
  // money and side
  success: "#36d07a", onSuccess: "#00210f", successContainer: "#0d2f1c", onSuccessContainer: "#8ff0b8",
  error: "#ff4d4d", onError: "#1a0000", errorContainer: "#3a0f0f", onErrorContainer: "#ffb3ab",
  warning: "#ffc247", onWarning: "#1a1200", warningContainer: "#33270a", onWarningContainer: "#ffd98a",
  info: "#9db7d6", onInfo: "#0a1622", infoContainer: "#15202c", onInfoContainer: "#c9dcf2",
} as const;

export type M3Role = keyof typeof world;
