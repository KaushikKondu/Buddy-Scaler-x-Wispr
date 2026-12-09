import { useEffect, useMemo, useState } from "react";
import Box from "@mui/material/Box";
import useMediaQuery from "@mui/material/useMediaQuery";
import type { AccountState, RiskSettings } from "@buddy/shared";
import { save, useBuddy } from "./store";
import { connect } from "./socket";
import { api } from "./format";
import { Header } from "./components/Header";
import { Settings } from "./components/Settings";
import { Dashboard } from "./dashboard/Dashboard";
import { DashboardContext, type DashboardActions, type SettingsTab } from "./dashboard/context";
import { PAGES } from "./dashboard/panels";
import { Grille } from "./ui/backgrounds/Grille";
import { Tour, tourSeen } from "./tour/Tour";
import { AuthScreen, ConnectBrokerStep, PickUsername, useOnboarding } from "./components/auth/AuthScreen";

function initialPage(): string {
  try { const v = localStorage.getItem("buddy.page"); const id = v ? (JSON.parse(v) as string) : null; return PAGES.some((p) => p.id === id) ? id! : "trade"; } catch { return "trade"; }
}

export function App() {
  const [settingsTab, setSettingsTab] = useState<SettingsTab | null>(null);
  const [page, setPage] = useState(initialPage);
  const [demoRisk, setDemoRisk] = useState<RiskSettings | null>(null);
  const { set, riskConfigured, background, account } = useBuddy();
  // Reload the user's data whenever a different user signs in (or out).
  const accountKey = account?.status === "signed_in" ? account.user.id : account?.status ?? "";
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const onboarding = useOnboarding(account?.status === "signed_in" ? account.user.id : undefined);

  useEffect(() => {
    connect();
    void api<{ risk: RiskSettings | null; demoRisk: RiskSettings; killSwitch?: boolean; account?: AccountState }>("/api/state").then((s) => {
      setDemoRisk(s.demoRisk);
      set({ riskConfigured: s.risk !== null, killSwitch: !!s.killSwitch, ...(s.risk ? { risk: s.risk } : {}), ...(s.account ? { account: s.account } : {}) });
      // First visit in this browser: start the onboarding tour once the app knows its state.
      if (!tourSeen()) set({ tourOpen: true, tourStep: 0 });
    }).catch(() => undefined);
  }, [set, accountKey]);

  const actions = useMemo<DashboardActions>(() => ({
    openSettings: (tab) => setSettingsTab(tab ?? (riskConfigured ? "voice" : "risk")),
    goToPage: (id) => { setPage(id); save("buddy.page", id); },
    useDemoLimits: demoRisk ? () => void api("/api/risk", demoRisk).then(() => set({ riskConfigured: true, risk: demoRisk })) : undefined,
  }), [demoRisk, riskConfigured, set]);

  // Until the server says whether accounts are on, show nothing of the terminal (no flash of the dashboard before login).
  if (!account) return <Box sx={{ minHeight: "100vh", display: "grid", placeItems: "center", color: "text.secondary" }}>Starting Buddy…</Box>;
  if (account.status === "signed_out") return <AuthScreen reconnecting={!!account.reconnecting} ended={account.ended} />;
  if (account.status === "signed_in" && !account.user.username) return <PickUsername userId={account.user.id} />;
  if (account.status === "signed_in" && onboarding) return <ConnectBrokerStep />;

  return (
    <DashboardContext.Provider value={actions}>
      {background && <Grille animate={!reducedMotion} />}
      <Box sx={{ minHeight: "100vh", display: "flex", flexDirection: "column", position: "relative", zIndex: 1 }}>
        <Header onSettings={() => actions.openSettings()} onAccount={() => actions.openSettings("account")} />
        <Box component="main" sx={{ flex: 1, px: 2, pt: 1, width: "100%" }}>
          <Dashboard page={page} onPage={actions.goToPage} />
        </Box>
      </Box>
      <Tour />
      <Settings open={settingsTab !== null} tab={settingsTab ?? "voice"} onTab={setSettingsTab} onClose={() => setSettingsTab(null)} />
    </DashboardContext.Provider>
  );
}
