// The floating pill: a small always-on-top panel over every app (full-screen ones too) that never takes focus.
// It is a plain sandboxed page from the engine (pill.html), like the main window, with the same session cookie.
// It stays pinned to the centre of the side chosen in Settings → Voice: macOS Stage Manager pushes windows out of
// its strip on the left, so whenever the pill is moved or resized it is put back.
import { BrowserWindow, screen } from "electron";
import type { PillPosition } from "@buddy/shared";
import { pillBounds, repin } from "./pill-layout.js";

/** Starting size; the page reports its real size and the window follows it (transparent areas aren't click-through). */
export const PILL_SIZE = { width: 160, height: 44 };

/** The work area of the screen the pill is on (or, before it exists, the one with the mouse). */
const workArea = (pill?: BrowserWindow) =>
  (pill ? screen.getDisplayMatching(pill.getBounds()) : screen.getDisplayNearestPoint(screen.getCursorScreenPoint())).workArea;

/** The pill page for a side: it stands upright on the left and right. */
const pillUrl = (origin: string, side: PillPosition) => `${origin}/pill.html?side=${side}`;

/** Puts the pill back at the centre of its side, at the given size (or its current one). */
function pin(pill: BrowserWindow, side: PillPosition, size?: { width: number; height: number }) {
  const want = repin(pill.getBounds(), workArea(pill), side, size);
  if (want) pill.setBounds(want);
}

/** Fits the window to the pill, centred on its side (it grows away from the edge). */
export function resizePill(pill: BrowserWindow, width: number, height: number, side: PillPosition) {
  pin(pill, side, { width, height });
}

/** Moves the pill to another side (Settings → Voice): the page reloads upright or flat and reports its new size. */
export function placePill(pill: BrowserWindow, origin: string, side: PillPosition, sideOf: { current: PillPosition }) {
  sideOf.current = side;
  pin(pill, side);
  void pill.loadURL(pillUrl(origin, side));
}

export function createPill(origin: string, side: PillPosition): { pill: BrowserWindow; sideOf: { current: PillPosition } } {
  const sideOf = { current: side };
  const pill = new BrowserWindow({
    ...pillBounds(workArea(), PILL_SIZE, side),
    type: process.platform === "darwin" ? "panel" : "toolbar",
    frame: false, transparent: true, resizable: false, movable: false, focusable: false, skipTaskbar: true, hasShadow: false,
    acceptFirstMouse: true, hiddenInMissionControl: true, show: false, backgroundColor: "#00000000",
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true },
  });
  pill.setAlwaysOnTop(true, "screen-saver");
  pill.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  // Shown, or moved by anything (Stage Manager, a display change): back to its spot.
  pill.once("ready-to-show", () => { pill.showInactive(); pin(pill, sideOf.current); });
  pill.on("moved", () => pin(pill, sideOf.current));
  pill.on("move", () => pin(pill, sideOf.current));
  screen.on("display-metrics-changed", () => { if (!pill.isDestroyed()) pin(pill, sideOf.current); });
  void pill.loadURL(pillUrl(origin, side));
  return { pill, sideOf };
}
