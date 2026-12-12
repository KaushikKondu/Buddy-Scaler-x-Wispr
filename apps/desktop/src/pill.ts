// The floating pill: a small always-on-top panel over every app (full-screen ones too) that never takes focus.
// It is a plain sandboxed page from the engine (pill.html), like the main window, with the same session cookie.
import { BrowserWindow, screen } from "electron";
import { pillBounds, resizeAnchored } from "./pill-layout.js";

/** Starting size; the page reports its real size and the window follows it (transparent areas aren't click-through). */
export const PILL_SIZE = { width: 160, height: 44 };

/** Fits the window to the pill, keeping its bottom-centre where it is (the pill grows up and out). */
export function resizePill(pill: BrowserWindow, width: number, height: number) {
  pill.setBounds(resizeAnchored(pill.getBounds(), { width, height }));
}

export function createPill(origin: string, saved: { x: number; y: number } | undefined, onMoved: (p: { x: number; y: number }) => void): BrowserWindow {
  const work = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const pill = new BrowserWindow({
    ...pillBounds(work, PILL_SIZE, saved),
    type: process.platform === "darwin" ? "panel" : "toolbar",
    frame: false, transparent: true, resizable: false, focusable: false, skipTaskbar: true, hasShadow: false,
    acceptFirstMouse: true, hiddenInMissionControl: true, show: false, backgroundColor: "#00000000",
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true },
  });
  pill.setAlwaysOnTop(true, "screen-saver");
  pill.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  pill.on("moved", () => { const [x, y] = pill.getPosition(); onMoved({ x: x!, y: y! }); });
  pill.once("ready-to-show", () => pill.showInactive());
  void pill.loadURL(`${origin}/pill.html`);
  return pill;
}
