/**
 * Buddy desktop: Electron main process.
 *
 * 1. Starts the engine (engine.ts = the same server as `pnpm start`) in a utilityProcess on 127.0.0.1:47321.
 * 2. When it reports ready, opens a window on http://127.0.0.1:47321/. The web UI works unchanged because
 *    socket.ts builds its /ws URL from the page's own address.
 * 3. Quitting the app stops the engine, so nothing keeps listening on the port.
 * Before the engine, it starts local speech-to-text (whisper.cpp's whisper-server, bundled with the app) on
 * 127.0.0.1:47322. If that is missing or fails, Buddy still runs; only voice is unavailable.
 *
 * The window is a plain sandboxed web page: no preload, no Node, no IPC. Trading stays inside the engine.
 *
 * Accounts (when an accounts URL is configured, see accountsUrl() in engine-env.ts): the session token is kept in
 * the macOS Keychain (safeStorage) by this process and handed to the engine over its private port. Google sign-in
 * runs in the system browser, which comes back through the buddy:// link; the one-time token goes to the engine.
 */
import { app, BrowserWindow, dialog, safeStorage, session, shell, systemPreferences, utilityProcess, type UtilityProcess } from "electron";
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DESKTOP_COOKIE } from "../../server/src/local-auth.js";
import { accountsUrl, desktopOrigin, desktopToken, engineEnv, externalLinkAllowed, kiteHandBack, oneTimeTokenFrom, whisperArgs, whisperModelFile, whisperUrl } from "./engine-env.js";
import { startKeyHelper } from "./keys.js";
import { createPill, placePill, resizePill } from "./pill.js";
import type { PillPosition } from "@buddy/shared";

declare const __BUDDY_ACCOUNTS_URL__: string | undefined; // set by scripts/build.mjs from BUDDY_ACCOUNTS_URL at build time

const here = import.meta.dirname;
// Per-launch secret: only this app's window gets it (as an HttpOnly cookie); the engine refuses /api and /ws without it.
const token = desktopToken(process.env, () => randomBytes(32).toString("hex"));
let engine: UtilityProcess | null = null;
let whisper: ChildProcess | null = null;
let win: BrowserWindow | null = null;
let pill: BrowserWindow | null = null;
let pillSideOf: { current: PillPosition } = { current: "bottom" };
let keyHelper: { stop(): void } | null = null;
/** The engine says whether the pill should show (signed in and turned on); applied once the main window is up. */
let pillWanted = false;
let pillSide: PillPosition = "bottom";
let pillOrigin: string | null = null;
let quitting = false;
let engineReady = false;
let pendingOtt: string | null = null;

/** <userData>/config.json: optional { "accountsUrl": "https://…" } to point an installed app at another backend. */
function fileConfig(): { accountsUrl?: unknown } | null {
  try { return JSON.parse(readFileSync(join(app.getPath("userData"), "config.json"), "utf8")); } catch { return null; }
}

/** Shows or hides the floating pill to match what the engine wants, on the side chosen in Settings. */
function applyPill(moved = false) {
  if (pillWanted && pillOrigin && !pill) {
    ({ pill, sideOf: pillSideOf } = createPill(pillOrigin, pillSide));
    pill.on("closed", () => { pill = null; });
  } else if (pillWanted && pill && moved && pillOrigin) {
    placePill(pill, pillOrigin, pillSide, pillSideOf);
  } else if (!pillWanted && pill) {
    pill.destroy();
    pill = null;
  }
}

/** The push-to-talk key helper: inside the app bundle when packaged, apps/desktop/vendor/keys in development. */
function keyHelperBin(): string {
  return app.isPackaged ? join(process.resourcesPath, "keys/buddy-keys") : join(here, "../vendor/keys/buddy-keys");
}

