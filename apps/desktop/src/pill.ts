// The floating pill: a small always-on-top panel over every app (full-screen ones too) that never takes focus.
// It is a plain sandboxed page from the engine (pill.html), like the main window, with the same session cookie.
import { BrowserWindow, screen } from "electron";
import type { PillPosition } from "@buddy/shared";
import { pillBounds, resizeAnchored } from "./pill-layout.js";

/** Starting size; the page reports its real size and the window follows it (transparent areas aren't click-through). */
export const PILL_SIZE = { width: 160, height: 44 };

/** Fits the window to the pill, keeping it against its edge (it grows away from the edge, staying centred). */
export function resizePill(pill: BrowserWindow, width: number, height: number, side: PillPosition) {
  pill.setBounds(resizeAnchored(pill.getBounds(), { width, height }, side));
}

/** The work area of the screen the pill is on (or, before it exists, the one with the mouse). */
const workArea = (pill?: BrowserWindow) =>
  (pill ? screen.getDisplayMatching(pill.getBounds()) : screen.getDisplayNearestPoint(screen.getCursorScreenPoint())).workArea;

/** Puts the pill at the centre of the chosen side (Settings → Voice); a spot it was dragged to is forgotten. */
export function placePill(pill: BrowserWindow, side: PillPosition) {
  const { width, height } = pill.getBounds();
  pill.setBounds(pillBounds(workArea(pill), { width, height }, side));
}

export function createPill(origin: string, side: PillPosition): BrowserWindow {
  const pill = new BrowserWindow({
    ...pillBounds(workArea(), PILL_SIZE, side),
    type: process.platform === "darwin" ? "panel" : "toolbar",
    frame: false, transparent: true, resizable: false, focusable: false, skipTaskbar: true, hasShadow: false,
    acceptFirstMouse: true, hiddenInMissionControl: true, show: false, backgroundColor: "#00000000",
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true },
  });
  pill.setAlwaysOnTop(true, "screen-saver");
  pill.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  pill.once("ready-to-show", () => pill.showInactive());
  void pill.loadURL(`${origin}/pill.html`);
  return pill;
}
