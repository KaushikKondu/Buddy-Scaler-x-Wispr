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

export function engineEnv(base: NodeJS.ProcessEnv, paths: { dataDir: string; webDist: string }, port = DESKTOP_PORT): NodeJS.ProcessEnv {
  return {
    ...base,
    HOST: DESKTOP_HOST,
    PORT: String(port),
    PUBLIC_URL: desktopOrigin(port),
    BUDDY_DATA_DIR: paths.dataDir,
    WEB_DIST: paths.webDist,
    WHISPER_URL: whisperUrl(),
  };
}