/** Starts the key helper and forwards what it reports to the engine. Without it Buddy runs, without the talk key. */
function startKeys() {
  const bin = keyHelperBin();
  if (!existsSync(bin)) {
    console.warn(`[buddy] Push-to-talk key helper not found (${bin}). Run npm run keys --prefix apps/desktop. The talk key is off.`);
    return;
  }
  keyHelper = startKeyHelper(bin, (e) => {
    if (e.kind === "key") engine?.postMessage({ type: "key", key: e.key, down: e.down });
    else if (e.kind === "chord") engine?.postMessage({ type: "chord" });
    else engine?.postMessage({ type: "keys-permission", state: e.state });
  }, () => engine?.postMessage({ type: "keys-gone" }), {
    onGiveUp: () => {
      console.warn("[buddy] The push-to-talk key helper keeps stopping; the talk key is off until Buddy restarts.");
      engine?.postMessage({ type: "keys-permission", state: "unavailable" });
    },
  });
}
const accounts = () => accountsUrl(process.env, fileConfig(), typeof __BUDDY_ACCOUNTS_URL__ === "string" ? __BUDDY_ACCOUNTS_URL__ : undefined);

/** Account session token, encrypted with the Keychain. Without Keychain encryption it stays in memory only (sign in each launch). */
const tokenFile = () => join(app.getPath("userData"), "account-token.bin");
let memoryToken: string | undefined;
function loadAccountToken(): string | undefined {
  if (!safeStorage.isEncryptionAvailable()) return memoryToken;
  try { return safeStorage.decryptString(readFileSync(tokenFile())); } catch { return undefined; }
}
function saveAccountToken(t: string | null) {
  if (!safeStorage.isEncryptionAvailable()) { memoryToken = t ?? undefined; return; }
  if (t) writeFileSync(tokenFile(), safeStorage.encryptString(t), { mode: 0o600 });
  else rmSync(tokenFile(), { force: true });
}

/** A buddy://auth?ott=… link from the browser after Google sign-in. Queued until the engine is up. */
function handleLink(link: string | undefined) {
  const ott = oneTimeTokenFrom(link);
  if (!ott) return;
  if (engine && engineReady) engine.postMessage({ type: "google", ott });
  else pendingOtt = ott;
  if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
}

/** The built web UI: inside the app bundle when packaged, apps/web/dist in the repo during development. */
function webDist(): string {
  return app.isPackaged ? join(process.resourcesPath, "web") : join(here, "../../web/dist");
}

/** whisper-server and its model: inside the app bundle when packaged, apps/desktop/vendor (scripts/build-whisper.sh) in development. */
function whisperFiles() {
  const root = app.isPackaged ? join(process.resourcesPath, "whisper") : join(here, "../vendor/whisper");
  return { bin: join(root, "bin/whisper-server"), model: whisperModelFile(root) };
}

/** Starts local speech-to-text and waits until it answers. Never throws: without it Buddy runs, typing only. */
async function startWhisper(): Promise<boolean> {
  const { bin, model } = whisperFiles();
  if (!existsSync(bin) || !existsSync(model)) {
    console.warn(`[buddy] Local speech-to-text not found (${bin}). Run apps/desktop/scripts/build-whisper.sh. Voice is off.`);
    return false;
  }
  whisper = spawn(bin, whisperArgs(model), { stdio: ["ignore", "ignore", "pipe"] });
  let log = "";
  whisper.stderr?.on("data", (d: Buffer) => { log = (log + d.toString()).slice(-2000); });
  whisper.on("exit", (code) => { if (!quitting) console.warn(`[buddy] Local speech-to-text stopped (code ${code}). Voice is off.\n${log}`); whisper = null; });
  for (let i = 0; i < 60 && whisper; i++) { // the model loads in ~0.5 s on Apple Silicon; allow up to 15 s on a busy machine
    try { await fetch(whisperUrl()); return true; } catch { await new Promise((r) => setTimeout(r, 250)); }
  }
  console.warn("[buddy] Local speech-to-text did not start in time. Voice is off.");
  return false;
}

