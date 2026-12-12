/**
 * Environment for the Buddy engine when it runs inside the desktop app. Pure, so it can be tested without Electron.
 *
 * - HOST is always 127.0.0.1: the engine must never be reachable from the network (the web server's default is 0.0.0.0).
 * - PORT is fixed (not random) because the Kite Connect app's redirect URL must match it exactly:
 *   http://127.0.0.1:47321/api/kite/callback
 * - BUDDY_DATA_DIR is Electron's per-user app data folder, so settings, the audit log and keys live with the app.
 */
export const DESKTOP_PORT = 47321;
export const DESKTOP_HOST = "127.0.0.1";
export const desktopOrigin = (port = DESKTOP_PORT) => `http://${DESKTOP_HOST}:${port}`;

/** Local speech-to-text (whisper.cpp's whisper-server, bundled with the app), also loopback only. */
export const WHISPER_PORT = 47322;
export const whisperUrl = (port = WHISPER_PORT) => `http://${DESKTOP_HOST}:${port}`;
export const whisperArgs = (modelPath: string, port = WHISPER_PORT) =>
  ["--host", DESKTOP_HOST, "--port", String(port), "-m", modelPath];

/**
 * The per-launch secret: random each launch. BUDDY_DESKTOP_TOKEN may supply it for scripted checks
 * (scripts/verify-desktop.sh); anyone who can set Buddy's environment already controls this user account.
 */
export function desktopToken(env: NodeJS.ProcessEnv, random: () => string): string {
  const given = env.BUDDY_DESKTOP_TOKEN;
  return given && /^[0-9a-f]{64}$/.test(given) ? given : random();
}

/** Buddy's hosted accounts backend (render.yaml: buddy-accounts). Used unless something else is configured. */
export const DEFAULT_ACCOUNTS_URL = "https://buddy-accounts.onrender.com";

/**
 * The accounts backend this app signs in to. First match wins: BUDDY_ACCOUNTS_URL, then "accountsUrl" in
 * <userData>/config.json, then one baked in at build time, then DEFAULT_ACCOUNTS_URL.
 * "off" (in either place) runs Buddy as one local user with no login, as before accounts existed.
 * Must be https (http only for localhost, for development).
 */
export function accountsUrl(env: NodeJS.ProcessEnv, fileConfig: { accountsUrl?: unknown } | null, builtIn?: string): string {
  for (const v of [env.BUDDY_ACCOUNTS_URL, fileConfig?.accountsUrl, builtIn]) {
    if (typeof v !== "string" || v.trim() === "") continue;
    try {
      const u = new URL(v.trim());
      const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
      if (u.protocol === "https:" || (u.protocol === "http:" && local)) return u.origin;
    } catch { /* not a URL: ignore */ }
  }
  return DEFAULT_ACCOUNTS_URL;
}

/** The Google sign-in hand-back: buddy://auth?ott=<one-time token>. Anything else is ignored. */
export function oneTimeTokenFrom(link: string | undefined): string | null {
  if (!link) return null;
  try {
    const u = new URL(link);
    if (u.protocol !== "buddy:" || u.hostname !== "auth") return null;
    const ott = u.searchParams.get("ott");
    return ott && /^[A-Za-z0-9_-]{8,200}$/.test(ott) ? ott : null;
  } catch { return null; }
}

export function engineEnv(base: NodeJS.ProcessEnv, paths: { dataDir: string; webDist: string; accountsUrl?: string }, port = DESKTOP_PORT): NodeJS.ProcessEnv {
  const { BUDDY_DESKTOP_TOKEN: _secret, ...rest } = base; // the secret travels over the parent port, never in the environment
  return {
    ...rest,
    HOST: DESKTOP_HOST,
    PORT: String(port),
    PUBLIC_URL: desktopOrigin(port),
    BUDDY_DATA_DIR: paths.dataDir,
    WEB_DIST: paths.webDist,
    WHISPER_URL: whisperUrl(),
    // The desktop app is where live trading happens, so it's available by default (still behind the Zerodha
    // login, risk limits, the static IP check if you add one, and a typed GO LIVE). ALLOW_LIVE=false turns it off.
    ALLOW_LIVE: rest.ALLOW_LIVE === "false" ? "false" : "true",
    ...(paths.accountsUrl ? { ACCOUNTS_URL: paths.accountsUrl } : {}),
  };
}

/**
 * Zerodha's login hands back ?request_token=…&status=… on whatever Redirect URL the Kite app has. Returns Buddy's
 * own callback for that token (so the login finishes no matter what the Redirect URL is), or null if `url` isn't a
 * hand-back. Buddy's own callback is left alone.
 */
export function kiteHandBack(url: string, origin: string): string | null {
  let to: URL;
  try { to = new URL(url); } catch { return null; }
  const token = to.searchParams.get("request_token");
  if (!token || to.origin === origin || !/^[A-Za-z0-9]{8,128}$/.test(token)) return null;
  // Pass on Zerodha's own status (never assume success) and the one-time state Buddy sent with the login
  // (redirect_params); the engine refuses the callback without both.
  const q = new URLSearchParams({ request_token: token, status: to.searchParams.get("status") ?? "" });
  const state = to.searchParams.get("state");
  if (state && /^[0-9a-f]{32}$/.test(state)) q.set("state", state);
  return `${origin}/api/kite/callback?${q.toString()}`;
}

/** System Settings → Privacy & Security → Input Monitoring, where the push-to-talk key helper is allowed. */
export const INPUT_MONITORING_SETTINGS = "x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent";

/** Links the app may hand to the system: https pages, and exactly the Input Monitoring settings pane. */
export function externalLinkAllowed(url: string): boolean {
  return url.startsWith("https://") || url === INPUT_MONITORING_SETTINGS;
}

/**
 * The local speech-to-text model (whisper.cpp, runs on this Mac only): "small", 5-bit, ~1.4 s per command on an M2.
 * large-v3-turbo was tried on real commands (12 Dec 2026): ~5.7 s per command with no clear accuracy gain (it split
 * "24500" into "24, 500" and dropped one-word answers); with a shorter audio window it was fast but misheard badly.
 * scripts/build-whisper.sh downloads the same one (a test keeps them in step).
 */
export const WHISPER_MODEL = "small-q5_1";
export const whisperModelFile = (whisperRoot: string) => `${whisperRoot}/models/ggml-${WHISPER_MODEL}.bin`;
