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

// Resize from every edge and corner: invisible hit zones on the panel's border, with an amber hairline on hover.
const EDGE = "8px", CORNER = "16px", AMBER = "var(--mui-palette-primary-main)";
const handle = ".react-grid-item > .react-resizable-handle";
/** One handle direction, scoped under the layout so it outranks the library's own rules. */
const h = (d: string) => `.react-grid-layout ${handle}.react-resizable-handle-${d}`;
const gridStyles = {
  ".react-grid-item.react-grid-placeholder": { background: AMBER, opacity: 0.12, borderRadius: 6 },
  // The library rotates some handles with more specific selectors; never rotate ours.
  [handle]: { position: "absolute", zIndex: 3, background: "none", padding: 0, transform: "none !important" },
  [`${handle}::after`]: { content: '""', position: "absolute", border: "none", width: "auto", height: "auto", right: "auto", bottom: "auto", transform: "none !important", background: "transparent", borderRadius: "2px", transition: "background-color 150ms ease" },
  [`${handle}:hover::after, .react-grid-item.resizing > .react-resizable-handle::after`]: { background: AMBER },
  // Edges: full-length strips, the indicator is a 2px line centred on the panel border.
  [`${h("n")}, ${h("s")}`]: { left: CORNER, right: CORNER, width: "auto", height: EDGE, cursor: "ns-resize", margin: 0 },
  [`${h("n")}`]: { top: "-4px" }, [`${h("s")}`]: { bottom: "-4px", top: "auto" },
  [`${h("n")}::after, ${h("s")}::after`]: { left: 0, right: 0, top: "3px", height: "2px" },
  [`${h("e")}, ${h("w")}`]: { top: CORNER, bottom: CORNER, height: "auto", width: EDGE, cursor: "ew-resize", margin: 0 },
  [`${h("w")}`]: { left: "-4px" }, [`${h("e")}`]: { right: "-4px", left: "auto" },
  [`${h("e")}::after, ${h("w")}::after`]: { top: 0, bottom: 0, left: "3px", width: "2px" },
  // Corners: square hit zones; the indicator is a small dot.
  [`${h("ne")}, ${h("nw")}, ${h("se")}, ${h("sw")}`]: { width: CORNER, height: CORNER, margin: 0 },
  [`${h("nw")}`]: { top: "-6px", left: "-6px", cursor: "nwse-resize" },
  [`${h("se")}`]: { bottom: "-6px", right: "-6px", top: "auto", left: "auto", cursor: "nwse-resize" },
  [`${h("ne")}`]: { top: "-6px", right: "-6px", left: "auto", cursor: "nesw-resize" },
  [`${h("sw")}`]: { bottom: "-6px", left: "-6px", top: "auto", cursor: "nesw-resize" },
  [`${h("ne")}::after, ${h("nw")}::after, ${h("se")}::after, ${h("sw")}::after`]: { left: "5px", top: "5px", width: "6px", height: "6px", borderRadius: "50%" },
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
