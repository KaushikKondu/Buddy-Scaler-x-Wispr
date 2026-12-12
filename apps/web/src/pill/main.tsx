import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import CssBaseline from "@mui/material/CssBaseline";
import GlobalStyles from "@mui/material/GlobalStyles";
import { ThemeProvider } from "@mui/material/styles";
import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/latin-500.css";
import { theme } from "../theme/theme";
import { fontFaces } from "../theme/tokens";
import { Pill } from "./Pill";

// The floating pill's own page: no dashboard, no tour, no text-to-speech (the main window speaks).
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider theme={theme} defaultMode="dark">
      <CssBaseline />
      <GlobalStyles styles={[...fontFaces, { "html, body, #root": { background: "transparent !important", margin: 0, overflow: "hidden", fontSize: "14px" } }]} />
      <Pill />
    </ThemeProvider>
  </StrictMode>,
);
