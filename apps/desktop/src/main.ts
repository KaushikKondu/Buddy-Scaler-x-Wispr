/**
 * Buddy desktop: Electron main process.
 *
 * 1. Starts the engine (engine.ts = the same server as `pnpm start`) in a utilityProcess on 127.0.0.1:47321.
 * 2. When it reports ready, opens a window on http://127.0.0.1:47321/. The web UI works unchanged because
 *    socket.ts builds its /ws URL from the page's own address.
 * 3. Quitting the app stops the engine, so nothing keeps listening on the port.
 *
 * The window is a plain sandboxed web page: no preload, no Node, no IPC. Trading stays inside the engine.
 */
import { app, BrowserWindow, dialog, session, shell, systemPreferences, utilityProcess, type UtilityProcess } from "electron";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { desktopOrigin, engineEnv } from "./engine-env.js";

const here = import.meta.dirname;
let engine: UtilityProcess | null = null;
let win: BrowserWindow | null = null;
let quitting = false;

/** The built web UI: inside the app bundle when packaged, apps/web/dist in the repo during development. */
function webDist(): string {
  return app.isPackaged ? join(process.resourcesPath, "web") : join(here, "../../web/dist");
}

function startEngine(): Promise<number> {
  return new Promise((resolve, reject) => {
    const dist = webDist();
    if (!existsSync(join(dist, "index.html"))) return reject(new Error(`Web UI not built: ${dist}. Run pnpm --filter @buddy/web build.`));
    // Packaged: engine.mjs is unpacked from app.asar (see asarUnpack in package.json) so it runs as a normal file.
    const script = join(here, "engine.mjs").replace(/app\.asar([\\/])/, "app.asar.unpacked$1");
    engine = utilityProcess.fork(script, [], {
      env: engineEnv(process.env, { dataDir: app.getPath("userData"), webDist: dist }),
      serviceName: "Buddy engine",
      stdio: "inherit",
    });
    engine.on("message", (m: { type?: string; port?: number; code?: string; message?: string }) => {
      if (m?.type === "ready" && m.port) resolve(m.port);
      if (m?.type === "error") reject(new Error(m.code === "EADDRINUSE" ? "Port 47321 is already in use. Is Buddy already running?" : m.message));
    });
    engine.on("exit", (code) => {
      engine = null;
      if (!quitting) {
        reject(new Error(`Engine stopped (exit code ${code}).`));
        if (win) { dialog.showErrorBox("Buddy engine stopped", `The trading engine exited (code ${code}). Buddy will close.`); app.quit(); }
      }
    });
  });
}

/** Microphone only, and only for Buddy's own page. Everything else is refused. */
function lockPermissions(origin: string) {
  const ours = (url: string) => { try { return new URL(url).origin === origin; } catch { return false; } };
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => cb(permission === "media" && ours(wc.getURL())));
  session.defaultSession.setPermissionCheckHandler((_wc, permission, requestingOrigin) => permission === "media" && ours(requestingOrigin));
}

function createWindow(origin: string) {
  win = new BrowserWindow({
    width: 1600, height: 1000, minWidth: 1100, minHeight: 700, show: false,
    backgroundColor: "#0b0b0b", title: "Buddy",
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true },
  });
  win.once("ready-to-show", () => win?.show());
  // Links that open new windows go to the system browser; only https.
  win.webContents.setWindowOpenHandler(({ url }) => { if (url.startsWith("https://")) void shell.openExternal(url); return { action: "deny" }; });
  // The window may only show Buddy itself and the Zerodha login page (the Kite login redirects back to Buddy).
  win.webContents.on("will-navigate", (e, url) => {
    const u = new URL(url);
    if (u.origin === origin || u.origin === "https://kite.zerodha.com") return;
    e.preventDefault();
    if (u.protocol === "https:") void shell.openExternal(url);
  });
  win.on("closed", () => { win = null; });
  void win.loadURL(`${origin}/`);
}

function stopEngine() {
  if (!engine) return;
  engine.postMessage({ type: "stop" });
  const e = engine;
  setTimeout(() => e.kill(), 1500).unref();
}

// One Buddy at a time: a second copy would fight over the port and the data folder.
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(async () => {
    if (process.platform === "darwin") await systemPreferences.askForMediaAccess("microphone").catch(() => false);
    try {
      const port = await startEngine();
      const origin = desktopOrigin(port);
      lockPermissions(origin);
      createWindow(origin);
      app.on("activate", () => { if (!win) createWindow(origin); });
    } catch (err) {
      dialog.showErrorBox("Buddy could not start", (err as Error).message);
      app.quit();
    }
  });
  app.on("window-all-closed", () => app.quit()); // a trading terminal: closing the window ends the session, on macOS too
  app.on("before-quit", () => { quitting = true; stopEngine(); });
}