/** Stops whisper-server; resolves when it has exited (force-killed after 2 s). */
function stopWhisper(): Promise<void> {
  const w = whisper;
  if (!w || w.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const force = setTimeout(() => w.kill("SIGKILL"), 2000);
    w.once("exit", () => { clearTimeout(force); resolve(); });
    w.kill("SIGTERM");
  });
}

function startEngine(): Promise<number> {
  return new Promise((resolve, reject) => {
    const dist = webDist();
    if (!existsSync(join(dist, "index.html"))) return reject(new Error(`Web UI not built: ${dist}. Run pnpm --filter @buddy/web build.`));
    // Packaged: engine.mjs is unpacked from app.asar (see asarUnpack in package.json) so it runs as a normal file.
    const script = join(here, "engine.mjs").replace(/app\.asar([\\/])/, "app.asar.unpacked$1");
    engine = utilityProcess.fork(script, [], {
      env: engineEnv(process.env, { dataDir: app.getPath("userData"), webDist: dist, accountsUrl: accounts() }),
      serviceName: "Buddy engine",
      stdio: "inherit",
    });
    engine.postMessage({ type: "auth", token, accountToken: loadAccountToken() });
    engine.on("message", (m: { type?: string; port?: number; code?: string; message?: string; token?: string | null; url?: string }) => {
      if (m?.type === "ready" && m.port) {
        engineReady = true;
        if (pendingOtt) { engine?.postMessage({ type: "google", ott: pendingOtt }); pendingOtt = null; }
        resolve(m.port);
      }
      if (m?.type === "account-token") saveAccountToken(typeof m.token === "string" ? m.token : null);
      if (m?.type === "pill") {
        const p = m as { show?: boolean; position?: PillPosition };
        const side = p.position ?? "bottom";
        const moved = side !== pillSide;
        pillWanted = p.show === true; pillSide = side;
        applyPill(moved);
      }
      if (m?.type === "pill-size" && pill) resizePill(pill, (m as { width: number }).width, (m as { height: number }).height, pillSide);
      // Only the accounts backend's own pages (Google sign-in) may be opened from the engine.
      if (m?.type === "open-external" && typeof m.url === "string") {
        const base = accounts();
        try { if (base && new URL(m.url).origin === base) void shell.openExternal(m.url); } catch { /* ignore */ }
      }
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

async function createWindow(origin: string) {
  win = new BrowserWindow({
    width: 1600, height: 1000, minHeight: 700, show: false, // no minimum width: Buddy fits half a laptop screen (Split View)
    backgroundColor: "#0b0b0b", title: "Buddy",
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, backgroundThrottling: false }, // the live mic keeps listening behind other apps
  });
  win.once("ready-to-show", () => win?.show());
  // Links that open new windows go to the system browser; only https.
  // The Zerodha login opens in its own child window (normal title bar, closable, the trading screen stays put).
  // Anything else that tries to open a window goes to the system browser (https only).
  win.webContents.setWindowOpenHandler(({ url }) => {
    let u: URL | null = null;
    try { u = new URL(url); } catch { /* ignore */ }
    if (u && u.origin === origin && u.pathname === "/api/kite/login") {
      return { action: "allow", overrideBrowserWindowOptions: {
        parent: win ?? undefined, width: 520, height: 760, minWidth: 420, minHeight: 600, title: "Log in to Zerodha",
        backgroundColor: "#0b0b0b", autoHideMenuBar: true, fullscreenable: false,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true },
      } };
    }
    if (externalLinkAllowed(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("did-create-window", (child) => {
    child.webContents.setWindowOpenHandler(({ url }) => { if (url.startsWith("https://")) void shell.openExternal(url); return { action: "deny" }; });
    // Only Zerodha's pages and Buddy's own callback may load in the login window. When Zerodha hands the login
    // back (?request_token=…&status=…), Buddy takes it from the address whatever Redirect URL the Kite app has
    // (Zerodha's recommended approach for desktop apps), stops the redirect before it leaves the Mac, and finishes
    // the login itself. So the Kite app's Redirect URL can be anything.
    const guard = (e: { preventDefault: () => void }, url: string) => {
      const handBack = kiteHandBack(url, origin);
      if (handBack) { e.preventDefault(); void child.loadURL(handBack); return; }
      let to: URL;
      try { to = new URL(url); } catch { e.preventDefault(); return; }
      if (to.origin === "https://kite.zerodha.com" || to.origin === origin) return;
      e.preventDefault();
    };
    child.webContents.on("will-navigate", guard);
    child.webContents.on("will-redirect", guard);
    // Back on Buddy's own pages but not the callback (e.g. "Back to Buddy"): the job is done, close it.
    child.webContents.on("did-navigate", (_e, url) => {
      const to = new URL(url);
      if (to.origin === origin && !to.pathname.startsWith("/api/kite/")) child.close();
    });
  });
  // The window may only show Buddy itself and the Zerodha login page (the Kite login redirects back to Buddy).
  win.webContents.on("will-navigate", (e, url) => {
    const u = new URL(url);
    if (u.origin === origin || u.origin === "https://kite.zerodha.com") return;
    e.preventDefault();
    if (u.protocol === "https:") void shell.openExternal(url);
  });
  // Closing the main window quits Buddy, pill included (the pill is a window too, so window-all-closed won't fire).
  win.on("closed", () => { win = null; app.quit(); });
  // The secret goes on as a cookie before the page loads. HttpOnly: page scripts can't read it.
  // SameSite=Lax (not Strict) so it is still sent when the Zerodha login redirects back to /api/kite/callback.
  await session.defaultSession.cookies.set({ url: origin, name: DESKTOP_COOKIE, value: token, httpOnly: true, sameSite: "lax" });
  await win.loadURL(`${origin}/`);
  pillOrigin = origin; // the cookie is set: the pill page can connect too
  applyPill();
}

/** Asks the engine to close cleanly; resolves when it has exited (force-killed after 2 s). */
function stopEngine(): Promise<void> {
  const e = engine;
  if (!e) return Promise.resolve();
  return new Promise((resolve) => {
    const force = setTimeout(() => e.kill(), 2000);
    e.once("exit", () => { clearTimeout(force); resolve(); });
    e.postMessage({ type: "stop" });
  });
}

// One Buddy at a time: a second copy would fight over the port and the data folder.
if (!app.requestSingleInstanceLock()) app.quit();
else {
  // buddy:// links (Google sign-in hand-back). macOS delivers them as open-url; Windows/Linux start a second copy.
  if (process.defaultApp && process.argv[1]) app.setAsDefaultProtocolClient("buddy", process.execPath, [process.argv[1]]);
  else app.setAsDefaultProtocolClient("buddy");
  app.on("open-url", (e, url) => { e.preventDefault(); handleLink(url); });
  handleLink(process.argv.find((a) => a.startsWith("buddy://")));
  app.on("second-instance", (_e, argv) => {
    handleLink(argv.find((a) => a.startsWith("buddy://")));
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });
  app.whenReady().then(async () => {
    if (process.platform === "darwin") await systemPreferences.askForMediaAccess("microphone").catch(() => false);
    try {
      await startWhisper();
      const port = await startEngine();
      const origin = desktopOrigin(port);
      lockPermissions(origin);
      await createWindow(origin);
      startKeys();
      app.on("activate", () => { if (!win) void createWindow(origin); });
    } catch (err) {
      dialog.showErrorBox("Buddy could not start", (err as Error).message);
      app.quit();
    }
  });
  app.on("window-all-closed", () => app.quit()); // a trading terminal: closing the window ends the session, on macOS too
  // Quit only after the engine and whisper have really exited, so nothing is left holding the ports.
  let stopped = false;
  app.on("before-quit", (e) => {
    quitting = true;
    if (stopped) return;
    e.preventDefault();
    keyHelper?.stop();
    void Promise.all([stopEngine(), stopWhisper()]).finally(() => { stopped = true; app.quit(); });
  });
}
