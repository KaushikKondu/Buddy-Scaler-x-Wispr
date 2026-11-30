import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import CssBaseline from "@mui/material/CssBaseline";
import GlobalStyles from "@mui/material/GlobalStyles";
import { ThemeProvider } from "@mui/material/styles";
import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/latin-500.css";
import { App } from "./App";
import { theme } from "./theme/theme";
import { fontFaces } from "./theme/tokens";

const gridStyles = {
  ".react-grid-item.react-grid-placeholder": { background: "var(--mui-palette-primary-main)", opacity: 0.12, borderRadius: 6 },
  ".react-grid-item > .react-resizable-handle::after": { borderColor: "var(--mui-palette-text-secondary) !important" },
  ".react-grid-item:hover > .react-resizable-handle::after": { borderColor: "var(--mui-palette-primary-main) !important" },
};

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider theme={theme} defaultMode="dark" disableTransitionOnChange>
      <CssBaseline enableColorScheme />
      <GlobalStyles styles={[...fontFaces, gridStyles]} />
      <App />
    </ThemeProvider>
  </StrictMode>,
);
