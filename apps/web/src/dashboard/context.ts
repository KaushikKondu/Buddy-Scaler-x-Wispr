import { createContext, useContext } from "react";

export type SettingsTab = "account" | "voice" | "risk" | "broker" | "mode" | "display";

/** App-level actions panels can trigger without prop drilling. */
export interface DashboardActions {
  openSettings: (tab?: SettingsTab) => void;
  goToPage: (id: string) => void;
  /** Present when the server offers demo limits (paper trading). */
  useDemoLimits?: () => void;
}

export const DashboardContext = createContext<DashboardActions>({ openSettings: () => undefined, goToPage: () => undefined });
export const useDashboard = () => useContext(DashboardContext);

/** Colour for money: green up, red down, neutral at zero. */
export const pnlColor = (n: number) => (n > 0 ? "success.main" : n < 0 ? "error.main" : "text.primary");
